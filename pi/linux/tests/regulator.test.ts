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

test("Gerät ohne Akku (kein electricLevel): bleibt erreichbar, gilt als voll (100 %, socLimit 1) und kann einspeisen", async () => {
  const cfg = makeCfg(false);
  cfg.devices[0].battery = false;                       // explizit: reiner Wechselrichter
  cfg.regulation.idleSkip.enabled = false;
  let load = 600, out = 0;
  const io = {
    gridCalls: 0, writes: [] as any[],
    async readGrid() { return load - out; },
    async readDevice() { return report({ soc: null, socLimit: null, acMode: 2, outputHomePower: out, zenPower: out, packNum: null }); },
    async writeDevice(_ip: string, _sn: string, props: Record<string, number>) { out = props.acMode === 2 ? props.outputLimit : 0; (io.writes as any[]).push(props); },
  } as MockIo;
  const reg = new Regulator(prepare(cfg), io);
  for (let i = 0; i < 8; i++) await reg.cycle();
  const d = reg.getSnapshot().devices[0];
  assert.equal(d.available, true, "nicht offline");
  assert.equal(d.soc, 100);
  assert.equal(d.socLimit, 1, "voll -> wird nie geladen");
  assert.ok(out > 300, "speist ein (out=" + out + ")");
  assert.ok(!(io.writes as any[]).some((w) => "socSet" in w || "minSoc" in w), "keine SoC-Grenzen an ein Gerät ohne Akku schreiben");
  load = -800;                                          // Überschuss: ein Gerät ohne Akku darf nicht laden
  for (let i = 0; i < 8; i++) await reg.cycle();
  assert.equal(out, 0, "kein Laden/Einspeisen bei Überschuss");
});

test("Automatische Erkennung: ohne je ein electricLevel -> erst nach 150 s als Gerät ohne Akku; vorher weder entladen noch laden", async () => {
  const cfg = makeCfg(false);
  cfg.regulation.idleSkip.enabled = false;
  let out = 0;
  const io = {
    gridCalls: 0, writes: [] as any[],
    async readGrid() { return 500 - out; },
    async readDevice() { return report({ soc: null, socLimit: null, acMode: 2, outputHomePower: out, zenPower: out, packNum: null }); },
    async writeDevice(_ip: string, _sn: string, props: Record<string, number>) { out = props.acMode === 2 ? props.outputLimit : 0; },
  } as MockIo;
  const realNow = Date.now;
  let t = realNow();
  Date.now = () => t;
  try {
    const reg = new Regulator(prepare(cfg), io);
    for (let i = 0; i < 5; i++) { await reg.cycle(); t += 4000; }
    let d = reg.getSnapshot().devices[0];
    assert.equal(d.available, true, "während der Erkennung nicht offline");
    assert.equal(out, 0, "SoC unbekannt -> nicht regeln (kein Entladen, kein Laden)");
    t += 150000;
    for (let i = 0; i < 6; i++) { await reg.cycle(); t += 4000; }
    d = reg.getSnapshot().devices[0];
    assert.equal(d.soc, 100);
    assert.ok(out > 300, "nach der Erkennung speist das Gerät ein (out=" + out + ")");
  } finally { Date.now = realNow; }
});

test("Akku-Gerät mit kurzem Teil-Report (ohne electricLevel) behält den letzten SoC", async () => {
  const cfg = makeCfg(false);
  let partial = false;
  const io = {
    gridCalls: 0, writes: [] as any[],
    async readGrid() { return 0; },
    async readDevice() { return report({ soc: partial ? null : 55 }); },
    async writeDevice() {},
  } as MockIo;
  const reg = new Regulator(prepare(cfg), io);
  await reg.cycle();
  partial = true;
  for (let i = 0; i < 3; i++) await reg.cycle();
  const d = reg.getSnapshot().devices[0];
  assert.equal(d.soc, 55, "SoC bleibt erhalten");
  assert.equal(d.available, true);
});

test("Manuelles Entladen/Laden: wird bei erreichter Grenze abgelehnt, Auto-Stopp merkt den Grund (kein stilles Zurueckspringen)", async () => {
  const cfg = makeCfg(false);
  cfg.regulation.idleSkip.enabled = false;
  let soc = 8;
  const io = {
    gridCalls: 0, writes: [] as any[],
    async readGrid() { return 0; },
    async readDevice() { return report({ soc, socLimit: soc >= 100 ? 1 : soc <= 10 ? 2 : 0, acMode: 1 }); },
    async writeDevice() {},
  } as MockIo;
  const reg = new Regulator(prepare(cfg), io);
  await reg.cycle();
  // leer (soc <= minSoc): Entladen wird abgelehnt, nichts wird gestartet
  await assert.rejects(reg.startManualDischarge(0, 300), /nicht über minSoc 10/);
  assert.equal(reg.getSnapshot().devices[0].manualDischargeW, 0);
  // voll: Laden wird abgelehnt
  soc = 100; await reg.cycle();
  await assert.rejects(reg.startManual(0, 300), /Akku ist voll/);
  assert.equal(reg.getSnapshot().devices[0].manualActive, false);
  // normal: Start klappt; faellt der Akku waehrend des Betriebs auf minSoc, endet es MIT Begruendung
  soc = 60; await reg.cycle();
  await reg.startManualDischarge(0, 300);
  assert.equal(reg.getSnapshot().devices[0].manualDischargeW, 300);
  soc = 9;
  for (let i = 0; i < 3; i++) await reg.cycle();
  const d = reg.getSnapshot().devices[0];
  assert.equal(d.manualDischargeW, 0, "automatisch beendet");
  assert.match(String(d.manualNote), /automatisch beendet.*minSoc 10 %|Entladesperre/, "Grund im Snapshot: " + d.manualNote);
  // neuer Start loescht den Hinweis
  soc = 60; await reg.cycle();
  await reg.startManualDischarge(0, 300);
  assert.equal(reg.getSnapshot().devices[0].manualNote, null);
});

test("Snapshot: Anbindung je Gerät (HTTP lokal / MQTT lokaler Broker / Zendure-Cloud)", async () => {
  const cfg = makeCfg(false);
  cfg.devices = [
    { ...cfg.devices[0], id: "h", label: "H" },
    { ...cfg.devices[0], id: "m", label: "M", transport: "mqtt", prodkey: "p1", deviceId: "d1" },
    { ...cfg.devices[0], id: "c", label: "C", transport: "mqtt", via: "cloud", prodkey: "p2", deviceId: "d2" },
  ];
  const reg = new Regulator(prepare(cfg), { gridCalls: 0, writes: [], async readGrid() { return 0; }, async readDevice() { return report(); }, async writeDevice() {} } as MockIo);
  assert.deepEqual(reg.getSnapshot().devices.map((d) => d.connection), ["http", "mqtt", "cloud"]);
});
