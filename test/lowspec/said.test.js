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
  const BACK = 'The undo record can no longer be found on this PC, so TM Toolset cannot put these changes back, and cannot tell what is still switched off. Nothing was put back. To undo them, switch each setting back on by hand in Windows, or use a System Restore point if one was made.';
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
