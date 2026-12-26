#!/usr/bin/env node
// End-to-End-Test der Dashboard-Bedienung: eigene zen-one-Instanz + 2 Fake-Geraete (reagieren auf Writes) + echtes
// Chromium (headless, per DevTools-Protokoll). Prueft, ob Kacheln UND Popup nach jeder Aktion den neuen Zustand zeigen.
//   node tools/ui-e2e.mjs            (braucht chromium; Ports 8191, 9201-9204, 9333)
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
    if (req.method === "GET") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ sn: d.sn, properties: props(d) })); return; }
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
if (base.forecast) base.forecast.enabled = false;
if (base.schedule) base.schedule.enabled = false;
fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(base, null, 2));
const app = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "src/main.ts"], { cwd: ROOT, env: { ...process.env, ZENDURE_PORT: String(APP), ZENDURE_DATA_DIR: dataDir } });
let appLog = ""; app.stdout.on("data", (c) => (appLog += c)); app.stderr.on("data", (c) => (appLog += c));
const api = async (p, body) => { const r = await fetch(`http://127.0.0.1:${APP}${p}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}); return r.json(); };
const state = () => api("/api/state");

// ---------------- Chromium per CDP ----------------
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
  await step("Nimmt an Steuerung teil: Zwei-Klick-Bestaetigung, API, Popup, Kachel-Abzeichen live", async () => {
    await click('dialog.det [data-act="ctl-participate"]');
    await waitFor(`${btnText("ctl-participate")}.includes('Sicher')`, 3000, "Bestaetigungsabfrage");
    await click('dialog.det [data-act="ctl-participate"]');
    await waitFor(`${btnText("ctl-participate")}.includes('genommen')`, 8000, "Popup: aus der Steuerung genommen");
    eq((await state()).devices[0].participates, false, "API participates");
    await waitFor(hasBadge(0), 8000, "Kachel zeigt Abzeichen 'nimmt nicht teil' (ohne Seiten-Reload)");
    await waitFor(`${tag(0)}==='Nur Anzeige'`, 8000, "Kachel zeigt 'Nur Anzeige'");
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
  await step("Sollwert-Regler (Netz-Popup): wird nach 5 s uebernommen", async () => {
    await click('.node[data-k="grid"]');
    await waitFor(`!!${R}.querySelector('dialog.det .ctl-soc-sp')`, 6000, "Sollwert-Regler sichtbar");
    await slide('dialog.det .ctl-soc-sp', 50);
    await waitFor(`/übernommen\\./.test((${R}.querySelector('dialog.det .ctl-soc-hint')||{}).textContent||'')`, 12000, "Sollwert uebernommen");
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

let code = 0;
try { await main(); } catch (e) { console.log("ABBRUCH: " + (e.message || e)); code = 2; }
finally {
  console.log(`\nErgebnis: ${PASSES} OK, ${FAILS} FAIL`);
  clearInterval(soctimer); try { ws?.close(); } catch {}
  chrome.kill(); app.kill(); gridSrv.close(); ctlSrv.close(); env.devs.forEach((d) => d.srv?.close());
  if (process.env.E2E_LOG) console.log(appLog.split("\n").slice(-25).join("\n"));
  await sleep(1500);   // Chromium-Unterprozesse beenden lassen, sonst ENOTEMPTY beim Aufraeumen
  for (const dir of [dataDir, udd]) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); } catch { /* Temp-Rest ist egal */ } }
  process.exit(code || (FAILS ? 1 : 0));
}
