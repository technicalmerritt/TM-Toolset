'use strict';

// "Install agent" in the ticket bar. Installs the Syncro RMM agent on THIS PC,
// enrolled to the active ticket's customer, using Syncro's documented command
// line (--console --customerid <id> [--folderid <id>]).
//
// A single real Syncro installer link is pasted ONCE (on any machine), kept only
// as the download source, and synced to every machine. From then on the customer
// is chosen from the ticket at install time, so there is no per-customer and no
// per-machine pasting — every install is one click.
(function () {
  const els = {};
  let busy = false;
  let state = { hasLink: false, installed: false };
  let readyPath = null; // the verified installer on disk (manual fallback)
  let pending = null;   // customer snapshot taken when the modal opened

  function $(s) { return document.querySelector(s); }
  // Shared toast (writes to the global #toast). Needed because the no-ticket guard
  // in open() fires before the modal — and its els.status — exists; without this,
  // that guard threw ReferenceError and silently did nothing.
  function toast(msg, err) { const t = $('#toast'); if (!t) return; t.textContent = msg; t.className = 'toast toast--show' + (err ? ' toast--error' : ''); clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 3600); }
  function status(msg, kind) {
    els.status.textContent = msg || '';
    els.status.style.color = kind === 'error' ? 'var(--danger)' : kind === 'ok' ? 'var(--ok-text, #7fd6a0)' : 'var(--text-dim)';
  }
  function show(el, on) { if (el) el.hidden = !on; }

  async function open() {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.customerId) { toast('Pick a ticket first so the agent enrols the right customer.'); return; }
    // Snapshot the customer now; go() installs against THIS, and refuses if the
    // active ticket has changed since — an RMM agent enrolled to the wrong
    // customer is a real cross-customer leak.
    pending = { customerId: t.customerId, customerName: t.customerName, number: t.number };
    try { state = await window.agent.forCustomer({ customerId: t.customerId }); } catch { state = { hasLink: false, installed: false }; }
    readyPath = null;
    const who = t.customerName || 'this customer';
    els.target.textContent = 'Customer: ' + (t.customerName || t.customerId) + '   ·   Ticket #' + t.number;
    show(els.warn, state.installed);
    show(els.setup, !state.hasLink);
    if (els.link) els.link.value = '';
    els.go.disabled = false;
    els.go.textContent = state.hasLink ? ('Install agent for ' + who) : 'Save link & install';
    show(els.reveal, false);
    show(els.run, false);
    status(state.hasLink
      ? 'Installs the Syncro agent for ' + who + ' automatically — enrolled to the right customer from the ticket. Nothing to paste.'
      : 'One-time setup: paste your ACCOUNT-WIDE installer link from Syncro → Admin → RMM Settings → Migration Tools → Agent Installer (the $InstallerUrl line in that script). It installs ANY customer, is saved to all your machines, and every install after this is a single click. Do NOT paste a per-customer link, and never paste the Lookup Key.');
    els.modal.hidden = false;
  }
  function close() { if (!busy) els.modal.hidden = true; }

  async function go() {
    if (busy || !pending || !pending.customerId) return;
    const live = window.activeTicket && window.activeTicket.get();
    if (!live || !live.customerId || String(live.customerId) !== String(pending.customerId)) {
      status('Ticket changed since you opened this — reopen the installer so the agent enrols the right customer.', 'error');
      return;
    }
    busy = true; els.go.disabled = true; els.cancel.disabled = true;
    const key = 'syncro-agent';
    const who = pending.customerName || 'this customer';
    try {
      if (!state.hasLink) {
        const saved = await window.agent.setLink({ link: els.link.value });
        if (!saved || !saved.ok || saved.cleared) { status((saved && saved.message) || 'Paste the installer link from Syncro.', 'error'); els.go.disabled = false; return; }
        state.hasLink = true; show(els.setup, false);
      }
      status('Starting…');
      window.TMActivity && window.TMActivity.start(key, 'Installing Syncro agent');
      const res = await window.agent.install({ customerId: pending.customerId, customerName: pending.customerName });
      if (res && res.ok) {
        readyPath = res.path || null;
        status(res.registered
          ? 'Syncro agent installed for ' + who + ' and registered. It will appear in Syncro within a minute or two.'
          : (res.message || ('Installer ran for ' + who + '. Give it a minute to check in to Syncro.')), 'ok');
        els.go.textContent = 'Install again';
        els.go.disabled = false;
        show(els.reveal, !!readyPath);
        show(els.run, false);
      } else {
        if (res && res.needsLink) { state.hasLink = false; show(els.setup, true); els.go.textContent = 'Save link & install'; }
        status((res && res.message) || 'Install failed.', 'error');
        els.go.disabled = false;
      }
    } catch (e) {
      status('Failed: ' + ((e && e.message) || e), 'error');
      els.go.disabled = false;
    } finally {
      window.TMActivity && window.TMActivity.end(key);
      busy = false; els.cancel.disabled = false;
    }
  }

  async function refreshSettings() {
    if (!els.setLink) return;
    try {
      const s = await window.agent.get();
      els.setLink.value = '';
      els.setLink.placeholder = 'https://rmm.syncromsp.com/dl/rs/…  (paste once — used for every customer)';
      if (els.setStatus) {
        els.setStatus.textContent = (s.savedCount ? 'Installer link saved — one click installs any customer on any machine.' : 'No installer link saved yet.');
        els.setStatus.style.color = 'var(--text-dim)';
      }
    } catch { /* ignore */ }
  }
  function setStatus(msg, ok) { els.setStatus.textContent = msg || ''; els.setStatus.style.color = ok ? 'var(--ok-text, #7fd6a0)' : 'var(--danger)'; }

  window.addEventListener('DOMContentLoaded', () => {
    els.btn = $('#ticketAgent');
    els.modal = $('#agentModal');
    els.target = $('#agentTarget');
    els.warn = $('#agentWarn');
    els.setup = $('#agentSetup');
    els.link = $('#agentLink');
    els.status = $('#agentStatus');
    els.go = $('#agentGo');
    els.cancel = $('#agentCancel');
    els.reveal = $('#agentReveal');
    els.run = $('#agentRun');
    els.setLink = $('#agentSetLink');
    els.setSave = $('#agentSetSave');
    els.setClear = $('#agentSetClear');
    els.setStatus = $('#agentSetStatus');
    if (!els.btn || !els.modal || !window.agent) return;

    els.btn.addEventListener('click', open);
    els.go.addEventListener('click', go);
    els.cancel.addEventListener('click', close);
    if (els.reveal) els.reveal.addEventListener('click', () => { if (readyPath) window.agent.reveal(readyPath); });
    // Manual fallback: run the verified installer interactively if ever needed.
    if (els.run) els.run.addEventListener('click', async () => {
      if (!readyPath) return;
      const r = await window.agent.run(readyPath);
      if (r && r.ok) status('Installer launched — follow Syncro’s prompts to finish.', 'ok');
      else status((r && r.message) || 'Could not launch the installer — use Open folder and run it yourself.', 'error');
    });
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) close(); });
    if (window.agent.onProgress) window.agent.onProgress((msg) => { if (busy) status(String(msg || '')); });

    if (els.setSave) {
      els.setSave.addEventListener('click', async () => {
        const r = await window.agent.setLink({ link: els.setLink.value });
        if (r && r.ok && !r.cleared) { setStatus('Saved.' + (r.synced ? ' Synced to your other machines.' : (r.syncMsg ? ' ' + r.syncMsg : '')), true); refreshSettings(); }
        else setStatus((r && r.message) || 'Paste a Syncro installer link.', false);
      });
      els.setClear.addEventListener('click', async () => {
        if (!await window.tmConfirm('Remove the saved installer link?')) return;
        await window.agent.setLink({ clearAll: true }); setStatus('Saved link removed.', true); refreshSettings();
      });
      refreshSettings();
    }
  });
})();
