'use strict';

// Privacy & telemetry tab: scan Windows privacy/telemetry/ad settings, show each
// as Private or Exposed, and apply the chosen hardening (restore point first).
(function () {
  const els = {};
  let items = [];
  let busy = false, loadedOnce = false;
  let lastApplied = [], lastRestore = false;
  let presetShown = false;    // the list on screen was drawn with the New PC choices
  let skipScanNote = false;   // the rescan after applying must not replace its result

  // New PC setup pre-ticks ONLY these: adverts, suggestions and tips. Each is a
  // per-user Windows setting (no policies, no services), so nothing shows as
  // "managed by your organisation" and nothing the customer relies on stops
  // working. A restore point is made first so they can be put back.
  const SAFE_NEWPC = new Set(['advertisingid', 'tailored', 'feedback', 'startsuggestions', 'lockscreen', 'settingssuggest', 'tips', 'silentapps', 'explorerads']);
  // On for the whole New PC job, whether its Privacy step is open, done or
  // skipped, so the wider "recommended" set is never pre-ticked on a new PC.
  function presetOn() {
    const J = window.TMJobs;
    return !!(J && J.presetFor && J.presetFor('privacy', { anyState: true }) === 'newpc');
  }
  function wantTick(it, preset) { return it.state === 'exposed' && (preset ? SAFE_NEWPC.has(it.id) : !!it.rec); }

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg) { const t = $('#toast'); if (!t) return; t.textContent = msg; t.classList.add('toast--show'); setTimeout(() => t.classList.remove('toast--show'), 3200); }

  function scan() {
    if (busy) { toast('Busy — wait for the current job.'); return Promise.resolve(); }
    els.status.hidden = false; els.list.hidden = true; els.tools.hidden = true; els.applyRow.hidden = true;
    return ((window.TMPrefetch && window.TMPrefetch.take('privacy')) || window.privacy.scan()).then((res) => {
      els.status.hidden = true;
      const d = (res && res.data) || {};
      if (!res || !res.ok || d.ok !== true) {
        items = []; // drop any previous scan so the exposedOnly toggle can't repaint stale results over the error
        els.summary.hidden = false; els.summary.className = 'info-line'; els.summary.textContent = (res && res.error) || 'Scan failed. Run TM Toolset as administrator and try again.';
        return;
      }
      items = d.items || [];
      render();
      if (window.TMJobs && !skipScanNote) {
        const n = items.filter((i) => i.state === 'exposed').length;
        window.TMJobs.signal('privacy', { text: n ? n + ' not private yet' : 'All private', kind: n ? 'warn' : 'ok', done: false });
      }
      skipScanNote = false;
    }).catch((e) => { items = []; els.status.hidden = true; els.summary.hidden = false; els.summary.className = 'info-line'; els.summary.textContent = 'Scan failed: ' + ((e && e.message) || e); });
  }

  // The one privacy rating, shared with the customer report. It is scored
  // against the settings the shop recommends for this job: on a New PC job the
  // safe set it pre-ticks, otherwise the scan's recommended items. Settings it
  // deliberately leaves alone (rec: false) do not count against the PC, so a
  // correctly set-up PC is not marked down. pct is null when nothing
  // recommended could be read: there is nothing to rate.
  //   90+ Excellent, 75+ Good, 50+ Fair, below that Needs attention.
  function rate(list, opts) {
    const all = (Array.isArray(list) ? list : []).filter((i) => i && i.state !== 'na');
    const newpc = opts && typeof opts.newpc === 'boolean' ? opts.newpc : presetOn();
    // A list with no recommendation marks at all (older scan output) is rated
    // on every applicable setting, as before.
    const marked = all.some((i) => typeof i.rec === 'boolean');
    const recd = !marked ? all : all.filter((i) => (newpc ? SAFE_NEWPC.has(i.id) : !!i.rec));
    const priv = recd.filter((i) => i.state === 'private').length;
    const pct = recd.length ? Math.round((priv / recd.length) * 100) : null;
    const rating = pct == null ? 'Could not be read' : pct >= 90 ? 'Excellent' : pct >= 75 ? 'Good' : pct >= 50 ? 'Fair' : 'Needs attention';
    const cls = pct == null ? 'warn' : pct >= 90 ? 'good' : pct >= 50 ? 'warn' : 'bad';
    return { pct, rating, cls, priv, total: recd.length, allPriv: all.filter((i) => i.state === 'private').length, allTotal: all.length, basis: newpc ? 'newpc' : 'recommended' };
  }
  function scoreOf(list) { return rate(list); }
  // Settings applied from this tab in this session (counts only).
  window.TMPrivacy = { rate, appliedCount: () => lastApplied.length };

  function stateChip(state) {
    if (state === 'private') return el('span', 'db-tag pv-chip--ok', 'Private');
    if (state === 'na') return el('span', 'db-tag', 'Not applicable');
    return el('span', 'db-tag db-tag--bloat', 'Exposed');
  }

  function render() {
    els.list.hidden = false; els.tools.hidden = false; els.applyRow.hidden = false;
    els.list.innerHTML = '';
    const exposedOnly = els.exposedOnly.checked;
    const exposed = items.filter((i) => i.state === 'exposed').length;
    const preset = presetOn();
    presetShown = preset;
    const safeN = preset ? items.filter((i) => wantTick(i, true)).length : 0;
    if (els.preset) {
      els.preset.hidden = !preset;
      if (preset && els.restore) els.restore.checked = true;
    }
    els.summary.hidden = false;
    els.summary.textContent = '';
    const sc = scoreOf(items);
    if (sc.pct == null) {
      // Nothing applicable was read — don't paint a green 100% "Excellent / all
      // done", which would imply a perfect privacy posture when nothing was measured.
      els.summary.className = 'info-line';
      els.summary.appendChild(el('span', 'muted', 'No recommended privacy settings were read on this PC — nothing to rate. Re-run as administrator if this looks wrong.'));
      els.count.textContent = items.length ? items.length + ' settings (none applicable)' : '';
    } else {
      els.summary.className = 'info-line pv-scoreline';
      const badge = sc.pct >= 90 ? 'pv-score--ok' : sc.pct >= 50 ? 'pv-score--warn' : 'pv-score--bad';
      els.summary.appendChild(el('span', 'pv-score ' + badge, sc.pct + '%'));
      const lbl = el('span', 'pv-score__lbl');
      lbl.appendChild(el('strong', null, 'Privacy rating: ' + sc.rating));
      lbl.appendChild(el('span', 'muted', '  ·  ' + sc.priv + ' of ' + sc.total + ' recommended settings private' + (sc.allTotal !== sc.total ? ' (' + sc.allPriv + ' of ' + sc.allTotal + ' in all)' : '') + (exposed ? '  ·  ' + exposed + ' to review (' + (!preset ? 'recommended pre-ticked' : safeN ? 'safe choices pre-ticked' : 'nothing pre-ticked') + ')' : ' — all done')));
      if (!exposed && window.TMIcon) { const ok = el('span', 'pv-done'); ok.appendChild(window.TMIcon('checkCircle', 'tm-ico--sm')); lbl.appendChild(ok); }
      els.summary.appendChild(lbl);
      // Count applicable settings (matching the summary denominator), not raw item
      // count — otherwise the header and the rating line disagree on the total.
      els.count.textContent = sc.allTotal + ' settings · ' + exposed + ' not private';
    }

    const cats = [], byCat = {};
    for (const it of items) { if (!byCat[it.cat]) { byCat[it.cat] = []; cats.push(it.cat); } byCat[it.cat].push(it); }
    for (const cat of cats) {
      const group = byCat[cat].filter((i) => !exposedOnly || i.state === 'exposed');
      if (!group.length) continue;
      els.list.appendChild(el('div', 'pv-cat', cat));
      for (const it of group) {
        const row = el('label', 'db-row' + (it.warn ? ' pv-row--warn' : ''));
        const cb = el('input'); cb.type = 'checkbox'; cb.dataset.id = it.id;
        if (it.state === 'na') cb.disabled = true;
        else if (wantTick(it, preset)) cb.checked = true;
        cb.addEventListener('change', updateApply);
        row.appendChild(cb);
        const info = el('div', 'db-row__info');
        const title = el('div', 'db-row__name', it.name);
        title.appendChild(stateChip(it.state));
        if (it.rec) title.appendChild(el('span', 'db-tag', 'Recommended'));
        if (preset && SAFE_NEWPC.has(it.id)) title.appendChild(el('span', 'db-tag db-tag--safe', 'Safe choice'));
        if (it.warn) title.appendChild(el('span', 'db-tag pv-chip--warn', '⚠ Check first'));
        info.appendChild(title);
        info.appendChild(el('div', 'db-row__meta muted', it.desc));
        if (it.warn) info.appendChild(el('div', 'pv-warn', '⚠ ' + it.warn));
        row.appendChild(info);
        els.list.appendChild(row);
      }
    }
    els.syncro.hidden = !(lastApplied && lastApplied.length);
    updateApply();
  }

  function selected() { return Array.from(els.list.querySelectorAll('input[type=checkbox]:checked')).map((c) => c.dataset.id); }
  function updateApply() {
    const ids = selected();
    const n = ids.length;
    els.apply.disabled = n === 0; els.apply.textContent = n ? ('Apply selected (' + n + ')') : 'Apply selected';
    presetNote(ids);
  }
  // The New PC notice always describes the ticks as they are now.
  function presetNote(ids) {
    if (!els.preset || els.preset.hidden) return;
    const safeLeft = items.filter((i) => wantTick(i, true)).length;
    const outside = ids.filter((id) => !SAFE_NEWPC.has(id)).length;
    const n = ids.length;
    let lead;
    if (!n) lead = safeLeft ? 'nothing is ticked.' : 'the safe choices are already applied.';
    else if (outside) lead = n + ' ticked, ' + outside + ' of them outside the safe choices.';
    else lead = 'only safe choices are ticked (' + n + ').';
    els.preset.textContent = '';
    els.preset.appendChild(el('strong', null, 'New PC setup: ' + lead));
    els.preset.appendChild(document.createTextNode(' The safe choices turn off adverts, suggestions and tips for this Windows user. None is a policy or a service, and a restore point is made first so they can be put back. Anything else is yours to tick.'));
  }

  async function apply() {
    if (busy) return;
    const ids = selected();
    if (!ids.length) { toast('Tick the settings to apply.'); return; }
    const restore = els.restore.checked;
    if (!await window.tmConfirm('Apply ' + ids.length + ' privacy setting(s) to this PC?' +
      (restore ? '\n\nA System Restore point will be created first.' : '\n\nNo restore point will be created.') +
      '\n\nPer-user settings apply to signed-in Windows users. Some changes take effect after sign-out or restart.')) return;
    busy = true; els.apply.disabled = true; els.scan.disabled = true;
    els.runner.hidden = false; els.log.textContent = ''; els.state.textContent = 'Working…'; els.state.className = 'repairs-state repairs-state--run';
    try {
      const res = await window.privacy.apply({ ids: ids, restorePoint: restore });
      const d = (res && res.data) || {};
      if (res && res.ok && d.ok) {
        const ap = (d.applied || []).length, fa = (d.failed || []).length;
        appendLog((d.restorePoint ? 'Restore point created.\n' : (restore ? 'Restore point could not be created — continued without it.\n' : '')) +
          'Applied ' + ap + ' setting(s)' + (fa ? (', ' + fa + ' failed') : '') + '.');
        els.state.textContent = fa ? ('Done — ' + ap + ' applied, ' + fa + ' failed') : ('Done — ' + ap + ' applied');
        els.state.className = 'repairs-state ' + (fa ? 'repairs-state--warn' : 'repairs-state--good');
        lastApplied = (d.applied || []).slice(); lastRestore = !!d.restorePoint;
        try { if (window.TMJobRecord) window.TMJobRecord.change('privacy', { applied: lastApplied.map((id) => { const it = items.find((x) => x.id === id); return { id: String(id), name: it ? it.name : '' }; }), failed: fa, restorePoint: lastRestore }); } catch { /* ignore */ }
        if (window.TMJobs) {
          // Ticks the step only when everything chosen was applied.
          window.TMJobs.signal('privacy', { text: fa ? ap + ' applied, ' + fa + ' failed' : ap + ' applied', kind: fa ? 'warn' : 'ok', done: !fa && ap > 0 });
          skipScanNote = true;
        }
      } else {
        appendLog('[failed] ' + ((d && d.error) || (res && res.error) || 'error'));
        els.state.textContent = 'Failed'; els.state.className = 'repairs-state repairs-state--warn';
      }
    } catch (e) {
      appendLog('[failed] ' + ((e && e.message) || e)); els.state.textContent = 'Failed'; els.state.className = 'repairs-state repairs-state--warn';
    }
    busy = false; els.scan.disabled = false; els.apply.disabled = false;
    scan(); // refresh the Private/Exposed states (updateApply() recomputes once a scan succeeds; if it fails, Apply stays usable rather than stuck disabled)
  }
  function appendLog(l) { els.log.textContent += String(l).replace(/\s+$/, '') + '\n'; els.log.scrollTop = els.log.scrollHeight; }

  function postSyncro() {
    const e = window.tmEsc || ((s) => s);
    const names = lastApplied.map((id) => { const it = items.find((x) => x.id === id); return it ? it.name : id; });
    const out = ['<p><strong>TM Toolset &mdash; Privacy &amp; telemetry hardening</strong><br>' + e(new Date().toLocaleString('en-GB')) + '</p>'];
    if (lastRestore) out.push('<p>A System Restore point was created first.</p>');
    out.push('<p>' + names.length + ' setting(s) hardened:</p><ul>');
    for (const n of names) out.push('<li>' + e(n) + '</li>');
    out.push('</ul><p><em>Generated by TM Toolset &middot; Technical Merritt</em></p>');
    if (window.tmSyncroPost) window.tmSyncroPost(els.syncro, 'TM Toolset — Privacy hardening', out.join('\n'));
    else toast('Syncro posting isn’t available in this build.');
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.scan = $('#pvScan'); els.status = $('#pvStatus'); els.summary = $('#pvSummary'); els.tools = $('#pvTools');
    els.list = $('#pvList'); els.applyRow = $('#pvApplyRow'); els.apply = $('#pvApply'); els.restore = $('#pvRestore');
    els.exposedOnly = $('#pvExposedOnly'); els.selRec = $('#pvSelRec'); els.selNone = $('#pvSelNone'); els.count = $('#pvCount');
    els.runner = $('#pvRunner'); els.state = $('#pvState'); els.log = $('#pvLog'); els.syncro = $('#pvSyncro');
    if (!els.list) return;
    els.preset = el('div', 'db-preset db-preset--text'); els.preset.hidden = true; els.preset.setAttribute('role', 'status');
    els.list.parentNode.insertBefore(els.preset, els.list);
    els.scan.addEventListener('click', scan);
    els.apply.addEventListener('click', apply);
    els.exposedOnly.addEventListener('change', () => { if (items.length) render(); });
    els.selRec.addEventListener('click', () => { items.forEach((it) => { const cb = els.list.querySelector('input[data-id="' + it.id + '"]'); if (cb && !cb.disabled) cb.checked = !!(it.rec && it.state === 'exposed'); }); updateApply(); });
    els.selNone.addEventListener('click', () => { els.list.querySelectorAll('input[type=checkbox]').forEach((c) => { c.checked = false; }); updateApply(); });
    els.syncro.addEventListener('click', postSyncro);
    if (window.privacy && window.privacy.onProgress) window.privacy.onProgress((m) => { if (busy) appendLog(m); });
    const tab = document.querySelector('.tab[data-tab="privacy"]');
    if (tab) tab.addEventListener('click', () => {
      if (!loadedOnce) { loadedOnce = true; scan(); return; }
      // Scanned before the job was chosen (or the job changed): show the right ticks.
      if (!busy && items.length && presetShown !== presetOn()) render();
    });
  });
})();
