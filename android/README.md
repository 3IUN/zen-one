# ZEN ONE für Android

Die App führt zen-one (Regler, Dashboard, Konfigurator) **lokal im Handy** aus. Dazu läuft die unveränderte
zen-one-Codebasis (`pi/linux`) in einer eingebetteten Node-18-Laufzeit ([nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile))
als Vordergrunddienst; das Dashboard erscheint in einer WebView unter `http://127.0.0.1:8080` (nur lokal erreichbar).

- **Start immer im Modus „Nur Anzeige“ (`dryRun`)**, wie bei allen Varianten. Die Regelung schreibt erst, wenn du es im Konfigurator ausschaltest.
- **Geräteanbindung** wie überall je Gerät im Konfigurator: Zendure-Cloud (funktioniert in jedem Netz), HTTP oder lokaler MQTT-Broker.
  Lokale Geräte sind von unterwegs nur über Tailscale erreichbar (Tailscale-App auf dem Handy, Subnetzroute zum Heimnetz).
- **Menü:** Neu laden, Verbindung/Status (Profil Cloud/LAN/Tailscale mit Hinweisen), Akku-Optimierung ausschalten (wichtig, damit Android den Dienst nicht beendet),
  Dienst neu starten, Autostart.
- **Nicht gleichzeitig regeln:** Läuft zen-one zusätzlich auf Pi oder PC mit Schreibzugriff auf dieselben Geräte, nur auf einer Seite die Regelung einschalten.

## Technik

| Teil | Ort |
|---|---|
| Node-18-Bundle (esbuild, `node:sqlite` → sql.js) | `tools/build-node-bundle.sh`, `node-compat/` |
| Kompatibilitätstest Statistik (node:sqlite ↔ sql.js) | `tests/run-stats-compat.sh` |
| Android-Projekt (Java, JNI, CMake) | `app/` |
| Build + Signierung | `.github/workflows/android-apk.yml` (APK `zen-one-android.apk` am Release) |

Plattform-Schalter in zen-one (Umgebungsvariablen, ändern nichts an Pi/Windows/ESP): `ZENDURE_HOST` (Bind-Adresse),
`ZENDURE_LOCAL_IPS` (eigene IPs für den LAN-Scan), `ZENDURE_NO_UPDATE=1` (Update über neue APK statt Git).

Verlauf/Statistik liegt in der App (sql.js, wird jede Minute in die Datei geschrieben).
Updates: neue APK von GitHub (Releases) über die alte installieren; die Signatur bleibt gleich.
