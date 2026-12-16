'use strict';

// Apple Devices (iOS/iPadOS) tab. Reads a connected device over USB via the
// main-process libimobiledevice runner and renders a technician dashboard:
// identity, battery health, storage, software and ownership/Activation-Lock.

(function () {
  const $ = (s) => document.querySelector(s);
  let els = {};
  let devices = [];
  let current = null; // last read record
  let currentUdid = ''; // the connected device (as listed by the tools) that record was read from
  // Customer the asset modal was opened for — so a ticket switch between opening
  // the dialog and clicking Create can't register the device on the wrong account.
  let modalCustomerId = null;
  let modalCustomerName = '';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function toast(msg) {
    try { if (window.activity && window.activity.toast) return window.activity.toast(msg); } catch { /* ignore */ }
    try {
      const t = document.createElement('div');
      t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
      setTimeout(() => t.remove(), 2600);
    } catch { /* ignore */ }
  }

  function setConn(state, text) {
    if (!els.dot) return;
    els.dot.className = 'idev-dot idev-dot--' + state; // off | wait | on
    els.connText.textContent = text;
  }

  function show(el, on) { if (el) el.hidden = !on; }

  async function refreshStatus() {
    if (!window.idevice) { setConn('off', 'Apple device support is unavailable in this build.'); show(els.setup, true); return; }
    const s = await window.idevice.status();
    if (!s || !s.toolsPresent) {
      setConn('off', 'Apple device tools not installed');
      els.setupMsg.textContent = (s && s.message) || '';
      show(els.setup, true);
      enableButtons(false);
      return;
    }
    show(els.setup, false);
    devices = Array.isArray(s.devices) ? s.devices : [];
    reflectDevices();
    startWatch(); // only poll for connects once we know the tools exist
  }

  let watching = false;
  function startWatch() {
    if (watching || !window.idevice || !window.idevice.onDevices) return;
    watching = true;
    window.idevice.onDevices((list) => {
      devices = Array.isArray(list) ? list : [];
      listStale = false;
      // The device this reading came from has been unplugged: drop the reading,
      // so it cannot be exported or registered against whoever is served next.
      if (current && devices.indexOf(currentUdid) < 0) clearReading();
      if (!els.setup || els.setup.hidden) reflectDevices();
    });
    // Only poll for connects while the Apple Devices tab is on screen.
    const panel = document.getElementById('panel-idevice');
    setWatch(!(panel && panel.hidden));
    if (panel && 'MutationObserver' in window) {
      const mo = new MutationObserver(() => setWatch(!panel.hidden));
      mo.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    }
    window.addEventListener('beforeunload', () => setWatch(false));
  }
  let watchOn = false;
  // The device list is not kept up to date while the tab is hidden. From the
  // moment polling resumes until the tools report what is connected now (or a
  // fresh read succeeds), the list on hand may be out of date, so nothing is
  // registered on the strength of it.
  let listStale = false;
  function setWatch(on) {
    on = !!on;
    if (on === watchOn) return;
    watchOn = on;
    if (on) listStale = true;
    try { const p = window.idevice.watch(on); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
  }

  // Forget the last reading and take it off the screen.
  function clearReading() {
    current = null;
    currentUdid = '';
    show(els.content, false);
    if (els.content) els.content.innerHTML = '';
    closeAssetModal();
    enableButtons(devices.length > 0);
  }

  function reflectDevices() {
    if (devices.length) {
      setConn('on', devices.length === 1 ? 'Device connected — ready to read' : devices.length + ' devices connected — unplug all but one to read');
      enableButtons(true);
    } else {
      setConn('wait', 'No device detected — connect, unlock and tap “Trust”');
      enableButtons(false);
    }
  }

  function enableButtons(on) {
    if (els.readBtn) els.readBtn.disabled = !on;
    // report/syncro only make sense once we have a reading
    const haveRecord = !!current;
    if (els.reportBtn) els.reportBtn.disabled = !haveRecord;
    if (els.syncroBtn) els.syncroBtn.disabled = !haveRecord;
  }

  // ---- rendering helpers ----
  function healthClass(v) { return v === 'good' ? 'ok' : v === 'fair' ? 'warn' : v === 'service' ? 'bad' : 'muted'; }
  function sevClass(s) { return s === 'critical' ? 'bad' : s === 'warning' ? 'warn' : s === 'ok' ? 'ok' : 'muted'; }

  function field(label, value, copyable) {
    if (!value) return '';
    const v = esc(value);
    return `<div class="idev-field">
      <span class="idev-field__k">${esc(label)}</span>
      <span class="idev-field__v${copyable ? ' idev-copy' : ''}"${copyable ? ' title="Copy" role="button" tabindex="0" aria-label="Copy ' + esc(label) + '" data-copy="' + v + '"' : ''}>${v}</span>
    </div>`;
  }

  function batteryCard(b, productType) {
    if (!b) return '';
    const pct = b.healthPct;
    const cls = healthClass(b.verdict);
    const bar = pct != null ? `<div class="idev-bar"><div class="idev-bar__fill idev-bar__fill--${cls}" data-fill="${Math.max(3, pct)}"></div></div>` : '';
    const rows = [];
    if (b.cycleCount != null) rows.push(field('Cycle count', String(b.cycleCount)));
    if (b.designCapacity) rows.push(field('Design capacity', b.designCapacity + ' mAh'));
    if (b.fullChargeCapacity) rows.push(field('Full-charge capacity', b.fullChargeCapacity + ' mAh'));
    if (b.currentPct != null) rows.push(field('Charge now', b.currentPct + '%' + (b.charging ? ' (charging)' : '')));
    return `<section class="idev-card">
      <h2>Battery health</h2>
      ${pct != null ? `<div class="idev-big idev-big--${cls}">${pct}<span class="idev-big__u">%</span>
        <span class="idev-verdict idev-verdict--${cls}">${esc(b.verdictLabel)}</span></div>` : '<p class="muted">Battery details were not available from this device.</p>'}
      ${bar}
      ${b.reason ? `<p class="muted">${esc(b.reason)}</p>` : ''}
      <div class="idev-fields">${rows.join('')}</div>
    </section>`;
  }

  function storageCard(s) {
    if (!s || !s.totalGB) return '';
    // A partial read (total known, free missing) would yield NaN% and fall through
    // to a reassuring green bar — show a neutral note instead of a false "healthy".
    if (s.freeGB == null || isNaN(Number(s.freeGB))) {
      return `<section class="idev-card">
        <h2>Storage</h2>
        <p class="muted">Total ${s.totalGB} GB — free space was not available from this device.</p>
      </section>`;
    }
    const freePct = Math.round((s.freeGB / s.totalGB) * 100);
    const usedPct = 100 - freePct;
    const cls = freePct <= 5 ? 'bad' : freePct <= 12 ? 'warn' : 'ok';
    return `<section class="idev-card">
      <h2>Storage</h2>
      <div class="idev-bar"><div class="idev-bar__fill idev-bar__fill--${cls}" data-fill="${Math.max(3, usedPct)}"></div></div>
      <p class="muted">${s.usedGB != null ? s.usedGB + ' GB used · ' : ''}${s.freeGB} GB free of ${s.totalGB} GB (${freePct}% free)</p>
    </section>`;
  }

  function ownershipCard(a) {
    // Never drop this card silently: Activation Lock is the highest-stakes check
    // on an Apple device, so an unread/absent result must warn, not vanish (which
    // would read as "nothing to flag" and invite a wrongful wipe/resale).
    let line, cls;
    if (a && a.findMyKnown && a.findMyEnabled) { line = 'Find My / Activation Lock is ON — cannot be wiped or resold without the owner signing out.'; cls = 'bad'; }
    else if (a && a.findMyKnown && !a.findMyEnabled) { line = 'Find My is OFF — device can be erased/resold.'; cls = 'ok'; }
    else if (a) { line = 'Could not read Find My / Activation Lock over USB — verify in Settings → [name] → Find My before wiping/reselling.'; cls = 'warn'; }
    else { line = 'Find My / Activation Lock was not read over USB — verify in Settings → [name] → Find My before wiping/reselling.'; cls = 'warn'; }
    return `<section class="idev-card">
      <h2>Ownership &amp; Activation Lock</h2>
      <p class="idev-flag idev-flag--${cls}">${esc(line)}</p>
      ${a ? field('Activation state', a.activationState) : ''}
    </section>`;
  }

  function findingsCard(an) {
    if (!an || !an.findings || !an.findings.length) return '';
    const items = an.findings.map((f) => `<li class="idev-finding idev-finding--${sevClass(f.severity)}">
      <div class="idev-finding__h"><span class="idev-finding__sev">${esc(f.severity)}</span><strong>${esc(f.title)}</strong></div>
      <p>${esc(f.summary)}</p>
      ${f.recommendation ? `<p class="muted">→ ${esc(f.recommendation)}</p>` : ''}
    </li>`).join('');
    return `<section class="idev-card">
      <h2>Findings <span class="muted">(health score ${an.score}/100)</span></h2>
      <ul class="idev-findings">${items}</ul>
    </section>`;
  }

  function render(rec, an) {
    const r = rec;
    const identity = [
      field('Name', r.name),
      field('Model', r.model),
      field('Model number', r.modelNumber),
      field('Serial', r.serial, true),
      field('IMEI', r.imei, true),
      field('IMEI 2', r.imei2, true),
      field('MEID', r.meid, true),
      field('UDID', r.udid, true),
      field('Phone number', r.phoneNumber, true),
      field('ICCID', r.iccid, true),
      field('Wi-Fi MAC', r.wifiMac, true),
      field('Bluetooth MAC', r.bluetoothMac, true),
      field('Region', r.regionInfo),
      r.ageEstimate ? field('Approx. made', r.ageEstimate.year + (r.ageEstimate.confidence ? ' (approx)' : '')) : '',
    ].join('');
    const software = [
      field('iOS / iPadOS', r.iosVersion),
      field('Build', r.buildVersion),
      field('Device class', r.deviceClass),
      field('Product type', r.productType),
    ].join('');

    els.content.innerHTML = `
      <div class="idev-hero">
        <div class="idev-hero__title"><span class="idev-hero__ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg></span><div>
          <h2>${esc(r.model || 'Apple device')}</h2>
          <p class="muted">${esc(r.name || '')}${r.iosVersion ? ' · iOS ' + esc(r.iosVersion) : ''}</p>
        </div></div>
      </div>
      <div class="idev-grid">
        ${batteryCard(r.battery, r.productType)}
        ${storageCard(r.storage)}
        ${ownershipCard(r.activation)}
        <section class="idev-card">
          <h2>Identity</h2>
          <div class="idev-fields">${identity}</div>
        </section>
        <section class="idev-card">
          <h2>Software</h2>
          <div class="idev-fields">${software}</div>
        </section>
        ${findingsCard(an)}
      </div>`;
    show(els.content, true);

    // Set bar widths via CSSOM (the strict style-src CSP blocks inline style
    // attributes parsed from innerHTML, so a template "style=width:X%" never
    // applied — the bars rendered empty). Setting .style via script is allowed.
    els.content.querySelectorAll('.idev-bar__fill[data-fill]').forEach((f) => {
      f.style.width = f.getAttribute('data-fill') + '%';
    });

    // click-to-copy (also keyboard-activatable: Enter / Space)
    els.content.querySelectorAll('.idev-copy').forEach((el) => {
      const copy = () => {
        const v = el.getAttribute('data-copy') || el.textContent;
        window.tmCopy(v).then((ok) => { if (ok) toast('Copied'); });
      };
      el.addEventListener('click', copy);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); copy(); }
      });
    });
  }

  async function readDevice() {
    if (!window.idevice || !devices.length) return;
    // A new read always starts from nothing: if this one fails, the previous
    // device's record must not stay behind (hidden) for Export or Register.
    clearReading();
    show(els.error, false); show(els.busy, false);
    if (devices.length > 1) {
      els.errDetail.textContent = 'More than one Apple device is connected. Unplug the others, then press Read device.';
      show(els.error, true);
      return;
    }
    show(els.busy, true);
    const udid = devices[0];
    try {
      const res = await window.idevice.read(udid);
      show(els.busy, false);
      if (!res || !res.ok) {
        els.errDetail.textContent = (res && (res.reason || res.error)) || 'Unknown error.';
        show(els.error, true);
        return;
      }
      // Unplugged while it was being read: do not keep a record for a device that has gone.
      if (devices.indexOf(udid) < 0) {
        els.errDetail.textContent = 'The device was unplugged while it was being read. Plug it back in, then press Read device.';
        show(els.error, true);
        return;
      }
      current = res.record;
      currentUdid = udid;
      listStale = false; // main has just checked that this device is connected
      render(res.record, res.analysis);
      enableButtons(true);
    } catch (err) {
      show(els.busy, false);
      els.errDetail.textContent = (err && err.message) || String(err);
      show(els.error, true);
    }
  }

  function buildReportText(r) {
    const L = [];
    L.push('APPLE DEVICE REPORT — ' + new Date().toLocaleString('en-GB'));
    L.push('='.repeat(48));
    L.push('Model:            ' + (r.model || ''));
    L.push('Name:             ' + (r.name || ''));
    L.push('Serial:           ' + (r.serial || ''));
    L.push('IMEI:             ' + (r.imei || ''));
    if (r.imei2) L.push('IMEI 2:           ' + r.imei2);
    L.push('UDID:             ' + (r.udid || ''));
    L.push('iOS:              ' + (r.iosVersion || '') + (r.buildVersion ? ' (' + r.buildVersion + ')' : ''));
    if (r.battery && r.battery.healthPct != null) {
      L.push('Battery health:   ' + r.battery.healthPct + '% (' + r.battery.verdictLabel + ')'
        + (r.battery.cycleCount != null ? ', ' + r.battery.cycleCount + ' cycles' : ''));
    }
    if (r.storage && r.storage.totalGB) L.push('Storage:          ' + r.storage.freeGB + ' GB free of ' + r.storage.totalGB + ' GB');
    // Always report Activation Lock — "unknown" when it couldn't be read — so the
    // report never silently omits the device's most important ownership check.
    const al = r.activation && r.activation.findMyKnown ? (r.activation.findMyEnabled ? 'ON' : 'OFF') : 'unknown (verify manually)';
    L.push('Activation Lock:  ' + al);
    return L.join('\n');
  }

  function exportReport() {
    if (!current) return;
    window.tmCopy(buildReportText(current)).then((ok) => toast(ok ? 'Report copied to clipboard' : 'Could not copy report'));
  }

  // ---- Save this device to Syncro: find it, then update it or create it, and link it to the ticket ----
  // Mirrors the PC flow in inform.js; the state part of the dialog is asset-save-ui.js.
  let assetCtl = null;
  let assetOpening = false;
  let modalTicketId = null;

  async function openAssetModal() {
    if (!current) { toast('Read a device first.'); return; }
    const tk = window.activeTicket && window.activeTicket.get();
    if (!tk || !tk.customerId || !tk.id) {
      toast('Load a ticket in the top bar first (so we know the customer).');
      const input = document.getElementById('ticketInput'); if (input) input.focus();
      return;
    }
    if (!window.syncro || !window.syncro.saveAsset || !assetCtl) { toast('Update the app to save devices to Syncro.'); return; }
    if (assetOpening) return;
    assetOpening = true;
    els.assetCreate.disabled = true;
    try {
      let types = null;
      try {
        const res = await window.syncro.assetTypes();
        if (res && res.ok && Array.isArray(res.types)) {
          if (!res.types.length) { toast('No asset types in Syncro yet. Create one under Admin, then Asset Types, then try again.'); return; }
          types = res.types;
        }
      } catch { types = null; }
      // The device may have been unplugged (and its reading dropped) while the list loaded.
      if (!current) { toast('That device is no longer connected. Reconnect the device and read it again.'); return; }
      const now = window.activeTicket && window.activeTicket.get();
      if (!now || String(now.id) !== String(tk.id)) { toast('The ticket in the top bar changed. Try again.'); return; }
      assetCtl.setTypes(types); // no list: the technician types the asset type's name
      els.assetName.value = (current.model || current.name || 'Apple device').trim();
      modalCustomerId = tk.customerId;
      modalCustomerName = tk.customerName;
      modalTicketId = tk.id;
      // Name the device as well as the customer, so it is plain what is being saved to whom.
      els.assetTarget.textContent = 'Customer: ' + tk.customerName + ' — '
        + (current.name || current.model || 'Apple device') + (current.serial ? ', serial ' + current.serial : '');
      els.assetModal.hidden = false;
      assetCtl.open(tk, current.serial);
    } catch (err) {
      toast('Asset error: ' + ((err && err.message) || err));
    } finally {
      assetOpening = false;
      els.assetCreate.disabled = false;
    }
  }

  function closeAssetModal() {
    if (assetCtl) assetCtl.close();
    if (els.assetModal) els.assetModal.hidden = true;
  }

  function assetTicketSame(tk) {
    return !!tk && !!tk.customerId && !!els.assetModal && !els.assetModal.hidden &&
      String(tk.customerId) === String(modalCustomerId) && String(tk.id) === String(modalTicketId);
  }

  // One save at a time: a double click or a held Enter starts one save, not several.
  let assetBusy = false;
  async function doCreateAsset() {
    if (!assetCtl || assetBusy) return;
    assetBusy = true;
    try { await saveAssetNow(); } finally { assetBusy = false; }
  }

  async function saveAssetNow() {
    const tk = window.activeTicket && window.activeTicket.get();
    if (!tk || !tk.customerId) { toast('No customer. Set a ticket first.'); return; }
    if (!assetTicketSame(tk)) {
      toast('Ticket changed to ' + (tk.customerName || 'another customer') + '. Open “Register in Syncro” again to confirm the customer.');
      closeAssetModal();
      return;
    }
    if (!current) { toast('Read a device first.'); return; }
    if (listStale) { toast('Still checking which device is connected. Try again in a moment.'); return; }
    if (devices.indexOf(currentUdid) < 0) {
      toast('That device is no longer connected. Reconnect the device and read it again.');
      clearReading();
      return;
    }
    const plan = assetCtl.plan();
    if (!plan) return;
    const type = plan.update ? {} : assetCtl.typeChoice();
    if (!type) { assetCtl.showError('Choose or type an asset type, then try again.'); assetCtl.focusType(); return; }
    // This opening of the dialog: a result that comes back after it was closed is not written into it.
    const my = assetCtl.session();
    const stale = () => assetCtl.session() !== my;
    const r = current;
    const name = (els.assetName.value || '').trim() || (r.model || 'Apple device');
    const bat = r.battery || {};
    const batStr = bat.healthPct != null
      ? bat.healthPct + '% (' + (bat.verdictLabel || '') + ')' + (bat.cycleCount != null ? ', ' + bat.cycleCount + ' cycles' : '')
      : undefined;
    const storage = r.storage && r.storage.totalGB ? (r.storage.freeGB + ' GB free of ' + r.storage.totalGB + ' GB') : undefined;
    const activation = r.activation && r.activation.findMyKnown
      ? (r.activation.findMyEnabled ? 'ON' : 'OFF')
      : 'unknown (verify manually)';
    // Keys best-effort match an Apple asset type's custom fields; Syncro drops unmatched keys.
    // Data minimisation: only what identifies the device for repair work is sent.
    // The phone number, SIM number (ICCID), UDID, MEID and Wi-Fi MAC stay on
    // screen for the technician and are not copied into the customer's record.
    const properties = {
      Serial: r.serial,
      'Serial Number': r.serial,
      IMEI: r.imei,
      'IMEI 2': r.imei2,
      Model: r.model,
      'Model Number': r.modelNumber,
      'iOS Version': r.iosVersion ? r.iosVersion + (r.buildVersion ? ' (' + r.buildVersion + ')' : '') : undefined,
      'Battery Health': batStr,
      Storage: storage,
      'Activation Lock': activation,
      Region: r.regionInfo,
    };
    Object.keys(properties).forEach((k) => (properties[k] == null || properties[k] === '') && delete properties[k]);

    if (window.tmTicketGuard && !(await window.tmTicketGuard.confirm('Save this device to Syncro'))) return;
    // The question may have taken a while: check the ticket and the device again.
    if (stale() || !assetTicketSame(window.activeTicket && window.activeTicket.get()) || current !== r) {
      toast('The ticket or the device changed. Nothing was saved. Open “Register in Syncro” again.');
      closeAssetModal();
      return;
    }
    const managedQ = { title: 'Your Syncro agent looks after this device', message: 'This asset is kept up to date by an agent in Syncro. Updating it here replaces the name, serial number and the details this app sends. Update it anyway?', okLabel: 'Update it', cancelLabel: 'Leave it' };
    let confirmedManaged = false;
    if (plan.managed) {
      confirmedManaged = await window.tmConfirm(managedQ);
      if (stale()) return;
      if (!confirmedManaged) { assetCtl.showError('Nothing was saved.'); return; }
      if (!assetTicketSame(window.activeTicket && window.activeTicket.get())) { toast('The ticket changed. Nothing was saved.'); closeAssetModal(); return; }
    }
    assetCtl.saving(true);
    const say = (m, k) => { if (!window.tmAssetSave.quiet()) toast(m, k); };
    // A save that finished after the dialog was closed: say what happened, for the ticket it was made for.
    const lateResult = (res) => {
      if (res && res.ok) say(window.tmAssetSave.resultText(res.data, tk));
      else say('Saving to Syncro' + (tk.number != null && tk.number !== '' ? ' for ticket #' + tk.number : '') + ' did not work. ' + ((res && (res.error || res.message)) || ''));
    };
    try {
      // expectCustomerId is only a check: main still takes the customer from the ticket in Syncro,
      // and refuses if it is not the customer this dialog named.
      const payload = Object.assign({ ticketId: tk.id, expectCustomerId: tk.customerId, assetId: plan.assetId, name, serial: r.serial, properties, checkedOther: plan.checkedOther, createUnchecked: plan.createUnchecked, confirmedManaged, kind: 'device' }, type);
      let res = await window.syncro.saveAsset(payload);
      if (stale()) { lateResult(res); return; }
      if (res && !res.ok && res.managed && !confirmedManaged) {
        assetCtl.saving(false);
        const go = await window.tmConfirm(managedQ);
        if (stale()) return;
        if (!go || !assetTicketSame(window.activeTicket && window.activeTicket.get())) { assetCtl.showError('Nothing was saved.'); return; }
        assetCtl.saving(true);
        res = await window.syncro.saveAsset(Object.assign({}, payload, { confirmedManaged: true }));
        if (stale()) { lateResult(res); return; }
      }
      if (res && res.ok) {
        say(assetCtl.showResult(res.data));
      } else {
        const why = (res && (res.error || res.message)) || 'Could not save to Syncro. Try again.';
        assetCtl.saving(false);
        assetCtl.showError(why);
        say(why);
      }
    } catch (err) {
      if (!stale()) {
        assetCtl.saving(false);
        assetCtl.showError('Something went wrong in the app. Try again.');
      }
      say('Asset error: ' + ((err && err.message) || err));
    }
  }

  async function installTools() {
    if (!window.idevice || !window.idevice.install) return;
    if (els.installMsg) { els.installMsg.hidden = false; els.installMsg.textContent = 'Installing…'; }
    try {
      const r = await window.idevice.install();
      if (!r || r.canceled) { if (els.installMsg) els.installMsg.hidden = true; return; }
      if (r.ok) {
        if (els.installMsg) {
          els.installMsg.textContent = 'Installed ' + r.installed + ' files' + (r.file ? ' from ' + r.file : '') + '. Apple device support is now active.'
            + (r.sha256 ? ' SHA-256 of the zip: ' + r.sha256 + ' (compare it with the one published for the download).' : '');
        }
        toast('Apple device support installed');
        refreshStatus();
      } else {
        const miss = r.missing && r.missing.length ? ' Missing: ' + r.missing.join(', ') + '.' : '';
        if (els.installMsg) els.installMsg.textContent = (r.reason || 'That archive did not contain the required tools.') + miss;
      }
    } catch (err) {
      if (els.installMsg) els.installMsg.textContent = (err && err.message) || 'Install failed.';
    }
  }

  function init() {
    els = {
      dot: $('#idevConnDot'), connText: $('#idevConnText'),
      setup: $('#idevSetup'), setupMsg: $('#idevSetupMsg'),
      busy: $('#idevBusy'), error: $('#idevError'), errDetail: $('#idevErrorDetail'),
      content: $('#idevContent'),
      readBtn: $('#idevReadBtn'), reportBtn: $('#idevReportBtn'), syncroBtn: $('#idevSyncroBtn'),
      installBtn: $('#idevInstallBtn'), openDirBtn: $('#idevOpenDirBtn'), installMsg: $('#idevInstallMsg'),
      downloadBtn: $('#idevDownloadBtn'),
      assetModal: $('#idevAssetModal'), assetType: $('#idevAssetType'), assetName: $('#idevAssetName'),
      assetTarget: $('#idevAssetTarget'), assetCreate: $('#idevAssetCreate'), assetCancel: $('#idevAssetCancel'),
    };
    if (!els.readBtn) return; // panel not present

    if (els.installBtn) els.installBtn.addEventListener('click', installTools);
    if (els.downloadBtn) els.downloadBtn.addEventListener('click', () => {
      // Opens the vetted libimobiledevice Windows releases page in the system browser.
      try { if (window.sys && window.sys.openUrl) window.sys.openUrl('https://github.com/libimobiledevice-win32/imobiledevice-net/releases'); } catch { /* ignore */ }
    });
    if (els.openDirBtn) els.openDirBtn.addEventListener('click', () => { try { window.idevice.openToolsDir(); } catch { /* ignore */ } });

    els.readBtn.addEventListener('click', readDevice);
    els.reportBtn.addEventListener('click', exportReport);
    if (els.syncroBtn) {
      els.syncroBtn.title = 'Save this device to Syncro for the current ticket’s customer and link it to the ticket';
      els.syncroBtn.addEventListener('click', openAssetModal);
    }
    if (els.assetCreate) els.assetCreate.addEventListener('click', doCreateAsset);
    if (els.assetCancel) els.assetCancel.addEventListener('click', closeAssetModal);
    if (els.assetModal) els.assetModal.addEventListener('click', (e) => { if (e.target === els.assetModal) closeAssetModal(); });
    // A different ticket means a different customer: close the dialog so the
    // technician has to reopen it and see who the device will be registered to.
    if (window.activeTicket && window.activeTicket.onChange) {
      window.activeTicket.onChange(() => { if (els.assetModal && !els.assetModal.hidden) closeAssetModal(); });
    }
    // Escape closes it and Tab stays inside it (shared rules in ui-prompt.js).
    if (els.assetModal && window.tmModal) window.tmModal.attach(els.assetModal, closeAssetModal);
    if (els.assetModal && window.tmAssetSave) {
      assetCtl = window.tmAssetSave.attach({ overlay: els.assetModal, primary: els.assetCreate, cancel: els.assetCancel, typeSelect: els.assetType, nameInput: els.assetName, kind: 'device' });
    }

    // Defer the device-status check and USB connect-watcher until the Apple
    // Devices tab is first opened. The panel is hidden at boot, so probing for
    // tools and starting a watcher on startup is wasted work.
    const idTab = document.querySelector('.tab[data-tab="idevice"]');
    if (idTab) {
      let started = false;
      idTab.addEventListener('click', () => {
        if (!started) {
          started = true;
          refreshStatus(); // starts the connect-watcher itself once tools are confirmed
        }
      });
    } else {
      refreshStatus(); // starts the connect-watcher itself once tools are confirmed
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
