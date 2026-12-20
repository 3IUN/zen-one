#!/usr/bin/env node
// Schattenlauf-Hilfe: spiegelt die Surfer-Werte (config_api = KVS + CONFIG) in die
// Shadow-Config von zendure-one, damit der Vergleich auch dann stimmt, wenn im
// Surfer-Dashboard Werte geändert werden.
//
// Nur für den Schattenlauf! Die eigene Suite hat kein KVS; dort kommt alles aus
// der eigenen Config.
//
//   node tools/kvs-mirror.ts
//   (Quelle: $SURFER_API, Standard http://127.0.0.1/script/1/config_api)
//   (Ziel:   $ZONE_API,   Standard http://127.0.0.1:18090)

const SURFER_API = process.env.SURFER_API ?? "http://127.0.0.1/script/1/config_api";
const ZONE_API = process.env.ZONE_API ?? "http://127.0.0.1:18090";

interface SurferDevice {
  id?: number;
  ip?: string;
  minSoc?: number;
  maxSoc?: number;
  maxOutput?: number;
  maxInputPower?: number;
  inputLimit?: number;
  dischargeAllowed?: boolean;
  reverse?: boolean;
  gridOffMode?: number;
}

interface SurferConfig {
  setpoint?: number;
  hysteresis?: number;
  dischargeFixed?: number;
  dischargeStartupPower?: number;
  dischargeResetMargin?: number;
  devices?: SurferDevice[];
}

interface ZoneConfig {
  regulation: any;
  devices: any[];
}

async function getJson(url: string, timeoutMs = 8000): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

async function main(): Promise<void> {
  const sf = (await getJson(SURFER_API)) as SurferConfig;
  const cur = ((await getJson(`${ZONE_API}/api/config`)).config ?? {}) as ZoneConfig;
  const changes: string[] = [];

  const setNum = (label: string, target: any, key: string, value: number | undefined) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    if (target[key] !== value) {
      changes.push(`${label}: ${target[key]} → ${value}`);
      target[key] = value;
    }
  };

  const reg = cur.regulation;
  setNum("setpoint", reg, "setpoint", sf.setpoint);
  setNum("hysteresis", reg, "hysteresis", sf.hysteresis);
  setNum("dischargeFixed", reg, "dischargeFixed", sf.dischargeFixed);
  setNum("dischargeStartupPower", reg, "dischargeStartupPower", sf.dischargeStartupPower);
  setNum("dischargeResetMargin", reg, "dischargeResetMargin", sf.dischargeResetMargin);

  for (const sd of sf.devices ?? []) {
    const cd = cur.devices.find((d) => d.ip === sd.ip);
    if (!cd) continue;
    const name = cd.label ?? cd.id ?? sd.ip;
    setNum(`${name}.minSoc`, cd, "minSoc", sd.minSoc);
    setNum(`${name}.maxSoc`, cd, "maxSoc", sd.maxSoc);
    setNum(`${name}.maxOutput`, cd, "maxOutput", sd.maxOutput);
    setNum(`${name}.maxInputPower`, cd, "maxInputPower", sd.maxInputPower);
    setNum(`${name}.inputLimit`, cd, "inputLimit", sd.inputLimit);
    setNum(`${name}.gridOffMode`, cd, "gridOffMode", sd.gridOffMode);
    if (typeof sd.dischargeAllowed === "boolean" && cd.dischargeAllowed !== sd.dischargeAllowed) {
      changes.push(`${name}.dischargeAllowed: ${cd.dischargeAllowed} → ${sd.dischargeAllowed}`);
      cd.dischargeAllowed = sd.dischargeAllowed;
    }
    if (typeof sd.reverse === "boolean" && cd.reverse !== sd.reverse) {
      changes.push(`${name}.reverse: ${cd.reverse} → ${sd.reverse}`);
      cd.reverse = sd.reverse;
    }
  }

  if (!changes.length) return;

  const put = await fetch(`${ZONE_API}/api/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ config: cur }),
    signal: AbortSignal.timeout(8000),
  });
  if (!put.ok) throw new Error(`PUT /api/config → HTTP ${put.status}`);
  console.log(`${new Date().toISOString()} Spiegel-Update: ${changes.join(", ")}`);
}

main().catch((e) => {
  console.error(`kvs-mirror: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
