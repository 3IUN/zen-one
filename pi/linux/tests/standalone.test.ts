// Eigenständige Programme: Erkennung (Windows-EXE / macOS-Programm), Datenordner, Release-Asset, Diagnose-Texte.
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { dataDir } from "../src/config.ts";
import { buildSource, editionLabel } from "../src/diagnostics.ts";
import { isMacApp, isStandalone, isWinExe, releaseAssetName } from "../src/standalone.ts";

function withProcess<T>(platform: string, execPath: string, arch: string, fn: () => T, macapp = false): T {
  const p = Object.getOwnPropertyDescriptor(process, "platform")!;
  const a = Object.getOwnPropertyDescriptor(process, "arch")!;
  const e = process.execPath;
  const dd = process.env.ZENDURE_DATA_DIR;
  delete process.env.ZENDURE_DATA_DIR;
  const ma = process.env.ZEN_ONE_MACAPP;
  if (macapp) process.env.ZEN_ONE_MACAPP = "1"; else delete process.env.ZEN_ONE_MACAPP;
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
  process.execPath = execPath;
  try { return fn(); } finally {
    Object.defineProperty(process, "platform", p);
    Object.defineProperty(process, "arch", a);
    process.execPath = e;
    if (dd !== undefined) process.env.ZENDURE_DATA_DIR = dd;
    if (ma === undefined) delete process.env.ZEN_ONE_MACAPP; else process.env.ZEN_ONE_MACAPP = ma;
  }
}

test("macOS: Start ueber das Startskript (ZEN_ONE_MACAPP=1) wird erkannt, normaler Node-Start nicht", () => {
  withProcess("darwin", "/Users/x/zen-one-macos-arm64/node", "arm64", () => { assert.equal(isMacApp(), true); assert.equal(isStandalone(), true); assert.equal(isWinExe(), false); }, true);
  for (const n of ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/Users/x/.nvm/versions/node/v24.1.0/bin/node"]) {
    withProcess("darwin", n, "arm64", () => assert.equal(isMacApp(), false, n));
  }
  // die Variable allein genuegt nicht auf anderen Systemen
  withProcess("linux", "/usr/bin/node", "arm64", () => assert.equal(isMacApp(), false), true);
});

test("Windows und Linux bleiben unveraendert", () => {
  withProcess("win32", "C:\\Apps\\zen-one-win-x64.exe", "x64", () => { assert.equal(isWinExe(), true); assert.equal(isMacApp(), false); });
  withProcess("win32", "C:\\Program Files\\nodejs\\node.exe", "x64", () => assert.equal(isWinExe(), false));
  withProcess("linux", "/home/pi/zen-one", "arm64", () => { assert.equal(isMacApp(), false); assert.equal(isStandalone(), false); });
});

test("Datenordner: Mac-Programm in Application Support, Node-Start wie bisher ./data", () => {
  withProcess("darwin", "/Users/x/zen-one-macos-arm64/node", "arm64", () => assert.equal(dataDir(), join(homedir(), "Library", "Application Support", "zen-one")), true);
  withProcess("darwin", "/opt/homebrew/bin/node", "arm64", () => assert.equal(dataDir(), join(process.cwd(), "data")));
  withProcess("linux", "/usr/bin/node", "arm64", () => assert.equal(dataDir(), join(process.cwd(), "data")));
  const prev = process.env.ZENDURE_DATA_DIR;
  process.env.ZENDURE_DATA_DIR = "/tmp/zo-x";
  try { withProcess("darwin", "/Users/x/zen-one-macos-arm64/node", "arm64", () => { process.env.ZENDURE_DATA_DIR = "/tmp/zo-x"; assert.equal(dataDir(), "/tmp/zo-x"); }, true); }
  finally { if (prev === undefined) delete process.env.ZENDURE_DATA_DIR; else process.env.ZENDURE_DATA_DIR = prev; }
});

test("Release-Asset je Plattform und Architektur", () => {
  withProcess("darwin", "/Users/x/zen-one-macos-arm64/node", "arm64", () => assert.equal(releaseAssetName(), "zen-one-macos-arm64.zip"), true);
  withProcess("darwin", "/Users/x/zen-one-macos-x64/node", "x64", () => assert.equal(releaseAssetName(), "zen-one-macos-x64.zip"), true);
  withProcess("win32", "C:\\a\\zen-one-win-x64.exe", "x64", () => assert.equal(releaseAssetName(), "zen-one-win-x64.exe"));
});

test("Diagnose: Edition und Stand des Mac-Programms", () => {
  withProcess("darwin", "/Users/x/zen-one-macos-arm64/node", "arm64", () => {
    assert.equal(editionLabel(), "macOS (Programm)");
    assert.equal(buildSource().source, "exe");
  }, true);
  withProcess("linux", "/usr/bin/node", "arm64", () => assert.equal(editionLabel(), "Raspberry Pi / Linux (Node)"));
});
