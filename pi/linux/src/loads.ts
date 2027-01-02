// Verbraucher (Shelly): lokal lesen, Tagesenergie und Vorgänge (z. B. Ladevorgänge) mitführen.
// Nur Anzeige und Statistik, es wird nie geschaltet.
import type { LoadConfig } from "./core/types.ts";
import { readShellyLoad, readShellySource, sumReadings, type LoadReading } from "./io/shelly_load.ts";
import type { Stats } from "./store/stats.ts";

export interface LoadSession { start: number; end: number | null; kwh: number; peakW: number }

export interface LoadState {
  id: string;
  label: string;
  icon: string;
  ip: string;
  mode: "sessions" | "days";
  kind: "load" | "solar" | "battery";
  includeInHouse: boolean;
  available: boolean;
  error: string | null;
  on: boolean;
  powerW: number;
  voltage: number | null;
  currentA: number | null;
  totalKwh: number | null;
  tempC: number | null;
  /** Energie heute in kWh (Solar: erzeugt, Akku: geladen) */
  todayKwh: number;
  /** Akku: entladen heute in kWh */
  todayKwh2: number;
  peakTodayW: number;
  /** Leistung liegt über der Schwelle (lädt/läuft) */
  running: boolean;
  /** laufender Vorgang */
  session: LoadSession | null;
  /** letzter abgeschlossener Vorgang */
  lastSession: LoadSession | null;
}

interface Inner {
  state: LoadState;
  dayKey: string;
  dayStartWh: number | null;
  dayPeak: number;
  sessStart: number | null;
  sessStartWh: number;
  sessPeak: number;
  belowSince: number | null;
  lastOk: number;
  lastTick: number;
}

const ENDE_S = 300;          // so lange unter der Schwelle = Vorgang beendet (kurze Pausen beim Laden gehören dazu)
const MIN_WH = 50;           // kleinere Vorgänge sind Messrauschen und werden nicht gezählt
const AUSFALL_MS = 30000;    // so lange ohne Antwort = nicht erreichbar

function dayKey(d = new Date()): string {
  const p = (n: number) => (n < 10 ? "0" + n : String(n));
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class LoadMonitor {
  private inner = new Map<string, Inner>();
  private busy = false;
  private lastPoll = 0;

  private cfgLoads: () => LoadConfig[];
  private stats: Stats | undefined;
  private log: (m: string) => void;
  private read: (ip: string, ch: number) => Promise<LoadReading>;
  private intervalMs: number;
  private readSrc: (ip: string, ch: number) => Promise<LoadReading>;

  constructor(
    cfgLoads: () => LoadConfig[],
    stats: Stats | undefined,
    log: (m: string) => void = () => {},
    read: (ip: string, ch: number) => Promise<LoadReading> = (ip, ch) => readShellyLoad(ip, ch),
    intervalMs = 4000,
    readSrc: (ip: string, ch: number) => Promise<LoadReading> = (ip, ch) => readShellySource(ip, ch),
  ) {
    this.readSrc = readSrc;
    this.cfgLoads = cfgLoads; this.stats = stats; this.log = log; this.read = read; this.intervalMs = intervalMs;
    try { this.stats?.sessionsCloseOpen(); } catch { /* egal */ }
  }

  /** Stößt eine Abfrage an (nicht blockierend, höchstens alle intervalMs). */
  poll(now = Date.now()): void {
    if (this.busy || now - this.lastPoll < this.intervalMs) return;
    if (!this.cfgLoads().length) { this.inner.clear(); return; }
    this.lastPoll = now;
    this.busy = true;
    void this.pollOnce(now).finally(() => { this.busy = false; });
  }

  async pollOnce(now = Date.now()): Promise<void> {
    const loads = this.cfgLoads();
    const ids = new Set(loads.map((l) => l.id));
    for (const k of [...this.inner.keys()]) if (!ids.has(k)) this.inner.delete(k);
    await Promise.all(loads.map(async (lc) => {
      let it = this.inner.get(lc.id);
      if (!it) {
        it = {
          state: {
            id: lc.id, label: lc.label, icon: lc.icon, ip: lc.ip, mode: lc.mode, kind: lc.kind ?? "load", includeInHouse: lc.includeInHouse,
            available: false, error: null, on: false, powerW: 0, voltage: null, currentA: null, totalKwh: null, tempC: null,
            todayKwh: 0, todayKwh2: 0, peakTodayW: 0, running: false, session: null, lastSession: null,
          },
          dayKey: "", dayStartWh: null, dayPeak: 0, sessStart: null, sessStartWh: 0, sessPeak: 0, belowSince: null, lastOk: 0, lastTick: 0,
        };
        try { const last = this.stats?.sessions(lc.id, 1)[0]; if (last && last.end) it.state.lastSession = { start: last.start, end: last.end, kwh: last.kwh, peakW: last.peak_w }; } catch { /* egal */ }
        this.inner.set(lc.id, it);
      }
      const s = it.state;
      s.label = lc.label; s.icon = lc.icon; s.ip = lc.ip; s.mode = lc.mode; s.kind = lc.kind ?? "load"; s.includeInHouse = lc.includeInHouse;
      try {
        const isSrc = (lc.kind ?? "load") !== "load";
        const chans = lc.channels && lc.channels.length ? lc.channels : [lc.channel];
        const rd = (ch: number) => (isSrc ? this.readSrc(lc.ip, ch) : this.read(lc.ip, ch));
        const r = chans.length === 1 ? await rd(chans[0]) : sumReadings(await Promise.all(chans.map(rd)));
        if (isSrc) this.applySource(it, lc, r, now); else this.apply(it, lc, r, now);
      } catch (e) {
        s.error = e instanceof Error ? e.message : String(e);
        if (now - it.lastOk > AUSFALL_MS) { s.available = false; s.powerW = 0; s.on = false; s.running = false; }
      }
    }));
  }

  /** Solar und externer Akku: Leistung und Tagesenergie (aus der Leistung aufsummiert). */
  private applySource(it: Inner, lc: LoadConfig, r: LoadReading, now: number): void {
    const s = it.state;
    s.available = true; s.error = null; it.lastOk = now;
    s.voltage = r.voltage; s.currentA = r.currentA; s.tempC = r.tempC; s.totalKwh = null;
    let p = r.powerW;
    if (lc.kind === "solar") p = Math.abs(p);
    else if (lc.invert) p = -p;
    p = Math.round(p * 10) / 10;
    s.powerW = p; s.on = Math.abs(p) >= 1; s.running = Math.abs(p) >= lc.minW;
    const dk = dayKey(new Date(now));
    if (it.dayKey !== dk) { it.dayKey = dk; it.dayPeak = 0; }
    it.dayPeak = Math.max(it.dayPeak, Math.abs(p));
    if (it.lastTick > 0) {
      const h = Math.min(now - it.lastTick, 15000) / 3.6e6;
      const a = lc.kind === "solar" ? Math.max(0, p) * h : Math.max(0, p) * h;
      const b = lc.kind === "battery" ? Math.max(0, -p) * h : 0;
      try { this.stats?.sourceAdd(dk, lc.id, a, b, Math.abs(p)); } catch { /* egal */ }
    }
    it.lastTick = now;
    try {
      const row = this.stats?.sourceDaily(dk, dk, lc.id)[0];
      if (row) { s.todayKwh = row.kwh; s.todayKwh2 = row.kwh2; s.peakTodayW = row.peak_w; }
    } catch { /* egal */ }
  }

  /** Summe der externen Quellen für die Energiebilanz (W). */
  extra(): { pv: number; chg: number; dis: number } {
    const o = { pv: 0, chg: 0, dis: 0 };
    for (const s of this.state()) {
      if (!s.available) continue;
      if (s.kind === "solar") o.pv += Math.max(0, s.powerW);
      else if (s.kind === "battery") { if (s.powerW >= 0) o.chg += s.powerW; else o.dis += -s.powerW; }
    }
    return o;
  }

  private apply(it: Inner, lc: LoadConfig, r: LoadReading, now: number): void {
    const s = it.state;
    s.available = true; s.error = null; it.lastOk = now;
    s.on = r.on; s.powerW = Math.max(0, Math.round(r.powerW * 10) / 10);
    s.voltage = r.voltage; s.currentA = r.currentA; s.tempC = r.tempC;
    s.totalKwh = r.totalWh === null ? null : Math.round(r.totalWh) / 1000;
    s.running = s.powerW >= lc.minW;
    // Tagesenergie aus dem Zählerstand des Geräts
    const dk = dayKey(new Date(now));
    if (r.totalWh !== null) {
      if (it.dayKey !== dk || it.dayStartWh === null) { it.dayKey = dk; it.dayStartWh = r.totalWh; it.dayPeak = 0; }
      if (r.totalWh < it.dayStartWh) it.dayStartWh = r.totalWh;
      it.dayPeak = Math.max(it.dayPeak, s.powerW);
      try { this.stats?.loadTick(dk, lc.id, r.totalWh, s.powerW); } catch { /* egal */ }
      s.todayKwh = Math.round(Math.max(0, r.totalWh - it.dayStartWh)) / 1000;
      s.peakTodayW = Math.round(it.dayPeak);
      try {
        const row = this.stats?.loadDaily(dk, dk, lc.id)[0];
        if (row) { s.todayKwh = row.kwh; s.peakTodayW = Math.max(s.peakTodayW, row.peak_w); }
      } catch { /* egal */ }
    }
    // Vorgänge
    const ts = Math.floor(now / 1000);
    if (s.running) {
      it.belowSince = null;
      if (it.sessStart === null) {
        it.sessStart = ts; it.sessStartWh = r.totalWh ?? 0; it.sessPeak = 0;
        try { this.stats?.sessionStart(lc.id, ts); } catch { /* egal */ }
      }
    }
    if (it.sessStart !== null) {
      it.sessPeak = Math.max(it.sessPeak, s.powerW);
      const wh = r.totalWh !== null ? Math.max(0, r.totalWh - it.sessStartWh) : 0;
      if (!s.running) {
        if (it.belowSince === null) it.belowSince = now;
        if (now - it.belowSince >= ENDE_S * 1000) {
          const done: LoadSession = { start: it.sessStart, end: Math.floor(it.belowSince / 1000), kwh: Math.round(wh) / 1000, peakW: Math.round(it.sessPeak) };
          const small = wh < MIN_WH;
          try {
            if (small) this.stats?.sessionDrop(lc.id, it.sessStart);
            else this.stats?.sessionUpdate(lc.id, it.sessStart, wh, it.sessPeak, done.end ?? ts, true);
          } catch { /* egal */ }
          if (!small) { s.lastSession = done; this.log(`${lc.label}: Vorgang beendet (${done.kwh.toFixed(2)} kWh)`); }
          s.session = null; it.sessStart = null; it.belowSince = null;
          return;
        }
      }
      try { this.stats?.sessionUpdate(lc.id, it.sessStart, wh, it.sessPeak, ts, false); } catch { /* egal */ }
      s.session = { start: it.sessStart, end: null, kwh: Math.round(wh) / 1000, peakW: Math.round(it.sessPeak) };
    }
  }

  state(): LoadState[] {
    return this.cfgLoads().map((lc) => this.inner.get(lc.id)?.state).filter((x): x is LoadState => !!x);
  }

  /** Leistung je Verbraucher (für die Statistik). */
  powers(): Record<string, number> {
    const o: Record<string, number> = {};
    for (const s of this.state()) if (s.available) o[s.id] = Math.round(s.powerW);
    return o;
  }

  /** Leistung der Verbraucher, die NICHT im Hausverbrauch mitgezählt werden sollen. */
  excludedW(): number {
    return this.state().reduce((a, s) => a + (s.available && s.kind === "load" && !s.includeInHouse ? s.powerW : 0), 0);
  }
}
