# Zendure One — Plan

_Stand: 2026-12-20 · Status: M0 (Gerüst) · Arbeitstitel: zendure-one_

## 1. Ziel

**Ein Dienst, ein Gerät.** Die komplette Zendure-Suite (heute: Controller + Watchdog + Proxy + Log-Grabber + Analyse-Timer + Multiconfigurator) wird durch **ein Programm** ersetzt:

- Regelung (Nulleinspeisung, Laden/Entladen, SOC-Grenzen)
- Dashboard (Live, Statistik, Geräte, Zeitplan, Log)
- Konfigurator (Ersteinrichtung + alle Einstellungen, inkl. aller Multiconfigurator-Funktionen)
- Logger + Historie + Auswertung
- Watchdog + Benachrichtigungen (Signal/WhatsApp/Webhook)
- Update

Reihenfolge: **Pi (primär) → ESP32-S3 (Slim inkl. Dashboard) → Windows (gleicher Node-Code)**.
Surfer's Suite ist das Vorbild für das Verhalten — API, Pfade und UI sind eigenständig (keine Kompatibilität nötig).

## 2. Leitplanken

- **dryRun ist Default.** Schreibbefehle ans Gerät nur, wenn ausdrücklich scharf geschaltet (`dryRun: false`).
- **Config ist die einzige Wahrheit**: eine JSON-Datei, validiert, atomar geschrieben — **keine KVS**, kein `kvs_set_api`, kein Sync.
- **Direkt schreiben**: Sollwertänderung → sofortiger Write ans Gerät, aber mit Deadband (nur bei relevanter Änderung) und Mindestabstand/Rate-Limit.
- **Ein Prozess**: Scheduler, Watchdog, Statistik laufen im selben Prozess (keine Timer-Dienste).
- **Node ohne Laufzeit-Abhängigkeiten** (Bordmittel von Node 24: `http`, `fetch`, `node:sqlite`, `node:test`, TS nativ). Falls MQTT nicht selbst gebaut wird, ist `mqtt` die einzige erlaubte Ausnahme.
- **Plattformneutral von Anfang an** (Windows wird mitgedacht: `path.join`, `os.homedir`, keine Shell-Aufrufe im Kern — siehe §10).
- **Tests nur in Sandbox**: eigenes Datenverzeichnis, freie Ports, nie die Produktivumgebung.

## 3. Architektur

```
zendure-one/
├─ src/
│  ├─ main.ts              Einstieg: Config, Module, HTTP-Server starten
│  ├─ server.ts            HTTP: API-Router + statische UI-Dateien
│  ├─ config.ts            Config-Schema, Defaults, Laden/Speichern (atomar, validiert)
│  ├─ core/                Regelkern — pur, ohne I/O: Typen, Sollwert, Hysterese,
│  │                       Verteilung auf Geräte, Moduslogik
│  ├─ io/
│  │   ├─ grid.ts          Netzmessung: shelly3em (RPC), http_json (D0/EcoTracker/…)
│  │   └─ devices/
│  │       ├─ http.ts      zenSDK: GET /properties/report, POST /properties/write
│  │       └─ mqtt.ts      Broker-Client, Topics, Push-Status, Befehlsübersetzung
│  ├─ store/               Historie (node:sqlite), Aggregation, Backup
│  ├─ sched/               Zeitplan, Sonnenzeiten (Suncalc-Formeln)
│  ├─ watch/               Watchdog: offline, Packs, SOC, lastFull, Tagesübersicht
│  ├─ notify/              Signal / WhatsApp / Webhook (Queue, nicht blockierend)
│  ├─ api/                 REST + SSE, Auth
│  └─ …
├─ web/                    Dashboard + Konfigurator (HTML/JS, kein Build)
├─ tests/                  node:test + Simulations-Harness
├─ data/                   config.json, history.db, logs/   (nicht im Git)
└─ deploy/                 systemd-Unit; Windows-Task/Service-Skripte
```

Datenfluss (Tick alle `interval_s`, Standard 4 s):

```
grid reader ─┐
             ├─> core.regulate(state, config) ─> Sollwerte ─> device writer (dryRun? log : write)
devices   ───┘                                        │
                                                      └─> state ─> /api/state, SSE, Historie
```

## 4. Datenmodell

`data/config.json` (Entwurf — wächst mit den Meilensteinen):

```json
{
  "port": 8080,
  "dryRun": true,
  "interval_s": 4,
  "grid": { "type": "shelly3em", "mode": "remote", "ip": "192.168.x.x", "em_id": 0 },
  "devices": [
    {
      "id": "dev0", "label": "Schuppen",
      "transport": "http", "ip": "192.168.x.x",
      "minSoc": 45, "maxSoc": 100,
      "maxOutput": 800, "maxInput": 1000,
      "reverse": true, "dischargeAllowed": false, "gridOffMode": 1
    }
  ],
  "broker": { "host": "192.168.x.x", "port": 1883, "user": "", "password": "" },
  "schedule": [],
  "notify": { "signal": { "phone": "", "apikey": "" }, "whatsapp": {}, "webhook": { "url": "" } },
  "ui": { "user": "admin", "password": "" }
}
```

- `data/history.db` — SQLite (`node:sqlite`): Samples + Stunden-/Tageswerte.
- `data/logs/app.log` — Textlog mit Rotation.
- Zustand (z. B. `lastFull`) liegt im Prozess und wird — wo nötig — in `data/state.json` persistiert.

## 5. API (eigene, v1)

| Methode & Pfad | Zweck |
|---|---|
| `GET /api/state` | Momentanwerte: Netz, PV, Batterie, SOC, Geräte |
| `GET /api/events` | SSE-Livestream (State-Updates) |
| `GET /api/config` · `PUT /api/config` | Config lesen (Geheimnisse maskiert) / schreiben (validiert) |
| `GET/PUT /api/schedule` | Zeitplan |
| `GET /api/stats?from&to&bucket` | Historie/Auswertung |
| `GET /api/log?since=` | Logzeilen (Ringpuffer) |
| `POST /api/actions/dryrun` | `{ "value": true }` |
| `POST /api/devices/discover` | Geräteliste aus Cloud (apptoken) bzw. MQTT-Scan |
| `POST /api/app/restart` · `POST /api/app/update` | (später) |

Konvention: JSON `{ ok: true, ... }` bzw. Fehler `{ ok: false, error: "…", status: 4xx }`.

## 6. Meilensteine

### M0 — Gerüst ✅ (dieser Schritt)
Repo, TS-Setup, Test-Runner, HTTP-Server, `/api/state`, Platzhalter-Dashboard, systemd-Vorlage, Plan.
**Abnahme:** `node src/main.ts` → Dashboard auf `:8080`; `node --test` grün.

### M1 — Regelkern + Pi dryRun ✅ (Code fertig; 24-h-Schattenlauf offen)
- Config-Laden/Validieren; State-Store; SSE.
- Grid-Reader: `shelly3em` (RPC `EM.GetStatus`) + `http_json` (URL, Feld, invert).
- Gerätetreiber HTTP zenSDK (report lesen, write schreiben), Deadband + Rate-Limit.
- Regelkern: Sollwert, Hysterese, Verteilung auf Geräte, minSoc/maxSoc, `reverse`, `dischargeAllowed`, `gridOffMode`, dryRun.
- Mini-Dashboard: Live-Werte (Netz, PV, Speicher, SOC), Anzeige „dryRun an".
- Simulations-Harness (Fake-Zeit, Fake-Grid, Fake-Devices).
**Abnahme:** 24-h-Schattenlauf (nur lesen): unsere Sollwerte vs. Surfer-Log — Abweichungen nur, wo absichtlich anders.

### M2 — Konfigurator (alle Funktionen) ✅ (Code fertig)
- **Ersteinrichtung**: System-Check → Netzmessung (Typ/IP/Test) → Geräte (Cloud-Import per apptoken oder manuell/IP/Test) → **MQTT (optional, anwählbar oder überspringen)**: Broker verbinden, MQTT-Geräte wählen → Grenzen (min/max SOC, maxOutput/maxInput, reverse, dischargeAllowed, gridOffMode) → Benachrichtigungen → dryRun/Start.
- **Einstellungen**: alles editierbar, sofort wirksam, Validierung; Export/Import (Backup) der Config; Reset.
- **Logs-Ansicht**, Update-Knopf, Neustart; Basic-Auth für UI/API.
- Übernahme der Multiconfigurator-Funktionen in eigener Form: Geräteverwaltung, Netzquelle (local/remote/http_json), Ladeparameter, Regelmodus, Signal/WhatsApp/Webhook-Konfiguration, Zusammenfassung, Import/Backup, Log-Capture, Update.
**Abnahme:** Frischer Pi — Einrichtung komplett über Browser, ohne Dateien zu editieren.

### M3 — Zeitplan, Watchdog, Benachrichtigungen, Statistik ✅ (Code fertig)
- Zeitplan: Wochentage, Zeitfenster, Sonnenzeiten (Auf-/Untergang).
- Watchdog: Gerät offline, SOC-Grenzen, Pack-Spannungen/Temperaturen, `lastFull`, Tagesübersicht.
- Notify: Signal, WhatsApp, Webhook — Queue, UTF-8/Emoji, Retry.
- Historie: SQLite-Samples, Stunden-/Tagesaggregate; `/api/stats`; Dashboard-Charts (Tag/Woche/Monat).
**Abnahme:** Tagesübersicht genau einmal; Charts zeigen echte Daten.

### M4 — Umzug Pi produktiv
- Migration `kvs.json` → `config.json` (setpoint 40, minSoc 45, reverse, lastFull …) und Geräte aus `cfg/ctrl.js`.
- systemd `zendure-one.service`, Datenverzeichnis, Backup-Konzept.
- Schattenlauf → Freigabe durch den Betreiber → `dryRun: false`; alter Controller wird gestoppt (Rollback möglich).
- Alte Dienste (Proxy, Log-Grabber, Analyse, Update) erst nach Abnahme abschalten.
**Abnahme:** eine Woche stabiler Betrieb.

### M5 — MQTT-Geräte ✅ (Code fertig)
- Broker-Client (Reconnect, Re-Subscribe), Topics `…/properties/report` + `iot/<pid>/<dev>/properties/write`.
- Push-Status; Befehlsübersetzung aus dem Add-on portiert (Hyper deviceAutomation, AIO, Ace paired/standalone, Hub, SolarFlow-Passthrough inkl. smartMode).
- `transport: "mqtt"` pro Gerät; Wizard: Cloud-Liste oder manuell.
**Umsetzung:** eigener MQTT-3.1.1-Client (`src/io/mqtt_client.ts`, node:net/tls, kein npm), Hub mit Befehlsübersetzung (`src/io/mqtt_devices.ts`: Hyper deviceAutomation, AIO, Ace paired/standalone mit 50-W-Schritten + 30-s-Throttle, Hub inkl. gebundenem Ace, SolarFlow-Passthrough, legacy; autoModel-Korrektur, register/time-sync-Antworten), `transport: "mqtt"` je Gerät, Cloud-Import aktiviert MQTT-Geräte, Broker-Felder + User-ID im Konfigurator, Tests inkl. echtem Mosquitto.
**Abnahme:** MQTT-Gerät verhält sich wie HTTP-Gerät; Mock-Broker-Tests.

### M6 — ESP32-S3 Edition
- Basis: vorhandener Arduino-Port (C++). Gleiche API-Pfade/JSON wie Pi.
- HTTP-API + Dashboard (gzip in LittleFS) + Config in LittleFS + Zeitplan + Notify (TLS) + Log-Ringpuffer + Tageswerte + OTA.
- Partition: 4 MB App + 4 MB LittleFS; Board **N8R8/N16R8 mit PSRAM**.
- Testvektoren: dieselben JSON-Szenarien wie Node.
**Abnahme:** S3 liefert Dashboard im LAN, gleiche Sollwerte wie Pi bei den Testvektoren.

### M7 — Windows
- Node-Code unverändert (Pfade, `LOCALAPPDATA`, keine POSIX-Aufrufe).
- `install.ps1`: Node prüfen, Dateien nach `%LOCALAPPDATA%\zendure-one` (oder `C:\zendure\zendure-one`), Task Scheduler (`SYSTEM`, bei Start) oder Dienst, Firewall-Port, Autostart, Deinstallation.
**Abnahme:** Installation per Rechtsklick, Dashboard auf `:8080`, übersteht Neustart.

## 7. Teststrategie

- `node --test`: Unit + Integration (HTTP-Mock, Mock-Broker, Ephemeral-Ports).
- Simulations-Harness: Fake-Zeit, Fake-Grid, Fake-Devices → Szenario-Tests.
- **Golden Vectors**: JSON-Szenarien (Eingaben → erwartete Sollwerte/Writes) — dieselben für Node und ESP.
- **Shadow-Mode**: unsere Engine schreibt nicht, loggt „würde schreiben"; Vergleich mit Surfer.
- **UI-Smoke**: Headless-Chromium (wie beim Add-on: `wizard_check.sh`-Prinzip).
- Alles in Sandbox: eigenes `ZENDURE_DATA_DIR`, freie Ports.

## 8. Was von Surfer übernommen wird (als Vorbild)

- Regel-Eigenschaften: Nulleinspeisung mit Hysterese/Totband, SOC-Grenzen, Lade-/Entlade-Freigaben, `gridReverse`, Standby, Prioritäten.
- Watchdog-Ideen: Gerät offline, Pack-Schwellen, Tagesübersicht, „seit wann voll".
- Aufbau des Multiconfigurators als Funktionsliste (nicht als Code).

## 8a. Dashboard-Flow (Entscheidung: eigene Umsetzung, 2D 1:1)

**Entscheidung (20.12.):** unabhängig von HA und Surfer — eigene Umsetzung. **Nur der 2D-Modus** der Energiefluss-Ansicht, das 3D-Haus entfällt. Die Grafik soll **1:1 genauso aussehen** wie die Karte in HA (eigene SVG erlaubt). Daten kommen ausschließlich aus unserem eigenen State (Reader/Geräte), nicht aus HA-Entitäten.

Vorbild ist die HACS-Karte **energy-cockpit** (`energy-cockpit-flow-card`, `msucimaker3112/energy-cockpit`, **MIT**, v0.52.1) im Home Assistant des Betreibers. MIT erlaubt das Übernehmen von 2D-Renderer/CSS/SVG (Copyright + Lizenztext beilegen).

Umsetzung:
- Eigene Web-Component im Dashboard (`zo-flow`), die die 2D-Darstellung der Karte nachbaut (Layout, Kacheln, Farben, animierte Flusslinien, SOC-Balken, Ring, Prognosen).
- Alle `hass.states`-Zugriffe werden durch unser State-Objekt ersetzt; Editor-/Wizard-Code der Karte wird nicht übernommen.
- Datenvertrag in `/api/state`: `flow: { pv: {...}, grid: {...}, batteries: [...], home: {...}, forecast: {...}, price: {...} }` — gemappt aus unseren Readern (3EM, SolarFlow, Prognose).
- 3D-Zweig (`s3d`, 3D-Haus-SVG, einschlägige CSS) wird nicht übernommen.
- Abnahme: Headless-Screenshots bei gleicher Viewport-Größe vs. HA-Screenshot (visueller Vergleich, 2D).

## 9. Risiken

- **Regelabweichung**: darum Schattenlauf + Testvektoren, nie direkt scharf schalten.
- **Kein KVS mehr**: einmalige Migration nötig (klar dokumentiert, Backup vorher).
- **ESP-Grenzen**: Historie/Statistik eingeschränkt; TLS braucht PSRAM → eigenes Board.
- **Doppelbetrieb**: niemals alter Controller + neuer Regler gleichzeitig scharf (nur Schatten/Read-only parallel).

## 10. Windows-Frage

**Gleich mitdenken — ja, aber ohne Extra-Aufwand.** Der Node-Teil wird von Anfang an plattformneutral geschrieben (`path.join`, `os.homedir()`, kein `/home/...`, kein Bash-Aufruf im Kern). Damit ist der „Windows-Port" am Ende nur Verpackung: Task/Dienst, Pfade, Firewall. Deshalb: Konventionen ab M0 einhalten, Windows bleibt Meilenstein M7.

## 11. Offene Punkte (Entscheidung nötig)

- **Projektname / Repo**: `zendure-one` (`3IUN/zendure-one`)
- **Port** (Vorschlag: 8080, per Config änderbar)
- **Auth**: Basic-Auth wie Add-on (Vorschlag) oder Session-Cookie?
- **Regelintervall**: Default **4 s** (wie Surfer), im Konfigurator einstellbar · Historie-Auflösung (Vorschlag 60 s + Tagesaggregate)
- **MQTT-Client**: eigener Mini-Client oder npm `mqtt` (Vorschlag: eigener, zero-dep; `mqtt` nur als Fallback)
