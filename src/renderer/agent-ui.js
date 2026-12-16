'use strict';

// "Install agent" in the ticket bar. Installs the Syncro RMM agent on THIS PC
// for the active ticket's customer, using the account-wide installer and
// Syncro's command line (--customerid <id> --console).
//
// This screen never states which customer a PC was enrolled to on its own
// authority. Main re-checks the customer with Syncro, stops the installer if it
// names someone else, and afterwards asks Syncro which customer the PC was
// filed under. Only that answer is shown as "Confirmed".
(function () {
  const els = {};
  let busy = false;
  let state = { hasLink: false, installed: false };
  let pending = null;   // ticket snapshot taken when the modal opened

  function $(s) { return document.querySelector(s); }
  // Shared toast (writes to the global #toast). Needed because the no-ticket guard
  // in open() fires before the modal — and its els.status — exists; without this,
  // that guard threw ReferenceError and silently did nothing.
  function toast(msg, err) { const t = $('#toast'); if (!t) return; t.textContent = msg; t.className = 'toast toast--show' + (err ? ' toast--error' : ''); clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 3600); }
  function status(msg, kind) {
    els.status.textContent = msg || '';
    els.status.style.color = kind === 'error' ? 'var(--danger)' : kind === 'ok' ? 'var(--ok-text, #7fd6a0)' : kind === 'warn' ? 'var(--warn-text, #f3b23c)' : 'var(--text-dim)';
    els.status.style.fontWeight = (kind === 'error' || kind === 'warn') ? '600' : '';
  }
  function show(el, on) { if (el) el.hidden = !on; }

  async function open() {
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.customerId) { toast('Pick a ticket first so the agent enrols the right customer.'); return; }
    // Snapshot the ticket now; go() refuses if the active ticket has changed.
    pending = { customerId: t.customerId, customerName: t.customerName, number: t.number };
    try { state = await window.agent.forCustomer({ customerId: t.customerId }); } catch { state = { hasLink: false, installed: false }; }
    els.target.textContent = 'Ticket #' + t.number + '  ·  customer on the ticket: ' + (t.customerName || ('#' + t.customerId));
    show(els.warn, state.installed);
    show(els.setup, !state.hasLink);
    if (els.link) els.link.value = '';
    els.go.disabled = false;
    els.go.textContent = state.hasLink ? 'Install agent' : 'Save link and install';
    if (state.hasLink) {
      status('Installs the Syncro agent for the customer on ticket #' + t.number + '. TM Toolset checks the customer with Syncro before and after, and stops if anything does not match.');
    } else {
      status((state.removedOld ? 'An old installer link that was tied to one customer has been removed, because it enrolled every PC to that customer. ' : '') +
        'Paste your account-wide installer link: Syncro → Admin → RMM Settings → Migration Tools → Agent Installer (the $InstallerUrl line). It is kept on this USB stick only. Per-customer links are refused, and never paste the Lookup Key.', state.removedOld ? 'warn' : undefined);
    }
    els.modal.hidden = false;
  }
  function close() { if (!busy) els.modal.hidden = true; }

  const KIND = { confirmed: 'ok', mismatch: 'error', stopped: 'error', unconfirmed: 'warn', refused: 'error', failed: 'error' };

  async function go() {
    if (busy || !pending || !pending.customerId) return;
    const live = window.activeTicket && window.activeTicket.get();
    if (!live || !live.customerId || String(live.customerId) !== String(pending.customerId) || String(live.number) !== String(pending.number)) {
      status('The ticket changed since you opened this. Close it and open the installer again so the agent enrols the right customer.', 'error');
      return;
    }
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Install the agent'))) return;
    busy = true; els.go.disabled = true; els.cancel.disabled = true;
    const key = 'syncro-agent';
    try {
      if (!state.hasLink) {
        const saved = await window.agent.setLink({ link: els.link.value });
        if (!saved || !saved.ok || saved.cleared) { status((saved && saved.message) || 'Paste the account-wide installer link from Syncro.', 'error'); els.go.disabled = false; return; }
        state.hasLink = true; show(els.setup, false);
      }
      status('Checking the ticket and customer with Syncro…');
      window.TMActivity && window.TMActivity.start(key, 'Installing Syncro agent');
      const res = await window.agent.install({ customerId: pending.customerId, ticketNumber: pending.number });
      const verdict = (res && res.verdict) || (res && res.ok ? 'confirmed' : 'failed');
      if (res && res.needsLink) { state.hasLink = false; show(els.setup, true); els.go.textContent = 'Save link and install'; }
      status((res && res.message) || 'Install failed. Nothing was confirmed in Syncro.', KIND[verdict] || 'error');
      if (verdict === 'confirmed') els.go.textContent = 'Install again';
      if (res && res.ok === true && res.verdict === 'confirmed' && window.TMJobs) window.TMJobs.signal('agent', { text: 'Installed', kind: 'ok' });
      els.go.disabled = false;
    } catch (e) {
      status('Failed: ' + ((e && e.message) || e) + '. Check the asset in Syncro before handing the PC back.', 'error');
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
      els.setLink.placeholder = 'The $InstallerUrl link from Syncro’s Agent Installer script';
      if (els.setStatus) {
        els.setStatus.textContent = s.hasLink
          ? 'Account-wide installer link saved on this USB stick.'
          : (s.removedOld ? 'An old installer link that was tied to one customer has been removed. Paste the account-wide link.' : 'No installer link saved yet.');
        els.setStatus.style.color = s.removedOld && !s.hasLink ? 'var(--warn-text, #f3b23c)' : 'var(--text-dim)';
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
    els.setLink = $('#agentSetLink');
    els.setSave = $('#agentSetSave');
    els.setClear = $('#agentSetClear');
    els.setStatus = $('#agentSetStatus');
    if (!els.btn || !els.modal || !window.agent) return;

    els.btn.addEventListener('click', open);
    els.go.addEventListener('click', go);
    els.cancel.addEventListener('click', close);
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) close(); });
    // Escape closes it (not while an install is running) and Tab stays inside it.
    if (window.tmModal) window.tmModal.attach(els.modal, close);
    if (window.agent.onProgress) window.agent.onProgress((msg) => { if (busy) status(String(msg || '')); });

    if (els.setSave) {
      els.setSave.addEventListener('click', async () => {
        try {
          const r = await window.agent.setLink({ link: els.setLink.value });
          if (r && r.ok && !r.cleared) { setStatus('Saved on this USB stick.', true); refreshSettings(); }
          else setStatus((r && r.message) || 'Paste the account-wide installer link from Syncro.', false);
        } catch (e) { setStatus('Could not save the link (' + ((e && e.message) || e) + '). Check the USB stick is plugged in, then try again.', false); }
      });
      els.setClear.addEventListener('click', async () => {
        if (!await window.tmConfirm('Remove the saved installer link?')) return;
        try {
          const r = await window.agent.setLink({ clearAll: true });
          if (r && r.ok) { setStatus('Saved link removed.', true); refreshSettings(); }
          else setStatus((r && r.message) || 'Could not remove the link. Check the USB stick is plugged in, then try again.', false);
        } catch (e) { setStatus('Could not remove the link (' + ((e && e.message) || e) + '). Check the USB stick is plugged in, then try again.', false); }
      });
      refreshSettings();
    }
  });
})();
