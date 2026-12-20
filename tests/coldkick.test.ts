import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION, normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

function makeReg(coldOver: Record<string, unknown> = {}) {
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
    location: { lat: 52.52, lon: 13.405 },
    coldKick: { enabled: true, inputLimit: 120, maxHours: 2, sunOffset: 0, devices: ["a"], ...coldOver },
  });
  const writes: Array<Record<string, number>> = [];
  const io: RegulatorIo = {
    readGrid: async () => 0,
    readDevice: async () => ({}) as DeviceReport,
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
  ds.isError = 1;
  ds.heatState = 0;
  ds.packs = [{ sn: "P1", soc: 50, minVolt: 3.2, maxVolt: 3.4, temp: 5, state: 0 }];
  return { reg, writes };
}

test("Kälte-Weckruf: startet im Kälteschutz, beendet bei Wärme", async () => {
  const { reg, writes } = makeReg();
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);

  await (reg as any).coldTick(noon);
  assert.equal(reg.getSnapshot().devices[0].coldKick, true);
  assert.deepEqual(writes.at(-1), { acMode: 1, outputLimit: 0, inputLimit: 120, smartMode: 1 });

  // warm geworden: is_error 0 + heatState 0 → nach 2 Minuten Bestätigung beendet
  const ds = reg.st.devices[0];
  ds.isError = 0;
  ds.heatState = 0;
  await (reg as any).coldTick(noon);
  assert.equal(reg.getSnapshot().devices[0].coldKick, true, "noch nicht bestätigt");
  await (reg as any).coldTick(new Date(noon.getTime() + 130 * 1000));
  assert.equal(reg.getSnapshot().devices[0].coldKick, false);
  assert.deepEqual(writes.at(-1), { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
});

test("Kälte-Weckruf: nachts kein Start, ausgeschaltet kein Start", async () => {
  const { reg, writes } = makeReg();
  const night = new Date();
  night.setHours(3, 0, 0, 0);
  const n = writes.length;
  await (reg as any).coldTick(night);
  assert.equal(writes.length, n);
  assert.equal(reg.getSnapshot().devices[0].coldKick, false);

  const off = makeReg({ enabled: false });
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await (off.reg as any).coldTick(noon);
  assert.equal(off.writes.length, 0);
});
