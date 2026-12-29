'use strict';
// The background reader's life: never two, killed when stopped, started again
// a few times with longer waits, then left off. A made-up spawner stands in
// for PowerShell; nothing is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const H = require('./helpers');
const { createReader, BACKOFF_MS } = require(path.join(H.MON, 'reader.js'));

function setUp(o) {
  const clock = H.fakeTimers();
  const sp = H.fakeSpawner();
  const got = { samples: [], hw: [], changes: 0 };
  const reader = createReader(Object.assign({
    spawn: sp.spawn, psPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', scriptPath: 'C:\\app\\monitor\\mon-sampler.ps1',
    cwd: 'C:\\Windows\\System32', parentPid: 4100, net: null, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    onSample: (s) => got.samples.push(s), onHardware: (h) => got.hw.push(h), onChange: () => { got.changes++; },
  }, o || {}));
  return { clock, sp, got, reader };
}
const SAMPLE = '@@SAMPLE@@{"net":null,"disks":[],"mem":{},"irq":1,"self":{"cpu":1,"ws":60}}\n';
// Time passing as it does in the app: the monitor's own tick calls check() every 2 seconds.
function pass(clock, reader, ms, each) {
  for (let t = 0; t < ms; t += 2000) { clock.advance(2000); if (each) each(t + 2000); reader.check(); }
}

test('start: one hidden PowerShell, the fixed script, no stdin, nothing from the page in its arguments', () => {
  const { sp, reader } = setUp();
  reader.setOwnPids([4100, 4101]);
  reader.start();
  assert.equal(sp.children.length, 1);
  const c = sp.last();
  assert.equal(c.cmd, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(c.args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\app\\monitor\\mon-sampler.ps1',
    '-IntervalMs', '3000', '-ParentPid', '4100', '-OwnPids', '4100,4101']);
  assert.deepEqual(c.opts, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], cwd: 'C:\\Windows\\System32' });
  assert.equal(reader.status(), 'starting');
  assert.equal(reader.hasChild(), true);
});

test('never two readers: start() again does nothing while one is running or starting', () => {
  const { sp, reader } = setUp();
  reader.start(); reader.start(); reader.start();
  assert.equal(sp.children.length, 1);
  sp.last().say('@@HELLO@@{"v":1,"ctl":false}\n' + SAMPLE);
  reader.start();
  reader.setPaused(false);
  assert.equal(sp.children.length, 1);
  assert.equal(sp.live(), 1);
  assert.equal(reader.status(), 'running');
});

test('lines: samples and the hardware read are handed on; half lines, other text and bad JSON are skipped', () => {
  const { sp, got, reader } = setUp();
  reader.start();
  const c = sp.last();
  c.say('@@HELLO@@{"v":1,"ctl":false}\r\nsome other text\n@@SAMP');
  c.say('LE@@{"irq":2}\r\n@@SAMPLE@@{broken\n@@HW@@{"cores":4}\n@@SAMPLE@@"text"\n');
  c.say(Buffer.from('@@SAMPLE@@{"irq":3,"d":"caf\u00e9"}\n', 'utf8').subarray(0, 20).toString('latin1'));
  assert.deepEqual(got.samples, [{ irq: 2 }]);
  assert.deepEqual(got.hw, [{ cores: 4 }]);
  // A character whose bytes arrive in two pieces is put back together.
  const whole = Buffer.from('@@SAMPLE@@{"d":"caf\u00e9"}\n', 'utf8');
  const { sp: sp2, got: got2, reader: r2 } = setUp();
  r2.start();
  sp2.last().stdout.emit('data', whole.subarray(0, whole.length - 4));
  sp2.last().stdout.emit('data', whole.subarray(whole.length - 4));
  assert.deepEqual(got2.samples, [{ d: 'caf\u00e9' }]);
});

test('stop: the reader is killed, no retry is left waiting, and it can be started again later', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  const c = sp.last();
  reader.stop();
  assert.equal(c.killed, true);
  assert.equal(sp.live(), 0);
  assert.equal(reader.status(), 'stopped');
  assert.equal(reader.hasChild(), false);
  assert.equal(clock.count(), 0);
  clock.advance(10 * 60000);
  assert.equal(sp.children.length, 1, 'nothing starts by itself after stop');
  reader.start();
  assert.equal(sp.children.length, 2);
});

test('stop while waiting to retry: the retry is cancelled', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  sp.last().die(1);
  assert.equal(reader.status(), 'waiting');
  assert.equal(clock.timeouts(), 1);
  reader.stop();
  assert.equal(clock.count(), 0);
  clock.advance(120000);
  assert.equal(sp.children.length, 1);
});

test('if it dies it is started again after 5, 20 and 60 seconds, then left off without any fuss', () => {
  const { clock, sp, got, reader } = setUp();
  assert.deepEqual(BACKOFF_MS, [5000, 20000, 60000]);
  reader.start();
  for (const wait of BACKOFF_MS) {
    const n = sp.children.length;
    sp.last().die(1);
    assert.equal(reader.status(), 'waiting');
    clock.advance(wait - 1);
    assert.equal(sp.children.length, n, 'not before the wait is over');
    clock.advance(1);
    assert.equal(sp.children.length, n + 1);
    assert.equal(sp.live(), 1);
  }
  sp.last().die(1);
  assert.equal(reader.status(), 'dead');
  assert.equal(clock.count(), 0, 'no timer left once it has given up');
  clock.advance(3600000);
  assert.equal(sp.children.length, 4, 'four starts in all, then none');
  assert.ok(got.changes > 0);
  // Switching the monitor off and on again gives it a fresh start.
  reader.stop();
  reader.start();
  assert.equal(sp.children.length, 5);
  assert.equal(reader.status(), 'starting');
});

test('a spawn that fails, or a missing PowerShell, counts as dying: no throw, same back-off', () => {
  const { clock, sp, reader } = setUp();
  sp.fail = 1;
  assert.doesNotThrow(() => reader.start());
  assert.equal(reader.status(), 'waiting');
  clock.advance(5000);
  assert.equal(sp.children.length, 1);
  sp.last().emit('error', new Error('ENOENT'));
  assert.equal(reader.status(), 'waiting');
  clock.advance(20000);
  assert.equal(sp.children.length, 2);
});

test('after ten minutes of good running, the retry count starts again', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  sp.last().die(1); clock.advance(5000);
  sp.last().die(1); clock.advance(20000);
  assert.equal(reader.attempts(), 2);
  sp.last().say(SAMPLE);
  clock.advance(11 * 60000);
  sp.last().die(1);
  assert.equal(reader.attempts(), 1);
  clock.advance(5000);
  assert.equal(sp.children.length, 4);
});

test('a reader that goes silent for 30 seconds is stopped and counted as having died', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  const c = sp.last();
  c.say(SAMPLE);
  pass(clock, reader, 30000);
  assert.equal(c.killed, false);
  pass(clock, reader, 2000);
  assert.equal(c.killed, true);
  assert.equal(reader.status(), 'waiting');
  assert.equal(sp.live(), 0);
});

test('waking from sleep: the time nobody was checking is not silence, so a healthy reader is kept', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  const c = sp.last();
  // Five healthy minutes: a reading every 3 seconds or so, a check every 2.
  pass(clock, reader, 300000, (t) => { if (t % 6000 === 0) c.say(SAMPLE + SAMPLE); });
  assert.equal(reader.status(), 'running');
  // Ten minutes asleep. On waking, the app's own tick runs before the reader's next line.
  clock.jump(600000);
  reader.check();
  assert.equal(c.killed, false, 'not stopped for having been asleep');
  assert.equal(reader.attempts(), 0);
  assert.equal(sp.children.length, 1);
  // Four short sleeps in a row used to end with the reader given up on for good.
  for (let i = 0; i < 4; i++) { clock.jump(45000); reader.check(); c.say(SAMPLE); pass(clock, reader, 6000); c.say(SAMPLE); }
  assert.equal(reader.status(), 'running');
  assert.equal(sp.children.length, 1);
  // Awake and really silent: 30 seconds of checks with no line still stops it.
  pass(clock, reader, 32000);
  assert.equal(c.killed, true);
  assert.equal(reader.attempts(), 1);
});

test('a slow start is given 2 minutes for its first reading, then the 30 second rule applies', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  const c = sp.last();
  c.say('@@HELLO@@{"v":1,"ctl":false}\n');     // it has started, but the first counter read is slow
  pass(clock, reader, 118000);
  assert.equal(c.killed, false, 'still loading on a slow disk: left alone');
  assert.equal(sp.children.length, 1);
  c.say(SAMPLE);
  pass(clock, reader, 30000);
  assert.equal(c.killed, false);
  pass(clock, reader, 2000);
  assert.equal(c.killed, true, 'once it has sent a reading, 30 seconds of silence is too long');
  // One that never sends anything at all is stopped after the 2 minutes.
  const two = setUp();
  two.reader.start();
  pass(two.clock, two.reader, 120000);
  assert.equal(two.sp.last().killed, false);
  pass(two.clock, two.reader, 2000);
  assert.equal(two.sp.last().killed, true);
  assert.equal(two.reader.attempts(), 1);
});

test('a reader that sent readings and then stuck is replaced by one told to leave WMI alone', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  sp.last().say(SAMPLE);
  assert.ok(!sp.last().args.includes('-NoWmi'));
  pass(clock, reader, 32000);                      // stuck (the hardware read on a PC whose WMI hangs)
  assert.equal(sp.last().killed, true);
  clock.advance(BACKOFF_MS[0]);
  assert.equal(sp.children.length, 2);
  assert.ok(sp.last().args.includes('-NoWmi'), 'the next one does not ask WMI');
  assert.ok(!sp.last().args.includes('-NoHardware'), 'it still sends what it can read without WMI');
  // One that never sent a reading was not stuck on WMI: it is started the same way again.
  const two = setUp();
  two.reader.start();
  pass(two.clock, two.reader, 122000);
  two.clock.advance(BACKOFF_MS[0]);
  assert.equal(two.sp.children.length, 2);
  assert.ok(!two.sp.last().args.includes('-NoWmi'));
});

test('switched off and on again: the hardware is read afresh, and WMI is asked again', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  sp.last().say(SAMPLE + '@@HW@@{"cores":4}\n');
  pass(clock, reader, 32000);
  clock.advance(BACKOFF_MS[0]);
  assert.ok(sp.last().args.includes('-NoHardware') && sp.last().args.includes('-NoWmi'));
  reader.stop();
  reader.start();
  assert.ok(!sp.last().args.includes('-NoHardware'), 'main forgot the hardware when it was switched off');
  assert.ok(!sp.last().args.includes('-NoWmi'));
});

test('no control pipe: the program list is switched by restarting the reader, one at a time', () => {
  const { sp, reader } = setUp();
  reader.start();
  const first = sp.last();
  first.say('@@HELLO@@{"v":1,"ctl":false}\n' + SAMPLE);
  sp.exitOnKill = false;                    // the old one takes a moment to go
  reader.setProcs(true);
  assert.equal(first.killed, true);
  assert.equal(sp.children.length, 1, 'the new one waits for the old one to go');
  first.die(0);
  assert.equal(sp.children.length, 2);
  assert.ok(sp.last().args.includes('-Procs'));
  assert.equal(reader.attempts(), 0, 'a restart on purpose is not a death');
  sp.exitOnKill = true;
  sp.last().say('@@HELLO@@{"v":1,"ctl":false}\n@@HW@@{"cores":4}\n');
  reader.setProcs(false);
  assert.equal(sp.children.length, 3);
  assert.ok(!sp.last().args.includes('-Procs'));
  assert.ok(sp.last().args.includes('-NoHardware'), 'the hardware is not read twice');
  assert.equal(sp.live(), 1);
});

test('no control pipe: the old reader never says it has gone, so after 5 seconds the new one starts anyway', () => {
  const { clock, sp, reader } = setUp();
  reader.start();
  sp.last().say('@@HELLO@@{"v":1,"ctl":false}\n');
  sp.exitOnKill = false;
  reader.setProcs(true);
  clock.advance(4000); reader.check();
  assert.equal(sp.children.length, 1);
  clock.advance(2000); reader.check();
  assert.equal(sp.children.length, 2);
});

test('no control pipe: paused means closed, and it comes back when the pause ends', () => {
  const { sp, reader } = setUp();
  reader.start();
  sp.last().say('@@HELLO@@{"v":1,"ctl":false}\n' + SAMPLE);
  reader.setPaused(true);
  assert.equal(sp.live(), 0);
  assert.equal(reader.status(), 'paused');
  reader.setPaused(true);
  reader.setPaused(false);
  assert.equal(sp.children.length, 2);
  assert.equal(sp.live(), 1);
  assert.equal(reader.attempts(), 0);
});

test('own process ids: whole numbers only, and at most 64', () => {
  const { sp, reader } = setUp();
  reader.setOwnPids([4100, '4101', -1, 1.5, null, 4102].concat(Array.from({ length: 100 }, (_, i) => 5000 + i)));
  reader.start();
  const own = sp.last().args[sp.last().args.indexOf('-OwnPids') + 1].split(',');
  assert.equal(own.length, 64);
  assert.deepEqual(own.slice(0, 3), ['4100', '4102', '5000']);
  assert.ok(own.every((p) => /^\d+$/.test(p)));
});

test('with the control pipe: main sends its three lines, reads nothing back, and turns a second caller away', async () => {
  const net = require('node:net');
  const os = require('node:os');
  const sp = H.fakeSpawner();
  const reader = createReader({ spawn: sp.spawn, psPath: 'ps', scriptPath: 'x.ps1', parentPid: 1, platform: 'linux', tmpdir: os.tmpdir, env: { PATH: '/made/up' } });
  reader.setOwnPids([4100]);
  reader.start();
  for (let i = 0; i < 200 && !sp.children.length; i++) await new Promise((r) => setTimeout(r, 5));
  const c = sp.last();
  const pipe = c.args[c.args.indexOf('-Pipe') + 1];
  assert.match(pipe, /tmmon-[0-9a-f]{32}\.sock$/);
  // The reader's word is in its environment only, never among its arguments.
  const word = c.opts.env.TM_MON_TOKEN;
  assert.match(word, /^[0-9a-f]{48}$/);
  assert.deepEqual(c.opts.env, { PATH: '/made/up', TM_MON_TOKEN: word });
  assert.ok(!c.args.join(' ').includes(word));
  const lines = [];
  const sock = net.connect(pipe);
  sock.setEncoding('utf8');
  sock.on('data', (d) => lines.push(d));
  await new Promise((r) => sock.once('connect', r));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(reader.hasControl(), false, 'connected is not enough');
  assert.deepEqual(lines, [], 'nothing is sent before the word');
  sock.write(word + '\n');
  for (let i = 0; i < 200 && !reader.hasControl(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(reader.hasControl(), true);
  sock.write('own 1\nprocs 1\nanything at all\n');     // nothing sent to main is acted on
  c.say('@@HELLO@@{"v":1,"ctl":true}\n');
  reader.setProcs(true);
  reader.setPaused(true);
  reader.setPaused(false);
  for (let i = 0; i < 200 && lines.join('').split('\n').length < 12; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(lines.join('').trim().split('\n'), [
    'procs 0', 'pause 0', 'own 4100',
    'procs 1', 'pause 0', 'own 4100',
    'procs 1', 'pause 1', 'own 4100',
    'procs 1', 'pause 0', 'own 4100',
  ]);
  assert.equal(sp.children.length, 1, 'with the pipe nothing is restarted');
  // A second caller is turned away, even one that somehow knows the word.
  const second = net.connect(pipe);
  second.on('error', () => {});
  second.write(word + '\n');
  const closed = await new Promise((r) => { second.once('close', () => r(true)); second.once('error', () => r(true)); setTimeout(() => r(false), 2000); });
  assert.equal(closed, true);
  assert.equal(reader.hasControl(), true, 'the reader keeps its place');
  reader.stop();
  await new Promise((r) => { sock.once('close', r); setTimeout(r, 2000); });
  assert.equal(c.killed, true);
  assert.equal(require('node:fs').existsSync(pipe), false, 'the pipe is gone after stop');
});

test('the control pipe: another program that finds it first is sent nothing and cannot take the reader\'s place', async () => {
  const net = require('node:net');
  const os = require('node:os');
  const sp = H.fakeSpawner();
  const reader = createReader({ spawn: sp.spawn, psPath: 'ps', scriptPath: 'x.ps1', parentPid: 1, platform: 'linux', tmpdir: os.tmpdir });
  reader.setOwnPids([4100, 4101]);
  reader.start();
  for (let i = 0; i < 200 && !sp.children.length; i++) await new Promise((r) => setTimeout(r, 5));
  const c = sp.last();
  const pipe = c.args[c.args.indexOf('-Pipe') + 1];
  const word = c.opts.env.TM_MON_TOKEN;
  const got = { silent: '', wrong: '', long: '', real: '' };
  const open = (name) => new Promise((resolve) => {
    const k = net.connect(pipe);
    k.setEncoding('utf8');
    k.on('data', (d) => { got[name] += d; });
    k.on('error', () => {});
    k.shut = new Promise((r) => k.once('close', () => r(true)));
    k.once('connect', () => resolve(k));
  });
  try {
    // First to the pipe: one that only listens, one with a wrong word, one that never ends its line.
    const silent = await open('silent');
    const wrong = await open('wrong');
    wrong.write('0'.repeat(48) + '\n');
    const long = await open('long');
    long.write('a'.repeat(400));
    assert.equal(await Promise.race([wrong.shut, new Promise((r) => setTimeout(() => r(false), 1500))]), true, 'a wrong word is closed at once');
    assert.equal(await Promise.race([long.shut, new Promise((r) => setTimeout(() => r(false), 1500))]), true, 'so is a line that never ends');
    assert.equal(reader.hasControl(), false);
    // The real reader arrives later and still gets its place.
    const real = await open('real');
    real.write(word + '\r\n');
    for (let i = 0; i < 200 && !reader.hasControl(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(reader.hasControl(), true);
    reader.setProcs(true);
    for (let i = 0; i < 200 && got.real.split('\n').length < 7; i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(got.real.trim().split('\n'), ['procs 0', 'pause 0', 'own 4100,4101', 'procs 1', 'pause 0', 'own 4100,4101']);
    // The listener that said nothing is closed after 3 seconds, having been sent nothing.
    assert.equal(await Promise.race([silent.shut, new Promise((r) => setTimeout(() => r(false), 4500))]), true, 'the silent one is closed');
    assert.deepEqual([got.silent, got.wrong, got.long], ['', '', ''], 'none of them learned the app\'s process ids');
    assert.equal(reader.hasControl(), true);
    assert.equal(sp.children.length, 1, 'and the reader was never restarted');
  } finally {
    reader.stop();
  }
});

test('the control pipe: a reader whose word never arrives is not tried the same way again; the next one runs without the pipe', async () => {
  const os = require('node:os');
  const sp = H.fakeSpawner();
  const clock = H.fakeTimers();
  const reader = createReader({ spawn: sp.spawn, psPath: 'ps', scriptPath: 'x.ps1', parentPid: 1, platform: 'linux', tmpdir: os.tmpdir, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  try {
    reader.start();
    for (let i = 0; i < 200 && !sp.children.length; i++) await new Promise((r) => setTimeout(r, 5));
    const first = sp.last();
    assert.ok(first.args.includes('-Pipe'));
    // It says it connected, but main never gets its word (as if the write failed on this PC): main shuts the
    // connection, and the reader ends by itself as it does whenever the pipe closes.
    first.say('@@HELLO@@{"v":1,"ctl":true}\n');
    first.die(0);
    assert.equal(reader.status(), 'waiting');
    clock.advance(BACKOFF_MS[0]);
    assert.equal(sp.children.length, 2);
    const second = sp.last();
    assert.ok(!second.args.includes('-Pipe'), 'the second reader is not given the pipe');
    assert.equal(second.opts.env, undefined, 'and no word');
    second.say('@@HELLO@@{"v":1,"ctl":false}\n' + SAMPLE);
    assert.equal(reader.status(), 'running');
    // Without the pipe the list is switched by restarting, as on a PC where the pipe cannot be used.
    reader.setProcs(true);
    assert.equal(second.killed, true);
    assert.ok(sp.last().args.includes('-Procs') && !sp.last().args.includes('-Pipe'));
    // Switched off and on again: the pipe is given another go.
    reader.stop();
    const had = sp.children.length;
    reader.start();
    for (let i = 0; i < 200 && sp.children.length === had; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(sp.last().args.includes('-Pipe'));
  } finally {
    reader.stop();
  }
});
