import type { GridConfig } from "../core/types.ts";
import { fetchJson, getPath } from "./http.ts";

/**
 * Liest die Netzleistung in W (Bezug positiv, Einspeisung negativ).
 *  - shelly3em: Shelly Pro 3EM per RPC  GET /rpc/EM.GetStatus?id=<emId>  → total_act_power
 *  - http_json: beliebiger Zähler; Wert per Feld-Pfad, optional invertiert
 */
export async function readGrid(cfg: GridConfig, timeoutMs = 3000): Promise<number> {
  if (cfg.type === "shelly3em") {
    if (!cfg.ip) throw new Error("grid.ip fehlt");
    const j = await fetchJson(`http://${cfg.ip}/rpc/EM.GetStatus?id=${cfg.emId ?? 0}`, timeoutMs);
    const v = Number(j?.total_act_power);
    if (!Number.isFinite(v)) throw new Error("total_act_power fehlt in EM.GetStatus");
    return v;
  }
  const j = await fetchJson(cfg.url, timeoutMs);
  const raw = getPath(j, cfg.field);
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new Error(`Feld "${cfg.field}" nicht gefunden`);
  return cfg.invert ? -v : v;
}
