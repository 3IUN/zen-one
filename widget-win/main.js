'use strict';
// ZEN ONE Widget: zeigt das Dashboard einer laufenden ZEN-ONE-Instanz als rahmenloses, durchsichtig auslaufendes Fenster.
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, shell, nativeImage, globalShortcut, safeStorage, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// GPU-Beschleunigung ist Standard. Software-Darstellung (Tray) entlastet die GPU, schafft bei grossen Fenstern aber nur wenige Bilder pro Sekunde.
try {
  const early = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'));
  if (early.gpu === false) app.disableHardwareAcceleration();
} catch { /* Standard */ }

const MIN_W = 260, MIN_H = 200;
const DEFAULTS = { url: '', user: '', pass: '', x: null, y: null, width: 560, height: 420, opacity: 100, fade: 40, onTop: true, clickThrough: false, autostart: false, effects: 'voll', bgGlow: true, gpu: true, fps: 60 };
let cfg = { ...DEFAULTS };
let win = null, settingsWin = null, tray = null, fadeKey = null, retryTimer = null, quitting = false;

const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
function loadCfg() {
  try {
    const j = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
    cfg = { ...DEFAULTS, ...j };
    if (j.passEnc && safeStorage.isEncryptionAvailable()) {
      try { cfg.pass = safeStorage.decryptString(Buffer.from(j.passEnc, 'base64')); } catch { cfg.pass = ''; }
    }
    delete cfg.passEnc;
  } catch { /* erster Start */ }
}
function saveCfg() {
  const o = { ...cfg };
  delete o.pass;
  if (cfg.pass && safeStorage.isEncryptionAvailable()) o.passEnc = safeStorage.encryptString(cfg.pass).toString('base64');
  try {
    fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
    fs.writeFileSync(cfgFile(), JSON.stringify(o, null, 2));
  } catch (e) { console.error('config:', e.message); }
}

function normUrl(u) {
  let s = String(u || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  try { const x = new URL(s); return x.origin + '/'; } catch { return ''; }
}

function startBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const width = Math.max(MIN_W, Math.min(cfg.width, wa.width)), height = Math.max(MIN_H, Math.min(cfg.height, wa.height));
  let x = cfg.x, y = cfg.y;
  const ok = Number.isFinite(x) && Number.isFinite(y) && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return x + 60 > a.x && x + 60 < a.x + a.width && y + 40 > a.y && y + 40 < a.y + a.height;
  });
  if (!ok) { x = Math.round(wa.x + (wa.width - width) / 2); y = Math.round(wa.y + (wa.height - height) / 2); }
  return { x, y, width, height };
}

function fadeCss(px) {
  // Randverlauf: Deckkraft 0 am Rand, voll ab "px" Abstand (Maske auf dem body; html bleibt durchsichtig).
  // background-image statt nur transparent: sonst reicht der body-Hintergrund an die Leinwand durch und die Maske greift nicht
  const base = 'html{background-image:linear-gradient(transparent,transparent)!important;background-color:transparent!important;height:100%}body{min-height:100%;}';
  if (!px) return base;
  const f = px + 'px';
  return base + `body{-webkit-mask-image:linear-gradient(to right,transparent 0,#000 ${f},#000 calc(100% - ${f}),transparent 100%),linear-gradient(to bottom,transparent 0,#000 ${f},#000 calc(100% - ${f}),transparent 100%);-webkit-mask-composite:source-in;mask-composite:intersect;}`;
}
// Effekte (GPU-Last): voll = wie im Dash, ruhig = Ring/Puls/Sterne stehen still, aus = zusaetzlich kein Wetter
function applyEffects() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript('window.__zoBgOff = ' + (cfg.bgGlow === false ? 'true' : 'false') + ';window.__zoFx && window.__zoFx(' + JSON.stringify(cfg.effects) + ')').catch(() => {});
}
async function applyLook() {
  if (!win || win.isDestroyed()) return;
  try {
    if (fadeKey) { await win.webContents.removeInsertedCSS(fadeKey); fadeKey = null; }
    fadeKey = await win.webContents.insertCSS(fadeCss(cfg.fade));
  } catch { /* Seite wechselt gerade */ }
  try { win.setOpacity(Math.max(0.2, Math.min(1, cfg.opacity / 100))); } catch { /* egal */ }
  try { win.setAlwaysOnTop(!!cfg.onTop, 'floating'); } catch { /* egal */ }
  try { win.setIgnoreMouseEvents(!!cfg.clickThrough, { forward: true }); } catch { /* egal */ }
}

function dashUrl() { return cfg.url ? cfg.url + '?widget=1' : ''; }
function loadDash() {
  if (!win || win.isDestroyed()) return;
  clearTimeout(retryTimer);
  const u = dashUrl();
  if (!u) { win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: '', err: 'Noch keine Adresse eingetragen' } }); return; }
  win.loadURL(u).catch(() => { /* did-fail-load behandelt es */ });
}

function createWin() {
  const b = startBounds();
  win = new BrowserWindow({
    ...b, frame: false, transparent: true, hasShadow: false, resizable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, show: false, backgroundColor: '#00000000', title: 'ZEN ONE Widget',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => { win.show(); applyLook(); });
  win.webContents.on('dom-ready', () => { applyLook(); applyEffects(); });
  win.webContents.on('did-finish-load', () => { applyLook(); applyEffects(); });
  win.webContents.on('did-fail-load', (_e, code, desc, _u, isMain) => {
    if (!isMain || code === -3) return;
    win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: cfg.url, err: desc || String(code) } });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(loadDash, 5000);
  });
  // Nur das Dashboard selbst bleibt im Fenster; alles andere (Konfigurator, Links) oeffnet im Browser.
  win.webContents.on('will-navigate', (e, u) => {
    try {
      const x = new URL(u);
      if (x.protocol === 'file:') return;
      if (cfg.url && x.origin + '/' === cfg.url && (x.pathname === '/' || x.pathname === '/index.html')) return;
    } catch { /* fallthrough */ }
    e.preventDefault();
    if (/^https?:/i.test(u)) shell.openExternal(u);
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.on('moved', saveBounds);
  win.on('closed', () => { win = null; });
  loadDash();
}

function saveBounds() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  cfg.x = b.x; cfg.y = b.y; cfg.width = b.width; cfg.height = b.height;
  saveCfg();
}

// ---- Verschieben und Groesse aendern (das Fenster ist durchsichtig, daher ohne Windows-Rahmen)
let drag = null;
ipcMain.on('drag-start', (e, edge) => {
  if (!win) return;
  drag = { edge: String(edge || 'move'), b: win.getBounds() };
});
ipcMain.on('drag-move', (e, dx, dy) => {
  if (!win || !drag) return;
  dx = Math.round(Number(dx) || 0); dy = Math.round(Number(dy) || 0);
  const { edge, b } = drag;
  let { x, y, width, height } = b;
  if (edge === 'move') { x = b.x + dx; y = b.y + dy; }
  else {
    if (edge.includes('e')) width = b.width + dx;
    if (edge.includes('s')) height = b.height + dy;
    if (edge.includes('w')) { width = b.width - dx; x = b.x + dx; }
    if (edge.includes('n')) { height = b.height - dy; y = b.y + dy; }
    if (width < MIN_W) { if (edge.includes('w')) x -= MIN_W - width; width = MIN_W; }
    if (height < MIN_H) { if (edge.includes('n')) y -= MIN_H - height; height = MIN_H; }
  }
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
});
ipcMain.on('get-effects', (e) => { e.returnValue = cfg.effects; });
ipcMain.on('drag-end', () => { drag = null; saveBounds(); });

// ---- Tray
function setOpt(k, v) { const old = cfg[k]; cfg[k] = v; saveCfg(); applyLook(); if (k === 'bgGlow') applyEffects(); if (k === 'effects') { applyEffects(); if (v === 'aus' || old === 'aus') loadDash(); } buildTray(); }
function applyAutostart() {
  try { app.setLoginItemSettings({ openAtLogin: !!cfg.autostart, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath }); } catch { /* egal */ }
}
function buildTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 32, height: 32 });
  if (!tray) { tray = new Tray(icon); tray.on('click', () => { if (win) { win.show(); win.focus(); } }); }
  tray.setToolTip('ZEN ONE Widget');
  const pct = (v) => ({ label: v + ' %', type: 'radio', checked: cfg.opacity === v, click: () => setOpt('opacity', v) });
  const fd = (l, v) => ({ label: l, type: 'radio', checked: cfg.fade === v, click: () => setOpt('fade', v) });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'ZEN ONE Widget', enabled: false },
    { label: 'Einstellungen …', click: openSettings },
    { label: 'Neu laden', click: loadDash },
    { type: 'separator' },
    { label: 'Immer im Vordergrund', type: 'checkbox', checked: !!cfg.onTop, click: (m) => setOpt('onTop', m.checked) },
    { label: 'Klicks durchlassen (Strg+Alt+Z)', type: 'checkbox', checked: !!cfg.clickThrough, click: (m) => setOpt('clickThrough', m.checked) },
    { label: 'Deckkraft', submenu: [100, 90, 80, 70, 60, 50, 40].map(pct) },
    { label: 'Weicher Rand', submenu: [fd('aus', 0), fd('schmal', 20), fd('mittel', 40), fd('breit', 80), fd('sehr breit', 140)] },
    { label: 'Hintergrund (Schleier) anzeigen', type: 'checkbox', checked: cfg.bgGlow !== false, click: (m) => setOpt('bgGlow', m.checked) },
    { label: 'Effekte (GPU-Last)', submenu: [['voll', 'voll (wie im Dash)'], ['ruhig', 'ruhig (Ring und Puls stehen)'], ['aus', 'aus (ohne Wetter)']].map(([v, l]) => ({ label: l, type: 'radio', checked: cfg.effects === v, click: () => setOpt('effects', v) })) },
    { label: 'Bildrate', submenu: [[30, '30 Bilder/s (am sparsamsten)'], [60, '60 Bilder/s (flüssig, Standard)'], [0, 'unbegrenzt (Bildschirmtakt)']].map(([v, l]) => ({ label: l, type: 'radio', checked: cfg.fps === v, click: () => { cfg.fps = v; saveCfg(); buildTray(); loadDash(); } })) },
    { label: 'GPU-Beschleunigung (Neustart)', type: 'checkbox', checked: cfg.gpu !== false, click: (m) => { cfg.gpu = m.checked; saveCfg(); restartSelf(); } },
    { label: 'Position zurücksetzen (Mitte)', click: () => { cfg.x = null; cfg.y = null; if (win) win.setBounds(startBounds()); saveBounds(); } },
    { type: 'separator' },
    { label: 'Mit Windows starten', type: 'checkbox', checked: !!cfg.autostart, click: (m) => { cfg.autostart = m.checked; saveCfg(); applyAutostart(); } },
    { label: 'Dashboard im Browser öffnen', enabled: !!cfg.url, click: () => shell.openExternal(cfg.url) },
    { type: 'separator' },
    { label: 'Beenden', click: () => { quitting = true; app.quit(); } },
  ]));
}

ipcMain.on('get-fps', (e) => { e.returnValue = Number(cfg.fps) >= 0 ? Number(cfg.fps) : 60; });
function restartSelf() {
  saveBounds();
  const exe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (exe) app.relaunch({ execPath: exe, args: [] }); else app.relaunch();
  quitting = true;
  app.exit(0);
}

// ---- Einstellungen
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 460, height: 700, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true, title: 'ZEN ONE Widget – Einstellungen',
    icon: path.join(__dirname, 'icon.png'), backgroundColor: '#0e1626',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.loadFile(path.join(__dirname, 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
}
ipcMain.handle('settings-get', () => ({ url: cfg.url, user: cfg.user, hasPass: !!cfg.pass, opacity: cfg.opacity, fade: cfg.fade, effects: cfg.effects, bgGlow: cfg.bgGlow !== false, fps: cfg.fps, onTop: cfg.onTop, clickThrough: cfg.clickThrough, autostart: cfg.autostart, canStorePass: safeStorage.isEncryptionAvailable() }));
ipcMain.handle('settings-save', (_e, s) => {
  const url = normUrl(s.url);
  if (s.url && !url) return { ok: false, error: 'Die Adresse ist ungültig.' };
  const changedUrl = url !== cfg.url || s.user !== cfg.user || (s.pass || '') !== '';
  cfg.url = url; cfg.user = String(s.user || '').slice(0, 100);
  if (s.pass) cfg.pass = String(s.pass).slice(0, 200);
  if (s.clearPass) cfg.pass = '';
  cfg.opacity = Math.max(30, Math.min(100, Math.round(Number(s.opacity) || 100)));
  cfg.fade = Math.max(0, Math.min(200, Math.round(Number(s.fade) || 0)));
  cfg.bgGlow = s.bgGlow !== false;
  const fpsOld = cfg.fps; cfg.fps = [0, 30, 60].includes(Number(s.fps)) ? Number(s.fps) : 60;
  const fxOld = cfg.effects; cfg.effects = ['voll', 'ruhig', 'aus'].includes(s.effects) ? s.effects : 'voll';
  cfg.onTop = !!s.onTop; cfg.clickThrough = !!s.clickThrough; cfg.autostart = !!s.autostart;
  saveCfg(); applyAutostart(); buildTray(); applyLook(); applyEffects();
  applyEffects();
  if (changedUrl || fxOld !== cfg.effects || fpsOld !== cfg.fps) loadDash();
  return { ok: true };
});
ipcMain.handle('settings-test', async (_e, u) => {
  const url = normUrl(u);
  if (!url) return { ok: false, error: 'Adresse ungültig' };
  return await new Promise((resolve) => {
    const req = net.request({ method: 'GET', url: url + 'api/health' });
    const t = setTimeout(() => { try { req.abort(); } catch { /* egal */ } resolve({ ok: false, error: 'keine Antwort (Zeitüberschreitung)' }); }, 5000);
    req.on('response', (r) => {
      let body = '';
      r.on('data', (c) => { body += c; });
      r.on('end', () => {
        clearTimeout(t);
        try { const j = JSON.parse(body); resolve(j && j.ok ? { ok: true, version: j.version || '', name: j.name || '' } : { ok: false, error: 'HTTP ' + r.statusCode }); }
        catch { resolve({ ok: false, error: 'HTTP ' + r.statusCode + (r.statusCode === 401 ? ' (Anmeldung nötig, Benutzer und Passwort eintragen)' : '') }); }
      });
    });
    req.on('login', (_a, cb) => { if (cfg.user) cb(cfg.user, cfg.pass); else cb(); });
    req.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message }); });
    req.end();
  });
});
ipcMain.on('settings-close', () => { if (settingsWin) settingsWin.close(); });

app.on('login', (e, _wc, _req, _auth, cb) => { if (cfg.user) { e.preventDefault(); cb(cfg.user, cfg.pass); } });

// ---- Start
if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('second-instance', () => { if (win) { win.show(); win.focus(); } else if (app.isReady()) createWin(); });
  app.whenReady().then(() => {
    loadCfg();
    createWin();
    buildTray();
    applyAutostart();
    globalShortcut.register('Control+Alt+Z', () => setOpt('clickThrough', !cfg.clickThrough));
    if (!cfg.url) openSettings();
    // Testhilfe (nur Entwicklung): Screenshot mit Alpha-Kanal, dann beenden
    if (process.env.ZO_TEST_SHOT) {
      setTimeout(async () => {
        try {
          console.log('TEST', await win.webContents.executeJavaScript("JSON.stringify({bc:document.body.className,grips:document.querySelectorAll('[data-zo-grip]').length,mask:getComputedStyle(document.body).webkitMaskImage.length,ls:localStorage.getItem('zo_below_hidden'),fx:typeof window.__zoFx,fxstyle:!!document.head.querySelector('style[data-zo-fx]'),shadowfx:!!(document.querySelector('zo-flow')&&document.querySelector('zo-flow').shadowRoot&&document.querySelector('zo-flow').shadowRoot.querySelector('style[data-zo-fx]')),wx:localStorage.getItem('zo_wx'),w:innerWidth,h:innerHeight})"));
          if (process.env.ZO_TEST_DRAG) {
            const b0 = win.getBounds();
            ipcMain.emit('drag-start', {}, 'se'); ipcMain.emit('drag-move', {}, 50, 30);
            const b1 = win.getBounds();
            ipcMain.emit('drag-end', {});
            ipcMain.emit('drag-start', {}, 'nw'); ipcMain.emit('drag-move', {}, 20, 10);
            const b2 = win.getBounds();
            ipcMain.emit('drag-end', {});
            ipcMain.emit('drag-start', {}, 'move'); ipcMain.emit('drag-move', {}, -30, 40);
            const b3 = win.getBounds();
            ipcMain.emit('drag-end', {});
            ipcMain.emit('drag-start', {}, 'e'); ipcMain.emit('drag-move', {}, -5000, 0);
            const b4 = win.getBounds();
            ipcMain.emit('drag-end', {});
            console.log('DRAG', JSON.stringify({ b0, se: b1, nw: b2, move: b3, minW: b4.width }));
          }
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.ZO_TEST_SHOT, img.toPNG());
        } catch (e) { console.error(e); }
        quitting = true; app.quit();
      }, Number(process.env.ZO_TEST_WAIT || 6000));
    }
  });
  app.on('window-all-closed', () => { /* Tray haelt die App am Leben */ });
  app.on('before-quit', () => { quitting = true; saveBounds(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
