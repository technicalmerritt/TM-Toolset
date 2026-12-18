'use strict';

// Boot drive tab: the TM Rescue card (build our own start-up stick system from a
// Windows ISO in the library and PhoenixPE). Four states, as in the approved sample:
//   1a  readiness checks, tool slots and Prepare (or the "waiting" note while the
//       build settings are unproven);
//   1b  the build running, with the one click PEBakery needs;
//   1c  the build finished, the ISOs and the recent builds;
//   1d  the build failed, with where it stopped and what to do.
// Everything from main goes on the page with textContent. The page only sends back
// an ISO file name from the list main gave, a certificate choice and build names.
window.addEventListener('DOMContentLoaded', () => {
  const wrap = document.getElementById('bdRescueWrap');
  const card = document.getElementById('rscBCard');
  if (!wrap || !card || !window.rescueBuild) return;
  const api = window.rescueBuild;

  let ready = null;      // rescueBuild:ready data.ready
  let builds = null;     // { groups, removable, phrases }
  let job = { phase: 'idle' };
  let isoPick = '';      // a file name from ready.rows[windows].choices
  let cert = 'both';
  let picking = false;   // "Use a different ISO…" is open
  let loading = false;
  let again = false;
  let loaded = false;
  let poll = null;
  let lastPhase = 'idle';
  let focusAfter = null;

  const tm = () => window.tmBootdrive || {};
  const tabBusy = () => !!(tm().isBusy && tm().isBusy());
  function toast(msg, isError) {
    if (tm().toast) return tm().toast(msg, isError);
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
  }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(label, cls, onClick) {
    const b = el('button', cls || 'btn btn--ghost btn--sm', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function day(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return '';
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }
  const size = (n) => (n >= 1073741824 ? Math.round((n / 1073741824) * 10) / 10 + ' GB' : Math.max(1, Math.round((Number(n) || 0) / 1048576)) + ' MB');
  function took(secs) {
    if (secs == null) return '';
    return secs < 60 ? secs + ' s' : Math.round(secs / 60) + ' min';
  }
  const TESTED = { none: ['Not tested', 'flat'], vm: ['Passed VM', 'warn'], bench: ['Passed bench', 'ok'] };
  const CERT_LABELS = { both: 'Both (2023 and 2011)', 2023: '2023 only', 2011: '2011 only' };
  const HEAD_NOTE = 'Our own start-up stick system: a small Windows that starts from the stick, opens TM Toolset and has your tools ready.';

  function pill(kind, text) {
    return el('span', 'bdd-pill bdd-pill--' + (kind || 'flat'), text);
  }

  // The heading row every state starts with.
  function head(note, right) {
    const top = el('div', 'bdd-row bdd-row--top');
    const col = el('div', 'bdd-grow bdd-grow--wide bdd-col');
    const r = el('div', 'bdd-row');
    const h = el('h3', null, 'TM Rescue');
    h.id = 'rscBTitle';
    h.tabIndex = -1;
    r.appendChild(h);
    r.appendChild(el('span', 'bdd-new', 'NEW'));
    col.appendChild(r);
    if (note) col.appendChild(el('p', 'bdd-note', note));
    top.appendChild(col);
    if (right) { const rr = el('div', 'bdd-row'); rr.appendChild(right); top.appendChild(rr); }
    card.appendChild(top);
  }

  function goGet() {
    const g = document.getElementById('bdGet');
    if (!g) return;
    g.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const b = g.querySelector('button:not(:disabled), a');
    if (b) setTimeout(() => b.focus(), 300);
  }

  function find(name, text, small, pillEl) {
    const f = el('div', 'bdd-find');
    f.appendChild(el('span', 'bdd-find__name', name));
    const t = el('span', 'bdd-find__text');
    if (text instanceof Node) t.appendChild(text); else t.appendChild(document.createTextNode(text || ''));
    if (small) t.appendChild(small);
    f.appendChild(t);
    const p = el('span', 'bdd-find__pill');
    if (pillEl) p.appendChild(pillEl);
    f.appendChild(p);
    return f;
  }

  // ----- 1a: ready to prepare -----

  function sourceRow(r) {
    const small = el('small', null, r.small ? r.small + (r.canChange || r.goGet || r.url ? ' ' : '') : '');
    if (r.id === 'windows' && r.canChange) {
      if (picking) {
        const s = el('select', 'select');
        s.setAttribute('aria-label', 'Windows ISO to build from');
        for (const c of r.choices || []) {
          const o = el('option', null, c.title);
          o.value = c.file;
          if (c.file === r.chosen) o.selected = true;
          s.appendChild(o);
        }
        s.addEventListener('change', () => { isoPick = s.value; picking = false; focusAfter = 'iso'; load(false); });
        small.appendChild(s);
        focusAfter = focusAfter || 'select';
      } else {
        const b = btn('Use a different ISO…', 'bd-link', () => { picking = true; focusAfter = 'select'; render(); });
        b.dataset.rscIso = '1';
        small.appendChild(b);
      }
    }
    if (r.goGet) small.appendChild(btn('Go to Get the latest Windows 11', 'bd-link', goGet));
    if (r.url) small.appendChild(btn('Open 7-zip.org', 'bd-link', () => window.sys.openUrl(r.url)));
    if (r.id === 'cert') {
      const s = el('select', 'select');
      s.setAttribute('aria-label', 'Start-up certificate');
      for (const k of ['both', '2023', '2011']) {
        const o = el('option', null, CERT_LABELS[k]);
        o.value = k;
        if (k === cert) o.selected = true;
        s.appendChild(o);
      }
      s.addEventListener('change', () => { cert = s.value; });
      return find(r.name, s, small, null);
    }
    return find(r.name, r.text, small, r.pill ? pill(r.pill.kind, r.pill.text) : null);
  }

  function keysLine() {
    const p = el('p', 'rsc-keys');
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const rect = document.createElementNS(NS, 'rect');
    for (const [k, v] of [['x', '3'], ['y', '11'], ['width', '18'], ['height', '11'], ['rx', '2']]) rect.setAttribute(k, v);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M7 11V7a5 5 0 0 1 10 0v4');
    svg.appendChild(rect); svg.appendChild(path);
    p.appendChild(svg);
    p.appendChild(el('span', null, 'TM Toolset never reads or copies licence keys or activations. Nothing of them goes in the build or the ISO, so a lost ISO gives nothing away.'));
    return p;
  }

  function slotsBlock(sl) {
    const box = el('div', 'bdd-dclass');
    const h = el('div', 'bdd-dclass__head');
    h.appendChild(el('span', 'bdd-dclass__name', 'Tool slots'));
    h.appendChild(pill(sl.headKind, sl.head));
    box.appendChild(h);
    const note = el('p', 'bdd-note');
    note.appendChild(el('b', 'rsc-strong', 'TM Toolset never downloads or ships these.'));
    note.appendChild(document.createTextNode(sl.where
      ? ' Put your licensed copies in TM-Tools on your TM stick (' + sl.where + '). The tools stay on the stick: the build only adds shortcuts to them, so TM Rescue stays small. A missing tool can be added to the stick later without building again.'
      : ' Plug in your TM stick (the one with a TM-Tools folder) and press Check again to see which tools are on it. The tools stay on the stick: the build only adds shortcuts to them, so TM Rescue stays small.'));
    box.appendChild(note);
    const list = el('div', 'bdd-finds rsc-slots');
    for (const s of sl.list || []) {
      let small = null;
      if (s.state === 'missing' && s.url) {
        small = el('small');
        small.appendChild(btn('Get it from the maker', 'bd-link', () => window.sys.openUrl(s.url)));
      } else if (s.state === 'wrong') {
        small = el('small', null, 'The copy on the stick is not the 64-bit version, so TM Rescue cannot run it. Add the 64-bit version.');
      }
      const pl = s.state === 'found' ? pill('ok', 'Found') : s.state === 'missing' ? pill('warn', 'Missing') : s.state === 'wrong' ? pill('warn', 'Not 64-bit') : pill('flat', 'Not checked');
      list.appendChild(find(s.slot, s.product, small, pl));
    }
    box.appendChild(list);
    box.appendChild(keysLine());
    return box;
  }

  function renderReady() {
    const R = ready;
    head(HEAD_NOTE + ' It is built on this PC, then added to the library like any other ISO.', btn('Check again', 'btn btn--ghost btn--sm', () => { focusAfter = 'check'; load(true); }));
    const st = el('div', 'bdd-state');
    st.setAttribute('role', 'status');
    const sp = el('span');
    sp.appendChild(el('b', null, R.state.bold));
    sp.appendChild(document.createTextNode(R.state.text));
    st.appendChild(sp);
    card.appendChild(st);

    const src = el('div', 'bdd-dclass rsc-src');
    const sh = el('div', 'bdd-dclass__head');
    sh.appendChild(el('span', 'bdd-dclass__name', "What it's built from"));
    src.appendChild(sh);
    const finds = el('div', 'bdd-finds');
    for (const r of R.rows) finds.appendChild(sourceRow(r));
    src.appendChild(finds);
    card.appendChild(src);
    card.appendChild(slotsBlock(R.slots || {}));

    const row = el('div', 'bdd-row');
    if (R.profile && R.profile.waiting) {
      const n = el('p', 'bdd-grow bdd-note rsc-wait');
      n.id = 'rscWait';
      n.appendChild(el('b', null, 'Waiting for the first hand build. '));
      n.appendChild(document.createTextNode('Do bench sessions 2 to 4 and send the results; then a Prepare the build folder button appears here. Until then nothing is downloaded or written.'));
      row.appendChild(n);
    } else if (R.profile && !R.profile.ready) {
      row.appendChild(el('p', 'bdd-grow bdd-note', "The build settings that came with TM Toolset couldn't be read, so preparing is off. Update TM Toolset, or reinstall it."));
    } else {
      const n = el('span', 'bdd-grow bdd-note', 'Preparing takes about 15 minutes. It only writes to the build folder: nothing on this PC\'s Windows or on any stick is changed.');
      n.id = 'rscPrepNote';
      row.appendChild(n);
      const b = btn('Prepare the build folder', 'btn btn--primary', prepare);
      b.id = 'rscPrepare';
      b.disabled = !R.canPrepare || tabBusy();
      if (!R.canPrepare) b.setAttribute('aria-describedby', 'rscPrepNote');
      row.appendChild(b);
    }
    card.appendChild(row);
    if (builds && builds.groups && builds.groups.length) historyBlock();
  }

  // ----- recent builds (1c, and 1a when there are any) -----

  function historyBlock() {
    card.appendChild(el('p', 'br-cap', 'Recent builds'));
    const box = el('div', 'rsc-table rsc-stack rsc-hist');
    const t = el('table', 'stk-table');
    t.appendChild(el('caption', 'tm-sr-only', 'Recent TM Rescue builds'));
    const thead = el('thead');
    const hr = el('tr');
    for (const [label, cls] of [['Build'], ['Made'], ['Windows'], ['PhoenixPE'], ['Tested'], ['', 'stk-r']]) {
      const th = el('th', cls || null);
      th.scope = 'col';
      if (label) th.textContent = label; else th.appendChild(el('span', 'tm-sr-only', 'Actions'));
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    t.appendChild(thead);
    const tb = el('tbody');
    const removable = new Set(builds.removable || []);
    for (const g of builds.groups) {
      const tr = el('tr');
      tr.appendChild(el('td', 'stk-num', g.name));
      tr.appendChild(el('td', 'stk-date', day(g.made)));
      tr.appendChild(el('td', 'rsc-hide-sm', (g.windowsVersion ? g.windowsVersion + ' ' : '') + (g.windowsBuild ? '(' + g.windowsBuild + ')' : '')));
      tr.appendChild(el('td', 'stk-num rsc-hide-sm', g.phoenixpe || ''));
      const tt = TESTED[g.tested] || TESTED.none;
      const td = el('td');
      td.appendChild(el('span', 'stk-pill stk-pill--' + tt[1], tt[0]));
      tr.appendChild(td);
      const act = el('td', 'stk-r');
      if (g.tested !== 'bench') {
        const b = btn('Mark as passed', 'btn btn--ghost btn--sm', () => markPassed(g.name));
        b.setAttribute('aria-label', 'Mark ' + g.name + ' as passed on a real PC');
        b.disabled = job.phase === 'running';
        act.appendChild(b);
      }
      if (removable.has(g.name)) {
        const b = btn('Remove…', 'btn btn--ghost btn--sm', () => removeBuild(g.name));
        b.setAttribute('aria-label', 'Remove ' + g.name + ' from the library');
        b.disabled = job.phase === 'running';
        act.appendChild(b);
      }
      tr.appendChild(act);
      tb.appendChild(tr);
    }
    t.appendChild(tb);
    box.appendChild(t);
    card.appendChild(box);
    card.appendChild(el('p', 'br-note', 'Passed bench means you started a real PC from it and pressed Mark as passed. Builds are never removed by themselves: with more than three in the library you\'re asked which to remove, and the newest bench-passed build is never offered.'
      + (removable.size ? ' There are ' + builds.groups.length + ' builds in the library now, so Remove… is shown on the ones that can go.' : '')));
  }

  // ----- 1b: building -----

  function stepLi(s, waitCls) {
    const li = el('li', s.state === 'now' ? 'rsc-now' : s.state === 'wait' ? (waitCls || 'br-wait') : null);
    const mark = { done: ['br-st--done', '✓', 'Done: '], now: ['br-st--now', '', 'In progress: '], fail: ['br-st--fail', '✗', 'Failed: '], wait: ['br-st--wait', '', 'Not started: '] }[s.state] || ['br-st--wait', '', 'Not started: '];
    const st = el('span', 'br-st ' + mark[0], mark[1]);
    st.setAttribute('aria-hidden', 'true');
    li.appendChild(st);
    const lab = el('span');
    lab.appendChild(el('span', 'tm-sr-only', mark[2]));
    lab.appendChild(document.createTextNode(s.label));
    li.appendChild(lab);
    if ((s.state === 'done' || s.state === 'fail') && s.secs != null) li.appendChild(el('small', null, took(s.secs)));
    return li;
  }

  function stepList(steps, label, extra) {
    const ul = el('ul', 'br-prog' + (extra ? ' ' + extra : ''));
    ul.setAttribute('aria-label', label);
    for (const s of steps) ul.appendChild(stepLi(s));
    return ul;
  }

  function renderRunning() {
    head(job.title || 'Building TM Rescue.');
    if (job.click) {
      const c = el('div', 'rsc-click');
      const d = el('div');
      d.appendChild(el('b', null, job.click.title));
      d.appendChild(document.createTextNode(job.click.text));
      c.appendChild(d);
      const b = btn('Show PEBakery', 'btn btn--primary', show);
      b.id = 'rscShow';
      b.disabled = !job.canShow;
      c.appendChild(b);
      card.appendChild(c);
    }
    const steps = job.steps || [];
    const upto = steps.filter((s) => s.state !== 'wait');
    const rest = steps.filter((s) => s.state === 'wait');
    card.appendChild(el('p', 'br-cap', 'While it builds'));
    card.appendChild(stepList(upto, 'Build progress', 'rsc-prog'));
    const live = el('div', 'rsc-live');
    const main = el('div', 'bd-job__main');
    const now = steps.find((s) => s.state === 'now');
    const status = el('div');
    status.id = 'rscLiveTxt';
    status.setAttribute('role', 'status');
    main.appendChild(status);
    const bar = el('progress', 'bd-job__bar');
    bar.id = 'rscLiveBar';
    bar.setAttribute('aria-label', now && now.id === 'build' ? 'Scripts built' : 'Progress');
    main.appendChild(bar);
    live.appendChild(main);
    const cb = btn('Cancel', 'btn btn--ghost btn--sm', cancel);
    cb.id = 'rscCancel';
    live.appendChild(cb);
    card.appendChild(live);
    updateLive();
    if (rest.length) card.appendChild(stepList(rest, 'Still to do', 'rsc-prog'));
    card.appendChild(el('p', 'br-note', 'You can use other tabs while it builds. Cancel stops PEBakery and keeps the build folder, so the next try is quicker.'));
  }

  // ----- 1c: finished -----

  function renderDone() {
    head(HEAD_NOTE, btn('Build again…', 'btn btn--ghost btn--sm', buildAgain));
    const r = job.result || { name: 'TM Rescue', minutes: 0, isos: [] };
    const box = el('div', 'br-result br-result--ok');
    const h = el('h3', null, r.name + ' is ready');
    h.id = 'rscDoneTitle';
    h.tabIndex = -1;
    box.appendChild(h);
    box.appendChild(el('p', null, (r.isos.length > 1 ? 'Two ISOs were added to the installer library.' : 'The ISO was added to the installer library.') + ' Built in ' + r.minutes + (r.minutes === 1 ? ' minute.' : ' minutes.')));
    const list = el('div');
    for (const x of r.isos) {
      const d = el('div', 'rsc-iso');
      d.appendChild(el('b', null, r.name + ' (' + x.variant + ')'));
      d.appendChild(el('span', 'rsc-label rsc-label--' + (x.variant === '2011' ? '11' : '23'), x.variant));
      const sm = el('small', null, size(x.size) + ' · ' + day(x.made) + ' · Windows 11 ' + (x.windowsVersion || '') + ' (' + x.windowsBuild + ') · PhoenixPE ' + x.phoenixpe + ' · SHA-256 ');
      sm.appendChild(el('code', null, x.sha));
      d.appendChild(sm);
      list.appendChild(d);
    }
    box.appendChild(list);
    const row = el('div', 'br-row');
    const c = btn('Copy to sticks', 'btn btn--primary', copyToSticks);
    c.disabled = tabBusy();
    row.appendChild(c);
    row.appendChild(el('span', 'br-grow br-note', 'Start a real PC from it before you rely on it, then press Mark as passed below. Copy to sticks puts the newest bench-passed build on a stick (or this one, if none has passed yet).'));
    box.appendChild(row);
    card.appendChild(box);
    if (builds && builds.groups && builds.groups.length) historyBlock();
  }

  // ----- 1d: failed -----

  function renderFailed() {
    head(null);
    const pair = el('div', 'br-pair');
    const left = el('div', 'br-card rsc-flat');
    left.appendChild(el('p', 'br-cap', 'While it built'));
    left.appendChild(stepList(job.steps || [], 'Build progress'));
    pair.appendChild(left);
    const box = el('div', 'br-result br-result--bad');
    const h = el('h3', null, job.error && job.error.step === 'build' ? 'The build stopped' : "The build didn't finish");
    h.id = 'rscFailTitle';
    h.tabIndex = -1;
    box.appendChild(h);
    const err = job.error || {};
    box.appendChild(el('p', null, (err.label && err.step !== 'build' ? 'It stopped at "' + err.label + '". ' : '') + (err.text || 'Something went wrong. Press Try again.')));
    const last = builds && builds.groups && builds.groups[0];
    box.appendChild(el('p', 'br-note', "Nothing on this PC's Windows or on any stick was changed." + (last ? ' The library still has ' + last.name + '.' : '') + ' The build folder is kept so the log can be read.'));
    if (err.step === 'source' || err.step === 'build' || err.step === 'isos') {
      const n = el('p', 'br-note', 'Recommended ISO: Windows 11 26H2 (26300.9457), English International, straight from Microsoft. ');
      n.appendChild(btn('Go to Get the latest Windows 11', 'bd-link', goGet));
      n.appendChild(document.createTextNode(' (further down this tab).'));
      box.appendChild(n);
    }
    const row = el('div', 'br-row');
    if (job.canLog) row.appendChild(btn('Open the build log', 'btn btn--ghost', openLog));
    row.appendChild(btn('Add the log to Feedback & Fixes', 'btn btn--ghost', logToFeedback));
    const t = btn('Try again', 'btn btn--primary', tryAgain);
    t.id = 'rscTry';
    row.appendChild(t);
    box.appendChild(row);
    pair.appendChild(box);
    card.appendChild(pair);
  }

  // ----- drawing -----

  function render() {
    const had = card.contains(document.activeElement) ? document.activeElement : null;
    const hadId = had && had.id;
    card.textContent = '';
    card.removeAttribute('aria-busy');
    if (job.phase === 'running') renderRunning();
    else if (job.phase === 'done') renderDone();
    else if (job.phase === 'failed') renderFailed();
    else if (ready) renderReady();
    else {
      head(HEAD_NOTE);
      card.appendChild(el('p', 'bdd-note', 'Checking what TM Rescue needs…'));
      card.setAttribute('aria-busy', 'true');
    }
    // Keep the keyboard where it was, or move it where the action points.
    const want = focusAfter;
    focusAfter = null;
    let target = null;
    if (want === 'select') target = card.querySelector('.rsc-src select');
    else if (want === 'iso') target = card.querySelector('[data-rsc-iso]') || document.getElementById('rscPrepare');
    else if (want === 'running') target = document.getElementById('rscCancel');
    else if (want === 'title') target = document.getElementById('rscDoneTitle') || document.getElementById('rscFailTitle') || document.getElementById('rscBTitle');
    else if (want === 'check') target = card.querySelector('.bdd-row--top button');
    else if (hadId) target = document.getElementById(hadId);
    if (target) { try { target.focus(); } catch { /* ignore */ } }
  }

  // The live line only (text and bar), so a screen reader isn't told the whole card again.
  function updateLive() {
    const status = document.getElementById('rscLiveTxt');
    const bar = document.getElementById('rscLiveBar');
    if (!status || !bar) return;
    const now = (job.steps || []).find((s) => s.state === 'now');
    const mins = Math.floor((job.elapsed || 0) / 60);
    const so = mins < 1 ? 'under a minute so far' : mins + ' min so far';
    const txt = job.live && job.live.text ? job.live.text + ' · ' + so
      : now && now.id === 'build' ? 'Building… ' + so
        : (now ? now.label + '… ' : 'Working… ') + so;
    if (status.textContent !== txt) status.textContent = txt;
    if (job.live && job.live.total > 0) { bar.max = job.live.total; bar.value = Math.min(job.live.done || 0, job.live.total); }
    else bar.removeAttribute('value');
  }
  // What has to change for the running card to be drawn again (rather than just the live line).
  const shape = (j) => j.phase + '|' + (j.steps || []).map((s) => s.state + s.label).join(',') + '|' + (j.click ? j.click.title + j.click.text : '') + '|' + !!j.canShow;

  let polling = false;
  function startPoll() {
    if (polling) return;
    polling = true;
    const tick = async () => {
      poll = null;
      let r;
      try { r = await api.status(); } catch { r = null; }
      if (!polling) return;
      if (r && r.ok) {
        const before = job;
        job = r.data || { phase: 'idle' };
        if (before.phase === 'running' && job.phase !== 'running') { polling = false; return finished(); }
        if (shape(before) === shape(job)) updateLive(); else render();
      }
      if (job.phase === 'running') poll = setTimeout(tick, 1500); else polling = false;
    };
    poll = setTimeout(tick, 1500);
  }
  function stopPoll() { polling = false; if (poll) { clearTimeout(poll); poll = null; } }

  async function finished() {
    if (window.TMActivity) window.TMActivity.end('rescueBuild');
    try { const b = await api.builds(); if (b && b.ok) builds = b.data; } catch { /* keep the old list */ }
    focusAfter = 'title';
    if (job.phase === 'done') toast((job.result ? job.result.name : 'TM Rescue') + ' was added to the library.');
    else if (job.phase === 'failed') toast('The TM Rescue build stopped. ' + ((job.error && job.error.text) || ''), true);
    else if (job.phase === 'cancelled') { await api.reset().catch(() => null); job = { phase: 'idle' }; toast('The build was cancelled. The build folder was kept, so the next try is quicker.'); return load(false); }
    render();
  }

  async function load(fresh) {
    if (loading) { again = true; return; }
    loading = true;
    let r;
    try { r = await api.ready(isoPick, cert, fresh === true); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    loading = false;
    if (r && r.ok) {
      wrap.hidden = false;
      const d = r.data || {};
      ready = d.ready || null;
      builds = d.builds || null;
      if (ready && ready.iso) isoPick = ready.iso;
      job = d.job || { phase: 'idle' };
      lastPhase = job.phase;
      if (job.phase === 'cancelled') { await api.reset().catch(() => null); job = { phase: 'idle' }; }
      loaded = true;
      render();
      if (job.phase === 'running') startPoll();
    } else if (r && /built on your bench PC/.test(String(r.error || ''))) {
      // Inside TM Rescue itself: the builder is for the bench PC only.
      wrap.hidden = true;
    } else {
      wrap.hidden = false;
      card.textContent = '';
      head(HEAD_NOTE, btn('Check again', 'btn btn--ghost btn--sm', () => load(true)));
      const st = el('div', 'bdd-state');
      st.setAttribute('role', 'status');
      const sp = el('span');
      sp.appendChild(el('b', null, "The checks didn't finish. "));
      sp.appendChild(document.createTextNode(((r && r.error) || 'Something went wrong.') + ' Press Check again.'));
      st.appendChild(sp);
      card.appendChild(st);
    }
    if (again) { again = false; load(false); }
  }

  // ----- actions -----

  async function prepare() {
    if (tabBusy() || job.phase === 'running') return;
    const b = document.getElementById('rscPrepare');
    if (b) { b.disabled = true; b.textContent = 'Starting…'; }
    let r;
    try { r = await api.prepare(isoPick, cert); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) {
      toast((r && r.error) || "The build didn't start. Press Check again.", true);
      return load(false);
    }
    job = r.data || { phase: 'idle' };
    lastPhase = job.phase;
    if (window.TMActivity) window.TMActivity.start('rescueBuild', 'Building TM Rescue', 'bootdrive');
    focusAfter = 'running';
    render();
    if (job.phase === 'running') startPoll(); else finished();
  }

  async function cancel() {
    const yes = await window.tmConfirm({ title: 'Stop the build?', message: 'Stop building TM Rescue? PEBakery is closed (only the copy this build opened) and the build folder is kept, so the next try is quicker.', okLabel: 'Stop the build', cancelLabel: 'Keep building' });
    if (!yes) return;
    const cb = document.getElementById('rscCancel');
    if (cb) { cb.disabled = true; cb.textContent = 'Stopping…'; }
    let r;
    try { r = await api.cancel(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { toast((r && r.error) || "The build couldn't be stopped. Close PEBakery yourself.", true); return; }
    job = r.data || { phase: 'idle' };
    if (job.phase !== 'running') { stopPoll(); finished(); }
  }

  async function show() {
    let r;
    try { r = await api.show(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) toast((r && r.error) || "PEBakery couldn't be shown. Look for it on the taskbar.", true);
  }

  async function reset() {
    let r;
    try { r = await api.reset(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { toast((r && r.error) || "That didn't work. Try again.", true); return false; }
    job = { phase: 'idle' };
    lastPhase = 'idle';
    return true;
  }

  async function tryAgain() {
    if (!(await reset())) return;
    focusAfter = 'iso';
    load(true);
  }

  async function buildAgain() {
    const yes = await window.tmConfirm({ title: 'Build again?', message: 'Go back to the checks to build TM Rescue again? The ISOs already in the library are kept.', okLabel: 'Back to the checks' });
    if (!yes) return;
    if (!(await reset())) return;
    focusAfter = 'title';
    load(false);
  }

  function copyToSticks() {
    if (tabBusy()) { toast('Something else is still running on this tab. Wait for it to finish, then try again.', true); return; }
    // The Make screen (TM Rescue ticked) and, when it is there, the Menu sticks card.
    document.dispatchEvent(new CustomEvent('tm-rescue-copy'));
    document.dispatchEvent(new CustomEvent('tm-bootdrive-make', { detail: { rescue: true } }));
  }

  async function markPassed(name) {
    const yes = await window.tmConfirm({ title: 'Mark as passed?', message: 'Mark ' + name + ' as passed on a real PC? Only do this after a real PC started from it and TM Toolset opened.', okLabel: 'Mark as passed' });
    if (!yes) return;
    let r;
    try { r = await api.markPassed(name); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { toast((r && r.error) || "It couldn't be marked. Try again.", true); return; }
    builds = r.data;
    toast(name + ' is marked as passed.');
    render();
  }

  async function removeBuild(name) {
    const phrase = (builds && builds.phrases && builds.phrases[name]) || '';
    if (!phrase) return;
    const typed = await window.tmPrompt({ title: 'Remove ' + name + '?', message: 'This deletes its ISOs from the installer library. Sticks that already have it keep their copy. Type ' + phrase + ' to confirm.', placeholder: phrase, okLabel: 'Remove', danger: true });
    if (typed === null || typed === undefined) return;
    if (String(typed).trim().replace(/\s+/g, ' ').toUpperCase() !== phrase) { toast('Nothing was removed. Type ' + phrase + ' exactly to remove it.', true); return; }
    let r;
    try { r = await api.remove(name, typed); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { toast((r && r.error) || "It couldn't be removed. Try again.", true); return; }
    builds = r.data;
    toast(name + ' was removed from the library.');
    render();
  }

  async function openLog() {
    let r;
    try { r = await api.openLog(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) toast((r && r.error) || "The build log couldn't be opened.", true);
  }

  async function logToFeedback() {
    let r;
    try { r = await api.logToFeedback(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { toast((r && r.error) || "The note couldn't be added. Try again.", true); return; }
    toast('The build log was added to Feedback & Fixes.');
  }

  document.addEventListener('tm-bootdrive-list', () => {
    // A running build keeps polling; otherwise the checks are read again (cheap: cached).
    if (job.phase === 'running') return;
    if (job.phase === 'done' || job.phase === 'failed') {
      api.builds().then((b) => { if (b && b.ok) { builds = b.data; render(); } }).catch(() => {});
      return;
    }
    load(false);
  });
  render();
  if (!loaded) wrap.hidden = true;
});
