'use strict';

// Scam recovery: ADVERSARIAL stub cases for the three PowerShell collectors
// (collect-quick.ps1, collect-remote.ps1, collect-new.ps1). Written by the
// review, not by the builders. Loaded by test/scam/ps-adversarial.test.js.
//
// Each ADV case states the behaviour the contract asks for (CR-01: a check
// that could not look properly must never read as "nothing found"; stdout is
// one JSON object and nothing else; the chosen account's folders, not the
// administrator's). At the time of the review every ADV case FAILED against
// the collectors as built. All nine defects have since been fixed, so OPEN
// below is empty and every ADV case runs as an ordinary test that guards its
// fix. A defect found later can be parked there again: a case whose id is in
// OPEN is registered as a `todo` (node:test runs it and reports it, but a
// failure does not fail the run) unless TM_ADV_STRICT=1 is set.
//
// The CONTROL cases are ordinary tests. They show that each setup does what
// it says on a collector that handles it, so an ADV failure is the
// collector's doing and not the harness's.
//
// WHAT A RESULT HERE DOES NOT SHOW. Same limits as the builders' own stubbed
// runs: PowerShell 7 against a fake Windows (their stubs and fixtures,
// unchanged, plus one small file from ./setups per case). Nothing here has
// run on Windows or on Windows PowerShell 5.1.
//
// Everything in the fixtures and setups is synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const S = require(path.join(ROOT, 'src', 'main', 'scam', 'schema.js'));
const HARNESS = path.join(__dirname, 'harness.ps1');
const COLLECTORS = {
  quick: { script: path.join(ROOT, 'src', 'main', 'scam', 'collect-quick.ps1'), family: 'ps', sinceUtc: '2026-12-09T13:30:00Z' },
  remote: { script: path.join(ROOT, 'src', 'main', 'scam', 'collect-remote.ps1'), family: 'ps', sinceUtc: '2026-12-09T13:30:00Z' },
  new: { script: path.join(ROOT, 'src', 'main', 'scam', 'collect-new.ps1'), family: 'ps-new', sinceUtc: '2026-12-10T00:00:00Z' },
};

// Synthetic: not a real account, PC or customer.
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
// A folder name with a percent sign in it is legal on Windows.
const PROFILE_PERCENT = 'C:\\Users\\100% Sam';

// Defects that are known and not yet fixed: id -> one line saying what is
// wrong. Empty: the nine the review found (ADV-01 to ADV-09) are fixed.
const OPEN = {};
const STRICT = process.env.TM_ADV_STRICT === '1';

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
const NO_PWSH = 'PowerShell 7 (pwsh) was not found: set TM_TEST_PWSH to its path to run the adversarial collector cases';

const cache = new Map();
// o: { setup, profilePath, rawInput, faults }
function run(which, o = {}) {
  const key = JSON.stringify([which, o]);
  if (cache.has(key)) return cache.get(key);
  const c = COLLECTORS[which];
  const env = Object.assign({}, process.env, { TM_STUB_FAULTS: o.faults || '' });
  delete env.TM_SCAM_INPUT;
  delete env.TM_STUB_COVERAGE;
  delete env.TM_STUB_CLM;
  if (o.rawInput !== undefined) env.TM_SCAM_INPUT = o.rawInput;
  else Object.assign(env, S.collectorEnv({ sinceUtc: c.sinceUtc, profileSid: SID, profilePath: o.profilePath || PROFILE, toolName: '', mode: 'scan' }));
  const args = ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', c.script, '-Family', c.family];
  if (o.setup) args.push('-Setup', o.setup);
  const r = spawnSync(PWSH, args, { env, encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const out = { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', data: null, checks: {} };
  // The same rule as src/main/ps-runner.js: the JSON is from the first { to the last }.
  const a = out.stdout.indexOf('{');
  const b = out.stdout.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { out.data = JSON.parse(out.stdout.slice(a, b + 1)); } catch (_) { out.data = null; }
  }
  if (out.data && Array.isArray(out.data.checks)) for (const ch of out.data.checks) out.checks[ch.id] = ch;
  cache.set(key, out);
  return out;
}
function good(r) {
  assert.equal(r.code, 0, 'the collector stopped: ' + r.stderr.split(/\r?\n/).filter((l) => l.startsWith('@@FATAL@@')).join(' '));
  assert.ok(r.data, 'stdout was not one JSON object: ' + JSON.stringify(r.stdout.slice(0, 120)));
  return r;
}
const rowWhere = (check, fn) => check.rows.find(fn);
const lower = (s) => String(s).toLowerCase();

function control(name, fn) {
  test('control: ' + name, PWSH ? {} : { skip: NO_PWSH }, fn);
}
function adv(id, name, fn) {
  const opts = {};
  if (!PWSH) opts.skip = NO_PWSH;
  else if (OPEN[id] && !STRICT) opts.todo = 'open defect ' + id + ': ' + OPEN[id];
  test(id + ' ' + name, opts, fn);
}

// ---------------------------------------------------------------------------
// The harness itself
// ---------------------------------------------------------------------------
for (const which of Object.keys(COLLECTORS)) {
  control('collect-' + which + '.ps1 runs clean through the adversarial harness with no setup, and its output fits the contract', () => {
    const r = good(run(which));
    // collect-new.ps1 prints one more top-level object, "context". The
    // contract has taken it in since the review (schema.js validateContext),
    // so every collector's output must now fit as it stands; the other two
    // must not print one.
    assert.deepEqual(S.validateCollectorOutput(r.data), []);
    assert.equal(Object.prototype.hasOwnProperty.call(r.data, 'context'), which === 'new');
    assert.equal(r.stdout.trimStart()[0], '{');
    for (const c of r.data.checks) assert.ok(['ok', 'empty'].includes(c.status), c.id + ' is ' + c.status + ': ' + c.error);
  });
}

// ---------------------------------------------------------------------------
// ADV-01  stdout must hold the JSON and nothing else
//   shared block (all three collectors). When the review was written
//   $ErrorActionPreference and $ProgressPreference were set and
//   $WarningPreference was not.
// ---------------------------------------------------------------------------
for (const which of Object.keys(COLLECTORS)) {
  adv('ADV-01', 'collect-' + which + '.ps1: a warning from a cmdlet does not reach stdout, so the JSON still reads', () => {
    const r = run(which, { setup: 'warning-on-stdout' });
    assert.equal(r.code, 0);
    assert.ok(!/WARNING/.test(r.stdout), 'the warning is on stdout: ' + JSON.stringify(r.stdout.slice(0, 100)));
    assert.ok(r.data, 'ps-runner\'s rule (first { to last }) no longer gives JSON');
  });
}

// ---------------------------------------------------------------------------
// ADV-02  the collector's own input check
//   shared block: '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*$' and '...[^\x00-\x1f"<>|?*]+$'.
//   In .NET, $ also matches just before a final line feed. schema.js refuses
//   these values first (its JavaScript patterns do not have that rule), so
//   this needs a caller that bypasses collectorEnv to matter.
// ---------------------------------------------------------------------------
function rawInput(which, change) {
  const c = COLLECTORS[which];
  const o = JSON.parse(S.collectorEnv({ sinceUtc: c.sinceUtc, profileSid: SID, profilePath: PROFILE, toolName: '', mode: 'scan' }).TM_SCAM_INPUT);
  return JSON.stringify(Object.assign(o, change));
}
for (const which of Object.keys(COLLECTORS)) {
  adv('ADV-02', 'collect-' + which + '.ps1 refuses an account SID that ends in a line feed', () => {
    const r = run(which, { rawInput: rawInput(which, { profileSid: SID + '\n' }) });
    assert.equal(r.code, 1, 'the collector ran with the bad SID');
    assert.match(r.stderr, /@@FATAL@@The scan settings are not valid/);
    assert.equal(r.stdout.trim(), '');
  });
  adv('ADV-02', 'collect-' + which + '.ps1 refuses an account folder that ends in a line feed', () => {
    const r = run(which, { rawInput: rawInput(which, { profilePath: PROFILE + '\n' }) });
    assert.equal(r.code, 1, 'the collector ran with the bad folder');
    assert.match(r.stderr, /@@FATAL@@The scan settings are not valid/);
  });
}

// ---------------------------------------------------------------------------
// ADV-03  a percent sign in the profile folder's name (collect-new.ps1)
//   collect-new.ps1 tests `.IndexOf('%') -lt 0` after Expand-Vars in four
//   places; collect-remote.ps1 uses $script:VarsLeft for the same job and is
//   not affected (see the control).
// ---------------------------------------------------------------------------
const movedFile = (profile) => lower(profile + '\\Stuff\\My Downloads\\RemoteHelper.exe');
control('a moved Downloads folder is searched by collect-new.ps1 when the profile folder has an ordinary name', () => {
  const r = good(run('new', { setup: 'moved-downloads' }));
  assert.equal(r.checks['newprog.files'].status, 'ok');
  assert.ok(rowWhere(r.checks['newprog.files'], (x) => lower(x.path) === movedFile(PROFILE)), 'the program in the moved Downloads folder was not listed');
});
control('collect-remote.ps1 searches a moved Downloads folder even with a percent sign in the profile folder\'s name', () => {
  const r = good(run('remote', { setup: 'moved-downloads', profilePath: PROFILE_PERCENT }));
  assert.ok(rowWhere(r.checks['remote.files'], (x) => lower(x.path) === movedFile(PROFILE_PERCENT)), 'the program in the moved Downloads folder was not listed');
});
adv('ADV-03', 'newprog.files searches a moved Downloads folder when the profile folder has a percent sign in its name', () => {
  const r = good(run('new', { setup: 'moved-downloads', profilePath: PROFILE_PERCENT }));
  const c = r.checks['newprog.files'];
  const hit = rowWhere(c, (x) => lower(x.path) === movedFile(PROFILE_PERCENT));
  assert.ok(hit || c.status === 'failed', 'the moved Downloads folder was skipped without a word: status "' + c.status + '", ' + c.rows.length + ' rows, error ' + JSON.stringify(c.error));
  assert.ok(hit, 'the program downloaded during the call is not in the list');
});
adv('ADV-03', 'newprog.uninstall still dates a per-user program by its folder when the profile folder has a percent sign in its name', () => {
  const plain = good(run('new'));
  const pct = good(run('new', { profilePath: PROFILE_PERCENT }));
  const sources = (r) => rowWhere(r.checks['newprog.uninstall'], (x) => x.keyName === 'ZoomUMX').dates.map((d) => d.source).sort();
  assert.ok(sources(plain).includes('folder-created'), 'the fixture has changed: the control row has no folder date');
  assert.deepEqual(sources(pct), sources(plain));
});
adv('ADV-03', 'newprog.firewall still says whether a rule\'s program is there when the profile folder has a percent sign in its name', () => {
  const r = good(run('new', { profilePath: PROFILE_PERCENT }));
  const rule = rowWhere(r.checks['newprog.firewall'], (x) => /supremo\.exe$/i.test(String(x.appPath)));
  assert.ok(rule, 'the fixture has changed: no Supremo rule');
  assert.equal(rule.appExists, true);
});

// ---------------------------------------------------------------------------
// ADV-04  "Windows would not say" is not "the file has gone"
//   shared block: Get-FileItem { try { if (Test-Path ...) { return Get-Item ... } } catch { }; return $null }
// ---------------------------------------------------------------------------
adv('ADV-04', 'remote.files does not report a file as gone when Windows refused its details', () => {
  const r = good(run('remote', { setup: 'denied-file' }));
  const c = r.checks['remote.files'];
  const row = rowWhere(c, (x) => lower(x.path) === lower(PROFILE + '\\Downloads\\Supremo.exe'));
  assert.ok(row, 'the file has no row at all');
  // remote.autoruns, in the same run, says the same file is there.
  const shortcut = rowWhere(r.checks['remote.autoruns'], (x) => lower(x.exePath) === lower(PROFILE + '\\Downloads\\Supremo.exe'));
  assert.equal(shortcut.exeExists, true);
  assert.ok(row.exists === true || c.status === 'failed', 'exists is ' + row.exists + ' and the check is "' + c.status + '": an exception has become "the file has gone"');
});
adv('ADV-04', 'quick.processes says so when the file of a running program could not be read', () => {
  const r = good(run('quick', { setup: 'denied-file' }));
  const c = r.checks['quick.processes'];
  const row = rowWhere(c, (x) => x.pid === 6612);
  assert.ok(row, 'the fixture has changed: no Supremo process');
  // The collector's own comment: NotChecked means in Windows' folder, cloud-only, or past the cap. This file is none of those.
  assert.ok(row.sigStatus !== 'NotChecked' || c.status === 'failed', 'sigStatus is "' + row.sigStatus + '" and the check is "' + c.status + '"');
});

// ---------------------------------------------------------------------------
// ADV-05  an empty list of running programs is a broken answer
//   quick.processes has the canary (its own PowerShell must be in the list);
//   remote.files asks the same question and has none.
// ---------------------------------------------------------------------------
control('quick.processes is "failed" when WMI names no running program at all', () => {
  const r = good(run('quick', { setup: 'no-processes' }));
  assert.equal(r.checks['quick.processes'].status, 'failed');
  assert.match(r.checks['quick.processes'].error, /canary-failed/);
});
adv('ADV-05', 'remote.files is not "ok" when WMI names no running program at all', () => {
  const base = good(run('remote'));
  const r = good(run('remote', { setup: 'no-processes' }));
  const had = base.checks['remote.files'].rows.filter((x) => x.origins.includes('process')).length;
  assert.ok(had > 0, 'the fixture has changed: no row came from a running program');
  const c = r.checks['remote.files'];
  assert.equal(c.rows.filter((x) => x.origins.includes('process')).length, 0);
  assert.equal(c.status, 'failed', had + ' running programs were lost and the check is "' + c.status + '"');
});

// ---------------------------------------------------------------------------
// ADV-06  service names are not case-sensitive in Windows
//   collect-remote.ps1, remote.syncro: $services.Contains("$($s.Name)")
// ---------------------------------------------------------------------------
adv('ADV-06', 'remote.syncro sees a running Syncro service whatever the letter case of its registered name', () => {
  const base = good(run('remote'));
  assert.equal(base.checks['remote.syncro'].rows[0].serviceRunning, true, 'the fixture has changed: Syncro is not running in the plain run');
  const r = good(run('remote', { setup: 'syncro-service-casing' }));
  assert.equal(r.checks['remote.syncro'].rows[0].serviceRunning, true, 'a live agent reads as a leftover');
});

// ---------------------------------------------------------------------------
// ADV-07  a record that is switched off
//   collect-new.ps1, newprog.pca: "source-off" is only raised when the files
//   are missing. newprog.prefetch does check its own switch (EnablePrefetcher,
//   SysMain); newprog.pca does not look at PcaSvc.
// ---------------------------------------------------------------------------
adv('ADV-07', 'newprog.pca is not "empty" when the service that writes the record is disabled and the files have gone stale', () => {
  const r = good(run('new', { setup: 'pca-service-off' }));
  const c = r.checks['newprog.pca'];
  assert.equal(c.rows.length, 0);
  assert.notEqual(c.status, 'empty', 'status "empty", error ' + JSON.stringify(c.error) + ', coverageFrom ' + c.coverageFrom);
});

// ---------------------------------------------------------------------------
// ADV-08  a log that could not be decoded
//   collect-remote.ps1, Read-LogLines: every log is read as UTF-8. A filtered
//   log in two-byte text matches no filter word, so the row says
//   contentRead true, lines [] and the check stays "ok".
// ---------------------------------------------------------------------------
adv('ADV-08', 'remote.toollogs does not claim to have read a filtered log whose text came back full of NUL characters', () => {
  const r = good(run('remote', { setup: 'log-with-nuls' }));
  const c = r.checks['remote.toollogs'];
  const row = rowWhere(c, (x) => x.artefact === 'anydesk.trace-ui');
  assert.ok(row, 'the log has no row');
  const found = row.lines.some((l) => /Incoming session/.test(String(l).replace(/\u0000/g, '')));
  assert.ok(found || row.contentRead === false || c.status === 'failed',
    'contentRead ' + row.contentRead + ', ' + row.lines.length + ' lines, check "' + c.status + '": the two "Incoming session" and "Preparing files in" lines were lost without a word');
});

// ---------------------------------------------------------------------------
// ADV-09  a scheduled task that runs as the chosen account
//   collect-remote.ps1, remote.autoruns: Resolve-Exe ... $false and
//   scope = 'machine' for every task, whatever its <UserId>.
// ---------------------------------------------------------------------------
adv('ADV-09', 'remote.autoruns resolves a task that runs as the chosen account with that account\'s folders', () => {
  const r = good(run('remote', { setup: 'per-user-task' }));
  const row = rowWhere(r.checks['remote.autoruns'], (x) => x.kind === 'scheduled-task' && x.name === 'HelperKeepAlive');
  assert.ok(row, 'the task has no row');
  const want = PROFILE + '\\AppData\\Local\\Helper\\helper-task.exe';
  assert.equal(lower(row.exePath), lower(want), 'exePath is ' + JSON.stringify(row.exePath));
  assert.equal(row.exeExists, true);
  assert.ok(rowWhere(r.checks['remote.files'], (x) => lower(x.path) === lower(want)), 'the task\'s program has no row in remote.files, so it was never signature-checked');
});

// ---------------------------------------------------------------------------
// Added when the review's findings were fixed. Each guards a fix that the ADV
// cases above do not reach.
// ---------------------------------------------------------------------------

// PS-14: notes travel in the result (check.notes); stderr holds progress only.
for (const which of Object.keys(COLLECTORS)) {
  control('collect-' + which + '.ps1 writes nothing but progress lines to stderr', () => {
    const r = good(run(which));
    for (const l of r.stderr.split(/\r?\n/).filter(Boolean)) assert.ok(l.startsWith('@@STEP@@'), 'unexpected stderr line: ' + l.slice(0, 120));
  });
}

// PS-14: a drive that keeps no download mark is not "this file was not downloaded".
control('a file system with no download marks is said in a note, on remote.files and on newprog.files', () => {
  for (const [which, id] of [['remote', 'remote.files'], ['new', 'newprog.files']]) {
    const r = good(run(which, { faults: 'no-streams' }));
    const c = r.checks[id];
    assert.ok(c.rows.length > 0 && c.rows.every((x) => x.zoneText === null), id);
    assert.ok((c.notes || []).some((n) => /^Windows would not say whether \d+ files were downloaded from the internet/.test(n)), id + ' notes: ' + JSON.stringify(c.notes));
    assert.deepEqual(S.validateCollectorOutput(r.data), []);
  }
});

// PS-01, the service caller: a service's program that Windows will not
// describe is still said to be there, and the check says it could not look.
control('remote.services does not call a service\'s program gone when Windows refused its details', () => {
  const want = 'c:\\program files (x86)\\supremo\\supremoservice.exe';
  const base = good(run('remote'));
  const before = rowWhere(base.checks['remote.services'], (x) => lower(x.exePath) === want);
  assert.ok(before && before.exeExists === true, 'the fixture has changed: no Supremo service with its program');
  const r = good(run('remote', { setup: 'denied-service-file' }));
  const c = r.checks['remote.services'];
  const row = rowWhere(c, (x) => lower(x.exePath) === want);
  assert.ok(row, 'the service has no row');
  assert.equal(row.exeExists, true, 'a refusal has become "the program has gone"');
  assert.equal(c.status, 'failed');
  assert.match(c.error, /^access-denied: Windows would not give the details of one or more files or folders/);
  // The same file in remote.files: there, and marked as not checked because the look failed.
  const file = rowWhere(r.checks['remote.files'], (x) => lower(x.path) === want);
  assert.deepEqual([file.exists, file.sigStatus], [true, 'CheckFailed']);
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
});

// PS-17: an error never repeats the chosen account's folder.
control('a failed check\'s reason does not repeat the account folder', () => {
  for (const which of Object.keys(COLLECTORS)) {
    const r = good(run(which, { setup: 'denied-file' }));
    for (const c of r.data.checks) {
      if (c.error) assert.ok(!c.error.includes('Sam Carter'), c.id + ': ' + c.error);
      for (const n of c.notes || []) assert.ok(!n.includes('Sam Carter'), c.id + ' note: ' + n);
    }
  }
});
