'use strict';

// Drivers tab: scan this PC, match against the offline library, fix in one
// click; manage the library (harvest / import / list / remove); and fetch
// drivers from Windows Update and the Microsoft Update Catalog.
(function () {
  const els = {};
  let loadedOnce = false;
  let busy = false;
  let activeLog = null;
  let activeState = null;
  let lastDevices = null;   // devices from the last successful scan of this PC

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function fmtBytes(b) {
    b = Number(b) || 0;
    if (b <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
  }
  function toast(msg) {
    const t = $('#toast'); if (!t) return;
    t.textContent = msg; t.classList.add('toast--show');
    setTimeout(() => t.classList.remove('toast--show'), 3200);
  }

  const CLASS_LABEL = {
    DISPLAY: 'Display / GPU', NET: 'Network (Ethernet / Wi-Fi)', MEDIA: 'Audio', HDC: 'Storage controllers',
    SCSIADAPTER: 'Storage controllers', USB: 'USB controllers', BLUETOOTH: 'Bluetooth', NETWORK: 'Network',
    SYSTEM: 'System / chipset', MONITOR: 'Monitors', KEYBOARD: 'Keyboards', MOUSE: 'Mice & pointing',
    HIDCLASS: 'Input (HID)', HID: 'Input (HID)', IMAGE: 'Cameras & scanners', PRINTER: 'Printers',
    PRINTQUEUE: 'Printers', FIRMWARE: 'Firmware', BIOMETRIC: 'Biometric', SMARTCARDREADER: 'Smart-card readers',
    PROCESSOR: 'Processor', COMPUTER: 'System', DISKDRIVE: 'Disk drives', CDROM: 'Optical drives',
    USBDEVICE: 'USB devices', CAMERA: 'Cameras', SOFTWARECOMPONENT: 'Software components',
    EXTENSION: 'Driver extensions', UNKNOWN: 'Unknown / no driver', OTHER: 'Other',
  };
  function classLabel(c) {
    c = ('' + c).toUpperCase();
    return CLASS_LABEL[c] || (c ? c.charAt(0) + c.slice(1).toLowerCase() : 'Other');
  }

  // ---------- shared live-log runner ----------
  function startRun(logEl, stateEl, title, titleEl) {
    busy = true;
    activeLog = logEl; activeState = stateEl;
    if (titleEl) titleEl.textContent = title;
    logEl.parentElement.hidden = false;
    logEl.textContent = '';
    const oldBar = logEl.parentElement.querySelector('.run-bar'); if (oldBar) oldBar.remove();
    stateEl.textContent = 'Running…';
    stateEl.className = 'repairs-state repairs-state--run';
    appendLog('Starting…');
    logEl.parentElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  // Render/update a progress bar inside the active runner from PROGRESS lines.
  function setProgress(done, total, pct) {
    if (!activeLog) return;
    const container = activeLog.parentElement;
    let bar = container.querySelector('.run-bar');
    if (!bar) {
      bar = document.createElement('div'); bar.className = 'run-bar';
      const f = document.createElement('div'); f.className = 'run-bar__fill'; bar.appendChild(f);
      container.insertBefore(bar, activeLog);
    }
    const fill = bar.querySelector('.run-bar__fill');
    const p = Math.max(0, Math.min(100, pct));
    fill.style.width = p + '%';
    if (activeState) { activeState.textContent = p + '%  ·  ' + done + ' / ' + total; activeState.className = 'repairs-state repairs-state--run'; }
  }
  function appendLog(line) {
    if (!activeLog || line == null) return;
    activeLog.textContent += String(line).replace(/\s+$/, '') + '\n';
    activeLog.scrollTop = activeLog.scrollHeight;
    window.TMActivity && window.TMActivity.update('drivers:pack', String(line).replace(/\s+$/, ''));
  }
  function endRun(ok, msg) {
    appendLog('\n' + msg);
    if (activeState) {
      activeState.textContent = ok ? 'Completed' : 'Failed';
      activeState.className = 'repairs-state ' + (ok ? 'repairs-state--good' : 'repairs-state--bad');
    }
    busy = false; activeLog = null; activeState = null;
  }
  function explain(code) {
    const m = {
      admin: 'needs administrator rights — use the “Run as administrator” banner, then retry',
      'no-lib': 'no library location set', 'no-source': 'that folder was not found',
      'inf-missing': 'the driver file was gone', 'image-missing': 'that image folder was not found',
      'bad-target': 'that package is not inside the library', 'unknown-action': 'internal error',
    };
    return m[code] || (code || 'unknown error');
  }

  // ================= THIS PC =================
  function loadScan() {
    els.scanStatus.hidden = false;
    els.scanError.hidden = true;
    els.classes.hidden = true;
    els.summary.hidden = true;
    els.scanActions.hidden = true;
    lastDevices = null;
    return window.drivers.scan().then((res) => {
      els.scanStatus.hidden = true;
      if (!res || !res.ok) { els.scanError.hidden = false; els.scanErrorDetail.textContent = (res && res.error) || 'Unknown error.'; return; }
      renderScan(res.data || {});
    }).catch((e) => { els.scanStatus.hidden = true; els.scanError.hidden = false; els.scanErrorDetail.textContent = (e && e.message) || String(e); });
  }

  // ---- Device Manager error-code decoder (mirrors devices-ui.js CODES; kept
  //      local so the two panels stay independent of script load order) ----
  const CODES = {
    1: ['Not configured correctly — no working driver', 'Install the correct driver for this device.'],
    3: ['Driver may be corrupted, or the system is low on memory', 'Reinstall the driver; check RAM if it persists.'],
    9: ['Windows can’t identify this device', 'Uninstall it and scan for hardware changes; then install the driver.'],
    10: ['Cannot start', 'Update or reinstall the driver; the device may be faulty.'],
    12: ['Not enough free resources', 'Free up IRQ/memory in BIOS, or disable another device.'],
    14: ['Needs a restart to work', 'Restart the PC.'],
    18: ['Drivers need reinstalling', 'Reinstall the driver.'],
    19: ['Registry entry is corrupted', 'Uninstall the device and reinstall the driver.'],
    21: ['Windows is removing it', 'Restart the PC.'],
    22: ['Disabled', 'Enable the device in Device Manager.'],
    24: ['Not present, not working, or missing a driver', 'Reconnect the device and install its driver.'],
    28: ['Driver is NOT installed', 'Install the correct driver for this device.'],
    29: ['Disabled by firmware', 'Enable the device in BIOS/UEFI.'],
    31: ['Not working — the driver may be failing', 'Update or reinstall the driver.'],
    32: ['Its start-up service is disabled', 'Set the device’s driver service back to a normal start type.'],
    33: ['Windows can’t determine which resources it needs', 'Likely a hardware fault — check the device.'],
    37: ['Driver failed to initialise', 'Reinstall the driver.'],
    39: ['Driver is corrupted or missing', 'Reinstall the driver.'],
    40: ['Service key in the registry is invalid', 'Reinstall the driver.'],
    42: ['Duplicate device detected', 'Restart the PC; if it persists, update the chipset/bus driver and firmware.'],
    43: ['Windows stopped it because it reported a problem', 'Update the driver; often a hardware fault (common for failing USB/GPU).'],
    44: ['Stopped by an application or service', 'Restart the PC.'],
    45: ['Not currently connected', 'Reconnect it if it should be present — otherwise it’s a leftover entry.'],
    48: ['Blocked because it’s known to be incompatible', 'Get an updated, compatible driver from the maker.'],
    52: ['Driver can’t be verified (signature)', 'Install a properly signed driver from the maker.'],
  };
  function decodeCode(code) {
    return CODES[code] || ['Problem code ' + code, 'Update or reinstall the driver; check the maker’s support site.'];
  }

  const NEED_DRIVER = new Set([1, 24, 28, 37, 39]);
  const FAULTING = new Set([3, 10, 12, 31, 40, 43, 48, 52]);
  const DISABLED = new Set([22, 29, 32]);
  const PENDING = new Set([14, 21]);

  // Reduce a hardware ID to its vendor&device core (fallback grouping key when
  // the collector gives no containerId).
  function coreKeyJs(hw) {
    const h = ('' + (hw || '')).toUpperCase();
    let m = h.match(/VEN_[0-9A-F]+&DEV_[0-9A-F]+/); if (m) return m[0];
    m = h.match(/VID_[0-9A-F]+&PID_[0-9A-F]+/); if (m) return m[0];
    return h;
  }
  function hasCode(d) { return typeof d.errorCode === 'number' && d.errorCode > 0; }
  function isGhost(d) { return d.present === false || d.errorCode === 45; }
  // Per Windows entry → {rank, kind}: 3 red (act now), 2 amber (attention), 1 grey (ghost), 0 healthy.
  function devSeverity(d) {
    if (isGhost(d)) return { rank: 1, kind: 'ghost' };
    if (hasCode(d)) {
      const c = d.errorCode;
      if (NEED_DRIVER.has(c)) return { rank: 3, kind: 'needDriver' };
      if (FAULTING.has(c)) return { rank: 3, kind: 'faulting' };
      if (DISABLED.has(c)) return { rank: 2, kind: 'disabled' };
      if (PENDING.has(c)) return { rank: 2, kind: 'pending' };
      return { rank: 3, kind: 'faulting' };
    }
    if (d.hasProblem) return { rank: 3, kind: (d.inf ? 'faulting' : 'needDriver') };
    return { rank: 0, kind: 'ok' };
  }

  function groupKey(d) {
    const cid = ('' + (d.containerId || '')).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (cid && !/^0+$/.test(cid)) return 'C:' + cid;
    const ck = coreKeyJs(d.hwid);
    if (ck) return 'K:' + ck;
    return 'N:' + ('' + (d.name || '')).toUpperCase();
  }
  function bestName(members) {
    const names = members.map((m) => m.name).filter(Boolean);
    if (!names.length) return '(unnamed device)';
    const good = names.filter((n) => !/^(HID-compliant|USB (Composite|Input)|Generic |Microsoft )/i.test(n));
    const pool = good.length ? good : names;
    return pool.slice().sort((a, b) => b.length - a.length)[0];
  }
  function flattenDevices(d) {
    const out = [];
    for (const c of (d.classes || [])) for (const dev of (c.devices || [])) out.push(dev);
    return out;
  }
  // Fold every Windows entry of one physical device into a single group.
  function buildGroups(devices) {
    const map = new Map();
    for (const dev of devices) {
      const k = groupKey(dev);
      let g = map.get(k);
      if (!g) { g = { key: k, members: [] }; map.set(k, g); }
      g.members.push(dev);
    }
    const groups = [];
    for (const g of map.values()) {
      g.count = g.members.length;
      g.notPresent = g.members.filter(isGhost);
      g.present = g.members.filter((m) => !isGhost(m));
      g.updMember = g.members.find((m) => m.libNewer && m.libInf) || null;
      g.updatable = !!g.updMember;
      let worst = { rank: -1, kind: 'ok' }, worstDev = null;
      for (const m of (g.present.length ? g.present : g.members)) {
        const s = devSeverity(m);
        if (s.rank > worst.rank) { worst = s; worstDev = m; }
      }
      g.sev = worst.rank < 0 ? { rank: 0, kind: 'ok' } : worst;
      g.worstDev = worstDev || g.members[0];
      g.name = bestName(g.members);
      g.cls = (g.members.find((m) => m.class) || {}).class || 'OTHER';
      g.hwid = (g.members.find((m) => m.hwid) || {}).hwid || '';
      groups.push(g);
    }
    return groups;
  }

  function renderScan(d) {
    const devices = flattenDevices(d);
    lastDevices = devices;
    const groups = buildGroups(devices);

    // Classify physical devices into actionable buckets.
    let needDriver = 0, faulting = 0, updates = 0, healthy = 0;
    const attention = [], leftovers = [], healthyGroups = [];
    for (const g of groups) {
      if (g.present.length === 0 && g.notPresent.length > 0) { leftovers.push(g); continue; }
      const rank = g.sev.rank, kind = g.sev.kind;
      if (rank === 3) {
        if (kind === 'needDriver') needDriver++; else faulting++;
        if (g.updatable) updates++;
        attention.push(g);
      } else if (rank === 2) {
        if (g.updatable) updates++;
        attention.push(g);
      } else {
        healthy++;
        if (g.updatable) { updates++; attention.push(g); }
        else if (g.count > 1 || g.notPresent.length) leftovers.push(g);
        else healthyGroups.push(g);
      }
    }
    const kindRank = { needDriver: 0, faulting: 1, disabled: 2, pending: 3, ok: 4, ghost: 5 };
    attention.sort((a, b) => (b.sev.rank - a.sev.rank)
      || ((kindRank[a.sev.kind] == null ? 9 : kindRank[a.sev.kind]) - (kindRank[b.sev.kind] == null ? 9 : kindRank[b.sev.kind]))
      || ((b.updatable ? 1 : 0) - (a.updatable ? 1 : 0)));

    const entryCount = devices.length;
    const physCount = groups.length;
    const notPresentCount = groups.reduce((n, g) => n + g.notPresent.length, 0);

    // ---------- summary: scope banner + tiles + raw sub-line ----------
    els.summary.hidden = false;
    els.summary.innerHTML = '';
    const banner = el('div', 'drv-scope');
    banner.appendChild(el('p', 'drv-scope__lead', 'Scanning every device on this PC — connected and previously-connected — and checking each against your offline library. Use “Check Windows Update” for online driver updates. The counts below are physical devices, not Windows entries.'));
    const machine = [d.make, d.model].filter(Boolean).join(' ');
    if (machine) banner.appendChild(el('p', 'muted drv-scope__mc', 'This PC: ' + machine));
    if (d.isAdmin === false) banner.appendChild(el('p', 'drv-scope__admin', '⚠ Not running as administrator — installs and fixes will be blocked. Relaunch with “Run as administrator”.'));
    els.summary.appendChild(banner);

    const tiles = el('div', 'drv-tiles');
    const bits = [
      ['Need a driver', needDriver, needDriver ? 'bad' : 'good'],
      ['Faulting', faulting, faulting ? 'bad' : 'good'],
      ['Updates available', updates, updates ? 'warn' : 'good'],
      ['Healthy', healthy, 'good'],
    ];
    for (const [lbl, val, cls] of bits) {
      const b = el('div', 'drv-stat' + (cls ? ' drv-stat--' + cls : ''));
      b.appendChild(el('div', 'drv-stat__val', String(val)));
      b.appendChild(el('div', 'drv-stat__lbl', lbl));
      tiles.appendChild(b);
    }
    els.summary.appendChild(tiles);

    els.summary.appendChild(el('p', 'muted drv-subline',
      entryCount + ' Windows entries · ' + physCount + ' physical devices'
      + (notPresentCount ? ' · ' + notPresentCount + ' not connected (leftovers)' : '')
      + ' · ' + (d.libIndexed || 0) + ' library packages'));
    if (d.libIndexed === 0) {
      els.summary.appendChild(el('p', 'muted drv-subline', 'Your offline library is empty or not indexed yet — go to Offline Library to harvest or import drivers, then rescan.'));
    }

    els.scanActions.hidden = false;
    // Count what "Fix all" will really install (one driver per connected device), not every Windows entry.
    const fixable = fixAllTargets().length;
    els.fixAll.disabled = !(fixable > 0);
    els.fixAll.textContent = fixable > 0 ? ('Fix all from library (' + fixable + ')') : 'Nothing to fix from library';

    // ---------- lists ----------
    els.classes.hidden = false;
    els.classes.innerHTML = '';

    if (!devices.length) { els.classes.appendChild(el('p', 'muted', 'No devices found.')); return; }

    if (attention.length) {
      els.classes.appendChild(sectionHead('Needs attention', attention.length));
      for (const g of attention) els.classes.appendChild(attentionRow(g));
    } else {
      const ok = el('section', 'crash-summary crash-summary--good');
      ok.appendChild(el('h2', null, 'No driver problems'));
      ok.appendChild(el('p', 'muted', 'All ' + physCount + ' physical devices are working — nothing needs a driver or is faulting.'));
      els.classes.appendChild(ok);
    }

    if (leftovers.length) {
      const det = el('details', 'drv-fold');
      const sm = el('summary', 'drv-fold__sum');
      sm.appendChild(el('span', 'drv-fold__t', 'Leftovers & duplicates'));
      sm.appendChild(el('span', 'drv-tag drv-tag--ghost', leftovers.length + ' item' + (leftovers.length === 1 ? '' : 's')));
      det.appendChild(sm);
      det.appendChild(el('p', 'muted drv-fold__note', 'Safe to ignore. These are devices no longer connected (leftover entries), or one physical device showing several interfaces — not faults.'));
      for (const g of leftovers) det.appendChild(leftoverRow(g));
      els.classes.appendChild(det);
    }

    // Healthy devices, grouped by class, collapsed.
    const healthyByClass = {};
    for (const g of healthyGroups) { (healthyByClass[g.cls] = healthyByClass[g.cls] || []).push(g); }
    const classKeys = Object.keys(healthyByClass).sort();
    if (classKeys.length) {
      const det = el('details', 'drv-fold');
      const sm = el('summary', 'drv-fold__sum');
      sm.appendChild(el('span', 'drv-fold__t', 'Healthy devices'));
      sm.appendChild(el('span', 'drv-tag drv-tag--ok', String(healthyGroups.length)));
      det.appendChild(sm);
      for (const c of classKeys) {
        const card = el('section', 'drv-class');
        const head = el('div', 'drv-class__head');
        head.appendChild(el('span', 'drv-class__name', classLabel(c)));
        const tags = el('span', 'drv-class__tags');
        tags.appendChild(el('span', 'drv-tag', healthyByClass[c].length + ' device' + (healthyByClass[c].length === 1 ? '' : 's')));
        head.appendChild(tags);
        card.appendChild(head);
        for (const g of healthyByClass[c]) {
          const row = el('div', 'drv-dev');
          const info = el('div', 'drv-dev__info');
          info.appendChild(el('div', 'drv-dev__name', g.name));
          const dev0 = g.worstDev || g.members[0];
          const meta = [];
          if (dev0.provider) meta.push(dev0.provider);
          if (dev0.version) meta.push('v' + dev0.version);
          if (dev0.date) meta.push(dev0.date);
          if (g.count > 1) meta.push(g.count + ' interfaces');
          info.appendChild(el('div', 'drv-dev__meta muted', meta.join('  ·  ')));
          row.appendChild(info);
          card.appendChild(row);
        }
        det.appendChild(card);
      }
      els.classes.appendChild(det);
    }
  }

  function sectionHead(title, n) {
    const h = el('div', 'drv-sechead');
    h.appendChild(el('span', 'drv-sechead__t', title));
    if (n != null) h.appendChild(el('span', 'drv-tag drv-tag--bad', String(n)));
    return h;
  }

  function sevClass(g) {
    if (g.sev.rank === 3) return 'drv-item--red';
    if (g.sev.rank === 2 || g.updatable) return 'drv-item--amber';
    return 'drv-item--grey';
  }

  function attentionRow(g) {
    const dev = g.worstDev || g.members[0];
    const row = el('section', 'drv-item ' + sevClass(g));
    const head = el('div', 'drv-item__head');
    const left = el('div', 'drv-item__titlewrap');
    left.appendChild(el('span', 'drv-item__name', g.name));
    const badges = el('span', 'drv-item__badges');
    if (g.count > 1) badges.appendChild(el('span', 'drv-tag drv-tag--dup', '×' + g.count + ' interfaces'));
    if (g.notPresent.length) badges.appendChild(el('span', 'drv-tag drv-tag--ghost', g.notPresent.length + ' not connected'));
    if (g.updatable) badges.appendChild(el('span', 'drv-tag drv-tag--fix', 'update available'));
    left.appendChild(badges);
    head.appendChild(left);
    row.appendChild(head);

    const sub = [classLabel(g.cls)];
    if (dev.provider) sub.push(dev.provider);
    row.appendChild(el('div', 'drv-item__sub muted', sub.join('  ·  ')));

    let meaning, fix;
    if (hasCode(dev)) { const dc = decodeCode(dev.errorCode); meaning = dc[0]; fix = dc[1]; }
    else if (g.sev.kind === 'needDriver') { meaning = 'No working driver is installed'; fix = 'Install the correct driver.'; }
    else if (g.sev.rank === 3) { meaning = dev.problem || dev.status || 'Device is reporting a problem'; fix = 'Update or reinstall the driver.'; }
    else if (g.updatable) { meaning = 'A newer driver is available'; fix = 'Update from your offline library or Windows Update.'; }
    else { meaning = 'Working'; fix = ''; }
    row.appendChild(el('p', 'drv-item__mean', meaning + '.'));
    if (fix) {
      const todo = el('p', 'drv-item__todo');
      todo.appendChild(el('span', 'drv-item__todolbl', 'What to do: '));
      todo.appendChild(document.createTextNode(fix));
      row.appendChild(todo);
    }

    const acts = el('div', 'drv-item__acts');
    if (g.updMember) {
      const btn = el('button', 'btn btn--primary btn--sm', g.updMember.hasProblem ? 'Install driver' : 'Update driver');
      btn.type = 'button';
      btn.addEventListener('click', () => fixOne(g.updMember));
      acts.appendChild(btn);
    } else if (g.sev.rank === 3) {
      const btn = el('button', 'btn btn--ghost btn--sm', 'Find a driver');
      btn.type = 'button';
      btn.addEventListener('click', () => findDriverFor(g));
      acts.appendChild(btn);
    }
    if (acts.childNodes.length) row.appendChild(acts);

    // Expander: the raw Windows entries behind this one physical device.
    const det = el('details', 'drv-exp');
    det.appendChild(el('summary', 'drv-exp__sum', 'Show ' + g.count + ' Windows ' + (g.count === 1 ? 'entry' : 'entries')));
    for (const m of g.members) {
      const mr = el('div', 'drv-exp__row');
      mr.appendChild(el('div', 'drv-exp__nm', m.name || '(unnamed)'));
      const mm = [];
      if (m.class) mm.push(classLabel(m.class));
      if (isGhost(m)) mm.push('not connected');
      else if (hasCode(m)) mm.push('code ' + m.errorCode);
      else if (m.hasProblem) mm.push(m.status || 'problem');
      if (m.hwid) mm.push(m.hwid);
      mr.appendChild(el('div', 'drv-exp__meta muted', mm.join('  ·  ')));
      det.appendChild(mr);
    }
    row.appendChild(det);
    return row;
  }

  function leftoverRow(g) {
    const row = el('div', 'drv-item drv-item--grey');
    const head = el('div', 'drv-item__head');
    const left = el('div', 'drv-item__titlewrap');
    left.appendChild(el('span', 'drv-item__name', g.name));
    const badges = el('span', 'drv-item__badges');
    if (g.count > 1) badges.appendChild(el('span', 'drv-tag drv-tag--dup', '×' + g.count + ' interfaces'));
    if (g.notPresent.length) badges.appendChild(el('span', 'drv-tag drv-tag--ghost', g.notPresent.length + ' not connected'));
    left.appendChild(badges);
    head.appendChild(left);
    row.appendChild(head);
    row.appendChild(el('div', 'drv-item__sub muted', classLabel(g.cls)));
    return row;
  }

  function findDriverFor(g) {
    showSub('get');
    if (els.catQuery && g.hwid) { els.catQuery.value = g.hwid; catSearch(); }
  }

  // After an install Windows may keep the driver it already had (it ranks a
  // maker-specific driver above a generic one). Look the device up in the new
  // scan: 'kept' = same driver as before and the library one is still offered.
  function afterInstall(dev) {
    if (!lastDevices) return 'unknown';
    const now = lastDevices.find((d) => d.hwid === dev.hwid && d.name === dev.name);
    if (!now) return 'unknown';
    if (now.libNewer && (now.version || '') === (dev.version || '') && (now.date || '') === (dev.date || '')) return 'kept';
    return 'changed';
  }
  const KEPT_MSG = 'Windows added the driver but kept the one it was already using, because it ranks that one as a better match for this device. Nothing was changed for the device.';
  const KEPT_PROBLEM_MSG = 'Windows added the driver but did not use it for this device, so the device still has a problem. Try Windows Update or the maker’s own driver.';

  // The customer report's job record: a count only.
  function recordDrivers(n, restart) { try { if (window.TMJobRecord && n > 0) window.TMJobRecord.change('drivers', { n, restart: !!restart }); } catch { /* ignore */ } }

  function fixOne(dev) {
    if (busy) { toast('Something is already running.'); return; }
    startRun(els.runnerLog, els.runnerState, 'Installing: ' + (dev.name || 'driver') + '…', els.runnerTitle);
    window.drivers.library({ action: 'install', inf: dev.libInf }).then((res) => {
      const r = (res && res.data) || {};
      if (!res || !res.ok) { endRun(false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (r.error) { endRun(false, 'Error: ' + explain(r.error)); return; }
      if (!r.ok) { endRun(false, 'Finished (exit ' + r.exitCode + ').'); return; }
      const restart = r.restartRecommended ? ' A restart is recommended.' : '';
      // Rescan before saying it worked, so the message matches what Windows is using now.
      appendLog('Checking which driver Windows is using now…');
      return loadScan().then(() => {
        // When Windows asks for a restart the new driver is not in use yet, so
        // an unchanged device does not mean Windows turned the driver down.
        // A driver Windows kept its own one over is not counted on the report.
        if (!r.restartRecommended && afterInstall(dev) === 'kept') endRun(!dev.hasProblem, dev.hasProblem ? KEPT_PROBLEM_MSG : KEPT_MSG);
        else { recordDrivers(1, r.restartRecommended); endRun(true, 'Driver installed.' + restart); }
      });
    }).catch((e) => endRun(false, 'Failed: ' + ((e && e.message) || e)));
  }

  // The devices "Fix all" will update: one per physical device that is
  // connected and has a newer driver in the library. Only these named drivers
  // are installed, never the whole library.
  function fixAllTargets() {
    const out = [];
    const seen = new Set();
    for (const g of buildGroups(lastDevices || [])) {
      if (!g.present.length || !g.updMember) continue;
      const key = String(g.updMember.libInf).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: g.name, dev: g.updMember });
    }
    return out;
  }

  async function fixAll() {
    if (busy) { toast('Something is already running.'); return; }
    const targets = fixAllTargets();
    if (!targets.length) { toast('No driver in the library is newer than what this PC already has. Press Rescan to check again.'); return; }
    const n = targets.length;
    if (!await window.tmConfirm('Install ' + n + ' driver' + (n === 1 ? '' : 's') + ' from the library that match' + (n === 1 ? 'es' : '') + ' this PC and ' + (n === 1 ? 'is' : 'are') + ' newer than what is installed?\n\nOnly ' + (n === 1 ? 'that driver is' : 'those drivers are') + ' installed. Windows keeps its own driver where it ranks it as a better match. A restart may be needed afterwards.')) return;
    startRun(els.runnerLog, els.runnerState, 'Installing ' + n + ' matching driver' + (n === 1 ? '' : 's') + ' from the library…', els.runnerTitle);
    let done = 0, failed = 0, restart = false;
    const settled = [];   // installed with no restart pending: the rescan shows what Windows chose
    for (const t of targets) {
      appendLog('\n>>> ' + t.name);
      try {
        const res = await window.drivers.library({ action: 'install', inf: t.dev.libInf });
        const r = (res && res.data) || {};
        if (!res || !res.ok) { failed++; appendLog('   [failed] ' + ((res && res.error) || 'error')); }
        else if (r.error) { failed++; appendLog('   [failed] ' + explain(r.error)); }
        else if (!r.ok) { failed++; appendLog('   [failed] pnputil exit ' + r.exitCode); }
        else if (r.restartRecommended) restart = true;
        else settled.push(t);
      } catch (e) { failed++; appendLog('   [failed] ' + ((e && e.message) || e)); }
      done++;
      setProgress(done, n, Math.round((done / n) * 100));
    }
    appendLog('Checking which drivers Windows is using now…');
    try { await loadScan(); } catch { /* the scan shows its own error */ }
    // Only drivers that installed cleanly are judged: a failed install, or one
    // waiting for a restart, also leaves the device unchanged.
    const kept = settled.filter((t) => afterInstall(t.dev) === 'kept').length;
    let msg = (n - failed) + ' of ' + n + ' driver' + (n === 1 ? '' : 's') + ' installed from the library.';
    if (failed) msg += ' ' + failed + ' failed (see above).';
    if (kept) msg += ' For ' + kept + ' device' + (kept === 1 ? '' : 's') + ' Windows added the driver but carried on using the one it already had.';
    if (restart) msg += ' A restart is recommended.';
    // The report counts only drivers Windows uses (or will after the restart).
    recordDrivers(n - failed - kept, restart);
    endRun(failed === 0, msg);
  }

  function wuScan() {
    if (busy) { toast('Something is already running.'); return; }
    startRun(els.runnerLog, els.runnerState, 'Checking Windows Update for drivers…', els.runnerTitle);
    window.drivers.wu('scan').then((res) => {
      const r = (res && res.data) || {};
      if (!res || !res.ok) { endRun(false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      // Don't report "up to date" when the query itself failed (admin/COM/service
      // error, or no result set came back) — that would be a false all-clear.
      if (r.error) { endRun(false, 'Error: ' + explain(r.error)); return; }
      if (!Array.isArray(r.available)) { endRun(false, 'Windows Update did not return a result — check the Windows Update service and try again.'); return; }
      const list = r.available || [];
      appendLog(list.length ? (list.length + ' driver update(s) available:') : 'No driver updates available — Windows thinks this PC is up to date.');
      for (const u of list) appendLog('  • ' + u.title);
      endRun(true, list.length ? 'Found ' + list.length + '. Use the button below to install.' : 'Nothing to install.');
      if (list.length) {
        const btn = el('button', 'btn btn--primary btn--sm', 'Install ' + list.length + ' from Windows Update');
        btn.type = 'button';
        btn.addEventListener('click', () => { btn.remove(); wuInstall(); });
        els.runnerLog.parentElement.appendChild(btn);
      }
    }).catch((e) => endRun(false, 'Failed: ' + ((e && e.message) || e)));
  }
  function wuInstall() {
    if (busy) { toast('Something is already running.'); return; }
    startRun(els.runnerLog, els.runnerState, 'Downloading & installing from Windows Update…', els.runnerTitle);
    window.drivers.wu('install').then((res) => {
      const r = (res && res.data) || {};
      if (!res || !res.ok) { endRun(false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (r.error) { endRun(false, 'Error: ' + explain(r.error)); return; }
      // Windows Update result: 2 = succeeded, 3 = succeeded with errors,
      // 4 = failed, 5 = stopped. No code = there was nothing to install.
      const code = (r.resultCode === undefined || r.resultCode === null) ? null : Number(r.resultCode);
      const reboot = r.rebootRequired ? ' A restart is required.' : '';
      if (code === null || code === 2 || code === 3) recordDrivers(Number(r.installed) || 0, r.rebootRequired);
      if (code === null || code === 2) endRun(true, (r.installed || 0) + ' driver(s) processed.' + reboot);
      else if (code === 3) endRun(true, (r.installed || 0) + ' driver(s) processed, but Windows Update reported errors for some of them. Open Windows Update in Settings to see which.' + reboot);
      else endRun(false, 'Windows Update could not install these drivers' + (code === 5 ? ' (the install was stopped)' : '') + '. Try again, or use Windows Update in Settings.' + reboot);
      loadScan();
    }).catch((e) => endRun(false, 'Failed: ' + ((e && e.message) || e)));
  }

  // ================= OFFLINE LIBRARY =================
  function refreshLibPath() {
    return window.drivers.getLibrary().then((r) => { if (r && r.ok === false) { toast(r.error || 'The driver library setting could not be read.'); return; } if (r && r.path) els.libPath.value = r.path; });
  }
  function loadLib() {
    els.libStatus.hidden = false;
    els.libStatusText.textContent = 'Reading and indexing the library…';
    els.libClasses.hidden = true;
    return window.drivers.library({ action: 'list' }).then((res) => {
      els.libStatus.hidden = true;
      const r = (res && res.data) || {};
      if (!res || !res.ok) { toast('Library read failed: ' + ((res && res.error) || explain(r.error))); return; }
      if (r.error) { toast('Library error: ' + explain(r.error)); return; }
      renderLib(r.summary || {});
    }).catch((e) => { els.libStatus.hidden = true; toast('Library read failed: ' + ((e && e.message) || e)); });
  }
  function renderLib(sum) {
    els.libTotal.textContent = (sum.packageCount || 0) + ' driver packages · ' + fmtBytes(sum.totalBytes || 0);
    els.libClasses.hidden = false;
    els.libClasses.innerHTML = '';
    const classes = sum.classes || [];
    if (!classes.length) {
      els.libClasses.appendChild(el('p', 'muted', 'The library is empty. Harvest this PC’s drivers, import a folder, or download from the Get Drivers tab.'));
      return;
    }
    // class breakdown
    const grid = el('div', 'drv-libgrid');
    for (const c of classes) {
      const cell = el('div', 'drv-libcell');
      cell.appendChild(el('div', 'drv-libcell__cls', classLabel(c.class)));
      cell.appendChild(el('div', 'drv-libcell__n', c.count + ' · ' + fmtBytes(c.sizeBytes)));
      grid.appendChild(cell);
    }
    els.libClasses.appendChild(grid);

    // package list (capped)
    const pkgs = sum.packages || [];
    const cap = 300;
    const head = el('h4', 'info-sub', 'Packages' + (pkgs.length > cap ? ' (showing first ' + cap + ' of ' + pkgs.length + ')' : ''));
    els.libClasses.appendChild(head);
    const list = el('div', 'drv-pkgs');
    pkgs.slice(0, cap).forEach((p) => {
      const row = el('div', 'drv-pkg');
      const info = el('div', 'drv-pkg__info');
      info.appendChild(el('span', 'drv-pkg__prov', (p.provider || classLabel(p.class))));
      const meta = [classLabel(p.class)];
      if (p.version) meta.push('v' + p.version);
      if (p.date) meta.push(p.date);
      meta.push(fmtBytes(p.sizeBytes));
      info.appendChild(el('span', 'muted drv-pkg__meta', meta.join('  ·  ')));
      row.appendChild(info);
      const rm = el('button', 'btn btn--ghost btn--xs btn--danger', 'Remove');
      rm.type = 'button';
      rm.addEventListener('click', async () => {
        if (!await window.tmConfirm('Remove this driver package from the library folder?\n\n' + p.folder)) return;
        rm.disabled = true;
        window.drivers.library({ action: 'remove', target: p.folder }).then((res) => {
          if (res && res.ok && res.data && res.data.ok) { toast('Removed.'); loadLib(); }
          else { toast((res && res.ok === false && res.error) ? res.error : 'The package could not be removed. Press Refresh list and try again.'); rm.disabled = false; }
        });
      });
      row.appendChild(rm);
      list.appendChild(row);
    });
    els.libClasses.appendChild(list);
  }

  function libAction(action, extra, title) {
    if (busy) { toast('Something is already running.'); return Promise.resolve(); }
    startRun(els.libRunnerLog, els.libRunnerState, title, els.libRunnerTitle);
    return window.drivers.library(Object.assign({ action }, extra || {})).then((res) => {
      const r = (res && res.data) || {};
      if (!res || !res.ok) { endRun(false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (r.error) { endRun(false, 'Error: ' + explain(r.error)); return; }
      let msg = 'Done.';
      if (action === 'harvest') msg = 'Harvested ' + (r.exported || 0) + ' package(s). Library now holds ' + (r.packageCount || 0) + '.';
      if (action === 'import') msg = 'Imported ' + (r.imported || 0) + ' package(s). Library now holds ' + (r.packageCount || 0) + '.';
      endRun(true, msg);
      loadLib();
    }).catch((e) => endRun(false, 'Failed: ' + ((e && e.message) || e)));
  }

  // ================= GET DRIVERS (catalog) =================
  function catSearch() {
    const q = els.catQuery.value.trim();
    if (!q) { toast('Type a hardware ID or driver name.'); return; }
    els.catStatus.hidden = false;
    els.catResults.innerHTML = '';
    window.drivers.catalogSearch(q).then((res) => {
      els.catStatus.hidden = true;
      if (!res || !res.ok) { els.catResults.appendChild(el('p', 'test-err', 'Search failed: ' + ((res && res.error) || 'error'))); return; }
      const results = res.results || [];
      if (!results.length) { els.catResults.appendChild(el('p', 'muted', 'No matches in the Microsoft Update Catalog.')); return; }
      for (const r of results) {
        const row = el('div', 'drv-catrow');
        row.appendChild(el('div', 'drv-catrow__title', r.title));
        const dl = el('button', 'btn btn--primary btn--sm', 'Download to library');
        dl.type = 'button';
        dl.addEventListener('click', () => catDownload(r, dl));
        row.appendChild(dl);
        els.catResults.appendChild(row);
      }
    }).catch((e) => { els.catStatus.hidden = true; els.catResults.appendChild(el('p', 'test-err', 'Search failed: ' + ((e && e.message) || e))); });
  }
  function catDownload(r, btn) {
    if (busy) { toast('Something is already running.'); return; }
    btn.disabled = true;
    startRun(els.getRunnerLog, els.getRunnerState, 'Downloading: ' + r.title + '…', els.getRunnerTitle);
    window.drivers.catalogDownload({ id: r.id, title: r.title }).then((res) => {
      if (!res || !res.ok) { endRun(false, 'Download failed: ' + ((res && res.error) || 'error')); btn.disabled = false; return; }
      // The catalog has no official API, so an "ok" with nothing extracted is a
      // real outcome — don't claim the driver is now in the library when it isn't.
      const n = res.files || 0;
      if (!n) { endRun(false, 'No files were saved — the catalog returned nothing usable for this entry.'); btn.disabled = false; return; }
      endRun(true, 'Saved ' + n + ' file(s) to the library and re-indexed. Rescan This PC to match it.');
      btn.textContent = 'Downloaded ✓';
    }).catch((e) => { endRun(false, 'Download failed: ' + ((e && e.message) || e)); btn.disabled = false; });
  }

  // ================= DRIVERPACKS (built-in torrent fetch) =================
  let packFiles = [];              // last-listed torrent packs
  const PACK_CAT_LABEL = {
    lan: 'Network (LAN / Ethernet)', wlan: 'Wi-Fi (WLAN)', massstorage: 'Storage controllers (AHCI/RAID/NVMe/RST)',
    chipset: 'Chipset', video: 'Graphics / GPU', videoserver: 'Graphics (server)', sound: 'Audio', bluetooth: 'Bluetooth',
    touchpad: 'Touchpads', cardreader: 'Card readers', usb: 'USB controllers', monitor: 'Monitors', printer: 'Printers',
    webcam: 'Webcams', modem: 'Modems', tv: 'TV tuners', misc: 'Miscellaneous', phone: 'Phones / mobile', vendor: 'Vendor / OEM',
  };
  function packCatLabel(c) { c = ('' + c).toLowerCase(); return PACK_CAT_LABEL[c] || (c.charAt(0).toUpperCase() + c.slice(1)); }

  function runPack(factory, title, doneMsg) {
    if (busy) { toast('Something is already running.'); return; }
    startRun(els.packsLog, els.packsState, title, els.packsTitle);
    els.packsCancel.hidden = false;
    window.TMActivity && window.TMActivity.start('drivers:pack', title);
    factory().then((res) => {
      const r = (res && res.data) || {};
      if (!res || !res.ok) { endRun(false, 'Failed: ' + ((res && res.error) || 'error')); return; }
      if (r.cancelled) { endRun(false, 'Cancelled.'); return; }
      if (r.noscope) { endRun(true, 'Nothing to update yet — download some packs first.'); return; }
      endRun(true, doneMsg(r));
      loadPacksAuto();
    }).catch((e) => endRun(false, 'Failed: ' + ((e && e.message) || e)))
      .finally(() => { els.packsCancel.hidden = true; window.TMActivity && window.TMActivity.end('drivers:pack'); });
  }

  async function fetchScope(scope, label) {
    const big = scope.indexOf('*') >= 0;
    if (!await window.tmConfirm('Download the ' + label + ' driverpack(s) over BitTorrent' + (big ? ' — this is the FULL set and can be tens of GB' : '') + ', extract and add them to your library?\n\nYou can cancel any time.')) return;
    runPack(() => window.drivers.packsFetch(scope),
      'Downloading ' + label + ' packs…',
      (r) => 'Done — extracted ' + (r.extracted || 0) + ' of ' + (r.requested || 0) + ' pack(s). Rescan This PC to use them offline.');
  }

  function checkPackUpdates() {
    runPack(() => window.drivers.packsUpdate(),
      'Checking for driverpack updates…',
      (r) => (r.added ? ('Updated — fetched ' + r.added + ' new/updated pack(s) of ' + r.checked + ' in scope.') : ('Up to date — ' + r.checked + ' pack(s) checked, nothing new.')));
  }

  function openPicker() {
    if (busy) { toast('Something is already running.'); return; }
    els.picker.hidden = false;
    els.pickerCats.innerHTML = '';
    els.pickerTotal.textContent = 'Reading the torrent pack list…';
    window.drivers.packsList().then((res) => {
      if (!res || !res.ok) { els.pickerTotal.textContent = 'Could not list packs: ' + ((res && res.error) || 'error'); return; }
      packFiles = res.files || [];
      renderPicker();
    }).catch((e) => { els.pickerTotal.textContent = 'Could not list packs: ' + ((e && e.message) || e); });
  }

  function renderPicker() {
    // group by category
    const cats = {};
    for (const f of packFiles) {
      const c = (f.category || 'Misc').toLowerCase();
      if (!cats[c]) cats[c] = { names: [], size: 0 };
      cats[c].names.push(f.name);
      cats[c].size += Number(f.sizeBytes) || 0;
    }
    els.pickerCats.innerHTML = '';
    Object.keys(cats).sort().forEach((c) => {
      const row = el('label', 'drv-catpick');
      const cb = el('input'); cb.type = 'checkbox'; cb.dataset.cat = c;
      cb.addEventListener('change', updatePickTotal);
      row.appendChild(cb);
      const t = el('span', 'drv-catpick__t', packCatLabel(c));
      row.appendChild(t);
      row.appendChild(el('span', 'muted drv-catpick__n', cats[c].names.length + ' · ' + fmtBytes(cats[c].size)));
      els.pickerCats.appendChild(row);
    });
    els.pickerCats._cats = cats;
    updatePickTotal();
  }
  function checkedNames() {
    const cats = els.pickerCats._cats || {};
    let names = [];
    for (const cb of els.pickerCats.querySelectorAll('input[type=checkbox]')) {
      if (cb.checked && cats[cb.dataset.cat]) names = names.concat(cats[cb.dataset.cat].names);
    }
    return names;
  }
  function updatePickTotal() {
    const cats = els.pickerCats._cats || {};
    let n = 0, size = 0;
    for (const cb of els.pickerCats.querySelectorAll('input[type=checkbox]')) {
      if (cb.checked && cats[cb.dataset.cat]) { n += cats[cb.dataset.cat].names.length; size += cats[cb.dataset.cat].size; }
    }
    els.pickerTotal.textContent = n ? (n + ' pack(s) selected · ' + fmtBytes(size)) : 'Tick the categories you want, then Download selected.';
  }
  async function downloadSelected() {
    const names = checkedNames();
    if (!names.length) { toast('Tick at least one category.'); return; }
    if (!await window.tmConfirm('Download ' + names.length + ' selected pack(s) over BitTorrent, extract and add to your library?')) return;
    runPack(() => window.drivers.packsDownload(names),
      'Downloading ' + names.length + ' selected pack(s)…',
      (r) => 'Done — extracted ' + (r.extracted || 0) + ' pack(s). Rescan This PC to use them offline.');
  }

  function loadPacksAuto() {
    return window.drivers.getPacksAuto().then((r) => {
      if (!r) return;
      els.packsAuto.checked = !!r.auto;
      const scope = r.scope || [];
      let s = 'Nothing downloaded yet.';
      if (scope.indexOf('*') >= 0) s = 'Maintained scope: all categories.';
      else if (scope.length) s = 'Maintained scope: ' + scope.map(packCatLabel).join(', ') + '.';
      els.packsScope.textContent = s;
    });
  }

  // ================= DRIVERPACKS (SDI integration) =================
  function loadSdi() {
    return window.drivers.getSdi().then((r) => {
      if (!r) return;
      // The settings file could not be read: say so, and leave the boxes as they are.
      if (r.ok === false) { els.sdiHint.textContent = r.error || 'The Snappy Driver Installer settings could not be read. Try again.'; return; }
      els.sdiExe.value = r.exe || '';
      els.sdiPacks.value = r.packs || '';
      els.sdiHint.textContent = r.exists ? '' : 'Locate SDIO.exe (or Get SDI) to enable launching.';
    });
  }

  // ================= START-UP DRIVERS (reads only, advice only) =================
  // Runs only when its button is pressed: opening the tab or a device scan never
  // starts it. Main sends finished sentences; every one goes in by textContent.
  const START_SEEN = 'tmStartupDriversSeen';
  const START_INTRO = 'Drivers that load when Windows starts. This checks which ones fail Windows\' signature check or were blocked. It only reads.';
  const startState = { running: false, last: null };
  function startTag(text, kind) {
    return el('span', 'drv-tag' + (kind === 'bad' ? ' drv-tag--bad' : kind === 'fix' ? ' drv-tag--fix' : ''), text);
  }
  function startReset() {
    els.startTags.textContent = '';
    els.startBanner.textContent = ''; els.startBanner.hidden = true;
    els.startList.textContent = '';
    els.startLead.textContent = ''; els.startLead.hidden = true;
    els.startFoot.textContent = '';
    els.startNoteBtn.hidden = true;
  }
  function startBanner(text, bad) {
    els.startBanner.appendChild(el('p', 'drv-start__banner' + (bad ? ' drv-start__banner--bad' : ''), text));
    els.startBanner.hidden = false;
  }
  function startRender(d) {
    startReset();
    for (const t of (Array.isArray(d.tags) ? d.tags : [])) els.startTags.appendChild(startTag(String(t.text || ''), t.kind));
    els.startNote.textContent = String(d.note || '');
    for (const b of (Array.isArray(d.banners) ? d.banners : [])) startBanner(String(b || ''), false);
    for (const r of (Array.isArray(d.rows) ? d.rows : [])) {
      const row = el('div', 'drv-dev' + (r.kind === 'bad' ? ' drv-dev--bad' : r.kind === 'fix' ? ' drv-dev--fix' : ''));
      const info = el('div', 'drv-dev__info');
      info.appendChild(el('div', 'drv-dev__name', String(r.file || '')));
      info.appendChild(el('div', 'drv-dev__meta', String(r.meta || '')));
      if (r.advice) info.appendChild(el('div', 'drv-dev__do', String(r.advice)));
      row.appendChild(info);
      row.appendChild(startTag(String(r.tag || ''), r.kind));
      els.startList.appendChild(row);
    }
    if (d.lead) { els.startLead.textContent = String(d.lead); els.startLead.hidden = false; }
    els.startFoot.textContent = String(d.foot || '');
    els.startNoteBtn.hidden = false;
  }
  async function startCheck() {
    if (startState.running || !window.drivers || typeof window.drivers.startupCheck !== 'function') return;
    startState.running = true;
    setHidden(els.startNew, true);
    try { localStorage.setItem(START_SEEN, '1'); } catch { /* ignore */ }
    startReset();
    els.startGo.disabled = true;
    els.startNote.textContent = 'Checking the start-up drivers…';
    let res = null;
    try { res = await window.drivers.startupCheck(); } catch { res = null; }
    startState.running = false;
    els.startGo.disabled = false;
    // Disabling the focused button dropped focus to the page; put it back.
    const ae = document.activeElement;
    if (!ae || ae === document.body || ae === els.startGo) { try { els.startGo.focus(); } catch { /* ignore */ } }
    if (res && res.ok && res.data) {
      startState.last = res.data;
      startRender(res.data);
      els.startGo.textContent = 'Check again';
      return;
    }
    // The last result is not shown beside an error: it would look current.
    startState.last = null;
    els.startNote.textContent = START_INTRO;
    startBanner((res && typeof res.error === 'string' && res.error) || 'The start-up drivers check stopped unexpectedly. Nothing was changed. Try again.', true);
  }
  function startStep(words) {
    if (!startState.running) return;
    const w = String(words || '').trim();
    if (w) els.startNote.textContent = w + '…';
  }
  // The ticket note: counts and findings only, never a driver, device or product name.
  function startNoteHtml() {
    const d = startState.last;
    if (!d || !d.noteLines) return '';
    const esc = window.tmEsc || ((x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const when = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    const out = ['<p><strong>TM Toolset — Start-up drivers</strong><br>' + esc(when) + '</p>'];
    out.push('<p>' + esc(d.noteLines.summary) + '</p>');
    if (d.noteLines.session) out.push('<p>' + esc(d.noteLines.session) + '</p>');
    out.push('<p>' + esc(d.noteLines.closing) + '</p>');
    return out.join('');
  }
  function startPostNote() {
    if (!window.tmSyncroPost) { toast('Syncro notes are not available in this copy of TM Toolset.'); return; }
    const html = startNoteHtml();
    if (!html) return;
    window.tmSyncroPost(els.startNoteBtn, 'TM Toolset — Start-up drivers', html);
  }
  function setHidden(n, h) { if (n) n.hidden = !!h; }

  // ================= sub-nav =================
  function showSub(name) {
    for (const b of document.querySelectorAll('#panel-drivers .subtab')) { const on = b.dataset.dsub === name; b.classList.toggle('subtab--active', on); b.setAttribute('aria-pressed', String(on)); }
    const map = { scan: 'drv-scan', library: 'drv-library', get: 'drv-get', packs: 'drv-packs' };
    for (const k of Object.keys(map)) { const s = document.getElementById(map[k]); if (s) s.hidden = k !== name; }
    if (name === 'library' && !els.libClasses.dataset.loaded) { els.libClasses.dataset.loaded = '1'; refreshLibPath().then(loadLib); }
    if (name === 'packs' && !els.sdiExe.dataset.loaded) { els.sdiExe.dataset.loaded = '1'; loadSdi(); loadPacksAuto(); }
  }

  function wire() {
    els.scanStatus = $('#drvScanStatus'); els.scanError = $('#drvScanError'); els.scanErrorDetail = $('#drvScanErrorDetail');
    els.summary = $('#drvSummary'); els.classes = $('#drvClasses'); els.scanActions = $('#drvScanActions');
    els.fixAll = $('#drvFixAll'); els.wuBtn = $('#drvWuScan');
    els.runnerLog = $('#drvRunnerLog'); els.runnerState = $('#drvRunnerState'); els.runnerTitle = $('#drvRunnerTitle');
    els.libPath = $('#drvLibPath'); els.libTotal = $('#drvLibTotal');
    els.libStatus = $('#drvLibStatus'); els.libStatusText = $('#drvLibStatusText'); els.libClasses = $('#drvLibClasses');
    els.libRunnerLog = $('#drvLibRunnerLog'); els.libRunnerState = $('#drvLibRunnerState'); els.libRunnerTitle = $('#drvLibRunnerTitle');
    els.catQuery = $('#drvCatQuery'); els.catStatus = $('#drvCatStatus'); els.catResults = $('#drvCatResults');
    els.getRunnerLog = $('#drvGetRunnerLog'); els.getRunnerState = $('#drvGetRunnerState'); els.getRunnerTitle = $('#drvGetRunnerTitle');
    els.sdiExe = $('#drvSdiExe'); els.sdiPacks = $('#drvSdiPacks'); els.sdiHint = $('#drvSdiHint');
    els.packsLog = $('#drvPacksLog'); els.packsState = $('#drvPacksState'); els.packsTitle = $('#drvPacksTitle'); els.packsCancel = $('#drvPacksCancel');
    els.packsAuto = $('#drvPacksAuto'); els.packsScope = $('#drvPacksScope');
    els.picker = $('#drvPicker'); els.pickerCats = $('#drvPickerCats'); els.pickerTotal = $('#drvPickerTotal');
    if (!els.classes) return;
    els.startNew = $('#drvStartNew'); els.startTags = $('#drvStartTags'); els.startNote = $('#drvStartNote');
    els.startBanner = $('#drvStartBanner'); els.startList = $('#drvStartList'); els.startLead = $('#drvStartLead');
    els.startFoot = $('#drvStartFoot'); els.startGo = $('#drvStartGo'); els.startNoteBtn = $('#drvStartNoteBtn');
    if (els.startGo) {
      let seen = false; try { seen = localStorage.getItem(START_SEEN) === '1'; } catch { /* ignore */ }
      setHidden(els.startNew, seen);
      els.startGo.addEventListener('click', startCheck);
      els.startNoteBtn.addEventListener('click', startPostNote);
    }

    for (const b of document.querySelectorAll('#panel-drivers .subtab')) { b.addEventListener('click', () => showSub(b.dataset.dsub)); b.setAttribute('aria-pressed', String(b.classList.contains('subtab--active'))); }
    $('#drvRescan').addEventListener('click', loadScan);
    els.fixAll.addEventListener('click', fixAll);
    els.wuBtn.addEventListener('click', wuScan);

    $('#drvLibChange').addEventListener('click', () => window.drivers.pickFolder().then((p) => {
      if (!p) return;
      window.drivers.setLibrary(p).then((r) => {
        if (r && r.ok) { els.libPath.value = r.path; loadLib(); loadedOnce = false; }
        else toast((r && r.error) || 'The library folder could not be changed. Choose the folder again.');
      });
    }));
    $('#drvLibOpen').addEventListener('click', () => window.drivers.openLibrary());
    $('#drvHarvest').addEventListener('click', async () => {
      if (await window.tmConfirm('Export every third-party driver installed on THIS PC into the library? Great for building a pack from a known-good machine.')) libAction('harvest', null, 'Harvesting this PC’s drivers…');
    });
    $('#drvImport').addEventListener('click', () => window.drivers.pickFolder().then((p) => { if (p) libAction('import', { source: p }, 'Importing drivers from a folder…'); }));
    $('#drvRefreshLib').addEventListener('click', loadLib);

    els.catQuery.addEventListener('keydown', (e) => { if (e.key === 'Enter') catSearch(); });
    $('#drvCatSearch').addEventListener('click', catSearch);

    // The file dialog in the main process saves the program it returns.
    $('#drvSdiLocate').addEventListener('click', () => window.drivers.pickSdiExe().then((p) => {
      if (!p) return;
      if (typeof p !== 'string') { toast((p && p.error) || 'That file could not be used. Choose the SDIO .exe file.'); return; }
      loadSdi();
    }));
    $('#drvSdiPacksChange').addEventListener('click', () => window.drivers.pickFolder().then((p) => {
      if (!p) return;
      window.drivers.setSdi({ packs: p }).then((r) => {
        if (r && r.ok === false) toast(r.error || 'The packs folder could not be changed. Choose the folder again.');
        loadSdi();
      });
    }));
    $('#drvPacksNet').addEventListener('click', (e) => fetchScope(e.currentTarget.dataset.scope.split(','), e.currentTarget.dataset.label));
    $('#drvPacksStorage').addEventListener('click', (e) => fetchScope(e.currentTarget.dataset.scope.split(','), e.currentTarget.dataset.label));
    $('#drvPacksAll').addEventListener('click', (e) => fetchScope(['*'], 'ALL'));
    $('#drvPacksChoose').addEventListener('click', openPicker);
    $('#drvPacksUpdate').addEventListener('click', checkPackUpdates);
    $('#drvPickAll').addEventListener('click', () => { for (const cb of els.pickerCats.querySelectorAll('input[type=checkbox]')) cb.checked = true; updatePickTotal(); });
    $('#drvPickNone').addEventListener('click', () => { for (const cb of els.pickerCats.querySelectorAll('input[type=checkbox]')) cb.checked = false; updatePickTotal(); });
    $('#drvPickGo').addEventListener('click', downloadSelected);
    els.packsAuto.addEventListener('change', () => window.drivers.setPacksAuto(els.packsAuto.checked).then(() => toast(els.packsAuto.checked ? 'Start-up check on. Nothing is downloaded until you press Check for updates.' : 'Start-up check off.')));
    $('#drvPacksCancel').addEventListener('click', () => { els.packsCancel.disabled = true; els.packsCancel.textContent = 'Cancelling…'; window.drivers.packsCancel().finally(() => { els.packsCancel.disabled = false; els.packsCancel.textContent = 'Cancel'; }); });
    if (window.drivers.onAutoDone) window.drivers.onAutoDone((r) => {
      const n = r ? Number(r.available) || 0 : 0;
      if (n > 0) toast(n + ' new driverpack' + (n === 1 ? '' : 's') + ' available. Press Check for updates to download ' + (n === 1 ? 'it' : 'them') + '.');
    });
    $('#drvSdiLaunch').addEventListener('click', () => {
      window.drivers.launchSdi({}).then((r) => {
        if (r && r.ok) toast('Snappy Driver Installer launched — packs will go to ' + (r.packs || 'your folder') + '.');
        else if (r && r.error === 'not-found') toast('Set the SDIO.exe location first (Locate…, or Get SDI to download it).');
        else toast('Could not launch SDI: ' + ((r && r.error) || 'unknown'));
      });
    });

    for (const b of document.querySelectorAll('#panel-drivers [data-openurl]')) b.addEventListener('click', () => window.sys && window.sys.openUrl(b.dataset.openurl));

    if (window.drivers && window.drivers.onProgress) window.drivers.onProgress((msg) => {
      const sm = /^STARTUP\|(.*)$/.exec(String(msg || ''));
      if (sm) { if (els.startGo) startStep(sm[1]); return; }
      const m = /^PROGRESS\|(\d+)\|(\d+)\|(\d+)$/.exec(String(msg || ''));
      if (m) { setProgress(+m[1], +m[2], +m[3]); return; }
      appendLog(msg);
    });

    const tab = document.querySelector('.tab[data-tab="drivers"]');
    if (tab) tab.addEventListener('click', () => { if (!loadedOnce) { loadedOnce = true; refreshLibPath().then(loadScan); } });
  }

  window.addEventListener('DOMContentLoaded', wire);
})();
