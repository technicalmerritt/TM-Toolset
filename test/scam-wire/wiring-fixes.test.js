'use strict';

// Tests for the fixes made after the wiring reviews (FOLLOWUPS section 41):
// the set-up answers kept with the job (M2), jobs that belong to another PC
// (FAULT 3), the PC's facts saved with the job (FAULT 2), the WinPE gate
// (FAULT 1), the roll to a new job once the note is sent (E), what to look
// for in the by-hand steps (S1) and quarantine by hand never using the stick
// (M1). No Electron and no PowerShell; everything is synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

const OTHER_SID = 'S-1-5-21-4444444444-5555555555-6666666666-1001';
function onAnotherPc(t, extra) {
  const ipc = H.fakeIpc();
  const deps = Object.assign({}, t.deps, {
    hostname: () => 'LAPTOP-B9X1',
    readProfiles: async () => ({
      profiles: [{ sid: OTHER_SID, name: 'Alex Rowan', path: 'C:\\Users\\Alex Rowan', lastUseUtc: '2026-12-19T09:00:00Z' }],
      computer: { model: 'Other Desktop 15', serial: 'OTHER999', windows: 'Windows 10 Pro 22H2' },
    }),
  }, extra || {});
  const w = H.IPC.register(ipc, deps);
  const call = (ch, a) => ipc.handlers.get(ch)({ sender: H.fakeSender() }, a);
  return { w, call };
}
const row = (v, id) => v.data.results.findings.find((f) => f.id === id);

test('saveAnswers: the answers, type and how they connected come back with the job, and stay off the note', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const answers = { pretendedToBe: 'tech-company', connected: 'yes', paymentMethod: ['gift-cards', 'card'], lossBand: '100-to-500', seen: ['bank-login'], phoneInvolved: true, workUse: false };
    const s = await t.call('scam:saveAnswers', { jobId, typeId: 'microsoft-cold-call', answers, connectHow: 'phone' });
    assert.equal(s.ok, true, JSON.stringify(s));
    const r = await t.call('scam:results', { jobId });
    assert.equal(r.data.setup.typeId, 'microsoft-cold-call');
    assert.equal(r.data.setup.connectHow, 'phone');
    assert.deepEqual(r.data.setup.answers.paymentMethod, ['gift-cards', 'card']);
    assert.equal(r.data.setup.answers.lossBand, '100-to-500');
    assert.ok(!('computer' in r.data.setup), 'the PC facts stay in main');
    H.assertScreenSafe(assert, r, 'results with setup', t);
    const file = JSON.parse(fs.readFileSync(path.join(t.dir, 'scam', jobId, 'setup.json'), 'utf8'));
    assert.equal(file.computer.serial, 'EX123456', 'saved with the job when it was started');
    const np = await t.call('scam:notePreview', { jobId });
    assert.ok(!JSON.stringify(np).includes('gift-cards') && !JSON.stringify(np).includes('microsoft-cold-call'), 'the note is counts only');
    assert.ok(!t.logs.join('\n').includes('gift-cards'), 'nothing of the answers is logged');
  } finally { t.cleanup(); }
});

test('saveAnswers: never writes the shop subdomain or token, even typed into an answer', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const s = await t.call('scam:saveAnswers', { jobId, answers: { pretendedName: 'from ' + H.SUBDOMAIN } });
    assert.equal(s.ok, false);
    assert.ok(!fs.readFileSync(path.join(t.dir, 'scam', jobId, 'setup.json'), 'utf8').includes(H.SUBDOMAIN));
  } finally { t.cleanup(); }
});

test('another PC: every job channel but list and close is refused with other-pc, and nothing reaches its screen', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const b = onAnotherPc(t);
    const asks = [
      ['scam:results', { jobId }], ['scam:fullScan', { jobId }], ['scam:checkAgain', { jobId }], ['scam:quickCheck', { jobId }],
      ['scam:listActions', { jobId, findingId: 'tool:supremo' }], ['scam:prepareAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' }],
      ['scam:runAction', { jobId, findingId: 'change:remote-desktop', actionId: 'leave', reason: 'Work PC.' }],
      ['scam:markClean', { jobId, confirmed: true, couldNotCheckAccepted: true }], ['scam:reportData', { jobId }], ['scam:reportPdf', { jobId }],
      ['scam:notePreview', { jobId }], ['scam:sendNote', { jobId }], ['scam:saveAnswers', { jobId, answers: {} }],
    ];
    for (const [ch, a] of asks) {
      const r = await b.call(ch, a);
      assert.equal(r.code, 'other-pc', ch + ' -> ' + JSON.stringify(r).slice(0, 200));
      assert.match(r.error, /another PC/);
      assert.ok(!JSON.stringify(r).includes('Sam Carter'), ch);
    }
    const l = await b.call('scam:listJobs', {});
    assert.equal(l.data.jobs.find((x) => x.jobId === jobId).thisPc, false);
    assert.equal((await t.call('scam:listJobs', {})).data.jobs.find((x) => x.jobId === jobId).thisPc, true);
    assert.ok(!JSON.stringify(l).includes(H.PC), 'the list carries no computer name');
    const c = await b.call('scam:closeJob', { jobId });
    assert.equal(c.ok, true, 'another PC\'s job can still be closed');
  } finally { t.cleanup(); }
});

test('the report shows the PC facts saved with the job, not the ones read later', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    // The same PC, but its facts now read differently (a new motherboard, a later Windows).
    const ipc = H.fakeIpc();
    const deps = Object.assign({}, t.deps, { readProfiles: async () => ({ profiles: [{ sid: H.SID, name: 'Sam Carter', path: H.PROFILE, lastUseUtc: '2026-12-19T09:00:00Z' }], computer: { model: 'Later', serial: 'LATER1', windows: 'Later' } }) });
    H.IPC.register(ipc, deps);
    const rd = await ipc.handlers.get('scam:reportData')({ sender: H.fakeSender() }, { jobId, answers: {} });
    assert.equal(rd.ok, true, JSON.stringify(rd));
    const text = JSON.stringify(rd);
    assert.ok(text.includes('EX123456') && !text.includes('LATER1'), 'the serial saved when the job started');
  } finally { t.cleanup(); }
});

test('WinPE: the gate opens again once every job on the stick is clean or closed, and stays shut on a damaged job', async () => {
  const t = H.setup();
  try {
    const { jobId, scan } = await H.jobWithScan(t);
    const pe = onAnotherPc(t, { hostname: () => 'MINWINPC', isWinPE: true });
    assert.equal((await pe.w.gateForPc()).code, 'scam-open');
    for (const f of scan.data.results.findings.filter((x) => x.status === 'needs-decision')) {
      assert.equal((await t.call('scam:runAction', { jobId, findingId: f.id, actionId: 'leave', reason: 'Checked with the customer.' })).ok, true);
    }
    assert.equal((await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true })).ok, true);
    assert.equal(await pe.w.gateForPc(), null);
    fs.writeFileSync(path.join(t.dir, 'scam', jobId, 'job.json'), '{ not json');
    assert.equal((await pe.w.gateForPc()).code, 'scam-open', 'a job that cannot be read keeps it shut');
  } finally { t.cleanup(); }
});

test('after the note is sent, check again moves to a new job: the old leaves are carried over with their reasons, the old job is closed', async () => {
  const sent = [];
  const syncro = {
    lookupTicket: async () => ({ ok: true, ticket: { id: 99 } }),
    postComment: async (o) => { sent.push(o); return { ok: true }; },
  };
  const t = H.setup({ syncro });
  try {
    const { jobId, scan } = await H.jobWithScan(t);
    for (const f of scan.data.results.findings.filter((x) => x.status === 'needs-decision')) await t.call('scam:runAction', { jobId, findingId: f.id, actionId: 'leave', reason: 'Checked with the customer.' });
    await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
    assert.equal((await t.call('scam:sendNote', { jobId })).ok, true);
    t.pc.checks.find((c) => c.id === 'settings.exclusions').rows.push({ kind: 'path', source: 'preference', value: 'C:\\Users\\Sam Carter\\AppData\\Local\\upd', dates: [{ utc: '2026-12-20T11:30:00Z', source: 'reg-key-lastwrite' }] });
    const again = await t.call('scam:checkAgain', { jobId });
    assert.equal(again.ok, true);
    assert.equal(again.data.movedToNewJob.fromJobId, jobId);
    assert.notEqual(again.data.job.jobId, jobId);
    assert.equal(again.data.job.state, 'open');
    const carried = again.data.results.findings.filter((f) => f.status === 'left');
    assert.ok(carried.length >= 1 && carried.every((f) => /^Carried over from the last job: Checked with the customer\.$/.test(f.leftReason)), JSON.stringify(carried.map((f) => f.leftReason)));
    const old = (await t.call('scam:listJobs', {})).data.jobs.find((x) => x.jobId === jobId);
    assert.equal(old.state, 'closed');
    assert.equal(sent.length, 1, 'one note only');
  } finally { t.cleanup(); }
});

test('lookFor: each fix says what to look for, from the stored scan, and the by-hand steps point to it', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const la = await t.call('scam:listActions', { jobId, findingId: 'tool:supremo' });
    assert.equal(la.ok, true);
    const svc = la.data.fixes.find((f) => f.actionId === 'disable-service');
    assert.ok(Array.isArray(svc.lookFor) && svc.lookFor.length >= 1 && svc.lookFor.length <= 6, JSON.stringify(svc.lookFor));
    assert.ok(svc.lookFor.some((l) => /Supremo/i.test(l)));
    assert.ok(svc.byHand.some((s) => /shown above/.test(s)));
    H.assertScreenSafe(assert, la, 'listActions', t);
  } finally { t.cleanup(); }
});

test('by hand: nothing from the customer\'s PC is moved or copied onto the USB stick', () => {
  const BH = require(path.join(H.SRC, 'by-hand.js'));
  for (const id of ['quarantine-file', 'remove-startup-shortcut', 'remove-hosts-line']) {
    const text = BH.stepsFor(id).join(' ');
    assert.ok(/never (use )?(on )?the USB stick|Never use the USB stick/i.test(text), id + ': ' + text);
    assert.ok(!/(into|to) (a folder on )?the USB stick/i.test(text.replace(/never[^.]*USB stick/gi, '')), id + ': ' + text);
  }
  for (const id of Object.keys(BH.BY_HAND)) assert.ok(!/named in this row|shown in this row/.test(BH.stepsFor(id).join(' ')), id);
});

test('quick check with a job does not save into the job', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const before = (await t.call('scam:results', { jobId })).data.scanNumber;
    assert.equal((await t.call('scam:quickCheck', { jobId })).ok, true);
    assert.equal((await t.call('scam:results', { jobId })).data.scanNumber, before);
  } finally { t.cleanup(); }
});

test('the featured tool list is the approved sample\'s 24, and the rest are not repeated', async () => {
  const t = H.setup();
  try {
    const r = await t.call('scam:toolList', {});
    assert.equal(r.data.names.length, 24);
    assert.equal(r.data.names[0], 'AnyDesk');
    assert.ok(r.data.names.includes('Splashtop'));
    assert.equal(r.data.names.filter((n) => r.data.allNames.includes(n)).length, 0);
    assert.equal(r.data.names.length + r.data.allNames.length, require(path.join(H.SRC, 'rmm-db.json')).tools.filter((x) => [1, 2, 3].includes(x.tier) && typeof x.name === 'string').length);
  } finally { t.cleanup(); }
});
