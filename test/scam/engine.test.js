'use strict';

// Scam recovery: the engine (src/main/scam/engine.js), the one doorway the
// later IPC layer will call. The approved sample's whole case is walked here:
// quick check, full scan, five decisions (three fixes, one left with a
// reason, one quarantine), one put back, check again, the report data, then
// mark clean and the one counts-only Syncro note.
//
// The job folder is real (job.js in a temporary directory). PowerShell is
// NOT run: a fake runner answers for the five collectors (from the synthetic
// sample fixtures) and for act.ps1 (like the fake in actions.test.js), and a
// small fake PC carries each change from the fix to the next scan.
//
// WHAT A PASS HERE DOES NOT SHOW: that the real scripts behave as the fakes
// do. Nothing here has run on Windows.
//
// Everything is synthetic: Sam Carter, DESKTOP-7Q2K, ticket 48213, .example
// names. This repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src', 'main', 'scam');
const S = require(path.join(SRC, 'schema.js'));
const A = require(path.join(SRC, 'actions-schema.js'));
const JOB = require(path.join(SRC, 'job.js'));
const E = require(path.join(SRC, 'engine.js'));

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const SUBDOMAIN = 'example-shop';         // the fixture's (made-up) shop subdomain: it is on the fake PC, and must appear nowhere else
const TOKEN = 'T0KEN-canary-5f2e9a';      // stands in for the Syncro API token
const clone = (v) => JSON.parse(JSON.stringify(v));
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

const CASE = fixture('case-supremo-helpline.json');
const SETTINGS = fixture('settings-sample-pc.json');
const ACCOUNTS = fixture('accounts-sample-pc.json');
const SINCE = CASE.input.sinceUtc;

// ---------------------------------------------------------------------------
// The fake PC: the sample's checks, changed by each fix
// ---------------------------------------------------------------------------

function fakePc() {
  const pc = {
    checks: clone(CASE.checks.concat(SETTINGS.checks, ACCOUNTS.checks)),
    saved: new Map(),     // settingId|scope -> the row before a fix, for put-back
  };
  const rowsOf = (id) => (pc.checks.find((c) => c.id === id) || { rows: [] }).rows;
  pc.apply = (req) => {
    const t = req.target;
    if (req.actionId === 'disable-service') for (const id of ['remote.services', 'newprog.services', 'quick.services']) for (const r of rowsOf(id)) if (r.name === t.name && 'startMode' in r) r.startMode = 'disabled';
    if (req.actionId === 'remove-defender-exclusion') {
      const c = pc.checks.find((x) => x.id === 'settings.exclusions');
      c.rows = c.rows.filter((r) => !(r.kind === t.kind && r.source === t.source && r.value === t.value));
      if (!c.rows.length) c.status = 'empty';
    }
    if (Array.isArray(t.values)) {
      for (const v of t.values) for (const c of pc.checks) for (const r of c.rows || []) {
        if (r.settingId === v.settingId && r.scope === v.scope) {
          pc.saved.set(v.settingId + '|' + v.scope, clone(r));
          Object.assign(r, { present: false, valueKind: null, number: null, text: null });
        }
      }
    }
    if (req.actionId === 'quarantine-file') for (const id of ['remote.files', 'newprog.files']) for (const r of rowsOf(id)) if (S.pathKey(r.path) === S.pathKey(t.path)) r.exists = false;
  };
  pc.putBack = (req) => {
    if (Array.isArray(req.target.values)) {
      for (const v of req.target.values) for (const c of pc.checks) (c.rows || []).forEach((r, i) => {
        if (r.settingId === v.settingId && r.scope === v.scope && pc.saved.has(v.settingId + '|' + v.scope)) c.rows[i] = pc.saved.get(v.settingId + '|' + v.scope);
      });
    }
  };
  return pc;
}

// What collect-<x>.ps1 would print for the fake PC now.
function outputFor(pc, collector, scanUtc) {
  const src = collector === 'settings' ? SETTINGS : collector === 'accounts' ? ACCOUNTS : null;
  const host = clone(CASE.input.host);
  return {
    schema: S.SCHEMA_VERSION, collector, collectorVersion: '0.1.0', generatedAtUtc: scanUtc,
    input: { sinceUtc: SINCE, profileSid: SID, mode: 'scan', toolNameGiven: !!CASE.input.typedName },
    host: src ? Object.assign(clone(src.host), { utcOffsetMinutes: 0 }) : host,
    profile: src ? clone(src.profile) : clone(CASE.input.profile),
    checks: clone(pc.checks.filter((c) => S.CHECKS[c.id].collector === collector)),
  };
}

// A state each action records (actions-schema ACTIONS[..].state), as act.ps1 would.
function statesFor(req) {
  const t = req.target;
  switch (req.actionId) {
    case 'disable-service': return { before: { startMode: t.startMode, delayedStart: false }, after: { startMode: 'disabled', delayedStart: false } };
    case 'remove-defender-exclusion': return { before: { listed: true }, after: { listed: false } };
    case 'quarantine-file': return {
      before: { exists: true, sizeBytes: t.sizeBytes, sha256: 'ab'.repeat(32), quarantineId: null, quarantinePath: null },
      after: { exists: false, sizeBytes: t.sizeBytes, sha256: 'ab'.repeat(32), quarantineId: 'q-00000000000000a1', quarantinePath: 'C:\\ProgramData\\TMToolset\\Quarantine\\q-00000000000000a1.bin' },
    };
    default:
      if (Array.isArray(t.values)) return { before: { values: clone(t.values) }, after: { values: t.values.map((v) => Object.assign({}, v, { present: false, valueKind: null, number: null, text: null })) } };
      throw new Error('the fake has no state for ' + req.actionId);
  }
}

function fakeRunner(pc, calls, clock) {
  return async (opts) => {
    const base = path.basename(opts.scriptPath);
    if (base === A_SCRIPT) {
      const req = JSON.parse(opts.env.TM_SCAM_ACTION);
      calls.push('act:' + req.mode + ':' + req.actionId);
      // The protect list travels with every request, and holds the chosen account.
      assert.ok(req.protect && Array.isArray(req.protect.sids) && req.protect.sids.includes(SID));
      const st = statesFor(req);
      const r = { schema: 1, requestId: req.requestId, actionId: req.actionId, mode: req.mode, differs: [], ms: 5, notes: [] };
      if (req.mode === 'recheck') return Object.assign(r, { status: 'ready', error: null, before: st.before, after: null });
      if (req.mode === 'apply') { pc.apply(req); return Object.assign(r, { status: 'done', error: null, before: req.expect, after: st.after }); }
      pc.putBack(req);
      return Object.assign(r, { status: 'done', error: null, before: req.expect, after: req.restore });
    }
    const id = S.ALL_COLLECTOR_IDS.find((x) => S.COLLECTORS[x].script === base);
    assert.ok(id, 'a script the engine should not run: ' + base);
    calls.push('scan:' + id);
    // The shop's subdomain never reaches a collector.
    assert.ok(!JSON.stringify(opts.env).includes(SUBDOMAIN));
    return outputFor(pc, id, clock.peek());
  };
}
const A_SCRIPT = 'act.ps1';

function makeClock(startUtc) {
  let t = Date.parse(startUtc);
  return {
    now: () => { t += 60000; return new Date(t).toISOString(); },
    peek: () => new Date(t).toISOString(),
    ms: () => t,
  };
}

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-engine-'));
  const stick = path.join(base, 'stick', 'data');
  fs.mkdirSync(stick, { recursive: true });
  const clock = makeClock('2026-12-20T10:40:00Z');
  let n = 0;
  const store = JOB.createStore({
    dataRoot: stick, now: clock.now, randomHex: (bytes) => (++n).toString(16).padStart(bytes * 2, '0').slice(-bytes * 2),
    forbidden: () => [SUBDOMAIN], secrets: () => [TOKEN],
  });
  const pc = fakePc();
  const calls = [];
  let rq = 0;
  const engine = E.createEngine({
    store, runner: fakeRunner(pc, calls, clock), now: clock.now, clockMs: clock.ms,
    protect: () => ({ appRoots: ['E:\\TMToolset'], pids: [4242], paths: [] }),
    shopSubdomain: () => SUBDOMAIN,
    requestId: () => (++rq).toString(16).padStart(16, 'e'),
  });
  return { base, stick, store, pc, calls, engine, clock, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

const byId = (view, id) => view.results.findings.find((f) => f.id === id);
const EXCLUSION = 'change:exclusion:["path","preference","C:\\\\Users\\\\sam\\\\AppData\\\\Roaming\\\\svc"]';
const WINHELPER = 'prog:c:\\users\\sam carter\\appdata\\roaming\\winhelper\\winhelper.exe';

// Every value that must never leave main, in anything the engine returns.
function assertScreenSafe(data, where) {
  const text = JSON.stringify(data);
  assert.ok(!text.includes(SUBDOMAIN), where + ': the shop subdomain');
  assert.ok(!text.includes(TOKEN), where + ': the token');
  for (const k of E.MAIN_ONLY_NAMES) assert.ok(!text.includes('"' + k + '":'), where + ': the main-only field ' + k);
  assert.ok(!text.includes('E:\\\\TMToolset'), where + ': main\'s own folders');
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

test('the sample, start to finish: quick check, scan, five decisions, one put back, check again, report, clean, one note', async (t) => {
  const w = setup();
  t.after(w.cleanup);
  const E1 = w.engine;

  // --- the job ---
  const created = await E1.createJob({ computerName: 'DESKTOP-7Q2K', profileSid: SID, profileName: 'Sam Carter', sinceUtc: SINCE, ticketNumber: 48213 });
  assert.equal(created.ok, true, JSON.stringify(created));
  const jobId = created.data.job.jobId;
  assert.equal(created.data.job.state, 'open');

  // Syncro is off for this PC while the job is open, for this job and for every other tab.
  assert.equal((await E1.syncroGateForJob(jobId)).data.allowed, false);
  assert.equal((await E1.syncroGateForPc({ computerName: 'DESKTOP-7Q2K' })).data.allowed, false);

  // --- step 1: make it safe (quick collector only, saved as scan 1) ---
  const quick = await E1.quickCheck({ jobId, profilePath: PROFILE, toolName: 'supr' });
  assert.equal(quick.ok, true, JSON.stringify(quick));
  assert.deepEqual(w.calls, ['scan:quick']);
  assert.equal(quick.data.scanNumber, 1);
  assert.equal(quick.data.quick, true);
  assert.equal(quick.data.results.summary.partial, true, 'a quick check is never a full result');
  const sup1 = byId(quick.data, 'tool:supremo');
  assert.equal(sup1.runningNow, true);
  assertScreenSafe(quick.data, 'quick check');

  // --- step 3: the full scan (all five collectors, one budget), saved as scan 2 ---
  w.calls.length = 0;
  const scan = await E1.fullScan({ jobId, profilePath: PROFILE, toolName: 'supr', workPc: false });
  assert.equal(scan.ok, true, JSON.stringify(scan));
  assert.deepEqual(w.calls, S.ALL_COLLECTOR_IDS.map((id) => 'scan:' + id));
  assert.equal(scan.data.scanNumber, 2);
  assert.deepEqual(scan.data.collectors.map((c) => c.script), ['ok', 'ok', 'ok', 'ok', 'ok']);
  const r2 = scan.data.results;
  assert.equal(r2.summary.partial, false);
  assert.equal(r2.counts['needs-decision'], 6);
  assert.equal(r2.counts['could-not-check'], 1, 'the security log that only reaches back part way');
  assert.deepEqual(r2.findings.filter((f) => f.status === 'needs-decision').map((f) => f.id).sort(),
    ['change:lockin.task-manager', 'change:remote-desktop', 'change:update-paused', EXCLUSION, WINHELPER, 'tool:supremo'].sort());
  // Ours is left alone and offered nothing. Wiring review (end-to-end A):
  // ours counts as "No action" (merged status 'clear', outcome 'ours'), not as
  // "Left as it is", which is only what the technician left with a reason
  // (the approved sample shows "1 Left as it is" with Syncro and Splashtop listed).
  for (const id of ['tool:syncro', 'tool:splashtop']) { assert.equal(byId(scan.data, id).status, 'clear'); assert.equal(byId(scan.data, id).outcome, 'ours'); assert.equal(byId(scan.data, id).scanStatus, 'left'); assert.deepEqual(byId(scan.data, id).offers, []); }
  assertScreenSafe(scan.data, 'full scan');
  // The stored scan holds no subdomain, and the stored judge input none either.
  for (const name of fs.readdirSync(path.join(w.store.scamRoot, jobId))) {
    const p = path.join(w.store.scamRoot, jobId, name);
    if (fs.statSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'utf8').includes(SUBDOMAIN), name);
  }

  // What each row offers comes from the table and the stored scan.
  const supActs = await E1.listActions({ jobId, findingId: 'tool:supremo' });
  assert.equal(supActs.ok, true);
  assert.deepEqual(supActs.data.fixes.map((f) => f.actionId), ['stop-service', 'disable-service', 'disable-firewall-rule']);
  assert.ok(supActs.data.fixes.every((f) => f.available === true));
  // Two running processes and two program files: not offered as one button, and the screen is told why.
  assert.deepEqual(supActs.data.withheld, [{ actionId: 'stop-process', targets: 2 }, { actionId: 'quarantine-file', targets: 2 }]);
  assert.equal(supActs.data.canLeave, true);
  assertScreenSafe(supActs.data, 'listActions');

  // --- step 4: five decisions ---
  // A fix is never run without the technician's confirmation of that row.
  const unconfirmed = await E1.runAction({ jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, 'not-confirmed');
  assert.ok(!w.calls.some((c) => c.startsWith('act:')), 'nothing ran');

  const words = await E1.prepareAction({ jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  assert.equal(words.ok, true);
  assert.match(words.data.confirm, /^Switch off the background service SupremoService\?/);
  assert.equal(words.data.canPutBack, true);

  const fix = async (findingId, actionId) => {
    const r = await E1.runAction({ jobId, findingId, actionId }, { confirmed: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.outcome.status, 'done', JSON.stringify(r.data.outcome));
    assertScreenSafe(r.data, actionId);
    return r;
  };
  // 1-3: three fixes
  await fix('tool:supremo', 'disable-service');
  await fix(EXCLUSION, 'remove-defender-exclusion');
  const upd = await fix('change:update-paused', 'resume-windows-update');
  assert.equal(upd.data.outcome.canPutBack, true);
  // 4: one left, with a reason
  const left = await E1.runAction({ jobId, findingId: 'change:remote-desktop', actionId: 'leave', reason: 'The customer uses Remote Desktop to reach a work computer.' });
  assert.equal(left.ok, true, JSON.stringify(left));
  // A leave needs a reason.
  assert.equal((await E1.runAction({ jobId, findingId: 'change:lockin.task-manager', actionId: 'leave' })).code, 'bad-input');
  // 5: one quarantine
  const q = await fix(WINHELPER, 'quarantine-file');
  assert.deepEqual(q.data.outcome.notes, [], 'the quarantined file was listed in the evidence manifest');
  const man = await w.store.readManifest(jobId);
  assert.equal(man.data.entries.filter((e) => e.kind === 'quarantined').length, 1);

  const after5 = q.data.results;
  assert.deepEqual(['tool:supremo', EXCLUSION, 'change:update-paused', WINHELPER].map((id) => after5.findings.find((f) => f.id === id).status), ['fixed', 'fixed', 'fixed', 'fixed']);
  assert.equal(after5.findings.find((f) => f.id === 'change:remote-desktop').status, 'left');
  assert.equal(after5.findings.find((f) => f.id === 'change:remote-desktop').leftReason, 'The customer uses Remote Desktop to reach a work computer.');
  assert.equal(after5.counts['needs-decision'], 1, 'Task Manager still needs a decision');
  assert.equal(after5.counts.fixed, 4);
  // Wiring review (end-to-end A): ours is not counted as left; only Remote Desktop, which the technician left.
  assert.equal(after5.counts.left, 1, 'Remote Desktop only');

  // --- put one back: the Windows Update pause ---
  const updRow = after5.findings.find((f) => f.id === 'change:update-paused');
  assert.equal(updRow.putBack.length, 1);
  const back = await E1.putBack({ jobId, entrySeq: updRow.putBack[0].entrySeq }, { confirmed: true });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.data.outcome.status, 'done');
  assert.equal(back.data.results.findings.find((f) => f.id === 'change:update-paused').status, 'needs-decision');
  assert.equal(back.data.results.findings.find((f) => f.id === 'change:update-paused').outcome, 'undone');
  // A second put-back of the same fix is refused.
  assert.equal((await E1.putBack({ jobId, entrySeq: updRow.putBack[0].entrySeq }, { confirmed: true })).ok, false);

  // Not clean yet: two things need a decision, and nothing has been checked since the changes.
  const early = await E1.markClean({ jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(early.ok, false);
  assert.equal(early.code, 'not-clean-yet');
  assert.ok(early.why.some((l) => /need a decision/.test(l)));
  assert.ok(early.why.some((l) => /Scan again/.test(l)));

  // --- step 5: check again ---
  w.calls.length = 0;
  const again = await E1.checkAgain({ jobId, profilePath: PROFILE, toolName: 'supr', workPc: false });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.data.checkAgain, true);
  assert.equal(again.data.scanNumber, 3);
  const r3 = again.data.results;
  // The exclusion and the quarantined program are gone from the PC: still counted, as fixed.
  assert.equal(r3.findings.find((f) => f.id === EXCLUSION).status, 'fixed');
  assert.equal(r3.findings.find((f) => f.id === WINHELPER).status, 'fixed');
  // Wiring review (end-to-end C): switching Supremo's service off did not stop
  // it (the fake PC, like a real one, still shows it running and installed), so
  // the check again still finds it: it needs a decision again, and the fix made
  // stays listed and can still be put back. It is no longer claimed as fixed.
  const sup3 = r3.findings.find((f) => f.id === 'tool:supremo');
  assert.equal(sup3.status, 'needs-decision');
  assert.equal(sup3.outcome, 'still-found');
  assert.equal(sup3.putBack.length, 1);
  // The put-back pause is there again, and needs a decision.
  assert.equal(r3.findings.find((f) => f.id === 'change:update-paused').status, 'needs-decision');
  assert.equal(r3.counts['needs-decision'], 3);

  // --- step 6: the report data ---
  const rep = await E1.reportData({ jobId, typeId: 'fake-support-number', answers: { pretendedToBe: 'device-maker', pretendedName: 'HP', channel: 'search-result', connected: 'yes', paymentMethod: 'debit-card', lossBand: 'under-100', seen: ['card-number'], phoneInvolved: false, workUse: false }, technician: { name: 'Alex Green' }, options: { customerName: 'Sam Carter', computer: { model: 'HP Laptop 15', serial: '5CG1234ABC', windows: 'Windows 11 Home 25H2' } } });
  assert.equal(rep.ok, true, JSON.stringify(rep));
  assertScreenSafe(rep.data, 'report');
  const reportText = JSON.stringify(rep.data);
  assert.match(reportText, /We checked again on/);
  assert.match(reportText, /3 things still to deal with/);
  assert.match(reportText, /Changed, then put back as it was/);
  assert.match(reportText, /The customer uses Remote Desktop to reach a work computer\./);

  // --- finish: decide the last two, check again, mark clean ---
  await fix('change:lockin.task-manager', 'remove-lockin-policy');
  const left2 = await E1.runAction({ jobId, findingId: 'change:update-paused', actionId: 'leave', reason: 'The customer will let Windows update tonight.' });
  assert.equal(left2.ok, true);
  const left3 = await E1.runAction({ jobId, findingId: 'tool:supremo', actionId: 'leave', reason: 'Its service is switched off; the customer will have it removed at the shop.' });
  assert.equal(left3.ok, true, JSON.stringify(left3));
  assert.equal((await E1.markClean({ jobId, couldNotCheckAccepted: true, confirmed: true })).code, 'not-clean-yet', 'the last fix came after the last scan');
  const final = await E1.checkAgain({ jobId, profilePath: PROFILE, toolName: 'supr', workPc: false });
  assert.equal(final.data.results.counts['needs-decision'], 0);
  // The one check that could not run must be accepted first.
  const notAccepted = await E1.markClean({ jobId, couldNotCheckAccepted: false, confirmed: true });
  assert.equal(notAccepted.code, 'not-clean-yet');
  assert.ok(notAccepted.why.some((l) => /could not run/.test(l)));
  const clean = await E1.markClean({ jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.equal(clean.data.job.state, 'clean');
  // Fixed: the exclusion, the quarantined program, Task Manager. Left: Remote Desktop, the update pause and Supremo
  // (its service was switched off but it is still there). Ours is "No action", counted with clear: wiring review end-to-end A and C.
  assert.deepEqual(clean.data.counts, { 'needs-decision': 0, fixed: 3, left: 3, clear: final.data.results.counts.clear, 'could-not-check': 1 });
  // Once clean, no fix may start.
  assert.equal((await E1.runAction({ jobId, findingId: 'tool:supremo', actionId: 'stop-service' }, { confirmed: true })).ok, false);

  // --- Syncro: now one note, counts only ---
  assert.equal((await E1.syncroGateForJob(jobId)).data.allowed, true);
  assert.equal((await E1.syncroGateForPc({ computerName: 'DESKTOP-7Q2K' })).data.allowed, true);
  const preview = await E1.syncroNotePreview(jobId);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.data.counts, {
    remoteToolsFound: 1, remoteToolsRemoved: 0, newProgramsFound: 1, programsRemoved: 0, filesQuarantined: 1,
    settingsPutRight: 3, accountsSwitchedOff: 0, findingsLeft: 3, checksNotRun: 1, reinstallAdvised: preview.data.counts.reinstallAdvised,
  });
  const posted = [];
  const sent = await E1.sendSyncroNote({ jobId, post: async (n) => { posted.push(n); return { ok: true }; } });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].hidden, true);
  const noteText = JSON.stringify(posted[0]);
  for (const bad of ['Sam', 'sam', 'DESKTOP-7Q2K', 'Supremo', 'winhelper', '48213', 'C:\\\\', SUBDOMAIN, TOKEN]) assert.ok(!noteText.includes(bad), 'the note holds ' + bad);
  // Only once.
  assert.equal((await E1.sendSyncroNote({ jobId, post: async () => ({ ok: true }) })).ok, false);
  // A put-back after the note is sent would make the note untrue: refused.
  const r5 = (await E1.results(jobId)).data.results;
  const seqTm = r5.findings.find((f) => f.id === 'change:lockin.task-manager').putBack[0].entrySeq;
  const late = await E1.putBack({ jobId, entrySeq: seqTm }, { confirmed: true });
  assert.equal(late.ok, false);
  assert.equal(late.code, 'note-already-sent');

  // The job folder's path is for main only, and is never part of a screen answer.
  const folder = await E1.jobFolderPath(jobId);
  assert.equal(folder.data.path, path.join(w.store.scamRoot, jobId));
});

test('a put-back on a clean job moves it back to open first, and the Syncro gate closes again', async (t) => {
  const w = setup();
  t.after(w.cleanup);
  const E1 = w.engine;
  const jobId = (await E1.createJob({ computerName: 'DESKTOP-7Q2K', profileSid: SID, profileName: 'Sam Carter', sinceUtc: SINCE, ticketNumber: 48213 })).data.job.jobId;
  await E1.fullScan({ jobId, profilePath: PROFILE, toolName: 'supr' });
  const run = (findingId, actionId, reason) => E1.runAction(Object.assign({ jobId, findingId, actionId }, reason ? { reason } : {}), { confirmed: true });
  await run('change:update-paused', 'resume-windows-update');
  for (const id of ['tool:supremo', EXCLUSION, WINHELPER, 'change:remote-desktop', 'change:lockin.task-manager']) assert.equal((await run(id, 'leave', 'Left for this test.')).ok, true);
  await E1.checkAgain({ jobId, profilePath: PROFILE, toolName: 'supr' });
  assert.equal((await E1.markClean({ jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
  assert.equal((await E1.syncroGateForJob(jobId)).data.allowed, true);
  const seq = (await E1.results(jobId)).data.results.findings.find((f) => f.id === 'change:update-paused').putBack[0].entrySeq;
  const back = await E1.putBack({ jobId, entrySeq: seq }, { confirmed: true });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal((await w.store.openJob(jobId)).data.job.state, 'open');
  assert.equal((await E1.syncroGateForJob(jobId)).data.allowed, false);
});

test('a scan that finds something new on a clean job opens it again', async (t) => {
  const w = setup();
  t.after(w.cleanup);
  const E1 = w.engine;
  const jobId = (await E1.createJob({ computerName: 'DESKTOP-7Q2K', profileSid: SID, profileName: 'Sam Carter', sinceUtc: SINCE, ticketNumber: 48213 })).data.job.jobId;
  await E1.fullScan({ jobId, profilePath: PROFILE, toolName: 'supr' });
  for (const id of ['tool:supremo', EXCLUSION, WINHELPER, 'change:remote-desktop', 'change:lockin.task-manager', 'change:update-paused']) assert.equal((await E1.runAction({ jobId, findingId: id, actionId: 'leave', reason: 'Left for this test.' })).ok, true);
  assert.equal((await E1.markClean({ jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
  // Taking a "leave" back on a clean job reopens it (the finding needs a decision again).
  const undo = await E1.runAction({ jobId, findingId: 'change:update-paused', actionId: 'undo-leave' });
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(undo.data.job.state, 'open');
  assert.equal(byId(undo.data, 'change:update-paused').status, 'needs-decision');
});

test('refusals: a closed job, an unknown finding, a fix the row does not offer, bad input, no runner', async (t) => {
  const w = setup();
  t.after(w.cleanup);
  const E1 = w.engine;
  const jobId = (await E1.createJob({ computerName: 'DESKTOP-7Q2K', profileSid: SID, profileName: 'Sam Carter', sinceUtc: SINCE, ticketNumber: 48213 })).data.job.jobId;
  assert.equal((await E1.listActions({ jobId, findingId: 'tool:supremo' })).code, 'no-scan');
  await E1.fullScan({ jobId, profilePath: PROFILE, toolName: 'supr' });
  assert.equal((await E1.listActions({ jobId, findingId: 'tool:nothing' })).code, 'finding-not-found');
  assert.equal((await E1.runAction({ jobId, findingId: 'tool:nothing', actionId: 'disable-service' }, { confirmed: true })).code, 'finding-not-found');
  // A fix the table does not offer on that row is refused, and nothing runs.
  w.calls.length = 0;
  const wrong = await E1.runAction({ jobId, findingId: 'change:remote-desktop', actionId: 'remove-program' }, { confirmed: true });
  assert.equal(wrong.ok, false);
  assert.deepEqual(w.calls, []);
  // Bad input never reaches the store.
  assert.equal((await E1.results('not-a-job')).code, 'bad-input');
  assert.equal((await E1.runAction({ jobId, findingId: 'tool:supremo', actionId: 'disable-service', extra: 1 }, { confirmed: true })).code, 'bad-input');
  // An engine with no runner refuses to scan or fix.
  const bare = E.createEngine({ store: w.store, now: w.clock.now });
  assert.equal((await bare.fullScan({ jobId, profilePath: PROFILE })).code, 'no-runner');
  assert.equal((await bare.runAction({ jobId, findingId: 'tool:supremo', actionId: 'disable-service' }, { confirmed: true })).code, 'no-runner');
  // Closed: nothing more.
  assert.equal((await E1.closeJob(jobId)).data.job.state, 'closed');
  assert.equal((await E1.fullScan({ jobId, profilePath: PROFILE })).code, 'job-closed');
  assert.equal((await E1.runAction({ jobId, findingId: 'tool:supremo', actionId: 'leave', reason: 'x' })).code, 'job-closed');
});

test('a quick check with no job saves nothing and offers nothing to fix', async (t) => {
  const w = setup();
  t.after(w.cleanup);
  const r = await w.engine.quickCheck({ sinceUtc: SINCE, profileSid: SID, profilePath: PROFILE, toolName: 'supr' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.saved, false);
  assert.equal(r.data.job, null);
  assert.ok(!fs.existsSync(w.store.scamRoot) || fs.readdirSync(w.store.scamRoot).length === 0, 'no job folder was made');
  assertScreenSafe(r.data, 'quick check without a job');
});

test('forScreen takes every main-only field out at any depth', () => {
  const v = E.forScreen({ a: { protect: { appRoots: ['E:\\x'] }, rows: [{ shopSubdomain: 'x', keep: 1 }] }, judgeInput: { host: {} }, jobFolder: 'E:\\scam\\j', ok: true });
  assert.deepEqual(v, { a: { rows: [{ keep: 1 }] }, ok: true });
});

test('uninstallerPathOf reads the file an uninstall command starts', () => {
  assert.equal(E.uninstallerPathOf('"C:\\Program Files\\Tool\\uninst.exe" /S'), 'C:\\Program Files\\Tool\\uninst.exe');
  assert.equal(E.uninstallerPathOf('C:\\Tools\\remove.exe --quiet'), 'C:\\Tools\\remove.exe');
  assert.equal(E.uninstallerPathOf('MsiExec.exe /X{0000}'), '');
  assert.equal(E.uninstallerPathOf(null), '');
});
