import type {
  AppConfig,
  DerivedParams,
  DeviceConfig,
  DeviceState,
  GridConfig,
  PreparedConfig,
  RegulatorState,
  ScheduleMode,
  ScheduleWindow,
} from "./core/types.ts";
import { emptyRegulatorState } from "./core/types.ts";

/** Wieviele aufeinanderfolgende fehlgeschlagene Polls ein Gerät überstehen darf, bevor es als unavailable gilt (kurze Aussetzer glätten). */
const PollFailGraceCycles = 3;
import { minSocForMonth, parseHm, resolveMode, sunTimes } from "./core/schedule.ts";
import {
  applyOutputs,
  calculateTargets,
  dischargeResetMarginFor,
  gridReverseUpdateTarget,
  markWriteSuccess,
  prepare,
} from "./core/regulation.ts";
import { fetchForecast, type ForecastData } from "./io/forecast.ts";
import { fetchWeather, type WeatherData } from "./io/weather.ts";
import { readGrid as ioReadGrid } from "./io/grid.ts";
import { LoadMonitor, type LoadState } from "./loads.ts";
import { readDeviceReport, writeDeviceProperties, type DeviceReport } from "./io/device_http.ts";
import { Notifier } from "./notify.ts";
import type { DaySummary, HourProfile, Stats } from "./store/stats.ts";
import type { StateStore } from "./store/state.ts";
import { APP_NAME, VERSION } from "./version.ts";

export interface RegulatorIo {
  readGrid(cfg: GridConfig): Promise<number>;
  readDevice(ip: string): Promise<DeviceReport>;
  writeDevice(ip: string, sn: string, props: Record<string, number>): Promise<void>;
  /** MQTT-Geräte (transport === "mqtt"): Report aus dem MQTT-Zustand, Write über den Broker */
  readMqtt?: (dc: DeviceConfig) => Promise<DeviceReport> | DeviceReport;
  writeMqtt?: (dc: DeviceConfig, props: Record<string, number>) => Promise<void> | void;
}

export const defaultIo: RegulatorIo = {
  readGrid: (cfg) => ioReadGrid(cfg),
  readDevice: (ip) => readDeviceReport(ip),
  writeDevice: (ip, sn, props) => writeDeviceProperties(ip, sn, props),
};

interface LogLine {
  seq: number;
  line: string;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

const COLD_TEMP_C = 10;
const COLD_PER_DAY = 2;
const COLD_PAUSE_MIN = 30;
const COLD_CLEAR_MIN = 2;
const COLD_SUNRISE_FALLBACK_MIN = 8 * 60;
const COLD_SUNSET_FALLBACK_MIN = 18 * 60;
/** Nuance: Freigabe „Akku voll" in einer Plansperre zurücknehmen, wenn der Akku > 30 W entlädt */
const FULL_RELOCK_W = 30;
/** Nuance: Abweichungen erst nach 3 gleichen Prüfungen glauben */
const CONFIRM_N = 3;

/** Kühlste Pack-Temperatur eines Geräts (°C) oder null. */
function coldPackTemp(ds: DeviceState): number | null {
  let t: number | null = null;
  for (const p of ds.packs) {
    if (p.temp !== null && p.temp !== undefined && (t === null || p.temp < t)) t = p.temp;
  }
  return t;
}

/** Öffentlicher Snapshot für API/Dashboard. */
export interface Snapshot {
  ok: true;
  name: string;
  version: string;
  stage: string;
  uptime_s: number;
  dryRun: boolean;
  intervalMs: number;
  setpoint: number;
  cycleId: number;
  lastCycleAt: number;
  grid: { type: string; power: number; online: boolean };
  totals: {
    pv: number;
    discharge: number;
    charge: number;
    socAvg: number | null;
    available: number;
    count: number;
  };
  today: {
    pv_kwh: number;
    charge_kwh: number;
    discharge_kwh: number;
    home_kwh: number;
    grid_import_kwh: number;
    grid_export_kwh: number;
  } | null;
  forecast: ForecastData | null;
  forecastError: string | null;
  weather: WeatherData | null;
  /** Zendure-Cloud (MQTT): null = nicht konfiguriert */
  cloud: { enabled: boolean; devices: number; connected: boolean; error: string; notInCloud?: string[]; conflict?: boolean } | null;
  sun: { sunrise: number; sunset: number; lat?: number; lon?: number } | null;
  schedule: { enabled: boolean; windowId: string | null; mode: ScheduleMode };
  regulation: {
    smoothedOutput: number | null;
    smoothedCharge: number | null;
    dischargeMode: string;
    chargeMode: string;
    allMaxedLogged: boolean;
    idleSkipRemaining: number;
  };
  loads: LoadState[];
  devices: Array<{
    id: string;
    label: string;
    ip: string;
    available: boolean;
    soc: number;
    socLimit: number | null;
    socStatus: number | null;
    serial: string | null;
    zenPower: number;
    target: number;
    acMode: number | null;
    outputLimit: number | null;
    smartMode: number | null;
    gridReverse: number | null;
    solarPower: number | null;
    /** Leistung am AC-Anschluss aus der Energiebilanz (+ ins Haus, − vom Netz) */
    acPower: number | null;
    outputHomePower: number | null;
    gridInputPower: number | null;
    outputPackPower: number | null;
    packInputPower: number | null;
    socSet: number | null;
    packNum: number | null;
    lastFull: string | null;
    minSoc: number;
    maxSoc: number;
    maxOutput: number;
    maxInputPower: number;
    dischargeAllowed: boolean;
    reverse: boolean;
    participates: boolean;
    /** Anbindung: HTTP lokal (zenSDK), MQTT über den lokalen Broker oder MQTT über die Zendure-Cloud */
    connection: "http" | "mqtt" | "cloud";
    inputLimit: number;
    manualActive: boolean;
    manualDischargeW: number;
    /** Grund, warum ein manuelles Laden/Entladen zuletzt automatisch beendet wurde (10 min sichtbar) */
    manualNote?: string | null;
    capacityKwh: number;
    gridOffModeConfig: number;
    gridOffMode: number | null;
    gridOffPower: number | null;
    coldKick: boolean;
    cellProtected: boolean;
    packs: Array<{ sn: string; soc: number | null; minVolt: number | null; maxVolt: number | null; temp: number | null }>;
  }>;
}

export interface RegulatorExtras {
  stats?: Stats;
  state?: StateStore;
  notifier?: Notifier;
  /** Konfigurationsänderungen aus der Regelung heraus sichern (z. B. Monats-MinSoc am 1.) */
  saveConfig?: (cfg: AppConfig) => void;
  /** Status der Zendure-Cloud-Verbindung (aus dem MQTT-Hub) */
  cloudStatus?: () => { enabled: boolean; devices: number; connected: boolean; error: string; notInCloud?: string[]; conflict?: boolean };
  /** Zugangsdaten (ohne Passwort), die der erste Cloud-Server aus der Zendure-API bekommt: Vorbelegung fuer Server 2 im Konfigurator */
  cloudDefaults?: () => { user: string; clientId: string } | null;
}

/** PV eines Geräts: eigene MPPT-Leistung + Off-Grid-Einspeisung (negativer gridOffPower → positiv gezählt). */
function devicePv(d: DeviceState): number {
  const own = d.solarPower ?? 0;
  const off = d.gridOffPower ?? 0;
  return own + Math.max(0, -off);
}

/** Akku-Entladen eines Geräts: packInputPower (zenSDK: „Battery discharge power“), Fallback outputHomePower. */
function deviceDischarge(d: DeviceState): number {
  return d.packInputPower ?? d.outputHomePower ?? 0;
}

/**
 * Leistung am AC-Anschluss aus der Energiebilanz (+ = ins Haus, − = vom Netz):
 * PV + aus dem Akku − in den Akku − Offgrid. So wie in der Referenz seit v8.0.3:
 * outputHomePower kann in der Firmware hängen bleiben (Issue #186) und zählt
 * deshalb nicht mehr mit; Fallback ohne Akkuwerte: outputHomePower − gridInputPower.
 */
function deviceAcPower(d: DeviceState): number | null {
  if (d.packInputPower !== null && d.outputPackPower !== null) {
    return Math.round((d.solarPower ?? 0) + d.packInputPower - d.outputPackPower - (d.gridOffPower ?? 0));
  }
  if (d.outputHomePower !== null) return Math.round(d.outputHomePower - (d.gridInputPower ?? 0));
  return null;
}

function dateStr(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class Regulator {
  cfg: AppConfig;
  params: DerivedParams;
  st: RegulatorState;

  private io: RegulatorIo;
  private stats?: Stats;
  private loadMon: LoadMonitor;
  private stateStore?: StateStore;
  private saveConfig?: (cfg: AppConfig) => void;
  private notifier: Notifier;
  private offlineSince: number[];
  private offlineSent: boolean[];
  private packLow = new Set<string>();
  private tempHigh = new Set<string>();
  private tempLow = new Set<string>();
  private vollSent = new Set<string>();
  private heatSent = new Set<string>();
  private lastWatchAt = 0;
  private lastWindowId: string | null = null;
  private schedKey: string | null = null;
  private schedMode: ScheduleMode = "zero";
  private charging = new Map<number, number>();
  private calibRun = new Map<number, { since: number; tries: number; limit: number }>();
  private calibTried = new Map<number, string>();
  /** Kälte-Weckruf: laufende Weckrufe (Geräte-Index → Zustand) */
  private coldRun = new Map<number, { since: number; limit: number; clearSince: number | null }>();
  private coldDaysLocal = new Map<string, { d: string; n: number; end: number; block: boolean }>();
  /** Manuelles Laden: zuletzt ans Gerät geschriebene Ladeleistung (W) je Gerät */
  private manualApplied = new Map<number, number>();
  /** Manuelles Entladen: feste Entladeleistung (W) je Gerät (0/nicht gesetzt = aus) */
  private manualDischarge = new Map<number, number>();
  /** Auto-Stopp-Grund je Geraet, damit das Popup nicht kommentarlos zurueckspringt */
  private manualNote = new Map<number, { text: string; at: number }>();
  /** Manuelles Entladen: zuletzt ans Gerät geschriebene Leistung (W) je Gerät */
  private manualDischargeApplied = new Map<number, number>();
  /** Schalter-Stand vor Beginn des manuellen Entladens (für Wiederherstellung) */
  private manualDischargePrev = new Map<number, { dischargeAllowed: boolean; reverse: boolean }>();
  /** Schalter-Stand vor Beginn des manuellen Ladens (für Wiederherstellung) */
  private manualPrev = new Map<number, { dischargeAllowed: boolean; reverse: boolean }>();
  /** Von Hand geänderte Schalter: gelten bis zum nächsten Planwechsel */
  private handDevices = new Map<number, { dischargeAllowed?: boolean; reverse?: boolean; inputLimit?: number }>();
  /** Ladefenster: von Hand beendete Geräte im laufenden Fenster nicht neu starten */
  private chargeBlocked = new Set<number>();
  /** Plansperre: Geräte, die wegen vollem Akku kurz freigegeben sind */
  private fullRelease = new Map<number, { cnt: number }>();
  private lastSetpointForSample: number | null = null;
  private lastMaintainAt = 0;
  /** Beginn der aktuellen PV-0-Phase (ms) für den Abendbericht */
  private pvZeroSince = 0;
  /** Zuletzt ans Gerät gemeldete SOC-Grenzen (Schlüssel: "min:max") je Geräte-Index */
  private socSync = new Map<number, string>();
  private forecast: ForecastData | null = null;
  private forecastAt = 0;
  private forecastErr: string | null = null;
  private weather: WeatherData | null = null;
  private cloudDefaultsFn?: () => { user: string; clientId: string } | null;
  private cloudStatusFn?: () => { enabled: boolean; devices: number; connected: boolean; error: string; notInCloud?: string[] };
  private weatherAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** aktuell laufendes Timer-Intervall (ms) */
  timerMs = 0;
  private busy = false;
  private startedAt = Date.now();
  private logs: LogLine[] = [];
  private logSeq = 0;
  private listeners = new Set<() => void>();
  private readonly logLimit = 1000;

  constructor(prepared: PreparedConfig, io: RegulatorIo = defaultIo, extras: RegulatorExtras = {}) {
    this.cfg = prepared.config;
    this.params = prepared.params;
    this.io = io;
    this.st = emptyRegulatorState(this.cfg.devices.length);
    this.stats = extras.stats;
    this.loadMon = new LoadMonitor(() => this.cfg.loads ?? [], this.stats, (m) => this.log(m));
    this.stateStore = extras.state;
    this.cloudStatusFn = extras.cloudStatus;
    this.cloudDefaultsFn = extras.cloudDefaults;
    this.saveConfig = extras.saveConfig;
    const notifyCfg = this.cfg.notify ?? {
      signal: { phone: "", apikey: "" },
      whatsapp: { phone: "", apikey: "" },
      webhook: { url: "" },
    };
    this.notifier = extras.notifier ?? new Notifier(notifyCfg, this.log);
    this.offlineSince = this.cfg.devices.map(() => 0);
    this.offlineSent = this.cfg.devices.map(() => false);
    // zuletzt gespeicherte Prognose übernehmen (überlebt Neustart; kein neuer API-Call nötig)
    const pf = this.stateStore?.data.forecast;
    if (pf && pf.data && typeof pf.data === "object") {
      this.forecast = pf.data as ForecastData;
      this.forecastAt = typeof pf.at === "number" ? pf.at : 0;
    }
  }

  // ---- Lifecycle ---------------------------------------------------------

  /** Neue Config übernehmen (z. B. aus dem Konfigurator) — nur Änderungen anwenden, Laufzeit-Zustand bleibt. */
  updateConfig(prepared: PreparedConfig): void {
    const oldCfg = this.cfg;
    const nextCfg = prepared.config;
    const sameDevices = oldCfg.devices.map((d) => d.id).join("|") === nextCfg.devices.map((d) => d.id).join("|");
    this.cfg = nextCfg;
    this.params = prepared.params;
    this.notifier.setConfig(this.cfg.notify);
    if (!sameDevices) {
      // Geräte-Set hat sich geändert → Zustand neu aufsetzen
      this.st = emptyRegulatorState(this.cfg.devices.length);
      this.offlineSince = this.cfg.devices.map(() => 0);
      this.offlineSent = this.cfg.devices.map(() => false);
      this.packLow.clear();
      this.tempHigh.clear();
      this.tempLow.clear();
      this.vollSent.clear();
      this.heatSent.clear();
      this.socSync.clear();
      this.lastWindowId = null;
      this.schedKey = null;
      this.charging.clear();
      this.calibRun.clear();
      this.calibTried.clear();
      this.coldRun.clear();
      this.manualApplied.clear();
      this.manualPrev.clear();
      this.handDevices.clear();
      this.chargeBlocked.clear();
      this.fullRelease.clear();
    } else {
      // Schwellen (minSoc / Stop-Marge) können sich geändert haben → Sperren neu bewerten,
      // ohne den übrigen Laufzeit-Zustand (Sticky-Gerät, manuelles Laden usw.) zu verlieren.
      for (let i = 0; i < nextCfg.devices.length; i++) {
        const dc = nextCfg.devices[i];
        const ds = this.st.devices[i];
        if (!ds || !ds.available) continue;
        if (ds.socLimit === 2 || (ds.soc !== null && ds.soc <= dc.minSoc)) ds.dischargeLocked = true;
        else if (ds.soc !== null && ds.soc >= dc.minSoc + dischargeResetMarginFor(dc, this.cfg)) ds.dischargeLocked = false;
      }
    }
    // Caches nur verwerfen, wenn sich die zugehörige Konfiguration wirklich geändert hat
    if (
      JSON.stringify(oldCfg.forecast) !== JSON.stringify(nextCfg.forecast) ||
      JSON.stringify(oldCfg.location) !== JSON.stringify(nextCfg.location)
    ) {
      this.forecastAt = 0;
      this.weatherAt = 0;
    }
    // Intervall aus der neuen Config sofort übernehmen (sonst liefe der alte Timer weiter)
    if (this.timer && this.timerMs !== this.cfg.regulation.intervalMs) {
      clearInterval(this.timer);
      this.timerMs = this.cfg.regulation.intervalMs;
      this.timer = setInterval(() => void this.cycle(), this.timerMs);
    }
    this.log("Konfiguration aktualisiert");
    this.emit();
  }

  /** dryRun umschalten (wird vom Aufrufer persistiert). */
  setDryRun(value: boolean): void {
    this.cfg.dryRun = value;
    this.log(`dryRun ${value ? "AN (schreibt nichts)" : "AUS (scharf)"}`);
    this.emit();
  }

  // ---- Manuelle Steuerung (Schalter + manuelles Laden wie im Vorbild-Dashboard) ----

  /** Manuelles Laden aktiv? (beide Schalter aus, Ladeleistung > 0) */
  isManualCharge(dc: DeviceConfig): boolean {
    return dc.dischargeAllowed === false && dc.reverse === false && (Number(dc.inputLimit) || 0) > 0;
  }

  deviceControlInfo(index: number): { dischargeAllowed: boolean; reverse: boolean; inputLimit: number; manualActive: boolean; manualDischargeW: number; participates: boolean } {
    const dc = this.cfg.devices[index];
    return {
      dischargeAllowed: dc.dischargeAllowed !== false,
      reverse: dc.reverse !== false,
      inputLimit: Number(dc.inputLimit) || 0,
      manualActive: this.isManualCharge(dc),
      manualDischargeW: Number(this.manualDischarge.get(index)) || 0,
      participates: dc.participates !== false,
    };
  }

  /** Schalter bzw. Ladegrenze eines Geräts ändern. */
  async setDeviceControl(
    index: number,
    patch: { dischargeAllowed?: boolean; reverse?: boolean; inputLimit?: number; minSoc?: number; participates?: boolean },
  ): Promise<{ dischargeAllowed: boolean; reverse: boolean; inputLimit: number; manualActive: boolean; participates: boolean }> {
    const dc = this.cfg.devices[index];
    if (!dc) throw new Error("Gerät nicht gefunden");
    // Schalter beenden keinen Kälte-Weckruf und keine Kalibrierung (Schutz hat Vorrang); nur wer das Gerät aus der Steuerung nimmt, beendet sie.
    if (patch.participates === false) {
      if (this.coldRun.has(index)) await this.stopCold(index, "aus der Steuerung genommen", true);
      if (this.calibRun.has(index)) await this.stopCalibDevice(index, "aus der Steuerung genommen");
    }
    if (typeof patch.inputLimit === "number" && patch.inputLimit > 0) {
      const prM = this.protectionReason(index, false);
      if (prM) throw new Error(`Laden nicht möglich: ${prM} – die Schutzmaßnahme hat Vorrang`);
    }
    if (this.charging.has(index)) {
      // Von Hand ins laufende Ladefenster eingegriffen → Plan beendet das Laden, startet nicht neu
      this.charging.delete(index);
      this.chargeBlocked.add(index);
    }
    const wasManual = this.isManualCharge(dc);
    const prev = { dischargeAllowed: dc.dischargeAllowed !== false, reverse: dc.reverse !== false };
    if (typeof patch.dischargeAllowed === "boolean") dc.dischargeAllowed = patch.dischargeAllowed;
    if (typeof patch.reverse === "boolean") dc.reverse = patch.reverse;
    if (typeof patch.participates === "boolean" && patch.participates !== (dc.participates !== false)) {
      dc.participates = patch.participates;
      if (!patch.participates) {
        // Aus der Steuerung genommen: manuelles Laden beenden, Gerät wird nicht
        // mehr geregelt (weder Laden noch Entladen), bleibt aber anzeigbar.
        this.charging.delete(index);
        this.chargeBlocked.add(index);
        this.log(`${dc.label}: aus der Steuerung genommen (nur noch Anzeige)`);
      } else {
        this.log(`${dc.label}: wieder in der Steuerung`);
      }
    }
    if (patch.inputLimit !== undefined) {
      const n = Math.round(Number(patch.inputLimit));
      if (!Number.isFinite(n) || n < 0) throw new Error("inputLimit ungültig");
      dc.inputLimit = Math.min(Math.round(dc.maxInputPower || 2400), n);
    }
    if (patch.minSoc !== undefined) {
      const n = Math.round(Number(patch.minSoc));
      if (!Number.isFinite(n)) throw new Error("minSoc ungültig");
      const maxAllowed = Math.min(80, Math.round((dc.maxSoc ?? 100) - 5));
      const next = Math.max(5, Math.min(maxAllowed, n));
      if (next !== dc.minSoc) {
        const oldMin = dc.minSoc;
        // „Nur Anzeige": die Regelung nutzt minSoc nicht - hier wird der Wert direkt ans Gerät geschrieben (Gerät-minSoc in 0,1 %).
        if (dc.participates === false) {
          const dsM = this.st.devices[index];
          if (this.cfg.dryRun) {
            this.log(`${dc.label}: [DRYRUN] würde minSoc ${next} % ans Gerät schreiben`);
          } else {
            if (!dsM || !dsM.available || (!dsM.serial && dc.transport !== "mqtt")) throw new Error("minSoc nicht gesetzt: Gerät ist gerade nicht erreichbar");
            try {
              await this.writeDeviceProps(dc, dsM, { minSoc: next * 10 });
            } catch (e) {
              throw new Error(`minSoc konnte nicht ans Gerät geschrieben werden (${msg(e)})`);
            }
            this.log(`${dc.label}: minSoc ${next} % ans Gerät geschrieben (nur Anzeige – manuell)`);
          }
        }
        dc.minSoc = next;
        void oldMin;
        this.log(`${dc.label}: minSoc auf ${dc.minSoc} % gesetzt`);
        // Sperrzeustand sofort neu bewerten (gleiche Regel wie bei Config-Änderung)
        const ds = this.st.devices[index];
        if (ds && ds.available) {
          if (ds.socLimit === 2 || (ds.soc !== null && ds.soc <= dc.minSoc)) ds.dischargeLocked = true;
          else if (ds.soc !== null && ds.soc >= dc.minSoc + dischargeResetMarginFor(dc, this.cfg)) ds.dischargeLocked = false;
        }
      }
    }
    const nowManual = this.isManualCharge(dc);
    const limit = Math.round(Number(dc.inputLimit) || 0);
    if (nowManual) {
      if (!wasManual) this.manualPrev.set(index, prev);
      if (!wasManual || this.manualApplied.get(index) !== limit) await this.startManualWrite(index);
    } else {
      if (wasManual) {
        dc.inputLimit = 0;
        await this.stopManualWrite(index);
        this.log(`${dc.label}: manuelles Laden beendet`);
      }
      this.manualPrev.delete(index);
      this.manualApplied.delete(index);
    }
    const h = this.handDevices.get(index) ?? {};
    if (typeof patch.dischargeAllowed === "boolean") h.dischargeAllowed = dc.dischargeAllowed !== false;
    if (typeof patch.reverse === "boolean") h.reverse = dc.reverse !== false;
    if (patch.inputLimit !== undefined) h.inputLimit = Number(dc.inputLimit) || 0;
    if (Object.keys(h).length) this.handDevices.set(index, h);
    this.emit();
    return this.deviceControlInfo(index);
  }

  // ---- Rangfolge: Schutzmassnahmen (Kaelte-Weckruf, Kalibrierung, Zellspannungs-Schutz) gehen vor manuellem Laden/Entladen ----

  /** Zellspannung aktuell unter der Sperrschwelle (unabhaengig vom Watchdog-Takt, direkt aus den Pack-Werten). */
  private cellLow(dc: DeviceConfig, ds: DeviceState): boolean {
    const sf = this.cfg.safety ?? { enabled: true, blockBelow: 2.9, releaseAbove: 3.1 };
    if (dc.participates === false || sf.enabled === false) return false;
    return (ds.packs ?? []).some((pk) => pk.minVolt !== null && pk.minVolt < sf.blockBelow);
  }

  /** Zellspannungs-Schutz greift nur, wenn er eingeschaltet ist (Gerätesicherheit) und das Gerät an der Steuerung teilnimmt. */
  private cellGuard(dc: DeviceConfig, ds: DeviceState): boolean {
    const sf = this.cfg.safety ?? { enabled: true, blockBelow: 2.9, releaseAbove: 3.1 };
    if (dc.participates === false || sf.enabled === false) return false;
    return !!ds.cellProtected || this.cellLow(dc, ds);
  }

  /** Grund, warum fuer dieses Geraet gerade KEIN manuelles Laden/Entladen erlaubt ist (null = erlaubt). */
  private protectionReason(index: number, forDischarge: boolean): string | null {
    const dc = this.cfg.devices[index];
    const ds = this.st.devices[index];
    if (this.coldRun.has(index)) return "Kälte-Weckruf läuft";
    if (this.calibRun.has(index)) return "Kalibrierung läuft";
    if (forDischarge && ds && dc && this.cellGuard(dc, ds)) return "Zellspannungs-Schutz ist aktiv";
    return null;
  }

  /** Manuelles Laden/Entladen zugunsten einer Schutzmassnahme beenden (mit Hinweis im Popup). */
  private async yieldManual(index: number, why: string): Promise<boolean> {
    const dc = this.cfg.devices[index];
    if (!dc) return false;
    let did = false;
    if (this.manualDischarge.has(index)) {
      await this.stopManualDischarge(index);
      this.manualNote.set(index, { text: `Manuelles Entladen beendet: ${why} hat Vorrang`, at: Date.now() });
      this.log(`${dc.label}: manuelles Entladen beendet (${why} hat Vorrang)`);
      did = true;
    }
    if (this.isManualCharge(dc)) {
      await this.stopManual(index, why);
      this.manualNote.set(index, { text: `Manuelles Laden beendet: ${why} hat Vorrang`, at: Date.now() });
      did = true;
    }
    return did;
  }

  /** Manuelles Laden starten: beide Schalter aus + Ladeleistung (W). */
  async startManual(
    index: number,
    limit: number,
  ): Promise<{ dischargeAllowed: boolean; reverse: boolean; inputLimit: number; manualActive: boolean }> {
    const dc = this.cfg.devices[index];
    if (!dc) throw new Error("Gerät nicht gefunden");
    const w = Math.round(Number(limit));
    if (!Number.isFinite(w) || w < 50) throw new Error("Ladeleistung muss mindestens 50 W sein");
    if (w > Math.round(dc.maxInputPower || 2400)) throw new Error(`Ladeleistung höchstens ${Math.round(dc.maxInputPower || 2400)} W`);
    const prC = this.protectionReason(index, false);
    if (prC) throw new Error(`Laden nicht möglich: ${prC} – die Schutzmaßnahme hat Vorrang`);
    const dsC = this.st.devices[index];
    if (dsC && dsC.available && (dsC.socLimit === 1 || (dsC.soc !== null && dsC.soc >= 100))) {
      throw new Error(`Laden nicht möglich: Akku ist voll (${dsC.soc ?? 100} %)`);
    }
    this.manualNote.delete(index);
    // Gegenseitige Exklusion: manuelles Laden und Entladen dürfen nicht gleichzeitig aktiv sein.
    if (this.manualDischarge.has(index)) await this.stopManualDischarge(index);
    return this.setDeviceControl(index, { dischargeAllowed: false, reverse: false, inputLimit: w });
  }

  /** Manuelles Laden beenden: Ladeleistung 0, vorherige Schalter wiederherstellen. */
  async stopManual(
    index: number,
    auto: boolean | string = false,
  ): Promise<{ dischargeAllowed: boolean; reverse: boolean; inputLimit: number; manualActive: boolean }> {
    const dc = this.cfg.devices[index];
    if (!dc) throw new Error("Gerät nicht gefunden");
    if (!auto && this.charging.has(index)) {
      this.charging.delete(index);
      this.chargeBlocked.add(index);
    }
    const prev = this.manualPrev.get(index);
    dc.inputLimit = 0;
    dc.dischargeAllowed = prev ? prev.dischargeAllowed : true;
    dc.reverse = prev ? prev.reverse : true;
    this.manualPrev.delete(index);
    this.manualApplied.delete(index);
    await this.stopManualWrite(index);
    this.log(`${dc.label}: manuelles Laden beendet${auto === true ? " (Akku voll)" : typeof auto === "string" ? ` (${auto})` : ""}`);
    if (!auto) {
      this.handDevices.set(index, {
        dischargeAllowed: dc.dischargeAllowed !== false,
        reverse: dc.reverse !== false,
        inputLimit: Number(dc.inputLimit) || 0,
      });
    }
    this.emit();
    return this.deviceControlInfo(index);
  }

  /** Manuelles Entladen starten: feste Entladeleistung (W), Regelung pausiert für dieses Gerät. */
  async startManualDischarge(
    index: number,
    watts: number,
  ): Promise<{ dischargeAllowed: boolean; reverse: boolean; inputLimit: number; manualActive: boolean; manualDischargeW: number; participates: boolean }> {
    const dc = this.cfg.devices[index];
    if (!dc) throw new Error("Gerät nicht gefunden");
    const w = Math.round(Number(watts));
    if (!Number.isFinite(w) || w < 50) throw new Error("Entladeleistung muss mindestens 50 W sein");
    if (w > Math.round(dc.maxOutput || 2400)) throw new Error(`Entladeleistung höchstens ${Math.round(dc.maxOutput || 2400)} W`);
    // Schon an der Entladegrenze? Dann ablehnen statt es zu starten und im naechsten Zyklus kommentarlos wieder zu beenden.
    const prD = this.protectionReason(index, true);
    if (prD) throw new Error(`Entladen nicht möglich: ${prD} – die Schutzmaßnahme hat Vorrang`);
    const dsD = this.st.devices[index];
    if (dsD && dsD.available) {
      if (dsD.socLimit === 2 || (dsD.soc !== null && dsD.soc <= dc.minSoc)) {
        throw new Error(`Entladen nicht möglich: Ladestand ${dsD.soc ?? 0} % ist nicht über minSoc ${dc.minSoc} % – minSoc senken oder erst laden`);
      }
    }
    this.manualNote.delete(index);
    // Ein laufendes Ladefenster wird von Hand beendet (Kälte-Weckruf/Kalibrierung dagegen nie: Schutz hat Vorrang)
    if (this.charging.has(index)) {
      this.charging.delete(index);
      this.chargeBlocked.add(index);
    }
    // Gegenseitige Exklusion: manuelles Entladen und Laden dürfen nicht gleichzeitig aktiv sein.
    if (this.isManualCharge(dc) || dc.inputLimit > 0) await this.stopManual(index);
    // Wie beim manuellen Laden: Schalter sperren, damit Entladen/Netzladen im Popup
    // als gesperrt erscheinen und die Regelung das Gerät nicht übersteuert.
    this.manualDischarge.set(index, w);
    if (!this.manualDischargePrev.has(index)) {
      this.manualDischargePrev.set(index, {
        dischargeAllowed: dc.dischargeAllowed !== false,
        reverse: dc.reverse !== false,
      });
      dc.dischargeAllowed = false;
      dc.reverse = false;
    }
    this.log(`${dc.label}: manuelles Entladen aktiv (${w} W) – Regelung pausiert, Laden/Entladen gesperrt`);
    await this.startManualDischargeWrite(index);
    this.emit();
    return this.deviceControlInfo(index);
  }

  /** Manuelles Entladen beenden. */
  async stopManualDischarge(
    index: number,
  ): Promise<{ dischargeAllowed: boolean; reverse: boolean; inputLimit: number; manualActive: boolean; manualDischargeW: number; participates: boolean }> {
    const dc = this.cfg.devices[index];
    if (this.manualDischarge.has(index)) {
      this.log(`${dc?.label ?? index}: manuelles Entladen beendet`);
    }
    // Vorherigen Schalter-Stand wiederherstellen (wie beim manuellen Laden)
    const prev = this.manualDischargePrev.get(index);
    if (prev) {
      dc.dischargeAllowed = prev.dischargeAllowed;
      dc.reverse = prev.reverse;
      this.manualDischargePrev.delete(index);
    }
    this.manualDischarge.delete(index);
    this.manualDischargeApplied.delete(index);
    await this.stopManualWrite(index);
    this.emit();
    return this.deviceControlInfo(index);
  }

  private async startManualDischargeWrite(index: number): Promise<void> {
    const dc = this.cfg.devices[index];
    const ds = this.st.devices[index];
    const w = Math.round(Number(this.manualDischarge.get(index)) || 0);
    if (w <= 0 || this.calibRun.has(index)) return;
    if (this.cfg.dryRun) {
      this.manualDischargeApplied.set(index, w);
      ds.acMode = 2;
      ds.outputLimit = w;
      ds.smartMode = 1;
      ds.realDirection = 2;
      this.log(`  ${dc.label}: [DRYRUN] wuerde manuelles Entladen starten (${w} W) - Regelung pausiert`);
      return;
    }
    if (!ds.available || (!ds.serial && dc.transport !== "mqtt")) {
      this.log(`  ${dc.label}: manuelles Entladen vorgemerkt (${w} W) - Gerät noch nicht erreichbar`);
      return;
    }
    try {
      await this.writeDeviceProps(dc, ds, { acMode: 2, outputLimit: w, inputLimit: 0, smartMode: 1 });
      this.manualDischargeApplied.set(index, w);
      ds.acMode = 2;
      ds.outputLimit = w;
      ds.smartMode = 1;
      ds.realDirection = 2;
      this.log(`${dc.label}: manuelles Entladen aktiv (${w} W) - Regelung pausiert`);
    } catch (e) {
      this.log(`${dc.label}: manuelles Entladen starten fehlgeschlagen (${msg(e)})`);
    }
  }

  private async startManualWrite(index: number): Promise<void> {
    const dc = this.cfg.devices[index];
    const ds = this.st.devices[index];
    const limit = Math.round(Number(dc.inputLimit) || 0);
    if (limit <= 0 || this.calibRun.has(index)) return;
    if (this.cfg.dryRun) {
      this.manualApplied.set(index, limit);
      ds.acMode = 1;
      ds.outputLimit = -limit;
      ds.smartMode = 1;
      ds.realDirection = 1;
      this.log(`  ${dc.label}: [DRYRUN] wuerde manuelles Laden starten (${limit} W) - Regelung pausiert`);
      return;
    }
    if (!ds.available || (!ds.serial && dc.transport !== "mqtt")) {
      this.manualApplied.delete(index);
      this.log(`  ${dc.label}: manuelles Laden vorgemerkt (${limit} W) - Gerät noch nicht erreichbar`);
      return;
    }
    try {
      await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: limit, smartMode: 1 });
      this.manualApplied.set(index, limit);
      ds.acMode = 1;
      ds.outputLimit = -limit;
      ds.smartMode = 1;
      ds.realDirection = 1;
      this.log(`${dc.label}: manuelles Laden aktiv (${limit} W) - Regelung pausiert`);
    } catch (e) {
      this.manualApplied.delete(index);
      this.log(`${dc.label}: manuelles Laden starten fehlgeschlagen (${msg(e)})`);
    }
  }

  private async stopManualWrite(index: number): Promise<void> {
    const dc = this.cfg.devices[index];
    const ds = this.st.devices[index];
    if (this.cfg.dryRun) {
      ds.acMode = 1;
      ds.outputLimit = 0;
      ds.smartMode = 1;
      this.log(`  ${dc.label}: [DRYRUN] wuerde manuelles Laden beenden`);
      return;
    }
    if (!ds.available || (!ds.serial && dc.transport !== "mqtt")) return;
    try {
      await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
      ds.acMode = 1;
      ds.outputLimit = 0;
      ds.smartMode = 1;
    } catch (e) {
      this.log(`${dc.label}: manuelles Laden beenden fehlgeschlagen (${msg(e)})`);
    }
  }

  /** Jeder Zyklus: vorgemerkte Handladungen nachziehen, bei vollem Akku automatisch beenden. */
  private async tickManual(): Promise<void> {
    const { cfg, st } = this;
    for (let i = 0; i < cfg.devices.length; i++) {
      const dc = cfg.devices[i];
      // ---- Schutzmassnahmen haben Vorrang vor allem Manuellen ----
      const protBy = this.coldRun.has(i) ? "Kälte-Weckruf" : this.calibRun.has(i) ? "Kalibrierung" : null;
      if (protBy && (this.manualDischarge.has(i) || this.isManualCharge(dc))) {
        await this.yieldManual(i, protBy);
        continue;
      }
      // ---- Manuelles Entladen: nachziehen + Auto-Stopp bei minSoc/leer/Cellschutz ----
      const mw = Number(this.manualDischarge.get(i)) || 0;
      if (mw > 0 && !this.calibRun.has(i) && !this.coldRun.has(i)) {
        const ds = st.devices[i];
        if (ds.available && (ds.socLimit === 2 || this.cellGuard(dc, ds) || (ds.soc !== null && ds.soc <= dc.minSoc))) {
          await this.stopManualDischarge(i);
          const why = this.cellGuard(dc, ds) ? "Zellspannungs-Schutz aktiv" : ds.socLimit === 2 ? "Entladesperre des Geräts (Akku leer)" : `minSoc ${dc.minSoc} % erreicht`;
          this.manualNote.set(i, { text: `Manuelles Entladen automatisch beendet: ${why}`, at: Date.now() });
          this.log(`${dc.label}: manuelles Entladen beendet (minSoc/leer erreicht)`);
          continue;
        }
        if (ds.available && this.manualDischargeApplied.get(i) !== mw) {
          await this.startManualDischargeWrite(i);
        }
        continue;
      }
      // ---- Manuelles Laden ----
      if (!this.isManualCharge(dc)) continue;
      if (this.calibRun.has(i)) continue;
      if (this.coldRun.has(i)) continue;
      const ds = st.devices[i];
      if (ds.available && (ds.socLimit === 1 || ds.soc >= 100)) {
        await this.stopManual(i, true);
        this.manualNote.set(i, { text: "Manuelles Laden automatisch beendet: Akku voll", at: Date.now() });
        continue;
      }
      const limit = Math.round(Number(dc.inputLimit) || 0);
      if (this.manualApplied.get(i) === limit) continue;
      if (!ds.available) continue;
      await this.startManualWrite(i);
    }
  }

  start(): void {
    if (this.timer) return;
    void this.cycle();
    this.timerMs = this.cfg.regulation.intervalMs;
    this.timer = setInterval(() => void this.cycle(), this.timerMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.timerMs = 0;
  }

  onUpdate(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* Listener-Fehler nicht in die Regelung tragen */
      }
    }
  }

  // ---- Log ---------------------------------------------------------------

  private log = (line: string): void => {
    this.logSeq += 1;
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const ts = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    const lineTs = `[${ts}] ${line}`;
    this.logs.push({ seq: this.logSeq, line: lineTs });
    if (this.logs.length > this.logLimit) this.logs.shift();
    console.log(lineTs);
  };

  getLogs(since: number): { lines: string[]; next: number } {
    const lines = this.logs.filter((l) => l.seq > since).map((l) => l.line);
    return { lines, next: this.logSeq };
  }

  // ---- Zyklus ------------------------------------------------------------

  async cycle(): Promise<void> {
    if (this.busy) {
      this.log(`Takt uebersprungen - Zyklus ${this.st.cycleId} laeuft noch`);
      this.stats?.addEvent(Math.floor(Date.now() / 1000), "takt_uebersprungen");
      return;
    }
    this.busy = true;
    const cycleId = ++this.st.cycleId;
    const cycleStarted = Date.now();
    try {
      await this.runCycle(cycleId, cycleStarted);
    } catch (err) {
      this.log(`Zyklus-Fehler: ${msg(err)}`);
    } finally {
      this.st.lastCycleAt = Date.now();
      this.busy = false;
      this.emit();
    }
  }

  private buildPollOrder(): number[] {
    const active: number[] = [];
    const rest: number[] = [];
    for (let i = 0; i < this.cfg.devices.length; i++) {
      const ds = this.st.devices[i];
      if ((ds.outputLimit !== null && ds.outputLimit !== 0) || ds.zenPower !== 0) active.push(i);
      else rest.push(i);
    }
    return [...active, ...rest];
  }

  private async runCycle(cycleId: number, cycleStarted: number = Date.now()): Promise<void> {
    const { cfg, st } = this;

    // Solange ein Dashboard am SSE-Stream haengt, nicht in den Sparmodus (sonst zeigt das Dash veraltete Werte).
    const watching = this.listeners.size > 0;
    const skipDevices = cfg.regulation.idleSkip.enabled && st.idleSkipRemaining > 0 && !watching;
    if (skipDevices) {
      st.idleSkipRemaining -= 1;
      st.idleSkipActiveThisCycle = true;
      this.log(`DEBUG Sparmodus: Geraete-Poll ausgesetzt (${st.idleSkipRemaining} Zyklen verbleibend, Netzmessung aktuell)`);
    } else {
      st.idleSkipActiveThisCycle = false;
      const order = this.buildPollOrder();
      // available wird NICHT mehr hart auf false gesetzt: pollDevice entscheidet einzeln,
      // ob ein Gerät nach PollFailGraceCycles Fehlversuchen als unavailable gilt (kurze Aussetzer abfedern).
      for (const idx of order) {
        if (cycleId !== st.cycleId) return;
        await this.pollDevice(idx, cycleId);
      }
    }

    const now = new Date();
    this.watchDevices(now);
    this.maybeEveningReport(now);
    await this.maybeRefreshForecast(now);
    await this.maybeRefreshWeather(now);

    // Netzmessung
    try {
      const power = await this.io.readGrid(cfg.grid);
      if (cycleId !== st.cycleId) return;
      st.gridPower = power;
      st.gridOnline = true;
    } catch (e) {
      st.gridOnline = false;
      this.log(`Netzmessung Fehler: ${msg(e)}`);
      return;
    }

    await this.syncSocLimits();

    // Auto-Kalibrierung (vor dem Zeitplan: laufende Kalibrierung hat Vorrang)
    await this.calibTick(now);

    // Kälte-Weckruf (vor dem Zeitplan: Gerät wird für Pläne ausgeklammert)
    await this.coldTick(now);

    // Monats-MinSoc: nur am 1. des Monats einmal in die Geräte-Konfiguration schreiben
    this.applyMonthlyMinSoc(now);

    // Zeitplan (Modi zero/fixed/charge/locked, Außen-Modus, Ausschluss)
    const effCfg = await this.applySchedule(now);

    // Manuelles Laden/Entladen: Start nachziehen (falls Gerät vorher offline war),
    // Auto-Stopp Laden bei 100 %, Entladen bei minSoc/leer; Sync in den State
    await this.tickManual();
    for (let i = 0; i < st.devices.length; i++) {
      st.manualDischargeW[i] = Number(this.manualDischarge.get(i)) || 0;
    }

    // gridReverse-Lock (dynamic): alle am Ladelimit → 2, sonst wieder 1
    const grTarget = gridReverseUpdateTarget(effCfg, st, this.log);
    if (grTarget !== null) await this.applyGridReverse(grTarget);

    this.lastSetpointForSample = effCfg.regulation.setpoint;
    const calcCfg = watching && effCfg.regulation.idleSkip.enabled
      ? { ...effCfg, regulation: { ...effCfg.regulation, idleSkip: { ...effCfg.regulation.idleSkip, enabled: false } } }
      : effCfg;
    const targets = calculateTargets(calcCfg, this.params, st, this.log);
    if (targets) {
      st.targets = targets.slice();
      const writes = applyOutputs(effCfg, this.params, st, targets, this.log);
      for (const w of writes) {
        if (cycleId !== st.cycleId) break;
        const ds = st.devices[w.index];
        const dc = cfg.devices[w.index];
        if (dc.transport !== "mqtt" && !ds.serial) {
          this.log(`${dc.label}: keine Seriennummer - Write uebersprungen`);
          continue;
        }
        try {
          await this.writeDeviceProps(dc, ds, {
            acMode: w.plan.acMode,
            outputLimit: w.plan.outputLimit,
            inputLimit: w.plan.inputLimit,
            smartMode: w.plan.smartMode,
          });
          markWriteSuccess(st, w.index, w.plan);
          const what = w.signed > 0 ? "Export" : w.signed < 0 ? "Laden vom Netz" : "Idle";
          this.log(`${dc.label}: Leistung gesetzt: ${w.signed} W (${what}, smartMode ${w.plan.smartMode})`);
          this.stats?.addWrite(Math.floor(Date.now() / 1000), dc.id);
        } catch (e) {
          this.log(`${dc.label}: Schreibvorgang fehlgeschlagen (${msg(e)})`);
        }
      }
    }

    this.loadMon.poll();
    this.sampleStats(st.idleSkipActiveThisCycle ? null : Date.now() - cycleStarted);
    if (this.stats && now.getTime() - this.lastMaintainAt > 3600 * 1000) {
      this.lastMaintainAt = now.getTime();
      try {
        const m = this.stats.maintain(now, undefined, this.regelLimitW());
        if (m.archived || m.deleted) this.log(`Statistik aufgeraeumt: ${m.archived} Tag(e) archiviert, ${m.deleted} Rohwerte geloescht`);
        const gone = this.stats.pruneLoads((this.cfg.loads ?? []).map((l) => l.id), Math.floor(now.getTime() / 1000));
        if (gone.length) this.log(`Verbraucher-Daten geloescht (30 Tage nicht mehr in der Konfiguration): ${gone.join(", ")}`);
      } catch (e) {
        this.log(`Statistik-Wartung Fehler: ${msg(e)}`);
      }
    }
    this.maybeDailySummary(now);
  }

  // ---- Zeitplan -------------------------------------------------------------

  /**
   * Monatliche minSoc-Vorgabe: wird nur am 1. des Monats einmal je Monat in die
   * Geräte-Konfiguration geschrieben (und damit ans Gerät synchronisiert).
   * Danach gelten wieder die Geräte-Einstellungen – manuelle Änderungen bleiben.
   */
  private applyMonthlyMinSoc(now: Date): void {
    if (now.getDate() !== 1) return;
    const monthly = minSocForMonth(this.cfg.schedule, now.getMonth());
    if (monthly === null) return;
    const p2 = (n: number) => String(n).padStart(2, "0");
    const key = `${now.getFullYear()}-${p2(now.getMonth() + 1)}`;
    if (this.stateStore?.data.minSocApplied === key) return;
    const devs = this.cfg.devices.map((d) => {
      const minSoc = Math.max(5, Math.min(d.maxSoc - 5, monthly));
      return minSoc !== d.minSoc ? { ...d, minSoc } : d;
    });
    const changed = devs.some((d, i) => d !== this.cfg.devices[i]);
    if (changed) {
      this.updateConfig(prepare({ ...this.cfg, devices: devs }));
      this.saveConfig?.(this.cfg);
      this.log(`Monats-MinSoc ${monthly} % (${key}) an Geräte geschrieben`);
    } else {
      this.log(`Monats-MinSoc ${monthly} % (${key}) gilt bereits`);
    }
    if (this.stateStore) {
      this.stateStore.data.minSocApplied = key;
      this.stateStore.save();
    }
  }

  private async applySchedule(now: Date): Promise<AppConfig> {
    const cfg = this.cfg;
    const st = this.st;
    const s = cfg.schedule;
    const r = resolveMode(s, now, cfg.location);
    const key = r.active
      ? `${r.window ? r.window.id : "outside"}:${r.mode}:${r.window?.power ?? ""}:${r.window?.soc ?? ""}:${r.window?.chargePower ?? ""}`
      : "off";
    const changed = key !== this.schedKey;
    const excluded = new Set(s?.excluded ?? []);
    const outsideMode: ScheduleMode = s?.outside === "zero" ? "zero" : "locked";

    /** Gilt das aktive Fenster für dieses Gerät? */
    const windowApplies = (id: string): boolean => {
      if (!r.active) return false;
      if (!r.window) return true; // Außenmodus gilt für alle
      const list = r.window.devices;
      return list === undefined ? true : list.includes(id);
    };

    if (changed) {
      this.schedKey = key;
      this.schedMode = r.mode;
      this.lastWindowId = r.window ? r.window.id : null;
      // Planwechsel: Hand-Overrides und Fenster-Sonderzustände zurücksetzen (Nuance)
      this.handDevices.clear();
      this.chargeBlocked.clear();
      this.fullRelease.clear();
      if (r.active) {
        const label = r.window ? r.window.label || r.window.id : `außerhalb (${r.mode})`;
        this.log(
          `Zeitplan: ${label} → Modus ${r.mode}` +
            (r.window?.power ? ` ${r.window.power} W` : "") +
            (typeof r.window?.soc === "number" ? `, Ziel ${r.window.soc} %` : ""),
        );
      } else {
        this.log("Zeitplan aus");
      }
      // Ladefenster verlassen → laufende manuelle Ladungen beenden
      if (this.charging.size && !(r.active && r.mode === "charge")) {
        await this.stopCharging();
      }
    }

    // Ladefenster aktiv → fehlende Geräte (z. B. erst später erreichbar) nachträglich starten.
    // startCharging überspringt bereits ladende Geräte.
    if (r.active && r.mode === "charge" && r.window) {
      await this.startCharging(r.window, excluded);
    }

    // Während des Ladefensters: Geräte am Ziel-SOC beenden
    if (r.active && r.mode === "charge" && r.window && this.charging.size) {
      const targetSoc = typeof r.window.soc === "number" ? r.window.soc : null;
      for (const idx of [...this.charging.keys()]) {
        const ds = st.devices[idx];
        if (targetSoc !== null && ds.available && ds.soc >= targetSoc) {
          await this.stopChargingDevice(idx);
        }
      }
    }

    let fixedPower: number | null = null;
    const devices = cfg.devices.map((dc, i) => {
      const d = { ...dc };
      if (excluded.has(dc.id)) return d;

      // Laufende Kalibrierung: Gerät lädt manuell mit maxInputPower, alle Pläne halten sich raus.
      if (this.calibRun.has(i)) {
        const c = this.calibRun.get(i)!;
        d.dischargeAllowed = false;
        d.reverse = false;
        d.inputLimit = c.limit;
        return d;
      }

      // Laufender Kälte-Weckruf: Gerät lädt mit fester Leistung, alle Pläne halten sich raus.
      if (this.coldRun.has(i)) {
        const c = this.coldRun.get(i)!;
        d.dischargeAllowed = false;
        d.reverse = false;
        d.inputLimit = c.limit;
        return d;
      }

      // Fenster gilt nur für ausgewählte Geräte; andere Geräte folgen dem Außenmodus.
      let mode: ScheduleMode = "zero";
      if (r.active) mode = windowApplies(dc.id) ? r.mode : outsideMode;

      if (mode === "locked") {
        // Voller Akku in der Plansperre: kurz freigeben, damit Solar durchkommt;
        // wieder sperren, wenn der Akku selbst > 30 W entlädt (3 Prüfungen bestätigt).
        const ds = st.devices[i];
        const rel = this.fullRelease.get(i);
        const full = ds.available && (ds.socLimit === 1 || ds.soc >= 100);
        // Surfer 9.2.2: erst freigeben, wenn ALLE Geräte des Reglers voll sind (offline/ohne Wert = nicht voll).
        // Ist nur ein Gerät voll, bleibt es gesperrt: seine Solarleistung wird durchgeleitet, die anderen laden damit.
        const allFull = st.devices.every((x) => x.available && (x.socLimit === 1 || x.soc >= 100));
        if (rel) {
          if (!full && (ds.packInputPower ?? 0) > FULL_RELOCK_W) {
            rel.cnt += 1;
            if (rel.cnt >= CONFIRM_N) {
              this.fullRelease.delete(i);
              d.dischargeAllowed = false;
            }
          } else {
            rel.cnt = 0;
          }
        } else if (full && allFull) {
          this.fullRelease.set(i, { cnt: 0 });
          this.log(`${dc.label}: alle Akkus voll in Plansperre -> Entladen kurz freigegeben`);
        } else {
          d.dischargeAllowed = false;
        }
      } else if (mode === "charge") {
        d.dischargeAllowed = false;
        if (this.charging.has(i)) {
          d.reverse = false;
          d.inputLimit = this.charging.get(i) ?? d.maxInputPower;
        }
      } else if (mode === "fixed" && r.window && typeof r.window.power === "number") {
        fixedPower = r.window.power;
      }

      // Hand-Override: was seit dem letzten Planwechsel von Hand geändert wurde,
      // gewinnt bis zum nächsten Planwechsel gegen den Plan (Nuance).
      const h = this.handDevices.get(i);
      if (h) {
        if (h.dischargeAllowed !== undefined) d.dischargeAllowed = h.dischargeAllowed;
        if (h.reverse !== undefined) d.reverse = h.reverse;
        if (h.inputLimit !== undefined) d.inputLimit = h.inputLimit;
      }
      return d;
    });

    const regulation = { ...cfg.regulation };
    if (fixedPower !== null) regulation.dischargeFixed = fixedPower;

    return { ...cfg, devices, regulation };
  }

  private async startCharging(w: ScheduleWindow, excluded: Set<string>): Promise<void> {
    const { cfg, st } = this;
    for (let i = 0; i < cfg.devices.length; i++) {
      const dc = cfg.devices[i];
      const ds = st.devices[i];
      if (excluded.has(dc.id)) continue;
      if (dc.participates === false) continue;   // „Nur Anzeige": nichts automatisch ans Gerät schreiben
      if (this.charging.has(i)) continue; // lädt bereits
      if (this.chargeBlocked.has(i)) continue; // von Hand beendet -> im Fenster nicht neu starten
      if (this.calibRun.has(i)) continue;
      if (this.coldRun.has(i)) continue;
      if (this.isManualCharge(dc) || this.manualDischarge.has(i)) continue;   // manuelles Laden/Entladen hat Vorrang
      if (w.devices !== undefined && !w.devices.includes(dc.id)) continue;
      if (!ds.available) continue;
      if (ds.socLimit === 1) continue; // voll
      if (typeof w.soc === "number" && ds.soc >= w.soc) continue;
      const limit = Math.min(typeof w.chargePower === "number" ? w.chargePower : dc.maxInputPower, dc.maxInputPower);
      if (limit < 50) continue;
      if (cfg.dryRun) {
        this.charging.set(i, limit);
        this.log(`  ${dc.label}: [DRYRUN] wuerde Laden starten: inputLimit ${limit} W${typeof w.soc === "number" ? ` bis ${w.soc} %` : ""}`);
        continue;
      }
      try {
        await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: limit, smartMode: 1 });
        this.charging.set(i, limit);
        ds.acMode = 1;
        ds.outputLimit = -limit;
        ds.smartMode = 1;
        ds.realDirection = 1;
        this.log(`  ${dc.label}: Laden gestartet (inputLimit ${limit} W${typeof w.soc === "number" ? `, Ziel ${w.soc} %` : ""})`);
      } catch (e) {
        this.log(`  ${dc.label}: Laden starten fehlgeschlagen (${msg(e)})`);
      }
    }
  }

  private async stopChargingDevice(idx: number): Promise<void> {
    const dc = this.cfg.devices[idx];
    const ds = this.st.devices[idx];
    if (!this.charging.has(idx)) return;
    this.charging.delete(idx);
    if (this.cfg.dryRun) {
      this.log(`  ${dc.label}: [DRYRUN] wuerde Laden beenden`);
      return;
    }
    try {
      await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
      ds.acMode = 1;
      ds.outputLimit = 0;
      ds.smartMode = 1;
      this.log(`  ${dc.label}: Laden beendet`);
    } catch (e) {
      this.log(`  ${dc.label}: Laden beenden fehlgeschlagen (${msg(e)})`);
    }
  }

  private async stopCharging(): Promise<void> {
    for (const idx of [...this.charging.keys()]) await this.stopChargingDevice(idx);
  }

  // ---- Kälte-Weckruf ---------------------------------------------------------

  private isCold(ds: DeviceState): boolean {
    if (ds.isError !== 1) return false;
    const t = coldPackTemp(ds);
    return t !== null && t < COLD_TEMP_C;
  }

  private coldDay(id: string, today: string): { d: string; n: number; end: number; block: boolean } {
    let map = this.stateStore ? (this.stateStore.data.cold ??= {}) : this.coldDaysLocal;
    let day = map[id];
    if (!day || day.d !== today) {
      day = { d: today, n: 0, end: day?.end ?? 0, block: false };
      map[id] = day;
    }
    return day;
  }

  private saveCold(): void {
    if (this.stateStore) this.stateStore.save();
  }

  /** Startfenster: zwischen Sonnenaufgang+Versatz und Sonnenuntergang (ohne Standort 08:00–18:00). */
  private coldWindow(now: Date): { from: number; to: number } {
    const sun = sunTimes(now, this.cfg.location ?? null);
    const from = sun ? sun.sunrise : COLD_SUNRISE_FALLBACK_MIN;
    const to = sun ? sun.sunset : COLD_SUNSET_FALLBACK_MIN;
    return { from: from + (this.cfg.coldKick?.sunOffset ?? 0), to };
  }

  /**
   * Kälte-Weckruf: Im Kälteschutz (is_error 1 + kühlstes Pack < 10 °C) kurz mit
   * fester Ladeleistung aus dem Netz laden, damit Heizung und PV wieder anlaufen.
   * Unabhängig vom Zeitplan, höchstens 2×/Tag, 30 min Pause.
   */
  private async coldTick(now: Date): Promise<void> {
    const ck = this.cfg.coldKick;
    const { cfg, st } = this;
    const nowSec = Math.floor(now.getTime() / 1000);
    const today = dateStr(now);
    const on = new Set(ck && ck.enabled ? ck.devices ?? [] : []);
    const minutes = now.getHours() * 60 + now.getMinutes();

    // 1) laufende Weckrufe prüfen
    for (const idx of [...this.coldRun.keys()]) {
      const r = this.coldRun.get(idx)!;
      const dc = cfg.devices[idx];
      const ds = st.devices[idx];
      if (!dc) {
        this.coldRun.delete(idx);
        continue;
      }
      let why: string | null = null;
      if (!on.has(dc.id)) why = "ausgeschaltet";
      else if (nowSec - r.since > ck.maxHours * 3600) why = "Timeout";
      else if (ds.available && (ds.socLimit === 1 || ds.soc >= 100)) why = "Akku voll";
      else if (ds.available && ds.isError === 0 && ds.heatState === 0) {
        if (r.clearSince === null) r.clearSince = nowSec;
        else if (nowSec - r.clearSince >= COLD_CLEAR_MIN * 60) why = "beendet";
      } else {
        r.clearSince = null;
      }
      if (why) await this.stopCold(idx, why);
    }

    // 2) neue Weckrufe starten
    if (!on.size) return;
    const win = this.coldWindow(now);
    for (let i = 0; i < cfg.devices.length; i++) {
      const dc = cfg.devices[i];
      const ds = st.devices[i];
      if (!on.has(dc.id) || this.coldRun.has(i)) continue;
      if (dc.participates === false) continue;   // „Nur Anzeige": nichts automatisch ans Gerät schreiben
      if (this.calibRun.has(i) || this.charging.has(i)) continue;
      if (!ds.available || !this.isCold(ds)) continue;
      if (ds.socLimit === 1 || ds.soc >= 100) continue;
      const day = this.coldDay(dc.id, today);
      if (day.block || day.n >= COLD_PER_DAY) continue;
      if (day.end && nowSec - day.end < COLD_PAUSE_MIN * 60) continue;
      if (minutes < win.from || minutes >= win.to) continue;
      await this.yieldManual(i, "Kälte-Weckruf");   // Schutz geht vor manuellem Laden/Entladen
      const limit = Math.min(Math.max(50, Math.round(ck.inputLimit)), Math.round(dc.maxInputPower));
      let ok = false;
      if (cfg.dryRun) {
        ok = true;
        ds.acMode = 1;
        ds.outputLimit = -limit;
        ds.smartMode = 1;
        ds.realDirection = 1;
        this.log(`  ${dc.label}: [DRYRUN] wuerde Kaelte-Weckruf starten (${limit} W, hoechstens ${ck.maxHours} h)`);
      } else {
        try {
          await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: limit, smartMode: 1 });
          ds.acMode = 1;
          ds.outputLimit = -limit;
          ds.smartMode = 1;
          ds.realDirection = 1;
          ok = true;
          this.log(`${dc.label}: Kaelte-Weckruf gestartet (${limit} W, hoechstens ${ck.maxHours} h)`);
        } catch (e) {
          this.log(`${dc.label}: Kaelte-Weckruf Start fehlgeschlagen (${msg(e)})`);
        }
      }
      if (ok) {
        this.coldRun.set(i, { since: nowSec, limit, clearSince: null });
        day.n += 1;
        this.saveCold();
      }
    }
  }

  private async stopCold(idx: number, why: string, blockToday = false): Promise<void> {
    const dc = this.cfg.devices[idx];
    const ds = this.st.devices[idx];
    this.coldRun.delete(idx);
    if (dc) {
      const day = this.coldDay(dc.id, dateStr(new Date()));
      day.end = Math.floor(Date.now() / 1000);
      if (blockToday) day.block = true;
      this.saveCold();
    } else {
      return;
    }
    if (this.cfg.dryRun) {
      ds.acMode = 1;
      ds.outputLimit = 0;
      ds.smartMode = 1;
      this.log(`  ${dc.label}: [DRYRUN] wuerde Kaelte-Weckruf beenden (${why})`);
      return;
    }
    if (!ds.available) return;
    try {
      await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
      ds.acMode = 1;
      ds.outputLimit = 0;
      ds.smartMode = 1;
      this.log(`${dc.label}: Kaelte-Weckruf beendet (${why})`);
    } catch (e) {
      this.log(`${dc.label}: Kaelte-Weckruf beenden fehlgeschlagen (${msg(e)})`);
    }
  }

  // ---- Auto-Kalibrierung -----------------------------------------------------

  /** Kalibrierung: fällige Geräte für `days` Tage nach lastFull bis 100 % laden. */
  private async calibTick(now: Date): Promise<void> {
    const cb = this.cfg.calib;
    const { cfg, st } = this;
    const today = dateStr(now);

    if (!cb || !cb.enabled) {
      if (this.calibRun.size) await this.stopAllCalib("aus");
      return;
    }

    const on = new Map<string, number>();
    for (const cd of cb.devices) if (cd.on) on.set(cd.id, cd.days);

    // 1) laufende Kalibrierungen prüfen
    for (const idx of [...this.calibRun.keys()]) {
      const dc = cfg.devices[idx];
      const ds = st.devices[idx];
      const r = this.calibRun.get(idx)!;
      if (!on.has(dc.id)) {
        await this.stopCalibDevice(idx, "ausgeschaltet");
        continue;
      }
      if (ds.available && (ds.socLimit === 1 || ds.soc >= 100)) {
        await this.stopCalibDevice(idx, "voll");
        continue;
      }
      if (Date.now() - r.since > 12 * 3600 * 1000) {
        await this.stopCalibDevice(idx, "Timeout 12 h");
      }
    }

    // 2) neue Kalibrierungen starten
    let startMin: number | null;
    if (cb.sun) {
      const sun = sunTimes(now, cfg.location);
      startMin = sun ? sun.sunset : parseHm(cb.start);
    } else {
      startMin = parseHm(cb.start);
    }
    if (startMin === null) return;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (nowMin < startMin) return;

    for (let i = 0; i < cfg.devices.length; i++) {
      const dc = cfg.devices[i];
      const ds = st.devices[i];
      const days = on.get(dc.id);
      if (days === undefined) continue;
      if (this.calibRun.has(i)) continue;
      if (this.calibTried.get(i) === today) continue;
      if (cb.serial && this.calibRun.size > 0) break;

      // fällig? (ohne lastFull: sofort fällig, damit einmal kalibriert wird)
      const lf = this.stateStore?.data.lastFull[dc.id];
      if (lf) {
        const due = new Date(lf + "T00:00:00");
        due.setDate(due.getDate() + Math.max(1, Math.round(days)));
        if (now < due) continue;
      }

      if (dc.participates === false) continue;   // „Nur Anzeige": nichts automatisch ans Gerät schreiben
      if (!ds.available) continue;
      if (ds.socLimit === 1 || ds.soc >= 100) {
        this.calibTried.set(i, today);
        continue;
      }
      if (ds.socSet !== null && ds.socSet < 1000) {
        this.calibTried.set(i, today);
        this.log(`  ${dc.label}: Kalibrierung nicht moeglich (socSet < 100 %)`);
        continue;
      }
      if (this.charging.has(i)) continue; // Ladefenster läuft gerade
      if (this.coldRun.has(i)) continue; // Kälte-Weckruf hat Vorrang vor der Kalibrierung
      await this.yieldManual(i, "Kalibrierung");   // Schutz/Wartung geht vor manuellem Laden/Entladen

      const limit = dc.maxInputPower;
      if (cfg.dryRun) {
        this.calibRun.set(i, { since: Date.now(), tries: 1, limit });
        this.log(`  ${dc.label}: [DRYRUN] wuerde Kalibrierung starten (inputLimit ${limit} W bis 100 %)`);
        this.wdNotify("calib", `🔧 ${dc.label}: Kalibrierung gestartet (Dry-Run, bis 100 % mit ${limit} W)`);
        continue;
      }
      try {
        await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: limit, smartMode: 1 });
        this.calibRun.set(i, { since: Date.now(), tries: 1, limit });
        ds.acMode = 1;
        ds.outputLimit = -limit;
        ds.smartMode = 1;
        ds.realDirection = 1;
        this.log(`${dc.label}: Kalibrierung gestartet (inputLimit ${limit} W bis 100 %)`);
        this.wdNotify("calib", `🔧 ${dc.label}: Kalibrierung gestartet (bis 100 % mit ${limit} W)`);
      } catch (e) {
        this.log(`${dc.label}: Kalibrierung Start fehlgeschlagen (${msg(e)})`);
      }
    }
  }

  private async stopCalibDevice(idx: number, reason: string): Promise<void> {
    if (!this.calibRun.has(idx)) return;
    this.calibRun.delete(idx);
    this.calibTried.set(idx, dateStr(new Date()));
    const dc = this.cfg.devices[idx];
    const ds = this.st.devices[idx];
    if (this.cfg.dryRun) {
      this.log(`  ${dc.label}: [DRYRUN] Kalibrierung beendet (${reason})`);
      return;
    }
    try {
      await this.writeDeviceProps(dc, ds, { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
      ds.acMode = 1;
      ds.outputLimit = 0;
      ds.smartMode = 1;
      this.log(`${dc.label}: Kalibrierung beendet (${reason})`);
    } catch (e) {
      this.log(`${dc.label}: Kalibrierung beenden fehlgeschlagen (${msg(e)})`);
    }
  }

  private async stopAllCalib(reason: string): Promise<void> {
    for (const idx of [...this.calibRun.keys()]) await this.stopCalibDevice(idx, reason);
  }

  // ---- Prognose --------------------------------------------------------------

  private async maybeRefreshForecast(now: Date): Promise<void> {
    const f = this.cfg.forecast;
    if (!f || f.source === "none") return;
    // Solcast (kostenlos): 10 Abrufe pro Tag -> hoechstens alle 150 Minuten
    const interval = Math.max(f.source === "solcast" ? 150 : 15, f.intervalMin || 60) * 60000;
    if (Date.now() - this.forecastAt < interval) return;
    this.forecastAt = Date.now();
    try {
      this.forecast = await fetchForecast(f, this.cfg.location, now);
      this.forecastErr = null;
      if (this.stateStore) {
        this.stateStore.data.forecast = { data: this.forecast, at: Date.now() };
        this.stateStore.save();
      }
      this.log(
        `Prognose (${f.source}): heute ${this.forecast.today_kwh ?? "?"} kWh, morgen ${this.forecast.tomorrow_kwh ?? "?"} kWh, jetzt ${this.forecast.now_w ?? "?"} W`,
      );
    } catch (e) {
      this.forecastErr = msg(e);
      // Letzte erfolgreiche Prognose behalten; bei Rate-Limit (429) in 10 Minuten erneut versuchen
      this.log(`Prognose Fehler: ${msg(e)}`);
      this.forecastAt = Date.now() - interval + Math.min(interval, (f.source === "solcast" ? 60 : 15) * 60000);
    }
  }

  /** Aktuelles Wetter (Open-Meteo) für die Hintergrund-Animation — alle 15 Minuten. */
  private async maybeRefreshWeather(now: Date): Promise<void> {
    if (!this.cfg.location) return;
    if (Date.now() - this.weatherAt < 15 * 60000) return;
    this.weatherAt = Date.now();
    try {
      const w = await fetchWeather(this.cfg.location.lat, this.cfg.location.lon, now.getTime());
      const changed = !this.weather || this.weather.code !== w.code;
      this.weather = w;
      if (changed) this.log(`Wetter: ${w.label} (Code ${w.code})`);
    } catch (e) {
      // Retry in 5 Minuten, Fehler nicht bei jedem Zyklus loggen
      this.weatherAt = Date.now() - 15 * 60000 + 5 * 60000;
      if (!this.weather) this.log(`Wetter Fehler: ${msg(e)}`);
    }
  }

  // ---- Statistik / Watchdog ------------------------------------------------

  private sampleStats(cycleMs: number | null = null): void {
    if (!this.stats) return;
    const st = this.st;
    const avail = st.devices.filter((d) => d.available);
    const pv = avail.reduce((a, d) => a + devicePv(d), 0);
    // Lade-/Entladeleistung aus den Gerätefeldern (zenSDK): outputPackPower = Laden,
    // packInputPower = Entladen aus dem Akku. Hausverbrauch aus der Energiebilanz
    // (PV + Netz + Akku-Entladen − Akku-Laden − Export); so wie die Referenz seit v8.0.3.
    const dis = avail.reduce((a, d) => a + deviceDischarge(d), 0);
    const chg = avail.reduce((a, d) => a + (d.outputPackPower ?? 0), 0);
    const grid = st.gridOnline ? st.gridPower : 0;
    const imp = Math.max(0, grid);
    const exp = Math.max(0, -grid);
    const x = this.loadMon.extra();
    const home = Math.max(0, pv + x.pv + imp + dis + x.dis - exp - chg - x.chg - this.loadMon.excludedW());
    const socVals = avail.map((d) => d.soc).filter((v): v is number => v !== null);
    const soc = socVals.length ? socVals.reduce((a, v) => a + v, 0) / socVals.length : null;
    const devDis = st.devices.map((d) => (d.available ? Math.round(deviceDischarge(d)) : 0));
    const devChg = st.devices.map((d) => (d.available ? Math.round(d.outputPackPower ?? 0) : 0));
    const devSoc = st.devices.map((d) => (d.available && d.soc !== null && d.soc !== undefined ? Math.round(d.soc) : null));
    this.stats.add({
      ts: Math.floor(Date.now() / 1000),
      grid,
      pv: pv + x.pv,
      dis: dis + x.dis,
      chg: chg + x.chg,
      home,
      soc,
      setpoint: this.lastSetpointForSample ?? this.cfg.regulation.setpoint,
      cycleMs: cycleMs === null ? null : Math.max(1, Math.round(cycleMs)),
      devDis,
      devChg,
      devSoc,
      loads: this.loadMon.powers(),
    });
  }

  /** minSoc/maxSoc ans Gerät schreiben (wie Referenz: minSoc*10, socSet*10) – einmal je Änderung. */
  /** Surfer 9.3.0: Grenze „am Leistungslimit" der Regelgüte = Σ maxOutput der Geräte − 20 W. */
  private regelLimitW(): number {
    return Math.max(100, this.cfg.devices.reduce((a, d) => a + (Number(d.maxOutput) || 0), 0) - 20);
  }

  private async syncSocLimits(): Promise<void> {
    const { cfg, st } = this;
    for (let i = 0; i < cfg.devices.length; i++) {
      const dc = cfg.devices[i];
      const ds = st.devices[i];
      if (!ds.available || ds.batteryless) continue;   // ohne Akku gibt es keine SoC-Grenzen zu setzen
      if (dc.participates === false) continue;          // „Nur Anzeige": die Regelung schreibt nichts ans Gerät (minSoc nur von Hand im Popup)
      const key = `${Math.round(dc.minSoc)}:${Math.round(dc.maxSoc)}`;
      if (this.socSync.get(i) === key) continue;
      const props = { minSoc: Math.round(dc.minSoc * 10), socSet: Math.round(dc.maxSoc * 10) };
      if (cfg.dryRun) {
        this.socSync.set(i, key);
        this.log(`  ${dc.label}: [DRYRUN] wuerde SOC-Grenzen setzen (minSoc ${dc.minSoc} %, socSet ${dc.maxSoc} %)`);
        continue;
      }
      try {
        await this.writeDeviceProps(dc, ds, props);
        this.socSync.set(i, key);
        this.log(`${dc.label}: SOC-Grenzen gesetzt (minSoc ${dc.minSoc} %, socSet ${dc.maxSoc} %)`);
      } catch (e) {
        this.log(`${dc.label}: SOC-Grenzen setzen fehlgeschlagen (${msg(e)})`);
      }
    }
  }
  /** Watchdog-Benachrichtigung: sendet nur, wenn Hauptschalter an + Ereignis-Typ aktiviert. */
  private wdNotify(cat: keyof NonNullable<WatchdogConfig["notify"]>, msg: string): void {
    const w = this.cfg.watchdog;
    if (!w || w.enabled === false) return;
    const n = w.notify;
    if (!n || n[cat] === false) return;
    this.notifier.send(msg);
  }

  private watchDevices(now: Date): void {
    const { cfg, st } = this;
    const w = cfg.watchdog;
    if (!w || w.enabled === false) return;   // Watchdog komplett aus: keine Pruefung/Meldungen
    const nowMs = now.getTime();
    const intervalMs = Math.max(60, w.intervalSec || 120) * 1000;
    if (this.lastWatchAt && nowMs - this.lastWatchAt < intervalMs) return;
    this.lastWatchAt = nowMs;

    const needMin = Math.max(1, w.offlineAlarmMin ?? 10);
    const vollSoc = w.vollSchwelle ?? 99;
    const entladeReset = w.entladeReset ?? 90;
    const tempWarn = w.tempWarn ?? 45;
    const tempReset = w.tempReset ?? 30;
    const tempColdWarn = w.tempColdWarn ?? 1;
    const tempColdReset = w.tempColdReset ?? 6;

    for (let i = 0; i < cfg.devices.length; i++) {
      const ds = st.devices[i];
      const dc = cfg.devices[i];
      const nowSec = Math.floor(nowMs / 1000);

      // Offline: Zeit seit dem ersten Fehlschlag (wie der Referenz-Watchdog)
      if (!ds.available) {
        if (this.offlineSince[i] === 0) this.offlineSince[i] = nowMs;
        const sinceMin = (nowMs - this.offlineSince[i]) / 60000;
        if (!this.offlineSent[i] && sinceMin >= needMin) {
          this.offlineSent[i] = true;
          this.wdNotify("offline", `❌ ${dc.label}: nicht erreichbar seit ${Math.floor(sinceMin)} min`);
          this.stats?.addEvent(nowSec, "watchdog", dc.id);
          this.log(`${dc.label}: nicht erreichbar seit ${Math.floor(sinceMin)} min`);
        }
        continue;
      }
      if (this.offlineSince[i] !== 0) {
        if (this.offlineSent[i]) this.wdNotify("offline", `✅ ${dc.label}: wieder erreichbar`);
        this.offlineSince[i] = 0;
        this.offlineSent[i] = false;
      }

      // Packs: Zellspannung und Temperatur
      let tmax: number | null = null;
      let anyPackLow = false;
      for (const pk of ds.packs) {
        if (pk.minVolt !== null) {
          const key = `${dc.id}:${pk.sn}`;
          if (pk.minVolt < w.packMinVolt) {
            anyPackLow = true;
            if (!this.packLow.has(key)) {
              this.packLow.add(key);
              if (this.stateStore) {
                this.stateStore.data.packLow[key] = true;
                this.stateStore.save();
              }
              this.wdNotify("pack", `🔋 ${dc.label}: Pack ${pk.sn || "?"} nur ${pk.minVolt.toFixed(2)} V`);
            }
          } else if (pk.minVolt > w.packResetVolt && this.packLow.has(key)) {
            this.packLow.delete(key);
            if (this.stateStore) {
              delete this.stateStore.data.packLow[key];
              this.stateStore.save();
            }
          }
        }
        if (pk.temp !== null && (tmax === null || pk.temp > tmax)) tmax = pk.temp;
      }
      // Automatischer Zellschutz (Entladesperre) aus der Gerätesicherheit (cfg.safety),
      // unabhängig von der Benachrichtigungs-Warnung. Nur wenn das Gerät an der
      // Steuerung teilnimmt; Geräte mit participates=false (nur Anzeige) sind ausgenommen.
      const sf = cfg.safety ?? { enabled: true, blockBelow: 2.9, releaseAbove: 3.1 };
      if (dc.participates !== false && sf.enabled !== false) {
        const was = ds.cellProtected;
        const blockBelow = sf.blockBelow;
        const releaseAbove = sf.releaseAbove;
        let below = false;
        for (const pk of ds.packs) {
          if (pk.minVolt !== null && pk.minVolt < blockBelow) { below = true; break; }
        }
        if (below) {
          ds.dischargeLocked = true;
          ds.cellProtected = true;
          if (!was) this.log(`${dc.label}: Gerätesicherheit – Entladen gesperrt (Pack < ${blockBelow} V)`);
        } else if (was) {
          // nur freigeben, wenn über der Release-Schwelle
          let above = true;
          for (const pk of ds.packs) {
            if (pk.minVolt !== null && pk.minVolt < releaseAbove) { above = false; break; }
          }
          if (above) {
            ds.dischargeLocked = ds.socLimit === 2 || (ds.soc !== null && ds.soc <= dc.minSoc);
            ds.cellProtected = false;
            this.log(`${dc.label}: Gerätesicherheit – Entladen wieder freigegeben`);
          }
        }
      } else if (ds.cellProtected) {
        // Schutz wurde ausgeschaltet bzw. das Gerät aus der Steuerung genommen: eine alte Sperre darf nicht stehen bleiben
        ds.cellProtected = false;
        ds.dischargeLocked = ds.socLimit === 2 || (ds.soc !== null && ds.soc <= dc.minSoc);
        this.log(`${dc.label}: Gerätesicherheit aus – Zellspannungs-Sperre aufgehoben`);
      }
      if (tmax !== null && tmax > tempWarn) {
        if (!this.tempHigh.has(dc.id)) {
          this.tempHigh.add(dc.id);
              this.wdNotify("temp", `🔥 ${dc.label}: Temp hoch: ${tmax.toFixed(1)} °C`);
        }
      } else if (tmax !== null && tmax < tempReset && this.tempHigh.has(dc.id)) {
        this.tempHigh.delete(dc.id);
      }
      // Kälte-Warnung (zu kalt): unter tempColdWarn, Reset über tempColdReset
      if (tmax !== null && tmax < tempColdWarn) {
        if (!this.tempLow.has(dc.id)) {
          this.tempLow.add(dc.id);
              this.wdNotify("temp", `❄️ ${dc.label}: Temp niedrig: ${tmax.toFixed(1)} °C`);
        }
      } else if (tmax !== null && tmax > tempColdReset && this.tempLow.has(dc.id)) {
        this.tempLow.delete(dc.id);
      }

      // Voll-Latch: voll ab vollSchwelle, neu bewaffnet unter entladeReset
      if (ds.soc >= vollSoc) {
        if (!this.vollSent.has(dc.id)) {
          this.vollSent.add(dc.id);
              this.wdNotify("voll", `🔋 ${dc.label} voll (${ds.soc}%)`);
        }
      } else if (ds.soc < entladeReset && this.vollSent.has(dc.id)) {
        this.vollSent.delete(dc.id);
      }

      // Heizung: meldet Ein- UND Ausschalten (Flankenerkennung)
      if (ds.heatState === 1) {
        if (!this.heatSent.has(dc.id)) {
          this.heatSent.add(dc.id);
          this.wdNotify("heizung", `♨️ ${dc.label}: Heizung an`);
        }
      } else if (ds.heatState === 0 && this.heatSent.has(dc.id)) {
        this.heatSent.delete(dc.id);
        this.wdNotify("heizung", `♨️ ${dc.label}: Heizung aus`);
      }

      // lastFull (Vollladung 100 %)
      if (ds.soc >= 100) {
        const today = dateStr(now);
        const prev = this.stateStore?.data.lastFull[dc.id];
        if (this.stateStore && prev !== today) {
          this.stateStore.data.lastFull[dc.id] = today;
          this.stateStore.save();
          this.log(`${dc.label}: lastFull ${today}`);
        }
      }
    }
  }

  private maybeDailySummary(now: Date): void {
    const w = this.cfg.watchdog;
    if (!w || w.enabled === false || !w.dailySummary || !this.notifier.configured() || w.notify?.berichte === false) return;
    const hm = parseHm(w.dailySummaryTime);
    if (hm === null) return;
    if (now.getHours() * 60 + now.getMinutes() < hm) return;
    const today = dateStr(now);
    if (this.stateStore?.data.lastSummaryDate === today) return;
    const text = this.buildMorningReport(now);
    this.notifier.send(text);
    if (this.stateStore) {
      this.stateStore.data.lastSummaryDate = today;
      this.stateStore.data.lastMorningAt = Math.floor(now.getTime() / 1000);
      this.stateStore.save();
    }
    this.log("Morgenbericht gesendet");
  }

  /** Batterie-Kurzstatus (SOC, Pack-Temperatur, Zellspannung) über alle erreichbaren Geräte — eine Zeile je Wert. */
  private batteryLines(): string[] | null {
    const devs = this.st.devices.filter((d) => d.available);
    if (!devs.length) return null;
    const socVals = devs.map((d) => d.soc).filter((v): v is number => v !== null);
    const soc = socVals.length ? Math.round(socVals.reduce((a, v) => a + v, 0) / socVals.length) : 0;
    let tmin: number | null = null;
    let tmax: number | null = null;
    let vmin: number | null = null;
    let vmax: number | null = null;
    for (const d of devs) {
      for (const pk of d.packs) {
        if (pk.temp !== null) {
          tmin = tmin === null ? pk.temp : Math.min(tmin, pk.temp);
          tmax = tmax === null ? pk.temp : Math.max(tmax, pk.temp);
        }
        if (pk.minVolt !== null) vmin = vmin === null ? pk.minVolt : Math.min(vmin, pk.minVolt);
        if (pk.maxVolt !== null) vmax = vmax === null ? pk.maxVolt : Math.max(vmax, pk.maxVolt);
      }
    }
    const f1 = (v: number) => v.toFixed(1).replace(".", ",");
    const f2 = (v: number) => v.toFixed(2).replace(".", ",");
    const lines = [`SOC ${soc} %`];
    if (tmin !== null && tmax !== null) lines.push(tmin === tmax ? `Temp ${f1(tmin)} °C` : `Temp ${f1(tmin)}–${f1(tmax)} °C`);
    if (vmin !== null && vmax !== null) lines.push(vmin === vmax ? `Spannung ${f2(vmin)} V` : `Spannung ${f2(vmin)}–${f2(vmax)} V`);
    return lines;
  }

  private fmtKwh(v: number): string {
    return v.toFixed(2).replace(".", ",");
  }

  /** Nachricht aus Abschnitten bauen: jede Gruppe mit Leerzeile getrennt, kurze Zeilen (lesbar in WhatsApp). */
  private formatSections(sections: string[][]): string {
    return sections
      .filter((x) => x.length)
      .map((x) => x.join("\n"))
      .join("\n\n");
  }

  /** Energie-Abschnitt (Solar, Haus, Akku, Netz) — eine Kennzahl je Zeile. */
  private energySection(e: { pv_kwh: number; home_kwh: number; charge_kwh: number; discharge_kwh: number; grid_import_kwh: number; grid_export_kwh: number }, withPv: boolean): string[] {
    const out: string[] = [];
    if (withPv) out.push(`Solar ${this.fmtKwh(e.pv_kwh)} kWh`);
    out.push(`Haus ${this.fmtKwh(e.home_kwh)} kWh`);
    out.push(`geladen ${this.fmtKwh(e.charge_kwh)} kWh`);
    out.push(`entladen ${this.fmtKwh(e.discharge_kwh)} kWh`);
    out.push(`Netz ${this.fmtKwh(e.grid_import_kwh)} kWh Bezug`);
    out.push(`Einspeisung ${this.fmtKwh(e.grid_export_kwh)} kWh`);
    return out;
  }

  private buildMorningReport(now: Date): string {
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0);
    const from = Math.floor(y.getTime() / 1000);
    const to = from + 86400;
    const p2 = (n: number) => String(n).padStart(2, "0");
    const dateLabel = `${p2(y.getDate())}.${p2(y.getMonth() + 1)}.`;
    const todayLabel = `${p2(now.getDate())}.${p2(now.getMonth() + 1)}.`;
    const sections: string[][] = [[`🌅 Morgenbericht · ${todayLabel}`]];
    const bat = this.batteryLines();
    if (bat) sections.push(["🔋 Akku", ...bat]);

    // Entladung seit Sonnenuntergang (gestern) bis jetzt
    if (this.stats) {
      const st = sunTimes(y, this.cfg.location);
      const yStart = Math.floor(y.getTime() / 1000);
      const sunsetSec = st ? yStart + st.sunset * 60 : yStart + 18 * 3600;
      const toSec = Math.floor(now.getTime() / 1000);
      if (sunsetSec < toSec) {
        const e = this.stats.energy(sunsetSec, toSec);
        sections.push(["🌙 Nacht", `entladen ${this.fmtKwh(e.discharge_kwh)} kWh`]);
      }
    }
    // Differenz zum letzten Abendbericht (über Nacht bis jetzt)
    const toSec = Math.floor(now.getTime() / 1000);
    const lastEvening = this.stateStore?.data.lastEveningAt ?? null;
    if (this.stats && lastEvening && lastEvening < toSec) {
      const d = this.stats.energy(lastEvening, toSec);
      sections.push([
        "📈 Seit Abendbericht",
        `Haus ${this.fmtKwh(d.home_kwh)} kWh`,
        `geladen ${this.fmtKwh(d.charge_kwh)} kWh`,
        `entladen ${this.fmtKwh(d.discharge_kwh)} kWh`,
        `Netz ${this.fmtKwh(d.grid_import_kwh)} kWh Bezug`,
      ]);
    }
    // PV-Prognose für heute
    const f = this.forecast;
    if (f && f.today_kwh !== null && f.today_kwh !== undefined) {
      sections.push(["☀️ Prognose heute", `${this.fmtKwh(f.today_kwh)} kWh`]);
    }
    // Tageswerte von gestern
    const e = this.stats?.energy(from, to);
    if (e) {
      sections.push([`📊 Gestern · ${dateLabel}`, ...this.energySection(e, true)]);
    }
    return this.formatSections(sections);
  }

  /** Abendbericht: nach `eveningPvZeroMin` Minuten mit PV 0 W (einmal je Tag, ab Mittag). */
  private maybeEveningReport(now: Date): void {
    const w = this.cfg.watchdog;
    if (!w || w.enabled === false || w.eveningReport === false || w.notify?.berichte === false) return;
    if (!this.notifier.configured()) return;
    const today = dateStr(now);
    if (this.stateStore?.data.lastEveningDate === today) return;
    if (now.getHours() < 12) {
      this.pvZeroSince = 0;
      return;
    }
    const avail = this.st.devices.filter((d) => d.available);
    if (!avail.length) return; // ohne Gerätedaten keine Entscheidung
    const pv = avail.reduce((a, d) => a + devicePv(d), 0);
    if (pv > 5) {
      this.pvZeroSince = 0;
      return;
    }
    if (this.pvZeroSince === 0) {
      this.pvZeroSince = now.getTime();
      return;
    }
    const needMs = Math.max(5, w.eveningPvZeroMin || 30) * 60000;
    if (now.getTime() - this.pvZeroSince < needMs) return;
    const text = this.buildEveningReport(now);
    this.notifier.send(text);
    if (this.stateStore) {
      this.stateStore.data.lastEveningDate = today;
      this.stateStore.data.lastEveningAt = Math.floor(now.getTime() / 1000);
      this.stateStore.save();
    }
    this.log(`Abendbericht gesendet (PV ${Math.round(needMs / 60000)} min 0 W)`);
  }

  private buildEveningReport(now: Date): string {
    const p2 = (n: number) => String(n).padStart(2, "0");
    const todayLabel = `${p2(now.getDate())}.${p2(now.getMonth() + 1)}.`;
    const dayStart = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0).getTime() / 1000);
    const to = Math.floor(now.getTime() / 1000);
    const e = this.stats?.energy(dayStart, to);
    const sections: string[][] = [[`🌇 Abendbericht · ${todayLabel}`]];
    const bat = this.batteryLines();
    if (bat) sections.push(["🔋 Akku", ...bat]);
    // Differenz zum letzten Morgenbericht (seit heute Morgen)
    const lastMorning = this.stateStore?.data.lastMorningAt ?? null;
    if (this.stats && lastMorning && lastMorning < to) {
      const d = this.stats.energy(lastMorning, to);
      sections.push(["📈 Seit Morgenbericht", ...this.energySection(d, true)]);
    }
    if (e) {
      sections.push(["📅 Heute", ...this.energySection(e, true)]);
    }
    const f = this.forecast;
    if (f && f.tomorrow_kwh !== null && f.tomorrow_kwh !== undefined) {
      sections.push(["☀️ Prognose morgen", `${this.fmtKwh(f.tomorrow_kwh)} kWh`]);
    }
    return this.formatSections(sections);
  }

  /** Geräte-Write: HTTP-zenSDK oder MQTT-Broker (je nach transport der Config). */
  private async writeDeviceProps(dc: DeviceConfig, ds: DeviceState, props: Record<string, number>): Promise<void> {
    if (dc.transport === "mqtt") {
      if (!this.io.writeMqtt) throw new Error("MQTT-Transport nicht verfügbar");
      await this.io.writeMqtt(dc, props);
      return;
    }
    if (!ds.serial) throw new Error("keine Seriennummer");
    await this.io.writeDevice(dc.ip, ds.serial, props);
  }

  private async pollDevice(idx: number, cycleId: number): Promise<void> {
    const dc = this.cfg.devices[idx];
    const ds = this.st.devices[idx];
    try {
      const r =
        dc.transport === "mqtt" && this.io.readMqtt ? await this.io.readMqtt(dc) : await this.io.readDevice(dc.ip);
      if (cycleId !== this.st.cycleId) return;
      if (r.serial) ds.serial = r.serial;
      // Geräte ohne Akku (reine Wechselrichter) melden kein electricLevel: nicht als „leer“ werten und nicht offline
      // schalten. Erkennung: Config battery:false, packNum 0 oder >150 s nie ein electricLevel -> SoC 100 % + „voll“
      // (socLimit 1: kein Laden, Einspeisen/Durchleitung bleibt möglich). Akku-Geräte behalten bei Teil-Reports den letzten SoC.
      if (r.soc !== null && r.soc !== undefined) {
        ds.soc = r.soc; ds.levelSeen = true; ds.noLevelSince = null;
        if (ds.batteryless) { ds.batteryless = false; this.log(`${dc.label}: electricLevel wieder da - als Akku-Gerät behandelt`); }
      } else if (!ds.levelSeen && dc.battery !== true) {
        const nowMs = Date.now();
        if (!ds.noLevelSince) ds.noLevelSince = nowMs;
        if (dc.battery === false || r.packNum === 0 || nowMs - ds.noLevelSince >= 150000) {
          if (!ds.batteryless) { ds.batteryless = true; this.log(`${dc.label}: kein electricLevel - als Gerät ohne Akku (Wechselrichter) behandelt`); }
          ds.soc = 100;
        } else {
          ds.soc = null;   // Erkennung läuft
        }
      }
      const socLimitEff = ds.batteryless && (r.socLimit === null || r.socLimit === undefined) ? 1 : r.socLimit;
      if (ds.socLimit !== null && socLimitEff !== ds.socLimit) {
        const hint = socLimitEff === 1 ? " (Ladesperre)" : socLimitEff === 2 ? " (Entladesperre)" : " (normal)";
        this.log(`${dc.label}: socLimit ${ds.socLimit}->${socLimitEff}${hint}`);
      }
      if (ds.socStatus !== null && r.socStatus !== ds.socStatus) {
        this.log(`${dc.label}: socStatus ${r.socStatus}${r.socStatus === 1 ? " (Kalibrierung, aus Verteilung)" : " (Kalibrierung beendet)"}`);
      }
      ds.socLimit = socLimitEff;
      ds.socStatus = r.socStatus;
      ds.gridReverse = r.gridReverse;
      ds.zenPower = r.zenPower;
      ds.solarPower = r.solarPower;
      ds.outputHomePower = r.outputHomePower;
      ds.gridInputPower = r.gridInputPower;
      ds.outputPackPower = r.outputPackPower;
      ds.packInputPower = r.packInputPower;
      ds.socSet = r.socSet;
      ds.packNum = r.packNum;
      ds.packs = r.packs ?? [];
      ds.repCapacity = r.repCapacity ?? null;
      ds.gridOffMode = r.gridOffMode ?? null;
      ds.gridOffPower = r.gridOffPower ?? null;
      ds.isError = r.isError ?? null;
      ds.heatState = r.heatState ?? null;
      ds.rssi = r.rssi ?? null;
      ds.pollFailStreak = 0;
      ds.available = true;
    } catch (e) {
      ds.pollFailStreak = (ds.pollFailStreak ?? 0) + 1;
      // Kurze Aussetzer (1-2 fehlgeschlagene Polls) mit den letzten gültigen Werten auswarten statt
      // sofort available=false zu setzen -> kein Einbruch auf 0 im Dashboard.
      if (ds.pollFailStreak >= PollFailGraceCycles) {
        ds.available = false;
        this.log(`${dc.label}: Geraet nicht erreichbar (${ds.pollFailStreak}×, ${msg(e)})`);
      } else {
        this.log(`${dc.label}: Poll-Aussetzer (${ds.pollFailStreak}/${PollFailGraceCycles}, ${msg(e)}) - letzter Wert gehalten`);
      }
      this.stats?.addEvent(Math.floor(Date.now() / 1000), "nicht_erreichbar", dc.id);
    }
  }

  private async applyGridReverse(value: number): Promise<void> {
    const { cfg, st } = this;
    for (let i = 0; i < cfg.devices.length; i++) {
      const ds = st.devices[i];
      const dc = cfg.devices[i];
      if (dc.participates === false) continue;   // „Nur Anzeige": nichts automatisch ans Gerät schreiben
      if (!ds.available || !ds.serial) continue;
      if (ds.gridReverse === value) continue;
      if (cfg.dryRun) {
        this.log(`  ${dc.label}: [DRYRUN] wuerde gridReverse=${value} schreiben`);
        continue;
      }
      try {
        await this.writeDeviceProps(dc, ds, { gridReverse: value });
        ds.gridReverse = value;
        this.log(`  ${dc.label}: gridReverse=${value} gesetzt`);
      } catch (e) {
        this.log(`  ${dc.label}: gridReverse=${value} fehlgeschlagen (${msg(e)})`);
      }
    }
  }

  // ---- Statistik-Abfragen --------------------------------------------------

  statsRange(fromSec: number, toSec: number, bucketSec: number): { buckets: unknown[]; energy: unknown } | null {
    if (!this.stats) return null;
    return { buckets: this.stats.query(fromSec, toSec, bucketSec), energy: this.stats.energy(fromSec, toSec) };
  }

  statsDeviceRange(fromSec: number, toSec: number, bucketSec: number, idx: number): Array<{ ts: number; dis: number; chg: number }> | null {
    if (!this.stats) return null;
    return this.stats.queryDevice(fromSec, toSec, bucketSec, idx);
  }

  /** Verlauf, Tagesenergie und Vorgänge eines Verbrauchers (Shelly). */
  loadHistory(id: string, fromSec: number, toSec: number, bucketSec: number): {
    buckets: Array<{ ts: number; w: number }>;
    daily: Array<{ date: string; id: string; kwh: number; peak_w: number }>;
    sessions: Array<{ start: number; end: number | null; kwh: number; peak_w: number }>;
    summary: { d30: { count: number; total_kwh: number; avg_kwh: number }; all: { count: number; total_kwh: number; avg_kwh: number } };
  } | null {
    if (!this.stats) return null;
    const d = (t: number) => { const x = new Date(t * 1000); const p2 = (n: number) => (n < 10 ? "0" + n : String(n)); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`; };
    return {
      buckets: this.stats.queryLoad(fromSec, toSec, bucketSec, id),
      daily: this.stats.loadDaily(d(fromSec), d(toSec), id),
      sessions: this.stats.sessions(id, 10),
      summary: { d30: this.stats.sessionSummary(id, Math.floor(Date.now() / 1000) - 30 * 86400), all: this.stats.sessionSummary(id, 0) },
    };
  }

  /** Verbraucher im Bericht: je Tag (Zählweise „Tag“) oder je Nacht (Zählweise „Vorgang“, z. B. Auto laden). */
  loadReport(fromSec: number, toSec: number): {
    list: Array<{ id: string; label: string; icon: string; mode: string; kind: string }>;
    days: Array<{ date: string; id: string; kwh: number; kwh2?: number; peak_w: number }>;
    nights: Array<{ night: string; id: string; kwh: number; count: number; peak_w: number }>;
  } {
    const loads = this.cfg.loads ?? [];
    const list = loads.map((l) => ({ id: l.id, label: l.label, icon: l.icon, mode: l.mode, kind: l.kind ?? "load" }));
    if (!this.stats || !list.length) return { list, days: [], nights: [] };
    const p2 = (n: number) => (n < 10 ? "0" + n : String(n));
    const d = (t: number) => { const x = new Date(t * 1000); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`; };
    const dayIds = new Set(loads.filter((l) => l.mode !== "sessions" && (l.kind ?? "load") === "load").map((l) => l.id));
    const srcIds = new Set(loads.filter((l) => (l.kind ?? "load") !== "load").map((l) => l.id));
    const days: Array<{ date: string; id: string; kwh: number; kwh2?: number; peak_w: number }> = this.stats.loadDaily(d(fromSec), d(toSec)).filter((x) => dayIds.has(x.id));
    days.push(...this.stats.sourceDaily(d(fromSec), d(toSec)).filter((x) => srcIds.has(x.id)));
    // Nacht = 12 Uhr mittags bis 12 Uhr am nächsten Tag, benannt nach dem Tag, an dem sie beginnt.
    const nights: Array<{ night: string; id: string; kwh: number; count: number; peak_w: number }> = [];
    for (const l of loads.filter((x) => x.mode === "sessions")) {
      const map = new Map<string, { night: string; id: string; kwh: number; count: number; peak_w: number }>();
      for (const s of this.stats.sessionsBetween(l.id, fromSec - 86400, toSec + 86400)) {
        const night = d(s.start - 12 * 3600);
        if (night < d(fromSec) || night > d(toSec)) continue;
        const e = map.get(night) ?? { night, id: l.id, kwh: 0, count: 0, peak_w: 0 };
        e.kwh = Math.round((e.kwh + s.kwh) * 1000) / 1000; e.count += 1; e.peak_w = Math.max(e.peak_w, s.peak_w);
        map.set(night, e);
      }
      nights.push(...[...map.values()].sort((x, y) => (x.night < y.night ? -1 : 1)));
    }
    return { list, days, nights };
  }

  statsDevSocRange(fromSec: number, toSec: number, bucketSec: number, idx: number): Array<{ ts: number; soc: number | null }> | null {
    if (!this.stats) return null;
    return this.stats.queryDevSoc(fromSec, toSec, bucketSec, idx);
  }

  statsDailyDevSoc(fromSec: number, toSec: number): Record<string, Record<string, { min: number | null; max: number | null }>> {
    if (!this.stats) return {};
    return this.stats.dailyDevSoc(fromSec, toSec, this.cfg.devices.length);
  }

  /** Bericht: Tageswerte + Tagesprofil über die letzten `days` Tage (inkl. heute)
   *  oder über einen freien Zeitraum `fromSec..toSec` (Kalender). */
  report(days: number, fromSec?: number, toSec?: number): {
    days: DaySummary[];
    hourly: HourProfile[];
    totals: {
      pv_kwh: number;
      grid_import_kwh: number;
      grid_export_kwh: number;
      charge_kwh: number;
      discharge_kwh: number;
      home_kwh: number;
      autarky_pct: number | null;
    };
    devices: Array<{ id: string; label: string }>;
    intervalMs: number;
    archive: { first: string; last: string; count: number };
  } | null {
    if (!this.stats) return null;
    let from: number;
    let to: number;
    if (fromSec !== undefined && toSec !== undefined && Number.isFinite(fromSec) && Number.isFinite(toSec)) {
      from = Math.floor(Math.min(fromSec, toSec));
      to = Math.floor(Math.max(fromSec, toSec));
    } else {
      const n = Math.max(1, Math.min(366, Math.round(days)));
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - (n - 1));
      from = Math.floor(start.getTime() / 1000);
      to = Math.floor(Date.now() / 1000);
    }
    const dd = this.stats.daily(from, to);
    const hourly = this.stats.hourly(from, to);
    const rg = new Map(this.stats.regelguete(from, to, this.regelLimitW()).map((r) => [r.date, r]));
    const extras = this.stats.reportExtras(from, to);
    for (const d of dd) {
      const r = rg.get(d.date);
      // frische Rohdaten haben Vorrang; sonst die im Tagesarchiv gespeicherten Werte behalten
      d.regel_im_band_pct = r ? r.in_band_pct : (d.regel_im_band_pct ?? null);
      d.regel_median_abw_w = r ? r.median_abw_w : (d.regel_median_abw_w ?? null);
      d.regel_versatz_w = r ? r.versatz_w : (d.regel_versatz_w ?? null);
      d.stellbefehle = extras.writes[d.date] ?? {};
      d.stoerungen = extras.events[d.date] ?? { nicht_erreichbar: 0, takt_uebersprungen: 0, watchdog: 0 };
      const c = extras.cycles[d.date];
      d.zyklus_avg_ms = c ? Math.round(c.avg_ms) : (d.zyklus_avg_ms ?? null);
      d.zyklus_max_ms = c ? Math.round(c.max_ms) : (d.zyklus_max_ms ?? null);
      d.zyklus_n = c ? c.n : (d.zyklus_n ?? 0);
    }
    const totals = { pv_kwh: 0, grid_import_kwh: 0, grid_export_kwh: 0, charge_kwh: 0, discharge_kwh: 0, home_kwh: 0 };
    for (const d of dd) {
      totals.pv_kwh += d.pv_kwh;
      totals.grid_import_kwh += d.grid_import_kwh;
      totals.grid_export_kwh += d.grid_export_kwh;
      totals.charge_kwh += d.charge_kwh;
      totals.discharge_kwh += d.discharge_kwh;
      totals.home_kwh += d.home_kwh;
    }
    const r2 = (v: number) => Math.round(v * 100) / 100;
    totals.pv_kwh = r2(totals.pv_kwh);
    totals.grid_import_kwh = r2(totals.grid_import_kwh);
    totals.grid_export_kwh = r2(totals.grid_export_kwh);
    totals.charge_kwh = r2(totals.charge_kwh);
    totals.discharge_kwh = r2(totals.discharge_kwh);
    totals.home_kwh = r2(totals.home_kwh);
    const autarky = totals.home_kwh > 0 ? r2(Math.max(0, Math.min(100, (1 - totals.grid_import_kwh / totals.home_kwh) * 100))) : null;
    return {
      days: dd,
      hourly,
      totals: { ...totals, autarky_pct: autarky },
      devices: this.cfg.devices.map((d) => ({ id: d.id, label: d.label })),
      intervalMs: this.cfg.regulation.intervalMs,
      archive: this.stats.archiveInfo(),
    };
  }

  // ---- Snapshot ----------------------------------------------------------

  getCloudDefaults(): { user: string; clientId: string } | null {
    return this.cloudDefaultsFn ? this.cloudDefaultsFn() : null;
  }

  getSnapshot(): Snapshot {
    const { cfg, st } = this;
    const snap = (i: number) => {
      const dc: DeviceConfig = cfg.devices[i];
      const ds: DeviceState = st.devices[i];
      return {
        id: dc.id,
        label: dc.label,
        ip: dc.ip,
        available: ds.available,
        soc: ds.soc,
        socLimit: ds.socLimit,
        socStatus: ds.socStatus,
        serial: ds.serial,
        zenPower: ds.zenPower,
        target: st.targets[i] ?? 0,
        acMode: ds.acMode,
        outputLimit: ds.outputLimit,
        smartMode: ds.smartMode,
        gridReverse: ds.gridReverse,
        solarPower: ds.solarPower,
        acPower: deviceAcPower(ds),
        outputHomePower: ds.outputHomePower,
        gridInputPower: ds.gridInputPower,
        outputPackPower: ds.outputPackPower,
        packInputPower: ds.packInputPower,
        socSet: ds.socSet,
        packNum: ds.packNum,
        lastFull: this.stateStore?.data.lastFull[dc.id] ?? null,
        minSoc: dc.minSoc,
        maxSoc: dc.maxSoc,
        maxOutput: dc.maxOutput,
        maxInputPower: dc.maxInputPower,
        dischargeAllowed: dc.dischargeAllowed !== false,
        reverse: dc.reverse !== false,
        participates: dc.participates !== false,
        inputLimit: Number(dc.inputLimit) || 0,
        manualActive: this.isManualCharge(dc),
        manualDischargeW: Number(this.manualDischarge.get(i)) || 0,
        manualNote: (() => { const n = this.manualNote.get(i); return n && Date.now() - n.at < 600000 ? n.text : null; })(),
        capacityKwh: Number(dc.capacityKwh) > 0 ? dc.capacityKwh : (ds.repCapacity ?? 0),
        gridOffModeConfig: dc.gridOffMode,
        gridOffMode: ds.gridOffMode,
        gridOffPower: ds.gridOffPower,
        coldKick: this.coldRun.has(i),
        calibActive: this.calibRun.has(i),
        batteryless: !!ds.batteryless,
        rssi: ds.rssi ?? null,
        cellProtected: !!ds.cellProtected,
        connection: dc.transport === "mqtt" ? (dc.via === "cloud" ? "cloud" : "mqtt") : "http",
        packs: (ds.packs ?? []).map((p) => ({ sn: p.sn, soc: p.soc, minVolt: p.minVolt, maxVolt: p.maxVolt, temp: p.temp })),
      };
    };

    const devices = cfg.devices.map((_, i) => snap(i));
    const avail = st.devices.filter((d) => d.available);

    let today: Snapshot["today"] = null;
    if (this.stats) {
      const m = new Date();
      m.setHours(0, 0, 0, 0);
      today = this.stats.energy(Math.floor(m.getTime() / 1000), Math.floor(Date.now() / 1000));
    }
    const socVals = avail.map((d) => d.soc).filter((v): v is number => v !== null);
    const socAvg = socVals.length ? round1(socVals.reduce((a, v) => a + v, 0) / socVals.length) : null;

    return {
      ok: true,
      name: APP_NAME,
      version: VERSION,
      stage: "M3",
      uptime_s: Math.round((Date.now() - this.startedAt) / 1000),
      dryRun: cfg.dryRun,
      intervalMs: cfg.regulation.intervalMs,
      setpoint: cfg.regulation.setpoint,
      cycleId: st.cycleId,
      lastCycleAt: st.lastCycleAt,
      schedule: { enabled: cfg.schedule?.enabled === true, windowId: this.lastWindowId, mode: this.schedMode },
      grid: { type: cfg.grid.type, power: round1(st.gridPower), online: st.gridOnline },
      today,
      forecast: this.forecast,
      forecastError: this.forecastErr,
      weather: this.weather,
      cloud: this.cloudStatusFn ? this.cloudStatusFn() : null,
      sun: (() => {
        const t = sunTimes(new Date(), cfg.location);
        return t ? { sunrise: t.sunrise, sunset: t.sunset, lat: cfg.location?.lat, lon: cfg.location?.lon } : null;
      })(),
      totals: {
        pv: Math.round(avail.reduce((a, d) => a + devicePv(d), 0) + this.loadMon.extra().pv),
        discharge: Math.round(avail.reduce((a, d) => a + deviceDischarge(d), 0) + this.loadMon.extra().dis),
        charge: Math.round(avail.reduce((a, d) => a + (d.outputPackPower ?? 0), 0) + this.loadMon.extra().chg),
        socAvg,
        available: avail.length,
        count: cfg.devices.length,
      },
      regulation: {
        smoothedOutput: st.smoothedOutput === null ? null : round1(st.smoothedOutput),
        smoothedCharge: st.smoothedCharge === null ? null : round1(st.smoothedCharge),
        dischargeMode: st.discharge.mode,
        chargeMode: st.charge.mode,
        allMaxedLogged: st.allMaxedLogged,
        idleSkipRemaining: st.idleSkipRemaining,
      },
      devices,
      loads: this.loadMon.state(),
    };
  }

  /** Verbraucher (Shelly): Abfrage für Tests und Verlauf. */
  getLoadMonitor(): LoadMonitor { return this.loadMon; }
}
