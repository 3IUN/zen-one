// Statische Dateien: gzip nur wenn der Browser es anbietet, Inhalt identisch.
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function get(port: number, path: string, enc: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path, headers: enc ? { "Accept-Encoding": enc } : {}, agent: false }, (r) => {
      const ch: Buffer[] = [];
      r.on("data", (c) => ch.push(c));
      r.on("end", () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(ch) }));
    }).on("error", reject);
  });
}

test("Statische Dateien: gzip bei Accept-Encoding, sonst unveraendert; Inhalt gleich", async () => {
  const free = await new Promise<number>((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
  const dir = mkdtempSync(join(tmpdir(), "zo-gz-"));
  const p = spawn(process.execPath, ["src/main.ts"], { env: { ...process.env, ZENDURE_PORT: String(free), ZENDURE_DATA_DIR: dir }, stdio: "ignore" });
  try {
    for (let i = 0; i < 50; i++) { try { await get(free, "/api/health", ""); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
    const raw = readFileSync("web/flow.js");
    const plain = await get(free, "/flow.js", "");
    assert.equal(plain.status, 200);
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.deepEqual(plain.body, raw);
    const gz = await get(free, "/flow.js", "gzip, deflate, br");
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.ok(gz.body.length < raw.length / 2, "deutlich kleiner");
    assert.deepEqual(gunzipSync(gz.body), raw);
    const again = await get(free, "/flow.js", "gzip");
    assert.deepEqual(again.body, gz.body);
    const png = await get(free, "/favicon-32.png", "gzip");
    assert.equal(png.headers["content-encoding"], undefined, "Bilder nicht komprimieren");
  } finally { p.kill(); }
});
