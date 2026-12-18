'use strict';
// IPC for Boot repair (the Boot repair screen, bootrepair-ui.js).
//
//   bootRepair:scan          (none)                 -> installs, each with an opaque key
//   bootRepair:plan          { key, cert, health }  -> the plan (plain words + commands), no changes
//   bootRepair:run           { planId, fresh, health } -> asks in main's own dialog, then repairs
//   bootRepair:formatEsp     { planId, confirm, health } -> typed "FORMAT <disk>" + ticked box in main's dialog
//   bootRepair:check         { planId, health }     -> Check this Windows (bench, reads only): verdict,
//                                                     nine findings, "Try next"; a fresh plan id
//   bootRepair:cancel        (none)                 -> { cancelled } or { tooLate } (or { idle })
//   bootRepair:openBackup    (none)                 -> shows the last backup folder main recorded
//   bootRepair:placeConsole  (none)                 -> puts TM-BootFix.cmd next to TM Toolset.exe
//   bootRepair:loadDrivers   (none)                 -> rescue system only: asks in main's dialog, then
//                                                     loads the storage driver that matches this PC
//                                                     (drvload.ps1); the page then looks again
//   event bootRepair:progress { step, msg, canCancel }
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
  const lastOutcome = new Map();   // identKey -> { next }
  // kind: '' | 'repair' | 'check' | 'drivers' (what busy means, for other screens' refusals)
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

  function send(payload) {
    try { const w = typeof d.getWindow === 'function' ? d.getWindow() : null; if (w && !w.isDestroyed()) w.webContents.send('bootRepair:progress', payload); } catch { /* window gone */ }
  }

  function onLine(job, line) {
    const p = rules.parseProgress(line);
    if (p.marker) {
      if (p.marker === 'letter') { job.letter = p.letter; if (p.vol) job.vol = p.vol; job.removed = false; }
      else if (p.marker === 'letter-removed') job.removed = true;
      else if (p.marker === 'writing') job.writing = true;
      return;   // markers are for main only
    }
    if (job.quiet) return;
    send({ step: p.step, msg: p.msg, canCancel: !job.writing });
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
      const pub = rules.publicCheck(data, plan, { now: now() });
      const lg = rules.checkLog(pub);
      delete pub._log;
      plans.take(planId);
      const fresh = plans.put(plan);
      if (pub.stopped) log('check', 'cancelled', rules.logDetail({ disk: e.diskNumber, ms: now() - t0 }));
      else log('check', 'ok', rules.logDetail(Object.assign({ mode: plan.mode, disk: e.diskNumber, build: (data.versions && data.versions.customer && Number.isInteger(data.versions.customer.build)) ? data.versions.customer.build : e.build }, lg, { ms: now() - t0 })));
      return { ok: true, data: Object.assign({ planId: fresh, expiresAt: new Date(plans.expiresAt(fresh)).toISOString() }, pub) };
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

  ipcMain.handle('bootRepair:cancel', async () => {
    try {
      const job = state.job;
      if (!job) return { ok: true, data: { idle: true } };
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
