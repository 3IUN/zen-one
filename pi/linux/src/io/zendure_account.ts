// Zendure Smart Meter D0 ueber die Zendure-Cloud (Konto-Login, nur lesend, INOFFIZIELL).
//
// Die Zendure-App-Schnittstelle ist nicht dokumentiert und kann sich jederzeit aendern. Das Protokoll
// (Login, Geraeteliste, Zaehlerwert, MQTT-Topic des Zaehlers) ist dem Projekt
//   https://github.com/Ebenhoeh80/zendure_cloud  (Apache License 2.0, Copyright Ebenhoeh80)
// nachempfunden, das es fuer Home Assistant beschreibt. Der oeffentliche RSA-Schluessel der Zendure-Android-App
// ist dort ebenfalls oeffentlich dokumentiert; er ist kein Zugangsdatum des Kontos.
// Es werden nur lesende Endpunkte genutzt; nichts wird veroeffentlicht oder geschrieben.

import { createPublicKey, publicDecrypt, publicEncrypt, constants } from "node:crypto";
import { MqttClient } from "./mqtt_client.ts";

export const APP_PUBLIC_KEY_B64 =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCwoqArnVK5cuSHL3t9uf3d1CGlmcaFE/NT" +
  "+t84RuMfLZzfuZbmElP3XmyywvTkNUlBdr6Za2tjVKQqKo5AVV1cxVpa+GLrLpSuH4U/zeLz" +
  "eKLpNy9k+B9FoLXBDT4LaJoIcj9VLhlZWMTLxVwXU5NhI/lxWj7cK337dux7NbKltwIDAQAB";
const APP_VERSION = "7.2.0";
const DEFAULT_BASE = "https://app.zendure.tech/v2/";
const PATH_LOGIN = "auth/app/token";
const PATH_DEVICE_LIST = "productModule/device/queryDeviceListByConsumerId";
const PATH_HEMS_LIST = "hems/system/list";
const PATH_HEMS_DETAIL = "hems/system/detail";
const PATH_METER_DETAIL = "device/ct/circuit/detail";

const LIVE_MAX_AGE_MS = 8000;      // MQTT-Wert gilt so lange als aktuell
const POLL_MIN_MS = 5000;          // HTTP-Abfrage des Zaehlers hoechstens alle 5 s
const POLL_MAX_AGE_MS = 20000;     // aelter als das wird der Wert nicht mehr benutzt
const LOGIN_RETRY_MS = 60000;      // nach fehlgeschlagenem Login mindestens so lange warten (Konto/App schonen)
const RELOGIN_MIN_MS = 300000;     // Neu-Login nach abgelehnter Sitzung hoechstens alle 5 min (sonst streiten sich App und zen-one um die eine Sitzung des Kontos)

export class ZendureAuthError extends Error {}

/** Dieser Zaehlertyp ist nur in der Android-App freigeschaltet (Umgebungsvariable ZENDURE_ANDROID=1, setzt die App). */
export function accountMeterEnabled(): boolean {
  return process.env.ZENDURE_ANDROID === "1";
}

function appKey() {
  return createPublicKey({ key: Buffer.from(APP_PUBLIC_KEY_B64, "base64"), format: "der", type: "spki" });
}

/** Wert des "sign"-Headers: RSA (PKCS#1 v1.5, oeffentlicher App-Schluessel) ueber "<Version>./<Pfad>/<Zeitstempel>", Base64. */
export function signHeader(path: string, ts: number, key = appKey()): string {
  const plain = Buffer.from(`${APP_VERSION}./${path}/${ts}`);
  return publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, plain).toString("base64");
}

/** MQTT-Passwort aus dem Login: mit dem oeffentlichen Schluessel "entschluesseln" (PKCS#1-Typ-1-Block). */
export function decryptIotPassword(enc: string, key = appKey()): string {
  return publicDecrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(enc, "base64")).toString("utf8");
}

interface Session {
  token: string;
  base: string;
  iotUrl: string;
  iotUser: string;
  iotPasswordEnc: string;
}

export interface MeterRef {
  id: number;
  productKey: string;
  deviceKey: string;
}

function regionBase(data: Record<string, unknown>): string {
  const u = String(data.serverNodeUrl ?? "");
  const url = u.startsWith("https://") ? u : DEFAULT_BASE;
  return url.endsWith("/") ? url : url + "/";
}

export class ZendureAccountMeter {
  private session: Session | null = null;
  private meter: MeterRef | null = null;
  private mqtt: MqttClient | null = null;
  private mqttKey = "";
  private live: { w: number; at: number } | null = null;
  private polled: { w: number; at: number } | null = null;
  private pollBusy: Promise<number> | null = null;
  private loginRetryAt = 0;
  private reloginAt = 0;
  private lastError = "";

  private readonly account: string;
  private readonly password: string;
  private readonly opts: { base?: string; log?: (m: string) => void; fetchFn?: typeof fetch; useMqtt?: boolean };

  constructor(account: string, password: string, opts: { base?: string; log?: (m: string) => void; fetchFn?: typeof fetch; useMqtt?: boolean } = {}) {
    this.account = account;
    this.password = password;
    this.opts = opts;
  }

  private log(m: string): void { this.opts.log?.(`Zendure-Konto: ${m}`); }

  private async post(path: string, body: unknown, token: string | null, base: string, timeoutMs: number): Promise<any> {
    const ts = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      "Accept-Language": "de",
      appVersion: APP_VERSION,
      timestamps: String(ts),
      sign: signHeader(path, ts),
      style: "light",
    };
    if (body !== null && body !== undefined) headers["Content-Type"] = "application/json; charset=UTF-8";
    if (token) headers["Blade-Auth"] = `bearer ${token}`;
    const f = this.opts.fetchFn ?? fetch;
    let res: Response;
    try {
      res = await f(base + path, { method: "POST", headers, body: body === null || body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new Error("Zendure-Cloud nicht erreichbar (Zeitueberschreitung/Netzwerk)");
    }
    if (res.status === 401) throw new ZendureAuthError("Sitzung abgelehnt");
    if (res.status >= 400) throw new Error(`Zendure-Cloud HTTP ${res.status}`);
    let j: any;
    try { j = await res.json(); } catch { throw new Error("Zendure-Cloud: Antwort ist kein JSON"); }
    if (!j || typeof j !== "object") throw new Error("Zendure-Cloud: unerwartete Antwort");
    if (j.code === 401) throw new ZendureAuthError("Sitzung abgelehnt");
    if (j.code !== 200) throw new Error(`Zendure-Cloud: ${j.msg ? String(j.msg) : "Fehler " + j.code}`);
    return j;
  }

  private async login(timeoutMs: number): Promise<Session> {
    if (Date.now() < this.loginRetryAt) throw new Error(this.lastError || "Login gesperrt (Wartezeit nach Fehlversuch)");
    try {
      const j = await this.post(PATH_LOGIN, { account: this.account, appType: "Android", grantType: "password", password: this.password, tenantId: "" }, null, this.opts.base ?? DEFAULT_BASE, timeoutMs);
      const d = j.data;
      if (!d || typeof d !== "object" || !d.accessToken) throw new Error("Zendure-Cloud: Login-Antwort ohne Sitzung");
      this.session = {
        token: String(d.accessToken),
        base: this.opts.base ? (this.opts.base.endsWith("/") ? this.opts.base : this.opts.base + "/") : regionBase(d),
        iotUrl: String(d.iotUrl ?? ""),
        iotUser: String(d.iotUserName ?? ""),
        iotPasswordEnc: String(d.iotPassword ?? ""),
      };
      this.lastError = "";
      return this.session;
    } catch (e) {
      this.session = null;
      const m = e instanceof ZendureAuthError ? "Login abgelehnt (E-Mail/Passwort pruefen)" : (e instanceof Error ? e.message : String(e));
      this.lastError = m;
      this.loginRetryAt = Date.now() + LOGIN_RETRY_MS;
      throw new Error(m);
    }
  }

  private async withSession<T>(timeoutMs: number, fn: (s: Session) => Promise<T>): Promise<T> {
    const s = this.session ?? (await this.login(timeoutMs));
    try {
      return await fn(s);
    } catch (e) {
      if (!(e instanceof ZendureAuthError)) throw e;
      this.session = null;                       // Sitzung abgelehnt (abgelaufen oder vom Konto in der Zendure-App verdraengt)
      if (Date.now() - this.reloginAt < RELOGIN_MIN_MS) {
        throw new Error("Zendure-Konto: Sitzung abgelehnt (Konto wird gerade in der Zendure-App benutzt?). Nächster Login in wenigen Minuten");
      }
      this.reloginAt = Date.now();
      const s2 = await this.login(timeoutMs);
      return await fn(s2);
    }
  }

  /** Findet den Smart Meter D0 (productType 25) in den eigenen und den freigegebenen Geraeten. */
  private async findMeter(timeoutMs: number): Promise<MeterRef> {
    return this.withSession(timeoutMs, async (s) => {
      const items: any[] = [];
      const own = await this.post(PATH_DEVICE_LIST, null, s.token, s.base, timeoutMs);
      if (Array.isArray(own.data)) for (const it of own.data) items.push({ ...it, __id: it.id });
      try {
        const sys = await this.post(PATH_HEMS_LIST, { pageNum: 1, pageSize: 50 }, s.token, s.base, timeoutMs);
        const records = Array.isArray(sys.data) ? sys.data : sys.data?.records;
        for (const r of Array.isArray(records) ? records : []) {
          if (r?.id === undefined || r?.id === null) continue;
          const det = await this.post(PATH_HEMS_DETAIL, { id: r.id }, s.token, s.base, timeoutMs);
          const list = det.data?.deviceList;
          if (Array.isArray(list)) for (const it of list) items.push({ ...it, __id: it.deviceId });
        }
      } catch (e) {
        if (e instanceof ZendureAuthError) throw e;   // freigegebene Geraete sind optional
      }
      for (const it of items) {
        const id = Number(it.__id);
        const type = Number(it.productType);
        const std = String(it.standard ?? "");
        if (type === 25 && (std === "D" || std === "") && Number.isFinite(id) && it.productKey && it.deviceKey) {
          return { id, productKey: String(it.productKey), deviceKey: String(it.deviceKey) };
        }
      }
      throw new Error("Kein Zendure Smart Meter D0 in diesem Konto gefunden (bei Freigabe: Zweitkonto prüfen)");
    });
  }

  private static watts(props: any, circuits?: any): number | null {
    const tp = Number(props?.totalPower);
    if (props?.totalPower !== undefined && props?.totalPower !== null && Number.isFinite(tp)) return tp;
    if (Array.isArray(circuits)) {
      let sum = 0, n = 0;
      for (const c of circuits) {
        const v = Number(c?.gridPower ?? c?.p);
        if (Number.isFinite(v)) { sum += v; n++; }
      }
      if (n) return sum;
    }
    return null;
  }

  private async pollOnce(timeoutMs: number): Promise<number> {
    const m = this.meter ?? (this.meter = await this.findMeter(timeoutMs));
    const j = await this.withSession(timeoutMs, (s) => this.post(PATH_METER_DETAIL, { deviceId: m.id }, s.token, s.base, timeoutMs));
    const d = j.data ?? {};
    const w = ZendureAccountMeter.watts(d, d.circuits);
    if (w === null) throw new Error("Zendure-Cloud: Zaehlerwert fehlt in der Antwort");
    this.polled = { w, at: Date.now() };
    return w;
  }

  private ensureMqtt(): void {
    if (this.opts.useMqtt === false || !this.session || !this.meter) return;
    const s = this.session;
    const key = `${s.token}|${this.meter.productKey}|${this.meter.deviceKey}`;
    if (this.mqtt && this.mqttKey === key) return;
    if (this.mqtt) { this.mqtt.stop(); this.mqtt = null; }
    if (!s.iotUrl || !s.iotUser || !s.iotPasswordEnc) return;
    let pw = "";
    try { pw = decryptIotPassword(s.iotPasswordEnc); } catch { return; }
    if (!pw) return;
    let host = s.iotUrl.trim().replace(/^mqtts?:\/\//, "");
    host = host.replace(/:(1883|8883)$/, "");
    const topic = `/${this.meter.productKey}/${this.meter.deviceKey}/properties/report`;
    const cl = new MqttClient({ host, port: 1883, username: s.iotUser, password: pw, clientId: s.token, keepalive: 30, protocolLevel: 4 });
    cl.on("connect", () => cl.subscribe(topic));
    cl.on("message", (t: string, payload: string) => {
      if (t !== topic) return;
      try {
        const j = JSON.parse(payload);
        const w = ZendureAccountMeter.watts(j?.properties, j?.circuits);
        if (w !== null) this.live = { w, at: Date.now() };
      } catch { /* ignorieren */ }
    });
    cl.on("error", () => { /* Reconnect macht der Client selbst */ });
    this.mqtt = cl;
    this.mqttKey = key;
    cl.start();
    this.log("Live-Verbindung (MQTT) gestartet");
  }

  /** Netzleistung in W laut Konto-Zaehler (Vorzeichen wie geliefert). */
  async read(timeoutMs = 8000): Promise<number> {
    const now = Date.now();
    if (this.live && now - this.live.at <= LIVE_MAX_AGE_MS) return this.live.w;
    if (this.polled && now - this.polled.at < POLL_MIN_MS) return this.polled.w;
    if (!this.pollBusy) {
      this.pollBusy = this.pollOnce(timeoutMs).finally(() => { this.pollBusy = null; });
    }
    let w: number;
    try {
      w = await this.pollBusy;
    } catch (e) {
      if (this.polled && Date.now() - this.polled.at <= POLL_MAX_AGE_MS) return this.polled.w;
      throw e;
    }
    this.ensureMqtt();
    return w;
  }

  stop(): void {
    if (this.mqtt) { this.mqtt.stop(); this.mqtt = null; }
  }
}

const METERS = new Map<string, ZendureAccountMeter>();
/** Eine Instanz je Konto (Sitzung und MQTT bleiben zwischen den Regelzyklen erhalten). */
export function accountMeter(account: string, password: string, log?: (m: string) => void): ZendureAccountMeter {
  const k = account.trim().toLowerCase() + "\u0000" + password;
  let m = METERS.get(k);
  if (!m) {
    for (const [ok, om] of METERS) { om.stop(); METERS.delete(ok); }   // geaenderte Zugangsdaten: alte Instanz beenden
    m = new ZendureAccountMeter(account.trim(), password, { log });
    METERS.set(k, m);
  }
  return m;
}
