#!/usr/bin/env node
// Importiert die ausgewerteten Surfer-Logs (tage.csv aus stat/auswertung) als
// Tageswerte ins zendure-one-Archiv (daily_summary + Stellbefehle + Störungen).
//
//   node tools/import-surfer-logs.ts <tage.csv> [history.db] [--include-today]
//
// - Vorhandene zendure-one-Tage werden NICHT überschrieben (INSERT OR IGNORE).
// - Der heutige Tag wird standardmäßig übersprungen (z-one schreibt ihn selbst).
// - Surfer-Logs enthalten keine PV-Erzeugung -> pv_kwh = Entladung (Akku ins Haus = Ertrag); home = Bezug + Entladung - Einspeisung - Laden.
// - Geräte-Zuordnung: sf2400_schuppen(+ _2, umbenannt) -> schuppen, sf2400_carport -> carport, sf800pro2 -> pro2

import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const includeToday = process.argv.includes("--include-today");
const csvPath = args[0];
const dbPath = args[1] ?? new URL("../data/history.db", import.meta.url).pathname;
if (!csvPath) {
  console.error("Aufruf: node tools/import-surfer-logs.ts <tage.csv> [history.db] [--include-today]");
  process.exit(2);
}

const DEV_COLS: Record<string, string[]> = {
  schuppen: ["sf2400_schuppen", "sf2400_schuppen_2"],
  carport: ["sf2400_carport"],
  pro2: ["sf800pro2"],
};

function parseCsv(text: string): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const head = lines.shift()!.split(",");
  return lines.map((line) => {
    const cells = line.split(",");
    const row: Record<string, string> = {};
    head.forEach((h, i) => (row[h] = (cells[i] ?? "").trim()));
    return row;
  });
}

const numOrNull = (v: string | undefined): number | null => {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const num0 = (v: string | undefined): number => numOrNull(v) ?? 0;

const pad2 = (n: number) => (n < 10 ? "0" + n : "" + n);
const todayKey = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
})();

const rows = parseCsv(await (await import("node:fs/promises")).readFile(csvPath, "utf8"));
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
// Migration wie in Stats: Zyklus-Spalten im Tagesarchiv sicherstellen
{
  const dc = db.prepare("PRAGMA table_info(daily_summary)").all() as Array<{ name?: string }>;
  if (!dc.some((c) => c.name === "zyklus_avg_ms")) db.exec("ALTER TABLE daily_summary ADD COLUMN zyklus_avg_ms REAL");
  if (!dc.some((c) => c.name === "zyklus_max_ms")) db.exec("ALTER TABLE daily_summary ADD COLUMN zyklus_max_ms REAL");
  if (!dc.some((c) => c.name === "zyklus_n")) db.exec("ALTER TABLE daily_summary ADD COLUMN zyklus_n INTEGER");
}

const delEv = db.prepare("DELETE FROM events WHERE ts >= ? AND ts < ? AND kind IN ('nicht_erreichbar','takt_uebersprungen','watchdog')");
const insEv = db.prepare("INSERT INTO events(ts, kind, device) VALUES (?, ?, NULL)");
const delWr = db.prepare("DELETE FROM device_writes WHERE ts >= ? AND ts < ?");
const insWr = db.prepare("INSERT INTO device_writes(ts, device) VALUES (?, ?)");
const insDay = db.prepare(
  `INSERT OR IGNORE INTO daily_summary(date, pv_kwh, grid_import_kwh, grid_export_kwh, charge_kwh, discharge_kwh,
     home_kwh, soc_min, soc_max, autarky_pct, samples, regel_im_band_pct, regel_median_abw_w, regel_versatz_w,
     zyklus_avg_ms, zyklus_max_ms, zyklus_n)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);

let done = 0;
let skipped = 0;
for (const r of rows) {
  const date = r.tag;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
  if (!includeToday && date >= todayKey) {
    skipped++;
    continue;
  }
  const [Y, M, D] = date.split("-").map(Number);
  const dayStart = Math.floor(new Date(Y, M - 1, D, 0, 0, 0).getTime() / 1000);
  const dayEnd = dayStart + 86400;
  const noon = dayStart + 12 * 3600;

  const gi = num0(r.netzbezug_kwh);
  const ge = num0(r.einspeisung_kwh);
  const dis = num0(r.entladung_gesamt_kwh);
  const chg = num0(r.netzladen_kwh);
  const home = Math.max(0, gi + dis - ge - chg);
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const autarky = home > 0 ? r2(Math.max(0, Math.min(100, (1 - gi / home) * 100))) : null;

  let socMin: number | null = null;
  let socMax: number | null = null;
  const writes: Array<[string, number]> = [];
  for (const [devId, cols] of Object.entries(DEV_COLS)) {
    let cnt = 0;
    for (const c of cols) {
      const mn = numOrNull(r[`soc_min_${c}`]);
      const mx = numOrNull(r[`soc_max_${c}`]);
      if (mn !== null && (socMin === null || mn < socMin)) socMin = mn;
      if (mx !== null && (socMax === null || mx > socMax)) socMax = mx;
      cnt += num0(r[`stellbefehle_${c}`]);
    }
    if (cnt > 0) writes.push([devId, Math.round(cnt)]);
  }

  const zyklusAvg = numOrNull(r.zyklus_avg_ms);
  const zyklusMax = numOrNull(r.zyklus_max_ms);
  const zyklusN = [0, 1, 2, 3, 4, 5, 6].reduce((a, k) => a + num0(r[`zyklus_k${k}`]), 0);

  const info = insDay.run(
    date,
    r2(dis), // pv_kwh: Surfer-Logs haben keine PV-Messung -> Ertrag = Akku ins Haus (Entladung)
    r2(gi),
    r2(ge),
    r2(chg),
    r2(dis),
    r2(home),
    socMin,
    socMax,
    autarky,
    Math.round(num0(r.takte_gesamt)),
    numOrNull(r.regel_im_band_pct),
    numOrNull(r.regel_median_abw_w),
    numOrNull(r.regel_versatz_w),
    zyklusAvg,
    zyklusMax,
    Math.round(zyklusN),
  );
  if (Number(info.changes ?? 0) === 0) {
    skipped++;
    continue;
  }

  // Störungen + Stellbefehle (für reportExtras); vorhandene Einträge des Tages ersetzen
  delEv.run(dayStart, dayEnd);
  for (const [kind, col] of [
    ["nicht_erreichbar", "nicht_erreichbar"],
    ["watchdog", "watchdog"],
    ["takt_uebersprungen", "takt_uebersprungen"],
  ] as const) {
    const n = Math.min(5000, Math.round(num0(r[col])));
    for (let i = 0; i < n; i++) insEv.run(noon, kind);
  }
  delWr.run(dayStart, dayEnd);
  for (const [dev, cnt] of writes) {
    for (let i = 0; i < cnt; i++) insWr.run(noon, dev);
  }
  done++;
}
db.close();
console.log(`Importiert: ${done} Tage, übersprungen: ${skipped}`);
