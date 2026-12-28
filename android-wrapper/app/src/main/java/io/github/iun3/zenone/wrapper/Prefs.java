package io.github.iun3.zenone.wrapper;

import android.content.Context;
import android.content.SharedPreferences;

/** Einstellungen des Wrappers: die beiden Adressen und der Verbindungsmodus. */
final class Prefs {
    static final String MODE_AUTO = "auto";
    static final String MODE_LAN = "lan";
    static final String MODE_TS = "ts";

    // Standardadressen kommen nur aus einem privaten Build (BuildConfig, siehe README); im Repository sind sie leer.
    static final String DEFAULT_LAN = BuildConfig.DEFAULT_LAN;
    static final String DEFAULT_TS = BuildConfig.DEFAULT_TS;

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences("wrapper", Context.MODE_PRIVATE);
    }

    static String lan(Context c) { return sp(c).getString("lan", DEFAULT_LAN); }
    static String ts(Context c) { return sp(c).getString("ts", DEFAULT_TS); }
    /** Kompatibilitaetsmodus: WebView ohne GPU-Beschleunigung (gegen Grafikfehler auf manchen Geraeten). */
    static boolean compat(Context c) { return sp(c).getBoolean("compat", false); }

    static void setCompat(Context c, boolean on) { sp(c).edit().putBoolean("compat", on).apply(); }

    static String mode(Context c) { return sp(c).getString("mode", MODE_AUTO); }

    static void setUrls(Context c, String lan, String ts) {
        sp(c).edit().putString("lan", lan).putString("ts", ts).putBoolean("configured", true).apply();
    }

    /** Erster Start ohne Standardadressen: die Einstellungen muessen zuerst ausgefuellt werden. */
    static boolean needsSetup(Context c) {
        return !sp(c).getBoolean("configured", false) && lan(c).isEmpty() && ts(c).isEmpty();
    }

    static void setMode(Context c, String m) {
        sp(c).edit().putString("mode", m).apply();
    }

    private Prefs() {}
}
