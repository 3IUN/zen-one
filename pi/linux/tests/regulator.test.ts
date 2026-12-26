import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { AppConfig } from "../src/core/types.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

function makeCfg(dryRun: boolean): AppConfig {
  return {
    port: 8080,
    dryRun,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      {
        id: "a",
        label: "Testgeraet",
        ip: "10.0.0.2",
        minSoc: 10,
        maxSoc: 100,
        dischargeAllowed: true,
        reverse: true,
        maxInputPower: 2400,
        maxOutput: 2400,
        inputLimit: 0,
        gridOffMode: 0,
      },
    ],
    regulation: { ...structuredClone(DEFAULT_REGULATION) },
  };
}

function report(over: Partial<DeviceReport> = {}): DeviceReport {
  return {
    serial: "SN123",
    soc: 60,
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
    ...over,
  };
}

interface MockIo extends RegulatorIo {
  writes: Array<{ ip: string; sn: string; props: Record<string, number> }>;
  gridCalls: number;
}

function mockIo(opts: { grid?: number | (() => number); rep?: DeviceReport } = {}): MockIo {
  const io: MockIo = {
    writes: [],
    gridCalls: 0,
    async readGrid() {
      io.gridCalls += 1;
      const g = opts.grid ?? 500;
      if (typeof g === "function") return g();
      if (!Number.isFinite(g)) throw new Error("boom");
      return g;
    },
    async readDevice() {
      return opts.rep ?? report();
    },
    async writeDevice(ip, sn, props) {
      io.writes.push({ ip, sn, props });
    },
  };
  return io;
}

test("dryRun-Zyklus: berechnet Sollwert, schreibt aber nicht", async () => {
  const io = mockIo({ grid: 500 });
  const reg = new Regulator(prepare(makeCfg(true)), io);
  await reg.cycle();

  const snap = reg.getSnapshot();
  assert.equal(snap.dryRun, true);
  assert.equal(snap.grid.power, 500);
  assert.equal(snap.grid.online, true);
  assert.equal(snap.devices[0].available, true);
  assert.equal(snap.devices[0].soc, 60);
  assert.equal(snap.devices[0].target, 500);
  assert.equal(io.writes.length, 0, "dryRun darf keinen Write auslösen");

  const logs = reg.getLogs(0);
  assert.ok(logs.lines.some((l) => l.includes("Netzsaldo: 500 W")));
  assert.ok(logs.lines.some((l) => l.includes("DRYRUN")));
});

test("scharfer Zyklus: schreibt acMode 2 / outputLimit 500 und merkt sich das", async () => {
  const io = mockIo({ grid: 500 });
  const reg = new Regulator(prepare(makeCfg(false)), io);
  await reg.cycle();

  const ctrl = () => io.writes.filter((w) => "acMode" in w.props);
  assert.equal(ctrl().length, 1);
  assert.deepEqual(io.writes.find((w) => "minSoc" in w.props)?.props, { minSoc: 100, socSet: 1000 });
  assert.deepEqual(ctrl()[0].props, { acMode: 2, outputLimit: 500, inputLimit: 0, smartMode: 1 });
  assert.equal(ctrl()[0].ip, "10.0.0.2");
  assert.equal(ctrl()[0].sn, "SN123");

  const snap = reg.getSnapshot();
  assert.equal(snap.devices[0].acMode, 2);
  assert.equal(snap.devices[0].outputLimit, 500);

  // zweiter Zyklus mit fast gleichem Netzsaldo → Hysterese verhindert weiteren Write
  const before = io.writes.length;
  await reg.cycle();
  assert.equal(io.writes.length, before);
});

test("Einspeisung: schreibt Laden (acMode 1, inputLimit 300)", async () => {
  const io = mockIo({ grid: -300 });
  const reg = new Regulator(prepare(makeCfg(false)), io);
  await reg.cycle();
  const ctrl = io.writes.filter((w) => "acMode" in w.props);
  assert.equal(ctrl.length, 1);
  assert.deepEqual(ctrl[0].props, { acMode: 1, outputLimit: 0, inputLimit: 300, smartMode: 1 });
  assert.equal(reg.getSnapshot().devices[0].outputLimit, -300);
});

test("Netzmessung defekt: Zyklus bricht ab, grid.online=false", async () => {
  const io = mockIo({ grid: NaN });
  const reg = new Regulator(prepare(makeCfg(false)), io);
  await reg.cycle();
  const snap = reg.getSnapshot();
  assert.equal(snap.grid.online, false);
  assert.equal(io.writes.length, 0);
  assert.ok(reg.getLogs(0).lines.some((l) => l.includes("Netzmessung Fehler")));
});

test("Gerät offline: kurzzeitige Aussetzer werden abgefedert, nach Grace-Cycles gilt es als offline", async () => {
  let fail = false;
  const io: MockIo = {
    writes: [],
    gridCalls: 0,
    async readGrid() {
      return 500;
    },
    async readDevice() {
      if (fail) throw new Error("HTTP 500");
      return {
        serial: "SN1",
        soc: 50,
        socLimit: 0,
        socStatus: 0,
        gridReverse: 1,
        zenPower: 300,
        solarPower: 0,
        outputHomePower: 300,
        gridInputPower: 0,
        outputPackPower: 0,
        packInputPower: 0,
        socSet: 0,
        packNum: 1,
      };
    },
    async writeDevice(ip, sn, props) {
      io.writes.push({ ip, sn, props });
    },
  };
  const reg = new Regulator(prepare(makeCfg(false)), io);

  // Erst erfolgreich gepollt -> Gerät verfügbar mit gültigen Werten
  await reg.cycle();
  let snap = reg.getSnapshot();
  assert.equal(snap.devices[0].available, true);
  assert.equal(snap.devices[0].zenPower, 300);

  // Kurzzeitiger Aussetzer wird abgefedert: verfügbar bleibt, letzter Wert wird gehalten, kein 0-Einbruch
  fail = true;
  await reg.cycle();
  snap = reg.getSnapshot();
  assert.equal(snap.devices[0].available, true);
  assert.equal(snap.devices[0].zenPower, 300);
  assert.ok(reg.getLogs(0).lines.some((l) => l.includes("Poll-Aussetzer")));

  // Während der Grace-Periode gilt das Gerät weiter als verfügbar (letzter Wert), Regler schreibt normal.
  const writesAfterAussetzer = io.writes.length;
  assert.ok(writesAfterAussetzer > 0);

  // Nach mehreren aufeinanderfolgenden Fehlversuchen gilt das Gerät als offline -> keine weiteren Writes
  await reg.cycle();
  await reg.cycle();
  snap = reg.getSnapshot();
  assert.equal(snap.devices[0].available, false);
  assert.equal(io.writes.length, writesAfterAussetzer);
  assert.ok(reg.getLogs(0).lines.some((l) => l.includes("Geraet nicht erreichbar")));
});

test("Sparmodus: nach mehreren unveränderten Zyklen wird der Geräte-Poll ausgesetzt", async () => {
  const io = mockIo({ grid: 0 });
  const cfg = makeCfg(true);
  cfg.regulation.idleSkip = { enabled: true, cyclesUnchanged: 3, maxSkipSeconds: 44 };
  const reg = new Regulator(prepare(cfg), io);

  for (let i = 0; i < 6; i++) await reg.cycle();
  const snap = reg.getSnapshot();
  assert.ok(snap.regulation.idleSkipRemaining > 0 || reg.getLogs(0).lines.some((l) => l.includes("Sparmodus")));
});

test("Intervall-Änderung per updateConfig greift am laufenden Timer", () => {
  const reg = new Regulator(prepare(makeCfg(true)), mockIo());
  reg.start();
  assert.equal(reg.timerMs, 4000);
  const cfg2 = makeCfg(true);
  cfg2.regulation.intervalMs = 6000;
  reg.updateConfig(prepare(cfg2));
  assert.equal(reg.timerMs, 6000);
  reg.stop();
});

test("Ladefenster: Gerät startet Laden nachträglich, wenn es erst später erreichbar ist", async () => {
  let calls = 0;
  const io = mockIo();
  io.readDevice = async () => {
    calls += 1;
    if (calls === 1) throw new Error("offline");
    return report({ soc: 50 });
  };
  const cfg = makeCfg(false);
  cfg.schedule = {
    enabled: true,
    outside: "locked",
    windows: [{ id: "w1", label: "Test", days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59", mode: "charge", chargePower: 800, soc: 90 }],
    excluded: [],
    minSoc: { enabled: false, values: new Array(12).fill(15) },
  };
  const reg = new Regulator(prepare(cfg), io);
  await reg.cycle(); // Gerät offline → Laden kann nicht starten
  assert.equal(io.writes.filter((w) => w.props.acMode === 1 && w.props.inputLimit > 0).length, 0);
  await reg.cycle(); // jetzt erreichbar → Laden wird im laufenden Fenster gestartet
  assert.ok(io.writes.some((w) => w.props.acMode === 1 && w.props.inputLimit > 0), "Laden muss nachträglich starten");
});

test("Off-Grid-Einspeisung (negativer gridOffPower) zählt als Solar", async () => {
  const io = mockIo({ grid: 0, rep: report({ solarPower: 401, gridOffPower: -213, outputPackPower: 614 } as DeviceReport) });
  const reg = new Regulator(prepare(makeCfg(true)), io);
  await reg.cycle();
  assert.equal(reg.getSnapshot().totals.pv, 614);
  assert.equal(reg.getSnapshot().devices[0].gridOffPower, -213);
});

test("Richtungswechsel-Cooldown: genau directionChangeHoldCycles Standby-Zyklen, dann Entladen (wie Surfer v5.4.0)", async () => {
  // Regressionstest: markWriteSuccess setzte den Cooldown-Zaehler nach dem Standby-Write zurueck und
  // verlaengerte jeden Richtungswechsel um einen Zyklus. Im Original zaehlt nur enforceDirectionCooldown.
  const cfg = makeCfg(false);
  cfg.regulation.idleSkip.enabled = false;
  let load = -600;
  let out = 0, inp = 0, mode = 1;
  const io: RegulatorIo = {
    gridCalls: 0,
    writes: [],
    async readGrid() { return load - out + inp; },
    async readDevice() {
      return report({ acMode: mode, outputHomePower: out, gridInputPower: inp, zenPower: mode === 2 ? out : -inp,
        packInputPower: out, outputPackPower: inp });
    },
    async writeDevice(_ip, _sn, props) {
      mode = props.acMode; out = props.outputLimit; inp = props.inputLimit;
      if (mode === 2) inp = 0; else out = 0;
    },
  } as MockIo;
  const reg = new Regulator(prepare(cfg), io);
  for (let i = 0; i < 15; i++) await reg.cycle();      // laedt stabil
  assert.ok(inp > 0 && out === 0, "laedt vor dem Wechsel (inp=" + inp + ")");
  load = 900;                                           // Richtungswechsel: jetzt Netzbezug
  let firstDischarge = 0;
  for (let c = 1; c <= 12 && !firstDischarge; c++) {
    await reg.cycle();
    if (out > 0) firstDischarge = c;
  }
  assert.equal(firstDischarge, 5, "4 Zyklen Standby (Cooldown), Entladen im 5. Zyklus - war: " + firstDischarge);
});
