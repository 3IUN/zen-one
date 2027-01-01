import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface SampleInput {
  ts: number; // Unix-Sekunden
  grid: number;
  pv: number;
  dis: number;
  chg: number;
  home: number;
  soc: number | null;
  /** gültiger Sollwert (Regelziel) in W — für die Regelgüte */
  setpoint?: number | null;
  /** Dauer des Regelzyklus in ms (null = ausgesetzt/Sparmodus) */
  cycleMs?: number | null;
  /** Leistung je Gerät (Index): Entladen / Laden in W */
  devDis?: number[] | null;
  devChg?: number[] | null;
  /** Ladestand je Gerät (Index) in % (analog devDis/devChg) */
  devSoc?: (number | null)[] | null;
  /** Leistung je Verbraucher (Kennung → W) */
  loads?: Record<string, number> | null;
}

export interface StatsBucket {
  ts: number;
  grid: number;
  pv: number;
  dis: number;
  chg: number;
  home: number;
  soc: number | null;
  setpoint: number | null;
  n: number;
}

export interface DaySummary {
  date: string;
  pv_kwh: number;
  grid_import_kwh: number;
  grid_export_kwh: number;
  charge_kwh: number;
  discharge_kwh: number;
  home_kwh: number;
  soc_min: number | null;
  soc_max: number | null;
  autarky_pct: number | null;
  samples: number;
  regel_im_band_pct?: number | null;
  regel_median_abw_w?: number | null;
  regel_versatz_w?: number | null;
  /** Stellbefehle je Geräte-ID an diesem Tag */
  stellbefehle?: Record<string, number>;
  /** Störungen an diesem Tag (wie im Vorbild-Bericht) */
  stoerungen?: { nicht_erreichbar: number; takt_uebersprungen: number; watchdog: number };
  /** Zyklusdauer (ms): Mittel und Maximum */
  zyklus_avg_ms?: number | null;
  zyklus_max_ms?: number | null;
  zyklus_n?: number;
}

export interface RegelgueteDay {
  date: string;
  /** Anteil der Takte im ±20-W-Band um den Sollwert (%) */
  in_band_pct: number | null;
  /** Median der absoluten Abweichung (W) */
  median_abw_w: number | null;
  /** Median der gerichteten Abweichung Netz − Soll (W) */
  versatz_w: number | null;
  takte: number;
}

export interface HourProfile {
  hour: number;
  grid: number;
  pv: number;
  discharge: number;
  charge: number;
  home: number;
  n: number;
}

function pad2(n: number): number {
  return n < 10 ? "0" + n : n;
}

export interface EnergyTotals {
  pv_kwh: number;
  grid_import_kwh: number;
  grid_export_kwh: number;
  charge_kwh: number;
  discharge_kwh: number;
  home_kwh: number;
}

function r2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Historie in SQLite (node:sqlite, keine externen Abhängigkeiten). */
export class Stats {
  private db: DatabaseSync;
  private ins: ReturnType<DatabaseSync["prepare"]>;
  private wr: ReturnType<DatabaseSync["prepare"]>;
  private ev: ReturnType<DatabaseSync["prepare"]>;

  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.db.exec(`CREATE TABLE IF NOT EXISTS samples (
      ts INTEGER PRIMARY KEY,
      grid REAL NOT NULL, pv REAL NOT NULL, dis REAL NOT NULL, chg REAL NOT NULL,
      home REAL NOT NULL, soc REAL, setpoint REAL
    )`);
    // Migration für bestehende DBs: Spalte setpoint nachrüsten
    const cols = this.db.prepare("PRAGMA table_info(samples)").all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === "setpoint")) {
      this.db.exec("ALTER TABLE samples ADD COLUMN setpoint REAL");
    }
    if (!cols.some((c) => c.name === "cycle_ms")) {
      this.db.exec("ALTER TABLE samples ADD COLUMN cycle_ms REAL");
    }
    if (!cols.some((c) => c.name === "dev_dis")) this.db.exec("ALTER TABLE samples ADD COLUMN dev_dis TEXT");
    if (!cols.some((c) => c.name === "dev_chg")) this.db.exec("ALTER TABLE samples ADD COLUMN dev_chg TEXT");
    if (!cols.some((c) => c.name === "dev_soc")) this.db.exec("ALTER TABLE samples ADD COLUMN dev_soc TEXT");
    if (!cols.some((c) => c.name === "loads")) this.db.exec("ALTER TABLE samples ADD COLUMN loads TEXT");
    this.ins = this.db.prepare(
      "INSERT OR REPLACE INTO samples(ts, grid, pv, dis, chg, home, soc, setpoint, cycle_ms, dev_dis, dev_chg, dev_soc, loads) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    // Verbraucher: Tagesenergie (aus dem Zählerstand des Geräts) und einzelne Vorgänge (z. B. Ladevorgänge)
    this.db.exec(`CREATE TABLE IF NOT EXISTS load_daily (
      date TEXT NOT NULL, id TEXT NOT NULL, start_wh REAL NOT NULL, end_wh REAL NOT NULL, peak_w REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (date, id)
    )`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS source_daily (date TEXT NOT NULL, id TEXT NOT NULL, a_wh REAL NOT NULL DEFAULT 0, b_wh REAL NOT NULL DEFAULT 0, peak_w REAL NOT NULL DEFAULT 0, PRIMARY KEY(date, id))`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS load_removed (id TEXT PRIMARY KEY, since INTEGER NOT NULL)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS load_sessions (
      id TEXT NOT NULL, start_ts INTEGER NOT NULL, end_ts INTEGER, wh REAL NOT NULL DEFAULT 0, peak_w REAL NOT NULL DEFAULT 0, open INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (id, start_ts)
    )`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS device_writes (
      ts INTEGER NOT NULL,
      device TEXT NOT NULL
    )`);
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_writes_ts ON device_writes(ts)");
    this.db.exec(`CREATE TABLE IF NOT EXISTS events (
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      device TEXT
    )`);
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts)");
    this.wr = this.db.prepare("INSERT INTO device_writes(ts, device) VALUES (?, ?)");
    this.ev = this.db.prepare("INSERT INTO events(ts, kind, device) VALUES (?, ?, ?)");
    this.db.exec(`CREATE TABLE IF NOT EXISTS daily_summary (
      date TEXT PRIMARY KEY,
      pv_kwh REAL, grid_import_kwh REAL, grid_export_kwh REAL, charge_kwh REAL, discharge_kwh REAL,
      home_kwh REAL, soc_min REAL, soc_max REAL, autarky_pct REAL, samples INTEGER,
      regel_im_band_pct REAL, regel_median_abw_w REAL, regel_versatz_w REAL
    )`);
    // Migration: Zyklusdauer-Spalten im Tagesarchiv nachrüsten
    const dc = this.db.prepare("PRAGMA table_info(daily_summary)").all() as Array<{ name?: string }>;
    if (!dc.some((c) => c.name === "zyklus_avg_ms")) this.db.exec("ALTER TABLE daily_summary ADD COLUMN zyklus_avg_ms REAL");
    if (!dc.some((c) => c.name === "zyklus_max_ms")) this.db.exec("ALTER TABLE daily_summary ADD COLUMN zyklus_max_ms REAL");
    if (!dc.some((c) => c.name === "zyklus_n")) this.db.exec("ALTER TABLE daily_summary ADD COLUMN zyklus_n INTEGER");
  }

  add(s: SampleInput): void {
    this.ins.run(
      Math.round(s.ts),
      s.grid,
      s.pv,
      s.dis,
      s.chg,
      s.home,
      s.soc,
      s.setpoint ?? null,
      s.cycleMs ?? null,
      Array.isArray(s.devDis) ? JSON.stringify(s.devDis) : null,
      Array.isArray(s.devChg) ? JSON.stringify(s.devChg) : null,
      Array.isArray(s.devSoc) ? JSON.stringify(s.devSoc) : null,
      s.loads && Object.keys(s.loads).length ? JSON.stringify(s.loads) : null,
    );
  }

  /** Erfolgreichen Stellbefehl („Leistung gesetzt“) zählen. */
  addWrite(tsSec: number, deviceId: string): void {
    this.wr.run(Math.round(tsSec), deviceId);
  }

  /** Störungs-Event zählen (nicht_erreichbar | takt_uebersprungen | watchdog). */
  addEvent(tsSec: number, kind: string, deviceId?: string | null): void {
    this.ev.run(Math.round(tsSec), kind, deviceId ?? null);
  }

  /**
   * Zusatz-Auswertungen je Tag (lokale Zeit):
   * Stellbefehle je Gerät, Störungen, Zyklusdauer (Mittel/Maximum).
   */
  reportExtras(
    fromSec: number,
    toSec: number,
  ): {
    writes: Record<string, Record<string, number>>;
    events: Record<string, { nicht_erreichbar: number; takt_uebersprungen: number; watchdog: number }>;
    cycles: Record<string, { n: number; avg_ms: number; max_ms: number }>;
  } {
    const from = Math.round(fromSec);
    const to = Math.round(toSec);
    const dayKey = (ts: number): string => {
      const d = new Date(ts * 1000);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };
    const writes: Record<string, Record<string, number>> = {};
    for (const r of this.db
      .prepare("SELECT ts, device FROM device_writes WHERE ts >= ? AND ts < ?")
      .all(from, to) as Array<{ ts: number; device: string }>) {
      const k = dayKey(r.ts);
      const m = writes[k] ?? (writes[k] = {});
      m[r.device] = (m[r.device] ?? 0) + 1;
    }
    const events: Record<string, { nicht_erreichbar: number; takt_uebersprungen: number; watchdog: number }> = {};
    for (const r of this.db
      .prepare("SELECT ts, kind FROM events WHERE ts >= ? AND ts < ?")
      .all(from, to) as Array<{ ts: number; kind: string }>) {
      const k = dayKey(r.ts);
      const e = events[k] ?? (events[k] = { nicht_erreichbar: 0, takt_uebersprungen: 0, watchdog: 0 });
      if (r.kind === "nicht_erreichbar" || r.kind === "takt_uebersprungen" || r.kind === "watchdog") e[r.kind] += 1;
    }
    const cycles: Record<string, { n: number; avg_ms: number; max_ms: number }> = {};
    for (const r of this.db
      .prepare("SELECT ts, cycle_ms FROM samples WHERE ts >= ? AND ts < ? AND cycle_ms IS NOT NULL")
      .all(from, to) as Array<{ ts: number; cycle_ms: number }>) {
      const k = dayKey(r.ts);
      const c = cycles[k] ?? (cycles[k] = { n: 0, avg_ms: 0, max_ms: 0 });
      c.n += 1;
      c.avg_ms += Number(r.cycle_ms);
      c.max_ms = Math.max(c.max_ms, Number(r.cycle_ms));
    }
    for (const c of Object.values(cycles)) c.avg_ms = c.avg_ms / c.n;
    return { writes, events, cycles };
  }

  /** Zeitreihe: Mittelwerte je Bucket (bucketSec) im Zeitraum [fromSec, toSec). */
  query(fromSec: number, toSec: number, bucketSec: number): StatsBucket[] {
    const bucket = Math.max(1, Math.round(bucketSec));
    const rows = this.db
      .prepare(
        `SELECT CAST(ts / ? AS INTEGER) * ? AS b, AVG(grid) AS grid, AVG(pv) AS pv, AVG(dis) AS dis, AVG(chg) AS chg,
                AVG(home) AS home, AVG(soc) AS soc, AVG(setpoint) AS setpoint, COUNT(*) AS n
         FROM samples WHERE ts >= ? AND ts < ? GROUP BY b ORDER BY b`,
      )
      .all(bucket, bucket, Math.round(fromSec), Math.round(toSec)) as Array<Record<string, number | null>>;
    return rows.map((r) => ({
      ts: Number(r.b),
      grid: r2(Number(r.grid ?? 0)),
      pv: r2(Number(r.pv ?? 0)),
      dis: r2(Number(r.dis ?? 0)),
      chg: r2(Number(r.chg ?? 0)),
      home: r2(Number(r.home ?? 0)),
      soc: r.soc === null || r.soc === undefined ? null : r2(Number(r.soc)),
      setpoint: r.setpoint === null || r.setpoint === undefined ? null : r2(Number(r.setpoint)),
      n: Number(r.n ?? 0),
    }));
  }

  // ---- Verbraucher (Shelly) -------------------------------------------------

  /** Zählerstand des Tages fortschreiben (Energie heute = Ende − Start). */
  loadTick(date: string, id: string, totalWh: number, powerW: number): void {
    const row = this.db.prepare("SELECT start_wh, end_wh, peak_w FROM load_daily WHERE date = ? AND id = ?").get(date, id) as
      | { start_wh: number; end_wh: number; peak_w: number }
      | undefined;
    if (!row) {
      this.db.prepare("INSERT INTO load_daily(date, id, start_wh, end_wh, peak_w) VALUES (?, ?, ?, ?, ?)").run(date, id, totalWh, totalWh, Math.max(0, powerW));
      return;
    }
    // Zähler zurückgesetzt (Neustart/Reset des Geräts): neu ansetzen
    const start = totalWh < row.start_wh ? totalWh : row.start_wh;
    this.db
      .prepare("UPDATE load_daily SET start_wh = ?, end_wh = ?, peak_w = ? WHERE date = ? AND id = ?")
      .run(start, Math.max(totalWh, start), Math.max(row.peak_w, powerW), date, id);
  }

  /** Erzeuger/Speicher: Energie des Tages fortschreiben (a = Erzeugung bzw. Laden, b = Entladen), in Wh. */
  sourceAdd(date: string, id: string, aWh: number, bWh: number, peakW: number): void {
    this.db
      .prepare(
        `INSERT INTO source_daily(date, id, a_wh, b_wh, peak_w) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(date, id) DO UPDATE SET a_wh = a_wh + excluded.a_wh, b_wh = b_wh + excluded.b_wh, peak_w = MAX(peak_w, excluded.peak_w)`,
      )
      .run(date, id, Math.max(0, aWh), Math.max(0, bWh), Math.max(0, peakW));
  }

  sourceDaily(fromDate: string, toDate: string, id?: string): Array<{ date: string; id: string; kwh: number; kwh2: number; peak_w: number }> {
    const rows = this.db
      .prepare(`SELECT date, id, a_wh, b_wh, peak_w FROM source_daily WHERE date >= ? AND date <= ? ${id ? "AND id = ?" : ""} ORDER BY date, id`)
      .all(...(id ? [fromDate, toDate, id] : [fromDate, toDate])) as Array<{ date: string; id: string; a_wh: number; b_wh: number; peak_w: number }>;
    return rows.map((r) => ({ date: String(r.date), id: String(r.id), kwh: r2(Number(r.a_wh) / 1000), kwh2: r2(Number(r.b_wh) / 1000), peak_w: Math.round(Number(r.peak_w)) }));
  }

  loadDaily(fromDate: string, toDate: string, id?: string): Array<{ date: string; id: string; kwh: number; peak_w: number }> {
    const rows = this.db
      .prepare(
        `SELECT date, id, end_wh - start_wh AS wh, peak_w FROM load_daily WHERE date >= ? AND date <= ? ${id ? "AND id = ?" : ""} ORDER BY date, id`,
      )
      .all(...(id ? [fromDate, toDate, id] : [fromDate, toDate])) as Array<{ date: string; id: string; wh: number; peak_w: number }>;
    return rows.map((r) => ({ date: String(r.date), id: String(r.id), kwh: r2(Math.max(0, Number(r.wh)) / 1000), peak_w: Math.round(Number(r.peak_w)) }));
  }

  /**
   * Daten von Verbrauchern, die nicht mehr in der Konfiguration stehen, nach `days` Tagen löschen.
   * Steht ein Verbraucher wieder in der Konfiguration, beginnt die Frist von vorn.
   */
  pruneLoads(activeIds: string[], nowSec: number, days = 30): string[] {
    const active = new Set(activeIds);
    const known = new Set<string>();
    for (const t of ["load_daily", "load_sessions", "source_daily"]) {
      for (const r of this.db.prepare(`SELECT DISTINCT id FROM ${t}`).all() as Array<{ id: string }>) known.add(String(r.id));
    }
    for (const r of this.db.prepare("SELECT id FROM load_removed").all() as Array<{ id: string }>) known.add(String(r.id));
    const deleted: string[] = [];
    for (const id of known) {
      if (active.has(id)) { this.db.prepare("DELETE FROM load_removed WHERE id = ?").run(id); continue; }
      const row = this.db.prepare("SELECT since FROM load_removed WHERE id = ?").get(id) as { since: number } | undefined;
      if (!row) { this.db.prepare("INSERT INTO load_removed(id, since) VALUES (?, ?)").run(id, Math.round(nowSec)); continue; }
      if (nowSec - row.since >= days * 86400) {
        this.db.prepare("DELETE FROM load_daily WHERE id = ?").run(id);
        this.db.prepare("DELETE FROM load_sessions WHERE id = ?").run(id);
        this.db.prepare("DELETE FROM source_daily WHERE id = ?").run(id);
        this.db.prepare("DELETE FROM load_removed WHERE id = ?").run(id);
        deleted.push(id);
      }
    }
    return deleted;
  }

  /** Vorgang starten (z. B. Ladevorgang). */
  sessionStart(id: string, startTs: number): void {
    this.db.prepare("INSERT OR IGNORE INTO load_sessions(id, start_ts, end_ts, wh, peak_w) VALUES (?, ?, NULL, 0, 0)").run(id, Math.round(startTs));
  }

  /** Vorgang fortschreiben (wh = Energie seit Beginn, ts = letzte Meldung); done = beendet. */
  sessionUpdate(id: string, startTs: number, wh: number, peakW: number, ts: number, done: boolean): void {
    this.db
      .prepare("UPDATE load_sessions SET wh = ?, peak_w = ?, end_ts = ?, open = ? WHERE id = ? AND start_ts = ?")
      .run(Math.max(0, wh), Math.max(0, peakW), Math.round(ts), done ? 0 : 1, id, Math.round(startTs));
  }

  /** Beim Start offene Vorgänge abschließen (Dienst war aus). */
  sessionsCloseOpen(): void {
    this.db.prepare("UPDATE load_sessions SET open = 0 WHERE open = 1").run();
  }

  /** Winzige Vorgänge (Messrauschen) wieder löschen. */
  sessionDrop(id: string, startTs: number): void {
    this.db.prepare("DELETE FROM load_sessions WHERE id = ? AND start_ts = ?").run(id, Math.round(startTs));
  }

  /** Abgeschlossene Vorgänge im Zeitraum (nach Beginn), älteste zuerst. */
  sessionsBetween(id: string, fromTs: number, toTs: number): Array<{ start: number; end: number; kwh: number; peak_w: number }> {
    const rows = this.db
      .prepare("SELECT start_ts, end_ts, wh, peak_w FROM load_sessions WHERE id = ? AND open = 0 AND start_ts >= ? AND start_ts < ? ORDER BY start_ts")
      .all(id, Math.round(fromTs), Math.round(toTs)) as Array<{ start_ts: number; end_ts: number | null; wh: number; peak_w: number }>;
    return rows.map((r) => ({ start: Number(r.start_ts), end: Number(r.end_ts ?? r.start_ts), kwh: r2(Math.max(0, Number(r.wh)) / 1000), peak_w: Math.round(Number(r.peak_w)) }));
  }

  /** Anzahl, Energie gesamt und Durchschnitt der abgeschlossenen Vorgänge (ab sinceTs, 0 = alle). */
  sessionSummary(id: string, sinceTs = 0): { count: number; total_kwh: number; avg_kwh: number } {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(wh), 0) AS wh FROM load_sessions WHERE id = ? AND open = 0 AND start_ts >= ?")
      .get(id, Math.round(sinceTs)) as { n: number; wh: number };
    const n = Number(r.n);
    const total = Number(r.wh) / 1000;
    return { count: n, total_kwh: r2(total), avg_kwh: n ? r2(total / n) : 0 };
  }

  sessions(id: string, limit = 10): Array<{ start: number; end: number | null; kwh: number; peak_w: number }> {
    const rows = this.db
      .prepare("SELECT start_ts, end_ts, wh, peak_w, open FROM load_sessions WHERE id = ? ORDER BY start_ts DESC LIMIT ?")
      .all(id, Math.max(1, Math.round(limit))) as Array<{ start_ts: number; end_ts: number | null; wh: number; peak_w: number; open: number }>;
    return rows.map((r) => ({
      start: Number(r.start_ts),
      end: r.open ? null : r.end_ts === null ? null : Number(r.end_ts),
      kwh: r2(Math.max(0, Number(r.wh)) / 1000),
      peak_w: Math.round(Number(r.peak_w)),
    }));
  }

  /** Leistung EINES Verbrauchers (Kennung) in Buckets (W). */
  queryLoad(fromSec: number, toSec: number, bucketSec: number, id: string): Array<{ ts: number; w: number }> {
    const bucket = Math.max(1, Math.round(bucketSec));
    const rows = this.db
      .prepare(
        `SELECT CAST(ts / $b AS INTEGER) * $b AS b, AVG(CAST(json_extract(loads, $p) AS REAL)) AS w
         FROM samples WHERE ts >= $f AND ts < $t AND loads IS NOT NULL GROUP BY b ORDER BY b`,
      )
      .all({ b: bucket, p: `$."${id.replace(/[^a-zA-Z0-9_-]/g, "")}"`, f: Math.round(fromSec), t: Math.round(toSec) }) as Array<Record<string, number | null>>;
    return rows.map((r) => ({ ts: Number(r.b), w: r2(Number(r.w ?? 0)) }));
  }

  /** Leistung EINES Geräts (Index) in Buckets: Entladen/Laden in W. */
  queryDevice(fromSec: number, toSec: number, bucketSec: number, idx: number): Array<{ ts: number; dis: number; chg: number }> {
    const bucket = Math.max(1, Math.round(bucketSec));
    const i = Math.max(0, Math.round(idx));
    const rows = this.db
      .prepare(
        `SELECT CAST(ts / $b AS INTEGER) * $b AS b,
                AVG(CAST(json_extract(dev_dis, $p) AS REAL)) AS dis,
                AVG(CAST(json_extract(dev_chg, $p) AS REAL)) AS chg
         FROM samples WHERE ts >= $f AND ts < $t AND dev_dis IS NOT NULL GROUP BY b ORDER BY b`,
      )
      .all({ b: bucket, p: `$[${i}]`, f: Math.round(fromSec), t: Math.round(toSec) }) as Array<Record<string, number | null>>;
    return rows.map((r) => ({ ts: Number(r.b), dis: r2(Number(r.dis ?? 0)), chg: r2(Number(r.chg ?? 0)) }));
  }

  /** Ladestand EINES Geräts (Index) in Buckets: in %.*/
  queryDevSoc(fromSec: number, toSec: number, bucketSec: number, idx: number): Array<{ ts: number; soc: number | null }> {
    const bucket = Math.max(1, Math.round(bucketSec));
    const i = Math.max(0, Math.round(idx));
    const rows = this.db
      .prepare(
        `SELECT CAST(ts / $b AS INTEGER) * $b AS b,
                AVG(CAST(json_extract(dev_soc, $p) AS REAL)) AS soc
         FROM samples WHERE ts >= $f AND ts < $t AND dev_soc IS NOT NULL GROUP BY b ORDER BY b`,
      )
      .all({ b: bucket, p: `$[${i}]`, f: Math.round(fromSec), t: Math.round(toSec) }) as Array<Record<string, number | null>>;
    return rows.map((r) => ({ ts: Number(r.b), soc: r.soc === null || r.soc === undefined ? null : r2(Number(r.soc)) }));
  }

  /** Ladestand je Gerät pro Tag (min/max) aus dev_soc. Rückgabe: Map date -> { [deviceId]: {min,max} } */
  dailyDevSoc(fromSec: number, toSec: number, deviceCount: number): Record<string, Record<string, { min: number | null; max: number | null }>> {
    const from = Math.round(fromSec);
    const to = Math.round(toSec);
    const out: Record<string, Record<string, { min: number | null; max: number | null }>> = {};
    const rows = this.db
      .prepare("SELECT ts, dev_soc FROM samples WHERE ts >= ? AND ts < ? AND dev_soc IS NOT NULL ORDER BY ts")
      .all(from, to) as Array<{ ts: number; dev_soc: string }>;
    for (const r of rows) {
      let arr: (number | null)[];
      try { arr = JSON.parse(r.dev_soc); } catch { continue; }
      if (!Array.isArray(arr)) continue;
      const d = new Date(r.ts * 1000);
      const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      const day = out[key] ?? (out[key] = {});
      for (let i = 0; i < deviceCount; i++) {
        const v = arr[i];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        const rec = day[String(i)] ?? (day[String(i)] = { min: null, max: null });
        if (rec.min === null || v < rec.min) rec.min = v;
        if (rec.max === null || v > rec.max) rec.max = Math.round(v);
      }
    }
    return out;
  }

  /** Energie über den Zeitraum (Integration der 60-s-Mittelwerte). */
  energy(fromSec: number, toSec: number): EnergyTotals {
    const buckets = this.query(fromSec, toSec, 60);
    let pv = 0, gi = 0, ge = 0, chg = 0, dis = 0, home = 0;
    for (const b of buckets) {
      const h = 60 / 3600 / 1000; // 1 Minute in Stunden, W → kW
      pv += Math.max(0, b.pv) * h;
      gi += Math.max(0, b.grid) * h;
      ge += Math.max(0, -b.grid) * h;
      chg += Math.max(0, b.chg) * h;
      dis += Math.max(0, b.dis) * h;
      home += Math.max(0, b.home) * h;
    }
    return {
      pv_kwh: r2(pv),
      grid_import_kwh: r2(gi),
      grid_export_kwh: r2(ge),
      charge_kwh: r2(chg),
      discharge_kwh: r2(dis),
      home_kwh: r2(home),
    };
  }

  /** Tageswerte (lokale Zeit): Energie je Tag, SOC-Spanne, Autarkie. */
  daily(fromSec: number, toSec: number): DaySummary[] {
    const buckets = this.query(fromSec, toSec, 60);
    const map = new Map<string, DaySummary>();
    const h = 60 / 3600 / 1000;
    for (const b of buckets) {
      const d = new Date(b.ts * 1000);
      const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      let e = map.get(key);
      if (!e) {
        e = {
          date: key,
          pv_kwh: 0,
          grid_import_kwh: 0,
          grid_export_kwh: 0,
          charge_kwh: 0,
          discharge_kwh: 0,
          home_kwh: 0,
          soc_min: null,
          soc_max: null,
          autarky_pct: null,
          samples: 0,
        };
        map.set(key, e);
      }
      e.pv_kwh += Math.max(0, b.pv) * h;
      e.grid_import_kwh += Math.max(0, b.grid) * h;
      e.grid_export_kwh += Math.max(0, -b.grid) * h;
      e.charge_kwh += Math.max(0, b.chg) * h;
      e.discharge_kwh += Math.max(0, b.dis) * h;
      e.home_kwh += Math.max(0, b.home) * h;
      if (b.soc !== null) {
        e.soc_min = e.soc_min === null ? b.soc : Math.min(e.soc_min, b.soc);
        e.soc_max = e.soc_max === null ? b.soc : Math.max(e.soc_max, b.soc);
      }
      e.samples += b.n;
    }
    // archivierte Tageswerte (nach Aufräumen der Rohdaten) ergänzen
    const dk = (t: number) => {
      const d = new Date(t * 1000);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };
    const stored = this.db
      .prepare("SELECT * FROM daily_summary WHERE date >= ? AND date <= ?")
      .all(dk(fromSec), dk(toSec)) as Array<Record<string, unknown>>;
    for (const r of stored) {
      const key = String(r.date);
      if (map.has(key)) continue;
      map.set(key, {
        date: key,
        pv_kwh: Number(r.pv_kwh ?? 0),
        grid_import_kwh: Number(r.grid_import_kwh ?? 0),
        grid_export_kwh: Number(r.grid_export_kwh ?? 0),
        charge_kwh: Number(r.charge_kwh ?? 0),
        discharge_kwh: Number(r.discharge_kwh ?? 0),
        home_kwh: Number(r.home_kwh ?? 0),
        soc_min: r.soc_min === null || r.soc_min === undefined ? null : Number(r.soc_min),
        soc_max: r.soc_max === null || r.soc_max === undefined ? null : Number(r.soc_max),
        autarky_pct: r.autarky_pct === null || r.autarky_pct === undefined ? null : Number(r.autarky_pct),
        samples: Number(r.samples ?? 0),
        regel_im_band_pct: r.regel_im_band_pct === null || r.regel_im_band_pct === undefined ? null : Number(r.regel_im_band_pct),
        regel_median_abw_w: r.regel_median_abw_w === null || r.regel_median_abw_w === undefined ? null : Number(r.regel_median_abw_w),
        regel_versatz_w: r.regel_versatz_w === null || r.regel_versatz_w === undefined ? null : Number(r.regel_versatz_w),
        zyklus_avg_ms: r.zyklus_avg_ms === null || r.zyklus_avg_ms === undefined ? null : Number(r.zyklus_avg_ms),
        zyklus_max_ms: r.zyklus_max_ms === null || r.zyklus_max_ms === undefined ? null : Number(r.zyklus_max_ms),
        zyklus_n: Number(r.zyklus_n ?? 0),
      });
    }

    const out = [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    for (const e of out) {
      e.pv_kwh = r2(e.pv_kwh);
      e.grid_import_kwh = r2(e.grid_import_kwh);
      e.grid_export_kwh = r2(e.grid_export_kwh);
      e.charge_kwh = r2(e.charge_kwh);
      e.discharge_kwh = r2(e.discharge_kwh);
      e.home_kwh = r2(e.home_kwh);
      e.soc_min = e.soc_min === null ? null : r2(e.soc_min);
      e.soc_max = e.soc_max === null ? null : r2(e.soc_max);
      e.autarky_pct = e.home_kwh > 0 ? r2(Math.max(0, Math.min(100, (1 - e.grid_import_kwh / e.home_kwh) * 100))) : null;
    }
    return out;
  }

  /**
   * Regelgüte je Tag — wie im Vorbild-Bericht: nur Takte, in denen der Speicher
   * tatsächlich regelt (15 W < Ist < Grenze; Grenze = Σ maxOutput − 20 W, Standard 1580 W), Abweichung = Netz − Sollwert.
   */
  regelguete(fromSec: number, toSec: number, limitW = 1580): RegelgueteDay[] {
    const rows = this.db
      .prepare(
        `SELECT ts, grid, setpoint FROM samples
         WHERE ts >= ? AND ts < ? AND setpoint IS NOT NULL
           AND (dis + chg) > 15 AND (dis + chg) < ?`,
      )
      .all(Math.round(fromSec), Math.round(toSec), limitW) as Array<{ ts: number; grid: number; setpoint: number }>;
    const byDay = new Map<string, { devs: number[]; inBand: number }>();
    for (const r of rows) {
      const d = new Date(r.ts * 1000);
      const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      let e = byDay.get(key);
      if (!e) {
        e = { devs: [], inBand: 0 };
        byDay.set(key, e);
      }
      const dev = Number(r.grid) - Number(r.setpoint);
      e.devs.push(dev);
      if (Math.abs(dev) <= 20) e.inBand++;
    }
    const med = (arr: number[]): number => {
      const a = arr.slice().sort((x, y) => x - y);
      const m = Math.floor(a.length / 2);
      return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    };
    const out: RegelgueteDay[] = [];
    for (const [date, e] of byDay) {
      const abs = e.devs.map((v) => Math.abs(v));
      out.push({
        date,
        in_band_pct: e.devs.length ? r2((e.inBand / e.devs.length) * 100) : null,
        median_abw_w: e.devs.length ? r2(med(abs)) : null,
        versatz_w: e.devs.length ? r2(med(e.devs)) : null,
        takte: e.devs.length,
      });
    }
    out.sort((a, b) => (a.date < b.date ? -1 : 1));
    return out;
  }

  /** Typischer Tagesverlauf: Mittelwerte je Uhrzeit-Stunde über den Zeitraum. */
  hourly(fromSec: number, toSec: number): HourProfile[] {
    const buckets = this.query(fromSec, toSec, 60);
    const acc = Array.from({ length: 24 }, (_, hour) => ({ hour, grid: 0, pv: 0, dis: 0, chg: 0, home: 0, n: 0 }));
    for (const b of buckets) {
      const hh = new Date(b.ts * 1000).getHours();
      const a = acc[hh];
      a.grid += b.grid;
      a.pv += b.pv;
      a.dis += b.dis;
      a.chg += b.chg;
      a.home += b.home;
      a.n += 1;
    }
    return acc.map((a) => ({
      hour: a.hour,
      grid: a.n ? r2(a.grid / a.n) : 0,
      pv: a.n ? r2(a.pv / a.n) : 0,
      discharge: a.n ? r2(a.dis / a.n) : 0,
      charge: a.n ? r2(a.chg / a.n) : 0,
      home: a.n ? r2(a.home / a.n) : 0,
      n: a.n,
    }));
  }

  /** Verfügbares Tagesarchiv: erster/letzter Tag mit Daten (Archiv + Rohdaten). */
  archiveInfo(): { first: string; last: string; count: number } {
    const key = (ts: number): string => {
      const d = new Date(ts * 1000);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };
    const ds = this.db
      .prepare("SELECT MIN(date) AS mn, MAX(date) AS mx, COUNT(*) AS n FROM daily_summary")
      .get() as { mn: string | null; mx: string | null; n: number };
    const sm = this.db.prepare("SELECT MIN(ts) AS mn, MAX(ts) AS mx FROM samples").get() as {
      mn: number | null;
      mx: number | null;
    };
    const today = key(Math.floor(Date.now() / 1000));
    const firsts = [ds?.mn ?? null, sm?.mn ? key(sm.mn) : null].filter((x): x is string => !!x);
    const lasts = [ds?.mx ?? null, sm?.mx ? key(sm.mx) : null, today].filter((x): x is string => !!x);
    const first = firsts.length ? firsts.slice().sort()[0] : today;
    const last = lasts.slice().sort()[lasts.length - 1];
    const a = new Date(first + "T00:00:00").getTime();
    const b = new Date(last + "T00:00:00").getTime();
    const count = Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) + 1 : Number(ds?.n ?? 0);
    return { first, last, count };
  }

  /**
   * Aufräumen: abgeschlossene Tage ins Tagesarchiv schreiben und Rohdaten
   * (4,5-s-Samples) nach `retentionDays` löschen. Das Archiv bleibt dauerhaft.
   */
  maintain(now: Date = new Date(), retentionDays = 21, limitW = 1580): { archived: number; deleted: number } {
    const p2 = (n: number) => (n < 10 ? "0" + n : n);
    const key = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
    const days = this.db
      .prepare("SELECT DISTINCT date(ts, 'unixepoch', 'localtime') AS d FROM samples WHERE ts < ? ORDER BY d")
      .all(todayStart) as Array<{ d: string }>;
    let archived = 0;
    for (const row of days) {
      const date = String(row.d);
      const exists = this.db.prepare("SELECT 1 FROM daily_summary WHERE date = ?").get(date);
      if (exists) continue;
      const [Y, M, D] = date.split("-").map(Number);
      const from = Math.floor(new Date(Y, M - 1, D, 0, 0, 0).getTime() / 1000);
      const to = from + 86400;
      const dsum = this.daily(from, to).find((x) => x.date === date);
      if (!dsum) continue;
      const rg = this.regelguete(from, to, limitW).find((x) => x.date === date);
      const cy = this.db
        .prepare("SELECT COUNT(*) AS n, AVG(cycle_ms) AS avg, MAX(cycle_ms) AS max FROM samples WHERE ts >= ? AND ts < ? AND cycle_ms IS NOT NULL")
        .get(from, to) as { n?: number; avg?: number | null; max?: number | null };
      this.db
        .prepare(
          `INSERT OR REPLACE INTO daily_summary(date, pv_kwh, grid_import_kwh, grid_export_kwh, charge_kwh, discharge_kwh,
             home_kwh, soc_min, soc_max, autarky_pct, samples, regel_im_band_pct, regel_median_abw_w, regel_versatz_w,
             zyklus_avg_ms, zyklus_max_ms, zyklus_n)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          date,
          dsum.pv_kwh,
          dsum.grid_import_kwh,
          dsum.grid_export_kwh,
          dsum.charge_kwh,
          dsum.discharge_kwh,
          dsum.home_kwh,
          dsum.soc_min,
          dsum.soc_max,
          dsum.autarky_pct,
          dsum.samples,
          rg?.in_band_pct ?? null,
          rg?.median_abw_w ?? null,
          rg?.versatz_w ?? null,
          cy?.avg ?? null,
          cy?.max ?? null,
          Number(cy?.n ?? 0),
        );
      archived++;
    }
    const cutoff = Math.floor(now.getTime() / 1000) - Math.max(1, retentionDays) * 86400;
    const del = this.db.prepare("DELETE FROM samples WHERE ts < ?").run(cutoff);
    const deleted = Number(del.changes ?? 0);
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      /* egal */
    }
    return { archived, deleted };
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* egal */
    }
  }
}
