'use strict';

// Scam recovery: tests of the fix actions.
//   src/main/scam/actions.js   (plans, running, put-back, what the screen may offer)
//   src/main/scam/act.ps1      (the one script that changes the PC)
//
// 1. Static: act.ps1 against the contract (lint, its copies of the tables).
// 2. actions.js with a FAKE runner and journal: every refusal rule, the order
//    of journal and runs, outcomes that are not known, put-back.
// 3. actions.js driving the REAL act.ps1 on the fake Windows (needs pwsh).
// 4. ps-actions/act-cases.js: act.ps1 alone on the fake Windows, every action
//    (needs pwsh; see the note at its top on what a pass does NOT show).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const S = require('../../src/main/scam/schema.js');
const A = require('../../src/main/scam/actions-schema.js');
const X = require('../../src/main/scam/actions.js');
const F = require('./ps-actions/fake-pc.js');

const SCRIPT = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'act.ps1');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8');
const { SID, OTHER_SID, TOOL, JOB, PROTECT, ROW, clone } = F;
const NOW = '2026-12-20T10:15:00Z';
const LATER = '2026-12-20T10:20:00Z';

// ---------------------------------------------------------------------------
// 1. Static
// ---------------------------------------------------------------------------

const block = (src, name) => {
  const a = src.indexOf('# ==== ' + name + '-begin ====\n');
  const b = src.indexOf('# ==== ' + name + '-end ====');
  assert.ok(a >= 0 && b > a, name + ' markers missing');
  return src.slice(a + ('# ==== ' + name + '-begin ====\n').length, b).replace(/\n$/, '');
};

test('act.ps1 passes the contract\'s action lint (no restart, no wide delete, no eval, no writes to the stick, ASCII)', () => {
  assert.deepEqual(A.lintActionSource(SOURCE), []);
});

test('act.ps1 has LF line ends, no tabs and no trailing spaces', () => {
  assert.ok(!SOURCE.includes('\r'));
  assert.ok(!SOURCE.includes('\t'));
  const n = SOURCE.split('\n').findIndex((l) => /\s$/.test(l));
  assert.equal(n, -1, 'trailing space on line ' + (n + 1));
});

test('act.ps1 carries the contract\'s tables and its own local tables exactly as generated', () => {
  assert.equal(block(SOURCE, 'action-tables'), A.psActionTables());
  assert.equal(block(SOURCE, 'local-tables'), X.psLocalTables());
});

test('act.ps1: no Remove-Item, no recursion, no text run as code, programs started only in the three seams that start them', () => {
  const code = SOURCE.split('\n').filter((l) => !/^\s*#/.test(l));
  for (const l of code) {
    assert.doesNotMatch(l, /Remove-Item|-Recurse|Invoke-Expression|\biex\b|ScriptBlock\]::Create|Add-Type|Invoke-WebRequest|Invoke-RestMethod|Net\.WebClient|DownloadString/i, l);
    assert.doesNotMatch(l, /\$env:(?!TM_SCAM_ACTION\b|PROCESSOR_ARCHITEW6432\b)/i, l);
  }
  // Every program start: msiexec, sc and netsh by full path, and the checked uninstaller.
  const fnOf = (i) => { const lines = SOURCE.split('\n'); for (let k = i; k >= 0; k--) { const m = /^function ([A-Za-z-]+)/.exec(lines[k]); if (m) return m[1]; } return ''; };
  const all = SOURCE.split('\n');
  const where = (re) => all.map((l, i) => (re.test(l) && !/^\s*#/.test(l) ? fnOf(i) : null)).filter((x) => x !== null);
  assert.deepEqual(where(/Start-Process/), ['Invoke-TmProgram', 'Invoke-TmProgram']);
  assert.deepEqual(where(/&\s*\$(?!Handler\.)/), ['Invoke-TmSc', 'Invoke-TmNetsh']);
  const progCalls = all.filter((l) => /Invoke-TmProgram /.test(l) && !/^\s*#/.test(l));
  assert.equal(progCalls.length, 3, 'the seam itself and the two removal routes');
  assert.match(progCalls[1], /Invoke-TmProgram \(\$SysRoot \+ '\\System32\\msiexec\.exe'\) @\('\/x', \$t\['productCode'\]/);
  assert.match(progCalls[2], /Invoke-TmProgram \$t\['uninstallerPath'\] \$rest /);
  assert.match(SOURCE, /\$exe = \$SysRoot \+ '\\System32\\sc\.exe'/);
  assert.match(SOURCE, /\$exe = \$SysRoot \+ '\\System32\\netsh\.exe'/);
  assert.match(SOURCE, /Invoke-TmProgram \(\$SysRoot \+ '\\System32\\msiexec\.exe'\) @\('\/x', \$t\['productCode'\], '\/qn', '\/norestart'\)/);
});

test('act.ps1: every native seam has a fake in the stubs, so no stubbed run can reach the real thing', () => {
  const a = SOURCE.indexOf('# ---------- Native seams ----------');
  const b = SOURCE.indexOf('# ---------- Shared checks ----------');
  const seams = [...SOURCE.slice(a, b).matchAll(/^function ([A-Za-z]+-Tm[A-Za-z0-9]+)/gm)].map((m) => m[1]).filter((n) => n !== 'Open-TmBaseKey');
  const stubs = fs.readFileSync(path.join(__dirname, 'ps-actions', 'stubs.ps1'), 'utf8');
  const listed = [...stubs.slice(stubs.indexOf('$TmSeams = @(')).matchAll(/'([A-Za-z]+-Tm[A-Za-z0-9]+)'/g)].map((m) => m[1]);
  assert.ok(seams.length > 40);
  assert.deepEqual(seams.slice().sort(), listed.slice().sort());
  // Open-TmBaseKey is only ever called by the registry seams themselves.
  const uses = SOURCE.split('\n').filter((l) => /Open-TmBaseKey/.test(l) && !/^function/.test(l));
  assert.ok(uses.every((l) => /\$base = Open-TmBaseKey \$hive/.test(l)));
});

test('act.ps1 parses as PowerShell (pwsh parser)', { skip: process.env.TM_TEST_PWSH || spawnSync('which', ['pwsh']).status === 0 ? false : 'pwsh not found' }, () => {
  const pwsh = process.env.TM_TEST_PWSH || 'pwsh';
  const cmd = "$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:TM_PARSE, [ref]$t, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message + ' line ' + $_.Extent.StartLineNumber }; exit 1 }";
  for (const f of [SCRIPT, path.join(__dirname, 'ps-actions', 'stubs.ps1'), path.join(__dirname, 'ps-actions', 'harness.ps1')]) {
    const r = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', env: Object.assign({}, process.env, { TM_PARSE: f, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }) });
    assert.equal(r.status, 0, f + ': ' + r.stdout + r.stderr);
  }
});

// ---------------------------------------------------------------------------
// 2. actions.js: fixtures
// ---------------------------------------------------------------------------

const job = (over) => Object.assign({
  v: 1, jobId: JOB, state: 'open', createdUtc: NOW, updatedUtc: NOW, cleanUtc: null, closedUtc: null, closedAs: null, pcKey: A.pcKeyFor('DESKTOP-7Q2K', SID), computerName: 'DESKTOP-7Q2K',
  profileSid: SID, profileName: 'Sam Carter', sinceUtc: '2026-12-09T00:00:00Z', ticketNumber: 48213, scans: 2, journalSeq: 0, syncro: { notePostedUtc: null }, purgeAfterUtc: null,
}, over);

const ref = (checkId, row) => ({ checkId, rowKey: S.rowKey(checkId, row) });
const WINDOWS_PROC = Object.assign(clone(ROW.process), { pid: 812, name: 'svchost.exe', path: 'C:\\Windows\\System32\\svchost.exe' });
const OUR_PROC = Object.assign(clone(ROW.process), { pid: 6001, name: 'TM Toolset.exe', path: 'E:\\TM Toolset\\TM Toolset.exe' });
const scanOf = (over) => Object.assign({
  jobId: JOB, number: 2,
  checks: [
    { id: 'quick.processes', status: 'ok', rows: [clone(ROW.process), WINDOWS_PROC, OUR_PROC] },
    { id: 'accounts.local', status: 'ok', rows: [clone(F.X.SAMPLE.account)] },
    { id: 'accounts.hosts', status: 'ok', rows: [Object.assign(clone(F.X.SAMPLE.hostsLine), { lineNumber: F.HOSTS_LINE })] },
  ],
}, over);
const finding = (over) => Object.assign({
  id: 'tool:supremo', status: 'needs-decision', owner: { owner: 'not-recognised' }, identity: { level: 'weak' }, evidence: [{ path: TOOL }],
  offers: [{ actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)] }],
}, over);
const ACCOUNT_FINDING = { id: 'account:' + OTHER_SID, status: 'needs-decision', owner: { owner: 'not-recognised' }, identity: { level: 'weak' }, evidence: [], offers: [{ actionId: 'disable-account', rows: [ref('accounts.local', F.X.SAMPLE.account)] }] };
const HOSTS_FINDING = { id: 'hosts:203.0.113.9', status: 'needs-decision', owner: { owner: 'not-recognised' }, identity: { level: 'weak' }, evidence: [], offers: [{ actionId: 'remove-hosts-line', rows: [ref('accounts.hosts', Object.assign(clone(F.X.SAMPLE.hostsLine), { lineNumber: F.HOSTS_LINE }))] }] };
const findingsOf = (list, over) => Object.assign({ jobId: JOB, scanNumber: 2, list }, over);
const input = (over) => Object.assign({
  job: job(), scan: scanOf(), findings: findingsOf([finding(), ACCOUNT_FINDING, HOSTS_FINDING]), protect: clone(PROTECT),
  request: { jobId: JOB, findingId: 'tool:supremo', actionId: 'stop-process' },
}, over);

const refusedWith = (r, code) => {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(String(r.error).split(':')[0], code, JSON.stringify(r));
  assert.ok(typeof r.says === 'string' && r.says.length > 10 && /[.!]$/.test(r.says), 'a plain sentence: ' + r.says);
};

// A fake journal and a fake runner that answer like act.ps1 would.
function fakeJournal(start) {
  const entries = clone(start || []);
  const calls = [];
  return {
    entries, calls,
    read: async () => clone(entries),
    append: async (e, line) => { calls.push('append:' + e.phase); assert.ok(line.endsWith('\n') && line.indexOf('\n') === line.length - 1, 'one line'); entries.push(clone(e)); },
  };
}
const STATES = {
  'stop-process': { before: { running: true }, after: { running: false } },
  'disable-account': { before: { enabled: true }, after: { enabled: false } },
  'remove-hosts-line': { before: { linePresent: true, fileSha256: 'ab'.repeat(32) }, after: { linePresent: false, fileSha256: 'cd'.repeat(32) } },
};
function fakeRunner(calls, behave) {
  return async (opts) => {
    const req = JSON.parse(opts.env.TM_SCAM_ACTION);
    calls.push('run:' + req.mode);
    assert.deepEqual(Object.keys(opts.env), ['TM_SCAM_ACTION'], 'the request travels in one environment variable');
    assert.equal(path.basename(opts.scriptPath), 'act.ps1');
    assert.equal(opts.timeoutMs, X.timeoutFor(req.actionId));
    const st = STATES[req.actionId];
    const base = { schema: 1, requestId: req.requestId, actionId: req.actionId, mode: req.mode, differs: [], ms: 5, notes: [] };
    const b = behave && behave[req.mode];
    if (typeof b === 'function') return b(req, base);
    if (req.mode === 'recheck') return Object.assign(base, { status: 'ready', error: null, before: st.before, after: null });
    if (req.mode === 'apply') return Object.assign(base, { status: 'done', error: null, before: req.expect, after: st.after });
    return Object.assign(base, { status: 'done', error: null, before: req.expect, after: req.restore });
  };
}
let idn = 0;
const deps = (journal, calls, behave, extra) => Object.assign({
  runner: fakeRunner(calls, behave), journal: { read: journal.read, append: async (e, line) => { calls.push('append:' + e.phase); await journal.append(e, line); journal.calls.pop(); } },
  now: () => LATER, requestId: () => (++idn).toString(16).padStart(16, 'c'),
}, extra);

// ---------------------------------------------------------------------------
// 2a. planAction: each refusal rule on its own
// ---------------------------------------------------------------------------

test('planAction: a sound request gives a frozen plan built from the stored scan, never from the request', () => {
  const r = X.planAction(input());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.plan.target, { pid: 5120, name: 'Supremo.exe', path: TOOL, startUtc: '2026-12-10T14:05:00.000Z' });
  assert.ok(Object.isFrozen(r.plan) && Object.isFrozen(r.plan.target));
  assert.equal(r.plan.canPutBack, false);
  assert.match(r.plan.confirm, /\S/);
  assert.ok(r.plan.protect.paths.includes(PROTECT.paths[0]));
});

test('planAction refuses: a finding labelled ours (the shop\'s own tool)', () => {
  refusedWith(X.planAction(input({ findings: findingsOf([finding({ owner: { owner: 'ours' } })]) })), 'ours');
});

test('planAction refuses: a target in the Windows folder', () => {
  const f = finding({ offers: [{ actionId: 'stop-process', rows: [ref('quick.processes', WINDOWS_PROC)] }] });
  refusedWith(X.planAction(input({ findings: findingsOf([f]) })), 'protected-target');
});

test('planAction refuses: this app itself (its folder, and its own processes)', () => {
  const f = finding({ offers: [{ actionId: 'stop-process', rows: [ref('quick.processes', OUR_PROC)] }] });
  refusedWith(X.planAction(input({ findings: findingsOf([f]) })), 'protected-target');
  refusedWith(X.planAction(input({ protect: Object.assign(clone(PROTECT), { pids: [5120] }) })), 'protected-target');
});

test('planAction refuses: a path of something else labelled ours', () => {
  const ours = { id: 'tool:syncro', status: 'left', owner: { owner: 'ours' }, identity: { level: 'certain' }, evidence: [{ path: 'C:\\Users\\Sam Carter\\Downloads' }], offers: [] };
  refusedWith(X.planAction(input({ findings: findingsOf([finding(), ours]) })), 'protected-target');
});

test('planAction refuses: an action that is not in the table, or not offered for this finding', () => {
  refusedWith(X.planAction(input({ request: { jobId: JOB, findingId: 'tool:supremo', actionId: 'format-disk' } })), 'bad-request');
  refusedWith(X.planAction(input({ request: { jobId: JOB, findingId: 'tool:supremo', actionId: 'quarantine-file' } })), 'action-not-offered');
  refusedWith(X.planAction(input({ request: { jobId: JOB, findingId: 'tool:supremo', actionId: 'leave', reason: 'Customer uses it' } })), 'not-in-table');
  const f = finding({ offers: [{ actionId: 'quarantine-file', rows: [ref('quick.processes', ROW.process)] }] });
  refusedWith(X.planAction(input({ findings: findingsOf([f]), request: { jobId: JOB, findingId: 'tool:supremo', actionId: 'quarantine-file' } })), 'action-not-offered');
});

test('planAction refuses: a target that is not in the stored scan', () => {
  const ghost = Object.assign(clone(ROW.process), { pid: 9999 });
  refusedWith(X.planAction(input({ findings: findingsOf([finding({ offers: [{ actionId: 'stop-process', rows: [ref('quick.processes', ghost)] }] })]) })), 'row-not-found');
  const twice = scanOf(); twice.checks[0].rows.push(clone(ROW.process));
  refusedWith(X.planAction(input({ scan: twice })), 'row-ambiguous');
});

test('planAction refuses: extra fields, so a path, key, pid or command can never be passed in', () => {
  for (const extra of [{ path: 'C:\\Windows\\x.exe' }, { pid: 4 }, { target: { pid: 4 } }, { command: 'cmd /c del' }, { key: 'HKLM\\SOFTWARE' }]) {
    refusedWith(X.planAction(input({ request: Object.assign({ jobId: JOB, findingId: 'tool:supremo', actionId: 'stop-process' }, extra) })), 'bad-request');
  }
});

test('planAction refuses: a finding from another job, or from an older scan', () => {
  refusedWith(X.planAction(input({ request: { jobId: 'scam-20261219T090000Z-11111111', findingId: 'tool:supremo', actionId: 'stop-process' } })), 'finding-not-found');
  refusedWith(X.planAction(input({ findings: findingsOf([finding()], { jobId: 'scam-20261219T090000Z-11111111' }) })), 'finding-not-found');
  refusedWith(X.planAction(input({ scan: scanOf({ jobId: 'scam-20261219T090000Z-11111111' }) })), 'finding-not-found');
  refusedWith(X.planAction(input({ scan: scanOf({ number: 1 }), findings: findingsOf([finding()], { scanNumber: 1 }) })), 'finding-not-found');
  refusedWith(X.planAction(input({ findings: findingsOf([finding()], { scanNumber: 1 }) })), 'finding-not-found');
  refusedWith(X.planAction(input({ request: { jobId: JOB, findingId: 'tool:other', actionId: 'stop-process' } })), 'finding-not-found');
});

test('planAction refuses: a job that is not open, a finding that is clear or could not be checked', () => {
  refusedWith(X.planAction(input({ job: job({ state: 'clean', cleanUtc: LATER }) })), 'job-not-open');
  refusedWith(X.planAction(input({ findings: findingsOf([finding({ status: 'clear' })]) })), 'action-not-offered');
  refusedWith(X.planAction(input({ findings: findingsOf([finding({ status: 'could-not-check' })]) })), 'action-not-offered');
});

test('planAction: an offer of one action twice on one finding is refused as ambiguous', () => {
  const o = { actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)] };
  refusedWith(X.planAction(input({ findings: findingsOf([finding({ offers: [o, clone(o)] })]) })), 'action-not-offered');
});

// ---------------------------------------------------------------------------
// 2b. runAction: the journal around the run
// ---------------------------------------------------------------------------

test('runAction: re-check, then the journal intent BEFORE the change, then the change, then the journal result', async () => {
  const j = fakeJournal();
  const calls = [];
  const plan = X.planAction(input({ request: { jobId: JOB, findingId: 'account:' + OTHER_SID, actionId: 'disable-account' } })).plan;
  const out = await X.runAction(plan, deps(j, calls));
  assert.deepEqual(calls, ['run:recheck', 'append:intent', 'run:apply', 'append:result']);
  assert.equal(out.status, 'done');
  assert.equal(out.ok, true);
  assert.equal(out.canPutBack, true);
  assert.equal(out.outcomeKnown, true);
  assert.equal(out.intentSeq, 1);
  assert.equal(out.resultSeq, 2);
  assert.match(out.says, /^Done\. /);
  assert.deepEqual(A.validateJournal(j.entries), []);
  assert.deepEqual(j.entries.map((e) => e.phase), ['intent', 'result']);
  assert.deepEqual(j.entries[0].before, { enabled: true });
  assert.deepEqual(j.entries[1].after, { enabled: false });
  assert.deepEqual(j.entries[1].result, { status: 'done', error: null, differs: [] });
});

test('runAction: a plan that planAction did not issue (a copy, or made up) is refused, and nothing runs', async () => {
  const j = fakeJournal(); const calls = [];
  const plan = X.planAction(input()).plan;
  const copy = Object.assign({}, plan, { target: Object.assign({}, plan.target, { pid: 4 }) });
  refusedWith(await X.runAction(copy, deps(j, calls)), 'bad-request');
  refusedWith(await X.runAction(JSON.parse(JSON.stringify(plan)), deps(j, calls)), 'bad-request');
  assert.deepEqual(calls, []);
  assert.throws(() => { plan.target.pid = 4; }, TypeError);
});

test('runAction: a re-check that does not say "ready" changes nothing and writes nothing', async () => {
  for (const [status, error, differs] of [['changed-since-scan', 'changed', ['process-same']], ['refused', 'protected-target', ['target-not-protected']], ['nothing-to-do', 'already-so', []]]) {
    const j = fakeJournal(); const calls = [];
    const out = await X.runAction(X.planAction(input()).plan, deps(j, calls, { recheck: (req, base) => Object.assign(base, { status, error, differs, before: status === 'nothing-to-do' ? { running: false } : null, after: null }) }));
    assert.equal(out.status, status);
    assert.equal(out.journalled, false);
    assert.deepEqual(calls, ['run:recheck']);
    assert.deepEqual(j.entries, []);
  }
});

test('runAction: a runner that throws during the change leaves a journal result saying the outcome is not known', async () => {
  const j = fakeJournal(); const calls = [];
  const out = await X.runAction(X.planAction(input()).plan, deps(j, calls, { apply: () => { throw new Error('Could not start PowerShell: spawn EPERM'); } }));
  assert.deepEqual(calls, ['run:recheck', 'append:intent', 'run:apply', 'append:result']);
  assert.equal(out.status, 'failed');
  assert.equal(out.error, 'script-failed');
  assert.equal(out.outcomeKnown, false);
  assert.match(out.says, /may or may not have run/);
  assert.deepEqual(A.validateJournal(j.entries), []);
  assert.deepEqual(j.entries[1].result, { status: 'failed', error: 'script-failed', differs: [] });
  assert.equal(j.entries[1].after, null, 'the state after is not known');
});

test('runAction: a runner that times out, or never answers, leaves "script-timeout" in the journal', async () => {
  const j = fakeJournal(); const calls = [];
  const out = await X.runAction(X.planAction(input()).plan, deps(j, calls, { apply: () => Promise.reject(new Error('Timed out after 120 s')) }));
  assert.equal(out.error, 'script-timeout');
  assert.equal(out.outcomeKnown, false);
  assert.deepEqual(j.entries[1].result, { status: 'failed', error: 'script-timeout', differs: [] });

  const j2 = fakeJournal(); const calls2 = [];
  let killed = false;
  const d = deps(j2, calls2, { apply: () => new Promise(() => {}) }, { guardMs: 50 });
  const inner = d.runner;
  d.runner = (opts) => { opts.onChild({ kill: () => { killed = true; } }); return inner(opts); };
  const out2 = await X.runAction(X.planAction(input()).plan, d);
  assert.equal(out2.error, 'script-timeout');
  assert.equal(killed, true, 'the silent PowerShell is stopped');
  assert.deepEqual(j2.entries.map((e) => e.phase), ['intent', 'result']);
  assert.equal(A.openIntents(j2.entries).length, 0);
});

test('runAction: an answer that is not a sound result is "malformed-result", outcome not known', async () => {
  const j = fakeJournal(); const calls = [];
  const out = await X.runAction(X.planAction(input()).plan, deps(j, calls, { apply: (req, base) => Object.assign(base, { requestId: '0000000000000000', status: 'done', error: null, before: { running: true }, after: { running: false } }) }));
  assert.equal(out.status, 'failed');
  assert.match(out.error, /^malformed-result/);
  assert.equal(out.outcomeKnown, false);
  assert.equal(j.entries[1].result.status, 'failed');
});

test('runAction: when the intent cannot be written, nothing is changed', async () => {
  const j = fakeJournal(); const calls = [];
  const d = deps(j, calls);
  d.journal.append = async () => { throw new Error('EROFS'); };
  refusedWith(await X.runAction(X.planAction(input()).plan, d), 'journal-not-written');
  assert.deepEqual(calls, ['run:recheck']);
});

test('runAction: when the result cannot be written, the screen is told the state is not on record', async () => {
  const j = fakeJournal(); const calls = [];
  const d = deps(j, calls);
  const append = d.journal.append;
  d.journal.append = async (e, line) => { if (e.phase === 'result') throw new Error('stick removed'); return append(e, line); };
  const out = await X.runAction(X.planAction(input({ request: { jobId: JOB, findingId: 'account:' + OTHER_SID, actionId: 'disable-account' } })).plan, d);
  assert.equal(out.status, 'done');
  assert.equal(out.journalComplete, false);
  assert.equal(out.outcomeKnown, false);
  assert.equal(out.canPutBack, false);
  assert.match(out.says, /could not be written/);
  assert.deepEqual(A.openIntents(j.entries).map((e) => e.seq), [1], 'the intent stays open: the job cannot be called clean');
});

test('runAction: no job folder, or a journal that is not sound, refuses before anything runs', async () => {
  const calls = [];
  refusedWith(await X.runAction(X.planAction(input()).plan, { runner: fakeRunner(calls), now: () => LATER }), 'no-job-folder');
  refusedWith(await X.runAction(X.planAction(input()).plan, { runner: fakeRunner(calls), now: () => LATER, journal: { read: async () => [{ v: 9 }], append: async () => {} } }), 'journal-not-written');
  assert.deepEqual(calls, []);
});

test('runAction: one fix at a time per job', async () => {
  const j = fakeJournal(); const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const first = X.runAction(X.planAction(input()).plan, deps(j, calls, { apply: async (req, base) => { await gate; return Object.assign(base, { status: 'done', error: null, before: req.expect, after: { running: false } }); } }));
  await new Promise((r) => setTimeout(r, 10));
  refusedWith(await X.runAction(X.planAction(input()).plan, deps(fakeJournal(), [])), 'busy');
  release();
  assert.equal((await first).status, 'done');
});

test('runAction: the hosts file is copied to the stick before the line is removed, or nothing is changed', async () => {
  const req = { jobId: JOB, findingId: HOSTS_FINDING.id, actionId: 'remove-hosts-line' };
  const j = fakeJournal(); const calls = [];
  refusedWith(await X.runAction(X.planAction(input({ request: req })).plan, deps(j, calls, null, { keepHostsCopy: async () => { throw new Error('disk full'); } })), 'evidence-not-kept');
  assert.deepEqual(calls, ['run:recheck']);
  assert.deepEqual(j.entries, []);
  const j2 = fakeJournal(); const calls2 = [];
  const kept = [];
  const out = await X.runAction(X.planAction(input({ request: req })).plan, deps(j2, calls2, null, { keepHostsCopy: async (x) => { calls2.push('keep-copy'); kept.push(x); } }));
  assert.equal(out.status, 'done');
  assert.deepEqual(calls2, ['run:recheck', 'keep-copy', 'append:intent', 'run:apply', 'append:result']);
  assert.deepEqual(kept, [{ jobId: JOB, seq: 1, path: F.HOSTS }]);
});

// ---------------------------------------------------------------------------
// 2c. Put-back
// ---------------------------------------------------------------------------

async function doneFix() {
  const j = fakeJournal(); const calls = [];
  const out = await X.runAction(X.planAction(input({ request: { jobId: JOB, findingId: 'account:' + OTHER_SID, actionId: 'disable-account' } })).plan, deps(j, calls));
  assert.equal(out.status, 'done');
  return { j, seq: out.resultSeq };
}

test('put-back: planned from the journal entry, journalled around one run, and the earlier state is what is written back', async () => {
  const { j, seq } = await doneFix();
  const p = X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: seq, reason: 'It was the son\'s account' }, protect: PROTECT });
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.deepEqual(p.plan.expect, { enabled: false });
  assert.deepEqual(p.plan.restore, { enabled: true });
  const calls = [];
  const sent = [];
  const d = deps(j, calls, { 'put-back': (req, base) => { sent.push(req); return Object.assign(base, { status: 'done', error: null, before: req.expect, after: req.restore }); } });
  const out = await X.runPutBack(p.plan, d);
  assert.equal(out.status, 'done');
  assert.equal(out.jobBackToOpen, true);
  assert.match(out.says, /^Put back\. /);
  assert.deepEqual(calls, ['append:intent', 'run:put-back', 'append:result']);
  assert.equal(sent[0].actionId, 'disable-account');
  assert.deepEqual(sent[0].target, { sid: OTHER_SID, name: 'Support' });
  assert.deepEqual(A.validateJournal(j.entries), []);
  assert.deepEqual(j.entries.slice(2).map((e) => [e.phase, e.actionId, e.reverses]), [['intent', 'put-back', seq], ['result', 'put-back', seq]]);
});

test('put-back refuses a second time: at planning, and when an old plan is run again', async () => {
  const { j, seq } = await doneFix();
  const p = X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: seq }, protect: PROTECT });
  assert.equal((await X.runPutBack(p.plan, deps(j, []))).status, 'done');
  refusedWith(X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: seq }, protect: PROTECT }), 'already-put-back');
  const calls = [];
  refusedWith(await X.runPutBack(p.plan, deps(j, calls)), 'already-put-back');
  assert.deepEqual(calls, [], 'nothing ran the second time');
});

test('put-back refuses when the state has moved on: a later change to the same target, or the PC itself says so', async () => {
  const { j, seq } = await doneFix();
  // A later fix of the same account (say it was enabled again and disabled again).
  const later = await X.runAction(X.planAction(input({ request: { jobId: JOB, findingId: 'account:' + OTHER_SID, actionId: 'disable-account' } })).plan, deps(j, []));
  assert.equal(later.status, 'done');
  refusedWith(X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: seq }, protect: PROTECT }), 'changed-since-fix');

  const second = await doneFix();
  const p = X.planPutBack({ job: job(), entries: clone(second.j.entries), request: { jobId: JOB, entrySeq: second.seq }, protect: PROTECT });
  const out = await X.runPutBack(p.plan, deps(second.j, [], { 'put-back': (req, base) => Object.assign(base, { status: 'refused', error: 'changed-since-fix', differs: ['account-same'], before: { enabled: null }, after: null }) }));
  assert.equal(out.status, 'refused');
  assert.equal(out.error, 'changed-since-fix');
  assert.equal(out.jobBackToOpen, false);
  assert.match(out.says, /\S/);
});

test('put-back refuses: an action that cannot be undone, a result that was not done, an open intent, a closed job', async () => {
  const j = fakeJournal(); const calls = [];
  const out = await X.runAction(X.planAction(input()).plan, deps(j, calls));
  refusedWith(X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: out.resultSeq }, protect: PROTECT }), 'cannot-undo');
  refusedWith(X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: 1 }, protect: PROTECT }), 'not-a-fix');
  const { j: j2, seq } = await doneFix();
  refusedWith(X.planPutBack({ job: job({ state: 'closed', cleanUtc: LATER, closedUtc: LATER, closedAs: 'clean', purgeAfterUtc: A.purgeAfter(LATER) }), entries: clone(j2.entries), request: { jobId: JOB, entrySeq: seq }, protect: PROTECT }), 'job-not-open');
  refusedWith(X.planPutBack({ job: job(), entries: clone(j2.entries), request: { jobId: JOB, entrySeq: seq, extra: 1 }, protect: PROTECT }), 'bad-request');
  // A put-back that died half-way: its intent is open, so it is not offered again.
  const p = X.planPutBack({ job: job(), entries: clone(j2.entries), request: { jobId: JOB, entrySeq: seq }, protect: PROTECT });
  const d = deps(j2, []);
  const append = d.journal.append;
  d.journal.append = async (e, line) => { if (e.phase === 'result') throw new Error('stick removed'); return append(e, line); };
  const dead = await X.runPutBack(p.plan, d);
  assert.equal(dead.journalComplete, false);
  refusedWith(X.planPutBack({ job: job(), entries: clone(j2.entries), request: { jobId: JOB, entrySeq: seq }, protect: PROTECT }), 'changed-since-fix');
});

// ---------------------------------------------------------------------------
// 2d. What the screen may offer
// ---------------------------------------------------------------------------

test('listActionsFor: only the table\'s actions, with their words; nothing for ours, clear or could-not-check', () => {
  const list = X.listActionsFor(finding({ offers: [{ actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)] }, { actionId: 'format-disk', rows: [] }, { actionId: 'quarantine-file', rows: [ref('quick.processes', ROW.process)] }] }));
  assert.deepEqual(list.map((x) => x.actionId), ['stop-process']);
  assert.equal(list[0].label, A.actionText('stop-process', {}).label);
  assert.equal(list[0].canPutBack, false);
  assert.equal(list[0].available, null);
  assert.deepEqual(X.listActionsFor(finding({ owner: { owner: 'ours' } })), []);
  assert.deepEqual(X.listActionsFor(finding({ status: 'clear' })), []);
  assert.deepEqual(X.listActionsFor(finding({ status: 'could-not-check' })), []);
  const o = { actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)] };
  assert.deepEqual(X.listActionsFor(finding({ offers: [o, clone(o)] })), [], 'an action offered twice is not shown');
});

test('listActionsFor with the stored scan: each fix worked out, with a sentence when it is not available', () => {
  const ctx = input();
  const ok = X.listActionsFor(finding(), ctx);
  assert.equal(ok[0].available, true);
  assert.match(ok[0].label, /Supremo/);
  const bad = X.listActionsFor(finding({ offers: [{ actionId: 'stop-process', rows: [ref('quick.processes', WINDOWS_PROC)] }] }), ctx);
  assert.equal(bad[0].available, false);
  assert.equal(bad[0].why, A.ACTION_ERRORS['protected-target'].says);
});

test('offerFault: the local offer shape is checked against the table', () => {
  assert.equal(X.offerFault({ actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)] }), '');
  assert.equal(X.offerFault({ actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)], path: 'C:\\x' }), 'action-not-offered');
  assert.equal(X.offerFault({ actionId: 'nope', rows: [] }), 'not-in-table');
  assert.equal(X.offerFault({ actionId: 'delete-expired-quarantine', rows: [ref('quick.processes', ROW.process)] }), 'action-not-offered');
  assert.equal(X.offerFault({ actionId: 'stop-process', rows: [ref('quick.processes', ROW.process), ref('quick.processes', ROW.process)] }), 'action-not-offered');
  assert.equal(X.offerFault({ actionId: 'stop-process', rows: [ref('quick.processes', ROW.process)], uninstaller: ref('remote.files', ROW.file) }), 'action-not-offered');
  assert.equal(X.offerFault({ actionId: 'remove-program', rows: [ref('remote.uninstall', ROW.uninstall)], uninstaller: ref('remote.files', ROW.file) }), '');
});

test('every outcome has a plain sentence, and LOCAL_ERRORS are refusals', () => {
  for (const code of Object.keys(A.ACTION_ERRORS)) assert.match(X.sentenceFor(A.ACTION_ERRORS[code].status, code, 'stop-process'), /[.!]$/, code);
  for (const code of Object.keys(X.LOCAL_ERRORS)) {
    assert.equal(X.LOCAL_ERRORS[code].status, 'refused');
    assert.ok(!Object.prototype.hasOwnProperty.call(A.ACTION_ERRORS, code), code + ' would clash with the contract');
  }
  for (const id of A.ACTION_IDS) assert.ok(X.timeoutFor(id) >= 60000, id);
});

// ---------------------------------------------------------------------------
// 3. actions.js driving the real act.ps1 on the fake Windows
// ---------------------------------------------------------------------------

const PWSH = (() => {
  if (process.env.TM_TEST_PWSH) return fs.existsSync(process.env.TM_TEST_PWSH) ? process.env.TM_TEST_PWSH : '';
  const r = spawnSync('which', ['pwsh'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
})();

// A runner that runs act.ps1 through the stub harness, carrying the fake PC from call to call.
function harnessRunner(pc, seen) {
  return async (opts) => {
    const r = F.runBatch(PWSH, opts.scriptPath, [{ name: 'x', requestText: opts.env.TM_SCAM_ACTION, state: pc.state }]);
    const o = r.results.x;
    seen.push(JSON.parse(opts.env.TM_SCAM_ACTION).mode + ':' + (o.result ? o.result.status : 'none'));
    pc.state = o.state;
    if (o.exit !== 0 || !o.result) throw new Error('Could not read data from the script');
    return o.result;
  };
}

test('actions.js + act.ps1 on the fake Windows: disable the "Support" account, put it back, and refuse a second put-back', { skip: PWSH ? false : 'pwsh not found', timeout: 120000 }, async () => {
  const pc = { state: F.basePc() };
  const original = clone(pc.state);
  const seen = [];
  const j = fakeJournal();
  const d = { runner: harnessRunner(pc, seen), journal: j, now: () => LATER };
  const plan = X.planAction(input({ request: { jobId: JOB, findingId: 'account:' + OTHER_SID, actionId: 'disable-account' } })).plan;
  const out = await X.runAction(plan, d);
  assert.equal(out.status, 'done', JSON.stringify(out));
  assert.deepEqual(seen, ['recheck:ready', 'apply:done']);
  assert.equal(pc.state.users[OTHER_SID].enabled, false);
  const p = X.planPutBack({ job: job(), entries: clone(j.entries), request: { jobId: JOB, entrySeq: out.resultSeq }, protect: PROTECT });
  const back = await X.runPutBack(p.plan, d);
  assert.equal(back.status, 'done', JSON.stringify(back));
  assert.deepEqual(pc.state, original, 'the fake PC is exactly as before');
  assert.deepEqual(A.validateJournal(j.entries), []);
  refusedWith(await X.runPutBack(p.plan, d), 'already-put-back');
  assert.deepEqual(seen, ['recheck:ready', 'apply:done', 'put-back:done']);
});

test('actions.js + act.ps1 on the fake Windows: the PC changes between the check and the change, and nothing is changed', { skip: PWSH ? false : 'pwsh not found', timeout: 120000 }, async () => {
  const pc = { state: F.basePc() };
  const seen = [];
  const j = fakeJournal();
  const inner = harnessRunner(pc, seen);
  // Between the re-check and the change someone renames the account.
  const runner = async (opts) => { const r = await inner(opts); if (r.mode === 'recheck') pc.state.users[OTHER_SID].name = 'Helpdesk'; return r; };
  const out = await X.runAction(X.planAction(input({ request: { jobId: JOB, findingId: 'account:' + OTHER_SID, actionId: 'disable-account' } })).plan, { runner, journal: j, now: () => LATER });
  assert.equal(out.status, 'changed-since-scan', JSON.stringify(out));
  assert.equal(pc.state.users[OTHER_SID].enabled, true);
  assert.deepEqual(j.entries.map((e) => [e.phase, e.result && e.result.status]), [['intent', null], ['result', 'changed-since-scan']]);
  assert.deepEqual(A.validateJournal(j.entries), []);
});

// ---------------------------------------------------------------------------
// 4. act.ps1 alone, every action, on the fake Windows
// ---------------------------------------------------------------------------

require('./ps-actions/act-cases.js');
