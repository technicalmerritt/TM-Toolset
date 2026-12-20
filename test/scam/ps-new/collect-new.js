'use strict';

// Scam recovery: tests of the "new programs since a date" collector,
//   src/main/scam/collect-new.ps1.
//
// Loaded by test/scam/collect-new-ps.test.js, so `node --test test/scam/` runs it.
//
// Two kinds of test:
//   1. Static: the script text against the contract (schema.js). Always run.
//   2. Stubbed runs: the collector is run by PowerShell 7 against a FAKE
//      Windows (harness.ps1 + stubs.ps1 + fixture-*.ps1 beside this file).
//      These need `pwsh`: the path in TM_TEST_PWSH, or pwsh on PATH. Without
//      it they are skipped.
//
// WHAT A PASS HERE DOES NOT SHOW. No test in this file touches Windows. The
// registry, the file system, the event log, the process list and the clock
// are all fakes, and the host is PowerShell 7, not the Windows PowerShell 5.1
// the app uses. The four functions that talk to Windows directly
// (Get-TmFolderList, Read-TmFileBytes, Get-TmRegKeyTime, Test-TmIsAdmin) are
// REPLACED by the stubs, so their own bodies are only parsed, never run. A
// pass shows the JSON shape, the status rules, the date rules and the input
// checks. Whether Windows behaves like the fakes is a bench job.
//
// TM_TEST_PS_COVERAGE=<folder> makes every stubbed run record which lines of
// the collector ran (see coverage.js beside this file).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const S = require(path.join(ROOT, 'src', 'main', 'scam', 'schema.js'));
const SCRIPT = path.join(ROOT, 'src', 'main', 'scam', 'collect-new.ps1');
const SIBLING = path.join(ROOT, 'src', 'main', 'scam', 'collect-remote.ps1');
const HARNESS = path.join(__dirname, 'harness.ps1');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8');
const IDS = S.COLLECTORS.newprog.checks;

// Synthetic: not a real account, PC or customer.
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
// The call was on 10 December 2026 at about 14:00 UTC; the scan is from midnight.
const INPUT = { sinceUtc: '2026-12-10T00:00:00Z', profileSid: SID, profilePath: PROFILE, toolName: 'supremo', mode: 'scan' };

// ---------------------------------------------------------------------------
// 1. Static tests
// ---------------------------------------------------------------------------

function sharedBlock(source) {
  const a = source.indexOf('# ==== shared-begin ====');
  const b = source.indexOf('# ==== shared-end ====');
  assert.ok(a >= 0 && b > a, 'the shared block markers are missing');
  return source.slice(a, b);
}

test('collect-new.ps1 passes the contract\'s collector lint (read-only, ASCII, no banned calls)', () => {
  assert.deepEqual(S.lintCollectorSource(SOURCE), []);
});

test('collect-new.ps1 has LF line ends, no tabs and no trailing spaces', () => {
  assert.ok(!SOURCE.includes('\r'), 'CR found');
  assert.ok(!SOURCE.includes('\t'), 'tab found');
  const n = SOURCE.split('\n').findIndex((l) => /\s$/.test(l));
  assert.equal(n, -1, 'trailing space on line ' + (n + 1));
});

// Added after the review: the two lists of file types the search asks Windows
// for must be the contract's own lists, or the report would name types that
// were never looked for.
test('collect-new.ps1 looks for the file types the contract names (NEW_FILE_EXTENSIONS and NEW_FILE_EXTENSIONS_NEAR)', () => {
  const list = (name) => {
    const m = new RegExp('^\\$' + name + '\\s*= @\\(([^)]*)\\)$', 'm').exec(SOURCE);
    assert.ok(m, 'no $' + name + ' line');
    return m[1].split(',').map((s) => s.trim().replace(/^'\*|'$/g, ''));
  };
  assert.deepEqual(list('FarFilePatterns'), Array.from(S.NEW_FILE_EXTENSIONS));
  assert.deepEqual(list('NearFilePatterns'), Array.from(S.NEW_FILE_EXTENSIONS_NEAR));
});

test('collect-new.ps1 declares the contract\'s checks: same ids, order, budget, row cap, canBeEmpty and notApplicable', () => {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex((l) => l.startsWith('$CheckDefs = @('));
  assert.ok(start >= 0, 'no $CheckDefs table');
  const stop = lines.findIndex((l, n) => n > start && l === ')');
  const got = lines.slice(start + 1, stop).filter((l) => l.trim().startsWith('@{')).map((l) => {
    const m = /^\s*@\{ id = '([a-z.]+)'; +budgetMs = (\d+); +maxRows = (\d+); +canBeEmpty = \$(true|false)(; notApplicable = \$true)? \}$/.exec(l);
    assert.ok(m, 'could not read the table line: ' + l);
    return { id: m[1], budgetMs: Number(m[2]), maxRows: Number(m[3]), canBeEmpty: m[4] === 'true', notApplicable: !!m[5] };
  });
  const want = IDS.map((id) => ({ id, budgetMs: S.CHECKS[id].budgetMs, maxRows: S.CHECKS[id].maxRows, canBeEmpty: S.CHECKS[id].canBeEmpty, notApplicable: S.CHECKS[id].notApplicable }));
  assert.deepEqual(got, want);
  assert.match(SOURCE, /^\$CollectorId\s+= 'newprog'$/m);
});

test('collect-new.ps1 never names what the contract bans, even in a form the lint would miss', () => {
  assert.ok(!/reg(\.exe)?\s+load/i.test(SOURCE), 'reg load');
  assert.ok(!/Get-WmiObject|gwmi\b/i.test(SOURCE), 'Get-WmiObject (not in PowerShell 7, slower than CIM)');
  assert.ok(!/Start-Process|Invoke-Expression|\biex\b|Add-Type\b/i.test(SOURCE), 'starts a program, runs text as code or compiles C#');
  assert.ok(!/FilterHashtable/.test(SOURCE.replace(/^\s*#.*$/gm, '')), 'FilterHashtable (FilterXPath is used so the filter is not translated)');
  assert.ok(!/@[A-Za-z0-9-]+\.(com|co\.uk|net|org)\b/.test(SOURCE), 'an email address that is not at .example');
  // The whole change journal is never read, and the slow, side-effecting product list is never asked for.
  assert.ok(!/fsutil/i.test(SOURCE.replace(/^\s*#.*$/gm, '')), 'fsutil');
  assert.ok(!/Win32_Product/i.test(SOURCE.replace(/^\s*#.*$/gm, '')), 'Win32_Product');
});

test('collect-new.ps1 uses the same engine as the other collectors: its shared block is a byte-for-byte copy of collect-remote.ps1\'s',
  fs.existsSync(SIBLING) ? {} : { skip: 'collect-remote.ps1 is not in this checkout' }, () => {
    // If this fails, the block was changed in one file only. Copy the lines
    // between the two "shared" marks from collect-remote.ps1 into
    // collect-new.ps1 (nothing else in the file changes) and run these tests again.
    assert.equal(sharedBlock(SOURCE), sharedBlock(fs.readFileSync(SIBLING, 'utf8')));
    assert.ok(sharedBlock(SOURCE).length > 5000, 'the shared block is suspiciously short');
  });

test('the test PowerShell (harness, stubs, fixtures) is ASCII and holds only made-up people and addresses', () => {
  const files = fs.readdirSync(__dirname).filter((n) => n.endsWith('.ps1')).map((n) => path.join(__dirname, n));
  assert.ok(files.length >= 4);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(text), path.basename(f) + ' has a character outside ASCII');
    for (const m of text.match(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
      assert.ok(/\.(example|invalid|test)$/.test(m), path.basename(f) + ' has an address that is not at .example');
    }
    for (const m of text.match(/https?:\/\/[A-Za-z0-9.-]+/g) || []) {
      assert.ok(/\.(example|invalid|test)$/.test(m), path.basename(f) + ' has a web address that is not at .example');
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Stubbed runs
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
const NEEDS_PWSH = PWSH ? {} : { skip: 'PowerShell 7 (pwsh) was not found: set TM_TEST_PWSH to its path to run the stubbed collector tests' };

// Copies of the script with one number changed, so a cap or a time limit can
// be reached with a small fixture. They live in the system temp folder and
// are removed when the tests end.
let tweakDir = null;
function tweaked(find, replace) {
  assert.ok(find.test(SOURCE), 'the line to change was not found: ' + find);
  if (!tweakDir) {
    tweakDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-collect-new-'));
    process.on('exit', () => { try { fs.rmSync(tweakDir, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
  }
  const file = path.join(tweakDir, 'collect-new-' + fs.readdirSync(tweakDir).length + '.ps1');
  fs.writeFileSync(file, SOURCE.replace(find, replace));
  return file;
}

const cache = new Map();
/**
 * Run the collector against the fake Windows.
 * @param {{ faults?: string, fixture?: string, input?: object, rawInput?: string|null, env?: object, script?: string }} [o]
 */
function run(o = {}) {
  const key = JSON.stringify(o);
  if (cache.has(key)) return cache.get(key);
  const env = Object.assign({}, process.env, { TM_STUB_FAULTS: o.faults || '', TM_STUB_CALLS: '1', TZ: 'UTC' }, o.env || {});
  delete env.TM_SCAM_INPUT;
  if (o.rawInput !== undefined) { if (o.rawInput !== null) env.TM_SCAM_INPUT = o.rawInput; }
  else Object.assign(env, S.collectorEnv(Object.assign({}, INPUT, o.input || {})));
  if (process.env.TM_TEST_PS_COVERAGE) env.TM_STUB_COVERAGE = path.join(process.env.TM_TEST_PS_COVERAGE, 'newprog.lines');
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', o.script || SCRIPT, '-Fixture', o.fixture || 'home-pc'],
    { env, encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const out = { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', data: null, checks: {}, calls: null };
  out.stderrLines = out.stderr.split(/\r?\n/).filter((l) => l !== '');
  // What the stubs were asked to read from inside files, in order (a test aid, not part of the collector).
  const callLine = out.stderrLines.find((l) => l.startsWith('@@CALLS@@'));
  if (callLine) out.calls = JSON.parse(callLine.slice(9));
  out.stderrLines = out.stderrLines.filter((l) => !l.startsWith('@@CALLS@@'));
  // The same rule as ps-runner: the JSON is from the first { to the last }.
  const a = out.stdout.indexOf('{');
  const b = out.stdout.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { out.data = JSON.parse(out.stdout.slice(a, b + 1)); } catch (_) { out.data = null; }
  }
  if (out.data && Array.isArray(out.data.checks)) for (const c of out.data.checks) out.checks[c.id] = c;
  cache.set(key, out);
  return out;
}

// Everything every good run must satisfy, whatever the scenario. Returns the notes.
function assertSound(r, o = {}) {
  assert.equal(r.code, 0, 'exit code; stderr was: ' + r.stderr.slice(0, 600));
  assert.ok(r.data, 'stdout was not JSON: ' + r.stdout.slice(0, 300));
  assert.ok(r.stdout.trimStart().startsWith('{') && r.stdout.trimEnd().endsWith('}'), 'stdout holds something besides the JSON');
  // The judge's context (updates, own footprint, clock) travels in one extra
  // top-level field. It began as a local extension the contract's validator
  // objected to; since the review the contract has it (validateContext), so
  // the output must fit as it stands, with the context and without it.
  assert.deepEqual(S.validateCollectorOutput(r.data), [], 'the contract\'s validator');
  if (!o.noContext) assert.deepEqual(S.validateContext(r.data.context), [], 'the contract\'s check of the context');
  const withoutContext = Object.assign({}, r.data);
  delete withoutContext.context;
  assert.deepEqual(S.validateCollectorOutput(withoutContext), [], 'the contract\'s validator, without the context');
  // What main does with it: every check passes through settleChecks untouched.
  const settled = S.settleChecks('newprog', r.data);
  assert.deepEqual(settled.map((c) => c.id), IDS);
  for (const c of settled) assert.equal(c.status, r.checks[c.id].status, c.id + ' changed status when settled: ' + c.error);
  for (const c of r.data.checks) {
    // CR-01: only 'ok' and 'empty' may have no error; the others must say why, starting with a known code.
    if (c.status === 'ok' || c.status === 'empty') assert.equal(c.error, null, c.id);
    else {
      assert.ok(typeof c.error === 'string' && c.error.length > 0, c.id + ' is ' + c.status + ' with no reason');
      const code = c.error.split(':')[0];
      assert.ok(Object.prototype.hasOwnProperty.call(S.FAIL_CODES, code), c.id + ' gives a reason that does not start with a known code: ' + c.error);
      assert.equal(S.FAIL_CODES[code].status, c.status, c.id + ': the code ' + code + ' does not go with the status ' + c.status);
    }
    if (c.status === 'empty') { assert.equal(c.rows.length, 0); assert.ok(S.CHECKS[c.id].canBeEmpty, c.id + ' may never be empty'); }
    if (c.status === 'ok') assert.ok(c.rows.length > 0, c.id + ' is ok with no rows');
    assert.ok(Number.isInteger(c.ms) && c.ms >= 0, c.id + '.ms');
    assert.ok(c.rows.length <= S.CHECKS[c.id].maxRows, c.id + ' has more rows than its cap');
    for (const row of c.rows) for (const d of row.dates) assert.ok(S.isIsoUtc(d.utc), c.id + ' has a date that is not ISO UTC');
  }
  // stderr: progress lines (one per check, in order), nothing else. Notes
  // used to be @@NOTE@@ lines there, which ps-runner drops; since the review
  // they travel in the result (check.notes). They are returned here as
  // "<check id>: <text>".
  const steps = [];
  const notes = [];
  for (const l of r.stderrLines) {
    assert.ok(l.startsWith('@@STEP@@'), 'unexpected stderr line: ' + l.slice(0, 200));
    steps.push(l.slice(8));
  }
  for (const c of r.data.checks) for (const n of c.notes || []) notes.push(c.id + ': ' + n);
  assert.deepEqual(steps, IDS.map((id, n) => (n + 1) + '/' + IDS.length + ' ' + id));
  for (const [n, s] of steps.entries()) assert.deepEqual(S.parseStep(s), { n: n + 1, total: IDS.length, checkId: IDS[n] });
  // PowerShell's own bookkeeping never leaks into the result.
  assert.ok(!/PSPath|PSParentPath|PSComputerName|CimInstanceProperties/.test(r.stdout), 'PowerShell bookkeeping fields in the output');
  return notes;
}
const statuses = (r) => Object.fromEntries(r.data.checks.map((c) => [c.id.slice(8), c.status]));
const ALL_OK = { uninstall: 'ok', services: 'ok', files: 'ok', prefetch: 'ok', pca: 'ok', firewall: 'ok' };
const rowBy = (check, field, value) => check.rows.find((x) => x[field] === value);
const dateOf = (row, source) => row.dates.filter((d) => d.source === source).map((d) => d.utc);
const leaf = (p) => p.slice(p.lastIndexOf('\\') + 1);
const code = (check) => (check.error === null ? null : check.error.split(':')[0]);

// ---------- A PC a scammer has been on ----------

test('home PC: a sound result, six progress lines, and the header facts the judge needs', NEEDS_PWSH, () => {
  const r = run();
  const notes = assertSound(r);
  assert.deepEqual(statuses(r), ALL_OK);
  assert.deepEqual(notes, ['newprog.pca: 1 of the 6 lines in this record could not be understood and were left out']);
  assert.equal(r.data.collector, 'newprog');
  assert.equal(r.data.input.sinceUtc, '2026-12-10T00:00:00.000Z');
  assert.equal(r.data.input.profileSid, SID);
  assert.equal(r.data.input.toolNameGiven, true);
  const h = r.data.host;
  assert.equal(h.computerName, 'DESKTOP-7Q2K');
  assert.equal(h.isAdmin, true);
  // Constrained Language is reported here, as a field of its own (see the locked-down test).
  assert.equal(h.languageMode, 'FullLanguage');
  // CR-14: the processor type and the pointer size, so a 32-bit PowerShell on 64-bit Windows shows.
  assert.equal(h.processArch, 'AMD64');
  assert.equal(h.osArch, 'AMD64');
  assert.equal(h.pointerSize, 8);
  assert.equal(h.osBuild, 26100);
  assert.equal(h.lastBootUtc, '2026-12-18T07:30:00.000Z');
  assert.equal(h.utcOffsetMinutes, 0);
  assert.deepEqual(r.data.profile, { sid: SID, path: PROFILE, pathExists: true, hiveLoaded: true });
});

test('home PC: installed programs are listed from all three lists, with every date and where it came from', NEEDS_PWSH, () => {
  const c = run().checks['newprog.uninstall'];
  assert.deepEqual(c.rows.map((x) => x.hive + ':' + x.keyName).sort(), ['HKLM32:Supremo', 'HKLM64:PhotoViewer', 'HKU:ZoomUMX']);
  const supremo = rowBy(c, 'keyName', 'Supremo');
  assert.equal(supremo.displayName, 'Supremo');
  assert.equal(supremo.publisher, 'Nanosystems S.r.l.');
  assert.equal(supremo.displayVersion, '5.1.1');
  assert.equal(supremo.installLocation, 'C:\\Program Files (x86)\\Supremo\\');
  assert.equal(supremo.systemComponent, false);
  // InstallDate is a day only: it is written as that day at 00:00 UTC.
  assert.deepEqual(dateOf(supremo, 'uninstall-installdate'), ['2026-12-10T00:00:00.000Z']);
  assert.deepEqual(dateOf(supremo, 'reg-key-lastwrite'), ['2026-12-10T14:05:10.000Z']);
  assert.deepEqual(dateOf(supremo, 'folder-created'), ['2026-12-10T14:04:55.000Z']);
  // The account's own list is read from HKEY_USERS\<SID>, and %APPDATA% in it is the ACCOUNT's folder.
  const zoom = rowBy(c, 'keyName', 'ZoomUMX');
  assert.equal(zoom.hive, 'HKU');
  assert.deepEqual(dateOf(zoom, 'folder-created'), ['2026-12-11T10:15:00.000Z']);
  // An old program that was UPDATED since the date: its key and InstallDate are
  // new, its folder is years old. It is listed with the old date, and after
  // the programs whose every date is new.
  const photo = rowBy(c, 'keyName', 'PhotoViewer');
  assert.deepEqual(dateOf(photo, 'folder-created'), ['2023-08-15T11:00:00.000Z']);
  assert.equal(photo.systemComponent, true);
  assert.equal(c.rows[c.rows.length - 1].keyName, 'PhotoViewer');
  // Not listed: untouched for years; installed the day before; a key with no name.
  for (const name of ['{0FF1CE00-0000-0000-0000-000000000001}', 'DayBefore', 'KB5000001']) assert.equal(rowBy(c, 'keyName', name), undefined, name);
});

test('home PC: an InstallDate is the PC\'s own calendar day, so the day before counts when that day was still running at the chosen moment', NEEDS_PWSH, () => {
  // In Los Angeles, 9 December ends at 08:00 UTC on the 10th: after the chosen midnight UTC.
  const r = run({ env: { TZ: 'America/Los_Angeles' } });
  if (r.data && r.data.host.utcOffsetMinutes === 0) return; // this machine has no time-zone data: nothing to compare
  assertSound(r);
  assert.equal(r.data.host.utcOffsetMinutes, -480);
  const c = r.checks['newprog.uninstall'];
  const row = rowBy(c, 'keyName', 'DayBefore');
  assert.ok(row, 'the program installed on the local day that overlaps the chosen moment is listed');
  assert.deepEqual(dateOf(row, 'uninstall-installdate'), ['2026-12-09T00:00:00.000Z']);
  assert.equal(c.rows[c.rows.length - 1].keyName, 'DayBefore', 'it has a date before the chosen one, so it goes after the all-new programs');
});

test('home PC: services installed since the date come from the System log and from the registry, drivers are counted apart', NEEDS_PWSH, () => {
  const r = run();
  const c = r.checks['newprog.services'];
  assert.deepEqual(c.rows.map((x) => x.name).sort(), ['HostedNew', 'LeftoverSvc', 'QuietSvc', 'SupremoService', 'TempHelper']);
  // How far back the System log reaches, so "no install record" can be weighed.
  assert.equal(c.coverageFrom, '2026-11-02T08:00:00.000Z');
  const s = rowBy(c, 'name', 'SupremoService');
  assert.equal(c.rows[0].name, 'SupremoService');
  assert.equal(s.displayName, 'Supremo Service');
  assert.equal(s.state, 'running');
  assert.equal(s.startMode, 'auto');
  assert.equal(s.account, 'LocalSystem');
  assert.equal(s.exePath, 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe');
  assert.equal(s.exeExists, true);
  // Installed twice since the date: the first and the latest install record.
  assert.deepEqual(dateOf(s, 'service-7045'), ['2026-12-10T14:05:03.000Z', '2026-12-14T09:30:00.000Z']);
  assert.deepEqual(dateOf(s, 'reg-key-lastwrite'), ['2026-12-10T14:05:03.000Z']);
  assert.deepEqual(dateOf(s, 'file-created'), ['2026-12-10T14:05:02.000Z']);
  // Installed during the call and removed again: only the log remembers it.
  const gone = rowBy(c, 'name', 'TempHelper');
  assert.equal(gone.imagePath, 'C:\\Windows\\Temp\\helper.exe /svc');
  assert.equal(gone.exeExists, false);
  assert.equal(gone.state, null);
  assert.deepEqual(gone.dates.map((d) => d.source), ['service-7045']);
  // No install record, but the key and the program are both new.
  assert.deepEqual(rowBy(c, 'name', 'QuietSvc').dates.map((d) => d.source).sort(), ['file-created', 'reg-key-lastwrite']);
  // No install record, key new, program gone.
  assert.equal(rowBy(c, 'name', 'LeftoverSvc').exeExists, false);
  // Hosted by svchost: the program is the service's own DLL, not svchost.
  assert.equal(rowBy(c, 'name', 'HostedNew').exePath, 'C:\\Windows\\System32\\newsvc.dll');
  // Not listed: untouched; key rewritten but program old (the key time alone
  // proves nothing); a per-user copy rewritten at sign-in; installed before the date.
  for (const name of ['Spooler', 'UpdatedSvc', 'CDPUserSvc_3f2a1', 'OldSvc']) assert.equal(rowBy(c, 'name', name), undefined, name);
  // Drivers installed since the date are not service rows (the row cannot say "driver").
  for (const name of ['MpKslDrv1a2b', 'gonedrv']) assert.equal(rowBy(c, 'name', name), undefined, name);
  const d = r.data.context.driverInstalls;
  assert.equal(d.status, 'ok');
  assert.equal(d.count, 2);
  assert.deepEqual(d.rows.map((x) => x.name).sort(), ['MpKslDrv1a2b', 'gonedrv']);
  assert.equal(d.rows.find((x) => x.name === 'gonedrv').utc, '2026-12-10T14:22:00.000Z');
});

test('home PC: new program files in the account\'s folders and at the top of the drive, within the depth limits', NEEDS_PWSH, () => {
  const c = run().checks['newprog.files'];
  assert.deepEqual(c.rows.map((x) => x.path).sort(), [
    // In a folder every account can write to (searched since the review, PS-12).
    'C:\\ProgramData\\Quiet\\q.exe',
    'C:\\Users\\Sam Carter\\AppData\\Local\\Apps\\2.0\\AB12CD34.XYZ\\EF56GH78.QRS\\scre..tion_0123456789abcdef\\ScreenConnect.WindowsClient.exe',
    'C:\\Users\\Sam Carter\\AppData\\Local\\Linked\\via-link.exe',
    'C:\\Users\\Sam Carter\\AppData\\Local\\Locked\\hidden.exe',
    'C:\\Users\\Sam Carter\\AppData\\Local\\Temp\\SupremoRemoteDesktop\\SupremoHelper.exe',
    'C:\\Users\\Sam Carter\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe',
    'C:\\Users\\Sam Carter\\Downloads\\Supremo.exe',
    'C:\\Users\\Sam Carter\\Downloads\\photos.scr',
    'C:\\Users\\Sam Carter\\Downloads\\tools\\sub\\deep\\ok.exe',
    'C:\\Users\\Sam Carter\\OneDrive\\Desktop\\AnyDesk.exe',
    'C:\\Users\\Sam Carter\\OneDrive\\Desktop\\Fix my PC.bat',
    'C:\\Users\\Sam Carter\\OneDrive\\Desktop\\helper.msi',
    'C:\\Users\\Sam Carter\\run-me.exe',
    'C:\\dropper.exe',
  ].sort());
  // Not listed: older than the date; not a program; a name "*.exe" also fits
  // on Windows; one folder too deep; behind the hidden link every profile has;
  // a batch file in AppData (only .exe and .msi are looked for there); an
  // empty "app execution alias" that Windows remakes when a Store app updates.
  for (const name of ['old-setup.exe', 'Invoice.pdf', 'notes.exe1', 'too-deep.exe', 'six-deep.exe', 'loop.exe', 'old-tool.exe', 'update.bat', 'winget.exe']) {
    assert.ok(!c.rows.some((x) => leaf(x.path) === name), name);
  }
  // The name the customer gave comes first (it is also first in line for the signature check).
  assert.deepEqual(c.rows.slice(0, 2).map((x) => leaf(x.path)).sort(), ['Supremo.exe', 'SupremoHelper.exe']);
  for (const x of c.rows) {
    const typed = leaf(x.path).toLowerCase().includes('supremo');
    assert.equal(x.origins.includes('typed-name'), typed, x.path);
    assert.equal(x.exists, true);
    assert.deepEqual(x.dates.map((d) => d.source), ['file-created', 'file-modified']);
  }
  const dl = rowBy(c, 'path', 'C:\\Users\\Sam Carter\\Downloads\\Supremo.exe');
  assert.deepEqual(dl.origins, ['user-writable', 'typed-name']);
  assert.equal(dl.sizeBytes, 11534336);
  assert.equal(dl.cloudOnly, false);
  assert.equal(dl.company, 'Nanosystems S.r.l.');
  assert.equal(dl.originalFilename, 'Supremo.exe');
  assert.equal(dl.sigStatus, 'Valid');
  assert.equal(dl.signerName, 'Nanosystems S.r.l.');
  // The whole text of the "came from the internet" mark, as written.
  assert.equal(dl.zoneText, '[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://bank-security-help.example/start\r\nHostUrl=https://downloads.example/Supremo.exe\r\n');
  assert.deepEqual(dateOf(dl, 'file-created'), ['2026-12-10T14:01:40.000Z']);
  // The top of the system drive is not a place an ordinary account can write
  // to, so the contract's "user-writable" does not apply (see openQuestions).
  assert.deepEqual(rowBy(c, 'path', 'C:\\dropper.exe').origins, []);
  // A signature that could not be checked says so; it is not "not signed".
  assert.equal(rowBy(c, 'path', 'C:\\Users\\Sam Carter\\run-me.exe').sigStatus, 'CheckFailed');
});

test('home PC: the internet mark is read before anything else opens the file, and a cloud-only file is never opened', NEEDS_PWSH, () => {
  const r = run();
  const c = r.checks['newprog.files'];
  assert.ok(Array.isArray(r.calls), 'the stubs did not report what was read');
  const reads = r.calls.map((x) => x.split('|')).filter((x) => x[0] !== 'bytes');
  for (const row of c.rows) {
    const mine = reads.filter((x) => x[1] === row.path).map((x) => x[0]);
    if (row.cloudOnly) assert.deepEqual(mine, [], row.path + ' is not on this disk; reading it would download it');
    else assert.deepEqual(mine, ['zone', 'version', 'signature'], row.path);
  }
  const cloud = rowBy(c, 'path', 'C:\\Users\\Sam Carter\\OneDrive\\Desktop\\AnyDesk.exe');
  assert.equal(cloud.cloudOnly, true);
  assert.equal(cloud.zoneText, null);
  assert.equal(cloud.sigStatus, 'NotChecked');
  assert.equal(cloud.sizeBytes, 5242880);
  assert.deepEqual(dateOf(cloud, 'file-created'), ['2026-12-10T14:30:00.000Z']);
  // Nothing outside the files this check lists, and the three PCA files, was opened.
  const listed = new Set(c.rows.map((x) => x.path));
  for (const x of r.calls.map((y) => y.split('|'))) {
    if (x[0] === 'bytes') assert.match(x[1], /^C:\\Windows\\appcompat\\pca\\Pca[A-Za-z0-9]+\.txt$/);
    else assert.ok(listed.has(x[1]), 'opened a file that is not listed: ' + x[1]);
  }
});

test('home PC: Prefetch gives first-run times, and says when Windows cut the name at 29 characters', NEEDS_PWSH, () => {
  const c = run().checks['newprog.prefetch'];
  assert.deepEqual(c.rows.map((x) => x.pfName).sort(), ['SCREENCONNECT.WINDOWSCLIENT.E-0F0F0F0F.pf', 'SUPREMO.EXE-1A2B3C4D.pf']);
  // The oldest record of all, whatever its date: the records reach back past the chosen date.
  assert.equal(c.coverageFrom, '2026-10-20T09:00:00.000Z');
  const s = rowBy(c, 'exeName', 'SUPREMO.EXE');
  assert.equal(s.hash, '1A2B3C4D');
  assert.equal(s.nameCut, false);
  assert.deepEqual(dateOf(s, 'prefetch-created'), ['2026-12-10T14:01:55.000Z']);
  assert.deepEqual(dateOf(s, 'prefetch-modified'), ['2026-12-14T16:00:00.000Z']);
  const cut = rowBy(c, 'hash', '0F0F0F0F');
  assert.equal(cut.exeName, 'SCREENCONNECT.WINDOWSCLIENT.E');
  assert.equal(cut.exeName.length, 29);
  assert.equal(cut.nameCut, true);
});

test('home PC: Windows 11\'s list of programs opened is read in both of its text forms', NEEDS_PWSH, () => {
  const c = run().checks['newprog.pca'];
  assert.equal(c.rows.length, 3);
  const launches = c.rows.filter((x) => x.file === 'PcaAppLaunchDic');
  assert.deepEqual(launches.map((x) => x.path).sort(), ['C:\\Users\\Sam Carter\\Downloads\\Supremo.exe', 'C:\\dropper.exe']);
  assert.deepEqual(dateOf(rowBy(c, 'path', 'C:\\dropper.exe'), 'pca-last-launch'), ['2026-12-10T14:25:30.000Z']);
  // The second file is two-byte text with a byte-order mark.
  const rec = c.rows.find((x) => x.file === 'PcaGeneralDb0');
  assert.equal(rec.path, 'c:\\users\\%username%\\downloads\\supremo.exe');
  assert.equal(rec.recordType, 2);
  assert.equal(rec.product, 'supremo remote desktop');
  assert.equal(rec.company, 'nanosystems s.r.l.');
  assert.equal(rec.fileVersion, '5.1.1.2201');
  assert.equal(rec.programId, '0006f1e2d3c4b5a69788');
  assert.deepEqual(dateOf(rec, 'pca-record'), ['2026-12-10T14:20:11.456Z']);
  // The oldest line read, though it is before the chosen date and so not a row.
  assert.equal(c.coverageFrom, '2026-11-20T09:00:00.000Z');
});

test('home PC: inbound firewall rules that name a program outside Windows, with the day the rule was added when the log has it', NEEDS_PWSH, () => {
  const c = run().checks['newprog.firewall'];
  assert.deepEqual(c.rows.map((x) => x.name).sort(), ['Printer Suite', 'Supremo Remote Desktop', 'gone-tool']);
  const q = rowBy(c, 'name', 'Supremo Remote Desktop');
  // The rule Windows writes when someone clicks "Allow" on its prompt.
  assert.equal(q.queryUser, true);
  assert.equal(q.ruleId, 'TCP Query User{11111111-2222-3333-4444-555555555555}C:\\Users\\Sam Carter\\downloads\\supremo.exe');
  assert.equal(q.action, 'allow');
  assert.equal(q.direction, 'in');
  assert.equal(q.active, true);
  assert.equal(q.appPath, 'C:\\Users\\Sam Carter\\downloads\\supremo.exe');
  assert.equal(q.appExists, true);
  // The first "rule added" record, not the later one.
  assert.deepEqual(q.dates, [{ utc: '2026-12-10T14:02:30.000Z', source: 'event-time' }]);
  const gone = rowBy(c, 'name', 'gone-tool');
  assert.equal(gone.action, 'block');
  assert.equal(gone.active, false);
  assert.equal(gone.appExists, false);
  assert.equal(gone.queryUser, false);
  // A "rule deleted" record is not a date for the rule.
  assert.deepEqual(rowBy(c, 'name', 'Printer Suite').dates, []);
  // Not listed: Windows' own program, an outbound rule, a Store app, "System", a rule with no program.
  for (const id of ['{AAAAAAAA-0000-0000-0000-000000000001}', '{BBBBBBBB-0000-0000-0000-000000000002}', '{CCCCCCCC-0000-0000-0000-000000000003}',
    '{FFFFFFFF-0000-0000-0000-000000000006}', '{99999999-0000-0000-0000-000000000007}']) assert.equal(rowBy(c, 'ruleId', id), undefined, id);
});

test('home PC: the context the judge needs to avoid false alarms (LOCAL EXTENSION NEW-1)', NEEDS_PWSH, () => {
  const x = run().data.context;
  assert.equal(x.status, 'ok');
  assert.equal(x.error, null);
  assert.ok(Number.isInteger(x.ms) && x.ms >= 0);
  // The scan's own traces: this PowerShell and the app that started it.
  const f = x.ownFootprint;
  assert.ok(Number.isInteger(f.powershellPid) && f.powershellPid > 0);
  assert.equal(f.powershellPath, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(f.powershellStartUtc, '2026-12-19T10:00:05.000Z');
  assert.equal(f.parentPid, 4242);
  assert.equal(f.parentPath, 'E:\\TM Toolset\\TM Toolset.exe');
  assert.equal(f.parentStartUtc, '2026-12-19T09:55:00.000Z');
  assert.ok(f.scriptPath.endsWith('collect-new.ps1'));
  assert.deepEqual(x.arch, { machineArch: 'AMD64', is64BitProcess: true, is64BitOs: true });
  // The clock: a small correction and Windows setting itself on waking are not jumps.
  assert.equal(x.clock.utcOffsetMinutesAtSince, 0);
  assert.equal(x.clock.newestSystemEventUtc, '2026-12-19T09:59:00.000Z');
  assert.deepEqual(x.clock.changes, { status: 'ok', error: null, count: 2, jumps: 0, rows: [], truncated: false });
  assert.equal(x.clock.looksReliable, true);
  assert.deepEqual(x.clock.reasons, []);
  // Windows updates since the date, from the update record and from the servicing list.
  const u = x.windowsUpdates;
  assert.equal(u.status, 'ok');
  assert.equal(u.osInstalledUtc, '2025-03-02T10:00:00.000Z');
  assert.deepEqual(u.rows, [
    { id: 'KB5099001', title: '2026-12 Cumulative Update for Windows 11 Version 24H2 for x64-based Systems (KB5099001)', utc: '2026-12-12T03:10:00.000Z', source: 'update-event' },
    { id: null, title: 'Package_for_RollupFix~31bf3856ad364e35~amd64~~26100.2605.1.10', utc: '2026-12-12T03:09:30.000Z', source: 'servicing-package' },
  ]);
});

test('home PC: a later date and no program name give fewer rows and no "typed-name"', NEEDS_PWSH, () => {
  const r = run({ input: { sinceUtc: '2026-12-12T12:00:00Z', toolName: '' } });
  assertSound(r);
  assert.equal(r.data.input.sinceUtc, '2026-12-12T12:00:00.000Z');
  assert.equal(r.data.input.toolNameGiven, false);
  // 12 December is still running at noon, so the program whose InstallDate is that day stays.
  assert.deepEqual(r.checks['newprog.uninstall'].rows.map((x) => x.keyName), ['PhotoViewer']);
  assert.deepEqual(r.checks['newprog.services'].rows.map((x) => x.name).sort(), ['HostedNew', 'LeftoverSvc', 'SupremoService']);
  assert.deepEqual(dateOf(rowBy(r.checks['newprog.services'], 'name', 'SupremoService'), 'service-7045'), ['2026-12-14T09:30:00.000Z']);
  const files = r.checks['newprog.files'].rows;
  assert.deepEqual(files.map((x) => leaf(x.path)).sort(), ['ScreenConnect.WindowsClient.exe', 'hidden.exe', 'run-me.exe', 'via-link.exe']);
  for (const x of files) assert.ok(!x.origins.includes('typed-name'));
  assert.deepEqual(r.checks['newprog.prefetch'].rows.map((x) => x.hash), ['0F0F0F0F']);
  assert.equal(r.checks['newprog.pca'].status, 'empty');
  // The firewall list is not cut by the date (the contract: usesSince false).
  assert.equal(r.checks['newprog.firewall'].rows.length, 3);
  assert.equal(r.data.context.driverInstalls.count, 0);
  assert.equal(r.data.context.driverInstalls.status, 'empty');
  assert.deepEqual(r.data.context.windowsUpdates.rows, []);
});

// ---------- A PC where nothing is new ----------

test('clean PC: every source was read and none holds anything new, so every check is "empty"', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  const notes = assertSound(r);
  assert.deepEqual(notes, []);
  for (const c of r.data.checks) {
    assert.equal(c.status, 'empty', c.id);
    assert.deepEqual(c.rows, []);
    assert.equal(c.error, null);
    assert.equal(c.truncated, undefined);
  }
  // Even with nothing to list, how far back the records reach is still said.
  assert.equal(r.checks['newprog.services'].coverageFrom, '2026-09-01T08:00:00.000Z');
  assert.equal(r.checks['newprog.prefetch'].coverageFrom, '2026-10-20T09:00:00.000Z');
  assert.equal(r.checks['newprog.pca'].coverageFrom, '2026-11-20T09:00:00.000Z');
  const x = r.data.context;
  assert.equal(x.status, 'ok');
  assert.equal(x.clock.looksReliable, true);
  assert.equal(x.clock.changes.status, 'empty');
  assert.equal(x.windowsUpdates.status, 'empty');
  assert.equal(x.driverInstalls.status, 'empty');
  // An ARM64 PC says so, whatever the PowerShell that ran the script is.
  assert.equal(x.arch.machineArch, 'ARM64');
});

// ---------- Modes and settings ----------

test('selftest: every check is "skipped", nothing is read, the header is still filled in', NEEDS_PWSH, () => {
  const r = run({ input: { mode: 'selftest' } });
  assertSound(r);
  for (const c of r.data.checks) {
    assert.equal(c.status, 'skipped', c.id);
    assert.match(c.error, /^selftest/);
    assert.deepEqual(c.rows, []);
  }
  assert.deepEqual(r.calls, []);
  assert.equal(r.data.input.mode, 'selftest');
  assert.equal(r.data.host.computerName, 'DESKTOP-7Q2K');
  assert.deepEqual(r.data.context, { status: 'skipped', error: 'selftest', ms: 0 });
});

test('PowerShell locked down (Constrained Language): every check is "failed" with that reason and the mode is a field of its own, not a crash', NEEDS_PWSH, () => {
  const r = run({ env: { TM_STUB_CLM: '1' } });
  assert.equal(r.code, 0, r.stderr.slice(0, 400));
  assert.ok(r.data, 'no JSON');
  assert.equal(r.data.host.languageMode, 'ConstrainedLanguage');
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  assert.deepEqual(r.data.checks.map((c) => c.id), IDS);
  for (const c of S.settleChecks('newprog', r.data)) {
    assert.equal(c.status, 'failed', c.id);
    assert.match(c.error, /^constrained-language: /);
    assert.deepEqual(c.rows, []);
  }
  // Processor type and pointer size are still reported (CR-14).
  assert.equal(r.data.host.processArch, 'AMD64');
  assert.equal(r.data.host.pointerSize, 8);
});

test('bad scan settings stop the script before anything is read: exit 1, one @@FATAL@@ line, no JSON', NEEDS_PWSH, () => {
  const good = JSON.parse(S.collectorEnv(INPUT).TM_SCAM_INPUT);
  const cases = [
    [null, /No scan settings were passed/],
    [JSON.stringify(Object.assign({}, good, { profileSid: 'Sam Carter' })), /not an account SID/],
    [JSON.stringify(Object.assign({}, good, { sinceUnixMs: '2026-12-10' })), /chosen date/],
    [JSON.stringify(Object.assign({}, good, { shopSubdomain: 'shop' })), /a setting this script does not know/],
  ];
  for (const [raw, why] of cases) {
    const r = run({ rawInput: raw });
    assert.equal(r.code, 1, String(raw));
    assert.equal(r.stdout.trim(), '', 'something was printed to stdout');
    assert.equal(r.stderrLines.length, 1, r.stderr);
    assert.match(r.stderrLines[0], /^@@FATAL@@/);
    assert.match(r.stderrLines[0], why);
    assert.deepEqual(r.calls, [], 'a file was opened');
    // A value from the settings is never repeated in the error.
    assert.ok(!r.stderr.includes('Sam Carter') && !r.stderr.includes('shop'));
  }
});

// ---------- CR-01: a check that could not look never reads as "nothing found" ----------

// fault -> what changes from the all-ok home PC: [status, first word of the reason, rows kept]
// (The newprog.files counts are one higher than when the builder wrote them:
// since the review the folders every account can write to are searched too,
// and the fixture has a new program in C:\\ProgramData\\Quiet.)
const FAULTS = [
  ['no-hive', { uninstall: ['failed', 'hive-not-loaded', 2], files: ['failed', 'hive-not-loaded', 14] }],
  ['no-profile-folder', { files: ['failed', 'profile-missing', 2] }],
  ['wow64', { uninstall: ['failed', 'error', 2] }],
  ['no-uninstall', { uninstall: ['failed', 'canary-failed', 2] }],
  ['subkey-throw:uninstall', { uninstall: ['failed', 'access-denied', 0] }],
  ['regtime-broken', { uninstall: ['failed', 'error', 3], services: ['failed', 'error', 2] }],
  ['no-services-key', { services: ['failed', 'canary-failed', 2], firewall: ['failed', 'canary-failed', 0] }],
  ['empty-system-log', { services: ['failed', 'source-off', 4] }],
  ['winevent-throw:System', { services: ['failed', 'error', 4] }],
  ['winevent-denied:System', { services: ['failed', 'access-denied', 4] }],
  ['winevent-throw:System:Service Control Manager', { services: ['failed', 'error', 4] }],
  ['deny-folder', { files: ['failed', 'access-denied', 13] }],
  ['reg-throw:user shell folders', { files: ['failed', 'access-denied', 14] }],
  ['no-prefetch-folder', { prefetch: ['failed', 'canary-failed', 0] }],
  ['no-prefetch-files', { prefetch: ['failed', 'canary-failed', 0] }],
  ['prefetch-off', { prefetch: ['failed', 'source-off', 2] }],
  ['sysmain-off', { prefetch: ['failed', 'source-off', 2] }],
  ['prefetch-denied', { prefetch: ['failed', 'access-denied', 0] }],
  ['no-pca', { pca: ['failed', 'source-off', 0] }],
  ['old-windows', { pca: ['skipped', 'not-applicable', 0] }],
  ['no-pca,no-build-number', { pca: ['skipped', 'not-applicable', 0] }],
  ['pca-garbage', { pca: ['failed', 'error', 0] }],
  ['pca-locked', { pca: ['failed', 'error', 2] }],
  ['no-firewall-key', { firewall: ['failed', 'canary-failed', 0] }],
  ['reg-throw:firewallrules', { firewall: ['failed', 'access-denied', 0] }],
];
for (const [faults, changes] of FAULTS) {
  test('fault "' + faults + '": ' + Object.entries(changes).map(([k, v]) => k + ' is ' + v[0] + ' (' + v[1] + ')').join(', ') + '; every other check is untouched', NEEDS_PWSH, () => {
    const r = run({ faults });
    assertSound(r);
    const base = run();
    for (const id of IDS) {
      const short = id.slice(8);
      const c = r.checks[id];
      if (changes[short]) {
        assert.equal(c.status, changes[short][0], id + ': ' + c.error);
        assert.equal(code(c), changes[short][1], id + ': ' + c.error);
        assert.equal(c.rows.length, changes[short][2], id + ' rows');
        assert.notEqual(c.status, 'empty');
        // The reason is for a technician, but it never repeats the account's name.
        assert.ok(!c.error.includes('Sam Carter'), id + ' repeats the account folder in its reason');
      } else {
        assert.equal(c.status, 'ok', id + ': ' + c.error);
        assert.equal(c.rows.length, base.checks[id].rows.length, id + ' rows');
      }
    }
  });
}

test('faults: what each failure keeps, and what the header and context say about it', NEEDS_PWSH, () => {
  // The account is signed out: its own list of programs is missing, the machine's lists are still there.
  let r = run({ faults: 'no-hive' });
  assert.equal(r.data.profile.hiveLoaded, false);
  assert.deepEqual(r.checks['newprog.uninstall'].rows.map((x) => x.hive).sort(), ['HKLM32', 'HKLM64']);
  assert.match(r.checks['newprog.files'].error, /may have been missed/);
  // No account folder: only the top of the drive could be searched.
  r = run({ faults: 'no-profile-folder' });
  assert.equal(r.data.profile.pathExists, false);
  // Without the account's folder, the places every account can write to and
  // the top of the drive are still searched.
  assert.deepEqual(r.checks['newprog.files'].rows.map((x) => x.path).sort(), ['C:\\ProgramData\\Quiet\\q.exe', 'C:\\dropper.exe']);
  // A 32-bit PowerShell on 64-bit Windows shows in the header (CR-14). (The
  // pointer size is the test machine's own here: only the names are faked.)
  r = run({ faults: 'wow64' });
  assert.equal(r.data.host.processArch, 'x86');
  assert.equal(r.data.host.osArch, 'AMD64');
  assert.match(r.checks['newprog.uninstall'].error, /32-bit program on 64-bit Windows/);
  // The System log is empty: no reach-back date, and the drivers count is not "none".
  r = run({ faults: 'empty-system-log' });
  assert.equal(r.checks['newprog.services'].coverageFrom, null);
  assert.equal(r.data.context.driverInstalls.status, 'failed');
  assert.equal(r.data.context.clock.looksReliable, null);
  // The System log cannot be read at all: the context says which parts are missing.
  r = run({ faults: 'winevent-throw:System' });
  assert.equal(r.data.context.status, 'failed');
  assert.match(r.data.context.error, /^error: could not read: /);
  assert.equal(r.data.context.clock.changes.status, 'failed');
  assert.equal(r.data.context.clock.looksReliable, null);
  assert.equal(r.data.context.windowsUpdates.status, 'failed');
  // ...but the servicing list is a second source, and what it gave is kept.
  assert.deepEqual(r.data.context.windowsUpdates.rows.map((x) => x.source), ['servicing-package']);
  assert.equal(r.data.context.driverInstalls.status, 'failed');
  // A folder that could not be opened is named without the account's name.
  r = run({ faults: 'deny-folder' });
  assert.match(r.checks['newprog.files'].error, /\(the account folder\)\\AppData\\Local\\Locked/);
  assert.ok(!r.checks['newprog.files'].rows.some((x) => leaf(x.path) === 'hidden.exe'));
  // Prefetch switched off: the records already there are still listed.
  r = run({ faults: 'prefetch-off' });
  assert.equal(r.checks['newprog.prefetch'].coverageFrom, '2026-10-20T09:00:00.000Z');
  // One PCA file locked: the other is still read.
  r = run({ faults: 'pca-locked' });
  assert.deepEqual(r.checks['newprog.pca'].rows.map((x) => x.file), ['PcaAppLaunchDic', 'PcaAppLaunchDic']);
  assert.match(r.checks['newprog.pca'].error, /PcaGeneralDb0\.txt/);
  // Windows 10: the record does not exist there, which is "skipped", never "empty".
  r = run({ faults: 'old-windows' });
  assert.equal(r.data.host.osBuild, 19045);
  assert.match(r.checks['newprog.pca'].error, /19045/);
});

test('faults that do not fail a check still leave a trace: a note, a null, or a status in the context', NEEDS_PWSH, () => {
  // Windows will not say which services are running.
  let r = run({ faults: 'cim-service-throw' });
  let notes = assertSound(r);
  assert.deepEqual(statuses(r), ALL_OK);
  assert.ok(notes.some((n) => n.startsWith('newprog.services: ')));
  for (const x of r.checks['newprog.services'].rows) assert.equal(x.state, null);
  // The firewall log cannot be read: the rules are still listed, with no date.
  r = run({ faults: 'winevent-throw:Microsoft-Windows-Windows Firewall With Advanced Security/Firewall' });
  notes = assertSound(r);
  assert.ok(notes.some((n) => n.startsWith('newprog.firewall: ')));
  assert.equal(r.checks['newprog.firewall'].rows.length, 3);
  for (const x of r.checks['newprog.firewall'].rows) assert.deepEqual(x.dates, []);
  // Signatures cannot be checked: "CheckFailed", never "NotSigned".
  r = run({ faults: 'authenticode-throw' });
  assertSound(r);
  for (const x of r.checks['newprog.files'].rows) assert.equal(x.sigStatus, x.cloudOnly ? 'NotChecked' : 'CheckFailed', x.path);
  // Windows will not say when it started.
  r = run({ faults: 'cim-os-throw' });
  assertSound(r);
  assert.equal(r.data.host.lastBootUtc, null);
  // Not run as administrator: the header says so.
  r = run({ faults: 'not-admin' });
  assertSound(r);
  assert.equal(r.data.host.isAdmin, false);
  // The process list cannot be read: the scan's own traces cannot be told apart, and the context says so.
  r = run({ faults: 'cim-process-throw' });
  assertSound(r);
  assert.equal(r.data.context.status, 'failed');
  assert.equal(r.data.context.ownFootprint.parentPath, null);
  assert.ok(Number.isInteger(r.data.context.ownFootprint.powershellPid));
  // Windows' servicing list is missing: the updates list is not "none".
  r = run({ faults: 'no-servicing-key' });
  assertSound(r);
  assert.deepEqual(statuses(r), ALL_OK);
  assert.equal(r.data.context.status, 'failed');
  assert.equal(r.data.context.windowsUpdates.status, 'failed');
  assert.match(r.data.context.windowsUpdates.error, /^canary-failed: /);
  assert.deepEqual(r.data.context.windowsUpdates.rows.map((x) => x.source), ['update-event']);
  // The clock-change records cannot be read: "reliable" is unknown, not yes.
  r = run({ faults: 'winevent-throw:System:Microsoft-Windows-Kernel-General' });
  assertSound(r);
  assert.deepEqual(statuses(r), ALL_OK);
  assert.equal(r.data.context.clock.changes.status, 'failed');
  assert.equal(r.data.context.clock.looksReliable, null);
});

test('clock: a jump, records dated in the future, and a parent process number that has been reused', NEEDS_PWSH, () => {
  let r = run({ faults: 'clock-jump' });
  assertSound(r);
  let k = r.data.context.clock;
  assert.equal(k.looksReliable, false);
  assert.deepEqual(k.reasons, ['clock-jumped']);
  assert.equal(k.changes.count, 3);
  assert.equal(k.changes.jumps, 1);
  assert.deepEqual(k.changes.rows, [{ utc: '2026-12-13T09:00:00.000Z', deltaSeconds: 259200, reason: 1 }]);
  r = run({ faults: 'clock-future' });
  assertSound(r);
  k = r.data.context.clock;
  assert.equal(k.looksReliable, false);
  assert.deepEqual(k.reasons, ['records-dated-in-the-future']);
  // The process with the parent's number started AFTER this PowerShell, so it
  // is some other program: it must not be excluded as "the app". Nothing
  // about it is reported.
  r = run({ faults: 'parent-reused' });
  assertSound(r);
  const f = r.data.context.ownFootprint;
  assert.deepEqual([f.parentPid, f.parentPath, f.parentStartUtc], [null, null, null]);
  assert.ok(Number.isInteger(f.powershellPid));
});

test('PCA text: the launch list as two-byte text with no byte-order mark is still read', NEEDS_PWSH, () => {
  const r = run({ faults: 'pca-utf16-launch' });
  assertSound(r);
  const c = r.checks['newprog.pca'];
  assert.equal(c.status, 'ok');
  const row = c.rows.find((x) => x.file === 'PcaAppLaunchDic');
  assert.equal(row.path, 'C:\\Users\\Sam Carter\\Downloads\\Supremo.exe');
  assert.deepEqual(dateOf(row, 'pca-last-launch'), ['2026-12-10T14:01:45.120Z']);
});

// ---------- Caps and time limits are reported when hit ----------

test('caps: more rows than the contract allows are cut to the cap and marked "truncated"', NEEDS_PWSH, () => {
  let r = run({ faults: 'many-files' });
  let notes = assertSound(r);
  let c = r.checks['newprog.files'];
  assert.equal(c.status, 'ok');
  assert.equal(c.rows.length, S.CHECKS['newprog.files'].maxRows);
  assert.equal(c.truncated, true);
  // The name the customer gave is never the part that is cut off.
  assert.deepEqual(c.rows.slice(0, 2).map((x) => leaf(x.path)).sort(), ['Supremo.exe', 'SupremoHelper.exe']);
  // The places a person sees come before the bulk in AppData.
  assert.ok(c.rows.some((x) => x.path === 'C:\\dropper.exe'));
  // Signature checks stop at their own cap, and the rest say "NotChecked", never "NotSigned".
  assert.equal(c.rows.filter((x) => x.sigStatus !== 'NotChecked').length, 200);
  assert.ok(notes.some((n) => /^newprog\.files: The signature of \d+ program files was not checked/.test(n)));
  r = run({ faults: 'pca-many' });
  assertSound(r);
  c = r.checks['newprog.pca'];
  assert.equal(c.rows.length, S.CHECKS['newprog.pca'].maxRows);
  assert.equal(c.truncated, true);
  // Without a cap in the way nothing is marked.
  for (const x of run().data.checks) assert.equal(x.truncated, undefined, x.id);
});

test('time limits: a folder search that runs out of time is "timedOut", keeps what it found and says how much was left', NEEDS_PWSH, () => {
  // The search's own limit (70 s in the real script) set to half a second, with each of 70-odd folders taking 40 ms to list.
  let r = run({ faults: 'slow-folders,many-folders', script: tweaked(/^\$WalkMaxMs\s+= \d+/m, '$WalkMaxMs = 500') });
  assertSound(r);
  let c = r.checks['newprog.files'];
  assert.equal(c.status, 'timedOut');
  assert.match(c.error, /^budget: /);
  assert.match(c.error, /with \d+ folders still to look in/);
  assert.ok(c.rows.length >= 1 && c.rows.length < 74, 'rows found before the stop are kept');
  for (const id of IDS) if (id !== 'newprog.files') assert.equal(r.checks[id].status, 'ok', id);
  // The check's whole budget (120 s in the contract) set to 300 ms.
  r = run({ faults: 'slow-folders,many-folders', script: tweaked(/budgetMs = 120000;/, 'budgetMs = 300;   ') });
  assertSound(r);
  c = r.checks['newprog.files'];
  assert.equal(c.status, 'timedOut');
  assert.match(c.error, /^budget: stopped after \d+ s/);
  // Without the tweak the same PC is searched to the end.
  r = run({ faults: 'many-folders' });
  assertSound(r);
  assert.equal(r.checks['newprog.files'].status, 'ok');
  assert.equal(r.checks['newprog.files'].rows.length, 74);
});

test('limits inside a check: too many events, too many files found, a long file, a short signature allowance', NEEDS_PWSH, () => {
  // More service-install records than are read: the check says so (it is not "ok"), and so does the drivers count.
  let r = run({ faults: 'many-7045', script: tweaked(/^\$EventMax\s+= \d+/m, '$EventMax = 5') });
  assertSound(r);
  let c = r.checks['newprog.services'];
  assert.equal(c.status, 'failed');
  assert.match(c.error, /^error: there are more than 5 service-installed events/);
  assert.ok(c.rows.length > 0);
  assert.equal(r.data.context.driverInstalls.status, 'failed');
  // With room for them all, the same PC gives every one.
  r = run({ faults: 'many-7045' });
  assertSound(r);
  assert.equal(r.checks['newprog.services'].status, 'ok');
  assert.equal(r.checks['newprog.services'].rows.length, 17);
  // The search stops remembering new files at its own cap; the list is marked as cut.
  r = run({ faults: 'many-files', script: tweaked(/^\$WalkMaxFound\s+= \d+/m, '$WalkMaxFound = 20') });
  assertSound(r);
  c = r.checks['newprog.files'];
  assert.equal(c.truncated, true);
  assert.ok(c.rows.length < 443);
  // A PCA file longer than is read: only its end is read, and a note says so.
  r = run({ script: tweaked(/^\$PcaMaxBytes\s+= \d+/m, '$PcaMaxBytes = 200') });
  const notes = assertSound(r);
  assert.ok(notes.some((n) => /^newprog\.pca: One of the files of this record is longer than/.test(n)), notes.join(' | '));
  // Three signature checks only: they go to the files with the customer's name for the program first.
  r = run({ script: tweaked(/^\$SigMaxFiles\s+= \d+/m, '$SigMaxFiles = 3') });
  assertSound(r);
  const checked = r.checks['newprog.files'].rows.filter((x) => x.sigStatus !== 'NotChecked').map((x) => leaf(x.path));
  assert.equal(checked.length, 3);
  assert.ok(checked.includes('Supremo.exe') && checked.includes('SupremoHelper.exe'));
  // The context stops asking when it is out of time, and says which parts are missing.
  r = run({ script: tweaked(/^\$ContextMaxMs\s+= \d+/m, '$ContextMaxMs = 0') });
  assertSound(r);
  assert.equal(r.data.context.status, 'failed');
  assert.match(r.data.context.error, /out of time/);
  assert.equal(r.data.context.clock.looksReliable, null);
  assert.deepEqual(statuses(r), ALL_OK);
});
