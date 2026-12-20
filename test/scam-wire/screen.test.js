'use strict';

// What reaches the page: the real engine and job store on a temporary stick,
// the sample case from the fake runner, every channel's answer checked for
// the shop subdomain, the token, the protect list, the main-only fields and
// any path to the stick's data folder or a job folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

test('every answer of a whole job is screen-safe', async (t0) => {
  const sender = H.fakeSender();
  const evt = { sender };
  const t = H.setup({ printToPdf: async () => Buffer.from('%PDF-1.4 fake'), shell: { openPath: async () => '' }, syncro: {
    lookupTicket: async () => ({ ok: true, ticket: { id: 777, number: 48213 } }), postComment: async () => ({ ok: true }) } });
  t0.after(t.cleanup);
  const seen = [];
  const take = async (ch, args) => { const r = await t.call(ch, args, evt); seen.push([ch, r]); return r; };

  const p = await take('scam:profiles', {});
  assert.equal(p.ok, true);
  const quick0 = await take('scam:quickCheck', {});
  assert.equal(quick0.ok, true, JSON.stringify(quick0));
  assert.equal(quick0.data.saved, false);
  const created = await take('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '48213' });
  assert.equal(created.ok, true, JSON.stringify(created));
  const jobId = created.data.job.jobId;
  assert.match(jobId, H.JOB_ID_RE);
  assert.equal(created.data.job.ticketNumber, 48213);
  assert.equal(created.data.job.computerName === undefined || created.data.job.computerName === H.PC, true);

  await take('scam:quickCheck', { jobId, toolName: 'supr' });
  const scan = await take('scam:fullScan', { jobId, toolName: 'supr', workPc: false });
  assert.equal(scan.ok, true, JSON.stringify(scan));
  assert.equal(scan.data.fixesOff, true);
  // Every finding carries its screen group and by-hand steps for what it offers.
  for (const f of scan.data.results.findings) {
    assert.ok(Object.prototype.hasOwnProperty.call(H.S.CHECK_GROUPS, f.screenGroup), f.id + ' ' + f.screenGroup);
    for (const id of f.actionIds || []) assert.ok(Array.isArray(f.byHand[id]) && f.byHand[id].length >= 2, f.id + ' ' + id);
  }
  assert.equal(scan.data.results.findings.find((f) => f.id === 'tool:supremo').screenGroup, 'remote-tools');

  await take('scam:results', { jobId });
  await take('scam:listJobs', {});
  await take('scam:listActions', { jobId, findingId: 'tool:supremo' });
  await take('scam:prepareAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  await take('scam:runAction', { jobId, findingId: 'change:remote-desktop', actionId: 'leave', reason: 'The customer uses Remote Desktop for work.' });
  await take('scam:checkAgain', { jobId, toolName: 'supr' });
  const rd = await take('scam:reportData', { jobId, typeId: 'microsoft-cold-call', customerName: 'Sam Carter', largePrint: false,
    answers: { pretendedToBe: 'Microsoft', connected: 'yes', seen: ['card-number', 'not-a-choice'], amountPaid: 120, phoneInvolved: true, extra: '<script>' } });
  assert.equal(rd.ok, true, JSON.stringify(rd));
  assert.equal(rd.data.meta.technician, 'Technician: Alex Rowan');
  const pdf = await take('scam:reportPdf', { jobId, typeId: 'microsoft-cold-call', customerName: 'Sam Carter' });
  assert.equal(pdf.ok, true, JSON.stringify(pdf));
  assert.deepEqual(Object.keys(pdf.data).sort(), ['draft', 'fileName', 'pages', 'saved']);
  await take('scam:openReport', { jobId });
  await take('scam:openJobFolder', { jobId });
  await take('scam:notePreview', { jobId });
  await take('scam:sendNote', { jobId });
  await take('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
  await take('scam:closeJob', { jobId });
  await take('scam:status', {});
  await take('scam:toolList', {});

  for (const [ch, r] of seen) H.assertScreenSafe(assert, r, ch, t);
  for (const s of sender.sent) H.assertScreenSafe(assert, s.payload, 'progress', t);

  // The PDF is in the job folder on the stick, not returned.
  const file = path.join(t.dir, 'scam', jobId, 'report', 'Scam check report.pdf');
  assert.equal(fs.readFileSync(file, 'utf8'), '%PDF-1.4 fake');
});

test('progress: only { collector, n, total, checkId }, only to the page that asked', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const created = await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE });
  const jobId = created.data.job.jobId;
  const mine = H.fakeSender();
  const other = H.fakeSender();
  const r = await t.call('scam:fullScan', { jobId }, { sender: mine });
  assert.equal(r.ok, true);
  assert.ok(mine.sent.length >= 5, 'one event per collector at least: ' + mine.sent.length);
  assert.equal(other.sent.length, 0);
  for (const s of mine.sent) {
    assert.equal(s.ch, 'scam:progress');
    assert.deepEqual(Object.keys(s.payload).sort(), ['checkId', 'collector', 'n', 'total']);
    assert.ok(Number.isInteger(s.payload.n) && Number.isInteger(s.payload.total));
  }
  // A page that has gone away does not break the scan.
  const gone = { send: () => { throw new Error('destroyed'); }, isDestroyed: () => true };
  const again = await t.call('scam:checkAgain', { jobId }, { sender: gone });
  assert.equal(again.ok, true);
});

test('a stub engine that leaks is still cleaned by forScreen on the way out', async (t0) => {
  const leaky = { job: { jobId: 'scam-20261220T104000Z-0000000a', profileSid: H.SID, state: 'open' }, jobFolderPath: 'E:\\TMToolset\\data\\scam\\x',
    protect: { appRoots: [H.APP_ROOT], pids: [1] }, judgeInput: { host: { shopSubdomain: H.SUBDOMAIN } }, results: { findings: [], counts: {} } };
  const eng = H.stubEngine({ results: { ok: true, data: leaky }, listJobs: { ok: true, data: leaky } });
  const t = H.setup({ engine: eng });
  t0.after(t.cleanup);
  for (const [ch, args] of [['scam:results', { jobId: 'scam-20261220T104000Z-0000000a' }], ['scam:listJobs', {}]]) {
    const r = await t.call(ch, args);
    assert.equal(r.ok, true);
    const text = JSON.stringify(r);
    for (const k of H.E.MAIN_ONLY_NAMES) assert.ok(!text.includes('"' + k + '":'), ch + ' ' + k);
  }
});

test('the log carries counts and outcomes only', async (t0) => {
  const t = H.setup({ printToPdf: async () => Buffer.from('%PDF') });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  await t.call('scam:runAction', { jobId, findingId: 'change:remote-desktop', actionId: 'leave', reason: 'Sam Carter works from home' });
  await t.call('scam:reportPdf', { jobId, customerName: 'Sam Carter' });
  await t.call('scamCases:addSuggestion', { text: 'A fake parcel text asking for a small fee' });
  const all = t.logs.join('\n');
  for (const bad of ['Sam', 'Carter', H.SID, H.PC, '48213', H.SUBDOMAIN, H.TOKEN, 'supremo', 'Supremo', jobId, t.dir, 'parcel']) {
    assert.ok(!all.includes(bad), 'the log holds ' + bad + ':\n' + all);
  }
  assert.match(all, /full scan\|done\|\d+ need a decision/);
});
