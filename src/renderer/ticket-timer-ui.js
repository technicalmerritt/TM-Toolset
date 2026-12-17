'use strict';

// Labour timer in the ticket bar.
//
// The timer lives in Syncro, not in the app: Start creates a running Syncro
// ticket timer, and it is still running after the app is closed or the stick
// moves to another PC. Nothing is written to localStorage, sessionStorage or a
// file. This file only asks main "is a timer running on this ticket, and for
// how long?" (once when the ticket changes, and when the window gets focus
// again, at most once a minute) and counts on from the answer.
//
// Stop opens a small dialog: the minutes can be corrected before they are
// logged, with a note and a Billable tick. Esc means "Keep running".
(function () {
  const OLD_AFTER_S = 12 * 3600;   // a timer older than this is flagged
  const REFRESH_MS = 60 * 1000;    // focus refresh: at most once a minute
  const MAX_MIN = 1440;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const els = {};
  let ticket = null;     // { id, number } of the active ticket
  let state = null;      // { running, paused, startedAt, billable, chargesOnStop } from main, or null when not known
  let base = null;       // { seconds, at }: elapsed seconds Syncro reported, and when (this PC's clock) it was reported
  let seq = 0;           // bumps when the ticket changes, so late replies are dropped
  let busy = false;      // a start or stop request is in flight
  let checking = false;  // the first question for this ticket has not been answered yet
  let lastAsk = 0;
  let tick = null;
  let dlg = null;        // { ticketId, number, edited, locked, openedAt } while the stop dialog is open
  let asking = false;    // the wrong-customer guard's question is on screen
  const SETTLE_MS = 400; // the stop dialog ignores Enter and stray clicks for this long after it opens

  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function icon(shape) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 10 10');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, shape === 'stop' ? 'rect' : 'path');
    if (shape === 'stop') { p.setAttribute('x', '2'); p.setAttribute('y', '2'); p.setAttribute('width', '6'); p.setAttribute('height', '6'); p.setAttribute('rx', '1'); }
    else p.setAttribute('d', 'M2.5 1.2 8.8 5 2.5 8.8z');
    svg.appendChild(p);
    return svg;
  }
  function toast(msg, isError, ms) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, ms || (isError ? 6000 : 3200));
  }
  function customerView() {
    const p = $('panel-pcbuilder');
    return (window.tmPresent ? window.tmPresent.on() : !!(p && !p.hidden && p.getAttribute('data-view') === 'customer'));
  }
  const api = () => window.syncroTicket;

  // ---- time ----
  function elapsed() {
    if (!base) return 0;
    const extra = state && state.running ? Math.max(0, (Date.now() - base.at) / 1000) : 0;
    return Math.max(0, Math.floor(base.seconds + extra));
  }
  function hmm(sec) {
    const m = Math.floor(sec / 60);
    return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
  }
  function spoken(sec) {
    const m = Math.floor(sec / 60), h = Math.floor(m / 60), r = m % 60;
    const parts = [];
    if (h) parts.push(h + (h === 1 ? ' hour' : ' hours'));
    parts.push(r + (r === 1 ? ' minute' : ' minutes'));
    return parts.join(' ');
  }
  function minutesNow() { return Math.min(MAX_MIN, Math.max(1, Math.round(elapsed() / 60))); }
  function startedText(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms), now = new Date();
    const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((day(now) - day(d)) / 86400000);
    if (days === 0) return 'started today at ' + time;
    if (days === 1) return 'started yesterday at ' + time;
    return 'started on ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' at ' + time;
  }
  function oldText(sec) {
    const h = Math.floor(sec / 3600);
    return 'Started ' + h + ' hours ago: check the time before logging';
  }

  // ---- the control in the ticket bar ----
  function build() {
    const info = $('ticketInfo');
    if (!info || $('ticketTimer')) return false;
    const wrap = el('span', 'tk-timer-wrap');
    wrap.id = 'ticketTimer';
    wrap.hidden = true;

    const start = el('button', 'tk-timer');
    start.type = 'button';
    start.id = 'ticketTimerStart';
    const ico = el('span', 'tk-timer__ico');
    ico.appendChild(icon('play'));
    els.startText = el('span', null, 'Start timer');
    start.append(ico, els.startText);

    const run = el('span', 'tk-timer tk-timer--on');
    run.id = 'ticketTimerRun';
    run.hidden = true;
    els.pausedText = el('span', 'tk-timer__paused', 'Paused');
    els.pausedText.hidden = true;
    const time = el('span', 'tk-timer__time', '0:00');
    time.id = 'ticketTimerTime';
    time.setAttribute('role', 'timer');
    time.setAttribute('aria-live', 'off');
    const stop = el('button', 'tk-timer__ico tk-timer__stop');
    stop.type = 'button';
    stop.id = 'ticketTimerStop';
    stop.setAttribute('aria-label', 'Stop the timer');
    stop.setAttribute('title', 'Stop the timer and log the time');
    stop.setAttribute('aria-describedby', 'ticketTimerWarn'); // a screen reader hears the "started N hours ago" warning on this button
    stop.appendChild(icon('stop'));
    run.append(els.pausedText, time, stop);

    wrap.append(start, run);
    const warn = el('span', 'tk-timer__warn');
    warn.id = 'ticketTimerWarn';
    warn.hidden = true;

    const before = $('ticketAgent') || $('ticketClear');
    if (before && before.parentNode === info) { info.insertBefore(wrap, before); info.insertBefore(warn, before); }
    else info.append(wrap, warn);

    els.wrap = wrap; els.start = start; els.run = run; els.time = time; els.stop = stop; els.warn = warn;
    start.addEventListener('click', onStart);
    stop.addEventListener('click', openDialog);
    return true;
  }

  function render() {
    if (!els.wrap) return;
    const show = !!ticket;
    els.wrap.hidden = !show;
    if (!show) { els.warn.hidden = true; stopTick(); return; }
    const live = !!(state && (state.running || state.paused));
    els.start.hidden = live;
    els.run.hidden = !live;
    els.start.disabled = busy || checking;
    els.stop.disabled = busy;
    if (!live) {
      els.warn.textContent = '';
      els.startText.textContent = busy ? 'Starting…' : 'Start timer';
      els.start.setAttribute('title', 'Start a labour timer on this ticket. It runs in Syncro, so it keeps going if you close the app.');
      els.warn.hidden = true;
      els.run.classList.remove('tk-timer--old');
      stopTick();
      return;
    }
    els.pausedText.hidden = !state.paused;
    paint();
    if (state.running) startTick(); else stopTick();
  }

  // The parts that change as time passes.
  function paint() {
    if (!state || !els.time) return;
    const sec = elapsed();
    const text = hmm(sec);
    if (els.time.textContent !== text) els.time.textContent = text;
    const label = (state.paused ? 'Timer paused in Syncro at ' : 'Timer running for ') + spoken(sec);
    if (els.time.getAttribute('aria-label') !== label) els.time.setAttribute('aria-label', label);
    const old = sec > OLD_AFTER_S;
    els.run.classList.toggle('tk-timer--old', old);
    const warn = old ? oldText(sec) : '';
    if (els.warn.textContent !== warn) els.warn.textContent = warn;
    els.warn.hidden = !old;
    els.run.setAttribute('title', state.paused ? 'This timer was paused in Syncro. Stop it here to log the time, or carry on with it in Syncro.' : 'A timer is running on this ticket in Syncro.');
    if (dlg) paintDialog();
  }
  function startTick() { if (!tick) tick = setInterval(paint, 1000); }
  function stopTick() { if (tick) { clearInterval(tick); tick = null; } }

  function take(data) {
    state = {
      running: !!(data && data.running),
      paused: !!(data && data.paused),
      startedAt: (data && typeof data.startedAt === 'string') ? data.startedAt : '',
      billable: data && typeof data.billable === 'boolean' ? data.billable : null,
      chargesOnStop: data && typeof data.chargesOnStop === 'boolean' ? data.chargesOnStop : null,
    };
    const s = data ? Number(data.elapsedSeconds) : NaN;
    base = { seconds: Number.isFinite(s) && s > 0 ? s : 0, at: Date.now() };
  }

  // Ask main once for this ticket's timer. Quiet on failure: the control stays
  // on "Start timer", and pressing it asks Syncro again and reports the reason.
  async function refresh() {
    if (!ticket) return;
    const my = seq;
    lastAsk = Date.now();
    let r = null;
    if (api() && api().timerState) {
      try { r = await api().timerState(ticket.id); } catch { r = null; }
    }
    if (my !== seq || !ticket) return;
    checking = false;
    if (busy) return; // a start or stop is in flight; its own answer wins
    if (r && r.ok && r.data) {
      const charges = state && state.chargesOnStop;
      take(r.data);
      if (state.chargesOnStop === null && typeof charges === 'boolean') state.chargesOnStop = charges;
      if (dlg && !(state.running || state.paused)) closeDialog(false);
    } else if (state === null) {
      state = { running: false, paused: false, startedAt: '', billable: null, chargesOnStop: null };
      base = null;
    }
    render();
  }

  function onTicket(t) {
    seq++;
    if (dlg) closeDialog(false);
    busy = false;
    state = null;
    base = null;
    lastAsk = 0;
    ticket = t && t.id != null ? { id: t.id, number: t.number } : null;
    checking = !!ticket;
    render();
    if (ticket) refresh();
  }

  // ---- start ----
  // Enter held down from pressing "Start timer" must not also answer the
  // wrong-customer question that opens on top of it.
  function heldEnter(e) {
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
  }

  async function onStart() {
    if (busy || asking || !ticket || customerView()) return;
    if (!api() || !api().timerStart) { toast('Set up Syncro in Settings first.', true); return; }
    const my = seq, id = ticket.id, number = ticket.number;
    // The wrong-customer guard (if this build has it) asks first.
    const guard = window.tmTicketGuard;
    if (guard && typeof guard.confirm === 'function') {
      if (asking) return; // the question is already on screen
      let go = false;
      asking = true;
      document.addEventListener('keydown', heldEnter, true);
      try { go = await guard.confirm('Start a timer on this ticket'); } catch { go = false; }
      finally { asking = false; document.removeEventListener('keydown', heldEnter, true); }
      if (!go || my !== seq || busy) return;
    }
    const before = state;
    const beforeBase = base;
    busy = true;
    render();
    let r;
    try { r = await api().timerStart(id); } catch { r = { ok: false, error: 'The app could not ask Syncro. Check the ticket in Syncro before trying again.' }; }
    const here = my === seq;
    if (here) busy = false;
    if (r && r.ok && r.data) {
      if (here) { const charges = before && before.chargesOnStop; take(r.data); if (typeof charges === 'boolean') state.chargesOnStop = charges; }
      if (!customerView()) toast(r.data.already ? 'A timer was already running on ticket #' + number + '.' : 'Timer started on ticket #' + number + '.');
    } else {
      if (here) { state = before; base = beforeBase; }
      if (!customerView()) toast('The timer was not started. ' + ((r && r.error) || 'Syncro did not answer.'), true, 8000);
    }
    if (here) { render(); if (state && state.running && document.activeElement === document.body) { try { els.stop.focus(); } catch { /* ignore */ } } }
    else if (ticket && ticket.id === id) refresh(); // left this ticket and came back while Syncro was answering: ask again
  }

  // ---- stop dialog ----
  function dialogKey(e) {
    if (!dlg) return;
    if (asking) return; // the wrong-customer question is on top and handles its own keys
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) closeDialog(true); return; }
    // The search box (Ctrl+K) would open on top of this dialog: not while it is asking.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === 'Enter') {
      // Enter held down from pressing Stop (or pressed again straight away) must
      // never log the time: the technician has not seen the dialog yet.
      if (e.repeat || !settled()) { e.preventDefault(); return; }
      if (document.activeElement === els.min || document.activeElement === els.notes) { e.preventDefault(); confirmStop(); }
      return;
    }
    if (e.key !== 'Tab') return;
    const nodes = Array.from(els.dialog.querySelectorAll('button, input')).filter((n) => !n.disabled && n.offsetParent !== null);
    if (!nodes.length) return;
    const first = nodes[0], last = nodes[nodes.length - 1], at = document.activeElement;
    if (!els.dialog.contains(at)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  // False for a moment after the dialog opens, so a double press or double click on Stop does nothing more.
  function settled() { return !!dlg && Date.now() - dlg.openedAt >= SETTLE_MS; }

  function minutesTyped() {
    const raw = String(els.min.value || '').trim();
    if (!/^\d{1,4}$/.test(raw)) return null;
    const n = Number(raw);
    return n >= 1 && n <= MAX_MIN ? n : null;
  }

  function paintDialog() {
    if (!dlg || !state) return;
    // Until the technician types a time, the box follows the timer.
    if (!dlg.edited || dlg.locked) {
      const m = String(minutesNow());
      if (els.min.value !== m) {
        els.min.value = m;
        if (!dlg.locked && document.activeElement === els.min) { try { els.min.select(); } catch { /* ignore */ } }
      }
    }
    const n = minutesTyped();
    els.go.textContent = n == null ? 'Stop and log the time' : 'Stop and log ' + n + (n === 1 ? ' minute' : ' minutes');
    const sec = elapsed();
    const old = sec > OLD_AFTER_S;
    els.old.textContent = old ? oldText(sec) + '.' : '';
    els.old.hidden = !old;
  }

  // note: optional text for the Notes box (the customer report offers one).
  function openDialog(note) {
    if (dlg || busy || !ticket || !state || !(state.running || state.paused) || customerView()) return;
    const locked = state.chargesOnStop !== false;
    dlg = { ticketId: ticket.id, number: ticket.number, edited: false, locked, opener: document.activeElement, openedAt: Date.now() };
    const started = startedText(state.startedAt);
    els.sub.textContent = 'Ticket #' + ticket.number + (started ? ' · ' + started : '') + (state.paused ? ' · paused in Syncro' : '');
    els.min.value = String(minutesNow());
    els.min.readOnly = locked;
    const job = window.TMJobs && typeof window.TMJobs.active === 'function' ? window.TMJobs.active() : null;
    els.notes.value = typeof note === 'string' && note ? note.slice(0, 200) : (job && typeof job.name === 'string' ? job.name.slice(0, 200) : '');
    els.bill.checked = state.billable !== false;
    els.err.textContent = '';
    els.help.textContent = locked
      ? (state.chargesOnStop === true
        ? 'Your Syncro account adds timer time to the ticket as a charge as soon as a timer stops, so the minutes cannot be changed here. If the time is wrong, correct it on the ticket in Syncro afterwards.'
        : 'The app could not check how your Syncro account charges timer time, so the minutes cannot be changed here. If the time is wrong, correct it on the ticket in Syncro afterwards.')
      : 'You can correct the minutes before logging, for example if the timer was left running over lunch.';
    setDialogBusy(false);
    paintDialog();
    els.modal.hidden = false;
    document.addEventListener('keydown', dialogKey, true);
    try { (locked ? els.notes : els.min).focus(); if (!locked) els.min.select(); } catch { /* ignore */ }
  }

  function closeDialog(returnFocus) {
    if (!dlg) return;
    const back = dlg.opener;
    dlg = null;
    document.removeEventListener('keydown', dialogKey, true);
    els.modal.hidden = true;
    els.sub.textContent = '';
    els.notes.value = '';
    els.min.value = '';
    els.err.textContent = '';
    if (!returnFocus) return;
    const target = (back && document.contains(back) && back.offsetParent !== null) ? back
      : (els.stop && els.stop.offsetParent !== null ? els.stop : els.start);
    try { if (target && target.offsetParent !== null) target.focus(); } catch { /* ignore */ }
  }

  function setDialogBusy(on) {
    els.go.disabled = on;
    els.keep.disabled = on;
    els.x.disabled = on;
    els.bill.disabled = on;
    els.notes.readOnly = on;
    if (!dlg || !dlg.locked) els.min.readOnly = on;
  }

  async function confirmStop() {
    if (!dlg || busy || asking) return;
    const minutes = minutesTyped();
    if (minutes == null) {
      els.err.textContent = 'Enter a whole number of minutes from 1 to ' + MAX_MIN + '.';
      try { els.min.focus(); } catch { /* ignore */ }
      return;
    }
    const my = seq, id = dlg.ticketId, number = dlg.number;
    const notes = String(els.notes.value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const billable = !!els.bill.checked;
    els.err.textContent = '';
    // Stopping writes time (and often a charge) to the ticket, so the
    // wrong-customer guard asks first, as it does for Start.
    const guard = window.tmTicketGuard;
    if (guard && typeof guard.confirm === 'function') {
      let go = false;
      asking = true;
      setDialogBusy(true);
      // Enter held down on "Stop and log" must not also answer the question
      // that opens on top of it (the same filter as Start).
      document.addEventListener('keydown', heldEnter, true);
      try { go = await guard.confirm('Log this time on the ticket'); } catch { go = false; }
      finally { asking = false; document.removeEventListener('keydown', heldEnter, true); }
      if (!dlg || my !== seq || dlg.ticketId !== id) return; // closed, or the ticket changed meanwhile
      if (!go || busy) {
        setDialogBusy(false);
        try { els.go.focus(); } catch { /* ignore */ }
        return;
      }
    }
    busy = true;
    setDialogBusy(true);
    els.go.textContent = 'Stopping…';
    render();
    let r;
    try { r = await api().timerStop({ ticketId: id, minutes, notes, billable }); }
    catch { r = { ok: false, error: 'The app could not ask Syncro. The timer may still be running: check the ticket in Syncro.' }; }
    const here = my === seq;
    if (here) busy = false;
    if (r && r.ok && r.data) {
      if (here) {
        const charges = state && state.chargesOnStop;
        state = { running: false, paused: false, startedAt: '', billable: null, chargesOnStop: typeof charges === 'boolean' ? charges : null };
        base = null;
        closeDialog(false);
        render();
        try { els.start.focus(); } catch { /* ignore */ }
      }
      if (!customerView()) {
        const logged = r.data.minutes == null ? null : Number(r.data.minutes);
        if (r.data.warning) toast(String(r.data.warning), true, 12000);
        else if (logged == null || !Number.isFinite(logged)) toast('Timer stopped on ticket #' + number + '.');
        else toast('Logged ' + logged + (logged === 1 ? ' minute' : ' minutes') + ' on ticket #' + number + '.');
      }
      if (!here && ticket && ticket.id === id) refresh(); // back on this ticket: show what Syncro now holds
      return;
    }
    const why = (r && r.error) || 'Syncro did not answer.';
    if (!here) { if (!customerView()) toast('Ticket #' + number + ': ' + why, true, 8000); if (ticket && ticket.id === id) refresh(); return; }
    setDialogBusy(false);
    paintDialog();
    render();
    if (dlg) { els.err.textContent = why; try { els.go.focus(); } catch { /* ignore */ } }
    if (!customerView()) toast(why, true, 8000);
    // Syncro may know better than this screen (already stopped elsewhere): ask again.
    refresh();
  }

  // ---- wiring ----
  function init() {
    if (!build()) return;
    els.modal = $('timerModal');
    els.dialog = els.modal && els.modal.querySelector('.modal__panel');
    els.sub = $('timerSub'); els.min = $('timerMinutes'); els.notes = $('timerNotes'); els.bill = $('timerBillable');
    els.help = $('timerHelp'); els.err = $('timerErr'); els.old = $('timerOld');
    els.keep = $('timerKeep'); els.go = $('timerGo'); els.x = $('timerX');
    if (els.modal && els.dialog) {
      els.keep.addEventListener('click', () => { if (!busy) closeDialog(true); });
      els.x.addEventListener('click', () => { if (!busy) closeDialog(true); });
      els.go.addEventListener('click', confirmStop);
      els.modal.addEventListener('click', (e) => { if (e.target === els.modal && !busy && settled()) closeDialog(true); });
      els.min.addEventListener('input', () => { if (dlg) { dlg.edited = true; els.err.textContent = ''; paintDialog(); } });
    } else {
      els.stop.hidden = true; // no dialog in this page: never offer a stop that cannot ask first
    }

    if (window.activeTicket && window.activeTicket.onChange) window.activeTicket.onChange(onTicket);

    // Coming back to the window: the timer may have been stopped in Syncro meanwhile.
    window.addEventListener('focus', () => {
      if (!ticket || busy || dlg || customerView()) return;
      if (Date.now() - lastAsk < REFRESH_MS) return;
      refresh();
    });

    // Customer view switched on: put the dialog away.
    const pcb = $('panel-pcbuilder');
    if (pcb && window.MutationObserver) {
      new MutationObserver(() => { if (dlg && !busy && customerView()) closeDialog(false); })
        .observe(pcb, { attributes: true, attributeFilter: ['data-view', 'hidden'] });
    }
    if (window.tmPresent) window.tmPresent.onChange((on) => { if (on && dlg && !busy) closeDialog(false); });
  }

  // For the customer report's "Stop the labour timer…" button. It only opens
  // the usual Stop dialog (with its own checks and question); nothing stops
  // until the technician presses the dialog's button.
  window.tmTicketTimer = Object.freeze({
    isRunning: (id) => !!(ticket && id != null && String(ticket.id) === String(id) && state && (state.running || state.paused)),
    openStop: (note) => { if (els.modal) openDialog(typeof note === 'string' ? note.slice(0, 200) : ''); return !!dlg; },
  });

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init);
  else init();
})();
