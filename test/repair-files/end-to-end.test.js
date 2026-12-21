'use strict';

// Repair Windows files (Stage 3): end to end, review of the approved sample.
// TEST CODE, never shipped.
//
// Part A drives check -> repairFiles -> progress -> Stop -> result -> ticket
// note through the REAL main handlers (bootrepair-ipc.js register()) and the
// REAL rules.js, with a fake PowerShell runner that behaves the way plan 1.3 and
// bootrepair.ps1 Invoke-RepairFiles do (it reads the cancel file main writes).
// Every visible string is compared with the approved sample
// (scratchpad rwfsample/repair-files-sample.html), word for word.
//
// Part B puts the real page (src/renderer/index.html and its scripts) in
// Chromium and wires window.bootRepair straight to those same real main handlers
// (the same argument shapes preload.js sends), so the renderer, main and rules
// run together. It needs playwright (NODE_PATH=$(npm root -g)); without it
// Part B is skipped with the reason, never passed.
//
// Tests marked REVIEW FINDING fail on purpose: each proves a fault found in the
// review of feat/repair-files. Everything here is made up (disk 2, "Samsung SSD
// 870 EVO", letter E). NOTHING HERE HAS RUN ON WINDOWS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./main-fixtures.js');

const { rules } = F;

// ---------- the sample's words ----------
const SUB = 'Files on the customer\'s disk may have been changed. This doesn\'t show that the PC will start: put the drive back and start it to find out.';
const LOOK = 'press Look again, then Check this Windows, before trying anything else on this disk.';
const SAMPLE = {
  ok: {
    tone: 'ok', headline: 'Windows file repair ran to the end', sub: SUB,
    rows: [
      ['DISM, 31 min', 'Windows found 14 damaged parts and repaired all of them.', '', 'Repaired'],
      ['SFC, 12 min', 'Windows found damaged system files and repaired them.', '', 'Repaired'],
    ],
    isoLine: 'Repair files came from a Windows 11 26H2 ISO.',
    next: 'put the drive back in the PC and start it.', again: true,
  },
  warn: {
    tone: 'warn', headline: 'Windows file repair ran to the end', sub: SUB,
    rows: [
      ['DISM, 18 min', 'Windows couldn\'t find the repair files it needed in the ISO.', 'This is common when the ISO isn\'t at the same update level or language as the customer\'s Windows.', 'No repair files'],
      ['SFC, 11 min', 'Windows found damaged system files and couldn\'t repair 3 of them.', '', 'Not repaired'],
    ],
    isoLine: 'Repair files came from a Windows 11 26H2 ISO, at a different update level from the customer\'s Windows.',
    next: 'for a better match, add an ISO made for the same Windows update level, then check and repair again.', again: false,
  },
  stopped: {
    tone: 'warn', headline: 'Windows file repair was stopped after the first step', sub: SUB,
    rows: [
      ['DISM, 26 min', 'Windows found no damage in its store of parts.', '', 'No damage'],
      ['SFC', 'Not run, because you stopped it after DISM.', '', 'Not run'],
    ],
    next: '',
  },
  timeout: {
    tone: 'warn', headline: 'Windows file repair did not finish', sub: SUB,
    rows: [
      ['DISM, 180 min', 'It was still running after 3 hours and was stopped. The state of Windows on the disk is not known.', '', 'Timed out'],
      ['SFC', 'Not run, because of how the first step ended.', '', 'Not run'],
    ],
    next: LOOK, again: false,
  },
  refusedTitle: 'Windows file repair was not started',
  hibernated: 'Windows on this disk was left hibernated, or shut down with Fast Start-up. Changing its files now could damage it when it wakes, so Windows file repair is not offered.',
  note: {
    opening: 'Ran Windows\' own file repair against Windows 11 26H2 on a Samsung SSD 870 EVO 500 GB, on the bench with the drive connected to a bench PC.',
    rows: [
      { label: 'DISM', text: 'Windows found 14 damaged parts and repaired all of them.' },
      { label: 'SFC', text: 'Windows found damaged system files and repaired them.' },
    ],
    closing: 'Repair files came from a Windows 11 26H2 ISO. Files on the disk may have been changed. The PC has not been started yet, so this doesn\'t show it will start.',
  },
  progress: {
    title: 'Repairing Windows files for Windows 11 26H2 on E:',
    stopNow: ['Stop', false, 'You can still stop. Nothing has been changed yet.'],
    stopDism: ['Stop after this step', false, 'Stopping DISM part-way could leave Windows worse off, so it finishes this step first and then skips the next one.'],
    stopAsked: ['Stop after this step', true, 'It will stop when this step finishes.'],
    stopNone: ['Stop', true, 'It\'s too late to stop safely. Leave it to finish.'],
  },
};

function cardIs(card, want, label) {
  assert.equal(card.tone, want.tone, label + ' tone');
  assert.equal(card.headline, want.headline, label + ' headline');
  assert.equal(card.sub, want.sub, label + ' sub');
  assert.deepEqual(card.rows.map((r) => [r.name, r.text, r.small, r.pill[0]]), want.rows, label + ' rows');
  if ('isoLine' in want) assert.equal(card.isoLine, want.isoLine, label + ' iso line');
  assert.equal(card.next, want.next, label + ' next');
  if ('again' in want) assert.equal(card.again, want.again, label + ' again');
}

// The engine's answer for a run that wrote (plan 1.9), built from the fixture.
const R = {
  ok: () => F.filesResult(),
  warn: () => F.filesResult({ dism: { ran: true, exit: '800F081F', outcome: 'no-source', found: -1, fixed: -1, mins: 18 }, sfc: { ran: true, exit: '00000000', outcome: 'unfixed', cannot: 3, repaired: 0, mins: 11 }, iso: { build: 26300, ubr: 6000, lang: 'en-GB', sameLevel: false } }),
  stopped: (dism) => F.filesResult({ stage: 'dism', stopped: true, dism: Object.assign({ ran: true, exit: '00000000', outcome: 'clean', found: 0, fixed: 0, mins: 26 }, dism || {}), sfc: { ran: false, exit: '', outcome: 'stopped', cannot: -1, repaired: -1, mins: 0 }, tail: { dism: 'The restore operation completed successfully.', sfc: '' } }),
  timeout: () => F.filesResult({ stage: 'dism', dism: { ran: true, exit: '', outcome: 'timeout', found: -1, fixed: -1, mins: 180 }, sfc: { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: 0 }, tail: { dism: '', sfc: '' } }),
  refused: (code) => ({ ok: false, code, stage: 'preflight', dism: { ran: false, exit: '', outcome: 'not-run', found: -1, fixed: -1, mins: 0 }, sfc: { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: 0 }, iso: { build: 0, ubr: 0, lang: '', sameLevel: false }, stopped: code === 'cancelled', wrote: false, left: false, tail: { dism: '', sfc: '' }, ms: 4000 }),
};

// A fake engine run the test steps through: each `await at(name)` in the runner
// waits until the test calls step(name). The runner sees the cancel file main
// writes, the way Test-CancelRequested / Test-StopRequested do.
function scripted(w) {
  const gates = {}; const reached = {};
  const gate = (n) => { if (!gates[n]) gates[n] = F.deferred(); return gates[n]; };
  const hit = (n) => { if (!reached[n]) reached[n] = F.deferred(); return reached[n]; };
  const s = {
    cancelFile: '',
    at: async (n) => { hit(n).resolve(); await gate(n).promise; },
    reached: (n) => hit(n).promise,
    step: (n) => gate(n).resolve(),
    stopAsked: () => !!s.cancelFile && fs.existsSync(s.cancelFile),
  };
  s.install = (body) => {
    w.files = async (args) => { s.cancelFile = args.scriptArgs[args.scriptArgs.indexOf('-CancelFile') + 1]; s.args = args.scriptArgs.slice(); return body(args.onProgress, s); };
  };
  return s;
}

// Everything the page was sent while the repair ran.
const payloads = (sender) => sender.sent.filter((x) => x.ch === 'bootRepair:progress').map((x) => x.p);

// ================= Part A: the real main handlers =================

test('E2E A1: a full run, sample frame 2 progress, frame 3 green card, frame 4 tail and frame 5 note', async () => {
  const w = F.world(); const s = scripted(w);
  try {
    s.install(async (say) => {
      say('recheck: Checking the drive is still the same one');
      say('iso: Opening the Windows ISO');
      say('#iso-mounted');
      await s.at('before-write');
      say('#writing');
      say('dism: Mending the store of Windows parts');
      say('dism: Still working: 23 min, 41%');
      await s.at('dism');
      say('sfc: Putting back damaged system files');
      say('sfc: Still working: 5 min');
      await s.at('sfc');
      say('tidy: Closing the ISO and tidying up');
      say('#iso-released');
      return R.ok();
    });
    const c = await w.checkNow();
    assert.equal(c.ok, true);
    assert.match(c.data.checkId, /^[0-9a-f]{32}$/);
    assert.equal(c.data.fileRepair.available, true);
    const ask = c.data.fileRepair.ask;
    assert.equal(ask.title, 'Repair Windows files?');
    assert.equal(ask.message, 'This runs Windows\' own file repair against Windows 11 26H2 on E: (Samsung SSD 870 EVO 500 GB, in the USB caddy). First DISM mends the store of Windows parts, then SFC puts back damaged system files. It changes the customer\'s disk and can take an hour.');
    assert.equal(ask.isoLine, 'Repair files come from a matching Windows ISO in the installer library. Found: Windows 11 26H2.');
    assert.equal(ask.warn, '', 'same update level: no warn line');
    // The page never sees a path, a file name or a GUID.
    assert.doesNotMatch(JSON.stringify(c.data), /Win11_26H2|TM-Tools\\\\Installers|BBBBBBBB/);

    const sender = F.makeSender();
    const p = w.repair(c.data.checkId, sender);
    await s.reached('before-write');
    // Main asked in its own dialog, with its own tick, before the engine started.
    assert.equal(w.dialogs.length, 1);
    assert.equal(w.dialogs[0].message, 'Repair Windows files on disk 2?');
    assert.equal(w.dialogs[0].checkboxChecked, false);
    assert.equal(w.dialogs[0].buttons[w.dialogs[0].defaultId], 'Cancel');
    // Before writing: Stop stops (sample "Before anything is changed").
    let got = payloads(sender);
    assert.deepEqual(got.map((x) => [x.step, x.stop]), [['recheck', 'now'], ['iso', 'now']]);
    s.step('before-write');
    await s.reached('dism');
    got = payloads(sender);
    assert.deepEqual(got.slice(2).map((x) => [x.step, x.stop, x.mins, x.pct]), [['dism', 'after-step', -1, -1], ['dism', 'after-step', 23, 41]]);
    s.step('dism');
    await s.reached('sfc');
    // During SFC: too late to stop, and main says so without writing a cancel file.
    const late = await w.cancel();
    assert.deepEqual(late, { ok: true, data: { tooLate: true } });
    assert.equal(fs.existsSync(s.cancelFile), false);
    s.step('sfc');
    const r = await p;
    got = payloads(sender);
    assert.deepEqual(got.map((x) => x.stop), ['now', 'now', 'after-step', 'after-step', 'none', 'none', 'none']);
    // Step ids only: never the engine's words, never a path.
    for (const x of got) { assert.equal(x.msg, ''); assert.deepEqual(Object.keys(x).sort(), ['canCancel', 'mins', 'msg', 'pct', 'step', 'stop']); }
    assert.equal(w.winSent.length, 0, 'progress goes to the asking page only');

    assert.equal(r.ok, true);
    cardIs(r.data.card, SAMPLE.ok, 'green card');
    assert.deepEqual(r.data.noteLines, SAMPLE.note);
    // "Show what Windows said": the tools' words with every path taken out.
    assert.match(r.data.tail.dism, /The restore operation completed successfully\./);
    assert.doesNotMatch(r.data.tail.dism + r.data.tail.sfc, /[A-Za-z]:\\|\\\\\?/);
    // Never "fixed" in anything the technician reads or the ticket gets.
    assert.doesNotMatch(JSON.stringify([r.data.card, r.data.noteLines]), /\bfixed\b/i);
    // Logs: codes and counts only.
    const logs = w.logs.join('\n');
    assert.match(logs, /files \| ok \| disk 2, stage done, dism repaired, sfc fixed, found 14, fixed 14/);
    assert.doesNotMatch(logs, /Samsung|Win11_|Installers|restore operation|Resource Protection|E:|\{B/);
    // Single use.
    const again = await w.repair(c.data.checkId);
    assert.equal(again.ok, false); assert.equal(again.code, 'no-check');
  } finally { w.done(); }
});

test('E2E A2: Stop during DISM finishes DISM, skips SFC and gives the sample\'s stopped card', async () => {
  const w = F.world(); const s = scripted(w);
  try {
    s.install(async (say) => {
      say('recheck: x'); say('iso: x'); say('#iso-mounted'); say('#writing');
      say('dism: Mending the store of Windows parts');
      await s.at('dism');
      // Test-StopRequested after DISM.
      if (s.stopAsked()) { say('tidy: x'); say('#iso-released'); return R.stopped(); }
      return R.ok();
    });
    const c = await w.checkNow();
    const sender = F.makeSender();
    const p = w.repair(c.data.checkId, sender);
    await s.reached('dism');
    const st = await w.cancel();
    assert.deepEqual(st, { ok: true, data: { afterStep: true } });
    assert.equal(fs.existsSync(s.cancelFile), true, 'the engine gets the stop request');
    s.step('dism');
    const r = await p;
    assert.equal(r.ok, true);
    cardIs(r.data.card, SAMPLE.stopped, 'stopped card');
    assert.equal(r.data.stopped, true);
    assert.deepEqual(r.data.noteLines.rows, [{ label: 'DISM', text: 'Windows found no damage in its store of parts.' }, { label: 'SFC', text: 'Not run, because you stopped it after DISM.' }]);
    assert.match(r.data.noteLines.opening, / It was stopped after the first step\.$/);
    assert.match(w.logs.join('\n'), /files stop \| requested \| stage dism/);
    assert.equal(w.cancelFiles().length, 0, 'main removes its cancel file');
  } finally { w.done(); }
});

test('E2E A3: Stop before anything is changed stops, and says nothing was changed', async () => {
  const w = F.world(); const s = scripted(w);
  try {
    s.install(async (say) => {
      say('recheck: x');
      await s.at('recheck');
      if (s.stopAsked()) { say('tidy: x'); return R.refused('cancelled'); }
      return R.ok();
    });
    const c = await w.checkNow();
    const p = w.repair(c.data.checkId, F.makeSender());
    await s.reached('recheck');
    assert.deepEqual(await w.cancel(), { ok: true, data: { cancelled: true } });
    s.step('recheck');
    const r = await p;
    assert.deepEqual({ ok: r.ok, code: r.code, cancelled: r.cancelled, checkUsed: r.checkUsed, error: r.error },
      { ok: false, code: 'cancelled', cancelled: true, checkUsed: true, error: 'Stopped. Nothing was changed.' });
  } finally { w.done(); }
});

test('E2E A4: the sample\'s amber card (no repair files, SFC couldn\'t repair 3) and the timed-out card', async () => {
  for (const [k, lib, res] of [
    ['warn', F.library([F.isoEntry({ info: { ubr: 6000 } })]), R.warn()],
    ['timeout', F.library(), R.timeout()],
  ]) {
    const w = F.world(); w.lib = lib;
    try {
      w.files = async (args) => { for (const l of ['recheck: x', 'iso: x', '#iso-mounted', '#writing', 'dism: x', 'tidy: x', '#iso-released']) args.onProgress(l); return res; };
      const c = await w.checkNow();
      if (k === 'warn') assert.equal(c.data.fileRepair.ask.warn, 'This ISO isn\'t at the same update level as the customer\'s Windows, so Windows may say it couldn\'t find the repair files.');
      const r = await w.repair(c.data.checkId);
      assert.equal(r.ok, true, k);
      cardIs(r.data.card, SAMPLE[k], k);
    } finally { w.done(); }
  }
});

test('E2E A5: refused by the engine just before starting: the sample\'s hibernated words, nothing changed', async () => {
  const w = F.world();
  try {
    w.files = async (args) => { args.onProgress('recheck: x'); args.onProgress('tidy: x'); return R.refused('hibernated'); };
    const c = await w.checkNow();
    const r = await w.repair(c.data.checkId);
    assert.equal(r.ok, false);
    assert.equal(r.error, SAMPLE.hibernated);
    assert.equal(r.checkUsed, true);
    assert.match(w.logs.join('\n'), /files \| failed \| code hibernated, disk 2, stage preflight/);
  } finally { w.done(); }
});

// REVIEW FINDING (should): Stop during DISM, and DISM then hits the 3-hour limit
// (or reports drive errors). The engine sets stopped whatever DISM's outcome was
// (bootrepair.ps1, step 5: `if (Test-StopRequested) { $res.stopped = $true ...}`),
// and publicFiles checks `stopped` before anything else. So the card says "was
// stopped after the first step" and loses the sample's timed-out Next line
// ("press Look again, then Check this Windows, before trying anything else on
// this disk."); for drive errors it loses "check the drive's health ...".
test('E2E A6 REVIEW FINDING: Stop during DISM must not hide a timed-out or failing DISM\'s Next line', async () => {
  for (const [dism, wantNext] of [
    [{ outcome: 'timeout', exit: '', found: -1, fixed: -1, mins: 180 }, LOOK],
    [{ outcome: 'io-error', exit: '8007045D', found: -1, fixed: -1, mins: 40 }, 'check the drive\'s health on the Drives tab before anything else on this disk.'],
  ]) {
    const w = F.world(); const s = scripted(w);
    try {
      s.install(async (say) => {
        say('recheck: x'); say('iso: x'); say('#iso-mounted'); say('#writing'); say('dism: x');
        await s.at('dism');
        return s.stopAsked() ? R.stopped(dism) : R.ok();
      });
      const c = await w.checkNow();
      const p = w.repair(c.data.checkId, F.makeSender());
      await s.reached('dism');
      assert.deepEqual(await w.cancel(), { ok: true, data: { afterStep: true } });
      s.step('dism');
      const r = await p;
      assert.equal(r.ok, true);
      assert.equal(r.data.card.next, wantNext, dism.outcome + ': Next line');
    } finally { w.done(); }
  }
});

// REVIEW FINDING (should): DISM says this PC's tools are too old ("Update this PC,
// then try again."), SFC is not run, and Next tells the technician to put the
// drive back and start the PC. The two lines contradict each other; the drive
// going back is not the next step when nothing was repaired because the bench
// PC's tools are too old.
test('E2E A7 REVIEW FINDING: DISM "tools too old" must not be followed by "put the drive back in the PC and start it"', async () => {
  const w = F.world();
  try {
    w.files = async (args) => { for (const l of ['recheck: x', 'iso: x', '#iso-mounted', '#writing', 'dism: x', 'tidy: x', '#iso-released']) args.onProgress(l); return F.filesResult({ stage: 'dism', dism: { ran: true, exit: 'C1420127', outcome: 'version', found: -1, fixed: -1, mins: 1 }, sfc: { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: 0 } }); };
    const c = await w.checkNow();
    const r = await w.repair(c.data.checkId);
    assert.equal(r.ok, true);
    assert.match(r.data.card.rows[0].text, /Update this PC, then try again\./);
    assert.notEqual(r.data.card.next, 'put the drive back in the PC and start it.');
  } finally { w.done(); }
});

// ================= Part B: the real page on the real handlers =================

let chromium = null; let why = '';
try { ({ chromium } = require('playwright')); } catch { why = 'playwright is not installed (set NODE_PATH=$(npm root -g))'; }
const skipB = () => (chromium ? false : why);

// The page's window.bootRepair, calling the real handlers with preload.js's
// argument shapes. Progress comes back through window.__emit.
function pageInit() {
  let prog = null;
  window.__notes = [];
  window.__emit = (p) => { if (prog) prog(p); };
  const brHealth = (o) => (o && o.health ? o.health : null);
  const call = (ch, a) => window.__invoke(ch, a === undefined ? null : a);
  window.bootRepair = {
    scan: () => call('bootRepair:scan'),
    plan: (key, opts) => call('bootRepair:plan', { key: String(key || ''), cert: String((opts && opts.cert) || 'auto'), health: brHealth(opts) }),
    run: async () => ({ ok: false, cancelled: true, code: 'cancelled', error: 'Stopped. Nothing was changed.' }),
    formatEsp: async () => ({ ok: false, code: 'phrase', error: 'x' }),
    check: (planId, opts) => call('bootRepair:check', { planId: String(planId || ''), health: brHealth(opts) }),
    repairFiles: (checkId) => call('bootRepair:repairFiles', { checkId: String(checkId || '') }),
    cancel: () => call('bootRepair:cancel'),
    openBackup: async () => ({ ok: true, data: {} }),
    placeConsole: async () => ({ ok: true, data: {} }),
    onProgress: (cb) => { prog = cb; return () => { prog = null; }; },
  };
  try { localStorage.setItem('tmWinCheckSeen', '1'); localStorage.setItem('tmBootRepairSeen', '1'); } catch (e) { /* ignore */ }
}

async function openReal(browser, w, width) {
  const ctx = await browser.newContext({ viewport: { width: width || 1000, height: 1300 } });
  const page = await ctx.newPage();
  page.errors = [];
  // Only this screen's script: other tabs' scripts expect their own preload APIs,
  // which this page does not provide.
  page.on('pageerror', (e) => { if (/bootrepair-ui\.js/.test(String(e.stack || ''))) page.errors.push(String(e.message)); });
  // The page's progress events: the real handler sends to this sender.
  const sender = { sent: [], isDestroyed: () => false, send: (ch, p) => { sender.sent.push({ ch, p }); page.evaluate((x) => window.__emit(x), p).catch(() => {}); } };
  await page.exposeFunction('__invoke', async (ch, a) => {
    const h = w.h[ch];
    if (!h) return { ok: false, error: 'no handler ' + ch };
    return ch === 'bootRepair:repairFiles' ? h({ sender }, a) : h(null, a === null ? undefined : a);
  });
  await page.addInitScript(pageInit);
  await page.goto('file://' + path.join(F.ROOT, 'src/renderer/index.html'));
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.tmSyncroPost = (btn, subject, html) => { window.__notes.push({ subject, html }); }; });
  await page.click('.tab[data-tab="bootrepair"]');
  await page.click('#brScan'); await page.waitForSelector('#brPick:not([hidden])');
  await page.evaluate(() => document.querySelector('#brCands label').click());
  await page.click('#brNext'); await page.waitForSelector('#brPlan:not([hidden])');
  await page.click('#brWcGo'); await page.waitForSelector('#brWcVerdict:not([hidden])');
  page.ctxRef = ctx; page.sender = sender;
  return page;
}
const txt = (page, sel) => page.evaluate((q) => { const e = document.querySelector(q); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
const stopRow = (page) => page.evaluate(() => { const b = document.getElementById('brWfStop'); return [b.textContent, b.disabled, document.getElementById('brWfStopNote').textContent]; });
const steps = (page) => page.evaluate(() => [...document.querySelectorAll('#brWfProg li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()));
const settle = (page) => page.waitForTimeout(80);

let browser = null;
test.before(async () => { if (chromium) browser = await chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); });

async function startRepair(page, s) {
  await page.click('#brWcFiles'); await page.waitForSelector('#brWfAsk:not([hidden])');
  await page.check('#brWfAskTick'); await page.click('#brWfAskGo');
  await page.waitForSelector('#brWfProgCard:not([hidden])');
  await s.reached('recheck');
}

test('E2E B1: the real page on the real handlers: question, progress, Stop states, stopped card, note', { skip: skipB() }, async () => {
  const w = F.world(); const s = scripted(w);
  let page;
  try {
    s.install(async (say) => {
      say('recheck: Checking the drive is still the same one');
      await s.at('recheck');
      say('iso: Opening the Windows ISO');
      await s.at('iso');
      say('#iso-mounted'); say('#writing');
      say('dism: Mending the store of Windows parts'); say('dism: Still working: 23 min, 41%');
      await s.at('dism');
      if (s.stopAsked()) { say('tidy: Closing the ISO and tidying up'); say('#iso-released'); return R.stopped(); }
      return R.ok();
    });
    page = await openReal(browser, w);
    await startRepair(page, s);
    assert.equal(await txt(page, '#brWfTitle'), SAMPLE.progress.title);
    s.step('recheck'); await s.reached('iso'); await settle(page);
    assert.deepEqual(await stopRow(page), SAMPLE.progress.stopNow);
    const st = await steps(page);
    assert.match(st[0], /^✓Checking the drive is still the same one\d+ s$/);
    assert.deepEqual(st.slice(1), ['Opening the Windows ISO…', 'Mend the store of Windows parts (DISM)', 'Put back damaged system files (SFC)', 'Close the ISO and tidy up']);
    s.step('iso'); await s.reached('dism'); await settle(page);
    assert.deepEqual(await stopRow(page), SAMPLE.progress.stopDism);
    assert.equal((await steps(page))[2], 'Mending the store of Windows parts…Still working: 23 min, 41%');
    // Stop from the keyboard.
    await page.focus('#brWfStop'); await page.keyboard.press('Enter'); await settle(page);
    assert.deepEqual(await stopRow(page), SAMPLE.progress.stopAsked);
    assert.equal(fs.existsSync(s.cancelFile), true);
    s.step('dism');
    await page.waitForSelector('#brWfResult:not([hidden])');
    assert.equal(await txt(page, '#brWfHead'), SAMPLE.stopped.headline);
    assert.equal(await txt(page, '#brWfSub'), SUB);
    const rows = await page.evaluate(() => [...document.querySelectorAll('#brWfList .br-find')].map((r) => [...r.children].map((c) => c.textContent.trim())));
    assert.deepEqual(rows, [['DISM, 26 min', 'Windows found no damage in its store of parts.', 'No damage'], ['SFC', 'Not run, because you stopped it after DISM.', 'Not run']]);
    assert.equal(await page.evaluate(() => document.getElementById('brWfNext').hidden), true, 'stopped card: no Next (as drawn)');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'brWfVerdict');
    await page.click('#brWfNote');
    const notes = await page.evaluate(() => window.__notes);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].subject, 'TM Toolset — Windows file repair');
    assert.match(notes[0].html, /<li>SFC: Not run, because you stopped it after DISM\.<\/li>/);
    assert.doesNotMatch(notes[0].html, /restore operation/i, 'the tools\' words never go in the note');
    assert.deepEqual(page.errors, []);
  } finally { if (page) await page.ctxRef.close(); w.done(); }
});

test('E2E B2: the real page: the green card, "Show what Windows said" and the live region during a long run', { skip: skipB() }, async () => {
  const w = F.world(); const s = scripted(w);
  let page;
  try {
    s.install(async (say) => {
      say('recheck: x');
      await s.at('recheck');
      say('iso: x'); say('#iso-mounted'); say('#writing'); say('dism: x');
      for (let m = 0; m < 60; m++) say('dism: Still working: ' + m + ' min, ' + Math.min(100, m * 2) + '%');
      await s.at('dism');
      say('sfc: x');
      await s.at('sfc');
      say('tidy: x'); say('#iso-released');
      return R.ok();
    });
    page = await openReal(browser, w, 820);
    await page.evaluate(() => {
      window.__live = [];
      const live = document.getElementById('brWfLive');
      new MutationObserver(() => window.__live.push(live.textContent)).observe(live, { childList: true, characterData: true, subtree: true });
    });
    await startRepair(page, s);
    s.step('recheck'); await s.reached('dism'); await settle(page); await page.waitForTimeout(150);
    // One announcement per step, none for the 30-second "Still working" lines.
    assert.deepEqual(await page.evaluate(() => window.__live), ['Checking the drive is still the same one', 'Opening the Windows ISO', 'Mending the store of Windows parts']);
    s.step('dism'); await s.reached('sfc'); await settle(page);
    assert.deepEqual(await stopRow(page), SAMPLE.progress.stopNone);
    // Nothing is clipped at the app's minimum width.
    assert.equal(await page.evaluate(() => { const c = document.getElementById('brWfProgCard'); return c.scrollWidth <= c.clientWidth + 1; }), true);
    s.step('sfc');
    await page.waitForSelector('#brWfResult:not([hidden])');
    assert.equal(await txt(page, '#brWfHead'), SAMPLE.ok.headline);
    assert.equal(await txt(page, '#brWfNext'), 'Next: ' + SAMPLE.ok.next);
    assert.equal(await txt(page, '#brWfIso'), SAMPLE.ok.isoLine);
    assert.equal(await txt(page, '#brWfAgain'), 'To run it again, press Look again and check this Windows first.');
    assert.equal(await page.evaluate(() => document.getElementById('brWfSaidBox').hidden), true);
    await page.click('#brWfSaid');
    assert.equal(await page.evaluate(() => document.getElementById('brWfSaid').getAttribute('aria-expanded')), 'true');
    assert.match(await txt(page, '#brWfSaidBox'), /The restore operation completed successfully\./);
    assert.equal(await page.evaluate(() => { const c = document.getElementById('brWfResult'); return c.scrollWidth <= c.clientWidth + 1; }), true);
    await page.click('#brWfNote');
    const html = (await page.evaluate(() => window.__notes))[0].html;
    for (const line of [SAMPLE.note.opening, SAMPLE.note.closing].concat(SAMPLE.note.rows.map((r) => r.label + ': ' + r.text))) {
      assert.ok(html.includes(line.replace(/'/g, '\'')), 'note has: ' + line);
    }
    assert.deepEqual(page.errors, []);
  } finally { if (page) await page.ctxRef.close(); w.done(); }
});

// REVIEW FINDING (should, accessibility): pressing Stop disables the button that
// has the keyboard focus (stopFiles: `els.wfStop.disabled = true`), and nothing
// moves the focus. Chromium drops it to <body>, so a keyboard or screen-reader
// user loses their place and hears nothing: the new note ("It will stop when
// this step finishes.") is not in a live region either. Seen in the real app
// (scratchpad rwf/review-shots report: focus BODY after Stop).
test('E2E B3 REVIEW FINDING: after Stop the keyboard focus must not fall to the page body', { skip: skipB() }, async () => {
  const w = F.world(); const s = scripted(w);
  let page;
  try {
    s.install(async (say) => {
      say('recheck: x');
      await s.at('recheck');
      say('iso: x'); say('#iso-mounted'); say('#writing'); say('dism: x');
      await s.at('dism');
      if (s.stopAsked()) { say('tidy: x'); return R.stopped(); }
      return R.ok();
    });
    page = await openReal(browser, w);
    await startRepair(page, s);
    s.step('recheck'); await s.reached('dism'); await settle(page);
    await page.focus('#brWfStop'); await page.keyboard.press('Enter'); await settle(page);
    assert.deepEqual(await stopRow(page), SAMPLE.progress.stopAsked);
    const focus = await page.evaluate(() => (document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : ''));
    s.step('dism');
    await page.waitForSelector('#brWfResult:not([hidden])');
    assert.notEqual(focus, 'BODY', 'focus after Stop');
  } finally { if (page) await page.ctxRef.close(); w.done(); }
});
