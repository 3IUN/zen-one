import { createHash, randomInt } from "node:crypto";

// Cloud-Geräteliste wie in der Zendure-HA-Integration / im Add-on:
// apptoken = base64(api_url + "." + appKey)
const SF_HAKEY = "C*dafwArEOXK";

// Modell-Limits (maxOutput W, maxInputPower W) je productKey — aus Zendure-HA / Add-on.
const PROD_LIMITS: Record<string, [number, number]> = {
  bc8b7f: [2400, 2400], "5fg27j": [2400, 2400], "2qe7c9": [2400, 2400],
  "65174u": [1600, 1600], "64174u": [1600, 1600],
  a4ss5p: [800, 1000], b1nhmc: [800, 1000], n8sky9: [800, 1000],
  r3mn8u: [800, 1000], nvyeqm: [800, 1000], "8n77v3": [800, 800],
  gvvy0c: [3600, 3600], "1hjus4": [3600, 3600], k50hwq: [3600, 3600],
  g0wyvd: [3000, 3000], x778j3: [3600, 3600], xmj71c: [3600, 3600], "1v6tyt": [3600, 3600],
  gda3tb: [1200, 1200], b3dxda: [1200, 1200], ja72u0: [1200, 1200],
  "73bktv": [1200, 0], a8yh63: [1200, 0], ywf7hv: [1200, 0], "8bm93h": [800, 900],
};

// Gerätetyp je productKey (SolarFlow = Standard/„solarflow“)
const PROD_KIND: Record<string, string> = {
  gda3tb: "hyper", b3dxda: "hyper", ja72u0: "hyper",
  "73bktv": "hub", a8yh63: "hub",
  ywf7hv: "aio",
  "8bm93h": "ace",
};

export type CloudKind = "solarflow" | "hyper" | "hub" | "aio" | "ace";

export interface CloudDevice {
  sn: string;
  product: string;
  deviceId: string;
  prodkey: string;
  ip: string;
  /** Name aus der Zendure-App (deviceName) */
  name: string;
  model: string;
  online: boolean;
  kind: CloudKind;
  /** Steuerung: SolarFlow per zenSDK-HTTP; Hyper/Hub/AIO/ACE nur MQTT */
  transport: "http" | "mqtt";
  maxOutput: number;
  maxInputPower: number;
}

interface CloudResponse {
  code?: number;
  success?: boolean;
  msg?: string;
  data?: {
    deviceList?: Array<Record<string, unknown>>;
    mqtt?: Record<string, unknown>;
    userId?: unknown;
  };
}

function kindOf(prodkey: string, model: string): CloudKind {
  const k = prodkey.toLowerCase();
  if (PROD_KIND[k]) return PROD_KIND[k] as CloudKind;
  const m = model.toLowerCase();
  for (const name of ["hyper", "hub", "aio", "ace"] as const) {
    if (m.includes(name)) return name;
  }
  return "solarflow";
}

function limitsOf(prodkey: string): { maxOutput: number; maxInputPower: number } {
  const l = PROD_LIMITS[prodkey.toLowerCase()] ?? [1200, 1200];
  return { maxOutput: l[0], maxInputPower: l[1] };
}

export interface CloudMqttInfo {
  host: string;
  port: number;
  username: string;
  password: string;
  clientId: string;
  /** deviceKey -> online laut Zendure-Cloud (sagt aus, ob das Geraet mit der CLOUD verbunden ist, nicht ob es lokal laeuft) */
  online?: Record<string, boolean>;
}

async function cloudRequest(apptoken: string, timeoutMs: number): Promise<NonNullable<CloudResponse["data"]>> {
  const token = apptoken.trim();
  let raw: string;
  try {
    raw = Buffer.from(token, "base64").toString("utf8");
  } catch {
    throw new Error("apptoken ist kein gültiges Base64");
  }
  const idx = raw.lastIndexOf(".");
  if (idx <= 0) throw new Error("apptoken ungültig (erwartet base64(api_url.appKey))");
  const apiUrl = raw.slice(0, idx);
  const appKey = raw.slice(idx + 1);

  const ts = Math.floor(Date.now() / 1000);
  const nonce = String(randomInt(10000, 100000));
  const signParts: Record<string, string | number> = { appKey, timestamp: ts, nonce };
  const bodyStr = Object.keys(signParts)
    .sort()
    .map((k) => `${k}${signParts[k]}`)
    .join("");
  const sign = createHash("sha1").update(SF_HAKEY + bodyStr + SF_HAKEY).digest("hex").toUpperCase();

  const res = await fetch(apiUrl.replace(/\/+$/, "") + "/api/ha/deviceList", {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "Content-Type": "application/json",
      timestamp: String(ts),
      nonce,
      clientid: "zenHa",
      sign,
    },
    body: JSON.stringify({ appKey }),
  });
  if (!res.ok) throw new Error(`Cloud HTTP ${res.status}`);
  const data = (await res.json()) as CloudResponse;
  if (data.code !== 200 || !data.success) throw new Error(`Cloud: ${data.msg || data.code}`);
  if (!data.data) throw new Error("Cloud: keine Daten in der Antwort");
  return data.data;
}

export async function cloudDeviceList(apptoken: string, timeoutMs = 20000): Promise<CloudDevice[]> {
  const data = await cloudRequest(apptoken, timeoutMs);
  const list = data.deviceList ?? [];
  return list.map((dv) => {
    const prodkey = String(dv.productKey ?? "");
    const model = String(dv.productModel ?? dv.product ?? "");
    const kind = kindOf(prodkey, model);
    const lim = limitsOf(prodkey);
    return {
      sn: String(dv.snNumber ?? ""),
      product: String(dv.product ?? dv.productModel ?? ""),
      deviceId: String(dv.deviceKey ?? dv.deviceId ?? ""),
      prodkey,
      ip: String(dv.ip ?? ""),
      name: String(dv.deviceName ?? ""),
      model,
      online: dv.online === true,
      kind,
      transport: kind === "solarflow" ? "http" : "mqtt",
      maxOutput: lim.maxOutput,
      maxInputPower: lim.maxInputPower,
    };
  });
}

/** MQTT-Zugangsdaten des Zendure-Cloud-Brokers (kommen mit derselben API-Antwort wie die Geraeteliste). */
export async function cloudMqttInfo(apptoken: string, timeoutMs = 20000): Promise<CloudMqttInfo> {
  const data = await cloudRequest(apptoken, timeoutMs);
  const m = (data.mqtt ?? {}) as Record<string, unknown>;
  const url = String(m.url ?? "").trim();
  if (!url) throw new Error("Cloud: keine MQTT-Zugangsdaten in der Antwort");
  const i = url.lastIndexOf(":");
  const host = i > 0 ? url.slice(0, i) : url;
  const port = i > 0 ? Number(url.slice(i + 1)) || 1883 : 1883;
  const online: Record<string, boolean> = {};
  for (const dv of data.deviceList ?? []) {
    const k = String(dv.deviceKey ?? dv.deviceId ?? "");
    if (k) online[k] = dv.online === true;
  }
  return {
    host,
    port,
    username: String(m.username ?? ""),
    password: String(m.password ?? ""),
    clientId: String(m.clientId ?? ""),
    online,
  };
}
