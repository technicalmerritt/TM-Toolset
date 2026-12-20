'use strict';

// Adversarial security and privacy tests for the Scam recovery wiring
// (src/main/scam-ipc.js, its report PDF, the Syncro gate it hands main.js,
// preload.js and the two renderer modules).
//
// The tests marked FAULT fail on the code as it was reviewed (feat/scam
// 195a5eb): each one proves a fault. The rest are guards that pass and should
// keep passing.
//
// No Electron and no PowerShell: the fake ipcMain, fake runner and fake
// BrowserWindow from helpers.js / below. Nothing here has run on Windows.
// Everything is synthetic (Sam Carter, Alex Rowan, DESKTOP-7Q2K, ticket 48213).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

const OTHER_SID = 'S-1-5-21-4444444444-5555555555-6666666666-1001';

// The same stick, now in another PC (or in WinPE on the same PC): a second
// scam-ipc over the same data folder, with that PC's name and accounts.
function onAnotherPc(t, extra) {
  const ipc = H.fakeIpc();
  const deps = Object.assign({}, t.deps, {
    hostname: () => 'LAPTOP-B9X1',
    readProfiles: async () => ({
      profiles: [{ sid: OTHER_SID, name: 'Alex Rowan', path: 'C:\\Users\\Alex Rowan', lastUseUtc: '2026-12-19T09:00:00Z' }],
      computer: { model: 'Other Desktop 15', serial: 'OTHER999', windows: 'Windows 10 Pro 22H2' },
    }),
  }, extra || {});
  const w = H.IPC.register(ipc, deps);
  const call = (ch, a) => ipc.handlers.get(ch)({ sender: H.fakeSender() }, a);
  return { ipc, w, call, deps };
}

// A BrowserWindow stand-in that records where the page to print was written.
function fakeBrowserWindow(seen) {
  return class FakeWin {
    constructor(opts) {
      seen.opts = opts;
      this.webContents = {
        session: { webRequest: { onBeforeRequest: (filter, fn) => { seen.filter = fn; } } },
        on: () => {},
        setWindowOpenHandler: () => {},
        printToPDF: async () => Buffer.from('%PDF-1.4 fake'),
      };
    }
    async loadFile(p) {
      seen.page = p;
      seen.pageText = fs.readFileSync(p, 'utf8');
    }
    destroy() {}
  };
}

// =============================================================================
// FAULT 1 (should): in WinPE the Syncro gate is open while a scam job is open.
// =============================================================================
// TM Rescue (WinPE) on the customer's own PC reports a different computer name
// (MINWINPC / MININT-...). mayPostForPc matches jobs by computer name, so the
// open job for DESKTOP-7Q2K is "another PC" and every Syncro write is allowed:
// rescue:upload (rescue/upload.js postComment, with the customer's asset
// serials) and every other tab go to Syncro while the scam job is open.
// scam-ipc is told isWinPE but never uses it for the gate.
test('FAULT: in WinPE, gateForPc refuses while any scam job on the stick is open', async () => {
  const t = H.setup();
  try {
    const r = await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '48213' });
    assert.equal(r.ok, true);
    assert.equal((await t.w.gateForPc()).code, 'scam-open', 'on the PC itself the gate is shut');
    const pe = onAnotherPc(t, { hostname: () => 'MINWINPC', isWinPE: true });
    const g = await pe.w.gateForPc();
    assert.notEqual(g, null, 'in WinPE the computer name is not the customer PC\'s, so an open scam job on the stick must keep Syncro posting shut');
    assert.equal(g.code, 'scam-open');
  } finally { t.cleanup(); }
});

// Guard (passes): on a genuinely different PC (not WinPE) the gate is open, as designed.
test('guard: on a different PC (not WinPE) another PC\'s open job does not shut Syncro', async () => {
  const t = H.setup();
  try {
    await t.call('scam:createJob', { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '48213' });
    const b = onAnotherPc(t);
    assert.equal(await b.w.gateForPc(), null);
  } finally { t.cleanup(); }
});

// =============================================================================
// FAULT 2 (must): a report for a job made on another PC is printed with THIS
// PC's model, serial number and Windows version.
// =============================================================================
// reportArgs -> computerOf() reads this PC's facts (profiles.ps1 / the last
// Issue Scan) whatever job is asked for. The screen offers "Carry on" for the
// newest open job on the stick whichever PC it was for (scam-ui.js
// checkResume), and a technician who prints the report back at the shop gets
// customer A's report with the shop PC's serial on page 1.
test('FAULT: the report for another PC\'s job never carries this PC\'s model or serial', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const b = onAnotherPc(t);
    const rd = await b.call('scam:reportData', { jobId, answers: {}, customerName: 'Sam Carter' });
    const text = JSON.stringify(rd);
    assert.ok(!text.includes('OTHER999'), 'customer A\'s report must not show the serial number of the PC it was printed on');
    assert.ok(!text.includes('Other Desktop 15'), 'nor that PC\'s model');
    assert.ok(!text.includes('Windows 10 Pro 22H2'), 'nor its Windows version');
  } finally { t.cleanup(); }
});

test('FAULT: the report PDF for another PC\'s job is not made with this PC\'s facts', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    let html = '';
    const b = onAnotherPc(t, { printToPdf: async (h) => { html = h; return Buffer.from('%PDF-1.4'); } });
    const r = await b.call('scam:reportPdf', { jobId, answers: {}, customerName: 'Sam Carter' });
    if (r.ok) {
      assert.ok(!html.includes('OTHER999'), 'the printed page 1 shows the wrong PC\'s serial number');
      assert.ok(!html.includes('Other Desktop 15'), 'the printed page 1 shows the wrong PC\'s model');
    }
  } finally { t.cleanup(); }
});

// =============================================================================
// FAULT 3 (should): any job on the stick, from any customer's PC, is given in
// full to the screen of whatever PC the stick is in.
// =============================================================================
// scam:results checks only the job id's shape. On customer B's PC it returns
// customer A's Windows account name, computer name, ticket number and every
// finding with file paths under A's profile. Nothing in main checks that the
// job is for this PC (job.computerName / pcKey against os.hostname()).
test('FAULT: scam:results does not hand another PC\'s job to this PC\'s screen', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const b = onAnotherPc(t);
    const r = await b.call('scam:results', { jobId });
    const text = JSON.stringify(r);
    assert.ok(!(r.ok && text.includes('Sam Carter')), 'customer A\'s account name and findings reach the screen on customer B\'s PC');
    assert.ok(!(r.ok && text.includes(H.PC)), 'customer A\'s computer name reaches the screen on customer B\'s PC');
  } finally { t.cleanup(); }
});

// =============================================================================
// FAULT 4 (should): the report page (customer name, findings) is written to
// the PC's own temp folder, not the stick.
// =============================================================================
// pdf.js writes tm-scam-<hex>.html to os.tmpdir() and scam-ipc never passes a
// tmpDir. It is deleted in `finally` and swept at the next start, but a crash,
// a kill or a pulled stick leaves the customer's name and findings on the PC
// (possibly the shop's bench PC, see FAULT 2). The brief: the PDF stays on the
// USB stick.
test('FAULT: reportPdf writes its temporary page on the stick, not in the PC\'s temp folder', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const seen = {};
    const ipc = H.fakeIpc();
    const deps = Object.assign({}, t.deps, { BrowserWindow: fakeBrowserWindow(seen) });
    delete deps.printToPdf;
    H.IPC.register(ipc, deps);
    const r = await ipc.handlers.get('scam:reportPdf')({ sender: H.fakeSender() }, { jobId, answers: {}, customerName: 'Sam Carter' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(seen.pageText.includes('Sam Carter'), 'the temporary page holds the customer\'s name');
    const page = path.resolve(seen.page);
    assert.ok(page.startsWith(path.resolve(t.dir) + path.sep), 'the page with the customer\'s name was written outside the stick: ' + path.dirname(page));
  } finally { t.cleanup(); }
});

// Guard (passes): the print window itself is locked down.
test('guard: the PDF window is sandboxed, scripts off, own partition, only the page and data: images load', async () => {
  const t = H.setup();
  try {
    const { jobId } = await H.jobWithScan(t);
    const seen = {};
    const ipc = H.fakeIpc();
    const deps = Object.assign({}, t.deps, { BrowserWindow: fakeBrowserWindow(seen) });
    delete deps.printToPdf;
    H.IPC.register(ipc, deps);
    const r = await ipc.handlers.get('scam:reportPdf')({ sender: H.fakeSender() }, { jobId, answers: {}, customerName: '<img src=x onerror=alert(1)>' });
    assert.equal(r.ok, true);
    const wp = seen.opts.webPreferences;
    assert.equal(wp.sandbox, true); assert.equal(wp.contextIsolation, true); assert.equal(wp.nodeIntegration, false); assert.equal(wp.javascript, false);
    assert.ok(!('preload' in wp));
    assert.ok(seen.pageText.startsWith(require(path.join(H.SRC, 'report', 'report-html.js')).PAGE_HEAD));
    assert.ok(/default-src 'none'/.test(seen.pageText));
    assert.ok(!seen.pageText.includes('<img src=x'), 'the customer name is escaped');
    let cancelled = null;
    seen.filter({ url: 'https://example.com/x.png' }, (o) => { cancelled = o.cancel; });
    assert.equal(cancelled, true);
    seen.filter({ url: 'file:///C:/Windows/win.ini' }, (o) => { cancelled = o.cancel; });
    assert.equal(cancelled, true);
  } finally { t.cleanup(); }
});

// =============================================================================
// FAULT 5 (nit): "Mark clean" and "Close job" are not held back while a check
// is running.
// =============================================================================
// fullScan / checkAgain / fixes use `exclusive`; markClean and closeJob do
// not. Marking clean mid-scan opens the Syncro gate for every tab until the
// scan finishes and (if it finds something) reopens the job.
test('FAULT (nit): scam:markClean is refused while a check is running', async () => {
  let release;
  const held = new Promise((res) => { release = res; });
  const eng = H.stubEngine({
    results: { ok: true, data: { job: { jobId: 'scam-20261220T104100Z-00000001', profileSid: H.SID } } },
    fullScan: async () => { await held; return { ok: true, data: {} }; },
  });
  const t = H.setup({ engine: eng });
  try {
    const jobId = 'scam-20261220T104100Z-00000001';
    const scan = t.call('scam:fullScan', { jobId, toolName: '', workPc: false });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.ok(eng.seen.includes('fullScan'), 'the scan is running');
    const m = await t.call('scam:markClean', { jobId, couldNotCheckAccepted: true, confirmed: true });
    release();
    await scan;
    assert.equal(m.code, 'busy', 'mark clean went through while a check was running');
    assert.ok(!eng.seen.includes('markClean'));
  } finally { release(); t.cleanup(); }
});

// =============================================================================
// Guards (pass): fixes cannot run while FIXES_ENABLED is false, by any route.
// =============================================================================
test('guard: no crafted actionId or channel reaches a fix or a put back while fixes are off', async () => {
  const eng = H.stubEngine();
  const t = H.setup({ engine: eng, askDestructive: async () => true });
  try {
    const jobId = 'scam-20261220T104100Z-00000001';
    const findingId = 'tool:supremo';
    const crafted = ['stop-process', 'STOP-PROCESS', ' stop-process', 'stop-process ', 'Stop-Process', '__proto__', 'constructor',
      'toString', 'leave\u0000', 'undo-leave ', 'remove-program', 'quarantine-file', 'disconnect-network', 'disable-account', 'put-back'];
    for (const actionId of crafted) {
      const r = await t.call('scam:runAction', { jobId, findingId, actionId, reason: 'x' });
      assert.equal(r.ok, false, actionId);
    }
    for (const a of [{ jobId, entrySeq: 1 }, { jobId, entrySeq: 1, reason: 'x' }, { jobId, entrySeq: '1' }, { jobId, entrySeq: 1, confirmed: true }]) {
      assert.equal((await t.call('scam:putBack', a)).ok, false);
    }
    // Extra keys a page might add do not turn anything on.
    const r = await t.call('scam:runAction', { jobId, findingId, actionId: 'stop-process', confirmed: true, fixesEnabled: true, flags: { FIXES_ENABLED: true } });
    assert.equal(r.code, 'fixes-off');
    assert.ok(!eng.seen.includes('putBack'));
    assert.ok(!eng.seen.includes('runAction'), 'the engine was asked to run something');
    assert.ok(!eng.seen.includes('prepareAction'), 'not even planned before the guard');
  } finally { t.cleanup(); }
});

test('guard: leave and undo-leave reach the engine as decisions only', async () => {
  const seen = [];
  const eng = H.stubEngine({ runAction: (req, o) => { seen.push({ req, o }); return { ok: true, data: {} }; } });
  const t = H.setup({ engine: eng });
  try {
    const jobId = 'scam-20261220T104100Z-00000001';
    assert.equal((await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'leave', reason: '   \u0001\u0002  ' })).ok, false, 'a reason of only spaces and control characters is not a reason');
    await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'leave', reason: 'Customer uses it for work' });
    await t.call('scam:runAction', { jobId, findingId: 'tool:supremo', actionId: 'undo-leave' });
    assert.equal(seen.length, 2);
    for (const s of seen) {
      assert.ok(['leave', 'undo-leave'].includes(s.req.actionId));
      assert.equal(s.o, undefined, 'a decision is never sent with confirmed: true');
      assert.deepEqual(Object.keys(s.req).sort(), s.req.reason ? ['actionId', 'findingId', 'jobId', 'reason'] : ['actionId', 'findingId', 'jobId']);
    }
  } finally { t.cleanup(); }
});

test('guard: release-flags is frozen and false; main.js passes no flags override', () => {
  const flags = require(path.join(H.SRC, 'release-flags.js'));
  assert.equal(flags.FIXES_ENABLED, false);
  assert.ok(Object.isFrozen(flags));
  const main = fs.readFileSync(path.join(H.MAIN, 'main.js'), 'utf8');
  const reg = main.slice(main.indexOf("require('./scam-ipc').register("), main.indexOf("require('./scam-ipc').register(") + 600);
  assert.ok(!/\bflags\b/.test(reg.split('});')[0]), 'main.js must not pass deps.flags');
});

// =============================================================================
// Guards (pass): the page cannot name a path, PID, SID or program for main to act on.
// =============================================================================
test('guard: a SID or path the page makes up is never scanned', async () => {
  const seen = [];
  const eng = H.stubEngine({ quickCheck: (req) => { seen.push(req); return { ok: true, data: {} }; } });
  const t = H.setup({ engine: eng });
  try {
    for (const profileKey of [OTHER_SID, 'S-1-5-18', 'C:\\Windows', '..\\..\\x']) {
      const r = await t.call('scam:quickCheck', { profileKey, toolName: '' });
      assert.equal(r.ok, false, profileKey);
    }
    for (const profileKey of [OTHER_SID]) {
      const r = await t.call('scam:createJob', { profileKey, sinceUtc: H.SINCE });
      assert.equal(r.ok, false);
    }
    await t.call('scam:quickCheck', { profileKey: H.SID, toolName: '', profilePath: 'C:\\Windows\\System32' });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].profilePath, H.PROFILE, 'the path comes from main\'s own list, never from the page');
  } finally { t.cleanup(); }
});

// =============================================================================
// Guards (pass): renderer and page source keep the CSP rules.
// =============================================================================
test('guard: the scam renderer modules never insert markup and set no inline styles or handlers', () => {
  for (const f of ['scam-ui.js', 'scam-library-ui.js']) {
    const src = fs.readFileSync(path.join(H.ROOT, 'src', 'renderer', f), 'utf8');
    assert.ok(!/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), f + ': markup insertion');
    assert.ok(!/setAttribute\(\s*['"](style|on[a-z]+|href|src)['"]/.test(src), f + ': inline style, handler or URL attribute');
    assert.ok(!/\bwindow\.syncro\b|\btmSyncroPost\b/.test(src), f + ': the scam screen must not post to Syncro except through scam:sendNote');
  }
  const html = fs.readFileSync(path.join(H.ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  const a = html.indexOf('SCAM RECOVERY');
  assert.ok(a > 0);
  const panel = html.slice(a, html.indexOf('</section>', html.indexOf('scamLibRoot')));
  assert.ok(!/\sstyle\s*=|\son[a-z]+\s*=|javascript:/i.test(panel), 'inline style or handler in the Scam recovery panel');
  assert.ok(/default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:/.test(html), 'the CSP is unchanged');
});

test('guard: every preload invoke channel has exactly one ipcMain.handle (comments ignored)', () => {
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  const pre = strip(fs.readFileSync(path.join(H.MAIN, 'preload.js'), 'utf8'));
  const inv = new Set([...pre.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((m) => m[1]));
  const counts = {};
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.js') && path.basename(p) !== 'preload.js') {
        for (const m of strip(fs.readFileSync(p, 'utf8')).matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) counts[m[1]] = (counts[m[1]] || 0) + 1;
      }
    }
  };
  walk(H.MAIN);
  const bad = [...inv].filter((c) => counts[c] !== 1).map((c) => c + ' x' + (counts[c] || 0));
  assert.deepEqual(bad, []);
  // 36, not 35: scam:saveAnswers was added for wiring review M2 (the set-up answers kept with the job).
  assert.equal([...inv].filter((c) => /^scam(Lib|Cases)?:/.test(c)).length, 36);
});
