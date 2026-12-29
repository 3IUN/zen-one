// Build-Info + Update-Prüfung gegen die GitHub-Releases (nur Releases, keine Commits).
// Lokaler Build: package.json-Version + Git-Commit (wenn ein Checkout vorliegt).
// Remote: neuestes Release (tag_name, published_at) von GitHub.

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dataDir } from "./config.ts";
import { dirname, join } from "node:path";
import { isMacApp, releaseAssetName } from "./standalone.ts";
import { VERSION } from "./version.ts";

export const REPO = "3IUN/zen-one";
// Projektwurzel (pi/linux) ohne import.meta (funktioniert auch gebuendelt/in SEA).
const ROOT = (() => {
  const fromArgv = process.argv[1] ? join(dirname(process.argv[1]), "..") : "";
  if (fromArgv && existsSync(join(fromArgv, "package.json"))) return fromArgv;
  return process.cwd();
})();

export interface BuildInfo {
  version: string;
  commit: string | null;
  date: string | null;
}

export interface UpdateInfo {
  ok: true;
  local: BuildInfo;
  remote: BuildInfo | null;
  updateAvailable: boolean;
  repo: string;
  checkedAt: number;
  releaseTag: string | null;
  releaseUrl: string | null;
  /** Release-Notizen (Markdown/Text aus GitHub) fuer den Update-Dialog */
  releaseNotes?: string | null;
  /** Release-Titel aus GitHub */
  releaseName?: string | null;
  /** Fehlermeldung, falls der GitHub-Abruf fehlgeschlagen ist */
  error?: string | null;
}

function git(args: string[], timeout = 3000): string | null {
  try {
    return execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", timeout }).trim() || null;
  } catch {
    return null;
  }
}

export function localBuild(): BuildInfo {
  let version = VERSION;
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: string };
    if (pkg.version) version = pkg.version;
  } catch {
    /* egal */
  }
  const commit = git(["rev-parse", "--short", "HEAD"]);
  const date = git(["log", "-1", "--format=%cI"]);
  return { version, commit, date };
}

export function semverNewer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** GitHub-Token aus Umgebung/Datei (nur nötig, wenn das Repo nicht öffentlich ist). */
function githubToken(): string {
  let token = process.env.GITHUB_TOKEN || process.env.ZENDURE_GITHUB_TOKEN || "";
  if (!token && process.env.GITHUB_TOKEN_FILE) {
    try {
      token = readFileSync(process.env.GITHUB_TOKEN_FILE, "utf8").trim();
    } catch {
      token = "";
    }
  }
  return token;
}

interface ReleaseInfo {
  tag: string;
  version: string;
  date: string | null;
  url: string | null;
  name: string | null;
  notes: string | null;
}

async function fetchLatestRelease(): Promise<{ rel: ReleaseInfo | null; error?: string }> {
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "zendure-one",
    };
    const token = githubToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { rel: null, error: `GitHub HTTP ${res.status}` };
    const j = (await res.json()) as { tag_name?: string; name?: string; body?: string; published_at?: string; html_url?: string };
    const tag = typeof j.tag_name === "string" ? j.tag_name.trim() : "";
    if (!tag) return { rel: null, error: "kein tag_name in GitHub-Antwort" };
    return {
      rel: {
        tag,
        version: tag.replace(/^v/i, ""),
        date: j.published_at ?? null,
        url: j.html_url ?? null,
        name: typeof j.name === "string" && j.name.trim() ? j.name.trim() : null,
        notes: typeof j.body === "string" && j.body.trim() ? j.body.trim() : null,
      },
    };
  } catch (e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return { rel: null, error: msg };
  }
}

export async function checkUpdate(): Promise<UpdateInfo> {
  const local = localBuild();
  const { rel, error } = await fetchLatestRelease();
  if (error) console.log(`Update-Check fehlgeschlagen: ${error}`);
  const remote: BuildInfo | null = rel ? { version: rel.version, commit: null, date: rel.date } : null;
  const updateAvailable = !!(rel && semverNewer(rel.version, local.version));
  return {
    ok: true,
    local,
    remote,
    updateAvailable,
    repo: `https://github.com/${REPO}`,
    checkedAt: Date.now(),
    releaseTag: rel ? rel.tag : null,
    releaseUrl: rel ? rel.url : null,
    releaseNotes: rel ? rel.notes : null,
    releaseName: rel ? rel.name : null,
    error: error ?? null,
  };
}

function gitAuthArgs(token: string): string[] {
  if (!token) return [];
  const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  return ["-c", `http.extraHeader=Authorization: Basic ${basic}`];
}

/**
 * Update auf das neueste GitHub-Release: Tags holen und den Release-Tag auschecken.
 * Es wird nur aktualisiert, wenn ein neueres Release als die lokale Version existiert.
 */
export async function runUpdate(): Promise<{ changed: boolean; message: string; tag?: string; restart?: boolean }> {
  if (process.env.ZENDURE_NO_UPDATE === "1") return { changed: false, message: "Update über die App: neue APK von GitHub installieren." };
  const info = await checkUpdate();
  if (!info.remote || !info.releaseTag) throw new Error("keine Release-Information von GitHub");
  if (!info.updateAvailable) return { changed: false, message: "aktuell" };

  // Portable Windows-exe bzw. Mac-Programm: neue Datei aus dem Release laden und sich selbst ersetzen.
  if ((process.platform === "win32" && process.execPath.toLowerCase().endsWith(".exe")) || isMacApp()) {
    return await runExeUpdate(info.releaseTag);
  }

  const tag = info.releaseTag;
  const token = githubToken();
  // Kein Git-Checkout (z. B. als ZIP geladen): Release als Archiv laden und die Programmdateien ersetzen.
  if (git(["rev-parse", "--git-dir"]) === null) return await runArchiveUpdate(tag, token);
  const auth = gitAuthArgs(token);
  const before = git(["rev-parse", "HEAD"]);
  try {
    execFileSync("git", ["-C", ROOT, ...auth, "fetch", "--tags", "--force"], {
      encoding: "utf8",
      timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    execFileSync("git", ["-C", ROOT, ...auth, "checkout", "--detach", tag], {
      encoding: "utf8",
      timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || String(e)).toString().trim().split("\n").slice(-2).join(" ");
    throw new Error(detail || "git fetch/checkout fehlgeschlagen");
  }
  const after = git(["rev-parse", "HEAD"]);
  const changed = !!before && before !== after;
  return { changed, message: changed ? `Release ${tag} ausgecheckt` : "aktuell", tag };
}


// ---- Update ohne git: Release-Archiv laden, Programmdateien ersetzen (data/ bleibt unberuehrt) ----
const KEEP = new Set(["data", "build", "node_modules", ".git", ".update-backup"]);

/**
 * Entpackt ein GitHub-Release-Tarball (enthaelt ein Wurzelverzeichnis mit pi/linux/…) und ersetzt die Programmdateien
 * in `root`. `data/` (Konfiguration, Verlauf) wird nie angefasst. Bei einem Fehler wird der alte Stand wiederhergestellt.
 */
export function applyReleaseArchive(archive: string, root: string, tag: string): void {
  const work = mkdtempSync(join(tmpdir(), "zo-upd-"));
  const backup = join(root, ".update-backup");
  const moved: string[] = [];
  try {
    execFileSync("tar", ["-xzf", archive, "-C", work], { stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
    const top = readdirSync(work).find((n) => existsSync(join(work, n, "pi", "linux", "package.json")));
    if (!top) throw new Error("Archiv enthält kein pi/linux");
    const src = join(work, top, "pi", "linux");
    const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8")) as { version?: string };
    if (!existsSync(join(src, "src", "main.ts"))) throw new Error("Archiv unvollständig (src/main.ts fehlt)");
    if (pkg.version && tag.replace(/^v/i, "") !== pkg.version) throw new Error(`Archiv-Version ${pkg.version} passt nicht zu ${tag}`);
    rmSync(backup, { recursive: true, force: true });
    mkdirSync(backup, { recursive: true });
    for (const name of readdirSync(src)) {
      if (KEEP.has(name)) continue;
      const target = join(root, name);
      if (existsSync(target)) { renameSync(target, join(backup, name)); moved.push(name); }
      cpSync(join(src, name), target, { recursive: true });
      if (!moved.includes(name)) moved.push(name);
    }
    rmSync(backup, { recursive: true, force: true });
  } catch (e) {
    // Rollback: neu kopierte Teile entfernen, gesicherte zurueck
    for (const name of moved) {
      try { rmSync(join(root, name), { recursive: true, force: true }); } catch { /* egal */ }
      try { if (existsSync(join(backup, name))) renameSync(join(backup, name), join(root, name)); } catch { /* egal */ }
    }
    throw e;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function runArchiveUpdate(tag: string, token: string | null): Promise<{ changed: boolean; message: string; tag?: string; restart?: boolean }> {
  const headers: Record<string, string> = { "User-Agent": "zen-one-update", Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com/repos/${REPO}/tarball/${encodeURIComponent(tag)}`, { headers, redirect: "follow", signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Download fehlgeschlagen (GitHub HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error("Download unvollständig");
  const dir = mkdtempSync(join(tmpdir(), "zo-dl-"));
  const file = join(dir, "release.tar.gz");
  try {
    writeFileSync(file, buf);
    applyReleaseArchive(file, ROOT, tag);
  } catch (e) {
    const err = e as { stderr?: Buffer | string; message?: string };
    throw new Error(`Update ohne git fehlgeschlagen: ${(err.stderr?.toString().trim().split("\n").slice(-1)[0]) || err.message || String(e)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Neustart nur, wenn ein Dienstmanager (systemd) den Prozess wieder startet
  const supervised = !!process.env.INVOCATION_ID || !!process.env.pm_id;
  return {
    changed: true,
    tag,
    restart: supervised,
    message: supervised ? `Release ${tag} geladen – Neustart` : `Release ${tag} geladen – bitte ZEN ONE jetzt neu starten (kein Dienstmanager erkannt)`,
  };
}

/** Datei `name` in dir (höchstens 3 Ebenen tief) suchen. */
function findFile(dir: string, name: string, depth = 3): string | null {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    try {
      const st = statSync(p);
      if (st.isFile() && e === name) return p;
      if (st.isDirectory() && depth > 0) { const r = findFile(p, name, depth - 1); if (r) return r; }
    } catch { /* egal */ }
  }
  return null;
}

/**
 * macOS-Paket einspielen: zen-one-macos-<arch>.zip enthält node, zen-one.cjs, das Startskript zen-one und die .command-Dateien.
 * Ersetzt zen-one.cjs und zen-one im Programmordner (neben dem laufenden zen-one.cjs), node nur bei geänderter Größe.
 * Unter launchd (ZEN_ONE_LAUNCHD=1) startet launchd den Prozess neu, sonst wird das Startskript neu gestartet.
 */
async function applyMacPackage(buf: Buffer, tag: string, ulog: (m: string) => void): Promise<{ changed: boolean; message: string; tag?: string; restart?: boolean }> {
  const appDir = process.argv[1] ? dirname(process.argv[1]) : dirname(process.execPath);
  const work = mkdtempSync(join(tmpdir(), "zo-mac-"));
  const replaced: Array<{ target: string; old: string }> = [];
  try {
    const zipFile = join(work, "paket.zip");
    writeFileSync(zipFile, buf);
    execFileSync("ditto", ["-x", "-k", zipFile, join(work, "x")], { timeout: 120000, stdio: "ignore" });
    const cjs = findFile(join(work, "x"), "zen-one.cjs");
    if (!cjs) throw new Error("zen-one.cjs fehlt im Paket");
    const src = dirname(cjs);
    for (const name of ["zen-one.cjs", "zen-one", "node"]) {
      const from = join(src, name);
      if (!existsSync(from)) continue;
      const target = join(appDir, name);
      if (name === "node" && existsSync(target) && statSync(target).size === statSync(from).size) { ulog("node unverändert"); continue; }
      const tmp = target + ".new";
      copyFileSync(from, tmp);
      chmodSync(tmp, name === "zen-one.cjs" ? 0o644 : 0o755);
      const old = target + ".old";
      try { rmSync(old, { force: true }); } catch { /* egal */ }
      if (existsSync(target)) renameSync(target, old);
      try {
        renameSync(tmp, target);
      } catch (e) {
        try { if (existsSync(old)) renameSync(old, target); } catch { /* Rollback fehlgeschlagen */ }
        throw e;
      }
      replaced.push({ target, old });
      ulog(`ersetzt: ${target}`);
    }
  } catch (e) {
    for (const r of replaced.reverse()) { try { renameSync(r.old, r.target); } catch { /* egal */ } }
    ulog(`Update fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  setTimeout(() => { for (const r of replaced) { try { rmSync(r.old, { force: true }); } catch { /* egal */ } } }, 15000).unref();
  if (process.env.ZEN_ONE_LAUNCHD === "1") {
    ulog("launchd startet das neue Programm");
    return { changed: true, message: `Release ${tag} geladen – Neustart`, tag, restart: true };
  }
  try {
    const launcher = join(appDir, "zen-one");
    const child = spawn(launcher, [], { detached: true, stdio: "ignore", cwd: appDir, env: { ...process.env, ZENDURE_NO_BROWSER: "1" } });
    child.on("error", (e) => ulog(`spawn error: ${e.message}`));
    child.unref();
    ulog(`neuer Prozess gestartet, pid ${child.pid ?? "?"}`);
  } catch (e) {
    ulog(`spawn threw: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  return { changed: true, message: `Release ${tag} geladen – Neustart`, tag };
}

/** Windows-exe: Release-Asset `zen-one-win-x64.exe`, Mac-Programm: `zen-one-macos-<arch>.zip` laden, laufende Datei tauschen, neu starten. */
async function runExeUpdate(tag: string): Promise<{ changed: boolean; message: string; tag?: string; restart?: boolean }> {
  const logFile = join(dataDir(), "update.log");
  const ulog = (m: string) => { try { appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch { /* egal */ } };
  ulog(`Update auf ${tag} gestartet (${process.execPath})`);
  const tok = githubToken();
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "zendure-one" };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`GitHub Release HTTP ${res.status}`);
  const j = (await res.json()) as { assets?: Array<{ name?: string; browser_download_url?: string }> };
  const mac = isMacApp();
  const assetName = releaseAssetName();
  const asset = (j.assets ?? []).find((a) => a.name === assetName);
  if (!asset || !asset.browser_download_url) throw new Error(`Release-Asset ${assetName} fehlt`);
  const dl = await fetch(asset.browser_download_url, {
    headers: { "User-Agent": "zendure-one", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    signal: AbortSignal.timeout(120000),
  });
  if (!dl.ok) throw new Error(`Download HTTP ${dl.status}`);
  const buf = Buffer.from(await dl.arrayBuffer());
  ulog(`Download ok: ${buf.length} B`);
  if (mac) return await applyMacPackage(buf, tag, ulog);
  const exe = process.execPath;
  const tmp = exe + ".new";
  const old = exe + ".old";
  writeFileSync(tmp, buf);
  try { rmSync(old, { force: true }); } catch { /* egal */ }
  try {
    renameSync(exe, old); // laufende exe darf unter Windows umbenannt werden
    ulog(`alte exe umbenannt -> ${old}`);
  } catch (e) {
    ulog(`rename alt fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  try {
    renameSync(tmp, exe);
    ulog(`neue exe eingesetzt -> ${exe}`);
  } catch (e) {
    try { renameSync(old, exe); } catch { /* Rollback fehlgeschlagen */ }
    ulog(`rename neu fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  // Neuen Prozess direkt starten (er wartet selbst auf einen freien Port – EADDRINUSE-Retry in main.ts)
  try {
    const child = spawn(exe, [], { detached: true, stdio: "ignore", cwd: dirname(exe) });
    child.on("error", (e) => ulog(`spawn error: ${e.message}`));
    ulog(`neuer Prozess gestartet, pid ${child.pid ?? "?"}`);
    child.unref();
  } catch (e) {
    ulog(`spawn threw: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  setTimeout(() => { try { rmSync(old, { force: true }); } catch { /* egal */ } }, 15000).unref();
  return { changed: true, message: `Release ${tag} geladen – Neustart`, tag };
}
