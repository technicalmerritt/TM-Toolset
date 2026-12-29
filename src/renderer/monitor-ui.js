'use strict';

// The PC monitor on screen: the chip in the top bar, the card it shows on
// hover, the "This PC right now" panel, and its switch (in the panel and in
// Settings).
//
// Rules this file keeps:
//   - It reads nothing itself. Every figure and every sentence comes from main
//     through window.pcMonitor (src/main/monitor). Main decides what counts as
//     normal; this file only draws what it is told.
//   - Off means off. No listener, no observer and no timer is left, and the
//     chip is taken out of the top bar, which is then as it was before.
//   - Program names come from the PC. They reach the page with textContent only.
//   - Nothing is stored, logged or sent from here. Ask Claude is only told
//     "include Performance"; main builds that text from its own readings.
//   - Little work per reading: a text is written only when it changed, a
//     program row is touched only when that row changed, the graphs are drawn
//     only while the panel is open, and nothing is drawn in Customer view.
//   - No inline styles (the page's CSP): bars and graphs are SVG attributes.
(function () {
  const api = window.pcMonitor;
  const $ = (id) => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';

  // =====================================================================
  // Small helpers
  // =====================================================================
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // What each node shows now, so a reading that did not change costs nothing.
  const shown = new WeakMap();
  function put(node, text) {
    if (!node) return;
    const t = text == null ? '' : String(text);
    if (shown.get(node) === t) return;
    shown.set(node, t);
    node.textContent = t;
  }
  const attrs = new WeakMap();
  function attr(node, name, value) {
    if (!node) return;
    let had = attrs.get(node);
    if (!had) { had = {}; attrs.set(node, had); }
    const v = String(value);
    if (had[name] === v) return;
    had[name] = v;
    node.setAttribute(name, v);
  }
  function flag(node, cls, on) { if (node) node.classList.toggle(cls, !!on); }
  function hide(node, yes) { if (node && node.hidden !== !!yes) node.hidden = !!yes; }
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v) => (typeof v === 'string' ? v : '');
  const arr = (v) => (Array.isArray(v) ? v : []);
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const clamp = (v) => Math.max(0, Math.min(100, v));
  const pct = (v) => (num(v) === null ? '' : Math.round(clamp(v)) + '%');
  const gb = (v) => (num(v) === null ? '' : v.toFixed(1));
  // Network speed: one decimal under 10, whole numbers above, so the chip keeps its width.
  const mbps = (v) => (num(v) === null ? '' : v < 9.95 ? Math.max(0, v).toFixed(1) : String(Math.round(v)));
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  function toast(msg, isError) {
    const t = $('toast');
    if (!t || customerView()) return;
    t.textContent = msg;
    t.className = 'toast toast--show' + (isError ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, isError ? 6000 : 4200);
  }
  function customerView() { return !!(window.tmPresent && window.tmPresent.on()); }

  // One call to main. Never throws: a broken call is an answer of its own.
  async function call(name, arg) {
    const f = api && api[name];
    if (typeof f !== 'function') return { ok: false, error: '' };
    let r;
    try { r = await f(arg); } catch { return { ok: false, error: '' }; }
    if (!r || r.ok !== true) return { ok: false, error: str(r && r.error) };
    return { ok: true, data: obj(r.data) || {} };
  }

  // =====================================================================
  // State
  // =====================================================================
  const els = {};
  let enabled = null;      // null until main has answered
  let state = null;        // the last readings from main
  let unsub = null;        // stops listening for readings
  let panelOpen = false;
  let opener = null;
  let openedAt = 0;
  let tipOn = false;
  let tipTimer = null;
  let labelKey = '';
  let sumKey = '';
  let switching = false;
  let waited = 0;          // readings passed over while waiting for the first processor figure

  // The last minute, for the panel's small graphs. Kept here because main only
  // sends the newest reading. Emptied when the monitor is off or readings stop.
  const KEEP = 31;                   // readings about two seconds apart
  const hist = { at: 0, cpu: [], mem: [], disk: [], down: [], up: [], drawn: -1, n: 0 };
  function forget() { hist.at = 0; hist.n = 0; hist.drawn = -1; for (const k of ['cpu', 'mem', 'disk', 'down', 'up']) hist[k].length = 0; }
  function remember(s) {
    const at = num(s.at) || Date.now();
    // Opening the panel and each new program list send the same readings again.
    const gap = at - hist.at;
    if (gap < 1500 && gap > -12000) return;
    if (gap > 12000 || gap < 0) forget();   // the window was hidden, or the clock was changed: those are not the last minute
    hist.at = at;
    hist.n++;
    const h = s.header;
    const add = (k, v) => { const a = hist[k]; a.push(num(v)); if (a.length > KEEP) a.shift(); };
    add('cpu', h.cpu && h.cpu.pct);
    add('mem', h.mem && h.mem.pct);
    add('disk', h.disk && h.disk.pct);
    add('down', h.net && h.net.downMbps);
    add('up', h.net && h.net.upMbps);
  }

  // =====================================================================
  // The chip
  // =====================================================================
  const WORD = { amber: ' high', red: ' high', held: ' \u00b7 TM job' };
  function seg(node, st) {
    flag(node, 'mon__seg--warn', st === 'amber');
    flag(node, 'mon__seg--bad', st === 'red');
    flag(node, 'mon__seg--busy', st === 'held');
  }
  function bar(rect, v) { attr(rect, 'width', num(v) === null ? 0 : Math.round(clamp(v))); }

  // The two readings a folded chip shows: processor and memory, unless another
  // one is in trouble, which then takes the place of a calm one.
  function pickTwo(h) {
    const all = [['CPU', h.cpu, false], ['RAM', h.mem, true], ['Disk busy', h.disk, false]].filter((x) => x[1]);
    const rank = (x) => (x[1].state === 'red' ? 2 : x[1].state === 'amber' ? 1 : 0);
    return all.map((x, i) => ({ x, i })).sort((a, b) => rank(b.x) - rank(a.x) || a.i - b.i).slice(0, 2).sort((a, b) => a.i - b.i).map((o) => o.x);
  }
  function mini(slot, pick) {
    hide(slot.box, !pick);
    if (!pick) return;
    const [name, r, isMem] = pick;
    put(slot.k, name);
    put(slot.pct, pct(r.pct));
    flag(slot.box, 'mon__m--of', isMem);
    if (isMem) { put(slot.used, gb(r.usedGB)); put(slot.total, gb(r.totalGB) + ' GB'); }
    flag(slot.box, 'is-bad', r.state === 'red');
    flag(slot.box, 'is-warn', r.state === 'amber');
    flag(slot.box, 'is-busy', r.state === 'held');
  }

  function drawChip(s) {
    const h = s.header, hw = s.hardware || {};
    const basic = s.mode !== 'full';
    flag(els.chip, 'mon--basic', basic);
    flag(els.chip, 'mon--warn', h.overall === 'amber');
    flag(els.chip, 'mon--bad', h.overall === 'red');

    // The dot. A warning mark, not only a colour, when something has fired.
    const trouble = h.overall === 'amber' || h.overall === 'red';
    const waiting = h.overall === 'measuring' || h.overall === 'settling';
    flag(els.mark, 'mon__dot', !trouble);
    flag(els.mark, 'mon__dot--wait', waiting);
    flag(els.mark, 'mon__bang', trouble);
    flag(els.mark, 'mon__bang--warn', h.overall === 'amber');
    put(els.mark, trouble ? '!' : '');

    if (h.cpu) {
      seg(els.segCpu, h.cpu.state);
      put(els.cpuLab, 'CPU' + (WORD[h.cpu.state] || ''));
      put(els.cpuName, str(hw.cpuShort));
      put(els.cpuVal, pct(h.cpu.pct));
      bar(els.cpuBar, h.cpu.pct);
    }
    if (h.mem) {
      seg(els.segMem, h.mem.state);
      put(els.memLab, 'RAM' + (WORD[h.mem.state] || ''));
      put(els.memUsed, gb(h.mem.usedGB));
      put(els.memTotal, gb(h.mem.totalGB) + ' GB');
      bar(els.memBar, h.mem.pct);
    }
    if (h.disk) {
      seg(els.segDisk, h.disk.state);
      put(els.diskLab, 'Disk busy' + (WORD[h.disk.state] || ''));
      put(els.diskVal, pct(h.disk.pct));
      bar(els.diskBar, h.disk.pct);
    }
    if (h.net) { put(els.netDown, mbps(h.net.downMbps)); put(els.netUp, mbps(h.net.upMbps)); }
    // A reading main did not send is not drawn, whatever the mode says.
    hide(els.segDisk, !h.disk);
    hide(els.segNet, !h.net);

    const two = pickTwo(h);
    mini(els.m1, two[0]);
    mini(els.m2, two[1]);

    // What a screen reader says. Rewritten when the verdict changes, and when
    // the chip is reached, not on every reading.
    const key = [h.overall, s.mode, h.cpu && h.cpu.state, h.mem && h.mem.state, h.disk && h.disk.state, topLine(s).title].join('|');
    if (key !== labelKey) { labelKey = key; say(s); }
  }
  function topLine(s) {
    const l = s && s.summary && arr(s.summary.lines)[0];
    return l && str(l.title) ? l : { title: '', detail: '', kind: '', tone: '', icon: '' };
  }
  function say(s) {
    if (!s || !s.header) return;
    const h = s.header;
    const how = (st) => (st === 'red' || st === 'amber' ? ', high' : st === 'held' ? ', expected while TM Toolset runs a job' : '');
    const parts = [];
    if (h.cpu) parts.push('processor ' + pct(h.cpu.pct) + how(h.cpu.state));
    if (h.mem) parts.push('memory ' + gb(h.mem.usedGB) + ' of ' + gb(h.mem.totalGB) + ' gigabytes' + how(h.mem.state));
    if (h.disk) parts.push('disk ' + pct(h.disk.pct) + ' busy' + how(h.disk.state));
    if (h.net) parts.push('network ' + mbps(h.net.downMbps) + ' megabits a second down, ' + mbps(h.net.upMbps) + ' up');
    const top = topLine(s).title;
    attr(els.chip, 'aria-label', 'PC monitor. ' + (top ? top + '. ' : '') + parts.join(', ') + '. Press to see what is using the PC.');
  }

  // =====================================================================
  // The hover card
  // =====================================================================
  function drawTip(s) {
    if (!s || !s.header) return;
    const hw = s.hardware || {}, own = s.own;
    put(els.tipName, str(hw.cpuName) || 'This PC');
    const bits = [];
    if (num(hw.cores) && num(hw.threads)) bits.push(plural(hw.cores, 'core') + ', ' + plural(hw.threads, 'thread') + '.');
    else if (num(hw.threads)) bits.push(plural(hw.threads, 'thread') + '.');
    if (num(hw.fittedGB)) bits.push(hw.fittedGB + ' GB of memory fitted.');
    else if (num(hw.usableGB)) bits.push(gb(hw.usableGB) + ' GB of memory.');
    put(els.tipHw, bits.join(' '));
    put(els.tipUp, str(hw.uptimeText) ? hw.uptimeText + ' since the last restart.' : '');
    // Not in the calm drawing: when something is flagged, held or still being measured, say what.
    const top = topLine(s);
    const quiet = top.kind === 'ok' || !top.title;
    hide(els.tipFlag, quiet);
    put(els.tipFlag, quiet ? '' : top.title + '.');
    hide(els.tipOwnRow, !own);
    if (own) put(els.tipOwn, 'TM Toolset itself: about ' + pct(own.cpuPct) + ' of the processor, ' + Math.round(num(own.memMB) || 0) + ' MB.');
  }
  function showTip() {
    clearTimeout(tipTimer);
    tipTimer = null;
    if (tipOn || panelOpen || !state || !state.header || els.home.hidden) return;
    // The ticket picker drops down beside the chip: the card would lie on top of its filter box.
    const picker = $('ticketPicker');
    if (picker && !picker.hidden) return;
    tipOn = true;
    drawTip(state);
    say(state);
    els.tip.hidden = false;
  }
  function hideTip() {
    clearTimeout(tipTimer);
    tipTimer = null;
    if (!tipOn) return;
    tipOn = false;
    els.tip.hidden = true;
  }

  // =====================================================================
  // Fitting the chip into the top bar
  // =====================================================================
  // Biggest first. Each is tried for real and measured: it is kept only if the
  // top bar is no taller and no wider than it is without the chip, and nothing
  // else in it had to shrink. `tucked` puts the chip under Search, which only
  // fits when a loaded ticket has already made the bar two rows tall.
  const SIZES = [
    { size: 'full', tucked: false, rank: 4 },
    { size: 'of', tucked: true, rank: 3 },
    { size: 'of', tucked: false, rank: 3 },
    { size: 'pct', tucked: true, rank: 2 },
    { size: 'pct', tucked: false, rank: 2 },
    { size: 'dot', tucked: false, rank: 1 },
    { size: 'dot', tucked: false, tight: true, rank: 1 },   // less space round it, and Search gives up its "Ctrl K" hint
  ];
  // A reading that grows by a digit ("9%" to "100%") can push the chip down a size at the very edge.
  // It may go back up at once when the room itself changes (the window, the ticket box, the "running"
  // pill), but not for a while when only its own contents did, so it cannot flicker with the readings.
  const HOLD_MS = 20000;
  const TICKET_MIN = 180;      // a loaded ticket is not squeezed below this (or below what it had without the chip)
  let hold = null;          // { until, room }: set when the chip had to go down a size
  let current = null;
  let fitQueued = false;
  let fitting = false;
  let sizes = '';           // the widths the last fit left behind
  let ro = null, mo = null;
  const watched = () => [els.bar, els.ticket, els.activity, els.brand, els.search, els.chip].filter(Boolean);
  const sizesNow = () => watched().map((n) => Math.round(n.getBoundingClientRect().width)).join(',');

  function place(c) {
    const chip = els.chip, home = els.home, mid = els.mid;
    flag(home, 'mon-wrap--gone', !c);
    flag(home, 'mon-wrap--tight', !!(c && c.tight));
    flag(mid, 'topbar__mid--tight', !!(c && c.tight));
    if (!c) { flag(mid, 'topbar__mid--tucked', false); return; }
    flag(chip, 'mon--full', c.size === 'full');
    flag(chip, 'mon--mini', c.size !== 'full');
    flag(chip, 'mon--of', c.size === 'of');
    flag(chip, 'mon--pct', c.size === 'pct');
    flag(chip, 'mon--dot', c.size === 'dot');
    flag(home, 'mon-wrap--small', c.size !== 'full');
    if (c.tucked) { if (home.parentNode !== mid) mid.appendChild(home); }
    else if (home.parentNode !== els.bar || home.nextElementSibling !== els.ticket) els.bar.insertBefore(home, els.ticket);
    flag(mid, 'topbar__mid--tucked', c.tucked);
  }
  function fit() {
    fitQueued = false;
    if (fitting || enabled !== true || els.home.hidden || customerView()) return;
    fitting = true;
    try {
      const hadFocus = document.activeElement === els.chip;
      const bar = els.bar, ticket = els.ticket, search = els.search;
      const w = (n) => n.getBoundingClientRect().width;
      // Without the chip: the height, and the widths nothing may lose.
      place(null);
      const h0 = bar.offsetHeight;
      const over0 = Math.max(0, bar.scrollWidth - bar.clientWidth);
      const ticket0 = w(ticket), search0 = w(search);
      // A loaded ticket fills whatever width is left and wraps its buttons, so it may give some
      // width as long as that costs no height. The empty ticket box may not: it would only get harder to type in.
      const loaded = !!(els.ticketInfo && !els.ticketInfo.hidden);
      const was = current ? current.rank : 0;
      // The room the bar offers, apart from the chip itself.
      const room = [bar.clientWidth, h0, Math.round(ticket0), Math.round(search0), els.activity ? Math.round(w(els.activity)) : 0].join(',');
      if (hold && (hold.room !== room || Date.now() >= hold.until)) hold = null;
      let chosen = null;
      for (const c of SIZES) {
        place(c);
        if (bar.offsetHeight > h0) continue;
        if (bar.scrollWidth - bar.clientWidth > over0) continue;
        if ((!loaded && w(ticket) < ticket0 - 1) || (!c.tight && w(search) < search0 - 1)) continue;
        // ...but not so much that the customer's name and the buttons no longer fit in it.
        if (loaded && w(ticket) < Math.min(ticket0, TICKET_MIN) - 1) continue;
        if (hold && was > 0 && c.rank > was) continue;
        chosen = c;
        break;
      }
      // No room even for the dot: it is left out until there is, so the bar never grows.
      place(chosen);
      if (was > 0 && (chosen ? chosen.rank : 0) < was) hold = { until: Date.now() + HOLD_MS, room };
      current = chosen;
      sizes = sizesNow();
      if (hadFocus && chosen && document.activeElement !== els.chip) { try { els.chip.focus({ preventScroll: true }); } catch { /* ignore */ } }
      if (!chosen) hideTip();
    } finally { fitting = false; }
  }
  function fitSoon() {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(fit);
  }
  // Fits again when the window, the ticket box, the "running" pill or the chip's
  // own width changes. No timer: these fire only when a size really changed.
  function watchRoom() {
    if (ro || typeof ResizeObserver !== 'function') return;
    ro = new ResizeObserver((entries) => {
      // What the last fit itself changed is not news.
      if (entries.length && sizesNow() !== sizes) fitSoon();
    });
    for (const n of watched()) ro.observe(n);
    // The top bar's own children come and go (banners, chips added by other parts).
    mo = new MutationObserver((list) => { if (list.some((m) => m.target === els.bar && !involvesHome(m))) fitSoon(); });
    mo.observe(els.bar, { childList: true });
  }
  function involvesHome(m) {
    for (const n of m.addedNodes) if (n === els.home) return true;
    for (const n of m.removedNodes) if (n === els.home) return true;
    return false;
  }
  function stopWatching() {
    if (ro) { ro.disconnect(); ro = null; }
    if (mo) { mo.disconnect(); mo = null; }
    fitQueued = false;
  }

  // =====================================================================
  // The panel
  // =====================================================================
  const TONE = { ok: ['mon-sum--ok', '\u2713'], red: ['mon-sum--bad', '!'], amber: ['mon-sum--warn', '!'], info: ['mon-sum--busy', 'i'], wait: ['mon-sum--flat', '\u2026'] };
  const sums = [];
  function drawSums(s) {
    const lines = arr(s.summary && s.summary.lines).filter((l) => l && str(l.title)).slice(0, 3);
    while (sums.length < lines.length) {
      const box = el('div', 'mon-sum');
      const ico = el('span', 'mon-sum__ico');
      ico.setAttribute('aria-hidden', 'true');
      const text = el('div');
      const title = el('p', 'mon-sum__line');
      const detail = el('p', 'tkp__note');
      text.append(title, detail);
      box.append(ico, text);
      els.sums.appendChild(box);
      sums.push({ box, ico, title, detail, cls: '' });
    }
    sums.forEach((n, i) => {
      const l = lines[i];
      hide(n.box, !l);
      if (!l) return;
      // "Working out…" and "Still measuring" are drawn plain, whatever the tone underneath.
      const t = l.icon === 'wait' ? TONE.wait : TONE[l.tone] || TONE.wait;
      const cls = 'mon-sum ' + t[0] + (i ? ' mon-sum--sm' : '');
      if (n.cls !== cls) { n.cls = cls; n.box.className = cls; }
      put(n.ico, t[1]);
      put(n.title, l.title);
      put(n.detail, str(l.detail));
      hide(n.detail, !str(l.detail));
    });
    // Read out when the verdict itself changes, never for a figure that moved.
    const top = lines[0];
    const key = top ? top.kind + '|' + top.tone : '';
    if (key !== sumKey) {
      const first = sumKey === '';
      sumKey = key;
      if (!first && top) els.say.textContent = top.title + '.' + (str(top.detail) ? ' ' + top.detail : '');
    }
  }

  const canAsk = (s) => !!(window.askClaude && window.TMAsk && typeof window.TMAsk.openPerformance === 'function') && s.basicReason !== 'rescue';
  function drawActs(s) {
    const want = arr(s.summary && s.summary.buttons);
    const ask = want.includes('ask') && canAsk(s);
    const task = want.includes('taskmgr');
    const drives = want.includes('drives') && !!(window.TMJobs && window.TMJobs.openTab);
    hide(els.ask, !ask);
    hide(els.task, !task);
    hide(els.drives, !drives);
    hide(els.acts, !(ask || task || drives));
    // With nothing flagged, Ask Claude is still there, at the foot.
    hide(els.slowRow, ask || !canAsk(s) || !!waitingFor(s));
  }
  const waitingFor = (s) => (s.header && (s.header.overall === 'measuring') ? 'measuring' : '');

  function drawFacts(s) {
    const hw = s.hardware || {};
    const cpu = [str(hw.cpuName) || 'Not known'];
    if (num(hw.cores)) cpu.push(plural(hw.cores, 'core'));
    if (num(hw.threads)) cpu.push(plural(hw.threads, 'thread'));
    put(els.factCpu, cpu.join(', '));
    const fitted = num(hw.fittedGB);
    put(els.factMemK, fitted ? 'Memory fitted' : 'Memory');
    put(els.factMem, fitted ? hw.fittedGB + ' GB' + (num(hw.usableGB) ? ' (' + gb(hw.usableGB) + ' GB usable)' : '') : num(hw.usableGB) ? gb(hw.usableGB) + ' GB usable' : 'Not known');
    put(els.factUp, str(hw.uptimeText) ? hw.uptimeText + ' ago' : 'Not known');
  }

  function tileState(node, st) {
    flag(node, 'mon-tile--warn', st === 'amber');
    flag(node, 'mon-tile--bad', st === 'red');
    flag(node, 'mon-tile--busy', st === 'held');
  }
  const first = (...v) => { for (const x of v) if (num(x) !== null) return x; return null; };
  function drawTiles(s) {
    const h = s.header, a = s.avg || {}, hw = s.hardware || {};
    const basic = s.mode !== 'full';
    put(els.sub, 'Readings update every ' + (basic ? 2 : 3) + ' seconds while this panel is open.');

    put(els.tileCpuVal, String(Math.round(clamp(first(a.cpuPct, h.cpu && h.cpu.pct) || 0))));
    put(els.tileCpuSub, num(hw.threads) ? 'average across ' + plural(hw.threads, 'thread') : 'average');
    tileState(els.tileCpu, h.cpu && h.cpu.state);

    put(els.tileMemVal, String(Math.round(clamp(first(a.memPct, h.mem && h.mem.pct) || 0))));
    const used = first(a.memUsedGB, h.mem && h.mem.usedGB), total = first(a.memTotalGB, h.mem && h.mem.totalGB);
    put(els.tileMemSub, (used !== null && total !== null ? gb(used) + ' of ' + gb(total) + ' GB' : '') + (num(a.commitPct) !== null ? ' \u00b7 committed ' + pct(a.commitPct) : ''));
    tileState(els.tileMem, h.mem && h.mem.state);

    const disk = obj(a.disk) || (h.disk ? { pct: h.disk.pct } : null);
    hide(els.tileDisk, !disk || !h.disk);
    if (disk && h.disk) {
      put(els.tileDiskVal, String(Math.round(clamp(first(disk.pct, h.disk.pct) || 0))));
      const kind = disk.kind === 'SSD' || disk.kind === 'hard disk' ? disk.kind : '';
      const drive = str(disk.drive).slice(0, 12);
      put(els.tileDiskSub, 'busiest drive' + (drive ? ': ' + drive : '') + (kind ? (drive ? ' (' + kind + ')' : ': ' + kind) : ''));
      tileState(els.tileDisk, h.disk.state);
    }
    const net = obj(a.net) || h.net;
    hide(els.tileNet, !net || !h.net);
    if (net && h.net) {
      put(els.tileNetVal, mbps(net.downMbps));
      put(els.tileNetSub, '\u2191 ' + mbps(net.upMbps) + ' Mbps \u00b7 busiest adapter');
    }

    // Why two of the four are missing, in words. Never an error.
    const why = !basic ? '' : s.basicReason === 'rescue' ? 'In TM Rescue: processor and memory only. No disk, network or program list.'
      : s.basicReason === 'reader' ? 'Only the processor and memory can be read just now, so disk, network and the list of programs are left out. Switching the monitor off and on again tries once more.'
        : 'Disk and network readings appear within a few seconds.';
    put(els.basic, why);
    hide(els.basic, !why);

    const own = s.own;
    hide(els.own, !own);
    if (own) {
      put(els.ownLine, 'TM Toolset is using ' + pct(own.cpuPct) + ' of the processor and ' + Math.round(num(own.memMB) || 0) + ' MB of memory.');
      hide(els.ownNote, basic && s.basicReason !== 'starting');
    }
  }

  // The small graphs: the last minute, newest on the right.
  function points(list, max) {
    const step = 200 / (KEEP - 1);
    const from = KEEP - list.length;
    const out = [];
    for (let i = 0; i < list.length; i++) {
      if (list[i] === null) continue;
      out.push(((from + i) * step).toFixed(1) + ',' + (29 - Math.max(0, Math.min(1, list[i] / max)) * 27).toFixed(1));
    }
    return out;
  }
  function graph(line, area, list, max) {
    const p = points(list, max);
    if (p.length < 2) { attr(line, 'points', ''); if (area) attr(area, 'points', ''); return; }
    attr(line, 'points', p.join(' '));
    if (area) attr(area, 'points', p[0].split(',')[0] + ',30 ' + p.join(' ') + ' 200,30');
  }
  function drawGraphs() {
    if (hist.drawn === hist.n) return;
    hist.drawn = hist.n;
    graph(els.cpuLine, els.cpuArea, hist.cpu, 100);
    graph(els.memLine, els.memArea, hist.mem, 100);
    graph(els.diskLine, els.diskArea, hist.disk, 100);
    let peak = 0;
    for (const v of hist.down) if (v > peak) peak = v;
    for (const v of hist.up) if (v > peak) peak = v;
    const top = Math.max(2, peak * 1.25);
    graph(els.netLine, els.netArea, hist.down, top);
    graph(els.netLine2, null, hist.up, top);
  }

  // ---- What is using it ----
  // Each pill, and what it means (the legend under the approved drawing).
  const VERDICT = {
    'Normal': ['flat', '', 'A program or part of Windows the app recognises, and no rule has fired for it.'],
    'Nothing flagged': ['none', '', 'Not on the app\u2019s list of known programs. No rule has fired, but the app cannot say what is usual for it.'],
    'Busy for now': ['busy', 'mon-app--busy', 'A known Windows job (a Defender scan, updates or repairs, Search indexing) or TM Toolset\u2019s own work. It usually finishes by itself.'],
    'High': ['bad', 'mon-app--high', 'A rule has fired: the PC itself is in trouble and this program holds a large share.'],
    'Symptom': ['warn', 'mon-app--sign', 'Memory Compression only: a large figure shows the PC is short of memory.'],
  };
  const has = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

  function newRow() {
    const box = el('div', 'mon-app');
    box.setAttribute('role', 'listitem');
    const name = el('span', 'mon-app__name');
    const title = el('span');
    const tag = el('span', 'mon-tag', 'THIS APP');
    const meta = el('span', 'mon-app__meta');
    const meta2 = el('span', 'mon-app__meta');
    name.append(title, ' ', tag, meta, meta2);
    const fig = el('span', 'mon-app__fig');
    const figText = el('span');
    const figSub = el('small');
    fig.append(figText, figSub);
    const cell = el('span', 'mon-app__pill');
    const pill = el('span', 'mon-pill');
    cell.appendChild(pill);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'mon-app__bar');
    svg.setAttribute('viewBox', '0 0 100 4');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const rect = document.createElementNS(SVG, 'rect');
    rect.setAttribute('x', '0'); rect.setAttribute('y', '0'); rect.setAttribute('height', '4'); rect.setAttribute('width', '0');
    svg.appendChild(rect);
    const why = el('p', 'mon-app__why');
    box.append(name, fig, cell, svg, why);
    return { box, title, tag, meta, meta2, figText, figSub, pill, svg, rect, why, sig: '', cls: '', pillCls: '' };
  }
  // v: { id, name, own, meta, meta2, fig, figSub, verdict, bar, why, rest }
  function fillRow(n, v) {
    put(n.title, v.name);
    hide(n.tag, !v.own);
    put(n.meta, v.meta);
    put(n.meta2, v.meta2);
    put(n.figText, v.fig);
    put(n.figSub, v.figSub);
    const known = has(VERDICT, v.verdict) ? VERDICT[v.verdict] : ['none', '', ''];
    const cls = 'mon-app' + (v.rest ? ' mon-app--rest' : known[1] ? ' ' + known[1] : '');
    if (n.cls !== cls) { n.cls = cls; n.box.className = cls; }
    const pillCls = 'mon-pill' + (v.verdict ? ' mon-pill--' + known[0] : '');
    if (n.pillCls !== pillCls) { n.pillCls = pillCls; n.pill.className = pillCls; }
    put(n.pill, v.verdict || '');
    attr(n.pill, 'title', known[2]);
    if (!v.rest) attr(n.rect, 'width', Math.round(clamp(v.bar || 0)));
    put(n.why, v.why);
  }
  // Keeps one list in step with its rows. A row that did not change is not touched.
  function sync(list, rows) {
    const keep = new Set();
    rows.forEach((v, i) => {
      let n = list.map.get(v.id);
      if (!n) { n = newRow(); list.map.set(v.id, n); }
      keep.add(v.id);
      const sig = JSON.stringify(v);
      if (n.sig !== sig) { n.sig = sig; fillRow(n, v); }
      if (list.box.children[i] !== n.box) list.box.insertBefore(n.box, list.box.children[i] || null);
    });
    for (const [id, n] of list.map) if (!keep.has(id)) { n.box.remove(); list.map.delete(id); }
  }
  const lists = { cpu: null, mem: null };
  const cpuShare = (v) => (num(v) === null ? '' : v > 0 && v < 0.5 ? 'under 1%' : Math.round(clamp(v)) + '%');

  function drawUse(s) {
    const p = obj(s.programs);
    const none = s.programsState === 'none';
    hide(els.use, none);
    if (none) return;
    const ready = s.programsState === 'ready' && p && obj(p.cpu) && obj(p.mem);
    hide(els.useWait, !!ready);
    hide(els.useSoon, !ready || p.ready === true);
    hide(els.cpuBlock, !ready);
    hide(els.memBlock, !ready);
    if (!ready) return;

    const cpu = arr(p.cpu.rows).filter((r) => r && str(r.id)).map((r) => ({
      id: r.id, name: str(r.name), own: r.kind === 'own', meta: str(r.sub), meta2: '', fig: cpuShare(r.cpuPct), figSub: '',
      verdict: str(r.verdict), bar: num(r.cpuPct) || 0, why: str(r.note), rest: false,
    }));
    if (num(p.cpu.restPct) !== null) cpu.push({ id: '@rest', name: 'Everything else', own: false, meta: '', meta2: '', fig: pct(p.cpu.restPct), figSub: '', verdict: '', bar: 0, why: '', rest: true });
    sync(lists.cpu, cpu);

    const short = p.memShort === true;
    const totalMB = (num(s.hardware && s.hardware.memTotalBytes) || 0) / 1048576;
    put(els.memHow, short ? 'most asked for first' : 'in memory now, as Task Manager shows it');
    hide(els.memNote, !short);
    const mem = arr(p.mem.rows).filter((r) => r && str(r.id)).map((r) => {
      const asked = short && str(r.commitText);
      const share = num(r.memSharePct);
      return {
        id: r.id, name: str(r.name), own: r.kind === 'own', meta: str(r.sub), meta2: asked ? str(r.memText) + ' in memory now' : '',
        fig: asked ? r.commitText : str(r.memText), figSub: short ? (asked ? 'asked for' : 'in memory now') : share !== null && share >= 10 ? Math.round(share) + '% of memory' : '',
        verdict: str(r.verdict), bar: asked && totalMB && num(r.commitMB) !== null ? (r.commitMB / totalMB) * 100 : share || 0, why: str(r.note), rest: false,
      };
    });
    if (str(p.mem.restText)) {
      const asked = short && str(p.mem.restCommitText) && num(p.mem.restCommitMB) > 0;
      mem.push({
        id: '@rest', name: 'Windows and everything else', own: false, meta: asked ? p.mem.restText + ' in memory now' : '', meta2: '',
        fig: asked ? p.mem.restCommitText : p.mem.restText, figSub: short ? (asked ? 'asked for' : 'in memory now') : '', verdict: '', bar: 0, why: '', rest: true,
      });
    }
    sync(lists.mem, mem);
  }

  function drawPanel(s) {
    if (!s || !s.header) return;
    drawSums(s);
    drawActs(s);
    drawFacts(s);
    drawTiles(s);
    drawGraphs();
    drawUse(s);
  }

  // ---- opening and closing: the same pattern as the Ask Claude panel ----
  function openPanel() {
    if (panelOpen || enabled !== true || !state || !state.header || customerView()) return;
    panelOpen = true;
    openedAt = Date.now();
    opener = els.chip;
    hideTip();
    sumKey = '';
    els.say.textContent = '';
    put(els.msg, '');
    hist.drawn = -1;
    drawPanel(state);
    els.wrap.hidden = false;
    els.panel.scrollTop = 0;
    els.chip.setAttribute('aria-expanded', 'true');
    document.addEventListener('keydown', onKey, true);
    els.panel.focus();
    // Main reads the list of programs only from now until the panel shuts.
    call('setPanel', true).then((r) => { if (r.ok && panelOpen) apply(r.data); });
  }
  // `tell` is false when main has already shut it (the monitor was switched off).
  function closePanel(returnFocus, tell) {
    if (!panelOpen) return;
    panelOpen = false;
    document.removeEventListener('keydown', onKey, true);
    els.wrap.hidden = true;
    els.chip.setAttribute('aria-expanded', 'false');
    if (tell !== false) call('setPanel', false);
    const back = opener;
    opener = null;
    if (!returnFocus) return;
    const to = back && back.offsetParent !== null ? back : els.search && els.search.offsetParent !== null ? els.search : null;
    if (to) { try { to.focus(); } catch { /* ignore */ } }
  }
  function onKey(e) {
    if (!panelOpen) return;
    // The search box would open on top of the panel.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); e.stopPropagation(); return; }
    if ($('tmPromptModal')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(true); return; }
    if (e.key !== 'Tab') return;
    const nodes = Array.from(els.panel.querySelectorAll('button, input, summary, a[href], [tabindex]:not([tabindex="-1"])')).filter((n) => !n.disabled && n.offsetParent !== null);
    if (!nodes.length) { e.preventDefault(); els.panel.focus(); return; }
    const a = nodes[0], z = nodes[nodes.length - 1];
    const at = document.activeElement;
    if (!els.panel.contains(at) || at === els.panel) { e.preventDefault(); (e.shiftKey ? z : a).focus(); }
    else if (e.shiftKey && at === a) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && at === z) { e.preventDefault(); a.focus(); }
  }

  // ---- the panel's buttons ----
  function askAbout() {
    if (!state || !canAsk(state)) return;
    // Shut first: main keeps a copy of these readings for Ask Claude at that moment.
    closePanel(false);
    window.TMAsk.openPerformance(els.chip);
  }
  async function taskManager(b) {
    if (b.disabled) return;
    b.disabled = true;
    put(els.msg, '');
    const r = await call('openTaskManager');
    b.disabled = false;
    if (!r.ok) put(els.msg, r.error || 'Task Manager could not be opened. Press Ctrl, Shift and Esc together to open it yourself.');
  }
  function driveHealth() {
    closePanel(false);
    if (window.TMJobs && window.TMJobs.openTab) window.TMJobs.openTab('drives');
  }

  // =====================================================================
  // On and off
  // =====================================================================
  function syncSwitches() {
    const on = enabled === true;
    if (els.offSwitch && els.offSwitch.checked !== on) els.offSwitch.checked = on;
    if (els.setSwitch) {
      if (els.setSwitch.checked !== on) els.setSwitch.checked = on;
      els.setSwitch.disabled = enabled === null;
      put(els.setState, enabled === null ? '' : on ? 'On.' : 'Off.');
    }
  }
  function listen() {
    if (unsub || enabled !== true || customerView() || typeof api.onSample !== 'function') return;
    const stop = api.onSample((s) => apply(s));
    unsub = typeof stop === 'function' ? stop : null;
  }
  function deafen() { if (unsub) { try { unsub(); } catch { /* ignore */ } unsub = null; } }

  // Everything main sends ends up here: a reading, or "the monitor is off".
  function apply(s) {
    if (!s || typeof s !== 'object' || s.v !== 1) return;
    if (s.enabled !== true) { goOff(); return; }
    if (enabled !== true) { enabled = true; syncSwitches(); }
    listen();
    if (customerView()) return;
    if (!s.header) return;              // nothing measured yet: the chip waits for the first reading
    // The very first reading has no processor figure (it takes two readings to work one out), so
    // the chip would open with a blank where the name and the percentage go. It waits for the next
    // reading, two seconds later, and no longer than that.
    if (!state && !s.header.cpu && waited < 2) { waited++; return; }
    state = s;
    remember(s);
    drawChip(s);
    if (els.home.hidden) { els.home.hidden = false; watchRoom(); fit(); }
    else if (hold && Date.now() >= hold.until) fitSoon();   // the wait after going down a size is over: see if the bigger one fits again
    if (tipOn) drawTip(s);
    if (panelOpen) drawPanel(s);
  }
  // Takes every trace of it away, so the top bar is as it was.
  function goOff() {
    enabled = false;
    state = null;
    waited = 0;
    deafen();
    stopWatching();
    hideTip();
    els.home.hidden = true;          // first, so focus leaving the panel is not sent to a chip that is going
    closePanel(true, false);
    if (els.home.parentNode !== els.bar || els.home.nextElementSibling !== els.ticket) els.bar.insertBefore(els.home, els.ticket);
    flag(els.mid, 'topbar__mid--tucked', false);
    flag(els.home, 'mon-wrap--gone', false);
    flag(els.home, 'mon-wrap--tight', false);
    flag(els.mid, 'topbar__mid--tight', false);
    current = null;
    hold = null;
    labelKey = '';
    forget();
    syncSwitches();
  }

  // One switch in two places. `from` is the one that was pressed.
  async function setEnabled(on, from) {
    if (switching) { syncSwitches(); return; }
    switching = true;
    const inPanel = from === els.offSwitch;
    if (els.setMsg) { put(els.setMsg, ''); flag(els.setMsg, 'test-err', false); }
    const r = await call('setEnabled', on);
    switching = false;
    if (!r.ok) {
      syncSwitches();
      const why = r.error || 'The monitor could not be switched ' + (on ? 'on' : 'off') + '. Close TM Toolset, open it again, then try once more.';
      if (inPanel && panelOpen) put(els.msg, why);
      else if (els.setMsg) { put(els.setMsg, why); flag(els.setMsg, 'test-err', true); }
      return;
    }
    apply(r.data);
    if (r.data.enabled !== true && enabled !== false) goOff();
    const unsaved = r.data.saved === false;
    const text = on ? (unsaved ? 'The monitor is on for now, but the choice could not be saved to this stick.' : '')
      : unsaved ? 'The monitor is off for now, but the choice could not be saved to this stick.' : 'The monitor is off. Nothing is being read. Turn it back on in Settings.';
    if (inPanel) { if (text) toast(text, unsaved); } else if (els.setMsg && unsaved) { put(els.setMsg, text); flag(els.setMsg, 'test-err', true); }
  }

  // Customer view: nothing is drawn and nothing is listened to until it ends.
  function onPresent(on) {
    if (on) { hideTip(); closePanel(false); deafen(); return; }
    if (enabled !== true) return;
    listen();
    call('getState').then((r) => { if (r.ok) apply(r.data); if (!els.home.hidden) fitSoon(); });
  }

  // =====================================================================
  // Start-up
  // =====================================================================
  function miniSlot(id) {
    const box = $(id);
    const of = box.querySelector('.mon__mv--of');
    return { box, k: box.querySelector('.mon__k'), pct: box.querySelector('.mon__mv--pct'), used: of.children[0], total: of.children[2] };
  }
  function init() {
    const card = $('monCard');
    els.home = $('monHome');
    els.wrap = $('monWrap');
    // An older main without the monitor: no chip, and no switch that would do nothing.
    if (!api || typeof api.getState !== 'function' || !els.home || !els.wrap) {
      if (card) { card.removeAttribute('data-sgroup'); card.hidden = true; }
      return;
    }
    const ids = {
      chip: 'monChip', mark: 'monMark', tip: 'monTip', mid: 'topbarMid', search: 'quickFindBtn', ticket: 'ticketControl', ticketInfo: 'ticketInfo', activity: 'activity',
      segCpu: 'monSegCpu', segMem: 'monSegMem', segDisk: 'monSegDisk', segNet: 'monSegNet',
      cpuLab: 'monCpuLab', cpuName: 'monCpuName', cpuVal: 'monCpuVal', cpuBar: 'monCpuBar',
      memLab: 'monMemLab', memUsed: 'monMemUsed', memTotal: 'monMemTotal', memBar: 'monMemBar',
      diskLab: 'monDiskLab', diskVal: 'monDiskVal', diskBar: 'monDiskBar', netDown: 'monNetDown', netUp: 'monNetUp',
      tipName: 'monTipName', tipHw: 'monTipHw', tipUp: 'monTipUp', tipFlag: 'monTipFlag', tipOwn: 'monTipOwn',
      panel: 'monPanel', sub: 'monSub', say: 'monSay', sums: 'monSums', acts: 'monActs', ask: 'monAsk', task: 'monTask', drives: 'monDrives', msg: 'monMsg',
      factCpu: 'monFactCpu', factMemK: 'monFactMemK', factMem: 'monFactMem', factUp: 'monFactUp',
      tileCpu: 'monTileCpu', tileCpuVal: 'monTileCpuVal', tileCpuSub: 'monTileCpuSub', cpuLine: 'monCpuLine', cpuArea: 'monCpuArea',
      tileMem: 'monTileMem', tileMemVal: 'monTileMemVal', tileMemSub: 'monTileMemSub', memLine: 'monMemLine', memArea: 'monMemArea',
      tileDisk: 'monTileDisk', tileDiskVal: 'monTileDiskVal', tileDiskSub: 'monTileDiskSub', diskLine: 'monDiskLine', diskArea: 'monDiskArea',
      tileNet: 'monTileNet', tileNetVal: 'monTileNetVal', tileNetSub: 'monTileNetSub', netLine: 'monNetLine', netArea: 'monNetArea', netLine2: 'monNetLine2',
      basic: 'monBasic', own: 'monOwn', ownLine: 'monOwnLine', ownNote: 'monOwnNote',
      use: 'monUse', useWait: 'monUseWait', useSoon: 'monUseSoon', cpuBlock: 'monCpuBlock', memBlock: 'monMemBlock', memHow: 'monMemHow', memNote: 'monMemNote',
      slowRow: 'monSlowRow', slow: 'monSlow', offSwitch: 'monOffSwitch',
      setSwitch: 'monSetSwitch', setState: 'monSetState', setMsg: 'monSetMsg',
    };
    for (const k of Object.keys(ids)) els[k] = $(ids[k]);
    // What each label means, in words anyone can reach: the labels' own hints only show to a mouse.
    const key = $('monKeyList');
    if (key) {
      for (const name of Object.keys(VERDICT)) {
        const dt = el('dt');
        dt.appendChild(el('span', 'mon-pill mon-pill--' + VERDICT[name][0], name));
        key.appendChild(dt);
        key.appendChild(el('dd', null, VERDICT[name][2]));
      }
    }
    els.bar = els.home.parentNode;
    els.brand = els.bar.querySelector('.brand');
    els.tipOwnRow = els.tipOwn.parentNode;
    els.m1 = miniSlot('monM1');
    els.m2 = miniSlot('monM2');
    lists.cpu = { box: $('monCpuList'), map: new Map() };
    lists.mem = { box: $('monMemList'), map: new Map() };

    // The chip: a button. Hover or keyboard focus shows the card, a press opens the panel.
    els.chip.addEventListener('click', () => openPanel());
    els.home.addEventListener('mouseenter', () => { if (!tipOn && !tipTimer) tipTimer = setTimeout(showTip, 250); });
    els.home.addEventListener('mouseleave', hideTip);
    // The card shows when Tab lands on the chip, not when focus is handed back to it as a panel shuts.
    // The card is also the chip's description for a screen reader, so it is filled in here even though it stays shut.
    els.chip.addEventListener('focus', () => { if (state) { drawTip(state); say(state); } });
    els.chip.addEventListener('keyup', (e) => { if (e.key === 'Tab' && document.activeElement === els.chip) showTip(); });
    els.chip.addEventListener('blur', () => { if (!fitting) hideTip(); });
    els.chip.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipOn) { e.stopPropagation(); hideTip(); } });

    $('monClose').addEventListener('click', () => closePanel(true));
    $('monBackdrop').addEventListener('click', () => { if (Date.now() - openedAt > 400) closePanel(true); });
    els.ask.addEventListener('click', askAbout);
    els.slow.addEventListener('click', askAbout);
    els.task.addEventListener('click', () => taskManager(els.task));
    els.drives.addEventListener('click', driveHealth);
    els.offSwitch.addEventListener('change', () => setEnabled(els.offSwitch.checked, els.offSwitch));
    if (els.setSwitch) els.setSwitch.addEventListener('change', () => setEnabled(els.setSwitch.checked, els.setSwitch));
    syncSwitches();

    if (window.tmPresent && window.tmPresent.onChange) window.tmPresent.onChange(onPresent);

    // What main has now. From here on it tells us: one reading every two seconds
    // while the monitor is on and the window is on screen, and nothing when off.
    call('getState').then((r) => {
      if (!r.ok) { if (card) { card.removeAttribute('data-sgroup'); card.hidden = true; } return; }
      if (r.data.enabled === true) { enabled = true; syncSwitches(); listen(); apply(r.data); }
      else if (r.data.v === 1) goOff();
    });
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init);
  else init();
})();
