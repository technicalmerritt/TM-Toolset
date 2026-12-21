'use strict';

// Repair Windows files: the engine-facing parts of rules.js (the arguments main
// passes to -Mode repairfiles, the progress markers, the "Still working" line,
// and the only readers of the engine's answer and the check's facts).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../../src/main/bootrepair/rules.js');

const ENGINE_SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'bootrepair', 'bootrepair.ps1'), 'utf8');
const ISO = 'E:\\TM-Toolset-Data\\installers\\Win11_26H2_EnglishInternational_x64.iso';
const ENG = {
  style: 'GPT', diskGuid: '{BBBBBBBB-0000-0000-0000-000000000002}', diskSize: '536870912000', partOffset: '1048576', partSize: '272629760',
  partGuid: '{B0000000-0000-0000-0000-000000000001}', winLetter: 'F', winPartGuid: '{B0000000-0000-0000-0000-000000000003}',
  firmware: 'UEFI', cert: '2023', locale: 'en-GB', bench: '1', sameAsWin: '0',
};
const X = { mode: 'repairfiles', backupRoot: 'E:\\TM-Toolset-Data\\boot-repair-backups', cancelFile: 'C:\\Users\\Public\\tm-cancel-1.txt', isoPath: ISO };
const val = (a, k) => a[a.indexOf(k) + 1];

test('engineArgs repairfiles: the run arguments, then -CancelFile, then -IsoPath last', () => {
  const a = R.engineArgs(ENG, X);
  assert.deepStrictEqual(a.slice(0, 2), ['-Mode', 'repairfiles']);
  assert.strictEqual(val(a, '-DiskGuid'), ENG.diskGuid);
  assert.strictEqual(val(a, '-WinLetter'), 'F');
  assert.strictEqual(val(a, '-Fresh'), '0');
  assert.strictEqual(val(a, '-CancelFile'), X.cancelFile);
  assert.deepStrictEqual(a.slice(-2), ['-IsoPath', ISO]);
  assert.ok(a.indexOf('-BackupRoot') < a.indexOf('-CancelFile'));
  assert.ok(a.indexOf('-CancelFile') < a.indexOf('-IsoPath'));
});

test('engineArgs repairfiles: -Fresh is always 0 (never a fresh BCD)', () => {
  assert.strictEqual(val(R.engineArgs(ENG, Object.assign({}, X, { fresh: true })), '-Fresh'), '0');
});

test('engineArgs repairfiles: a cancel file is required (Stop needs it)', () => {
  assert.throws(() => R.engineArgs(ENG, Object.assign({}, X, { cancelFile: '' })), /cancel/);
  assert.throws(() => R.engineArgs(ENG, Object.assign({}, X, { cancelFile: undefined })), /cancel/);
  assert.throws(() => R.engineArgs(ENG, Object.assign({}, X, { cancelFile: 'C:\\a"b' })), /cancel/);
});

test('engineArgs repairfiles: the ISO path is required and checked', () => {
  const bad = [undefined, null, '', 42, {}, 'win.iso', 'E:win.iso', '\\\\server\\share\\win.iso', 'E:\\a.img', 'E:\\a.iso.exe', 'E:\\a"b.iso',
    'E:\\..\\win.iso', 'E:\\a\\..\\b.iso', 'E:\\.\\b.iso', 'E:\\a*.iso', 'E:\\a?.iso', 'E:\\a|b.iso', 'E:\\a<b>.iso', 'E:\\' + 'a'.repeat(400) + '.iso', 'E:\\a.iso\n', 'E:/a.iso'];
  for (const p of bad) assert.throws(() => R.engineArgs(ENG, Object.assign({}, X, { isoPath: p })), /bad iso/, String(p));
  for (const p of ['D:\\a.iso', 'E:\\Folder With Spaces\\Win 11.ISO', 'e:\\x\\y.Iso']) assert.strictEqual(val(R.engineArgs(ENG, Object.assign({}, X, { isoPath: p })), '-IsoPath'), p);
});

test('engineArgs: other modes are unchanged (no -IsoPath, cancel file optional)', () => {
  for (const mode of ['run', 'format', 'check']) {
    const a = R.engineArgs(ENG, { mode, backupRoot: X.backupRoot, isoPath: ISO, fresh: true });
    assert.ok(!a.includes('-IsoPath'), mode);
    assert.ok(!a.includes('-CancelFile'), mode);
    assert.strictEqual(val(a, '-Fresh'), mode === 'check' ? '0' : '1', mode);
  }
  assert.throws(() => R.engineArgs(ENG, { mode: 'repairfile', backupRoot: X.backupRoot }), /bad mode/);
  assert.throws(() => R.engineArgs(ENG, { mode: 'checktidy', backupRoot: X.backupRoot }), /bad mode/);
});

test('isoPathOk agrees with the engine\'s Test-IsoPathArg pattern', () => {
  const fn = /function Test-IsoPathArg \{[\s\S]*?\n\}/.exec(ENGINE_SRC)[0];
  assert.match(fn, /\[Ii\]\[Ss\]\[Oo\]\\z/);
  assert.match(fn, /-gt 400/);
  assert.match(fn, /\\\\\\\.\{1,2\}\(\\\\\|\$\)/);
  assert.strictEqual(R.isoPathOk(ISO), true);
  assert.strictEqual(R.isoPathOk('E:\\' + 'a'.repeat(393) + '.iso'), true);
  assert.strictEqual(R.isoPathOk('E:\\' + 'a'.repeat(394) + '.iso'), false);
});

test('parseProgress: the two ISO markers', () => {
  assert.deepStrictEqual(R.parseProgress('#iso-mounted'), { marker: 'iso-mounted' });
  assert.deepStrictEqual(R.parseProgress('#iso-released'), { marker: 'iso-released' });
  assert.deepStrictEqual(R.parseProgress('#iso-mounted G'), { marker: 'unknown' });
  assert.deepStrictEqual(R.parseProgress('#writing'), { marker: 'writing' });
  assert.deepStrictEqual(R.parseProgress('dism: Still working: 3 min, 40%'), { step: 'dism', msg: 'Still working: 3 min, 40%' });
});

test('every marker and step id the repairfiles engine writes is one main reads', () => {
  const body = /function Invoke-RepairFiles \{[\s\S]*?\n\}/.exec(ENGINE_SRC)[0];
  const marks = new Set([...body.matchAll(/& \$mark '([a-z-]+)'/g)].map((m) => m[1]));
  assert.ok(marks.size >= 3, [...marks].join(','));
  for (const m of marks) assert.notStrictEqual(R.parseProgress('#' + m).marker, 'unknown', m);
  const steps = new Set([...body.matchAll(/& \$say '([a-z-]+)'/g)].map((m) => m[1]));
  assert.ok(steps.size >= 4, [...steps].join(','));
  for (const s of steps) assert.deepStrictEqual(R.parseProgress(s + ': x'), { step: s, msg: 'x' }, s);
});

test('parseStill', () => {
  assert.deepStrictEqual(R.parseStill('Still working: 23 min, 41%'), { mins: 23, pct: 41 });
  assert.deepStrictEqual(R.parseStill('Still working: 0 min'), { mins: 0, pct: -1 });
  assert.deepStrictEqual(R.parseStill('Still working: 5 min, 101%'), { mins: 5, pct: -1 });
  assert.deepStrictEqual(R.parseStill('Still working: 999 min, 100%'), { mins: 999, pct: 100 });
  for (const j of ['', null, undefined, 'Still working', 'Still working: x min', 'Still working: 1000 min', 'Still working: 3 min, 40% <b>', 'still working: 3 min', 'Still working: 3 min,40%', 42]) {
    assert.strictEqual(R.parseStill(j), null, String(j));
  }
});

test('cleanFilesResult: a good answer is kept', () => {
  const raw = { ok: true, code: '', stage: 'done', dism: { ran: true, exit: '00000000', outcome: 'repaired', found: 3, fixed: 3, mins: 18 }, sfc: { ran: true, exit: '00000000', outcome: 'clean', cannot: 0, repaired: 0, mins: 11 },
    iso: { build: 26100, ubr: 6584, lang: 'en-GB', sameLevel: false }, stopped: false, wrote: true, left: false, tail: { dism: 'The restore operation completed successfully.', sfc: 'did not find any integrity violations' }, ms: 1740000 };
  const c = R.cleanFilesResult(raw);
  assert.deepStrictEqual(c, raw);
});

test('cleanFilesResult: hostile input is reduced to safe defaults', () => {
  const c = R.cleanFilesResult({ ok: 'true', code: '<img src=x onerror=alert(1)>', stage: 'evil', dism: { ran: 1, exit: '800f081f', outcome: 'fixed', found: 1e9, fixed: -5, mins: 1.5 },
    sfc: { ran: 'yes', exit: 'ZZZZZZZZ', outcome: '<script>', cannot: '3', repaired: null, mins: 5000 }, iso: { build: -1, ubr: 'x', lang: 'en-gb', sameLevel: 'true' },
    stopped: 'yes', wrote: 1, left: 'no', tail: { dism: 'C:\\Users\\Jane Smith\\x.txt \\\\server\\share\\a ' + String.fromCharCode(27) + '[31m', sfc: { a: 1 } }, ms: -1, extra: 'dropped' });
  assert.strictEqual(c.ok, false);
  assert.strictEqual(c.code, '');
  assert.strictEqual(c.stage, 'preflight');
  assert.deepStrictEqual(c.dism, { ran: false, exit: '', outcome: 'failed', found: -1, fixed: -1, mins: 0 });
  assert.deepStrictEqual(c.sfc, { ran: false, exit: '', outcome: 'unknown', cannot: -1, repaired: -1, mins: 0 });
  assert.deepStrictEqual(c.iso, { build: 0, ubr: 0, lang: '', sameLevel: false });
  assert.strictEqual(c.stopped, false); assert.strictEqual(c.wrote, false); assert.strictEqual(c.left, false);
  assert.ok(!/Jane|Users|server|share/.test(c.tail.dism), c.tail.dism);
  assert.ok(!/[\x00-\x08\x0B-\x1F\x7F]/.test(c.tail.dism));
  assert.strictEqual(c.tail.sfc, '');
  assert.strictEqual(c.ms, 0);
  assert.ok(!('extra' in c));
  for (const raw of [null, undefined, 'x', 42, [], { dism: 'x', sfc: [], iso: 1, tail: 'x' }]) {
    const d = R.cleanFilesResult(raw);
    assert.strictEqual(d.ok, false); assert.strictEqual(d.dism.outcome, 'failed'); assert.strictEqual(d.sfc.outcome, 'unknown');
  }
});

test('cleanFilesResult: the tail is at most 2000 characters', () => {
  const c = R.cleanFilesResult({ tail: { dism: 'x'.repeat(5000) + 'END' } });
  assert.strictEqual(c.tail.dism.length, 2000);
  assert.ok(c.tail.dism.endsWith('END'));
});

test('every DISM and SFC outcome the engine can give is on the lists', () => {
  const dismFn = /function Get-DismOutcome \{[\s\S]*?\n\}/.exec(ENGINE_SRC)[0];
  for (const m of dismFn.matchAll(/\$o = '([a-z-]+)'|outcome = '([a-z-]+)'/g)) assert.ok(R.DISM_OUTCOMES.includes(m[1] || m[2]), m[0]);
  const sfcFn = /function Get-SfcOutcome \{[\s\S]*?\n\}/.exec(ENGINE_SRC)[0];
  for (const m of sfcFn.matchAll(/\$w = '([a-z-]+)'|return '([a-z-]+)'/g)) assert.ok(R.SFC_OUTCOMES.includes(m[1] || m[2]), m[0]);
  const body = /function Invoke-RepairFiles \{[\s\S]*?\n\}/.exec(ENGINE_SRC)[0];
  for (const m of body.matchAll(/outcome = '([a-z-]+)'/g)) assert.ok(R.DISM_OUTCOMES.includes(m[1]) || R.SFC_OUTCOMES.includes(m[1]), m[1]);
  for (const m of body.matchAll(/stage = '([a-z-]+)'/g)) assert.ok(R.FILES_STAGES.includes(m[1]), m[1]);
});

test('every refusal code the repairfiles engine sets is on FILES_REFUSALS', () => {
  const start = ENGINE_SRC.indexOf('$script:FilesPattern = ');
  const end = ENGINE_SRC.indexOf('\nfunction Get-CopyLength {');
  assert.ok(start > 0 && end > start);
  const sec = ENGINE_SRC.slice(start, end);
  const main = /'repairfiles' \{[\s\S]*?\n {6}\}/.exec(ENGINE_SRC)[0];
  const codes = new Set();
  for (const src of [sec, main]) for (const m of src.matchAll(/code = '([a-z-]+)'/g)) codes.add(m[1]);
  assert.ok(codes.size >= 25, [...codes].join(','));
  for (const c of codes) assert.ok(R.FILES_REFUSALS.includes(c), c);
});

test('cleanFacts', () => {
  assert.strictEqual(R.cleanFacts(null), null);
  assert.strictEqual(R.cleanFacts(undefined), null);
  assert.strictEqual(R.cleanFacts('x'), null);
  assert.strictEqual(R.cleanFacts([]), null);
  const good = { hibernated: 'no', dirty: 'no', conversion: 'none', freeGB: 87, benchFreeGB: 212, pendingXml: false, dism: true, sfc: true, budget: 'ok' };
  assert.deepStrictEqual(R.cleanFacts(good), good);
  const c = R.cleanFacts({ hibernated: 'maybe', dirty: true, conversion: 'encrypting', freeGB: '87', benchFreeGB: -3, pendingXml: 'true', dism: 1, sfc: 'yes', budget: 'lots', extra: 1 });
  assert.deepStrictEqual(c, { hibernated: 'unknown', dirty: 'unknown', conversion: 'unknown', freeGB: -1, benchFreeGB: -1, pendingXml: false, dism: false, sfc: false, budget: 'ok' });
  assert.strictEqual(R.cleanFacts({ budget: 'out' }).budget, 'out');
  assert.strictEqual(R.cleanFacts({ freeGB: 12.9 }).freeGB, 12);
  assert.strictEqual(R.cleanFacts({ freeGB: Infinity }).freeGB, -1);
  assert.strictEqual(R.cleanFacts({ freeGB: NaN }).freeGB, -1);
});

test('the engine\'s check facts have exactly the fields cleanFacts reads', () => {
  const fn = /function New-CheckFacts \{[\s\S]*?\n\}/.exec(ENGINE_SRC)[0];
  const keys = [...fn.matchAll(/(\w+) = /g)].map((m) => m[1]);
  assert.deepStrictEqual(keys.sort(), Object.keys(R.cleanFacts({})).sort());
});

test('bootrepair.ps1 is ASCII only', () => {
  const b = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'bootrepair', 'bootrepair.ps1'));
  for (let i = 0; i < b.length; i++) if (b[i] > 127) assert.fail('non-ASCII byte at ' + i);
});
