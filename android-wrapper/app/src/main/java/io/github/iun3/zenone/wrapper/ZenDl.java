package io.github.iun3.zenone.wrapper;

import android.app.Activity;
import android.content.ContentValues;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Brücke für Downloads, die die Seite im Browser selbst erzeugt (Blob-Adressen: Log-Download, Export der Einstellungen).
 * Eine WebView kann blob:-Adressen nicht über den normalen Download-Weg laden. Die Seite holt die Daten selbst und übergibt sie hier.
 */
final class ZenDl {
    /** Wird nach jedem Seitenaufbau eingespielt: a.click() auf Blob-Links mit download-Attribut geht an die App. */
    static final String JS = "(function(){if(window.__zdl)return;window.__zdl=1;var oc=HTMLAnchorElement.prototype.click;"
            + "HTMLAnchorElement.prototype.click=function(){var a=this;"
            + "if(window.ZenDl&&a.hasAttribute('download')&&/^blob:/.test(a.href)){"
            + "fetch(a.href).then(function(r){return r.blob()}).then(function(b){var fr=new FileReader();"
            + "fr.onload=function(){var s=String(fr.result);ZenDl.save(a.getAttribute('download')||'zen-one-export',b.type||'application/octet-stream',s.substring(s.indexOf(',')+1))};"
            + "fr.readAsDataURL(b)}).catch(function(e){ZenDl.fail(String(e))});return}"
            + "return oc.apply(this,arguments)}})();";

    private final Activity act;

    ZenDl(Activity a) { act = a; }

    @JavascriptInterface
    public void save(String name, String mime, String base64) {
        try {
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            String safe = name == null || name.trim().isEmpty() ? "zen-one-export" : name.replaceAll("[\\\\/:*?\"<>|]", "_");
            String where;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                if (mime != null && !mime.isEmpty()) cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                android.net.Uri out = act.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                try (OutputStream os = act.getContentResolver().openOutputStream(out)) { os.write(data); }
                where = "Downloads";
            } else {
                File f = new File(act.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), safe);
                try (OutputStream os = new FileOutputStream(f)) { os.write(data); }
                where = f.getAbsolutePath();
            }
            toast(safe + " gespeichert (" + where + ")");
        } catch (Exception e) {
            toast("Speichern fehlgeschlagen: " + e.getMessage());
        }
    }

    @JavascriptInterface
    public void fail(String msg) { toast("Download fehlgeschlagen: " + msg); }

    private void toast(String m) {
        act.runOnUiThread(() -> Toast.makeText(act, m, Toast.LENGTH_LONG).show());
    }
}
