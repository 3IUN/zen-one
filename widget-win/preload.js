'use strict';
// Laeuft vor den Seitenskripten: Dashboard im Fokus-Modus (nur der Energiefluss) und Griffe zum Verschieben und Groesse aendern.
const { ipcRenderer } = require('electron');

try { localStorage.setItem('zo_below_hidden', '1'); } catch { /* egal */ }
// Effekte-Stufe "aus": kein Wetter (Regen, Wolken) im Dash
try {
  const fx = ipcRenderer.sendSync('get-effects');
  if (fx === 'aus') localStorage.setItem('zo_wx', '0');
  else if (localStorage.getItem('zo_wx') === '0') localStorage.removeItem('zo_wx');
} catch { /* egal */ }

// Bildraten-Bremse: die Seite zeichnet sonst bei jedem Bildschirmtakt (144 Hz!) das ganze Fenster neu.
try {
  const fps = ipcRenderer.sendSync('get-fps');
  if (fps > 0) require('electron').webFrame.executeJavaScript('window.__zoGovHz=' + fps + ';' + "(() => {\n  if (window.__zoGov) { window.__zoGov.set(window.__zoGovHz || 60); return; }\n  const native = window.requestAnimationFrame.bind(window);\n  let hz = 60, step = 1000 / hz, last = 0, acc = 0;\n  const anims = () => {\n    let a = [];\n    try { a = a.concat(document.getAnimations()); } catch (e) {}\n    const f = document.querySelector('zo-flow');\n    try { if (f && f.shadowRoot) a = a.concat(f.shadowRoot.getAnimations()); } catch (e) {}\n    return a;\n  };\n  const clocks = new WeakMap();\n  // rAF-Schleifen der Seite (Wetter, Fliesspunkte) laufen nur noch im Takt hz\n  const queue = [];\n  let nextAt = 0, armed = false;\n  function pump(t) {\n    armed = false;\n    if (t + 1 >= nextAt) {\n      nextAt = t + step - 1;\n      const q = queue.splice(0, queue.length);\n      for (const cb of q) { try { cb(t); } catch (e) { console.error(e); } }\n    }\n    if (queue.length && !armed) { armed = true; native(pump); }\n  }\n  window.requestAnimationFrame = (cb) => { queue.push(cb); if (!armed) { armed = true; native(pump); } return queue.length; };\n  // CSS-Animationen: anhalten und im Takt hz von Hand weiterdrehen (sonst zeichnet jede Animation bei jedem Bildschirmtakt, z. B. 144 Hz)\n  let tickT = 0;\n  function tick(t) {\n    native(tick);\n    if (t - tickT + 1 < step) return;\n    const dt = tickT ? t - tickT : step; tickT = t;\n    for (const a of anims()) {\n      if (!(a instanceof CSSAnimation) && a.constructor.name !== 'CSSAnimation') continue;\n      let c = clocks.get(a);\n      if (a.playState === 'running') { a.pause(); c = clocks.get(a); if (c === undefined) c = a.currentTime || 0; clocks.set(a, c); a.__zoDriven = true; }\n      if (a.__zoDriven && a.playState === 'paused') {\n        const rate = a.playbackRate || 1;\n        // nur laufen lassen, wenn die Seite die Animation nicht selbst angehalten hat (animation-play-state: paused)\n        let paused = false;\n        try { const el = a.effect && a.effect.target; if (el) paused = getComputedStyle(el).animationPlayState.split(',')[0].trim() === 'paused'; } catch (e) {}\n        if (!paused) { c = (clocks.get(a) || 0) + dt * rate; clocks.set(a, c); a.currentTime = c; }\n      }\n    }\n  }\n  native(tick);\n  window.__zoGov = { set(v) { hz = v; step = 1000 / v; } };\n})();\n").catch(() => {});
} catch { /* egal */ }

// Effekte-Schalter im Seitenkontext: haelt Schmuck-Animationen an (jede laufende Animation zeichnet das ganze Fenster mit 60 Hz neu)
require('electron').webFrame.executeJavaScript(`(() => {
  const BASE = '#loOv{display:none!important}.flow{animation-play-state:paused}.link.on .flow{animation-play-state:running}';
  const CALM = '*,*::before,*::after{animation-play-state:paused!important}.link.on .flow{animation-play-state:running!important}';
  function css(mode) { return BASE + (mode === 'ruhig' || mode === 'aus' ? CALM : '') + (mode === 'aus' ? 'canvas{display:none!important}' : ''); }
  function put(root, text) {
    let s = root.querySelector && root.querySelector('style[data-zo-fx]');
    if (!s) { s = document.createElement('style'); s.setAttribute('data-zo-fx', '1'); root.appendChild(s); }
    if (s.textContent !== text) s.textContent = text;
  }
  window.__zoFx = function (mode) {
    window.__zoFxMode = mode;
    const apply = () => {
      const text = css(window.__zoFxMode);
      if (document.head) put(document.head, text);
      const f = document.querySelector('zo-flow');
      if (f && f.shadowRoot) put(f.shadowRoot, text);
    };
    apply();
    if (!window.__zoFxObs) {
      window.__zoFxObs = true;
      const watch = () => {
        const f = document.querySelector('zo-flow');
        if (f && f.shadowRoot && !f.__zoFxW) { f.__zoFxW = true; new MutationObserver(apply).observe(f.shadowRoot, { childList: true }); }
      };
      watch(); setInterval(() => { watch(); apply(); }, 2000);
    }
  };
})()`).catch(() => {});

function grip(edge, css, cursor) {
  const d = document.createElement('div');
  d.setAttribute('data-zo-grip', edge);
  d.style.cssText = 'position:fixed;z-index:2147483647;background:transparent;touch-action:none;user-select:none;' + css + 'cursor:' + cursor + ';';
  let s = null;
  d.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    d.setPointerCapture(e.pointerId);
    s = { x: e.screenX, y: e.screenY };
    ipcRenderer.send('drag-start', edge);
    e.preventDefault();
  });
  d.addEventListener('pointermove', (e) => { if (s) ipcRenderer.send('drag-move', e.screenX - s.x, e.screenY - s.y); });
  const end = () => { if (s) { s = null; ipcRenderer.send('drag-end'); } };
  d.addEventListener('pointerup', end);
  d.addEventListener('pointercancel', end);
  return d;
}

window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement;
  const E = 10, C = 18;
  const list = [
    grip('n', `left:${C}px;right:${C}px;top:0;height:${E}px;`, 'ns-resize'),
    grip('s', `left:${C}px;right:${C}px;bottom:0;height:${E}px;`, 'ns-resize'),
    grip('w', `top:${C}px;bottom:${C}px;left:0;width:${E}px;`, 'ew-resize'),
    grip('e', `top:${C}px;bottom:${C}px;right:0;width:${E}px;`, 'ew-resize'),
    grip('nw', `left:0;top:0;width:${C}px;height:${C}px;`, 'nwse-resize'),
    grip('ne', `right:0;top:0;width:${C}px;height:${C}px;`, 'nesw-resize'),
    grip('sw', `left:0;bottom:0;width:${C}px;height:${C}px;`, 'nesw-resize'),
    grip('se', `right:0;bottom:0;width:${C}px;height:${C}px;`, 'nwse-resize'),
  ];
  // Verschiebe-Griff: schmaler Balken oben in der Mitte, wird beim Darueberfahren sichtbar
  const mv = grip('move', 'left:50%;top:6px;width:120px;height:12px;margin-left:-60px;border-radius:6px;', 'move');
  mv.title = 'Ziehen zum Verschieben (oder Alt + Ziehen irgendwo)';
  mv.style.transition = 'background .15s';
  mv.addEventListener('pointerenter', () => { mv.style.background = 'rgba(255,255,255,.28)'; });
  mv.addEventListener('pointerleave', () => { mv.style.background = 'transparent'; });
  list.push(mv);
  for (const g of list) root.appendChild(g);

  // Alt + Ziehen verschiebt das Fenster von jeder Stelle aus
  let alt = null;
  window.addEventListener('pointerdown', (e) => {
    if (!e.altKey || e.button !== 0) return;
    alt = { x: e.screenX, y: e.screenY };
    ipcRenderer.send('drag-start', 'move');
    e.preventDefault(); e.stopPropagation();
  }, true);
  window.addEventListener('pointermove', (e) => { if (alt) ipcRenderer.send('drag-move', e.screenX - alt.x, e.screenY - alt.y); }, true);
  const endAlt = () => { if (alt) { alt = null; ipcRenderer.send('drag-end'); } };
  window.addEventListener('pointerup', endAlt, true);
  window.addEventListener('pointercancel', endAlt, true);
});
