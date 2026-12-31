import test from "node:test";
import assert from "node:assert/strict";
import { versionText, summarize, formatDeviceInfo, readDeviceInfo, rpcGet } from "../src/io/device_rpc.ts";
import { collectDeviceInfo, buildDiagnostics } from "../src/diagnostics.ts";

test("versionText: major<<12 | minor<<8 | patch, 65535 = nicht vorhanden", () => {
  assert.equal(versionText((2 << 12) | (1 << 8) | 47), "2.1.47");
  assert.equal(versionText(65535), null);
  assert.equal(versionText("x"), null);
});

test("rpcGet: nur lesende Befehle", async () => {
  await assert.rejects(() => rpcGet("1.2.3.4", "Sys.Reboot"), /nicht erlaubt/);
});

test("summarize/format: Laufzeit, Firmware, Fehlerzustand", () => {
  const i = summarize("1.2.3.4", { uptimeS: 90061 }, { modules: [{ module: "MASTER", version: (2 << 12) | (1 << 8) | 47 }, { module: "BMS", version: 65535 }] }, { errorCount: 0, data: [] });
  assert.equal(i.deviceError, "keiner");
  assert.equal(summarize("1", null, null, { errorCount: 2, data: [{ code: 7 }] }).deviceError, '2 Fehler: [{"code":7}]');
  assert.equal(i.uptimeS, 90061);
  assert.deepEqual(i.modules, ["MASTER 2.1.47"]);
  const t = formatDeviceInfo("SF2400", i);
  assert.match(t, /läuft seit 1 d 1 h 1 min/);
  assert.match(t, /Firmware MASTER 2\.1\.47/);
  assert.match(t, /Fehlerzustand: /);
  assert.match(formatDeviceInfo("X", { ip: "1", ok: false, error: "Zeitüberschreitung" }), /keine Antwort/);
});

test("readDeviceInfo: einzelne Befehle dürfen fehlen, alle ausgefallen = keine Antwort", async () => {
  const some = await readDeviceInfo("1.2.3.4", async (_ip, m) => { if (m === "Sys.GetStatus") return { uptimeS: 5 }; throw new Error("unknown method"); });
  assert.equal(some.ok, true);
  assert.equal(some.uptimeS, 5);
  const none = await readDeviceInfo("1.2.3.4", async () => { throw new Error("nicht erreichbar"); });
  assert.equal(none.ok, false);
});

test("collectDeviceInfo: nur Geräte mit IP und HTTP; im Bericht unter eigener Überschrift", async () => {
  const reg: any = {
    cfg: { devices: [{ id: "a", label: "SF A", ip: "10.0.0.1" }, { id: "b", label: "Hyper", transport: "mqtt", ip: "" }, { id: "c", label: "SF C", ip: "10.0.0.3" }], regulation: {}, safety: {}, schedule: {}, grid: {}, port: 8080 },
    getSnapshot: () => ({ devices: [], grid: {}, cycleId: 1, dryRun: true, intervalMs: 4000, setpoint: 0 }),
    getLogs: () => ({ lines: [] }),
  };
  const seen: string[] = [];
  const info = await collectDeviceInfo(reg, async (ip, m) => { seen.push(ip + " " + m); if (m === "Sys.GetStatus") return { uptimeS: 60 }; throw new Error("unknown method"); });
  assert.equal(info.length, 2);
  assert.ok(seen.every((s) => /Get(Status|Ver|Error)$/.test(s)));
  const md = buildDiagnostics(reg, { deviceInfo: info, withLog: false });
  assert.match(md, /#### Geraete-Abfrage/);
  assert.match(md, /SF A/);
  assert.doesNotMatch(md, /Hyper\*\*: läuft/);
});
