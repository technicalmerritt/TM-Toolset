'use strict';
// Tier 1: the sums done inside the app. Made-up figures throughout.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const H = require('./helpers');
const { createHostSampler, ownUse, cpuNames, uptimeText, SHORT_MAX } = require(path.join(H.MON, 'sampler.js'));

const cpus = (n, user, sys, idle, irq) => Array.from({ length: n }, () => ({ model: ' Intel(R)  Core(TM) i5-8250U CPU @ 1.60GHz ', times: { user, nice: 0, sys, idle, irq: irq || 0 } }));

test('processor: the share in use between two readings, with interrupt time not counted twice', () => {
  const seq = [cpus(4, 1000, 500, 8000, 50), cpus(4, 1700, 800, 9000, 80)];
  let i = 0;
  const s = createHostSampler({ os: { cpus: () => seq[Math.min(i++, 1)], totalmem: () => 8 * H.GIB, freemem: () => 2 * H.GIB } });
  assert.equal(s.read().cpuPct, null, 'the first reading has nothing to compare with');
  const r = s.read();
  assert.equal(r.cpuPct, 50);           // 1000 busy out of 2000: irq is already inside sys
  assert.equal(r.memPct, 75);
  assert.equal(r.memUsedBytes, 6 * H.GIB);
  assert.equal(r.memAvailBytes, 2 * H.GIB);
});

test('processor: a reading that cannot be compared is null, never a made-up number', () => {
  const run = (a, b) => { const seq = [a, b]; let i = 0; const s = createHostSampler({ os: { cpus: () => seq[i++], totalmem: () => 1, freemem: () => 0 } }); s.read(); return s.read().cpuPct; };
  assert.equal(run(cpus(4, 100, 100, 100), cpus(2, 200, 200, 200)), null, 'the number of threads changed');
  assert.equal(run(cpus(4, 100, 100, 100), cpus(4, 50, 100, 200)), null, 'a counter went backwards');
  assert.equal(run(cpus(4, 100, 100, 100), cpus(4, 100, 100, 100)), null, 'no time passed');
  assert.equal(run(cpus(4, 100, 100, 100), cpus(4, 200, 100, 100)), 100);
  assert.equal(run(cpus(4, 100, 100, 100), cpus(4, 100, 100, 300)), 0);
});

test('processor: reset() forgets the last reading; a failing os never throws', () => {
  const os = H.fakeOs({ cpu: 30 });
  const s = createHostSampler({ os });
  s.read();
  assert.equal(Math.round(s.read().cpuPct), 30);
  s.reset();
  assert.equal(s.read().cpuPct, null);
  const broken = createHostSampler({ os: { cpus() { throw new Error('no'); }, totalmem() { throw new Error('no'); }, freemem: () => 1 } });
  assert.deepEqual(broken.read(), { cpuPct: null, memTotalBytes: 0, memAvailBytes: 0, memUsedBytes: 0, memPct: null });
  assert.deepEqual(broken.info(), { cpuModel: '', threads: 0, memTotalBytes: 0 });
});

test('info: the model with spaces closed up, threads and memory', () => {
  const s = createHostSampler({ os: H.fakeOs() });
  const i = s.info();
  assert.equal(i.cpuModel, 'Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz');
  assert.equal(i.threads, 8);
  assert.equal(i.memTotalBytes, Math.round(7.9 * H.GIB));
});

test("TM Toolset's own use: the processes added up, memory in bytes, ids for main only", () => {
  const u = ownUse(H.fakeApp().metrics);
  assert.equal(u.processes, 3);
  assert.equal(Math.round(u.cpuPct * 10), 10);
  assert.equal(u.memBytes, (80000 + 40000 + 84800) * 1024);
  assert.deepEqual(u.pids, [4100, 4101, 4102]);
  // No private figure (not Windows): the working set.
  assert.equal(ownUse([{ pid: 1, cpu: { percentCPUUsage: 2 }, memory: { workingSetSize: 1000 } }]).memBytes, 1024000);
  assert.deepEqual(ownUse(null), { cpuPct: 0, memBytes: 0, processes: 0, pids: [] });
  assert.deepEqual(ownUse([null, 'x', { pid: -4, cpu: { percentCPUUsage: NaN }, memory: {} }]), { cpuPct: 0, memBytes: 0, processes: 1, pids: [] });
  assert.equal(ownUse([{ pid: 1, cpu: { percentCPUUsage: 900 }, memory: {} }]).cpuPct, 100);
});

test("the app's own memory: the smaller of what it asked for and what is in memory now", () => {
  // Electron's "private" figure on Windows is memory asked for. Much of it can be paged out or never touched.
  const m = (priv, ws) => ({ pid: 1, cpu: { percentCPUUsage: 0 }, memory: { privateBytes: priv, workingSetSize: ws } });
  assert.equal(ownUse([m(300000, 90000)]).memBytes, 90000 * 1024, 'asked for 300 MB, 90 MB in memory: 90 MB');
  assert.equal(ownUse([m(80000, 90000)]).memBytes, 80000 * 1024, 'the private part of a larger working set');
  assert.equal(ownUse([m(undefined, 90000)]).memBytes, 90000 * 1024, 'no private figure (not Windows)');
  assert.equal(ownUse([m(80000, undefined)]).memBytes, 80000 * 1024);
  // Six processes that have each asked for more than they hold stay well under the 600 MB warning.
  const six = Array.from({ length: 6 }, () => m(130000, 40000));
  assert.equal(ownUse(six).memBytes, 6 * 40000 * 1024);
});

test('processor names: the full name tidied, the short name cut by rule', () => {
  const cases = [
    ['Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz', 'Intel Core i5-8250U', 'i5-8250U'],
    ['12th Gen Intel(R) Core(TM) i7-1255U', 'Intel Core i7-1255U', 'i7-1255U'],
    ['Intel(R) Core(TM) Ultra 7 155H', 'Intel Core Ultra 7 155H', 'Ultra 7 155H'],
    ['AMD Ryzen 5 5600X 6-Core Processor', 'AMD Ryzen 5 5600X', 'Ryzen 5 5600X'],
    ['AMD Ryzen 7 5700U with Radeon Graphics', 'AMD Ryzen 7 5700U', 'Ryzen 7 5700U'],
    ['Intel(R) Celeron(R) N4020 CPU @ 1.10GHz', 'Intel Celeron N4020', 'Celeron N4020'],
    ['Intel(R) Pentium(R) CPU G4560 @ 3.50GHz', 'Intel Pentium G4560', 'Pentium G4560'],
    ['', '', ''],
  ];
  for (const [model, full, short] of cases) assert.deepEqual(cpuNames(model), { full, short }, model);
  const odd = cpuNames('Some Unusual Maker Hyperchip Nine Thousand');
  assert.ok(odd.short.length <= SHORT_MAX && odd.short.length > 8);
  assert.ok(odd.short.endsWith('\u2026'), 'an unusual name is shortened with an ellipsis');
  assert.equal(odd.full, 'Some Unusual Maker Hyperchip Nine Thousand');
  assert.equal(cpuNames(null).full, '');
  assert.ok(!/[\u0000-\u001f]/.test(cpuNames('Intel\u0007 Core\n i3-1005G1').full));
});

test('time since the last restart, in words', () => {
  assert.equal(uptimeText(3 * 86400 + 4 * 3600 + 120), '3 days 4 hours');
  assert.equal(uptimeText(86400), '1 day');
  assert.equal(uptimeText(5 * 3600 + 12 * 60), '5 hours 12 minutes');
  assert.equal(uptimeText(3600), '1 hour');
  assert.equal(uptimeText(125), '2 minutes');
  assert.equal(uptimeText(60), '1 minute');
  assert.equal(uptimeText(40), 'less than a minute');
  assert.equal(uptimeText(-1), '');
  assert.equal(uptimeText(NaN), '');
});
