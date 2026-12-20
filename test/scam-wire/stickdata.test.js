'use strict';

// Settings > Data on this stick: the scam job folders (through the job store
// main hands over), the case records and the "Not on the list" notes, and the
// copies kept aside when one of those was damaged or pruned.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

const STICK = require(path.join(H.MAIN, 'stickdata.js'));
const CASES = require(path.join(H.SRC, 'library', 'cases.js'));

test('the three scam stores are registered, listed, and part of "everything about jobs and customers"', () => {
  for (const id of ['scam-jobs', 'scam-cases', 'scam-suggestions']) {
    assert.ok(STICK.STORE_IDS.includes(id), id);
    assert.ok(STICK.ALL_JOBS.includes(id), id);
    assert.ok(STICK.storeName(id, 2).length > 0, id);
  }
  assert.equal(STICK.KEEP_DAYS['scam-jobs'], null, 'the job store ages its own closed jobs (90 days)');
  assert.equal(STICK.KEEP_DAYS['scam-cases'], CASES.KEEP_DAYS);
  assert.equal(new Set(STICK.STORE_IDS).size, STICK.STORE_IDS.length);
});

test('the files the scam stores may touch, and nothing beside them', () => {
  for (const ok of ['scam-cases.json', 'scam-suggestions.json', 'scam-cases.json.tmp-ab12cd', 'scam-cases.json.corrupt-1766000000000.bak',
    'scam-suggestions.json.removed-1766000000000.bak', 'scam-cases.json.corrupt']) assert.equal(STICK.allowedRel(ok), true, ok);
  for (const no of ['scam-other.json', 'scam/scam-20261220T104000Z-0000000a/job.json', 'scam-cases.json.removed-1.bak', 'scam-cases.json.old']) {
    assert.equal(STICK.allowedRel(no), false, no);
  }
});

test('the UI has a label for each scam store', () => {
  const ui = fs.readFileSync(path.join(H.ROOT, 'src', 'renderer', 'stickdata-ui.js'), 'utf8');
  for (const id of ['scam-jobs', 'scam-cases', 'scam-suggestions']) assert.match(ui, new RegExp("'" + id + "': \\{ what: '"), id);
});

test('stickdata-ipc hands the job store over', () => {
  const src = fs.readFileSync(path.join(H.MAIN, 'stickdata-ipc.js'), 'utf8');
  assert.match(src, /scamStore: d\.scamStore/);
});

test('scam job folders: counted; only closed ones removed; a damaged one only when everything goes', async (t0) => {
  let host = H.PC;
  const t = H.setup({ hostname: () => host });
  t0.after(t.cleanup);
  const hooks = { scamStore: t.w.store };
  // An open job (this PC), a closed job (another PC), and a damaged one (a third PC).
  const open = (await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE })).data.job.jobId;
  host = 'DESKTOP-OTHER1';
  const closed = (await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE })).data.job.jobId;
  assert.equal((await t.call('scam:closeJob', { jobId: closed })).ok, true);
  host = 'DESKTOP-OTHER2';
  const damaged = (await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE })).data.job.jobId;
  fs.writeFileSync(path.join(t.dir, 'scam', damaged, 'job.json'), '{ broken');

  const now = t.clock.ms();
  const sum = await STICK.summary(t.dir, 'scam-jobs', hooks, now);
  assert.equal(sum.count, 3);
  assert.equal(sum.keepDays, null);
  assert.equal(await STICK.countToRemove(t.dir, 'scam-jobs', 30, hooks, now), 0, 'the closed job is younger than 30 days');
  assert.equal(await STICK.countToRemove(t.dir, 'scam-jobs', 0, hooks, now), 2, 'everything: the closed job and the damaged one');

  const r = await STICK.remove(t.dir, 'scam-jobs', 0, hooks, now);
  assert.equal(r.removed, 2);
  const left = fs.readdirSync(path.join(t.dir, 'scam')).filter((n) => H.JOB_ID_RE.test(n));
  assert.deepEqual(left, [open], 'the open job is never removed here');
});

test('scam job folders: without the hook nothing is listed and nothing removed', async () => {
  const t = H.setup();
  try {
    await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE });
    assert.equal((await STICK.summary(t.dir, 'scam-jobs', {}, t.clock.ms())).count, 0);
    assert.equal((await STICK.remove(t.dir, 'scam-jobs', 0, {}, t.clock.ms())).removed, 0);
    assert.equal(fs.readdirSync(path.join(t.dir, 'scam')).filter((n) => H.JOB_ID_RE.test(n)).length, 1);
  } finally { t.cleanup(); }
});

test('case records and notes: counted and removed through stickdata; the kept-aside copies listed with the data copies', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const add = await t.call('scamCases:add', { typeId: 'microsoft-cold-call', tags: { channel: 'popup' }, lossBand: 'under-100' });
  assert.equal(add.ok, true, JSON.stringify(add));
  assert.equal((await t.call('scamCases:addSuggestion', { text: 'A fake parcel text asking for a small fee' })).ok, true);
  const now = Date.now();
  assert.equal((await STICK.summary(t.dir, 'scam-cases', {}, now)).count, 1);
  assert.equal((await STICK.summary(t.dir, 'scam-suggestions', {}, now)).count, 1);
  const stats = await t.call('scamCases:stats');
  assert.equal(stats.ok, true);
  assert.equal(stats.data.total, 1);

  fs.writeFileSync(path.join(t.dir, 'scam-cases.json.removed-1766000000000.bak'), '{}');
  fs.writeFileSync(path.join(t.dir, 'scam-suggestions.json.corrupt-1766000000000.bak'), '{}');
  const copies = await STICK.summary(t.dir, 'data-copies', {}, now);
  assert.equal(copies.count, 2);
  assert.equal((await STICK.remove(t.dir, 'data-copies', 0, {}, now)).removed, 2);

  assert.equal((await STICK.remove(t.dir, 'scam-cases', 0, {}, now)).removed, 1);
  assert.equal((await STICK.summary(t.dir, 'scam-cases', {}, now)).count, 0);
});

test('pruneOnStart tidies without throwing and logs counts only', async () => {
  const t = H.setup();
  try {
    await t.w.pruneOnStart();
    assert.ok(!t.logs.join('\n').includes(t.dir));
  } finally { t.cleanup(); }
});
