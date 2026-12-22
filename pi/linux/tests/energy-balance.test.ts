import assert from "node:assert/strict";
import test from "node:test";
import { normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

const io: RegulatorIo = {
  async readGrid() { return 0; },
  async readDevice() { throw new Error("nicht nötig"); },
  async writeDevice() {},
};

function makeReg(): Regulator {
  const cfg = normalizeConfig({
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [{ id: "a", label: "A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, dischargeAllowed: true, reverse: true }],
  });
  return new Regulator(prepare(cfg), io, {});
}

test("Hausabgabe aus Energiebilanz statt gemeldetem outputHomePower (Issue #186)", () => {
  const reg = makeReg();
  const ds = reg.st.devices[0];
  ds.available = true;
  ds.soc = 50;
  ds.socLimit = 0;
  ds.socStatus = 0;
  // Gerät meldet 415 W Hausabgabe, obwohl 329 W Solar komplett in den Akku gehen
  ds.solarPower = 329;
  ds.outputPackPower = 329;
  ds.packInputPower = 0;
  ds.outputHomePower = 415;
  ds.gridInputPower = 0;
  ds.gridOffPower = 0;
  let snap = reg.getSnapshot();
  assert.equal(snap.devices[0].acPower, 0, "acPower = PV + Entladen − Laden − Offgrid");
  assert.equal(snap.totals.discharge, 0, "Entladen kommt aus packInputPower, nicht outputHomePower");
  assert.equal(snap.totals.charge, 329);

  // Entladen: 500 W aus dem Akku, 100 W Netzbezug
  ds.solarPower = 0;
  ds.outputPackPower = 0;
  ds.packInputPower = 500;
  ds.outputHomePower = 500;
  ds.gridPower = 100;
  snap = reg.getSnapshot();
  assert.equal(snap.devices[0].acPower, 500);
  assert.equal(snap.totals.discharge, 500);
});
