// Diagnosebericht fuer Fehlermeldungen (Markdown): Version/Branch/System, Geraete, Regelung, Log-Ausschnitt.
// Geheimnisse (Passwoerter, Tokens, Keys, Cloud-Zugang) werden nie ausgegeben bzw. geschwaerzt,
// Seriennummern auf die letzten 4 Zeichen gekuerzt, Standort nur grob.
import { readDeviceInfo, formatDeviceInfo, rpcGet } from "./io/device_rpc.ts";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, platform, release, arch } from "node:os";
import { dirname, join } from "node:path";
import type { AppConfig } from "./core/types.ts";
import type { Regulator } from "./regulator.ts";
import { isMacApp } from "./standalone.ts";
import { VERSION } from "./version.ts";

// Projektwurzel (pi/linux) ohne import.meta (funktioniert auch gebuendelt als CJS/EXE).
const ROOT = (() => {
  const fromArgv = process.argv[1] ? join(dirname(process.argv[1]), "..") : "";
  if (fromArgv && existsSync(join(fromArgv, "package.json"))) return fromArgv;
  return process.cwd();
})();
export const GITHUB_REPO = "3IUN/zen-one";
const STARTED_AT = Date.now();

export interface BuildSource {
  source: "git" | "release" | "exe";
  branch: string;
  commit: string;
  date: string;
  dirty: boolean;
}

function git(args: string[]): string {
  try {
    return execFileSync("git", ["-c", "safe.directory=*", "-C", ROOT, ...args], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function isExe(): boolean {
  return process.platform === "win32" && process.execPath.toLowerCase().endsWith(".exe") && !/node\.exe$/i.test(process.execPath);
}

/** Edition als Text, passend zu den Optionen des GitHub-Bug-Formulars. */
export function editionLabel(): string {
  if (isExe()) return "Windows (EXE)";
  if (isMacApp()) return "macOS (Programm)";
  return "Raspberry Pi / Linux (Node)";
}

/** Woher stammt der laufende Stand? Git-Checkout (Branch/Commit), sonst Release-Archiv bzw. EXE. */
export function buildSource(): BuildSource {
  if (isExe() || isMacApp()) return { source: "exe", branch: "", commit: "", date: "", dirty: false };
  if (existsSync(join(ROOT, "..", "..", ".git")) || existsSync(join(ROOT, ".git"))) {
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch) {
      return {
        source: "git",
        branch,
        commit: git(["rev-parse", "--short", "HEAD"]),
        date: git(["log", "-1", "--format=%cs"]),
        dirty: git(["status", "--porcelain", "--untracked-files=no"]) !== "",
      };
    }
  }
  return { source: "release", branch: "", commit: "", date: "", dirty: false };
}

export function branchWarning(b: BuildSource = buildSource()): string {
  if (b.source === "git" && b.branch && b.branch !== "main" && b.branch !== "HEAD") {
    return `Dieser Stand stammt vom Git-Branch '${b.branch}', nicht von 'main'. Neue Versionen erscheinen nur auf 'main' bzw. als Release (Update-Knopf).`;
  }
  return "";
}

const SECRET_KEY = /pass|token|secret|key|auth|apptoken|account|mail|server2user|server2clientid/i;

/** Alle String-Werte aus Config-Feldern mit geheimen Namen einsammeln. */
export function secretValues(cfg: unknown): string[] {
  const out = new Set<string>();
  const walk = (o: unknown, key: string): void => {
    if (Array.isArray(o)) { o.forEach((x) => walk(x, key)); return; }
    if (o && typeof o === "object") {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, k);
      return;
    }
    if (typeof o === "string" && o.length >= 4 && SECRET_KEY.test(key)) out.add(o);
  };
  walk(cfg, "");
  return [...out].sort((a, b) => b.length - a.length);
}

export function redact(text: string, cfg: AppConfig | null, extraSerials: string[] = []): string {
  let t = text;
  if (cfg) {
    for (const s of secretValues(cfg)) t = t.split(s).join("***");
    for (const d of cfg.devices ?? []) if (d.sn && d.sn.length > 6) extraSerials.push(d.sn);
  }
  // Standort (Koordinaten, z. B. aus Forecast.Solar-Fehlermeldungen): wie bei den Seriennummern mit *** gekuerzt,
  // vor dem Punkt bleibt die Zahl, nach dem Punkt die letzten zwei Stellen ("52.9914" -> "52.***14")
  const maskCoord = (c: string): string => {
    const m = /^(-?\d{1,3})\.(\d{3,})$/.exec(c);
    return m ? `${m[1]}.***${m[2].slice(-2)}` : c;
  };
  const loc = cfg?.location;
  if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon)) {
    for (const v of [loc.lat, loc.lon]) {
      for (const f of new Set([String(v), v.toFixed(4), v.toFixed(3)])) if (/^-?\d{1,3}\.\d{3,}$/.test(f)) t = t.split(f).join(maskCoord(f));
    }
  }
  t = t.replace(/-?\b\d{1,3}\.\d{3,}(?=\s*,\s*-?\d{1,3}\.\d{3,}\b)|(?<=-?\b\d{1,3}\.\d{3,}\s*,\s*)-?\d{1,3}\.\d{3,}\b/g, (m) => maskCoord(m));
  for (const sn of new Set(extraSerials)) if (sn && sn.length > 6) t = t.split(sn).join("***" + sn.slice(-4));
  try {
    const home = homedir();
    if (home.length > 3) t = t.split(home).join("~");
  } catch { /* egal */ }
  return t;
}

const INTERESTING = /fehler|error|warn|traceback|exception|timeout|offline|nicht erreichbar|getrennt|disconnect|verweiger|refused|abgelehnt|fehlgeschlagen|schutz|watchdog|uebersprungen|übersprungen|neustart|startet|veraltet|503|502/i;

export function logExcerpt(lines: string[], mode: "issues" | "all", minutes: number, n: number): string[] {
  let ls = lines;
  if (minutes > 0) {
    // Log-Zeilen beginnen mit "[YYYY-MM-DD HH:MM:SS]"
    const limit = Date.now() - minutes * 60000;
    ls = ls.filter((l) => {
      const m = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\]/.exec(l);
      if (!m) return true;
      return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() >= limit;
    });
  }
  if (mode === "issues") {
    const idx = new Set<number>();
    ls.forEach((l, i) => { if (INTERESTING.test(l)) { idx.add(i - 1); idx.add(i); } });
    ls = [...idx].filter((i) => i >= 0 && i < ls.length).sort((a, b) => a - b).map((i) => ls[i]);
  }
  const cap = Math.max(10, Math.min(Number.isFinite(n) ? n : 300, 3000));
  return ls.slice(-cap);
}

function fmtUp(s: number): string {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `${d}d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m`;
}

export function buildDiagnostics(regulator: Regulator | null, opts: { mode?: "issues" | "all"; minutes?: number; n?: number; withLog?: boolean; deviceInfo?: string[] } = {}): string {
  const mode = opts.mode ?? "issues";
  const b = buildSource();
  const cfg: AppConfig | null = regulator ? (regulator.cfg as AppConfig) : null;
  const snap: any = regulator ? regulator.getSnapshot() : null;
  const o: string[] = [];
  o.push("### Diagnose ZEN ONE", "");
  o.push(`- Version: \`${VERSION}\`` + (isExe() ? " (Windows-EXE)" : isMacApp() ? " (macOS-Programm)" : ""));
  if (b.source === "git") o.push(`- Stand: Git-Branch \`${b.branch}\`, Commit \`${b.commit}\` (${b.date})${b.dirty ? ", lokal geaendert" : ""}`);
  else o.push(`- Stand: ${b.source === "exe" ? (isMacApp() ? "macOS-Programm (Release)" : "Windows-EXE (Release)") : "Release-Archiv (kein Git)"}`);
  const w = branchWarning(b);
  if (w) o.push(`- **WARNUNG:** ${w}`);
  o.push(`- System: ${platform()} ${release()} (${arch()}), Node ${process.versions.node}`);
  o.push(`- Laeuft seit: ${new Date(STARTED_AT).toLocaleString("de-DE")} (${fmtUp(Math.round((Date.now() - STARTED_AT) / 1000))})`);
  if (snap) {
    o.push(`- Betrieb: ${snap.dryRun ? "**dryRun (schreibt nicht)**" : "scharf"}, Takt ${snap.intervalMs} ms, Sollwert ${snap.setpoint} W, Zyklus #${snap.cycleId}`);
    o.push(`- Netz: ${snap.grid?.online ? "online" : "OFFLINE"}${snap.grid?.power != null ? `, ${Math.round(snap.grid.power)} W` : ""}`);
    const c = snap.cloud;
    if (c) o.push(`- Cloud-MQTT: ${c.enabled ? (c.connected ? "verbunden" : "NICHT verbunden") : "aus"}${c.error ? `, Fehler: ${c.error}` : ""}${c.notInCloud?.length ? `, nicht in der Cloud: ${c.notInCloud.join(", ")}` : ""}${c.conflict ? ", VERBINDUNG WIRD STÄNDIG GETRENNT (Konto an anderer Stelle aktiv?)" : ""}`);
    o.push(`- Standort gesetzt: ${cfg?.location ? "ja" : "nein"}, Wetter: ${snap.weather ? snap.weather.label : "keins"}, Prognose: ${snap.forecast ? "ja" : "nein"}${snap.forecastError ? ` (Fehler: ${snap.forecastError})` : ""}`);
    o.push("", "#### Geraete");
    for (const d of snap.devices ?? []) {
      o.push(`- **${d.label ?? d.id}**: ${d.available ? "online" : "OFFLINE"}, Verbindung ${d.connection ?? "?"}, SOC ${d.soc ?? "?"} %, SN ${d.serial ? "***" + String(d.serial).slice(-4) : "?"}, `
        + `Teilnahme ${d.participates === false ? "nur Anzeige" : "ja"}, batterielos ${d.batteryless ? "ja" : "nein"}, Ziel ${d.target ?? "?"} W, `
        + `Solar ${d.solarPower ?? "?"} W, Haus ${d.outputHomePower ?? "?"} W, Netz-Eingang ${d.gridInputPower ?? "?"} W, RSSI ${d.rssi ?? "?"}`
        + `${d.manualActive ? ", MANUELL aktiv" : ""}${d.calibActive ? ", Kalibrierung" : ""}${d.coldKick ? ", Kaelte-Weckruf" : ""}${d.cellProtected ? ", Zellschutz" : ""}`);
    }
    if (!(snap.devices ?? []).length) o.push("(keine konfiguriert)");
    if (opts.deviceInfo?.length) o.push("", "#### Geraete-Abfrage (lesend, direkt am Geraet)", ...opts.deviceInfo);
    if (cfg) {
      o.push("", "#### Regelung (Auszug aus der Config)", "```json");
      o.push(JSON.stringify({ regulation: cfg.regulation, safety: cfg.safety, schedule: { enabled: (cfg.schedule as any)?.enabled }, grid: { type: (cfg.grid as any)?.type }, port: cfg.port }, null, 1));
      o.push("```");
    }
  } else {
    o.push("- (Regler nicht gestartet)");
  }
  if (opts.withLog !== false) {
    const all = regulator ? regulator.getLogs(0).lines : [];
    const lines = logExcerpt(all, mode, opts.minutes ?? 0, opts.n ?? 300);
    const label = (mode === "issues" ? "nur Auffaelliges" : "letzte Zeilen") + (opts.minutes ? `, letzte ${opts.minutes} min` : "");
    o.push("", `#### Log (${label}, ${lines.length} Zeilen)`, "```", ...(lines.length ? lines : ["(keine passenden Zeilen)"]), "```");
  }
  const serials: string[] = [];
  for (const d of snap?.devices ?? []) { if (d.serial) serials.push(String(d.serial)); for (const p of d.packs ?? []) if (p.sn) serials.push(String(p.sn)); }
  return redact(o.join("\n"), cfg, serials) + "\n";
}

/** Fragt alle Geräte mit lokaler IP lesend ab (Laufzeit, Firmware, Fehlerzustand). Nur für den Diagnosebericht. */
export async function collectDeviceInfo(regulator: Regulator | null, rpc?: typeof rpcGet): Promise<string[]> {
  const cfg: AppConfig | null = regulator ? (regulator.cfg as AppConfig) : null;
  const devs = (cfg?.devices ?? []).filter((d) => d.transport !== "mqtt" && d.ip);
  if (!devs.length) return [];
  const res = await Promise.all(devs.map(async (d) => formatDeviceInfo(d.label || d.id, await readDeviceInfo(d.ip, rpc))));
  return res;
}

export function buildLogOnly(regulator: Regulator | null, mode: "issues" | "all", minutes: number, n: number): string {
  const cfg: AppConfig | null = regulator ? (regulator.cfg as AppConfig) : null;
  const snap: any = regulator ? regulator.getSnapshot() : null;
  const serials: string[] = [];
  for (const d of snap?.devices ?? []) { if (d.serial) serials.push(String(d.serial)); for (const p of d.packs ?? []) if (p.sn) serials.push(String(p.sn)); }
  const lines = logExcerpt(regulator ? regulator.getLogs(0).lines : [], mode, minutes, n);
  return redact(lines.join("\n") + "\n", cfg, serials);
}
