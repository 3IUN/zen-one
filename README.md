<p align="center"><img src="logo.svg?v=4" alt="ZEN ONE" width="440"></p>

<p align="center"><img src="docs/zen-one-flow.svg" alt="ZEN ONE regelt: Solar, Netz, Haus und Speicher als bewegter Energiefluss" width="720"></p>

<table align="center">
<tr>
<td align="center"><b>Kiosk-Modus</b><br><sub>Vollbild</sub></td>
<td align="center"><b>Dashboard</b><br><sub>Statistik und Bericht</sub></td>
<td align="center"><b>Konfigurator</b><br><sub>Einstellungen</sub></td>
</tr>
<tr>
<td><a href="docs/dashboard-kiosk.jpg"><img src="docs/thumb-kiosk.jpg" alt="ZEN ONE im Kiosk-Modus (Vollbild)" width="260"></a></td>
<td><a href="docs/dashboard.jpg"><img src="docs/thumb-dashboard-bericht.jpg" alt="ZEN ONE Dashboard" width="260"></a></td>
<td><a href="docs/configurator.jpg"><img src="docs/thumb-konfigurator.jpg" alt="ZEN ONE Konfigurator" width="260"></a></td>
</tr>
</table>
<p align="center"><sub>Bild anklicken für die volle Größe</sub></p>

# ZEN ONE – Zendure Nulleinspeisung lokal regeln (Windows, Linux, Raspberry Pi, macOS, Android, ESP32)

**ZEN ONE regelt deinen Zendure-Speicher auf Nulleinspeisung – lokal, ohne Cloud-Zwang und ohne Home Assistant.** Regler, Dashboard und Konfigurator für Zendure SolarFlow (800 Pro, 2400 AC/AC+/Pro u. a.), Hyper 2000, Hub, AIO und Ace in einem Programm. Es läuft unter **Windows**, **Linux**, auf dem **Raspberry Pi**, unter **macOS**, als **Android-App** und als **ESP32-S3-Firmware**. Das Dashboard öffnest du im Browser von Handy, Tablet, PC oder als Kiosk auf dem Echo Show.

| Ordner | Edition | Technik |
|---|---|---|
| [`pi/linux`](pi/linux/README.md) | **Pi / Linux / Windows / macOS** – volle Edition | Node.js ≥ 24, TypeScript, keine npm-Pakete |
| [`esp`](esp/README.md) | **ESP32-S3** – eigenständige Firmware mit gleicher Oberfläche und fast gleichem Funktionsumfang (ohne zweites Zendure-Konto), inkl. OTA | Arduino C++, LittleFS |
| [`android`](android/README.md) | **Android-App „ZEN ONE“** – zen-one läuft komplett im Handy | Java + nodejs-mobile, WebView |
| [`android-wrapper`](android-wrapper/README.md) | **Android-App „ZEN ONE Wrapper“** – zeigt das Dashboard deines Pi im Vollbild, wechselt selbst zwischen Heimnetz und Tailscale | Java, WebView (ca. 1 MB) |
| [`widget-win`](widget-win/README.md) | **Windows-Widget** – das Dashboard als rahmenloses Widget auf dem Desktop | Electron |

**Hintergrund und Befehle:** Im [Wiki](https://github.com/3IUN/zen-one/wiki) stehen alle Befehle je Gerät und die Cloud-Anbindung (inkl. zweites Konto und D0-Zähler).

## Das kann ZEN ONE

- **Regelung:** Nulleinspeisung nach der Netzmessung (Shelly Pro 3EM, Zendure Smart Meter, HomeWizard, Tasmota, eigener HTTP-Zähler), Verteilung auf mehrere Geräte, Zeitplan mit Sonnenzeiten, PV-Prognose (Forecast.Solar, Solcast). **Dry-Run ist Standard:** erst rechnen und loggen, bis du ihn ausschaltest.
- **Schutz geht vor:** Zellspannungs-Schutz, Kälte-Weckruf und Kalibrierung haben Vorrang vor manuellem Laden/Entladen, das wiederum vor Ladefenster und Regelung (jeweils nur, wenn eingeschaltet).
- **Geräte:** lokal per HTTP oder MQTT (SolarFlow, Hyper, AIO, Ace, Hub), wahlweise über die Zendure-Cloud, auch mit **zwei Konten oder Servern**. Geräte ohne Akku (reine Wechselrichter) gelten als „voll“ und nie als offline. Auf dem ESP läuft ein eigener MQTT-Broker für bis zu 3 Geräte. **Alles lässt sich mischen:** Jedes Gerät hat seine eigene Verbindung (HTTP lokal, MQTT lokal oder Zendure-Cloud), und **eine** gemeinsame Regelung steuert alle zusammen, zum Beispiel einen SolarFlow per HTTP, einen Hyper per lokalem MQTT und ein Cloud-Gerät.
- **Dashboard:** Energiefluss mit Wetter, Sonne, Mond und Sternen, Ansicht Vollansicht oder Kompakt, Kiosk-Modus (für Alexa/Silk optimiert).
- **Verbraucher (Shelly):** Shelly-Steckdosen und -Schalter lokal einbinden (Gen2/Plus, ohne Cloud), zum Beispiel Wallbox, Trockner oder Kühlschrank. Jeder bekommt Name, Symbol und eine Kachel im Dashboard. Du wählst, ob er im Hausverbrauch mitgezählt wird. Ein Auto zählt pro zusammenhängendem Ladevorgang (Anzahl, Durchschnitt, letzter Vorgang, Summe pro Nacht), andere pro Tag. Im Bericht hat jeder Verbraucher einen eigenen Block.
- **Solar und externer Akku über Shelly:** Ein Shelly an einem fremden Wechselrichter zählt als Solarquelle, ein Shelly mit Richtungsmessung (PM Mini, Pro EM) als externer Akku. Die Werte gehen in Solar, Batterie geladen/entladen und Hausverbrauch ein, jeder bekommt eine Kachel und einen Berichtsblock. Die Regelung bleibt unverändert. Mehr dazu im [Wiki](https://github.com/3IUN/zen-one/wiki/Shelly-einbinden).
- **Auswertung:** Statistik, Bericht mit Kalender und Tagesarchiv, CSV/PDF-Export. Der Verlauf reicht 30 Tage zurück (5-Minuten-Raster, auf dem ESP 15-Minuten-Raster), die Tageswerte bleiben dauerhaft.
- **Überwachung:** Watchdog mit Meldungen per Signal/WhatsApp (CallMeBot) oder Webhook, Morgen- und Abendbericht.
- **Update** per Knopf im Dashboard.

## Häufige Fragen

**Wie regle ich Zendure auf Nulleinspeisung, ohne Home Assistant?**
Mit ZEN ONE. Das Programm liest deinen Netzzähler (Shelly Pro 3EM, Zendure Smart Meter, HomeWizard, Tasmota oder einen eigenen HTTP-Zähler) und steuert die Speicher direkt, lokal über die zenSDK-Schnittstelle (HTTP) oder über MQTT. Home Assistant und die Zendure-Cloud brauchst du nicht. Anleitung: [Zendure Nulleinspeisung ohne Home Assistant](https://github.com/3IUN/zen-one/wiki/Zendure-Nulleinspeisung-ohne-Home-Assistant).

**Gibt es eine Zendure-Steuerung für Windows?**
Ja. `zen-one-win-x64.exe` aus dem [Release](https://github.com/3IUN/zen-one/releases/latest) laden und starten, der Browser öffnet das Dashboard. Siehe [Zendure-Steuerung unter Windows](https://github.com/3IUN/zen-one/wiki/Zendure-Steuerung-unter-Windows).

**Läuft die Zendure-Regelung auf Linux und dem Raspberry Pi?**
Ja, als Dienst mit Node.js. Siehe [Zendure-Regelung auf Raspberry Pi und Linux](https://github.com/3IUN/zen-one/wiki/Zendure-Regelung-auf-Raspberry-Pi-und-Linux).

**Kann ich Zendure lokal steuern, ganz ohne Cloud?**
Ja. SolarFlow und Hyper sprechen lokal per HTTP (zenSDK), Hyper, Hub, AIO und Ace auch per lokalem MQTT. Die Cloud ist nur für Geräte nötig, die sonst nicht erreichbar sind, zum Beispiel eine Insel-Anlage. Jedes Gerät hat seine eigene Verbindung, eine Regelung steuert alle.

**Welche Zendure-Geräte werden unterstützt?**
SolarFlow (800 Pro, 2400 AC, 2400 AC+, 2400 Pro u. a.), Hyper 2000, Hub, AIO und Ace.

**Kann ich Shelly als Verbraucher, Solarquelle oder Akku einbinden?**
Ja, lokal und nur lesend: zum Beispiel Auto-Ladegerät, fremder Wechselrichter oder externer Akku. Siehe [Shelly einbinden](https://github.com/3IUN/zen-one/wiki/Shelly-einbinden).

**Gibt es ein Dashboard und eine Statistik?**
Ja: Energiefluss in Echtzeit, Statistik, Bericht mit Tagesarchiv, CSV/PDF-Export und ein Kiosk-Modus für Tablets und den Echo Show.

## Installation

### Raspberry Pi / Linux

```bash
cd pi/linux
node src/main.ts          # → http://localhost:8080/
```

Beim ersten Start entsteht `data/config.json` (Dry-Run an). Der Assistent im Konfigurator führt durch Netzmessung, Geräte und Regelung. Als Dienst: Vorlage `pi/linux/deploy/zendure-one.service`. Einzelheiten: [`pi/linux/README.md`](pi/linux/README.md).

### Windows

1. `zen-one-win-x64.exe` aus dem [neuesten Release](https://github.com/3IUN/zen-one/releases/latest) laden und in einen Ordner legen.
2. Doppelklick: Der Browser öffnet `http://localhost:8080` (abschalten mit `set ZENDURE_NO_BROWSER=1`). Daten und Logs liegen im Unterordner `data\`.

Die exe ist **nicht signiert**. Bei der SmartScreen-Meldung „Windows hat den Computer geschützt“ auf **Weitere Informationen → Trotzdem ausführen** klicken, oder Rechtsklick auf die Datei → Eigenschaften → **Zulassen**.

### macOS (Apple Silicon und Intel)

Das Paket bringt alles mit, Node muss nicht installiert sein. Im [neuesten Release](https://github.com/3IUN/zen-one/releases/latest) laden: **`zen-one-macos-arm64.zip`** (M1 und neuer) oder **`zen-one-macos-x64.zip`** (Intel). Welcher Chip? Apfel-Menü → „Über diesen Mac“.

1. Zip entpacken.
2. Einmalig die Download-Markierung entfernen (Ordnername ggf. anpassen):
   ```
   xattr -dr com.apple.quarantine ~/Downloads/zen-one-macos-arm64
   ```
   Alternativ: Systemeinstellungen → Datenschutz & Sicherheit → „Trotzdem öffnen“.
3. `Starten.command` doppelklicken. Das Dashboard öffnet sich unter `http://localhost:8080/`.
4. Dauerbetrieb: `Autostart-einrichten.command` startet zen-one beim Anmelden und nach Abstürzen (launchd, Log `~/Library/Logs/zen-one.log`). Entfernen mit `Autostart-entfernen.command`.

Einstellungen und Statistik liegen in `~/Library/Application Support/zen-one`. Das Paket enthält das offizielle `node` von nodejs.org; die Skripte von zen-one sind nicht notarisiert, deshalb Schritt 2. Der Mac-Build wird beim Bauen kurz gestartet, auf einem echten Mac aber bisher kaum erprobt – Rückmeldungen willkommen.

**iPad/iPhone:** Der Regler läuft dort nicht. Als Anzeige geht es: Dashboard in Safari öffnen und über „Zum Home-Bildschirm“ ablegen.

### Android (zwei Apps)

- **`zen-one-android.apk` – ZEN ONE:** führt zen-one im Handy aus. Startet immer im Modus „Nur Anzeige“. Nur hier gibt es zusätzlich die Zähler „Shelly über die Shelly-Cloud“ und „Zendure Smart Meter D0 über die Cloud“.
- **`zen-one-wrapper.apk` – ZEN ONE Wrapper:** zeigt das Dashboard deines Pi im Vollbild, im Heimnetz über die LAN-Adresse, sonst über Tailscale. Beim ersten Start trägst du beide Adressen ein.

Die APKs sind mit eigenem Schlüssel signiert, aber nicht im Play Store:

1. APK herunterladen und öffnen.
2. Fragt Android „Aus dieser Quelle installieren?“: **Einstellungen** → für Browser bzw. Datei-Manager **„Apps aus dieser Quelle zulassen“** einschalten, zurück, **Installieren**. (Je nach Hersteller: „Unbekannte Apps installieren“ unter Einstellungen → Apps → Spezieller App-Zugriff.)
3. Meldet Google Play Protect „nicht verifiziert“: **Mehr Details → Trotzdem installieren**.
4. Update: neue APK über die alte installieren, die Daten bleiben. Zeigt der Datei-Manager eine alte Kopie, die Datei umbenennen oder neu laden. Die Version steht in der ZEN-ONE-App unter Menü → Info.
5. In der App „ZEN ONE“: Menü → **Akku-Optimierung ausschalten**, sonst beendet Android den Dienst.

Das Menü beider Apps liegt hinter dem pulsierenden Punkt oben links im Dashboard. Details: [`android/README.md`](android/README.md), [`android-wrapper/README.md`](android-wrapper/README.md).

### Widgets

- **Windows-Desktop-Widget:** `zen-one-widget-win-x64.exe` aus dem Release starten, Adresse deines ZEN ONE eintragen. Rahmenlos, in der Größe veränderbar, der Rand läuft durchsichtig aus. Anleitung und Rechenbedarf: [`widget-win/README.md`](widget-win/README.md).
- **Android-Startbildschirm-Widget:** steckt in der App „ZEN ONE Wrapper“. APK über die alte installieren, dann Startbildschirm lange drücken → Widgets → „ZEN ONE Widget“. Je größer du es ziehst, desto mehr zeigt es: Ring, Solar, Netz, je Speicher eine Kachel, Verbraucher, Wetter. Details: [`android-wrapper/README.md`](android-wrapper/README.md#startbildschirm-widget).

### ESP32-S3

Firmware `zen_one_esp32.bin` aus dem Release, Einrichtung und Flashen: [`esp/README.md`](esp/README.md).

## Wichtig für alle Versionen: Zendure-Cloud

> ⚠️ **Zendure-Cloud nur an einer Stelle je Konto!** Ein Zendure-Konto verträgt nur **eine** Cloud-Verbindung gleichzeitig. Läuft die Cloud zugleich in zen-one auf Pi/PC, in der Android-App oder in Home Assistant, werfen sich die Verbindungen gegenseitig hinaus und die Geräte erscheinen **offline** (zen-one meldet „Verbindung wird immer wieder getrennt“). Schalte die Cloud nur an einer Stelle ein.

## Oberfläche öffnen

Die Oberfläche ist eine Web-App und läuft in jedem Browser im Heimnetz: `http://<IP-des-Rechners>:8080/` (ESP: `http://<ESP-IP>/`). Ein Login ist standardmäßig nicht nötig.

**Als App installieren (PWA):** Android (Chrome): Menü ⋮ → „Zum Startbildschirm hinzufügen“ bzw. „App installieren“, die App startet dann im Vollbild. Windows (Edge): „… → Apps → Diese Website als App installieren“. iPad/iPhone (Safari): Teilen → „Zum Home-Bildschirm“. Der Konfigurator hat dafür den Knopf „📱 Als App installieren“. Voraussetzung ist HTTPS, z. B. über Tailscale (`tailscale serve --https=<port> http://127.0.0.1:8080`).

## Dashboard (`/`)

**Energiefluss:** Solar, Netz, Haus (Kreis in der Mitte) und alle Speicher als Kacheln. Die Linien zeigen die Richtung: Solar gelb, Bezug rot, Einspeisung grün, Entladen blau, Laden türkis. Die Netzkachel zeigt immer den echten Netzwert; im Bereich ±20 W steht „Ausgeglichen“.

**Geräte-Kachel:** Leistung, Zustand, Ladestand mit Min-/Max-Marken, verfügbare Energie bis minSoc. Tippen auf die Ladestand-Leiste zeigt die kleinste und größte Zellspannung, nochmal Tippen zurück. „100 %: vor X Tagen“ zeigt die letzte Vollladung (grün unter 7 Tage, gelb bis 20, rot darüber; Tippen zeigt das Datum). Ein kleines Symbol am Namen zeigt die Anbindung: Haus = HTTP lokal, Funk = MQTT über den lokalen Broker, Wolke = Zendure-Cloud.

**Status der Kachel:** Offline · Nur Anzeige (violett: das Gerät nimmt nicht an der Steuerung teil, Regelung und Automatiken schreiben nichts ans Gerät; Laden, Entladen und minSoc stellst du im Popup von Hand ein) · Manuell laden · Manuell entladen · Kalibrierung · Ladung · Entladung · Inaktiv.

**Bedienung**

| Element | Wirkung |
|---|---|
| **ZEN ONE** (oben links) | Klappt die Bereiche unter dem Energiefluss ein/aus |
| **Temperatur** | Wetter-Hintergrund: aus → low (schont schwache Grafikchips) → voll. Die Wahl merkt sich der Browser je Adresse |
| **Kachel-Symbol** (links neben ⛶) | Wechselt zwischen **Vollansicht** und **Kompakt** (türkis = Kompakt). Kompakt ist für kleine Bildschirme wie 7-Zoll-Tablets, quer und hochkant: Ring mit Verbrauch und Autarkie, Solar und Netz nebeneinander, Geräte darunter, ohne Verbindungslinien. Status, Build und Konfigurator-Link stehen dann im Fuß. Zum Erzwingen: `?ansicht=ring`, `?ansicht=flow`, `?ansicht=auto` |
| **⛶** | Kiosk-Modus: Vollbild und Bildschirm wachhalten (auf Alexa/Silk nötig); türkis, solange aktiv |
| **K** | Konfigurator |
| **Update** | Erscheint nur bei neuem Release: lädt es und startet neu. `data/` bleibt unberührt. Startet kein Dienstmanager den Prozess neu, musst du ihn von Hand starten |
| **Kachel antippen** | Detailfenster (siehe unten) |

Der Hintergrund zeigt Tageszeit und Wetter (Open-Meteo): Sonne und Mond mit echter Phase (NASA-Foto), Sterne nach Standort und Uhrzeit, Wolken, Nebel, Regen, Schnee, Gewitter. Am Logo gibt es Saison-Deko als feste Grafik ohne Animation: Weihnachtsmütze (20.11.–30.12.), Feuerwerk (31.12./1.1.), Hasenohren und Ei (Ostern).

**Detailfenster**
- **Solar:** Erzeugung, Solar heute, Prognose heute/morgen, Eingang je Gerät, Tages-Chart.
- **Netz:** Leistung, Bezug/Einspeisung heute, Chart, Schieberegler für den Netz-Sollwert (−500 bis +500 W, Übernahme nach 5 s).
- **Haus:** Verbrauch, Autarkie/Eigenverbrauch, Herkunft des Stroms, Chart.
- **Gerät:** Ladestand, WLAN-Signal, Leistung, Vorgabe der Regelung, verfügbar bis minSoc, Ladegrenzen, Zustand, letzte Vollladung, Akkupacks (Ladestand, Zellspannung, Temperatur), Chart. Dazu die **Steuerung**: minSoc (5–80 %, wird nach 5 s übernommen), „Nimmt an der Steuerung teil“, „Entladen erlauben“, „Netzladen erlauben“ und **manuelles Laden/Entladen** mit fester Leistung. Das Popup lehnt einen Start ab, wenn das Gerät leer oder voll ist oder ein Schutz aktiv ist, und begründet einen automatischen Stopp.

**Unter dem Fluss:** Statistik 24 h, Energie je Tag, Chart-Tabs (Energie, Leistung, Solar/Batterie/Netz, typischer Tagesverlauf, Regelgüte, Stellbefehle, Störungen, Zyklusdauer), Bericht mit Kalender (von–bis), Tages-Tabelle und Download (CSV/PDF), Log mit Download, Sollwert und Netzsaldo im Zeitverlauf, Ladestand je Akku. Die **Plansperre** hält einen vollen Akku gesperrt, bis alle Geräte voll sind. Fußzeile: Solar heute, Bezug, Einspeisung, Batterie geladen/entladen, Haus heute.

## Konfigurator (`/setup.html`)

Beim ersten Öffnen startet ein **Assistent** (Netzmessung → Geräte → MQTT → Benachrichtigungen → Regelung), danach öffnen die Einstellungen. Mit `?mode=wizard` bzw. `?mode=settings` erzwingst du eine Ansicht. **Speichern** übernimmt nur Änderungen; dazu Export, Import und Neustart.

- **Netzmessung:** Shelly Pro 3EM (RPC), Zendure Smart Meter, HomeWizard, Tasmota u. a. per Vorlage oder HTTP-JSON (URL, Feld, invertiert). In der Android-App zusätzlich Shelly-Cloud und Zendure D0.
- **Geräte:** HTTP oder MQTT, IP bzw. Prodkey/DeviceId, Name, minSoc/maxSoc, maxOutput/maxInputPower, Kapazität, Off-Grid-Modus, **Regelung an/aus** je Gerät, **Akku** (automatisch / vorhanden / kein Akku), Testknöpfe. Der **Netzwerkscan** liest Grenzen, Leistung und Kapazität direkt vom Gerät.
- **MQTT:** externer Broker (Host, Port, Benutzer, Passwort), auf dem ESP optional der eingebaute Broker. **Zendure-Cloud:** Schalter und apptoken. Jedes Gerät hat eine eigene **Verbindung** (HTTP lokal / MQTT lokaler Broker / MQTT Zendure-Cloud). Beim Umstellen ergänzt zen-one die IDs über die IP aus der Zendure-Cloud.
- **Zweites Zendure-Konto oder anderer Server:** Hängen Geräte in einem zweiten Konto oder an einem anderen Server, trägst du dort den **apptoken des zweiten Kontos** ein. **Reihenfolge genau einhalten:** erst den zweiten apptoken eintragen und speichern, danach die Geräte hinzufügen. Sonst lehnt der erste Server das Abonnieren ab und der zweite verbindet sich nicht. Server, Benutzer, Passwort und Client-ID des zweiten Kontos sind vorausgefüllt und änderbar.
- **Gerätesicherheit:** Zellspannungs-Schutz (Entladen sperren unter … V, freigeben über … V), Kälte-Weckruf, Auto-Kalibrierung (regelmäßige Vollladung).
- **Regelung:** gruppiert in Grundparameter, Entladen, Laden, Balance und Richtung, mit Erklärung je Wert. „Auf Standardwerte zurücksetzen“ steht am Ende des Abschnitts und fragt nach.
- **Zeitplan:** Fenster mit Tagen und Uhrzeiten (auch Sonnenauf-/-untergang mit Versatz), Modi zero/fixed/charge/locked, Verhalten außerhalb, Ausschluss einzelner Geräte, minSoc-Reserve je Monat.
- **Benachrichtigungen und Watchdog:** Signal/WhatsApp (CallMeBot) oder Webhook. Hauptschalter „Watchdog aktiv“ und je Ereignis wählbar: offline, voll, Pack-Spannung, Temperatur (zu heiß/zu kalt), Heizung, Kalibrierung, Morgen-/Abendbericht.
- **Standort** (Breite/Länge für Sonnenzeiten, Prognose, Kälte-Weckruf) und **PV-Prognose** (Forecast.Solar, Solcast oder aus; Neigung, Azimut, kWp).
- **Erzeuger und Speicher (Shelly):** Art (Solarquelle oder externer Akku), Name, IP-Adresse, Kanal oder Phase (auch mehrere, werden addiert), Schwelle; beim Akku „Vorzeichen umkehren“.
- **Verbraucher (Shelly):** Name, IP-Adresse, Symbol (17 zur Auswahl), Kanal oder Phase (auch mehrere, z. B. ein 3EM-63 mit drei Phasen), Schwelle für „läuft“, Zählweise (pro Ladevorgang oder pro Tag), „Im Hausverbrauch mitzählen“. „Testen“ liest den Shelly einmal. Entfernte Verbraucher verschwinden sofort, ihre Daten werden nach 30 Tagen gelöscht.
- **Hilfe & Bug melden:** Der Bericht enthält Version, Edition, System, Geräte, Regelparameter und einen Log-Ausschnitt. Passwörter, Tokens und Keys sind geschwärzt, Seriennummern gekürzt, Koordinaten gekürzt (`52.***14`). Er lässt sich auf GitHub melden (Formular vorausgefüllt), als .txt speichern, kopieren oder als Log herunterladen.

## Struktur

```
pi/linux/        Node-Edition (src, web, tests, tools, deploy)
esp/             ESP32-S3-Edition (Arduino-Sketch, Partitionen)
android/         Android-App ZEN ONE (nodejs-mobile, Vordergrunddienst, WebView)
android-wrapper/ Android-App ZEN ONE Wrapper (Vollbild-Viewer, LAN/Tailscale)
widget-win/      Windows-Desktop-Widget (Electron)
```

## Lizenz

MIT – siehe [LICENSE](LICENSE).
