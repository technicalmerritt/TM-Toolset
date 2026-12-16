'use strict';

// Debloat tab: list installed software, flag bloat, uninstall selected.
(function () {
  const els = {};
  let apps = [];
  const selKeys = new Set(); // uninstall selections, kept across search/filter re-renders
  let busy = false;
  let loadedOnce = false;
  let presetKeys = new Set();   // rows a job pre-ticked (New PC setup only)
  let presetRun = '';           // the job the preset was last offered to (offered once per job)
  let skipScanNote = false;     // the rescan after an uninstall must not replace its result

  // New PC setup pre-ticks ONLY these: promotional games and social apps that
  // makers pin to a new PC. Every one is a Microsoft Store app, so it holds no
  // customer data on a new PC and can be put back free from the Store.
  // Deliberately NOT here: antivirus trials (ask the customer first), any
  // traditional program, Microsoft's own apps, maker tools, Dolby and other
  // audio apps, and streaming apps people often keep (Netflix, Spotify, ...).
  const SAFE_PROMO = /^king\.com\.|CandyCrush|BubbleWitch|FarmHeroes|MarchofEmpires|HiddenCity|RoyalRevolt|Asphalt\d|AsphaltLegends|Booking\.com|TikTok|Instagram|^Facebook\.Facebook$|^FACEBOOK\.FACEBOOK$|LinkedInforWindows/i;
  function isSafePromo(a) { return !!a && a.kind === 'appx' && typeof a.name === 'string' && SAFE_PROMO.test(a.name); }
  function jobPreset() { return (window.TMJobs && window.TMJobs.presetFor) ? window.TMJobs.presetFor('debloat') : ''; }
  function jobRun() { const a = window.TMJobs && window.TMJobs.active && window.TMJobs.active(); return a ? (a.run || a.id) : ''; }
  // Tick the safe choices ONCE per job, and only when a job asks for it and the
  // technician has not already chosen something themselves. A rescan never
  // ticks them again, so an app the technician unticked stays unticked.
  function applyPreset() {
    if (!apps.length) return false;
    if (jobPreset() !== 'newpc') return false;
    const run = jobRun();
    if (presetRun === run) return false;
    presetRun = run;
    if (selKeys.size) return false;
    for (const a of apps) if (isSafePromo(a)) { selKeys.add(a.key); presetKeys.add(a.key); }
    return presetKeys.size > 0;
  }
  // The job was changed or finished: its suggested ticks no longer apply (on a
  // used PC those apps may hold the customer's data). Returns true if any went.
  function dropStalePreset() {
    if (!presetKeys.size || jobRun() === presetRun) return false;
    for (const k of presetKeys) selKeys.delete(k);
    presetKeys = new Set();
    return true;
  }
  function renderPresetNote() {
    if (!els.preset) return;
    els.preset.textContent = '';
    const n = apps.filter((a) => presetKeys.has(a.key) && selKeys.has(a.key)).length;
    if (!presetKeys.size || !n) { els.preset.hidden = true; return; }
    els.preset.hidden = false;
    const t = el('span', 'db-preset__text');
    t.appendChild(el('strong', null, 'New PC setup: ' + n + ' promotional app' + (n === 1 ? ' is' : 's are') + ' ticked.'));
    t.appendChild(document.createTextNode(' These are Store games and social apps that can be put back free from the Microsoft Store. Antivirus trials and everything else are left for you to decide.'));
    const b = el('button', 'btn btn--sm btn--ghost', 'Untick all'); b.type = 'button';
    b.addEventListener('click', () => { selKeys.clear(); presetKeys.clear(); render(); });
    els.preset.append(t, b);
  }

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg) { const t = $('#toast'); if (!t) return; t.textContent = msg; t.classList.add('toast--show'); setTimeout(() => t.classList.remove('toast--show'), 3200); }

  function showScanError(detail) {
    // Nothing from the previous scan may stay on screen above the error.
    apps = []; selKeys.clear(); presetKeys = new Set();
    if (els.preset) els.preset.hidden = true;
    els.status.hidden = true; els.total.textContent = ''; els.uninstall.hidden = true;
    els.list.hidden = true; els.list.innerHTML = '';
    const msg = 'Could not read the installed software' + (detail ? ' (' + detail + ')' : '') + '. Run as administrator and try again.';
    if (els.error) { els.error.hidden = false; els.error.textContent = msg; }
    else { els.list.hidden = false; els.list.appendChild(el('p', 'test-err', msg)); }
  }

  function scan() {
    if (busy) { toast('Busy — wait for the current job.'); return; }
    if (els.error) els.error.hidden = true;
    if (els.preset) els.preset.hidden = true;
    els.status.hidden = false; els.list.hidden = true; els.total.textContent = ''; els.uninstall.hidden = true;
    // Guard the bridge: without preload, window.debloat.list() would throw a
    // synchronous TypeError before .catch() is attached, leaving the spinner up
    // forever. Resolve the promise defensively and route a missing bridge to the error.
    const p = (window.TMPrefetch && window.TMPrefetch.take('debloat')) || (window.debloat && window.debloat.list && window.debloat.list());
    if (!p || typeof p.then !== 'function') { showScanError('software bridge unavailable'); return; }
    p.then((res) => {
      els.status.hidden = true;
      const d = (res && res.data) || {};
      if (!res || !res.ok || d.ok !== true) { showScanError((d && d.error) || (res && res.error)); return; }
      apps = d.apps || [];
      selKeys.clear(); // a fresh scan starts with nothing selected...
      presetKeys = new Set();
      applyPreset();   // ...unless a New PC job suggests its safe choices (once per job)
      render();
      if (window.TMJobs && !skipScanNote) {
        const flagged = apps.filter((a) => a.bloat).length;
        window.TMJobs.signal('debloat', { text: flagged ? flagged + ' flagged as bloat' : 'Nothing flagged', kind: flagged ? 'warn' : 'ok', done: false });
      }
      skipScanNote = false;
    }).catch((e) => { showScanError((e && e.message) || ''); });
  }

  function render() {
    if (els.error) els.error.hidden = true;
    els.list.hidden = false;
    els.list.innerHTML = '';
    const flaggedOnly = els.flaggedOnly.checked;
    const q = (els.search && els.search.value || '').trim().toLowerCase();
    const shown = apps.filter((a) => {
      if (flaggedOnly && !a.bloat) return false;
      if (q && ((a.name || '') + ' ' + (a.publisher || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    const base = apps.length + ' apps · ' + apps.filter((a) => a.bloat).length + ' flagged';
    els.total.textContent = (q || flaggedOnly) ? (base + ' · ' + shown.length + ' shown') : base;
    // flagged first, then by size
    shown.sort((a, b) => (b.bloat ? 1 : 0) - (a.bloat ? 1 : 0) || (b.sizeMB || 0) - (a.sizeMB || 0));
    renderPresetNote();
    if (!shown.length) { els.list.appendChild(el('p', 'muted', 'Nothing to show.')); updateBtn(); return; }
    for (const a of shown) {
      const row = el('label', 'db-row' + (a.bloat ? ' db-row--bloat' : ''));
      const cb = el('input'); cb.type = 'checkbox'; cb.dataset.kind = a.kind; cb.dataset.key = a.key;
      cb.checked = selKeys.has(a.key); // restore selection after a search/filter re-render
      cb.addEventListener('change', () => { if (cb.checked) selKeys.add(a.key); else selKeys.delete(a.key); updateBtn(); renderPresetNote(); });
      row.appendChild(cb);
      const info = el('div', 'db-row__info');
      const title = el('div', 'db-row__name', a.name);
      if (a.kind === 'appx') title.appendChild(el('span', 'db-tag', 'Store app'));
      if (presetKeys.has(a.key)) title.appendChild(el('span', 'db-tag db-tag--safe', 'Safe to remove'));
      if (a.bloat) title.appendChild(el('span', 'db-tag db-tag--bloat', 'Bloat'));
      info.appendChild(title);
      const meta = [a.publisher, a.version, (a.sizeMB ? a.sizeMB + ' MB' : ''), (a.scope === 'user' ? 'Installed for this user only' : '')].filter(Boolean).join('  ·  ');
      info.appendChild(el('div', 'db-row__meta muted', meta));
      if (a.bloat) info.appendChild(el('div', 'db-row__why', a.bloat));
      row.appendChild(info);
      els.list.appendChild(row);
    }
    updateBtn();
  }

  function selected() {
    // From the backing Set, not the live DOM, so selections survive a search/filter
    // re-render and still include rows currently filtered out of view.
    return apps.filter((a) => selKeys.has(a.key)).map((a) => ({ kind: a.kind, key: a.key }));
  }
  function updateBtn() {
    const n = selected().length;
    els.uninstall.hidden = n === 0;
    els.uninstall.textContent = n ? ('Uninstall selected (' + n + ')') : 'Uninstall selected';
  }

  async function uninstall() {
    if (busy) return;
    if (dropStalePreset()) { render(); toast('The job has changed, so its suggested ticks were cleared. Tick what you want to remove.'); return; }
    const sel = selected();
    if (!sel.length) return;
    const nStore = sel.filter((x) => x.kind === 'appx').length;
    const nWin = sel.length - nStore;
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
    let ask = 'Uninstall ' + plural(sel.length, 'app', 'apps') + '?';
    if (nStore) ask += '\n\n' + plural(nStore, 'Store app', 'Store apps') + ' will be removed quietly for every user of this PC. Store apps can usually be put back free from the Microsoft Store.';
    if (nWin) ask += '\n\n' + plural(nWin, 'traditional program', 'traditional programs') + ' may show ' + (nWin === 1 ? 'its' : 'their') + ' own uninstaller. To put one back you would need its installer again, and its settings may be lost.';
    // A per-user program's uninstaller was put there without administrator
    // rights, but TM Toolset would run it as administrator.
    const nUser = apps.filter((a) => selKeys.has(a.key) && a.kind === 'win32' && a.scope === 'user').length;
    if (nUser) ask += '\n\n' + nUser + ' of these ' + (nUser === 1 ? 'was' : 'were') + ' installed for this user only, without administrator rights. ' + (nUser === 1 ? 'Its uninstaller' : 'Their uninstallers') + ' will run as administrator from here. Only continue if you trust ' + (nUser === 1 ? 'it' : 'them') + ', or remove ' + (nUser === 1 ? 'it' : 'them') + ' from Windows Settings > Apps instead.';
    ask += '\n\nA System Restore point is made first.';
    if (!await window.tmConfirm(ask)) return;
    busy = true; els.uninstall.disabled = true; els.scan.disabled = true;
    els.runner.hidden = false; els.log.textContent = ''; els.state.textContent = 'Running…'; els.state.className = 'repairs-state repairs-state--run';
    // A restore point first, as Privacy and Repairs make (through the same
    // Repairs action). Without one, nothing is removed unless the technician says so.
    appendLog('Making a System Restore point…');
    let rp = false;
    try {
      const r = (window.repairs && window.repairs.run) ? await window.repairs.run('restorepoint') : null;
      // The script fails the 'restorepoint' action (ok false) when no new
      // point appeared, and reports restorePoint false as well.
      rp = !!(r && r.ok && r.data && r.data.ok === true && r.data.restorePoint !== false);
    } catch (e) { rp = false; }
    if (rp) appendLog('   Restore point created.');
    else {
      appendLog('   No restore point could be made.');
      const goOn = await window.tmConfirm({
        title: 'No restore point',
        message: 'A System Restore point could not be made. System Restore may be turned off, or one was already made in the last 24 hours.\n\nRemove the ' + plural(sel.length, 'app', 'apps') + ' anyway?',
        okLabel: 'Remove anyway',
      });
      if (!goOn) {
        appendLog('Stopped. Nothing was removed.');
        els.state.textContent = 'Stopped — nothing removed'; els.state.className = 'repairs-state repairs-state--warn';
        busy = false; els.uninstall.disabled = false; els.scan.disabled = false;
        return;
      }
    }
    let done = 0, failed = 0;
    const removed = []; // names only, for the customer report (never the key: it can be a path)
    for (const s of sel) {
      const nm = (apps.find((a) => a.key === s.key) || {}).name || s.key;
      appendLog('\n>>> ' + nm);
      try {
        const res = await window.debloat.uninstall(s.kind, s.key);
        const d = (res && res.data) || {};
        if (res && res.ok && d.ok) { appendLog('   removed.'); done++; const a = apps.find((x) => x.key === s.key); if (a && a.name) removed.push(a.name); }
        else { appendLog('   [failed] ' + ((d && d.error) || (res && res.error) || 'error')); failed++; }
      } catch (e) { appendLog('   [failed] ' + ((e && e.message) || e)); failed++; }
    }
    els.state.textContent = failed ? ('Done — ' + done + ' removed, ' + failed + ' failed') : ('Done — ' + done + ' removed');
    els.state.className = 'repairs-state ' + (failed ? 'repairs-state--warn' : 'repairs-state--good');
    busy = false; els.uninstall.disabled = false; els.scan.disabled = false;
    try { if (window.TMJobRecord && (done || failed)) window.TMJobRecord.change('debloat', { removed, failed }); } catch { /* ignore */ }
    if (window.TMJobs) {
      // Ticks the step only when everything chosen was removed.
      window.TMJobs.signal('debloat', { text: failed ? done + ' removed, ' + failed + ' failed' : done + ' removed', kind: failed ? 'warn' : 'ok', done: !failed && done > 0 });
      skipScanNote = true;
    }
    scan();
  }
  function appendLog(l) { els.log.textContent += String(l).replace(/\s+$/, '') + '\n'; els.log.scrollTop = els.log.scrollHeight; }

  window.addEventListener('DOMContentLoaded', () => {
    els.scan = $('#dbScan'); els.flaggedOnly = $('#dbFlaggedOnly'); els.uninstall = $('#dbUninstall'); els.total = $('#dbTotal'); els.search = $('#dbSearch');
    els.status = $('#dbStatus'); els.error = $('#dbError'); els.list = $('#dbList'); els.runner = $('#dbRunner'); els.state = $('#dbState'); els.log = $('#dbLog');
    if (!els.list) return;
    els.preset = el('div', 'db-preset'); els.preset.hidden = true; els.preset.setAttribute('role', 'status');
    els.list.parentNode.insertBefore(els.preset, els.list);
    els.scan.addEventListener('click', scan);
    els.flaggedOnly.addEventListener('change', () => { if (apps.length) render(); });
    if (els.search) els.search.addEventListener('input', () => { if (apps.length) render(); });
    els.uninstall.addEventListener('click', uninstall);
    if (window.debloat && window.debloat.onProgress) window.debloat.onProgress((m) => { if (busy) appendLog('   ' + m); });
    const tab = document.querySelector('.tab[data-tab="debloat"]');
    if (tab) tab.addEventListener('click', () => {
      if (!loadedOnce) { loadedOnce = true; scan(); return; }
      if (busy) return;
      // The job changed or finished: take its suggested ticks away again.
      const dropped = dropStalePreset();
      // Scanned before the job was chosen: offer the job's safe choices now.
      if (applyPreset() || dropped) render();
    });
  });
})();
