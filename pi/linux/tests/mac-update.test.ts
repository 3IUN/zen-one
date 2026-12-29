// Mac-Programm: Update-Knopf. GitHub wird nachgebaut, "ditto" durch unzip ersetzt (Linux), das neue "Programm" ist ein Shell-Skript.
// Geprueft: richtiges Asset (je nach Architektur), Datei getauscht + ausfuehrbar, launchd: Neustart durch launchd, sonst Neustart-Prozess ohne Browser.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(arch: string) {
  const root = mkdtempSync(join(tmpdir(), "zo-mac-upd-"));
  const appDir = join(root, "app"); mkdirSync(appDir);
  const exe = join(appDir, "zen-one");
  writeFileSync(exe, "#!/bin/sh\necho alt\n"); chmodSync(exe, 0o755);
  // Paket wie das Release: Ordner zen-one-macos-<arch>/zen-one
  const pkg = join(root, "pkg", `zen-one-macos-${arch}`); mkdirSync(pkg, { recursive: true });
  const marker = join(root, "gestartet.txt");
  writeFileSync(join(pkg, "zen-one"), `#!/bin/sh\necho "neu browser=$ZENDURE_NO_BROWSER" > "${marker}"\n`);
  execFileSync("zip", ["-qr", join(root, "paket.zip"), `zen-one-macos-${arch}`], { cwd: join(root, "pkg") });
  // falsches ditto: ditto -x -k <zip> <ziel>
  const bin = join(root, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "ditto"), '#!/bin/sh\nmkdir -p "$4" && unzip -q -o "$3" -d "$4"\n'); chmodSync(join(bin, "ditto"), 0o755);
  return { root, exe, marker, bin, zip: readFileSync(join(root, "paket.zip")) };
}

async function runWith(arch: string, launchd: boolean) {
  const s = setup(arch);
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
  const saved = { platform: Object.getOwnPropertyDescriptor(process, "platform")!, arch: Object.getOwnPropertyDescriptor(process, "arch")!, exec: process.execPath, path: process.env.PATH, data: process.env.ZENDURE_DATA_DIR, ld: process.env.ZEN_ONE_LAUNCHD };
  process.env.ZENDURE_DATA_DIR = join(s.root, "data"); mkdirSync(process.env.ZENDURE_DATA_DIR, { recursive: true });
  process.env.PATH = `${s.bin}:${process.env.PATH}`;
  if (launchd) process.env.ZEN_ONE_LAUNCHD = "1"; else delete process.env.ZEN_ONE_LAUNCHD;
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
  process.execPath = s.exe;
  try {
    const { runUpdate } = await import("../src/update.ts");
    const r = await runUpdate();
    await sleep(800);
    return { r, s, asked };
  } finally {
    globalThis.fetch = origFetch;
    Object.defineProperty(process, "platform", saved.platform); Object.defineProperty(process, "arch", saved.arch);
    process.execPath = saved.exec; process.env.PATH = saved.path;
    if (saved.data === undefined) delete process.env.ZENDURE_DATA_DIR; else process.env.ZENDURE_DATA_DIR = saved.data;
    if (saved.ld === undefined) delete process.env.ZEN_ONE_LAUNCHD; else process.env.ZEN_ONE_LAUNCHD = saved.ld;
  }
}

test("Mac-Update ohne launchd: Datei getauscht, ausfuehrbar, neuer Prozess startet ohne Browser", async () => {
  const { r, s, asked } = await runWith("arm64", false);
  assert.equal(r.changed, true);
  assert.equal(r.restart, undefined, "Server beendet den alten Prozess (restart nicht false)");
  assert.ok(asked.includes("https://dl/mac"), "mac-Paket geladen: " + asked.join(","));
  assert.ok(!asked.includes("https://dl/win"));
  assert.match(readFileSync(s.exe, "utf8"), /neu browser=/, "Programm ersetzt");
  assert.ok((statSync(s.exe).mode & 0o111) !== 0, "ausfuehrbar");
  assert.ok(existsSync(s.exe + ".old"), "alte Datei als .old gesichert");
  assert.ok(existsSync(s.marker), "neuer Prozess wurde gestartet");
  assert.match(readFileSync(s.marker, "utf8"), /browser=1/, "ohne Browser-Start");
});

test("Mac-Update unter launchd: kein eigener Prozessstart, restart=true (launchd startet neu)", async () => {
  const { r, s } = await runWith("x64", true);
  assert.equal(r.changed, true);
  assert.equal(r.restart, true);
  assert.match(readFileSync(s.exe, "utf8"), /neu browser=/);
  assert.ok(!existsSync(s.marker), "kein selbst gestarteter Prozess");
});
