# Zendure One — ESP32-S3 Edition (M6)

Arduino-C++-Port mit denselben API-Pfaden wie die Node-Edition (`/api/state`, `/api/config`, `/api/log`, `/api/health`).

## Bauen

```bash
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" \
  --build-property "upload.maximum_size=4194304" esp/zendure_one_esp32
```

- Partitionen: `partitions.csv` im Sketch-Ordner (4 MB App × 2 + LittleFS ~7,9 MB)
- WLAN: Zugangsdaten stehen in LittleFS `/config.json` (`wifi.ssid` / `wifi.pass`), nicht mehr im Firmware-Image.
  Lokale `secrets.h` (nicht im Repo) bzw. `-DZO_WIFI_SSID`/`-DZO_WIFI_PASS` wirken nur noch als Fallback und werden beim Start einmalig in die Config übernommen.
  Ohne Zugangsdaten (oder wenn die Verbindung fehlschlägt) startet ein Setup-AP **ZEN-ONE-Setup** → `http://192.168.4.1/wifi` öffnen, SSID/Passwort eintragen, Gerät startet neu.
- OTA-Passwort: `secrets.h` (`ZO_OTA_PASSWORD`) bzw. Default `zendure-ota`
- Veröffentlichungs-Image **ohne** `secrets.h` bauen: `esp/tools/build_release.sh [ziel.bin]` (kopiert das Sketch ohne `secrets.h`, setzt `upload.maximum_size=4194304`)
- **Web-UI eingebettet**: `esp/tools/gen_web_assets.py` erzeugt aus `pi/linux/web` die Datei `web_assets.h` (index.html, setup.html, flow.js gzip + Favicons/Font/Wakelock). Die Firmware liefert diese Dateien zuerst aus (Fallback: LittleFS) - so bringt ein Firmware-OTA auch Dashboard und Konfigurator auf den neuen Stand. Vor dem Bauen einmal `python3 esp/tools/gen_web_assets.py` laufen lassen (macht `build_release.sh` automatisch).
- Board: ESP32-S3 mit 16 MB Flash und PSRAM (N16R8)

## Stand / nächste Schritte

- [x] Grundgerüst: WLAN, LittleFS-Config, WebServer, `/api/health`, `/api/state`, `/api/config`, `/api/log`, OTA
- [x] 3EM-/http_json-Netzmessung, Geräte-Report-Polling
- [x] Regelkern (Sollwert, Verteilung, Hysterese, Cooldown, Bypass, idle-Skip) — strikt DRY-RUN, schreibt nie ans Gerät
- [x] Dashboard + Konfigurator aus LittleFS (unkomprimiert), Statistik/Bericht (15-min-Buckets, Tagestotals)
- [x] Manuelle Steuerung (/api/device/control, /api/device/manual)
- [x] Zeitplan-Engine (zero/fixed/charge/locked, Sonnenzeiten, minSoc-Monat) + Timeline
- [x] Watchdog (offline, Pack-Spannung, lastFull, Tagesübersicht) + Benachrichtigungen (Signal/WhatsApp/Webhook, Queue)
- [x] Kalibrierung + Kälte-Weckruf (dryRun), gzip der Webdateien
- [x] Netzwerkscan im Konfigurator (/api/devices/scan; findet HTTP-Geräte im LAN)
- [x] Wetter (Open-Meteo) + PV-Prognose (Forecast.Solar) im State
- [x] MQTT-Client (CONNECT/SUBSCRIBE, Berichte/energy → State, register/time-sync-Antworten, TLS, Reconnect)
- [ ] MQTT-Befehlsübersetzung (Hyper/AIO/Ace) für den scharfen Betrieb, Update-Check (Cloud-Import entfällt)
- [ ] Testvektoren wie Node

## LittleFS flashen (Web + ESP-Zusätze)

```bash
esp/tools/flash_fs.sh            # baut + flasht (USB, /dev/ttyACM0)
esp/tools/flash_fs.sh --build    # baut nur -> ./littlefs.bin
```

- Web kommt unverändert aus `pi/linux/web` (gleiches index.html wie der Pi).
- Kalender (von–bis) im Bericht kommt aus dem gemeinsamen Web; beide Backends
  liefern `archive {first,last,count}` in `/api/report` und können `from`/`to`.
- Vor dem Flashen werden `config.json`, `stats.json`, `daily.json`, `state.json`
  per HTTP gesichert und ins Image übernommen (Historie/Einstellungen bleiben).

## Tagesarchiv

- 3650 Tage (10 Jahre) im PSRAM (~160 KB), `/daily.json` ~90–100 B/Tag (~0,35 MB nach 10 Jahren)
- `/daily.json` wird bei Tageswechsel sofort und sonst höchstens alle 30 min geschrieben
- `GET /api/report?days=N` (bis 3650) oder `?from=YYYY-MM-DD&to=YYYY-MM-DD`; Antwort enthält `archive` (first/last/count/maxDays)

## Lokaler MQTT-Broker (max 3 Clients)

- Eingebaut direkt im Sketch (kein externer Broker nötig): Port **1883**, MQTT 3.1.1
- CONNECT/CONNACK, SUBSCRIBE/SUBACK, UNSUBSCRIBE, PUBLISH (QoS 0/1, eingehend auch 2),
  PINGREQ/PINGRESP, DISCONNECT; Topics mit `+` und `#`
- **Kein** Retained, kein Will, kein TLS; max **3 gleichzeitige Clients** (4. wird abgelehnt)
- Konfiguration: `"localBroker": { "enabled": true, "port": 1883 }` (Standard: an)
- **z-one ist automatisch Teilnehmer**: `broker.host` leer (oder `local`/`127.0.0.1`) → z-one nutzt den
  eingebauten Broker ohne eigenen Socket; eingehende Geräte-Meldungen gehen direkt an `mqttHandleMessage`,
  Antworten/Befehle via `mqttPublish0` an alle Broker-Abonnenten. Anderer Host eintragen = externer Broker.
- Konfigurator (setup.html, Abschnitt MQTT): Schalter + Port für den lokalen Broker (nur bei Geräten mit `localBroker`)
- Status: `/api/health` → `brokerPort`, `brokerClients`, `brokerMsgs`
- Puffer: 3 × 4 KB im BSS (≈ 12 KB RAM); Heap bleibt bei ~200 KB frei
