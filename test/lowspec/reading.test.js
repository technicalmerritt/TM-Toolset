'use strict';
// Low-spec PC: the idle reading, on a clock the test moves by hand.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { LS, ROOT, SID, fakeClock } = require('./helpers');
const { createReading, cleanFair, median, ANTIVIRUS } = require(path.join(LS, 'reading'));
const { READING } = require(path.join(LS, 'thresholds'));
const { createShared } = require(path.join(ROOT, 'src', 'main', 'monitor', 'session'));

const GIB = 1024 ** 3;
const MIN = 60000;

// A made-up PC: restarted 5 minutes ago, signed in 4 minutes ago, nothing open.
function rig(over) {
  const clock = fakeClock();
  const t0 = clock.now();
  const env = Object.assign({
    idle: 100000, battery: false, cpu: 6, disk: 30, mem: 3.2, procs: 150, job: false, psBusy: false,
    rows: [{ exe: 'explorer.exe', cpuPct: 1 }, { exe: 'msedge.exe', cpuPct: 0 }],
    fair: { ok: true, sid: SID, signInAt: t0 - 4 * MIN, bootAt: t0 - 5 * MIN, bootType: 0, people: 1, browsers: [{ exe: 'msedge', procs: 3, windows: 0 }], startupOn: 11, startSec: 161, pendingRestart: false },
    feed: true, monitor: true,
  }, over || {});
  const seen = { opened: 0, closed: 0, fairAsks: 0, done: [], views: [] };
  let onSample = null;
  const r = createReading({
    clock,
    sampleHost: () => ({ cpuPct: env.cpu, memUsedBytes: env.mem * GIB, memTotalBytes: 3.9 * GIB }),
    ownMemBytes: () => 0.3 * GIB,
    idleSeconds: () => env.idle,
    onBattery: () => env.battery,
    fair: async () => { seen.fairAsks++; return typeof env.fair === 'function' ? env.fair() : env.fair; },
    psBusy: () => env.psBusy, jobsRunning: () => env.job, driveLetter: () => 'C:', uptimeMs: () => 5 * MIN, appStartAt: t0 - MIN,
    openMonitor: (o) => { if (!env.monitor) return null; seen.opened++; onSample = o.onSample; return { close() { seen.closed++; onSample = null; }, check() {} }; },
    keepAwake: env.keepAwake === undefined ? undefined : env.keepAwake,
    emit: (v) => seen.views.push(v),
    onDone: (which, figures, extra) => seen.done.push({ which, figures, extra }),
  });
  // The reader's samples, every 3 seconds; the PC stays untouched unless a test says otherwise.
  clock.setInterval(() => {
    env.idle += 3;
    if (env.feed && onSample) onSample({ disks: [{ letters: ['C:'], pct: env.disk }], procCount: env.procs, rows: env.rows });
  }, 3000);
  return { r, env, clock, seen, t0 };
}

test('settles until 10 minutes after sign-in, then needs 60 quiet seconds, then reads for 3 minutes', async () => {
  const { r, clock, seen } = rig();
  let v = await r.start('before');
  assert.strictEqual(v.stage, 'settling');
  assert.strictEqual(v.line, 'Waiting for the PC to settle: 4 of 10 minutes since sign-in.');
  assert.strictEqual(v.canStop, true);
  await clock.advance(5 * MIN + 50000);            // 9 min 50 s after sign-in
  assert.strictEqual(r.view().stage, 'settling');
  await clock.advance(20000);                      // 10 min 10 s
  assert.strictEqual(r.view().stage, 'quiet');
  await clock.advance(40000);                      // not yet 60 quiet seconds
  assert.strictEqual(r.view().stage, 'quiet');
  await clock.advance(30000);
  v = r.view();
  assert.strictEqual(v.stage, 'reading');
  assert.match(v.line, /^Reading the PC at idle: 1 of 3 minutes\. Leave the keyboard and mouse alone\.$/);
  await clock.advance(2 * MIN + 30000);
  assert.strictEqual(r.view().stage, 'reading');
  await clock.advance(MIN);
  v = r.view();
  assert.strictEqual(v.stage, 'done');
  assert.strictEqual(v.badge, 'Fair reading');
  assert.strictEqual(v.canStop, false);
  assert.strictEqual(seen.done.length, 1);
  assert.strictEqual(seen.done[0].which, 'before');
  assert.strictEqual(r.active(), false);
});

test('the figures are the middle values of the three minutes, not the last or the average', async () => {
  const { r, env, clock, seen } = rig();
  await r.start('before');
  await clock.advance(7 * MIN + 10000);
  assert.strictEqual(r.view().stage, 'reading');
  // One spike in the window: a mean would move, the median does not.
  env.cpu = 24; env.disk = 58; env.mem = 3.8; env.procs = 190;
  await clock.advance(6000);
  env.cpu = 6; env.disk = 30; env.mem = 3.2; env.procs = 150;
  await clock.advance(4 * MIN);
  const f = seen.done[0].figures;
  assert.deepStrictEqual({ cpu: f.cpuPct, disk: f.diskPct, mem: f.memUsedGB, total: f.memTotalGB, procs: f.procs }, { cpu: 6, disk: 30, mem: 3.2, total: 3.9, procs: 150 });
  assert.strictEqual(f.startup, 11);
  assert.strictEqual(f.startSec, 161);
  assert.strictEqual(f.mains, true);
  assert.strictEqual(f.people, 1);
  assert.strictEqual(f.touches, 0);
  assert.ok(f.afterRestartMin >= 11 && f.afterRestartMin <= 13);
  assert.deepStrictEqual(seen.done[0].extra, { seen: { edge: true, chrome: false } });
  assert.strictEqual(median([1, 100, 3]), 3);
  assert.strictEqual(median([1, 2, 3, 100]), 2.5);
  assert.strictEqual(median([]), null);
});

test('touching the keyboard or mouse starts the three minutes again', async () => {
  const { r, env, clock, seen } = rig();
  await r.start('before');
  await clock.advance(7 * MIN + 10000);
  assert.strictEqual(r.view().stage, 'reading');
  await clock.advance(2 * MIN);
  env.idle = 0;                                    // touched, 2 minutes in
  await clock.advance(10000);
  let v = r.view();
  assert.strictEqual(v.stage, 'reading');
  assert.match(v.line, /1 of 3 minutes/);
  assert.match(v.sub, /touched, so the three minutes started again/);
  await clock.advance(2 * MIN);                    // would have finished without the touch
  assert.strictEqual(r.view().stage, 'reading');
  assert.strictEqual(seen.done.length, 0);
  await clock.advance(MIN + 20000);
  v = r.view();
  assert.strictEqual(v.stage, 'done');
  assert.strictEqual(v.figures.touches, 1);
});

// Each unfair cause: no figure while it lasts, the cause is named, and the reading goes on once it clears.
const CAUSES = [
  ['Windows installing updates', 'updates', (e) => { e.rows = [{ exe: 'TiWorker.exe', cpuPct: 12 }]; }, (e) => { e.rows = [{ exe: 'explorer.exe', cpuPct: 1 }]; }],
  ['an antivirus scan', 'antivirus', (e) => { e.rows = [{ exe: 'MsMpEng.exe', cpuPct: 18 }]; }, (e) => { e.rows = []; }],
  ['the search indexer', 'indexer', (e) => { e.rows = [{ exe: 'SearchIndexer.exe', cpuPct: 9 }]; }, (e) => { e.rows = []; }],
  ['TM Toolset scanning or cleaning', 'job', (e) => { e.job = true; }, (e) => { e.job = false; }],
  ['a browser window open', 'browser', (e) => { e.fair = Object.assign({}, e.fair, { browsers: [{ exe: 'chrome', procs: 9, windows: 1 }] }); }, (e) => { e.fair = Object.assign({}, e.fair, { browsers: [] }); }],
  ['on battery', 'battery', (e) => { e.battery = true; }, (e) => { e.battery = false; }],
  ['a second person signed in', 'people', (e) => { e.fair = Object.assign({}, e.fair, { people: 2 }); }, (e) => { e.fair = Object.assign({}, e.fair, { people: 1 }); }],
];
for (const [name, id, on, off] of CAUSES) {
  test('unfair: ' + name + ' gives no figure, says why, and tries again once it stops', async () => {
    const { r, env, clock, seen } = rig();
    on(env);
    await r.start('before');
    await clock.advance(14 * MIN);                 // long past settle + quiet + three minutes
    let v = r.view();
    assert.strictEqual(v.stage, 'quiet', 'still waiting');
    assert.strictEqual(seen.done.length, 0, 'no figure');
    assert.strictEqual(v.figures, null);
    assert.strictEqual(v.cause.id, id);
    assert.strictEqual(v.line, 'No before reading yet: it would not be a fair one.');
    assert.ok(v.cause.text.length > 40 && v.cause.fix.title.length > 5);
    assert.ok(v.checks.some((c) => c.state === 'bad'), 'a check is marked');
    off(env);
    await clock.advance(6 * MIN);
    v = r.view();
    assert.strictEqual(v.stage, 'done', 'reads once the cause has gone');
    assert.strictEqual(seen.done.length, 1);
  });
}

test('unfair: a cause that starts in the middle of the three minutes throws the window away', async () => {
  const { r, env, clock, seen } = rig();
  await r.start('before');
  await clock.advance(8 * MIN);
  assert.strictEqual(r.view().stage, 'reading');
  env.battery = true;
  await clock.advance(10000);
  assert.strictEqual(r.view().stage, 'quiet');
  assert.strictEqual(r.view().cause.id, 'battery');
  await clock.advance(5 * MIN);
  assert.strictEqual(seen.done.length, 0);
});

test('unfair: not restarted. A PC that has been on for hours, or was shut down and switched on, is sent to restart first', async () => {
  const long = rig();
  long.env.fair = Object.assign({}, long.env.fair, { signInAt: long.t0 - 3 * 3600000, bootAt: long.t0 - 3 * 3600000 - MIN });
  let v = await long.r.start('before');
  assert.strictEqual(v.stage, 'restart-first');
  assert.strictEqual(v.badge, 'Restart first');
  assert.match(v.restart.text, /^This PC has been on for 3 hours?/);
  assert.match(v.restart.sub, /Use Restart, not Shut down/);
  assert.strictEqual(long.seen.opened, 0, 'no reader session is opened');
  assert.strictEqual(long.r.active(), false);
  assert.strictEqual(long.seen.done.length, 0);

  const shut = rig();
  shut.env.fair = Object.assign({}, shut.env.fair, { bootType: 1 });
  v = await shut.r.start('after');
  assert.strictEqual(v.stage, 'restart-first');
  assert.match(v.restart.text, /shut down and switched back on, not restarted/);
  assert.ok(v.checks.some((c) => c.id === 'restart' && c.state === 'bad'));
});

test('the 30-minute limit: still busy 30 minutes after sign-in, it stops with no figure and no guess', async () => {
  const { r, env, clock, seen } = rig();
  env.rows = [{ exe: 'TiWorker.exe', cpuPct: 30 }];
  await r.start('before');
  await clock.advance(25 * MIN);
  assert.strictEqual(r.view().stage, 'quiet');
  // While it is still trying, quiet is being waited for; the page is told how long it keeps trying.
  const quietOf = (view) => view.checks.find((c) => c.id === 'quiet');
  assert.strictEqual(quietOf(r.view()).state, 'wait');
  assert.strictEqual(r.view().limitMin, 30);
  await clock.advance(MIN + 10000);                // 30 min 10 s after sign-in
  const v = r.view();
  assert.strictEqual(v.stage, 'stopped');
  // It has stopped trying: quiet is a plain "no", not "waiting for", and no "busy now" figure hangs on.
  assert.deepStrictEqual({ state: quietOf(v).state, text: quietOf(v).text }, { state: 'bad', text: 'Quiet for 60 seconds' });
  assert.strictEqual(v.badge, 'No figure');
  assert.strictEqual(v.line, 'No before reading: it would not be a fair one.');
  assert.match(v.sub, /still busy 30 minutes after sign-in/);
  assert.strictEqual(v.cause.id, 'updates');
  assert.strictEqual(v.figures, null);
  assert.deepStrictEqual(v.tiles, []);
  assert.strictEqual(seen.done.length, 0);
  assert.strictEqual(seen.closed, 1, 'the reader session is closed');
  assert.strictEqual(clock.count(), 1, 'only the test feeder is left running');
});

test('the 30-minute limit also ends a reading that keeps being touched', async () => {
  const { r, env, clock, seen } = rig();
  await r.start('before');
  await clock.advance(7 * MIN + 10000);
  const poke = clock.setInterval(() => { env.idle = 0; }, 60000);
  await clock.advance(20 * MIN);
  clock.clearInterval(poke);
  const v = r.view();
  assert.strictEqual(v.stage, 'stopped');
  assert.strictEqual(v.cause, null, 'the line itself says why');
  assert.match(v.sub, /keyboard or mouse kept being used/);
  assert.strictEqual(v.figures, null);
  assert.strictEqual(seen.done.length, 0);
});

test('unknown: no program list is a block, and after 90 seconds the reading ends with a plain error', async () => {
  const { r, env, clock, seen } = rig();
  env.feed = false;
  env.fair = Object.assign({}, env.fair, { signInAt: env.fair.signInAt - 8 * MIN, bootAt: env.fair.bootAt - 8 * MIN });
  await r.start('before');
  await clock.advance(60000);
  assert.strictEqual(r.view().stage, 'quiet');
  await clock.advance(60000);
  const v = r.view();
  assert.strictEqual(v.stage, 'failed');
  assert.match(v.error, /could not read this PC\u2019s disk and running programs/);
  assert.strictEqual(seen.done.length, 0);
  assert.strictEqual(seen.closed, 1);
});

test('unknown: keyboard and mouse cannot be read, so the reading is refused at the start', async () => {
  const { r, env, seen } = rig();
  env.idle = null;
  const v = await r.start('before');
  assert.strictEqual(v.stage, 'failed');
  assert.match(v.line, /cannot tell whether the keyboard and mouse are in use/);
  assert.strictEqual(seen.opened, 0);
});

test('unknown: Windows cannot be asked at all, so it waits and asks again, and reads once it answers', async () => {
  const { r, env, clock, seen } = rig();
  const good = env.fair;
  let fails = true;
  env.fair = () => (fails ? null : good);
  env.uptime = 5 * MIN;
  await r.start('before');
  await clock.advance(12 * MIN);
  assert.strictEqual(r.view().stage, 'quiet');
  assert.strictEqual(seen.done.length, 0);
  assert.ok(seen.fairAsks > 3, 'it keeps asking');
  fails = false;
  await clock.advance(6 * MIN);
  assert.strictEqual(r.view().stage, 'done');
});

test('unknown: mains power and how Windows started do not block, and are shown as not checked', async () => {
  const { r, env, clock, seen } = rig();
  env.battery = null;
  env.fair = Object.assign({}, env.fair, { bootType: null, startSec: null });
  await r.start('before');
  await clock.advance(12 * MIN);
  const v = r.view();
  assert.strictEqual(v.stage, 'done');
  assert.strictEqual(seen.done[0].figures.mains, null);
  assert.strictEqual(seen.done[0].figures.startSec, null);
  assert.strictEqual(v.tiles.find((t) => t.id === 'start').value, 'Not read');
});

test('our own questions to Windows are left out of the samples', async () => {
  const { r, env, clock, seen } = rig();
  await r.start('before');
  await clock.advance(7 * MIN + 10000);
  env.psBusy = true; env.cpu = 90; env.disk = 95;
  await clock.advance(20000);
  env.psBusy = false; env.cpu = 6; env.disk = 30;
  await clock.advance(4 * MIN);
  assert.strictEqual(seen.done[0].figures.cpuPct, 6);
  assert.strictEqual(seen.done[0].figures.diskPct, 30);
});

test('Stop ends it with no figure and closes the reader session; a second reading can then start', async () => {
  const { r, clock, seen } = rig();
  await r.start('before');
  await clock.advance(8 * MIN);
  const v = r.stop();
  assert.strictEqual(v.stage, 'cancelled');
  assert.strictEqual(v.line, 'The reading was stopped. No figure was taken.');
  assert.strictEqual(seen.closed, 1);
  assert.strictEqual(seen.done.length, 0);
  assert.strictEqual(clock.count(), 1);
  const again = await r.start('after');
  assert.strictEqual(again.which, 'after');
  assert.strictEqual(seen.opened, 2);
  r.shutdown();
  assert.strictEqual(seen.closed, 2);
});

test('a second start while one is running does not begin again', async () => {
  const { r, clock, seen } = rig();
  await r.start('before');
  await clock.advance(MIN);
  const v = await r.start('after');
  assert.strictEqual(v.which, 'before');
  assert.strictEqual(seen.opened, 1);
});

test('no reader (the monitor could not open a session): a plain error, not a guess', async () => {
  const { r, env } = rig();
  env.monitor = false;
  const v = await r.start('before');
  assert.strictEqual(v.stage, 'failed');
  assert.match(v.line, /could not start reading/);
});

test('durations can be replaced, and the defaults are the ones in the Notes', async () => {
  assert.deepStrictEqual({ s: READING.settleMs, q: READING.quietMs, w: READING.windowMs, l: READING.limitMs }, { s: 10 * MIN, q: 60000, w: 3 * MIN, l: 30 * MIN });
  const clock = fakeClock();
  const t0 = clock.now();
  let onSample = null; let done = 0; let idle = 100000;
  const r = createReading({
    clock, T: { settleMs: 20000, quietMs: 6000, windowMs: 12000, minCpuSamples: 4, minDiskSamples: 2 },
    sampleHost: () => ({ cpuPct: 5, memUsedBytes: 3 * GIB, memTotalBytes: 4 * GIB }), idleSeconds: () => idle, onBattery: () => false,
    fair: async () => ({ ok: true, sid: SID, signInAt: t0 - 10000, bootAt: t0 - 30000, bootType: 0, people: 1, browsers: [], startupOn: 4, startSec: 40, pendingRestart: false }),
    uptimeMs: () => 30000, appStartAt: t0,
    openMonitor: (o) => { onSample = o.onSample; return { close() {}, check() {} }; },
    onDone: () => { done++; },
  });
  clock.setInterval(() => { idle += 3; if (onSample) onSample({ disks: [{ letters: ['C:'], pct: 10 }], procCount: 90, rows: [] }); }, 3000);
  await r.start('before');
  assert.strictEqual(r.view().limitMin, 30, 'the limit was not replaced');
  await clock.advance(45000);
  assert.strictEqual(done, 1);
});

test('what Windows says is checked before it is used', () => {
  assert.strictEqual(cleanFair(null), null);
  assert.strictEqual(cleanFair({ ok: false }), null);
  const f = cleanFair({ ok: true, sid: 'S-1-5-21-1-2-3-1001; rm', signInAt: 'yesterday', bootAt: 5, bootType: 9, people: -1, browsers: [{ exe: 'notepad', procs: 1, windows: 1 }, { exe: 'chrome', procs: 'x', windows: 2 }], startupOn: 1e9, startSec: null, pendingRestart: 'yes' });
  assert.deepStrictEqual(f, { hasUser: false, sid: null, signInAt: null, bootAt: null, bootType: null, people: null, browsers: [{ exe: 'chrome', procs: 0, windows: 2 }], startupOn: null, startSec: null, pendingRestart: null, updating: null });
  assert.strictEqual(cleanFair({ ok: true, updating: false }).updating, false);
  assert.strictEqual(cleanFair({ ok: true, updating: 'no' }).updating, null);
});

// ---- on top of the header monitor's reader ----

function fakeReader() {
  const calls = [];
  const st = { running: false, procs: false, paused: false };
  return {
    calls, st,
    start() { calls.push('start'); st.running = true; },
    stop() { calls.push('stop'); st.running = false; },
    setProcs(v) { calls.push('procs:' + !!v); st.procs = !!v; },
    setPaused(v) { calls.push('paused:' + !!v); st.paused = !!v; },
    setOwnPids() {}, check() { calls.push('check'); }, status: () => ({}), hasChild: () => st.running,
  };
}

test('with the header monitor off, a reading session starts the reader itself and stops it afterwards', () => {
  const reader = fakeReader();
  const shared = createShared(reader);
  assert.strictEqual(reader.st.running, false);
  const got = [];
  const s = shared.open({ onSample: (x) => got.push(x) });
  assert.strictEqual(reader.st.running, true);
  assert.strictEqual(reader.st.procs, true, 'the program list is read for the session');
  assert.strictEqual(reader.st.paused, false);
  assert.strictEqual(shared.count(), 1);
  // A sample as the reader sends it, with a field no reading needs.
  shared.fanSample({ disks: [{ n: 0, a: 40, l: ['C:'] }], procs: { rows: [{ x: 'msedge.exe', c: 3, cpu: 2, ws: 300, d: 'alex.rowan' }], tot: { c: 150, cpu: 6 } } });
  assert.strictEqual(got.length, 1);
  assert.deepStrictEqual(got[0].disks, [{ letters: ['C:'], pct: 40 }]);
  assert.strictEqual(got[0].procCount, 150);
  assert.deepStrictEqual(Object.keys(got[0].rows[0]).sort(), ['count', 'cpuPct', 'exe', 'kind', 'memMB']);
  assert.strictEqual(got[0].rows[0].exe, 'msedge.exe');
  assert.doesNotMatch(JSON.stringify(got[0]), /alex\.rowan/, 'only the fields a reading needs are passed on');
  s.close();
  assert.strictEqual(reader.st.running, false, 'the reader is stopped again: the chip was never switched on');
  assert.strictEqual(shared.count(), 0);
  s.close();
  assert.strictEqual(reader.calls.filter((c) => c === 'stop').length, 1, 'closing twice stops once');
});

test('the header monitor never hears about a session: its own wishes are kept and put back', () => {
  const reader = fakeReader();
  const shared = createShared(reader);
  const eng = shared.forEngine;
  // The chip is on, with the panel closed (no program list) and the window hidden (paused).
  eng.start(); eng.setProcs(false); eng.setPaused(true);
  const s = shared.open({ onSample() {} });
  assert.deepStrictEqual({ running: reader.st.running, procs: reader.st.procs, paused: reader.st.paused }, { running: true, procs: true, paused: false });
  // The engine changes its mind during the session: remembered, not applied over the session.
  eng.setProcs(false); eng.setPaused(true);
  assert.strictEqual(reader.st.procs, true);
  assert.strictEqual(reader.st.paused, false);
  s.close();
  assert.deepStrictEqual({ running: reader.st.running, procs: reader.st.procs, paused: reader.st.paused }, { running: true, procs: false, paused: true });
  // And the engine switching the chip off during a session does not stop the session's reader.
  const s2 = shared.open({ onSample() {} });
  eng.stop();
  assert.strictEqual(reader.st.running, true);
  s2.close();
  assert.strictEqual(reader.st.running, false);
});

test('the monitor module offers openReading, and gives nothing in TM Rescue or off Windows', () => {
  const mon = require(path.join(ROOT, 'src', 'main', 'monitor'));
  assert.strictEqual(typeof mon.openReading, 'function');
  const handlers = {};
  mon.register({ handle: (c, f) => { handlers[c] = f; } }, { isWinPE: true, platform: 'win32', getWindow: () => null, readConfig: () => ({}), updateConfig: () => {}, app: { getAppMetrics: () => [] } });
  assert.strictEqual(mon.openReading({ onSample() {} }), null);
  mon.shutdown();
});

// ---- from the three reviews ----

test('unfair: a scan by another antivirus (McAfee, Avast, Norton, Kaspersky, ESET, Bitdefender, Malwarebytes) counts as an antivirus scan', async () => {
  for (const exe of ['McShield.exe', 'AvastSvc.exe', 'AVGSvc.exe', 'NortonSecurity.exe', 'avp.exe', 'ekrn.exe', 'bdservicehost.exe', 'MBAMService.exe']) {
    assert.ok(ANTIVIRUS.includes(exe.toLowerCase()), exe);
    const { r, env, clock, seen } = rig();
    env.rows = [{ exe, cpuPct: 18 }];
    await r.start('before');
    await clock.advance(14 * MIN);
    const v = r.view();
    assert.strictEqual(v.stage, 'quiet', exe + ': still waiting');
    assert.strictEqual(v.cause.id, 'antivirus', exe);
    assert.strictEqual(seen.done.length, 0, exe + ': no figure while it scans');
    env.rows = [];
    await clock.advance(6 * MIN);
    assert.strictEqual(r.view().stage, 'done');
  }
});

test('the PC is kept awake from the start of a reading to its end, however it ends', async () => {
  const awake = { on: 0, off: 0 };
  const keepAwake = () => { awake.on++; return () => { awake.off++; }; };
  // It runs to the end.
  let x = rig({ keepAwake });
  await x.r.start('before');
  assert.deepStrictEqual(awake, { on: 1, off: 0 }, 'asked to stay awake once the wait begins');
  await x.clock.advance(5 * MIN);
  assert.deepStrictEqual(awake, { on: 1, off: 0 }, 'still held during the wait');
  await x.clock.advance(7 * MIN);
  assert.strictEqual(x.r.view().stage, 'done');
  assert.deepStrictEqual(awake, { on: 1, off: 1 }, 'let go when the reading is done');
  // Stopped by hand.
  x = rig({ keepAwake });
  await x.r.start('after');
  x.r.stop();
  assert.deepStrictEqual(awake, { on: 2, off: 2 });
  // The 30-minute limit.
  x = rig({ keepAwake, rows: [{ exe: 'TiWorker.exe', cpuPct: 12 }] });
  await x.r.start('before');
  await x.clock.advance(31 * MIN);
  assert.strictEqual(x.r.view().stage, 'stopped');
  assert.deepStrictEqual(awake, { on: 3, off: 3 });
  // Closing TM Toolset.
  x = rig({ keepAwake });
  await x.r.start('before');
  x.r.shutdown();
  assert.deepStrictEqual(awake, { on: 4, off: 4 });
  // "Restart first" never begins waiting, so nothing is held.
  x = rig({ keepAwake });
  x.env.fair = Object.assign({}, x.env.fair, { bootType: 1 });
  assert.strictEqual((await x.r.start('before')).stage, 'restart-first');
  assert.deepStrictEqual(awake, { on: 4, off: 4 });
  // A keep-awake that throws, or is missing, never stops a reading.
  x = rig({ keepAwake: () => { throw new Error('no'); } });
  await x.r.start('before');
  await x.clock.advance(12 * MIN);
  assert.strictEqual(x.r.view().stage, 'done');
});

test('"Restart first": the updates chip says only what was checked', async () => {
  const chip = async (over) => {
    const x = rig();
    x.env.fair = Object.assign({}, x.env.fair, { bootType: 1 }, over);
    const v = await x.r.start('before');
    assert.strictEqual(v.stage, 'restart-first');
    return v.checks.find((c) => c.id === 'updates') || null;
  };
  // None of Windows Update's installers is running, and no restart is waiting.
  assert.deepStrictEqual(await chip({ pendingRestart: false, updating: false }), { id: 'updates', state: 'ok', text: 'Windows is not installing updates' });
  // An installer is there (they sit idle too), or it is not known: only the restart is spoken of.
  assert.strictEqual((await chip({ pendingRestart: false, updating: true })).text, 'No update restart waiting');
  assert.strictEqual((await chip({ pendingRestart: false })).text, 'No update restart waiting');
  assert.deepStrictEqual(await chip({ pendingRestart: true, updating: false }), { id: 'updates', state: 'bad', text: 'Windows needs a restart to finish an update' });
  assert.strictEqual(await chip({ pendingRestart: null, updating: false }), null);
});
