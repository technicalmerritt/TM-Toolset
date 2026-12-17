'use strict';

// Global "active ticket" held in the top bar. Other views (scanner, information)
// read it via window.activeTicket and act on the resolved customer/ticket.

(function () {
  let current = null; // { id, number, subject, customerId, customerName }
  const subs = [];
  const els = {};

  function $(s) {
    return document.querySelector(s);
  }

  function toast(message, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = 'toast'), 3000);
  }

  function notify() {
    for (const cb of subs) {
      try { cb(current); } catch { /* ignore */ }
    }
  }

  function render() {
    if (!els.form) return;
    if (current) {
      els.form.hidden = true;
      els.info.hidden = false;
      els.cust.textContent = current.customerName || 'Customer';
      els.subj.textContent = `#${current.number}${current.subject ? ' · ' + current.subject : ''}`;
    } else {
      els.info.hidden = true;
      els.form.hidden = false;
    }
  }

  // Each lookup, pick and clear takes the next number. A lookup that comes
  // back after something newer happened is dropped, so a slow reply can never
  // replace a ticket picked from the list in the meantime.
  let seq = 0;

  // PC Builder's Customer view is shown to a walk-in customer. The loaded
  // ticket can belong to someone else, so its number and name are not shown.
  function customerView() {
    if (window.tmPresent) return window.tmPresent.on();
    return !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]');
  }
  function foundToast() {
    if (customerView()) return;
    toast(`Ticket #${current.number} — ${current.customerName}`);
  }

  async function lookup(num) {
    if (!(window.syncro && window.syncro.lookup)) return;
    const mine = ++seq;
    els.input.disabled = true;
    if (els.pickBtn) els.pickBtn.disabled = true;
    closePicker();
    try {
      const res = await window.syncro.lookup({ number: num });
      if (mine !== seq) return; // a newer pick, lookup or clear won
      if (res && res.ok) {
        current = res.ticket;
        render();
        notify();
        foundToast();
      } else {
        toast((res && res.message) || 'Ticket not found.', 'error');
      }
    } catch (e) {
      if (mine === seq) toast('Lookup failed: ' + ((e && e.message) || e), 'error');
    } finally {
      // Only the newest lookup re-enables the controls.
      if (mine === seq) {
        els.input.disabled = false;
        if (els.pickBtn) els.pickBtn.disabled = false;
      }
    }
  }

  function setTicket(t) {
    ++seq;
    if (els.input) els.input.disabled = false;
    if (els.pickBtn) els.pickBtn.disabled = false;
    current = t;
    render();
    notify();
    closePicker();
    foundToast();
  }

  function clear() {
    ++seq;
    if (els.input) els.input.disabled = false;
    if (els.pickBtn) els.pickBtn.disabled = false;
    current = null;
    if (els.input) els.input.value = '';
    render();
    notify();
    if (els.input) els.input.focus();
  }

  // ---- Live-ticket picker (pick instead of typing a number) ----
  let allTickets = [];
  let pickMore = ''; // shown under the list when Syncro has more open tickets than were read
  let suggested = null; // { heading, tickets }: open tickets Syncro has for this PC (thispc-ui.js). Memory only.
  let pickNote = '';    // shown in place of the live list: loading, empty or an error
  let pickOpener = null;

  function pickEmpty(text) {
    const d = document.createElement('div');
    d.className = 'ticket__pickempty';
    d.textContent = text;
    return d;
  }
  // One row. Built with textContent: ticket text comes from Syncro and is never used as HTML.
  function pickItem(t, forThisPc) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ticket__pickitem' + (forThisPc ? ' ticket__pickitem--pc' : '');
    const num = document.createElement('strong');
    num.textContent = '#' + t.number;
    const sub = document.createElement('span');
    sub.className = 'ticket__picksub';
    sub.textContent = (t.subject || '') + (t.status ? ' · ' + t.status : '');
    b.append(num, ' ' + (t.customerName || ''), sub);
    // A ticket found for this PC is read again from Syncro by its number, the same
    // as typing it, so what loads is today's ticket and customer, not a remembered one.
    b.addEventListener('click', async () => { if (forThisPc) { closePicker(); await lookup(String(t.number)); } else setTicket(t); focusInfo(); });
    return b;
  }
  // The chosen row has gone, so keyboard focus moves to the loaded ticket.
  function focusInfo() {
    if (!current || !els.info) return;
    els.info.tabIndex = -1;
    try { els.info.focus(); } catch { /* ignore */ }
  }
  function pickGroup(heading, nodes) {
    const g = document.createElement('div');
    g.className = 'ticket__pickgroup';
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', heading);
    const h = document.createElement('div');
    h.className = 'ticket__pickgrp';
    h.textContent = heading;
    g.append(h, ...nodes);
    return g;
  }
  function renderPicker() {
    if (!els.pickList) return;
    const q = ((els.pickFilter && els.pickFilter.value) || '').trim().toLowerCase();
    const hit = (t) => !q || ('#' + t.number + ' ' + t.customerName + ' ' + t.subject + ' ' + t.status).toLowerCase().includes(q);
    const mine = suggested ? suggested.tickets : [];
    const mineIds = new Set(mine.map((t) => String(t.id)));
    const rest = allTickets.filter((t) => !mineIds.has(String(t.id)) && hit(t));
    const restNodes = pickNote ? [pickEmpty(pickNote)] : rest.length ? rest.map((t) => pickItem(t, false)) : [pickEmpty('No live tickets.')];
    if (pickMore && !pickNote) restNodes.push(pickEmpty(pickMore));
    els.pickList.textContent = '';
    if (!mine.length) { els.pickList.append(...restNodes); return; }
    const mineHit = mine.filter(hit);
    els.pickList.append(
      pickGroup(suggested.heading, mineHit.length ? mineHit.map((t) => pickItem(t, true)) : [pickEmpty('No match.')]),
      pickGroup('Other live tickets', restNodes),
    );
  }
  async function openPicker(opener) {
    if (!(window.syncro && window.syncro.listTickets)) { toast('Configure Syncro in Settings first.', 'error'); return; }
    pickOpener = opener || els.pickBtn || null;
    els.picker.hidden = false;
    allTickets = [];
    pickMore = '';
    pickNote = 'Loading live tickets…';
    if (els.pickFilter) { els.pickFilter.value = ''; els.pickFilter.focus(); }
    renderPicker();
    try {
      const res = await window.syncro.listTickets({ limit: 50 });
      if (!res || !res.ok) pickNote = (res && res.message) || 'Could not load tickets.';
      else {
        allTickets = res.tickets || [];
        pickMore = res.truncated ? ('Showing the newest ' + allTickets.length + ' open tickets. For an older one, type its number in the box.') : '';
        pickNote = allTickets.length ? '' : (res.truncated ? 'No open tickets were found in the newest 200. Type the ticket number in the box instead.' : 'No open tickets in Syncro.');
      }
    } catch (e) { pickNote = 'Error: ' + ((e && e.message) || e); }
    renderPicker();
  }
  function closePicker() { if (els.picker) els.picker.hidden = true; }
  // Esc closes the picker and puts focus back on the control that opened it.
  function escPicker() {
    closePicker();
    const back = [pickOpener, els.pickBtn, els.clear].find((n) => n && n.offsetParent !== null);
    if (back) { try { back.focus(); } catch { /* ignore */ } }
  }
  // Tickets from the "this PC" lookup, shown as the first group in the picker.
  function suggest(group) {
    const list = group && Array.isArray(group.tickets) ? group.tickets.filter((t) => t && t.id != null && /^\d+$/.test(String(t.number))) : [];
    suggested = list.length ? { heading: String(group.heading || 'For this PC').slice(0, 80), tickets: list.slice(0, 10) } : null;
    if (els.picker && !els.picker.hidden) renderPicker();
  }

  window.activeTicket = {
    get: () => current,
    clear,
    onChange: (cb) => {
      subs.push(cb);
      try { cb(current); } catch { /* ignore */ }
    },
    suggest,
    openPicker: (opener) => { if (els.picker) openPicker(opener); },
    // Load a ticket by its number, read from Syncro exactly as typing it in the box
    // (Create ticket uses this once Syncro has made the ticket).
    load: (num) => (/^\d{1,12}$/.test(String(num)) ? lookup(String(num)) : Promise.resolve()),
  };

  window.addEventListener('DOMContentLoaded', () => {
    els.form = $('#ticketForm');
    els.input = $('#ticketInput');
    els.info = $('#ticketInfo');
    els.cust = $('#ticketCustomer');
    els.subj = $('#ticketSubject');
    els.clear = $('#ticketClear');
    els.pickBtn = $('#ticketPickBtn');
    els.picker = $('#ticketPicker');
    els.pickFilter = $('#ticketPickFilter');
    els.pickList = $('#ticketPickList');
    if (!els.form) return;

    els.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const n = (els.input.value || '').trim().replace(/^#/, '');
      if (/^\d+$/.test(n)) lookup(n);
      else toast('Enter a numeric ticket number.', 'error');
    });
    els.clear.addEventListener('click', clear);
    if (els.pickBtn) els.pickBtn.addEventListener('click', (e) => { e.stopPropagation(); if (els.picker.hidden) openPicker(); else closePicker(); });
    if (els.pickFilter) els.pickFilter.addEventListener('input', renderPicker);
    // Walk-in with no ticket yet: Create ticket (ticket-create-ui.js) opens from the picker's foot.
    const mk = $('#ticketCreateBtn');
    if (mk) mk.addEventListener('click', () => { closePicker(); if (window.tmTicketCreate) window.tmTicketCreate.open(els.pickBtn); });
    if (els.picker) els.picker.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); escPicker(); } });
    // close the picker when clicking elsewhere
    document.addEventListener('click', (e) => { if (els.picker && !els.picker.hidden && !els.picker.contains(e.target) && e.target !== els.pickBtn && !(e.target.closest && e.target.closest('[data-ticket-picker]'))) closePicker(); });
    render();
  });
})();
