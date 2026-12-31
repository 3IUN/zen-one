// Lesende Abfragen an Zendure-Geräte über POST /rpc (nur für den Diagnosebericht, nur auf Knopfdruck).
// Methoden und Antwortformat nach der Zendure-Konsole von Surfer (zen_konsole, MIT); es werden nur "Get"-Befehle gesendet.
import { postJson } from "./http.ts";

export interface DeviceRpcInfo {
  ip: string;
  ok: boolean;
  error?: string;
  /** Laufzeit seit dem letzten Start (Sekunden) */
  uptimeS?: number;
  /** Firmware je Baugruppe, z. B. "MASTER 2.1.47" */
  modules?: string[];
  /** Firmware je Baugruppe, strukturiert */
  moduleList?: { name: string; version: string }[];
  /** Anzahl gemeldeter Fehler (nur wenn das Gerät sie angibt) */
  errorCount?: number;
  /** Fehlerzustand, kurz als Text */
  deviceError?: string;
}

const READ_ONLY = new Set(["Sys.GetStatus", "Device.GetVer", "Device.GetError"]);

/** u16 = major<<12 | minor<<8 | patch (laut Zenconfig); 65535 = nicht vorhanden. */
export function versionText(v: unknown): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v === 65535) return null;
  return `${v >> 12}.${(v >> 8) & 0xf}.${v & 0xff}`;
}

function unwrap(d: any): any {
  return d && typeof d === "object" && d.result && typeof d.result === "object" ? d.result : d;
}

export async function rpcGet(ip: string, method: string, timeoutMs = 3000): Promise<any> {
  if (!READ_ONLY.has(method)) throw new Error(`${method}: nicht erlaubt`);
  const d = await postJson(`http://${ip}/rpc`, { id: 1, method, params: {} }, timeoutMs);
  if (d && typeof d === "object" && d.error) throw new Error(typeof d.error === "string" ? d.error : JSON.stringify(d.error).slice(0, 80));
  return unwrap(d);
}

export function summarize(ip: string, status: any, ver: any, err: any): DeviceRpcInfo {
  const info: DeviceRpcInfo = { ip, ok: true };
  if (status && Number.isFinite(Number(status.uptimeS))) info.uptimeS = Math.round(Number(status.uptimeS));
  const mods: string[] = [];
  const list: { name: string; version: string }[] = [];
  for (const m of Array.isArray(ver?.modules) ? ver.modules : []) {
    const t = versionText(m?.version);
    if (t && m?.module) { mods.push(`${m.module} ${t}`); list.push({ name: String(m.module), version: t }); }
  }
  if (mods.length) { info.modules = mods; info.moduleList = list; }
  if (err && typeof err === "object") {
    const n = Number((err as any).errorCount);
    if (Number.isFinite(n)) info.errorCount = n;
    if (Number.isFinite(n)) info.deviceError = n === 0 ? "keiner" : `${n} Fehler: ${JSON.stringify((err as any).data ?? []).slice(0, 200)}`;
    else info.deviceError = JSON.stringify(err).slice(0, 200);
  }
  return info;
}

/** Fragt ein Gerät lesend ab. Fehler einzelner Befehle (unbekannte Methode, ältere Firmware) sind kein Abbruch. */
export async function readDeviceInfo(ip: string, rpc: typeof rpcGet = rpcGet): Promise<DeviceRpcInfo> {
  const one = async (m: string): Promise<{ v: any; e: string | null }> => {
    try { return { v: await rpc(ip, m), e: null }; } catch (e) { return { v: null, e: e instanceof Error ? e.message : String(e) }; }
  };
  const [s, v, e] = await Promise.all([one("Sys.GetStatus"), one("Device.GetVer"), one("Device.GetError")]);
  if (s.e && v.e && e.e) return { ip, ok: false, error: s.e };
  return summarize(ip, s.v, v.v, e.v);
}

function fmtUp(s: number): string {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return (d ? `${d} d ` : "") + `${h} h ${m} min`;
}

export function formatDeviceInfo(label: string, i: DeviceRpcInfo): string {
  if (!i.ok) return `- **${label}**: keine Antwort (${i.error ?? "?"})`;
  const parts: string[] = [];
  if (i.uptimeS !== undefined) parts.push(`läuft seit ${fmtUp(i.uptimeS)}`);
  if (i.modules?.length) parts.push(`Firmware ${i.modules.join(", ")}`);
  parts.push(`Fehlerzustand: ${i.deviceError ?? "nicht abfragbar"}`);
  return `- **${label}**: ${parts.join("; ")}`;
}
