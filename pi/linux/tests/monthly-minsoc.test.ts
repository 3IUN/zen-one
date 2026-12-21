import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { AppConfig } from "../src/core/types.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";
import { StateStore } from "../src/store/state.ts";

const io: RegulatorIo = {
  async readGrid() {
    return 0;
  },
  async readDevice() {
    throw new Error("nicht nötig");
  },
  async writeDevice() {},
};

function cfgWithMinSoc(minSoc: number, monthlyDec: number): AppConfig {
  const values = new Array(12).fill(15);
  values[11] = monthlyDec; // Dezember
  return normalizeConfig({
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      {
        id: "a",
        label: "A",
        ip: "10.0.0.2",
        minSoc,
        maxSoc: 100,
        dischargeAllowed: true,
        reverse: true,
        maxOutput: 2400,
        maxInputPower: 2400,
      },
    ],
    schedule: {
      enabled: false,
      outside: "locked",
      windows: [],
      excluded: [],
      minSoc: { enabled: true, values },
    },
  });
}

test("Monats-MinSoc wird nur am 1. des Monats geschrieben, nicht laufend", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-msoc-"));
  const state = new StateStore(join(dir, "state.json"));
  const saved: number[] = [];
  const reg = new Regulator(prepare(cfgWithMinSoc(45, 30)), io, {
    state,
    saveConfig: (c) => saved.push(c.devices[0].minSoc),
  });

  // 21.12.: keine Änderung – die Geräte-minSoc bleibt
  (reg as unknown as { applyMonthlyMinSoc(d: Date): void }).applyMonthlyMinSoc(new Date(2026, 11, 21, 12, 0, 0));
  assert.equal(reg.cfg.devices[0].minSoc, 45);
  assert.equal(saved.length, 0);
  assert.equal(state.data.minSocApplied, null);

  // 1.12.: einmal schreiben
  (reg as unknown as { applyMonthlyMinSoc(d: Date): void }).applyMonthlyMinSoc(new Date(2026, 11, 1, 0, 0, 5));
  assert.equal(reg.cfg.devices[0].minSoc, 30);
  assert.deepEqual(saved, [30]);
  assert.equal(state.data.minSocApplied, "2026-12");

  // Manuelle Änderung mitten im Monat bleibt; erneuter Aufruf am 1. überschreibt nicht
  reg.updateConfig(prepare(cfgWithMinSoc(35, 30)));
  (reg as unknown as { applyMonthlyMinSoc(d: Date): void }).applyMonthlyMinSoc(new Date(2026, 11, 1, 9, 0, 0));
  assert.equal(reg.cfg.devices[0].minSoc, 35);
  assert.deepEqual(saved, [30]);
});
