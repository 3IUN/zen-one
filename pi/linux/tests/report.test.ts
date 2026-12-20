import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Stats } from "../src/store/stats.ts";

test("Bericht-Zusatz: Stellbefehle, Störungen, Zyklusdauer je Tag", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-report-"));
  const stats = new Stats(join(dir, "history.db"));
  const t0 = Math.floor(new Date(2026, 11, 20, 12, 0, 0).getTime() / 1000);
  const base = { grid: 0, pv: 100, dis: 0, chg: 0, home: 100, soc: 50, setpoint: 0 };
  stats.add({ ...base, ts: t0, cycleMs: 1200 });
  stats.add({ ...base, ts: t0 + 5, cycleMs: 2400 });
  stats.add({ ...base, ts: t0 + 10, cycleMs: null });
  stats.addWrite(t0, "a");
  stats.addWrite(t0 + 5, "a");
  stats.addWrite(t0 + 6, "b");
  stats.addEvent(t0, "nicht_erreichbar", "a");
  stats.addEvent(t0, "takt_uebersprungen");
  stats.addEvent(t0, "watchdog", "a");

  const ex = stats.reportExtras(t0 - 3600, t0 + 3600);
  const k = "2026-12-20";
  assert.deepEqual(ex.writes[k], { a: 2, b: 1 });
  assert.deepEqual(ex.events[k], { nicht_erreichbar: 1, takt_uebersprungen: 1, watchdog: 1 });
  assert.equal(ex.cycles[k].n, 2); // Zyklus mit cycleMs=null (Sparmodus) zählt nicht mit
  assert.equal(ex.cycles[k].avg_ms, 1800);
  assert.equal(ex.cycles[k].max_ms, 2400);
});
