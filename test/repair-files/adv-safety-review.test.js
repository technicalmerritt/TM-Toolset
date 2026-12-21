'use strict';

// Adversarial review of Repair Windows files, lens: safety of the customer's
// disk and privacy. Each test here FAILS on the code as reviewed (feat/repair-files
// at c393d12) and proves one fault; it should pass once the fault is fixed.
// TEST CODE, never shipped. All data is made up. NOTHING HERE HAS RUN ON WINDOWS.
//
// Run: node --test test/repair-files/adv-safety-review.test.js
// (the engine case needs pwsh 7: TM_TEST_PWSH=<path to pwsh>)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const F = require('./main-fixtures.js');

const { rules, world, deferred, sleep, filesResult, record } = F;

async function ready(opts) {
  const w = world(opts);
  const c = await w.checkNow();
  assert.ok(c.ok, JSON.stringify(c));
  return { w, id: c.data.checkId };
}

// ---------------------------------------------------------------------------
// 1. Stop pressed after main's dialog said yes, but before the engine started
//    (main is re-reading the installer library), is answered { idle: true } and
//    dropped. The page shows nothing (stopFiles' last branch restores the button)
//    and the repair goes on to change the customer's disk.
// ---------------------------------------------------------------------------
test('adv 1: a Stop pressed between main\'s dialog and the engine starting is not lost', async () => {
  let hold = null;
  let held = null;
  let reached = null;
  const lib = F.library();
  const { w, id } = await ready({
    deps: {
      libraryEntries: async () => {
        if (hold) { const h = hold; hold = null; reached.resolve(); await h.promise; }
        return F.clone(lib);
      },
    },
  });
  // Hold main's second library look-up (the one after the dialog).
  w.onDialog = async () => { hold = deferred(); held = hold; reached = deferred(); };
  let sawCancelAtStart = null;
  w.files = async (args) => {
    const cf = args.scriptArgs[args.scriptArgs.indexOf('-CancelFile') + 1];
    sawCancelAtStart = fs.existsSync(cf);
    return filesResult();
  };
  const run = w.repair(id);
  await sleep(20);
  await reached.promise;               // main is past its dialog, the engine has not started
  const stop = await w.cancel();       // the technician presses Stop ("You can still stop. Nothing has been changed yet.")
  held.resolve();                      // release the held look-up
  await sleep(5);
  const r = await run;
  const ran = w.filesCalls().length === 1;
  w.done();
  assert.ok(stop.ok);
  assert.ok(!(stop.data && stop.data.idle === true && ran && sawCancelAtStart !== true),
    'Stop answered ' + JSON.stringify(stop.data) + ', yet the engine still ran (cancel file present at start: ' + sawCancelAtStart + ') and the result was ' + (r.ok ? 'a result card (the disk was changed)' : r.code));
});

// ---------------------------------------------------------------------------
// 2. The engine ends without an answer while DISM is running, and main did NOT
//    end the process tree itself (not its own time limit: PowerShell crashed or
//    was ended on its own). dism.exe was started by the engine with Start-Process
//    and is not part of anything main ended, so it may still be writing to the
//    customer's disk. Main's finally still dismounts the ISO DISM is reading from
//    and runs -Mode checktidy, which deletes DISM's scratch folder, and then
//    frees Boot repair, so a new check or repair can start on the same disk (the
//    engine mutex is abandoned, and Enter-CheckMutex treats abandoned as got).
//    Design 4.5 says nothing may be dismounted or deleted while a tool may still
//    be writing to the customer's disk from it.
// ---------------------------------------------------------------------------
test('adv 2: an engine that vanished mid-DISM (not killed by main) does not get its ISO and scratch folder taken away under DISM', async () => {
  const { w, id } = await ready();
  w.files = async (args) => {
    args.onProgress('iso: Opening the Windows ISO');
    args.onProgress('#iso-mounted');
    args.onProgress('#writing');
    args.onProgress('dism: Mending the store of Windows parts');
    w.now += 10 * 60 * 1000;
    // ps-runner's error when PowerShell exits with no JSON (not "Timed out": main ended nothing)
    throw new Error('No data returned (exit code -1073741819; last step: dism: Still working: 10 min).');
  };
  const tidyBefore = w.tidies();
  const r = await w.repair(id);
  const dismounts = w.dismounts.slice();
  const tidies = w.tidies() - tidyBefore;
  w.done();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(dismounts, [], 'main dismounted the ISO while dism.exe may still be using it: ' + JSON.stringify(dismounts));
  assert.equal(tidies, 0, 'main ran -Mode checktidy (deletes tm-winfiles-* scratch) while dism.exe may still be running from it');
});

// ---------------------------------------------------------------------------
// 3. The engine's re-check between DISM and SFC fails (the drive was swapped or
//    disconnected, BitLocker locked, a CIM read timed out): code 'changed' (or
//    bitlocker-busy ...), DISM finished cleanly, SFC skipped. The card's SFC row
//    gives a false reason ("because of how the first step ended": DISM ended
//    fine) and nothing on the card says the drive check failed.
// ---------------------------------------------------------------------------
test('adv 3: when the drive check between DISM and SFC fails, the card does not blame DISM for SFC not running', () => {
  for (const code of ['changed', 'bitlocker-busy']) {
    const clean = rules.cleanFilesResult(filesResult({
      ok: false, code, stage: 'dism',
      dism: { ran: true, exit: '00000000', outcome: 'clean', found: 0, fixed: 0, mins: 25 },
      sfc: { ran: false, exit: '', outcome: 'not-run', cannot: -1, repaired: -1, mins: 0 },
      tail: { dism: '', sfc: '' },
    }));
    const pub = rules.publicFiles(clean, record(), {});
    const sfc = pub.card.rows[1];
    const all = JSON.stringify(pub.card) + JSON.stringify(pub.noteLines);
    assert.doesNotMatch(sfc.text, /because of how the first step ended/,
      code + ': DISM row says "' + pub.card.rows[0].text + '" yet SFC row says "' + sfc.text + '"');
    assert.match(all, /drive|disk was (swapped|disconnected|changed)|no longer the same|BitLocker/i,
      code + ': nothing on the card or note says why SFC was skipped: ' + all);
  }
});

// ---------------------------------------------------------------------------
// 4. "Show what Windows said": the path scrubber stops at the first space, so
//    the rest of a path with a space in it (a user folder name) reaches the page.
// ---------------------------------------------------------------------------
test('adv 4 (nit): a path with a space in it is taken out of the tools\' words whole', () => {
  const t = rules.cleanFilesResult(filesResult({ tail: { dism: 'Error: 2\nThe file C:\\Users\\Jane Smith\\AppData\\Local\\Temp\\x.log could not be opened.', sfc: '' } })).tail.dism;
  const shown = rules.publicFiles(rules.cleanFilesResult(filesResult({ tail: { dism: t, sfc: '' } })), record(), {}).tail.dism;
  assert.doesNotMatch(shown, /Smith|AppData/, 'shown on screen: ' + JSON.stringify(shown));
});

// ---------------------------------------------------------------------------
// 5. Engine: DISM's counts can come from an old block in the customer's CBS.log
//    (ps/cases-adv-safety-review.ps1, stubbed world, pwsh 7).
// ---------------------------------------------------------------------------
function findPwsh() {
  const tries = [];
  if (process.env.TM_TEST_PWSH) tries.push(process.env.TM_TEST_PWSH);
  tries.push('pwsh');
  for (const exe of tries) {
    try {
      const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 60000 });
      if (r.status === 0 && Number(String(r.stdout).trim()) >= 7) return exe;
    } catch (_) { /* not there */ }
  }
  return null;
}
const PWSH = findPwsh();
test('adv 5: engine cases (pwsh 7, stubbed)', { skip: PWSH ? false : 'pwsh 7 not found: set TM_TEST_PWSH' }, () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-rwf-adv-'));
  let results = null; let r;
  try {
    r = spawnSync(PWSH, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'ps', 'harness.ps1'),
      '-Engine', path.join(F.ROOT, 'src', 'main', 'bootrepair', 'bootrepair.ps1'), '-Work', work, '-Cases', 'cases-adv-safety-review.ps1'], {
      encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024,
      env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: process.env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT || '1' }),
    });
    const lines = String(r.stdout || '').trim().split(/\r?\n/);
    try { results = JSON.parse(lines[lines.length - 1]); } catch (_) { results = null; }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  assert.ok(Array.isArray(results), 'no JSON from the harness: ' + String(r && r.stderr).slice(-1500));
  const bad = results.filter((c) => c.ok !== true);
  assert.deepEqual(bad.map((c) => c.name + ': ' + c.info), []);
});
