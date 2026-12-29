'use strict';
// Low-spec PC: the IPC channels. Shapes, argument checks, the run from the
// before reading to put back, what survives the restart, and what the stick
// and the log are allowed to hold.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, LS, SID, PLANTED, tmpDir, fakeClock } = require('./helpers');
const lowspec = require(path.join(LS, 'index'));
const { createStore, cleanEntry, FILE } = require(path.join(LS, 'store'));
const C = require(path.join(LS, 'catalogue'));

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
    records: env.records, using: [{ id: 'widgets', procs: 2, mb: 150 }],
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
      onProgress(JSON.stringify({ c: 'record' }));
      // Windows never answers: the script is stopped part way (with or without a record started).
      if (env.applyNoAnswer) { if (env.applyNoAnswer === 'record') env.records = [{ id: env.record, at: Math.floor(t / 1000), state: 'open', rows: 2 }]; if (env.applyNoAnswer === 'blind') env.listOk = false; throw new Error('timed out'); }
      // The script answers, but with an error or a refusal of its own (and may have left a record behind).
      // applySteps: progress lines the script sends before that answer.
      if (env.applyRaw) { for (const c of env.applySteps || []) onProgress(JSON.stringify({ c })); return typeof env.applyRaw === 'function' ? env.applyRaw(plan, t) : env.applyRaw; }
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

test('every channel has exactly one handler, each named in the preload, and nothing else is exposed', () => {
  const r = rig();
  assert.deepStrictEqual(Object.keys(r.handlers).sort(), lowspec.CHANNELS.slice().sort());
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.js'), 'utf8');
  const from = preload.indexOf("exposeInMainWorld('lowSpec'");
  assert.ok(from > 0);
  const next = preload.indexOf('contextBridge.exposeInMainWorld(', from);
  const block = preload.slice(from, next < 0 ? undefined : next).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.strictEqual(preload.split("exposeInMainWorld('lowSpec'").length, 2, 'one low-spec block');
  const invoked = [...block.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(invoked.slice().sort(), lowspec.CHANNELS.slice().sort());
  assert.strictEqual(new Set(invoked).size, invoked.length);
  assert.deepStrictEqual([...block.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((m) => m[1]), ['lowspec:event']);
  assert.match(block, /removeListener\('lowspec:event'/);
  // The whole preload: every invoke channel has one handler somewhere in main.
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /lowSpec\.register\(ipcMain,/);
  assert.strictEqual((main.match(/lowSpec\.register\(/g) || []).length, 1);
  assert.match(main, /lowSpec\.shutdown\(\)/);
  // The page cannot name a registry place, a value or a program: only these arguments exist.
  assert.doesNotMatch(block, /path|key|value|exe|command/i);
});

test('status on the sample PC: the band, the reasons, the stage and the steps', async () => {
  const r = rig({ env: { job: { job: 'tuneup', startedAt: 1798539000000, part: '', changes: null, updates: null } } });
  const res = await r.call('lowspec:status');
  assert.strictEqual(res.ok, true);
  const s = res.data;
  assert.deepStrictEqual(Object.keys(s).sort(), ['after', 'applied', 'applyResult', 'available', 'back', 'backResult', 'band', 'before', 'busy', 'detect', 'effects', 'intro', 'leaveOut', 'noAfter', 'reading', 'reason', 'run', 'stage', 'stepper', 'times', 'waiting'].sort());
  assert.deepStrictEqual(s.times, { settleMin: 10, readMin: 3, limitMin: 30 }, 'the minutes the page says are the ones the reading uses');
  assert.strictEqual(s.available, true);
  assert.strictEqual(s.band, 'low');
  assert.strictEqual(s.detect.title, 'This PC is low-spec');
  assert.strictEqual(s.detect.chip, 'Yes (detected)');
  assert.strictEqual(s.detect.pickerLine, 'This PC is low-spec: 4 GB of memory, 2 cores, a hard disk.');
  assert.strictEqual(s.detect.whyLine, 'Low: 4 GB of memory, Windows on a hard disk. Borderline: 2 cores.');
  assert.strictEqual(s.detect.steps, 'added');
  assert.strictEqual(s.detect.stepsApply, true);
  assert.deepStrictEqual(s.detect.parts.map((p) => [p.id, p.tag, p.head]), [['memory', 'Low', '4 GB fitted'], ['drive', 'Low', 'A hard disk'], ['cpu', 'Borderline', '2 cores']]);
  assert.deepStrictEqual(s.detect.scanRows.map((x) => x.text), ['4 GB fitted. 4 GB is Microsoft\u2019s minimum for Windows 11.', 'A hard disk (1 TB, 5,400 rpm), not an SSD.', '2 cores, 4 threads (Intel Core i3-8130U).']);
  assert.strictEqual(s.stage, 'before');
  assert.deepStrictEqual(s.stepper.map((x) => x.label + ':' + x.state), ['Before reading:now', 'Choose changes:todo', 'Restart:todo', 'After reading:todo', 'Result:todo']);
  assert.deepStrictEqual(s.waiting, { restart: false, afterReading: false, putBack: null, restartCard: null });
  assert.deepStrictEqual(s.run, { inJob: true, job: 'tuneup' });
  assert.strictEqual(s.reading, null);
  // The parts are read once, not on every status.
  await r.call('lowspec:status');
  assert.strictEqual(r.seen.runs.filter((m) => m === 'facts').length, 1);
  await r.call('lowspec:status', { fresh: true });
  assert.strictEqual(r.seen.runs.filter((m) => m === 'facts').length, 2);
});

test('TM Rescue: every channel refuses with a plain message, and nothing is run', async () => {
  const r = rig({ deps: { isWinPE: true } });
  const args = { 'lowspec:startReading': { which: 'before' }, 'lowspec:apply': { ids: ['widgets'], restorePoint: false }, 'lowspec:putBack': { recordId: REC }, 'lowspec:finish': { withoutFigures: true }, 'lowspec:setReport': { leaveOut: true } };
  for (const ch of lowspec.CHANNELS) {
    const res = await r.call(ch, args[ch]);
    if (ch === 'lowspec:status') {
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.data.available, false);
      assert.strictEqual(res.data.reason, 'Low-spec PC is not part of TM Rescue. Start Windows on this PC and open TM Toolset there.');
      assert.strictEqual(res.data.band, 'unknown');
      assert.strictEqual(Object.keys(res.data).length, 20, 'the same keys as on a PC it can be used on');
    } else {
      assert.deepStrictEqual(res, { ok: false, error: 'Low-spec PC is not part of TM Rescue. Start Windows on this PC and open TM Toolset there.' }, ch);
    }
  }
  assert.deepStrictEqual(r.seen.runs, []);
  assert.strictEqual(r.seen.spawned.length, 0);
  assert.strictEqual(r.file(), '');
});

test('off Windows the channels refuse too', async () => {
  const handlers = {};
  lowspec.register({ handle: (c, f) => { handlers[c] = f; } }, { platform: 'linux', isWinPE: false, getDataDir: () => tmpDir(), getMachineId: () => 'x' });
  assert.deepStrictEqual(await handlers['lowspec:list']({}), { ok: false, error: 'Low-spec PC needs Windows, so it cannot be used here.' });
  assert.strictEqual((await handlers['lowspec:status']({})).data.available, false);
});

test('every argument is checked: anything unexpected is refused before anything runs', async () => {
  const r = rig();
  await r.call('lowspec:list');
  const before = r.seen.runs.length;
  const bad = {
    'lowspec:status': [{ fresh: 'yes' }, { other: true }, 'x', 7, []],
    'lowspec:startReading': [undefined, {}, { which: 'both' }, { which: 'before', extra: 1 }, 'before', { which: ['before'] }],
    'lowspec:stopReading': [{ now: true }, 'x'],
    'lowspec:list': [{ all: true }, 3],
    'lowspec:apply': [undefined, {}, { ids: ['widgets'] }, { ids: 'widgets', restorePoint: true }, { ids: [], restorePoint: true }, { ids: ['widgets'], restorePoint: 'yes' },
      { ids: ['widgets', 'widgets'], restorePoint: false }, { ids: ['HKLM\\SOFTWARE\\X'], restorePoint: false }, { ids: [{ id: 'widgets' }], restorePoint: false },
      { ids: ['widgets'], restorePoint: false, path: 'HKLM\\SYSTEM' }, { ids: ['widgets'], restorePoint: false, value: 1 }, { ids: new Array(65).fill(0).map((_, i) => 'x' + i), restorePoint: false }, { ids: ['../x'], restorePoint: false }],
    'lowspec:putBack': [undefined, {}, { recordId: '..\\..\\x' }, { recordId: 7 }, { recordId: REC, force: true }, { recordId: 'ls-1' }],
    'lowspec:restartNow': [{ force: true }, 'now'],
    'lowspec:finish': [undefined, {}, { withoutFigures: false }, { withoutFigures: 'yes' }, { withoutFigures: true, x: 1 }],
    'lowspec:setReport': [undefined, {}, { leaveOut: 'yes' }, { leaveOut: true, x: 1 }],
    'lowspec:result': [{ full: true }, 1],
  };
  for (const ch of Object.keys(bad)) {
    for (const a of bad[ch]) {
      const res = await r.call(ch, a);
      assert.deepStrictEqual(res, { ok: false, error: 'That was not understood. Close TM Toolset, open it again, then try once more.' }, ch + ' ' + JSON.stringify(a));
    }
  }
  assert.strictEqual(r.seen.runs.length, before, 'no script ran');
  assert.strictEqual(r.seen.spawned.length, 0);
});

test('apply takes only ids from the list main made for this PC', async () => {
  const r = rig();
  // Before the list has been read.
  let res = await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false });
  assert.match(res.error, /^The list of changes has not been read on this PC yet\./);
  const list = (await r.call('lowspec:list')).data;
  // An id that is well-formed but was never offered here (Windows 10's row, on Windows 11).
  for (const id of ['feeds', 'chrome-bg', 'su-000000000000', 'app-teams', 'defender']) {
    res = await r.call('lowspec:apply', { ids: [id], restorePoint: false });
    assert.strictEqual(res.error, 'The list of changes is out of date. Press Refresh, then choose again.', id);
  }
  assert.strictEqual(r.seen.runs.includes('apply'), false);
  // A real choice: the plan main builds holds only its own targets.
  const ids = list.rows.filter((x) => x.ticked).map((x) => x.id);
  res = await r.call('lowspec:apply', { ids, restorePoint: true });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const plan = r.seen.plans[0];
  assert.deepStrictEqual(Object.keys(plan).sort(), ['app', 'reading', 'restorePoint', 'rows', 'sid', 'v']);
  assert.strictEqual(plan.sid, SID);
  assert.strictEqual(plan.app, '0.97.0');
  for (const row of plan.rows) {
    assert.ok(['fixed', 'startup', 'app'].includes(row.kind));
    assert.ok(Object.keys(row).every((k) => ['kind', 'id', 'place', 'name', 'app', 'task'].includes(k)));
  }
  assert.deepStrictEqual(plan.rows.map((x) => x.id).sort(), ids.slice().sort());
  // The list must be read again before another apply.
  res = await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false });
  assert.match(res.error, /^The list of changes has not been read/);
});

test('the list: rows, groups, the words main supplies, and nothing about where a setting lives', async () => {
  const r = rig();
  const res = await r.call('lowspec:list');
  assert.strictEqual(res.ok, true);
  const l = res.data;
  assert.deepStrictEqual(Object.keys(l).sort(), ['band', 'before', 'blocked', 'counts', 'foot', 'groups', 'leftAlone', 'leftOn', 'notOffered', 'note', 'olderRecords', 'pointers', 'putBack', 'ready', 'restorePoint', 'rows', 'summary', 'title', 'titleNote'].sort());
  assert.deepStrictEqual(l.rows.map((x) => x.name), ['Spotify', 'Steam', PLANTED.person + ' Backup', 'Copilot', 'Widgets', 'Microsoft Edge: staying on when closed', 'See-through windows and animations']);
  assert.strictEqual(l.summary, '6 of 7 are ticked for you: low risk, nothing the customer relies on, and each can be put back. The other 1 needs the customer\u2019s say-so first.');
  assert.deepStrictEqual(l.ready.map((x) => x.id + ':' + x.state), ['power:ok', 'managed:ok', 'restart:ok', 'people:ok']);
  assert.strictEqual(l.blocked, '');
  assert.strictEqual(l.pointers.items[0].tab, 'debloat');
  assert.doesNotMatch(JSON.stringify(l), /HKLM|HKU|Policies|StartupApproved|\.exe/);
  // On battery: the changes are blocked with a plain reason.
  r.env.battery = true;
  const b = (await r.call('lowspec:list')).data;
  assert.match(b.blocked, /^This PC is running on its battery\. Plug in the charger first/);
  assert.strictEqual((await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false })).error, b.blocked);
  // Windows could not be read.
  r.env.listOk = false;
  assert.match((await r.call('lowspec:list')).error, /could not read this PC\u2019s start-up programs and settings/);
});

test('the whole run: before, changes, restart, after, result, put back', async () => {
  const job = { job: 'tuneup', startedAt: 1798539000000, part: '', changes: { debloat: { n: 1, names: ['McAfee LiveSafe'] }, cleanup: { mb: 4403 }, startup: { off: [] } }, updates: { installedSince: 6 } };
  let r = rig({ env: { job } });

  // 1. The before reading.
  await read(r, 'before');
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'changes');
  assert.strictEqual(s.before.badge, 'Fair reading');
  assert.match(s.before.line, /^When it came in \u00b7 read at \d\d:\d\d, \d+ minutes after a restart$/);
  assert.deepStrictEqual(s.before.tiles.map((t) => t.id), ['memory', 'cpu', 'disk', 'procs', 'startup', 'start']);
  assert.strictEqual(s.before.figures.startup, 11);
  assert.strictEqual(r.seen.monitorOpen, 1);
  assert.strictEqual(r.seen.monitorClosed, 1, 'the reader session is closed once the reading is done');
  const readingEvents = r.seen.events.filter((e) => e.payload.type === 'reading');
  assert.ok(readingEvents.length > 100);
  assert.ok(r.seen.events.every((e) => e.ch === 'lowspec:event'));
  assert.deepStrictEqual([...new Set(readingEvents.map((e) => e.payload.reading.stage))], ['checking', 'settling', 'quiet', 'reading', 'done']);
  assert.ok(r.seen.events.some((e) => e.payload.type === 'changed'));

  // 2. The changes. One row is refused by Windows.
  const list = (await r.call('lowspec:list')).data;
  assert.strictEqual(list.before.figures.startup, 11);
  const ids = list.rows.filter((x) => x.ticked).map((x) => x.id);
  r.env.refuse = ['app-copilot'];
  r.seen.events.length = 0;
  const applied = await r.call('lowspec:apply', { ids, restorePoint: true });
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  const a = applied.data;
  assert.strictEqual(a.headline, '5 changes made. 1 could not be made.');
  assert.strictEqual(a.mark, 'warn');
  assert.match(a.line, /^The undo record is saved on this PC, and a System Restore point was made at \d\d:\d\d\.$/);
  assert.deepStrictEqual(a.changed.map((x) => x.name), ['Spotify', 'Steam', 'Widgets', 'Microsoft Edge', 'See-through windows and animations']);
  assert.strictEqual(a.changed[0].text, 'No longer starts with Windows. From the next sign-in.');
  assert.strictEqual(a.notChanged.length, 1);
  assert.strictEqual(a.notChanged[0].name, 'Copilot');
  assert.match(a.notChanged[0].text, /^Windows did not accept this, so nothing was changed and nothing is recorded\. To do it by hand: Settings, Apps, Startup, then switch off Copilot\.$/);
  assert.strictEqual(a.notChanged[0].open, 'startup-apps');
  assert.strictEqual(a.restart.title, 'Restart needed');
  assert.match(a.restart.text, /It finds this job and carries on at \u201cRestart and read again\u201d\./);
  assert.strictEqual(a.saved, true);
  const lines = r.seen.events.filter((e) => e.payload.type === 'apply').map((e) => e.payload.line);
  assert.deepStrictEqual(lines.map((l) => l.text), [
    'Undo record started on this PC, before anything is changed',
    'System Restore is already on here: nothing to switch on',
    'System Restore point made: \u201cTM Toolset: before low-spec changes\u201d',
    'Spotify: start-up switched off. Read back: off',
    'Steam: start-up switched off. Read back: off',
    'Copilot: Windows did not accept this. Nothing changed.',
    'Widgets: switched off for all users. Read back: off',
    'Microsoft Edge: staying on when closed switched off. Read back: off',
    'See-through windows and animations: switched off for this user. Read back: off',
  ]);
  assert.ok(lines.every((l) => /^\d\d:\d\d:\d\d$/.test(l.time)));
  assert.strictEqual(lines[5].state, 'bad');

  // 3. Waiting for the restart. An after reading is refused until then.
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'restart');
  assert.strictEqual(s.waiting.restart, true);
  assert.strictEqual(s.waiting.restartCard.title, 'Restart needed');
  assert.deepStrictEqual(s.waiting.putBack, { id: REC, at: s.applied.at, date: s.waiting.putBack.date, count: 5, state: 'open' });
  assert.strictEqual(s.applied.headline, '5 changes made. 1 could not be made.');
  assert.strictEqual(s.applyResult.changed.length, 5);
  let res = await r.call('lowspec:startReading', { which: 'after' });
  assert.strictEqual(res.error, 'This PC has not been restarted since the changes were made. Restart it first, then take the after reading.');
  res = await r.call('lowspec:startReading', { which: 'before' });
  assert.match(res.error, /^Changes have already been made on this PC, so a new reading would not be a before reading\./);

  // "Restart now": the state is on the stick first, then Windows' own tool with fixed arguments.
  res = await r.call('lowspec:restartNow');
  assert.deepStrictEqual(res, { ok: true, data: { restarting: true, inSeconds: 5 } });
  assert.strictEqual(r.seen.spawned.length, 1);
  const sp = r.seen.spawned[0];
  assert.strictEqual(sp.exe, path.join('C:\\Windows\\System32', 'shutdown.exe'));
  assert.deepStrictEqual(sp.args, ['/r', '/t', '5']);
  assert.strictEqual(sp.opts.windowsHide, true);
  assert.match(sp.saved, /"applied":\{/, 'the run was saved before the restart was asked for');

  // 4. After the restart, on the same stick: it knows where it was.
  await r.clock.advance(10 * MIN);
  r = restarted(r, { startupOn: 8, disk: 14, procs: 121 });
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  assert.strictEqual(s.waiting.afterReading, true);
  assert.strictEqual(s.before.figures.startup, 11, 'the before reading survived the restart');
  assert.strictEqual(s.applied.done, 5);
  assert.strictEqual(s.applyResult, null, 'the names of what was changed are not kept on the stick');
  await new Promise((f) => setImmediate(f));
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.effects.title, 'Did the changes take effect?');
  assert.deepStrictEqual(s.effects.checks, [
    { state: 'ok', text: 'Spotify and Steam did not start' },
    { state: 'ok', text: 'Widgets is not running' },
    { state: 'bad', text: 'Edge is still running in the background' },
  ]);
  await read(r, 'after');
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'result');
  assert.match(s.after.line, /^Now \u00b7 read at/);
  assert.deepStrictEqual(Object.keys(r.seen.attached).sort(), ['at', 'cpuPct', 'diskPct', 'memTotalGB', 'memUsedGB', 'procs', 'startSec', 'startup'], 'the after reading goes into the record on the PC, figures only');

  // 5. The result.
  res = await r.call('lowspec:result');
  assert.strictEqual(res.ok, true);
  const out = res.data;
  assert.deepStrictEqual(Object.keys(out).sort(), ['advice', 'band', 'between', 'columns', 'counts', 'fair', 'headline', 'leaveOut', 'leftOut', 'mark', 'method', 'putBack', 'report', 'reportToggle', 'rows', 'same', 'stage', 'sub', 'syncroNote'].sort());
  assert.strictEqual(out.fair, true);
  assert.match(out.headline, /^Since it came in \(the whole tune-up\): 3 fewer programs starting with Windows\.$/);
  assert.deepStrictEqual(out.rows.map((x) => x.id), ['memory', 'startup', 'procs', 'cpu', 'disk', 'start']);
  assert.match(out.between, /^Done between the two readings: 5 low-spec changes, McAfee LiveSafe removed, 6 Windows updates installed, 4\.3 GB of junk files cleared\./);
  assert.strictEqual(out.report.include, true);
  assert.deepStrictEqual(out.reportToggle, { on: true, label: 'Goes on the customer report', button: 'Leave out' });
  assert.deepStrictEqual(out.counts, { done: 5, refused: 1, startup: 2, extras: 3 });
  assert.strictEqual(out.putBack.id, REC);
  assert.deepStrictEqual(out.advice.tech.map((x) => x.id), ['ssd', 'memory', 'cpu']);

  // Leave it off the report, and back on.
  assert.deepStrictEqual(await r.call('lowspec:setReport', { leaveOut: true }), { ok: true, data: { leaveOut: true } });
  assert.strictEqual((await r.call('lowspec:result')).data.report.include, false);
  await r.call('lowspec:setReport', { leaveOut: false });

  // 6. Put back, later, from the record on the PC.
  res = await r.call('lowspec:putBack', { recordId: 'ls-20200101-000000-0000' });
  assert.strictEqual(res.error, 'That undo record was not found on this PC, or has already been put back. Open Low-spec PC again, then try once more.');
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const b = res.data;
  assert.strictEqual(b.headline, '3 settings put back. 1 left as it is.');
  assert.match(b.line, /^From the undo record on this PC, made on \d+ \w+ \d{4}\. Restart to finish\.$/);
  assert.deepStrictEqual(b.back.map((x) => x.name), ['Steam', 'Widgets', 'Microsoft Edge']);
  assert.deepStrictEqual(b.left.map((x) => x.name), ['Spotify']);
  assert.match(b.left[0].text, /someone has switched it back on in Task Manager/);
  assert.deepStrictEqual(b.nothing.map((x) => x.name), ['See-through windows and animations']);
  assert.strictEqual(b.needsRestart, true);
  s = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual({ back: s.back.back, left: s.back.left }, { back: 3, left: 1 });
  assert.strictEqual(s.waiting.putBack, null);
  const afterBack = (await r.call('lowspec:result')).data;
  assert.match(afterBack.syncroNote, /Later put back: 3 put back, 1 left as it is\./);
  // The readings were taken with the changes in place: they are not shown as this PC's any more.
  assert.strictEqual(afterBack.fair, false);
  assert.deepStrictEqual(afterBack.rows, []);
  assert.deepStrictEqual(afterBack.report.rows, []);
  assert.match(afterBack.headline, /^The low-spec changes have been put back/);
});

test('privacy: the stick holds counts and figures only, and the log holds counts only', async () => {
  const job = { job: 'tuneup', startedAt: 1798539000000, part: '', changes: { debloat: { n: 1, names: [PLANTED.person + ' Toolbar'] }, cleanup: { mb: 10 }, startup: { off: [PLANTED.account] } }, updates: { installedSince: 2 }, customer: PLANTED.person, ticket: PLANTED.ticket, pc: PLANTED.pc };
  let r = rig({ env: { job, machine: 'pc-one' } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  // Every row, including the one whose own name carries the customer's name.
  await r.call('lowspec:apply', { ids: list.rows.map((x) => x.id), restorePoint: true });
  await r.clock.advance(10 * MIN);
  r = restarted(r);
  await r.call('lowspec:status');
  await read(r, 'after');
  await r.call('lowspec:result');
  await r.call('lowspec:putBack', { recordId: REC });
  const text = r.file();
  assert.ok(text.length > 100);
  for (const secret of [PLANTED.person, 'Rowan', PLANTED.account, PLANTED.pc, PLANTED.ticket, 'Spotify', 'Steam', 'Backup', 'McAfee', 'Toolbar', SID, 'urun', '.exe']) {
    assert.strictEqual(text.includes(secret), false, 'lowspec.json holds ' + secret);
  }
  // Only these keys may ever be written.
  const allowed = new Set(['open', 'unsure', 'up', 'wantBefore', 'v', 'pcs', 'pc-one', 'updatedAt', 'run', 'before', 'after', 'noAfter', 'parts', 'seen', 'applied', 'back', 'leaveOut', 'at', 'memUsedGB', 'memTotalGB', 'cpuPct', 'diskPct', 'procs', 'startup', 'startSec', 'afterRestartMin', 'mains', 'people', 'ownMemGB', 'touches', 'memGB', 'driveKind', 'driveGB', 'edge', 'chrome', 'record', 'done', 'refused', 'already', 'extras', 'restorePoint', 'restoreAt', 'left']);
  JSON.stringify(JSON.parse(text), (k, v) => { if (k && !/^\d+$/.test(k)) assert.ok(allowed.has(k), 'unexpected key on the stick: ' + k); return v; });
  // Every text value on the stick is one of a few fixed words.
  JSON.stringify(JSON.parse(text), (k, v) => { if (typeof v === 'string') assert.match(v, /^(tuneup:\d+|ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}|hdd|ssd|emmc|sd|widgets|feeds|edge-bg|chrome-bg|effects|)$/, k + '=' + v); return v; });
  // The log: counts only.
  const logs = JSON.stringify(r.seen.logs);
  assert.match(logs, /put back \d+, left \d+, nothing to do \d+/);
  for (const secret of [PLANTED.person, PLANTED.account, PLANTED.pc, PLANTED.ticket, 'Spotify', 'Steam', SID, REC]) assert.strictEqual(logs.includes(secret), false, 'the log holds ' + secret);
});

test('the stick file is rebuilt from a strict shape: anything else in it is dropped', async () => {
  const dir = tmpDir();
  const now = Date.UTC(2026, 11, 29, 12);
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ v: 1, note: PLANTED.person, pcs: {
    'pc-one': { updatedAt: now - 1000, run: 'tuneup:1798539000000', customer: PLANTED.person, before: { at: now - 5000, memUsedGB: 3.2, cpuPct: 6, who: PLANTED.account, startup: 'eleven' }, applied: { at: now - 2000, record: '..\\..\\x', done: 5, names: ['Spotify'], extras: ['widgets', 'defender', 'widgets'] }, seen: { edge: 'yes' }, parts: { before: { memGB: 3.9, driveKind: 'tape' } } },
    'pc-two': { updatedAt: now - 2000, before: null },
    'old-pc': { updatedAt: now - 200 * 86400000 },
    'bad key!': { updatedAt: now },
  } }));
  const store = createStore({ dir, machineId: 'pc-one', now: () => now });
  const e = await store.get();
  assert.strictEqual(e.run, 'tuneup:1798539000000');
  assert.deepStrictEqual(Object.keys(e.before).sort(), ['afterRestartMin', 'at', 'cpuPct', 'diskPct', 'mains', 'memTotalGB', 'memUsedGB', 'ownMemGB', 'people', 'procs', 'startSec', 'startup', 'touches']);
  assert.strictEqual(e.before.startup, null);
  assert.strictEqual(e.applied.record, '');
  assert.deepStrictEqual(e.applied.extras, ['widgets']);
  assert.deepStrictEqual(e.seen, { edge: false, chrome: false });
  assert.strictEqual(e.parts.before.driveKind, null);
  await store.update((x) => { x.leaveOut = true; x.secret = PLANTED.person; });
  const text = fs.readFileSync(path.join(dir, FILE), 'utf8');
  assert.strictEqual(text.includes('Rowan'), false);
  assert.strictEqual(text.includes('Spotify'), false);
  const saved = JSON.parse(text);
  assert.deepStrictEqual(Object.keys(saved.pcs).sort(), ['pc-one', 'pc-two'], 'other PCs on the stick are kept; old and badly named ones go');
  // A reading with no time or no figures is not a reading.
  assert.strictEqual(cleanEntry({ before: { memUsedGB: 3 } }).before, null);
  assert.strictEqual(cleanEntry('x'), null);
  // A broken file is treated as empty, not trusted.
  fs.writeFileSync(path.join(dir, FILE), '{ not json');
  assert.strictEqual((await store.get()).before, null);
  // Another PC on the same stick never sees this PC's run.
  const other = createStore({ dir, machineId: 'pc-nine', now: () => now });
  assert.strictEqual((await other.get()).applied, null);
});

test('finishing without figures: the changes are kept, no figure is shown, and the report says only what was done', async () => {
  let r = rig();
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  await r.call('lowspec:apply', { ids: ['widgets', list.rows[0].id], restorePoint: false });
  await r.clock.advance(10 * MIN);
  r = restarted(r);
  assert.strictEqual((await r.call('lowspec:status')).data.stage, 'after');
  const res = await r.call('lowspec:finish', { withoutFigures: true });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.data.fair, false);
  assert.strictEqual(res.data.stage, 'result');
  assert.match(res.data.headline, /^2 changes made\. There is no fair after reading/);
  assert.deepStrictEqual(res.data.rows, []);
  assert.match(res.data.between, /^Done on this PC: 2 low-spec changes\./);
  assert.doesNotMatch(res.data.between, /between|fitted/, 'with one reading there is no \u201cbetween\u201d');
  assert.deepStrictEqual(res.data.report.whatWeDid, ['We switched off 2 things this computer does not need.']);
  assert.strictEqual((await r.call('lowspec:status')).data.noAfter, true);
});

test('a different guided job on the same PC starts a fresh run; the old readings are not shown as its own', async () => {
  let r = rig({ env: { job: { job: 'tuneup', startedAt: 1798539000000, part: '', changes: null, updates: null } } });
  await read(r, 'before');
  assert.strictEqual((await r.call('lowspec:status')).data.stage, 'changes');
  r.clock.clearInterval(r.feeder);
  r = rig({ clock: r.clock, dir: r.dir, env: { job: { job: 'visit', startedAt: 1798639000000, part: '', changes: null, updates: null } } });
  const s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'before');
  assert.strictEqual(s.before, null);
  // With no job at all, the saved run is kept (the stand-alone tab picks it up).
  r.clock.clearInterval(r.feeder);
  r = rig({ clock: r.clock, dir: r.dir, env: { job: null } });
  assert.strictEqual((await r.call('lowspec:status')).data.before, null);
});

test('the restore point cannot be made: nothing is changed, and the message says what to do', async () => {
  const r = rig({ env: { rpFails: true } });
  const list = (await r.call('lowspec:list')).data;
  const res = await r.call('lowspec:apply', { ids: [list.rows[0].id], restorePoint: true });
  assert.strictEqual(res.error, 'The System Restore point could not be made, so nothing was changed. Untick \u201cCreate a System Restore point first\u201d to go on without one, or switch System Restore on in Windows and try again.');
  assert.strictEqual((await r.call('lowspec:status')).data.applied, null);
});

test('one thing at a time: no changes during a reading, and "Restart now" waits for a running job', async () => {
  const r = rig();
  await r.call('lowspec:list');
  await r.call('lowspec:startReading', { which: 'before' });
  assert.match((await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false })).error, /^An idle reading is under way\./);
  assert.match((await r.call('lowspec:list')).error, /^An idle reading is under way\./);
  assert.match((await r.call('lowspec:restartNow')).error, /already doing something/);
  const stopped = await r.call('lowspec:stopReading');
  assert.strictEqual(stopped.data.stage, 'cancelled');
  assert.strictEqual(r.seen.monitorClosed, 1);
  r.env.jobs = true;
  assert.strictEqual((await r.call('lowspec:restartNow')).error, 'A job is still running. Wait for it to finish, then restart.');
  assert.strictEqual(r.seen.spawned.length, 0);
  // On quit a reading is stopped and its session closed.
  r.env.jobs = false;
  await r.call('lowspec:startReading', { which: 'before' });
  lowspec.shutdown();
  assert.strictEqual(r.seen.monitorClosed, 2);
});

test('"Restart now" refuses when the stick cannot be written, or Windows\u2019 own tool is missing', async () => {
  const r = rig({ deps: { existsSync: () => false } });
  assert.strictEqual((await r.call('lowspec:restartNow')).error, 'Windows\u2019 restart tool was not found on this PC. Restart from the Start menu instead: Power, then Restart.');
  const gone = rig({ deps: { getDataDir: () => path.join(tmpDir(), 'not', 'there') } });
  assert.match((await gone.call('lowspec:restartNow')).error, /^TM Toolset could not write to the USB stick/);
  assert.strictEqual(gone.seen.spawned.length, 0);
});

test('an 8 GB PC: borderline, steps offered not added', async () => {
  const r = rig();
  const real = r.handlers['lowspec:status'];
  // Swap the facts for an 8 GB PC with an SSD and four cores.
  const h = {};
  const { register } = lowspec;
  register({ handle: (c, f) => { h[c] = f; } }, {
    platform: 'win32', isWinPE: false, getDataDir: () => r.dir, getMachineId: () => 'pc-eight', clock: r.clock, os: { uptime: () => 300 },
    runScript: async () => ({ ok: true, build: 19045, caption: 'Microsoft Windows 10 Home', home: true, memory: { usableBytes: 7.9 * GIB, fittedBytes: 8 * GIB, sticks: [8 * GIB], slots: 2 }, cpu: { name: 'Intel Core i5-8250U', cores: 4, threads: 8, mhz: 1800 }, drive: { letter: 'C:', kind: 'ssd', sizeBytes: 256e9, rpm: 0, volBytes: 237 * GIB, freeBytes: 120 * GIB }, managed: {}, laptop: true, battery: true }),
  });
  const s = (await h['lowspec:status']({})).data;
  assert.strictEqual(s.band, 'borderline');
  assert.strictEqual(s.detect.steps, 'offered');
  assert.strictEqual(s.detect.chip, 'Borderline (offered)');
  assert.strictEqual(s.detect.offerLine, 'This PC is borderline: 8 GB of memory. The low-spec steps are offered, not added. They need two restarts and about 30 minutes of waiting.');
  assert.doesNotMatch(JSON.stringify(s.detect), /Windows 11/);
  assert.ok(real);
});

test('a PC whose parts cannot be read is not treated as low-spec', async () => {
  const h = {};
  lowspec.register({ handle: (c, f) => { h[c] = f; } }, { platform: 'win32', isWinPE: false, getDataDir: () => tmpDir(), getMachineId: () => 'pc-x', os: { uptime: () => 300 }, runScript: async () => null });
  const s = (await h['lowspec:status']({})).data;
  assert.strictEqual(s.band, 'unknown');
  assert.strictEqual(s.detect.steps, 'none');
  assert.strictEqual(s.detect.title, 'This PC could not be read');
});

// ---- from the three reviews ----

const tickImm = async (n) => { for (let i = 0; i < (n || 4); i++) await new Promise((f) => setImmediate(f)); };
// Long enough for a write to the stick (real file I/O) to finish and its 'changed' to be sent.
const settled = () => new Promise((f) => setTimeout(f, 40));
const changedCount = (r) => r.seen.events.filter((e) => e.payload.type === 'changed').length;

// A run as far as "changes made, PC restarted, after reading not yet taken".
async function upToRestart(envOver, restartOver, waitMin) {
  let r = rig({ env: envOver || {} });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  await r.clock.advance((waitMin || 10) * MIN);
  r = restarted(r, restartOver);
  return r;
}

test('the page is told every time what the stick holds changes: apply, put back, finishing without figures, the report switch', async () => {
  let r = rig();
  await read(r, 'before');
  await settled();
  const list = (await r.call('lowspec:list')).data;
  let n = changedCount(r);
  await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.ok(changedCount(r) > n, 'after apply');
  await r.clock.advance(10 * MIN);
  r = restarted(r, { uptimeSec: 3 * 3600 });      // long after the restart: nothing starts by itself
  await r.call('lowspec:status');
  await tickImm();
  n = changedCount(r);
  assert.strictEqual((await r.call('lowspec:finish', { withoutFigures: true })).ok, true);
  assert.strictEqual(changedCount(r), n + 1, 'after finishing without figures');
  await r.call('lowspec:setReport', { leaveOut: true });
  assert.strictEqual(changedCount(r), n + 2, 'after the report switch');
  await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(changedCount(r), n + 3, 'after put back');
  // A call that is refused changes nothing, so nothing is sent.
  await r.call('lowspec:setReport', { leaveOut: 'yes' });
  await r.call('lowspec:putBack', { recordId: 'ls-20200101-000000-0000' });
  assert.strictEqual(changedCount(r), n + 3);
});

test('apply: no answer from Windows is never reported as "nothing was changed" when an undo record was started', async () => {
  // 1. The script was stopped part way, and a record is on the PC.
  let r = rig({ env: { applyNoAnswer: 'record' } });
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  let ids = list.rows.filter((x) => x.ticked).map((x) => x.id);
  let res = await r.call('lowspec:apply', { ids, restorePoint: true });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'TM Toolset did not hear back from Windows, so some of the changes may have been made. The undo record is on this PC. Press Refresh to see what is switched off now, or \u201cPut everything back\u201d to undo it.');
  assert.doesNotMatch(res.error, /nothing was changed/);
  assert.deepStrictEqual(r.seen.runs.slice(-2), ['apply', 'list'], 'the PC was read again');
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.waiting.putBack.id, REC, 'the record that was started is offered for put back');
  assert.strictEqual(s.busy, '');
  // The old list cannot be applied again without a fresh read.
  res = await r.call('lowspec:apply', { ids, restorePoint: false });
  assert.match(res.error, /has not been read on this PC yet/);
  // And the record can be put back.
  assert.strictEqual((await r.call('lowspec:putBack', { recordId: REC })).ok, true);

  // 2. Stopped before any record was started.
  r = rig({ env: { applyNoAnswer: 'early' } });
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.strictEqual(res.error, 'TM Toolset did not hear back from Windows. No undo record was started, so nothing was changed. Press Refresh, then choose again.');

  // 3. Windows cannot be read at all afterwards: it does not guess.
  r = rig({ env: { applyNoAnswer: 'blind' } });
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.match(res.error, /^TM Toolset did not hear back from Windows, so it cannot tell whether the changes were made\./);
  assert.match(res.error, /offers \u201cPut everything back\u201d\.$/);

  // The script gets 20 minutes, not 5: a restore point on a slow disk takes time.
  assert.strictEqual(require(path.join(LS, 'ps')).TIMEOUT.apply, 20 * 60 * 1000);
});

test('apply: a restore point that fails where System Restore was switched on and left on says so', async () => {
  const r = rig({ env: { rpFails: true, restoreLeftOn: true } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: true });
  // System Restore was switched on: that is something changed, so "nothing was changed" is not said.
  assert.strictEqual(res.error, 'The System Restore point could not be made, so none of the changes you chose were made. System Restore was switched on for it and is still on. TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points, so it has been left on, which is safe. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again now that System Restore is on.');
  assert.doesNotMatch(res.error, /nothing was changed/i);
});

test('put back that leaves rows for later keeps the record open: it is offered again until everything is back', async () => {
  const rows = (first) => [
    { kind: 'startup', place: 'urun', name: 'Spotify', scope: 'user', result: first ? 'left' : 'back', why: first ? 'signed-out' : '' },
    { kind: 'fixed', id: 'widgets', scope: 'machine', result: first ? 'back' : 'already', why: '', other: false },
  ];
  const r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 3600, rows: rows(true), restore: { freq: 'none', systemRestore: 'none' }, saved: true, state: 'open' });
  await r.call('lowspec:list');
  let res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.stillOpen, true);
  assert.strictEqual(res.data.recordId, REC);
  assert.match(res.data.stillOpenNote, /^The undo record stays on this PC, so what was left can be put back another time\./);
  assert.match(res.data.left[0].text, /Sign in as that person, open TM Toolset and put it back again\.$/);
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.back.open, true);
  assert.strictEqual(s.waiting.putBack.id, REC, 'still offered');
  assert.strictEqual((await r.call('lowspec:result')).data.putBack.id, REC, 'on the result too');
  assert.match(r.file(), /"back":\{[^}]*"open":true/);
  // A restart later, with only the stick to go by, it is still offered.
  const again = restarted(r, { uptimeSec: 3 * 3600 });
  s = (await again.call('lowspec:status')).data;
  assert.strictEqual(s.waiting.putBack.id, REC);
  // The person signs in: this time everything goes back, and the record is closed.
  again.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 3600, rows: rows(false), restore: { freq: 'none', systemRestore: 'none' }, saved: true, state: 'back' });
  res = await again.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.stillOpen, false);
  s = (await again.call('lowspec:status')).data;
  assert.strictEqual(s.back.open, false);
  assert.strictEqual(s.waiting.putBack, null);
  assert.strictEqual((await again.call('lowspec:result')).data.putBack, null);
});

test('put back refuses a record somebody other than an administrator could have written, and says so', async () => {
  for (const why of ['owner', 'folder', 'link']) {
    const r = await upToRestart(null, { uptimeSec: 3 * 3600 });
    r.env.putback = { ok: false, error: 'record', why };
    const res = await r.call('lowspec:putBack', { recordId: REC });
    assert.strictEqual(res.error, 'The undo record on this PC could have been written by someone other than an administrator, so TM Toolset will not act on it. Nothing was put back. The settings can be switched back by hand in Windows.');
    assert.strictEqual((await r.call('lowspec:status')).data.back, null);
  }
});

test('"Restart now" reads Windows\u2019 answer: a refusal is an error that says what to do instead', async () => {
  let r = rig({ env: { shutdownExit: 1190 } });
  let res = await r.call('lowspec:restartNow');
  assert.deepStrictEqual(res, { ok: false, error: 'Windows did not start the restart: it may already be shutting down, or something is holding it up. Restart from the Start menu instead: Power, then Restart.' });
  assert.ok(r.seen.logs.some((l) => l[1] === 'restart' && l[2] === 'failed'));
  r = rig({ env: { shutdownExit: 0 } });
  assert.deepStrictEqual(await r.call('lowspec:restartNow'), { ok: true, data: { restarting: true, inSeconds: 5 } });
  // No answer at all in the time allowed: it was asked, and nothing says it failed.
  r = rig({ env: { shutdownExit: null } });
  const keep = setTimeout(() => {}, 5000);       // the wait itself never keeps TM Toolset open
  try { assert.deepStrictEqual(await r.call('lowspec:restartNow'), { ok: true, data: { restarting: true, inSeconds: 5 } }); } finally { clearTimeout(keep); }
});

test('a reading keeps the PC awake through Electron, and lets it go at the end', async () => {
  const b = { started: [], stopped: [], next: 7 };
  const powerSaveBlocker = { start: (kind) => { b.started.push(kind); return b.next++; }, isStarted: (id) => !b.stopped.includes(id), stop: (id) => b.stopped.push(id) };
  const r = rig({ deps: { powerSaveBlocker } });
  await r.call('lowspec:startReading', { which: 'before' });
  // Both: on a laptop with Modern Standby the PC sleeps the moment its screen
  // switches off, so "keep the PC awake" alone would not hold it.
  assert.deepStrictEqual(b.started, ['prevent-app-suspension', 'prevent-display-sleep']);
  assert.deepStrictEqual(b.stopped, []);
  await r.clock.advance(12 * MIN);
  await tickImm();
  assert.deepStrictEqual(b.stopped, [7, 8], 'both released when the reading is done');
  // One of the two refused by this Electron: the other is still held, and released.
  const c = { started: [], stopped: [], next: 3 };
  const half = rig({ deps: { powerSaveBlocker: { start: (kind) => { if (kind === 'prevent-display-sleep') throw new Error('no'); c.started.push(kind); return c.next++; }, isStarted: () => true, stop: (id) => c.stopped.push(id) } } });
  await read(half, 'before');
  assert.deepStrictEqual([c.started, c.stopped], [['prevent-app-suspension'], [3]]);
  // Without it (an older Electron, or a test) a reading still runs.
  const plain = rig();
  await read(plain, 'before');
  assert.strictEqual((await plain.call('lowspec:status')).data.stage, 'changes');
});

test('after the restart the waiting after reading starts by itself, once: there is nothing to press', async () => {
  const r = await upToRestart();
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  await tickImm(8);
  s = (await r.call('lowspec:status')).data;
  assert.ok(s.reading, 'a reading is under way');
  assert.strictEqual(s.reading.which, 'after');
  assert.ok(['settling', 'quiet'].includes(s.reading.stage), s.reading.stage);
  assert.ok(r.seen.logs.some((l) => l[1] === 'reading' && l[2] === 'started'));
  assert.ok(r.seen.logs.every((l) => !/Spotify|Steam/.test(JSON.stringify(l))));
  await r.clock.advance(12 * MIN);
  await tickImm();
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'result');
  assert.strictEqual(s.after.figures.startup, 11);

  // Stopped by hand: it does not start itself again in this run of the app.
  const stop = await upToRestart();
  await stop.call('lowspec:status');
  await tickImm(8);
  assert.strictEqual((await stop.call('lowspec:stopReading')).ok, true);
  await stop.call('lowspec:status');
  await tickImm(8);
  assert.strictEqual((await stop.call('lowspec:status')).data.reading.stage, 'cancelled');
  assert.strictEqual(stop.seen.runs.filter((m) => m === 'fair').length, 1);
});

test('nothing starts by itself for a different person, long after the restart, a day later, or when nothing was waiting', async () => {
  // A different person is signed in.
  let r = await upToRestart(null, { sameUser: false });
  await r.call('lowspec:status');
  await tickImm(8);
  assert.strictEqual((await r.call('lowspec:status')).data.reading, null);
  // Restarted three hours ago: the reading would only say "restart first".
  r = await upToRestart(null, { uptimeSec: 3 * 3600 }, 4 * 60);
  assert.strictEqual((await r.call('lowspec:status')).data.stage, 'after');
  await tickImm(8);
  assert.strictEqual((await r.call('lowspec:status')).data.reading, null);
  // More than a day since the changes.
  r = rig();
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  await r.clock.advance(25 * 60 * MIN);
  r = restarted(r);
  await r.call('lowspec:status');
  await tickImm(8);
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  assert.strictEqual(s.reading, null, 'the card and its button are still there');
  // A PC nobody has started a reading on.
  r = rig();
  await r.call('lowspec:status');
  await tickImm(8);
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'before');
  assert.strictEqual(s.reading, null);
  assert.strictEqual(r.seen.runs.includes('fair'), false);
});

test('a before reading that said "restart first" starts by itself after that restart', async () => {
  // On for six days: the reading asks for a restart, and the stick remembers that it did.
  let r = rig({ env: { uptimeSec: 6 * 24 * 3600 } });
  const res = await r.call('lowspec:startReading', { which: 'before' });
  assert.strictEqual(res.data.stage, 'restart-first');
  assert.match(r.file(), /"wantBefore":\d{13}/);
  // Asking again in the same run of the app starts nothing by itself.
  await r.call('lowspec:status');
  await tickImm(8);
  assert.strictEqual(r.seen.runs.filter((m) => m === 'fair').length, 1);
  // Restart, sign in, open TM Toolset from the stick.
  await r.clock.advance(10 * MIN);
  r = restarted(r);
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'before');
  await tickImm(8);
  s = (await r.call('lowspec:status')).data;
  assert.ok(s.reading && s.reading.which === 'before', 'the before reading is under way');
  assert.ok(['settling', 'quiet'].includes(s.reading.stage));
  await r.clock.advance(12 * MIN);
  await tickImm();
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'changes');
  assert.doesNotMatch(r.file(), /"wantBefore":\d/, 'the reminder is cleared once the reading is taken');

  // Stopped by hand instead: the reminder goes, so the next restart starts nothing.
  let q = rig({ env: { uptimeSec: 6 * 24 * 3600 } });
  await q.call('lowspec:startReading', { which: 'before' });
  await q.clock.advance(10 * MIN);
  q = restarted(q);
  await q.call('lowspec:status');
  await tickImm(8);
  await q.call('lowspec:stopReading');
  assert.doesNotMatch(q.file(), /"wantBefore":\d/);
  q = restarted(q);
  await q.call('lowspec:status');
  await tickImm(8);
  assert.strictEqual(q.seen.runs.includes('fair'), false);

  // A reminder from before the PC last started is needed: without a restart nothing starts.
  let n = rig({ env: { uptimeSec: 6 * 24 * 3600 } });
  await n.call('lowspec:startReading', { which: 'before' });
  n.clock.clearInterval(n.feeder);
  n = rig({ clock: n.clock, dir: n.dir, env: Object.assign({}, n.env) });   // TM Toolset closed and opened, no restart
  await n.call('lowspec:status');
  await tickImm(8);
  assert.strictEqual(n.seen.runs.includes('fair'), false);
});

test('after the restart: "did not start" is said only of a program that was looked for', async () => {
  const r = await upToRestart(null, { checkRows: [
    { kind: 'startup', place: 'urun', name: 'Spotify', scope: 'user', set: true, running: false, label: 'Spotify' },
    { kind: 'startup', place: 'urun', name: 'Steam', scope: 'user', set: true, running: null, label: 'Steam' },
    { kind: 'app', app: 'copilot', scope: 'user', set: true, running: true },
  ] });
  await r.call('lowspec:status');
  await tickImm();
  const s = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual(s.effects.checks, [
    { state: 'ok', text: 'Spotify did not start' },
    { state: 'ok', text: 'Steam: start-up is still switched off' },
    { state: 'bad', text: 'Copilot is running, though its start-up is switched off' },
  ]);
});

test('"Bigger wins": a second antivirus the job has already removed is shown as done, by the name the job recorded', async () => {
  const job = { job: 'tuneup', startedAt: 1798539000000, part: '', changes: { debloat: { n: 2, names: ['McAfee LiveSafe', 'Candy Game'] }, cleanup: { mb: 10 }, startup: { off: [] } }, updates: null };
  let r = rig({ env: { job } });
  let list = (await r.call('lowspec:list')).data;
  assert.deepStrictEqual(list.pointers.items.map((i) => [i.state, i.title]), [['done', 'Second antivirus removed'], ['todo', 'The maker\u2019s helper programs']]);
  assert.strictEqual(list.pointers.items[0].text, 'McAfee LiveSafe was removed earlier in this job. A second antivirus is often the heaviest thing on a small PC.');
  assert.strictEqual(list.pointers.items[1].tab, 'debloat');
  // Nothing of the kind removed, or no job: one "to do" line, as before.
  r = rig({ env: { job: Object.assign({}, job, { changes: { debloat: { n: 1, names: ['Candy Game'] }, cleanup: { mb: 0 }, startup: { off: [] } } }) } });
  list = (await r.call('lowspec:list')).data;
  assert.deepStrictEqual(list.pointers.items.map((i) => i.state), ['todo']);
  r = rig();
  list = (await r.call('lowspec:list')).data;
  assert.deepStrictEqual(list.pointers.items.map((i) => i.state), ['todo']);
});

test('"go on without changes": nothing is asked of Windows, the run moves on to the restart, and the after reading gives the figures', async () => {
  const job = { job: 'tuneup', startedAt: 1798539000000, part: '', changes: { debloat: { n: 1, names: ['McAfee LiveSafe'] }, cleanup: { mb: 10 }, startup: { off: [] } }, updates: null };
  // Without a before reading there would be nothing to compare with.
  let r = rig({ env: { job } });
  let res = await r.call('lowspec:apply', { ids: [], restorePoint: false });
  assert.match(res.error, /^There is no before reading, so an after reading would have nothing to be compared with\./);
  // A restore point is never made for nothing.
  assert.strictEqual((await r.call('lowspec:apply', { ids: [], restorePoint: true })).error, 'That was not understood. Close TM Toolset, open it again, then try once more.');

  await read(r, 'before');
  await settled();
  const runs = r.seen.runs.length;
  const n = changedCount(r);
  res = await r.call('lowspec:apply', { ids: [], restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.headline, 'No changes made.');
  assert.strictEqual(res.data.line, 'Nothing was changed. The after reading will show what the rest of the work did.');
  assert.deepStrictEqual([res.data.changed, res.data.notChanged, res.data.already], [[], [], []]);
  assert.strictEqual(res.data.restart.title, 'Restart needed');
  assert.strictEqual(r.seen.runs.length, runs, 'no script was run');
  assert.strictEqual(r.seen.plans.length, 0);
  assert.strictEqual(changedCount(r), n + 1, 'the job is told');
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'restart');
  assert.strictEqual(s.applied.headline, 'No changes made.');
  assert.strictEqual(s.waiting.putBack, null, 'there is nothing to put back');
  // A second press does not start the run again.
  assert.match((await r.call('lowspec:apply', { ids: [], restorePoint: false })).error, /^Changes have already been made on this PC\./);

  // After the restart the after reading starts by itself and gives the result.
  await r.clock.advance(10 * MIN);
  r = restarted(r, { startupOn: 9 });
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  assert.strictEqual(s.effects, null, 'no record, so nothing to check');
  await tickImm(8);
  await r.clock.advance(12 * MIN);
  await tickImm();
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'result');
  const out = (await r.call('lowspec:result')).data;
  assert.strictEqual(out.fair, true);
  assert.match(out.headline, /2 fewer programs starting with Windows/);
  assert.deepStrictEqual(out.report.whatWeDid, [], 'nothing is claimed as switched off');
  assert.match(out.syncroNote, /^Low-spec PC: no changes made\./);
  assert.strictEqual(out.putBack, null);
});

// ---- the second round: what the final check found ----

test('apply: a script error is never reported as "nothing was changed" without looking; the PC is read again, as for no answer', async () => {
  const ticked = async (r) => (await r.call('lowspec:list')).data.rows.filter((x) => x.ticked).map((x) => x.id);
  // 1. The script stopped with an error part way, and its undo record is on the PC.
  let r = rig();
  await read(r, 'before');
  let ids = await ticked(r);
  r.env.applyRaw = (plan, t) => { r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 2 }]; return { ok: false, error: 'failed' }; };
  let res = await r.call('lowspec:apply', { ids, restorePoint: true });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'The changes stopped with an error part way, so some of them may have been made. The undo record is on this PC. Press Refresh to see what is switched off now, or \u201cPut everything back\u201d to undo it.');
  assert.doesNotMatch(res.error, /nothing was changed/);
  assert.deepStrictEqual(r.seen.runs.slice(-2), ['apply', 'list'], 'the PC was read again before anything was claimed');
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.waiting.putBack.id, REC, 'the record that was started is offered for put back');
  assert.strictEqual(s.busy, '');
  assert.deepStrictEqual(r.seen.logs.filter((l) => l[1] === 'apply').pop().slice(2), ['failed', 'the script stopped with an error'], 'the log says what happened, with no detail from Windows');
  // The old list cannot be applied again without a fresh read, and the record can be put back.
  r.env.applyRaw = null;
  res = await r.call('lowspec:apply', { ids, restorePoint: false });
  assert.match(res.error, /has not been read on this PC yet/);
  assert.strictEqual((await r.call('lowspec:putBack', { recordId: REC })).ok, true);

  // 2. An error, and after looking there is no new record: only then "nothing was changed".
  r = rig({ env: { applyRaw: { ok: false, error: 'failed' } } });
  await read(r, 'before');
  res = await r.call('lowspec:apply', { ids: await ticked(r), restorePoint: false });
  assert.strictEqual(res.error, 'The changes stopped with an error. TM Toolset looked again: no undo record was started on this PC, so nothing was changed. Press Refresh, then choose again.');
  assert.deepStrictEqual(r.seen.runs.slice(-2), ['apply', 'list']);

  // 3. An error, and Windows cannot be read afterwards: it does not guess.
  r = rig();
  await read(r, 'before');
  ids = await ticked(r);
  r.env.applyRaw = () => { r.env.listOk = false; return { ok: false, error: 'failed' }; };
  res = await r.call('lowspec:apply', { ids, restorePoint: false });
  assert.match(res.error, /^The changes stopped with an error, and TM Toolset cannot tell whether any of them were made\./);
  assert.match(res.error, /offers \u201cPut everything back\u201d\.$/);
  assert.doesNotMatch(res.error, /nothing was changed/);

  // 4. An answer of a shape nobody expected is looked into the same way.
  for (const odd of [{ ok: true, rows: 'x' }, { ok: false }, { hello: 1 }, { ok: false, error: 'something-new' }]) {
    r = rig({ env: { applyRaw: odd } });
    await read(r, 'before');
    res = await r.call('lowspec:apply', { ids: await ticked(r), restorePoint: false });
    assert.strictEqual(res.ok, false);
    assert.deepStrictEqual(r.seen.runs.slice(-2), ['apply', 'list'], JSON.stringify(odd));
  }

  // 5. Refusals made before the script looked at the PC at all keep their own plain message, with no second read.
  for (const [raw, want] of [
    [{ ok: false, error: 'plan' }, /^The changes could not be started, so nothing was changed\./],
    [{ ok: false, error: 'user' }, /^A different person is signed in from when the list was read\./],
    [{ ok: false, record: null, rows: [], restore: {}, stopped: 'record', why: 'save' }, /^The undo record could not be saved safely on this PC, so nothing was changed\./],
  ]) {
    r = rig({ env: { applyRaw: raw } });
    await read(r, 'before');
    res = await r.call('lowspec:apply', { ids: await ticked(r), restorePoint: false });
    assert.match(res.error, want);
    assert.strictEqual(r.seen.runs[r.seen.runs.length - 1], 'apply');
  }
});

test('apply: a PC whose date is wrong is told so, with where to set it; nothing was changed', async () => {
  const r = rig({ env: { applyRaw: { ok: false, record: null, rows: [], restore: {}, stopped: 'record', why: 'clock' } } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.strictEqual(res.error, 'This PC\u2019s date is wrong, so an undo record made now could not be trusted later. Nothing was changed. Set the date and time in Windows (Settings, Time and language, Date and time), then try again.');
  assert.strictEqual((await r.call('lowspec:status')).data.applyResult, null);
});

test('apply: a row already set in an unusual way is reported as left alone, in plain words, with what to do', async () => {
  const r = rig({ env: { refuse: ['edge-bg'], refuseWhy: 'unexpected' } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const row = res.data.notChanged.find((x) => x.id === 'edge-bg');
  assert.strictEqual(row.text, 'This is already set on this PC in an unusual way, which TM Toolset could not be sure of putting back exactly as it was, so it was left alone. Nothing was changed and nothing is recorded. To do it by hand: in Edge, open Settings, System and performance, then switch off Startup boost and \u201cContinue running background extensions and apps when Microsoft Edge is closed\u201d.');
  assert.strictEqual(res.data.mark, 'warn');
  assert.ok(!res.data.changed.some((x) => x.id === 'edge-bg'));
});

test('System Restore, where Windows will not say whether it is on: the tick box, the log line, the result and put back all say it is switched on and left on', async () => {
  // The tick box says so before anything is pressed.
  let r = rig({ env: { restoreOn: null } });
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  assert.strictEqual(list.restorePoint.label, 'Create a System Restore point first (recommended)');
  assert.strictEqual(list.restorePoint.note, 'TM Toolset could not be sure whether System Restore is on: this switches it on, and it is left on afterwards.');
  assert.strictEqual(list.restorePoint.ticked, true);
  // Apply: the log line does not claim it "was off", and the result card says it stays on.
  let res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: true });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const lines = r.seen.events.filter((e) => e.payload && e.payload.type === 'apply').map((e) => e.payload.line.text);
  assert.ok(lines.includes('TM Toolset could not be sure whether System Restore was on: switched on, and it will be left on'), JSON.stringify(lines));
  assert.ok(!lines.includes('System Restore was off here: switched on'));
  const KEPT = 'System Restore was switched on for the restore point and has been left on. TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points. To switch it off by hand: Control Panel, System, System protection.';
  assert.ok(res.data.line.endsWith(' ' + KEPT), res.data.line);
  // Put back: the script says "kept", and the result says it in as many words.
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [{ kind: 'fixed', id: 'widgets', scope: 'machine', result: 'back', why: '', other: false }], restore: { freq: 'none', systemRestore: 'kept' }, saved: true, state: 'back' });
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(res.data.extra, [KEPT]);

  // Where Windows says it is on, or off, none of this is said.
  for (const on of [true, false]) {
    r = rig({ env: { restoreOn: on } });
    await read(r, 'before');
    list = (await r.call('lowspec:list')).data;
    assert.strictEqual(list.restorePoint.note, '');
    res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: true });
    assert.doesNotMatch(res.data.line, /left on/);
    res = await r.call('lowspec:putBack', { recordId: REC });
    assert.deepStrictEqual(res.data.extra, []);
  }
});

// ---- the second round of reviews -------------------------------------------------------

// A clock whose date can be moved without any time passing (Windows correcting a wrong clock).
function jumpClock() {
  const base = fakeClock();
  const c = Object.assign({}, base, { skew: 0 });
  c.now = () => base.now() + c.skew;
  return c;
}
const tickedIds = (list) => list.rows.filter((x) => x.ticked).map((x) => x.id);

test('apply: the undo record could not be kept part way: nothing is counted as done, the message says it was put straight back, and the run does not move on', async () => {
  const r = rig();
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const ids = tickedIds(list);
  r.env.applyRaw = (plan) => ({ ok: true, record: null, rows: plan.rows.map((x, i) => ({ id: x.id, result: 'refused', why: i < 2 ? 'lost-back' : 'lost' })), restore: { asked: false, made: false, switchedOn: false }, stopped: 'lost' });
  const res = await r.call('lowspec:apply', { ids, restorePoint: false });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed. The 2 changes already made were put straight back, so nothing is changed now. Check the Windows drive has free space, press Refresh, then choose again.');
  const s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'changes', 'not waiting for a restart: nothing was changed');
  assert.strictEqual(s.applied, null);
  assert.strictEqual(s.waiting.putBack, null);
  assert.doesNotMatch(r.file(), /"applied":\{/);
  // The log: counts only.
  const line = r.seen.logs.map((a) => a.join(' ')).find((l) => /could not be kept/.test(l));
  assert.match(line, /put straight back 2, not put back 0$/);
  // The list must be read again before another try.
  assert.strictEqual((await r.call('lowspec:apply', { ids, restorePoint: false })).error, 'The list of changes has not been read on this PC yet. Open Low-spec PC, wait for the list, then choose again.');
});

test('apply: the record could not be kept and Windows would not take a change back: it is named, and put back is offered where a record of it was kept', async () => {
  let r = rig();
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = (plan, t) => {
    r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 1 }];
    return { ok: true, record: REC, rows: plan.rows.map((x, i) => ({ id: x.id, result: 'refused', why: i === 0 ? 'lost-stuck' : 'lost-back' })), restore: { asked: true, made: true, switchedOn: true }, stopped: 'lost' };
  };
  let res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.ok, false);
  const first = list.rows.find((x) => x.ticked).name.replace(/: staying on when closed$/, '');
  assert.ok(res.error.includes('TM Toolset put the changes straight back, but Windows would not take this one back: ' + first + '. A record of it was kept: press Refresh, then \u201cPut everything back\u201d to try again. System Restore was switched on for the restore point and has been left on, which is safe.'), res.error);
  list = (await r.call('lowspec:list')).data;
  assert.strictEqual(list.putBack.id, REC, 'offered for put back');
  // No record could be kept either: the only way left is by hand, and it says so.
  r = rig();
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = (plan) => ({ ok: true, record: null, rows: plan.rows.map((x) => ({ id: x.id, result: 'refused', why: 'lost-stuck' })), restore: { asked: false, made: false, switchedOn: false }, stopped: 'lost' });
  res = await r.call('lowspec:apply', { ids: tickedIds(list).slice(0, 2), restorePoint: false });
  assert.match(res.error, /No record of them could be kept, so switch them back on by hand in Windows\.$/);
});

test('apply: an undo folder that is somebody else\u2019s is never taken over: the message says which folder, that nothing was changed, and what to do', async () => {
  const r = rig();
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = { ok: false, record: null, rows: [], restore: { asked: false, made: false, switchedOn: false }, stopped: 'record', why: 'folder' };
  const res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  assert.strictEqual(res.error, 'The folder C:\\ProgramData\\TM Toolset on this PC was not made by an administrator, or is a link to somewhere else, so TM Toolset will not keep undo records in it. Nothing was changed. Look at what is in that folder; if nothing in it is wanted, delete the folder, then try again.');
});

test('put back: a record that has already been put back is not sent to Windows a second time', async () => {
  // In the run that put it back.
  let r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  let res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  let runs = r.seen.runs.filter((m) => m === 'putback').length;
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.error, 'That undo record was not found on this PC, or has already been put back. Open Low-spec PC again, then try once more.');
  assert.strictEqual(r.seen.runs.filter((m) => m === 'putback').length, runs, 'the script was not run again');
  // After a restart, with only the stick to go by (the PC's records not read yet).
  const later = restarted(r, { uptimeSec: 3 * 3600 });
  res = await later.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(later.seen.runs.includes('putback'), false, 'the stick says it was put back: the script is not run');
  // And if the script itself says the record is closed, the words say what that means.
  r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  r.env.putback = { ok: false, error: 'record', why: 'closed' };
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.error, 'That undo record has already been put back, so nothing was changed. Anything switched since then is the customer\u2019s own choice. Press Refresh to see how things are now.');
});

test('put back: no answer from Windows is never reported as "nothing was changed": the PC is read again, and what is said is what its records show', async () => {
  // 1. The record is still open: some may have gone back.
  let r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  await r.call('lowspec:list');
  r.env.putback = () => { throw new Error('timed out'); };
  let res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.error, 'TM Toolset did not hear back from Windows, so some of the settings may have been put back and some not. The undo record is still on this PC: press \u201cPut everything back\u201d again to finish. Anything already back is left alone.');
  assert.strictEqual((await r.call('lowspec:status')).data.waiting.putBack.id, REC, 'still offered');
  // 2. The script stopped with an error after closing the record: it says so, claims no counts, and shows no before-and-after for a run that was put back.
  r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  await r.call('lowspec:list');
  r.env.putback = () => { r.env.records = r.env.records.map((x) => Object.assign({}, x, { state: 'back' })); return { ok: false, error: 'failed' }; };
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.error, 'Putting back stopped with an error part way, but the undo record on this PC now says it has been put back. TM Toolset did not get the list of what went back, so check it: restart the PC, then press Refresh to see what is switched off now.');
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.waiting.putBack, null);
  assert.strictEqual(s.stage, 'result');
  assert.match(r.file(), /"back":\{[^}]*"unsure":true/);
  // 3. Windows cannot be read at all: TM Toolset says it cannot tell.
  r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  await r.call('lowspec:list');
  r.env.putback = () => { r.env.listOk = false; return null; };
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.match(res.error, /^TM Toolset did not hear back from Windows, so it cannot tell whether the settings were put back\./);
  for (const e of [res.error]) assert.doesNotMatch(e, /nothing was changed/);
  // Refused before the script looked at the PC: that one is certain.
  r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  r.env.putback = { ok: false, error: 'mode' };
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.error, 'Putting back could not be started, so nothing was changed. Close TM Toolset, open it again from the stick, then try once more.');
});

test('put back, value by value: a setting that went back in part says which part, still asks for the restart, and the side effects Windows refused are shown', async () => {
  const r = await upToRestart(null, { uptimeSec: 3 * 3600 });
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 3600, rows: [
    { kind: 'fixed', id: 'effects', scope: 'user', result: 'left', why: 'part', parts: ['back', 'back', 'changed'] },
    { kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'left', why: 'windows', parts: ['failed', 'back'] },
  ], restore: { freq: 'failed', systemRestore: 'failed' }, saved: true, state: 'open' });
  const res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const d = res.data;
  assert.strictEqual(d.back.length, 0);
  assert.strictEqual(d.left[0].text, 'See-through windows and window animations: back as they were. Taskbar animations: changed since we set it, by Windows or by someone else. That is not ours to undo, so it was left alone.');
  assert.strictEqual(d.left[1].text, 'Staying on when closed: back as it was. Startup boost: Windows did not accept the change back. \u201cPut everything back\u201d tries again.');
  assert.strictEqual(d.needsRestart, true, 'part of a setting went back: the restart is still needed');
  assert.match(d.line, / Restart to finish\.$/);
  assert.strictEqual(d.stillOpen, true);
  assert.deepStrictEqual(d.extra, [
    'System Restore was off before the changes, and Windows would not switch it off again. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again.',
    'Windows\u2019 own setting for how often a restore point may be made could not be put back. The undo record stays on this PC: \u201cPut everything back\u201d tries again.',
  ]);
  // Off before, but somebody else's restore point exists now: left on, and it says why.
  const r2 = await upToRestart(null, { uptimeSec: 3 * 3600 });
  r2.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 3600, rows: [{ kind: 'fixed', id: 'widgets', scope: 'machine', result: 'back', why: '', other: false }], restore: { freq: 'left', systemRestore: 'kept-points' }, saved: true, state: 'back' });
  const res2 = await r2.call('lowspec:putBack', { recordId: REC });
  assert.deepStrictEqual(res2.data.extra, [
    'System Restore was off before the changes, but it has been left on: switching it off deletes every restore point on this PC, and there is now one that TM Toolset did not make. To switch it off by hand: Control Panel, System, System protection.',
    'Windows\u2019 own setting for how often a restore point may be made has been changed since, by Windows or by someone else, so it was left as it is.',
  ]);
});

test('"restarted since the changes" does not rest on the PC\u2019s clock alone: a corrected clock neither fakes a restart nor hides one', async () => {
  // 1. Windows corrects its clock forward by two hours just after the changes; TM Toolset stays open. No restart has happened.
  let clock = jumpClock();
  let r = rig({ clock });
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  let res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  clock.skew += 2 * 60 * MIN;
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'restart', 'still waiting for the restart');
  res = await r.call('lowspec:startReading', { which: 'after' });
  assert.strictEqual(res.error, 'This PC has not been restarted since the changes were made. Restart it first, then take the after reading.');
  assert.match(r.file(), /"applied":\{"at":\d+,"record":"[^"]*","up":\d+,/, 'how long Windows had been running is kept with the changes (a number, nothing else)');

  // 2. The clock is put back by an hour, then the PC restarts: the restart is seen all the same.
  clock = jumpClock();
  r = rig({ clock });
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  clock.skew -= 60 * MIN;
  const after = restarted(r, { uptimeSec: 4 * 60 });
  s = (await after.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after', 'Windows has been running for less time than when the changes were made: it has restarted');

  // 3. The ordinary run is as before: no restart, still "restart"; a restart, "after".
  r = rig();
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  await r.clock.advance(30 * MIN);
  assert.strictEqual((await r.call('lowspec:status')).data.stage, 'restart');
  assert.strictEqual((await restarted(r).call('lowspec:status')).data.stage, 'after');
  // A stick written before this (no "up" kept): the clock decides, as it did.
  const AT = Date.UTC(2026, 11, 29, 10, 0, 0);
  assert.strictEqual(cleanEntry({ applied: { at: AT, record: REC, done: 1 } }).applied.up, null);
  assert.strictEqual(cleanEntry({ applied: { at: AT, up: 'x' } }).applied.up, null);
  assert.strictEqual(cleanEntry({ applied: { at: AT, up: -1 } }).applied.up, null);
  assert.strictEqual(cleanEntry({ applied: { at: AT, up: 1234.6 } }).applied.up, 1235);
});

test('"Read again" on the result: the stage strip goes back to the reading being taken, and the minutes follow the timings in use', async () => {
  let r = await upToRestart();
  await read(r, 'after');
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'result');
  const strip = (x) => x.stepper.filter((y) => y.state === 'now').map((y) => y.label);
  assert.deepStrictEqual(strip(s), ['Result']);
  // "Read again": a new after reading is under way, so that is the stage the strip marks.
  const res = await r.call('lowspec:startReading', { which: 'after' });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  s = (await r.call('lowspec:status')).data;
  assert.notStrictEqual(s.reading.stage, 'idle');
  assert.deepStrictEqual(strip(s), ['After reading']);
  // Stopped: back to the result.
  await r.call('lowspec:stopReading');
  s = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual(strip(s), ['Result']);
  // Timings replaced (as the tests and a later tuning can): the page is told those minutes, not the usual ones.
  const quick = rig({ deps: { T: { settleMs: 4 * MIN, windowMs: 2 * MIN, limitMs: 12 * MIN } } });
  assert.deepStrictEqual((await quick.call('lowspec:status')).data.times, { settleMin: 4, readMin: 2, limitMin: 12 });
});

// ---- the third round ------------------------------------------------------------------

test('the after reading waits for the "same person?" check: asked before the check is back, it never starts for a different person', async () => {
  const DIFFERENT = 'A different person is signed in from when the changes were made. Sign in as the same person, then take the after reading.';
  // Windows is slow to answer the check. The page asks for the status, and the button is pressed at once.
  let open = null;
  let r = await upToRestart(null, { sameUser: false, checkGate: new Promise((f) => { open = f; }) });
  const s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  assert.strictEqual(s.effects, null, 'the check has not answered yet');
  let early = null;
  const asked = r.call('lowspec:startReading', { which: 'after' });
  asked.then((x) => { early = x; });
  await tickImm(8);
  assert.strictEqual(early, null, 'no answer, and no reading, before the check is back');
  assert.strictEqual(r.seen.runs.includes('fair'), false);
  open();
  let res = await asked;
  assert.deepStrictEqual(res, { ok: false, error: DIFFERENT });
  await tickImm(8);
  assert.strictEqual((await r.call('lowspec:status')).data.reading, null);
  assert.strictEqual(r.seen.runs.includes('fair'), false, 'no reading was started for the wrong person');

  // Asked before the app has even been asked for its status: the check is made first, then the same refusal.
  r = await upToRestart(null, { sameUser: false });
  res = await r.call('lowspec:startReading', { which: 'after' });
  assert.deepStrictEqual(res, { ok: false, error: DIFFERENT });
  assert.strictEqual(r.seen.runs.filter((m) => m === 'check').length, 1);
  assert.strictEqual(r.seen.runs.includes('fair'), false);

  // The same person, with the same slow check: the reading starts once the check is back, and only once
  // (the reading that starts by itself after the restart was waiting for the same check).
  r = await upToRestart(null, { sameUser: true, checkGate: new Promise((f) => { open = f; }) });
  await r.call('lowspec:status');
  early = null;
  const again = r.call('lowspec:startReading', { which: 'after' });
  again.then((x) => { early = x; });
  await tickImm(8);
  assert.strictEqual(early, null);
  open();
  res = await again;
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.which, 'after');
  await tickImm(8);
  assert.strictEqual(r.seen.runs.filter((m) => m === 'fair').length, 1, 'one reading, not two');
  assert.strictEqual(r.seen.runs.filter((m) => m === 'check').length, 1, 'and one check');
});

test('a check still on its way when the run moves on is dropped when it answers: a new job is not told about, or held up by, the old changes', async () => {
  const JOB_A = { job: 'tuneup', startedAt: 1798539000000, part: '', changes: null, updates: null };
  const JOB_B = { job: 'visit', startedAt: 1798639000000, part: '', changes: null, updates: null };
  let open = null;
  const r = await upToRestart({ job: JOB_A }, { sameUser: true, checkGate: new Promise((f) => { open = f; }) });
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  assert.strictEqual(r.seen.runs.filter((m) => m === 'check').length, 1, 'the check is on its way');
  // A different guided job is started on this PC before the check answers: a fresh run.
  r.env.job = JOB_B;
  await r.clock.advance(4000);
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'before');
  const before = changedCount(r);
  open();
  await tickImm(8);
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.effects, null, 'the answer about the old changes is not shown for the new run');
  assert.strictEqual(changedCount(r), before + 1, 'the page is told once, so it asks again if it still wants a check');
  assert.strictEqual(r.seen.runs.filter((m) => m === 'check').length, 1, 'and no check is made for a run with no changes');
  // The after reading that was waiting for that check does not start by itself in the new run.
  assert.strictEqual(s.reading, null);
  assert.strictEqual(r.seen.runs.includes('fair'), false, 'no reading was started for changes this run did not make');
  // The new run's own before reading starts as usual.
  const res = await r.call('lowspec:startReading', { which: 'before' });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.which, 'before');

  // The same for a reading that was ASKED for and is waiting on the check: if the changes are
  // put back meanwhile, the answer that comes back is about nothing on this PC now, and no reading starts.
  let open2 = null;
  const q = await upToRestart(null, { sameUser: true, checkGate: new Promise((f) => { open2 = f; }) });
  await q.call('lowspec:list');
  const waiting = q.call('lowspec:startReading', { which: 'after' });
  await tickImm(8);
  const back = await q.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(back.ok, true, JSON.stringify(back));
  open2();
  const late = await waiting;
  assert.deepStrictEqual(late, { ok: false, error: 'The changes on this PC were altered while TM Toolset was checking them, so the after reading was not started. Press Refresh, then try again.' });
  assert.strictEqual(q.seen.runs.includes('fair'), false);
});

test('the restore point cannot be made and System Restore is still on: "nothing was changed" is not said, the log line is the truthful one, and put back is offered', async () => {
  const r = rig({ env: { restoreOn: false } });
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  // The script: switched on, the restore point failed, Windows would not switch it off again; the record is kept.
  r.env.applyRaw = (plan, t) => {
    r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 0 }];
    return { ok: true, record: REC, rows: [], restore: { asked: true, made: false, switchedOn: true, wasOn: false, error: 'failed', srLeft: 'failed', freqLeft: false }, stopped: 'restore' };
  };
  let res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'The System Restore point could not be made, so none of the changes you chose were made. System Restore was off before, was switched on for the restore point, and is still on: Windows would not switch it off again. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again now that System Restore is on.');
  assert.doesNotMatch(res.error, /nothing was changed/i);
  // The record is offered at once, and again after the list is read.
  let s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.waiting.putBack.id, REC);
  assert.strictEqual(s.applied, null, 'no change is counted, and the run does not move on');
  list = (await r.call('lowspec:list')).data;
  assert.strictEqual(list.putBack.id, REC);
  // Put back from it: the script switches System Restore off, and the result says so.
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [], restore: { freq: 'none', systemRestore: 'back' }, saved: true, state: 'back' });
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(res.data.extra, ['System Restore was off before, so it has been switched off again.']);

  // The one-a-day setting, where no record of it could be kept.
  const r2 = rig({ env: { restoreOn: false } });
  await read(r2, 'before');
  list = (await r2.call('lowspec:list')).data;
  r2.env.applyRaw = () => ({ ok: true, record: null, rows: [], restore: { asked: true, made: false, switchedOn: false, wasOn: true, error: 'failed', srLeft: '', freqLeft: true }, stopped: 'restore' });
  res = await r2.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  // The one-a-day setting did not go back and no record of it could be kept: said, with no promise of a put back.
  assert.strictEqual(res.error, 'The System Restore point could not be made, so none of the changes you chose were made. Windows\u2019 own setting for how often a restore point may be made could not be put back, and no undo record of it could be kept. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again.');

  // Where everything went back, the plain message stands, and it is true.
  const r3 = rig({ env: { restoreOn: false } });
  await read(r3, 'before');
  list = (await r3.call('lowspec:list')).data;
  r3.env.applyRaw = () => ({ ok: true, record: null, rows: [], restore: { asked: true, made: false, switchedOn: false, wasOn: false, error: 'failed', srLeft: '', freqLeft: false }, stopped: 'restore' });
  res = await r3.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.error, 'The System Restore point could not be made, so nothing was changed. Untick \u201cCreate a System Restore point first\u201d to go on without one, or switch System Restore on in Windows and try again.');
  assert.strictEqual((await r3.call('lowspec:status')).data.waiting.putBack, null);
});

test('the script\u2019s progress line for a failed restore point with something left in place reaches the page in its own words, marked bad', async () => {
  const LEFT = 'The System Restore point could not be made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.';
  const r = rig({ env: { restoreOn: null } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  r.env.applySteps = ['sr-on-unknown', 'rp-failed-left'];
  r.env.applyRaw = () => ({ ok: true, record: null, rows: [], restore: { asked: true, made: false, switchedOn: true, wasOn: null, error: 'failed', srLeft: '', freqLeft: false }, stopped: 'restore' });
  await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  const lines = r.seen.events.filter((e) => e.payload && e.payload.type === 'apply').map((e) => e.payload.line);
  const hit = lines.find((l) => l.text === LEFT);
  assert.ok(hit, JSON.stringify(lines.map((l) => l.text)));
  assert.strictEqual(hit.state, 'bad');
  assert.ok(lines.every((l) => !/Nothing was changed/.test(l.text)), 'no line says "Nothing was changed" while System Restore is still on');
  // The script chooses between the two lines by what it read back from Windows.
  const ps1 = fs.readFileSync(path.join(LS, 'lowspec.ps1'), 'utf8');
  assert.match(ps1, /if \(\$restore\.switchedOn -or \$restore\.freqLeft\) \{ Step @\{ c = 'rp-failed-left' \} \} elseif \(\$srUnsure\) \{ Step @\{ c = 'rp-failed-unsure' \} \} else \{ Step @\{ c = 'rp-failed' \} \}/);
});

test('apply: the record could not be kept on a PC with an earlier undo record: the message says the earlier changes are still in place; and where that record went too, that they were put back as well', async () => {
  const OLD = 'ls-20261228-090000-00aa';
  // An earlier run's record is still open on this PC.
  let r = rig({ env: { records: [{ id: OLD, at: Math.floor(Date.UTC(2026, 11, 28, 9) / 1000), state: 'open', rows: 3 }] } });
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = (plan) => ({ ok: true, record: null, rows: plan.rows.map((x, i) => ({ id: x.id, result: 'refused', why: i < 1 ? 'lost-back' : 'lost' })), restore: { asked: false, made: false, switchedOn: false }, stopped: 'lost', also: 0 });
  let res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  assert.strictEqual(res.error, 'The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed. The change already made was put straight back, so nothing is changed now. Changes made by an earlier run are still in place, with their own undo record: \u201cPut everything back\u201d undoes those. Check the Windows drive has free space, press Refresh, then choose again.');
  assert.strictEqual((await r.call('lowspec:status')).data.waiting.putBack.id, OLD, 'the earlier record is still offered');

  // The folder went, and the earlier record with it: its value was put back too, and the message says so (a count only).
  r = rig({ env: { records: [{ id: OLD, at: Math.floor(Date.UTC(2026, 11, 28, 9) / 1000), state: 'open', rows: 3 }] } });
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = (plan) => {
    r.env.records = [];
    return { ok: true, record: null, rows: plan.rows.map((x, i) => ({ id: x.id, result: 'refused', why: i < 1 ? 'lost-back' : 'lost' })), restore: { asked: false, made: false, switchedOn: false }, stopped: 'lost', also: 1 };
  };
  res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  assert.strictEqual(res.error, 'The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed. The change already made was put straight back, so nothing is changed now. One setting switched off by an earlier run was put back as well, because the undo record for it is no longer on this PC. Check the Windows drive has free space, press Refresh, then choose again.');
  assert.strictEqual((await r.call('lowspec:status')).data.waiting.putBack, null);
});

test('put back where Windows will not say whether System Restore is still on: the result says the record stays, and it is offered again', async () => {
  const r = await upToRestart();
  await r.call('lowspec:list');
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [{ kind: 'fixed', id: 'widgets', scope: 'machine', result: 'back', why: '', other: false, parts: ['back'] }], restore: { freq: 'none', systemRestore: 'left' }, saved: true, state: 'open' });
  const res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(res.data.extra, ['System Restore was switched on for the restore point, and Windows will not say whether it is still on, so it was not switched off. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again.']);
  assert.strictEqual(res.data.stillOpen, true);
  assert.strictEqual(res.data.recordId, REC);
});

test('apply where every row was refused but a restore point was made and System Restore switched on: the result does not say "Nothing was changed"', async () => {
  const r = rig({ env: { restoreOn: null } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const ids = tickedIds(list);
  r.env.refuse = ids.slice();
  const res = await r.call('lowspec:apply', { ids, restorePoint: true });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.changed.length, 0);
  assert.doesNotMatch(res.data.line, /nothing was changed/i);
  assert.match(res.data.line, /^None of the chosen changes were made\. A System Restore point was made at \d\d:\d\d\. System Restore was switched on for the restore point and has been left on\./);
  // With no restore point asked for, nothing at all was done, and it still says so.
  const r2 = rig();
  await read(r2, 'before');
  const list2 = (await r2.call('lowspec:list')).data;
  r2.env.refuse = tickedIds(list2);
  const res2 = await r2.call('lowspec:apply', { ids: tickedIds(list2), restorePoint: false });
  assert.match(res2.data.line, /^Nothing was changed\./);
});

// ---- the third round, second set: what the fresh check found (each failed on the code before its fix) ----

test('put back where the setting went back but an empty key TM Toolset made would not go: it counts as put back, has a sentence of its own, and the record stays', async () => {
  const KEY = 'An empty registry key that TM Toolset made for it could not be removed. It holds nothing and changes nothing.';
  const AGAIN = ' The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
  const r = await upToRestart();
  await r.call('lowspec:list');
  // The script: Chrome's value is back as it was; the two keys made for it are still there, empty.
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [{ kind: 'fixed', id: 'chrome-bg', scope: 'machine', result: 'back', why: '', parts: ['back'], keyLeft: true, other: false }], restore: { freq: 'none', systemRestore: 'none' }, saved: true, state: 'open' });
  let res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.headline, '1 setting put back.');
  assert.match(res.data.line, / Restart to finish\.$/);
  assert.strictEqual(res.data.needsRestart, true);
  assert.deepStrictEqual(res.data.left, []);
  assert.deepStrictEqual(res.data.back, [{ name: 'Google Chrome', text: 'Our setting is removed. Chrome\u2019s own setting applies again, and \u201cManaged by your organisation\u201d goes. ' + KEY + AGAIN }]);
  assert.doesNotMatch(JSON.stringify(res.data), /did not accept the change back|To do it by hand/);
  // Not a clean finish: the mark is the warning one, and the record is kept and offered again.
  assert.strictEqual(res.data.mark, 'warn');
  assert.strictEqual(res.data.stillOpen, true);
  assert.strictEqual(res.data.recordId, REC);
  assert.strictEqual((await r.call('lowspec:status')).data.waiting.putBack.id, REC);

  // Tried again while Windows still will not remove the keys: nothing more went back, and the row says why it is still listed.
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [{ kind: 'fixed', id: 'chrome-bg', scope: 'machine', result: 'already', why: '', parts: ['already'], keyLeft: true }], restore: { freq: 'none', systemRestore: 'none' }, saved: true, state: 'open' });
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.headline, '0 settings put back. 1 left as it is.');
  assert.deepStrictEqual(res.data.left, [{ name: 'Google Chrome', text: 'The setting is already back as it was. ' + KEY + AGAIN }]);
  assert.deepStrictEqual(res.data.nothing, []);
  assert.strictEqual(res.data.needsRestart, false);
  assert.strictEqual(res.data.stillOpen, true);

  // A row where one value went back with its key left and another was changed by someone else: both are said.
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [{ kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'left', why: 'part', parts: ['back', 'changed'], keyLeft: true }], restore: { freq: 'none', systemRestore: 'none' }, saved: true, state: 'open' });
  res = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.data.left[0].text, 'Startup boost: back as it was. Staying on when closed: changed since we set it, by Windows or by someone else. That is not ours to undo, so it was left alone. ' + KEY);
  assert.strictEqual(res.data.needsRestart, true);
});

test('the after reading asks a fresh "same person?" check when the one on its way was asked before the run moved on: the dropped answer never lets a reading start for a different person', async () => {
  const DIFFERENT = 'A different person is signed in from when the changes were made. Sign in as the same person, then take the after reading.';
  let open = null;
  const r = await upToRestart(null, { sameUser: false, checkGate: new Promise((f) => { open = f; }) });
  await r.call('lowspec:list');
  // After the restart the page asks for the status: the check is asked, and Windows is slow to answer it.
  await r.call('lowspec:status');
  assert.strictEqual(r.seen.runs.filter((m) => m === 'check').length, 1);
  // "Put everything back" stops with an error part way. The record is still open, so the run is still at "after reading".
  r.env.putback = () => ({ ok: false, error: 'boom' });
  const back = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(back.ok, false);
  assert.match(back.error, /^Putting back stopped with an error part way/);
  // "Take the after reading" is pressed while that first check is still out.
  let early = null;
  const asked = r.call('lowspec:startReading', { which: 'after' });
  asked.then((x) => { early = x; });
  // (The handler reads the stick first, so it is given real time to get as far as the check.)
  const checks = () => r.seen.runs.filter((m) => m === 'check').length;
  for (let i = 0; i < 400 && checks() < 2 && early === null; i++) await new Promise((f) => setTimeout(f, 5));
  await tickImm(8);
  assert.strictEqual(early, null, 'no answer, and no reading, before a check is back');
  assert.strictEqual(r.seen.runs.includes('fair'), false);
  open();
  const res = await asked;
  assert.deepStrictEqual(res, { ok: false, error: DIFFERENT });
  await tickImm(8);
  assert.strictEqual(r.seen.runs.includes('fair'), false, 'no reading was started for the wrong person');
  assert.strictEqual(checks(), 2, 'a fresh check was asked: the old one\u2019s answer was dropped');
  const s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.stage, 'after');
  assert.strictEqual(s.reading, null);
  assert.strictEqual(s.effects.sameUser, false, 'and the page is shown the fresh answer');
});

test('the restore point cannot be made where it was not known whether System Restore was on: what Windows says afterwards is what is said, never "nothing was changed" on trust', async () => {
  const START = 'The System Restore point could not be made, so none of the changes you chose were made. ';
  // The switch-on reported an error and took all the same (the script read Windows back: on).
  const r = rig({ env: { restoreOn: null } });
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = () => ({ ok: true, record: null, rows: [], restore: { asked: true, made: false, switchedOn: true, wasOn: null, error: 'failed', srLeft: '', freqLeft: false }, stopped: 'restore' });
  let res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.error, START + 'System Restore was switched on for it and is still on. TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points, so it has been left on, which is safe. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again now that System Restore is on.');

  // The switch-on reported an error and Windows will not say whether it is on now.
  const r2 = rig({ env: { restoreOn: null } });
  await read(r2, 'before');
  list = (await r2.call('lowspec:list')).data;
  r2.env.applySteps = ['rp-failed-unsure'];
  r2.env.applyRaw = () => ({ ok: true, record: null, rows: [], restore: { asked: true, made: false, switchedOn: false, wasOn: null, error: 'failed', srLeft: 'unsure', freqLeft: false }, stopped: 'restore' });
  res = await r2.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.error, START + 'TM Toolset tried to switch System Restore on for it. Windows reported an error, and will not say whether System Restore is on now. If it is on, that is safe: TM Toolset could not be sure it was off before, so it does not switch it off. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again.');
  assert.doesNotMatch(res.error, /nothing was changed/i);
  const lines = r2.seen.events.filter((e) => e.payload && e.payload.type === 'apply').map((e) => e.payload.line);
  const hit = lines.find((l) => l.text === 'The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether System Restore is on now.');
  assert.ok(hit, JSON.stringify(lines.map((l) => l.text)));
  assert.strictEqual(hit.state, 'bad');
  assert.ok(lines.every((l) => !/Nothing was changed/.test(l.text)));

  // Known to be off before; the switch-off was asked for and Windows then will not say: not "it was not switched off".
  const r3 = rig({ env: { restoreOn: false } });
  await read(r3, 'before');
  list = (await r3.call('lowspec:list')).data;
  r3.env.applyRaw = (plan, t) => {
    r3.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 0 }];
    return { ok: true, record: REC, rows: [], restore: { asked: true, made: false, switchedOn: true, wasOn: false, error: 'failed', srLeft: 'tried', freqLeft: false }, stopped: 'restore' };
  };
  res = await r3.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.error, START + 'System Restore was off before and was switched on for the restore point. TM Toolset asked Windows to switch it off again, and Windows will not say whether it is off now. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again now that System Restore is on.');
  assert.doesNotMatch(res.error, /was not switched off/);
  assert.strictEqual((await r3.call('lowspec:status')).data.waiting.putBack.id, REC);
  // And the same at put back.
  r3.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 60, rows: [], restore: { freq: 'none', systemRestore: 'tried' }, saved: true, state: 'open' });
  res = await r3.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(res.data.extra, ['System Restore was off before the changes. TM Toolset asked Windows to switch it off again, and Windows will not say whether it is off now. It is safe to leave on. The undo record stays on this PC: \u201cPut everything back\u201d tries again.']);
  assert.strictEqual(res.data.stillOpen, true);
});

test('apply that worked but left Windows\u2019 one-a-day restore point setting lifted: the result says so, and that the record is kept for it', async () => {
  const r = rig({ env: { restoreOn: true } });
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = (plan, t) => {
    r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: plan.rows.length }];
    return { ok: true, record: REC, rows: plan.rows.map((x) => ({ id: x.id, result: 'done', why: '' })), restore: { asked: true, made: true, switchedOn: false, wasOn: true, error: '', srLeft: '', freqLeft: true }, stopped: '' };
  };
  const res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: true });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.match(res.data.line, /^The undo record is saved on this PC.* Windows\u2019 own setting for how often a restore point may be made could not be put back\. The undo record stays on this PC: \u201cPut everything back\u201d tries again\.$/);
});

test('apply: a row Windows refused whose made key would not go is said as that, and a lost record with such a key does not say "nothing is changed"', async () => {
  // 1. An ordinary Apply: the row is refused, the setting is as it was, the key is in the record.
  let r = rig();
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  const row = list.rows.find((x) => x.name === 'Widgets');
  assert.ok(row, 'Widgets is in the list');
  r.env.refuse = [row.id];
  r.env.refuseWhy = 'key';
  let res = await r.call('lowspec:apply', { ids: [row.id], restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.data.notChanged[0].text, 'Windows did not accept this, so the setting is as it was. An empty registry key that TM Toolset made for it could not be removed; it holds nothing and changes nothing. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.');
  assert.doesNotMatch(res.data.notChanged[0].text, /part-changed|nothing is recorded/);

  // 2. The record was lost, everything went straight back, one made key would not go; a record of it was kept.
  r = rig();
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  r.env.applyRaw = (plan, t) => {
    r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 1 }];
    return { ok: true, record: REC, rows: plan.rows.map((x, i) => ({ id: x.id, result: 'refused', why: i < 1 ? 'lost-back' : 'lost' })), restore: { asked: false, made: false, switchedOn: false }, stopped: 'lost', also: 0, keys: 1 };
  };
  res = await r.call('lowspec:apply', { ids: tickedIds(list), restorePoint: false });
  assert.strictEqual(res.error, 'The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed. The change already made was put straight back, so every setting is as it was. An empty registry key that TM Toolset made for one setting could not be removed. It holds nothing and changes nothing. A record of it was kept: \u201cPut everything back\u201d tries again. Check the Windows drive has free space, press Refresh, then choose again.');
  assert.doesNotMatch(res.error, /nothing is changed/i);
  assert.strictEqual((await r.call('lowspec:status')).data.waiting.putBack.id, REC);
});
