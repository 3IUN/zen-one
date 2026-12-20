import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION, normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

function makeReg() {
  const cfg = normalizeConfig({
    port: 0,
    dryRun: false,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      {
        id: "a",
        label: "Gerät A",
        ip: "10.0.0.2",
        minSoc: 10,
        maxSoc: 100,
        maxOutput: 2400,
        maxInputPower: 2400,
        dischargeAllowed: true,
        reverse: true,
        gridOffMode: 0,
      },
    ],
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
  });
  const writes: Array<{ ip: string; sn: string; props: Record<string, number> }> = [];
  const report: DeviceReport = {
    serial: "SN1",
    soc: 60,
    socLimit: 0,
    socStatus: 0,
    gridReverse: 1,
    acMode: 1,
    outputHomePower: 0,
    gridInputPower: 0,
    solarPower: null,
    outputPackPower: null,
    packInputPower: null,
    socSet: 1000,
    packNum: 1,
    packs: [],
    zenPower: 0,
  };
  const io: RegulatorIo = {
    readGrid: async () => 0,
    readDevice: async () => report,
    writeDevice: async (ip, sn, props) => {
      writes.push({ ip, sn, props });
    },
  };
  const reg = new Regulator(prepare(cfg), io);
  reg.st.devices[0].available = true;
  reg.st.devices[0].serial = "SN1";
  return { reg, writes };
}

test("Manuelle Steuerung: manuelles Laden starten/beenden", async () => {
  const { reg, writes } = makeReg();

  // Start: beide Schalter aus + Ladeleistung → Gerät lädt, Regelung pausiert
  const c1 = await reg.startManual(0, 800);
  assert.equal(c1.manualActive, true);
  assert.equal(c1.dischargeAllowed, false);
  assert.equal(c1.reverse, false);
  assert.equal(c1.inputLimit, 800);
  assert.deepEqual(writes.at(-1)?.props, { acMode: 1, outputLimit: 0, inputLimit: 800, smartMode: 1 });
  assert.equal(reg.getSnapshot().devices[0].manualActive, true);

  // Beenden: Ladeleistung 0, Schalter wieder auf Vorzustand (erlaubt/erlaubt)
  const c2 = await reg.stopManual(0);
  assert.equal(c2.manualActive, false);
  assert.equal(c2.dischargeAllowed, true);
  assert.equal(c2.reverse, true);
  assert.equal(c2.inputLimit, 0);
  assert.deepEqual(writes.at(-1)?.props, { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
});

test("Manuelle Steuerung: Schalter einzeln, Grenzen und Validierung", async () => {
  const { reg, writes } = makeReg();

  // Entladen sperren ohne manuelles Laden → kein Geräte-Write
  const n = writes.length;
  const c1 = await reg.setDeviceControl(0, { dischargeAllowed: false });
  assert.equal(c1.dischargeAllowed, false);
  assert.equal(c1.manualActive, false);
  assert.equal(writes.length, n);
  assert.equal(reg.getSnapshot().devices[0].dischargeAllowed, false);

  // Grenzen: unter 50 W und über maxInputPower werden abgelehnt
  await assert.rejects(() => reg.startManual(0, 20), /mindestens 50/);
  await assert.rejects(() => reg.startManual(0, 5000), /höchstens 2400/);

  // Wird beim Beenden der Vorzustand wiederhergestellt? (hier: Entladen war gesperrt, Laden erlaubt)
  await reg.startManual(0, 600);
  await reg.stopManual(0);
  const snap = reg.getSnapshot().devices[0];
  assert.equal(snap.dischargeAllowed, false);
  assert.equal(snap.reverse, true);
  assert.equal(reg.getSnapshot().devices[0].inputLimit, 0);
});
