'use strict';
// Low-spec PC: IPC and the wiring into main.
//
//   lowspec:status        ({ fresh? })                 the band, the reasons, the stage, anything waiting
//   lowspec:startReading  ({ which: 'before'|'after' }) start an idle reading
//   lowspec:stopReading   ()                           stop it (no figure is kept)
//   lowspec:list          ()                           what could be switched off on this PC
//   lowspec:apply         ({ ids: [...], restorePoint }) make the chosen changes
//   lowspec:putBack       ({ recordId })               put one undo record back
//   lowspec:restartNow    ()                           restart this PC (state is already saved)
//   lowspec:finish        ({ withoutFigures: true })   finish without an after reading
//   lowspec:setReport     ({ leaveOut: boolean })      keep it off, or put it on, the customer report
//   lowspec:result        ()                           the result, the report lines, the Syncro note
//   lowspec:event         (event to the page)          { type: 'reading' | 'apply' | 'changed', ... }
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// Rules:
//   - Nothing changes until lowspec:apply. The page sends only ids from the
//     list main made for this PC; main never takes a registry path, a value or
//     a program path from the page.
//   - Every argument is checked. Anything unexpected is refused.
//   - In TM Rescue every channel refuses with a plain message.
//   - The log gets counts only. Nothing about the customer's PC is logged.
//   - "Restart now" starts Windows' own shutdown.exe from System32 with fixed
//     arguments, and only after the run's state is on the stick. Its answer is
//     read: if Windows refuses, the page is told to restart from the Start menu.
//   - After a restart the waiting reading starts by itself, once, when the app
//     is first asked for its status (see autoStart below).
//   - Every call that changes what the stick holds sends { type: 'changed' }.
//
// Main calls register() once and shutdown() on quit.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createPs, RECORD_ID } = require('./ps');
const { cleanFacts } = require('./facts');
const { bandOf } = require('./bands');
const { createReading, tilesOf, footnote, readLine } = require('./reading');
const { READING } = require('./thresholds');
const { createStore, cleanFigures, EXTRAS } = require('./store');
const { buildResult } = require('./result');
const C = require('./catalogue');
const X = require('./text');

const NOT_UNDERSTOOD = 'That was not understood. Close TM Toolset, open it again, then try once more.';
const RESCUE = 'Low-spec PC is not part of TM Rescue. Start Windows on this PC and open TM Toolset there.';
const NOT_WINDOWS = 'Low-spec PC needs Windows, so it cannot be used here.';
const BUSY = 'Low-spec PC is already doing something. Wait for it to finish, then try again.';
const ID = /^[a-z0-9-]{1,40}$/;
const JOBS_WITH_STEPS = ['tuneup', 'newpc', 'visit'];
// A reading that was waiting for a restart starts by itself only on the day it
// was asked for. Later than that, the card and its button are still there.
const AUTO_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// A second antivirus among the programs a job removed (Defender is Windows' own).
const SECOND_AV = /(mcafee|norton|symantec|avast|\bavg\b|avira|kaspersky|bitdefender|\beset\b|sophos|webroot|trend ?micro|panda|totalav|bullguard|f-secure|comodo|zonealarm|\bk7|\bg ?data\b|anti-?virus)/i;

const isObj = X.isObj;
const fail = (err) => ({ ok: false, error: (err && err.message) || 'Low-spec PC could not do that. Try again.' });
const onlyKeys = (o, keys) => isObj(o) && Object.keys(o).every((k) => keys.includes(k));

let live = null;

// deps: { app, powerMonitor, isWinPE, getDataDir, getMachineId, getWindow, jobsRunning(mine),
//         jobFacts(), tmLog, monitor (the header monitor's module), systemFolder,
//         powerSaveBlocker (Electron's: keeps the PC awake during a reading),
//         platform, runScript, clock, T, spawn, os (tests) }
function register(ipcMain, deps) {
  const d = deps || {};
  const platform = d.platform || process.platform;
  const rescue = !!d.isWinPE;
  const usable = !rescue && (platform === 'win32' || !!d.runScript);
  const now = () => (d.clock ? d.clock.now() : Date.now());
  const appStartAt = now();
  const osMod = d.os || os;
  const ps = createPs({ runScript: d.runScript, platform });
  const store = createStore({ dir: () => d.getDataDir(), machineId: () => d.getMachineId(), now });
  const log = (action, status, detail) => { try { if (typeof d.tmLog === 'function') d.tmLog('lowspec', action, status, detail); } catch { /* never breaks the app */ } };
  const send = (payload) => {
    try {
      const w = typeof d.getWindow === 'function' ? d.getWindow() : null;
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('lowspec:event', payload);
    } catch { /* the window has gone */ }
  };
  const changed = () => send({ type: 'changed' });

  let factsP = null;          // this PC's parts, read once per run of the app
  let facts = null;
  let band = null;
  let catalogue = null;       // the latest list, with its private id -> target map
  let listRaw = null;
  let records = null;         // undo records on this PC (null until the list has been read)
  let effects = null;         // "Did the changes take effect?" for this start of Windows
  let effectsP = null;
  // Counts up every time the run moves on to other changes (a new apply, a put
  // back, another job). A check still on its way to Windows then belongs to an
  // older undo record: its answer is dropped when it comes back (startEffects).
  // It is also forgotten at once (effectsP), so nobody waits for an answer that
  // will be dropped and then carries on as if the check had been made: whoever
  // needs the check next asks a fresh one.
  let effectsGen = 0;
  const dropEffects = () => { effects = null; effectsP = null; effectsGen++; };
  let lastApply = null;       // the last apply's rows, by name (this run of the app only)
  let lastBack = null;
  let busy = '';              // 'apply' | 'putback' | 'list' | ''
  let jobCache = { at: 0, v: null };

  async function readFacts(fresh) {
    if (!usable) return null;
    if (fresh || !factsP) {
      factsP = ps.run('facts').then((raw) => {
        const f = cleanFacts(raw);
        if (f.read) { facts = f; band = bandOf(f); }
        return facts;
      }).catch(() => facts);
    }
    return factsP;
  }

  async function jobFacts() {
    const t = now();
    if (t - jobCache.at < 3000) return jobCache.v;
    let v = null;
    try { v = typeof d.jobFacts === 'function' ? await d.jobFacts() : null; } catch { v = null; }
    jobCache = { at: t, v: isObj(v) ? v : null };
    return jobCache.v;
  }
  const runOf = (job) => (job && typeof job.job === 'string' && Number.isInteger(job.startedAt) && job.startedAt > 0 ? job.job + ':' + job.startedAt : '');
  let inJobNow = false;

  const sampler = (() => {
    try { return require('../monitor/sampler').createHostSampler({ os: osMod }); } catch { return null; }
  })();
  function ownMem() {
    try {
      const m = d.app && typeof d.app.getAppMetrics === 'function' ? d.app.getAppMetrics() : [];
      let kb = 0;
      for (const p of m) if (p && p.memory && X.isNum(p.memory.workingSetSize)) kb += p.memory.workingSetSize;
      return kb > 0 ? kb * 1024 : null;
    } catch { return null; }
  }

  const reading = createReading({
    clock: d.clock, T: d.T,
    sampleHost: () => (sampler ? sampler.read() : null),
    ownMemBytes: ownMem,
    openMonitor: (o) => (d.monitor && typeof d.monitor.openReading === 'function' ? d.monitor.openReading(o) : null),
    idleSeconds: () => (d.powerMonitor && typeof d.powerMonitor.getSystemIdleTime === 'function' ? d.powerMonitor.getSystemIdleTime() : null),
    onBattery: () => {
      if (!d.powerMonitor) return null;
      if (typeof d.powerMonitor.isOnBatteryPower === 'function') return !!d.powerMonitor.isOnBatteryPower();
      return typeof d.powerMonitor.onBatteryPower === 'boolean' ? d.powerMonitor.onBatteryPower : null;
    },
    fair: () => ps.run('fair'),
    psBusy: () => ps.active() > 0,
    // Nobody touches the PC for a quarter of an hour: without this Windows may put it to sleep.
    // Two requests are held until the reading ends. "Keep the PC awake" alone is
    // not enough on a laptop with Modern Standby: there the PC goes to sleep the
    // moment its screen switches off, so the screen is kept on as well.
    keepAwake: () => {
      const b = d.powerSaveBlocker;
      if (!b || typeof b.start !== 'function') return null;
      const ids = [];
      for (const kind of ['prevent-app-suspension', 'prevent-display-sleep']) {
        try { ids.push(b.start(kind)); } catch { /* the other one still helps */ }
      }
      if (!ids.length) return null;
      return () => { for (const id of ids) { try { if (typeof b.isStarted !== 'function' || b.isStarted(id)) b.stop(id); } catch { /* already released */ } } };
    },
    // Our own questions to Windows are not "TM Toolset scanning or cleaning".
    jobsRunning: () => (typeof d.jobsRunning === 'function' ? !!d.jobsRunning(ps.active()) : false),
    driveLetter: () => (facts && facts.drive ? facts.drive.letter : 'C:'),
    uptimeMs: () => osMod.uptime() * 1000,
    appStartAt,
    inJob: () => inJobNow,
    emit: (view) => send({ type: 'reading', reading: view }),
    onDone: (which, figures, extra) => { saveReading(which, figures, extra).then(changed, changed); },
  });

  const partsNow = () => ({
    memGB: facts && facts.memory ? facts.memory.usableGB : null,
    driveKind: facts && facts.drive ? facts.drive.kind : null,
    driveGB: facts && facts.drive && X.isNum(facts.drive.sizeBytes) ? Math.round(facts.drive.sizeBytes / 1e9) : null,
  });

  async function saveReading(which, figures, extra) {
    const clean = cleanFigures(figures);
    if (!clean) return;
    // Memory may have been fitted since the app last read the parts.
    if (which === 'after') await readFacts(true);
    const job = await jobFacts();
    const e = await store.update((s) => {
      if (which === 'before') {
        // A new before reading starts a new run: the old readings and counts go.
        s.before = clean; s.after = null; s.noAfter = false; s.applied = null; s.back = null; s.leaveOut = false; s.wantBefore = null;
        s.parts = { before: partsNow(), after: null };
        s.seen = { edge: !!(extra && extra.seen && extra.seen.edge), chrome: !!(extra && extra.seen && extra.seen.chrome) };
        s.run = runOf(job);
      } else {
        s.after = clean; s.noAfter = false;
        s.parts.after = partsNow();
      }
    });
    log('reading', 'ok', which);
    // The after reading also goes into the undo record on the PC (figures only).
    if (which === 'after' && e && e.applied && e.applied.record) {
      try { await ps.run('attach', { recordId: e.applied.record, plan: recordReading(clean) }); } catch { /* the stick has it */ }
    }
  }

  // The figures an undo record may hold: numbers only.
  function recordReading(f) {
    if (!f) return null;
    const out = {};
    for (const k of ['at', 'memUsedGB', 'memTotalGB', 'cpuPct', 'diskPct', 'procs', 'startup', 'startSec']) out[k] = X.isNum(f[k]) ? f[k] : null;
    return out;
  }

  // This PC's saved run. A different guided job running now starts a fresh one:
  // readings from an earlier job are never shown as this job's.
  async function entry(job) {
    const s = await store.get();
    const run = runOf(job);
    if (!run || s.run === run) return s;
    if (!s.run) { const kept = await store.update((e) => { e.run = run; }); return kept || s; }
    const fresh = await store.update((e) => {
      e.before = null; e.after = null; e.noAfter = false; e.applied = null; e.back = null; e.leaveOut = false; e.wantBefore = null;
      e.parts = { before: null, after: null }; e.seen = { edge: false, chrome: false }; e.run = run;
    });
    dropEffects(); lastApply = null; lastBack = null;
    return fresh || s;
  }

  const bootAt = () => now() - osMod.uptime() * 1000;
  // Has this PC started again since the changes were made? The clock alone
  // cannot be trusted with that: Windows corrects a wrong clock by itself, and a
  // jump either way would look like a restart, or hide one. So, in this order:
  //   Windows has been running for less time than it had been when the changes
  //   were made: it has restarted, whatever the clock says;
  //   this run of TM Toolset made the changes: it has not (a restart closes the app);
  //   otherwise the clock decides, as before.
  let appliedHere = null;
  const restartedSince = (a) => {
    const up = osMod.uptime() * 1000;
    if (X.isNum(a.up) && X.isNum(up) && up < a.up) return true;
    if (appliedHere !== null && appliedHere === a.at) return false;
    return bootAt() > a.at;
  };
  // Changes made and not put back since (a put back that left rows for later still counts as open).
  const backSince = (s) => !!(s.back && s.applied && s.back.at > s.applied.at);
  const stillOpen = (s) => !!(s.applied && s.applied.record && (!backSince(s) || s.back.open === true));

  // Start a reading, and remember on the stick when a before reading said
  // "restart first": after that restart it starts by itself (autoStart).
  async function startNow(which) {
    const v = await reading.start(which);
    if (which === 'before' && v && v.stage === 'restart-first') await store.update((s) => { s.wantBefore = now(); });
    return v;
  }

  // "Restart, sign in, open TM Toolset from the stick again. There is nothing to
  // press." The first time the app is asked for its status after a restart, the
  // reading that was waiting for that restart starts by itself:
  //   the after reading, when changes were made and the PC has started since;
  //   the before reading, when the last try said "restart first" and it has.
  // Once per run of the app, only while the PC is freshly started (later the
  // reading would only say "restart first" again), and only within a day.
  let autoTried = false;
  function autoStart(s, stage) {
    if (autoTried) return;
    autoTried = true;
    const t = now();
    const up = osMod.uptime() * 1000;
    const limit = d.T && X.isNum(d.T.limitMs) ? d.T.limitMs : READING.limitMs;
    if (!(up >= 0 && up < limit)) return;
    let which = '';
    // (With no before reading an after reading has nothing to be compared with: it is never started unasked.)
    if (stage === 'after' && s.applied && s.before && t - s.applied.at < AUTO_MAX_AGE_MS) which = 'after';
    else if (stage === 'before' && Number.isInteger(s.wantBefore) && bootAt() > s.wantBefore && t - s.wantBefore < AUTO_MAX_AGE_MS) which = 'before';
    if (!which) return;
    (async () => {
      // The after reading is only for the same person: wait for that check.
      // That wait can be a long one. The run must still be the one that was
      // waiting: if the changes were put back, made again, or another job
      // started a fresh run meanwhile, nothing starts by itself.
      if (which === 'after' && !(await samePersonChecked(s.applied.record))) return;
      if (which === 'after' && effects && effects.sameUser === false) return;
      if (busy || reading.active()) return;
      await startNow(which);
      log('reading', 'started', which + ' by itself after the restart');
      changed();
    })().catch(() => { /* the card and its button are still there */ });
  }

  function stageOf(s) {
    if (backSince(s)) return 'result';
    if (!s.applied) return s.before ? 'changes' : 'before';
    // Changes were made: the PC must have started again since.
    if (!restartedSince(s.applied)) return 'restart';
    if (s.after || s.noAfter) return 'result';
    return 'after';
  }

  function stepper(stage) {
    const order = ['before', 'changes', 'restart', 'after', 'result'];
    const labels = { before: 'Before reading', changes: 'Choose changes', restart: 'Restart', after: 'After reading', result: 'Result' };
    const at = order.indexOf(stage);
    return order.map((id, i) => ({ id, label: labels[id], state: i < at ? 'done' : i === at ? 'now' : 'todo' }));
  }

  function savedReading(which, f) {
    if (!f) return null;
    return { which, figures: f, badge: 'Fair reading', head: 'Idle reading: ' + which, line: readLine(which, f, inJobNow), tiles: tilesOf(f), footnote: footnote(f) };
  }

  function detect(job) {
    if (!band) {
      return {
        band: 'unknown', title: 'This PC could not be read', chip: 'Not read', summary: '', pickerLine: '', whyLine: '', countLine: 'TM Toolset could not read this PC\u2019s memory, processor and drive, so it is not treated as low-spec.',
        parts: [], windows: null, steps: 'none', offerLine: '', scanRows: [],
      };
    }
    const b = band;
    const adds = b.band === 'low' ? 'added' : b.band === 'borderline' ? 'offered' : 'none';
    let offerLine = '';
    if (b.band === 'borderline') offerLine = b.pickerLine + ' The low-spec steps are offered, not added. They need two restarts and about 30 minutes of waiting.';
    else if (b.band === 'low') offerLine = b.pickerLine + ' Three low-spec steps are added to Tune-up, New PC setup and Maintenance visit.';
    return {
      band: b.band, title: b.title, chip: b.chip, summary: b.summary, pickerLine: b.pickerLine, whyLine: b.whyLine, countLine: b.countLine,
      // One row per part, in screen order: memory, Windows drive, processor.
      parts: b.parts.map((p) => ({ id: p.id, label: p.label, level: p.level, tag: p.level === 'low' ? 'Low' : p.level === 'borderline' ? 'Borderline' : p.level === 'fine' ? 'Fine' : 'Not read', head: p.head, detail: p.detail, lines: p.lines })),
      windows: b.windows,
      // What a job does by itself: 'added' (Low), 'offered' (Borderline), 'none'.
      steps: adds,
      stepsApply: !!(job && JOBS_WITH_STEPS.includes(job.job)),
      offerLine,
      // The Issue scan card: only the parts that are Low or Borderline.
      scanRows: b.parts.filter((p) => p.level === 'low' || p.level === 'borderline').map((p) => ({ id: p.id, level: p.level, tag: p.level === 'low' ? 'Low' : 'Borderline', label: p.label, text: p.card })),
    };
  }

  function recordInfo(rec) {
    if (!rec) return null;
    return { id: rec.id, at: rec.at, date: X.dateText(rec.at), count: rec.rows, state: rec.state };
  }

  async function status(args) {
    if (!usable) {
      return { available: false, reason: rescue ? RESCUE : NOT_WINDOWS, band: 'unknown', detect: null, stage: 'before', stepper: [], reading: null, before: null, after: null, noAfter: false, applied: null, applyResult: null, backResult: null, back: null, waiting: { restart: false, afterReading: false, putBack: null, restartCard: null }, effects: null, run: { inJob: false, job: '' }, leaveOut: false, busy: '', intro: null };
    }
    await readFacts(!!(args && args.fresh));
    const job = await jobFacts();
    inJobNow = !!(job && job.job);
    const s = await entry(job);
    const stage = stageOf(s);
    // After the restart: look once at whether the changes took.
    if ((stage === 'after' || stage === 'result') && s.applied && s.applied.record && !effects && !effectsP) startEffects(s.applied.record);
    autoStart(s, stage);
    const open = records ? records.filter((r) => r.state === 'open') : null;
    const view = reading.view();
    const applied = s.applied ? {
      at: s.applied.at, record: s.applied.record, done: s.applied.done, refused: s.applied.refused, already: s.applied.already,
      restorePoint: s.applied.restorePoint,
      headline: applyHeadline(s.applied.done, s.applied.refused),
      line: applyLine(s.applied),
    } : null;
    return {
      available: true, reason: '',
      band: band ? band.band : 'unknown',
      detect: detect(job),
      stage,
      // "Read again" (or a new before reading) from the result: while that reading
      // is on screen the steps along the top point at it, not at "Result".
      stepper: stepper(stage === 'result' && ['checking', 'settling', 'quiet', 'reading'].includes(view.stage) && (view.which === 'after' || view.which === 'before') ? view.which : stage),
      reading: view.stage === 'idle' ? null : view,
      // The reading's timings in minutes, for the words on the page.
      times: { settleMin: Math.round(timing('settleMs') / 60000), readMin: Math.round(timing('windowMs') / 60000), limitMin: Math.round(timing('limitMs') / 60000) },
      before: savedReading('before', s.before),
      after: savedReading('after', s.after),
      noAfter: s.noAfter,
      applied,
      // The last apply and put back by name: only in the run of the app that made them.
      applyResult: lastApply,
      backResult: lastBack,
      back: s.back,
      waiting: {
        restart: stage === 'restart',
        afterReading: stage === 'after',
        // null: not looked yet (lowspec:list looks). Else the newest record not yet put back.
        putBack: open === null ? (stillOpen(s) ? { id: s.applied.record, at: s.applied.at, date: X.dateText(s.applied.at), count: s.applied.done, state: 'open' } : null) : recordInfo(open[0] || null),
        restartCard: stage === 'restart' ? restartCard(job) : null,
      },
      effects,
      run: { inJob: inJobNow, job: job && job.job ? job.job : '' },
      leaveOut: s.leaveOut,
      busy,
      intro: 'For PCs that are small for the Windows they run. It reads the PC with nothing open, you choose what to switch off, and it reads again after a restart. The report shows both readings. In a job they cover everything done between them, not only these switches. You choose every change, and every change can be put back.',
    };
  }

  const timing = (key) => (d.T && X.isNum(d.T[key]) ? d.T[key] : READING[key]);
  function applyHeadline(done, refused) {
    if (!done && !refused) return 'No changes made.';
    let s = done + ' ' + X.plural(done, 'change') + ' made.';
    if (refused) s += ' ' + refused + ' could not be made.';
    return s;
  }
  function applyLine(a) {
    if (!a.record) return a.done ? 'The changes were made.' : 'Nothing was changed. The after reading will show what the rest of the work did.';
    return 'The undo record is saved on this PC' + (a.restorePoint && a.restoreAt ? ', and a System Restore point was made at ' + X.clock(a.restoreAt) + '.' : '.');
  }
  function restartCard(job) {
    const inJob = !!(job && job.job);
    return {
      title: 'Restart needed',
      text: 'Restart this PC, sign in as the same person, then open TM Toolset from the stick again. ' + (inJob ? 'It finds this job and carries on at \u201cRestart and read again\u201d.' : 'The Low-spec PC tab carries on with the after reading.') + ' Allow about 15 minutes: 10 for the PC to settle, 3 to read.',
      sub: 'Use Restart, not Shut down. After a shut-down Windows does not start completely fresh, so the reading would not be a fair one.',
      later: inJob ? 'The job waits at \u201cRestart and read again\u201d.' : 'The after reading waits until you restart.',
    };
  }

  // The after reading is only for the same person, and that is known only from
  // the check made after the restart. This waits for the check that is about
  // the changes on this PC NOW: one already on its way, or a fresh one if there
  // is none. An answer asked for before the run moved on is never waited for
  // (dropEffects forgets it), and if the run moves on during this wait the
  // answer is not about this PC any more.
  // -> false when the run moved on meanwhile: start nothing. Otherwise true,
  //    and "effects" holds the answer (or stays null if Windows gave none: the
  //    check could not be made, which is not a refusal).
  async function samePersonChecked(recordId) {
    if (!recordId) return true;
    const gen = effectsGen;
    if (!effects) {
      if (!effectsP) startEffects(recordId);
      await effectsP;
    }
    return gen === effectsGen;
  }

  function startEffects(recordId) {
    const gen = effectsGen;
    const p = ps.run('check', { recordId }).then((raw) => {
      if (effectsP === p) effectsP = null;
      // The run has moved on since this was asked: the answer is about an older
      // record, so it is dropped. The page is told, so it asks again if it still wants one.
      if (gen !== effectsGen) { changed(); return; }
      if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) { effects = { title: 'Did the changes take effect?', note: 'The undo record on this PC could not be read, so this was not checked.', checks: [], sameUser: null }; changed(); return; }
      const rows = raw.rows.filter(isObj).slice(0, 64).map((r) => ({ ref: refOf(r), set: typeof r.set === 'boolean' ? r.set : null, running: typeof r.running === 'boolean' ? r.running : null, label: typeof r.label === 'string' ? r.label : '' })).filter((r) => r.ref);
      const checks = [];
      // Start-up programs that stayed away share one line: "Spotify and Steam did not start".
      const quiet = [];
      for (const r of rows) {
        const name = C.rowName(r.ref, r.label);
        const c = C.checkText(r.ref, name, r);
        // "Did not start" is only said of a program that was looked for and not found.
        if ((r.ref.kind === 'startup' || r.ref.kind === 'app') && c.state === 'ok' && r.running === false) quiet.push(name);
        else checks.push(c);
      }
      if (quiet.length) checks.unshift({ state: 'ok', text: X.joinAnd(quiet) + ' did not start' });
      effects = { title: 'Did the changes take effect?', note: 'Checked after the restart', checks, sameUser: typeof raw.sameUser === 'boolean' ? raw.sameUser : null };
      changed();
    }).catch(() => { if (effectsP === p) effectsP = null; });
    effectsP = p;
  }

  // A row as lowspec.ps1 names it -> a checked reference, or null.
  function refOf(r) {
    if (!isObj(r)) return null;
    const scope = r.scope === 'machine' ? 'machine' : 'user';
    if (r.kind === 'fixed' && C.FIXED.includes(r.id)) return { kind: 'fixed', id: r.id, scope };
    if (r.kind === 'app' && C.APPS.includes(r.app)) return { kind: 'app', app: r.app, scope };
    if (r.kind === 'startup' && C.PLACES.includes(r.place) && typeof r.name === 'string' && r.name.length <= 255) return { kind: 'startup', place: r.place, name: r.name, scope };
    return null;
  }

  async function list() {
    const raw = await ps.run('list');
    const clean = C.cleanList(raw);
    if (!clean) return { ok: false, error: 'TM Toolset could not read this PC\u2019s start-up programs and settings. Close TM Toolset, open it again from the stick, then try once more.' };
    listRaw = clean;
    records = clean.records;
    await readFacts(false);
    const s = await entry(await jobFacts());
    catalogue = C.buildCatalogue(clean, { windows: facts ? facts.windows : (clean.build >= 22000 ? 11 : clean.build >= 10240 ? 10 : null), home: facts ? facts.home : null, managed: facts ? facts.managed.any : false, seen: s.seen, hasBefore: !!s.before });
    return { ok: true, data: listView(s) };
  }

  function onBattery() {
    try {
      if (!d.powerMonitor) return null;
      if (typeof d.powerMonitor.isOnBatteryPower === 'function') return !!d.powerMonitor.isOnBatteryPower();
      return typeof d.powerMonitor.onBatteryPower === 'boolean' ? d.powerMonitor.onBatteryPower : null;
    } catch { return null; }
  }

  function listView(s) {
    const c = catalogue;
    const batt = onBattery();
    const ready = [batt === false ? { id: 'power', state: 'ok', text: 'On mains power' } : batt === true ? { id: 'power', state: 'bad', text: 'On battery: plug in the charger first' } : { id: 'power', state: 'unknown', text: 'Mains power not checked' }].concat(c.ready);
    const blocked = batt === true ? 'This PC is running on its battery. Plug in the charger first, so it cannot switch off half way through.' : c.blocked;
    const open = records.filter((r) => r.state === 'open');
    return {
      band: band ? { title: band.title, whyLine: band.whyLine } : null,
      before: savedReading('before', s.before),
      title: 'Changes to choose', titleNote: 'Nothing is changed until you press Apply.',
      summary: c.summary, note: c.note,
      groups: c.groups,
      rows: c.rows.map((r) => Object.assign({}, r)),
      leftOn: c.leftOn,
      notOffered: c.notOffered.slice(),
      pointers: {
        title: 'Bigger wins, done in other tabs', note: 'Not counted above: a removed program cannot be put back from here',
        items: pointerItems(),
      },
      ready, blocked,
      leftAlone: c.leftAlone,
      restorePoint: c.restorePoint,
      foot: c.foot,
      counts: c.counts,
      putBack: recordInfo(open[0] || null),
      olderRecords: Math.max(0, open.length - 1),
    };
  }

  // "Bigger wins": a second antivirus this job has already removed is shown as
  // done, by the name the job recorded; the rest is still to do in Debloat.
  function pointerItems() {
    const job = jobCache.v;
    const d0 = job && isObj(job.changes) && isObj(job.changes.debloat) ? job.changes.debloat : null;
    const names = (d0 && Array.isArray(d0.names) ? d0.names : []).filter((n) => typeof n === 'string').map((n) => X.plain(n, 60)).filter((n) => n && SECOND_AV.test(n) && !/defender/i.test(n)).slice(0, 3);
    if (!names.length) {
      return [{ state: 'todo', title: 'A second antivirus, and the maker\u2019s helper programs', text: 'A second antivirus is often the heaviest thing on a small PC. Remove a trial antivirus and the maker\u2019s helper programs in Debloat if the customer agrees; keep the hotkey, touchpad and BIOS update tools.', button: 'Open Debloat', tab: 'debloat' }];
    }
    return [
      { state: 'done', title: 'Second antivirus removed', text: X.joinAnd(names) + ' ' + (names.length === 1 ? 'was' : 'were') + ' removed earlier in this job. A second antivirus is often the heaviest thing on a small PC.', button: '', tab: '' },
      { state: 'todo', title: 'The maker\u2019s helper programs', text: 'Remove them in Debloat if the customer agrees; keep the hotkey, touchpad and BIOS update tools.', button: 'Open Debloat', tab: 'debloat' },
    ];
  }

  // System Restore was switched on where TM Toolset could not be sure it was off
  // before (Windows would not say, or said "off" while restore points exist).
  // Switching it off deletes every restore point, so it is left on.
  const SR_KEPT_ON = 'System Restore was switched on for the restore point and has been left on. TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points. To switch it off by hand: Control Panel, System, System protection.';
  // It was off before, but a restore point that is not TM Toolset's own is on the PC now.
  const SR_KEPT_POINTS = 'System Restore was off before the changes, but it has been left on: switching it off deletes every restore point on this PC, and there is now one that TM Toolset did not make. To switch it off by hand: Control Panel, System, System protection.';
  const SR_FAILED = 'System Restore was off before the changes, and Windows would not switch it off again. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  // Windows will not say whether it is on now. It may still be, so the record is not closed on a guess.
  const SR_LEFT = 'System Restore was switched on for the restore point, and Windows will not say whether it is still on, so it was not switched off. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  // The switch-off was asked for, and Windows will not say afterwards whether it took.
  const SR_TRIED = 'System Restore was off before the changes. TM Toolset asked Windows to switch it off again, and Windows will not say whether it is off now. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  const FREQ_NO_RECORD = 'Windows\u2019 own setting for how often a restore point may be made could not be put back, and no undo record of it could be kept.';
  // A setting is back as it was, but an empty key TM Toolset made for it would not go.
  const KEY_LEFT = 'An empty registry key that TM Toolset made for it could not be removed. It holds nothing and changes nothing.';
  const KEY_AGAIN = ' The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  const FREQ_FAILED = 'Windows\u2019 own setting for how often a restore point may be made could not be put back. The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  const FREQ_LEFT = 'Windows\u2019 own setting for how often a restore point may be made has been changed since, by Windows or by someone else, so it was left as it is.';
  const LOG_TEXT = {
    record: 'Undo record started on this PC, before anything is changed',
    'sr-already': 'System Restore is already on here: nothing to switch on',
    'sr-on': 'System Restore was off here: switched on',
    // Not known to be off (Windows would not say, or restore points exist). It is switched on to be sure, and never switched off again.
    'sr-on-unknown': 'TM Toolset could not be sure whether System Restore was on: switched on, and it will be left on',
    lost: 'The undo record could not be kept on this PC: the changes made so far are put straight back',
    'rp-made': 'System Restore point made: \u201cTM Toolset: before low-spec changes\u201d',
    'rp-failed': 'The System Restore point could not be made. Nothing was changed.',
    // The same, where something done to make the restore point is still in place (System Restore on, or Windows' one-a-day setting).
    'rp-failed-left': 'The System Restore point could not be made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.',
    // The same, where the switch-on reported an error and Windows will not say whether System Restore is on now.
    'rp-failed-unsure': 'The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether System Restore is on now.',
  };
  const stamp = (t) => { const dt = new Date(t); const p = (n) => String(n).padStart(2, '0'); return p(dt.getHours()) + ':' + p(dt.getMinutes()) + ':' + p(dt.getSeconds()); };

  async function apply(args) {
    if (!onlyKeys(args, ['ids', 'restorePoint']) || !Array.isArray(args.ids) || typeof args.restorePoint !== 'boolean') return { ok: false, error: NOT_UNDERSTOOD };
    const ids = args.ids;
    if (ids.length > 64 || ids.some((i) => typeof i !== 'string' || !ID.test(i)) || new Set(ids).size !== ids.length) return { ok: false, error: NOT_UNDERSTOOD };
    // No ids: "go on without changes". No restore point goes with that.
    if (ids.length === 0 && args.restorePoint !== false) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy || reading.active()) return { ok: false, error: reading.active() ? 'An idle reading is under way. Wait for it to finish, or stop it, then apply the changes.' : BUSY };
    if (ids.length === 0) return noChanges();
    if (!catalogue || !listRaw || !listRaw.sid) return { ok: false, error: 'The list of changes has not been read on this PC yet. Open Low-spec PC, wait for the list, then choose again.' };
    // Only ids from main's own list for this PC.
    if (ids.some((i) => !catalogue.targets.has(i))) return { ok: false, error: 'The list of changes is out of date. Press Refresh, then choose again.' };
    const s0 = await entry(await jobFacts());
    const lv = listView(s0);
    if (lv.blocked) return { ok: false, error: lv.blocked };
    busy = 'apply';
    try {
      const names = new Map(catalogue.rows.map((r) => [r.id, r.name.replace(/: staying on when closed$/, '')]));
      const targets = ids.map((i) => catalogue.targets.get(i));
      const refs = new Map(targets.map((t) => [t.id, t.kind === 'fixed' ? { kind: 'fixed', id: t.id } : t.kind === 'app' ? { kind: 'app', app: t.app } : { kind: 'startup', place: t.place, name: t.name }]));
      const version = d.app && typeof d.app.getVersion === 'function' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(d.app.getVersion())) ? String(d.app.getVersion()) : '0.0.0';
      const plan = { v: 1, sid: listRaw.sid, app: version, restorePoint: args.restorePoint, reading: recordReading(s0.before), rows: targets };
      let seen = 0;
      let restoreAt = null;
      const line = (text, state) => send({ type: 'apply', line: { time: stamp(now()), text, state: state || 'ok' }, progress: { done: seen, of: ids.length } });
      const raw = await ps.run('apply', {
        plan,
        onStep: (st) => {
          if (st.c === 'row' && typeof st.id === 'string' && refs.has(st.id)) {
            seen++;
            line(C.logText(refs.get(st.id), names.get(st.id) || 'A setting', st.r === 'done' ? 'done' : 'refused'), st.r === 'done' ? 'ok' : 'bad');
          } else if (LOG_TEXT[st.c]) {
            if (st.c === 'rp-made') restoreAt = now();
            line(LOG_TEXT[st.c], st.c === 'rp-failed' || st.c === 'rp-failed-left' || st.c === 'rp-failed-unsure' || st.c === 'lost' ? 'bad' : 'ok');
          }
        },
      });
      if (raw === null) return await noAnswer();
      if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) {
        const why = isObj(raw) ? raw.error : '';
        if (why === 'user') return { ok: false, error: 'A different person is signed in from when the list was read. Press Refresh, then choose again.' };
        if (isObj(raw) && raw.stopped === 'record') {
          // The script writes nothing until the record is on the PC and has been read back whole, so this is certain.
          if (raw.why === 'clock') return { ok: false, error: 'This PC\u2019s date is wrong, so an undo record made now could not be trusted later. Nothing was changed. Set the date and time in Windows (Settings, Time and language, Date and time), then try again.' };
          // The folder is there already and is not an administrator's own (or it is a link). TM Toolset never takes one over.
          if (raw.why === 'folder') return { ok: false, error: 'The folder C:\\ProgramData\\TM Toolset on this PC was not made by an administrator, or is a link to somewhere else, so TM Toolset will not keep undo records in it. Nothing was changed. Look at what is in that folder; if nothing in it is wanted, delete the folder, then try again.' };
          return { ok: false, error: 'The undo record could not be saved safely on this PC, so nothing was changed. Check the Windows drive is not full, then try again. If it still fails, look at the folder C:\\ProgramData\\TM Toolset on this PC: TM Toolset could not make it safe to keep undo records in.' };
        }
        // Refused before the script looked at the PC at all: the plan was not understood, or this is not Windows.
        if (why === 'plan' || why === 'mode' || why === 'windows') return { ok: false, error: 'The changes could not be started, so nothing was changed. Close TM Toolset, open it again from the stick, then try once more.' };
        // Anything else is an error part way through. TM Toolset does not say
        // "nothing was changed" on trust: it looks, the same way as for no answer.
        return await noAnswer('error');
      }
      if (raw.stopped === 'restore') return restoreFailed(raw);
      if (raw.stopped === 'lost') return await lostRecord(raw, refs, names);
      const changedRows = [];
      const notChanged = [];
      const already = [];
      let startup = 0;
      const extras = [];
      for (const r of raw.rows) {
        if (!isObj(r) || !refs.has(r.id)) continue;
        const ref = refs.get(r.id);
        const name = names.get(r.id) || C.rowName(ref, '');
        if (r.result === 'done') {
          changedRows.push({ id: r.id, name, text: C.doneText(ref) });
          if (ref.kind === 'fixed') { if (EXTRAS.includes(ref.id)) extras.push(ref.id); } else startup++;
        } else if (r.result === 'already') {
          already.push({ id: r.id, name, text: 'Already switched off, so there was nothing to do.' });
        } else {
          const t = C.refusedText(ref, name, typeof r.why === 'string' ? r.why : 'windows');
          notChanged.push({ id: r.id, name, text: t.text, button: t.button, open: t.open });
        }
      }
      const record = typeof raw.record === 'string' && RECORD_ID.test(raw.record) ? raw.record : '';
      const made = !!(isObj(raw.restore) && raw.restore.made === true);
      // Switched on where Windows would not say whether it was on already: it stays on, and the card says so.
      const keptOn = !!(isObj(raw.restore) && raw.restore.switchedOn === true && raw.restore.wasOn !== false && raw.restore.wasOn !== true);
      // Windows' one-a-day setting, lifted for the restore point, has not gone back (the script read it back).
      const freqLeft = !!(isObj(raw.restore) && raw.restore.freqLeft === true);
      const t = now();
      const upAtApply = Math.max(0, Math.round(osMod.uptime() * 1000));
      if (changedRows.length || record) appliedHere = t;
      const saved = await store.update((s) => {
        if (changedRows.length || record) {
          s.applied = { at: t, up: upAtApply, record, done: changedRows.length, refused: notChanged.length, already: already.length, startup, extras, restorePoint: made, restoreAt: made ? (restoreAt || t) : null };
          s.after = null; s.noAfter = false; s.back = null;
          if (s.parts) s.parts.after = null;
        }
      });
      dropEffects();
      changed();
      log('apply', 'ok', 'done ' + changedRows.length + ', refused ' + notChanged.length + ', already off ' + already.length);
      const job = await jobFacts();
      lastBack = null;
      lastApply = {
        headline: applyHeadline(changedRows.length, notChanged.length),
        mark: notChanged.length ? 'warn' : 'ok',
        // No row was changed and no record is kept, but a restore point was made
        // or System Restore was switched on: that is not "nothing was changed".
        line: (!record && !changedRows.length && (made || keptOn || freqLeft)
          ? 'None of the chosen changes were made.' + (made ? ' A System Restore point was made at ' + X.clock(restoreAt || t) + '.' : '')
          : applyLine({ record, done: changedRows.length, restorePoint: made, restoreAt: made ? (restoreAt || t) : null })) + (keptOn ? ' ' + SR_KEPT_ON : '') + (freqLeft ? ' ' + (record ? FREQ_FAILED : FREQ_NO_RECORD) : ''),
        changedTitle: 'Changed', changedNote: 'each one read back to check Windows accepted it',
        changed: changedRows, notChanged, already,
        restart: changedRows.length ? restartCard(job) : null,
        saved: !!saved,
        savedNote: saved ? '' : 'The stick could not be written to, so TM Toolset will not remember this run after the restart. The undo record on the PC is safe.',
      };
      // The list has changed: it must be read again before another apply.
      catalogue = null;
      if (record && records) records = [{ id: record, at: t, state: 'open', rows: changedRows.length }].concat(records.filter((r) => r.id !== record));
      return { ok: true, data: lastApply };
    } finally {
      busy = '';
    }
  }

  // The restore point could not be made, so none of the chosen changes were
  // made. "Nothing was changed" is said only when that is so: making a restore
  // point can mean switching System Restore on, and lifting Windows' one-a-day
  // limit, and the script says (having read Windows back) what of that is still
  // in place. Where it is, and it can be put back, the undo record is kept.
  function restoreFailed(raw) {
    const rs = isObj(raw.restore) ? raw.restore : {};
    const record = typeof raw.record === 'string' && RECORD_ID.test(raw.record) ? raw.record : '';
    const on = rs.switchedOn === true;
    const AGAIN = record ? ' The undo record stays on this PC: \u201cPut everything back\u201d tries again.' : ' No undo record of it could be kept. To switch it off by hand: Control Panel, System, System protection.';
    const said = [];
    if (on && rs.wasOn === false) {
      // It was off before. It is on now, and that is TM Toolset's doing.
      if (rs.srLeft === 'kept-points') said.push('System Restore was off before, was switched on for the restore point, and has been left on: switching it off deletes every restore point on this PC, and there is now one that TM Toolset did not make.' + AGAIN);
      else if (rs.srLeft === 'left') said.push('System Restore was off before and was switched on for the restore point. Windows will not say whether it is still on, so it was not switched off. It is safe to leave on.' + AGAIN);
      // The switch-off was asked for: "it was not switched off" would not be known to be true.
      else if (rs.srLeft === 'tried') said.push('System Restore was off before and was switched on for the restore point. TM Toolset asked Windows to switch it off again, and Windows will not say whether it is off now. It is safe to leave on.' + AGAIN);
      else said.push('System Restore was off before, was switched on for the restore point, and is still on: Windows would not switch it off again. It is safe to leave on.' + AGAIN);
    } else if (on) {
      // Not known to have been off: it is never switched off on a guess.
      said.push('System Restore was switched on for it and is still on. TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points, so it has been left on, which is safe.');
    } else if (rs.srLeft === 'unsure') {
      // The switch-on reported an error, and Windows will not say whether it took.
      said.push('TM Toolset tried to switch System Restore on for it. Windows reported an error, and will not say whether System Restore is on now. If it is on, that is safe: TM Toolset could not be sure it was off before, so it does not switch it off.');
    }
    if (rs.freqLeft === true) said.push(record ? FREQ_FAILED : FREQ_NO_RECORD);
    if (record) {
      // The record is on the PC and open: it is offered for put back.
      records = [{ id: record, at: now(), state: 'open', rows: 0 }].concat((records || []).filter((r) => r.id !== record));
      changed();
    }
    log('apply', 'failed', 'no restore point' + (said.length ? ', a restore-point setting is still in place' : ''));
    if (!said.length) return { ok: false, error: 'The System Restore point could not be made, so nothing was changed. Untick \u201cCreate a System Restore point first\u201d to go on without one, or switch System Restore on in Windows and try again.' };
    return { ok: false, error: 'The System Restore point could not be made, so none of the changes you chose were made. ' + said.join(' ') + ' Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again' + (on ? ' now that System Restore is on.' : '.') };
  }

  // The undo record could not be kept part way through (the folder went, or the
  // drive filled up). The script has put straight back what it had changed.
  // Nothing is counted as done; what would not go back is named, and is offered
  // for put back if a record of it could be kept.
  async function lostRecord(raw, refs, names) {
    const stuck = [];
    let back = 0;
    for (const r of raw.rows) {
      if (!isObj(r) || !refs.has(r.id)) continue;
      if (r.why === 'lost-stuck') stuck.push(names.get(r.id) || C.rowName(refs.get(r.id), ''));
      else if (r.why === 'lost-back') back++;
    }
    const record = typeof raw.record === 'string' && RECORD_ID.test(raw.record) ? raw.record : '';
    const keptOn = !!(isObj(raw.restore) && raw.restore.switchedOn === true);
    catalogue = null;
    // What is on the PC now is read again, so a record that was kept is offered.
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    if (fresh) { listRaw = fresh; records = fresh.records; } else if (record && records) records = [{ id: record, at: now(), state: 'open', rows: stuck.length }].concat(records.filter((r) => r.id !== record));
    changed();
    log('apply', 'failed', 'the undo record could not be kept: put straight back ' + back + ', not put back ' + stuck.length);
    const WHY = 'The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed. ';
    let SR = keptOn ? ' System Restore was switched on for the restore point and has been left on, which is safe.' : '';
    // A setting an earlier run had switched off, whose own undo record is no
    // longer on this PC, was put back with the rest (it would otherwise have
    // been left switched off with no record at all). Said, with the count only.
    const also = Number.isInteger(raw.also) && raw.also > 0 ? Math.min(raw.also, 512) : 0;
    if (also) SR += ' ' + (also === 1 ? 'One setting' : also + ' settings') + ' switched off by an earlier run ' + (also === 1 ? 'was' : 'were') + ' put back as well, because the undo record for ' + (also === 1 ? 'it' : 'them') + ' is no longer on this PC.';
    // Changes from an earlier run that still have their own record are left exactly as they were.
    const earlier = !!(records && records.some((r) => r.state === 'open' && r.id !== record));
    if (earlier) SR += ' Changes made by an earlier run are still in place, with their own undo record: \u201cPut everything back\u201d undoes those.';
    // The one-a-day setting, as put back found it.
    if (isObj(raw.restore) && raw.restore.freqLeft === true) SR += ' ' + (record ? FREQ_FAILED : FREQ_NO_RECORD);
    // A setting that is as it was, but for which an empty key TM Toolset made
    // would not be removed: every setting is as it was, yet "nothing is changed"
    // would not be quite true, so it is said (with the count only).
    const keys = Number.isInteger(raw.keys) && raw.keys > 0 ? Math.min(raw.keys, 512) : 0;
    const KEYS = keys ? ' An empty registry key that TM Toolset made for ' + (keys === 1 ? 'one setting' : keys + ' settings') + ' could not be removed. It holds nothing and changes nothing.' : '';
    const NOW = keys ? 'so every setting is as it was.' : 'so nothing is changed now.';
    if (!stuck.length) return { ok: false, error: WHY + (back ? 'The ' + (back === 1 ? 'change' : back + ' changes') + ' already made ' + (back === 1 ? 'was' : 'were') + ' put straight back, ' + NOW : 'Nothing had been changed yet, ' + NOW) + KEYS + (keys && record ? ' A record of it was kept: \u201cPut everything back\u201d tries again.' : '') + SR + ' Check the Windows drive has free space, press Refresh, then choose again.' };
    const these = X.joinAnd(stuck.slice(0, 6)) + (stuck.length > 6 ? ' and ' + (stuck.length - 6) + ' more' : '');
    return { ok: false, error: WHY + 'TM Toolset put the changes straight back, but Windows would not take ' + (stuck.length === 1 ? 'this one' : 'these') + ' back: ' + these + '. ' + (record ? 'A record of ' + (stuck.length === 1 ? 'it' : 'them') + ' was kept: press Refresh, then \u201cPut everything back\u201d to try again.' : 'No record of ' + (stuck.length === 1 ? 'it' : 'them') + ' could be kept, so switch ' + (stuck.length === 1 ? 'it' : 'them') + ' back on by hand in Windows.') + KEYS + SR };
  }

  // "Go on without changes": nothing to switch off here, but the after reading
  // is still wanted, to show what the rest of the work did. Windows is not
  // asked anything and nothing is changed: the run moves on to the restart.
  async function noChanges() {
    const job = await jobFacts();
    const s0 = await entry(job);
    if (!s0.before) return { ok: false, error: 'There is no before reading, so an after reading would have nothing to be compared with. Take the before reading first, or choose something to change.' };
    if (s0.applied && !backSince(s0)) return { ok: false, error: 'Changes have already been made on this PC. Restart it, then take the after reading.' };
    const t = now();
    const saved = await store.update((s) => {
      s.applied = { at: t, up: Math.max(0, Math.round(osMod.uptime() * 1000)), record: '', done: 0, refused: 0, already: 0, startup: 0, extras: [], restorePoint: false, restoreAt: null };
      s.after = null; s.noAfter = false; s.back = null;
      if (s.parts) s.parts.after = null;
    });
    if (!saved) return { ok: false, error: 'TM Toolset could not write to the USB stick, so it would not remember this run after the restart. Check the stick is plugged in and not full, then try again.' };
    appliedHere = t;
    dropEffects();
    lastBack = null;
    lastApply = {
      headline: applyHeadline(0, 0), mark: 'ok',
      line: 'Nothing was changed. The after reading will show what the rest of the work did.',
      changedTitle: 'Changed', changedNote: '', changed: [], notChanged: [], already: [],
      restart: restartCard(job), saved: true, savedNote: '',
    };
    log('apply', 'ok', 'no changes chosen');
    changed();
    return { ok: true, data: lastApply };
  }

  // Windows did not answer (the script was stopped, or ran out of time). Some of
  // the changes may have been made: never say "nothing was changed". The PC is
  // read again, so an undo record that was started is found and offered.
  // The same goes when the script answers with an error (kind 'error'): it may
  // have stopped part way, so the PC is looked at before anything is claimed.
  async function noAnswer(kind) {
    const err = kind === 'error';
    const before = new Set((records || []).map((r) => r.id));
    catalogue = null;
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    log('apply', 'failed', err ? 'the script stopped with an error' : 'no answer from Windows');
    if (!fresh) {
      return { ok: false, error: (err ? 'The changes stopped with an error, and TM Toolset cannot tell whether any of them were made.' : 'TM Toolset did not hear back from Windows, so it cannot tell whether the changes were made.') + ' Close TM Toolset and open it again from the stick: if anything was changed, Low-spec PC offers \u201cPut everything back\u201d.' };
    }
    listRaw = fresh;
    records = fresh.records;
    changed();
    const made = records.find((r) => r.state === 'open' && !before.has(r.id));
    if (made) {
      return { ok: false, error: (err ? 'The changes stopped with an error part way, so some of them may have been made.' : 'TM Toolset did not hear back from Windows, so some of the changes may have been made.') + ' The undo record is on this PC. Press Refresh to see what is switched off now, or \u201cPut everything back\u201d to undo it.' };
    }
    if (err) return { ok: false, error: 'The changes stopped with an error. TM Toolset looked again: no undo record was started on this PC, so nothing was changed. Press Refresh, then choose again.' };
    return { ok: false, error: 'TM Toolset did not hear back from Windows. No undo record was started, so nothing was changed. Press Refresh, then choose again.' };
  }

  async function putBack(args) {
    if (!onlyKeys(args, ['recordId']) || typeof args.recordId !== 'string' || !RECORD_ID.test(args.recordId)) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy || reading.active()) return { ok: false, error: reading.active() ? 'An idle reading is under way. Wait for it to finish, or stop it, then put the changes back.' : BUSY };
    // Only a record main itself has seen on this PC, and only one that is still
    // open. Where the PC's records have been read, they decide; before that, the
    // stick's own note of the last changes does (and not once they are put back).
    const s0 = await store.get();
    const known = records
      ? records.some((r) => r.id === args.recordId && r.state === 'open')
      : !!(s0.applied && s0.applied.record === args.recordId && stillOpen(s0));
    if (!known) return { ok: false, error: 'That undo record was not found on this PC, or has already been put back. Open Low-spec PC again, then try once more.' };
    busy = 'putback';
    try {
      let raw = null;
      let threw = false;
      try { raw = await ps.run('putback', { recordId: args.recordId }); } catch { threw = true; }
      if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) {
        const why = isObj(raw) && typeof raw.why === 'string' ? raw.why : '';
        const err = isObj(raw) && typeof raw.error === 'string' ? raw.error : '';
        // Refused before anything was written: the script checks the record first.
        if (err === 'record' && why === 'missing') return { ok: false, error: 'The undo record is no longer on this PC, so there is nothing to put back.' };
        if (err === 'record' && why === 'closed') {
          if (records) records = records.map((r) => (r.id === args.recordId ? Object.assign({}, r, { state: 'back' }) : r));
          changed();
          return { ok: false, error: 'That undo record has already been put back, so nothing was changed. Anything switched since then is the customer\u2019s own choice. Press Refresh to see how things are now.' };
        }
        if (err === 'record' && why === 'busy') return { ok: false, error: 'The undo record on this PC is in use by another program, so nothing was put back. Wait a moment, then press \u201cPut everything back\u201d again.' };
        if (err === 'record' && (why === 'folder' || why === 'owner' || why === 'link')) return { ok: false, error: 'The undo record on this PC could have been written by someone other than an administrator, so TM Toolset will not act on it. Nothing was put back. The settings can be switched back by hand in Windows.' };
        if (err === 'record') return { ok: false, error: 'The undo record on this PC has been changed and can no longer be trusted, so nothing was put back. The settings can be switched back by hand in Windows.' };
        // Refused before the script looked at the PC at all.
        if (!threw && (err === 'mode' || err === 'windows')) return { ok: false, error: 'Putting back could not be started, so nothing was changed. Close TM Toolset, open it again from the stick, then try once more.' };
        // No answer, or an error part way through: some settings may have gone
        // back. TM Toolset does not say "nothing was changed" on trust: it looks.
        return await backNoAnswer(args.recordId, raw === null || threw);
      }
      const back = [];
      const left = [];
      const nothing = [];
      let partBack = 0;
      let keys = 0;
      for (const r of raw.rows.slice(0, 64)) {
        const ref = refOf(r);
        if (!ref) continue;
        const name = C.rowName(ref, '');
        // The setting is back as it was, but an empty key TM Toolset made for it
        // would not be removed. It still counts as put back (it is), with a
        // sentence of its own; the record stays open so the key is tried again.
        const key = r.keyLeft === true;
        if (key) keys++;
        if (r.result === 'back') back.push({ name, text: C.backText(ref, r) + (key ? ' ' + KEY_LEFT + KEY_AGAIN : '') });
        else if (r.result === 'already' && key) left.push({ name, text: 'The setting is already back as it was. ' + KEY_LEFT + KEY_AGAIN });
        else if (r.result === 'already') nothing.push({ name, text: 'Already back as it was, so there was nothing to do.' });
        else {
          left.push({ name, text: C.leftText(ref, name, typeof r.why === 'string' ? r.why : 'changed', r.parts) + (key ? ' ' + KEY_LEFT : '') });
          // Part of a setting went back (the rest was changed by someone else, or Windows refused it): that still needs the restart.
          if (Array.isArray(r.parts) && r.parts.includes('back')) partBack++;
        }
      }
      const rs = isObj(raw.restore) ? raw.restore : {};
      const extra = [];
      if (rs.systemRestore === 'back') extra.push('System Restore was off before, so it has been switched off again.');
      if (rs.systemRestore === 'left') extra.push(SR_LEFT);
      if (rs.systemRestore === 'tried') extra.push(SR_TRIED);
      // Not known to have been off before: it is never switched off on a guess.
      if (rs.systemRestore === 'kept') extra.push(SR_KEPT_ON);
      // Off before, but somebody else's restore point is on the PC now: switching it off would delete that.
      if (rs.systemRestore === 'kept-points') extra.push(SR_KEPT_POINTS);
      if (rs.systemRestore === 'failed') extra.push(SR_FAILED);
      if (rs.freq === 'failed') extra.push(FREQ_FAILED);
      if (rs.freq === 'left') extra.push(FREQ_LEFT);
      const t = now();
      const at = Number.isInteger(raw.at) ? raw.at * 1000 : null;
      // Rows left because their person is signed out, or because Windows refused,
      // can still go back another time: the record on the PC stays open, and so does this one.
      const again = raw.state === 'open';
      await store.update((s) => { if (s.applied && s.applied.record === args.recordId) s.back = { at: t, back: back.length, left: left.length, open: again }; });
      if (records && !again) records = records.map((r) => (r.id === args.recordId ? Object.assign({}, r, { state: 'back' }) : r));
      catalogue = null;
      dropEffects();
      changed();
      log('putback', 'ok', 'put back ' + back.length + ', left ' + left.length + ', nothing to do ' + nothing.length);
      const job = await jobFacts();
      lastApply = null;
      lastBack = {
        mark: left.length || keys ? 'warn' : 'ok',
        headline: back.length + ' ' + X.plural(back.length, 'setting') + ' put back.' + (left.length ? ' ' + left.length + ' left as ' + (left.length === 1 ? 'it is' : 'they are') + '.' : ''),
        line: 'From the undo record on this PC' + (at ? ', made on ' + X.dateText(at) : '') + '.' + (back.length || partBack ? ' Restart to finish.' : ''),
        backTitle: 'Put back', backNote: 'each one read back to check',
        back, left, nothing, extra,
        needsRestart: back.length > 0 || partBack > 0,
        restartLater: job && job.job ? 'The job carries on when you are ready.' : '',
        saved: raw.saved !== false,
        // Some rows can still be put back another time: the undo record is kept and offered again.
        stillOpen: again,
        stillOpenNote: again ? 'The undo record stays on this PC, so what was left can be put back another time. Sort out what each row says, then press \u201cPut everything back\u201d again.' : '',
        recordId: again ? args.recordId : '',
      };
      return { ok: true, data: lastBack };
    } finally {
      busy = '';
    }
  }

  // Put back did not answer, or stopped with an error part way. Some settings
  // may have gone back and some not: the PC's records are read again, and what
  // is said is what they show.
  async function backNoAnswer(recordId, silent) {
    const HEARD = silent ? 'TM Toolset did not hear back from Windows' : 'Putting back stopped with an error part way';
    catalogue = null;
    dropEffects();
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    log('putback', 'failed', silent ? 'no answer from Windows' : 'the script stopped with an error');
    if (!fresh) {
      changed();
      return { ok: false, error: HEARD + ', so it cannot tell whether the settings were put back. Close TM Toolset and open it again from the stick: if anything is still to put back, Low-spec PC offers \u201cPut everything back\u201d again.' };
    }
    listRaw = fresh;
    records = fresh.records;
    const rec = records.find((r) => r.id === recordId) || null;
    if (rec && rec.state === 'open') {
      changed();
      return { ok: false, error: HEARD + ', so some of the settings may have been put back and some not. The undo record is still on this PC: press \u201cPut everything back\u201d again to finish. Anything already back is left alone.' };
    }
    if (rec) {
      // The record says it was put back. What that came to is not known, so no
      // counts are claimed; the run is marked as put back so no before-and-after is shown for it.
      const t = now();
      await store.update((s) => { if (s.applied && s.applied.record === recordId) s.back = { at: t, back: 0, left: 0, open: false, unsure: true }; });
      changed();
      return { ok: false, error: HEARD + ', but the undo record on this PC now says it has been put back. TM Toolset did not get the list of what went back, so check it: restart the PC, then press Refresh to see what is switched off now.' };
    }
    changed();
    return { ok: false, error: HEARD + ', and the undo record is no longer on this PC, so TM Toolset cannot tell what was put back. Press Refresh to see what is switched off now; anything still off can be switched on by hand in Windows.' };
  }

  // Windows' own shutdown.exe, from System32, with fixed arguments.
  function restartNow() {
    if (platform !== 'win32') return Promise.resolve({ ok: false, error: NOT_WINDOWS });
    const dir = (d.systemFolder || require('../ps-runner').systemFolder)();
    const exe = dir ? path.join(dir, 'shutdown.exe') : '';
    let there = false;
    try { there = !!exe && (d.existsSync || fs.existsSync)(exe); } catch { there = false; }
    if (!there) return Promise.resolve({ ok: false, error: 'Windows\u2019 restart tool was not found on this PC. Restart from the Start menu instead: Power, then Restart.' });
    const REFUSED = 'Windows did not start the restart: it may already be shutting down, or something is holding it up. Restart from the Start menu instead: Power, then Restart.';
    const FAILED = 'The restart could not be started. Restart from the Start menu instead: Power, then Restart.';
    return new Promise((resolve) => {
      let done = false;
      const end = (r) => { if (!done) { done = true; resolve(r); } };
      try {
        const child = (d.spawn || childProcess.spawn)(exe, ['/r', '/t', '5'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: dir });
        child.once('error', () => end({ ok: false, error: FAILED }));
        // shutdown.exe answers at once: 0 means Windows has taken the request.
        child.once('exit', (code) => {
          if (code === 0) end({ ok: true, data: { restarting: true, inSeconds: 5 } });
          else { log('restart', 'failed', 'Windows refused'); end({ ok: false, error: REFUSED }); }
        });
        if (typeof child.unref === 'function') child.unref();
        // No answer in 4 seconds: it has been asked, and nothing says it failed.
        const tm = setTimeout(() => end({ ok: true, data: { restarting: true, inSeconds: 5 } }), d.restartWaitMs || 4000);
        if (tm && typeof tm.unref === 'function') tm.unref();
      } catch {
        end({ ok: false, error: FAILED });
      }
    });
  }

  async function result() {
    await readFacts(false);
    const job = await jobFacts();
    inJobNow = !!(job && job.job);
    const s = await entry(job);
    const r = buildResult({ before: s.before, after: s.after, noAfter: s.noAfter, applied: s.applied, back: s.back, parts: s.parts, job, facts, band });
    r.stage = stageOf(s);
    r.leaveOut = s.leaveOut;
    r.band = band ? band.band : 'unknown';
    // The customer report takes these lines only when there is something to say and it is not left out.
    r.report.include = !s.leaveOut && (r.report.whatWeDid.length > 0 || r.report.rows.length > 0);
    r.reportToggle = inJobNow
      ? { on: !s.leaveOut, label: s.leaveOut ? 'Left out of the customer report' : 'Goes on the customer report', button: s.leaveOut ? 'Put it on the report' : 'Leave out' }
      : { on: !s.leaveOut, label: s.leaveOut ? 'Not on a report' : 'Ready for the report', button: s.leaveOut ? 'Add to the report' : 'Leave out' };
    r.putBack = stillOpen(s) ? { id: s.applied.record, at: s.applied.at, date: X.dateText(s.applied.at), count: s.applied.done, state: 'open' } : null;
    return r;
  }

  const guard = (fn) => async (_evt, args) => {
    try {
      if (rescue) return { ok: false, error: RESCUE };
      if (!usable) return { ok: false, error: NOT_WINDOWS };
      return await fn(args);
    } catch (err) { return fail(err); }
  };
  const noArgs = (a) => a === undefined || a === null || (isObj(a) && Object.keys(a).length === 0);

  ipcMain.handle('lowspec:status', async (_evt, args) => {
    try {
      if (!(noArgs(args) || (onlyKeys(args, ['fresh']) && typeof args.fresh === 'boolean'))) return { ok: false, error: NOT_UNDERSTOOD };
      return { ok: true, data: await status(args) };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle('lowspec:startReading', guard(async (args) => {
    if (!onlyKeys(args, ['which']) || (args.which !== 'before' && args.which !== 'after')) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy) return { ok: false, error: BUSY };
    if (reading.active()) return { ok: true, data: reading.view() };
    await readFacts(false);
    const job = await jobFacts();
    inJobNow = !!(job && job.job);
    const s = await entry(job);
    if (args.which === 'before' && s.applied && !backSince(s)) {
      return { ok: false, error: 'Changes have already been made on this PC, so a new reading would not be a before reading. Take the after reading, or put the changes back first.' };
    }
    if (args.which === 'after') {
      if (!s.applied && !s.before) return { ok: false, error: 'There is no before reading to compare with. Take the before reading first.' };
      if (s.applied && !restartedSince(s.applied)) return { ok: false, error: 'This PC has not been restarted since the changes were made. Restart it first, then take the after reading.' };
      // The after reading is only for the same person, and that is known only
      // from the check made after the restart. It is waited for here, as
      // autoStart waits for it (and asked for now, if nobody has asked yet):
      // a reading asked for before the check is back must not slip past it.
      if (s.applied && s.applied.record) {
        const current = await samePersonChecked(s.applied.record);
        // Something else may have started while that was waited for.
        if (busy) return { ok: false, error: BUSY };
        if (reading.active()) return { ok: true, data: reading.view() };
        // Or finished: the changes were put back or made again meanwhile, so
        // the check that came back is not about what is on this PC now.
        if (!current) return { ok: false, error: 'The changes on this PC were altered while TM Toolset was checking them, so the after reading was not started. Press Refresh, then try again.' };
      }
      if (effects && effects.sameUser === false) return { ok: false, error: 'A different person is signed in from when the changes were made. Sign in as the same person, then take the after reading.' };
    }
    const started = await startNow(args.which);
    // The job's step list shows that a reading is under way.
    changed();
    return { ok: true, data: started };
  }));
  ipcMain.handle('lowspec:stopReading', guard(async (args) => {
    if (!noArgs(args)) return { ok: false, error: NOT_UNDERSTOOD };
    // Stopped by hand: it is not started by itself again after the next restart.
    const was = reading.view();
    const out = reading.stop();
    if (was && was.which === 'before') await store.update((s) => { s.wantBefore = null; });
    changed();
    return { ok: true, data: out };
  }));
  ipcMain.handle('lowspec:list', guard(async (args) => {
    if (!noArgs(args)) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy) return { ok: false, error: BUSY };
    if (reading.active()) return { ok: false, error: 'An idle reading is under way. The list of changes is read once it has finished, so the reading stays fair.' };
    busy = 'list';
    try { return await list(); } finally { busy = ''; }
  }));
  ipcMain.handle('lowspec:apply', guard(apply));
  ipcMain.handle('lowspec:putBack', guard(putBack));
  ipcMain.handle('lowspec:restartNow', guard(async (args) => {
    if (!noArgs(args)) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy || reading.active()) return { ok: false, error: BUSY };
    let jobs = false;
    try { jobs = typeof d.jobsRunning === 'function' ? !!d.jobsRunning(ps.active()) : false; } catch { jobs = false; }
    if (jobs) return { ok: false, error: 'A job is still running. Wait for it to finish, then restart.' };
    // The run's state is written at every step; touch it once more so a failed stick shows before the restart.
    const saved = await store.update(() => {});
    if (!saved) return { ok: false, error: 'TM Toolset could not write to the USB stick, so it would not remember this run after the restart. Check the stick is plugged in and not full, then try again.' };
    log('restart', 'asked', '');
    return restartNow();
  }));
  ipcMain.handle('lowspec:finish', guard(async (args) => {
    if (!onlyKeys(args, ['withoutFigures']) || args.withoutFigures !== true) return { ok: false, error: NOT_UNDERSTOOD };
    if (reading.active()) reading.stop();
    const saved = await store.update((s) => { if (!s.after) s.noAfter = true; });
    if (!saved) return { ok: false, error: 'TM Toolset could not write to the USB stick. Check the stick is plugged in and not full, then try again.' };
    changed();
    return { ok: true, data: await result() };
  }));
  ipcMain.handle('lowspec:setReport', guard(async (args) => {
    if (!onlyKeys(args, ['leaveOut']) || typeof args.leaveOut !== 'boolean') return { ok: false, error: NOT_UNDERSTOOD };
    const saved = await store.update((s) => { s.leaveOut = args.leaveOut; });
    if (!saved) return { ok: false, error: 'TM Toolset could not write to the USB stick. Check the stick is plugged in and not full, then try again.' };
    changed();
    return { ok: true, data: { leaveOut: args.leaveOut } };
  }));
  ipcMain.handle('lowspec:result', guard(async (args) => {
    if (!noArgs(args)) return { ok: false, error: NOT_UNDERSTOOD };
    return { ok: true, data: await result() };
  }));

  live = { reading };
  return api;
}

const api = {
  register,
  // On quit: an idle reading is stopped and its reader session closed.
  shutdown() { try { if (live && live.reading) live.reading.shutdown(); } catch { /* quitting anyway */ } },
  CHANNELS: ['lowspec:status', 'lowspec:startReading', 'lowspec:stopReading', 'lowspec:list', 'lowspec:apply', 'lowspec:putBack', 'lowspec:restartNow', 'lowspec:finish', 'lowspec:setReport', 'lowspec:result'],
};

module.exports = api;
