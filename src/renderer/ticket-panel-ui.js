'use strict';

// Ticket panel: click (or press Enter on) the customer name in the top bar and
// a panel slides in from the right with what the customer reported, the
// status, the latest notes, what is on the ticket and the customer's other
// jobs.
//
// Privacy rules this file keeps:
//   - Everything is read from Syncro when the panel opens and thrown away when
//     it closes or the active ticket changes (DOM emptied, variables cleared).
//   - Nothing is written to localStorage, sessionStorage, a file or the
//     activity log.
//   - Syncro text is only ever put on screen with textContent.
//   - Phone numbers and the email address are not in the page until "Show
//     contact details" is pressed, and are removed again when the panel closes.
//   - The panel cannot be opened in PC Builder's Customer view, and closes if
//     that view is switched on.
(function () {
  const els = {};
  let open = false;
  let opener = null;   // the control focus goes back to
  let ticket = null;   // { id, number, customerName } of the ticket this panel is showing
  let detail = null;   // trimmed ticket from main
  let statuses = null; // status names from Syncro
  let seq = 0;         // bumps on every open/close, so late replies are dropped
  let busy = false;    // a status change is in flight
  let openedAt = 0;    // when the panel opened, so the second click of a double click does not close it

  const $ = (id) => document.getElementById(id);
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
  function customerView() {
    const p = $('panel-pcbuilder');
    return (window.tmPresent ? window.tmPresent.on() : !!(p && !p.hidden && p.getAttribute('data-view') === 'customer'));
  }
  const api = () => window.syncroTicket;

  // ---- dates ----
  function dateOf(iso) {
    const ms = Date.parse(iso || '');
    return Number.isFinite(ms) ? new Date(ms) : null;
  }
  function shortDate(iso) {
    const d = dateOf(iso);
    if (!d) return '';
    const opts = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString('en-GB', opts);
  }
  function dueDate(iso) {
    const d = dateOf(iso);
    return d ? d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
  }
  function monthYear(iso) {
    const d = dateOf(iso);
    return d ? d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '';
  }

  // ---- open / close ----
  function setState(text, isError) {
    els.state.textContent = text || '';
    els.state.classList.toggle('tkp__state--error', !!isError);
    els.state.hidden = !text;
  }

  function openPanel(from) {
    if (open || customerView()) return;
    const t = window.activeTicket && window.activeTicket.get && window.activeTicket.get();
    if (!t || t.id == null) return;
    if (!api()) { toast('Set up Syncro in Settings first.', true); return; }
    open = true;
    openedAt = Date.now();
    opener = from || document.activeElement;
    ticket = { id: t.id, number: t.number, customerName: t.customerName || 'Customer' };
    els.title.textContent = '#' + ticket.number + ' · ' + ticket.customerName;
    els.sub.textContent = t.subject || '';
    els.body.textContent = '';
    els.wrap.hidden = false;
    document.addEventListener('keydown', onKey, true);
    els.panel.focus();
    load();
  }

  // Closes the panel and forgets everything it was showing.
  function closePanel(returnFocus) {
    if (!open) return;
    open = false;
    seq++;
    busy = false;
    document.removeEventListener('keydown', onKey, true);
    els.wrap.hidden = true;
    els.body.textContent = '';
    els.title.textContent = '';
    els.sub.textContent = '';
    setState('');
    detail = null;
    statuses = null;
    ticket = null;
    // The pieces that were inside the panel held Syncro text too: let go of them.
    els.hist = null;
    els.status = null;
    els.statusMsg = null;
    const back = opener;
    opener = null;
    if (returnFocus && back && document.contains(back) && back.offsetParent !== null) {
      try { back.focus(); } catch { /* ignore */ }
    }
  }

  function onKey(e) {
    if (!open) return;
    // A key that is being held down (Enter from picking a status in the list, for
    // example) must not go on to answer the confirm box or press a button here.
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
    // The search box (Ctrl+K) would open on top and could jump to another tab
    // with this customer's details still showing. Not while the panel is open.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); e.stopPropagation(); return; }
    if ($('tmPromptModal')) return; // a confirm box is open: it has the keyboard
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(true); return; }
    if (e.key !== 'Tab') return;
    const nodes = Array.from(els.panel.querySelectorAll('button, select, input, a[href], [tabindex]:not([tabindex="-1"])'))
      .filter((n) => !n.disabled && n.offsetParent !== null);
    if (!nodes.length) { e.preventDefault(); els.panel.focus(); return; }
    const first = nodes[0], last = nodes[nodes.length - 1];
    const at = document.activeElement;
    if (!els.panel.contains(at) || at === els.panel) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  // ---- loading ----
  async function load() {
    const my = ++seq;
    const id = ticket.id;
    els.body.textContent = '';
    setState('Loading this ticket from Syncro…');
    let d, s;
    try {
      [d, s] = await Promise.all([api().detail(id), api().statuses()]);
    } catch (e) {
      d = { ok: false, error: 'The app could not ask Syncro. Close the panel and try again.' };
    }
    if (my !== seq || !open) return; // closed or moved on: drop the reply
    if (!d || !d.ok || !d.data) {
      setState((d && d.error) || 'Syncro did not answer. Try again.', true);
      const again = el('button', 'btn btn--sm', 'Try again');
      again.type = 'button';
      again.addEventListener('click', load);
      els.body.appendChild(again);
      return;
    }
    detail = d.data;
    statuses = (s && s.ok && s.data && Array.isArray(s.data.statuses)) ? s.data.statuses.filter((x) => typeof x === 'string') : null;
    setState('');
    render(s && !s.ok ? s.error : '');
    loadHistory(my, id);
  }

  async function loadHistory(my, id) {
    let r;
    try { r = await api().history(id); } catch { r = { ok: false, error: 'The app could not ask Syncro for earlier jobs.' }; }
    if (my !== seq || !open || !els.hist) return;
    els.hist.textContent = '';
    if (!r || !r.ok || !r.data) {
      els.hist.appendChild(el('p', 'tkp__note', (r && r.error) || 'Earlier jobs could not be loaded.'));
      return;
    }
    const jobs = Array.isArray(r.data.jobs) ? r.data.jobs : [];
    if (!jobs.length) { els.hist.appendChild(el('p', 'tkp__note', 'No other jobs in Syncro for this customer.')); return; }
    const list = el('div', 'tkp__hist');
    for (const j of jobs) {
      const row = el('div', 'tkp__histrow');
      row.appendChild(el('span', 'tkp__histnum', '#' + j.number));
      const subj = el('span', 'tkp__histsubj', j.subject || '(no subject)');
      if (j.status) subj.appendChild(el('span', 'tkp__histstatus', ' · ' + j.status));
      row.appendChild(subj);
      row.appendChild(el('span', 'tkp__histdate', monthYear(j.createdAt)));
      list.appendChild(row);
    }
    els.hist.appendChild(list);
    if (r.data.more) els.hist.appendChild(el('p', 'tkp__note', 'Showing the newest ' + jobs.length + '. Open the customer in Syncro for the rest.'));
  }

  // ---- drawing ----
  function block(title) {
    const b = el('div', 'tkp__block');
    b.appendChild(el('h3', 'tkp__cap', title));
    els.body.appendChild(b);
    return b;
  }

  function render(statusListError) {
    const d = detail;
    els.body.textContent = '';
    const due = dueDate(d.dueDate);
    els.sub.textContent = [d.subject, due ? 'due ' + due : ''].filter(Boolean).join(' · ');

    // Status and "Open in Syncro"
    const row = el('div', 'tkp__row');
    const lab = el('label', 'tkp__dim', 'Status');
    lab.htmlFor = 'tkpStatus';
    const sel = el('select', 'select tkp__select');
    sel.id = 'tkpStatus';
    const names = statuses ? statuses.slice() : [];
    if (d.status && !names.includes(d.status)) names.unshift(d.status);
    for (const name of names) {
      const o = el('option', null, name);
      o.value = name;
      sel.appendChild(o);
    }
    sel.value = d.status || '';
    sel.disabled = !statuses;
    sel.addEventListener('change', () => changeStatus(sel));
    els.status = sel;
    const openBtn = el('button', 'btn btn--sm', 'Open in Syncro ↗');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => {
      const url = detail && detail.url;
      if (typeof url === 'string' && /^https:\/\//.test(url) && window.sys && window.sys.openUrl) window.sys.openUrl(url);
    });
    row.append(lab, sel, el('span', 'tkp__grow'), openBtn);
    els.body.appendChild(row);
    els.statusMsg = el('p', 'tkp__msg', statusListError ? 'The status cannot be changed here: ' + statusListError : '');
    els.statusMsg.setAttribute('role', 'alert');
    els.body.appendChild(els.statusMsg);

    // What the customer reported
    const rep = block('What the customer reported');
    rep.appendChild(el('p', 'tkp__text', d.reported || 'Nothing was written when this ticket was opened.'));

    // Latest notes
    const notes = block('Latest notes');
    const list = Array.isArray(d.notes) ? d.notes : [];
    if (!list.length) notes.appendChild(el('p', 'tkp__note', 'No notes yet.'));
    for (const n of list) notes.appendChild(noteEl(n));

    // On this ticket
    const on = block('On this ticket');
    const items = (Array.isArray(d.lineItems) ? d.lineItems : []).map((li) => (li.quantity != null ? li.quantity + ' × ' : '') + li.name);
    on.appendChild(el('p', 'tkp__note', items.length ? items.join(' · ') : 'No parts or labour added yet.'));
    for (const a of (Array.isArray(d.assets) ? d.assets : [])) {
      on.appendChild(el('p', 'tkp__note', 'Linked device: ' + (a.name || 'asset ' + a.id) + (a.serial ? ' (serial ' + a.serial + ')' : '')));
    }

    // Earlier jobs
    const hist = block('Earlier jobs for this customer');
    els.hist = el('div', 'tkp__histwrap');
    els.hist.appendChild(el('p', 'tkp__note', 'Loading earlier jobs…'));
    hist.appendChild(els.hist);

    // Contact details: not in the page until asked for.
    const crow = el('div', 'tkp__row');
    const cbtn = el('button', 'btn btn--sm btn--ghost', 'Show contact details');
    cbtn.type = 'button';
    cbtn.id = 'tkpContactBtn';
    cbtn.setAttribute('aria-expanded', 'false');
    cbtn.setAttribute('aria-controls', 'tkpContact');
    const chint = el('span', 'tkp__note', 'Hidden until you click, in case someone can see the screen.');
    crow.append(cbtn, chint);
    const cbox = el('div', 'tkp__block');
    cbox.id = 'tkpContact';
    cbox.hidden = true;
    cbtn.addEventListener('click', () => {
      const show = cbox.hidden;
      cbox.textContent = '';
      if (show) fillContact(cbox);
      cbox.hidden = !show;
      cbtn.textContent = show ? 'Hide contact details' : 'Show contact details';
      cbtn.setAttribute('aria-expanded', show ? 'true' : 'false');
      chint.hidden = show;
    });
    els.body.append(crow, cbox);
  }

  function fillContact(box) {
    const c = (detail && detail.contact) || {};
    const rows = [['Phone', c.phone], ['Mobile', c.mobile], ['Email', c.email]].filter((r) => r[1]);
    if (!rows.length) { box.appendChild(el('p', 'tkp__note', 'Syncro has no phone number or email address for this customer.')); return; }
    for (const [name, value] of rows) {
      const p = el('p', 'tkp__contact');
      p.appendChild(el('span', 'tkp__dim', name + ': '));
      p.appendChild(el('span', 'tkp__contactval', value));
      box.appendChild(p);
    }
  }

  const NOTE_PREVIEW = 400;
  function noteEl(n) {
    const p = el('p', 'tkp__notep');
    const when = shortDate(n.createdAt);
    const label = [when, n.hidden ? 'private' : ''].filter(Boolean).join(', ');
    if (label) p.appendChild(el('b', null, label + ':'));
    const text = n.body || n.subject || '(no text)';
    const span = el('span', 'tkp__notebody', ' ' + (text.length > NOTE_PREVIEW ? text.slice(0, NOTE_PREVIEW) + '…' : text));
    p.appendChild(span);
    if (text.length > NOTE_PREVIEW) {
      const more = el('button', 'tkp__more', 'Show all');
      more.type = 'button';
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', () => {
        const full = more.getAttribute('aria-expanded') !== 'true';
        span.textContent = ' ' + (full ? text : text.slice(0, NOTE_PREVIEW) + '…');
        more.textContent = full ? 'Show less' : 'Show all';
        more.setAttribute('aria-expanded', full ? 'true' : 'false');
      });
      p.append(' ', more);
    }
    return p;
  }

  // ---- status change ----
  async function changeStatus(sel) {
    if (!open || !detail || !ticket) return;
    const prev = detail.status || '';
    const next = sel.value;
    if (next === prev) return;
    const back = () => { sel.value = prev; if (open) { try { sel.focus(); } catch { /* ignore */ } } };
    if (busy || !statuses || !statuses.includes(next)) { back(); return; }
    const my = seq;
    const id = ticket.id, number = ticket.number;
    els.statusMsg.textContent = '';
    busy = true;
    try {
      // The wrong-customer guard (if this build has it) asks first.
      const guard = window.tmTicketGuard;
      if (guard && typeof guard.confirm === 'function') {
        let go = false;
        try { go = await guard.confirm('Change the status of this ticket'); } catch { go = false; }
        if (my !== seq) return;
        if (!go) { back(); return; }
      }
      // No question, no change: if the confirm box cannot be shown the old status goes back.
      let yes = false;
      try {
        yes = (await window.tmConfirm({
          title: 'Change the status?',
          message: 'Change ticket #' + number + ' from “' + (prev || 'no status') + '” to “' + next + '”?\n\n' +
            'Syncro may email the customer if you have an automation on that status.',
          okLabel: 'Change status',
          cancelLabel: 'Keep “' + (prev || 'as it is') + '”',
        })) === true;
      } catch { yes = false; }
      if (my !== seq) return; // the panel closed or the ticket changed while the question was up: do nothing
      if (!yes) { back(); return; }
      sel.disabled = true;
      setState('Changing the status in Syncro…');
      let r;
      try { r = await api().setStatus(id, next); } catch { r = { ok: false, error: 'The app could not ask Syncro. Check the ticket in Syncro before trying again.' }; }
      const here = my === seq && open;
      if (r && r.ok) {
        if (here) { detail.status = (r.data && r.data.status) || next; sel.value = detail.status; }
        if (!customerView()) toast('Ticket #' + number + ' is now “' + next + '”.');
      } else {
        const why = (r && r.error) || 'Syncro did not answer.';
        // Main starts its message with "The status ..." when it cannot be sure what Syncro did.
        const sure = !/^The status /.test(why);
        if (here) { back(); els.statusMsg.textContent = sure ? 'The status was not changed. ' + why : why; }
        else if (!customerView()) toast(sure ? 'The status of ticket #' + number + ' was not changed. ' + why : 'Ticket #' + number + ': ' + why, true);
      }
      if (here) { setState(''); sel.disabled = false; try { sel.focus(); } catch { /* ignore */ } }
    } finally {
      if (my === seq) busy = false;
    }
  }

  // ---- wiring ----
  function init() {
    els.wrap = $('ticketPanelWrap');
    els.panel = $('ticketPanel');
    els.title = $('tkpTitle');
    els.sub = $('tkpSub');
    els.state = $('tkpState');
    els.body = $('tkpBody');
    const text = document.querySelector('#ticketInfo .ticket__text');
    if (!els.wrap || !els.panel || !text) return;

    // The customer name and subject in the top bar become the button that opens the panel.
    text.setAttribute('role', 'button');
    text.setAttribute('tabindex', '0');
    text.setAttribute('aria-haspopup', 'dialog');
    text.setAttribute('title', 'Show this ticket: what was reported, status, notes and earlier jobs');
    text.addEventListener('click', () => openPanel(text));
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); openPanel(text); }
    });

    $('tkpClose').addEventListener('click', () => closePanel(true));
    $('ticketPanelBackdrop').addEventListener('click', () => { if (Date.now() - openedAt > 400) closePanel(true); });

    // A different ticket, or no ticket: close and forget.
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange(() => { if (open) closePanel(false); });
    }
    // Customer view switched on while the panel is open: close and forget.
    const pcb = $('panel-pcbuilder');
    if (pcb && window.MutationObserver) {
      new MutationObserver(() => { if (open && customerView()) closePanel(false); })
        .observe(pcb, { attributes: true, attributeFilter: ['data-view', 'hidden'] });
    }
    // Show customer (Overview or report) switched on: the same.
    if (window.tmPresent) window.tmPresent.onChange((on) => { if (on && open) closePanel(false); });
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init);
  else init();
})();
