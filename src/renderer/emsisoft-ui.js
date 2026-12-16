'use strict';

// Emsisoft deployment UI: the Settings-tab key/defaults card, and the
// "Deploy Emsisoft" popup launched from the ticket bar.
//
// Flow (matches the agreed workflow): pick the ticket in the top bar → click
// Deploy Emsisoft → choose Trial / Monthly / Licence key → confirm (the exact
// licence key that will be spent is shown first) → workspace is created →
// installer links appear (the install token stays hidden behind a reveal, with
// its "never share publicly" warning) → a private note is written to the ticket.

(function () {
  var PRODUCTS = [{ code: 'EBS', label: 'Business Security' }, { code: 'EES', label: 'Enterprise Security' }];
  var defaults = { option: 'coupon', product: 'EBS', seats: 1, logToTicket: true };

  function $(s) { return document.querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    (Array.isArray(kids) ? kids : (kids == null ? [] : [kids])).forEach(function (c) {
      if (c == null || c === false) return;
      n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    });
    return n;
  }
  function fill(node, kids) { node.textContent = ''; (Array.isArray(kids) ? kids : [kids]).forEach(function (c) { if (c != null && c !== false) node.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c))); }); }

  function toast(message, kind) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = message;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = 'toast'; }, 3200);
  }

  function fmtDate(v) {
    if (!v) return '';
    var d = new Date(v);
    if (isNaN(d)) return String(v);
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function productLabel(code) {
    for (var i = 0; i < PRODUCTS.length; i++) if (PRODUCTS[i].code === code) return PRODUCTS[i].label;
    return code || '';
  }
  function licenceLabel(l) {
    var bits = [];
    if (l.product) bits.push(l.product);
    if (l.seats != null) bits.push(l.seats + (l.seats === 1 ? ' seat' : ' seats'));
    if (l.months != null) bits.push(l.months + ' mo');
    if (l.expiry) bits.push('expires ' + fmtDate(l.expiry));
    var label = bits.join(' · ');
    return (label ? label + '  —  ' : '') + l.key;
  }

  // ───────────────────────── Settings card ─────────────────────────
  function initSettings() {
    var key = $('#emsKey'), save = $('#emsSave'), test = $('#emsTest'), st = $('#emsStatus');
    if (!key) return;
    var defOption = $('#emsDefOption'), defProduct = $('#emsDefProduct'), defSeats = $('#emsDefSeats'), defLog = $('#emsDefLog'), defSt = $('#emsDefStatus');
    var defPolicy = $('#emsDefPolicy'), policyHint = $('#emsDefPolicyHint');
    var policyTemplates = [];

    function setStatus(node, msg, kind) { if (!node) return; node.textContent = msg || ''; node.style.color = kind === 'error' ? 'var(--danger)' : kind === 'ok' ? 'var(--ok-text, #7fd6a0)' : 'var(--text-dim)'; }

    async function loadPolicyTemplates() {
      if (!defPolicy) return;
      try {
        var r = await window.emsisoft.listPolicyTemplates();
        if (r && r.ok && Array.isArray(r.templates)) {
          policyTemplates = r.templates;
          defPolicy.innerHTML = '';
          defPolicy.appendChild(el('option', { value: '', text: '(none — leave Emsisoft’s default)' }));
          policyTemplates.forEach(function (t) { defPolicy.appendChild(el('option', { value: t.guid, text: t.name || t.guid })); });
          if (defaults.policyTemplate && defaults.policyTemplate.guid) defPolicy.value = defaults.policyTemplate.guid;
          if (policyHint) policyHint.textContent = policyTemplates.length ? 'Applied to each new deployment.' : 'No policy templates found in your Emsisoft partner account.';
        } else if (policyHint) {
          policyHint.textContent = (r && r.message) || 'Save your API key first to load policy templates.';
        }
      } catch (e) { /* ignore */ }
    }

    // Populate product dropdown.
    function fillProducts(sel, chosen) {
      if (!sel) return;
      sel.innerHTML = '';
      PRODUCTS.forEach(function (p) { sel.appendChild(el('option', { value: p.code, text: p.code + ' — ' + p.label })); });
      if (chosen) sel.value = chosen;
    }

    async function loadProducts() {
      try { var r = await window.emsisoft.products(); if (r && r.ok && Array.isArray(r.products) && r.products.length) PRODUCTS = r.products; } catch (e) { /* keep fallback */ }
      fillProducts(defProduct, defaults.product);
    }

    async function refresh() {
      try {
        var s = await window.emsisoft.get();
        key.placeholder = s && s.hasKey ? '•••••••• (saved — leave blank to keep)' : 'Paste your Emsisoft API key';
        defaults = (s && s.defaults) || defaults;
        if (defOption) defOption.value = defaults.option;
        if (defProduct) defProduct.value = defaults.product;
        if (defSeats) defSeats.value = defaults.seats;
        if (defLog) defLog.checked = defaults.logToTicket !== false;
        if (defPolicy && defaults.policyTemplate) defPolicy.value = defaults.policyTemplate.guid || '';
      } catch (e) { /* ignore */ }
    }

    save.addEventListener('click', async function () {
      var payload = {};
      if (key.value) payload.key = key.value;
      if (!key.value) { setStatus(st, 'Enter the API key to save (or it is already saved).', 'error'); return; }
      try { await window.emsisoft.save(payload); key.value = ''; if (window.TMReveal) window.TMReveal.hide(key); await refresh(); loadPolicyTemplates(); setStatus(st, 'Saved.', 'ok'); }
      catch (e) { setStatus(st, 'Could not save: ' + ((e && e.message) || e), 'error'); }
    });
    test.addEventListener('click', async function () {
      setStatus(st, 'Testing…');
      var payload = {}; if (key.value) payload.key = key.value;
      try { var res = await window.emsisoft.test(payload); setStatus(st, res.message, res.ok ? 'ok' : 'error'); }
      catch (e) { setStatus(st, 'Test failed: ' + ((e && e.message) || e), 'error'); }
    });

    async function saveDefaults() {
      var pt = { guid: '', name: '' };
      if (defPolicy && defPolicy.value) {
        pt.guid = defPolicy.value;
        var hit = policyTemplates.filter(function (t) { return t.guid === defPolicy.value; })[0];
        pt.name = hit ? hit.name : '';
      }
      var d = {
        option: defOption ? defOption.value : defaults.option,
        product: defProduct ? defProduct.value : defaults.product,
        seats: defSeats ? parseInt(defSeats.value, 10) || 1 : defaults.seats,
        logToTicket: defLog ? defLog.checked : defaults.logToTicket,
        policyTemplate: pt,
      };
      try { var r = await window.emsisoft.save({ defaults: d }); defaults = (r && r.defaults) || d; setStatus(defSt, 'Defaults saved.', 'ok'); setTimeout(function () { setStatus(defSt, ''); }, 1500); }
      catch (e) { setStatus(defSt, 'Could not save defaults.', 'error'); }
    }
    [defOption, defProduct, defSeats, defLog, defPolicy].forEach(function (c) { if (c) c.addEventListener('change', saveDefaults); });
    var policyReload = $('#emsDefPolicyReload');
    if (policyReload) policyReload.addEventListener('click', function () { if (policyHint) policyHint.textContent = 'Loading…'; loadPolicyTemplates(); });

    // Defer the Settings-card data fetches (product list, partner-API key
    // status, policy templates) until the Settings tab is first opened. The
    // panel is hidden at boot, and the deploy modal loads its own data, so
    // these three IPC/network calls on startup are wasted work. The event
    // listeners above are still wired at boot so the controls work on open.
    var settingsTab = document.querySelector('.tab[data-tab="settings"]');
    function loadSettingsData() { loadProducts(); refresh().then(function () { loadPolicyTemplates(); }); }
    if (settingsTab) {
      var emsStarted = false;
      settingsTab.addEventListener('click', function () {
        if (!emsStarted) { emsStarted = true; loadSettingsData(); }
      });
    } else {
      loadSettingsData();
    }
  }

  // ───────────────────────── Deploy modal ─────────────────────────
  var modal, body, titleEl;
  var ctx = null;

  var lastFocus = null;
  function openModal() {
    if (!modal) return;
    try { lastFocus = document.activeElement; } catch (e) { lastFocus = null; }
    modal.hidden = false;
    // Move focus into the dialog so keyboard/screen-reader users land inside it.
    setTimeout(function () { try { var c = $('#emsClose') || body; if (c && c.focus) c.focus(); } catch (e) { /* ignore */ } }, 0);
  }
  function closeModal() {
    // A deploy can spend a licence key. Its result must be shown (and logged)
    // in the dialog that asked for it, so the dialog stays open until it lands.
    if (ctx && ctx.busy) { toast('Still working with Emsisoft. Please wait for it to finish.'); return; }
    if (modal) { modal.hidden = true; }
    ctx = null;
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* ignore */ }
    lastFocus = null;
  }

  function goSettings() {
    closeModal();
    if (window.tmSettingsGo) { window.tmSettingsGo('connections', '#emsKey'); return; }
    var tab = document.querySelector('.tab[data-tab="settings"]');
    if (tab) tab.click();
  }

  function stepConfigMissing() {
    titleEl.textContent = 'Deploy Emsisoft';
    fill(body, [
      el('p', { class: 'muted', text: 'Emsisoft isn’t set up yet. Add your Emsisoft partner API key in Settings, then come back and deploy.' }),
      el('div', { class: 'modal__actions' }, [
        el('button', { class: 'btn btn--ghost', type: 'button', text: 'Cancel', onclick: closeModal }),
        el('button', { class: 'btn btn--primary', type: 'button', text: 'Open Settings', onclick: goSettings }),
      ]),
    ]);
  }

  function productSelect(id, chosen) {
    var sel = el('select', { id: id, class: 'ems-select' });
    PRODUCTS.forEach(function (p) { sel.appendChild(el('option', { value: p.code, text: p.code + ' — ' + p.label })); });
    sel.value = chosen || (PRODUCTS[0] && PRODUCTS[0].code) || 'EBS';
    return sel;
  }

  function stepForm() {
    titleEl.textContent = 'Deploy Emsisoft';
    var t = ctx.ticket;
    var option = ctx.option || defaults.option;

    // option segmented control
    var seg = el('div', { class: 'ems-seg' });
    [['coupon', 'Licence key'], ['msp', 'Monthly'], ['trial', 'Trial']].forEach(function (o) {
      seg.appendChild(el('button', {
        type: 'button', 'data-opt': o[0], text: o[1],
        'aria-pressed': String(option === o[0]),
        onclick: function () {
          // Keep what is in the boxes: redrawing must not bring back a name or
          // an email address the technician has just changed or deleted.
          if ($('#emsName')) ctx.name = $('#emsName').value;
          if ($('#emsEmail')) ctx.email = $('#emsEmail').value;
          ctx.option = o[0]; stepForm();
        },
      }));
    });

    // dynamic licence area
    var area = el('div', { class: 'ems-area' });
    if (option === 'coupon') {
      var sel = el('select', { id: 'emsLicSel', class: 'ems-select' });
      sel.appendChild(el('option', { value: '', text: 'Loading your unused licences…' }));
      area.appendChild(el('label', { class: 'field' }, [el('span', { text: 'Licence to use' }), sel]));
      var hint = el('p', { class: 'muted ems-hint' });
      area.appendChild(hint);
      var listFor = ctx;
      window.emsisoft.listLicences({}).then(function (r) {
        if (ctx !== listFor) return; // dialog closed or reopened meanwhile
        if (!r || !r.ok) { sel.innerHTML = ''; sel.appendChild(el('option', { value: '', text: '(couldn’t load — see below)' })); hint.textContent = (r && r.message) || 'Could not load licences.'; return; }
        ctx.licences = r.licences || [];
        sel.innerHTML = '';
        if (!ctx.licences.length) { sel.appendChild(el('option', { value: '', text: 'No unused licences available' })); hint.textContent = 'No unused licence coupons found. Add licences in MyEmsisoft, or use Monthly / Trial instead.'; return; }
        ctx.licences.forEach(function (l, i) { sel.appendChild(el('option', { value: String(i), text: licenceLabel(l) })); });
        sel.value = '0';
        hint.textContent = 'This key is spent permanently when you deploy.';
      }, function () { sel.innerHTML = ''; sel.appendChild(el('option', { value: '', text: '(error loading licences)' })); });
    } else if (option === 'msp') {
      area.appendChild(el('label', { class: 'field' }, [el('span', { text: 'Product' }), productSelect('emsProd', ctx.product || defaults.product)]));
      area.appendChild(el('label', { class: 'field' }, [el('span', { text: 'Seats (monthly billing)' }), el('input', { id: 'emsSeats', type: 'number', min: '1', value: String(ctx.seats || defaults.seats || 1) })]));
      area.appendChild(el('p', { class: 'muted ems-hint', text: 'Adds the workspace to your monthly MSP billing plan.' }));
    } else { // trial
      area.appendChild(el('label', { class: 'field' }, [el('span', { text: 'Product' }), productSelect('emsProd', ctx.product || defaults.product)]));
      area.appendChild(el('p', { class: 'muted ems-hint', text: 'Starts a trial — no licence is used.' }));
    }

    fill(body, [
      el('label', { class: 'field' }, [el('span', { text: 'Workspace name' }), el('input', { id: 'emsName', type: 'text', value: ctx.name != null ? ctx.name : (t.customerName || '') })]),
      el('label', { class: 'field' }, [el('span', { text: 'Customer email (invite)' }), el('input', { id: 'emsEmail', type: 'email', value: ctx.email || '', placeholder: ctx.emailLoading ? 'Looking up from Syncro…' : 'name@example.com' })]),
      el('div', { class: 'field' }, [el('span', { class: 'ems-lbl', text: 'Licence' }), seg]),
      area,
      el('div', { class: 'ems-existing' }, [
        el('span', { class: 'muted ems-hint', text: 'Already deployed for this customer?' }),
        el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Check for an existing workspace', onclick: checkExisting }),
      ]),
      el('div', { class: 'modal__actions' }, [
        el('button', { class: 'btn btn--ghost', type: 'button', text: 'Cancel', onclick: closeModal }),
        el('button', { class: 'btn btn--primary', type: 'button', text: 'Continue', onclick: collectAndConfirm }),
      ]),
    ]);

    // Pre-fill email from Syncro once.
    if (ctx.email == null && !ctx.emailTried && t.customerId && window.syncro && window.syncro.getCustomer) {
      ctx.emailTried = true;
      var startedFor = ctx; // bind this lookup to THIS deploy modal
      window.syncro.getCustomer({ customerId: t.customerId }).then(function (r) {
        if (ctx !== startedFor) return; // modal was closed/reopened for another customer — never cross-fill
        // Only fill an EMPTY box that is on screen, and only then remember the
        // address. If the form is not showing (the technician has moved on) or
        // the box already holds something, the address is not used at all, so
        // it can never be sent to Emsisoft without having been seen.
        if (r && r.ok && r.customer && r.customer.email) { var inp = $('#emsEmail'); if (inp && !inp.value && !ctx.email) { inp.value = r.customer.email; ctx.email = r.customer.email; } }
      }, function () { /* ignore */ });
    }
  }

  function collectAndConfirm() {
    var name = ($('#emsName') && $('#emsName').value || '').trim();
    var email = ($('#emsEmail') && $('#emsEmail').value || '').trim();
    ctx.name = name; ctx.email = email;
    var option = ctx.option || defaults.option;
    if (!name) { toast('Enter a workspace name.', 'error'); return; }

    var licence, summary, warn = '';
    if (option === 'coupon') {
      var sel = $('#emsLicSel');
      var idx = sel ? parseInt(sel.value, 10) : NaN;
      if (!(ctx.licences && ctx.licences[idx])) { toast('Select a licence key.', 'error'); return; }
      var l = ctx.licences[idx];
      licence = { type: 'coupon', coupon: l.key, product: l.product };
      summary = 'Assign licence key ' + l.key + (l.product ? ' (' + l.product + ')' : '') + '.';
      warn = 'This permanently spends licence key ' + l.key + '.';
    } else if (option === 'msp') {
      var prod = $('#emsProd') ? $('#emsProd').value : defaults.product;
      var seats = parseInt($('#emsSeats') ? $('#emsSeats').value : defaults.seats, 10);
      if (!(seats > 0)) { toast('Enter a seat count.', 'error'); return; }
      ctx.product = prod; ctx.seats = seats;
      licence = { type: 'msp', product: prod, seats: seats };
      summary = 'Add to monthly MSP billing: ' + seats + ' seat' + (seats === 1 ? '' : 's') + ' of ' + prod + ' — ' + productLabel(prod) + '.';
      warn = 'This starts recurring monthly billing for ' + seats + ' seat' + (seats === 1 ? '' : 's') + '.';
    } else {
      var tprod = $('#emsProd') ? $('#emsProd').value : defaults.product;
      ctx.product = tprod;
      licence = { type: 'trial', product: tprod };
      summary = 'Start a trial of ' + tprod + ' — ' + productLabel(tprod) + '. No licence used.';
    }
    ctx.licence = licence;
    stepConfirm(summary, warn);
  }

  function stepConfirm(summary, warn) {
    titleEl.textContent = 'Confirm deploy';
    fill(body, [
      el('div', { class: 'ems-confirm' }, [
        el('p', {}, [el('strong', { text: 'Create workspace “' + ctx.name + '”' }), ctx.email ? (' and invite ' + ctx.email) : '', '.']),
        el('p', { text: summary }),
        warn ? el('p', { class: 'ems-warn', text: '⚠ ' + warn }) : null,
      ]),
      el('div', { class: 'modal__actions' }, [
        el('button', { class: 'btn btn--ghost', type: 'button', text: 'Back', onclick: stepForm }),
        el('button', { class: 'btn btn--primary', type: 'button', text: 'Deploy now', onclick: runDeploy }),
      ]),
    ]);
  }

  // Asked at the moment of deploying (or fetching links), not only when the
  // dialog opened: the top-bar ticket must still be the one this dialog is
  // for, and the wrong-customer guard may have a warning to ask about now.
  // backToForm: on "No, stop", go back to the form (Deploy now). Fetching
  // links for a workspace that already exists stays where it is instead: the
  // form would offer to deploy (and spend a licence) a second time.
  async function readyToSend(mine, backToForm) {
    if (!mine || mine.asking || mine.busy) return false;
    var now = window.activeTicket && window.activeTicket.get ? window.activeTicket.get() : null;
    if (!now || !mine.ticket || String(now.id) !== String(mine.ticket.id)) {
      toast('The ticket changed. Close this and open Deploy Emsisoft again.', 'error');
      return false;
    }
    if (!window.tmTicketGuard) return true;
    var ok = false;
    mine.asking = true;
    try { ok = await window.tmTicketGuard.confirm('Deploy Emsisoft'); } catch (e) { ok = false; }
    finally { mine.asking = false; }
    if (ctx !== mine) return false; // closed while the question was open
    if (!ok) { if (backToForm) stepForm(); return false; }
    return true;
  }

  async function runDeploy() {
    if (!(await readyToSend(ctx, true))) return;
    titleEl.textContent = 'Deploying…';
    fill(body, [el('p', { class: 'muted', text: 'Creating the workspace and fetching installer links… This can take a couple of minutes. Please leave this window open.' })]);
    var mine = ctx; // the result belongs to THIS dialog only
    mine.busy = true;
    mine.unconfirmed = '';
    var attempted = licenceLine(mine.licence);
    function done(res) {
      mine.busy = false;
      if (ctx !== mine) return; // never show or log a result in another ticket's dialog
      if (res && res.ok && res.guid) ctx.createdGuid = res.guid; // made by this dialog, not an existing one
      if (res && res.maybeExists) {
        // Emsisoft timed out and a workspace with this name is there now. It may
        // be ours or another customer's: ask, never assume.
        ctx.unconfirmed = attempted;
        if (res.count > 1 || !res.guid) stepAmbiguous(res.name || ctx.name, res.count || 2);
        else stepExists(res.guid, res.name || ctx.name, res.count || 1, true);
        return;
      }
      stepResult(res);
    }
    window.emsisoft.deploy({ name: mine.name, customerEmail: mine.email, licence: mine.licence }).then(done, function (e) {
      done({ ok: false, message: (e && e.message) || String(e) });
    });
  }

  // On-demand: check whether a workspace already exists for this customer.
  function checkExisting() {
    var name = ($('#emsName') && $('#emsName').value || ctx.name || '').trim();
    if (!name) { toast('Enter a workspace name first.', 'error'); return; }
    ctx.name = name;
    if ($('#emsEmail')) ctx.email = $('#emsEmail').value.trim();
    titleEl.textContent = 'Checking…';
    fill(body, [el('p', { class: 'muted', text: 'Checking Emsisoft for an existing workspace…' })]);
    var mine = ctx;
    window.emsisoft.findWorkspace({ name: name }).then(function (f) {
      if (ctx !== mine) return;
      if (f && f.ok && f.found && (f.ambiguous || f.count > 1 || !f.guid)) { stepAmbiguous(f.name || name, f.count || 2); return; }
      if (f && f.ok && f.found && f.guid) { stepExists(f.guid, f.name || name, f.count || 1, false); return; }
      stepForm();
      if (f && f.ok) toast('No existing workspace named “' + name + '”.');
      else toast((f && f.message) || 'Check failed.', 'error');
    }, function (e) { if (ctx !== mine) return; stepForm(); toast((e && e.message) || 'Check failed.', 'error'); });
  }

  // Retry after a failed deploy: first check whether a prior (timed-out) attempt
  // actually created the workspace. A workspace with the same name is only a
  // hint (another customer can share the name), so it is shown as a question
  // and never used without the technician saying so.
  function retryDeploy() {
    titleEl.textContent = 'Checking…';
    fill(body, [el('p', { class: 'muted', text: 'Checking whether the workspace was created, before trying again…' })]);
    if (ctx && ctx.name && window.emsisoft.findWorkspace) {
      var mine = ctx;
      window.emsisoft.findWorkspace({ name: ctx.name }).then(function (f) {
        if (ctx !== mine) return;
        if (f && f.ok && f.found) {
          ctx.unconfirmed = licenceLine(ctx.licence);
          if (f.ambiguous || f.count > 1 || !f.guid) stepAmbiguous(f.name || ctx.name, f.count || 2);
          else stepExists(f.guid, f.name || ctx.name, f.count || 1, true);
          return;
        }
        runDeploy();
      }, function () { if (ctx !== mine) return; runDeploy(); });
    } else { runDeploy(); }
  }

  // Download an installer to the Downloads folder via the app (no browser, no
  // auto-install). Returns a row with a button + status.
  function downloadRow(url) {
    var status = el('div', { class: 'info-line', 'role': 'status', 'aria-live': 'polite', style: 'margin-top:4px' });
    var btn = el('button', { class: 'btn btn--primary btn--sm', type: 'button', text: 'Download installer to Downloads' });
    btn.addEventListener('click', function () { downloadInstaller(url, btn, status); });
    return el('div', { class: 'ems-dl' }, [btn, status]);
  }
  function downloadInstaller(url, btn, status) {
    if (!(window.emsisoft && window.emsisoft.download)) { if (window.sys && window.sys.openUrl) window.sys.openUrl(url); return; }
    btn.disabled = true; btn.textContent = 'Downloading…'; status.textContent = ''; status.style.color = 'var(--text-dim)';
    var off = window.emsisoft.onDownloadProgress ? window.emsisoft.onDownloadProgress(function (p) {
      if (p && typeof p.pct === 'number' && p.pct >= 0) btn.textContent = 'Downloading… ' + p.pct + '%';
    }) : null;
    window.emsisoft.download({ url: url }).then(function (r) {
      if (off) off();
      if (r && r.ok) {
        btn.disabled = false; btn.textContent = 'Download again';
        status.textContent = 'Saved to Downloads: ' + (r.name || '') + '  '; status.style.color = 'var(--ok-text, #7fd6a0)';
        status.appendChild(el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Open folder', onclick: function () { window.emsisoft.reveal({ path: r.path }); } }));
      } else {
        btn.disabled = false; btn.textContent = 'Download installer to Downloads';
        status.textContent = (r && r.message) || 'Download failed.'; status.style.color = 'var(--danger)';
      }
    }, function (e) {
      if (off) off(); btn.disabled = false; btn.textContent = 'Download installer to Downloads';
      status.textContent = (e && e.message) || 'Download failed.'; status.style.color = 'var(--danger)';
    });
  }

  function copyBtn(text) {
    var b = el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Copy' });
    b.addEventListener('click', function () { window.tmCopy(text).then(function (ok) { if (ok) { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1400); } else { b.textContent = '—'; } }); });
    return b;
  }
  function linkRow(label, url) {
    if (!url) return null;
    return el('div', { class: 'ems-link' }, [
      el('div', { class: 'ems-link__l' }, [el('strong', { text: label }), el('div', { class: 'ems-link__url', text: url })]),
      el('div', { class: 'ems-link__b' }, [copyBtn(url), el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Open', onclick: function () { if (window.sys && window.sys.openUrl) window.sys.openUrl(url); } })]),
    ]);
  }
  // Collapsible "what the deploy actually did" footer (expanded when something's
  // wrong) — shows each call to Emsisoft with its status and raw response, so a
  // failure is self-explanatory.
  function traceEl(res, open) {
    if (!res || !res.trace || !res.trace.length) return null;
    var d = el('details', { class: 'ems-trace' });
    if (open) d.setAttribute('open', '');
    d.appendChild(el('summary', { text: 'Technical detail (what Emsisoft returned)' }));
    res.trace.forEach(function (line) { d.appendChild(el('div', { class: 'ems-trace__l', text: line })); });
    return d;
  }

  function stepResult(res) {
    if (!ctx) return; // the dialog was closed: there is nowhere to show this
    // A name match after a timed-out create is a question, not a result.
    if (res && res.maybeExists) {
      if (res.count > 1 || !res.guid) stepAmbiguous(res.name || ctx.name, res.count || 2);
      else stepExists(res.guid, res.name || ctx.name, res.count || 1, true);
      return;
    }
    if (!res || !res.ok) {
      titleEl.textContent = 'Deploy failed';
      // Offer the right retry: if we already have a workspace (only the links step
      // failed), retry just the links; otherwise retry the whole deploy, which
      // first checks whether a prior timed-out attempt actually created it.
      var retryBtn = (res && res.guid)
        ? el('button', { class: 'btn btn--primary', type: 'button', text: 'Try fetching links again', onclick: function () { runGetLinks(res.guid, (res && res.name) || ctx.name); } })
        : (ctx && ctx.licence)
          ? el('button', { class: 'btn btn--primary', type: 'button', text: 'Try again', onclick: retryDeploy })
          : null;
      fill(body, [
        el('p', { class: 'ems-warn', text: (res && res.message) || 'Something went wrong.' }),
        traceEl(res, true),
        el('div', { class: 'modal__actions' }, [
          el('button', { class: 'btn btn--ghost', type: 'button', text: 'Close', onclick: closeModal }),
          el('button', { class: 'btn btn--ghost', type: 'button', text: 'Back', onclick: stepForm }),
          retryBtn,
        ]),
      ]);
      return;
    }
    titleEl.textContent = res.reused ? 'Install links' : 'Emsisoft deployed';
    var links = res.links || {};
    var kids = [el('p', {}, [el('strong', { text: 'Workspace “' + (res.name || ctx.name) + (res.reused ? '” (existing).' : '” created.') })])];
    if (res.recovered) kids.push(el('p', { class: 'muted ems-hint', text: 'Emsisoft’s server timed out mid-create, but the workspace had been created — recovered automatically.' }));

    // Which policy group the install token is for. One group → just show it; more
    // than one → let the tech pick (re-issues the token for the chosen group).
    if (res.links && (res.pgName || (res.groups && res.groups.length))) {
      var grp = el('div', { class: 'ems-group' }, [el('span', { class: 'muted ems-hint', text: 'Installs into policy group: ' })]);
      if (res.groups && res.groups.length > 1) {
        var gsel = el('select', { class: 'ems-select ems-group__sel' });
        res.groups.forEach(function (g) { var o = el('option', { value: g.guid, text: g.name || g.guid }); if (String(g.guid) === String(res.pgGuid)) o.setAttribute('selected', ''); gsel.appendChild(o); });
        gsel.addEventListener('change', function () { runGetLinks(res.guid, res.name || ctx.name, gsel.value); });
        grp.appendChild(gsel);
        grp.appendChild(el('span', { class: 'muted ems-hint', text: ' — changing re-issues the token for that group' }));
      } else {
        grp.appendChild(el('strong', { text: res.pgName || '—' }));
      }
      kids.push(grp);
    }

    // Policy template applied on deploy (when a default is set in Settings).
    if (res.policyTemplate) {
      var pt = res.policyTemplate;
      kids.push(el('p', {
        class: pt.applied ? 'muted ems-hint' : 'ems-warn',
        text: pt.applied
          ? ('Policy applied: ' + (pt.name || pt.guid))
          : ('Couldn’t apply policy' + (pt.name ? ' “' + pt.name + '”' : '') + ': ' + (pt.message || 'unknown error')),
      }));
    }

    if (res.links) {
      kids.push(el('div', { class: 'ems-links' }, [
        linkRow('Installer (web, recommended)', links.downloadUrl),
        linkRow('Installer (web, full offline)', links.downloadUrlFull),
        linkRow('Direct download', links.downloadUrlDirect),
        linkRow('Direct download (full offline)', links.downloadUrlDirectFull),
        linkRow('macOS (Apple silicon)', links.downloadUrlMacOsArm),
        linkRow('macOS (Intel)', links.downloadUrlMacOsX64),
      ]));
      if (links.downloadUrl) kids.push(downloadRow(links.downloadUrl));
      if (links.installToken) {
        var tokRow = el('div', { class: 'ems-token' });
        var revealed = false;
        var tokVal = el('code', { class: 'ems-token__val', text: '•••••• hidden' });
        var revealBtn = el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Reveal install token' });
        revealBtn.addEventListener('click', function () { revealed = !revealed; tokVal.textContent = revealed ? links.installToken : '•••••• hidden'; revealBtn.textContent = revealed ? 'Hide token' : 'Reveal install token'; });
        tokRow.appendChild(el('p', { class: 'muted ems-hint', text: 'Install token — activates software against your licence with no login. Never share it publicly.' }));
        tokRow.appendChild(el('div', { class: 'ems-token__row' }, [tokVal, revealBtn, copyBtn(links.installToken)]));
        tokRow.appendChild(el('p', { class: 'muted ems-hint', text: links.tokenExpiration ? ('Token expires ' + fmtDate(links.tokenExpiration) + '.') : 'Token expiry not reported by Emsisoft.' }));
        kids.push(tokRow);
      }
    } else if (res.message) {
      kids.push(el('p', { class: 'ems-warn', text: res.message }));
    }

    // Syncro note status line.
    var noteStatus = el('p', { class: 'info-line', 'role': 'status', 'aria-live': 'polite' });
    kids.push(noteStatus);
    kids.push(traceEl(res, !res.links)); // expand the detail when no links came back

    // When the workspace exists but links didn't come back (usually Emsisoft being
    // slow), let the tech retry JUST the links step on the same workspace — no new
    // workspace, no licence, no duplicate.
    var canRetryLinks = !res.links && res.guid;
    kids.push(el('div', { class: 'modal__actions' }, [
      ctx.ticket && ctx.ticket.id ? el('button', { class: 'btn btn--ghost', type: 'button', text: 'Log to ticket #' + ctx.ticket.number, onclick: function () { postNote(res, noteStatus, true); } }) : null,
      canRetryLinks ? el('button', { class: 'btn btn--primary', type: 'button', text: 'Try fetching links again', onclick: function () { runGetLinks(res.guid, res.name || ctx.name); } }) : null,
      el('button', { class: canRetryLinks ? 'btn btn--ghost' : 'btn btn--primary', type: 'button', text: 'Done', onclick: closeModal }),
    ]));

    fill(body, kids);

    // Auto-post the private note once if the default is on and a ticket is active.
    // Skip auto-posting for a reused/existing workspace (nothing new was deployed),
    // and when no installer links came back — a link-less result has nothing worth
    // logging, and silently consuming the one-shot note would leave a later retry
    // (with real links) unable to post. The tech can still post manually.
    if (defaults.logToTicket !== false && ctx.ticket && ctx.ticket.id && !ctx.noted && !res.reused && res.links) postNote(res, noteStatus, false);
    // Links are ready, but nothing is installed on this PC yet: the step is ticked by hand once it is.
    if (window.TMJobs && res.links) window.TMJobs.signal('emsisoft', { text: 'Install links ready', kind: 'ok', done: false });
  }

  function licenceLine(lic) {
    lic = lic || {};
    return lic.type === 'coupon' ? ('Licence key ' + (lic.coupon || ''))
      : lic.type === 'msp' ? ('Monthly MSP — ' + lic.seats + ' seat(s) of ' + (lic.product || ''))
        : lic.type === 'trial' ? ('Trial of ' + (lic.product || '')) : '';
  }
  // The note says what actually happened. For a workspace that already existed
  // nothing was deployed and no licence was used here, so it says only that
  // the install links were issued again.
  function noteBody(res) {
    var e = esc, when = new Date().toLocaleString('en-GB');
    var out;
    if (res.reused) {
      out = ['<p><strong>Emsisoft install links re-issued for existing workspace</strong> &mdash; ' + e(when) + '</p>'];
      out.push('<p>Workspace: <strong>' + e(res.name || ctx.name) + '</strong></p>');
      if (ctx.unconfirmed) out.push('<p>A deploy (' + e(ctx.unconfirmed) + ') was tried just before this and Emsisoft did not confirm it. Check in MyEmsisoft whether that licence was used.</p>');
    } else {
      var licLine = licenceLine(ctx.licence);
      out = ['<p><strong>Emsisoft deployed</strong> &mdash; ' + e(when) + '</p>'];
      out.push('<p>Workspace: <strong>' + e(res.name || ctx.name) + '</strong></p>');
      if (licLine) out.push('<p>Licence: ' + e(licLine) + '</p>');
    }
    if (res.links && res.links.downloadUrl) out.push('<p>Installer: ' + e(res.links.downloadUrl) + '</p>');
    out.push('<p><em>' + (res.reused ? 'Links issued' : 'Deployed') + ' via TM Toolset. This note is private — the installer link above carries an activation token; keep it internal.</em></p>');
    return out.join('\n');
  }
  function postNote(res, statusNode, manual) {
    if (!(window.syncro && window.syncro.postNote && ctx.ticket && ctx.ticket.id)) return;
    if (ctx.noted) {
      // already posted or in flight — never double-post to the ticket (reset to
      // false on failure below allows retry). On a manual click, say so rather
      // than appear to do nothing.
      if (manual && statusNode) { statusNode.textContent = '✓ Already logged to ticket #' + ctx.ticket.number + '.'; statusNode.style.color = 'var(--ok-text, #7fd6a0)'; }
      return;
    }
    ctx.noted = true;
    statusNode.textContent = 'Writing note to ticket #' + ctx.ticket.number + '…';
    statusNode.style.color = 'var(--text-dim)';
    var mine = ctx; // the note belongs to the ticket this dialog was opened for
    window.syncro.postNote({ ticketId: ctx.ticket.id, subject: res.reused ? 'Emsisoft install links' : 'Emsisoft deployed', body: noteBody(res), hidden: true }).then(function (r) {
      if (ctx !== mine) return;
      if (r && r.ok) { statusNode.textContent = '✓ Private note added to ticket #' + ctx.ticket.number + '.'; statusNode.style.color = 'var(--ok-text, #7fd6a0)'; }
      else { statusNode.textContent = 'Couldn’t add the note: ' + ((r && r.message) || 'unknown error'); statusNode.style.color = 'var(--danger)'; ctx.noted = false; }
    }, function (e) { if (ctx !== mine) return; statusNode.textContent = 'Couldn’t add the note: ' + ((e && e.message) || e); statusNode.style.color = 'var(--danger)'; ctx.noted = false; });
  }

  async function open() {
    var ticket = window.activeTicket && window.activeTicket.get ? window.activeTicket.get() : null;
    if (!ticket) { toast('Pick a ticket first.', 'error'); return; }
    if (ctx && ctx.busy) { toast('Still working with Emsisoft. Please wait for it to finish.'); return; }
    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Deploy Emsisoft'))) return;
    ctx = { ticket: ticket, option: defaults.option, name: null, email: null };
    var mine = ctx;
    openModal();
    titleEl.textContent = 'Deploy Emsisoft';
    fill(body, [el('p', { class: 'muted', text: 'Checking Emsisoft setup…' })]);
    try {
      var s = await window.emsisoft.get();
      if (s && s.defaults) defaults = s.defaults;
      try { var pr = await window.emsisoft.products(); if (pr && pr.ok && pr.products && pr.products.length) PRODUCTS = pr.products; } catch (e2) { /* keep fallback */ }
      if (ctx !== mine) return; // closed (or reopened for another ticket) while loading
      ctx.option = defaults.option;
      if (!s || !s.hasKey) { stepConfigMissing(); return; }
      ctx.name = (ctx.ticket && ctx.ticket.customerName) || '';
      // Straight to the form for speed. The existing-workspace check is now
      // on-demand via the "Check for an existing workspace" button on the form —
      // auto-checking every time was slow when Emsisoft's server is busy.
      stepForm();
    } catch (e) { if (ctx === mine) stepConfigMissing(); }
  }

  // A workspace with this name already exists. A matching name does not prove
  // it is this customer's (two customers can share a name), so say so and let
  // the technician decide. afterDeploy: shown because a deploy timed out.
  function stepExists(guid, name, count, afterDeploy) {
    titleEl.textContent = 'Workspace already exists';
    fill(body, [
      el('p', {}, [el('strong', { text: 'A workspace named “' + name + '” already exists' }), ' in Emsisoft.']),
      el('p', { class: 'ems-warn', text: afterDeploy
        ? 'It may be the one just created, or another customer with the same name. Check it in MyEmsisoft before using its links.'
        : 'It may belong to this customer, or to another customer with the same name. Check it in MyEmsisoft before using its links. A PC installed from the wrong links joins the other customer’s workspace.' }),
      el('p', { class: 'muted', text: 'If it is the right one, you can get its installer links instead of creating another workspace.' }),
      el('div', { class: 'modal__actions' }, [
        el('button', { class: 'btn btn--ghost', type: 'button', text: afterDeploy ? 'Back' : 'Create a new one anyway', onclick: stepForm }),
        el('button', { class: 'btn btn--primary', type: 'button', text: 'It is this customer’s: get install links', onclick: function () { runGetLinks(guid, name); } }),
      ]),
    ]);
  }

  // Two or more workspaces share the name: the app cannot tell which is this
  // customer's, so it offers no links at all.
  function stepAmbiguous(name, count) {
    titleEl.textContent = count > 1 ? 'More than one workspace has this name' : 'Workspace already exists';
    fill(body, [
      el('p', {}, [el('strong', { text: count > 1 ? (count + ' workspaces in Emsisoft are named “' + name + '”.') : ('A workspace named “' + name + '” exists, but Emsisoft did not say which one it is.') })]),
      el('p', { class: 'ems-warn', text: 'The app cannot tell which one belongs to this customer, so it will not fetch install links for any of them. Open MyEmsisoft, find the right workspace and get its install links there.' }),
      el('p', { class: 'muted', text: 'To create a new workspace here instead, go back and give it a name no other workspace has.' }),
      el('div', { class: 'modal__actions' }, [
        el('button', { class: 'btn btn--ghost', type: 'button', text: 'Close', onclick: closeModal }),
        el('button', { class: 'btn btn--primary', type: 'button', text: 'Back', onclick: stepForm }),
      ]),
    ]);
  }

  async function runGetLinks(guid, name, pgGuid) {
    if (!(await readyToSend(ctx, false))) return;
    titleEl.textContent = 'Fetching install links…';
    fill(body, [el('p', { class: 'muted', text: 'Creating the install token and fetching the download links… Please leave this window open.' })]);
    var mine = ctx; // the links belong to THIS dialog only
    mine.busy = true;
    // "Reused" unless this dialog created the workspace itself a moment ago.
    var reused = !(mine.createdGuid && mine.createdGuid === guid);
    // An existing workspace used no licence here: forget any choice made on the
    // form, so it can never be written to the ticket as if it had been spent.
    if (reused) mine.licence = null;
    function done(r) {
      mine.busy = false;
      if (ctx !== mine) return;
      stepResult(r);
    }
    window.emsisoft.getLinks({ guid: guid, pgGuid: pgGuid }).then(function (r) {
      r = r || {};
      r.name = name; r.reused = reused;
      done(r);
    }, function (e) { done({ ok: false, message: (e && e.message) || String(e), guid: guid, name: name, reused: reused }); });
  }

  window.addEventListener('DOMContentLoaded', function () {
    initSettings();
    modal = $('#emsModal'); body = $('#emsBody'); titleEl = $('#emsTitle');
    var close = $('#emsClose'); if (close) close.addEventListener('click', closeModal);
    if (modal) modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && modal && !modal.hidden) closeModal(); });
    // Tab stays inside the dialog (shared rules in ui-prompt.js; Escape is handled above).
    if (modal && window.tmModal) window.tmModal.attach(modal);
    var btn = $('#ticketDeployEms'); if (btn) btn.addEventListener('click', open);
    // A different ticket in the top bar: this dialog was for the old one, so it
    // closes (unless Emsisoft is already working; its result stays with the old ticket).
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange(function (t) {
        if (!ctx || ctx.busy || ctx.asking || !modal || modal.hidden) return;
        if (!t || !ctx.ticket || String(t.id) !== String(ctx.ticket.id)) closeModal();
      });
    }
  });
})();
