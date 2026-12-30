# ZEN ONE — ESP32-S3 Edition

Eigenständige Firmware für den ESP32-S3: **ein Gerät, ein Dienst** — Regler, Dashboard,
Konfigurator, Statistik/Bericht, Watchdog, Benachrichtigungen, MQTT und OTA in einem.
Gleiche Oberfläche und dieselben API-Pfade wie die Node-Edition (`pi/linux`), aber ohne
Server, ohne Pi und ohne Cloud.

- Zielhardware: **ESP32-S3 mit 16 MB Flash und PSRAM (N16R8)**
- Web-Oberfläche: das gemeinsame Dashboard/Konfigurator-UI aus `pi/linux/web` (eingebettet)
- Das Dashboard bringt die Ansicht **Vollansicht / Kompakt** mit (Symbol neben dem Vollbild-Knopf), für kleine Bildschirme wie 7-Zoll-Tablets, quer und hochkant
- **Dry-Run ist Standard** (`dryRun: true` in der Config); der Schalter „dryRun ausschalten“ im Konfigurator wirkt wie in der Node-Edition. Mit Dry-Run aus schreibt der ESP an die Geräte (Regelung per HTTP/MQTT, manuelles Laden/Entladen, geplantes Laden, Kälte-Weckruf, Kalibrierung, SOC-Grenzen, gridReverse). **Nie gleichzeitig mit einem anderen scharfen Regler (Pi/Controller) betreiben.** Der Schreibpfad ist noch nicht auf echter Hardware erprobt – bitte zuerst mit einem Gerät testen und das Log beobachten.

## Funktionen

**Regler**
- Sollwert (Nulleinspeisung) aus Netzmessung: Shelly Pro 3EM (RPC) oder `http_json` (beliebiger Zähler)
- Verteilung auf mehrere Geräte (Kapazität, minSoc, Priorität), Hysterese, Cooldown, Bypass, Idle-Skip
- Laden/Entladen mit Sperre bei SOC ≤ minSoc und Freigabe ab minSoc + Marge
- Nur Geräte-Poll und Rechenzyklus im festen Takt (Standard 4000 ms), Netzmessung dazwischen

**Geräte**
- zenSDK-Geräte per HTTP (`/properties/report`, `/properties/write`) — SolarFlow 2400/800 Pro2, Hyper
- MQTT-Geräte (Hyper, Hub, AIO, Ace, Legacy, SolarFlow) über Client oder lokalen Broker
- Gerätezustand: Leistung, SOC, Pack-Spannung, Temperatur, Eingang, letzte Vollladung, offline-Erkennung

**Dashboard `/`** (identisch zur Node-Edition)
- Energiefluss mit Kacheln, Detailfenster, Tages-Chart, Kennzahlen, Autarkie
- Wetter (Open-Meteo) und PV-Prognose (Forecast.Solar) im Hintergrund/Detail
- Kein SSE: die Seite fragt `/api/state` alle 2 s ab (Fallback der gemeinsamen Oberfläche)

**Konfigurator `/setup.html`** (Button **K** im Dashboard)
- Netzwerkscan im LAN, Geräte anlegen/ändern, PV-Anlage, Standort inkl. Zeitzone
- Regelparameter, Zeitplan, Watchdog, Benachrichtigungen, MQTT, PV-Prognose
- Export/Import der Config, Neustart, Speichern (übernimmt nur Änderungen, setzt Laufzeit-Zustand nicht zurück)

**Zeitplan**
- Zeitfenster `zero` / `fixed` / `charge` / `locked`, Sonnenauf-/-untergang nach Standort-Zeitzone
- minSoc-Vorgabe je Monat, Timeline in `/api/schedule/timeline`

**Statistik und Bericht**
- Tagesarchiv **3650 Tage (10 Jahre)** als `/daily.json`, Tagsumsätze alle 15 Minuten in `/stats.json`
- Bericht mit 24-h-Ring, Tageswerten, Zeitraumwahl (Tage oder Kalender von–bis, `?days=`/`?from=&to=`)
- **CSV/PDF-Export** (`/api/report/export?format=csv|pdf`, `days=` oder `from=&to=`) mit den Tageswerten, die der ESP erfasst (ohne Regelgüte/Störungen der Node-Edition); **Erweiterte Verläufe** (`/api/report/verlauf`: Sollwert, Netzsaldo, Ladestand je Gerät) für die letzten 24 h (15-min-Raster)

**Watchdog und Benachrichtigungen**
- Gerät offline, Pack-Spannung, Vollladung, Tagesübersicht, Morgen-/Abendbericht
- Kälte-Weckruf und Kalibrierung (schreiben, sobald Dry-Run aus ist)
- Signal, WhatsApp (CallMeBot) und Webhook; Warteschlange im RAM (max. 8 Nachrichten)

**MQTT**
- **Zendure-Cloud** (Geräte mit Verbindung „über die Cloud“): Geräteliste/Import aus dem Konto (`/api/cloud/devices`) und ein zweiter MQTT-Link zum Cloud-Broker (MQTT 3.1, persistente Session, Zugangsdaten aus der Zendure-API, Reconnect mit Backoff). Daneben läuft weiter der lokale/externe Broker für Geräte „lokal“. Beide Links teilen sich den RAM; bei TLS auf beiden Seiten wird es eng. Noch nicht gegen die echte Cloud erprobt.
- Eigener Client (TCP/TLS, CONNECT/SUBSCRIBE/PUBLISH/PING, Reconnect mit Backoff)
- Topics: `/<productKey>/<deviceId>/properties/report`, `…/energy`, `…/properties/write`, `…/function/invoke` — Antworten kommen auch als `iot/<productKey>/<deviceId>/…` und werden verarbeitet
- Aktive Vollabfrage (`properties/read` mit `getAll`) beim Verbinden und alle 60 s; `packData` wird je Pack zusammengeführt
- Geräte ohne Akku (kein `electricLevel`) bleiben erreichbar und gelten nach ca. 150 s als „voll“
- Beantwortet `register` (`register/replay`) und `time-sync` (`time-sync/reply`)
- Befehlsübersetzung des Sollwerts (positiv = entladen, negativ = laden) je Gerätetyp:
  - **Hyper**: `deviceAutomation` (Entladen/Laden), Standby bei 0
  - **AIO**: nur Entladen, AC-Laden → Standby
  - **Ace**: `inputLimit` in 50-W-Schritten, 30-s-Throttle
  - **Hub**: `deviceAutomation` mit Leistung
  - **Legacy** (Hyper 2000, Hub 1200/2000, Ace 1500): Automatik-Objekt
  - **SolarFlow**: `acMode` / `outputLimit` / `inputLimit` / `smartMode`
- **Eingebauter Broker** (optional, Standard an): Port 1883, MQTT 3.1.1, max. 3 gleichzeitige Clients,
  QoS 0/1 (eingehend auch 2), Topics mit `+`/`#`, kein Retained/Will/TLS.
  ZEN ONE ist selbst Teilnehmer: `broker.host` leer oder `local`/`127.0.0.1` → kein eigener Socket,
  eingehende Meldungen gehen direkt an den Geräte-Handler. Anderer Host = externer Broker.
  Status in `/api/health`: `brokerPort`, `brokerClients`, `brokerMsgs`

**Update**
- `/api/update` prüft das neueste GitHub-Release (10 min Cache, `?force=1`)
- `/api/app/update` lädt das Release-Asset `zen_one_esp32.bin` und schreibt es per OTA
- Web-UI ist in die Firmware eingebettet (Vorrang vor LittleFS) → ein Firmware-OTA bringt auch Dashboard und Konfigurator auf den neuen Stand
- Zusätzlich ArduinoOTA (Hostname `zendure-one-esp32`, Port 3232, Passwort `zendure-ota`)

**API** (Auszug)
```
GET  /api/health            Version, Heap/PSRAM, Broker-Status
GET  /api/state             kompletter Snapshot (Geräte, Netz, Summen, Regelung, Prognose …)
GET  /api/config            Config, Geheimnisse maskiert
PUT  /api/config            speichern (LittleFS /config.json) und neu starten
GET  /api/log?since=N       Log-Ringpuffer
GET  /api/stats             15-min-Buckets (24 h)
GET  /api/report            ?days=N (bis 3650) oder ?from=&to=&daily=1
GET  /api/schedule/timeline
POST /api/actions/dryrun
POST /api/device/control | /api/device/manual
GET  /api/devices/scan
POST /api/test/grid | /api/test/device
GET  /api/update | POST /api/app/update | POST /api/app/restart
GET  /api/cloud/devices
GET  /wifi                 WLAN-Setup (nur im Setup-AP)
```

## Funktionsweise

- **Takt**: ein Loop alle ~4 s misst das Netz, verteilt den Sollwert, pollt Geräte (mit Idle-Skip),
  verteilt, fährt Zeitplan, Watchdog, Benachrichtigungen und Prognose-Refresh.
  Solange das Dashboard `/api/state` abruft, wird der Sparmodus nicht aktiv.
- **Sollwert**: Netzleistung → gewünschte Batterieleistung (Vorzeichen je nach Bezug/Einspeisung),
  Hysterese/Cooldown gegen Flattern, danach Aufteilung nach verfügbarer Leistung und SOC-Grenzen.
- **Web-UI**: `esp/tools/gen_web_assets.py` erzeugt `web_assets.h` aus `pi/linux/web`
  (index.html, setup.html, flow.js gzip, Favicons, Font, Wakelock). Auslieferung zuerst aus dem
  Flash, sonst aus LittleFS.
- **Speicher**: Config und Historie auf LittleFS (`/config.json`, `/stats.json`, `/daily.json`, `/state.json`),
  Tagesarchiv im PSRAM (~160 KB), Verbrauchs-Buckets im RAM. Schreiben von `/daily.json` beim
  Tageswechsel und sonst höchstens alle 30 min.
- **Ressourcen**: Heap ~200 KB frei, Web-Brokerpuffer 3 × 4 KB im BSS (≈ 12 KB RAM).

## Erstinstallation

**1. Bauen** (arduino-cli, Core `esp32:esp32` 4.0.0, Bibliothek ArduinoJson 7.x)

```bash
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" \
  --build-property "upload.maximum_size=4194304" esp/zendure_one_esp32
```

Partitionen kommen aus `esp/zendure_one_esp32/partitions.csv`: 4 MB App (OTA) × 2 + ca. 7,9 MB LittleFS.
Für ein Veröffentlichungs-Image ohne Zugangsdaten: `esp/tools/build_release.sh [ziel.bin]` (baut ohne `secrets.h`).

**2. Flashen** (USB, einmalig)

```bash
arduino-cli upload --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" \
  -p /dev/ttyACM0 esp/zendure_one_esp32
```

**3. WLAN einrichten**

- Ohne WLAN-Zugang startet der Setup-AP **ZEN-ONE-Setup**
- Mit dem Handy/PC verbinden, `http://192.168.4.1/wifi` öffnen, SSID und Passwort eintragen → Gerät startet neu
- Danach lässt sich WLAN auch im Konfigurator ändern

**4. Einrichten**

- Dashboard: `http://<ESP-IP>/` (Standardport 80) → **K** öffnet den Konfigurator
- Standort (Breite/Länge, Zeitzone) → Netzmessung → Geräte (IPs) → PV-Anlage
- Zuerst im Dry-Run laufen lassen, Werte prüfen, dann Zeitplan/Watchdog/Benachrichtigungen setzen

**5. Später: Update**

- Per Dashboard-Knopf (GitHub-Release) oder OTA per ArduinoOTA
- Es gibt eine eigene Firmware und ein LittleFS-Image; für das Web braucht man normalerweise kein
  eigenes Flashing, weil die UI in der Firmware steckt
- Web-Zusätze (Font, Favicons, Wakelock) kommen per LittleFS:
  `esp/tools/flash_fs.sh` (baut + flasht), `esp/tools/flash_fs.sh --build` (nur bauen).
  Vorher werden `config.json`, `stats.json`, `daily.json`, `state.json` per HTTP gesichert und
  wieder ins Image übernommen — Historie und Einstellungen bleiben also erhalten.

## Hinweise

- **PV-Prognose**: Forecast.Solar und **Solcast** (Hobby-API, 72 h) wie in der Node-Edition; Fehler werden im Klartext angezeigt (z. B. „Forecast.Solar HTTP 422: … kWp == 0“). Der Netz-Sollwert-Schieberegler (`/api/regulation/setpoint`) und „Nur Anzeige“ (`participates:false`: nicht regeln, Leistung nicht in der Ist-Summe) funktionieren wie in der Node-Edition.
- Lokale `secrets.h` (nicht im Repo) oder `-DZO_WIFI_SSID`/`-DZO_WIFI_PASS` wirken nur als
  Fallback für WLAN und werden beim Start einmalig in die Config übernommen.
- Das Repo ist öffentlich — keine Zugangsdaten, IPs oder Koordinaten ins Image oder in Doku schreiben.
