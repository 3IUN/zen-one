import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_REGULATION } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceConfig } from "../src/core/types.ts";
import { parseDeviceReport, type DeviceReport } from "../src/io/device_http.ts";
import {
  encodeConnect,
  encodePublish,
  encodeSubscribe,
  MqttClient,
  parsePackets,
  parsePublish,
} from "../src/io/mqtt_client.ts";
import { MqttHub } from "../src/io/mqtt_devices.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";

// ---------------------------------------------------------------------------
// Paket-Codec
// ---------------------------------------------------------------------------

test("MQTT-Codec: CONNECT-Paket enthält Protokollname, Client-ID und Flags", () => {
  const c = encodeConnect({ clientId: "zo-test", username: "u", password: "p", keepalive: 30 });
  assert.equal(c[0], 0x10);
  assert.ok(c.includes(Buffer.from("MQTT")));
  assert.ok(c.includes(Buffer.from("zo-test")));
  assert.ok(c.includes(Buffer.from("u")) && c.includes(Buffer.from("p")));
  // Flags: clean session + username + password
  const idx = c.indexOf(Buffer.from("MQTT"));
  assert.equal(c[idx + 4], 0x04); // Protokolllevel 4
  assert.equal(c[idx + 5], 0xc2);
});

test("MQTT-Codec: Publish/Subscribe kodieren und wieder parsen", () => {
  const pub = encodePublish("/prod/dev/properties/report", '{"properties":{"electricLevel":50}}');
  const { packets, rest } = parsePackets(pub);
  assert.equal(rest.length, 0);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].type, 3);
  const m = parsePublish(packets[0]);
  assert.equal(m.topic, "/prod/dev/properties/report");
  assert.equal(m.payload.toString(), '{"properties":{"electricLevel":50}}');
  assert.equal(m.qos, 0);

  // zwei Pakete in einem Puffer + halbes drittes
  const two = Buffer.concat([encodePublish("a/b", "x"), pub]);
  const p1 = parsePackets(two);
  assert.equal(p1.packets.length, 2);
  const p2 = parsePackets(Buffer.concat([pub, pub.subarray(0, 5)]));
  assert.equal(p2.packets.length, 1);
  assert.equal(p2.rest.length, 5);

  const sub = encodeSubscribe(7, ["#", "a/+/c"]);
  assert.equal(sub[0], 0x82);
  const sp = parsePackets(sub).packets[0];
  assert.equal(sp.type, 8);
  assert.equal(sp.body.readUInt16BE(0), 7);
});

// ---------------------------------------------------------------------------
// Hub: Report → DeviceReport, Befehlsübersetzung
// ---------------------------------------------------------------------------

function dev(over: Partial<DeviceConfig> = {}): DeviceConfig {
  return {
    id: "dev1",
    label: "Test MQTT",
    ip: "",
    minSoc: 10,
    maxSoc: 100,
    dischargeAllowed: true,
    reverse: true,
    maxInputPower: 2400,
    maxOutput: 2400,
    inputLimit: 0,
    gridOffMode: 0,
    capacityKwh: 0,
    transport: "mqtt",
    prodkey: "B3Dxda",
    deviceId: "dev1",
    kind: "hyper",
    ...over,
  };
}

function makeHub(devices: DeviceConfig[], opts: Partial<ConstructorParameters<typeof MqttHub>[0]> = {}) {
  const out: Array<{ topic: string; payload: any }> = [];
  const hub = new MqttHub({
    broker: () => ({ host: "127.0.0.1", port: 1883, user: "", password: "", userId: 38555 }),
    devices: () => devices,
    dryRun: () => false,
    log: () => {},
    publish: (topic, payload) => {
      out.push({ topic, payload: JSON.parse(payload) });
      return true;
    },
    connected: () => true,
    ...opts,
  });
  return { hub, out };
}

function report(hub: MqttHub, dc: DeviceConfig, props: Record<string, unknown>, sn = "SN123") {
  hub.handleMessage(`/${dc.prodkey}/${dc.deviceId}/properties/report`, JSON.stringify({ sn, properties: props }));
}

test("MQTT-Hub: Report wird zu DeviceReport (SOC, Solar, acMode, Seriennummer)", () => {
  const d = dev();
  const { hub } = makeHub([d]);
  report(hub, d, { electricLevel: 55, outputHomePower: 0, gridInputPower: 0, solarInputPower: 420, acMode: 1, socSet: 1000 }, "SNH");
  const r = hub.read(d);
  assert.equal(r.soc, 55);
  assert.equal(r.solarPower, 420);
  assert.equal(r.acMode, 1);
  assert.equal(r.serial, "SNH");
  assert.equal(r.socSet, 1000);

  // properties/energy wird in die Live-Werte gemappt
  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/properties/energy`, JSON.stringify({ properties: { chargePower: 111, outputPower: 222 } }));
  const r2 = hub.read(d);
  assert.equal(r2.gridInputPower, 111);
  assert.equal(r2.outputHomePower, 222);
});

test("MQTT-Hub: veralteter/fehlender Report → offline", () => {
  const d = dev();
  const { hub } = makeHub([d], { staleMs: -1 });
  assert.throws(() => hub.read(d), /kein MQTT-Report/);
  report(hub, d, { electricLevel: 50 });
  assert.throws(() => hub.read(d), /zu alt/);
});

test("MQTT-Hub: Hyper – Entladen/Laden/Standby als deviceAutomation", () => {
  const d = dev({ kind: "hyper" });
  const { hub, out } = makeHub([d]);
  report(hub, d, { electricLevel: 60 });

  hub.write(d, { acMode: 2, outputLimit: 500, inputLimit: 0, smartMode: 1 });
  assert.equal(out.length, 1);
  assert.equal(out[0].topic, "iot/B3Dxda/dev1/function/invoke");
  assert.equal(out[0].payload.function, "deviceAutomation");
  assert.equal(out[0].payload.deviceKey, "dev1");
  assert.equal(out[0].payload.arguments[0].autoModelProgram, 2);
  assert.equal(out[0].payload.arguments[0].autoModelValue.outPower, 500);
  assert.equal(out[0].payload.arguments[0].autoModel, 8);
  assert.equal(typeof out[0].payload.messageId, "number");
  assert.equal(out[0].payload.deviceId, "dev1");

  hub.write(d, { acMode: 1, outputLimit: 0, inputLimit: 300, smartMode: 1 });
  const last = out.at(-1)!.payload;
  assert.equal(last.arguments[0].autoModelProgram, 1);
  assert.equal(last.arguments[0].autoModelValue.chargingPower, 300);
  assert.equal(last.arguments[0].autoModelValue.chargingType, 1);

  hub.write(d, { acMode: 2, outputLimit: 0, inputLimit: 0, smartMode: 1 });
  const off = out.at(-1)!.payload;
  assert.equal(off.arguments[0].autoModelProgram, 0);
  assert.equal(off.arguments[0].autoModel, 0);
});

test("MQTT-Hub: Hyper – autoModel != 0 im Report wird auf 0 gesetzt (bzw. nur geloggt im dryRun)", () => {
  const d = dev({ kind: "hyper" });
  const { hub, out } = makeHub([d]);
  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/properties/report`, JSON.stringify({ properties: { electricLevel: 50, autoModel: 2 } }));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].payload.properties, { autoModel: 0 });

  const logs: string[] = [];
  const dry = makeHub([d], { dryRun: () => true, log: (m) => logs.push(m) });
  dry.hub.handleMessage(`/${d.prodkey}/${d.deviceId}/properties/report`, JSON.stringify({ properties: { electricLevel: 50, autoModel: 2 } }));
  assert.equal(dry.out.length, 0);
  assert.ok(logs.some((l) => l.includes("DRYRUN")));
});

test("MQTT-Hub: SolarFlow reicht zenSDK-Props durch", () => {
  const d = dev({ kind: "solarflow", prodkey: "8ABC", deviceId: "sf1" });
  const { hub, out } = makeHub([d]);
  report(hub, d, { electricLevel: 70 });
  hub.write(d, { acMode: 2, outputLimit: 120, inputLimit: 0, smartMode: 1 });
  assert.equal(out[0].topic, "iot/8ABC/sf1/properties/write");
  assert.deepEqual(out[0].payload.properties, { acMode: 2, outputLimit: 120, inputLimit: 0, smartMode: 1 });
});

test("MQTT-Hub: AIO kann nicht AC-laden → Standby", () => {
  const d = dev({ kind: "aio", prodkey: "ywf7hv", deviceId: "aio1" });
  const { hub, out } = makeHub([d]);
  hub.write(d, { acMode: 1, outputLimit: 0, inputLimit: 400, smartMode: 1 });
  const p = out.at(-1)!.payload;
  assert.equal(p.function, "deviceAutomation");
  assert.equal(p.arguments[0].autoModelProgram, 0);

  hub.write(d, { acMode: 2, outputLimit: 700, inputLimit: 0, smartMode: 1 });
  const p2 = out.at(-1)!.payload;
  assert.equal(p2.arguments[0].autoModelProgram, 2);
  assert.equal(p2.arguments[0].autoModelValue.outPower, 700);
});

test("MQTT-Hub: Hub – discharge als Zahl, Laden nur mit gebundenem Ace", () => {
  const hubDev = dev({ id: "hub1", kind: "hub", prodkey: "73bktv", deviceId: "hubdev" });
  const ace = dev({ id: "ace1", kind: "ace", prodkey: "8bm93h", deviceId: "acedev", sn: "SNHUB" });
  const { hub, out } = makeHub([hubDev, ace]);
  hub.handleMessage(`/${hubDev.prodkey}/${hubDev.deviceId}/properties/report`, JSON.stringify({ sn: "SNHUB", properties: { electricLevel: 50 } }));
  hub.handleMessage(`/${ace.prodkey}/${ace.deviceId}/properties/report`, JSON.stringify({ sn: "SNACE", properties: { electricLevel: 50, bindSn: "SNHUB" } }));

  hub.write(hubDev, { acMode: 2, outputLimit: 400, inputLimit: 0, smartMode: 1 });
  const p = out.at(-1)!.payload;
  assert.equal(p.arguments[0].autoModelValue, 400);

  hub.write(hubDev, { acMode: 1, outputLimit: 0, inputLimit: 200, smartMode: 1 });
  const p2 = out.at(-1)!;
  assert.equal(p2.payload.deviceKey, "acedev"); // Laden läuft über das gebundene Ace
  assert.equal(p2.payload.arguments[0].autoModelValue.chargingPower, 200);
});

test("MQTT-Hub: Ace standalone – inputLimit in 50-W-Schritten, autoOff davor", () => {
  const d = dev({ id: "ace2", kind: "ace", prodkey: "8bm93h", deviceId: "ace2" });
  const { hub, out } = makeHub([d]);
  report(hub, d, { electricLevel: 50 });
  hub.write(d, { acMode: 1, outputLimit: 0, inputLimit: 520, smartMode: 1 });
  assert.equal(out.length, 2);
  assert.equal(out[0].payload.function, "deviceAutomation");
  assert.equal(out[0].payload.arguments[0].autoModelProgram, 0);
  assert.equal(out[1].topic, "iot/8bm93h/ace2/properties/write");
  assert.deepEqual(out[1].payload.properties, { inputLimit: 500 });
  // gleiches Ziel → kein neuer Write
  hub.write(d, { acMode: 1, outputLimit: 0, inputLimit: 520, smartMode: 1 });
  assert.equal(out.length, 2);
});

test("MQTT-Hub: register/time-sync werden beantwortet", () => {
  const d = dev({ kind: "hyper" });
  const { hub, out } = makeHub([d]);
  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/register`, JSON.stringify({ params: { token: "tok-1" } }));
  assert.equal(out[0].topic, "iot/B3Dxda/dev1/register/replay");
  assert.equal(out[0].payload.token, "tok-1");
  assert.equal(out[0].payload.params.result, 0);
  assert.equal(out[0].payload.params.userId, 38555);

  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/time-sync`, JSON.stringify({ messageId: 7 }));
  const ts = out.at(-1)!;
  assert.equal(ts.topic, "iot/B3Dxda/dev1/time-sync/reply");
  assert.equal(ts.payload.messageId, 7);
  assert.equal(ts.payload.userId, 38555);
  assert.match(ts.payload.zoneOffset, /^[+-]\d\d:\d\d$/);
});

test("MQTT-Hub: unbekannte Topics/Geräte werden ignoriert", () => {
  const d = dev();
  const { hub, out } = makeHub([d]);
  hub.handleMessage("/other/device/properties/report", JSON.stringify({ properties: { electricLevel: 50 } }));
  hub.handleMessage("kein/topic", "x");
  hub.handleMessage(`/B3Dxda/dev1/properties/report`, "kein json");
  assert.equal(out.length, 0);
});

// ---------------------------------------------------------------------------
// Regulator: MQTT-Gerät nutzt readMqtt/writeMqtt
// ---------------------------------------------------------------------------

test("Regulator: MQTT-Gerät liest/schreibt über die MQTT-Hooks", async () => {
  const cfg: any = {
    port: 8080,
    dryRun: false,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [dev({ kind: "solarflow" })],
    regulation: { ...structuredClone(DEFAULT_REGULATION) },
  };
  const rep: DeviceReport = parseDeviceReport({ sn: "SN1", properties: { electricLevel: 60, outputHomePower: 0, gridInputPower: 0, solarInputPower: 0, acMode: 1 } });
  const writes: Array<Record<string, number>> = [];
  let reads = 0;
  const io: RegulatorIo = {
    async readGrid() {
      return 500;
    },
    async readDevice() {
      throw new Error("HTTP darf bei MQTT-Geräten nicht genutzt werden");
    },
    async writeDevice() {
      throw new Error("HTTP-Write darf bei MQTT-Geräten nicht genutzt werden");
    },
    readMqtt() {
      reads += 1;
      return rep;
    },
    writeMqtt(_dc, props) {
      writes.push(props);
    },
  };
  const reg = new Regulator(prepare(cfg), io);
  await reg.cycle();
  assert.ok(reads >= 1);
  const ctrl = writes.filter((w) => "acMode" in w);
  assert.equal(ctrl.length, 1);
  assert.equal(ctrl[0].acMode, 2);
  assert.equal(ctrl[0].outputLimit, 500);
  assert.equal(reg.getSnapshot().devices[0].available, true);
});

// ---------------------------------------------------------------------------
// Echter Broker (Mosquitto), falls vorhanden
// ---------------------------------------------------------------------------

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

test("MQTT-Client gegen echten Mosquitto: connect, subscribe, publish", async (t) => {
  const mosquitto = spawnSync("which", ["mosquitto"]).stdout?.toString().trim();
  if (!mosquitto) {
    t.skip("mosquitto nicht installiert");
    return;
  }
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "zo-mqtt-"));
  const conf = join(dir, "mosquitto.conf");
  writeFileSync(conf, `listener ${port} 127.0.0.1\nallow_anonymous true\n`);
  const proc = spawn(mosquitto, ["-c", conf], { stdio: "ignore" });
  t.after(() => {
    try {
      proc.kill();
    } catch {
      /* egal */
    }
  });
  // warten bis der Broker lauscht
  const deadline = Date.now() + 5000;
  for (;;) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, "127.0.0.1");
      s.once("connect", () => {
        s.end();
        resolve(true);
      });
      s.once("error", () => resolve(false));
    });
    if (ok) break;
    if (Date.now() > deadline) throw new Error("Mosquitto startet nicht");
    await new Promise((r) => setTimeout(r, 100));
  }

  const sub = new MqttClient({ host: "127.0.0.1", port, clientId: "zo-sub" });
  const pub = new MqttClient({ host: "127.0.0.1", port, clientId: "zo-pub" });
  const got: Array<{ topic: string; payload: string }> = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("kein CONNECT")), 4000);
    sub.on("connect", () => {
      clearTimeout(timer);
      sub.subscribe("/prod/dev/properties/report");
      resolve();
    });
    sub.on("error", reject);
    sub.start();
  });
  sub.on("message", (topic: string, payload: string) => got.push({ topic, payload }));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("kein CONNECT (pub)")), 4000);
    pub.on("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    pub.on("error", reject);
    pub.start();
  });
  await new Promise((r) => setTimeout(r, 300));
  pub.publish("/prod/dev/properties/report", JSON.stringify({ properties: { electricLevel: 42 } }));
  const deadline2 = Date.now() + 3000;
  while (!got.length && Date.now() < deadline2) await new Promise((r) => setTimeout(r, 50));
  assert.equal(got.length, 1);
  assert.equal(got[0].topic, "/prod/dev/properties/report");
  assert.equal(JSON.parse(got[0].payload).properties.electricLevel, 42);
  sub.stop();
  pub.stop();
});

test("Config: MQTT-Gerätefelder und Broker-userId überleben normalizeConfig", async () => {
  const { normalizeConfig } = await import("../src/config.ts");
  const c = normalizeConfig({
    broker: { host: "10.0.0.5", port: 1883, user: "u", password: "p", userId: 12345 },
    devices: [
      { id: "h1", transport: "mqtt", prodkey: "B3Dxda", deviceId: "dev1", kind: "hyper", sn: "SN1", label: "Hyper", ip: "" },
      { id: "s1", ip: "10.0.0.9", label: "SF" },
    ],
  });
  assert.equal(c.broker.userId, 12345);
  assert.equal(c.devices[0].transport, "mqtt");
  assert.equal(c.devices[0].prodkey, "B3Dxda");
  assert.equal(c.devices[0].deviceId, "dev1");
  assert.equal(c.devices[0].kind, "hyper");
  assert.equal(c.devices[0].sn, "SN1");
  assert.equal(c.devices[1].transport, undefined);
});

// ---------------------------------------------------------------------------
// Verbesserungen aus dem MQTT-Add-on: iot/-Praefix, getAll-Poll, packData, Ack/Retry, Subscribe
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("MQTT-Hub: Topics mit 'iot/'-Praefix werden verarbeitet (getAll-Antwort kommt als iot/<prod>/<dev>/properties/read/reply)", () => {
  const d = dev();
  const { hub } = makeHub([d]);
  hub.handleMessage(`iot/${d.prodkey}/${d.deviceId}/properties/read/reply`, JSON.stringify({ sn: "SNIOT", properties: { electricLevel: 61, acMode: 2, socLimit: 0 } }));
  const r = hub.read(d);
  assert.equal(r.soc, 61);
  assert.equal(r.serial, "SNIOT");
  hub.handleMessage(`iot/${d.prodkey}/${d.deviceId}/properties/report`, JSON.stringify({ properties: { acMode: 1 } }));
  assert.equal(hub.read(d).acMode, 1);
});

test("MQTT-Hub: getAll wird aktiv angefordert (properties/read) und nur fuer verbundene MQTT-Geraete", () => {
  const d1 = dev({ id: "a", deviceId: "A1", prodkey: "gda3tb" });
  const http = dev({ id: "h", transport: "http" as any, prodkey: "", deviceId: "" });
  const { hub, out } = makeHub([d1, http]);
  hub.pollAll();
  assert.equal(out.length, 1, "nur das MQTT-Geraet");
  assert.equal(out[0].topic, "iot/gda3tb/A1/properties/read");
  assert.deepEqual(out[0].payload.properties, ["getAll"]);
  assert.ok(out[0].payload.messageId > 0 && out[0].payload.deviceId === "A1" && out[0].payload.timestamp > 0, "Zendure-Envelope");
  const off = makeHub([d1], { connected: () => false });
  off.hub.pollAll();
  assert.equal(off.out.length, 0, "nicht verbunden: nichts senden");
});

test("MQTT-Hub: packData wird je pack-sn gemerged und im Report geliefert (Zellschutz sieht minVol/Temperatur)", () => {
  const d = dev();
  const { hub } = makeHub([d]);
  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/properties/report`, JSON.stringify({ sn: "S", properties: { electricLevel: 50, packData: [
    { sn: "P1", socLevel: 50, minVol: 3200, maxVol: 3300, maxTemp: 2931 }, { sn: "P2", socLevel: 48, minVol: 3190, maxVol: 3290, maxTemp: 2941 } ] } }));
  // Teil-Update (nur socLevel von P1) darf P2 und die Zellwerte von P1 nicht loeschen
  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/properties/report`, JSON.stringify({ properties: { packData: [{ sn: "P1", socLevel: 51 }] } }));
  const r = hub.read(d);
  assert.equal(r.packs.length, 2, "beide Packs bleiben");
  const p1 = r.packs.find((p) => p.sn === "P1")!;
  assert.equal(p1.soc, 51, "P1 aktualisiert");
  assert.ok(p1.minVolt !== null && p1.minVolt > 0, "minVol von P1 bleibt erhalten");
  // packData als eigene Ebene (neben properties)
  hub.handleMessage(`/${d.prodkey}/${d.deviceId}/properties/report`, JSON.stringify({ packData: [{ sn: "P3", socLevel: 40, minVol: 3100 }], properties: {} }));
  assert.equal(hub.read(d).packs.length, 3);
});

test("MQTT-Hub: Befehl wird nur wiederholt, wenn das Geraet nachweislich quittiert und der Befehl nicht ueberholt ist", async () => {
  const d = dev({ kind: "solarflow", prodkey: "abc123", deviceId: "SF1" });
  const { hub, out } = makeHub([d], { ackRetryMs: 25 });
  const writes = () => out.filter((o) => o.topic.endsWith("properties/write"));
  report(hub, d, { electricLevel: 50, acMode: 1, socLimit: 0 });
  // Geraet hat noch nie quittiert -> kein Retry (sonst doppelter Flash-Write)
  hub.write(d, { acMode: 2, outputLimit: 300, inputLimit: 0 });
  await sleep(70);
  assert.equal(writes().length, 1, "kein Retry ohne Ack-Nachweis");
  // Quittung per write/reply (messageId als String) -> Geraet gilt als quittierend
  hub.handleMessage(`iot/${d.prodkey}/${d.deviceId}/properties/write/reply`, JSON.stringify({ messageId: String(writes()[0].payload.messageId), success: true }));
  // naechster Befehl bleibt unquittiert -> genau 1 Wiederholung
  hub.write(d, { acMode: 2, outputLimit: 400, inputLimit: 0 });
  await sleep(90);
  assert.equal(writes().length, 3, "Original + genau 1 Wiederholung");
  assert.equal(writes()[2].payload.properties.outputLimit, 400);
  assert.equal(writes()[2].payload.messageId, writes()[1].payload.messageId, "gleiche messageId");
  // ueberholter Sollwert wird NICHT wiederholt
  hub.write(d, { acMode: 2, outputLimit: 500, inputLimit: 0 });
  hub.write(d, { acMode: 2, outputLimit: 600, inputLimit: 0 });
  await sleep(90);
  const w = writes().slice(3);
  assert.ok(!w.some((x, i) => x.payload.properties.outputLimit === 500 && i > 1), "500 W (ueberholt) nicht wiederholt");
  // getAll darf den Retry-Schutz nicht aushebeln (eigene messageId, zaehlt nicht als Steuerbefehl)
  hub.pollAll();
  assert.ok(out.some((o) => o.topic.endsWith("properties/read")));
});

test("MQTT-Hub: ein Report mit den geschriebenen Werten gilt als Quittung (Firmware ohne write/reply)", async () => {
  const d = dev({ kind: "solarflow", prodkey: "abc123", deviceId: "SF2" });
  const { hub, out } = makeHub([d], { ackRetryMs: 25 });
  const writes = () => out.filter((o) => o.topic.endsWith("properties/write"));
  report(hub, d, { electricLevel: 50, acMode: 1, socLimit: 0 });
  hub.write(d, { acMode: 2, outputLimit: 300, inputLimit: 0 });
  report(hub, d, { acMode: 2, outputLimit: 300, inputLimit: 0 });      // Abgleich -> Quittung
  hub.write(d, { acMode: 2, outputLimit: 350, inputLimit: 0 });        // jetzt unquittiert -> Wiederholung
  await sleep(90);
  assert.equal(writes().length, 3, "Original, Original2 + 1 Wiederholung");
});

test("MQTT-Hub: nur die Topics der konfigurierten Geraete werden abonniert (wie zendure_ha)", () => {
  const a = dev({ prodkey: "gDa3tb", deviceId: "D1" });
  const { hub } = makeHub([a]);
  const t = hub.subscribeTopics();
  for (const x of ["iot/gDa3tb/D1/#", "/gDa3tb/D1/#", "iot/gda3tb/D1/#", "/gda3tb/D1/#"]) assert.ok(t.includes(x), x + " fehlt: " + t.join(","));
  assert.ok(!t.includes("#"));
  assert.deepEqual(makeHub([]).hub.subscribeTopics(), ["#"], "ohne Geraete Wildcard");
});

test("Report ohne acMode: Richtung wird aus den gemessenen Leistungen abgeleitet (nicht 0 W)", () => {
  const d = dev();
  const { hub } = makeHub([d]);
  report(hub, d, { electricLevel: 50, outputHomePower: 320, gridInputPower: 0 });
  assert.equal(hub.read(d).zenPower, 320);
  report(hub, d, { electricLevel: 50, outputHomePower: 0, gridInputPower: 180 });
  assert.equal(hub.read(d).zenPower, -180);
});
