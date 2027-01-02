// Verbraucher an einem Shelly (Gen2 und neuer: Plus, Pro, Gen3) lokal lesen – nur lesend.
// Schalter: Switch.GetStatus, reine Messgeräte: PM1.GetStatus, Energiezähler (z. B. 3EM-63 Gen3): EM.GetStatus (Dreiphasen) bzw. EM1.GetStatus (je Phase).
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

/** Dreiphasen-Zähler (Komponente EM, z. B. Pro 3EM, 3EM-63 Gen3): Summe aller Phasen, mit Vorzeichen. */
export function parseEm(j: any): LoadReading {
  const p = num(j?.total_act_power) ?? 0;
  const vs = ["a_voltage", "b_voltage", "c_voltage"].map((k) => num(j?.[k])).filter((v): v is number => v !== null);
  return {
    on: p > 0,
    powerW: p,
    voltage: vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null,
    currentA: num(j?.total_current),
    totalWh: null,
    tempC: null,
  };
}

/** Einphasen-Messkanal der Komponente EM1 (Zähler im Einphasen-Profil), mit Vorzeichen. */
export function parseEm1(j: any): LoadReading {
  const p = num(j?.act_power) ?? 0;
  return { on: p > 0, powerW: p, voltage: num(j?.voltage), currentA: num(j?.current), totalWh: null, tempC: null };
}

/** Zählerstand (Wh) aus EMData/EM1Data, falls das Gerät ihn liefert. */
async function emEnergy(ip: string, em1: boolean, ch: number, timeoutMs: number): Promise<number | null> {
  try {
    if (em1) return num((await fetchJson(`http://${ip}/rpc/EM1Data.GetStatus?id=${ch}`, timeoutMs) as any)?.total_act_energy);
    return num((await fetchJson(`http://${ip}/rpc/EMData.GetStatus?id=0`, timeoutMs) as any)?.total_act);
  } catch {
    return null;
  }
}

async function readEmFamily(ip: string, ch: number, timeoutMs: number): Promise<LoadReading> {
  try {
    const r = parseEm(await fetchJson(`http://${ip}/rpc/EM.GetStatus?id=0`, timeoutMs));
    r.totalWh = await emEnergy(ip, false, 0, timeoutMs);
    return r;
  } catch {
    const r = parseEm1(await fetchJson(`http://${ip}/rpc/EM1.GetStatus?id=${ch}`, timeoutMs));
    r.totalWh = await emEnergy(ip, true, ch, timeoutMs);
    return r;
  }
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
      // Energiezaehler (Dreiphasen EM oder EM1 je Phase)
      try {
        return await readEmFamily(ip, ch, timeoutMs);
      } catch {
        throw e;
      }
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
  for (const m of ["PM1", "EM1", "EM"]) {
    try {
      const j: any = await fetchJson(`http://${ip}/rpc/${m}.GetStatus?id=${m === "EM" ? 0 : ch}`, timeoutMs);
      if (m === "EM1") {
        const p = num(j?.act_power) ?? 0;
        return { on: p !== 0, powerW: p, voltage: num(j?.voltage), currentA: num(j?.current), totalWh: null, tempC: null };
      }
      if (m === "EM") {
        const r = parseEm(j);
        return { ...r, on: r.powerW !== 0 };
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
