// Rangfolge: Schutzmassnahmen (Kaelte-Weckruf, Kalibrierung, Zellspannungs-Schutz) gehen vor manuellem Laden/Entladen.
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION, normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

function makeReg(over: Record<string, unknown> = {}) {
  const cfg = normalizeConfig({
    port: 0,
    dryRun: false,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [{ id: "a", label: "Gerät A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 }],
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
    location: { lat: 52.52, lon: 13.405 },
    coldKick: { enabled: true, inputLimit: 120, maxHours: 2, sunOffset: 0, devices: ["a"] },
    calib: { enabled: true, start: "00:00", sun: false, serial: false, devices: [{ id: "a", on: true, days: 1 }] },
    ...over,
  });
  const writes: Array<Record<string, number>> = [];
  const io: RegulatorIo = { readGrid: async () => 0, readDevice: async () => ({}) as DeviceReport, writeDevice: async (_ip, _sn, props) => { writes.push(props); } };
  const reg = new Regulator(prepare(cfg), io);
  const ds = reg.st.devices[0];
  Object.assign(ds, { available: true, serial: "SN1", soc: 50, socLimit: 0, isError: 0, heatState: 0, socSet: 1000 });
  ds.packs = [{ sn: "P1", soc: 50, minVolt: 3.2, maxVolt: 3.4, temp: 5, state: 0 }];
  return { reg, ds, writes };
}
const noon = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
const snap = (reg: Regulator) => reg.getSnapshot().devices[0];

test("Kälte-Weckruf verdraengt manuelles Laden (und merkt den Grund)", async () => {
  const { reg, ds } = makeReg();
  await reg.startManual(0, 300);
  assert.equal(snap(reg).manualActive, true);
  ds.isError = 1;                                            // Kaelteschutz des Geraets meldet kalt
  await (reg as any).coldTick(noon());
  assert.equal(snap(reg).coldKick, true, "Weckruf laeuft");
  assert.equal(snap(reg).manualActive, false, "manuelles Laden beendet");
  assert.match(String(snap(reg).manualNote), /Kälte-Weckruf hat Vorrang/);
});

test("Kälte-Weckruf verdraengt manuelles Entladen", async () => {
  const { reg, ds } = makeReg();
  await reg.startManualDischarge(0, 300);
  assert.equal(snap(reg).manualDischargeW, 300);
  ds.isError = 1;
  await (reg as any).coldTick(noon());
  assert.equal(snap(reg).coldKick, true);
  assert.equal(snap(reg).manualDischargeW, 0);
  assert.match(String(snap(reg).manualNote), /Entladen beendet: Kälte-Weckruf hat Vorrang/);
});

test("Waehrend Kälte-Weckruf/Kalibrierung ist kein manuelles Laden/Entladen moeglich; Schalter beenden den Schutz nicht", async () => {
  const { reg, ds } = makeReg();
  ds.isError = 1;
  await (reg as any).coldTick(noon());
  assert.equal(snap(reg).coldKick, true);
  await assert.rejects(() => reg.startManual(0, 300), /Kälte-Weckruf läuft.*Vorrang/);
  await assert.rejects(() => reg.startManualDischarge(0, 300), /Kälte-Weckruf läuft.*Vorrang/);
  await assert.rejects(() => reg.setDeviceControl(0, { inputLimit: 300, dischargeAllowed: false, reverse: false }), /Vorrang/);
  await reg.setDeviceControl(0, { dischargeAllowed: false });          // Schalter allein beendet den Weckruf NICHT
  assert.equal(snap(reg).coldKick, true, "Weckruf laeuft weiter");
  await reg.setDeviceControl(0, { participates: false });              // aus der Steuerung genommen -> Weckruf endet
  assert.equal(snap(reg).coldKick, false);
});

test("Kalibrierung verdraengt manuelles Laden/Entladen und sperrt den manuellen Start", async () => {
  for (const kind of ["laden", "entladen"] as const) {
    const { reg } = makeReg();
    if (kind === "laden") await reg.startManual(0, 300); else await reg.startManualDischarge(0, 300);
    await (reg as any).calibTick(noon());
    assert.equal(snap(reg).calibActive, true, "Kalibrierung laeuft (" + kind + ")");
    assert.equal(snap(reg).manualActive, false);
    assert.equal(snap(reg).manualDischargeW, 0);
    assert.match(String(snap(reg).manualNote), /Kalibrierung hat Vorrang/);
    await assert.rejects(() => reg.startManual(0, 300), /Kalibrierung läuft.*Vorrang/);
    await assert.rejects(() => reg.startManualDischarge(0, 300), /Kalibrierung läuft.*Vorrang/);
  }
});

test("Zellspannungs-Schutz: beendet manuelles Entladen sofort (ohne Watchdog-Takt) und sperrt den Start; Laden bleibt erlaubt", async () => {
  const { reg, ds } = makeReg();
  await reg.startManualDischarge(0, 300);
  ds.packs = [{ sn: "P1", soc: 50, minVolt: 2.8, maxVolt: 3.4, temp: 20, state: 0 }];   // unter blockBelow 2,9 V; cellProtected noch nicht gesetzt
  assert.equal(ds.cellProtected, false);
  await (reg as any).tickManual();
  assert.equal(snap(reg).manualDischargeW, 0, "Entladen sofort beendet");
  assert.match(String(snap(reg).manualNote), /Zellspannungs-Schutz/);
  await assert.rejects(() => reg.startManualDischarge(0, 300), /Zellspannungs-Schutz.*Vorrang/);
  await reg.startManual(0, 300);                                       // Laden hilft einem tiefen Pack -> erlaubt
  assert.equal(snap(reg).manualActive, true);
});

test("Vorrang gilt nur bei eingeschaltetem Schutz: ohne Weckruf/Kalibrierung/Zellschutz bleibt manuell unangetastet", async () => {
  // Kälte-Weckruf, Kalibrierung und Gerätesicherheit AUS
  const { reg, ds } = makeReg({ coldKick: { enabled: false, inputLimit: 120, maxHours: 2, sunOffset: 0, devices: ["a"] }, calib: { enabled: false, start: "00:00", sun: false, serial: false, devices: [] }, safety: { enabled: false, blockBelow: 2.9, releaseAbove: 3.1 } });
  await reg.startManualDischarge(0, 300);
  ds.isError = 1;                                                                   // Geraet meldet kalt
  ds.packs = [{ sn: "P1", soc: 50, minVolt: 2.5, maxVolt: 3.4, temp: 5, state: 0 }]; // Zellspannung "zu tief"
  ds.cellProtected = true;                                                           // alter Rest einer fruehen Sperre
  await (reg as any).coldTick(noon());
  await (reg as any).calibTick(noon());
  await (reg as any).tickManual();
  assert.equal(snap(reg).coldKick, false, "Weckruf aus");
  assert.equal(snap(reg).calibActive, false, "Kalibrierung aus");
  assert.equal(snap(reg).manualDischargeW, 300, "manuelles Entladen laeuft weiter");
  // Start ist ebenfalls erlaubt (keine Sperre durch ausgeschalteten Zellschutz)
  await reg.startManual(0, 300);
  assert.equal(snap(reg).manualActive, true);
  // die alte Sperre wird beim naechsten Watchdog-Lauf aufgehoben
  (reg as any).watchDevices(new Date());
  assert.equal(ds.cellProtected, false, "alte cellProtected-Sperre aufgehoben, weil Schutz aus");
});

test("Gerät nicht für Kälte-Weckruf/Kalibrierung ausgewählt: manuell wird nicht verdraengt", async () => {
  const { reg, ds } = makeReg({ coldKick: { enabled: true, inputLimit: 120, maxHours: 2, sunOffset: 0, devices: [] }, calib: { enabled: true, start: "00:00", sun: false, serial: false, devices: [{ id: "a", on: false, days: 1 }] } });
  await reg.startManualDischarge(0, 300);
  ds.isError = 1;
  await (reg as any).coldTick(noon());
  await (reg as any).calibTick(noon());
  assert.equal(snap(reg).coldKick, false);
  assert.equal(snap(reg).calibActive, false);
  assert.equal(snap(reg).manualDischargeW, 300);
});
