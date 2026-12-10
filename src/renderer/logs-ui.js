'use strict';

// Activity Log viewer — parses the raw activity.log into a filterable,
// status-coloured table. Falls back to plain text if a line won't parse.
(function () {
  const els = {};
  let loadedOnce = false;
  let rows = [];            // parsed entries, newest first
  function $(s) { return document.querySelector(s); }

  // tmLog format: [ISO] [category] action  ->  status  |  detail
  function parseLine(line) {
    const m = line.match(/^\[([^\]]+)\]\s+\[([^\]]*)\]\s+([\s\S]*)$/);
    if (!m) return { time: '', cat: '', action: line, status: '', detail: '', raw: line };
    let rest = m[3];
    let detail = '';
    const di = rest.indexOf('  |  ');
    if (di >= 0) { detail = rest.slice(di + 5); rest = rest.slice(0, di); }
    let status = '';
    const si = rest.indexOf('  ->  ');
    if (si >= 0) { status = rest.slice(si + 6); rest = rest.slice(0, si); }
    return { time: m[1], cat: m[2], action: rest.trim(), status: status.trim(), detail: detail.trim(), raw: line };
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    try {
      return d.toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch { return iso; }
  }

  function sev(status) {
    const s = (status || '').toLowerCase();
    if (!s) return '';
    // "failed 0" / "failed: 0" is a success count, not a failure — don't flag it.
    const hasRealFail = /\b(err|error|corrupt|mismatch|denied|refused)\b/.test(s)
      || /\bfail(ed|ure)?\b(?!\s*[:=]?\s*0\b)/.test(s)
      || (/\bexit\b/.test(s) && !/\bexit 0\b/.test(s));
    if (hasRealFail) return 'bad';
    if (/\b(incomplete|pending|warn|partial|skipped)\b/.test(s)) return 'warn';
    if (/\b(ok|applied|launched|launch|ran|activated|verified|done|created|installed|success|cleared|saved|copied)\b/.test(s)) return 'good';
    return '';
  }
  const GLYPH = { good: '✓', warn: '!', bad: '✕', '': '•' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function populateCats() {
    const cats = Array.from(new Set(rows.map((r) => r.cat).filter(Boolean))).sort();
    const cur = els.cat.value;
    els.cat.innerHTML = '<option value="">All categories</option>' +
      cats.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    if (cats.indexOf(cur) >= 0) els.cat.value = cur;
  }

  function render() {
    const q = (els.search.value || '').trim().toLowerCase();
    const cat = els.cat.value;
    const shown = rows.filter((r) => {
      if (cat && r.cat !== cat) return false;
      if (!q) return true;
      return (r.cat + ' ' + r.action + ' ' + r.status + ' ' + r.detail).toLowerCase().indexOf(q) >= 0;
    });

    if (!rows.length) { els.view.innerHTML = '<div class="logs-empty">(no activity logged yet)</div>'; return; }
    if (!shown.length) { els.view.innerHTML = '<div class="logs-empty">No entries match this filter.</div>'; }
    else {
      const body = shown.map((r) => {
        const sv = sev(r.status);
        const statCell = r.status
          ? '<span class="lg-status"><span class="lg-status__glyph" aria-hidden="true">' + GLYPH[sv] + '</span>' + esc(r.status) + '</span>'
          : '';
        return '<tr class="' + (sv ? 'lg--' + sv : '') + '">' +
          '<td class="lg-time">' + esc(fmtTime(r.time)) + '</td>' +
          '<td class="lg-cat">' + (r.cat ? '<span class="lg-cat__badge">' + esc(r.cat) + '</span>' : '') + '</td>' +
          '<td class="lg-action">' + esc(r.action) + '</td>' +
          '<td>' + statCell + '</td>' +
          '<td class="lg-detail">' + esc(r.detail) + '</td>' +
          '</tr>';
      }).join('');
      els.view.innerHTML =
        '<table class="logs-table"><thead><tr>' +
        '<th scope="col">Time</th><th scope="col">Category</th><th scope="col">Action</th><th scope="col">Status</th><th scope="col">Detail</th>' +
        '</tr></thead><tbody>' + body + '</tbody></table>';
    }

    const total = rows.length;
    const filtered = (q || cat);
    els.meta.textContent = filtered
      ? (shown.length + ' of ' + total + ' entries shown')
      : (total + ' entries' + (els._truncated ? ' (showing newest 1000)' : ''));
  }

  function load() {
    window.logs.read().then((res) => {
      if (!res || !res.ok) { els.view.innerHTML = '<div class="logs-empty">Could not read the log.</div>'; return; }
      const lines = (res.text || '').split(/\r?\n/).filter(Boolean);
      rows = lines.map(parseLine);
      els._truncated = (res.lines || 0) > 1000;
      populateCats();
      render();
    }).catch(() => { els.view.innerHTML = '<div class="logs-empty">Could not read the log.</div>'; });
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.view = $('#logsView'); els.meta = $('#logsMeta');
    els.search = $('#logsSearch'); els.cat = $('#logsCat');
    if (!els.view) return;
    $('#logsRefresh').addEventListener('click', load);
    $('#logsOpen').addEventListener('click', () => window.logs.openDir());
    $('#logsClear').addEventListener('click', async () => { if (await window.tmConfirm('Clear the activity log?')) window.logs.clear().then(load); });
    if (els.search) els.search.addEventListener('input', render);
    if (els.cat) els.cat.addEventListener('change', render);
    const tab = document.querySelector('.tab[data-tab="logs"]');
    if (tab) tab.addEventListener('click', () => { loadedOnce = true; load(); });
  });
})();
