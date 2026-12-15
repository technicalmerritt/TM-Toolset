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
  let facts = {};          // things the app worked out itself, e.g. { laptop: true }
  let ready = false;       // first load finished
  let saveTimer = null;
  let pickerOpen = false;
  const seen = {};         // results tools have reported since the app opened on this PC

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
  function hhmm(ms) { try { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } }

  // ---------- state ----------
  function answers() {
    const a = Object.assign({}, facts, (entry && entry.opts) || {});
    const job = entry && entry.job && D.JOBS.find((j) => j.id === entry.job);
    if (job) {
      // Questions this job asks default to the careful answer until changed.
      if (job.asks.includes('data') && typeof a.data !== 'boolean') a.data = true;
      if (job.asks.includes('managed') && typeof a.managed !== 'boolean') a.managed = false;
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
    return open.find((s) => stepTab(s) && vis.has(stepTab(s))) || open[0];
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
  }

  function setStep(step, st, extra) {
    if (!entry || !entry.job) return;
    if (step.live && st === 'done') return;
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
      const s = document.querySelector('.tab[data-tab="storage"]'); if (s) s.click();
      window.tmStorage.show(STORAGE_SUB[tab]);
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
  async function start(jobId) {
    const job = D.JOBS.find((j) => j.id === jobId);
    if (!job) return;
    if (entry && entry.job && entry.job !== jobId && counts().closed > 0) {
      const ok = window.tmConfirm ? await window.tmConfirm('Start “' + job.name + '” instead?\n\nThe ticks on the current job will be cleared.') : true;
      if (!ok) return;
    }
    entry = { job: jobId, opts: {}, steps: {}, startedAt: Date.now() };
    pickerOpen = false;
    replan();
    // Checks that already ran since the app opened here show their result
    // straight away. Only the Overview's quick checks count as done; every
    // other step still has to be opened and looked at.
    for (const k of Object.keys(seen)) apply(k, Object.assign({}, seen[k], { done: k === 'overview' && seen[k].done !== false }));
    await saveNow();
    render();
    const h = document.getElementById('jobPlanTitle'); if (h) h.focus();
  }
  async function noJob() {
    entry = { job: null, dismissed: true, opts: {}, steps: {} };
    planned = null; pickerOpen = false;
    await saveNow();
    render();
  }
  async function finish() {
    if (!entry || !entry.job) return;
    const c = counts();
    if (c.closed < c.total) {
      const left = c.total - c.closed;
      const ok = window.tmConfirm ? await window.tmConfirm('Finish this job with ' + left + ' step' + (left === 1 ? '' : 's') + ' not done?\n\nThe step list for this PC will be cleared.') : true;
      if (!ok) return;
    }
    // Finished: forget this PC on the stick. The question is not asked again
    // until the app is next opened here, when it is most likely a new job.
    clearTimeout(saveTimer); saveTimer = null;
    entry = { job: null, dismissed: true, opts: {}, steps: {} };
    planned = null; pickerOpen = false;
    let ok = false;
    try { const res = (window.jobs && window.jobs.clear) ? await window.jobs.clear() : null; ok = !!(res && res.ok); } catch { ok = false; }
    render();
    toast(ok ? 'Job finished. The step list for this PC has been cleared.' : 'Job finished, but the step list could not be removed from the USB stick.', ok ? '' : 'error');
  }
  function setAnswer(key, val) {
    if (!entry || !entry.job) return;
    entry.opts = entry.opts || {};
    entry.opts[key] = val;
    replan(); scheduleSave(); render();
  }

  // ---------- summary for the ticket ----------
  function summaryHtml() {
    const e = window.tmEsc || ((s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const c = counts();
    const out = ['<p><strong>TM Toolset &mdash; ' + e(planned.job.name) + '</strong><br>' + e(new Date().toLocaleString()) + ' &middot; ' + c.done + ' of ' + c.total + ' steps done</p>'];
    for (const g of planned.groups) {
      out.push('<p><strong>' + e(g.title) + '</strong></p><ul>');
      for (const s of g.steps) {
        const st = stepState(s);
        const word = st.st === 'done' ? 'Done' : st.st === 'skip' ? 'Skipped' : 'Not done';
        // The ticket step's own text ("Ticket #123") adds nothing on that ticket.
        const note = s.live ? '' : st.note;
        out.push('<li>' + e(s.title) + ': ' + word + (note ? ' (' + e(note) + ')' : '') + '</li>');
      }
      out.push('</ul>');
    }
    out.push('<p><em>Generated by TM Toolset</em></p>');
    return out.join('\n');
  }
  async function postSummary(b) {
    if (!planned) return;
    const t = ticket();
    if (!t) { toast('Pick the ticket first, in the box at the top.', 'error'); focusTicket(); return; }
    if (!(window.syncro && window.syncro.lookup && window.tmSyncroPost)) { toast('Syncro is not set up. Add it in Settings.', 'error'); return; }
    const label = b.textContent;
    b.disabled = true; b.textContent = 'Checking ticket…';
    try {
      // Ask Syncro again that this number is still this ticket and customer,
      // so a summary can never land on a ticket that has since changed.
      const res = await window.syncro.lookup({ number: t.number });
      const live = res && res.ok && res.ticket;
      const now = ticket();
      if (!live || !now || String(live.id) !== String(t.id) || String(now.id) !== String(t.id) || String(live.customerId || '') !== String(t.customerId || '')) {
        toast('Ticket #' + t.number + ' could not be confirmed in Syncro, so nothing was posted. Pick the ticket again.', 'error');
        return;
      }
      const ok = window.tmConfirm ? await window.tmConfirm('Post the “' + planned.job.name + '” summary to ticket #' + t.number + ' as a private note?') : true;
      if (!ok) return;
      b.textContent = label;
      await window.tmSyncroPost(b, 'TM Toolset — ' + planned.job.name, summaryHtml());
    } catch (e) {
      toast('The summary was not posted: ' + ((e && e.message) || e), 'error');
    } finally { b.disabled = false; b.textContent = label; }
  }

  // ---------- rendering: picker ----------
  function cardMeta(job) {
    const n = D.plan(job.id, { laptop: true, managed: true, data: true }).steps.length;
    return n + ' steps' + (job.mins ? ' · about ' + job.mins + ' min' : '');
  }
  function renderPicker(host) {
    const head = el('div', 'job-pick__head');
    const h = el('h2', 'job-pick__title', 'What’s the job?'); h.id = 'jobPickTitle'; h.tabIndex = -1;
    head.appendChild(h);
    const skip = btn('job-link', (entry && entry.job) ? 'Keep the current job' : 'No job, just show me the tools');
    skip.addEventListener('click', () => { if (entry && entry.job) { pickerOpen = false; render(); } else noJob(); });
    head.appendChild(skip);
    host.appendChild(head);
    host.appendChild(el('p', 'muted job-pick__sub', 'Pick one and the app lines up the right tools in the right order for this PC. You can skip any step.'));
    const grid = el('div', 'job-cards');
    grid.setAttribute('role', 'list');
    for (const job of D.JOBS) {
      const c = btn('job-card' + (entry && entry.job === job.id ? ' job-card--on' : ''));
      c.setAttribute('role', 'listitem');
      c.appendChild(icon(job.ico, 'job-card__ico'));
      c.appendChild(el('span', 'job-card__name', job.name));
      c.appendChild(el('span', 'job-card__blurb', job.blurb));
      c.appendChild(el('span', 'job-card__meta', cardMeta(job)));
      c.addEventListener('click', () => start(job.id));
      grid.appendChild(c);
    }
    host.appendChild(grid);
  }

  // ---------- rendering: step list ----------
  function answerChip(key) {
    const a = answers();
    const def = D.ASKS[key];
    const val = a[key];
    const fixed = planned.job.fixed && typeof planned.job.fixed[key] === 'boolean';
    const text = typeof val === 'boolean' ? (val ? def.yes : def.no) : 'Not sure';
    const chip = fixed ? el('span', 'job-opt') : btn('job-opt job-opt--btn');
    chip.appendChild(document.createTextNode(def.label + ': '));
    chip.appendChild(el('strong', null, text));
    if (key === 'laptop' && typeof facts.laptop === 'boolean' && !(entry.opts && typeof entry.opts.laptop === 'boolean')) chip.appendChild(document.createTextNode(' (detected)'));
    if (!fixed) {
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
    li.appendChild(dot);

    const text = el('div', 'job-step__text');
    const title = el('div', 'job-step__title', step.title);
    if (step.when) title.appendChild(el('span', 'job-tag', step.when === 'laptop' ? 'Laptop' : step.when === 'managed' ? 'Managed clients' : 'Their files'));
    if (step.optional) title.appendChild(el('span', 'job-tag', 'Optional'));
    text.appendChild(title);
    text.appendChild(el('div', 'job-step__why', step.why));
    li.appendChild(text);

    const res = el('div', 'job-step__res' + (st.kind ? ' job-step__res--' + st.kind : ''));
    res.textContent = st.note || (st.st === 'done' ? (st.at ? 'Done ' + hhmm(st.at) : 'Done') : st.st === 'skip' ? 'Skipped' : '');
    li.appendChild(res);

    const acts = el('div', 'job-step__acts');
    if (st.st !== 'done') {
      const sk = btn('job-link', st.st === 'skip' ? 'Undo skip' : 'Skip');
      sk.setAttribute('aria-label', (st.st === 'skip' ? 'Undo skip: ' : 'Skip: ') + step.title);
      sk.addEventListener('click', () => setStep(step, st.st === 'skip' ? '' : 'skip'));
      acts.appendChild(sk);
    }
    if (step.go) {
      const o = btn('btn btn--sm ' + (step === cur ? 'btn--primary' : 'btn--ghost'), openLabel(step));
      o.setAttribute('aria-label', openLabel(step) + ': ' + step.title);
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
    const h = el('h2', 'job-plan__title', planned.job.name); h.id = 'jobPlanTitle'; h.tabIndex = -1;
    head.appendChild(h);
    const opts = el('div', 'job-plan__opts');
    const keys = ['laptop'].concat(planned.job.asks || []).concat(Object.keys(planned.job.fixed || {})).filter((k, i, a) => a.indexOf(k) === i);
    // Only show a question when a step in this job depends on it.
    for (const k of keys) {
      const used = planned.job.groups.some((g) => g[1].some((it) => { const d = D.STEPS[typeof it === 'string' ? it : it.id]; return d && d.when === k; }));
      if (used) opts.appendChild(answerChip(k));
    }
    head.appendChild(opts);
    const change = btn('btn btn--sm btn--ghost', 'Change job');
    change.addEventListener('click', () => { pickerOpen = true; render(); const t = document.getElementById('jobPickTitle'); if (t) t.focus(); });
    head.appendChild(change);
    host.appendChild(head);

    const prog = el('div', 'job-prog');
    prog.appendChild(el('span', 'job-prog__text', c.closed + ' of ' + c.total + ' done' + (c.closed > c.done ? ' (' + (c.closed - c.done) + ' skipped)' : '')));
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
    const post = btn('btn btn--ghost', 'Post summary to ticket');
    post.addEventListener('click', () => postSummary(post));
    const done = btn('btn ' + (c.closed === c.total ? 'btn--primary' : 'btn--ghost'), 'Finish job');
    done.addEventListener('click', finish);
    fin.append(post, done);
    host.appendChild(fin);
  }

  // ---------- rendering: the bar ----------
  function renderBar() {
    const bar = els.bar;
    if (!bar) return;
    const vis = visibleTabs();
    const show = !!(planned && entry && entry.job) && !vis.has('overview');
    bar.hidden = !show;
    if (!show) { bar.textContent = ''; return; }
    bar.textContent = '';
    const c = counts();
    const cur = currentStep();
    bar.appendChild(icon(planned.job.ico, 'jobbar__ico'));
    bar.appendChild(el('span', 'jobbar__job', planned.job.name));
    if (!cur) {
      bar.appendChild(el('span', 'jobbar__step', 'Every step is done or skipped.'));
      const all = btn('btn btn--sm btn--primary', 'Finish up'); all.addEventListener('click', () => openTab('overview'));
      bar.appendChild(all);
      return;
    }
    const idx = planned.steps.indexOf(cur) + 1;
    bar.appendChild(el('span', 'jobbar__n', 'Step ' + idx + ' of ' + c.total));
    const step = el('span', 'jobbar__step');
    step.appendChild(el('strong', null, cur.title + '.'));
    const nx = nextAfter(cur);
    step.appendChild(el('span', 'jobbar__next', nx ? ' Next: ' + nx.title : ' Last step'));
    bar.appendChild(step);
    const here = stepTab(cur) && vis.has(stepTab(cur));
    if (!here && cur.go) {
      const o = btn('btn btn--sm btn--ghost', openLabel(cur)); o.addEventListener('click', () => go(cur)); bar.appendChild(o);
    }
    const all = btn('btn btn--sm btn--ghost', 'All steps'); all.addEventListener('click', () => openTab('overview'));
    bar.appendChild(all);
    {
      const sk = btn('btn btn--sm btn--ghost', 'Skip');
      sk.setAttribute('aria-label', 'Skip: ' + cur.title);
      sk.addEventListener('click', () => { const next = nextAfter(cur); setStep(cur, 'skip'); advance(next); });
      bar.appendChild(sk);
    }
    if (!cur.live) {
      const dn = btn('btn btn--sm btn--primary', nx ? 'Done, next step' : 'Done');
      dn.setAttribute('aria-label', 'Mark done: ' + cur.title + (nx ? '. Then open: ' + nx.title : ''));
      dn.addEventListener('click', () => { const next = nextAfter(cur); setStep(cur, 'done'); advance(next); });
      bar.appendChild(dn);
    }
  }

  function render() {
    const host = els.host;
    if (host) {
      host.textContent = '';
      const showPicker = ready && (pickerOpen || !entry);
      const showPlan = ready && !showPicker && planned;
      host.hidden = !(showPicker || showPlan);
      host.className = 'job-host' + (showPicker ? ' job-host--pick' : '');
      if (showPicker) renderPicker(host); else if (showPlan) renderPlan(host);
    }
    if (els.startBtn) {
      // Only offered when this PC has no job and the question is not on screen.
      els.startBtn.hidden = !(ready && entry && !entry.job && !pickerOpen);
    }
    renderBar();
  }

  // ---------- API for the tools ----------
  // signal('scan', { text: '3 problems', kind: 'warn', done: true })
  function signal(key, info) {
    if (typeof key !== 'string' || !key) return;
    const i = info || {};
    const keep = { done: i.done !== false };
    if (i.text != null) keep.text = cleanNote(i.text);
    if (i.kind != null) keep.kind = KINDS.has(i.kind) ? i.kind : '';
    seen[key] = keep;
    // A tool calls this from inside its own success path: it must never throw
    // there, or the tool would report a failure that did not happen.
    try { if (apply(key, keep)) { scheduleSave(); render(); } } catch { /* ignore */ }
  }
  // The same small alphabet the stick accepts, so what is shown, saved and
  // posted to the ticket is always the same text.
  const KINDS = new Set(['', 'ok', 'warn', 'bad']);
  function cleanNote(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').replace(/[^A-Za-z0-9 %.,:+()/-]/g, '').replace(/ {2,}/g, ' ').trim().slice(0, 48); }
  function apply(key, info) {
    if (!planned || !entry || !entry.job) return false;
    const i = info || {};
    let changed = false;
    for (const s of planned.steps) {
      if (s.auto !== key || s.live) continue;
      entry.steps = entry.steps || {};
      const cur = entry.steps[s.id] || { st: '', at: Date.now() };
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
  function fact(key, val) {
    if (key !== 'laptop' || typeof val !== 'boolean' || facts.laptop === val) return;
    facts.laptop = val;
    if (entry && entry.job) { replan(); render(); }
  }
  // Does the active job want this tool's safe choices pre-ticked?
  function presetFor(tool) {
    if (!planned) return '';
    const s = planned.steps.find((x) => stepTab(x) === tool && x.preset);
    return (s && isOpen(s)) ? s.preset : '';
  }
  function active() { return planned ? { id: planned.job.id, name: planned.job.name } : null; }

  window.TMJobs = { signal, fact, presetFor, active };

  // ---------- start-up ----------
  async function load() {
    let res = null;
    try { res = (window.jobs && window.jobs.get) ? await window.jobs.get() : null; } catch { res = null; }
    const data = res && res.ok ? res.data : null;
    if (data && data.job && D.JOBS.some((j) => j.id === data.job)) entry = { job: data.job, opts: data.opts || {}, steps: data.steps || {}, startedAt: data.startedAt };
    else if (data && data.dismissed) entry = { job: null, dismissed: true, opts: {}, steps: {} };
    else entry = null;
    replan();
    ready = true;
    render();
    // A PC the stick has not seen: open on the Overview so the question is the
    // first thing shown. Otherwise leave the technician where they were.
    if (!entry) { const o = document.querySelector('.tab[data-tab="overview"]'); if (o && !o.classList.contains('tab--active')) o.click(); }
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
