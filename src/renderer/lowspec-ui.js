'use strict';

// Low-spec PC: the tab under Optimise (approved sample, views 3 to 10).
//
// Main (src/main/lowspec) does all the work and owns nearly all the words: this
// file draws what window.lowSpec returns and sends back only what the
// technician pressed. For the changes that means ids from main's own list for
// this PC, and nothing else: never a path, a value or a program name.
//
// - Nothing is asked of main until the tab is first opened. Until then this
//   file only shows the NEW mark.
// - Program names and everything else from the PC are set with textContent.
// - The stage (before, changes, restart, after, result) is worked out by main
//   every time; the page never stores it, so after a restart it simply asks.
// - An idle reading is the technician's own action: a button starts it.
// - A reading that would not be fair shows no figure: no tile is drawn until the
//   three minutes are under way, and none at all while something is in the way.
// - Customer view and TM Rescue: nothing is drawn (the tab is hidden there too).
(function () {
  const api = () => window.lowSpec;
  const $ = (id) => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';
  const SEEN_KEY = 'tmLowSpecSeen';
  // Stages of a reading that is still going.
  const RUNNING = ['checking', 'settling', 'quiet', 'reading'];
  // Stages that end without a figure but stay on screen until the technician moves on.
  const STUCK = ['restart-first', 'stopped'];
  const STEP_OF = { before: 'lowspec-before', changes: 'lowspec-changes', after: 'lowspec-after' };
  const LIST_KEEP_MS = 60000;

  const st = {
    opened: false,       // the tab has been opened once: listening to main
    status: null,        // the last status() from main
    statusBusy: false,
    again: false,        // status() was asked for while one was under way
    screen: '',          // which screen is drawn
    sig: '',             // what it was drawn from
    skipBefore: false,   // "Choose changes without a reading"
    dismissed: false,    // "Restart later" on a reading that asked for a restart
    ended: null,         // a reading stopped or failed here: { which, text, bad }
    list: null, listAt: 0, listBusy: false, listErr: '',
    ticks: new Map(),    // id -> ticked, as the technician left them
    restore: null,       // the restore point box, once the technician has touched it
    whyOpen: false, aloneOpen: false,
    applying: null,      // { of, done, lines: [{ time, text, state }] }
    result: null, resultBusy: false, resultErr: '',
    busy: '',            // 'start' | 'stop' | 'restart' | 'putback' | 'finish' | 'report'
    restarting: false,
    said: '',
    rd: null,            // the reading card's parts, patched in place
    note: '',            // one line to show above the screen (what the last apply did when nothing changed)
  };

  // ---------- small helpers ----------
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; }
  function btn(cls, text, key, onClick) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (key) b.dataset.lsKey = key;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const str = (v) => (typeof v === 'string' ? v : '');
  const arr = (v) => (Array.isArray(v) ? v : []);
  const plural = (n, one, many) => (n === 1 ? one : many);
  function customerView() { try { return !!(window.tmPresent && window.tmPresent.on()); } catch { return false; } }
  function panel() { return $('panel-lowspec'); }
  function shown() { const p = panel(); return !!p && !p.hidden && !customerView(); }
  function toast(msg, bad) {
    const t = $('toast');
    if (!t || customerView()) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (bad ? ' toast--error' : '');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.className = 'toast'; }, 4200);
  }
  // Said once, politely, for screen readers: never the same words twice running.
  function say(text) {
    const t = str(text);
    if (!t || t === st.said) return;
    st.said = t;
    const n = $('lsSay');
    if (n) n.textContent = t;
  }
  function setErr(text) {
    const n = $('lsErr');
    if (!n) return;
    n.textContent = '';
    n.hidden = !text;
    if (text) n.append(el('b', null, 'That did not work. '), document.createTextNode(text));
  }
  const errOf = (r, fallback) => (r && typeof r.error === 'string' && r.error ? r.error : fallback);
  async function call(name, arg) {
    const a = api();
    if (!a || typeof a[name] !== 'function') return { ok: false, error: 'This part of TM Toolset did not load. Close TM Toolset, open it again from the stick, then try once more.' };
    try { const r = await a[name](arg); return r && typeof r === 'object' ? r : { ok: false, error: 'TM Toolset gave no answer. Close it, open it again from the stick, then try once more.' }; }
    catch { return { ok: false, error: 'TM Toolset gave no answer. Close it, open it again from the stick, then try once more.' }; }
  }

  // "Low: 4 GB of memory. Borderline: 2 cores." with the two band words in bold.
  function bandText(node, text) {
    for (const part of str(text).split(/(Low:|Borderline:)/)) {
      if (!part) continue;
      if (part === 'Low:' || part === 'Borderline:') node.appendChild(el('b', null, part));
      else node.appendChild(document.createTextNode(part));
    }
    return node;
  }
  // A sentence whose opening words are set in bold: lead is a RegExp matched at the start.
  function leadText(node, text, lead) {
    const t = str(text);
    const m = lead ? lead.exec(t) : null;
    if (m && m.index === 0 && m[0]) { node.appendChild(el('b', null, m[0].trimEnd())); node.appendChild(document.createTextNode((/\s$/.test(m[0]) ? ' ' : '') + t.slice(m[0].length))); }
    else node.appendChild(document.createTextNode(t));
    return node;
  }
  // One phrase inside a sentence in bold.
  function phraseText(node, text, phrase) {
    const t = str(text);
    const i = t.indexOf(phrase);
    if (i < 0) { node.appendChild(document.createTextNode(t)); return node; }
    node.append(document.createTextNode(t.slice(0, i)), el('b', null, phrase), document.createTextNode(t.slice(i + phrase.length)));
    return node;
  }

  // ---------- the guided job, as far as this tab needs it ----------
  // Where one of the three low-spec steps sits in the job that is running:
  // { n, total, name }, or null with no job, or a job without that step.
  function stepOf(which) {
    try {
      const J = window.TMJobs;
      const job = J && J.active ? J.active() : null;
      if (!job) return null;
      const info = J.stepInfo ? J.stepInfo(STEP_OF[which]) : null;
      if (info && Number.isInteger(info.n) && info.n > 0 && Number.isInteger(info.total)) return { n: info.n, total: info.total, name: str(job.name) };
      const rep = J.forReport ? J.forReport() : null;
      if (!rep || !Array.isArray(rep.groups)) return null;
      const ids = [];
      for (const g of rep.groups) for (const x of arr(g.steps)) ids.push(x.id);
      const n = ids.indexOf(STEP_OF[which]) + 1;
      return n ? { n, total: ids.length, name: str(job.name) } : null;
    } catch { return null; }
  }
  // "step 17", or 0 when there is no job or the job has no such step.
  function stepNo(which) { const x = stepOf(which); return x ? x.n : 0; }
  function waitsAt(which, fallback) {
    const n = stepNo(which);
    return n ? 'The job waits at step ' + n + '.' : str(fallback);
  }
  function pickedUp() {
    const x = stepOf('after');
    if (!x || !x.name) return '';
    let tk = null;
    try { tk = window.activeTicket && window.activeTicket.get ? window.activeTicket.get() : null; } catch { tk = null; }
    const num = tk && /^\d{1,12}$/.test(String(tk.number)) ? String(tk.number) : '';
    return x.name + (num ? ' for ticket ' + num : '') + ' was picked up where it left off: step ' + x.n + ' of ' + x.total + '.';
  }
  function openTab(tab) {
    if (!/^[a-z]{2,20}$/.test(str(tab))) return;
    const b = document.querySelector('.tab[data-tab="' + tab + '"]');
    if (b) b.click();
  }
  async function openWindows(token) {
    if (!/^[a-z-]{2,30}$/.test(str(token)) || !(window.sys && window.sys.open)) { toast('That Windows page could not be opened from here. Open it from the Start menu.', true); return; }
    try { await window.sys.open(token); } catch { toast('That Windows page could not be opened. Open it from the Start menu.', true); }
  }

  // ---------- talking to main ----------
  async function refresh() {
    if (st.statusBusy) { st.again = true; return; }
    st.statusBusy = true;
    const r = await call('status');
    st.statusBusy = false;
    if (r.ok && r.data) {
      st.status = r.data;
      // A reading that ended with nothing to show is remembered here, not drawn from main again.
      const rv = r.data.reading;
      if (rv && (rv.stage === 'cancelled' || rv.stage === 'failed') && !st.ended && st.screen === 'reading') st.ended = { which: rv.which, text: rv.stage === 'failed' ? str(rv.error) : str(rv.line), bad: rv.stage === 'failed' };
      if (r.data.stage !== 'before') st.skipBefore = false;
      render();
    } else if (!st.status) {
      setErr(errOf(r, 'Low-spec PC could not be read. Close TM Toolset, open it again from the stick, then try once more.'));
    }
    if (st.again) { st.again = false; refresh(); }
  }
  let refreshT = 0;
  function refreshSoon() { clearTimeout(refreshT); refreshT = setTimeout(refresh, 60); }

  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'reading' && ev.reading && typeof ev.reading === 'object') {
      if (!st.status) return;
      const v = ev.reading;
      st.status.reading = v;
      // Not on screen: it is drawn, and main is asked again, when the tab is next opened.
      if (!shown()) { if (v.stage === 'cancelled' || v.stage === 'failed') st.status.reading = null; return; }
      // A new reading changes the result: the copy kept here is thrown away, so it is worked out again.
      if (v.stage === 'done') { st.result = null; say(v.badge + '. ' + str(v.line)); refresh(); return; }
      if (v.stage === 'cancelled' || v.stage === 'failed') { st.ended = { which: v.which, text: v.stage === 'failed' ? str(v.error) : str(v.line), bad: v.stage === 'failed' }; refresh(); return; }
      render();
    } else if (ev.type === 'apply') {
      if (st.applying && ev.line && typeof ev.line === 'object') addLog(ev.line, ev.progress);
    } else if (ev.type === 'changed') {
      if (shown()) refreshSoon(); else st.dirty = true;
    }
  }

  async function startReading(which) {
    if (st.busy) return;
    st.busy = 'start'; setErr('');
    const r = await call('startReading', which);
    st.busy = '';
    if (!r.ok) { setErr(errOf(r, 'The reading could not be started. Close TM Toolset, open it again from the stick, then try once more.')); return; }
    st.dismissed = false; st.ended = null; st.said = '';
    if (st.status) st.status.reading = r.data;
    wantFocus = true;
    render();
    refreshSoon();
  }
  async function stopReading() {
    if (st.busy) return;
    st.busy = 'stop';
    const r = await call('stopReading');
    st.busy = '';
    if (!r.ok) { setErr(errOf(r, 'The reading could not be stopped. Wait a moment, then press Stop again.')); return; }
    const v = r.data || {};
    st.ended = { which: v.which === 'after' ? 'after' : 'before', text: str(v.line) || 'The reading was stopped. No figure was taken.', bad: false };
    if (st.status) st.status.reading = v;
    say(st.ended.text);
    wantFocus = true;
    render();
    refreshSoon();
  }
  async function restartNow(statusNode, buttons) {
    if (st.busy || st.restarting) return;
    // Windows closes every open program without asking, so this is never one click.
    let ok = false;
    if (window.tmConfirm) {
      ok = await window.tmConfirm({
        title: 'Restart this PC now?',
        message: 'Windows restarts in 5 seconds and closes every program that is open, without asking.',
        note: 'Save anything open on this PC first. TM Toolset has already saved where this run has got to.',
        okLabel: 'Restart now',
      });
    }
    if (!ok || st.busy || st.restarting) return;
    st.busy = 'restart'; setErr('');
    const r = await call('restartNow');
    st.busy = '';
    if (!r.ok) { setErr(errOf(r, 'The restart could not be started. Restart from the Start menu instead: Power, then Restart.')); return; }
    st.restarting = true;
    const secs = r.data && Number.isInteger(r.data.inSeconds) ? r.data.inSeconds : 5;
    const msg = 'Restarting this PC in ' + secs + ' seconds.';
    for (const b of buttons) b.disabled = true;
    if (statusNode) statusNode.textContent = msg;
    say(msg);
  }
  async function loadList(force) {
    if (st.listBusy) return;
    if (!force && st.list && Date.now() - st.listAt < LIST_KEEP_MS) return;
    st.listBusy = true; st.listErr = '';
    render();
    const r = await call('list');
    st.listBusy = false;
    if (r.ok && r.data) {
      st.list = r.data; st.listAt = Date.now();
      // Ticks the technician has already moved are kept; a row that has gone is forgotten.
      const keep = new Map();
      for (const row of arr(r.data.rows)) if (typeof row.id === 'string' && st.ticks.has(row.id)) keep.set(row.id, st.ticks.get(row.id));
      st.ticks = keep;
    } else {
      st.listErr = errOf(r, 'The list of changes could not be read. Press Try again.');
    }
    render();
  }
  // The reading's own timings, as main gives them (the usual ones if it does not).
  function minutes(v, usual) { return Number.isInteger(v) && v > 0 && v < 600 ? v : usual; }
  function ticked(row) { return st.ticks.has(row.id) ? st.ticks.get(row.id) : row.ticked === true; }
  function chosen() { return st.list ? arr(st.list.rows).filter(ticked).map((r) => r.id).filter((id) => typeof id === 'string') : []; }
  function restoreOn() { return st.restore === null ? !!(st.list && st.list.restorePoint && st.list.restorePoint.ticked) : st.restore; }

  // Nothing ticked (or nothing to offer): the same button goes on to the restart
  // and the after reading, with nothing changed. Windows is not asked anything.
  function canGoOn() { const s = st.status; return !!(s && s.before && s.stage === 'changes'); }
  async function goOnWithout() {
    if (st.busy || st.applying || st.listBusy || !canGoOn()) return;
    // One press must not close the list by mistake: it is asked first.
    let ok = false;
    if (window.tmConfirm) {
      ok = await window.tmConfirm({
        title: 'Go on without changes?',
        message: 'Nothing is switched off on this PC. Restart it next: the after reading then shows what the rest of the work did.',
        note: 'This list is not offered again in this run.',
        okLabel: 'Go on without changes',
      });
    }
    if (!ok || st.busy || st.applying || st.listBusy || !canGoOn()) return;
    st.busy = 'apply'; setErr(''); st.note = '';
    const r = await call('apply', { ids: [], restorePoint: false });
    st.busy = '';
    wantFocus = true;
    if (!r.ok) { setErr(errOf(r, 'That could not be saved. Check the stick is plugged in, then try again.')); paintCount(); return; }
    st.list = null; st.listAt = 0; st.ticks = new Map(); st.restore = null;
    say(str(r.data && r.data.headline));
    await refresh();
  }
  async function applyNow() {
    const ids = chosen();
    if (!ids.length) { await goOnWithout(); return; }
    if (st.busy || st.applying || st.listBusy || (st.list && st.list.blocked)) return;
    setErr(''); st.note = '';
    st.applying = { of: ids.length, done: 0, lines: [] };
    wantFocus = true;
    render();
    // Only the ids, and whether to make a restore point.
    const r = await call('apply', { ids, restorePoint: restoreOn() });
    st.applying = null;
    wantFocus = true;
    if (!r.ok) {
      setErr(errOf(r, 'The changes could not be started, so nothing was changed. Press Refresh, then choose again.'));
      render();
      return;
    }
    // The list has been used: main wants it read again before another apply.
    st.list = null; st.listAt = 0; st.ticks = new Map(); st.restore = null;
    const d = r.data || {};
    say(str(d.headline));
    if (!d.restart) st.note = [str(d.headline), str(d.line)].filter(Boolean).join(' ');
    await refresh();
  }
  function addLog(line, progress) {
    const a = st.applying;
    if (!a) return;
    a.lines.push({ time: str(line.time), text: str(line.text), state: line.state === 'bad' ? 'bad' : 'ok' });
    if (progress && Number.isInteger(progress.done)) a.done = progress.done;
    if (progress && Number.isInteger(progress.of) && progress.of > 0) a.of = progress.of;
    if (st.screen === 'applying' && st.run) paintLog();
  }

  // An undo record with no finished change to a setting in it.
  const noRows = (date) => (str(date) ? 'On ' + date + ' ' : '') + 'TM Toolset started an undo record on this PC with no finished change to a setting in it (for example, System Restore was switched on, or a change was stopped part way)';
  // The outcome of the last Apply or put back is not known: main sends no count (count: null), so none is said.
  const notKnown = (date) => 'TM Toolset has an undo record on this PC' + (str(date) ? ' from ' + date : '') + '. How many settings are changed now is not known';
  async function putBack(opener) {
    const s = st.status;
    const pb = (s && s.waiting && s.waiting.putBack) || (st.list && st.list.putBack) || (st.result && st.result.putBack) || null;
    if (!pb || typeof pb.id !== 'string' || st.busy) return;
    const n = Number.isInteger(pb.count) ? pb.count : 0;
    const what = n + ' ' + plural(n, 'setting', 'settings');
    const when = str(pb.date) ? ' on ' + pb.date : '';
    let ok = false;
    if (window.tmConfirm) {
      ok = await window.tmConfirm({
        title: 'Put everything back?',
        // A record that holds no finished change to a setting (System Restore was switched on for a restore point that then failed, say) is not "0 settings".
        message: pb.count === null
          ? notKnown(pb.date) + '. Each one that is still as we left it goes back to how it was before.'
          : n > 0
            ? 'TM Toolset changed ' + what + ' on this PC' + when + '. Each one that is still as we left it goes back to how it was before.'
            : noRows(pb.date) + '. Anything in it goes back to how it was before, if it is still as we left it.',
        note: 'Anything Windows or the customer has changed since is left alone and listed. Removed programs are not part of this. If System Restore was off before and TM Toolset switched it on, it is switched off again, which removes the restore point TM Toolset made; it stays on if the PC now holds any other restore point. A restart is needed afterwards.',
        okLabel: pb.count === null ? 'Put everything back' : n > 0 ? 'Put back ' + what : 'Put it back',
      });
    }
    if (!ok) return;
    st.busy = 'putback'; setErr('');
    if (opener) opener.disabled = true;
    say('Putting the settings back.');
    const r = await call('putBack', pb.id);
    st.busy = '';
    if (opener) opener.disabled = false;
    if (!r.ok) { setErr(errOf(r, 'Putting back could not be started, so nothing was changed. Close TM Toolset, open it again from the stick, then try once more.')); return; }
    st.list = null; st.listAt = 0; st.result = null; st.note = '';
    say(str(r.data && r.data.headline));
    wantFocus = true;
    await refresh();
  }
  async function finishWithoutFigures() {
    if (st.busy) return;
    st.busy = 'finish'; setErr('');
    const r = await call('finishWithoutFigures');
    st.busy = '';
    if (!r.ok) { setErr(errOf(r, 'That could not be saved. Check the stick is plugged in, then try again.')); return; }
    st.result = r.data || null;
    st.ended = null;
    wantFocus = true;
    await refresh();
  }
  async function loadResult() {
    if (st.resultBusy) return;
    st.resultBusy = true; st.resultErr = '';
    const r = await call('result');
    st.resultBusy = false;
    if (r.ok && r.data) st.result = r.data; else st.resultErr = errOf(r, 'The result could not be read. Press Try again.');
    render();
  }
  async function setReport(leaveOut) {
    if (st.busy) return;
    st.busy = 'report'; setErr('');
    const r = await call('setReport', { leaveOut });
    st.busy = '';
    if (!r.ok) { setErr(errOf(r, 'That could not be saved. Check the stick is plugged in, then try again.')); return; }
    // The new answer is fetched before the screen is drawn again, so the button keeps the focus.
    await loadResult();
    await refresh();
  }

  // ---------- which screen ----------
  function stuckReading(s) {
    const r = s.reading;
    if (!r || st.dismissed) return null;
    if (RUNNING.includes(r.stage)) return r;
    if (!STUCK.includes(r.stage)) return null;
    if (r.which === 'after') return s.stage === 'after' || (s.stage === 'result' && r.stage === 'restart-first') ? r : null;
    if (s.stage === 'before') return st.skipBefore ? null : r;
    return s.stage === 'changes' ? r : null;
  }
  function pick(s) {
    if (!s.available) return 'off';
    if (st.applying) return 'applying';
    const r = stuckReading(s);
    if (r) return 'reading';
    if (s.backResult && s.back && s.stage === 'result') return 'back';
    if (s.stage === 'before') return st.skipBefore ? 'changes' : 'start';
    if (s.stage === 'changes') return 'changes';
    if (s.stage === 'restart') return 'applied';
    if (s.stage === 'after') return 'after';
    return 'result';
  }

  // ---------- drawing ----------
  let wantFocus = false;
  // Swap the screen. Focus follows only when it was inside the old screen (or a
  // button here caused the change), and then it goes to the new screen's heading.
  function show(key, sig, build) {
    const body = $('lsBody');
    if (!body) return false;
    if (st.screen === key && st.sig === sig) return false;
    const moved = st.screen !== key;
    const active = document.activeElement;
    const inside = !!active && body.contains(active);
    const keep = !moved && inside && active.dataset ? active.dataset.lsKey : '';
    const scroller = $('appMain') || panel();
    const top = scroller ? scroller.scrollTop : 0;
    const frag = document.createDocumentFragment();
    build(frag);
    body.replaceChildren(frag);
    st.screen = key; st.sig = sig;
    let target = keep ? body.querySelector('[data-ls-key="' + keep + '"]') : null;
    if (!target && (inside || (wantFocus && moved))) target = body.querySelector('[data-ls-focus]') || $('lsTitle');
    wantFocus = false;
    if (target && shown()) { try { target.focus({ preventScroll: !moved }); } catch { /* ignore */ } }
    if (scroller) scroller.scrollTop = moved ? 0 : top;
    return true;
  }
  function focusable(node) { node.tabIndex = -1; node.dataset.lsFocus = '1'; return node; }

  function paintHead(s, withSteps) {
    const intro = $('lsIntro');
    if (intro && str(s.intro)) intro.textContent = s.intro;
    const ol = $('lsSteps');
    if (!ol) return;
    const steps = withSteps ? arr(s.stepper) : [];
    const sig = steps.map((x) => x.id + ':' + x.state).join('|');
    if (ol.dataset.sig !== sig) {
      ol.dataset.sig = sig;
      ol.replaceChildren();
      for (const x of steps) {
        const li = el('li', x.state === 'done' ? 'is-done' : x.state === 'now' ? 'is-now' : '');
        const dot = el('i', null, x.state === 'done' ? '\u2713' : '');
        dot.setAttribute('aria-hidden', 'true');
        li.appendChild(dot);
        li.appendChild(document.createTextNode(str(x.label)));
        // State in words too, not only as a tick or a dot.
        li.appendChild(el('span', 'ls-vh', x.state === 'done' ? ', done' : x.state === 'now' ? ', this stage' : ', to come'));
        if (x.state === 'now') li.setAttribute('aria-current', 'step');
        ol.appendChild(li);
      }
    }
    ol.hidden = !steps.length;
  }

  function sum(kind, icon, line) {
    const box = el('div', 'ls-sum ls-sum--' + kind);
    const ico = el('span', 'ls-sum__ico', icon);
    ico.setAttribute('aria-hidden', 'true');
    const body = el('div', 'ls-sum__body');
    box.append(ico, body);
    if (line != null) body.appendChild(el('p', 'ls-sum__line', line));
    return { box, body };
  }
  function sec(title, small) {
    const h = el('h2', 'ls-sec', title);
    if (small) { h.appendChild(document.createTextNode(' ')); h.appendChild(el('small', null, small)); }
    return h;
  }
  const CHECK_CLASS = { ok: '', bad: 'is-no', wait: 'is-wait', unknown: 'is-unknown', info: 'is-info' };
  const CHECK_WORD = { ok: 'Yes: ', bad: 'No: ', wait: 'Waiting for: ', unknown: 'Not known: ', info: '' };
  function paintCheck(li, c) {
    const state = Object.prototype.hasOwnProperty.call(CHECK_CLASS, c.state) ? c.state : 'unknown';
    li.className = CHECK_CLASS[state];
    li.replaceChildren(el('span', 'ls-vh', CHECK_WORD[state]), document.createTextNode(str(c.text)));
  }
  function checks(list, extra) {
    const ul = el('ul', 'ls-checks' + (extra ? ' ' + extra : ''));
    for (const c of arr(list)) { const li = el('li'); paintCheck(li, c); ul.appendChild(li); }
    return ul;
  }
  function tile(t, waiting) {
    const none = !/\d/.test(str(t.value));
    const box = el('div', 'ls-tile' + (none ? ' ls-tile--none' : waiting ? ' ls-tile--wait' : ''));
    box.appendChild(el('span', 'ls-tile__lbl', str(t.label)));
    const val = el('span', 'ls-tile__val');
    const num = document.createTextNode(str(t.value));
    const unit = el('span');
    val.append(num, unit);
    paintUnit(unit, t.unit);
    const sub = el('span', 'ls-tile__sub', str(t.sub));
    box.append(val, sub);
    let rect = null;
    if (t.id === 'memory') {
      const svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('class', 'ls-meter');
      svg.setAttribute('viewBox', '0 0 100 4');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('aria-hidden', 'true');
      rect = document.createElementNS(SVG, 'rect');
      rect.setAttribute('height', '4');
      rect.setAttribute('width', String(pctOf(t.sub)));
      svg.appendChild(rect);
      box.appendChild(svg);
    }
    return { box, num, unit, sub, rect, waiting };
  }
  // "3.2 of 3.9 GB" is read with its space; "6%" has none.
  function paintUnit(node, unit) {
    const word = /^[A-Za-z]/.test(str(unit));
    const text = (word ? ' ' : '') + str(unit);
    node.className = 'u' + (word ? ' u--word' : '');
    if (node.textContent !== text) node.textContent = text;
  }
  function pctOf(text) { const m = /^(\d{1,3})%/.exec(str(text)); return m ? Math.max(0, Math.min(100, Number(m[1]))) : 0; }
  function paintTile(parts, t) {
    const none = !/\d/.test(str(t.value));
    parts.box.className = 'ls-tile' + (none ? ' ls-tile--none' : parts.waiting ? ' ls-tile--wait' : '');
    parts.num.nodeValue = str(t.value);
    paintUnit(parts.unit, t.unit);
    parts.sub.textContent = str(t.sub);
    if (parts.rect) parts.rect.setAttribute('width', String(pctOf(t.sub)));
  }

  // "This PC is low-spec  Low: ...  [See why]" and the readings it opens.
  function whyParts(frag, detect, bandOf) {
    const d = detect || null;
    const title = str(bandOf && bandOf.title) || str(d && d.title);
    if (!title) return;
    const band = d ? d.band : '';
    const line = el('div', 'ls-whyline' + (band === 'fine' ? ' ls-whyline--fine' : band === 'low' || band === 'borderline' ? '' : ' ls-whyline--flat'));
    line.appendChild(el('span', 'ls-whyline__v', title));
    const why = str(bandOf && bandOf.whyLine) || str(d && d.whyLine) || (band === 'fine' ? str(d && d.countLine) + ' The tab still lets you take a reading.' : '');
    line.appendChild(bandText(el('span', 'ls-whyline__t'), why));
    frag.appendChild(line);
    if (!d || !arr(d.parts).length) return;
    const box = el('section', 'card scard ls-whybox');
    box.id = 'lsWhy';
    box.hidden = !st.whyOpen;
    const v = el('div', 'scard__verdict' + (band === 'fine' ? ' scard__verdict--ok' : ''), title);
    v.appendChild(el('span', 'scard__vsum', str(d.countLine)));
    box.appendChild(v);
    const ul = el('ul', 'ls-why');
    const head = el('li', 'ls-why__head');
    head.append(el('span'), el('span'), el('span', null, 'This PC'), el('span', null, 'Where the lines are'));
    head.setAttribute('aria-hidden', 'true');
    ul.appendChild(head);
    for (const p of arr(d.parts)) {
      const li = el('li');
      li.appendChild(el('span', 'scard__pill scard__pill--' + (p.level === 'low' ? 'bad' : p.level === 'borderline' ? 'warn' : p.level === 'fine' ? 'ok' : 'flat'), str(p.tag)));
      li.appendChild(el('b', null, str(p.label)));
      const mine = el('span');
      mine.append(el('b', null, str(p.head)), document.createTextNode(str(p.detail)));
      li.append(mine, el('span', 'ls-why__band', str(p.lines)));
      ul.appendChild(li);
    }
    box.appendChild(ul);
    const b = btn('btn btn--sm btn--ghost', 'See why', 'why', () => {
      st.whyOpen = !st.whyOpen;
      box.hidden = !st.whyOpen;
      b.setAttribute('aria-expanded', String(st.whyOpen));
    });
    b.setAttribute('aria-expanded', String(st.whyOpen));
    b.setAttribute('aria-controls', 'lsWhy');
    line.appendChild(b);
    frag.appendChild(box);
  }

  // A reading that has been taken: "Fair reading", the six tiles and how it was measured.
  function savedCard(r, onAgain) {
    const card = el('div', 'ls-read');
    const head = el('div', 'ls-read__head');
    head.appendChild(el('h3', null, str(r.head)));
    head.appendChild(el('span', 'ls-read__when', str(r.line)));
    head.appendChild(el('span', 'repairs-state repairs-state--good', str(r.badge)));
    if (onAgain) head.appendChild(btn('btn btn--sm btn--ghost', 'Read again', 'again', onAgain));
    card.appendChild(head);
    const tiles = el('div', 'ls-tiles');
    for (const t of arr(r.tiles)) tiles.appendChild(tile(t, false).box);
    if (tiles.childNodes.length) card.appendChild(tiles);
    if (str(r.footnote)) card.appendChild(el('p', 'ls-foot', r.footnote));
    return card;
  }
  function endedNote(frag, which) {
    const e = st.ended;
    if (!e || e.which !== which || !e.text) return;
    const p = el('p', e.bad ? 'ls-err' : 'ls-quiet ls-endnote');
    if (e.bad) p.append(el('b', null, 'The reading did not work. '), document.createTextNode(e.text));
    else p.textContent = e.text;
    frag.appendChild(p);
    frag.appendChild(el('div', 'ls-gap'));
  }
  function putBackStrip(frag, pb, older) {
    if (!pb || typeof pb.id !== 'string') return;
    const n = Number.isInteger(pb.count) ? pb.count : 0;
    const box = el('div', 'ls-quiet ls-gap');
    box.appendChild(el('b', null, 'Changed here before: '));
    const when = str(pb.date) ? ' on ' + pb.date : '';
    let t = pb.count === null ? notKnown(pb.date) + '.'
      : n > 0 ? 'TM Toolset changed ' + n + ' ' + plural(n, 'setting', 'settings') + ' on this PC' + when + ', and the undo record is still here.'
        : noRows(pb.date) + '. That record is still here.';
    if (older > 0) t += ' ' + older + ' older ' + plural(older, 'record is', 'records are') + ' here too; the newest goes back first.';
    box.appendChild(document.createTextNode(t + ' '));
    box.appendChild(btn('btn btn--sm btn--ghost', 'Put everything back', 'putback', (e) => putBack(e.currentTarget)));
    frag.appendChild(box);
  }
  // Restart now / Restart later, with a line that says what waits.
  function restartButtons(acts, hint, laterSays) {
    const status = el('span', 'ls-sum__hint', hint);
    const now = btn('btn btn--primary', 'Restart now', 'restart-now');
    const later = btn('btn btn--ghost', 'Restart later', 'restart-later', laterSays);
    now.addEventListener('click', () => restartNow(status, [now, later]));
    if (st.restarting) { now.disabled = true; later.disabled = true; status.textContent = 'Restarting this PC.'; }
    acts.append(now, later, status);
    return acts;
  }

  // ---- off: TM Rescue, or not Windows ----
  function drawOff(s) {
    show('off', str(s.reason), (f) => {
      const { box, body } = sum('flat', 'i', 'Low-spec PC cannot be used here');
      focusable(body.firstChild);
      body.appendChild(el('p', null, str(s.reason) || 'Low-spec PC needs Windows.'));
      f.appendChild(box);
    });
  }

  // ---- stage "before": say what the band is, and offer the reading ----
  function drawStart(s) {
    const pb = s.waiting && s.waiting.putBack;
    const sig = JSON.stringify([s.detect, pb, st.ended, s.run]);
    show('start', sig, (f) => {
      whyParts(f, s.detect, null);
      endedNote(f, 'before');
      const card = el('div', 'ls-read');
      const head = el('div', 'ls-read__head');
      head.appendChild(focusable(el('h3', null, 'Idle reading: before')));
      card.appendChild(head);
      card.appendChild(el('p', 'ls-foot', 'What this PC uses with nothing open, before any change. If the PC has not just been restarted it asks for a restart first, and then starts by itself when TM Toolset is opened again. About 15 minutes: 10 for the PC to settle, 3 to read. Hands off. Nothing is changed by a reading.'));
      const acts = el('div', 'ls-sum__acts');
      acts.appendChild(btn('btn btn--primary', 'Take the before reading', 'start', () => startReading('before')));
      acts.appendChild(btn('btn btn--ghost', 'Choose changes without a reading', 'skip', () => { st.skipBefore = true; wantFocus = true; setErr(''); render(); }));
      card.appendChild(acts);
      card.appendChild(el('p', 'ls-foot', 'Without a before reading the result lists what was changed and shows no before-and-after figures. Changes made on an earlier visit can be put back from the list of changes.'));
      f.appendChild(card);
      putBackStrip(f, pb, 0);
    });
  }

  // ---- a reading under way, or one that ended without a figure ----
  function readingShape(v) {
    const c = v.cause || null;
    const grp = v.stage === 'checking' ? 'checking' : v.stage === 'restart-first' ? 'restart' : v.stage === 'stopped' ? 'stopped' : c ? 'cause' : 'card';
    return [v.which, grp, v.stage === 'reading' ? 'r' : 'w', c ? c.id : '', c && c.fix ? str(c.fix.button) + '|' + str(c.fix.open) : '', v.progress ? 'p' : '', v.stage === 'reading' ? arr(v.tiles).map((t) => t.id).join(',') : '', arr(v.checks).length, v.canStop ? 's' : ''].join('~');
  }
  function drawReading(s, v) {
    const shape = readingShape(v) + '~' + (s.effects ? JSON.stringify(s.effects) : '') + '~' + (v.stage === 'restart-first' ? JSON.stringify(v.restart) : '');
    const fresh = show('reading', shape, (f) => buildReading(f, s, v));
    if (!fresh) patchReading(v);
    // The main sentence changes about once a minute: that is how often it is said.
    // Once "Restart now" is pressed the last thing said stays "Restarting this PC in 5 seconds."
    if (st.restarting) return;
    say(v.stage === 'restart-first' && v.restart ? str(v.restart.title) + '. ' + str(v.restart.text) : [str(v.line), v.cause ? str(v.cause.text) : ''].filter(Boolean).join(' '));
  }
  function buildReading(f, s, v) {
    const rd = { v: null };
    st.rd = rd;
    const after = v.which === 'after';
    if (after) { const line = pickedUp(); if (line) { const p = sum('flat', '\u2713', null); p.body.appendChild(el('p', null, line)); f.appendChild(p.box); f.appendChild(el('div', 'ls-gap')); } }
    const stopBtn = () => btn('btn btn--sm btn--ghost', 'Stop', 'stop', stopReading);
    if (v.stage === 'checking') {
      const b = el('div', 'ls-busy');
      const sp = el('div', 'spinner'); sp.setAttribute('aria-hidden', 'true');
      rd.line = focusable(el('span', null, str(v.line) || 'Checking this PC.'));
      b.append(sp, rd.line);
      f.appendChild(b);
    } else if (v.stage === 'restart-first') {
      const r = v.restart || {};
      const { box, body } = sum('flat', '\u21bb', str(r.title) || 'Restart first');
      focusable(body.firstChild);
      body.appendChild(el('p', null, str(r.text)));
      if (str(r.sub)) body.appendChild(el('p', 'muted', r.sub));
      restartButtons(body.appendChild(el('div', 'ls-sum__acts')), waitsAt(v.which, ''), () => { st.dismissed = true; wantFocus = true; render(); });
      f.appendChild(box);
      rd.checks = f.appendChild(checks(v.checks, 'ls-gap'));
    } else if (v.stage === 'stopped' || v.cause) {
      // Something is in the way: say what, and never a figure.
      const { box, body } = sum('warn', '!', str(v.line));
      rd.line = focusable(body.firstChild);
      rd.cause = body.appendChild(el('p', null, v.cause ? str(v.cause.text) : ''));
      rd.sub = body.appendChild(el('p', 'muted', str(v.sub)));
      f.appendChild(box);
      rd.checks = f.appendChild(checks(v.checks, 'ls-gap'));
      f.appendChild(sec('What you can do'));
      const ways = el('div', 'ls-list');
      const way = (title, text) => { const row = el('div', 'ls-else'); const t = el('div', 'ls-else__text'); t.append(el('b', null, title), el('span', null, text)); row.appendChild(t); ways.appendChild(row); return row; };
      if (v.stage !== 'stopped') {
        const w = way('Wait', 'Nothing to press. It takes the reading by itself as soon as the PC is quiet. If it is still busy ' + minutes(v.limitMin, 30) + ' minutes after sign-in, it stops and no figure is shown.');
        rd.trying = w.appendChild(el('span', 'ls-else__state', v.cause ? str(v.cause.trying) : ''));
      }
      const fix = v.cause && v.cause.fix;
      if (fix && (str(fix.title) || str(fix.text))) {
        const w = way(str(fix.title), str(fix.text));
        if (str(fix.button) && str(fix.open)) w.appendChild(btn('btn btn--sm btn--ghost', fix.button, 'fix', () => openWindows(fix.open)));
      }
      if (v.stage === 'stopped') {
        const w = way('Restart and try again', 'A reading can be tried again after a restart. Use Restart, not Shut down.');
        const acts = el('span', 'ls-sum__acts');
        restartButtons(acts, '', () => { st.dismissed = true; wantFocus = true; render(); });
        w.appendChild(acts);
      }
      if (after ? s.after : s.before) {
        // A reading of this kind was taken earlier: this try can simply be dropped.
        if (v.canStop) {
          const w = way('Keep the reading already taken', 'Stop this try. The ' + (after ? 'after' : 'before') + ' reading taken earlier stays as it is.');
          w.appendChild(stopBtn());
        }
      } else if (after) {
        const w = way('Finish without an after reading', 'The report lists what was changed and shows no before-and-after figures. It never fills the gap with a guess.');
        w.appendChild(btn('btn btn--sm btn--ghost', 'Finish without figures', 'finish', finishWithoutFigures));
        // What the customer's report will say then, in main's own words.
        rd.then = el('p', 'ls-quiet ls-gap');
        rd.then.hidden = true;
        thenLine(rd);
      } else if (s.stage === 'before') {
        const w = way('Go on without a before reading', 'The result then lists what was changed and shows no before-and-after figures. It never fills the gap with a guess.');
        w.appendChild(btn('btn btn--sm btn--ghost', 'Choose changes without a reading', 'skip', async () => {
          if (RUNNING.includes(v.stage)) { const r = await call('stopReading'); if (!r.ok) { setErr(errOf(r, 'The reading could not be stopped. Wait a moment, then try again.')); return; } if (st.status) st.status.reading = r.data; }
          st.skipBefore = true; st.ended = null; wantFocus = true; render();
        }));
      }
      f.appendChild(ways);
      if (rd.then) f.appendChild(rd.then);
    } else {
      const reading = v.stage === 'reading';
      const card = el('div', 'ls-read');
      const head = el('div', 'ls-read__head');
      head.appendChild(focusable(el('h3', null, str(v.head))));
      rd.since = head.appendChild(el('span', 'ls-read__when', str(v.since)));
      rd.badge = head.appendChild(el('span', 'repairs-state repairs-state--run', str(v.badge)));
      card.appendChild(head);
      const wait = el('div', 'ls-wait');
      const sp = el('div', 'spinner'); sp.setAttribute('aria-hidden', 'true');
      const text = el('div', 'ls-wait__text');
      rd.line = text.appendChild(el('p', 'ls-wait__line', str(v.line)));
      rd.sub = text.appendChild(el('p', 'ls-wait__sub', str(v.sub)));
      if (v.progress) {
        rd.bar = document.createElement('progress');
        rd.bar.className = 'ls-wait__bar';
        rd.bar.max = 100;
        text.appendChild(rd.bar);
      }
      wait.append(sp, text);
      if (v.canStop) wait.appendChild(stopBtn());
      card.appendChild(wait);
      if (reading) {
        // The figures so far, only once the three minutes are under way.
        const tiles = el('div', 'ls-tiles');
        rd.tiles = arr(v.tiles).map((t) => { const p = tile(t, true); tiles.appendChild(p.box); return p; });
        if (rd.tiles.length) card.appendChild(tiles);
        f.appendChild(card);
        rd.checks = f.appendChild(checks(v.checks, 'ls-gap'));
      } else {
        rd.checks = card.appendChild(checks(v.checks));
        f.appendChild(card);
      }
    }
    if (after && s.effects) effectsPart(f, s.effects);
    patchReading(v);
  }
  function patchReading(v) {
    const rd = st.rd;
    if (!rd) return;
    const set = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
    if (v.stage !== 'restart-first') set(rd.line, str(v.line) || (v.stage === 'checking' ? 'Checking this PC.' : ''));
    set(rd.sub, str(v.sub));
    set(rd.since, str(v.since));
    set(rd.badge, str(v.badge));
    if (rd.cause) set(rd.cause, v.cause ? str(v.cause.text) : '');
    if (rd.trying) set(rd.trying, v.cause ? str(v.cause.trying) : '');
    if (rd.bar && v.progress) {
      const pct = Math.max(0, Math.min(100, Number(v.progress.pct) || 0));
      if (rd.bar.value !== pct) rd.bar.value = pct;
      rd.bar.setAttribute('aria-label', v.stage === 'reading' ? 'Minute ' + v.progress.minute + ' of ' + v.progress.of + ' of the reading' : v.progress.minute + ' of ' + v.progress.of + ' minutes since sign-in');
    }
    if (rd.tiles) arr(v.tiles).forEach((t, i) => { if (rd.tiles[i]) paintTile(rd.tiles[i], t); });
    if (rd.checks) arr(v.checks).forEach((c, i) => { const li = rd.checks.children[i]; if (li && li.dataset.sig !== c.state + c.text) { li.dataset.sig = c.state + c.text; paintCheck(li, c); } });
  }
  // "On the customer's report then: ...", from what main would put on the report.
  function reportThen(node, R) {
    const rep = R && R.report;
    if (!rep || R.leaveOut === true || rep.include === false) return false;
    const did = arr(rep.whatWeDid).map(str).filter(Boolean);
    const rows = arr(rep.rows).filter((r) => r && str(r.label));
    if (!did.length && !rows.length) return false;
    const quote = (t) => '\u201c' + t + '\u201d';
    const parts = [];
    if (did.length) parts.push(quote(rows.length ? did[0].replace(/\.$/, '') : did[0]));
    if (rows.length) parts.push('the ' + plural(rows.length, 'row', 'rows') + ' ' + rows.map((r) => quote(r.label + ' ' + str(r.before) + ' \u2192 ' + str(r.after))).join(' and '));
    let t = parts.join(' and ');
    if (rows.length) t += '.';
    if (R.fair !== true) t += ' The before-and-after rows for memory and the disk are left out.';
    else if (!rows.some((r) => r.id === 'memory' || r.id === 'disk')) t += ' No memory or disk rows.';
    if (arr(rep.advisories).length) t += ' The upgrade advice still appears.';
    node.replaceChildren(el('b', null, 'On the customer\u2019s report then:'), document.createTextNode(' ' + t));
    return true;
  }
  async function thenLine(rd) {
    const r = await call('result');
    if (st.rd !== rd || !rd.then || !r.ok || !r.data) return;
    rd.then.hidden = !reportThen(rd.then, r.data);
  }
  function effectsPart(f, e) {
    f.appendChild(sec(str(e.title), str(e.note)));
    if (arr(e.checks).length) f.appendChild(checks(e.checks));
    if (e.sameUser === false) f.appendChild(el('p', 'ls-pin__warn ls-gap', 'A different person is signed in from when the changes were made. Sign in as the same person, then take the after reading.'));
  }

  // ---- choose the changes ----
  function drawChanges(s) {
    const L = st.list;
    const sig = JSON.stringify([L ? st.listAt : 0, st.listBusy, st.listErr, s.detect && s.detect.band, st.ended, st.note, s.stage, s.stage === 'changes' ? s.applyResult : null]);
    const fresh = show('changes', sig, (f) => buildChanges(f, s, L));
    if (fresh || L) paintCount();
    if (!L && !st.listBusy && !st.listErr) loadList(false);
  }
  function buildChanges(f, s, L) {
    whyParts(f, s.detect, L && L.band);
    endedNote(f, 'before');
    // An apply that changed nothing leaves the stage here: say what happened, with the by-hand routes.
    const last = s.stage === 'changes' ? s.applyResult : null;
    if (last) {
      const warn = last.mark === 'warn';
      const top = sum(warn ? 'warn' : 'flat', warn ? '!' : 'i', str(last.headline));
      focusable(top.body.firstChild);
      if (str(last.line)) top.body.appendChild(el('p', 'muted', last.line));
      f.appendChild(top.box);
      if (arr(last.notChanged).length) { f.appendChild(sec('Could not be changed', String(last.notChanged.length))); f.appendChild(resultRows(last.notChanged, 'Not changed', 'warn')); }
      if (arr(last.already).length) { f.appendChild(sec('Already off', String(last.already.length))); f.appendChild(resultRows(last.already, 'No change', 'flat')); }
      f.appendChild(el('div', 'ls-gap-lg'));
    } else if (st.note) { f.appendChild(el('p', 'ls-quiet', st.note)); f.appendChild(el('div', 'ls-gap')); }
    const before = (L && L.before) || s.before;
    if (before) f.appendChild(savedCard(before, () => startReading('before')));
    else {
      const q = el('div', 'ls-quiet');
      q.appendChild(el('b', null, 'No before reading. '));
      q.appendChild(document.createTextNode('The result will list what was changed and show no before-and-after figures. '));
      q.appendChild(btn('btn btn--sm btn--ghost', 'Take the before reading', 'start', () => { st.skipBefore = false; startReading('before'); }));
      f.appendChild(q);
    }
    if (!L) {
      if (st.listErr) {
        const p = el('p', 'ls-err ls-gap-lg');
        p.append(el('b', null, 'The list could not be read. '), document.createTextNode(st.listErr));
        f.appendChild(p);
        f.appendChild(btn('btn btn--ghost', 'Try again', 'refresh', () => loadList(true)));
      } else {
        const b = el('div', 'ls-busy');
        const sp = el('div', 'spinner'); sp.setAttribute('aria-hidden', 'true');
        b.append(sp, focusable(el('span', null, 'Reading what starts with this PC, and its settings. This takes a few seconds. Nothing is changed.')));
        f.appendChild(b);
      }
      return;
    }
    const h = sec(str(L.title) || 'Changes to choose', str(L.titleNote));
    focusable(h);
    const re = btn('btn btn--sm btn--ghost', st.listBusy ? 'Reading\u2026' : 'Refresh', 'refresh', () => loadList(true));
    re.disabled = st.listBusy;
    h.appendChild(re);
    f.appendChild(h);
    const rows = arr(L.rows);
    if (rows.length) {
      const pre = el('div', 'db-preset');
      const text = el('span', 'db-preset__text');
      text.id = 'lsSummary';
      paintSummary(text);
      pre.appendChild(text);
      pre.appendChild(btn('btn btn--sm btn--ghost', 'Untick all', 'untick', toggleAll));
      f.appendChild(pre);
      f.appendChild(phraseText(el('p', 'ls-foot'), L.note, 'Using now'));
    } else if (str(L.summary)) {
      f.appendChild(el('p', 'ls-quiet', L.summary));
    }
    const extras = arr(L.notOffered).map(str).filter(Boolean);
    const groups = arr(L.groups);
    const extrasAt = groups.some((g) => g.id === 'windows' && rows.some((r) => r.group === 'windows')) ? 'windows' : '';
    let n = 0;
    for (const g of groups) {
      const mine = rows.filter((r) => r.group === g.id);
      if (!mine.length) continue;
      const cat = el('div', 'ls-cat');
      cat.appendChild(el('h3', null, str(g.title)));
      cat.appendChild(el('small', null, str(g.note)));
      if (g.using) cat.appendChild(el('small', 'ls-usehead', 'Using now'));
      f.appendChild(cat);
      const list = el('div', 'ls-list');
      for (const r of mine) list.appendChild(changeRow(r, ++n));
      if (g.id === 'startup' && str(L.leftOn)) list.appendChild(leadText(el('div', 'ls-quiet'), L.leftOn, /^Left switched on:\s/));
      if (g.id === extrasAt) for (const t of extras) list.appendChild(leadText(el('div', 'ls-quiet'), t, /^[^.:]{1,60}: (?:not offered|already switched off)\.\s?/));
      f.appendChild(list);
    }
    if (!extrasAt && extras.length) {
      const list = el('div', 'ls-list ls-gap');
      for (const t of extras) list.appendChild(leadText(el('div', 'ls-quiet'), t, /^[^.:]{1,60}: (?:not offered|already switched off)\.\s?/));
      f.appendChild(list);
    }
    const P = L.pointers;
    if (P && arr(P.items).length) {
      const cat = el('div', 'ls-cat');
      cat.appendChild(el('h3', null, str(P.title)));
      cat.appendChild(el('small', null, str(P.note)));
      f.appendChild(cat);
      const list = el('div', 'ls-list');
      for (const it of arr(P.items)) {
        const row = el('div', 'ls-else');
        row.appendChild(el('span', 'scard__pill scard__pill--' + (it.state === 'done' ? 'ok' : 'flat'), it.state === 'done' ? 'Done' : 'To do'));
        const t = el('div', 'ls-else__text');
        t.append(el('b', null, str(it.title)), el('span', null, str(it.text)));
        row.appendChild(t);
        if (str(it.button) && str(it.tab)) row.appendChild(btn('btn btn--sm btn--ghost', it.button, 'ptr-' + str(it.tab), () => openTab(it.tab)));
        list.appendChild(row);
      }
      f.appendChild(list);
    }
    if (arr(L.ready).length) {
      const ready = el('div', 'ls-ready');
      ready.appendChild(el('span', null, 'Ready to apply:'));
      ready.appendChild(checks(L.ready));
      f.appendChild(ready);
    }
    const A = L.leftAlone;
    if (A && (str(A.line) || arr(A.items).length)) {
      const fold = el('div', 'ls-fold');
      const arrow = el('span', 'ls-fold__arrow', st.aloneOpen ? '\u25be' : '\u25b8');
      arrow.setAttribute('aria-hidden', 'true');
      fold.appendChild(arrow);
      fold.appendChild(leadText(el('span', 'ls-fold__t'), A.line, /^[^:]{1,60}:\s/));
      const ul = el('ul', 'ls-alone');
      ul.id = 'lsAlone';
      ul.hidden = !st.aloneOpen;
      for (const it of arr(A.items)) {
        const li = el('li');
        const b = el('b');
        b.append(el('span', 'scard__pill scard__pill--flat', str(it.tag)), document.createTextNode(str(it.title)));
        li.append(b, document.createTextNode(str(it.text)));
        ul.appendChild(li);
      }
      const b = btn('btn btn--sm btn--ghost', st.aloneOpen ? 'Hide' : 'Show', 'alone', () => {
        st.aloneOpen = !st.aloneOpen;
        ul.hidden = !st.aloneOpen;
        b.textContent = st.aloneOpen ? 'Hide' : 'Show';
        arrow.textContent = st.aloneOpen ? '\u25be' : '\u25b8';
        b.setAttribute('aria-expanded', String(st.aloneOpen));
      });
      b.setAttribute('aria-expanded', String(st.aloneOpen));
      b.setAttribute('aria-controls', 'lsAlone');
      b.setAttribute('aria-label', (st.aloneOpen ? 'Hide' : 'Show') + ' what is left alone, and why');
      b.addEventListener('click', () => b.setAttribute('aria-label', (st.aloneOpen ? 'Hide' : 'Show') + ' what is left alone, and why'));
      fold.appendChild(b);
      f.appendChild(fold);
      f.appendChild(ul);
    }
    putBackStrip(f, L.putBack || (s.waiting && s.waiting.putBack), Number.isInteger(L.olderRecords) ? L.olderRecords : 0);
    // Nothing to offer and no before reading: there is nothing to go on to.
    if (!rows.length && !canGoOn()) return;
    // The bar that stays at the bottom of the tab.
    const pin = el('div', 'ls-pin');
    if (rows.length && str(L.blocked)) pin.appendChild(el('p', 'ls-pin__warn', '\u26a0 ' + L.blocked));
    const row = el('div', 'ls-pin__row');
    if (rows.length) {
      const RP = L.restorePoint || {};
      const lab = el('label', 'drv-auto');
      const box = el('input');
      box.type = 'checkbox';
      box.id = 'lsRestore';
      box.checked = restoreOn();
      box.addEventListener('change', () => { st.restore = box.checked; });
      lab.append(box, el('span', null, str(RP.label) || 'Create a System Restore point first (recommended)'));
      lab.id = 'lsRestoreLab';
      row.appendChild(lab);
      if (str(RP.note)) { const note = el('span', 'ls-sum__hint', RP.note); note.id = 'lsRestoreNote'; row.appendChild(note); }
    } else {
      row.appendChild(el('span', 'ls-sum__hint', 'Nothing to switch off on this PC. The after reading still shows what the rest of the work did.'));
    }
    const count = el('span', 'ls-pin__n');
    count.id = 'lsChosen';
    row.appendChild(count);
    const go = btn('btn btn--primary', 'Apply', 'apply', applyNow);
    go.id = 'lsApply';
    row.appendChild(go);
    pin.appendChild(row);
    // (Its words follow the ticks: see paintCount.)
    if (str(L.foot) || rows.length) { const foot = el('p', 'ls-applynote', str(L.foot)); foot.id = 'lsFoot'; pin.appendChild(foot); }
    f.appendChild(pin);
  }
  function changeRow(r, n) {
    const id = 'lsRow' + n;
    const warn = !!str(r.check);
    const row = el('div', 'db-row' + (warn ? ' pv-row--warn' : ''));
    const box = el('input');
    box.type = 'checkbox';
    box.id = id;
    box.dataset.lsId = str(r.id);
    box.dataset.lsKey = 'row-' + str(r.id);
    box.checked = ticked(r);
    box.addEventListener('change', () => { st.ticks.set(r.id, box.checked); paintCount(); });
    row.appendChild(box);
    const info = el('div', 'db-row__info');
    const name = el('div', 'db-row__name');
    const label = el('label', null, str(r.name));
    label.htmlFor = id;
    name.appendChild(label);
    if (str(r.scope)) name.appendChild(el('span', 'db-tag', r.scope));
    if (warn) name.appendChild(el('span', 'db-tag pv-chip--warn', '\u26a0 Check first'));
    info.appendChild(name);
    const says = [];
    const add = (node) => { node.id = id + 'd' + says.length; says.push(node.id); return node; };
    if (str(r.what)) info.appendChild(add(el('div', 'db-row__meta', r.what)));
    if (str(r.loses)) { const lose = add(el('div', 'ls-lose')); lose.append(el('b', null, 'Customer loses:'), document.createTextNode(' ' + r.loses)); info.appendChild(lose); }
    if (warn) info.appendChild(add(el('div', 'pv-warn', '\u26a0 ' + r.check)));
    row.appendChild(info);
    const use = add(el('span', 'ls-use'));
    if (r.feelOnly) use.append(document.createTextNode('Feel only:'), document.createElement('br'), document.createTextNode('not in the figures'));
    else if (str(r.using) && !/\d/.test(r.using)) { use.classList.add('ls-use--none'); use.textContent = r.using; }
    else if (str(r.using)) { use.appendChild(el('b', null, r.using)); if (str(r.usingSub)) use.appendChild(document.createTextNode(r.usingSub)); }
    else use.textContent = 'Not measured on its own';
    row.appendChild(use);
    box.setAttribute('aria-describedby', says.join(' '));
    // A click on the row's own space ticks it too, as the other lists do.
    row.addEventListener('click', (e) => { if (e.target === row || e.target === info || e.target === use) { box.checked = !box.checked; box.dispatchEvent(new Event('change')); } });
    return row;
  }
  function toggleAll() {
    if (!st.list) return;
    const any = chosen().length > 0;
    for (const r of arr(st.list.rows)) st.ticks.set(r.id, any ? false : r.ticked === true);
    for (const box of document.querySelectorAll('#lsBody input[data-ls-id]')) { const r = arr(st.list.rows).find((x) => x.id === box.dataset.lsId); if (r) box.checked = ticked(r); }
    paintCount();
  }
  // The line above the list. Main's own words ("6 of 9 are ticked for you: ...")
  // are true only while the ticks are the suggested ones; once the technician
  // has changed them the line says what is ticked now.
  function paintSummary(node) {
    const L = st.list;
    if (!node || !L) return;
    const rows = arr(L.rows);
    const suggested = rows.filter((r) => r.ticked === true).length;
    const asSuggested = rows.every((r) => ticked(r) === (r.ticked === true));
    const n = rows.filter(ticked).length;
    if (asSuggested) {
      const sm = /^([^:]{1,60}:)\s*(.*)$/.exec(str(L.summary));
      if (sm) node.replaceChildren(el('strong', null, sm[1]), document.createTextNode(' ' + sm[2])); else node.textContent = str(L.summary);
      return;
    }
    const lead = n === 0 ? 'Nothing is ticked:' : n + ' of ' + rows.length + ' ' + plural(n, 'is', 'are') + ' ticked, by your own choice:';
    const rest = (n === 0 ? 'nothing will be changed. ' : '') + (suggested ? suggested + ' ' + plural(suggested, 'was', 'were') + ' ticked for you' + (n === 0 ? '; \u201cTick the suggested ones\u201d brings ' + plural(suggested, 'it', 'them') + ' back.' : '.') : 'none was ticked for you.');
    node.replaceChildren(el('strong', null, lead), document.createTextNode(' ' + rest));
  }
  // "6 chosen" and "Apply 6 changes" follow the ticks.
  function paintCount() {
    const n = chosen().length;
    const count = $('lsChosen');
    const go = $('lsApply');
    // Nothing ticked: with a before reading the button goes on to the after reading instead.
    const onward = n === 0 && canGoOn();
    if (count) count.textContent = n + ' chosen';
    if (go) {
      go.textContent = onward ? 'Go on without changes' : 'Apply ' + n + ' ' + plural(n, 'change', 'changes');
      go.disabled = onward ? (st.listBusy || !!st.busy) : (n === 0 || st.listBusy || !!st.busy || !!(st.list && str(st.list.blocked)));
      if (onward) go.setAttribute('aria-label', 'Go on without changes: restart, then take the after reading'); else go.removeAttribute('aria-label');
    }
    const un = document.querySelector('#lsBody [data-ls-key="untick"]');
    if (un) un.textContent = n === 0 ? 'Tick the suggested ones' : 'Untick all';
    paintSummary($('lsSummary'));
    // The restore point and the undo record go with changes. With nothing ticked
    // neither is made, so the bar does not offer the one or promise the other.
    const offered = !!(st.list && arr(st.list.rows).length);
    for (const id of ['lsRestoreLab', 'lsRestoreNote']) { const node = $(id); if (node) node.hidden = offered && n === 0; }
    const foot = $('lsFoot');
    if (foot && offered) {
      foot.textContent = n > 0 ? str(st.list.foot)
        : onward ? 'Nothing is ticked, so nothing is changed and no undo record or restore point is made. The after reading still shows what the rest of the work did.'
          : 'Nothing is ticked, so there is nothing to apply. Tick a change above, or press \u201cTick the suggested ones\u201d.';
      foot.hidden = !foot.textContent;
      // The reason a disabled button is disabled is read out with it.
      if (go) { if (n === 0 && !onward) go.setAttribute('aria-describedby', 'lsFoot'); else go.removeAttribute('aria-describedby'); }
    }
  }

  // ---- applying ----
  function drawApplying() {
    const a = st.applying;
    show('applying', 'of' + a.of, (f) => {
      const run = el('div', 'repairs-runner ls-run');
      const head = el('div', 'repairs-runner__head');
      head.appendChild(focusable(el('h3', null, 'Applying ' + a.of + ' ' + plural(a.of, 'change', 'changes'))));
      const state = el('span', 'repairs-state repairs-state--run');
      state.setAttribute('role', 'status');
      state.setAttribute('aria-live', 'polite');
      head.appendChild(state);
      run.appendChild(head);
      const log = el('pre', 'repairs-log ls-log');
      log.tabIndex = 0;
      log.setAttribute('aria-label', 'What has been done so far');
      run.appendChild(log);
      f.appendChild(run);
      f.appendChild(el('p', 'ls-foot ls-gap', 'Leave TM Toolset open until this finishes. Each change is written, then read back to check Windows accepted it.'));
      st.run = { state, log, n: 0 };
    });
    paintLog();
  }
  function paintLog() {
    const a = st.applying;
    const run = st.run;
    if (!a || !run) return;
    const text = 'Working: ' + Math.min(a.done, a.of) + ' of ' + a.of;
    if (run.state.textContent !== text) run.state.textContent = text;
    for (; run.n < a.lines.length; run.n++) {
      const l = a.lines[run.n];
      run.log.appendChild(document.createTextNode((l.time ? l.time + '  ' : '') + l.text + '\n'));
    }
    run.log.scrollTop = run.log.scrollHeight;
  }

  // ---- changes made: the lists, then "Restart needed" ----
  function resultRows(items, pill, pillKind) {
    const ul = el('ul', 'scard__rows ls-rows');
    for (const it of arr(items)) {
      const li = el('li', 'scard__row');
      li.appendChild(el('span', 'scard__pill scard__pill--' + pillKind, pill));
      li.appendChild(el('span', 'scard__label', str(it.name)));
      const found = el('span', 'scard__found', str(it.text));
      if (str(it.button) && str(it.open)) { found.appendChild(document.createElement('br')); found.appendChild(btn('btn btn--sm btn--ghost', it.button, 'hand-' + str(it.id), () => openWindows(it.open))); }
      li.appendChild(found);
      ul.appendChild(li);
    }
    return ul;
  }
  function drawApplied(s) {
    const A = s.applyResult;
    const ap = s.applied || {};
    const card = (A && A.restart) || (s.waiting && s.waiting.restartCard) || null;
    const pb = s.waiting && s.waiting.putBack;
    show('applied', JSON.stringify([A, ap, card, pb, st.restarting, stepNo('after')]), (f) => {
      const warn = A ? A.mark === 'warn' : ap.refused > 0;
      const top = sum(warn ? 'warn' : 'ok', warn ? '!' : '\u2713', str(A ? A.headline : ap.headline));
      focusable(top.body.firstChild);
      top.body.appendChild(el('p', 'muted', str(A ? A.line : ap.line)));
      if (A && A.saved === false && str(A.savedNote)) top.body.appendChild(el('p', null, A.savedNote));
      f.appendChild(top.box);
      if (A) {
        if (arr(A.changed).length) { f.appendChild(sec(str(A.changedTitle) || 'Changed', A.changed.length + (str(A.changedNote) ? ', ' + A.changedNote : ''))); f.appendChild(resultRows(A.changed, 'Changed', 'ok')); }
        if (arr(A.notChanged).length) { f.appendChild(sec('Could not be changed', String(A.notChanged.length))); f.appendChild(resultRows(A.notChanged, 'Not changed', 'warn')); }
        if (arr(A.already).length) { f.appendChild(sec('Already off', String(A.already.length))); f.appendChild(resultRows(A.already, 'No change', 'flat')); }
      }
      if (!card && !pb) return;
      const c = card || {};
      const box = sum('flat', '\u21bb', str(c.title) || 'Restart needed');
      const n = stepNo('after');
      // The job's step number goes in where main, which does not know it, names the step.
      box.body.appendChild(el('p', null, n ? str(c.text).replace('carries on at \u201c', 'carries on at step ' + n + ', \u201c') : str(c.text)));
      if (str(c.sub)) box.body.appendChild(el('p', 'muted', c.sub));
      const acts = box.body.appendChild(el('div', 'ls-sum__acts'));
      const later = waitsAt('after', c.later);
      restartButtons(acts, later, () => toast(later || 'Restart when you are ready, then open TM Toolset from the stick again.'));
      if (pb) { const sp = el('span', 'ls-sp'); sp.appendChild(btn('btn btn--ghost', 'Put everything back', 'putback', (e) => putBack(e.currentTarget))); acts.appendChild(sp); }
      box.box.classList.add('ls-gap-lg');
      f.appendChild(box.box);
    });
  }

  // ---- after the restart, before the after reading is started ----
  function drawAfter(s) {
    const pb = s.waiting && s.waiting.putBack;
    const line = pickedUp();
    show('after', JSON.stringify([s.effects, pb, st.ended, line, s.applied, !!s.before]), (f) => {
      if (line) { const p = sum('flat', '\u2713', null); p.body.appendChild(el('p', null, line)); f.appendChild(p.box); f.appendChild(el('div', 'ls-gap')); }
      endedNote(f, 'after');
      const card = el('div', 'ls-read');
      const head = el('div', 'ls-read__head');
      head.appendChild(focusable(el('h3', null, 'Idle reading: after')));
      card.appendChild(head);
      const acts = el('div', 'ls-sum__acts');
      if (s.before) {
        // It starts by itself when TM Toolset is opened soon after the restart; this card is what is left when it did not.
        card.appendChild(el('p', 'ls-foot', 'The same idle reading as before, now that this PC has restarted. It starts by itself when TM Toolset is opened within ' + minutes(s.times && s.times.limitMin, 30) + ' minutes of the restart. It has not started here: press the button, and if the PC has been on too long it asks for a restart first. Then it waits until ' + minutes(s.times && s.times.settleMin, 10) + ' minutes after sign-in, and reads for ' + minutes(s.times && s.times.readMin, 3) + ' minutes. Hands off.'));
        acts.appendChild(btn('btn btn--primary', 'Take the after reading', 'start', () => startReading('after')));
        acts.appendChild(btn('btn btn--ghost', 'Finish without figures', 'finish', finishWithoutFigures));
      } else {
        // No before reading was taken: an after reading would have nothing to be compared with.
        card.appendChild(el('p', 'ls-foot', 'No before reading was taken on this PC, so an after reading would have nothing to be compared with and would show no figures. Finish here: the result lists what was changed.'));
        acts.appendChild(btn('btn btn--primary', 'Finish without figures', 'finish', finishWithoutFigures));
      }
      if (pb) { const sp = el('span', 'ls-sp'); sp.appendChild(btn('btn btn--ghost', 'Put everything back', 'putback', (e) => putBack(e.currentTarget))); acts.appendChild(sp); }
      card.appendChild(acts);
      f.appendChild(card);
      if (s.effects) effectsPart(f, s.effects);
    });
  }

  // ---- the result ----
  const MARK = { ok: ['ok', '\u2713'], warn: ['warn', '!'], same: ['flat', '='], none: ['flat', '!'] };
  function drawResult(s) {
    const R = st.result;
    if (!R) {
      show('result', 'wait|' + st.resultErr, (f) => {
        if (st.resultErr) {
          const p = el('p', 'ls-err');
          p.append(el('b', null, 'The result could not be read. '), document.createTextNode(st.resultErr));
          f.appendChild(p);
          f.appendChild(btn('btn btn--ghost', 'Try again', 'retry', loadResult));
          return;
        }
        const b = el('div', 'ls-busy');
        const sp = el('div', 'spinner'); sp.setAttribute('aria-hidden', 'true');
        b.append(sp, focusable(el('span', null, 'Working out the result.')));
        f.appendChild(b);
      });
      if (!st.resultErr) loadResult();
      return;
    }
    say(str(R.headline));
    show('result', JSON.stringify([R, s.back, s.after ? 1 : 0, s.applied ? 1 : 0]), (f) => {
      // Two fair readings, or no figure at all.
      const fair = R.fair === true;
      const m = MARK[R.mark] || MARK.none;
      const top = sum(m[0], m[1], str(R.headline));
      focusable(top.body.firstChild);
      if (str(R.sub)) top.body.appendChild(el('p', null, R.sub));
      f.appendChild(top.box);
      if (s.back) {
        const q = el('p', 'ls-quiet ls-gap');
        q.append(el('b', null, 'Put back since: '), document.createTextNode(s.back.unsure === true
          ? 'the undo record on this PC says so, but TM Toolset did not get the list of what went back. Open the list of changes to see what is switched off now.'
          : s.back.back + ' ' + plural(s.back.back, 'setting', 'settings') + ' put back, ' + s.back.left + ' left as ' + plural(s.back.left, 'it is', 'they are') + '.'));
        f.appendChild(q);
      }
      const rows = fair ? arr(R.rows) : [];
      if (rows.length) {
        f.appendChild(sec('Before and after, at idle'));
        const table = el('table', 'ls-ba');
        table.setAttribute('aria-label', 'Before and after, at idle' + (R.columns ? ': ' + str(R.columns.before) + ' and ' + str(R.columns.after) : ''));
        const thead = el('thead');
        const tr = el('tr');
        const th = (text, small, cls) => { const c = el('th', cls, text); c.scope = 'col'; if (small) c.appendChild(el('small', null, small)); return c; };
        const ar = th('', '', 'ar');
        ar.setAttribute('aria-hidden', 'true');
        tr.append(th('Reading'), th('Before', R.columns ? str(R.columns.before) : ''), ar, th('After', R.columns ? str(R.columns.after) : ''), th('Difference'));
        thead.appendChild(tr);
        table.appendChild(thead);
        const tb = el('tbody');
        for (const r of rows) {
          const row = el('tr');
          const name = el('th', null, str(r.label));
          name.scope = 'row';
          if (r.yourCopyOnly) name.append(document.createTextNode(' '), el('span', 'ls-mine', 'Your copy only'));
          const sub = r.yourCopyOnly ? str(r.note) : [str(r.sub), str(r.note)].filter(Boolean).join(' ');
          if (sub) name.appendChild(el('small', null, sub));
          const cell = (v, small) => { const td = el('td'); const n = el('span', 'num2', str(v)); if (str(small)) { n.appendChild(document.createTextNode(' ')); n.appendChild(el('small', null, small)); } td.appendChild(n); return td; };
          const arrow = el('td', 'ar', '\u2192');
          arrow.setAttribute('aria-hidden', 'true');
          const diff = el('td');
          diff.appendChild(el('span', 'diff' + (r.same ? ' diff--same' : r.better === false ? ' diff--worse' : ''), str(r.diff)));
          row.append(name, cell(r.before, r.beforeSub), arrow, cell(r.after, r.afterSub), diff);
          tb.appendChild(row);
        }
        table.appendChild(tb);
        f.appendChild(table);
      }
      const notes = el('div', 'ls-gap');
      if (fair && str(R.method)) notes.appendChild(el('p', 'ls-foot', R.method));
      if (fair) for (const t of arr(R.leftOut)) notes.appendChild(el('p', 'ls-foot', str(t)));
      if (str(R.between)) notes.appendChild(leadText(el('p', 'ls-foot'), R.between, /^[^:.]{1,60}:\s/));
      if (notes.childNodes.length) f.appendChild(notes);
      if (R.mark !== 'ok') { const then = el('p', 'ls-quiet ls-gap'); if (reportThen(then, R)) f.appendChild(then); }
      const adv = R.advice;
      const tech = adv ? arr(adv.tech) : [];
      if (tech.length) {
        f.appendChild(sec(str(adv.title), str(adv.note)));
        const grid = el('div', 'ls-grid2');
        for (const a of tech.filter((x) => str(x.title))) { const up = el('div', 'ls-up'); up.append(el('b', null, a.title), el('span', null, str(a.text))); grid.appendChild(up); }
        if (grid.childNodes.length) f.appendChild(grid);
        for (const a of tech.filter((x) => !str(x.title))) f.appendChild(el('p', 'ls-foot ls-gap', str(a.text)));
      }
      const acts = el('div', 'ls-acts');
      const T = R.reportToggle;
      if (T && R.counts && (R.counts.done > 0 || fair)) {
        const chip = el('span', 'ls-onrep' + (T.on ? '' : ' ls-onrep--off'));
        const tick = el('i', null, T.on ? '\u2713' : '\u2013');
        tick.setAttribute('aria-hidden', 'true');
        chip.append(tick, document.createTextNode(str(T.label) + ' '));
        chip.appendChild(btn('job-link', str(T.button), 'report', () => setReport(!!T.on)));
        acts.appendChild(chip);
      }
      if (tech.some((x) => x.quote) && window.tmDiagnosis && window.tmDiagnosis.open) acts.appendChild(btn('btn btn--ghost', 'Quote an upgrade', 'quote', (e) => window.tmDiagnosis.open(e.currentTarget)));
      // Only where there is a before reading to compare it with: without one an after reading shows no figures.
      if (s.applied && !s.back && s.before) acts.appendChild(btn('btn btn--ghost', s.after ? 'Read again' : 'Take the after reading', 'again', () => startReading('after')));
      if (s.back || !s.applied) acts.appendChild(btn('btn btn--ghost', 'Start again with a new before reading', 'restart-run', () => startReading('before')));
      const pb = R.putBack || (s.waiting && s.waiting.putBack);
      if (pb) { const sp = el('span', 'ls-sp'); sp.appendChild(btn('btn btn--ghost', 'Put everything back', 'putback', (e) => putBack(e.currentTarget))); acts.appendChild(sp); }
      f.appendChild(acts);
    });
  }

  // ---- everything put back ----
  function drawBack(s) {
    const B = s.backResult;
    show('back', JSON.stringify([B, st.restarting, !!(s.waiting && s.waiting.putBack)]), (f) => {
      const none = !arr(B.back).length && arr(B.left).length > 0;
      const top = sum(none ? 'warn' : 'ok', none ? '!' : '\u2713', str(B.headline));
      focusable(top.body.firstChild);
      top.body.appendChild(el('p', 'muted', str(B.line)));
      if (B.saved === false) top.body.appendChild(el('p', null, 'The undo record on this PC could not be marked as used. Nothing else is affected.'));
      f.appendChild(top.box);
      if (arr(B.back).length) { f.appendChild(sec(str(B.backTitle) || 'Put back', B.back.length + (str(B.backNote) ? ', ' + B.backNote : ''))); f.appendChild(resultRows(B.back, 'Put back', 'ok')); }
      if (arr(B.left).length) { f.appendChild(sec('Left as it is', String(B.left.length))); f.appendChild(resultRows(B.left, 'Not touched', 'flat')); }
      if (arr(B.nothing).length) { f.appendChild(sec('Already back', String(B.nothing.length))); f.appendChild(resultRows(B.nothing, 'No change', 'flat')); }
      for (const t of arr(B.extra)) f.appendChild(el('p', 'ls-foot ls-gap', str(t)));
      // Some rows can still go back another time: the record is kept, and offered again here.
      if (B.stillOpen === true && s.waiting && s.waiting.putBack) {
        const q = el('div', 'ls-quiet ls-gap');
        q.appendChild(el('b', null, 'Not finished: '));
        q.appendChild(document.createTextNode((str(B.stillOpenNote) || 'The undo record stays on this PC, so what was left can be put back another time.') + ' '));
        q.appendChild(btn('btn btn--sm btn--ghost', 'Put everything back', 'putback', (e) => putBack(e.currentTarget)));
        f.appendChild(q);
      }
      const acts = el('div', 'ls-acts');
      if (B.needsRestart) restartButtons(acts, str(B.restartLater), () => toast(str(B.restartLater) || 'Restart when you are ready.'));
      else acts.appendChild(btn('btn btn--ghost', 'Start again with a new before reading', 'restart-run', () => startReading('before')));
      f.appendChild(acts);
    });
  }

  function render() {
    if (!shown()) { st.dirty = true; return; }
    const s = st.status;
    if (!s) return;
    const scr = pick(s);
    // The put-back result is drawn as a later visit: no stage strip above it.
    paintHead(s, scr !== 'off' && scr !== 'back');
    if (scr !== 'result') st.result = null;
    if (scr === 'off') drawOff(s);
    else if (scr === 'applying') drawApplying();
    else if (scr === 'reading') drawReading(s, stuckReading(s));
    else if (scr === 'back') drawBack(s);
    else if (scr === 'start') drawStart(s);
    else if (scr === 'changes') drawChanges(s);
    else if (scr === 'applied') drawApplied(s);
    else if (scr === 'after') drawAfter(s);
    else drawResult(s);
  }

  // ---------- opening the tab ----------
  function open() {
    if (customerView()) return;
    if (!st.opened) {
      st.opened = true;
      const a = api();
      if (a && typeof a.onEvent === 'function') { try { a.onEvent(onEvent); } catch { /* ignore */ } }
    }
    st.dirty = false;
    // The result is worked out again each time the tab is opened: the job may have moved on.
    if (st.screen === 'result' && st.result) loadResult();
    refresh();
  }

  window.addEventListener('DOMContentLoaded', () => {
    const p = panel();
    if (!p) return;
    const nn = $('lsNavNew');
    let seen = false;
    try { seen = localStorage.getItem(SEEN_KEY) === '1'; } catch { /* ignore */ }
    if (nn && !seen) nn.hidden = false;
    const tab = document.querySelector('.tab[data-tab="lowspec"]');
    if (tab) tab.addEventListener('click', () => { if (nn) nn.hidden = true; try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* ignore */ } });
    if (!p.hidden) open();
    new MutationObserver(() => {
      if (p.hidden) return;
      open();
      // Opened from a job step: the button that was pressed has gone, which leaves
      // focus on nothing. It goes to this tab's heading. (A click on the tab keeps its own focus.)
      // The browser only lets go of a hidden button at its next frame, so a button
      // that still holds focus but is no longer on screen counts as nothing too.
      setTimeout(() => {
        const a = document.activeElement;
        if (!shown() || (a && a !== document.body && a.getClientRects().length > 0)) return;
        const t = document.querySelector('#lsBody [data-ls-focus]') || $('lsTitle');
        if (t) { try { t.focus({ preventScroll: true }); } catch { /* ignore */ } }
      }, 0);
    }).observe(p, { attributes: true, attributeFilter: ['hidden'] });
    // "See why" in the job picker and on the Overview: this tab, with the readings open.
    window.addEventListener('tm-lowspec-why', () => {
      st.whyOpen = true;
      const box = $('lsWhy');
      const b = document.querySelector('#lsBody [data-ls-key="why"]');
      if (box) box.hidden = false;
      if (b) { b.setAttribute('aria-expanded', 'true'); try { b.focus(); } catch { /* ignore */ } }
    });
    // Coming back from a customer view: draw what was held back.
    if (window.tmPresent && window.tmPresent.onChange) window.tmPresent.onChange((on) => { if (!on && !p.hidden && st.opened) refresh(); });
  });
})();
