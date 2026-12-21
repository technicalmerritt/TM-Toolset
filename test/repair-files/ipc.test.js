'use strict';

// Repair Windows files (Stage 3): bootRepair:check's check id and
// bootRepair:repairFiles / bootRepair:cancel, with a fake ipcMain, a fake
// PowerShell runner, a fake dialog, a fake installer library and a fake clock.
// TEST CODE, never shipped.
//
// Run: node --test test/repair-files/ipc.test.js
// All data is made up. NOTHING HERE HAS RUN ON WINDOWS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./main-fixtures.js');

const { rules, world, makeSender, deferred, tick, sleep, checkResult, library, isoEntry, filesResult } = F;
const LIMIT = 6.5 * 60 * 60 * 1000;

// Everything that is a path, a file name or the tools' own words.
const SECRET = /[A-Za-z]:\\|\\\\|\.iso\b|Win11_26H2|restore operation|Resource Protection|GLOBALROOT|Samsung|examplefilter|oem41|BBBBBBBB|Volume\{/i;
// What the page and the note may not carry either (the drive model is allowed there: the sample shows it).
const PAGE_SECRET = /[A-Za-z]:\\|\\\\|\.iso\b|Win11_26H2|restore operation|Resource Protection|GLOBALROOT|examplefilter|oem41|BBBBBBBB|Volume\{/i;
const logsClean = (w) => assert.doesNotMatch(w.logs.join('\n'), SECRET, w.logs.join('\n'));

async function ready(opts) {
  const w = world(opts);
  const c = await w.checkNow();
  assert.ok(c.ok, JSON.stringify(c));
  return { w, c, id: c.data.checkId };
}

test('the check answers with a check id and fileRepair, never a path or the ISO name', async () => {
  const { w, c } = await ready();
  assert.match(c.data.checkId, /^[0-9a-f]{32}$/);
  assert.equal(c.data.fileRepair.available, true);
  assert.equal(c.data.fileRepair.source, 'Windows 11 26H2');
  assert.ok(c.data.fileRepair.ask && c.data.fileRepair.ask.message.startsWith('This runs Windows\' own file repair'));
  assert.doesNotMatch(JSON.stringify(c.data), /[A-Za-z]:\\\\|\.iso\b|Win11_26H2/);
  logsClean(w);
  w.done();
});

test('a stopped check gives no check id; a check with no facts says check-incomplete', async () => {
  let w = world();
  w.check = () => checkResult({ stopped: true });
  let c = await w.checkNow();
  assert.ok(c.ok);
  assert.equal(c.data.checkId, undefined);
  w.done();
  w = world();
  w.check = () => { const r = checkResult(); delete r.facts; return r; };
  c = await w.checkNow();
  assert.ok(c.data.checkId);
  assert.equal(c.data.fileRepair.why, 'check-incomplete');
  assert.equal(c.data.fileRepair.available, false);
  const r = await w.repair(c.data.checkId);
  assert.equal(r.code, 'check-incomplete');
  assert.equal(w.dialogs.length, 0);
  assert.equal(w.filesCalls().length, 0);
  w.done();
});

test('happy path: main\'s dialog, the engine\'s arguments, the card, the logs', async () => {
  const { w, id } = await ready();
  const page = makeSender();
  const r = await w.repair(id, page);
  assert.ok(r.ok, JSON.stringify(r));
  // main's own dialog, with its own tick
  assert.equal(w.dialogs.length, 1);
  const q = w.dialogs[0];
  assert.equal(q.message, 'Repair Windows files on disk 2?');
  assert.deepEqual(q.buttons, ['Cancel', 'Repair Windows files']);
  assert.equal(q.checkboxLabel, 'I have an image or a copy of the customer\'s data');
  assert.equal(q.checkboxChecked, false);
  assert.equal(q.defaultId, 0);
  assert.equal(q.cancelId, 0);
  // the engine
  const calls = w.filesCalls();
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(w.argOf(call, '-Mode'), 'repairfiles');
  assert.equal(w.argOf(call, '-IsoPath'), F.ISO_DIR + '\\' + F.ISO_FILE);
  assert.ok(w.argOf(call, '-CancelFile').startsWith(path.join(w.tmp, 'tm-winfiles-')));
  assert.equal(w.argOf(call, '-BackupRoot'), 'D:\\TM Toolset\\TM-Toolset-Data\\boot-repair-backups');
  assert.equal(call.timeoutMs, LIMIT);
  assert.ok(!call.scriptArgs.includes('-Fresh') || w.argOf(call, '-Fresh') === '0');
  // the answer
  assert.equal(r.data.card.headline, 'Windows file repair ran to the end');
  assert.equal(r.data.card.rows[0].text, 'Windows found 14 damaged parts and repaired all of them.');
  assert.equal(r.data.wrote, true);
  assert.doesNotMatch(JSON.stringify(r.data.card) + JSON.stringify(r.data.noteLines), PAGE_SECRET);
  assert.doesNotMatch(r.data.tail.dism + r.data.tail.sfc, /[A-Za-z]:\\|\\\\/);
  assert.match(r.data.tail.dism, /The restore operation completed successfully\./, 'the tools\' words reach the page that asked');
  // keep awake, release, tidy, no cancel file left
  assert.equal(w.awake, 1);
  assert.equal(w.released, 1);
  assert.equal(w.dismounts.length, 0, 'the engine released the ISO itself');
  assert.deepEqual(w.cancelFiles(), []);
  assert.equal(w.reg.isBusy(), false);
  assert.equal(w.reg.busyKind(), '');
  // logs: codes, counts and minutes only
  const logs = w.logs.join('\n');
  assert.match(logs, /^bootrepair \| files start \| {2}\| mode bench, disk 2, build 26300, iso 26300, level yes$/m);
  assert.match(logs, /^bootrepair \| files \| ok \| disk 2, stage done, dism repaired, sfc fixed, found 14, fixed 14, cannot 0, repaired 5, stopped no, mins 43, ms \d+$/m);
  logsClean(w);
  w.done();
});

test('the check id is single use and lasts 10 minutes', async () => {
  let { w, id } = await ready();
  assert.ok((await w.repair(id)).ok);
  let again = await w.repair(id);
  assert.equal(again.code, 'no-check');
  assert.equal(again.error, rules.MESSAGES['no-check']);
  assert.equal(w.filesCalls().length, 1);
  w.done();
  ({ w, id } = await ready());
  w.now += 11 * 60 * 1000;
  again = await w.repair(id);
  assert.equal(again.code, 'no-check');
  assert.equal(w.dialogs.length, 0);
  assert.equal(w.filesCalls().length, 0);
  for (const bad of ['', 'nope', 'A'.repeat(32), null, undefined, { x: 1 }, '0'.repeat(32)]) {
    const r = await w.h['bootRepair:repairFiles']({ sender: makeSender() }, { checkId: bad });
    assert.equal(r.code, 'no-check', String(bad));
  }
  const r = await w.h['bootRepair:repairFiles']({ sender: makeSender() }, null);
  assert.equal(r.code, 'no-check');
  assert.equal(w.filesCalls().length, 0);
  w.done();
});

test('the check runs out while main\'s dialog is open: nothing runs', async () => {
  const { w, id } = await ready();
  w.onDialog = () => { w.now += 11 * 60 * 1000; };
  const r = await w.repair(id);
  assert.equal(r.code, 'no-check');
  assert.equal(w.filesCalls().length, 0);
  assert.equal(w.awake, 0);
  w.done();
});

test('switched off: no check id, no button, and the channel refuses', async () => {
  const was = rules.HAS_FILE_REPAIR;
  rules.HAS_FILE_REPAIR = false;
  try {
    const w = world();
    const c = await w.checkNow();
    assert.ok(c.ok);
    assert.equal(c.data.checkId, undefined);
    assert.equal(c.data.fileRepair.shown, false);
    const r = await w.repair('a'.repeat(32));
    assert.equal(r.code, 'no-check');
    assert.equal(w.filesCalls().length, 0);
    w.done();
  } finally { rules.HAS_FILE_REPAIR = was; }
});

test('main\'s dialog declined, unticked, missing or broken: nothing runs, the check stays usable', async () => {
  const { w, id } = await ready();
  w.answer = { response: 0, checkboxChecked: true };
  let r = await w.repair(id);
  assert.equal(r.ok, false);
  assert.equal(r.cancelled, true);
  assert.equal(r.code, 'cancelled');
  assert.equal(r.checkUsed, false);
  w.answer = { response: 1, checkboxChecked: false };
  r = await w.repair(id);
  assert.equal(r.cancelled, true, 'the button without the tick does not count');
  w.answer = new Error('no window');
  r = await w.repair(id);
  assert.equal(r.code, 'no-dialog');
  assert.equal(w.filesCalls().length, 0);
  assert.equal(w.awake, 0);
  assert.equal(w.reg.isBusy(), false);
  assert.match(w.logs.join('\n'), /files \| cancelled \| disk 2$/m);
  // the same check id still works once the dialog says yes
  w.answer = { response: 1, checkboxChecked: true };
  r = await w.repair(id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.filesCalls().length, 1);
  w.done();
  const w2 = world({ noDialog: true });
  const c2 = await w2.checkNow();
  r = await w2.repair(c2.data.checkId);
  assert.equal(r.code, 'no-dialog');
  assert.equal(w2.filesCalls().length, 0);
  w2.done();
});

test('busy and other jobs: refused before the dialog, and again after it', async () => {
  let { w, id } = await ready();
  w.other = true;
  let r = await w.repair(id);
  assert.equal(r.code, 'other-job');
  assert.equal(w.dialogs.length, 0);
  w.other = false;
  // another job starts while the question is on screen
  w.onDialog = () => { w.other = true; };
  r = await w.repair(id);
  assert.equal(r.code, 'other-job');
  assert.equal(w.filesCalls().length, 0);
  w.onDialog = null; w.other = false;
  // a second press while the question is open
  let second = null;
  w.onDialog = async () => { w.onDialog = null; second = await w.repair(id); };
  r = await w.repair(id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(second.code, 'busy');
  assert.equal(second.error, rules.CHECK_MESSAGES.busy);
  assert.equal(w.filesCalls().length, 1);
  w.done();
  // busy while the engine runs: a second repair and a check are refused, and other screens hear 'files'
  ({ w, id } = await ready());
  const hold = deferred();
  w.files = async (args) => { args.onProgress('#writing'); args.onProgress('dism: Mending'); await hold.promise; return filesResult(); };
  const running = w.repair(id);
  await tick(); await tick();
  assert.equal(w.reg.isBusy(), true);
  assert.equal(w.reg.busyKind(), 'files');
  assert.equal((await w.repair(id)).code, 'busy');
  assert.equal((await w.h['bootRepair:check'](null, { planId: w.lastPlanId })).code, 'busy');
  assert.equal((await w.h['bootRepair:scan']()).code, 'busy');
  hold.resolve();
  assert.ok((await running).ok);
  assert.equal(w.reg.isBusy(), false);
  w.done();
});

test('availability is worked out again in main: a hibernated disk is refused before the dialog', async () => {
  const w = world();
  w.check = () => checkResult({ facts: { hibernated: 'yes' } });
  const c = await w.checkNow();
  assert.equal(c.data.fileRepair.why, 'hibernated');
  const r = await w.repair(c.data.checkId);
  assert.equal(r.code, 'hibernated');
  assert.equal(r.error, rules.MESSAGES.hibernated);
  assert.equal(w.dialogs.length, 0);
  assert.equal(w.filesCalls().length, 0);
  w.done();
});

test('the library changes: before the dialog, during it, or the ISO is on the customer\'s drive', async () => {
  let { w, id } = await ready();
  w.lib = library([isoEntry({ size: 7340032001 })]);
  let r = await w.repair(id);
  assert.equal(r.code, 'iso-missing', 'same name, different size: not the ISO the check chose');
  assert.equal(w.dialogs.length, 0);
  w.lib = library([]);
  r = await w.repair(id);
  assert.equal(r.code, 'no-iso');
  assert.match(r.error, /It needs Windows 11 26H2, 64-bit\./);
  w.lib = new Error('stick gone');
  r = await w.repair(id);
  assert.equal(r.code, 'no-iso');
  w.lib = library();
  w.onDialog = () => { w.lib = library([isoEntry({ file: 'Other_26H2.iso' })]); };
  r = await w.repair(id);
  assert.equal(r.code, 'iso-missing');
  assert.equal(w.filesCalls().length, 0);
  w.done();
  // the ISO on E: (the customer's Windows): the check already says so, and the repair refuses
  w = world();
  w.lib = library([isoEntry({ path: 'E:\\Installers\\' + F.ISO_FILE })]);
  const c = await w.checkNow();
  assert.equal(c.data.fileRepair.why, 'iso-on-target');
  r = await w.repair(c.data.checkId);
  assert.equal(r.code, 'iso-on-target');
  assert.equal(w.filesCalls().length, 0);
  logsClean(w);
  w.done();
  // a library record with a bad path is never used
  w = world();
  w.lib = library([isoEntry({ path: '\\\\server\\share\\' + F.ISO_FILE }), isoEntry({ path: 'D:\\TM-Tools\\Installers\\renamed.iso' })]);
  const c2 = await w.checkNow();
  assert.equal(c2.data.fileRepair.why, 'no-iso');
  w.done();
});

test('progress goes only to the page that asked, as step ids, stop states, minutes and percent', async () => {
  const { w, id } = await ready();
  const page = makeSender();
  const other = makeSender();
  w.files = async (args) => {
    for (const l of ['recheck: Checking the disk again', 'iso: Opening D:\\TM-Tools\\Installers\\' + F.ISO_FILE, '#iso-mounted', '#writing',
      'dism: Mending', 'dism: Still working: 12 min, 40%', 'secret: C:\\Users\\Someone', 'sfc: Checking', 'sfc: Still working: 3 min', 'tidy: Tidying up', '#iso-released']) args.onProgress(l);
    return filesResult();
  };
  const r = await w.repair(id, page);
  assert.ok(r.ok);
  void other;
  assert.equal(w.winSent.filter((x) => x.ch === 'bootRepair:progress').length, 0, 'not to the main window');
  const p = page.sent.map((x) => { assert.equal(x.ch, 'bootRepair:progress'); return x.p; });
  assert.deepEqual(p.map((x) => x.step), ['recheck', 'iso', 'dism', 'dism', 'sfc', 'sfc', 'tidy']);
  assert.ok(p.every((x) => x.msg === ''), 'never the engine\'s words');
  assert.deepEqual(p.map((x) => x.stop), ['now', 'now', 'after-step', 'after-step', 'none', 'none', 'none']);
  assert.deepEqual(p.map((x) => x.canCancel), [true, true, false, false, false, false, false]);
  assert.deepEqual(p.map((x) => [x.mins, x.pct]), [[-1, -1], [-1, -1], [-1, -1], [12, 40], [-1, -1], [3, -1], [-1, -1]]);
  assert.doesNotMatch(JSON.stringify(page.sent), PAGE_SECRET);
  w.done();
});

test('a page that has gone away does not break the run', async () => {
  const { w, id } = await ready();
  const page = makeSender();
  page.destroyed = true;
  const r = await w.repair(id, page);
  assert.ok(r.ok);
  assert.equal(page.sent.length, 0);
  w.done();
});

test('Stop before the disk is changed: the cancel file, and nothing changed', async () => {
  const { w, id } = await ready();
  assert.deepEqual((await w.cancel()).data, { idle: true });
  const hold = deferred();
  w.files = async (args) => { args.onProgress('iso: Opening'); await hold.promise; return { ok: false, code: 'cancelled', stage: 'iso', wrote: false, stopped: false, left: false }; };
  const running = w.repair(id);
  await tick(); await tick();
  const s = await w.cancel();
  assert.deepEqual(s, { ok: true, data: { cancelled: true } });
  const cf = w.argOf(w.filesCalls()[0], '-CancelFile');
  assert.ok(fs.existsSync(cf));
  hold.resolve();
  const r = await running;
  assert.equal(r.ok, false);
  assert.equal(r.cancelled, true);
  assert.equal(r.code, 'cancelled');
  assert.equal(r.checkUsed, true);
  assert.ok(!fs.existsSync(cf), 'the cancel file is removed');
  assert.match(w.logs.join('\n'), /files stop \| requested \| stage iso$/m);
  assert.match(w.logs.join('\n'), /files \| cancelled \| disk 2, ms \d+$/m);
  assert.equal(w.released, 1);
  w.done();
});

test('Stop during DISM waits for DISM and skips SFC; during SFC it is too late', async () => {
  let { w, id } = await ready();
  let hold = deferred();
  w.files = async (args) => {
    args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('dism: Mending');
    await hold.promise;
    args.onProgress('#iso-released');
    return filesResult({ stage: 'dism', stopped: true, dism: { ran: true, exit: '00000000', outcome: 'clean', found: 0, fixed: 0, mins: 26 }, sfc: { ran: false, exit: '', outcome: 'stopped', cannot: -1, repaired: -1, mins: 0 } });
  };
  const page = makeSender();
  let running = w.repair(id, page);
  await tick(); await tick();
  let s = await w.cancel();
  assert.deepEqual(s, { ok: true, data: { afterStep: true } });
  assert.ok(fs.existsSync(w.argOf(w.filesCalls()[0], '-CancelFile')));
  hold.resolve();
  let r = await running;
  assert.ok(r.ok);
  assert.equal(r.data.card.headline, 'Windows file repair was stopped after the first step');
  assert.equal(r.data.card.rows[1].text, 'Not run, because you stopped it after DISM.');
  assert.match(w.logs.join('\n'), /files stop \| requested \| stage dism$/m);
  assert.match(w.logs.join('\n'), /files \| ok \| disk 2, stage dism, dism clean, sfc stopped, found 0, fixed 0, stopped yes, mins 26, ms \d+$/m);
  w.done();
  ({ w, id } = await ready());
  hold = deferred();
  w.files = async (args) => { args.onProgress('#writing'); args.onProgress('dism: x'); args.onProgress('sfc: Checking'); await hold.promise; return filesResult(); };
  running = w.repair(id);
  await tick(); await tick();
  s = await w.cancel();
  assert.deepEqual(s, { ok: true, data: { tooLate: true } });
  assert.deepEqual(w.cancelFiles(), [], 'no cancel file during SFC');
  hold.resolve();
  r = await running;
  assert.ok(r.ok);
  w.done();
});

test('the engine is lost after it started writing: main\'s own card, the ISO released, the tidy run', async () => {
  const { w, id } = await ready();
  w.files = async (args) => {
    args.onProgress('iso: Opening'); args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('dism: Mending');
    w.now += 40 * 60 * 1000;
    args.onProgress('sfc: Checking');
    w.now += 5 * 60 * 1000;
    throw new Error('Timed out after 23400000 ms. Output: C:\\Windows\\Logs\\CBS\\CBS.log The restore operation');
  };
  const tidyBefore = w.tidies();
  const r = await w.repair(id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.card.headline, 'Windows file repair did not finish');
  assert.equal(r.data.card.rows[0].name, 'DISM, 40 min');
  assert.equal(r.data.card.rows[1].text, 'TM Toolset lost track of it before it finished. The state of Windows on the disk is not known.');
  assert.equal(r.data.card.rows[1].name, 'SFC, 5 min');
  assert.equal(r.data.card.next, 'press Look again, then Check this Windows, before trying anything else on this disk.');
  assert.deepEqual(w.dismounts, [F.ISO_DIR + '\\' + F.ISO_FILE], 'main releases the ISO the engine mounted');
  assert.equal(w.tidies(), tidyBefore + 1, 'the engine\'s own tidy runs');
  assert.equal(w.released, 1);
  assert.deepEqual(w.cancelFiles(), []);
  assert.match(w.logs.join('\n'), /files \| failed \| code timeout, disk 2, stage sfc, ms \d+$/m);
  logsClean(w);
  // the next check of this disk (a fresh scan: the plan ran out meanwhile) says a repair was run on it
  const c = await w.checkNow();
  assert.equal(c.data.noteLines.closing, 'The check itself changed nothing. A Windows file repair was run on this disk earlier: see its own note.');
  w.done();
});

test('the engine fails before writing: a plain refusal, nothing released that was never mounted', async () => {
  let { w, id } = await ready();
  w.files = async (args) => { args.onProgress('recheck: x'); throw new Error('Script failed. Output: D:\\TM-Tools\\x'); };
  let r = await w.repair(id);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'files-failed');
  assert.equal(r.checkUsed, true);
  assert.equal(r.error, rules.MESSAGES['files-failed']);
  assert.deepEqual(w.dismounts, []);
  assert.equal(w.released, 1);
  logsClean(w);
  w.done();
  ({ w, id } = await ready());
  w.files = async () => { throw new Error('Timed out'); };
  r = await w.repair(id);
  assert.equal(r.code, 'timeout');
  assert.match(r.error, /Nothing on the customer's disk was changed/);
  w.done();
  // the engine's own refusal (it checked the disk again): its sentence, never "changed"
  ({ w, id } = await ready());
  w.files = async () => ({ ok: false, code: 'changed', stage: 'preflight', wrote: false, left: false });
  r = await w.repair(id);
  assert.equal(r.code, 'changed');
  assert.equal(r.error, rules.MESSAGES.changed);
  w.done();
  ({ w, id } = await ready());
  w.files = async () => ({ ok: false, code: 'made-up-code', stage: 'preflight', wrote: false, left: true });
  const before = w.tidies();
  r = await w.repair(id);
  assert.equal(r.code, 'files-failed');
  assert.equal(w.tidies(), before + 1, 'left: true runs the tidy');
  w.done();
});

test('the engine answers nothing at all after writing during DISM: the DISM "lost" card', async () => {
  const { w, id } = await ready();
  w.files = async (args) => { args.onProgress('#writing'); args.onProgress('dism: x'); return null; };
  const r = await w.repair(id);
  assert.ok(r.ok);
  assert.equal(r.data.card.rows[0].pill[0], 'Not known');
  assert.equal(r.data.card.rows[1].text, 'Not run, because of how the first step ended.');
  assert.match(w.logs.join('\n'), /files \| failed \| code ended, disk 2, stage dism, ms \d+$/m);
  w.done();
});

test('no path, file name or tool output in any log line, whatever the engine says', async () => {
  const { w, id } = await ready();
  w.files = async (args) => {
    args.onProgress('dism: C:\\Windows\\WinSxS and ' + F.ISO_FILE);
    return filesResult({ code: 'D:\\evil', stage: 'C:\\x', dism: { ran: true, outcome: 'C:\\x', found: 'D:\\', fixed: 1, mins: 'x' }, tail: { dism: 'E:\\Windows\\System32 GLOBALROOT', sfc: '\\\\?\\Volume{1}' } });
  };
  const r = await w.repair(id);
  assert.ok(r.ok);
  logsClean(w);
  assert.doesNotMatch(JSON.stringify(r.data.noteLines), PAGE_SECRET);
  assert.doesNotMatch(JSON.stringify(r.data.tail), /[A-Za-z]:\\|\\\\/);
  w.done();
});

test('cancel and progress for an ordinary repair are unchanged by Stage 3', async () => {
  const w = world();
  const s = await w.h['bootRepair:scan']();
  const p = await w.h['bootRepair:plan'](null, { key: s.data.installs[0].key });
  w.files = null;
  const r = await w.h['bootRepair:run'](null, { planId: p.data.planId });
  assert.ok(r.ok || r.code, 'ran');
  assert.ok(w.winSent.every((x) => x.p && typeof x.p.step === 'string'));
  void sleep;
  w.done();
});
