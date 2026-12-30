'use strict';
// Low-spec PC: the gate (round six).
// After ANY call that may have changed the PC and whose outcome main did not
// receive in full (an Apply or a put back: no answer, an error, a reply that
// fails its own checks, the app closed mid-call), main does not know the PC's
// state. From that moment until the PC has been READ again in full (the record
// list, and the record itself through the script), nothing may state a count,
// a per-setting line, "made", "put back" or "nothing was changed": not the
// page, the result, the stick's notes, the customer report, the Syncro note or
// the job step note. One mark on the stick (a word and a time) holds it.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { ROOT, LS } = require('./helpers');
const { rig, read, restarted, MIN, REC } = require('./ipc-rig');
const { cleanEntry } = require(path.join(LS, 'store'));
const TABLE = require('./said-table');
global.window = global.window || {};
const B = require(path.join(ROOT, 'src', 'renderer', 'report-build.js'));
const D = require(path.join(ROOT, 'src', 'renderer', 'jobs-data.js'));
const JS = require(path.join(ROOT, 'src', 'main', 'jobs-store.js'));

const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((f) => setImmediate(f)); };
// (waits in real time for something main does through the disk: up to ten seconds)
const until = async (cond) => { for (let i = 0; i < 2000 && !cond(); i++) await new Promise((f) => setTimeout(f, 5)); };
const stickOf = (r) => JSON.parse(r.file()).pcs['pc-one'];
// The record's two settings, as the script's check mode reads them now.
const rowsNow = (edge, effects) => [
  { kind: 'fixed', id: 'edge-bg', scope: 'machine', set: edge, part: false, read: true, running: false },
  { kind: 'fixed', id: 'effects', scope: 'user', set: effects, part: false, read: true, running: null },
];
const checkAs = (r, edge, effects, loaded) => { r.env.checkRaw = (id) => ({ ok: true, id, state: 'open', rows: rowsNow(edge, effects), loaded, sameUser: loaded }); };
// A made-up PC with a before reading taken and the list read.
async function ready() {
  const r = rig();
  await r.call('lowspec:status');
  await read(r, 'before');
  await r.call('lowspec:list');
  return r;
}
// ... and Microsoft Edge and see-through windows switched off (the Apply answered in full).
async function applied() {
  const r = await ready();
  const res = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  checkAs(r, true, true, true);
  await r.clock.advance(5 * MIN);
  return r;
}
// Everything that goes to the page, the saved job record, the customer report and the Syncro note.
async function everything(r) {
  const st = (await r.call('lowspec:status')).data;
  const res = (await r.call('lowspec:result')).data;
  const facts = B.lowSpecFacts(st, res, 0, r.clock.now() + MIN);
  return { st, res, facts, all: JSON.stringify([st, res, facts]) };
}
const COUNTS = /\d+ changes? made|switched off \d+|Managed by your organisation|\d+ settings? put back|\d+ put back|have been put back|Nothing was changed|\d+ left as/;
const HEAD = 'TM Toolset does not know what is changed on this PC.';
const lineOf = (what) => 'It did not get Windows\u2019 full answer when the changes were being ' + (what === 'apply' ? 'made' : 'put back') + ', and has not read this PC in full since. In Low-spec PC, press Refresh to read this PC again. If \u201cPut everything back\u201d is offered, press it ' + (what === 'apply' ? 'to undo what was changed.' : 'again to finish.');
const noteOf = (what) => 'Low-spec PC: what is changed on this PC is not known. TM Toolset did not get Windows\u2019 full answer when the changes were being ' + (what === 'apply' ? 'made' : 'put back') + ', and has not read the PC in full since. Read it again in Low-spec PC (Refresh) before relying on this job\u2019s notes.';
const CUSTOMER = 'We may have changed some settings on this computer to help it run better. Our tool could not confirm which of them are in place when this report was made, so no figures are shown.';
// Every place is gated: nothing states a count or a setting; each says the outcome is not known.
async function gatedEverywhere(r, what, when) {
  const e = await everything(r);
  assert.deepStrictEqual(Object.keys(e.st.unsure).sort(), ['at', 'what'], when);
  assert.strictEqual(e.st.unsure.what, what, when);
  assert.deepStrictEqual([e.st.applied, e.st.after, e.st.back, e.st.backResult, e.st.effects], [null, null, null, null, null], when + ': the page holds no note of an Apply, an after reading or a put back');
  assert.deepStrictEqual([e.st.stage, e.st.applyResult.headline, e.st.applyResult.line, e.st.applyResult.mark], ['changes', HEAD, lineOf(what), 'warn'], when + ': the page');
  assert.deepStrictEqual([e.st.applyResult.changed, e.st.applyResult.notChanged, e.st.applyResult.already], [[], [], []], when);
  assert.deepStrictEqual([e.res.unsure, e.res.fair, e.res.headline, e.res.sub], [true, false, HEAD + ' No before-and-after figures are shown.', lineOf(what)], when + ': the result');
  assert.deepStrictEqual([e.res.rows, e.res.columns, e.res.between], [[], null, 'Done on this PC: not known until TM Toolset has read this PC again.'], when + ': no figures');
  assert.deepStrictEqual(e.res.counts, { done: 0, refused: 0, startup: 0, extras: 0, earlier: 0, earlierLost: 0 }, when + ': the saved job record gets no counts');
  assert.strictEqual(e.res.syncroNote, noteOf(what), when + ': the Syncro note');
  assert.deepStrictEqual(e.res.report.whatWeDid, [CUSTOMER], when + ': the customer report');
  assert.deepStrictEqual(e.res.report.rows, [], when);
  assert.deepStrictEqual([e.facts.did, e.facts.rows, e.facts.syncroNote], [[CUSTOMER], [], noteOf(what)], when + ': what the report builder takes');
  assert.doesNotMatch(e.all, COUNTS, when + ': no count, setting, "made" or "put back" anywhere');
  return e;
}

test('THE FAULT OF ROUND FIVE: Edge and see-through windows switched off, the person signs out, put back never answers (Edge went back, theirs did not): until the PC is read in full nothing says "2 things", the Edge line or "2 changes made"; a restart keeps it so; Refresh once they are signed in rebuilds the counts from the record; put back again finishes', async () => {
  let r = await applied();
  let e = await everything(r);
  assert.deepStrictEqual(e.res.report.whatWeDid, ['We switched off 2 things this computer does not need.', 'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.']);
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made\./);
  assert.strictEqual(e.st.unsure, null);
  // The person signs out; the script puts Edge back, leaves theirs, and main never hears.
  checkAs(r, false, false, false);
  r.env.sameUser = false;
  let marked = null;
  r.env.putback = () => { marked = stickOf(r).unsure; throw new Error('timed out'); };
  const pb = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(pb.ok, false);
  assert.match(pb.error, /^TM Toolset did not hear back from Windows, so some of the settings may have been put back and some not\./);
  // The mark was on the stick BEFORE the script was asked: one word and a time, nothing else.
  assert.deepStrictEqual([Object.keys(marked).sort(), marked.what, Number.isInteger(marked.at)], [['at', 'what'], 'putback', true]);
  assert.deepStrictEqual(stickOf(r).unsure, marked, 'and it is still there: the record was listed, but their setting could not be read');
  e = await gatedEverywhere(r, 'putback', 'after the put back that never answered');
  assert.strictEqual(e.st.waiting.putBack.id, REC, '"Put everything back" is still offered');
  assert.strictEqual(e.res.putBack.id, REC);
  // A new Apply is refused until the PC has been read: main will not change more on top of what it does not know.
  const runs0 = r.seen.runs.length;
  const more = await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false });
  assert.deepStrictEqual(more, { ok: false, error: 'TM Toolset does not yet know what its last attempt changed on this PC, so it will not change anything more. Press Refresh to read this PC again, then choose again.' });
  assert.ok(!r.seen.runs.slice(runs0).includes('apply'), 'the script was not asked');
  // Refresh while they are still signed out: their setting cannot be read, so nothing is settled.
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  await gatedEverywhere(r, 'putback', 'after Refresh with the person still signed out');
  // TM Toolset is closed and opened again: the mark is on the stick.
  await r.clock.advance(10 * MIN);
  r = restarted(r);
  await r.call('lowspec:status');
  await tick();
  await r.call('lowspec:stopReading');
  await gatedEverywhere(r, 'putback', 'after a restart');
  // They sign in again; Refresh reads the record through the script: Edge is back, theirs is still set.
  checkAs(r, false, true, true);
  r.env.sameUser = true;
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  assert.strictEqual(e.st.unsure, null, 'the read settled it');
  assert.strictEqual(stickOf(r).unsure, null);
  // The stick's counts are rebuilt from what the record on the PC says: 2 made, 1 put back, 1 left.
  const pc = stickOf(r);
  assert.deepStrictEqual([pc.applied.record, pc.applied.done, pc.back.back, pc.back.left, pc.back.open], [REC, 2, 1, 1, true]);
  assert.strictEqual(e.res.unsure, undefined);
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made\. Later put back: 1 put back, 1 left as it is\./);
  assert.doesNotMatch(e.all, /does not know what is changed|is not known\. TM Toolset did not get|could not confirm which/, 'nothing still says "not known"');
  assert.doesNotMatch(JSON.stringify(e.res.report), /2 things|Managed by your organisation/, 'the customer is not told of 2 things, or of the Edge setting that went back');
  // Put back again: this time Windows answers in full.
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 3600, state: 'back', saved: true, restore: { freq: 'none', systemRestore: 'none' }, rows: [
    { kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'already', why: '' },
    { kind: 'fixed', id: 'effects', scope: 'user', result: 'back', why: '' },
  ] });
  const again = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  e = await everything(r);
  assert.strictEqual(e.st.unsure, null);
  assert.match(e.res.headline, /^The low-spec changes have been put back, so no before-and-after figures are shown\./);
});

test('an unanswered put back is settled at once where the record can be read: the counts come from the record (made, put back, left), not from memory; where the record now says it is put back, that is noted without counts', async () => {
  // 1. The script was stopped part way: Edge went back, see-through windows did not; everyone is signed in.
  let r = await applied();
  checkAs(r, false, true, true);
  r.env.putback = () => { throw new Error('timed out'); };
  let pb = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(pb.ok, false);
  assert.deepStrictEqual(r.seen.runs.slice(-3), ['putback', 'list', 'check'], 'the PC is read again at once: the list, then the record itself');
  let e = await everything(r);
  assert.strictEqual(e.st.unsure, null);
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.done, pc.back.back, pc.back.left, pc.back.open], [null, 2, 1, 1, true]);
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made\. Later put back: 1 put back, 1 left as it is\./);
  assert.deepStrictEqual(e.res.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
  // 2. The script finished (the record says it is put back) and its answer was lost.
  r = await applied();
  r.env.putback = () => { r.env.records = r.env.records.map((x) => Object.assign({}, x, { state: 'back' })); throw new Error('timed out'); };
  pb = await r.call('lowspec:putBack', { recordId: REC });
  assert.match(pb.error, /but the undo record on this PC now says it has been put back\./);
  e = await everything(r);
  pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.back.open, pc.back.unsure, pc.back.back, pc.back.left], [null, false, true, 0, 0]);
  assert.strictEqual(e.st.unsure, null);
  assert.doesNotMatch(e.res.syncroNote, /\d+ put back/, 'how many went back is not claimed');
  // 3. The list could not be read at all: nothing is settled, and everything says so.
  r = await applied();
  r.env.putback = () => { r.env.listOk = false; throw new Error('timed out'); };
  pb = await r.call('lowspec:putBack', { recordId: REC });
  assert.match(pb.error, /so it cannot tell whether the settings were put back\./);
  await gatedEverywhere(r, 'putback', 'the list would not read');
});

test('an Apply that never answers leaves the mark too: nothing says "nothing was changed" or a count until the PC is read; a readable record settles it at once, and the count is what the record reads as set (1 of 2, stopped part way)', async () => {
  // 1. Stopped part way: the record is on the PC, Edge is set, see-through windows is not.
  let r = await ready();
  checkAs(r, true, false, true);
  r.env.applyNoAnswer = 'record';
  let marked = null;
  r.env.onApply = () => { marked = stickOf(r).unsure; };
  let res = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /^TM Toolset did not hear back from Windows, so some of the changes may have been made\. The undo record is on this PC\./);
  assert.deepStrictEqual([Object.keys(marked).sort(), marked.what], [['at', 'what'], 'apply'], 'the mark was on the stick before the script was asked');
  assert.deepStrictEqual(r.seen.runs.slice(-3), ['apply', 'list', 'check']);
  let e = await everything(r);
  assert.strictEqual(e.st.unsure, null, 'the list and the record were read: settled');
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.unsure, pc.applied.record, pc.applied.done, pc.applied.refused, pc.applied.restorePoint], [null, REC, 1, 0, false], 'the stick notes the change the record reads as made: 1, not the 2 that were chosen');
  assert.match(e.res.syncroNote, /^Low-spec PC: 1 change made\./);
  assert.deepStrictEqual(e.res.report.whatWeDid.slice(0, 1), ['We switched off 1 thing this computer does not need.']);
  assert.strictEqual(e.st.waiting.putBack.id, REC);
  // 2. The record is there and cannot be read just now: the gate stays up, across a restart, until Refresh reads it.
  r = await ready();
  r.env.applyNoAnswer = 'record';
  r.env.checkRaw = { ok: false, error: 'record', why: 'busy' };
  res = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(res.ok, false);
  r.env.applyNoAnswer = '';
  e = await gatedEverywhere(r, 'apply', 'the new record would not read');
  assert.strictEqual(e.st.waiting.putBack.id, REC, 'the record the PC lists is offered for put back');
  assert.strictEqual(stickOf(r).applied, null, 'no Apply is noted from memory');
  await r.clock.advance(10 * MIN);
  r = restarted(r);
  await r.call('lowspec:status');
  await tick();
  await r.call('lowspec:stopReading');
  await gatedEverywhere(r, 'apply', 'after a restart');
  checkAs(r, true, true, true);
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  assert.deepStrictEqual([e.st.unsure, stickOf(r).unsure, stickOf(r).applied.record, stickOf(r).applied.done], [null, null, REC, 2]);
  assert.match(e.res.syncroNote, /^Low-spec PC: 2 changes made\./);
  // 3. Nothing could be read afterwards (the list failed): the mark stays.
  r = await ready();
  r.env.applyNoAnswer = 'blind';
  res = await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  assert.match(res.error, /cannot tell whether the changes were made/);
  r.env.applyNoAnswer = ''; r.env.listOk = true;
  await gatedEverywhere(r, 'apply', 'the list would not read');
  // ... and with no new record on the PC, a whole read of the list settles it: nothing is written before the record is saved.
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  assert.deepStrictEqual([e.st.unsure, stickOf(r).unsure, stickOf(r).applied], [null, null, null]);
});

test('TM Toolset closed while the script runs (Apply, then put back): the mark is already on the stick, so the next run of the app says "not known" until Refresh has read the PC', async () => {
  // The Apply's call never comes back.
  let r = await ready();
  r.env.applyRaw = () => new Promise(() => {});
  r.env.onApply = (plan, t) => { r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 2 }]; };
  r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  await until(() => r.seen.runs.includes('apply'));
  assert.ok(r.seen.runs.includes('apply'), 'the script was asked');
  assert.strictEqual(stickOf(r).unsure.what, 'apply', 'the mark is on the stick while the script runs');
  await r.clock.advance(3 * MIN);
  r = restarted(r, { applyRaw: null, onApply: null });
  await r.call('lowspec:status');
  await tick();
  await r.call('lowspec:stopReading');
  let e = await gatedEverywhere(r, 'apply', 'the app opened again after the Apply');
  assert.strictEqual(e.st.waiting.putBack, null, 'nothing has been read of this PC yet');
  checkAs(r, true, true, true);
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  assert.deepStrictEqual([e.st.unsure, stickOf(r).unsure, stickOf(r).applied.record, stickOf(r).applied.done], [null, null, REC, 2], 'the record made since the mark is that Apply');
  assert.strictEqual(e.st.waiting.putBack.id, REC);
  // The put back's call never comes back either.
  await r.clock.advance(5 * MIN);
  r.env.putback = () => new Promise(() => {});
  const n0 = r.seen.runs.length;
  r.call('lowspec:putBack', { recordId: REC });
  await until(() => r.seen.runs.slice(n0).includes('putback'));
  assert.strictEqual(stickOf(r).unsure.what, 'putback');
  r = restarted(r, { putback: null });
  await r.call('lowspec:status');
  await tick();
  await r.call('lowspec:stopReading');
  e = await gatedEverywhere(r, 'putback', 'the app opened again after the put back');
  assert.strictEqual(e.st.waiting.putBack.id, REC, 'the record the stick notes is still offered');
  checkAs(r, false, false, true);
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  e = await everything(r);
  const pc = stickOf(r);
  assert.deepStrictEqual([e.st.unsure, pc.unsure, pc.applied.done, pc.back.back, pc.back.left], [null, null, 2, 2, 0]);
});

test('a reply that fails its own checks (settings reported as changed, and no undo record named) is not believed: no count is taken from it', async () => {
  const r = await ready();
  r.env.applyRaw = () => ({ ok: true, record: null, rows: [{ id: 'edge-bg', result: 'done', why: '' }], restore: { asked: false, made: false, switchedOn: false, wasOn: null, error: '' }, stopped: '' });
  const res = await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  assert.strictEqual(res.ok, false, JSON.stringify(res));
  assert.match(res.error, /^The changes stopped with an error\./);
  assert.strictEqual(stickOf(r).applied, null, 'nothing is noted as made');
  const e = await everything(r);
  assert.doesNotMatch(e.all, /1 change made|switched off 1/);
});

test('the script\u2019s own refusal before anything is written is a full answer: the mark comes off, and an Apply that answers in full leaves none', async () => {
  let r = await applied();
  assert.strictEqual(stickOf(r).unsure, null, 'a full answer leaves no mark');
  r.env.putback = { ok: false, error: 'record', why: 'busy' };
  const pb = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(pb.ok, false);
  assert.strictEqual(stickOf(r).unsure, null);
  assert.strictEqual((await r.call('lowspec:status')).data.unsure, null);
  r = await ready();
  r.env.applyRaw = () => ({ ok: false, error: 'plan' });
  const res = await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(stickOf(r).unsure, null);
});

test('the mark on the stick is one word and a time: nothing else is kept, and anything else is dropped', () => {
  const e = (unsure) => cleanEntry({ unsure }).unsure;
  assert.deepStrictEqual(e({ what: 'putback', at: 1798538400000, record: REC, user: 'Alex Rowan', pc: 'DESKTOP-7Q2K', rows: ['edge-bg'] }), { what: 'putback', at: 1798538400000 });
  assert.deepStrictEqual(e({ what: 'apply', at: 1798538400000 }), { what: 'apply', at: 1798538400000 });
  for (const bad of [null, 'apply', { what: 'other', at: 1798538400000 }, { what: 'apply' }, { what: 'apply', at: 'now' }, { what: 'apply; rm', at: 1798538400000 }]) assert.strictEqual(e(bad), null, JSON.stringify(bad));
  assert.strictEqual(cleanEntry({}).unsure, null);
});

test('the customer report and the job step note go through the gate too: a result from before the lost call is not used, and the note says to press Refresh', async () => {
  const r = await applied();
  const before = await everything(r);
  assert.match(before.facts.did[0], /^We switched off 2 things/);
  r.env.checkRaw = { ok: false, error: 'record', why: 'busy' };
  r.env.putback = () => { throw new Error('timed out'); };
  await r.call('lowspec:putBack', { recordId: REC });
  const st = (await r.call('lowspec:status')).data;
  assert.strictEqual(st.unsure.what, 'putback');
  // The page still holds the result it fetched before the put back: the report takes nothing from it.
  const stale = B.lowSpecFacts(st, before.res, 0, r.clock.now() + MIN);
  assert.doesNotMatch(JSON.stringify(stale), COUNTS);
  assert.deepStrictEqual([stale.did, stale.rows, stale.syncroNote], [[], [], '']);
  // The step note the job keeps: the same words in the page's list and in main's.
  const NOTE = 'Outcome not known, press Refresh';
  assert.strictEqual(D.cleanNote(NOTE), NOTE);
  assert.strictEqual(JS.cleanNote(NOTE), NOTE);
  const ui = require('node:fs').readFileSync(path.join(ROOT, 'src', 'renderer', 'jobs-ui.js'), 'utf8');
  assert.match(ui, /ls\.unsure && typeof ls\.unsure === 'object' \? \{ note: 'Outcome not known, press Refresh', kind: 'warn' \}/, 'the job step takes that note while the gate is up, before any count');
});

test('item 2: "no changes chosen" after a put back that left one change keeps the note of that change (it was wiped), and item 4: the card does not say "Nothing was changed." in front of it', async () => {
  const r = await applied();
  r.env.putback = (id, t) => ({ ok: true, id, at: Math.floor(t / 1000) - 3600, state: 'open', saved: true, restore: { freq: 'none', systemRestore: 'none' }, rows: [
    { kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'back', why: '', other: false },
    { kind: 'fixed', id: 'effects', scope: 'user', result: 'left', why: 'signed-out' },
  ] });
  const pb = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(pb.ok, true, JSON.stringify(pb));
  assert.deepStrictEqual([stickOf(r).back.left, stickOf(r).earlier.length], [1, 0]);
  await r.clock.advance(5 * MIN);
  const none = await r.call('lowspec:apply', { ids: [], restorePoint: false });
  assert.strictEqual(none.ok, true, JSON.stringify(none));
  const pc = stickOf(r);
  assert.deepStrictEqual([pc.earlier.length, pc.earlier[0].record, pc.earlier[0].done, pc.earlier[0].of], [1, REC, 1, 2], 'the change that was left is still noted');
  const e = await everything(r);
  assert.deepStrictEqual([e.res.counts.done, e.res.counts.earlier], [0, 1]);
  assert.match(e.res.syncroNote, /1 earlier change not put back/);
  assert.deepStrictEqual(e.res.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
  assert.strictEqual(e.st.waiting.putBack.id, REC, 'and put back is still offered for it');
  const said = [none.data.line, e.st.applyResult && e.st.applyResult.line, e.st.applied && e.st.applied.line].filter(Boolean).join(' | ');
  assert.doesNotMatch(said, /Nothing was changed\./);
  assert.match(none.data.line, /^No more changes were chosen this time\. The after reading will show what the rest of the work did\. The undo record for the 1 change left of the 2 TM Toolset made on this PC at \d\d:\d\d on 29 Dec 2026 is on this PC, and it has not been put back: press \u201cPut everything back\u201d again to undo it\.$/);
});

test('item 4: the Syncro note never says "0 left as they are": with nothing left it says how many went back, and how many were already back', () => {
  const { buildResult } = require(path.join(LS, 'result'));
  const H = require('./pivot-helpers');
  const note = (made, back, left) => H.engineResult({ applied: H.applied({ done: made }), back: { at: H.T0 + 90 * MIN, back, left, open: left > 0 } }).syncroNote;
  assert.ok(typeof buildResult === 'function');
  assert.match(note(2, 1, 0), /Later put back: 1 put back, 1 already back as it was\./);
  assert.match(note(2, 2, 0), /Later put back: all 2 put back\./);
  assert.match(note(1, 1, 0), /Later put back: 1 put back\./);
  assert.match(note(5, 3, 1), /Later put back: 3 put back, 1 already back as it was, 1 left as it is\./);
  for (const n of [note(2, 1, 0), note(2, 2, 0), note(1, 1, 0), note(3, 1, 2)]) assert.doesNotMatch(n, /\b0 left|\b0 already/);
});

test('the table: every count, per-setting line, "made", "put back" and "nothing was changed" needs "main received the full answer, or has read the PC since"; the "not known" sentences need the opposite', () => {
  assert.match(TABLE.FACTS.sure.text, /received the full answer.*or has read the PC in full since/);
  const needsOf = (text) => TABLE.SAID.filter((row) => new RegExp(row.re.source, row.re.flags.replace('g', '')).test(text)).map((row) => row.needs);
  const facts = [
    'We switched off 2 things this computer does not need.',
    'Earlier in this visit we switched off 1 other thing this computer does not need.',
    'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.',
    'Low-spec PC: 2 changes made.',
    '2 changes made.',
    '0 changes made.',
    'None of the chosen changes were made.',
    '2 settings put back. 1 left as it is.',
    'Later put back: 1 put back, 1 left as it is.',
    'The low-spec changes have been put back, so no before-and-after figures are shown.',
    '2 low-spec changes made, then put back',
    '1 earlier change not put back.',
    'That undo record has already been put back, so nothing was changed. Anything switched since then is the customer\u2019s own choice. Press Refresh to see how things are now.',
    'The undo record is saved on this PC.',
    'Done on this PC: 2 low-spec changes',
  ];
  for (const text of facts) {
    const got = needsOf(text);
    assert.ok(got.length > 0, 'the table holds: ' + text);
    for (const needs of got) assert.ok(needs.includes('sure'), 'needs "sure": ' + text);
  }
  for (const text of [HEAD, HEAD + ' No before-and-after figures are shown.', lineOf('apply'), lineOf('putback'), noteOf('apply'), noteOf('putback'), CUSTOMER, 'Done on this PC: not known until TM Toolset has read this PC again.',
    'TM Toolset does not yet know what its last attempt changed on this PC, so it will not change anything more. Press Refresh to read this PC again, then choose again.']) {
    const got = needsOf(text);
    assert.ok(got.length > 0, 'the table holds: ' + text);
    assert.ok(got.some((needs) => needs.includes('unsure')), 'needs "unsure": ' + text);
    for (const needs of got) assert.ok(!needs.includes('sure'), 'not held to "sure": ' + text);
  }
  // Nothing in the list is left out by accident: only the script's own step lines, the "no answer" replies and the gate's own sentences may be said while the outcome is not known.
  const free = TABLE.SAID.filter((row) => !row.needs.includes('sure'));
  assert.ok(free.length > 0 && free.length < TABLE.SAID.length / 2, free.length + ' of ' + TABLE.SAID.length);
  for (const row of free) assert.doesNotMatch(row.name, /We switched off|changes? made\.|settings? put back\.|Nothing was changed\.|low-spec changes(?: made last)? have been put back/, row.name);
  // The rules that hold the screen to it.
  const rules = TABLE.MUST.filter((m) => /outcome of the last Apply or put back is not known|read in full since the last call/.test(m.name));
  assert.strictEqual(rules.length, 5);
});
