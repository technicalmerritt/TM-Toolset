'use strict';

// Tests for src/main/scam/syncro-gate.js: may anything go to Syncro now, and
// the counts-only note.
// Run with: node --test test/scam/
//
// Everything is made up: Sam Carter, DESKTOP-7Q2K, ticket 48213, .example
// names. This repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const A = require('../../src/main/scam/actions-schema.js');
const J = require('../../src/main/scam/job.js');
const G = require('../../src/main/scam/syncro-gate.js');

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OTHER_SID = 'S-1-5-21-1111111111-2222222222-3333333333-1003';
const PC = 'DESKTOP-7Q2K';
const T0 = '2026-12-20T10:15:00.000Z';
const DONE = { status: 'done', error: null, differs: [] };
const TILES = { 'needs-decision': 0, fixed: 3, left: 1, clear: 9, 'could-not-check': 2 };

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-gate-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  let now = Date.parse(T0);
  let n = 0;
  const store = J.createStore({
    dataRoot: path.join(base, 'data'),
    now: () => new Date(now).toISOString(),
    randomHex: (bytes) => (++n).toString(16).padStart(bytes * 2, '0'),
  });
  return { base, store, tick: (ms) => { now += ms; } };
}

async function job(s, over) {
  const r = await s.store.createJob(Object.assign({ computerName: PC, profileSid: SID, profileName: 'Sam Carter', sinceUtc: '2026-12-09T14:00:00Z', ticketNumber: 48213 }, over));
  assert.equal(r.ok, true, r.error);
  return r.data.job.jobId;
}

async function makeClean(s, jobId) {
  s.tick(1000);
  assert.equal((await s.store.saveScan(jobId, [])).ok, true);
  s.tick(1000);
  const r = await s.store.markClean(jobId, { counts: TILES, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(r.ok, true, r.error);
}

// ---- the job's own note ------------------------------------------------------------------

test('mayPostForJob: only a clean job with no note sent yet; open, closed, sent and damaged are no', async (t) => {
  const s = setup(t);
  const id = await job(s);
  let g = await G.mayPostForJob(s.store, id);
  assert.equal(g.allowed, false);
  assert.equal(g.why, G.WHY.open);
  await makeClean(s, id);
  g = await G.mayPostForJob(s.store, id);
  assert.equal(g.allowed, true);
  await s.store.markNotePosted(id);
  g = await G.mayPostForJob(s.store, id);
  assert.deepEqual(g, { allowed: false, why: G.WHY.sent });
  await s.store.closeJob(id);
  assert.deepEqual(await G.mayPostForJob(s.store, id), { allowed: false, why: G.WHY.closed });
});

test('mayPostForJob fails closed: a hand-edited, torn, missing or unreadable job is no, and it never throws', async (t) => {
  const s = setup(t);
  const id = await job(s);
  await makeClean(s, id);
  const dir = path.join(s.store.scamRoot, id);
  // A torn journal on a clean job.
  fs.appendFileSync(path.join(dir, 'journal.jsonl'), '{"v":1,"jobId":');
  assert.deepEqual(await G.mayPostForJob(s.store, id), { allowed: false, why: G.WHY['job-unreadable'] });
  fs.unlinkSync(path.join(dir, 'journal.jsonl'));
  assert.equal((await G.mayPostForJob(s.store, id)).allowed, true);
  // job.json edited by hand.
  const good = fs.readFileSync(path.join(dir, 'job.json'), 'utf8');
  fs.writeFileSync(path.join(dir, 'job.json'), good.replace('"ticketNumber":48213', '"ticketNumber":48214'));
  assert.equal((await G.mayPostForJob(s.store, id)).allowed, false);
  fs.writeFileSync(path.join(dir, 'job.json'), good);
  // Missing, malformed, no store, a store that throws or answers nonsense.
  assert.equal((await G.mayPostForJob(s.store, 'scam-20991231T000000Z-00000000')).allowed, false);
  assert.equal((await G.mayPostForJob(s.store, '../x')).allowed, false);
  assert.equal((await G.mayPostForJob(null, id)).allowed, false);
  assert.equal((await G.mayPostForJob({ openJob: () => { throw new Error('C:\\Users\\Sam Carter'); } }, id)).allowed, false);
  assert.equal((await G.mayPostForJob({ openJob: async () => ({ ok: true, data: { job: { state: 'clean' } } }) }, id)).allowed, false);
  assert.equal((await G.mayPostForJob({ openJob: async () => 'yes' }, id)).allowed, false);
  for (const w of Object.values(G.WHY)) assert.ok(!/Sam|Carter|DESKTOP|\\/.test(w));
});

// ---- every other tab, for this PC -----------------------------------------------------------

test('mayPostForPc: off while a scam job for this PC is open; on for other PCs and once clean or closed', async (t) => {
  const s = setup(t);
  assert.equal((await G.mayPostForPc(s.store, { computerName: PC })).allowed, true);       // no jobs at all
  const id = await job(s);
  // Matched by name, any case, with or without the account SID.
  for (const pc of [{ computerName: PC }, { computerName: 'desktop-7q2k ' }, { computerName: PC, profileSid: SID }]) {
    assert.deepEqual(await G.mayPostForPc(s.store, pc), { allowed: false, why: G.WHY['pc-open'] }, JSON.stringify(pc));
  }
  assert.equal((await G.mayPostForPc(s.store, { computerName: 'LAPTOP-2B9X' })).allowed, true);
  await makeClean(s, id);
  assert.equal((await G.mayPostForPc(s.store, { computerName: PC })).allowed, true);
  await s.store.reopenJob(id);
  assert.equal((await G.mayPostForPc(s.store, { computerName: PC })).allowed, false);
  await s.store.closeJob(id);
  assert.equal((await G.mayPostForPc(s.store, { computerName: PC })).allowed, true);
});

test('mayPostForPc: matched by pcKey even when the stored name differs; an open job with no name counts for every PC', async (t) => {
  const s = setup(t);
  await job(s, { computerName: null, profileSid: OTHER_SID });
  assert.equal((await G.mayPostForPc(s.store, { computerName: 'ANY-PC' })).allowed, false);
  const s2 = setup(t);
  await job(s2, { computerName: 'OLD-NAME', profileSid: SID });
  assert.equal((await G.mayPostForPc(s2.store, { computerName: 'OLD-NAME' })).allowed, false);
  assert.equal((await G.mayPostForPc(s2.store, { computerName: 'NEW-NAME', profileSid: SID })).allowed, true);   // pcKey uses the name too
});

test('mayPostForPc fails closed: any unreadable job on the stick, an unreadable stick or an unknown PC is off', async (t) => {
  const s = setup(t);
  const other = await job(s, { computerName: 'LAPTOP-2B9X', profileSid: 'S-1-5-21-4444444444-5555555555-6666666666-1001' });
  await s.store.closeJob(other);
  assert.equal((await G.mayPostForPc(s.store, { computerName: PC })).allowed, true);
  fs.writeFileSync(path.join(s.store.scamRoot, other, 'job.json'), '{"state":"closed"}');
  assert.deepEqual(await G.mayPostForPc(s.store, { computerName: PC }), { allowed: false, why: G.WHY['pc-unreadable'] });
  fs.rmSync(path.join(s.store.scamRoot, other), { recursive: true });
  assert.equal((await G.mayPostForPc(s.store, { computerName: PC })).allowed, true);
  await job(s);
  assert.deepEqual(await G.mayPostForPc(s.store, {}), { allowed: false, why: G.WHY['pc-unknown'] });
  assert.equal((await G.mayPostForPc({ readJobs: async () => ({ ok: false }) }, { computerName: PC })).allowed, false);
  assert.equal((await G.mayPostForPc({ readJobs: () => { throw new Error('x'); } }, { computerName: PC })).allowed, false);
  assert.equal((await G.mayPostForPc({ readJobs: async () => ({ ok: true, data: { jobs: [{ jobId: 'x', job: null }] } }) }, { computerName: PC })).allowed, false);
  assert.equal((await G.mayPostForPc(undefined, { computerName: PC })).allowed, false);
});

// ---- the counts and the note ---------------------------------------------------------------

const JOB = 'scam-20261220T101500Z-3fa9c2d1';
const e = (seq, phase, over) => Object.assign({
  v: 1, jobId: JOB, seq, atUtc: T0, phase, intentSeq: null, actionId: 'disable-account', findingId: 'account:' + OTHER_SID,
  target: { sid: OTHER_SID, name: 'Support' }, before: { enabled: true }, after: null, result: null, reverses: null, reason: null,
}, over);
const GUID = '{0A1B2C3D-1111-4222-8333-444455556666}';
const PROGRAM = { hive: 'HKLM64', keyName: GUID, displayName: 'Supremo', method: 'msi', productCode: GUID, uninstallString: null, uninstallerPath: null, signerSubject: null };
const FILE = { path: 'C:\\Users\\Sam Carter\\AppData\\Roaming\\svc\\svc-helper.exe', sizeBytes: 81920, createdUtc: '2026-12-10T14:30:00Z', modifiedUtc: '2026-12-10T14:30:00Z' };
const EXCL = { kind: 'path', source: 'preference', value: 'C:\\Users\\Sam Carter\\AppData\\Roaming\\svc' };
const pair = (seq, actionId, findingId, target, before, after, over) => [
  e(seq, 'intent', { actionId, findingId, target, before }),
  e(seq + 1, 'result', Object.assign({ actionId, findingId, target, before, intentSeq: seq, after, result: Object.assign({}, DONE) }, over)),
];
const JOURNAL = [
  ...pair(1, 'remove-program', 'tool:supremo', PROGRAM, { present: true }, { present: false }),
  ...pair(3, 'quarantine-file', 'prog:svc-helper', FILE, { exists: true, sizeBytes: 81920, sha256: 'ab'.repeat(32), quarantineId: null, quarantinePath: null }, { exists: false, sizeBytes: 81920, sha256: 'ab'.repeat(32), quarantineId: 'q-0123456789abcdef', quarantinePath: 'C:\\ProgramData\\TM Toolset\\Quarantine\\x.tmq' }),
  ...pair(5, 'remove-defender-exclusion', 'check:settings.exclusions', EXCL, { listed: true }, { listed: false }),
  ...pair(7, 'disable-account', 'account:' + OTHER_SID, { sid: OTHER_SID, name: 'Support' }, { enabled: true }, { enabled: false }),
  // The account was put back: it no longer counts.
  e(9, 'intent', { actionId: 'put-back', reverses: 8, before: { enabled: false } }),
  e(10, 'result', { actionId: 'put-back', reverses: 8, intentSeq: 9, before: { enabled: false }, after: { enabled: true }, result: Object.assign({}, DONE) }),
  // A refused fix counts for nothing.
  ...pair(11, 'remove-program', 'prog:driverfix', Object.assign({}, PROGRAM, { displayName: 'DriverFix Pro' }), { present: true }, null, { result: { status: 'refused', error: 'protected-target', differs: [] } }),
  e(13, 'decision', { actionId: 'leave', findingId: 'tool:teamviewer', target: null, before: null, reason: 'The customer uses it for work' }),
];
const JUDGEMENT = {
  counts: TILES,
  reinstall: { level: 'recommend' },
  findings: [
    { id: 'tool:teamviewer', kind: 'remote-tool', title: 'TeamViewer', owner: { owner: 'customers-own' }, status: 'left' },
    { id: 'tool:syncro', kind: 'remote-tool', title: 'Syncro', owner: { owner: 'ours' }, status: 'left' },
    { id: 'prog:driverfix', kind: 'new-program', title: 'DriverFix Pro', path: 'C:\\Program Files\\DriverFix\\df.exe', status: 'needs-decision' },
    { id: 'check:quick.processes', kind: 'check', title: 'Running programs', status: 'clear' },
  ],
};

test('noteCounts: from the latest judgement and the journal; put back and refused fixes do not count', () => {
  assert.deepEqual(A.validateJournal(JOURNAL), []);
  const c = G.noteCounts({ judgement: JUDGEMENT, entries: JOURNAL });
  assert.equal(c.ok, true, c.error);
  assert.deepEqual(c.data, {
    remoteToolsFound: 2,          // TeamViewer (customer's) + Supremo (removed, so gone from the latest scan); not Syncro (ours)
    remoteToolsRemoved: 1,
    newProgramsFound: 2,          // DriverFix (still found) + svc-helper (quarantined)
    programsRemoved: 1,
    filesQuarantined: 1,
    settingsPutRight: 1,          // the Defender exclusion
    accountsSwitchedOff: 0,       // switched off, then put back
    findingsLeft: 1,
    checksNotRun: 2,
    reinstallAdvised: 1,
  });
  assert.deepEqual(A.validateSyncroNote(c.data), []);
  assert.equal(G.noteCounts({ judgement: JUDGEMENT, entries: JOURNAL.slice(0, 1).concat(JOURNAL.slice(2)) }).ok, false);   // an unsound journal
  assert.equal(G.noteCounts({ judgement: null, entries: JOURNAL }).ok, false);
  assert.equal(G.noteCounts({ judgement: Object.assign({}, JUDGEMENT, { counts: {} }), entries: JOURNAL }).ok, false);
});

test('buildNote takes the ten counts and nothing else', () => {
  const counts = { remoteToolsFound: 2, remoteToolsRemoved: 1, newProgramsFound: 2, programsRemoved: 1, filesQuarantined: 1, settingsPutRight: 1, accountsSwitchedOff: 0, findingsLeft: 1, checksNotRun: 2, reinstallAdvised: 0 };
  const n = G.buildNote(counts);
  assert.equal(n.ok, true);
  assert.equal(n.data.subject, 'TM Toolset \u2014 Scam recovery');
  assert.match(n.data.text, /^Scam recovery: the technician marked this PC clean after a final check\./);
  assert.match(n.data.text, /Reinstalling Windows recommended: No\./);
  assert.match(n.data.text, /Checks that could not be completed: 2\./);
  assert.equal(n.data.body.split('<p>').length - 1, G.NOTE_LINES.length);
  assert.equal(G.buildNote(Object.assign({}, counts, { computerName: PC })).ok, false);
  assert.equal(G.buildNote(Object.assign({}, counts, { findingsLeft: 'Sam Carter' })).ok, false);
  assert.equal(G.buildNote(Object.assign({}, counts, { findingsLeft: 1.5 })).ok, false);
  assert.equal(G.buildNote(Object.assign({}, counts, { reinstallAdvised: 2 })).ok, false);
  const missing = Object.assign({}, counts);
  delete missing.checksNotRun;
  assert.equal(G.buildNote(missing).ok, false);
  assert.equal(G.buildNote(null).ok, false);
});

test('the note can hold no account name, path, program name or computer name: it is always the fixed template', () => {
  // A judgement and journal stuffed with customer facts.
  const loud = JSON.parse(JSON.stringify(JUDGEMENT));
  loud.findings.push({ id: 'prog:sam', kind: 'new-program', title: 'Sam Carter\'s DESKTOP-7Q2K helper', path: 'C:\\Users\\Sam Carter\\x.exe', status: 'needs-decision' });
  loud.summary = 'Supremo on DESKTOP-7Q2K for Sam Carter';
  const c = G.noteCounts({ judgement: loud, entries: JOURNAL });
  assert.equal(c.ok, true);
  const n = G.buildNote(c.data);
  const all = n.data.subject + '\n' + n.data.text + '\n' + n.data.body;
  for (const s of ['Sam', 'Carter', 'DESKTOP', '7Q2K', 'Supremo', 'DriverFix', 'svc-helper', 'TeamViewer', 'Support', 'C:\\', 'Users', '.exe', OTHER_SID, '48213', '2026']) {
    assert.ok(!all.includes(s), s);
  }
  // Every line is a template line with its {fields} turned into digits or Yes/No: nothing else can be in it.
  const lines = n.data.text.split('\n');
  assert.equal(lines.length, G.NOTE_LINES.length);
  lines.forEach((l, i) => {
    const pattern = '^' + G.NOTE_LINES[i].replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[A-Za-z]+\\?\}/g, (m) => (m.includes('reinstall') ? '(Yes|No)' : '\\d{1,6}')) + '$';
    assert.match(l, new RegExp(pattern), l);
  });
  assert.equal(n.data.body, lines.map((l) => '<p>' + l + '</p>').join(''));
});

// ---- sending once -----------------------------------------------------------------------------

test('sendNoteOnce: refused while open; once clean it posts one private note and records it; never twice', async (t) => {
  const s = setup(t);
  const id = await job(s);
  const posts = [];
  const post = async (n) => { posts.push(n); return { ok: true }; };
  const judgement = { counts: TILES, reinstall: { level: 'no-reason-found' }, findings: [] };
  let r = await G.sendNoteOnce({ store: s.store, jobId: id, judgement, post });
  assert.equal(r.ok, false);
  assert.equal(r.error, G.WHY.open);
  assert.equal(posts.length, 0);

  await makeClean(s, id);
  const [a, b] = await Promise.all([
    G.sendNoteOnce({ store: s.store, jobId: id, judgement, post }),
    G.sendNoteOnce({ store: s.store, jobId: id, judgement, post }),
  ]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].hidden, true);
  assert.equal(posts[0].subject, G.NOTE_SUBJECT);
  assert.deepEqual(Object.keys(posts[0]).sort(), ['body', 'hidden', 'subject']);
  const done = a.ok ? a : b;
  assert.deepEqual(done.data, { sent: true, recorded: true });
  r = await G.sendNoteOnce({ store: s.store, jobId: id, judgement, post });
  assert.equal(r.error, G.WHY.sent);
  assert.equal(posts.length, 1);
  assert.notEqual((await s.store.openJob(id)).data.job.syncro.notePostedUtc, null);
});

test('sendNoteOnce: when Syncro does not take the note, nothing is recorded and it can be tried again', async (t) => {
  const s = setup(t);
  const id = await job(s);
  await makeClean(s, id);
  const judgement = { counts: TILES, reinstall: { level: 'offer' }, findings: [] };
  let r = await G.sendNoteOnce({ store: s.store, jobId: id, judgement, post: async () => ({ ok: false, message: 'HTTP 500 for DESKTOP-7Q2K' }) });
  assert.equal(r.ok, false);
  assert.ok(!r.error.includes('DESKTOP'));
  r = await G.sendNoteOnce({ store: s.store, jobId: id, judgement, post: async () => { throw new Error('network'); } });
  assert.equal(r.ok, false);
  assert.equal((await s.store.openJob(id)).data.job.syncro.notePostedUtc, null);
  r = await G.sendNoteOnce({ store: s.store, jobId: id, judgement, post: async () => ({ ok: true }) });
  assert.equal(r.ok, true);
  assert.equal((await G.sendNoteOnce({ store: s.store, jobId: id, judgement: null, post: async () => ({ ok: true }) })).ok, false);
  assert.equal((await G.sendNoteOnce({ store: s.store, jobId: id, judgement })).ok, false);
});

test('the gate file lists the places that write to Syncro today', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'syncro-gate.js'), 'utf8');
  for (const s of ["'syncro:postNote'", "'syncro:postScan'", "'syncro:createAsset'", "'syncro:addTicketPart'", "'syncro:createEstimate'", "'syncro:saveAsset'", "'syncro:createTicket'",
    "'syncro:setTicketStatus'", "'syncro:timerStart'", "'syncro:timerStop'", "'scan:cardNote'", "'report:attachToTicket'", "'rescue:upload'", "'agent:install'", 'syncro-export.js:36']) {
    assert.ok(src.includes(s), s);
  }
  // Every channel named there is still registered somewhere in src/main (line numbers are as of writing and will move).
  const mainDir = path.join(__dirname, '..', '..', 'src', 'main');
  const sources = ['main.js', 'syncro-ticket-ipc.js', 'syncro-create-ipc.js', 'syncro-asset-ipc.js', 'report-ipc.js', path.join('scanner', 'cards-ipc.js'), path.join('rescue', 'rescue-ipc.js')]
    .map((f) => fs.readFileSync(path.join(mainDir, f), 'utf8')).join('\n');
  for (const m of src.match(/ipcMain\.handle\('[a-zA-Z]+:[a-zA-Z]+'\)/g) || []) {
    assert.ok(sources.includes(m.slice(0, -1)), m);
  }
  for (const ch of ['syncro:setTicketStatus', 'syncro:timerStart', 'syncro:timerStop', 'rescue:upload', 'syncro:createTicket', 'syncro:saveAsset', 'scan:cardNote', 'report:attachToTicket']) {
    assert.match(sources, new RegExp("handle\\('" + ch + "'"), ch);
  }
});
