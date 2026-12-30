<p align="center"><img src="logo.svg?v=4" alt="ZEN ONE" width="440"></p>

<p align="center"><b>1. Kiosk-Modus – Vollbild</b></p>
<p align="center"><img src="docs/dashboard-kiosk.jpg?v=3" alt="ZEN ONE Dashboard (Kiosk-Ansicht mit MQTT-Gerät)" width="520"></p>
<p align="center"><b>2. Dashboard</b></p>
<p align="center"><img src="docs/dashboard.jpg?v=3" alt="ZEN ONE Dashboard" width="420"></p>
<p align="center"><b>3. Konfigurator</b></p>
<p align="center"><img src="docs/configurator.jpg?v=5" alt="ZEN ONE Konfigurator" width="420"></p>

# ZEN ONE

**Ein Dienst, ein Gerät** — Zendure-/SolarFlow-Regler, Dashboard, Konfigurator, Statistik und Bericht.

Im Repo liegen mehrere Editionen:

| Ordner | Edition | Technik |
|---|---|---|
| [`pi/linux`](pi/linux/README.md) | **Pi / Linux / Windows / macOS** — volle Edition (Regler, Dashboard, Energiefluss, Konfigurator, Zeitplan, Watchdog, Benachrichtigungen, Statistik, Bericht, MQTT, Update-Check) | Node.js ≥ 24, natives TypeScript, keine npm-Pakete, node:sqlite |
| [`esp`](esp/README.md) | **ESP32-S3** — eigenständige Firmware mit gleichem API (Regler, Dashboard, Konfigurator, Bericht, OTA) | Arduino C++, LittleFS, WebServer |
| [`android`](android/README.md) | **Android-App „ZEN ONE“** — zen-one läuft komplett im Handy (Regler, Dashboard, Konfigurator), Cloud-Zähler für Shelly und Zendure D0 | Java + nodejs-mobile (Node 18), WebView |
| [`android-wrapper`](android-wrapper/README.md) | **Android-App „ZEN ONE Wrapper“** — zeigt das Dashboard deines Pi im Vollbild, wechselt automatisch zwischen Heimnetz und Tailscale | Java, WebView (ca. 1 MB) |

## Highlights

- **Ein Dienst, ein Gerät** — Regler, Dashboard, Konfigurator, Statistik, Bericht, Watchdog, MQTT und Update; auf Raspberry Pi/Linux **und** als eigenständige ESP32-S3-Firmware (inkl. OTA)
- **Für Alexa optimiert** — läuft als Kiosk auf dem Echo Show (WallPanel/Kiosk-Mode), kompakte Optik für Silk; **auch für kleine Bildschirme** geeignet
- **MQTT** — eingebauter Broker auf dem ESP (bis 3 Geräte) inkl. z-one als Teilnehmer; MQTT-Geräte (Hyper, AIO, Ace, Hub, SolarFlow); externer Broker bleibt möglich
- **Bericht** — Kalender (von–bis), 24-h-Ring, Tagesarchiv (ESP 10 Jahre, Pi dauerhaft)
- **Steuerung unverändert** — die bewährte Regelung bleibt unverändert; Erweiterungen (Teilnahme an der Steuerung, Geräte ohne Akku, Zellspannungs-Schutz u. a.) sind davon getrennt
- **Schutz geht vor** — Kälte-Weckruf, Kalibrierung und Zellspannungs-Schutz haben Vorrang vor manuellem Laden/Entladen (nur wenn der jeweilige Schutz eingeschaltet ist)
- **Zendure-Cloud (optional)** — Geräte, die nur über die Zendure-Cloud erreichbar sind, werden über den Cloud-MQTT-Broker mitgeregelt; je Gerät wählbar (lokal oder Cloud); nicht gleichzeitig mit der zendure_ha-Cloud desselben Kontos. Pi/Linux/Windows-Edition
- **Geräte ohne Akku** (reine Wechselrichter) bleiben erreichbar und werden als „voll“ behandelt (kein Laden, Einspeisen möglich)
- **Dry-Run als Standard**, Update-Check + OTA

## Die Oberfläche

Die Oberfläche (Dashboard, Konfigurator, Bericht) wird als **lokale Web-App** ausgeliefert und lässt sich von **jedem Gerät im eigenen Netzwerk per Browser öffnen** – Handy, Tablet, PC oder Echo Show/Kiosk. Einfach die Adresse `http://<IP-des-Pi>:8080/` im Browser eingeben (Pi: standardmäßig Port 8080, ESP: eigene IP). Ein Login ist standardmäßig nicht nötig.

**Als App installieren (PWA):** ZEN ONE ist eine installierbare Progressive Web App. Auf **Android** (Chrome): Browser-Menü **⋮ → „Zum Startbildschirm hinzufügen“ / „App installieren“** – öffnet dann **kiosk-artig im Vollbild** (`display: fullscreen`, ohne Browser-Leiste) mit eigenem Icon. Auf **Windows** (Edge): **„… → Apps → Diese Website als App installieren“**. Auf **iPad/iPhone** (Safari): **Teilen → „Zum Home-Bildschirm“** – das iPad zeigt das Dashboard nur an; der Regler selbst läuft auf Pi, PC oder Mac. Im Konfigurator gibt es dazu den Button **„📱 Als App installieren“** (erscheint, sobald der Browser die Installation anbietet; eine HTTPS-Verbindung ist nötig – z. B. über Tailscale).

### Dashboard (Energiefluss) — `/`

**Energiefluss-Karte**
- Solar, Netz, Haus (Kreis) und alle Speicher als Kacheln; die Netzkachel zeigt immer den echten Netzwert (im Bereich ±20 W mit dem Hinweis „Ausgeglichen“); die Linien zeigen die Richtung (Solar gelb, Bezug rot, Einspeisung grün, Entladen blau, Laden türkis)
- Jede Geräte-Kachel: Leistung, Zustand (Ladung/Entladung/Inaktiv), Ladestand mit min/max-Marken, verfügbare Energie bis minSoc, **Tippen auf die SoC-Leiste: Min./Max.-Zellspannung (Volt) statt Ladestand, nochmal Tippen: zurück**, **„100 %: vor X Tagen“** (letzte Vollladung – grün < 7 Tage, amber ≤ 20, rot > 20; Tippen zeigt das Datum)
- **Ansicht Vollansicht / Kompakt** (Symbol links neben dem Vollbild-Knopf): **Kompakt** ist für kleine Bildschirme (z. B. 7-Zoll-Tablets, quer und hochkant) gedacht und zeigt dieselben Werte ohne Verbindungslinien: Ring mit Verbrauch und Autarkie, Solar und Netz nebeneinander, die Geräte darunter; Status, Build und Konfigurator-Link stehen dann im Fuß, oben bleibt nur das Vollbild-Symbol. Die Wahl wird im Browser gemerkt (Standard: Vollansicht).
- Kreis in der Mitte: Verbrauch, Autarkie-Pille, Anteile Solar/Batterie/Netz
- Kopfzeile: Uhr, Temperatur (**Tippen: Wetter aus / low / voll**; „low“ schont schwache Grafikchips), **ZEN ONE** (**Tippen: Bereiche unten ein-/ausklappen**), Version/Build, **Update** (nur wenn ein neues Release da ist), **⛶** (Kiosk/Vollbild + Wachhalter), **K** (Konfigurator)
- Hintergrund: Himmel nach Tageszeit (Sonne/Mond), Wetteranimation nach Open-Meteo (Wolken, Nebel, Regen/Schnee, Gewitter); Sonne mit Korona und höhenabhängiger Farbe, Sonne mit NASA/SDO-Sonnentextur (Randabdunklung, Sonnenflecken; Farbe weiter höhenabhängig), Mond als NASA-Foto (gemeinfrei) mit echter Phase und Erdlicht; Sternenhimmel mit echten Sternen, berechnet aus Standort und Uhrzeit (nachts, je nach Bewölkung schwächer); Wolken werden in einem Canvas gezeichnet (keine abgeschnittenen Kanten beim Scrollen)
- Deko am Logo: Weihnachtsmütze (20.11.–30.12.), Feuerwerk (31.12./1.1.; nur Grafik, keine Animation), Hasenohren + Ei (Ostern)
- Fußzeile: **Solar heute**, Bezug, Einspeisung, Batterie geladen/entladen, Haus heute

**Hausverbrauch / Geräteleistung** werden aus der Energiebilanz gerechnet: `PV + Akku-Entladen − Akku-Laden − Offgrid` (Akku-Entladen = `packInputPower`, Laden = `outputPackPower`). Das gemeldete `outputHomePower` kann in der Firmware hängen bleiben und zählt nur noch als Anzeige „Hausabgabe (Gerät gemeldet)“.

**Detailfenster (Kachel antippen)**
- **Solar**: Erzeugung jetzt, Solar heute, Prognose heute/morgen, Wetter, Eingang je Gerät, Tages-Chart
- **Netz**: Leistung, Bezug/Einspeisung heute, Sollwert, Chart
- **Haus**: Verbrauch, Autarkie/Eigenverbrauch, Herkunft des Stroms, Chart
- **Gerät**: Ladestand, WLAN-Signal, Leistung, Vorgabe der Regelung, Solar-Eingang, verfügbar bis minSoc, Akku-Größe, Ladegrenzen, Max-Leistung, Zustand (Ladestatus-Grenze, Einspeisung, Betriebsart, Off-Grid-Steckdose/-Leistung), zuletzt voll geladen, **Steuerung** (minSoc-Schieberegler 5–80 % in 5er-Schritten – wird erst nach 5 s unverändertem Wert übernommen; **Nimmt an der Steuerung teil** (rausnehmen = nur Anzeige, mit Bestätigung), Entladen erlauben, Netzladen erlauben, **manuelles Laden und Entladen** mit fester Leistung (schließen sich gegenseitig aus; bei leerem/vollem Gerät oder aktivem Schutz mit Meldung abgelehnt, ein automatischer Stopp wird im Popup begründet)), Akkupacks (SOC, Zellspannung, Temperatur), Batterieleistungs-Chart

**Kachelstatus (Batterie)**: Offline · Nur Anzeige (lila, Gerät nimmt nicht an der Steuerung teil: Regelung und Automatiken schreiben nichts ans Gerät; Laden, Entladen und minSoc stellst du im Popup von Hand ein, minSoc wird dabei direkt ans Gerät geschrieben) · Manuell laden · Manuell entladen · Kalibrierung · Ladung · Entladung · Inaktiv. Das Popup folgt Änderungen sofort, auch wenn sie von außen kommen (z. B. API).

**Anbindung (Batterie-Kachel)**: Ein kleines Symbol hinter dem Namen zeigt den Kanal – Haus = HTTP lokal (zenSDK), Funk = MQTT über den lokalen Broker, Wolke = Zendure-Cloud. Im Popup steht die Zeile „Anbindung“; bei Cloud-Geräten mit Hinweis (braucht Internet, langsamer als lokal) und einer Warnung, wenn die Cloud das Gerät als offline führt (nicht mit der Cloud verbunden bzw. Internetzugang des Geräts gesperrt).

**Bereiche unter dem Fluss**
- **Statistik 24 h**, **Energie je Tag** (5 Tage sichtbar, aufklappbar), Chart-Tabs (Energie, Leistung, Solar/Batterie/Netz, Typischer Tagesverlauf, Regelgüte, Stellbefehle, Störungen, Zyklusdauer)
- **Plansperre:** Ist ein Akku voll, bleibt er gesperrt, bis *alle* Geräte voll sind (dann Freigabe, damit Solarstrom ins Haus kommt). **Regelgüte:** Grenze „am Leistungslimit" = Σ maxOutput − 20 W (statt fest 1580 W).
- **Bericht** mit Kalender (von–bis), Tages-Tabelle, **Log** mit Download; **Erweiterte Verläufe**: Sollwert + Netzsaldo im Zeitverlauf und **Ladestand je Akku** (eigene Linie + Legende); **Download (CSV/PDF)** enthält die All-Inkl-Werte (SOC je Gerät, Stellbefehle je Gerät, Störungen einzeln)

### Konfigurator — `/setup.html`

- **Netzmessung**: Shelly 3EM (IP, EM-ID) oder HTTP-JSON-Zähler (URL, Feld, invertiert)
- **Geräte**: HTTP/MQTT, IP bzw. Prodkey/DeviceId, Label, minSoc/maxSoc, maxOutput/maxInputPower, Kapazität, Off-Grid-Modus, **Regelung an/aus** je Gerät (nimmt an der Steuerung teil), **Akku** (automatisch erkennen / vorhanden / kein Akku), Test-Buttons; **Netzwerkscan** liest minSoc/maxSoc, echte Leistung und Kapazität direkt vom Gerät
- **MQTT**: Broker (Host, Port, Benutzer, Passwort, User-ID), optional lokaler Broker auf dem ESP; **Zendure-Cloud** (Schalter + apptoken, Verbindungsstatus); **Verbindung je Gerät** (HTTP lokal / MQTT – lokaler Broker / MQTT – Zendure-Cloud); beim Umstellen eines HTTP-Geräts auf MQTT oder Cloud werden die IDs automatisch über die IP aus der Zendure-Cloud ergänzt; beim Cloud-Import kann „MQTT über die Zendure-Cloud“ gewählt werden
- **Benachrichtigungen**: Signal/WhatsApp (CallMeBot) oder Webhook; **Watchdog & Tagesübersicht** als eigener Block darin (Hauptschalter „Watchdog aktiv“ + je Ereignis wählbar: offline / voll / Pack / Temperatur (zu heiß & zu kalt) / Heizung / Kalibrierung / Morgen-/Abendbericht)
- **Gerätesicherheit** (unter „Geräte“): **Zellspannungs-Schutz** (Entladen sperren unter … V, freigeben über … V; getrennt von der Benachrichtigungs-Warnung), **Kälte-Weckruf** und **Auto-Kalibrierung**. Diese Schutzmaßnahmen haben Vorrang vor manuellem Laden/Entladen
- **Regelung**: gruppiert (Grundparameter / Entladen / Laden / Balance & Richtung) mit Erklär-Tooltip je Wert; „Regelung auf Standardwerte zurücksetzen“ steht am Ende des Abschnitts und fragt nach; Intervall, Sollwert, Hysterese, Dämpfung, Sprungfaktor, **Schnellpfad auch bei steigender Last** (`jumpBothWays`), Verteilungs-Schwellen, Haltezeit, SOC-Ausgleich, Start/Stop-Leistungen, Richtungs-Cooldown, gridReverse-Modus, Lade-/Entlade-Reset-Marge, Fix-Entladung
- **Netz-Sollwert-Schieberegler** im Netz-Popup (−500…+500 W, 10er bis ±100, 50er bis ±500, Übernahme nach 5 s)
- **Standort** (lat/lon für Sonnenzeiten, Prognose, Kälte-Weckruf)
- **Zeitplan**: Fenster (Tage, von–bis inkl. Sonnenauf-/-untergang + Versatz), Modi zero/fixed/charge/locked, Außen-Modus, Ausschluss, minSoc-Reserve
- **Watchdog & Tagesübersicht**: Intervall, Offline-Alarm, voll/entladeReset, Pack-Spannungen, Temperaturen (auch **Kälte-Warnung**), Tagesübersicht (Uhrzeit), Abendbericht
- **Kalibrierung** (regelmäßige Vollladung) und **Kälte-Weckruf**: siehe Gerätesicherheit
- **PV-Prognose**: Forecast.Solar / Solcast / aus, Neigung, Azimut, kWp, Intervall
- **Hilfe & Bug melden** (unterste Karte, farblich abgesetzt): Felder „Was ist passiert / Erwartet / Nachstellen“, Log-Umfang wählbar. Jeder Knopf erstellt den Bericht automatisch: **Auf GitHub melden** (Bericht als .txt speichern, kopieren und das Bug-Formular mit vorausgefüllten Feldern öffnen), **Bericht als .txt speichern**, **Bericht kopieren**, **Nur Log herunterladen**. Der Bericht enthält Version, Edition, System, Geräte, Regelparameter und einen Log-Ausschnitt; Passwörter, Tokens und Keys sind geschwärzt, Seriennummern gekürzt, der Standort wird nicht ausgegeben. Läuft auf Pi, Windows und ESP32
- **Netzmessung**: Shelly Pro 3EM (RPC), Zendure Smart Meter, HomeWizard, Tasmota u. a. per Vorlage; in der Android-App zusätzlich **Shelly über die Shelly-Cloud** und **Zendure D0 über das Zendure-Konto**
- **Assistent**: startet beim ersten Öffnen, danach in den Einstellungen (`setup.html?mode=wizard` bzw. `?mode=settings` erzwingt eine Ansicht)
- **Speichern** übernimmt nur Änderungen (Laufzeit-Zustand bleibt erhalten), dazu Export/Import/Neustart

## Schnellstart (Pi/Linux)

```bash
cd pi/linux
node src/main.ts          # → http://localhost:8080/
```

### Windows (Single-EXE)

Jedes Release enthält `zen-one-win-x64.exe` (wird per GitHub Actions gebaut).

1. `zen-one-win-x64.exe` herunterladen und in einen Ordner legen
2. Doppelklick → der Standardbrowser öffnet sich automatisch mit `http://localhost:8080` (sonst URL manuell; abschalten mit `set ZENDURE_NO_BROWSER=1`)
3. Die exe läuft ohne Konsolenfenster; Daten und Logs (`zen-one.log`, `update.log`) liegen daneben in `data\`

**Die exe ist nicht signiert** (kein Code-Signing-Zertifikat). Deshalb zeigt Windows SmartScreen beim ersten Start „Windows hat den Computer geschützt“:

- Auf **„Weitere Informationen“** klicken → **„Trotzdem ausführen“**
- Alternativ: Rechtsklick auf die Datei → Eigenschaften → **„Zulassen“** ankreuzen → OK

Der Update-Knopf im Dashboard lädt später die neue exe, tauscht sie aus und startet neu.

### macOS (Programm, Apple Silicon und Intel)

Wie die Windows-EXE ohne Node-Installation: Das Paket bringt alles mit. Im [neuesten Release](https://github.com/3IUN/zen-one/releases/latest) das passende Paket laden: **`zen-one-macos-arm64.zip`** (Apple Silicon: M1 und neuer) oder **`zen-one-macos-x64.zip`** (Intel-Mac). Welcher Chip? Apfel-Menü → „Über diesen Mac“.

1. Zip entpacken (Doppelklick).
2. **Einmalig die Download-Markierung entfernen**, sonst meldet macOS, die Datei könne nicht geöffnet werden. Terminal öffnen und ausführen (Ordnername ggf. anpassen):
   ```
   xattr -dr com.apple.quarantine ~/Downloads/zen-one-macos-arm64
   ```
   Alternativ: Systemeinstellungen → Datenschutz & Sicherheit → bei der Meldung auf „Trotzdem öffnen“.
3. **`Starten.command`** doppelklicken. Das Dashboard öffnet sich im Browser (`http://localhost:8080/`), das Terminal-Fenster bleibt offen.
4. **Dauerbetrieb:** `Autostart-einrichten.command` startet zen-one beim Anmelden und nach Abstürzen und Updates automatisch (Hintergrunddienst per launchd, Log: `~/Library/Logs/zen-one.log`). Mit `Autostart-entfernen.command` wieder entfernen.

Einstellungen und Statistik liegen in `~/Library/Application Support/zen-one`. Der **Update-Knopf** im Dashboard lädt das neue Programm, tauscht es aus und startet neu.

**Das Paket enthält das offizielle, signierte `node` von nodejs.org** plus `zen-one.cjs` und ein Startskript. Die Skripte von zen-one selbst sind nicht von Apple notarisiert (kein Entwicklerkonto), deshalb der Schritt 2. **Hinweis:** Der Mac-Build wird automatisch gebaut und beim Bauen kurz gestartet (Dashboard erreichbar, Datenordner angelegt); auf einem echten Mac ist er bisher nicht ausprobiert – Rückmeldungen willkommen.

**iPad:** Auf dem iPad läuft kein Node und kein Hintergrunddienst, der Regler selbst läuft dort nicht. Als **Anzeige** geht es: Dashboard des Pi/PC/Mac in Safari öffnen und über „Zum Home-Bildschirm“ als Vollbild-Symbol ablegen.

### Android (zwei Apps)

> ⚠️ **Nur eine App mit Cloud-Zugang!** Pro Zendure-Konto ist nur **eine** Cloud-Verbindung gleichzeitig möglich. Läuft die Zendure-Cloud in zwei Programmen gleichzeitig (z. B. Android-App und Pi/PC, oder zwei Handys), werden die Geräte **offline** angezeigt. Die Cloud also nur an **einer** Stelle einschalten.

Jedes Release enthält zwei APKs:

- `zen-one-android.apk` — **ZEN ONE**: führt zen-one im Handy aus (Vordergrunddienst, Start immer im Modus „Nur Anzeige“). Geräte per Zendure-Cloud, HTTP oder lokalem MQTT; nur in dieser App zusätzlich die Zählertypen **Shelly über die Shelly-Cloud** und **Zendure Smart Meter D0 über die Cloud (inoffiziell)**.
- `zen-one-wrapper.apk` — **ZEN ONE Wrapper**: zeigt das Dashboard deines Pi im Vollbild. Im Heimnetz über die LAN-Adresse, sonst über Tailscale. Der Wechsel passiert automatisch. Beim ersten Start trägst du beide Adressen ein.

**Installation (die APKs kommen nicht aus dem Play Store):** Die APKs sind mit einem eigenen Schlüssel signiert, aber nicht über den Play Store veröffentlicht. Android fragt deshalb vor der Installation nach:

1. APK auf dem Handy herunterladen (Browser) oder per Datei-Manager öffnen.
2. Android fragt „Aus dieser Quelle installieren?“ → **Einstellungen** → für den Browser bzw. den Datei-Manager **„Apps aus dieser Quelle zulassen“** einschalten, zurück und **Installieren** tippen. (Je nach Hersteller heißt es „Unbekannte Apps installieren“ unter Einstellungen → Apps → Spezieller App-Zugriff.)
3. Meldet **Google Play Protect** „App nicht verifiziert/Unsicher“: **Mehr Details → Trotzdem installieren**.
4. Updates: neue APK über die alte installieren (gleicher Schlüssel, Daten bleiben erhalten). Bei einem Dateinamen, den das Handy schon kennt, zeigt der Datei-Manager manchmal eine zwischengespeicherte alte Kopie: Datei umbenennen oder neu herunterladen. Die installierte Version steht in der ZEN-ONE-App unter Menü → Info.
5. Nach der Installation der App „ZEN ONE“: Menü → **Akku-Optimierung ausschalten**, damit Android den Dienst im Hintergrund nicht beendet.
6. ⚠️ **WICHTIG – Zendure-Cloud nur an EINER Stelle:** Pro Zendure-Konto ist nur **eine** Cloud-Verbindung gleichzeitig möglich. **Nur eine App (oder ein Gerät) mit Cloud-Zugang, sonst gehen die Geräte offline.** Läuft die Cloud zugleich auf dem Pi, am PC, in Home Assistant und in der Android-App, werfen sich die Verbindungen gegenseitig hinaus. zen-one meldet das als „Verbindung wird immer wieder getrennt“.

Das Menü beider Apps liegt hinter dem pulsierenden Punkt oben links im Dashboard (unsichtbarer Knopf). Details: [`android/README.md`](android/README.md), [`android-wrapper/README.md`](android-wrapper/README.md).

## Struktur

```
pi/linux/        Node-Edition (src, web, tests, tools, deploy)
esp/             ESP32-S3-Edition (Arduino-Sketch, Partitionen)
android/         Android-App ZEN ONE (nodejs-mobile, Vordergrunddienst, WebView)
android-wrapper/ Android-App ZEN ONE Wrapper (Vollbild-Viewer, LAN/Tailscale)
LICENSE          MIT
```

## Lizenz

MIT — siehe [LICENSE](LICENSE).
