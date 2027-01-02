# ZEN ONE – Node-Edition (Pi / Linux / Windows / macOS)

Regler, Dashboard, Konfigurator, Logger und Statistik in einem Programm. Derselbe Node-Code läuft auf dem Raspberry Pi, unter Linux, Windows und macOS (fertige Pakete als Release-Dateien) und steckt in der [Android-App](../../android/README.md). Installation, Bedienung von Dashboard und Konfigurator: [Haupt-README](../../README.md). Diese Seite beschreibt Konfiguration, Regelung, Schnittstellen und Entwicklung.

## Voraussetzungen und Start

Node.js **≥ 24** (natives TypeScript, keine Build-Tools, keine npm-Pakete).

```bash
node src/main.ts
# → http://localhost:8080/
```

Beim ersten Start entsteht `data/config.json` mit Standardwerten (**dryRun ist an**). Als Vorlage dient `config.example.json`. Die Oberfläche ist im Netzwerk von jedem Gerät erreichbar (`http://<IP>:8080/`). Als Dienst: `deploy/zendure-one.service` (systemd), macOS: `deploy/macos`.

## Konfiguration (`data/config.json`)

Meist stellst du alles im Konfigurator ein. Die wichtigsten Felder:

- `dryRun` – `true`: der Regler rechnet nur und loggt, was er schreiben würde.
- `grid` – `{ "type": "shelly3em", "ip": "...", "emId": 0 }` (RPC `EM.GetStatus`, `total_act_power`) oder `{ "type": "http_json", "url": "...", "field": "total_power", "invert": false }`.
- `devices[]` – `id`, `label`, `ip`, `minSoc`, `maxSoc`, `maxInputPower`, `maxOutput`, `dischargeAllowed`, `reverse`, `inputLimit`, `gridOffMode`; bei MQTT-Geräten `via` (`local` | `cloud`).
  Geräte **ohne Akku** (reine Wechselrichter, Report ohne `electricLevel`) bleiben erreichbar: Sie gelten nach etwa 150 s (oder bei `packNum: 0` bzw. `"battery": false`) als „voll“ (SoC 100 %, kein Laden, Einspeisen möglich). `"battery": true` erzwingt ein Akku-Gerät. Akku-Geräte behalten bei einem kurzen Teil-Report ihren letzten SoC.
- `loads[]` – Shelly (Gen2 und neuer, lokal, nur lesend): `id`, `label`, `ip`, `channel` (oder `channels`, eine Liste wie `[0,1,2]`, die addiert wird; `[-1]` = alle), `minW`. Dreiphasen-Zähler (Komponente `EM`, z. B. Pro 3EM, 3EM-63 Gen3): Kanal 0 oder alle = Summe der Phasen, 1/2/3 = einzelne Phase L1/L2/L3; im Einphasen-Profil (`EM1`) zählt jeder Kanal einzeln. `kind` ist `load` (Verbraucher, Standard), `solar` (Solarquelle, z. B. Wechselrichter am Shelly) oder `battery` (externer Akku; `invert` dreht das Vorzeichen, positiv = lädt). Verbraucher haben zusätzlich `icon`, `includeInHouse` und `mode` (`sessions` = je Ladevorgang, `days` = je Tag). Solar und Akku gehen in Solar, Batterie geladen/entladen und den Hausverbrauch ein, die Regelung bleibt unverändert. Für den Akku muss der Shelly die Richtung messen (PM Mini, Pro EM). Entfernte Einträge verschwinden sofort, ihre Daten werden nach 30 Tagen gelöscht.
- `regulation` – `intervalMs` (Standard 4000), `setpoint`, `hysteresis`, `dampingFactor`, `discharge`/`charge` (`concentrateBelow`, `spreadAbove`), `dischargeStartupPower`, `dischargeStopPower`, `reverseStartupPower`, `reverseStopPower`, `gridReverseMode`, `chargeResetMargin`, `dischargeResetMargin`, `directionChangeHoldCycles`, `idleSkip`, `jumpBothWays` (Standard aus) …
- `ui.password` – optionale Anmeldung (Basic Auth, `ui.user` Standard `admin`); leer = offen.

Die Regelparameter gehören in die Config. Beim Start werden die Werte begrenzt (`prepare()` in `src/core/regulation.ts`).

## Regelung und Rangfolge

Der Regelkern steht in `src/core/regulation.ts` (SoC-Gewichte, Water-Filling, Einzel-/Verteilmodus, Sparmodus, Richtungs-Cooldown). Dazu kommen Teilnahme an der Steuerung, Geräte ohne Akku, Zellspannungs-Schutz, Zeitplan, MQTT-Geräte und ein Puffer für kurze Poll-Aussetzer. Solange das Dashboard offen ist, bleibt der Sparmodus aus.

Rangfolge je Gerät: **Schutz** (Zellspannungs-Schutz, Kälte-Weckruf, Kalibrierung – nur wenn eingeschaltet) **vor manuellem Laden/Entladen vor Ladefenster/Regelung**. Ein manueller Start wird bei aktivem Schutz abgelehnt. Startet ein Schutz während manuellen Ladens/Entladens, endet das Manuelle mit Hinweis im Popup.

**Hausverbrauch und Geräteleistung** werden aus der Energiebilanz gerechnet: `PV + Akku-Entladen − Akku-Laden − Offgrid` (Entladen = `packInputPower`, Laden = `outputPackPower`). Das gemeldete `outputHomePower` kann in der Firmware hängen bleiben und gilt nur noch als Anzeige „Hausabgabe (Gerät gemeldet)“.

## API

| Pfad | Zweck |
|---|---|
| `GET /api/state` | Momentanwerte (Netz, PV, Batterie, SOC, Geräte, Sollwerte) |
| `GET /api/events` | SSE-Livestream (Snapshot bei jedem Zyklus) |
| `GET /api/log?since=N` | Log-Ringpuffer |
| `GET /api/diagnostics` | Diagnosebericht (Markdown, Geheimnisse geschwärzt); `mode=issues\|all`, `minutes=N`, `n=Zeilen`, `section=log`, `download=1` |
| `GET /api/buildinfo` | Version, Edition, Git-Branch/Commit |
| `GET/PUT /api/config` | Config lesen (Geheimnisse als `***`) / schreiben |
| `POST /api/actions/dryrun` | `{ "value": true\|false }` |
| `POST /api/test/grid` · `POST /api/test/device` | Verbindungstest Netzmessung / Gerät |
| `POST /api/cloud/devices` | Geräteliste aus der Zendure-Cloud: `{apptoken?}` – ohne Angabe (oder `***`) gilt der gespeicherte |
| `POST /api/app/restart` | Neustart (systemd startet neu) |
| `GET /api/stats?from&to&bucket` | Historie (Buckets, Energie) |
| `GET /api/report?days=N` | Bericht: Tageswerte, Regelgüte, Stellbefehle, Störungen, Zyklusdauer |
| `GET /api/loads/history` | Shelly-Einträge (Verbraucher, Solar, Akku): Verlauf, Ladevorgänge, Summen |
| `GET /api/devices/info` | Geräteabfrage für den Hilfe-Bericht (nur lesend) |
| `GET /api/schedule/timeline` | Zeitplan-Zeitleiste und Sonnenzeiten |
| `POST /api/device/control` | Schalter je Gerät: `{index, dischargeAllowed?, reverse?, inputLimit?, minSoc?, participates?}` |
| `POST /api/device/manual` | Manuell: `{index, action:"start"\|"stop"\|"discharge"\|"discharge-stop", inputLimit? \| dischargeW?}` – bei erreichter Grenze oder aktivem Schutz abgelehnt |
| `GET /api/update` · `POST /api/app/update` | Vergleich mit dem neuesten GitHub-Release / Update auf den Release-Tag (git fetch + checkout; ohne Git-Checkout lädt es das Archiv und ersetzt die Programmdateien) und Neustart |
| `GET /api/health` | immer frei (ohne Anmeldung) |

## MQTT-Geräte

Jedes Gerät hat seine **eigene Anbindung**: HTTP lokal, MQTT über den lokalen Broker oder MQTT über die Zendure-Cloud. Die Anbindungen lassen sich beliebig mischen, die Regelung ist immer dieselbe und verteilt den Sollwert auf alle Geräte, egal wie sie angebunden sind.

Eigener MQTT-Client ohne npm. Broker unter `broker` (`host`, `port`, `user`, `password`, `userId`, optional `tls`), Geräte mit `transport: "mqtt"`, `prodkey`, `deviceId`, `kind`. Lesen auf `…/properties/report`, schreiben auf `iot/<prodkey>/<deviceId>/properties/write`, inkl. register/time-sync.

- Antworten kommen auf `/<prod>/<dev>/…` **und** `iot/<prod>/<dev>/…`; beide werden verarbeitet.
- Den vollen Report fordert zen-one beim Verbinden und danach alle 60 s an (`properties/read` mit `getAll`, wie zendure_ha). Manche Firmware pusht `acMode`/`socLimit`/`sn` sonst nie.
- `packData` (Zellspannung/Temperatur) wird je Pack zusammengeführt; Teil-Updates löschen keine Werte anderer Packs.
- Ein Steuerbefehl gilt als angekommen, wenn das Gerät quittiert (`write/reply`, `invoke/reply`) oder der Report die Werte zurückmeldet. Fehlt die Quittung bei einem Gerät, das sonst quittiert, wird der Befehl einmal wiederholt (nie ein überholter Sollwert).
- Abonniert werden nur die Topics der konfigurierten Geräte.

### Zendure-Cloud (optional)

Geräte, die nur über die Zendure-Cloud erreichbar sind (z. B. eine Insel-Anlage mit Hub/Ace), regelt zen-one über den Cloud-MQTT-Broker mit – mit derselben Befehlsübersetzung wie lokal. Nur in der Pi/Linux/Windows/macOS-Edition und in der Android-App (nicht auf dem ESP). Braucht Internet und reagiert langsamer als lokal.

- **Config:** `"cloud": { "enabled": true, "apptoken": "<base64>" }` und beim MQTT-Gerät `"via": "cloud"` (Standard: lokaler Broker). Im Konfigurator unter MQTT → „Zendure-Cloud“ und je Gerät „Verbindung“.
- **Zugangsdaten:** Die Zendure-API liefert sie zusammen mit der Geräteliste (wie bei zendure_ha). zen-one verbindet sich als zusätzlicher MQTT-Client (MQTT 3.1, persistente Session), nur wenn die Cloud eingeschaltet ist **und** ein Gerät über die Cloud läuft.
- **Client-ID:** Der Cloud-Broker nimmt Abos nur mit der Client-ID aus der Zendure-API an. Dieselbe ID nutzt die Home-Assistant-Integration, deshalb die Cloud nur in einem von beiden verwenden. Lehnt der Broker ein Abo ab (SUBACK 0x80), meldet zen-one das und probiert die Variante mit Suffix. Fehlende Zugangsdaten werden mit Wartezeit (30 s bis 10 min) neu versucht.
- `register`/`time-sync` beantwortet die Cloud nie; jedes Gerät wird nur über seine eigene Verbindung ausgewertet. Cloud-Geräte gelten nach 150 s ohne Meldung als offline.
- **Zweites Konto / zweiter Server:** Mit `cloud.apptoken2` holt zen-one Server und Zugangsdaten des zweiten Kontos aus der API und verbindet sich mit beiden Konten gleichzeitig. Die Geräte des zweiten Kontos fügst du mit diesem apptoken hinzu – **erst den apptoken eintragen und speichern, dann die Geräte hinzufügen**. Alternativ nur ein anderer Server für dasselbe Konto (`cloud.server2`, z. B. EU `mqtt-eu.zen-iot.com` oder global `mqtt.zen-iot.com`). Mit `server2User`, `server2Password`, `server2ClientId` lassen sich einzelne Werte überschreiben (leer = wie beim ersten Konto). Beide Verbindungen abonnieren dieselben Geräte-Topics; Befehle gehen über die Verbindung, über die das Gerät zuletzt geantwortet hat (unbekannt: an alle).
- **Status:** `GET /api/state` → `cloud` (`enabled`, `devices`, `connected`, `error`, `notInCloud`, `server2` mit `host`, `connected`, `error`). `notInCloud` nennt Geräte, die nichts melden und die die Cloud als offline führt (nicht mit der Cloud verbunden bzw. Internetzugang gesperrt – ein Zendure-Gerät meldet sich immer nur bei einem Broker). Je Gerät liefert `/api/state` `connection` (`http` | `mqtt` | `cloud`). Der apptoken wird in der API maskiert.

Pro Konto ist nur eine Cloud-Verbindung gleichzeitig möglich, siehe Warnung im [Haupt-README](../../README.md#wichtig-für-alle-versionen-zendure-cloud).

## PV-Prognose

`forecast`: `{ source: "forecastsolar" | "solcast" | "none", tilt, azimuth, kwp, solcastKey, solcastSite, intervalMin }`.

- **Forecast.Solar:** öffentliche API ohne Key; braucht `location` (lat/lon) sowie Neigung, Azimut und kWp.
- **Solcast:** Hobby-API mit API-Key und Site-ID. Das kostenlose Konto erlaubt 10 Abrufe pro Tag, deshalb fragt ZEN ONE Solcast höchstens alle 150 Minuten ab, auch wenn das Intervall kleiner eingestellt ist.

Der Regler holt die Prognose alle `intervalMin` Minuten (Standard 60) und liefert sie in `/api/state` (`forecast: {today_kwh, tomorrow_kwh, now_w}`).

## Zeitplan, Watchdog, Benachrichtigungen, Statistik

- **Zeitplan:** `schedule.windows[]` mit `{days:[0-6], from, to, mode: zero|fixed|charge|locked, power?, soc?, chargePower?, fromOffset?, toOffset?}`. `from`/`to` dürfen `"sunrise"`/`"sunset"` sein (Versatz in Minuten, braucht `location:{lat,lon}`). `outside` ist `"locked"` (Entladen gesperrt) oder `"zero"`, `excluded[]` nennt Geräte-IDs, `minSoc.values[12]` die Monatsreserve (**wird nur am 1. des Monats einmal in die Geräte-minSoc geschrieben**, danach gelten die Geräte-Einstellungen). Im charge-Fenster startet das Netzladen (inputLimit) und endet bei Ziel-SOC oder Fensterende.
- **Watchdog:** Gerät offline nach `watchdog.offlineCycles` Zyklen → Meldung, wieder da → Meldung. Schwache Packs unter `packMinVolt` → Meldung (Reset ab `packResetVolt`). `lastFull` wird bei 100 % gespeichert.
- **Benachrichtigungen:** Signal/WhatsApp (CallMeBot) und Webhook (`POST {"message": "..."}`) über eine nicht blockierende Warteschlange.
- **Statistik:** `data/history.db` (SQLite, `node:sqlite`) mit einem Sample je Zyklus, abrufbar über `/api/stats`. Die Rohdaten (Verlauf im 5-Minuten-Raster) bleiben 30 Tage, danach nur noch die Tageswerte (dauerhaft). Tagesübersicht per `watchdog.dailySummary` / `dailySummaryTime`.

## Umgebungsvariablen

| Variable | Standard | Bedeutung |
|---|---|---|
| `ZENDURE_PORT` | `8080` | HTTP-Port (Oberfläche + API) |
| `ZENDURE_DATA_DIR` | `./data` | Datenverzeichnis (`config.json`, `history.db`, Logs) |
| `ZENDURE_HOST` | alle Schnittstellen | Bind-Adresse (z. B. `127.0.0.1` = nur lokal; die Android-App setzt das) |
| `ZENDURE_LOCAL_IPS` | – | eigene IPv4-Adressen (kommagetrennt) für den LAN-Scan, falls das System die Netzschnittstellen nicht liefert |
| `ZENDURE_NO_UPDATE` | – | `1` = Update-Knopf aus (Android: Update über neue APK) |
| `ZENDURE_NO_BROWSER` | – | `1` = Browser beim Start der Windows-exe nicht öffnen |
| `ZENDURE_ANDROID` | – | `1` schaltet die Android-Zählertypen frei (Shelly-Cloud, Zendure-Konto/D0); nur von der Android-App gesetzt |

## Tests

```bash
node --test                        # Unit- und Integrationstests (Regelkern, Regler, Server, Statistik, MQTT, Schutz-Rangfolge, Cloud)
node tools/ui-e2e.mjs              # Dashboard im echten Chromium gegen Fake-Geräte (Kacheln, Popup, Schalter, Regler)
node tools/ui-e2e.mjs setup        # Konfigurator: Laden → Formular → Speichern, alle Bereiche
node tools/sim.ts                  # Langzeit-Simulation in virtueller Zeit: der echte Regler gegen simulierte Geräte, PV und Hauslast; Vergleich mit tests/sim-baseline.json
node tools/sim-export-load.ts YYYY-MM-DD   # echten Tag (Hauslast + PV) aus der Historie für die Simulation exportieren (privat, nicht im Repo)
```

## Struktur

```
src/                 Backend (TypeScript, Node 24)
  main.ts            Einstieg
  server.ts          HTTP-Server: API + statische Oberfläche
  config.ts          Config laden/speichern (atomar)
  version.ts
web/                 Oberfläche (HTML/JS ohne Build); flow.js ist die Web-Component <zo-flow> (Energiefluss)
tests/               node:test (Unit + Integration)
tools/               Simulation, Browser-Tests, Hilfsskripte
deploy/              systemd-Unit (Vorlage), macOS-Skripte (Starten, Autostart per launchd)
```

## Lizenz

MIT – siehe [LICENSE](../../LICENSE).
