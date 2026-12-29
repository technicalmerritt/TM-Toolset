'use strict';
// The engine: off means off, paused while the window is hidden, the header
// states over time, the panel, TM Rescue, and the copy kept for Ask Claude.
// A made-up PC and a made-up reader; a clock that only moves when told to.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const H = require('./helpers');
const { createEngine, TICK_MS } = require(path.join(H.MON, 'engine.js'));

async function setUp(o) {
  const opt = o || {};
  const clock = H.fakeTimers();
  const os = H.fakeOs(opt.os);
  const app = H.fakeApp();
  const reader = opt.reader === null ? null : H.fakeReader();
  const power = H.fakePower();
  const sent = [];
  const saved = [];
  const s = { clock, os, app, reader, power, sent, saved, job: false, saveFails: false };
  s.engine = createEngine({
    os, app, now: clock.now, setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    jobsRunning: () => s.job, isWinPE: !!opt.rescue, reader, powerMonitor: power,
    readEnabled: async () => { if (opt.readThrows) throw new Error('stick gone'); return opt.saved !== false; },
    saveEnabled: async (on) => { if (s.saveFails) throw new Error('stick is write-protected'); saved.push(on); return true; },
    send: (p) => sent.push(p),
  });
  await s.engine.init();
  if (opt.start !== false) await s.engine.start();
  s.last = () => sent[sent.length - 1];
  // Lets time pass, with the reader sending a sample every 3 seconds.
  s.run = (sec, sample) => {
    for (let i = 0; i < sec; i++) {
      clock.advance(1000);
      if (reader && sample !== null && (clock.now() / 1000) % 3 === 0) s.engine.onSample(typeof sample === 'function' ? sample() : (sample || H.readerSample()));
    }
  };
  return s;
}

test('on by default: one timer, a reading every 2 seconds, the reader started once', async () => {
  const s = await setUp();
  assert.equal(TICK_MS, 2000);
  assert.equal(s.clock.intervals(), 1);
  assert.equal(s.clock.timeouts(), 0);
  assert.equal(s.reader.count('start'), 1);
  assert.equal(s.power.total(), 2);
  s.run(10);
  assert.equal(s.sent.length, 6, 'the first at once, then one every 2 seconds');
  const p = s.last();
  assert.deepEqual([p.v, p.enabled, p.mode, p.basicReason, p.paused], [1, true, 'full', null, false]);
  assert.deepEqual(p.header.cpu, { pct: 20, state: 'ok' });
  assert.deepEqual([p.header.mem.pct, p.header.mem.usedGB, p.header.mem.totalGB, p.header.mem.state], [49, 3.9, 7.9, 'ok']);
  assert.deepEqual(p.header.disk, { pct: 4, state: 'ok' });
  assert.deepEqual(p.header.net, { downMbps: 1.2, upMbps: 0.1 });
  assert.equal(p.header.overall, 'measuring');
  assert.equal(p.summary.lines[0].title, 'Still measuring');
  assert.deepEqual(p.hardware, { cpuName: 'Intel Core i5-8250U', cpuShort: 'i5-8250U', threads: 8, cores: null, memTotalBytes: Math.round(7.9 * H.GIB), usableGB: 7.9, fittedGB: null, uptimeSec: 273600, uptimeText: '3 days 4 hours' });
  assert.deepEqual(p.own, { cpuPct: 1, memMB: 260, processes: 4, state: 'ok', source: 'app' }, 'the app plus its background reader');
  assert.equal(p.programs, null);
  assert.equal(p.programsState, 'closed');
  assert.deepEqual(s.reader.own, [4100, 4101, 4102]);
});

test('after 30 seconds of readings: Nothing flagged', async () => {
  const s = await setUp();
  s.run(28);
  assert.equal(s.last().header.overall, 'measuring');
  s.run(4);
  assert.equal(s.last().header.overall, 'ok');
  assert.equal(s.last().summary.lines[0].title, 'Nothing flagged');
  assert.deepEqual(s.last().summary.buttons, []);
  assert.deepEqual(s.last().avg, { windowSec: 60, cpuPct: 20, memPct: 49, memUsedGB: 3.9, memTotalGB: 7.9, commitPct: 41, pagefilePct: 3, disk: { pct: 4, drive: 'C:', kind: null }, net: { downMbps: 1.2, upMbps: 0.1 }, irqPct: 1 });
});

test('off means off: no timer, no reader, no listener, nothing read, and the page is told at once', async () => {
  const s = await setUp();
  s.run(40);
  const r = await s.engine.setEnabled(false);
  assert.deepEqual(r, { v: 1, enabled: false, mode: 'off', saved: true });
  assert.deepEqual(s.saved, [false]);
  assert.deepEqual(s.last(), { v: 1, enabled: false, mode: 'off' });
  assert.equal(s.clock.count(), 0, 'no timer of any kind');
  assert.equal(s.reader.count('stop'), 1);
  assert.equal(s.reader.child, false);
  assert.equal(s.power.total(), 0);
  assert.equal(s.engine.isRunning(), false);
  assert.equal(s.engine.isEngaged(), false);
  const before = { cpus: s.os.calls.cpus, free: s.os.calls.freemem, app: s.app.calls, sent: s.sent.length, log: s.reader.log.length };
  s.clock.advance(600000);
  s.engine.onSample(H.readerSample());
  s.engine.onHardware({ cores: 4 });
  s.engine.setVisible(false); s.engine.setVisible(true);
  s.engine.setPanel(true);
  s.power.emit('resume');
  assert.deepEqual({ cpus: s.os.calls.cpus, free: s.os.calls.freemem, app: s.app.calls, sent: s.sent.length, log: s.reader.log.length }, before, 'nothing is read, sent or started while off');
  assert.deepEqual(s.engine.getState(), { v: 1, enabled: false, mode: 'off' });
  assert.equal(s.engine.askSnapshot(), null, 'nothing is kept for Ask Claude');
});

test('switched back on: it starts again from nothing', async () => {
  const s = await setUp();
  s.run(40);
  await s.engine.setEnabled(false);
  const r = await s.engine.setEnabled(true);
  assert.equal(r.enabled, true);
  assert.equal(r.saved, true);
  assert.deepEqual(s.saved, [false, true]);
  assert.equal(s.clock.intervals(), 1);
  assert.equal(s.reader.count('start'), 2);
  assert.equal(s.last().header.overall, 'measuring');
  await s.engine.setEnabled(true);
  assert.equal(s.clock.intervals(), 1, 'never two timers');
  assert.equal(s.reader.count('start'), 2);
});

test('saved as off: nothing ever starts', async () => {
  const s = await setUp({ saved: false });
  s.clock.advance(60000);
  assert.equal(s.clock.count(), 0);
  assert.equal(s.reader.log.length, 0);
  assert.equal(s.os.calls.cpus, 0);
  assert.equal(s.app.calls, 0);
  assert.equal(s.sent.length, 0);
  assert.equal(s.power.total(), 0);
  assert.deepEqual(s.engine.getState(), { v: 1, enabled: false, mode: 'off' });
});

test('the saved choice cannot be read: on. The choice cannot be saved: it still applies for this run', async () => {
  const s = await setUp({ readThrows: true });
  assert.equal(s.engine.getState().enabled, true);
  assert.equal(s.clock.intervals(), 1);
  s.saveFails = true;
  const r = await s.engine.setEnabled(false);
  assert.deepEqual(r, { v: 1, enabled: false, mode: 'off', saved: false });
  assert.equal(s.clock.count(), 0);
});

test('nothing runs before the window has been shown', async () => {
  const s = await setUp({ start: false });
  s.clock.advance(30000);
  assert.equal(s.clock.count(), 0);
  assert.equal(s.reader.log.length, 0);
  assert.equal(s.os.calls.cpus, 0);
  const st = s.engine.getState();
  assert.deepEqual([st.enabled, st.mode, st.basicReason, st.header, st.paused], [true, 'basic', 'starting', null, true]);
  await s.engine.start();
  assert.equal(s.clock.intervals(), 1);
});

test('paused while the window is minimised or hidden: no timer, the reader told to stop reading', async () => {
  const s = await setUp();
  s.run(40);
  s.engine.setVisible(false);
  assert.equal(s.clock.count(), 0);
  assert.equal(s.reader.paused, true);
  assert.equal(s.engine.getState().paused, true);
  const before = s.os.calls.cpus;
  s.clock.advance(300000);
  s.engine.onSample(H.readerSample());
  assert.equal(s.os.calls.cpus, before);
  assert.equal(s.power.total(), 2, 'still listening for a wake while paused');
  s.engine.setVisible(true);
  assert.equal(s.clock.intervals(), 1);
  assert.equal(s.reader.paused, false);
  assert.equal(s.reader.count('start'), 1, 'the reader is not started a second time');
  // The old readings are five minutes stale: start measuring again, and do not call it a wake.
  s.run(4);
  assert.equal(s.last().header.overall, 'measuring');
  assert.equal(s.last().paused, false);
  s.run(30);
  assert.equal(s.last().header.overall, 'ok');
});

test('hidden before it ever started: starts when the window comes back', async () => {
  const s = await setUp({ start: false });
  s.engine.setVisible(false);
  await s.engine.start();
  assert.equal(s.clock.count(), 0);
  assert.equal(s.reader.log.length, 0);
  s.engine.setVisible(true);
  assert.equal(s.clock.intervals(), 1);
});

test('shutdown: everything stops and a late start does nothing', async () => {
  const s = await setUp({ start: false });
  s.engine.shutdown();
  await s.engine.start();
  assert.equal(s.clock.count(), 0);
  const t = await setUp();
  t.engine.shutdown();
  assert.equal(t.clock.count(), 0);
  assert.equal(t.reader.count('stop'), 1);
  assert.equal(t.power.total(), 0);
  assert.equal(t.engine.askSnapshot(), null);
});

test('processor: amber after a minute at 86%, red after three at 95%, and the chip says which', async () => {
  const s = await setUp({ os: { cpu: 86 } });
  s.run(50);
  assert.equal(s.last().header.cpu.state, 'ok');
  s.run(12);
  assert.deepEqual(s.last().header.cpu, { pct: 86, state: 'amber' });
  assert.equal(s.last().header.overall, 'amber');
  assert.equal(s.last().summary.lines[0].title, 'The processor has averaged 86% for a minute');
  assert.deepEqual(s.last().summary.buttons, ['ask', 'taskmgr']);
  s.os.s.cpu = 96;
  s.run(200);
  assert.equal(s.last().header.cpu.state, 'red');
  assert.equal(s.last().header.overall, 'red');
});

test('memory 92% full for 2 minutes: red, with how long it has lasted', async () => {
  const s = await setUp({ os: { usedPct: 92 } });
  s.run(100, () => H.readerSample({ cp: 60 }));
  assert.equal(s.last().header.mem.state, 'ok');
  s.run(140, () => H.readerSample({ cp: 60 }));
  assert.deepEqual([s.last().header.mem.pct, s.last().header.mem.state, s.last().header.overall], [92, 'red', 'red']);
  assert.equal(s.last().summary.lines[0].title, 'Memory is 92% full');
  assert.match(s.last().summary.lines[0].detail, /^Memory has been 92% full for 4 minutes, so the PC is likely to feel slow\.$/);
});

test('committed memory at 90% of the limit: red straight away (once the first 30 seconds have passed)', async () => {
  const s = await setUp();
  s.run(36, () => H.readerSample({ cp: 93 }));
  assert.equal(s.last().header.mem.state, 'red');
  assert.equal(s.last().summary.lines[0].title, 'Committed memory is at 93% of the limit');
});

test('disk and drivers come from the reader: amber and red on their own readings', async () => {
  const s = await setUp();
  s.engine.onHardware({ cores: 4, threads: 8, fitted: 8 * H.GIB, disks: [{ n: 0, k: 'hdd' }] });
  s.run(70, () => H.readerSample({ disk: 100, irq: 18 }));
  assert.deepEqual(s.last().header.disk, { pct: 100, state: 'amber' });
  assert.deepEqual(s.last().header.irq, { pct: 18, state: 'amber' });
  s.run(130, () => H.readerSample({ disk: 100, irq: 18 }));
  assert.equal(s.last().header.disk.state, 'red');
  const top = s.last().summary;
  assert.equal(top.lines[0].title, 'The disk has been flat out for 3 minutes');
  assert.equal(top.lines[0].detail, 'Drive C: is a hard disk at 100% busy, so everything is likely to be slow.');
  assert.deepEqual(top.buttons, ['ask', 'drives']);
  assert.equal(s.last().hardware.cores, 4);
  assert.equal(s.last().hardware.fittedGB, 8);
  assert.deepEqual(s.last().avg.disk, { pct: 100, drive: 'C:', kind: 'hard disk' });
});

test('while TM Toolset runs a job: the processor is held (blue), and stays held until a clean minute has passed', async () => {
  const s = await setUp({ os: { cpu: 91 } });
  s.job = true;
  s.run(70);
  const p = s.last();
  assert.deepEqual(p.header.cpu, { pct: 91, state: 'held' });
  assert.equal(p.header.tmJob, true);
  assert.equal(p.header.overall, 'ok');
  assert.deepEqual([p.summary.lines[0].title, p.summary.lines[0].detail], ['TM Toolset is running a job, so this is expected', 'Processor 91%. It usually settles when the job ends.']);
  s.job = false;
  s.run(30);
  assert.equal(s.last().header.cpu.state, 'held', 'the last minute still holds the job');
  s.run(40);
  assert.equal(s.last().header.cpu.state, 'amber', 'a clean minute at 91%: now it is a warning');
});

test('just restarted: no verdict for 5 minutes', async () => {
  const s = await setUp({ os: { uptime: 100, cpu: 99 } });
  s.run(80);
  assert.equal(s.last().header.overall, 'settling');
  assert.equal(s.last().header.cpu.state, 'ok');
  assert.equal(s.last().summary.lines[0].title, 'Windows restarted 1 minute ago');
  s.os.s.uptime = 400;
  s.run(4);
  assert.equal(s.last().header.overall, 'amber');
});

test('Fast Startup: Windows says it has been up for days, but someone signed in 2 minutes ago, so no verdict yet', async () => {
  // Shut down and switched on again: Windows' up-time carries on from before. The reader says when someone signed in.
  const s = await setUp({ os: { uptime: 6 * 86400, cpu: 99 } });
  s.run(40);
  s.engine.onHardware({ cores: 4, threads: 8, fitted: 8589934592, disks: [], signin: 120 });
  s.run(60);
  let p = s.last();
  assert.equal(p.header.overall, 'settling', 'a busy processor just after signing in is not flagged');
  assert.equal(p.header.cpu.state, 'ok');
  assert.deepEqual(p.summary.lines, [{ kind: 'settling', tone: 'info', icon: 'info', title: 'Someone signed in to this PC 3 minutes ago',
    detail: 'It is still settling. No verdict for 5 minutes after a restart, signing in, waking from sleep or unlocking.' }]);
  assert.equal(p.hardware.uptimeText, '6 days', "the time since the last restart is still Windows' own figure");
  assert.equal(s.engine.askSnapshot().settling, 'signin');
  // Five minutes after the sign-in the hold ends by itself.
  s.run(125);
  p = s.last();
  assert.equal(p.header.overall, 'red');
  // A real restart is called a restart, even though a sign-in followed it.
  const r = await setUp({ os: { uptime: 100, cpu: 99 } });
  r.run(40);
  r.engine.onHardware({ signin: 20 });
  r.run(20);
  assert.equal(r.last().summary.lines[0].title, 'Windows restarted 1 minute ago');
  // Signed in long ago, or the reader could not tell: no hold.
  for (const hw of [{ signin: 7200 }, { cores: 4 }]) {
    const q = await setUp({ os: { uptime: 6 * 86400, cpu: 99 } });
    q.run(40);
    q.engine.onHardware(hw);
    q.run(40);
    assert.equal(q.last().header.overall, 'amber');
  }
  // Switched off: the sign-in time is forgotten with everything else.
  await s.engine.setEnabled(false);
  await s.engine.setEnabled(true);
  s.run(40);
  assert.notEqual(s.last().header.overall, 'settling');
});

test('waking and unlocking: no verdict for 5 minutes, and a silence we did not cause counts as a wake', async () => {
  const s = await setUp({ os: { cpu: 99 } });
  s.run(70);
  assert.equal(s.last().header.overall, 'amber');
  s.power.emit('unlock-screen');
  s.run(4);
  assert.equal(s.last().header.overall, 'settling');
  assert.equal(s.last().summary.lines[0].title, 'This PC was unlocked less than a minute ago');
  s.run(300);
  assert.notEqual(s.last().header.overall, 'settling');
  s.power.emit('resume');
  s.run(2);
  assert.match(s.last().summary.lines[0].title, /^This PC woke from sleep/);
  // No power event at all, but the clock jumped two hours: the PC slept.
  const t = await setUp();
  t.run(40);
  t.clock.jump(7200000);
  t.run(40);
  assert.equal(t.last().header.overall, 'settling');
  assert.match(t.last().summary.lines[0].title, /^This PC woke from sleep/);
});

test('TM Rescue: processor and memory only, no reader at all', async () => {
  const s = await setUp({ rescue: true });
  s.run(40);
  const p = s.last();
  assert.deepEqual([p.mode, p.basicReason], ['basic', 'rescue']);
  assert.deepEqual([p.header.disk, p.header.net, p.header.irq], [null, null, null]);
  assert.equal(p.header.cpu.pct, 20);
  assert.equal(p.header.overall, 'ok');
  assert.deepEqual([p.avg.disk, p.avg.net, p.avg.commitPct, p.avg.pagefilePct], [null, null, null, null]);
  assert.equal(s.reader.log.length, 0, 'the reader is never touched in TM Rescue');
  assert.equal(p.own.processes, 3);
  s.engine.setPanel(true);
  s.run(40);
  assert.equal(s.last().programsState, 'none');
  assert.equal(s.last().programs, null);
  assert.equal(s.engine.askSnapshot().basic, true);
  assert.equal(s.engine.askSnapshot().programs, null);
});

test('the reader is dead, late or silent: processor and memory only, no error', async () => {
  const s = await setUp();
  s.run(40, null);                               // it never says anything
  assert.deepEqual([s.last().mode, s.last().basicReason], ['basic', 'starting']);
  assert.equal(s.last().header.disk, null);
  assert.equal(s.last().header.overall, 'ok');
  s.run(12);
  assert.equal(s.last().mode, 'full');
  s.run(14, null);                               // it stops
  assert.deepEqual([s.last().mode, s.last().header.disk, s.last().header.net], ['basic', null, null]);
  s.reader.state = 'dead';
  s.run(4, null);
  assert.deepEqual([s.last().mode, s.last().basicReason], ['basic', 'reader']);
  assert.ok(s.reader.count('check') > 10, 'the reader is checked on the same timer, not one of its own');
  // No reader at all (not Windows).
  const t = await setUp({ reader: null });
  t.run(40);
  assert.deepEqual([t.last().mode, t.last().basicReason], ['basic', 'reader']);
});

const VIEW5 = () => H.readerProcs([
  { n: 'chrome', x: 'chrome.exe', c: 38, cpu: 19, ws: 3174, cm: 5734, top: 900, d: 'Google Chrome', w: 'programs' },
  { n: 'Memory Compression', c: 1, cpu: 0, ws: 1130, cm: 0, k: 'c' },
  { n: 'svchost', x: 'svchost.exe', c: 61, cpu: 1, ws: 430, cm: 900, top: 120, d: 'Host Process for Windows Services', w: 'windows' },
  { n: 'TiWorker', x: 'TiWorker.exe', c: 1, cpu: 27, ws: 140, cm: 180, top: 180, d: 'Windows Modules Installer Worker', w: 'windows' },
]);

test('the panel: the program list is read only while it is open, and judged after 30 seconds', async () => {
  const s = await setUp({ os: { usedPct: 92, cpu: 58 } });
  const withProcs = () => H.readerSample({ cp: 96, pf: 81, disk: 62, rx: 50000, tx: 12500, procs: VIEW5() });
  s.run(260, () => H.readerSample({ cp: 96, pf: 81, disk: 62 }));
  assert.equal(s.last().header.mem.state, 'red');
  assert.equal(s.reader.procs, false);
  // A list that turns up while the panel is shut is ignored.
  s.engine.onSample(withProcs());
  assert.equal(s.last().programs, null);
  let st = s.engine.setPanel(true);
  assert.equal(st.panelOpen, true);
  assert.equal(st.programsState, 'waiting');
  assert.equal(s.reader.procs, true);
  assert.equal(s.last().summary.lines[0].title, 'Memory is 92% full. Working out what is using it');
  s.run(9, withProcs);
  let p = s.last();
  assert.equal(p.programsState, 'ready');
  assert.equal(p.programs.ready, false);
  assert.equal(p.programs.memShort, true);
  assert.ok(p.programs.mem.rows.every((r) => r.verdict === null), 'the list appears first, the verdicts later');
  assert.equal(p.summary.lines[0].title, 'Memory is 92% full. Working out what is using it');
  assert.deepEqual(p.own, { cpuPct: 1, memMB: 190, processes: 6, state: 'ok', source: 'list' });
  s.run(24, withProcs);
  p = s.last();
  assert.ok(p.panelOpenSec >= 30);
  assert.equal(p.programs.ready, true);
  assert.deepEqual(p.programs.mem.rows.map((r) => [r.name, r.verdict]), [['Google Chrome', 'High'], ['Memory Compression', 'Symptom'], ['Service Host', 'Nothing flagged'], ['TM Toolset', 'Normal'], ['Windows Modules Installer', 'Normal']]);
  assert.equal(p.programs.cpu.rows[0].verdict, 'Busy for now');
  assert.equal(p.summary.lines[0].title, "Chrome has asked for 5.6 GB of this PC's 7.9 GB");
  assert.equal(p.summary.lines[1].title, 'Busy for now: Windows is working on updates or repairs');
  assert.deepEqual(p.summary.buttons, ['ask', 'taskmgr']);
  // Shut: the reader is told at once, and the list is dropped.
  st = s.engine.setPanel(false);
  assert.equal(s.reader.procs, false);
  assert.deepEqual([st.panelOpen, st.programs, st.programsState], [false, null, 'closed']);
  assert.equal(st.summary.lines[0].title, 'Memory is 92% full');
});

test('the copy for Ask Claude: null until there are readings, fixed fields only, frozen when the panel shuts', async () => {
  const s = await setUp({ os: { usedPct: 92, cpu: 58, uptime: 6 * 86400 + 2 * 3600 } });
  assert.equal(s.engine.askSnapshot(), null);
  s.run(20);
  assert.equal(s.engine.askSnapshot(), null, 'still measuring');
  const withProcs = () => H.readerSample({ cp: 96, pf: 81, disk: 62, rx: 50000, tx: 12500, procs: VIEW5() });
  s.engine.onHardware({ cores: 4, threads: 8, fitted: 8 * H.GIB, disks: [{ n: 0, k: 'ssd' }] });
  s.run(240, () => H.readerSample({ cp: 96, pf: 81, disk: 62, rx: 50000, tx: 12500 }));
  let a = s.engine.askSnapshot();
  assert.equal(a.programs, null, 'the panel has not been opened');
  assert.deepEqual(a.fired, [{ id: 'mem-red', text: 'memory 92% or more in use for 2 minutes' }, { id: 'commit-red', text: 'committed memory 90% or more of the limit' }]);
  s.engine.setPanel(true);
  s.run(36, withProcs);
  a = s.engine.askSnapshot();
  assert.deepEqual(Object.keys(a).sort(), ['ageSec', 'at', 'avg', 'basic', 'basicReason', 'cores', 'fired', 'headline', 'heldBusy', 'memTotalBytes', 'memTotalGB', 'overall', 'programs', 'settling', 'threads', 'tmJob', 'uptimeSec', 'uptimeText']);
  assert.deepEqual(a.avg, { windowSec: 60, cpuPct: 58, memPct: 92, memUsedGB: 7.3, commitPct: 96, pagefilePct: 81, disk: { pct: 62, kind: 'SSD' }, net: { downMbps: 0.4, upMbps: 0.1 } });
  assert.deepEqual([a.threads, a.cores, a.memTotalGB, a.uptimeText, a.tmJob, a.overall, a.headline, a.basic], [8, 4, 7.9, '6 days 2 hours', false, 'red', 'memory 92% full', false]);
  assert.deepEqual(a.fired.map((f) => f.text), ['memory 92% or more in use for 2 minutes', 'committed memory 90% or more of the limit', "one program asking for a fifth or more of the PC's memory (chrome.exe)"]);
  assert.deepEqual(a.heldBusy, [{ exe: 'TiWorker.exe', what: 'Windows updates or repairs' }]);
  assert.equal(a.programs.sortedBy, 'asked');
  assert.deepEqual(a.programs.rows[0], { kind: 'program', exe: 'chrome.exe', description: 'Google Chrome', count: 38, cpuPct: 19, commitMB: 5734, memMB: 3174, where: 'Programs', services: [] });
  assert.deepEqual(a.programs.rows.find((r) => r.kind === 'compression'), { kind: 'compression', exe: 'Memory Compression', description: '', count: 1, cpuPct: 0, commitMB: null, memMB: 1130, where: null, services: [] });
  assert.deepEqual(a.programs.rows.find((r) => r.exe === 'svchost.exe').services, ['SysMain', 'wuauserv']);
  // Nothing planted in the reader's lines is in it, and it is a copy: changing it changes nothing here.
  const text = JSON.stringify(a) + JSON.stringify(s.sent);
  for (const planted of H.PLANTED) assert.ok(!text.includes(planted), 'leaked: ' + planted);
  assert.ok(!/4242|"pid"/.test(text));
  a.fired.length = 0; a.programs.rows.length = 0;
  assert.equal(s.engine.askSnapshot().programs.rows.length, 5);
  // The panel shuts (Ask Claude opens in its place): the readings taken with the list are kept, as they were.
  const at = s.engine.askSnapshot().at;
  s.engine.setPanel(false);
  s.run(60);
  a = s.engine.askSnapshot();
  assert.equal(a.at, at);
  assert.ok(a.ageSec >= 60 && a.ageSec < 70);
  assert.equal(a.programs.rows.length, 5);
  // Ten minutes on they are too old: the live readings, without a list.
  s.run(600);
  a = s.engine.askSnapshot();
  assert.equal(a.programs, null);
  assert.ok(a.ageSec <= 2);
  // Paused (minimised) for long enough that nothing is fresh: null.
  s.engine.setVisible(false);
  s.clock.advance(20000);
  assert.equal(s.engine.askSnapshot(), null);
});

test('a failing reading or a broken reader line never throws out of the engine', async () => {
  const s = await setUp();
  s.os.cpus = () => { throw new Error('no'); };
  s.app.getAppMetrics = () => { throw new Error('no'); };
  assert.doesNotThrow(() => s.run(10));
  assert.doesNotThrow(() => { s.engine.onSample(null); s.engine.onSample('x'); s.engine.onSample({ procs: 'x', disks: 5 }); s.engine.onHardware(7); });
  assert.equal(s.clock.intervals(), 1);
});

test("TM Toolset's own memory is judged on its row in the list while the list is up, so the warning and the row agree", async () => {
  const s = await setUp();
  // The app's own rough count says 700 MB; the list (as Task Manager would show it) says 190 MB.
  s.app.metrics = [{ pid: 4100, type: 'Browser', cpu: { percentCPUUsage: 0.4 }, memory: { workingSetSize: 716800, privateBytes: 716800 } }];
  s.run(40);
  assert.equal(s.last().own.state, 'amber', 'panel shut: the rough count is all there is');
  assert.equal(s.last().summary.lines[0].kind, 'own');
  const list = (ws) => () => H.readerSample({ procs: H.readerProcs([{ n: 'chrome', x: 'chrome.exe', c: 3, cpu: 2, ws: 300, cm: 500, top: 200, w: 'programs' }], { own: { c: 6, cpu: 1, ws, cm: ws + 70 } }) });
  s.engine.setPanel(true);
  s.run(36, list(190));
  let p = s.last();
  assert.deepEqual(p.own, { cpuPct: 1, memMB: 190, processes: 6, state: 'ok', source: 'list' });
  assert.equal(p.summary.lines[0].kind, 'ok', 'the list says 190 MB, so nothing is flagged');
  assert.equal(p.programs.mem.rows.find((r) => r.kind === 'own').verdict, 'Normal');
  // The list itself over the line: flagged, with the row's own figure.
  s.run(12, list(700));
  p = s.last();
  assert.equal(p.own.state, 'amber');
  assert.equal(p.own.memMB, 700);
  assert.equal(p.summary.lines[0].title, 'TM Toolset itself is using 700 MB of memory');
  assert.equal(p.programs.mem.rows.find((r) => r.kind === 'own').memText, '700 MB');
  assert.equal(p.programs.mem.rows.find((r) => r.kind === 'own').verdict, 'High');
});
