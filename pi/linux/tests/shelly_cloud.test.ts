import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { extractPower, normalizeServer, readShellyCloud } from "../src/io/shelly_cloud.ts";

test("extractPower: Gen2 Pro 3EM (em:0), Gen2 EM1, Gen1 emeters", () => {
  assert.equal(extractPower({ "em:0": { total_act_power: 812.4 } }, 0), 812.4);
  assert.equal(extractPower({ "em1:1": { act_power: -50 } }, 1), -50);
  assert.equal(extractPower({ emeters: [{ power: 100 }, { power: 20 }, { power: 3 }], total_power: 123 }, 0), 123);
  assert.equal(extractPower({ emeters: [{ power: 100 }, { power: 20 }] }, 0), 120);
  assert.equal(extractPower({ "em:3": { total_act_power: 7 } }, 0), 7);
  assert.equal(extractPower({ wifi: {} }, 0), null);
});

test("normalizeServer: Schema und Schraegstriche weg", () => {
  assert.equal(normalizeServer(" https://shelly-1-eu.shelly.cloud/ "), "shelly-1-eu.shelly.cloud");
});

function fake(handler: (body: URLSearchParams) => unknown) {
  const calls: string[] = [];
  const f = (async (url: string, init: any) => {
    calls.push(url);
    const out: any = handler(new URLSearchParams(String(init.body)));
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test("readShellyCloud: Abfrage mit id + auth_key, Wert, 2-s-Cache", async () => {
  const { f, calls } = fake((b) => {
    assert.equal(b.get("id"), "abc123"); assert.equal(b.get("auth_key"), "KEY");
    return { isok: true, data: { online: true, device_status: { "em:0": { total_act_power: 640 } } } };
  });
  const cfg = { server: "https://srv.shelly.cloud/", authKey: "KEY", deviceId: "abc123", emId: 0 };
  assert.equal(await readShellyCloud(cfg, 2000, f), 640);
  assert.equal(await readShellyCloud(cfg, 2000, f), 640);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "https://srv.shelly.cloud/device/status");
});

test("readShellyCloud: Fehlerfaelle mit klaren Meldungen", async () => {
  const cfg = (id: string) => ({ server: "srv.test", authKey: "K", deviceId: id, emId: 0 });
  await assert.rejects(() => readShellyCloud(cfg("e1"), 1000, fake(() => ({ isok: false, errors: ["Wrong auth"] })).f), /Wrong auth/);
  await assert.rejects(() => readShellyCloud(cfg("e2"), 1000, fake(() => ({ isok: true, data: { online: false } })).f), /offline/);
  await assert.rejects(() => readShellyCloud(cfg("e3"), 1000, fake(() => new Response("x", { status: 401 })).f), /Schlüssel abgelehnt/);
  await assert.rejects(() => readShellyCloud(cfg("e4"), 1000, fake(() => ({ isok: true, data: { online: true, device_status: {} } })).f), /kein Leistungswert/);
  await assert.rejects(() => readShellyCloud({ server: "", authKey: "", deviceId: "", emId: 0 }, 1000, fake(() => ({})).f), /fehlt/);
});
