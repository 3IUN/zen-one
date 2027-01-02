package io.github.iun3.zenone.wrapper;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;

/** Startbildschirm-Widget: Verbrauch, Netz, Solar und Speicher, selbst gezeichnet passend zur Widget-Groesse. */
public class WidgetProvider extends AppWidgetProvider {
    static final String ACTION_TICK = "io.github.iun3.zenone.wrapper.WIDGET_TICK";
    private static final long INTERVAL_MS = 3 * 60 * 1000L;

    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        WidgetRenderer.refreshAsync(c, null);
        schedule(c);
    }

    @Override
    public void onEnabled(Context c) { schedule(c); }

    @Override
    public void onDisabled(Context c) { cancel(c); }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle opts) {
        // Groesse geaendert: mit den letzten Werten sofort neu zeichnen, dann frisch holen
        WidgetRenderer.drawAll(c);
        WidgetRenderer.refreshAsync(c, null);
    }

    @Override
    public void onReceive(Context c, Intent i) {
        if (ACTION_TICK.equals(i.getAction())) {
            PendingResult pr = goAsync();
            WidgetRenderer.refreshAsync(c, pr);
            schedule(c);
            return;
        }
        super.onReceive(c, i);
    }

    static PendingIntent tickIntent(Context c) {
        Intent i = new Intent(c, WidgetProvider.class).setAction(ACTION_TICK);
        int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getBroadcast(c, 0, i, f);
    }

    static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = SystemClock.elapsedRealtime() + INTERVAL_MS;
        try {
            if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME, at, tickIntent(c));
            else am.set(AlarmManager.ELAPSED_REALTIME, at, tickIntent(c));
        } catch (Exception ignored) { /* ohne Wecker bleibt das 30-Minuten-Standardintervall von Android */ }
    }

    static void cancel(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(tickIntent(c));
    }

    static int[] ids(Context c) {
        return AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, WidgetProvider.class));
    }
}
