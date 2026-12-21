import type { PackInfo } from "../core/types.ts";
import { fetchJson, postJson } from "./http.ts";

export interface DeviceReport {
  serial: string | null;
  soc: number;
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
}

function optNum(p: Record<string, unknown>, key: string): number | null {
  const v = p[key];
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * zenSDK-Report ({sn, properties} bzw. flacher Report) → DeviceReport.
 * Wird sowohl von HTTP (GET /properties/report) als auch von MQTT-Geräten genutzt.
 */
export function parseDeviceReport(j: any, fallbackSn?: string | null): DeviceReport {
  const p: Record<string, unknown> =
    j && typeof j === "object" && j.properties && typeof j.properties === "object" ? j.properties : (j ?? {});

  const soc = optNum(p, "electricLevel");
  if (soc === null) throw new Error("electricLevel fehlt in report");

  const acMode = optNum(p, "acMode");
  const outputHomePower = optNum(p, "outputHomePower") ?? 0;
  const gridInputPower = optNum(p, "gridInputPower") ?? 0;
  const zenPower = acMode === 2 ? outputHomePower : acMode === 1 ? -gridInputPower : 0;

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
      minVolt: mv === null ? null : mv / 100,
      maxVolt: xv === null ? null : xv / 100,
      temp: tp === null || tp <= 0 ? null : Math.round(((tp - 2731) / 10) * 10) / 10,
      state: optNum(pk, "state"),
    };
  });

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
