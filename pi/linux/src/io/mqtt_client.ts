// Minimaler MQTT-3.1.1-Client (CONNECT/SUBSCRIBE/PUBLISH/PING, QoS 0/1) —
// ohne npm-Abhängigkeit, nur node:net / node:tls. Reicht für den lokalen
// Zendure-Broker (Mosquitto) und die Geräte-Topics.

import { EventEmitter } from "node:events";
import net from "node:net";
import tls from "node:tls";

export interface MqttClientOptions {
  host: string;
  port?: number;
  username?: string;
  password?: string;
  clientId?: string;
  keepalive?: number;
  /** true = TLS; ohne Angabe wird Port 8883 automatisch als TLS behandelt */
  tls?: boolean;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  connectTimeoutMs?: number;
  /** 3 = MQTT 3.1 ("MQIsdp", wie die Zendure-Cloud/zendure_ha), 4 = MQTT 3.1.1 (Standard) */
  protocolLevel?: 3 | 4;
  /** false = persistente Session (Standard true) */
  cleanSession?: boolean;
  /** Ping-Abstand in ms (Standard keepalive/2, mindestens 5000) */
  pingIntervalMs?: number;
  /** Kommt so lange nichts vom Broker (auch keine PINGRESP), gilt die Verbindung als tot und wird neu aufgebaut (Standard 1,5 x keepalive) */
  rxTimeoutMs?: number;
}

export function encodeVarint(n: number): Buffer {
  const out: number[] = [];
  let v = n;
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return Buffer.from(out);
}

export function mqttString(s: string): Buffer {
  const b = Buffer.from(s, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length, 0);
  return Buffer.concat([len, b]);
}

function packet(type: number, flags: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([(type << 4) | flags]), encodeVarint(body.length), body]);
}

export function encodeConnect(o: {
  clientId: string;
  username?: string;
  password?: string;
  keepalive?: number;
  protocolLevel?: 3 | 4;
  cleanSession?: boolean;
}): Buffer {
  const keepalive = o.keepalive ?? 30;
  const level = o.protocolLevel === 3 ? 3 : 4;
  let flags = o.cleanSession === false ? 0x00 : 0x02; // Clean Session
  if (o.username) flags |= 0x80;
  if (o.password) flags |= 0x40;
  const body = Buffer.concat([
    mqttString(level === 3 ? "MQIsdp" : "MQTT"),
    Buffer.from([level, flags, (keepalive >> 8) & 0xff, keepalive & 0xff]),
    mqttString(o.clientId),
    ...(o.username ? [mqttString(o.username)] : []),
    ...(o.password ? [mqttString(o.password)] : []),
  ]);
  return packet(1, 0, body);
}

export function encodeSubscribe(packetId: number, topics: string[]): Buffer {
  const parts: Buffer[] = [Buffer.from([(packetId >> 8) & 0xff, packetId & 0xff])];
  for (const t of topics) parts.push(mqttString(t), Buffer.from([0x00])); // QoS 0
  return packet(8, 2, Buffer.concat(parts));
}

export function encodePublish(topic: string, payload: string | Buffer): Buffer {
  const p = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  return packet(3, 0, Buffer.concat([mqttString(topic), p]));
}

export function encodePuback(packetId: number): Buffer {
  return Buffer.from([0x40, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]);
}

export const PINGREQ = Buffer.from([0xc0, 0x00]);
export const DISCONNECT = Buffer.from([0xe0, 0x00]);

export interface ParsedPacket {
  type: number;
  flags: number;
  body: Buffer;
}

/** Zerlegt einen Puffer in vollständige MQTT-Pakete; der Rest bleibt für den nächsten Datenblock. */
export function parsePackets(input: Buffer): { packets: ParsedPacket[]; rest: Buffer } {
  const packets: ParsedPacket[] = [];
  let buf = input;
  for (;;) {
    if (buf.length < 2) break;
    const type = buf[0] >> 4;
    const flags = buf[0] & 0x0f;
    let mul = 1;
    let remLen = 0;
    let i = 1;
    let ok = false;
    while (i < buf.length) {
      const b = buf[i];
      remLen += (b & 0x7f) * mul;
      mul *= 128;
      i++;
      if ((b & 0x80) === 0) {
        ok = true;
        break;
      }
      if (i > 4) throw new Error("MQTT: remaining length zu groß");
    }
    if (!ok) break;
    if (buf.length < i + remLen) break;
    packets.push({ type, flags, body: buf.subarray(i, i + remLen) });
    buf = buf.subarray(i + remLen);
  }
  return { packets, rest: buf };
}

export function parsePublish(p: ParsedPacket): { topic: string; payload: Buffer; qos: number; packetId?: number } {
  const tlen = p.body.readUInt16BE(0);
  const topic = p.body.subarray(2, 2 + tlen).toString("utf8");
  const qos = (p.flags >> 1) & 0x03;
  let off = 2 + tlen;
  let packetId: number | undefined;
  if (qos > 0) {
    packetId = p.body.readUInt16BE(off);
    off += 2;
  }
  return { topic, payload: p.body.subarray(off), qos, packetId };
}

export class MqttClient extends EventEmitter {
  readonly opts: MqttClientOptions;
  private sock: net.Socket | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private connected = false;
  private stopped = true;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private attempts = 0;
  private lastRx = 0;
  private packetId = 0;
  private topics = new Set<string>();

  constructor(opts: MqttClientOptions) {
    super();
    this.opts = opts;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.reconnectTimer = this.connectTimer = null;
    this.pingTimer = null;
    this.connected = false;
    if (this.sock) {
      try {
        this.sock.write(DISCONNECT);
        this.sock.end();
        this.sock.destroy();
      } catch {
        /* egal */
      }
    }
    this.sock = null;
  }

  subscribe(topic: string): void {
    this.topics.add(topic);
    if (this.connected) this.sendSubscribe([topic]);
  }

  publish(topic: string, payload: string | Buffer): void {
    if (!this.connected || !this.sock) throw new Error("MQTT nicht verbunden");
    this.sock.write(encodePublish(topic, payload));
  }

  private sendSubscribe(topics: string[]): void {
    if (!this.sock || !topics.length) return;
    this.packetId = (this.packetId % 65000) + 1;
    this.sock.write(encodeSubscribe(this.packetId, topics));
  }

  private connect(): void {
    if (this.stopped) return;
    const { host, port = 1883, keepalive = 30 } = this.opts;
    const useTls = this.opts.tls ?? port === 8883;
    this.buf = Buffer.alloc(0);
    let sock: net.Socket;
    try {
      sock = useTls
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port });
    } catch (e) {
      this.scheduleReconnect();
      this.emit("error", e);
      return;
    }
    this.sock = sock;
    sock.setKeepAlive(true, 15000);   // auch das Betriebssystem soll tote Verbindungen erkennen
    this.lastRx = Date.now();
    this.connectTimer = setTimeout(() => {
      if (!this.connected) {
        this.emit("error", new Error("MQTT CONNACK-Timeout"));
        sock.destroy();
      }
    }, this.opts.connectTimeoutMs ?? 8000);

    const onReady = () => {
      sock.write(
        encodeConnect({
          clientId: this.opts.clientId ?? `zendure-one-${Math.random().toString(16).slice(2, 6)}`,
          username: this.opts.username || undefined,
          password: this.opts.password || undefined,
          keepalive,
          protocolLevel: this.opts.protocolLevel,
          cleanSession: this.opts.cleanSession,
        }),
      );
    };
    if (useTls) sock.once("secureConnect", onReady);
    else sock.once("connect", onReady);
    sock.on("data", (d: Buffer) => this.onData(d));
    sock.on("error", (e) => this.emit("error", e));
    sock.on("close", () => this.onClose(sock));
  }

  private onData(chunk: Buffer): void {
    this.lastRx = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let parsed;
    try {
      parsed = parsePackets(this.buf);
    } catch (e) {
      this.emit("error", e);
      this.sock?.destroy();
      return;
    }
    this.buf = parsed.rest;
    for (const p of parsed.packets) {
      if (p.type === 2) {
        // CONNACK
        if (this.connectTimer) clearTimeout(this.connectTimer);
        this.connectTimer = null;
        const rc = p.body.length > 1 ? p.body[1] : 255;
        if (rc !== 0) {
          this.emit("error", new Error(`MQTT CONNECT abgelehnt (rc=${rc})`));
          this.sock?.destroy();
          return;
        }
        this.connected = true;
        this.attempts = 0;
        this.emit("connect");
        if (this.topics.size) this.sendSubscribe([...this.topics]);
        this.startPing();
      } else if (p.type === 3) {
        try {
          const msg = parsePublish(p);
          if (msg.qos === 1 && msg.packetId !== undefined) this.sock?.write(encodePuback(msg.packetId));
          this.emit("message", msg.topic, msg.payload.toString("utf8"));
        } catch (e) {
          this.emit("error", e);
        }
      }
      else if (p.type === 9 && p.body.length >= 3) {
        // SUBACK: Rueckgabecodes je Topic (0x80 = abgelehnt)
        this.emit("suback", (p.body[0] << 8) | p.body[1], [...p.body.subarray(2)]);
      }
      // PINGRESP (13) etc. — keine Aktion nötig
    }
  }

  private startPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    const ka = this.opts.keepalive ?? 30;
    const every = this.opts.pingIntervalMs ?? Math.max(5000, Math.floor((ka * 1000) / 2));
    const rxTimeout = this.opts.rxTimeoutMs ?? Math.floor(ka * 1500);
    this.lastRx = Date.now();
    this.pingTimer = setInterval(() => {
      if (!this.connected || !this.sock) return;
      // Wächter: Der Broker antwortet auf jeden Ping. Kommt lange gar nichts, ist die Verbindung still gestorben
      // (Netzwechsel, Energiesparmodus, NAT-Timeout) und würde sonst ewig als "verbunden" gelten.
      if (Date.now() - this.lastRx > rxTimeout) {
        this.emit("error", new Error(`MQTT keine Antwort seit ${Math.round((Date.now() - this.lastRx) / 1000)} s – Verbindung wird neu aufgebaut`));
        this.sock.destroy();
        return;
      }
      try {
        this.sock.write(PINGREQ);
      } catch {
        /* close folgt */
      }
    }, every);
    this.pingTimer.unref?.();
  }

  private onClose(sock: net.Socket): void {
    if (this.sock !== sock) return;
    this.sock = null;
    const was = this.connected;
    this.connected = false;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.connectTimer = null;
    this.pingTimer = null;
    if (was) this.emit("close");
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const min = this.opts.reconnectMinMs ?? 1000;
    const max = this.opts.reconnectMaxMs ?? 30000;
    const delay = Math.min(max, min * 2 ** Math.min(10, this.attempts));
    this.attempts += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }
}
