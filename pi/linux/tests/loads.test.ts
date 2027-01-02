import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoadMonitor } from "../src/loads.ts";
import { normalizeLoads, parseChannels } from "../src/config.ts";
import http from "node:http";
import { parseLoad, parseEm, parseEm1, readShellyChannels, readShellyLoad } from "../src/io/shelly_load.ts";
import { Stats } from "../src/store/stats.ts";
import type { LoadConfig } from "../src/core/types.ts";

const lc = (o: Partial<LoadConfig> = {}): LoadConfig => ({ id: "auto", label: "Auto", type: "shelly", ip: "1.2.3.4", channel: 0, icon: "car", includeInHouse: true, minW: 50, mode: "sessions", ...o });

test("normalizeLoads: freier Name, Kennung, Standardwerte, ohne IP verworfen", () => {
  const r = normalizeLoads([{ label: "Mein Auto", ip: "10.0.0.5" }, { label: "ohne IP" }, { id: "x", label: "WM", ip: "10.0.0.6", icon: "washer", includeInHouse: false, channel: 2, minW: 20 }, { label: "Doppelt", ip: "10.0.0.7", id: "x" }]);
  assert.equal(r.length, 3);
  assert.equal(r[0].label, "Mein Auto"); assert.equal(r[0].includeInHouse, true); assert.equal(r[0].icon, "plug"); assert.equal(r[0].minW, 50);
  assert.equal(r[1].includeInHouse, false); assert.equal(r[1].channel, 2); assert.equal(r[1].icon, "washer");
  assert.equal(new Set(r.map((x) => x.id)).size, 3, "Kennungen eindeutig");
  assert.ok(r.every((x) => /^[a-zA-Z0-9_-]+$/.test(x.id)));
  assert.deepEqual(normalizeLoads(undefined), []);
});

test("parseLoad: Switch-Status des Shelly", () => {
  const r = parseLoad({ output: true, apower: 7210.4, voltage: 231.2, current: 31.2, aenergy: { total: 310339.8 }, temperature: { tC: 18 } });
  assert.equal(r.on, true); assert.equal(r.powerW, 7210.4); assert.equal(r.totalWh, 310339.8); assert.equal(r.tempC, 18);
  assert.equal(parseLoad({ apower: 0 }).on, false);
});

test("parseEm/parseEm1: Dreiphasen-Zaehler (3EM-63 Gen3) und Einphasen-Kanal", () => {
  const r = parseEm({ a_voltage: 230, b_voltage: 232, c_voltage: 231, total_current: 31.5, total_act_power: 7210.5 });
  assert.equal(r.powerW, 7210.5); assert.equal(r.on, true); assert.equal(Math.round(r.voltage ?? 0), 231); assert.equal(r.currentA, 31.5);
  assert.equal(parseEm({ total_act_power: 0 }).on, false);
  const e = parseEm1({ act_power: -350.2, voltage: 229.8, current: 1.6 });
  assert.equal(e.powerW, -350.2); assert.equal(e.on, false); assert.equal(e.currentA, 1.6);
});

test("parseChannels/normalizeLoads: Kanalliste, alle, Phasen", () => {
  assert.deepEqual(parseChannels("0,1,2"), [0, 1, 2]);
  assert.deepEqual(parseChannels("1; 3 3"), [1, 3]);
  assert.deepEqual(parseChannels("Alle"), [-1]);
  assert.deepEqual(parseChannels([2]), [2]);
  assert.deepEqual(parseChannels("x", 0), [0]);
  const r = normalizeLoads([{ label: "A", ip: "1.1.1.1", channels: [1, 3] }, { label: "B", ip: "1.1.1.1", channel: 2 }, { label: "C", ip: "1.1.1.1", channels: "alle" }]);
  assert.deepEqual(r[0].channels, [1, 3]); assert.equal(r[0].channel, 1);
  assert.equal(r[1].channels, undefined); assert.equal(r[1].channel, 2);
  assert.deepEqual(r[2].channels, [-1]); assert.equal(r[2].channel, 0);
});

test("Shelly-Zaehler: Dreiphasen (EM) und Einphasen (EM1), Phasen, Summen, alle, Zaehlerstaende", async () => {
  const mk = (mode: "tri" | "mono") => new Promise<http.Server>((res) => {
    const s = http.createServer((q, r) => {
      const u = q.url || ""; r.setHeader("content-type", "application/json");
      const ok = (o: unknown) => r.end(JSON.stringify(o));
      if (mode === "tri") {
        if (u.startsWith("/rpc/EM.GetStatus")) return ok({ id: 0, a_voltage: 230, b_voltage: 231, c_voltage: 232, a_current: 1, b_current: 2, c_current: 3, a_act_power: 100, b_act_power: 200, c_act_power: 300, total_current: 6, total_act_power: 600 });
        if (u.startsWith("/rpc/EMData.GetStatus")) return ok({ id: 0, a_total_act_energy: 1000, b_total_act_energy: 2000, c_total_act_energy: 3000, total_act: 6000 });
      } else {
        const m = u.match(/^\/rpc\/EM1\.GetStatus\?id=(\d)/);
        if (m && Number(m[1]) <= 2) return ok({ id: Number(m[1]), voltage: 230, current: 1 + Number(m[1]), act_power: 100 * (1 + Number(m[1])) });
        const d = u.match(/^\/rpc\/EM1Data\.GetStatus\?id=(\d)/);
        if (d && Number(d[1]) <= 2) return ok({ id: Number(d[1]), total_act_energy: 1000 * (1 + Number(d[1])) });
      }
      r.statusCode = 404; r.end("{}");
    }).listen(0, "127.0.0.1", () => res(s));
  });
  const tri = await mk("tri"), mono = await mk("mono");
  const ipT = `127.0.0.1:${(tri.address() as { port: number }).port}`, ipM = `127.0.0.1:${(mono.address() as { port: number }).port}`;
  try {
    assert.equal((await readShellyChannels(ipT, [0], false, 1500)).powerW, 600);
    assert.equal((await readShellyChannels(ipT, [-1], false, 1500)).powerW, 600);
    const l1 = await readShellyLoad(ipT, 1, 1500);
    assert.equal(l1.powerW, 100); assert.equal(l1.totalWh, 1000);
    const l23 = await readShellyChannels(ipT, [2, 3], false, 1500);
    assert.equal(l23.powerW, 500); assert.equal(l23.totalWh, 5000); assert.equal(l23.currentA, 5);
    assert.equal((await readShellyChannels(ipT, [0], false, 1500)).totalWh, 6000);
    assert.equal((await readShellyChannels(ipM, [1], false, 1500)).powerW, 200);
    assert.equal((await readShellyChannels(ipM, [0, 2], false, 1500)).powerW, 400);
    const all = await readShellyChannels(ipM, [-1], false, 1500);
    assert.equal(all.powerW, 600); assert.equal(all.totalWh, 6000);
    assert.equal((await readShellyChannels(ipM, [-1], true, 1500)).powerW, 600);
  } finally { tri.close(); mono.close(); }
});

test("LoadMonitor: Tagesenergie aus dem Zaehler, Vorgang beginnt und endet, Haus-Ausschluss", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-loads-"));
  const stats = new Stats(join(dir, "h.db"));
  let w = 0, total = 1000000, on = false;
  const mon = new LoadMonitor(() => [lc({ includeInHouse: false })], stats, () => {}, async () => ({ on, powerW: w, voltage: 230, currentA: w / 230, totalWh: total, tempC: 20 }), 0);
  const t0 = Date.now();
  await mon.pollOnce(t0);
  assert.equal(mon.state()[0].running, false);
  assert.equal(mon.excludedW(), 0);
  // laedt 7 kW
  on = true; w = 7000; total += 500;
  await mon.pollOnce(t0 + 10_000);
  let s = mon.state()[0];
  assert.equal(s.running, true); assert.ok(s.session);
  assert.equal(mon.excludedW(), 7000, "nicht mitgezaehlt -> wird vom Haus abgezogen");
  total += 3000;
  await mon.pollOnce(t0 + 40_000);
  s = mon.state()[0];
  assert.ok(Math.abs((s.session?.kwh ?? 0) - 3.0) < 0.01, "Vorgang seit Beginn (3,0 kWh nach Start bei +0,5)");
  assert.ok(s.todayKwh >= 3.4 && s.todayKwh <= 3.6, "heute = Zaehler jetzt - Zaehler am Tagesanfang: " + s.todayKwh);
  assert.equal(s.peakTodayW, 7000);
  // Ladevorgang endet: erst nach 120 s unter der Schwelle
  w = 0; on = true;
  await mon.pollOnce(t0 + 50_000);
  assert.ok(mon.state()[0].session, "noch nicht beendet");
  await mon.pollOnce(t0 + 400_000);
  s = mon.state()[0];
  assert.equal(s.session, null);
  assert.ok(s.lastSession && s.lastSession.kwh > 2.9);
  assert.equal(stats.sessions("auto", 5).length, 1);
  assert.ok(stats.sessions("auto", 5)[0].end);
  const d = stats.loadDaily("2000-01-01", "2100-01-01", "auto");
  assert.equal(d.length, 1); assert.ok(d[0].kwh > 3.4);
});

test("LoadMonitor: nicht erreichbar -> available false nach Ausfallzeit, Fehlertext", async () => {
  const mon = new LoadMonitor(() => [lc()], undefined, () => {}, async () => { throw new Error("Zeitüberschreitung"); }, 0);
  await mon.pollOnce(Date.now());
  const s = mon.state()[0];
  assert.equal(s.available, false); assert.match(String(s.error), /Zeit/);
  assert.equal(mon.excludedW(), 0);
});

test("Stats.queryLoad: Verlauf je Verbraucher aus den Samples", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-loads2-"));
  const stats = new Stats(join(dir, "h.db"));
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 6; i++) stats.add({ ts: now - 600 + i * 60, grid: 0, pv: 0, dis: 0, chg: 0, home: 100, soc: 50, loads: { auto: i < 3 ? 0 : 7000, wm: 100 } });
  const q = stats.queryLoad(now - 700, now + 10, 300, "auto");
  assert.ok(q.length >= 2);
  assert.ok(q.some((b) => b.w > 3000));
  assert.equal(stats.queryLoad(now - 700, now + 10, 300, "wm").every((b) => b.w === 100), true);
});

test("Vorgaenge: Anzahl, Durchschnitt, Zeitraum; winzige Vorgaenge werden nicht gezaehlt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-loads3-"));
  const stats = new Stats(join(dir, "h.db"));
  const now = Math.floor(Date.now() / 1000);
  for (const [dAgo, kwh] of [[1, 10], [2, 20], [40, 30]] as const) {
    const st = now - dAgo * 86400;
    stats.sessionStart("auto", st);
    stats.sessionUpdate("auto", st, kwh * 1000, 7000, st + 3600, true);
  }
  stats.sessionStart("auto", now - 100);     // laeuft noch: zaehlt nicht
  const all = stats.sessionSummary("auto", 0);
  assert.equal(all.count, 3); assert.equal(all.total_kwh, 60); assert.equal(all.avg_kwh, 20);
  const d30 = stats.sessionSummary("auto", now - 30 * 86400);
  assert.equal(d30.count, 2); assert.equal(d30.avg_kwh, 15);
  assert.equal(stats.sessionsBetween("auto", now - 3 * 86400, now).length, 2);
  // Rauschen: unter 50 Wh wird beim Beenden geloescht
  let w = 0, total = 5000;
  const mon = new LoadMonitor(() => [lc({ id: "x" })], stats, () => {}, async () => ({ on: true, powerW: w, voltage: 230, currentA: 0, totalWh: total, tempC: 20 }), 0);
  const t0 = Date.now();
  await mon.pollOnce(t0); w = 80; await mon.pollOnce(t0 + 5000); w = 0; total += 5;
  await mon.pollOnce(t0 + 10_000); await mon.pollOnce(t0 + 400_000);
  assert.equal(stats.sessions("x", 5).length, 0);
  assert.equal(mon.state()[0].lastSession, null);
});

test("Verbraucher-Daten: 30 Tage nach Entfernen aus der Konfiguration geloescht, Rueckkehr setzt die Frist zurueck", () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-loads4-"));
  const stats = new Stats(join(dir, "h.db"));
  const t0 = 1_800_000_000;
  stats.loadTick("2027-01-01", "alt", 1000, 0); stats.loadTick("2027-01-01", "alt", 6000, 100);
  stats.sessionStart("alt", t0); stats.sessionUpdate("alt", t0, 5000, 3000, t0 + 3600, true);
  stats.loadTick("2027-01-01", "neu", 1000, 0);
  assert.deepEqual(stats.pruneLoads(["neu"], t0), [], "erst vormerken");
  assert.deepEqual(stats.pruneLoads(["neu"], t0 + 29 * 86400), [], "nach 29 Tagen noch da");
  assert.equal(stats.loadDaily("2000-01-01", "2100-01-01", "alt").length, 1);
  // zwischendurch wieder eingetragen: Frist beginnt neu
  assert.deepEqual(stats.pruneLoads(["neu", "alt"], t0 + 29.5 * 86400), []);
  assert.deepEqual(stats.pruneLoads(["neu"], t0 + 30 * 86400), []);
  assert.equal(stats.loadDaily("2000-01-01", "2100-01-01", "alt").length, 1);
  assert.deepEqual(stats.pruneLoads(["neu"], t0 + 61 * 86400), ["alt"]);
  assert.equal(stats.loadDaily("2000-01-01", "2100-01-01", "alt").length, 0);
  assert.equal(stats.sessions("alt", 5).length, 0);
  assert.equal(stats.loadDaily("2000-01-01", "2100-01-01", "neu").length, 1, "aktiver Verbraucher bleibt");
});

test("Solar und Akku: Quellen gehen in Solar, Laden/Entladen und Hausverbrauch ein, Tagesenergie wird aufsummiert", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zo-src-"));
  const stats = new Stats(join(dir, "h.db"));
  const cfg = normalizeLoads([
    { id: "pv1", kind: "solar", label: "Balkon", ip: "1.1.1.1" },
    { id: "ak1", kind: "battery", label: "Akku", ip: "1.1.1.2" },
    { id: "v1", kind: "load", label: "Herd", ip: "1.1.1.3", includeInHouse: false },
  ]);
  assert.equal(cfg[0].kind, "solar"); assert.equal(cfg[1].kind, "battery"); assert.equal(cfg[2].includeInHouse, false);
  assert.equal(cfg[0].includeInHouse, true);
  const vals: Record<string, number> = { "1.1.1.1": -300, "1.1.1.2": -500 };
  const rd = async (ip: string): Promise<any> => ({ on: true, powerW: vals[ip], voltage: 230, currentA: 1, totalWh: null, tempC: null });
  const mon = new LoadMonitor(() => cfg, stats, () => {}, async () => ({ on: true, powerW: 1000, voltage: 230, currentA: 4, totalWh: 1, tempC: null }), 1, rd);
  let t = Date.now();
  await mon.pollOnce(t);
  // Solar: Betrag; Akku: Shelly meldet -500 (Lieferung) = Entladen, wenn nicht umgekehrt -> negativ = Entladen
  assert.deepEqual(mon.extra(), { pv: 300, chg: 0, dis: 500 });
  assert.equal(mon.excludedW(), 1000, "nur der Verbraucher (Herd) ist ausgeschlossen, Quellen nicht");
  vals["1.1.1.1"] = 400; vals["1.1.1.2"] = 200;
  for (let i = 0; i < 400; i++) { t += 10_000; await mon.pollOnce(t); } // ~67 min in 10-s-Schritten
  const s = mon.state();
  const pv = s.find((x) => x.id === "pv1")!, ak = s.find((x) => x.id === "ak1")!;
  assert.equal(pv.kind, "solar"); assert.equal(pv.powerW, 400);
  assert.equal(ak.powerW, 200); assert.deepEqual(mon.extra(), { pv: 400, chg: 200, dis: 0 });
  assert.ok(pv.todayKwh > 0, "Solar heute aufsummiert");
  assert.ok(ak.todayKwh > 0, "geladen aufsummiert");
  // Tabelle fuer Bericht
  const d = new Date(t); const p = (n: number) => (n < 10 ? "0" + n : String(n));
  const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  assert.equal(stats.sourceDaily(key, key).length, 2);
});
