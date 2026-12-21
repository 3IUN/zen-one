<p align="center"><img src="logo.svg" alt="ZEN ONE" width="440"></p>

<p align="center"><img src="docs/dashboard.png" alt="ZEN ONE Dashboard" width="720"></p>

# ZEN ONE

**Ein Dienst, ein Gerät** — Zendure-/SolarFlow-Regler, Dashboard, Konfigurator, Statistik und Bericht.

Im Repo liegen zwei Editionen:

| Ordner | Edition | Technik |
|---|---|---|
| [`pi/linux`](pi/linux/README.md) | **Pi / Linux / Windows** — volle Edition (Regler, Dashboard, Energiefluss, Konfigurator, Zeitplan, Watchdog, Benachrichtigungen, Statistik, Bericht, MQTT, Update-Check) | Node.js ≥ 24, natives TypeScript, keine npm-Pakete, node:sqlite |
| [`esp`](esp/README.md) | **ESP32-S3** — eigenständige Firmware mit gleichem API (Regler im Dry-Run, Mini-Dashboard, Konfigurator, Mini-Bericht, OTA) | Arduino C++, LittleFS, WebServer |

## Highlights (0.2.0)

- **Ein Dienst, ein Gerät** — Regler, Dashboard, Konfigurator, Statistik, Bericht, Watchdog, MQTT und Update; auf Raspberry Pi/Linux **und** als eigenständige ESP32-S3-Firmware (inkl. OTA)
- **Für Alexa optimiert** — läuft als Kiosk auf dem Echo Show (WallPanel/Kiosk-Mode), kompakte Optik für Silk; **auch für kleine Bildschirme** geeignet
- **MQTT** — eingebauter Broker auf dem ESP (bis 3 Geräte) inkl. z-one als Teilnehmer; MQTT-Geräte (Hyper, AIO, Ace, Hub, SolarFlow); externer Broker bleibt möglich
- **Bericht** — Kalender (von–bis), 24-h-Ring, Tagesarchiv (ESP 10 Jahre, Pi dauerhaft)
- **Dry-Run als Standard**, Update-Check + OTA

## Bedienung (Dashboard)

- **ZEN ONE** antippen → Bereiche unter dem Energiefluss ein-/ausklappen
- **Temperatur** antippen → Wetteranimation an/aus
- **⛶** → Kiosk-Modus (Vollbild, Bildschirm bleibt wach) · **K** → Konfigurator
- **Update** (nur wenn ein neues Release da ist) → aktualisiert und startet neu
- **Kacheln** (PV, Netz, Haus, Geräte) antippen → Details, Verlauf, Schalter, manuelles Laden
- **„100 %: vor 1 Tag“** in der Geräte-Kachel → letzte Vollladung; antippen zeigt das Datum (grün < 7 Tage, amber ≤ 20, rot > 20)
- Deko am Logo: Weihnachtsmütze (Adventszeit), Feuerwerk (Silvester/Neujahr), Hasenohren + Ei (Ostern)

Ausführlich: [`pi/linux/README.md`](pi/linux/README.md#bedienung-im-dashboard-tippklick)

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

_Release 0.2.0: Pi/Linux + ESP32-S3 — Bericht mit Kalender, lokaler MQTT-Broker auf dem ESP, Update-Knopf oben rechts im Header, Versionszeile kompakt, Build-Zeile ohne Dopplung._
