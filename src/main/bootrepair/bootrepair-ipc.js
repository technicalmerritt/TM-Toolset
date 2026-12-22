'use strict';
// IPC for Boot repair (the Boot repair screen, bootrepair-ui.js).
//
//   bootRepair:scan          (none)                 -> installs, each with an opaque key
//   bootRepair:plan          { key, cert, health }  -> the plan (plain words + commands), no changes
//   bootRepair:run           { planId, fresh, health } -> asks in main's own dialog, then repairs
//   bootRepair:formatEsp     { planId, confirm, health } -> typed "FORMAT <disk>" + ticked box in main's dialog
//   bootRepair:check         { planId, health }     -> Check this Windows (bench, reads only): verdict,
//                                                     nine findings, "Try next"; a fresh plan id; a
//                                                     check id (10 minutes, single use) for Stage 3
//   bootRepair:repairFiles   { checkId }            -> Repair Windows files (bench; CHANGES the customer's
//                                                     disk): asks in main's own dialog with its own tick,
//                                                     then DISM /RestoreHealth and SFC offline from a
//                                                     matching ISO main picks from the installer library
//   bootRepair:cancel        (none)                 -> { cancelled } or { tooLate } (or { idle }); for a
//                                                     file repair also { afterStep } during DISM
//   bootRepair:openBackup    (none)                 -> shows the last backup folder main recorded
//   bootRepair:placeConsole  (none)                 -> puts TM-BootFix.cmd next to TM Toolset.exe
//   bootRepair:loadDrivers   (none)                 -> rescue system only: asks in main's dialog, then
//                                                     loads the storage driver that matches this PC
//                                                     (drvload.ps1); the page then looks again
//   event bootRepair:progress { step, msg, canCancel }; a file repair adds { stop, mins, pct }
//                             and goes only to the page that asked for it
//
// Every handler returns { ok: true, data } or { ok: false, error[, code, cancelled] }.
//
// health (optional) is Drive Health's reading of the same disk as the page has it:
// { state, pct } only (rules.cleanHint). It can only make the drive health worse
// than the engine's own check, never better (rules.worseHealth).
//
// The page never sends a disk number, letter, GUID or path: only a key from the
// last scan (10 minutes) or a plan id (10 minutes, single use). The engine
// re-detects everything at run time and refuses on any difference.
//
// PowerShell is only ever the RUNNING system's own (see psCheck): in a rescue
// system C: is usually the customer's Windows, and ps-runner's fallback path
// would run the customer's powershell.exe.
//
// Logs say codes, counts, sizes, build and the disk NUMBER only.

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const rules = require('./rules');
const D = require('../bootdrive/drivers');

const ENGINE = path.join(__dirname, 'bootrepair.ps1');
const CONSOLE = path.join(__dirname, 'TM-BootFix.cmd');
const RUN_LIMIT_MS = 15 * 60 * 1000;
const SCAN_LIMIT_MS = 3 * 60 * 1000;
const CLEANUP_LIMIT_MS = 60 * 1000;
// Check this Windows: main's hard cap (the engine stops itself at 3 minutes), the
// time Stop gives the engine to end itself, and the tidy's own limit.
const CHECK_LIMIT_MS = 4 * 60 * 1000;
const STOP_GRACE_MS = 10 * 1000;
const TIDY_LIMIT_MS = 60 * 1000;
// A check refused with one of these proved the disk is not the planned one: the plan dies.
const IDENTITY_CODES = ['changed', 'ambiguous-disk', 'protected-disk', 'esp-type', 'esp-multiple', 'esp-too-big', 'bitlocker-locked'];
const FOLDER = /^\d{4}-\d\d-\d\d_\d{6}$/;
const DRVLOAD = path.join(__dirname, '..', 'bootdrive', 'drvload.ps1');
const DRVLOAD_LIMIT_MS = 2 * 60 * 1000;
// Repair Windows files: main's backstop. The engine stops each tool itself after
// 3 hours (the "Timed out" card); RUN_LIMIT_MS is never used for it.
const FILES_LIMIT_MS = 6.5 * 60 * 60 * 1000;
const FILES_STEPS = ['recheck', 'iso', 'dism', 'sfc', 'tidy'];
// The engine was lost while DISM or SFC may still be running (review A2): how long
// main waits for the tool to end before it frees Boot repair (each tool's own
// limit is 3 hours), how often it looks, and how long it waits after its own time
// limit for the process tree it ended to be gone.
const FILES_LINGER_MS = 4 * 60 * 60 * 1000;
const FILES_LINGER_POLL_MS = 10 * 1000;
const FILES_KILL_WAIT_MS = 60 * 1000;
const ISO_PATH = /^[A-Za-z]:\\[^"*?<>|]*\.[Ii][Ss][Oo]$/;

// ---- Storage drivers on the stick (plan 5) ----
// Only <app drive>:\TM-Tools\Drivers\Storage, then X:\TM-Tools\Drivers\Storage. Other letters are
// never searched: in a rescue system they are the customer's disks.
function driverRoots(appDrive) {
  const out = [];
  const l = String(appDrive || '').toUpperCase();
  if (/^[A-Z]$/.test(l)) out.push(l + ':\\');
  if (!out.includes('X:\\')) out.push('X:\\');
  return out;
}

async function lstatOrNull(p) { try { return await fsp.lstat(p); } catch { return null; } }

// rel (index form, '/') is a plain file under base, every folder on the way a plain
// folder (no links or junctions), and the size the index lists.
async function plainFileUnder(base, rel, sizes) {
  if (!D.safeRel(rel) || !D.absOk(base, rel)) return false;
  const segs = rel.split('/');
  let p = base;
  for (let i = 0; i < segs.length; i++) {
    p = path.join(p, segs[i]);
    const st = await lstatOrNull(p);
    if (!st || st.isSymbolicLink()) return false;
    if (i < segs.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
    if (i === segs.length - 1 && sizes.get(rel.toLowerCase()) !== st.size) return false;
  }
  return true;
}

// One drivers folder, or null. Accepted when the index (4 MB cap) reads and checks out
// and every binding INF and companion it names is a plain file inside the folder.
async function checkDriversFolder(root) {
  let dir = String(root || '');
  if (!dir) return null;
  for (const seg of D.STORAGE_DIR.split('\\')) {
    dir = path.join(dir, seg);
    const st = await lstatOrNull(dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  const r = await D.readIndex(dir);
  if (r.state !== 'ready' || !r.index) return null;
  const bind = r.index.drivers.filter((x) => x.role === 'bind');
  if (!bind.length) return null;
  const sizes = new Map(r.index.files.list.map((x) => [x[0].toLowerCase(), x[1]]));
  for (const x of bind) {
    for (const rel of [...x.companions, x.inf]) {
      if (!(await plainFileUnder(dir, rel, sizes))) return null;
    }
  }
  return { dir, index: r.index, bind };
}

// The first acceptable folder among roots, or null.
async function findStickDrivers(roots) {
  for (const root of roots || []) {
    let r = null;
    try { r = await checkDriversFolder(root); } catch { r = null; }
    if (r) return r;
  }
  return null;
}

// The list drvload.ps1 reads: absolute paths, binding INFs only (never role 'ahci', never ccOnly IDs).
function drvloadList(found) {
  const abs = (rel) => path.join(found.dir, ...rel.split('/'));
  return found.bind.map((x) => ({ inf: abs(x.inf), ids: x.ids.slice(), family: x.family, version: x.version, source: x.source, companions: x.companions.map(abs) }));
}

const fail = (code, extra) => Object.assign({ ok: false, code, error: rules.messageFor(code) }, extra || {});
const checkFail = (code, extra) => Object.assign({ ok: false, code, error: rules.checkMessage(code) }, extra || {});
const count = (v) => (Number.isInteger(v) && v >= 0 && v < 100000 ? v : 0);

function register(ipcMain, deps) {
  const d = deps || {};
  const log = (action, status, detail) => { try { if (typeof d.tmLog === 'function') d.tmLog('bootrepair', action, status, detail); } catch { /* never break on logging */ } };
  const exists = typeof d.exists === 'function' ? d.exists : (p) => { try { return fs.existsSync(p); } catch { return false; } };
  const env = d.env || process.env;
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const keys = rules.makeStore(rules.TTL_MS, now);
  const plans = rules.makeStore(rules.TTL_MS, now);
  // Check records for Repair Windows files: what main learned from a finished check
  // (identity, versions, facts, health, the ISO it chose). 10 minutes, single use.
  const checks = rules.makeStore(rules.TTL_MS, now);
  // identKeys of disks a file repair may have changed this session (the check note's last line).
  const filesRun = new Set();
  const lastOutcome = new Map();   // identKey -> { next }
  // kind: '' | 'repair' | 'check' | 'drivers' | 'files' (what busy means, for other screens' refusals)
  const state = { busy: false, kind: '', job: null, lastBackup: '', scanMode: '', tidied: false };
  const killTree = typeof d.killTree === 'function' ? d.killTree : null;
  const graceMs = Number.isFinite(d.stopGraceMs) ? d.stopGraceMs : STOP_GRACE_MS;

  const unpacked = (p) => p.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  const consolePath = () => unpacked(CONSOLE);
  const win32 = path.win32;

  // Invariant 16: only the running system's own powershell.exe.
  function psCheck() {
    const root = String(env.SystemRoot || env.windir || '');
    if (!/^[A-Za-z]:\\/.test(root)) return false;
    const sd = String(env.SystemDrive || '').toUpperCase();
    if (sd && root.slice(0, 2).toUpperCase() !== sd) return false;
    const full = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (!exists(full)) return false;
    if (typeof d.powershellPath === 'function') {
      let used = '';
      try { used = String(d.powershellPath() || ''); } catch { return false; }
      if (win32.normalize(used).toLowerCase() !== win32.normalize(full).toLowerCase()) return false;
    }
    return true;
  }

  function dataDir() { try { return String(typeof d.getDataDir === 'function' ? d.getDataDir() : ''); } catch { return ''; } }
  function backupRoot() { const dd = dataDir(); return /^[A-Za-z]:\\/.test(dd) ? win32.join(dd, 'boot-repair-backups') : ''; }
  // Main's own check before the engine's: never the rescue system's RAM drive.
  function backupRootOk(root, mode) {
    if (!root) return false;
    const l = root[0].toUpperCase();
    if (l === 'X') return false;
    if (mode === 'rescue' && l === String(env.SystemDrive || '').slice(0, 1).toUpperCase()) return false;
    return true;
  }
  function appLetters() {
    let set = [];
    try { set = [...(typeof d.ownLetters === 'function' ? d.ownLetters() : [])]; } catch { set = []; }
    const r = backupRoot(); if (r) set.push(r[0]);
    return [...new Set(set.map((l) => String(l).toUpperCase()).filter((l) => /^[A-Z]$/.test(l)))].join(',');
  }

  // Where storage drivers may be: the drive TM Toolset runs from, then X:.
  function stickRoots() {
    if (typeof d.driverRoots === 'function') { try { return d.driverRoots(); } catch { return []; } }
    const from = String(env.PORTABLE_EXECUTABLE_DIR || d.execPath || process.execPath || '');
    const m = /^([A-Za-z]):/.exec(from);
    return driverRoots(m ? m[1] : '');
  }

  function send(payload, job) {
    try {
      // A file repair's progress goes only to the page that asked for it.
      const to = job && job.sender;
      if (to) { if (typeof to.isDestroyed !== 'function' || !to.isDestroyed()) to.send('bootRepair:progress', payload); return; }
      const w = typeof d.getWindow === 'function' ? d.getWindow() : null; if (w && !w.isDestroyed()) w.webContents.send('bootRepair:progress', payload);
    } catch { /* window gone */ }
  }

  function onLine(job, line) {
    const p = rules.parseProgress(line);
    if (p.marker) {
      if (p.marker === 'letter') { job.letter = p.letter; if (p.vol) job.vol = p.vol; job.removed = false; }
      else if (p.marker === 'letter-removed') job.removed = true;
      else if (p.marker === 'writing') {
        job.writing = true; job.tool = 'maybe';
        // A Stop that reached the engine just too late to stop it before DISM: the
        // engine still sees it after DISM and skips SFC (review N2).
        if (job.cancelSent) job.stopAsked = true;
      }
      else if (p.marker === 'iso-mounted') job.isoMounted = true;
      else if (p.marker === 'iso-released') job.isoMounted = false;
      else if (p.marker === 'tool') { job.toolPid = p.pid; job.tool = 'running'; }
      else if (p.marker === 'tool-done') { job.toolPid = 0; job.tool = 'none'; }
      return;   // markers are for main only
    }
    if (job.quiet) return;
    if (job.kind === 'files') {
      // Fixed step ids only; the page draws its own words. Never the tools' text.
      if (!FILES_STEPS.includes(p.step)) return;
      if (p.step !== job.stage) { job.stage = p.step; job.at[p.step] = now(); }
      // A tool is about to start: until its process id comes, it may be running.
      if (job.writing && (p.step === 'dism' || p.step === 'sfc') && job.tool !== 'running') job.tool = 'maybe';
      const stop = filesStop(job);
      const still = typeof rules.parseStill === 'function' ? rules.parseStill(p.msg) : null;
      const mins = still && Number.isInteger(still.mins) && still.mins >= 0 ? still.mins : -1;
      const pct = still && Number.isInteger(still.pct) && still.pct >= 0 && still.pct <= 100 ? still.pct : -1;
      send({ step: p.step, msg: '', canCancel: stop === 'now', stop, mins, pct }, job);
      return;
    }
    send({ step: p.step, msg: p.msg, canCancel: !job.writing });
  }

  // What Stop does now for a file repair: 'now' before the disk is changed; 'after-
  // step' once it is being changed, until SFC starts (between #writing and the dism
  // step line the stage is still 'iso': review N2); 'none' during SFC and the tidy-up.
  function filesStop(job) {
    if (!job.writing) return 'now';
    return job.stage === 'dism' || job.stage === 'iso' ? 'after-step' : 'none';
  }

  async function runScript(args, timeoutMs, job) {
    return d.runPowerShellScript({
      scriptPath: ENGINE, scriptArgs: args, timeoutMs,
      onProgress: (line) => onLine(job || { quiet: true }, line),
      onChild: (c) => { if (job) job.child = c; },
    });
  }

  // Invariant 11: a letter left by a killed run is removed only if it still points at the same volume.
  async function cleanup(letter, vol, root) {
    if (!rules.TEMP_LETTER.test(String(letter || '')) || !rules.VOLPATH.test(String(vol || ''))) return { ok: false, removed: false };
    try {
      const args = ['-Mode', 'cleanup', '-Letter', letter, '-VolumeGuid', vol];
      if (root) args.push('-BackupRoot', root);
      const r = await runScript(args, CLEANUP_LIMIT_MS, null);
      log('cleanup', r && r.ok ? 'ok' : 'failed', rules.logDetail({ code: (r && r.code) || '' }));
      return { ok: !!(r && r.ok), removed: !!(r && r.removed) };
    } catch { log('cleanup', 'failed', ''); return { ok: false, removed: false }; }
  }

  function cleanResult(r) {
    const x = r || {};
    const checks = (Array.isArray(x.checks) ? x.checks : []).slice(0, 12).map((c) => ({ id: String((c && c.id) || '').slice(0, 20), ok: !!(c && c.ok), info: !!(c && c.info), text: String((c && c.text) || '').replace(/[^\x20-\x7E]/g, ' ').slice(0, 300) }));
    const warnings = [...new Set((Array.isArray(x.warnings) ? x.warnings : []).filter((w) => rules.WARNINGS[w]))].map((w) => ({ id: w, text: rules.warningText(w) }));
    const b = x.backup && FOLDER.test(String(x.backup.folder || '')) ? { folder: x.backup.folder, files: Number(x.backup.files) || 0, bytes: Number(x.backup.bytes) || 0 } : null;
    return {
      ok: !!x.ok, verified: !!x.verified, code: String(x.code || ''), detail: rules.letterDetail(x.detail), how: rules.letterHow(x.how), recovery: rules.recoveryState(x.recovery), message: x.ok ? (x.verified ? 'The boot files were rebuilt and checked.' : '') : rules.messageFor(x.code, x.detail),
      checks, warnings, backup: b,
      bcdbootExit: Number.isInteger(x.bcdbootExit) ? x.bcdbootExit : null,
      output: String(x.output || '').replace(/[^\x09\x0A\x20-\x7E]/g, ' ').slice(0, 2000),
      next: (Array.isArray(x.next) ? x.next : []).filter((n) => n === 'fresh' || n === 'format'),
      formatted: !!x.formatted,
    };
  }

  // The engine, for a plan main holds. mode: 'run' or 'format'.
  async function runEngine(plan, mode, opts) {
    const root = backupRoot();
    if (!backupRootOk(root, plan.mode)) return fail('backup-on-ram');
    const tmp = d.tmpDir || os.tmpdir();
    const job = { cancelFile: path.join(tmp, 'tm-bootrepair-' + crypto.randomBytes(8).toString('hex') + '.cancel'), writing: false, letter: '', vol: '', removed: true, child: null, quiet: false };
    state.job = job;
    const e = plan.engine;
    let args;
    try { args = rules.engineArgs(e, { mode, fresh: !!(opts && opts.fresh), backupRoot: root, cancelFile: job.cancelFile, appLetters: appLetters() }); }
    catch { state.job = null; return fail('bad-args'); }
    const t0 = now();
    const health = rules.cleanHealth(opts && opts.health ? opts.health : plan.public.health);
    log(mode === 'format' ? 'format start' : 'repair start', '', rules.logDetail({ mode: plan.mode, disk: e.diskNumber, build: e.build, firmware: e.firmware.toLowerCase(), cert: e.cert, fresh: !!(opts && opts.fresh), health: health.state, smart: opts && opts.smart ? opts.smart.state : undefined }));
    let data = null; let err = null;
    try { data = await runScript(args, RUN_LIMIT_MS, job); } catch (x) { err = x; }
    let letterLeft = false;
    if (job.letter && !job.removed) {
      const c = await cleanup(job.letter, job.vol, root);
      letterLeft = !c.ok;
    }
    try { await fsp.unlink(job.cancelFile); } catch { /* never written */ }
    state.job = null;
    if (err || !data || typeof data !== 'object') {
      const code = err && /Timed out/i.test(String(err.message || '')) ? 'timeout' : 'engine-error';
      log(mode === 'format' ? 'format' : 'repair', 'failed', rules.logDetail({ code, disk: e.diskNumber, ms: now() - t0 }));
      return fail(code, letterLeft ? { warning: rules.warningText('letter-left') } : undefined);
    }
    const res = cleanResult(data);
    // The health the start confirmation used, for the ticket note (state and % only).
    res.health = health;
    if (letterLeft) res.warnings.push({ id: 'letter-left', text: rules.warningText('letter-left') });
    if (res.backup) state.lastBackup = win32.join(root, res.backup.folder);
    lastOutcome.set(e.identKey, { next: res.next });
    log(mode === 'format' ? 'format' : 'repair', res.ok && res.verified ? 'ok' : 'failed', rules.logDetail({ mode: plan.mode, code: res.code || '', detail: res.detail || undefined, how: res.how || undefined, recovery: res.recovery || undefined, disk: e.diskNumber, build: e.build, verified: res.verified, files: res.backup ? res.backup.files : 0, bytes: res.backup ? res.backup.bytes : 0, exit: res.bcdbootExit == null ? undefined : res.bcdbootExit, ms: now() - t0 }));
    if (res.code === 'cancelled') return { ok: false, cancelled: true, code: 'cancelled', error: rules.messageFor('cancelled'), data: res };
    if (!res.ok) return { ok: false, code: res.code || 'engine-error', error: res.message, data: res };
    return { ok: true, data: res };
  }

  // A native dialog whose box must be ticked before the button counts.
  async function askChecked(message, detail, okLabel, checkboxLabel) {
    if (!d.dialog || typeof d.dialog.showMessageBox !== 'function') return null;
    const w = typeof d.getWindow === 'function' ? d.getWindow() : null;
    const o = { type: 'warning', buttons: ['Cancel', okLabel], defaultId: 0, cancelId: 0, noLink: true, title: 'TM Toolset', message, detail, checkboxLabel, checkboxChecked: false };
    const r = w ? await d.dialog.showMessageBox(w, o) : await d.dialog.showMessageBox(o);
    return !!(r && r.response === 1 && r.checkboxChecked === true);
  }

  const otherJob = () => { try { return typeof d.otherDiskJob === 'function' && !!d.otherDiskJob(); } catch { return false; } };

  ipcMain.handle('bootRepair:scan', async () => {
    try {
      if (state.busy) return fail('busy');
      if (!psCheck()) return fail('no-powershell', { data: { consolePath: consolePath() } });
      const root = backupRoot();
      const args = ['-Mode', 'scan'];
      const letters = appLetters();
      if (letters) args.push('-AppLetter', letters);
      if (root) args.push('-BackupRoot', root);
      state.busy = true;
      let s;
      try {
        s = await runScript(args, SCAN_LIMIT_MS, { quiet: false, writing: false });
        if (s && s.leftover && s.leftover.letter && !(state.job)) await cleanup(s.leftover.letter, s.leftover.volume, root);
      } finally { state.busy = false; }
      if (!s || s.ok === false) { const code = (s && /^[a-z-]{1,30}$/.test(String(s.code))) ? s.code : 'engine-error'; log('scan', 'failed', rules.logDetail({ code })); return fail(code, { data: { consolePath: consolePath() } }); }
      keys.clear();
      const mode = s.mode === 'rescue' ? 'rescue' : 'bench';
      state.scanMode = mode;
      const envInfo = s.env || {};
      // Once per session, on the bench: clear what a killed check or a closed app
      // left behind (hive copies in the bench PC's temp folder, the two hive mounts).
      if (mode === 'bench' && !state.tidied && !state.job && !otherJob()) {
        state.tidied = true;
        state.busy = true;
        try { await checkTidy(); } finally { state.busy = false; }
      }
      const pub = rules.publicScan(s, (entry) => keys.put({ entry, mode, env: envInfo }));
      // Storage drivers on the stick: looked for only in a rescue system (plan 5).
      pub.storageDrivers = { available: false, count: 0 };
      if (mode === 'rescue') {
        const found = await findStickDrivers(stickRoots());
        if (found) pub.storageDrivers = { available: true, count: found.bind.length };
        else if (!pub.installs.length) pub.hint = (pub.hint ? pub.hint + ' ' : '') + rules.messageFor('drivers-none');
      }
      pub.consolePath = consolePath();
      pub.busy = state.busy;
      pub.backupOk = backupRootOk(root, mode);
      if (!pub.backupOk) pub.backupProblem = rules.messageFor('backup-on-ram');
      log('scan', 'ok', rules.logDetail({ mode, api: String(envInfo.storageApi || ''), installs: pub.installs.length, offered: pub.installs.filter((i) => i.offered).length, protected: pub.protectedCount, skipped: pub.skipped.reduce((n, x) => n + x.count, 0), failing: pub.installs.filter((i) => i.health && i.health.state === 'failing').length }));
      return { ok: true, data: pub };
    } catch (e) {
      log('scan', 'failed', /Timed out/i.test(String(e && e.message)) ? 'code timeout' : 'code engine-error');
      return fail(/Timed out/i.test(String(e && e.message)) ? 'timeout' : 'engine-error');
    }
  });

  ipcMain.handle('bootRepair:plan', async (_evt, a) => {
    try {
      const key = String((a && a.key) || '');
      const cert = String((a && a.cert) || 'auto');
      if (!/^[0-9a-f]{32}$/.test(key) || !['auto', '2011', '2023'].includes(cert)) return fail('bad-args');
      const k = keys.peek(key);
      if (!k) return fail('stale-key');
      if (!k.entry.offered) return fail(k.entry.why && rules.MESSAGES[k.entry.why] ? k.entry.why : 'not-offered');
      const smart = rules.cleanHint(a && a.health);
      const r = rules.buildPlan(k.entry, { cert, mode: k.mode, env: k.env, last: lastOutcome.get(rules.identKey(k.entry.ident)) || null, smart });
      if (!r.ok) return fail(r.code);
      const planId = plans.put(r.plan);
      log('plan', 'ok', rules.logDetail({ mode: k.mode, disk: r.plan.engine.diskNumber, build: r.plan.engine.build, firmware: r.plan.engine.firmware.toLowerCase(), cert: r.plan.engine.cert, health: r.plan.public.health.state, smart: smart ? smart.state : undefined }));
      return { ok: true, data: Object.assign({ planId, expiresAt: new Date(plans.expiresAt(planId)).toISOString() }, r.plan.public) };
    } catch { return fail('engine-error'); }
  });

  ipcMain.handle('bootRepair:run', async (_evt, a) => {
    try {
      const planId = String((a && a.planId) || '');
      const fresh = !!(a && a.fresh);
      if (state.busy) return fail('busy');
      if (otherJob()) return fail('other-job');
      if (!psCheck()) return fail('no-powershell');
      if (!/^[0-9a-f]{32}$/.test(planId)) return fail('no-plan');
      const plan = plans.peek(planId);
      if (!plan) return fail('no-plan');
      if (!plan.options.canRepair) return fail('no-repair');
      if (fresh && !plan.options.canFresh) return fail('no-fresh');
      plans.take(planId);   // single use from here on
      // The latest health: the plan's, made worse by a Drive Health reading that
      // reached the page after the plan was shown.
      const smart = rules.cleanHint(a && a.health);
      const health = rules.worseHealth(plan.public.health, smart);
      state.busy = true; state.kind = 'repair';
      try {
        let yes = false;
        try { yes = typeof d.askDestructive === 'function' && await d.askDestructive(plan.confirm.message, rules.confirmDetail(plan.confirm, health) + (fresh ? '\n\nThe old boot menu is set aside and a fresh one is made.' : ''), fresh ? 'Repair with a fresh boot menu' : 'Repair boot files'); }
        catch { return fail('no-dialog'); }
        if (!yes) { log('repair', 'cancelled', rules.logDetail({ disk: plan.engine.diskNumber })); return { ok: false, cancelled: true, code: 'cancelled', error: rules.messageFor('cancelled') }; }
        // Asked again: another job may have started while the question was on screen.
        if (otherJob()) return fail('other-job');
        return await runEngine(plan, 'run', { fresh, health, smart });
      } finally { state.busy = false; state.kind = ''; }
    } catch { state.busy = false; state.kind = ''; return fail('engine-error'); }
  });

  ipcMain.handle('bootRepair:formatEsp', async (_evt, a) => {
    try {
      const planId = String((a && a.planId) || '');
      const typed = String((a && a.confirm) || '');
      if (state.busy) return fail('busy');
      if (otherJob()) return fail('other-job');
      if (!psCheck()) return fail('no-powershell');
      if (!/^[0-9a-f]{32}$/.test(planId)) return fail('no-plan');
      const plan = plans.peek(planId);
      if (!plan) return fail('no-plan');
      if (!plan.options.canFormat || !plan.formatPhrase) return fail('no-format');
      if (!rules.phraseMatches(typed, plan.formatPhrase)) return { ok: false, code: 'phrase', error: 'Type ' + plan.formatPhrase + ' exactly to confirm formatting the boot partition. Nothing was changed.' };
      plans.take(planId);
      const smart = rules.cleanHint(a && a.health);
      const health = rules.worseHealth(plan.public.health, smart);
      state.busy = true; state.kind = 'repair';
      try {
        let yes = null;
        try {
          yes = await askChecked('Format the boot partition on disk ' + plan.engine.diskNumber + ' and rebuild it?',
            rules.confirmDetail(plan.confirm, health).replace(/\n\nIts current files[\s\S]*$/, '') + '\n\nEverything on this boot partition is erased, then fresh boot files are written from Windows. A copy of anything readable is taken first. Windows itself is not touched.',
            'Format and rebuild', 'I understand everything on this boot partition will be erased');
        } catch { yes = null; }
        if (yes === null) return fail('no-dialog');
        if (!yes) { log('format', 'cancelled', rules.logDetail({ disk: plan.engine.diskNumber })); return { ok: false, cancelled: true, code: 'cancelled', error: rules.messageFor('cancelled') }; }
        if (otherJob()) return fail('other-job');
        return await runEngine(plan, 'format', { health, smart });
      } finally { state.busy = false; state.kind = ''; }
    } catch { state.busy = false; state.kind = ''; return fail('engine-error'); }
  });

  // -Mode checktidy: unloads the check's hive mounts and removes leftover
  // workspaces on this bench PC. Counts only in the log.
  async function checkTidy() {
    const root = backupRoot();
    const args = ['-Mode', 'checktidy'];
    if (root) args.push('-BackupRoot', root);
    try {
      const r = await runScript(args, TIDY_LIMIT_MS, null);
      const ok = !!(r && r.ok === true);
      log('check tidy', ok ? 'ok' : 'failed', rules.logDetail({ hives: count(r && r.hives), folders: count(r && r.folders), left: count(r && r.left) }));
      return ok;
    } catch { log('check tidy', 'failed', ''); return false; }
  }

  // ---- Repair Windows files (Stage 3) ----
  // The installer library, as main's own lookup sees it (main.js: bootContext +
  // bootdrive.listEntries). Never throws; { ok: false } on any failure. Only plain
  // values are kept, and a record whose path is not an .iso file of that name on a
  // drive letter is left out: it could not be used anyway.
  async function libraryList() {
    if (typeof d.libraryEntries !== 'function') return { ok: false };
    try {
      const r = await d.libraryEntries();
      if (!r || r.ok !== true || !Array.isArray(r.list)) return { ok: false };
      const list = [];
      for (const x of r.list.slice(0, 500)) {
        if (!x || typeof x !== 'object') continue;
        const file = typeof x.file === 'string' ? x.file : '';
        const p = typeof x.path === 'string' ? x.path : '';
        if (!/\.iso$/i.test(file) || !ISO_PATH.test(p) || win32.basename(p) !== file || !Number.isSafeInteger(x.size) || x.size <= 0) continue;
        list.push({ file, size: x.size, info: x.info && typeof x.info === 'object' ? x.info : null, verified: x.verified === true, path: p });
      }
      return { ok: true, list };
    } catch { return { ok: false }; }
  }

  // Main's check record: everything Stage 3 needs, from main's plan and the engine's
  // check. health: the worse of the engine's and Drive Health's readings.
  function filesRecord(plan, data, health) {
    const v = data && data.versions && typeof data.versions === 'object' ? data.versions : {};
    const pubWarn = plan.public && Array.isArray(plan.public.warnings) ? plan.public.warnings : [];
    return {
      identKey: plan.engine.identKey, engine: plan.engine, mode: plan.mode, facts: plan.facts,
      bitlocker: pubWarn.some((w) => w && w.id === 'bitlocker-recovery'),
      health: rules.cleanHealth(health).state,
      versions: { bench: rules.cleanVersion(v.bench), customer: rules.cleanVersion(v.customer) },
      gate: ['ok', 'older', 'behind', 'too-old', 'unknown'].includes(String(data && data.gate)) ? String(data.gate) : 'unknown',
      sys: data && data.facts && typeof data.facts === 'object' && typeof rules.cleanFacts === 'function' ? rules.cleanFacts(data.facts) : null,
      stopped: !!(data && data.stopped === true),
      iso: null,
    };
  }

  const keepAwake = () => {
    try { const r = typeof d.keepAwake === 'function' ? d.keepAwake() : null; return typeof r === 'function' ? r : () => {}; } catch { return () => {}; }
  };
  const filesFail = (code, extra) => {
    const x = extra || {};
    return { ok: false, code, error: rules.filesMessage(code, x.rec), checkUsed: !!x.checkUsed, cancelled: !!x.cancelled };
  };
  const minsSince = (t, end) => (Number.isFinite(t) && t > 0 ? Math.max(0, Math.floor(((Number.isFinite(end) ? end : now()) - t) / 60000)) : -1);

  // Check this Windows. Bench only; reads only. The page sends the plan id it
  // has; the plan is peeked, not taken, and only renewed by a check that proved
  // the disk is still the same one (plan 2.10).
  ipcMain.handle('bootRepair:check', async (_evt, a) => {
    let mine = false;
    try {
      const planId = String((a && a.planId) || '');
      if (state.busy) return checkFail('busy');
      if (otherJob()) return checkFail('other-job');
      if (!psCheck()) return checkFail('no-powershell');
      if (!/^[0-9a-f]{32}$/.test(planId)) return checkFail('no-plan');
      const plan = plans.peek(planId);
      if (!plan) return checkFail('no-plan');
      if (plan.mode !== 'bench') return checkFail('check-bench-only');
      const root = backupRoot();
      if (!backupRootOk(root, plan.mode)) return checkFail('backup-on-ram');
      // Drive Health's reading, as for a repair (kept for the log; the check itself
      // runs on a failing drive too: it only reads, and every read is time-limited).
      const health = rules.worseHealth(plan.public.health, rules.cleanHint(a && a.health));
      const e = plan.engine;
      const tmp = d.tmpDir || os.tmpdir();
      const job = { kind: 'check', cancelFile: path.join(tmp, 'tm-wincheck-' + crypto.randomBytes(8).toString('hex') + '.cancel'), writing: false, letter: '', vol: '', removed: true, child: null, quiet: false, done: false, killed: false, graceTimer: null };
      let args;
      try { args = rules.engineArgs(e, { mode: 'check', backupRoot: root, cancelFile: job.cancelFile, appLetters: appLetters() }); }
      catch { return checkFail('bad-args'); }
      state.busy = true; state.kind = 'check'; state.job = job; mine = true;
      const t0 = now();
      log('check start', '', rules.logDetail({ mode: plan.mode, disk: e.diskNumber, build: e.build, health: health.state }));
      let data = null; let err = null;
      try { data = await runScript(args, CHECK_LIMIT_MS, job); } catch (x) { err = x; }
      job.done = true;
      if (job.graceTimer) { clearTimeout(job.graceTimer); job.graceTimer = null; }
      // Never err.message: ps-runner quotes the engine's output in it, which can hold driver names.
      if (err || !data || typeof data !== 'object') {
        await checkTidy();
        if (job.killed) {
          log('check', 'cancelled', rules.logDetail({ disk: e.diskNumber, ms: now() - t0 }));
          return checkFail('cancelled', { cancelled: true });
        }
        const code = err && /Timed out/i.test(String(err.message || '')) ? 'timeout' : 'check-failed';
        log('check', 'failed', rules.logDetail({ code, disk: e.diskNumber, ms: now() - t0 }));
        return checkFail(code);
      }
      if (data.ok !== true) {
        const c0 = String(data.code || '');
        const code = /^[a-z-]{1,30}$/.test(c0) && rules.MESSAGES[c0] && c0 !== 'engine-error' ? c0 : 'check-failed';
        if (IDENTITY_CODES.includes(code)) plans.take(planId);   // a different disk: this plan is dead
        log('check', 'failed', rules.logDetail({ code, disk: e.diskNumber, ms: now() - t0 }));
        return checkFail(code);
      }
      // A read was abandoned and the workspace could not be removed: tidy now
      // that the engine has gone, before answering.
      if (data.left === true) await checkTidy();
      // Repair Windows files: keep what this check learned, in main only, and work
      // out whether the button is offered (design 4.3, 4.4). The page gets a check
      // id and fixed sentences; never the ISO, a path or the facts themselves.
      let checkId = '';
      let av;
      if (rules.HAS_FILE_REPAIR) {
        const rec = filesRecord(plan, data, health);
        av = rules.filesAvailability(rec, await libraryList());
        rec.iso = av.iso ? { file: av.iso.file, size: av.iso.size } : null;
        if (!rec.stopped) checkId = checks.put(rec);
      }
      const pub = rules.publicCheck(data, plan, { now: now(), files: av, repaired: filesRun.has(e.identKey) });
      const lg = rules.checkLog(pub);
      delete pub._log;
      plans.take(planId);
      const fresh = plans.put(plan);
      if (pub.stopped) log('check', 'cancelled', rules.logDetail({ disk: e.diskNumber, ms: now() - t0 }));
      else log('check', 'ok', rules.logDetail(Object.assign({ mode: plan.mode, disk: e.diskNumber, build: (data.versions && data.versions.customer && Number.isInteger(data.versions.customer.build)) ? data.versions.customer.build : e.build }, lg, { ms: now() - t0 })));
      const ids = { planId: fresh, expiresAt: new Date(plans.expiresAt(fresh)).toISOString() };
      if (checkId) ids.checkId = checkId;
      return { ok: true, data: Object.assign(ids, pub) };
    } catch {
      return checkFail('check-failed');
    } finally {
      if (mine) {
        const job = state.job;
        if (job && job.graceTimer) { clearTimeout(job.graceTimer); job.graceTimer = null; }
        if (job) { try { await fsp.unlink(job.cancelFile); } catch { /* never written */ } }
        state.busy = false; state.kind = ''; state.job = null;
      }
    }
  });

  // The engine has gone while DISM or SFC may still be running (review A2).
  // Is that tool still there? By its process id when the engine told main; by
  // name (d.toolsRunning) when it may have started but main never heard its id;
  // otherwise it is taken as still running. Never throws.
  const sleepMs = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t && typeof t.unref === 'function') t.unref(); });
  function pidAlive(pid) {
    if (typeof d.processAlive === 'function') { try { return d.processAlive(pid) !== false; } catch { return true; } }
    try { process.kill(pid, 0); return true; } catch (e) { return !(e && e.code === 'ESRCH'); }
  }
  async function toolAlive(job) {
    if (job.tool === 'running' && Number.isInteger(job.toolPid) && job.toolPid > 0) return pidAlive(job.toolPid);
    if (job.tool !== 'maybe') return false;
    if (typeof d.toolsRunning === 'function') { try { return (await d.toolsRunning()) !== false; } catch { return true; } }
    return true;
  }
  // After main's own time limit: the engine's process tree was ended with taskkill,
  // which ps-runner does not wait for. Wait for it here (bounded) before anything
  // the tools used is taken away.
  async function waitEnded(job) {
    const until = now() + (Number.isFinite(d.killWaitMs) ? d.killWaitMs : FILES_KILL_WAIT_MS);
    const c = job.child;
    if (c && c.exitCode === null && c.signalCode == null && typeof c.once === 'function') {
      await Promise.race([new Promise((r) => c.once('exit', r)), sleepMs(Math.max(0, until - now()))]);
    }
    while (job.tool === 'running' && (await toolAlive(job)) && now() < until) await sleepMs(1000);
  }
  // The engine was lost (main did not end it) while a tool may still be writing
  // to the customer's disk: the ISO stays mounted, the working files stay, and
  // Boot repair stays busy until the tool has gone (or FILES_LINGER_MS). Only then
  // are they released. The run's answer has already gone back to the page.
  function lingerAfterLost(job, release) {
    job.lingering = true;
    const poll = Number.isFinite(d.lingerPollMs) ? d.lingerPollMs : FILES_LINGER_POLL_MS;
    const until = now() + (Number.isFinite(d.lingerMs) ? d.lingerMs : FILES_LINGER_MS);
    log('files', 'waiting', rules.logDetail({ code: 'tool-may-run', stage: job.stage || 'start' }));
    (async () => {
      let gone = false;
      try {
        while (now() < until) {
          if (!(await toolAlive(job))) { gone = true; break; }
          await sleepMs(poll);
        }
        if (gone) {
          if (job.isoMounted && typeof d.dismountIso === 'function') { try { await d.dismountIso(job.iso); job.isoMounted = false; } catch { /* the next scan's tidy and a restart clear it */ } }
          await checkTidy();
        }
      } catch { /* freed below */ }
      finally {
        log('files', gone ? 'tool ended' : 'gave up waiting', '');
        if (release) { try { release(); } catch { /* already released */ } }
        try { await fsp.unlink(job.cancelFile); } catch { /* never written */ }
        if (state.job === job) { state.busy = false; state.kind = ''; state.job = null; }
      }
    })();
  }

  // Repair Windows files (bench; CHANGES the customer's disk). The page sends its
  // check id and nothing else. Main works everything out again from its own check
  // record and a fresh library lookup, asks in its own dialog (its tick is the one
  // that counts, design decision 9), then runs the engine, which checks it all again
  // from the disk itself before it writes. Logs: codes, counts and minutes only.
  ipcMain.handle('bootRepair:repairFiles', async (evt, a) => {
    let mine = false; let taken = false; let rec = null; let job = null; let release = null; let av = null;
    let disk = -1; let t0 = 0;
    // Stop pressed before the engine started (review A1): nothing ran, the check stays usable.
    const stoppedFirst = () => {
      log('files', 'cancelled', rules.logDetail({ disk, stage: 'start' }));
      return { ok: false, cancelled: true, stopped: true, code: 'cancelled', error: rules.messageFor('cancelled'), checkUsed: false };
    };
    try {
      const checkId = String((a && a.checkId) || '');
      if (!rules.HAS_FILE_REPAIR) return filesFail('no-check');
      if (state.busy || state.job) return filesFail('busy');
      if (otherJob()) return filesFail('other-job');
      if (!psCheck()) return filesFail('no-powershell');
      if (!/^[0-9a-f]{32}$/.test(checkId)) return filesFail('no-check');
      rec = checks.peek(checkId);
      if (!rec) return filesFail('no-check');
      disk = rec.engine.diskNumber;
      const root = backupRoot();
      if (!backupRootOk(root, rec.mode)) return filesFail('backup-on-ram');
      // Busy from here, before the first wait, so a second press is refused. The job
      // exists from here too, so a Stop pressed while main is still looking (before
      // its dialog, or just after it) is kept, not lost (review A1).
      state.busy = true; state.kind = 'files'; mine = true;
      const tmp = d.tmpDir || os.tmpdir();
      job = {
        kind: 'files', sender: evt && evt.sender && typeof evt.sender.send === 'function' ? evt.sender : null,
        cancelFile: path.join(tmp, 'tm-winfiles-' + crypto.randomBytes(8).toString('hex') + '.cancel'),
        pre: true, stopPre: false, cancelSent: false,
        writing: false, stage: '', stopAsked: false, at: {}, iso: '', isoMounted: false, tidy: false,
        tool: 'none', toolPid: 0, lingering: false,
        child: null, quiet: false, done: false, letter: '', vol: '', removed: true,
      };
      state.job = job;
      // Availability again (the page's own state is never trusted), and the ISO:
      // the one the check named, still there, the same size, still the best match,
      // and not on the customer's Windows drive.
      const recheck = async () => {
        const x = rules.filesAvailability(rec, await libraryList());
        if (x.code) return { code: x.code };
        if (!rec.iso || !x.iso || x.iso.file !== rec.iso.file || x.iso.size !== rec.iso.size || !ISO_PATH.test(String(x.iso.path || ''))) return { code: 'iso-missing' };
        if (x.iso.path[0].toUpperCase() === String(rec.engine.winLetter || '').toUpperCase()) return { code: 'iso-on-target' };
        return { code: '', av: x };
      };
      let chk = await recheck();
      if (job.stopPre) return stoppedFirst();
      if (chk.code) { log('files', 'failed', rules.logDetail({ code: chk.code, disk })); return filesFail(chk.code, { rec }); }
      const c = rules.filesConfirm(rec);
      let yes = null;
      try { yes = await askChecked(c.message, c.detail, c.ok, c.tick); } catch { yes = null; }
      if (yes === null) { log('files', 'failed', rules.logDetail({ code: 'no-dialog', disk })); return filesFail('no-dialog'); }
      if (!yes) { log('files', 'cancelled', rules.logDetail({ disk })); return { ok: false, cancelled: true, code: 'cancelled', error: rules.messageFor('cancelled'), checkUsed: false }; }
      if (job.stopPre) return stoppedFirst();
      // Asked again: the check may have run out, another job may have started, or the
      // library may have changed while the question was on screen.
      if (!checks.peek(checkId)) return filesFail('no-check');
      if (otherJob()) return filesFail('other-job');
      chk = await recheck();
      if (job.stopPre) return stoppedFirst();
      if (chk.code) { log('files', 'failed', rules.logDetail({ code: chk.code, disk })); return filesFail(chk.code, { rec }); }
      checks.take(checkId); taken = true;   // single use from here on
      av = chk.av;
      job.pre = false; job.iso = av.iso.path;
      let args;
      try { args = rules.engineArgs(rec.engine, { mode: 'repairfiles', isoPath: av.iso.path, backupRoot: root, cancelFile: job.cancelFile, appLetters: appLetters() }); }
      catch { log('files', 'failed', rules.logDetail({ code: 'bad-args', disk })); return filesFail('bad-args', { checkUsed: true }); }
      const cust = rec.versions.customer || {};
      release = keepAwake();
      t0 = now();
      log('files start', '', rules.logDetail({ mode: rec.mode, disk, build: cust.build, iso: av.iso.info.build, level: av.sameLevel === true }));
      let data = null; let err = null;
      job.tidy = true;   // until the engine answers with nothing left behind
      try { data = await runScript(args, FILES_LIMIT_MS, job); } catch (x) { err = x; }
      job.done = true;
      const ms = now() - t0;
      // Never err.message: ps-runner quotes the engine's output in it. Only this test reads it.
      if (err || !data || typeof data !== 'object') {
        const timedOut = !!err && /Timed out/i.test(String(err && err.message));
        if (job.writing) {
          // Killed, timed out or lost after the disk was being changed: a card that
          // says the state is not known, never a refusal that says nothing changed.
          filesRun.add(rec.identKey);
          const ended = job.stage === 'sfc' || job.stage === 'tidy' ? 'sfc' : 'dism';
          const dismMins = job.at.dism ? minsSince(job.at.dism, ended === 'sfc' ? job.at.sfc : now()) : -1;
          const sfcMins = ended === 'sfc' && job.at.sfc ? minsSince(job.at.sfc, job.at.tidy || now()) : -1;
          if (timedOut) {
            // Main's own limit ended the whole tree: wait for that before releasing.
            await waitEnded(job);
          } else if (await toolAlive(job)) {
            // Nobody ended DISM or SFC: it may still be writing to the disk from the
            // ISO and its working files, so neither is touched until it has gone.
            log('files', 'failed', rules.logDetail({ code: 'ended', disk, stage: ended, ms }));
            const keep = release; release = null;
            lingerAfterLost(job, keep);
            return { ok: true, data: rules.publicFiles(null, rec, av, { ended, dismMins, sfcMins, lingering: true }) };
          }
          log('files', 'failed', rules.logDetail({ code: timedOut ? 'timeout' : 'ended', disk, stage: ended, ms }));
          return { ok: true, data: rules.publicFiles(null, rec, av, { ended, dismMins, sfcMins }) };
        }
        const code = timedOut ? 'timeout' : 'files-failed';
        log('files', 'failed', rules.logDetail({ code, disk, ms }));
        return filesFail(code, { checkUsed: true, rec });
      }
      const clean = rules.cleanFilesResult(data);
      if (data.left !== true) job.tidy = false;
      if (!clean.wrote && !job.writing) {
        if (clean.code === 'cancelled') { log('files', 'cancelled', rules.logDetail({ disk, ms })); return filesFail('cancelled', { checkUsed: true, cancelled: true }); }
        const code = clean.code && rules.MESSAGES[clean.code] ? clean.code : 'files-failed';
        log('files', 'failed', rules.logDetail({ code, disk, stage: clean.stage, ms }));
        return filesFail(code, { checkUsed: true, rec });
      }
      filesRun.add(rec.identKey);
      const pub = rules.publicFiles(clean, rec, av);
      const n = (v) => (Number.isInteger(v) && v >= 0 ? v : undefined);
      log('files', clean.ok ? 'ok' : 'failed', rules.logDetail({
        code: clean.code || undefined, disk, stage: clean.stage, dism: clean.dism.outcome, sfc: clean.sfc.outcome,
        found: n(clean.dism.found), fixed: n(clean.dism.fixed), cannot: n(clean.sfc.cannot), repaired: n(clean.sfc.repaired),
        stopped: clean.stopped, mins: (n(clean.dism.mins) || 0) + (n(clean.sfc.mins) || 0), ms,
      }));
      return { ok: true, data: pub };
    } catch {
      // Something in main went wrong after the engine had answered. If the disk was
      // being changed, it still gets a card it can be recorded from (review E2E-8).
      if (job && job.writing) {
        if (rec) filesRun.add(rec.identKey);
        log('files', 'failed', rules.logDetail({ code: 'files-lost', disk }));
        try { return { ok: true, data: rules.publicFiles(null, rec, av, { ended: job.stage === 'sfc' || job.stage === 'tidy' ? 'sfc' : 'dism' }) }; }
        catch { return filesFail('files-lost', { checkUsed: true }); }
      }
      log('files', 'failed', rules.logDetail({ code: 'files-failed', disk }));
      return filesFail('files-failed', { checkUsed: taken });
    } finally {
      if (release) { try { release(); } catch { /* already released */ } release = null; }
      if (job && !job.lingering) {
        // The engine was killed, or could not let go of the ISO: release it here, but
        // only an ISO the engine said it mounted (one that was already open is left).
        if (job.isoMounted && typeof d.dismountIso === 'function') { try { await d.dismountIso(job.iso); job.isoMounted = false; } catch { /* the next scan's tidy and a restart clear it */ } }
        // Its scratch folder (and any hive mount) on this PC: the engine's own tidy.
        if (job.tidy) await checkTidy();
        try { await fsp.unlink(job.cancelFile); } catch { /* never written */ }
      }
      // While a lost engine's tool may still run, Boot repair stays busy (lingerAfterLost frees it).
      if (mine && !(job && job.lingering)) { state.busy = false; state.kind = ''; state.job = null; }
    }
  });

  ipcMain.handle('bootRepair:cancel', async () => {
    try {
      const job = state.job;
      if (!job) return { ok: true, data: { idle: true } };
      if (job.kind === 'files') {
        // Before the disk is changed, Stop stops. During DISM it waits for DISM to end
        // and skips SFC: DISM is never killed part-way. During SFC and the tidy-up it
        // is too late (the page draws its own words for each).
        if (job.lingering) return { ok: true, data: { tooLate: true } };
        if (!job.writing) {
          await fsp.writeFile(job.cancelFile, 'x');
          job.cancelSent = true;
          // Before the engine has started (main is still looking, review A1), main itself stops.
          if (job.pre) job.stopPre = true;
          log('files stop', 'requested', rules.logDetail({ stage: job.stage || 'start' }));
          return { ok: true, data: { cancelled: true } };
        }
        if (filesStop(job) === 'after-step') {
          await fsp.writeFile(job.cancelFile, 'x');
          job.stopAsked = true;
          log('files stop', 'requested', rules.logDetail({ stage: 'dism' }));
          return { ok: true, data: { afterStep: true } };
        }
        return { ok: true, data: { tooLate: true } };
      }
      if (job.kind === 'check') {
        // A check only reads: Stop always works. The engine stops at its next step;
        // if it has not ended STOP_GRACE_MS later, main ends it (the tidy follows).
        await fsp.writeFile(job.cancelFile, 'x');
        log('cancel', 'requested', '');
        if (!job.graceTimer) {
          job.graceTimer = setTimeout(() => {
            job.graceTimer = null;
            if (job.done || !job.child || !killTree) return;
            job.killed = true;
            try { killTree(job.child); } catch { /* already gone */ }
          }, graceMs);
        }
        return { ok: true, data: { cancelled: true } };
      }
      if (job.writing) return { ok: true, data: { tooLate: true, message: 'Too late to stop safely. Wait a few seconds.' } };
      await fsp.writeFile(job.cancelFile, 'x');
      log('cancel', 'requested', '');
      return { ok: true, data: { cancelled: true } };
    } catch { return { ok: false, error: 'The stop request could not be passed on. Wait for the repair to finish.' }; }
  });

  ipcMain.handle('bootRepair:openBackup', async () => {
    try {
      const p = state.lastBackup;
      if (!p || !exists(p)) return { ok: false, error: 'There is no boot partition copy from this session to show.' };
      d.shell.showItemInFolder(p);
      return { ok: true, data: { shown: true } };
    } catch { return { ok: false, error: 'The folder could not be opened.' }; }
  });

  // Load storage drivers and look again (rescue system only, plan 5). Loads only the
  // driver whose INF names one of this PC's PCI IDs exactly, into the running rescue
  // system. Refuses while a Boot drive job or any other disk job runs (S21) and asks
  // first (S12).
  const bootBusy = () => { try { return typeof d.isBootBusy === 'function' && !!d.isBootBusy(); } catch { return true; } };
  async function listFolder() {
    if (typeof d.lockedDir === 'function') { try { return await d.lockedDir(); } catch { /* fall back */ } }
    return fsp.mkdtemp(path.join(d.tmpDir || os.tmpdir(), 'tm-drvload-'));
  }
  ipcMain.handle('bootRepair:loadDrivers', async () => {
    let mine = false;
    let dir = '';
    try {
      if (state.busy || state.job) return fail('busy');
      if (state.scanMode !== 'rescue') return fail('drivers-rescue-only');
      if (bootBusy()) return { ok: false, code: 'busy', error: rules.DRIVERS_BOOT_BUSY };
      // Any other disk job (a backup image, Restore files, a partition change, a script):
      // loading a driver can restart a controller that job is using.
      if (otherJob()) return fail('other-job');
      if (!psCheck()) return fail('no-powershell');
      state.busy = true; state.kind = 'drivers'; mine = true;
      const found = await findStickDrivers(stickRoots());
      if (!found) { log('drivers', 'failed', rules.logDetail({ code: 'drivers-none' })); return fail('drivers-none'); }
      const c = rules.DRIVERS_CONFIRM;
      let yes = false;
      try { yes = typeof d.askDestructive === 'function' && await d.askDestructive(c.message, c.detail, c.button); }
      catch { return fail('no-dialog'); }
      if (!yes) { log('drivers', 'cancelled', ''); return { ok: false, cancelled: true, code: 'cancelled', error: 'Cancelled. Nothing was loaded.' }; }
      // Asked again: a Boot drive job or another disk job may have started while the
      // question was on screen.
      if (bootBusy()) return { ok: false, code: 'busy', error: rules.DRIVERS_BOOT_BUSY };
      if (otherJob()) return fail('other-job');
      dir = await listFolder();
      const listFile = path.join(dir, 'drivers.json');
      await fsp.writeFile(listFile, JSON.stringify(drvloadList(found)), { encoding: 'utf8', flag: 'wx' });
      const t0 = now();
      let raw = null; let timedOut = false;
      try {
        raw = await d.runPowerShellScript({ scriptPath: DRVLOAD, scriptArgs: ['-ListFile', listFile], timeoutMs: DRVLOAD_LIMIT_MS });
      } catch (e) { timedOut = /Timed out/i.test(String(e && e.message)); raw = null; }
      const r = rules.cleanDrvload(raw);
      if (!r.ok) {
        // Never err.message or the script's words: they can hold paths.
        log('drivers', 'failed', rules.logDetail({ code: timedOut ? 'timeout' : r.why, probe: r.probe, ms: now() - t0 }));
        if (r.probe === 'none' && r.why === 'probe-none') return { ok: false, code: 'drivers-failed', probe: 'none', error: rules.DRIVERS_PROBE_NONE };
        return fail('drivers-failed');
      }
      log('drivers', 'ok', rules.logDetail(Object.assign({}, r.log, { ms: now() - t0 })));
      return { ok: true, data: r.data };
    } catch {
      log('drivers', 'failed', rules.logDetail({ code: 'error' }));
      return fail('drivers-failed');
    } finally {
      if (dir) { try { await fsp.rm(dir, { recursive: true, force: true }); } catch { /* removed later by the Boot drive tidy */ } }
      if (mine) { state.busy = false; state.kind = ''; }
    }
  });

  // TM-BootFix.cmd next to TM Toolset.exe, so it is easy to find from a rescue
  // system where the app itself may not start. Written only when it is missing,
  // or when it is TM Toolset's own launcher and out of date: any other file of
  // that name is left alone. The code-only update zip carries the real script
  // inside the app folder; this small launcher points at it.
  // Never through a link: a symbolic link, junction or anything but a plain file
  // of that name is left alone, a new file is created only if nothing is there
  // ('wx'), and an update is written beside it and renamed over it, so a hard
  // link to some other file is never written through either.
  const FOREIGN = 'A different file called TM-BootFix.cmd is already next to TM Toolset.exe, so it was left alone. Rename or remove it, then try again.';
  async function placeLauncher() {
    if (!d.isPackaged) return { ok: false, error: 'This only works from the installed app on the stick, not when TM Toolset is run from its source code.' };
    let tmp = '';
    try {
      const dir = path.dirname(String(d.execPath || process.execPath));
      const target = path.join(dir, 'TM-BootFix.cmd');
      const body = rules.launcherCmd();
      let st = null;
      try { st = await fsp.lstat(target); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; st = null; }
      if (!st) {
        await fsp.writeFile(target, body, { encoding: 'ascii', flag: 'wx' });
      } else {
        if (st.isSymbolicLink() || !st.isFile() || st.size > 64 * 1024) return { ok: false, foreign: true, error: FOREIGN };
        let cur = '';
        try { cur = await fsp.readFile(target, 'utf8'); } catch { cur = ''; }
        if (!cur.includes(rules.LAUNCHER_TAG)) return { ok: false, foreign: true, error: FOREIGN };
        if (cur === body) return { ok: true, data: { path: target, already: true } };
        tmp = path.join(dir, 'TM-BootFix.cmd.' + crypto.randomBytes(6).toString('hex') + '.tmp');
        await fsp.writeFile(tmp, body, { encoding: 'ascii', flag: 'wx' });
        await fsp.rename(tmp, target);
        tmp = '';
      }
      log('console launcher', 'placed', '');
      return { ok: true, data: { path: target, already: false } };
    } catch {
      if (tmp) { try { await fsp.unlink(tmp); } catch { /* not written */ } }
      return { ok: false, error: 'TM-BootFix.cmd could not be written next to TM Toolset.exe. Check the stick is not write-protected.' };
    }
  }

  ipcMain.handle('bootRepair:placeConsole', async () => {
    try { const r = await placeLauncher(); return r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error }; }
    catch { return { ok: false, error: 'TM-BootFix.cmd could not be written next to TM Toolset.exe. Check the stick is not write-protected.' }; }
  });

  return { isBusy: () => state.busy || !!state.job, busyKind: () => state.kind, placeLauncher };
}

module.exports = { register, findStickDrivers, checkDriversFolder, driverRoots, drvloadList };
