'use strict';
// Header monitor: the engine. It owns the one timer, the readings of the last
// three minutes (memory only, never saved), the reader, and the copy of the
// latest readings that Ask Claude is given.
//
// Off means off: when the monitor is switched off there is no timer, no
// reader, no listener and no readings kept. Nothing here writes a log line or
// a file, and nothing is added to any report.
//
//   createEngine(deps) -> { init, start, setEnabled, setVisible, setPanel, getState, askSnapshot, shutdown, ... }
//
// deps: {
//   os, app (getAppMetrics), now, setInterval, clearInterval,
//   jobsRunning()          true while TM Toolset runs a job of its own
//   isWinPE                TM Rescue: processor and memory only
//   reader                 a reader from reader.js, or null for none (TM Rescue, not Windows)
//   powerMonitor           Electron's, for waking and unlocking
//   readEnabled()          async: the saved choice (true when nothing is saved)
//   saveEnabled(bool)      async: remember it; resolves false when it could not be saved
//   send(payload)          hands a payload to the page
// }

const nodeOs = require('node:os');
const { createHostSampler, ownUse, cpuNames, uptimeText } = require('./sampler');
const rules = require('./rules');
const programs = require('./programs');

const TICK_MS = 2000;
const KEEP_MS = 200000;          // readings older than this are dropped
const GAP_MS = 10000;            // a longer silence starts the readings again
const WAKE_GAP_MS = 60000;       // a silence this long that we did not cause: the PC was asleep
const FRESH_MS = 10000;          // a reader sample older than this is not shown
const CHIP_MS = 6500;            // the chip's processor figure: the last three readings
const ASK_LIVE_MS = 15000;
const ASK_KEEP_MS = 10 * 60 * 1000;
const { T, MIB } = rules;

const bad = (s) => s === 'amber' || s === 'red';
const round1 = (v) => Math.round(v * 10) / 10;
const mbps = (bytesSec) => round1((bytesSec * 8) / 1e6);

function createEngine(deps) {
  const d = deps || {};
  const os = d.os || nodeOs;
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const setI = d.setInterval || setInterval;
  const clearI = d.clearInterval || clearInterval;
  const rescue = !!d.isWinPE;
  const reader = rescue ? null : (d.reader || null);
  const sampler = createHostSampler({ os });
  const jobs = () => { try { return !!(typeof d.jobsRunning === 'function' && d.jobsRunning()); } catch { return false; } };

  let enabled = true;
  let started = false;         // the window has been shown
  let closed = false;          // the app is quitting
  let visible = true;
  let running = false;         // the timer is going
  let engaged = false;         // readings, listeners or a reader exist
  let ready = Promise.resolve();
  let timer = null;
  let powerOn = false;

  // Everything below is emptied when the monitor is switched off.
  let series = null;
  let info = null;
  let hw = null;
  let hwAt = 0;                // when the reader's one-off read arrived
  let host = null;
  let ownNow = null;
  let t2 = null;               // { at, c }: the reader's latest sample, cleaned
  let diskNow = null;
  let readerSelf = null;       // { cpuMs, at, cpuPct, wsBytes }
  let procs = null;            // { at, rows, total, commitBytes }
  let history = new Map();
  let runStart = 0;
  let lastTick = 0;
  let afterPause = false;
  let settleEvent = null;      // { kind: 'wake' | 'unlock', at }; a restart or a sign-in is worked out in settleOf
  let since = {};
  let panelOpen = false;
  let panelOpenAt = 0;
  let lastPayload = null;
  let lastAsk = null;
  let frozenAsk = null;

  const emptySeries = () => ({ cpu: [], mem: [], avail: [], disk: [], irq: [], ownCpu: [], rx: [], tx: [] });
  function forget() {
    series = emptySeries();
    info = null; hw = null; hwAt = 0; host = null; ownNow = null; t2 = null; diskNow = null; readerSelf = null; procs = null;
    history = new Map();
    runStart = 0; lastTick = 0; afterPause = false; settleEvent = null; since = {};
    lastPayload = null; lastAsk = null; frozenAsk = null;
  }
  forget();

  function push(list, t, v, job) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    list.push(job ? { t, v, job: true } : { t, v });
    while (list.length && list[0].t < t - KEEP_MS) list.shift();
  }
  function startAgain() {
    series = emptySeries();
    runStart = 0;
    since = {};
    readerSelf = null;
    sampler.reset();
  }

  const onWake = () => { settleEvent = { kind: 'wake', at: now() }; };
  const onUnlock = () => { settleEvent = { kind: 'unlock', at: now() }; };
  function power(on) {
    const pm = d.powerMonitor;
    if (!pm || on === powerOn) return;
    try {
      if (on) { pm.on('resume', onWake); pm.on('unlock-screen', onUnlock); }
      else { pm.removeListener('resume', onWake); pm.removeListener('unlock-screen', onUnlock); }
      powerOn = on;
    } catch { /* no power events: restarts are still noticed from the uptime */ }
  }

  function send(payload) {
    if (typeof d.send !== 'function') return;
    try { d.send(payload); } catch { /* the window has gone */ }
  }

  // ---- one reading ------------------------------------------------------------

  function tick() {
    if (!running) return;
    try {
      const t = now();
      if (lastTick && t - lastTick > GAP_MS) {
        if (!afterPause && t - lastTick > WAKE_GAP_MS) settleEvent = { kind: 'wake', at: t };
        startAgain();
      }
      afterPause = false;
      lastTick = t;
      if (!runStart) runStart = t;
      if (!info) info = sampler.info();
      const job = jobs();
      host = sampler.read();
      push(series.cpu, t, host.cpuPct, job);
      if (host.memPct !== null) { push(series.mem, t, host.memPct); push(series.avail, t, host.memAvailBytes); }
      let own = { cpuPct: 0, memBytes: 0, processes: 0, pids: [] };
      try { own = ownUse(d.app && typeof d.app.getAppMetrics === 'function' ? d.app.getAppMetrics() : []); } catch { /* keep zeros */ }
      const readerUp = !!(reader && reader.hasChild());
      ownNow = {
        cpuPct: Math.min(100, own.cpuPct + (readerUp && readerSelf ? readerSelf.cpuPct || 0 : 0)),
        memBytes: own.memBytes + (readerUp && readerSelf ? readerSelf.wsBytes || 0 : 0),
        processes: own.processes + (readerUp ? 1 : 0),
      };
      push(series.ownCpu, t, ownNow.cpuPct, job);
      if (reader) { reader.setOwnPids(own.pids); reader.check(); }
      evaluate(t);
      send(lastPayload);
    } catch { /* a failed reading is skipped: the next one is two seconds away */ }
  }

  function onSample(raw) {
    if (!running) return;
    try {
      const c = programs.cleanSample(raw);
      if (!c) return;
      const t = now();
      const job = jobs();
      t2 = { at: t, c };
      let top = null;
      for (const disk of c.disks) if (!top || disk.pct > top.pct) top = disk;
      diskNow = top;
      if (top) push(series.disk, t, top.pct, job);
      push(series.irq, t, c.irqPct, job);
      if (c.net) { push(series.rx, t, c.net.rxBytesSec); push(series.tx, t, c.net.txBytesSec); }
      if (c.self) {
        const prev = readerSelf;
        const next = { cpuMs: c.self.cpuMs, at: t, cpuPct: prev ? prev.cpuPct : 0, wsBytes: (c.self.wsMB || 0) * MIB };
        const threads = (info && info.threads) || 1;
        if (prev && prev.cpuMs !== null && next.cpuMs !== null && next.cpuMs >= prev.cpuMs && t > prev.at) {
          next.cpuPct = Math.min(100, ((next.cpuMs - prev.cpuMs) / (t - prev.at) / threads) * 100);
        }
        readerSelf = next;
      }
      if (c.procs && panelOpen) {
        procs = { at: t, rows: programs.smooth(history, programs.toRows(c.procs)), total: c.procs.total };
        evaluate(t);
        send(lastPayload);
      }
    } catch { /* a bad sample is skipped */ }
  }

  function onHardware(raw) {
    if (!engaged) return;
    try {
      const next = programs.cleanHardware(raw);
      if (next) { hw = next; hwAt = now(); }
    } catch { /* keep what we had */ }
  }

  // ---- the verdict, the payload for the page, the copy for Ask Claude ----------

  // With Fast Startup (Windows' default) shutting down and switching on again
  // does not start Windows' up-time from nothing, so a PC that has just been
  // switched on can look as if it has been up for days. Someone has always just
  // signed in, though, and the reader says how long ago that was.
  function settleOf(t, uptimeSec) {
    let best = null;
    if (Number.isFinite(uptimeSec) && uptimeSec >= 0 && uptimeSec < T.settleSec) best = { kind: 'restart', agoSec: uptimeSec };
    else if (hw && hwAt && typeof hw.signInSec === 'number') {
      const ago = hw.signInSec + (t - hwAt) / 1000;
      if (ago >= 0 && ago < T.settleSec) best = { kind: 'signin', agoSec: ago };
    }
    if (settleEvent) {
      const ago = (t - settleEvent.at) / 1000;
      if (ago >= 0 && ago < T.settleSec) { if (!best || ago < best.agoSec) best = { kind: settleEvent.kind, agoSec: ago }; }
      else settleEvent = null;
    }
    return best;
  }

  function mode(t) {
    if (rescue) return { mode: 'basic', basicReason: 'rescue' };
    if (!reader) return { mode: 'basic', basicReason: 'reader' };
    const st = reader.status();
    if (st === 'dead') return { mode: 'basic', basicReason: 'reader' };
    if (t2 && t - t2.at < FRESH_MS) return { mode: 'full', basicReason: null };
    return { mode: 'basic', basicReason: 'starting' };
  }

  function hardware(uptimeSec) {
    const names = cpuNames(info ? info.cpuModel : '');
    const total = info ? info.memTotalBytes : 0;
    const fitted = hw && hw.fittedBytes && hw.fittedBytes >= total * 0.5 ? hw.fittedBytes : null;
    return {
      cpuName: names.full,
      cpuShort: names.short,
      threads: info ? info.threads : 0,
      cores: hw && hw.cores ? hw.cores : null,
      memTotalBytes: total,
      usableGB: rules.gbNum(total),
      fittedGB: fitted ? Number(rules.fittedText(fitted)) : null,
      uptimeSec: Number.isFinite(uptimeSec) ? Math.round(uptimeSec) : null,
      uptimeText: uptimeText(uptimeSec),
    };
  }

  function evaluate(t) {
    let uptimeSec = null;
    try { uptimeSec = Number(os.uptime()); } catch { uptimeSec = null; }
    const m = mode(t);
    const fresh = m.mode === 'full';
    const tmJob = jobs();
    const hold = { measuring: !runStart || t - runStart < T.measureSec * 1000, settle: settleOf(t, uptimeSec) };
    const total = info ? info.memTotalBytes : 0;
    const facts = { memTotalBytes: total, threads: info ? info.threads : 0, cores: hw && hw.cores ? hw.cores : null, fittedBytes: hw ? hw.fittedBytes : null };
    // While the panel's list is up, TM Toolset's memory is judged on its row
    // there, so a warning and the row beneath it always give the same figure.
    const haveList = panelOpen && procs && t - procs.at < FRESH_MS;
    const listOwn = haveList ? procs.rows.find((r) => r.kind === 'own') : null;
    const pc = rules.judgePc({
      now: t,
      series: { cpu: series.cpu, mem: series.mem, avail: series.avail, disk: fresh ? series.disk : [], irq: fresh ? series.irq : [], ownCpu: series.ownCpu },
      latest: { commitPct: fresh ? t2.c.mem.commitPct : null, ownMemBytes: listOwn ? listOwn.memMB * MIB : (ownNow ? ownNow.memBytes : null) },
      hold, tmJob, since,
    });
    since = pc.since;

    const st = (list, sec) => rules.windowStats(list, t, sec).avg;
    const cpuAvg = st(series.cpu, T.avgSec);
    const memAvg = st(series.mem, T.avgSec);
    const diskAvg = fresh ? st(series.disk, T.avgSec) : null;
    const irqAvg = fresh ? st(series.irq, T.avgSec) : null;
    const rxAvg = fresh ? st(series.rx, T.avgSec) : null;
    const txAvg = fresh ? st(series.tx, T.avgSec) : null;
    const diskKind = (n) => { const k = hw && hw.disks.find((x) => x.n === n); return k ? k.kind : null; };
    const diskInfo = fresh && diskNow ? { drive: diskNow.letters.join(' '), kind: diskKind(diskNow.n) } : null;
    const avg = {
      windowSec: T.avgSec,
      cpuPct: cpuAvg === null ? null : Math.round(cpuAvg),
      memPct: memAvg === null ? null : Math.round(memAvg),
      memUsedGB: memAvg === null ? null : rules.gbNum((memAvg / 100) * total),
      memTotalGB: rules.gbNum(total),
      commitPct: fresh && t2.c.mem.commitPct !== null ? Math.round(t2.c.mem.commitPct) : null,
      pagefilePct: fresh && t2.c.mem.pagefilePct !== null ? Math.round(t2.c.mem.pagefilePct) : null,
      disk: diskAvg === null ? null : { pct: Math.round(diskAvg), drive: diskInfo ? diskInfo.drive : '', kind: diskInfo ? diskInfo.kind : null },
      net: rxAvg === null || txAvg === null ? null : { downMbps: mbps(rxAvg), upMbps: mbps(txAvg) },
      irqPct: irqAvg === null ? null : Math.round(irqAvg),
    };

    // The programs: only while the panel is open, judged once it has been open 30 seconds.
    const canList = !!reader && !rescue && reader.status() !== 'dead';
    const judged = haveList
      ? rules.judgePrograms({ rows: procs.rows, pc, facts, cpuPct: cpuAvg, tmJob, ready: t - panelOpenAt >= T.panelSec * 1000 })
      : null;
    const summary = rules.summarise({
      pc, programs: judged, panel: { open: panelOpen, listing: panelOpen && canList }, avg, disk: diskInfo, facts, hold, tmJob, rescue,
    });

    const chipCpu = st(series.cpu, CHIP_MS / 1000);
    const cpuNow = chipCpu !== null ? chipCpu : (host && host.cpuPct !== null ? host.cpuPct : null);
    const header = host ? {
      overall: pc.overall,
      cpu: cpuNow === null ? null : { pct: Math.round(cpuNow), state: pc.states.cpu },
      mem: host.memPct === null ? null : {
        pct: Math.round(host.memPct), usedBytes: host.memUsedBytes, totalBytes: host.memTotalBytes,
        usedGB: rules.gbNum(host.memUsedBytes), totalGB: rules.gbNum(host.memTotalBytes), state: pc.states.mem,
      },
      disk: fresh && diskNow ? { pct: Math.round(diskNow.pct), state: pc.states.disk } : null,
      net: fresh && t2.c.net ? { downMbps: mbps(t2.c.net.rxBytesSec), upMbps: mbps(t2.c.net.txBytesSec) } : null,
      irq: fresh && t2.c.irqPct !== null ? { pct: Math.round(t2.c.irqPct), state: pc.states.irq } : null,
      tmJob,
    } : null;

    const ownRow = judged ? judged.rows.find((r) => r.kind === 'own') : null;
    const own = ownRow
      ? { cpuPct: Math.round(ownRow.cpuPct), memMB: Math.round(ownRow.memMB), processes: ownRow.count, state: pc.states.own, source: 'list' }
      : ownNow
        ? { cpuPct: Math.round(ownNow.cpuPct), memMB: Math.round(ownNow.memBytes / MIB), processes: ownNow.processes, state: pc.states.own, source: 'app' }
        : null;

    const memShort = bad(pc.states.mem);
    lastPayload = {
      v: 1,
      enabled: true,
      mode: m.mode,
      basicReason: m.basicReason,
      paused: false,
      at: t,
      hardware: hardware(uptimeSec),
      header,
      own,
      summary: { lines: summary.lines, buttons: summary.buttons },
      avg,
      panelOpen,
      panelOpenSec: panelOpen ? Math.max(0, Math.round((t - panelOpenAt) / 1000)) : 0,
      programsState: !panelOpen ? 'closed' : judged ? 'ready' : canList ? 'waiting' : 'none',
      programs: judged ? programs.panelLists(judged, {
        memShort, memTotalBytes: total, memUsedBytes: host ? host.memUsedBytes : 0,
        commitBytes: fresh ? t2.c.mem.commitBytes : null, totalCpuPct: procs.total.cpuPct,
      }) : null,
    };

    lastAsk = hold.measuring ? null : {
      at: t,
      basic: m.mode !== 'full',
      basicReason: m.basicReason,
      settling: hold.settle ? hold.settle.kind : null,
      overall: pc.overall,
      headline: summary.headline,
      uptimeSec: lastPayload.hardware.uptimeSec,
      uptimeText: lastPayload.hardware.uptimeText,
      threads: facts.threads,
      cores: facts.cores,
      memTotalBytes: total,
      memTotalGB: rules.gbNum(total),
      avg: {
        windowSec: avg.windowSec, cpuPct: avg.cpuPct, memPct: avg.memPct, memUsedGB: avg.memUsedGB,
        commitPct: avg.commitPct, pagefilePct: avg.pagefilePct,
        disk: avg.disk ? { pct: avg.disk.pct, kind: avg.disk.kind } : null,
        net: avg.net ? { downMbps: avg.net.downMbps, upMbps: avg.net.upMbps } : null,
      },
      tmJob,
      fired: pc.fired.concat(judged ? judged.fired : []).map((f) => ({ id: f.id, text: f.text })),
      heldBusy: judged ? judged.heldBusy.map((b) => ({ exe: b.exe, what: b.what })) : [],
      programs: judged ? { at: procs.at, sortedBy: 'asked', rows: programs.askRows(judged) } : null,
    };
  }

  // ---- on, off, paused ------------------------------------------------------------

  function run() {
    if (running) return;
    running = true;
    engaged = true;
    power(true);
    if (lastTick) afterPause = true;
    timer = setI(tick, TICK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    if (reader) { reader.start(); reader.setPaused(false); reader.setProcs(panelOpen); }
    tick();
  }
  function pause() {
    if (!running) return;
    running = false;
    if (timer) { clearI(timer); timer = null; }
    if (reader) reader.setPaused(true);
    if (lastPayload) lastPayload = Object.assign({}, lastPayload, { paused: true });
  }
  function stopAll() {
    running = false;
    if (timer) { clearI(timer); timer = null; }
    if (reader) { try { reader.stop(); } catch { /* nothing to stop */ } }
    power(false);
    panelOpen = false;
    panelOpenAt = 0;
    forget();
    engaged = false;
  }
  function apply() {
    if (closed || !enabled || !started) { if (engaged) stopAll(); return; }
    if (!visible) { pause(); return; }
    run();
  }

  const OFF = () => ({ v: 1, enabled: false, mode: 'off' });
  function state() {
    if (!enabled) return OFF();
    if (lastPayload) return lastPayload;
    return {
      v: 1, enabled: true, mode: 'basic', basicReason: 'starting', paused: !visible || !started, at: now(),
      hardware: null, header: null, own: null, summary: null, avg: null, panelOpen, panelOpenSec: 0,
      programsState: panelOpen ? 'waiting' : 'closed', programs: null,
    };
  }

  return {
    // Reads the saved choice. Never throws; when it cannot be read the monitor is on.
    init() {
      ready = (async () => {
        try { enabled = (await d.readEnabled()) !== false; } catch { enabled = true; }
      })();
      return ready;
    },
    // Called once the window has been shown.
    async start() {
      try { await ready; } catch { /* on by default */ }
      if (closed) return;
      started = true;
      try { apply(); } catch { /* the app starts without the monitor */ }
    },
    async setEnabled(on) {
      try { await ready; } catch { /* on by default */ }
      const next = !!on;
      const changed = next !== enabled;
      enabled = next;
      try { apply(); } catch { /* off still means off below */ }
      if (!enabled) { if (engaged) stopAll(); if (changed) send(OFF()); }
      let saved = true;
      try { saved = (await d.saveEnabled(next)) !== false; } catch { saved = false; }
      return Object.assign({}, state(), { saved });
    },
    // The window was minimised or hidden (false), or is back (true).
    setVisible(on) {
      visible = !!on;
      try { apply(); } catch { /* next change tries again */ }
    },
    // The page says its panel is open or shut. The program list is read only while it is open.
    setPanel(on) {
      const next = !!on && enabled;
      if (next !== panelOpen) {
        if (!next && lastAsk && lastAsk.programs) frozenAsk = lastAsk;
        panelOpen = next;
        panelOpenAt = next ? now() : 0;
        procs = null;
        history = new Map();
        if (reader && engaged) reader.setProcs(next);
        if (running) { try { evaluate(now()); send(lastPayload); } catch { /* next tick */ } }
      }
      return state();
    },
    getState: state,
    // Main's own copy for Ask Claude, or null (see CONTRACT.md). A fresh object each call.
    askSnapshot() {
      if (!enabled || closed) return null;
      const t = now();
      const live = lastAsk && t - lastAsk.at <= ASK_LIVE_MS ? lastAsk : null;
      const pick = live && live.programs ? live
        : frozenAsk && t - frozenAsk.at <= ASK_KEEP_MS ? frozenAsk
          : live;
      if (!pick) return null;
      const copy = JSON.parse(JSON.stringify(pick));
      copy.ageSec = Math.max(0, Math.round((t - pick.at) / 1000));
      return copy;
    },
    shutdown() {
      closed = true;
      try { stopAll(); } catch { /* quitting anyway */ }
    },
    // The reader's callbacks.
    onSample,
    onHardware,
    onReaderChange() { /* the next tick reports it */ },
    // For tests.
    isRunning: () => running,
    isEngaged: () => engaged,
  };
}

module.exports = { createEngine, TICK_MS, FRESH_MS, ASK_KEEP_MS };
