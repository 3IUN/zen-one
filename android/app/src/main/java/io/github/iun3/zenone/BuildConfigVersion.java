package io.github.iun3.zenone;

import android.content.Context;
import android.content.pm.PackageManager;

/** Liefert versionName + versionCode (zum Erkennen, wann die Node-Dateien neu entpackt werden muessen). */
final class BuildConfigVersion {
    static String get(Context c) {
        try {
            android.content.pm.PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return pi.versionName + "#" + pi.getLongVersionCode();
        } catch (PackageManager.NameNotFoundException e) {
            return "?";
        }
    }

    private BuildConfigVersion() {}
}
