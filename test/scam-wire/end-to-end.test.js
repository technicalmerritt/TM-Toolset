'use strict';

// End to end: the real job store and engine on a temporary stick, the real
// scam-ipc handlers on a fake ipcMain, a fake PowerShell runner that replays
// the collector fixtures in test/scam/fixtures (the Supremo helpline case,
// as test/scam/engine.test.js does), and the channels driven in the order the
// screen uses them. Then another tab's Syncro write (syncro-ticket-ipc) through
// the real gate, the case records, and Settings > Data on this stick.
//
// The tests marked FAULT fail on the code as it was reviewed (feat/scam
// e546272): each one proves a fault. The rest are guards that pass and should
// keep passing.
//
// WHAT A PASS HERE DOES NOT SHOW: that the real scripts, the real Electron IPC,
// the real printToPDF or the real Syncro API behave as the fakes do. Nothing
// here has run on Windows. Everything is synthetic (Sam Carter, Alex Rowan,
// DESKTOP-7Q2K, ticket 48213, .example names).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

const STICK = require(path.join(H.MAIN, 'stickdata.js'));
const SCAM_OPEN = 'A scam recovery job is open on this PC. Syncro posting is off until the PC is marked clean in Scam recovery.';
const FIXES_OFF = 'Fixes are switched off in this version until they have been tried on a spare PC. Do this one by hand for now, using the steps shown.';

// A Syncro module stand-in: records every call, answers ok.
function recordingSyncro() {
  const calls = [];
  const posted = [];
  const target = {
    cleanId: (v) => (/^\d{1,12}$/.test(String(v)) ? String(v) : ''),
    syncroHost: (sub) => sub + '.syncromsp.com',
    subdomainProblem: () => '',
    normalizeBase: (v) => v,
    lookupTicket: async () => { calls.push('lookupTicket'); return { ok: true, ticket: { id: 777, number: 48213, customer_id: 5 } }; },
    postComment: async (o) => { calls.push('postComment'); posted.push(o); return { ok: true }; },
  };
  const proxy = new Proxy(target, {
    get(o, k) {
      if (k in o) return o[k];
      if (typeof k !== 'string') return undefined;
      return async () => { calls.push(k); return { ok: true, data: {}, statuses: ['New'] }; };
    },
  });
  return { syncro: proxy, calls, posted };
}

// Another tab's Syncro writes (ticket status and timers), gated by THIS scam-ipc's gateForPc.
function otherTab(t, rec) {
  const ipc = H.fakeIpc();
  require(path.join(H.MAIN, 'syncro-ticket-ipc.js')).register(ipc, {
    settings: { getForApi: async () => ({ subdomain: H.SUBDOMAIN, token: H.TOKEN }), get: async () => ({}), getPublic: async () => ({}) },
    syncro: rec.syncro, tmLog: () => {}, scamGate: () => t.w.gateForPc(),
  });
  return (ch, args) => ipc.handlers.get(ch)({ sender: H.fakeSender() }, args);
}

const needing = (v) => v.data.results.findings.filter((f) => f.status === 'needs-decision');
const row = (v, id) => v.data.results.findings.find((f) => f.id === id);
const journalLines = (t, jobId) => fs.readFileSync(path.join(t.dir, 'scam', jobId, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

async function leaveAll(t, jobId, v) {
  let left = 0;
  for (const f of needing(v)) {
    const r = await t.call('scam:runAction', { jobId, findingId: f.id, actionId: 'leave', reason: 'Checked with the customer.' });
    assert.equal(r.ok, true, f.id + ' ' + JSON.stringify(r));
    left += 1;
  }
  return left;
}

// =============================================================================
// Guard: the whole job in the screen's order, with fixes off (as 0.94.0 ships)
// =============================================================================
test('guard: a whole job in the screen\'s order, fixes off, from make safe to data on this stick', async (t0) => {
  const rec = recordingSyncro();
  let printed = '';
  const opened = [];
  const t = H.setup({
    syncro: rec.syncro,
    printToPdf: async (html) => { printed = html; return Buffer.from('%PDF-1.4 fake'); },
    shell: { openPath: async (p) => { opened.push(p); return ''; } },
  });
  t0.after(t.cleanup);
  const page = H.fakeSender();
  const evt = { sender: page };
  const call = (ch, a) => t.call(ch, a, evt);
  const tab = otherTab(t, rec);

  // 1 Make safe: status, then "is anyone connected right now?" with no job (nothing saved).
  const st = await call('scam:status');
  assert.equal(st.data.fixesEnabled, false);
  assert.equal(st.data.canDisconnect, false);
  const prof = await call('scam:profiles');
  assert.equal(prof.data.profiles[0].key, H.SID);
  const quick = await call('scam:quickCheck', { profileKey: H.SID });
  assert.equal(quick.ok, true, JSON.stringify(quick));
  assert.equal(quick.data.saved, false);
  assert.ok(row(quick, 'tool:supremo'), 'the quick check sees Supremo running');
  assert.equal(fs.existsSync(path.join(t.dir, 'scam')), false, 'nothing is written to the stick without a job');

  // Another tab may still post: no job yet.
  assert.equal((await tab('syncro:timerStart', { ticketId: '123' })).ok, true);
  const callsBefore = rec.calls.length;

  // 2 Set up: tool list, typed name, the job.
  const tl = await call('scam:toolList');
  const db = require(path.join(H.SRC, 'rmm-db.json'));
  assert.equal(tl.data.total, db.tools.length, 'counts come from rmm-db.json');
  const m = await call('scam:matchTool', { text: 'supr' });
  assert.equal(m.data.matched, true);
  const created = await call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '48213' });
  assert.equal(created.ok, true, JSON.stringify(created));
  const jobId = created.data.job.jobId;
  assert.equal(created.data.job.state, 'open');
  const twice = await call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE });
  assert.equal(twice.ok, false, 'one open job per PC');
  assert.equal(twice.code, 'job-already-open');

  // From now on every other Syncro write is refused, and nothing reaches Syncro.
  const shut = await tab('syncro:timerStart', { ticketId: '123' });
  assert.equal(shut.ok, false);
  assert.equal(shut.message, SCAM_OPEN);
  assert.equal(rec.calls.length, callsBefore, 'nothing was sent to Syncro while the job is open');

  // 3 Check: the full scan, with progress to this page only.
  const scan = await call('scam:fullScan', { jobId, toolName: 'supr', workPc: false });
  assert.equal(scan.ok, true, JSON.stringify(scan));
  assert.equal(scan.data.scanNumber, 1);
  assert.equal(scan.data.fixesOff, true);
  const collectors = new Set(page.sent.map((s) => s.payload.collector));
  for (const c of H.S.ALL_COLLECTOR_IDS) assert.ok(collectors.has(c), 'progress for ' + c);
  for (const s of page.sent) assert.ok(s.payload.n >= 0 && s.payload.n <= s.payload.total, JSON.stringify(s.payload));
  const counts0 = scan.data.results.counts;
  assert.equal(counts0.total, scan.data.results.findings.length);
  assert.ok(counts0['needs-decision'] >= 5, JSON.stringify(counts0));

  // 4 Decide and fix: listActions for each row that needs a decision, the screen's loadActions.
  let offered = 0;
  for (const f of needing(scan)) {
    const la = await call('scam:listActions', { jobId, findingId: f.id });
    assert.equal(la.ok, true, f.id + ' ' + JSON.stringify(la));
    assert.equal(la.data.canLeave, true, f.id);
    for (const fix of la.data.fixes) {
      offered += 1;
      assert.equal(fix.available, false, f.id + ' ' + fix.actionId);
      assert.equal(fix.why, FIXES_OFF);
      assert.ok(Array.isArray(fix.byHand) && fix.byHand.length >= 2, f.id + ' ' + fix.actionId + ' has by-hand steps');
      const words = await call('scam:prepareAction', { jobId, findingId: f.id, actionId: fix.actionId });
      assert.equal(words.ok, true, f.id + ' ' + fix.actionId + ' ' + JSON.stringify(words));
      const run = await call('scam:runAction', { jobId, findingId: f.id, actionId: fix.actionId });
      assert.deepEqual(run, { ok: false, code: 'fixes-off', error: FIXES_OFF });
    }
  }
  assert.ok(offered >= 5, 'fix rows shown: ' + offered);
  assert.deepEqual(t.calls.filter((c) => c.startsWith('act:')), [], 'act.ps1 never ran');
  assert.equal(fs.existsSync(path.join(t.dir, 'scam', jobId, 'journal.jsonl')) ? journalLines(t, jobId).length : 0, 0, 'nothing journalled by refused fixes');

  // Leave with a reason, take it back, leave again: one standing decision.
  const L = 'change:remote-desktop';
  const a = await call('scam:runAction', { jobId, findingId: L, actionId: 'leave', reason: 'The customer uses Remote Desktop for work.' });
  assert.equal(row(a, L).status, 'left');
  assert.equal(row(a, L).leftReason, 'The customer uses Remote Desktop for work.');
  const b = await call('scam:runAction', { jobId, findingId: L, actionId: 'undo-leave' });
  assert.equal(row(b, L).status, 'needs-decision');
  assert.equal(b.data.results.counts['needs-decision'], counts0['needs-decision'], 'no double count after take back');
  const left = await leaveAll(t, jobId, b);

  // 5 Check again: the decisions are kept; nothing counted twice.
  const again = await call('scam:checkAgain', { jobId, toolName: 'supr' });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.data.scanNumber, 2);
  assert.equal(again.data.checkAgain, true);
  assert.equal(again.data.results.counts['needs-decision'], 0, 'every decision survived the new scan');
  assert.equal(again.data.results.counts.total, counts0.total, 'the same rows, not added again');
  assert.equal(row(again, L).leftReason, 'Checked with the customer.');

  // 6 Report: data while open is a draft; the PDF has three pages and nothing main-only.
  const answers = { pretendedToBe: 'tech-company', connected: 'yes', seen: [], paymentMethod: 'bank-transfer', lossBand: 'under-100', phoneInvolved: true };
  const rd = await call('scam:reportData', { jobId, typeId: 'microsoft-cold-call', answers, customerName: 'Sam Carter' });
  assert.equal(rd.ok, true, JSON.stringify(rd));
  assert.equal(rd.data.meta.draft, true, 'a draft while the job is open');
  for (const k of ['page1', 'page2', 'page3', 'panels', 'tiles']) assert.ok(rd.data[k], k);
  assert.equal(rd.data.page4, undefined, 'no page 4 in release 1');
  const pdf = await call('scam:reportPdf', { jobId, typeId: 'microsoft-cold-call', answers, customerName: 'Sam Carter' });
  assert.equal(pdf.ok, true, JSON.stringify(pdf));
  assert.deepEqual(pdf.data, { saved: true, fileName: 'Scam check report.pdf', pages: 3, draft: true });
  assert.equal((printed.match(/class="page[ "]/g) || []).length, 3, 'three printed pages');
  assert.ok(printed.includes('Sam Carter'), 'the customer name the technician typed');
  assert.ok(!/<script/i.test(printed), 'no script');
  for (const bad of [H.SID, H.SUBDOMAIN, H.TOKEN, H.APP_ROOT, 'pcKey', 'jobFolder', t.dir, 'undefined', 'NaN', '[object Object]']) {
    assert.ok(!printed.includes(bad), 'the PDF page holds ' + bad);
  }
  assert.equal(fs.readFileSync(path.join(t.dir, 'scam', jobId, 'report', 'Scam check report.pdf'), 'utf8'), '%PDF-1.4 fake');
  assert.equal((await call('scam:openReport', { jobId })).ok, true);
  assert.equal(opened.length, 1);

  // The note cannot go yet.
  const np0 = await call('scam:notePreview', { jobId });
  assert.equal(np0.data.allowed, false);
  assert.equal((await call('scam:sendNote', { jobId })).ok, false);
  assert.equal(rec.posted.length, 0);

  // Mark clean: the job, the report (no longer a draft), the gate.
  const mc = await call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(mc.ok, true, JSON.stringify(mc));
  assert.equal(mc.data.job.state, 'clean');
  const rd2 = await call('scam:reportData', { jobId, typeId: 'microsoft-cold-call', answers });
  assert.equal(rd2.data.meta.draft, false);
  const open2 = await tab('syncro:timerStart', { ticketId: '123' });
  assert.equal(open2.ok, true, 'other tabs may post again once the PC is clean');

  // The one counts-only note.
  const np = await call('scam:notePreview', { jobId });
  assert.equal(np.data.allowed, true);
  const sent = await call('scam:sendNote', { jobId });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(rec.posted.length, 1);
  assert.equal(rec.posted[0].hidden, true);
  assert.equal(rec.posted[0].body, require(path.join(H.SRC, 'syncro-gate.js')).buildNote(np.data.counts).data.body, 'exactly the previewed counts');
  for (const bad of ['Sam', 'Carter', H.PC, 'Supremo', 'supremo', 'winhelper', 'C:\\', H.SID, '48213']) {
    assert.ok(!(rec.posted[0].subject + rec.posted[0].body).includes(bad), 'the note holds ' + bad);
  }
  assert.equal((await call('scam:sendNote', { jobId })).ok, false, 'never twice');
  assert.equal(rec.posted.length, 1);

  // A case record: month, type, answers, loss band; no name.
  const cs = await call('scamCases:add', { typeId: 'microsoft-cold-call', tags: { channel: 'cold-call' }, lossBand: 'under-100' });
  assert.equal(cs.ok, true, JSON.stringify(cs));
  assert.equal((await call('scamCases:add', { typeId: 'microsoft-cold-call', tags: { channel: 'Sam Carter' } })).ok, false, 'a typed name is never a tag');
  const stats = await call('scamCases:stats');
  assert.equal(stats.data.total, 1);
  assert.equal(stats.data.types['microsoft-cold-call'].count, 1);
  const caseText = fs.readFileSync(path.join(t.dir, 'scam-cases.json'), 'utf8');
  for (const bad of ['Sam', 'Carter', H.PC, '48213', jobId]) assert.ok(!caseText.includes(bad), 'the case record holds ' + bad);

  // Finish: list, close, then Data on this stick lists and deletes it.
  const lj = await call('scam:listJobs');
  assert.equal(lj.data.jobs.length, 1);
  assert.equal(lj.data.jobs[0].state, 'clean');
  const hooks = { scamStore: t.w.store };
  assert.equal(await STICK.countToRemove(t.dir, 'scam-jobs', 0, hooks, t.clock.ms()), 0, 'a clean job is not removed from the stick page');
  const closed = await call('scam:closeJob', { jobId });
  assert.equal(closed.data.job.state, 'closed');
  assert.equal(closed.data.job.closedAs, 'clean');
  assert.equal((await STICK.summary(t.dir, 'scam-jobs', hooks, t.clock.ms())).count, 1);
  assert.equal((await STICK.remove(t.dir, 'scam-jobs', 0, hooks, t.clock.ms())).removed, 1);
  assert.equal((await call('scam:listJobs')).data.jobs.length, 0);
  const gone = await call('scam:results', { jobId });
  assert.equal(gone.ok, false);
  assert.ok(typeof gone.error === 'string' && gone.error.length > 10, 'a plain sentence for a job that has gone');

  // Every answer and every progress event stayed screen-safe.
  for (const s of page.sent) H.assertScreenSafe(assert, s.payload, 'progress', t);
  H.assertScreenSafe(assert, [scan, again, rd, rd2, mc, np, sent, lj], 'answers', t);
  for (const l of t.logs) for (const bad of ['Sam', H.SID, H.PC, '48213', jobId, H.SUBDOMAIN, H.TOKEN]) assert.ok(!l.includes(bad), 'log: ' + l);
});

// =============================================================================
// Guard: the fix path with the flag forced true (flipping it is the only change)
// =============================================================================
test('guard: flag forced true: fix, journal, check again, mark clean, put back reopens and shuts Syncro again', async (t0) => {
  const asked = [];
  const t = H.setup({ flags: { FIXES_ENABLED: true }, askDestructive: async (...a) => { asked.push(a); return true; } });
  t0.after(t.cleanup);
  const created = await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '48213' });
  const jobId = created.data.job.jobId;
  await t.call('scam:fullScan', { jobId, toolName: 'supr', workPc: false });

  const fx = await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  assert.equal(fx.ok, true, JSON.stringify(fx));
  assert.equal(fx.data.outcome.status, 'done');
  assert.equal(asked.length, 1);
  const jl = journalLines(t, jobId);
  assert.deepEqual(jl.map((e) => e.phase), ['intent', 'result'], 'one intent and one result in the journal');
  assert.equal(jl[1].actionId, 'disable-service');
  const pbRow = row(fx, 'tool:supremo').putBack;
  assert.equal(pbRow.length, 1);
  assert.equal(pbRow[0].available, true);

  // Mark clean is refused until a check again has run after the change.
  const early = await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(early.ok, false);
  assert.ok(early.why.some((w) => /Scan again/.test(w)), JSON.stringify(early));

  const again = await t.call('scam:checkAgain', { jobId, toolName: 'supr' });
  await leaveAll(t, jobId, again);
  const mc = await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(mc.ok, true, JSON.stringify(mc));
  assert.equal(await t.w.gateForPc(), null);

  const pb = await t.call('scam:putBack', { jobId, entrySeq: pbRow[0].entrySeq });
  assert.equal(pb.ok, true, JSON.stringify(pb));
  assert.equal(pb.data.outcome.status, 'done');
  const after = await t.call('scam:results', { jobId });
  assert.equal(after.data.job.state, 'open', 'a put back on a clean job opens it again');
  assert.equal(row(after, 'tool:supremo').status, 'needs-decision');
  assert.equal((await t.w.gateForPc()).message, SCAM_OPEN, 'and Syncro posting is shut again');
  assert.deepEqual(t.calls.filter((c) => c.startsWith('act:')), ['act:recheck:disable-service', 'act:apply:disable-service', 'act:put-back:disable-service']);
});

// =============================================================================
// Guard: a collector that never answers does not hang the tab
// =============================================================================
test('guard: a collector that never answers: the scan finishes, its checks could not be checked, the tab is free again', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const ipc = H.fakeIpc();
  const real = t.deps.runPowerShellScript;
  const deps = Object.assign({}, t.deps, {
    engineOpts: Object.assign({}, t.deps.engineOpts, { guardMs: 50 }),
    runPowerShellScript: (o) => (/collect-settings/.test(o.scriptPath) ? new Promise(() => {}) : real(o)),
  });
  H.IPC.register(ipc, deps);
  const call = (ch, a) => ipc.handlers.get(ch)({ sender: H.fakeSender() }, a);
  const jobId = (await call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE })).data.job.jobId;
  const scan = await call('scam:fullScan', { jobId });
  assert.equal(scan.ok, true, JSON.stringify(scan));
  const settings = scan.data.collectors.find((c) => c.collector === 'settings');
  assert.equal(settings.script, 'timedOut');
  assert.ok(scan.data.results.counts['could-not-check'] > 1);
  assert.equal((await call('scam:checkAgain', { jobId })).code === 'busy', false, 'not left busy');
});

// =============================================================================
// FAULT A (should): our own Syncro and Splashtop are counted as "left as it is",
// and the Syncro note says "each with a reason" for them.
// =============================================================================
// The approved sample shows Syncro and Splashtop as "Ours ... No action" and
// "1 Left as it is" (only Remote Desktop, with its reason). The engine gives
// both of ours status 'left' straight from the judge, so the Left tile reads 2
// before the technician has decided anything, and the counts-only note says
// "Findings left as they are, each with a reason: 8" when the technician left
// 6 and gave a reason for 6. remoteToolsFound already leaves ours out, so the
// note is not even consistent with itself.
test('FAULT: the Left tile and the note\'s "left, each with a reason" count only what the technician left', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  assert.equal(row(scan, 'tool:syncro').owner.owner, 'ours');
  const problems = [];
  if (scan.data.results.counts.left !== 0) problems.push('the Left tile reads ' + scan.data.results.counts.left + ' before any decision (the sample shows ours as "No action")');
  const left = await leaveAll(t, jobId, scan);
  const np = await t.call('scam:notePreview', { jobId });
  if (np.data.counts.findingsLeft !== left) problems.push('the note says "left, each with a reason: ' + np.data.counts.findingsLeft + '" but ' + left + ' were left with a reason');
  assert.deepEqual(problems, []);
});

// =============================================================================
// FAULT B (should): a quick check with a jobId replaces the full scan, and the
// job can then be marked clean with findings nobody decided.
// =============================================================================
// engine.quickCheck saves the quick collector's result as the job's latest
// scan. Every judgement (results, markClean, the report, the note) reads the
// latest scan only, so after scam:quickCheck { jobId } the five settings and
// new-program findings of the full scan vanish, and markClean passes with
// Remote Desktop on, Windows Update paused, a Defender exclusion, Task Manager
// switched off and winhelper.exe never decided. The screen sends no jobId
// today, but preload passes one and the channel accepts it.
test('FAULT: a quick check after the full scan does not drop the full scan\'s findings, and mark clean still needs them decided', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const q = await t.call('scam:quickCheck', { jobId });
  assert.equal(q.ok, true, JSON.stringify(q));
  const r = await t.call('scam:results', { jobId });
  const undecided = ['change:remote-desktop', 'change:update-paused', 'change:lockin.task-manager'];
  for (const id of undecided) {
    const f = row(r, id);
    assert.ok(f && f.status === 'needs-decision', id + ' still needs a decision after a quick check');
  }
  await leaveAll(t, jobId, r);
  const mc = await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  const after = await t.call('scam:results', { jobId });
  assert.ok(!(mc.ok && !undecided.every((id) => row(after, id))), 'marked clean with ' + undecided.filter((id) => !row(after, id)).join(', ') + ' never decided');
});

// =============================================================================
// FAULT C (should; must before FIXES_ENABLED is turned on): one fix marks the
// whole remote tool "fixed", hides its other fixes, and lets the PC be marked
// clean while the tool still runs.
// =============================================================================
// report-model.mergeWithJournal: any standing fix on a finding makes it
// 'fixed'; listActions offers fixes only on 'needs-decision' rows. After
// "Disable service" on Supremo (start mode only), check again still finds
// SupremoService running and Supremo.exe in memory, yet the row is Fixed,
// Stop service and the firewall rule are no longer offered, and mark clean
// goes through.
test('FAULT: flag true: after one fix to Supremo, check again still finds it running, so its other fixes are still offered', async (t0) => {
  const t = H.setup({ flags: { FIXES_ENABLED: true }, askDestructive: async () => true });
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  const before = row(scan, 'tool:supremo').actionIds;
  assert.ok(before.includes('stop-service') && before.includes('disable-firewall-rule'), JSON.stringify(before));
  assert.equal((await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' })).ok, true);
  const again = await t.call('scam:checkAgain', { jobId, toolName: 'supr' });
  const svc = t.pc.checks.find((c) => c.id === 'remote.services').rows.find((x) => x.name === 'SupremoService');
  assert.equal(svc.state, 'running', 'the fake PC: the service is still running after its start mode was changed');
  const la = await t.call('scam:listActions', { jobId, findingId: 'tool:supremo' });
  const still = la.data.fixes.map((f) => f.actionId);
  assert.ok(row(again, 'tool:supremo').status !== 'fixed' || still.includes('stop-service'),
    'Supremo is shown as ' + row(again, 'tool:supremo').status + ' with fixes ' + JSON.stringify(still) + ' while it still runs');
});

// =============================================================================
// FAULT D (should): runAction and putBack answers carry no job, so the screen
// never learns that a put back opened a clean job again.
// =============================================================================
// scam-ui.js afterChange (a fix "returns { outcome, results }") keeps st.view.job
// and st.job as they were, so after a put back on a clean job the screen still
// says "This job is marked clean", hides Mark clean, and the technician has no
// way to see that Syncro posting is shut again. The engine knows
// (outcome.jobBackToOpen) but neither the engine nor scam-ipc returns the job.
test('FAULT: flag true: a put back that reopens a clean job says so in its answer (data.job)', async (t0) => {
  const t = H.setup({ flags: { FIXES_ENABLED: true }, askDestructive: async () => true });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const fx = await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  const again = await t.call('scam:checkAgain', { jobId, toolName: 'supr' });
  await leaveAll(t, jobId, again);
  assert.equal((await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
  const pb = await t.call('scam:putBack', { jobId, entrySeq: row(fx, 'tool:supremo').putBack[0].entrySeq });
  assert.equal(pb.ok, true, JSON.stringify(pb));
  assert.equal((await t.call('scam:results', { jobId })).data.job.state, 'open', 'the job is open again on the stick');
  assert.ok(pb.data.job && pb.data.job.state === 'open', 'the put back answer has no job; keys: ' + Object.keys(pb.data).join(', '));
});

// =============================================================================
// FAULT E (should): once the note is sent, a check again that finds something
// new leaves the job "clean", Syncro open, and offers a Leave that is refused.
// =============================================================================
// scanAndView tries reopenJob, which refuses (note-already-sent), and ignores
// the refusal: the answer says state 'clean' with a row that needs a decision,
// gateForPc lets every tab post again although a new Defender exclusion was
// just found, and listActions says canLeave: true while runAction 'leave' is
// refused. The answer has nothing that tells the screen to close the job and
// start a new one.
test('FAULT: after the note is sent, a check again that finds something new does not leave the job clean with Syncro open', async (t0) => {
  const rec = recordingSyncro();
  const t = H.setup({ syncro: rec.syncro });
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  await leaveAll(t, jobId, scan);
  assert.equal((await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
  assert.equal((await t.call('scam:sendNote', { jobId })).ok, true);
  // Something new on the PC: a second Defender exclusion, added after the clean.
  t.pc.checks.find((c) => c.id === 'settings.exclusions').rows.push({ kind: 'path', source: 'preference', value: 'C:\\Users\\Sam Carter\\AppData\\Local\\upd', dates: [{ utc: '2026-12-20T11:30:00Z', source: 'reg-key-lastwrite' }] });
  const again = await t.call('scam:checkAgain', { jobId, toolName: 'supr' });
  assert.equal(again.ok, true);
  const fresh = needing(again);
  assert.equal(fresh.length, 1, 'the new exclusion needs a decision');
  const la = await t.call('scam:listActions', { jobId, findingId: fresh[0].id });
  const lv = await t.call('scam:runAction', { jobId, findingId: fresh[0].id, actionId: 'leave', reason: 'Checked with the customer.' });
  const problems = [];
  if (again.data.job.state === 'clean') problems.push('the answer still says the job is clean');
  if ((await t.w.gateForPc()) === null) problems.push('other tabs may post to Syncro');
  if (la.data.canLeave === true && lv.ok === false) problems.push('Leave is offered (canLeave) but refused: ' + lv.code);
  assert.deepEqual(problems, []);
});

// =============================================================================
// FAULT F (should): after a decision that opens a clean job again, the screen
// keeps the old job state.
// =============================================================================
// The channel is right: a leave or take back on a clean job reopens it and the
// answer carries data.job.state 'open' (checked below). But scam-ui.js
// afterChange sets st.view = data and never st.job, and renderFoot (and the
// "Change" button) read st.job.state. So the footer still says "this job is
// marked clean", Mark clean stays hidden after the row is left again, and only
// leaving the tab and coming back shows the truth.
test('FAULT: a decision that reopens a clean job: the answer says open, and the screen takes the new job state', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  await leaveAll(t, jobId, scan);
  assert.equal((await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
  const back = await t.call('scam:runAction', { jobId, findingId: 'change:remote-desktop', actionId: 'undo-leave' });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.data.job.state, 'open', 'the channel returns the reopened job');
  const ui = fs.readFileSync(path.join(H.ROOT, 'src', 'renderer', 'scam-ui.js'), 'utf8');
  const at = ui.indexOf('async function afterChange(');
  const body = ui.slice(at, ui.indexOf('\n  }\n', at));
  assert.match(body, /st\.job\s*=/, 'afterChange never updates st.job, which renderFoot reads (scam-ui.js renderFoot: const state = st.job ? st.job.state : ...)');
});

// =============================================================================
// FAULT G (nit): Mark clean on a job that is already clean says only "The job
// cannot go from its present state to that one."
// =============================================================================
// A second click (two windows, or a slow first answer) gets job.js's generic
// 'cannot-move' sentence, which does not say what happened or what to do.
test('FAULT (nit): marking an already-clean job clean says it is already marked clean', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  await leaveAll(t, jobId, scan);
  assert.equal((await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
  const again = await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  assert.equal(again.ok, false);
  assert.match(again.error, /already/i, 'got: ' + again.error);
});

// =============================================================================
// FAULT H (nit): closing a job that is not clean turns Syncro posting back on,
// and neither close confirm says so.
// =============================================================================
// Owner decision: Syncro posting is off on a scam job until the PC is marked
// clean. Closing an open job (as "not finished") opens the gate for every tab
// (by design in syncro-gate.js), but the two confirms in scam-ui.js
// (closeOpenAndRestart and the finish confirm) talk only about the folder.
test('FAULT (nit): closing an unfinished job turns Syncro back on, and the close confirms say so', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  assert.equal((await t.w.gateForPc()).message, SCAM_OPEN);
  assert.equal((await t.call('scam:closeJob', { jobId })).data.job.closedAs, 'abandoned');
  assert.equal(await t.w.gateForPc(), null, 'Syncro posting is back on for this PC');
  const ui = fs.readFileSync(path.join(H.ROOT, 'src', 'renderer', 'scam-ui.js'), 'utf8');
  const msgs = [ui.match(/title: 'Close the open job\?', message: '([^']*)'/), ui.match(/'This job is not marked clean, so it is closed as not finished\.[^']*'/)];
  assert.ok(msgs.every(Boolean), 'both confirms found');
  for (const m of msgs) assert.match(m[1] || m[0], /Syncro/, 'the confirm does not say Syncro posting comes back on: ' + (m[1] || m[0]));
});
