package io.github.iun3.zenone;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.Menu;
import android.view.WindowManager;
import android.widget.PopupMenu;
import android.widget.ImageButton;
import android.view.Gravity;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Zeigt das lokal laufende zen-one-Dashboard (http://127.0.0.1:8080) in einer WebView. */
public class MainActivity extends Activity {
    private static final String BASE = "http://127.0.0.1:" + Prefs.PORT + "/";
    private static final int REQ_FILE = 11;
    private static final int REQ_NOTIF = 12;

    private WebView web;
    private TextView status;
    private ValueCallback<Uri[]> fileCb;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private volatile boolean ready = false;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0E1116);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        status = new TextView(this);
        status.setTextColor(0xFF8B98A8);
        status.setTextSize(15);
        status.setGravity(android.view.Gravity.CENTER);
        status.setText("ZEN ONE startet …");
        root.addView(status, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        // Menue-Knopf: unsichtbar, genau ueber dem pulsierenden Punkt oben links im Dashboard (Mitte ca. 35 dp / 57,5 dp)
        ImageButton mb = new ImageButton(this);
        mb.setBackgroundColor(0x00000000);
        mb.setContentDescription("Menü");
        float dp = getResources().getDisplayMetrics().density;
        int sz = (int) (44 * dp);
        FrameLayout.LayoutParams mlp = new FrameLayout.LayoutParams(sz, sz, Gravity.TOP | Gravity.START);
        mlp.leftMargin = (int) ((35 - 22) * dp);
        mlp.topMargin = (int) ((57.5f - 22) * dp);
        root.addView(mb, mlp);
        mb.setOnClickListener(v -> showMenu(v));

        applyCompat();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        web.addJavascriptInterface(new ZenDl(this), "ZenDl");
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setBuiltInZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView v, String url) {
                v.evaluateJavascript(ZenDl.JS, null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return openExternalIfNeeded(r.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                try {
                    startActivityForResult(p.createIntent(), REQ_FILE);
                } catch (ActivityNotFoundException e) {
                    fileCb = null;
                    return false;
                }
                return true;
            }

            @Override
            public boolean onCreateWindow(WebView v, boolean dialog, boolean userGesture, android.os.Message msg) {
                // window.open(...): Ziel in einer Hilfs-WebView abfangen und extern (Browser) oeffnen
                WebView tmp = new WebView(MainActivity.this);
                tmp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) {
                        Uri u = r.getUrl();
                        if (!openExternalIfNeeded(u)) v.loadUrl(u.toString());
                        w.destroy();
                        return true;
                    }
                });
                WebView.WebViewTransport t = (WebView.WebViewTransport) msg.obj;
                t.setWebView(tmp);
                msg.sendToTarget();
                return true;
            }
        });
        web.setDownloadListener((url, ua, cd, mime, len) -> download(url, cd, mime));

        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
        startNodeService();
        waitForServer();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    /** Vollbild: Statusleiste und Navigationsleiste ausblenden (Wischen vom Rand zeigt sie kurz). */
    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    private void startNodeService() {
        try {
            startForegroundService(new Intent(this, NodeService.class));
        } catch (Exception e) {
            Toast.makeText(this, "Dienst konnte nicht gestartet werden: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    /** Wartet bis zen-one antwortet (erster Start: Dateien entpacken, ca. 10 s). */
    private void waitForServer() {
        new Thread(() -> {
            long end = System.currentTimeMillis() + 90_000;
            while (System.currentTimeMillis() < end && !isFinishing()) {
                if (ping()) {
                    ready = true;
                    ui.post(() -> {
                        status.setVisibility(View.GONE);
                        if (web.getUrl() == null) web.loadUrl(BASE);
                    });
                    return;
                }
                try { Thread.sleep(700); } catch (InterruptedException e) { return; }
            }
            ui.post(() -> status.setText("zen-one antwortet nicht.\nMenü → Dienst neu starten."));
        }, "zenone-wait").start();
    }

    private boolean ping() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(BASE + "api/health").openConnection();
            c.setConnectTimeout(1000);
            c.setReadTimeout(1500);
            int code = c.getResponseCode();
            c.disconnect();
            return code == 200;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean openExternalIfNeeded(Uri u) {
        String h = u.getHost();
        if (h == null || h.equals("127.0.0.1") || h.equals("localhost")) return false;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (ActivityNotFoundException ignored) {
        }
        return true;
    }

    /** Exporte (CSV/PDF/Logs) kommen vom lokalen Server: selbst laden und in „Downloads“ ablegen. */
    private void download(String url, String contentDisposition, String mime) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(5000);
                c.setReadTimeout(60000);
                String name = android.webkit.URLUtil.guessFileName(url, contentDisposition, mime);
                try (InputStream in = c.getInputStream()) {
                    String where;
                    if (Build.VERSION.SDK_INT >= 29) {
                        ContentValues cv = new ContentValues();
                        cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                        if (mime != null && !mime.isEmpty()) cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                        cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                        Uri out = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                        try (OutputStream os = getContentResolver().openOutputStream(out)) { copy(in, os); }
                        where = "Downloads";
                    } else {
                        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                        File f = new File(dir, name);
                        try (OutputStream os = new FileOutputStream(f)) { copy(in, os); }
                        where = f.getAbsolutePath();
                    }
                    final String msg = name + " gespeichert (" + where + ")";
                    ui.post(() -> Toast.makeText(this, msg, Toast.LENGTH_LONG).show());
                }
            } catch (Exception e) {
                ui.post(() -> Toast.makeText(this, "Download fehlgeschlagen: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }, "zenone-download").start();
    }

    private static void copy(InputStream in, OutputStream out) throws java.io.IOException {
        byte[] buf = new byte[16384];
        int r;
        while ((r = in.read(buf)) != -1) out.write(buf, 0, r);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && fileCb != null) {
            fileCb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            fileCb = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideSystemBars();
        startNodeService();   // falls Android den Dienst beendet hat
        if (!ready) waitForServer();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);   // App nicht beenden: Regelung laeuft weiter
    }

    // ---- Menue ---------------------------------------------------------------------------------
    private void showMenu(View anchor) {
        PopupMenu pm = new PopupMenu(this, anchor);
        Menu m = pm.getMenu();
        m.add(0, 1, 0, "Neu laden");
        m.add(0, 2, 1, "Verbindung / Status");
        m.add(0, 3, 2, "Akku-Optimierung ausschalten");
        m.add(0, 4, 3, "Dienst neu starten");
        m.add(0, 5, 4, "Autostart beim Hochfahren: " + (Prefs.autostart(this) ? "an" : "aus"));
        m.add(0, 7, 5, "Grafik: " + (Prefs.compat(this) ? "kompatibel (ohne GPU)" : "schnell (GPU)") + " – umschalten");
        m.add(0, 6, 6, "Info");
        pm.setOnMenuItemClickListener(this::onOptionsItemSelected);
        pm.show();
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem it) {
        switch (it.getItemId()) {
            case 1:
                web.reload();
                return true;
            case 2:
                showConnection();
                return true;
            case 3:
                requestBatteryExemption();
                return true;
            case 4:
                restartService();
                return true;
            case 5:
                Prefs.setAutostart(this, !Prefs.autostart(this));
                Toast.makeText(this, "Autostart " + (Prefs.autostart(this) ? "an" : "aus"), Toast.LENGTH_SHORT).show();
                return true;
            case 7:
                Prefs.setCompat(this, !Prefs.compat(this));
                applyCompat();
                web.reload();
                Toast.makeText(this, "Grafik: " + (Prefs.compat(this) ? "kompatibel (ohne GPU)" : "schnell (GPU)"), Toast.LENGTH_SHORT).show();
                return true;
            case 6:
                new AlertDialog.Builder(this)
                        .setTitle("ZEN ONE")
                        .setMessage("App-Version " + BuildConfigVersion.get(this)
                                + "\nzen-one läuft lokal in dieser App (Node 18, nodejs-mobile).\nDaten: App-Speicher, nicht mit Pi/PC geteilt.\n"
                                + "Updates: neue APK von GitHub (3IUN/zen-one) installieren.")
                        .setPositiveButton("OK", null).show();
                return true;
            default:
                return super.onOptionsItemSelected(it);
        }
    }

    /** Gegen Grafikfehler (flackernde Fremdpixel an Kachelraendern auf manchen Tablets): WebView ohne GPU-Beschleunigung. */
    private void applyCompat() {
        web.setLayerType(Prefs.compat(this) ? View.LAYER_TYPE_SOFTWARE : View.LAYER_TYPE_NONE, null);
    }

    private void restartService() {
        // Node laeuft pro Prozess nur einmal: Prozess beenden, der Dienst startet beim naechsten Aufruf frisch.
        Toast.makeText(this, "Starte neu …", Toast.LENGTH_SHORT).show();
        stopService(new Intent(this, NodeService.class));
        ui.postDelayed(() -> android.os.Process.killProcess(android.os.Process.myPid()), 400);
    }

    private void requestBatteryExemption() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm.isIgnoringBatteryOptimizations(getPackageName())) {
            Toast.makeText(this, "Akku-Optimierung ist bereits aus.", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    private void showConnection() {
        final String[] keys = {Prefs.PROFILE_CLOUD, Prefs.PROFILE_LAN, Prefs.PROFILE_TAILSCALE};
        final String[] labels = {
                "Cloud (Standard) – Geräte über Zendure-Cloud",
                "LAN – lokale Geräte, nur im Heimnetz",
                "Tailscale – lokale Geräte von unterwegs"};
        int cur = 0;
        for (int i = 0; i < keys.length; i++) if (keys[i].equals(Prefs.profile(this))) cur = i;
        new AlertDialog.Builder(this)
                .setTitle("Verbindungsprofil")
                .setMessage(networkStatus() + "\n\nDas Profil steuert nur die Hinweise. Die Geräteanbindung (Cloud/HTTP/MQTT) stellst du je Gerät im Konfigurator ein.")
                .setSingleChoiceItems(labels, cur, (d, which) -> {
                    Prefs.setProfile(this, keys[which]);
                    Toast.makeText(this, labels[which], Toast.LENGTH_SHORT).show();
                    d.dismiss();
                    showConnection();
                })
                .setPositiveButton("Schließen", null)
                .show();
    }

    /** Beschreibt Netz (WLAN/Mobil/VPN) und gibt je nach Profil einen Hinweis. */
    private String networkStatus() {
        boolean wifi = false, cell = false, vpn = false, any = false;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities c = cm.getNetworkCapabilities(n);
                if (c == null) continue;
                any = true;
                if (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) wifi = true;
                if (c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) cell = true;
                if (c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) vpn = true;
            }
        } catch (Exception ignored) {
        }
        StringBuilder sb = new StringBuilder("Netz: ");
        if (!any) sb.append("kein Netz");
        else sb.append(wifi ? "WLAN " : "").append(cell ? "Mobilfunk " : "").append(vpn ? "VPN aktiv" : "kein VPN");
        String p = Prefs.profile(this);
        if (Prefs.PROFILE_TAILSCALE.equals(p) && !vpn) sb.append("\n⚠ Tailscale scheint nicht aktiv zu sein (kein VPN). Lokale Geräte sind so nur im Heimnetz erreichbar.");
        else if (Prefs.PROFILE_LAN.equals(p) && !wifi) sb.append("\n⚠ Kein WLAN: lokale Geräte sind so nicht erreichbar.");
        else if (Prefs.PROFILE_CLOUD.equals(p)) sb.append("\nCloud-Geräte funktionieren in jedem Netz. Lokale Geräte (HTTP/MQTT) brauchen WLAN zuhause oder Tailscale.");
        return sb.toString();
    }
}
