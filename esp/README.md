# Zendure One — ESP32-S3 Edition (M6)

Arduino-C++-Port mit denselben API-Pfaden wie die Node-Edition (`/api/state`, `/api/config`, `/api/log`, `/api/health`).

## Bauen

```bash
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" esp/zendure_one_esp32
```

- Partitionen: `partitions.csv` im Sketch-Ordner (4 MB App × 2 + LittleFS ~7,9 MB)
- WLAN/OTA-Passwort: lokale `secrets.h` (nicht im Repo) oder `-DZO_WIFI_SSID=... -DZO_WIFI_PASS=...`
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
