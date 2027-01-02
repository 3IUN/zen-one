import { existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WEB_EMBED } from "./web_embed.ts";
import { extname, join, normalize, sep } from "node:path";
import { normalizeConfig, saveConfig } from "./config.ts";
import { prepare } from "./core/regulation.ts";
import { sunTimes, timelineSegments } from "./core/schedule.ts";
import type { AppConfig } from "./core/types.ts";
import { cloudDeviceList } from "./io/cloud.ts";
import { readDeviceReport } from "./io/device_http.ts";
import { accountMeterEnabled } from "./io/zendure_account.ts";
import { readGrid } from "./io/grid.ts";
import { scanLanDevices } from "./io/lan_scan.ts";
import type { Regulator } from "./regulator.ts";
import { checkUpdate, runUpdate } from "./update.ts";
import { readDeviceInfo } from "./io/device_rpc.ts";
import { readShellyLoad, readShellySource, shellyName } from "./io/shelly_load.ts";
import { buildDiagnostics, buildLogOnly, collectDeviceInfo, branchWarning, buildSource, editionLabel, GITHUB_REPO } from "./diagnostics.ts";
import { reportCsv, reportPdf } from "./report_export.ts";
import { APP_NAME, VERSION } from "./version.ts";

const STARTED_AT = Date.now();
let UPDATE_CACHE: { at: number; data: Awaited<ReturnType<typeof checkUpdate>> } | null = null;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function sendText(res: ServerResponse, status: number, text: string, filename?: string): void {
  const data = Buffer.from(text, "utf8");
  const h: Record<string, string | number> = {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
  };
  if (filename) h["Content-Disposition"] = `attachment; filename="${filename}"`;
  res.writeHead(status, h);
  res.end(data);
}

const GZ_TYPES = new Set([".html", ".js", ".css", ".json", ".webmanifest", ".svg"]);
const GZ_CACHE = new Map<string, { key: string; buf: Buffer }>();

/** Statische Datei senden; Textdateien gzip-komprimiert, wenn der Browser es kann (Ergebnis je Datei im Speicher, bis sich die Datei aendert). */
function sendFile(req: IncomingMessage, res: ServerResponse, path: string): void {
  const ext = extname(path).toLowerCase();
  const headers: Record<string, string | number> = {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  };
  let body = readFileSync(path);
  if (GZ_TYPES.has(ext) && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? "")) && body.length > 1024) {
    const st = statSync(path);
    const key = `${st.mtimeMs}:${st.size}`;
    let c = GZ_CACHE.get(path);
    if (!c || c.key !== key) {
      c = { key, buf: gzipSync(body, { level: 9 }) };
      GZ_CACHE.set(path, c);
    }
    body = c.buf;
    headers["Content-Encoding"] = "gzip";
    headers["Vary"] = "Accept-Encoding";
  }
  headers["Content-Length"] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

async function readJsonBody(req: IncomingMessage, limit = 512 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = c as Buffer;
    size += buf.length;
    if (size > limit) throw new Error("Anfrage zu groß");
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Ungültiges JSON");
  }
}

function isAuthed(req: IncomingMessage, cfg: AppConfig): boolean {
  const ui = cfg.ui;
  if (!ui || ui.auth === false || !ui.password) return true;
  const h = req.headers.authorization;
  if (!h || !h.startsWith("Basic ")) return false;
  const decoded = Buffer.from(h.slice(6), "base64").toString("utf8");
  return decoded === `${ui.user}:${ui.password}`;
}

/** Passwort maskieren: "***" bedeutet „unverändert lassen“ beim Speichern. */
function maskConfig(cfg: AppConfig): AppConfig {
  const c = structuredClone(cfg);
  if (c.ui.password) c.ui.password = "***";
  if (c.broker.password) c.broker.password = "***";
  if (c.cloud?.apptoken) c.cloud.apptoken = "***";
  if (c.cloud?.server2Password) c.cloud.server2Password = "***";
  if (c.cloud?.apptoken2) c.cloud.apptoken2 = "***";
  if (c.grid.type === "zendure_account" && c.grid.password) c.grid.password = "***";
  if (c.grid.type === "shelly_cloud" && c.grid.authKey) c.grid.authKey = "***";
  if (c.notify.signal.apikey) c.notify.signal.apikey = "***";
  if (c.notify.whatsapp.apikey) c.notify.whatsapp.apikey = "***";
  if (c.forecast?.solcastKey) c.forecast.solcastKey = "***";
  return c;
}

function restoreSecrets(incoming: AppConfig, previous: AppConfig): void {
  if (incoming.ui.password === "***") incoming.ui.password = previous.ui.password;
  if (incoming.broker.password === "***") incoming.broker.password = previous.broker.password;
  if (incoming.cloud && incoming.cloud.apptoken === "***") incoming.cloud.apptoken = previous.cloud?.apptoken ?? "";
  if (incoming.cloud && incoming.cloud.apptoken2 === "***") { if (previous.cloud?.apptoken2) incoming.cloud.apptoken2 = previous.cloud.apptoken2; else delete incoming.cloud.apptoken2; }
  if (incoming.cloud && incoming.cloud.server2Password === "***") { if (previous.cloud?.server2Password) incoming.cloud.server2Password = previous.cloud.server2Password; else delete incoming.cloud.server2Password; }
  if (incoming.grid.type === "shelly_cloud" && incoming.grid.authKey === "***") incoming.grid.authKey = previous.grid.type === "shelly_cloud" ? previous.grid.authKey : "";
  if (incoming.grid.type === "zendure_account" && incoming.grid.password === "***") incoming.grid.password = previous.grid.type === "zendure_account" ? previous.grid.password : "";
  if (incoming.notify.signal.apikey === "***") incoming.notify.signal.apikey = previous.notify.signal.apikey;
  if (incoming.notify.whatsapp.apikey === "***") incoming.notify.whatsapp.apikey = previous.notify.whatsapp.apikey;
  if (incoming.forecast && incoming.forecast.solcastKey === "***") incoming.forecast.solcastKey = previous.forecast?.solcastKey ?? "";
}

/**
 * HTTP-Server: API + statische Auslieferung des Dashboards.
 * Ohne Regulator (Tests) liefert /api/state nur Basisinfos.
 */
export function createApp(webDir: string, regulator?: Regulator): Server {
  const webRoot = normalize(webDir);

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    // ---- Auth (nur wenn ein Passwort gesetzt ist) -------------------------
    // Gilt für die komplette Oberfläche und alle APIs (außer /api/health).
    if (regulator && pathname !== "/api/health" && !isAuthed(req, regulator.cfg)) {
      res.writeHead(401, {
        "Content-Type": "application/json; charset=utf-8",
        "WWW-Authenticate": 'Basic realm="Zendure One"',
      });
      res.end(JSON.stringify({ ok: false, error: "auth required" }));
      return;
    }

    if (pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, name: APP_NAME, version: VERSION });
    }

    // Build-Info + Update-Prüfung gegen das GitHub-Repo (Cache 10 Minuten)
    if (pathname === "/api/update") {
      const force = url.searchParams.get("force") === "1";
      if (!force && UPDATE_CACHE && Date.now() - UPDATE_CACHE.at < 10 * 60 * 1000) {
        return sendJson(res, 200, UPDATE_CACHE.data);
      }
      try {
        const info = await checkUpdate();
        UPDATE_CACHE = { at: Date.now(), data: info };
        return sendJson(res, 200, info);
      } catch (e) {
        if (UPDATE_CACHE) return sendJson(res, 200, { ...UPDATE_CACHE.data, stale: true });
        return sendJson(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname === "/api/state") {
      if (regulator) return sendJson(res, 200, regulator.getSnapshot());
      return sendJson(res, 200, {
        ok: true,
        name: APP_NAME,
        version: VERSION,
        uptime_s: Math.round((Date.now() - STARTED_AT) / 1000),
        dryRun: true,
        stage: "M0",
      });
    }

    if (pathname === "/api/device/info") {
      const idx = Number(url.searchParams.get("index"));
      const dc = regulator ? (regulator.cfg as AppConfig).devices?.[idx] : undefined;
      if (!dc) return sendJson(res, 404, { ok: false, error: "Gerät unbekannt" });
      if (dc.transport === "mqtt" || !dc.ip) return sendJson(res, 200, { ok: false, error: "Die Abfrage gibt es nur für Geräte mit lokaler Verbindung (HTTP)." });
      const info = await readDeviceInfo(dc.ip);
      return sendJson(res, 200, { ok: info.ok, error: info.error, label: dc.label, at: Date.now(), uptimeS: info.uptimeS, modules: info.moduleList ?? [], errorCount: info.errorCount, deviceError: info.deviceError });
    }

    if (pathname === "/api/devices/info") {
      const lines = await collectDeviceInfo(regulator ?? null).catch(() => [] as string[]);
      return sendJson(res, 200, { ok: true, lines });
    }

    if (pathname === "/api/diagnostics") {
      const q = url.searchParams;
      const mode = q.get("mode") === "all" ? "all" : "issues";
      const minutes = Math.max(0, Math.min(Number(q.get("minutes") ?? 0) || 0, 10080));
      const n = Number(q.get("n") ?? 300) || 300;
      const onlyLog = q.get("section") === "log";
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "").replace(/^(\d{8})(\d{6})$/, "$1-$2");
      const deviceInfo = onlyLog ? [] : await collectDeviceInfo(regulator ?? null).catch(() => []);
      const body = onlyLog ? buildLogOnly(regulator ?? null, mode, minutes, n) : buildDiagnostics(regulator ?? null, { mode, minutes, n, deviceInfo });
      const fn = `zen-one-${onlyLog ? "log" : "diagnose"}-${stamp}.${onlyLog ? "txt" : "md"}`;
      return sendText(res, 200, body, q.get("download") === "1" ? fn : undefined);
    }

    if (pathname === "/api/buildinfo") {
      const b = buildSource();
      return sendJson(res, 200, { ok: true, version: VERSION, build: b, branchWarning: branchWarning(b), repo: GITHUB_REPO, edition: editionLabel() });
    }

    if (pathname === "/api/log") {
      const since = Number(url.searchParams.get("since") ?? 0) || 0;
      if (regulator) return sendJson(res, 200, regulator.getLogs(since));
      return sendJson(res, 200, { lines: [], next: 0 });
    }

    if (pathname === "/api/stats") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      const now = Math.floor(Date.now() / 1000);
      let from = Number(url.searchParams.get("from") ?? "") || now - 86400;
      let to = Number(url.searchParams.get("to") ?? "") || now;
      let bucket = Number(url.searchParams.get("bucket") ?? "") || 300;
      // Missbrauchsgrenzen: mindestens 15 s Bucket, höchstens 366 Tage Zeitraum
      if (!Number.isFinite(from) || !Number.isFinite(to)) { from = now - 86400; to = now; }
      if (to < from) [from, to] = [to, from];
      if (to - from > 366 * 86400) { to = from + 366 * 86400; }
      if (!Number.isFinite(bucket) || bucket < 15) bucket = 15;
      if (bucket > 86400) bucket = 86400;
      const devParam = url.searchParams.get("dev");
      if (devParam !== null && devParam !== "") {
        const dev = Number(devParam);
        if (!Number.isInteger(dev) || dev < 0) return sendJson(res, 400, { ok: false, error: "dev ungueltig" });
        const db = regulator.statsDeviceRange(from, to, bucket, dev);
        return sendJson(res, 200, { ok: true, from, to, bucket, dev, buckets: db ?? [] });
      }
      const r = regulator.statsRange(from, to, bucket);
      return sendJson(res, 200, {
        ok: true,
        from,
        to,
        bucket,
        buckets: r?.buckets ?? [],
        energy: r?.energy ?? null,
      });
    }

    if (pathname === "/api/report") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      const days = Number(url.searchParams.get("days") ?? "") || 30;
      const fromP = url.searchParams.get("from") ?? "";
      const toP = url.searchParams.get("to") ?? "";
      const mf = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromP);
      const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toP);
      let r;
      if (mf && mt) {
        const f = Math.floor(new Date(Number(mf[1]), Number(mf[2]) - 1, Number(mf[3]), 0, 0, 0).getTime() / 1000);
        const t = Math.floor(new Date(Number(mt[1]), Number(mt[2]) - 1, Number(mt[3]), 23, 59, 59).getTime() / 1000);
        r = regulator.report(1, f, t);
      } else {
        r = regulator.report(days);
      }
      return sendJson(res, 200, {
        ok: true,
        days: r?.days ?? [],
        hourly: r?.hourly ?? [],
        totals: r?.totals ?? null,
        devices: r?.devices ?? [],
        intervalMs: r?.intervalMs ?? null,
        archive: r?.archive ?? null,
        loads: (() => {
          let f: number, t: number;
          if (mf && mt) {
            f = new Date(Number(mf[1]), Number(mf[2]) - 1, Number(mf[3]), 0, 0, 0).getTime() / 1000;
            t = new Date(Number(mt[1]), Number(mt[2]) - 1, Number(mt[3]), 23, 59, 59).getTime() / 1000;
          } else {
            t = Date.now() / 1000;
            f = t - Math.max(1, Math.min(days, 3660)) * 86400;
          }
          return regulator.loadReport(Math.floor(f), Math.floor(t));
        })(),
      });
    }

    if (pathname === "/api/loads/history") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      const id = String(url.searchParams.get("id") ?? "");
      const now = Math.floor(Date.now() / 1000);
      let from = Number(url.searchParams.get("from") ?? "") || now - 86400;
      let to = Number(url.searchParams.get("to") ?? "") || now;
      let bucket = Number(url.searchParams.get("bucket") ?? "") || 300;
      if (to < from) [from, to] = [to, from];
      if (to - from > 366 * 86400) to = from + 366 * 86400;
      if (!Number.isFinite(bucket) || bucket < 15) bucket = 15;
      const h = regulator.loadHistory(id, from, to, bucket);
      return sendJson(res, 200, { ok: true, id, from, to, bucket, ...(h ?? { buckets: [], daily: [], sessions: [], summary: null }) });
    }

    if (pathname === "/api/test/load") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      const ip = String(body?.ip ?? "").trim();
      if (!ip) return sendJson(res, 400, { ok: false, error: "ip fehlt" });
      try {
        const r = body?.kind === "solar" || body?.kind === "battery" ? await readShellySource(ip, Number(body?.channel) || 0, 4000) : await readShellyLoad(ip, Number(body?.channel) || 0, 4000);
        let name = "";
        try { name = await shellyName(ip, 3000); } catch { /* Name ist optional */ }
        return sendJson(res, 200, { ok: true, name, reading: r });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Erweiterte Bericht-Verlaeufe (Sollwert/Netzsaldo/SOC je Zeitpunkt) im gewaehlten Zeitraum
    if (pathname === "/api/report/verlauf") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      const days = Number(url.searchParams.get("days") ?? "") || 1;
      const fromP = url.searchParams.get("from") ?? "";
      const toP = url.searchParams.get("to") ?? "";
      const mf = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromP);
      const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toP);
      let fromSec: number;
      let toSec: number;
      if (mf && mt) {
        fromSec = Math.floor(new Date(Number(mf[1]), Number(mf[2]) - 1, Number(mf[3]), 0, 0, 0).getTime() / 1000);
        toSec = Math.floor(new Date(Number(mt[1]), Number(mt[2]) - 1, Number(mt[3]), 23, 59, 59).getTime() / 1000);
      } else {
        const n = Math.max(1, Math.min(366, Math.round(days)));
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (n - 1));
        fromSec = Math.floor(start.getTime() / 1000);
        toSec = Math.floor(Date.now() / 1000);
      }
      // Bucket-Groesse: bis 30 Tage (so lange liegen die Rohdaten vor) 5 min, darueber 60 min (nur noch Tageswerte vorhanden)
      const spanDays = (toSec - fromSec) / 86400;
      let bucketSec = 300;
      if (spanDays > 30) bucketSec = 3600;
      const sr = regulator.statsRange(fromSec, toSec, bucketSec);
      // Ladestand je Gerät (Index) als eigene Zeitreihe
      const devSoc = (regulator.cfg.devices || []).map((_d, i: number) => regulator.statsDevSocRange(fromSec, toSec, bucketSec, i));
      return sendJson(res, 200, { ok: true, bucketSec, buckets: sr?.buckets ?? [], devSoc });
    }

    // Bericht-Export (gewaehlter Zeitraum): CSV oder PDF
    if (pathname === "/api/report/export") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      const fmt = (url.searchParams.get("format") ?? "csv").toLowerCase();
      if (fmt !== "csv" && fmt !== "pdf") return sendJson(res, 400, { ok: false, error: "format=csv|pdf" });
      const days = Number(url.searchParams.get("days") ?? "") || 30;
      const fromP = url.searchParams.get("from") ?? "";
      const toP = url.searchParams.get("to") ?? "";
      const mf = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromP);
      const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toP);
      let r;
      let labelFrom: string;
      let labelTo: string;
      let fromSec: number;
      let toSec: number;
      if (mf && mt) {
        fromSec = Math.floor(new Date(Number(mf[1]), Number(mf[2]) - 1, Number(mf[3]), 0, 0, 0).getTime() / 1000);
        toSec = Math.floor(new Date(Number(mt[1]), Number(mt[2]) - 1, Number(mt[3]), 23, 59, 59).getTime() / 1000);
        r = regulator.report(1, fromSec, toSec);
        labelFrom = fromP;
        labelTo = toP;
      } else {
        const n = Math.max(1, Math.min(366, Math.round(days)));
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (n - 1));
        fromSec = Math.floor(start.getTime() / 1000);
        toSec = Math.floor(Date.now() / 1000);
        r = regulator.report(days);
        labelFrom = r?.days?.[0]?.date ?? "";
        labelTo = r?.days?.[r.days.length - 1]?.date ?? "";
      }
      // All-Inkl: SOC je Gerät pro Tag + Gerätedetails in den Export geben
      const devSocByDay = regulator.statsDailyDevSoc(fromSec, toSec);
      const devices = r?.devices ?? [];
      const data = { days: r?.days ?? [], totals: r?.totals ?? null, devices, devSocByDay };
      const fname = `zen-one-bericht_${labelFrom || "start"}_${labelTo || "ende"}.${fmt}`;
      if (fmt === "csv") {
        const csv = reportCsv(data);
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${fname}"`,
          "Cache-Control": "no-store",
          "Content-Length": Buffer.byteLength(csv, "utf8"),
        });
        res.end(csv);
        return;
      }
      const pdf = reportPdf(data, { from: labelFrom || "?", to: labelTo || "?" });
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fname}"`,
        "Cache-Control": "no-store",
        "Content-Length": pdf.length,
      });
      res.end(pdf);
      return;
    }

    if (pathname === "/api/schedule/timeline") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      const dayParam = url.searchParams.get("day");
      const day = dayParam ? new Date(dayParam + "T12:00:00") : new Date();
      const segments = timelineSegments(regulator.cfg.schedule, day, regulator.cfg.location);
      const st = sunTimes(day, regulator.cfg.location ?? null);
      return sendJson(res, 200, {
        ok: true,
        segments,
        location: regulator.cfg.location ?? null,
        sun: st ? { sunrise: st.sunrise, sunset: st.sunset } : null,
      });
    }

    if (pathname === "/api/events") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const send = () => {
        res.write(`data: ${JSON.stringify(regulator.getSnapshot())}\n\n`);
      };
      send();
      const unsub = regulator.onUpdate(send);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        unsub();
        clearInterval(ping);
      });
      return;
    }

    // ---- Konfiguration -----------------------------------------------------
    if (pathname === "/api/config") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method === "GET") {
        return sendJson(res, 200, { ok: true, config: maskConfig(regulator.cfg), platform: { android: accountMeterEnabled() }, cloudDefaults: regulator.getCloudDefaults() });
      }
      if (req.method === "PUT" || req.method === "POST") {
        const body = await readJsonBody(req);
        const raw = body && typeof body === "object" && !Array.isArray(body) && "config" in body ? body.config : body;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return sendJson(res, 400, { ok: false, error: "config-Objekt erwartet" });
        }
        const next = normalizeConfig(raw);
        restoreSecrets(next, regulator.cfg);
        saveConfig(next);
        regulator.updateConfig(prepare(next));
        return sendJson(res, 200, { ok: true, config: maskConfig(regulator.cfg), platform: { android: accountMeterEnabled() }, cloudDefaults: regulator.getCloudDefaults() });
      }
      return sendJson(res, 405, { ok: false, error: "method not allowed" });
    }

    // ---- Sollwert / Setpoint live setzen (Netz-Schieberegler im Dashboard) ----
    if (pathname === "/api/regulation/setpoint") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method !== "POST" && req.method !== "PUT") {
        return sendJson(res, 405, { ok: false, error: "method not allowed" });
      }
      const body = await readJsonBody(req);
      const v = Number(body?.setpoint);
      if (!Number.isFinite(v)) return sendJson(res, 400, { ok: false, error: "setpoint (Zahl) erwartet" });
      const setpoint = Math.max(-1000, Math.min(1000, Math.round(v)));
      regulator.cfg = { ...regulator.cfg, regulation: { ...regulator.cfg.regulation, setpoint } };
      saveConfig(regulator.cfg);
      regulator.updateConfig(prepare(regulator.cfg));
      return sendJson(res, 200, { ok: true, setpoint: regulator.cfg.regulation.setpoint });
    }

    // ---- Aktionen ------------------------------------------------------------
    if (pathname === "/api/actions/dryrun") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      const value = body?.value === true;
      regulator.setDryRun(value);
      saveConfig(regulator.cfg);
      return sendJson(res, 200, { ok: true, dryRun: regulator.cfg.dryRun });
    }

    // Manuelle Steuerung je Gerät (Schalter im Dashboard)
    if (pathname === "/api/device/control") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      const index = Number(body?.index);
      if (!Number.isInteger(index) || index < 0 || index >= regulator.cfg.devices.length) {
        return sendJson(res, 400, { ok: false, error: "Gerät nicht gefunden" });
      }
      const patch: { dischargeAllowed?: boolean; reverse?: boolean; inputLimit?: number; minSoc?: number; participates?: boolean } = {};
      if (typeof body?.dischargeAllowed === "boolean") patch.dischargeAllowed = body.dischargeAllowed;
      if (typeof body?.reverse === "boolean") patch.reverse = body.reverse;
      if (body?.inputLimit !== undefined) patch.inputLimit = Number(body.inputLimit);
      if (body?.minSoc !== undefined) patch.minSoc = Number(body.minSoc);
      if (typeof body?.participates === "boolean") patch.participates = body.participates;
      try {
        const control = await regulator.setDeviceControl(index, patch);
        saveConfig(regulator.cfg);
        return sendJson(res, 200, { ok: true, control });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Manuelles Laden starten/beenden (beide Schalter aus + Ladeleistung)
    if (pathname === "/api/device/manual") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      const index = Number(body?.index);
      if (!Number.isInteger(index) || index < 0 || index >= regulator.cfg.devices.length) {
        return sendJson(res, 400, { ok: false, error: "Gerät nicht gefunden" });
      }
      const action = String(body?.action ?? "");
      try {
        let control;
        if (action === "start") control = await regulator.startManual(index, Number(body?.inputLimit ?? body?.limit));
        else if (action === "stop") control = await regulator.stopManual(index);
        else if (action === "discharge") control = await regulator.startManualDischarge(index, Number(body?.dischargeW ?? body?.limit));
        else if (action === "discharge-stop") control = await regulator.stopManualDischarge(index);
        else return sendJson(res, 400, { ok: false, error: "action start|stop|discharge|discharge-stop erwartet" });
        saveConfig(regulator.cfg);
        return sendJson(res, 200, { ok: true, control });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname === "/api/test/grid") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      try {
        const grid = normalizeConfig({ ...(regulator?.cfg ?? {}), grid: body?.grid ?? regulator?.cfg.grid }).grid;
        if (grid.type === "shelly_cloud" && grid.authKey === "***") {
          const prev = regulator?.cfg.grid;
          grid.authKey = prev && prev.type === "shelly_cloud" ? prev.authKey : "";
        }
        if (grid.type === "zendure_account" && grid.password === "***") {
          const prev = regulator?.cfg.grid;
          grid.password = prev && prev.type === "zendure_account" ? prev.password : "";
        }
        const power = await readGrid(grid, 4000);
        return sendJson(res, 200, { ok: true, power: Math.round(power * 10) / 10 });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname === "/api/test/device") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      const ip = String(body?.ip ?? "").trim();
      if (!ip) return sendJson(res, 400, { ok: false, error: "ip fehlt" });
      try {
        const r = await readDeviceReport(ip, 4000);
        return sendJson(res, 200, { ok: true, device: r });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname === "/api/devices/scan") {
      if (!regulator) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const devices = await scanLanDevices();
      return sendJson(res, 200, { ok: true, devices });
    }

    if (pathname === "/api/cloud/devices") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const body = await readJsonBody(req);
      let token = String(body?.apptoken ?? "").trim();
      if (!token || token === "***") token = String(regulator?.cfg.cloud?.apptoken ?? "").trim();   // sonst den gespeicherten verwenden
      if (!token) return sendJson(res, 400, { ok: false, error: "apptoken fehlt (unter MQTT → Zendure-Cloud eintragen)" });
      try {
        const devices = await cloudDeviceList(token);
        return sendJson(res, 200, { ok: true, devices });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname === "/api/app/restart") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      sendJson(res, 200, { ok: true });
      if (regulator) setTimeout(() => process.exit(0), 300);
      return;
    }

    if (pathname === "/api/app/update") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      try {
        const r = await runUpdate();
        sendJson(res, 200, { ok: true, ...r });
        if (r.changed && (r as { restart?: boolean }).restart !== false) setTimeout(() => process.exit(0), 800);
        return;
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (pathname.startsWith("/api/")) {
      return sendJson(res, 404, { ok: false, error: "not found" });
    }

    // Statische Dateien aus web/ (nur GET/HEAD, kein Path-Traversal)
    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendJson(res, 405, { ok: false, error: "method not allowed" });
    }
    let rel: string;
    try {
      rel = decodeURIComponent(pathname === "/" ? "index.html" : pathname.replace(/^\/+/, ""));
    } catch {
      return sendJson(res, 400, { ok: false, error: "bad path" });
    }
    const full = normalize(join(webRoot, rel));
    if (full !== webRoot && !full.startsWith(webRoot + sep)) {
      return sendJson(res, 404, { ok: false, error: "not found" });
    }
    if (!existsSync(full) || !statSync(full).isFile()) {
      // Eingebettete Assets (Windows-exe ohne Web-Ordner)
      const key = "/" + rel.replace(/\\/g, "/");
      const emb = WEB_EMBED[key];
      if (emb) {
        const buf = Buffer.from(emb.b64, "base64");
        const headers: Record<string, string | number> = {
          "Content-Type": emb.ct,
          "Content-Length": buf.length,
          "Cache-Control": "no-store",
        };
        if (emb.gz) headers["Content-Encoding"] = "gzip";
        res.writeHead(200, headers);
        res.end(req.method === "HEAD" ? undefined : buf);
        return;
      }
      return sendJson(res, 404, { ok: false, error: "not found" });
    }
    return sendFile(req, res, full);
  }
}
