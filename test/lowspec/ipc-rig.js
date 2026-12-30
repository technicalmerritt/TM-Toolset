'use strict';
// Low-spec PC: the stand-in for everything around src/main/lowspec/index.js
// (Electron, the stick, the clock, and lowspec.ps1's answers), shared by the
// IPC tests and the sweep tests. Nothing here is a test.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { LS, SID, PLANTED, tmpDir, fakeClock } = require('./helpers');
const lowspec = require(path.join(LS, 'index'));
const { FILE } = require(path.join(LS, 'store'));

const GIB = 1024 ** 3;
const MIN = 60000;
const REC = 'ls-20261229-104500-0a1b';

function rig(over) {
  const o = over || {};
  const clock = o.clock || fakeClock();
  const dir = o.dir || tmpDir();
  const env = Object.assign({
    uptimeSec: 5 * 60, idle: 100000, battery: false, jobs: false, job: null, machine: 'pc-one',
    refuse: [], rpFails: false, edgeBackground: true, listOk: true, record: REC, checkRows: null, sameUser: true, shutdownExit: 0, applyNoAnswer: '', records: [], putback: null, restoreLeftOn: false,
    // refuseWhy: why a refused row was refused. applyRaw: the script's whole answer, in place of the usual one.
    // restoreOn: what Windows says of System Restore (null = it does not say).
    refuseWhy: 'windows', applyRaw: null, restoreOn: true,
    // store: what the script read of the undo folder (lowspec.ps1 Get-LsRecordStore). The usual
    // made-up PC: the folder is there, administrators-only, and every file in it is in "records".
    store: { folder: 'ok', unread: [], more: false },
  }, o.env || {});
  const seen = { events: [], runs: [], plans: [], logs: [], spawned: [], monitorOpen: 0, monitorClosed: 0 };
  let onSample = null;
  const cpuT = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
  const handlers = {};
  const ipcMain = { handle(ch, fn) { if (handlers[ch]) throw new Error('two handlers for ' + ch); handlers[ch] = fn; } };

  const listRaw = () => ({
    ok: true, sid: SID, build: 26100, managed: { domain: false, entra: false, mdm: false },
    fixed: ['widgets', 'feeds', 'edge-bg', 'chrome-bg', 'effects'].map((id) => ({ id, scope: id === 'effects' ? 'user' : 'machine', state: 'on', other: false })),
    apps: [{ app: 'copilot', task: 'CopilotStartupTask', state: 2 }],
    startup: [
      { place: 'urun', name: 'Spotify', label: 'Spotify', exe: 'Spotify.exe', company: 'Spotify AB', on: true, known: true, running: true, procs: 5, wsMB: 310 },
      { place: 'urun', name: 'Steam', label: 'Steam', exe: 'steam.exe', company: 'Valve', on: true, known: true, running: true, procs: 3, wsMB: 180 },
      // A made-up program whose own name carries the customer's name.
      { place: 'urun', name: PLANTED.person + ' Backup', label: PLANTED.person + ' Backup', exe: 'backup.exe', company: 'Acme', on: true, known: true, running: false, procs: 0, wsMB: 0 },
    ],
    browsers: [{ exe: 'msedge', procs: 6, windows: 0, wsMB: 420 }],
    onedrive: { desktop: true, documents: true, pictures: true }, restore: { on: env.restoreOn, freeGB: 200 }, pendingRestart: false, people: 1,
    records: env.records, store: env.store, using: [{ id: 'widgets', procs: 2, mb: 150 }],
  });

  async function runScript({ scriptArgs, onProgress }) {
    const mode = scriptArgs[1];
    const arg = (name) => { const i = scriptArgs.indexOf(name); return i < 0 ? undefined : scriptArgs[i + 1]; };
    seen.runs.push(mode);
    const t = clock.now();
    if (mode === 'facts') {
      return { ok: true, build: 26100, caption: 'Microsoft Windows 11 Home', home: true, memory: { usableBytes: 3.9 * GIB, fittedBytes: 4 * GIB, sticks: [4 * GIB], slots: 2 }, cpu: { name: 'Intel(R) Core(TM) i3-8130U CPU @ 2.20GHz', cores: 2, threads: 4, mhz: 2208 }, drive: { letter: 'C:', kind: 'hdd', sizeBytes: 1000204886016, rpm: 5400, volBytes: 930 * GIB, freeBytes: 716 * GIB }, managed: { domain: false, entra: false, mdm: false }, laptop: true, battery: true };
    }
    if (mode === 'fair') {
      return { ok: true, sid: SID, signInAt: t - (env.uptimeSec * 1000 - MIN), bootAt: t - env.uptimeSec * 1000, bootType: 0, people: 1, browsers: env.edgeBackground ? [{ exe: 'msedge', procs: 6, windows: 0, wsMB: 420 }] : [], startupOn: env.startupOn || 11, startSec: 161, pendingRestart: false, nowAt: t };
    }
    if (mode === 'list') return env.listOk ? listRaw() : { ok: false, error: 'windows' };
    if (mode === 'apply') {
      const plan = JSON.parse(Buffer.from(arg('-PlanB64'), 'base64').toString('utf8'));
      seen.plans.push(plan);
      // (applyOwnSteps: the progress lines are the script's own, all of them: env.applySteps)
      if (!env.applyOwnSteps) onProgress(JSON.stringify({ c: 'record' }));
      // onApply: what becomes of the PC while the script runs (before it answers, or fails to).
      if (typeof env.onApply === 'function') env.onApply(plan, t);
      if (env.applyOwnSteps && env.applyNoAnswer) for (const c of env.applySteps || []) onProgress(JSON.stringify(typeof c === 'string' ? { c } : c));
      // Windows never answers: the script is stopped part way (with or without a record started).
      if (env.applyNoAnswer) { if (env.applyNoAnswer === 'record') env.records = [{ id: env.record, at: Math.floor(t / 1000), state: 'open', rows: 2 }]; if (env.applyNoAnswer === 'blind') env.listOk = false; throw new Error('timed out'); }
      // The script answers, but with an error or a refusal of its own (and may have left a record behind).
      // applySteps: progress lines the script sends before that answer.
      if (env.applyRaw) { for (const c of env.applySteps || []) onProgress(JSON.stringify(typeof c === 'string' ? { c } : c)); return typeof env.applyRaw === 'function' ? env.applyRaw(plan, t) : env.applyRaw; }
      if (plan.restorePoint) {
        onProgress(JSON.stringify({ c: env.restoreOn === true ? 'sr-already' : env.restoreOn === false ? 'sr-on' : 'sr-on-unknown' }));
        if (env.rpFails) { onProgress(JSON.stringify({ c: 'rp-failed' })); return { ok: true, record: null, rows: [], restore: { asked: true, made: false, switchedOn: env.restoreLeftOn }, stopped: 'restore' }; }
        onProgress(JSON.stringify({ c: 'rp-made' }));
      }
      const rows = plan.rows.map((r) => {
        const result = env.refuse.includes(r.id) ? 'refused' : 'done';
        onProgress(JSON.stringify({ c: 'row', id: r.id, r: result }));
        return { id: r.id, result, why: result === 'refused' ? env.refuseWhy : '' };
      });
      const made = rows.some((r) => r.result === 'done');
      // As on a real PC: the record is then on the PC, and the next list reports it.
      if (made) env.records = [{ id: env.record, at: Math.floor(t / 1000), state: 'open', rows: rows.filter((r) => r.result === 'done').length }];
      return { ok: true, record: made ? env.record : null, rows, restore: { asked: plan.restorePoint, made: plan.restorePoint, switchedOn: plan.restorePoint && env.restoreOn !== true, wasOn: plan.restorePoint ? env.restoreOn : null, error: '' }, stopped: '' };
    }
    if (mode === 'check') {
      // checkGate: a promise the answer waits for (Windows is slow to answer the check).
      if (env.checkGate) await env.checkGate;
      // checkRaw: the script's whole answer to the check, in place of the usual one.
      if (env.checkRaw) return typeof env.checkRaw === 'function' ? env.checkRaw(arg('-RecordId'), t) : env.checkRaw;
      return { ok: true, id: arg('-RecordId'), rows: env.checkRows || [
        { kind: 'startup', place: 'urun', name: 'Spotify', scope: 'user', set: true, running: false, label: 'Spotify' },
        { kind: 'startup', place: 'urun', name: 'Steam', scope: 'user', set: true, running: false, label: 'Steam' },
        { kind: 'fixed', id: 'widgets', scope: 'machine', set: true, running: false },
        { kind: 'fixed', id: 'edge-bg', scope: 'machine', set: true, running: true },
      ], sameUser: env.sameUser };
    }
    if (mode === 'attach') { seen.attached = JSON.parse(Buffer.from(arg('-PlanB64'), 'base64').toString('utf8')); return { ok: true }; }
    if (mode === 'putback') {
      if (env.putback) {
        const out = typeof env.putback === 'function' ? env.putback(arg('-RecordId'), t) : env.putback;
        if (out && out.ok && out.state !== 'open') env.records = env.records.map((x) => Object.assign({}, x, { state: 'back' }));
        return out;
      }
      env.records = env.records.map((x) => Object.assign({}, x, { state: 'back' }));
      return { ok: true, id: arg('-RecordId'), at: Math.floor(t / 1000) - 3600, rows: [
        { kind: 'startup', place: 'urun', name: 'Spotify', scope: 'user', result: 'left', why: 'on-again' },
        { kind: 'startup', place: 'urun', name: 'Steam', scope: 'user', result: 'back', why: '' },
        { kind: 'fixed', id: 'widgets', scope: 'machine', result: 'back', why: '', other: false },
        { kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'back', why: '', other: false },
        { kind: 'fixed', id: 'effects', scope: 'user', result: 'already', why: '' },
      ], restore: { freq: 'none', systemRestore: 'none' }, saved: true };
    }
    return null;
  }

  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (ch, payload) => seen.events.push({ ch, payload }) } };
  const api = lowspec.register(ipcMain, Object.assign({
    app: { getVersion: () => '0.97.0', getAppMetrics: () => [{ memory: { workingSetSize: 300 * 1024 } }] },
    powerMonitor: { getSystemIdleTime: () => env.idle, isOnBatteryPower: () => env.battery },
    isWinPE: false, platform: 'win32', runScript, clock,
    getDataDir: () => dir, getMachineId: () => env.machine, getWindow: () => win,
    jobsRunning: () => env.jobs, jobFacts: async () => env.job,
    tmLog: (...a) => seen.logs.push(a),
    monitor: { openReading: (x) => { seen.monitorOpen++; onSample = x.onSample; return { close() { seen.monitorClosed++; onSample = null; }, check() {} }; } },
    // A processor that is 6% busy between any two looks.
    os: { uptime: () => env.uptimeSec, totalmem: () => 3.9 * GIB, freemem: () => (env.freeGB || 0.7) * GIB, cpus: () => { cpuT.user += 6; cpuT.idle += 94; return [{ model: 'x', times: Object.assign({}, cpuT) }]; } },
    systemFolder: () => 'C:\\Windows\\System32', existsSync: () => true,
    spawn: (exe, args, opts) => { seen.spawned.push({ exe, args, opts, saved: fs.existsSync(path.join(dir, FILE)) ? fs.readFileSync(path.join(dir, FILE), 'utf8') : '' }); return { once(ev, fn) { if (ev === 'spawn') setImmediate(fn); if (ev === 'exit' && env.shutdownExit !== null) setImmediate(() => fn(env.shutdownExit)); }, unref() {} }; },
    restartWaitMs: 150,
  }, o.deps || {}));
  const feeder = clock.setInterval(() => { env.idle += 3; env.uptimeSec += 3; if (onSample) onSample({ disks: [{ letters: ['C:'], pct: env.disk || 38 }], procCount: env.procs || 151, rows: [{ exe: 'explorer.exe', cpuPct: 1 }] }); }, 3000);
  const call = (ch, args) => handlers[ch]({}, args);
  const file = () => (fs.existsSync(path.join(dir, FILE)) ? fs.readFileSync(path.join(dir, FILE), 'utf8') : '');
  return { call, handlers, env, seen, clock, dir, api, file, feeder };
}

// Take a reading from start to "done".
async function read(r, which) {
  const res = await r.call('lowspec:startReading', { which });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  await r.clock.advance(12 * MIN);
  await new Promise((f) => setImmediate(f));
  await new Promise((f) => setImmediate(f));
  return res;
}
// The PC restarts: TM Toolset starts again on the same stick.
function restarted(old, envOver) {
  old.clock.clearInterval(old.feeder);
  return rig({ clock: old.clock, dir: old.dir, env: Object.assign({}, old.env, { uptimeSec: 5 * 60, idle: 100000 }, envOver || {}) });
}

module.exports = { rig, read, restarted, GIB, MIN, REC };
