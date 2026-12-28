package io.github.iun3.zenone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.system.Os;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.util.TimeZone;

/**
 * Vordergrunddienst: startet zen-one (Node 18 via nodejs-mobile) und haelt es am Leben.
 * Das Dashboard ist dann unter http://127.0.0.1:8080 erreichbar (nur lokal im Handy).
 */
public class NodeService extends Service {
    private static final String TAG = "ZenOne";
    private static final String CHANNEL = "zenone_service";
    private static boolean nodeStarted = false;   // node::Start darf pro Prozess nur einmal laufen

    static {
        System.loadLibrary("c++_shared");
        System.loadLibrary("node");
        System.loadLibrary("native-lib");
    }

    public native int startNodeWithArguments(String[] arguments);

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(1, n);
        }
        acquireLocks();
        synchronized (NodeService.class) {
            if (!nodeStarted) {
                nodeStarted = true;
                startNode();
            }
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        super.onDestroy();
    }

    private Notification buildNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.notif_channel), NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CHANNEL)
                .setContentTitle(getString(R.string.notif_title))
                .setContentText("Regelung und Dashboard im Hintergrund")
                .setSmallIcon(android.R.drawable.ic_menu_compass)
                .setOngoing(true)
                .setContentIntent(pi)
                .build();
    }

    @SuppressWarnings("deprecation")
    private void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zenone:regelung");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) wakeLock.acquire();
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "zenone:wlan");
                wifiLock.setReferenceCounted(false);
            }
            if (!wifiLock.isHeld()) wifiLock.acquire();
        } catch (Exception e) {
            Log.w(TAG, "Locks: " + e.getMessage());
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {
        }
    }

    private void startNode() {
        final File base = new File(getFilesDir(), "nodejs-project");
        final File data = new File(getFilesDir(), "data");
        data.mkdirs();
        try {
            String v = BuildConfigVersion.get(this);
            if (!v.equals(Prefs.copiedVersion(this)) || !new File(base, "main.js").exists()) {
                deleteRecursive(base);
                copyAssetFolder("nodejs-project", base.getAbsolutePath());
                Prefs.setCopiedVersion(this, v);
            }
            Os.setenv("ZENDURE_PORT", String.valueOf(Prefs.PORT), true);
            Os.setenv("ZENDURE_HOST", "127.0.0.1", true);
            Os.setenv("ZENDURE_DATA_DIR", data.getAbsolutePath(), true);
            Os.setenv("ZENDURE_NO_BROWSER", "1", true);
            Os.setenv("ZENDURE_NO_UPDATE", "1", true);
            Os.setenv("ZENDURE_ANDROID", "1", true);   // schaltet den Zendure-Konto-Zaehler (D0 ueber die Cloud) frei
            Os.setenv("TZ", TimeZone.getDefault().getID(), true);
            Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
            Os.setenv("HOME", getFilesDir().getAbsolutePath(), true);
            String ips = localIps();
            if (!ips.isEmpty()) Os.setenv("ZENDURE_LOCAL_IPS", ips, true);
        } catch (Exception e) {
            Log.e(TAG, "Vorbereitung fehlgeschlagen", e);
            nodeStarted = false;
            stopSelf();
            return;
        }
        new Thread(() -> {
            int rc = startNodeWithArguments(new String[]{"node", new File(base, "main.js").getAbsolutePath()});
            Log.e(TAG, "Node beendet, Code " + rc + " -> Prozess neu starten");
            // node::Start laeuft pro Prozess nur einmal: Prozess beenden, START_STICKY startet den Dienst frisch.
            android.os.Process.killProcess(android.os.Process.myPid());
        }, "zenone-node").start();
    }

    /** Eigene IPv4-Adresse(n) fuer den LAN-Scan (Android erlaubt Node das Lesen der Schnittstellen nicht immer). */
    private String localIps() {
        StringBuilder sb = new StringBuilder();
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network net : cm.getAllNetworks()) {
                LinkProperties lp = cm.getLinkProperties(net);
                if (lp == null) continue;
                for (LinkAddress la : lp.getLinkAddresses()) {
                    if (la.getAddress() instanceof Inet4Address && !la.getAddress().isLoopbackAddress()) {
                        if (sb.length() > 0) sb.append(',');
                        sb.append(la.getAddress().getHostAddress());
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return sb.toString();
    }

    private static void deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        f.delete();
    }

    private boolean copyAssetFolder(String from, String to) throws IOException {
        String[] files = getAssets().list(from);
        if (files == null || files.length == 0) {
            copyAsset(from, to);
            return true;
        }
        new File(to).mkdirs();
        for (String f : files) copyAssetFolder(from + "/" + f, to + "/" + f);
        return true;
    }

    private void copyAsset(String from, String to) throws IOException {
        try (InputStream in = getAssets().open(from); OutputStream out = new FileOutputStream(to)) {
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) != -1) out.write(buf, 0, r);
        }
    }
}
