'use strict';
// Laeuft vor den Seitenskripten: Dashboard im Fokus-Modus (nur der Energiefluss) und Griffe zum Verschieben und Groesse aendern.
const { ipcRenderer } = require('electron');

try { localStorage.setItem('zo_below_hidden', '1'); } catch { /* egal */ }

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
