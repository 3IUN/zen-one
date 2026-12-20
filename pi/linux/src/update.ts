// Build-Info + Update-Prüfung gegen das GitHub-Repo.
// Lokaler Build: package.json-Version + Git-Commit (wenn ein Checkout vorliegt).
// Repo-Build: neuester Commit + package.json auf dem Hauptzweig.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.ts";

export const REPO = "3IUN/zendure-one";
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

function semverNewer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export async function checkUpdate(): Promise<UpdateInfo> {
  const local = localBuild();
  let remote: BuildInfo | null = null;
  try {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "zendure-one" };
    // Privates Repo: Token aus Umgebung oder Token-Datei (nur nötig, wenn das Repo nicht öffentlich ist)
    const token = githubToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const rawHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const [cRes, pRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${REPO}/commits/main`, { headers, signal: AbortSignal.timeout(6000) }),
      fetch(`https://raw.githubusercontent.com/${REPO}/main/pi/linux/package.json`, { headers: rawHeaders, signal: AbortSignal.timeout(6000) }),
    ]);
    if (cRes.ok) {
      const j = (await cRes.json()) as { sha?: string; commit?: { committer?: { date?: string } } };
      const sha = typeof j.sha === "string" ? j.sha.slice(0, 7) : null;
      const date = j.commit?.committer?.date ?? null;
      let version: string | null = null;
      if (pRes.ok) {
        try {
          const p = (await pRes.json()) as { version?: string };
          version = p.version ? String(p.version) : null;
        } catch {
          /* egal */
        }
      }
      remote = { version: version ?? "?", commit: sha, date };
    }
  } catch {
    remote = null;
  }

  let updateAvailable = false;
  if (remote) {
    if (remote.commit && local.commit && remote.commit !== local.commit) {
      if (remote.date && local.date) updateAvailable = new Date(remote.date).getTime() > new Date(local.date).getTime();
      else if (remote.version && remote.version !== "?") updateAvailable = semverNewer(remote.version, local.version);
    } else if (remote.version && remote.version !== "?" && semverNewer(remote.version, local.version)) {
      updateAvailable = true;
    }
  }

  return { ok: true, local, remote, updateAvailable, repo: `https://github.com/${REPO}`, checkedAt: Date.now() };
}

/** Update per git pull --ff-only (nur wenn der Ordner ein Git-Checkout mit Remote ist). */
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

export function runUpdate(): { changed: boolean; message: string } {
  try {
    const token = githubToken();
    const args = ["-C", ROOT];
    if (token) {
      const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
      args.push("-c", `http.extraHeader=Authorization: Basic ${basic}`);
    }
    args.push("pull", "--ff-only");
    const out = execFileSync("git", args, {
      encoding: "utf8",
      timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const changed = !/already up to date/i.test(out);
    return { changed, message: out || "aktuell" };
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || String(e)).toString().trim().split("\n").slice(-2).join(" ");
    throw new Error(detail || "git pull fehlgeschlagen");
  }
}
