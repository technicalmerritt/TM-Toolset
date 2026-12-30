'use strict';
// Low-spec PC: one small, direct test for each of the four faults the sweeps
// (sweep-*.test.js) were written to keep out. Each is a single case of the
// kind the sweeps run by the thousand, checked by name: the REAL lowspec.ps1
// on a made-up Windows, then the REAL message code of src/main/lowspec/index.js.
//   1. "System Restore is on" said when it is off, or not known
//   2. "switched on and still on" said on the switch's word alone
//   3. "Same person signed in" said when that was never checked
//   4. an earlier Apply's undo record gone, and nothing said
const test = require('node:test');
const assert = require('node:assert');
const L = require('./sweep-lib');
const { rig, read, restarted, MIN } = require('./ipc-rig');
const { SAME_PERSON, PERSON_UNCHECKED } = require('../../src/main/lowspec/reading');
const { PWSH } = require('./helpers');

// The tests that run the script need PowerShell, as the other script tests do.
const skip = PWSH ? false : 'TM_TEST_PWSH is not set';

const tickImm = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise((f) => setImmediate(f)); };
// One case of a sweep, by its name. -> what the script answered, and what main said of it.
async function oneCase(kind, key) {
  const { cases } = L.runSweep(kind, 0, 1, key);
  assert.strictEqual(cases.length, 1, 'the case ' + key + ' is in the sweep');
  const o = cases[0];
  assert.strictEqual(o.threw, '');
  const two = kind === 'two';
  const w = await L.applyWords(o, two ? o.bOpen : o.t1.open.length > 0, two ? { there: o.aThere, goneBefore: o.mode === 'removed' } : null);
  return { o, w, all: [].concat(w.reply, w.log, w.status).join('\n') };
}
// Nothing that states System Restore is on, was switched on, or is still on.
const SAYS_ON = /System Restore is on|is still on|was switched on|: switched on|It is on now|has been left on|is left on/;

test('1. System Restore read as off, switched on, and Windows then will not say: nothing says it is on', { skip }, async () => {
  // Off before (and no restore points). The switch reports no error. Asked afterwards, Windows gives no answer. No restore point is made.
  const { o, w, all } = await oneCase('sr', 'off/ok/ok/null/ok/fail/none/ok/ok');
  assert.strictEqual(o.a.stopped, 'restore');
  assert.strictEqual(o.a.restore.switchedOn, false, 'switchedOn means "read as on", and it was not read');
  assert.strictEqual(o.a.restore.srLeft, 'left');
  assert.doesNotMatch(all, SAYS_ON);
  assert.strictEqual(w.reply[0], 'The System Restore point could not be made, so none of the changes you chose were made. '
    + 'System Restore was off before, and TM Toolset asked Windows to switch it on for the restore point. Windows will not say whether it is on now, so TM Toolset did not try to switch it off. If it is on, it is safe to leave on. '
    + 'The undo record stays on this PC: \u201cPut everything back\u201d tries again. '
    + 'Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again.');
  assert.ok(w.log.includes('System Restore was off here: TM Toolset asked Windows to switch it on, and Windows does not yet say that it is on'));
  assert.ok(w.log.includes('The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.'));
});

test('1. System Restore read as off, and the switch does nothing: the log does not say "switched on", and the reply says it is off', { skip }, async () => {
  // The switch reports no error and does nothing; Windows goes on saying off.
  const { o, w, all } = await oneCase('sr', 'off/silent/ok/real/ok/fail/none/ok/ok');
  assert.strictEqual(o.t1.sr, false, 'System Restore is off on the made-up PC');
  assert.strictEqual(o.a.restore.switchedOn, false);
  assert.doesNotMatch(all, SAYS_ON);
  assert.strictEqual(w.reply[0], 'The System Restore point could not be made, so nothing was changed. Untick \u201cCreate a System Restore point first\u201d to go on without one, or switch System Restore on in Windows and try again.');
  assert.ok(w.log.includes('System Restore was off here: TM Toolset asked Windows to switch it on, and Windows does not yet say that it is on'));
});

test('1. System Restore on all along and the restore point refused: the reply does not say to switch System Restore on', { skip }, async () => {
  const { w } = await oneCase('sr', 'on/ok/ok/real/ok/fail/none/ok/ok');
  assert.strictEqual(w.reply[0], 'The System Restore point could not be made, so nothing was changed. Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again.');
});

test('2. Windows never says whether System Restore is on: the answer is "unsure" whatever the switch reported', { skip }, async () => {
  for (const sw of ['ok', 'silent', 'throwtake']) {
    // Before: no answer. The switch: took / did nothing without an error / took with an error. Afterwards: no answer.
    const { o, w, all } = await oneCase('sr', 'nosay-off/' + sw + '/ok/null/ok/fail/none/ok/ok');
    assert.strictEqual(o.a.restore.wasOn, null, sw);
    assert.strictEqual(o.a.restore.switchedOn, false, sw + ': not read as on, so not reported as on');
    assert.strictEqual(o.a.restore.srLeft, 'unsure', sw);
    assert.ok(!o.ev.includes('sw:off'), sw + ': never switched off where "off before" was not known');
    assert.doesNotMatch(all, SAYS_ON, sw);
    assert.match(w.reply[0], /TM Toolset asked Windows to switch System Restore on for the restore point, and Windows will not say whether it is on now\. TM Toolset could not be sure it was off before, so it does not switch it off\. If it is on, that is safe\./, sw);
    // (where the switch itself reported an error the log goes straight to the restore point that was not made)
    if (sw !== 'throwtake') assert.ok(w.log.includes('TM Toolset could not be sure whether System Restore was on: it asked Windows to switch it on, and will not switch it off'), sw);
    assert.ok(w.log.includes('The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.'), sw);
  }
});

// ---- 3. the same person ---------------------------------------------------------------
async function upToRestart(restartOver) {
  let r = rig();
  await read(r, 'before');
  const list = (await r.call('lowspec:list')).data;
  const res = await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  await r.clock.advance(10 * MIN);
  r = restarted(r, restartOver);
  return r;
}
const people = (view) => (view.checks || []).filter((c) => /person|signed in/i.test(c.text)).map((c) => c.text);

test('3. the check after the restart gives no answer about who is signed in: the after reading does not start by itself, and says the person was not checked', async () => {
  // Windows does not say who is signed in (sameUser null); and the undo record cannot be read at all.
  for (const over of [{ sameUser: null }, { checkRaw: { ok: false, error: 'record', why: 'unreadable' } }]) {
    const r = await upToRestart(over);
    await r.call('lowspec:status');
    await tickImm();
    let s = (await r.call('lowspec:status')).data;
    assert.strictEqual(s.stage, 'after');
    assert.strictEqual(s.reading, null, 'nothing starts by itself without a "yes" from the check');
    assert.strictEqual(r.seen.runs.includes('fair'), false);
    // The technician can still start it with the button.
    const started = await r.call('lowspec:startReading', { which: 'after' });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    await tickImm();
    s = (await r.call('lowspec:status')).data;
    assert.deepStrictEqual(people(s.reading), [PERSON_UNCHECKED], 'while it runs');
    await r.clock.advance(12 * MIN);
    await tickImm();
    s = (await r.call('lowspec:status')).data;
    assert.strictEqual(s.stage, 'result');
    assert.strictEqual(s.after.figures.who, 'unchecked');
    const everything = JSON.stringify(s) + r.file();
    assert.ok(!everything.includes(SAME_PERSON), '"Same person signed in" is nowhere: not on the page, not in the saved run');
    // The result carries the honest line wherever the fairness of the reading is told.
    const out = (await r.call('lowspec:result')).data;
    assert.match(out.method, /Whether the same person was signed in for the after reading as when the changes were made was not checked\./);
    assert.match(out.syncroNote, /Whether the same person was signed in for the after reading as when the changes were made was not checked\./);
    assert.match(s.after.footnote, /Whether it is the same person as when the changes were made was not checked\./);
    assert.match(r.file(), /"who":\s*"unchecked"/, 'and the saved run keeps it');
  }
});

test('3. the check said "the same person": the reading starts by itself and says so; with no changes made there is nobody to compare with', async () => {
  const r = await upToRestart({ sameUser: true });
  await r.call('lowspec:status');
  await tickImm();
  let s = (await r.call('lowspec:status')).data;
  assert.ok(s.reading, 'started by itself');
  assert.deepStrictEqual(people(s.reading), [SAME_PERSON]);
  await r.clock.advance(12 * MIN);
  await tickImm();
  s = (await r.call('lowspec:status')).data;
  assert.strictEqual(s.after.figures.who, 'same');
  const out = (await r.call('lowspec:result')).data;
  assert.doesNotMatch(out.method + out.syncroNote, /was not checked/);
  // A before reading: one person signed in, and no claim about "the same".
  const q = rig();
  await q.call('lowspec:startReading', { which: 'before' });
  await tickImm();
  s = (await q.call('lowspec:status')).data;
  assert.deepStrictEqual(people(s.reading), ['One person signed in']);
});

// ---- 4. an earlier Apply's undo record is gone ---------------------------------------------
const GONE = /The undo record for the 3 changes TM Toolset made on this PC at \d\d:\d\d on \d{1,2} [A-Z][a-z]{2} \d{4} can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them, and TM Toolset cannot tell what is still switched off\. To undo them, switch each setting back on by hand in Windows\./;

test('4. the folder of undo records is removed between two Applies: the second Apply says the first one\u2019s record is gone, and what to do', { skip }, async () => {
  const { o, w } = await oneCase('two', 'h1/False/removed/False/1');
  assert.strictEqual(o.aThere, false, 'the first Apply\u2019s record is not on the made-up PC');
  assert.notStrictEqual(o.v2, o.vEnd, 'and something only the first Apply changed is still changed');
  assert.strictEqual(w.ok, true, 'the second Apply itself went through');
  assert.match(w.reply.join('\n'), GONE);
});

test('4. the folder goes during the second Apply, taking both records: the reply says what was put back, and that the first record is gone', { skip }, async () => {
  const { o, w } = await oneCase('two', 'h2/False/gone+full/False/2');
  assert.strictEqual(o.a.stopped, 'lost');
  assert.strictEqual(o.aThere, false);
  assert.match(w.reply[0], /so every setting you chose is as it was\. One setting switched off by an earlier run was put back as well, because TM Toolset could no longer read the undo record for it on this PC\./);
  assert.match(w.reply[0], GONE);
  assert.doesNotMatch(w.reply[0], /nothing is changed now/);
  assert.match(w.status.join('\n'), GONE, 'and the line the status keeps says it too');
  assert.strictEqual(w.offered, false, 'a put back that cannot work is not offered');
});

test('4. the record is found to be gone before a second Apply: the status says so, put back is not offered, and pressing it anyway says why', async () => {
  const BACK = 'The undo record can no longer be found on this PC, so TM Toolset cannot put these changes back, and cannot tell what is still switched off. Nothing was put back. To undo them, switch each setting back on by hand in Windows, or use a System Restore point from before the changes, if Windows has one.';
  const LINE = /can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them, and TM Toolset cannot tell what is still switched off\. To undo them, switch each setting back on by hand in Windows\./;
  // Found out by reading the PC's list of records again.
  let r = rig();
  await read(r, 'before');
  let list = (await r.call('lowspec:list')).data;
  assert.strictEqual((await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false })).ok, true);
  let id = r.env.records[0].id;
  r.env.records = [];                      // somebody removes C:\ProgramData\TM Toolset
  list = (await r.call('lowspec:list')).data;
  assert.strictEqual(list.putBack, null);
  let s = (await r.call('lowspec:status')).data;
  assert.match(s.applied.line, LINE);
  assert.ok(!(s.waiting && s.waiting.putBack), 'not offered on the waiting card either');
  let back = await r.call('lowspec:putBack', { recordId: id });
  assert.deepStrictEqual(back, { ok: false, error: BACK });
  assert.strictEqual(r.seen.runs.includes('putback'), false, 'the script is not even asked');

  // Found out by pressing "Put everything back": the script says the record is not there.
  r = rig();
  await read(r, 'before');
  list = (await r.call('lowspec:list')).data;
  assert.strictEqual((await r.call('lowspec:apply', { ids: list.rows.filter((x) => x.ticked).map((x) => x.id), restorePoint: false })).ok, true);
  id = r.env.records[0].id;
  r.env.putback = { ok: false, error: 'record', why: 'missing' };
  back = await r.call('lowspec:putBack', { recordId: id });
  assert.deepStrictEqual(back, { ok: false, error: BACK });
  s = (await r.call('lowspec:status')).data;
  assert.match(s.applied.line, LINE, 'and from then on the status says so');
  assert.ok(!(s.waiting && s.waiting.putBack));
});

// ---- 5. "can no longer be found" is said only where the PC said the record is not there ----
// The record is put in each state on the made-up Windows, the REAL lowspec.ps1 reads it
// (sweep.ps1 -Kind rec), and the real message code is walked through with those answers.
let recCases = null;
const recCase = (state) => {
  if (!recCases) recCases = L.runSweep('rec', 0, 1, '').cases;
  const o = recCases.find((c) => c.state === state);
  assert.ok(o, 'the record-state sweep has the state ' + state);
  return o;
};
const momentsOf = async (state) => {
  const o = recCase(state);
  const m = await L.recMoments(o, { rp: false, n: 2 });
  return { o, at: (where) => { const x = m.find((y) => y.where === where); assert.ok(x, 'no moment: ' + where); return x.words; } };
};
const NOT_FOUND = /can no longer be found|no longer on this PC|was not found on this PC/;
const all = (w) => w.reply.concat(w.status).join(' ');

test('5. the undo record is held open by another program: nothing says it cannot be found, put back stays offered and asks the script, and says to wait', { skip }, async () => {
  const { o, at } = await momentsOf('held');
  assert.strictEqual(o.read, 'busy');
  assert.deepStrictEqual(o.list.store, { folder: 'ok', unread: [{ id: o.aId, why: 'busy' }], more: false }, 'the list names the record as there and not read');
  let w = at('after Refresh');
  assert.strictEqual(w.status[0], 'The undo record was saved on this PC when the changes were made. TM Toolset could not read it just now (another program may have it open). Press Refresh in a moment.');
  assert.strictEqual(w.offered, true);
  w = at('put back pressed after Refresh');
  assert.strictEqual(w.asked, true, 'the script is asked: it checks the record again');
  assert.deepStrictEqual(w.reply, ['TM Toolset could not read the undo record on this PC just now (another program may have it open), so nothing was put back. Wait a moment, then press \u201cPut everything back\u201d again.']);
  assert.strictEqual(w.offered, true);
  for (const where of ['after Refresh', 'put back pressed after Refresh', 'put back never answered', 'after a restart (no list read yet)', 'put back pressed after a restart', 'after a second Apply', 'a second Apply that never answered', 'a second Apply that stopped with an error']) assert.doesNotMatch(all(at(where)), NOT_FOUND, where);
  // The other program lets go: the record reads, and everything goes back.
  w = at('after Refresh, once the state had passed');
  assert.deepStrictEqual([w.status[0], w.offered], ['The undo record is saved on this PC.', true]);
  assert.deepStrictEqual([o.pb.map((p) => p.who + ':' + p.a.ok), o.endOk], [['B:true', 'A:true'], true]);
});

test('5. the undo record is damaged (overwritten, or cut short): it is said to be still on the PC and no longer trusted, never "cannot be found"', { skip }, async () => {
  for (const state of ['garbage', 'cut']) {
    const { o, at } = await momentsOf(state);
    assert.strictEqual(o.read, 'json');
    const LINE = /^The undo record for the 2 changes TM Toolset made on this PC at \d\d:\d\d on \d{1,2} [A-Z][a-z]{2} \d{4} is still on this PC, but it has been changed and can no longer be trusted, so \u201cPut everything back\u201d will not use it\. To undo them, switch each setting back on by hand in Windows\.$/;
    assert.match(at('after Refresh').status[0], LINE);
    let w = at('put back pressed after Refresh');
    assert.strictEqual(w.asked, true);
    assert.deepStrictEqual(w.reply, ['The undo record on this PC has been changed and can no longer be trusted, so nothing was put back. The settings can be switched back by hand in Windows.']);
    w = at('after a second Apply');
    assert.strictEqual(w.ok, true);
    assert.match(w.reply[1], /^The undo record is saved on this PC\. The undo record for the 2 changes TM Toolset made on this PC at .* is still on this PC, but it has been changed and can no longer be trusted/);
    for (const where of ['after Refresh', 'put back pressed after Refresh', 'after a restart (no list read yet)', 'put back pressed after a restart', 'after a second Apply', 'a second Apply that never answered']) assert.doesNotMatch(all(at(where)), NOT_FOUND, state + ': ' + where);
  }
});

test('5. the folder of undo records is no longer administrators-only: it is said as that, never "cannot be found", and the record is used again once the folder is put right', { skip }, async () => {
  const { o, at } = await momentsOf('folder-theirs');
  assert.strictEqual(o.read, 'folder');
  // The folder is listed by name only (nothing in it is opened): the record is named as there.
  assert.deepStrictEqual(o.list.store, { folder: 'unsafe', unread: [{ id: o.aId, why: 'folder' }], more: false });
  const LINE = /^The undo record for the 2 changes TM Toolset made on this PC at \d\d:\d\d on \d{1,2} [A-Z][a-z]{2} \d{4} is still on this PC, but it could have been written by someone other than an administrator, so \u201cPut everything back\u201d will not use it\. To undo them, switch each setting back on by hand in Windows\.$/;
  assert.match(at('after Refresh').status[0], LINE);
  let w = at('put back pressed after Refresh');
  assert.strictEqual(w.asked, true);
  assert.deepStrictEqual(w.reply, ['The undo record on this PC could have been written by someone other than an administrator, so TM Toolset will not act on it. Nothing was put back. The settings can be switched back by hand in Windows.']);
  // A second Apply is refused at its first save (nothing is changed), and says whose the folder is.
  w = at('after a second Apply');
  assert.strictEqual(w.ok, false);
  assert.match(w.reply[0], /^The folder C:\\ProgramData\\TM Toolset on this PC was not made by an administrator.* Nothing was changed\./);
  assert.strictEqual(o.v2, o.v1, 'and nothing was changed');
  for (const where of ['after Refresh', 'put back pressed after Refresh', 'after a restart (no list read yet)', 'put back pressed after a restart', 'after a second Apply', 'a second Apply that never answered']) assert.doesNotMatch(all(at(where)), NOT_FOUND, where);
  w = at('after Refresh, once the state had passed');
  assert.deepStrictEqual([w.status[0], w.offered, o.endOk], ['The undo record is saved on this PC.', true, true]);
});

test('5. the record really is gone (its file, its folder, or the folder that is in; or its file from a folder that is no longer administrators-only): Windows said so, and only then is "can no longer be found" said', { skip }, async () => {
  for (const state of ['file-removed', 'folder-removed', 'parent-removed', 'folder-theirs-gone']) {
    const { o, at } = await momentsOf(state);
    // Asked for by name, the script says "missing" for all of them (a removed folder used to be answered as "not administrators-only").
    assert.strictEqual(o.read, 'missing', state);
    assert.strictEqual(o.list.store.folder, state === 'file-removed' ? 'ok' : state === 'folder-theirs-gone' ? 'unsafe' : 'none');
    assert.deepStrictEqual(o.list.store.unread, []);
    let w = at('after Refresh');
    assert.match(w.status[0], /can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them/);
    assert.strictEqual(w.offered, false);
    w = at('put back pressed after Refresh');
    assert.strictEqual(w.asked, false, 'the PC has said it is not there: the script is not asked again');
    // Before any list is read (after a restart), the script is asked, and says the same.
    w = at('after a restart (no list read yet)');
    assert.match(w.reply[0], /^The undo record can no longer be found on this PC, so this was not checked/);
    assert.match(w.status[0], /can no longer be found on this PC/);
  }
});

// ---- round five: what is said LATER must still be true of the PC then -------------------
//   6. a restore point that TM Toolset's own put back removed is not named again
//   7. "put back" is not said of a run while an earlier Apply's changes are still in place
//   8. what tightening the table clause by clause turned up
// A whole run (the whole-run sweep's cases, by name): everything on screen after every step.
async function wholeRun(key) {
  const { cases } = L.runSweep('seq', 0, 1, key);
  assert.strictEqual(cases.length, 1, 'the case ' + key + ' is in the sweep');
  const steps = [];
  const c = await L.seqCase(cases[0], (where, w) => steps.push({ where, w, all: [].concat(w.reply, w.log, w.status, w.extra.card, w.extra.note, w.extra.result, w.extra.report || []).join('\n') }));
  const at = (where) => { const s = steps.find((x) => x.where === where); assert.ok(s, 'the run has ' + where + ': ' + steps.map((x) => x.where).join(', ')); return s; };
  return { o: cases[0], steps, at, faults: c.faults };
}
const NAMES_RP = /System Restore point (?:was )?made|restore point made at|System Restore point made first/;

test('6. put back switched System Restore off again (a row was left, the record stays open): from then on nothing names the restore point, with or without the undo folder', { skip }, async () => {
  // System Restore off before; two changes with the restore point ticked; "Put everything back" while the person is signed out.
  for (const fate of ['keep', 'removed', 'garbage', 'theirs']) {
    const { o, steps, at, faults } = await wholeRun('out-' + fate + '/off/True');
    assert.deepStrictEqual(faults, [], fate);
    let s = at('step 1 (applyA)');
    assert.match(s.w.reply.join('\n'), /The undo record is saved on this PC, and a System Restore point was made at \d\d:\d\d\./, 'the Apply\u2019s own reply: the point has just been made');
    assert.strictEqual(o.steps[0].t.mine, 1);
    // Any later line knows of it only from the stick: said as that.
    assert.match(at('step 2 (list)').w.status[0], /^The undo record is saved on this PC\. A System Restore point was made at \d\d:\d\d\. It can be used only if Windows still has it\.$/);
    // The put back: one row left (the person is signed out), System Restore switched off again, and with it the restore point.
    s = at('step 4 (pb:A)');
    assert.strictEqual(o.steps[3].a.state, 'open');
    assert.strictEqual(o.steps[3].a.restore.systemRestore, 'back');
    assert.deepStrictEqual([o.steps[3].t.sr, o.steps[3].t.mine], [false, 0], 'System Restore is off and no restore point is left');
    assert.ok(s.w.reply.includes('System Restore was off before, so it has been switched off again.'));
    const from = steps.indexOf(s);
    for (const later of steps.slice(from)) assert.doesNotMatch(later.all, NAMES_RP, fate + ', ' + later.where + ': a restore point that is gone is named');
    // The line about the record, once the PC has been read again: no restore point to use.
    const refreshed = at('step ' + (fate === 'keep' ? 7 : 8) + ' (list)');
    if (fate === 'keep') assert.strictEqual(refreshed.w.status[0], 'The undo record is saved on this PC.');
    // (the put back put one of the two back: the line is about the ONE that is left)
    else assert.match(refreshed.w.status[0], /^The undo record for the 1 change left of the 2 TM Toolset made on this PC at .* To undo it, switch each setting back on by hand in Windows\.$/);
  }
});

test('6. System Restore was on all along: the restore point is still there after the put back, and is named only \u201cif Windows still has it\u201d', { skip }, async () => {
  const { o, at, faults } = await wholeRun('out-removed/on/True');
  assert.deepStrictEqual(faults, []);
  assert.deepStrictEqual([o.steps[3].t.sr, o.steps[3].t.mine], [true, 1], 'System Restore stays on, and the restore point with it');
  assert.match(at('step 4 (pb:A)').w.status[0], /A System Restore point was made at \d\d:\d\d\. It can be used only if Windows still has it\.$/);
  assert.match(at('step 8 (list)').w.status[0], /^The undo record for the 1 change left of the 2 TM Toolset made on this PC at .* can no longer be found on this PC.* To undo it, switch each setting back on by hand in Windows, or use the System Restore point made at \d\d:\d\d, if Windows still has it\.$/);
});

test('6. (no script) the stick\u2019s note of the restore point goes when put back answers that System Restore is off again, and stays when it was left on', async () => {
  for (const [word, kept] of [['back', false], ['already', false], ['kept-points', true], ['failed', true]]) {
    const r = rig({ env: { restoreOn: false } });
    await read(r, 'before');
    await r.call('lowspec:list');
    const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'app-copilot'], restorePoint: true });
    assert.match(a.data.line, /^The undo record is saved on this PC, and a System Restore point was made at \d\d:\d\d\.$/);
    assert.strictEqual(JSON.parse(r.file()).pcs['pc-one'].applied.restorePoint, true);
    // Put back leaves one row (the record stays open) and says what became of System Restore.
    r.env.putback = () => ({ ok: true, id: REC, at: 1, state: 'open', rows: [{ kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'back', why: '', other: false }, { kind: 'app', app: 'copilot', result: 'left', why: 'signed-out' }], restore: { freq: 'none', systemRestore: word }, saved: true });
    const b = await r.call('lowspec:putBack', { recordId: REC });
    assert.strictEqual(b.ok, true, JSON.stringify(b));
    assert.strictEqual(JSON.parse(r.file()).pcs['pc-one'].applied.restorePoint, kept, word);
    let line = (await r.call('lowspec:status')).data.applied.line;
    if (kept) assert.match(line, /A System Restore point was made at \d\d:\d\d\. It can be used only if Windows still has it\.$/, word);
    else assert.doesNotMatch(line, /restore point/i, word);
    // The undo folder is then removed: the line says what to do, and offers the restore point only where it may still be there.
    r.env.records = [];
    await r.call('lowspec:list');
    line = (await r.call('lowspec:status')).data.applied.line;
    assert.match(line, /can no longer be found on this PC/);
    if (kept) assert.match(line, /by hand in Windows, or use the System Restore point made at \d\d:\d\d, if Windows still has it\.$/, word);
    else assert.match(line, /by hand in Windows\.$/, word);
    // ... and the same after TM Toolset is started again.
    const r2 = restarted(r);
    line = (await r2.call('lowspec:status')).data.applied.line;
    assert.strictEqual(/restore point/i.test(line), kept, word + ' after a restart: ' + line);
  }
});

const REC = require('./ipc-rig').REC;
const backAll = (r, id, rows) => () => { r.env.records = r.env.records.map((x) => (x.id === id ? Object.assign({}, x, { state: 'back' }) : x)); return { ok: true, id, at: 1, state: 'back', rows, restore: { freq: 'none', systemRestore: 'none' }, saved: true }; };
// Two Applies on one stand-in stick: the first (two changes, record REC_A), then the second (one change, record REC).
async function twoApplies(aGone) {
  const r = rig();
  await read(r, 'before');
  await r.call('lowspec:list');
  r.env.record = L.REC_A;
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'app-copilot'], restorePoint: false });
  assert.strictEqual(a.ok, true);
  const recA = r.env.records[0];
  await r.clock.advance(9 * MIN);
  // (the undo folder is removed in between, or not; either way the list is read again before choosing)
  if (aGone) r.env.records = [];
  await r.call('lowspec:list');
  r.env.record = REC;
  // (the stand-in script keeps only the newest record; where the folder was not removed, the first stays beside it)
  if (!aGone) r.env.applyRaw = (plan, t) => { r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 1 }, recA]; return { ok: true, record: REC, rows: [{ id: 'widgets', result: 'done', why: '' }], restore: { asked: false, made: false, switchedOn: false, wasOn: null, error: '' }, stopped: '' }; };
  const b = await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false });
  assert.strictEqual(b.ok, true, JSON.stringify(b));
  r.env.applyRaw = null;
  await r.clock.advance(9 * MIN);
  r.env.putback = (id) => backAll(r, id, id === REC ? [{ kind: 'fixed', id: 'widgets', scope: 'machine', result: 'back', why: '', other: false }] : [{ kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'back', why: '', other: false }, { kind: 'app', app: 'copilot', result: 'back', why: '' }])();
  return { r, b };
}

test('7. (no script) an earlier Apply\u2019s undo record is gone, a second Apply is made and put back: nothing says the run was put back; the card, the status, the result and the Syncro note say 2 earlier changes could not be, and what to do; the stick keeps it past a restart, as counts only', async () => {
  const { r, b } = await twoApplies(true);
  assert.match(b.data.line, /^The undo record is saved on this PC\. The undo record for the 2 changes TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} can no longer be found on this PC/);
  let st = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [2, 2]);
  const back = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(back.ok, true, JSON.stringify(back));
  assert.strictEqual(back.data.mark, 'warn');
  const GONE = /^The undo record for the 2 changes TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them, and TM Toolset cannot tell what is still switched off\. To undo them, switch each setting back on by hand in Windows\.$/;
  assert.ok(back.data.extra.some((x) => GONE.test(x)), 'the put back card says so: ' + JSON.stringify(back.data.extra));
  const check = async (rr, live) => {
    st = (await rr.call('lowspec:status')).data;
    assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [2, 2]);
    assert.strictEqual(st.waiting.putBack, null, 'nothing is offered: the last Apply is put back, and the earlier record cannot be used');
    if (live) assert.match(st.applied.line, /can no longer be found on this PC/);
    else assert.match(st.applied.line, /TM Toolset has no note of putting back the 2 changes it made on this PC at \d\d:\d\d on \d+ \w+ \d{4}, and when it last looked the undo record for them could not be used\. Press Refresh to look again\. To undo them, switch each setting back on by hand in Windows\.$/);
    const res = (await rr.call('lowspec:result')).data;
    assert.strictEqual(res.headline, 'The low-spec changes made last have been put back, but 2 earlier changes could not be put back, so no before-and-after figures are shown.');
    assert.match(res.sub, /^TM Toolset could not use the undo record for the 2 earlier changes when it last looked, so \u201cPut everything back\u201d does not undo them\. To undo them, switch each setting back on by hand in Windows\. /);
    assert.match(res.between, /^Done on this PC: 1 low-spec change made, then put back, 2 earlier changes that could not be put back\./);
    assert.match(res.syncroNote, /^Low-spec PC: 1 change made\. Later put back: 1 put back\. 2 earlier changes could not be put back: the undo record could not be used when TM Toolset last looked\. Switch them back by hand in Windows if they are not wanted\. /);
    assert.deepStrictEqual([res.counts.earlier, res.counts.earlierLost], [2, 2]);
    assert.deepStrictEqual(res.report.whatWeDid, ['We switched off 2 things this computer does not need.'], 'the customer is told what is still switched off');
    assert.strictEqual(res.putBack, null);
    for (const t of [res.headline, res.sub, res.between, res.syncroNote]) assert.doesNotMatch(t, /The low-spec changes have been put back/);
  };
  await check(r, true);
  // The stick: counts, times and the record's own id only.
  const pc = JSON.parse(r.file()).pcs['pc-one'];
  assert.strictEqual(pc.earlier.length, 1);
  assert.deepStrictEqual(Object.keys(pc.earlier[0]).sort(), ['at', 'done', 'lost', 'of', 'record', 'restoreAt', 'restorePoint']);
  assert.deepStrictEqual([pc.earlier[0].done, pc.earlier[0].record, pc.earlier[0].lost], [2, L.REC_A, 'gone']);
  // Past a restart, before the PC is read again: said as what TM Toolset remembers; and after Refresh, as what the PC says.
  const r2 = restarted(r);
  await check(r2, false);
  await r2.call('lowspec:stopReading');
  await r2.call('lowspec:list');
  await check(r2, true);
  // Pressing put back for the lost record anyway: refused, with what to do; nothing is asked of the script.
  const n0 = r2.seen.runs.filter((m) => m === 'putback').length;
  const again = await r2.call('lowspec:putBack', { recordId: L.REC_A });
  assert.strictEqual(again.ok, false);
  assert.match(again.error, /^The undo record can no longer be found on this PC, so TM Toolset cannot put these changes back.* Nothing was put back\./);
  assert.strictEqual(r2.seen.runs.filter((m) => m === 'putback').length, n0);
});

test('7. (no script) both undo records are on the PC: after the second Apply is put back, the card says the first is not, \u201cPut everything back\u201d is offered for it, and only when it too is put back does the result say the changes have been put back', async () => {
  const { r } = await twoApplies(false);
  let st = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [2, 0]);
  let res = (await r.call('lowspec:result')).data;
  assert.match(res.between, /^Done on this PC: 1 low-spec change, 2 earlier changes not put back\./);
  const back = await r.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(back.ok, true, JSON.stringify(back));
  assert.ok(back.data.extra.some((x) => /^The undo record for the 2 changes TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} is on this PC, and they have not been put back: press \u201cPut everything back\u201d again to undo them\.$/.test(x)), JSON.stringify(back.data.extra));
  st = (await r.call('lowspec:status')).data;
  assert.strictEqual(st.waiting.putBack.id, L.REC_A, 'the button is now for the first Apply');
  res = (await r.call('lowspec:result')).data;
  assert.strictEqual(res.headline, 'The low-spec changes made last have been put back, but 2 earlier changes have not been put back, so no before-and-after figures are shown.');
  assert.match(res.sub, /^The undo record for the 2 earlier changes was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo them\. /);
  assert.match(res.syncroNote, /2 earlier changes not put back: the undo record was on the PC when TM Toolset last looked\./);
  assert.strictEqual(res.putBack.id, L.REC_A);
  // The first Apply is put back in part (one row is somebody's who is signed out): the card says what was left, and nothing
  // goes on saying that its 2 changes have not been put back; the stick's count is what was left.
  const whole = r.env.putback;
  r.env.putback = () => ({ ok: true, id: L.REC_A, at: 1, state: 'open', rows: [{ kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'back', why: '', other: false }, { kind: 'app', app: 'copilot', result: 'left', why: 'signed-out' }], restore: { freq: 'none', systemRestore: 'none' }, saved: true });
  const part = await r.call('lowspec:putBack', { recordId: L.REC_A });
  assert.strictEqual(part.ok, true, JSON.stringify(part));
  assert.match(part.data.headline, /^1 setting put back\. 1 left as it is\.$/);
  assert.doesNotMatch(JSON.stringify(part.data), /2 changes|have not been put back/);
  st = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [1, 0]);
  assert.match(st.applied.line, /The undo record for the 1 change left of the 2 TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} is on this PC, and it has not been put back: press \u201cPut everything back\u201d again to undo it\.$/);
  assert.strictEqual(st.waiting.putBack.id, L.REC_A);
  assert.strictEqual((await r.call('lowspec:result')).data.headline, 'The low-spec changes made last have been put back, but 1 earlier change has not been put back, so no before-and-after figures are shown.');
  r.env.putback = whole;
  // The first Apply is put back as well: its note goes from the stick, and now the run is put back.
  const back2 = await r.call('lowspec:putBack', { recordId: L.REC_A });
  assert.strictEqual(back2.ok, true, JSON.stringify(back2));
  st = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [0, 0]);
  assert.deepStrictEqual(JSON.parse(r.file()).pcs['pc-one'].earlier, []);
  res = (await r.call('lowspec:result')).data;
  assert.strictEqual(res.headline, 'The low-spec changes have been put back, so no before-and-after figures are shown.');
  assert.doesNotMatch(res.syncroNote, /earlier/);
});

test('7. the checker\u2019s sequence on the real script: Apply, the undo folder removed, a second Apply, put back: the first Apply\u2019s two settings stay changed, and every line says so', { skip }, async () => {
  const { o, at, faults } = await wholeRun('two-removed/off/False');
  assert.deepStrictEqual(faults, []);
  const s = at('step 8 (pb:B)');
  const i = o.steps.findIndex((x) => x.op === 'pb:B');
  assert.strictEqual(o.steps[i].a.state, 'back', 'the second Apply is put back whole');
  const edge = (snap) => snap.split('\n').filter((l) => /\\edge :: /.test(l)).join('\n');
  assert.notStrictEqual(edge(o.steps[i].t.snap), edge(o.v0), 'and the first Apply\u2019s Edge setting is still changed');
  assert.ok(s.w.reply.some((x) => /^The undo record for the 2 changes TM Toolset made on this PC at .* can no longer be found on this PC/.test(x)), 'the put back card');
  assert.ok(s.w.extra.result.includes('The low-spec changes made last have been put back, but 2 earlier changes could not be put back, so no before-and-after figures are shown.'), s.w.extra.result.join(' | '));
  assert.match(s.w.extra.result.join('\n'), /Low-spec PC: 1 change made\. Later put back: 1 put back\. 2 earlier changes could not be put back: /);
  assert.doesNotMatch(s.all, /The low-spec changes have been put back/);
  assert.match(at('step 11 (restart)').w.status[0], /TM Toolset has no note of putting back the 2 changes it made on this PC at \d\d:\d\d on .*, and when it last looked the undo record for them could not be used\./);
});

test('8. a record that is damaged, or not administrators-only: the line says \u201cPut everything back\u201d will not use it, and the button is not held out for it (it was); once the folder is put right, it is offered again', { skip }, async () => {
  for (const fate of ['garbage', 'theirs']) {
    const { at, faults } = await wholeRun('out-' + fate + '/off/False');
    assert.deepStrictEqual(faults, []);
    const s = at('step 8 (list)');
    assert.match(s.w.status[0], /so \u201cPut everything back\u201d will not use it\./);
    assert.strictEqual(s.w.offeredId, '', fate);
    if (fate === 'theirs') assert.notStrictEqual(at('step 13 (list)').w.offeredId, '', 'offered again once the folder is an administrator\u2019s own');
  }
});

test('8. the check after a restart could not read the record; once Refresh has read it whole, the note no longer says it could not be read', { skip }, async () => {
  const { at, faults } = await wholeRun('out-theirs/on/False');
  assert.deepStrictEqual(faults, []);
  assert.deepStrictEqual(at('step 11 (list)').w.extra.note, ['The undo record on this PC could not be read, so this was not checked, and who is signed in was not checked either.']);
  assert.deepStrictEqual(at('step 13 (list)').w.extra.note, ['Checked after the restart']);
});

test('8. the undo record lost after the restore point was made, System Restore asked to go off again and Windows will not say: the restore point is named only \u201cif Windows still has it\u201d (it has gone)', { skip }, async () => {
  const { o, w } = await oneCase('lost', 'off/ok/ok/nullAfterOff/ok/ok/none/ok/ok/full4');
  assert.strictEqual(o.a.restore.made, true);
  assert.strictEqual(o.t1.mine, 0, 'System Restore went off, and the restore point with it');
  assert.match(w.reply[0], /A System Restore point had already been made\. It can be used only if Windows still has it\./);
  assert.doesNotMatch(w.reply[0], /The System Restore point had already been made\./);
});

test('8. \u201cUndo record started on this PC, before anything is changed\u201d is logged only when the script says so, and by then the record is saved and nothing is written', { skip }, async () => {
  const { o, w } = await oneCase('sr', 'off/ok/ok/nullOnce/ok/ok/d0/ok/refused');
  const step = o.steps.find((x) => x.c === 'record');
  assert.deepStrictEqual([step.pure, step.saves >= 1], [true, true]);
  assert.ok(w.log.includes('Undo record started on this PC, before anything is changed'));
  // A script that never says it: main does not say it either.
  const r = rig({ env: { applyOwnSteps: true, applySteps: [] } });
  await r.call('lowspec:list');
  const n = r.seen.events.length;
  await r.call('lowspec:apply', { ids: ['edge-bg'], restorePoint: false });
  await tickImm();
  assert.deepStrictEqual(r.seen.events.slice(n).filter((e) => e.payload && e.payload.type === 'apply' && e.payload.line && /Undo record started/.test(e.payload.line.text)), []);
});

test('9. housekeeping: the temporary folders a test process makes (helpers.js, sweep-lib.js) are gone when it ends, however it ends, and no other folder is touched', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const code = [
    "const fs = require('node:fs'), os = require('node:os'), path = require('node:path');",
    "const H = require('./helpers');",
    "const a = H.tmpDir(); fs.mkdirSync(path.join(a, 'deep', 'er'), { recursive: true }); fs.writeFileSync(path.join(a, 'deep', 'er', 'x.txt'), 'x');",
    "const b = H.made(fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ls-sweep-')));",
    "const c = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ls-other-'));",   // not one of the helpers' own
    "process.stdout.write(JSON.stringify([a, b, c]));",
    "if (process.argv[1] === 'throw') throw new Error('made up');",
    "if (process.argv[1] === 'exit') process.exit(3);",
  ].join('\n');
  for (const how of ['end', 'exit', 'throw']) {
    let out = '';
    try { out = execFileSync(process.execPath, ['-e', code, how], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { out = String(e.stdout || ''); }
    const [a, b, c] = JSON.parse(out);
    try {
      assert.ok(/tm-ls-/.test(a) && /tm-ls-sweep-/.test(b));
      assert.deepStrictEqual([fs.existsSync(a), fs.existsSync(b)], [false, false], how + ': the folders that process made are removed');
      assert.strictEqual(fs.existsSync(c), true, how + ': a folder the helpers did not make is left alone');
    } finally { for (const d of [a, b, c]) fs.rmSync(d, { recursive: true, force: true }); }
  }
  // sweep-lib.js makes its work folder through the same list.
  assert.match(fs.readFileSync(require('node:path').join(__dirname, 'sweep-lib.js'), 'utf8'), /return made\(fs\.mkdtempSync\(path\.join\(base, 'tm-ls-sweep-'\)\)\);/);
});

// ---- round five, second set ---------------------------------------------------------------
// 10. A COUNT is a claim. A put back that left one of two changes leaves ONE change not put back,
// whatever comes after it: a second Apply, a restart, a new before reading.
const PART_BACK = { ok: true, id: L.REC_A, at: 1, state: 'open', rows: [{ kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'back', why: '', other: false }, { kind: 'fixed', id: 'effects', scope: 'user', result: 'left', why: 'signed-out' }], restore: { freq: 'none', systemRestore: 'none' }, saved: true };
// One Apply of two changes (Edge; see-through windows for one person), then "Put everything back" with that person signed out.
async function partBack() {
  const r = rig();
  await read(r, 'before');
  await r.call('lowspec:list');
  r.env.record = L.REC_A;
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  assert.match(a.data.headline, /^2 changes made\./);
  const recA = r.env.records[0];
  await r.clock.advance(9 * MIN);
  r.env.putback = () => PART_BACK;
  const part = await r.call('lowspec:putBack', { recordId: L.REC_A });
  assert.strictEqual(part.ok, true, JSON.stringify(part));
  assert.strictEqual(part.data.headline, '1 setting put back. 1 left as it is.');
  assert.strictEqual(part.data.stillOpen, true, 'the record stays open for the row that was left');
  await r.clock.advance(9 * MIN);
  return { r, recA };
}
const stickOf = (r) => JSON.parse(r.file()).pcs['pc-one'];

test('10. (no script) a put back left one of two changes, then a second Apply: ONE earlier change is not put back, on the status, the result, the Syncro note, the customer\u2019s lines and the stick, past a restart and on the put back card; never 2', async () => {
  const { r, recA } = await partBack();
  // Straight after the put back: what was left is said wherever the put back is.
  let res = (await r.call('lowspec:result')).data;
  assert.match(res.between, /^Done on this PC: 2 low-spec changes made, then put back \(1 left as it is\)\./);
  assert.deepStrictEqual(res.report.whatWeDid, ['We switched off 1 thing this computer does not need.'], 'the customer is told of the one thing still switched off');
  // The person signs in; Refresh; a second Apply (Widgets).
  await r.call('lowspec:list');
  r.env.record = REC;
  r.env.applyRaw = (plan, t) => { r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 1 }, recA]; return { ok: true, record: REC, rows: [{ id: 'widgets', result: 'done', why: '' }], restore: { asked: false, made: false, switchedOn: false, wasOn: null, error: '' }, stopped: '' }; };
  const b = await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false });
  assert.strictEqual(b.ok, true, JSON.stringify(b));
  r.env.applyRaw = null;
  const check = async (rr, when) => {
    const st = (await rr.call('lowspec:status')).data;
    assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [1, 0], when + ': the count the job step takes');
    res = (await rr.call('lowspec:result')).data;
    assert.deepStrictEqual([res.counts.done, res.counts.earlier, res.counts.earlierLost], [1, 1, 0], when);
    assert.match(res.between, /^Done on this PC: 1 low-spec change, 1 earlier change not put back\./, when);
    assert.match(res.sub, /^The undo record for the earlier change was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo it\. /, when);
    assert.match(res.syncroNote, /^Low-spec PC: 1 change made\. Undo record was saved on the PC when the changes were made\. 1 earlier change not put back: the undo record was on the PC when TM Toolset last looked\. /, when);
    assert.deepStrictEqual(res.report.whatWeDid, ['We switched off 1 thing this computer does not need.', 'Earlier in this visit we switched off 1 other thing this computer does not need.'], when);
    assert.doesNotMatch(JSON.stringify([st.applied.line, res.headline, res.sub, res.between, res.syncroNote, res.report.whatWeDid]), /2 earlier|2 other|the 2 changes (?:TM Toolset|it) made/, when + ': nothing counts the change that WAS put back');
    // "Put everything back" is offered for the newest record; the first Apply's is said to hold 2 settings (what it changed), as the page words it.
    assert.strictEqual(st.waiting.putBack.id, REC, when);
  };
  await check(r, 'after the second Apply');
  // The stick: what is not put back (1), of how many that Apply made (2). Counts only.
  let pc = stickOf(r);
  assert.deepStrictEqual([pc.earlier.length, pc.earlier[0].done, pc.earlier[0].of, pc.earlier[0].record], [1, 1, 2, L.REC_A]);
  assert.deepStrictEqual([pc.back, pc.applied.done], [null, 1]);
  // Past a restart (before the PC is read again), and after Refresh.
  await r.clock.advance(30 * MIN);
  const r2 = restarted(r);
  await r2.call('lowspec:status');
  await tickImm();
  await r2.call('lowspec:stopReading');
  await check(r2, 'after a restart');
  await r2.call('lowspec:list');
  await check(r2, 'after a restart and Refresh');
  // The second Apply is put back: the card and the status speak of the ONE change left of the first Apply's two.
  r2.env.putback = (id) => backAll(r2, id, [{ kind: 'fixed', id: 'widgets', scope: 'machine', result: 'back', why: '', other: false }])();
  const back = await r2.call('lowspec:putBack', { recordId: REC });
  assert.strictEqual(back.ok, true, JSON.stringify(back));
  const LEFT = /^The undo record for the 1 change left of the 2 TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} is on this PC, and it has not been put back: press \u201cPut everything back\u201d again to undo it\.$/;
  assert.ok(back.data.extra.some((x) => LEFT.test(x)), JSON.stringify(back.data.extra));
  const st = (await r2.call('lowspec:status')).data;
  assert.match(st.applied.line, /The undo record for the 1 change left of the 2 TM Toolset made on this PC at /);
  assert.deepStrictEqual([st.waiting.putBack.id, st.waiting.putBack.count], [L.REC_A, 2], 'the button is now for the first Apply\u2019s record (which holds the 2 settings that Apply changed)');
  res = (await r2.call('lowspec:result')).data;
  assert.strictEqual(res.headline, 'The low-spec changes made last have been put back, but 1 earlier change has not been put back, so no before-and-after figures are shown.');
  assert.deepStrictEqual(res.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
  // The first Apply's last row goes back (the person is signed in): now, and only now, the run is put back.
  r2.env.putback = (id) => backAll(r2, id, [{ kind: 'fixed', id: 'edge-bg', scope: 'machine', result: 'already', why: '', other: false }, { kind: 'fixed', id: 'effects', scope: 'user', result: 'back', why: '' }])();
  const last = await r2.call('lowspec:putBack', { recordId: L.REC_A });
  assert.strictEqual(last.ok, true, JSON.stringify(last));
  res = (await r2.call('lowspec:result')).data;
  assert.strictEqual(res.counts.earlier, 0);
  assert.deepStrictEqual(res.report.whatWeDid, []);
  assert.deepStrictEqual(stickOf(r2).earlier, []);
});

test('10. (no script) the other order: a put back left one of two changes, a restart, then a NEW BEFORE READING: one change is still noted as not put back (of the two made), it goes on the result, the Syncro note and the customer\u2019s lines, and put back is still offered for it', async () => {
  const { r } = await partBack();
  await r.clock.advance(30 * MIN);
  const r2 = restarted(r);
  await r2.call('lowspec:status');
  await tickImm();
  await r2.call('lowspec:stopReading');
  await read(r2, 'before');
  const check = async (rr, when) => {
    const st = (await rr.call('lowspec:status')).data;
    assert.strictEqual(st.applied, null, when + ': the new run has no Apply of its own');
    assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [1, 0], when);
    assert.ok(st.earlier.at > 0 && st.earlier.at < rr.clock.now(), when + ': when those changes were made (for the report\u2019s "made on this job")');
    const res = (await rr.call('lowspec:result')).data;
    assert.deepStrictEqual([res.counts.done, res.counts.earlier], [0, 1], when);
    assert.match(res.between, /^Done on this PC: 1 earlier change not put back\./, when);
    assert.match(res.syncroNote, /^Low-spec PC: 1 earlier change not put back: the undo record was on the PC when TM Toolset last looked\./, when);
    assert.deepStrictEqual(res.report.whatWeDid, ['We switched off 1 thing this computer does not need.'], when);
    assert.doesNotMatch(JSON.stringify(res), /2 earlier|2 things|2 other/, when);
    assert.deepStrictEqual([st.waiting.putBack && st.waiting.putBack.id, st.waiting.putBack && st.waiting.putBack.count], [L.REC_A, 2], when + ': put back is still offered for that record');
    // The cards of the run before are gone with it. In their place the page's status line
    // says (round six, item 3) that an earlier change is not put back, before any new Apply.
    assert.strictEqual(st.backResult, null, when);
    assert.ok(st.applyResult, when + ': the status line is not silent on the earlier change');
    assert.deepStrictEqual([st.applyResult.headline, st.applyResult.mark, st.applyResult.changed.length], ['1 earlier change not put back.', 'warn', 0], when);
    assert.match(st.applyResult.line, /^TM Toolset has no note of putting back the 1 change left of the 2 it made on this PC at \d\d:\d\d on 29 Dec 2026\. Press Refresh: if the undo record for it can be read, \u201cPut everything back\u201d undoes it\.$/, when);
  };
  await check(r2, 'after the new before reading');
  const pc = stickOf(r2);
  assert.deepStrictEqual([pc.applied, pc.back, pc.earlier.length, pc.earlier[0].done, pc.earlier[0].of], [null, null, 1, 1, 2]);
  await r2.clock.advance(20 * MIN);
  const r3 = restarted(r2);
  await r3.call('lowspec:status');
  await tickImm();
  await r3.call('lowspec:stopReading');
  await check(r3, 'after another restart');
});

test('10. (no script) a put back that left a row which is no longer TM Toolset\u2019s to undo (somebody changed it since), with the record kept open for System Restore: no change is counted as "not put back" after a second Apply', async () => {
  const r = rig();
  await read(r, 'before');
  await r.call('lowspec:list');
  r.env.record = L.REC_A;
  assert.strictEqual((await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false })).ok, true);
  const recA = r.env.records[0];
  await r.clock.advance(9 * MIN);
  r.env.putback = () => Object.assign({}, PART_BACK, { rows: [PART_BACK.rows[0], { kind: 'fixed', id: 'effects', scope: 'user', result: 'left', why: 'changed' }], restore: { freq: 'failed', systemRestore: 'none' } });
  const part = await r.call('lowspec:putBack', { recordId: L.REC_A });
  assert.strictEqual(part.ok, true, JSON.stringify(part));
  assert.deepStrictEqual([stickOf(r).back.left, stickOf(r).back.still, stickOf(r).back.open], [1, 0, true]);
  await r.call('lowspec:list');
  r.env.record = REC;
  r.env.applyRaw = (plan, t) => { r.env.records = [{ id: REC, at: Math.floor(t / 1000), state: 'open', rows: 1 }, recA]; return { ok: true, record: REC, rows: [{ id: 'widgets', result: 'done', why: '' }], restore: { asked: false, made: false, switchedOn: false, wasOn: null, error: '' }, stopped: '' }; };
  assert.strictEqual((await r.call('lowspec:apply', { ids: ['widgets'], restorePoint: false })).ok, true);
  const st = (await r.call('lowspec:status')).data;
  assert.deepStrictEqual([st.earlier.changes, st.earlier.lost], [0, 0]);
  assert.deepStrictEqual(stickOf(r).earlier, []);
  assert.doesNotMatch((await r.call('lowspec:result')).data.between, /earlier/);
});

// 11. "The undo record was saved" is the stick's memory of the Apply. Once the PC has said the record
// is gone, that is what is said, with what to do by hand: on the Syncro note too, and past a restart.
test('11. (no script) Apply, the undo folder removed, Refresh: the Syncro note no longer says the undo record was saved; it says the record could not be used and to switch the changes back by hand, the result tells the technician the same, and the stick remembers it past a restart; once the record reads whole again, it is "was saved" and offered again', async () => {
  const r = rig();
  await read(r, 'before');
  await r.call('lowspec:list');
  const a = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  const recs = r.env.records;
  let res = (await r.call('lowspec:result')).data;
  assert.match(res.syncroNote, /^Low-spec PC: 2 changes made\. Undo record was saved on the PC when the changes were made\. /, 'the stick\u2019s memory, said in the past tense');
  assert.doesNotMatch(res.syncroNote, /Undo record saved on the PC\./);
  // The undo folder is removed; Refresh reads the PC.
  r.env.records = [];
  await r.call('lowspec:list');
  const SAVED = /Undo record (?:was )?saved on the PC|The undo record (?:is|was) saved on this PC/;
  const NOTE = /^Low-spec PC: 2 changes made\. The undo record for them could not be used when TM Toolset last looked\. Switch them back by hand in Windows if they are not wanted\. /;
  const HELP = /^TM Toolset could not use the undo record for the 2 changes when it last looked, so \u201cPut everything back\u201d does not undo them\. To undo them, switch each setting back on by hand in Windows\. /;
  const gone = async (rr, when, line) => {
    const st = (await rr.call('lowspec:status')).data;
    res = (await rr.call('lowspec:result')).data;
    assert.match(st.applied.line, line, when);
    assert.match(res.syncroNote, NOTE, when);
    assert.match(res.sub, HELP, when);
    assert.doesNotMatch([st.applied.line, res.headline, res.sub, res.between, res.syncroNote].join('\n'), SAVED, when + ': nothing says the record was saved');
    assert.deepStrictEqual([st.waiting.putBack, res.putBack], [null, null], when + ': \u201cPut everything back\u201d is not held out');
  };
  await gone(r, 'after Refresh', /^The undo record for the 2 changes TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them/);
  assert.strictEqual(stickOf(r).applied.lost, 'gone', 'the stick keeps one word of what the PC said');
  // Past a restart, before the PC is read again: the same, said as what TM Toolset remembers.
  await r.clock.advance(30 * MIN);
  const r2 = restarted(r, { checkRaw: () => ({ ok: false, error: 'failed' }) });
  await r2.call('lowspec:status');
  await tickImm();
  await r2.call('lowspec:stopReading');
  await gone(r2, 'after a restart', /^TM Toolset has no note of putting back the 2 changes it made on this PC at \d\d:\d\d on \d+ \w+ \d{4}, and when it last looked the undo record for them could not be used\. Press Refresh to look again\. To undo them, switch each setting back on by hand in Windows\.$/);
  // The folder is put back; Refresh reads the record whole: the memory goes, and the button is offered again.
  r2.env.records = recs;
  await r2.call('lowspec:list');
  const st = (await r2.call('lowspec:status')).data;
  res = (await r2.call('lowspec:result')).data;
  assert.strictEqual(st.applied.line, 'The undo record is saved on this PC.');
  assert.match(res.syncroNote, /^Low-spec PC: 2 changes made\. Undo record was saved on the PC when the changes were made\. /);
  assert.doesNotMatch(res.sub, /could not use the undo record/);
  assert.strictEqual(st.waiting.putBack.id, REC);
  assert.strictEqual(stickOf(r2).applied.lost, '');
});

test('11. (no script) a put back left one change, and then the undo folder is removed: the Syncro note and the result say the record for what was left could not be used, and to switch it back by hand', async () => {
  const { r } = await partBack();
  r.env.records = [];
  await r.call('lowspec:list');
  const st = (await r.call('lowspec:status')).data;
  const res = (await r.call('lowspec:result')).data;
  assert.match(st.applied.line, /^The undo record for the 1 change left of the 2 TM Toolset made on this PC at \d\d:\d\d on \d+ \w+ \d{4} can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo it, and TM Toolset cannot tell what is still switched off\. To undo it, switch each setting back on by hand in Windows\.$/);
  assert.strictEqual(res.headline, 'The low-spec changes have been put back (1 left as it is), so no before-and-after figures are shown.');
  assert.match(res.sub, /^TM Toolset could not use the undo record for the change that was left when it last looked, so \u201cPut everything back\u201d does not undo it\. To undo it, switch each setting back on by hand in Windows\. /);
  assert.match(res.syncroNote, /^Low-spec PC: 2 changes made\. Later put back: 1 put back, 1 left as it is\. The undo record for what was left could not be used when TM Toolset last looked\. Switch it back by hand in Windows if it is not wanted\. /);
  assert.deepStrictEqual(res.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
  assert.deepStrictEqual([st.waiting.putBack, res.putBack], [null, null]);
});

test('11. the stick keeps the new counts and the one word, and nothing else: earlier[].of, back.still, applied.lost', () => {
  const { cleanEntry } = require('../../src/main/lowspec/store');
  const AT = Date.UTC(2026, 11, 29, 10, 0, 0);
  const e = cleanEntry({ applied: { at: AT, record: REC, done: 2, lost: 'gone' }, back: { at: AT + 60000, back: 1, left: 1, still: 1, open: true }, earlier: [{ at: AT - 60000, done: 1, of: 2, record: L.REC_A, lost: '' }] });
  assert.deepStrictEqual([e.applied.lost, e.back.still, e.earlier[0].done, e.earlier[0].of], ['gone', 1, 1, 2]);
  // A word that is not one of the three, a count that cannot be: dropped, or brought into line.
  const odd = cleanEntry({ applied: { at: AT, record: REC, done: 2, lost: 'C:\\Users\\Alex Rowan' }, back: { at: AT + 60000, back: 1, left: 1, still: 9, open: true }, earlier: [{ at: AT - 60000, done: 3, of: 1, record: L.REC_A }] });
  assert.deepStrictEqual([odd.applied.lost, odd.back.still, odd.earlier[0].of], ['', 1, 3]);
  // A stick written before these were kept: "left" stands in for "still", and "of" is what was noted.
  const old = cleanEntry({ applied: { at: AT, record: REC, done: 2 }, back: { at: AT + 60000, back: 1, left: 1, open: true }, earlier: [{ at: AT - 60000, done: 2, record: L.REC_A }] });
  assert.deepStrictEqual([old.applied.lost, old.back.still, old.earlier[0].of], ['', 1, 2]);
  // No Apply's record, no word.
  assert.strictEqual(cleanEntry({ applied: { at: AT, done: 0, lost: 'gone' } }).applied.lost, '');
});

// 12. The same on the REAL script (the whole-run sweep's new cases), held to the made-up PC's own truth.
const rowsOf = (snap, re) => String(snap).split('\n').filter((l) => re.test(l)).join('\n');
const EDGE = /\\edge :: /, EFFECTS = /^hku\|/;
test('12. the checker\u2019s first sequence on the real script (Apply two; the person signs out; put back leaves one; sign in, Refresh, a second Apply): one of the first Apply\u2019s settings is still changed, and every line counts ONE, past a restart', { skip }, async () => {
  for (const key of ['part-two/off/True', 'part-two/on/False', 'part-two-unread/off/False']) {
    const { o, steps, at, faults } = await wholeRun(key);
    assert.deepStrictEqual(faults, [], key);
    const i = o.steps.findIndex((x) => x.op === 'applyB');
    const truth = o.steps[i].t.snap;
    assert.strictEqual(rowsOf(truth, EDGE), rowsOf(o.v0, EDGE), key + ': Edge was put back');
    assert.notStrictEqual(rowsOf(truth, EFFECTS), rowsOf(o.v0, EFFECTS), key + ': the one-person setting is still changed');
    const s = at('step ' + (i + 1) + ' (applyB)');
    assert.match(s.w.extra.result.join('\n'), /Done on this PC: 1 low-spec change, 1 earlier change not put back\./, key);
    assert.ok(s.w.extra.report.includes('Earlier in this visit we switched off 1 other thing this computer does not need.'), key + ': ' + s.w.extra.report.join(' | '));
    for (const later of steps.slice(steps.indexOf(s))) assert.doesNotMatch(later.all, /2 earlier|2 other things|the 2 changes (?:TM Toolset|it) made/, key + ', ' + later.where + ': the change that was put back is counted as not put back');
  }
});

test('12. the other order on the real script (put back leaves one; a restart; a new before reading): one change is still counted, and never two', { skip }, async () => {
  const { o, steps, at, faults } = await wholeRun('part-before/off/True');
  assert.deepStrictEqual(faults, []);
  const i = o.steps.findIndex((x) => x.op === 'before');
  assert.notStrictEqual(rowsOf(o.steps[i].t.snap, EFFECTS), rowsOf(o.v0, EFFECTS), 'the one-person setting is still changed');
  const s = at('step ' + (i + 1) + ' (before)');
  assert.deepStrictEqual(s.w.status, [], 'the new run has no Apply of its own');
  assert.match(s.w.extra.result.join('\n'), /Done on this PC: 1 earlier change not put back\./);
  assert.deepStrictEqual(s.w.extra.report, ['We switched off 1 thing this computer does not need.']);
  assert.strictEqual(s.w.offered, true, 'put back is still offered for the record');
  for (const later of steps.slice(steps.indexOf(s))) assert.doesNotMatch(later.all, /2 earlier|2 things|the 2 changes (?:TM Toolset|it) made/, later.where);
  // In the end the person is signed in and the record is put back: nothing is left.
  const end = steps[steps.length - 1];
  assert.strictEqual(o.steps[o.steps.length - 1].t.snap, o.v0, 'every setting is as it was');
  assert.doesNotMatch(end.w.extra.result.join('\n'), /earlier change/);
  assert.deepStrictEqual(end.w.extra.report, []);
});

test('12. the checker\u2019s second sequence on the real script (Apply two, the undo folder removed, Refresh): from then on nothing says the undo record was saved; the Syncro note says to switch the changes back by hand', { skip }, async () => {
  const { o, steps, at, faults } = await wholeRun('gone/off/False');
  assert.deepStrictEqual(faults, []);
  // Removed, and not yet read: the stick's memory stands, in the past tense.
  assert.match(at('step 4 (status)').w.extra.result.join('\n'), /Low-spec PC: 2 changes made\. Undo record was saved on the PC when the changes were made\./);
  const s = at('step 5 (list)');
  assert.strictEqual(o.steps[4].recA.file, false, 'the record\u2019s file is gone from the made-up PC');
  assert.notStrictEqual(rowsOf(o.steps[4].t.snap, EDGE), rowsOf(o.v0, EDGE), 'and its changes are still in place');
  for (const later of steps.slice(steps.indexOf(s))) {
    assert.doesNotMatch(later.all, /Undo record (?:was )?saved on the PC|The undo record (?:is|was) saved on this PC/, later.where);
    assert.match(later.w.extra.result.join('\n'), /Low-spec PC: 2 changes made\. The undo record for them could not be used when TM Toolset last looked\. Switch them back by hand in Windows if they are not wanted\./, later.where);
    assert.strictEqual(later.w.offered, false, later.where + ': \u201cPut everything back\u201d is not held out for it');
  }
});

test('12. somebody else switches System Restore off (or Windows deletes our restore point) while the Apply\u2019s card is on screen: the card names the restore point only \u201cif Windows still has it\u201d', { skip }, async () => {
  for (const key of ['sr-off-outside/on/True', 'point-gone/on/True', 'point-gone/off/True']) {
    const { o, steps, at, faults } = await wholeRun(key);
    assert.deepStrictEqual(faults, [], key);
    // The Apply's own reply: Windows has only just made it.
    assert.match(at('step 1 (applyA)').w.reply.join('\n'), /The undo record is saved on this PC, and a System Restore point was made at \d\d:\d\d\./, key);
    assert.strictEqual(o.steps[0].t.mine, 1, key);
    // From then on the card says it as the status line does.
    const card = at('step 2 (list)').w.extra.card.join('\n');
    assert.match(card, /The undo record is saved on this PC\. A System Restore point was made at \d\d:\d\d\. It can be used only if Windows still has it\./, key);
    const s = at('step 4 (status)');
    assert.strictEqual(o.steps[3].t.mine, 0, key + ': no restore point of ours is left on the made-up PC');
    for (const later of steps.slice(steps.indexOf(s))) assert.doesNotMatch(later.all, /and a System Restore point was made at|System Restore point made (?:at \d\d:\d\d|before the changes)(?!, if Windows still has it)/, key + ', ' + later.where);
  }
});
