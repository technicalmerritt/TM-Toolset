'use strict';
// Low-spec PC: the gate, second set (round six, after the checker's attack).
//
// 1. The mark of an Apply that never answered comes off only with a note of
//    what that Apply changed. "Put everything back", answered in full while the
//    mark is up, is the first full account TM Toolset has of that Apply: what
//    it put back and what it left are noted from it. (Before: the mark came
//    off, the stick held no note, and everything said "nothing that TM Toolset
//    recorded" while a setting was still switched off.)
// 2. No reading is taken while the mark is up, so a "before" reading is never
//    one taken after changes TM Toolset has no note of. (Before: "Read again"
//    on the gated page took one, Refresh then noted the lost Apply, and the
//    result showed before-and-after figures for changes made BEFORE the
//    "before" reading.)
// And the smaller points the checker listed: the result is gated while the
// call itself runs; a record file that is not in question does not stop a
// read from settling; a row the record keeps only for an empty key is not a
// change "made"; the "no more changes" card follows the PC.
//
// Here the made-up PC is one small model: the list, the check and the put back
// all answer from the same true state, so every sentence can be held to it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, LS } = require('./helpers');
const { rig, read, restarted, MIN } = require('./ipc-rig');
const { FILE } = require(path.join(LS, 'store'));
const TABLE = require('./said-table');
global.window = global.window || {};
const B = require(path.join(ROOT, 'src', 'renderer', 'report-build.js'));

const tick = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise((f) => setImmediate(f)); };
const until = async (cond) => { for (let i = 0; i < 2000 && !cond(); i++) await new Promise((f) => setTimeout(f, 5)); };
const stickOf = (r) => JSON.parse(r.file()).pcs['pc-one'];
const SCOPE = (id) => (id === 'effects' ? 'user' : 'machine');
let seq = 0;

// The model PC. pc.set: the settings that are as TM Toolset sets them. pc.recs: its undo records.
// pc.loaded: is the person signed in. pc.unread: settings Windows will not let be read.
// pc.refuseBack: settings Windows will not take back. pc.stopApply / pc.stopBack: where the
// script stops and never answers ('pre' | 'rec' | 'mid' | 'post').
function attach(r, pc) {
  pc = pc || { set: {}, recs: [], loaded: true, unread: {}, refuseBack: {}, keyOnly: {} };
  Object.defineProperty(r.env, 'records', { configurable: true, enumerable: true, get: () => pc.recs.filter((x) => !x.hidden).map((x) => ({ id: x.id, at: x.at, state: x.state, rows: x.rows.length })), set() {} });
  r.env.checkRaw = (id) => {
    const x = pc.recs.find((q) => q.id === id);
    if (!x) return { ok: false, error: 'record', why: 'missing' };
    if (x.busy) return { ok: false, error: 'record', why: 'busy' };
    return { ok: true, id, at: x.at, state: x.state, loaded: pc.loaded, sameUser: pc.loaded,
      rows: x.rows.map((i) => ({ kind: 'fixed', id: i, scope: SCOPE(i), set: !!pc.set[i], part: false, read: !pc.unread[i], done: !pc.keyOnly[i] && x.done.includes(i), running: false })) };
  };
  r.env.applyRaw = (plan, t) => {
    const ids = plan.rows.map((x) => x.id);
    const stop = pc.stopApply || '';
    const lose = () => { pc.stopApply = ''; if (pc.onLost) pc.onLost(); throw new Error('timed out'); };
    if (stop === 'pre') return lose();
    const rec = { id: 'ls-20261229-1045' + String(10 + (seq++)).slice(-2) + '-0a1b', at: Math.floor(t / 1000), state: 'open', rows: ids.slice(), done: [] };
    pc.recs.unshift(rec);
    if (stop === 'rec') return lose();
    for (let k = 0; k < ids.length; k++) {
      if (stop === 'mid' && k === 1) return lose();
      if (pc.keyOnly[ids[k]]) continue;
      pc.set[ids[k]] = true; rec.done.push(ids[k]);
    }
    if (stop === 'post') return lose();
    return { ok: true, record: rec.id, rows: ids.map((id) => (pc.keyOnly[id] ? { id, result: 'refused', why: 'key' } : { id, result: 'done', why: '' })), restore: { asked: false, made: false, switchedOn: false, wasOn: null, error: '' }, stopped: '' };
  };
  r.env.putback = (id, t) => {
    const x = pc.recs.find((q) => q.id === id);
    if (!x) return { ok: false, error: 'record', why: 'missing' };
    if (x.state !== 'open') return { ok: false, error: 'record', why: 'closed' };
    const stop = pc.stopBack || '';
    const lose = () => { pc.stopBack = ''; if (pc.onLost) pc.onLost(); throw new Error('timed out'); };
    if (stop === 'pre') return lose();
    const rows = [];
    let n = 0;
    for (const i of x.rows) {
      if (stop === 'mid' && n === 1) return lose();
      n++;
      if (SCOPE(i) === 'user' && !pc.loaded) { rows.push({ kind: 'fixed', id: i, scope: SCOPE(i), result: 'left', why: 'signed-out' }); continue; }
      if (pc.refuseBack[i]) { rows.push({ kind: 'fixed', id: i, scope: SCOPE(i), result: 'left', why: 'windows', parts: ['failed'] }); continue; }
      if (!pc.set[i]) { rows.push({ kind: 'fixed', id: i, scope: SCOPE(i), result: 'already', why: '' }); continue; }
      pc.set[i] = false;
      rows.push({ kind: 'fixed', id: i, scope: SCOPE(i), result: 'back', why: '', other: false });
    }
    if (!rows.some((q) => q.result === 'left' && (q.why === 'signed-out' || q.why === 'windows'))) x.state = 'back';
    if (stop === 'post') return lose();
    return { ok: true, id, at: x.at, rows, restore: { freq: 'none', systemRestore: 'none' }, saved: true, state: x.state };
  };
  r.pc = pc;
  return r;
}
async function ready() {
  const r = attach(rig());
  await r.call('lowspec:status');
  await read(r, 'before');
  await r.call('lowspec:list');
  return r;
}
// TM Toolset is closed and opened again on the same PC and stick (the PC having restarted).
async function reopen(old) {
  await old.clock.advance(10 * MIN);
  const r = attach(restarted(old), old.pc);
  await r.call('lowspec:status');
  await tick();
  await r.call('lowspec:stopReading');
  return r;
}
// Everything that goes to the page, the saved job record, the customer report and the Syncro note.
async function everything(r) {
  const st = (await r.call('lowspec:status')).data;
  const res = (await r.call('lowspec:result')).data;
  const facts = B.lowSpecFacts(st, res, 0, r.clock.now() + MIN);
  return { st, res, facts, all: JSON.stringify([st, res, facts]) };
}
const setNow = (pc) => Object.keys(pc.set).filter((i) => pc.set[i]).sort();
const NOTHING = /nothing that TM Toolset recorded|No changes made|no changes made|Nothing was changed/;
const UNSURE = /does not know what is changed on this PC|what is changed on this PC is not known|could not confirm which of them are in place/;
const FIGURES = /Done between the two readings|At idle, before and after|Since the before reading|Both readings were fair/;
const GATE_READING = 'TM Toolset does not yet know what its last attempt changed on this PC, so a reading taken now could not be used as a before or an after reading. Press Refresh in Low-spec PC to read this PC again, then take the reading.';

test('FAULT 1: Apply of three settings is made and its answer lost; the person signs out, so the read cannot settle; "Put everything back" answers in full, 2 put back and 1 left: the stick notes 3 made and 1 left from that answer, and nothing says "nothing that TM Toolset recorded" while one setting is still switched off (also after a restart, Refresh and sign-in)', async () => {
  let r = await ready();
  r.pc.stopApply = 'post';
  r.pc.onLost = () => { r.pc.loaded = false; r.env.sameUser = false; };
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects', 'widgets'], restorePoint: false });
  assert.strictEqual(a.ok, false);
  r.pc.onLost = null;
  assert.deepStrictEqual(setNow(r.pc), ['edge-bg', 'effects', 'widgets'], 'all three were switched off');
  let e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply', 'the read could not settle: their setting cannot be read while they are signed out');
  assert.strictEqual(stickOf(r).applied, null);
  const id = e.st.waiting.putBack.id;
  assert.strictEqual(id, r.pc.recs[0].id, '"Put everything back" is offered for the record that Apply made');
  // The button the gate's card names is pressed, and Windows answers in full.
  const pb = await r.call('lowspec:putBack', { recordId: id });
  assert.strictEqual(pb.ok, true, JSON.stringify(pb));
  assert.strictEqual(pb.data.headline, '2 settings put back. 1 left as it is.');
  assert.deepStrictEqual(setNow(r.pc), ['effects'], 'one setting is still switched off');
  const pc = stickOf(r);
  assert.strictEqual(pc.unsure, null, 'that answer is the full account of the lost Apply: the mark comes off');
  assert.deepStrictEqual([pc.applied.record, pc.applied.done, pc.applied.refused, pc.applied.restorePoint, pc.applied.extras.slice().sort()], [id, 3, 0, false, ['edge-bg', 'effects', 'widgets']], 'and the Apply is noted from it: 3 made');
  assert.deepStrictEqual([pc.back.back, pc.back.left, pc.back.still, pc.back.open], [2, 1, 1, true], '2 put back, 1 left, the record still open');
  assert.ok(pc.back.at > pc.applied.at);
  const said = async (when) => {
    e = await everything(r);
    assert.strictEqual(e.st.unsure, null, when);
    assert.doesNotMatch(e.all, NOTHING, when + ': nothing says no change was recorded');
    assert.doesNotMatch(e.all, UNSURE, when);
    assert.strictEqual(e.res.headline, 'The low-spec changes have been put back (1 left as it is), so no before-and-after figures are shown.', when);
    assert.match(e.res.between, /^Done on this PC: 3 low-spec changes made, then put back \(1 left as it is\)\./, when);
    assert.match(e.res.syncroNote, /^Low-spec PC: 3 changes made\. Later put back: 2 put back, 1 left as it is\./, when);
    assert.deepStrictEqual(e.res.report.whatWeDid, ['We switched off 1 thing this computer does not need.'], when + ': the customer is told of the one still switched off');
    assert.deepStrictEqual(e.facts.did, ['We switched off 1 thing this computer does not need.'], when);
    assert.deepStrictEqual([e.res.counts.done, e.st.applied.done, e.st.back.left], [3, 3, 1], when);
    assert.strictEqual(e.st.waiting.putBack.id, id, when + ': put back is still offered for what was left');
    assert.doesNotMatch(JSON.stringify(e.res.report), /Managed by your organisation/, when + ': Edge went back');
  };
  await said('after the put back');
  r = await reopen(r);
  await said('after a restart');
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  await said('after Refresh, still signed out');
  r.pc.loaded = true; r.env.sameUser = true;
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  await said('after Refresh, signed in again');
  // Put back again: theirs goes back too.
  const again = await r.call('lowspec:putBack', { recordId: id });
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.deepStrictEqual(setNow(r.pc), []);
  e = await everything(r);
  assert.strictEqual(e.res.headline, 'The low-spec changes have been put back, so no before-and-after figures are shown.');
  assert.deepStrictEqual(e.res.report.whatWeDid, []);
});

test('FAULT 1, the other ways: one value will not read and Windows refuses it at put back; everything goes back; the Apply had stopped part way (only what it had changed is counted); and all of it across a restart of TM Toolset (the record is known by its time)', async () => {
  // a. One value cannot be read, so the read does not settle; at put back Windows refuses that one.
  let r = await ready();
  r.pc.stopApply = 'post'; r.pc.unread = { widgets: true };
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects', 'widgets'], restorePoint: false });
  let e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply');
  r.pc.refuseBack = { widgets: true };
  let id = e.st.waiting.putBack.id;
  let pb = await r.call('lowspec:putBack', { recordId: id });
  assert.strictEqual(pb.data.headline, '2 settings put back. 1 left as it is.');
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left, pc.back.open], [null, 3, 2, 1, true]);
  e = await everything(r);
  assert.doesNotMatch(e.all, NOTHING);
  assert.match(e.res.syncroNote, /^Low-spec PC: 3 changes made\. Later put back: 2 put back, 1 left as it is\./);
  // b. Everything goes back: "3 made, then put back", not "nothing recorded".
  r = await ready();
  r.pc.stopApply = 'post'; r.pc.unread = { widgets: true };
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects', 'widgets'], restorePoint: false });
  id = (await everything(r)).st.waiting.putBack.id;
  pb = await r.call('lowspec:putBack', { recordId: id });
  assert.strictEqual(pb.data.headline, '3 settings put back.');
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left, pc.back.open], [null, 3, 3, 0, false]);
  e = await everything(r);
  assert.match(e.res.between, /^Done on this PC: 3 low-spec changes made, then put back\./);
  assert.match(e.res.syncroNote, /^Low-spec PC: 3 changes made\. Later put back: all 3 put back\./);
  // c. The Apply was stopped after its first setting: the put back finds one to put back and two already as they were.
  r = await ready();
  r.pc.stopApply = 'mid'; r.pc.unread = { 'edge-bg': true };
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects', 'widgets'], restorePoint: false });
  assert.deepStrictEqual(setNow(r.pc), ['edge-bg']);
  e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply');
  pb = await r.call('lowspec:putBack', { recordId: e.st.waiting.putBack.id });
  assert.strictEqual(pb.data.headline, '1 setting put back.');
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left], [null, 1, 1, 0], 'one change was made, and it is the one counted');
  // d. TM Toolset is closed and opened again before the button is pressed: the record is the one made since the mark.
  r = await ready();
  r.pc.stopApply = 'post';
  r.pc.onLost = () => { r.pc.loaded = false; r.env.sameUser = false; };
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  r.pc.onLost = null;
  r = await reopen(r);
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply', 'still not known after a restart and Refresh: they are signed out');
  pb = await r.call('lowspec:putBack', { recordId: e.st.waiting.putBack.id });
  assert.strictEqual(pb.data.headline, '1 setting put back. 1 left as it is.');
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left, pc.back.open], [null, 2, 1, 1, true]);
  e = await everything(r);
  assert.doesNotMatch(e.all, NOTHING);
  assert.deepStrictEqual(e.res.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
});

test('FAULT 1, the limits of it: a record this PC already held before the lost Apply is not taken for that Apply\u2019s (its put back is not noted as this run\u2019s, and the mark stays until the PC has been read); and an Apply that was noted before keeps its own note when the lost one is put back', async () => {
  // An older record from another visit is on the PC (it was listed before the Apply was asked for).
  let r = attach(rig());
  r.pc.recs.push({ id: 'ls-20261101-090000-0c0c', at: Math.floor(r.clock.now() / 1000) - 50 * 86400, state: 'open', rows: ['feeds'], done: ['feeds'] });
  r.pc.set.feeds = true;
  await r.call('lowspec:status');
  await read(r, 'before');
  await r.call('lowspec:list');
  // The new Apply stops before its record is made, and the list cannot be read afterwards.
  r.pc.stopApply = 'pre';
  r.pc.onLost = () => { r.env.listOk = false; };
  await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  r.pc.onLost = null; r.env.listOk = true;
  let e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply');
  // "Put everything back" is pressed for the old record while the list still cannot be read again.
  r.env.listOk = false;
  const pb = await r.call('lowspec:putBack', { recordId: 'ls-20261101-090000-0c0c' });
  r.env.listOk = true;
  assert.strictEqual(pb.ok, true, JSON.stringify(pb));
  let pc = stickOf(r);
  assert.strictEqual(pc.applied, null, 'the old record is not this run\u2019s Apply');
  assert.strictEqual(pc.unsure.what, 'apply', 'and the lost Apply is still not accounted for');
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  assert.deepStrictEqual([e.st.unsure, stickOf(r).applied], [null, null], 'a whole read with no new record settles it: nothing was changed before the record');
  // Two Applies: the first answered, the second lost; the second's record is put back in full.
  r = await ready();
  const first = await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  await r.clock.advance(5 * MIN);
  await r.call('lowspec:list');
  r.pc.stopApply = 'post'; r.pc.unread = { widgets: true };
  await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false });
  e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply');
  const idB = r.pc.recs[0].id, idA = r.pc.recs[1].id;
  assert.strictEqual(e.st.waiting.putBack.id, idB);
  r.pc.unread = {};
  const pb2 = await r.call('lowspec:putBack', { recordId: idB });
  assert.strictEqual(pb2.data.headline, '1 setting put back.');
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.record, pc.applied.done, pc.back.back, pc.earlier.length, pc.earlier[0].record, pc.earlier[0].done], [null, idB, 1, 1, 1, idA, 1], 'the lost Apply is noted as made and put back; the first keeps its note as not put back');
  e = await everything(r);
  assert.match(e.res.headline, /^The low-spec changes made last have been put back, but 1 earlier change has not been put back/);
  assert.deepStrictEqual(e.res.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
});

test('FAULT 2: while the outcome of an Apply is not known no reading is taken (the gated page\u2019s "Read again" is refused, with what to do); so after Refresh has noted the lost Apply, the before reading is still the one from before it, and the figures are a fair before and after', async () => {
  let r = await ready();
  const before0 = stickOf(r).before.at;
  r.pc.stopApply = 'post';
  r.pc.onLost = () => { r.env.listOk = false; };
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'widgets'], restorePoint: false });
  assert.match(a.error, /cannot tell whether the changes were made/);
  r.pc.onLost = null; r.env.listOk = true;
  r = await reopen(r);
  let e = await everything(r);
  assert.strictEqual(e.st.unsure.what, 'apply');
  assert.ok(e.st.before, 'the gated page shows the before reading, with its "Read again"');
  // "Read again" on the before card, and an after reading: both refused, and nothing is started.
  for (const which of ['before', 'after']) {
    const runs0 = r.seen.runs.length;
    const res = await r.call('lowspec:startReading', { which });
    assert.deepStrictEqual(res, { ok: false, error: GATE_READING }, which);
    assert.strictEqual((await r.call('lowspec:status')).data.reading, null, which + ': no reading is under way');
    assert.ok(!r.seen.runs.slice(runs0).includes('fair'), which + ': Windows was not asked');
  }
  await r.clock.advance(15 * MIN);
  await tick();
  assert.strictEqual(stickOf(r).before.at, before0, 'the before reading is the one taken before the Apply');
  // Refresh reads the PC: the lost Apply is noted, dated after that reading.
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.before.at], [null, 2, before0]);
  assert.ok(pc.applied.at > pc.before.at, 'the changes were made after the before reading');
  // Restart, after reading: a fair before and after, of changes made between the two.
  r = await reopen(r);
  await read(r, 'after');
  e = await everything(r);
  assert.strictEqual(e.res.fair, true);
  assert.match(e.res.between, /^Done between the two readings: 2 low-spec changes\./);
  pc = stickOf(r);
  assert.ok(pc.before.at < pc.applied.at && pc.applied.at < pc.after.at, 'before reading, then the changes, then the after reading');
});

test('FAULT 2, belt and braces: a stick that holds a "before" reading newer than the mark of the lost Apply loses it when that Apply is noted (by Refresh, or by a put back that answers in full); a reading that ends while the mark is up is not kept; and nothing starts by itself while the mark is up', async () => {
  for (const how of ['refresh', 'putback']) {
    let r = await ready();
    r.pc.stopApply = 'post';
    r.pc.onLost = () => { r.env.listOk = false; };
    await r.call('lowspec:apply', { ids: ['edge-bg', 'widgets'], restorePoint: false });
    r.pc.onLost = null; r.env.listOk = true;
    // The stick as a version without the refusal would have left it: a "before" reading taken after the mark.
    const file = path.join(r.dir, FILE);
    const db = JSON.parse(fs.readFileSync(file, 'utf8'));
    const mark = db.pcs['pc-one'].unsure.at;
    db.pcs['pc-one'].before.at = mark + 20 * MIN;
    fs.writeFileSync(file, JSON.stringify(db));
    r = await reopen(r);
    if (how === 'putback') {
      // (the list is read, and the record cannot be: the mark stays; then put back answers in full)
      r.pc.recs[0].busy = true;
      assert.strictEqual((await r.call('lowspec:list')).ok, true);
      assert.strictEqual((await r.call('lowspec:status')).data.unsure.what, 'apply');
      r.pc.recs[0].busy = false;
      const pb = await r.call('lowspec:putBack', { recordId: r.pc.recs[0].id });
      assert.strictEqual(pb.ok, true, JSON.stringify(pb));
    } else {
      assert.strictEqual((await r.call('lowspec:list')).ok, true);
    }
    const pc = stickOf(r);
    assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.before, pc.after], [null, 2, null, null], how + ': the Apply is noted, and the reading taken after it is not kept as a before reading');
    const e = await everything(r);
    assert.doesNotMatch(e.all, FIGURES, how);
    assert.deepStrictEqual([e.res.fair, e.res.rows], [false, []], how);
  }
  // Nothing starts by itself after a restart while the mark is up (a before reading had said "restart first").
  let r = await ready();
  r.pc.stopApply = 'post';
  r.pc.onLost = () => { r.env.listOk = false; };
  await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  r.pc.onLost = null; r.env.listOk = true;
  const file = path.join(r.dir, FILE);
  const db = JSON.parse(fs.readFileSync(file, 'utf8'));
  db.pcs['pc-one'].wantBefore = r.clock.now();
  fs.writeFileSync(file, JSON.stringify(db));
  await r.clock.advance(10 * MIN);
  r = attach(restarted(r), r.pc);
  await r.call('lowspec:status');
  await tick();
  const st = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual([st.unsure.what, st.reading], ['apply', null], 'no reading was started by itself');
  assert.ok(!r.seen.runs.includes('fair'));
});

test('while the call itself is under way the result, and with it the customer report and the Syncro note, already say "not known": a report made in those minutes carries no count from before the call', async () => {
  const r = await ready();
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  await r.clock.advance(5 * MIN);
  let e = await everything(r);
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made\./);
  // The put back is running: Edge is already back, see-through windows is not, and no answer yet.
  let release;
  const held = new Promise((f) => { release = f; });
  const answer = r.env.putback;
  r.env.putback = async (id, t) => { r.pc.set['edge-bg'] = false; await held; return answer(id, t); };
  const pressed = r.call('lowspec:putBack', { recordId: r.pc.recs[0].id });
  await until(() => r.seen.runs.includes('putback'));
  await tick();
  assert.strictEqual(stickOf(r).unsure.what, 'putback');
  const st = (await r.call('lowspec:status')).data;
  const res = (await r.call('lowspec:result')).data;
  assert.strictEqual(st.busy, 'putback', 'the page is showing the call');
  assert.strictEqual(res.unsure, true, 'the result does not wait for the call to end');
  assert.doesNotMatch(JSON.stringify(res), /2 changes made|switched off 2|Managed by your organisation/);
  assert.match(res.syncroNote, /^Low-spec PC: what is changed on this PC is not known\./);
  const facts = B.lowSpecFacts(st, res, 0, r.clock.now() + MIN);
  assert.doesNotMatch(JSON.stringify(facts), /2 changes made|switched off 2|Managed by your organisation/, 'nor does what the report takes');
  release();
  const pb = await pressed;
  assert.strictEqual(pb.ok, true, JSON.stringify(pb));
  e = await everything(r);
  assert.deepStrictEqual([e.st.unsure, e.res.unsure], [null, undefined], 'the full answer: known again');
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made\. Later put back: 1 put back, 1 already back as it was\./);
});

test('a record file that is not in question does not stop a read from settling: an old damaged file in the undo folder, after a put back that never answered, and after an Apply that never answered in the same run of TM Toolset', async () => {
  const OLD = { folder: 'ok', unread: [{ id: 'ls-20250101-090000-dead', why: 'damaged' }], more: false };
  // After a put back.
  let r = await ready();
  r.env.store = OLD;
  await r.call('lowspec:list');
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  await r.clock.advance(5 * MIN);
  r.pc.stopBack = 'mid';
  const pb = await r.call('lowspec:putBack', { recordId: r.pc.recs[0].id });
  assert.strictEqual(pb.ok, false);
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left], [null, 2, 1, 1], 'the record the stick notes was read: 1 put back, 1 left');
  // After an Apply: the damaged file was there before, so it is not that Apply's record.
  r = await ready();
  r.env.store = OLD;
  await r.call('lowspec:list');
  r.pc.stopApply = 'post';
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done], [null, 2]);
  // But a file that would not read and was NOT there before may be that Apply's: nothing is settled past it.
  r = await ready();
  r.pc.stopApply = 'rec';
  r.pc.onLost = () => { r.pc.recs[0].hidden = true; r.env.store = { folder: 'ok', unread: [{ id: r.pc.recs[0].id, why: 'busy' }], more: false }; };
  await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  assert.strictEqual(stickOf(r).unsure.what, 'apply');
  assert.strictEqual((await r.call('lowspec:status')).data.unsure.what, 'apply');
});

test('a row the record keeps for another reason than a change made (an empty key that would not go) is not counted as "made" when the counts are rebuilt from the record', async () => {
  const r = await ready();
  r.pc.keyOnly = { widgets: true };
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects', 'widgets'], restorePoint: false });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  assert.deepStrictEqual([stickOf(r).applied.done, stickOf(r).applied.refused], [2, 1]);
  await r.clock.advance(5 * MIN);
  // The put back never answers (nothing went back); the record is read: three rows, two of them changes.
  r.pc.stopBack = 'pre';
  await r.call('lowspec:putBack', { recordId: r.pc.recs[0].id });
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back], [null, 2, null], '2 made, as the record says: not 3');
  // Again, and this time one goes back before the script is stopped.
  r.pc.stopBack = 'mid';
  await r.call('lowspec:putBack', { recordId: r.pc.recs[0].id });
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left], [null, 2, 1, 1]);
  const e = await everything(r);
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made, 1 could not be made\. Later put back: 1 put back, 1 left as it is\./);
});

test('the real script\u2019s check says of each row whether the record notes it as a change made (done), beside whether it reads as set', { skip: process.env.TM_TEST_PWSH ? false : 'TM_TEST_PWSH is not set' }, () => {
  const src = fs.readFileSync(path.join(LS, 'lowspec.ps1'), 'utf8');
  assert.match(src, /\$ref\.done = \[bool\]\(\$r\.ok -eq \$true\)/);
  // (the sweep's own check answers, made by the real Invoke-LsCheck, carry it: see sweep-seq)
});

test('the "no more changes" card follows the PC: once Refresh has found the earlier change\u2019s undo record gone, the card no longer says to press "Put everything back" for it', async () => {
  const r = await ready();
  await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  await r.clock.advance(5 * MIN);
  r.pc.loaded = false;
  const pb = await r.call('lowspec:putBack', { recordId: r.pc.recs[0].id });
  assert.strictEqual(pb.data.headline, '1 setting put back. 1 left as it is.');
  r.pc.loaded = true;
  await r.clock.advance(5 * MIN);
  const none = await r.call('lowspec:apply', { ids: [], restorePoint: false });
  assert.strictEqual(none.ok, true, JSON.stringify(none));
  assert.match(none.data.line, /press \u201cPut everything back\u201d again to undo it\.$/);
  let st = (await r.call('lowspec:status')).data;
  assert.strictEqual(st.applyResult.line, none.data.line, 'as long as the PC says the same, the card stands');
  // The undo folder is removed; Refresh reads that.
  r.pc.recs = [];
  r.env.store = { folder: 'none', unread: [], more: false };
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  st = (await r.call('lowspec:status')).data;
  assert.doesNotMatch(st.applyResult.line, /press \u201cPut everything back\u201d again/);
  assert.match(st.applyResult.line, /can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo it/);
  assert.strictEqual(st.applyResult.line, st.applied.line, 'the card says what the status line says now');
  assert.strictEqual(st.applyResult.mark, 'warn');
});

test('the table (round six, second set): a reading asked for while the outcome is not known is refused in words the table holds; figures need a before reading taken while TM Toolset knew what was changed, and changes made after it; and with a setting of this run still switched off, "nothing that TM Toolset recorded" is never said', () => {
  const needsOf = (text) => TABLE.SAID.filter((row) => new RegExp(row.re.source, row.re.flags.replace('g', '')).test(text)).map((row) => row.needs);
  assert.ok(needsOf(GATE_READING).some((n) => n.includes('unsure')));
  for (const n of needsOf(GATE_READING)) assert.ok(!n.includes('sure'));
  assert.match(TABLE.FACTS['figures.known'].text, /before reading.*while main knew what was changed/);
  assert.match(TABLE.FACTS['between.made'].text, /made after the before reading/);
  for (const text of ['Done between the two readings: 2 low-spec changes.', 'At idle, before and after: memory in use 3.2 GB to 3.2 GB; start-up programs 11 to 11; disk busy 38% to 38%.', 'Since the before reading: about the same.', 'Both readings were fair, and no gap was bigger than you get from reading the same PC twice.']) {
    const got = needsOf(text);
    assert.ok(got.some((n) => n.includes('figures.known')), 'needs a before reading taken while known: ' + text);
    assert.ok(got.every((n) => !n.includes('figures.known') || n.includes('sure')), text);
  }
  assert.ok(needsOf('Done between the two readings: 2 low-spec changes.').some((n) => n.includes('between.made')));
  const names = TABLE.MUST.map((m) => m.name);
  assert.ok(names.some((n) => /a setting an Apply of this run changed is still changed.*nothing that TM Toolset recorded/.test(n)));
  assert.ok(names.some((n) => /before reading was taken while TM Toolset did not know what was changed.*no before-and-after figure/.test(n)));
  // The rules hold on the facts they name.
  const never = TABLE.MUST.find((m) => /a setting an Apply of this run changed is still changed.*nothing that TM Toolset recorded/.test(m.name));
  assert.strictEqual(never.when({ seq: true, sure: true, inPlace: { truth: 1 } }), true);
  assert.strictEqual(never.when({ seq: true, sure: false, inPlace: { truth: 1 } }), false, 'while the outcome is not known the gate\u2019s own rules hold instead');
  assert.strictEqual(never.when({ seq: true, sure: true, inPlace: { truth: 0 } }), false);
  assert.match('Done on this PC: nothing that TM Toolset recorded.', never.never);
});
