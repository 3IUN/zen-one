// MQTT-Geräte (Hyper, Hub, AIO, Ace, SolarFlow über MQTT) — Port der
// Befehlsübersetzung aus dem Zendure-MQTT-Add-on (MIT), ohne paho-Abhängigkeit.
//
// Topics (wie bei Zendure):
//   eingehend:  /<prodkey>/<deviceId>/properties/report  bzw. iot/<prodkey>/<deviceId>/…  (+ energy, register, time-sync …)
//   ausgehend:  iot/<prodkey>/<deviceId>/properties/write
//               iot/<prodkey>/<deviceId>/function/invoke
//               iot/<prodkey>/<deviceId>/register/replay, time-sync/reply …

import type { BrokerConfig, CloudConfig, DeviceConfig } from "../core/types.ts";
import { cloudMqttInfo, type CloudMqttInfo } from "./cloud.ts";
import { parseDeviceReport, type DeviceReport } from "./device_http.ts";
import { MqttClient, type MqttClientOptions } from "./mqtt_client.ts";

export const PROD_KIND: Record<string, string> = {
  gda3tb: "hyper",
  b3dxda: "hyper",
  ja72u0: "hyper",
  "73bktv": "hub",
  a8yh63: "hub",
  ywf7hv: "aio",
  "8bm93h": "ace",
};

export function deviceKind(dc: Pick<DeviceConfig, "kind" | "prodkey">): string {
  const k = String(dc.kind || "").trim().toLowerCase();
  if (k) return k;
  const pk = String(dc.prodkey || "").trim().toLowerCase();
  if (pk && PROD_KIND[pk]) return PROD_KIND[pk];
  return "solarflow";
}

interface MqttDeviceState {
  sn: string;
  props: Record<string, unknown>;
  /** packData (Zellspannung/Temperatur je Pack), je pack-sn gemerged – steht NICHT in props */
  packData: Record<string, unknown>[];
  ts: number;
}

interface PendingCmd {
  dcId: string;
  topic: string;
  body: Record<string, unknown>;
  tries: number;
}

export interface MqttHubOptions {
  /** aktuelle Broker-Config (darf sich zur Laufzeit ändern) */
  broker: () => BrokerConfig;
  /** aktuelle Geräte-Config */
  devices: () => DeviceConfig[];
  dryRun: () => boolean;
  log: (msg: string) => void;
  /** Nur für Tests: eigener Publish-Weg */
  publish?: (topic: string, payload: string) => boolean;
  connected?: () => boolean;
  /** Report älter als das gilt als offline (ms) */
  staleMs?: number;
  /** Cloud ohne jede Nachricht so lange (ms) -> Verbindung neu aufbauen (Standard 240000) */
  cloudQuietMs?: number;
  /** Zendure-Cloud (nur fuer Geraete mit via "cloud") */
  cloud?: () => CloudConfig | undefined;
  /** Zugangsdaten des Cloud-Brokers abrufen (Standard: Zendure-API; fuer Tests ersetzbar) */
  cloudInfo?: (apptoken: string) => Promise<CloudMqttInfo>;
  /** Client-Fabrik (fuer Tests ersetzbar) */
  clientFactory?: (o: MqttClientOptions) => MqttClient;
  /** ACE-Standalone: Mindestabstand zwischen inputLimit-Writes (ms) */
  aceWriteIntervalMs?: number;
  /** Wartezeit auf die Geräte-Quittung, bevor ein Steuerbefehl einmal wiederholt wird (ms, Standard 8000) */
  ackRetryMs?: number;
  /** Abstand der aktiven Vollabfrage (properties/read getAll) in ms (Standard 60000) */
  getAllMs?: number;
}

function keyOf(prod: string, dev: string): string {
  return `${String(prod).trim().toLowerCase()}/${String(dev).trim()}`;
}

/** "host" oder "host:port" (optional mit mqtt://) -> Host/Port, sonst null */
export function parseServer(v: string | undefined | null): { host: string; port: number } | null {
  let t = String(v ?? "").trim().replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
  if (!t) return null;
  const i = t.lastIndexOf(":");
  const host = i > 0 ? t.slice(0, i) : t;
  const port = i > 0 ? Number(t.slice(i + 1)) : 1883;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

function zoneOffsetString(now: Date): string {
  const min = -now.getTimezoneOffset();
  const sign = min >= 0 ? "+" : "-";
  const a = Math.abs(min);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

export class MqttHub {
  private opts: MqttHubOptions;
  private client: MqttClient | null = null;
  private states = new Map<string, MqttDeviceState>();
  private msgSeq = 0;
  /** letzter Steuerbefehl je Gerät (getAll zählt nicht) – nur der darf wiederholt werden */
  private ctlMsgId = new Map<string, number>();
  private pending = new Map<number, PendingCmd>();
  /** Geräte, die Befehle nachweislich quittieren (write/reply, invoke/reply oder Report-Abgleich) */
  private ackSeen = new Set<string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private subKey = "";
  // ---- Zendure-Cloud (zweiter Client) ----
  private cloudClient: MqttClient | null = null;
  private cloudSubKey = "";
  private cloudBusy = false;
  private cloudFails = 0;
  private cloudRetryAt = 0;
  private cloudErr = "";
  private cloudErrCount = 0;
  /** false: exakt die Client-ID aus der Zendure-API (so verlangt es der Cloud-Broker: nur damit werden Abos angenommen).
   *  true: Suffix "-zo" (Notausweg, falls der Broker die Original-ID ablehnt). Wird bei abgelehnten Abos umgeschaltet. */
  private cloudOwnId = false;
  private cloudRejects = 0;
  private cloudLastMsg = 0;
  private cloudCloses: number[] = [];
  private cloudConflictLogAt = 0;
  private cloudStartedAt = 0;
  // ---- Zweiter Cloud-Server (Geraete derselben Konto-Liste koennen an einem anderen Zendure-Broker haengen, z. B. EU) ----
  private cloud2Client: MqttClient | null = null;
  private cloud2Key = "";
  private cloud2SubKey = "";
  private cloud2Err = "";
  private cloud2LastMsg = 0;
  /** Zweites Zendure-Konto (apptoken 2): Zugangsdaten kommen aus der API dieses Kontos */
  private cloud2Info: CloudMqttInfo | null = null;
  private cloud2InfoTok = "";
  private cloud2Busy = false;
  private cloud2Fails = 0;
  private cloud2RetryAt = 0;
  private cloud2Label = "";
  /** Zugangsdaten des ersten Brokers (aus der API), fuer den zweiten Server wiederverwendet */
  private cloudInfoLast: CloudMqttInfo | null = null;
  /** je Geraet: ueber welche Cloud-Verbindung zuletzt eine Meldung kam (1 = erster, 2 = zweiter Server) */
  private devSrc = new Map<string, 1 | 2>();
  /** deviceKey -> online laut Cloud-API (Stand des letzten Abrufs) */
  private cloudOnline: Record<string, boolean> = {};
  private cloudOnlineAt = 0;
  private autoModelAt = new Map<string, number>();
  private hemsUp = new Map<string, boolean>();
  private ace = new Map<string, { lastTarget: number | null; lastAt: number; pending: number | null; timer: ReturnType<typeof setTimeout> | null }>();
  private cfgTimer: ReturnType<typeof setInterval> | null = null;
  private brokerKey = "";
  private started = false;

  constructor(opts: MqttHubOptions) {
    this.opts = opts;
  }

  get connected(): boolean {
    if (this.opts.connected) return this.opts.connected();
    return !!this.client?.isConnected;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.applyBroker();
    this.applyCloud();
    // Broker-Änderungen aus dem Konfigurator übernehmen
    this.cfgTimer = setInterval(() => { this.applyBroker(); this.applyCloud(); }, 5000);
    this.cfgTimer.unref?.();
    // Aktive Vollabfrage wie zendure_ha: einige Firmware (z. B. Hyper 3.1.3) pusht acMode/socLimit/sn von selbst nie
    this.pollTimer = setInterval(() => this.pollAll(), this.opts.getAllMs ?? 60000);
    this.pollTimer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.cfgTimer) clearInterval(this.cfgTimer);
    this.cfgTimer = null;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.pending.clear();
    this.client?.stop();
    this.client = null;
    this.cloudClient?.stop();
    this.cloudClient = null;
    for (const a of this.ace.values()) if (a.timer) clearTimeout(a.timer);
    this.ace.clear();
  }

  private applyBroker(): void {
    if (this.opts.publish) return; // Testmodus: kein echter Client
    // Geraeteliste geaendert (neues MQTT-Geraet): zusaetzliche Topics abonnieren
    if (this.client && this.connected) {
      const sk = this.subscribeTopics().join("|");
      if (sk !== this.subKey) { for (const t of this.subscribeTopics()) this.client.subscribe(t); this.subKey = sk; }
    }
    const b = this.opts.broker() || { host: "", port: 1883, user: "", password: "" };
    const key = JSON.stringify([b.host, b.port, b.user, b.password]);
    if (key === this.brokerKey) return;
    this.brokerKey = key;
    if (this.client) {
      this.client.stop();
      this.client = null;
    }
    if (!b.host) return;
    this.opts.log(`MQTT verbinde ${b.host}:${b.port} …`);
    const c = new MqttClient({
      host: b.host,
      port: b.port,
      username: b.user || undefined,
      password: b.password || undefined,
      clientId: `zendure-one-${Math.random().toString(16).slice(2, 6)}`,
    });
    c.on("connect", () => {
      this.opts.log("MQTT verbunden");
      for (const t of this.subscribeTopics()) c.subscribe(t);
      this.subKey = this.subscribeTopics().join("|");
      this.pollAll();   // sofort den vollen Report anfordern, nicht erst nach 60 s
    });
    c.on("close", () => this.opts.log("MQTT getrennt — Reconnect läuft"));
    c.on("error", (e: unknown) => this.opts.log(`MQTT Fehler: ${e instanceof Error ? e.message : String(e)}`));
    c.on("message", (topic: string, payload: string) => {
      try {
        this.handleMessage(topic, payload);
      } catch (e) {
        this.opts.log(`MQTT Nachricht Fehler (${topic}): ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    this.client = c;
    c.start();
  }

  // ---- Zendure-Cloud ------------------------------------------------------------

  /** Status fuer Konfigurator/Dashboard. */
  cloudStatus(): { enabled: boolean; devices: number; connected: boolean; error: string; notInCloud: string[]; conflict: boolean; server2?: { host: string; connected: boolean; error: string } } {
    const c = this.opts.cloud?.();
    const n = this.opts.devices().filter((d) => d.transport === "mqtt" && d.via === "cloud").length;
    // Cloud-Geraete ohne Meldung, die die Cloud als offline fuehrt: sie sind nicht mit der Cloud verbunden (z. B. nur lokal)
    const notInCloud = this.opts.devices()
      .filter((d) => d.transport === "mqtt" && d.via === "cloud" && this.cloudOnline[String(d.deviceId || "")] === false && !this.hasReport(d))
      .map((d) => d.label);
    // 3 oder mehr Trennungen in 3 Minuten: fast immer hängt dasselbe Zendure-Konto noch an einer anderen Stelle (die Cloud erlaubt nur eine Verbindung je Konto)
    const conflict = this.cloudCloses.filter((t) => Date.now() - t < 180000).length >= 3;
    const sv2 = parseServer(c?.server2);
    const has2 = !!sv2 || !!String(c?.apptoken2 ?? "").trim();
    return {
      enabled: !!(c && c.enabled && c.apptoken), devices: n, connected: !!this.cloudClient?.isConnected, error: this.cloudErr, notInCloud, conflict,
      ...(has2 ? { server2: { host: sv2 ? `${sv2.host}:${sv2.port}` : (this.cloud2Label || "2. Konto"), connected: !!this.cloud2Client?.isConnected, error: this.cloud2Err } } : {}),
    };
  }

  /** Benutzername und Client-ID, die der erste Server aus der Zendure-API bekommt (Vorbelegung fuer Server 2; nie das Passwort). */
  cloudDefaults(): { user: string; clientId: string } | null {
    const i = this.cloudInfoLast;
    return i ? { user: i.username || "", clientId: i.clientId || "" } : null;
  }

  private hasReport(dc: DeviceConfig): boolean {
    const st = this.states.get(keyOf(dc.prodkey || "", dc.deviceId || ""));
    return !!st && Date.now() - st.ts < 150000;
  }

  private stopCloud2(why: string): void {
    if (this.cloud2Client) {
      this.cloud2Client.stop();
      this.cloud2Client = null;
      this.cloud2Key = "";
      this.cloud2SubKey = "";
      this.opts.log(`Zendure-Cloud (Server 2) getrennt (${why})`);
    }
  }

  /**
   * Zweite Cloud-Verbindung. Zwei Wege:
   *  - apptoken 2 (anderes Zendure-Konto): Server, Benutzer, Passwort und Client-ID kommen aus der API dieses Kontos;
   *  - nur "Server 2": derselbe Account-Zugang wie beim ersten Server, anderer Host.
   * Felder "server2*" ueberschreiben jeweils einzelne Werte.
   */
  private applyCloud2(info1: CloudMqttInfo | null): void {
    const cc = this.opts.cloud?.();
    const sv = parseServer(cc?.server2);
    const tok2 = String(cc?.apptoken2 ?? "").trim();
    if ((!sv && !tok2) || !info1) {
      this.stopCloud2(!sv && !tok2 ? "kein zweiter Server eingetragen" : "keine Zugangsdaten");
      this.cloud2Err = ""; this.cloud2Info = null; this.cloud2InfoTok = ""; this.cloud2Label = "";
      return;
    }
    if (!tok2) { this.cloud2Info = null; this.cloud2InfoTok = ""; this.startCloud2(info1, sv, false); return; }
    if (this.cloud2Info && this.cloud2InfoTok === tok2) { this.startCloud2(this.cloud2Info, sv, true); return; }
    if (this.cloud2Busy || Date.now() < this.cloud2RetryAt) return;
    this.cloud2Busy = true;
    this.cloud2Label = sv ? `${sv.host}:${sv.port}` : "2. Konto";
    (this.opts.cloudInfo ?? ((tok: string) => cloudMqttInfo(tok)))(tok2)
      .then((i2) => {
        if (!this.started) return;
        this.cloud2Fails = 0;
        this.cloud2Info = i2; this.cloud2InfoTok = tok2;
        if (i2.online) this.cloudOnline = { ...this.cloudOnline, ...i2.online };
        this.startCloud2(i2, parseServer(this.opts.cloud?.()?.server2), true);
      })
      .catch((e: unknown) => {
        this.cloud2Fails += 1;
        this.cloud2Err = `Zugangsdaten des 2. Kontos nicht abrufbar: ${e instanceof Error ? e.message : String(e)}`;
        const wait = Math.min(600000, 30000 * 2 ** (this.cloud2Fails - 1));
        this.cloud2RetryAt = Date.now() + wait;
        this.opts.log(`Zendure-Cloud (2. Konto): ${this.cloud2Err} – nächster Versuch in ${Math.round(wait / 1000)} s`);
      })
      .finally(() => { this.cloud2Busy = false; });
  }

  private startCloud2(info: CloudMqttInfo, sv: { host: string; port: number } | null, ownAccount: boolean): void {
    const host = sv?.host ?? info.host;
    const port = sv?.port ?? info.port;
    const key = `${host}:${port}`;
    this.cloud2Label = key;
    const cc = this.opts.cloud?.();
    const user2 = cc?.server2User || info.username || "";
    const pass2 = cc?.server2Password || info.password || "";
    const baseId = cc?.server2ClientId || info.clientId || "";
    const fullKey = JSON.stringify([key, user2, pass2, baseId, this.cloudOwnId, ownAccount]);
    if (this.cloud2Client && this.cloud2Key === fullKey) return;
    this.stopCloud2("Server geändert");
    if (!ownAccount && this.cloudInfoLast && host.toLowerCase() === this.cloudInfoLast.host.toLowerCase() && port === this.cloudInfoLast.port) {
      this.cloud2Err = "Der zweite Server ist derselbe wie der erste";
      return;
    }
    const make = this.opts.clientFactory ?? ((o: MqttClientOptions) => new MqttClient(o));
    const cl = make({
      host,
      port,
      username: user2 || undefined,
      password: pass2 || undefined,
      // Standard: gleiche Client-ID wie beim ersten Server (der Cloud-Broker nimmt Abos nur mit der API-Client-ID an; anderer Broker = kein Konflikt)
      clientId: baseId ? (this.cloudOwnId && !cc?.server2ClientId ? `${baseId}-zo` : baseId) : `zendure-one-${Math.random().toString(16).slice(2, 8)}`,
      protocolLevel: 3,
      cleanSession: false,
    });
    cl.on("connect", () => {
      this.cloud2Err = "";
      this.opts.log(`Zendure-Cloud (Server 2: ${key}) verbunden`);
      const topics = this.subscribeTopics("cloud");
      for (const t of topics) cl.subscribe(t);
      this.cloud2SubKey = topics.join("|");
      this.pollAll();
    });
    cl.on("suback", (_id: number, codes: number[]) => {
      if (this.cloud2Client !== cl || !codes.includes(0x80)) return;
      this.cloud2Err = "Server 2 hat das Abonnieren abgelehnt (Zugangsdaten/Client-ID gelten dort nicht?)";
      this.opts.log(`Zendure-Cloud (Server 2: ${key}): ${this.cloud2Err}`);
    });
    cl.on("close", () => this.opts.log(`Zendure-Cloud (Server 2: ${key}) getrennt — Reconnect läuft`));
    cl.on("error", (e: Error) => {
      const m = e instanceof Error ? e.message : String(e);
      if (m !== this.cloud2Err) this.opts.log(`Zendure-Cloud (Server 2: ${key}) Fehler: ${m}`);
      this.cloud2Err = m;
    });
    cl.on("message", (topic: string, payload: string) => {
      this.cloud2LastMsg = Date.now();
      try { this.handleMessage(topic, payload, "cloud", 2); }
      catch (e) { this.opts.log(`Zendure-Cloud (Server 2) Nachricht Fehler (${topic}): ${e instanceof Error ? e.message : String(e)}`); }
    });
    this.cloud2Client = cl;
    this.cloud2Key = fullKey;
    this.opts.log(`Zendure-Cloud (Server 2) verbinde ${key} …`);
    cl.start();
  }

  private stopCloud(why: string): void {
    this.stopCloud2(why);
    this.devSrc.clear();
    if (this.cloudClient) {
      this.cloudClient.stop();
      this.cloudClient = null;
      this.cloudSubKey = "";
      this.opts.log(`Zendure-Cloud getrennt (${why})`);
    }
  }

  /**
   * Zweiter MQTT-Client fuer Geraete mit via "cloud": Zugangsdaten kommen aus der Zendure-API (wie bei zendure_ha),
   * Verbindung MQTT 3.1 mit persistenter Session. Nur aktiv, wenn die Cloud eingeschaltet ist UND mindestens ein Geraet
   * ueber die Cloud laeuft. Fehlschlaege werden mit Backoff wiederholt (30 s ... 10 min).
   */
  private applyCloud(): void {
    if (this.opts.publish && !this.opts.clientFactory) return;   // reiner Testmodus ohne Fabrik
    const c = this.opts.cloud?.();
    const cloudDevs = this.opts.devices().filter((d) => d.transport === "mqtt" && d.via === "cloud");
    if (!c || !c.enabled || !c.apptoken || cloudDevs.length === 0) {
      this.stopCloud(!c || !c.enabled || !c.apptoken ? "Cloud aus" : "kein Gerät über die Cloud");
      this.cloudErr = "";
      return;
    }
    if (this.cloudClient) {
      // Online-Stand der Geraete laut Cloud alle 10 min auffrischen (fuer die Statusanzeige)
      if (!this.cloudBusy && Date.now() - this.cloudOnlineAt > 600000) {
        this.cloudBusy = true;
        this.cloudOnlineAt = Date.now();
        (this.opts.cloudInfo ?? ((tok: string) => cloudMqttInfo(tok)))(c.apptoken)
          .then((i) => { if (i.online) this.cloudOnline = { ...this.cloudOnline, ...i.online }; })
          .catch(() => { /* Statusanzeige ist optional */ })
          .finally(() => { this.cloudBusy = false; });
      }
      // Verbunden, aber seit Minuten keine einzige Cloud-Nachricht (alle 60 s kommt eine getAll-Antwort): Verbindung ist tot -> neu aufbauen
      const quietSince = Math.max(this.cloudLastMsg, this.cloud2LastMsg, this.cloudStartedAt);
      if (this.cloudClient.isConnected && Date.now() - quietSince > (this.opts.cloudQuietMs ?? 240000)) {
        this.opts.log(`Zendure-Cloud: seit ${Math.round((Date.now() - quietSince) / 1000)} s keine Nachricht – Verbindung wird neu aufgebaut`);
        this.stopCloud("keine Nachrichten");
        this.cloudRetryAt = 0;
        return;
      }
      // neue Geraete -> zusaetzliche Topics abonnieren
      const sk = this.subscribeTopics("cloud").join("|");
      if (this.cloudClient.isConnected && sk !== this.cloudSubKey) {
        for (const t of this.subscribeTopics("cloud")) this.cloudClient.subscribe(t);
        this.cloudSubKey = sk;
      }
      if (this.cloud2Client?.isConnected && sk !== this.cloud2SubKey) {
        for (const t of this.subscribeTopics("cloud")) this.cloud2Client.subscribe(t);
        this.cloud2SubKey = sk;
      }
      this.applyCloud2(this.cloudInfoLast);   // Eintrag "Server 2" im Konfigurator geaendert/entfernt
      return;
    }
    if (this.cloudBusy || Date.now() < this.cloudRetryAt) return;
    this.cloudBusy = true;
    const fetchInfo = this.opts.cloudInfo ?? ((tok: string) => cloudMqttInfo(tok));
    fetchInfo(c.apptoken)
      .then((info) => {
        if (!this.started) return;
        if (info.online) { this.cloudOnline = info.online; this.cloudOnlineAt = Date.now(); }
        const make = this.opts.clientFactory ?? ((o: MqttClientOptions) => new MqttClient(o));
        const cl = make({
          host: info.host,
          port: info.port,
          username: info.username || undefined,
          password: info.password || undefined,
          clientId: info.clientId ? (this.cloudOwnId ? `${info.clientId}-zo` : info.clientId) : `zendure-one-${Math.random().toString(16).slice(2, 8)}`,
          protocolLevel: 3,
          cleanSession: false,
        });
        cl.on("connect", () => {
          this.cloudFails = 0;
          this.cloudErrCount = 0;
          this.cloudErr = "";
          this.opts.log("Zendure-Cloud verbunden");
          const topics = this.subscribeTopics("cloud");
          for (const t of topics) cl.subscribe(t);
          this.cloudSubKey = topics.join("|");
          this.pollAll();
          const off = this.cloudStatus().notInCloud;
          if (off.length) this.opts.log(`Zendure-Cloud: ${off.join(", ")} ${off.length === 1 ? "wird" : "werden"} von der Cloud als offline geführt – nicht mit der Cloud verbunden (nur lokal oder Internetzugang des Geräts gesperrt)? Dann kommen darüber keine Daten.`);
        });
        // Der Broker verbindet auch, wenn er das Abonnieren verweigert (SUBACK 0x80) - dann kommt nie etwas an. Erkennen, melden, ID-Variante wechseln.
        cl.on("suback", (_id: number, codes: number[]) => {
          if (this.cloudClient !== cl || !codes.includes(0x80)) return;
          this.cloudRejects += 1;
          const was = this.cloudOwnId ? "eigene Client-ID (-zo)" : "Original-Client-ID";
          this.cloudErr = "Cloud hat das Abonnieren abgelehnt (Client-ID/Berechtigung)";
          this.cloudOwnId = !this.cloudOwnId;
          this.stopCloud(`Abo abgelehnt mit ${was}`);
          this.cloudRetryAt = Date.now() + (this.cloudRejects >= 2 ? 300000 : 3000);
          this.opts.log(`Zendure-Cloud: Abo abgelehnt (${was}) – ${this.cloudRejects >= 2 ? "beide Varianten abgelehnt, nächster Versuch in 5 min" : "versuche die andere Client-ID"}`);
        });
        cl.on("close", () => {
          this.opts.log("Zendure-Cloud getrennt — Reconnect läuft");
          const now = Date.now();
          this.cloudCloses = this.cloudCloses.filter((t) => now - t < 600000);
          this.cloudCloses.push(now);
          if (this.cloudStatus().conflict && now - this.cloudConflictLogAt > 600000) {
            this.cloudConflictLogAt = now;
            this.opts.log("Zendure-Cloud: Verbindung wird immer wieder getrennt – hängt dasselbe Zendure-Konto noch an einem anderen Gerät (Pi, PC, Handy, Home Assistant)? Pro Konto ist nur eine Cloud-Verbindung gleichzeitig möglich.");
          }
        });
        cl.on("error", (e: unknown) => {
          const m = e instanceof Error ? e.message : String(e);
          this.cloudErr = m;
          this.opts.log(`Zendure-Cloud Fehler: ${m}`);
          // Zugangsdaten koennen ablaufen/abgelehnt werden: nach mehreren Fehlern ohne Verbindung neu abrufen
          if (++this.cloudErrCount >= 4 && !cl.isConnected) {
            this.cloudErrCount = 0;
            this.cloudOwnId = !this.cloudOwnId;   // naechster Versuch mit der jeweils anderen Client-ID
            this.stopCloud("Verbindung fehlgeschlagen – Zugangsdaten werden neu abgerufen");
            this.cloudRetryAt = Date.now() + 60000;
          }
        });
        cl.on("message", (topic: string, payload: string) => {
          this.cloudRejects = 0;
          this.cloudLastMsg = Date.now();
          try { this.handleMessage(topic, payload, "cloud"); }
          catch (e) { this.opts.log(`Zendure-Cloud Nachricht Fehler (${topic}): ${e instanceof Error ? e.message : String(e)}`); }
        });
        this.cloudClient = cl;
        this.cloudInfoLast = info;
        this.cloudStartedAt = Date.now();
        this.cloudLastMsg = 0;
        this.opts.log(`Zendure-Cloud verbinde ${info.host}:${info.port} …`);
        cl.start();
        this.applyCloud2(info);
      })
      .catch((e: unknown) => {
        this.cloudFails += 1;
        this.cloudErr = e instanceof Error ? e.message : String(e);
        const wait = Math.min(600000, 30000 * 2 ** (this.cloudFails - 1));
        this.cloudRetryAt = Date.now() + wait;
        this.opts.log(`Zendure-Cloud: Zugangsdaten nicht abrufbar (${this.cloudErr}) – nächster Versuch in ${Math.round(wait / 1000)} s`);
      })
      .finally(() => { this.cloudBusy = false; });
  }

  private isCloud(dc: DeviceConfig): boolean {
    return dc.via === "cloud";
  }

  /** Verbindung, ueber die dieses Geraet angesprochen wird (lokaler Broker oder Zendure-Cloud). */
  private connectedFor(dc: DeviceConfig): boolean {
    if (this.isCloud(dc)) return !!(this.cloudClient?.isConnected || this.cloud2Client?.isConnected);
    return this.connected;
  }

  private notConnectedMsg(dc: DeviceConfig): string {
    return this.isCloud(dc) ? "Zendure-Cloud nicht verbunden" : "MQTT nicht verbunden";
  }

  private publish(dc: DeviceConfig, topic: string, payload: string): boolean {
    if (this.opts.publish && !this.isCloud(dc)) return this.opts.publish(topic, payload);
    try {
      if (this.isCloud(dc)) {
        // Zwei Cloud-Server: dorthin senden, ueber den das Geraet zuletzt geantwortet hat; ist das unbekannt, an alle verbundenen
        const src = this.devSrc.get(keyOf(dc.prodkey || "", dc.deviceId || ""));
        const pref = src === 2 ? this.cloud2Client : src === 1 ? this.cloudClient : null;
        const targets = pref?.isConnected ? [pref] : [this.cloudClient, this.cloud2Client].filter((x): x is MqttClient => !!x && x.isConnected);
        if (!targets.length && this.cloudClient) targets.push(this.cloudClient);
        for (const t of targets) t.publish(topic, payload);
        return true;
      }
      this.client?.publish(topic, payload);
      return true;
    } catch (e) {
      this.opts.log(`MQTT publish ${topic}: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  private topic(dc: DeviceConfig, tail: string): string {
    return `iot/${dc.prodkey || ""}/${dc.deviceId || ""}/${tail}`;
  }

  private publishCmd(dc: DeviceConfig, tail: string, command: Record<string, unknown>): boolean {
    if (!this.connectedFor(dc)) throw new Error(this.notConnectedMsg(dc));
    this.msgSeq += 1;
    const msgId = this.msgSeq;
    const body = { ...command, messageId: msgId, timestamp: Math.floor(Date.now() / 1000), deviceId: dc.deviceId || "" };
    const topic = this.topic(dc, tail);
    const ok = this.publish(dc, topic, JSON.stringify(body));
    if (ok && tail !== "properties/read") {
      this.ctlMsgId.set(dc.id, msgId);
      this.pending.set(msgId, { dcId: dc.id, topic, body, tries: 1 });
      const t = setTimeout(() => this.ackTimeout(msgId), this.opts.ackRetryMs ?? 8000);
      t.unref?.();
    }
    return ok;
  }

  /** Keine Quittung: nur wiederholen, wenn das Geraet nachweislich quittiert UND der Befehl nicht durch einen neueren ueberholt ist. */
  private ackTimeout(msgId: number): void {
    const p = this.pending.get(msgId);
    if (!p) return;
    this.pending.delete(msgId);
    if (!this.ackSeen.has(p.dcId) || this.ctlMsgId.get(p.dcId) !== msgId || p.tries >= 2) return;
    const dc = this.opts.devices().find((d) => d.id === p.dcId);
    if (!dc || !this.connectedFor(dc)) return;
    this.publish(dc, p.topic, JSON.stringify(p.body));
    this.opts.log(`${dc.label}: Befehl ohne Bestätigung 1x wiederholt (messageId ${msgId})`);
  }

  /** Vollen Report aktiv anfordern (zendure_ha: properties/read mit getAll, beim Verbinden und alle 60 s). */
  requestGetAll(dc: DeviceConfig): void {
    try { this.publishCmd(dc, "properties/read", { properties: ["getAll"] }); } catch { /* nicht verbunden */ }
  }

  pollAll(): void {
    for (const dc of this.opts.devices()) if (dc.transport === "mqtt" && this.connectedFor(dc)) this.requestGetAll(dc);
  }

  /** Nur die Topics der konfigurierten MQTT-Geraete abonnieren (statt den ganzen Broker mit '#'). */
  subscribeTopics(source: "local" | "cloud" = "local"): string[] {
    const t = new Set<string>();
    const mq = this.opts.devices().filter((d) => d.transport === "mqtt");
    for (const d of mq) {
      if ((d.via === "cloud") !== (source === "cloud")) continue;
      if (!d.prodkey || !d.deviceId) continue;
      for (const p of new Set([d.prodkey, String(d.prodkey).toLowerCase()])) { t.add(`iot/${p}/${d.deviceId}/#`); t.add(`/${p}/${d.deviceId}/#`); }
    }
    if (t.size) return [...t];
    // keine Geraete dieser Quelle: lokal bei gar keinem MQTT-Geraet Wildcard (Einrichtung), sonst nichts abonnieren
    return source === "local" && mq.length === 0 ? ["#"] : [];
  }

  private ackMessage(dc: DeviceConfig, mid: number | null, by: string): void {
    if (mid === null) return;
    if (this.pending.delete(mid) || this.ctlMsgId.get(dc.id) === mid) {
      this.ackSeen.add(dc.id);
      this.opts.log(`${dc.label}: Befehl bestätigt (messageId ${mid}, ${by})`);
    }
  }

  /** Report spiegelt alle Werte eines offenen properties/write wider -> gilt als angekommen (auch ohne write/reply). */
  private echoAck(dc: DeviceConfig, props: Record<string, unknown>): void {
    for (const [mid, p] of [...this.pending]) {
      if (p.dcId !== dc.id || !p.topic.endsWith("properties/write")) continue;
      const want = (p.body.properties || {}) as Record<string, unknown>;
      const keys = Object.keys(want);
      if (keys.length && keys.every((k) => typeof want[k] !== "object" && props[k] === want[k])) this.ackMessage(dc, mid, "Report");
    }
  }

  private publishRaw(dc: DeviceConfig, tail: string, obj: Record<string, unknown>): boolean {
    return this.publish(dc, this.topic(dc, tail), JSON.stringify(obj));
  }

  // ---- eingehende Nachrichten ---------------------------------------------

  /** Verarbeitet eine eingehende MQTT-Nachricht (public für Tests). */
  handleMessage(topic: string, payloadStr: string, from: "local" | "cloud" = "local", srcNo: 1 | 2 = 1): void {
    // Zendure sendet/antwortet auf '/<prod>/<dev>/…' UND 'iot/<prod>/<dev>/…' (zendure_ha abonniert beides). Ohne das
    // Normalisieren wuerde 'iot/' als prodkey gelesen und z. B. die getAll-Antwort (properties/read/reply) verworfen.
    let seg = topic.replace(/^\/+/, "");
    if (seg.startsWith("iot/")) seg = seg.slice(4);
    const parts = seg.split("/");
    if (parts.length < 3) return;
    const prod = parts[0];
    const dev = parts[1];
    const sub = parts.slice(2).join("/");
    const allowed = [
      "properties/report",
      "properties/read/reply",
      "properties/energy",
      "register",
      "time-sync",
      "function/invoke/reply",
      "properties/write/reply",
    ];
    if (!allowed.includes(sub)) return;

    let payload: any;
    try {
      payload = JSON.parse(payloadStr);
    } catch {
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;

    if ("isHA" in payload) return;   // Nachrichten anderer Home-Assistant-Instanzen (wie zendure_ha)
    const key = keyOf(prod, dev);
    if (from === "cloud") this.devSrc.set(key, srcNo);
    // Gerät nur anlegen, wenn es konfiguriert ist (oder Topic zu einem bekannten Gerät passt)
    const dc = this.findDevice(prod, dev);
    // Ein Geraet wird nur ueber SEINE Verbindung (lokal bzw. Cloud) ausgewertet
    if (dc && (dc.via === "cloud") !== (from === "cloud")) return;

    if (sub === "register") {
      if (!dc || from === "cloud") return;   // register/time-sync beantwortet nur der lokale Broker, nie die Cloud
      const tok = payload?.params?.token;
      this.publishRaw(dc, "register/replay", {
        token: tok,
        result: 0,
        params: { result: 0, token: tok, userId: this.userId() },
      });
      this.opts.log(`${dc.label}: register beantwortet`);
      return;
    }
    if (sub === "time-sync") {
      if (!dc || from === "cloud") return;
      this.publishRaw(dc, "time-sync/reply", {
        zoneOffset: zoneOffsetString(new Date()),
        timestamp: Math.floor(Date.now() / 1000),
        userId: this.userId(),
        messageId: payload.messageId ?? "none",
      });
      return;
    }
    if (sub === "function/invoke/reply" || sub === "properties/write/reply") {
      if (dc) { const n = Number(payload.messageId); this.ackMessage(dc, Number.isFinite(n) ? n : null, sub); }
      return;
    }
    if (!dc) return;

    let st = this.states.get(key);
    if (!st) {
      st = { sn: "", props: {}, packData: [], ts: 0 };
      this.states.set(key, st);
    }

    if (sub === "properties/energy") {
      const pe = (payload.properties || {}) as Record<string, unknown>;
      if (pe.chargePower !== undefined) st.props.gridInputPower = pe.chargePower;
      if (pe.outputPower !== undefined) st.props.outputHomePower = pe.outputPower;
      st.ts = Date.now();
      return;
    }

    const props = payload.properties;
    if (!props || typeof props !== "object") {
      // reine packData-Meldung (ohne properties) trotzdem uebernehmen
      if (Array.isArray(payload.packData)) { this.mergePackData(st, payload.packData); st.ts = Date.now(); }
      return;
    }
    const { packData: pdInProps, ...plain } = props as Record<string, unknown>;
    st.props = { ...st.props, ...plain };
    const pd = Array.isArray(pdInProps) ? pdInProps : Array.isArray(payload.packData) ? payload.packData : null;
    if (pd) this.mergePackData(st, pd);
    if (payload.sn) st.sn = String(payload.sn);
    st.ts = Date.now();
    this.echoAck(dc, st.props);

    // Hyper: Geräteautomatik (autoModel != 0) überstimmt die Grenzen → auf 0 setzen
    if (deviceKind(dc) === "hyper" && Number((props as any).autoModel || 0) !== 0) {
      const last = this.autoModelAt.get(key) ?? 0;
      if (Date.now() - last > 60000) {
        this.autoModelAt.set(key, Date.now());
        if (this.opts.dryRun()) {
          this.opts.log(`[DRYRUN] ${dc.label}: autoModel wäre 0 (war ${(props as any).autoModel}) — nicht gesendet`);
        } else {
          try {
            this.publishCmd(dc, "properties/write", { properties: { autoModel: 0 } });
            this.opts.log(`${dc.label}: autoModel war ${(props as any).autoModel} → auf 0 gesetzt`);
          } catch (e) {
            this.opts.log(`${dc.label}: autoModel nicht gesetzt (${e instanceof Error ? e.message : String(e)})`);
          }
        }
      }
    }
  }

  /** packData je pack-sn mergen: ein Teil-Update (z. B. nur socLevel von Pack A) darf minVol/maxTemp anderer Packs nicht loeschen. */
  private mergePackData(st: MqttDeviceState, incoming: unknown[]): void {
    const by = new Map<string, Record<string, unknown>>();
    for (const p of st.packData) if (p && p.sn) by.set(String(p.sn), p);
    for (const raw of incoming) {
      if (!raw || typeof raw !== "object") continue;
      const p = raw as Record<string, unknown>;
      if (!p.sn) continue;
      const k = String(p.sn);
      by.set(k, { ...(by.get(k) ?? {}), ...p });
    }
    st.packData = [...by.values()];
  }

  private findDevice(prod: string, dev: string): DeviceConfig | undefined {
    const p = prod.toLowerCase();
    return this.opts.devices().find((d) => {
      if (d.transport !== "mqtt") return false;
      if (String(d.deviceId || "") !== dev) return false;
      return String(d.prodkey || "").toLowerCase() === p;
    });
  }

  private userId(): number {
    const v = Number((this.opts.broker() as any)?.userId ?? 38555);
    return Number.isFinite(v) ? v : 38555;
  }

  // ---- Lesen (Report aus dem Zustandscache) --------------------------------

  read(dc: DeviceConfig): DeviceReport {
    const st = this.states.get(keyOf(dc.prodkey || "", dc.deviceId || ""));
    const staleMs = this.opts.staleMs ?? (this.isCloud(dc) ? 150000 : 90000);   // Cloud: laengere Wege
    if (!st) throw new Error("kein MQTT-Report empfangen");
    if (Date.now() - st.ts > staleMs) throw new Error(`MQTT-Report zu alt (${Math.round((Date.now() - st.ts) / 1000)} s)`);
    const fallback = dc.sn || dc.deviceId || null;
    return parseDeviceReport({ sn: st.sn || fallback, properties: st.props, packData: st.packData }, fallback);
  }

  // ---- Schreiben --------------------------------------------------------------

  /** zenSDK-Write ({acMode/outputLimit/inputLimit/...}) → gerätespezifischer MQTT-Befehl. */
  write(dc: DeviceConfig, props: Record<string, number>): void {
    if (!this.connectedFor(dc)) throw new Error(this.notConnectedMsg(dc));
    const kind = deviceKind(dc);
    const stProps = this.states.get(keyOf(dc.prodkey || "", dc.deviceId || ""))?.props ?? {};
    const hasLimits = ["acMode", "outputLimit", "inputLimit"].some((k) => k in props);

    if (hasLimits) {
      if (kind === "solarflow") {
        // Standard/SolarFlow über MQTT: Props möglichst unverändert durchreichen
        const p: Record<string, number> = {};
        for (const k of ["acMode", "outputLimit", "inputLimit", "smartMode"] as const) {
          if (k in props) p[k] = props[k];
        }
        if (!("acMode" in p)) {
          const w = this.powerWatts(props, stProps);
          p.acMode = w > 0 ? 2 : 1;
          p.outputLimit = Math.max(0, w);
          p.inputLimit = Math.max(0, -w);
        }
        this.publishCmd(dc, "properties/write", { properties: p });
        return;
      }
      this.sendPower(dc, this.powerWatts(props, stProps));
      return;
    }

    // sonstige Eigenschaften (minSoc, socSet, gridReverse, gridOffMode …) 1:1
    this.publishCmd(dc, "properties/write", { properties: props });
    if (kind === "hyper" && ("minSoc" in props || "socSet" in props)) {
      const t = setTimeout(() => {
        try {
          this.publishCmd(dc, "function/invoke", { function: "fetchHems", arguments: {} });
        } catch {
          /* egal */
        }
      }, 2000);
      t.unref?.();
    }
  }

  /** Aus (evtl. unvollständigen) acMode/outputLimit/inputLimit den Setzpunkt in W ableiten. */
  private powerWatts(props: Record<string, number>, last: Record<string, unknown>): number {
    const iv = (v: unknown, def = 0): number => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.trunc(n) : def;
    };
    const haveAc = "acMode" in props;
    const haveOut = "outputLimit" in props;
    const haveIn = "inputLimit" in props;
    if (haveAc) {
      const ac = iv(props.acMode, 1);
      if (ac === 2) return iv(props.outputLimit, iv(last.outputLimit, 0));
      return -iv(props.inputLimit, iv(last.inputLimit, 0));
    }
    if (haveOut && !haveIn) return iv(props.outputLimit);
    if (haveIn && !haveOut) return -iv(props.inputLimit);
    const out = iv(props.outputLimit);
    const inp = iv(props.inputLimit);
    return out || -inp;
  }

  private autoOff(dc: DeviceConfig): boolean {
    return this.publishCmd(dc, "function/invoke", {
      function: "deviceAutomation",
      deviceKey: dc.deviceId || "",
      arguments: [
        {
          autoModelProgram: 0,
          autoModelValue: { chargingType: 0, chargingPower: 0, freq: 0, outPower: 0 },
          msgType: 1,
          autoModel: 0,
        },
      ],
    });
  }

  private deviceAutomation(
    dc: DeviceConfig,
    program: number,
    value: Record<string, unknown> | number,
    autoModel: number,
  ): boolean {
    return this.publishCmd(dc, "function/invoke", {
      function: "deviceAutomation",
      deviceKey: dc.deviceId || "",
      arguments: [{ autoModelProgram: program, autoModelValue: value, msgType: 1, autoModel }],
    });
  }

  private boundAce(dc: DeviceConfig): DeviceConfig | undefined {
    const hubSn = this.states.get(keyOf(dc.prodkey || "", dc.deviceId || ""))?.sn || dc.sn || "";
    if (!hubSn) return undefined;
    return this.opts.devices().find((x) => {
      if (x === dc || deviceKind(x) !== "ace") return false;
      const st = this.states.get(keyOf(x.prodkey || "", x.deviceId || ""));
      const bindSn = String(st?.props?.bindSn ?? "");
      return bindSn && bindSn === hubSn && bindSn !== "-1";
    });
  }

  private aceIsPaired(dc: DeviceConfig): boolean {
    const st = this.states.get(keyOf(dc.prodkey || "", dc.deviceId || ""));
    const b = String(st?.props?.bindSn ?? "").trim();
    return !!b && b !== "-1";
  }

  /** Setzpunkt (W, + entladen / − laden) in den gerätespezifischen Befehl übersetzen. */
  private sendPower(dc: DeviceConfig, watts: number): void {
    const kind = deviceKind(dc);
    const w = Math.round(watts);

    if (kind === "hyper") {
      if (w < 0) {
        this.deviceAutomation(
          dc,
          1,
          { chargingType: 1, price: 2, chargingPower: -w, prices: Array(24).fill(1), outPower: 0, freq: 0 },
          8,
        );
      } else if (w > 0) {
        this.deviceAutomation(dc, 2, { chargingType: 0, chargingPower: 0, freq: 0, outPower: w }, 8);
      } else {
        this.autoOff(dc);
      }
      return;
    }

    if (kind === "aio") {
      if (w < 0) {
        this.opts.log(`${dc.label}: AIO — AC-Laden nicht unterstützt → Standby`);
        this.autoOff(dc);
        return;
      }
      if (w === 0) {
        this.autoOff(dc);
        return;
      }
      this.deviceAutomation(dc, 2, { chargingType: 0, chargingPower: 0, freq: 0, outPower: w }, 8);
      return;
    }

    if (kind === "ace") {
      if (this.aceIsPaired(dc)) {
        if (w < 0) this.deviceAutomation(dc, 2, { chargingType: 1, chargingPower: -w, freq: 0, outPower: 0 }, 8);
        else if (w > 0) this.deviceAutomation(dc, 2, { chargingType: 0, chargingPower: 0, freq: 0, outPower: w }, 8);
        else this.autoOff(dc);
        return;
      }
      // Standalone: autoModel 0 + direkter inputLimit-Write (50-W-Schritte, 30-s-Throttle)
      const target = (w < 0 ? Math.floor(-w / 50) * 50 : 0) | 0;
      const key = keyOf(dc.prodkey || "", dc.deviceId || "");
      const iv = this.opts.aceWriteIntervalMs ?? 30000;
      let slot = this.ace.get(key);
      if (!slot) {
        slot = { lastTarget: null, lastAt: 0, pending: null, timer: null };
        this.ace.set(key, slot);
      }
      if (slot.lastTarget === target && slot.pending === null) return;
      const remaining = iv - (Date.now() - slot.lastAt);
      if (slot.lastTarget !== null && remaining > 0) {
        slot.pending = target;
        if (!slot.timer) {
          const hs = slot;
          slot.timer = setTimeout(() => {
            hs.timer = null;
            const t = hs.pending;
            hs.pending = null;
            if (t === null || hs.lastTarget === t) return;
            try {
              this.writeAceStandalone(dc, t);
            } catch (e) {
              this.opts.log(`${dc.label}: ACE inputLimit fehlgeschlagen (${e instanceof Error ? e.message : String(e)})`);
            }
          }, remaining);
          slot.timer.unref?.();
        }
        this.opts.log(`${dc.label}: inputLimit ${target} W vorgemerkt (nächster Write in ${Math.ceil(remaining / 1000)} s)`);
        return;
      }
      this.writeAceStandalone(dc, target);
      return;
    }

    if (kind === "hub") {
      if (w < 0) {
        const ace = this.boundAce(dc);
        if (ace) {
          this.sendPower(ace, w);
          return;
        }
        this.autoOff(dc);
        return;
      }
      if (w === 0) {
        this.autoOff(dc);
        return;
      }
      // Zahl (kein Objekt) wie Zendure-HA hub2000
      this.deviceAutomation(dc, 2, w, 8);
      return;
    }

    if (kind === "legacy") {
      if (w === 0) {
        this.autoOff(dc);
        return;
      }
      this.deviceAutomation(
        dc,
        2,
        { chargingType: w < 0 ? 1 : 0, chargingPower: Math.max(0, -w), freq: 0, outPower: Math.max(0, w) },
        8,
      );
      return;
    }

    // Fallback: zenSDK-artig
    this.publishCmd(dc, "properties/write", {
      properties: { acMode: w > 0 ? 2 : 1, outputLimit: Math.max(0, w), inputLimit: Math.max(0, -w) },
    });
  }

  private writeAceStandalone(dc: DeviceConfig, target: number): void {
    const key = keyOf(dc.prodkey || "", dc.deviceId || "");
    this.autoOff(dc);
    this.publishCmd(dc, "properties/write", { properties: { inputLimit: target } });
    const slot = this.ace.get(key) ?? { lastTarget: null, lastAt: 0, pending: null, timer: null };
    slot.lastTarget = target;
    slot.lastAt = Date.now();
    slot.pending = null;
    this.ace.set(key, slot);
  }
}
