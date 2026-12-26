import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_NOTIFY, DEFAULT_REGULATION, normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import { minSocForMonth, parseHm, resolveMode, sunTimes, timelineSegments, windowActive } from "../src/core/schedule.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Notifier } from "../src/notify.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";
import { Stats } from "../src/store/stats.ts";

test("Zeitplan: Fenster, Übernacht, Außenmodus, Modi", () => {
  assert.equal(parseHm("22:30"), 1350);
  assert.equal(parseHm("7:05"), 425);
  assert.equal(parseHm("24:00"), null);

  const w = { id: "n", label: "Nacht", days: [1, 2, 3, 4, 5], from: "22:00", to: "06:00", mode: "locked" as const };
  // Montag 23:00 → aktiv
  assert.equal(windowActive(w, new Date(2026, 11, 21, 23, 0)), true);
  // Dienstag 05:00 → aktiv (Teil nach Mitternacht, Vortag Montag)
  assert.equal(windowActive(w, new Date(2026, 11, 22, 5, 0)), true);
  // Dienstag 12:00 → inaktiv
  assert.equal(windowActive(w, new Date(2026, 11, 22, 12, 0)), false);
  // Sonntag 23:00 → inaktiv (Sonntag steht nicht in days)
  assert.equal(windowActive(w, new Date(2026, 11, 20, 23, 0)), false);

  const sched = {
    enabled: true,
    outside: "locked" as const,
    windows: [w],
    excluded: [],
    minSoc: { enabled: false, values: Array(12).fill(15) },
  };
  // nachts: Fenstermodus locked
  let r = resolveMode(sched, new Date(2026, 11, 21, 23, 0));
  assert.equal(r.active, true);
  assert.equal(r.mode, "locked");
  assert.equal(r.window?.id, "n");
  // tagsüber: Außenmodus locked
  r = resolveMode(sched, new Date(2026, 11, 22, 12, 0));
  assert.equal(r.active, true);
  assert.equal(r.window, null);
  assert.equal(r.mode, "locked");
  assert.equal(resolveMode({ ...sched, outside: "zero" }, new Date(2026, 11, 22, 12, 0)).mode, "zero");
  // aus → keine Wirkung
  assert.equal(resolveMode({ ...sched, enabled: false }, new Date(2026, 11, 21, 23, 0)).active, false);
});

test("Zeitplan: Sonnenzeiten und Zeitleiste", () => {
  const loc = { lat: 52.52, lon: 13.405, tz: "Europe/Berlin" };
  const sum = sunTimes(new Date(2026, 5, 21, 12, 0), loc);
  assert.ok(sum, "Sonnenzeiten für Berlin im Juni");
  // Sonnenaufgang ~04:45 (285 min), Sonnenuntergang ~21:30 (1290 min) — Toleranz ±25 min
  assert.ok(Math.abs(sum!.sunrise - 285) < 25, `sunrise ${sum!.sunrise}`);
  assert.ok(Math.abs(sum!.sunset - 1290) < 25, `sunset ${sum!.sunset}`);
  assert.equal(sunTimes(new Date(2026, 5, 21, 12, 0), null), null);

  const w = { id: "sun", days: [6], from: "sunrise", to: "sunset", mode: "zero" as const };
  assert.equal(windowActive(w, new Date(2026, 5, 20, 12, 0), loc), true); // Samstagmittag
  const segs = timelineSegments(
    { enabled: true, outside: "locked", windows: [w], excluded: [], minSoc: { enabled: false, values: Array(12).fill(15) } },
    new Date(2026, 5, 20, 12, 0),
    loc,
  );
  assert.ok(segs.length >= 3);
  assert.equal(segs[0].mode, "locked");
  assert.ok(segs.some((s) => s.mode === "zero" && s.windowId === "sun"));
  assert.equal(minSocForMonth({ enabled: true, outside: "locked", windows: [], excluded: [], minSoc: { enabled: true, values: Array(12).fill(30) } }, 3), 30);
  assert.equal(minSocForMonth(null, 3), null);
});

test("Stats: Samples, Buckets, Energie", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-stats-"));
  const stats = new Stats(join(dir, "history.db"));
  const t0 = 1_700_000_100; // an einer 300-s-Grenze
  // 10 Minuten: 600 W PV, -200 W Netz (Einspeisung), 100 W entladen
  for (let i = 0; i < 10; i++) {
    stats.add({ ts: t0 + i * 60, grid: -200, pv: 600, dis: 100, chg: 0, home: 500, soc: 50 });
  }
  const buckets = stats.query(t0, t0 + 600, 300);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].pv, 600);
  assert.equal(buckets[0].grid, -200);
  assert.equal(buckets[0].n, 5);

  const e = stats.energy(t0, t0 + 600);
  // 600 W * 10 min = 0.1 kWh
  assert.equal(e.pv_kwh, 0.1);
  assert.equal(e.discharge_kwh, 0.02); // 100 W * 10 min
  assert.equal(e.grid_export_kwh, 0.03); // 200 W * 10 min
  assert.equal(e.grid_import_kwh, 0);
  stats.close();
});

test("Notifier: Webhook + Signal, Reihenfolge und Fehler unschädlich", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return { ok: true, status: 200 } as Response;
  }) as unknown as typeof fetch;

  const cfg = {
    ...DEFAULT_NOTIFY,
    signal: { phone: "+491234", apikey: "KEY" },
    webhook: { url: "http://10.0.0.5:8123/api/webhook/x" },
  };
  const lines: string[] = [];
  const n = new Notifier(cfg, (l) => lines.push(l), fakeFetch);
  assert.equal(n.configured(), true);
  n.send("Hallo 🌞");
  n.send("Zweite");
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(calls.length, 4);
  assert.match(calls[0].url, /api\.callmebot\.com\/signal\/send\.php/);
  assert.match(calls[0].url, /text=Hallo%20%F0%9F%8C%9E/);
  assert.equal(calls[1].url, "http://10.0.0.5:8123/api/webhook/x");
  const body = JSON.parse(String(calls[1].init?.body));
  assert.deepEqual(body, { message: "Hallo 🌞" });
  assert.equal(lines.length, 0);

  // nicht konfiguriert → keine Aufrufe
  const calls2: string[] = [];
  const n2 = new Notifier({ ...DEFAULT_NOTIFY }, () => {}, (async (u: string) => {
    calls2.push(u);
    return { ok: true } as Response;
  }) as unknown as typeof fetch);
  assert.equal(n2.configured(), false);
  n2.send("nix");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls2.length, 0);
});

class FakeNotifier {
  sent: string[] = [];
  configured(): boolean {
    return true;
  }
  send(t: string): void {
    this.sent.push(t);
  }
  setConfig(): void {}
}

function devCfg(over: Record<string, unknown> = {}) {
  const raw = normalizeConfig({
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
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
    watchdog: { offlineCycles: 2, packMinVolt: 2.9, packResetVolt: 3.1, dailySummary: false, dailySummaryTime: "08:00" },
    ...over,
  });
  return raw;
}

function baseReport(over: Partial<DeviceReport> = {}): DeviceReport {
  return {
    serial: "SN1",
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
    packNum: 1,
    packs: [],
    zenPower: 0,
    ...over,
  };
}

test("Watchdog: offline -> Meldung nach Minuten (Intervall), wieder da -> Meldung", () => {
  const fake = new FakeNotifier();
  const io: RegulatorIo = {
    async readGrid() {
      return 0;
    },
    async readDevice() {
      return baseReport();
    },
    async writeDevice() {},
  };
  const reg = new Regulator(
    prepare(
      devCfg({
        watchdog: { offlineAlarmMin: 1, intervalSec: 60, packMinVolt: 2.9, packResetVolt: 3.1, dailySummary: false, dailySummaryTime: "08:00" },
      }),
    ),
    io,
    { notifier: fake as unknown as Notifier },
  );
  const wd = (reg as unknown as { watchDevices(d: Date): void }).watchDevices.bind(reg);
  const t0 = new Date(2026, 11, 20, 12, 0, 0).getTime();
  reg.st.devices[0].available = false;
  wd(new Date(t0));
  assert.equal(fake.sent.length, 0);
  wd(new Date(t0 + 30_000)); // Intervall (60 s) noch nicht erreicht
  assert.equal(fake.sent.length, 0);
  wd(new Date(t0 + 61_000)); // >= 1 min offline
  assert.equal(fake.sent.length, 1);
  assert.match(fake.sent[0], /nicht erreichbar seit 1 min/);
  wd(new Date(t0 + 200_000)); // kein Spam
  assert.equal(fake.sent.length, 1);
  reg.st.devices[0].available = true;
  wd(new Date(t0 + 300_000));
  assert.equal(fake.sent.length, 2);
  assert.match(fake.sent[1], /wieder erreichbar/);
});

test("Watchdog: schwaches Pack, Temperatur, voll-Latch und Heizung", () => {
  const fake = new FakeNotifier();
  const io: RegulatorIo = {
    async readGrid() {
      return 0;
    },
    async readDevice() {
      return baseReport();
    },
    async writeDevice() {},
  };
  const reg = new Regulator(
    prepare(
      devCfg({
        watchdog: {
          offlineAlarmMin: 10,
          intervalSec: 60,
          packMinVolt: 2.9,
          packResetVolt: 3.1,
          vollSchwelle: 99,
          entladeReset: 90,
          tempWarn: 45,
          tempReset: 30,
          dailySummary: false,
          dailySummaryTime: "08:00",
        },
      }),
    ),
    io,
    { notifier: fake as unknown as Notifier },
  );
  const wd = (reg as unknown as { watchDevices(d: Date): void }).watchDevices.bind(reg);
  const t0 = new Date(2026, 11, 20, 12, 0, 0).getTime();
  const ds = reg.st.devices[0];
  ds.available = true;
  ds.soc = 60;
  ds.packs = [{ sn: "P1", soc: 40, minVolt: 2.8, maxVolt: 3.3, temp: 22 }];
  wd(new Date(t0));
  assert.equal(fake.sent.filter((m) => m.includes("Pack P1")).length, 1);

  // Temperaturwarnung
  ds.packs = [{ sn: "P1", soc: 40, minVolt: 3.2, maxVolt: 3.3, temp: 46 }];
  wd(new Date(t0 + 61_000));
  assert.equal(fake.sent.filter((m) => m.includes("Temp hoch")).length, 1);
  wd(new Date(t0 + 122_000)); // kein Spam
  assert.equal(fake.sent.filter((m) => m.includes("Temp hoch")).length, 1);
  // unter Reset -> neu bewaffnet
  ds.packs = [{ sn: "P1", soc: 40, minVolt: 3.2, maxVolt: 3.3, temp: 25 }];
  wd(new Date(t0 + 183_000));
  ds.packs = [{ sn: "P1", soc: 40, minVolt: 3.2, maxVolt: 3.3, temp: 46 }];
  wd(new Date(t0 + 244_000));
  assert.equal(fake.sent.filter((m) => m.includes("Temp hoch")).length, 2);

  // voll-Latch: voll ab 99, neu bewaffnet unter 90
  ds.soc = 99.5;
  wd(new Date(t0 + 305_000));
  assert.equal(fake.sent.filter((m) => m.includes("voll (")).length, 1);
  wd(new Date(t0 + 366_000));
  assert.equal(fake.sent.filter((m) => m.includes("voll (")).length, 1);
  ds.soc = 89;
  wd(new Date(t0 + 427_000));
  ds.soc = 99.5;
  wd(new Date(t0 + 488_000));
  assert.equal(fake.sent.filter((m) => m.includes("voll (")).length, 2);

  // Heizung: meldet Ein und Aus (je Flanke einmal)
  ds.heatState = 1;
  wd(new Date(t0 + 549_000));
  assert.equal(fake.sent.filter((m) => m.includes("Heizung an")).length, 1);
  wd(new Date(t0 + 610_000));
  assert.equal(fake.sent.filter((m) => m.includes("Heizung an")).length, 1);
  ds.heatState = 0;
  wd(new Date(t0 + 671_000));
  assert.equal(fake.sent.filter((m) => m.includes("Heizung aus")).length, 1);
  wd(new Date(t0 + 732_000)); // bleibt aus -> kein Spam
  assert.equal(fake.sent.filter((m) => m.includes("Heizung aus")).length, 1);
  ds.heatState = 1;
  wd(new Date(t0 + 793_000));
  assert.equal(fake.sent.filter((m) => m.includes("Heizung an")).length, 2);
});

test("Zeitplan im Regler: fixed-Modus gibt Entladeleistung vor; locked sperrt Entladen; charge startet Laden", async () => {
  const mk = (win: any, outside: "locked" | "zero" = "zero") =>
    devCfg({
      schedule: { enabled: true, outside, windows: [win], excluded: [], minSoc: { enabled: false, values: Array(12).fill(15) } },
    });
  const io = (): RegulatorIo => ({
    async readGrid() {
      return 500;
    },
    async readDevice() {
      return baseReport();
    },
    async writeDevice() {},
  });

  // fixed 300 W
  const rFixed = new Regulator(prepare(mk({ id: "f", days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59", mode: "fixed", power: 300 })), io());
  await rFixed.cycle();
  assert.equal(rFixed.getSnapshot().devices[0].target, 300);
  assert.equal(rFixed.getSnapshot().schedule.mode, "fixed");

  // charge (dryRun): Laden wird "gestartet" (Map), Gerät pausiert für die Regelung
  const rCharge = new Regulator(prepare(mk({ id: "c", days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59", mode: "charge", chargePower: 800, soc: 90 })), io());
  await rCharge.cycle();
  assert.equal(rCharge.getSnapshot().schedule.mode, "charge");
  assert.ok(rCharge.getLogs(0).lines.some((l) => l.includes("Laden starten")));

  // locked (Außenmodus): Fenster existiert (nie aktiv) → außerhalb gilt locked → Entladen gesperrt
  const rLocked = new Regulator(
    prepare(
      devCfg({
        schedule: {
          enabled: true,
          outside: "locked",
          windows: [{ id: "x", days: [], from: "00:00", to: "01:00", mode: "zero" }],
          excluded: [],
          minSoc: { enabled: false, values: Array(12).fill(15) },
        },
      }),
    ),
    io(),
  );
  await rLocked.cycle();
  assert.equal(rLocked.getSnapshot().devices[0].target, 0);
  assert.equal(rLocked.getSnapshot().schedule.mode, "locked");
});

test("Zeitfenster mit Geräteauswahl: nur ausgewählte Geräte folgen dem Fenster", async () => {
  const raw = normalizeConfig({
    port: 0,
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      { id: "a", label: "A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 },
      { id: "b", label: "B", ip: "10.0.0.3", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 },
    ],
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
    schedule: {
      enabled: true,
      outside: "locked",
      windows: [{ id: "w", days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59", mode: "zero", devices: ["a"] }],
      excluded: [],
      minSoc: { enabled: false, values: Array(12).fill(15) },
    },
    watchdog: { offlineCycles: 3, packMinVolt: 2.9, packResetVolt: 3.1, dailySummary: false, dailySummaryTime: "08:00" },
  });
  const io: RegulatorIo = {
    async readGrid() {
      return 500;
    },
    async readDevice() {
      return baseReport();
    },
    async writeDevice() {},
  };
  const reg = new Regulator(prepare(raw), io);
  await reg.cycle();
  const snap = reg.getSnapshot();
  assert.equal(snap.schedule.mode, "zero");
  assert.ok(snap.devices[0].target > 0, "Gerät A folgt dem Fenster (zero)");
  assert.equal(snap.devices[1].target, 0, "Gerät B folgt dem Außenmodus (locked)");
});

test("Auto-Kalibrierung: fällig ohne lastFull → Start im dryRun (Log), stopped bei 100 %", async () => {
  const raw = normalizeConfig({
    port: 0,
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      { id: "a", label: "A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 },
    ],
    regulation: { ...structuredClone(DEFAULT_REGULATION), intervalMs: 4000 },
    calib: { enabled: true, start: "00:00", sun: false, serial: false, devices: [{ id: "a", on: true, days: 14 }] },
    watchdog: { offlineCycles: 3, packMinVolt: 2.9, packResetVolt: 3.1, dailySummary: false, dailySummaryTime: "08:00" },
  });
  let soc = 70;
  const io: RegulatorIo = {
    async readGrid() {
      return 0;
    },
    async readDevice() {
      return baseReport({ soc });
    },
    async writeDevice() {},
  };
  const reg = new Regulator(prepare(raw), io);
  await reg.cycle();
  assert.ok(reg.getLogs(0).lines.some((l) => l.includes("Kalibrierung starten")));
  assert.ok(reg.getLogs(0).lines.some((l) => l.includes("Kalibrierung")));
  // voll → Kalibrierung endet
  soc = 100;
  await reg.cycle();
  assert.ok(reg.getLogs(0).lines.some((l) => l.includes("Kalibrierung beendet")));
});

test("Zellschutz: packMinVolt unterschritten -> Entladen gesperrt, Recovery gibt frei, participates=false ausgenommen", () => {
  const fake = new FakeNotifier();
  const io: RegulatorIo = {
    async readGrid() { return 0; },
    async readDevice() { return baseReport(); },
    async writeDevice() {},
  };
  const reg = new Regulator(
    prepare(
      devCfg({
        watchdog: { offlineAlarmMin: 1, intervalSec: 60, packMinVolt: 2.9, packResetVolt: 3.1, dailySummary: false, dailySummaryTime: "08:00" },
      }),
    ),
    io,
    { notifier: fake as unknown as Notifier },
  );
  const wd = (reg as unknown as { watchDevices(d: Date): void }).watchDevices.bind(reg);
  const t0 = new Date(2026, 11, 20, 12, 0, 0).getTime();
  const ds = reg.st.devices[0];
  ds.available = true;
  ds.soc = 60;

  // Pack zu schwach -> Zellschutz aktiv, Entladen gesperrt
  ds.packs = [{ sn: "P1", soc: 40, minVolt: 2.8, maxVolt: 3.3, temp: 22 }];
  wd(new Date(t0));
  assert.equal(ds.cellProtected, true);
  assert.equal(ds.dischargeLocked, true);

  // Recovery über packResetVolt -> Freigabe
  ds.packs = [{ sn: "P1", soc: 40, minVolt: 3.2, maxVolt: 3.3, temp: 22 }];
  wd(new Date(t0 + 61_000));
  assert.equal(ds.cellProtected, false);
  assert.equal(ds.dischargeLocked, false);

  // participates=false -> Gerät ist vom Zellschutz ausgenommen (nur Anzeige)
  const regNoPart = new Regulator(
    prepare(
      devCfg({
        devices: [{
          id: "a", label: "Gerät A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100,
          maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true,
          gridOffMode: 0, participates: false,
        }],
        watchdog: { offlineAlarmMin: 1, intervalSec: 60, packMinVolt: 2.9, packResetVolt: 3.1, dailySummary: false, dailySummaryTime: "08:00" },
      }),
    ),
    io,
    { notifier: fake as unknown as Notifier },
  );
  const wdN = (regNoPart as unknown as { watchDevices(d: Date): void }).watchDevices.bind(regNoPart);
  const dsN = regNoPart.st.devices[0];
  dsN.available = true;
  dsN.soc = 60;
  dsN.packs = [{ sn: "P1", soc: 40, minVolt: 2.7, maxVolt: 3.3, temp: 22 }];
  wdN(new Date(t0));
  assert.equal(dsN.cellProtected, false);
  assert.equal(dsN.dischargeLocked, false);
});
