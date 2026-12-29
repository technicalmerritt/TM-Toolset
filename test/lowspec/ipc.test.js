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
    refuse: [], rpFails: false, edgeBackground: true, listOk: true, record: REC, checkRows: null, sameUser: true,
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
    onedrive: { desktop: true, documents: true, pictures: true }, restore: { on: true, freeGB: 200 }, pendingRestart: false, people: 1,
    records: [], using: [{ id: 'widgets', procs: 2, mb: 150 }],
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
      if (plan.restorePoint) {
        onProgress(JSON.stringify({ c: 'sr-already' }));
        if (env.rpFails) { onProgress(JSON.stringify({ c: 'rp-failed' })); return { ok: true, record: null, rows: [], restore: { asked: true, made: false }, stopped: 'restore' }; }
        onProgress(JSON.stringify({ c: 'rp-made' }));
      }
      const rows = plan.rows.map((r) => {
        const result = env.refuse.includes(r.id) ? 'refused' : 'done';
        onProgress(JSON.stringify({ c: 'row', id: r.id, r: result }));
        return { id: r.id, result, why: result === 'refused' ? 'windows' : '' };
      });
      return { ok: true, record: rows.some((r) => r.result === 'done') ? env.record : null, rows, restore: { asked: plan.restorePoint, made: plan.restorePoint }, stopped: '' };
    }
    if (mode === 'check') {
      return { ok: true, id: arg('-RecordId'), rows: env.checkRows || [
        { kind: 'startup', place: 'urun', name: 'Spotify', scope: 'user', set: true, running: false, label: 'Spotify' },
        { kind: 'startup', place: 'urun', name: 'Steam', scope: 'user', set: true, running: false, label: 'Steam' },
        { kind: 'fixed', id: 'widgets', scope: 'machine', set: true, running: false },
        { kind: 'fixed', id: 'edge-bg', scope: 'machine', set: true, running: true },
      ], sameUser: env.sameUser };
    }
    if (mode === 'attach') { seen.attached = JSON.parse(Buffer.from(arg('-PlanB64'), 'base64').toString('utf8')); return { ok: true }; }
    if (mode === 'putback') {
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
    spawn: (exe, args, opts) => { seen.spawned.push({ exe, args, opts, saved: fs.existsSync(path.join(dir, FILE)) ? fs.readFileSync(path.join(dir, FILE), 'utf8') : '' }); return { once(ev, fn) { if (ev === 'spawn') setImmediate(fn); }, unref() {} }; },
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
  assert.deepStrictEqual(Object.keys(s).sort(), ['after', 'applied', 'applyResult', 'available', 'back', 'backResult', 'band', 'before', 'busy', 'detect', 'effects', 'intro', 'leaveOut', 'noAfter', 'reading', 'reason', 'run', 'stage', 'stepper', 'waiting'].sort());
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
  assert.strictEqual(res.error, 'That undo record was not found on this PC. Open Low-spec PC again, then try once more.');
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
  assert.match((await r.call('lowspec:result')).data.syncroNote, /Later put back: 3 put back, 1 left as it is\./);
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
  const allowed = new Set(['v', 'pcs', 'pc-one', 'updatedAt', 'run', 'before', 'after', 'noAfter', 'parts', 'seen', 'applied', 'back', 'leaveOut', 'at', 'memUsedGB', 'memTotalGB', 'cpuPct', 'diskPct', 'procs', 'startup', 'startSec', 'afterRestartMin', 'mains', 'people', 'ownMemGB', 'touches', 'memGB', 'driveKind', 'driveGB', 'edge', 'chrome', 'record', 'done', 'refused', 'already', 'extras', 'restorePoint', 'restoreAt', 'left']);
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
