'use strict';

// Drive Health: the optimisation section of each drive card. TRIM for SSDs,
// defragmentation for hard drives, and the weekly Windows optimisation task.
// The main process runs and checks every change (src/main/drives/optimise.ps1);
// this module only shows the state and asks before anything that takes long
// or changes settings. All text is set with textContent.
(function () {
  const sections = new Map();   // dr -> { node }
  let info = null, infoErr = null, loading = false;
  let busy = null;              // { action, letter } while a change runs
  let msg = null;               // { text, bad } shown under the actions
  const frag = {};              // letter -> last fragmentation % read this session

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
  function btn(cls, text, onClick, disabled, label) {
    const b = el('button', 'btn btn--sm ' + cls, text); b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (disabled) { b.disabled = true; }
    b.addEventListener('click', onClick);
    return b;
  }
  function fmtTime(iso) {
    if (!iso) return null;
    const d = new Date(iso); if (isNaN(d.getTime())) return null;
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function letters(dr) {
    const out = [];
    for (const v of arr(dr.volumes)) {
      if (v && typeof v.drive === 'string' && /^[A-Za-z]:/.test(v.drive)) { const L = v.drive[0].toUpperCase(); if (!out.includes(L)) out.push(L); }
    }
    return out;
  }
  function mediaOf(dr, L) {
    const row = info && Array.isArray(info.volumes) ? info.volumes.find((v) => v.letter === L) : null;
    if (row && row.media && row.media !== 'Unknown') return row.media;
    const m = String(dr.mediaType || '').toUpperCase();
    return m.includes('SSD') ? 'SSD' : (m.includes('HDD') || m.includes('HARD')) ? 'HDD' : 'Unknown';
  }
  const trimOn = () => (info && info.trim ? info.trim.ntfsOn : null);
  const isAdmin = () => !!(info && info.isAdmin);

  // Reload the status; re-draws every drive card's section.
  async function loadInfo(force) {
    if (loading) return;
    if (info && !force) return;
    loading = true; redrawAll();
    try {
      const r = await window.drives.optimise({ action: 'info' });
      if (r && r.ok && r.data && r.data.ok) { info = r.data; infoErr = null; }
      else infoErr = (r && r.error) || (r && r.data && r.data.error) || 'Could not read drive optimisation.';
    } catch (e) { infoErr = 'Could not read drive optimisation.'; }
    loading = false; redrawAll();
  }

  function busyText(action, L) {
    if (action === 'defrag') return 'Defragmenting ' + L + ': this can take an hour or more. The PC stays usable but slower meanwhile.';
    if (action === 'retrim') return 'Optimising ' + L + ' (TRIM)…';
    if (action === 'analyse') return 'Checking fragmentation on ' + L + ':…';
    if (action === 'trimon') return 'Turning TRIM back on…';
    return 'Turning the weekly optimisation back on…';
  }

  async function run(action, L, confirmOpts) {
    if (busy) return;
    if (confirmOpts && window.tmConfirm) {
      const ok = await window.tmConfirm(confirmOpts);
      if (!ok) return;
    }
    busy = { action, letter: L || '' }; msg = { text: busyText(action, L), bad: false }; redrawAll();
    let r = null;
    try { r = await window.drives.optimise(Object.assign({ action }, L ? { letter: L } : {})); } catch (e) { r = { ok: false, error: 'Could not run that.' }; }
    busy = null;
    const d = r && r.data;
    if (r && r.ok && d && d.ok) {
      if (action === 'analyse' && typeof d.fragPct === 'number') { frag[L] = d.fragPct; msg = { text: 'Fragmentation on ' + L + ': is ' + d.fragPct + '%.', bad: false }; }
      else if (action === 'retrim') msg = { text: 'Optimised ' + L + ' (TRIM). Done.', bad: false };
      else if (action === 'defrag') { frag[L] = null; msg = { text: 'Defragmented ' + L + ':. Check fragmentation again to see the new level.', bad: false }; }
      else if (action === 'trimon') msg = { text: 'TRIM is back on for this PC.', bad: false };
      else if (action === 'taskon') msg = { text: 'Weekly optimisation is back on.', bad: false };
    } else {
      msg = { text: (r && r.error) || (d && d.error) || 'That did not work.', bad: true };
    }
    await loadInfo(true);
  }

  function row(dl, label, value, cls, action) {
    const dt = el('dt', null, label); const dd = el('dd', null);
    dd.appendChild(el('span', cls || null, value));
    if (action) dd.appendChild(action);
    dl.append(dt, dd);
  }

  // TRIM and the weekly task are PC-wide: they're shown once, on the first drive with a volume.
  function pcOwner() {
    for (const [dr, entry] of sections) {
      if (entry.node && entry.node.isConnected && letters(dr).length) return dr;
    }
    return null;
  }

  function build(dr) {
    const wrap = el('section', 'opt-sec'); wrap.setAttribute('aria-label', 'Optimisation for ' + (dr.model || 'this drive'));
    wrap.appendChild(el('h4', 'info-sub', 'Optimisation'));
    const Ls = letters(dr);
    if (!Ls.length) { wrap.appendChild(el('p', 'muted', 'No drive letter on this disk, so there is nothing to optimise here.')); return wrap; }
    if (!info) {
      if (infoErr) {
        wrap.appendChild(el('p', 'opt-err', infoErr));
        wrap.appendChild(btn('btn--ghost', 'Try again', () => loadInfo(true), false, 'Try drive optimisation status again'));
      } else {
        wrap.appendChild(el('p', 'muted', 'Checking drive optimisation…'));
        if (!loading) loadInfo(false);
      }
      return wrap;
    }
    const admin = isAdmin();
    const dis = !!busy;
    if (!admin) wrap.appendChild(el('p', 'opt-note', 'Run TM Toolset as administrator to change or check drives. The status below can still be read.'));

    // PC-wide: TRIM and the weekly task (once per PC)
    const showPc = pcOwner() === null || pcOwner() === dr;
    const pc = el('dl', 'opt-rows');
    const t = trimOn();
    row(pc, 'TRIM (SSDs)', t === true ? 'On' : t === false ? 'Off for this PC' : 'Unknown', t === true ? 'ok' : t === false ? 'warn' : 'muted',
      t === false ? btn('btn--p', 'Turn TRIM back on', () => run('trimon', '', { title: 'Turn TRIM back on?', message: 'This turns TRIM back on for every SSD on this PC. Windows does it by default; cloning tools and old tune-up programs often switch it off.' }), dis || !admin, 'Turn TRIM back on for this PC') : null);
    const w = info.weeklyTask || {};
    const wOn = w.found && w.enabled;
    row(pc, 'Windows weekly optimisation', !w.found ? 'Not found on this PC' : wOn ? 'On' : 'Turned off', !w.found ? 'muted' : wOn ? 'ok' : 'warn',
      w.found && !wOn ? btn('btn--p', 'Turn it back on', () => run('taskon', '', { title: 'Turn weekly optimisation back on?', message: 'Windows will optimise its drives once a week, as it does by default.' }), dis || !admin, 'Turn weekly drive optimisation back on') : null);
    row(pc, 'Last scheduled run', fmtTime(w.lastRun) || 'None recorded', w.lastRun ? null : 'muted');
    if (showPc) wrap.appendChild(pc);
    else wrap.appendChild(el('p', 'opt-hint', 'TRIM and the weekly optimisation task are set for the whole PC: see the first drive above.'));

    // Each volume
    for (const L of Ls) {
      const media = mediaOf(dr, L);
      const box = el('div', 'opt-vol');
      const label = L + ':  ' + (media === 'SSD' ? 'SSD' : media === 'HDD' ? 'Hard drive' : 'Drive type not known');
      box.appendChild(el('div', 'opt-vol__t', label));
      if (media === 'SSD') {
        if (t === false) box.appendChild(el('p', 'opt-note opt-note--warn', 'With TRIM off, this SSD slows down over time and wears faster. Turn TRIM back on, then optimise.'));
        box.appendChild(btn('btn--ghost', 'Optimise now (TRIM)', () => run('retrim', L), dis || !admin, 'Optimise ' + L + ': run TRIM now'));
        box.appendChild(el('p', 'opt-hint', 'Takes under a minute. SSDs are never defragmented.'));
      } else if (media === 'HDD') {
        const f = frag[L];
        const dl = el('dl', 'opt-rows');
        if (typeof f === 'number') row(dl, 'Fragmentation', f + '%', f >= 10 ? 'warn' : 'ok');
        else row(dl, 'Fragmentation', 'Not checked yet', 'muted');
        box.appendChild(dl);
        if (typeof f === 'number' && f >= 10) box.appendChild(el('p', 'opt-note opt-note--warn', 'Worth defragmenting. A drive this fragmented is slower to load files.'));
        const acts = el('div', 'opt-acts');
        acts.appendChild(btn('btn--ghost', typeof f === 'number' ? 'Check again' : 'Check fragmentation', () => run('analyse', L), dis || !admin, 'Check fragmentation on ' + L + ':'));
        if (typeof f === 'number' && f >= 10) acts.appendChild(btn('btn--p', 'Defragment now', () => run('defrag', L, { title: 'Defragment ' + L + ':?', message: 'This can take an hour or more on a large drive. The PC stays usable but slower meanwhile. Don’t switch it off part way through.' }), dis || !admin, 'Defragment ' + L + ': now'));
        box.appendChild(acts);
      } else {
        box.appendChild(el('p', 'opt-note', 'Couldn’t tell whether this is an SSD or a hard drive, so no action is offered here.'));
      }
      wrap.appendChild(box);
    }

    if (busy) wrap.appendChild(el('p', 'opt-msg', busyText(busy.action, busy.letter)));
    else if (msg) { const m = el('p', 'opt-msg' + (msg.bad ? ' opt-msg--bad' : ''), msg.text); m.setAttribute('role', msg.bad ? 'alert' : 'status'); wrap.appendChild(m); }
    return wrap;
  }

  function redrawAll() {
    for (const [dr, entry] of sections) {
      if (!entry.node || !entry.node.isConnected) { sections.delete(dr); continue; }
      const n = build(dr); entry.node.replaceWith(n); entry.node = n;
    }
  }

  // The section for one drive card.
  function section(dr) {
    const node = build(dr);
    sections.set(dr, { node });
    return node;
  }

  // One line for the Syncro note.
  function syncroLine(dr) {
    const Ls = letters(dr);
    if (!info || !Ls.length) return '';
    const parts = [];
    const t = trimOn(); if (t === false) parts.push('TRIM off for this PC');
    const w = info.weeklyTask || {}; if (w.found && !w.enabled) parts.push('weekly optimisation off');
    for (const L of Ls) {
      const media = mediaOf(dr, L);
      if (media === 'HDD' && typeof frag[L] === 'number') parts.push(L + ': ' + frag[L] + '% fragmented');
    }
    return parts.length ? 'Optimisation: ' + parts.join('; ') : '';
  }

  window.TMDriveOpt = { section, syncroLine, refresh: () => loadInfo(true), _state: () => ({ info, infoErr, busy, msg, frag }) };
})();
