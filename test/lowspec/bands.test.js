'use strict';
// Low-spec PC: the bands. Every rule in the Notes, each boundary, parts that
// could not be read, Windows 10 against Windows 11, and the 8 GB PC.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { LS } = require('./helpers');
const { bandOf, lowPowerName } = require(path.join(LS, 'bands'));
const { cleanFacts } = require(path.join(LS, 'facts'));
const { BANDS } = require(path.join(LS, 'thresholds'));

const GIB = 1024 ** 3;
const fine = () => ({
  windows: 11,
  memory: { usableGB: 15.8, fittedGB: 16, sticksGB: [8, 8], slots: 2 },
  cpu: { name: 'Intel Core i5-1135G7', cores: 4, threads: 8, mhz: 2400 },
  drive: { letter: 'C:', kind: 'ssd', sizeBytes: 512e9, rpm: null, volBytes: 475 * GIB, freeBytes: 300 * GIB },
});
const part = (b, id) => b.parts.find((p) => p.id === id);
const withMem = (gb) => { const f = fine(); f.memory = { usableGB: gb - 0.1, fittedGB: gb, sticksGB: [gb], slots: 2 }; return f; };
const withCpu = (c) => { const f = fine(); f.cpu = Object.assign(f.cpu, c); return f; };
const withDrive = (d) => { const f = fine(); f.drive = Object.assign(f.drive, d); return f; };

test('a well-specified PC is fine, with no reasons', () => {
  const b = bandOf(fine());
  assert.strictEqual(b.band, 'fine');
  assert.strictEqual(b.chip, 'No');
  assert.strictEqual(b.title, 'This PC is not low-spec');
  assert.strictEqual(b.whyLine, '');
  assert.ok(b.parts.every((p) => p.level === 'fine' && p.rules.length === 0));
});

test('memory: 4 GB or less is Low; over 4 and up to 8 GB is Borderline; over 8 GB is fine', () => {
  for (const [gb, level, rule] of [[2, 'low', 'mem-low'], [4, 'low', 'mem-low'], [4.1, 'borderline', 'mem-border'], [6, 'borderline', 'mem-border'], [8, 'borderline', 'mem-border'], [8.1, 'fine', undefined], [12, 'fine', undefined]]) {
    const p = part(bandOf(withMem(gb)), 'memory');
    assert.strictEqual(p.level, level, gb + ' GB');
    assert.strictEqual(p.rules[0], rule, gb + ' GB');
  }
});

test('memory: the fitted amount decides, not what Windows can use (4 GB fitted, 3.9 usable is still 4 GB)', () => {
  const p = part(bandOf(withMem(4)), 'memory');
  assert.strictEqual(p.head, '4 GB fitted');
  // 8 GB fitted with 7.4 usable is Borderline by the 8 GB rule, never "Low".
  const f = fine(); f.memory = { usableGB: 7.4, fittedGB: 8, sticksGB: [8], slots: 2 };
  assert.strictEqual(part(bandOf(f), 'memory').level, 'borderline');
  // Fitted not readable: the usable figure is used and the wording says so.
  const g = fine(); g.memory = { usableGB: 3.9, fittedGB: null, sticksGB: [], slots: null };
  const q = part(bandOf(g), 'memory');
  assert.strictEqual(q.level, 'low');
  assert.strictEqual(q.head, '3.9 GB usable');
});

test('the 8 GB PC is borderline: steps offered, not added', () => {
  const b = bandOf(withMem(8));
  assert.strictEqual(b.band, 'borderline');
  assert.strictEqual(b.chip, 'Borderline (offered)');
  assert.strictEqual(b.pickerLine, 'This PC is borderline: 8 GB of memory.');
  assert.match(b.countLine, /offered, not added/);
});

test('processor: 2 threads or fewer is Low', () => {
  for (const [threads, cores, level] of [[1, 1, 'low'], [2, 2, 'low'], [2, 1, 'low'], [3, 3, 'fine'], [4, 4, 'fine']]) {
    assert.strictEqual(part(bandOf(withCpu({ cores, threads })), 'cpu').level, level, threads + ' threads');
  }
  assert.deepStrictEqual(part(bandOf(withCpu({ cores: 2, threads: 2 })), 'cpu').rules, ['cpu-threads']);
});

test('processor: 2 cores (with more than 2 threads) is Borderline', () => {
  const p = part(bandOf(withCpu({ cores: 2, threads: 4, mhz: 2400 })), 'cpu');
  assert.strictEqual(p.level, 'borderline');
  assert.deepStrictEqual(p.rules, ['cpu-cores']);
  assert.strictEqual(part(bandOf(withCpu({ cores: 3, threads: 6 })), 'cpu').level, 'fine');
});

test('processor: 4 threads or fewer on a chip under 2.0 GHz is Borderline; 2.0 GHz exactly is not', () => {
  assert.deepStrictEqual(part(bandOf(withCpu({ cores: 4, threads: 4, mhz: 1999 })), 'cpu').rules, ['cpu-lowpower']);
  assert.strictEqual(part(bandOf(withCpu({ cores: 4, threads: 4, mhz: 2000 })), 'cpu').level, 'fine');
  // More than 4 threads: the speed rule does not apply.
  assert.strictEqual(part(bandOf(withCpu({ cores: 6, threads: 6, mhz: 1600 })), 'cpu').level, 'fine');
  assert.strictEqual(BANDS.slowMHz, 2000);
});

test('processor: 4 threads or fewer on a named low-power chip is Borderline', () => {
  for (const name of ['Intel Atom x5-Z8350', 'Intel Celeron N4020', 'Intel Pentium Silver N5030', 'AMD Athlon Silver 3050U', 'AMD A4-9120', 'AMD A6-9225', 'AMD A9-9425', 'AMD E2-9000e', 'AMD E-350', 'AMD E1-6010']) {
    assert.strictEqual(lowPowerName(name), true, name);
    assert.strictEqual(part(bandOf(withCpu({ name, cores: 4, threads: 4, mhz: 2600 })), 'cpu').level, 'borderline', name);
  }
  for (const name of ['Intel Core i5-1135G7', 'AMD Ryzen 5 5500U', 'Intel Core i3-8130U', 'Intel Xeon E-2224', 'Intel Xeon E5-2670', 'AMD Ryzen 7 5800X']) {
    assert.strictEqual(lowPowerName(name), false, name);
  }
  // A named low-power chip with more than 4 threads is not caught by the name.
  assert.strictEqual(part(bandOf(withCpu({ name: 'Intel Pentium Gold 8505', cores: 5, threads: 6, mhz: 2500 })), 'cpu').level, 'fine');
});

test('drive: Windows on a hard disk is Low', () => {
  const p = part(bandOf(withDrive({ kind: 'hdd', sizeBytes: 1000204886016, rpm: 5400, volBytes: 930 * GIB, freeBytes: 700 * GIB })), 'drive');
  assert.strictEqual(p.level, 'low');
  assert.deepStrictEqual(p.rules, ['drive-hdd']);
  assert.strictEqual(p.card, 'A hard disk (1 TB, 5,400 rpm), not an SSD.');
});

test('drive: eMMC or SD storage of 64 GB or less is Low; any other eMMC is Borderline', () => {
  const emmc = (gb) => part(bandOf(withDrive({ kind: 'emmc', sizeBytes: gb * 1e9, volBytes: gb * 0.93 * GIB, freeBytes: gb * 0.6 * GIB })), 'drive');
  assert.strictEqual(emmc(32).level, 'low');
  assert.ok(emmc(64).rules.includes('drive-emmc-small'));
  assert.strictEqual(emmc(128).level, 'borderline');
  assert.deepStrictEqual(emmc(128).rules, ['drive-emmc']);
  assert.strictEqual(emmc(256).level, 'borderline');
  const sd = part(bandOf(withDrive({ kind: 'sd', sizeBytes: 64e9, volBytes: 58 * GIB, freeBytes: 30 * GIB })), 'drive');
  assert.strictEqual(sd.level, 'low');
});

test('drive: under 10% free or under 10 GB free is Low', () => {
  const free = (volGB, freeGB) => part(bandOf(withDrive({ volBytes: volGB * GIB, freeBytes: freeGB * GIB })), 'drive');
  assert.ok(free(475, 47).rules.includes('drive-full'), '9.9% free');
  assert.strictEqual(free(475, 47.5).rules.includes('drive-full'), false, '10% exactly');
  // Plenty in percentage terms, but under 10 GB.
  const small = part(bandOf(withDrive({ sizeBytes: 256e9, volBytes: 60 * GIB, freeBytes: 9.9 * GIB })), 'drive');
  assert.ok(small.rules.includes('drive-full'));
  assert.strictEqual(part(bandOf(withDrive({ sizeBytes: 256e9, volBytes: 60 * GIB, freeBytes: 10 * GIB })), 'drive').rules.includes('drive-full'), false);
});

test('drive: under 15% free or under 20 GB free is Borderline', () => {
  const free = (volGB, freeGB) => part(bandOf(withDrive({ volBytes: volGB * GIB, freeBytes: freeGB * GIB })), 'drive');
  assert.deepStrictEqual(free(475, 70).rules, ['drive-filling'], '14.7% free');
  assert.strictEqual(free(475, 71.25).level, 'fine', '15% exactly');
  assert.deepStrictEqual(free(100, 19.9).rules, ['drive-filling']);
  assert.strictEqual(free(100, 20).level, 'fine');
});

test('drive: a Windows drive under 128 GB is Borderline; a 128 GB drive is not', () => {
  const size = (gb) => part(bandOf(withDrive({ sizeBytes: gb * 1e9, volBytes: gb * 0.93 * GIB, freeBytes: gb * 0.6 * GIB })), 'drive');
  assert.deepStrictEqual(size(120).rules, ['drive-small']);
  assert.strictEqual(size(128).level, 'fine');
  assert.strictEqual(size(127.9).level, 'fine', 'a "128 GB" drive is a little under 128 GB when measured');
  assert.strictEqual(size(240).level, 'fine');
});

test('one Low reading is enough, and the reasons are named in order', () => {
  const f = fine();
  f.memory = { usableGB: 3.9, fittedGB: 4, sticksGB: [4], slots: 2 };
  f.cpu = { name: 'Intel Core i3-8130U', cores: 2, threads: 4, mhz: 2208 };
  f.drive = { letter: 'C:', kind: 'hdd', sizeBytes: 1000204886016, rpm: 5400, volBytes: 930 * GIB, freeBytes: 716 * GIB };
  const b = bandOf(f);
  assert.strictEqual(b.band, 'low');
  assert.strictEqual(b.chip, 'Yes (detected)');
  assert.strictEqual(b.pickerLine, 'This PC is low-spec: 4 GB of memory, 2 cores, a hard disk.');
  assert.strictEqual(b.whyLine, 'Low: 4 GB of memory, Windows on a hard disk. Borderline: 2 cores.');
  assert.strictEqual(b.countLine, 'One \u201cLow\u201d reading is enough. This PC has two, and one \u201cBorderline\u201d.');
  assert.deepStrictEqual(b.parts.map((p) => p.id), ['memory', 'drive', 'cpu']);
});

test('a part that could not be read counts as fine, and the count line says so', () => {
  const f = fine(); f.memory = null;
  let b = bandOf(f);
  assert.strictEqual(b.band, 'fine');
  assert.strictEqual(part(b, 'memory').level, 'unknown');
  assert.match(b.countLine, /The memory could not be read, so it counts as fine\./);
  b = bandOf({});
  assert.strictEqual(b.band, 'fine');
  assert.ok(b.parts.every((p) => p.level === 'unknown'));
  assert.match(b.countLine, /they count as fine/);
  // An unread part never hides a Low one.
  const g = withMem(4); g.cpu = null; g.drive = null;
  assert.strictEqual(bandOf(g).band, 'low');
  // Nonsense values are "not read", not zero.
  const h = fine(); h.memory = { usableGB: 0, fittedGB: -4, sticksGB: [], slots: 0 };
  assert.strictEqual(part(bandOf(h), 'memory').level, 'unknown');
  for (const junk of [null, undefined, 'x', 4, []]) assert.strictEqual(bandOf(junk).band, 'fine');
});

test('"for Windows 11" is said only on Windows 11', () => {
  const eleven = withMem(4);
  const ten = withMem(4); ten.windows = 10;
  const none = withMem(4); none.windows = null;
  assert.match(part(bandOf(eleven), 'memory').card, /4 GB is Microsoft\u2019s minimum for Windows 11\./);
  for (const f of [ten, none]) {
    const b = bandOf(f);
    assert.strictEqual(b.band, 'low');
    assert.doesNotMatch(JSON.stringify(b), /Windows 11/);
  }
});

test('the facts are cleaned: a build number decides Windows 10 or 11, and odd values become "not read"', () => {
  const raw = { ok: true, build: 19045, caption: 'Microsoft Windows 10 Home', home: true, memory: { usableBytes: 7.9 * GIB, fittedBytes: 8 * GIB, sticks: [4 * GIB, 4 * GIB], slots: 2 }, cpu: { name: 'Intel(R) Celeron(R) N4020 CPU @ 1.10GHz', cores: 2, threads: 2, mhz: 1100 }, drive: { letter: 'C:', kind: 'emmc', sizeBytes: 64e9, rpm: 0, volBytes: 58 * GIB, freeBytes: 12 * GIB }, managed: { domain: false, entra: false, mdm: false }, laptop: true, battery: true };
  const f = cleanFacts(raw);
  assert.strictEqual(f.read, true);
  assert.strictEqual(f.windows, 10);
  assert.strictEqual(f.cpu.name, 'Intel Celeron N4020');
  assert.strictEqual(f.memory.fittedGB, 8);
  assert.strictEqual(cleanFacts(Object.assign({}, raw, { build: 26100 })).windows, 11);
  assert.strictEqual(cleanFacts(Object.assign({}, raw, { build: 22000 })).windows, 11);
  assert.strictEqual(cleanFacts(Object.assign({}, raw, { build: 21999 })).windows, 10);
  assert.strictEqual(cleanFacts(null).read, false);
  assert.strictEqual(cleanFacts({ ok: false, error: 'windows' }).read, false);
  const odd = cleanFacts({ ok: true, build: 'x', memory: 'lots', cpu: { cores: '2' }, drive: { kind: 'tape', sizeBytes: -1 } });
  assert.strictEqual(bandOf(odd).band, 'fine');
  assert.strictEqual(odd.managed.any, false);
  assert.strictEqual(cleanFacts(Object.assign({}, raw, { managed: { domain: true } })).managed.any, true);
});

test('every threshold is in one place, and matches the Notes', () => {
  assert.deepStrictEqual(
    { lowMemGB: BANDS.lowMemGB, lowThreads: BANDS.lowThreads, lowEmmcGB: BANDS.lowEmmcGB, lowFreePct: BANDS.lowFreePct, lowFreeGB: BANDS.lowFreeGB, borderMemGB: BANDS.borderMemGB, borderCores: BANDS.borderCores, slowThreads: BANDS.slowThreads, slowMHz: BANDS.slowMHz, smallDriveGB: BANDS.smallDriveGB, borderFreePct: BANDS.borderFreePct, borderFreeGB: BANDS.borderFreeGB },
    { lowMemGB: 4, lowThreads: 2, lowEmmcGB: 64, lowFreePct: 10, lowFreeGB: 10, borderMemGB: 8, borderCores: 2, slowThreads: 4, slowMHz: 2000, smallDriveGB: 128, borderFreePct: 15, borderFreeGB: 20 });
});
