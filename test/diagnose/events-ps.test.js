'use strict';
// Recent Problems: events.ps1 against made-up event logs, through a stubbed
// Get-WinEvent (events-stub.ps1). Nothing here has met a real Windows log.
//   TM_TEST_PWSH=/path/to/pwsh node --test test/diagnose/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '../../src/main/diagnose/events.ps1');
const HARNESS = path.join(__dirname, 'events-stub.ps1');
const PWSH = [process.env.TM_TEST_PWSH, 'pwsh'].filter(Boolean).find((exe) => {
  try { return spawnSync(exe, ['-NoProfile', '-Command', '1'], { timeout: 60000 }).status === 0; } catch { return false; }
});
const NEEDS = PWSH ? {} : { skip: 'PowerShell 7 (pwsh) was not found: set TM_TEST_PWSH to its path' };

const DCOM = 'Microsoft-Windows-DistributedCOM';
const SCM = 'Service Control Manager';
const WER = 'Microsoft-Windows-WER-SystemErrorReporting';
const ev = (ago, src, id, data, msg, extra) => Object.assign({ log: 'System', ago, src, id, level: 2, data: data || [], msg: msg === undefined ? src + ' ' + id : msg }, extra);
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const dcom = (ago) => ev(ago, DCOM, 10005, ['1084', 'WSearch', 'Unavailable', '{9E175B68-F52A-11D8-B9A5-505054503030}'], 'DCOM got error "1084" attempting to start the service WSearch with arguments "Unavailable" in order to run the server: {9E175B68-F52A-11D8-B9A5-505054503030}');
const dep = (ago, a, b, err) => ev(ago, SCM, 7001, [a, b, err], 'The ' + a + ' service depends on the ' + b + ' service which failed to start because of the following error: ' + err);
const winStart = (ago) => ev(ago, 'Microsoft-Windows-Kernel-General', 12, ['10'], 'The operating system started.', { level: 4 });
const app = (ago, src, id, level) => ev(ago, src, id, [], undefined, { log: 'Application', level: level || 2 });

function run(events, opt) {
  const o = opt || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-events-'));
  try {
    const file = path.join(dir, 'events.json'), calls = path.join(dir, 'calls.txt');
    fs.writeFileSync(file, JSON.stringify({ events }));
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', SCRIPT], { encoding: 'utf8', timeout: 90000, maxBuffer: 1 << 26,
      env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', TM_STUB_EVENTS: file, TM_STUB_CALLS: calls, TM_STUB_SAFE: o.safe || 'none', TM_STUB_FAULT: o.fault || '' }) });
    let d;
    try { d = JSON.parse(r.stdout); } catch { assert.fail('no JSON: ' + r.stdout.slice(0, 300) + r.stderr.slice(0, 600)); }
    d.cat = (k) => (d.categories || []).find((c) => c.key === k);
    d.n = (k) => (d.cat(k) ? d.cat(k).count : 0);
    d.calls = fs.readFileSync(calls, 'utf8').trim().split('\n');
    return d;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Whatever the log held, the two ways of counting must agree.
function adds(d) {
  const sum = (a) => a.reduce((n, x) => n + x.count, 0);
  assert.equal(sum(d.categories), d.total);
  assert.equal(sum(d.sources), d.total);
  for (const c of d.categories) assert.equal(sum(d.sources.filter((s) => s.category === c.key)), c.count, c.key);
}

test('events.ps1 and its stub are plain ASCII', () => {
  for (const f of [SCRIPT, HARNESS]) assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(fs.readFileSync(f, 'utf8')), path.basename(f)); // eslint-disable-line no-control-regex
});

const HP = [
  ...many(700, (i) => dcom(5 + i)),
  ev(900, SCM, 7000, ['amdacpksd', '%%2'], 'The amdacpksd service failed to start due to the following error: \r\nThe system cannot find the file specified.'),
  ev(1000, 'disk', 7, ['\\Device\\Harddisk0\\DR0'], 'The device, \\Device\\Harddisk0\\DR0, has a bad block.'),
  ev(1100, WER, 1001, ['0x000000a5'], 'The computer has rebooted from a bugcheck.  The bugcheck was: 0x000000a5 (0x0000000000000002).'),
];

test('the HP: 700 newer Safe Mode errors do not hide the blue screen, the disk error or the AMD failure', NEEDS, () => {
  const d = run(HP, { safe: '1' });
  assert.equal(d.ok, true);
  assert.equal(d.days, 7);
  assert.equal(d.safeMode, 'minimal');
  assert.equal(d.cutOff, false);
  assert.deepEqual([d.n('safemode'), d.n('bsod'), d.n('disk'), d.n('service'), d.n('other')], [700, 1, 1, 1, 0]);
  assert.equal(d.categories[d.categories.length - 1].key, 'safemode', 'last, though it has the most');
  assert.match(d.cat('service').samples[0], /^\d{4}-\d\d-\d\d \d\d:\d\d  The amdacpksd .* error: The system cannot find the file specified\.$/);
  assert.deepEqual(d.cat('service').from, ['Service Control Manager 7000']);
  assert.match(d.sources.find((s) => s.category === 'bsod').text, /0x000000a5/);
  adds(d);
});

test('a quiet PC needs only five reads', NEEDS, () => {
  const d = run([ev(10, 'disk', 7)]);
  assert.equal(d.calls.length, 5);
  assert.deepEqual([d.total, d.cutOff, d.noiseCut, d.safeMode], [1, false, false, 'none']);
  adds(d);
});

test('nothing in the logs is a good, empty answer', NEEDS, () => {
  const d = run([]);
  assert.deepEqual([d.ok, d.total, d.cutOff, d.categories, d.sources], [true, 0, false, [], []]);
});

test('only error 1084 is Safe Mode noise: other DCOM and service errors stay where they were', NEEDS, () => {
  const d = run([
    dcom(1), dcom(2),
    ev(3, DCOM, 10005, ['1058', 'wuauserv', 'Unavailable', '{X}'], 'DCOM got error "1058"'),
    ev(4, DCOM, 10010, ['{1084}'], 'The server {1084} did not register with DCOM within the required timeout.'),
    ev(5, 'Made Up', 10005, ['1084'], 'Not DCOM'),
    ev(6, SCM, 7000, ['Print Spooler', '%%1084']),
    dep(7, 'Alpha', 'Beta', '%%1084'),
    dep(8, 'Gamma', 'Delta', '%%1068'),
    ev(9, SCM, 7000, ['1084', '%%2']),
  ], { safe: '2' });
  assert.equal(d.safeMode, 'network');
  assert.deepEqual([d.n('safemode'), d.n('other'), d.n('service')], [4, 3, 2]);
  const ten = d.sources.filter((s) => s.provider === DCOM && s.id === 10005).map((s) => [s.category, s.count]);
  assert.deepEqual(ten.sort(), [['other', 1], ['safemode', 2]], 'one row each, not mixed');
  adds(d);
});

test('a chain of dependency failures is noise only when it leads back to Safe Mode in the same start', NEEDS, () => {
  const d = run([
    // A normal start: the same service names, but nothing was held back by Safe Mode.
    dep(10, 'Bravo', 'Alpha', '%%1068'), winStart(12),
    // The Safe Mode start before it.
    dep(20, 'Charlie', 'Bravo', '%%1068'), dep(21, 'Bravo', 'Alpha', '%%1068'), dep(22, 'Alpha', 'Root', '%%1084'),
    dep(23, 'Yankee', 'Zulu', '%%1068'), winStart(25),
  ]);
  assert.deepEqual([d.n('safemode'), d.n('service')], [3, 2]);
  adds(d);
});

test('with no record of when Windows started, a dependency chain is not called noise', NEEDS, () => {
  const d = run([dep(21, 'Bravo', 'Alpha', '%%1068'), dep(22, 'Alpha', 'Root', '%%1084')]);
  assert.deepEqual([d.n('safemode'), d.n('service')], [1, 1]);
});

const OLD = [
  ev(5000, 'Microsoft-Windows-Kernel-Power', 41, [], undefined, { level: 1 }), ev(5001, 'EventLog', 6008),
  ev(5002, WER, 1001), ev(5003, 'volmgr', 161), ev(5004, 'Microsoft-Windows-WHEA-Logger', 18),
  ...['disk', 'Ntfs', 'Microsoft-Windows-Ntfs', 'storahci', 'stornvme', 'iaStorAC', 'iaStorVD', 'amd_sata', 'nvstor64'].map((s, i) => ev(5010 + i, s, 11)),
  ev(5030, SCM, 7031), ev(5031, 'volmgr', 46),
];
const KINDS = { power: 2, bsod: 2, whea: 1, disk: 9, service: 1 };

test('a flood of some other error cannot hide the kinds that matter, and the list says it was cut', NEEDS, () => {
  const d = run([...many(650, (i) => ev(1 + i, 'Made Up Driver', 9)), ...OLD]);
  assert.equal(d.cutOff, true);
  for (const k of Object.keys(KINDS)) assert.equal(d.n(k), KINDS[k], k);
  assert.equal(d.n('other'), 500);
  adds(d);
});

test('events found by two reads are counted once', NEEDS, () => {
  // The blue screens and disk errors are among the newest 500 and in their own reads.
  const d = run([...many(20, (i) => ev(1 + i, WER, 1001)), ...many(20, (i) => ev(30 + i, 'disk', 7)), ...many(600, (i) => ev(100 + i, 'Made Up Driver', 9)), ...OLD]);
  assert.equal(d.n('bsod'), 22);
  assert.equal(d.n('disk'), 29);
  adds(d);
});

test('categories and rules are as before when nothing is cut', NEEDS, () => {
  const d = run([...OLD, ev(1, 'disk', 153, [], undefined, { level: 3 }), ev(11000, 'disk', 7),
    app(1, 'Application Error', 1000), app(2, 'Application Hang', 1002), app(3, '.NET Runtime', 1026), app(4, 'ESENT', 490), app(5, 'Application Error', 1000, 4)]);
  assert.equal(d.cutOff, false);
  for (const k of Object.keys(KINDS)) assert.equal(d.n(k), KINDS[k], k);
  assert.equal(d.n('other'), 1, 'volmgr 46');
  assert.equal(d.n('appcrash'), 3);
  assert.equal(d.sources.filter((s) => s.log === 'Application').length, 3);
  adds(d);
});

test('the limits: exactly at one is whole, one over is cut off', NEEDS, () => {
  assert.equal(run(many(500, (i) => ev(1 + i, 'Made Up', 9))).cutOff, false);
  assert.equal(run(many(501, (i) => ev(1 + i, 'Made Up', 9))).cutOff, true);
  const apps = run(many(301, (i) => app(1 + i, 'Application Error', 1000)));
  assert.deepEqual([apps.cutOff, apps.n('appcrash')], [true, 300]);
});

test('too much Safe Mode noise alone does not say that real problems may be missing', NEEDS, () => {
  const d = run([...many(1100, (i) => dcom(1 + i)), ev(5000, 'disk', 7)], { safe: '1' });
  assert.deepEqual([d.cutOff, d.noiseCut, d.n('safemode'), d.n('disk')], [false, true, 1000, 1]);
  adds(d);
});

// One Safe Mode start: a service held back by Safe Mode, and `more` that depend on it in turn.
const boot = (t, more) => [winStart(t), dep(t - 1, 'S0', 'Root', '%%1084'), ...many(more, (i) => dep(t - 2, 'S' + (i + 1), 'S' + i, '%%1068'))];

test('hundreds of Safe Mode dependency errors do not hide an older real failure', NEEDS, () => {
  const amd = ev(3000, SCM, 7000, ['amdacpksd', '%%2'], 'amdacpksd failed');
  const d = run([...many(130, (i) => boot(10 + i * 10, 4)).flat(), amd], { safe: '1' });
  assert.deepEqual([d.cutOff, d.noiseCut, d.n('safemode'), d.n('service')], [false, false, 650, 1]);
  assert.match(d.cat('service').samples[0], /amdacpksd/);
  adds(d);
  // The same when a flood of something else means services are read on their own.
  const f = run([...many(130, (i) => boot(10 + i * 10, 4)).flat(), ...many(600, (i) => ev(1 + i, 'Made Up Driver', 9)), amd], { safe: '1' });
  assert.deepEqual([f.cutOff, f.n('other'), f.n('service')], [true, 500, 1]);
  adds(f);
});

test('too many dependency errors to read is a cut-off list, as some may be real', NEEDS, () => {
  const d = run(many(1001, (i) => dep(1 + i, 'Gamma', 'Delta', '%%1068')));
  assert.deepEqual([d.cutOff, d.noiseCut, d.n('service')], [true, false, 1000]);
});

test('newer DCOM errors do not stop a dependency chain being traced back to Safe Mode', NEEDS, () => {
  const d = run([...many(1000, (i) => dcom(1 + i)), ...boot(1400, 2)], { safe: '1' });
  assert.deepEqual([d.cutOff, d.noiseCut, d.n('safemode'), d.n('service')], [false, false, 1003, 0]);
  adds(d);
});

test('a read that breaks off part way is not called complete', NEEDS, () => {
  const d = run([ev(1, 'disk', 7)], { fault: 'part' });
  assert.deepEqual([d.ok, d.cutOff, d.n('disk')], [true, true, 1]);
  const a = run([app(1, 'Application Error', 1000)], { fault: 'apppart' });
  assert.deepEqual([a.ok, a.cutOff, a.n('appcrash')], [true, true, 1]);
  assert.deepEqual([run([], { fault: 'app' }).cutOff, run([], { fault: 'app' }).total], [true, 0], 'one log unread');
});

test('an event with no wording is not a read that failed', NEEDS, () => {
  const d = run([ev(1, 'disk', 7), app(2, 'Application Error', 1000)], { fault: 'wording' });
  assert.deepEqual([d.ok, d.cutOff, d.total], [true, false, 2]);
});

test('text: accents and other alphabets stay, control characters and hidden marks go, long text is cut whole', NEEDS, () => {
  const d = run([
    ev(1, 'EventLog', 6008, [], 'The previous shutdown at \u200e21:05 on \u200e22/\u200e12/\u200e2026 was\r\n\tunexpected.\u0007 Caf\u00e9 \u4f60\u597d \ud83d\ude00 "<b>&'),
    ev(2, 'Long', 1, [], 'x'.repeat(1999) + '\ud83d\ude00' + 'tail'),
    ev(3, 'NoText', 2, ['\\Device\\Thing', 'code 5'], null),
  ]);
  const t = (p) => d.sources.find((s) => s.provider === p).text;
  assert.equal(t('EventLog'), 'The previous shutdown at 21:05 on 22/12/2026 was unexpected. Caf\u00e9 \u4f60\u597d \ud83d\ude00 "<b>&');
  assert.equal(t('Long'), 'x'.repeat(1999));
  assert.equal(t('NoText'), '\\Device\\Thing code 5');
  assert.ok(d.cat('other').samples[0].endsWith('x'.repeat(180) + '...'));
});

test('the same message over and over takes one sample, so a different one still shows', NEEDS, () => {
  const d = run([...many(5, (i) => ev(1 + i, SCM, 7000, ['Alpha', '%%5'], 'Alpha failed')), ev(20, SCM, 7000, ['amdacpksd', '%%2'], 'amdacpksd failed')]);
  assert.equal(d.n('service'), 6);
  assert.equal(d.cat('service').samples.length, 2);
  assert.equal(d.cat('service').from.length, 2);
  assert.match(d.cat('service').samples[1], /amdacpksd/);
});

test('if Windows refuses the queries, the old read is used and still sorted by content', NEEDS, () => {
  const d = run([dcom(1), dcom(2), ev(3, 'disk', 7), app(4, 'Application Error', 1000)], { fault: 'xml' });
  assert.deepEqual([d.ok, d.n('safemode'), d.n('disk'), d.n('appcrash')], [true, 2, 1, 1]);
  assert.equal(d.cutOff, true, 'the reads that failed are owned up to');
});

test('a log that cannot be read is a failure, never an all-clear', NEEDS, () => {
  assert.equal(run([], { fault: 'service' }).ok, false);
});

test('Safe Mode that cannot be read is unknown', NEEDS, () => {
  assert.equal(run([], { safe: 'unread' }).safeMode, 'unknown');
});
