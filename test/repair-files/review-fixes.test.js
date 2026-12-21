'use strict';

// Repair Windows files (Stage 3): tests for the fixes made after the three
// reviews (A1, A2, A3, N1, N2, E2E-2, E2E-4, E2E-8). Fake ipcMain, fake runner,
// fake dialog, fake clock, as in ipc.test.js. TEST CODE, never shipped.
//
// Run: node --test test/repair-files/review-fixes.test.js
// All data is made up. NOTHING HERE HAS RUN ON WINDOWS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const F = require('./main-fixtures.js');

const { rules, world, deferred, tick, sleep, filesResult } = F;
const SECRET = /[A-Za-z]:\\|\\\\|\.iso\b|Win11_26H2|restore operation|Resource Protection|GLOBALROOT|Samsung/i;
const logsClean = (w) => assert.doesNotMatch(w.logs.join('\n'), SECRET, w.logs.join('\n'));
const LINGER = /^leave this PC on and the drive connected: Windows' repair may still be running\./;

async function ready(opts) {
  const w = world(opts);
  const c = await w.checkNow();
  assert.ok(c.ok, JSON.stringify(c));
  return { w, id: c.data.checkId };
}
async function until(fn, ms) {
  const end = Date.now() + (ms || 2000);
  while (Date.now() < end) { if (await fn()) return true; await sleep(5); }
  return false;
}

// ---------- A2: the engine is lost while DISM or SFC may still run ----------

test('A2: engine lost during DISM with its process id known: busy, ISO and working files kept until DISM has gone', async () => {
  let alive = true;
  const seen = [];
  const { w, id } = await ready({ deps: { processAlive: (pid) => { seen.push(pid); return alive; }, lingerPollMs: 5, lingerMs: 60000 } });
  w.files = async (args) => {
    args.onProgress('iso: Opening'); args.onProgress('#iso-mounted'); args.onProgress('#writing');
    args.onProgress('dism: Mending'); args.onProgress('#tool 4242');
    throw new Error('No data returned. Output: C:\\Windows\\Logs\\DISM\\dism.log');
  };
  const tidyBefore = w.tidies();
  const r = await w.repair(id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.card.headline, 'Windows file repair did not finish');
  assert.match(r.data.card.next, LINGER);
  assert.equal(r.data.card.again, false);
  assert.deepEqual(w.dismounts, [], 'the ISO stays open while DISM may still read from it');
  assert.equal(w.tidies(), tidyBefore, 'the working files stay too');
  assert.equal(w.released, 0, 'this PC is kept awake');
  assert.ok(seen.includes(4242), 'it asked about the tool by its process id');
  // Boot repair is busy: another repair and a scan are refused.
  assert.equal((await w.repair(id)).code, 'busy');
  assert.deepEqual((await w.cancel()).data, { tooLate: true }, 'Stop is too late while it waits');
  assert.match(w.logs.join('\n'), /files \| waiting \| code tool-may-run, stage dism$/m);
  // DISM ends: now the ISO is released, the tidy runs and Boot repair is free.
  alive = false;
  assert.ok(await until(() => w.released === 1), 'released after the tool has gone');
  assert.deepEqual(w.dismounts, [F.ISO_DIR + '\\' + F.ISO_FILE]);
  assert.equal(w.tidies(), tidyBefore + 1);
  assert.deepEqual(w.cancelFiles(), []);
  assert.match(w.logs.join('\n'), /files \| tool ended \| $/m);
  const free = await until(async () => { try { return (await w.checkNow()).ok; } catch { return false; } });
  assert.ok(free, 'Boot repair is free again');
  logsClean(w);
  w.done();
});

test('A2: tool may have started but no process id came: main asks by name (tasklist), and gives up after its limit', async () => {
  let running = true;
  let asked = 0;
  let { w, id } = await ready({ deps: { toolsRunning: async () => { asked++; return running; }, lingerPollMs: 5, lingerMs: 60000 } });
  w.files = async (args) => { args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('dism: Mending'); return null; };
  let r = await w.repair(id);
  assert.ok(r.ok);
  assert.match(r.data.card.next, LINGER);
  assert.ok(asked >= 1);
  assert.deepEqual(w.dismounts, []);
  running = false;
  assert.ok(await until(() => w.released === 1));
  assert.equal(w.dismounts.length, 1);
  w.done();
  // tasklist failed (null): taken as still running; the limit runs out, so the
  // ISO is left alone, but Boot repair is freed.
  ({ w, id } = await ready({ deps: { toolsRunning: async () => null, lingerPollMs: 5, lingerMs: 30 } }));
  w.files = async (args) => { args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('sfc: Checking'); return null; };
  r = await w.repair(id);
  assert.match(r.data.card.next, LINGER);
  const start = w.now;
  w.now = start + 60;   // the fake clock passes the limit
  assert.ok(await until(() => w.released === 1));
  assert.deepEqual(w.dismounts, [], 'never released while the tool may still be using it');
  assert.match(w.logs.join('\n'), /files \| gave up waiting \| $/m);
  w.done();
});

test('A2: the tool had already ended (#tool-done) when the engine was lost: the plain card, released at once', async () => {
  const { w, id } = await ready({ deps: { processAlive: () => true, toolsRunning: async () => true } });
  w.files = async (args) => {
    args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('dism: x');
    args.onProgress('#tool 77'); args.onProgress('#tool-done');
    throw new Error('No data returned');
  };
  const r = await w.repair(id);
  assert.ok(r.ok);
  assert.equal(r.data.card.next, 'press Look again, then Check this Windows, before trying anything else on this disk.');
  assert.equal(w.dismounts.length, 1);
  assert.equal(w.released, 1);
  w.done();
});

test('A2: after main\'s own time limit it waits for the killed engine to exit before releasing the ISO', async () => {
  const child = new EventEmitter(); child.exitCode = null; child.signalCode = null;
  const { w, id } = await ready({ deps: { killWaitMs: 5000 } });
  let order = [];
  w.files = async (args) => {
    if (typeof args.onChild === 'function') args.onChild(child);
    args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('dism: x');
    setTimeout(() => { order.push('exit'); child.exitCode = 1; child.emit('exit', 1); }, 40);
    throw new Error('Timed out after 23400000 ms');
  };
  const realDismount = w.dismounts;
  const r = await w.repair(id);
  order = order.concat(realDismount.length ? ['dismount'] : []);
  assert.ok(r.ok);
  assert.deepEqual(order, ['exit', 'dismount'], 'the engine had exited before the ISO was released');
  assert.match(w.logs.join('\n'), /files \| failed \| code timeout, disk 2, stage dism, ms \d+$/m);
  w.done();
});

// ---------- A1: Stop pressed before the engine has started ----------

test('A1: Stop while main is still looking (before its dialog): no dialog, nothing runs, the check stays usable', async () => {
  const gate = deferred();
  let hold = false;
  const { w, id } = await ready({ deps: { libraryEntries: async () => { if (hold) await gate.promise; return F.clone(F.library()); } } });
  hold = true;
  const running = w.repair(id);
  await tick(); await tick();
  assert.deepEqual((await w.cancel()).data, { cancelled: true });
  gate.resolve();
  const r = await running;
  assert.equal(r.ok, false);
  assert.equal(r.stopped, true);
  assert.equal(r.cancelled, true);
  assert.equal(r.checkUsed, false);
  assert.equal(w.dialogs.length, 0, 'main never asked');
  assert.equal(w.filesCalls().length, 0);
  assert.deepEqual(w.cancelFiles(), [], 'the cancel file is removed');
  assert.match(w.logs.join('\n'), /files \| cancelled \| disk 2, stage start$/m);
  hold = false;
  const again = await w.repair(id);
  assert.ok(again.ok, 'the same check id still works: ' + JSON.stringify(again));
  w.done();
});

test('A1: Stop while main\'s dialog is open: a yes is not acted on', async () => {
  const { w, id } = await ready();
  w.onDialog = async () => { await w.cancel(); };
  const r = await w.repair(id);
  assert.equal(r.stopped, true);
  assert.equal(r.checkUsed, false);
  assert.equal(w.filesCalls().length, 0);
  w.done();
});

// ---------- N2: Stop around the moment the disk starts to change ----------

test('N2: between #writing and the DISM step Stop means "after this step"; a Stop just before #writing is kept', async () => {
  let { w, id } = await ready();
  let hold = deferred();
  const sent = [];
  const page = { send: (ch, p) => sent.push(p), isDestroyed: () => false };
  w.files = async (args) => { args.onProgress('iso: Opening'); args.onProgress('#iso-mounted'); args.onProgress('#writing'); await hold.promise; return filesResult(); };
  let running = w.repair(id, page);
  await tick(); await tick();
  assert.deepEqual((await w.cancel()).data, { afterStep: true }, 'stage is still iso, but the disk is being changed');
  hold.resolve();
  assert.ok((await running).ok);
  w.done();
  // Stop reaches main while the engine is opening the ISO; #writing comes next.
  ({ w, id } = await ready());
  hold = deferred();
  const go = deferred();
  w.files = async (args) => { args.onProgress('iso: Opening'); await go.promise; args.onProgress('#writing'); args.onProgress('dism: x'); await hold.promise; return filesResult({ stopped: true, sfc: { ran: false, exit: '', outcome: 'stopped', cannot: -1, repaired: -1, mins: -1 } }); };
  running = w.repair(id);
  await tick(); await tick();
  assert.deepEqual((await w.cancel()).data, { cancelled: true });
  go.resolve(); await tick();
  assert.deepEqual((await w.cancel()).data, { afterStep: true }, 'a second press during DISM is the after-step answer');
  hold.resolve();
  const r = await running;
  assert.equal(r.data.card.headline, 'Windows file repair was stopped after the first step');
  assert.equal(r.data.card.again, false, 'no "run it again" line on a stopped card (E2E-4)');
  w.done();
});

// ---------- E2E-8: main itself fails after the engine answered ----------

test('E2E-8: main fails after the engine answered while the disk was being changed: still a card, never a refusal', async () => {
  const { w, id } = await ready();
  w.files = async (args) => {
    args.onProgress('#iso-mounted'); args.onProgress('#writing'); args.onProgress('dism: x'); args.onProgress('sfc: y');
    // 'then' answers undefined so the await itself does not throw (that is the lost-engine path).
    return new Proxy({}, { get: (t, k) => { if (k === 'then') return undefined; throw new Error('C:\\Users\\Made Up\\bad'); } });
  };
  const r = await w.repair(id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.card.headline, 'Windows file repair did not finish');
  assert.equal(r.data.wrote, true);
  assert.match(w.logs.join('\n'), /files \| failed \| code files-lost, disk 2$/m);
  logsClean(w);
  w.done();
});

// ---------- rules: Next lines, the SFC skip reason, the path scrub ----------

const REC = F.record({}, F.benchPlan());
const AV = rules.filesAvailability(REC, F.library());
const card = (over, opts) => rules.publicFiles(rules.cleanFilesResult(filesResult(over)), REC, AV, opts).card;
const NOSFC = { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: -1 };

test('E2E-2: DISM outcomes that skip SFC never say "put the drive back"', () => {
  const v = card({ ok: false, dism: { ran: true, exit: 'C1420127', outcome: 'version', found: -1, fixed: -1, mins: 1 }, sfc: NOSFC });
  assert.equal(v.next, 'update this PC\'s Windows, then check and repair again.');
  assert.equal(v.again, false);
  for (const outcome of ['unfixed', 'unserviceable', 'failed', 'disk-full']) {
    const c = card({ ok: false, dism: { ran: true, exit: '80004005', outcome, found: -1, fixed: -1, mins: 5 }, sfc: NOSFC });
    assert.equal(c.next, 'press Look again, then Check this Windows, before trying anything else on this disk.', outcome);
    assert.equal(c.again, false, outcome);
  }
  const io = card({ ok: false, stopped: true, dism: { ran: true, exit: '8007001F', outcome: 'io-error', found: -1, fixed: -1, mins: 5 }, sfc: { ran: false, exit: '', outcome: 'stopped', cannot: -1, repaired: -1, mins: -1 } });
  assert.match(io.next, /^check the drive's health/);
  assert.equal(io.again, false, 'stopped: no "run it again"');
});

test('A3: SFC skipped by the drive check between the tools says why', () => {
  const dism = { ran: true, exit: '00000000', outcome: 'clean', found: 0, fixed: 0, mins: 20 };
  assert.equal(card({ ok: false, code: 'changed', dism, sfc: NOSFC }).rows[1].text, 'Not run, because the drive couldn\'t be confirmed as the same one after the first step.');
  assert.equal(card({ ok: false, code: 'bitlocker-locked', dism, sfc: NOSFC }).rows[1].text, 'Not run, because the drive\'s BitLocker state couldn\'t be confirmed as safe after the first step.');
  assert.equal(card({ ok: false, code: 'engine-error', dism, sfc: NOSFC }).rows[1].text, 'Not run, because TM Toolset hit a problem after the first step.');
  // A DISM that failed keeps the old wording: the reason is DISM.
  assert.equal(card({ ok: false, code: '', dism: { ran: true, exit: '80004005', outcome: 'failed', found: -1, fixed: -1, mins: 5 }, sfc: NOSFC }).rows[1].text, 'Not run, because of how the first step ended.');
});

test('N1: a path in the tools\' words is cut to the end of its line, drive and network paths alike', () => {
  const t = rules.publicFiles(rules.cleanFilesResult(filesResult({ tail: {
    dism: 'Log at C:\\Users\\Made Up Person\\AppData\\x.log here\nnext line',
    sfc: 'Details in \\\\?\\GLOBALROOT\\Device\\HarddiskVolume7\\Users\\Made Up\\CBS.log ok\nlast',
  } })), REC, AV).tail;
  assert.equal(t.dism, 'Log at [path]\nnext line');
  assert.equal(t.sfc, 'Details in [path]\nlast');
  assert.doesNotMatch(t.dism + t.sfc, /Made Up|GLOBALROOT/);
});

test('A2: the engine\'s tool markers', () => {
  assert.deepEqual(rules.parseProgress('#tool 4242'), { marker: 'tool', pid: 4242 });
  assert.deepEqual(rules.parseProgress('#tool-done'), { marker: 'tool-done' });
  // Not a process id: an unknown marker, which main ignores.
  assert.notEqual(rules.parseProgress('#tool 0').marker, 'tool');
  assert.notEqual(rules.parseProgress('#tool 99999999999').marker, 'tool');
});
