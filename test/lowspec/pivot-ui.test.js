'use strict';

// Where the rest of the app meets Low-spec PC, run in Chromium on the real
// index.html, styles.css and scripts, with the page's strict CSP in force: the
// line and the marked cards under "What's the job?", the chip, the reason line
// and the three steps in a job, the card beside Windows 11 readiness, and the
// customer report as the Report tab builds it.
//
// window.lowSpec is a stand-in that answers with what the real engine
// (src/main/lowspec) says about three made-up PCs: see pivot-helpers.js. The
// job list is kept by a stand-in for the stick, so a reload is "the PC
// restarted and TM Toolset opened again". Nothing reads or changes a PC.
//
//   NODE_PATH=$(npm root -g) node --test test/lowspec/pivot-ui.test.js
//   LS_PIVOT_SHOTS=<folder>  also saves a picture of each view.
//
// Needs Playwright with Chromium. Without it every test is skipped, and says so.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const H = require('./pivot-helpers');

const ROOT = H.ROOT;
const PAGE = pathToFileURL(path.join(ROOT, 'src', 'renderer', 'index.html')).href;
const SHOTS = process.env.LS_PIVOT_SHOTS || '';
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }
const skip = chromium ? false : 'Playwright is not installed here';
const cards = require(path.join(ROOT, 'src', 'main', 'scanner', 'cards-ipc.js'));

const LS3 = ['lowspec-before', 'lowspec-changes', 'lowspec-after'];
const PICK_ADDED = 'This PC is low-spec: 4 GB of memory, 2 cores, a hard disk. Tune-up, New PC setup and Maintenance visit add the low-spec steps: two idle readings and a short list of things to switch off. Allow about 30 minutes more, most of it waiting.';
const LINE_ADDED = 'This PC is low-spec: 4 GB of memory, 2 cores, a hard disk. Three steps marked \u201cLow-spec PC\u201d were added. They need two restarts and about 15 minutes of waiting each time.';

// ---- the stand-in for the preload, run in the page before its scripts ----
function stub(cfg) {
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const T = { calls: [], other: [], subs: [], saves: [] };
  window.T = T;
  // What main and the stick hold is kept outside the page (window.pivotStore), as it is outside the
  // page in the app, so it is still there when the page is loaded again.
  const store = (op, key, value) => window.pivotStore(op, key, value === undefined ? null : value);
  // What main says from now on, then main's "something changed".
  T.set = async (patch, quiet) => { await store('merge', 'status', copy(patch)); if (!quiet) for (const cb of T.subs.slice()) cb({ type: 'changed' }); };
  const ans = (name, fn) => async (arg) => { T.calls.push([name, arg === undefined ? null : copy(arg)]); return { ok: true, data: await fn(arg) }; };
  if (!cfg.missing) {
    window.lowSpec = {
      status: ans('status', () => store('get', 'status')),
      result: cfg.resultFails ? async () => ({ ok: false, error: 'Low-spec PC could not read its record.' }) : ans('result', () => store('get', 'result')),
      list: ans('list', () => ({ rows: [] })),
      startReading: ans('startReading', () => null), stopReading: ans('stopReading', () => null),
      apply: ans('apply', () => ({})), putBack: ans('putBack', () => ({})), restartNow: ans('restartNow', () => ({})),
      finishWithoutFigures: ans('finishWithoutFigures', () => store('get', 'result')), setReport: ans('setReport', () => ({ leaveOut: false })),
      onEvent: (cb) => { T.subs.push(cb); return () => { T.subs = T.subs.filter((x) => x !== cb); }; },
    };
  }
  // The stick's job list for this PC.
  window.jobs = {
    get: async () => ({ ok: true, data: await store('get', 'job') }),
    save: async (a) => { const d = Object.assign(copy(a.data), { updatedAt: Date.now() }); T.saves.push(d); await store('set', 'job', d); return { ok: true, data: d }; },
    clear: async () => { await store('set', 'job', null); return { ok: true }; },
    findMoved: async () => ({ ok: true, data: null }), adoptMoved: async () => ({ ok: false, error: 'stand-in' }),
  };
  // Everything else the page's own scripts expect: quiet answers, so they load.
  const quiet = (name) => new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : (...a) => {
    T.other.push([name + '.' + String(k), a.length ? a[0] : null]);
    if (name === 'scanner' && k === 'cards') return Promise.resolve({ ok: true, data: copy(cfg.cards) });
    if (name === 'appInfo' && k === 'version') return Promise.resolve(cfg.version);
    if (name === 'rescue' && k === 'context' && cfg.rescue) return Promise.resolve({ ok: true, data: { winpe: true, network: false, from: 'the TM stick', drives: [], jobs: [] } });
    if (name === 'report' && k === 'branding') return Promise.resolve({ ok: true, data: { name: 'Technical Merritt Computer Services' } });
    if (name === 'sys' && k === 'open') return Promise.resolve(true);
    return /^on[A-Z]/.test(String(k)) ? () => {} : Promise.resolve({ ok: false, error: 'stand-in' });
  }) });
  for (const n of cfg.names) if (n !== 'lowSpec' && n !== 'jobs') window[n] = quiet(n);
}
const NAMES = [...fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.js'), 'utf8').matchAll(/exposeInMainWorld\('(\w+)'/g)].map((m) => m[1]);
const VERSION = require(path.join(ROOT, 'package.json')).version;

let browser = null;
const S = {};          // lowspec:status for each made-up PC, as the engine answers it
let CARDS = null;      // scan:cards for the made-up scan
test.before(async () => {
  if (!chromium) return;
  browser = await chromium.launch();
  S.low = await H.engineStatus('low');
  S.borderline = await H.engineStatus('borderline');
  S.fine = await H.engineStatus('fine');
  S.rescue = await H.engineStatus('low', { rescue: true });
  const c = cards.buildCards(H.scan(), H.T0);
  CARDS = { win11: c.win11, baseline: c.baseline, osLine: c.osLine, pcLine: c.pcLine };
});
test.after(async () => { if (browser) await browser.close(); });

async function boot(t, cfg = {}) {
  const ctx = await browser.newContext({ viewport: { width: cfg.width || 1284, height: cfg.height || 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  const bad = [];
  // The stand-ins answer other tabs' start-up calls with nothing, which some of them trip on: only the files this part owns count.
  page.on('pageerror', (e) => { if (/jobs-ui\.js|jobs-data\.js|scanner-cards-ui\.js|report-ui\.js|report-build\.js/.test(e.stack || '')) bad.push(e.message); });
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) bad.push(m.text()); });
  const net = [];
  page.on('request', (r) => { if (!/^(file|data):/.test(r.url())) net.push(r.url()); });
  const kept = JSON.parse(JSON.stringify({ status: cfg.status || S.low, result: cfg.result || H.engineResult(), job: cfg.job || null }));
  await page.exposeFunction('pivotStore', (op, key, value) => {
    if (op === 'set') kept[key] = value;
    if (op === 'merge') Object.assign(kept[key], value);
    return kept[key] === undefined ? null : kept[key];
  });
  await page.addInitScript(stub, { names: NAMES, version: VERSION, missing: cfg.missing, rescue: cfg.rescue, resultFails: cfg.resultFails, cards: CARDS });
  const ready = async () => {
    await page.waitForFunction(() => window.TMJobs && window.tmSelectTab && window.tmConfirm && document.getElementById('jobHost').childElementCount > 0);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
  };
  await page.goto(PAGE);
  await ready();
  const host = page.locator('#jobHost');
  const p = {
    page, bad, net, host,
    set: (fn, arg) => page.evaluate(fn, arg),
    // What main says from now on, and its "something changed".
    main: async (patch, quiet) => { await page.evaluate(([x, q]) => window.T.set(x, q), [patch, !!quiet]); await page.waitForTimeout(150); },
    // The PC restarted and TM Toolset opened again on the same stick.
    restart: async () => { await page.reload(); await ready(); },
    pickLine: () => page.evaluate(() => { const n = document.querySelector('#jobLowSpecPick .db-preset__text'); return n ? n.textContent : null; }),
    cards: () => page.evaluate(() => [...document.querySelectorAll('#jobHost .job-card')].map((c) => ({
      id: c.dataset.fkey.replace('card:', ''), name: c.querySelector('.job-card__name').textContent, ls: (c.querySelector('.job-card__ls') || {}).textContent || '', meta: c.querySelector('.job-card__meta').textContent,
    }))),
    card: (id) => page.locator('#jobHost .job-card[data-fkey="card:' + id + '"]'),
    start: async (id) => { await page.locator('#jobHost .job-card[data-fkey="card:' + id + '"]').click(); await page.waitForSelector('#jobPlanTitle'); await page.waitForTimeout(200); },
    chip: () => page.evaluate(() => { const c = document.getElementById('jobLowSpecChip'); return c ? { text: c.textContent, on: c.classList.contains('job-opt--on'), label: c.getAttribute('aria-label') } : null; }),
    line: () => page.evaluate(() => { const n = document.getElementById('jobLowSpec'); return n ? { text: n.querySelector('.db-preset__text').textContent, buttons: [...n.querySelectorAll('button')].map((b) => b.textContent) } : null; }),
    lineBtn: (name) => page.locator('#jobLowSpec').getByRole('button', { name, exact: false }).filter({ hasText: name }),
    // The step list as it is drawn: groups with their tags, steps with their number, tag, state and note.
    plan: () => page.evaluate(() => {
      const out = { groups: [], steps: [] };
      for (const h of document.querySelectorAll('#jobHost > h3.job-group')) {
        const tag = h.querySelector('.job-tag');
        const title = [...h.childNodes].filter((x) => x !== tag).map((x) => x.textContent).join('').trim();
        out.groups.push({ title, tag: tag ? tag.textContent : '' });
        const list = h.nextElementSibling;
        for (const li of (list && list.matches('ol.job-steps') ? list.querySelectorAll('.job-step') : [])) {
          const t = li.querySelector('.job-step__title');
          const tg = t.querySelector('.job-tag');
          const dot = li.querySelector('.job-dot');
          out.steps.push({
            n: out.steps.length + 1, id: dot.dataset.fkey.replace(':dot', ''), group: title, tag: tg ? tg.textContent : '',
            title: [...t.childNodes].filter((x) => x !== tg).map((x) => x.textContent).join('').trim(),
            done: li.classList.contains('job-step--done'), note: li.querySelector('.job-step__res').textContent.trim(), why: li.querySelector('.job-step__why').textContent,
          });
        }
      }
      return out;
    }),
    prog: () => page.evaluate(() => (document.querySelector('#jobHost .job-prog__text') || {}).textContent || ''),
    saved: () => page.evaluate(() => window.T.saves[window.T.saves.length - 1] || null),
    tab: () => page.evaluate(() => (document.querySelector('.tab.tab--active') || {}).dataset.tab || ''),
    toast: () => page.evaluate(() => document.getElementById('toast').textContent),
    // Nothing these screens draw may carry an inline style or handler.
    async clean(sel) {
      const found = await page.evaluate((s) => {
        const out = [];
        for (const n of document.querySelectorAll(s.split(',').map((x) => x.trim() + ', ' + x.trim() + ' *').join(', '))) {
          if (n.hasAttribute('style')) out.push('style on ' + n.className);
          for (const a of n.getAttributeNames()) if (/^on/i.test(a)) out.push(a + ' on ' + n.tagName);
        }
        return out;
      }, sel);
      assert.deepEqual(found, []);
      assert.deepEqual(bad, []);
      assert.deepEqual(net, [], 'nothing left the page');
    },
    async shot(name, sel, tall) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      const file = path.join(SHOTS, name + '.png');
      // The app scrolls inside its own frame, so a tall window shows the whole list.
      const was = page.viewportSize();
      await page.setViewportSize({ width: was.width, height: tall || was.height });
      await page.waitForTimeout(120);
      if (sel) await page.locator(sel).first().screenshot({ path: file });
      else await page.screenshot({ path: file, fullPage: true });
      await page.setViewportSize(was);
    },
  };
  return p;
}

// ---------------------------------------------------------------------------
// "What's the job?"
// ---------------------------------------------------------------------------
test('the picker on a Low PC: one line, three marked cards, honest counts and times', { skip }, async (t) => {
  const p = await boot(t);
  assert.equal(await p.pickLine(), PICK_ADDED);
  assert.deepEqual(await p.set(() => [...document.querySelectorAll('#jobLowSpecPick button')].map((b) => b.textContent)), ['See why']);
  const c = await p.cards();
  const by = (id) => c.find((x) => x.id === id);
  assert.deepEqual(c.filter((x) => x.ls).map((x) => [x.name, x.ls]), [['New PC setup', 'Low-spec PC: steps added'], ['Tune-up', 'Low-spec PC: steps added'], ['Maintenance visit', 'Low-spec PC: steps added']]);
  assert.equal(by('newpc').meta, 'Up to 22 steps (28 for a custom build) \u00b7 about 75 min');
  assert.equal(by('tuneup').meta, 'Up to 21 steps \u00b7 about 75 min');
  assert.equal(by('visit').meta, 'Up to 19 steps \u00b7 about 60 min');
  await p.shot('picker-low');
  // "See why" opens the Low-spec PC tab; nothing is asked of main but its status.
  await p.page.locator('#jobLowSpecPick button').click();
  assert.equal(await p.tab(), 'lowspec');
  assert.deepEqual(await p.set(() => [...new Set(window.T.calls.map((x) => x[0]))].filter((n) => !['status', 'list', 'result'].includes(n))), []);
  await p.clean('#jobHost');
});

test('the picker on a Fine PC is as it always was; on a Borderline PC the steps are offered, not added', { skip }, async (t) => {
  const fine = await boot(t, { status: S.fine });
  assert.equal(await fine.pickLine(), null);
  const f = await fine.cards();
  assert.ok(f.every((x) => !x.ls));
  const std = Object.fromEntries(f.map((x) => [x.id, x.meta]));
  assert.equal(std.tuneup, 'Up to 19 steps \u00b7 about 45 min');
  assert.equal(std.newpc, 'Up to 20 steps (26 for a custom build) \u00b7 about 45 min');
  assert.equal(std.visit, 'Up to 16 steps \u00b7 about 30 min');

  const b = await boot(t, { status: S.borderline });
  assert.equal(await b.pickLine(), 'This PC is borderline: 8 GB of memory. Tune-up, New PC setup and Maintenance visit offer the low-spec steps: two idle readings and a short list of things to switch off. One click adds them. They take about 30 minutes more, most of it waiting.');
  const c = await b.cards();
  assert.deepEqual(c.filter((x) => x.ls).map((x) => [x.id, x.ls]), [['newpc', 'Low-spec PC: steps offered'], ['tuneup', 'Low-spec PC: steps offered'], ['visit', 'Low-spec PC: steps offered']]);
  assert.deepEqual(Object.fromEntries(c.map((x) => [x.id, x.meta])), std, 'nothing is added to the counts until the technician adds the steps');
  await b.shot('picker-borderline');

  // The other jobs' cards are the same on all three PCs.
  const low = await boot(t);
  const l = await low.cards();
  for (const x of l) if (!['tuneup', 'newpc', 'visit'].includes(x.id)) assert.equal(x.meta, std[x.id], x.id);
});

// ---------------------------------------------------------------------------
// In a job
// ---------------------------------------------------------------------------
const ls = (plan) => plan.steps.filter((x) => LS3.includes(x.id)).map((x) => [x.n, x.title, x.group, x.tag]);

test('Tune-up on a Low PC: the chip, the reason line, step 6 and "Lighten the load"', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  assert.deepEqual(await p.chip(), { text: 'Low-spec PC: Yes (detected)', on: true, label: 'Low-spec PC: Yes (detected). Press to remove the three low-spec steps.' });
  assert.deepEqual(await p.line(), { text: LINE_ADDED, buttons: ['See why', 'Not low-spec: remove them'] });
  // Laptop or desktop is not known yet in this stand-in, so the battery step is listed: 21, as on the sample's laptop.
  const plan = await p.plan();
  assert.equal(plan.steps.length, 21);
  assert.equal(await p.prog(), '0 of 21 done');
  assert.deepEqual(plan.groups, [{ title: 'Look first', tag: '' }, { title: 'Clean it inside', tag: '' }, { title: 'Speed it up', tag: '' }, { title: 'Lighten the load', tag: 'Low-spec PC' }, { title: 'Hand it over', tag: '' }]);
  assert.deepEqual(ls(plan), [[6, 'Idle reading, before', 'Look first', 'Low-spec PC'], [16, 'Low-spec changes', 'Lighten the load', ''], [17, 'Restart and read again', 'Lighten the load', '']]);
  assert.equal(plan.steps[5].why, 'What it uses with nothing open, before any change. About 15 minutes: restart, 10 to settle, 3 to read. Hands off.');
  assert.equal(plan.steps[15].why, 'Switch off what this PC can do without. You choose each one, and every change can be put back.');
  assert.equal(plan.steps[16].why, 'The same idle reading after a restart, so the report shows before and after. About 15 minutes, hands off.');
  assert.ok(!plan.steps.some((x) => x.title === 'Startup items'), '"Low-spec changes" takes its place');
  // The stick keeps a yes, and nothing about why.
  const saved = await p.saved();
  assert.deepEqual(saved.opts, { lowspec: true });
  assert.doesNotMatch(JSON.stringify(saved), /4 GB|hard disk|cores|i3-8130U/);
  await p.shot('job-tuneup', null, 1900);
  // A step's "Open" goes to the Low-spec PC tab.
  await p.page.locator('#jobHost [data-fkey="lowspec-before:open"]').click();
  assert.equal(await p.tab(), 'lowspec');
  await p.page.locator('.tab[data-tab="overview"]').click();
  await p.page.locator('#jobLowSpec [data-fkey="ls:why"]').click();
  assert.equal(await p.tab(), 'lowspec');
  await p.clean('#jobLowSpec, #jobLowSpecChip, #jobHost .job-group, #jobHost .job-step');
});

test('New PC setup and Maintenance visit take the same three steps in the same places', { skip }, async (t) => {
  const np = await boot(t);
  await np.start('newpc');
  let plan = await np.plan();
  assert.deepEqual(await np.chip(), { text: 'Low-spec PC: Yes (detected)', on: true, label: 'Low-spec PC: Yes (detected). Press to remove the three low-spec steps.' });
  assert.equal((await np.line()).text, LINE_ADDED);
  let at = ls(plan);
  assert.deepEqual(at.map((x) => x.slice(1)), [['Idle reading, before', 'Record it', 'Low-spec PC'], ['Low-spec changes', 'Lighten the load', ''], ['Restart and read again', 'Lighten the load', '']]);
  assert.equal(plan.steps.filter((x) => x.group === 'Record it').pop().id, 'lowspec-before');
  assert.equal(plan.groups[plan.groups.length - 2].title, 'Lighten the load');
  assert.equal(plan.groups[plan.groups.length - 2].tag, 'Low-spec PC');
  assert.ok(!plan.steps.some((x) => x.title === 'Startup items'));
  await np.shot('job-newpc', null, 1900);

  const v = await boot(t);
  await v.start('visit');
  plan = await v.plan();
  assert.equal((await v.chip()).text, 'Low-spec PC: Yes (detected)');
  at = ls(plan);
  assert.deepEqual(at.map((x) => x.slice(1)), [['Idle reading, before', 'Look', 'Low-spec PC'], ['Low-spec changes', 'Lighten the load', ''], ['Restart and read again', 'Lighten the load', '']]);
  assert.equal(plan.steps.length, 19);
  assert.equal(plan.groups[plan.groups.length - 2].title, 'Lighten the load');
  await v.shot('job-visit', null, 1900);
});

test('the technician can say it is not low-spec, and change their mind', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  await p.page.locator('#jobLowSpec [data-fkey="ls:remove"]').click();
  await p.page.waitForTimeout(150);
  assert.equal(await p.toast(), 'Removed the three low-spec steps.');
  assert.deepEqual(await p.chip(), { text: 'Low-spec PC: No (removed)', on: false, label: 'Low-spec PC: No (removed). Press to add the three low-spec steps.' });
  assert.deepEqual(await p.line(), { text: 'This PC is low-spec: 4 GB of memory, 2 cores, a hard disk. The low-spec steps were removed from this job.', buttons: ['Add them', 'See why'] });
  let plan = await p.plan();
  assert.equal(plan.steps.length, 19);
  assert.deepEqual(ls(plan), []);
  assert.ok(plan.steps.some((x) => x.title === 'Startup items'), 'Startup items is back');
  assert.ok(!plan.groups.some((g) => g.title === 'Lighten the load'));
  await p.page.waitForTimeout(700);
  assert.equal((await p.saved()).opts.lowspec, false, 'the stick keeps the no');
  // It stays removed when main speaks again, and after a restart.
  await p.main({});
  assert.equal((await p.plan()).steps.length, 19);
  await p.restart();
  assert.equal((await p.chip()).text, 'Low-spec PC: No (removed)');
  assert.equal((await p.plan()).steps.length, 19);
  // The chip puts them back.
  await p.page.locator('#jobLowSpecChip').click();
  await p.page.waitForTimeout(150);
  assert.equal(await p.toast(), 'Added the three low-spec steps.');
  assert.equal((await p.chip()).text, 'Low-spec PC: Yes (detected)');
  plan = await p.plan();
  assert.equal(plan.steps.length, 21);
  assert.equal(ls(plan).length, 3);
  // And the chip takes them out again.
  await p.page.locator('#jobLowSpecChip').click();
  await p.page.waitForTimeout(150);
  assert.equal((await p.plan()).steps.length, 19);
  await p.clean('#jobLowSpec, #jobLowSpecChip, #jobHost .job-group, #jobHost .job-step');
});

test('a Borderline PC: the steps are offered, one click adds them, and they can be removed again', { skip }, async (t) => {
  const p = await boot(t, { status: S.borderline });
  await p.start('tuneup');
  assert.deepEqual(await p.chip(), { text: 'Low-spec PC: Borderline (offered)', on: true, label: 'Low-spec PC: Borderline (offered). Press to add the three low-spec steps.' });
  assert.deepEqual(await p.line(), { text: 'This PC is borderline: 8 GB of memory. The low-spec steps are offered, not added. They need two restarts and about 30 minutes of waiting.', buttons: ['Add them', 'See why'] });
  let plan = await p.plan();
  assert.equal(plan.steps.length, 19);
  assert.deepEqual(ls(plan), []);
  assert.ok(plan.steps.some((x) => x.title === 'Startup items'));
  await p.shot('job-tuneup-borderline', null, 1900);
  await p.page.locator('#jobLowSpec [data-fkey="ls:add"]').click();
  await p.page.waitForTimeout(150);
  assert.equal((await p.chip()).text, 'Low-spec PC: Yes (added)');
  assert.deepEqual(await p.line(), { text: 'This PC is borderline: 8 GB of memory. Three steps marked \u201cLow-spec PC\u201d were added by you. They need two restarts and about 15 minutes of waiting each time.', buttons: ['See why', 'Remove them'] });
  plan = await p.plan();
  assert.equal(plan.steps.length, 21);
  assert.deepEqual(ls(plan).map((x) => x[0]), [6, 16, 17]);
  await p.page.waitForTimeout(700);
  assert.equal((await p.saved()).opts.lowspec, true);
  await p.restart();
  assert.equal((await p.chip()).text, 'Low-spec PC: Yes (added)');
  assert.equal((await p.plan()).steps.length, 21);
  await p.page.locator('#jobLowSpec [data-fkey="ls:remove"]').click();
  await p.page.waitForTimeout(800);
  assert.equal((await p.chip()).text, 'Low-spec PC: Borderline (offered)');
  assert.equal((await p.plan()).steps.length, 19);
  assert.equal('lowspec' in (await p.saved()).opts, false, 'back to "as detected", not a kept no');
});

test('a Fine PC: the chip says No, nothing is added, and the technician can still add the steps', { skip }, async (t) => {
  const p = await boot(t, { status: S.fine });
  await p.start('tuneup');
  assert.deepEqual(await p.chip(), { text: 'Low-spec PC: No', on: false, label: 'Low-spec PC: No. Press to add the three low-spec steps.' });
  assert.equal(await p.line(), null);
  assert.equal((await p.plan()).steps.length, 19);
  await p.shot('job-tuneup-fine', null, 1900);
  await p.page.locator('#jobLowSpecChip').click();
  await p.page.waitForTimeout(150);
  assert.equal((await p.chip()).text, 'Low-spec PC: Yes (added)');
  assert.deepEqual(await p.line(), { text: 'This PC is not low-spec. Three steps marked \u201cLow-spec PC\u201d were added by you. They need two restarts and about 15 minutes of waiting each time.', buttons: ['See why', 'Remove them'] });
  assert.equal((await p.plan()).steps.length, 21);
});

test('Health check and Second-hand check get the finding only; other jobs get nothing', { skip }, async (t) => {
  for (const job of ['health', 'used']) {
    const p = await boot(t);
    await p.start(job);
    assert.equal(await p.chip(), null, job);
    assert.deepEqual(await p.line(), { text: 'This PC is low-spec: 4 GB of memory, 2 cores, a hard disk. This job adds no steps for it. The customer report gives the upgrade advice.', buttons: ['See why'] }, job);
    assert.deepEqual(ls(await p.plan()), [], job);
    // The finding is there for Diagnosis and quote, in words only.
    assert.deepEqual(await p.set(() => window.TMJobs.results().filter((r) => r.key === 'lowspec')), [{ key: 'lowspec', label: 'Low-spec PC', text: 'Memory, drive low', kind: 'warn' }], job);
    if (job === 'health') await p.shot('job-health', null, 1900);
  }
  // "Quote an upgrade" on the Low-spec PC tab opens the Diagnosis and quote box the app already has
  // (lowspec-ui.js calls window.tmDiagnosis.open): the finding above is what it lists under "What we found".
  const q = await boot(t);
  await q.start('tuneup');
  assert.deepEqual(await q.set(() => window.TMJobs.results().filter((r) => r.key === 'lowspec').map((r) => r.text + '|' + r.kind)), ['Memory, drive low|warn']);
  await q.set(() => window.tmDiagnosis.open(document.getElementById('jobLowSpecChip')));
  await q.page.locator('#dxqModal').waitFor();
  assert.equal(await q.set(() => document.getElementById('dxqTitle').textContent), 'Diagnosis and quote');
  await q.page.keyboard.press('Escape');
  // A Borderline PC is named too, without a warning mark; a Fine one is not a finding.
  const bl = await boot(t, { status: S.borderline });
  await bl.start('health');
  assert.deepEqual(await bl.set(() => window.TMJobs.results().filter((r) => r.key === 'lowspec')), [{ key: 'lowspec', label: 'Low-spec PC', text: 'Memory borderline', kind: '' }]);
  const fine = await boot(t, { status: S.fine });
  await fine.start('health');
  assert.equal(await fine.line(), null);
  assert.deepEqual(await fine.set(() => window.TMJobs.results().filter((r) => r.key === 'lowspec')), []);
  const rep = await boot(t);
  await rep.start('repair');
  assert.equal(await rep.chip(), null);
  assert.equal(await rep.line(), null);
  assert.deepEqual(ls(await rep.plan()), []);
});

test('"Add steps from another job" offers "Tune-up: Lighten the load" in a job that has no low-spec steps', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('dead');
  // Work through the fault-finding, so the job asks what comes next.
  for (const id of ['power', 'reseat', 'inside', 'boottools', 'drives', 'firmware', 'board']) await p.page.locator('#jobHost [data-fkey="' + id + ':skip"]').click();
  await p.page.locator('#jobFoundAdd').click();
  const dlg = p.page.locator('.tmprompt-check');
  await dlg.first().waitFor();
  const offered = await p.set(() => [...document.querySelectorAll('.tmprompt-check')].map((r) => [r.querySelector('strong').textContent, r.querySelector('.tmprompt-check__detail').textContent]));
  assert.deepEqual(offered.find((x) => x[0] === 'Tune-up: Lighten the load'), ['Tune-up: Lighten the load', 'Idle reading, before, Low-spec changes, Restart and read again']);
  await p.shot('add-from-another-job');
  await p.page.locator('.tmprompt-check', { hasText: 'Tune-up: Lighten the load' }).locator('input').check();
  await p.page.getByRole('button', { name: 'Add 3 steps', exact: true }).click();
  await p.page.waitForTimeout(200);
  const plan = await p.plan();
  assert.deepEqual(plan.steps.filter((x) => x.group === 'Lighten the load').map((x) => x.id), LS3);
  assert.equal(plan.groups[plan.groups.length - 2].title, 'Lighten the load');
  // They tick themselves there too.
  await p.main({ before: { which: 'before', figures: H.before() } });
  assert.deepEqual((await p.plan()).steps.filter((x) => x.id === 'lowspec-before').map((x) => [x.done, x.note]), [[true, 'Reading taken']]);
  await p.page.waitForTimeout(700);
  assert.deepEqual((await p.saved()).added, ['tuneup:lowspec']);
  // In the three jobs the chip does this, so the group is not offered a second time there; and never in TM Rescue.
  const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'jobs-ui.js'), 'utf8');
  assert.match(src, /k === LS\.addKey && \(lsJob\(entry\.job\) \|\| !lsDetect\(\)\)/);
});

// ---------------------------------------------------------------------------
// The steps tick themselves, and survive the restart
// ---------------------------------------------------------------------------
const state = (plan) => plan.steps.filter((x) => LS3.includes(x.id)).map((x) => [x.done, x.note]);

test('the three steps tick from the engine\u2019s stage, and are still ticked after the PC restarts', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  assert.deepEqual(state(await p.plan()), [[false, ''], [false, ''], [false, '']]);
  // The before reading is taken.
  await p.main({ stage: 'changes', before: { which: 'before', figures: H.before() } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [false, ''], [false, '']]);
  assert.equal(await p.prog(), '1 of 21 done');
  // The changes are made: a count, never a name.
  const a = H.applied();
  await p.main({ stage: 'restart', applied: { at: a.at, record: a.record, done: 5, refused: 1, already: 0 }, waiting: { restart: true, afterReading: false, putBack: null, restartCard: null } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made'], [false, '']]);
  await p.page.waitForTimeout(700);
  let saved = await p.saved();
  assert.deepEqual(LS3.map((id) => saved.steps[id] && [saved.steps[id].st, saved.steps[id].note]), [['done', 'Reading taken'], ['done', '5 changes made'], undefined]);
  assert.doesNotMatch(JSON.stringify(saved), /ls-20261229|Spotify|record/);
  await p.shot('job-tuneup-ticked', null, 1900);

  // The PC restarts. TM Toolset opens again: the job, the chip and the ticks are as they were.
  await p.restart();
  assert.equal(await p.pickLine(), null, 'the job is on screen, not the picker');
  assert.equal((await p.chip()).text, 'Low-spec PC: Yes (detected)');
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made'], [false, '']]);
  assert.equal((await p.plan()).steps.length, 21);
  // The after reading is taken.
  await p.main({ stage: 'result', after: { which: 'after', figures: H.after() }, waiting: { restart: false, afterReading: false, putBack: null, restartCard: null } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made'], [true, 'Reading taken']]);
  assert.equal(await p.prog(), '3 of 21 done');
  await p.page.waitForTimeout(700);
  saved = await p.saved();
  assert.deepEqual(saved.steps['lowspec-after'].note, 'Reading taken');
  // A second restart, for good measure: nothing is lost and nothing is unticked.
  await p.restart();
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made'], [true, 'Reading taken']]);
  // The changes are put back from the result: the step stays done, and says what became of them.
  await p.main({ back: { at: a.at + 90 * H.MIN, back: 4, left: 1, open: true } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made, 1 not put back'], [true, 'Reading taken']]);
  await p.main({ back: { at: a.at + 90 * H.MIN, back: 5, left: 0, open: false } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made, then put back'], [true, 'Reading taken']]);
  // A put back from before these changes were made says nothing here.
  await p.main({ back: { at: a.at - 5 * H.MIN, back: 3, left: 0, open: false } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made'], [true, 'Reading taken']]);
  // An earlier Apply of this run is still in place (main's count of its changes): the step says so, put back or not, and never reads as plainly "put back".
  await p.main({ earlier: { changes: 2, lost: 2 } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made, 2 earlier not put back'], [true, 'Reading taken']]);
  await p.main({ back: { at: a.at + 90 * H.MIN, back: 5, left: 0, open: false } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes put back, 2 earlier not put back'], [true, 'Reading taken']]);
  await p.page.waitForTimeout(700);
  assert.deepEqual((await p.saved()).steps['lowspec-changes'].note, '5 changes put back, 2 earlier not put back', 'and the saved job record keeps it (a count)');
  // A put back that left one, with the earlier Apply still in place: all three counts, in a note short enough to keep.
  await p.main({ back: { at: a.at + 90 * H.MIN, back: 4, left: 1, open: true } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '4 put back, 1 not, 2 earlier not put back'], [true, 'Reading taken']]);
  await p.main({ earlier: { changes: 0, lost: 0 }, back: { at: a.at - 5 * H.MIN, back: 3, left: 0, open: false } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, '5 changes made'], [true, 'Reading taken']]);
  await p.clean('#jobLowSpec, #jobLowSpecChip, #jobHost .job-group, #jobHost .job-step');
});

test('the job bar on a low-spec step: no "Done" for work not yet done, and the bar does not jump ahead to the next low-spec step', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  const bar = () => p.set(() => {
    const b = document.getElementById('jobBar');
    return { n: (b.querySelector('.jobbar__n') || {}).textContent || '', step: (b.querySelector('.jobbar__step strong') || {}).textContent || '', next: (b.querySelector('.jobbar__next') || {}).textContent || '', buttons: [...b.querySelectorAll('button')].map((x) => x.textContent) };
  });
  const first = (await p.plan()).steps[0].title;
  // "Open" on step 6 goes to the Low-spec PC tab; the bar is about that step.
  await p.page.locator('#jobHost [data-fkey="lowspec-before:open"]').click();
  await p.page.waitForTimeout(200);
  assert.equal(await p.tab(), 'lowspec');
  let b = await bar();
  assert.equal(b.step, 'Idle reading, before.');
  assert.match(b.n, /^Step 6 of 21$/);
  // The step ticks itself when the reading exists: the bar offers Skip, never a "Done" for a reading not taken.
  assert.equal(b.buttons.includes('Skip'), true);
  assert.deepEqual(b.buttons.filter((x) => /^Done/.test(x)), []);
  // While the reading is under way the step list says so.
  await p.main({ reading: { which: 'before', stage: 'settling' } });
  await p.set(() => window.tmSelectTab('overview'));
  await p.page.waitForTimeout(200);
  assert.deepEqual(state(await p.plan()), [[false, 'Reading under way'], [false, ''], [false, '']]);
  await p.main({ reading: { which: 'before', stage: 'restart-first' } });
  assert.deepEqual(state(await p.plan()), [[false, 'Waiting for a restart'], [false, ''], [false, '']]);
  await p.set(() => window.tmSelectTab('lowspec'));
  // The reading is taken. Still on the Low-spec PC tab, the bar goes back to the first step
  // not yet done: it does not jump over the rest of the job to "Low-spec changes".
  await p.main({ stage: 'changes', before: { which: 'before', figures: H.before() }, reading: null });
  await p.page.waitForTimeout(200);
  assert.equal(await p.tab(), 'lowspec');
  b = await bar();
  assert.notEqual(b.step, 'Low-spec changes.');
  assert.equal(b.step, first + '.');
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [false, ''], [false, '']]);
  // Opened from its own step, "Low-spec changes" is what the bar is about, again without "Done".
  await p.set(() => window.tmSelectTab('overview'));
  await p.page.waitForTimeout(150);
  await p.page.locator('#jobHost [data-fkey="lowspec-changes:open"]').click();
  await p.page.waitForTimeout(200);
  b = await bar();
  assert.equal(b.step, 'Low-spec changes.');
  assert.deepEqual(b.buttons.filter((x) => /^Done/.test(x)), []);
  // The changes are made. The screen now says "Restart needed": the bar is about
  // that same step, "Restart and read again", and offers no "Done" of an earlier
  // step beside the screen's own "Restart now" (earlier steps are still open here).
  const a = H.applied();
  await p.main({ stage: 'restart', applied: { at: a.at, record: a.record, done: 5, refused: 1, already: 0 }, waiting: { restart: true, afterReading: false, putBack: null, restartCard: null } });
  await p.page.waitForTimeout(200);
  assert.equal(await p.tab(), 'lowspec');
  b = await bar();
  assert.equal(b.step, 'Restart and read again.');
  assert.match(b.n, /^Step 17 of 21$/);
  assert.deepEqual(b.buttons.filter((x) => /^Done/.test(x)), []);
  // The same while the after reading is under way after the restart.
  await p.main({ stage: 'after', reading: { which: 'after', stage: 'settling' }, waiting: { restart: false, afterReading: true, putBack: null, restartCard: null } });
  await p.page.waitForTimeout(200);
  b = await bar();
  assert.equal(b.step, 'Restart and read again.');
  assert.deepEqual(b.buttons.filter((x) => /^Done/.test(x)), []);
  // Away from the Low-spec PC tab the bar is about the job's next step, as always.
  await p.set(() => window.tmSelectTab('logs'));
  await p.page.waitForTimeout(200);
  assert.equal(await p.tab(), 'logs');
  b = await bar();
  assert.equal(b.step, first + '.');
});

test('on the Low-spec PC tab the bar\u2019s "Done, next step" is plain: the only orange button is the page\u2019s own', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  const done = () => p.set(() => { const d = [...document.querySelectorAll('#jobBar button')].find((x) => /^Done/.test(x.textContent)); return d ? d.className : null; });
  // The before reading is taken and the changes list is on screen; earlier steps of the job are still open.
  await p.main({ stage: 'changes', before: { which: 'before', figures: H.before() }, reading: null });
  await p.set(() => window.tmSelectTab('lowspec'));
  await p.page.waitForTimeout(250);
  // (A step that ticks itself has no "Done": Skip moves the bar to one that has.)
  for (let i = 0; i < 4 && !(await done()); i++) {
    await p.page.locator('#jobBar [data-fkey="bar:skip"]').click();
    await p.page.waitForTimeout(150);
    await p.set(() => window.tmSelectTab('lowspec'));
    await p.page.waitForTimeout(200);
  }
  assert.equal(await p.tab(), 'lowspec');
  assert.match(await done(), /\bbtn--ghost\b/);
  assert.doesNotMatch(await done(), /btn--primary/);
  // The page's own button is the one orange button.
  assert.equal(await p.set(() => [...document.querySelectorAll('#jobBar .btn--primary')].length), 0);
  assert.equal(await p.set(() => [...document.querySelectorAll('#lsBody .btn--primary')].filter((x) => x.offsetParent !== null).length), 1);
  // On any other tab it is the bar's main button, as before; and plain again on coming back.
  await p.set(() => window.tmSelectTab('logs'));
  await p.page.waitForTimeout(200);
  assert.match(await done(), /\bbtn--primary\b/);
  await p.set(() => window.tmSelectTab('lowspec'));
  await p.page.waitForTimeout(200);
  assert.match(await done(), /\bbtn--ghost\b/);
  // It still does its job: the step is ticked and the bar moves on.
  const before = await p.set(() => document.querySelector('#jobBar .jobbar__n').textContent);
  const title = await p.set(() => document.querySelector('#jobBar .jobbar__step strong').textContent.replace(/\.$/, ''));
  await p.page.locator('#jobBar [data-fkey="bar:done"]').click();
  await p.page.waitForTimeout(250);
  assert.notEqual(await p.set(() => (document.querySelector('#jobBar .jobbar__n') || {}).textContent || ''), before);
  assert.equal(((await p.plan()).steps.find((x) => x.title === title) || {}).done, true, 'the step is ticked, not skipped');
});

test('on the Low-spec PC tab, when the bar button that had the keyboard goes, focus still lands on "Done, next step"', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  await p.main({ stage: 'changes', before: { which: 'before', figures: H.before() }, reading: null });
  await p.set(() => window.tmSelectTab('lowspec'));
  await p.page.waitForTimeout(200);
  const step = () => p.set(() => (document.querySelector('#jobBar .jobbar__step strong') || {}).textContent || '');
  // Skip on to "Battery health", a step with an "Open" on the bar that its own tool ticks.
  for (let i = 0; i < 8 && (await step()) !== 'Battery health.'; i++) {
    await p.page.locator('#jobBar [data-fkey="bar:skip"]').click();
    await p.page.waitForTimeout(150);
    await p.set(() => window.tmSelectTab('lowspec'));
    await p.page.waitForTimeout(150);
  }
  assert.equal(await step(), 'Battery health.');
  await p.set(() => document.querySelector('#jobBar [data-fkey="bar:open"]').focus());
  // The Battery tool reports: the step is ticked and the bar moves to a step with no "Open".
  await p.set(() => window.TMJobs.signal('battery', { text: '91% of new', kind: 'ok', done: true }));
  await p.page.waitForTimeout(200);
  assert.notEqual(await step(), 'Battery health.');
  assert.equal(await p.set(() => !!document.querySelector('#jobBar [data-fkey="bar:open"]')), false);
  assert.equal(await p.tab(), 'lowspec');
  // The keyboard is on the plain "Done, next step" (as it was on the orange one), not on "All steps".
  assert.equal(await p.set(() => (document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fkey) || ''), 'bar:done');
  assert.match(await p.set(() => document.activeElement.className), /\bbtn--ghost\b/);
});

test('finished without figures, no change made, and a part fitted half way: each is said plainly', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  await p.main({ before: { which: 'before', figures: H.before() }, applied: { at: Date.now(), record: '', done: 0, refused: 0, already: 0 } });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, 'No changes made'], [false, '']]);
  await p.main({ noAfter: true });
  assert.deepEqual(state(await p.plan()), [[true, 'Reading taken'], [true, 'No changes made'], [true, 'Finished without figures']]);

  const one = await boot(t);
  await one.start('visit');
  await one.main({ applied: { at: Date.now(), record: 'x', done: 1, refused: 0, already: 0 } });
  assert.deepEqual(state(await one.plan()), [[false, ''], [true, '1 change made'], [false, '']]);

  // Memory is fitted during the job and the PC is no longer Low when it restarts: the after reading is still asked for.
  const up = await boot(t);
  await up.start('tuneup');
  await up.main({ before: { which: 'before', figures: H.before() } });
  await up.page.waitForTimeout(700);
  await up.set((st) => window.T.set({ band: st.band, detect: st.detect }, true), S.borderline);
  await up.restart();
  assert.equal((await up.chip()).text, 'Low-spec PC: Yes (added)');
  const plan = await up.plan();
  assert.equal(plan.steps.length, 21);
  assert.deepEqual(state(plan), [[true, 'Reading taken'], [false, ''], [false, '']]);
});

// ---------------------------------------------------------------------------
// The Issue Scanner card
// ---------------------------------------------------------------------------
async function scanCards(p) {
  // (TM Rescue has no Issue Scanner tab to click; the cards are asked for all the same.)
  await p.set(async () => { const tab = document.querySelector('.tab[data-tab="scanner"]'); if (tab.offsetParent) tab.click(); document.getElementById('scanResults').hidden = false; await window.tmScanCards.load(); });
  await p.page.waitForTimeout(150);
  return p.set(() => [...document.querySelectorAll('#scanCards section.scard')].map((c) => c.id || c.className.replace('card scard ', '')));
}

test('the scan shows a Low-spec PC card beside Windows 11 readiness', { skip }, async (t) => {
  const p = await boot(t);
  const all = await scanCards(p);
  assert.deepEqual(all, ['scard--win11', 'scanLowSpec', 'scard--baseline']);
  // It sits under Windows 11 readiness, in the same column, beside the security check.
  const box = (sel) => p.set((x) => { const r = document.querySelector(x).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), b: Math.round(r.bottom) }; }, sel);
  const w11 = await box('#scanCards .scard--win11'), low = await box('#scanLowSpec'), sec = await box('#scanCards .scard--baseline');
  assert.equal(low.x, w11.x);
  assert.equal(low.w, w11.w);
  assert.equal(low.y, w11.b + 14);
  assert.equal(sec.y, w11.y);
  assert.ok(sec.x > w11.x + w11.w);
  const card = await p.set(() => {
    const c = document.getElementById('scanLowSpec');
    return {
      title: c.querySelector('h2, h3, .scard__title').textContent, sub: c.querySelector('.scard__sub, .scard__os, .scard__head p, .scard__head span') ? c.querySelector('.scard__sub, .scard__os, .scard__head p, .scard__head span').textContent : '',
      verdict: [c.querySelector('.scard__vtitle').textContent, c.querySelector('.scard__vsum').textContent],
      rows: [...c.querySelectorAll('.scard__row')].map((r) => [r.querySelector('.scard__pill').textContent, r.querySelector('.scard__pill').className.replace('scard__pill ', ''), r.querySelector('.scard__label').textContent, r.querySelector('.scard__found').textContent]),
      buttons: [...c.querySelectorAll('button')].map((b) => b.textContent), note: c.querySelector('.scard__actions .scard__note').textContent, text: c.innerText,
    };
  });
  assert.equal(card.title, 'Low-spec PC');
  assert.match(card.text, /HP Pavilion 15 \u00b7 Windows 11 Home 24H2/);
  assert.deepEqual(card.verdict, ['This PC is low-spec', '4 GB of memory, 2 cores, a hard disk.']);
  assert.deepEqual(card.rows, [
    ['Low', 'scard__pill--bad', 'Memory', '4 GB fitted. 4 GB is Microsoft\u2019s minimum for Windows 11.'],
    ['Low', 'scard__pill--bad', 'Windows drive', 'A hard disk (1 TB, 5,400 rpm), not an SSD.'],
    ['Borderline', 'scard__pill--warn', 'Processor', '2 cores, 4 threads (Intel Core i3-8130U).'],
  ]);
  assert.deepEqual(card.buttons, ['Open Low-spec PC']);
  assert.equal(card.note, 'Nothing is changed by opening it.');
  await p.shot('scan-card', null, 1500);
  await p.shot('scan-card-low-spec', '#scanLowSpec');
  await p.page.locator('#scanLowSpec button').click();
  assert.equal(await p.tab(), 'lowspec');
  assert.deepEqual(await p.set(() => [...new Set(window.T.calls.map((x) => x[0]))].filter((n) => !['status', 'list', 'result'].includes(n))), [], 'opening it asks main for nothing that changes the PC');
  await p.clean('#scanCards');
});

test('the scan card: Borderline has it, a Fine PC does not, and nothing breaks without Low-spec PC', { skip }, async (t) => {
  const b = await boot(t, { status: S.borderline });
  assert.equal((await scanCards(b))[1], 'scanLowSpec');
  assert.deepEqual(await b.set(() => [document.querySelector('#scanLowSpec .scard__vtitle').textContent, document.querySelector('#scanLowSpec .scard__vsum').textContent, ...[...document.querySelectorAll('#scanLowSpec .scard__row')].map((r) => r.innerText.replace(/\s+/g, ' '))]),
    ['This PC is borderline', '8 GB of memory.', 'Borderline Memory 8 GB fitted.']);
  const fine = await boot(t, { status: S.fine });
  assert.equal((await scanCards(fine)).length, 2);
  assert.equal(await fine.set(() => document.querySelectorAll('#scanCards > section.scard').length), 2, 'the two cards are laid out as they always were');
  const none = await boot(t, { missing: true });
  assert.equal((await scanCards(none)).length, 2);
  assert.equal(await none.pickLine(), null);
  await none.page.locator('.tab[data-tab="overview"]').click();
  await none.start('tuneup');
  assert.equal(await none.chip(), null);
  assert.equal((await none.plan()).steps.length, 19);
  assert.deepEqual(none.bad, []);
});

// ---------------------------------------------------------------------------
// Customer view and TM Rescue
// ---------------------------------------------------------------------------
test('Customer view hides the picker line, the chip, the steps and the scan card', { skip }, async (t) => {
  const p = await boot(t);
  await scanCards(p);
  await p.page.locator('.tab[data-tab="overview"]').click();
  assert.equal(await p.pickLine(), PICK_ADDED);
  const seen = () => p.set(() => {
    const vis = (n) => !!n && !!(n.offsetWidth || n.offsetHeight || n.getClientRects().length);
    const scan = document.getElementById('scanLowSpec');
    return { pick: vis(document.getElementById('jobLowSpecPick')), chip: vis(document.getElementById('jobLowSpecChip')), line: vis(document.getElementById('jobLowSpec')), steps: [...document.querySelectorAll('#jobHost .job-step')].filter(vis).length, scanHidden: scan ? scan.hidden : null, marks: [...document.querySelectorAll('#jobHost .job-card__ls')].filter(vis).length };
  });
  assert.deepEqual(await seen(), { pick: true, chip: false, line: false, steps: 0, scanHidden: false, marks: 3 });
  assert.equal(await p.set(() => window.tmPresent.set(true, 'overview')), true);
  await p.page.waitForTimeout(150);
  assert.deepEqual(await seen(), { pick: false, chip: false, line: false, steps: 0, scanHidden: true, marks: 0 });
  assert.equal(await p.set(() => document.getElementById('jobLowSpecPick')), null, 'the line is not drawn at all');
  await p.shot('customer-view');
  await p.set(() => window.tmPresent.leave());
  await p.page.waitForTimeout(150);
  assert.deepEqual(await seen(), { pick: true, chip: false, line: false, steps: 0, scanHidden: false, marks: 3 });
  // With a job running.
  await p.start('tuneup');
  assert.deepEqual(await seen(), { pick: false, chip: true, line: true, steps: 21, scanHidden: false, marks: 0 });
  await p.set(() => window.tmPresent.set(true, 'overview'));
  await p.page.waitForTimeout(150);
  assert.deepEqual(await seen(), { pick: false, chip: false, line: false, steps: 0, scanHidden: true, marks: 0 });
  // A scan run while the customer is looking keeps the card hidden.
  await p.set(async () => { await window.tmScanCards.load(); });
  assert.equal(await p.set(() => document.getElementById('scanLowSpec').hidden), true);
});

test('TM Rescue: no line, no marked card, no chip, no steps and no scan card', { skip }, async (t) => {
  const p = await boot(t, { status: S.rescue, rescue: true });
  await p.page.waitForFunction(() => document.body.classList.contains('tm-rescue'));
  assert.equal(S.rescue.available, false);
  assert.equal(await p.pickLine(), null);
  const c = await p.cards();
  assert.ok(c.every((x) => !x.ls));
  assert.equal(c.find((x) => x.id === 'tuneup').meta, 'Up to 19 steps \u00b7 about 45 min');
  assert.equal((await scanCards(p)).includes('scanLowSpec'), false);
  // Even if main said Low, the Rescue screens add nothing.
  const forced = await boot(t, { status: S.low, rescue: true });
  await forced.page.waitForFunction(() => document.body.classList.contains('tm-rescue'));
  await forced.main({});
  assert.equal(await forced.pickLine(), null);
  assert.ok((await forced.cards()).every((x) => !x.ls));
  assert.equal((await scanCards(forced)).includes('scanLowSpec'), false);
  await forced.set(() => { document.querySelector('.tab[data-tab="overview"]').click(); });
  // A job carried over from Windows that had the steps: they are not listed here.
  const carried = await boot(t, { status: S.rescue, rescue: true, job: { job: 'tuneup', opts: { lowspec: true }, steps: {}, startedAt: Date.now() - 60000, updatedAt: Date.now() - 60000 } });
  await carried.page.waitForFunction(() => document.body.classList.contains('tm-rescue'));
  await carried.page.waitForTimeout(200);
  assert.equal(await carried.chip(), null);
  assert.equal(await carried.line(), null);
  assert.deepEqual(ls(await carried.plan()), []);
});

// ---------------------------------------------------------------------------
// The customer report, built by the Report tab
// ---------------------------------------------------------------------------
// The readings and the changes, as of a job that started 100 minutes ago.
function visit(over) {
  const now = Date.now();
  const o = Object.assign({ before: H.before({ at: now - 95 * H.MIN }), applied: H.applied({ at: now - 60 * H.MIN, restoreAt: now - 59 * H.MIN }), after: H.after({ at: now - 5 * H.MIN }), job: H.job({ startedAt: now - 100 * H.MIN }) }, over || {});
  return { result: H.engineResult(o), status: Object.assign({}, S.low, H.runStatus(o), { detect: S.low.detect }) };
}
async function buildReport(p) {
  await p.page.locator('.tab[data-tab="report"]').click();
  await p.page.locator('#repCustomer').fill('Alex Rowan');
  await p.page.locator('#repBuild').click();
  await p.page.waitForFunction(() => !document.getElementById('reportSeg').hidden && document.getElementById('reportPreview').childElementCount > 0, null, { timeout: 20000 });
  await p.page.waitForTimeout(200);
  const copy = async (which) => {
    await p.page.locator('#reportSeg [data-copy="' + which + '"]').click();
    await p.page.waitForTimeout(100);
    return p.set(() => document.getElementById('reportPreview').innerText.replace(/\s+/g, ' '));
  };
  const tech = await copy('technician');
  const customer = await copy('customer');
  return { customer, tech };
}

test('the Report tab: the low-spec lines, rows, small print and advice are on the customer\u2019s copy', { skip }, async (t) => {
  const v = visit();
  const p = await boot(t, { status: v.status, result: v.result, height: 1500 });
  await p.start('tuneup');
  const r = await buildReport(p);
  assert.match(r.customer, /WHAT WE DID Stopped 2 programs starting with Windows, so it has less to load when it starts\. Switched off 3 background extras this computer can do without: the news panel, Microsoft Edge running when it is closed, and window effects\. All of them can be switched back on; just ask\. Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings\. That is the setting we made, not a fault\./);
  assert.match(r.customer, /BEFORE AND AFTER .*Programs starting with Windows 11 → 8 Memory free with nothing open 0\.7 GB of 3\.9 GB → 1\.4 GB of 3\.9 GB How busy the hard disk is with nothing open 38% → 14% Measured with nothing open except our own tool, a few minutes after a restart, when it came in and again after all our work\. The figures will vary from day to day\./);
  assert.match(r.customer, /Worth doing Storage: a hard disk is holding this computer back .*Worth doing Memory: 4 GB is tight for Windows 11 .*if this model can take it\. Ask us for a price\./);
  assert.doesNotMatch(r.customer, /background process|Background processes|time to start|2 min 41|undo record|ls-20261229|could not be made|Your copy only|5 changes made/i);
  // The technician's copy has the one line of counts and figures.
  assert.match(r.tech, /Low-spec PC:? ?5 changes made, 1 could not be made\. Undo record was saved on the PC when the changes were made\. At idle, before and after: memory in use 3\.2 GB to 2\.5 GB; start-up programs 11 to 8; disk busy 38% to 14%\./);
  await p.shot('report', '#reportPreview', 1800);
  await p.clean('#reportPreview');
});

test('the Report tab: an unfair reading leaves the rows out; a Fine PC, TM Rescue or a failed read adds nothing', { skip }, async (t) => {
  const u = visit({ after: null, noAfter: true });
  const unfair = await boot(t, { status: u.status, result: u.result });
  await unfair.start('tuneup');
  let r = await buildReport(unfair);
  assert.match(r.customer, /WHAT WE DID We switched off 5 things this computer does not need\. Microsoft Edge now says/);
  assert.doesNotMatch(r.customer, /nothing open|Measured with/);
  assert.match(r.customer, /Storage: a hard disk is holding this computer back/);

  const fine = await boot(t, { status: S.fine, result: H.engineResult({ pc: 'fine', before: null, after: null, applied: null }) });
  await fine.start('tuneup');
  r = await buildReport(fine);
  assert.doesNotMatch(r.customer + r.tech, /low-spec|Low-spec|nothing open|holding this computer back|switched off/);

  const failed = await boot(t, { resultFails: true });
  await failed.start('tuneup');
  r = await buildReport(failed);
  assert.doesNotMatch(r.customer + r.tech, /nothing open|holding this computer back|switched off|Managed by your organisation/);
  assert.deepEqual(failed.bad, []);

  const rescue = await boot(t, { status: S.rescue, rescue: true });
  await rescue.page.waitForFunction(() => document.body.classList.contains('tm-rescue'));
  const facts = await rescue.set(async () => { const st = await window.lowSpec.status(), res = await window.lowSpec.result(); return window.TMReportBuild.lowSpecFacts(st.data, res.data, 0, Date.now()); });
  assert.equal(facts, null);
});

// ---- the second round of reviews: the low-spec words on the job screens, on every colour preset ----
// Text against what is behind it, as WCAG works it out (4.5 to 1 for small text).
const contrastOf = (page, sel) => page.evaluate((q) => {
  const rgba = (css) => {
    const n = (String(css).match(/-?[\d.]+(?:e-?\d+)?%?/g) || []).map((x) => (x.endsWith('%') ? parseFloat(x) / 100 : parseFloat(x)));
    if (/^color\(srgb/.test(css)) return [n[0] * 255, n[1] * 255, n[2] * 255, n.length > 3 ? n[3] : 1];
    if (/^rgba?\(/.test(css)) return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
    throw new Error('colour not understood: ' + css);
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (x) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(x[0]) + 0.7152 * f(x[1]) + 0.0722 * f(x[2]); };
  const out = [];
  for (const n of document.querySelectorAll(q)) {
    if (!n.offsetParent || !n.textContent.trim()) continue;
    const layers = [];
    for (let e = n; e; e = e.parentElement) { const b = rgba(getComputedStyle(e).backgroundColor); if (b[3] > 0) layers.push(b); if (b[3] === 1) break; }
    let bg = [255, 255, 255, 1];
    for (const b of layers.reverse()) bg = over(b, bg);
    const fg = over(rgba(getComputedStyle(n).color), bg);
    const a = lum(fg), b = lum(bg);
    out.push({ sel: q, text: n.textContent.trim().slice(0, 30), ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
  }
  return out;
}, sel);
const PRESETS = [['as shipped', null], ['TM Default', '#0e1b33', '#f26419'], ['Light', '#f4f6fa', '#f26419'], ['Graphite', '#1b1d22', '#4a9eff'], ['Slate', '#141a33', '#7b5cff'],
  ['Emerald', '#0f2420', '#16c784'], ['Crimson', '#241014', '#ff4d4f'], ['Paper', '#faf9f6', '#2f6df6'], ['Oaklands', '#f5f7f4', '#0a7f39']]
  .map(([name, bg, accent]) => [name, bg ? { brand: '', accent, bg } : null]);
test('contrast on every colour preset: the low-spec line on the picker, the "steps added" tag, and the line in the job are 4.5 to 1 or better', { skip }, async (t) => {
  const bad = [];
  let seen = 0;
  for (const [tone, theme] of PRESETS) {
    const p = await boot(t);
    if (theme) { await p.set((th) => localStorage.setItem('tmTheme', JSON.stringify(th)), theme); await p.restart(); }
    let got = [];
    for (const sel of ['#jobLowSpecPick .db-preset__text', '#jobHost .job-card__ls']) got = got.concat(await contrastOf(p.page, sel));
    await p.start('tuneup');
    // (The chip beside it is the job's ordinary option chip, the same as its neighbours: not measured here.)
    got = got.concat(await contrastOf(p.page, '#jobLowSpec .db-preset__text'));
    assert.ok(got.length >= 5, tone + ': each was on screen (' + got.length + ')');
    seen += got.length;
    for (const g of got) if (g.ratio < 4.5) bad.push(tone + ' ' + g.sel + ' "' + g.text + '" ' + g.ratio);
    await p.page.context().close();
  }
  assert.ok(seen >= 45);
  assert.deepEqual([...new Set(bad)], []);
});

test('a job step\u2019s "Open": the button pressed is hidden with the job list, and focus goes to the Low-spec PC tab, not to nothing', { skip }, async (t) => {
  const p = await boot(t);
  await p.start('tuneup');
  const open = p.page.locator('#jobHost [data-fkey="lowspec-before:open"]');
  await open.focus();
  await p.page.keyboard.press('Enter');
  await p.page.waitForFunction(() => document.getElementById('lsBody') && document.getElementById('lsBody').childElementCount > 0);
  await p.page.waitForTimeout(400);
  assert.equal(await p.tab(), 'lowspec');
  const at = await p.set(() => { const a = document.activeElement; return { body: !a || a === document.body, inTab: !!a && document.getElementById('panel-lowspec').contains(a), seen: !!a && a.getClientRects().length > 0 }; });
  assert.deepEqual(at, { body: false, inTab: true, seen: true });
});
