'use strict';

// Settings > Data on this stick.
//
// One row per store the stick holds (counts, oldest date, keep period), a
// Delete... button on each, and "Delete everything about jobs and customers".
// Main sends counts, dates and sizes only: no names, ticket numbers, serials
// or file names ever reach this page. A delete sends a store id and a number
// of days, nothing else, and main asks again in a native dialog before
// anything goes. Nothing is written to localStorage or sessionStorage here.
// The page is not filled while PC Builder's Customer view is showing.
(function () {
  // What each store is called on this page and what kind of data it holds.
  const STORES = {
    'pcb-saved': { what: 'Saved PC builds', label: 'saved PC builds', holds: 'Customer names', tone: 'warn' },
    checklists: { what: 'Intake and QC checklists', label: 'intake and QC checklists', holds: 'Ticket numbers', tone: 'flat' },
    'job-records': { what: 'Job records for customer reports', label: 'job records', holds: 'Ticket numbers, technician name, program names, notes for the customer', tone: 'flat' },
    'activity-log': { what: 'Activity log', label: 'activity log entries', holds: 'Ticket numbers', tone: 'flat' },
    identity: { what: 'Board identity cards', label: 'board identity cards', holds: 'Device serials', tone: 'flat' },
    jobs: { what: 'Guided job progress', label: 'guided job progress', holds: 'Nothing personal', tone: 'ok' },
    'settings-copies': { what: 'Old copies of the settings file', label: 'old copies of the settings file', holds: 'Saved keys', tone: 'bad' },
    'pcb-history': { what: 'PC Builder history', label: 'PC Builder history', holds: 'Ticket numbers', tone: 'flat' },
    bitlocker: { what: 'Saved BitLocker recovery keys', label: 'saved BitLocker recovery keys', holds: 'Recovery keys', tone: 'bad' },
    'data-copies': { what: 'Copies of damaged data files', label: 'copies of damaged data files', holds: 'Customer names', tone: 'warn' },
    'backup-register': { what: 'Register of NAS backups', label: 'entries in the register of NAS backups', holds: 'Ticket numbers', tone: 'flat' },
    feedback: { what: 'Feedback notes and voice memos', label: 'feedback notes and voice memos', holds: 'Your own notes', tone: 'flat' },
    'parts-history': { what: 'Parts search history', label: 'parts search history', holds: 'Nothing personal', tone: 'ok' },
    signatures: { what: 'Power signatures', label: 'power signatures', holds: 'Device notes', tone: 'flat' },
    'firmware-extracted': { what: 'Unpacked BIOS packages', label: 'unpacked BIOS packages', holds: 'Nothing personal', tone: 'ok' },
    'scam-jobs': { what: 'Scam recovery job folders', label: 'closed scam recovery job folders', holds: 'Windows account names, ticket numbers, program names', tone: 'warn' },
    'scam-cases': { what: 'Scam case records', label: 'scam case records', holds: 'Nothing personal', tone: 'ok' },
    'scam-suggestions': { what: 'Scam library suggestions', label: 'scam library suggestions', holds: 'Your own notes', tone: 'flat' },
    'ask-questions': { what: 'Saved questions for Claude', label: 'saved questions for Claude', holds: 'Details of customers’ PCs, with names removed', tone: 'flat' },
  };
  const SERVICES = { syncro: 'Syncro token', emsisoft: 'Emsisoft key', ebay: 'eBay keys', target: 'Target account', github: 'GitHub token', nas: 'NAS password', claude: 'Claude key' };

  const UNREAD = 'Some lists could not be read, so they are marked “Not read”. Check the USB stick is still plugged in, then open this page again.';
  const $ = (id) => document.getElementById(id);
  const isStore = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(STORES, id);
  let card = null, rowsEl = null, statusEl = null, allBtn = null;
  let items = [];       // the last summary from main
  let busy = false;
  let loadSeq = 0;
  const rowEls = {};    // id -> { tr, items, oldest, kept, btn }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function toast(msg, isError) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 3200);
  }
  function say(msg) { if (statusEl) statusEl.textContent = msg || ''; }
  function customerView() {
    const p = document.getElementById('panel-pcbuilder');
    return (window.tmPresent ? window.tmPresent.on() : !!(p && !p.hidden && p.getAttribute('data-view') === 'customer'));
  }
  function onScreen() {
    const panel = $('panel-settings');
    return !!(card && panel && !panel.hidden && !card.hidden && !customerView());
  }

  const fmtCount = (n) => Number(n || 0).toLocaleString('en-GB');
  function fmtDate(isoText) {
    const t = Date.parse(isoText || '');
    if (!Number.isFinite(t)) return '—';
    const d = new Date(t);
    const o = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    try { return d.toLocaleDateString('en-GB', o); } catch { return d.toDateString(); }
  }
  const keptText = (k) => (k ? k + (k === 1 ? ' day' : ' days') : 'Until deleted');
  function pill(text, tone) { return el('span', 'stk-pill stk-pill--' + tone, text); }

  // The rows are built once, in main's order, and updated in place after
  // each delete, so keyboard focus stays on the button that was used.
  function rowFor(id) {
    if (rowEls[id]) return rowEls[id];
    const s = STORES[id];
    const tr = el('tr');
    const what = el('td', 'stk-what', s.what);
    const holds = el('td'); holds.appendChild(pill(s.holds, s.tone));
    const n = el('td', 'stk-r stk-num');
    const oldest = el('td', 'stk-date');
    const kept = el('td', 'stk-kept');
    const act = el('td', 'stk-r');
    const btn = el('button', 'btn btn--sm', 'Delete…');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Delete ' + s.label + '…');
    btn.addEventListener('click', () => deleteOne(id, btn));
    act.appendChild(btn);
    tr.append(what, holds, n, oldest, kept, act);
    rowEls[id] = { tr, n, oldest, kept, btn };
    return rowEls[id];
  }

  function render() {
    if (!rowsEl) return;
    const seen = new Set();
    const known = items.filter((i) => i && isStore(i.id) && !seen.has(i.id) && seen.add(i.id));
    known.forEach((i, at) => {
      const r = rowFor(i.id);
      // Only move a row that is out of place: moving it would drop keyboard focus.
      if (rowsEl.children[at] !== r.tr) rowsEl.insertBefore(r.tr, rowsEl.children[at] || null);
      // A list main could not read is never shown as empty.
      const unread = i.unreadable === true;
      r.n.textContent = unread ? 'Not read' : fmtCount(i.count);
      r.oldest.textContent = !unread && i.count ? fmtDate(i.oldest) : '—';
      r.kept.textContent = '';
      r.kept.appendChild(document.createTextNode(keptText(i.keepDays)));
      if (i.dueSoon > 0) { r.kept.appendChild(document.createTextNode(' ')); r.kept.appendChild(pill(fmtCount(i.dueSoon) + ' due soon', 'warn')); }
      r.btn.disabled = busy || unread || !(i.count > 0);
      r.btn.title = unread ? 'This list could not be read' : (i.count > 0 ? '' : 'Nothing to delete');
    });
    const any = known.some((i) => i.count > 0);
    const empty = $('stickEmpty');
    if (empty) empty.hidden = !known.length || any || known.some((i) => i.unreadable === true);
    if (allBtn) allBtn.disabled = busy || !any;
  }

  function renderServices(list) {
    const box = $('stickServices');
    if (!box) return;
    const saved = (Array.isArray(list) ? list : []).filter((s) => s && s.saved === true && typeof s.id === 'string' && Object.prototype.hasOwnProperty.call(SERVICES, s.id)).map((s) => SERVICES[s.id] + ' saved');
    box.textContent = saved.length
      ? 'Connected services: ' + saved.join(' · ') + '. The values are never shown.'
      : 'No connected-service keys are saved on this stick.';
  }

  function setBusy(on) {
    busy = on;
    if (card) card.setAttribute('aria-busy', on ? 'true' : 'false');
    render();
  }

  async function load(quiet) {
    if (!onScreen() || !window.stickData || typeof window.stickData.summary !== 'function') return;
    const seq = ++loadSeq;
    if (!quiet) say('Reading what is on this stick…');
    let r;
    try { r = await window.stickData.summary(); } catch { r = null; }
    if (seq !== loadSeq) return;
    if (!r || !r.ok || !r.data || !Array.isArray(r.data.items)) {
      say((r && r.error) || 'The data on this stick could not be read. Check the USB stick is still plugged in, then open this page again.');
      return;
    }
    if (!onScreen()) return;
    items = r.data.items;
    render();
    renderServices(r.data.services);
    if (items.some((i) => i && i.unreadable === true)) say(UNREAD);
    else if (!quiet) say('');
  }

  // After a delete: put focus back on the button used if it can still take
  // it, otherwise on the card's heading, so it is never lost. (Not on the
  // status line: focus there would read it twice, or read nothing when it is
  // empty. The heading says where you are, then the status line is announced.)
  function keepFocus(btn) {
    return new Promise((done) => {
      setTimeout(() => {
        try {
          if (btn && !btn.disabled && btn.isConnected) btn.focus();
          else {
            const h = $('stickTitle');
            if (h) { h.tabIndex = -1; h.focus(); }
          }
        } catch { /* ignore */ }
        done();
      }, 30);
    });
  }

  async function runDelete(id, days, what, btn) {
    setBusy(true);
    let r;
    try { r = await window.stickData.delete(id, days); } catch { r = null; }
    setBusy(false);
    let msg = '', toastMsg = '', toastErr = false;
    if (!r) { msg = toastMsg = 'The delete could not be started, so nothing was deleted. Try again.'; toastErr = true; }
    else if (r.ok && r.data && r.data.nothing) msg = what + ': ' + (days ? 'nothing is older than ' + days + (days === 1 ? ' day' : ' days') + ', so nothing was deleted.' : 'there was nothing to delete.');
    else if (r.ok && r.data) {
      const n = Number(r.data.removed) || 0;
      msg = what + ': ' + fmtCount(n) + (n === 1 ? ' item' : ' items') + ' deleted.';
      if (r.data.failed) msg += ' Some items could not be deleted. Check the USB stick is plugged in and not write-protected, then try again.';
      toastMsg = msg; toastErr = !!r.data.failed;
    } else if (r.cancelled) msg = 'Nothing was deleted.';
    else { msg = toastMsg = r.error || 'The delete did not work, so nothing was deleted. Try again.'; toastErr = true; }
    if (toastMsg) toast(toastMsg, toastErr);
    say('');
    await load(true);
    // load() says so when a list, or the whole page, could not be read again
    // (the line was cleared above, so anything on it now is from load()): keep that too.
    const after = statusEl ? statusEl.textContent : '';
    // Focus first, then the status line, so the move does not cut its announcement short.
    await keepFocus(btn);
    say(after && after !== msg ? (msg ? msg + ' ' + after : after) : msg);
  }

  async function deleteOne(id, btn) {
    if (busy || !window.stickData) return;
    if (!isStore(id)) return;
    const s = STORES[id];
    const it = items.find((i) => i && i.id === id);
    if (!it || !(it.count > 0)) return;
    const v = await window.tmPrompt({
      title: 'Delete ' + s.label,
      message: 'Delete the items older than how many days? Leave it at 0 to delete all ' + fmtCount(it.count) + '. You are asked once more before anything is deleted.',
      value: '0',
      placeholder: 'Days, or 0 for everything',
      okLabel: 'Next',
    });
    if (v == null) { say('Nothing was deleted.'); return; }
    const t = String(v).trim();
    if (!/^\d{1,4}$/.test(t) || Number(t) > 3650) {
      const m = 'Type a whole number of days from 0 to 3650, or 0 for everything. Nothing was deleted.';
      say(m); toast(m, true);
      keepFocus(btn);
      return;
    }
    await runDelete(id, Number(t), s.what, btn);
  }

  async function deleteAll() {
    if (busy || !window.stickData) return;
    const yes = await window.tmConfirm({
      title: 'Delete everything about jobs and customers?',
      message: 'This deletes saved PC builds and their history, intake and QC checklists, job records for customer reports, the activity log, board identity cards, guided job progress, saved BitLocker recovery keys, saved questions for Claude and copies of damaged data files. Kept: your settings, saved keys, tools, the register of NAS backups, your feedback notes, parts search history, power signatures and unpacked BIOS packages. You are asked once more before anything is deleted.',
      okLabel: 'Continue',
      danger: true,
    });
    if (!yes) { say('Nothing was deleted.'); return; }
    await runDelete('all-jobs', 0, 'Everything about jobs and customers', allBtn);
  }

  function init() {
    card = $('stickCard');
    if (!card) return;
    rowsEl = $('stickRows');
    statusEl = $('stickStatus');
    allBtn = $('stickDeleteAll');
    if (allBtn) { allBtn.disabled = true; allBtn.addEventListener('click', deleteAll); }
    // Read the summary each time the sub-tab comes into view.
    let shown = false;
    const check = () => {
      const now = onScreen();
      if (now && !shown) load(false);
      shown = now;
    };
    const mo = new MutationObserver(check);
    mo.observe(card, { attributes: true, attributeFilter: ['hidden'] });
    const panel = $('panel-settings');
    if (panel) mo.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    const pcb = $('panel-pcbuilder');
    if (pcb) mo.observe(pcb, { attributes: true, attributeFilter: ['hidden', 'data-view'] });
    if (window.tmPresent) window.tmPresent.onChange(check);
    check();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
