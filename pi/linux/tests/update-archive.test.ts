// Update ohne git: Release-Archiv entpacken und Programmdateien ersetzen (data/ bleibt, Rollback bei Fehler).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReleaseArchive } from "../src/update.ts";

function w(p: string, c: string) { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, c); }
function mkArchive(version: string, files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), "zo-t-arch-"));
  const top = join(base, "3IUN-zen-one-abc123");
  w(join(top, "pi/linux/package.json"), JSON.stringify({ version }));
  for (const [k, v] of Object.entries(files)) w(join(top, "pi/linux", k), v);
  w(join(top, "README.md"), "root");
  const out = join(base, "rel.tar.gz");
  execFileSync("tar", ["-czf", out, "-C", base, "3IUN-zen-one-abc123"]);
  return out;
}
function mkRoot(): string {
  const r = mkdtempSync(join(tmpdir(), "zo-t-root-"));
  w(join(r, "package.json"), JSON.stringify({ version: "0.7.0" }));
  w(join(r, "src/main.ts"), "ALT main");
  w(join(r, "src/alt-datei.ts"), "wird entfernt");
  w(join(r, "web/index.html"), "alt");
  w(join(r, "data/config.json"), '{"geheim":1}');
  w(join(r, "data/history.db"), "DB");
  return r;
}

test("Archiv-Update: Dateien ersetzt, veraltete entfernt, data/ unberührt", () => {
  const root = mkRoot();
  const arc = mkArchive("0.7.1", { "src/main.ts": "NEU main", "src/neu.ts": "neu", "web/index.html": "neu" });
  applyReleaseArchive(arc, root, "v0.7.1");
  assert.equal(readFileSync(join(root, "src/main.ts"), "utf8"), "NEU main");
  assert.equal(readFileSync(join(root, "src/neu.ts"), "utf8"), "neu");
  assert.equal(readFileSync(join(root, "web/index.html"), "utf8"), "neu");
  assert.equal(existsSync(join(root, "src/alt-datei.ts")), false);
  assert.equal(readFileSync(join(root, "data/config.json"), "utf8"), '{"geheim":1}');
  assert.equal(readFileSync(join(root, "data/history.db"), "utf8"), "DB");
  assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "0.7.1");
  assert.equal(existsSync(join(root, ".update-backup")), false);
});

test("Archiv-Update: falsche Version -> Fehler, alter Stand bleibt", () => {
  const root = mkRoot();
  const arc = mkArchive("0.9.9", { "src/main.ts": "FALSCH" });
  assert.throws(() => applyReleaseArchive(arc, root, "v0.7.1"), /passt nicht/);
  assert.equal(readFileSync(join(root, "src/main.ts"), "utf8"), "ALT main");
  assert.equal(readFileSync(join(root, "data/config.json"), "utf8"), '{"geheim":1}');
});

test("Archiv-Update: unvollständiges Archiv (ohne src/main.ts) -> Fehler, alter Stand bleibt", () => {
  const root = mkRoot();
  const arc = mkArchive("0.7.1", { "web/index.html": "neu" });
  assert.throws(() => applyReleaseArchive(arc, root, "v0.7.1"), /unvollständig/);
  assert.equal(readFileSync(join(root, "src/main.ts"), "utf8"), "ALT main");
  assert.equal(readFileSync(join(root, "web/index.html"), "utf8"), "alt");
});

test("Archiv-Update: kaputtes Archiv -> Fehler, nichts verändert", () => {
  const root = mkRoot();
  const bad = join(mkdtempSync(join(tmpdir(), "zo-t-bad-")), "x.tar.gz");
  writeFileSync(bad, "das ist kein tar");
  assert.throws(() => applyReleaseArchive(bad, root, "v0.7.1"));
  assert.equal(readFileSync(join(root, "src/main.ts"), "utf8"), "ALT main");
  rmSync(root, { recursive: true, force: true });
});
