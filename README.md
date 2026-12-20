# Zendure One

**Ein Dienst, ein Gerät** — Zendure-/SolarFlow-Regler, Dashboard, Konfigurator, Statistik und Bericht.

Im Repo liegen zwei Editionen:

| Ordner | Edition | Technik |
|---|---|---|
| [`pi/linux`](pi/linux/README.md) | **Pi / Linux / Windows** — volle Edition (Regler, Dashboard, Energiefluss, Konfigurator, Zeitplan, Watchdog, Benachrichtigungen, Statistik, Bericht, MQTT, Update-Check) | Node.js ≥ 24, natives TypeScript, keine npm-Pakete, node:sqlite |
| [`esp`](esp/README.md) | **ESP32-S3** — eigenständige Firmware mit gleichem API (Regler im Dry-Run, Mini-Dashboard, Konfigurator, Mini-Bericht, OTA) | Arduino C++, LittleFS, WebServer |

## Schnellstart (Pi/Linux)

```bash
cd pi/linux
node src/main.ts          # → http://localhost:8080/
```

## Struktur

```
pi/linux/        Node-Edition (src, web, tests, tools, deploy)
esp/             ESP32-S3-Edition (Arduino-Sketch, Partitionen)
PLAN.md          Meilensteinplan (M0–M7)
LICENSE          MIT
```

## Lizenz

MIT — siehe [LICENSE](LICENSE).
