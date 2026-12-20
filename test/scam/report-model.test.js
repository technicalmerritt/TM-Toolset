'use strict';

// Tests for src/main/scam/report-model.js: the data behind the customer report
// (pages 1 to 3) and the results screen's three side panels.
// Run with: node --test test/scam/
//
// Everything is made up: Sam Carter, DESKTOP-7Q2K, ticket 48213, serial
// 5CG1234ABC. This repository is public.
//
// The fixtures test/scam/fixtures/report-*.json hold the interview answers, the
// job, the journal and the options. report-sample.json also holds its scan
// result (the engine's own Supremo case run through judge.js, with the sample's
// other findings added in the same shapes). The others name an engine case in
// `judgeFrom`, and this file runs the real judge.js on it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../../src/main/scam/schema.js');
const A = require('../../src/main/scam/actions-schema.js');
const J = require('../../src/main/scam/judge.js');
const G = require('../../src/main/scam/syncro-gate.js');
const P = require('../../src/main/scam/library/advice-plan.js');
const R = require('../../src/main/scam/report-model.js');

const FX = path.join(__dirname, 'fixtures');
const clone = (v) => JSON.parse(JSON.stringify(v));
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(FX, name), 'utf8'));

// FIX-AND-JOIN: judge.js now counts every check that exists (logic ADV2-11), so an
// engine case of the sixteen first-stage checks alone is "part of a scan". The
// report fixtures stand for whole scans, so the clean PC's 34 second-stage checks
// are handed in as well (the chosen account left unmarked, so they add no facts).
function stage2Clean() {
  const checks = clone(readJson('settings-clean-pc.json').checks.concat(readJson('accounts-clean-pc.json').checks));
  for (const c of checks) if (c.id === 'accounts.local') for (const r of c.rows) r.isChosen = false;
  return checks;
}
function judgeCase(name, edit) {
  const c = clone(readJson(name));
  if (edit) edit(c);
  return J.judgeScan(Object.assign({}, c.input, { checks: c.checks.concat(stage2Clean()) }));
}

/** A fixture as buildReport's input; `judgeFrom` is run through the real judge. */
function load(name) {
  const fx = readJson(name);
  if (fx.judgeFrom) fx.scanResult = judgeCase(fx.judgeFrom);
  delete fx.about;
  delete fx.judgeFrom;
  return fx;
}

function build(input) {
  const r = R.buildReport(input);
  assert.equal(r.ok, true, r.error);
  return r.data;
}

const FIXTURES = ['report-sample.json', 'report-phone-only.json', 'report-business.json', 'report-not-said.json'];

// Nothing found, but four checks failed (two remote-tool checks, two new-program checks).
const FOUR_FAILED = ['remote.toollogs', 'remote.autoruns', 'newprog.files', 'newprog.prefetch'];
function fourFailed() {
  const fx = load('report-phone-only.json');
  fx.scanResult = judgeCase('case-clean-pc.json', (c) => {
    c.checks = c.checks.map((k) => (FOUR_FAILED.includes(k.id) ? S.failedCheck(k.id, k.id === 'newprog.files' ? 'timedOut' : 'failed', 'access-denied') : k));
  });
  fx.typeId = 'fake-support-number';
  fx.answers = Object.assign({}, fx.answers, { connected: 'yes', pretendedToBe: 'device-maker', pretendedName: 'HP', channel: 'search-result' });
  return fx;
}

const ALL_CASES = () => FIXTURES.map((n) => [n, load(n)]).concat([['four-failed', fourFailed()]]);

const rowsOf = (d) => d.page2.table.rows;
const textsOf = (list) => list.map((s) => s.text);

// ---------------------------------------------------------------------------
// The join: engine findings -> the plan's findings
// ---------------------------------------------------------------------------

const tool = (owner, extra) => Object.assign({ id: 'tool:x', kind: 'remote-tool', title: 'X', status: 'needs-decision', owner: { owner, syncroState: null } }, extra || {});
const judgement = (findings, reinstall) => ({ findings, reinstall: reinstall || { level: 'no-reason-found', reasons: [] } });

test('planFindings: every field it gives is a field the plan reads, with its source named', () => {
  const pf = R.planFindings(judgement([]));
  assert.deepEqual(Object.keys(pf.findings).sort(), Object.keys(R.PLAN_FIELD_SOURCES).sort());
  assert.deepEqual(pf.sources, R.PLAN_FIELD_SOURCES);
  const plan = P.buildPlan({ typeId: 'fake-support-number', answers: {}, findings: pf.findings });
  assert.deepEqual(plan.problems.filter((p) => String(p.field || p.code || p).startsWith('findings')), []);
});

test('planFindings.remoteToolFound: a tool that is not ours, the customer\'s, work\'s, the maker\'s or old', () => {
  assert.equal(R.planFindings(judgement([tool('not-recognised')])).findings.remoteToolFound, true);
  assert.equal(R.planFindings(judgement([tool(undefined)])).findings.remoteToolFound, true);
  for (const o of R.NOT_EVIDENCE_OWNERS) assert.equal(R.planFindings(judgement([tool(o)])).findings.remoteToolFound, false, o);
  // Syncro linked to another account is evidence, whatever the owner label says.
  assert.equal(R.planFindings(judgement([tool('ours', { owner: { owner: 'ours', syncroState: 'someone-elses' } })])).findings.remoteToolFound, true);
  // A context tool or a check is never a remote tool.
  assert.equal(R.planFindings(judgement([{ id: 'ctx:a', kind: 'context-tool', owner: { owner: 'not-recognised' } }])).findings.remoteToolFound, false);
});

test('planFindings.remoteToolFound: a finished fix to a remote tool counts even when the latest scan no longer shows it', () => {
  const fx = load('report-sample.json');
  const without = clone(fx.scanResult);
  without.findings = without.findings.filter((f) => f.id !== 'tool:supremo');
  assert.equal(R.planFindings(without).findings.remoteToolFound, false);
  assert.equal(R.planFindings(without, { journal: fx.journal }).findings.remoteToolFound, true);
  // An unsound journal adds nothing.
  const bad = clone(fx.journal); bad[3].seq = 99;
  assert.equal(R.planFindings(without, { journal: bad }).findings.remoteToolFound, false);
});

test('planFindings.sessionsWithNobodyThere comes from the engine\'s reinstall reason', () => {
  assert.equal(R.planFindings(judgement([], { level: 'recommend', reasons: [{ id: 'unattended-sessions-outside-call' }] })).findings.sessionsWithNobodyThere, true);
  assert.equal(R.planFindings(judgement([], { level: 'recommend', reasons: [{ id: 'admin-level-remote-control' }] })).findings.sessionsWithNobodyThere, false);
});

test('planFindings: what the engine cannot see comes only from the technician\'s notes', () => {
  const none = R.planFindings(judgement([])).findings;
  assert.equal(none.emailWasOpen, false);
  assert.equal(none.savedPasswords, false);
  assert.equal(none.paymentPageSeen, false);
  assert.equal(none.bankSiteSeen, false);
  const yes = R.planFindings(judgement([]), { observed: { emailWasOpen: true, savedPasswords: 3, paymentPageSeen: true, bankSiteSeen: true } }).findings;
  assert.deepEqual([yes.emailWasOpen, yes.savedPasswords, yes.paymentPageSeen, yes.bankSiteSeen], [true, 3, true, true]);
  // Only a real true or a whole count above 0.
  const odd = R.planFindings(judgement([]), { observed: { emailWasOpen: 'yes', savedPasswords: '3', paymentPageSeen: 1, bankSiteSeen: null } }).findings;
  assert.deepEqual([odd.emailWasOpen, odd.savedPasswords, odd.paymentPageSeen, odd.bankSiteSeen], [false, false, false, false]);
  assert.equal(R.planFindings(judgement([]), { observed: { savedPasswords: 0 } }).findings.savedPasswords, false);
  assert.equal(R.planFindings(judgement([]), { observed: { savedPasswords: true } }).findings.savedPasswords, true);
  assert.equal(R.planFindings(judgement([]), { observed: { savedPasswords: 2.5 } }).findings.savedPasswords, false);
});

test('planFindings.reinstallAdvice: the engine\'s level in the plan\'s words; an unknown level is never "none"', () => {
  const lv = (level) => R.planFindings(judgement([], { level, reasons: [] })).findings.reinstallAdvice;
  assert.equal(lv('recommend'), 'recommend');
  assert.equal(lv('offer'), 'offer');
  assert.equal(lv('no-reason-found'), 'none');
  assert.equal(lv('something-new'), 'offer');
  assert.equal(lv(undefined), 'offer');
});

test('planFindings.reinstallReasons: the plan gets the reasons it has words for; the rest are listed as dropped', () => {
  // The engine's reasons; its 'no-reason-found' ids are grounds, which go in `grounds`, not `reasons`.
  const ids = Object.keys(S.REINSTALL_REASONS).filter((id) => S.REINSTALL_REASONS[id].level !== 'no-reason-found');
  const pf = R.planFindings(judgement([], { level: 'recommend', reasons: ids.map((id) => ({ id })).concat([{ id: 'made-up' }]) }));
  assert.deepEqual(pf.findings.reinstallReasons, ids.filter((id) => Object.prototype.hasOwnProperty.call(P.REINSTALL_REASONS, id)));
  assert.deepEqual(pf.droppedReasons.sort(), ids.filter((id) => !Object.prototype.hasOwnProperty.call(P.REINSTALL_REASONS, id)).sort());
  // The two the plan has no words for today (named in the hand-over).
  assert.deepEqual(pf.droppedReasons.sort(), ['grounds-not-confirmed', 'unidentified-program-persists']);
  // The report prints every engine reason on page 1, the dropped ones included.
  for (const id of ids) assert.ok(R.REINSTALL_WORDS[id], id);
});

// ---------------------------------------------------------------------------
// The approved sample, end to end
// ---------------------------------------------------------------------------

// Every place the report's wording differs from the approved sample
// (scratchpad sample2, 20 Dec). Content and order of the findings match.
const SAMPLE_DIFFERENCES = Object.freeze([
  'Step order: the library ranks "Change your email password" (rank 50) before "Reinstall Windows" (rank 70); the sample had the reinstall step second. The report keeps the plan\'s order.',
  'The card step says "dispute the payment" in the library\'s words; the sample said "the \u00a399 payment". The amount appears only in "You told us".',
  'The reinstall step\'s reasons come from the plan, which has no words for "unidentified-program-persists"; page 1\'s own reasons list prints all three.',
  '"It was not HP" is left out: the report says nothing about who called beyond the customer\'s own words.',
  '"The number came from a website that is not HP\'s" and the web-history sentence are left out: web history is not read in this stage.',
  '"All times are UK time" became "Times are from this computer\'s own clock" (or UTC when the time zone is unknown).',
  '"In short" says "moved one other program to a locked folder on this computer" (svc-helper.exe was quarantined, not removed); the sample said "removed two other programs".',
  'The exclusion\'s result reads "Exclusion removed"; the sample said "Put back".',
  '"Virus protection told to ignore a folder or file"; the sample said "a folder".',
  'The Windows Update and Task Manager dates read "About ..." because their source (a registry key\'s last-write time) moves when anything else in that key changes.',
  'The facts block reads "Wed 9 Dec 2026, 14:00"; the sample said "2 pm".',
  'Session times read "from about 14:05 to about 15:40" because tool-log times are marked approximate.',
  'The check-again line says one check could not be completed.',
  'The Remote Desktop reason is printed in quotes as the technician typed it, not rewritten as "you use it from your work laptop".',
  'Page 4 (the bank and police facts) is not built: it is second release.',
  'The panel\'s customer-to-check lines are marked "(your note)": the engine cannot read browser data, so they come from the technician.',
]);

test('the sample: page 1 has the sample\'s steps, in the plan\'s order, with the bank box and the warning', () => {
  const d = build(load('report-sample.json'));
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.plan.problems, []);
  assert.deepEqual(d.page1.steps.items.map((s) => s.id), ['card-dispute', 'email-password', 'reinstall', 'report']);
  assert.equal(d.page1.steps.from, 'library');
  assert.ok(d.page1.bankReminder && d.page1.bankReminder.from === 'library');
  assert.ok(d.page1.warning && d.page1.warning.from === 'library');
  assert.deepEqual(d.page1.facts.map((f) => [f.id, f.value]), [
    ['customer', 'Sam Carter'], ['computer', 'HP Laptop 15 \u00b7 5CG1234ABC'], ['windows', 'Windows 11 Home 25H2'], ['checked-from', 'Wed 9 Dec 2026, 14:00'],
  ]);
  assert.equal(d.meta.jobLabel, 'Job 48213 \u00b7 Wed 16 Dec 2026');
  assert.equal(d.meta.draft, false);
  assert.ok(SAMPLE_DIFFERENCES.length >= 10);
});

test('the sample: "In short" from the answers, the tool log, the journal and the reinstall advice', () => {
  const d = build(load('report-sample.json'));
  const s = d.page1.inShort.sentences;
  assert.deepEqual(s.filter((x) => x.from === 'library').map((x) => x.id), ['told-started', 'told-who', 'told-connected']);
  const own = textsOf(s.filter((x) => x.from !== 'library'));
  assert.deepEqual(own, [
    'This computer\'s own records show a remote-control program called Supremo.',
    'Supremo\'s own log shows 2 remote sessions: Thu 10 Dec from about 14:05 to about 15:40 (about 1 hour 35 minutes) and Fri 11 Dec from about 09:12 to about 09:18 (about 6 minutes). A log like this can be incomplete: it may not record every session.',
    'We removed Supremo and DriverFix Pro, moved one other program to a locked folder on this computer and put right 3 settings that had been changed.',
    'We also recommend reinstalling Windows, for the reasons below.',
    'One check could not be completed. It is listed on page 2.',
  ]);
  assert.equal(d.page1.reinstall.level, 'recommend');
  assert.deepEqual(d.page1.reinstall.reasons.map((r) => r.id), ['unattended-sessions-outside-call', 'unidentified-program-persists', 'admin-level-remote-control']);
  assert.ok(d.page1.reinstall.reasons.every((r) => /^[A-Z].*\.$/.test(r.text)));
  assert.deepEqual(d.plan.droppedReasons, ['unidentified-program-persists']);
});

test('the sample: page 2 table has the sample\'s findings, in its order, with what was done to each', () => {
  const d = build(load('report-sample.json'));
  assert.deepEqual(rowsOf(d).map((r) => [r.when.text, r.what, r.result.kind, r.result.text]), [
    ['10 Dec 14:02', 'Supremo remote-control program installed and set to start with Windows', 'fixed', 'Removed'],
    ['10 Dec 14:21', '"DriverFix Pro" installed during the session', 'fixed', 'Removed'],
    ['10 Dec 14:30', 'A program we could not identify (svc-helper.exe), set to start with Windows, added during the session', 'quarantined', 'Moved to a locked folder on this computer, kept for 30 days'],
    ['10 Dec 14:31', 'Virus protection told to ignore a folder or file', 'fixed', 'Exclusion removed'],
    ['About 10 Dec 14:33', 'Windows Update paused', 'fixed', 'Resumed'],
    ['About 10 Dec 14:35', 'Task Manager switched off', 'fixed', 'Switched back on'],
    ['Before', 'Remote Desktop is on', 'left', 'Left as it is. Reason given: "Customer uses it from their work laptop."'],
    ['\u2014', 'Other remote-control programs on our list, other new programs, other security settings, other signs of damage or lock-in and new accounts, password changes and internet settings', 'nothing-found', 'Nothing found in what we checked'],
    ['\u2014', 'One check that could not be completed', 'could-not-check', 'Could not check: see "What we could not check" below'],
  ]);
  assert.deepEqual(rowsOf(d).find((r) => r.result.kind === 'left').result.from, 'technician');
});

test('the sample: "You told us" holds only the answers, and the computer\'s records only the findings', () => {
  const d = build(load('report-sample.json'));
  const told = d.page2.youToldUs.sentences;
  assert.ok(told.every((s) => s.from === 'library' || s.from === 'answers'));
  assert.deepEqual(told.filter((s) => s.from === 'answers').map((s) => s.text), ['You told us the amount was \u00a399.']);
  const plan = P.buildPlan({ typeId: 'fake-support-number', answers: load('report-sample.json').answers, findings: d.plan.findings });
  assert.deepEqual(told.filter((s) => s.from === 'library').map((s) => s.text), plan.youToldUs.sentences.map((s) => s.text));
  const records = d.page2.pcRecords.sentences;
  assert.ok(records.every((s) => s.from === undefined), 'nothing from the answers or the library in the computer\'s records');
  assert.deepEqual(textsOf(records), [
    'Supremo first appeared on Thu 10 Dec 2026 at 14:02.',
    'Supremo\'s own log shows 2 remote sessions: Thu 10 Dec from about 14:05 to about 15:40 (about 1 hour 35 minutes) and Fri 11 Dec from about 09:12 to about 09:18 (about 6 minutes). A log like this can be incomplete: it may not record every session.',
    '2 other programs were added since Wed 9 Dec 2026: DriverFix Pro and svc-helper.exe.',
    '3 Windows settings were changed in the same period. They are in the table below.',
    'Times are from this computer\'s own clock.',
  ]);
  // Nothing the customer said is repeated in the records.
  for (const r of textsOf(records)) assert.ok(!/HP|debit|card|\u00a3|pounds|rang|searched/i.test(r), r);
});

test('the sample: remote-control programs still on the computer, the could-not-check list, the disclaimer and signatures', () => {
  const d = build(load('report-sample.json'));
  assert.deepEqual(d.page2.remoteTools.items.map((i) => [i.ownerLabel, i.text]), [
    ['ours', 'Syncro and Splashtop are ours. We use them to look after this computer for you.'],
    ['part-of-windows', R.QUICK_ASSIST],
  ]);
  assert.deepEqual(d.page2.couldNotCheck.items.map((i) => [i.checkId, i.text]), [
    ['accounts.signins', 'Windows only kept sign-in records back to 12 December.'],
    [null, 'Supremo\'s own records may not show every file that was copied.'],
    [null, R.LIMITS.accounts],
  ]);
  assert.deepEqual(d.page2.disclaimer, [R.DISCLAIMER.found, R.DISCLAIMER.reinstall, 'We checked again after a restart on 16 December at 16:40 and found nothing new in what we checked, but one check could not be completed.']);
  assert.deepEqual(d.page2.signatures.map((s) => [s.id, s.name]), [['technician', 'Alex Green'], ['customer', null]]);
});

test('the sample: page 3 is the library\'s', () => {
  const fx = load('report-sample.json');
  const d = build(fx);
  const plan = P.buildPlan({ typeId: fx.typeId, answers: fx.answers, findings: d.plan.findings });
  assert.equal(d.page3.from, 'library');
  for (const k of ['howItWorks', 'howToSpot', 'nextTime', 'alsoForThisScam', 'safePhrase']) assert.deepEqual(d.page3[k], plan[k], k);
});

test('the sample: the three panels', () => {
  const d = build(load('report-sample.json'));
  assert.deepEqual(d.panels.customerToCheck.items.map((i) => [i.id, i.source, i.stepId]), [
    ['payment-page', 'technician', 'card-dispute'], ['email-open', 'technician', 'email-password'], ['saved-passwords', 'technician', 'email-password'], ['card-number', 'answers', 'card-dispute'],
  ]);
  // Every customer-to-check line points at a step on page 1.
  const steps = new Set(d.page1.steps.items.map((s) => s.id));
  for (const i of d.panels.customerToCheck.items) assert.ok(steps.has(i.stepId), i.id);
  const ev = d.panels.evidence;
  assert.ok(ev.lines.includes('Quarantined files stay on this PC in a locked folder for 30 days, not on the USB stick. They can be put back until then.'));
  assert.ok(ev.lines.includes('Removed programs cannot be put back.'));
  assert.ok(!ev.lines.some((l) => /deleted after/i.test(l)), 'the promise is "kept for 30 days"');
  assert.deepEqual(ev.putBack.map((p) => p.actionId), ['quarantine-file', 'remove-defender-exclusion', 'resume-windows-update', 'remove-lockin-policy']);
  assert.equal(ev.putBack.find((p) => p.actionId === 'quarantine-file').keptUntilText, 'Kept on this PC until Fri 15 Jan 2027');
  assert.deepEqual(ev.cannotPutBack.map((p) => p.actionId), ['remove-program', 'remove-program']);
  assert.equal(d.panels.afterFixes.needsDecision, 0);
  assert.equal(d.panels.afterFixes.recheckDone, true);
});

test('the sample: the Syncro note is counts only, from syncro-gate, and may be sent because the job is clean', () => {
  const fx = load('report-sample.json');
  const d = build(fx);
  assert.equal(d.syncro.mayPost, true);
  assert.equal(d.syncro.why, G.WHY.allowed);
  // Wiring review (end-to-end A): "left as they are, each with a reason" counts
  // only what the technician left (1, Remote Desktop), not our own Syncro and
  // Splashtop, which count as nothing to do (the approved sample: "1 Left as it is").
  assert.deepEqual(d.syncro.counts, { remoteToolsFound: 1, remoteToolsRemoved: 1, newProgramsFound: 2, programsRemoved: 2, filesQuarantined: 1, settingsPutRight: 3, accountsSwitchedOff: 0, findingsLeft: 1, checksNotRun: 1, reinstallAdvised: 1 });
  assert.ok(Object.values(d.syncro.counts).every((v) => Number.isInteger(v)));
  // Nothing about the customer or the PC is in the Syncro part.
  const s = JSON.stringify(d.syncro);
  for (const x of ['Sam', 'Carter', 'DESKTOP', '5CG1234ABC', 'Supremo', 'svc', 'Users', '48213']) assert.ok(!s.includes(x), x);
  assert.deepEqual(d.tiles, { 'needs-decision': 0, fixed: 6, left: 1, clear: 10, 'could-not-check': 1, total: 18 });
  // Once sent, it may not be sent again.
  const sent = clone(fx); sent.job.syncro.notePostedUtc = '2026-12-16T16:50:00Z';
  assert.equal(build(sent).syncro.mayPost, false);
});

test('the sample\'s scan result has the engine\'s own shapes for the kinds the engine makes', () => {
  const real = judgeCase('case-supremo-helpline.json');
  const keysBy = (findings) => {
    const m = {};
    for (const f of findings) (m[f.kind] = m[f.kind] || new Set()).add(Object.keys(f).filter((k) => k !== 'coverageFrom').sort().join());
    return m;
  };
  // FIX-AND-JOIN: judgeCase now hands in the second-stage checks too; their rows
  // (judge-settings.js) have shapes of their own, so only first-stage rows are compared.
  const want = keysBy(real.findings.filter((f) => (f.checkIds || []).some((id) => S.CHECK_IDS.includes(id))));
  const got = keysBy(load('report-sample.json').scanResult.findings);
  for (const kind of ['remote-tool', 'new-program', 'check']) assert.deepEqual([...got[kind]], [...want[kind]], kind);
  // The only kind the engine does not make is the local 'setting' extension.
  assert.deepEqual(Object.keys(got).filter((k) => !want[k]), ['setting']);
});

// ---------------------------------------------------------------------------
// The other cases
// ---------------------------------------------------------------------------

test('nothing found, but four checks failed: every "nothing found" is "in what we checked", and all four are listed', () => {
  const d = build(fourFailed());
  const inShort = textsOf(d.page1.inShort.sentences);
  assert.ok(inShort.includes('In what we checked, we found no remote-control program used on this computer since Thu 10 Dec 2026, but some of those checks could not be completed (see page 2).'));
  assert.ok(inShort.includes('4 checks could not be completed. They are listed on page 2.'));
  const cnc = d.page2.couldNotCheck.items;
  assert.deepEqual(cnc.filter((i) => i.checkId).map((i) => i.checkId).sort(), FOUR_FAILED.slice().sort());
  assert.equal(cnc.length, 5, 'the four checks and the online-accounts limit');
  assert.ok(cnc.some((i) => i.text === 'We could not check the records remote-control programs keep.'));
  assert.equal(d.tiles['could-not-check'], 4);
  assert.ok(rowsOf(d).some((r) => r.result.kind === 'could-not-check' && r.what === '4 checks that could not be completed'));
  assert.ok(textsOf(d.page2.pcRecords.sentences)[0].endsWith('Some checks could not be completed: see "What we could not check" below.'));
  for (const line of R.pageText(d)) if (/nothing (was )?found|found nothing|found no\b(?! reason)/i.test(line)) assert.match(line, /in what we checked/i, line);
  assert.equal(d.page1.reinstall.level, 'offer');
  assert.equal(d.syncro.counts.checksNotRun, 4);
});

test('a failed check is never worded as nothing found (CR-01)', () => {
  const d = build(fourFailed());
  const failedIds = new Set(FOUR_FAILED.map((id) => 'check:' + id));
  for (const r of rowsOf(d)) assert.ok(!failedIds.has(r.findingId));
  const nothing = rowsOf(d).find((r) => r.result.kind === 'nothing-found');
  // Only checks with status 'clear' (the engine's 'empty' and 'ok') feed that row.
  const judged = d.tiles.clear;
  assert.ok(nothing && judged > 0);
});

test('no remote access at all (paid by phone only)', () => {
  const d = build(load('report-phone-only.json'));
  assert.deepEqual(d.problems, []);
  const own = textsOf(d.page1.inShort.sentences.filter((s) => s.from !== 'library'));
  assert.deepEqual(own, [
    'In what we checked, we found no remote-control program used on this computer since Thu 10 Dec 2026.',
    'We did not remove or change anything on this computer.',
    'We found no reason to recommend reinstalling Windows.',
  ]);
  assert.ok(d.page1.inShort.sentences.some((s) => s.text === 'Nobody connected to this computer and nothing was installed for them.'));
  assert.deepEqual(d.page1.steps.items.map((s) => s.id), ['card-dispute', 'report']);
  assert.equal(d.page1.reinstall.level, 'no-reason-found');
  assert.equal(d.page1.reinstall.title, R.REINSTALL_LEVEL_TEXT['no-reason-found'].title);
  assert.deepEqual(d.page1.reinstall.reasons, []);
  assert.deepEqual(d.page2.remoteTools.items.map((i) => i.ownerLabel), ['part-of-windows']);
  assert.deepEqual(d.page2.disclaimer, [R.DISCLAIMER.none]);
  assert.ok(!R.pageText(d).some((l) => /session/i.test(l)), 'no session wording without a remote tool');
  assert.ok(!rowsOf(d).some((r) => ['fixed', 'quarantined'].includes(r.result.kind)));
  assert.deepEqual(d.panels.evidence.putBack, []);
  assert.equal(d.plan.findings.remoteToolFound, false);
});

test('a business PC: the work step, the IT line after the fixes, and a draft while the job is open', () => {
  const d = build(load('report-business.json'));
  const ids = d.page1.steps.items.map((s) => s.id);
  assert.ok(ids.includes('work-it'), ids.join());
  assert.ok(d.page2.youToldUs.sentences.some((s) => s.text === 'This computer is also used for work.'));
  assert.ok(d.panels.afterFixes.lines.includes('This computer may belong to an employer: ask their IT support before reinstalling Windows or installing our agent.'));
  assert.deepEqual(d.panels.customerToCheck.items.map((i) => [i.id, i.stepId]), [['work', 'work-it']]);
  assert.equal(d.meta.draft, true);
  assert.deepEqual(d.meta.draftWhy, ['The job is still open: this is a draft.']);
  assert.equal(d.syncro.mayPost, false);
  assert.equal(d.syncro.why, G.WHY.open);
  assert.ok(d.syncro.counts, 'the counts are worked out, though they may not be sent yet');
});

test('a customer who would rather not say what they lost: no sum and no band anywhere', () => {
  const d = build(load('report-not-said.json'));
  assert.deepEqual(d.problems, []);
  for (const line of R.pageText(d)) assert.ok(!/\u00a3|\bpounds?\b|\bamount\b/i.test(line), line);
  assert.ok(d.page2.youToldUs.sentences.every((s) => s.from === 'library'));
  assert.ok(d.page1.steps.items.some((s) => s.id === 'bank-now'));
  assert.ok(d.page1.steps.items.some((s) => s.id === 'phone-device'));
  assert.equal(d.meta.timesNote, 'Times are in UTC, because this computer\'s time zone could not be read.');
  assert.deepEqual(d.page1.facts.map((f) => f.id), ['customer', 'checked-from']);
});

// ---------------------------------------------------------------------------
// CR-04: the rules, over every fixture
// ---------------------------------------------------------------------------

test('CR-04: no banned word in this file\'s own text, in any fixture', () => {
  for (const [name, fx] of ALL_CASES()) {
    const d = build(fx);
    const lines = R.ownText(d);
    assert.ok(lines.length > 20, name);
    for (const l of lines) assert.equal(R.ownTextFault(l), null, name + ': ' + l);
  }
});

test('CR-04: nothing on any page says the computer is safe, clean, secure or virus-free (the library included)', () => {
  for (const [name, fx] of ALL_CASES()) {
    const d = build(fx);
    for (const l of R.pageText(d)) {
      assert.ok(!R.PC_CLAIM_BAN.test(l), name + ': ' + l);
      assert.ok(!/\b(virus|malware)[- ]?free\b/i.test(l), name + ': ' + l);
    }
  }
});

test('CR-04: a sum of money comes only from the answers, in "You told us"', () => {
  for (const [name, fx] of ALL_CASES()) {
    const d = build(fx);
    const told = new Set(textsOf(d.page2.youToldUs.sentences));
    for (const l of R.pageText(d)) if (/\u00a3|\bpounds?\b|\bGBP\b/i.test(l)) assert.ok(told.has(l), name + ': ' + l);
    // The panels and the Syncro part carry no money either.
    assert.ok(!/\u00a3|pounds/i.test(JSON.stringify(d.panels) + JSON.stringify(d.syncro)), name);
  }
  // amountPaid is printed exactly, and only when it is a real amount.
  const fx = load('report-sample.json');
  fx.answers.amountPaid = 12.5;
  assert.ok(textsOf(build(fx).page2.youToldUs.sentences).includes('You told us the amount was \u00a312.50.'));
  fx.answers.amountPaid = '99';
  const d = build(fx);
  assert.ok(!R.pageText(d).some((l) => l.includes('\u00a3')));
  assert.deepEqual(d.problems, [{ code: 'answers.amountPaid' }]);
});

test('CR-04: the report speaks to the customer, and says nothing of who called beyond the customer\'s words', () => {
  for (const [name, fx] of ALL_CASES()) {
    const d = build(fx);
    const noFacts = Object.assign({}, d, { page1: Object.assign({}, d.page1, { facts: [] }) });
    const name2 = fx.answers.pretendedName;
    for (const l of R.ownText(noFacts)) {
      assert.equal(R.ownTextFault(l, ['who', 'third-person']), null, name + ': ' + l);
      if (name2) assert.ok(!l.includes(name2), name + ': ' + l);
    }
  }
  assert.equal(R.ownTextFault('It was not HP.'), 'who');
  assert.equal(R.ownTextFault('The scammer connected.'), 'who');
  assert.equal(R.ownTextFault('The customer was told.'), 'third-person');
  assert.equal(R.ownTextFault('The amount was not known by anyone.'), null);
});

test('CR-04: "nothing found" is always "in what we checked", and the could-not-check list is on the same page', () => {
  assert.equal(R.ownTextFault('Nothing found.'), 'nothing-found');
  assert.equal(R.ownTextFault('We found no remote-control program.'), 'nothing-found');
  assert.equal(R.ownTextFault('In what we checked, we found no remote-control program.'), null);
  assert.equal(R.ownTextFault('We found no reason to recommend reinstalling Windows.'), null);
  for (const [name, fx] of ALL_CASES()) {
    const d = build(fx);
    for (const l of R.ownText(d)) if (/nothing (was )?found|found nothing|found no\b(?! reason)/i.test(l)) assert.match(l, /in what we checked/i, name + ': ' + l);
    if (rowsOf(d).some((r) => r.result.kind === 'nothing-found')) assert.ok(d.page2.couldNotCheck.items.length >= 1, name);
    // Every check that could not be completed is listed in full on page 2.
    const failed = d.tiles['could-not-check'];
    assert.equal(d.page2.couldNotCheck.items.filter((i) => i.checkId).length, failed, name);
  }
});

test('CR-04: a date from a weak source is written as approximate', () => {
  const c = R._internals.clock(0);
  const when = (source, precision) => R._internals.whenCell({ timing: 'inside', utc: '2026-12-10T14:33:00Z', source, precision }, c);
  assert.deepEqual(when('reg-key-lastwrite'), { text: 'About 10 Dec 14:33', approximate: true });
  assert.deepEqual(when('event-time'), { text: '10 Dec 14:33', approximate: false });
  assert.deepEqual(when('folder-created'), { text: '10 Dec 14:33', approximate: false });
  assert.deepEqual(when('uninstall-installdate'), { text: 'About 10 Dec', approximate: true });
  assert.deepEqual(when('event-time', 'day'), { text: 'About 10 Dec', approximate: true });
  assert.deepEqual(when('made-up-source'), { text: 'About 10 Dec 14:33', approximate: true });
  assert.deepEqual(R._internals.whenCell({ timing: 'before', utc: '2026-12-01T00:00:00Z', source: 'event-time' }, c).text, 'Before');
  assert.deepEqual(R._internals.whenCell({ timing: 'unknown', utc: null }, c).text, 'Date not known');
  assert.deepEqual(R._internals.whenCell(null, c).text, 'Date not known');
  for (const [id, def] of Object.entries(S.DATE_SOURCES)) assert.equal(R.weakDate(id), def.resets === true || def.precision === 'day', id);
  // In the sample the first-appeared sentence for a weak source says "about".
  const fx = load('report-sample.json');
  fx.scanResult.findings.find((f) => f.id === 'tool:supremo').firstSeen.source = 'file-modified';
  assert.ok(textsOf(build(fx).page2.pcRecords.sentences).includes('Supremo first appeared on Thu 10 Dec 2026 at about 14:02.'));
});

test('CR-04: a session count names its log and says the log can be incomplete', () => {
  for (const [name, fx] of ALL_CASES()) {
    for (const l of R.pageText(build(fx))) {
      if (!/\bsessions?\b/.test(l) || !/\d+ remote sessions?|one remote session/.test(l)) continue;
      assert.match(l, /'s own log shows/, name + ': ' + l);
      assert.match(l, /can be incomplete/, name + ': ' + l);
    }
  }
  const fx = load('report-sample.json');
  fx.scanResult.sessions = fx.scanResult.sessions.slice(0, 1);
  const line = build(fx).page1.inShort.sentences.find((s) => s.id.startsWith('sessions-')).text;
  assert.match(line, /^Supremo's own log shows one remote session: .* A log like this can be incomplete: it may not record every session\.$/);
});

// The sample journal, cut or changed.
function sampleWith(editJournal) {
  const fx = load('report-sample.json');
  fx.journal = editJournal(clone(fx.journal));
  fx.job.journalSeq = fx.journal.length;
  return fx;
}
const supremoRow = (d) => rowsOf(d).find((r) => r.findingId === 'tool:supremo');

test('CR-04: a removal is claimed only from a confirmed (done) journal result', () => {
  // A failed removal.
  const failed = sampleWith((j) => { j[3].result = { status: 'failed', error: 'access-denied', differs: [] }; j[3].after = null; return j; });
  assert.deepEqual(A.validateJournal(failed.journal), []);
  let d = build(failed);
  assert.notEqual(supremoRow(d).result.kind, 'fixed');
  assert.ok(!/removed Supremo/.test(textsOf(d.page1.inShort.sentences).join(' ')));
  assert.ok(d.page2.remoteTools.items.some((i) => i.names.includes('Supremo')), 'still listed as on the computer');
  assert.equal(d.syncro.counts.remoteToolsRemoved, 0);

  // Interrupted: the intent was written, no result.
  const cut = sampleWith((j) => j.slice(0, 3));
  assert.deepEqual(A.validateJournal(cut.journal), []);
  d = build(cut);
  assert.equal(supremoRow(d).result.kind, 'interrupted');
  assert.equal(supremoRow(d).result.text, R.RESULT_TEXT.interrupted);
  assert.ok(!R.pageText(d).some((l) => /\bremoved\b/i.test(l) && /Supremo/.test(l)));
  assert.equal(d.meta.draft, true);
  assert.equal(d.panels.afterFixes.interrupted, 1);

  // An unsound journal: no claims at all.
  const bad = sampleWith((j) => { j[3].seq = 99; return j; });
  d = build(bad);
  assert.deepEqual(d.problems.filter((p) => p.code === 'journal-unsound'), [{ code: 'journal-unsound' }]);
  assert.ok(!rowsOf(d).some((r) => ['fixed', 'quarantined', 'undone'].includes(r.result.kind)));
  assert.ok(textsOf(d.page1.inShort.sentences).includes('We did not remove or change anything on this computer.'));
  assert.equal(d.meta.draft, true);
  assert.ok(d.meta.draftWhy.includes('The record of fixes could not be read, so nothing done is shown.'));
  assert.deepEqual(d.panels.evidence.putBack, []);
  assert.equal(d.syncro.counts.programsRemoved, 0);

  // A finding the scan marks 'fixed' with nothing in the journal behind it.
  const fx = load('report-sample.json');
  fx.journal = []; fx.job.journalSeq = 0;
  fx.scanResult.findings.find((f) => f.id === 'tool:supremo').status = 'fixed';
  assert.equal(supremoRow(build(fx)).result.kind, 'needs-decision');
});

test('a fix that was put back reads "Changed, then put back as it was" and is not counted as done', () => {
  const fx = sampleWith((j) => {
    const fix = j[9];   // the exclusion's result, seq 10
    const list = j.slice(0, 14);
    const target = fix.target;
    list.push({ v: 1, jobId: fix.jobId, seq: 15, atUtc: '2026-12-16T15:36:00Z', phase: 'intent', intentSeq: null, actionId: 'put-back', findingId: fix.findingId, target, before: fix.after, after: null, result: null, reverses: fix.seq, reason: null });
    list.push({ v: 1, jobId: fix.jobId, seq: 16, atUtc: '2026-12-16T15:37:00Z', phase: 'result', intentSeq: 15, actionId: 'put-back', findingId: fix.findingId, target, before: fix.after, after: fix.before, result: { status: 'done', error: null, differs: [] }, reverses: fix.seq, reason: null });
    return list;
  });
  assert.deepEqual(A.validateJournal(fx.journal), []);
  const d = build(fx);
  const row = rowsOf(d).find((r) => r.findingId && r.findingId.startsWith('setting:exclusion'));
  assert.deepEqual([row.result.kind, row.result.text], ['undone', 'Changed, then put back as it was']);
  assert.ok(textsOf(d.page1.inShort.sentences).some((t) => t.includes('put right 2 settings')));
  assert.equal(d.syncro.counts.settingsPutRight, 2);
});

test('a typed reason that breaks a rule is not printed; the row points to the job notes', () => {
  const bad = ['The PC is clean now.', 'Scammer did not use it.', 'Customer lost \u00a3200 on it.', 'See https://example.invalid', 'It is safe to keep.'];
  for (const reason of bad) {
    const fx = load('report-sample.json');
    fx.journal.find((e) => e.phase === 'decision').reason = reason;
    const d = build(fx);
    const row = rowsOf(d).find((r) => r.result.kind === 'left');
    assert.equal(row.result.text, R.RESULT_TEXT.leftReasonHidden, reason);
    assert.ok(!R.pageText(d).some((l) => l.includes(reason)), reason);
    assert.deepEqual(d.problems, [{ code: 'typed-reason-not-printed', findingId: 'setting:rdp.deny-connections' }], reason);
  }
  // A plain reason is printed as typed, in quotes, marked as the technician's.
  assert.equal(R._internals.typedReason('  Customer   uses it from work. ', [], 'x'), 'Customer uses it from work.');
});

test('the could-not-check wording follows the engine\'s reason', () => {
  const fx = load('report-sample.json');
  const f = fx.scanResult.findings.find((x) => x.id === 'check:accounts.signins');
  const say = (edit) => { const g = clone(fx); Object.assign(g.scanResult.findings.find((x) => x.id === f.id), edit); return build(g).page2.couldNotCheck.items[0].text; };
  assert.equal(say({ reasons: ['coverage-short'], coverageFrom: undefined }), 'Windows\' sign-in records do not go back as far as Wed 9 Dec 2026.');
  assert.equal(say({ reasons: ['failed'] }), 'We could not check sign-in records.');
  assert.equal(say({ reasons: ['truncated'] }), 'There was more in sign-in records than we could list, so not all of it was checked.');
  assert.equal(say({ reasons: ['coverage-unknown'] }), 'For sign-in records, we could not tell how far back the records go.');
  assert.equal(say({ reasons: ['dates-not-known'] }), 'In sign-in records, some items had no date we could rely on, so we could not tell whether they arrived before or after Wed 9 Dec 2026.');
  assert.equal(say({ notApplicable: true }), 'We could not check sign-in records: it is not part of this version of Windows.');
  for (const id of Object.keys(S.CHECKS)) assert.ok(R.CHECK_WORDS[id], id);
});

test('the reinstall advice: a technician who lowered it, and an unknown level read as a choice', () => {
  const fx = load('report-sample.json');
  fx.scanResult.reinstall = Object.assign({}, fx.scanResult.reinstall, { level: 'offer', override: { from: 'recommend', to: 'offer', lowered: true, reason: 'Customer will bring the PC back next week for a reinstall.', by: 'Alex Green' } });
  let d = build(fx);
  assert.equal(d.page1.reinstall.level, 'offer');
  assert.deepEqual(d.page1.reinstall.override, { from: 'technician', text: 'Our technician changed this advice. Their reason: "Customer will bring the PC back next week for a reinstall."' });
  assert.ok(!d.page2.disclaimer.includes(R.DISCLAIMER.reinstall));
  fx.scanResult.reinstall.level = 'something-new';
  fx.scanResult.reinstall.reasons = fx.scanResult.reinstall.reasons.concat([{ id: 'from-a-later-stage', level: 'offer', text: 'x', details: null, findingIds: [] }]);
  d = build(fx);
  assert.ok(!d.page1.reinstall.reasons.some((r) => r.id === 'from-a-later-stage'));
  assert.deepEqual(d.problems.filter((p) => p.code === 'reinstall-reason-no-words'), [{ code: 'reinstall-reason-no-words', id: 'from-a-later-stage' }]);
  assert.equal(d.page1.reinstall.level, 'offer');
  assert.equal(d.plan.findings.reinstallAdvice, 'offer');
});

test('buildReport refuses a job it cannot read or a scan that is missing, in plain words', () => {
  const fx = load('report-sample.json');
  const noJob = R.buildReport(Object.assign({}, fx, { job: { v: 1 } }));
  assert.equal(noJob.ok, false);
  assert.match(noJob.error, /job record could not be read.*Open the job again/);
  const noScan = R.buildReport(Object.assign({}, fx, { scanResult: null }));
  assert.equal(noScan.ok, false);
  assert.match(noScan.error, /no finished scan.*Run the checks first/);
  assert.equal(R.buildReport(null).ok, false);
});

test('buildReport is pure: the same answer twice, and its input is not changed', () => {
  for (const [name, fx] of ALL_CASES()) {
    const before = clone(fx);
    const a = R.buildReport(fx);
    const b = R.buildReport(fx);
    assert.deepEqual(a, b, name);
    assert.deepEqual(fx, before, name);
    assert.equal(a.data.schema, R.REPORT_SCHEMA);
  }
});

test('the report holds no secret values and no shop details', () => {
  for (const [name, fx] of ALL_CASES()) {
    const s = JSON.stringify(build(fx));
    assert.ok(!/password\s*[:=]|token|apikey|api key|syncromsp\.com|@[a-z0-9-]+\.[a-z]/i.test(s), name);
  }
});

test('every fixture is synthetic and its job, journal and answers are sound', () => {
  for (const n of FIXTURES) {
    const raw = fs.readFileSync(path.join(FX, n), 'utf8');
    assert.ok(raw.includes('Synthetic'), n);
    const fx = load(n);
    assert.deepEqual(A.validateJob(fx.job), [], n);
    assert.deepEqual(A.validateJournal(fx.journal), [], n);
    assert.equal(fx.scanResult.sinceUtc, fx.job.sinceUtc, n);
    assert.deepEqual(build(fx).plan.problems, [], n);
  }
});
