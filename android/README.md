# ZEN ONE für Android

Die App führt zen-one (Regler, Dashboard, Konfigurator) **lokal im Handy** aus. Dazu läuft die Codebasis aus `pi/linux` in einer eingebetteten Node-18-Laufzeit ([nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile)) als Vordergrunddienst. Das Dashboard erscheint in einer WebView unter `http://127.0.0.1:8080` und ist nur lokal erreichbar. Installation: [Haupt-README → Android](../README.md#android-zwei-apps).

- **Start immer im Modus „Nur Anzeige“ (`dryRun`).** Die Regelung schreibt erst, wenn du ihn im Konfigurator ausschaltest.
- **Geräteanbindung** je Gerät im Konfigurator: Zendure-Cloud (geht in jedem Netz), HTTP oder lokaler MQTT-Broker. Lokale Geräte erreichst du unterwegs nur über Tailscale (Tailscale-App auf dem Handy, Subnetzroute ins Heimnetz).
- **Menü:** Neu laden, Verbindung/Status (Profil Cloud/LAN/Tailscale mit Hinweisen), Akku-Optimierung ausschalten (wichtig, sonst beendet Android den Dienst), Dienst neu starten, Autostart.
- **Nicht gleichzeitig regeln:** Läuft zen-one zusätzlich auf Pi oder PC mit Schreibzugriff auf dieselben Geräte, schalte die Regelung nur auf einer Seite ein.
- **Cloud nur an einer Stelle:** Läuft die Zendure-Cloud desselben Kontos zusätzlich auf Pi, PC, Home Assistant oder einem zweiten Handy, gehen die Geräte offline.
- **Statistik** liegt in der App (sql.js, wird jede Minute in die Datei geschrieben).
- **Update:** neue APK von GitHub über die alte installieren; die Signatur bleibt gleich. Der Update-Knopf im Dashboard ist hier aus (`ZENDURE_NO_UPDATE=1`).

## Zendure Smart Meter D0 über die Cloud (nur Android, experimentell)

Unter *Netzmessung* gibt es nur in dieser App den Zählertyp „Zendure Smart Meter D0 über die Cloud (Konto, inoffiziell)“. Er liest den Zähler nur lesend über das Zendure-Konto (E-Mail und Passwort): Login → Geräteliste → Zählerwert, dazu live per MQTT. Auf Pi, Windows und ESP ist der Typ nicht verfügbar (der Server lehnt ihn ohne `ZENDURE_ANDROID=1` ab).

- **Inoffiziell:** Die Zendure-App-Schnittstelle ist nicht dokumentiert und kann sich jederzeit ändern.
- **Zweitkonto empfohlen:** Beim Login mit dem Hauptkonto wird die Zendure-App auf dem Handy abgemeldet. Am besten legst du ein zweites Zendure-Konto an und gibst die Anlage dafür frei.
- **Lokal ist besser:** Im Heimnetz liefert der D0 den Wert lokal im 1-Sekunden-Takt. Die Cloud-Variante ist für unterwegs gedacht.
- Das Protokoll ist dem Projekt [Ebenhoeh80/zendure_cloud](https://github.com/Ebenhoeh80/zendure_cloud) (Apache License 2.0) nachempfunden. Code: `pi/linux/src/io/zendure_account.ts`.

## Shelly über die Shelly-Cloud (nur Android)

Unter *Netzmessung* gibt es außerdem „Shelly (3EM u. a.) über die Shelly-Cloud“. Eingetragen werden Server, Autorisierungsschlüssel (Shelly-App → Benutzereinstellungen → Autorisierungs-Cloud-Schlüssel) und Geräte-ID. zen-one nutzt die offizielle [Cloud-Control-API](https://shelly-api-docs.shelly.cloud/cloud-control-api/) nur lesend. Die Cloud erlaubt etwa einen Abruf pro Sekunde und liefert den Wert mit einigen Sekunden Verzögerung. Lokal im Heimnetz regelt zen-one genauer. Auf Pi, Windows und ESP bleiben die Zähler lokal.

## Technik

| Teil | Ort |
|---|---|
| Node-18-Bundle (esbuild, `node:sqlite` → sql.js) | `tools/build-node-bundle.sh`, `node-compat/` |
| Kompatibilitätstest Statistik (node:sqlite ↔ sql.js) | `tests/run-stats-compat.sh` |
| Android-Projekt (Java, JNI, CMake) | `app/` |
| Build und Signierung | `.github/workflows/android-apk.yml` (APK `zen-one-android.apk` am Release) |

Plattform-Schalter (Umgebungsvariablen, ändern nichts an Pi/Windows/ESP): `ZENDURE_HOST` (Bind-Adresse), `ZENDURE_LOCAL_IPS` (eigene IPs für den LAN-Scan), `ZENDURE_NO_UPDATE=1`.
