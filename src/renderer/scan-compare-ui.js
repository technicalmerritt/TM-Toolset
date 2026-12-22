'use strict';

// Issue scan: "compared with the first scan" (virus clean-up job).
//
// When the job's second Issue scan finishes, jobs-ui.js reads its problem
// counts per area (numbers only, from main) and sends them here with the first
// scan's counts that the job kept on the stick. This draws the two side by
// side at the top of the scan results. Nothing here is saved or sent anywhere,
// and no finding's title or details are read: only the counts.
(function () {
  const AREAS = ['Security', 'Stability', 'Storage', 'Maintenance', 'Performance', 'Hardware', 'Network', 'System'];
  const DRAWN = ['Security', 'Stability', 'Storage', 'Maintenance'];
  let box = null;

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function hhmm(ms) { try { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } }
  function sameDay(a, b) { const x = new Date(a), y = new Date(b); return x.toDateString() === y.toDateString(); }
  function when(ms) { return sameDay(ms, Date.now()) ? hhmm(ms) : new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' ' + hhmm(ms); }
  const n = (c, k) => { const v = Number(c && c[k]); return Number.isInteger(v) && v >= 0 ? v : 0; };
  const sum = (c) => AREAS.reduce((t, k) => t + n(c, k), 0);
  const plural = (x, w) => x + ' ' + w + (x === 1 ? '' : 's');

  function ensureBox() {
    if (box && box.isConnected) return box;
    box = document.getElementById('scanCompare');
    if (box) return box;
    const results = document.getElementById('scanResults');
    if (!results) return null;
    box = el('div', 'bk-panel scmp');
    box.id = 'scanCompare';
    box.hidden = true;
    box.setAttribute('role', 'region');
    box.setAttribute('aria-labelledby', 'scanCompareTitle');
    const board = results.querySelector('.scoreboard');
    results.insertBefore(box, board ? board.nextSibling : results.firstChild);
    return box;
  }

  function clear() { const b = ensureBox(); if (b) { b.replaceChildren(); b.hidden = true; } }

  // detail: { first: { cats, at }, now: { cats, at }, note } (note: the words the
  // job step shows, numbers and known words only)
  function show(detail) {
    const d = detail || {};
    const first = d.first || {}, now = d.now || {};
    const b = ensureBox();
    if (!b) return;
    b.replaceChildren();
    const h = el('h3', 'scmp__title', 'Issue scan: compared with the first scan'); h.id = 'scanCompareTitle';
    b.appendChild(h);
    b.appendChild(el('p', 'muted scmp__sub', 'First scan at ' + when(Number(first.at) || Date.now()) + ' · this scan at ' + when(Number(now.at) || Date.now())));

    // The four drawn areas always, then any other area with a problem in either scan.
    const rows = AREAS.filter((k) => DRAWN.includes(k) || n(first.cats, k) || n(now.cats, k));
    const table = el('table', 'scmp__table');
    const thead = el('thead'); const hr = el('tr');
    for (const [t, cls] of [['Area', ''], ['First', 'scmp__num'], ['Now', 'scmp__num']]) { const th = el('th', cls, t); th.scope = 'col'; hr.appendChild(th); }
    thead.appendChild(hr); table.appendChild(thead);
    const tb = el('tbody');
    for (const k of rows) {
      const tr = el('tr');
      const th = el('th', null, k); th.scope = 'row'; tr.appendChild(th);
      tr.appendChild(el('td', 'scmp__num', String(n(first.cats, k))));
      const td = el('td', 'scmp__num');
      const v = n(now.cats, k);
      td.appendChild(el('span', 'bk-badge ' + (v ? 'bk-badge--amber' : 'bk-badge--ok'), String(v)));
      tr.appendChild(td);
      tb.appendChild(tr);
    }
    table.appendChild(tb);
    b.appendChild(table);

    const before = sum(first.cats), left = sum(now.cats);
    // A second scan that could not run some of its main checks found nothing
    // in them because it did not look, so it is never shown as an all-clear.
    // Only a yes or no is read from the scan page; no finding crosses.
    let partial = false;
    try { partial = !!(window.tmScanSigns && window.tmScanSigns.incomplete && window.tmScanSigns.incomplete()); } catch { partial = false; }
    const good = !left && !partial;
    const verdict = el('div', 'bios-verdict ' + (good ? 'bios-verdict--good' : 'bios-verdict--warn') + ' scmp__verdict');
    verdict.setAttribute('role', 'status');
    const head = left ? plural(left, 'problem') + (left === 1 ? ' is' : ' are') + ' still there'
      : partial ? 'No problems found, but this scan is incomplete' : 'Nothing is left from the first scan';
    let body = left ? (left === 1 ? 'It is listed below. The steps under Protect it, such as Windows updates, usually deal with it.' : 'They are listed below. The steps under Protect it, such as Windows updates, deal with most of them.')
      : 'The second scan found no security, stability, storage or maintenance problems.';
    if (partial) body = left ? body + ' Some checks could not be run this time; they are listed below too.'
      : 'Some checks could not be run this time, so this is not an all-clear. They are listed below. Run the scan again.';
    verdict.appendChild(el('div', 'bios-verdict__txt', head));
    verdict.appendChild(el('p', null, body));
    b.appendChild(verdict);
    b.appendChild(el('p', 'muted scmp__note', 'The step shows “' + (typeof d.note === 'string' && d.note ? d.note : plural(before, 'problem') + ' before, ' + left + ' now') + '”.'));
    b.hidden = false;
  }

  window.tmScanCompare = { clear, show };
  window.addEventListener('tm-scan-compare', (e) => { try { show(e && e.detail); } catch { /* the scan results still show */ } });
  window.addEventListener('DOMContentLoaded', ensureBox);
})();
