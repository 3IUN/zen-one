import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";
import { Stats } from "../src/store/stats.ts";

function deviceReport(): DeviceReport {
  return {
    serial: "SN1",
    soc: 50,
    socLimit: 0,
    socStatus: 0,
    gridReverse: 1,
    acMode: 1,
    outputHomePower: 0,
    gridInputPower: 0,
    solarPower: 0,
    outputPackPower: 0,
    packInputPower: 0,
    socSet: 1000,
    packNum: 3,
    zenPower: 0,
  };
}

test("Bericht: Kalender-Zeitraum (from/to) + Archiv-Info", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-range-"));
  const stats = new Stats(join(dir, "history.db"));
  const t18 = Math.floor(new Date(2026, 11, 18, 12, 0, 0).getTime() / 1000);
  const t20 = Math.floor(new Date(2026, 11, 20, 12, 0, 0).getTime() / 1000);
  const base = { grid: 0, pv: 100, dis: 0, chg: 0, home: 100, soc: 50, setpoint: 0 };
  stats.add({ ...base, ts: t18 });
  stats.add({ ...base, ts: t20 });

  const info = stats.archiveInfo();
  assert.equal(info.first, "2026-12-18");
  assert.ok(info.last >= "2026-12-20");
  assert.ok(info.count >= 3);

  const cfg = normalizeConfig({
    port: 0,
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      { id: "a", label: "Gerät A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 },
    ],
  });
  const io: RegulatorIo = {
    async readGrid() {
      return 0;
    },
    async readDevice() {
      return deviceReport();
    },
    async writeDevice() {
      /* nichts */
    },
  };
  const reg = new Regulator(prepare(cfg), io, { stats });

  const r = reg.report(
    30,
    Math.floor(new Date(2026, 11, 20, 0, 0, 0).getTime() / 1000),
    Math.floor(new Date(2026, 11, 20, 23, 59, 59).getTime() / 1000),
  );
  assert.ok(r);
  assert.deepEqual(r!.days.map((d) => d.date), ["2026-12-20"]);
  assert.equal(r!.archive.first, "2026-12-18");

  // ganzer Zeitraum: beide Tage
  const all = reg.report(
    30,
    Math.floor(new Date(2026, 11, 18, 0, 0, 0).getTime() / 1000),
    Math.floor(new Date(2026, 11, 20, 23, 59, 59).getTime() / 1000),
  );
  assert.ok(all);
  assert.deepEqual(all!.days.map((d) => d.date), ["2026-12-18", "2026-12-20"]);

  // leerer Zeitraum liefert leere Liste, aber keine Fehler
  const empty = reg.report(
    30,
    Math.floor(new Date(2026, 10, 1, 0, 0, 0).getTime() / 1000),
    Math.floor(new Date(2026, 10, 2, 23, 59, 59).getTime() / 1000),
  );
  assert.ok(empty);
  assert.equal(empty!.days.length, 0);
});

test("Tagesarchiv behaelt Regelguete + Zyklusdauer nach dem Aufraeumen der Rohdaten", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-arch-"));
  const stats = new Stats(join(dir, "history.db"));
  const base = new Date(2026, 11, 10, 12, 0, 0);
  const t = Math.floor(base.getTime() / 1000);
  const s = { grid: 40, pv: 100, dis: 300, chg: 0, home: 440, soc: 55, setpoint: 40, cycleMs: 1800 };
  for (let i = 0; i < 20; i++) stats.add({ ...s, ts: t + i * 5 });
  const cfg = normalizeConfig({
    port: 0,
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      { id: "a", label: "Gerät A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 },
    ],
  });
  const io: RegulatorIo = {
    async readGrid() {
      return 0;
    },
    async readDevice() {
      return deviceReport();
    },
    async writeDevice() {
      /* nichts */
    },
  };
  const reg = new Regulator(prepare(cfg), io, { stats });
  const r1 = reg.report(30, t - 3600, t + 3600);
  assert.ok(r1);
  assert.equal(r1!.days.length, 1);
  assert.ok((r1!.days[0].zyklus_avg_ms ?? 0) > 0);
  assert.ok(r1!.days[0].regel_im_band_pct !== null && r1!.days[0].regel_im_band_pct !== undefined);

  // 2 Tage spaeter mit 1 Tag Aufbewahrung: Rohdaten weg, Tag im Archiv
  stats.maintain(new Date(base.getTime() + 2 * 86400 * 1000), 1);
  const r2 = reg.report(30, t - 3600, t + 3600);
  assert.ok(r2);
  assert.equal(r2!.days.length, 1);
  assert.equal(r2!.days[0].zyklus_avg_ms, r1!.days[0].zyklus_avg_ms);
  assert.equal(r2!.days[0].zyklus_max_ms, r1!.days[0].zyklus_max_ms);
  assert.equal(r2!.days[0].regel_im_band_pct, r1!.days[0].regel_im_band_pct);
  assert.equal(r2!.days[0].regel_median_abw_w, r1!.days[0].regel_median_abw_w);
});

test("Statistik: Leistung je Geraet (dev_dis/dev_chg) in Buckets", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-dev-"));
  const stats = new Stats(join(dir, "history.db"));
  const t0 = Math.floor(new Date(2026, 11, 20, 12, 0, 0).getTime() / 1000);
  const base = { grid: 0, pv: 100, dis: 300, chg: 50, home: 100, soc: 50, setpoint: 40 };
  stats.add({ ...base, ts: t0, devDis: [100, 200, 300], devChg: [0, 0, 50] });
  stats.add({ ...base, ts: t0 + 10, devDis: [100, 220, 300], devChg: [0, 0, 50] });
  const d0 = stats.queryDevice(t0 - 10, t0 + 3600, 300, 0);
  const d1 = stats.queryDevice(t0 - 10, t0 + 3600, 300, 1);
  const d2 = stats.queryDevice(t0 - 10, t0 + 3600, 300, 2);
  assert.equal(d0.length, 1);
  assert.equal(d0[0].dis, 100);
  assert.equal(d1[0].dis, 210); // AVG(200, 220)
  assert.equal(d2[0].chg, 50);
});
