import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isMacApp } from "./standalone.ts";
import type {
  LoadConfig,
  AppConfig,
  BrokerConfig,
  CalibConfig,
  ColdKickConfig,
  ForecastConfig,
  DeviceConfig,
  GridConfig,
  NotifyConfig,
  RegulationConfig,
  ScheduleConfig,
  ScheduleWindow,
  LocationConfig,
  UiConfig,
  WatchdogConfig,
} from "./core/types.ts";

export const DEFAULT_PORT = 8080;

export const DEFAULT_REGULATION: RegulationConfig = {
  intervalMs: 4000,
  setpoint: 0,
  hysteresis: 12,
  dampingFactor: 0.65,
  jumpFactor: 0.9,
  jumpBothWays: false,
  discharge: { concentrateBelow: 600, spreadAbove: 800 },
  charge: { concentrateBelow: 600, spreadAbove: 800 },
  concentrateHoldMinutes: 3,
  rebalance: { socMargin: 6 },
  dischargeStartupPower: 40,
  dischargeStopPower: 30,
  reverseStartupPower: 40,
  reverseStopPower: 30,
  gridReverseMode: "dynamic",
  chargeResetMargin: 10,
  dischargeResetMargin: 3,
  dischargeFixed: 0,
  directionChangeHoldCycles: 4,
  standbySmartModeZero: false,
  idleSkip: { enabled: true, cyclesUnchanged: 3, maxSkipSeconds: 44 },
};

export const DEFAULT_UI: UiConfig = { user: "admin", password: "", auth: true };
export const DEFAULT_BROKER: BrokerConfig = { host: "", port: 1883, user: "", password: "", userId: 38555 };
export const DEFAULT_NOTIFY: NotifyConfig = {
  signal: { phone: "", apikey: "" },
  whatsapp: { phone: "", apikey: "" },
  webhook: { url: "" },
};

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  enabled: false,
  outside: "locked",
  windows: [],
  excluded: [],
  minSoc: { enabled: false, values: [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15] },
};

export const DEFAULT_WATCHDOG: WatchdogConfig = {
  enabled: true,
  offlineCycles: 3,
  intervalSec: 120,
  offlineAlarmMin: 10,
  vollSchwelle: 99,
  entladeReset: 90,
  packMinVolt: 2.9,
  packResetVolt: 3.1,
  tempWarn: 45,
  tempReset: 30,
  tempColdWarn: 1,
  tempColdReset: 6,
  dailySummary: true,
  dailySummaryTime: "08:00",
  eveningReport: true,
  eveningPvZeroMin: 30,
  notify: { offline: true, voll: true, pack: true, temp: true, heizung: true, calib: true, berichte: true },
};

export const DEFAULT_SAFETY: SafetyConfig = {
  enabled: true,
  blockBelow: 2.9,
  releaseAbove: 3.1,
};

export const DEFAULT_CALIB: CalibConfig = { enabled: false, start: "01:00", sun: false, serial: false, devices: [] };
export const DEFAULT_COLDKICK: ColdKickConfig = { enabled: false, inputLimit: 50, maxHours: 4, sunOffset: 60, devices: [] };

export const DEFAULT_FORECAST: ForecastConfig = {
  source: "forecastsolar",
  tilt: 30,
  azimuth: 0,
  kwp: 0,
  solcastKey: "",
  solcastSite: "",
  intervalMin: 60,
};

export const DEFAULT_CONFIG: AppConfig = {
  port: DEFAULT_PORT,
  dryRun: true,
  grid: { type: "shelly3em", ip: "", emId: 0 },
  devices: [],
  regulation: DEFAULT_REGULATION,
  ui: DEFAULT_UI,
  broker: DEFAULT_BROKER,
  notify: DEFAULT_NOTIFY,
  schedule: DEFAULT_SCHEDULE,
  watchdog: DEFAULT_WATCHDOG,
  calib: DEFAULT_CALIB,
  coldKick: DEFAULT_COLDKICK,
  forecast: DEFAULT_FORECAST,
  location: null,
};

/** Datenverzeichnis: ZENDURE_DATA_DIR, bei portablem Windows-exe neben der exe, beim Mac-Programm in "Application Support", sonst ./data. */
export function dataDir(): string {
  if (process.env.ZENDURE_DATA_DIR) return process.env.ZENDURE_DATA_DIR;
  if (isMacApp()) return join(homedir(), "Library", "Application Support", "zen-one");
  if (process.platform === "win32" && process.execPath.toLowerCase().endsWith(".exe")) {
    return join(dirname(process.execPath), "data");
  }
  return join(process.cwd(), "data");
}

export function configPath(): string {
  return join(dataDir(), "config.json");
}

export function ensureDataDir(): string {
  const d = dataDir();
  mkdirSync(d, { recursive: true });
  return d;
}

function num(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function normalizeGrid(raw: unknown): GridConfig {
  const g = (raw ?? {}) as Record<string, unknown>;
  if (g.type === "http_json") {
    return {
      type: "http_json",
      url: String(g.url ?? ""),
      field: String(g.field ?? "total_power"),
      invert: g.invert === true,
    };
  }
  if (g.type === "shelly_cloud") {
    return { type: "shelly_cloud", server: String(g.server ?? "").trim(), authKey: String(g.authKey ?? ""), deviceId: String(g.deviceId ?? "").trim(), emId: num(g.emId, 0), invert: g.invert === true };
  }
  if (g.type === "zendure_account") {
    return { type: "zendure_account", account: String(g.account ?? "").trim(), password: String(g.password ?? ""), invert: g.invert === true };
  }
  return { type: "shelly3em", ip: String(g.ip ?? ""), emId: num(g.emId, 0) };
}

function normalizeDevice(raw: unknown, index: number): DeviceConfig {
  const d = (raw ?? {}) as Record<string, unknown>;
  return {
    id: String(d.id ?? `dev${index}`),
    label: String(d.label ?? d.id ?? `Gerät ${index + 1}`),
    ip: String(d.ip ?? ""),
    minSoc: num(d.minSoc, 10),
    maxSoc: num(d.maxSoc, 100),
    dischargeAllowed: d.dischargeAllowed !== false,
    reverse: d.reverse !== false,
    participates: d.participates !== false,
    ...(typeof d.battery === "boolean" ? { battery: d.battery } : {}),
    maxInputPower: num(d.maxInputPower, 2400),
    maxOutput: num(d.maxOutput, 2400),
    inputLimit: num(d.inputLimit, 0),
    gridOffMode: num(d.gridOffMode, 0),
    capacityKwh: num(d.capacityKwh, 0),
    ...(d.transport === "mqtt" ? { transport: "mqtt" as const } : {}),
    ...(d.transport === "mqtt" && d.via === "cloud" ? { via: "cloud" as const } : {}),
    ...(d.prodkey ? { prodkey: String(d.prodkey) } : {}),
    ...(d.deviceId ? { deviceId: String(d.deviceId) } : {}),
    ...(d.kind ? { kind: String(d.kind) } : {}),
    ...(d.sn ? { sn: String(d.sn) } : {}),
  };
}

function normalizeSchedule(raw: unknown): ScheduleConfig {
  const r = (raw ?? {}) as Record<string, any>;
  const modes = ["zero", "fixed", "charge", "locked"];
  const windows: ScheduleWindow[] = Array.isArray(r.windows)
    ? r.windows
        .filter((w) => w && typeof w === "object")
        .map((w, i) => {
          const win: ScheduleWindow = {
            id: String(w.id ?? `w${i}`),
            label: String(w.label ?? ""),
            days: Array.isArray(w.days) ? w.days.map((d: unknown) => Number(d)).filter((d: number) => d >= 0 && d <= 6) : [],
            from: String(w.from ?? w.start ?? "00:00"),
            to: String(w.to ?? w.end ?? "00:00"),
            mode: modes.includes(w.mode) ? w.mode : "zero",
          };
          if (typeof w.fromOffset === "number") win.fromOffset = w.fromOffset;
          if (typeof w.toOffset === "number") win.toOffset = w.toOffset;
          if (typeof w.power === "number") win.power = w.power;
          if (typeof w.soc === "number") win.soc = w.soc;
          if (typeof w.chargePower === "number") win.chargePower = w.chargePower;
          if (Array.isArray(w.devices)) win.devices = w.devices.map((x: unknown) => String(x));
          return win;
        })
    : [];
  const vals = Array.isArray(r.minSoc?.values) ? r.minSoc.values.map((v: unknown) => Number(v)) : [];
  return {
    enabled: r.enabled === true,
    outside: r.outside === "zero" ? "zero" : "locked",
    windows,
    excluded: Array.isArray(r.excluded) ? r.excluded.map((x: unknown) => String(x)) : [],
    minSoc: {
      enabled: r.minSoc?.enabled === true,
      values: vals.length === 12 && vals.every((v: number) => Number.isFinite(v))
        ? vals
        : [...DEFAULT_SCHEDULE.minSoc.values],
    },
  };
}

function normalizeCalib(raw: unknown): CalibConfig {
  const r = (raw ?? {}) as Record<string, any>;
  const devices = Array.isArray(r.devices)
    ? r.devices
        .filter((d) => d && typeof d === "object" && d.id !== undefined)
        .map((d, i) => ({
          id: String(d.id ?? `dev${i}`),
          on: d.on === true,
          days: Math.max(1, Math.min(60, num(d.days, 14))),
        }))
    : [];
  return {
    enabled: r.enabled === true,
    start: String(r.start ?? "01:00"),
    sun: r.sun === true,
    serial: r.serial === true,
    devices,
  };
}

function normalizeColdKick(raw: unknown): ColdKickConfig {
  const r = (raw ?? {}) as Record<string, any>;
  return {
    enabled: r.enabled === true,
    inputLimit: Math.max(50, Math.min(2400, Math.round(num(r.inputLimit, DEFAULT_COLDKICK.inputLimit)))),
    maxHours: Math.max(1, Math.min(8, Math.round(num(r.maxHours, DEFAULT_COLDKICK.maxHours)))),
    sunOffset: Math.max(0, Math.min(120, Math.round(num(r.sunOffset, DEFAULT_COLDKICK.sunOffset)))),
    devices: Array.isArray(r.devices) ? r.devices.map((x: unknown) => String(x)) : [],
  };
}

function normalizeForecast(raw: unknown): ForecastConfig {
  const r = (raw ?? {}) as Record<string, any>;
  const d = DEFAULT_FORECAST;
  const src = r.source === "none" || r.source === "solcast" || r.source === "forecastsolar" ? r.source : d.source;
  return {
    source: src,
    tilt: num(r.tilt, d.tilt),
    azimuth: num(r.azimuth, d.azimuth),
    kwp: num(r.kwp, d.kwp),
    solcastKey: String(r.solcastKey ?? ""),
    solcastSite: String(r.solcastSite ?? ""),
    intervalMin: Math.max(15, num(r.intervalMin, d.intervalMin)),
  };
}

function normalizeLocation(raw: unknown): LocationConfig | null {
  const r = (raw ?? null) as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const lat = num(r.lat, NaN);
  const lon = num(r.lon, NaN);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const tz = typeof r.tz === "string" && r.tz.trim() ? r.tz.trim() : undefined;
  return tz ? { lat, lon, tz } : { lat, lon };
}

function normalizeWatchdog(raw: unknown): WatchdogConfig {
  const r = (raw ?? {}) as Record<string, any>;
  const d = DEFAULT_WATCHDOG;
  const vollSchwelle = Math.max(50, Math.min(100, num(r.vollSchwelle, d.vollSchwelle)));
  let entladeReset = num(r.entladeReset, d.entladeReset);
  if (entladeReset >= vollSchwelle) entladeReset = vollSchwelle - 5;
  const tempWarn = num(r.tempWarn, d.tempWarn);
  let tempReset = num(r.tempReset, d.tempReset);
  if (tempReset >= tempWarn) tempReset = tempWarn - 5;
  return {
    enabled: r.enabled !== false,
    offlineCycles: num(r.offlineCycles, d.offlineCycles),
    intervalSec: Math.max(60, num(r.intervalSec, d.intervalSec)),
    offlineAlarmMin: Math.max(1, num(r.offlineAlarmMin, d.offlineAlarmMin)),
    vollSchwelle,
    entladeReset,
    packMinVolt: num(r.packMinVolt, d.packMinVolt),
    packResetVolt: num(r.packResetVolt, d.packResetVolt),
    tempWarn,
    tempReset,
    tempColdWarn: num(r.tempColdWarn, d.tempColdWarn),
    tempColdReset: Math.max(num(r.tempColdReset, d.tempColdReset), num(r.tempColdWarn, d.tempColdWarn) + 1),
    dailySummary: r.dailySummary !== false,
    dailySummaryTime: String(r.dailySummaryTime ?? d.dailySummaryTime),
    eveningReport: r.eveningReport !== false,
    eveningPvZeroMin: Math.max(5, num(r.eveningPvZeroMin, d.eveningPvZeroMin)),
    notify: {
      offline: (r as any).notify?.offline !== false,
      voll: (r as any).notify?.voll !== false,
      pack: (r as any).notify?.pack !== false,
      temp: (r as any).notify?.temp !== false,
      heizung: (r as any).notify?.heizung !== false,
      calib: (r as any).notify?.calib !== false,
      berichte: (r as any).notify?.berichte !== false,
    },
  };
}

function normalizeRegulation(raw: unknown): RegulationConfig {
  const r = (raw ?? {}) as Record<string, any>;
  const d = DEFAULT_REGULATION;
  if (!r || typeof r !== "object") return structuredClone(d);
  return {
    intervalMs: num(r.intervalMs, d.intervalMs),
    setpoint: num(r.setpoint, d.setpoint),
    hysteresis: num(r.hysteresis, d.hysteresis),
    dampingFactor: num(r.dampingFactor, d.dampingFactor),
    jumpFactor: num(r.jumpFactor, d.jumpFactor),
    jumpBothWays: r.jumpBothWays === true,
    discharge: {
      concentrateBelow: num(r.discharge?.concentrateBelow, d.discharge.concentrateBelow),
      spreadAbove: num(r.discharge?.spreadAbove, d.discharge.spreadAbove),
    },
    charge: {
      concentrateBelow: num(r.charge?.concentrateBelow, d.charge.concentrateBelow),
      spreadAbove: num(r.charge?.spreadAbove, d.charge.spreadAbove),
    },
    concentrateHoldMinutes: num(r.concentrateHoldMinutes, d.concentrateHoldMinutes),
    rebalance: { socMargin: num(r.rebalance?.socMargin, d.rebalance.socMargin) },
    dischargeStartupPower: num(r.dischargeStartupPower, d.dischargeStartupPower),
    dischargeStopPower: num(r.dischargeStopPower, d.dischargeStopPower),
    reverseStartupPower: num(r.reverseStartupPower, d.reverseStartupPower),
    reverseStopPower: num(r.reverseStopPower, d.reverseStopPower),
    gridReverseMode:
      r.gridReverseMode === "always1" || r.gridReverseMode === "always2" ? r.gridReverseMode : "dynamic",
    chargeResetMargin: num(r.chargeResetMargin, d.chargeResetMargin),
    dischargeResetMargin: num(r.dischargeResetMargin, d.dischargeResetMargin),
    dischargeFixed: num(r.dischargeFixed, d.dischargeFixed),
    directionChangeHoldCycles: num(r.directionChangeHoldCycles, d.directionChangeHoldCycles),
    standbySmartModeZero: r.standbySmartModeZero === true,
    idleSkip: {
      enabled: r.idleSkip?.enabled !== false,
      cyclesUnchanged: num(r.idleSkip?.cyclesUnchanged, d.idleSkip.cyclesUnchanged),
      maxSkipSeconds: num(r.idleSkip?.maxSkipSeconds, d.idleSkip.maxSkipSeconds),
    },
  };
}

function normalizeSafety(raw: unknown): SafetyConfig {
  const s = (raw ?? {}) as Record<string, any>;
  const d = DEFAULT_SAFETY;
  const blockBelow = num(s.blockBelow, d.blockBelow);
  const releaseAbove = num(s.releaseAbove, d.releaseAbove);
  // Freigabe muss über der Sperre liegen
  return {
    enabled: s.enabled !== false,
    blockBelow,
    releaseAbove: Math.max(blockBelow + 0.05, releaseAbove),
  };
}

/** Roh-JSON → vollständige AppConfig (fehlende Felder = Defaults; tolerant gegenüber Altformaten). */
export function normalizeConfig(raw: unknown): AppConfig {
  const r = (raw ?? {}) as Record<string, any>;
  const reg = normalizeRegulation(r.regulation ?? (typeof r.interval_s === "number" ? { intervalMs: r.interval_s * 1000 } : undefined));
  const uiRaw = (r.ui ?? {}) as Record<string, unknown>;
  const brRaw = (r.broker ?? {}) as Record<string, unknown>;
  const noRaw = (r.notify ?? {}) as Record<string, any>;
  return {
    port: num(r.port, DEFAULT_PORT),
    dryRun: r.dryRun !== false,
    grid: normalizeGrid(r.grid),
    devices: Array.isArray(r.devices) ? r.devices.map(normalizeDevice) : [],
    regulation: reg,
    ui: {
      user: String(uiRaw.user ?? DEFAULT_UI.user),
      password: String(uiRaw.password ?? ""),
      auth: uiRaw.auth !== false,
    },
    broker: {
      host: String(brRaw.host ?? ""),
      port: num(brRaw.port, DEFAULT_BROKER.port),
      user: String(brRaw.user ?? ""),
      password: String(brRaw.password ?? ""),
      userId: num(brRaw.userId, 38555),
      ...(brRaw.tls === true ? { tls: true } : {}),
    },
    cloud: (() => {
      const cr = (r.cloud ?? {}) as Record<string, unknown>;
      const s2 = String(cr.server2 ?? "").trim();
      const u2 = String(cr.server2User ?? "").trim(), p2 = String(cr.server2Password ?? ""), c2 = String(cr.server2ClientId ?? "").trim();
      return {
        enabled: cr.enabled === true, apptoken: String(cr.apptoken ?? ""),
        ...(String(cr.apptoken2 ?? "").trim() ? { apptoken2: String(cr.apptoken2).trim() } : {}),
        ...(s2 ? { server2: s2 } : {}), ...((s2 || String(cr.apptoken2 ?? "").trim()) && u2 ? { server2User: u2 } : {}), ...((s2 || String(cr.apptoken2 ?? "").trim()) && p2 ? { server2Password: p2 } : {}), ...((s2 || String(cr.apptoken2 ?? "").trim()) && c2 ? { server2ClientId: c2 } : {}),
      };
    })(),
    notify: {
      signal: { phone: String(noRaw.signal?.phone ?? ""), apikey: String(noRaw.signal?.apikey ?? "") },
      whatsapp: { phone: String(noRaw.whatsapp?.phone ?? ""), apikey: String(noRaw.whatsapp?.apikey ?? "") },
      webhook: { url: String(noRaw.webhook?.url ?? "") },
    },
    schedule: normalizeSchedule(r.schedule),
    loads: normalizeLoads(r.loads),
    watchdog: normalizeWatchdog(r.watchdog),
    calib: normalizeCalib(r.calib),
    coldKick: normalizeColdKick(r.coldKick),
    forecast: normalizeForecast(r.forecast),
    location: normalizeLocation(r.location),
    safety: normalizeSafety(r.safety),
  };
}

const LOAD_ICONS = ["car", "bike", "washer", "dryer", "dish", "fridge", "freezer", "oven", "cooker", "boiler", "heat", "pump", "ac", "pc", "light", "plug", "bolt"];

/** Kanalliste aus Zahl, Liste oder Text („0,1,2“, „alle“); [-1] = alle. */
export function parseChannels(v: unknown, fallback = 0): number[] {
  let items: unknown[] = [];
  if (Array.isArray(v)) items = v;
  else if (typeof v === "string") items = v.split(/[,;\s]+/).filter(Boolean);
  else if (typeof v === "number") items = [v];
  const out: number[] = [];
  for (const x of items) {
    if (typeof x === "string" && /^(alle|all|\*)$/i.test(x.trim())) return [-1];
    const n = Math.round(Number(x));
    if (n === -1) return [-1];
    if (Number.isFinite(n) && n >= 0 && n <= 3 && !out.includes(n)) out.push(n);
  }
  return out.length ? out : [fallback];
}

export function normalizeLoads(raw: unknown): LoadConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: LoadConfig[] = [];
  const used = new Set<string>();
  for (const it of raw as Array<Record<string, any>>) {
    if (!it || typeof it !== "object") continue;
    const ip = String(it.ip ?? "").trim();
    if (!ip) continue;
    let id = String(it.id ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
    if (!id || used.has(id)) { do { id = "l" + Math.random().toString(36).slice(2, 8); } while (used.has(id)); }
    used.add(id);
    const chs = parseChannels(it.channels ?? it.channel, 0);
    const kind: "load" | "solar" | "battery" = it.kind === "solar" ? "solar" : it.kind === "battery" ? "battery" : "load";
    const icon = kind === "solar" ? "solar" : kind === "battery" ? "battery" : LOAD_ICONS.includes(String(it.icon)) ? String(it.icon) : "plug";
    out.push({
      id,
      label: String(it.label ?? "").trim().slice(0, 40) || (kind === "solar" ? "Solar" : kind === "battery" ? "Akku" : "Verbraucher"),
      type: "shelly",
      ip,
      channel: chs[0] >= 0 ? chs[0] : 0,
      ...(chs.length > 1 || chs[0] === -1 ? { channels: chs } : {}),
      icon,
      includeInHouse: kind === "load" ? it.includeInHouse !== false : true,
      minW: Math.max(1, Math.min(2000, Math.round(Number(it.minW) || 50))),
      mode: kind !== "load" ? "days" : it.mode === "days" ? "days" : it.mode === "sessions" ? "sessions" : icon === "car" ? "sessions" : "days",
      kind,
      invert: kind === "battery" && it.invert === true,
    });
  }
  return out;
}

export function loadConfig(): AppConfig {
  const p = configPath();
  if (!existsSync(p)) return normalizeConfig(DEFAULT_CONFIG);
  return normalizeConfig(JSON.parse(readFileSync(p, "utf8")));
}

/** Schreibt atomar (tmp + rename), damit ein Absturz keine halbe Config hinterlässt. */
export function saveConfig(cfg: AppConfig): void {
  ensureDataDir();
  const p = configPath();
  const tmp = p + ".tmp";
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  renameSync(tmp, p);
}
