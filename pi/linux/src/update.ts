// Build-Info + Update-Prüfung gegen die GitHub-Releases (nur Releases, keine Commits).
// Lokaler Build: package.json-Version + Git-Commit (wenn ein Checkout vorliegt).
// Remote: neuestes Release (tag_name, published_at) von GitHub.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.ts";

export const REPO = "3IUN/zen-one";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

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
}

async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "zendure-one",
    };
    const token = githubToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { tag_name?: string; published_at?: string; html_url?: string };
    const tag = typeof j.tag_name === "string" ? j.tag_name.trim() : "";
    if (!tag) return null;
    return {
      tag,
      version: tag.replace(/^v/i, ""),
      date: j.published_at ?? null,
      url: j.html_url ?? null,
    };
  } catch {
    return null;
  }
}

export async function checkUpdate(): Promise<UpdateInfo> {
  const local = localBuild();
  const rel = await fetchLatestRelease();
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
export async function runUpdate(): Promise<{ changed: boolean; message: string; tag?: string }> {
  const info = await checkUpdate();
  if (!info.remote || !info.releaseTag) throw new Error("keine Release-Information von GitHub");
  if (!info.updateAvailable) return { changed: false, message: "aktuell" };

  const tag = info.releaseTag;
  const token = githubToken();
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
