#!/usr/bin/env node
import { spawn } from "node:child_process";
import { setDefaultResultOrder } from "node:dns";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir, loadConfig, saveConfig } from "./config.ts";
import { prepare } from "./core/regulation.ts";
import { defaultIo, Regulator, type RegulatorIo } from "./regulator.ts";
import { MqttHub } from "./io/mqtt_devices.ts";
import { Stats } from "./store/stats.ts";
import { StateStore } from "./store/state.ts";
import { createApp } from "./server.ts";
import { isMacApp } from "./standalone.ts";
import { APP_NAME, VERSION } from "./version.ts";

// Web-Ordner: Reihenfolge ZENDURE_WEB_DIR, ./web (cwd), ../web relativ zum Skript.
// Fehlt er (z. B. Windows-exe), liefert der Server eingebettete Assets.
function resolveWebDir(): string {
  const cands = [
    process.env.ZENDURE_WEB_DIR,
    join(process.cwd(), "web"),
    process.argv[1] ? join(dirname(process.argv[1]), "..", "web") : null,
  ].filter((x): x is string => !!x);
  for (const c of cands) if (existsSync(c)) return c;
  return cands[1] ?? "";
}
const webDir = resolveWebDir();

const raw = loadConfig();
// Beim ersten Start: Config mit Defaults schreiben (sichtbar machen, was gilt).
saveConfig(raw);

const prepared = prepare(raw);
const stats = new Stats(join(dataDir(), "history.db"));
const stateStore = new StateStore(join(dataDir(), "state.json"));
// MQTT-Geräte (Hyper/Hub/AIO/Ace …) über einen eigenen schlanken Client
let reg: Regulator | null = null;
const hub = new MqttHub({
  broker: () => reg!.cfg.broker,
  devices: () => reg!.cfg.devices,
  cloud: () => reg!.cfg.cloud,
  dryRun: () => reg!.cfg.dryRun,
  log: (m) => console.log(`[mqtt] ${m}`),
});
const io: RegulatorIo = {
  ...defaultIo,
  readMqtt: (dc) => hub.read(dc),
  writeMqtt: (dc, props) => hub.write(dc, props),
};
const regulator = new Regulator(prepared, io, { stats, state: stateStore, saveConfig, cloudStatus: () => hub.cloudStatus(), cloudDefaults: () => hub.cloudDefaults() });
reg = regulator;

// Windows: DNS liefert teils IPv6 zuerst, obwohl IPv6 nicht geroutet ist → IPv4 bevorzugen (GitHub-Abruf).
try { setDefaultResultOrder("ipv4first"); } catch { /* egal */ }

const port = Number(process.env.ZENDURE_PORT ?? raw.port) || 8080;
const server = createApp(webDir, regulator);

// Log-Ausgabe zusaetzlich in Datei (Windows-exe laeuft spaeter ohne Konsolenfenster)
if (process.platform === "win32" && process.execPath.toLowerCase().endsWith(".exe")) {
  try {
    const logFile = join(dataDir(), "zen-one.log");
    mkdirSync(dataDir(), { recursive: true });
    const origLog = console.log.bind(console);
    const origErr = console.error.bind(console);
    const toFile = (args: unknown[]) => {
      try {
        appendFileSync(logFile, args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
      } catch { /* egal */ }
    };
    console.log = (...args: unknown[]) => { toFile(args); try { origLog(...args); } catch { /* kein Konsolenhandle */ } };
    console.error = (...args: unknown[]) => { toFile(args); try { origErr(...args); } catch { /* egal */ } };
  } catch { /* egal */ }
}

let listenTries = 0;
let listeningStarted = false;
server.on("listening", () => {
  if (listeningStarted) return;
  listeningStarted = true;
  console.log(
    `${APP_NAME} ${VERSION} läuft: http://localhost:${port}/  (Daten: ${dataDir()}, dryRun: ${regulator.cfg.dryRun}, Intervall: ${regulator.cfg.regulation.intervalMs} ms)`,
  );
  hub.start();
  regulator.start();
  // Mac-Programm: Dashboard im Standardbrowser öffnen (nicht beim Autostart per launchd: dort ZENDURE_NO_BROWSER=1)
  if (isMacApp() && process.env.ZENDURE_NO_BROWSER !== "1") {
    const url = `http://localhost:${port}/`;
    try {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.on("error", () => console.log(`Browser-Start fehlgeschlagen, öffne manuell: ${url}`));
      child.unref();
      console.log(`Browser-Start angestoßen: ${url}`);
    } catch {
      console.log(`Browser-Start fehlgeschlagen, öffne manuell: ${url}`);
    }
  }
  // Portable Windows-exe: Dashboard automatisch im Standardbrowser öffnen
  if (
    process.platform === "win32" &&
    process.execPath.toLowerCase().endsWith(".exe") &&
    process.env.ZENDURE_NO_BROWSER !== "1"
  ) {
    // `explorer.exe` ist auf Windows der robusteste Weg, den Standardbrowser zu öffnen:
    // kein cmd-Fenster, kein `start`-Shell-Verhalten, das flaky sein kann.
    const url = `http://localhost:${port}/`;
    try {
      const child = spawn(process.env.SystemRoot + "\\explorer.exe", [url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      console.log(`Browser-Start angestoßen: ${url}`);
    } catch {
      /* Browser-Start fehlgeschlagen – URL steht im Log */
      console.log(`Browser-Start fehlgeschlagen, öffne manuell: ${url}`);
    }
  }
});

function tryListen(): void {
  // ZENDURE_HOST: z. B. 127.0.0.1 (Android-App: nur lokal erreichbar); ohne Angabe wie bisher auf allen Schnittstellen
  if (process.env.ZENDURE_HOST) server.listen(port, process.env.ZENDURE_HOST);
  else server.listen(port);
}

// Nach einem Windows-exe-Update kann der alte Prozess den Port noch kurz halten → erneut versuchen.
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE" && listenTries < 40) {
    listenTries++;
    setTimeout(tryListen, 500);
    return;
  }
  console.error("Server-Fehler:", err);
  process.exit(1);
});
tryListen();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    hub.stop();
    regulator.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
