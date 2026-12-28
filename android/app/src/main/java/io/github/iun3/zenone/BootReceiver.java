package io.github.iun3.zenone;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Startet den Regelungsdienst nach dem Hochfahren des Handys (abschaltbar im Menue). */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        if (!Prefs.autostart(context)) return;
        try {
            context.startForegroundService(new Intent(context, NodeService.class));
        } catch (Exception ignored) {
            // z. B. Hintergrundstart gesperrt: dann startet der Dienst beim naechsten Oeffnen der App
        }
    }
}
