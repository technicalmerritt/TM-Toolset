'use strict';

// Issue Scanner, collector side: the parts that are plain JavaScript.
//
//   - a scan is refused in TM Rescue (Windows PE) before any PowerShell starts,
//     for every route, and leaves the last result alone
//   - the scan's overall time limit
//   - the two IPC handlers in main.js (scan:run, scan:surface)
//   - the wording the scan page shows for an incomplete scan and for the
//     file-system check
//
// Nothing here starts PowerShell or touches Windows. The handlers are read
// from main.js as text and run against fakes, so Electron is not needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const SCAN_JS = path.join(ROOT, 'src', 'main', 'scanner', 'scan.js');
const MAIN_JS = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
const PRELOAD_JS = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.js'), 'utf8');
const SCANNER_UI = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'scanner.js'), 'utf8');
const COMPARE_UI = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'scan-compare-ui.js'), 'utf8');

const WINPE_ERROR = 'The Issue Scanner cannot run from TM Rescue.';
const WINPE_DETAIL = 'It checks the Windows that TM Toolset is running in, and here that is the rescue system, not the customer\'s Windows. '
  + 'Nothing was scanned. Start this PC in its own Windows and run the scan there. '
  + 'If it will not start, fit its drive to a bench PC and use Boot repair, Check this Windows.';
const REFUSED = { ok: false, cancelled: false, code: 'winpe', error: WINPE_ERROR, detail: WINPE_DETAIL };

// What Windows PE looks like to the app: Windows, running from X:, with wpeinit.exe there.
const WINPE = { platform: 'win32', env: { SystemDrive: 'X:' }, exists: (p) => /^X:\\Windows\\System32\\wpeinit\.exe$/i.test(String(p)) };
const BENCH = { platform: 'win32', env: { SystemDrive: 'C:' }, exists: () => false };

// scan.js loaded on its own with its three neighbours replaced by fakes.
function loadScan(fakes) {
  const want = {
    [require.resolve(path.join(ROOT, 'src', 'main', 'ps-runner.js'))]: fakes.runner,
    [require.resolve(path.join(ROOT, 'src', 'main', 'scanner', 'rules.js'))]: fakes.rules,
    [require.resolve(path.join(ROOT, 'src', 'main', 'bootrepair', 'rules.js'))]: fakes.boot,
  };
  const saved = {};
  for (const id of Object.keys(want)) {
    saved[id] = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports: want[id], children: [], paths: [] };
  }
  delete require.cache[require.resolve(SCAN_JS)];
  try { return require(SCAN_JS); }
  finally {
    delete require.cache[require.resolve(SCAN_JS)];
    for (const id of Object.keys(want)) { if (saved[id]) require.cache[id] = saved[id]; else delete require.cache[id]; }
  }
}

test('winpeRefusal: null on a bench PC, on Linux, and with nothing given', () => {
  const scan = require(SCAN_JS);
  assert.equal(scan.winpeRefusal(BENCH), null);
  assert.equal(scan.winpeRefusal({ platform: 'linux', env: { SystemDrive: 'X:' }, exists: () => true }), null);
  assert.equal(scan.winpeRefusal({ platform: 'win32', env: { SystemDrive: 'X:' }, exists: () => false }), null);
  // The defaults are this process, which is not Windows PE.
  assert.equal(scan.winpeRefusal(), null);
});

test('winpeRefusal: in Windows PE it gives the exact refusal of the contract', () => {
  const scan = require(SCAN_JS);
  assert.deepEqual(scan.winpeRefusal(WINPE), REFUSED);
  assert.equal(scan.WINPE_ERROR, WINPE_ERROR);
  assert.equal(scan.WINPE_DETAIL, WINPE_DETAIL);
});

test('winpeRefusal uses the same detection as main (bootrepair/rules isWinPE), not a copy', () => {
  const src = fs.readFileSync(SCAN_JS, 'utf8');
  assert.match(src, /require\('\.\.\/bootrepair\/rules'\)/);
  assert.match(src, /\.isWinPE\(platform, env, exists\)/);
  const calls = [];
  const scan = loadScan({ runner: {}, rules: {}, boot: { isWinPE: (...a) => { calls.push(a); return true; } } });
  const exists = () => false;
  assert.deepEqual(scan.winpeRefusal({ platform: 'p', env: { a: 1 }, exists }), REFUSED);
  assert.deepEqual(calls, [['p', { a: 1 }, exists]]);
});

test('winpeRefusal: a detection that throws does not refuse or crash the scan', () => {
  const scan = loadScan({ runner: {}, rules: {}, boot: { isWinPE: () => { throw new Error('boom'); } } });
  assert.equal(scan.winpeRefusal(), null);
});

test('the refusal text is plain: what went wrong, what to do, no technical words', () => {
  const text = WINPE_ERROR + ' ' + WINPE_DETAIL;
  assert.doesNotMatch(text, /WinPE|PowerShell|wpeinit|X:/);
  assert.match(text, /Nothing was scanned\./);
  assert.match(text, /Start this PC in its own Windows/);
  // Check this Windows is a bench-only tool, so the text must not send the
  // technician to it from inside TM Rescue.
  assert.match(text, /fit its drive to a bench PC and use Boot repair, Check this Windows\.$/);
});

test('runScan in TM Rescue: refused before PowerShell starts, with code winpe', async () => {
  let started = 0;
  const scan = loadScan({
    runner: { runPowerShellScript: async () => { started++; return {}; }, killTree: () => {} },
    rules: { evaluate: () => ({ findings: [] }) },
    boot: { isWinPE: () => true },
  });
  const steps = [];
  await assert.rejects(() => scan.runScan((m) => steps.push(m)), (e) => {
    assert.equal(e.message, WINPE_ERROR);
    assert.equal(e.detail, WINPE_DETAIL);
    assert.equal(e.code, 'winpe');
    assert.notEqual(e.cancelled, true);
    return true;
  });
  assert.equal(started, 0, 'the collector must not be started');
  assert.deepEqual(steps, [], 'no progress is reported for a refused scan');
  assert.equal(scan.getLastResult(), null);
});

test('a refused scan leaves the last result exactly as it was', async () => {
  let rescue = false;
  let started = 0;
  const scan = loadScan({
    runner: { runPowerShellScript: async () => { started++; return { generatedAt: '2026-12-21T10:00:00.000Z', system: {} }; }, killTree: () => {} },
    rules: { evaluate: () => ({ findings: [{ title: 'x' }], counts: {}, score: 90, summary: 's' }) },
    boot: { isWinPE: () => rescue },
  });
  const first = await scan.runScan(() => {});
  assert.equal(started, 1);
  assert.equal(scan.getLastResult(), first);
  rescue = true;
  await assert.rejects(() => scan.runScan(() => {}), (e) => e.code === 'winpe');
  assert.equal(started, 1);
  assert.equal(scan.getLastResult(), first, 'the earlier result is still there, untouched');
});

test('runScan gives the collector 210 seconds and still reports other failures as before', async () => {
  const seen = [];
  const scan = loadScan({
    runner: { runPowerShellScript: async (o) => { seen.push(o); throw new Error('Timed out after 210s.'); }, killTree: () => {} },
    rules: { evaluate: () => ({}) },
    boot: { isWinPE: () => false },
  });
  assert.equal(scan.SCAN_TIMEOUT_MS, 210000);
  await assert.rejects(() => scan.runScan(() => {}), (e) => {
    assert.equal(e.message, 'The scanner could not collect system data.');
    assert.equal(e.detail, 'Timed out after 210s.');
    assert.equal(e.code, undefined);
    return true;
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].timeoutMs, 210000);
  assert.match(String(seen[0].scriptPath), /collect\.ps1$/);
});

// ---------------------------------------------------------------------------
// The two handlers in main.js, run as text against fakes
// ---------------------------------------------------------------------------
function handlerSource(channel) {
  const start = MAIN_JS.indexOf('ipcMain.handle(\'' + channel + '\'');
  assert.ok(start >= 0, 'no handler for ' + channel);
  // To the end of this statement: the first "\n  });" after the start.
  const end = MAIN_JS.indexOf('\n  });', start);
  assert.ok(end > start, 'could not find the end of the ' + channel + ' handler');
  return MAIN_JS.slice(start, end + 6);
}
function loadHandler(channel, world) {
  let fn = null;
  const sandbox = Object.assign({
    ipcMain: { handle: (name, f) => { assert.equal(name, channel); fn = f; } },
    mainWindow: { isDestroyed: () => false, webContents: { send: () => {} } },
    path, __dirname: path.join(ROOT, 'src', 'main'),
  }, world);
  vm.runInNewContext(handlerSource(channel), sandbox);
  assert.equal(typeof fn, 'function');
  return fn;
}
const plain = (v) => JSON.parse(JSON.stringify(v));

// Every .js file of the main process, as one text (handlers live in main.js and in *-ipc.js files).
function mainProcessSource() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.js') && e.name !== 'preload.js') out.push(fs.readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'src', 'main'));
  return out.join('\n');
}

test('every channel preload.js invokes has exactly one ipcMain.handle, the scan channels included', () => {
  const all = mainProcessSource();
  const channels = [...new Set([...PRELOAD_JS.matchAll(/ipcRenderer\.invoke\('([A-Za-z0-9:_-]+)'/g)].map((m) => m[1]))];
  assert.ok(channels.includes('scan:run') && channels.includes('scan:surface'), 'preload still exposes scan:run and scan:surface');
  const wrong = [];
  for (const c of channels) {
    const n = all.split('ipcMain.handle(\'' + c + '\'').length - 1;
    if (n !== 1) wrong.push(c + ' has ' + n);
  }
  assert.deepEqual(wrong, []);
  // The two this work touched are in main.js itself.
  for (const c of ['scan:run', 'scan:surface']) assert.equal(MAIN_JS.split('ipcMain.handle(\'' + c + '\'').length - 1, 1);
});

test('main.js: neither handler reads IS_WINPE (an older suite runs them on their own)', () => {
  assert.doesNotMatch(handlerSource('scan:run'), /IS_WINPE/);
  assert.doesNotMatch(handlerSource('scan:surface'), /IS_WINPE/);
});

test('scan:run hands a refused scan back exactly as the contract says', async () => {
  const err = Object.assign(new Error(WINPE_ERROR), { detail: WINPE_DETAIL, code: 'winpe' });
  const run = loadHandler('scan:run', { scanner: { runScan: async () => { throw err; } } });
  assert.deepEqual(plain(await run()), REFUSED);
});

test('scan:run: other failures carry an empty code; a cancelled scan and a good scan are unchanged', async () => {
  let run = loadHandler('scan:run', { scanner: { runScan: async () => { throw Object.assign(new Error('The scanner could not collect system data.'), { detail: 'why' }); } } });
  assert.deepEqual(plain(await run()), { ok: false, cancelled: false, code: '', error: 'The scanner could not collect system data.', detail: 'why' });
  run = loadHandler('scan:run', { scanner: { runScan: async () => { throw Object.assign(new Error('Scan cancelled.'), { cancelled: true }); } } });
  assert.deepEqual(plain(await run()), { ok: false, cancelled: true, code: '', error: 'Scan cancelled.', detail: '' });
  run = loadHandler('scan:run', { scanner: { runScan: async () => ({ score: 80 }) } });
  assert.deepEqual(plain(await run()), { ok: true, result: { score: 80 } });
});

test('scan:surface in TM Rescue: refused before PowerShell starts, one line of text', async () => {
  let started = 0;
  const run = loadHandler('scan:surface', {
    scanner: { winpeRefusal: () => REFUSED },
    runPowerShellScript: async () => { started++; return {}; },
  });
  assert.deepEqual(plain(await run()), { ok: false, code: 'winpe', error: WINPE_ERROR + ' ' + WINPE_DETAIL });
  assert.equal(started, 0);
});

test('scan:surface on a bench PC: runs surface.ps1 as before', async () => {
  const seen = [];
  const run = loadHandler('scan:surface', {
    scanner: { winpeRefusal: () => null },
    runPowerShellScript: async (o) => { seen.push(o); return { volumes: [] }; },
  });
  assert.deepEqual(plain(await run()), { ok: true, data: { volumes: [] } });
  assert.equal(seen.length, 1);
  assert.match(String(seen[0].scriptPath), /scanner[\\/]surface\.ps1$/);
  assert.equal(seen[0].timeoutMs, 1800000);
});

// ---------------------------------------------------------------------------
// The scan page (text only: no new elements)
// ---------------------------------------------------------------------------
test('scan page: the refusal reaches the screen through the existing error path, as text', () => {
  assert.match(SCANNER_UI, /showError\(res \? res\.error : 'Unknown error', res \? res\.detail : '', !!res && res\.code === 'winpe'\)/);
  assert.match(SCANNER_UI, /els\.errorMsg\.textContent = message/);
  assert.match(SCANNER_UI, /els\.errorDetail\.textContent = /);
  assert.match(SCANNER_UI, /surfaceError\(res \? res\.error : /);
});

test('scan page: nothing from a scan is written as HTML', () => {
  for (const [name, src] of [['scanner.js', SCANNER_UI], ['scan-compare-ui.js', COMPARE_UI]]) {
    const bad = src.split('\n').filter((l) => /\.innerHTML\s*=/.test(l) && !/\.innerHTML = '';/.test(l));
    assert.deepEqual(bad, [], name + ' sets innerHTML to something other than empty');
    assert.doesNotMatch(src, /insertAdjacentHTML|outerHTML\s*=|document\.write/);
  }
});

test('scan page: an empty list never says the PC is healthy, and an incomplete scan says so', () => {
  assert.doesNotMatch(SCANNER_UI, /looks healthy/);
  assert.match(SCANNER_UI, /This scan is incomplete: some checks could not be run/);
  assert.match(SCANNER_UI, /No issues were found by the checks in this scan\./);
});

// The functions are lifted out of the page script and run on their own.
function lift(src, name) {
  const start = src.indexOf('  function ' + name + '(');
  assert.ok(start >= 0, 'no function ' + name);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end + 4);
}

test('scan page: notRunCount is 0 for a complete scan and never 0 for an incomplete one', () => {
  const notRunCount = vm.runInNewContext('(function () {' + lift(SCANNER_UI, 'notRunCount') + ' return notRunCount; })()');
  assert.equal(notRunCount(null), 0);
  assert.equal(notRunCount({}), 0);
  assert.equal(notRunCount({ incomplete: false, notChecked: [{ check: 'battery' }] }), 0);
  assert.equal(notRunCount({ incomplete: true, notChecked: [{}, {}, {}] }), 3);
  assert.equal(notRunCount({ incomplete: true }), 1);
  assert.equal(notRunCount({ incomplete: true, notChecked: 'x' }), 1);
});

test('scan page: the guided-job note for an incomplete scan passes the job note rule', () => {
  // jobs-data.js keeps a note only when every word is a small number or a known word.
  const data = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'jobs-data.js'), 'utf8');
  const words = new Set(/const NOTE_WORDS = new Set\(\(([\s\S]*?)\)\.split/.exec(data)[1].replace(/['+\n]/g, ' ').split(/\s+/).filter(Boolean));
  assert.match(SCANNER_UI, /job\.text = gaps \+ \(gaps === 1 \? ' check' : ' checks'\) \+ ' could not run'; job\.kind = 'warn';/);
  for (const note of ['1 check could not run', '14 checks could not run']) {
    for (const w of note.split(' ')) assert.ok(/^\d{1,4}$/.test(w) || words.has(w), 'the job note rule would drop "' + w + '"');
    assert.ok(note.length <= 48);
  }
});

function fakeDom() {
  const made = [];
  const el = (tag) => {
    const n = { tag, children: [], style: {}, className: '', textContent: '', append(...k) { this.children.push(...k); }, appendChild(k) { this.children.push(k); return k; }, setAttribute() {}, replaceChildren() { this.children = []; } };
    made.push(n);
    return n;
  };
  return { made, document: { createElement: el } };
}

test('file-system check: drives left out as external are named when nothing else was checked', () => {
  const dom = fakeDom();
  const out = dom.document.createElement('div');
  const src = '(function () { const els = { surfaceResults: out };' + lift(SCANNER_UI, 'surfaceError') + lift(SCANNER_UI, 'renderSurface') + ' return renderSurface; })()';
  const renderSurface = vm.runInNewContext(src, { out, document: dom.document });
  const text = () => out.children.map((c) => c.textContent || c.children.map((k) => k.textContent).join('')).join('\n');

  out.children = []; renderSurface({ isAdmin: true, volumes: [], skippedExternal: ['E:', 'F:'] });
  assert.match(text(), /No fixed volumes on this PC's own drives were found to check\. External drives are not checked here \(E:, F:\)\. To check one, run chkdsk E: \/scan from an administrator Command Prompt\./);

  out.children = []; renderSurface({ isAdmin: true, volumes: [], skippedExternal: [] });
  assert.equal(text(), 'No fixed volumes were found to check.');

  // An old answer with no skippedExternal, and one volume as a bare object.
  out.children = []; renderSurface({ isAdmin: true, volumes: { drive: 'C:', label: 'Windows', result: 'NoErrorsFound' } });
  assert.match(text(), /C: \(Windows\) \u2014 NoErrorsFound/);

  // "Unknown" is shown as what it is: not checked. Never as a clean result.
  out.children = []; renderSurface({ isAdmin: true, volumes: [{ drive: 'D:', label: '', result: 'Unknown' }], skippedExternal: [] });
  assert.match(text(), /D: \u2014 could not be checked\./);
  assert.doesNotMatch(text(), /Unknown/);
  assert.match(out.children[0].children[0].className, /sev--warning/);

  // Only real drive letters are shown from skippedExternal.
  out.children = []; renderSurface({ isAdmin: true, volumes: [], skippedExternal: ['<b>', 'E:'] });
  assert.match(text(), /\(E:\)/);
  assert.doesNotMatch(text(), /<b>/);
});

test('compare panel: an incomplete second scan is never shown as an all-clear', () => {
  const run = (incomplete, now) => {
    const dom = fakeDom();
    const box = dom.document.createElement('div');
    box.isConnected = true; box.hidden = true;
    const win = { tmScanSigns: incomplete === undefined ? undefined : { incomplete: () => incomplete }, addEventListener() {} };
    const doc = { createElement: dom.document.createElement, getElementById: () => box };
    vm.runInNewContext(COMPARE_UI, { window: win, document: doc, Date, Number, Object, String });
    win.tmScanCompare.show({ first: { cats: { Security: 2 }, at: 1 }, now: { cats: now, at: 2 } });
    const verdict = box.children.find((c) => /bios-verdict/.test(c.className));
    return { cls: verdict.className, text: verdict.children.map((c) => c.textContent).join(' | ') };
  };
  let r = run(false, {});
  assert.match(r.cls, /bios-verdict--good/);
  assert.match(r.text, /^Nothing is left from the first scan \| The second scan found no/);
  r = run(undefined, {});
  assert.match(r.cls, /bios-verdict--good/, 'an older scan page without the flag behaves as before');
  r = run(true, {});
  assert.match(r.cls, /bios-verdict--warn/);
  assert.doesNotMatch(r.cls, /bios-verdict--good/);
  assert.match(r.text, /^No problems found, but this scan is incomplete \| Some checks could not be run this time, so this is not an all-clear\./);
  assert.doesNotMatch(r.text, /Nothing is left/);
  r = run(true, { Security: 1 });
  assert.match(r.cls, /bios-verdict--warn/);
  assert.match(r.text, /^1 problem is still there \| .*Some checks could not be run this time; they are listed below too\.$/);
});
