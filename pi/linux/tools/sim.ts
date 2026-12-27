#!/usr/bin/env node
// Langzeit-Simulation mit virtueller Zeit: der ECHTE Regler (src/regulator.ts) laeuft gegen simulierte Geraete,
// simulierte PV und Hauslast. Mehrere Stunden Tagesverlauf rechnen in Sekunden bis wenigen Minuten.
//   node tools/sim.ts              alle Szenarien, Vergleich mit tests/sim-baseline.json
//   node tools/sim.ts tag wolken   nur diese Szenarien (tag wolken lag ausfall nacht batterielos)
//   node tools/sim.ts --update     Baseline neu schreiben (nur wenn die Aenderung gewollt ist)
// Aussage: "Verhalten unveraendert" (Spur-Hash identisch) bzw. welche Kennzahlen sich geaendert haben.
// Das ist ein Regressions-/Stabilitaetstest mit einfachem Geraetemodell, kein Nachweis der Hardware-Physik.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_REGULATION } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { AppConfig } from "../src/core/types.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

// ---------------- virtuelle Uhr ----------------
const RealDate = Date;
let vnow = 0;
class VDate extends RealDate {
  constructor(...a: unknown[]) {
    if (a.length === 0) super(vnow);
    else super(...(a as [number]));
  }
  static now(): number { return vnow; }
}
(globalThis as { Date: unknown }).Date = VDate;
(globalThis as { fetch: unknown }).fetch = async () => { throw new Error("offline (Simulation)"); };

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- Szenarien ----------------
interface Scenario {
  name: string;
  title: string;
  start: [number, number];   // Stunde, Minute (virtuell)
  hours: number;
  seed: number;
  soc0: number;
  clouds: "klar" | "wechselhaft";
  reportLag: number;         // Zyklen Verzoegerung der gemeldeten Geraeteleistung (MQTT-Latenz), immer
  staleProb?: number;        // Wahrscheinlichkeit je Abruf, dass der Report 1 Zyklus zu alt ist (MQTT: Meldung kam noch nicht an)
  userCfg?: boolean;         // Regelparameter, minSoc und Monats-minSoc aus der echten Konfiguration (ZO_SIM_CONFIG oder Prod-config.json)
  real?: string;             // Datum eines echten Tages (tests/private/load-<datum>.json): echte Hauslast + echte PV statt Modell
  info?: boolean;            // Stresstest: Abweichungen nur als Hinweis ausgeben, nicht als Fehler zaehlen
  meterNoise: number;        // W
  noBatteryInverter?: boolean;
  sun?: [number, number];    // Sonnenauf-/untergang (Stunde), Standard Juni
  pvScale?: number;          // Anteil der PV-Spitze (Standard 0.78)
  date?: [number, number, number];  // Jahr, Monat(0-11), Tag
  outages?: Array<{ at: number; minutes: number; kind: "device" | "grid" | "nolevel"; dev?: number }>;  // at = Stunde des Tages
  expect: { inBand30: number; maxFlipsPerHour: number; importTol?: number };  // harte Untergrenzen (Anteil |Netz|<=30 W waehrend Regelung moeglich)
}

const SCENARIOS: Scenario[] = [
  { name: "tag", title: "Normaltag 06-20 Uhr (14 h)", start: [6, 0], hours: 14, seed: 11, soc0: 25, clouds: "klar", reportLag: 0, meterNoise: 6, expect: { inBand30: 0.72, maxFlipsPerHour: 40 } },
  { name: "wolken", title: "Wechselhaft 08-16 Uhr (8 h), PV-Spruenge", start: [8, 0], hours: 8, seed: 23, soc0: 40, clouds: "wechselhaft", reportLag: 0, meterNoise: 8, expect: { inBand30: 0.60, maxFlipsPerHour: 60 } },
  { name: "mqtt10", title: "MQTT-Jitter: 10 % der Geraete-Reports 1 Zyklus (4 s) zu alt, 10 h", start: [7, 0], hours: 10, seed: 37, soc0: 35, clouds: "wechselhaft", reportLag: 0, staleProb: 0.10, meterNoise: 8, expect: { inBand30: 0.55, maxFlipsPerHour: 120 } },
  { name: "mqtt30", title: "MQTT-Jitter: 30 % der Geraete-Reports 1 Zyklus (4 s) zu alt, 10 h", start: [7, 0], hours: 10, seed: 37, soc0: 35, clouds: "wechselhaft", reportLag: 0, staleProb: 0.30, meterNoise: 8, expect: { inBand30: 0.35, maxFlipsPerHour: 250 } },
  { name: "lag4s", title: "STRESS: Geraeteleistung stets 1 Zyklus (4 s) hinter dem Netzwert, 10 h", start: [7, 0], hours: 10, seed: 37, soc0: 35, clouds: "wechselhaft", reportLag: 1, meterNoise: 8, info: true, expect: { inBand30: 0.50, maxFlipsPerHour: 80 } },
  { name: "real22", title: "ECHTER Tag 22.12. (hohe Last, Ø 1064 W, Spitzen 4 kW), 24 h", start: [0, 0], hours: 24, seed: 5, soc0: 42, clouds: "klar", reportLag: 0, meterNoise: 4, real: "2026-12-22", userCfg: true, expect: { inBand30: 0, maxFlipsPerHour: 20, importTol: 0.12 } },
  { name: "real23", title: "ECHTER Tag 23.12. (Ø 568 W), 24 h", start: [0, 0], hours: 24, seed: 6, soc0: 48, clouds: "klar", reportLag: 0, meterNoise: 4, real: "2026-12-23", userCfg: true, expect: { inBand30: 0, maxFlipsPerHour: 20, importTol: 0.12 } },
  { name: "real25", title: "ECHTER Tag 25.12. (Ø 398 W), 24 h", start: [0, 0], hours: 24, seed: 7, soc0: 47, clouds: "klar", reportLag: 0, meterNoise: 4, real: "2026-12-25", userCfg: true, expect: { inBand30: 0, maxFlipsPerHour: 20, importTol: 0.12 } },
  { name: "real26", title: "ECHTER Tag 26.12. (Ø 397 W), 24 h", start: [0, 0], hours: 24, seed: 8, soc0: 52, clouds: "klar", reportLag: 0, meterNoise: 4, real: "2026-12-26", userCfg: true, expect: { inBand30: 0, maxFlipsPerHour: 20, importTol: 0.12 } },
  {
    name: "ausfall", title: "Ausfaelle: Geraet 12 min weg, Zaehler 90 s weg, Report ohne electricLevel 6 min", start: [9, 0], hours: 7, seed: 41, soc0: 45, clouds: "klar", reportLag: 0, meterNoise: 6,
    outages: [{ at: 10, minutes: 12, kind: "device", dev: 1 }, { at: 12, minutes: 1.5, kind: "grid" }, { at: 14, minutes: 6, kind: "nolevel", dev: 0 }],
    expect: { inBand30: 0.65, maxFlipsPerHour: 50 },
  },
  { name: "winter", title: "Wintertag 08-17 Uhr (9 h): wenig PV, hoher Netzbezug", start: [8, 0], hours: 9, seed: 79, soc0: 60, clouds: "wechselhaft", reportLag: 0, meterNoise: 8, sun: [8.1, 16.2], pvScale: 0.16, date: [2026, 11, 21], expect: { inBand30: 0.60, maxFlipsPerHour: 60 } },
  { name: "nacht", title: "Nacht 20-06 Uhr (10 h): nur Last, Speicher leer laufen", start: [20, 0], hours: 10, seed: 53, soc0: 30, clouds: "klar", reportLag: 0, meterNoise: 6, expect: { inBand30: 0.55, maxFlipsPerHour: 40 } },
  { name: "batterielos", title: "Mit batterielosem Wechselrichter 08-18 Uhr (10 h)", start: [8, 0], hours: 10, seed: 67, soc0: 50, clouds: "wechselhaft", reportLag: 0, meterNoise: 6, noBatteryInverter: true, expect: { inBand30: 0.60, maxFlipsPerHour: 60 } },
];

// ---------------- Welt ----------------
interface SimDev {
  id: string; label: string; ip: string; sn: string;
  capWh: number; maxOut: number; maxIn: number; solarShare: number; solarCap: number;
  battery: boolean;
  soc: number; minSoc: number;
  acMode: number; outputLimit: number; inputLimit: number;
  acOut: number; acIn: number; solar: number; packCharge: number; packDischarge: number;
  pending: Array<{ at: number; props: Record<string, number> }>;
  hist: Array<{ out: number; inp: number; solar: number; charge: number; discharge: number }>;
  offline: boolean; noLevel: boolean;
}

function mkDev(i: number, label: string, capKwh: number, maxOut: number, maxIn: number, share: number, solarCap: number, soc: number, battery = true): SimDev {
  return {
    id: "d" + i, label, ip: "sim-" + i, sn: "SIM" + i, capWh: capKwh * 1000, maxOut, maxIn, solarShare: share, solarCap, battery,
    soc, minSoc: 10, acMode: 1, outputLimit: 0, inputLimit: 0, acOut: 0, acIn: 0, solar: 0, packCharge: 0, packDischarge: 0,
    pending: [], hist: [], offline: false, noLevel: false,
  };
}

function loadProfile(hour: number, r: () => number, state: { spikeUntil: number; spikeW: number; t: number }): number {
  let w = 210 + 25 * Math.sin(hour * 3.1);
  if (((hour * 60) % 40) < 10) w += 110;                                  // Kuehlschrank
  const bump = (h0: number, h1: number, p: number) => { if (hour >= h0 && hour < h1) w += p; };
  bump(6.8, 7.3, 1400); bump(12, 12.4, 1900); bump(17.8, 19.6, 750 + 450 * Math.sin(hour * 11));
  if (state.t > state.spikeUntil && r() < 3 / 3600 * 4) { state.spikeUntil = state.t + 10 + r() * 110; state.spikeW = 300 + r() * 2700; }
  if (state.t <= state.spikeUntil) w += state.spikeW;
  return w;
}

function pvFraction(hour: number, sun?: [number, number]): number {
  const sr = sun ? sun[0] : 4.8, ss = sun ? sun[1] : 21.3;
  if (hour <= sr || hour >= ss) return 0;
  return Math.pow(Math.sin(Math.PI * (hour - sr) / (ss - sr)), 1.3);
}

interface Result {
  hours: number; cycles: number; wallSec: number;
  importKwh: number; exportKwh: number; avgAbsGrid: number; p95AbsGrid: number; inBand30: number;
  writesPerHour: number; flipsPerHour: number; socMin: number; socEnd: number[];
  errors: number; maxGridStep: number; traceHash: string; invariants: string[]; ref?: string; refImport?: number;
}

async function runScenario(sc: Scenario): Promise<Result | null> {
  let rd: { date: string; dt: number; soc0: number; ref?: { regel_im_band_pct: number; grid_import_kwh: number; grid_export_kwh: number; soc_min: number; soc_max: number; discharge_kwh: number; charge_kwh: number; home_kwh: number } | null; home: number[]; pv: number[] } | null = null;
  if (sc.real) {
    const f = new URL(`../tests/private/load-${sc.real}.json`, import.meta.url).pathname;
    if (!existsSync(f)) return null;
    rd = JSON.parse(readFileSync(f, "utf8"));
    sc = { ...sc, soc0: rd!.soc0, date: sc.date ?? (sc.real.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))) as [number, number, number]) };
  }
  const wall0 = process.hrtime.bigint();
  const r = rng(sc.seed);
  const r2 = rng(sc.seed + 1000);
  const base = new RealDate(...(sc.date ?? [2026, 5, 21]) as [number, number, number], sc.start[0], sc.start[1], 0).getTime();
  vnow = base;
  const devs: SimDev[] = [
    mkDev(0, "SF2400 Schuppen", 8.16, 2400, 2400, 2000, 2400, sc.soc0),
    mkDev(1, "SF2400 Carport", 11.04, 2400, 2400, 3840, 3600, sc.soc0),
    mkDev(2, "SF800", 1.92, 800, 1200, 2000, 1200, sc.soc0),
  ];
  if (sc.noBatteryInverter) devs.push(mkDev(3, "Hyper ohne Akku", 0, 1200, 0, 1305, 1300, 100, false));
  const totShare = devs.reduce((s, d) => s + d.solarShare, 0);
  const DT = 4;                                   // Sekunden je Zyklus (Regler-Intervall)
  const steps = rd ? Math.min(Math.round(sc.hours * 3600 / DT), rd.home.length) : Math.round(sc.hours * 3600 / DT);
  let step = 0;
  let gridNow = 0;
  const stateLoad = { spikeUntil: -1, spikeW: 0, t: 0 };
  let outageGrid = false;
  let cloud = 1, cloudTarget = 1, cloudT = 0;

  const rep = (d: SimDev): DeviceReport => {
    const lagN = sc.reportLag + (sc.staleProb && r2() < sc.staleProb ? 1 : 0);
    const h = d.hist[Math.max(0, d.hist.length - 1 - lagN)] ?? { out: 0, inp: 0, solar: 0, charge: 0, discharge: 0 };
    const soc = d.battery ? Math.round(d.soc) : null;
    const lim = !d.battery ? null : d.soc <= d.minSoc ? 2 : d.soc >= 99.5 ? 1 : 0;
    return {
      serial: d.sn, soc: d.noLevel ? null : soc, socLimit: d.noLevel ? null : lim, socStatus: 0, gridReverse: 1, acMode: d.acMode,
      outputHomePower: Math.round(h.out), gridInputPower: Math.round(h.inp), solarPower: Math.round(h.solar),
      outputPackPower: Math.round(h.charge), packInputPower: Math.round(h.discharge), socSet: 1000, packNum: d.battery ? 3 : 0,
      packs: [], gridOffMode: 0, gridOffPower: 0, isError: 0, heatState: 0, rssi: -55, zenPower: Math.round(h.out - h.inp), repCapacity: null,
    };
  };
  const io: RegulatorIo = {
    async readGrid() {
      if (outageGrid) throw new Error("Zaehler nicht erreichbar (Simulation)");
      return Math.round(gridNow);
    },
    async readDevice(ip: string) {
      const d = devs.find((x) => x.ip === ip);
      if (!d || d.offline) throw new Error("Geraet nicht erreichbar (Simulation)");
      return rep(d);
    },
    async writeDevice(ip: string, _sn: string, props: Record<string, number>) {
      const d = devs.find((x) => x.ip === ip);
      if (!d || d.offline) throw new Error("Geraet nicht erreichbar (Simulation)");
      d.pending.push({ at: step + 1, props: { ...props } });
      writes += 1;
    },
  };

  let userCfg: Record<string, unknown> | null = null;
  if (sc.userCfg) {
    const f = process.env.ZO_SIM_CONFIG ?? new URL("../data/config.json", import.meta.url).pathname;
    if (!existsSync(f)) return null;
    userCfg = JSON.parse(readFileSync(f, "utf8"));
  }
  const ucDevs = (userCfg?.devices ?? []) as Array<{ minSoc?: number }>;
  const cfg: AppConfig = {
    port: 0, dryRun: false,
    grid: { type: "shelly3em", ip: "sim", emId: 0 },
    devices: devs.map((d, i) => ({
      id: d.id, label: d.label, ip: d.ip, minSoc: ucDevs[i]?.minSoc ?? 10, maxSoc: 100, dischargeAllowed: true, reverse: true,
      maxInputPower: d.maxIn || 2400, maxOutput: d.maxOut, inputLimit: 0, gridOffMode: 0, capacityKwh: d.capWh / 1000,
      ...(d.battery ? {} : { battery: false }),
    })),
    regulation: { ...structuredClone(userCfg ? (userCfg.regulation as typeof DEFAULT_REGULATION) : DEFAULT_REGULATION), intervalMs: DT * 1000 },
    ...(userCfg?.schedule ? { schedule: userCfg.schedule as AppConfig["schedule"] } : {}),
  };
  const setpoint = Number((cfg.regulation as { setpoint?: number }).setpoint ?? 0);
  const sched = (userCfg?.schedule ?? null) as { minSoc?: { enabled?: boolean; values?: number[] } } | null;
  const month = new RealDate(base).getMonth();
  const regMin = sched?.minSoc?.enabled && sched.minSoc.values ? Number(sched.minSoc.values[month]) : (cfg.devices[0].minSoc ?? 10);
  const reg = new Regulator(prepare(cfg), io);

  let writes = 0, errors = 0, flips = 0, lastSign = 0, maxStep = 0, lastGrid = 0;
  let impWh = 0, expWh = 0, sumAbs = 0, inBand = 0, regSteps = 0;
  const absGrids: number[] = [];
  const hash = createHash("sha256");
  const invariants: string[] = [];
  let socMin = 100;

  for (step = 0; step < steps; step++) {
    vnow += DT * 1000;
    const tsec = step * DT;
    const hour = (sc.start[0] + sc.start[1] / 60) + tsec / 3600;
    const hod = hour % 24;
    stateLoad.t = tsec;
    // Wolken
    if (sc.clouds === "wechselhaft") {
      if (tsec >= cloudT) { cloudTarget = r() < 0.45 ? 0.15 + r() * 0.35 : 0.8 + r() * 0.2; cloudT = tsec + 40 + r() * 260; }
      cloud += (cloudTarget - cloud) * 0.25;
    } else cloud = 1;
    // Ausfaelle
    outageGrid = false;
    for (const d of devs) { d.offline = false; d.noLevel = false; }
    for (const o of sc.outages ?? []) {
      const a = o.at, b = o.at + o.minutes / 60;
      if (hod >= a && hod < b) {
        if (o.kind === "grid") outageGrid = true;
        else if (o.kind === "device" && o.dev !== undefined) devs[o.dev].offline = true;
        else if (o.kind === "nolevel" && o.dev !== undefined) devs[o.dev].noLevel = true;
      }
    }
    const load = rd ? rd.home[step] : loadProfile(hod, r, stateLoad);
    const pvTot = rd ? rd.pv[step] : pvFraction(hod, sc.sun) * (sc.pvScale ?? 0.78) * 7840 * cloud;
    // Befehle anwenden, Rampen, Leistungen
    let outSum = 0, inSum = 0;
    for (const d of devs) {
      for (let i = d.pending.length - 1; i >= 0; i--) {
        if (d.pending[i].at <= step) {
          const p = d.pending[i].props;
          if (p.acMode !== undefined) d.acMode = p.acMode;
          if (p.outputLimit !== undefined) d.outputLimit = p.outputLimit;
          if (p.inputLimit !== undefined) d.inputLimit = p.inputLimit;
          d.pending.splice(i, 1);
        }
      }
      d.solar = Math.min(d.solarCap, pvTot * d.solarShare / totShare);
      const full = d.battery && d.soc >= 99.5, empty = d.battery && d.soc <= d.minSoc;
      let tOut = d.acMode === 2 ? Math.min(d.outputLimit, d.maxOut) : 0;
      let tIn = d.acMode === 1 ? Math.min(d.inputLimit, d.maxIn) : 0;
      if (!d.battery) { tOut = Math.min(tOut, d.solar); tIn = 0; }
      else if (empty) tOut = Math.min(tOut, d.solar);
      if (full) tIn = 0;
      const ramp = 1000;
      d.acOut += Math.max(-ramp, Math.min(ramp, tOut - d.acOut));
      d.acIn += Math.max(-ramp, Math.min(ramp, tIn - d.acIn));
      const viaSolar = Math.min(d.solar, d.acOut);
      const fromBat = d.acOut - viaSolar;
      let chargeSolar = d.battery && !full ? d.solar - viaSolar : 0;
      d.packCharge = chargeSolar + d.acIn * 0.95;
      d.packDischarge = fromBat / 0.95;
      outSum += d.acOut; inSum += d.acIn;
    }
    gridNow = load - outSum + inSum + (r() - 0.5) * 2 * sc.meterNoise;
    for (const d of devs) {
      d.hist.push({ out: d.acOut, inp: d.acIn, solar: d.solar, charge: d.packCharge, discharge: d.packDischarge });
      if (d.hist.length > 8) d.hist.shift();
    }
    // Regler
    const logBefore = reg.getLogs(0).lines.length;
    await reg.cycle();
    for (const l of reg.getLogs(logBefore).lines) if (/Zyklus-Fehler|Exception|TypeError|NaN/.test(l)) { errors += 1; if (invariants.length < 5) invariants.push("Log: " + l.slice(0, 120)); }
    // Akku integrieren
    for (const d of devs) {
      if (!d.battery) continue;
      d.soc += ((d.packCharge - d.packDischarge) * DT / 3600) / d.capWh * 100;
      d.soc = Math.max(0, Math.min(100, d.soc));
      socMin = Math.min(socMin, d.soc);
      if (!Number.isFinite(d.soc)) invariants.push("SoC NaN " + d.label);
    }
    // Kennzahlen (Netz nach Wirkung der Geraete: Zaehlerwert des naechsten Takts ~ gridNow)
    const g = gridNow;
    impWh += Math.max(0, g) * DT / 3600; expWh += Math.max(0, -g) * DT / 3600;
    const dev0 = g - setpoint;   // Abweichung vom Regel-Sollwert (Netzbezug-Ziel)
    const canReg = dev0 > 0 ? devs.some((d) => (d.battery ? d.soc > regMin + 1 : d.solar > 50) && !d.offline) : devs.some((d) => d.battery && d.soc < 99 && !d.offline);
    if (canReg && !outageGrid && step > 60) { regSteps += 1; sumAbs += Math.abs(dev0); absGrids.push(Math.abs(dev0)); if (Math.abs(dev0) <= 30) inBand += 1; }
    const sgn = g > 60 ? 1 : g < -60 ? -1 : 0;
    if (sgn !== 0 && lastSign !== 0 && sgn !== lastSign) flips += 1;
    if (sgn !== 0) lastSign = sgn;
    maxStep = Math.max(maxStep, Math.abs(g - lastGrid)); lastGrid = g;
    if (step % 15 === 0) hash.update(devs.map((d) => `${Math.round(d.acOut / 25)},${Math.round(d.acIn / 25)},${Math.round(d.soc)}`).join("|") + ";");
  }
  for (const d of devs) {
    if (d.battery && d.soc < d.minSoc - 2) invariants.push(`${d.label}: SoC ${d.soc.toFixed(1)} % unter minSoc`);
  }
  absGrids.sort((a, b) => a - b);
  const res: Result = {
    hours: sc.hours, cycles: steps, wallSec: Number(process.hrtime.bigint() - wall0) / 1e9,
    importKwh: impWh / 1000, exportKwh: expWh / 1000, avgAbsGrid: regSteps ? sumAbs / regSteps : 0,
    p95AbsGrid: absGrids.length ? absGrids[Math.floor(absGrids.length * 0.95)] : 0, inBand30: regSteps ? inBand / regSteps : 0,
    writesPerHour: writes / sc.hours, flipsPerHour: flips / sc.hours, socMin, socEnd: devs.filter((d) => d.battery).map((d) => Math.round(d.soc)),
    errors, maxGridStep: maxStep, traceHash: hash.digest("hex").slice(0, 12), invariants,
    ref: rd?.ref ? `ECHT: Import ${rd.ref.grid_import_kwh.toFixed(1)} kWh, SoC ${Math.round(rd.ref.soc_min)}–${Math.round(rd.ref.soc_max)} %, im ±30-W-Band ${Math.round(rd.ref.regel_im_band_pct)} %` : undefined,
    refImport: rd?.ref?.grid_import_kwh,
  };
  return res;
}

// ---------------- Lauf + Vergleich ----------------
const say = console.log.bind(console);
console.log = () => {};
const args = process.argv.slice(2);
const update = args.includes("--update");
const wanted = args.filter((a) => !a.startsWith("--"));
const todo = SCENARIOS.filter((s) => wanted.length === 0 || wanted.includes(s.name));
const BASE = new URL("../tests/sim-baseline.json", import.meta.url).pathname;
const BASE_REAL = new URL("../tests/sim-baseline-real.json", import.meta.url).pathname;   // privat (gitignored)
const loadJson = (f: string): Record<string, Result> => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {});
const baseline: Record<string, Result> = { ...loadJson(BASE), ...loadJson(BASE_REAL) };
const out: Record<string, Result> = { ...baseline };
let fails = 0;
const f1 = (n: number) => n.toFixed(1);

for (const sc of todo) {
  const res = await runScenario(sc);
  if (!res) { say(`SKIP ${sc.name.padEnd(11)} ${sc.title} (tests/private/load-${sc.real}.json fehlt: node tools/sim-export-load.ts ${sc.real})`); continue; }
  out[sc.name] = res;
  const fail: string[] = [];
  if (res.errors > 0) fail.push(`${res.errors} Zyklus-Fehler im Log`);
  if (res.invariants.length) fail.push(...res.invariants);
  if (res.inBand30 < sc.expect.inBand30) fail.push(`Regelguete ${(res.inBand30 * 100).toFixed(0)} % im ±30-W-Band (Soll ≥ ${(sc.expect.inBand30 * 100).toFixed(0)} %)`);
  if (res.flipsPerHour > sc.expect.maxFlipsPerHour) fail.push(`Schwingen: ${f1(res.flipsPerHour)} Vorzeichenwechsel/h (Soll ≤ ${sc.expect.maxFlipsPerHour})`);
  if (res.refImport !== undefined && sc.expect.importTol !== undefined) {
    const dev = Math.abs(res.importKwh - res.refImport) / Math.max(res.refImport, 0.1);
    if (dev > sc.expect.importTol) fail.push(`Netzbezug weicht ${(dev * 100).toFixed(0)} % vom echten Tag ab (Soll ≤ ${(sc.expect.importTol * 100).toFixed(0)} %)`);
  }
  const b = baseline[sc.name];
  let cmp = "keine Baseline";
  if (b) {
    if (b.traceHash === res.traceHash) cmp = "IDENTISCH zur Baseline";
    else {
      const d = (k: keyof Result) => `${k} ${typeof b[k] === "number" ? (b[k] as number).toFixed(2) : b[k]} -> ${typeof res[k] === "number" ? (res[k] as number).toFixed(2) : res[k]}`;
      cmp = `ABWEICHUNG (${d("importKwh")}, ${d("inBand30")}, ${d("writesPerHour")}, ${d("flipsPerHour")})`;
    }
  }
  const tag = fail.length ? (sc.info ? "INFO" : "FAIL") : "OK  ";
  say(`${tag} ${sc.name.padEnd(11)} ${sc.title}`);
  say(`     ${res.hours} h virtuell in ${res.wallSec.toFixed(1)} s | Netzbezug ${f1(res.importKwh)} kWh, Einspeisung ${f1(res.exportKwh)} kWh | |Abw. vom Sollwert| Ø ${f1(res.avgAbsGrid)} W, p95 ${f1(res.p95AbsGrid)} W | im ±30-W-Band ${(res.inBand30 * 100).toFixed(0)} %`);
  say(`     Writes ${f1(res.writesPerHour)}/h | Vorzeichenwechsel ${f1(res.flipsPerHour)}/h | größter Netzsprung ${f1(res.maxGridStep)} W | SoC min ${f1(res.socMin)} %, Ende ${res.socEnd.join("/")} % | ${cmp}`);
  if (res.ref) say(`     Vergleich ${res.ref} | SIM: Import ${f1(res.importKwh)} kWh, SoC ${f1(res.socMin)}–${f1(Math.max(...res.socEnd))} % (Ende)`);
  for (const f of fail) say("     " + (sc.info ? "• " : "✖ ") + f);
  if (fail.length && !sc.info) fails += 1;
}
if (update) {
  const realNames = new Set(SCENARIOS.filter((x) => x.real).map((x) => x.name));
  const pick = (real: boolean) => Object.fromEntries(Object.entries(out).filter(([k]) => realNames.has(k) === real));
  writeFileSync(BASE, JSON.stringify(pick(false), null, 1) + "\n");
  if (Object.keys(pick(true)).length) writeFileSync(BASE_REAL, JSON.stringify(pick(true), null, 1) + "\n");
  say("Baseline geschrieben: tests/sim-baseline.json (+ sim-baseline-real.json, privat)");
}
say(fails ? `\nErgebnis: ${fails} Szenario(en) mit Fehlern` : "\nErgebnis: alle Szenarien bestanden");
process.exit(fails ? 1 : 0);
