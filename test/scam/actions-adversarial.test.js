'use strict';

// Scam recovery, adversarial review of stage 2 (fix actions): failing tests
// that show faults in actions.js, act.ps1, job.js and syncro-gate.js.
// TEST CODE, never shipped. Each test states the behaviour the code SHOULD
// have; a failure here is a fault found, not a broken test.
//
// Run: node --test test/scam/actions-adversarial.test.js
//   (set TM_TEST_PWSH to a PowerShell 7 to run the act.ps1 cases)
//
// Everything is made up: Sam Carter, DESKTOP-7Q2K, ticket 48213, .example
// names. This repository is public. NOTHING HERE HAS RUN ON WINDOWS: act.ps1
// runs under PowerShell 7 against the fakes in test/scam/ps-actions/stubs.ps1.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const S = require('../../src/main/scam/schema.js');
const A = require('../../src/main/scam/actions-schema.js');
const X = require('../../src/main/scam/actions.js');
const J = require('../../src/main/scam/job.js');
const G = require('../../src/main/scam/syncro-gate.js');
const F = require('./ps-actions/fake-pc.js');
const P = require('./ps-actions-adversarial/put-back-cases.js');

const SCRIPT = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'act.ps1');
const { SID, OTHER_SID, JOB, PROTECT, clone } = F;
const NOW = '2026-12-20T10:15:00.000Z';
const PC = 'DESKTOP-7Q2K';
const SUBDOMAIN = 'canary-shop-q7z';

function findPwsh() {
  if (process.env.TM_TEST_PWSH) return fs.existsSync(process.env.TM_TEST_PWSH) ? process.env.TM_TEST_PWSH : '';
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['pwsh'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : '';
}
const PWSH = findPwsh();
const skipPs = PWSH ? false : 'PowerShell 7 (pwsh) not found: set TM_TEST_PWSH to run act.ps1 against the fake Windows';

// ---------------------------------------------------------------------------
// A real job store in a temporary folder (the "stick").
// ---------------------------------------------------------------------------

async function newStore(t, forbidden) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-adv-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const stick = path.join(base, 'stick', 'data');
  fs.mkdirSync(stick, { recursive: true });
  let t0 = Date.parse(NOW);
  let n = 0;
  const clock = { now: () => new Date(t0).toISOString(), set: (iso) => { t0 = Date.parse(iso); } };
  const store = J.createStore({
    dataRoot: stick,
    now: clock.now,
    randomHex: (bytes) => (++n).toString(16).padStart(bytes * 2, '0').slice(-bytes * 2),
    forbidden: () => forbidden || [SUBDOMAIN],
  });
  const r = await store.createJob({ computerName: PC, profileSid: SID, profileName: 'Sam Carter', sinceUtc: '2026-12-09T14:00:00Z', ticketNumber: 48213 });
  assert.equal(r.ok, true, r.error);
  return { store, clock, jobId: r.data.job.jobId };
}

const TILES = () => ({ 'needs-decision': 0, fixed: 1, left: 0, clear: 7, 'could-not-check': 0 });
const DONE = { status: 'done', error: null, differs: [] };
const accountEntry = (jobId, seq, phase, over) => Object.assign({
  v: 1, jobId, seq, atUtc: NOW, phase, intentSeq: null, actionId: 'disable-account', findingId: 'account:' + OTHER_SID,
  target: { sid: OTHER_SID, name: 'Support' }, before: { enabled: true }, after: null, result: null, reverses: null, reason: null,
}, over);
const EMPTY_CHECK = (id) => ({ id, status: 'empty', ms: 3, error: null, notes: [], coverageFrom: null, rows: [] });

// ---------------------------------------------------------------------------
// actions.js fixtures (as in actions.test.js)
// ---------------------------------------------------------------------------

const job = (over) => Object.assign({
  v: 1, jobId: JOB, state: 'open', createdUtc: NOW, updatedUtc: NOW, cleanUtc: null, closedUtc: null, closedAs: null, pcKey: A.pcKeyFor(PC, SID), computerName: PC,
  profileSid: SID, profileName: 'Sam Carter', sinceUtc: '2026-12-09T00:00:00Z', ticketNumber: 48213, scans: 2, journalSeq: 0, syncro: { notePostedUtc: null }, purgeAfterUtc: null,
}, over);
const ref = (checkId, row) => ({ checkId, rowKey: S.rowKey(checkId, row) });

// ===========================================================================
// 1. act.ps1: put-back re-enables something that is no longer what was switched off
// ===========================================================================

test('act.ps1 put-back refuses when the service, task or firewall rule was re-pointed at another program after the fix', { skip: skipPs, timeout: 600000 }, async (t) => {
  const ids = Object.keys(P.MOVES);
  const targets = Object.fromEntries(ids.map((id) => [id, F.targetFor(id)]));

  // Recheck, then apply, on the scammed fake PC (as the real flow does).
  const r1 = F.runBatch(PWSH, SCRIPT, ids.map((id) => ({ name: id, request: F.request(id, 'recheck', targets[id]), state: F.basePc() })));
  const before = {};
  for (const id of ids) {
    const r = r1.results[id].result;
    assert.ok(r && r.status === 'ready', id + ' recheck: ' + JSON.stringify(r));
    before[id] = r.before;
  }
  const r2 = F.runBatch(PWSH, SCRIPT, ids.map((id) => ({ name: id, request: F.request(id, 'apply', targets[id], before[id]), state: F.basePc() })));
  const after = {};
  const afterPc = {};
  for (const id of ids) {
    const o = r2.results[id];
    assert.ok(o.result && o.result.status === 'done', id + ' apply: ' + JSON.stringify(o.result));
    after[id] = o.result.after;
    afterPc[id] = o.state;
  }

  // Put back: once on the PC as the fix left it (control: must work), once after it was re-pointed.
  const cases = [];
  for (const id of ids) {
    cases.push({ name: id + '/control', request: F.request(id, 'put-back', targets[id], after[id], before[id]), state: clone(afterPc[id]) });
    const moved = clone(afterPc[id]);
    P.MOVES[id].move(moved);
    cases.push({ name: id + '/re-pointed', request: F.request(id, 'put-back', targets[id], after[id], before[id]), state: moved });
  }
  const r3 = F.runBatch(PWSH, SCRIPT, cases);
  for (const id of ids) {
    await t.test(id + ': put-back on the PC as the fix left it is done (control)', () => {
      const r = r3.results[id + '/control'].result;
      assert.equal(r && r.status, 'done', JSON.stringify(r));
    });
    await t.test(id + ': put-back after it was re-pointed at ' + P.NEW_EXE + ' is refused and changes nothing', () => {
      const o = r3.results[id + '/re-pointed'];
      const r = o.result;
      assert.ok(r, 'no JSON result: ' + o.stdout + o.stderr);
      assert.equal(r.status, 'refused', 'put-back went ahead (' + P.MOVES[id].harm + '): ' + JSON.stringify(r) + ' log=' + JSON.stringify(o.log));
      assert.deepEqual(o.log, [], 'nothing may be changed');
    });
  }
});

// ===========================================================================
// 2. job.js: an interrupted fix can never be cleared, so the job can never be marked clean
// ===========================================================================

test('job.js: after an interrupted fix, "scan again" (as the refusal says) lets the job be marked clean', async (t) => {
  const j = await newStore(t);
  // Scan 1, then a fix whose intent was written but whose result never was (power cut, stick pulled, stick full).
  assert.equal((await j.store.saveScan(j.jobId, [], { finishedUtc: '2026-12-20T10:20:00Z' })).ok, true);
  const w = await j.store.appendJournal(j.jobId, accountEntry(j.jobId, 1, 'intent', { atUtc: '2026-12-20T10:25:00Z' }));
  assert.equal(w.ok, true, w.error);
  const first = await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true });
  assert.equal(first.code, 'not-clean-yet');
  assert.match(first.data.why.join(' '), /Scan again/);
  // The technician does what it says: scans again, later, and the PC is clean.
  j.clock.set('2026-12-20T11:00:00.000Z');
  assert.equal((await j.store.saveScan(j.jobId, [EMPTY_CHECK('quick.processes')], { finishedUtc: '2026-12-20T11:00:00Z' })).ok, true);
  const again = await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true });
  // Nothing in actions.js or job.js ever writes a result for the old intent, so this
  // refuses for ever with the same "Scan again" sentence: the job can only be abandoned
  // and the counts-only Syncro note can never be sent.
  assert.equal(again.ok, true, 'still refused after scanning again: ' + JSON.stringify(again.data && again.data.why));
});

// ===========================================================================
// 3. job.js + syncro-gate.js: a fix can be journalled on a job already marked clean
// ===========================================================================

test('job.js: a fix journalled after the job was marked clean is refused (or moves the job back to open)', async (t) => {
  const j = await newStore(t);
  assert.equal((await j.store.saveScan(j.jobId, [], { finishedUtc: '2026-12-20T10:20:00Z' })).ok, true);
  j.clock.set('2026-12-20T10:30:00.000Z');
  const c = await j.store.markClean(j.jobId, { counts: TILES(), couldNotCheckAccepted: true, confirmed: true });
  assert.equal(c.ok, true, c.error);
  // A plan made while the job was open (planAction checks state only then) and run
  // after "Mark clean": runAction never looks at the job's state, and appendJournal
  // refuses only a CLOSED job.
  j.clock.set('2026-12-20T10:40:00.000Z');
  const i = await j.store.appendJournal(j.jobId, accountEntry(j.jobId, 1, 'intent', { atUtc: '2026-12-20T10:40:00Z' }));
  const r = await j.store.appendJournal(j.jobId, accountEntry(j.jobId, 2, 'result', { atUtc: '2026-12-20T10:40:05Z', intentSeq: 1, after: { enabled: false }, result: Object.assign({}, DONE) }));
  const o = await j.store.openJob(j.jobId);
  const gate = await G.mayPostForJob(j.store, j.jobId);
  const stillCleanAndPostable = i.ok && r.ok && o.data.job.state === 'clean' && gate.allowed === true;
  assert.ok(!stillCleanAndPostable,
    'a change to the PC was journalled after the final scan, yet the job is still "clean" and the Syncro gate says yes ('
    + 'the note says "marked this PC clean after a final check")');
});

// ===========================================================================
// 4. actions.js / actions-schema.js: the customer's own account
// ===========================================================================

test('planAction: disable-account is refused for the customer\'s own account (sid = job.profileSid) even when the row is not flagged isChosen', () => {
  // The row's isChosen flag is the only guard (buildTarget); the target sid is never
  // compared with job.profileSid, and act.ps1 checks only the account it runs as.
  const own = Object.assign(clone(F.X.SAMPLE.account), { sid: SID, name: 'Sam Carter', isChosen: false, isRunningAs: false, hasProfile: true });
  const scan = { jobId: JOB, number: 2, checks: [{ id: 'accounts.local', status: 'ok', rows: [own] }] };
  const f = { id: 'account:' + SID, status: 'needs-decision', owner: { owner: 'not-recognised' }, identity: { level: 'weak' }, evidence: [], offers: [{ actionId: 'disable-account', rows: [ref('accounts.local', own)] }] };
  const r = X.planAction({
    job: job(), scan, findings: { jobId: JOB, scanNumber: 2, list: [f] }, protect: clone(PROTECT),
    request: { jobId: JOB, findingId: f.id, actionId: 'disable-account' },
  });
  assert.equal(r.ok, false, 'a plan to switch off the customer\'s own account was made: ' + JSON.stringify(r.plan && r.plan.target));
});

test('act.ps1: disable-account recheck refuses the customer\'s own account when the technician runs as another administrator', { skip: skipPs, timeout: 120000 }, () => {
  const st = F.basePc();
  st.currentSid = OTHER_SID;                 // the app runs as the shop's admin account; the customer is SID
  const target = { sid: SID, name: 'Sam Carter' };
  const req = F.request('disable-account', 'recheck', target);
  const o = F.runBatch(PWSH, SCRIPT, [{ name: 'own', request: req, state: st }]).results.own;
  assert.ok(o.result, o.stdout + o.stderr);
  assert.equal(o.result.status, 'refused', 'act.ps1 is ready to switch off the customer\'s own account: ' + JSON.stringify(o.result));
});

// ===========================================================================
// 5. job.js: one occurrence of the shop's subdomain anywhere makes the whole scan unsaveable
// ===========================================================================

test('job.js: a scan whose PC text happens to contain the shop subdomain is still saved (redacted), not refused whole', async (t) => {
  const j = await newStore(t);
  // The subdomain is stripped from its own field by name; but any other text holding it
  // (a file name, a hosts line, a log line, a user folder name) refuses the WHOLE scan
  // with "Tell the developer", so this PC can never be scanned in this job.
  const proc = EMPTY_CHECK('quick.processes');
  proc.status = 'ok';
  proc.rows = [{ pid: 4100, name: 'setup.exe', path: 'C:\\Users\\Sam Carter\\Downloads\\agent-' + SUBDOMAIN + '-setup.exe', sessionId: 1, ownerSid: SID, dates: [] }];
  const r = await j.store.saveScan(j.jobId, [proc, EMPTY_CHECK('quick.services')]);
  assert.equal(r.ok, true, 'scan refused whole: ' + r.code + ' / ' + r.error);
  const text = fs.readFileSync(path.join(j.store.scamRoot, j.jobId, 'scan-001.json'), 'utf8');
  assert.ok(!text.toLowerCase().includes(SUBDOMAIN), 'and the subdomain itself is not written');
});
