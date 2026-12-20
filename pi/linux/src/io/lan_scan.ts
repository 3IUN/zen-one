// Netzwerkscan nach Zendure-/SolarFlow-Geräten im lokalen IPv4-Subnetz.
// Fragt http://<ip>/properties/report ab (wie /api/devices/scan der ESP-Edition).

import { networkInterfaces } from "node:os";

export interface ScanDevice {
  ip: string;
  sn: string;
  product: string;
  model: string;
  soc: number;
  maxOutput: number;
  maxInputPower: number;
}

function isPrivateIPv4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return false;
  if (p[0] === 10) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  return false;
}

function candidateIps(): string[] {
  const set = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (!isPrivateIPv4(a.address)) continue;
      const p = a.address.split(".");
      for (let h = 1; h <= 254; h++) {
        const cand = `${p[0]}.${p[1]}.${p[2]}.${h}`;
        if (cand !== a.address) set.add(cand);
      }
    }
  }
  return [...set];
}

export async function scanLanDevices(timeoutMs = 700, concurrency = 32): Promise<ScanDevice[]> {
  const list = candidateIps();
  const found: ScanDevice[] = [];
  let idx = 0;

  async function worker(): Promise<void> {
    while (idx < list.length) {
      const ip = list[idx++];
      try {
        const r = await fetch(`http://${ip}:80/properties/report`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) continue;
        const j = (await r.json()) as Record<string, unknown>;
        const p = (j.properties && typeof j.properties === "object" ? j.properties : j) as Record<string, unknown>;
        const lvl = Number(p.electricLevel);
        if (!Number.isFinite(lvl)) continue;
        const product = String(j.product ?? p.product ?? "");
        found.push({
          ip,
          sn: String(j.sn ?? p.sn ?? ""),
          product,
          model: product || "SolarFlow",
          soc: Math.round(lvl),
          maxOutput: 2400,
          maxInputPower: 2400,
        });
      } catch {
        /* kein Gerät / Timeout */
      }
    }
  }

  const n = Math.max(1, Math.min(concurrency, list.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  found.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  return found.slice(0, 12);
}
