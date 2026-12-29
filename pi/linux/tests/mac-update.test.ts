// Mac-Programm: Update-Knopf. GitHub wird nachgebaut, "ditto" durch unzip ersetzt (Linux); das Paket enthaelt wie das Release
// node, zen-one.cjs und das Startskript zen-one (hier harmlose Shell-Skripte).
// Geprueft: richtiges Asset je Architektur, Dateien im Programmordner getauscht (node nur bei geaenderter Groesse), Rollback,
// launchd: Neustart durch launchd, sonst Neustart ueber das Startskript ohne Browser.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(arch: string, newNode: string) {
  const root = mkdtempSync(join(tmpdir(), "zo-mac-upd-"));
  const appDir = join(root, "app"); mkdirSync(appDir);
  writeFileSync(join(appDir, "node"), "#!/bin/sh\necho node-alt\n"); chmodSync(join(appDir, "node"), 0o755);
  writeFileSync(join(appDir, "zen-one.cjs"), "// alt\n");
  writeFileSync(join(appDir, "zen-one"), "#!/bin/sh\necho launcher-alt\n"); chmodSync(join(appDir, "zen-one"), 0o755);
  writeFileSync(join(appDir, "mein-eigenes.txt"), "bleibt");
  const marker = join(root, "gestartet.txt");
  const pkg = join(root, "pkg", `zen-one-macos-${arch}`); mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "node"), newNode); chmodSync(join(pkg, "node"), 0o755);
  writeFileSync(join(pkg, "zen-one.cjs"), "// neu\n");
  writeFileSync(join(pkg, "zen-one"), `#!/bin/sh\necho "neu browser=$ZENDURE_NO_BROWSER" > "${marker}"\n`); chmodSync(join(pkg, "zen-one"), 0o755);
  execFileSync("zip", ["-qr", join(root, "paket.zip"), `zen-one-macos-${arch}`], { cwd: join(root, "pkg") });
  const bin = join(root, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "ditto"), '#!/bin/sh\nmkdir -p "$4" && unzip -q -o "$3" -d "$4"\n'); chmodSync(join(bin, "ditto"), 0o755);
  return { root, appDir, marker, bin, zip: readFileSync(join(root, "paket.zip")) };
}

async function runWith(arch: string, launchd: boolean, newNode = "#!/bin/sh\necho node-neu-und-laenger\n") {
  const s = setup(arch, newNode);
  const asset = `zen-one-macos-${arch}.zip`;
  const origFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    asked.push(u);
    if (u.includes("/releases/latest")) {
      return new Response(JSON.stringify({ tag_name: "v99.0.0", name: "99", body: "x", published_at: "2027-01-01T00:00:00Z", html_url: "https://x/y",
        assets: [{ name: "zen-one-win-x64.exe", browser_download_url: "https://dl/win" }, { name: asset, browser_download_url: "https://dl/mac" }] }), { status: 200 });
    }
    if (u === "https://dl/mac") return new Response(s.zip, { status: 200 });
    return new Response("nein", { status: 404 });
  }) as typeof fetch;
  const saved = { platform: Object.getOwnPropertyDescriptor(process, "platform")!, arch: Object.getOwnPropertyDescriptor(process, "arch")!, exec: process.execPath, argv1: process.argv[1], path: process.env.PATH, data: process.env.ZENDURE_DATA_DIR, ld: process.env.ZEN_ONE_LAUNCHD, ma: process.env.ZEN_ONE_MACAPP };
  process.env.ZENDURE_DATA_DIR = join(s.root, "data"); mkdirSync(process.env.ZENDURE_DATA_DIR, { recursive: true });
  process.env.PATH = `${s.bin}:${process.env.PATH}`;
  process.env.ZEN_ONE_MACAPP = "1";
  if (launchd) process.env.ZEN_ONE_LAUNCHD = "1"; else delete process.env.ZEN_ONE_LAUNCHD;
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
  process.execPath = join(s.appDir, "node");
  process.argv[1] = join(s.appDir, "zen-one.cjs");
  try {
    const { runUpdate } = await import("../src/update.ts");
    const r = await runUpdate();
    await sleep(800);
    return { r, s, asked };
  } finally {
    globalThis.fetch = origFetch;
    Object.defineProperty(process, "platform", saved.platform); Object.defineProperty(process, "arch", saved.arch);
    process.execPath = saved.exec; process.argv[1] = saved.argv1; process.env.PATH = saved.path;
    if (saved.data === undefined) delete process.env.ZENDURE_DATA_DIR; else process.env.ZENDURE_DATA_DIR = saved.data;
    if (saved.ld === undefined) delete process.env.ZEN_ONE_LAUNCHD; else process.env.ZEN_ONE_LAUNCHD = saved.ld;
    if (saved.ma === undefined) delete process.env.ZEN_ONE_MACAPP; else process.env.ZEN_ONE_MACAPP = saved.ma;
  }
}

test("Mac-Update ohne launchd: Programmdateien getauscht, eigene Dateien bleiben, neuer Prozess ohne Browser", async () => {
  const { r, s, asked } = await runWith("arm64", false);
  assert.equal(r.changed, true);
  assert.equal(r.restart, undefined, "Server beendet den alten Prozess (restart nicht false)");
  assert.ok(asked.includes("https://dl/mac") && !asked.includes("https://dl/win"), "nur das Mac-Paket geladen: " + asked.join(","));
  assert.match(readFileSync(join(s.appDir, "zen-one.cjs"), "utf8"), /neu/);
  assert.match(readFileSync(join(s.appDir, "node"), "utf8"), /node-neu/, "node (andere Groesse) ersetzt");
  assert.ok((statSync(join(s.appDir, "zen-one")).mode & 0o111) !== 0 && (statSync(join(s.appDir, "node")).mode & 0o111) !== 0, "Startskript und node ausfuehrbar");
  assert.equal(readFileSync(join(s.appDir, "mein-eigenes.txt"), "utf8"), "bleibt");
  assert.ok(existsSync(join(s.appDir, "zen-one.cjs.old")), "alte Version als .old gesichert");
  assert.ok(existsSync(s.marker), "neuer Prozess wurde ueber das Startskript gestartet");
  assert.match(readFileSync(s.marker, "utf8"), /browser=1/, "ohne Browser-Start");
});

test("Mac-Update: node mit gleicher Groesse bleibt unangetastet", async () => {
  const same = "#!/bin/sh\necho node-alt\n";   // exakt gleich lang wie das alte
  const { s } = await runWith("arm64", false, same.replace("alt", "xyz"));
  assert.match(readFileSync(join(s.appDir, "node"), "utf8"), /node-alt/, "node nicht ersetzt");
  assert.match(readFileSync(join(s.appDir, "zen-one.cjs"), "utf8"), /neu/);
});

test("Mac-Update unter launchd: kein eigener Prozessstart, restart=true (launchd startet neu)", async () => {
  const { r, s } = await runWith("x64", true);
  assert.equal(r.changed, true);
  assert.equal(r.restart, true);
  assert.match(readFileSync(join(s.appDir, "zen-one.cjs"), "utf8"), /neu/);
  assert.ok(!existsSync(s.marker), "kein selbst gestarteter Prozess");
});
