# ZEN ONE – ESP32-S3-Edition

Eigenständige Firmware für den ESP32-S3: Regler, Dashboard, Konfigurator, Statistik/Bericht, Watchdog, Benachrichtigungen, MQTT und OTA in einem Gerät, ohne Pi und ohne Server. Oberfläche und API-Pfade sind dieselben wie in der Node-Edition ([`pi/linux`](../pi/linux/README.md)). Bedienung: [Haupt-README](../README.md).

- **Zielhardware:** ESP32-S3 mit 16 MB Flash und PSRAM (N16R8).
- **Oberfläche:** das gemeinsame Dashboard und der Konfigurator aus `pi/linux/web`, in die Firmware eingebettet. Es gibt kein SSE: Die Seite fragt `/api/state` alle 2 s ab.
- **Dry-Run ist Standard.** Der Schalter im Konfigurator wirkt wie in der Node-Edition. Mit Dry-Run aus schreibt der ESP an die Geräte (Regelung per HTTP/MQTT, manuelles Laden/Entladen, geplantes Laden, Kälte-Weckruf, Kalibrierung, SOC-Grenzen, gridReverse). **Nie gleichzeitig mit einem anderen scharfen Regler (Pi/Controller) betreiben.** Der Schreibpfad ist noch nicht auf echter Hardware erprobt: zuerst mit einem Gerät testen und das Log beobachten.

## Funktionen

**Regler**
- Sollwert (Nulleinspeisung) aus der Netzmessung: Shelly Pro 3EM (RPC) oder `http_json` (beliebiger Zähler).
- Verteilung auf mehrere Geräte (Kapazität, minSoc, Priorität), Hysterese, Cooldown, Bypass, Idle-Skip.
- Laden/Entladen mit Sperre bei SOC ≤ minSoc und Freigabe ab minSoc + Marge.
- Kurze Aussetzer bei der Geräteabfrage (bis zu 2 Fehlversuche) werden mit dem letzten Wert überbrückt, erst danach gilt ein Gerät als nicht erreichbar.
- **Zellspannungs-Schutz** (Gerätesicherheit): Entladen sperren unter `safety.blockBelow` (2,9 V), freigeben ab `safety.releaseAbove` (3,1 V). Kälte-Weckruf, Kalibrierung und Zellschutz gehen vor manuellem Laden/Entladen.
- **Plansperre:** In einem Sperr-Fenster gibt der ESP einen vollen Akku erst frei, wenn alle Geräte voll sind, und sperrt wieder, sobald der Akku selbst mehr als 30 W entlädt.
- Fester Takt (Standard 4000 ms): Geräte abfragen und rechnen, die Netzmessung läuft dazwischen. Solange das Dashboard `/api/state` abruft, ist der Sparmodus aus.
- Zeitplan: Fenster `zero` / `fixed` / `charge` / `locked`, Sonnenauf-/-untergang nach Standort-Zeitzone, minSoc je Monat, Zeitleiste in `/api/schedule/timeline`.
- PV-Prognose: Forecast.Solar und Solcast (Hobby-API, 72 h). Fehler stehen im Klartext da (z. B. „Forecast.Solar HTTP 422: … kWp == 0“).
- Netz-Sollwert-Schieberegler (`/api/regulation/setpoint`) und „Nur Anzeige“ (`participates:false`) funktionieren wie in der Node-Edition.

**Geräte**
- HTTP (zenSDK): SolarFlow 2400/800 Pro2, Hyper (`/properties/report`, `/properties/write`).
- MQTT: Hyper, Hub, AIO, Ace, Legacy, SolarFlow, über Client oder lokalen Broker.
- Zustand: Leistung, SOC, Pack-Spannung, Temperatur, Eingang, letzte Vollladung, Offline-Erkennung.
- Geräte ohne Akku (kein `electricLevel`) bleiben erreichbar und gelten nach etwa 150 s als „voll“.

**Konfigurator `/setup.html`** (Knopf **K** im Dashboard)
- Netzwerkscan im LAN, Geräte, PV-Anlage, Standort inkl. Zeitzone.
- Regelparameter, Zeitplan, Watchdog, Benachrichtigungen, MQTT, PV-Prognose.
- Export/Import der Config, Neustart. Speichern übernimmt nur Änderungen und setzt den Laufzeit-Zustand nicht zurück.

**Statistik und Bericht**
- Tagesarchiv für **3650 Tage (10 Jahre)** in `/daily.json`, Tagesumsätze alle 15 Minuten in `/stats.json`.
- Bericht mit 24-h-Ring, Tageswerten und Zeitraumwahl (`?days=` oder `?from=&to=`), SOC-Spanne je Tag und typischem Tagesverlauf (aus den letzten 30 Tagen).
- **Regelgüte** (Anteil im ±20-W-Band, Median der Abweichung, Versatz), Stellbefehle je Gerät, Störungen und Zyklusdauer je Tag, wie in der Node-Edition. Die Werte liegen im PSRAM und werden in `/dayq.bin` gesichert.
- CSV/PDF-Export (`/api/report/export?format=csv|pdf`) mit den Tageswerten des ESP.
- Erweiterte Verläufe (`/api/report/verlauf`: Sollwert, Netzsaldo, Ladestand je Gerät) für die letzten **30 Tage** im 15-Minuten-Raster. Die Buckets liegen im PSRAM und werden je Tag in `/bk/JJJJMMTT.bin` gesichert.

**Shelly: Verbraucher, Solar und externer Akku**
- Shelly der 2. Generation und neuer, lokal und nur lesend (`loads[]` in der Config, im Konfigurator „Verbraucher“ und „Erzeuger und Speicher“), bis zu 12 Einträge.
- Kachel, Popup, Bilanz (Solar, Laden/Entladen, Hausverbrauch) und Bericht wie in der Node-Edition: Vorgänge je Ladevorgang oder je Tag, Summen je Nacht, Löschen der Daten 30 Tage nach dem Entfernen.
- Gesichert in `/ldays.bin` und `/lsess.bin` (Tages- und Vorgangsdaten), die Abfrage läuft höchstens einmal je Durchlauf, damit die Regelung nicht aufgehalten wird.
- **Geräte abfragen** (lesend, `Sys.GetStatus`, `Device.GetVer`, `Device.GetError`) im Hilfe-Bericht und im Geräte-Popup.

**Watchdog und Benachrichtigungen**
- Gerät offline, Pack-Spannung, Vollladung, Tagesübersicht, Morgen-/Abendbericht.
- Kälte-Weckruf und Kalibrierung (schreiben, sobald Dry-Run aus ist).
- Signal, WhatsApp (CallMeBot) und Webhook; Warteschlange im RAM (max. 8 Nachrichten).

### MQTT

- Eigener Client (TCP/TLS, CONNECT/SUBSCRIBE/PUBLISH/PING, Reconnect mit Backoff).
- Topics: `/<productKey>/<deviceId>/properties/report`, `…/energy`, `…/properties/write`, `…/function/invoke`. Antworten kommen auch als `iot/<productKey>/<deviceId>/…` und werden verarbeitet.
- Beim Verbinden und danach alle 60 s fragt der ESP den vollen Report an (`properties/read` mit `getAll`). `packData` wird je Pack zusammengeführt.
- Beantwortet `register` (`register/replay`) und `time-sync` (`time-sync/reply`).
- Befehle für den Sollwert (positiv = entladen, negativ = laden) je Gerätetyp:
  - **Hyper:** `deviceAutomation` (Entladen/Laden), Standby bei 0
  - **AIO:** nur Entladen, AC-Laden → Standby
  - **Ace:** `inputLimit` in 50-W-Schritten, 30-s-Throttle
  - **Hub:** `deviceAutomation` mit Leistung
  - **Legacy** (Hyper 2000, Hub 1200/2000, Ace 1500): Automatik-Objekt
  - **SolarFlow:** `acMode` / `outputLimit` / `inputLimit` / `smartMode`
- **Eingebauter Broker** (optional, Standard an): Port 1883, MQTT 3.1.1, höchstens 3 gleichzeitige Clients, QoS 0/1 (eingehend auch 2), Topics mit `+`/`#`, kein Retained/Will/TLS. ZEN ONE ist selbst Teilnehmer: Bei `broker.host` leer, `local` oder `127.0.0.1` gibt es keinen eigenen Socket, die Meldungen gehen direkt an den Geräte-Handler. Ein anderer Host bedeutet externer Broker. Status in `/api/health`: `brokerPort`, `brokerClients`, `brokerMsgs`.
- **Zendure-Cloud:** Geräte mit Verbindung „über die Cloud“, Geräteliste und Import aus dem Konto (`/api/cloud/devices`), dazu ein zweiter MQTT-Link zum Cloud-Broker (MQTT 3.1, persistente Session, Zugangsdaten aus der Zendure-API, Reconnect mit Backoff). Der lokale oder externe Broker läuft daneben für lokale Geräte. Beide Links teilen sich den RAM; bei TLS auf beiden Seiten wird es eng. Noch nicht gegen die echte Cloud erprobt. Pro Konto ist nur eine Cloud-Verbindung gleichzeitig möglich, siehe [Haupt-README](../README.md#wichtig-für-alle-versionen-zendure-cloud).

### Update

- `/api/update` prüft das neueste GitHub-Release (10 min Cache, `?force=1`).
- `/api/app/update` lädt das Release-Asset `zen_one_esp32.bin` und schreibt es per OTA. Weil die Oberfläche in der Firmware steckt, bringt ein Firmware-Update auch Dashboard und Konfigurator auf den neuen Stand.
- Zusätzlich ArduinoOTA (Hostname `zendure-one-esp32`, Port 3232, Passwort `zendure-ota`).

### API (Auszug)

```
GET  /api/health            Version, Heap/PSRAM, Broker-Status
GET  /api/state             kompletter Snapshot (Geräte, Netz, Summen, Regelung, Prognose …)
GET  /api/config            Config, Geheimnisse maskiert
PUT  /api/config            speichern (LittleFS /config.json) und neu starten
GET  /api/log?since=N       Log-Ringpuffer
GET  /api/stats             15-min-Buckets (bis 30 Tage)
GET  /api/loads/history     Shelly: Verlauf, Vorgänge, Summen
POST /api/test/load         Shelly einmal lesen
GET  /api/devices/info      Geräte abfragen (lesend)
GET  /api/report            ?days=N (bis 3650) oder ?from=&to=&daily=1
GET  /api/schedule/timeline
POST /api/actions/dryrun
POST /api/device/control | /api/device/manual
GET  /api/devices/scan
POST /api/test/grid | /api/test/device
GET  /api/update | POST /api/app/update | POST /api/app/restart
GET  /api/cloud/devices
GET  /wifi                  WLAN-Einrichtung (nur im Setup-AP)
```

## Wie der ESP arbeitet

- **Sollwert:** Netzleistung → gewünschte Batterieleistung (Vorzeichen je nach Bezug/Einspeisung), Hysterese und Cooldown gegen Flattern, danach Aufteilung nach verfügbarer Leistung und SOC-Grenzen.
- **Oberfläche:** `esp/tools/gen_web_assets.py` erzeugt `web_assets.h` aus `pi/linux/web` (index.html, setup.html, flow.js gzip, Favicons, Font, Wakelock, Saison-Deko). Ausgeliefert wird zuerst aus dem Flash, sonst aus LittleFS.
- **Speicher:** Config und Historie liegen auf LittleFS (`/config.json`, `/stats.json`, `/daily.json`, `/state.json`), das Tagesarchiv im PSRAM (ca. 160 KB), die Verbrauchs-Buckets im RAM. `/daily.json` wird beim Tageswechsel geschrieben, sonst höchstens alle 30 min.
- **Ressourcen:** etwa 200 KB Heap frei, Broker-Puffer 3 × 4 KB im BSS (ca. 12 KB RAM).

## Erstinstallation

**1. Bauen** (arduino-cli, Core `esp32:esp32` 4.0.0, Bibliothek ArduinoJson 7.x)

```bash
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" \
  --build-property "upload.maximum_size=4194304" esp/zendure_one_esp32
```

Die Partitionen stehen in `esp/zendure_one_esp32/partitions.csv`: 4 MB App (OTA) × 2 und ca. 7,9 MB LittleFS. Ein Veröffentlichungs-Image ohne Zugangsdaten baut `esp/tools/build_release.sh [ziel.bin]` (ohne `secrets.h`).

**2. Flashen** (USB, einmalig)

```bash
arduino-cli upload --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" \
  -p /dev/ttyACM0 esp/zendure_one_esp32
```

**3. WLAN einrichten**

- Ohne WLAN-Zugang startet der Setup-AP **ZEN-ONE-Setup**.
- Mit Handy oder PC verbinden, `http://192.168.4.1/wifi` öffnen, SSID und Passwort eintragen. Das Gerät startet neu.
- Später lässt sich das WLAN auch im Konfigurator ändern.

**4. Einrichten**

- Dashboard: `http://<ESP-IP>/` (Port 80), **K** öffnet den Konfigurator.
- Reihenfolge: Standort (Breite/Länge, Zeitzone) → Netzmessung → Geräte → PV-Anlage.
- Zuerst im Dry-Run laufen lassen und die Werte prüfen, dann Zeitplan, Watchdog und Benachrichtigungen setzen.

**5. Update**

- Per Dashboard-Knopf (GitHub-Release) oder per ArduinoOTA. Die Oberfläche steckt in der Firmware, ein eigenes Flashen des Web-Teils ist normalerweise nicht nötig.
- Font, Favicons und Wakelock können zusätzlich per LittleFS kommen: `esp/tools/flash_fs.sh` (baut und flasht), `esp/tools/flash_fs.sh --build` (nur bauen). Vorher sichert das Skript `config.json`, `stats.json`, `daily.json` und `state.json` per HTTP und übernimmt sie ins Image. Historie und Einstellungen bleiben erhalten.

## Hinweise

- Eine lokale `secrets.h` (nicht im Repo) oder `-DZO_WIFI_SSID`/`-DZO_WIFI_PASS` dienen nur als WLAN-Fallback und werden beim Start einmalig in die Config übernommen.
- Das Repo ist öffentlich: keine Zugangsdaten, IPs oder Koordinaten ins Image oder in die Doku schreiben.
