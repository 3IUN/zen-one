/* Zendure One — ESP32-Zusätze für den Bericht.
 *
 * Liegt nur im ESP-Dateisystem (wird beim Packen der LittleFS vor </body> in
 * index.html eingebunden). Das Pi-Web bleibt unberührt.
 *
 * - erkennt das Tagesarchiv über /api/report (Feld "archive")
 * - ergänzt Zeiträume 5 Jahre / 10 Jahre und einen Kalender (von–bis)
 * - kürzt die Tages-Tabelle bei sehr langen Zeiträumen auf die neuesten 250 Tage
 */
(function () {
  'use strict';
  var sel = document.getElementById('range');
  if (!sel) return;

  function fetchJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  var arch = null;
  var curFrom = '', curTo = '';

  // --- Kalender-UI (versteckt, bis "Kalender (von–bis)" gewählt ist)
  var cal = document.createElement('span');
  cal.className = 'sub';
  cal.style.cssText = 'display:none;align-items:center;gap:6px;flex-wrap:wrap;margin-left:8px';
  cal.innerHTML = '<input id="rngFrom" class="sel" type="date"> <span>bis</span> ' +
    '<input id="rngTo" class="sel" type="date"> ' +
    '<button id="rngApply" class="sel" type="button" style="cursor:pointer">Anzeigen</button>';
  sel.parentNode.appendChild(cal);
  var inpFrom = cal.querySelector('#rngFrom');
  var inpTo = cal.querySelector('#rngTo');

  function showCal(on) { cal.style.display = on ? 'inline-flex' : 'none'; }

  function applyRange() {
    var f = inpFrom.value, t = inpTo.value;
    if (!f || !t) return;
    if (f > t) { var x = f; f = t; t = x; inpFrom.value = f; inpTo.value = t; }
    curFrom = f; curTo = t;
    loadRange(f, t);
  }
  cal.querySelector('#rngApply').addEventListener('click', applyRange);

  function loadRange(f, t) {
    fetchJson('/api/report?from=' + encodeURIComponent(f) + '&to=' + encodeURIComponent(t))
      .then(function (j) { window.renderReport(j); })
      .catch(function (e) { console.error('Bericht (Zeitraum):', e); });
  }

  // --- loadReport überschreiben (inline-onchange und 60-s-Timer rufen es auf)
  var baseLoad = window.loadReport;
  window.loadReport = function () {
    if (sel.value === 'custom') {
      if (!curFrom) {
        inpFrom.value = arch && arch.first ? arch.first : '';
        inpTo.value = arch && arch.last ? arch.last : '';
        applyRange();
      } else {
        loadRange(curFrom, curTo);
      }
      return;
    }
    showCal(false);
    return baseLoad.apply(this, arguments);
  };

  sel.addEventListener('change', function () {
    showCal(sel.value === 'custom');
    if (sel.value === 'custom') {
      if (!inpFrom.value) inpFrom.value = arch && arch.first ? arch.first : '';
      if (!inpTo.value) inpTo.value = arch && arch.last ? arch.last : '';
    }
  });

  // --- Tages-Tabelle bei langen Zeiträumen begrenzen (Diagramme bleiben voll)
  var baseTable = window.drawTable;
  window.drawTable = function (days) {
    var tbl = document.getElementById('dayTable');
    if (!days || days.length <= 250) {
      var old = document.getElementById('zoTableNote');
      if (old) old.remove();
      return baseTable(days);
    }
    baseTable(days.slice(-250));
    var txt = 'Tabelle: neueste 250 von ' + days.length + ' Tagen – die Diagramme zeigen den ganzen Zeitraum.';
    var note = document.getElementById('zoTableNote');
    if (!note && tbl) {
      note = document.createElement('div');
      note.id = 'zoTableNote';
      note.className = 'msg muted';
      note.style.cssText = 'margin-top:8px';
      tbl.insertAdjacentElement('afterend', note);
    }
    if (note) note.textContent = txt;
  };

  // --- Archiv-Info holen und Optionen ergänzen
  fetchJson('/api/report?days=7').then(function (j) {
    if (!j || !j.archive || !j.archive.first) return;   // Pi o. ä.: nichts ändern
    arch = j.archive;
    inpFrom.min = inpTo.min = arch.first;
    inpFrom.max = inpTo.max = arch.last;
    inpFrom.value = arch.first;
    inpTo.value = arch.last;
    if ((arch.maxDays || 0) > 365) {   // Gerät kann mehr als ein Jahr (ESP: 3650)
      sel.insertAdjacentHTML('beforeend',
        '<option value="1825">5 Jahre</option>' +
        '<option value="3650">10 Jahre</option>' +
        '<option value="custom">Kalender (von–bis)</option>');
    }
    if (sel.value === 'custom') showCal(true);
  }).catch(function (e) { console.error('Archiv-Info:', e); });
})();
