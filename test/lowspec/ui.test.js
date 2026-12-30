'use strict';

// The Low-spec PC tab, run in Chromium on the real index.html, styles.css and
// scripts, with the page's strict CSP in force. window.lowSpec is a stand-in
// fed with the payloads in ui-payloads.json, which were made by running the
// real engine (src/main/lowspec) against a made-up PC: an HP Pavilion 15 with
// 4 GB, two cores and a hard disk, in a Tune-up for ticket 48213 (Alex Rowan).
// Nothing here reads a PC, changes one or reaches main.
//
//   NODE_PATH=$(npm root -g) node --test test/lowspec/ui.test.js
//   LS_SHOTS=<folder>  also saves a picture of each view, dark and light.
//
// Needs Playwright with Chromium. Without it every test is skipped, and says so.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const PAGE = pathToFileURL(path.join(ROOT, 'src', 'renderer', 'index.html')).href;
const SHOTS = process.env.LS_SHOTS || '';
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }
const skip = chromium ? false : 'Playwright is not installed here';

const P = JSON.parse(fs.readFileSync(path.join(__dirname, 'ui-payloads.json'), 'utf8'));
const EVIL = '<img src=x onerror="window.pwned=1"><b>Bold</b> Helper';
const LIGHT = { brand: '', accent: '#f26419', bg: '#f4f6fa' };
const TONES = [['dark', null], ['light', LIGHT]];
const TICKET = { id: 777, number: 48213, customerName: 'Alex Rowan', subject: 'Laptop very slow' };
const REC = 'ls-20261229-104500-0a1b';

// ---------------------------------------------------------------------------
// What main would say at each stage, put together from the engine's payloads
// ---------------------------------------------------------------------------
const clone = (v) => JSON.parse(JSON.stringify(v));
const over = (base, ...more) => Object.assign(clone(base), ...more.map(clone));
const steps = (at) => ['before', 'changes', 'restart', 'after', 'result'].map((id, i) => ({ id, label: P.v1_status.stepper[i].label, state: i < at ? 'done' : i === at ? 'now' : 'todo' }));
const S_BEFORE = clone(P.v1_status);
const S_CHANGES = over(S_BEFORE, P.v3_status_after);
// (The card main keeps of the Apply words the restore point as its status line does: there to use only "if Windows
// still has it". Only the Apply's own reply says it as just made.)
const APPLY_CARD = over(P.v5_apply.data, { line: P.v5_status.applied.line });
const S_RESTART = over(S_CHANGES, P.v5_status, { applyResult: APPLY_CARD });
const S_AFTER = over(S_RESTART, P.v6_status);
const AFTER_READING = over(S_CHANGES.before, { which: 'after', head: 'Idle reading: after', line: 'Now \u00b7 read at 10:32, 12 minutes after a restart' });
const S_RESULT = over(S_AFTER, { stage: 'result', stepper: steps(4), after: AFTER_READING, effects: null, waiting: over(S_AFTER.waiting, { afterReading: false }) });
const S_BACK = over(S_RESULT, P.v10_status, { backResult: P.v10_putBack.data });
const S_FINE = over(S_BEFORE, P.v12_fine, { run: { inJob: false, job: '' } });
const S_BORDER = over(S_BEFORE, P.v12_borderline, { run: { inJob: false, job: '' } });
const S_RESCUE = clone(P.rescue_status.data);
const R_OK = clone(P.v7_result);
const R_SAME = over(R_OK, P.v8_result, { columns: { before: 'Before, 10:10', after: 'Now, 10:32' }, reportToggle: { on: true, label: 'Ready for the report', button: 'Leave out' }, advice: { title: '', note: '', tech: [], customer: [] } });
const R_NONE = clone(P.v9_finish.data);
const EV = P.v3_events;
const AFTER_SETTLING = over(EV.settling.reading, { which: 'after', head: 'Idle reading: after', since: 'Restarted 4 minutes ago' });
const UNFAIR = clone(P.v9_event.reading);

// ---- the stand-in for the preload, run in the page before its scripts ----
function stub(cfg) {
  const calls = [];
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const T = { calls, other: [], subs: [], status: copy(cfg.status), list: copy(cfg.list), result: copy(cfg.result), on: {}, gate: {} };
  window.T = T;
  // Which file asked: the job list asks for the status too, and only this tab's own calls are counted.
  const mine = () => /lowspec-ui\.js/.test(new Error().stack || '');
  // What main sends by itself. Only reaches the page while it is listening.
  T.emit = (payload) => { for (const cb of T.subs.slice()) cb(copy(payload)); return T.subs.length; };
  // T.on[name] = { data, error, status, events }: what the next call of that name answers,
  // the events main sends while it works, and what the status says afterwards.
  const run = (name, normal) => async (arg) => {
    const own = mine();
    calls.push([name, arg === undefined ? null : copy(arg), own]);
    const how = T.on[name] || {};
    if (!own) return { ok: true, data: normal(arg) };
    if (T.gate[name]) await new Promise((go) => { T.gate[name] = () => { T.gate[name] = null; go(); }; });
    for (const e of how.events || []) T.emit(e);
    if (how.error) return { ok: false, error: how.error };
    if (how.status) T.status = Object.assign(T.status, copy(how.status));
    return { ok: true, data: how.data !== undefined ? copy(how.data) : normal(arg) };
  };
  if (!cfg.missing) {
    window.lowSpec = {
      status: run('status', () => copy(T.status)),
      startReading: run('startReading', () => copy(T.status.reading)),
      stopReading: run('stopReading', () => copy(T.status.reading)),
      list: run('list', () => copy(T.list)),
      apply: run('apply', () => ({})),
      putBack: run('putBack', () => ({})),
      restartNow: run('restartNow', () => ({ restarting: true, inSeconds: 5 })),
      finishWithoutFigures: run('finishWithoutFigures', () => copy(T.result)),
      setReport: run('setReport', () => ({ leaveOut: false })),
      result: run('result', () => copy(T.result)),
      onEvent: (cb) => { const own = mine(); calls.push(['onEvent', null, own]); if (own) T.subs.push(cb); return () => { T.subs = T.subs.filter((x) => x !== cb); }; },
    };
  }
  // Everything else the page's own scripts expect: quiet answers, so they load.
  const quiet = (name) => new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : (...a) => {
    T.other.push([name + '.' + String(k), a.length ? a[0] : null]);
    if (name === 'syncro' && k === 'lookup') { const n = Number(a[0] && a[0].number); return Promise.resolve({ ok: true, ticket: cfg.tickets.find((x) => x.number === n) }); }
    if (name === 'appInfo' && k === 'version') return Promise.resolve(cfg.version);
    if (name === 'rescue' && k === 'context' && cfg.rescue) return Promise.resolve({ ok: true, data: { winpe: true, network: false, from: 'the TM stick', drives: [], jobs: [] } });
    if (name === 'sys' && k === 'open') return Promise.resolve(true);
    return /^on[A-Z]/.test(String(k)) ? () => {} : Promise.resolve({ ok: false, error: 'stand-in' });
  }) });
  for (const n of cfg.names) if (n !== 'lowSpec') window[n] = quiet(n);
  try {
    if (cfg.theme) localStorage.setItem('tmTheme', JSON.stringify(cfg.theme));
    if (cfg.seen) localStorage.setItem('tmLowSpecSeen', '1');
  } catch { /* ignore */ }
}
const NAMES = [...fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.js'), 'utf8').matchAll(/exposeInMainWorld\('(\w+)'/g)].map((m) => m[1]);
const VERSION = require(path.join(ROOT, 'package.json')).version;

let browser = null;
test.before(async () => { if (chromium) browser = await chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); });

async function boot(t, cfg = {}) {
  const ctx = await browser.newContext({ viewport: { width: cfg.width || 1284, height: cfg.height || 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  const bad = [];
  // The stand-ins answer other tabs' start-up calls with nothing, which some of them trip on: only this file counts.
  page.on('pageerror', (e) => { if (/lowspec-ui\.js/.test(e.stack || '')) bad.push(e.message); });
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) bad.push(m.text()); });
  const net = [];
  page.on('request', (r) => { if (!/^(file|data):/.test(r.url())) net.push(r.url()); });
  await page.addInitScript(stub, {
    names: NAMES, version: VERSION, tickets: [TICKET], theme: cfg.theme, seen: cfg.seen, missing: cfg.missing, rescue: cfg.rescue,
    status: cfg.status || S_BEFORE, list: cfg.list || P.v4_list, result: cfg.result || R_OK,
  });
  await page.goto(PAGE);
  await page.waitForFunction(() => window.TMJobs && window.tmSelectTab && window.tmConfirm);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  const body = page.locator('#lsBody');
  const p = {
    page, bad, net, body,
    panel: page.locator('#panel-lowspec'),
    // This tab's own calls of one name, in order.
    calls: (name) => page.evaluate((n) => window.T.calls.filter((c) => c[0] === n && c[2]).map((c) => c[1]), name),
    all: () => page.evaluate(() => window.T.calls.filter((c) => c[2]).map((c) => c[0])),
    other: (name) => page.evaluate((n) => window.T.other.filter((c) => c[0] === n).map((c) => c[1]), name),
    set: (fn, arg) => page.evaluate(fn, arg),
    // What main will answer next, and say afterwards.
    on: (name, how) => page.evaluate(([n, h]) => { window.T.on[n] = h; }, [name, how]),
    status: (s) => page.evaluate((x) => { window.T.status = x; }, s),
    emit: async (payload) => { const n = await page.evaluate((x) => window.T.emit(x), payload); await page.waitForTimeout(60); return n; },
    reading: (v) => p.emit({ type: 'reading', reading: v }),
    // The page asks main for the status again 60 ms after a reading starts: wait for that answer,
    // so what the test sends next is not overtaken by it (main's own answer would never be older).
    settled: () => page.waitForTimeout(160),
    // Open the tab the way a technician (or a job step's "Open") does.
    async open() { await page.locator('.tab[data-tab="lowspec"]').click(); await page.waitForFunction(() => document.getElementById('lsBody').childElementCount > 0); await page.waitForTimeout(80); },
    // A job is running: the three low-spec steps are 6, 16 and 17 of 17.
    async job() {
      await page.evaluate((num) => {
        const n = { 'lowspec-before': 6, 'lowspec-changes': 16, 'lowspec-after': 17 };
        window.TMJobs.active = () => ({ id: 'tuneup', name: 'Tune-up', run: 'tuneup:1' });
        window.TMJobs.stepInfo = (id) => (n[id] ? { st: '', note: '', kind: '', title: id, n: n[id], total: 17 } : null);
        return window.activeTicket.load(String(num));
      }, TICKET.number);
      await page.waitForTimeout(250);
    },
    // What the tab shows. The line kept for screen readers is not on screen, so it is left out.
    text: () => page.evaluate(() => { const say = document.getElementById('lsSay'); say.hidden = true; const t = document.getElementById('panel-lowspec').innerText.replace(/\s+/g, ' ').trim(); say.hidden = false; return t; }),
    said: () => page.evaluate(() => document.getElementById('lsSay').textContent),
    b: (name) => body.getByRole('button', { name, exact: true }),
    stepper: () => page.evaluate(() => [...document.querySelectorAll('#lsSteps li')].map((li) => li.className + ':' + li.textContent)),
    focus: () => page.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.dataset.lsKey || a.className || a.tagName) : ''; }),
    // Nothing in the tab may carry an inline style or an inline handler, and nothing from the PC may have become markup.
    async clean() {
      const found = await page.evaluate(() => {
        const out = [];
        for (const n of document.querySelectorAll('#panel-lowspec *')) {
          if (n.hasAttribute('style')) out.push('style on ' + n.className);
          for (const a of n.getAttributeNames()) if (/^on/i.test(a)) out.push(a + ' on ' + n.tagName);
        }
        if (document.querySelector('#panel-lowspec img, #panel-lowspec script, #panel-lowspec iframe')) out.push('markup from data');
        if (window.pwned) out.push('script ran');
        return out;
      });
      assert.deepEqual(found, []);
    },
    // The whole tab at its full length, as the sample draws it.
    async shot(name) {
      await p.clean();
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      const extra = await page.evaluate(() => { const el = document.getElementById('appMain'); el.scrollTop = 0; return Math.max(0, el.scrollHeight - el.clientHeight); });
      const was = page.viewportSize();
      if (extra) { await page.setViewportSize({ width: was.width, height: was.height + extra + 2 }); await page.waitForTimeout(120); }
      await page.screenshot({ path: path.join(SHOTS, name + '.png') });
      if (extra) { await page.setViewportSize(was); await page.waitForTimeout(120); }
    },
  };
  t.after(() => { assert.deepEqual(bad, [], 'no page errors or CSP refusals'); assert.deepEqual(net, [], 'the page made no network request'); });
  return p;
}

const it = (name, fn) => test(name, { skip }, fn);
const has = (s, re) => assert.match(s, re);
const hasNot = (s, re) => assert.doesNotMatch(s, re);

// ---------------------------------------------------------------------------
// The tab itself
// ---------------------------------------------------------------------------
it('the tab sits under Optimise after Privacy with a NEW mark, and costs nothing until it is opened', async (t) => {
  const p = await boot(t);
  const nav = await p.set(() => {
    const tab = document.querySelector('.tab[data-tab="lowspec"]');
    let label = tab.previousElementSibling;
    while (label && !label.classList.contains('nav-label')) label = label.previousElementSibling;
    return { before: tab.previousElementSibling.dataset.tab, group: label.textContent, text: tab.textContent, newShown: !document.getElementById('lsNavNew').hidden, body: document.getElementById('lsBody').childElementCount };
  });
  assert.deepEqual(nav, { before: 'privacy', group: 'Optimise', text: 'Low-spec PCNEW', newShown: true, body: 0 });
  // Not one call from this tab's file, and nothing drawn, until it is opened.
  assert.deepEqual(await p.all(), []);
  await p.open();
  assert.deepEqual(await p.all(), ['onEvent', 'status']);
  assert.equal(await p.set(() => document.getElementById('lsNavNew').hidden), true);
  assert.equal(await p.set(() => localStorage.getItem('tmLowSpecSeen')), '1');
  assert.equal(await p.page.locator('#panel-lowspec h1').innerText(), 'Low-spec PC');
  // Search finds it.
  assert.equal(await p.set(() => !!document.querySelector('script[src="lowspec-ui.js"]')), true);
});

it('once seen, the NEW mark stays away', async (t) => {
  const p = await boot(t, { seen: true });
  assert.equal(await p.set(() => document.getElementById('lsNavNew').hidden), true);
});

// ---------------------------------------------------------------------------
// View 3: the before reading
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 3 (' + tone + '): the stage strip, why this PC counts, and "Restart first"', async (t) => {
    const p = await boot(t, { theme });
    await p.job();
    await p.open();
    // Five stages, ticks and dots, no digits; the state is in words too.
    const strip = await p.stepper();
    assert.deepEqual(strip, ['is-now:Before reading, this stage', ':Choose changes, to come', ':Restart, to come', ':After reading, to come', ':Result, to come']);
    assert.equal(await p.page.locator('#lsSteps li[aria-current="step"]').count(), 1);
    has(await p.text(), /This PC is low-spec Low: 4 GB of memory, Windows on a hard disk\. Borderline: 2 cores\. See why/);
    // "See why" opens the readings and where the lines are.
    const why = p.b('See why');
    assert.equal(await why.getAttribute('aria-expanded'), 'false');
    assert.equal(await p.page.locator('#lsWhy').isVisible(), false);
    await why.click();
    assert.equal(await why.getAttribute('aria-expanded'), 'true');
    const box = (await p.page.locator('#lsWhy').innerText()).replace(/\s+/g, ' ');
    has(box, /One “Low” reading is enough\. This PC has two, and one “Borderline”\./);
    has(box, /Low Memory 4 GB fitted, 3\.9 GB usable\. One 4 GB stick; Windows reports two slots\. Low: 4 GB or less\. Borderline: up to 8 GB\./);
    has(box, /Borderline Processor 2 cores, 4 threads\./);
    await p.shot('v3-start-why-' + tone);
    await why.click();
    // The reading is the technician's own press. This PC has been on for days.
    assert.deepEqual(await p.calls('startReading'), []);
    await p.on('startReading', { data: P.v3_restart_first.data, status: { reading: P.v3_restart_first.data } });
    await p.b('Take the before reading').click();
    await p.b('Restart now').waitFor();
    await p.settled();
    assert.deepEqual(await p.calls('startReading'), ['before']);
    const text = await p.text();
    has(text, /Restart first This PC has been on for 6 days\. An idle reading is only fair on a freshly restarted PC/);
    has(text, /Restart now Restart later The job waits at step 6\./);
    // Focus has moved to the new card's heading.
    assert.equal(await p.focus(), 'ls-sum__line');
    assert.equal(await p.page.locator('#lsBody .ls-tile').count(), 0);
    await p.shot('v3-restart-first-' + tone);
    // Windows closes open programs without asking, so the restart is asked about first.
    await p.b('Restart now').click();
    const modal = p.page.locator('#tmPromptModal');
    await modal.waitFor();
    const q = (await modal.innerText()).replace(/\s+/g, ' ');
    has(q, /Restart this PC now\? Windows restarts in 5 seconds and closes every program that is open, without asking\. Save anything open on this PC first\. TM Toolset has already saved where this run has got to\./);
    has(q, /Cancel Restart now$/);
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(await p.calls('restartNow'), [], 'Cancel restarts nothing');
    await p.b('Restart now').click();
    await modal.waitFor();
    await modal.getByRole('button', { name: 'Restart now' }).click();
    await p.page.waitForFunction(() => document.querySelector('#lsBody [data-ls-key="restart-now"]').disabled);
    assert.deepEqual(await p.calls('restartNow'), [null]);
    has(await p.text(), /Restarting this PC in 5 seconds\./);
    assert.equal(await p.said(), 'Restarting this PC in 5 seconds.');
  });

  it('view 3 (' + tone + '): settling, then reading with the tiles filling, then the reading is kept', async (t) => {
    const p = await boot(t, { theme });
    await p.open();
    await p.on('startReading', { data: EV.settling.reading, status: { reading: EV.settling.reading } });
    await p.b('Take the before reading').click();
    await p.b('Stop').waitFor();
    await p.settled();
    let text = await p.text();
    has(text, /Idle reading: before Restarted 5 minutes ago Settling Waiting for the PC to settle: 4 of 10 minutes since sign-in\./);
    has(text, /Restarted, not shut down .*10 minutes since sign-in .*On mains power/);
    // No figure while it settles: the tiles come with the reading itself.
    assert.equal(await p.page.locator('#lsBody .ls-tile').count(), 0);
    assert.equal(await p.page.locator('#lsBody progress').getAttribute('value'), '40');
    assert.equal(await p.page.locator('#lsBody progress').getAttribute('aria-label'), '4 of 10 minutes since sign-in');
    // A fairness chip says its state in words, not only by its mark.
    assert.equal(await p.page.locator('#lsBody .ls-checks li.is-wait').first().textContent(), 'Waiting for: 10 minutes since sign-in');
    assert.equal(await p.said(), 'Waiting for the PC to settle: 4 of 10 minutes since sign-in.');
    await p.shot('v3-settling-' + tone);

    // The same words two seconds later are not said again, and the Stop button keeps the focus.
    await p.b('Stop').focus();
    await p.set(() => { document.getElementById('lsSay').dataset.mark = 'kept'; document.querySelector('#lsBody [data-ls-key="stop"]').dataset.mark = 'kept'; });
    await p.reading(over(EV.settling.reading, { since: 'Restarted 6 minutes ago' }));
    has(await p.text(), /Restarted 6 minutes ago/);
    assert.equal(await p.focus(), 'stop');
    assert.equal(await p.set(() => document.querySelector('#lsBody [data-ls-key="stop"]').dataset.mark), 'kept');
    assert.equal(await p.said(), 'Waiting for the PC to settle: 4 of 10 minutes since sign-in.');

    // Three minutes of reading: the figures so far, marked as not final.
    await p.reading(EV.reading.reading);
    text = await p.text();
    has(text, /Reading Reading the PC at idle: 1 of 3 minutes\. Leave the keyboard and mouse alone\./);
    has(text, /MEMORY IN USE 3\.2 of 3\.9 GB 82% in use PROCESSOR Not read/i);
    assert.equal(await p.page.locator('#lsBody .ls-tile').count(), 6);
    assert.equal(await p.page.locator('#lsBody .ls-tile--wait').count(), 4);
    assert.equal(await p.page.locator('#lsBody .ls-tile--none').count(), 2);
    assert.equal(await p.page.locator('#lsBody .ls-meter rect').getAttribute('width'), '82');
    assert.equal(await p.focus(), 'stop');
    await p.shot('v3-reading-' + tone);

    // Done: main keeps the reading and the stage moves on to the changes.
    await p.status(S_CHANGES);
    await p.reading(EV.done.reading);
    await p.b('Read again').waitFor();
    text = await p.text();
    has(text, /Idle reading: before When it came in · read at 10:10, 12 minutes after a restart Fair reading Read again/);
    has(text, /Each figure is the middle value from three minutes with nothing open/);
    assert.equal((await p.stepper())[0], 'is-done:\u2713Before reading, done');
    has(await p.said(), /^Fair reading\./);
  });
}

it('Stop ends the reading with no figure, and says so', async (t) => {
  const p = await boot(t);
  await p.open();
  await p.on('startReading', { data: EV.quiet.reading, status: { reading: EV.quiet.reading } });
  await p.b('Take the before reading').click();
  await p.b('Stop').waitFor();
  has(await p.text(), /Waiting for the PC to be quiet for 60 seconds\./);
  await p.on('stopReading', { data: P.v3_stopped.data, status: { reading: P.v3_stopped.data } });
  await p.b('Stop').click();
  await p.b('Take the before reading').waitFor();
  assert.deepEqual(await p.calls('stopReading'), [null]);
  has(await p.text(), /The reading was stopped\. No figure was taken\./);
  assert.equal(await p.page.locator('#lsBody .ls-tile').count(), 0);
});

it('a before reading that could not be fair gives no figure, and the changes can still be chosen', async (t) => {
  const p = await boot(t, { status: over(S_BEFORE, { reading: P.v9_gave_up.reading }), list: over(P.v4_list, { before: null }) });
  await p.open();
  const text = await p.text();
  has(text, /No before reading: it would not be a fair one\. Windows is installing updates\./);
  has(text, /What you can do Finish the updates first .* Open Windows Update Restart and try again .* Go on without a before reading/);
  hasNot(text, /Trying again|Nothing to press/);
  assert.equal(await p.page.locator('#lsBody .ls-tile, #lsBody table').count(), 0);
  await p.shot('v9-gave-up-before-dark');
  await p.b('Choose changes without a reading').click();
  await p.b('Refresh').waitFor();
  has(await p.text(), /No before reading\. The result will list what was changed and show no before-and-after figures\./);
});

// ---------------------------------------------------------------------------
// View 4: choose the changes
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 4 (' + tone + '): the reason, the before reading, the rows, what is left alone and the pinned bar', async (t) => {
    const p = await boot(t, { theme, status: S_CHANGES });
    await p.open();
    await p.b('Apply 6 changes').waitFor();
    assert.deepEqual(await p.calls('list'), [null]);
    const text = await p.text();
    has(text, /This PC is low-spec Low: 4 GB of memory, Windows on a hard disk\. Borderline: 2 cores\. See why/);
    has(text, /Idle reading: before .* Fair reading Read again/);
    has(text, /Changes to choose Nothing is changed until you press Apply\. Refresh/);
    has(text, /6 of 7 are ticked for you: low risk, nothing the customer relies on, and each can be put back\. The other 1 needs the customer’s say-so first\. Untick all/);
    has(text, /PROGRAMS THAT START WITH WINDOWS Usually the biggest win on a small PC USING NOW/i);
    has(text, /Spotify ?THIS USER Starts at sign-in and stays running in the background\. Customer loses: Nothing they will notice\. Spotify opens when they click it\. 310 MB ?5 processes/i);
    has(text, /Zoom ?THIS USER ?⚠ CHECK FIRST .* ⚠ Only if the customer does not rely on Zoom being ready\. Ask first\. 96 MB ?2 processes/i);
    has(text, /Widgets ?ALL USERS/i);
    has(text, /See-through windows and animations ?THIS USER .* Feel only: ?not in the figures/i);
    has(text, /BIGGER WINS, DONE IN OTHER TABS .* To do A second antivirus, and the maker’s helper programs .* Open Debloat/i);
    has(text, /Ready to apply: Yes: On mains power Yes: Not managed by a workplace Yes: No update restart waiting Yes: One person signed in/);
    has(text, /Left alone, and why \(6\): the page file, Windows Update, .* Show/);
    has(text, /Create a System Restore point first \(recommended\) 6 chosen Apply 6 changes An undo record is saved on this PC before anything is changed/);
    // Real checkboxes, each with its own label and its details read out with it.
    const rows = await p.set(() => [...document.querySelectorAll('#lsBody input[data-ls-id]')].map((b) => ({
      id: b.dataset.lsId, on: b.checked, type: b.type, label: document.querySelector('label[for="' + b.id + '"]').textContent,
      says: b.getAttribute('aria-describedby').split(' ').map((d) => document.getElementById(d).textContent).join(' | '),
    })));
    assert.deepEqual(rows.map((r) => [r.id, r.on, r.type]), P.v4_list.rows.map((r) => [r.id, r.ticked, 'checkbox']));
    assert.equal(rows[2].label, 'Zoom');
    has(rows[2].says, /Customer loses: Zoom does not start until .* \| ⚠ Only if the customer does not rely on Zoom being ready\. Ask first\. \| 96 MB2 processes/);
    assert.equal(await p.page.locator('#lsRestore').isChecked(), true);
    // "Left alone, and why" is closed until asked for.
    const show = p.body.getByRole('button', { name: 'Show what is left alone, and why' });
    assert.equal(await p.page.locator('#lsAlone').isVisible(), false);
    assert.equal(await show.getAttribute('aria-expanded'), 'false');
    await show.click();
    assert.equal(await p.page.locator('#lsAlone').isVisible(), true);
    assert.equal(await p.body.getByRole('button', { name: 'Hide what is left alone, and why' }).getAttribute('aria-expanded'), 'true');
    has(await p.page.locator('#lsAlone').innerText(), /LEFT ON\s*Page file\s*Memory plus the page file is all Windows has\./i);
    await p.shot('v4-choose-' + tone);
    // Nothing has been sent but the questions.
    assert.deepEqual(await p.all(), ['onEvent', 'status', 'list']);
  });
}

it('the count and the Apply button follow the ticks, and Apply is off at none', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  const go = p.page.locator('#lsApply');
  const n = p.page.locator('#lsChosen');
  await p.b('Apply 6 changes').waitFor();
  await p.page.locator('label[for="lsRow1"]').click();            // Spotify off, by its label
  assert.equal(await n.innerText(), '5 chosen');
  assert.equal(await go.innerText(), 'Apply 5 changes');
  await p.page.locator('#lsRow3').check();                       // Zoom on
  assert.equal(await go.innerText(), 'Apply 6 changes');
  await p.b('Untick all').click();
  assert.equal(await n.innerText(), '0 chosen');
  // With a before reading and nothing ticked the button leads on instead (its own test is further down).
  assert.equal(await go.innerText(), 'Go on without changes');
  assert.equal(await go.isDisabled(), false);
  assert.equal(await p.page.locator('#lsBody input[data-ls-id]:checked').count(), 0);
  await p.page.locator('#lsRow5').check();
  assert.equal(await n.innerText(), '1 chosen');
  assert.equal(await go.innerText(), 'Apply 1 change');
  assert.equal(await go.isDisabled(), false);
  // Refresh reads the list again and keeps the technician's ticks.
  await p.b('Refresh').click();
  await p.page.waitForFunction(() => window.T.calls.filter((c) => c[0] === 'list' && c[2]).length === 2 && document.getElementById('lsApply'));
  await p.page.waitForTimeout(80);
  assert.equal(await p.page.locator('#lsApply').innerText(), 'Apply 1 change');
  assert.deepEqual(await p.set(() => [...document.querySelectorAll('#lsBody input[data-ls-id]:checked')].map((b) => b.dataset.lsId)), ['widgets']);
  assert.deepEqual(await p.calls('apply'), []);
});

it('not-offered and left-switched-on lines, a blocked list, and "Open Debloat"', async (t) => {
  const list = over(P.v4_list, {
    leftOn: 'Left switched on: Realtek HD Audio, Synaptics touchpad and Windows Security. The full list is in Startup Items.',
    notOffered: ['OneDrive: not offered. Desktop, Documents or Pictures on this PC are kept in OneDrive, so switching it off would stop the customer’s files syncing.', 'Google Chrome: not offered. It was not running in the background when it came in, so there is nothing to gain, and no reason to make Chrome say “Managed by your organisation”.'],
    blocked: 'A second person is signed in. Sign the other account out first, so the changes are made for the right person.',
    putBack: { id: REC, at: 1798539120000, date: '12 Nov 2026', count: 4, state: 'open' }, olderRecords: 1,
  });
  const p = await boot(t, { status: S_CHANGES, list });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  const text = await p.text();
  has(text, /Left switched on: Realtek HD Audio, Synaptics touchpad and Windows Security\. The full list is in Startup Items\./);
  has(text, /OneDrive: not offered\. Desktop, Documents or Pictures on this PC are kept in OneDrive/);
  has(text, /Google Chrome: not offered\. It was not running in the background when it came in/);
  has(text, /Changed here before: TM Toolset changed 4 settings on this PC on 12 Nov 2026, and the undo record is still here\. 1 older record is here too; the newest goes back first\. Put everything back/);
  has(text, /⚠ A second person is signed in\. Sign the other account out first/);
  assert.equal(await p.page.locator('#lsApply').isDisabled(), true);
  await p.shot('v4-lines-blocked-dark');
  await p.b('Open Debloat').click();
  assert.equal(await p.page.locator('#panel-debloat').isVisible(), true);
  assert.equal(await p.panel.isVisible(), false);
});

// ---------------------------------------------------------------------------
// View 5: applying, and what was changed
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 5 (' + tone + '): Apply sends only ids, the log fills, a refused row has its by-hand route, then "Restart needed"', async (t) => {
    const p = await boot(t, { theme, status: S_CHANGES });
    await p.job();
    await p.open();
    await p.b('Apply 6 changes').waitFor();
    await p.set(() => { window.T.gate.apply = true; });
    await p.on('apply', { data: P.v5_apply.data, status: over(P.v5_status, { applyResult: APPLY_CARD }) });
    await p.b('Apply 6 changes').click();
    await p.page.locator('#lsBody .repairs-runner').waitFor();
    // Exactly the ids from main's own list, and one true or false. Nothing else leaves the page.
    assert.deepEqual(await p.calls('apply'), [P.v5_apply_args]);
    assert.deepEqual(await p.calls('apply'), [{ ids: P.v4_list.rows.filter((r) => r.ticked).map((r) => r.id), restorePoint: true }]);
    for (const e of P.v5_events.slice(0, 6)) await p.emit(e);
    let text = await p.text();
    has(text, /Applying 6 changes Working: 3 of 6/);
    has(text, /10:12:00 Undo record started on this PC, before anything is changed/);
    has(text, /10:12:00 Copilot: Windows did not accept this\. Nothing changed\./);
    assert.equal(await p.page.locator('#lsBody .repairs-state[role="status"]').innerText(), 'Working: 3 of 6');
    assert.equal(await p.focus(), 'H3');
    await p.shot('v5-applying-' + tone);
    for (const e of P.v5_events.slice(6)) await p.emit(e);
    await p.set(() => window.T.gate.apply());
    await p.b('Restart now').waitFor();
    text = await p.text();
    has(text, /5 changes made\. 1 could not be made\. The undo record is saved on this PC\. A System Restore point was made at 10:12\. It can be used only if Windows still has it\./);
    assert.doesNotMatch(text, /and a System Restore point was made at/);
    has(text, /Changed 5, each one read back to check Windows accepted it Changed Spotify No longer starts with Windows\. From the next sign-in\./);
    has(text, /Could not be changed 1 Not changed Copilot Windows did not accept this, so nothing was changed and nothing is recorded\. To do it by hand: Settings, Apps, Startup, then switch off Copilot\. Open Startup settings/);
    has(text, /Restart needed Restart this PC, sign in as the same person, then open TM Toolset from the stick again\. It finds this job and carries on at step 17, “Restart and read again”\. Allow about 15 minutes/);
    has(text, /Use Restart, not Shut down\./);
    has(text, /Restart now Restart later The job waits at step 17\. Put everything back/);
    assert.equal((await p.stepper())[2], 'is-now:Restart, this stage');
    // Focus is on the outcome, and it was said once.
    assert.equal(await p.focus(), 'ls-sum__line');
    assert.equal(await p.said(), '5 changes made. 1 could not be made.');
    await p.shot('v5-finished-' + tone);
    await p.b('Open Startup settings').click();
    assert.deepEqual(await p.other('sys.open'), ['startup-apps']);
    // "Restart later" changes nothing.
    await p.b('Restart later').click();
    assert.deepEqual(await p.calls('restartNow'), []);
    assert.deepEqual(await p.calls('apply'), [P.v5_apply_args]);
  });
}

it('by hand, and after the app is opened again, the restart card is still there', async (t) => {
  // No job, and main no longer holds what the apply said: only the counts and the card.
  const p = await boot(t, { status: over(S_RESTART, { applyResult: null, run: { inJob: false, job: '' } }) });
  await p.open();
  await p.b('Restart now').waitFor();
  const text = await p.text();
  has(text, /5 changes made\. 1 could not be made\./);
  has(text, /Restart needed .* carries on at “Restart and read again”\./);
  has(text, /Restart now Restart later The job waits at “Restart and read again”\. Put everything back/);
  hasNot(text, /step \d/);
});

it('an apply that main refuses changes nothing on the page and says what to do', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  await p.page.locator('#lsRow1').uncheck();
  await p.on('apply', { error: 'The list has changed since it was read, so nothing was changed. Press Refresh, then choose again.' });
  await p.b('Apply 5 changes').click();
  await p.page.locator('#lsErr:not([hidden])').waitFor();
  assert.equal(await p.page.locator('#lsErr').getAttribute('role'), 'alert');
  assert.equal(await p.page.locator('#lsErr').innerText(), 'That did not work. The list has changed since it was read, so nothing was changed. Press Refresh, then choose again.');
  // The list and the technician's ticks are still there.
  assert.equal(await p.page.locator('#lsApply').innerText(), 'Apply 5 changes');
  assert.equal(await p.page.locator('#lsRow1').isChecked(), false);
});

it('an apply where Windows accepted nothing stays on the list and keeps the by-hand route', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  await p.b('Untick all').click();
  await p.page.locator('#lsRow4').check();
  const none = over(P.v5_apply.data, { headline: 'No change was made. 1 could not be made.', line: 'Nothing was changed.', changed: [], restart: null });
  await p.on('apply', { data: none, status: { applyResult: none } });
  await p.b('Apply 1 change').click();
  await p.b('Open Startup settings').waitFor();
  assert.deepEqual(await p.calls('apply'), [{ ids: ['app-copilot'], restorePoint: true }]);
  const text = await p.text();
  has(text, /! No change was made\. 1 could not be made\. Nothing was changed\. Could not be changed 1 Not changed Copilot Windows did not accept this/);
  // Still choosing: the list is read again, and nothing asks for a restart.
  assert.equal((await p.stepper())[1], 'is-now:Choose changes, this stage');
  hasNot(text, /Restart needed/);
  await p.page.locator('#lsApply').waitFor();
  assert.equal((await p.calls('list')).length, 2);
  await p.shot('v5-nothing-changed-dark');
});

it('the keyboard alone: through the rows, a tick with Space, Apply with Enter', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  const key = (k) => p.page.keyboard.press(k);
  await p.b('Untick all').focus();
  await key('Tab');
  assert.equal(await p.focus(), 'lsRow1');
  await key('Space');
  assert.equal(await p.page.locator('#lsRow1').isChecked(), false);
  assert.equal(await p.page.locator('#lsApply').innerText(), 'Apply 5 changes');
  await key('Tab'); await key('Tab');
  assert.equal(await p.focus(), 'lsRow3');
  // Every stop on the way to Apply is a control with a name.
  const seen = [];
  for (let i = 0; i < 30 && (await p.focus()) !== 'lsApply'; i++) {
    seen.push(await p.set(() => { const a = document.activeElement; return (a.getAttribute('aria-label') || (a.labels && a.labels[0] && a.labels[0].textContent) || a.textContent || '').trim(); }));
    await key('Tab');
  }
  assert.equal(await p.focus(), 'lsApply');
  assert.deepEqual(seen, ['Zoom', 'Copilot', 'Widgets', 'Microsoft Edge: staying on when closed', 'See-through windows and animations', 'Open Debloat', 'Show what is left alone, and why', 'Create a System Restore point first (recommended)']);
  await p.on('apply', { data: P.v5_apply.data, status: over(P.v5_status, { applyResult: APPLY_CARD }) });
  await key('Enter');
  await p.b('Restart now').waitFor();
  assert.deepEqual(await p.calls('apply'), [{ ids: P.v4_list.rows.filter((r) => r.ticked && r.name !== 'Spotify').map((r) => r.id), restorePoint: true }]);
  // The outcome has the focus, and the next stop is the first thing to do.
  assert.equal(await p.focus(), 'ls-sum__line');
  await key('Tab');
  assert.equal(await p.focus(), 'hand-app-copilot');
  await key('Tab');
  assert.equal(await p.focus(), 'restart-now');
});

// ---------------------------------------------------------------------------
// View 6: after the restart
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 6 (' + tone + '): picked up after the restart, did the changes take, and the after reading', async (t) => {
    const p = await boot(t, { theme, status: S_AFTER });
    await p.job();
    await p.open();
    await p.b('Take the after reading').waitFor();
    let text = await p.text();
    has(text, /Tune-up for ticket 48213 was picked up where it left off: step 17 of 17\./);
    has(text, /Did the changes take effect\? Checked after the restart Yes: Spotify and Steam did not start Yes: Widgets is not running No: Edge is still running in the background/);
    assert.equal(await p.page.locator('#lsBody .ls-checks li.is-no').count(), 1);
    assert.equal((await p.stepper())[3], 'is-now:After reading, this stage');
    assert.deepEqual(await p.calls('startReading'), []);
    await p.on('startReading', { data: AFTER_SETTLING, status: { reading: AFTER_SETTLING } });
    await p.b('Take the after reading').click();
    await p.b('Stop').waitFor();
    assert.deepEqual(await p.calls('startReading'), ['after']);
    text = await p.text();
    has(text, /Tune-up for ticket 48213 was picked up where it left off: step 17 of 17\. Idle reading: after Restarted 4 minutes ago Settling Waiting for the PC to settle: 4 of 10 minutes since sign-in\./);
    has(text, /Did the changes take effect\?/);
    assert.equal(await p.page.locator('#lsBody .ls-tile').count(), 0);
    await p.shot('v6-settling-' + tone);
    // The after reading is taken: straight to the result.
    await p.status(S_RESULT);
    await p.reading(over(EV.done.reading, { which: 'after', head: 'Idle reading: after' }));
    await p.page.locator('#lsBody table.ls-ba').waitFor();
    assert.deepEqual(await p.calls('result'), [null]);
    assert.equal((await p.stepper())[4], 'is-now:Result, this stage');
  });
}

// ---------------------------------------------------------------------------
// View 7: the result
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 7 (' + tone + '): the headline, the table, the small print, what would help more, and the buttons', async (t) => {
    const p = await boot(t, { theme, status: S_RESULT });
    await p.job();
    await p.open();
    await p.page.locator('#lsBody table.ls-ba').waitFor();
    const text = await p.text();
    has(text, /Since it came in \(the whole tune-up\): 0\.7 GB less memory in use with nothing open, and 3 fewer programs starting with Windows\./);
    has(text, /Memory free with nothing open: 0\.7 GB when it came in, 1\.4 GB now\./);
    has(text, /Before and after, at idle/);
    const table = await p.set(() => [...document.querySelectorAll('#lsBody table.ls-ba tr')].map((tr) => [...tr.children].map((c) => c.innerText.replace(/\s+/g, ' ').trim())));
    assert.deepEqual(table[0], ['READING', 'BEFORE When it came in, 10:10', '', 'AFTER Now, 10:32', 'DIFFERENCE']);
    assert.deepEqual(table[1], ['Memory in use of 3.9 GB usable', '3.2 GB 82%', '→', '2.5 GB 64%', '0.7 GB less']);
    assert.deepEqual(table[3], ['Background processes Your copy only', '151', '→', '121', '30 fewer']);
    assert.deepEqual(table[4], ['Processor', '6%', '→', '6%', 'About the same']);
    assert.deepEqual(table[6], ['Time to start Your copy only Windows’ own record. Not yet proven dependable.', '2 min 41 s', '→', '2 min 41 s', 'About the same']);
    assert.equal(table.length, 7);
    assert.equal(await p.page.locator('#lsBody .ls-mine').count(), 2);
    assert.equal(await p.page.locator('#lsBody .diff--same').count(), 2);
    assert.equal(await p.page.locator('#lsBody table.ls-ba th[scope="row"]').count(), 6);
    has(text, /Both readings are the middle value from three minutes with nothing open, 12 minutes after a restart/);
    has(text, /Done between the two readings: 5 low-spec changes, McAfee LiveSafe removed, 6 Windows updates installed, 4\.3 GB of junk files cleared\./);
    assert.equal(await p.page.locator('#lsBody .ls-foot b').first().innerText(), 'Done between the two readings:');
    has(text, /What would help this PC more Read from this PC\. These are the upgrades to quote\. An SSD in place of the hard disk .* More memory, if this model takes it .* The processor has 2 cores\. Laptop processors can rarely be changed/);
    assert.equal(await p.page.locator('#lsBody .ls-up').count(), 2);
    has(text, /Goes on the customer report Leave out Quote an upgrade Read again Put everything back$/);
    // Opening the tab leaves the focus where the technician put it: on the tab.
    assert.equal(await p.focus(), 'tab tab--active');
    await p.shot('v7-result-' + tone);

    // "Quote an upgrade" opens Diagnosis and quote, from the button.
    await p.set(() => { window.tmDiagnosis = { open: (from) => { window.T.quoted = from.textContent; } }; });
    await p.b('Quote an upgrade').click();
    assert.equal(await p.set(() => window.T.quoted), 'Quote an upgrade');
    // "Leave out" tells main, and the page shows what main then says.
    const out = over(R_OK, { leaveOut: true, reportToggle: { on: false, label: 'Left out of the customer report', button: 'Put it on the report' } });
    await p.on('setReport', { data: { leaveOut: true }, status: { leaveOut: true } });
    await p.set((r) => { window.T.result = r; }, out);
    await p.b('Leave out').click();
    await p.b('Put it on the report').waitFor();
    assert.deepEqual(await p.calls('setReport'), [{ leaveOut: true }]);
    has(await p.text(), /Left out of the customer report Put it on the report/);
    assert.equal(await p.focus(), 'report');
    // "Read again" takes the after reading again.
    await p.on('startReading', { data: AFTER_SETTLING, status: { reading: AFTER_SETTLING } });
    await p.b('Read again').click();
    await p.b('Stop').waitFor();
    assert.deepEqual(await p.calls('startReading'), ['after']);
  });
}

it('by hand the result offers "Add to the report" in main\'s own words', async (t) => {
  const byHand = over(R_OK, { leaveOut: true, reportToggle: { on: false, label: 'Not on a report', button: 'Add to the report' } });
  const p = await boot(t, { status: over(S_RESULT, { run: { inJob: false, job: '' }, leaveOut: true }), result: byHand });
  await p.open();
  await p.b('Add to the report').waitFor();
  has(await p.text(), /Not on a report Add to the report Quote an upgrade Read again Put everything back$/);
  await p.on('setReport', { data: { leaveOut: false }, status: { leaveOut: false } });
  await p.set((r) => { window.T.result = r; }, over(R_OK, { reportToggle: { on: true, label: 'Ready for the report', button: 'Leave out' } }));
  await p.b('Add to the report').click();
  await p.b('Leave out').waitFor();
  assert.deepEqual(await p.calls('setReport'), [{ leaveOut: false }]);
  has(await p.text(), /Ready for the report Leave out/);
});

// ---------------------------------------------------------------------------
// View 8: two fair readings that are about the same
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 8 (' + tone + '): about the same is said plainly, and no saving is claimed', async (t) => {
    const p = await boot(t, { theme, status: over(S_RESULT, { run: { inJob: false, job: '' } }), result: R_SAME });
    await p.open();
    await p.page.locator('#lsBody table.ls-ba').waitFor();
    const text = await p.text();
    has(text, /= Since the before reading: about the same\. Both readings were fair, and no gap was bigger than you get from reading the same PC twice\. No saving is claimed\./);
    assert.equal(await p.page.locator('#lsBody .ls-sum--ok').count(), 0);
    assert.equal(await p.page.locator('#lsBody .ls-sum--flat').count(), 1);
    assert.equal(await p.page.locator('#lsBody .diff').count(), 6);
    assert.equal(await p.page.locator('#lsBody .diff--same').count(), 6);
    hasNot(text, /GB less|fewer|What would help this PC more|Quote an upgrade/);
    has(text, /What else was done in between is not recorded, because no guided job was running\./);
    has(text, /On the customer’s report then: “Switched off 1 background extra this computer can do without: the news panel\. It can be switched back on; just ask\.” No memory or disk rows\. The upgrade advice still appears\./);
    await p.shot('v8-same-' + tone);
  });
}

// ---------------------------------------------------------------------------
// View 9: an after reading that would not be fair
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 9 (' + tone + '): no figure anywhere, and three ways on', async (t) => {
    const p = await boot(t, { theme, status: over(S_AFTER, { reading: UNFAIR }), result: R_NONE });
    await p.open();
    await p.b('Finish without figures').waitFor();
    let text = await p.text();
    has(text, /No after reading yet: it would not be a fair one\. Windows is installing updates\. While it does, the processor and the disk are busy with the update/);
    has(text, /No: Windows is installing updates/);
    has(text, /What you can do Wait Nothing to press\. It takes the reading by itself as soon as the PC is quiet\. .* Trying again: up to 13 minutes left Finish the updates first Let Windows Update finish and restart\. .* Open Windows Update Finish without an after reading The report lists what was changed and shows no before-and-after figures\. It never fills the gap with a guess\. Finish without figures/);
    // Main sent the readings so far with the event. None of them is on the page.
    const noFigure = async () => {
      const now = await p.text();
      for (const tile of UNFAIR.tiles) for (const part of [tile.value + ' ' + tile.unit, tile.sub]) if (/\d/.test(part)) assert.equal(now.includes(part.trim()), false, part + ' is not shown');
      hasNot(now, /in use|% busy|GB less|fewer|\d ?%/);
      assert.equal(await p.page.locator('#lsBody .ls-tile, #lsBody table, #lsBody .num2, #lsBody .ls-meter, #lsBody progress').count(), 0);
    };
    // What the customer's report will say then, in main's words.
    has(text, /Finish without figures On the customer’s report then: “We switched off 6 things this computer does not need\.” The before-and-after rows for memory and the disk are left out\. The upgrade advice still appears\. Did the changes take effect\?/);
    assert.equal(await p.page.locator('#lsBody button').count(), 2);
    await noFigure();
    assert.equal(await p.said(), 'No after reading yet: it would not be a fair one. Windows is installing updates. While it does, the processor and the disk are busy with the update, so the figures would say more about the update than about this PC.');
    await p.shot('v9-unfair-' + tone);
    // Still trying two seconds later: nothing is redrawn but the time left.
    await p.b('Finish without figures').focus();
    await p.reading(over(UNFAIR, { cause: over(UNFAIR.cause, { trying: 'Trying again: up to 12 minutes left' }) }));
    has(await p.text(), /Trying again: up to 12 minutes left/);
    assert.equal(await p.focus(), 'finish');
    await noFigure();
    await p.b('Open Windows Update').click();
    assert.deepEqual(await p.other('sys.open'), ['windows-update']);
    // Finish without figures: the result lists what was changed and nothing else.
    await p.on('finishWithoutFigures', { data: R_NONE, status: { stage: 'result', stepper: steps(4), noAfter: true, reading: null, effects: null } });
    await p.b('Finish without figures').click();
    await p.b('Put everything back').waitFor();
    assert.deepEqual(await p.calls('finishWithoutFigures'), [null]);
    text = await p.text();
    has(text, /6 changes made\. There is no fair after reading, so no before-and-after figures are shown\./);
    has(text, /Done on this PC: 6 low-spec changes/);
    hasNot(text, /Before and after, at idle/);
    assert.equal(await p.page.locator('#lsBody .ls-tile, #lsBody table, #lsBody .num2, #lsBody .ls-sum--ok').count(), 0);
    has(text, /Goes on the customer report Leave out .*Take the after reading Put everything back$/);
    await p.shot('v9-finished-' + tone);
  });
}

it('"Read again" that cannot be fair: the reading already taken can be kept', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  const busy = over(UNFAIR, { which: 'before', head: 'Idle reading: before', line: 'No before reading yet: it would not be a fair one.' });
  await p.on('startReading', { data: busy, status: { reading: busy } });
  await p.b('Read again').click();
  await p.b('Stop').waitFor();
  const text = await p.text();
  has(text, /No before reading yet: it would not be a fair one\./);
  has(text, /Keep the reading already taken Stop this try\. The before reading taken earlier stays as it is\. Stop$/);
  hasNot(text, /Finish without|Go on without|On the customer’s report/);
  assert.equal(await p.page.locator('#lsBody .ls-tile').count(), 0);
  await p.on('stopReading', { data: P.v3_stopped.data, status: { reading: P.v3_stopped.data } });
  await p.b('Stop').click();
  await p.b('Apply 6 changes').waitFor();
  has(await p.text(), /The reading was stopped\. No figure was taken\. .*Idle reading: before When it came in · read at 10:10, 12 minutes after a restart Fair reading/);
});

it('while the outcome of the last Apply is not known, the page shows the "not known" card and offers "Put everything back" without a count', async (t) => {
  const HEAD = 'TM Toolset does not know what is changed on this PC.';
  const LINE = 'It did not get Windows\u2019 full answer when the changes were being made, and has not read this PC in full since. In Low-spec PC, press Refresh to read this PC again. If \u201cPut everything back\u201d is offered, press it to undo what was changed.';
  const pb = { id: REC, at: 1798539120000, date: '12 Nov 2026', count: null, state: 'open' };
  const status = over(S_CHANGES, { unsure: { what: 'apply', at: 1798539120000 }, applied: null, applyResult: { headline: HEAD, mark: 'warn', line: LINE, changedTitle: 'Changed', changedNote: '', changed: [], notChanged: [], already: [], restart: null, saved: true, savedNote: '' }, waiting: { restart: false, afterReading: false, putBack: pb, restartCard: null } });
  const list = over(P.v4_list, { putBack: pb, olderRecords: 0 });
  const p = await boot(t, { status, list });
  await p.open();
  await p.b('Put everything back').waitFor();
  const text = await p.text();
  has(text, /TM Toolset does not know what is changed on this PC\./);
  has(text, /press Refresh to read this PC again/);
  has(text, /Changed here before: TM Toolset has an undo record on this PC from 12 Nov 2026\. How many settings are changed now is not known\. Put everything back/);
  hasNot(text, /changed \d+ settings?|0 settings|null/);
  if (process.env.LS_SHOT) await p.page.screenshot({ path: process.env.LS_SHOT, fullPage: true });
  await p.b('Put everything back').click();
  const modal = p.page.locator('#tmPromptModal');
  await modal.waitFor();
  const q = (await modal.innerText()).replace(/\s+/g, ' ');
  has(q, /Put everything back\? TM Toolset has an undo record on this PC from 12 Nov 2026\. How many settings are changed now is not known\. Each one that is still as we left it goes back to how it was before\./);
  has(q, /Cancel Put everything back$/);
  hasNot(q, /\d+ settings?|null/);
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await modal.waitFor({ state: 'detached' });
  assert.deepEqual(await p.calls('putBack'), []);
});

it('an undo record with no finished change in it (System Restore switched on for a restore point that then failed) is not called "0 settings"', async (t) => {
  const list = over(P.v4_list, { putBack: { id: REC, at: 1798539120000, date: '12 Nov 2026', count: 0, state: 'open' }, olderRecords: 0 });
  const p = await boot(t, { status: S_CHANGES, list });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  const text = await p.text();
  has(text, /Changed here before: On 12 Nov 2026 TM Toolset started an undo record on this PC with no finished change to a setting in it \(for example, System Restore was switched on, or a change was stopped part way\)\. That record is still here\. Put everything back/);
  hasNot(text, /changed 0 settings/);
  await p.b('Put everything back').click();
  const modal = p.page.locator('#tmPromptModal');
  await modal.waitFor();
  const q = (await modal.innerText()).replace(/\s+/g, ' ');
  has(q, /Put everything back\? On 12 Nov 2026 TM Toolset started an undo record on this PC with no finished change to a setting in it \(for example, System Restore was switched on, or a change was stopped part way\)\. Anything in it goes back to how it was before, if it is still as we left it\. Anything Windows or the customer has changed since is left alone and listed\./);
  has(q, /Cancel Put it back$/);
  hasNot(q, /0 settings/);
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await modal.waitFor({ state: 'detached' });
  assert.deepEqual(await p.calls('putBack'), []);
});

// ---------------------------------------------------------------------------
// View 10: put everything back
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 10 (' + tone + '): the question, then what went back and what was left alone', async (t) => {
    const p = await boot(t, { theme, status: S_RESULT });
    await p.open();
    await p.b('Put everything back').waitFor();
    await p.b('Put everything back').click();
    const modal = p.page.locator('#tmPromptModal');
    await modal.waitFor();
    const q = (await modal.innerText()).replace(/\s+/g, ' ');
    has(q, /Put everything back\? TM Toolset changed 5 settings on this PC on 29 Dec 2026\. Each one that is still as we left it goes back to how it was before\. Anything Windows or the customer has changed since is left alone and listed\. Removed programs are not part of this\. If System Restore was off before and TM Toolset switched it on, it is switched off again, which removes the restore point TM Toolset made; it stays on if the PC now holds any other restore point\. A restart is needed afterwards\./);
    has(q, /Cancel Put back 5 settings$/);
    await p.shot('v10-question-' + tone);
    // Cancel changes nothing.
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(await p.calls('putBack'), []);
    // Yes: main is given the one record id it handed out, and nothing else.
    await p.on('putBack', { data: P.v10_putBack.data, status: over(P.v10_status, { backResult: P.v10_putBack.data }) });
    await p.b('Put everything back').click();
    await modal.waitFor();
    await modal.getByRole('button', { name: 'Put back 5 settings' }).click();
    await p.b('Restart now').waitFor();
    assert.deepEqual(await p.calls('putBack'), [REC]);
    const text = await p.text();
    has(text, /3 settings put back\. 1 left as it is\. From the undo record on this PC, made on 29 Dec 2026\. Restart to finish\./);
    has(text, /Put back 3, each one read back to check Put back Steam Starts with Windows again\. Put back Widgets Back on for all users\./);
    has(text, /Left as it is 1 Not touched Spotify Changed since we set it: someone has switched it back on in Task Manager\. That is their choice, not ours to undo, so it was left alone\./);
    has(text, /Already back 1 No change See-through windows and animations Already back as it was, so there was nothing to do\./);
    has(text, /Restart now Restart later The job carries on when you are ready\.$/);
    // Drawn as a later visit: no stage strip above it.
    assert.equal(await p.page.locator('#lsSteps').isVisible(), false);
    assert.equal(await p.focus(), 'ls-sum__line');
    assert.equal(await p.said(), '3 settings put back. 1 left as it is.');
    await p.shot('v10-back-' + tone);
  });
}

// ---------------------------------------------------------------------------
// View 12: a PC that is not low-spec, and a borderline one
// ---------------------------------------------------------------------------
for (const [tone, theme] of TONES) {
  it('view 12 (' + tone + '): not low-spec and borderline both say so, and still offer the reading', async (t) => {
    const p = await boot(t, { theme, status: S_FINE });
    await p.open();
    await p.b('Take the before reading').waitFor();
    let text = await p.text();
    has(text, /This PC is not low-spec No reading is “Low” or “Borderline”\. The tab still lets you take a reading\. See why/);
    assert.equal(await p.page.locator('#lsBody .ls-whyline--fine').count(), 1);
    await p.b('See why').click();
    has((await p.page.locator('#lsWhy').innerText()).replace(/\s+/g, ' '), /Fine Memory 16 GB fitted, 15\.8 GB usable\./);
    await p.shot('v12-fine-' + tone);
    await p.status(S_BORDER);
    await p.page.locator('.tab[data-tab="privacy"]').click();
    await p.open();
    await p.page.waitForFunction(() => /borderline/.test(document.getElementById('lsBody').innerText));
    text = await p.text();
    has(text, /This PC is borderline Borderline: 8 GB of memory\. See why/);
    assert.equal(await p.page.locator('#lsBody .ls-whyline--fine').count(), 0);
    await p.b('See why').click();
    has((await p.page.locator('#lsWhy').innerText()).replace(/\s+/g, ' '), /No reading is “Low”\. This PC has one “Borderline”, so the low-spec steps are offered, not added\./);
    await p.shot('v12-borderline-' + tone);
  });
}

it('"See why" from the job list opens the readings in this tab', async (t) => {
  const p = await boot(t);
  await p.open();
  assert.equal(await p.page.locator('#lsWhy').isVisible(), false);
  await p.set(() => window.dispatchEvent(new CustomEvent('tm-lowspec-why')));
  assert.equal(await p.page.locator('#lsWhy').isVisible(), true);
  assert.equal(await p.b('See why').getAttribute('aria-expanded'), 'true');
});

// ---------------------------------------------------------------------------
// Text from the PC, Customer view, TM Rescue
// ---------------------------------------------------------------------------
it('a program name full of markup is shown as text on every screen it reaches', async (t) => {
  const list = clone(P.v4_list);
  list.rows[0].name = EVIL; list.rows[0].what = EVIL; list.rows[0].loses = EVIL; list.rows[2].check = EVIL;
  list.notOffered = [EVIL + ': not offered. ' + EVIL]; list.leftOn = 'Left switched on: ' + EVIL + '.';
  const applied = clone(P.v5_apply.data);
  applied.changed[0].name = EVIL; applied.changed[0].text = EVIL; applied.notChanged[0].name = EVIL; applied.notChanged[0].text = EVIL;
  const back = clone(P.v10_putBack.data);
  back.back[0].name = EVIL; back.left[0].name = EVIL; back.left[0].text = EVIL;
  const p = await boot(t, { status: S_CHANGES, list });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  assert.equal(await p.page.locator('label[for="lsRow1"]').innerText(), EVIL);
  has(await p.text(), /<img src=x onerror="window\.pwned=1"><b>Bold<\/b> Helper: not offered\./);
  await p.clean();
  await p.on('apply', { data: applied, events: [{ type: 'apply', line: { time: '10:12:00', text: EVIL + ': start-up switched off. Read back: off', state: 'ok' }, progress: { done: 1, of: 6 } }], status: over(P.v5_status, { applyResult: applied }) });
  await p.b('Apply 6 changes').click();
  await p.b('Restart now').waitFor();
  assert.equal(await p.page.locator('#lsBody .scard__label').first().innerText(), EVIL);
  await p.clean();
  await p.on('putBack', { data: back, status: over(P.v10_status, { stage: 'result', backResult: back, applied: S_RESULT.applied }) });
  await p.b('Put everything back').click();
  await p.page.locator('#tmPromptModal').getByRole('button', { name: 'Put back 5 settings' }).click();
  await p.page.waitForFunction(() => /settings put back/.test(document.getElementById('lsBody').innerText));
  assert.equal(await p.page.locator('#lsBody .scard__label').first().innerText(), EVIL);
  await p.clean();
  assert.equal(await p.set(() => window.pwned), undefined);
});

it('Customer view: the tab is not shown and this file asks main nothing', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  const before = (await p.all()).length;
  await p.page.locator('.tab[data-tab="overview"]').click();
  assert.equal(await p.set(() => window.tmPresent.set(true, 'overview')), true);
  assert.equal(await p.page.locator('.tab[data-tab="lowspec"]').isVisible(), false);
  assert.equal(await p.panel.isVisible(), false);
  // Even if the panel were un-hidden while the customer is looking, it stays off screen and silent.
  await p.set(() => { document.getElementById('panel-lowspec').hidden = false; });
  await p.emit({ type: 'changed' });
  await p.page.waitForTimeout(150);
  assert.equal(await p.panel.isVisible(), false);
  assert.equal((await p.all()).length, before);
  await p.set(() => { document.getElementById('panel-lowspec').hidden = true; window.tmPresent.leave(); });
  assert.equal(await p.page.locator('.tab[data-tab="lowspec"]').isVisible(), true);
});

it('TM Rescue: the tab is hidden, and the panel only says why if it is reached', async (t) => {
  const p = await boot(t, { status: S_RESCUE, rescue: true });
  await p.page.waitForFunction(() => document.body.classList.contains('tm-rescue'));
  assert.equal(await p.page.locator('.tab[data-tab="lowspec"]').isVisible(), false);
  assert.deepEqual(await p.all(), []);
  await p.set(() => window.tmSelectTab('lowspec'));
  await p.page.waitForFunction(() => document.getElementById('lsBody').childElementCount > 0);
  const text = await p.text();
  has(text, /Low-spec PC cannot be used here Low-spec PC is not part of TM Rescue\. Start Windows on this PC and open TM Toolset there\.$/);
  assert.equal(await p.page.locator('#lsBody button, #lsBody input').count(), 0);
  assert.equal(await p.page.locator('#lsSteps').isVisible(), false);
  assert.deepEqual(await p.all(), ['onEvent', 'status']);
  await p.shot('rescue-dark');
});

it('if this part of the app did not load, the tab says so and what to do', async (t) => {
  const p = await boot(t, { missing: true });
  await p.page.locator('.tab[data-tab="lowspec"]').click();
  await p.page.locator('#lsErr:not([hidden])').waitFor();
  assert.equal(await p.page.locator('#lsErr').innerText(), 'That did not work. This part of TM Toolset did not load. Close TM Toolset, open it again from the stick, then try once more.');
});

it('narrow window: nothing runs off the side', async (t) => {
  const p = await boot(t, { status: S_CHANGES, width: 900 });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  assert.equal(await p.set(() => { const el = document.getElementById('appMain'); return el.scrollWidth - el.clientWidth; }), 0);
  await p.shot('v4-choose-narrow-dark');
  await p.status(S_RESULT);
  await p.page.locator('.tab[data-tab="privacy"]').click();
  await p.open();
  await p.page.locator('#lsBody table.ls-ba').waitFor();
  assert.equal(await p.set(() => { const el = document.getElementById('appMain'); return el.scrollWidth - el.clientWidth; }), 0);
  await p.shot('v7-result-narrow-dark');
});

// ---------------------------------------------------------------------------
// What the review found
// ---------------------------------------------------------------------------
it('a new reading on the result screen: the result is worked out again, not shown from the copy kept', async (t) => {
  const p = await boot(t, { status: over(S_RESULT, { noAfter: true, after: null }), result: R_NONE });
  await p.open();
  await p.b('Take the after reading').waitFor();
  has(await p.text(), /There is no fair after reading, so no before-and-after figures are shown\./);
  const asked = (await p.calls('result')).length;
  // The reading is taken again, and this time it is fair.
  await p.on('startReading', { data: AFTER_SETTLING, status: { reading: AFTER_SETTLING } });
  await p.b('Take the after reading').click();
  await p.b('Stop').waitFor();
  await p.settled();
  await p.set((r) => { window.T.result = r; }, R_OK);
  await p.status(over(S_RESULT, { reading: null }));
  await p.reading(over(AFTER_SETTLING, { stage: 'done', badge: 'Fair reading', line: 'Read at 10:32' }));
  await p.page.locator('#lsBody table.ls-ba').waitFor();
  assert.equal((await p.calls('result')).length, asked + 1, 'main was asked for the result again');
  const text = await p.text();
  hasNot(text, /There is no fair after reading/);
  has(text, /Before and after, at idle/);
  // The table says what it is to a screen reader.
  assert.equal(await p.page.locator('#lsBody table.ls-ba').getAttribute('aria-label'), 'Before and after, at idle: ' + R_OK.columns.before + ' and ' + R_OK.columns.after);
});

it('nothing ticked: the bar offers "Go on without changes", which asks main for no change and no restore point', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  await p.b('Untick all').click();
  const go = p.page.locator('#lsBody [data-ls-key="apply"]');
  assert.equal(await go.innerText(), 'Go on without changes');
  assert.equal(await go.isEnabled(), true);
  assert.equal(await go.getAttribute('aria-label'), 'Go on without changes: restart, then take the after reading');
  const NONE = { headline: 'No changes made.', mark: 'ok', line: 'Nothing was changed. The after reading will show what the rest of the work did.', changedTitle: 'Changed', changedNote: '', changed: [], notChanged: [], already: [], restart: P.v5_apply.data.restart, saved: true, savedNote: '' };
  await p.on('apply', { data: NONE, status: over(P.v5_status, { applyResult: NONE, applied: { done: 0, refused: 0, already: 0, headline: 'No changes made.', line: NONE.line }, waiting: over(P.v5_status.waiting, { putBack: null }) }) });
  // It is asked first: one press must not close the list by mistake.
  await go.click();
  const modal = p.page.locator('#tmPromptModal');
  await modal.waitFor();
  has((await modal.innerText()).replace(/\s+/g, ' '), /Go on without changes\? Nothing is switched off on this PC\. Restart it next: the after reading then shows what the rest of the work did\. This list is not offered again in this run\. Cancel Go on without changes$/);
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await modal.waitFor({ state: 'detached' });
  assert.deepEqual(await p.calls('apply'), []);
  await go.click();
  await modal.waitFor();
  await modal.getByRole('button', { name: 'Go on without changes' }).click();
  await p.b('Restart now').waitFor();
  assert.deepEqual(await p.calls('apply'), [{ ids: [], restorePoint: false }]);
  const text = await p.text();
  has(text, /No changes made\. Nothing was changed\. The after reading will show what the rest of the work did\./);
  hasNot(text, /Put everything back|Could not be changed/);
});

it('nothing to offer: with a before reading the bar still leads on; without one there is no bar', async (t) => {
  const none = over(P.v4_list, { groups: [], rows: [] });
  let p = await boot(t, { status: S_CHANGES, list: none });
  await p.open();
  const go = p.page.locator('#lsBody [data-ls-key="apply"]');
  await go.waitFor();
  assert.equal(await go.innerText(), 'Go on without changes');
  assert.equal(await go.isEnabled(), true);
  has(await p.text(), /Nothing to switch off on this PC\. The after reading still shows what the rest of the work did\./);
  assert.equal(await p.page.locator('#lsRestore').count(), 0, 'no restore point is offered for nothing');
  // By hand with no before reading there is nothing to go on to: no bar, and with rows Apply is off at none.
  p = await boot(t, { status: over(S_CHANGES, { before: null }), list: over(none, { before: null }) });
  await p.open();
  await p.page.waitForTimeout(200);
  assert.equal(await p.page.locator('#lsBody [data-ls-key="apply"]').count(), 0);
  p = await boot(t, { status: over(S_CHANGES, { before: null }), list: over(P.v4_list, { before: null }) });
  await p.open();
  await p.b('Apply 6 changes').waitFor();
  await p.b('Untick all').click();
  const off = p.page.locator('#lsBody [data-ls-key="apply"]');
  assert.equal(await off.innerText(), 'Apply 0 changes');
  assert.equal(await off.isDisabled(), true);
});

it('the after card with no before reading says so and offers only "Finish without figures"', async (t) => {
  const p = await boot(t, { status: over(S_AFTER, { before: null }) });
  await p.open();
  await p.b('Finish without figures').waitFor();
  const text = await p.text();
  has(text, /No before reading was taken on this PC, so an after reading would have nothing to be compared with and would show no figures\. Finish here: the result lists what was changed\./);
  assert.equal(await p.b('Take the after reading').count(), 0);
  assert.equal(await p.page.locator('#lsBody [data-ls-key="finish"]').evaluate((n) => n.classList.contains('btn--primary')), true);
  hasNot(text, /The same idle reading as before/);
});

it('the start and after cards say the reading starts by itself after the restart', async (t) => {
  let p = await boot(t);
  await p.open();
  await p.b('Take the before reading').waitFor();
  has(await p.text(), /If the PC has not just been restarted it asks for a restart first, and then starts by itself when TM Toolset is opened again\./);
  p = await boot(t, { status: S_AFTER });
  await p.open();
  await p.b('Take the after reading').waitFor();
  has(await p.text(), /It starts by itself when TM Toolset is opened within 30 minutes of the restart\. It has not started here: press the button, and if the PC has been on too long it asks for a restart first\./);
});

it('put back with rows left for later: the screen says the record is kept and offers it again', async (t) => {
  const B = over(P.v10_putBack.data, { stillOpen: true, stillOpenNote: '2 settings belong to someone who is not signed in. The undo record stays on this PC: sign in as them, then put everything back again.', recordId: REC });
  const pb = S_RESULT.waiting.putBack;
  const p = await boot(t, { status: over(S_BACK, { backResult: B, waiting: over(S_BACK.waiting, { putBack: pb }) }) });
  await p.open();
  await p.b('Put everything back').waitFor();
  has(await p.text(), /Not finished: 2 settings belong to someone who is not signed in\. The undo record stays on this PC: sign in as them, then put everything back again\. Put everything back/);
  // Finished put back (the usual case): no such line and no button.
  const q = await boot(t, { status: S_BACK });
  await q.open();
  await q.page.waitForTimeout(200);
  hasNot(await q.text(), /Not finished:/);
  assert.equal(await q.b('Put everything back').count(), 0);
});

it('opened from a job step, focus goes to the tab\'s heading and not to nothing', async (t) => {
  const p = await boot(t);
  await p.set(() => { if (document.activeElement) document.activeElement.blur(); window.tmSelectTab('lowspec'); });
  await p.page.waitForFunction(() => document.getElementById('lsBody').childElementCount > 0);
  await p.page.waitForTimeout(150);
  assert.notEqual(await p.set(() => document.activeElement === document.body), true);
  assert.equal(await p.set(() => document.getElementById('panel-lowspec').contains(document.activeElement)), true);
});

// Text against what is behind it, as WCAG works it out (4.5 to 1 for small text).
const contrastOf = (page, sel) => page.evaluate((q) => {
  // getComputedStyle gives rgb(), rgba() or, for color-mix(), color(srgb r g b / a).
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
    out.push({ fg: fg.slice(0, 3).map(Math.round).join(','), bg: bg.slice(0, 3).map(Math.round).join(','), text: n.textContent.trim().slice(0, 30), ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
  }
  return out;
}, sel);
// The colours as they ship, then each preset on the Settings tab as theme.js works it out
// (a chosen preset has a dimmer quiet colour than the colours as they ship).
const PRESETS = [['as shipped', null], ['TM Default', '#0e1b33', '#f26419'], ['Light', '#f4f6fa', '#f26419'], ['Graphite', '#1b1d22', '#4a9eff'], ['Slate', '#141a33', '#7b5cff'],
  ['Emerald', '#0f2420', '#16c784'], ['Crimson', '#241014', '#ff4d4f'], ['Paper', '#faf9f6', '#2f6df6'], ['Oaklands', '#f5f7f4', '#0a7f39']]
  .map(([name, bg, accent]) => [name, bg ? { brand: '', accent, bg } : null]);
for (const [tone, theme] of PRESETS) {
  it('contrast (' + tone + '): the quiet lines on tinted cards and the "Leave out" link are 4.5 to 1 or better', async (t) => {
    // The wait strip's second line.
    let p = await boot(t, { theme, status: over(S_BEFORE, { reading: EV.settling.reading }) });
    await p.open();
    await p.b('Stop').waitFor();
    let got = await contrastOf(p.page, '#lsBody .ls-wait__sub');
    assert.ok(got.length > 0, 'the line is on screen');
    // The muted lines on the green and amber cards, and the link beside "Goes on the customer report".
    p = await boot(t, { theme, status: S_RESTART });
    await p.open();
    await p.b('Restart now').waitFor();
    got = got.concat(await contrastOf(p.page, '#lsBody .ls-sum .muted'));
    p = await boot(t, { theme, status: S_RESULT });
    await p.open();
    await p.b('Leave out').waitFor();
    const link = await contrastOf(p.page, '#lsBody .ls-onrep .job-link');
    assert.equal(link.length, 1);
    got = got.concat(link, await contrastOf(p.page, '#lsBody .ls-sum .muted'));
    assert.ok(got.length >= 3, 'each kind was measured');
    assert.deepEqual(got.filter((x) => x.ratio < 4.5), []);
  });
}

// 820 by 420 with the trial banner showing stands for the smallest window the app allows (820 by 540)
// with a job running: there the header wraps and the job bar sits under it, which leaves the tab about
// 370 px, less than the page heading and the bar need between them.
for (const [w, h] of [[820, 420], [820, 540], [1240, 940]]) {
  it('the pinned Apply bar ends inside the window at ' + w + ' by ' + h, async (t) => {
    const p = await boot(t, { status: S_CHANGES, width: w, height: h });
    await p.open();
    await p.b('Apply 6 changes').waitFor();
    if (h < 540) await p.set(() => { document.getElementById('licBanner').hidden = false; document.getElementById('licBannerText').textContent = 'Trial - 8 days left.'; });
    const at = () => p.set(() => {
      const m = document.getElementById('appMain').getBoundingClientRect();
      const b = document.querySelector('#lsBody .ls-pin').getBoundingClientRect();
      const g = document.querySelector('#lsBody [data-ls-key="apply"]').getBoundingClientRect();
      return { over: Math.round(b.bottom - Math.min(m.bottom, window.innerHeight)), button: Math.round(g.bottom - Math.min(m.bottom, window.innerHeight)) };
    });
    // With the list at the top, and scrolled to its end.
    let a = await at();
    assert.ok(a.over <= 0, 'at the top the bar ends ' + a.over + ' px below the window');
    await p.set(() => { const el = document.getElementById('appMain'); el.scrollTop = el.scrollHeight; });
    await p.page.waitForTimeout(80);
    a = await at();
    assert.ok(a.over <= 0, 'at the end the bar ends ' + a.over + ' px below the window');
  });
}

// Where Windows will not say whether System Restore is on, the tick box carries a
// note that it will be switched on and left on. It is the longest thing the bar
// ever holds, so it is measured at the smallest window too.
for (const [w, h] of [[820, 420], [820, 540], [1240, 940]]) {
  it('the tick box says System Restore will be switched on and left on, and the bar still ends inside the window at ' + w + ' by ' + h, async (t) => {
    const NOTE = 'TM Toolset could not be sure whether System Restore is on: this switches it on, and it is left on afterwards.';
    const p = await boot(t, { status: S_CHANGES, list: over(P.v4_list, { restorePoint: { label: 'Create a System Restore point first (recommended)', ticked: true, note: NOTE } }), width: w, height: h });
    await p.open();
    await p.b('Apply 6 changes').waitFor();
    if (h < 540) await p.set(() => { document.getElementById('licBanner').hidden = false; document.getElementById('licBannerText').textContent = 'Trial - 8 days left.'; });
    assert.equal(await p.page.locator('#lsBody .ls-pin .ls-sum__hint').innerText(), NOTE);
    assert.equal(await p.page.locator('#lsRestore').isChecked(), true);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.page.screenshot({ path: path.join(SHOTS, 'restore-note-' + w + 'x' + h + '.png') }); }
    const at = () => p.set(() => {
      const m = document.getElementById('appMain').getBoundingClientRect();
      const b = document.querySelector('#lsBody .ls-pin').getBoundingClientRect();
      const g = document.querySelector('#lsBody [data-ls-key="apply"]').getBoundingClientRect();
      const n = document.querySelector('#lsBody .ls-pin .ls-sum__hint').getBoundingClientRect();
      const end = Math.min(m.bottom, window.innerHeight);
      return { over: Math.round(b.bottom - end), button: Math.round(g.bottom - end), right: Math.round(Math.max(g.right, n.right) - Math.min(m.right, window.innerWidth)), noteTop: Math.round(n.top - b.top), wide: document.documentElement.scrollWidth - window.innerWidth };
    });
    for (const where of ['top', 'end']) {
      if (where === 'end') { await p.set(() => { const el = document.getElementById('appMain'); el.scrollTop = el.scrollHeight; }); await p.page.waitForTimeout(80); }
      const a = await at();
      assert.ok(a.over <= 0, 'at the ' + where + ' the bar ends ' + a.over + ' px below the window');
      assert.ok(a.button <= 0, 'at the ' + where + ' the Apply button ends ' + a.button + ' px below the window');
      assert.ok(a.right <= 0, 'at the ' + where + ' the note or the button runs ' + a.right + ' px past the right edge');
      assert.ok(a.noteTop >= 0, 'the note is inside the bar');
      assert.ok(a.wide <= 0, 'nothing makes the page scroll sideways');
    }
    assert.deepEqual(p.bad, []);
  });
}

// ---------------------------------------------------------------------------
// The second round of reviews
// ---------------------------------------------------------------------------
const STOPPED_AFTER = over(P.v9_gave_up.reading || P.v9_gave_up, { which: 'after' });
for (const [tone, theme] of PRESETS) {
  it('contrast (' + tone + '): every orange button keeps its dark label, and the small chips on these screens are 4.5 to 1 or better', async (t) => {
    let got = [];
    const measure = async (p, sel, least) => { const m = await contrastOf(p.page, sel); assert.ok(m.length >= least, sel + ' is on screen (' + m.length + ')'); got = got.concat(m.map((x) => Object.assign({ sel }, x))); };
    // "Restart now" after a put back (in the row of buttons under the lists).
    let p = await boot(t, { theme, status: over(S_BACK, { backResult: P.v10_putBack.data }) });
    await p.open();
    await p.b('Restart now').waitFor();
    await measure(p, '#lsBody .btn--primary', 1);
    await measure(p, '#lsBody .scard__pill', 2);
    // "Restart now" on a reading that stopped (inside a "What you can do" row), and its badge.
    p = await boot(t, { theme, status: over(S_AFTER, { reading: STOPPED_AFTER }) });
    await p.open();
    await p.b('Restart now').waitFor();
    await measure(p, '#lsBody .btn--primary', 1);
    // The badges on a reading under way and on one that is kept.
    p = await boot(t, { theme, status: over(S_BEFORE, { reading: EV.settling.reading }) });
    await p.open();
    await p.b('Stop').waitFor();
    await measure(p, '#lsBody .repairs-state', 1);
    // The list: "Fair reading", "Check first", "To do", the scope tags, and Apply.
    p = await boot(t, { theme, status: S_CHANGES });
    await p.open();
    await p.page.locator('#lsApply').waitFor();
    await measure(p, '#lsBody .repairs-state', 1);
    await measure(p, '#lsBody .pv-chip--warn', 1);
    await measure(p, '#lsBody .scard__pill', 1);
    await measure(p, '#lsBody .db-tag', 1);
    await measure(p, '#lsBody .btn--primary', 1);
    // The orange button's label is the app's own for that button (black on the orange), never the page's text colour.
    const labels = await p.page.evaluate(() => {
      const ref = document.createElement('button');
      ref.className = 'btn btn--primary';
      document.body.appendChild(ref);
      const want = getComputedStyle(ref).color;
      ref.remove();
      return { want, text: getComputedStyle(document.body).color, got: [...document.querySelectorAll('#lsBody .btn--primary')].map((b) => getComputedStyle(b).color) };
    });
    assert.notEqual(labels.want, labels.text);
    assert.deepEqual(labels.got, labels.got.map(() => labels.want));
    // (Oaklands' own green with its black label is 4.11 everywhere in the app: that preset is not this tab's to change.)
    assert.deepEqual(got.filter((x) => x.ratio < 4.5 && !(tone === 'Oaklands' && x.sel === '#lsBody .btn--primary')), []);
  });
}

it('the result offers an after reading only where there is a before reading to compare it with', async (t) => {
  // Changes made with no before reading, then finished without figures.
  const NO_BEFORE = over(S_RESULT, { before: null, after: null, noAfter: true });
  let p = await boot(t, { status: NO_BEFORE, result: R_NONE });
  await p.open();
  await p.b('Put everything back').waitFor();
  assert.equal(await p.b('Take the after reading').count(), 0, 'it would only say "Restart first" and then show no figures');
  assert.equal(await p.b('Read again').count(), 0);
  // With a before reading and no after reading it is still offered.
  p = await boot(t, { status: over(S_RESULT, { after: null, noAfter: true }), result: R_NONE });
  await p.open();
  await p.b('Take the after reading').waitFor();
  // And with both, "Read again".
  p = await boot(t, { status: S_RESULT });
  await p.open();
  await p.b('Read again').waitFor();
});

it('nothing ticked: the line above the list, the restore point box and the note under the bar all say so', async (t) => {
  const p = await boot(t, { status: S_CHANGES });
  await p.open();
  await p.page.locator('#lsApply').waitFor();
  const summary = () => p.page.locator('#lsSummary').innerText();
  const foot = () => p.page.locator('#lsFoot').innerText();
  const suggested = await summary();
  has(suggested, /^\d+ of \d+ are ticked for you: /);
  const FOOT = await foot();
  has(FOOT, /^An undo record is saved on this PC before anything is changed/);
  assert.equal(await p.page.locator('#lsRestoreLab').isVisible(), true);
  // Untick all.
  await p.b('Untick all').click();
  assert.equal(await p.page.locator('#lsApply').innerText(), 'Go on without changes');
  has(await summary(), /^Nothing is ticked: nothing will be changed\. \d+ were ticked for you; \u201cTick the suggested ones\u201d brings them back\.$/);
  assert.equal(await p.page.locator('#lsRestoreLab').isVisible(), false, 'no restore point goes with "no changes"');
  assert.equal(await foot(), 'Nothing is ticked, so nothing is changed and no undo record or restore point is made. The after reading still shows what the rest of the work did.');
  // One ticked by hand: the line says it is the technician's own choice, and the bar is as it was.
  await p.page.locator('#lsBody input[data-ls-id]').first().check();
  has(await summary(), /^1 of \d+ is ticked, by your own choice: \d+ were ticked for you\.$/);
  assert.equal(await p.page.locator('#lsRestoreLab').isVisible(), true);
  assert.equal(await foot(), FOOT);
  // The suggested ones again: main's own words again.
  await p.b('Untick all').click();
  await p.b('Tick the suggested ones').click();
  assert.equal(await summary(), suggested);
  assert.equal(await foot(), FOOT);
  assert.deepEqual(p.bad, []);
  await p.clean();
});

it('nothing ticked and no before reading: the disabled Apply button has its reason beside it, and read out with it', async (t) => {
  // "Choose changes without a reading": the list with no before reading.
  const p = await boot(t, { status: S_BEFORE });
  await p.open();
  await p.b('Choose changes without a reading').click();
  await p.page.locator('#lsApply').waitFor();
  await p.b('Untick all').click();
  const go = p.page.locator('#lsApply');
  assert.equal(await go.innerText(), 'Apply 0 changes');
  assert.equal(await go.isDisabled(), true);
  assert.equal(await p.page.locator('#lsFoot').innerText(), 'Nothing is ticked, so there is nothing to apply. Tick a change above, or press \u201cTick the suggested ones\u201d.');
  assert.equal(await go.getAttribute('aria-describedby'), 'lsFoot');
  await p.b('Tick the suggested ones').click();
  assert.equal(await go.isDisabled(), false);
  assert.equal(await go.getAttribute('aria-describedby'), null);
});

it('a reading that has stopped trying is not "waiting for" quiet, and the minutes on the page are main\u2019s own', async (t) => {
  // As main now sends it: the quiet check is a plain "no" once the reading has stopped.
  const stopped = clone(STOPPED_AFTER);
  for (const c of stopped.checks) if (c.id === 'quiet') { c.state = 'bad'; c.text = 'Quiet for 60 seconds'; }
  let p = await boot(t, { status: over(S_AFTER, { reading: stopped }) });
  await p.open();
  await p.b('Restart now').waitFor();
  const words = await p.page.evaluate(() => [...document.querySelectorAll('#lsBody .ls-checks li')].map((li) => li.textContent));
  assert.ok(words.includes('No: Quiet for 60 seconds'), JSON.stringify(words));
  assert.equal(words.some((w) => /^Waiting for: /.test(w)), false);
  // A reading still trying, with a shorter limit than usual: the page says main's number, not "30".
  const quiet = over(UNFAIR, { which: 'before', head: 'Idle reading: before', line: 'No before reading yet: it would not be a fair one.', limitMin: 12 });
  p = await boot(t, { status: over(S_BEFORE, { reading: quiet }) });
  await p.open();
  await p.b('Open Windows Update').waitFor();
  has(await p.text(), /If it is still busy 12 minutes after sign-in, it stops and no figure is shown\./);
  // The after card likewise.
  p = await boot(t, { status: over(S_AFTER, { times: { settleMin: 4, readMin: 2, limitMin: 12 } }) });
  await p.open();
  await p.b('Take the after reading').waitFor();
  has(await p.text(), /opened within 12 minutes of the restart\. .* Then it waits until 4 minutes after sign-in, and reads for 2 minutes\./);
  // Without them (an older main) the usual minutes are said.
  p = await boot(t, { status: S_AFTER });
  await p.open();
  await p.b('Take the after reading').waitFor();
  has(await p.text(), /opened within 30 minutes of the restart\. .* Then it waits until 10 minutes after sign-in, and reads for 3 minutes\./);
});

it('put back where main did not get the count: the result says so and claims no numbers', async (t) => {
  const p = await boot(t, { status: over(S_RESULT, { back: { at: 1798540440000, back: 0, left: 0, open: false, unsure: true }, waiting: { restart: false, afterReading: false, putBack: null, restartCard: null } }), result: over(R_NONE, { putBack: null }) });
  await p.open();
  await p.b('Start again with a new before reading').waitFor();
  const text = await p.text();
  has(text, /Put back since: the undo record on this PC says so, but TM Toolset did not get the list of what went back\./);
  assert.doesNotMatch(text, /0 settings put back/);
});
