'use strict';

// Overview dashboard: runs the quick checks and shows at-a-glance tiles.
(function () {
  const els = {};
  let loaded = false;
  let loading = false;

  function $(s) { return document.querySelector(s); }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function num(v, d = 0) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function safe(p) { return Promise.resolve(p).then((r) => r).catch(() => null); }

  // Line-icon set for the dashboard tiles — the same paths the sidebar nav uses
  // for each section, so a tile reads as the section it opens.
  const TILE_ICONS = {
    drives: '<line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/>',
    battery: '<rect x="2" y="7" width="16" height="10" rx="2"/><line x1="22" y1="10.5" x2="22" y2="13.5"/>',
    crash: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    devices: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
    network: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  };
  function tileIco(tab) {
    const s = el('span', 'ov-tile__ico');
    s.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + (TILE_ICONS[tab] || '') + '</svg>';
    return s;
  }

  // Drive Health, Disk Tools and Backup now live under the Storage hub.
  const STORAGE_SUB = { drives: 'health', disktools: 'disktools', backup: 'backup' };
  function openTab(t) {
    if (STORAGE_SUB[t] && window.tmStorage) {
      const s = document.querySelector('.tab[data-tab="storage"]'); if (s) s.click();
      window.tmStorage.show(STORAGE_SUB[t]);
      return;
    }
    const b = document.querySelector('.tab[data-tab="' + t + '"]'); if (b) b.click();
  }

  function tile(tab, title, val, sub, cls) {
    const t = el('section', 'ov-tile' + (cls ? ' ov-tile--' + cls : ''));
    // A word for the status so severity isn't carried by colour alone (colour-blind
    // readers, and screen readers via the aria-label). Only for the real states.
    const sevWord = cls === 'bad' ? 'Needs attention' : cls === 'warn' ? 'Worth a look' : '';
    const head = el('div', 'ov-tile__head');
    head.append(el('span', 'ov-tile__title', title), tileIco(tab));
    const subText = (sub || '') + (sevWord ? ((sub ? ' · ' : '') + sevWord) : '');
    t.append(head, el('div', 'ov-tile__val', val), el('div', 'ov-tile__sub', subText));
    // The tile acts as a button (opens its tab), so make it operable by keyboard too.
    t.setAttribute('role', 'button');
    t.setAttribute('tabindex', '0');
    t.setAttribute('aria-label', title + ': ' + val + (subText ? (', ' + subText) : ''));
    const go = () => openTab(tab);
    t.addEventListener('click', go);
    t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); go(); } });
    return t;
  }

  function skeleton() {
    els.headline.className = 'ov-headline';
    els.headline.textContent = 'Running quick checks…';
    els.grid.innerHTML = '';
    const items = [['drives', 'Drive Health'], ['battery', 'Battery'], ['crash', 'Crashes'], ['devices', 'Devices'], ['network', 'Network']];
    for (const [tab, title] of items) els.grid.appendChild(tile(tab, title, '…', 'checking…', 'busy'));
  }

  // Route each read through the shared prefetch cache so the standalone tabs
  // (Drive Health, Battery, Crash, Problem Devices, Network) can adopt the same
  // warm result instead of re-running the collector — one fetch, reused.
  function pf(key, fn) { return window.TMPrefetch ? window.TMPrefetch.warm(key, fn) : fn(); }

  async function load() {
    if (loading) return;
    loading = true; loaded = true;
    if (els.refresh) els.refresh.disabled = true;  // visible busy state; ignore repeat clicks
    skeleton();
    try {
      const [dr, bat, cr, dev, net] = await Promise.all([
        safe(window.drives && pf('drives', () => window.drives.list())),
        safe(window.battery && pf('battery', () => window.battery.list())),
        safe(window.crash && pf('crash', () => window.crash.list())),
        safe(window.devices && pf('devices', () => window.devices.list())),
        safe(window.net && pf('net', () => window.net.info())),
      ]);
      render(dr, bat, cr, dev, net);
    } finally {
      loading = false;
      if (els.refresh) els.refresh.disabled = false;
    }
  }

  // Guided jobs: show each quick result beside its step. These are notes only
  // (done: false); the step is ticked when its own tool is opened and read.
  // hint: a tool's own result is never replaced by one of these.
  function jobNote(key, text, kind) { if (window.TMJobs) window.TMJobs.signal(key, { text, kind, done: false, hint: true }); }

  function render(drRes, batRes, crRes, devRes, netRes) {
    const attention = [];
    let failed = 0;   // quick checks that could not be read at all
    let maxSev = '';  // worst tile severity seen ('bad' outranks 'warn')
    const bump = (cls) => { if (cls === 'bad') maxSev = 'bad'; else if (cls === 'warn' && maxSev !== 'bad') maxSev = 'warn'; };
    els.grid.innerHTML = '';

    // Drive health
    if (drRes && drRes.ok && drRes.data) {
      // The customer's own drives only: the stick TM Toolset runs from and other
      // USB drives are not part of their PC (same rule as the customer report).
      const ds = arr(drRes.data.drives).filter((d) => !(window.tmDriveExternal && window.tmDriveExternal(d)));
      let worst = 100, known = 0, unknown = 0;
      for (const d of ds) {
        const h = window.tmDriveHealth ? window.tmDriveHealth(d) : 100;
        if (h == null) { unknown++; continue; }
        known++; if (h < worst) worst = h;
      }
      if (!ds.length) {
        els.grid.appendChild(tile('drives', 'Drive Health', 'N/A', '0 drives', ''));
      } else if (known === 0) {
        // Every drive's SMART is unreadable (e.g. all behind USB bridges).
        attention.push('a drive whose health can’t be read (USB enclosure?)');
        bump('warn');
        els.grid.appendChild(tile('drives', 'Drive Health', '?', unknown + ' drive' + (unknown === 1 ? '' : 's') + ' — SMART not readable', 'warn'));
      } else {
        const cls = worst >= 85 ? 'good' : worst >= 55 ? 'warn' : 'bad';
        bump(cls);
        if (worst < 85) attention.push('a drive at ' + worst + '% health');
        if (unknown > 0) attention.push(unknown + ' drive' + (unknown === 1 ? '' : 's') + ' whose SMART can’t be read');
        const sub = ds.length + ' drive' + (ds.length === 1 ? '' : 's') + ' · worst health' + (unknown ? ' · ' + unknown + ' unreadable' : '');
        els.grid.appendChild(tile('drives', 'Drive Health', worst + '%', sub, cls));
        // A drive that cannot be read is never part of a green result.
        jobNote('drives', 'Worst drive ' + worst + '%' + (unknown ? ', ' + unknown + ' not readable' : ''), cls === 'good' ? (unknown ? 'warn' : 'ok') : cls);
      }
    } else {
      failed++;
      els.grid.appendChild(tile('drives', 'Drive Health', '—', 'could not read', ''));
    }

    // Battery
    const TB = window.TMBattery;
    const bState = batRes && batRes.ok && batRes.data && TB ? TB.outcome(batRes.data) : 'error';
    if (bState === 'none' || bState === 'ups-only') {
      const laptop = TB.isLaptopRole(batRes.data);
      // true, false, or "could not tell" (null), which leaves the Battery step in.
      if (window.TMJobs) window.TMJobs.fact('laptop', laptop);
      if (laptop) { bump('warn'); attention.push('laptop battery not reporting'); els.grid.appendChild(tile('battery', 'Battery', '?', 'laptop, but no battery reporting', 'warn')); }
      else els.grid.appendChild(tile('battery', 'Battery', 'N/A', 'no battery reported', ''));
    } else if (bState === 'ok') {
      // The pack that most needs attention; unknown wear is never shown as healthy.
      const b = TB.primary(batRes.data);
      const wear = TB.wearOf(b);
      const g = TB.band(wear);
      bump(g.cls);
      if (window.TMJobs) window.TMJobs.fact('laptop', true);
      if (wear != null) jobNote('battery', g.health + '% health', g.cls === 'good' ? 'ok' : g.cls);
      if (wear == null) { attention.push('battery wear unreadable'); els.grid.appendChild(tile('battery', 'Battery', '?', 'wear could not be read', 'warn')); }
      else {
        if (wear >= 25) attention.push('battery ' + wear + '% worn');
        els.grid.appendChild(tile('battery', 'Battery', g.health + '%', 'health · ' + wear + '% worn', g.cls));
      }
    } else {
      failed++;
      els.grid.appendChild(tile('battery', 'Battery', '—', 'could not read', ''));
    }

    // Crashes
    if (crRes && crRes.ok && crRes.data) {
      // Only dumps written in the last 30 days are "recent blue screens"; older files
      // still on disk are mentioned, not counted (the same rule as the Crash tab).
      const tl = crashTally(crRes.data);
      const dumps = tl.recent;
      const olderTxt = tl.older ? tl.older + ' older dump' + (tl.older === 1 ? '' : 's') + ' on file' : '';
      const cls = dumps > 0 ? 'warn' : 'good';
      bump(cls);
      if (dumps > 0) attention.push(dumps + ' recent crash dump' + (dumps === 1 ? '' : 's'));
      els.grid.appendChild(tile('crash', 'Crashes', String(dumps), dumps ? 'recent blue screens' : olderTxt ? 'no recent crashes · ' + olderTxt : 'no recent crashes', cls));
      // The same rule as the Crash tab: crash events count even with no dump file.
      const evs = arr(crRes.data.events).length;
      // (The wording stays within the words the saved job notes allow: see jobs-store.js.)
      jobNote('crash', dumps ? dumps + ' crash' + (dumps === 1 ? '' : 'es') + ' on record' : evs ? evs + ' crash event' + (evs === 1 ? '' : 's') + ' on record' : 'No crashes on record', dumps || evs ? 'warn' : 'ok');
    } else {
      failed++;
      els.grid.appendChild(tile('crash', 'Crashes', '—', 'could not read', ''));
    }

    // Devices
    if (devRes && devRes.ok && devRes.data) {
      const pc = num(devRes.data.problemCount);
      const cls = pc > 0 ? 'bad' : 'good';
      bump(cls);
      if (pc > 0) attention.push(pc + ' device problem' + (pc === 1 ? '' : 's'));
      els.grid.appendChild(tile('devices', 'Devices', String(pc), pc ? 'with driver problems' : 'all drivers OK', cls));
      jobNote('devices', pc ? pc + ' device problem' + (pc === 1 ? '' : 's') : 'All drivers OK', pc ? 'bad' : 'ok');
    } else {
      failed++;
      els.grid.appendChild(tile('devices', 'Devices', '—', 'could not read', ''));
    }

    // Network
    if (netRes && netRes.ok && netRes.data) {
      const w = arr(netRes.data.warnings);
      const bad = w.filter((x) => x && x.sev === 'bad').length;
      const hasPublic = w.some((x) => x && x.id === 'public');
      const cls = bad > 0 ? 'bad' : w.length > 0 ? 'warn' : 'good';
      bump(cls);
      if (hasPublic) attention.push('network set to Public');
      else if (w.length) attention.push(w.length + ' network gotcha' + (w.length === 1 ? '' : 's'));
      els.grid.appendChild(tile('network', 'Network', w.length ? String(w.length) : 'OK', w.length ? (hasPublic ? 'set to Public · blocks sharing' : 'gotcha(s) to review') : 'no gotchas', cls));
    } else {
      failed++;
      els.grid.appendChild(tile('network', 'Network', '—', 'could not read', ''));
    }

    if (attention.length) {
      // Colour by the WORST problem found, not by how many there are.
      els.headline.className = 'ov-headline ov-headline--' + (maxSev === 'bad' ? 'bad' : 'warn');
      let msg = attention.length + ' thing' + (attention.length === 1 ? '' : 's') + ' to look at: ' + attention.join(', ') + '.';
      if (failed > 0) msg += ' ' + failed + ' check' + (failed === 1 ? '' : 's') + ' couldn’t run.';
      els.headline.textContent = msg;
    } else if (failed > 0) {
      // Never show a green "all clear" when checks failed to run — that would hand a
      // machine back as healthy when nothing was actually inspected.
      els.headline.className = 'ov-headline ov-headline--warn';
      els.headline.textContent = failed + ' quick check' + (failed === 1 ? '' : 's') + ' couldn’t run — results incomplete, nothing confirmed clear.';
    } else {
      els.headline.className = 'ov-headline ov-headline--good';
      els.headline.textContent = 'All clear — no problems found in the quick checks.';
    }
    // The "Quick checks" step: done once every check ran; never on a partial read.
    if (window.TMJobs) {
      window.TMJobs.signal('overview', {
        text: failed > 0 ? failed + ' check' + (failed === 1 ? '' : 's') + ' could not run' : attention.length ? attention.length + ' to look at' : 'All clear',
        kind: failed > 0 || attention.length ? (maxSev === 'bad' ? 'bad' : 'warn') : 'ok',
        done: failed === 0,
      });
    }
  }

  // Recent and older crash dumps (see TMCrash.tally in crash-ui.js).
  function crashTally(data) {
    if (window.TMCrash && window.TMCrash.tally) return window.TMCrash.tally(data);
    return { recent: arr(data && data.dumps).length, older: 0, days: 30 };
  }

  function esc(s) { return ('' + (s == null ? '' : s)).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
  function passportHtml(d) {
    const now = new Date().toLocaleString('en-GB');
    // Only a missing value leaves a row out. A count of 0 is good news and is printed.
    const row = (k, v) => (v == null || v === '') ? '' : ('<tr><td>' + esc(k) + '</td><td>' + esc(v) + '</td></tr>');
    let drives = '';
    if (d.dr && d.dr.ok && d.dr.data) {
      for (const dv of arr(d.dr.data.drives)) {
        if (dv && dv.appStick) continue; // the shop's own USB stick
        const h = window.tmDriveHealth ? window.tmDriveHealth(dv) : null;
        const ext = window.tmDriveExternal && window.tmDriveExternal(dv);
        drives += row((dv.model || 'Drive') + (ext ? ' (USB drive)' : ''), 'Health ' + (h == null ? 'unknown (SMART not readable)' : h + '%') + (dv.sizeGB ? ' · ' + dv.sizeGB + ' GB' : '') + (dv.temperatureC != null ? ' · ' + dv.temperatureC + '°C' : ''));
      }
    }
    let batt = '';
    { const TB = window.TMBattery; const st = d.bat && d.bat.ok && d.bat.data && TB ? TB.outcome(d.bat.data) : 'error';
      if (st === 'ok') { const b = TB.primary(d.bat.data); const w = TB.wearOf(b); const g = TB.band(w); batt = row('Battery', w != null ? (g.health + '% health (' + w + '% worn) · ' + g.short) : 'wear could not be read'); }
      else if (st === 'error' || st === 'unreadable') batt = row('Battery', 'could not be read');
      else if (TB && TB.isLaptopRole(d.bat.data)) batt = row('Battery', 'laptop, but no battery reporting (dead or disconnected?)'); }
    const biosRead = !!(d.bios && d.bios.ok && d.bios.data);
    const bios = biosRead ? d.bios.data : {};
    // "Not detected" is only claimed when the BIOS details were actually read.
    const tpmRow = biosRead ? row('TPM', bios.tpmPresent ? (bios.tpmVersion || 'present') : 'not detected') : row('TPM', 'could not be read');
    const net = (d.net && d.net.ok && d.net.data) ? d.net.data : {};
    const warns = arr(net.warnings).map((w) => '<li>' + esc(w.title) + '</li>').join('');
    let crashes = '—';
    if (d.cr && d.cr.ok && d.cr.data) {
      const tl = crashTally(d.cr.data);
      const olderTxt = tl.older ? tl.older + ' older dump' + (tl.older === 1 ? '' : 's') + ' on file' : '';
      // A blue screen can be logged with no dump file (dumps switched off, or cleaned
      // up), so "none on record" is only said when the event log agrees.
      const cut = Date.now() - tl.days * 86400000;
      const logged = tl.recent ? 0 : arr(d.cr.data.events).filter((e) => e && e.kind === 'bugcheck' && Date.parse(e.time) >= cut).length;
      crashes = tl.recent ? tl.recent + ' in the last ' + tl.days + ' days' + (olderTxt ? ' (' + olderTxt + ')' : '')
        : logged ? logged + ' logged in the last ' + tl.days + ' days, no dump file' + (olderTxt ? ' (' + olderTxt + ')' : '')
        : olderTxt ? '0 in the last ' + tl.days + ' days (' + olderTxt + ')' : '0 - none on record';
    }
    let devProblems = '—';
    if (d.dev && d.dev.ok && d.dev.data) { const pc = num(d.dev.data.problemCount); devProblems = pc ? String(pc) : '0 - none found'; }
    return '<!doctype html><html><head><meta charset="utf-8"><title>Health Passport</title><style>'
      + 'body{font-family:Segoe UI,Arial,sans-serif;color:#1b2430;max-width:800px;margin:24px auto;padding:0 16px}'
      + 'h1{color:#f26419;margin:0 0 4px}h2{color:#15294a;border-bottom:2px solid #f26419;padding-bottom:4px;margin-top:26px}'
      + 'table{width:100%;border-collapse:collapse;margin-top:6px}td{padding:6px 8px;border-bottom:1px solid #e3e7ee;font-size:14px}'
      + 'td:first-child{color:#5a6475;width:38%}.muted{color:#8a93a3;font-size:12px}ul{font-size:14px}</style></head><body>'
      + '<h1>Machine Health Passport</h1><p class="muted">' + esc(now) + ' · Technical Merritt Computer Services</p>'
      + '<h2>System</h2><table>' + row('Make / model', [bios.sysVendor, bios.sysModel].filter(Boolean).join(' ')) + row('BIOS', [bios.biosVendor, bios.biosVersion, bios.biosDate].filter(Boolean).join(' ')) + row('Firmware', bios.firmwareType) + row('Secure Boot', bios.secureBoot) + tpmRow + '</table>'
      + '<h2>Storage</h2><table>' + (drives || '<tr><td>Drives</td><td>—</td></tr>') + '</table>'
      + '<h2>Power & Stability</h2><table>' + (batt || row('Battery', 'N/A (desktop)')) + row('Recent crashes', crashes) + row('Device problems', devProblems) + '</table>'
      + '<h2>Network</h2><table>' + row('IPv4', net.ipv4) + row('Gateway', net.gateway) + '</table>' + (warns ? ('<ul>' + warns + '</ul>') : '<p class="muted">No network gotchas.</p>')
      + '<p class="muted">Generated by TM Toolset.</p></body></html>';
  }
  async function buildPassport() {
    const btn = els.passport; if (!btn) return;
    btn.disabled = true; const orig = btn.textContent; btn.textContent = 'Gathering…';
    let html;
    try {
      const [dr, bat, cr, dev, net, bios] = await Promise.all([
        safe(window.drives && window.drives.list()), safe(window.battery && window.battery.list()),
        safe(window.crash && window.crash.list()), safe(window.devices && window.devices.list()),
        safe(window.net && window.net.info()), safe(window.bios && window.bios.info()),
      ]);
      html = passportHtml({ dr, bat, cr, dev, net, bios });
    } finally {
      // Always restore the button, even if gathering/formatting throws, so it can
      // never get stuck on "Gathering…" (the one busy-flow that lacked this guard).
      btn.disabled = false; btn.textContent = orig;
    }
    const toast = (msg) => {
      const t = document.getElementById('toast');
      if (t && msg) { t.textContent = msg; t.classList.add('toast--show'); setTimeout(() => t.classList.remove('toast--show'), 3000); }
    };
    try {
      // Main adds the date, the time and the ticket number (when one is loaded) to the name.
      const tk = window.activeTicket && window.activeTicket.get();
      const res = await window.report.saveHtml({ name: 'TM-Health-Passport', ticket: tk && tk.number != null ? String(tk.number) : '', html });
      toast((res && res.ok) ? 'Health passport saved.' : ((res && res.cancelled) ? '' : 'Save failed.'));
    } catch {
      // A thrown save (not just a falsy result) must still be reported, or the button
      // flicks back to normal with no file and no message — a silent failure.
      toast('Save failed.');
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.headline = $('#overviewHeadline');
    els.grid = $('#overviewGrid');
    els.refresh = $('#overviewRefresh');
    els.passport = $('#overviewPassport');
    if (!els.grid) return;
    // Refresh reads again: drop any warmed results first, or pf() would hand back the old ones.
    els.refresh && els.refresh.addEventListener('click', () => { if (window.TMPrefetch) ['drives', 'battery', 'crash', 'devices', 'net'].forEach((k) => window.TMPrefetch.take(k)); loaded = false; load(); });
    els.passport && els.passport.addEventListener('click', buildPassport);
    const tab = document.querySelector('.tab[data-tab="overview"]');
    if (tab) tab.addEventListener('click', () => { if (!loaded) load(); });
    // Overview is the default landing view - run the quick checks on startup.
    load();
  });
})();
