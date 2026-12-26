// Paritaets-Test gegen Surfers Original: laesst Surfers echtes controller.js (v5.4.0, im Node-Shim mit virtueller
// Uhr) und den zen-one-Regulator in DERSELBEN simulierten Umgebung laufen (3 Geraete, Last-Szenario) und vergleicht
// die Sollwerte je Zyklus. Erwartung: 0 W Abweichung.
//
//   SURFER_DIR=/pfad/zu/zendure-controller/pi node tools/surfer-parity.ts
//
// Optionen (Umgebungsvariablen): SCEN=mixed|steps|noisy|idle|drain|surplus  NCYC=130  TOL=0  ROWS=10  SHOW=<bis-Zyklus> FROM=<ab>
//   SOCS=22,19,60 CAPS=200,200,6000 (Start-SoC / Kapazitaet in Wh je Geraet)  NOIDLE=1 (idleSkip aus)
//   ZLOG=1 ZFROM=<k> ZTO=<k> (zen-one-Log je Zyklus)  DBG=1 SFROM=<k> STO=<k> (Surfer-Debug-Log)
// Hinweis: Surfers erster Zyklus ist reine Initialisierung -> das Harness gibt ihm einen Warm-up-Zyklus (NOWARM=1 schaltet das ab).
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const ZO = new URL("../src", import.meta.url).pathname;
const SURFER = process.env.SURFER_DIR || "";
if (!SURFER) { console.error("SURFER_DIR fehlt (Ordner pi/ aus github.com/3IUN/zendure-controller)"); process.exit(2); }
const { prepare } = await import(ZO + "/core/regulation.ts");
const { DEFAULT_REGULATION } = await import(ZO + "/config.ts");
const { Regulator } = await import(ZO + "/regulator.ts");
const require = createRequire(import.meta.url);

type Dev = { ip: string; label: string; soc: number; minSoc: number; maxSoc: number; maxOut: number; maxIn: number; cap: number; acMode: number; out: number; inp: number; sn: string };
export const SCEN = process.env.SCEN || "mixed";
function loadAt(k: number): number {
  const L = ({
    mixed: [[0,300],[10,800],[20,200],[30,1500],[45,400],[60,-500],[75,0],[85,-1800],[100,900],[115,50]],
    steps: [[0,100],[8,500],[16,100],[24,900],[32,100],[40,2200],[55,100]],
    noisy: [] as number[][],
    drain: [[0,1200],[60,300],[100,2200]], surplus: [[0,-1500],[50,-200],[90,600],[110,-2000]], idle: [[0,0],[20,40],[40,-30],[60,15]],
  } as any)[SCEN];
  if (SCEN === "noisy") { let s = 7; for (let i = 0; i <= k; i++) s = (s * 1103515245 + 12345) & 0x7fffffff; return 100 + (s % 1400) - ((k % 40) < 10 ? 900 : 0); }
  let v = 0; for (const [t, w] of L) if (k >= t) v = w; return v;
}
const NCYC = Number(process.env.NCYC || 130);
const INTERVAL = 4000;
const SOC = (process.env.SOCS || '80,60,40').split(',').map(Number);
const CAP = (process.env.CAPS || '3000,3000,6000').split(',').map(Number);
function mkDevs(): Dev[] {
  const base = [
    { ip: "d1", label: "A", soc: SOC[0], minSoc: 15, maxSoc: 100, maxOut: 800, maxIn: 1000, cap: CAP[0] },
    { ip: "d2", label: "B", soc: SOC[1], minSoc: 15, maxSoc: 100, maxOut: 800, maxIn: 1000, cap: CAP[1] },
    { ip: "d3", label: "C", soc: SOC[2], minSoc: 15, maxSoc: 100, maxOut: 2400, maxIn: 2400, cap: CAP[2] },
  ];
  return base.map((b, i) => ({ ...b, acMode: 2, out: 0, inp: 0, sn: "SN" + (i + 1) }));
}
class Env {
  devs = mkDevs(); k = 0;
  by(ip: string) { return this.devs.find((d) => d.ip === ip)!; }
  grid() { return Math.round(loadAt(this.k) - this.devs.reduce((a, d) => a + d.out, 0) + this.devs.reduce((a, d) => a + d.inp, 0)); }
  socLimit(d: Dev) { const s = Math.round(d.soc); return s >= d.maxSoc ? 1 : s <= d.minSoc ? 2 : 0; }
  props(d: Dev) {
    return { electricLevel: Math.round(d.soc), socLimit: this.socLimit(d), socStatus: 0, gridReverse: 1, acMode: d.acMode,
      outputHomePower: d.acMode === 2 ? d.out : 0, gridInputPower: d.acMode === 1 ? d.inp : 0,
      packInputPower: d.acMode === 2 ? d.out : 0, outputPackPower: d.acMode === 1 ? d.inp : 0, solarInputPower: 0,
      socSet: d.maxSoc * 10, minSoc: d.minSoc * 10, smartMode: 1, gridOffMode: 0, gridOffPower: 0, inputLimit: d.inp, outputLimit: d.out };
  }
  apply(ip: string, p: Record<string, number>) {
    const d = this.by(ip);
    if (p.acMode !== undefined) d.acMode = p.acMode;
    if (p.outputLimit !== undefined) d.out = p.outputLimit;
    if (p.inputLimit !== undefined) d.inp = p.inputLimit;
    if (d.acMode === 2) d.inp = 0; if (d.acMode === 1) d.out = 0;
    if (d.acMode === 2 && d.out === 0 && p.outputLimit === undefined) d.out = 0;
  }
  step() { for (const d of this.devs) { const wh = (d.out - d.inp) * (INTERVAL / 3600000); d.soc = Math.max(0, Math.min(100, d.soc - (wh / d.cap) * 100)); } this.k++; }
  signed() { return this.devs.map((d) => (d.acMode === 2 ? d.out : -d.inp)); }
}

// ---------------- zen-one ----------------
async function runZenOne(): Promise<{ trace: number[][]; writes: any[] }> {
  const env = new Env(); const writes: any[] = []; const trace: number[][] = [];
  const cfg: any = { port: 0, dryRun: false, grid: { type: "shelly3em", ip: "g", emId: 0 },
    devices: env.devs.map((d) => ({ id: d.ip, label: d.label, ip: d.ip, minSoc: d.minSoc, maxSoc: d.maxSoc, dischargeAllowed: true, reverse: true,
      maxInputPower: d.maxIn, maxOutput: d.maxOut, inputLimit: 0, gridOffMode: 0 })),
    regulation: structuredClone(DEFAULT_REGULATION) };
  if (process.env.IDLE3) cfg.regulation.idleSkip.cyclesUnchanged = 3;
  if (process.env.NOIDLE) cfg.regulation.idleSkip.enabled = false;
  const io = {
    readGrid: async () => env.grid(),
    readDevice: async (ip: string) => { const d = env.by(ip); const p = env.props(d);
      return { serial: d.sn, soc: p.electricLevel, socLimit: p.socLimit, socStatus: 0, gridReverse: 1, acMode: p.acMode,
        outputHomePower: p.outputHomePower, gridInputPower: p.gridInputPower, solarPower: 0, outputPackPower: p.outputPackPower,
        packInputPower: p.packInputPower, socSet: p.socSet, packNum: 1, packs: [], gridOffMode: 0, gridOffPower: 0, isError: 0, heatState: 0,
        rssi: -50, zenPower: d.acMode === 2 ? d.out : -d.inp, repCapacity: null }; },
    writeDevice: async (ip: string, sn: string, props: Record<string, number>) => { writes.push({ k: env.k, ip, props }); env.apply(ip, props); },
  };
  const reg = new Regulator(prepare(cfg), io as any);
  let seen = 0; for (let c = 0; c < NCYC; c++) { await reg.cycle(); trace.push(env.signed()); if (process.env.ZLOG && c >= Number(process.env.ZFROM||0) && c <= Number(process.env.ZTO||0)) { const L = (reg as any).getLogs(0).lines as string[]; console.log('## zen-one k=' + c + ' (Δ' + (L.length - seen) + ' Zeilen)'); L.slice(seen).filter((l) => new RegExp(process.env.ZRE||'blockiert|gesetzt|Netzsaldo|Sparmodus').test(l)).forEach((l) => console.log('   ' + l.replace(/^\[[^\]]*\] /, ''))); } seen = ((reg as any).getLogs(0).lines as string[]).length; env.step(); }
  return { trace, writes };
}

// ---------------- Surfer ----------------
function findCfgRange(code: string): [number, number] {
  const m = code.search(/\blet\s+CONFIG\s*=\s*\{/); const ob = code.indexOf("{", m); let depth = 1, i = ob + 1;
  while (i < code.length && depth > 0) { const c = code[i];
    if (c === '"' || c === "'") { const q = c; i++; while (i < code.length && code[i] !== q) { if (code[i] === "\\") i++; i++; } }
    else if (c === "/" && code[i + 1] === "/") { const j = code.indexOf("\n", i); i = j < 0 ? code.length : j; continue; }
    else if (c === "{") depth++; else if (c === "}") { depth--; if (depth === 0) { i++; if (code[i] === ";") i++; break; } } i++; }
  return [m, i];
}
async function runSurfer(): Promise<{ trace: number[][]; writes: any[]; out: string[] }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "parity-")); process.env.ZDMC_KVS_FILE = path.join(tmp, "kvs.json");
  const shim = require(SURFER + "/shelly_shim.js");
  const env = new Env(); const writes: any[] = []; const trace: number[][] = []; const out: string[] = [];
  // virtuelle Uhr
  let now = 0, idc = 0; const q: any[] = [];
  shim.Timer.set = (ms: number, repeat: boolean, cb: any) => { const e = { t: now + ms, ms, repeat, cb, dead: false, id: ++idc }; q.push(e); return e; };
  shim.Timer.clear = (e: any) => { if (e) e.dead = true; };
  const later = (ms: number, fn: () => void) => { q.push({ t: now + ms, ms, repeat: false, cb: fn, dead: false, id: ++idc }); };
  const origCall = shim.Shelly.call.bind(shim.Shelly);
  shim.Shelly.call = (method: string, params: any, cb: any) => {
    if (method === "HTTP.GET" || method === "HTTP.Request") {
      const url: string = params.url; let res: any;
      if (url.startsWith("http://grid/")) res = { code: 200, body: JSON.stringify({ total_power: env.grid() }) };
      else { const m = /^http:\/\/(d\d)\/properties\/(report|write)/.exec(url);
        if (!m) res = { code: 404, body: "" };
        else if (m[2] === "report") { const d = env.by(m[1]); res = { code: 200, body: JSON.stringify({ sn: d.sn, properties: env.props(d) }) }; }
        else { const b = JSON.parse(params.body); writes.push({ k: env.k, ip: m[1], props: b.properties }); env.apply(m[1], b.properties); res = { code: 200, body: "{}" }; } }
      later(20, () => cb(res, 0, "")); return;
    }
    return origCall(method, params, cb);
  };
  let code = fs.readFileSync(SURFER + "/src/controller.js", "utf8");
  const [a, b] = findCfgRange(code); let blk = code.slice(a, b);
  const di = blk.indexOf("devices: ["); let j = blk.indexOf("[", di), dep = 0, e2 = j;
  for (; e2 < blk.length; e2++) { if (blk[e2] === "[") dep++; else if (blk[e2] === "]") { dep--; if (dep === 0) break; } }
  const devs = env.devs.map((d) => `{ip:"${d.ip}",label:"${d.label}",minSoc:${d.minSoc},maxSoc:${d.maxSoc},dischargeAllowed:true,reverse:true,maxInputPower:${d.maxIn},maxOutput:${d.maxOut},dryRun:false}`).join(",");
  blk = blk.slice(0, j) + "[" + devs + blk.slice(e2);
  blk = blk.replace(/gridSource:\s*"local"/, 'gridSource:"http_json"').replace(/gridSourceUrl:\s*"[^"]*"/, 'gridSourceUrl:"http://grid/properties/report"').replace(/gridSourceField:\s*"[^"]*"/, 'gridSourceField:"total_power"');
  if (process.env.DBG) blk = blk.replace(/debug:\s*false/, 'debug: true');
  if (process.env.NOIDLE) blk = blk.replace(/idleSkip:\s*\{\s*enabled:\s*true/, 'idleSkip: { enabled: false');
  if (process.env.IDLE4) blk = blk.replace(/cyclesUnchanged:\s*\d+/, "cyclesUnchanged: 4");
  code = code.slice(0, a) + blk + code.slice(b);
  const origLog = console.log; console.log = (...x: any[]) => { out.push(x.join(" ")); };
  (shim as any).runScript("(function(){\n" + code + "\n}).call(this);");
  const run = (T: number) => { for (;;) { let best: any = null; for (const e of q) if (!e.dead && e.t <= T && (!best || e.t < best.t || (e.t === best.t && e.id < best.id))) best = e;
      if (!best) break; now = best.t; if (best.repeat) best.t += best.ms; else best.dead = true; try { best.cb(); } catch (err) { out.push("ERR " + err); } } now = T; };
  // Zyklus k wird bei t=(k+1)*INTERVAL erwartet (Timer-Intervall); Umgebung liest load[k] -> env.k wird nach jedem Chunk erhoeht
  const W = process.env.NOWARM ? 0 : 1; if (W) run(INTERVAL + 1000);   // Warm-up: Surfers erster Zyklus ist reine Initialisierung
  for (let c = 0; c < NCYC; c++) { out.push('## surfer k=' + c); run((c + 1 + W) * INTERVAL + 1000); trace.push(env.signed()); env.step(); }
  console.log = origLog;
  return { trace, writes, out };
}

const z = await runZenOne(); const s = await runSurfer();
const N = Math.min(z.trace.length, s.trace.length);
const lag = Number(process.env.LAG || 0);
let maxd = 0, sumd = 0, cnt = 0, mism = 0; const rows: string[] = [];
for (let k = 0; k < N; k++) {
  const zt = z.trace[k], st = s.trace[Math.min(N - 1, k + lag)];
  const d = Math.max(...zt.map((v, i) => Math.abs(v - st[i]))); maxd = Math.max(maxd, d); sumd += d; cnt++;
  const sz = zt.reduce((a, b) => a + b, 0), ss = st.reduce((a, b) => a + b, 0);
  if (d > Number(process.env.TOL||30) && k >= Number(process.env.KMIN||0)) { mism++; rows.push(`k=${String(k).padStart(3)} load=${String(loadAt(k)).padStart(5)} | zen-one [${zt.map((v) => String(v).padStart(5)).join(",")}] Σ${String(sz).padStart(5)} | surfer [${st.map((v) => String(v).padStart(5)).join(",")}] Σ${String(ss).padStart(5)}`); }
}
console.log(`Szenario=${SCEN} Zyklen=${N} lag=${lag} | max|Δ|=${maxd} W, mittel=${(sumd / cnt).toFixed(1)} W, Zyklen mit Δ>30 W: ${mism}`);
console.log(`Writes: zen-one=${z.writes.length}  surfer=${s.writes.length}`);
if (process.env.ROWS) console.log(rows.slice(0, Number(process.env.ROWS)).join("\n"));
if (process.env.SHOW) { for (let k = Number(process.env.FROM||0); k < Number(process.env.SHOW); k++) console.log(`k=${k} load=${loadAt(k)} z=[${z.trace[k]}] s=[${s.trace[k]}]`); }
if (process.env.SFROM) { let on = false; for (const l of s.out) { if (l.startsWith("## surfer k=")) on = Number(l.split("=")[1]) >= Number(process.env.SFROM) && Number(l.split("=")[1]) <= Number(process.env.STO); if (on) console.log(l); } }
process.exit(0);
