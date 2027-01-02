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

const PH = ["a", "b", "c"];

/** Dreiphasen-Zähler (Komponente EM, z. B. Pro 3EM, 3EM-63 Gen3). phase 0 = Summe aller Phasen, 1..3 = L1..L3. Mit Vorzeichen. */
export function parseEm(j: any, phase = 0): LoadReading {
  if (phase >= 1 && phase <= 3) {
    const x = PH[phase - 1];
    const p = num(j?.[`${x}_act_power`]) ?? 0;
    return { on: p > 0, powerW: p, voltage: num(j?.[`${x}_voltage`]), currentA: num(j?.[`${x}_current`]), totalWh: null, tempC: null };
  }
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

/** Zählerstand (Wh) aus EMData (gesamt oder je Phase) bzw. EM1Data, falls das Gerät ihn liefert. */
async function emEnergy(ip: string, em1: boolean, ch: number, phase: number, timeoutMs: number): Promise<number | null> {
  try {
    if (em1) return num(((await fetchJson(`http://${ip}/rpc/EM1Data.GetStatus?id=${ch}`, timeoutMs)) as any)?.total_act_energy);
    const j: any = await fetchJson(`http://${ip}/rpc/EMData.GetStatus?id=0`, timeoutMs);
    return phase >= 1 && phase <= 3 ? num(j?.[`${PH[phase - 1]}_total_act_energy`]) : num(j?.total_act);
  } catch {
    return null;
  }
}

/** Summe mehrerer Kanäle/Phasen: Leistung, Strom und Zähler addiert, Spannung gemittelt. */
export function sumReadings(list: LoadReading[]): LoadReading {
  if (list.length === 1) return list[0];
  const vs = list.map((r) => r.voltage).filter((v): v is number => v !== null);
  const cs = list.map((r) => r.currentA).filter((v): v is number => v !== null);
  const ts = list.map((r) => r.tempC).filter((v): v is number => v !== null);
  return {
    on: list.some((r) => r.on),
    powerW: list.reduce((a, r) => a + r.powerW, 0),
    voltage: vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null,
    currentA: cs.length ? cs.reduce((a, b) => a + b, 0) : null,
    totalWh: list.every((r) => r.totalWh !== null) ? list.reduce((a, r) => a + (r.totalWh as number), 0) : null,
    tempC: ts.length ? Math.max(...ts) : null,
  };
}

async function readEmFamily(ip: string, ch: number, timeoutMs: number): Promise<LoadReading> {
  try {
    const phase = ch >= 1 && ch <= 3 ? ch : 0;
    const r = parseEm(await fetchJson(`http://${ip}/rpc/EM.GetStatus?id=0`, timeoutMs), phase);
    r.totalWh = await emEnergy(ip, false, 0, phase, timeoutMs);
    return r;
  } catch {
    const r = parseEm1(await fetchJson(`http://${ip}/rpc/EM1.GetStatus?id=${ch}`, timeoutMs));
    r.totalWh = await emEnergy(ip, true, ch, 0, timeoutMs);
    return r;
  }
}

/** Kanal -1 = „alle“: Dreiphasen-Zähler liefern die Summe, sonst werden die Kanäle 0..3 addiert, bis einer fehlt. */
async function readAllChannels(ip: string, timeoutMs: number, src: boolean): Promise<LoadReading> {
  try {
    const r = parseEm(await fetchJson(`http://${ip}/rpc/EM.GetStatus?id=0`, timeoutMs), 0);
    r.totalWh = await emEnergy(ip, false, 0, 0, timeoutMs);
    return r;
  } catch { /* kein Dreiphasen-Zähler */ }
  const list: LoadReading[] = [];
  for (let ch = 0; ch <= 3; ch++) {
    try {
      list.push(await (src ? readShellySource(ip, ch, timeoutMs) : readShellyLoad(ip, ch, timeoutMs)));
    } catch (e) {
      if (ch === 0) throw e;
      break;
    }
  }
  return sumReadings(list);
}

/** Mehrere Kanäle (z. B. [0,1,2] oder [1,3] = Phasen L1 und L3) lesen und addieren; [-1] = alle. */
export async function readShellyChannels(ip: string, chans: number[], src: boolean, timeoutMs = 2500): Promise<LoadReading> {
  const list = chans.length ? chans : [0];
  if (list.includes(-1)) return readAllChannels(ip, timeoutMs, src);
  const rd = (ch: number) => (src ? readShellySource(ip, ch, timeoutMs) : readShellyLoad(ip, ch, timeoutMs));
  if (list.length === 1) return rd(list[0]);
  return sumReadings(await Promise.all(list.map(rd)));
}

export async function readShellyLoad(ip: string, channel = 0, timeoutMs = 2500): Promise<LoadReading> {
  if (!ip) throw new Error("IP fehlt");
  if (channel < 0) return readAllChannels(ip, timeoutMs, false);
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
  if (channel < 0) return readAllChannels(ip, timeoutMs, true);
  const ch = Math.max(0, Math.round(channel));
  for (const m of ["PM1", "EM1", "EM"]) {
    try {
      const j: any = await fetchJson(`http://${ip}/rpc/${m}.GetStatus?id=${m === "EM" ? 0 : ch}`, timeoutMs);
      if (m === "EM1") {
        const p = num(j?.act_power) ?? 0;
        return { on: p !== 0, powerW: p, voltage: num(j?.voltage), currentA: num(j?.current), totalWh: null, tempC: null };
      }
      if (m === "EM") {
        const phase = ch >= 1 && ch <= 3 ? ch : 0;
        const r = parseEm(j, phase);
        return { ...r, on: r.powerW !== 0, totalWh: await emEnergy(ip, false, 0, phase, timeoutMs) };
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
