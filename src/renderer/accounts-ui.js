'use strict';

// Settings → Supplier accounts: Target Components, eBay and GitHub part-number
// sync keys in one place. Keys go straight to main through the existing
// target/ebay/github channels and are never read back (only "saved or not").
// After any change a 'tm:supplier-keys' event lets the PC Builder and the
// parts search pick the new state up without a restart.
(function () {
  function $(s) { return document.querySelector(s); }
  function say(node, msg, kind) {
    if (!node) return;
    node.textContent = msg || '';
    node.style.color = kind === 'error' ? 'var(--danger)' : kind === 'ok' ? 'var(--ok-text, #7fd6a0)' : 'var(--text-dim)';
  }
  function changed(kind) { try { document.dispatchEvent(new CustomEvent('tm:supplier-keys', { detail: { kind, from: '' } })); } catch (e) { /* ignore */ } }

  const ROWS = [
    {
      kind: 'target', api: () => window.target, state: '#acctTgtState', status: '#acctTgtStatus',
      save: '#acctTgtSave', test: '#acctTgtTest', clear: '#acctTgtClear',
      fields: [{ sel: '#acctTgtAccount', key: 'account', label: 'account code', secret: false }, { sel: '#acctTgtSecurity', key: 'security', label: 'XML security code', secret: true }],
      has: (s) => !!(s && s.hasKeys), on: 'Saved. The PC Builder and live Target prices are on.', off: 'Not set. Enter your account code and XML security code below.',
      needBoth: 'Enter both the account code and the XML security code.',
    },
    {
      kind: 'ebay', api: () => window.ebay, state: '#acctEbayState', status: '#acctEbayStatus',
      save: '#acctEbaySave', test: '#acctEbayTest', clear: '#acctEbayClear',
      fields: [{ sel: '#acctEbayApp', key: 'appId', label: 'App ID', secret: false }, { sel: '#acctEbayCert', key: 'certId', label: 'Cert ID', secret: true }],
      has: (s) => !!(s && s.hasKeys), on: 'Saved. Live eBay prices are on.', off: 'Not set.',
      needBoth: 'Enter both the App ID and the Cert ID.',
    },
    {
      kind: 'github', api: () => window.github, testApi: () => window.partsdb, state: '#acctGhState', status: '#acctGhStatus',
      save: '#acctGhSave', test: '#acctGhTest', clear: '#acctGhClear',
      fields: [{ sel: '#acctGhToken', key: 'token', label: 'token', secret: true }],
      has: (s) => !!(s && s.hasToken), on: 'Saved. Pinned part numbers sync across your devices.', off: 'Not set.',
      needBoth: 'Paste a token first.',
    },
  ];

  function wire(row) {
    const st = $(row.state), status = $(row.status), saveB = $(row.save), testB = $(row.test), clearB = $(row.clear);
    const inputs = row.fields.map((f) => $(f.sel));
    if (!st || !saveB || inputs.some((i) => !i)) return;
    let saved = false;
    async function refresh() {
      const api = row.api();
      if (!api || !api.get) { say(st, ''); return; }
      try {
        saved = row.has(await api.get());
        say(st, saved ? row.on : row.off, saved ? 'ok' : '');
        inputs.forEach((i) => { i.placeholder = saved ? '•••••••• (saved, leave blank to keep)' : i.dataset.ph; });
        if (clearB) clearB.disabled = !saved;
      } catch (e) { say(st, ''); }
    }
    inputs.forEach((i) => { i.dataset.ph = i.placeholder; });
    saveB.addEventListener('click', async () => {
      const api = row.api(); if (!api || !api.save) return;
      const vals = inputs.map((i) => i.value.trim());
      const filled = vals.filter(Boolean).length;
      if (!filled) { say(status, saved ? 'Nothing to change. Type a new value to replace the saved one.' : row.needBoth, saved ? '' : 'error'); return; }
      // A first save needs every field; once saved, any one can be replaced on its own.
      if (!saved && filled < vals.length) { say(status, row.needBoth, 'error'); return; }
      const payload = {}; row.fields.forEach((f, n) => { if (vals[n]) payload[f.key] = vals[n]; });
      saveB.disabled = true;
      try {
        await api.save(payload);
        inputs.forEach((i) => { i.value = ''; });
        await refresh();
        say(status, saved ? 'Saved. Use Test connection to check it works.' : 'Not saved. Check the values and try again.', saved ? 'ok' : 'error');
        changed(row.kind);
      } catch (e) { say(status, 'Could not save: ' + ((e && e.message) || e), 'error'); }
      saveB.disabled = false;
    });
    if (testB) testB.addEventListener('click', async () => {
      const api = (row.testApi || row.api)(); if (!api || !api.test) return;
      testB.disabled = true; say(status, 'Testing…');
      try { const r = await api.test(); const ok = !!(r && r.ok); say(status, (r && r.message) || (ok ? 'Connected.' : 'Test failed.'), ok ? 'ok' : 'error'); }
      catch (e) { say(status, 'Test failed: ' + ((e && e.message) || e), 'error'); }
      testB.disabled = false;
    });
    if (clearB) clearB.addEventListener('click', async () => {
      const api = row.api(); if (!api || !api.save) return;
      const yes = window.tmConfirm ? await window.tmConfirm('Remove the saved ' + row.fields.map((f) => f.label).join(' and ') + '?') : true;
      if (!yes) return;
      const payload = {}; row.fields.forEach((f) => { payload[f.key] = null; });
      try { await api.save(payload); await refresh(); say(status, 'Removed.', ''); changed(row.kind); }
      catch (e) { say(status, 'Could not remove: ' + ((e && e.message) || e), 'error'); }
    });
    inputs.forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveB.click(); } }));
    refresh();
    document.addEventListener('tm:supplier-keys', (e) => { if (e.detail && e.detail.kind === row.kind && e.detail.from) refresh(); });
  }

  function init() {
    ROWS.forEach(wire);
    const help = $('#acctEbayHelp');
    if (help) help.addEventListener('click', () => { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://developer.ebay.com/join'); });
  }

  // Jump to this card from elsewhere (PC Builder, parts search).
  window.tmOpenSupplierAccounts = function (focusSel) {
    const tab = document.querySelector('.tab[data-tab="settings"]');
    if (tab) tab.click();
    setTimeout(() => {
      const card = document.getElementById('settingsSuppliers');
      if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
      const f = focusSel && document.querySelector(focusSel);
      if (f) setTimeout(() => f.focus({ preventScroll: true }), 250);
    }, 60);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
