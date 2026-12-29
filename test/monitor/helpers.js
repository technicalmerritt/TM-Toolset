'use strict';
// Stand-ins for the monitor tests: a clock with timers that only move when
// told to, a made-up PC, a made-up reader and a made-up child process. All the
// names and figures are invented.

const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..', '..');
const MON = path.join(ROOT, 'src', 'main', 'monitor');
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

function fakeTimers(start) {
  let t = start || 1700000000000;
  let seq = 0;
  const timers = new Map();
  const add = (fn, ms, every) => { const id = ++seq; timers.set(id, { fn, ms, at: t + ms, every }); return id; };
  return {
    now: () => t,
    setInterval: (fn, ms) => add(fn, ms, true),
    clearInterval: (id) => { timers.delete(id); },
    setTimeout: (fn, ms) => add(fn, ms, false),
    clearTimeout: (id) => { timers.delete(id); },
    // Moves the clock on, running each timer that falls due, in order.
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        let nextId = 0;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next.at)) { next = x; nextId = id; }
        if (!next) break;
        t = next.at;
        if (next.every) next.at += next.ms; else timers.delete(nextId);
        next.fn();
      }
      t = end;
    },
    jump(ms) { t += ms; for (const x of timers.values()) x.at = Math.max(x.at, t); },   // time passes with no timer firing (the PC slept)
    count: () => timers.size,
    intervals: () => [...timers.values()].filter((x) => x.every).length,
    timeouts: () => [...timers.values()].filter((x) => !x.every).length,
  };
}

// A made-up PC. cpu is the share of the processor in use between one read and the next.
function fakeOs(o) {
  const s = Object.assign({ threads: 8, cpu: 20, totalGB: 7.9, usedPct: 49, uptime: 3 * 86400 + 4 * 3600, model: 'Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz' }, o || {});
  let busy = 0;
  let idle = 0;
  const os = {
    s,
    calls: { cpus: 0, freemem: 0 },
    cpus() {
      os.calls.cpus++;
      busy += 2000 * s.cpu / 100;
      idle += 2000 * (100 - s.cpu) / 100;
      return Array.from({ length: s.threads }, () => ({ model: s.model, speed: 1800, times: { user: busy * 0.7, nice: 0, sys: busy * 0.3, idle, irq: busy * 0.05 } }));
    },
    totalmem: () => Math.round(s.totalGB * GIB),
    freemem() { os.calls.freemem++; return Math.floor(s.totalGB * GIB * (100 - s.usedPct) / 100); },
    uptime: () => s.uptime,
  };
  return os;
}

function fakeApp(list) {
  const app = {
    calls: 0,
    metrics: list || [
      { pid: 4100, type: 'Browser', cpu: { percentCPUUsage: 0.4 }, memory: { workingSetSize: 90000, privateBytes: 80000 } },
      { pid: 4101, type: 'GPU', cpu: { percentCPUUsage: 0.1 }, memory: { workingSetSize: 60000, privateBytes: 40000 } },
      { pid: 4102, type: 'Tab', cpu: { percentCPUUsage: 0.5 }, memory: { workingSetSize: 110000, privateBytes: 84800 } },
    ],
    getAppMetrics() { app.calls++; return app.metrics; },
  };
  return app;
}

function fakeReader() {
  const r = {
    log: [], state: 'stopped', child: false, procs: false, paused: false, own: [],
    // Like the real one: start() does nothing while it is already wanted.
    start() { if (r.state !== 'stopped') { r.log.push('start-ignored'); return; } r.log.push('start'); r.state = 'starting'; r.child = true; },
    stop() { r.log.push('stop'); r.state = 'stopped'; r.child = false; },
    setProcs(on) { r.log.push('procs ' + on); r.procs = on; },
    setPaused(on) { r.log.push('paused ' + on); r.paused = on; },
    setOwnPids(list) { r.own = list.slice(); },
    check() { r.log.push('check'); },
    status: () => r.state,
    hasChild: () => r.child,
    count: (what) => r.log.filter((x) => x === what).length,
  };
  return r;
}

function fakePower() {
  const e = new EventEmitter();
  e.total = () => e.listenerCount('resume') + e.listenerCount('unlock-screen');
  return e;
}

// A made-up child process, and a spawner that hands them out.
function fakeSpawner() {
  const sp = {
    children: [],
    fail: 0,           // the next n spawns throw
    spawn(cmd, args, opts) {
      if (sp.fail > 0) { sp.fail--; throw new Error('spawn failed'); }
      const c = new EventEmitter();
      c.cmd = cmd; c.args = args; c.opts = opts; c.killed = false; c.alive = true;
      c.stdout = new EventEmitter();
      c.kill = () => { c.killed = true; if (c.alive && sp.exitOnKill) { c.alive = false; c.emit('exit', null, 'SIGTERM'); } return true; };
      c.say = (text) => c.stdout.emit('data', Buffer.from(text, 'utf8'));
      c.die = (code) => { if (c.alive) { c.alive = false; c.emit('exit', code === undefined ? 1 : code, null); } };
      sp.children.push(c);
      return c;
    },
    exitOnKill: true,
    live: () => sp.children.filter((c) => c.alive).length,
    last: () => sp.children[sp.children.length - 1],
  };
  return sp;
}

// Points for a reading: one every stepSec, the last one at `now`.
function points(now, sec, value, o) {
  const step = ((o && o.stepSec) || 2) * 1000;
  const out = [];
  for (let t = now - sec * 1000; t <= now; t += step) {
    const p = { t, v: typeof value === 'function' ? value(t) : value };
    if (o && o.job) p.job = true;
    out.push(p);
  }
  return out;
}

// A sample as the reader writes it, with things planted that must never come out.
const PLANTED = ['C:\\Users\\Alex Rowan', 'Alex Rowan', 'AppData', 'DESKTOP-7Q2K', 'Invoice 48213', '--user-data-dir', '192.168.1.44', 'AA-BB-CC-DD-EE-FF', 'Intel(R) Wi-Fi 6 AX201', 'ROWAN-DATA'];
function readerSample(o) {
  const x = Object.assign({ disk: 4, cp: 41, pf: 3, irq: 1, rx: 150000, tx: 12500, procs: null }, o || {});
  const s = {
    net: { rx: x.rx, tx: x.tx, n: 2, name: 'Intel(R) Wi-Fi 6 AX201', ip: '192.168.1.44', mac: 'AA-BB-CC-DD-EE-FF' },
    disks: [{ n: 0, l: ['C:'], a: x.disk, label: 'ROWAN-DATA' }, { n: 1, l: [], a: 0 }],
    mem: { cp: x.cp, pf: x.pf, cb: 3.5e9, cl: 8.5e9 },
    irq: x.irq,
    self: { cpu: 500, ws: 60 },
    pc: 'DESKTOP-7Q2K',
    user: 'Alex Rowan',
  };
  if (x.procs) s.procs = x.procs;
  return s;
}
// A program list as the reader writes it (plus planted fields).
function readerProcs(rows, extra) {
  return Object.assign({
    rows: rows.map((r) => Object.assign({ c: 1, cpu: 0, ws: 10, cm: 20, top: 20, k: 'p', pid: 4242, path: 'C:\\Users\\Alex Rowan\\AppData\\Local\\x.exe', title: 'Invoice 48213 - Alex Rowan', cmd: '--user-data-dir=C:\\Users\\Alex Rowan', user: 'DESKTOP-7Q2K\\Alex Rowan' }, r)),
    tot: { c: 200, cpu: rows.reduce((a, r) => a + (r.cpu || 0), 0) + 2 },
    own: { c: 6, cpu: 1, ws: 190, cm: 260 },
    svc: ['SysMain', 'wuauserv'],
  }, extra || {});
}

module.exports = { ROOT, MON, GIB, MIB, fakeTimers, fakeOs, fakeApp, fakeReader, fakePower, fakeSpawner, points, readerSample, readerProcs, PLANTED };
