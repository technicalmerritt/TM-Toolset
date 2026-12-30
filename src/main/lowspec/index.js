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
const { buildResult, unsureText } = require('./result');
const C = require('./catalogue');
const X = require('./text');

const NOT_UNDERSTOOD = 'That was not understood. Close TM Toolset, open it again, then try once more.';
const RESCUE = 'Low-spec PC is not part of TM Rescue. Start Windows on this PC and open TM Toolset there.';
const NOT_WINDOWS = 'Low-spec PC needs Windows, so it cannot be used here.';
const BUSY = 'Low-spec PC is already doing something. Wait for it to finish, then try again.';
// Apply, asked for while the outcome of the last Apply or put back is not known (the gate).
const GATE_FIRST = 'TM Toolset does not yet know what its last attempt changed on this PC, so it will not change anything more. Press Refresh to read this PC again, then choose again.';
// A reading, asked for while that is so: it could not be called a before or an after reading.
const GATE_READING = 'TM Toolset does not yet know what its last attempt changed on this PC, so a reading taken now could not be used as a before or an after reading. Press Refresh in Low-spec PC to read this PC again, then take the reading.';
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
  let records = null;         // undo records on this PC that read whole (null until the list has been read)
  let folderSeen = null;      // what was read of their folder at the same time (lowspec.ps1 Get-LsRecordStore)
  // What lowspec.ps1 itself last said of one record when it was asked for it by
  // name (the check after a restart, or a put back), since that list: { id, why }.
  let toldOf = null;
  // The PC's list has been read: everything said of a record from here on goes by it.
  const tookList = (clean) => { listRaw = clean; records = clean.records; folderSeen = clean.store; toldOf = null; };
  // lowspec.ps1 looked for this record by name and would not use it: why (its own word).
  const told = (id, why) => {
    toldOf = { id, why };
    // It is not there, or is put back: the list main holds is out of date for it.
    if (records && why === 'missing') records = records.filter((r) => r.id !== id);
    if (records && why === 'closed') records = records.map((r) => (r.id === id ? Object.assign({}, r, { state: 'back' }) : r));
  };
  // lowspec.ps1's word for a record it would not read -> the state it stands for.
  const stateOf = (why) => (why === 'missing' ? 'gone' : why === 'closed' ? 'back' : why === 'busy' || why === 'spare' ? 'busy' : why === 'more' ? 'unknown' : why === 'owner' || why === 'link' || why === 'folder' ? 'unsafe' : 'damaged');
  // What this PC has SAID of one undo record. Nothing here is a guess: 'gone'
  // only where Windows said the folder is not there, or listed the folder
  // without the record, or lowspec.ps1 looked for the file and Windows said
  // there is none. A record that is there and did not read is never 'gone'.
  //   'open' | 'back'  it read whole, and says this of itself
  //   'gone'           as above
  //   'busy'           its file is there and Windows would not open it just now (or only a spare copy of it is there)
  //   'unsafe'         it is there, in a folder or a file not confirmed administrators-only
  //   'damaged'        its file is there and does not read as a record
  //   'unknown'        the PC has not been asked, or would not say
  function onPc(id) {
    // Asked for by name since the list was read: that answer is the newest.
    if (toldOf && toldOf.id === id) return stateOf(toldOf.why);
    const r = records ? records.find((x) => x.id === id) : null;
    if (r) return r.state === 'back' ? 'back' : 'open';
    if (!records || !folderSeen) return 'unknown';
    if (folderSeen.folder === 'none') return 'gone';
    // 'unsafe': the folder was listed by name only; a record with a file in it is named, why 'folder'.
    if (folderSeen.folder !== 'ok' && folderSeen.folder !== 'unsafe') return 'unknown';
    const u = folderSeen.unread.find((x) => x.id === id);
    if (!u) return folderSeen.more ? 'unknown' : 'gone';
    return stateOf(u.why);
  }
  // Was the folder read whole, so that "no such record" is something the PC said?
  const folderWhole = (f) => !!f && (f.folder === 'none' || (f.folder === 'ok' && !f.more));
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
  // ---- the gate: "the outcome of the last call is not known" ---------------------
  // Apply and put back change the PC. From the moment one of them is asked for
  // until its FULL answer is back, main does not know how the PC is. So a mark is
  // written on the stick BEFORE the call is made (one word, 'apply' or 'putback',
  // and a time: nothing else), and it is taken off only by
  //   - the call's full answer (one that passes its own checks), or
  //   - a later read of the PC that settles it (settle: the record list read
  //     whole, and each record in question read through the script).
  // While the mark is up nothing states a count, a per-setting line, "made",
  // "put back" or "nothing was changed": the status, the result, the saved job
  // record's notes, the customer report and the Syncro note all say that the
  // outcome is not known, and what to do (gateOf, and unsureText in result.js).
  // The mark is on the stick, so it outlives the app being closed mid-call.
  // It is held here as well, so the gate also stands in a run where the stick
  // could not be written. known: the record files the PC was known to hold when
  // the call was made (this run of the app only), so a record made by the call is told apart.
  let unsureMem = null;       // { what, at, known: Set | null }
  let calling = false;        // the call itself is under way (its own screen is showing)
  const markOf = (s0) => (unsureMem ? { what: unsureMem.what, at: unsureMem.at } : s0 && s0.unsure ? { what: s0.unsure.what, at: s0.unsure.at } : null);
  // What the page's status asks: is the outcome of the last call not known? (While the call is
  // under way the page shows the call's own screen; the result, and with it the report and the
  // Syncro note, go by the mark alone: see result.)
  const gateOf = (s0) => (calling ? null : markOf(s0));
  async function markUnsure(what) {
    const s0 = await store.get();
    const prior = markOf(s0);
    const known = folderWhole(folderSeen) && records ? new Set(records.map((r) => r.id).concat(folderSeen.unread.map((u) => u.id))) : null;
    // A mark that is already up stays as it is (its word and its time say which call was lost).
    if (prior) { if (!unsureMem) unsureMem = { what: prior.what, at: prior.at, known: null }; return prior; }
    const t = now();
    unsureMem = { what, at: t, known };
    await store.update((s) => { s.unsure = { what, at: t }; });
    return null;
  }
  async function clearUnsure() {
    unsureMem = null;
    const s0 = await store.get();
    if (s0.unsure) await store.update((s) => { s.unsure = null; });
  }
  // The record files this PC was known to hold when the call the mark is of was made
  // (this run of the app only, and only where the folder had been read whole); or null.
  const knownAt = (u) => (unsureMem && unsureMem.at === u.at ? unsureMem.known : null);
  // Is this record the one the lost Apply made? It was not on this PC when the Apply was
  // asked for; or, where that is not known (TM Toolset has been started again since), it
  // was made after the mark went up (five seconds' grace: the PC's clock made both times).
  const lostApplys = (u, id, atMs) => { const known = knownAt(u); return known ? !known.has(id) : (X.isNum(atMs) && atMs >= u.at - 5000); };
  // The records the stick has a note of (the last Apply's, and the earlier ones').
  const notedOf = (s0) => new Set(earlierOf(s0).map((e) => e.record).concat(s0.applied && s0.applied.record ? [s0.applied.record] : []));
  // (inside a store update) A before reading taken after the mark went up was taken with
  // that Apply's changes already in place, or while they were being made: it is not a
  // before reading of them, and it goes. (None can be taken while the mark is up: see
  // lowspec:startReading. This is for a stick that holds one all the same.)
  function notBefore(s, u) {
    if (!s.before || !(s.before.at > u.at)) return;
    s.before = null; s.after = null; s.noAfter = false;
    s.parts = { before: null, after: null };
    s.seen = { edge: false, chrome: false };
  }
  // The record itself, read through the script: how many settings it lists, and
  // how many of them are as TM Toolset set them NOW (in whole or in part). null
  // where that was not read in full: the script would not read the record, a
  // setting could not be read, or a setting belongs to a person whose part of
  // the registry is not loaded (they are signed out: nothing read for it counts).
  async function readRecord(id) {
    let raw = null;
    try { raw = await ps.run('check', { recordId: id }); } catch { raw = null; }
    if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) {
      if (isObj(raw) && raw.error === 'record' && typeof raw.why === 'string' && /^[a-z]{1,16}$/.test(raw.why)) told(id, raw.why);
      return null;
    }
    if (raw.state === 'back') return { state: 'back' };
    if (raw.rows.length > 64) return null;
    // made: the settings this record's Apply changed. The record says so of each row
    // (done: the Apply changed it and read it back); a row the Apply had not finished
    // when it was stopped counts too where it reads as set, in whole or in part. A row
    // that is in the record for another reason (an empty key that would not go) does not.
    const out = { state: 'open', made: 0, still: 0, startup: 0, extras: [] };
    // Is the person's own part of the registry loaded? The script says so; failing
    // that, it is only known to be where the same person is the one signed in.
    const loaded = typeof raw.loaded === 'boolean' ? raw.loaded : raw.sameUser === true;
    for (const r of raw.rows) {
      const ref = refOf(r);
      if (!ref || typeof r.set !== 'boolean' || r.read === false) return null;
      if (ref.scope === 'user' && !loaded) return null;
      // (part: some of the setting's values are as TM Toolset set them: it is still changed, and still to put back)
      const still = r.set === true || r.part === true;
      // (a check that does not say what the record holds of the row, as an older script's would not: every row counts)
      if (still || r.done !== false) out.made++;
      if (!still) continue;
      out.still++;
      if (ref.kind !== 'fixed') out.startup++;
      else if (EXTRAS.includes(ref.id) && !out.extras.includes(ref.id)) out.extras.push(ref.id);
    }
    return out;
  }
  // The PC's list has just been read (tookList): does that, with each record in
  // question read through the script, settle the mark? If so the stick's counts
  // are rebuilt from what was read (never from memory) and the mark comes off.
  //   after an Apply: a record this PC did not hold before is that Apply's; the
  //     settings it lists that read as TM Toolset sets them are the changes made.
  //     No such record (the folder read whole): TM Toolset changes no setting
  //     before the record is saved, and the stick's notes stand as they were.
  //   after a put back: every record the stick notes as not put back is read.
  //     One that says it is put back is noted as that (how many went back is not
  //     known). One still open: the settings that no longer read as TM Toolset
  //     set them are counted as put back, the rest as left.
  // skipId: a record whose full answer has just been received (nothing to settle for it).
  // -> true when no mark is left up.
  async function settle(skipId) {
    const s0 = await store.get();
    const u = markOf(s0);
    if (!u) return true;
    if (calling) return false;
    if (!records || !folderWhole(folderSeen)) return false;
    const jobs = [];
    const notedIds = notedOf(s0);
    if (u.what === 'apply') {
      // A record file that would not read may be that Apply's: nothing is settled past it.
      // (One this PC was known to hold before the Apply was asked for is not: it is not in question.)
      const known = knownAt(u);
      if (folderSeen.unread.some((x) => x.id !== skipId && !(known && known.has(x.id)))) return false;
      const fresh = records.filter((r) => r.state === 'open' && !notedIds.has(r.id) && r.id !== skipId && lostApplys(u, r.id, r.at));
      if (fresh.length) jobs.push({ id: fresh[0].id, role: 'adopt', at: fresh[0].at });
    } else {
      // (after a put back only the records the stick notes are in question: each is read below,
      // and one that will not read stops it there. Another record file that would not read is not.)
      if (s0.applied && s0.applied.record && stillOpen(s0) && s0.applied.record !== skipId) jobs.push({ id: s0.applied.record, role: 'own' });
      for (const e of earlierOf(s0)) if (e.record !== skipId) jobs.push({ id: e.record, role: 'earlier' });
    }
    const got = new Map();
    for (const j of jobs) {
      const st = onPc(j.id);
      if (st === 'back') { got.set(j.id, { state: 'back' }); continue; }
      // Not on this PC, or it would not read: the record itself has not been read.
      if (st !== 'open') return false;
      const c = await readRecord(j.id);
      if (!c) return false;
      got.set(j.id, c);
    }
    // Something else was started while the records were being read.
    if (calling) return false;
    const t = now();
    const saved = await store.update((s) => {
      for (const j of jobs) {
        const c = got.get(j.id);
        if (j.role === 'adopt') {
          if (c.state !== 'open' || c.still < 1) continue;
          if (stillOpen(s) && s.applied.record !== j.id) keepEarlier(s);
          s.applied = { at: j.at, up: null, record: j.id, done: c.still, refused: 0, already: 0, startup: c.startup, extras: c.extras, restorePoint: false, restoreAt: null };
          s.after = null; s.noAfter = false; s.back = null;
          if (s.parts) s.parts.after = null;
          notBefore(s, u);
        } else if (j.role === 'own') {
          if (!s.applied || s.applied.record !== j.id) continue;
          if (c.state === 'back') { s.back = { at: t, back: 0, left: 0, open: false, unsure: true }; continue; }
          s.applied.done = c.made;
          s.back = c.still >= c.made ? null : { at: t, back: c.made - c.still, left: c.still, still: c.still, open: true };
        } else if (c.state === 'back' || c.still < 1) {
          s.earlier = earlierOf(s).filter((e) => e.record !== j.id);
        } else {
          s.earlier = earlierOf(s).map((e) => (e.record === j.id ? Object.assign({}, e, { done: c.still, of: Math.max(c.made, c.still) }) : e));
        }
      }
      s.unsure = null;
    });
    // The stick would not take it: the mark stays up for this run of the app.
    if (!saved && (s0.unsure || jobs.length)) return false;
    unsureMem = null;
    // The cards of the last Apply and put back were of answers from before the lost one.
    lastApply = null; lastApplyMeta = null; lastBack = null;
    dropEffects();
    log('settle', 'ok', u.what);
    changed();
    return true;
  }
  // Read the PC's list afresh and try to settle (after a full answer that came while an older mark was up).
  async function readPc(skipId) {
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    if (!fresh) return false;
    tookList(fresh);
    return settle(skipId);
  }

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
    // Is the person signed in the one the changes were made for? Only the check
    // made after the restart knows (true or false); with no answer from it, null.
    // Where no changes were made for anybody there is nothing to check: undefined.
    samePerson: () => (!afterForRecord ? undefined : effects && typeof effects.sameUser === 'boolean' ? effects.sameUser : null),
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
    let dropped = false;
    const e = await store.update((s) => {
      // The outcome of the last Apply or put back is not known: what this reading was taken
      // with is not known either, so it is not kept as a before or an after reading.
      // (None is started while that is so: see lowspec:startReading. This is for one that ends then all the same.)
      if (markOf(s)) { dropped = true; return; }
      if (which === 'before') {
        // A new before reading starts a new run: the old readings and counts go.
        // (Changes TM Toolset has no note of putting back keep their own note: see keepEarlier.)
        if (stillOpen(s)) keepEarlier(s);
        s.before = clean; s.after = null; s.noAfter = false; s.applied = null; s.back = null; s.leaveOut = false; s.wantBefore = null;
        s.parts = { before: partsNow(), after: null };
        s.seen = { edge: !!(extra && extra.seen && extra.seen.edge), chrome: !!(extra && extra.seen && extra.seen.chrome) };
        s.run = runOf(job);
      } else {
        s.after = clean; s.noAfter = false;
        s.parts.after = partsNow();
      }
    });
    if (dropped) { log('reading', 'dropped', which + ', the outcome of the last call is not known'); return; }
    log('reading', 'ok', which);
    // A new run: the cards of the last Apply and the last put back belong to the run before it.
    if (which === 'before') { lastApply = null; lastApplyMeta = null; lastBack = null; }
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
      e.parts = { before: null, after: null }; e.seen = { edge: false, chrome: false }; e.run = run; e.earlier = [];
    });
    dropEffects(); lastApply = null; lastApplyMeta = null; lastBack = null;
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
  // A put back that left the record open: how many of the Apply's changes are still as TM Toolset
  // set them (the rows it could not put back this time: their person is signed out, or Windows
  // refused). A row somebody else has changed since is not one of them. null: no such put back.
  const leftOf = (s) => (backSince(s) && s.back.open === true ? (Number.isInteger(s.back.still) ? s.back.still : s.back.left) : null);
  // Can "Put everything back" not use a record: as the PC says now (st: onPc); or, where the PC has
  // not been asked in this run of the app (or would not say), as it last said (the stick's word)?
  const lostAs = (st, memory) => LOST.includes(st) || (st !== 'open' && st !== 'back' && !!memory);

  // Start a reading, and remember on the stick when a before reading said
  // "restart first": after that restart it starts by itself (autoStart).
  // forRecord: an after reading of changes that were made for a person (there is an undo record).
  let afterForRecord = false;
  async function startNow(which, forRecord) {
    if (which === 'after') afterForRecord = forRecord === true;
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
      // Where changes were made for a person (there is an undo record), nothing
      // starts by itself unless that check came back and said "the same person".
      // No answer is not a yes: the card and its button are still there, and a
      // reading started with the button says that who is signed in was not checked.
      if (which === 'after' && s.applied.record && !(effects && effects.sameUser === true)) return;
      if (busy || reading.active()) return;
      // (nor while the outcome of an Apply or a put back made meanwhile is not known: a mark made in this run of the app)
      if (unsureMem) return;
      await startNow(which, !!(s.applied && s.applied.record));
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
    return { which, figures: f, badge: 'Fair reading', head: 'Idle reading: ' + which, line: readLine(which, f, inJobNow), tiles: tilesOf(f), footnote: footnote(f, which) };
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
    // count: the settings the record notes as changed (not the rows it lists: an Apply that was
    // stopped leaves rows it never reached).
    return { id: rec.id, at: rec.at, date: X.dateText(rec.at), count: Number.isInteger(rec.done) ? rec.done : rec.rows, state: rec.state };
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
    // The outcome of the last Apply or put back is not known: nothing below is said as fact (see the gate).
    const gate = gateOf(s);
    if (gate) return gated(gate, s, job);
    // After the restart: look once at whether the changes took.
    // The check could not read the record, and the PC has since read it whole: that note is out of date, so the check is made again.
    if (effects && effects.unread && onPc(effects.unread) === 'open') dropEffects();
    if ((stage === 'after' || stage === 'result') && s.applied && s.applied.record && !effects && !effectsP) startEffects(s.applied.record);
    autoStart(s, stage);
    const view = reading.view();
    // The stick says changes were made and not put back; the PC, when it has
    // been read, says what has become of their undo record.
    const note = noted(s);
    const applied = s.applied ? {
      at: s.applied.at, record: s.applied.record, done: s.applied.done, refused: s.applied.refused, already: s.applied.already,
      restorePoint: s.applied.restorePoint,
      headline: applyHeadline(s.applied.done, s.applied.refused),
      // The line is made afresh every time: what the stick has noted, with what the PC has said since.
      // Earlier Applies of this run that are not put back are spoken of after it.
      // (Where the PC has not been asked since TM Toolset was started, and last said the record cannot be used: said as that memory.)
      line: [note && LOST.includes(note.state) ? lostText(note) : note && lostAs(note.state, note.lost) ? lastLookedText(note) : applyLine(s.applied, s.applied.record ? onPc(s.applied.record) : '', note ? note.state : '', false, earlierCounts(s).n > 0)].concat(earlierSaid(s)).join(' '),
    } : null;
    const early = earlierCounts(s);
    const pb = offered(s);
    // The last Apply's card; or, where none is noted (a new before reading has
    // been taken since) and changes made before it are not put back, a card
    // that says so: the page shows it above the list of changes.
    let applyResult = applyResultNow(s, applied);
    if (!applyResult && !s.applied && stage === 'changes' && early.n > 0) {
      const said = earlierSaid(s);
      if (said.length) applyResult = { headline: early.n + ' earlier ' + X.plural(early.n, 'change') + ' not put back.', mark: 'warn', line: said.join(' '), changedTitle: 'Changed', changedNote: '', changed: [], notChanged: [], already: [], restart: null, saved: true, savedNote: '' };
    }
    return {
      available: true, reason: '', unsure: null,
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
      applyResult,
      backResult: backResultNow(s),
      back: s.back,
      // Earlier Applies of this run that TM Toolset has no note of putting back: how many changes, and for
      // how many of them the PC last said their undo record cannot be used. Counts only.
      // at: when the newest of them was made (0: none), for the report's "made on this job" test
      // once a new before reading has been taken and no Apply is noted.
      earlier: { changes: early.n, lost: early.lost, at: early.at },
      waiting: {
        restart: stage === 'restart',
        afterReading: stage === 'after',
        // The newest record not yet put back (see offered).
        putBack: pb,
        restartCard: stage === 'restart' ? restartCard(job) : null,
      },
      effects,
      run: { inJob: inJobNow, job: job && job.job ? job.job : '' },
      leaveOut: s.leaveOut,
      busy,
      intro: INTRO,
    };
  }
  const INTRO = 'For PCs that are small for the Windows they run. It reads the PC with nothing open, you choose what to switch off, and it reads again after a restart. The report shows both readings. In a job they cover everything done between them, not only these switches. You choose every change, and every change can be put back.';

  // The status while the gate is up. It keeps the shape of the usual one, and
  // says nothing that was not read: no count, no line about a setting, no note
  // of a put back, no after reading. The page shows the list of changes (with
  // its Refresh button, which reads the PC again) under a card that says the
  // outcome is not known. "Put everything back" is offered as it always is (the
  // newest record the PC's list holds as not put back; failing that, the record
  // the stick notes), so that the press the page asks for can be made.
  function gated(u, s, job) {
    const g = unsureText(u);
    const view = reading.view();
    return {
      available: true, reason: '', unsure: { what: u.what, at: u.at },
      band: band ? band.band : 'unknown',
      detect: detect(job),
      stage: 'changes',
      stepper: stepper('changes'),
      reading: view.stage === 'idle' ? null : view,
      times: { settleMin: Math.round(timing('settleMs') / 60000), readMin: Math.round(timing('windowMs') / 60000), limitMin: Math.round(timing('limitMs') / 60000) },
      before: savedReading('before', s.before),
      after: null, noAfter: false,
      applied: null,
      applyResult: { headline: g.headline, mark: 'warn', line: g.line, changedTitle: 'Changed', changedNote: '', changed: [], notChanged: [], already: [], restart: null, saved: true, savedNote: '' },
      backResult: null, back: null,
      earlier: { changes: 0, lost: 0, at: 0 },
      waiting: { restart: false, afterReading: false, putBack: offered(s), restartCard: null },
      effects: null,
      run: { inJob: inJobNow, job: job && job.job ? job.job : '' },
      leaveOut: s.leaveOut,
      busy,
      intro: INTRO,
    };
  }

  const timing = (key) => (d.T && X.isNum(d.T[key]) ? d.T[key] : READING[key]);
  function applyHeadline(done, refused) {
    if (!done && !refused) return 'No changes made.';
    let s = done + ' ' + X.plural(done, 'change') + ' made.';
    if (refused) s += ' ' + refused + ' could not be made.';
    return s;
  }
  // seen: what this PC said of the record (onPc). "Is saved on this PC" only
  // where the record read whole from the PC (this Apply just saved it and read
  // it back, or the PC's records have been read since and it is among them).
  // Otherwise only the stick's note says so, and the line says what the stick
  // knows: that it WAS saved.
  // waiting: the same word, where the stick notes the changes as not put back
  // and the PC's records have been read: what was read of the record is added.
  const RECORD_BUSY = ' TM Toolset could not read it just now (another program may have it open). Press Refresh in a moment.';
  const RECORD_UNLOOKED = ' TM Toolset could not check that it is still there just now. Press Refresh to try again.';
  // fresh: this is the Apply's own reply, and the script has only just made the
  // restore point. Any later line knows of the restore point only from the
  // stick's note, which is a memory: Windows may have deleted it since (it
  // deletes every restore point when System Restore goes off, as it does at a
  // put back where TM Toolset had switched it on). So a later line says when it
  // was made, and that it is there to use only if Windows still has it.
  const RP_IF = 'if Windows still has it';
  // earlier: changes made before this Apply are still in place (the stick's notes of them are said next).
  function applyLine(a, seen, waiting, fresh, earlier) {
    if (!a.record) return a.done ? 'The changes were made.' : earlier ? 'No more changes were chosen this time. The after reading will show what the rest of the work did.' : 'Nothing was changed. The after reading will show what the rest of the work did.';
    const there = seen === 'open' || seen === 'back';
    const head = there ? 'The undo record is saved on this PC' : 'The undo record was saved on this PC when the changes were made';
    const rp = !!(a.restorePoint && a.restoreAt);
    if (fresh) return head + (rp ? ', and a System Restore point was made at ' + X.clock(a.restoreAt) + '.' : '.');
    return head + '.' + (waiting === 'busy' ? RECORD_BUSY : waiting === 'unknown' && records ? RECORD_UNLOOKED : '')
      + (rp ? ' A System Restore point was made at ' + X.clock(a.restoreAt) + '. It can be used only ' + RP_IF + '.' : '');
  }
  // What "Put everything back" is offered for: the newest record the PC's list
  // holds as not put back; failing that, the changes the stick notes as not put
  // back, unless the PC has said that their record is gone, or is put back.
  // (A record that is there and did not read is still offered: lowspec.ps1 checks
  // it again when the button is pressed, and says what it finds.)
  // While the outcome of the last Apply or put back is not known, the offer carries no count
  // (count: null): how many settings are changed now has not been read.
  function offered(s0) {
    const o = offeredOf(s0);
    return o && markOf(s0) ? Object.assign({}, o, { count: null }) : o;
  }
  function offeredOf(s0) {
    const open = records ? records.filter((r) => r.state === 'open') : [];
    if (open.length) return recordInfo(open[0]);
    if (!s0) return null;
    if (stillOpen(s0)) {
      const st = onPc(s0.applied.record);
      // (not where the PC has said the record is gone, damaged or not administrators-only: the line
      // then says "Put everything back" cannot or will not use it, so the button is not held out for it.
      // Refresh reads the record again, and offers it again if that has passed.)
      // (nor, the PC not yet asked in this run of the app, where it last said so.)
      if (st !== 'back' && !lostAs(st, s0.applied.lost)) return { id: s0.applied.record, at: s0.applied.at, date: X.dateText(s0.applied.at), count: s0.applied.done, state: 'open' };
    }
    // Failing that, an earlier Apply of this run that is not put back: unless the PC has said its
    // record is gone or put back, or (the PC not yet asked in this run of the app) last said it cannot be used.
    for (const e of earlierOf(s0)) {
      const st = onPc(e.record);
      if (st === 'back' || lostAs(st, e.lost)) continue;
      // (count: how many settings that Apply changed, as the page says it: "TM Toolset changed N settings")
      return { id: e.record, at: e.at, date: X.dateText(e.at), count: e.of, state: 'open' };
    }
    return null;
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
      if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) {
        // The script looked for the record and it is not there: said as that, with what to do.
        const missing = isObj(raw) && raw.error === 'record' && raw.why === 'missing';
        if (isObj(raw) && raw.error === 'record' && typeof raw.why === 'string' && /^[a-z]{1,16}$/.test(raw.why)) { told(recordId, raw.why); syncEarlier().catch(() => {}); }
        effects = { title: 'Did the changes take effect?', note: missing ? 'The undo record can no longer be found on this PC, so this was not checked, and who is signed in was not checked either. The changes cannot be put back from here: to undo them, switch each setting back on by hand in Windows, or use a System Restore point from before the changes, if Windows has one.' : 'The undo record on this PC could not be read, so this was not checked, and who is signed in was not checked either.', unread: missing || !(isObj(raw) && raw.error === 'record' && typeof raw.why === 'string') ? '' : recordId, checks: [], sameUser: null };
        changed();
        return;
      }
      // done: the record's own note that its Apply changed the setting (an older script does not say: taken as done).
      // part: only some of the setting's values are as TM Toolset sets them. read: every value could be read
      // (where one could not, "set" says nothing, so it is not used).
      const rows = raw.rows.filter(isObj).slice(0, 64).map((r) => ({ ref: refOf(r), set: typeof r.set === 'boolean' && r.read !== false ? r.set : null, running: typeof r.running === 'boolean' ? r.running : null, label: typeof r.label === 'string' ? r.label : '', done: r.done !== false, part: r.part === true })).filter((r) => r.ref)
        // A setting the Apply never reached (it was stopped first) and that is not set: nothing was made, so nothing is said of it.
        .filter((r) => r.done || r.part || r.set !== false);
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
      const sameUser = typeof raw.sameUser === 'boolean' ? raw.sameUser : null;
      effects = { title: 'Did the changes take effect?', note: 'Checked after the restart' + (sameUser === null ? '. Windows did not say who is signed in, so whether it is the same person was not checked' : ''), checks, sameUser };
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
    tookList(clean);
    await readFacts(false);
    await entry(await jobFacts());
    // The PC has been read: if the outcome of the last call was not known, this may settle it.
    await settle();
    const s = await syncEarlier();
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
      putBack: offered(s),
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

  // ---- what is said of System Restore, the one-a-day setting and the record ----------
  // ONE place for every such sentence, whichever handler says it. Each is keyed
  // by the word lowspec.ps1 gives, and that word is what the script READ from
  // Windows (never what a switch reported). The rule for every sentence here:
  // it says "is on", "left on", "switched it on" or "switched off again" only
  // where the word means Windows was read as that; where Windows would not say,
  // the sentence says TM Toolset asked, and that Windows will not say.
  // The table of which facts each sentence needs is test/lowspec/said-table.js,
  // and the sweep tests hold every sentence to it.
  const SR_ASKED = 'System Restore was off before, and TM Toolset asked Windows to switch it on for the restore point. ';
  const SR_SAID = {
    // (put back) read as on, switched off, read as off.
    back: 'System Restore was off before, so it has been switched off again.',
    // Read as off before, read as on, the switch-off asked for, read as on again.
    failed: SR_ASKED + 'It is on now, and Windows would not switch it off again. It is safe to leave on.',
    // Read as on; a restore point that is not TM Toolset's own was seen.
    'kept-points': SR_ASKED + 'It is on now and has been left on: switching it off deletes every restore point on this PC, and there is now one that TM Toolset did not make.',
    // Read as on; Windows would not list the restore points.
    'kept-nolist': SR_ASKED + 'It is on now and has been left on: switching it off deletes every restore point on this PC, and Windows would not list them, so there may be one that TM Toolset did not make.',
    // Windows will not say whether it is on: nothing was tried.
    left: SR_ASKED + 'Windows will not say whether it is on now, so TM Toolset did not try to switch it off. If it is on, it is safe to leave on.',
    // Read as on, the switch-off asked for, and Windows will not say whether it took.
    tried: SR_ASKED + 'It was on when TM Toolset looked, so TM Toolset asked Windows to switch it off again, and Windows will not say whether it is off now. If it is still on, it is safe to leave on.',
    // Not known to have been off before; on now (read, or a restore point was made after the switch-on). Never switched off on a guess.
    kept: 'System Restore is on. TM Toolset asked Windows to switch it on for the restore point, and it has been left on: TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points.',
    // Not known to have been off before, and Windows will not say whether it is on now.
    'kept-unsure': 'TM Toolset asked Windows to switch System Restore on for the restore point, and Windows will not say whether it is on now. TM Toolset could not be sure it was off before, so it does not switch it off. If it is on, that is safe.',
    // Putting back did not run to its end: nothing was read.
    unknown: 'TM Toolset asked Windows to switch System Restore on for the restore point, and could not find out whether it is on now. If it is on, it is safe to leave on.',
  };
  const SR_ON_WORDS = ['failed', 'kept-points', 'kept-nolist', 'kept'];
  const SR_BY_HAND = ' To switch it off by hand: Control Panel, System, System protection.';
  const RECORD_STAYS = ' The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  const SR_NO_RECORD = ' No undo record of it could be kept.';
  // word: the script's. record: an undo record that holds it is open on the PC. putBack: said after a put back.
  function srSaid(word, record, putBack) {
    const text = Object.prototype.hasOwnProperty.call(SR_SAID, word) ? SR_SAID[word] : '';
    if (!text || word === 'back') return text;
    // Never TM Toolset's to switch off: no record is kept for it.
    if (word === 'kept' || word === 'kept-unsure') return text + SR_BY_HAND;
    // Put back closes the record on these two; an Apply that stopped keeps it.
    if (word === 'kept-points' || word === 'kept-nolist') return text + (record && !putBack ? RECORD_STAYS : SR_BY_HAND);
    return text + (record ? RECORD_STAYS : SR_NO_RECORD + SR_BY_HAND);
  }
  // The word for an Apply's own answer (its "restore" part). stopped: Apply stopped before the changes were finished.
  function srWord(rs, stopped) {
    const w = typeof rs.srLeft === 'string' ? rs.srLeft : '';
    if (w === 'unsure') return 'kept-unsure';
    if (w && w !== 'back' && Object.prototype.hasOwnProperty.call(SR_SAID, w)) return w;
    if (rs.switchedOn !== true) return '';
    // On now, and not known to have been off before: left on, and said.
    if (rs.wasOn !== false && rs.wasOn !== true) return 'kept';
    // Off before and on now, with no word for why: only an Apply that went through
    // (the undo record holds it, and put back switches it off again).
    return stopped && rs.wasOn === false ? 'unknown' : '';
  }
  const FREQ_FAILED = 'Windows\u2019 own setting for how often a restore point may be made could not be put back.' + RECORD_STAYS;
  const FREQ_NO_RECORD = 'Windows\u2019 own setting for how often a restore point may be made could not be put back, and no undo record of it could be kept.';
  // Windows would not let it be read back: "could not be put back" is not known either.
  const FREQ_UNREAD = 'Windows would not let TM Toolset read its setting for how often a restore point may be made, so TM Toolset cannot tell whether that was put back.' + RECORD_STAYS;
  const FREQ_UNREAD_NO_RECORD = 'Windows would not let TM Toolset read its setting for how often a restore point may be made, so TM Toolset cannot tell whether that was put back, and no undo record of it could be kept.';
  const FREQ_LEFT = 'Windows\u2019 own setting for how often a restore point may be made has been changed since, by Windows or by someone else, so it was left as it is.';
  // The one-a-day setting after an Apply (its "restore" part).
  function freqSaid(rs, record) {
    if (rs.freqLeft !== true) return '';
    if (rs.freqRead === false) return record ? FREQ_UNREAD : FREQ_UNREAD_NO_RECORD;
    return record ? FREQ_FAILED : FREQ_NO_RECORD;
  }
  // A setting is back as it was, but an empty key TM Toolset made for it would not go.
  const KEY_LEFT = 'An empty registry key that TM Toolset made for it could not be removed. It holds nothing and changes nothing.';
  const KEY_AGAIN = RECORD_STAYS;
  // Changes the stick notes as made and not put back, whose undo record this PC
  // no longer offers: it can no longer be found (the folder was removed, say),
  // or it is there and TM Toolset will not act on it. Main knows of them only
  // what it already keeps: the stick's own note (when, how many, which record),
  // and what the PC said of that record (onPc). It does not know what the
  // record held or what is still switched off, and does not say.
  const RECORD_GONE = 'The undo record can no longer be found on this PC, so TM Toolset cannot put these changes back, and cannot tell what is still switched off. Nothing was put back. To undo them, switch each setting back on by hand in Windows, or use a System Restore point from before the changes, if Windows has one.';
  // The states in which "Put everything back" cannot work as things stand.
  const LOST = ['gone', 'damaged', 'unsafe'];
  // -> the stick's note of changes not put back, with what the PC said of their record; or null.
  function noted(s0) {
    if (!s0 || !stillOpen(s0)) return null;
    // done: how many of its changes are not put back (all of them, or what a put back left); of: how many it made.
    const left = leftOf(s0);
    return { state: onPc(s0.applied.record), at: s0.applied.at, done: left === null ? s0.applied.done : left, of: s0.applied.done, lost: s0.applied.lost || '', restorePoint: s0.applied.restorePoint === true, restoreAt: s0.applied.restoreAt };
  }
  // ---- earlier Applies of this run that are not put back -----------------------------
  // A second Apply takes the stick's note (s.applied). The Apply before it, if
  // TM Toolset has no note of putting it back, keeps a small note of its own
  // (s.earlier: when, how many, which record, and what the PC last said of that
  // record), past the second Apply and past a restart: so "put back" is never
  // said of the run while an earlier Apply's changes are still in place, and
  // changes whose undo record can no longer be used go on being said, with
  // what to do, on the status line, the put back card, the result, the report
  // and the Syncro note. Counts and times only.
  const earlierOf = (s0) => (s0 && Array.isArray(s0.earlier) ? s0.earlier : []);
  // (inside a store update) the stick's present note becomes an earlier one.
  // done: how many of its changes are NOT PUT BACK: all it made, or, where a put
  // back has since left the record open, only what that put back could not put
  // back (a row it put back is not "not put back"). of: how many it made.
  // With nothing left (only System Restore or its setting keeps the record
  // open) there is no change to keep a note of: the PC's own list still offers the record.
  function keepEarlier(s) {
    const a = s.applied;
    if (!a || !a.record) return;
    const st = onPc(a.record);
    if (st === 'back') return;
    const rest = earlierOf(s).filter((e) => e.record !== a.record);
    const left = leftOf(s);
    if (left === 0) { s.earlier = rest; return; }
    s.earlier = [{ at: a.at, done: left === null ? a.done : left, of: a.done, record: a.record, lost: LOST.includes(st) ? st : st === 'open' ? '' : (a.lost || ''), restorePoint: a.restorePoint === true, restoreAt: a.restoreAt }].concat(rest);
  }
  // The stick's earlier notes are brought up to date with what the PC has said:
  // one whose record says it is put back goes; the others take the PC's word
  // for whether their record can be used. Where the PC has not said, the note stands.
  async function syncEarlier() {
    const s0 = await store.get();
    const next = new Map();
    let differs = false;
    for (const e of earlierOf(s0)) {
      const st = onPc(e.record);
      if (st === 'back') { differs = true; continue; }
      const lost = LOST.includes(st) ? st : st === 'open' ? '' : e.lost;
      if (lost !== e.lost) differs = true;
      next.set(e.record, lost);
    }
    // The stick's own note takes the PC's word in the same way: one word, and none once the record has read whole again.
    let own = null;
    if (s0.applied && s0.applied.record) {
      const st = onPc(s0.applied.record);
      const lost = LOST.includes(st) ? st : st === 'open' || st === 'back' ? '' : (s0.applied.lost || '');
      if (lost !== (s0.applied.lost || '')) { own = lost; differs = true; }
    }
    if (!differs) return s0;
    const saved = await store.update((s) => {
      s.earlier = earlierOf(s).filter((e) => next.has(e.record)).map((e) => Object.assign({}, e, { lost: next.get(e.record) }));
      if (own !== null && s.applied && s.applied.record === s0.applied.record) s.applied.lost = own;
    });
    changed();
    return saved || s0;
  }
  // -> how many changes those notes hold, and how many of them have a record that cannot be used
  //    (as the PC says now; or, where it has not been asked in this run of the app, as it last said).
  function earlierCounts(s0) {
    let n = 0, lost = 0, at = 0;
    const list = [];
    for (const e of earlierOf(s0)) {
      const st = onPc(e.record);
      if (st === 'back') continue;
      const isLost = lostAs(st, e.lost);
      n += e.done; if (isLost) lost += e.done;
      if (e.at > at) at = e.at;
      list.push({ at: e.at, done: e.done, lost: isLost });
    }
    return { n, lost, at, list };
  }
  // Which changes a note is about, in words: "the 2 changes TM Toolset made"; or, where a put back
  // has put some of them back, only those it left: "the 1 change left of the 2 TM Toolset made".
  // who: 'TM Toolset' or 'it'.
  const noteWhat = (g, who) => (Number.isInteger(g.of) && g.of > g.done && g.done > 0 ? 'the ' + g.done + ' ' + X.plural(g.done, 'change') + ' left of the ' + g.of + ' ' + who + ' made'
    : g.done === 1 ? 'the change ' + who + ' made' : g.done > 1 ? 'the ' + g.done + ' changes ' + who + ' made' : 'what ' + who + ' changed');
  const noteWhen = (g) => ' on this PC at ' + X.clock(g.at) + ' on ' + X.dateText(g.at);
  // The restore point the stick has noted for those changes: a memory, so it is offered only "if Windows still has it".
  const noteRp = (g) => (g.restorePoint ? ', or use the System Restore point made ' + (X.isNum(g.restoreAt) ? 'at ' + X.clock(g.restoreAt) : 'before the changes') + ', ' + RP_IF : '');
  // What is said of the earlier notes, one sentence each (three at most).
  //   the PC says the record is gone, damaged or not safe: as for the stick's own note (lostText);
  //   the record read whole and is open: said once the last Apply is itself put back, when
  //     "Put everything back", pressed again, is about these;
  //   the PC has not been asked, or would not say: what the stick remembers, said as a memory.
  // again: is "Put everything back", pressed again, about these? (By default: when the last Apply is itself put back.)
  function earlierSaid(s0, again, skipId) {
    const out = [];
    const lastBack = typeof again === 'boolean' ? again : !(s0 && stillOpen(s0));
    for (const e of earlierOf(s0).filter((x) => x.record !== skipId).slice(0, 3)) {
      const g = Object.assign({}, e, { state: onPc(e.record) });
      const them = g.done > 1 ? 'them' : 'it';
      if (g.state === 'back') continue;
      if (LOST.includes(g.state)) out.push(lostText(g));
      else if (g.state === 'open') {
        if (lastBack) out.push('The undo record for ' + noteWhat(g, 'TM Toolset') + noteWhen(g) + ' is on this PC, and ' + (g.done > 1 ? 'they have' : 'it has') + ' not been put back: press \u201cPut everything back\u201d again to undo ' + them + '.');
      } else if (g.lost) {
        out.push(lastLookedText(g));
      } else if (lastBack) {
        out.push('TM Toolset has no note of putting back ' + noteWhat(g, 'it') + noteWhen(g) + '. Press Refresh: if the undo record for ' + them + ' can be read, \u201cPut everything back\u201d undoes ' + them + '.');
      }
    }
    return out;
  }
  // What the stick remembers of a note whose record the PC last said cannot be used, where the PC has
  // not been asked since (or would not say): said as a memory, with what to do, and how to look again.
  function lastLookedText(g) {
    const them = g.done > 1 ? 'them' : 'it';
    return 'TM Toolset has no note of putting back ' + noteWhat(g, 'it') + noteWhen(g) + ', and when it last looked the undo record for ' + them + ' could not be used. Press Refresh to look again. To undo ' + them + ', switch each setting back on by hand in Windows' + noteRp(g) + '.';
  }
  // The last Apply's own card (this run of the app only) says what was so when
  // the Apply was made. Once the PC has said something else of its record, or
  // of an earlier Apply's, the card's line is the status line of now.
  // A restore point is "made at 10:42" as a plain fact only in the Apply's own
  // reply, when Windows has only just made it. The card stays on screen for as
  // long as the page does, and Windows (or somebody) may delete the restore
  // point meanwhile without TM Toolset being told: so on the card, as on the
  // status line, it is there to use only "if Windows still has it".
  let lastApplyMeta = null;   // { at, record, tail, earlier, rp, again? (how "earlier" was asked for: see earlierSaid) }
  function applyResultNow(s0, applied) {
    if (!lastApply || !lastApplyMeta || !applied || !s0.applied || s0.applied.at !== lastApplyMeta.at) return lastApply;
    const st = lastApplyMeta.record ? onPc(lastApplyMeta.record) : 'open';
    const asThen = st === 'open' && earlierSaid(s0, 'again' in lastApplyMeta ? lastApplyMeta.again : false).join(' ') === lastApplyMeta.earlier;
    if (asThen && !lastApplyMeta.rp) return lastApply;
    return Object.assign({}, lastApply, { mark: asThen ? lastApply.mark : 'warn', line: applied.line + lastApplyMeta.tail });
  }
  // The same for the last put back's card where it left the record open: if the
  // PC has since said that record cannot be used, or is put back, the card no
  // longer says "Put everything back" tries again, and says what the PC said.
  function backResultNow(s0) {
    if (!lastBack || lastBack.stillOpen !== true || !lastBack.recordId) return lastBack;
    const st = onPc(lastBack.recordId);
    if (!LOST.includes(st) && st !== 'back') return lastBack;
    const strip = (t) => String(t).split(RECORD_STAYS).join('');
    const rows = (l) => l.map((x) => Object.assign({}, x, { text: strip(x.text) }));
    const g = notes(s0).find((x) => x.record === lastBack.recordId);
    const extra = lastBack.extra.map(strip).filter(Boolean);
    if (g && LOST.includes(st)) extra.push(lostText(g));
    return Object.assign({}, lastBack, { mark: 'warn', back: rows(lastBack.back), left: rows(lastBack.left), extra, stillOpen: false, stillOpenNote: '', recordId: '' });
  }
  // Every note the stick holds of changes not put back, newest first, with what the PC says of each record.
  function notes(s0) {
    const out = [];
    const own = noted(s0);
    if (own) out.push(Object.assign({ record: s0.applied.record }, own));
    for (const e of earlierOf(s0)) out.push(Object.assign({}, e));
    return out.map((g) => Object.assign(g, { state: onPc(g.record) }));
  }
  // g.state: 'gone' | 'damaged' | 'unsafe'.
  function lostText(g) {
    const n = g.done > 1;
    const them = n ? 'them' : 'it';
    const what = g.state === 'gone' ? ' can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo ' + them + ', and TM Toolset cannot tell what is still switched off.'
      : g.state === 'damaged' ? ' is still on this PC, but it has been changed and can no longer be trusted, so \u201cPut everything back\u201d will not use it.'
        : ' is still on this PC, but it could have been written by someone other than an administrator, so \u201cPut everything back\u201d will not use it.';
    return 'The undo record for ' + noteWhat(g, 'TM Toolset') + noteWhen(g)
      + what + ' To undo ' + them + ', switch each setting back on by hand in Windows' + noteRp(g) + '.';
  }
  // The lines of the apply log. Each says only what lowspec.ps1 had read from
  // Windows when it sent the step (see the step's place in Invoke-LsApply).
  const LOG_TEXT = {
    record: 'Undo record started on this PC, before anything is changed',
    'sr-already': 'System Restore is already on here: nothing to switch on',
    // Read as off before, and read as on after the switch.
    'sr-on': 'System Restore was off here: switched on',
    // Read as off before; after the switch Windows does not say it is on (it says off, or will not say).
    'sr-on-asked': 'System Restore was off here: TM Toolset asked Windows to switch it on, and Windows does not yet say that it is on',
    // Not known to be off (Windows would not say, or restore points exist). It is switched on to be sure, and never switched off again.
    'sr-on-unknown': 'TM Toolset could not be sure whether System Restore was on: it is on now, and it will be left on',
    'sr-on-unknown-asked': 'TM Toolset could not be sure whether System Restore was on: it asked Windows to switch it on, and will not switch it off',
    // Everything went back (each value read back, System Restore and the one-a-day setting too).
    lost: 'The undo record could not be kept on this PC: the changes made so far are put straight back',
    // Something would not go back, or could not be read back.
    'lost-stuck': 'The undo record could not be kept on this PC: TM Toolset tried to put the changes made so far straight back, and not everything is known to have gone back',
    'rp-made': 'System Restore point made: \u201cTM Toolset: before low-spec changes\u201d',
    'rp-failed': 'The System Restore point could not be made. Nothing was changed.',
    // The same, where something done to make the restore point was read as still in place
    // (System Restore on where it was off before, or Windows' one-a-day setting).
    'rp-failed-left': 'The System Restore point could not be made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.',
    // The same, where System Restore is on now and it is not known whether it was before.
    'rp-failed-on': 'The System Restore point could not be made. None of the chosen changes were made. System Restore is on, and is left on.',
    // The same, where Windows will not say whether what was done to make it has gone back.
    'rp-failed-unsure': 'The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.',
  };
  const RP_FAILED = 'The System Restore point could not be made.';
  const RP_NO_RECORD = 'The undo record could not be kept on this PC, so no System Restore point was made.';
  const LOG_BAD = ['rp-failed', 'rp-failed-left', 'rp-failed-on', 'rp-failed-unsure', 'lost', 'lost-stuck'];
  const stamp = (t) => { const dt = new Date(t); const p = (n) => String(n).padStart(2, '0'); return p(dt.getHours()) + ':' + p(dt.getMinutes()) + ':' + p(dt.getSeconds()); };

  async function apply(args) {
    if (!onlyKeys(args, ['ids', 'restorePoint']) || !Array.isArray(args.ids) || typeof args.restorePoint !== 'boolean') return { ok: false, error: NOT_UNDERSTOOD };
    const ids = args.ids;
    if (ids.length > 64 || ids.some((i) => typeof i !== 'string' || !ID.test(i)) || new Set(ids).size !== ids.length) return { ok: false, error: NOT_UNDERSTOOD };
    // No ids: "go on without changes". No restore point goes with that.
    if (ids.length === 0 && args.restorePoint !== false) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy || reading.active()) return { ok: false, error: reading.active() ? 'An idle reading is under way. Wait for it to finish, or stop it, then apply the changes.' : BUSY };
    // The outcome of the last Apply or put back is not known: nothing more is changed until the PC has been read.
    if (gateOf(await store.get())) return { ok: false, error: GATE_FIRST };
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
      // Before the call: the mark that says its outcome is not known yet (the gate).
      await markUnsure('apply');
      calling = true;
      let raw = null;
      try { raw = await ps.run('apply', {
        plan,
        onStep: (st) => {
          if (st.c === 'row' && typeof st.id === 'string' && refs.has(st.id)) {
            seen++;
            line(C.logText(refs.get(st.id), names.get(st.id) || 'A setting', st.r === 'done' ? 'done' : 'refused', typeof st.w === 'string' ? st.w : ''), st.r === 'done' ? 'ok' : 'bad');
          } else if (LOG_TEXT[st.c]) {
            if (st.c === 'rp-made') restoreAt = now();
            // e 'record': no restore point was made because the undo record could not be kept (not Windows' doing).
            line(st.e === 'record' && st.c.startsWith('rp-failed') ? LOG_TEXT[st.c].replace(RP_FAILED, RP_NO_RECORD) : LOG_TEXT[st.c], LOG_BAD.includes(st.c) ? 'bad' : 'ok');
          }
        },
      }); } finally { calling = false; }
      if (raw === null) return await noAnswer('', s0, args.restorePoint);
      if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) {
        const why = isObj(raw) ? raw.error : '';
        // The script's own refusals, made before it writes anything, are full answers: the mark comes off.
        if (why === 'user' || (isObj(raw) && raw.stopped === 'record') || why === 'plan' || why === 'mode' || why === 'windows') await clearUnsure();
        if (why === 'user') return { ok: false, error: 'A different person is signed in from when the list was read. Press Refresh, then choose again.' };
        if (isObj(raw) && raw.stopped === 'record') {
          // Nothing of THIS Apply was changed. What an earlier Apply of this run changed is
          // another matter: if its undo record is no longer on this PC, that is said too.
          const g0 = await earlierGone(s0);
          const GONE = g0 ? ' ' + g0 : '';
          // The script writes nothing until the record is on the PC and has been read back whole, so this is certain.
          if (raw.why === 'clock') return { ok: false, error: 'This PC\u2019s date is wrong, so an undo record made now could not be trusted later. Nothing was changed. Set the date and time in Windows (Settings, Time and language, Date and time), then try again.' + GONE };
          // The folder is there already and is not an administrator's own (or it is a link). TM Toolset never takes one over.
          if (raw.why === 'folder') return { ok: false, error: 'The folder C:\\ProgramData\\TM Toolset on this PC was not made by an administrator, or is a link to somewhere else, so TM Toolset will not keep undo records in it. Nothing was changed. Look at what is in that folder; if nothing in it is wanted, delete the folder, then try again.' + GONE };
          return { ok: false, error: 'The undo record could not be saved safely on this PC, so nothing was changed. Check the Windows drive is not full, then try again. If it still fails, look at the folder C:\\ProgramData\\TM Toolset on this PC: TM Toolset could not make it safe to keep undo records in.' + GONE };
        }
        // Refused before the script looked at the PC at all: the plan was not understood, or this is not Windows.
        if (why === 'plan' || why === 'mode' || why === 'windows') return { ok: false, error: 'The changes could not be started, so nothing was changed. Close TM Toolset, open it again from the stick, then try once more.' };
        // Anything else is an error part way through. TM Toolset does not say
        // "nothing was changed" on trust: it looks, the same way as for no answer.
        return await noAnswer('error', s0, args.restorePoint);
      }
      // Changes made earlier in this run are still noted on the stick as not put
      // back: is their undo record still on this PC? Read from the PC now, so
      // the answer does not go by a list read before this Apply.
      // An answer that fails its own checks is not a full answer: rows reported
      // as changed with no undo record named for them. The PC is looked at instead.
      if (raw.stopped !== 'restore' && raw.stopped !== 'lost' && !(typeof raw.record === 'string' && RECORD_ID.test(raw.record)) && raw.rows.some((r) => isObj(r) && r.result === 'done')) return await noAnswer('error', s0, args.restorePoint);
      const gone = await earlierGone(s0);
      if (raw.stopped === 'restore' || raw.stopped === 'lost') await clearUnsure();
      if (raw.stopped === 'restore') return restoreFailed(raw, gone);
      if (raw.stopped === 'lost') return await lostRecord(raw, refs, names, gone, s0);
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
      const rs = isObj(raw.restore) ? raw.restore : {};
      // Switched on where Windows would not say whether it was on already: it stays on, and the card says so.
      const keptOn = srWord(rs, false) === 'kept';
      // Windows' one-a-day setting, lifted for the restore point, is not known to have gone back.
      const freqLeft = rs.freqLeft === true;
      const t = now();
      const upAtApply = Math.max(0, Math.round(osMod.uptime() * 1000));
      if (changedRows.length || record) appliedHere = t;
      const saved = await store.update((s) => {
        if (changedRows.length || record) {
          // The Apply before this one, if TM Toolset has no note of putting it back, keeps a note of its own.
          if (stillOpen(s) && s.applied.record !== record) keepEarlier(s);
          s.applied = { at: t, up: upAtApply, record, done: changedRows.length, refused: notChanged.length, already: already.length, startup, extras, restorePoint: made, restoreAt: made ? (restoreAt || t) : null };
          s.after = null; s.noAfter = false; s.back = null;
          if (s.parts) s.parts.after = null;
        }
        // The full answer is in: the mark comes off with the same write that notes what it said.
        s.unsure = null;
      });
      unsureMem = null;
      dropEffects();
      changed();
      log('apply', 'ok', 'done ' + changedRows.length + ', refused ' + notChanged.length + ', already off ' + already.length);
      const job = await jobFacts();
      lastBack = null;
      const tail = (keptOn ? ' ' + srSaid('kept', !!record, false) : '') + (freqLeft ? ' ' + freqSaid(rs, !!record) : '');
      lastApplyMeta = changedRows.length || record ? { at: t, record, tail, earlier: gone, rp: made && !!record } : null;
      lastApply = {
        headline: applyHeadline(changedRows.length, notChanged.length),
        mark: notChanged.length || gone ? 'warn' : 'ok',
        // No row was changed and no record is kept, but a restore point was made
        // or System Restore was switched on: that is not "nothing was changed".
        line: (!record && !changedRows.length && (made || keptOn || freqLeft)
          ? 'None of the chosen changes were made.' + (made ? ' A System Restore point was made at ' + X.clock(restoreAt || t) + '.' : '')
          : applyLine({ record, done: changedRows.length, restorePoint: made, restoreAt: made ? (restoreAt || t) : null }, 'open', '', true)) + tail + (gone ? ' ' + gone : ''),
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
  function restoreFailed(raw, gone) {
    const rs = isObj(raw.restore) ? raw.restore : {};
    const record = typeof raw.record === 'string' && RECORD_ID.test(raw.record) ? raw.record : '';
    // What the script read of System Restore, in its own word (see SR_SAID).
    const word = srWord(rs, true);
    const said = [];
    if (word) said.push(srSaid(word, !!record, false));
    const fq = freqSaid(rs, !!record);
    if (fq) said.push(fq);
    if (record) {
      // The record is on the PC and open: it is offered for put back.
      records = [{ id: record, at: now(), state: 'open', rows: 0 }].concat((records || []).filter((r) => r.id !== record));
      changed();
    }
    log('apply', 'failed', 'no restore point' + (said.length ? ', a restore-point setting may still be in place' : ''));
    const GONE = gone ? ' ' + gone : '';
    // Why no restore point was made: Windows would not make it, or (error
    // 'record') the undo record could not be kept, so TM Toolset did not go on.
    const lost = rs.error === 'record';
    const lead = lost ? 'The undo record could not be kept on this PC, so no System Restore point was made' : 'The System Restore point could not be made';
    // "Switch System Restore on in Windows" only where Windows was read as saying it is off;
    // "now that System Restore is on" only where it was read as on.
    const again = lost ? ' Check the Windows drive has free space, then try again.'
      : ' Untick \u201cCreate a System Restore point first\u201d to go on without one, or ' + (SR_ON_WORDS.includes(word) ? 'try again now that System Restore is on.' : !said.length && rs.wasOn !== true ? 'switch System Restore on in Windows and try again.' : 'try again.');
    if (!said.length) return { ok: false, error: lead + ', so nothing was changed.' + again + GONE };
    return { ok: false, error: lead + ', so none of the changes you chose were made. ' + said.join(' ') + again + GONE };
  }

  // The changes an earlier Apply of this run made are noted on the stick as not
  // put back. What has become of their undo record? The PC is asked (the list
  // is read again); if it cannot be, the last list read stands. -> the
  // sentence to add where "Put everything back" cannot undo them as things
  // stand (the record is gone, or will not be acted on), or ''.
  async function earlierGone(s0) {
    if (!s0 || !notes(s0).length) return '';
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    if (fresh) tookList(fresh);
    return lostNow(await syncEarlier(), s0);
  }
  // The same sentence(s) from what the PC has already said (no new look): the
  // stick's own note where its record cannot be used, then the earlier ones.
  // s0: the stick as it was when the Apply began (its own note is of the Apply before).
  function lostNow(sNow, s0) {
    const g = noted(s0);
    const own = g && LOST.includes(g.state) ? [lostText(g)] : [];
    return own.concat(earlierSaid(sNow || s0, false)).join(' ');
  }

  // The undo record could not be kept part way through (the folder went, or the
  // drive filled up). The script has put straight back what it had changed.
  // Nothing is counted as done; what would not go back is named, and is offered
  // for put back if a record of it could be kept.
  async function lostRecord(raw, refs, names, gone, s0) {
    const stuck = [];
    let back = 0;
    for (const r of raw.rows) {
      if (!isObj(r) || !refs.has(r.id)) continue;
      if (r.why === 'lost-stuck') stuck.push(names.get(r.id) || C.rowName(refs.get(r.id), ''));
      else if (r.why === 'lost-back') back++;
    }
    const record = typeof raw.record === 'string' && RECORD_ID.test(raw.record) ? raw.record : '';
    const rs = isObj(raw.restore) ? raw.restore : {};
    catalogue = null;
    // What is on the PC now is read again, so a record that was kept is offered.
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    if (fresh) { tookList(fresh); await syncEarlier(); } else if (record && records) records = [{ id: record, at: now(), state: 'open', rows: stuck.length }].concat(records.filter((r) => r.id !== record));
    changed();
    log('apply', 'failed', 'the undo record could not be kept: put straight back ' + back + ', not put back ' + stuck.length);
    const WHY = 'The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed. ';
    // System Restore, in the script's own word: what put back read of it (see SR_SAID).
    const word = srWord(rs, true);
    const more = [];
    // The restore point is made before the first change, so it had been made
    // (unless System Restore went off again, which deletes it: the script says).
    // Where TM Toolset then asked Windows to switch System Restore off again and Windows will not say
    // whether it is off ("tried"), the restore point may have gone with it: said as that.
    const made = rs.made === true;
    if (made) more.push(word === 'tried' ? 'A System Restore point had already been made. It can be used only ' + RP_IF + '.' : 'The System Restore point had already been made.');
    if (word) more.push(srSaid(word, !!record, false));
    // A setting an earlier run had switched off, whose own undo record
    // lowspec.ps1 could not read at that moment (it had gone with the folder,
    // or would not open), was put back with the rest: it would otherwise have
    // been left switched off with no record TM Toolset could use. Said as what
    // was read ("could no longer read"), with the count only.
    const also = Number.isInteger(raw.also) && raw.also > 0 ? Math.min(raw.also, 512) : 0;
    if (also) more.push((also === 1 ? 'One setting' : also + ' settings') + ' switched off by an earlier run ' + (also === 1 ? 'was' : 'were') + ' put back as well, because TM Toolset could no longer read the undo record for ' + (also === 1 ? 'it' : 'them') + ' on this PC.');
    // An earlier run's own record is still on the PC (read just now): what it holds was left exactly as it was.
    const earlier = !!(fresh && records && records.some((r) => r.state === 'open' && r.id !== record));
    if (earlier) more.push('An undo record from an earlier run is still on this PC: \u201cPut everything back\u201d undoes what that run changed.');
    // The one-a-day setting, as put back found it.
    const fq = freqSaid(rs, !!record);
    if (fq) more.push(fq);
    if (gone) more.push(gone);
    const MORE = more.length ? ' ' + more.join(' ') : '';
    // A setting that is as it was, but for which an empty key TM Toolset made
    // would not be removed: every setting is as it was, yet "nothing is changed"
    // would not be quite true, so it is said (with the count only).
    const keys = Number.isInteger(raw.keys) && raw.keys > 0 ? Math.min(raw.keys, 512) : 0;
    const KEYS = keys ? ' An empty registry key that TM Toolset made for ' + (keys === 1 ? 'one setting' : keys + ' settings') + ' could not be removed. It holds nothing and changes nothing.' : '';
    // "Nothing is changed now" only when that is so: no key left, nothing said
    // of System Restore or the one-a-day setting, no restore point made,
    // nothing of an earlier run put back as well, and no earlier run's changes
    // that may still be in place (with their record, or with it gone; or noted
    // on the stick as not put back, where the PC's records could not be read again).
    const before = notes(s0).length > 0;
    const NOW = keys || word || fq || made || also || earlier || gone || before ? 'so every setting you chose is as it was.' : 'so nothing is changed now.';
    if (!stuck.length) return { ok: false, error: WHY + (back ? 'The ' + (back === 1 ? 'change' : back + ' changes') + ' already made ' + (back === 1 ? 'was' : 'were') + ' put straight back, ' + NOW : 'Nothing had been changed yet, ' + NOW) + KEYS + (keys && record ? ' A record of it was kept: \u201cPut everything back\u201d tries again.' : '') + MORE + ' Check the Windows drive has free space, press Refresh, then choose again.' };
    const these = X.joinAnd(stuck.slice(0, 6)) + (stuck.length > 6 ? ' and ' + (stuck.length - 6) + ' more' : '');
    return { ok: false, error: WHY + 'TM Toolset put the changes straight back, but Windows would not take ' + (stuck.length === 1 ? 'this one' : 'these') + ' back: ' + these + '. ' + (record ? 'A record of ' + (stuck.length === 1 ? 'it' : 'them') + ' was kept: press Refresh, then \u201cPut everything back\u201d to try again.' : 'No record of ' + (stuck.length === 1 ? 'it' : 'them') + ' could be kept, so switch ' + (stuck.length === 1 ? 'it' : 'them') + ' back on by hand in Windows.') + KEYS + MORE };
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
      // Changes made before this that TM Toolset has no note of putting back keep a note of their own.
      if (stillOpen(s)) keepEarlier(s);
      s.applied = { at: t, up: Math.max(0, Math.round(osMod.uptime() * 1000)), record: '', done: 0, refused: 0, already: 0, startup: 0, extras: [], restorePoint: false, restoreAt: null };
      s.after = null; s.noAfter = false; s.back = null;
      if (s.parts) s.parts.after = null;
    });
    if (!saved) return { ok: false, error: 'TM Toolset could not write to the USB stick, so it would not remember this run after the restart. Check the stick is plugged in and not full, then try again.' };
    appliedHere = t;
    dropEffects();
    lastBack = null;
    // (with earlier changes still in place the line is the status line's own: see applyLine)
    const more = earlierSaid(saved);
    // (what the card says of them is what was so now: once the PC says otherwise of their record, the card takes the status line)
    lastApplyMeta = { at: t, record: '', tail: '', earlier: more.join(' '), rp: false, again: undefined };
    lastApply = {
      headline: applyHeadline(0, 0), mark: more.length ? 'warn' : 'ok',
      line: [applyLine(saved.applied, '', '', false, earlierCounts(saved).n > 0)].concat(more).join(' '),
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
  async function noAnswer(kind, s0, restorePoint) {
    const err = kind === 'error';
    // Every record file this PC was known to hold before (read whole or not).
    const before = new Set((records || []).map((r) => r.id).concat(folderSeen ? folderSeen.unread.map((u) => u.id) : []));
    const wholeBefore = folderWhole(folderSeen);
    catalogue = null;
    let fresh = null;
    try { fresh = C.cleanList(await ps.run('list')); } catch { fresh = null; }
    log('apply', 'failed', err ? 'the script stopped with an error' : 'no answer from Windows');
    if (!fresh) {
      return { ok: false, error: (err ? 'The changes stopped with an error, and TM Toolset cannot tell whether any of them were made.' : 'TM Toolset did not hear back from Windows, so it cannot tell whether the changes were made.') + ' Close TM Toolset and open it again from the stick: if anything was changed, Low-spec PC offers \u201cPut everything back\u201d.' };
    }
    tookList(fresh);
    // The PC has been read: where the record list read whole and the new record
    // (if there is one) could be read through the script, that settles the mark.
    await settle();
    changed();
    // An earlier Apply of this run whose record the list just read does not offer.
    const g0 = lostNow(await syncEarlier(), s0);
    const GONE = g0 ? ' ' + g0 : '';
    // "New" and "no new record" are only said where the folder was read whole
    // both times: a record that is there and would not open, or a folder
    // Windows would not list, is not "no record".
    const unreadNew = folderSeen.unread.some((u) => !before.has(u.id));
    if (!wholeBefore || !folderWhole(folderSeen) || unreadNew) {
      return { ok: false, error: (err ? 'The changes stopped with an error' : 'TM Toolset did not hear back from Windows') + ', and TM Toolset could not read the undo records on this PC just now, so it cannot tell whether any of the changes were made. Press Refresh to look again: if an undo record was started and can be read, Low-spec PC offers \u201cPut everything back\u201d.' + GONE };
    }
    const made = records.find((r) => r.state === 'open' && !before.has(r.id));
    if (made) {
      return { ok: false, error: (err ? 'The changes stopped with an error part way, so some of them may have been made.' : 'TM Toolset did not hear back from Windows, so some of the changes may have been made.') + ' The undo record is on this PC. Press Refresh to see what is switched off now, or \u201cPut everything back\u201d to undo it.' + GONE };
    }
    // No new record. That much was read from the PC, and it is said as that,
    // with the rule that makes it matter (no setting is changed before the
    // record is saved) and where to look. "Nothing was changed" is not said:
    // that was not read. Nor was what Windows did about a restore point.
    const RP = restorePoint ? ' Whether a System Restore point was made, or System Restore switched on for one, is not known: look in Control Panel, System, System protection.' : '';
    if (err) return { ok: false, error: 'The changes stopped with an error. TM Toolset looked again: there is no new undo record on this PC, and TM Toolset changes no setting before that record is saved.' + RP + ' Press Refresh to see how each setting is now, then choose again.' + GONE };
    return { ok: false, error: 'TM Toolset did not hear back from Windows. It looked again: there is no new undo record on this PC, and TM Toolset changes no setting before that record is saved.' + RP + ' Press Refresh to see how each setting is now, then choose again.' + GONE };
  }

  async function putBack(args) {
    if (!onlyKeys(args, ['recordId']) || typeof args.recordId !== 'string' || !RECORD_ID.test(args.recordId)) return { ok: false, error: NOT_UNDERSTOOD };
    if (busy || reading.active()) return { ok: false, error: reading.active() ? 'An idle reading is under way. Wait for it to finish, or stop it, then put the changes back.' : BUSY };
    // Only a record main itself has seen on this PC, and only one that is still
    // open: one the PC's list holds as not put back, or the one the stick notes
    // as not put back, unless the PC has said that it is gone or is put back.
    // (The stick's own record is still tried where it is there and did not read
    // when the list was taken, or where the PC has not been asked: lowspec.ps1
    // checks it again, and says what it finds.)
    const s0 = await store.get();
    // (the stick's note of the last Apply, or of an earlier one of this run, as not put back)
    const mine = !!(s0.applied && s0.applied.record === args.recordId && stillOpen(s0)) || earlierOf(s0).some((e) => e.record === args.recordId);
    const st = onPc(args.recordId);
    // (listed: the PC's list read it whole as not put back, and the script, asked for it by name
    // since, would not read it just then. It is still one main itself saw on this PC: tried, as the stick's own is.)
    const listed = !!(records && records.some((r) => r.id === args.recordId && r.state === 'open'));
    const known = st === 'open' || ((mine || listed) && st !== 'gone' && st !== 'back');
    if (!known) {
      // The record the stick notes as not put back, and the PC says it is not there: gone, said as that.
      if (mine && st === 'gone') return { ok: false, error: RECORD_GONE };
      return { ok: false, error: 'That undo record was not found on this PC, or has already been put back. Open Low-spec PC again, then try once more.' };
    }
    busy = 'putback';
    try {
      let raw = null;
      let threw = false;
      // Before the call: the mark that says its outcome is not known yet (the gate).
      // prior: a mark was up already, from a call whose outcome is still not known.
      const prior = await markUnsure('putback');
      calling = true;
      try { raw = await ps.run('putback', { recordId: args.recordId }); } catch { threw = true; } finally { calling = false; }
      if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.rows)) {
        const why = isObj(raw) && typeof raw.why === 'string' ? raw.why : '';
        const err = isObj(raw) && typeof raw.error === 'string' ? raw.error : '';
        // The script's own refusals, made before it writes anything, are full answers: this
        // call's mark comes off (an older one stays until the PC has been read).
        if (!prior && !threw && ((err === 'record' && /^[a-z]{1,16}$/.test(why)) || err === 'mode' || err === 'windows')) await clearUnsure();
        // Refused before anything was written: the script checks the record first.
        // What it said of the record is kept, so the status line says the same from here on.
        if (err === 'record' && /^[a-z]{1,16}$/.test(why)) { told(args.recordId, why); await syncEarlier(); changed(); }
        // The record has gone: what it held, and what is still switched off, is not known.
        if (err === 'record' && why === 'missing') return { ok: false, error: RECORD_GONE };
        if (err === 'record' && why === 'closed') return { ok: false, error: 'That undo record has already been put back, so nothing was changed. Anything switched since then is the customer\u2019s own choice. Press Refresh to see how things are now.' };
        // The file is there and Windows would not open it (or only a spare copy of it is there, and that did not read).
        if (err === 'record' && (why === 'busy' || why === 'spare')) return { ok: false, error: 'TM Toolset could not read the undo record on this PC just now (another program may have it open), so nothing was put back. Wait a moment, then press \u201cPut everything back\u201d again.' };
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
      // Rows left that are still as TM Toolset set them, and can go back another time (their person
      // is signed out, or Windows refused). A row somebody else has changed since is left too, but is
      // no longer a change of TM Toolset's that is "not put back".
      let still = 0;
      // The settings this answer shows the record's Apply had changed (put back now, or left as
      // they are; not one that was already back as it was), for an Apply whose own answer
      // never came (see "adopt" below): how many, and by kind.
      let wasMade = 0;
      let wasStartup = 0;
      const wasExtras = [];
      for (const r of raw.rows.slice(0, 64)) {
        const ref = refOf(r);
        if (!ref) continue;
        const name = C.rowName(ref, '');
        if (r.result !== 'already') {
          wasMade++;
          if (ref.kind !== 'fixed') wasStartup++;
          else if (EXTRAS.includes(ref.id) && !wasExtras.includes(ref.id)) wasExtras.push(ref.id);
        }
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
          if (r.why === 'signed-out' || r.why === 'windows') still++;
          // Part of a setting went back (the rest was changed by someone else, or Windows refused it): that still needs the restart.
          if (Array.isArray(r.parts) && r.parts.includes('back')) partBack++;
        }
      }
      const rs = isObj(raw.restore) ? raw.restore : {};
      // Rows left because their person is signed out, or because Windows refused,
      // can still go back another time: the record on the PC stays open, and so does this one.
      const again = raw.state === 'open';
      const extra = [];
      // System Restore and the one-a-day setting, in the script's own words (what it read): see SR_SAID.
      const sr = typeof rs.systemRestore === 'string' ? srSaid(rs.systemRestore, again, true) : '';
      if (sr) extra.push(sr);
      if (rs.freq === 'failed') extra.push(again ? FREQ_FAILED : FREQ_NO_RECORD);
      if (rs.freq === 'unread') extra.push(again ? FREQ_UNREAD : FREQ_UNREAD_NO_RECORD);
      if (rs.freq === 'left') extra.push(FREQ_LEFT);
      const t = now();
      const at = Number.isInteger(raw.at) ? raw.at * 1000 : null;
      // System Restore was read as off at this put back ("back": switched off again and read as
      // off; "already": read as off before anything was asked). Windows keeps no restore point
      // while it is off, so the stick's note of one goes, whichever Apply it was noted for:
      // from here on no line speaks of a restore point that TM Toolset knows is gone.
      const srOff = rs.systemRestore === 'back' || rs.systemRestore === 'already';
      // adopt: the mark that is up is of an Apply whose answer never came, the stick has no
      // note of this record, and it is the record that Apply made. This answer is then the
      // first full account TM Toolset has of that Apply: the settings it put back, and the
      // ones it left, are the changes that Apply had made. They are noted from it (with what
      // was put back and what was left), so nothing later says "nothing that TM Toolset
      // recorded" while one of them is still in place. That Apply made no other record, so
      // its mark comes off with the same write.
      const adopt = !!prior && prior.what === 'apply' && !notedOf(s0).has(args.recordId) && lostApplys(prior, args.recordId, at !== null ? at : (records ? (records.find((r) => r.id === args.recordId) || {}).at : null));
      const wrote = await store.update((s) => {
        if (adopt && !notedOf(s).has(args.recordId)) {
          if (wasMade > 0) {
            if (stillOpen(s)) keepEarlier(s);
            s.applied = { at: at !== null && at < t ? at : Math.min(prior.at, t - 1), up: null, record: args.recordId, done: wasMade, refused: 0, already: 0, startup: wasStartup, extras: wasExtras, restorePoint: false, restoreAt: null };
            s.after = null; s.noAfter = false;
            if (s.parts) s.parts.after = null;
            notBefore(s, prior);
          }
          s.unsure = null;
        }
        if (s.applied && s.applied.record === args.recordId) s.back = { at: t, back: back.length, left: left.length, still, open: again };
        // Put back whole: TM Toolset's note of an earlier Apply as "not put back" goes. Put back
        // in part: the note keeps the count that is still to put back, so "N changes not put back"
        // stays true (with none, only System Restore or its one-a-day setting keeps the record
        // open, or what was left is somebody else's change now: no change of TM Toolset's is
        // "not put back", and the record is still offered from the PC's own list).
        if (!again || !still) s.earlier = earlierOf(s).filter((e) => e.record !== args.recordId);
        else s.earlier = earlierOf(s).map((e) => (e.record === args.recordId ? Object.assign({}, e, { done: still, of: Math.max(e.of || 0, e.done, still) }) : e));
        if (srOff) {
          if (s.applied) { s.applied.restorePoint = false; s.applied.restoreAt = null; }
          s.earlier = earlierOf(s).map((e) => Object.assign({}, e, { restorePoint: false, restoreAt: null }));
        }
        // The full answer is in: this call's mark comes off with the same write that notes what it said.
        if (!prior) s.unsure = null;
      });
      // (where the stick would not take the note of a lost Apply, its mark stays up for this run of the app)
      if (!prior || (adopt && wrote)) unsureMem = null;
      // An older mark was up (an earlier call's outcome is still not known): this answer
      // settles its own record only. The PC is read again for the rest.
      else if (!adopt) await readPc(args.recordId);
      // The script read the record and worked from it: anything it said of it before is out of date.
      if (toldOf && toldOf.id === args.recordId) toldOf = null;
      if (records && !again) records = records.map((r) => (r.id === args.recordId ? Object.assign({}, r, { state: 'back' }) : r));
      // Earlier Applies of this run that are still not put back: said on this card too.
      // (not the one this card is about: the card has just said what was left of it)
      const moreSaid = earlierSaid(await syncEarlier(), undefined, args.recordId);
      for (const line of moreSaid) extra.push(line);
      catalogue = null;
      dropEffects();
      changed();
      log('putback', 'ok', 'put back ' + back.length + ', left ' + left.length + ', nothing to do ' + nothing.length);
      const job = await jobFacts();
      lastApply = null; lastApplyMeta = null;
      lastBack = {
        mark: left.length || keys || moreSaid.length ? 'warn' : 'ok',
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
    tookList(fresh);
    await syncEarlier();
    // The PC has been read: where the record list read whole and each record the
    // stick notes could be read through the script, that settles the mark, and
    // the stick's counts are rebuilt from what was read.
    const settled = await settle();
    const rec = records.find((r) => r.id === recordId) || null;
    if (rec && rec.state === 'open') {
      changed();
      return { ok: false, error: HEARD + ', so some of the settings may have been put back and some not. The undo record is still on this PC: press \u201cPut everything back\u201d again to finish. Anything already back is left alone.' };
    }
    if (rec) {
      // The record says it was put back. What that came to is not known, so no
      // counts are claimed; the run is marked as put back so no before-and-after is shown for it.
      const t = now();
      if (!settled) await store.update((s) => { if (s.applied && s.applied.record === recordId && !(backSince(s) && s.back.open !== true)) s.back = { at: t, back: 0, left: 0, open: false, unsure: true }; });
      changed();
      return { ok: false, error: HEARD + ', but the undo record on this PC now says it has been put back. TM Toolset did not get the list of what went back, so check it: restart the PC, then press Refresh to see what is switched off now.' };
    }
    changed();
    // "No longer on this PC" only where the PC said so; a record that is there and did not read is said as that.
    if (onPc(recordId) !== 'gone') return { ok: false, error: HEARD + ', and TM Toolset could not read the undo record on this PC just now, so it cannot tell what was put back. Press Refresh to look again; anything still off can be switched on by hand in Windows.' };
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
    // Earlier Applies of this run not put back: how many changes each, when, and whether the PC
    // last said their undo record cannot be used. The result says so wherever it says what was done.
    // lastLost: the last Apply's changes (or what a put back left of them) are not put back, and the PC
    // last said their undo record cannot be used (now, or before TM Toolset was last started).
    const own = noted(s);
    // The gate: while the outcome of the last Apply or put back is not known, the result says that and nothing else.
    // (While the call itself is under way too: a report or a Syncro note made in those minutes
    // would otherwise carry the counts from before it. Only the page's own status waits for the call.)
    const gate = markOf(s);
    const r = buildResult({ before: s.before, after: s.after, noAfter: s.noAfter, applied: s.applied, back: s.back, parts: s.parts, job, facts, band, earlier: earlierCounts(s).list, lastLost: !!(own && lostAs(own.state, own.lost)), unsure: gate });
    r.stage = gate ? 'changes' : stageOf(s);
    r.leaveOut = s.leaveOut;
    r.band = band ? band.band : 'unknown';
    // The customer report takes these lines only when there is something to say and it is not left out.
    r.report.include = !s.leaveOut && (r.report.whatWeDid.length > 0 || r.report.rows.length > 0);
    r.reportToggle = inJobNow
      ? { on: !s.leaveOut, label: s.leaveOut ? 'Left out of the customer report' : 'Goes on the customer report', button: s.leaveOut ? 'Put it on the report' : 'Leave out' }
      : { on: !s.leaveOut, label: s.leaveOut ? 'Not on a report' : 'Ready for the report', button: s.leaveOut ? 'Add to the report' : 'Leave out' };
    r.putBack = offered(s);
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
    // The outcome of the last Apply or put back is not known: a reading taken now could be
    // one taken after changes that TM Toolset has no note of. None is taken until the PC has been read.
    if (markOf(s)) return { ok: false, error: GATE_READING };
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
    // (an Apply or a put back may have been asked for while the above was waited for)
    if (busy) return { ok: false, error: BUSY };
    if (unsureMem) return { ok: false, error: GATE_READING };
    const started = await startNow(args.which, !!(s.applied && s.applied.record));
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
