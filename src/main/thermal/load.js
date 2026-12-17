'use strict';

// Thermals: the 3-minute load test before and after a clean-out (Group C,
// screens 25-26).
//
// The load is made by the app itself: a contained Electron utility process
// (load-worker.js) keeps every processor core busy at below-normal priority.
// It writes nothing to disk, changes no settings and uses no network. Main
// owns every limit; the renderer can only start it, stop it, and say it is
// still watching:
//   - 180 s hard timer here (the renderer cannot extend it); the worker also
//     exits by itself after 200 s in case main is stuck;
//   - any sensor at or above 95 °C;
//   - Stop now (thermal:loadStop);
//   - going on battery (Electron's powerMonitor, and Win32_Battery in each read);
//   - the tab's heartbeat missing for 15 s (leaving the tab, a reload, a crash);
//   - the window closing, the page crashing, or the app quitting (main.js).
// Main reads thermal.ps1 every 5 s (never two reads at once) and sends each
// reading to the page. Logs say how long it ran and why it stopped, nothing else.

const LIMIT_MS = 180000;
const HOT_C = 95;
const BEAT_MS = 15000;
const READ_MS = 5000;
const PHASES = new Set(['before', 'after']);
const REASONS = new Set(['time', 'heat', 'stop', 'battery', 'away', 'closed', 'error']);

function num(v) { return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 150 ? Math.round(v) : null; }
function arr(v) { return Array.isArray(v) ? v : v == null ? [] : [v]; }
function maxOf(list) { let m = null; for (const v of list) { const n = num(v); if (n != null && (m == null || n > m)) m = n; } return m; }

// The hottest reading of each kind in one thermal.ps1 read.
function readingOf(d) {
  const x = d && typeof d === 'object' ? d : {};
  return {
    cpu: maxOf(arr(x.zones).map((z) => z && z.tempC)),
    gpu: x.gpuSource === 'nvidia-smi' ? maxOf(arr(x.gpus).map((g) => g && g.tempC)) : null,
    drive: num(x.driveMaxC),
    gpuFitted: x.gpuSource === 'nvidia-smi' && arr(x.gpus).length > 0,
    onBattery: x.onBattery === true,
  };
}

// deps: spawn() -> { kill(), onExit(cb) }; read() -> Promise<thermal.ps1 data>;
// onBattery() -> boolean; send(msg); log(text); timers { setTimeout,
// clearTimeout, setInterval, clearInterval }; now() -> ms.
function createRunner(deps) {
  const t = deps.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  const now = deps.now || Date.now;
  let run = null;

  function snapshot(r) {
    return { phase: r.phase, elapsed: Math.min(LIMIT_MS, now() - r.startedAt), limit: LIMIT_MS, last: Object.assign({}, r.last), peak: Object.assign({}, r.peak), hasCpu: r.hasCpu };
  }
  function safeSend(msg) { try { deps.send(msg); } catch { /* the page may be gone */ } }

  function stop(reason) {
    if (!run) return null;
    const r = run;
    run = null;
    const why = REASONS.has(reason) ? reason : 'stop';
    try { t.clearTimeout(r.hard); } catch { /* ignore */ }
    try { t.clearInterval(r.tick); } catch { /* ignore */ }
    try { r.child.kill(); } catch { /* already gone */ }
    const snap = snapshot(r);
    // Only a run that went the full 3 minutes, or was stopped by the heat,
    // gives a "under load" figure: a short run would understate it.
    const result = Object.assign(snap, { state: 'done', reason: why, recorded: (why === 'time' || why === 'heat') && snap.peak.cpu != null });
    try { deps.log('load test ' + Math.round(snap.elapsed / 1000) + ' s, stopped: ' + why); } catch { /* ignore */ }
    safeSend(result);
    return result;
  }

  function absorb(r, data) {
    const x = readingOf(data);
    r.last = { cpu: x.cpu, gpu: x.gpu, drive: x.drive, gpuFitted: x.gpuFitted };
    for (const k of ['cpu', 'gpu', 'drive']) if (x[k] != null && (r.peak[k] == null || x[k] > r.peak[k])) r.peak[k] = x[k];
    if (x.cpu != null) r.hasCpu = true;
    return x;
  }

  function tick(r) {
    if (run !== r) return;
    if (now() - r.lastBeat > BEAT_MS) { stop('away'); return; }
    if (r.reading) return;
    r.reading = true;
    Promise.resolve().then(() => deps.read()).then((data) => {
      if (run !== r) return;
      const x = absorb(r, data);
      if (x.onBattery) { stop('battery'); return; }
      if ([x.cpu, x.gpu, x.drive].some((v) => v != null && v >= HOT_C)) { stop('heat'); return; }
      safeSend(Object.assign(snapshot(r), { state: 'running' }));
    }).catch(() => { /* one missed read is not a reason to stop; the timer still ends it */ })
      .then(() => { r.reading = false; });
  }

  function start(phase) {
    if (!PHASES.has(phase)) return { ok: false, error: 'The load test was not started: it must be the "before" or "after" reading.' };
    if (run) return { ok: false, error: 'A load test is already running. Wait for it to finish, or press Stop now.' };
    let battery = false;
    try { battery = !!deps.onBattery(); } catch { battery = false; }
    if (battery) return { ok: false, code: 'battery', error: 'Plug the charger in first. On battery, a laptop slows itself down, which hides the heat.' };
    let child;
    try { child = deps.spawn(); } catch (e) { return { ok: false, error: 'The load test could not start (' + ((e && e.message) || 'unknown') + '). Restart TM Toolset and try again.' }; }
    const r = { phase, child, startedAt: now(), lastBeat: now(), reading: false, last: {}, peak: { cpu: null, gpu: null, drive: null }, hasCpu: false };
    run = r;
    try { child.onExit(() => { if (run === r) stop('error'); }); } catch { /* ignore */ }
    r.hard = t.setTimeout(() => { if (run === r) stop('time'); }, LIMIT_MS);
    r.tick = t.setInterval(() => tick(r), READ_MS);
    tick(r);
    safeSend(Object.assign(snapshot(r), { state: 'running' }));
    return { ok: true, data: { phase, limit: LIMIT_MS } };
  }

  function beat() { if (run) run.lastBeat = now(); return !!run; }
  function running() { return !!run; }
  return { start, stop, beat, running };
}

// ---- Electron wiring (main.js) ----
let shared = null;
function register(ipcMain, ctx) {
  const path = require('node:path');
  const { utilityProcess, powerMonitor } = require('electron');
  const deps = {
    spawn() {
      const child = utilityProcess.fork(path.join(__dirname, 'load-worker.js'), [], { serviceName: 'TM Toolset load test', stdio: 'ignore' });
      return {
        kill() { try { child.kill(); } catch { /* ignore */ } },
        onExit(cb) { child.on('exit', cb); },
      };
    },
    read: () => ctx.read(),
    onBattery: () => { try { return powerMonitor.isOnBatteryPower(); } catch { return false; } },
    send: (msg) => { const w = ctx.window(); if (w && !w.isDestroyed()) w.webContents.send('thermal:load-progress', msg); },
    log: (text) => { try { ctx.tmLog('thermal', 'load test', text, ''); } catch { /* ignore */ } },
  };
  shared = createRunner(deps);
  try { powerMonitor.on('on-battery', () => { if (shared && shared.running()) shared.stop('battery'); }); } catch { /* ignore */ }
  const wrap = (fn) => async (_e, a) => {
    try { return fn(a || {}); } catch (err) { return { ok: false, error: (err && err.message) || String(err) }; }
  };
  // A boot repair writing a drive's boot files must not be cut off by a
  // thermal trip, so the load test waits for it (main's bootRepairRefusal).
  const refused = () => { try { return typeof ctx.refuse === 'function' ? ctx.refuse() : null; } catch { return null; } };
  ipcMain.handle('thermal:loadStart', wrap((a) => refused() || shared.start(String(a.phase || ''))));
  ipcMain.handle('thermal:loadStop', wrap(() => ({ ok: true, data: { stopped: !!shared.stop('stop') } })));
  ipcMain.handle('thermal:loadBeat', wrap(() => ({ ok: true, data: { running: shared.beat() } })));
}
// The window closed, the page crashed or the app is quitting.
function stopAll(reason) { try { if (shared) shared.stop(reason || 'closed'); } catch { /* ignore */ } }
// Is a load test running now? (A boot repair does not start during one.)
function isRunning() { try { return !!(shared && shared.running()); } catch { return false; } }

module.exports = { createRunner, register, stopAll, isRunning, readingOf, LIMIT_MS, HOT_C, BEAT_MS, READ_MS };
