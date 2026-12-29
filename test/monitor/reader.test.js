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
  clock.advance(29000); reader.check();
  assert.equal(c.killed, false);
  clock.advance(2000); reader.check();
  assert.equal(c.killed, true);
  assert.equal(reader.status(), 'waiting');
  assert.equal(sp.live(), 0);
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
  const reader = createReader({ spawn: sp.spawn, psPath: 'ps', scriptPath: 'x.ps1', parentPid: 1, platform: 'linux', tmpdir: os.tmpdir });
  reader.setOwnPids([4100]);
  reader.start();
  for (let i = 0; i < 200 && !sp.children.length; i++) await new Promise((r) => setTimeout(r, 5));
  const c = sp.last();
  const pipe = c.args[c.args.indexOf('-Pipe') + 1];
  assert.match(pipe, /tmmon-[0-9a-f]{32}\.sock$/);
  const lines = [];
  const sock = net.connect(pipe);
  sock.setEncoding('utf8');
  sock.on('data', (d) => lines.push(d));
  await new Promise((r) => sock.once('connect', r));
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
  // A second caller is turned away.
  const second = net.connect(pipe);
  const closed = await new Promise((r) => { second.once('close', () => r(true)); second.once('error', () => r(true)); setTimeout(() => r(false), 2000); });
  assert.equal(closed, true);
  reader.stop();
  await new Promise((r) => { sock.once('close', r); setTimeout(r, 2000); });
  assert.equal(c.killed, true);
  assert.equal(require('node:fs').existsSync(pipe), false, 'the pipe is gone after stop');
});
