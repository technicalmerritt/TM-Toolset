'use strict';

// "Check the build against the order" on the Information tab (New PC setup
// with "Custom build: Yes").
//
// The build saved in PC Builder for the ticket in the top bar is set beside
// what Windows can see (build-check.js does the matching). Read-only: it
// never changes the build or the quote. Only part titles are shown, never a
// supplier code or a price, and the build's name stays on screen (it is never
// saved with the job, logged or sent anywhere). The step results it reports
// are counts in words the stick may keep ("1 different, 1 to check").
(function () {
  let box = null;
  let busy = false;
  let lastSig = '';

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  const ticket = () => (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null;
  const wanted = () => { try { return !!(window.TMJobs && window.TMJobs.stepInfo && window.TMJobs.stepInfo('buildcheck')); } catch { return false; } };
  function dayStr(ms) { try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch { return ''; } }

  function ensureBox() {
    if (box && box.isConnected) return box;
    box = document.getElementById('buildCheck');
    if (box) return box;
    const panel = document.getElementById('panel-information');
    if (!panel) return null;
    box = el('section', 'bk-panel bchk');
    box.id = 'buildCheck';
    box.hidden = true;
    box.setAttribute('aria-labelledby', 'buildCheckTitle');
    const top = panel.querySelector('.info-top');
    panel.insertBefore(box, top ? top.nextSibling : panel.firstChild);
    return box;
  }

  function head(b, sub, withAgain) {
    const h = el('div', 'bchk__head');
    const txt = el('div', 'bchk__headtext');
    const t = el('h2', 'bchk__title', 'Check the build against the order'); t.id = 'buildCheckTitle'; t.tabIndex = -1;
    txt.appendChild(t);
    if (sub) txt.appendChild(el('p', 'muted bchk__sub', sub));
    h.appendChild(txt);
    if (withAgain) {
      const again = btn('btn btn--ghost', 'Check again'); again.id = 'buildCheckAgain';
      again.addEventListener('click', () => { lastSig = ''; refresh(true); });
      h.appendChild(again);
    }
    b.appendChild(h);
  }
  function message(text, withAgain) {
    const b = ensureBox();
    if (!b) return;
    b.replaceChildren();
    head(b, '', withAgain);
    b.appendChild(el('p', 'muted bchk__msg', text));
    b.hidden = false;
  }

  // The newest build saved against this ticket number (or null).
  async function savedBuild(number) {
    if (!(window.pcb && window.pcb.builds && window.pcb.builds.list)) return { error: 'PC Builder is not available in this build.' };
    try {
      const r = await window.pcb.builds.list();
      if (!r || !r.ok || !r.data) return { error: (r && r.error) || 'Could not read saved builds.' };
      const list = (Array.isArray(r.data.saved) ? r.data.saved : []).filter((b) => b && String(b.ticket || '') === number);
      list.sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
      return { build: list[0] || null };
    } catch { return { error: 'Could not read saved builds.' }; }
  }

  async function refresh(byHand) {
    const b = ensureBox();
    if (!b) return;
    if (!wanted()) { b.hidden = true; b.replaceChildren(); lastSig = ''; return; }
    const tk = ticket();
    if (!tk || !tk.number) { message('Pick the ticket in the top bar first. The check uses the build saved in PC Builder for that ticket.', false); return; }
    const facts = window.TMInform && window.TMInform.facts ? window.TMInform.facts() : null;
    if (!facts) { message('Reading this PC… The check starts when the Information below has loaded.', false); return; }
    if (busy) return;
    busy = true;
    let got;
    try { got = await savedBuild(String(tk.number)); } finally { busy = false; }
    if (got.error) { message(got.error + ' Press Check again to try once more.', true); return; }
    if (!got.build) { message('PC Builder has no build saved for ticket #' + tk.number + '. Save it there with “Link to this ticket” ticked, then press Check again.', true); return; }
    const B = window.TMBuildCheck;
    const res = B.compare(got.build, facts);
    // Only redraw (and report to the job) when something changed, or by hand.
    const sig = String(tk.number) + '|' + (got.build.id || '') + '|' + (got.build.updated || '') + '|' + JSON.stringify(res.rows.map((r) => [r.result, r.found, r.sub]));
    if (!byHand && sig === lastSig && !b.hidden) return;
    lastSig = sig;
    draw(b, got.build, tk, res);
    try {
      const n = B.stepNote(res);
      if (n.text && window.TMJobs) window.TMJobs.signal('buildcheck', n);
      const x = B.xmpNote(res);
      if (x && window.TMJobs) window.TMJobs.signal('xmp', x);
    } catch { /* the table still shows */ }
    if (byHand) { const t = document.getElementById('buildCheckTitle'); if (t) t.focus(); }
  }

  function draw(b, build, tk, res) {
    b.replaceChildren();
    head(b, 'Saved build “' + String(build.name || 'Untitled') + '” · linked to ticket #' + tk.number + (build.updated ? ' · saved ' + dayStr(build.updated) : ''), true);
    const wrap = el('div', 'bchk__wrap');
    const table = el('table', 'bchk__table');
    const cap = el('caption', 'tm-sr-only', 'The parts ordered and what Windows can see in this PC');
    table.appendChild(cap);
    const thead = el('thead'); const hr = el('tr');
    for (const t of ['Part', 'Ordered', 'Found in this PC', 'Result']) { const th = el('th', null, t); th.scope = 'col'; hr.appendChild(th); }
    thead.appendChild(hr); table.appendChild(thead);
    const tb = el('tbody');
    for (const r of res.rows) {
      const tr = el('tr');
      const th = el('th', null, r.label); th.scope = 'row'; tr.appendChild(th);
      tr.appendChild(el('td', null, r.ordered));
      const found = el('td', r.eyeOnly ? 'bchk__eye' : null, r.found);
      if (r.sub) found.appendChild(el('small', null, r.sub));
      tr.appendChild(found);
      const res1 = el('td');
      const cls = r.cls === 'ok' ? 'bk-badge--ok' : r.cls === 'bad' ? 'bk-badge--bad' : r.cls === 'warn' ? 'bk-badge--amber' : 'bk-badge--sys';
      res1.appendChild(el('span', 'bk-badge ' + cls, r.text));
      tr.appendChild(res1);
      tb.appendChild(tr);
    }
    table.appendChild(tb);
    wrap.appendChild(table);
    b.appendChild(wrap);
    if (res.issues.length) {
      const v = el('div', 'bios-verdict bios-verdict--warn bchk__issues');
      v.setAttribute('role', 'status');
      v.appendChild(el('div', 'bios-verdict__txt', res.issues.length + (res.issues.length === 1 ? ' thing' : ' things') + ' to sort out before hand-over'));
      for (const t of res.issues) v.appendChild(el('p', null, t));
      b.appendChild(v);
    }
    b.hidden = false;
  }

  let timer = null;
  function soon() { clearTimeout(timer); timer = setTimeout(() => refresh(false), 60); }

  window.tmBuildCheck = { refresh: () => refresh(true) };
  window.addEventListener('tm-inform', soon);
  window.addEventListener('tm-job-ready', soon);
  window.addEventListener('DOMContentLoaded', () => {
    ensureBox();
    const panel = document.getElementById('panel-information');
    // Each time the Information tab is shown.
    if (panel && window.MutationObserver) new MutationObserver(() => { if (!panel.hidden) soon(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    if (window.activeTicket && window.activeTicket.onChange) window.activeTicket.onChange(() => { lastSig = ''; soon(); });
  });
})();
