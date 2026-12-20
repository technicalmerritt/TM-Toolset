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
  // What the running install is doing. Only 'check' (Syncro is being asked which
  // customer this PC was filed under) may be closed: the installer itself is
  // never left running behind a closed window. 'download' is Download installer
  // (busy too, so Install agent stays disabled until it has finished).
  let phase = null;     // null | 'install' | 'check' | 'download'
  let progress = null;  // last structured progress from main: { phase, message, deadline, totalMs }
  let tick = null;      // countdown timer
  let showLater = null; // timer waiting for Customer view to end before showing a result
  // A wrong-customer, stopped or failed result reopened the window by itself.
  // If it is closed again within a few seconds (a stray click or key press), the
  // next Install agent click shows that result again instead of starting afresh,
  // so the message cannot be lost by accident.
  let mustSee = false, mustSeeAt = 0;
  const MUST_SEE_MS = 3000;

  function $(s) { return document.querySelector(s); }
  // Shared toast (writes to the global #toast). Needed because the no-ticket guard
  // in open() fires before the modal — and its els.status — exists; without this,
  // that guard threw ReferenceError and silently did nothing.
  function toast(msg, err, ms) { const t = $('#toast'); if (!t) return; t.textContent = msg; t.className = 'toast toast--show' + (err ? ' toast--error' : ''); clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), ms || 3600); }
  // PC Builder's Customer view is on screen: never show customer names then.
  function customerView() { return (window.tmPresent ? window.tmPresent.on() : !!document.querySelector('#panel-pcbuilder:not([hidden])[data-view="customer"]')); }
  function closable() { return !busy || phase === 'check'; }
  function status(msg, kind) {
    els.status.textContent = msg || '';
    els.status.style.color = kind === 'error' ? 'var(--danger)' : kind === 'ok' ? 'var(--ok-text, #7fd6a0)' : kind === 'warn' ? 'var(--warn-text, #f3b23c)' : 'var(--text-dim)';
    els.status.style.fontWeight = (kind === 'error' || kind === 'warn') ? '600' : '';
  }
  function show(el, on) { if (el) el.hidden = !on; }
  // The result for the status line. What Syncro's installer printed is added for
  // the technician only: never while Customer view is showing.
  let lastRes = null;
  function resultText(res) {
    let msg = (res && res.message) || 'Install failed. Nothing was confirmed in Syncro.';
    const said = res && typeof res.installerSaid === 'string' ? res.installerSaid.trim() : '';
    if (said && !customerView()) msg += ' Syncro’s installer said: “' + said + '”.';
    return msg;
  }
  // What the "already present" line says, from main's check of this PC's Syncro
  // service (not just its files).
  function warnText(s) {
    const st = s && s.agentState;
    if (st === 'running') return 'The Syncro agent is already installed and running on this PC. Installing again runs Syncro’s installer for the ticket’s customer, and TM Toolset then checks with Syncro which customer this PC is filed under.';
    // Nothing to uninstall in Settings > Apps: do not send them looking for it.
    if (st === 'leftovers' && s.uninstallEntry === 'none') return 'Files from an earlier Syncro agent install are on this PC, but it is not installed or running, and there is nothing to uninstall in Settings > Apps. You can still install: use Install agent, or Download installer and run it yourself.';
    if (st === 'stopped' && s.uninstallEntry === 'none') return 'Parts of an earlier Syncro agent install are on this PC, but it is not running, and there is nothing to uninstall in Settings > Apps. You can still install: use Install agent, or Download installer and run it yourself.';
    if (st === 'stopped' || st === 'leftovers') return 'Parts of an earlier Syncro agent install are on this PC, but it is not running. Syncro’s installer may skip the install because of them. If the install does not finish, remove the old agent first (Settings > Apps > Syncro; it may ask for the uninstall code shown in the asset’s policy in Syncro), restart the PC, then try again.';
    if (s && s.installed) return 'Syncro agent files are on this PC, but TM Toolset could not check whether the agent is running.';
    return '';
  }

  async function open() {
    // An install is still running (closed during the Syncro check): show it as
    // it is now. Install stays disabled, and the ticket it was started for stays.
    if (busy) { els.modal.hidden = false; return; }
    // A wrong-customer or stopped result is waiting for Customer view to close:
    // the technician asked for the window, so show that result first.
    // Never while Customer view is showing (a job bar click can still get here).
    if (showLater || mustSee) {
      if (customerView()) { toast('The Syncro agent install needs the technician. Close Customer view to see why.', true, 12000); return; }
      if (showLater) { clearInterval(showLater); showLater = null; }
      mustSee = false;
      els.modal.hidden = false;
      return;
    }
    const t = window.activeTicket && window.activeTicket.get();
    if (!t || !t.customerId) { toast('Pick a ticket first so the agent enrols the right customer.'); return; }
    // Snapshot the ticket now; go() refuses if the active ticket has changed.
    pending = { customerId: t.customerId, customerName: t.customerName, number: t.number };
    try { state = await window.agent.forCustomer({ customerId: t.customerId }); } catch { state = { hasLink: false, installed: false }; }
    els.target.textContent = 'Ticket #' + t.number + '  ·  customer on the ticket: ' + (t.customerName || ('#' + t.customerId));
    const warn = warnText(state);
    if (els.warn) els.warn.textContent = warn;
    show(els.warn, !!warn);
    show(els.setup, !state.hasLink);
    if (els.link) els.link.value = '';
    els.go.disabled = false;
    if (els.dl) els.dl.disabled = false;
    els.go.textContent = state.hasLink ? 'Install agent' : 'Save link and install';
    if (state.hasLink) {
      status('Installs the Syncro agent for the customer on ticket #' + t.number + '. TM Toolset checks the customer with Syncro before and after, and stops if anything does not match.');
    } else {
      status((state.removedOld ? 'An old installer link that was tied to one customer has been removed, because it enrolled every PC to that customer. ' : '') +
        'Paste your account-wide installer link: Syncro → Admin → RMM Settings → Migration Tools → Agent Installer (the $InstallerUrl line). It is kept on this USB stick only. Per-customer links are refused, and never paste the Lookup Key.', state.removedOld ? 'warn' : undefined);
    }
    els.modal.hidden = false;
  }
  // Not while downloading, checking the signature or running the installer. During
  // the Syncro check the window can be closed; the check carries on in the
  // background and the result is shown when it arrives.
  function hide() {
    if (mustSee && Date.now() - mustSeeAt >= MUST_SEE_MS) mustSee = false;   // shown long enough to read
    els.modal.hidden = true;
  }
  function close() { if (!busy) { hide(); return; } if (phase === 'check') hide(); }

  // "about 3 minutes left", "about 40 seconds left", "nearly done"
  function leftText(deadline) {
    const ms = Number(deadline) - Date.now();
    if (!isFinite(ms) || ms <= 5000) return 'nearly done';
    if (ms >= 90000) return 'about ' + Math.round(ms / 60000) + ' minutes left';
    const s = Math.max(10, Math.round(ms / 10000) * 10);
    return 'about ' + s + ' seconds left';
  }
  function minutes(ms) { const m = Math.round(Number(ms) / 60000); return m === 1 ? '1 minute' : m + ' minutes'; }
  function showProgress() {
    if (!busy || !progress) return;
    let msg = String(progress.message || '');
    if (customerView()) msg = msg.replace(/ It says: [\s\S]*$/, '');
    if (progress.deadline) {
      const left = leftText(progress.deadline);
      msg += progress.totalMs ? ' This can take up to ' + minutes(progress.totalMs) + ' (' + left + ').' : ' ' + left.charAt(0).toUpperCase() + left.slice(1) + '.';
    }
    status(msg);
  }
  function stopTick() { if (tick) { clearInterval(tick); tick = null; } }
  // Progress from main: a plain string (older form) or { phase, message, deadline, totalMs }.
  function onProgress(p) {
    if (!busy) return;
    if (p && typeof p === 'object') {
      if (p.phase === 'install' || p.phase === 'check' || p.phase === 'download') phase = p.phase;
      progress = p;
      els.cancel.disabled = !closable();
      stopTick();
      showProgress();
      if (p.deadline) tick = setInterval(showProgress, 1000);
    } else {
      stopTick(); progress = null;
      let msg = String(p || '');
      if (customerView()) msg = msg.replace(/ It says: [\s\S]*$/, '');
      status(msg);
    }
  }

  // The result arrived while the window was closed.
  function resultWhileClosed(res, verdict, ticketNo) {
    if (verdict === 'confirmed') {
      const name = res && res.syncroCustomerName;
      toast('Ticket #' + ticketNo + ': Syncro agent confirmed' + (!customerView() && name ? '. Syncro filed this PC under ' + name + ', the customer on the ticket.' : '.'), false, 6000);
      return;
    }
    // Not confirmed because Syncro has not shown the PC yet: a warning toast. If
    // Syncro still holds this PC under another customer, that is shown like a
    // wrong-customer result below: it must not be missed.
    if (verdict === 'unconfirmed' && !(res && res.otherCustomerAssets)) {
      toast('Ticket #' + ticketNo + ': the Syncro agent install has finished, but the customer is not confirmed. Open this PC’s asset in Syncro and check its customer before handing the PC back.', false, 12000);
      return;
    }
    // Wrong customer, stopped, or anything unexpected: this must not be missed,
    // so the window opens again with the full message. Never with customer names
    // on screen while Customer view is showing: wait until it is closed.
    toast(customerView() ? 'The Syncro agent install needs the technician. Close Customer view to see why.' : 'Ticket #' + ticketNo + ': the Syncro agent install needs attention. Read the message in the installer window before handing the PC back.', true, 12000);
    // Focus goes to the window's title, not to Close: a key press meant for
    // whatever the technician was typing in must not dismiss it unread. An open
    // question (tmPrompt) keeps its focus.
    const reopen = () => {
      mustSee = true; mustSeeAt = Date.now();
      // Shown now, outside Customer view: the installer's own words can go back in.
      if (lastRes) status(resultText(lastRes), KIND[verdict] || 'error');
      els.modal.hidden = false;
      const title = document.getElementById('agentTitle');
      if (title && !document.getElementById('tmPromptModal')) { title.tabIndex = -1; try { title.focus(); } catch { /* ignore */ } }
    };
    if (!customerView()) { reopen(); return; }
    if (showLater) clearInterval(showLater);
    showLater = setInterval(() => { if (!customerView()) { clearInterval(showLater); showLater = null; reopen(); } }, 1000);
  }

  const KIND = { confirmed: 'ok', mismatch: 'error', stopped: 'error', unconfirmed: 'warn', refused: 'error', failed: 'error' };

  // The active ticket must still be the one the window was opened for.
  function ticketUnchanged() {
    const live = window.activeTicket && window.activeTicket.get();
    if (!live || !live.customerId || String(live.customerId) !== String(pending.customerId) || String(live.number) !== String(pending.number)) {
      status('The ticket changed since you opened this. Close it and open the installer again so the agent enrols the right customer.', 'error');
      return false;
    }
    return true;
  }
  function setButtons(on) { els.go.disabled = !on; if (els.dl) els.dl.disabled = !on; }

  async function go() {
    if (busy || !pending || !pending.customerId) return;
    if (!ticketUnchanged()) return;
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Install the agent'))) return;
    if (busy) return;
    busy = true; phase = null; progress = null; mustSee = false; lastRes = null; setButtons(false); els.cancel.disabled = true;
    const key = 'syncro-agent';
    const ticketNo = pending.number;
    let res = null, verdict = 'failed';
    try {
      if (!state.hasLink) {
        const saved = await window.agent.setLink({ link: els.link.value });
        if (!saved || !saved.ok || saved.cleared) { status((saved && saved.message) || 'Paste the account-wide installer link from Syncro.', 'error'); setButtons(true); return; }
        state.hasLink = true; show(els.setup, false);
      }
      status('Checking the ticket and customer with Syncro…');
      window.TMActivity && window.TMActivity.start(key, 'Installing Syncro agent');
      phase = 'install';
      res = await window.agent.install({ customerId: pending.customerId, ticketNumber: pending.number });
      verdict = (res && res.verdict) || (res && res.ok ? 'confirmed' : 'failed');
      stopTick();
      if (res && res.needsLink) { state.hasLink = false; show(els.setup, true); els.go.textContent = 'Save link and install'; }
      lastRes = res;
      status(resultText(res), KIND[verdict] || 'error');
      if (verdict === 'confirmed') els.go.textContent = 'Install again';
      if (res && res.ok === true && res.verdict === 'confirmed' && window.TMJobs) window.TMJobs.signal('agent', { text: 'Installed', kind: 'ok' });
      setButtons(true);
    } catch (e) {
      stopTick();
      verdict = 'failed';
      status('Failed: ' + ((e && e.message) || e) + '. Check the asset in Syncro before handing the PC back.', 'error');
      setButtons(true);
    } finally {
      window.TMActivity && window.TMActivity.end(key);
      stopTick();
      busy = false; phase = null; progress = null; els.cancel.disabled = false;
    }
    if (els.modal.hidden) resultWhileClosed(res, verdict, ticketNo);
  }

  // What to do with the saved files. The customer's name (as Syncro holds it)
  // is for the technician only: left out while Customer view is showing.
  function savedText(d) {
    const cmd = String(d.cmdName || '');
    let msg = 'Saved to ' + String(d.folder || 'Downloads') + '. Double-click ‘' + cmd + '’ (or right-click it and choose Run as administrator). Do not run the installer in the ‘Do not open’ folder by itself: on its own it enrols the installer link’s default customer.';
    const name = typeof d.expectedName === 'string' ? d.expectedName.trim() : '';
    if (name && !customerView()) msg += ' The installer should name ' + name + ', the customer on ticket #' + d.ticketNumber + '. If it names anyone else, close it.';
    else msg += ' If the installer names anyone other than the customer on ticket #' + d.ticketNumber + ', close it.';
    msg += ' When it has finished, check this PC’s asset in Syncro is under the right customer before handing the PC back.';
    return msg;
  }

  // "Download installer": main downloads and checks the installer exactly as for
  // Install agent, saves it with a .cmd for this customer id and opens File
  // Explorer. Nothing is run here.
  async function download() {
    if (busy || !pending || !pending.customerId) return;
    if (!ticketUnchanged()) return;
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Download the agent installer for this ticket'))) return;
    if (busy) return;
    busy = true; phase = 'download'; progress = null; mustSee = false; lastRes = null; setButtons(false); els.cancel.disabled = true;
    const key = 'syncro-agent-download';
    try {
      if (!state.hasLink) {
        const saved = await window.agent.setLink({ link: els.link.value });
        if (!saved || !saved.ok || saved.cleared) { status((saved && saved.message) || 'Paste the account-wide installer link from Syncro.', 'error'); return; }
        state.hasLink = true; show(els.setup, false); els.go.textContent = 'Install agent';
      }
      status('Checking the ticket and customer with Syncro…');
      window.TMActivity && window.TMActivity.start(key, 'Downloading Syncro agent installer');
      const res = await window.agent.download({ customerId: pending.customerId, ticketNumber: pending.number });
      stopTick();
      if (res && res.needsLink) { state.hasLink = false; show(els.setup, true); els.go.textContent = 'Save link and install'; }
      if (res && res.ok === true && res.data) status(savedText(res.data), 'ok');
      else status((res && res.message) || 'The installer could not be downloaded. Nothing was saved.', 'error');
    } catch (e) {
      stopTick();
      status('Could not download the installer (' + ((e && e.message) || e) + '). Nothing was saved. Try again.', 'error');
    } finally {
      window.TMActivity && window.TMActivity.end(key);
      stopTick();
      busy = false; phase = null; progress = null; els.cancel.disabled = false;
      setButtons(true);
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
    els.dl = $('#agentDownload');
    els.cancel = $('#agentCancel');
    els.setLink = $('#agentSetLink');
    els.setSave = $('#agentSetSave');
    els.setClear = $('#agentSetClear');
    els.setStatus = $('#agentSetStatus');
    if (!els.btn || !els.modal || !window.agent) return;

    els.btn.addEventListener('click', open);
    els.go.addEventListener('click', go);
    if (els.dl) els.dl.addEventListener('click', download);
    els.cancel.addEventListener('click', close);
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) close(); });
    // Escape closes it (not while the installer is downloading or running; during
    // the Syncro after-check it may) and Tab stays inside it.
    if (window.tmModal) window.tmModal.attach(els.modal, close);
    if (window.agent.onProgress) window.agent.onProgress(onProgress);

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
