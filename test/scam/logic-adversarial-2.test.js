'use strict';

// ADVERSARIAL REVIEW (logic, second stage): judge-settings.js, windows-support.json,
// the join in judge.js, report-model.js and the seams between scan.js, the
// judge, the report data and the library plan.
//
// Every test here states what SHOULD happen. A failing test is a fault this
// review found; each carries its id (ADV2-NN) so the hand-over can point at
// it. Nothing in src/ was changed by this review.
//
// Everything is synthetic: Sam Carter, Pat Carter, DESKTOP-7Q2K, ticket 48213,
// .example addresses. Nothing here ran on Windows.
//
// Run with: node --test test/scam/logic-adversarial-2.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../../src/main/scam/schema.js');
const J = require('../../src/main/scam/judge.js');
const JS = require('../../src/main/scam/judge-settings.js');
const R = require('../../src/main/scam/report-model.js');
const SCAN = require('../../src/main/scam/scan.js');

const FX = path.join(__dirname, 'fixtures');
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(FX, name), 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));

const SINCE = '2026-12-09T14:00:00Z';
const SCAN_UTC = '2026-12-20T10:30:00Z';
const SESSION = { startUtc: '2026-12-10T14:05:00Z', endUtc: '2026-12-10T15:40:00Z' };
const SAM = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PAT = 'S-1-5-21-1111111111-2222222222-3333333333-1003';

/** The clean PC's 34 second-stage checks, freshly cloned. */
function cleanChecks() {
  return clone(readJson('settings-clean-pc.json').checks.concat(readJson('accounts-clean-pc.json').checks));
}
function edit(checks, id, fn) {
  const c = checks.find((x) => x.id === id);
  assert.ok(c, 'no check ' + id);
  fn(c);
  return checks;
}
function put(checks, id, replacement) {
  const i = checks.findIndex((x) => x.id === id);
  checks[i] = replacement;
  return checks;
}
function judge2(checks, extra) {
  for (const c of checks) assert.deepEqual(S.validateCheck(S.normaliseCheck(c)), [], 'fixture for ' + c.id + ' is not sound');
  return JS.judgeSettings(Object.assign({ checks, sinceUtc: SINCE, scanUtc: SCAN_UTC, utcOffsetMinutes: 0, sessions: [SESSION] }, extra || {}));
}
const clearRow = (r, g) => r.findings.find((f) => f.id === 'clear:' + g) || null;
const changes = (r) => r.findings.filter((f) => f.kind === 'change');
const textOf = (f) => [f.title].concat(f.why).join(' ');
const exclusion = (value, source) => ({ kind: 'path', source: source || 'preference', value, dates: [{ utc: '2026-12-10T14:31:04Z', source: 'reg-key-lastwrite' }] });
const ev5007 = (value, utc) => ({ eventId: 5007, oldValue: null, newValue: 'HKLM\\SOFTWARE\\Microsoft\\Windows Defender\\Exclusions\\Paths\\' + value + ' = 0x0', dates: [{ utc: utc || '2026-12-10T14:31:02Z', source: 'event-time' }] });
const setting = (settingId, scope, kind, number, text, lastWrite) => ({ settingId, scope, present: true, valueKind: kind, number, text, textCut: false, dates: lastWrite ? [{ utc: lastWrite, source: 'reg-key-lastwrite' }] : [] });

// ---------------------------------------------------------------------------
// (1) False comfort
// ---------------------------------------------------------------------------

test('ADV2-01 a Defender exclusion whose path merely contains a security product word is still a finding when that product is not installed', () => {
  // None of these products is on the PC: Security Center lists Defender only.
  const values = [
    'C:\\Users\\sam\\AppData\\Roaming\\reset-helper',          // "reset" contains "eset"
    'C:\\ProgramData\\Malwarebytes Helper',                    // a name anyone can choose
    'C:\\ProgramData\\Syncro\\bin',                            // a stranger's Syncro, the sample's own warning
  ];
  const checks = cleanChecks();
  put(checks, 'settings.exclusions', { id: 'settings.exclusions', status: 'ok', rows: values.map((v) => exclusion(v)), coverageFrom: null, ms: 10, error: null, notes: [] });
  put(checks, 'settings.defenderevents', { id: 'settings.defenderevents', status: 'ok', rows: values.map((v) => ev5007(v)), coverageFrom: '2026-11-01T08:00:00Z', ms: 10, error: null, notes: [] });
  const r = judge2(checks);
  const found = changes(r).filter((f) => f.id.startsWith('change:exclusion:'));
  const sec = clearRow(r, 'security');
  assert.equal(found.length, values.length,
    'only ' + found.length + ' of 3 exclusions added during the session became findings; the security clear row says: ' + (sec ? sec.why.join(' ') : '(none)'));
});

test('ADV2-02 Defender forced into passive mode with no other antivirus is never silent', () => {
  const checks = cleanChecks();
  edit(checks, 'settings.defender', (c) => { Object.assign(c.rows[0], { runningMode: 'Passive Mode', realTimeProtection: false, behaviourMonitor: false }); });
  const r = judge2(checks);
  const speaks = r.findings.filter((f) => f.status !== 'clear' && (f.checkIds || []).includes('settings.defender'));
  const sec = clearRow(r, 'security');
  assert.ok(speaks.length > 0,
    'no row says nothing is protecting this PC; the security clear row reads: "' + (sec ? sec.title + '" / ' + sec.why.join(' ') : '(none)"'));
});

test('ADV2-03 an antivirus that first appeared during the scam window is not presented as protecting the PC in a clear row', () => {
  const checks = cleanChecks();
  edit(checks, 'settings.defender', (c) => { Object.assign(c.rows[0], { runningMode: 'Passive Mode' }); });
  edit(checks, 'settings.antivirus', (c) => {
    c.rows.push({ displayName: 'PC Shield Pro', instanceGuid: '{11111111-2222-3333-4444-555555555555}', productState: 266240, productExe: 'C:\\ProgramData\\PCShield\\shield.exe', reportingExe: 'C:\\ProgramData\\PCShield\\shield.exe' });
  });
  put(checks, 'settings.antivirushistory', { id: 'settings.antivirushistory', status: 'ok', coverageFrom: '2026-11-01T08:00:00Z', ms: 10, error: null, notes: [],
    rows: [{ productName: 'PC Shield Pro', events: 3, dates: [{ utc: '2026-12-10T14:20:00Z', source: 'event-time' }] }] });
  const r = judge2(checks);
  const clear = r.findings.filter((f) => f.status === 'clear').map(textOf).join(' ');
  assert.doesNotMatch(clear, /PC Shield Pro/,
    'a product first registered at 14:20 during the remote session is endorsed in a clear row: ' + clear.slice(0, 300));
});

test('ADV2-04 a policy set during the remote session is never worded "set by an organisation", even when someone in the family has a school account', () => {
  const checks = cleanChecks();
  edit(checks, 'accounts.local', (c) => {
    c.rows.push({ sid: PAT, name: 'Pat Carter', accountExists: true, enabled: true, source: 'entra', passwordRequired: true, hiddenFromSignIn: false, hasProfile: true,
      profilePath: 'C:\\Users\\PatCarter', isChosen: false, isRunningAs: false, dates: [{ utc: '2025-09-01T16:00:00Z', source: 'folder-created' }] });
  });
  const v = 'C:\\Users\\sam\\AppData\\Roaming\\svc';
  put(checks, 'settings.exclusions', { id: 'settings.exclusions', status: 'ok', rows: [exclusion(v, 'policy')], coverageFrom: null, ms: 10, error: null, notes: [] });
  put(checks, 'settings.defenderevents', { id: 'settings.defenderevents', status: 'ok', rows: [ev5007(v)], coverageFrom: '2026-11-01T08:00:00Z', ms: 10, error: null, notes: [] });
  const r = judge2(checks);
  const f = changes(r).find((x) => x.id.startsWith('change:exclusion:'));
  assert.ok(f);
  assert.equal(f.duringSession, true);
  assert.doesNotMatch(f.title, /organisation/, 'title: ' + f.title);
  assert.equal(f.severity, 'action', 'severity ' + f.severity + ' for an exclusion added at 14:31 during the session');
  assert.equal(r.facts.protectionOff, true, 'the protectionOff fact for the reinstall advice was dropped');
});

test('ADV2-05 one old policy value does not make a newly set one read "already like this before the chosen date"', () => {
  const checks = cleanChecks();
  edit(checks, 'settings.update', (c) => {
    c.rows = c.rows.map((row) => {
      if (row.settingId === 'update.policy-wu-server') return setting('update.policy-wu-server', 'machine', 'string', null, 'http://wsus.example:8530', '2025-03-01T09:00:00Z');
      if (row.settingId === 'update.policy-no-auto-update') return setting('update.policy-no-auto-update', 'machine', 'dword', 1, null, '2026-12-10T14:33:00Z');
      return row;
    });
  });
  const r = judge2(checks);
  const f = changes(r).find((x) => x.id === 'change:update-policy');
  assert.ok(f, 'no update policy finding');
  assert.doesNotMatch(textOf(f), /already like this before the chosen date/,
    'NoAutoUpdate\'s key changed at 14:33 during the session, yet: ' + textOf(f));
  assert.equal(f.severity, 'action');
});

test('ADV2-06 "no deleted accounts" is not claimed when the account events check failed', () => {
  const checks = cleanChecks();
  put(checks, 'accounts.events', S.failedCheck('accounts.events', 'failed', 'access-denied'));
  const r = judge2(checks);
  const dmg = clearRow(r, 'damage');
  const parts = dmg ? dmg.parts.map((p) => p.part) : [];
  // An account made and deleted without ever being signed in leaves no folder:
  // only event 4726 shows it, and that check could not look.
  assert.ok(!parts.includes('deleted-accounts'), 'clear row title: "' + (dmg && dmg.title) + '" while accounts.events failed');
});

test('ADV2-07 "no devices disabled" is not claimed while a device is disabled', () => {
  const checks = cleanChecks();
  put(checks, 'settings.devices', { id: 'settings.devices', status: 'ok', coverageFrom: '2026-11-01T08:00:00Z', ms: 10, error: null, notes: [],
    rows: [{ kind: 'disabled', instanceId: 'USB\\ROOT_HUB30\\4&2A1B3C4D&0&0', name: 'USB Root Hub (USB 3.0)', deviceClass: 'USB', problemCode: 22, dates: [] }] });
  const r = judge2(checks);
  const dmg = clearRow(r, 'damage');
  assert.doesNotMatch(dmg ? dmg.title : '', /no devices disabled/, 'a USB hub is disabled, but the row reads: ' + (dmg && dmg.title));
});

test('ADV2-08 a Task Manager "debugger" is not skipped just because the file is named procexp64.exe', () => {
  const checks = cleanChecks();
  put(checks, 'settings.blockedtools', { id: 'settings.blockedtools', status: 'ok', coverageFrom: null, ms: 10, error: null, notes: [],
    rows: [{ kind: 'ifeo-debugger', scope: 'machine', location: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe',
      target: 'taskmgr.exe', command: '"C:\\Users\\sam\\AppData\\Roaming\\svc\\procexp64.exe"', dates: [{ utc: '2026-12-10T14:35:00Z', source: 'reg-key-lastwrite' }] }] });
  const r = judge2(checks);
  assert.ok(changes(r).some((f) => f.id.startsWith('change:blocked:')), 'an unsigned file in AppData named procexp64.exe replaces Task Manager and nothing is raised');
});

test('ADV2-09 a failed group-membership check does not make the account a "standard user"', () => {
  const checks = cleanChecks();
  put(checks, 'accounts.groups', S.failedCheck('accounts.groups', 'failed', 'access-denied'));
  const r = judge2(checks);
  // facts.standardUser === true meets the "standard-user-no-admin-approval" ground and
  // drops the "account is an administrator" reason in judge.reinstallAdvice.
  assert.notEqual(r.facts.standardUser, true, 'standardUser: ' + r.facts.standardUser + ' from a check that read nothing');
});

test('ADV2-10 a scan asked for the second-stage collectors never drops them silently', async () => {
  const input = { sinceUtc: SINCE, profileSid: SAM, profilePath: 'C:\\Users\\Sam Carter' };
  const runner = () => Promise.reject(new Error('Could not start PowerShell'));
  const out = await SCAN.runScan(input, { runner, collectors: ['quick', 'settings', 'accounts'] });
  const seen = new Set(out.judgement.findings.flatMap((f) => f.checkIds || []));
  const lost = S.STAGE2_CHECK_IDS.filter((id) => !seen.has(id));
  assert.deepEqual(lost, [], lost.length + ' second-stage checks asked for are nowhere in the judgement (checks counted: ' + JSON.stringify(out.judgement.checks) + ')');
});

test('ADV2-11 a full first-stage scan does not say "Every check ran" while 34 second-stage checks did not', () => {
  const c = readJson('case-clean-pc.json');
  const r = J.judgeScan(Object.assign({}, c.input, { checks: c.checks }));
  if (r.summary.headline !== 'nothing-found') return;   // only the wording of a clean run is in question
  assert.doesNotMatch(r.summary.text, /^Every check ran/, 'checks counted: ' + JSON.stringify(r.checks) + ' of ' + S.ALL_CHECK_IDS.length + ' that exist');
});

// ---------------------------------------------------------------------------
// (3) Dates
// ---------------------------------------------------------------------------

test('ADV2-12 a time from before the clocks went back is shown in the PC\'s clock time of that day, not today\'s offset', () => {
  // UK PC scanned in December (offset 0). The exclusion was added on 20 Oct at 14:31 BST = 13:31Z.
  const checks = cleanChecks();
  const v = 'C:\\Users\\sam\\AppData\\Roaming\\svc';
  put(checks, 'settings.exclusions', { id: 'settings.exclusions', status: 'ok', rows: [Object.assign(exclusion(v), { dates: [{ utc: '2026-10-20T13:31:04Z', source: 'reg-key-lastwrite' }] })], coverageFrom: null, ms: 10, error: null, notes: [] });
  put(checks, 'settings.defenderevents', { id: 'settings.defenderevents', status: 'ok', rows: [ev5007(v, '2026-10-20T13:31:02Z')], coverageFrom: '2026-09-01T08:00:00Z', ms: 10, error: null, notes: [] });
  // CORRECTED in the fix-and-join step: the review passed only utcOffsetMinutes 0,
  // and an offset of 0 in December is also Iceland, Ghana or Morocco, which do
  // not change their clocks, so 14:31 cannot be told from the offset alone. The
  // judge now takes the PC's time zone id (collect-new.ps1 reads it as
  // context.clock.timeZoneId) and knows the UK and EU rule; the PC in this
  // story is a UK PC, so the zone is given here.
  const r = JS.judgeSettings({ checks, sinceUtc: '2026-10-01T00:00:00Z', scanUtc: SCAN_UTC, utcOffsetMinutes: 0, timeZoneId: 'GMT Standard Time', sessions: [] });
  const f = changes(r).find((x) => x.id.startsWith('change:exclusion:'));
  assert.match(textOf(f), /20 Oct, 14:31/, 'the PC\'s clock read 14:31 that day; the row says: ' + f.why[0]);
  // Without a zone, today's offset is used for every time, as before (added in the fix-and-join step).
  const r0 = JS.judgeSettings({ checks, sinceUtc: '2026-10-01T00:00:00Z', scanUtc: SCAN_UTC, utcOffsetMinutes: 0, sessions: [] });
  assert.match(textOf(changes(r0).find((x) => x.id.startsWith('change:exclusion:'))), /20 Oct, 13:31/);
});

// ---------------------------------------------------------------------------
// (4) Counts
// ---------------------------------------------------------------------------

test('ADV2-13 two account events of the same kind for one account give rows with different ids', () => {
  const checks = cleanChecks();
  const ev = (utc) => ({ eventId: 4725, targetSid: SAM, targetName: 'Sam Carter', subjectSid: PAT, subjectName: 'Pat Carter', groupSid: null, memberSid: null, dates: [{ utc, source: 'event-time' }] });
  put(checks, 'accounts.events', { id: 'accounts.events', status: 'ok', coverageFrom: '2026-11-01T08:00:00Z', ms: 10, error: null, notes: [], rows: [ev('2026-12-10T14:40:00Z'), ev('2026-12-11T09:14:00Z')] });
  const r = judge2(checks);
  const ids = r.findings.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate finding ids: ' + ids.filter((x, i) => ids.indexOf(x) !== i).join(', '));
});

// ---------------------------------------------------------------------------
// (7) Windows support
// ---------------------------------------------------------------------------

test('ADV2-14 Windows 10 versions older than 1803 read "no longer gets security updates", not "could not tell"', () => {
  for (const [build, version] of [[16299, '1709'], [15063, '1703'], [14393, '1607'], [10586, '1511'], [10240, '1507']]) {
    const w = JS.windowsSupport({ build, editionId: 'Professional' }, SCAN_UTC);
    assert.equal(w.status, 'ended', 'Windows 10 ' + version + ' (build ' + build + ', updates ended by 10 Apr 2019 at the latest): ' + w.status + ' / ' + w.sentence);
  }
});

// ---------------------------------------------------------------------------
// (5) and (6) The report, and the join to the library plan
// ---------------------------------------------------------------------------

function stage1Clean() {
  const c = readJson('case-clean-pc.json');
  return { input: Object.assign({}, c.input, { sinceUtc: SINCE, scanUtc: SCAN_UTC }), checks: c.checks };
}
function judgeAll(stage2) {
  const s1 = stage1Clean();
  return J.judgeScan(Object.assign({}, s1.input, { checks: s1.checks.concat(stage2), expectedChecks: S.ALL_CHECK_IDS }));
}
function report(scanResult) {
  const fx = readJson('report-phone-only.json');
  delete fx.about; delete fx.judgeFrom;
  fx.job = Object.assign({}, fx.job, { sinceUtc: SINCE });
  fx.scanResult = scanResult;
  const r = R.buildReport(fx);
  assert.equal(r.ok, true, r.error);
  return r.data;
}
/** The clean PC, plus a new hidden administrator account made during the session. */
function newAdminChecks() {
  const checks = cleanChecks();
  const sid = 'S-1-5-21-1111111111-2222222222-3333333333-1009';
  edit(checks, 'accounts.local', (c) => c.rows.push({ sid, name: 'support', accountExists: true, enabled: true, source: 'local', passwordRequired: true, hiddenFromSignIn: true,
    hasProfile: false, profilePath: null, isChosen: false, isRunningAs: false, dates: [{ utc: '2026-12-10T14:25:00Z', source: 'password-set' }] }));
  edit(checks, 'accounts.groups', (c) => c.rows.push({ groupSid: 'S-1-5-32-544', memberSid: sid, memberName: 'DESKTOP-7Q2K\\support', memberKind: 'user', resolved: true }));
  put(checks, 'accounts.events', { id: 'accounts.events', status: 'ok', coverageFrom: '2026-11-01T08:00:00Z', ms: 10, error: null, notes: [], rows: [
    { eventId: 4720, targetSid: sid, targetName: 'support', subjectSid: SAM, subjectName: 'Sam Carter', groupSid: null, memberSid: null, dates: [{ utc: '2026-12-10T14:24:00Z', source: 'event-time' }] },
    { eventId: 4732, targetSid: null, targetName: 'Administrators', subjectSid: SAM, subjectName: 'Sam Carter', groupSid: 'S-1-5-32-544', memberSid: sid, dates: [{ utc: '2026-12-10T14:24:30Z', source: 'event-time' }] },
  ] });
  return checks;
}

test('ADV2-15 the report never says "no other change" while second-stage findings show changes in the period', () => {
  const j = judgeAll(newAdminChecks());
  const changed = j.findings.filter((f) => f.kind === 'change' && f.when && f.when.timing === 'inside');
  assert.ok(changed.length > 0, 'fixture: expected a change inside the period');
  const d = report(j);
  const records = d.page2.pcRecords.sentences.map((s) => s.text).join(' ');
  assert.doesNotMatch(records, /no other change/, '"The computer\'s own records show": ' + records);
});

test('ADV2-16 a second-stage change made during the session has its date in the report table, not "Date not known"', () => {
  const j = judgeAll(newAdminChecks());
  const d = report(j);
  const row = d.page2.table.rows.find((x) => x.findingId && x.findingId.startsWith('change:account:'));
  assert.ok(row, 'no table row for the new account');
  assert.notEqual(row.when.text, 'Date not known', 'Event 4720 dates it at 10 Dec 14:24, the table says: ' + row.when.text);
});

test('ADV2-17 "new accounts, password changes and internet settings: nothing found" is not printed when those checks failed', () => {
  const checks = cleanChecks();
  for (const id of ['accounts.local', 'accounts.proxy', 'accounts.hosts', 'accounts.dns', 'accounts.extensions', 'accounts.events']) put(checks, id, S.failedCheck(id, 'failed', 'access-denied'));
  const d = report(judgeAll(checks));
  const nothing = d.page2.table.rows.filter((x) => x.result.kind === 'nothing-found').map((x) => x.what).join(' ');
  assert.doesNotMatch(nothing, /new accounts|password changes|internet settings/, 'row "' + nothing + '" = Nothing found in what we checked, yet all six of those checks failed');
});

test('ADV2-18 the report does not say "nothing found" for new accounts beside a row for a new account', () => {
  const d = report(judgeAll(newAdminChecks()));
  const rows = d.page2.table.rows;
  const nothing = rows.filter((x) => x.result.kind === 'nothing-found').map((x) => x.what).join(' ');
  assert.ok(rows.some((x) => x.findingId && x.findingId.startsWith('change:account:')));
  assert.doesNotMatch(nothing, /new accounts/, 'the same table says a new administrator account was made AND "' + nothing + ': Nothing found in what we checked"');
});

test('ADV2-19 the report\'s "What" words say what the finding is, not just which check found it', () => {
  // A password change on the customer's existing account, and Remote Registry switched ON.
  const checks = cleanChecks();
  edit(checks, 'accounts.local', (c) => { c.rows.find((a) => a.sid === SAM).dates.push({ utc: '2026-12-10T14:50:00Z', source: 'password-set' }); });
  edit(checks, 'settings.services', (c) => { const s = c.rows.find((x) => x.name === 'RemoteRegistry'); Object.assign(s, { installed: true, state: 'running', startMode: 'auto' }); });
  const r = judge2(checks);
  const pw = changes(r).find((f) => f.id.startsWith('change:password:'));
  const rr = changes(r).find((f) => f.id === 'change:service-on:RemoteRegistry');
  assert.ok(pw && rr, 'fixture: ' + changes(r).map((f) => f.id).join(', '));
  const problems = [];
  if (/new Windows account/i.test(R.customerWhat(pw))) problems.push('password change printed as "' + R.customerWhat(pw) + '"');
  if (/switched off/i.test(R.customerWhat(rr))) problems.push('Remote Registry switched ON printed as "' + R.customerWhat(rr) + '"');
  assert.deepEqual(problems, []);
});

test('ADV2-20 page 1 prints the reasons behind the reinstall advice when they come from the second-stage checks', () => {
  const j = judgeAll(newAdminChecks());
  assert.equal(j.reinstall.level, 'recommend', 'fixture: ' + JSON.stringify(j.reinstall.reasons.map((x) => x.id)));
  const d = report(j);
  assert.ok(d.page1.reinstall.reasons.length > 0,
    'page 1: "' + d.page1.reinstall.title + '" / "' + d.page1.reinstall.text + '" with no reason printed (engine reasons: ' + j.reinstall.reasons.map((x) => x.id).join(', ') + '; problems: ' + JSON.stringify(d.problems) + ')');
});

test('ADV2-21 Windows out of support is not answered with "reinstalling Windows is your choice" and no word about updating', () => {
  const checks = cleanChecks();
  edit(checks, 'settings.windows', (c) => Object.assign(c.rows[0], { displayVersion: '24H2', build: 26100 }));
  const j = judgeAll(checks);
  assert.ok(j.reinstall.reasons.some((x) => x.id === 'windows-out-of-support'), 'fixture: ' + j.reinstall.reasons.map((x) => x.id).join(', '));
  const d = report(j);
  const page1 = R.pageText({ page1: d.page1 }).join(' ');
  assert.match(page1, /update|Extended Security Updates|no longer gets security updates/i,
    'page 1 says "' + d.page1.reinstall.title + '" and nothing about the real remedy (the engine\'s own reason says reinstalling the same version would not fix it)');
});

function samplePcJudgement() {
  const st2 = readJson('settings-sample-pc.json').checks.concat(readJson('accounts-sample-pc.json').checks);
  return judgeAll(st2);
}

test('ADV2-22 the report keeps the date a short log reaches back to (the sample: "Windows only kept sign-in records back to 12 December")', () => {
  const d = report(samplePcJudgement());
  const cnc = d.page2.couldNotCheck.items.map((x) => x.text).join(' ');
  assert.match(cnc, /12 December/, 'page 2 says: ' + cnc);
});

test('ADV2-23 the sample\'s own rows keep their names in the report table (Task Manager, a folder)', () => {
  const d = report(samplePcJudgement());
  const what = d.page2.table.rows.map((x) => x.what);
  assert.ok(what.some((w) => /Task Manager/.test(w)), 'table What column: ' + JSON.stringify(what));
  assert.ok(what.some((w) => /ignore a folder/.test(w)), 'table What column: ' + JSON.stringify(what));
});
