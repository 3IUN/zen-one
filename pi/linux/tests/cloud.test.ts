// Zendure-Cloud-Anbindung (MQTT): Zugangsdaten aus der Zendure-API, zweiter Client, Routing je Geraet.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { DeviceConfig } from "../src/core/types.ts";
import { MqttHub } from "../src/io/mqtt_devices.ts";
import { MqttClient, encodeConnect, parsePackets, type MqttClientOptions } from "../src/io/mqtt_client.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function dev(over: Partial<DeviceConfig> = {}): DeviceConfig {
  return { id: "d", label: "Dev", ip: "", minSoc: 10, maxSoc: 100, dischargeAllowed: true, reverse: true, maxInputPower: 2400, maxOutput: 2400,
    inputLimit: 0, gridOffMode: 0, capacityKwh: 0, transport: "mqtt", prodkey: "prodc", deviceId: "devc", kind: "solarflow", ...over };
}

class FakeClient extends EventEmitter {
  connected = false; started = false; stopped = false;
  subs: string[] = []; pubs: Array<{ topic: string; payload: any }> = [];
  opts: MqttClientOptions;
  constructor(opts: MqttClientOptions) { super(); this.opts = opts; }
  get isConnected() { return this.connected; }
  start() { this.started = true; }
  stop() { this.stopped = true; this.connected = false; }
  subscribe(t: string) { this.subs.push(t); }
  publish(topic: string, payload: string) { this.pubs.push({ topic, payload: JSON.parse(payload) }); }
  up() { this.connected = true; this.emit("connect"); }
}

function setup(devices: DeviceConfig[], cloud: { enabled: boolean; apptoken: string; server2?: string; apptoken2?: string; server2User?: string; server2Password?: string; server2ClientId?: string } | undefined, cloudInfo?: any) {
  const clients: FakeClient[] = [];
  const localOut: Array<{ topic: string; payload: any }> = [];
  const logs: string[] = [];
  const hub = new MqttHub({
    broker: () => ({ host: "", port: 1883, user: "", password: "" }),
    devices: () => devices,
    dryRun: () => false,
    log: (m) => logs.push(m),
    publish: (topic, payload) => { localOut.push({ topic, payload: JSON.parse(payload) }); return true; },   // lokaler Broker (Testhaken)
    connected: () => true,
    cloud: () => cloud,
    cloudInfo: cloudInfo ?? (async () => ({ host: "cloud.example", port: 1883, username: "u", password: "p", clientId: "cid-1" })),
    clientFactory: (o) => { const c = new FakeClient(o); clients.push(c); return c as unknown as MqttClient; },
    ackRetryMs: 25,
  });
  return { hub, clients, localOut, logs };
}

test("MQTT-Codec: MQTT 3.1 (MQIsdp, Level 3) mit persistenter Session fuer die Zendure-Cloud", () => {
  const v31 = parsePackets(encodeConnect({ clientId: "c1", username: "u", password: "p", protocolLevel: 3, cleanSession: false })).packets[0];
  assert.equal(v31.body.subarray(2, 8).toString(), "MQIsdp");
  assert.equal(v31.body[8], 3, "Protokoll-Level 3");
  assert.equal(v31.body[9] & 0x02, 0, "Clean Session AUS");
  assert.equal(v31.body[9] & 0xc0, 0xc0, "Benutzer+Passwort");
  const def = parsePackets(encodeConnect({ clientId: "c1" })).packets[0];
  assert.equal(def.body.subarray(2, 6).toString(), "MQTT");
  assert.equal(def.body[6], 4);
  assert.equal(def.body[7] & 0x02, 0x02, "Standard: Clean Session");
});

test("Cloud: nur aktiv, wenn eingeschaltet UND ein Geraet ueber die Cloud laeuft; Zugangsdaten + 3.1-Optionen", async () => {
  const c = dev({ id: "c", via: "cloud" });
  let fetched = 0;
  const info = async (tok: string) => { fetched++; assert.equal(tok, "TOK"); return { host: "cloud.example", port: 1884, username: "u", password: "p", clientId: "cid-9" }; };
  // aus / kein Token / kein Cloud-Geraet -> kein Client, kein API-Aufruf
  for (const [devs, cloud] of [[[c], { enabled: false, apptoken: "TOK" }], [[c], { enabled: true, apptoken: "" }], [[dev({ id: "l" })], { enabled: true, apptoken: "TOK" }], [[c], undefined]] as const) {
    const s = setup([...devs], cloud as any, info);
    s.hub.start(); await sleep(20); s.hub.stop();
    assert.equal(s.clients.length, 0);
  }
  assert.equal(fetched, 0);
  const s = setup([c], { enabled: true, apptoken: "TOK" }, info);
  s.hub.start(); await sleep(20);
  assert.equal(fetched, 1);
  assert.equal(s.clients.length, 1);
  const o = s.clients[0].opts;
  assert.deepEqual([o.host, o.port, o.username, o.password, o.clientId, o.protocolLevel, o.cleanSession], ["cloud.example", 1884, "u", "p", "cid-9", 3, false]);
  assert.equal(s.clients[0].started, true);
  assert.equal(s.hub.cloudStatus().connected, false);
  s.clients[0].up();
  assert.deepEqual(s.clients[0].subs.sort(), ["/prodc/devc/#", "iot/prodc/devc/#"].sort(), "nur Topics des Cloud-Geraets");
  assert.equal(s.hub.cloudStatus().connected, true);
  s.hub.stop();
});

test("Cloud: Routing je Geraet – Cloud-Geraete ueber den Cloud-Client, lokale ueber den lokalen Broker; Meldungen nur ueber die eigene Verbindung", async () => {
  const c = dev({ id: "c", via: "cloud" });
  const l = dev({ id: "l", prodkey: "prodl", deviceId: "devl" });
  const s = setup([c, l], { enabled: true, apptoken: "TOK" });
  s.hub.start(); await sleep(20);
  const cl = s.clients[0];
  // noch nicht verbunden: Cloud-Schreiben scheitert mit klarer Meldung, lokal geht weiter
  assert.throws(() => s.hub.write(c, { acMode: 2, outputLimit: 300, inputLimit: 0 }), /Zendure-Cloud nicht verbunden/);
  s.hub.write(l, { acMode: 2, outputLimit: 100, inputLimit: 0 });
  assert.equal(s.localOut.filter((o) => o.topic === "iot/prodl/devl/properties/write").length, 1);
  cl.up();
  assert.equal(cl.subs.some((t) => t.includes("prodl")), false, "lokales Geraet wird in der Cloud nicht abonniert");
  // getAll beim Verbinden: nur fuer das Cloud-Geraet ueber die Cloud
  assert.ok(cl.pubs.some((p) => p.topic === "iot/prodc/devc/properties/read" && p.payload.properties[0] === "getAll"));
  assert.ok(!cl.pubs.some((p) => p.topic.includes("prodl")));
  // Schreiben ueber die Cloud
  s.hub.write(c, { acMode: 2, outputLimit: 300, inputLimit: 0 });
  const w = cl.pubs.find((p) => p.topic === "iot/prodc/devc/properties/write");
  assert.ok(w && w.payload.properties.outputLimit === 300 && w.payload.deviceId === "devc");
  assert.ok(!s.localOut.some((o) => o.topic.includes("prodc")), "Cloud-Befehle gehen nicht an den lokalen Broker");
  // eingehend: Cloud-Report -> lesbar; dasselbe Topic ueber die LOKALE Verbindung wird ignoriert
  cl.emit("message", "iot/prodc/devc/properties/report", JSON.stringify({ sn: "SNC", properties: { electricLevel: 71, acMode: 2, socLimit: 0 } }));
  assert.equal(s.hub.read(c).soc, 71);
  const s2 = setup([c, l], { enabled: true, apptoken: "TOK" });
  s2.hub.handleMessage("iot/prodc/devc/properties/report", JSON.stringify({ properties: { electricLevel: 5 } }), "local");
  assert.throws(() => s2.hub.read(c), /kein MQTT-Report/, "Cloud-Geraet ignoriert Nachrichten vom lokalen Broker");
  // Nachrichten anderer HA-Instanzen werden ignoriert
  cl.emit("message", "iot/prodc/devc/properties/report", JSON.stringify({ isHA: true, properties: { electricLevel: 1 } }));
  assert.equal(s.hub.read(c).soc, 71);
  // register/time-sync beantwortet die Cloud-Verbindung NIE
  const before = cl.pubs.length;
  cl.emit("message", "iot/prodc/devc/register", JSON.stringify({ params: { token: "t" } }));
  cl.emit("message", "iot/prodc/devc/time-sync", JSON.stringify({ messageId: 1 }));
  assert.equal(cl.pubs.length, before, "keine Antwort an die Cloud");
  s.hub.stop(); s2.hub.stop();
});

test("Cloud: Zugangsdaten nicht abrufbar -> Fehlerstatus und Backoff (kein Dauerfeuer auf die API)", async () => {
  let calls = 0;
  const s = setup([dev({ id: "c", via: "cloud" })], { enabled: true, apptoken: "TOK" }, async () => { calls++; throw new Error("Cloud: Token ungültig"); });
  s.hub.start(); await sleep(20);
  assert.equal(calls, 1);
  assert.match(s.hub.cloudStatus().error, /Token ungültig/);
  (s.hub as any).applyCloud(); (s.hub as any).applyCloud(); await sleep(20);
  assert.equal(calls, 1, "innerhalb der Wartezeit kein erneuter Abruf");
  assert.equal(s.clients.length, 0);
  s.hub.stop();
});

test("Cloud: mehrere Verbindungsfehler ohne Erfolg -> Client wird verworfen, Zugangsdaten werden neu abgerufen", async () => {
  const s = setup([dev({ id: "c", via: "cloud" })], { enabled: true, apptoken: "TOK" });
  s.hub.start(); await sleep(20);
  const cl = s.clients[0];
  assert.equal(cl.opts.clientId, "cid-1", "zuerst die Original-Client-ID (nur damit nimmt der Broker Abos an)");
  for (let i = 0; i < 4; i++) cl.emit("error", new Error("CONNACK abgelehnt"));
  assert.equal(cl.stopped, true);
  (s.hub as any).cloudRetryAt = 0;
  (s.hub as any).applyCloud(); await sleep(20);
  assert.equal(s.clients[1].opts.clientId, "cid-1-zo", "nach Fehlschlag: die andere Variante (Suffix)");
  assert.equal(s.hub.cloudStatus().connected, false);
  assert.match(s.hub.cloudStatus().error, /CONNACK/);
  s.hub.stop();
});

test("Cloud: nachtraeglich hinzugefuegtes Cloud-Geraet wird abonniert; Cloud aus -> Client wird beendet", async () => {
  const devices = [dev({ id: "c", via: "cloud" })];
  let cfg = { enabled: true, apptoken: "TOK" };
  const s = setup(devices, cfg);
  (s.hub as any).opts.cloud = () => cfg;
  s.hub.start(); await sleep(20);
  const cl = s.clients[0]; cl.up();
  devices.push(dev({ id: "c2", prodkey: "prodx", deviceId: "devx", via: "cloud" }));
  (s.hub as any).applyCloud();
  assert.ok(cl.subs.includes("iot/prodx/devx/#"), "neues Geraet abonniert");
  cfg = { enabled: false, apptoken: "TOK" };
  (s.hub as any).applyCloud();
  assert.equal(cl.stopped, true, "Cloud aus -> beendet");
  s.hub.stop();
});

test("Topics je Quelle: lokal ohne Cloud-Geraete, Cloud nur die eigenen; ohne MQTT-Geraete Wildcard lokal", () => {
  const c = dev({ id: "c", via: "cloud" });
  const l = dev({ id: "l", prodkey: "prodl", deviceId: "devl" });
  const { hub } = setup([c, l], { enabled: true, apptoken: "x" });
  assert.ok(hub.subscribeTopics("local").every((t) => t.includes("prodl")));
  assert.ok(hub.subscribeTopics("cloud").every((t) => t.includes("prodc")));
  assert.deepEqual(setup([c], undefined).hub.subscribeTopics("local"), [], "nur Cloud-Geraete: lokal nichts abonnieren");
  assert.deepEqual(setup([], undefined).hub.subscribeTopics("local"), ["#"]);
});

test("Config: via cloud und cloud-Einstellungen ueberleben normalizeConfig; apptoken wird nur fuer MQTT-Geraete uebernommen", async () => {
  const { normalizeConfig } = await import("../src/config.ts");
  const c = normalizeConfig({ cloud: { enabled: true, apptoken: "ABC" }, devices: [
    { id: "a", ip: "x", transport: "mqtt", prodkey: "p", deviceId: "d", via: "cloud" },
    { id: "b", ip: "1.2.3.4", via: "cloud" },                       // HTTP-Geraet: via wird verworfen
    { id: "c", ip: "", transport: "mqtt", prodkey: "p2", deviceId: "d2" },
  ] });
  assert.deepEqual(c.cloud, { enabled: true, apptoken: "ABC" });
  assert.equal(c.devices[0].via, "cloud");
  assert.equal(c.devices[1].via, undefined);
  assert.equal(c.devices[2].via, undefined);
  assert.deepEqual(normalizeConfig({}).cloud, { enabled: false, apptoken: "" });
});

test("Cloud gegen echten Mosquitto als Cloud-Broker: verbinden (MQTT 3.1), Report lesen, getAll + Schreiben kommen an", async (t) => {
  const mosquitto = spawnSync("which", ["mosquitto"]).stdout?.toString().trim();
  if (!mosquitto) { t.skip("mosquitto nicht installiert"); return; }
  const port: number = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
  const dir = mkdtempSync(join(tmpdir(), "zo-cloud-"));
  const conf = join(dir, "m.conf");
  writeFileSync(conf, `listener ${port} 127.0.0.1\nallow_anonymous true\n`);
  const proc = spawn(mosquitto, ["-c", conf], { stdio: "ignore" });
  t.after(() => { try { proc.kill(); } catch { /* egal */ } });
  for (const t0 = Date.now(); ; await sleep(100)) {
    if (await new Promise<boolean>((res) => { const s = net.connect(port, "127.0.0.1"); s.once("connect", () => { s.end(); res(true); }); s.once("error", () => res(false)); })) break;
    if (Date.now() - t0 > 5000) throw new Error("Mosquitto startet nicht");
  }
  const c = dev({ id: "c", via: "cloud", prodkey: "pc1", deviceId: "dv1" });
  const hub = new MqttHub({
    broker: () => ({ host: "", port: 1883, user: "", password: "" }), devices: () => [c], dryRun: () => false, log: () => {},
    cloud: () => ({ enabled: true, apptoken: "TOK" }),
    cloudInfo: async () => ({ host: "127.0.0.1", port, username: "", password: "", clientId: "zo-cloud-test" }),
  });
  const spy = new MqttClient({ host: "127.0.0.1", port, clientId: "spy" });
  const got: Array<{ topic: string; payload: any }> = [];
  await new Promise<void>((res, rej) => { spy.on("connect", () => { spy.subscribe("iot/pc1/dv1/#"); res(); }); spy.on("error", rej); spy.start(); });
  spy.on("message", (topic: string, payload: string) => got.push({ topic, payload: JSON.parse(payload) }));
  t.after(() => { spy.stop(); hub.stop(); });
  hub.start();
  for (const t0 = Date.now(); !hub.cloudStatus().connected; await sleep(50)) if (Date.now() - t0 > 6000) throw new Error("Cloud-Client verbindet nicht: " + hub.cloudStatus().error);
  // Geraet meldet sich ueber die "Cloud"
  await sleep(300);
  spy.publish("/pc1/dv1/properties/report", JSON.stringify({ sn: "SN9", properties: { electricLevel: 64, acMode: 2, socLimit: 0, outputHomePower: 120 } }));
  for (const t0 = Date.now(); ; await sleep(50)) {
    try { assert.equal(hub.read(c).soc, 64); break; } catch (e) { if (Date.now() - t0 > 4000) throw e; }
  }
  // getAll wurde beim Verbinden angefordert, Schreiben kommt beim "Geraet" an
  for (const t0 = Date.now(); !got.some((g) => g.topic === "iot/pc1/dv1/properties/read"); await sleep(50)) if (Date.now() - t0 > 3000) throw new Error("getAll kam nicht an");
  hub.write(c, { acMode: 2, outputLimit: 250, inputLimit: 0 });
  for (const t0 = Date.now(); !got.some((g) => g.topic === "iot/pc1/dv1/properties/write"); await sleep(50)) if (Date.now() - t0 > 3000) throw new Error("write kam nicht an");
  assert.equal(got.find((g) => g.topic === "iot/pc1/dv1/properties/write")!.payload.properties.outputLimit, 250);
});

test("Zendure-API: Geraeteliste und MQTT-Zugangsdaten kommen aus derselben Antwort (signierte Anfrage)", async () => {
  const { cloudDeviceList, cloudMqttInfo } = await import("../src/io/cloud.ts");
  const token = Buffer.from("https://api.example.com.KEY123").toString("base64");
  const seen: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: any) => {
    seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ code: 200, success: true, data: {
      deviceList: [{ snNumber: "SN1", productKey: "gda3tb", deviceKey: "dk1", deviceName: "Hyper", productModel: "Hyper 2000", online: true }],
      mqtt: { url: "mqtt.example.com:2883", username: "usr", password: "pw", clientId: "cl-1" } } }));
  }) as typeof fetch;
  try {
    const info = await cloudMqttInfo(token);
    assert.deepEqual(info, { host: "mqtt.example.com", port: 2883, username: "usr", password: "pw", clientId: "cl-1", online: { dk1: true } });
    assert.equal(seen[0].url, "https://api.example.com/api/ha/deviceList");
    assert.equal(seen[0].body.appKey, "KEY123");
    assert.ok(seen[0].headers.sign && /^[0-9A-F]{40}$/.test(seen[0].headers.sign), "SHA1-Signatur");
    const list = await cloudDeviceList(token);
    assert.equal(list[0].kind, "hyper");
    assert.equal(list[0].transport, "mqtt");
    assert.equal(list[0].deviceId, "dk1");
    // ohne Port in der URL: 1883; ohne mqtt-Block: klare Fehlermeldung
    globalThis.fetch = (async () => new Response(JSON.stringify({ code: 200, success: true, data: { deviceList: [], mqtt: { url: "broker.example" } } }))) as typeof fetch;
    assert.equal((await cloudMqttInfo(token)).port, 1883);
    globalThis.fetch = (async () => new Response(JSON.stringify({ code: 200, success: true, data: { deviceList: [] } }))) as typeof fetch;
    await assert.rejects(() => cloudMqttInfo(token), /keine MQTT-Zugangsdaten/);
    globalThis.fetch = (async () => new Response(JSON.stringify({ code: 401, success: false, msg: "sign error" }))) as typeof fetch;
    await assert.rejects(() => cloudMqttInfo(token), /sign error/);
    await assert.rejects(() => cloudMqttInfo("kein-base64-mit-punkt"), /apptoken/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Cloud: Geraete, die die Cloud als offline fuehrt und die nichts melden, werden im Status genannt (nicht mit der Cloud verbunden)", async () => {
  const a = dev({ id: "a", label: "SF800", via: "cloud", deviceId: "dk-off" });
  const b = dev({ id: "b", label: "Hyper", via: "cloud", prodkey: "prodb", deviceId: "dk-on" });
  const s = setup([a, b], { enabled: true, apptoken: "TOK" }, async () => ({ host: "h", port: 1, username: "", password: "", clientId: "c", online: { "dk-off": false, "dk-on": true } }));
  s.hub.start(); await sleep(20);
  s.clients[0].up();
  assert.deepEqual(s.hub.cloudStatus().notInCloud, ["SF800"], "nur das als offline gefuehrte Geraet");
  assert.ok(s.logs.some((l) => /SF800.*als offline geführt/.test(l)), "Hinweis im Log");
  // sobald es doch Meldungen schickt, verschwindet der Hinweis
  s.clients[0].emit("message", "iot/prodc/dk-off/properties/report", JSON.stringify({ properties: { electricLevel: 50, acMode: 1, socLimit: 0 } }));
  assert.deepEqual(s.hub.cloudStatus().notInCloud, []);
  s.hub.stop();
});

test("Cloud: abgelehnte Subscriptions (SUBACK 0x80) werden gemeldet und loesen den Wechsel der Client-ID-Variante aus", async () => {
  const s = setup([dev({ id: "c", via: "cloud" })], { enabled: true, apptoken: "TOK" });
  s.hub.start(); await sleep(20);
  const first = s.clients[0];
  first.up();
  assert.equal(first.opts.clientId, "cid-1");
  first.emit("suback", 1, [0x80]);                    // Broker verbindet, verweigert aber das Abonnieren
  assert.equal(first.stopped, true, "Client verworfen");
  assert.match(s.hub.cloudStatus().error, /abgelehnt/);
  assert.ok(s.logs.some((l) => /Abo abgelehnt \(Original-Client-ID\)/.test(l)));
  (s.hub as any).cloudRetryAt = 0; (s.hub as any).applyCloud(); await sleep(20);
  assert.equal(s.clients[1].opts.clientId, "cid-1-zo", "zweiter Versuch mit der anderen ID");
  s.clients[1].up();
  s.clients[1].emit("suback", 2, [0x80]);             // auch das abgelehnt -> lange Pause, kein Dauerfeuer
  assert.ok(Date.now() < (s.hub as any).cloudRetryAt - 200000, "nach zwei abgelehnten Varianten ~5 min Pause");
  // angenommene Abos aendern nichts
  const t = setup([dev({ id: "c", via: "cloud" })], { enabled: true, apptoken: "TOK" });
  t.hub.start(); await sleep(20); t.clients[0].up(); t.clients[0].emit("suback", 1, [0, 0, 0, 0]);
  assert.equal(t.clients[0].stopped, false);
  s.hub.stop(); t.hub.stop();
});

test("Cloud: verbunden, aber lange keine Nachricht -> Verbindung wird neu aufgebaut; mit Nachrichten bleibt sie bestehen", async () => {
  const c = dev({ id: "c", via: "cloud" });
  const mk = () => {
    const s = setup([c], { enabled: true, apptoken: "TOK" });
    (s.hub as any).opts.cloudQuietMs = 80;
    return s;
  };
  // still -> Neuaufbau
  let s = mk();
  s.hub.start(); await sleep(30);
  assert.equal(s.clients.length, 1);
  s.clients[0].up();
  await sleep(120);
  (s.hub as any).applyCloud();
  assert.equal(s.clients[0].stopped, true, "stille Verbindung muss gestoppt werden");
  assert.ok(s.logs.some((l) => /keine Nachricht/.test(l)), s.logs.join(" | "));
  await sleep(30);
  (s.hub as any).applyCloud(); await sleep(30);
  assert.equal(s.clients.length, 2, "danach neuer Client");
  s.hub.stop();
  // mit Nachrichten -> bleibt
  s = mk();
  s.hub.start(); await sleep(30);
  s.clients[0].up();
  for (let i = 0; i < 4; i++) { await sleep(40); s.clients[0].emit("message", "/prodc/devc/properties/report", JSON.stringify({ properties: { electricLevel: 50 } })); (s.hub as any).applyCloud(); }
  assert.equal(s.clients[0].stopped, false, "aktive Verbindung bleibt");
  assert.equal(s.clients.length, 1);
  s.hub.stop();
});

test("Cloud: staendige Trennungen (zwei Programme mit demselben Konto) werden als Konflikt gemeldet", async () => {
  const s = setup([dev({ id: "c", via: "cloud" })], { enabled: true, apptoken: "TOK" });
  s.hub.start(); await sleep(30);
  const c = s.clients[0];
  assert.equal(s.hub.cloudStatus().conflict, false);
  for (let i = 0; i < 2; i++) { c.up(); c.emit("close"); }
  assert.equal(s.hub.cloudStatus().conflict, false, "2 Trennungen sind noch kein Konflikt");
  c.up(); c.emit("close");
  assert.equal(s.hub.cloudStatus().conflict, true, "3 Trennungen in kurzer Zeit = Konflikt");
  assert.ok(s.logs.some((l) => /immer wieder getrennt/.test(l)), s.logs.join(" | "));
  s.hub.stop();
});

test("Cloud: zweiter Server – zweite Verbindung mit gleichen Zugangsdaten, Meldungen von beiden, Befehle ueber den Server der zuletzt geantwortet hat", async () => {
  const a = dev({ id: "a", prodkey: "prodA", deviceId: "devA", via: "cloud" });
  const b = dev({ id: "b", prodkey: "prodB", deviceId: "devB", via: "cloud" });
  const s = setup([a, b], { enabled: true, apptoken: "TOK", server2: "mqtt-eu.zen-iot.com" });
  s.hub.start(); await sleep(20);
  assert.equal(s.clients.length, 2, "zwei Cloud-Verbindungen");
  const [c1, c2] = s.clients;
  assert.equal(c1.opts.host, "cloud.example");
  assert.deepEqual([c2.opts.host, c2.opts.port, c2.opts.username, c2.opts.password, c2.opts.clientId], ["mqtt-eu.zen-iot.com", 1883, "u", "p", "cid-1"], "Server 2 mit denselben Zugangsdaten");
  c1.up(); c2.up();
  assert.deepEqual(c2.subs.sort(), c1.subs.sort(), "gleiche Topics auf beiden Servern");
  assert.equal(s.hub.cloudStatus().server2?.connected, true);
  // Geraet A antwortet nur ueber Server 1, Geraet B nur ueber Server 2
  c1.emit("message", "/prodA/devA/properties/report", JSON.stringify({ sn: "SNA", properties: { electricLevel: 50 } }));
  c2.emit("message", "/prodB/devB/properties/report", JSON.stringify({ sn: "SNB", properties: { electricLevel: 60 } }));
  c1.pubs.length = 0; c2.pubs.length = 0;
  s.hub.write(a, { acMode: 2, outputLimit: 100, inputLimit: 0 });
  s.hub.write(b, { acMode: 2, outputLimit: 200, inputLimit: 0 });
  assert.ok(c1.pubs.some((p) => p.topic === "iot/prodA/devA/properties/write") && !c1.pubs.some((p) => p.topic.includes("prodB")), "A nur ueber Server 1");
  assert.ok(c2.pubs.some((p) => p.topic === "iot/prodB/devB/properties/write") && !c2.pubs.some((p) => p.topic.includes("prodA")), "B nur ueber Server 2");
  s.hub.stop();
});

test("Cloud: zweiter Server – eigene Zugangsdaten, Geraet ohne bekannte Quelle bekommt Befehle ueber alle verbundenen Server, kein Server 2 = nur eine Verbindung", async () => {
  const a = dev({ id: "a", prodkey: "prodA", deviceId: "devA", via: "cloud" });
  const s = setup([a], { enabled: true, apptoken: "TOK", server2: "eu.example:8883", server2User: "uu", server2Password: "pp", server2ClientId: "cc" });
  s.hub.start(); await sleep(20);
  const [c1, c2] = s.clients;
  assert.deepEqual([c2.opts.host, c2.opts.port, c2.opts.username, c2.opts.password, c2.opts.clientId], ["eu.example", 8883, "uu", "pp", "cc"]);
  c1.up(); c2.up(); c1.pubs.length = 0; c2.pubs.length = 0;
  s.hub.write(a, { acMode: 2, outputLimit: 100, inputLimit: 0 });
  assert.ok(c1.pubs.some((p) => p.topic.endsWith("properties/write")) && c2.pubs.some((p) => p.topic.endsWith("properties/write")), "Quelle unbekannt: an beide");
  s.hub.stop();
  const t = setup([a], { enabled: true, apptoken: "TOK" });
  t.hub.start(); await sleep(20);
  assert.equal(t.clients.length, 1);
  assert.equal(t.hub.cloudStatus().server2, undefined);
  t.hub.stop();
});

test("Cloud: zweites Konto (apptoken 2) – Zugangsdaten und Server kommen aus der API des 2. Kontos, Routing je Geraet", async () => {
  const a = dev({ id: "a", prodkey: "prodA", deviceId: "devA", via: "cloud" });
  const b = dev({ id: "b", prodkey: "prodB", deviceId: "devB", via: "cloud" });
  const calls: string[] = [];
  const info = async (tok: string) => {
    calls.push(tok);
    return tok === "TOK2"
      ? { host: "mqtt-eu.example", port: 1883, username: "u2", password: "p2", clientId: "cid-2", online: { devB: true } }
      : { host: "cloud.example", port: 1883, username: "u", password: "p", clientId: "cid-1", online: { devA: true } };
  };
  const s = setup([a, b], { enabled: true, apptoken: "TOK", apptoken2: "TOK2" }, info);
  s.hub.start(); await sleep(60);
  assert.equal(s.clients.length, 2, "zwei Verbindungen (zwei Konten)");
  const [c1, c2] = s.clients;
  assert.deepEqual([c1.opts.host, c1.opts.username, c1.opts.clientId], ["cloud.example", "u", "cid-1"]);
  assert.deepEqual([c2.opts.host, c2.opts.username, c2.opts.password, c2.opts.clientId], ["mqtt-eu.example", "u2", "p2", "cid-2"], "Zugangsdaten des 2. Kontos");
  assert.deepEqual(calls.filter((t) => t === "TOK2").length, 1, "API des 2. Kontos nur einmal abgefragt");
  c1.up(); c2.up();
  assert.equal(s.hub.cloudStatus().server2?.connected, true);
  c1.emit("message", "/prodA/devA/properties/report", JSON.stringify({ sn: "SNA", properties: { electricLevel: 50 } }));
  c2.emit("message", "/prodB/devB/properties/report", JSON.stringify({ sn: "SNB", properties: { electricLevel: 60 } }));
  c1.pubs.length = 0; c2.pubs.length = 0;
  s.hub.write(a, { acMode: 2, outputLimit: 100, inputLimit: 0 });
  s.hub.write(b, { acMode: 2, outputLimit: 200, inputLimit: 0 });
  assert.ok(c1.pubs.some((p) => p.topic.includes("prodA")) && !c1.pubs.some((p) => p.topic.includes("prodB")));
  assert.ok(c2.pubs.some((p) => p.topic.includes("prodB")) && !c2.pubs.some((p) => p.topic.includes("prodA")));
  await sleep(5100);   // Konfig-Takt (5 s): keine erneute API-Abfrage fuer Konto 2, keine neue Verbindung
  assert.equal(calls.filter((t) => t === "TOK2").length, 1);
  assert.equal(s.clients.length, 2);
  s.hub.stop();
});
