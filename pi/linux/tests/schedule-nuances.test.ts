import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION, normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

function makeReg(schedule: Record<string, unknown>, dryRun = false, count = 1) {
  const cfg = normalizeConfig({
    port: 0,
    dryRun,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: Array.from({ length: count }, (_, k) => ({
      id: "abcdef"[k],
      label: `Gerät ${"ABCDEF"[k]}`,
      ip: `10.0.0.${2 + k}`,
      minSoc: 10,
      maxSoc: 100,
      maxOutput: 2400,
      maxInputPower: 2400,
      dischargeAllowed: true,
      reverse: true,
      gridOffMode: 0,
    })),
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
    schedule,
  });
  const writes: Array<Record<string, number>> = [];
  const io: RegulatorIo = {
    readGrid: async () => 0,
    readDevice: async () => ({ serial: "SN1", soc: 50, socLimit: 0, acMode: 1, outputHomePower: 0, gridInputPower: 0 } as DeviceReport),
    writeDevice: async (_ip, _sn, props) => {
      writes.push(props);
    },
  };
  const reg = new Regulator(prepare(cfg), io);
  const ds = reg.st.devices[0];
  ds.available = true;
  ds.serial = "SN1";
  ds.soc = 50;
  ds.socLimit = 0;
  ds.packInputPower = 0;
  return { reg, writes };
}

const day = [0, 1, 2, 3, 4, 5, 6];

test("Hand-Override gilt bis zum nächsten Planwechsel", async () => {
  const sched = {
    enabled: true,
    outside: "zero",
    windows: [{ id: "w1", label: "Tag", days: day, from: "08:00", to: "20:00", mode: "locked" }],
    excluded: [],
    minSoc: { enabled: false, values: Array(12).fill(15) },
  };
  const { reg } = makeReg(sched);
  const inWin = new Date();
  inWin.setHours(12, 0, 0, 0);
  const outWin = new Date();
  outWin.setHours(22, 0, 0, 0);

  let eff = await (reg as any).applySchedule(inWin);
  assert.equal(eff.devices[0].dischargeAllowed, false, "Plan sperrt");

  // Von Hand freigeben → gilt trotz Plansperre weiter
  await reg.setDeviceControl(0, { dischargeAllowed: true });
  eff = await (reg as any).applySchedule(inWin);
  assert.equal(eff.devices[0].dischargeAllowed, true, "Hand gewinnt bis zum Wechsel");

  // Planwechsel (Fenster zu) → Hand-Override gelöscht; nächstes Fenster sperrt wieder
  await (reg as any).applySchedule(outWin);
  eff = await (reg as any).applySchedule(inWin);
  assert.equal(eff.devices[0].dischargeAllowed, false, "nach Wechsel gilt der Plan wieder");
});

test("Voll-Akku-Freigabe in Plansperre und Re-Lock nach Bestätigung", async () => {
  const sched = {
    enabled: true,
    outside: "zero",
    windows: [{ id: "w1", days: day, from: "00:00", to: "23:59", mode: "locked" }],
    excluded: [],
    minSoc: { enabled: false, values: Array(12).fill(15) },
  };
  const { reg } = makeReg(sched);
  const ds = reg.st.devices[0];
  const t = new Date();
  t.setHours(12, 0, 0, 0);

  ds.socLimit = 1; // Akku voll → während Sperre freigegeben
  let eff = await (reg as any).applySchedule(t);
  assert.equal(eff.devices[0].dischargeAllowed, true);

  // nicht mehr voll, Akku entlädt > 30 W → erst nach 3 Prüfungen wieder sperren
  ds.socLimit = 0;
  ds.soc = 95;
  ds.packInputPower = 60;
  eff = await (reg as any).applySchedule(t);
  assert.equal(eff.devices[0].dischargeAllowed, true);
  eff = await (reg as any).applySchedule(t);
  assert.equal(eff.devices[0].dischargeAllowed, true);
  eff = await (reg as any).applySchedule(t);
  assert.equal(eff.devices[0].dischargeAllowed, false, "nach 3 Bestätigungen wieder gesperrt");
});

test("Ladefenster: von Hand beendet → im selben Fenster kein Neustart", async () => {
  const sched = {
    enabled: true,
    outside: "zero",
    windows: [{ id: "wc", days: day, from: "00:00", to: "23:59", mode: "charge", chargePower: 800, soc: 90 }],
    excluded: [],
    minSoc: { enabled: false, values: Array(12).fill(15) },
  };
  const { reg, writes } = makeReg(sched);
  const t = new Date();
  t.setHours(12, 0, 0, 0);

  await (reg as any).applySchedule(t);
  assert.equal((reg as any).charging.size, 1, "Laden gestartet");
  const startWrites = writes.filter((w) => w.inputLimit === 800).length;
  assert.equal(startWrites, 1);

  await reg.stopManual(0); // von Hand beendet
  await (reg as any).applySchedule(t);
  assert.equal((reg as any).charging.size, 0, "kein Neustart im selben Fenster");
  assert.equal(writes.filter((w) => w.inputLimit === 800).length, startWrites);

  // Neues Fenster / Planwechsel → darf wieder starten
  const sched2 = {
    ...sched,
    windows: [{ ...sched.windows[0], id: "wc2" }],
  };
  (reg as any).cfg.schedule = sched2;
  await (reg as any).applySchedule(t);
  assert.equal((reg as any).charging.size, 1, "nach Planwechsel wieder gestartet");
});

test("Plansperre: ein volles Gerät allein gibt nicht frei (Surfer 9.2.2)", async () => {
  const sched = {
    enabled: true,
    outside: "zero",
    windows: [{ id: "w1", days: day, from: "00:00", to: "23:59", mode: "locked" }],
    excluded: [],
    minSoc: { enabled: false, values: Array(12).fill(15) },
  };
  const { reg } = makeReg(sched, false, 2);
  const t = new Date();
  t.setHours(12, 0, 0, 0);
  const devs = reg.st.devices;
  devs[0].available = true;
  devs[1].available = true;
  devs[0].soc = 100;
  devs[0].socLimit = 1;
  devs[1].socLimit = 0;
  devs[1].soc = 50;
  let eff = await (reg as any).applySchedule(t);
  assert.equal(eff.devices[0].dischargeAllowed, false, "nur eines voll → bleibt gesperrt");
  devs[1].socLimit = 1;
  eff = await (reg as any).applySchedule(t);
  assert.equal(eff.devices[0].dischargeAllowed, true, "alle voll → freigegeben");
});
