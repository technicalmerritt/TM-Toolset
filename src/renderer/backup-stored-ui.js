'use strict';

// Backup tab, Stored backups: the customer backups held on the workshop NAS,
// read from the NAS itself so every stick sees the same list. Also the amber
// line under the top bar, once a day at start-up, when backups are past their
// delete-by date.
//
// The page names backups only by the ids main gave in its last list. Deleting
// asks first, listing exactly which folders go (Cancel has the focus), and
// main checks every folder again before anything is deleted.
//
// PRIVACY: the customer's name comes from the NAS folder's name and is shown
// on screen only (always as text, never as HTML). The ticket note says what
// was deleted in counts.
(function () {
  const els = {};
  let data = null;          // the last list main read
  let view = 'due';         // 'due' | 'all'
  const ticked = new Set(); // ids of ticked rows
  let loading = false;
  let deleting = false;
  let loadedOnce = false;

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  function toast(msg) {
    const t = $('#toast'); if (!t) return;
    t.textContent = msg; t.classList.add('toast--show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('toast--show'), 3600);
  }
  function fmt(bytes) {
    const b = Number(bytes);
    if (!isFinite(b) || b <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
  }
  function n0(v) { return Number(v || 0).toLocaleString('en-GB'); }
  function plural(n, one, many) { return n0(n) + ' ' + (Number(n) === 1 ? one : (many || one + 's')); }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ukDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';
  }
  function shortDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] : '';
  }
  function todayIso() {
    const d = new Date(); const two = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  }
  function hhmm(ms) { try { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } }
  function customerView() { return (window.tmPresent ? window.tmPresent.on() : !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]')); }
  function currentTicket() { return (window.activeTicket && window.activeTicket.get) ? window.activeTicket.get() : null; }
  function pathOf(r) { return r.jobFolder + '\\' + r.pc + '\\' + r.kind + '\\' + r.stamp; }
  function rowById(id) { return data && Array.isArray(data.rows) ? data.rows.find((r) => r.id === id) : null; }
  function dueRows() { return data && Array.isArray(data.rows) ? data.rows.filter((r) => r.due) : []; }

  // ---------- start-up line ----------
  let nudgeEl = null;
  function hideNudge() { if (nudgeEl) { nudgeEl.remove(); nudgeEl = null; } }
  function showNudge(n) {
    hideNudge();
    const topbar = $('.topbar');
    if (!topbar || !n || !n.show) return;
    const bar = el('div', 'ticketwarn bk-nudge');
    bar.id = 'bkNudge';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Backups past their delete-by date');
    const msg = el('span', 'ticketwarn__msg');
    msg.setAttribute('role', 'status');
    const c = Number(n.count) || 0;
    if (n.reachable) {
      msg.appendChild(el('strong', null, c === 1 ? '1 customer backup on the NAS is past its delete-by date.' : n0(c) + ' customer backups on the NAS are past their delete-by date.'));
      const d = Number(n.oldestDays) || 0;
      msg.appendChild(document.createTextNode(' ' + (c === 1 ? 'It was due ' : 'The oldest was due ') + (d === 1 ? '1 day ago.' : n0(d) + ' days ago.')));
    } else {
      msg.appendChild(el('strong', null, c === 1 ? '1 backup in this USB stick’s register is past its delete-by date.' : n0(c) + ' backups in this USB stick’s register are past their delete-by date.'));
      msg.appendChild(document.createTextNode(' The NAS couldn’t be reached, so backups taken with other sticks aren’t included. Check again when you’re back at the workshop.'));
    }
    const review = btn('btn btn--sm', 'Review backups');
    review.id = 'bkNudgeReview';
    review.addEventListener('click', () => {
      hideNudge();
      view = 'due';
      if (window.TMBackup) window.TMBackup.openSub('stored');
      setTimeout(() => { const h = $('#bkStoredTitle'); if (h) { h.tabIndex = -1; h.focus(); } }, 120);
    });
    const later = btn('btn btn--sm btn--ghost', 'Not now');
    later.id = 'bkNudgeLater';
    later.title = 'Hide this until tomorrow';
    later.addEventListener('click', async () => {
      hideNudge();
      try { await window.backup.navNudgeHide(); } catch { /* it shows again next time */ }
    });
    bar.append(msg, review, later);
    topbar.insertAdjacentElement('afterend', bar);
    nudgeEl = bar;
  }
  async function startupCheck() {
    if (!(window.backup && window.backup.navListStored)) return;
    let res = null;
    try { res = await window.backup.navListStored({ reason: 'startup' }); } catch { return; }
    const d = res && res.ok ? res.data : null;
    if (!d || !d.configured) return;
    // A list read here is the same list the tab would read: keep it.
    if (d.reachable && Array.isArray(d.rows) && !loadedOnce) { data = d; loadedOnce = true; render(); }
    if (d.nudge && d.nudge.show && !customerView()) showNudge(d.nudge);
  }

  // ---------- the list ----------
  async function load(keepResult) {
    if (loading || !(window.backup && window.backup.navListStored)) return;
    loading = true;
    loadedOnce = true;
    if (!keepResult) els.result.textContent = '';
    els.status.hidden = false;
    els.read.disabled = true;
    try {
      const res = await window.backup.navListStored({ reason: 'tab' });
      if (res && res.ok) data = res.data;
      else data = { configured: true, reachable: false, error: (res && res.error) || 'The list could not be read.', rows: [], registerOnly: [], registerDue: [] };
    } catch (e) {
      data = { configured: true, reachable: false, error: (e && e.message) || String(e), rows: [], registerOnly: [], registerDue: [] };
    } finally {
      loading = false;
      els.status.hidden = true;
      els.read.disabled = false;
    }
    // Ticks only survive for rows still in the list and still due.
    for (const id of Array.from(ticked)) { const r = rowById(id); if (!r || !r.due) ticked.delete(id); }
    render();
  }

  function marksCell(r) {
    const wrap = el('div', 'bk-marks');
    const add = (cls, text) => wrap.appendChild(el('span', 'bk-badge ' + cls, text));
    if (r.marks.includes('notcomplete')) add('bk-badge--amber', 'Not complete');
    if (r.marks.includes('infected')) add('bk-badge--bad', 'May be infected');
    if (r.marks.includes('nomanifest')) add('bk-badge--sys', 'No manifest');
    if (!r.marks.length && r.complete) add('bk-badge--ok', 'Complete');
    return wrap;
  }
  function two(main, sub, subCls, mainCls) {
    const td = el('td');
    td.appendChild(el('span', 'bk-cell' + (mainCls ? ' ' + mainCls : ''), main));
    if (sub) td.appendChild(el('span', 'bk-sub' + (subCls ? ' ' + subCls : ''), sub));
    return td;
  }
  function rowLabel(r) {
    return (r.ticket ? 'ticket #' + r.ticket : 'no ticket') + ', ' + (r.kind === 'Image' ? 'full image' : 'file backup') + ' of ' + r.pc + ', taken ' + ukDay(r.takenAt);
  }
  function renderRow(r) {
    const tr = el('tr', ticked.has(r.id) ? 'bk-row--pick' : '');
    const c0 = el('td', 'bk-tick');
    if (r.due) {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = ticked.has(r.id);
      box.setAttribute('aria-label', 'Tick ' + rowLabel(r));
      box.addEventListener('change', () => { if (box.checked) ticked.add(r.id); else ticked.delete(r.id); renderTable(); renderSel(); });
      c0.appendChild(box);
    }
    tr.appendChild(c0);
    if (r.ticket) tr.appendChild(two('#' + r.ticket, r.customer || '', '', 'bk-cell--strong'));
    else tr.appendChild(two('No ticket', 'folder “' + r.jobFolder + '”', '', 'bk-cell--strong'));
    tr.appendChild(two(r.pc, '', '', 'bk-cell--nowrap'));
    tr.appendChild(r.kind === 'Image' ? two('Full image') : two('Files', r.runCount ? plural(r.runCount, 'run') : ''));
    tr.appendChild(two(ukDay(r.takenAt), (r.lastRunAt && r.lastRunAt !== r.takenAt) ? 'last run ' + shortDay(r.lastRunAt) : '', '', 'bk-cell--nowrap'));
    let when;
    if (r.due) when = r.daysOver === 1 ? '1 day ago' : n0(r.daysOver) + ' days ago';
    else when = r.daysLeft === 0 ? 'today' : (r.daysLeft === 1 ? 'in 1 day' : 'in ' + n0(r.daysLeft) + ' days');
    tr.appendChild(two(ukDay(r.deleteAfter), when, r.due ? 'bk-days--over' : 'bk-days--left', 'bk-cell--nowrap'));
    const size = two(r.bytes != null ? fmt(r.bytes) : '—', r.kind === 'Image' ? 'image' : (r.files != null ? plural(r.files, 'file') : ''));
    size.className = 'r';
    tr.appendChild(size);
    const mk = el('td'); mk.appendChild(marksCell(r)); tr.appendChild(mk);
    const act = el('td', 'r');
    if (r.due) {
      const del = btn('btn btn--sm btn--ghost bk-btn--danger', 'Delete…');
      del.setAttribute('aria-label', 'Delete ' + rowLabel(r));
      del.addEventListener('click', () => confirmDelete([r.id]));
      act.appendChild(del);
    } else if (r.kind === 'Files') {
      const rs = btn('btn btn--sm btn--ghost', 'Restore…');
      rs.setAttribute('aria-label', 'Restore files from ' + rowLabel(r));
      rs.addEventListener('click', () => {
        if (window.TMBackup) window.TMBackup.openSub('restorefiles');
        if (window.TMRestore) window.TMRestore.preselect(r);
      });
      act.appendChild(rs);
    }
    tr.appendChild(act);
    return tr;
  }
  function renderTable() {
    const host = els.list;
    host.textContent = '';
    if (!data || !data.reachable) return;
    const rows = (view === 'due' ? dueRows() : data.rows.slice())
      .sort((a, b) => (a.deleteAfter < b.deleteAfter ? -1 : a.deleteAfter > b.deleteAfter ? 1 : 0));
    if (!rows.length) {
      host.appendChild(el('p', 'muted bk-stored__empty', view === 'due'
        ? (data.rows.length ? 'Nothing is past its delete-by date. “All” shows every backup on the NAS.' : 'There are no customer backups on the NAS.')
        : 'There are no customer backups on the NAS.'));
      return;
    }
    const wrap = el('div', 'bk-panel bk-tablewrap');
    const table = el('table', 'bk-ptable bk-stable');
    table.setAttribute('aria-label', view === 'due' ? 'Backups due for deletion' : 'All backups on the NAS');
    const thead = el('thead');
    const hr = el('tr');
    const h0 = el('th', 'bk-tick');
    const due = rows.filter((r) => r.due);
    if (due.length) {
      const all = el('input');
      all.type = 'checkbox';
      all.setAttribute('aria-label', 'Tick every backup that is due');
      all.checked = due.every((r) => ticked.has(r.id));
      all.indeterminate = !all.checked && due.some((r) => ticked.has(r.id));
      all.addEventListener('change', () => { for (const r of due) { if (all.checked) ticked.add(r.id); else ticked.delete(r.id); } renderTable(); renderSel(); const a = host.querySelector('th.bk-tick input'); if (a) a.focus(); });
      h0.appendChild(all);
    }
    hr.appendChild(h0);
    for (const [t, cls] of [['Ticket'], ['PC'], ['Backup'], ['Taken'], ['Delete by'], ['Size', 'r'], ['Marks'], ['', 'r']]) {
      const th = el('th', cls || null, t);
      if (!t) th.appendChild(el('span', 'tm-sr-only', 'Action'));
      th.scope = 'col';
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);
    const tb = el('tbody');
    for (const r of rows) tb.appendChild(renderRow(r));
    table.appendChild(tb);
    wrap.appendChild(table);
    host.appendChild(wrap);
  }
  function selSummary(ids) {
    const rows = ids.map(rowById).filter(Boolean);
    const bytes = rows.reduce((s, r) => s + (Number(r.bytes) || 0), 0);
    const tickets = Array.from(new Set(rows.map((r) => r.ticket || '')));
    let tail = '';
    if (tickets.length === 1 && tickets[0]) tail = rows.length === 1 ? ', for ticket #' + tickets[0] + '.' : ', ' + (rows.length === 2 ? 'both' : 'all') + ' for ticket #' + tickets[0] + '.';
    else if (tickets.length > 1) tail = ', for ' + tickets.length + ' tickets.';
    else tail = '.';
    return { rows, bytes, tickets, text: ', ' + fmt(bytes) + tail };
  }
  function renderSel() {
    const ids = Array.from(ticked).filter((id) => { const r = rowById(id); return r && r.due; });
    els.sel.hidden = !ids.length || !data || !data.reachable;
    if (!ids.length) return;
    const s = selSummary(ids);
    els.selText.textContent = '';
    els.selText.appendChild(el('strong', null, plural(ids.length, 'backup') + ' ticked'));
    els.selText.appendChild(document.createTextNode(s.text));
    els.delBtn.textContent = 'Delete ' + plural(ids.length, 'backup') + '…';
  }
  function renderRegOnly() {
    const host = els.regOnly;
    host.textContent = '';
    const list = (data && data.reachable && Array.isArray(data.registerOnly)) ? data.registerOnly : [];
    if (!list.length) return;
    const box = el('div', 'bk-panel bk-regonly');
    box.appendChild(el('h4', null, list.length === 1 ? '1 backup in this stick’s register isn’t on the NAS any more' : list.length + ' backups in this stick’s register aren’t on the NAS any more'));
    for (const k of list) {
      const p = el('p');
      p.textContent = (k.ticket ? 'Ticket #' + k.ticket : 'No ticket') + ', ' + (k.stage === 'image' ? 'image' : 'files') + ' taken ' + (ukDay(k.takenAt) || ukDay(String(k.stamp).slice(0, 10))) + '. Someone has probably deleted it on the NAS already. Remove it from the register so it stops showing as due.';
      const b = btn('btn btn--sm', 'Remove from the register');
      b.setAttribute('aria-label', 'Remove ' + (k.ticket ? 'ticket #' + k.ticket : 'the entry') + ' from the register');
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const res = await window.backup.navRegisterRemove({ id: k.id });
          if (res && res.ok) { toast('Removed from the register on this stick.'); data.registerOnly = data.registerOnly.filter((x) => x.id !== k.id); renderRegOnly(); }
          else { toast((res && res.error) || 'It could not be removed. Read the list again.'); b.disabled = false; }
        } catch { toast('It could not be removed. Read the list again.'); b.disabled = false; }
      });
      box.append(p, b);
    }
    host.appendChild(box);
  }
  function renderUnreachable() {
    const host = els.list;
    host.textContent = '';
    if (!data) return;
    if (!data.configured) {
      host.appendChild(el('p', 'muted bk-stored__empty', 'No NAS is set up yet. Open One-Click Backup and choose “Edit target…”.'));
      return;
    }
    const box = el('div', 'scan-error');
    box.setAttribute('role', 'alert');
    box.appendChild(el('h3', null, 'The NAS couldn’t be reached'));
    box.appendChild(el('p', null, (data.error ? data.error + ' ' : '') + 'Check the NAS is on and this PC is on the workshop network, then read the list again.'));
    host.appendChild(box);
    const due = Array.isArray(data.registerDue) ? data.registerDue : [];
    const p = el('p', 'muted');
    p.textContent = due.length
      ? 'This stick’s register has ' + plural(due.length, 'backup') + ' past ' + (due.length === 1 ? 'its' : 'their') + ' delete-by date (backups taken with other sticks aren’t included). They can be deleted once the NAS can be read:'
      : 'Nothing in this stick’s register is past its delete-by date.';
    host.appendChild(p);
    if (!due.length) return;
    const ul = el('ul', 'bk-reglist');
    for (const k of due) ul.appendChild(el('li', null, (k.ticket ? 'Ticket #' + k.ticket : 'No ticket') + ': ' + (k.stage === 'image' ? 'full image' : 'files') + ', taken ' + ukDay(k.takenAt) + ', delete by ' + ukDay(k.deleteAfter)));
    host.appendChild(ul);
  }
  function render() {
    if (!els.list) return;
    if (!data) { els.info.textContent = 'Not read yet.'; return; }
    els.filters.hidden = !data.reachable;
    els.legend.hidden = !data.reachable || !data.rows.length;
    if (data.reachable) {
      const total = data.rows.length;
      els.info.textContent = '';
      els.info.appendChild(document.createTextNode(plural(total, 'backup') + ' in '));
      els.info.appendChild(el('span', 'bk-pathtext', data.root || ''));
      els.info.appendChild(document.createTextNode((Number.isFinite(Number(data.readAt)) && data.readAt ? '. Read from the NAS at ' + hhmm(data.readAt) : '') + '. Backups are kept for ' + plural(data.keepDays, 'day') + ' (set in Edit target).' + (data.more ? ' Only the first 1,000 are shown.' : '')));
      els.dueN.textContent = String(dueRows().length);
      els.allN.textContent = String(total);
      els.dueBtn.classList.toggle('bk-filter--on', view === 'due');
      els.allBtn.classList.toggle('bk-filter--on', view === 'all');
      els.dueBtn.setAttribute('aria-pressed', String(view === 'due'));
      els.allBtn.setAttribute('aria-pressed', String(view === 'all'));
      if (els.legendNoMan) els.legendNoMan.textContent = 'Images, and file backups made before 0.85, have no manifest. The dates come from the folder’s name and the ' + data.keepDays + '-day setting, or from this stick’s register when it has the backup.';
      renderTable();
    } else {
      els.info.textContent = data.configured ? 'The NAS couldn’t be read.' : 'No NAS is set up yet.';
      renderUnreachable();
    }
    renderSel();
    renderRegOnly();
  }

  // ---------- delete ----------
  // The folders that will be empty once these go, from the list main read.
  function emptiedParents(rows) {
    const set = new Set(rows.map((r) => r.id));
    const all = data.rows;
    const out = [];
    const pcs = new Set(rows.map((r) => r.jobFolder + '\u0000' + r.pc));
    for (const key of pcs) {
      const [job, pc] = key.split('\u0000');
      if (all.filter((r) => r.jobFolder === job && r.pc === pc).every((r) => set.has(r.id))) out.push(pc);
    }
    const jobs = new Set(rows.map((r) => r.jobFolder));
    for (const job of jobs) if (all.filter((r) => r.jobFolder === job).every((r) => set.has(r.id))) out.push(job);
    return out;
  }
  function detailOf(r) {
    const bits = [];
    bits.push(r.kind === 'Image' ? 'Full image' : ('File backup' + (r.marks.includes('notcomplete') ? ', not complete' : '') + (r.marks.includes('infected') ? ', may be infected' : '')));
    if (r.kind === 'Files' && r.files != null) bits.push(plural(r.files, 'file'));
    if (r.bytes != null) bits.push(fmt(r.bytes));
    bits.push('was due ' + ukDay(r.deleteAfter));
    return bits.join(' · ');
  }
  function quoteList(names) {
    const q = names.map((x) => (/\s/.test(x) ? '“' + x + '”' : x));
    return q.length <= 1 ? (q[0] || '') : q.slice(0, -1).join(', ') + ' and ' + q[q.length - 1];
  }
  async function confirmDelete(ids) {
    if (deleting) return;
    const rows = ids.map(rowById).filter((r) => r && r.due);
    if (!rows.length) return;
    const n = rows.length;
    const parents = emptiedParents(rows);
    const tickets = Array.from(new Set(rows.map((r) => r.ticket)));
    const oneTicket = tickets.length === 1 && tickets[0] ? tickets[0] : '';
    const day = ukDay(todayIso());
    const noteBox = oneTicket && window.syncro && window.syncro.postNote
      ? { label: 'Add a private note to ticket #' + oneTicket + ': “Backups deleted from the NAS on ' + day + '.”', checked: true } : null;
    const go = await window.tmConfirm({
      title: 'Delete ' + plural(n, 'backup') + ' from the NAS?',
      message: (n === 1 ? 'This folder, and everything in it, is deleted from the NAS.' : 'These folders, and everything in them, are deleted from the NAS.') + ' This can’t be undone.',
      items: rows.map((r) => ({ title: pathOf(r), detail: detailOf(r) })),
      note: (parents.length ? (parents.length === 1 ? 'The folder ' : 'The folders ') + quoteList(parents) + (parents.length === 1 ? ' is' : ' are') + ' removed too, if nothing else is left in ' + (parents.length === 1 ? 'it' : 'them') + '. ' : '') + 'No other backup is touched.',
      checks: noteBox ? [noteBox] : [],
      danger: true,
      deleteStyle: true,
      okLabel: 'Delete ' + plural(n, 'backup'),
    });
    if (!go) return;
    await runDelete(rows, noteBox ? noteBox.checked : false, oneTicket);
  }
  const REASONS = {
    refused: (p) => 'The NAS refused to delete ' + p + '. The NAS account may not be allowed to delete files. Check the account’s permissions on the backups share, then try again.',
    changed: (p) => p + ' changed after the list was read (a backup may have carried on into it). Read the list again before deleting it.',
    gone: (p) => p + ' isn’t on the NAS any more. Someone may have deleted it already. Read the list again.',
    link: (p) => p + ' is reached through a link on the NAS, so TM Toolset won’t delete it. Delete it on the NAS itself if it should go.',
    notdue: (p) => p + ' isn’t past its delete-by date any more, so it was left alone.',
    bad: (p) => p + ' isn’t named like a backup folder, so it was left alone.',
    unknown: (p) => p + ' isn’t in the list any more. Read the list again.',
  };
  async function runDelete(rows, wantNote, oneTicket) {
    deleting = true;
    els.delBtn.disabled = true;
    els.read.disabled = true;
    els.result.textContent = '';
    const working = el('p', 'muted', 'Deleting ' + plural(rows.length, 'backup') + ' from the NAS…');
    els.result.appendChild(working);
    let res = null;
    try { res = await window.backup.navDeleteStored({ ids: rows.map((r) => r.id) }); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    deleting = false;
    els.delBtn.disabled = false;
    els.read.disabled = false;
    els.result.textContent = '';
    if (!res || !res.ok) {
      const box = el('div', 'bk-panel bk-result bk-result--bad');
      box.appendChild(el('h4', null, 'Nothing was deleted'));
      box.appendChild(el('p', null, ((res && res.error) || 'The NAS did not answer.') + ' Check the NAS can be reached, then try again.'));
      els.result.appendChild(box);
      focusResult();
      return;
    }
    const d = res.data;
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const x of d.deleted) ticked.delete(x.id);
    let noteText = '';
    if (d.deleted.length && wantNote && oneTicket) noteText = await postNote(oneTicket, d, byId);
    if (d.deleted.length) {
      const freed = d.deleted.reduce((s, x) => s + (Number(x.bytes) || 0), 0);
      const box = el('div', 'bk-panel bk-result bk-result--ok');
      box.appendChild(el('h4', null, plural(d.deleted.length, 'backup') + ' deleted'));
      box.appendChild(el('p', null, fmt(freed) + ' freed on the NAS.' + (noteText ? ' ' + noteText : '')));
      box.appendChild(el('p', 'muted', d.registerProblem
        ? 'This stick’s register couldn’t be updated. Check the USB stick is plugged in and not full.'
        : (d.registerMarked ? 'This stick’s register now shows ' + (d.deleted.length === 1 ? 'it' : (d.registerMarked >= d.deleted.length ? 'them' : d.registerMarked + ' of them')) + ' as deleted on ' + ukDay(d.deletedOn) + '.' + (d.registerMarked < d.deleted.length ? ' The others weren’t in it (taken with another stick).' : '') : 'This stick’s register didn’t list ' + (d.deleted.length === 1 ? 'it' : 'them') + ' (taken with another stick), so it is unchanged.')));
      els.result.appendChild(box);
    }
    if (d.failed.length) {
      const box = el('div', 'bk-panel bk-result bk-result--bad');
      box.setAttribute('role', 'alert');
      box.appendChild(el('h4', null, d.failed.length === 1 ? '1 backup couldn’t be deleted' : n0(d.failed.length) + ' backups couldn’t be deleted'));
      for (const f of d.failed) {
        const r = byId.get(f.id);
        const p = el('p');
        p.textContent = (REASONS[f.reason] || REASONS.refused)(r ? pathOf(r) : 'A backup');
        box.appendChild(p);
      }
      if (d.deleted.length) box.appendChild(el('p', 'muted', 'The others were deleted. ' + (d.failed.length === 1 ? 'This one is still there and still shows as due.' : 'These are still there and still show as due.')));
      const acts = el('div', 'bk-actions');
      const retry = d.failed.filter((f) => f.reason === 'refused').map((f) => f.id);
      if (retry.length) {
        const again = btn('btn btn--sm', 'Try again');
        again.addEventListener('click', () => confirmDelete(retry));
        acts.appendChild(again);
      }
      const first = d.failed.map((f) => byId.get(f.id)).find(Boolean);
      if (first) {
        const open = btn('btn btn--sm btn--ghost', 'Open the folder on the NAS');
        open.addEventListener('click', async () => {
          const r2 = await window.backup.navOpenStored({ id: first.id });
          if (!r2 || !r2.ok) toast((r2 && r2.error) || 'The folder could not be opened.');
        });
        acts.appendChild(open);
      }
      box.appendChild(acts);
      els.result.appendChild(box);
    }
    await load(true);
    focusResult();
  }
  // The Delete button that was pressed has gone with the list, so the keyboard
  // goes to what happened (the first result heading) instead of the page top.
  function focusResult() {
    setTimeout(() => {
      const h = els.result && els.result.querySelector('h4');
      if (!h) return;
      h.tabIndex = -1;
      try { h.focus(); } catch { /* ignore */ }
    }, 30);
  }
  // The ticket note: counts only, never a name or a folder.
  async function postNote(number, d, byId) {
    try {
      const res = await window.syncro.lookup({ number });
      const tk = res && res.ok && res.ticket;
      if (!tk || !tk.id) return 'No note was added to ticket #' + number + ': it could not be found in Syncro.';
      const cur = currentTicket();
      if (cur && String(cur.number) === String(number) && window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Send this to the ticket'))) return 'No note was added to ticket #' + number + '.';
      const files = d.deleted.filter((x) => { const r = byId.get(x.id); return r && r.kind === 'Files'; }).length;
      const images = d.deleted.length - files;
      const freed = d.deleted.reduce((s, x) => s + (Number(x.bytes) || 0), 0);
      const esc = window.tmEsc || ((x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
      const what = [files ? plural(files, 'file backup') : '', images ? plural(images, 'full image') : ''].filter(Boolean).join(' and ');
      const html = '<p><strong>' + esc('Backups deleted from the NAS on ' + ukDay(d.deletedOn) + '.') + '</strong></p><ul><li>' + esc(what + ', ' + fmt(freed) + '.') + '</li></ul>';
      const r = await window.syncro.postNote({ ticketId: tk.id, subject: 'TM Toolset — Backups deleted from the NAS', body: html, hidden: true });
      return r && r.ok ? 'A private note was added to ticket #' + number + '.' : 'No note was added to ticket #' + number + ': Syncro did not accept it. Add one by hand.';
    } catch { return 'No note was added to ticket #' + number + '. Add one by hand.'; }
  }

  function wire() {
    els.list = $('#bkStoredList');
    if (!els.list) return;
    els.info = $('#bkStoredInfo');
    els.read = $('#bkStoredRead');
    els.status = $('#bkStoredStatus');
    els.result = $('#bkStoredResult');
    els.filters = $('#bkStoredFilters');
    els.dueBtn = $('#bkStoredDue');
    els.allBtn = $('#bkStoredAll');
    els.dueN = $('#bkStoredDueN');
    els.allN = $('#bkStoredAllN');
    els.sel = $('#bkStoredSel');
    els.selText = $('#bkStoredSelText');
    els.delBtn = $('#bkStoredDelete');
    els.regOnly = $('#bkStoredRegOnly');
    els.legend = $('#bkStoredLegend');
    els.legendNoMan = $('#bkStoredLegendNoMan');
    els.read.addEventListener('click', () => load(false));
    els.dueBtn.addEventListener('click', () => { view = 'due'; render(); });
    els.allBtn.addEventListener('click', () => { view = 'all'; render(); });
    els.delBtn.addEventListener('click', () => confirmDelete(Array.from(ticked)));
    window.addEventListener('tm-backup-sub', (e) => {
      if (e.detail === 'stored') { if (!loadedOnce) load(false); else render(); }
    });
    // After the rest of the app has started (prefetch first), once a day.
    setTimeout(startupCheck, 8000);
  }

  window.TMStoredBackups = { reload: () => load(false) };
  window.addEventListener('DOMContentLoaded', wire);
})();
