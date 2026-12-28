package io.github.iun3.zenone;

import android.content.Context;
import android.content.SharedPreferences;

/** Kleine App-Einstellungen. Die eigentliche Konfiguration (Geraete, Regelung) liegt im zen-one-Konfigurator. */
final class Prefs {
    static final int PORT = 8080;
    static final String PROFILE_CLOUD = "cloud";
    static final String PROFILE_LAN = "lan";
    static final String PROFILE_TAILSCALE = "tailscale";

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences("zenone", Context.MODE_PRIVATE);
    }

    /** Verbindungsprofil (nur fuer Hinweise in der App): cloud (Standard), lan, tailscale. */
    static String profile(Context c) {
        return sp(c).getString("profile", PROFILE_CLOUD);
    }

    static void setProfile(Context c, String p) {
        sp(c).edit().putString("profile", p).apply();
    }

    /** Kompatibilitaetsmodus: WebView ohne GPU-Beschleunigung (gegen Grafikfehler auf manchen Geraeten). */
    static boolean compat(Context c) {
        return sp(c).getBoolean("compat", false);
    }

    static void setCompat(Context c, boolean on) {
        sp(c).edit().putBoolean("compat", on).apply();
    }

    static boolean autostart(Context c) {
        return sp(c).getBoolean("autostart", true);
    }

    static void setAutostart(Context c, boolean on) {
        sp(c).edit().putBoolean("autostart", on).apply();
    }

    static String copiedVersion(Context c) {
        return sp(c).getString("copiedVersion", "");
    }

    static void setCopiedVersion(Context c, String v) {
        sp(c).edit().putString("copiedVersion", v).apply();
    }

    private Prefs() {}
}
