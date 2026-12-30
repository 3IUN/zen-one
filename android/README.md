# ZEN ONE für Android

Die App führt zen-one (Regler, Dashboard, Konfigurator) **lokal im Handy** aus. Dazu läuft die unveränderte

Das Dashboard bringt die Ansicht **Vollansicht / Kompakt** mit (Symbol neben dem Vollbild-Knopf): Kompakt ist für kleine Bildschirme, auch hochkant.
zen-one-Codebasis (`pi/linux`) in einer eingebetteten Node-18-Laufzeit ([nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile))
als Vordergrunddienst; das Dashboard erscheint in einer WebView unter `http://127.0.0.1:8080` (nur lokal erreichbar).

- **Start immer im Modus „Nur Anzeige“ (`dryRun`)**, wie bei allen Varianten. Die Regelung schreibt erst, wenn du es im Konfigurator ausschaltest.
- **Geräteanbindung** wie überall je Gerät im Konfigurator: Zendure-Cloud (funktioniert in jedem Netz), HTTP oder lokaler MQTT-Broker.
  Lokale Geräte sind von unterwegs nur über Tailscale erreichbar (Tailscale-App auf dem Handy, Subnetzroute zum Heimnetz).
- **Menü:** Neu laden, Verbindung/Status (Profil Cloud/LAN/Tailscale mit Hinweisen), Akku-Optimierung ausschalten (wichtig, damit Android den Dienst nicht beendet),
  Dienst neu starten, Autostart.
- **Nicht gleichzeitig regeln:** Läuft zen-one zusätzlich auf Pi oder PC mit Schreibzugriff auf dieselben Geräte, nur auf einer Seite die Regelung einschalten.

> ⚠️ **Nur eine App mit Cloud-Zugang!** Pro Zendure-Konto ist nur **eine** Cloud-Verbindung gleichzeitig möglich. Läuft die Cloud zusätzlich auf Pi, PC, Home Assistant oder einem zweiten Handy, gehen die Geräte **offline**.

## Installation

Die APK ist nicht im Play Store. Installation siehe [Haupt-README → Android](../README.md#android-zwei-apps) (Quelle zulassen, ggf. Play Protect „Trotzdem installieren“). Updates: neue APK über die alte installieren.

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

## Zendure Smart Meter D0 über die Cloud (nur Android, experimentell)

Nur in dieser App gibt es unter *Netzmessung* den Zählertyp „Zendure Smart Meter D0 über die Cloud (Konto, inoffiziell)“.
Er liest den Zähler über das Zendure-Konto (E-Mail und Passwort), nur lesend: Login → Geräteliste → Zählerwert, dazu live per MQTT.
Auf Pi, Windows und ESP ist der Typ nicht verfügbar (der Server lehnt ihn ohne `ZENDURE_ANDROID=1` ab).

- **Inoffiziell:** Die Zendure-App-Schnittstelle ist nicht dokumentiert und kann sich jederzeit ändern.
- **Zweitkonto empfohlen:** Beim Login mit dem Hauptkonto wird die Zendure-App auf dem Handy abgemeldet. Am besten ein zweites Zendure-Konto anlegen und die Anlage dafür freigeben.
- **Lokal ist besser:** Im Heimnetz liefert der D0 den Wert lokal im 1-Sekunden-Takt; die Cloud-Variante ist für unterwegs gedacht.
- Das Protokoll ist dem Projekt [Ebenhoeh80/zendure_cloud](https://github.com/Ebenhoeh80/zendure_cloud) (Apache License 2.0) nachempfunden; Code: `pi/linux/src/io/zendure_account.ts`.

## Shelly über die Shelly-Cloud (nur Android)

Unter *Netzmessung* gibt es außerdem „Shelly (3EM u. a.) über die Shelly-Cloud“. Eingetragen werden Server, Autorisierungsschlüssel
(Shelly-App → Benutzereinstellungen → Autorisierungs-Cloud-Schlüssel) und Geräte-ID. Es wird die offizielle
[Cloud-Control-API](https://shelly-api-docs.shelly.cloud/cloud-control-api/) nur lesend genutzt. Die Cloud erlaubt etwa einen Abruf pro Sekunde
und liefert den Wert mit einigen Sekunden Verzögerung; lokal im Heimnetz regelt zen-one genauer. Auf Pi, Windows und ESP bleiben die Zähler lokal.

