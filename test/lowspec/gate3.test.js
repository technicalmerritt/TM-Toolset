'use strict';
// Low-spec PC: the two wording faults the last check of round six found.
// 1. A count stated as fact: the list counted every row a record lists, done or
//    not, so "TM Toolset changed 3 settings" was said of an Apply that was
//    stopped before its first setting; and it was said even while the outcome
//    of the call was not known.
// 2. The effects card blamed Windows ("the setting did not stay") for a
//    setting the Apply never made, because it was stopped first.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { LS, PWSH, SID, runPs } = require('./helpers');
const { rig, read, MIN, REC } = require('./ipc-rig');
const C = require(path.join(LS, 'catalogue'));

const tick = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise((f) => setImmediate(f)); };
async function ready() {
  const r = rig();
  await r.call('lowspec:status');
  await read(r, 'before');
  await r.call('lowspec:list');
  return r;
}

test('the record list hands main the finished changes of a record beside its rows; an answer without it, or one that cannot be true, counts every row as before', () => {
  const rec = (over) => Object.assign({ id: REC, at: 1798541100, state: 'open', rows: 3 }, over);
  const got = (over) => C.cleanList({ ok: true, records: [rec(over)] }).records[0];
  assert.deepStrictEqual(got({ done: 1 }), { id: REC, at: 1798541100000, state: 'open', rows: 3, done: 1 });
  assert.strictEqual(got({ done: 0 }).done, 0);
  assert.strictEqual(got({}).done, 3, 'an older script does not say');
  for (const bad of [4, -1, 1.5, '2', null]) assert.strictEqual(got({ done: bad }).done, 3, String(bad));
});

test('"Put everything back" is offered with the count of finished changes, not of rows: an Apply stopped after one of three settings is "1 setting", and one stopped before its first is not "3 settings"', async () => {
  for (const [done, want] of [[1, 1], [0, 0], [3, 3]]) {
    const r = await ready();
    r.env.records = [{ id: REC, at: Math.floor(r.clock.now() / 1000) - 60, state: 'open', rows: 3, done }];
    const list = (await r.call('lowspec:list')).data;
    assert.strictEqual(list.putBack.id, REC);
    assert.strictEqual(list.putBack.count, want, 'done ' + done);
    const st = (await r.call('lowspec:status')).data;
    assert.strictEqual(st.waiting.putBack.count, want, 'status, done ' + done);
  }
});

test('while the outcome of an Apply is not known the offer carries no count at all (the page, the list and the result), and it has one again once the PC has been read', async () => {
  const r = await ready();
  r.env.applyNoAnswer = 'record';
  r.env.checkRaw = { ok: false, error: 'record', why: 'busy' };
  const res = await r.call('lowspec:apply', { ids: ['edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(res.ok, false);
  r.env.applyNoAnswer = '';
  const st = (await r.call('lowspec:status')).data;
  assert.ok(st.unsure, 'the gate is up');
  assert.deepStrictEqual([st.waiting.putBack.id, st.waiting.putBack.count], [REC, null]);
  const list = (await r.call('lowspec:list')).data;
  assert.deepStrictEqual([list.putBack.id, list.putBack.count], [REC, null]);
  const result = (await r.call('lowspec:result')).data;
  assert.deepStrictEqual([result.putBack.id, result.putBack.count], [REC, null]);
  assert.doesNotMatch(JSON.stringify([st.waiting, list.putBack, result.putBack]), /"count":\d/);
  // Refresh reads the record: Edge was set, see-through windows was not reached.
  r.env.records = [{ id: REC, at: r.env.records[0].at, state: 'open', rows: 2, done: 1 }];
  r.env.checkRaw = (id) => ({ ok: true, id, state: 'open', loaded: true, sameUser: true, rows: [
    { kind: 'fixed', id: 'edge-bg', scope: 'machine', set: true, part: false, read: true, done: true, running: false },
    { kind: 'fixed', id: 'effects', scope: 'user', set: false, part: false, read: true, done: false, running: null },
  ] });
  await r.clock.advance(MIN);
  assert.strictEqual((await r.call('lowspec:list')).ok, true);
  await tick();
  const after = (await r.call('lowspec:status')).data;
  assert.strictEqual(after.unsure, null, 'settled');
  assert.strictEqual(after.waiting.putBack.count, 1, 'the one change the record notes as made');
});

test('the page says no count while the outcome is not known, and does not call a record with no finished change "a change that has not been put back"', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(LS, '..', '..', 'renderer', 'lowspec-ui.js'), 'utf8');
  assert.match(src, /pb\.count === null \? notKnown\(pb\.date\) \+ '\.'/);
  assert.match(src, /How many settings are changed now is not known/);
  assert.doesNotMatch(src, /made a change on this PC that has not been put back/);
});

test('after the restart, a setting the Apply never reached is not blamed on Windows: nothing is said of it; one it had started says only part was made; one that could not be read in full is "could not be checked"', async () => {
  const r = await ready();
  const res = await r.call('lowspec:apply', { ids: ['widgets', 'edge-bg', 'effects'], restorePoint: false });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  r.env.checkRaw = (id) => ({ ok: true, id, state: 'open', loaded: true, sameUser: true, rows: [
    { kind: 'fixed', id: 'widgets', scope: 'machine', set: false, part: false, read: false, done: true, running: false },
    { kind: 'fixed', id: 'edge-bg', scope: 'machine', set: false, part: true, read: true, done: false, running: false },
    { kind: 'fixed', id: 'effects', scope: 'user', set: false, part: false, read: true, done: false, running: null },
  ] });
  await r.clock.advance(5 * MIN);
  const { restarted } = require('./ipc-rig');
  const r2 = restarted(r, {});
  r2.env.checkRaw = r.env.checkRaw;
  await r2.call('lowspec:status');
  await tick();
  const s = (await r2.call('lowspec:status')).data;
  const texts = s.effects.checks.map((c) => c.state + ': ' + c.text);
  assert.deepStrictEqual(texts, [
    'unknown: Widgets: could not be checked',
    'bad: Microsoft Edge: only part of this setting was made before the changes stopped. \u201cPut everything back\u201d undoes that part.',
  ], JSON.stringify(texts));
  assert.doesNotMatch(JSON.stringify(s.effects), /See-through|did not stay/);
});

test('a setting the record notes as made and that no longer reads as set is still said as before ("the setting did not stay")', () => {
  const ref = { kind: 'fixed', id: 'effects', scope: 'user' };
  assert.deepStrictEqual(C.checkText(ref, 'See-through windows and animations', { set: false, running: null, done: true, part: false }), { state: 'bad', text: 'See-through windows and animations: the setting did not stay. Windows or the program switched it back.' });
  assert.deepStrictEqual(C.checkText(ref, 'See-through windows and animations', { set: false, running: null, done: true, part: true }).state, 'bad');
});

test('the real script: the list counts only the rows a record notes as changed (an Apply stopped before a setting leaves its row in the record, not done)', { skip: PWSH ? false : 'TM_TEST_PWSH is not set' }, () => {
  const out = runPs(`
$sid = $global:Sid
Fake-MakeKey 'HKU' $sid
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
Fake-Put 'HKU' ($sid + '\\Control Panel\\Desktop\\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
Fake-MakeKey 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced')
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
$ctx = @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow }
$plan = @{ sid = $sid; app = '0.97.0'; restorePoint = $false; reading = $null; rows = @(@{ kind = 'fixed'; id = 'edge-bg' }, @{ kind = 'fixed'; id = 'effects' }) }
$a = Invoke-LsApply $plan $ctx
$full = @(Get-LsRecords)
# The same record as an Apply stopped after its first setting leaves it: the second row not noted as done.
$r = Read-LsRecord $a.record
$rec = $r.record
@($rec.rows)[1].ok = $false
[void](Save-LsRecord $rec)
$part = @(Get-LsRecords)
Out-Test @{ record = $a.record; full = @($full | ForEach-Object { @{ rows = $_.rows; done = $_.done } }); part = @($part | ForEach-Object { @{ rows = $_.rows; done = $_.done } }) }
`).out;
  assert.ok(out.record, JSON.stringify(out));
  assert.deepStrictEqual(out.full, [{ rows: 2, done: 2 }]);
  assert.deepStrictEqual(out.part, [{ rows: 2, done: 1 }]);
});
