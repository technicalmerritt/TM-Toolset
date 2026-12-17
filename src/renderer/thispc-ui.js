'use strict';

// "This PC in Syncro": the fail-safe against working on the wrong customer.
//
//  - No ticket loaded and Syncro has an open ticket for this PC: a green chip next to
//    the ticket box opens the ticket picker with those tickets first.
//  - A ticket is loaded and Syncro files this PC under a different customer: an amber
//    line under the top bar, and window.tmTicketGuard asks before anything is sent to
//    that ticket or installed for its customer.
//
// Main answers through window.syncro.thisPc(), which takes no arguments (main reads
// this PC's serial number itself). Rules kept here:
//  - No answer (not set up, offline, made-up serial) means no chip and no warning.
//  - The chip and the warning never name a customer. Names appear only in the picker.
//  - Nothing is stored: the answer and "This ticket is right" live in memory for this
//    run of the app only.
//  - Nothing is looked up or shown in PC Builder's Customer view.
(function () {
  const START_DELAY_MS = 1500;
  const MAX_LOOKUPS = 3;       // per run. The page cannot make main ask Syncro in a loop.
  const RETRY_GAP_MS = 30000;
  const MAX_TICKETS = 10;
  const GUARD_WAIT_MS = 8000;  // longest an action is held for a lookup that is still on its way
  const MAX_REFRESHES = 10;    // per run: fresh looks after this PC was saved to Syncro

  let answer = null;   // { assets: [{ id, customerId }], openTickets: [...], via }
  let settled = false; // main gave a final answer; no more lookups this run
  let lookups = 0;
  let lastAt = 0;
  let busy = false;
  let inFlight = null; // the lookup on its way, so the guard can wait for it
  let retryTimer = null;
  let waitedOut = null; // a lookup the guard already gave up waiting for (it is not waited for twice)
  let asking = false;  // a guard question is on screen, or the guard is waiting for a lookup
  let started = false; // the start-up delay has passed
  let gen = 0;          // which lookup is the newest; an older answer is never used
  let refreshWanted = false; // a fresh look is due once the lookup on its way is in (or Customer view is left)
  let refreshes = 0;
  const cleared = new Set(); // ticket ids marked "This ticket is right"
  const els = {};

  const isId = (v) => /^\d{1,12}$/.test(String(v == null ? '' : v));

  function ticket() {
    return (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null;
  }
  function ticketNumber(t) {
    return String((t && t.number) == null ? '' : t.number).replace(/\D/g, '').slice(0, 12) || '?';
  }
  function customerView() {
    if (window.tmPresent) return window.tmPresent.on();
    return !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]');
  }
  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3600);
  }

  // True when Syncro has this PC on file, and not under the ticket's customer.
  // Anything unknown or unreadable is "no answer": never a warning. (Same rule as
  // customerMismatch in src/main/syncro-thispc.js.)
  function mismatch(ticketCustomerId, assets) {
    if (!isId(ticketCustomerId)) return false;
    const list = (Array.isArray(assets) ? assets : []).filter((a) => a && isId(a.customerId));
    if (!list.length) return false;
    return !list.some((a) => String(a.customerId) === String(ticketCustomerId));
  }

  function warning() {
    const t = ticket();
    return !!(t && answer && !cleared.has(String(t.id)) && mismatch(t.customerId, answer.assets));
  }

  // ---- What main said ----
  function take(d) {
    const assets = (Array.isArray(d.assets) ? d.assets : [])
      .filter((a) => a && isId(a.id) && isId(a.customerId))
      .map((a) => ({ id: String(a.id), customerId: String(a.customerId) }));
    const customers = new Set(assets.map((a) => a.customerId));
    const via = d.via === 'asset' || d.via === 'customer' ? d.via : '';
    // Only tickets for a customer this PC is filed under can ever be offered.
    const openTickets = !via ? [] : (Array.isArray(d.openTickets) ? d.openTickets : [])
      .filter((t) => t && isId(t.id) && isId(t.number) && customers.has(String(t.customerId)))
      .slice(0, MAX_TICKETS);
    answer = { assets, openTickets, via: openTickets.length ? via : '' };
    if (window.activeTicket && window.activeTicket.suggest) {
      window.activeTicket.suggest({
        heading: answer.via === 'customer' ? 'Open tickets for this PC’s customer' : 'For this PC',
        tickets: answer.openTickets,
      });
    }
  }

  // Returns the lookup on its way (a promise that never rejects), or null when none
  // was started: already answered, used up, too soon, or not allowed right now.
  // fresh: this PC was just saved to Syncro, so the answer held may be out of date.
  // It is asked again even after a final answer (main drops its own copy when a PC
  // is saved), but never while another lookup is on its way: it waits for that one.
  function lookup(fresh) {
    if (busy) { if (fresh) refreshWanted = true; return inFlight; }
    if (!(window.syncro && typeof window.syncro.thisPc === 'function')) return null;
    if (customerView()) { if (fresh) refreshWanted = true; return null; }
    const now = Date.now();
    if (fresh) {
      if (refreshes >= MAX_REFRESHES) return null;
      refreshes++;
    } else {
      if (settled || lookups >= MAX_LOOKUPS) return null;
      if (lookups && now - lastAt < RETRY_GAP_MS) { retryLater(); return null; }
      lookups++;
    }
    busy = true; lastAt = now;
    const my = ++gen;
    inFlight = (async () => {
      let res = null;
      try { res = await window.syncro.thisPc(); } catch { res = null; }
      busy = false; inFlight = null;
      if (my !== gen) return; // a newer lookup has started since; its answer is the one to use
      if (res && res.ok && res.data && res.data.configured !== false && res.data.serialKnown === true) {
        settled = true;
        take(res.data);
      } else if (res && res.ok === false && res.authError) {
        settled = true; // the token cannot read assets; asking again will not help
      }
      // Anything else (Syncro not set up, offline, no usable serial): no chip, no warning.
      // It is tried again while a ticket is loaded, up to MAX_LOOKUPS times in all.
      // (A fresh look that gets no answer keeps the answer already held.)
      evaluate();
      if (refreshWanted) { refreshWanted = false; lookup(true); return; }
      if (!settled) retryLater();
    })().catch(() => { busy = false; inFlight = null; });
    return inFlight;
  }

  // This PC was saved to Syncro: look it up again so the chip, the warning and the
  // "For this PC" tickets match what Syncro now holds, without restarting the app.
  function refresh() {
    if (!started) { refreshWanted = true; return; } // looked up fresh once the start-up delay has passed
    lookup(true);
  }

  // No answer yet and a ticket is loaded: the fail-safe is off for that ticket, so try
  // once more when main will allow it. One timer at a time; MAX_LOOKUPS still applies,
  // and nothing is retried with no ticket loaded (there is nothing to protect yet).
  function retryLater() {
    if (retryTimer || settled || lookups >= MAX_LOOKUPS || !ticket()) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (ticket()) lookup();
    }, Math.max(0, lastAt + RETRY_GAP_MS - Date.now()) + 500);
  }

  // ---- Screen ----
  function evaluate() {
    const t = ticket();
    const tickets = answer ? answer.openTickets : [];
    if (els.chip) els.chip.hidden = !!t || !tickets.length;
    if (!els.warn) return;
    if (!warning()) { els.warn.hidden = true; return; }
    const text = ' Syncro has this PC under a different customer from ticket #' + ticketNumber(t) + '.';
    const wasShowing = !els.warn.hidden;
    els.warnShow.hidden = !tickets.length;
    els.warn.hidden = false;
    // Written after the line is on screen, so screen readers announce it each time it appears.
    if (!wasShowing || els.warnText.textContent !== text) els.warnText.textContent = text;
  }

  function openPicker(opener) {
    if (window.activeTicket && window.activeTicket.openPicker) window.activeTicket.openPicker(opener);
  }

  function clearWarning() {
    const t = ticket();
    if (!t) return;
    cleared.add(String(t.id));
    evaluate();
    // The button has gone, so move focus to the loaded ticket.
    const info = document.getElementById('ticketInfo');
    if (info) { info.tabIndex = -1; try { info.focus(); } catch { /* ignore */ } }
    toast('Warning cleared for ticket #' + ticketNumber(t) + '.');
  }

  function build() {
    const control = document.getElementById('ticketControl');
    const topbar = document.querySelector('header.topbar');
    if (!control || !topbar) return false;

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.id = 'ticketFound';
    chip.className = 'ticket__found';
    chip.hidden = true;
    chip.title = 'Show the open tickets Syncro has for this PC';
    chip.setAttribute('aria-controls', 'ticketPicker');
    chip.setAttribute('data-ticket-picker', '');
    const dot = document.createElement('span');
    dot.className = 'ticket__founddot';
    dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = 'Open ticket found for this PC';
    chip.append(dot, label);
    chip.addEventListener('click', () => openPicker(chip));
    control.insertBefore(chip, control.firstChild);
    els.chip = chip;

    const warn = document.createElement('div');
    warn.id = 'ticketWarn';
    warn.className = 'ticketwarn';
    warn.hidden = true;
    const msg = document.createElement('span');
    msg.className = 'ticketwarn__msg';
    msg.setAttribute('role', 'alert');
    const lead = document.createElement('strong');
    lead.textContent = 'Check the customer.';
    const text = document.createElement('span');
    msg.append(lead, text);
    const show = document.createElement('button');
    show.type = 'button';
    show.id = 'ticketWarnShow';
    show.className = 'btn btn--sm';
    show.textContent = 'Show this PC’s tickets';
    show.setAttribute('data-ticket-picker', '');
    show.addEventListener('click', () => openPicker(show));
    const right = document.createElement('button');
    right.type = 'button';
    right.id = 'ticketWarnOk';
    right.className = 'btn btn--sm btn--ghost';
    right.textContent = 'This ticket is right';
    right.title = 'Hide this warning for this ticket until TM Toolset is closed';
    right.addEventListener('click', clearWarning);
    warn.append(msg, show, right);
    topbar.insertAdjacentElement('afterend', warn);
    els.warn = warn; els.warnText = text; els.warnShow = show;
    return true;
  }

  // While the guard waits for a lookup, the rest of the window cannot be used (the same
  // as while its question is open), so the dialog an action came from cannot be closed
  // or pressed again underneath it. Returns the function that lets go.
  function hold() {
    const prev = document.activeElement;
    const veil = document.createElement('div');
    veil.className = 'ticketwait';
    veil.tabIndex = -1;
    const block = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    window.addEventListener('keydown', block, true);
    window.addEventListener('keyup', block, true);
    document.body.appendChild(veil);
    try { veil.focus(); } catch { /* ignore */ }
    return () => {
      window.removeEventListener('keydown', block, true);
      window.removeEventListener('keyup', block, true);
      veil.remove();
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) { try { prev.focus(); } catch { /* ignore */ } }
    };
  }

  // ---- The guard ----
  // Call at the start of anything that writes to the loaded ticket or installs for its
  // customer:  if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Send this note'))) return;
  // No warning: resolves true at once, no dialog. Warning showing: asks, and resolves
  // false unless the technician says yes. If the lookup is still on its way, the action
  // is held (a few seconds at most) until the answer is in, then decided the same way.
  async function confirmAction(actionLabel) {
    if (asking) return false; // one question at a time; the first click decides
    const t = ticket();
    // A lookup that is still on its way (or due) may be about to raise the warning, so
    // the action waits for it, but not for ever: no answer in time means no warning.
    if (t && !settled) {
      const coming = lookup();
      if (coming && coming !== waitedOut) {
        asking = true;
        const release = hold();
        // Said only if the wait is long enough to notice, and it stays up until the wait ends.
        const waitText = customerView() ? 'One moment…' : 'Checking this PC in Syncro first…';
        // (Another tab's timer may hide the shared toast early, so it is shown again while
        // waiting. A different message that arrives meanwhile is left alone.)
        const tEl = document.getElementById('toast');
        const reshow = () => { if (tEl && tEl.textContent === waitText && tEl.className !== 'toast toast--show') tEl.className = 'toast toast--show'; };
        let keep = null;
        const note = setTimeout(() => { toast(waitText); clearTimeout(toast._t); keep = setInterval(reshow, 500); }, 400);
        let limit = null;
        try {
          const gaveUp = await Promise.race([coming.then(() => false), new Promise((r) => { limit = setTimeout(() => r(true), GUARD_WAIT_MS); })]);
          if (gaveUp) waitedOut = coming;
        } finally {
          clearTimeout(note); clearInterval(keep); clearTimeout(limit); release(); asking = false;
          if (tEl && tEl.textContent === waitText) tEl.className = 'toast';
        }
        const after = ticket();
        if (!after || String(after.id) !== String(t.id)) {
          toast('The ticket changed while TM Toolset was checking, so nothing was done. Check the ticket and try again.', 'error');
          return false;
        }
      }
    }
    if (!warning()) return true;
    const action = String(actionLabel == null ? '' : actionLabel).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '').slice(0, 80) || 'Carry on';
    // With a customer watching (Customer view) the question says nothing about tickets or customers.
    const quiet = customerView();
    const message = (quiet
      ? 'The technician needs to check the ticket first. '
      : 'Syncro has this PC under a different customer from ticket #' + ticketNumber(t) + '. ') + action + ' anyway?';
    if (typeof window.tmConfirm !== 'function') {
      toast('TM Toolset could not ask you to confirm, so nothing was sent. Close it and open it again.', 'error');
      return false;
    }
    let ok = false;
    asking = true;
    try {
      ok = (await window.tmConfirm({ title: quiet ? 'Check before you carry on' : 'Check the customer', message, okLabel: 'Yes, carry on', cancelLabel: 'No, stop', focusCancel: true })) === true;
    } catch { ok = false; } finally { asking = false; }
    // If the ticket changed while the question was open, the answer was for another ticket.
    const now = ticket();
    if (!now || String(now.id) !== String(t.id)) return false;
    return ok;
  }

  window.tmTicketGuard = Object.freeze({ warning, confirm: confirmAction });
  // Customer ids Syncro files this PC under (memory only), so Create ticket can
  // flag "This PC is saved under them". Ids only: never a name.
  function customerIds() {
    const list = answer && Array.isArray(answer.assets) ? answer.assets : [];
    return [...new Set(list.map((a) => String(a && a.customerId)).filter(isId))];
  }
  window.tmThisPc = Object.freeze({ refresh, customerIds });

  window.addEventListener('DOMContentLoaded', () => {
    if (!build()) return;
    if (window.activeTicket && window.activeTicket.onChange) {
      // A ticket change re-checks against the answer already held. A new lookup is
      // made only if there is still no answer (for example the PC was offline at start);
      // if it is too soon after the last try, it is made a little later (retryLater).
      window.activeTicket.onChange((t) => { evaluate(); if (t && started) lookup(); });
    }
    // Look this PC up once, after the window has painted and start-up work has settled.
    const begin = () => {
      started = true;
      // A PC saved before this point may have made an earlier answer out of date.
      if (refreshWanted) { refreshWanted = false; lookup(true); } else lookup();
    };
    setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(begin, { timeout: 3000 });
      else begin();
    }, START_DELAY_MS);
    // Started in Customer view: the lookup waits until the technician is back in the tech view.
    const pcb = document.getElementById('panel-pcbuilder');
    if (pcb && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        if (started && refreshWanted && !busy && !customerView()) { refreshWanted = false; lookup(true); return; }
        if (started && (!lookups || ticket())) lookup();
      }).observe(pcb, { attributes: true, attributeFilter: ['hidden', 'data-view'] });
    }
  });
})();
