// „Nur Anzeige" (participates:false): die Regelung schreibt nichts, aber Laden, Entladen und minSoc bleiben von Hand möglich.
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION, normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

function makeReg(dryRun = false, failWrite = false, extra: Record<string, unknown> = {}) {
  const cfg = normalizeConfig({
    port: 0, dryRun,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [{ id: "a", label: "Insel", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0, participates: false }],
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
    location: { lat: 52.52, lon: 13.405 },
    ...extra,
  });
  const writes: Array<Record<string, number>> = [];
  const report: DeviceReport = {
    serial: "SN1", soc: 60, socLimit: 0, socStatus: 0, gridReverse: 1, acMode: 1, outputHomePower: 0, gridInputPower: 0,
    solarPower: null, outputPackPower: null, packInputPower: null, socSet: 1000, packNum: 1, packs: [], zenPower: 0,
  };
  const io: RegulatorIo = {
    readGrid: async () => 800,
    readDevice: async () => report,
    writeDevice: async (_ip, _sn, props) => { if (failWrite) throw new Error("HTTP 500"); writes.push({ ...props }); },
  };
  const reg = new Regulator(prepare(cfg), io);
  reg.st.devices[0].available = true;
  reg.st.devices[0].serial = "SN1";
  reg.st.devices[0].soc = 60;
  return { reg, writes };
}

test("Nur Anzeige: Regelung schreibt nichts", async () => {
  const { reg, writes } = makeReg();
  await reg.cycle();
  await reg.cycle();
  assert.equal(writes.length, 0);
});

test("Nur Anzeige: manuelles Entladen und Laden funktionieren von Hand", async () => {
  const { reg, writes } = makeReg();
  const d = await reg.startManualDischarge(0, 300);
  assert.equal(d.participates, false);
  assert.deepEqual(writes.at(-1), { acMode: 2, outputLimit: 300, inputLimit: 0, smartMode: 1 });
  await reg.stopManualDischarge(0);
  const c = await reg.startManual(0, 500);
  assert.equal(c.manualActive, true);
  assert.deepEqual(writes.at(-1), { acMode: 1, outputLimit: 0, inputLimit: 500, smartMode: 1 });
});

test("Nur Anzeige: minSoc wird ans Gerät geschrieben (0,1 %)", async () => {
  const { reg, writes } = makeReg();
  await reg.setDeviceControl(0, { minSoc: 30 });
  assert.deepEqual(writes.at(-1), { minSoc: 300 });
  assert.equal(reg.cfg.devices[0].minSoc, 30);
});

test("Nur Anzeige: minSoc bei Schreibfehler -> Fehler, Wert bleibt unverändert", async () => {
  const { reg } = makeReg(false, true);
  await assert.rejects(() => reg.setDeviceControl(0, { minSoc: 30 }), /nicht ans Gerät geschrieben/);
  assert.equal(reg.cfg.devices[0].minSoc, 10);
});

test("Nur Anzeige: minSoc bei nicht erreichbarem Gerät -> Fehler", async () => {
  const { reg } = makeReg();
  reg.st.devices[0].available = false;
  await assert.rejects(() => reg.setDeviceControl(0, { minSoc: 30 }), /nicht erreichbar/);
  assert.equal(reg.cfg.devices[0].minSoc, 10);
});

test("Nur Anzeige: dryRun schreibt minSoc nicht", async () => {
  const { reg, writes } = makeReg(true);
  await reg.setDeviceControl(0, { minSoc: 30 });
  assert.equal(writes.length, 0);
  assert.equal(reg.cfg.devices[0].minSoc, 30);
});

test("Teilnehmendes Gerät: minSoc bleibt reine Regelgrenze (kein Geräte-Write)", async () => {
  const { reg, writes } = makeReg();
  reg.cfg.devices[0].participates = true;
  await reg.setDeviceControl(0, { minSoc: 30 });
  assert.equal(writes.filter((w) => "minSoc" in w).length, 0);
  assert.equal(reg.cfg.devices[0].minSoc, 30);
});

test("Nur Anzeige: Kälte-Weckruf startet nicht (auch wenn eingeschaltet und kalt)", async () => {
  const { reg, writes } = makeReg(false, false, { coldKick: { enabled: true, inputLimit: 120, maxHours: 2, sunOffset: 0, devices: ["a"] } });
  const ds = reg.st.devices[0];
  ds.isError = 1; ds.heatState = 0; ds.socLimit = 0;
  ds.packs = [{ sn: "P1", soc: 50, minVolt: 3.2, maxVolt: 3.4, temp: 5, state: 0 }];
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  await (reg as any).coldTick(noon);
  assert.equal(writes.length, 0);
  assert.equal(reg.getSnapshot().devices[0].coldKick, false);
});

test("Nur Anzeige: Ladefenster startet nicht", async () => {
  const { reg, writes } = makeReg(false, false, {
    schedule: { enabled: true, outside: "locked", windows: [{ id: "w1", days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59", mode: "charge", soc: 90, chargePower: 800 }], excluded: [], minSoc: { enabled: false, values: [] } },
  });
  await reg.cycle();
  await reg.cycle();
  assert.equal(writes.filter((w) => "inputLimit" in w && w.inputLimit > 0).length, 0);
  assert.equal(writes.length, 0);
});

test("Nur Anzeige: gridReverse wird nicht gesetzt", async () => {
  const { reg, writes } = makeReg();
  await (reg as any).applyGridReverse(1);
  await (reg as any).applyGridReverse(2);
  assert.equal(writes.length, 0);
});
