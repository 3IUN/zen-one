import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import { sunTimes } from "../src/core/schedule.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";
import { StateStore } from "../src/store/state.ts";
import type { Notifier } from "../src/notify.ts";

class FakeNotifier {
  sent: string[] = [];
  send(t: string): void {
    this.sent.push(t);
  }
  setConfig(): void {}
  configured(): boolean {
    return true;
  }
}

function devCfg(over: Record<string, unknown> = {}) {
  return normalizeConfig({
    port: 0,
    dryRun: true,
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
    location: { lat: 52.611608, lon: 13.4377954 },
    ...over,
  });
}

function report(): DeviceReport {
  return {
    serial: "SN1",
    soc: 55,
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
    packNum: 1,
    packs: [],
    zenPower: 0,
  };
}

const io: RegulatorIo = {
  async readGrid() {
    return 0;
  },
  async readDevice() {
    return report();
  },
  async writeDevice() {},
};

test("Morgenbericht: SOC/Temp/Spannung, Entladung seit Sonnenuntergang, PV-Prognose, Tageswerte", () => {
  const fake = new FakeNotifier();
  const reg = new Regulator(prepare(devCfg()), io, { notifier: fake as unknown as Notifier });
  const calls: Array<[number, number]> = [];
  (reg as unknown as { stats: unknown }).stats = {
    energy: (f: number, t: number) => {
      calls.push([f, t]);
      return { pv_kwh: 1.23, grid_import_kwh: 2.34, grid_export_kwh: 0.12, charge_kwh: 0.5, discharge_kwh: 1.5, home_kwh: 4.2 };
    },
  };
  (reg as unknown as { forecast: unknown }).forecast = {
    source: "forecastsolar",
    today_kwh: 2.4,
    tomorrow_kwh: 3.1,
    now_w: 0,
    updated_at: 0,
  };
  const ds = reg.st.devices[0];
  ds.available = true;
  ds.soc = 55;
  ds.packs = [{ sn: "P1", soc: 55, minVolt: 3.4, maxVolt: 3.5, temp: 22 }];

  const now = new Date(2026, 11, 21, 8, 0, 0);
  const txt = (reg as unknown as { buildMorningReport(d: Date): string }).buildMorningReport(now);
  assert.match(txt, /Morgenbericht 21\.12\./);
  assert.match(txt, /SOC 55 %/);
  assert.match(txt, /Temp 22,0 °C/);
  assert.match(txt, /Spannung 3,40–3,50 V/);
  assert.match(txt, /entladen seit Sonnenuntergang: 1,50 kWh/);
  assert.match(txt, /PV-Prognose heute: 2,40 kWh/);
  assert.match(txt, /📊 20\.12\.: Solar 1,23 kWh · Haus 4,20 kWh/);
  // Solar steht nur in der Vortagszeile, nicht in der Abendbericht-Differenz
  assert.ok(!/seit Abendbericht:.*Solar/.test(txt));
  assert.match(txt, /Netz: Bezug 2,34 kWh · Einspeisung 0,12 kWh/);
  assert.ok(!/seit Abendbericht/.test(txt), "ohne letzten Abendbericht keine Differenz");

  // mit letztem Abendbericht: Differenz-Zeile
  const dir1 = mkdtempSync(join(tmpdir(), "zo-rep1-"));
  const state1 = new StateStore(join(dir1, "state.json"));
  state1.data.lastEveningAt = Math.floor(new Date(2026, 11, 20, 19, 0, 0).getTime() / 1000);
  (reg as unknown as { stateStore: unknown }).stateStore = state1;
  calls.length = 0;
  const txt2 = (reg as unknown as { buildMorningReport(d: Date): string }).buildMorningReport(now);
  assert.match(txt2, /📈 seit Abendbericht: Haus 4,20 kWh/);
  // calls[0] = Sonnenuntergang->jetzt, calls[1] = Abendbericht(gestern 19:00)->jetzt
  assert.equal(calls[1][0], state1.data.lastEveningAt);

  // erster energy-Aufruf = Sonnenuntergang gestern bis jetzt
  const y = new Date(2026, 11, 20, 0, 0, 0);
  const st = sunTimes(y, { lat: 52.611608, lon: 13.4377954 })!;
  const expectSunset = Math.floor(y.getTime() / 1000) + st.sunset * 60;
  assert.equal(calls[0][0], expectSunset);
  assert.equal(calls[0][1], Math.floor(now.getTime() / 1000));
});

test("Abendbericht: nach 30 min PV 0, einmal je Tag, mit SOC/Spannung/Temp", () => {
  const fake = new FakeNotifier();
  const dir = mkdtempSync(join(tmpdir(), "zo-rep-"));
  const state = new StateStore(join(dir, "state.json"));
  const reg = new Regulator(prepare(devCfg()), io, { notifier: fake as unknown as Notifier, state });
  (reg as unknown as { stats: unknown }).stats = {
    energy: () => ({ pv_kwh: 5.5, grid_import_kwh: 1.0, grid_export_kwh: 0.3, charge_kwh: 2.0, discharge_kwh: 3.5, home_kwh: 10.0 }),
  };
  const ds = reg.st.devices[0];
  ds.available = true;
  ds.soc = 55;
  ds.solarPower = 0;
  ds.packs = [{ sn: "P1", soc: 55, minVolt: 3.4, maxVolt: 3.5, temp: 22 }];
  const fn = (reg as unknown as { maybeEveningReport(d: Date): void }).maybeEveningReport.bind(reg);

  const t0 = new Date(2026, 11, 20, 15, 0, 0);
  fn(t0);
  fn(new Date(t0.getTime() + 20 * 60000));
  assert.equal(fake.sent.length, 0);
  // PV zwischendurch wieder da -> Zähler zurück
  ds.solarPower = 50;
  fn(new Date(t0.getTime() + 25 * 60000));
  ds.solarPower = 0;
  fn(new Date(t0.getTime() + 30 * 60000));
  fn(new Date(t0.getTime() + 61 * 60000)); // 31 min nach Neustart des Zählers? 30->61 = 31 min
  assert.equal(fake.sent.length, 1);
  assert.match(fake.sent[0], /Abendbericht 20\.12\./);
  assert.match(fake.sent[0], /SOC 55 %/);
  assert.match(fake.sent[0], /Temp 22,0 °C/);
  assert.match(fake.sent[0], /Spannung 3,40–3,50 V/);
  assert.match(fake.sent[0], /Solar 5,50 kWh/);
  assert.match(fake.sent[0], /Haus 10,00 kWh/);
  assert.equal(state.data.lastEveningDate, "2026-12-20");
  assert.equal(state.data.lastEveningAt, Math.floor((t0.getTime() + 61 * 60000) / 1000));
  assert.ok(!/seit Morgenbericht/.test(fake.sent[0]), "ohne Morgenbericht keine Differenz");

  fn(new Date(t0.getTime() + 120 * 60000));
  assert.equal(fake.sent.length, 1); // kein zweiter Bericht am selben Tag

  // zweiter Tag mit Morgenbericht-Zeitpunkt: Differenz-Zeile im Abendbericht
  state.data.lastMorningAt = Math.floor(new Date(2026, 11, 20, 8, 0, 0).getTime() / 1000);
  state.data.lastEveningDate = "2026-12-20";
  (reg as unknown as { pvZeroSince: number }).pvZeroSince = 0;
  fake.sent.length = 0;
  const t1 = new Date(2026, 11, 21, 15, 0, 0);
  fn(t1);
  assert.equal(fake.sent.length, 0); // Zähler startet erst
  fn(new Date(t1.getTime() + 31 * 60000));
  assert.equal(fake.sent.length, 1);
  assert.match(fake.sent[0], /📈 seit Morgenbericht: Solar 5,50 kWh/);
  assert.equal(state.data.lastEveningDate, "2026-12-21");
});
