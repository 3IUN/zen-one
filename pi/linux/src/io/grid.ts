import type { GridConfig } from "../core/types.ts";
import { fetchJson, getPath } from "./http.ts";
import { accountMeter, accountMeterEnabled } from "./zendure_account.ts";
import { readShellyCloud } from "./shelly_cloud.ts";

/**
 * Liest die Netzleistung in W (Bezug positiv, Einspeisung negativ).
 *  - shelly3em: Shelly Pro 3EM per RPC  GET /rpc/EM.GetStatus?id=<emId>  → total_act_power
 *  - http_json: beliebiger Zähler; Wert per Feld-Pfad, optional invertiert
 *  - shelly_cloud: Shelly über die Shelly-Cloud-Control-API (nur Android-App, nur lesend, Cloud-Verzögerung)
 *  - zendure_account: Zendure Smart Meter D0 über die Zendure-Cloud (nur Android-App, inoffiziell)
 */
export async function readGrid(cfg: GridConfig, timeoutMs = 3000): Promise<number> {
  if (cfg.type === "shelly3em") {
    if (!cfg.ip) throw new Error("grid.ip fehlt");
    const j = await fetchJson(`http://${cfg.ip}/rpc/EM.GetStatus?id=${cfg.emId ?? 0}`, timeoutMs);
    const v = Number(j?.total_act_power);
    if (!Number.isFinite(v)) throw new Error("total_act_power fehlt in EM.GetStatus");
    return v;
  }
  if (cfg.type === "shelly_cloud") {
    if (!accountMeterEnabled()) throw new Error("Shelly-Cloud-Zähler gibt es nur in der Android-App");
    const w = await readShellyCloud(cfg, Math.max(timeoutMs, 8000));
    return cfg.invert ? -w : w;
  }
  if (cfg.type === "zendure_account") {
    if (!accountMeterEnabled()) throw new Error("Zendure-Konto-Zähler gibt es nur in der Android-App");
    if (!cfg.account || !cfg.password) throw new Error("Zendure-Konto: E-Mail oder Passwort fehlt");
    const w = await accountMeter(cfg.account, cfg.password).read(Math.max(timeoutMs, 8000));
    return cfg.invert ? -w : w;
  }
  const j = await fetchJson(cfg.url, timeoutMs);
  const raw = getPath(j, cfg.field);
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new Error(`Feld "${cfg.field}" nicht gefunden`);
  return cfg.invert ? -v : v;
}
