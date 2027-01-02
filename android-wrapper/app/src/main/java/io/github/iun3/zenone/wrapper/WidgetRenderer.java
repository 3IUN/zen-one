package io.github.iun3.zenone.wrapper;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.os.Build;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Holt die Werte vom Pi und zeichnet das Widget (grosse, gut lesbare Zahlen, passend zur Groesse). */
final class WidgetRenderer {
    private static final int BG = 0xE60B1220;
    private static final int C_PV = 0xFFFBBF24, C_BAT = 0xFF60A5FA, C_GRID = 0xFFFF5C7A, C_HOME = 0xFF22D3EE, C_EXP = 0xFF34D399;
    private static final int C_TXT = 0xFFE8EEFC, C_MUT = 0xFF8B97B3;

    /** Werte fuers Zeichnen. */
    static final class Data {
        double home, grid, pv, dis, chg;
        Double soc;
        String extra = "";
        long at;
        boolean online = true;
    }

    private static SharedPreferences sp(Context c) { return c.getSharedPreferences("wrapper", Context.MODE_PRIVATE); }

    // ---------------------------------------------------------------- Laden

    static void refreshAsync(final Context ctx, final android.content.BroadcastReceiver.PendingResult pr) {
        final Context c = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                Data d = fetch(c);
                if (d != null) save(c, d);
            } catch (Throwable ignored) { /* beim naechsten Takt erneut */ }
            try { drawAll(c); } catch (Throwable ignored) { /* egal */ }
            if (pr != null) pr.finish();
        }, "zen-widget").start();
    }

    private static String get(String base, String path, int timeoutMs) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(base + path).openConnection();
        try {
            con.setConnectTimeout(timeoutMs);
            con.setReadTimeout(timeoutMs + 2000);
            con.setUseCaches(false);
            if (con.getResponseCode() != 200) return null;
            try (InputStream in = con.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] b = new byte[4096];
                int r;
                while ((r = in.read(b)) != -1 && out.size() < 512 * 1024) out.write(b, 0, r);
                return out.toString("UTF-8");
            }
        } finally { con.disconnect(); }
    }

    private static Data fetch(Context c) {
        String lan = Router.normalize(Prefs.lan(c)), ts = Router.normalize(Prefs.ts(c));
        String mode = Prefs.mode(c);
        String[] order = Prefs.MODE_TS.equals(mode) ? new String[] { ts } : Prefs.MODE_LAN.equals(mode) ? new String[] { lan } : new String[] { lan, ts };
        for (String base : order) {
            if (base == null || base.isEmpty()) continue;
            try {
                String body = get(base, "/api/state", 2500);
                if (body == null) continue;
                Data d = parse(new JSONObject(body));
                if (d != null) return d;
            } catch (Exception ignored) { /* naechste Adresse */ }
        }
        return null;
    }

    /** Rechnet wie das Dashboard: Hausverbrauch aus der Energiebilanz. */
    static Data parse(JSONObject st) {
        JSONObject tot = st.optJSONObject("totals");
        if (tot == null) return null;
        Data d = new Data();
        d.pv = tot.optDouble("pv", 0);
        d.dis = tot.optDouble("discharge", 0);
        d.chg = tot.optDouble("charge", 0);
        d.soc = tot.isNull("socAvg") ? null : tot.optDouble("socAvg", Double.NaN);
        if (d.soc != null && Double.isNaN(d.soc)) d.soc = null;
        JSONObject g = st.optJSONObject("grid");
        boolean gridOk = g != null && g.optBoolean("online", false);
        d.grid = gridOk ? g.optDouble("power", 0) : 0;
        double imp = Math.max(0, d.grid), exp = Math.max(0, -d.grid);
        double invSolar = 0;
        JSONArray devs = st.optJSONArray("devices");
        if (devs != null) {
            for (int i = 0; i < devs.length(); i++) {
                JSONObject v = devs.optJSONObject(i);
                if (v == null) continue;
                boolean inv = v.optBoolean("batteryless", false) || (v.isNull("soc") && v.optDouble("capacityKwh", 0) <= 0);
                if (inv) invSolar += v.optDouble("solarPower", 0) + Math.max(0, -v.optDouble("gridOffPower", 0));
            }
        }
        double excl = 0, bestW = 0;
        JSONArray loads = st.optJSONArray("loads");
        if (loads != null) {
            for (int i = 0; i < loads.length(); i++) {
                JSONObject l = loads.optJSONObject(i);
                if (l == null || !l.optBoolean("available", false)) continue;
                boolean isLoad = "load".equals(l.optString("kind", "load"));
                if (isLoad && !l.optBoolean("includeInHouse", true)) excl += l.optDouble("powerW", 0);
                if (isLoad && l.optBoolean("running", false) && l.optDouble("powerW", 0) > bestW) {
                    bestW = l.optDouble("powerW", 0);
                    String lab = l.optString("label", "Verbraucher");
                    d.extra = lab + ("car".equals(l.optString("icon")) ? " lädt " : " läuft ") + fmtShort(bestW);
                }
            }
        }
        d.home = Math.max(0, (d.pv - invSolar) + imp + d.dis - exp - d.chg - excl);
        d.at = System.currentTimeMillis();
        return d;
    }

    private static void save(Context c, Data d) {
        try {
            JSONObject o = new JSONObject();
            o.put("home", d.home); o.put("grid", d.grid); o.put("pv", d.pv); o.put("dis", d.dis); o.put("chg", d.chg);
            if (d.soc != null) o.put("soc", d.soc);
            o.put("extra", d.extra); o.put("at", d.at);
            sp(c).edit().putString("widget_last", o.toString()).apply();
        } catch (Exception ignored) { /* egal */ }
    }

    private static Data load(Context c) {
        try {
            String s = sp(c).getString("widget_last", null);
            if (s == null) return null;
            JSONObject o = new JSONObject(s);
            Data d = new Data();
            d.home = o.optDouble("home"); d.grid = o.optDouble("grid"); d.pv = o.optDouble("pv"); d.dis = o.optDouble("dis"); d.chg = o.optDouble("chg");
            d.soc = o.has("soc") ? o.optDouble("soc") : null;
            d.extra = o.optString("extra", ""); d.at = o.optLong("at");
            d.online = System.currentTimeMillis() - d.at < 9 * 60 * 1000L;
            return d;
        } catch (Exception e) { return null; }
    }

    // ---------------------------------------------------------------- Zeichnen

    static void drawAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        Data d = load(c);
        for (int id : WidgetProvider.ids(c)) {
            int[] wh = size(c, m, id);
            Bitmap bmp = render(wh[0], wh[1], d, Prefs.needsSetup(c));
            RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget);
            rv.setImageViewBitmap(R.id.img, bmp);
            Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            rv.setOnClickPendingIntent(R.id.root, PendingIntent.getActivity(c, 1, open, f));
            m.updateAppWidget(id, rv);
        }
    }

    /** Widget-Groesse in Pixeln (Hoch-/Querformat unterscheiden sich), begrenzt, damit das Bild klein genug bleibt. */
    private static int[] size(Context c, AppWidgetManager m, int id) {
        android.os.Bundle o = m.getAppWidgetOptions(id);
        boolean land = c.getResources().getConfiguration().orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        int wdp = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250);
        int hdp = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 110);
        float dens = c.getResources().getDisplayMetrics().density;
        int w = Math.max(120, Math.round(wdp * dens)), h = Math.max(80, Math.round(hdp * dens));
        double area = (double) w * h, lim = 1_000_000.0;
        if (area > lim) { double s = Math.sqrt(lim / area); w = (int) (w * s); h = (int) (h * s); }
        return new int[] { w, h };
    }

    static Bitmap render(int w, int h, Data d, boolean needSetup) {
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(BG);
        float rad = Math.min(w, h) * 0.07f;
        cv.drawRoundRect(new RectF(0, 0, w, h), rad, rad, p);
        if (needSetup || d == null) {
            text(cv, needSetup ? "Adresse in der App eintragen" : "Lade …", w / 2f, h / 2f, w * 0.9f, h * 0.18f, C_TXT, true, Paint.Align.CENTER);
            return bmp;
        }
        float pad = Math.min(w, h) * 0.06f;
        boolean wide = w >= h * 1.3f;
        boolean hasExtra = !d.extra.isEmpty();
        float footer = hasExtra ? h * 0.16f : 0;
        if (!d.online) footer = Math.max(footer, h * 0.14f);
        float top = pad, bottom = h - pad - footer;
        float availH = bottom - top;
        int alpha = d.online ? 255 : 150;
        if (wide) {
            float dia = Math.min(availH, (w - 2 * pad) * 0.44f);
            float cx = pad + dia / 2f, cy = top + availH / 2f;
            ring(cv, cx, cy, dia, d, alpha);
            float x0 = pad + dia + pad * 1.2f, x1 = w - pad;
            float rowH = availH / 3f;
            String[] lab = { "NETZ", "SOLAR", "SPEICHER" };
            String[] val = { netz(d), fmtW(d.pv), d.soc == null ? "–" : Math.round(d.soc) + " %" };
            int[] col = { d.grid > 20 ? C_GRID : d.grid < -20 ? C_EXP : C_TXT, C_PV, C_BAT };
            String[] sub = { "", "", batt(d) };
            for (int i = 0; i < 3; i++) {
                float ry = top + i * rowH;
                text(cv, lab[i], x0, ry + rowH * 0.30f, (x1 - x0) * 0.5f, rowH * 0.24f, C_MUT, false, Paint.Align.LEFT);
                text(cv, val[i], x1, ry + rowH * 0.72f, (x1 - x0) * 0.95f, rowH * 0.58f, withAlpha(col[i], alpha), true, Paint.Align.RIGHT);
                if (!sub[i].isEmpty()) text(cv, sub[i], x1, ry + rowH * 0.97f, (x1 - x0) * 0.7f, rowH * 0.22f, C_MUT, false, Paint.Align.RIGHT);
            }
        } else {
            float ringH = availH * 0.62f;
            float dia = Math.min(ringH, w - 2 * pad);
            ring(cv, w / 2f, top + ringH / 2f, dia, d, alpha);
            float rowTop = top + ringH + pad * 0.4f, rowH = bottom - rowTop;
            float colW = (w - 2 * pad) / 3f;
            String[] lab = { "NETZ", "SOLAR", "SPEICHER" };
            String[] val = { netzShort(d), fmtShort(d.pv), d.soc == null ? "–" : Math.round(d.soc) + "%" };
            int[] col = { d.grid > 20 ? C_GRID : d.grid < -20 ? C_EXP : C_TXT, C_PV, C_BAT };
            for (int i = 0; i < 3; i++) {
                float cx = pad + colW * (i + 0.5f);
                text(cv, lab[i], cx, rowTop + rowH * 0.26f, colW * 0.95f, rowH * 0.24f, C_MUT, false, Paint.Align.CENTER);
                text(cv, val[i], cx, rowTop + rowH * 0.88f, colW * 0.95f, rowH * 0.56f, withAlpha(col[i], alpha), true, Paint.Align.CENTER);
            }
        }
        if (hasExtra || !d.online) {
            String t = !d.online ? "keine Verbindung seit " + new SimpleDateFormat("HH:mm", Locale.GERMANY).format(new Date(d.at)) : d.extra;
            text(cv, t, w / 2f, h - pad * 0.55f, w - 2 * pad, footer * 0.72f, !d.online ? C_GRID : C_HOME, true, Paint.Align.CENTER);
        }
        return bmp;
    }

    private static void ring(Canvas cv, float cx, float cy, float dia, Data d, int alpha) {
        float sw = dia * 0.095f;
        RectF r = new RectF(cx - dia / 2f + sw / 2f, cy - dia / 2f + sw / 2f, cx + dia / 2f - sw / 2f, cy + dia / 2f - sw / 2f);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(sw);
        p.setColor(0x14FFFFFF);
        cv.drawArc(r, 0, 360, false, p);
        double imp = Math.max(0, d.grid);
        double fromBat = Math.max(0, d.dis);
        double fromPv = Math.max(0, d.home - imp - fromBat);
        double tot = imp + fromBat + fromPv;
        int main = C_HOME;
        if (tot > 1) {
            float start = -90f;
            double[] v = { fromPv, fromBat, imp };
            int[] c = { C_PV, C_BAT, C_GRID };
            double best = 0;
            for (int i = 0; i < 3; i++) {
                float sweep = (float) (360.0 * v[i] / tot);
                if (sweep > 0.5f) {
                    p.setColor(withAlpha(c[i], alpha));
                    p.setStrokeCap(Paint.Cap.BUTT);
                    cv.drawArc(r, start, Math.max(0.5f, sweep - (tot > 0 ? 2f : 0f)), false, p);
                }
                start += sweep;
                if (v[i] > best) { best = v[i]; main = c[i] == C_PV ? C_HOME : c[i]; }
            }
        }
        float inner = dia - 2 * sw;
        text(cv, fmtW(d.home), cx, cy + inner * 0.13f, inner * 0.80f, inner * 0.34f, withAlpha(main, alpha), true, Paint.Align.CENTER);
        text(cv, "VERBRAUCH", cx, cy + inner * 0.36f, inner * 0.80f, inner * 0.11f, C_MUT, false, Paint.Align.CENTER);
    }

    /** Text in der groessten Schrift, die in die Breite passt (aber hoechstens maxSize), auf der Grundlinie y. */
    private static void text(Canvas cv, String s, float x, float y, float maxW, float maxSize, int color, boolean bold, Paint.Align al) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setTypeface(bold ? Typeface.create(Typeface.DEFAULT, Typeface.BOLD) : Typeface.DEFAULT);
        p.setColor(color);
        p.setTextAlign(al);
        float size = Math.max(8f, maxSize);
        p.setTextSize(size);
        float w = p.measureText(s);
        if (w > maxW && w > 0) { size = size * maxW / w; p.setTextSize(size); }
        cv.drawText(s, x, y, p);
    }

    private static int withAlpha(int c, int a) { return (c & 0x00FFFFFF) | (a << 24); }

    // ---------------------------------------------------------------- Formate

    static String fmtW(double v) {
        double a = Math.abs(v);
        if (a >= 10000) return String.format(Locale.GERMANY, "%.1f kW", a / 1000.0);
        return Math.round(a) + " W";
    }

    static String fmtShort(double v) {
        double a = Math.abs(v);
        if (a >= 1000) return String.format(Locale.GERMANY, "%.1f kW", a / 1000.0);
        return Math.round(a) + " W";
    }

    private static String netz(Data d) {
        if (Math.abs(d.grid) < 1) return "0 W";
        return (d.grid > 0 ? "" : "−") + fmtW(d.grid);
    }

    private static String netzShort(Data d) {
        if (Math.abs(d.grid) < 1) return "0 W";
        return (d.grid > 0 ? "" : "−") + fmtShort(d.grid);
    }

    private static String batt(Data d) {
        if (d.chg > 15) return "lädt " + fmtShort(d.chg);
        if (d.dis > 15) return "entlädt " + fmtShort(d.dis);
        return "bereit";
    }

    private WidgetRenderer() {}
}
