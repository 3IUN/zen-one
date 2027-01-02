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
    private static final int BG = 0x00000000;   // Hintergrund durchsichtig
    private static final int C_PV = 0xFFFBBF24, C_BAT = 0xFF60A5FA, C_GRID = 0xFFFF5C7A, C_HOME = 0xFF22D3EE, C_EXP = 0xFF34D399;
    private static final int C_TXT = 0xFFE8EEFC, C_MUT = 0xFF8B97B3, C_LOAD = 0xFFA78BFA;

    /** Werte fuers Zeichnen. */
    static final class Dev { String label = ""; Double soc; double chg, dis; boolean available = true, inv; }
    static final class Load { String label = ""; String icon = ""; String kind = "load"; double w; boolean running, available = true; }
    static final class Data {
        double home, grid, pv, dis, chg;
        Double soc;
        String extra = "";
        long at;
        boolean online = true;
        String wxEffect = ""; boolean wxDay = true; double wxCloud = 0, wxTemp = Double.NaN; boolean hasWx;
        java.util.List<Dev> devs = new java.util.ArrayList<>();
        java.util.List<Load> loads = new java.util.ArrayList<>();
    }

    private static Typeface fontBold, fontMed;
    private static void fonts(Context c) {
        if (fontBold != null) return;
        try { fontBold = Typeface.createFromAsset(c.getAssets(), "fonts/Rajdhani-Bold.ttf"); } catch (Exception e) { fontBold = Typeface.create(Typeface.DEFAULT, Typeface.BOLD); }
        try { fontMed = Typeface.createFromAsset(c.getAssets(), "fonts/Rajdhani-Medium.ttf"); } catch (Exception e) { fontMed = Typeface.DEFAULT; }
    }
    private static Typeface tf(boolean bold) {
        if (fontBold == null) return bold ? Typeface.create(Typeface.DEFAULT, Typeface.BOLD) : Typeface.DEFAULT;
        return bold ? fontBold : fontMed;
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
        JSONObject wx = st.optJSONObject("weather");
        if (wx != null) {
            d.hasWx = true; d.wxEffect = wx.optString("effect", ""); d.wxDay = wx.optBoolean("isDay", true);
            d.wxCloud = wx.optDouble("cloudCover", 0); d.wxTemp = wx.has("temperature") && !wx.isNull("temperature") ? wx.optDouble("temperature") : Double.NaN;
        }
        double imp = Math.max(0, d.grid), exp = Math.max(0, -d.grid);
        double invSolar = 0;
        JSONArray devs = st.optJSONArray("devices");
        if (devs != null) {
            for (int i = 0; i < devs.length(); i++) {
                JSONObject v = devs.optJSONObject(i);
                if (v == null) continue;
                boolean inv = v.optBoolean("batteryless", false) || (v.isNull("soc") && v.optDouble("capacityKwh", 0) <= 0);
                if (inv) invSolar += v.optDouble("solarPower", 0) + Math.max(0, -v.optDouble("gridOffPower", 0));
                Dev dv = new Dev();
                dv.label = v.optString("label", "Gerät");
                dv.soc = (v.isNull("soc") || inv) ? null : v.optDouble("soc", 0);
                dv.chg = v.optDouble("outputPackPower", 0);
                dv.dis = v.optDouble("packInputPower", 0);
                dv.available = v.optBoolean("available", true);
                dv.inv = inv;
                d.devs.add(dv);
            }
        }
        double excl = 0, bestW = 0;
        JSONArray loads = st.optJSONArray("loads");
        if (loads != null) {
            for (int i = 0; i < loads.length(); i++) {
                JSONObject l = loads.optJSONObject(i);
                if (l == null || !l.optBoolean("available", false)) continue;
                boolean isLoad = "load".equals(l.optString("kind", "load"));
                Load ld = new Load();
                ld.label = l.optString("label", "Verbraucher"); ld.icon = l.optString("icon", ""); ld.kind = l.optString("kind", "load");
                ld.w = l.optDouble("powerW", 0); ld.running = l.optBoolean("running", false);
                d.loads.add(ld);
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
            JSONArray da = new JSONArray();
            for (Dev v : d.devs) { JSONObject x = new JSONObject(); x.put("l", v.label); if (v.soc != null) x.put("s", v.soc); x.put("c", v.chg); x.put("d", v.dis); x.put("a", v.available); x.put("i", v.inv); da.put(x); }
            o.put("devs", da);
            o.put("wx", d.hasWx); o.put("wxe", d.wxEffect); o.put("wxd", d.wxDay); o.put("wxc", d.wxCloud); if (!Double.isNaN(d.wxTemp)) o.put("wxt", d.wxTemp);
            JSONArray la = new JSONArray();
            for (Load v : d.loads) { JSONObject x = new JSONObject(); x.put("l", v.label); x.put("i", v.icon); x.put("k", v.kind); x.put("w", v.w); x.put("r", v.running); la.put(x); }
            o.put("loads", la);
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
            d.hasWx = o.optBoolean("wx", false); d.wxEffect = o.optString("wxe", ""); d.wxDay = o.optBoolean("wxd", true); d.wxCloud = o.optDouble("wxc", 0); d.wxTemp = o.has("wxt") ? o.optDouble("wxt") : Double.NaN;
            JSONArray da = o.optJSONArray("devs");
            if (da != null) for (int i = 0; i < da.length(); i++) { JSONObject x = da.getJSONObject(i); Dev v = new Dev(); v.label = x.optString("l"); v.soc = x.has("s") ? x.optDouble("s") : null; v.chg = x.optDouble("c"); v.dis = x.optDouble("d"); v.available = x.optBoolean("a", true); v.inv = x.optBoolean("i"); d.devs.add(v); }
            JSONArray la = o.optJSONArray("loads");
            if (la != null) for (int i = 0; i < la.length(); i++) { JSONObject x = la.getJSONObject(i); Load v = new Load(); v.label = x.optString("l"); v.icon = x.optString("i"); v.kind = x.optString("k", "load"); v.w = x.optDouble("w"); v.running = x.optBoolean("r"); d.loads.add(v); }
            d.online = System.currentTimeMillis() - d.at < 9 * 60 * 1000L;
            return d;
        } catch (Exception e) { return null; }
    }

    // ---------------------------------------------------------------- Zeichnen

    static void drawAll(Context c) {
        fonts(c);
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        Data d = load(c);
        float dens = c.getResources().getDisplayMetrics().density;
        for (int id : WidgetProvider.ids(c)) {
            float[] dp = sizeDp(c, m, id);
            float k = dens;
            double area = (double) dp[0] * k * dp[1] * k, lim = 1_000_000.0;
            if (area > lim) k = (float) (k * Math.sqrt(lim / area));
            Bitmap bmp = render(Math.max(60, Math.round(dp[0] * k)), Math.max(40, Math.round(dp[1] * k)), dp[0], dp[1], d, Prefs.needsSetup(c));
            RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget);
            rv.setImageViewBitmap(R.id.img, bmp);
            Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            rv.setOnClickPendingIntent(R.id.root, PendingIntent.getActivity(c, 1, open, fl));
            m.updateAppWidget(id, rv);
        }
    }

    /** Widget-Groesse in dp (Hoch-/Querformat unterscheiden sich). */
    private static float[] sizeDp(Context c, AppWidgetManager m, int id) {
        android.os.Bundle o = m.getAppWidgetOptions(id);
        boolean land = c.getResources().getConfiguration().orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        float wdp = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250);
        float hdp = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 110);
        return new float[] { Math.max(80, wdp), Math.max(60, hdp) };
    }

    /** Zeichnet in dp-Einheiten: Schrift bleibt gleich gross, je mehr Platz, desto mehr Inhalt (wie das Dashboard). */
    static Bitmap render(int wPx, int hPx, float wdp, float hdp, Data d, boolean needSetup) {
        Bitmap bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        cv.scale(wPx / wdp, hPx / hdp);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        if (needSetup || d == null) {
            p.setColor(0xB00B1220);
            cv.drawRoundRect(new RectF(0, 0, wdp, hdp), 16, 16, p);
            text(cv, needSetup ? "Adresse in der App eintragen" : "Lade …", wdp / 2f, hdp / 2f + 6, wdp * 0.9f, 18, C_TXT, true, Paint.Align.CENTER);
            return bmp;
        }
        float f = 1f + Math.min(0.15f, (Math.min(wdp, hdp) - 110f) / 1000f);   // Schrift waechst nur minimal mit der Groesse
        int alpha = d.online ? 255 : 150;
        float pad = 8, gap = 6;
        float footer = 0;
        String foot = !d.online ? "keine Verbindung seit " + new SimpleDateFormat("HH:mm", Locale.GERMANY).format(new Date(d.at)) : d.extra;
        if (!foot.isEmpty()) footer = 16 * f;
        float top = pad, bottom = hdp - pad - footer, left = pad, right = wdp - pad;
        sky(cv, wdp, hdp, top, right, d, hdp < 150, wdp >= 260);
        if (hdp < 150) compact(cv, left, top, right, bottom, d, alpha, f);
        else full(cv, left, top, right, bottom, d, alpha, f, wdp >= 260);
        if (!foot.isEmpty()) text(cv, foot, wdp / 2f, hdp - pad + 1, wdp - 2 * pad, 12.5f * f, !d.online ? C_GRID : C_HOME, true, Paint.Align.CENTER);
        return bmp;
    }

    private static int gridCol(Data d) { return d.grid > 20 ? C_GRID : d.grid < -20 ? C_EXP : C_TXT; }

    /** Kleines Widget: Ring links, rechts vier Felder mit grosser Schrift. */
    private static void compact(Canvas cv, float l, float t, float r, float b, Data d, int alpha, float f) {
        float h = b - t, w = r - l;
        float dia = Math.min(h, w * 0.42f);
        ring(cv, l + dia / 2f, t + h / 2f, dia, d, alpha, f);
        float x0 = l + dia + 8;
        float cw = (r - x0) / 2f, rh = h / 2f;
        String[] lab = { "NETZ", "SOLAR", "SPEICHER", d.chg > 15 || d.dis > 15 ? "AKKU" : "STATUS" };
        String[] val = { netzShort(d), fmtShort(d.pv), d.soc == null ? "–" : Math.round(d.soc) + " %", d.chg > 15 ? "+" + fmtShort(d.chg) : d.dis > 15 ? "−" + fmtShort(d.dis) : "bereit" };
        int[] col = { gridCol(d), C_PV, C_BAT, d.chg > 15 ? C_EXP : d.dis > 15 ? C_BAT : C_MUT };
        for (int i = 0; i < 4; i++) {
            float cx = x0 + (i % 2) * cw, cy = t + (i / 2) * rh;
            text(cv, lab[i], cx + 2, cy + rh * 0.26f, cw - 4, Math.min(10.5f * f, rh * 0.30f), C_MUT, false, Paint.Align.LEFT);
            text(cv, val[i], cx + 2, cy + rh * 0.94f, cw - 4, Math.min(38f * f, rh * 0.74f), withAlpha(col[i], alpha), true, Paint.Align.LEFT);
        }
    }

    /** Grosses Widget: wie das Dashboard (Kacheln links und rechts, Ring in der Mitte, Verbraucher unten). */
    private static void full(Canvas cv, float l, float t, float r, float b, Data d, int alpha, float f, boolean wide) {
        float gap = 6, W = r - l, H = b - t;
        int nl = d.loads.size();
        // Verbraucher-Streifen unten
        float tileH = 38 * f, tileW = 100 * f;
        int per = Math.max(1, (int) ((W + gap) / (tileW + gap)));
        int rows = nl == 0 ? 0 : (nl + per - 1) / per;
        int maxRows = Math.max(0, (int) ((H * 0.32f + gap) / (tileH + gap)));
        int shown = nl;
        if (rows > maxRows) { rows = maxRows; shown = Math.min(nl, rows * per); }
        float stripH = rows == 0 ? 0 : rows * tileH + (rows - 1) * gap;
        float mainH = H - stripH - (rows > 0 ? gap : 0);
        int nd = d.devs.size();
        if (wide) {
            float colW = Math.max(84, Math.min(150, W * 0.29f));
            float cwid = W - 2 * colW - 2 * gap;
            float th = (mainH - gap) / 2f;
            float rx = r - colW;
            boolean aut = mainH >= 140;
            float dia = Math.min(cwid, mainH - (aut ? 18 : 0)) * 0.96f;
            float rcx = l + colW + gap + cwid / 2f, rcy = t + (aut ? (mainH - 18) / 2f : mainH / 2f);
            float rr = dia / 2f;
            // Energielinien hinter den Kacheln
            float ex = rr * 0.87f;
            if (d.pv > 20) flow(cv, l + colW, t + th / 2f, rcx - ex, rcy - rr * 0.5f, C_PV, alpha);
            if (Math.abs(d.grid) > 20) {
                if (d.grid > 0) flow(cv, l + colW, t + th + gap + th / 2f, rcx - ex, rcy + rr * 0.5f, C_GRID, alpha);
                else flow(cv, rcx - ex, rcy + rr * 0.5f, l + colW, t + th + gap + th / 2f, C_EXP, alpha);
            }
            if (nd == 0) {
                if (d.dis > 15) flow(cv, rx, t + mainH / 2f, rcx + ex, rcy, C_BAT, alpha);
                else if (d.chg > 15) flow(cv, rcx + ex, rcy, rx, t + mainH / 2f, C_EXP, alpha);
            } else {
                float dh0 = (mainH - (nd - 1) * gap) / nd;
                for (int i = 0; i < nd; i++) {
                    Dev v = d.devs.get(i);
                    float ty = t + i * (dh0 + gap) + dh0 / 2f;
                    float dy = Math.max(-0.75f, Math.min(0.75f, (ty - rcy) / rr)) * rr;
                    float ax = rcx + (float) Math.sqrt(Math.max(0, rr * rr - dy * dy));
                    if (v.dis > 15) flow(cv, rx, ty, ax, rcy + dy, C_BAT, alpha);
                    else if (v.chg > 15) flow(cv, ax, rcy + dy, rx, ty, C_EXP, alpha);
                }
            }
            // links: Solar und Netz
            tile(cv, l, t, colW, th, "SOLAR", fmtW(d.pv), d.pv > 20 ? "erzeugt" : "inaktiv", C_PV, d.pv > 20, alpha, f, false, "sun", null);
            tile(cv, l, t + th + gap, colW, th, "NETZ", netz(d), d.grid > 20 ? "Bezug" : d.grid < -20 ? "Einspeisung" : "ausgeglichen", gridCol(d), Math.abs(d.grid) > 20, alpha, f, false, "grid", null);
            // rechts: Speicher je Geraet
            if (nd == 0) tile(cv, rx, t, colW, mainH, "SPEICHER", d.soc == null ? "–" : Math.round(d.soc) + " %", batt(d), C_BAT, d.chg > 15 || d.dis > 15, alpha, f, false, "bat", d.soc);
            else {
                float dh = (mainH - (nd - 1) * gap) / nd;
                for (int i = 0; i < nd; i++) {
                    Dev v = d.devs.get(i);
                    String val = v.soc == null ? (v.inv ? fmtShort(0) : "–") : Math.round(v.soc) + " %";
                    String sub = !v.available ? "offline" : v.chg > 15 ? "lädt " + fmtShort(v.chg) : v.dis > 15 ? "entlädt " + fmtShort(v.dis) : "bereit";
                    tile(cv, rx, t + i * (dh + gap), colW, dh, v.label.toUpperCase(Locale.GERMANY), val, sub, C_BAT, v.chg > 15 || v.dis > 15, v.available ? alpha : 110, f, false, v.inv ? "sun" : "bat", v.soc);
                }
            }
            ring(cv, rcx, rcy, dia, d, alpha, f);
            if (aut) {
                double imp = Math.max(0, d.grid);
                int au = d.home > 1 ? (int) Math.round(Math.max(0, Math.min(100, 100.0 * (d.home - imp) / d.home))) : 100;
                pill(cv, "AUTARKIE " + au + " %", rcx - 36f * f, t + mainH - 3, 72f * f + 10, C_MUT, alpha, f);
            }
        } else {
            // schmal: Ring oben, darunter Solar/Netz nebeneinander, darunter die Speicher
            float ringH = Math.min(Math.min(mainH * 0.42f, W * 0.8f), 160f);
            ring(cv, l + W / 2f, t + ringH / 2f, ringH, d, alpha, f);
            float y = t + ringH + gap;
            float th = Math.max(34f, Math.min(52f * f, (mainH - ringH - 2 * gap) * 0.26f));
            float hw = (W - gap) / 2f;
            tile(cv, l, y, hw, th, "SOLAR", fmtW(d.pv), "", C_PV, d.pv > 20, alpha, f, false, "sun", null);
            tile(cv, l + hw + gap, y, hw, th, "NETZ", netz(d), "", gridCol(d), Math.abs(d.grid) > 20, alpha, f, false, "grid", null);
            y += th + gap;
            float rest = t + mainH - y;
            float minDh = 34f;
            if (nd > 0 && nd * minDh + (nd - 1) * gap <= rest) {
                float dh = Math.min(52f * f, (rest - (nd - 1) * gap) / nd);
                for (int i = 0; i < nd; i++) {
                    Dev v = d.devs.get(i);
                    String sub = !v.available ? "offline" : v.chg > 15 ? "lädt " + fmtShort(v.chg) : v.dis > 15 ? "entlädt " + fmtShort(v.dis) : "bereit";
                    tile(cv, l, y, W, dh, v.label.toUpperCase(Locale.GERMANY), v.soc == null ? "–" : Math.round(v.soc) + " %", sub, C_BAT, v.chg > 15 || v.dis > 15, v.available ? alpha : 110, f, false, v.inv ? "sun" : "bat", v.soc);
                    y += dh + gap;
                }
            } else if (rest >= 30) {
                // nicht genug Platz fuer jedes Geraet: eine gemeinsame Speicher-Kachel
                tile(cv, l, y, W, Math.min(52f * f, rest), "SPEICHER", d.soc == null ? "–" : Math.round(d.soc) + " %", batt(d), C_BAT, d.chg > 15 || d.dis > 15, alpha, f, false, "bat", d.soc);
            }
        }
        // Verbraucher
        for (int i = 0; i < shown; i++) {
            Load v = d.loads.get(i);
            float x = l + (i % per) * (tileW + gap) + (W - (per * tileW + (per - 1) * gap)) / 2f * 0f;
            float y = t + mainH + gap + (i / per) * (tileH + gap);
            boolean src = !"load".equals(v.kind);
            int col = "solar".equals(v.kind) ? C_PV : "battery".equals(v.kind) ? C_BAT : C_LOAD;
            String sub = v.running ? ("car".equals(v.icon) ? "lädt" : "läuft") : "aus";
            tile(cv, x, y, tileW, tileH, v.label.toUpperCase(Locale.GERMANY), fmtShort(v.w), "", col, v.running, alpha, f, true, "car".equals(v.icon) ? "car" : "solar".equals(v.kind) ? "sun" : "battery".equals(v.kind) ? "bat" : "bolt", null);
            if (src && false) { /* Quellen werden wie Verbraucher angezeigt */ }
        }
    }

    /** Kachel wie im Dashboard: Symbol, Bezeichnung klein, Wert gross, Status-Pille, bei Speichern ein Ladebalken. */
    private static void tile(Canvas cv, float x, float y, float w, float h, String label, String value, String sub, int col, boolean active, int alpha, float f) {
        tile(cv, x, y, w, h, label, value, sub, col, active, alpha, f, false, null, null);
    }

    private static void tile(Canvas cv, float x, float y, float w, float h, String label, String value, String sub, int col, boolean active, int alpha, float f, boolean small) {
        tile(cv, x, y, w, h, label, value, sub, col, active, alpha, f, small, null, null);
    }

    private static void tile(Canvas cv, float x, float y, float w, float h, String label, String value, String sub, int col, boolean active, int alpha, float f, boolean small, String ic, Double bar) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        RectF rc = new RectF(x, y, x + w, y + h);
        p.setColor(0xB8101A2E);
        cv.drawRoundRect(rc, 10, 10, p);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(active ? 1.4f : 1f);
        p.setColor(withAlpha(col, active ? 150 : 45));
        cv.drawRoundRect(new RectF(x + 0.5f, y + 0.5f, x + w - 0.5f, y + h - 0.5f), 10, 10, p);
        float pad = 7;
        boolean hasSub = !sub.isEmpty();
        boolean flat = !small && h < 50;
        boolean chip = ic != null && w >= 78 && h >= 28;
        float cs = small ? 15f : flat ? Math.min(22f, h - 14f) : 22f;
        float cl = chip ? cs + 6f : 0f;
        int vcol = withAlpha(col == C_MUT ? C_TXT : col, alpha);
        if (chip) {
            float cy0 = flat ? y + (h - cs) / 2f : y + 6;
            Paint cp = new Paint(Paint.ANTI_ALIAS_FLAG);
            cp.setColor(withAlpha(col, active ? 60 : 34));
            cv.drawRoundRect(new RectF(x + pad, cy0, x + pad + cs, cy0 + cs), cs * 0.32f, cs * 0.32f, cp);
            icon(cv, ic, x + pad + cs / 2f, cy0 + cs / 2f, cs * 0.78f, withAlpha(col, alpha), bar == null ? 50 : bar);
        }
        if (flat) {
            float lh2 = Math.min(9.5f * f, h * 0.24f);
            float lw = w * 0.56f - pad - cl;
            text(cv, label, x + pad + cl, y + 6 + lh2 * 0.85f, lw, lh2, C_MUT, false, Paint.Align.LEFT);
            if (hasSub) text(cv, sub, x + pad + cl, y + h - (bar != null ? 10 : 6), lw, lh2, C_MUT, false, Paint.Align.LEFT);
            text(cv, value, x + w - pad, y + h * 0.5f + Math.min(21f * f, h * 0.46f) * 0.36f, w * 0.40f - pad, Math.min(21f * f, h * 0.46f), vcol, true, Paint.Align.RIGHT);
            if (bar != null) bar(cv, x + pad + cl, y + h - 6.5f, w - 2 * pad - cl, 3f, bar, col, alpha);
            return;
        }
        float lh = 9.5f * f;
        boolean tall = !small && h >= 66 && hasSub;
        boolean withBar = !small && bar != null && h >= 52;
        float reserve = (hasSub && !small ? 11 * f : 0) + (withBar ? 9 : 0) + (tall ? 5 : 0);
        float valSize = small ? Math.min(17f * f, h * 0.42f) : Math.min(22f * f, (h - lh - reserve - 8) * 0.95f);
        valSize = Math.max(10f, valSize);
        float yy = y + 6 + lh * 0.85f;
        text(cv, label, x + pad + cl, yy, w - 2 * pad - cl - (small ? 0 : 0), lh, C_MUT, false, Paint.Align.LEFT);
        float vy = small ? y + h - 7 : yy + valSize * 1.02f + 1;
        if (!small && chip) vy = Math.max(vy, y + 6 + cs + valSize * 0.95f);
        text(cv, value, x + w - pad, vy, w - 2 * pad - (small ? cl : 0), valSize, vcol, true, Paint.Align.RIGHT);
        if (withBar) bar(cv, x + pad, y + h - (tall ? 28 : 12), w - 2 * pad, 4f, bar, col, alpha);
        if (hasSub && !small) {
            if (tall) pill(cv, sub, x + pad, y + h - 7, w - 2 * pad, col, alpha, f);
            else if (!withBar) text(cv, sub, x + w - pad, y + h - 6, w - 2 * pad, 9.5f * f, C_MUT, false, Paint.Align.RIGHT);
        }
    }

    /** Ladebalken wie im Dashboard (Spur, Fuellung). */
    private static void bar(Canvas cv, float x, float y, float w, float h, double pct, int col, int alpha) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(0x33FFFFFF);
        cv.drawRoundRect(new RectF(x, y, x + w, y + h), h / 2f, h / 2f, p);
        float fw = (float) (w * Math.max(0, Math.min(100, pct)) / 100.0);
        if (fw < h) fw = h;
        p.setColor(withAlpha(col, alpha));
        cv.drawRoundRect(new RectF(x, y, x + fw, y + h), h / 2f, h / 2f, p);
    }

    /** Status-Pille (BEZUG, BEREIT, LAEDT ...), Grundlinie y. */
    private static void pill(Canvas cv, String s, float x, float base, float maxW, int col, int alpha, float f) {
        String t = s.toUpperCase(Locale.GERMANY);
        Paint tp = new Paint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(tf(true));
        float size = 8.5f * f;
        tp.setTextSize(size);
        float tw = tp.measureText(t);
        float avail = maxW - 10;
        if (tw > avail && tw > 0) { size = size * avail / tw; tp.setTextSize(size); tw = avail; }
        float ph = size + 6;
        Paint bp = new Paint(Paint.ANTI_ALIAS_FLAG);
        bp.setColor(withAlpha(col == C_MUT ? C_TXT : col, 46));
        cv.drawRoundRect(new RectF(x, base - ph + 2, x + tw + 10, base + 2), ph / 2f, ph / 2f, bp);
        tp.setColor(withAlpha(col == C_MUT ? C_TXT : col, alpha));
        cv.drawText(t, x + 5, base - 2, tp);
    }

    /** Kleine Symbole (Sonne, Netzmast, Akku, Haus, Auto, Blitz), mittig bei cx/cy, Kantenlaenge s. */
    private static void icon(Canvas cv, String kind, float cx, float cy, float s, int color, double level) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(color);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(Math.max(1.1f, s * 0.085f));
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeJoin(Paint.Join.ROUND);
        android.graphics.Path pa = new android.graphics.Path();
        switch (kind) {
            case "sun": {
                p.setStyle(Paint.Style.FILL);
                cv.drawCircle(cx, cy, s * 0.17f, p);
                p.setStyle(Paint.Style.STROKE);
                for (int i = 0; i < 8; i++) {
                    double a = i * Math.PI / 4;
                    cv.drawLine(cx + (float) Math.cos(a) * s * 0.29f, cy + (float) Math.sin(a) * s * 0.29f, cx + (float) Math.cos(a) * s * 0.44f, cy + (float) Math.sin(a) * s * 0.44f, p);
                }
                break;
            }
            case "grid": {
                pa.moveTo(cx, cy - s * 0.44f); pa.lineTo(cx - s * 0.22f, cy + s * 0.44f);
                pa.moveTo(cx, cy - s * 0.44f); pa.lineTo(cx + s * 0.22f, cy + s * 0.44f);
                pa.moveTo(cx - s * 0.16f, cy - s * 0.18f); pa.lineTo(cx + s * 0.16f, cy - s * 0.18f);
                pa.moveTo(cx - s * 0.2f, cy + s * 0.12f); pa.lineTo(cx + s * 0.2f, cy + s * 0.12f);
                pa.moveTo(cx - s * 0.42f, cy - s * 0.3f); pa.lineTo(cx + s * 0.42f, cy - s * 0.3f);
                cv.drawPath(pa, p);
                break;
            }
            case "bat": {
                RectF body = new RectF(cx - s * 0.42f, cy - s * 0.2f, cx + s * 0.3f, cy + s * 0.2f);
                cv.drawRoundRect(body, s * 0.08f, s * 0.08f, p);
                p.setStyle(Paint.Style.FILL);
                cv.drawRoundRect(new RectF(cx + s * 0.32f, cy - s * 0.09f, cx + s * 0.42f, cy + s * 0.09f), s * 0.03f, s * 0.03f, p);
                float full = body.width() - s * 0.14f;
                float fw = (float) (full * Math.max(6, Math.min(100, level)) / 100.0);
                cv.drawRoundRect(new RectF(body.left + s * 0.07f, body.top + s * 0.07f, body.left + s * 0.07f + fw, body.bottom - s * 0.07f), s * 0.03f, s * 0.03f, p);
                break;
            }
            case "home": {
                pa.moveTo(cx - s * 0.4f, cy - s * 0.02f); pa.lineTo(cx, cy - s * 0.38f); pa.lineTo(cx + s * 0.4f, cy - s * 0.02f);
                pa.moveTo(cx - s * 0.28f, cy - s * 0.1f); pa.lineTo(cx - s * 0.28f, cy + s * 0.36f); pa.lineTo(cx + s * 0.28f, cy + s * 0.36f); pa.lineTo(cx + s * 0.28f, cy - s * 0.1f);
                cv.drawPath(pa, p);
                break;
            }
            case "car": {
                cv.drawRoundRect(new RectF(cx - s * 0.44f, cy - s * 0.04f, cx + s * 0.44f, cy + s * 0.2f), s * 0.08f, s * 0.08f, p);
                pa.moveTo(cx - s * 0.28f, cy - s * 0.04f); pa.lineTo(cx - s * 0.16f, cy - s * 0.26f); pa.lineTo(cx + s * 0.16f, cy - s * 0.26f); pa.lineTo(cx + s * 0.28f, cy - s * 0.04f);
                cv.drawPath(pa, p);
                p.setStyle(Paint.Style.FILL);
                cv.drawCircle(cx - s * 0.24f, cy + s * 0.25f, s * 0.07f, p);
                cv.drawCircle(cx + s * 0.24f, cy + s * 0.25f, s * 0.07f, p);
                break;
            }
            default: { // Blitz
                p.setStyle(Paint.Style.FILL);
                pa.moveTo(cx + s * 0.1f, cy - s * 0.44f); pa.lineTo(cx - s * 0.24f, cy + s * 0.06f); pa.lineTo(cx - s * 0.02f, cy + s * 0.06f);
                pa.lineTo(cx - s * 0.1f, cy + s * 0.44f); pa.lineTo(cx + s * 0.24f, cy - s * 0.1f); pa.lineTo(cx + s * 0.02f, cy - s * 0.1f); pa.close();
                cv.drawPath(pa, p);
            }
        }
    }

    /** Gepunktete Energielinie (S-Kurve) von (x1,y1) nach (x2,y2). */
    private static void flow(Canvas cv, float x1, float y1, float x2, float y2, int col, int alpha) {
        android.graphics.Path pa = new android.graphics.Path();
        float mx = (x1 + x2) / 2f;
        pa.moveTo(x1, y1);
        pa.cubicTo(mx, y1, mx, y2, x2, y2);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(1f);
        p.setColor(withAlpha(col, 55));
        cv.drawPath(pa, p);
        android.graphics.PathMeasure pm = new android.graphics.PathMeasure(pa, false);
        float len = pm.getLength();
        float[] pos = new float[2];
        p.setStyle(Paint.Style.FILL);
        p.setColor(withAlpha(col, alpha));
        for (float dd = 5; dd < len - 3; dd += 8f) {
            pm.getPosTan(dd, pos, null);
            cv.drawCircle(pos[0], pos[1], 1.8f, p);
        }
    }

    // ---------------------------------------------------------------- Wetter: Sonne, Mond, Wolken, Regen (wie im Dashboard)

    /** Mondphase 0..1 (0 = Neumond, 0,5 = Vollmond). */
    private static double moonPhase() {
        double days = (System.currentTimeMillis() / 86400000.0) - 10957.76;   // seit Neumond 6.1.2000 18:14 UTC
        double p = (days % 29.530588853) / 29.530588853;
        return p < 0 ? p + 1 : p;
    }

    private static void sky(Canvas cv, float wdp, float hdp, float top, float right, Data d, boolean compact, boolean wide) {
        if (!d.hasWx) return;
        float r = Math.min(20f, Math.min(wdp, hdp) * 0.10f);
        float cx, cy;
        if (compact) { cx = right - r - 1; cy = top + r + 1; }
        else if (wide) { float colW = Math.max(84, Math.min(150, (wdp - 16) * 0.29f)); float cwid = wdp - 16 - 2 * colW - 12; cx = 8 + colW + 6 + cwid - r * 0.6f; cy = top + r * 1.1f; }
        else { cx = right - r - 2; cy = top + r + 2; }
        double cloud = Math.max(0, Math.min(100, d.wxCloud)) / 100.0;
        int bodyA = (int) (255 * (1.0 - 0.55 * cloud));
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        if (d.wxDay) {
            p.setColor(withAlpha(0xFFFBBF24, bodyA));
            cv.drawCircle(cx, cy, r * 0.62f, p);
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(Math.max(1.2f, r * 0.1f)); p.setStrokeCap(Paint.Cap.ROUND);
            for (int i = 0; i < 8; i++) {
                double a = i * Math.PI / 4;
                cv.drawLine((float) (cx + Math.cos(a) * r * 0.82f), (float) (cy + Math.sin(a) * r * 0.82f), (float) (cx + Math.cos(a) * r * 1.02f), (float) (cy + Math.sin(a) * r * 1.02f), p);
            }
        } else {
            double ph = moonPhase();
            p.setColor(withAlpha(0xFF9CA3AF, 70));
            cv.drawCircle(cx, cy, r * 0.74f, p);                                   // dunkle Scheibe
            android.graphics.Path lit = new android.graphics.Path();
            float rr = r * 0.74f;
            boolean waxing = ph < 0.5;
            double k = Math.cos(2 * Math.PI * ph);                                  // 1 Neumond ... -1 Vollmond
            RectF disc = new RectF(cx - rr, cy - rr, cx + rr, cy + rr);
            lit.addArc(disc, waxing ? -90 : 90, 180);                               // beleuchtete Haelfte (Aufnehmend: rechts)
            RectF ell = new RectF((float) (cx - rr * Math.abs(k)), cy - rr, (float) (cx + rr * Math.abs(k)), cy + rr);
            android.graphics.Path e = new android.graphics.Path();
            e.addOval(ell, android.graphics.Path.Direction.CW);
            android.graphics.Path half = new android.graphics.Path();
            half.addRect(waxing ? cx : cx - rr - 1, cy - rr - 1, waxing ? cx + rr + 1 : cx, cy + rr + 1, android.graphics.Path.Direction.CW);
            android.graphics.Path halfE = new android.graphics.Path(e);
            try {
                if (k > 0) { halfE.op(half, android.graphics.Path.Op.INTERSECT); lit.op(halfE, android.graphics.Path.Op.DIFFERENCE); }
                else { android.graphics.Path other = new android.graphics.Path(e); android.graphics.Path opp = new android.graphics.Path();
                    opp.addRect(waxing ? cx - rr - 1 : cx, cy - rr - 1, waxing ? cx : cx + rr + 1, cy + rr + 1, android.graphics.Path.Direction.CW);
                    other.op(opp, android.graphics.Path.Op.INTERSECT); lit.op(other, android.graphics.Path.Op.UNION); }
            } catch (Throwable ignored) { /* aeltere Android-Versionen: Halbmond ohne Feinform */ }
            p.setColor(withAlpha(0xFFE5E7EB, bodyA));
            p.setStyle(Paint.Style.FILL);
            cv.drawPath(lit, p);
        }
        // Wolken
        String ef = d.wxEffect == null ? "" : d.wxEffect;
        boolean rain = ef.equals("rain") || ef.equals("storm"), snow = ef.equals("snow"), fog = ef.equals("fog");
        if (cloud > 0.35 || rain || snow || fog) {
            p.setStyle(Paint.Style.FILL);
            int ca = (int) (150 + 70 * cloud);
            p.setColor(withAlpha(rain || snow || ef.equals("storm") ? 0xFF8893A8 : 0xFFB6BFD0, Math.min(230, ca)));
            float cw = r * 1.5f;
            cv.drawCircle(cx - cw * 0.35f, cy + r * 0.5f, cw * 0.32f, p);
            cv.drawCircle(cx + cw * 0.05f, cy + r * 0.3f, cw * 0.42f, p);
            cv.drawCircle(cx + cw * 0.45f, cy + r * 0.55f, cw * 0.30f, p);
            cv.drawRoundRect(new RectF(cx - cw * 0.65f, cy + r * 0.5f, cx + cw * 0.72f, cy + r * 0.92f), r * 0.2f, r * 0.2f, p);
        }
        // Regen, Schnee, Nebel ueber dem ganzen Widget (fein, hinter den Kacheln)
        java.util.Random rnd = new java.util.Random(7);
        if (rain) {
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(1f); p.setStrokeCap(Paint.Cap.ROUND);
            p.setColor(0x55AFCDFF);
            int n = (int) Math.min(60, wdp * hdp / 900f);
            for (int i = 0; i < n; i++) {
                float x = rnd.nextFloat() * wdp, y = rnd.nextFloat() * hdp, len = 6 + rnd.nextFloat() * 8;
                cv.drawLine(x, y, x - len * 0.2f, y + len, p);
            }
        } else if (snow) {
            p.setStyle(Paint.Style.FILL); p.setColor(0x99FFFFFF);
            int n = (int) Math.min(50, wdp * hdp / 1100f);
            for (int i = 0; i < n; i++) cv.drawCircle(rnd.nextFloat() * wdp, rnd.nextFloat() * hdp, 0.9f + rnd.nextFloat() * 1.3f, p);
        } else if (fog) {
            p.setStyle(Paint.Style.FILL); p.setColor(0x22E5E7EB);
            for (int i = 0; i < 4; i++) cv.drawRoundRect(new RectF(0, hdp * (0.15f + 0.2f * i), wdp, hdp * (0.15f + 0.2f * i) + hdp * 0.12f), 20, 20, p);
        }
        // Temperatur neben dem Himmelskoerper
        if (!Double.isNaN(d.wxTemp) && !compact) {
            text(cv, String.format(Locale.GERMANY, "%.1f °C", d.wxTemp), cx - r * 1.2f, cy + r * 0.35f, 60, 11f, C_MUT, true, Paint.Align.RIGHT);
        }
    }

    private static void ring(Canvas cv, float cx, float cy, float dia0, Data d, int alpha, float f) {
        boolean rich = dia0 >= 110;
        float dia = rich ? dia0 - 8 : dia0;
        if (rich) {
            Paint dp = new Paint(Paint.ANTI_ALIAS_FLAG);
            dp.setColor(0x55FFFFFF);
            int n = 72;
            for (int i = 0; i < n; i++) { double a = i * 2 * Math.PI / n; cv.drawCircle(cx + (float) Math.cos(a) * (dia0 / 2f - 1.6f), cy + (float) Math.sin(a) * (dia0 / 2f - 1.6f), 0.9f, dp); }
        }
        float sw = dia * 0.095f;
        RectF r = new RectF(cx - dia / 2f + sw / 2f, cy - dia / 2f + sw / 2f, cx + dia / 2f - sw / 2f, cy + dia / 2f - sw / 2f);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(0x9E0B1220);
        cv.drawCircle(cx, cy, dia / 2f, p);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(sw);
        p.setColor(0x24FFFFFF);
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
        float big = Math.min(inner * 0.34f, 34f * f);
        float off = 0;
        if (rich) {
            float cs = Math.min(inner * 0.2f, 24f);
            Paint cp = new Paint(Paint.ANTI_ALIAS_FLAG);
            cp.setColor(withAlpha(main, 50));
            float icy = cy - inner * 0.27f;
            cv.drawRoundRect(new RectF(cx - cs / 2f, icy - cs / 2f, cx + cs / 2f, icy + cs / 2f), cs * 0.3f, cs * 0.3f, cp);
            icon(cv, "home", cx, icy, cs * 0.78f, withAlpha(main, alpha), 50);
            off = inner * 0.06f;
        }
        text(cv, fmtW(d.home), cx, cy + big * 0.38f + off, inner * 0.84f, big, withAlpha(main, alpha), true, Paint.Align.CENTER);
        text(cv, "VERBRAUCH", cx, cy + big * 0.38f + off + Math.min(inner * 0.13f, 10.5f * f) + 3, inner * 0.80f, Math.min(inner * 0.13f, 10.5f * f), C_MUT, false, Paint.Align.CENTER);
    }

    /** Text in der groessten Schrift, die in die Breite passt (aber hoechstens maxSize), auf der Grundlinie y. */
    private static void text(Canvas cv, String s, float x, float y, float maxW, float maxSize, int color, boolean bold, Paint.Align al) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setTypeface(tf(bold));
        p.setColor(color);
        p.setTextAlign(al);
        p.setShadowLayer(2.5f, 0, 1f, 0xCC000000);
        float size = Math.max(5f, maxSize);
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
