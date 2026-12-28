// Netzwerkscan nach Zendure-/SolarFlow-Geräten im lokalen IPv4-Subnetz.
// Fragt http://<ip>/properties/report ab (wie /api/devices/scan der ESP-Edition).

import { networkInterfaces } from "node:os";

export interface ScanDevice {
  ip: string;
  sn: string;
  product: string;
  model: string;
  soc: number;
  minSoc: number;
  maxSoc: number;
  maxOutput: number;
  maxInputPower: number;
  capacityKwh: number;
}

// Akku-Kapazität grob pro Modellfamilie im Scan (ohne packData nicht exakt bestimmbar).
// SF800-Pro2: 1.92 kWh fest. SF2400Pro: abhängig von Anzahl/Packtyp der Packs -> hier 0
// (im Konfigurator per Serien-Familie/Kapazitäts-Check nachziehen).
function capacityFromSn(sn: string, product: string): number {
  const p = product || "";
  if (/800|pro2|sf800pro2/i.test(p)) return 1.92;
  return 0;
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
  // Android (nodejs-mobile) darf Netzwerkschnittstellen nicht immer lesen: eigene IPs dann per ZENDURE_LOCAL_IPS (kommagetrennt)
  let ifaces: ReturnType<typeof networkInterfaces> = {};
  try { ifaces = networkInterfaces(); } catch { /* keine Berechtigung */ }
  for (const ip of String(process.env.ZENDURE_LOCAL_IPS ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
    ifaces[`env-${ip}`] = [{ address: ip, family: "IPv4", internal: false } as never];
  }
  for (const list of Object.values(ifaces)) {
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
        const minSoc = Math.round(Number(p.minSoc ?? 0) / 10) || 10;
        const socSet = Number(p.socSet ?? 1000);
        const maxSoc = Math.round(socSet / 10) || 100;
        const invMax = Math.round(Number(p.inverseMaxPower ?? 0)) || 2400;
        const chgMax = Math.round(Number(p.chargeMaxLimit ?? p.chargeAvailPower ?? 0)) || 2400;
        found.push({
          ip,
          sn: String(j.sn ?? p.sn ?? ""),
          product,
          model: product || "SolarFlow",
          soc: Math.round(lvl),
          minSoc: Math.min(95, Math.max(5, minSoc)),
          maxSoc: Math.min(100, Math.max(10, maxSoc)),
          maxOutput: invMax,
          maxInputPower: chgMax,
          capacityKwh: capacityFromSn(String(j.sn ?? p.sn ?? ""), product),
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
