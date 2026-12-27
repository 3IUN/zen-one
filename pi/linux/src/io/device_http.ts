import type { PackInfo } from "../core/types.ts";
import { fetchJson, postJson } from "./http.ts";

export interface DeviceReport {
  serial: string | null;
  soc: number | null;
  socLimit: number | null;
  socStatus: number | null;
  gridReverse: number | null;
  acMode: number | null;
  outputHomePower: number;
  gridInputPower: number;
  solarPower: number | null;
  outputPackPower: number | null;
  packInputPower: number | null;
  socSet: number | null;
  packNum: number | null;
  packs: PackInfo[];
  gridOffMode: number | null;
  gridOffPower: number | null;
  /** Kälteschutz (is_error 1) und Heizungsstatus */
  isError: number | null;
  heatState: number | null;
  /** WLAN-Signalstärke des Geräts (dBm, aus properties.rssi) */
  rssi: number | null;
  /** + Entladen (outputHomePower), − Laden (gridInputPower) */
  zenPower: number;
  /** aus packData abgeleitete Gesamtkapazität (kWh), null wenn nicht eindeutig */
  repCapacity: number | null;
}

function optNum(p: Record<string, unknown>, key: string): number | null {
  const v = p[key];
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Nominelle Pack-Kapazität aus Serien-Familie / packType (Community-Mapping,
 * an realen Geräten verifiziert: J=2.4, G=2.88 → z. B. 4-Packs = 11.04 kWh).
 * Quelle: ffunes/Omnibattery (zendure.py), abgeleitet von Zendure-HA. */
function packCapacityKwh(p: PackInfo): number | null {
  const sn = p.sn || "";
  if (sn.length < 4) return null;
  const fam = sn[0];
  if (fam === "A") return sn[3] === "3" ? 2.4 : 0.96;
  if (fam === "B") return p.packType === 70 ? 8.0 : 0.96;
  if (fam === "C") return 1.92;
  if (fam === "F" || fam === "G") return 2.88;
  if (fam === "J") return 2.4;
  return null;
}

/**
 * zenSDK-Report ({sn, properties} bzw. flacher Report) → DeviceReport.
 * Wird sowohl von HTTP (GET /properties/report) als auch von MQTT-Geräten genutzt.
 */
export function parseDeviceReport(j: any, fallbackSn?: string | null): DeviceReport {
  const p: Record<string, unknown> =
    j && typeof j === "object" && j.properties && typeof j.properties === "object" ? j.properties : (j ?? {});

  const soc = optNum(p, "electricLevel") ?? optNum(p, "soc");

  const acMode = optNum(p, "acMode");
  const outputHomePower = optNum(p, "outputHomePower") ?? 0;
  const gridInputPower = optNum(p, "gridInputPower") ?? 0;
  // Ohne acMode (Firmware pusht ihn nicht immer) die Richtung aus den gemessenen Leistungen ableiten statt 0 W anzunehmen
  const zenPower = acMode === 2 ? outputHomePower : acMode === 1 ? -gridInputPower : acMode === null ? (outputHomePower > 0 ? outputHomePower : gridInputPower > 0 ? -gridInputPower : 0) : 0;

  const snRaw = (j?.sn ?? p.sn ?? fallbackSn) as unknown;

  const packsRaw: unknown[] = Array.isArray(j?.packData) ? j.packData : [];
  const packs: PackInfo[] = packsRaw.map((raw) => {
    const pk = (raw ?? {}) as Record<string, unknown>;
    const mv = optNum(pk, "minVol");
    const xv = optNum(pk, "maxVol");
    const tp = optNum(pk, "maxTemp");
    return {
      sn: String(pk.sn ?? ""),
      soc: optNum(pk, "socLevel"),
      packType: optNum(pk, "packType"),
      minVolt: mv === null ? null : mv / 100,
      maxVolt: xv === null ? null : xv / 100,
      temp: tp === null || tp <= 0 ? null : Math.round(((tp - 2731) / 10) * 10) / 10,
      state: optNum(pk, "state"),
    };
  });

  const repCapacity = (() => {
    if (!packs.length) return null;
    const pn = optNum(p, "packNum");
    if (pn !== null && pn !== packs.length) return null;
    let sum = 0;
    for (const pk of packs) {
      const c = packCapacityKwh(pk);
      if (c === null) return null;
      sum += c;
    }
    return Math.round(sum * 100) / 100;
  })();

  return {
    serial: typeof snRaw === "string" && snRaw ? snRaw : typeof snRaw === "number" ? String(snRaw) : null,
    soc,
    socLimit: optNum(p, "socLimit"),
    socStatus: optNum(p, "socStatus"),
    gridReverse: optNum(p, "gridReverse"),
    acMode,
    outputHomePower,
    gridInputPower,
    solarPower: optNum(p, "solarInputPower"),
    outputPackPower: optNum(p, "outputPackPower"),
    packInputPower: optNum(p, "packInputPower"),
    socSet: optNum(p, "socSet"),
    packNum: optNum(p, "packNum"),
    packs,
    gridOffMode: optNum(p, "gridOffMode"),
    gridOffPower: optNum(p, "gridOffPower"),
    isError: optNum(p, "is_error"),
    heatState: optNum(p, "heatState"),
    rssi: optNum(p, "rssi"),
    zenPower,
    repCapacity,
  };
}

/** GET http://<ip>/properties/report → kompaktes Geräte-Report-Objekt. */
export async function readDeviceReport(ip: string, timeoutMs = 4000): Promise<DeviceReport> {
  if (!ip) throw new Error("Geräte-IP fehlt");
  const j = await fetchJson(`http://${ip}/properties/report`, timeoutMs);
  return parseDeviceReport(j);
}

/** POST http://<ip>/properties/write  { sn, properties } */
export async function writeDeviceProperties(
  ip: string,
  sn: string,
  properties: Record<string, number>,
  timeoutMs = 4000,
): Promise<void> {
  if (!ip) throw new Error("Geräte-IP fehlt");
  if (!sn) throw new Error("Seriennummer fehlt");
  await postJson(`http://${ip}/properties/write`, { sn, properties }, timeoutMs);
}
