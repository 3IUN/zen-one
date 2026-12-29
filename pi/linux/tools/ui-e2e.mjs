#!/usr/bin/env node
// End-to-End-Test der Dashboard-Bedienung: eigene zen-one-Instanz + 2 Fake-Geraete (reagieren auf Writes) + echtes
// Chromium (headless, per DevTools-Protokoll). Prueft, ob Kacheln UND Popup nach jeder Aktion den neuen Zustand zeigen.
//   node tools/ui-e2e.mjs            Dashboard (Kacheln, Popup, manuelles Laden/Entladen, Schalter, Regler)
//   node tools/ui-e2e.mjs setup      Konfigurator (Rundlauf Laden->Formular->Speichern, Felder, Geraete, Zeitplan, Tests)
//   (braucht chromium; Ports 8191, 9201-9204, 9333)
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SETUP = process.argv[2] === "setup";
const ROOT = new URL("..", import.meta.url).pathname;
const APP = 8191, CDP = 9333, CTL = 9204, GRID = 9203;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let FAILS = 0, PASSES = 0;

// ---------------- Fake-Geraete ----------------
const env = { load: 0, devs: [] };
function mkDev(id, port, soc) { return { id, port, soc, minSoc: 10, maxSoc: 100, maxOut: 800, maxIn: 1000, cap: 2000, acMode: 1, out: 0, inp: 0, sn: "SN" + id.toUpperCase(), online: true, srv: null }; }
env.devs = [mkDev("a", 9201, 60), mkDev("b", 9202, 50)];
const gridW = () => Math.round(env.load - env.devs.reduce((s, d) => s + d.out, 0) + env.devs.reduce((s, d) => s + d.inp, 0));
const props = (d) => ({ electricLevel: Math.round(d.soc), socLimit: d.soc >= d.maxSoc ? 1 : d.soc <= d.minSoc ? 2 : 0, socStatus: 0, gridReverse: 1, acMode: d.acMode,
  outputHomePower: d.acMode === 2 ? d.out : 0, gridInputPower: d.acMode === 1 ? d.inp : 0, packInputPower: d.acMode === 2 ? d.out : 0, outputPackPower: d.acMode === 1 ? d.inp : 0,
  solarInputPower: 0, socSet: d.maxSoc * 10, minSoc: d.minSoc * 10, smartMode: 1, gridOffMode: 0, gridOffPower: 0, inputLimit: d.inp, outputLimit: d.out, packNum: 1 });
function startDev(d) {
  d.srv = http.createServer((req, res) => {
    if (!d.online) { req.socket.destroy(); return; }
    if (req.method === "GET") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ sn: d.sn, properties: d.id === "a" ? { ...props(d), packNum: 2 } : props(d), packData: d.id === "a" ? [{ sn: "A1B2001", socLevel: 60, minVol: 321, maxVol: 327, maxTemp: 2981, state: 0 }, { sn: "A1B2002", socLevel: 59, minVol: 318, maxVol: 330, maxTemp: 2991, state: 0 }] : [] })); return; }
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const p = (JSON.parse(b || "{}").properties) || {};
      if (p.acMode !== undefined) d.acMode = p.acMode;
      if (p.outputLimit !== undefined) d.out = p.outputLimit;
      if (p.inputLimit !== undefined) d.inp = p.inputLimit;
      if (d.acMode === 2) d.inp = 0; else d.out = 0;
      res.writeHead(200); res.end("{}");
    });
  }).listen(d.port, "127.0.0.1");
}
function stopDev(d) { d.online = false; }
const gridSrv = http.createServer((q, r) => { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ total_power: gridW() })); }).listen(GRID, "127.0.0.1");
// Fake-Zendure-API (nur Konfigurator-Test): Geraeteliste + MQTT-Zugangsdaten; der MQTT-Port ist absichtlich zu (nur der Lookup wird geprueft)
const API_PORT = 9205;
const apiSrv = SETUP ? http.createServer((q, r) => { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ code: 200, success: true, data: {
  deviceList: [{ snNumber: "SNA-CLOUD", productKey: "prodA", deviceKey: "devA", deviceName: "Geraet A", productModel: "SolarFlow 800 Pro2", ip: `127.0.0.1:${env.devs[0].port}`, online: true }],
  mqtt: { url: "127.0.0.1:1", username: "u", password: "p", clientId: "cid" } } })); }).listen(API_PORT, "127.0.0.1") : null;
const ctlSrv = http.createServer((q, r) => { const u = new URL(q.url, "http://x"); if (u.searchParams.has("load")) env.load = Number(u.searchParams.get("load")); r.end("ok"); }).listen(CTL, "127.0.0.1");
env.devs.forEach(startDev);
const soctimer = setInterval(() => { for (const d of env.devs) { const wh = (d.out - d.inp) * (1 / 3600); d.soc = Math.max(0, Math.min(100, d.soc - (wh / d.cap) * 100)); } }, 1000);
const setLoad = (w) => fetch(`http://127.0.0.1:${CTL}/?load=${w}`);

// ---------------- zen-one starten ----------------
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zo-e2e-"));
const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
Object.assign(base, { port: APP, dryRun: false });
base.grid = { type: "http_json", url: `http://127.0.0.1:${GRID}/properties/report`, field: "total_power", invert: false };
base.devices = env.devs.map((d, i) => ({ id: d.id, label: "Geraet " + d.id.toUpperCase(), ip: `127.0.0.1:${d.port}`, minSoc: 10, maxSoc: 100, dischargeAllowed: true, reverse: true,
  participates: true, maxInputPower: d.maxIn, maxOutput: d.maxOut, inputLimit: 0, gridOffMode: 0, capacityKwh: 2 }));
base.regulation = { ...(base.regulation || {}), intervalMs: 2000 };
if (SETUP) base.devices[1].battery = false;
if (base.forecast) base.forecast.enabled = false;
if (base.schedule) base.schedule.enabled = false;
fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(base, null, 2));
const app = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "src/main.ts"], { cwd: ROOT, env: { ...process.env, ZENDURE_PORT: String(APP), ZENDURE_DATA_DIR: dataDir } });
let appLog = ""; app.stdout.on("data", (c) => (appLog += c)); app.stderr.on("data", (c) => (appLog += c));
const api = async (p, body) => { const r = await fetch(`http://127.0.0.1:${APP}${p}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}); return r.json(); };
const state = () => api("/api/state");

// ---------------- Chromium per CDP ----------------
// Reste eines frueheren Laufs auf dem Debug-Port beenden (sonst verbindet sich der Test mit einem alten Chromium)
spawnSync("pkill", ["-f", `remote-debugging-port=${CDP}`]);
await sleep(1200);
const udd = fs.mkdtempSync(path.join(os.tmpdir(), "zo-chrome-"));
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", `--user-data-dir=${udd}`, `--remote-debugging-port=${CDP}`, "--window-size=1500,1100", "about:blank"], { stdio: "ignore" });
let ws, mid = 0; const pend = new Map(); const pageErrors = [];
async function cdpConnect() {
  for (let i = 0; i < 60; i++) { try { const t = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json(); const pg = t.find((x) => x.type === "page"); if (pg) { ws = new WebSocket(pg.webSocketDebuggerUrl); break; } } catch {} await sleep(250); }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data);
    if (j.id && pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); }
    else if (j.method === "Runtime.exceptionThrown") pageErrors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text);
    else if (j.method === "Runtime.consoleAPICalled" && j.params.type === "error") pageErrors.push("console.error: " + j.params.args.map((a) => a.value ?? a.description).join(" ")); };
  await send("Runtime.enable"); await send("Page.enable");
}
const send = (method, params = {}) => new Promise((res) => { const id = ++mid; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expr) { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error("eval: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)); return r.result?.result?.value; }
async function waitFor(expr, ms = 15000, what = expr) { const t0 = Date.now(); let last; while (Date.now() - t0 < ms) { try { last = await ev(expr); if (last) return last; } catch { /* Seite laedt */ } await sleep(250); } throw new Error("Timeout: " + what + " (zuletzt: " + JSON.stringify(last) + ")"); }
const R = `document.querySelector('zo-flow').shadowRoot`;
const tag = (i) => `(${R}.querySelector('.node.bat[data-k="bat${i}"] .tag')||{}).textContent`;
const hasBadge = (i) => `!!${R}.querySelector('.node.bat[data-k="bat${i}"] .no-part')`;
const dlg = () => `(${R}.querySelector('dialog.det')||{})`;
const btnText = (act) => `((${R}.querySelector('dialog.det [data-act="${act}"]')||{}).textContent||'').trim()`;
const click = (sel) => ev(`(()=>{const e=${R}.querySelector(${JSON.stringify(sel)});if(!e)return false;e.click();return true})()`);
async function step(name, fn) { try { await fn(); PASSES++; console.log("OK   " + name); } catch (e) { FAILS++; console.log("FAIL " + name + "\n       -> " + (e.message || e).toString().split("\n")[0]); } }
const eq = (a, b, m) => { if (a !== b) throw new Error((m || "") + " erwartet " + JSON.stringify(b) + ", war " + JSON.stringify(a)); };

async function main() {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://127.0.0.1:${APP}/api/state`)).ok) break; } catch {} await sleep(250); }
  await cdpConnect();
  await send("Page.navigate", { url: `http://127.0.0.1:${APP}/` });
  await waitFor(`!!document.querySelector('zo-flow') && !!${R} && ${R}.querySelectorAll('.node.bat').length===2`, 20000, "2 Batterie-Kacheln");
  await waitFor(`${tag(0)}!=='Offline' && ${tag(0)}!=='' && ${tag(0)}!=='—'`, 15000, "Kachel 0 erreichbar");

  await step("Kachel: Inaktiv ohne Last", async () => { await setLoad(0); await waitFor(`${tag(0)}==='Inaktiv'&&${tag(1)}==='Inaktiv'`, 20000, "beide Inaktiv"); });
  await step("Kachel: Entladung bei Last 600 W", async () => { await setLoad(600); await waitFor(`${tag(0)}==='Entladung'||${tag(1)}==='Entladung'`, 25000, "Entladung"); await setLoad(0); await waitFor(`${tag(0)}==='Inaktiv'&&${tag(1)}==='Inaktiv'`, 25000, "wieder Inaktiv"); });
  await step("Popup: Klick auf Kachel oeffnet Detail mit Steuerung", async () => { await click('.node.bat[data-k="bat0"]'); await waitFor(`${dlg()}.open===true && !!${R}.querySelector('dialog.det [data-act="ctl-participate"]')`, 8000, "Popup offen"); });

  await step("Anbindung: Kachel zeigt ein Symbol (HTTP lokal), das Popup nennt den Kanal", async () => {
    await waitFor(`/HTTP lokal/.test(((${R}.querySelector('.node.bat[data-k="bat0"] .conn')||{}).title)||'') && !!${R}.querySelector('.node.bat[data-k="bat0"] .conn svg')`, 6000, "Symbol mit Tooltip an der Kachel");
    await waitFor(`/Anbindung/.test((${R}.querySelector('dialog.det .det-b')||{}).textContent||'') && /HTTP lokal \\(zenSDK\\)/.test((${R}.querySelector('dialog.det .det-b')||{}).textContent||'')`, 6000, "Popup-Zeile 'Anbindung: HTTP lokal'");
  });
  await step("Anbindung Cloud/MQTT: Symbol sitzt rechts neben dem Namen (kein Konflikt mit der Wetter-Wolke), Popup nennt den Kanal", async () => {
    const cfg = (await api("/api/config")).config;
    const orig = JSON.parse(JSON.stringify(cfg.devices[1]));
    cfg.devices[1] = { ...cfg.devices[1], transport: "mqtt", via: "cloud", prodkey: "pcX", deviceId: "dvX", sn: "SNX", kind: "solarflow" };
    const put = (c) => fetch(`http://127.0.0.1:${APP}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: c }) }).then((r) => r.json());
    eq((await put(cfg)).ok, true, "PUT");
    try {
      const geo = `(()=>{const n=${R}.querySelector('.node.bat[data-k="bat1"]');const c=n.querySelector('.conn');const l=n.querySelector('.lbl').getBoundingClientRect();const r=c.getBoundingClientRect();const nr=n.getBoundingClientRect();return {cn:c.dataset.conn,right:r.left>=l.right-1,inside:r.left>=nr.left&&r.right<=nr.right&&r.top>=nr.top&&r.bottom<=nr.bottom,w:Math.round(r.width)}})()`;
      await waitFor(`(()=>{const g=${geo};return g.cn==='cloud'&&g.right&&g.inside&&g.w===13})()`, 8000, "Cloud-Symbol rechts neben dem Namen");
      await click('.node.bat[data-k="bat1"]');
      await waitFor(`/Zendure-Cloud \\(MQTT\\)/.test((${R}.querySelector('dialog.det .det-b')||{}).textContent||'') && /langsamer als lokal/.test((${R}.querySelector('dialog.det .det-b')||{}).textContent||'')`, 6000, "Popup nennt die Cloud-Anbindung");
      await ev(`${dlg()}.close&&${dlg()}.close()`);
    } finally {
      cfg.devices[1] = orig; await put(cfg);
    }
    await waitFor(`(${R}.querySelector('.node.bat[data-k="bat1"] .conn')||{dataset:{}}).dataset.conn==='http'`, 8000, "Symbol wieder HTTP");
    // die folgenden Schritte arbeiten im Popup von Geraet 0
    await click('.node.bat[data-k="bat0"]');
    await waitFor(`${dlg()}.open===true && !!${R}.querySelector('dialog.det [data-act="ctl-participate"]')`, 8000, "Popup Geraet 0 wieder offen");
  });
  await step("Manuelles Laden: API + Popup-Button + Kachel zeigen den Zustand", async () => {
    await ev(`${R}.querySelector('dialog.det .ctl-w').value='300'`);
    await click('dialog.det [data-act="ctl-manual-start"]');
    await waitFor(`${btnText("ctl-manual-stop")}.includes('beenden')`, 8000, "Popup zeigt 'Laden beenden'");
    eq((await state()).devices[0].manualActive, true, "API manualActive");
    await waitFor(`${tag(0)}==='Manuell laden'`, 12000, "Kachel zeigt 'Manuell laden'");
  });
  await step("Manuelles Laden beenden: Popup + Kachel kehren zurueck", async () => {
    await click('dialog.det [data-act="ctl-manual-stop"]');
    await waitFor(`${btnText("ctl-manual-start")}.includes('starten')`, 8000, "Popup zeigt 'Laden starten'");
    eq((await state()).devices[0].manualActive, false, "API manualActive");
    await waitFor(`${tag(0)}==='Inaktiv'`, 20000, "Kachel wieder Inaktiv");
  });
  await step("Manuelles Entladen: API + Popup-Button + Kachel zeigen den Zustand", async () => {
    await ev(`${R}.querySelector('dialog.det .ctl-wd').value='300'`);
    await click('dialog.det [data-act="ctl-manual-dstart"]');
    await waitFor(`${btnText("ctl-manual-dstop")}.includes('beenden')`, 8000, "Popup zeigt 'Entladen beenden'");
    eq((await state()).devices[0].manualDischargeW > 0, true, "API manualDischargeW");
    await waitFor(`${tag(0)}==='Manuell entladen'`, 12000, "Kachel zeigt 'Manuell entladen'");
  });
  await step("Manuell Laden und Entladen schliessen sich im Popup aus", async () => {
    eq(await ev(`!${R}.querySelector('dialog.det [data-act="ctl-manual-start"]')`), true, "Laden-Start waehrend Entladen ausgeblendet");
  });
  await step("Manuelles Entladen beenden: Popup + Kachel kehren zurueck", async () => {
    await click('dialog.det [data-act="ctl-manual-dstop"]');
    await waitFor(`${btnText("ctl-manual-dstart")}.includes('starten')`, 8000, "Popup zeigt 'Entladen starten'");
    await waitFor(`${tag(0)}==='Inaktiv'`, 20000, "Kachel wieder Inaktiv");
  });
  await step("Manuelles Entladen bei erreichter minSoc: Popup meldet den Grund statt still zurueckzuspringen", async () => {
    await api("/api/device/control", { index: 0, minSoc: 75 });                 // Geraet a steht bei ~60 % -> unter minSoc
    await waitFor(`${btnText("ctl-manual-dstart")}.includes('starten')`, 8000, "Popup aktuell");
    await ev(`${R}.querySelector('dialog.det .ctl-wd').value='300'`);
    await click('dialog.det [data-act="ctl-manual-dstart"]');
    await waitFor(`/nicht möglich|nicht moeglich/i.test((${R}.querySelector('dialog.det .ctl-msg')||{}).textContent||'')`, 6000, "Fehlermeldung im Popup");
    eq((await state()).devices[0].manualDischargeW, 0, "nichts gestartet");
    await api("/api/device/control", { index: 0, minSoc: 10 });
  });
  await step("Manuelles Entladen wird waehrend des Betriebs beendet (minSoc steigt): Hinweis im Popup", async () => {
    await waitFor(`${btnText("ctl-manual-dstart")}.includes('starten')`, 8000, "Popup aktuell");
    await ev(`${R}.querySelector('dialog.det .ctl-wd').value='300'`);
    await click('dialog.det [data-act="ctl-manual-dstart"]');
    await waitFor(`${btnText("ctl-manual-dstop")}.includes('beenden')`, 8000, "Entladen laeuft");
    await api("/api/device/control", { index: 0, minSoc: 75 });
    await waitFor(`/automatisch beendet/.test((${R}.querySelector('dialog.det .ctl-note')||{}).textContent||'')`, 15000, "Hinweis 'automatisch beendet' im Popup");
    await waitFor(`${btnText("ctl-manual-dstart")}.includes('starten')`, 8000, "Button wieder 'starten'");
    await api("/api/device/control", { index: 0, minSoc: 10 });
  });
  await step("Nimmt an Steuerung teil: Zwei-Klick-Bestaetigung, API, Popup, Kachel-Abzeichen live", async () => {
    await click('dialog.det [data-act="ctl-participate"]');
    await waitFor(`${btnText("ctl-participate")}.includes('Sicher')`, 3000, "Bestaetigungsabfrage");
    await click('dialog.det [data-act="ctl-participate"]');
    await waitFor(`${btnText("ctl-participate")}.includes('genommen')`, 8000, "Popup: aus der Steuerung genommen");
    eq((await state()).devices[0].participates, false, "API participates");
    await waitFor(hasBadge(0), 8000, "Kachel zeigt Abzeichen 'nimmt nicht teil' (ohne Seiten-Reload)");
    await waitFor(`${tag(0)}==='Nur Anzeige'`, 8000, "Kachel zeigt 'Nur Anzeige'");
    await waitFor(`${R}.querySelector('.node.bat[data-k="bat0"]').classList.contains('nopart') && ${R}.querySelector('.node.bat[data-k="bat0"]').style.getPropertyValue('--c')==='var(--np)'`, 4000, "Kachel ist lila (nopart)");
  });
  await step("Wieder teilnehmen: Abzeichen verschwindet live", async () => {
    await click('dialog.det [data-act="ctl-participate"]');
    await waitFor(`${btnText("ctl-participate")}.includes('Nimmt an')`, 8000, "Popup: nimmt teil");
    eq((await state()).devices[0].participates, true, "API participates");
    await waitFor(`!(${hasBadge(0)})`, 8000, "Abzeichen weg (ohne Seiten-Reload)");
  });
  await step("Entladen erlauben / Netzladen erlauben: Popup-Label folgt der API", async () => {
    await click('dialog.det [data-act="ctl-discharge"]');
    await waitFor(`${btnText("ctl-discharge")}.includes('gesperrt')`, 8000, "Entladen gesperrt");
    eq((await state()).devices[0].dischargeAllowed, false, "API dischargeAllowed");
    await click('dialog.det [data-act="ctl-discharge"]'); await waitFor(`${btnText("ctl-discharge")}.includes('erlaubt')`, 8000, "Entladen erlaubt");
    await click('dialog.det [data-act="ctl-reverse"]');
    await waitFor(`${btnText("ctl-reverse")}.includes('gesperrt')`, 8000, "Netzladen gesperrt");
    await click('dialog.det [data-act="ctl-reverse"]'); await waitFor(`${btnText("ctl-reverse")}.includes('erlaubt')`, 8000, "Netzladen erlaubt");
  });
  await step("Popup bleibt aktuell, wenn der Zustand von ausserhalb geaendert wird", async () => {
    await api("/api/device/control", { index: 0, dischargeAllowed: false });
    await waitFor(`${btnText("ctl-discharge")}.includes('gesperrt')`, 10000, "Popup uebernimmt externe Aenderung");
    await api("/api/device/control", { index: 0, dischargeAllowed: true });
    await waitFor(`${btnText("ctl-discharge")}.includes('erlaubt')`, 10000, "Popup uebernimmt externe Rueckaenderung");
  });
  await step("Popup schliessen (Escape)", async () => { await ev(`${dlg()}.close&&${dlg()}.close()`); await waitFor(`!${dlg()}.open`, 3000, "Popup zu"); });
  await step("Gerät offline -> Kachel 'Offline', danach wieder erreichbar", async () => {
    stopDev(env.devs[1]);
    await waitFor(`${tag(1)}==='Offline'`, 45000, "Kachel 1 Offline");
    env.devs[1].online = true;
    await waitFor(`${tag(1)}!=='Offline'`, 30000, "Kachel 1 wieder da");
  });
  const slide = (sel, v) => ev(`(()=>{const e=${R}.querySelector(${JSON.stringify(sel)});if(!e)return false;e.value=${JSON.stringify(String(v))};e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await step("minSoc-Schieberegler: wird nach 5 s uebernommen, API + Popup + Kachel folgen", async () => {
    await click('.node.bat[data-k="bat0"]');
    await waitFor(`${dlg()}.open===true && !!${R}.querySelector('dialog.det .ctl-soc-r')`, 8000, "Popup offen");
    await slide('dialog.det .ctl-soc-r', 30);
    await waitFor(`/wird in/.test((${R}.querySelector('dialog.det .ctl-soc-hint')||{}).textContent||'')`, 4000, "Hinweis 'wird in n s uebernommen'");
    await waitFor(`/uebernommen|übernommen\\./.test((${R}.querySelector('dialog.det .ctl-soc-hint')||{}).textContent||'')`, 12000, "Hinweis 'uebernommen'");
    eq((await state()).devices[0].minSoc, 30, "API minSoc");
    eq(await ev(`${R}.querySelector('dialog.det .ctl-soc-v').textContent.trim()`), "30 %", "Popup-Wert");
    await waitFor(`${R}.querySelector('.node.bat[data-k="bat0"] .soc-low').style.width==='30%'`, 6000, "Kachel: minSoc-Markierung 30 %");
    await api("/api/device/control", { index: 0, minSoc: 10 });
  });
  await step("Weitere Popups (Solar, Netz, Haus) oeffnen und schliessen ohne Fehler", async () => {
    for (const k of ["pv", "grid"]) {
      await ev(`${dlg()}.close&&${dlg()}.close()`);
      const ok = await click(`.node[data-k="${k}"]`);
      if (!ok) throw new Error("Kachel " + k + " nicht gefunden");
      await waitFor(`${dlg()}.open===true && (${R}.querySelector('dialog.det .det-b')||{}).textContent.length>20`, 6000, "Popup " + k);
    }
    const hub = await click('.hub-wrap .hub');
    await ev(`${dlg()}.close&&${dlg()}.close()`);
  });
  await step("Kachel: Klick auf die SoC-Leiste wechselt zwischen Ladestand und Min./Max.-Zellspannung (und zurueck)", async () => {
    await ev(`${dlg()}.close&&${dlg()}.close()`);
    const tile = (i) => `${R}.querySelector('.node.bat[data-k="bat${i}"]')`;
    const txt = (i) => ev(`(()=>{const n=${tile(i)};return JSON.stringify({volt:n.classList.contains('volt'),l1:n.querySelector('.soc-lbl').textContent,v1:n.querySelector('.soc-txt').textContent,l2:n.querySelector('.avail-lbl').textContent,v2:n.querySelector('.avail-kwh').textContent,band:n.querySelector('.volt-band').style.width,fill:getComputedStyle(n.querySelector('.soc-fill')).display,bandDisp:getComputedStyle(n.querySelector('.volt-band')).display,open:${dlg()}.open})})()`).then((x) => JSON.parse(x));
    let t0 = await txt(0);
    eq(t0.volt, false, "Startansicht: Ladestand");
    eq(t0.l1, "Ladestand", "Beschriftung 1 (Ladestand)");
    await click('.node.bat[data-k="bat0"] .soc');
    let t1 = null;
    await waitFor(`(()=>{const n=${tile(0)};return n.classList.contains('volt')&&/V$/.test(n.querySelector('.soc-txt').textContent)})()`, 8000, "Zellspannung-Ansicht Kachel 0");
    t1 = await txt(0);
    eq(t1.l1, "Min.\u00a0Volt", "Beschriftung 1 (Zellspannung)");
    eq(t1.l2, "Max.\u00a0Volt", "Beschriftung 2 (Zellspannung)");
    eq(t1.v1, "3,18\u00a0V", "kleinste Zellspannung ueber beide Packs");
    eq(t1.v2, "3,30\u00a0V", "groesste Zellspannung ueber beide Packs");
    eq(t1.fill, "none", "SoC-Fuellung in Zellspannungs-Ansicht ausgeblendet");
    eq(t1.bandDisp, "block", "Spannungsband sichtbar");
    if (!(parseFloat(t1.band) > 1)) throw new Error("Spannungsband ohne Breite: " + t1.band);
    eq(t1.open, false, "Klick auf die Leiste oeffnet kein Popup");
    // Kachel 1 ohne Packs bleibt unberuehrt, zeigt in der Ansicht aber '–'
    eq((await txt(1)).volt, false, "Kachel 1 unveraendert");
    await click('.node.bat[data-k="bat1"] .soc-row');
    await waitFor(`${tile(1)}.classList.contains('volt')`, 4000, "Kachel 1 Zellspannung (Klick auf Zeile)");
    const t2 = await txt(1);
    eq(t2.v1, "–", "ohne Pack-Daten: Min. '–'"); eq(t2.v2, "–", "ohne Pack-Daten: Max. '–'");
    // zurueck
    await click('.node.bat[data-k="bat0"] .soc');
    await waitFor(`(()=>{const n=${tile(0)};return !n.classList.contains('volt')&&/%$/.test(n.querySelector('.soc-txt').textContent)})()`, 4000, "Ladestand-Ansicht Kachel 0");
    const t3 = await txt(0);
    eq(t3.l1, "Ladestand", "zurueck: Beschriftung 1"); eq(t3.l2, "verfügbar", "zurueck: Beschriftung 2");
    eq(t3.fill, "block", "zurueck: SoC-Fuellung sichtbar");
    await click('.node.bat[data-k="bat1"] .soc');
    // Kein blaues Feld beim Tippen: Tipp-Hervorhebung aus und Text nicht markierbar
    const sty = JSON.parse(await ev(`(()=>{const n=${tile(0)};const g=(e)=>{const c=getComputedStyle(e);return {tap:c.webkitTapHighlightColor,sel:c.userSelect||c.webkitUserSelect};};return JSON.stringify({node:g(n),soc:g(n.querySelector('.soc')),row:g(n.querySelector('.soc-row')),avail:g(n.querySelector('.avail'))})})()`));
    for (const k of ["node", "soc", "row"]) eq(sty[k].tap, "rgba(0, 0, 0, 0)", "Tipp-Hervorhebung aus (" + k + ")");
    const mid = JSON.parse(await ev(`(()=>{const g=(e)=>{const c=getComputedStyle(e);return {tap:c.webkitTapHighlightColor,sel:c.userSelect||c.webkitUserSelect};};return JSON.stringify({core:g(${R}.querySelector('.core')),hub:g(${R}.querySelector('.hub')),solar:g(${R}.querySelector('.node.pv')||${R}.querySelector('.node'))})})()`));
    for (const k of ["core", "hub", "solar"]) { eq(mid[k].tap, "rgba(0, 0, 0, 0)", "Tipp-Hervorhebung aus (Mitte/" + k + ")"); eq(mid[k].sel, "none", "Text nicht markierbar (Mitte/" + k + ")"); }
    for (const k of ["soc", "row", "avail"]) eq(sty[k].sel, "none", "Text nicht markierbar (" + k + ")");
    // Layout: die Zellspannungs-Ansicht darf nie hoeher sein als der Ladestand (Zeilen duerfen nicht umbrechen) - Desktop und Handy
    for (const w of [1280, 390, 320]) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
      await sleep(600);
      const heights = [];
      for (const on of [false, true]) {
        await ev(`(()=>{const n=${tile(0)};if(n.classList.contains('volt')!==${on}) n.querySelector('.soc').click()})()`);
        await sleep(400);
        heights.push(await ev(`Math.round(${tile(0)}.getBoundingClientRect().height)`));
      }
      if (heights[1] > heights[0] + 1) throw new Error("Kachel wird in der Zellspannungs-Ansicht hoeher (Zeile bricht um) bei " + w + " px: " + heights.join(" -> ") + " | " + await ev(`(()=>{const n=${tile(0)};return [...n.children].map(c=>c.className+':'+Math.round(c.getBoundingClientRect().height)+':'+c.textContent.trim().slice(0,30)).join(' / ')})()`));
    }
    await ev(`(()=>{const n=${tile(0)};if(n.classList.contains('volt')) n.querySelector('.soc').click()})()`);
    await send("Emulation.clearDeviceMetricsOverride");
    await ev(`${dlg()}.close&&${dlg()}.close()`);
  });
  await step("Sollwert-Regler (Netz-Popup): wird nach 5 s uebernommen", async () => {
    await click('.node[data-k="grid"]');
    await waitFor(`!!${R}.querySelector('dialog.det .ctl-soc-sp')`, 6000, "Sollwert-Regler sichtbar");
    await slide('dialog.det .ctl-soc-sp', 50);
    try { await waitFor(`/übernommen\\./.test((${R}.querySelector('dialog.det .ctl-soc-hint')||{}).textContent||'')`, 12000, "Sollwert uebernommen"); }
    catch (e) { throw new Error(e.message + " | Hinweis=" + JSON.stringify(await ev(`(${R}.querySelector('dialog.det .ctl-soc-hint')||{}).textContent`)) + " | API setpoint=" + (await state()).setpoint + " | JS-Fehler=" + JSON.stringify(pageErrors.slice(-2)) + " | Seite=" + (await ev(`(()=>{const z=document.querySelector('zo-flow');return JSON.stringify({sp:!!z._spTimer,soc:!!z._socTimer,k:z._detailK,open:z.shadowRoot.querySelector('dialog.det').open,vis:document.visibilityState,hint:(z.shadowRoot.querySelector('dialog.det .ctl-soc-hint')||{}).textContent})})()`))); }
    eq((await state()).setpoint, 50, "API Sollwert");
    await api("/api/regulation/setpoint", { setpoint: 0 });
    await ev(`${dlg()}.close&&${dlg()}.close()`);
  });
  await step("Seite neu laden: Zustand bleibt konsistent (Abzeichen/Tags)", async () => {
    await api("/api/device/control", { index: 1, participates: false });
    await send("Page.reload");
    await waitFor(`!!${R} && ${R}.querySelectorAll('.node.bat').length===2 && ${hasBadge(1)} && !(${hasBadge(0)})`, 20000, "Abzeichen nach Reload nur an Kachel 1");
    await api("/api/device/control", { index: 1, participates: true });
  });
  await step("Keine JavaScript-Fehler im Dashboard", async () => { if (pageErrors.length) throw new Error(pageErrors.slice(0, 3).join(" | ")); });
}


// ---------------- Konfigurator ----------------
const diff = (a, b, p = "", out = []) => {
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a)) { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], p ? p + "." + k : k, out); }
  else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) a.forEach((x, i) => diff(x, b[i], p + "[" + i + "]", out));
  else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${p}: gespeichert=${JSON.stringify(a)} -> Formular=${JSON.stringify(b)}`);
  return out;
};
const cfgApi = async () => (await api("/api/config")).config;
const setv = (id, v) => ev(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e)return false;if(e.type==='checkbox')e.checked=${JSON.stringify(v)};else e.value=${JSON.stringify(String(v))};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
const saveCfg = async () => { await ev(`save()`); await sleep(600); await waitFor(`!document.getElementById('btnSave').disabled`, 8000, "Speichern fertig"); };
async function mainSetup() {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://127.0.0.1:${APP}/api/state`)).ok) break; } catch {} await sleep(250); }
  await cdpConnect();
  await send("Page.navigate", { url: `http://127.0.0.1:${APP}/setup.html` });
  await waitFor(`typeof collectForm==='function' && typeof CFG!=='undefined' && CFG && document.querySelectorAll('#devList .dev').length===2`, 20000, "Konfigurator geladen (2 Geraete)");
  if (await ev(`MODE==='wizard'`)) { await ev(`MODE='settings';applyMode()`); }

  await step("Rundlauf: Config laden -> Formular -> zusammenbauen ergibt dieselbe Config (kein stiller Datenverlust)", async () => {
    const orig = await cfgApi();
    const form = await ev(`JSON.parse(JSON.stringify(collectForm()))`);
    const d = diff(orig, form).filter((l) => !/^(ui\.|broker\.password|localBroker|calib\.devices)/.test(l));
    if (d.length) throw new Error(d.length + " Abweichung(en): " + d.slice(0, 6).join(" | "));
  });
  await step("Speichern ohne Aenderung laesst die Config unveraendert", async () => {
    const before = await cfgApi(); await saveCfg(); const after = await cfgApi();
    const d = diff(before, after).filter((l) => !/^calib\.devices/.test(l)); if (d.length) throw new Error(d.slice(0, 5).join(" | "));
  });
  await step("Geraetefelder: Name, minSoc, maxSoc, Leistung, Kapazitaet werden gespeichert", async () => {
    await ev(`(()=>{const r=document.querySelectorAll('#devList .dev')[0];const set=(n,v)=>{const e=r.querySelector('[data-f="'+n+'"]');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};set('label','Neu A');set('minSoc','25');set('maxSoc','90');set('maxOutput','700');set('maxInputPower','900');set('capacityKwh','3.5')})()`);
    await saveCfg(); const c = (await cfgApi()).devices[0];
    eq(c.label, "Neu A", "label"); eq(c.minSoc, 25, "minSoc"); eq(c.maxSoc, 90, "maxSoc"); eq(c.maxOutput, 700, "maxOutput"); eq(c.maxInputPower, 900, "maxInputPower"); eq(c.capacityKwh, 3.5, "capacityKwh");
    await waitFor(`document.querySelectorAll('#devList .dev')[0].querySelector('[data-f="label"]').value==='Neu A'`, 5000, "Formular zeigt gespeicherten Namen");
  });
  await step("Akku-Auswahl je Geraet (Automatisch / vorhanden / kein Akku) wird gespeichert", async () => {
    const pick = (i, v) => ev(`(()=>{const e=document.querySelectorAll('#devList .dev')[${i}].querySelector('[data-f="battery"]');e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await pick(0, "no"); await pick(1, ""); await saveCfg(); let c = await cfgApi();
    eq(c.devices[0].battery, false, "Geraet 0: kein Akku"); eq("battery" in c.devices[1], false, "Geraet 1: automatisch (Feld entfernt)");
    await pick(0, "yes"); await pick(1, "no"); await saveCfg(); c = await cfgApi();
    eq(c.devices[0].battery, true, "Geraet 0: Akku"); eq(c.devices[1].battery, false, "Geraet 1: kein Akku");
    await pick(0, ""); await saveCfg();
  });
  await step("Regelung: Hysterese, Daempfung, Sollwert, Intervall, Modus-Schalter werden gespeichert", async () => {
    await setv("reg-hysteresis", 15); await setv("reg-damping", 0.7); await setv("reg-setpoint", 20); await setv("reg-interval", 3000); await setv("reg-jumpboth", true); await setv("reg-idle", false);
    await saveCfg(); const r = (await cfgApi()).regulation;
    eq(r.hysteresis, 15, "hysteresis"); eq(r.dampingFactor, 0.7, "dampingFactor"); eq(r.setpoint, 20, "setpoint"); eq(r.intervalMs, 3000, "intervalMs"); eq(r.jumpBothWays, true, "jumpBothWays"); eq(r.idleSkip.enabled, false, "idleSkip.enabled");
    await setv("reg-hysteresis", 12); await setv("reg-damping", 0.65); await setv("reg-setpoint", 0); await setv("reg-interval", 2000); await setv("reg-jumpboth", false); await setv("reg-idle", true); await saveCfg();
  });
  await step("Standardwerte-Button: erst Rueckfrage, nach zweitem Klick werden die Werte gesetzt", async () => {
    await setv("reg-hysteresis", 33);
    await ev(`document.getElementById('regReset').click()`);
    eq(await ev(`document.getElementById('reg-hysteresis').value`), "33", "erster Klick aendert nichts");
    eq(await ev(`document.getElementById('regReset').textContent.includes('Sicher')`), true, "Rueckfrage sichtbar");
    await ev(`document.getElementById('regReset').click()`);
    eq(await ev(`document.getElementById('reg-hysteresis').value`), "12", "zweiter Klick setzt Standard");
    eq(await ev(`!document.querySelector('#sec5 > h2 #regReset')`), true, "Button nicht mehr in der Ueberschrift");
  });
  await step("Gerätesicherheit: Schwellen + Schalter werden gespeichert", async () => {
    await setv("sf-enabled", false); await setv("sf-block", 2.8); await setv("sf-release", 3.2);
    await saveCfg(); const f = (await cfgApi()).safety; eq(f.enabled, false, "enabled"); eq(f.blockBelow, 2.8, "blockBelow"); eq(f.releaseAbove, 3.2, "releaseAbove");
    await setv("sf-enabled", true); await setv("sf-block", 2.9); await setv("sf-release", 3.1); await saveCfg();
  });
  await step("Benachrichtigungen/Watchdog: Schalter + Werte werden gespeichert", async () => {
    await setv("wd-daily", false); await setv("wd-n-offline", false); await setv("wd-offlinemin", 17); await setv("wd-time", "07:30"); await setv("wd-evening", true);
    await saveCfg(); const w = (await cfgApi()).watchdog;
    eq(w.dailySummary, false, "dailySummary"); eq(w.notify.offline, false, "notify.offline"); eq(w.offlineAlarmMin, 17, "offlineAlarmMin"); eq(w.dailySummaryTime, "07:30", "Zeit"); eq(w.eveningReport, true, "eveningReport");
    await setv("wd-daily", true); await setv("wd-n-offline", true); await setv("wd-offlinemin", 10); await setv("wd-time", "08:00"); await setv("wd-evening", false); await saveCfg();
  });
  await step("Auto-Kalibrierung: Schalter, Startzeit und je Geraet (an, Tage) werden gespeichert", async () => {
    await setv("cal-enabled", true); await setv("cal-start", "02:30"); await setv("cal-sun", true); await setv("cal-serial", true);
    await ev(`(()=>{const r=document.querySelector('#calList .calrow[data-cid="a"]');const c=r.querySelector('[data-cl="on"]');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}));const d=r.querySelector('[data-cl="days"]');d.value='7';d.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await saveCfg(); const k = (await cfgApi()).calib;
    eq(k.enabled, true, "enabled"); eq(k.start, "02:30", "start"); eq(k.sun, true, "sun"); eq(k.serial, true, "serial");
    const a = k.devices.find((x) => x.id === "a"); eq(a && a.on, true, "Geraet a an"); eq(a && a.days, 7, "Geraet a Tage");
    await waitFor(`document.querySelector('#calList .calrow[data-cid="a"] [data-cl="on"]').checked===true`, 5000, "Formular zeigt Kalibrierung an");
    await setv("cal-enabled", false); await ev(`document.querySelector('#calList .calrow[data-cid="a"] [data-cl="on"]').checked=false`); await saveCfg();
  });
  await step("Kaelte-Weckruf: Schalter, Leistung, Stunden, Geraeteauswahl werden gespeichert", async () => {
    await setv("ck-enabled", true); await setv("ck-power", 80); await setv("ck-hours", 3);
    await ev(`(()=>{const c=document.querySelector('#ckList input[data-ck]');if(c){c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))}})()`);
    await saveCfg(); const k = (await cfgApi()).coldKick;
    eq(k.enabled, true, "enabled"); eq(k.inputLimit, 80, "inputLimit"); eq(k.maxHours, 3, "maxHours"); eq(k.devices.length, 1, "1 Geraet ausgewaehlt");
    await setv("ck-enabled", false); await ev(`document.querySelectorAll('#ckList input[data-ck]').forEach((c)=>{c.checked=false})`); await saveCfg();
  });
  await step("Prognose + monatliche minSoc-Werte werden gespeichert", async () => {
    await setv("fc-kwp", 9.1); await setv("fc-tilt", 10); await setv("fc-azimuth", 5); await setv("fc-interval", 90);
    await setv("ms-enabled", true);
    await ev(`(()=>{const e=document.querySelector('#msGrid input[data-ms="0"]');e.value='40';e.dispatchEvent(new Event('input',{bubbles:true}));const f=document.querySelector('#msGrid input[data-ms="6"]');f.value='15';})()`);
    await saveCfg(); const c = await cfgApi();
    eq(c.forecast.kwp, 9.1, "kwp"); eq(c.forecast.tilt, 10, "tilt"); eq(c.forecast.azimuth, 5, "azimuth"); eq(c.forecast.intervalMin, 90, "intervalMin");
    eq(c.schedule.minSoc.enabled, true, "minSoc enabled"); eq(c.schedule.minSoc.values[0], 40, "Januar-minSoc");
    await setv("ms-enabled", false); await ev(`document.querySelector('#msGrid input[data-ms="0"]').value='15'`); await saveCfg();
  });
  await step("Zendure-Cloud: Schalter + apptoken werden gespeichert (Token maskiert), Status folgt", async () => {
    await waitFor(`/Cloud ist aus/.test(document.getElementById('cloudConnState').textContent)`, 8000, "Status 'Cloud ist aus'");
    await setv("cloud-enabled", true); await setv("cloud-apptoken", "dG9rZW4uZXhhbXBsZQ==");
    await saveCfg(); let c = await cfgApi();
    eq(c.cloud.enabled, true, "enabled"); eq(c.cloud.apptoken, "***", "apptoken in der API maskiert");
    await waitFor(`document.getElementById('cloud-apptoken').value==='***'`, 5000, "Formular zeigt maskierten Token");
    await waitFor(`/noch kein Gerät steht auf/.test(document.getElementById('cloudConnState').textContent)`, 12000, "Status: kein Cloud-Geraet");
    await saveCfg();                                                         // erneutes Speichern mit '***' darf den Token nicht loeschen
    eq((await cfgApi()).cloud.apptoken, "***", "Token nach erneutem Speichern noch da");
    await setv("cloud-enabled", false); await saveCfg();
  });
  await step("Verbindung je Geraet: HTTP-Geraet auf Zendure-Cloud stellen (IDs per IP aus der Cloud), zurueck auf HTTP; unbekannte IP -> Auswahl faellt zurueck", async () => {
    const TOKEN = Buffer.from(`http://127.0.0.1:${API_PORT}.KEY123`).toString("base64");
    await setv("cloud-enabled", true); await setv("cloud-apptoken", TOKEN); await saveCfg();
    const pickConn = (i, v) => ev(`(()=>{const e=document.querySelectorAll('#devList .dev')[${i}].querySelector('[data-f="conn"]');e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const connOf = (i) => `document.querySelectorAll('#devList .dev')[${i}].querySelector('[data-f="conn"]').value`;
    await pickConn(0, "cloud");
    await waitFor(`${connOf(0)}==='cloud' && document.querySelectorAll('#devList .dev')[0].querySelector('[data-f="prodkey"]').value==='prodA'`, 8000, "Geraet 0 steht auf Cloud, IDs aus der Cloud uebernommen");
    await saveCfg(); let d = (await cfgApi()).devices[0];
    eq(d.transport, "mqtt", "transport"); eq(d.via, "cloud", "via"); eq(d.prodkey, "prodA", "prodkey"); eq(d.deviceId, "devA", "deviceId"); eq(d.sn, "SNA-CLOUD", "sn"); eq(d.ip, `127.0.0.1:${env.devs[0].port}`, "IP bleibt erhalten");
    eq((await state()).cloud.devices, 1, "Status: 1 Cloud-Geraet");
    await pickConn(0, "http");
    await waitFor(`${connOf(0)}==='http' && !!document.querySelectorAll('#devList .dev')[0].querySelector('[data-f="ip"]')`, 5000, "wieder HTTP mit IP-Feld");
    await saveCfg(); d = (await cfgApi()).devices[0];
    eq(d.transport, undefined, "wieder HTTP"); eq(d.via, undefined, "via weg"); eq(d.ip, `127.0.0.1:${env.devs[0].port}`, "IP");
    // Geraet 1 ist in der Cloud-Liste nicht enthalten -> Auswahl wird zurueckgesetzt, Meldung erscheint
    await pickConn(1, "cloud");
    await waitFor(`${connOf(1)}==='http'`, 6000, "Auswahl faellt auf HTTP zurueck");
    await waitFor(`/nicht geändert/.test((document.getElementById('toast')||{}).textContent||'')`, 4000, "Meldung 'Verbindung nicht geaendert'");
    eq((await cfgApi()).devices[1].transport, undefined, "Geraet 1 unveraendert");
    await setv("cloud-enabled", false); await saveCfg();
  });
  await step("Geraet hinzufuegen und entfernen", async () => {
    await ev(`addDevice()`); await waitFor(`document.querySelectorAll('#devList .dev').length===3`, 4000, "3 Geraete im Formular");
    await saveCfg(); eq((await cfgApi()).devices.length, 3, "gespeichert: 3 Geraete");
    await ev(`removeDevice(2)`); await waitFor(`document.querySelectorAll('#devList .dev').length===2`, 4000, "wieder 2 im Formular");
    await saveCfg(); eq((await cfgApi()).devices.length, 2, "gespeichert: 2 Geraete");
  });
  await step("Zeitplan: Fenster anlegen, speichern, entfernen", async () => {
    await setv("sched-enabled", true); await ev(`addWindow()`);
    await waitFor(`document.querySelectorAll('#schedList .dev').length===1`, 4000, "Fensterzeile");
    await saveCfg(); let sc = (await cfgApi()).schedule; eq(sc.enabled, true, "enabled"); eq(sc.windows.length, 1, "Fenster gespeichert");
    await ev(`removeWindow(0)`); await setv("sched-enabled", false); await saveCfg(); sc = (await cfgApi()).schedule; eq(sc.windows.length, 0, "Fenster entfernt");
  });
  await step("Netzmessung 'Testen' und Geraet 'Testen' melden Erfolg", async () => {
    await ev(`testGrid()`); await waitFor(`/W|ok|Netz/i.test(document.getElementById('gridTest').textContent) && !/Fehler/.test(document.getElementById('gridTest').textContent)`, 8000, "Netz-Test ok");
    await ev(`testDevice(0)`); await waitFor(`(()=>{const m=[...document.querySelectorAll('#devList .dev')[0].querySelectorAll('.msg')];return m.length&&m.some(x=>x.textContent.trim().length>2&&!/Fehler/.test(x.textContent))})()`, 8000, "Geraete-Test ok");
  });
  await step("Geraet offline: 'Testen' meldet einen Fehler (keine stille Erfolgsmeldung)", async () => {
    env.devs[1].online = false;
    await ev(`testDevice(1)`); await waitFor(`(()=>{const m=[...document.querySelectorAll('#devList .dev')[1].querySelectorAll('.msg')];return m.some(x=>/Fehler/.test(x.textContent))})()`, 15000, "Fehlermeldung");
    env.devs[1].online = true;
  });
  await step("DryRun-Schalter: API + Anzeige folgen", async () => {
    await ev(`toggleDryRun()`); await waitFor(`document.getElementById('modeBadge').textContent==='DRYRUN'`, 6000, "Badge DRYRUN"); eq((await state()).dryRun, true, "API dryRun");
    await ev(`toggleDryRun()`); await waitFor(`document.getElementById('modeBadge').textContent==='ON'`, 6000, "Badge ON"); eq((await state()).dryRun, false, "API dryRun");
  });
  await step("Ungueltige Werte werden begrenzt, nicht blind uebernommen", async () => {
    await ev(`(()=>{const r=document.querySelectorAll('#devList .dev')[0];const set=(n,v)=>{const e=r.querySelector('[data-f="'+n+'"]');e.value=v;};set('minSoc','90');set('maxSoc','20')})()`);
    await setv("reg-hysteresis", 999); await setv("reg-damping", 5);
    await saveCfg(); const c = await cfgApi();
    if (!(c.devices[0].maxSoc >= c.devices[0].minSoc + 5)) throw new Error("maxSoc " + c.devices[0].maxSoc + " < minSoc+5 (" + c.devices[0].minSoc + ")");
    if (!(c.regulation.hysteresis <= 40 && c.regulation.dampingFactor <= 0.8)) throw new Error("Regelwerte nicht begrenzt: hysteresis=" + c.regulation.hysteresis + " damping=" + c.regulation.dampingFactor);
  });
  await step("Zendure-Konto-Zaehler (nur Android): Option nur mit Plattform-Flag sichtbar; Passwort wird maskiert und beim Speichern behalten", async () => {
    const hidden = await ev(`document.getElementById('grid-opt-acct').hidden`);
    if (!hidden) throw new Error("Option ohne Android-Flag sichtbar");
    const orig = await cfgApi();
    const put = (g) => ev(`fetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({config:Object.assign(${JSON.stringify(orig)},{grid:${JSON.stringify(g)}})})}).then(r=>r.json()).then(j=>JSON.stringify(j.config.grid))`);
    const r1 = JSON.parse(await put({ type: "zendure_account", account: "x@y.de", password: "geheim123", invert: false }));
    if (r1.type !== "zendure_account" || r1.password !== "***" || r1.account !== "x@y.de") throw new Error("Maskierung/Normalisierung: " + JSON.stringify(r1));
    const r2 = JSON.parse(await put({ type: "zendure_account", account: "x@y.de", password: "***", invert: true }));
    if (r2.password !== "***" || r2.invert !== true) throw new Error("Passwort nicht behalten: " + JSON.stringify(r2));
    const t = await ev(`fetch('/api/test/grid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grid:{type:'zendure_account',account:'x@y.de',password:'***',invert:false}})}).then(r=>r.json())`);
    if (t.ok || !/nur in der Android-App/.test(t.error || "")) throw new Error("Test ausserhalb Android muss ablehnen: " + JSON.stringify(t));
    const r3 = JSON.parse(await put({ type: "shelly_cloud", server: "srv.shelly.cloud", authKey: "geheimKEY", deviceId: "abc", emId: 0, invert: false }));
    if (r3.type !== "shelly_cloud" || r3.authKey !== "***" || r3.server !== "srv.shelly.cloud") throw new Error("Shelly-Cloud Maskierung: " + JSON.stringify(r3));
    const r4 = JSON.parse(await put({ type: "shelly_cloud", server: "srv.shelly.cloud", authKey: "***", deviceId: "abc", emId: 0, invert: true }));
    if (r4.authKey !== "***" || r4.invert !== true) throw new Error("Shelly-Cloud Schluessel nicht behalten: " + JSON.stringify(r4));
    const t2 = await ev(`fetch('/api/test/grid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grid:{type:'shelly_cloud',server:'x',authKey:'***',deviceId:'a',emId:0,invert:false}})}).then(r=>r.json())`);
    if (t2.ok || !/nur in der Android-App/.test(t2.error || "")) throw new Error("Shelly-Cloud ausserhalb Android muss ablehnen: " + JSON.stringify(t2));
    if (!(await ev(`document.getElementById('grid-opt-scloud').hidden`))) throw new Error("Shelly-Cloud-Option ohne Android sichtbar");
    await put(orig.grid);
    await ev(`load()`);
  });

  await step("Keine JavaScript-Fehler im Konfigurator", async () => { if (pageErrors.length) throw new Error(pageErrors.slice(0, 3).join(" | ")); });
}

let code = 0;
try { await (SETUP ? mainSetup() : main()); } catch (e) { console.log("ABBRUCH: " + (e.message || e)); code = 2; }
finally {
  console.log(`\nErgebnis: ${PASSES} OK, ${FAILS} FAIL`);
  clearInterval(soctimer); try { ws?.close(); } catch {}
  const chromeGone = new Promise((r) => { chrome.once("exit", r); setTimeout(r, 4000); });
  chrome.kill(); app.kill(); gridSrv.close(); ctlSrv.close(); apiSrv?.close(); env.devs.forEach((d) => d.srv?.close());
  if (process.env.E2E_LOG) console.log(appLog.split("\n").slice(-25).join("\n"));
  await chromeGone; spawnSync("pkill", ["-f", `remote-debugging-port=${CDP}`]);
  await sleep(1500);   // Chromium-Unterprozesse beenden lassen, sonst ENOTEMPTY beim Aufraeumen
  for (const dir of [dataDir, udd]) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); } catch { /* Temp-Rest ist egal */ } }
  process.exit(code || (FAILS ? 1 : 0));
}
