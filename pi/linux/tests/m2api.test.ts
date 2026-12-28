import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeConfig } from "../src/config.ts";
import { prepare } from "../src/core/regulation.ts";
import type { DeviceReport } from "../src/io/device_http.ts";
import { Regulator, type RegulatorIo } from "../src/regulator.ts";
import { createApp } from "../src/server.ts";

process.env.ZENDURE_DATA_DIR = mkdtempSync(join(tmpdir(), "zo-m2-test-"));

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..", "web");

function report(): DeviceReport {
  return {
    serial: "SN1",
    soc: 50,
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
    packNum: 3,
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
  async writeDevice() {
    /* nichts */
  },
};

function makeCfg(over: Record<string, unknown> = {}) {
  return normalizeConfig({
    port: 0,
    dryRun: true,
    grid: { type: "shelly3em", ip: "10.0.0.1", emId: 0 },
    devices: [
      { id: "a", label: "Gerät A", ip: "10.0.0.2", minSoc: 10, maxSoc: 100, maxOutput: 2400, maxInputPower: 2400, dischargeAllowed: true, reverse: true, gridOffMode: 0 },
    ],
    ...over,
  });
}

async function withApp(cfg: ReturnType<typeof makeCfg>, fn: (base: string) => Promise<void>): Promise<Regulator> {
  const reg = new Regulator(prepare(cfg), io);
  const server = createApp(webDir, reg);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  return reg;
}

test("GET /api/config maskiert Passwörter", async () => {
  await withApp(makeCfg({ ui: { user: "admin", password: "secret", auth: true }, broker: { host: "h", port: 1883, user: "u", password: "bp" } }), async (base) => {
    const res = await fetch(`${base}/api/config`, {
      headers: { Authorization: "Basic " + Buffer.from("admin:secret").toString("base64") },
    });
    assert.equal(res.status, 200);
    const j = (await res.json()) as { ok: boolean; config: any };
    assert.equal(j.config.ui.password, "***");
    assert.equal(j.config.broker.password, "***");
  });
});

test("PUT /api/config übernimmt Änderungen in den Regulator", async () => {
  await withApp(makeCfg(), async (base) => {
    const before = (await (await fetch(`${base}/api/config`)).json()) as { config: any };
    const cfg = before.config;
    cfg.regulation.setpoint = 25;
    cfg.devices[0].minSoc = 42;

    const put = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: cfg }),
    });
    assert.equal(put.status, 200);

    const st = (await (await fetch(`${base}/api/state`)).json()) as any;
    assert.equal(st.setpoint, 25);
    assert.equal(st.devices[0].soc, null); // Zustand frisch nach Config-Update: SOC unbekannt (null), nächster Zyklus füllt
  });
});

test("POST /api/actions/dryrun schaltet um", async () => {
  await withApp(makeCfg(), async (base) => {
    const res = await fetch(`${base}/api/actions/dryrun`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: false }),
    });
    assert.equal(res.status, 200);
    const j = (await res.json()) as { ok: boolean; dryRun: boolean };
    assert.equal(j.dryRun, false);
    const st = (await (await fetch(`${base}/api/state`)).json()) as any;
    assert.equal(st.dryRun, false);
  });
});

test("Basic-Auth: ohne Header 401, mit Header 200; /api/health bleibt frei", async () => {
  await withApp(makeCfg({ ui: { user: "admin", password: "secret", auth: true } }), async (base) => {
    const noAuth = await fetch(`${base}/api/state`);
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get("www-authenticate") ?? "", /Basic/);

    const ok = await fetch(`${base}/api/state`, {
      headers: { Authorization: "Basic " + Buffer.from("admin:secret").toString("base64") },
    });
    assert.equal(ok.status, 200);

    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);

    // auch die Oberfläche (HTML/JS) ist geschützt
    const pageNo = await fetch(`${base}/`);
    assert.equal(pageNo.status, 401);
    const setupNo = await fetch(`${base}/setup.html`);
    assert.equal(setupNo.status, 401);
    const pageOk = await fetch(`${base}/`, {
      headers: { Authorization: "Basic " + Buffer.from("admin:secret").toString("base64") },
    });
    assert.equal(pageOk.status, 200);
  });
});

test("Config-PUT mit kaputtem Body -> 400, Config bleibt erhalten", async () => {
  await withApp(makeCfg(), async (base) => {
    const res = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: "nope" }),
    });
    assert.equal(res.status, 400);
    const cfg = (await (await fetch(`${base}/api/config`)).json()) as any;
    assert.equal(cfg.config.devices.length, 1);
  });
});

test("Konfigurator-Seite wird ausgeliefert", async () => {
  await withApp(makeCfg(), async (base) => {
    const res = await fetch(`${base}/setup.html`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /ZEN ONE — Konfigurator/);
    assert.match(body, /api\/config/);
  });
});

test("Solcast-Key wird in /api/config maskiert und bei \"***\" beim Speichern behalten", async () => {
  const reg = await withApp(makeCfg({ forecast: { source: "solcast", solcastKey: "GEHEIMERKEY123", solcastSite: "abc" } }), async (base) => {
    const got = (await (await fetch(`${base}/api/config`)).json()) as { config: any };
    assert.equal(got.config.forecast.solcastKey, "***");
    assert.equal(got.config.forecast.solcastSite, "abc");
    got.config.forecast.kwp = 5; // etwas anderes aendern, Key bleibt "***"
    const put = await fetch(`${base}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: got.config }) });
    assert.equal(put.status, 200);
  });
  assert.equal((reg.cfg as any).forecast.solcastKey, "GEHEIMERKEY123");
  const reg2 = await withApp(makeCfg({ forecast: { source: "solcast", solcastKey: "ALT" } }), async (base) => {
    const got = (await (await fetch(`${base}/api/config`)).json()) as { config: any };
    got.config.forecast.solcastKey = "NEU12345";
    await fetch(`${base}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: got.config }) });
  });
  assert.equal((reg2.cfg as any).forecast.solcastKey, "NEU12345");
});

test("GET /api/diagnostics liefert Bericht ohne Geheimnisse", async () => {
  await withApp(makeCfg({ ui: { user: "admin", password: "UiPasswort77", auth: false }, forecast: { source: "solcast", solcastKey: "GEHEIMERKEY123" } }), async (base) => {
    const res = await fetch(`${base}/api/diagnostics?mode=all&n=50`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
    const t = await res.text();
    assert.match(t, /### Diagnose ZEN ONE/);
    assert.ok(t.includes("Gerät A"));
    assert.ok(!t.includes("GEHEIMERKEY123") && !t.includes("UiPasswort77"));
    const dl = await fetch(`${base}/api/diagnostics?section=log&download=1`);
    assert.match(dl.headers.get("content-disposition") ?? "", /attachment; filename="zen-one-log-.*\.txt"/);
    const bi = (await (await fetch(`${base}/api/buildinfo`)).json()) as any;
    assert.equal(bi.ok, true);
    assert.equal(typeof bi.edition, "string");
  });
});
