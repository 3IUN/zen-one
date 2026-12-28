import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { MqttClient } from "../src/io/mqtt_client.ts";

/** Broker, der CONNECT mit CONNACK beantwortet und danach (je nach Modus) stumm bleibt oder Pings beantwortet. */
function broker(mode: "silent" | "alive") {
  const conns: net.Socket[] = [];
  let connects = 0;
  const srv = net.createServer((s) => {
    conns.push(s);
    s.on("error", () => {});
    s.on("data", (d) => {
      for (let i = 0; i < d.length; i++) {
        const t = d[i] >> 4;
        if (t === 1) { connects++; s.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); break; }
        if (t === 12 && mode === "alive") s.write(Buffer.from([0xd0, 0x00]));   // PINGRESP
      }
    });
  });
  return { srv, conns, connects: () => connects };
}
const listen = (srv: net.Server) => new Promise<number>((r) => srv.listen(0, "127.0.0.1", () => r((srv.address() as net.AddressInfo).port)));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("MQTT-Wächter: stummer Broker -> Verbindung wird erkannt als tot und neu aufgebaut", async () => {
  const b = broker("silent");
  const port = await listen(b.srv);
  const errs: string[] = [];
  const c = new MqttClient({ host: "127.0.0.1", port, keepalive: 1, pingIntervalMs: 100, rxTimeoutMs: 400, reconnectMinMs: 50, reconnectMaxMs: 100 });
  c.on("error", (e: Error) => errs.push(e.message));
  c.start();
  await wait(2500);
  c.stop();
  b.conns.forEach((s) => s.destroy()); b.srv.close();
  assert.ok(b.connects() >= 2, `es muss neu verbunden worden sein (Verbindungen: ${b.connects()})`);
  assert.ok(errs.some((m) => /keine Antwort/.test(m)), errs.join(" | "));
});

test("MQTT-Wächter: Broker antwortet auf Pings -> keine Trennung", async () => {
  const b = broker("alive");
  const port = await listen(b.srv);
  const errs: string[] = [];
  const c = new MqttClient({ host: "127.0.0.1", port, keepalive: 1, pingIntervalMs: 100, rxTimeoutMs: 400, reconnectMinMs: 50, reconnectMaxMs: 100 });
  c.on("error", (e: Error) => errs.push(e.message));
  c.start();
  await wait(1800);
  const stillConnected = c.isConnected;
  c.stop();
  b.conns.forEach((s) => s.destroy()); b.srv.close();
  assert.equal(b.connects(), 1, "darf nicht neu verbinden");
  assert.ok(stillConnected);
  assert.deepEqual(errs, []);
});
