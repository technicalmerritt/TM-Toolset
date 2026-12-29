'use strict';
// Header monitor: IPC and the wiring into main.
//
//   monitor:getState         ()                    the current state (same shape as a monitor:sample)
//   monitor:setEnabled       { enabled: boolean }  switch the monitor on or off, and remember it
//   monitor:setPanel         { open: boolean }     the page's panel is open or shut
//   monitor:openTaskManager  ()                    start Windows' own Task Manager
//   monitor:sample           (event to the page)   one payload every 2 seconds while it is on
//
// Every handler returns { ok: true, data } or { ok: false, error }.
//
// Rules:
//   - The page sends two booleans and nothing else. Anything else is refused.
//   - Task Manager is started here, from the Windows System32 folder, with no
//     arguments. The page cannot choose what is started.
//   - Nothing is logged: not a reading, not a program name, not the choice.
//   - The saved choice lives in tools.json on the stick as monitor.enabled.
//     Missing means on.
//   - Starting the monitor can never stop or slow the app's start: it begins
//     after the window is on screen, and every step is wrapped.
//
// Main calls register() once, attachWindow() for the window, shutdown() on
// quit, and askSnapshot() when Ask Claude needs the Performance page.

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createEngine } = require('./engine');
const { createReader } = require('./reader');
const { createShared } = require('./session');
const { powershellPath, systemFolder } = require('../ps-runner');

const START_DELAY_MS = 1500;       // after the window is shown
const NOT_UNDERSTOOD = 'That was not understood. Close TM Toolset, open it again, then try once more.';

let engine = null;
let shared = null;                 // the one reader, shared with a reading session (session.js)

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (err) => ({ ok: false, error: (err && err.message) || 'The PC monitor could not do that. Try again.' });

// powershell.exe cannot read a file inside app.asar: use the unpacked copy.
function scriptFile() {
  const p = path.join(__dirname, 'mon-sampler.ps1');
  if (!/app\.asar[\\/]/i.test(p)) return p;
  const u = p.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  try { return fs.existsSync(u) ? u : p; } catch { return p; }
}

function readSaved(cfg) {
  return !(isObj(cfg) && isObj(cfg.monitor) && cfg.monitor.enabled === false);
}

// Task Manager: a fixed file in System32, no arguments.
function openTaskManager(deps) {
  const d = deps || {};
  const platform = d.platform || process.platform;
  if (platform !== 'win32') return Promise.resolve({ ok: false, error: 'Task Manager is part of Windows, so it cannot be opened here.' });
  const dir = (d.systemFolder || systemFolder)();
  const exe = dir ? path.join(dir, 'Taskmgr.exe') : '';
  let there = false;
  try { there = !!exe && (d.existsSync || fs.existsSync)(exe); } catch { there = false; }
  if (!there) return Promise.resolve({ ok: false, error: 'Task Manager was not found on this PC. Press Ctrl+Shift+Esc to open it.' });
  return new Promise((resolve) => {
    let done = false;
    const end = (r) => { if (!done) { done = true; resolve(r); } };
    try {
      const child = (d.spawn || childProcess.spawn)(exe, [], { detached: true, stdio: 'ignore', cwd: dir });
      child.once('error', () => end({ ok: false, error: 'Task Manager could not be opened. Press Ctrl+Shift+Esc to open it.' }));
      child.once('spawn', () => end({ ok: true, data: { opened: true } }));
      if (typeof child.unref === 'function') child.unref();
      const t = setTimeout(() => end({ ok: true, data: { opened: true } }), 1500);
      if (t && typeof t.unref === 'function') t.unref();
    } catch {
      end({ ok: false, error: 'Task Manager could not be opened. Press Ctrl+Shift+Esc to open it.' });
    }
  });
}

// deps: { app, powerMonitor, readConfig, updateConfig, jobsRunning, isWinPE, getWindow,
//         platform, spawn, os, engine (tests) }
function register(ipcMain, deps) {
  const d = deps || {};
  const platform = d.platform || process.platform;
  const rescue = !!d.isWinPE;
  shared = null;
  let eng = d.engine || null;
  if (!eng) {
    let reader = null;
    // The reader is Windows-only, and is not used in TM Rescue.
    if (platform === 'win32' && !rescue) {
      let late = null;
      reader = createReader({
        spawn: d.spawn || childProcess.spawn,
        psPath: powershellPath(),
        scriptPath: scriptFile(),
        cwd: systemFolder() || undefined,
        parentPid: process.pid,
        platform,
        onSample: (s) => { if (late) late.onSample(s); if (shared) shared.fanSample(s); },
        onHardware: (h) => { if (late) late.onHardware(h); },
      });
      shared = createShared(reader);
      eng = createEngine(engineDeps(d, rescue, shared.forEngine));
      late = eng;
    } else {
      eng = createEngine(engineDeps(d, rescue, null));
    }
  }
  engine = eng;
  try { Promise.resolve(eng.init()).catch(() => {}); } catch { /* on by default */ }

  ipcMain.handle('monitor:getState', async () => {
    try { return { ok: true, data: eng.getState() }; } catch (err) { return fail(err); }
  });
  ipcMain.handle('monitor:setEnabled', async (_evt, args) => {
    try {
      if (!isObj(args) || typeof args.enabled !== 'boolean') return { ok: false, error: NOT_UNDERSTOOD };
      return { ok: true, data: await eng.setEnabled(args.enabled) };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle('monitor:setPanel', async (_evt, args) => {
    try {
      if (!isObj(args) || typeof args.open !== 'boolean') return { ok: false, error: NOT_UNDERSTOOD };
      return { ok: true, data: eng.setPanel(args.open) };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle('monitor:openTaskManager', async () => {
    try {
      if (rescue) return { ok: false, error: 'Task Manager is not part of TM Rescue.' };
      return await openTaskManager({ platform, spawn: d.spawn });
    } catch (err) { return fail(err); }
  });
  return api;
}

function engineDeps(d, rescue, reader) {
  return {
    os: d.os,
    app: d.app,
    powerMonitor: d.powerMonitor,
    jobsRunning: d.jobsRunning,
    isWinPE: rescue,
    reader,
    readEnabled: async () => readSaved(await d.readConfig()),
    saveEnabled: async (on) => {
      try {
        await d.updateConfig((cfg) => {
          const cur = isObj(cfg.monitor) ? cfg.monitor : {};
          if (on) { delete cur.enabled; if (Object.keys(cur).length) cfg.monitor = cur; else delete cfg.monitor; }
          else cfg.monitor = Object.assign(cur, { enabled: false });
        });
        return true;
      } catch { return false; }   // a full or write-protected stick: off still applies for this run
    },
    send: (payload) => {
      const w = typeof d.getWindow === 'function' ? d.getWindow() : null;
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('monitor:sample', payload);
    },
  };
}

// The window: start after it is shown, pause while it is minimised or hidden,
// shut the panel when the page is loaded again, stop when it closes.
function attachWindow(win) {
  const eng = engine;
  if (!eng || !win) return;
  const safe = (fn) => (...a) => { try { fn(...a); } catch { /* the monitor never breaks the window */ } };
  const begin = safe(() => {
    eng.setVisible(win.isVisible() && !win.isMinimized());
    const t = setTimeout(() => { Promise.resolve().then(() => eng.start()).catch(() => {}); }, START_DELAY_MS);
    if (t && typeof t.unref === 'function') t.unref();
  });
  if (win.isVisible()) begin(); else win.once('show', begin);
  win.on('minimize', safe(() => eng.setVisible(false)));
  win.on('hide', safe(() => eng.setVisible(false)));
  win.on('restore', safe(() => eng.setVisible(true)));
  // Windows can bring a minimised, maximised window back with 'maximize' and no 'restore'.
  win.on('maximize', safe(() => eng.setVisible(win.isVisible() && !win.isMinimized())));
  win.on('show', safe(() => eng.setVisible(!win.isMinimized())));
  win.on('closed', safe(() => eng.shutdown()));
  win.webContents.on('did-finish-load', safe(() => eng.setPanel(false)));
  win.webContents.on('render-process-gone', safe(() => eng.setPanel(false)));
}

const api = {
  register,
  attachWindow,
  // On quit: the reader is killed and nothing is left running.
  shutdown() { try { if (engine) engine.shutdown(); } catch { /* quitting anyway */ } },
  // Main's own copy of the latest readings for Ask Claude's Performance page, or null.
  askSnapshot() { try { return engine ? engine.askSnapshot() : null; } catch { return null; } },
  // For the Low-spec PC idle reading: use the one reader for a while, whether
  // the monitor is on or off. Returns null where there is no reader (not
  // Windows, TM Rescue). The caller must close() it. See session.js.
  openReading(opts) { try { return shared ? shared.open(opts) : null; } catch { return null; } },
  openTaskManager,
  readSaved,
  scriptFile,
};

module.exports = api;
