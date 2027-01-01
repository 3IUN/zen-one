// Verbraucher an einem Shelly (Gen2 und neuer: Plus, Pro, Gen3) lokal lesen – nur lesend.
// Schalter: Switch.GetStatus, reine Messgeräte: PM1.GetStatus.
import { fetchJson } from "./http.ts";

export interface LoadReading {
  /** Schalter an (bei reinen Messgeräten: Leistung > 0) */
  on: boolean;
  /** Wirkleistung in W */
  powerW: number;
  voltage: number | null;
  currentA: number | null;
  /** Zählerstand gesamt in Wh (wächst nur, wird vom Gerät geführt) */
  totalWh: number | null;
  tempC: number | null;
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n;
};

export function parseLoad(j: any): LoadReading {
  const p = num(j?.apower) ?? 0;
  return {
    on: typeof j?.output === "boolean" ? j.output : p > 0,
    powerW: p,
    voltage: num(j?.voltage),
    currentA: num(j?.current),
    totalWh: num(j?.aenergy?.total),
    tempC: num(j?.temperature?.tC),
  };
}

export async function readShellyLoad(ip: string, channel = 0, timeoutMs = 2500): Promise<LoadReading> {
  if (!ip) throw new Error("IP fehlt");
  const ch = Math.max(0, Math.round(channel));
  try {
    return parseLoad(await fetchJson(`http://${ip}/rpc/Switch.GetStatus?id=${ch}`, timeoutMs));
  } catch (e) {
    // kein Schalter (z. B. Shelly PM Mini): Messkanal
    try {
      return parseLoad(await fetchJson(`http://${ip}/rpc/PM1.GetStatus?id=${ch}`, timeoutMs));
    } catch {
      throw e;
    }
  }
}

/**
 * Erzeuger/Speicher (Solar, Akku): Leistung MIT Vorzeichen lesen (Messgeräte PM1/EM1 liefern es),
 * sonst wie ein Verbraucher (Schalter liefern nur den Betrag).
 */
export async function readShellySource(ip: string, channel = 0, timeoutMs = 2500): Promise<LoadReading> {
  if (!ip) throw new Error("IP fehlt");
  const ch = Math.max(0, Math.round(channel));
  for (const m of ["PM1", "EM1"]) {
    try {
      const j: any = await fetchJson(`http://${ip}/rpc/${m}.GetStatus?id=${ch}`, timeoutMs);
      if (m === "EM1") {
        const p = num(j?.act_power) ?? 0;
        return { on: p !== 0, powerW: p, voltage: num(j?.voltage), currentA: num(j?.current), totalWh: null, tempC: null };
      }
      return parseLoad(j);
    } catch { /* nächster Versuch */ }
  }
  return readShellyLoad(ip, ch, timeoutMs);
}

/** Gerätename für den Verbindungstest (Shelly.GetDeviceInfo). */
export async function shellyName(ip: string, timeoutMs = 2500): Promise<string> {
  const j = await fetchJson(`http://${ip}/rpc/Shelly.GetDeviceInfo`, timeoutMs);
  return String(j?.name || j?.id || j?.model || "Shelly");
}
