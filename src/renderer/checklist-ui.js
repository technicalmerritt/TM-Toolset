'use strict';

// Intake / QC checklists. Per-ticket, saved to a portable sidecar JSON via the
// main process. The item *definitions* live here (renderer) so they can evolve
// without a data migration — stored data only keys items by id + state/note.
(function () {
  const INTAKE = [
    { id: 'powers-on', label: 'Powers on' },
    { id: 'boots', label: 'Boots to Windows / OS' },
    { id: 'screen', label: 'Screen intact — no cracks / dead pixels' },
    { id: 'physical', label: 'Physical condition noted (dents / scratches)' },
    { id: 'liquid', label: 'No signs of liquid damage' },
    { id: 'adapter', label: 'Power adapter / charger received' },
    { id: 'accessories', label: 'Other accessories received (bag, dongles…)' },
    { id: 'creds', label: 'Login password / PIN provided' },
    { id: 'bootpw', label: 'BIOS / boot password noted (if any)' },
    { id: 'data', label: 'Customer data present — do not wipe' },
    { id: 'backup', label: 'Backup required before work' },
  ];
  const QC = [
    { id: 'boots-clean', label: 'Powers on & boots cleanly' },
    { id: 'issue-resolved', label: 'Reported issue resolved & verified' },
    { id: 'updates', label: 'Windows / OS updates applied' },
    { id: 'drivers', label: 'No Device Manager errors' },
    { id: 'defender', label: 'Antivirus / Defender active & updated' },
    { id: 'wifi', label: 'Wi-Fi / network connects' },
    { id: 'audio', label: 'Audio output works' },
    { id: 'usb', label: 'USB ports tested' },
    { id: 'input', label: 'Keyboard & trackpad / mouse tested' },
    { id: 'battery', label: 'Battery health acceptable (laptops)' },
    { id: 'storage', label: 'Drive health OK (SMART)' },
    { id: 'temps', label: 'Thermals / fans OK' },
    { id: 'cleanup', label: 'Temp files & tech tools removed' },
    { id: 'data-intact', label: 'Customer data intact' },
    { id: 'physical-clean', label: 'Device cleaned physically' },
  ];
  const DEFS = { intake: INTAKE, qc: QC };
  // Items about passwords: the note box must not invite typing the password.
  const NO_SECRET = { creds: true, bootpw: true };
  const LABEL = {};
  for (const k of Object.keys(DEFS)) for (const it of DEFS[k]) LABEL[k + '/' + it.id] = it.label;

  let els = {};
  let state = emptyState();
  let currentKey = null;      // the ticket id (or null) this in-memory state belongs to
  let currentMeta = { number: null, customerName: null }; // identity of currentKey's ticket, captured at load so a flush during a switch stamps the OUTGOING ticket, not the new active one
  let saveTimer = null;
  let suppress = false;       // true while we populate the DOM, so it doesn't trigger a save
  let holdFor = null;         // "Not now": the walk-in ticks stay on screen, unsaved, while this ticket is loaded
  let asking = false;         // the carry-over question is on screen

  const NO_TICKET_TEXT = 'No ticket loaded: this checklist is not saved. Load a ticket in the top bar to keep it with the job.';
  function emptyState() { return { intake: { items: {}, note: '' }, qc: { items: {}, note: '' } }; }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function ticketId() { const t = window.activeTicket && window.activeTicket.get(); return (t && t.id) || null; }

  function stateLabel(st) { return st === 'ok' ? 'OK' : st === 'issue' ? 'Issue' : st === 'na' ? 'N/A' : ''; }

  // ---------- rendering ----------
  function itemHtml(section, def, cur) {
    const st = (cur && cur.state) || '';
    const note = (cur && cur.note) || '';
    const btn = (val, sym, title) =>
      '<button type="button" class="ck-st ck-st--' + val + (st === val ? ' ck-st--active' : '') +
      '" data-st="' + val + '" title="' + title + '" aria-label="' + title + '" aria-pressed="' + (st === val) + '">' + sym + '</button>';
    return '<div class="ck-item" data-id="' + esc(def.id) + '">' +
      '<div class="ck-item__row">' +
        '<span class="ck-item__label">' + esc(def.label) + '</span>' +
        '<div class="ck-item__states">' + btn('ok', '&#10003;', 'OK / Yes') + btn('issue', '!', 'Issue / No') + btn('na', 'N/A', 'Not applicable') + '</div>' +
      '</div>' +
      '<input class="ck-item__note" type="text" maxlength="500" placeholder="' + (NO_SECRET[def.id] ? 'Do not type the password here' : 'Note (optional)') + '" aria-label="Note: ' + esc(def.label) + '" value="' + esc(note) + '" />' +
    '</div>';
  }

  function renderSection(section) {
    const host = section === 'intake' ? els.intakeList : els.qcList;
    if (!host) return;
    const items = state[section].items || {};
    host.innerHTML = DEFS[section].map((def) => itemHtml(section, def, items[def.id])).join('');
  }

  function renderAll() {
    suppress = true;
    renderSection('intake');
    renderSection('qc');
    if (els.intakeNote) els.intakeNote.value = state.intake.note || '';
    if (els.qcNote) els.qcNote.value = state.qc.note || '';
    suppress = false;
    updateBadges();
  }

  function sectionStats(section, from) {
    const items = ((from || state)[section] || {}).items || {};
    let set = 0, issues = 0;
    for (const def of DEFS[section]) {
      const st = items[def.id] && items[def.id].state;
      if (st === 'ok' || st === 'na') set++;
      else if (st === 'issue') { set++; issues++; }
    }
    return { set, issues, total: DEFS[section].length };
  }

  function badgeText(s) {
    let t = s.set + '/' + s.total;
    if (s.issues) t += ' · ' + s.issues + ' issue' + (s.issues === 1 ? '' : 's');
    return t;
  }

  // Does any item carry content worth sending? Mirrors rowsHtml()'s inclusion
  // rule (a state OR a per-item note) so the Send button enables whenever the
  // posted report would have rows — an item with only a note counts too.
  function sectionHasContent(section) {
    const items = state[section].items || {};
    for (const def of DEFS[section]) {
      const v = items[def.id];
      if (v && (v.state || (v.note || '').trim())) return true;
    }
    return (state[section].note || '').trim() ? true : false;
  }

  function updateBadges() {
    const i = sectionStats('intake'), q = sectionStats('qc');
    if (els.intakeBadge) { els.intakeBadge.textContent = badgeText(i); els.intakeBadge.className = 'ck-badge' + (i.issues ? ' ck-badge--issue' : i.set === i.total ? ' ck-badge--done' : ''); }
    if (els.qcBadge) { els.qcBadge.textContent = badgeText(q); els.qcBadge.className = 'ck-badge' + (q.issues ? ' ck-badge--issue' : q.set === q.total ? ' ck-badge--done' : ''); }
    const any = sectionHasContent('intake') || sectionHasContent('qc');
    if (els.post) els.post.disabled = !any;
  }

  // ---------- the guided job's "Customer's files on it" answer ----------
  // Intake "Customer data present" (Yes / No) answers it, and "Backup required"
  // (Yes) means the files matter too. N/A or nothing ticked leaves it to the
  // job's careful default. changed: the technician has just ticked one of them,
  // so it replaces an answer chosen by hand on the job.
  function intakeFacts() {
    const items = state.intake.items || {};
    const data = items.data && items.data.state;
    const backup = items.backup && items.backup.state;
    let files;
    if (backup === 'ok' || data === 'ok') files = true;
    else if (data === 'issue') files = false;
    return { data: files, backupRequired: backup === 'ok' };
  }
  function tellJob(changed) {
    if (!window.TMJobs || !window.TMJobs.fact) return;
    const f = intakeFacts();
    try {
      window.TMJobs.fact('data', f.data, { from: 'intake', changed: !!changed });
      window.TMJobs.fact('backupRequired', f.backupRequired, { from: 'intake' });
    } catch (e) { /* the checklist works without a job */ }
  }

  // ---------- persistence ----------
  function markSaved(txt) { if (els.saved) els.saved.textContent = txt || ''; }

  function queueSave() {
    if (suppress) return;
    updateBadges();
    markSaved('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(doSave, 600);
  }

  async function doSave() {
    const key = currentKey;
    const js = { intake: sectionStats('intake'), qc: sectionStats('qc') }; // counts as saved
    // No ticket: nothing is written to the stick. The ticks stay on screen for
    // this session only, so they can never follow the stick to another customer.
    if (key == null) {
      markSaved('Not saved (no ticket)');
      if (window.TMJobs) for (const k of ['intake', 'qc']) if (js[k].set) window.TMJobs.signal(k, { text: js[k].set + ' of ' + js[k].total + ' ticked', kind: js[k].issues ? 'warn' : js[k].set === js[k].total ? 'ok' : '', done: js[k].set === js[k].total });
      return;
    }
    try {
      const res = await window.checklist.save({ ticketId: key, data: payload() });
      // Ignore a late save that returns after the ticket changed.
      if (key !== currentKey) return;
      markSaved(res && res.ok ? 'Saved' : 'Save failed');
      if (res && res.ok && window.TMJobs) for (const k of ['intake', 'qc']) if (js[k].set) window.TMJobs.signal(k, { text: js[k].set + ' of ' + js[k].total + ' ticked', kind: js[k].issues ? 'warn' : js[k].set === js[k].total ? 'ok' : '', done: js[k].set === js[k].total });
    } catch (e) { if (key === currentKey) markSaved('Save failed'); }
  }

  function payload() {
    // Stamp the metadata of the ticket this state BELONGS to (currentKey), captured
    // at load — NOT the live active ticket. Otherwise a flush during a ticket switch
    // saves the outgoing ticket's checklist under the incoming ticket's number/customer
    // (cross-customer bleed into the persisted sidecar).
    return {
      intake: state.intake,
      qc: state.qc,
      ticketNumber: currentMeta.number, // the customer's name is never stored; the ticket has it
    };
  }

  function normalize(data) {
    const out = emptyState();
    if (!data || typeof data !== 'object') return out;
    for (const section of ['intake', 'qc']) {
      const src = data[section] || {};
      out[section].note = typeof src.note === 'string' ? src.note : '';
      const items = (src.items && typeof src.items === 'object') ? src.items : {};
      for (const def of DEFS[section]) {
        const v = items[def.id];
        if (v && typeof v === 'object') {
          const st = ['ok', 'issue', 'na'].indexOf(v.state) >= 0 ? v.state : '';
          const note = typeof v.note === 'string' ? v.note : '';
          if (st || note) out[section].items[def.id] = { state: st, note };
        }
      }
    }
    return out;
  }

  // ---------- a walk-in: work done before there was a ticket (Group C, screen 24) ----------
  function anyContent(st) {
    for (const k of ['intake', 'qc']) {
      if (((st[k] && st[k].note) || '').trim()) return true;
      const items = (st[k] && st[k].items) || {};
      for (const id of Object.keys(items)) if (items[id] && (items[id].state || (items[id].note || '').trim())) return true;
    }
    return false;
  }
  const hasWalkIn = () => currentKey == null && anyContent(state);
  function countText(st) {
    const a = sectionStats('intake', st), b = sectionStats('qc', st);
    if (b.set && a.set) return a.set + ' of ' + a.total + ' intake and ' + b.set + ' of ' + b.total + ' QC ticked';
    if (b.set) return b.set + ' of ' + b.total + ' QC ticked';
    return a.set + ' of ' + a.total + ' ticked';
  }
  function dayText(ms) { const n = Number(ms); return n > 0 ? new Date(n).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }

  // The ticket in the top bar changed (or the tab was opened). A walk-in's
  // ticks are not thrown away: the app asks what to bring across.
  function ticketChanged() {
    const id = ticketId();
    if (id === currentKey) { holdFor = null; updateWalkin(); return; }
    if (holdFor != null && String(holdFor) === String(id)) { updateWalkin(); return; }
    holdFor = null;
    const walkIn = currentKey == null && id != null && (hasWalkIn() || (window.TMReport && window.TMReport.walkIn && window.TMReport.walkIn()));
    if (walkIn) { carryOver(); return; }
    loadForCurrentTicket();
  }

  async function carryOver() {
    if (asking) return;
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || t.id == null || currentKey != null) return;
    asking = true;
    try {
      const id = t.id;
      const num = String(t.number || '?');
      const checks = [];
      const hadTicks = hasWalkIn();
      if (hadTicks) checks.push({ key: 'checklist', label: 'Intake checklist (' + countText(state) + ')', detail: 'Saved with ticket #' + num + ' on the stick.', checked: true });
      checks.push({ key: 'report', label: 'Customer report: fill in the customer and ticket number', checked: true });
      const ok = window.tmConfirm ? await window.tmConfirm({
        title: 'Bring this visit’s work to ticket #' + num + '?',
        message: (t.customerName ? t.customerName + ' · ' : '') + 'done before a ticket was loaded',
        checks, okLabel: 'Bring it across', cancelLabel: 'Not now',
      }) : false;
      const now = window.activeTicket && window.activeTicket.get();
      if (!now || String(now.id) !== String(id) || currentKey != null) return; // the ticket changed while asking
      const want = (k) => { const c = checks.find((x) => x.key === k); return !!(c && c.checked); };
      if (!ok) {
        // "Not now": the ticks stay on screen, unsaved, until the app closes.
        if (hadTicks) { holdFor = id; updateWalkin(); updateScope(); }
        else loadForCurrentTicket();
        return;
      }
      if (want('report') && window.TMReport && window.TMReport.fillFrom) window.TMReport.fillFrom(now);
      if (!hadTicks || !want('checklist')) { holdFor = hadTicks ? id : null; if (hadTicks) { updateWalkin(); updateScope(); } else loadForCurrentTicket(); return; }
      // Does the ticket already have a saved checklist?
      let saved = null;
      try { const res = await window.checklist.get({ ticketId: id }); saved = res && res.ok ? res.data : null; } catch { saved = null; }
      const again = window.activeTicket && window.activeTicket.get();
      if (!again || String(again.id) !== String(id) || currentKey != null) return;
      let use = state;
      const savedState = normalize(saved);
      if (saved && anyContent(savedState)) {
        const day = dayText(saved.updatedAt);
        const keepScreen = window.tmConfirm ? await window.tmConfirm({
          title: 'Ticket #' + num + ' already has an intake checklist' + (day ? ', saved ' + day : ''),
          message: 'Keep the one on screen (' + countText(state) + '), or use the saved one (' + countText(savedState) + ')? The other one is not kept.',
          okLabel: 'Keep the one on screen', cancelLabel: 'Use the saved one',
        }) : false;
        const still = window.activeTicket && window.activeTicket.get();
        if (!still || String(still.id) !== String(id) || currentKey != null) return;
        use = keepScreen ? state : savedState;
      }
      // The walk-in's ticks now belong to this ticket and are saved with it.
      holdFor = null;
      currentKey = id;
      currentMeta = { number: t.number || null, customerName: t.customerName || null };
      state = use;
      renderAll();
      tellJob(false);
      updateScope();
      updateWalkin();
      if (els.del) els.del.textContent = 'Delete this checklist';
      clearTimeout(saveTimer); saveTimer = null;
      await doSave();
    } finally { asking = false; }
  }

  function updateScope() {
    if (!els.scope) return;
    const t = window.activeTicket && window.activeTicket.get();
    if (holdFor != null && t && String(t.id) === String(holdFor)) { els.scope.textContent = 'Not saved: these ticks were made before ticket #' + t.number + ' was loaded.'; return; }
    els.scope.textContent = (t && currentKey != null)
      ? ('Checklist for ticket #' + t.number + (t.customerName ? ' — ' + t.customerName : ''))
      : NO_TICKET_TEXT;
  }
  // The amber box with a way on: pick or create a ticket, or bring the ticks across.
  function updateWalkin() {
    if (!els.walk) return;
    const t = window.activeTicket && window.activeTicket.get();
    const held = holdFor != null && t && String(t.id) === String(holdFor) && currentKey == null;
    const none = !t && currentKey == null;
    els.walk.hidden = !(held || none);
    if (els.walk.hidden) return;
    els.walkTitle.textContent = held ? 'Not saved: made before ticket #' + t.number + ' was loaded' : 'Not saved: no ticket is loaded';
    els.walkText.textContent = held ? 'Your ticks are kept until you close the app. Bring them across to keep them with ticket #' + t.number + '.'
      : 'Your ticks are kept until you close the app. Pick or create a ticket to keep this checklist with the job.';
    els.pick.hidden = held; els.create.hidden = held; els.carry.hidden = !held;
  }

  async function loadForCurrentTicket() {
    // Flush any pending debounced edit for the ticket we're leaving, so a quick
    // edit-then-switch can't drop the last change (state is about to be replaced).
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; if (currentKey != null) { try { await window.checklist.save({ ticketId: currentKey, data: payload() }); } catch (e) { /* ignore */ } } }
    const key = ticketId();
    currentKey = key;
    const at = window.activeTicket && window.activeTicket.get();
    currentMeta = { number: (at && at.number) || null, customerName: (at && at.customerName) || null };
    markSaved('Loading…');
    if (key == null) {
      state = emptyState(); // a checklist with no ticket always starts blank
    } else {
      try {
        const res = await window.checklist.get({ ticketId: key });
        if (key !== currentKey) return; // ticket changed while loading
        state = normalize(res && res.data);
      } catch (e) { state = emptyState(); }
    }
    renderAll();
    tellJob(false);
    const t = window.activeTicket && window.activeTicket.get();
    if (els.scope) {
      // textContent already neutralises markup — esc() here would double-escape
      // (e.g. "Marks & Spencer" would show as "Marks &amp; Spencer").
      els.scope.textContent = t
        ? ('Checklist for ticket #' + t.number + (t.customerName ? ' — ' + t.customerName : ''))
        : NO_TICKET_TEXT;
    }
    if (els.del) els.del.textContent = key == null ? 'Clear checklist' : 'Delete this checklist';
    holdFor = null;
    updateWalkin();
    markSaved('');
  }

  // ---------- events ----------
  function onListClick(section, e) {
    const btn = e.target.closest('.ck-st');
    if (!btn) return;
    const itemEl = btn.closest('.ck-item');
    if (!itemEl) return;
    const id = itemEl.dataset.id;
    const val = btn.dataset.st;
    const items = state[section].items;
    const cur = items[id] || { state: '', note: '' };
    cur.state = (cur.state === val) ? '' : val; // click the active one again to clear
    items[id] = cur;
    // Repaint just this item's buttons.
    for (const b of itemEl.querySelectorAll('.ck-st')) {
      const on = b.dataset.st === cur.state;
      b.classList.toggle('ck-st--active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    if (section === 'intake' && (id === 'data' || id === 'backup')) tellJob(true);
    queueSave();
  }

  function onListInput(section, e) {
    const inp = e.target.closest('.ck-item__note');
    if (!inp) return;
    const itemEl = inp.closest('.ck-item');
    if (!itemEl) return;
    const id = itemEl.dataset.id;
    const items = state[section].items;
    const cur = items[id] || { state: '', note: '' };
    cur.note = inp.value;
    items[id] = cur;
    queueSave();
  }

  function showSub(name) {
    for (const b of document.querySelectorAll('#panel-checklist .ck-tab')) b.classList.toggle('ck-tab--active', b.dataset.cksub === name);
    if (els.intakeSec) els.intakeSec.hidden = name !== 'intake';
    if (els.qcSec) els.qcSec.hidden = name !== 'qc';
  }

  function doPost() {
    // The on-screen checklist belongs to currentKey (captured at load). The panel
    // does NOT auto-reload while its tab is already open, so if the active ticket
    // changed in the top bar since load, tmSyncroPost would send THIS ticket's
    // checklist to the DIFFERENT live ticket — a cross-customer bleed into Syncro.
    // Refuse and tell the tech to reopen the tab, mirroring getForReport()'s guard.
    if (ticketId() !== currentKey) {
      const t = document.getElementById('toast');
      if (t) {
        t.textContent = 'This checklist is for ticket #' + (currentMeta.number || '?') + '. Reopen the Checklists tab to load the current ticket before posting.';
        t.className = 'toast toast--show toast--error';
        clearTimeout(doPost._t); doPost._t = setTimeout(() => (t.className = 'toast'), 4200);
      }
      return;
    }
    if (window.tmSyncroPost) window.tmSyncroPost(els.post, 'TM Toolset — Intake / QC checklist', buildSyncroHtml());
    else {
      const t = document.getElementById('toast');
      if (t) {
        t.textContent = 'Syncro isn’t available — check the connection in Settings.';
        t.className = 'toast toast--show toast--error';
        clearTimeout(doPost._t); doPost._t = setTimeout(() => (t.className = 'toast'), 4200);
      }
    }
  }

  // Delete the saved checklist for the loaded ticket (or just clear the screen
  // when no ticket is loaded, where nothing was saved in the first place).
  async function doDelete() {
    const key = currentKey;
    const held = key == null && holdFor != null;
    if (ticketId() !== key && !held) { loadForCurrentTicket(); return; }
    const ok = window.tmConfirm ? await window.tmConfirm({
      title: key == null ? 'Clear this checklist?' : 'Delete this checklist?',
      message: key == null
        ? 'All ticks and notes on screen will be cleared.'
        : 'The saved intake and QC checklist for ticket #' + (currentMeta.number || '?') + ' will be removed from the USB stick. Anything already sent to Syncro stays on the ticket.',
    }) : true;
    if (!ok || key !== currentKey) return;
    clearTimeout(saveTimer); saveTimer = null;
    if (key != null) {
      let res = null;
      try { res = await window.checklist.delete({ ticketId: key }); } catch (e) { res = null; }
      if (key !== currentKey) return;
      if (!res || !res.ok) { markSaved((res && res.error) || 'Could not delete'); return; }
    }
    state = emptyState();
    renderAll();
    tellJob(false);
    markSaved(key == null ? 'Cleared' : 'Deleted');
    // The walk-in's ticks were cleared: the loaded ticket's own checklist shows now.
    if (held) { holdFor = null; loadForCurrentTicket(); }
  }

  function rowsHtml(section) {
    const items = state[section].items || {};
    let rows = '';
    for (const def of DEFS[section]) {
      const v = items[def.id];
      const st = v && v.state;
      if (!st && !(v && v.note)) continue;
      const cls = st === 'ok' ? 'good' : st === 'issue' ? 'bad' : 'warn';
      const word = stateLabel(st) || '—';
      rows += '<tr><td style="padding:3px 8px;border-bottom:1px solid #eceff3">' + esc(def.label) + '</td>' +
        '<td style="padding:3px 8px;border-bottom:1px solid #eceff3"><b style="color:' + (cls === 'good' ? '#1f7a44' : cls === 'bad' ? '#b91c1c' : '#b45309') + '">' + esc(word) + '</b></td>' +
        '<td style="padding:3px 8px;border-bottom:1px solid #eceff3;color:#444">' + esc((v && v.note) || '') + '</td></tr>';
    }
    return rows;
  }

  function sectionTable(title, section, note) {
    const rows = rowsHtml(section);
    if (!rows && !(note || '').trim()) return '';
    return '<h3 style="margin:14px 0 4px">' + esc(title) + '</h3>' +
      (rows ? '<table style="border-collapse:collapse;width:100%;font-size:13px"><tbody>' + rows + '</tbody></table>' : '') +
      ((note || '').trim() ? '<p style="margin:6px 0;white-space:pre-wrap"><i>' + esc(note) + '</i></p>' : '');
  }

  function buildSyncroHtml() {
    return sectionTable('Intake', 'intake', state.intake.note) + sectionTable('QC / handback', 'qc', state.qc.note);
  }

  // Guarded hook the Customer Report uses. section: 'qc' (the default) or
  // 'intake' (condition on arrival). Returns the rows worth showing, or null if
  // nothing is set — the report renders exactly as before then. The notes on
  // the password items are never passed on.
  function getForReport(section) {
    try {
      const sec = section === 'intake' ? 'intake' : 'qc';
      // Only surface the checklist that belongs to the ticket currently loaded,
      // so a previous job's checks can never bleed into another customer's report.
      if (ticketId() !== currentKey) return null;
      const items = state[sec].items || {};
      const list = [];
      for (const def of DEFS[sec]) {
        const v = items[def.id];
        if (v && (v.state === 'ok' || v.state === 'issue')) list.push({ id: def.id, label: def.label, state: v.state, note: NO_SECRET[def.id] ? '' : (v.note || '') });
      }
      const note = (state[sec].note || '').trim();
      if (!list.length && !note) return null;
      return { items: list, note };
    } catch (e) { return null; }
  }

  window.tmChecklist = { getForReport };

  window.addEventListener('DOMContentLoaded', () => {
    els.intakeList = document.getElementById('ckIntakeList');
    els.qcList = document.getElementById('ckQcList');
    els.intakeNote = document.getElementById('ckIntakeNote');
    els.qcNote = document.getElementById('ckQcNote');
    els.intakeBadge = document.getElementById('ckIntakeBadge');
    els.qcBadge = document.getElementById('ckQcBadge');
    els.intakeSec = document.getElementById('ck-intake');
    els.qcSec = document.getElementById('ck-qc');
    els.saved = document.getElementById('ckSaved');
    els.scope = document.getElementById('ckScope');
    els.post = document.getElementById('ckPost');
    els.del = document.getElementById('ckDelete');
    els.walk = document.getElementById('ckWalkin');
    els.walkTitle = document.getElementById('ckWalkinTitle');
    els.walkText = document.getElementById('ckWalkinText');
    els.pick = document.getElementById('ckPick');
    els.create = document.getElementById('ckCreate');
    els.carry = document.getElementById('ckCarry');
    if (!els.intakeList) return;
    if (els.pick) els.pick.addEventListener('click', () => { if (window.activeTicket && window.activeTicket.openPicker) window.activeTicket.openPicker(els.pick); });
    if (els.create) els.create.addEventListener('click', () => { if (window.tmTicketCreate) window.tmTicketCreate.open(els.create); });
    if (els.carry) els.carry.addEventListener('click', () => { holdFor = null; carryOver(); });

    renderAll();

    els.intakeList.addEventListener('click', (e) => onListClick('intake', e));
    els.qcList.addEventListener('click', (e) => onListClick('qc', e));
    els.intakeList.addEventListener('input', (e) => onListInput('intake', e));
    els.qcList.addEventListener('input', (e) => onListInput('qc', e));
    if (els.intakeNote) els.intakeNote.addEventListener('input', () => { state.intake.note = els.intakeNote.value; queueSave(); });
    if (els.qcNote) els.qcNote.addEventListener('input', () => { state.qc.note = els.qcNote.value; queueSave(); });
    for (const b of document.querySelectorAll('#panel-checklist .ck-tab')) b.addEventListener('click', () => showSub(b.dataset.cksub));
    if (els.post) els.post.addEventListener('click', doPost);
    if (els.del) els.del.addEventListener('click', doDelete);

    // Load (or reload for the current ticket) whenever the tab is opened — the
    // ticket in the bar may have changed since last time.
    const tab = document.querySelector('.tab[data-tab="checklist"]');
    if (tab) tab.addEventListener('click', () => { if (ticketId() !== currentKey) ticketChanged(); });

    // First load (handles the case where the app reopens on this tab).
    loadForCurrentTicket();

    // Keep the panel synced when the active ticket changes in the top bar, even
    // while this tab is already open — otherwise it would keep showing (and the
    // Post button could send) a previous ticket's checklist. The guard mirrors
    // the tab-click handler; onChange fires once immediately on subscribe, which
    // the guard no-ops (currentKey already equals the live ticket after first load).
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange(() => { if (ticketId() !== currentKey || holdFor != null) ticketChanged(); });
    }
  });
})();
