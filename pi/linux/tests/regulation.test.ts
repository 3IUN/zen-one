import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_REGULATION } from "../src/config.ts";
import type { AppConfig, DeviceConfig, RegulatorState } from "../src/core/types.ts";
import { emptyRegulatorState } from "../src/core/types.ts";
import {
  applyOutputs,
  calculateTargets,
  isOutputWithinHysteresis,
  markWriteSuccess,
  planSignedPower,
  planWrite,
  prepare,
} from "../src/core/regulation.ts";

function dev(id: string, over: Partial<DeviceConfig> = {}): DeviceConfig {
  return {
    id,
    label: id,
    ip: `10.0.0.${id.length + 1}`,
    minSoc: 10,
    maxSoc: 100,
    dischargeAllowed: true,
    reverse: true,
    maxInputPower: 2400,
    maxOutput: 2400,
    inputLimit: 0,
    gridOffMode: 0,
    ...over,
  };
}

function makeCfg(devices: DeviceConfig[], over: Partial<AppConfig["regulation"]> = {}, dryRun = true): AppConfig {
  return {
    port: 8080,
    dryRun,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices,
    regulation: { ...structuredClone(DEFAULT_REGULATION), ...over },
  };
}

function onlineDevices(st: RegulatorState, socs: number[]): void {
  socs.forEach((soc, i) => {
    st.devices[i].available = true;
    st.devices[i].soc = soc;
    st.devices[i].zenPower = 0;
    st.devices[i].socLimit = 0;
    st.devices[i].socStatus = 0;
  });
}

test("planWrite / planSignedPower: Standby, Export, Laden", () => {
  assert.deepEqual(planWrite(0), { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 });
  assert.deepEqual(planWrite(500), { acMode: 2, outputLimit: 500, inputLimit: 0, smartMode: 1 });
  assert.deepEqual(planWrite(-300), { acMode: 1, outputLimit: 0, inputLimit: 300, smartMode: 1 });

  assert.equal(planSignedPower(planWrite(0)), 0);
  assert.equal(planSignedPower(planWrite(500)), 500);
  assert.equal(planSignedPower(planWrite(-300)), -300);
});

test("prepare: klemmt Parameter wie das Original", () => {
  const cfg = makeCfg([dev("a", { minSoc: 2, maxSoc: 200 })], {
    setpoint: 5000,
    hysteresis: 1,
    dampingFactor: 0.95,
    reverseStartupPower: 10,
    reverseStopPower: 30,
    dischargeStartupPower: 10,
    dischargeStopPower: 25,
    intervalMs: 100,
  });
  const { config, params } = prepare(cfg);
  assert.equal(config.regulation.setpoint, 1000);
  assert.equal(config.regulation.hysteresis, 5);
  assert.equal(config.regulation.dampingFactor, 0.8);
  assert.equal(config.regulation.intervalMs, 2000);
  assert.equal(config.regulation.reverseStartupPower, 45); // Stop (30) + 15
  assert.equal(config.regulation.dischargeStartupPower, 40); // Stop (25) + 15
  assert.equal(config.devices[0].minSoc, 5);
  assert.equal(config.devices[0].maxSoc, 100);
  assert.equal(params.jumpThreshold, 15); // min(3*5, 50)
  assert.equal(params.spreadTriggerCycles, 1);
});

test("Schnellpfad symmetrisch: jumpBothWays nutzt jumpFactor auch bei steigender Last", () => {
  const run = (both: boolean): number => {
    const { config, params } = prepare(
      makeCfg([dev("a")], { setpoint: 100, hysteresis: 8, dampingFactor: 0.8, jumpFactor: 0.9, jumpBothWays: both }),
    );
    const st = emptyRegulatorState(1);
    onlineDevices(st, [60]);
    st.gridPower = 500;
    calculateTargets(config, params, st, () => {});
    st.gridPower = 800; // Lastsprung +300 W
    return calculateTargets(config, params, st, () => {})![0];
  };
  // Schwellwert = min(3*8, 50) = 24 W
  // ohne Schnellpfad: 400 + 0.8 * 300 = 640 W
  // mit Schnellpfad:  400 + 0.9 * 300 = 670 W
  assert.equal(run(false), 640);
  assert.equal(run(true), 670);
});

test("Bezug 500 W → Entladen 500 W, dryRun simuliert den Write", () => {
  const { config, params } = prepare(makeCfg([dev("a")]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [60]);
  st.gridPower = 500;

  const logs: string[] = [];
  const targets = calculateTargets(config, params, st, (m) => logs.push(m));
  assert.deepEqual(targets, [500]);

  const writes = applyOutputs(config, params, st, targets!, (m) => logs.push(m));
  assert.equal(writes.length, 0, "dryRun darf nichts schreiben");
  assert.equal(st.devices[0].acMode, 2);
  assert.equal(st.devices[0].outputLimit, 500);
  assert.ok(logs.some((l) => l.includes("DRYRUN")));
  assert.ok(logs.some((l) => l.includes("Netzsaldo: 500 W")));
});

test("Einspeisung −300 W → Laden 300 W", () => {
  const { config, params } = prepare(makeCfg([dev("a")]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [60]);
  st.gridPower = -300;

  const logs: string[] = [];
  const targets = calculateTargets(config, params, st, (m) => logs.push(m));
  assert.deepEqual(targets, [-300]);

  applyOutputs(config, params, st, targets!, (m) => logs.push(m));
  assert.equal(st.devices[0].acMode, 1);
  assert.equal(st.devices[0].outputLimit, -300);
  assert.equal(st.devices[0].smartMode, 1);
});

test("Hysterese: gleicher Sollwert → kein neuer Write", () => {
  const { config, params } = prepare(makeCfg([dev("a")]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [60]);
  st.gridPower = 500;

  const t1 = calculateTargets(config, params, st, () => {});
  applyOutputs(config, params, st, t1!, () => {});
  assert.equal(st.devices[0].outputLimit, 500);

  // jetzt scharf … aber gleicher Zielwert
  const live = { ...config, dryRun: false };
  const st2 = st;
  st2.gridPower = 505;
  const t2 = calculateTargets(live, params, st2, () => {});
  const writes = applyOutputs(live, params, st2, t2!, () => {});
  assert.equal(writes.length, 0, "innerhalb der Hysterese → kein Write");
});

test("Hysterese: deutliche Änderung → Write", () => {
  const { config, params } = prepare(makeCfg([dev("a")]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [60]);
  st.gridPower = 500;
  const t1 = calculateTargets(config, params, st, () => {});
  applyOutputs(config, params, st, t1!, () => {});

  const live = { ...config, dryRun: false };
  st.gridPower = 900;
  const t2 = calculateTargets(live, params, st, () => {});
  const writes = applyOutputs(live, params, st, t2!, () => {});
  assert.equal(writes.length, 1);
  assert.equal(writes[0].plan.acMode, 2);
  assert.ok(writes[0].signed > 500);
});

test("SOC unter minSoc → Entladen gesperrt", () => {
  const { config, params } = prepare(makeCfg([dev("a", { minSoc: 45 })]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [40]);
  st.gridPower = 500;

  const targets = calculateTargets(config, params, st, () => {});
  assert.deepEqual(targets, [0]);
  assert.equal(st.devices[0].dischargeLocked, true);
});

test("SOC am maxSoc → kein Laden", () => {
  const { config, params } = prepare(makeCfg([dev("a")]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [100]);
  st.gridPower = -300;

  const targets = calculateTargets(config, params, st, () => {});
  assert.deepEqual(targets, [0]);
});

test("Verteilung: 3 Geräte, 1500 W → erst single, dann spread", () => {
  const { config, params } = prepare(makeCfg([dev("a"), dev("b"), dev("c")], { hysteresis: 5 }));
  const st = emptyRegulatorState(3);
  onlineDevices(st, [60, 60, 60]);
  st.gridPower = 1500;

  // Zyklus 1: noch single (Trigger-Zähler)
  const t1 = calculateTargets(config, params, st, () => {});
  assert.equal(st.discharge.mode, "single");
  assert.deepEqual(t1, [1500, 0, 0]);

  // Zyklus 2: spread → gleichmäßig
  const t2 = calculateTargets(config, params, st, () => {});
  assert.equal(st.discharge.mode, "spread");
  assert.deepEqual(t2, [500, 500, 500]);
});

test("isOutputWithinHysteresis erkennt Standby-Abweichung", () => {
  const { config, params } = prepare(makeCfg([dev("a")]));
  const st = emptyRegulatorState(1);
  onlineDevices(st, [60]);
  st.gridPower = 500;
  const t = calculateTargets(config, params, st, () => {});
  assert.equal(isOutputWithinHysteresis(config, st, t!), false); // noch kein Write simuliert
  applyOutputs(config, params, st, t!, () => {});
  assert.equal(isOutputWithinHysteresis(config, st, t!), true);
});

test("markWriteSuccess übernimmt Plan in den Zustand", () => {
  const st = emptyRegulatorState(1);
  markWriteSuccess(st, 0, planWrite(420));
  assert.equal(st.devices[0].acMode, 2);
  assert.equal(st.devices[0].outputLimit, 420);
  assert.equal(st.devices[0].realDirection, 2);
});

test("participates=false: Gerät nimmt weder am Laden noch am Entladen teil", () => {
  // zwei Geräte, beide voll verfügbar; nur b nimmt nicht an der Steuerung teil
  const { config, params } = prepare(makeCfg([dev("a"), dev("b", { participates: false })]));
  const st = emptyRegulatorState(2);
  onlineDevices(st, [60, 60]);
  st.gridPower = 1200; // Entladen nötig
  let writes = [] as { index: number }[];
  const t = calculateTargets(config, params, st, () => {});
  writes = applyOutputs(config, params, st, t!, () => {});
  // nur a darf beschrieben werden, b nie
  assert.ok(writes.every((w) => w.index === 0), `nur a darf schreiben, war: ${JSON.stringify(writes)}`);

  // Ladeseite: reverse wäre möglich, aber participates=false schließt b ebenfalls aus
  const st2 = emptyRegulatorState(2);
  onlineDevices(st2, [10, 10]);
  st2.gridPower = -800;
  const t2 = calculateTargets(config, params, st2, () => {});
  const writes2 = applyOutputs(config, params, st2, t2!, () => {});
  assert.ok(writes2.every((w) => w.index === 0), `nur a darf laden, war: ${JSON.stringify(writes2)}`);
});

test("prepare setzt participates-Default true", () => {
  const { config } = prepare(makeCfg([dev("a")]));
  assert.equal(config.devices[0].participates, true);
});

test("Nur Anzeige zählt nicht in die Ist-Summe (Insel-Hub speist in einen SF800 ein, Andre zen-one #4)", () => {
  // Kraftwerk liefert 224 W (darin steckt der Hub-Strom bereits), der Insel-Hub meldet zusätzlich ~97 W Ausgang. Netz: −100 W.
  const cfgNA = makeCfg([dev("kraftwerk"), dev("insel", { participates: false })]);
  const { config, params } = prepare(cfgNA);
  const st = emptyRegulatorState(2);
  onlineDevices(st, [93, 70]);
  st.devices[0].zenPower = 224;
  st.devices[1].zenPower = 97;
  st.gridPower = -100;
  const logs: string[] = [];
  const t = calculateTargets(config, params, st, (m) => logs.push(m))!;
  assert.ok(logs.some((l) => l.includes("Ist-Summe: 224 W")), logs.join("|"));
  assert.equal(t[1], 0);
  // Regelsignal = Netz − Sollwert + Ist-Summe (nur Teilnehmer), Sollwert aus DEFAULT_REGULATION
  assert.equal(t[0], Math.max(0, Math.round(-100 - config.regulation.setpoint + 224)));
});

test("Ohne Nur-Anzeige-Gerät bleibt die Ist-Summe unverändert (Teilnehmer zählen weiter)", () => {
  const { config, params } = prepare(makeCfg([dev("a"), dev("bb")]));
  const st = emptyRegulatorState(2);
  onlineDevices(st, [60, 50]);
  st.devices[0].zenPower = 100;
  st.devices[1].zenPower = 50;
  st.gridPower = 200;
  const logs: string[] = [];
  calculateTargets(config, params, st, (m) => logs.push(m));
  assert.ok(logs.some((l) => l.includes("Ist-Summe: 150 W")), logs.join("|"));
});
