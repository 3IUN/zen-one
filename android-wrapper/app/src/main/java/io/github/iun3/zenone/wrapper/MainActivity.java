package io.github.iun3.zenone.wrapper;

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
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.Menu;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.HttpAuthHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * ZEN ONE Wrapper: zeigt das zen-one-Dashboard vom Pi im Vollbild.
 * Zu Hause (Heimnetz) per LAN-Adresse, sonst ueber Tailscale. Die Auswahl und der Wechsel laufen automatisch:
 * Es wird geprueft, welche Adresse wirklich mit ZEN ONE antwortet (LAN hat Vorrang).
 */
public class MainActivity extends Activity {
    private static final int REQ_FILE = 21;
    private static final long CHECK_EVERY_MS = 15_000;

    private enum Route { NONE, LAN, TS }

    private WebView web;
    private LinearLayout overlay;
    private TextView overlayText;
    private ValueCallback<Uri[]> fileCb;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService exec = Executors.newSingleThreadExecutor();

    private Route route = Route.NONE;
    private String base = "";
    private boolean resumed = false;
    private boolean checking = false;
    private ConnectivityManager.NetworkCallback netCb;

    private final Runnable periodic = new Runnable() {
        @Override public void run() {
            if (!resumed) return;
            evaluate();
            ui.postDelayed(this, CHECK_EVERY_MS);
        }
    };
    private final Runnable debounced = this::evaluate;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0E1116);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setBackgroundColor(0xFF0E1116);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        overlay.setPadding(pad, pad, pad, pad);
        overlayText = new TextView(this);
        overlayText.setTextColor(0xFFE6EDF3);
        overlayText.setTextSize(16);
        overlayText.setGravity(Gravity.CENTER);
        overlayText.setText("Suche ZEN ONE …");
        overlay.addView(overlayText);
        overlay.addView(button("Erneut versuchen", v -> { showOverlay("Suche ZEN ONE …", false); evaluate(); }));
        overlay.addView(button("Tailscale öffnen", v -> openTailscale()));
        overlay.addView(button("Einstellungen", v -> showSettings()));
        root.addView(overlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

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
        mb.setOnClickListener(this::showMenu);
        setContentView(root);

        applyCompat();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        web.addJavascriptInterface(new ZenDl(this), "ZenDl");
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setBuiltInZoomControls(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView v, String url) {
                v.evaluateJavascript(ZenDl.JS, null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return openExternalIfNeeded(r.getUrl());
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                // Hauptseite nicht ladbar: sofort pruefen, ob die Route noch stimmt
                if (r.isForMainFrame()) evaluate();
            }

            @Override
            public void onReceivedHttpAuthRequest(WebView v, HttpAuthHandler h, String host, String realm) {
                askLogin(h, host);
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
                ((WebView.WebViewTransport) msg.obj).setWebView(tmp);
                msg.sendToTarget();
                return true;
            }
        });
        web.setDownloadListener((url, ua, cd, mime, len) -> download(url, cd, mime));
    }

    private Button button(String text, View.OnClickListener l) {
        Button bt = new Button(this);
        bt.setText(text);
        bt.setOnClickListener(l);
        return bt;
    }

    // ---- Routenwahl ------------------------------------------------------------------------------

    /** Prueft im Hintergrund, welche Adresse antwortet, und wechselt bei Bedarf (LAN hat Vorrang). */
    private void evaluate() {
        if (checking || Prefs.needsSetup(this)) return;
        checking = true;
        final String mode = Prefs.mode(this);
        final String lan = Router.normalize(Prefs.lan(this));
        final String ts = Router.normalize(Prefs.ts(this));
        final Route cur = route;
        exec.submit(() -> {
            Route r = Route.NONE;
            String b = "";
            if (!Prefs.MODE_TS.equals(mode) && !lan.isEmpty()) {
                boolean ok = Router.probe(lan, 1500);
                if (!ok && cur == Route.LAN) ok = Router.probe(lan, 1500);   // nicht wegen eines einzelnen Aussetzers wechseln
                if (ok) { r = Route.LAN; b = lan; }
            }
            if (r == Route.NONE && !Prefs.MODE_LAN.equals(mode) && !ts.isEmpty()) {
                boolean ok = Router.probe(ts, 5000);
                if (!ok && cur == Route.TS) ok = Router.probe(ts, 5000);
                if (ok) { r = Route.TS; b = ts; }
            }
            final Route fr = r;
            final String fb = b;
            ui.post(() -> { checking = false; apply(fr, fb); });
        });
    }

    private void apply(Route r, String b) {
        if (isFinishing()) return;
        if (r == Route.NONE) {
            if (route != Route.NONE || web.getUrl() == null) {
                route = Route.NONE;
                base = "";
                showOverlay(noRouteMessage(), true);
            }
            return;
        }
        boolean changed = r != route || !b.equals(base);
        route = r;
        base = b;
        overlay.setVisibility(View.GONE);
        if (changed || web.getUrl() == null) {
            String path = currentPath();
            web.loadUrl(b + path);
            Toast.makeText(this, r == Route.LAN ? "Heimnetz (LAN)" : "über Tailscale", Toast.LENGTH_SHORT).show();
        }
    }

    /** Pfad der aktuellen Seite (beim Wechsel der Adresse bleibt man auf derselben Seite). */
    private String currentPath() {
        String cur = web.getUrl();
        if (cur == null || base.isEmpty()) return "/";
        String lan = Router.normalize(Prefs.lan(this)), ts = Router.normalize(Prefs.ts(this));
        for (String known : new String[]{lan, ts}) {
            if (!known.isEmpty() && cur.startsWith(known)) {
                String p = cur.substring(known.length());
                return p.isEmpty() ? "/" : p;
            }
        }
        return "/";
    }

    private String noRouteMessage() {
        String mode = Prefs.mode(this);
        StringBuilder sb = new StringBuilder("ZEN ONE ist nicht erreichbar.\n\n");
        if (!Prefs.MODE_TS.equals(mode)) sb.append("Heimnetz: nicht gefunden\n");
        if (!Prefs.MODE_LAN.equals(mode)) {
            sb.append("Tailscale: ").append(vpnActive() ? "VPN aktiv, aber ZEN ONE antwortet nicht" : "VPN nicht aktiv. Bitte Tailscale einschalten").append('\n');
        }
        sb.append("\nIch versuche es automatisch weiter.");
        return sb.toString();
    }

    private void showOverlay(String text, boolean buttons) {
        overlayText.setText(text);
        for (int i = 1; i < overlay.getChildCount(); i++) overlay.getChildAt(i).setVisibility(buttons ? View.VISIBLE : View.GONE);
        overlay.setVisibility(View.VISIBLE);
    }

    private boolean vpnActive() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities c = cm.getNetworkCapabilities(n);
                if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private void openTailscale() {
        Intent i = getPackageManager().getLaunchIntentForPackage("com.tailscale.ipn");
        try {
            if (i != null) startActivity(i);
            else startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.tailscale.ipn")));
        } catch (Exception e) {
            Toast.makeText(this, "Tailscale konnte nicht geöffnet werden", Toast.LENGTH_SHORT).show();
        }
    }

    // ---- Lebenszyklus ----------------------------------------------------------------------------

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        hideSystemBars();
        registerNetworkCallback();
        if (Prefs.needsSetup(this)) {
            showOverlay("Willkommen! Bitte zuerst die Adressen deines ZEN ONE eintragen.", true);
            showSettings();
        } else {
            evaluate();
        }
        ui.removeCallbacks(periodic);
        ui.postDelayed(periodic, CHECK_EVERY_MS);
    }

    @Override
    protected void onPause() {
        resumed = false;
        ui.removeCallbacks(periodic);
        ui.removeCallbacks(debounced);
        unregisterNetworkCallback();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        exec.shutdownNow();
        super.onDestroy();
    }

    private void registerNetworkCallback() {
        if (netCb != null) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            netCb = new ConnectivityManager.NetworkCallback() {
                private void changed() {
                    ui.removeCallbacks(debounced);
                    ui.postDelayed(debounced, 1500);   // Netzwechsel erst kurz beruhigen lassen
                }
                @Override public void onAvailable(Network n) { changed(); }
                @Override public void onLost(Network n) { changed(); }
                @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) { changed(); }
            };
            cm.registerDefaultNetworkCallback(netCb);
        } catch (Exception e) {
            netCb = null;
        }
    }

    private void unregisterNetworkCallback() {
        if (netCb == null) return;
        try {
            ((ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE)).unregisterNetworkCallback(netCb);
        } catch (Exception ignored) {
        }
        netCb = null;
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    // ---- Menue und Dialoge -----------------------------------------------------------------------

    private void showMenu(View anchor) {
        PopupMenu pm = new PopupMenu(this, anchor);
        Menu m = pm.getMenu();
        m.add(0, 1, 0, "Neu laden");
        m.add(0, 2, 1, "Verbindung / Status");
        m.add(0, 3, 2, "Einstellungen");
        m.add(0, 5, 3, "Grafik: " + (Prefs.compat(this) ? "kompatibel (ohne GPU)" : "schnell (GPU)") + " – umschalten");
        m.add(0, 4, 4, "Info");
        pm.setOnMenuItemClickListener(it -> {
            switch (it.getItemId()) {
                case 1: if (route == Route.NONE) evaluate(); else web.reload(); return true;
                case 2: showStatus(); return true;
                case 3: showSettings(); return true;
                case 4: showInfo(); return true;
                case 5: Prefs.setCompat(this, !Prefs.compat(this)); applyCompat(); web.reload(); Toast.makeText(this, "Grafik: " + (Prefs.compat(this) ? "kompatibel (ohne GPU)" : "schnell (GPU)"), Toast.LENGTH_SHORT).show(); return true;
                default: return false;
            }
        });
        pm.show();
    }

    /** Gegen Grafikfehler (flackernde Fremdpixel an Kachelraendern auf manchen Tablets): WebView ohne GPU-Beschleunigung. */
    private void applyCompat() {
        web.setLayerType(Prefs.compat(this) ? View.LAYER_TYPE_SOFTWARE : View.LAYER_TYPE_NONE, null);
    }

    private String routeName() {
        switch (route) {
            case LAN: return "Heimnetz (LAN)";
            case TS: return "Tailscale";
            default: return "keine Verbindung";
        }
    }

    private void showStatus() {
        final String[] keys = {Prefs.MODE_AUTO, Prefs.MODE_LAN, Prefs.MODE_TS};
        final String[] labels = {"Automatisch (empfohlen)", "Nur Heimnetz (LAN)", "Nur Tailscale"};
        int cur = 0;
        for (int i = 0; i < keys.length; i++) if (keys[i].equals(Prefs.mode(this))) cur = i;
        new AlertDialog.Builder(this)
                .setTitle("Verbindung")
                .setMessage("Aktuell: " + routeName() + "\nTailscale-VPN: " + (vpnActive() ? "aktiv" : "nicht aktiv")
                        + "\n\nAutomatisch: Ist ZEN ONE im Heimnetz erreichbar, wird die LAN-Adresse genutzt, sonst Tailscale. Der Wechsel passiert von selbst.")
                .setSingleChoiceItems(labels, cur, (d, which) -> {
                    Prefs.setMode(this, keys[which]);
                    d.dismiss();
                    evaluate();
                })
                .setPositiveButton("Schließen", null)
                .show();
    }

    private void showSettings() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad / 2, pad, 0);
        TextView l1 = new TextView(this);
        l1.setText("Adresse im Heimnetz (LAN)");
        EditText lan = new EditText(this);
        lan.setSingleLine(true);
        lan.setHint("http://192.168.x.x:8080");
        lan.setText(Prefs.lan(this));
        TextView l2 = new TextView(this);
        l2.setText("Adresse über Tailscale");
        EditText ts = new EditText(this);
        ts.setSingleLine(true);
        ts.setHint("https://dein-pi.dein-tailnet.ts.net:8445");
        ts.setText(Prefs.ts(this));
        box.addView(l1);
        box.addView(lan);
        box.addView(l2);
        box.addView(ts);
        new AlertDialog.Builder(this)
                .setTitle("Einstellungen")
                .setView(box)
                .setPositiveButton("Speichern", (d, w) -> {
                    Prefs.setUrls(this, Router.normalize(lan.getText().toString()), Router.normalize(ts.getText().toString()));
                    route = Route.NONE;
                    base = "";
                    showOverlay("Suche ZEN ONE …", false);
                    evaluate();
                })
                .setNegativeButton("Abbrechen", null)
                .show();
    }

    private void showInfo() {
        String v = "?";
        try { v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) { }
        new AlertDialog.Builder(this)
                .setTitle("ZEN ONE Wrapper")
                .setMessage("Version " + v + "\nZeigt dein ZEN ONE vom Pi im Vollbild.\nHeimnetz: " + Prefs.lan(this) + "\nTailscale: " + Prefs.ts(this))
                .setPositiveButton("OK", null).show();
    }

    private void askLogin(HttpAuthHandler h, String host) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad / 2, pad, 0);
        EditText user = new EditText(this);
        user.setHint("Benutzer");
        user.setSingleLine(true);
        EditText pass = new EditText(this);
        pass.setHint("Passwort");
        pass.setSingleLine(true);
        pass.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(user);
        box.addView(pass);
        new AlertDialog.Builder(this)
                .setTitle("Anmeldung für " + host)
                .setView(box)
                .setPositiveButton("Anmelden", (d, w) -> h.proceed(user.getText().toString(), pass.getText().toString()))
                .setNegativeButton("Abbrechen", (d, w) -> h.cancel())
                .setOnCancelListener(d -> h.cancel())
                .show();
    }

    // ---- Links, Dateien, Downloads ---------------------------------------------------------------

    private boolean openExternalIfNeeded(Uri u) {
        String h = u.getHost();
        if (h == null) return false;
        for (String known : new String[]{Router.normalize(Prefs.lan(this)), Router.normalize(Prefs.ts(this))}) {
            try {
                if (!known.isEmpty() && h.equals(Uri.parse(known).getHost())) return false;
            } catch (Exception ignored) {
            }
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (ActivityNotFoundException ignored) {
        }
        return true;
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
                        File f = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name);
                        try (OutputStream os = new FileOutputStream(f)) { copy(in, os); }
                        where = f.getAbsolutePath();
                    }
                    final String msg = name + " gespeichert (" + where + ")";
                    ui.post(() -> Toast.makeText(this, msg, Toast.LENGTH_LONG).show());
                }
            } catch (Exception e) {
                ui.post(() -> Toast.makeText(this, "Download fehlgeschlagen: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }, "wrapper-download").start();
    }

    private static void copy(InputStream in, OutputStream out) throws java.io.IOException {
        byte[] buf = new byte[16384];
        int r;
        while ((r = in.read(buf)) != -1) out.write(buf, 0, r);
    }
}
