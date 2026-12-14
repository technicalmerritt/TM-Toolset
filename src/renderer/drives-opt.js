'use strict';

// Drive Health: the optimisation section of each drive card. TRIM for SSDs,
// defragmentation for hard drives, and the weekly Windows optimisation task.
// The main process runs and checks every change (src/main/drives/optimise.ps1);
// this module shows the state, asks before anything long or system-wide, and
// keeps a record of the work done for the Syncro note. All text is textContent.
(function () {
  const sections = new Map();   // dr -> { node }
  let info = null, infoErr = null, loading = false, loadPromise = null;
  let busy = null;              // { action, key, letter, progress } while a change runs
  const msgs = new Map();       // 'pc' or volume key -> { text, bad }
  const frag = {};              // volume key -> { pct, recommended }
  const log = {};               // volume key -> ['TRIM run 10:41', ...]
  const pcLog = [];             // PC-wide work done this session

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function btn(cls, text, onClick, disabled, label, key) {
    const b = el('button', 'btn btn--sm ' + cls, text); b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (key) b.setAttribute('data-opt-key', key);
    if (disabled) b.disabled = true;
    b.addEventListener('click', onClick);
    return b;
  }
  const hhmm = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  function fmtTime(iso) {
    if (!iso) return null;
    const d = new Date(iso); if (isNaN(d.getTime())) return null;
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function ago(iso) {
    const d = new Date(iso); if (isNaN(d.getTime())) return null;
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 60) return days + ' days ago';
    return Math.round(days / 30) + ' months ago';
  }
  function letters(dr) {
    const out = [];
    for (const v of arr(dr.volumes)) {
      if (v && typeof v.drive === 'string' && /^[A-Za-z]:/.test(v.drive)) { const L = v.drive[0].toUpperCase(); if (!out.includes(L)) out.push(L); }
    }
    return out;
  }
  // Results belong to the physical disk, not just the letter (another disk can get the same letter later).
  const vkey = (dr, L) => [dr.serial ? String(dr.serial).trim() : 'disk' + dr.number, dr.model || '', dr.sizeGB || ''].join('~') + '|' + L;
  function volInfo(L) { return info && Array.isArray(info.volumes) ? info.volumes.find((v) => v.letter === L) : null; }
  function mediaOf(dr, L) {
    const row = volInfo(L);
    if (row && row.media && row.media !== 'Unknown') return row.media;
    const m = String(dr.mediaType || '').toUpperCase();
    return m.includes('SSD') ? 'SSD' : (m.includes('HDD') || m.includes('HARD')) ? 'HDD' : 'Unknown';
  }
  const trimOn = () => (info && info.trim ? info.trim.ntfsOn : null);
  const isAdmin = () => !!(info && info.isAdmin);

  // One live region for the whole tab, so each result is announced once. It's created when the
  // page loads: screen readers often ignore a region that appears just before its first message.
  function liveRegion() {
    let live = document.getElementById('drivesOptLive');
    if (!live) { live = el('div', 'tm-sr-only'); live.id = 'drivesOptLive'; live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true'); (document.getElementById('panel-drives') || document.body).appendChild(live); }
    return live;
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', liveRegion); else liveRegion();
  function announce(text) {
    const live = liveRegion();
    live.textContent = '';
    setTimeout(() => { live.textContent = text; }, 60);
  }

  // Reload the status; re-draws every drive card's section.
  function loadInfo(force) {
    if (loading) return loadPromise;
    if (info && !force) return Promise.resolve();
    loading = true; redrawAll();
    loadPromise = (async () => {
      try {
        const r = await window.drives.optimise({ action: 'info' });
        if (r && r.ok && r.data && r.data.ok) { info = r.data; infoErr = null; }
        else infoErr = (r && r.error) || (r && r.data && r.data.error) || 'Could not read drive optimisation.';
      } catch (e) { infoErr = 'Could not read drive optimisation.'; }
      loading = false; redrawAll();
    })();
    return loadPromise;
  }
  // For the Syncro note: wait (briefly) until the status has been read.
  function ready() {
    const p = info && !loading ? Promise.resolve() : (loading ? loadPromise : loadInfo(false));
    return Promise.race([p, new Promise((res) => setTimeout(res, 20000))]);
  }
  function refresh() { msgs.clear(); return loadInfo(true); }

  function busyText(action, L) {
    if (action === 'defrag') return 'Defragmenting ' + L + ': this can take an hour or more. The PC stays usable but slower meanwhile.';
    if (action === 'retrim') return 'Optimising ' + L + ': (TRIM)…';
    if (action === 'analyse') return 'Checking fragmentation on ' + L + ':…';
    if (action === 'trimon') return 'Turning TRIM back on…';
    return 'Turning the weekly optimisation back on…';
  }

  async function call(action, L) {
    try { return await window.drives.optimise(Object.assign({ action }, L ? { letter: L } : {})); }
    catch (e) { return { ok: false, error: 'Could not run that.' }; }
  }
  async function run(action, dr, L, confirmOpts) {
    if (busy) return;
    // The button that started this, so focus can go back to it when the job ends.
    const returnTo = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-opt-key');
    if (confirmOpts && window.tmConfirm) { const ok = await window.tmConfirm(confirmOpts); if (!ok) return; }
    const key = L ? vkey(dr, L) : 'pc';
    msgs.delete(key);
    busy = { action, key, letter: L || '', progress: '' }; redrawAll(); announce(busyText(action, L));
    const actId = 'driveopt';
    window.TMActivity && window.TMActivity.start(actId, busyText(action, L).replace(/ this can take.*$/, ''), 'storage');
    let m = null;
    try {
      const r = await call(action, L); const d = r && r.data;
      if (r && r.ok && d && d.ok) {
        if (action === 'analyse') { frag[key] = { pct: d.fragPct, recommended: d.recommended }; m = { text: 'Fragmentation on ' + L + ': is ' + d.fragPct + '%.', bad: false }; }
        else if (action === 'retrim') { (log[key] = log[key] || []).push(L + ': TRIM run ' + hhmm()); m = { text: 'Optimised ' + L + ': (TRIM).', bad: false }; }
        else if (action === 'defrag') {
          const before = frag[key] && frag[key].pct;
          busy = { action: 'analyse', key, letter: L, progress: '' }; redrawAll();
          const a = await call('analyse', L); const ad = a && a.data;
          if (a && a.ok && ad && ad.ok) { frag[key] = { pct: ad.fragPct, recommended: ad.recommended }; (log[key] = log[key] || []).push(L + ': defragmented' + (typeof before === 'number' ? ', ' + before + '% → ' + ad.fragPct + '%' : ', now ' + ad.fragPct + '%')); m = { text: 'Defragmented ' + L + ':. Fragmentation is now ' + ad.fragPct + '%.', bad: false }; }
          else { delete frag[key]; (log[key] = log[key] || []).push(L + ': defragmented' + (typeof before === 'number' ? ' (was ' + before + '%)' : '')); m = { text: 'Defragmented ' + L + ':. Check fragmentation again to see the new level.', bad: false }; }
        } else if (action === 'trimon') { info.trim = d.trim || info.trim; pcLog.push('TRIM turned back on ' + hhmm()); m = { text: 'TRIM is back on for this PC.', bad: false }; }
        else if (action === 'taskon') { info.weeklyTask = d.weeklyTask || info.weeklyTask; pcLog.push('weekly optimisation turned back on ' + hhmm()); m = { text: 'Weekly optimisation is back on.', bad: false }; }
      } else {
        // Show what Windows now reports, even when the change didn't take.
        if (action === 'trimon' && d && d.trim && info) info.trim = d.trim;
        if (action === 'taskon' && d && d.weeklyTask && info) info.weeklyTask = d.weeklyTask;
        m = { text: (r && r.error) || (d && d.error) || 'That did not work.', bad: true };
      }
    } finally {
      busy = null;
      window.TMActivity && window.TMActivity.end(actId);
    }
    msgs.set(key, m); announce(m.text);
    await loadInfo(true);
    // While it ran the button was disabled, so focus sat on the status line. Put it back on the
    // button if it's still there (e.g. "Check again"), unless the user has moved on.
    const ae = document.activeElement;
    const onStatus = !ae || ae === document.body || (ae.getAttribute && ae.getAttribute('data-opt-status'));
    if (returnTo && onStatus) {
      for (const [, entry] of sections) {
        const b = entry.node && entry.node.querySelector('[data-opt-key="' + CSS.escape(returnTo) + '"]');
        if (b && !b.disabled) { b.focus({ preventScroll: true }); break; }
      }
    }
  }

  function row(dl, label, value, cls, action) {
    const dt = el('dt', null, label); const dd = el('dd', null);
    dd.appendChild(el('span', cls || null, value));
    if (action) dd.appendChild(action);
    dl.append(dt, dd);
  }
  // The status line under a group of actions: busy text, or the last result. Not a live
  // region itself (the single announcer above speaks); focusable so focus can land here.
  function statusLine(key) {
    if (busy && busy.key === key) { const p = el('p', 'opt-msg', busy.progress || busyText(busy.action, busy.letter)); p.setAttribute('data-opt-busy', key); p.setAttribute('data-opt-status', key); p.tabIndex = -1; return p; }
    const m = msgs.get(key); if (!m) return null;
    const p = el('p', 'opt-msg' + (m.bad ? ' opt-msg--bad' : ''), m.text); p.setAttribute('data-opt-status', key); p.tabIndex = -1; return p;
  }

  // TRIM and the weekly task are PC-wide: they're shown once, on the first drive with a volume.
  function pcOwner() {
    for (const [dr, entry] of sections) if (entry.node && entry.node.isConnected && letters(dr).length) return dr;
    return null;
  }

  function build(dr) {
    const wrap = el('section', 'opt-sec'); wrap.setAttribute('aria-label', 'Optimisation for ' + (dr.model || 'this drive'));
    wrap.appendChild(el('h4', 'info-sub', 'Optimisation'));
    const Ls = letters(dr);
    if (!Ls.length) { wrap.appendChild(el('p', 'muted', 'No drive letter on this disk, so there is nothing to optimise here.')); return wrap; }
    if (!info) {
      if (infoErr && !loading) {
        wrap.appendChild(el('p', 'opt-err', infoErr));
        wrap.appendChild(btn('btn--ghost', 'Try again', () => loadInfo(true), false, 'Try again: read drive optimisation status', 'retry|pc'));
      } else {
        const p = el('p', 'muted', 'Checking drive optimisation…'); p.setAttribute('data-opt-status', 'pc'); p.tabIndex = -1;
        wrap.appendChild(p);
        if (!loading) loadInfo(false);
      }
      return wrap;
    }
    if (infoErr && !loading) {
      const n = el('p', 'opt-note opt-note--warn', 'Couldn’t refresh the status (' + infoErr + '). What’s shown may be out of date.');
      wrap.appendChild(n);
      wrap.appendChild(btn('btn--ghost', 'Try again', () => loadInfo(true), false, 'Try again: refresh drive optimisation status', 'retry|pc'));
    }
    const admin = isAdmin();
    const dis = !!busy || loading;
    if (!admin) wrap.appendChild(el('p', 'opt-note', 'Run TM Toolset as administrator to change or check drives. The status below can still be read.'));

    // PC-wide: TRIM and the weekly task, once per PC
    const owner = pcOwner();
    if (owner === null || owner === dr) {
      const pc = el('dl', 'opt-rows');
      const t = trimOn();
      row(pc, 'TRIM (SSDs)', t === true ? 'On' : t === false ? 'Off for this PC' : 'Unknown', t === true ? 'ok' : t === false ? 'warn' : 'muted',
        t === false ? btn('btn--p', 'Turn TRIM back on', () => run('trimon', dr, '', { title: 'Turn TRIM back on?', message: 'This turns TRIM back on for every SSD on this PC. Windows does it by default; cloning tools and old tune-up programs often switch it off.' }), dis || !admin, 'Turn TRIM back on for this PC', 'trimon|pc') : null);
      const w = info.weeklyTask || {};
      const wOn = w.found && w.enabled;
      row(pc, 'Windows weekly optimisation', !w.found ? 'Not found on this PC' : wOn ? 'On' : 'Turned off', !w.found ? 'muted' : wOn ? 'ok' : 'warn',
        w.found && !wOn ? btn('btn--p', 'Turn it back on', () => run('taskon', dr, '', { title: 'Turn weekly optimisation back on?', message: 'Windows will optimise its drives once a week, as it does by default.' }), dis || !admin, 'Turn it back on: weekly drive optimisation', 'taskon|pc') : null);
      row(pc, 'Weekly task last started', fmtTime(w.lastRun) || 'Not recorded', w.lastRun ? null : 'muted');
      wrap.appendChild(pc);
      const s = statusLine('pc'); if (s) wrap.appendChild(s);
    } else {
      const ol = letters(owner)[0];
      wrap.appendChild(el('p', 'opt-hint', 'TRIM and the weekly optimisation task are set for the whole PC: see ' + (owner.model || 'the first drive') + (ol ? ' (' + ol + ':)' : '') + ' above.'));
    }

    // Each volume
    for (const L of Ls) {
      const key = vkey(dr, L);
      const media = mediaOf(dr, L);
      const box = el('div', 'opt-vol');
      box.appendChild(el('div', 'opt-vol__t', L + ':  ' + (media === 'SSD' ? 'SSD' : media === 'HDD' ? 'Hard drive' : 'Drive type not known')));
      const dl = el('dl', 'opt-rows');
      const lo = volInfo(L) && volInfo(L).lastOptimised;
      // The date is the "Last run" from Defragment and Optimize Drives. Windows also updates it
      // after an analysis, so it only says "optimised" when the run is known to be a TRIM or defrag.
      const loKind = lo && (lo.kind === 'trim' ? ' (TRIM)' : lo.kind === 'defrag' ? ' (defragmented)' : '');
      if (media !== 'Unknown') row(dl, loKind ? 'Last optimised' : 'Last run', lo && ago(lo.when) ? ago(lo.when) + loKind : 'No record', lo && ago(lo.when) ? null : 'muted');
      if (media === 'SSD') {
        box.appendChild(dl);
        if (trimOn() === false) box.appendChild(el('p', 'opt-note opt-note--warn', 'With TRIM off, this SSD slows down over time and wears faster. Turn TRIM back on, then optimise.'));
        box.appendChild(btn('btn--ghost', 'Optimise now (TRIM)', () => run('retrim', dr, L), dis || !admin, 'Optimise now (TRIM), ' + L + ':', 'retrim|' + key));
        box.appendChild(el('p', 'opt-hint', 'Takes under a minute. SSDs are never defragmented.'));
      } else if (media === 'HDD') {
        const f = frag[key];
        if (f && typeof f.pct === 'number') row(dl, 'Fragmentation', f.pct + '%', f.pct >= 10 ? 'warn' : 'ok');
        else row(dl, 'Fragmentation', 'Not checked yet', 'muted');
        box.appendChild(dl);
        const worth = !!(f && typeof f.pct === 'number' && (f.pct >= 10 || f.recommended === true));
        if (worth) box.appendChild(el('p', 'opt-note opt-note--warn', 'Worth defragmenting. A drive this fragmented is slower to load files.'));
        const acts = el('div', 'opt-acts');
        const checked = !!(f && typeof f.pct === 'number');
        acts.appendChild(btn('btn--ghost', checked ? 'Check again' : 'Check fragmentation', () => run('analyse', dr, L), dis || !admin, (checked ? 'Check again' : 'Check fragmentation') + ', ' + L + ':', 'analyse|' + key));
        if (worth) acts.appendChild(btn('btn--p', 'Defragment now', () => run('defrag', dr, L, { title: 'Defragment ' + L + ':?', message: 'This can take an hour or more on a large drive. The PC stays usable but slower meanwhile. Don’t switch it off part way through.' }), dis || !admin, 'Defragment now, ' + L + ':', 'defrag|' + key));
        box.appendChild(acts);
      } else {
        box.appendChild(el('p', 'opt-note', 'Couldn’t tell whether this is an SSD or a hard drive, so no action is offered here.'));
      }
      const s = statusLine(key); if (s) box.appendChild(s);
      wrap.appendChild(box);
    }
    return wrap;
  }

  function redrawAll() {
    // Keep keyboard focus on the same control (or its status line) across the rebuild.
    const ae = document.activeElement;
    let fk = null, fkey = null;
    for (const [, entry] of sections) if (entry.node && entry.node.contains(ae)) { fk = ae.getAttribute('data-opt-key'); fkey = fk ? fk.split('|').slice(1).join('|') : ae.getAttribute('data-opt-status'); }
    let target = null;
    for (const [dr, entry] of sections) {
      if (!entry.node || !entry.node.isConnected) { sections.delete(dr); continue; }
      const n = build(dr); entry.node.replaceWith(n); entry.node = n;
      if (!target && fk) { const b = n.querySelector('[data-opt-key="' + CSS.escape(fk) + '"]'); if (b && !b.disabled) target = b; }
      if (!target && fkey) { const st = n.querySelector('[data-opt-status="' + CSS.escape(fkey) + '"]'); if (st) target = st; }
    }
    if (target) target.focus({ preventScroll: true });
  }

  // The section for one drive card.
  function section(dr) {
    const node = build(dr);
    sections.set(dr, { node });
    return node;
  }

  // Live progress from Windows during a long run: update the text only (no rebuild).
  if (window.drives && window.drives.onTestProgress) {
    window.drives.onTestProgress((p) => {
      if (!p || p.kind !== 'optimise' || !busy) return;
      busy.progress = String(p.msg || '');
      document.querySelectorAll('[data-opt-busy]').forEach((n) => { n.textContent = busy.progress; });
      window.TMActivity && window.TMActivity.update && window.TMActivity.update('driveopt', busy.progress);
    });
  }

  // Syncro: this drive's work and findings (not the PC-wide settings).
  function syncroLine(dr) {
    const Ls = letters(dr);
    if (!Ls.length) return '';
    const parts = [];
    for (const L of Ls) {
      const key = vkey(dr, L);
      const done = log[key] || [];
      parts.push(...done);
      const f = frag[key];
      if (!done.some((x) => /defragmented/.test(x)) && f && typeof f.pct === 'number' && mediaOf(dr, L) === 'HDD') parts.push(L + ': ' + f.pct + '% fragmented');
    }
    return parts.length ? 'Optimisation: ' + parts.join('; ') : '';
  }
  // Syncro: the PC-wide settings and changes, once per note. For a single drive's
  // note, only when that drive holds Windows (otherwise it describes another PC's disk).
  function pcLine(dr) {
    if (!info) return '';
    if (dr && !(info.systemDrive && letters(dr).includes(info.systemDrive))) return '';
    const parts = [];
    if (trimOn() === false) parts.push('TRIM off');
    const w = info.weeklyTask || {}; if (w.found && !w.enabled) parts.push('weekly optimisation off');
    parts.push(...pcLog);
    return parts.length ? 'Drive optimisation on this PC: ' + parts.join('; ') : '';
  }

  const hasInfo = () => !!info;
  window.TMDriveOpt = { section, syncroLine, pcLine, ready, refresh, hasInfo, _state: () => ({ info, infoErr, busy, msgs, frag, log, pcLog }) };
})();
