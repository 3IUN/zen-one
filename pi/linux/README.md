# Zendure One

**Ein Dienst, ein Gerät** — Zendure-/SolarFlow-Regler, Dashboard, Konfigurator, Logger und Statistik in einem einzigen Programm.

- Zielgerät 1: **Raspberry Pi** (Node.js, alles inkl. Historie)
- Zielgerät 2: **ESP32-S3** (Slim-Edition inkl. Dashboard, gleiche API)
- Zielgerät 3: **Windows** und **macOS** (derselbe Node-Code; fertige Pakete bzw. Programme als Release-Dateien)

**Status: Regler, Dashboard, Konfigurator, Zeitplan, Watchdog, Statistik, MQTT, Bericht, Update-Check sowie Windows- und macOS-Edition sind umgesetzt** (macOS bisher nur im Build getestet, nicht auf einem echten Mac).

## Voraussetzungen

- Node.js **≥ 24** (natives TypeScript, keine Build-Tools, keine npm-Pakete nötig)

## Start

```bash
node src/main.ts
# → http://localhost:8080/     (Mini-Dashboard, /api/state, /api/log, /api/events)
```

Die Oberfläche ist im eigenen Netzwerk auch von **anderen Geräten** (Handy, Tablet, PC, Echo Show) per Browser erreichbar – einfach die IP des Rechners verwenden, z. B. `http://192.168.x.x:8080/` (kein Login nötig).

**Als App installieren (PWA):** ZEN ONE ist eine installierbare Progressive Web App. Auf **Android** im Chrome-Menü **„Zum Startbildschirm hinzufügen“ / „App installieren“** → öffnet **kiosk-artig im Vollbild** (`display: fullscreen`, ohne Browser-Leiste). Auf **Windows** in Edge: **„… → Apps → Diese Website als App installieren“**. Die Installation setzt **HTTPS** voraus – z. B. über Tailscale (`tailscale serve --https=<port> http://127.0.0.1:8080`); alternativ gilt für den Android-Vollbildmodus `https://<tailscale-hostname>:<port>/`. Im Konfigurator gibt's den Button **„📱 Als App installieren“**.

Beim ersten Start entsteht `data/config.json` mit Defaults (dryRun ist **an**). Geräte eintragen:
`config.example.json` als Vorlage nach `data/config.json` kopieren und IPs/Labels setzen.

## Konfiguration (`data/config.json`)

- `dryRun` — `true`: Regler rechnet nur und loggt, was er schreiben würde.
- `grid` — `{ "type": "shelly3em", "ip": "...", "emId": 0 }` (RPC `EM.GetStatus`, `total_act_power`)
  oder `{ "type": "http_json", "url": "...", "field": "total_power", "invert": false }`
- `devices[]` — `id`, `label`, `ip`, `minSoc`, `maxSoc`, `maxInputPower`, `maxOutput`,
  `dischargeAllowed`, `reverse`, `inputLimit`, `gridOffMode`; bei MQTT-Geräten `via` (`local`|`cloud`)
  Geräte **ohne Akku** (reine Wechselrichter, Report ohne `electricLevel`) bleiben erreichbar: Sie gelten nach ca. 150 s
  (oder bei `packNum: 0`, bzw. mit `"battery": false`) als „voll“ (SoC 100 %, kein Laden, Einspeisen möglich);
  `"battery": true` erzwingt ein Akku-Gerät. Akku-Geräte behalten bei einem kurzen Teil-Report ihren letzten SoC.
- `regulation` — `intervalMs` (Default 4000), `setpoint`, `hysteresis`, `dampingFactor`,
  `discharge`/`charge` (`concentrateBelow`, `spreadAbove`), `dischargeStartupPower`,
  `dischargeStopPower`, `reverseStartupPower`, `reverseStopPower`, `gridReverseMode`,
  `chargeResetMargin`, `dischargeResetMargin`, `directionChangeHoldCycles`, `idleSkip` …

Die Regelparameter gehoeren in die Config; Werte werden beim Start geklemmt
(`prepare()` in `src/core/regulation.ts`).

## Regelung und Rangfolge

Die Steuerung ist unverändert (`src/core/regulation.ts`: SoC-Gewichte, Water-Filling, Einzel-/Verteilmodus, Sparmodus, Richtungs-Cooldown). Erweiterungen, die davon getrennt sind: `jumpBothWays` (Standard aus), Teilnahme an der Steuerung, Geräte ohne Akku, Zellspannungs-Schutz, Zeitplan, MQTT-Geräte, Puffer für kurze Poll-Aussetzer.

Rangfolge je Gerät: **Schutz** (Zellspannungs-Schutz, Kälte-Weckruf, Kalibrierung – nur wenn eingeschaltet) **vor manuellem Laden/Entladen vor Ladefenster/Regelung**. Ein manueller Start wird bei aktivem Schutz abgelehnt; startet ein Schutz, während manuell geladen/entladen wird, endet das Manuelle mit Hinweis im Popup.

## Konfigurator

Der Konfigurator öffnet beim ersten Aufruf den **Assistenten** (Netzmessung → Geräte → MQTT → Benachrichtigungen → Regelung), danach direkt die Einstellungen. `setup.html?mode=wizard` bzw. `?mode=settings` erzwingt eine Ansicht. Die Android-App führt dieselbe Edition im Handy aus, siehe [`../../android`](../../android/README.md).

`http://<host>:8080/setup.html` — Assistent (Netzmessung → Geräte inkl. Cloud-Import → MQTT optional →
Benachrichtigungen → Regelung/Speichern) und Einstellungen (alles editierbar, Export/Import, Neustart,
dryRun-Schalter). Die Gerätesicherheit (Zellspannungs-Schutz, Kälte-Weckruf, Auto-Kalibrierung) steht unter „Geräte“.

## API

| Pfad | Zweck |
|---|---|
| `GET /api/state` | Momentanwerte (Netz, PV, Batterie, SOC, Geräte, Sollwerte) |
| `GET /api/events` | SSE-Livestream (Snapshot bei jedem Zyklus) |
| `GET /api/log?since=N` | Log-Ringpuffer |
| `GET /api/diagnostics` | Diagnosebericht (Markdown, Geheimnisse geschwärzt) – Parameter `mode=issues\|all`, `minutes=N`, `n=Zeilen`, `section=log`, `download=1` |
| `GET /api/buildinfo` | Version, Edition, Git-Branch/Commit (falls vorhanden) |
| `GET/PUT /api/config` | Config lesen (Geheimnisse maskiert mit `***`) / schreiben |
| `POST /api/actions/dryrun` | `{ "value": true\|false }` |
| `POST /api/test/grid` · `POST /api/test/device` | Verbindungstest Netzmessung / Gerät |
| `POST /api/cloud/devices` | Geräteliste aus der Zendure-Cloud: `{apptoken?}` – ohne Angabe (oder `***`) wird der gespeicherte apptoken benutzt |
| `POST /api/app/restart` | Prozess-Neustart (systemd startet neu) |
| `GET /api/stats?from&to&bucket` | Historie (Buckets, Energie) |
| `GET /api/report?days=N` | Bericht: Tageswerte, Regelgüte, Stellbefehle, Störungen, Zyklusdauer |
| `GET /api/schedule/timeline` | Zeitplan-Zeitleiste + Sonnenzeiten |
| `POST /api/device/control` | Schalter je Gerät: `{index, dischargeAllowed?, reverse?, inputLimit?, minSoc?, participates?}` |
| `POST /api/device/manual` | Manuell: `{index, action:"start"|"stop"|"discharge"|"discharge-stop", inputLimit? | dischargeW?}` – bei erreichter Grenze oder aktivem Schutz mit Fehlermeldung abgelehnt |
| `GET /api/update` · `POST /api/app/update` | Build-Info + Vergleich mit dem neuesten GitHub-Release (`releases/latest`) / Update auf den Release-Tag (git fetch + checkout) + Neustart |
| `GET /api/health` | immer frei (ohne Auth) |

Optionale UI-Auth: `ui.password` setzen (Basic Auth, `ui.user` Default `admin`); leeres Passwort = offen.

## Dashboard (Energiefluss)

- `flow.js` — eigene `<zo-flow>`-Web-Component (SVG-Energiefluss, Live per SSE, Detailfenster je Kachel mit Tages-Chart; manuelle Steuerung „Entladen/Netzladen erlauben“, „Nimmt an der Steuerung teil“, manuelles Laden/Entladen)
- Hintergrund-Animation nach Wetter (Open-Meteo, ohne Key) und Tageszeit; Sonne (Korona, höhenabhängige Farbe) und Mond (NASA-Foto, Erdlicht, echte Phase), Sterne nach Standort und Uhrzeit aus Sonnenzeiten; Wolken in einem Canvas gezeichnet
- Statistik-Chart 24 h, Bericht (Energie/Tag, Tagesverlauf, Regalgüte, Stellbefehle, Störungen, Zyklusdauer), Log-Download

### Bedienung im Dashboard (Tipp/Klick)

| Element | Wirkung |
|---|---|
| **ZEN ONE** (Titelzeile) | Klappt die Bereiche unter dem Energiefluss ein/aus (Statistik, Tageswerte, Berichte, Log …). Bei ausgeblendetem unterem Teil wird der obere Teil so eingepasst, dass er komplett im Fenster liegt |
| **Temperatur** (z. B. „5,3 °C“) | Wetteranimation im Hintergrund: aus → low (weniger Sterne, Wolken und Tropfen, ohne Funkeln; schont schwache Grafikchips) → voll (Sonne/Mond, Wolken, Nebel, Regen/Schnee, Blitze) |
| **Kachel-Symbol** (links neben ⛶) | Wechselt zwischen **Vollansicht** und **Kompakt** (türkis = Kompakt aktiv). Kompakt ist für kleine Bildschirme (7-Zoll-Tablet, quer und hochkant): Ring links bzw. oben, Solar und Netz nebeneinander, Geräte darunter, ohne Verbindungslinien; Status, Build und K stehen im Fuß, oben bleibt nur das Vollbild-Symbol; Schrift im oberen Teil größer. Die Wahl merkt sich der Browser; zum Erzwingen: `?ansicht=ring`, `?ansicht=flow`, `?ansicht=auto` |
| **⛶** | Kiosk-Modus: Vollbild + Bildschirm wachhalten (auf Alexa/Silk ist dieser Tap nötig); türkis, solange Vollbild aktiv ist |
| **K** | Konfigurator (Einstellungen) öffnen |
| **Update** (erscheint nur bei neuem Release) | Lädt das neueste GitHub-Release und startet neu. Ohne Git-Checkout (z. B. als ZIP installiert) lädt der Knopf das Release-Archiv und ersetzt die Programmdateien; `data/` (Konfiguration, Verlauf) bleibt unberührt. Startet kein Dienstmanager (systemd) den Prozess neu, erscheint der Hinweis, ZEN ONE von Hand neu zu starten. |
| **PV / Netz / Haus / Geräte-Kachel** | Detailfenster: Tageswerte, Verlauf, Schalter „Nimmt an der Steuerung teil“ / „Entladen erlauben“ / „Netzladen erlauben“, manuelles Laden/Entladen, Akkupacks |
| **SoC-Leiste** in der Geräte-Kachel | Tippen wechselt zwischen **Ladestand** und **Min./Max.-Zellspannung** (kleinste/größte Zellspannung über alle Packs des Geräts, dazu ein Band auf der Skala 2,8–3,7 V); nochmal Tippen: zurück. Ohne Pack-Daten steht „–“. Wirkt für alle Geräte-Kacheln einzeln |
| **„100 %: …“** in der Geräte-Kachel | Letzte Vollladung: „heute“ / „vor 1 Tag“ / „vor N Tagen“; Tippen wechselt zum Datum. Farbe: grün < 7 Tage, amber ≤ 20 Tage, rot > 20 Tage |
| **Lade-Overlay** | Beim Seitenwechsel wird die aktuelle Seite abgedunkelt, das Z/O/ONE-Logo zeichnet sich auf und baut sich rückwärts wieder ab (Loop 3,4 s) |

Saison-Deko am Logo: Weihnachtsmütze (20.11.–30.12.), Feuerwerk (31.12. + 1.1.), Hasenohren + Ei (Ostern).

> ⚠️ **Zendure-Cloud nur an einer Stelle!** Pro Zendure-Konto ist nur **eine** Cloud-Verbindung gleichzeitig möglich. Läuft die Cloud zugleich in zen-one auf dem Pi, am PC, in der Android-App oder in Home Assistant, werfen sich die Verbindungen hinaus und Geräte erscheinen **offline**.

## MQTT-Geräte

Eigener MQTT-Client (ohne npm): Broker in `broker` (`host`, `port`, `user`, `password`, `userId`, optional `tls`),
Geräte mit `transport: "mqtt"`, `prodkey`, `deviceId`, `kind`. Themen: `…/properties/report` (lesen),
`iot/<prodkey>/<deviceId>/properties/write` (schreiben), inkl. register/time-sync.

- Antworten kommen auf `/<prod>/<dev>/…` **und** `iot/<prod>/<dev>/…`; beide werden verarbeitet.
- Der volle Report wird beim Verbinden und danach alle 60 s aktiv angefordert (`properties/read` mit `getAll`, wie zendure_ha) – einige Firmware pusht `acMode`/`socLimit`/`sn` sonst nie.
- `packData` (Zellspannung/Temperatur) wird je Pack zusammengeführt; Teil-Updates löschen keine Werte anderer Packs.
- Steuerbefehle gelten als angekommen, wenn das Gerät quittiert (`write/reply`, `invoke/reply`) oder der Report die Werte zurückmeldet. Bleibt die Quittung bei einem Gerät aus, das nachweislich quittiert, wird der Befehl einmal wiederholt (nie ein überholter Sollwert).
- Es werden nur die Topics der konfigurierten Geräte abonniert.

### Zendure-Cloud (optional)

Geräte, die nur über die Zendure-Cloud erreichbar sind (z. B. eine Insel-Anlage mit Hub/Ace), können über den Cloud-MQTT-Broker mitgeregelt werden – dieselbe Befehlsübersetzung wie lokal:

- Config: `"cloud": { "enabled": true, "apptoken": "<base64>" }` und beim MQTT-Gerät `"via": "cloud"` (Standard: lokaler Broker). Im Konfigurator: MQTT → „Zendure-Cloud“ und je Gerät „Verbindung“ (HTTP lokal / MQTT – lokaler Broker / MQTT – Zendure-Cloud; beim Umstellen eines HTTP-Geräts werden `prodkey`/`deviceId`/`sn` über die IP aus der Cloud-Geräteliste ergänzt).
- Die Zugangsdaten des Cloud-Brokers liefert die Zendure-API zusammen mit der Geräteliste (wie bei zendure_ha); Z-One verbindet sich als zweiter MQTT-Client (MQTT 3.1, persistente Session) nur, wenn die Cloud eingeschaltet ist **und** ein Gerät über die Cloud läuft.
- Der Cloud-Broker nimmt Abonnements **nur mit der Client-ID aus der Zendure-API** an (wie bei zendure_ha, per Messung belegt). Dieselbe ID nutzt auch die Home-Assistant-Integration: die Cloud deshalb nur in einem von beiden nutzen, sonst trennen sie sich gegenseitig. Verweigert der Broker ein Abo (SUBACK 0x80), wird das gemeldet und die Variante mit Suffix probiert; nicht abrufbare Zugangsdaten werden mit Wartezeit (30 s … 10 min) neu versucht.
- `register`/`time-sync` werden in der Cloud nie beantwortet; ein Gerät wird nur über seine eigene Verbindung ausgewertet. Cloud-Geräte gelten nach 150 s ohne Meldung als offline.
- **Zweites Zendure-Konto / zweiter Server (optional):** Hängt ein Teil der Geräte in einem anderen Zendure-Konto oder an einem anderen Zendure-MQTT-Server (z. B. EU `mqtt-eu.zen-iot.com`, global `mqtt.zen-iot.com`), trägst du im Konfigurator unter MQTT → Zendure-Cloud → „Zweites Zendure-Konto / zweiter Server“ den **apptoken des zweiten Kontos** ein (Config: `cloud.apptoken2`). zen-one holt Server und Zugangsdaten dieses Kontos aus der Zendure-API und verbindet sich mit beiden Konten gleichzeitig; die Geräte des zweiten Kontos fügst du mit diesem apptoken hinzu. **Reihenfolge einhalten:** erst den apptoken des zweiten Kontos eintragen und speichern, danach die Geräte hinzufügen. Sonst lehnt der erste Server das Abonnieren ab, und der zweite verbindet sich nicht. Alternativ nur ein anderer Server für dasselbe Konto (`cloud.server2`), einzelne Werte lassen sich mit `server2User`, `server2Password`, `server2ClientId` überschreiben (leer = wie beim ersten Konto). zen-one abonniert auf beiden Verbindungen dieselben Geräte-Topics und sendet Befehle über die Verbindung, über die das Gerät zuletzt geantwortet hat (unbekannt: an alle verbundenen). Status: `cloud.server2` (`host`, `connected`, `error`).
- Verbindungsstatus: `GET /api/state` → `cloud` (`enabled`, `devices`, `connected`, `error`, `notInCloud`). `notInCloud` nennt Cloud-Geräte, die nichts melden und die die Cloud als offline führt (nicht mit der Cloud verbunden bzw. Internetzugang des Geräts gesperrt – ein Zendure-Gerät meldet sich immer nur bei einem Broker). Je Gerät liefert `/api/state` `connection` (`http`|`mqtt`|`cloud`); das Dashboard zeigt sie als Symbol an der Kachel und als Zeile „Anbindung“ im Popup. Der apptoken wird in der API maskiert (`***`).
- Nur in der Pi/Linux/Windows-Edition (nicht ESP32). Braucht Internet; die Reaktion ist langsamer als lokal – nur dort einsetzen, wo lokal nichts geht.

## PV-Prognose

`forecast`: `{ source: "forecastsolar" | "solcast" | "none", tilt, azimuth, kwp, solcastKey, solcastSite, intervalMin }`.
- **Forecast.Solar** (öffentliche API, ohne Key; braucht `location` lat/lon + Neigung/Azimut/kWp)
- **Solcast** (Hobby-API; API-Key + Site-ID)
Der Regler holt die Prognose je `intervalMin` (Default 60) und liefert sie im `/api/state` (`forecast: {today_kwh, tomorrow_kwh, now_w}`).

## Zeitplan, Watchdog, Benachrichtigungen, Statistik (M3)

- **Zeitplan**: `schedule.windows[]` — `{days:[0-6], from, to, mode: zero|fixed|charge|locked, power?, soc?, chargePower?, fromOffset?, toOffset?}`;
  `from`/`to` dürfen `"sunrise"`/`"sunset"` sein (mit Versatz in Minuten, braucht `location:{lat,lon}`),
  `outside` = `"locked"` (Entladen gesperrt) oder `"zero"`, `excluded[]` Gerät-IDs, `minSoc.values[12]` Monatsreserve (**wird nur am 1. des Monats einmal in die Geräte-minSoc geschrieben**; danach gelten die Geräte-Einstellungen).
  Im charge-Fenster wird Netz-Laden (inputLimit) gestartet und beim Ziel-SOC/Fensterende beendet.
- **Watchdog**: Gerät offline nach `watchdog.offlineCycles` Zyklen → Meldung, wieder da → Meldung;
  schwache Packs unter `packMinVolt` → Meldung (Reset ab `packResetVolt`); `lastFull` wird bei 100 % gespeichert.
- **Notify**: Signal/WhatsApp (CallMeBot) + Webhook (`POST {"message": "..."}`), nicht blockierende Queue.
- **Statistik**: `data/history.db` (SQLite, node:sqlite) — Samples je Zyklus, `/api/stats?from&to&bucket`,
  Tagesübersicht per `watchdog.dailySummary`/`dailySummaryTime`.

## Schattenlauf (Vergleich mit Referenz-Controller)

`node tools/shadow-compare.ts --since "24 hours ago"` vergleicht die Journale von
Shadow-Instanz und Referenz-Instanz (Sollwerte + Regelsignal).
`node tools/kvs-mirror.ts` spiegelt die Werte des Referenz-Controllers (config_api) in die Shadow-Config
(für den Vergleich; die eigene Suite braucht kein KVS).

Umgebung:

| Variable | Default | Bedeutung |
|---|---|---|
| `ZENDURE_PORT` | `8080` | HTTP-Port (UI + API) |
| `ZENDURE_DATA_DIR` | `./data` | Datenverzeichnis (`config.json`, später `history.db`, `logs/`) |
| `ZENDURE_HOST` | alle Schnittstellen | Bind-Adresse des Servers (z. B. `127.0.0.1` = nur lokal; die Android-App setzt das) |
| `ZENDURE_LOCAL_IPS` | – | eigene IPv4-Adressen (kommagetrennt) für den LAN-Scan, falls das System die Netzschnittstellen nicht liefert |
| `ZENDURE_NO_UPDATE` | – | `1` = Update-Knopf aus (Android: Update über neue APK) |
| `ZENDURE_ANDROID` | – | `1` schaltet die Android-Zählertypen frei (Shelly-Cloud, Zendure-Konto/D0); wird nur von der Android-App gesetzt |

## Tests

```bash
node --test                                   # Unit-/Integrationstests (Regelkern, Regler, Server, Statistik, MQTT, Schutz-Rangfolge)
node tools/ui-e2e.mjs                         # Dashboard-Bedienung im echten Chromium gegen Fake-Geraete (Kacheln, Popup, Schalter, Regler)
node tools/ui-e2e.mjs setup                   # Konfigurator: Rundlauf Laden -> Formular -> Speichern, alle Bereiche
node tools/sim.ts                           # Langzeit-Simulation in virtueller Zeit: der echte Regler gegen simulierte Geraete, PV und Hauslast (mehrere Stunden bis 24 h in Sekunden), Vergleich mit tests/sim-baseline.json
node tools/sim-export-load.ts YYYY-MM-DD     # echten Tag (Hauslast + PV) aus der Historie fuer die Simulation exportieren (privat, nicht im Repo)
```

## Struktur

```
src/                 Backend (TypeScript, Node 24)
  main.ts            Einstieg
  server.ts          HTTP-Server: API + statisches Dashboard
  config.ts          Config laden/speichern (atomar)
  version.ts
web/                 Dashboard (Vanilla HTML/JS, kein Build)
tests/               node:test (Unit + Integration)
deploy/              systemd-Unit (Vorlage), macOS-Skripte (`deploy/macos`: Starten, Autostart per launchd)
docs/                Verträge, Skizzen
```

## Lizenz

MIT — siehe [LICENSE](LICENSE).
