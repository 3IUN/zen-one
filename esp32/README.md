# Zendure One — ESP32-S3 Edition (M6)

Arduino-C++-Port mit denselben API-Pfaden wie die Node-Edition (`/api/state`, `/api/config`, `/api/log`, `/api/health`).

## Bauen

```bash
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" esp32/zendure_one_esp32
```

- Partitionen: `partitions.csv` im Sketch-Ordner (4 MB App × 2 + LittleFS ~7,9 MB)
- WLAN/OTA-Passwort: lokale `secrets.h` (nicht im Repo) oder `-DZO_WIFI_SSID=... -DZO_WIFI_PASS=...`
- Board: ESP32-S3 mit 16 MB Flash und PSRAM (N16R8)

## Stand / nächste Schritte

- [x] Grundgerüst: WLAN, LittleFS-Config, WebServer, `/api/health`, `/api/state`, `/api/config`, `/api/log`, OTA
- [x] 3EM-/http_json-Netzmessung, Geräte-Report-Polling
- [x] Regelkern (Sollwert, Verteilung, Hysterese, Cooldown, Bypass, idle-Skip) — strikt DRY-RUN, schreibt nie ans Gerät
- [x] Dashboard + Konfigurator aus LittleFS (unkomprimiert), Statistik/Bericht (15-min-Buckets, Tagestotals)
- [ ] Zeitplan-Engine, Watchdog/Benachrichtigungen, manuelle Steuerung/ColdKick, gzip
- [ ] Testvektoren wie Node
