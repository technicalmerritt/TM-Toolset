'use strict';

// FIXES ARE SWITCHED OFF in this version (src/main/scam/release-flags.js).
// Main refuses every action that would run act.ps1, and every put back, with
// code 'fixes-off', before any confirm dialog, engine call or script. Leave
// and undo-leave (a record only) still work. With the flag injected as true
// (never by editing the constant) the whole fix path reaches the engine and
// the fake act.ps1, so flipping the flag is the only change needed later.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

const FLAGS = require('../../src/main/scam/release-flags');
const MSG = 'Fixes are switched off in this version until they have been tried on a spare PC. Do this one by hand for now, using the steps shown.';
const OFF = { ok: false, code: 'fixes-off', error: MSG };

test('the one constant: FIXES_ENABLED is false and cannot be changed at run time', () => {
  assert.deepEqual(Object.keys(FLAGS), ['FIXES_ENABLED']);
  assert.equal(FLAGS.FIXES_ENABLED, false);
  assert.ok(Object.isFrozen(FLAGS));
  assert.throws(() => { 'use strict'; FLAGS.FIXES_ENABLED = true; }, TypeError);
  assert.equal(H.IPC.FIXES_OFF_MSG, MSG);
});

test('with the real constant, every act.ps1 action and put back is refused before anything runs', async (t0) => {
  const t = H.setup({ askDestructive: async () => { throw new Error('no dialog may open'); } });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const before = JSON.stringify((await t.call('scam:results', { jobId })).data.results);
  t.calls.length = 0;
  for (const actionId of H.A.ACTION_IDS) {
    for (const findingId of ['tool:supremo', 'prog:c:\\users\\sam carter\\appdata\\roaming\\winhelper\\winhelper.exe', 'tool:nothing-here']) {
      const r = await t.call('scam:runAction', { jobId, findingId, actionId });
      assert.deepEqual(r, OFF, actionId + ' on ' + findingId);
    }
  }
  for (const entrySeq of [1, 2, 99]) {
    assert.deepEqual(await t.call('scam:putBack', { jobId, entrySeq }), OFF);
    assert.deepEqual(await t.call('scam:putBack', { jobId, entrySeq, reason: 'The customer needs it back.' }), OFF);
  }
  assert.deepEqual(t.calls, [], 'no script ran');
  assert.equal(JSON.stringify((await t.call('scam:results', { jobId })).data.results), before, 'nothing in the job changed');
});

test('fixes-off comes first: even with no PowerShell, a stub engine is never asked', async (t0) => {
  const eng = H.stubEngine();
  const t = H.setup({ engine: eng, psAvailable: () => false });
  t0.after(t.cleanup);
  const JOB = 'scam-20261220T104000Z-0000000a';
  for (const actionId of H.A.ACTION_IDS) assert.deepEqual(await t.call('scam:runAction', { jobId: JOB, findingId: 'tool:x', actionId }), OFF);
  assert.deepEqual(await t.call('scam:putBack', { jobId: JOB, entrySeq: 1 }), OFF);
  assert.deepEqual(eng.seen, []);
});

test('leave and undo-leave still work while fixes are off', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  const left = await t.call('scam:runAction', { jobId, findingId: 'change:remote-desktop', actionId: 'leave', reason: 'The customer uses Remote Desktop for work.' });
  assert.equal(left.ok, true, JSON.stringify(left));
  const row = (v) => v.data.results.findings.find((f) => f.id === 'change:remote-desktop');
  assert.equal(row(left).status, 'left');
  const back = await t.call('scam:runAction', { jobId, findingId: 'change:remote-desktop', actionId: 'undo-leave' });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(row(back).status, 'needs-decision');
  assert.deepEqual(t.calls.filter((c) => c.startsWith('act:')), []);
});

test('while off, the screen is told: each fix unavailable, with the reason and the by-hand steps', async (t0) => {
  const t = H.setup();
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  assert.equal(scan.data.fixesOff, true);
  const la = await t.call('scam:listActions', { jobId, findingId: 'tool:supremo' });
  assert.equal(la.ok, true);
  assert.equal(la.data.fixesOff, true);
  assert.ok(la.data.fixes.length >= 3);
  for (const f of la.data.fixes) {
    assert.equal(f.available, false, f.actionId);
    assert.equal(f.why, MSG);
    assert.ok(Array.isArray(f.byHand) && f.byHand.length >= 2, f.actionId);
  }
  for (const w of la.data.withheld) assert.ok(w.byHand.length >= 2, w.actionId);
  // The words for a fix can still be read (they change nothing).
  const p = await t.call('scam:prepareAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.match(p.data.confirm, /SupremoService/);
  assert.equal(p.data.fixesOff, true);
  assert.ok(p.data.byHand.length >= 2);
  const s = await t.call('scam:status');
  assert.equal(s.data.fixesEnabled, false);
  assert.equal(s.data.fixesOffMessage, MSG);
});

test('flag injected as true: the full fix path reaches the engine and act.ps1, after the confirm', async (t0) => {
  const asked = [];
  const t = H.setup({ flags: { FIXES_ENABLED: true }, askDestructive: async (...a) => { asked.push(a); return true; } });
  t0.after(t.cleanup);
  const { jobId, scan } = await H.jobWithScan(t);
  assert.equal(scan.data.fixesOff, false);
  const la = await t.call('scam:listActions', { jobId, findingId: 'tool:supremo' });
  assert.ok(la.data.fixes.every((f) => f.available === true && f.why !== H.IPC.FIXES_OFF_MSG));
  t.calls.length = 0;
  const r = await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome.status, 'done', JSON.stringify(r.data.outcome));
  assert.deepEqual(t.calls, ['act:recheck:disable-service', 'act:apply:disable-service']);
  assert.equal(asked.length, 1);
  assert.match(asked[0][0], /SupremoService/);
  assert.equal(asked[0][2], 'Go ahead');
  H.assertScreenSafe(assert, r, 'runAction', t);
});

test('flag injected as true: Cancel in the confirm changes nothing', async (t0) => {
  const t = H.setup({ flags: { FIXES_ENABLED: true }, askDestructive: async () => false });
  t0.after(t.cleanup);
  const { jobId } = await H.jobWithScan(t);
  t.calls.length = 0;
  const r = await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'disable-service' });
  assert.equal(r.ok, false);
  assert.equal(r.cancelled, true);
  assert.equal(r.error, 'Cancelled. Nothing was changed.');
  assert.deepEqual(t.calls, []);
});

test('flag injected as true: put back reaches the engine after its own confirm', async (t0) => {
  let got = null;
  const asked = [];
  const eng = H.stubEngine({ putBack: (req, o) => { got = [req, o]; return { ok: true, data: { outcome: { status: 'done' } } }; } });
  const t = H.setup({ engine: eng, flags: { FIXES_ENABLED: true }, askDestructive: async (...a) => { asked.push(a); return true; } });
  t0.after(t.cleanup);
  const JOB = 'scam-20261220T104000Z-0000000a';
  const r = await t.call('scam:putBack', { jobId: JOB, entrySeq: 3, reason: 'Needed for work' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(got, [{ jobId: JOB, entrySeq: 3, reason: 'Needed for work' }, { confirmed: true }]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0][2], 'Put back');
});

test('the constant is read once from one file only', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const files = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p); else if (n.name.endsWith('.js')) files.push(p);
    }
  })(H.MAIN);
  const defining = files.filter((f) => /FIXES_ENABLED\s*:/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(defining.map((f) => path.relative(H.ROOT, f).split(path.sep).join('/')), ['src/main/scam/release-flags.js']);
  const users = files.filter((f) => /require\([^)]*release-flags/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(users.map((f) => path.relative(H.ROOT, f).split(path.sep).join('/')), ['src/main/scam-ipc.js']);
});
