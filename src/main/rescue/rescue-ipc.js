'use strict';
// IPC for the TM Rescue home (TM Toolset running inside WinPE).
//
//   rescue:context      ()                         { winpe, fake, stick, network, serial, model }
//   rescue:tools        ()                         [{ id, slot, product, url, found }]   no paths
//   rescue:launch       { slot, job }              start a tool from TM-Tools by slot id
//   rescue:openJob      { ticket }                 create or open today's job folder (serial from main)
//   rescue:jobs         ()                         { recent, running, closed } newest first, at most 10;
//                                                  closed: tools that closed since the last call
//                                                  (each handed over once) that need a word
//   rescue:markDone     { id, job }                record a job done (tiles that open a tab)
//   rescue:openFolder   { id }                     Explorer on that job folder only
//   rescue:upload       { id, confirmUnchecked }   comment on the job's ticket (rescue/upload.js)
//   rescue:disks        ()                         the drives strip (rescue/disks.js view)
//   rescue:diskAction   { number, key, action, confirm }  'readonly' | 'allow' (typed phrase);
//                                                  key: the disk's identity from rescue:disks
//   rescue:power        { action, confirmed }      'reboot' | 'shutdown' through wpeutil
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// Rules:
//   - Everything but rescue:context is refused outside TM Rescue (WinPE). A
//     developer can try the screens on any PC with TM_FAKE_RESCUE=1, which is
//     honoured only when the app is NOT packaged; it then uses made-up disks,
//     a made-up serial and a folder in the temp directory, never runs
//     PowerShell to change a disk and never restarts the PC.
//   - The renderer sends ids, slot ids, ticket numbers and disk numbers. Every
//     path is worked out here; none is sent back.
//   - The serial in a job folder name is always the one main read from the PC.
//   - Logs: ticket numbers, slot ids, disk numbers and outcomes. Never a
//     customer name, a path or a label.

const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const slots = require('./slots');
const jobs = require('./jobs');
const disksLogic = require('./disks');
const uploadMod = require('./upload');

const NOT_RESCUE = { ok: false, error: 'This only works inside TM Rescue. Start the PC from the TM stick, then try again.' };
const NO_STICK = { ok: false, error: 'The TM stick was not found. Check it is plugged in, then try again.' };

// Is a developer asking for the made-up Rescue screens? Never in a packaged build.
function fakeMode(env, isPackaged) {
  if (isPackaged) return '';
  const v = String((env && env.TM_FAKE_RESCUE) || '').trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'tmboot') return 'tmboot';
  if (v === 'menu') return 'menu';
  return '';
}

// Is there a network? Any interface with a real IPv4 address (not loopback, not
// 169.254 self-assigned). Nothing is sent anywhere to find out.
function hasNetwork(ifaces) {
  for (const list of Object.values(ifaces || {})) {
    for (const a of list || []) {
      if (!a || a.internal) continue;
      const fam = a.family === 4 ? 'IPv4' : a.family;
      if (fam === 'IPv4' && a.address && !/^169\.254\./.test(a.address) && !/^127\./.test(a.address)) return true;
    }
  }
  return false;
}

// The stick's labels and which kind it is, from context.ps1's drive list.
//   run: the letter TM Toolset runs from; data: the letter with TM-Jobs.
function stickInfo(drives, runLetter, dataLetter) {
  const list = Array.isArray(drives) ? drives : [];
  const byLetter = new Map(list.map((d) => [String(d.letter || '').toUpperCase(), d]));
  const run = byLetter.get(runLetter) || null;
  const data = byLetter.get(dataLetter) || run;
  const label = (d) => String((d && d.label) || '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 32);
  let boot = null;
  // A menu stick: the boot part (TMRESCUE-...) is on the same disk as the data part.
  if (data && Number.isInteger(data.disk) && data.disk >= 0) {
    boot = list.find((d) => d.disk === data.disk && /^TMRESCUE/i.test(label(d))) || null;
  }
  const menu = !!boot && boot !== data;
  return {
    label: label(boot) || label(run) || label(data) || (runLetter ? runLetter + ':' : 'the TM stick'),
    dataLabel: label(data) || label(run) || (dataLetter ? dataLetter + ':' : ''),
    menu,
    letters: [...new Set([runLetter, dataLetter, boot && String(boot.letter || '').toUpperCase()].filter((l) => /^[A-Z]$/.test(l || '')))],
  };
}

// Made-up disks. Disk 0 has the partition layout of a Windows install (EFI,
// MSR, basic data, recovery), as disks.ps1 reports it for an offline disk.
const FAKE_DISKS = [
  { number: 0, key: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', model: 'Samsung PM9A1', bus: 'NVMe', size: 512110190592, offline: true, readOnly: true, boot: false, system: false, letters: [], hasWindows: false, windowsLayout: true },
  { number: 1, key: '1a2b3c4d5e6f708192a3b4c5d6e7f809', model: 'WD Blue SA510', bus: 'USB', size: 1000204886016, offline: true, readOnly: true, boot: false, system: false, letters: [], hasWindows: false, windowsLayout: false },
  { number: 2, key: '2b3c4d5e6f708192a3b4c5d6e7f8091a', model: 'SanDisk Extreme', bus: 'USB', size: 128043712512, offline: false, readOnly: false, boot: true, system: false, letters: ['F'], hasWindows: false, windowsLayout: false },
];

// When a tool started from a tile closes, is its job done?
//   'done'  recorded at once: it closed normally (exit code 0) after running a
//           while (MIN_RUN_MS);
//   'early' it closed straight away (QUICK_MS), so it almost certainly did not
//           run: not recorded, and the technician is told;
//   'ask'   anything else (a non-zero exit code, a short run, or a launcher
//           that hands over to another window): not recorded; the technician
//           is asked "Did the job finish?".
const QUICK_MS = 5000;
const MIN_RUN_MS = 20000;
function closeVerdict(info) {
  const i = info || {};
  if (i.startOnly) return 'ask';
  const ms = Number(i.ms);
  if (!Number.isFinite(ms) || ms < QUICK_MS) return 'early';
  if (i.code === 0 && ms >= MIN_RUN_MS) return 'done';
  return 'ask';
}
const MAX_CLOSED = 20;

function register(ipcMain, deps) {
  const app = deps.app;
  const shell = deps.shell;
  const settings = deps.settings;
  const syncro = deps.syncro;
  const log = typeof deps.tmLog === 'function' ? deps.tmLog : () => {};
  // Scam recovery: while a scam job is open on this PC, Syncro writes are refused (null: go ahead).
  const scamGate = typeof deps.scamGate === 'function' ? deps.scamGate : async () => null;
  const runPs = deps.runPowerShellScript;
  const sys32 = deps.sys32 || ((f) => path.join(process.env.SystemRoot || 'X:\\Windows', 'System32', f));
  const jobsRunning = typeof deps.jobsRunning === 'function' ? deps.jobsRunning : () => false;
  const env = deps.env || process.env;
  const fake = fakeMode(env, !!(app && app.isPackaged));
  const winpe = !!deps.isWinPE || !!fake;
  const startedFrom = deps.startedFrom || require('../stick-autorun').startedFrom;

  let pcCache = null;          // { serial, model, drives } read once
  let pcPromise = null;
  const running = new Map();   // slot id -> { job, id } tools started and still open
  const closed = [];           // tools that closed and need a word: { slot, product, folder, id, job, how }
  let diskListing = null;      // the disks.ps1 list in flight, shared by every caller
  let fakeDisks = FAKE_DISKS.map((d) => Object.assign({}, d, { letters: d.letters.slice() }));
  const busy = new Set();      // job ids with an upload in flight; 'disk' while a disk action runs

  // ---- the PC and its drives ----
  function readPc() {
    if (pcCache) return Promise.resolve(pcCache);
    if (pcPromise) return pcPromise;
    if (fake) {
      const menu = fake === 'menu';
      pcCache = {
        serial: '5CG1234ABC', model: 'HP EliteBook 840 G8',
        drives: menu
          ? [{ letter: 'E', label: 'TMRESCUE-23', disk: 2 }, { letter: 'F', label: 'TMDATA-23', disk: 2 }, { letter: 'X', label: 'Boot', disk: -1 }]
          : [{ letter: 'F', label: 'TMBOOT', disk: 2 }, { letter: 'X', label: 'Boot', disk: -1 }],
      };
      return Promise.resolve(pcCache);
    }
    if (process.platform !== 'win32' || typeof runPs !== 'function') {
      pcCache = { serial: '', model: '', drives: [] };
      return Promise.resolve(pcCache);
    }
    pcPromise = runPs({ scriptPath: path.join(__dirname, 'context.ps1'), timeoutMs: 30000 })
      .then((r) => {
        const j = r && typeof r === 'object' ? r : {};
        pcCache = {
          serial: jobs.cleanText(j.serial, 60),
          model: jobs.cleanText(j.model, 80),
          drives: (Array.isArray(j.drives) ? j.drives : []).filter((d) => d && /^[A-Za-z]$/.test(String(d.letter || ''))).map((d) => ({
            letter: String(d.letter).toUpperCase(), label: jobs.cleanText(String(d.label || ''), 32), disk: Number.isInteger(d.disk) ? d.disk : -1,
          })),
        };
        return pcCache;
      })
      .catch(() => ({ serial: '', model: '', drives: [] }))   // not kept: the next call tries again
      .finally(() => { pcPromise = null; });
    return pcPromise;
  }

  // ---- where the stick is ----
  let fakeRoot = '';
  function fakeRootDir() {
    if (fakeRoot) return fakeRoot;
    const want = String(env.TM_FAKE_RESCUE_ROOT || '').trim();
    fakeRoot = want && path.isAbsolute(want) ? want : path.join(os.tmpdir(), 'tm-fake-rescue');
    try { fs.mkdirSync(path.join(fakeRoot, jobs.JOBS_DIR), { recursive: true }); } catch { /* shown as no stick */ }
    return fakeRoot;
  }

  // { runLetter, root (the data partition: has TM-Jobs or TM-Tools), dataLetter }
  function where() {
    if (typeof deps.where === 'function') return deps.where();   // tests only
    if (fake) return { runLetter: 'F', dataLetter: 'F', root: fakeRootDir() };
    const from = startedFrom(process.env, process.execPath);
    const runLetter = from && from.letter ? String(from.letter).toUpperCase() : '';
    const has = (r, name) => { try { const st = fs.lstatSync(path.join(r, name)); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
    const roots = [];
    if (runLetter) roots.push(runLetter);
    // Inside WinPE the data part may have another letter: look for the marker.
    if (winpe) for (const c of 'CDEFGHIJKLMNOPQRSTUVWYZ') if (c !== runLetter) roots.push(c);
    for (const l of roots) {
      const r = l + ':\\';
      if (has(r, jobs.JOBS_DIR) || (has(r, slots.TOOLS_DIR) && (l === runLetter || fs.existsSync(path.join(r, slots.TOOLS_DIR, slots.MARKER))))) return { runLetter, dataLetter: l, root: r };
    }
    return { runLetter, dataLetter: runLetter, root: runLetter ? runLetter + ':\\' : '' };
  }

  async function context() {
    // Outside TM Rescue the renderer only needs to know that. Nothing is read
    // from the PC, so a normal start never runs context.ps1.
    if (!winpe) return { winpe: false, fake: false };
    const pc = await readPc();
    const w = where();
    const stick = stickInfo(pc.drives, w.runLetter, w.dataLetter);
    const netOff = fake && String(env.TM_FAKE_RESCUE_NET || '').trim() === '0';
    return {
      winpe,
      fake: !!fake,
      stick: { label: stick.label, dataLabel: stick.dataLabel, menu: stick.menu, found: !!w.root },
      network: netOff ? false : hasNetwork(os.networkInterfaces()) || (!!fake && !netOff),
      serial: pc.serial,
      serialName: jobs.cleanSerial(pc.serial),
      model: pc.model,
    };
  }

  // Each channel below is registered by name in its own handle call, so the
  // preload-against-handlers check can see it.
  function guard(channel, fn, opts) {
    return async (_evt, args) => {
      try {
        if (!(opts && opts.always) && !winpe) return NOT_RESCUE;
        return await fn((args && typeof args === 'object' && !Array.isArray(args)) ? args : {});
      } catch (e) {
        log('rescue', channel.replace('rescue:', ''), 'failed', (e && e.code) || '');
        if (e && e.code === 'ELINK') return { ok: false, error: 'There is a link where a TM-Jobs folder should be on the TM stick, so nothing was written. Remove it, then try again.' };
        if (e && (e.code === 'EROFS' || e.code === 'EACCES' || e.code === 'EPERM')) return { ok: false, error: 'The TM stick could not be written to. Check it is not locked or full, then try again.' };
        return { ok: false, error: 'Something went wrong in TM Rescue. Nothing was changed. Try again.' };
      }
    };
  }

  const view = (rec, id) => ({
    id,
    folder: jobs.JOBS_DIR + '\\' + id,
    ticket: rec.ticket,
    serial: rec.serial,
    created: rec.created,
    jobsDone: rec.jobsDone,
    upload: rec.upload,
  });

  ipcMain.handle('rescue:context', guard('rescue:context', async () => ({ ok: true, data: await context() }), { always: true }));

  // Only exes built for this PC's own architecture count (no WoW64 in WinPE).
  // The made-up screens use dummy files, so they skip the check.
  // (deps.machines: tests only, null turns the check off.)
  const machines = deps.machines !== undefined ? deps.machines : fake ? undefined : slots.machinesFor(deps.arch || process.arch);
  const spawnTool = typeof deps.spawnTool === 'function' ? deps.spawnTool : spawn;   // tests only

  ipcMain.handle('rescue:tools', guard('rescue:tools', async () => {
    const w = where();
    const dir = w.root ? await slots.toolsDirOf(w.root) : null;
    return { ok: true, data: { toolsFound: !!dir, tools: await slots.presence(dir, { machines }) } };
  }));

  ipcMain.handle('rescue:openJob', guard('rescue:openJob', async (a) => {
    const ticket = jobs.cleanTicket(a.ticket);
    if (!ticket) return { ok: false, error: 'Type the ticket number (digits only), then try again.' };
    const w = where();
    if (!w.root) return NO_STICK;
    const pc = await readPc();
    const r = await jobs.openJob(w.root, { ticket, serial: pc.serial, model: pc.model });
    if (r.created) log('rescue', 'job folder made', 'ticket #' + ticket, '');
    return { ok: true, data: view(r.record, r.id) };
  }));

  ipcMain.handle('rescue:jobs', guard('rescue:jobs', async () => {
    const w = where();
    if (!w.root) return { ok: true, data: { recent: [], running: [...running.values()].map((x) => ({ id: x.id, job: x.job })), closed: closed.splice(0) } };
    const list = await jobs.listJobs(w.root, jobs.MAX_RECENT);
    return { ok: true, data: { recent: list.map((r) => view(r, r.id)), running: [...running.values()].map((x) => ({ id: x.id, job: x.job })), closed: closed.splice(0) } };
  }));

  ipcMain.handle('rescue:markDone', guard('rescue:markDone', async (a) => {
    const id = typeof a.id === 'string' && jobs.parseId(a.id) ? a.id : '';
    if (!id || !jobs.JOB_KEYS.includes(a.job)) return { ok: false, error: 'That job is not one TM Rescue knows about, so nothing was recorded. Try again.' };
    const w = where();
    if (!w.root) return NO_STICK;
    const rec = await jobs.recordDone(w.root, id, a.job);
    return { ok: true, data: view(rec, id) };
  }));

  // Tiles that start a tool from TM-Tools, and the job each one records.
  const TOOL_JOBS = { emsisoft: 'virus', killdisk: 'wipe', ntpwedit: 'password' };

  ipcMain.handle('rescue:launch', guard('rescue:launch', async (a) => {
    const slot = slots.slotOf(a.slot);
    if (!slot) return { ok: false, error: 'That tool is not one TM Rescue knows about, so nothing was started.' };
    const id = typeof a.job === 'string' && jobs.parseId(a.job) ? a.job : '';
    const w = where();
    if (!w.root) return NO_STICK;
    const toolsDir = await slots.toolsDirOf(w.root);
    const job = TOOL_JOBS[slot.id] || '';
    if (fake) {
      // Made-up screens: check the copy is there, never start it.
      const exe = toolsDir ? await slots.findTool(toolsDir, slot) : null;
      if (!exe) return { ok: false, error: slots.missingText(slot) };
      if (id && job) await jobs.recordDone(w.root, id, job);
      return { ok: true, data: { slot: slot.id, fake: true } };
    }
    if (running.has(slot.id)) return { ok: false, error: slot.product + ' is already open. Switch to it with Alt+Tab.' };
    // Held before the start, so a second press can't start it twice.
    running.set(slot.id, { id, job });
    let r;
    try {
      r = await slots.launch(slot.id, {
        toolsDir,
        spawn: spawnTool,
        machines,
        onExit: (sid, info) => {
          const x = running.get(sid) || {};
          running.delete(sid);
          if (!x.id || !x.job) return;
          const how = closeVerdict(info);
          log('rescue', 'tool closed', sid, how + (info && Number.isInteger(info.code) ? ' code ' + info.code : ''));
          if (how === 'done') { jobs.recordDone(w.root, x.id, x.job).catch(() => {}); return; }
          if (closed.length >= MAX_CLOSED) closed.shift();
          closed.push({ slot: sid, product: slot.product, folder: slots.TOOLS_DIR + '\\' + slot.folders[0], id: x.id, job: x.job, how, startOnly: !!slot.startOnly });
        },
      });
    } catch (e) { running.delete(slot.id); throw e; }
    if (r.ok) log('rescue', 'tool started', slot.id, '');
    else running.delete(slot.id);
    return r;
  }));

  ipcMain.handle('rescue:openFolder', guard('rescue:openFolder', async (a) => {
    const id = typeof a.id === 'string' && jobs.parseId(a.id) ? a.id : '';
    if (!id) return { ok: false, error: 'That job folder is not one TM Rescue listed. Wait for the list to update, then try again.' };
    const w = where();
    const dir = w.root ? await jobs.folderOf(w.root, id) : null;
    if (!dir) return { ok: false, error: 'That job folder was not found on the TM stick. Check the stick is plugged in, then try again.' };
    if (fake) return { ok: true, data: { fake: true } };
    const msg = await shell.openPath(dir);
    return msg ? { ok: false, error: 'Windows could not open the folder: ' + msg } : { ok: true, data: {} };
  }));

  ipcMain.handle('rescue:upload', guard('rescue:upload', async (a) => {
    const scamRefused = await scamGate(); if (scamRefused) return scamRefused;
    const id = typeof a.id === 'string' ? a.id : '';
    const w = where();
    if (!w.root) return NO_STICK;
    if (busy.has(id)) return { ok: false, error: 'That job is still being uploaded. Wait a moment.' };
    busy.add(id);
    try {
      return await uploadMod.upload({ jobs, root: w.root, settings, syncro, log, noSerial: jobs.NO_SERIAL }, { id, confirmUnchecked: a.confirmUnchecked === true });
    } finally { busy.delete(id); }
  }));

  // ---- drives ----
  // One disks.ps1 list at a time: callers that arrive while one runs share it.
  function listDisks() {
    if (fake) return Promise.resolve({ ok: true, disks: fakeDisks.map((d) => Object.assign({}, d, { letters: d.letters.slice() })) });
    if (process.platform !== 'win32' || typeof runPs !== 'function') return Promise.resolve({ ok: false, error: 'The drives can only be listed on Windows.' });
    if (diskListing) return diskListing;
    diskListing = (async () => {
      let r;
      try { r = await runPs({ scriptPath: path.join(__dirname, 'disks.ps1'), scriptArgs: ['-Action', 'list'], timeoutMs: 60000 }); } catch { r = null; }
      const j = r && typeof r === 'object' ? r : {};
      if (!j.ok) {
        if (j.error === 'storage-cmdlets-missing') return { ok: false, error: 'This TM Rescue build has no Storage commands (Get-Disk), so drives cannot be listed here. Add the Storage package to the build.' };
        return { ok: false, error: 'The drives could not be listed. TM Rescue tries again every 20 seconds.' };
      }
      return { ok: true, disks: Array.isArray(j.disks) ? j.disks : [] };
    })().finally(() => { diskListing = null; });
    return diskListing;
  }
  async function protectLetters() {
    const pc = await readPc();
    const w = where();
    return stickInfo(pc.drives, w.runLetter, w.dataLetter).letters;
  }

  ipcMain.handle('rescue:disks', guard('rescue:disks', async () => {
    const l = await listDisks();
    if (!l.ok) return { ok: false, error: l.error };
    const pc = await readPc();
    const w = where();
    const stick = stickInfo(pc.drives, w.runLetter, w.dataLetter);
    return { ok: true, data: { disks: disksLogic.view(l.disks, { protectLetters: stick.letters }), stickLabel: stick.dataLabel, bootLabel: stick.label, menu: stick.menu } };
  }));

  ipcMain.handle('rescue:diskAction', guard('rescue:diskAction', async (a) => {
    if (!deps.isWinPE && !fake) return NOT_RESCUE;
    if (busy.has('disk')) return { ok: false, error: 'TM Rescue is still changing a drive. Wait a moment, then try again.' };
    busy.add('disk');
    try {
      const l = await listDisks();
      if (!l.ok) return { ok: false, error: l.error };
      const letters = await protectLetters();
      const dec = disksLogic.decide(l.disks, { protectLetters: letters }, a.number, a.action, a.confirm, a.key);
      if (!dec.ok) return dec;
      const n = dec.disk.number;
      if (fake) {
        const d = fakeDisks.find((x) => x.number === n);
        if (d) { d.offline = false; d.readOnly = a.action === 'readonly'; if (!d.letters.length) d.letters = [n === 0 ? 'D' : 'E']; }
        return { ok: true, data: { number: n, fake: true } };
      }
      const prot = letters.filter((x) => /^[A-Z]$/.test(x)).join(',');
      let r;
      // -Expect: disks.ps1 checks again that disk n is still this very disk.
      try { r = await runPs({ scriptPath: path.join(__dirname, 'disks.ps1'), scriptArgs: ['-Action', a.action, '-Number', String(n), '-Protect', prot, '-Expect', dec.disk.key], timeoutMs: 90000 }); } catch { r = null; }
      const j = r && typeof r === 'object' ? r : {};
      if (!j.ok) {
        log('rescue', a.action === 'allow' ? 'allow changes' : 'open read-only', 'failed', 'disk ' + n + ' ' + String(j.error || '').slice(0, 30));
        if (j.error === 'protected') return { ok: false, error: 'That disk is the TM stick or the disk TM Rescue started from, so it was left alone.' };
        if (j.error === 'changed') return { ok: false, error: disksLogic.CHANGED };
        return { ok: false, error: 'Windows could not change that drive. The list now shows its state. Check it, then try again.' };
      }
      log('rescue', a.action === 'allow' ? 'allow changes' : 'open read-only', 'ok', 'disk ' + n);
      return { ok: true, data: { number: n } };
    } finally { busy.delete('disk'); }
  }));

  // ---- restart and shut down ----
  ipcMain.handle('rescue:power', guard('rescue:power', async (a) => {
    if (!deps.isWinPE && !fake) return NOT_RESCUE;
    if (a.action !== 'reboot' && a.action !== 'shutdown') return { ok: false, error: 'TM Rescue does not know that action, so nothing was done.' };
    const w = where();
    const pending = w.root ? jobs.notUploaded(await jobs.listJobs(w.root, 50)) : [];
    // A drives list or the PC read running in the background is not a job:
    // let it finish before asking whether one is running.
    await Promise.allSettled([diskListing, pcPromise].filter(Boolean));
    const busyNow = running.size > 0 || jobsRunning();
    if ((pending.length || busyNow) && a.confirmed !== true) {
      return {
        ok: false, needsConfirm: true,
        error: busyNow ? 'A job is still running. Restarting or shutting down now would stop it.' : 'Some job folders are not uploaded to their tickets yet.',
        data: { running: busyNow, pending: pending.map((j) => ({ folder: jobs.JOBS_DIR + '\\' + j.id, ticket: j.ticket, state: j.upload.state, again: !!j.upload.doneAt })) },
      };
    }
    log('rescue', a.action, 'started', pending.length ? pending.length + ' not uploaded' : '');
    if (fake) return { ok: true, data: { fake: true } };
    try {
      const c = spawn(sys32('wpeutil.exe'), [a.action === 'reboot' ? 'reboot' : 'shutdown'], { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
      c.on('error', () => {});
      c.unref();
    } catch {
      return { ok: false, error: 'TM Rescue could not ' + (a.action === 'reboot' ? 'restart' : 'shut down') + ' the PC. Hold the power button instead.' };
    }
    return { ok: true, data: {} };
  }));

  // Start reading the serial straight away inside WinPE, so the home page has it.
  if (winpe) setTimeout(() => { readPc().catch(() => {}); }, 0);

  return { fake: !!fake, winpe };
}

module.exports = { register, fakeMode, hasNetwork, stickInfo, closeVerdict, FAKE_DISKS, QUICK_MS, MIN_RUN_MS };
