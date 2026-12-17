'use strict';

// Settings → Connections → Microsoft 365 (report PDFs).
// Paste the client and tenant IDs once, then sign in through the web browser.
// The page never sees the IDs once saved, the sign-in or the account's address:
// main only says whether each is set (window.msAccount.status()).
(function () {
  const els = {};
  let busy = false;

  function $(s) { return document.querySelector(s); }

  function say(msg, kind) {
    if (!els.status) return;
    els.status.textContent = msg || '';
    els.status.style.color = kind === 'error' ? 'var(--danger)' : kind === 'ok' ? 'var(--ok-text, #7fd6a0)' : 'var(--text-dim)';
  }
  let hadFocus = false;
  function setBusy(on) {
    // A button that is disabled, or hidden when the view changes (Save and
    // sign in, Sign out), drops the focus: put it back on the button that now
    // stands in its place, so keyboard users don't lose their place.
    if (on) hadFocus = !!(els.card && document.activeElement && els.card.contains(document.activeElement));
    busy = on;
    for (const b of [els.save, els.signOut, els.test]) if (b) b.disabled = on;
    const act = document.activeElement;
    const stillHere = !!(act && els.card && els.card.contains(act) && !act.disabled && act.getClientRects().length);
    if (!on && hadFocus && els.card && !stillHere) {
      const next = els.in.hidden ? els.save : els.test;
      try { next.focus(); } catch { /* ignore */ }
    }
  }

  async function refresh() {
    if (!window.msAccount) return null;
    let s = null;
    try { const r = await window.msAccount.status(); s = r && r.ok ? r.data : null; } catch { s = null; }
    if (!s) return null;
    els.out.hidden = !!s.signedIn;
    els.in.hidden = !s.signedIn;
    els.clientId.placeholder = s.clientIdSaved ? 'Saved (leave blank to keep it)' : 'From Entra → App registrations → TM Toolset Reports';
    els.tenantId.placeholder = s.tenantIdSaved ? 'Saved (leave blank to keep it)' : 'From the same Overview page';
    return s;
  }

  async function save() {
    if (busy || !window.msAccount) return;
    const clientId = els.clientId.value.trim();
    const tenantId = els.tenantId.value.trim();
    setBusy(true);
    try {
      if (clientId || tenantId) {
        const r = await window.msAccount.saveIds({ clientId, tenantId });
        if (!r || !r.ok) { say((r && r.error) || 'The IDs could not be saved. Try again.', 'error'); return; }
        els.clientId.value = ''; els.tenantId.value = '';
        if (!r.data || !r.data.configured) { await refresh(); say('Saved. Now paste the ' + (r.data && r.data.clientIdSaved ? 'tenant ID' : 'client ID') + ' as well, then press Save and sign in.', 'error'); return; }
      } else {
        const s = await refresh();
        if (!s || !s.configured) { say('Paste the client ID and tenant ID from Entra first. Setup steps shows where to find them.', 'error'); return; }
      }
      say('Waiting for you to sign in in your web browser… If you close it, this stops by itself after 5 minutes.');
      const r = await window.msAccount.signIn();
      await refresh();
      if (r && r.ok) say('Signed in. Press Test to check the app’s OneDrive folder can be reached.', 'ok');
      else say((r && r.error) || 'Microsoft 365 sign-in didn’t work. Try again.', 'error');
    } catch {
      say('Microsoft 365 sign-in didn’t work. Restart TM Toolset and try again.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (busy || !window.msAccount) return;
    setBusy(true);
    try {
      const r = await window.msAccount.signOut();
      await refresh();
      if (r && r.ok) say('Signed out. The sign-in has been removed from this USB stick. The IDs are kept, so Save and sign in is all you need next time.', 'ok');
      else say((r && r.error) || 'The sign-in could not be removed. Try again.', 'error');
    } catch {
      say('The sign-in could not be removed. Restart TM Toolset and try again.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    if (busy || !window.msAccount) return;
    setBusy(true);
    say('Testing…');
    try {
      const r = await window.msAccount.test();
      await refresh();
      if (r && r.ok) say((r.data && r.data.message) || 'Signed in, and the app’s OneDrive folder can be reached.', 'ok');
      else say((r && r.error) || 'The test didn’t work. Try again.', 'error');
    } catch {
      say('The test didn’t work. Restart TM Toolset and try again.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function openHelp() {
    if (!els.help) return;
    els.help.hidden = false;
    const c = $('#msHelpClose');
    if (c) { try { c.focus(); } catch { /* ignore */ } }
  }
  function closeHelp() { if (els.help) els.help.hidden = true; }

  function init() {
    els.card = $('#msCard');
    if (!els.card) return;
    els.out = $('#msOut'); els.in = $('#msIn');
    els.clientId = $('#msClientId'); els.tenantId = $('#msTenantId');
    els.save = $('#msSave'); els.signOut = $('#msSignOut'); els.test = $('#msTest');
    els.status = $('#msStatus');
    els.help = $('#msHelpModal');
    els.save.addEventListener('click', save);
    els.signOut.addEventListener('click', signOut);
    els.test.addEventListener('click', test);
    $('#msHelp').addEventListener('click', openHelp);
    const close = $('#msHelpClose');
    if (close) close.addEventListener('click', closeHelp);
    if (els.help) {
      els.help.addEventListener('click', (e) => { if (e.target === els.help) closeHelp(); });
      if (window.tmModal) window.tmModal.attach(els.help, closeHelp);
    }
    [els.clientId, els.tenantId].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }));
    // No bridge to main (never in the app itself): no card, rather than buttons that do nothing.
    if (!window.msAccount) { els.card.remove(); els.card = null; return; }
    refresh();
  }

  // The report's status box signs in from here too, then refreshes this card.
  window.tmMsAccount = { refresh: () => (els.card ? refresh() : Promise.resolve(null)) };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
