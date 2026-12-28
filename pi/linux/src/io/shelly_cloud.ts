// Shelly-Zaehler (3EM u. a.) ueber die offizielle Shelly-Cloud-Control-API (nur lesend).
// Doku: https://shelly-api-docs.shelly.cloud/cloud-control-api/  (POST https://<server_uri>/device/status, Formular id + auth_key)
// Die Cloud erlaubt etwa 1 Abruf pro Sekunde und liefert den Wert mit einigen Sekunden Verzoegerung: lokal regelt es genauer.

const MIN_GAP_MS = 2000;   // hoechstens alle 2 s abfragen (Cloud-Limit 1/s), dazwischen gilt der letzte Wert
const MAX_AGE_MS = 30000;  // aelter als das wird ein Wert nicht mehr benutzt

interface Entry { w: number; at: number; busy: Promise<number> | null }
const CACHE = new Map<string, Entry>();

export function normalizeServer(s: string): string {
  let t = String(s ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return t;
}

/** Leistung in W (Bezug +) aus der Antwort von /device/status. Gen2 (em:N / em1:N) und Gen1 (emeters). */
export function extractPower(status: any, emId: number): number | null {
  if (!status || typeof status !== "object") return null;
  const em = status[`em:${emId}`];
  if (em && Number.isFinite(Number(em.total_act_power))) return Number(em.total_act_power);
  const em1 = status[`em1:${emId}`];
  if (em1 && Number.isFinite(Number(em1.act_power))) return Number(em1.act_power);
  if (Array.isArray(status.emeters) && status.emeters.length) {
    if (Number.isFinite(Number(status.total_power))) return Number(status.total_power);
    let sum = 0, n = 0;
    for (const e of status.emeters) { const v = Number(e?.power); if (Number.isFinite(v)) { sum += v; n++; } }
    if (n) return sum;
  }
  // Pro 3EM kann auch unter einem anderen Index melden: erster em:-Eintrag
  for (const k of Object.keys(status)) {
    if (/^em:\d+$/.test(k) && Number.isFinite(Number(status[k]?.total_act_power))) return Number(status[k].total_act_power);
  }
  return null;
}

async function fetchOnce(server: string, authKey: string, deviceId: string, emId: number, timeoutMs: number, fetchFn: typeof fetch): Promise<number> {
  let res: Response;
  try {
    res = await fetchFn(`https://${server}/device/status`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id: deviceId, auth_key: authKey }).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("Shelly-Cloud nicht erreichbar (Zeitüberschreitung/Netzwerk)");
  }
  if (res.status === 401) throw new Error("Shelly-Cloud: Schlüssel abgelehnt (Autorisierungsschlüssel prüfen)");
  if (res.status === 429) throw new Error("Shelly-Cloud: zu viele Abfragen (Limit 1 pro Sekunde)");
  if (!res.ok) throw new Error(`Shelly-Cloud HTTP ${res.status}`);
  let j: any;
  try { j = await res.json(); } catch { throw new Error("Shelly-Cloud: Antwort ist kein JSON"); }
  if (!j?.isok) {
    const m = Array.isArray(j?.errors) ? j.errors.join(", ") : (j?.errors ? String(j.errors) : "unbekannter Fehler");
    throw new Error(`Shelly-Cloud: ${m}`);
  }
  if (j.data?.online === false) throw new Error("Shelly-Cloud: Gerät ist offline");
  const w = extractPower(j.data?.device_status, emId);
  if (w === null) throw new Error("Shelly-Cloud: kein Leistungswert in der Antwort (Gerät/EM-ID prüfen)");
  return w;
}

export async function readShellyCloud(
  cfg: { server: string; authKey: string; deviceId: string; emId: number },
  timeoutMs = 8000,
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  const server = normalizeServer(cfg.server);
  if (!server || !cfg.authKey || !cfg.deviceId) throw new Error("Shelly-Cloud: Server, Schlüssel oder Geräte-ID fehlt");
  const key = `${server}|${cfg.deviceId}|${cfg.emId}`;
  let e = CACHE.get(key);
  if (!e) { e = { w: 0, at: 0, busy: null }; CACHE.set(key, e); }
  const now = Date.now();
  if (e.at && now - e.at < MIN_GAP_MS) return e.w;
  if (!e.busy) {
    const entry = e;
    e.busy = fetchOnce(server, cfg.authKey, cfg.deviceId, cfg.emId, timeoutMs, fetchFn)
      .then((w) => { entry.w = w; entry.at = Date.now(); return w; })
      .finally(() => { entry.busy = null; });
  }
  try {
    return await e.busy;
  } catch (err) {
    if (e.at && Date.now() - e.at <= MAX_AGE_MS) return e.w;   // kurzer Aussetzer: letzten Wert halten
    throw err;
  }
}
