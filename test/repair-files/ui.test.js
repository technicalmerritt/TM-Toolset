'use strict';

// Repair Windows files (Stage 3): the screen, in Chromium, with a stubbed
// window.bootRepair (plan 6.3). TEST CODE, never shipped.
//
// The check results and the result cards are built by main's own rules.js
// (publicCheck, filesAvailability, publicFiles) from the shared made-up fixtures,
// so the strings asserted here also check main's words against the approved
// sample end to end.
//
// Needs playwright with its Chromium (NODE_PATH=$(npm root -g)). Without it every
// case is skipped with the reason, never passed. Screenshots of each state, in
// dark and light, go to TM_SHOTS when it is set (never into the repository).
//
// NOTHING HERE HAS RUN ON WINDOWS. It checks the page only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./main-fixtures.js');

const { rules, NOW } = F;
const ROOT = F.ROOT;
const SHOTS = process.env.TM_SHOTS || '';
let chromium = null; let why = '';
try { ({ chromium } = require('playwright')); } catch (e) { why = 'playwright is not installed (set NODE_PATH=$(npm root -g))'; }

// ---------- the world the page sees ----------
const scanRaw = { ok: true, mode: 'bench', env: { winpe: false, firmware: 'uefi', storageApi: 'cim', bcdboot: { present: true, version: '10.0.26100.8037', supportsBootex: true, supportsOffline: true }, manageBde: true }, installs: [F.win11()], skipped: [], protectedCount: 2, protectedDisks: [] };
const keys = {};
const PUB = rules.publicScan(scanRaw, (e) => { const k = 'a'.repeat(32); keys[k] = e; return k; });
PUB.consolePath = 'D:\\TM Toolset\\TM-BootFix.cmd'; PUB.busy = false; PUB.backupOk = true;
const PLAN = F.benchPlan();
const PLAN_PUB = Object.assign({ planId: 'b'.repeat(32), expiresAt: new Date(NOW + 6e5).toISOString() }, PLAN.public);
const CHECK_ID = 'd'.repeat(32);

const VB_OLD = { family: 11, name: '25H2', build: 26200, ubr: 7000, kbuild: 26200, krev: 7000, arch: 'x64' };
const CUST = F.CHECK.versions.customer;

// A check answer as bootRepair:check gives it, with main's fileRepair.
function checkAnswer(o) {
  const x = o || {};
  const raw = F.checkResult(x.raw || {});
  const sys = rules.cleanFacts(Object.assign({}, F.CHECK.facts, (x.raw && x.raw.facts) || {}));
  const rec = F.record(Object.assign({ sys, stopped: raw.stopped === true, gate: raw.gate,
    versions: { bench: rules.cleanVersion(raw.versions.bench), customer: rules.cleanVersion(raw.versions.customer) } }, x.rec || {}), PLAN);
  const av = rules.filesAvailability(rec, x.lib || F.library());
  const pub = rules.publicCheck(raw, PLAN, { now: NOW, files: av, repaired: false });
  delete pub._log;
  const ids = { planId: 'c'.repeat(32), expiresAt: new Date(NOW + 9e5).toISOString() };
  if (!raw.stopped && x.noId !== true) ids.checkId = CHECK_ID;
  return Object.assign(ids, pub);
}
const REC = F.record({}, PLAN);
const AV = rules.filesAvailability(REC, F.library());
const card = (over, opts) => rules.publicFiles(over === null ? null : rules.cleanFilesResult(F.filesResult(over)), REC, AV, opts);

const ANS = {
  ready: checkAnswer(),
  level: checkAnswer({ lib: F.library([F.isoEntry({ info: { ubr: 6000 } })]) }),
  older: checkAnswer({ raw: { gate: 'older', versions: { bench: VB_OLD, customer: CUST } } }),
  noIso: checkAnswer({ lib: F.library([]) }),
  hib: checkAnswer({ raw: { facts: { hibernated: 'yes' } } }),
  stopped: checkAnswer({ raw: { stopped: true } }),
  likely: checkAnswer({ raw: { verdict: 'likely', why: 'boot-no-bcd', rows: F.CHECK.rows.map((r) => (r.id === 'boot' ? { id: 'boot', state: 'problem', code: 'boot-no-bcd', reason: '', leads: [] } : (r.id === 'files' ? { id: 'files', state: 'ok', code: 'files-clean', reason: '', n: 0, found: 0, fixed: 0, at: '2026-12-14T09:00:00Z' } : (r.id === 'drivers' ? { id: 'drivers', state: 'ok', code: 'drivers-ok', reason: '', n: 0, n2: 0, total: 3, names: [] } : r)))) } }),
};

const CARDS = {
  ok: card({}),
  warn: card({ ok: true, dism: { ran: true, exit: '800F081F', outcome: 'no-source', found: -1, fixed: -1, mins: 18 }, sfc: { ran: true, exit: '00000000', outcome: 'unfixed', cannot: 3, repaired: 0, mins: 11 }, iso: { build: 26300, ubr: 6000, lang: 'en-GB', sameLevel: false } }),
  stopped: card({ ok: true, stopped: true, dism: { ran: true, exit: '00000000', outcome: 'clean', found: 0, fixed: 0, mins: 26 }, sfc: { ran: false, exit: '', outcome: 'stopped', cannot: -1, repaired: -1, mins: -1 }, tail: { dism: 'The restore operation completed successfully.', sfc: '' } }),
  timeout: card({ ok: false, code: '', dism: { ran: true, exit: '', outcome: 'timeout', found: -1, fixed: -1, mins: 180 }, sfc: { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: -1 }, tail: { dism: '', sfc: '' } }),
  ended: card(null, { ended: 'dism', dismMins: 40, sfcMins: -1 }),
  // Review A2: the engine was lost while DISM may still be running.
  lingering: card(null, { ended: 'dism', dismMins: 40, sfcMins: -1, lingering: true }),
};
const REFUSED = { ok: false, code: 'hibernated', error: rules.filesMessage('hibernated'), checkUsed: true, cancelled: false };

// The sample's strings (frames 1 to 5), word for word.
const S = {
  q: 'This runs Windows\' own file repair against Windows 11 26H2 on E: (Samsung SSD 870 EVO 500 GB, in the USB caddy). First DISM mends the store of Windows parts, then SFC puts back damaged system files. It changes the customer\'s disk and can take an hour.',
  qIso: 'Repair files come from a matching Windows ISO in the installer library. Found: Windows 11 26H2.',
  qWarn: 'This ISO isn\'t at the same update level as the customer\'s Windows, so Windows may say it couldn\'t find the repair files.',
  title: 'Repairing Windows files for Windows 11 26H2 on E:',
  sub: 'Files on the customer\'s disk may have been changed. This doesn\'t show that the PC will start: put the drive back and start it to find out.',
  stopNow: 'You can still stop. Nothing has been changed yet.',
  stopAfter: 'Stopping DISM part-way could leave Windows worse off, so it finishes this step first and then skips the next one.',
  stopAsked: 'It will stop when this step finishes.',
  stopNone: 'It\'s too late to stop safely. Leave it to finish.',
  again: 'To run it again, press Look again and check this Windows first.',
  refused: 'Windows file repair was not started',
  hib: 'Windows on this disk was left hibernated, or shut down with Fast Start-up. Changing its files now could damage it when it wakes, so Windows file repair is not offered.',
};

// ---------- the page ----------
function init(data) {
  const D = JSON.parse(data);
  let prog = null;
  window.__calls = []; window.__notes = [];
  window.__check = D.check;
  window.__cancel = { ok: true, data: { cancelled: true } };
  window.__emit = (p) => { if (prog) prog(p); };
  window.bootRepair = {
    scan: async () => ({ ok: true, data: D.pub }),
    plan: async () => ({ ok: true, data: D.planPub }),
    run: async () => ({ ok: false, cancelled: true, code: 'cancelled', error: 'Stopped. Nothing was changed.' }),
    formatEsp: async () => ({ ok: false, code: 'phrase', error: 'x' }),
    check: async (planId, opts) => {
      window.__calls.push(['check', planId, opts]);
      for (const id of ['boot', 'start', 'updates', 'files', 'drivers', 'blocked', 'version']) { if (prog) prog({ step: id, msg: '', canCancel: true }); }
      return { ok: true, data: window.__check };
    },
    repairFiles: (checkId) => {
      window.__calls.push(['repairFiles', checkId]);
      if (window.__files) return Promise.resolve(window.__files);
      return new Promise((resolve) => { window.__finish = resolve; });
    },
    cancel: async () => { window.__calls.push(['cancel']); return window.__cancel; },
    openBackup: async () => ({ ok: true, data: {} }),
    placeConsole: async () => ({ ok: true, data: {} }),
    onProgress: (cb) => { prog = cb; return () => { prog = null; }; },
  };
  try { localStorage.setItem('tmWinCheckSeen', '1'); localStorage.setItem('tmBootRepairSeen', '1'); } catch (e) { /* ignore */ }
  if (D.light) { try { localStorage.setItem('tmTheme', JSON.stringify({ bg: '#f4f6fa', accent: '#f26419' })); } catch (e) { /* ignore */ } }
}

let browser = null;
test.before(async () => { if (chromium) browser = await chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); });
const skip = () => (chromium ? false : why);

async function open(o) {
  const opt = o || {};
  const ctx = await browser.newContext({ viewport: { width: opt.width || 900, height: 1300 } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => { if (/bootrepair-ui\.js/.test(String(e.stack || ''))) page.errors.push(String(e.message)); });
  await page.addInitScript(init, JSON.stringify({ pub: PUB, planPub: PLAN_PUB, check: opt.check || ANS.ready, light: !!opt.light }));
  await page.goto('file://' + path.join(ROOT, 'src/renderer/index.html'));
  await page.waitForTimeout(400);
  await page.evaluate(() => { window.tmSyncroPost = (btn, subject, html) => { window.__notes.push({ subject, html }); }; });
  await page.click('.tab[data-tab="bootrepair"]');
  await page.click('#brScan'); await page.waitForSelector('#brPick:not([hidden])');
  await page.evaluate(() => document.querySelector('#brCands label').click());
  await page.click('#brNext'); await page.waitForSelector('#brPlan:not([hidden])');
  await page.click('#brWcGo'); await page.waitForSelector('#brWcVerdict:not([hidden])');
  await page.waitForTimeout(50);
  page.ctxRef = ctx;
  return page;
}
const vis = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e) return false; for (let n = e; n; n = n.parentElement) if (n.hidden) return false; return getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; }, sel);
const text = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
const shot = async (page, name, sel) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const h = await page.$(sel); if (h) await h.screenshot({ path: path.join(SHOTS, name + '.png') });
};
const done = async (page) => { assert.deepEqual(page.errors, []); await page.ctxRef.close(); };
async function ask(page) { await page.click('#brWcFiles'); await page.waitForSelector('#brWfAsk:not([hidden])'); }
async function go(page) { await ask(page); await page.check('#brWfAskTick'); await page.click('#brWfAskGo'); await page.waitForSelector('#brWfProgCard:not([hidden])'); }
async function finish(page, res) { await page.evaluate((r) => window.__finish(r), res); await page.waitForTimeout(60); }
const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('#brWfList .br-find')].map((r) => ({
  name: r.querySelector('.br-find__name').textContent,
  text: r.querySelector('.br-find__text').firstChild.textContent,
  small: (r.querySelector('.br-find__text small') || {}).textContent || '',
  pill: (r.querySelector('.br-pill') || {}).textContent || '',
  tone: ((r.querySelector('.br-pill') || {}).className || '').replace('br-pill br-pill--', ''),
})));

// ---------- the button under the check ----------
test('button: available, greyed with each reason, hidden when Try next has no file-repair line', { skip: skip() }, async () => {
  for (const tone of ['dark', 'light']) {
    const page = await open({ light: tone === 'light' });
    assert.ok(await vis(page, '#brWcFiles'));
    assert.equal(await page.isEnabled('#brWcFiles'), true);
    assert.equal(await vis(page, '#brWcFilesNote'), false);
    // Drawn as winchecksample frame 3: between Add to ticket note and Start boot repair anyway.
    const order = await page.evaluate(() => [...document.querySelector('#brWcActions').children].filter((n) => !n.hidden).map((n) => n.id));
    assert.deepEqual(order, ['brWcNote', 'brWcFilesWrap', 'brWcAnyway']);
    await shot(page, 'b1-button-ready-' + tone, '#brWcNext');
    await done(page);
  }
  const cases = [
    ['older', 'Not available. This PC\'s Windows is older than the customer\'s. Update this PC first.'],
    ['noIso', 'Not available. There is no matching Windows ISO in the installer library. It needs Windows 11 26H2, 64-bit. Add one on the Boot drive tab, then check again.'],
    ['hib', 'Not available. ' + S.hib],
    ['stopped', 'Not available. The check was stopped before it finished, so Windows file repair is not offered. Press Look again, then check this Windows again.'],
  ];
  for (const [k, note] of cases) {
    for (const tone of ['dark', 'light']) {
      const page = await open({ check: ANS[k], light: tone === 'light' });
      assert.ok(await vis(page, '#brWcFiles'), k);
      assert.equal(await page.isDisabled('#brWcFiles'), true, k);
      assert.equal(await text(page, '#brWcFilesNote'), note, k);
      assert.equal(await page.getAttribute('#brWcFiles', 'aria-describedby'), 'brWcFilesNote');
      await page.click('#brWcFiles', { force: true });
      assert.equal(await vis(page, '#brWfAsk'), false, k + ': a greyed button asks nothing');
      if (k === 'older' || k === 'noIso') await shot(page, 'b2-button-' + k + '-' + tone, '#brWcNext');
      await done(page);
    }
  }
  const page = await open({ check: ANS.likely });
  assert.equal(await vis(page, '#brWcFilesWrap'), false, 'frame 4: no file-repair line, no button');
  await done(page);
});

// ---------- the question (frame 1) ----------
test('question: sample words, tick, Cancel focus, held Enter, Escape, textContent only', { skip: skip() }, async () => {
  for (const tone of ['dark', 'light']) {
    const page = await open({ check: ANS.level, light: tone === 'light' });
    await ask(page);
    assert.equal(await text(page, '#brWfAskTitle'), 'Repair Windows files?');
    assert.equal(await text(page, '#brWfAskMsg'), S.q);
    assert.equal(await text(page, '#brWfAskIso'), S.qIso);
    assert.equal(await text(page, '#brWfAskWarnText'), S.qWarn);
    assert.equal(await text(page, '.br-wf-tick'), 'I have an image or a copy of the customer\'s data.That is the only undo.');
    assert.equal(await vis(page, '#brWfAskBl'), false);
    assert.equal(await page.isDisabled('#brWfAskGo'), true, 'OK is off until ticked');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'brWfAskCancel');
    await page.check('#brWfAskTick');
    assert.equal(await page.isEnabled('#brWfAskGo'), true);
    await shot(page, 'f1-question-' + tone, '#brWfAsk .modal__panel');
    await page.uncheck('#brWfAskTick');
    assert.equal(await page.isDisabled('#brWfAskGo'), true);
    // Escape closes and focus goes back to the button.
    await page.keyboard.press('Escape');
    assert.equal(await vis(page, '#brWfAsk'), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'brWcFiles');
    await done(page);
  }
  // Same update level: no warn line.
  let page = await open();
  await ask(page);
  assert.equal(await vis(page, '#brWfAskWarn'), false);
  assert.equal(await vis(page, '#brWfAskIso'), true);
  // Cancel button.
  await page.click('#brWfAskCancel');
  assert.equal(await vis(page, '#brWfAsk'), false);
  // A held Enter (repeat) on the ticked dialog does not start anything.
  await ask(page);
  await page.check('#brWfAskTick');
  await page.focus('#brWfAskGo');
  await page.evaluate(() => {
    const go = document.getElementById('brWfAskGo');
    const ev = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    go.dispatchEvent(ev);
    window.__prevented = ev.defaultPrevented;
  });
  assert.equal(await page.evaluate(() => window.__prevented), true, 'a repeated Enter is swallowed');
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'repairFiles')), []);
  await done(page);
  // Everything from main goes in as text: markup in the ask creates no element.
  const evil = JSON.parse(JSON.stringify(ANS.ready));
  const img = '<img src=x onerror="window.__pwned=1">';
  evil.fileRepair.ask.message = img; evil.fileRepair.ask.isoLine = img; evil.fileRepair.ask.warn = img; evil.fileRepair.ask.bitlocker = img;
  page = await open({ check: evil });
  await ask(page);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#brWfAsk img').length), 0);
  assert.equal(await text(page, '#brWfAskMsg'), img);
  assert.equal(await vis(page, '#brWfAskBl'), true, 'the BitLocker line shows when main sends one');
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  await done(page);
});

test('question: not started in a customer view; main\'s dialog cancelled leaves the check usable', { skip: skip() }, async () => {
  let page = await open();
  await page.evaluate(() => { window.tmPresent = { on: () => true }; });
  await page.click('#brWcFiles');
  assert.equal(await vis(page, '#brWfAsk'), false);
  assert.match(await text(page, '#toast'), /A customer view is on screen, so Windows file repair was not started\. Nothing was changed\./);
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'repairFiles')), []);
  await done(page);
  page = await open();
  await go(page);
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'repairFiles')), [['repairFiles', CHECK_ID]], 'only the check id is sent');
  await finish(page, { ok: false, cancelled: true, code: 'cancelled', error: 'Stopped. Nothing was changed.', checkUsed: false });
  assert.equal(await vis(page, '#brWfProgCard'), false);
  assert.equal(await vis(page, '#brWcVerdict'), true, 'back to the check result');
  assert.equal(await vis(page, '#brError'), false, 'no message line for a cancelled dialog');
  assert.match(await text(page, '#toast'), /Nothing was changed\./);
  assert.equal(await page.isEnabled('#brWcFiles'), true, 'the check id is still usable');
  await done(page);
});

// ---------- progress (frame 2) ----------
test('progress: steps tick, Still working small, the three Stop states and after pressing Stop', { skip: skip() }, async () => {
  for (const tone of ['dark', 'light']) {
    const page = await open({ light: tone === 'light' });
    await go(page);
    assert.equal(await vis(page, '#brWcVerdict'), false, 'it replaces the findings card');
    assert.equal(await vis(page, '#brWcFinds'), false);
    assert.equal(await text(page, '#brWfTitle'), S.title);
    assert.equal(await text(page, '#brWfProgCard .br-card__head .br-note'), 'This changes the customer\'s disk. Leave the drive connected and this PC awake.');
    assert.equal(await page.isDisabled('#brScan'), true, 'Look again is off while it runs');
    await page.evaluate(() => { window.__emit({ step: 'recheck', msg: '', canCancel: true, stop: 'now', mins: -1, pct: -1 }); });
    await page.waitForTimeout(30);
    await page.evaluate(() => { window.__emit({ step: 'iso', msg: '', canCancel: true, stop: 'now', mins: -1, pct: -1 }); });
    const lines = () => page.evaluate(() => [...document.querySelectorAll('#brWfProg li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()));
    let l = await lines();
    assert.match(l[0], /^✓ ?Checking the drive is still the same one ?\d+ s$/);
    assert.equal(l[1], 'Opening the Windows ISO…');
    assert.deepEqual(l.slice(2), ['Mend the store of Windows parts (DISM)', 'Put back damaged system files (SFC)', 'Close the ISO and tidy up']);
    assert.equal(await text(page, '#brWfStop'), 'Stop');
    assert.equal(await page.isEnabled('#brWfStop'), true);
    assert.equal(await text(page, '#brWfStopNote'), S.stopNow);
    assert.equal(await text(page, '#brWfLive'), 'Opening the Windows ISO');
    await shot(page, 'f2a-before-change-' + tone, '#brWfProgCard');
    // During DISM.
    await page.evaluate(() => { window.__emit({ step: 'dism', msg: '', canCancel: false, stop: 'after-step', mins: -1, pct: -1 }); });
    await page.evaluate(() => { window.__emit({ step: 'dism', msg: '', canCancel: false, stop: 'after-step', mins: 23, pct: 41 }); });
    l = await lines();
    assert.match(l[1], /^✓ ?Opening the Windows ISO ?\d+ s$/);
    assert.equal(l[2], 'Mending the store of Windows parts…Still working: 23 min, 41%');
    assert.equal(await text(page, '#brWfStop'), 'Stop after this step');
    assert.equal(await page.isEnabled('#brWfStop'), true);
    assert.equal(await text(page, '#brWfStopNote'), S.stopAfter);
    assert.equal(await text(page, '#brWfLive'), 'Mending the store of Windows parts', 'the 30-second update is not read out');
    await shot(page, 'f2b-during-dism-' + tone, '#brWfProgCard');
    // Minutes without a percentage.
    await page.evaluate(() => { window.__emit({ step: 'dism', msg: '', canCancel: false, stop: 'after-step', mins: 24, pct: -1 }); });
    assert.equal((await lines())[2], 'Mending the store of Windows parts…Still working: 24 min');
    // Pressing Stop during DISM.
    await page.evaluate(() => { window.__cancel = { ok: true, data: { afterStep: true } }; });
    await page.click('#brWfStop');
    await page.waitForTimeout(30);
    assert.equal(await text(page, '#brWfStop'), 'Stop after this step');
    assert.equal(await page.isDisabled('#brWfStop'), true);
    assert.equal(await text(page, '#brWfStopNote'), S.stopAsked);
    await page.evaluate(() => { window.__emit({ step: 'dism', msg: '', canCancel: false, stop: 'after-step', mins: 25, pct: 60 }); });
    assert.equal(await page.isDisabled('#brWfStop'), true, 'later progress keeps it off');
    assert.equal(await text(page, '#brWfStopNote'), S.stopAsked);
    assert.equal((await page.evaluate(() => window.__calls.filter((c) => c[0] === 'cancel'))).length, 1, 'cancel called once');
    await shot(page, 'f2c-after-stop-' + tone, '#brWfStopRow');
    await finish(page, { ok: true, data: CARDS.stopped });
    await done(page);
  }
  // During SFC and the tidy-up.
  for (const tone of ['dark', 'light']) {
    const page = await open({ light: tone === 'light' });
    await go(page);
    for (const step of ['recheck', 'iso', 'dism']) await page.evaluate((s) => window.__emit({ step: s, msg: '', canCancel: s !== 'dism', stop: s === 'dism' ? 'after-step' : 'now', mins: -1, pct: -1 }), step);
    await page.evaluate(() => window.__emit({ step: 'sfc', msg: '', canCancel: false, stop: 'none', mins: 3, pct: -1 }));
    assert.equal(await text(page, '#brWfStop'), 'Stop');
    assert.equal(await page.isDisabled('#brWfStop'), true);
    assert.equal(await text(page, '#brWfStopNote'), S.stopNone);
    await shot(page, 'f2d-during-sfc-' + tone, '#brWfProgCard');
    await page.evaluate(() => window.__emit({ step: 'tidy', msg: '', canCancel: false, stop: 'none', mins: -1, pct: -1 }));
    assert.equal(await page.isDisabled('#brWfStop'), true);
    await finish(page, { ok: true, data: CARDS.ok });
    await done(page);
  }
  // Stop before the disk is changed: main stops it; the refusal comes from the repair.
  const page = await open();
  await go(page);
  await page.evaluate(() => window.__emit({ step: 'recheck', msg: '', canCancel: true, stop: 'now', mins: -1, pct: -1 }));
  await page.click('#brWfStop');
  await page.waitForTimeout(30);
  assert.equal(await text(page, '#brWfStopNote'), 'Stopping…');
  assert.equal(await page.isDisabled('#brWfStop'), true);
  await page.evaluate(() => window.__emit({ step: 'iso', msg: '', canCancel: true, stop: 'now', mins: -1, pct: -1 }));
  assert.equal(await page.isDisabled('#brWfStop'), true, 'a stop already asked for stays off');
  // Too late (main's answer) during SFC.
  await page.evaluate(() => { window.__cancel = { ok: false, error: 'The stop request could not be passed on.' }; });
  await finish(page, { ok: false, code: 'cancelled', cancelled: true, checkUsed: true, error: 'Stopped. Nothing was changed.' });
  // Review E2E-6: Stop pressed before anything changed reads "was stopped", not "was not started".
  assert.equal(await text(page, '#brError b'), 'Windows file repair was stopped');
  assert.equal(await text(page, '#brError span'), 'Stopped. Nothing was changed.');
  assert.equal(await page.isDisabled('#brWcFiles'), true, 'a used check id: Look again first');
  assert.equal(await text(page, '#brWcFilesNote'), 'Not available. Press Look again, then check this Windows, before trying again.');
  await done(page);
});

// ---------- results (frames 3 and 4) and the note (frame 5) ----------
test('results: each card as drawn, Show what Windows said, ticket note', { skip: skip() }, async () => {
  const expect = {
    ok: { tone: 'ok', head: 'Windows file repair ran to the end', rows: [
      { name: 'DISM, 31 min', text: 'Windows found 14 damaged parts and repaired all of them.', small: '', pill: 'Repaired', tone: 'ok' },
      { name: 'SFC, 12 min', text: 'Windows found damaged system files and repaired them.', small: '', pill: 'Repaired', tone: 'ok' }],
    iso: 'Repair files came from a Windows 11 26H2 ISO.', next: 'Next: put the drive back in the PC and start it.', again: true, said: true },
    warn: { tone: 'warn', head: 'Windows file repair ran to the end', rows: [
      { name: 'DISM, 18 min', text: 'Windows couldn\'t find the repair files it needed in the ISO.', small: 'This is common when the ISO isn\'t at the same update level or language as the customer\'s Windows.', pill: 'No repair files', tone: 'warn' },
      { name: 'SFC, 11 min', text: 'Windows found damaged system files and couldn\'t repair 3 of them.', small: '', pill: 'Not repaired', tone: 'bad' }],
    iso: 'Repair files came from a Windows 11 26H2 ISO, at a different update level from the customer\'s Windows.', next: 'Next: for a better match, add an ISO made for the same Windows update level, then check and repair again.', again: false, said: true },
    stopped: { tone: 'warn', head: 'Windows file repair was stopped after the first step', rows: [
      { name: 'DISM, 26 min', text: 'Windows found no damage in its store of parts.', small: '', pill: 'No damage', tone: 'ok' },
      { name: 'SFC', text: 'Not run, because you stopped it after DISM.', small: '', pill: 'Not run', tone: 'flat' }],
    // Review E2E-4: the sample's stopped card has no "To run it again" line.
    iso: 'Repair files came from a Windows 11 26H2 ISO.', next: null, again: false, said: true },
    timeout: { tone: 'warn', head: 'Windows file repair did not finish', rows: [
      { name: 'DISM, 180 min', text: 'It was still running after 3 hours and was stopped. The state of Windows on the disk is not known.', small: '', pill: 'Timed out', tone: 'bad' },
      { name: 'SFC', text: 'Not run, because of how the first step ended.', small: '', pill: 'Not run', tone: 'flat' }],
    iso: 'Repair files came from a Windows 11 26H2 ISO.', next: 'Next: press Look again, then Check this Windows, before trying anything else on this disk.', again: false, said: false },
    ended: { tone: 'warn', head: 'Windows file repair did not finish', rows: [
      { name: 'DISM, 40 min', text: 'TM Toolset lost track of it before it finished. The state of Windows on the disk is not known.', small: '', pill: 'Not known', tone: 'bad' },
      { name: 'SFC', text: 'Not run, because of how the first step ended.', small: '', pill: 'Not run', tone: 'flat' }],
    iso: 'Repair files came from a Windows 11 26H2 ISO.', next: 'Next: press Look again, then Check this Windows, before trying anything else on this disk.', again: false, said: false },
    // Review A2 (new wording, not in the sample): main keeps Boot repair busy until DISM has gone.
    lingering: { tone: 'warn', head: 'Windows file repair did not finish', rows: [
      { name: 'DISM, 40 min', text: 'TM Toolset lost track of it before it finished. The state of Windows on the disk is not known.', small: '', pill: 'Not known', tone: 'bad' },
      { name: 'SFC', text: 'Not run, because of how the first step ended.', small: '', pill: 'Not run', tone: 'flat' }],
    iso: 'Repair files came from a Windows 11 26H2 ISO.', next: 'Next: leave this PC on and the drive connected: Windows\' repair may still be running. Boot repair stays busy until it has ended. Then press Look again and check this Windows before trying anything else on this disk.', again: false, said: false },
  };
  for (const k of Object.keys(expect)) {
    for (const tone of ['dark', 'light']) {
      const e = expect[k];
      const page = await open({ light: tone === 'light' });
      await go(page);
      await finish(page, { ok: true, data: CARDS[k] });
      assert.equal(await vis(page, '#brWfProgCard'), false, k);
      assert.equal(await vis(page, '#brWfResult'), true, k);
      assert.equal(await page.getAttribute('#brWfVerdict', 'class'), 'br-result br-result--' + e.tone, k);
      assert.equal(await text(page, '#brWfHead'), e.head, k);
      assert.equal(await text(page, '#brWfSub'), S.sub, k);
      assert.deepEqual(await rowsOf(page), e.rows, k);
      assert.equal(await text(page, '#brWfIso'), e.iso, k);
      assert.equal(await vis(page, '#brWfNext'), e.next !== null, k);
      if (e.next) assert.equal(await text(page, '#brWfNext'), e.next, k);
      assert.equal(await vis(page, '#brWfAgain'), e.again, k);
      if (e.again) assert.equal(await text(page, '#brWfAgain'), S.again);
      assert.equal(await vis(page, '#brWfNote'), true, k + ': a changed disk can always be recorded');
      assert.equal(await vis(page, '#brWfSaid'), e.said, k);
      assert.equal(await vis(page, '#brWcActions'), false, k + ': the check\'s buttons stay hidden');
      assert.equal(await page.isEnabled('#brScan'), true, k + ': Look again is back');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'brWfVerdict', k);
      const all = await text(page, '#brWfResult');
      assert.doesNotMatch(all, /\bfixed\b/i, k);
      await shot(page, 'f3-' + k + '-' + tone, '#brWfResult');
      await done(page);
    }
  }
  // Show what Windows said (frame 4) and the ticket note (frame 5).
  for (const tone of ['dark', 'light']) {
    const page = await open({ light: tone === 'light' });
    await go(page);
    const said = JSON.parse(JSON.stringify(CARDS.ok));
    said.tail.dism = 'Deployment Image Servicing and Management tool\nVersion: 10.0.26100.1\n<b>Image Version: 10.0.26300.9457</b>\n[==========================100.0%==========================]\nThe restore operation completed successfully.\nThe operation completed successfully.';
    await finish(page, { ok: true, data: said });
    assert.equal(await page.getAttribute('#brWfSaid', 'aria-expanded'), 'false');
    assert.equal(await vis(page, '#brWfSaidBox'), false);
    await page.click('#brWfSaid');
    assert.equal(await vis(page, '#brWfSaidBox'), true);
    assert.equal(await page.getAttribute('#brWfSaid', 'aria-expanded'), 'true');
    assert.equal(await text(page, '#brWfSaid'), 'Show what Windows said');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#brWfSaidBox *').length), 0, 'plain text only');
    assert.equal(await page.evaluate(() => document.getElementById('brWfSaidBox').tagName), 'PRE');
    assert.match(await page.evaluate(() => document.getElementById('brWfSaidBox').textContent), /<b>Image Version/);
    await shot(page, 'f4-said-' + tone, '#brWfResult');
    await page.click('#brWfSaid');
    assert.equal(await vis(page, '#brWfSaidBox'), false);
    assert.equal(await page.getAttribute('#brWfSaid', 'aria-expanded'), 'false');
    assert.deepEqual(await page.evaluate(() => window.__notes), [], 'nothing is sent until the button is pressed');
    await page.click('#brWfNote');
    const notes = await page.evaluate(() => window.__notes);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].subject, 'TM Toolset — Windows file repair');
    const h = notes[0].html;
    assert.match(h, /^<p><strong>TM Toolset — Windows file repair<\/strong><br>[^<]+<\/p>/);
    assert.ok(h.includes('<p>Ran Windows&#39; own file repair against Windows 11 26H2 on a Samsung SSD 870 EVO 500 GB, on the bench with the drive connected to a bench PC.</p>') || h.includes('<p>Ran Windows\' own file repair against Windows 11 26H2 on a Samsung SSD 870 EVO 500 GB, on the bench with the drive connected to a bench PC.</p>'), h);
    assert.ok(h.includes('<ul><li>DISM: Windows found 14 damaged parts and repaired all of them.</li><li>SFC: Windows found damaged system files and repaired them.</li></ul>'), h);
    assert.ok(/<p>Repair files came from a Windows 11 26H2 ISO\. Files on the disk may have been changed\. The PC has not been started yet, so this doesn(&#39;|')t show it will start\.<\/p>$/.test(h), h);
    assert.doesNotMatch(h, /Deployment Image|restore operation|Image Version/, 'the tools\' words never go in the note');
    assert.doesNotMatch(h, /\bfixed\b/i);
    await done(page);
  }
  // Values in the note are escaped.
  const page = await open();
  await go(page);
  const evil = JSON.parse(JSON.stringify(CARDS.ok));
  evil.noteLines.opening = '<img src=x onerror=alert(1)>'; evil.noteLines.rows[0].text = '<script>x</script>';
  evil.card.headline = '<img src=x onerror="window.__pwned=1">';
  await finish(page, { ok: true, data: evil });
  assert.equal(await page.evaluate(() => document.querySelectorAll('#brWfResult img').length), 0);
  await page.click('#brWfNote');
  const h = (await page.evaluate(() => window.__notes))[0].html;
  assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt;') && h.includes('&lt;script&gt;x&lt;/script&gt;') && !/<img|<script/.test(h), h);
  await done(page);
});

test('refusal: in the message line as drawn; a lost run says so; Look again clears the card', { skip: skip() }, async () => {
  for (const tone of ['dark', 'light']) {
    const page = await open({ light: tone === 'light' });
    await go(page);
    await finish(page, REFUSED);
    assert.equal(await vis(page, '#brWfProgCard'), false);
    assert.equal(await vis(page, '#brWcVerdict'), true, 'the check result again');
    assert.equal(await page.getAttribute('#brError', 'class'), 'br-state br-state--warn br-wf-refused');
    assert.equal(await text(page, '#brError b'), S.refused);
    assert.equal(await text(page, '#brError span'), S.hib);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'brError');
    await shot(page, 'f3-refused-' + tone, '#brError');
    await done(page);
  }
  let page = await open();
  await go(page);
  await finish(page, { ok: false, code: 'files-lost', error: rules.filesMessage('files-lost'), checkUsed: true });
  assert.equal(await text(page, '#brError b'), 'Windows file repair stopped unexpectedly');
  assert.equal(await text(page, '#brError span'), rules.filesMessage('files-lost'));
  assert.equal(await page.isDisabled('#brWcFiles'), true);
  await done(page);
  // The call itself failing: never "not started", and the check is treated as used.
  page = await open();
  await go(page);
  await page.evaluate(() => window.__finish(Promise.reject(new Error('gone'))));
  await page.waitForTimeout(60);
  assert.equal(await text(page, '#brError b'), 'Windows file repair stopped unexpectedly');
  assert.equal(await page.isDisabled('#brWcFiles'), true);
  // Look again: the scan resets the screen, and the next message line is a plain one.
  await page.click('#brScan'); await page.waitForSelector('#brPick:not([hidden])');
  assert.equal(await vis(page, '#brError'), false);
  assert.equal(await page.getAttribute('#brError', 'class'), 'scan-error');
  assert.equal(await vis(page, '#brWfResult'), false);
  await done(page);
  // A result card goes away on Look again too.
  page = await open();
  await go(page);
  await finish(page, { ok: true, data: CARDS.ok });
  await page.click('#brScan'); await page.waitForSelector('#brPick:not([hidden])');
  assert.equal(await vis(page, '#brWfResult'), false);
  assert.equal(await vis(page, '#brWfProgCard'), false);
  await done(page);
});

test('narrow window: the result card and the question fit at 420px', { skip: skip() }, async () => {
  const page = await open({ width: 420, check: ANS.level });
  await ask(page);
  const over = await page.evaluate(() => { const p = document.querySelector('#brWfAsk .modal__panel'); return p.scrollWidth - p.clientWidth; });
  assert.ok(over <= 1, 'question has no sideways scroll: ' + over);
  await shot(page, 'n1-question-420', '#brWfAsk .modal__panel');
  await page.check('#brWfAskTick'); await page.click('#brWfAskGo');
  await finish(page, { ok: true, data: CARDS.warn });
  const o2 = await page.evaluate(() => { const p = document.getElementById('brWfResult'); return p.scrollWidth - p.clientWidth; });
  assert.ok(o2 <= 1, 'result card has no sideways scroll: ' + o2);
  await shot(page, 'n2-result-420', '#brWfResult');
  await done(page);
});
