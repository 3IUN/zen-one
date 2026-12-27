#!/usr/bin/env node
// Exportiert einen echten Tag (Hauslast + PV) aus der Historien-DB als 4-s-Raster fuer tools/sim.ts.
//   node tools/sim-export-load.ts 2026-12-25 [pfad/zur/history.db]
// Ergebnis: tests/private/load-<datum>.json  (privat, per .gitignore nicht im Repo: zeigt den Verbrauch des Haushalts)
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";

const date = process.argv[2];
const dbPath = process.argv[3] ?? new URL("../data/history.db", import.meta.url).pathname;
if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error("usage: sim-export-load.ts YYYY-MM-DD [history.db]"); process.exit(2); }
const [y, m, d] = date.split("-").map(Number);
const t0 = Math.floor(new Date(y, m - 1, d, 0, 0, 0).getTime() / 1000);
const t1 = t0 + 86400;
const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare("SELECT ts, home, pv, soc FROM samples WHERE ts >= ? AND ts < ? ORDER BY ts").all(t0, t1) as Array<{ ts: number; home: number; pv: number; soc: number | null }>;
if (rows.length < 5000) { console.error(`zu wenig Daten fuer ${date}: ${rows.length} Samples`); process.exit(1); }
const DT = 4, n = 86400 / DT;
const home: number[] = [], pv: number[] = [];
let j = 0, lastH = rows[0].home, lastP = rows[0].pv;
for (let i = 0; i < n; i++) {
  const t = t0 + i * DT;
  while (j < rows.length && rows[j].ts <= t) { lastH = rows[j].home; lastP = rows[j].pv; j++; }
  home.push(Math.round(Math.max(0, lastH)));
  pv.push(Math.round(Math.max(0, lastP)));
}
const soc0 = rows.find((r) => r.soc !== null)?.soc ?? 50;
mkdirSync(new URL("../tests/private/", import.meta.url), { recursive: true });
const out = new URL(`../tests/private/load-${date}.json`, import.meta.url);
const ref = db.prepare("SELECT regel_im_band_pct, grid_import_kwh, grid_export_kwh, soc_min, soc_max, discharge_kwh, charge_kwh, home_kwh FROM daily_summary WHERE date = ?").get(date) ?? null;
writeFileSync(out, JSON.stringify({ date, dt: DT, soc0: Math.round(soc0), ref, home, pv }));
const avg = home.reduce((a, b) => a + b, 0) / n;
console.log(`${date}: ${rows.length} Samples -> ${n} Schritte, Hauslast Ø ${Math.round(avg)} W, max ${Math.max(...home)} W, PV max ${Math.max(...pv)} W, Start-SoC ${Math.round(soc0)} %`);
