package io.github.iun3.zenone.wrapper;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Prueft, ob unter einer Adresse wirklich ZEN ONE antwortet (nicht irgendein anderes Geraet im Fremdnetz). */
final class Router {

    /** Adresse bereinigen: Leerzeichen und abschliessende Schraegstriche weg, ohne Schema wird http:// ergaenzt. */
    static String normalize(String url) {
        if (url == null) return "";
        String u = url.trim();
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        if (u.isEmpty()) return "";
        if (!u.startsWith("http://") && !u.startsWith("https://")) u = "http://" + u;
        return u;
    }

    /** GET /api/health muss JSON mit dem Namen "ZEN ONE" liefern. */
    static boolean probe(String base, int timeoutMs) {
        if (base == null || base.isEmpty()) return false;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + "/api/health").openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setUseCaches(false);
            if (c.getResponseCode() != 200) return false;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] b = new byte[512];
                int r, total = 0;
                while ((r = in.read(b)) != -1 && total < 2048) { out.write(b, 0, r); total += r; }
                return out.toString("UTF-8").contains("ZEN ONE");
            }
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private Router() {}
}
