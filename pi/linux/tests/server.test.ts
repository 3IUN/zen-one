import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server.ts";
import { APP_NAME, VERSION } from "../src/version.ts";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..", "web");

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const server = createApp(webDir);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("GET /api/state liefert Status", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/state`);
    assert.equal(res.status, 200);
    const j = (await res.json()) as Record<string, unknown>;
    assert.equal(j.ok, true);
    assert.equal(j.name, APP_NAME);
    assert.equal(j.version, VERSION);
    assert.equal(j.dryRun, true);
    assert.equal(typeof j.uptime_s, "number");
  });
});

test("GET / liefert das Dashboard (HTML)", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const body = await res.text();
    assert.match(body, /ZEN ONE/);
    assert.match(body, /\/api\/state/);
  });
});

test("unbekannte API-Pfade -> 404 JSON", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/nope`);
    assert.equal(res.status, 404);
    const j = (await res.json()) as { ok: boolean; error: string };
    assert.equal(j.ok, false);
    assert.equal(j.error, "not found");
  });
});

test("kein Path-Traversal über web/ hinaus", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.equal(res.status, 404);
  });
});

test("POST auf statische Datei -> 405", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/`, { method: "POST" });
    assert.equal(res.status, 405);
  });
});

test("GET /api/devices/info: ohne Regler leere Liste, Antwort ok", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/devices/info`);
    assert.equal(res.status, 200);
    const j = (await res.json()) as { ok: boolean; lines: string[] };
    assert.equal(j.ok, true);
    assert.deepEqual(j.lines, []);
  });
});
