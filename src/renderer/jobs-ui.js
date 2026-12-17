'use strict';

// Guided jobs: "What's the job?" on the Overview, the step list, and the slim
// job bar that follows the technician through the tools.
//
// - The job belongs to the PC the stick is plugged into (main keys it by the
//   machine id). Only step ticks, times and short results are stored.
// - Nothing here runs a tool. A step opens a tab; tools report back with
//   TMJobs.signal(key, { text, kind, done }) when their own work finishes.
// - Tools can ask TMJobs.presetFor('debloat') to learn whether they were opened
//   from a job that wants safe choices pre-ticked.
(function () {
  const D = window.TMJobsData;
  const els = {};
  let entry = null;        // what main has stored for this PC (or null)
  let planned = null;      // D.plan(...) for the active job
  let facts = {};          // things the app worked out itself, e.g. { laptop: true }, or the intake checklist said ({ data: true })
  let intakeBackup = false; // the intake checklist says a backup is required before work (the report warns if the backup step was not done)
  let ready = false;       // first load finished
  let saveTimer = null;
  let pickerOpen = false;
  let stale = 0;           // when an old job was last touched; set until the technician says "carry on"
  let target = '';         // the step last opened from the list or the bar
  let barSig = '';         // what the bar is showing, so it is only rebuilt when that changes
  const seen = {};         // results tools have reported since the app opened on this PC
  // "Carry on the data job here": the other PC's name, for this session only
  // (drawn from the NAS, never saved on the stick).
  let carried = null;      // { pc }
  const carryChecked = new Map(); // ticket number -> the NAS row offered, or null
  const carryHidden = new Set();  // ticket numbers "Not now" was pressed for
  let carryBusy = false;
  const STALE_MS = 12 * 3600 * 1000;

  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }
  function icon(name, cls) {
    const s = el('span', cls || 'job-ico');
    // Fixed strings from jobs-data.js, never data.
    s.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + (D.ICONS[name] || '') + '</svg>';
    return s;
  }
  function toast(msg, kind) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, 3600);
  }
  function ticket() { return (window.activeTicket && window.activeTicket.get && window.activeTicket.get()) || null; }
  function hhmm(ms) { try { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } }
  function sameDay(a, b) { const x = new Date(a), y = new Date(b); return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate(); }
  // Always day-then-month ("3 Dec"), whatever the PC's region is set to.
  function dayStr(ms) { try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch { return ''; } }
  // "14:05" for today, "3 Dec 14:05" for any other day, so an old tick is never
  // mistaken for today's work.
  function whenStr(ms) { return sameDay(ms, Date.now()) ? hhmm(ms) : (dayStr(ms) + ' ' + hhmm(ms)).trim(); }

  // ---------- state ----------
  function answers() {
    const a = Object.assign({}, facts, (entry && entry.opts) || {});
    const job = entry && entry.job && D.JOBS.find((j) => j.id === entry.job);
    if (job) {
      // Questions this job asks default to the careful answer until changed.
      if (job.asks.includes('data') && typeof a.data !== 'boolean') a.data = true;
      if (job.asks.includes('managed') && typeof a.managed !== 'boolean') a.managed = false;
      if (job.asks.includes('move') && typeof a.move !== 'boolean') a.move = false;
    }
    return a;
  }
  function replan() { planned = (entry && entry.job) ? D.plan(entry.job, answers()) : null; }

  function stepState(step) {
    const s = (entry && entry.steps && entry.steps[step.id]) || null;
    if (step.live === 'ticket') {
      // Follows the ticket box in the top bar. With no ticket it can only be
      // skipped (a walk-in with nothing booked in), never ticked by hand.
      const t = ticket();
      if (t) return { st: 'done', note: 'Ticket #' + t.number, kind: 'ok', live: true };
      return { st: s && s.st === 'skip' ? 'skip' : '', note: '', kind: '', live: true };
    }
    return s ? { st: s.st || '', note: s.note || '', kind: s.kind || '', at: s.at } : { st: '', note: '', kind: '' };
  }
  function isOpen(step) { return !stepState(step).st; }
  function counts() {
    const steps = planned ? planned.steps : [];
    const closed = steps.filter((s) => !isOpen(s)).length;
    return { total: steps.length, closed, done: steps.filter((s) => stepState(s).st === 'done').length };
  }

  // Which panels are showing right now (Storage shows a hub and a sub-panel).
  function visibleTabs() {
    const out = new Set();
    document.querySelectorAll('#appMain > .panel, #appMain .panel').forEach((p) => { if (!p.hidden && p.id && p.id.indexOf('panel-') === 0) out.add(p.id.slice(6)); });
    return out;
  }
  function stepTab(step) { return (step.go && step.go.tab) || ''; }
  // The step the bar talks about: an unfinished step for the tool on screen if
  // there is one, otherwise the first unfinished step in the list.
  function currentStep() {
    if (!planned) return null;
    const open = planned.steps.filter(isOpen);
    if (!open.length) return null;
    const vis = visibleTabs();
    const on = (s) => stepTab(s) && vis.has(stepTab(s));
    // Two open steps can share a tool (Intake and Final checks): the one that
    // was opened wins, so the bar never ticks a different step.
    const asked = target && open.find((s) => s.id === target && on(s));
    return asked || open.find(on) || open[0];
  }
  function nextAfter(step) {
    if (!planned || !step) return null;
    const i = planned.steps.indexOf(step);
    return planned.steps.slice(i + 1).find(isOpen) || planned.steps.find((s) => s !== step && isOpen(s)) || null;
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }
  async function saveNow() {
    clearTimeout(saveTimer); saveTimer = null;
    if (!entry || !(window.jobs && window.jobs.save)) return;
    try {
      const res = await window.jobs.save({ data: entry });
      if (!res || !res.ok) toast((res && res.error) || 'The job could not be saved on the USB stick.', 'error');
    } catch (e) { toast('The job could not be saved: ' + ((e && e.message) || e), 'error'); }
    jobRecord('onSave');
  }
  // The customer report's job record (job-record.js). Never lets it throw here.
  function jobRecord(fn, ...args) {
    try { const R = window.TMJobRecord; if (R && typeof R[fn] === 'function') return R[fn](...args); } catch { /* ignore */ }
    return undefined;
  }

  function setStep(step, st, extra) {
    if (!entry || !entry.job) return;
    if (step.live && st === 'done') return;
    stale = 0;
    entry.steps = entry.steps || {};
    const cur = entry.steps[step.id] || {};
    const next = { st: st, at: Date.now() };
    const note = extra && extra.note != null ? extra.note : cur.note;
    const kind = extra && extra.kind != null ? extra.kind : cur.kind;
    if (note) next.note = String(note).slice(0, 48);
    if (kind) next.kind = kind;
    if (!next.st && !next.note) delete entry.steps[step.id]; else entry.steps[step.id] = next;
    scheduleSave();
    render();
  }

  // ---------- navigation ----------
  const STORAGE_SUB = { drives: 'health', disktools: 'disktools', backup: 'backup' };
  function clickSub(tab, sub) {
    if (!sub) return;
    setTimeout(() => { const sb = document.querySelector('#panel-' + tab + ' [' + sub[0] + '="' + sub[1] + '"]'); if (sb) sb.click(); }, 40);
  }
  function openTab(tab, sub) {
    if (tab === 'devices') {
      const b = document.querySelector('.tab[data-tab="drivers"]'); if (b) b.click();
      setTimeout(() => { const d = document.querySelector('[data-dd="devices"]'); if (d) d.click(); }, 30);
      return;
    }
    if (STORAGE_SUB[tab] && window.tmStorage) {
      // Choose the part of Storage BEFORE opening it. The other way round,
      // Storage first shows whatever was open last (usually Drive Health),
      // which would load and tick the Drive health step unseen.
      window.tmStorage.show(STORAGE_SUB[tab]);
      const s = document.querySelector('.tab[data-tab="storage"]'); if (s) s.click();
      clickSub(tab, sub);
      return;
    }
    const b = document.querySelector('.tab[data-tab="' + tab + '"]'); if (b) b.click();
    clickSub(tab, sub);
  }
  function focusTicket() {
    const i = document.getElementById('ticketInput');
    if (i && !i.closest('[hidden]')) { i.focus(); return true; }
    return false;
  }
  function go(step) {
    const g = step.go;
    if (!g) return;
    target = step.id;
    if (g.focus === 'ticket') {
      if (ticket()) toast('Ticket #' + ticket().number + ' is already chosen. Clear it in the top bar to pick another.');
      else if (!focusTicket()) toast('Type the ticket number in the box at the top.');
      return;
    }
    if (g.needs === 'ticket' && !ticket()) { toast('Pick the ticket first, in the box at the top.', 'error'); focusTicket(); return; }
    if (g.token) {
      if (window.sys && window.sys.open) Promise.resolve(window.sys.open(g.token)).catch(() => toast('That Windows page could not be opened.', 'error'));
      return;
    }
    if (g.click) { const b = document.querySelector(g.click); if (b && !b.closest('[hidden]')) b.click(); else toast('Pick the ticket first, in the box at the top.', 'error'); return; }
    if (g.tab === 'overview') {
      openTab('overview');
      const grid = document.getElementById('overviewGrid');
      if (grid) { grid.scrollIntoView({ block: 'start' }); const t = grid.querySelector('[tabindex]'); if (t) t.focus(); }
      return;
    }
    if (g.tab) openTab(g.tab, g.sub);
  }
  function openLabel(step) { return step.open || 'Open'; }
  // After "Done, next step": move to the next tool, but never START anything.
  // A step that opens a Windows page or begins an install waits for its own
  // button in the bar.
  function advance(next) {
    if (!next) { openTab('overview'); return; }
    if (next.go && next.go.tab) go(next);
  }

  // ---------- job lifecycle ----------
  async function start(jobId, opts) {
    const job = D.JOBS.find((j) => j.id === jobId);
    if (!job) return false;
    // The job already running: keep its ticks and just close the picker.
    if (!opts && entry && entry.job === jobId && !stale) { pickerOpen = false; render(); const t = document.getElementById('jobPlanTitle'); if (t) t.focus(); return false; }
    if (entry && entry.job && (entry.job !== jobId || opts) && !stale && counts().closed > 0) {
      const ok = window.tmConfirm ? await window.tmConfirm('Start “' + job.name + '” instead?\n\nThe ticks on the current job will be cleared.') : true;
      if (!ok) return false;
    }
    entry = { job: jobId, opts: Object.assign({}, opts || {}), steps: {}, startedAt: Date.now() };
    if (!opts) carried = null;
    pickerOpen = false; stale = 0; target = '';
    replan();
    // Checks that already ran since the app opened here show their result
    // straight away. Only the Overview's quick checks count as done; every
    // other step still has to be opened and looked at.
    for (const k of Object.keys(seen)) apply(k, Object.assign({}, seen[k], { done: k === 'overview' && seen[k].done !== false }));
    await saveNow();
    jobRecord('onStart', active());
    render();
    const h = document.getElementById('jobPlanTitle'); if (h) h.focus();
    return true;
  }

  // ---------- carry on the data job on the new PC ----------
  // A ticket is loaded on a PC with no job, and the NAS holds a complete file
  // backup for that ticket from a different PC: offer to carry on here. The
  // other PC's own step list is never read or changed.
  function carryWanted() {
    const t = ticket();
    if (!ready || !t || !t.number || customerView()) return null;
    if (entry && entry.job && !pickerOpen) return null;
    if (carryHidden.has(String(t.number))) return null;
    return String(t.number);
  }
  async function carryCheck() {
    const number = carryWanted();
    if (!number) { renderCarry(); return; }
    if (!carryChecked.has(number) && !carryBusy && window.backup && window.backup.navStoredFor) {
      carryBusy = true;
      let row = null;
      try {
        const res = await window.backup.navStoredFor({ ticketNumber: number });
        const d = res && res.ok ? res.data : null;
        if (d && d.configured && d.reachable) {
          const here = String(d.thisPc || '').toUpperCase();
          const rows = (d.rows || []).filter((r) => r.kind === 'Files' && r.complete && r.hasManifest && here && String(r.pc).toUpperCase() !== here);
          rows.sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
          row = rows[0] || null;
        }
      } catch { row = null; }
      carryBusy = false;
      carryChecked.set(number, row);
    }
    renderCarry();
  }
  function carryDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? Number(m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + m[1] : '';
  }
  function renderCarry() {
    const old = document.getElementById('jobCarry');
    const number = carryWanted();
    const row = number ? carryChecked.get(number) : null;
    if (!row) { if (old) old.remove(); return; }
    if (old && old.dataset.ticket === number) return;
    if (old) old.remove();
    const topbar = document.querySelector('.topbar');
    if (!topbar) return;
    const bar = el('div', 'ticketwarn job-carry');
    bar.id = 'jobCarry';
    bar.dataset.ticket = number;
    bar.setAttribute('role', 'status');
    const msg = el('span', 'ticketwarn__msg');
    msg.appendChild(el('strong', null, 'Ticket #' + number + ' has a file backup of ' + row.pc + ' on the NAS'));
    const runs = Number(row.runCount) || 1;
    msg.appendChild(document.createTextNode(' (' + carryDay(row.takenAt) + ', ' + runs + (runs === 1 ? ' run' : ' runs') + ', complete). Moving those files to this PC?'));
    const go = btn('btn btn--sm btn--primary', 'Carry on the data job here');
    go.id = 'jobCarryGo';
    go.addEventListener('click', () => carryStart(row, number));
    const later = btn('btn btn--sm btn--ghost', 'Not now');
    later.id = 'jobCarryLater';
    later.addEventListener('click', () => { carryHidden.add(number); renderCarry(); });
    bar.append(msg, go, later);
    const nudge = document.getElementById('bkNudge');
    (nudge || topbar).insertAdjacentElement('afterend', bar);
  }
  async function carryStart(row, number) {
    const started = await start('data', { dest: true });
    if (!started || !entry || entry.job !== 'data') return;
    carryHidden.add(number);
    carried = { pc: String(row.pc || '') };
    const runs = Number(row.runCount) || 1;
    entry.steps = entry.steps || {};
    entry.steps.copy = { st: 'done', at: Date.now(), note: cleanNote('Complete, ' + runs + (runs === 1 ? ' run' : ' runs')), kind: 'ok' };
    scheduleSave(); render();
    // Count the backup on the NAS against its manifest for the second step.
    if (!(window.backup && window.backup.navCount)) return;
    try {
      const res = await window.backup.navCount({ id: row.id });
      const c = res && res.ok ? res.data : null;
      if (!c || !entry || entry.job !== 'data') return;
      if (c.matched) signal('bkcheck', { text: Number(c.files || 0).toLocaleString('en-GB') + ' files match', kind: 'ok' });
      else {
        const short = (c.items || []).filter((x) => x.manifest != null && (x.nas == null || x.nas < x.manifest)).length;
        signal('bkcheck', { text: short + (short === 1 ? ' folder' : ' folders') + ' not all there', kind: 'warn', done: false });
      }
    } catch { /* ticked by hand */ }
  }

  async function noJob() {
    entry = { job: null, dismissed: true, opts: {}, steps: {} };
    planned = null; pickerOpen = false; stale = 0; target = '';
    await saveNow();
    render();
  }
  // An old job found on this PC: forget it and ask what the job is today.
  async function startAgain() {
    clearTimeout(saveTimer); saveTimer = null;
    entry = null; planned = null; pickerOpen = false; stale = 0; target = '';
    let ok = false;
    try { const res = (window.jobs && window.jobs.clear) ? await window.jobs.clear() : null; ok = !!(res && res.ok); } catch { ok = false; }
    render();
    if (!ok) toast('The old step list could not be removed from the USB stick.', 'error');
    const t = document.getElementById('jobPickTitle'); if (t) t.focus();
  }
  function carryOn() {
    stale = 0;
    jobRecord('onResume', active());
    render();
    const t = document.getElementById('jobPlanTitle'); if (t) t.focus();
  }
  // Steps other than the report itself: the report is made after Finish.
  function workSteps() { return planned ? planned.steps.filter((s) => s.id !== 'report') : []; }
  function customerView() { const p = document.getElementById('panel-pcbuilder'); return !!(p && !p.hidden && p.getAttribute('data-view') === 'customer'); }
  let finishing = false;
  async function finish() {
    if (!entry || !entry.job || finishing) return;
    const left = workSteps().filter(isOpen).length;
    if (left > 0) {
      const ok = window.tmConfirm ? await window.tmConfirm('Finish this job with ' + left + ' step' + (left === 1 ? '' : 's') + ' not done?\n\nThe app checks the PC again (about a minute) and opens the customer report. The step list for this PC is then cleared; the job record stays with the ticket.') : true;
      if (!ok) return;
    }
    if (!entry || !entry.job || finishing) return;
    finishing = true;
    try {
      // The job record takes its final ticks before they are cleared. If it
      // cannot be saved, the step list stays so nothing is lost.
      let r = { ok: true, kept: false, ticket: null };
      if (window.TMJobRecord && window.TMJobRecord.finalise) {
        r = await Promise.race([
          Promise.resolve(jobRecord('finalise', forReport())).catch(() => null),
          new Promise((res) => setTimeout(() => res(null), 20000)),
        ]) || { ok: false, error: '' };
      }
      if (r.ok === false && !r.refused) {
        toast('The job record could not be saved on the USB stick, so the step list was kept. Check the stick is plugged in, then press Finish again.', 'error');
        return;
      }
      // Finished: forget this PC on the stick. The question is not asked again
      // until the app is next opened here, when it is most likely a new job.
      clearTimeout(saveTimer); saveTimer = null;
      entry = { job: null, dismissed: true, opts: {}, steps: {} };
      planned = null; pickerOpen = false; stale = 0; target = '';
      let ok = false;
      try { const res = (window.jobs && window.jobs.clear) ? await window.jobs.clear() : null; ok = !!(res && res.ok); } catch { ok = false; }
      render();
      if (!customerView()) {
        if (!ok) toast('Job finished, but the step list could not be removed from the USB stick.', 'error');
        else if (r.kept) toast('Job finished. Checking the PC again for the report…');
        else if (r.refused) toast('Job finished. ' + (r.error || '') + ' The report uses this session’s record instead.', 'error');
        else toast('Job finished. No ticket was loaded, so the job record is kept only until the app closes. Checking the PC again for the report…');
      }
      // The report checks the PC again and opens itself (after Customer view is closed).
      try { if (window.TMReport && window.TMReport.finishJob) window.TMReport.finishJob({ ticket: r.ticket || null }); } catch { /* the report can still be built by hand */ }
    } finally { finishing = false; }
  }
  function setAnswer(key, val) {
    if (!entry || !entry.job) return;
    entry.opts = entry.opts || {};
    entry.opts[key] = val;
    replan(); scheduleSave(); render();
  }

  // The job summary is no longer posted from here: the customer report posts
  // the technician copy (with the intake backup warning) to the ticket.

  // ---------- rendering: picker ----------
  function cardMeta(job) {
    const n = D.plan(job.id, { laptop: true, managed: true, data: true, move: true }).steps.length;
    // The most the job can have; a desktop or a one-off customer gets fewer.
    return 'Up to ' + n + ' steps' + (job.mins ? ' · about ' + job.mins + ' min' : '');
  }
  function renderPicker(host) {
    const head = el('div', 'job-pick__head');
    if (entry && entry.job && !stale) {
      const cj = D.JOBS.find((j) => j.id === entry.job);
      const back = btn('btn btn--sm btn--ghost', '← Back to ' + (cj ? cj.name : 'the job'));
      back.dataset.fkey = 'pick:back';
      back.addEventListener('click', () => { pickerOpen = false; render(); const t = document.getElementById('jobPlanTitle'); if (t) t.focus(); });
      head.appendChild(back);
    }
    const h = el('h2', 'job-pick__title', 'What’s the job?'); h.id = 'jobPickTitle'; h.tabIndex = -1;
    head.appendChild(h);
    // With a job under way the Back button above returns to it; otherwise offer "no job".
    if (!(entry && entry.job && !stale)) {
      const skip = btn('job-link', (entry && entry.job) ? 'Keep the current job' : 'No job, just show me the tools');
      skip.dataset.fkey = 'pick:skip';
      skip.addEventListener('click', () => { if (entry && entry.job) { pickerOpen = false; render(); const t = document.getElementById('jobPlanTitle'); if (t) t.focus(); } else noJob(); });
      head.appendChild(skip);
    }
    host.appendChild(head);
    host.appendChild(el('p', 'muted job-pick__sub', 'Pick one and the app lines up the right tools in the right order for this PC. You can skip any step.'));
    const grid = el('div', 'job-cards');
    for (const job of D.JOBS) {
      const on = !!(entry && entry.job === job.id && !stale);
      const c = btn('job-card' + (on ? ' job-card--on' : ''));
      c.dataset.fkey = 'card:' + job.id;
      if (on) c.setAttribute('aria-current', 'true');
      c.appendChild(icon(job.ico, 'job-card__ico'));
      c.appendChild(el('span', 'job-card__name', job.name));
      c.appendChild(el('span', 'job-card__blurb', job.blurb));
      c.appendChild(el('span', 'job-card__meta', (on ? 'Current job · ' : '') + cardMeta(job)));
      c.addEventListener('click', () => start(job.id));
      grid.appendChild(c);
    }
    host.appendChild(grid);
  }

  // ---------- rendering: step list ----------
  function answerChip(key) {
    const def = D.ASKS[key];
    // The plan's own answers, which include the ones a job fixes (a
    // Maintenance visit is always a managed client).
    const val = planned.answers[key];
    const fixed = planned.job.fixed && typeof planned.job.fixed[key] === 'boolean';
    const text = typeof val === 'boolean' ? (val ? def.yes : def.no) : 'Not sure';
    const chip = fixed ? el('span', 'job-opt') : btn('job-opt job-opt--btn');
    chip.appendChild(document.createTextNode(def.label + ': '));
    chip.appendChild(el('strong', null, text));
    if (key === 'laptop' && typeof facts.laptop === 'boolean' && !(entry.opts && typeof entry.opts.laptop === 'boolean')) chip.appendChild(document.createTextNode(' (detected)'));
    if (key === 'data' && !fixed && typeof facts.data === 'boolean' && !(entry.opts && typeof entry.opts.data === 'boolean')) chip.appendChild(document.createTextNode(' (from intake)'));
    if (!fixed) {
      chip.dataset.fkey = 'opt:' + key;
      chip.title = 'Change';
      chip.setAttribute('aria-label', def.label + ': ' + text + '. Press to change.');
      chip.addEventListener('click', () => setAnswer(key, !(val === true)));
    }
    return chip;
  }
  function stepRow(step, n, cur) {
    const st = stepState(step);
    const li = el('li', 'job-step' + (st.st === 'done' ? ' job-step--done' : '') + (st.st === 'skip' ? ' job-step--skip' : '') + (step === cur ? ' job-step--now' : ''));
    if (step === cur) li.setAttribute('aria-current', 'step');

    // Status button: tick or untick by hand (the ticket step follows the top bar).
    const dot = btn('job-dot' + (st.st === 'done' ? ' job-dot--done' : ''));
    if (st.st === 'done') { dot.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'; }
    else dot.textContent = st.st === 'skip' ? '–' : String(n);
    dot.setAttribute('aria-pressed', String(st.st === 'done'));
    dot.setAttribute('aria-label', step.title + (st.st === 'done' ? ': done. Press to untick.' : ': not done. Press to tick.'));
    if (step.live) { dot.disabled = true; dot.removeAttribute('aria-pressed'); dot.setAttribute('aria-label', step.title + (st.st === 'done' ? ': done' : st.st === 'skip' ? ': skipped' : ': not done')); }
    else dot.addEventListener('click', () => setStep(step, st.st === 'done' ? '' : 'done'));
    dot.dataset.fkey = step.id + ':dot';
    li.appendChild(dot);

    const text = el('div', 'job-step__text');
    const title = el('div', 'job-step__title', step.title);
    const WHEN_TAGS = { laptop: 'Laptop', managed: 'Managed clients', data: 'Their files', move: 'Files from another PC' };
    if (step.when && WHEN_TAGS[step.when]) title.appendChild(el('span', 'job-tag', WHEN_TAGS[step.when]));
    if (step.optional) title.appendChild(el('span', 'job-tag', 'Optional'));
    text.appendChild(title);
    // Carried on from the old PC: say where the copy was made (this session only).
    const why = (step.id === 'copy' && carried && planned.answers.dest === true && carried.pc) ? 'Done on ' + carried.pc + '. Ticked from the backup’s manifest on the NAS.' : step.why;
    text.appendChild(el('div', 'job-step__why', why));
    li.appendChild(text);

    const res = el('div', 'job-step__res' + (st.kind ? ' job-step__res--' + st.kind : ''));
    const oldTick = st.st === 'done' && st.at && !sameDay(st.at, Date.now());
    res.textContent = st.note ? st.note + (oldTick ? ' · ' + dayStr(st.at) : '') : (st.st === 'done' ? (st.at ? 'Done ' + whenStr(st.at) : 'Done') : st.st === 'skip' ? 'Skipped' : '');
    li.appendChild(res);

    const acts = el('div', 'job-step__acts');
    if (st.st !== 'done') {
      const sk = btn('job-link', st.st === 'skip' ? 'Undo skip' : 'Skip');
      sk.setAttribute('aria-label', (st.st === 'skip' ? 'Undo skip: ' : 'Skip: ') + step.title);
      sk.dataset.fkey = step.id + ':skip';
      sk.addEventListener('click', () => setStep(step, st.st === 'skip' ? '' : 'skip'));
      acts.appendChild(sk);
    }
    if (step.go) {
      const o = btn('btn btn--sm ' + (step === cur ? 'btn--primary' : 'btn--ghost'), openLabel(step));
      o.setAttribute('aria-label', openLabel(step) + ': ' + step.title);
      o.dataset.fkey = step.id + ':open';
      o.addEventListener('click', () => go(step));
      acts.appendChild(o);
    }
    li.appendChild(acts);
    return li;
  }
  function renderPlan(host) {
    const c = counts();
    const cur = currentStep();
    const head = el('div', 'job-plan__head');
    const back = btn('btn btn--sm btn--ghost', '← Back to jobs');
    back.dataset.fkey = 'plan:back';
    back.addEventListener('click', () => { pickerOpen = true; render(); const t = document.getElementById('jobPickTitle'); if (t) t.focus(); });
    head.appendChild(back);
    const h = el('h2', 'job-plan__title', planned.job.name); h.id = 'jobPlanTitle'; h.tabIndex = -1;
    head.appendChild(h);
    const opts = el('div', 'job-plan__opts');
    const keys = ['laptop'].concat(planned.job.asks || []).concat(Object.keys(planned.job.fixed || {})).filter((k, i, a) => a.indexOf(k) === i);
    // Only show a question when a step in this job depends on it.
    const whens = D.whensOf(planned.job);
    for (const k of keys) {
      if (k !== 'dest' && D.ASKS[k] && whens.has(k)) opts.appendChild(answerChip(k));
    }
    if (planned.answers.dest === true && carried && carried.pc) {
      const from = el('span', 'job-opt');
      from.appendChild(document.createTextNode('Files from '));
      from.appendChild(el('strong', null, carried.pc));
      opts.appendChild(from);
    }
    head.appendChild(opts);
    host.appendChild(head);

    if (stale) {
      // An unfinished job from an earlier visit. Nothing is posted and no
      // choices are pre-ticked until the technician says which it is.
      const note = el('div', 'db-preset'); note.setAttribute('role', 'status'); note.id = 'jobStale';
      const t = el('span', 'db-preset__text');
      t.appendChild(el('strong', null, 'This PC has a “' + planned.job.name + '” job from ' + dayStr(stale) + ' that was not finished.'));
      t.appendChild(document.createTextNode(' Carry on with it, or start again if this is a new job?'));
      const a = btn('btn btn--sm btn--primary', 'Carry on'); a.dataset.fkey = 'stale:carry'; a.addEventListener('click', carryOn);
      const b = btn('btn btn--sm btn--ghost', 'Start again'); b.dataset.fkey = 'stale:again'; b.addEventListener('click', startAgain);
      note.append(t, a, b);
      host.appendChild(note);
    }

    const prog = el('div', 'job-prog');
    prog.appendChild(el('span', 'job-prog__text', c.done + ' of ' + c.total + ' done' + (c.closed > c.done ? ', ' + (c.closed - c.done) + ' skipped' : '')));
    const bar = el('span', 'job-prog__bar'); const fill = el('i'); fill.style.width = (c.total ? Math.round((c.closed / c.total) * 100) : 0) + '%'; bar.appendChild(fill); bar.setAttribute('aria-hidden', 'true');
    prog.appendChild(bar);
    host.appendChild(prog);

    let n = 0;
    for (const g of planned.groups) {
      host.appendChild(el('h3', 'job-group', g.title));
      const ol = el('ol', 'job-steps');
      for (const s of g.steps) { n++; ol.appendChild(stepRow(s, n, cur)); }
      host.appendChild(ol);
    }

    const fin = el('div', 'job-finish');
    if (c.closed === c.total) fin.appendChild(el('span', 'job-finish__msg', 'Every step is done or skipped.'));
    else if (!workSteps().some(isOpen)) fin.appendChild(el('span', 'job-finish__msg', 'Every step is done or skipped. Finish to check the PC again and make the report.'));
    const done = btn('btn ' + (!workSteps().some(isOpen) ? 'btn--primary' : 'btn--ghost'), 'Finish and make report');
    done.dataset.fkey = 'plan:finish';
    done.addEventListener('click', finish);
    fin.append(done);
    host.appendChild(fin);
  }

  // ---------- rendering: the bar ----------
  function renderBar() {
    const bar = els.bar;
    if (!bar) return;
    const vis = visibleTabs();
    // Not while an old job is waiting for "carry on or start again".
    const show = !!(planned && entry && entry.job) && !stale && !vis.has('overview');
    const c = show ? counts() : null;
    const cur = show ? currentStep() : null;
    const nxt = cur ? nextAfter(cur) : null;
    // Tools show and hide things all the time. Only rebuild the bar when what
    // it says would change, so a button is never pulled from under the cursor
    // or the keyboard.
    // The finishing bar: no step left but the report (or none at all).
    const ending = show && (!cur || cur.id === 'report');
    const tk = ending ? ticket() : null;
    const work = ending ? workSteps() : [];
    const workDone = work.filter((s) => stepState(s).st === 'done').length;
    const sig = !show ? 'off' : [planned.job.id, c.total, cur ? cur.id : '', nxt ? nxt.id : '', cur && stepTab(cur) && vis.has(stepTab(cur)) ? 1 : 0, cur && cur.live ? stepState(cur).st : '', ending ? workDone + '/' + work.length + '#' + (tk ? tk.number : '') : ''].join('|');
    if (sig === barSig) return;
    barSig = sig;
    const had = focusKey(bar);
    bar.hidden = !show;
    bar.textContent = '';
    if (!show) { if (had) focusFirst(['#jobPlanTitle', '#jobPickTitle']); return; }
    bar.appendChild(icon(planned.job.ico, 'jobbar__ico'));
    bar.appendChild(el('span', 'jobbar__job', planned.job.name));
    if (ending) {
      // "New PC setup · ticket #4567 · 14 of 14 steps done" (the report step
      // is not counted: it is made after Finish).
      bar.appendChild(el('span', 'jobbar__step', (tk ? '· ticket #' + tk.number + ' ' : '') + '· ' + workDone + ' of ' + work.length + ' steps done'));
      quoteOpener(bar);
      const all = btn('btn btn--sm btn--ghost', 'Back to steps'); all.dataset.fkey = 'bar:all'; all.addEventListener('click', () => openTab('overview'));
      bar.appendChild(all);
      const fin = btn('btn btn--sm btn--primary', 'Finish and make report'); fin.dataset.fkey = 'bar:finish'; fin.addEventListener('click', finish);
      bar.appendChild(fin);
      if (had) refocus(bar, had, ['.btn--primary']);
      return;
    }
    const idx = planned.steps.indexOf(cur) + 1;
    bar.appendChild(el('span', 'jobbar__n', 'Step ' + idx + ' of ' + c.total));
    const step = el('span', 'jobbar__step');
    step.appendChild(el('strong', null, cur.title + '.'));
    const nx = nxt;
    step.appendChild(el('span', 'jobbar__next', nx ? ' Next: ' + nx.title : ' Last step'));
    bar.appendChild(step);
    const here = stepTab(cur) && vis.has(stepTab(cur));
    if (!here && cur.go) {
      const o = btn('btn btn--sm btn--ghost', openLabel(cur)); o.dataset.fkey = 'bar:open'; o.addEventListener('click', () => go(cur)); bar.appendChild(o);
    }
    const all = btn('btn btn--sm btn--ghost', 'All steps'); all.dataset.fkey = 'bar:all'; all.addEventListener('click', () => openTab('overview'));
    bar.appendChild(all);
    quoteOpener(bar);
    {
      const sk = btn('btn btn--sm btn--ghost', 'Skip');
      sk.setAttribute('aria-label', 'Skip: ' + cur.title);
      sk.dataset.fkey = 'bar:skip';
      sk.addEventListener('click', () => { const next = nextAfter(cur); setStep(cur, 'skip'); advance(next); });
      bar.appendChild(sk);
    }
    if (!cur.live) {
      const dn = btn('btn btn--sm btn--primary', nx ? 'Done, next step' : 'Done');
      // Starts with the words on the button, and only promises to open the
      // next step when that step is a tool the app can open.
      dn.setAttribute('aria-label', (nx ? 'Done, next step' : 'Done') + ': mark ' + cur.title + ' done' + (nx && nx.go && nx.go.tab ? ', then open ' + nx.title : ''));
      dn.dataset.fkey = 'bar:done';
      dn.addEventListener('click', () => { const next = nextAfter(cur); setStep(cur, 'done'); advance(next); });
      bar.appendChild(dn);
    }
    if (had) refocus(bar, had, ['.btn--primary', 'button']);
  }

  // "Diagnosis and quote" (diagnosis-ui.js), when this build has it.
  function quoteOpener(bar) {
    if (!(window.tmDiagnosis && window.tmDiagnosis.open)) return;
    const q = btn('btn btn--sm btn--ghost jobbar__quote', 'Diagnosis and quote');
    q.dataset.fkey = 'bar:quote';
    q.addEventListener('click', () => window.tmDiagnosis.open(q));
    bar.appendChild(q);
  }

  // Rebuilding a list throws away the button that had the keyboard. These put
  // focus back on the same control (or the nearest thing to it).
  function focusKey(root) {
    const a = document.activeElement;
    return (a && root && root.contains(a) && a.dataset && a.dataset.fkey) || '';
  }
  function focusFirst(sels) {
    for (const sel of sels) { const n = document.querySelector(sel); if (n && !n.disabled && !n.closest('[hidden]')) { n.focus(); return true; } }
    return false;
  }
  function refocus(root, key, fallbacks) {
    const all = root.querySelectorAll('[data-fkey]');
    for (const n of all) if (n.dataset.fkey === key && !n.disabled) { n.focus(); return; }
    // The same step's tick button, if the control itself has gone.
    const stepId = key.indexOf(':') > 0 ? key.slice(0, key.indexOf(':')) : '';
    for (const n of all) if (stepId && n.dataset.fkey === stepId + ':dot' && !n.disabled) { n.focus(); return; }
    for (const sel of fallbacks || []) { const n = root.querySelector(sel); if (n && !n.disabled) { n.focus(); return; } }
  }

  function render() {
    const host = els.host;
    if (host) {
      const had = focusKey(host);
      host.textContent = '';
      const showPicker = ready && (pickerOpen || !entry);
      const showPlan = ready && !showPicker && planned;
      host.hidden = !(showPicker || showPlan);
      host.className = 'job-host' + (showPicker ? ' job-host--pick' : '');
      if (showPicker) renderPicker(host); else if (showPlan) renderPlan(host);
      if (had && !host.hidden) refocus(host, had, ['#jobPlanTitle', '#jobPickTitle']);
    }
    if (els.startBtn) {
      // Only offered when this PC has no job and the question is not on screen.
      els.startBtn.hidden = !(ready && entry && !entry.job && !pickerOpen);
    }
    renderBar();
    carryCheck();
  }

  // ---------- API for the tools ----------
  // signal('scan', { text: '3 problems', kind: 'warn', done: true })
  function signal(key, info) {
    if (typeof key !== 'string' || !key) return;
    const i = info || {};
    const keep = { done: i.done !== false };
    if (i.text != null) keep.text = cleanNote(i.text);
    if (i.kind != null) keep.kind = KINDS.has(i.kind) ? i.kind : '';
    // hint: a quick look from another screen (the Overview tiles). It may fill
    // in an empty step, but never replaces what the step's own tool reported.
    if (i.hint === true) { keep.hint = true; keep.done = false; }
    if (!(keep.hint && seen[key] && !seen[key].hint)) seen[key] = keep;
    // A tool calls this from inside its own success path: it must never throw
    // there, or the tool would report a failure that did not happen.
    try { if (apply(key, keep)) { scheduleSave(); render(); } } catch { /* ignore */ }
    jobRecord('onSignal', key, keep);
  }
  // The same rule the stick uses (known words and small numbers only), so what
  // is shown, saved and posted to the ticket is always the same text.
  const KINDS = new Set(['', 'ok', 'warn', 'bad']);
  function cleanNote(v) { return D.cleanNote(v); }
  function apply(key, info) {
    if (!planned || !entry || !entry.job) return false;
    const i = info || {};
    let changed = false;
    for (const s of planned.steps) {
      if (s.auto !== key || s.live) continue;
      entry.steps = entry.steps || {};
      const cur = entry.steps[s.id] || { st: '', at: Date.now() };
      if (i.hint && cur.st === 'done') continue;
      const next = { st: cur.st, at: cur.at };
      if (i.done !== false) { next.st = 'done'; if (cur.st !== 'done') next.at = Date.now(); }
      const note = i.text != null ? String(i.text) : (cur.note || '');
      const kind = i.kind != null ? String(i.kind) : (cur.kind || '');
      if (note) next.note = note.slice(0, 48);
      if (kind) next.kind = kind;
      if (!next.st && !next.note) continue;
      if (JSON.stringify(next) !== JSON.stringify(entry.steps[s.id] || null)) { entry.steps[s.id] = next; changed = true; }
    }
    return changed;
  }
  // fact('laptop', bool) from the hardware; fact('data', bool|undefined, opts)
  // and fact('backupRequired', bool) from the intake checklist. opts.changed
  // means the technician has just ticked the intake item, so it replaces an
  // answer chosen by hand on the job (which can still be changed afterwards).
  function fact(key, val, opts) {
    if (key === 'backupRequired') {
      const v = val === true;
      if (intakeBackup !== v) { intakeBackup = v; if (entry && entry.job) render(); }
      return;
    }
    if (key === 'data') {
      const v = typeof val === 'boolean' ? val : undefined;
      let dirty = false;
      if (facts.data !== v) { if (v === undefined) delete facts.data; else facts.data = v; dirty = true; }
      if (opts && opts.changed && typeof v === 'boolean' && entry && entry.opts && typeof entry.opts.data === 'boolean') {
        delete entry.opts.data; scheduleSave(); dirty = true;
      }
      if (dirty && entry && entry.job) { replan(); render(); }
      return;
    }
    if (key !== 'laptop' || typeof val !== 'boolean' || facts.laptop === val) return;
    facts.laptop = val;
    if (entry && entry.job) { replan(); render(); }
  }
  // Does the active job want this tool's safe choices pre-ticked?
  // By default only while that step is still open, so a finished step never
  // re-ticks anything. { anyState: true } answers for the whole job.
  function presetFor(tool, opts) {
    if (!planned || stale) return '';
    const s = planned.steps.find((x) => stepTab(x) === tool && x.preset);
    if (!s) return '';
    return ((opts && opts.anyState) || isOpen(s)) ? s.preset : '';
  }
  // `run` changes every time a job is started, so a tool can tell "the same
  // job" from "another New PC setup".
  function active() { return planned && !stale ? { id: planned.job.id, name: planned.job.name, run: planned.job.id + ':' + ((entry && entry.startedAt) || 0) } : null; }

  // The short results the tools have reported in this run, for "Diagnosis and
  // quote": [{ key, label, text, kind }]. Each text has already been through
  // cleanNote. A fresh copy every time, so a caller cannot change what is kept here.
  const RESULT_LABELS = { drives: 'Drive health', scan: 'Issue scan', battery: 'Battery', crash: 'Crash history', devices: 'Device problems', overview: 'Quick checks', startup: 'Startup items', debloat: 'Bloatware', privacy: 'Privacy settings', cleanup: 'Junk files', backup: 'Backup', av: 'Antivirus', repair: 'Windows repairs', bkcheck: 'Backup check', restore: 'Files restored' };
  function resultLabel(key) {
    if (Object.prototype.hasOwnProperty.call(RESULT_LABELS, key)) return RESULT_LABELS[key];
    const ids = Object.keys(D.STEPS || {});
    for (const id of ids) if (D.STEPS[id].auto === key) return D.STEPS[id].title;
    return 'Check';
  }
  function results() {
    const out = [];
    for (const key of Object.keys(seen)) {
      const r = seen[key];
      const text = r && typeof r.text === 'string' ? cleanNote(r.text) : '';
      if (!text) continue;
      out.push({ key, label: resultLabel(key), text, kind: KINDS.has(r.kind) ? r.kind : '' });
    }
    return out;
  }

  // The running job's steps and ticks, for the customer report and its job
  // record. A fresh copy every time. null when no job is running.
  function forReport() {
    const a = active();
    if (!a || !entry) return null;
    return {
      id: a.id, name: a.name, run: a.run, startedAt: Number(entry.startedAt) || 0,
      answers: Object.assign({}, planned.answers || {}),
      groups: planned.groups.map((g) => ({
        title: g.title,
        steps: g.steps.map((s) => {
          const st = stepState(s);
          return { id: s.id, title: s.title, st: st.st || '', at: Number(st.at) || 0, note: st.note || '', kind: st.kind || '', optional: !!s.optional, live: !!st.live };
        }),
      })),
    };
  }

  // Small measured results a tool keeps for the rest of this job, so restarting
  // the app does not lose them. Only Drive Health's surface read tests today,
  // numbers only (jobs-store.js rebuilds them). Nothing is kept without a job,
  // or for an old job nobody has said to carry on with.
  function keep(key, list) {
    if (key !== 'surface' || !entry || !entry.job || stale) return false;
    entry.surface = (Array.isArray(list) ? list : []).slice(0, 16);
    scheduleSave();
    return true;
  }
  function kept(key) {
    if (key !== 'surface' || !entry || !entry.job || stale || !Array.isArray(entry.surface)) return [];
    return entry.surface.map((x) => Object.assign({}, x));
  }

  // What a tool recorded in this visit, for the customer report: the result it
  // reported since the app opened, or else the note kept on this job's step
  // (which survives a restart). { text, kind, done } or null. Never an old job
  // nobody has said to carry on with.
  function recorded(key) {
    const r = seen[key];
    if (r && !r.hint && typeof r.text === 'string') return { text: cleanNote(r.text), kind: KINDS.has(r.kind) ? r.kind : '', done: r.done !== false };
    if (!planned || stale || !entry || !entry.job) return null;
    for (const s of planned.steps) {
      if (s.auto !== key) continue;
      const st = entry.steps && entry.steps[s.id];
      if (st && st.note) return { text: cleanNote(st.note), kind: KINDS.has(st.kind) ? st.kind : '', done: st.st === 'done' };
    }
    return null;
  }

  window.TMJobs = { signal, fact, presetFor, active, results, keep, kept, recorded, forReport };

  // ---------- start-up ----------
  async function load() {
    let res = null;
    try { res = (window.jobs && window.jobs.get) ? await window.jobs.get() : null; } catch { res = null; }
    const data = res && res.ok ? res.data : null;
    if (data && data.job && D.JOBS.some((j) => j.id === data.job)) entry = { job: data.job, opts: data.opts || {}, steps: data.steps || {}, startedAt: data.startedAt, surface: Array.isArray(data.surface) ? data.surface : [] };
    else if (data && data.dismissed) entry = { job: null, dismissed: true, opts: {}, steps: {} };
    else entry = null;
    stale = 0;
    if (entry && entry.job) {
      // When was this job last touched? If that was a while ago it may be a
      // different visit (or a different customer's PC by now), so ask before
      // treating its ticks as today's work.
      let last = Math.max(Number(data.startedAt) || 0, Number(data.updatedAt) || 0);
      for (const k of Object.keys(entry.steps)) last = Math.max(last, Number(entry.steps[k] && entry.steps[k].at) || 0);
      if (last > 0 && Date.now() - last > STALE_MS) stale = last;
    }
    replan();
    ready = true;
    if (entry && entry.job && !stale) jobRecord('onResume', active());
    render();
    // Tools that keep results for the job (Drive Health) can pick them up now.
    try { window.dispatchEvent(new CustomEvent('tm-job-ready')); } catch { /* ignore */ }
    // A PC the stick has not seen, or an old job to ask about: open on the
    // Overview so the question is the first thing shown. Otherwise leave the
    // technician where they were.
    if (!entry || stale) { const o = document.querySelector('.tab[data-tab="overview"]'); if (o && !o.classList.contains('tab--active')) o.click(); }
  }

  window.addEventListener('DOMContentLoaded', () => {
    els.host = $('#jobHost'); els.bar = $('#jobBar'); els.startBtn = $('#jobStartBtn');
    if (!els.host || !D) return;
    if (els.startBtn) els.startBtn.addEventListener('click', () => { pickerOpen = true; render(); const t = document.getElementById('jobPickTitle'); if (t) t.focus(); });
    if (window.activeTicket && window.activeTicket.onChange) window.activeTicket.onChange(() => { if (ready) render(); });
    // Keep the bar in step with whichever tool is on screen.
    const main = document.getElementById('appMain');
    if (main && window.MutationObserver) {
      let t = null;
      new MutationObserver(() => { clearTimeout(t); t = setTimeout(renderBar, 30); }).observe(main, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    }
    window.addEventListener('beforeunload', () => { if (saveTimer) saveNow(); });
    load();
  });
})();
