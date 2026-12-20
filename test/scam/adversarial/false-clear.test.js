'use strict';

// Adversarial: results that read as "clear" when they should not.
// Each test states what a technician should be able to rely on. A failing
// test here is a defect in the engine, not in the test.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers.js');
const { S, J, d, file, svc, bad, scan, checksFor, runFixture, SINCE, SCAN, HOST, LONG_BEFORE, LATER, DL } = H;

const base = { sinceUtc: SINCE, scanUtc: SCAN, host: HOST };
const cleared = (r) => r.summary.headline === 'nothing-found';

// ---- the collector gave nothing ------------------------------------------------

test('FC-P1 no checks at all: every check is "could not check", never "nothing found"', () => {
  for (const checks of [[], undefined, null, 'x', {}]) {
    const r = J.judgeScan(Object.assign({}, base, { checks }));
    assert.equal(r.summary.headline, 'could-not-check');
    assert.equal(r.counts['could-not-check'], S.CHECK_IDS.length);
    assert.notEqual(r.reinstall.level, 'no-reason-found');
    H.tilesEqualRows(r, 'no checks');
  }
});

test('FC-P2 collector output that is empty, null or rubbish settles to failed checks', () => {
  const settled = [].concat(S.settleChecks('quick', {}), S.settleChecks('remote', null), S.settleChecks('newprog', 'garbage'));
  const r = J.judgeScan(Object.assign({}, base, { checks: settled }));
  assert.equal(r.summary.headline, 'could-not-check');
  assert.equal(r.counts['could-not-check'], S.CHECK_IDS.length);
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('FC-P3 one malformed check object is "could not check", whatever is wrong with it', () => {
  const variants = {
    'rows not an array': { id: 'remote.services', status: 'ok', rows: 'x', coverageFrom: null, ms: 1, error: null },
    'empty for a check that can never be empty': { id: 'remote.services', status: 'empty', rows: [], coverageFrom: null, ms: 1, error: null },
    'unknown status': { id: 'remote.services', status: 'fine', rows: [], coverageFrom: null, ms: 1, error: null },
    'skipped without a reason': { id: 'newprog.pca', status: 'skipped', rows: [], coverageFrom: null, ms: 1, error: null },
    'empty with an error': { id: 'newprog.files', status: 'empty', rows: [], coverageFrom: null, ms: 1, error: 'access-denied' },
    'status is an object': { id: 'newprog.files', status: { toString() { return 'empty'; } }, rows: [], coverageFrom: null, ms: 1, error: null },
    'a row is null': { id: 'newprog.files', status: 'ok', rows: [null], coverageFrom: null, ms: 1, error: null },
    'a row has no dates': { id: 'newprog.files', status: 'ok', rows: [{ path: DL + 'x.exe' }], coverageFrom: null, ms: 1, error: null },
  };
  for (const [label, c] of Object.entries(variants)) {
    const checks = checksFor({}).filter((x) => x.id !== c.id).concat([c]);
    const r = J.judgeScan(Object.assign({}, base, { checks }));
    assert.equal(r.summary.headline, 'could-not-check', label);
    assert.equal(H.find(r, 'check:' + c.id).status, 'could-not-check', label);
    assert.notEqual(r.reinstall.level, 'no-reason-found', label);
    H.tilesEqualRows(r, label);
  }
});

test('FC-P4 a failed, timed-out or skipped check is never counted as clear', () => {
  for (const [status, error] of [['failed', 'access-denied'], ['timedOut', 'budget'], ['skipped', 'selftest'], ['failed', 'error: boom']]) {
    const r = scan({}, {}, { checks: { 'remote.autoruns': bad('remote.autoruns', status, error) } });
    assert.equal(H.find(r, 'check:remote.autoruns').status, 'could-not-check', status);
    assert.equal(cleared(r), false, status);
    assert.notEqual(r.reinstall.level, 'no-reason-found', status);
  }
});

// ---- expectedChecks ---------------------------------------------------------------

test('FC-01 expectedChecks: [] must not read as "every check ran and nothing was found"', () => {
  const r = J.judgeScan(Object.assign({}, base, { checks: [], expectedChecks: [] }));
  assert.equal(cleared(r), false, 'headline was ' + r.summary.headline + ': "' + r.summary.text + '" with ' + r.findings.length + ' rows');
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('FC-02 expectedChecks with only misspelt ids must not read as clear', () => {
  const r = J.judgeScan(Object.assign({}, base, { checks: [], expectedChecks: ['quick-online', 'remote_services'] }));
  assert.equal(cleared(r), false, 'headline was ' + r.summary.headline + ' with ' + r.findings.length + ' rows');
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('FC-03 a failed check that was handed in still gets its row when expectedChecks leaves it out', () => {
  const checks = checksFor({}, { checks: { 'remote.services': bad('remote.services', 'failed', 'access-denied') } });
  const r = J.judgeScan(Object.assign({}, base, { checks, expectedChecks: S.COLLECTORS.quick.checks }));
  assert.ok(H.find(r, 'check:remote.services'), 'the failed remote.services check has no row at all');
  assert.equal(cleared(r), false);
});

// ---- coverage -------------------------------------------------------------------------

test('FC-P5 a log that starts after the chosen date is flagged (coverage short)', () => {
  const r = scan({}, {}, { coverage: { 'newprog.prefetch': '2026-12-15T00:00:00Z' } });
  assert.equal(H.find(r, 'check:newprog.prefetch').status, 'could-not-check');
  assert.equal(r.reinstall.grounds.find((g) => g.id === 'logs-reach-back').state, 'not-met');
});

test('FC-04 coverage that is not known must not count as "the logs reach back"', () => {
  const r = scan({}, {}, { coverage: { 'remote.prefetch': null, 'newprog.services': null, 'newprog.prefetch': null, 'newprog.pca': null } });
  const g = r.reinstall.grounds.find((x) => x.id === 'logs-reach-back');
  assert.notEqual(g.state, 'met', 'all four coverage dates were unknown, yet the ground reads "met"');
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

// ---- new programs whose date cannot be read ------------------------------------

test('FC-05 an unsigned download from the internet with no readable date is shown to the technician', () => {
  const r = runFixture('undated-download.json');
  assert.equal(r.newPrograms.dateUncertain.count, 1, 'it is at least kept in the date-uncertain bucket');
  assert.equal(cleared(r), false, 'headline "' + r.summary.text + '"');
  assert.notEqual(H.find(r, 'check:newprog.files').status, 'clear', 'check:newprog.files reads: ' + H.find(r, 'check:newprog.files').why.join(' '));
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('FC-06 the same download with only a last-modified date is shown too', () => {
  const r = scan({ 'newprog.files': [file(DL + 'helper-tool.exe', ['user-writable'], {}, [d(LATER, 'file-modified')], { zoneText: '[ZoneTransfer]\r\nZoneId=3\r\n' })] });
  assert.equal(cleared(r), false, 'headline "' + r.summary.text + '"');
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('FC-07 an installed-programs entry whose every date is after the chosen date is not waved through', () => {
  const r = runFixture('msi-entry-resettable-dates.json');
  assert.equal(cleared(r), false, 'headline "' + r.summary.text + '"; date-uncertain bucket holds ' + r.newPrograms.dateUncertain.count);
  assert.notEqual(r.reinstall.level, 'no-reason-found');
});

test('FC-08 a file with the name the customer remembered is shown even when it is dated just before the chosen date', () => {
  const r = scan({ 'remote.files': [file(DL + 'FooConnect.exe', ['typed-name', 'user-writable'], {}, [d('2026-12-08T10:00:00Z', 'file-created')])] }, { typedName: 'fooconnect' });
  const row = r.findings.find((f) => f.kind === 'new-program');
  assert.ok(row, 'no row for the file; hereBefore counter = ' + r.newPrograms.hereBefore + ', headline ' + r.summary.headline);
});

test('FC-14 a new unsigned program in ProgramData run by an old service is shown', () => {
  const exe = 'C:\\ProgramData\\Helper\\helpersvc.exe';
  const r = scan({ 'remote.files': [file(exe, ['service'], {}, [d(LATER, 'file-created')])], 'remote.services': [svc('HelperSvc', 'Helper Service', exe, [d(LONG_BEFORE, 'reg-key-lastwrite')])] });
  assert.ok(r.findings.some((f) => f.kind === 'new-program'), 'no row; hereBefore counter = ' + r.newPrograms.hereBefore + ', headline ' + r.summary.headline);
});

// ---- "not applicable" ------------------------------------------------------------------

test('FC-09 when every check says "not applicable" the advice is not "no reason to reinstall"', () => {
  const r = J.judgeScan(Object.assign({}, base, { checks: S.CHECK_IDS.map((id) => bad(id, 'skipped', 'not-applicable')) }));
  assert.equal(r.summary.headline, 'could-not-check');
  assert.notEqual(r.reinstall.level, 'no-reason-found', 'nothing was checked, yet the advice reads: ' + r.reinstall.text);
});

test('FC-10 a FAILED check cannot excuse itself by using the "not applicable" code', () => {
  const failedNa = bad('quick.processes', 'failed', 'not-applicable');
  const timedOutNa = bad('remote.services', 'timedOut', 'not-applicable: x');
  const contractRefuses = S.validateCheck(failedNa).length > 0 && S.validateCheck(timedOutNa).length > 0;
  const r = J.judgeScan(Object.assign({}, base, { checks: checksFor({}, { checks: { 'quick.processes': failedNa, 'remote.services': timedOutNa }, allowInvalid: true }) }));
  assert.ok(contractRefuses || r.reinstall.level !== 'no-reason-found',
    'the contract accepts status failed/timedOut with error "not-applicable", and the judge then reads: ' + r.reinstall.text + ' / ' + H.find(r, 'check:quick.processes').why[0]);
});

// ---- a tool's own records that cannot be dated --------------------------------

test('FC-P6 Supremo here before, with a session in its log since: asks, and counts the session', () => {
  const r = runFixture('supremo-old-install-log-inside.json');
  assert.equal(r.sessions.filter((s) => s.inWindow).length, 1);
  assert.match(H.textOf(H.find(r, 'tool:supremo')), /was used since/);
});

test('FC-11 the same log when the PC\'s time zone is not known: must not say "shows no use since"', () => {
  for (const host of [{ computerName: 'DESKTOP-7Q2K', utcOffsetMinutes: null }, undefined]) {
    const r = runFixture('supremo-old-install-log-inside.json', { host });
    const f = H.find(r, 'tool:supremo');
    assert.doesNotMatch(H.textOf(f), /shows no use since/, 'two dated log lines from after the chosen date were dropped (' + r.sessions.length + ' sessions)');
    assert.notEqual(r.reinstall.level, 'no-reason-found');
  }
});

test('FC-12 log lines written DD/MM/YYYY (not readable by the parser) must not become "shows no use since"', () => {
  const fx = H.loadFixture('supremo-old-install-log-inside.json');
  fx.rows['remote.toollogs'][0].lines = ['12/12/2026 11:00:05 Incoming connection from 123456789', '12/12/2026 11:20:44 Session closed'];
  const r = scan(fx.rows);
  assert.doesNotMatch(H.textOf(H.find(r, 'tool:supremo')), /shows no use since/, 'the log was written after the chosen date and has lines that could not be dated');
});

test('FC-13 a log that could not be read but was written after the chosen date must not become "shows no use since"', () => {
  const fx = H.loadFixture('supremo-old-install-log-inside.json');
  Object.assign(fx.rows['remote.toollogs'][0], { lines: [], contentRead: false });
  const r = scan(fx.rows);
  assert.doesNotMatch(H.textOf(H.find(r, 'tool:supremo')), /shows no use since/, 'the log file was last written on 12 Dec 2026, after the chosen date');
});
