import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPairSync, privateEncrypt, constants } from "node:crypto";
import { signHeader, decryptIotPassword, ZendureAccountMeter } from "../src/io/zendure_account.ts";

function b64uToBig(s: string): bigint { return BigInt("0x" + Buffer.from(s, "base64url").toString("hex")); }

test("signHeader: RSA-PKCS#1-Block enthaelt '<Version>./<Pfad>/<Zeit>'", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
  const h = signHeader("auth/app/token", 1700000000, publicKey);
  assert.equal(Buffer.from(h, "base64").length, 128);
  const jwk = privateKey.export({ format: "jwk" }) as { n: string; d: string };
  const n = b64uToBig(jwk.n), d = b64uToBig(jwk.d);
  let m = BigInt("0x" + Buffer.from(h, "base64").toString("hex"));
  let r = 1n; let b = m % n; let e = d;
  while (e > 0n) { if (e & 1n) r = (r * b) % n; b = (b * b) % n; e >>= 1n; }
  const em = Buffer.from(r.toString(16).padStart(256, "0"), "hex");
  assert.equal(em[0], 0); assert.equal(em[1], 2);
  const sep = em.indexOf(0, 2);
  assert.equal(em.subarray(sep + 1).toString(), "7.2.0./auth/app/token/1700000000");
});

test("decryptIotPassword: Typ-1-Block (mit privatem Schluessel erzeugt) wird mit dem oeffentlichen gelesen", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
  const enc = privateEncrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from("broker-pass")).toString("base64");
  assert.equal(decryptIotPassword(enc, publicKey), "broker-pass");
});

function fakeCloud(opts: { sessionDies?: boolean } = {}) {
  const calls: string[] = [];
  let logins = 0; let detailHits = 0; let dieOnce = !!opts.sessionDies;
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const path = req.url!.replace(/^\/v2\//, "");
      calls.push(path);
      const send = (o: unknown) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
      assert.ok(String(req.headers.sign).length >= 170, "sign-Header fehlt");
      assert.equal(req.headers.appversion, "7.2.0");
      if (path === "auth/app/token") {
        logins++;
        const j = JSON.parse(body);
        if (j.password !== "geheim") return send({ code: 1000, msg: "Passwort falsch" });
        return send({ code: 200, success: true, data: { accessToken: "T" + logins, userId: "1", iotUrl: "mqtt://broker.test:1883", iotUserName: "u", iotPassword: "x" } });
      }
      if (req.headers["blade-auth"] !== "bearer T" + logins) return send({ code: 401 });
      if (path === "productModule/device/queryDeviceListByConsumerId") return send({ code: 200, data: [{ id: 1, productType: 22, standard: "O", productKey: "pkS", deviceKey: "dkS" }, { id: 7, productType: 25, standard: "D", productKey: "pkM", deviceKey: "dkM" }] });
      if (path === "hems/system/list") return send({ code: 200, data: { records: [] } });
      if (path === "device/ct/circuit/detail") {
        detailHits++;
        if (dieOnce) { dieOnce = false; return send({ code: 401 }); }
        assert.equal(JSON.parse(body).deviceId, 7);
        return send({ code: 200, data: { totalPower: 1234.5, circuits: [{ circuitNo: 1, gridPower: 600 }] } });
      }
      send({ code: 404, msg: "unbekannt" });
    });
  });
  return { srv, calls, stats: () => ({ logins, detailHits }) };
}

test("Konto-Zaehler: Login, D0 finden, Wert lesen, Cache innerhalb 5 s", async () => {
  const f = fakeCloud();
  await new Promise<void>((r) => f.srv.listen(0, "127.0.0.1", () => r()));
  const port = (f.srv.address() as { port: number }).port;
  const logs: string[] = [];
  const m = new ZendureAccountMeter("a@b.de", "geheim", { base: `http://127.0.0.1:${port}/v2/`, useMqtt: false, log: (x) => logs.push(x) });
  assert.equal(await m.read(), 1234.5);
  assert.equal(await m.read(), 1234.5);
  assert.equal(f.stats().detailHits, 1);
  assert.ok(!logs.join("\n").includes("geheim"));
  f.srv.close();
});

test("Konto-Zaehler: abgelaufene Sitzung (401) fuehrt zu einmaligem Neu-Login", async () => {
  const f = fakeCloud({ sessionDies: true });
  await new Promise<void>((r) => f.srv.listen(0, "127.0.0.1", () => r()));
  const port = (f.srv.address() as { port: number }).port;
  const m = new ZendureAccountMeter("a@b.de", "geheim", { base: `http://127.0.0.1:${port}/v2/`, useMqtt: false });
  assert.equal(await m.read(), 1234.5);
  assert.equal(f.stats().logins, 2);
  f.srv.close();
});

test("Konto-Zaehler: falsches Passwort -> klare Meldung, kein Login-Dauerfeuer", async () => {
  const f = fakeCloud();
  await new Promise<void>((r) => f.srv.listen(0, "127.0.0.1", () => r()));
  const port = (f.srv.address() as { port: number }).port;
  const m = new ZendureAccountMeter("a@b.de", "falsch", { base: `http://127.0.0.1:${port}/v2/`, useMqtt: false });
  await assert.rejects(() => m.read(), /Passwort falsch/);
  await assert.rejects(() => m.read(), /Passwort falsch/);
  assert.equal(f.stats().logins, 1, "zweiter Versuch darf nicht sofort wieder einloggen");
  f.srv.close();
});

test("Konto-Zaehler: wiederholt abgelehnte Sitzung -> kein Login-Pingpong (hoechstens ein Neu-Login je 5 min)", async () => {
  const f = fakeCloud({ sessionDies: true });
  await new Promise<void>((r) => f.srv.listen(0, "127.0.0.1", () => r()));
  const port = (f.srv.address() as { port: number }).port;
  const m = new ZendureAccountMeter("a@b.de", "geheim", { base: `http://127.0.0.1:${port}/v2/`, useMqtt: false });
  assert.equal(await m.read(), 1234.5);          // 401 -> Neu-Login (2. Login), dann ok
  assert.equal(f.stats().logins, 2);
  (m as unknown as { polled: null }).polled = null;
  (m as unknown as { session: null }).session = null;   // wie nach Verdraengung: naechster Zugriff loggt zuerst ein
  // Sitzung wird erneut abgelehnt (Token des Fake-Servers passt nicht): kein weiterer Login innerhalb von 5 min
  (m as unknown as { session: { token: string; base: string; iotUrl: string; iotUser: string; iotPasswordEnc: string } }).session =
    { token: "ALT", base: `http://127.0.0.1:${port}/v2/`, iotUrl: "", iotUser: "", iotPasswordEnc: "" };
  await assert.rejects(() => m.read(), /Sitzung abgelehnt/);
  assert.equal(f.stats().logins, 2);
  f.srv.close();
});
