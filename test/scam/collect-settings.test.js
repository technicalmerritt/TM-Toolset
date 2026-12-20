'use strict';

// Scam recovery: tests of the "security settings" collector,
//   src/main/scam/collect-settings.ps1.
//
// Two kinds of test:
//   1. Static: the script text against the contract (schema.js). Always run.
//   2. Stubbed runs: the collector is run by PowerShell 7 against a FAKE
//      Windows (test/scam/ps-settings/harness.ps1 + stubs.ps1 + faults.ps1 +
//      fixture-*.ps1). These need `pwsh`: the path in TM_TEST_PWSH, or pwsh
//      on PATH. Without it they are skipped.
//
// WHAT A PASS HERE DOES NOT SHOW. No test in this file touches Windows. The
// registry, the files, the event logs, WMI and the Defender, firewall,
// BitLocker and device cmdlets are all fakes, and the host is PowerShell 7,
// not the Windows PowerShell 5.1 the app uses. The functions that talk to
// Windows directly (Invoke-TmBcdEnum, Read-TmFileBytes, Get-TmRegKeyTime,
// Test-TmIsAdmin, Get-TmShortcutTarget) are REPLACED by the stubs, so their
// own bodies are only parsed, never run. A pass shows the JSON shape, the
// status rules, the row rules and the input checks. Whether Windows answers
// the way the fakes do is a bench job (see the BENCH notes in the script).
//
// TM_TEST_PS_COVERAGE=<folder> makes every stubbed run record which lines of
// the collector ran (see test/scam/ps-settings/coverage.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const S = require(path.join(ROOT, 'src', 'main', 'scam', 'schema.js'));
const SCRIPT = path.join(ROOT, 'src', 'main', 'scam', 'collect-settings.ps1');
const SIBLING = path.join(ROOT, 'src', 'main', 'scam', 'collect-remote.ps1');
const STUBS = path.join(__dirname, 'ps-settings');
const HARNESS = path.join(STUBS, 'harness.ps1');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8');
const IDS = S.COLLECTORS.settings.checks;

// Synthetic: not a real account, PC or customer.
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const SVC = PROFILE + '\\AppData\\Roaming\\svc';
// The call was on 10 December 2026 at about 14:00 UTC; the scan is from midnight.
const INPUT = { sinceUtc: '2026-12-10T00:00:00Z', profileSid: SID, profilePath: PROFILE, toolName: 'supremo', mode: 'scan' };

// ---------------------------------------------------------------------------
// 1. Static tests
// ---------------------------------------------------------------------------

const code = (check) => (check.error === null ? null : check.error.split(':')[0]);
const noComments = SOURCE.replace(/^\s*#.*$/gm, '');

function block(source, begin, end) {
  const a = source.indexOf(begin);
  const b = source.indexOf(end);
  assert.ok(a >= 0 && b > a, 'the markers ' + begin + ' / ' + end + ' are missing');
  return source.slice(a, b);
}

test('collect-settings.ps1 passes the contract\'s collector lint (read-only, ASCII, no banned calls)', () => {
  assert.deepEqual(S.lintCollectorSource(SOURCE), []);
});

test('collect-settings.ps1 has LF line ends, no tabs and no trailing spaces', () => {
  assert.ok(!SOURCE.includes('\r'), 'CR found');
  assert.ok(!SOURCE.includes('\t'), 'tab found');
  const n = SOURCE.split('\n').findIndex((l) => /\s$/.test(l));
  assert.equal(n, -1, 'trailing space on line ' + (n + 1));
});

test('collect-settings.ps1 declares the contract\'s checks: same ids, order, budget, row cap, canBeEmpty and notApplicable', () => {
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
  assert.match(SOURCE, /^\$CollectorId\s+= 'settings'$/m);
});

test('collect-settings.ps1 carries the contract\'s settings table verbatim (S.psSettingsTable)', () => {
  const got = block(SOURCE, '# ==== settings-table-begin ====\n', '# ==== settings-table-end ====').slice('# ==== settings-table-begin ====\n'.length);
  assert.equal(got.trimEnd(), S.psSettingsTable('settings').trimEnd());
});

test('collect-settings.ps1 watches the contract\'s services and Defender events, in the same order', () => {
  const list = (name) => {
    const m = new RegExp('^\\$' + name + ' = @\\(([^)]*)\\)$', 'm').exec(SOURCE);
    assert.ok(m, 'no $' + name + ' line');
    return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
  };
  assert.deepEqual(list('WatchedServices'), Object.keys(S.WATCHED_SERVICES));
  assert.deepEqual(list('DefenderEventIds').map(Number), Array.from(S.DEFENDER_EVENT_IDS));
});

test('collect-settings.ps1 uses the same engine as the other collectors: its shared block is a byte-for-byte copy of collect-remote.ps1\'s',
  fs.existsSync(SIBLING) ? {} : { skip: 'collect-remote.ps1 is not in this checkout' }, () => {
    // If this fails, the block was changed in one file only. Copy the lines
    // between the two "shared" marks from collect-remote.ps1 into
    // collect-settings.ps1 (nothing else in the file changes) and run these tests again.
    const mine = block(SOURCE, '# ==== shared-begin ====', '# ==== shared-end ====');
    assert.equal(mine, block(fs.readFileSync(SIBLING, 'utf8'), '# ==== shared-begin ====', '# ==== shared-end ===='));
    assert.ok(mine.length > 5000, 'the shared block is suspiciously short');
  });

test('collect-settings.ps1 only reads: no command that changes a setting, a service, a device or a file', () => {
  assert.ok(!/reg(\.exe)?\s+load/i.test(SOURCE), 'reg load');
  assert.ok(!/Get-WmiObject|gwmi\b/i.test(SOURCE), 'Get-WmiObject (not in PowerShell 7, slower than CIM)');
  assert.ok(!/Start-Process|Invoke-Expression|\biex\b|Add-Type\b|Invoke-CimMethod|Invoke-WmiMethod/i.test(noComments), 'starts a program, runs text as code, compiles C# or calls a WMI method');
  assert.ok(!/FilterHashtable/.test(noComments), 'FilterHashtable (FilterXPath is used so the filter is not translated)');
  assert.ok(!/Win32_Product/i.test(noComments), 'Win32_Product');
  // The changing twins of every cmdlet the collector reads with.
  assert.ok(!/\b(Set|Add|Remove)-MpPreference\b|Update-MpSignature|Start-MpScan/i.test(noComments), 'changes Defender');
  assert.ok(!/\b(Set|New|Remove|Enable|Disable)-NetFirewall/i.test(noComments), 'changes the firewall');
  assert.ok(!/\b(Enable|Disable|Suspend|Resume|Lock|Unlock)-BitLocker|BackupToAAD|Add-BitLockerKeyProtector/i.test(noComments), 'changes BitLocker');
  assert.ok(!/\b(Enable|Disable)-PnpDevice|\b(Enable|Disable|Restart)-NetAdapter/i.test(noComments), 'changes a device');
  assert.ok(!/\b(Set|Start|Stop|Restart|Suspend)-Service\b|sc(\.exe)?\s+(config|start|stop)/i.test(noComments), 'changes a service');
  assert.ok(!/\b(Set|New|Remove|Rename|Clear|Copy|Move)-Item(Property)?\b|Set-Content|Add-Content|Out-File|Clear-RecycleBin/i.test(noComments), 'writes a file or the registry');
  assert.ok(!/OpenSubKey\([^)]*,\s*\$true|CreateSubKey|SetValue\(|DeleteValue|DeleteSubKey/i.test(noComments), 'opens a key for writing');
  // Native programs: only the boot settings tool, only to list.
  for (const line of noComments.split('\n')) {
    if (/bcdedit/i.test(line)) assert.match(line, /\/enum/, 'bcdedit used other than to list: ' + line.trim());
  }
  assert.ok(!/reagentc|manage-bde|wmic|netsh|auditpol/i.test(noComments), 'runs a native tool the collector does not need');
});

test('collect-settings.ps1 never asks for a secret: no recovery key, no protector id, no stored password', () => {
  assert.ok(!/RecoveryPassword\b(?!'?\))/.test(noComments.replace(/'RecoveryPassword'/g, '')), 'reads a BitLocker recovery password');
  assert.ok(!/\.RecoveryPassword|KeyProtectorId|\.KeyFile|ExternalKey|DefaultPassword|Get-BitLockerVolume\s+-MountPoint\s+\S+\s+\|\s*Select/i.test(noComments), 'reads a secret');
  assert.ok(!/@[A-Za-z0-9-]+\.(com|co\.uk|net|org)\b/.test(SOURCE), 'an email address that is not at .example');
});

test('the test PowerShell (harness, stubs, faults, fixtures) is ASCII and holds only made-up people and addresses', () => {
  const files = fs.readdirSync(STUBS).filter((n) => n.endsWith('.ps1')).map((n) => path.join(STUBS, n));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(text), path.basename(f) + ' has a character outside ASCII');
    for (const m of text.match(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
      assert.ok(/\.(example|invalid|test)$/.test(m), path.basename(f) + ' has an address that is not at .example');
    }
    for (const m of text.match(/https?:\/\/[A-Za-z0-9.-]+/g) || []) {
      // The event XML namespace is a name, not an address anything fetches.
      if (m === 'http://schemas.microsoft.com') continue;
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
    tweakDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-collect-settings-'));
    process.on('exit', () => { try { fs.rmSync(tweakDir, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
  }
  const file = path.join(tweakDir, 'collect-settings-' + fs.readdirSync(tweakDir).length + '.ps1');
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
  if (process.env.TM_TEST_PS_COVERAGE) env.TM_STUB_COVERAGE = path.join(process.env.TM_TEST_PS_COVERAGE, 'settings.lines');
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', o.script || SCRIPT, '-Fixture', o.fixture || 'sample-pc'],
    { env, encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const out = { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', data: null, checks: {}, calls: null };
  out.stderrLines = out.stderr.split(/\r?\n/).filter((l) => l !== '');
  // What the stubs were asked, in order (a test aid, not part of the collector).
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
function assertSound(r) {
  assert.equal(r.code, 0, 'exit code; stderr was: ' + r.stderr.slice(0, 600));
  assert.ok(r.data, 'stdout was not JSON: ' + r.stdout.slice(0, 300));
  assert.ok(r.stdout.trimStart().startsWith('{') && r.stdout.trimEnd().endsWith('}'), 'stdout holds something besides the JSON');
  assert.deepEqual(S.validateCollectorOutput(r.data), [], 'the contract\'s validator');
  // What main does with it: every check passes through settleChecks untouched.
  const settled = S.settleChecks('settings', r.data);
  assert.deepEqual(settled.map((c) => c.id), IDS);
  for (const c of settled) assert.equal(c.status, r.checks[c.id].status, c.id + ' changed status when settled: ' + c.error);
  for (const c of r.data.checks) {
    // CR-01: only 'ok' and 'empty' may have no error; the others must say why, starting with a known code.
    if (c.status === 'ok' || c.status === 'empty') assert.equal(c.error, null, c.id);
    else {
      assert.ok(typeof c.error === 'string' && c.error.length > 0, c.id + ' is ' + c.status + ' with no reason');
      assert.ok(Object.prototype.hasOwnProperty.call(S.FAIL_CODES, code(c)), c.id + ' gives a reason that does not start with a known code: ' + c.error);
      assert.equal(S.FAIL_CODES[code(c)].status, c.status, c.id + ': the code ' + code(c) + ' does not go with the status ' + c.status);
    }
    if (c.status === 'empty') { assert.equal(c.rows.length, 0); assert.ok(S.CHECKS[c.id].canBeEmpty, c.id + ' may never be empty'); }
    if (c.status === 'ok') assert.ok(c.rows.length > 0, c.id + ' is ok with no rows');
    assert.ok(Number.isInteger(c.ms) && c.ms >= 0, c.id + '.ms');
    assert.ok(c.rows.length <= S.CHECKS[c.id].maxRows, c.id + ' has more rows than its cap');
    for (const row of c.rows) for (const d of row.dates || []) assert.ok(S.isIsoUtc(d.utc), c.id + ' has a date that is not ISO UTC');
    // The account folder never appears in a reason or a note (it may in rows, which stay on the stick).
    assert.ok(!/Sam Carter/.test(c.error || ''), c.id + ' names the account folder in its reason');
    for (const n of c.notes || []) assert.ok(!/Sam Carter/.test(n), c.id + ' names the account folder in a note');
  }
  // stderr: progress lines (one per check, in order), nothing else.
  const steps = [];
  for (const l of r.stderrLines) {
    assert.ok(l.startsWith('@@STEP@@'), 'unexpected stderr line: ' + l.slice(0, 200));
    steps.push(l.slice(8));
  }
  assert.deepEqual(steps, IDS.map((id, n) => (n + 1) + '/' + IDS.length + ' ' + id));
  for (const [n, s] of steps.entries()) assert.deepEqual(S.parseStep(s), { n: n + 1, total: IDS.length, checkId: IDS[n] });
  // PowerShell's own bookkeeping never leaks into the result.
  assert.ok(!/PSPath|PSParentPath|PSComputerName|CimInstanceProperties/.test(r.stdout), 'PowerShell bookkeeping fields in the output');
  const notes = [];
  for (const c of r.data.checks) for (const n of c.notes || []) notes.push(c.id + ': ' + n);
  return notes;
}
const statuses = (r) => Object.fromEntries(r.data.checks.map((c) => [c.id.slice(9), c.status]));
const setting = (r, check, id, scope = 'machine') => r.checks[check].rows.find((x) => x.settingId === id && x.scope === scope);
const svc = (r, name) => r.checks['settings.services'].rows.find((x) => x.name === name);
const dates = (row, source) => row.dates.filter((d) => d.source === source).map((d) => d.utc);

const CLEAN = {
  windows: 'ok', defender: 'ok', exclusions: 'empty', defenderevents: 'empty', antivirus: 'ok', antivirushistory: 'ok', update: 'ok',
  services: 'ok', remote: 'ok', firewall: 'ok', smartscreen: 'ok', uac: 'ok', lockin: 'ok', blockedtools: 'empty', winlogon: 'ok',
  recovery: 'ok', boot: 'ok', safeboot: 'ok', encryption: 'ok', devices: 'empty', recyclebin: 'empty',
};
const SAMPLE = Object.assign({}, CLEAN, { exclusions: 'ok', defenderevents: 'ok', recyclebin: 'ok' });
const PROFILE_CHECKS = ['smartscreen', 'lockin', 'blockedtools', 'winlogon'];

// ---------- A clean PC ----------

test('clean PC: a sound result, every check ok or honestly empty, and the header facts', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  const notes = assertSound(r);
  assert.deepEqual(statuses(r), CLEAN);
  assert.deepEqual(notes, [
    'settings.defender: Read from Defender\'s own answers (its status and its settings).',
    'settings.exclusions: Defender\'s own list was read from its own answer (Get-MpPreference).',
  ]);
  assert.equal(r.data.collector, 'settings');
  assert.equal(r.data.input.sinceUtc, '2026-12-10T00:00:00.000Z');
  assert.equal(r.data.host.computerName, 'DESKTOP-7Q2K');
  assert.equal(r.data.host.isAdmin, true);
  assert.equal(r.data.host.osBuild, 26100);
  assert.deepEqual(r.data.profile, { sid: SID, path: PROFILE, pathExists: true, hiveLoaded: true });
});

test('clean PC: Windows, Defender and Security Center rows hold the facts as given, unjudged', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  const w = r.checks['settings.windows'].rows[0];
  assert.deepEqual(Object.assign({}, w, { dates: undefined }), {
    productName: 'Windows 10 Home', editionId: 'Core', displayVersion: '24H2', build: 26100, updateRevision: 2605, installationType: 'Client',
    sMode: false, smartAppControl: 'off', esuEligibility: null, dates: undefined,
  });
  assert.deepEqual(r.checks['settings.defender'].rows[0], {
    statusRead: true, serviceEnabled: true, antivirusEnabled: true, realTimeProtection: true, behaviourMonitor: true, downloadScanning: true,
    tamperProtection: true, runningMode: 'Normal', signatureAgeDays: 0, prefRealTimeOff: false, prefUnwantedAppBlocking: 1,
    policyDisableAntiSpyware: null, policyRealTimeOff: null, policyHideExclusions: null,
  });
  assert.deepEqual(r.checks['settings.antivirus'].rows, [{
    displayName: 'Windows Defender', instanceGuid: '{D68DDC3A-831F-4fae-9E44-DA132C1ACF46}', productState: 397568,
    productExe: 'windowsdefender://', reportingExe: '%ProgramFiles%\\Windows Defender\\MsMpeng.exe',
  }]);
  const h = r.checks['settings.antivirushistory'];
  assert.deepEqual(h.rows, [{ productName: 'Windows Defender', events: 2, dates: [{ utc: '2026-11-02T08:00:00.000Z', source: 'event-time' }, { utc: '2026-12-18T07:31:00.000Z', source: 'event-time' }] }]);
  assert.equal(h.coverageFrom, '2026-09-01T08:00:00.000Z');
  // An empty log since the date still says how far back it reaches (CR-01: empty is honest only with that).
  assert.equal(r.checks['settings.defenderevents'].coverageFrom, '2026-10-01T08:00:00.000Z');
  assert.equal(r.checks['settings.recyclebin'].coverageFrom, '2026-11-03T16:20:00.000Z');
  assert.equal(r.checks['settings.devices'].coverageFrom, '2026-07-01T08:00:00.000Z');
});

test('clean PC: one row per setting and scope, the value raw and unexpanded, absent values as not there', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  for (const id of ['settings.update', 'settings.remote', 'settings.smartscreen', 'settings.uac', 'settings.lockin', 'settings.winlogon', 'settings.recovery']) {
    const want = S.settingsTable('settings').filter((e) => e.check === id).map((e) => e.id + '/' + e.scope);
    assert.deepEqual(r.checks[id].rows.map((x) => x.settingId + '/' + x.scope), want, id);
  }
  // Not paused: every pause value absent, and the key's time kept.
  for (const row of r.checks['settings.update'].rows.filter((x) => x.settingId.startsWith('update.pause'))) {
    assert.deepEqual(Object.assign({}, row, { dates: undefined }), { settingId: row.settingId, scope: 'machine', present: false, valueKind: null, number: null, text: null, textCut: false, dates: undefined });
    assert.deepEqual(dates(row, 'reg-key-lastwrite'), ['2025-06-01T09:00:00.000Z']);
  }
  // A policy key that does not exist: not there, and no date at all.
  assert.deepEqual(setting(r, 'settings.update', 'update.policy-no-auto-update').dates, []);
  assert.deepEqual(Object.assign({}, setting(r, 'settings.remote', 'rdp.deny-connections'), { dates: undefined }),
    { settingId: 'rdp.deny-connections', scope: 'machine', present: true, valueKind: 'dword', number: 1, text: null, textCut: false, dates: undefined });
  // %SystemRoot% stays as written: expanding it would use the administrator's view.
  const dll = setting(r, 'settings.remote', 'rdp.service-dll');
  assert.equal(dll.valueKind, 'expand-string');
  assert.equal(dll.text, '%SystemRoot%\\System32\\termsrv.dll');
  assert.equal(setting(r, 'settings.smartscreen', 'smartscreen.explorer').text, 'Warn');
  // The default value of a key (an empty value name) counts as a setting too.
  assert.equal(setting(r, 'settings.smartscreen', 'smartscreen.edge-user', 'profile').number, 1);
  assert.equal(setting(r, 'settings.lockin', 'lockin.swap-mouse', 'profile').text, '0');
  assert.equal(setting(r, 'settings.winlogon', 'winlogon.userinit').text, 'C:\\Windows\\system32\\userinit.exe,');
});

test('clean PC: all sixteen watched services, in the contract\'s order, start mode from the registry, state from WMI', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  const rows = r.checks['settings.services'].rows;
  assert.deepEqual(rows.map((x) => x.name), Object.keys(S.WATCHED_SERVICES));
  assert.deepEqual(svc(r, 'sshd'), { name: 'sshd', installed: false, state: null, startMode: null, delayedStart: null, dates: [] });
  assert.deepEqual(svc(r, 'wscsvc'), { name: 'wscsvc', installed: true, state: 'running', startMode: 'auto', delayedStart: true, dates: [] });
  assert.deepEqual(svc(r, 'RemoteRegistry'), { name: 'RemoteRegistry', installed: true, state: 'stopped', startMode: 'disabled', delayedStart: false, dates: [] });
  // Dated by the start-type event that names the service in its fourth field, not by its text.
  assert.deepEqual(svc(r, 'BITS').dates, [{ utc: '2026-11-20T03:00:00.000Z', source: 'event-time' }]);
  assert.equal(r.checks['settings.services'].coverageFrom, '2026-08-01T08:00:00.000Z');
});

test('clean PC: firewall profiles, start-up settings, safe-mode list and BitLocker as Windows gives them', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  assert.deepEqual(r.checks['settings.firewall'].rows.map((x) => [x.profile, x.enabled, x.inbound, x.outbound, x.dates.length]),
    [['domain', true, 'block', 'allow', 1], ['private', true, 'block', 'allow', 1], ['public', true, 'block', 'allow', 1]]);
  assert.deepEqual(r.checks['settings.boot'].rows, [{ safeBoot: null, safeBootAlternateShell: null, recoveryEnabled: true, bootStatusPolicy: null, testSigning: null, integrityChecksOff: null, recoveryEnvironment: true }]);
  const sb = r.checks['settings.safeboot'].rows;
  assert.equal(sb.length, 7);
  // In the order Windows lists the subkeys (the fake lists them sorted, as Windows does).
  assert.deepEqual(sb.filter((x) => x.mode === 'network').map((x) => [x.name, x.kind]),
    [['AppMgmt', 'Service'], ['Netman', 'Service'], ['vmms', 'Service'], ['{4d36e967-e325-11ce-bfc1-08002be10318}', 'DiskDrive']]);
  assert.deepEqual(r.checks['settings.encryption'].rows, [{ mountPoint: 'C:', volumeType: 'OperatingSystem', volumeStatus: 'FullyDecrypted', protectionOn: false, locked: false, encryptedPercent: 0, protectorTypes: [] }]);
  // The boot settings tool was asked once, in its list-only form (the stub stands in for it).
  assert.equal(r.calls.filter((c) => c === 'bcd-enum').length, 1);
});

// ---------- The PC from the approved sample ----------

test('sample PC: the exclusion on the account\'s AppData\\Roaming folder, dated by its key and by Defender\'s own event', NEEDS_PWSH, () => {
  const r = run();
  assertSound(r);
  assert.deepEqual(statuses(r), SAMPLE);
  assert.deepEqual(r.checks['settings.exclusions'].rows, [{ kind: 'path', source: 'preference', value: SVC, dates: [{ utc: '2026-12-10T14:12:08.000Z', source: 'reg-key-lastwrite' }] }]);
  assert.deepEqual(r.checks['settings.defenderevents'].rows, [{
    eventId: 5007, oldValue: null, newValue: 'HKLM\\SOFTWARE\\Microsoft\\Windows Defender\\Exclusions\\Paths\\' + SVC + ' = 0x0',
    dates: [{ utc: '2026-12-10T14:12:08.000Z', source: 'event-time' }],
  }]);
});

test('sample PC: Windows Update paused, Remote Desktop on, Task Manager switched off for the account', NEEDS_PWSH, () => {
  const r = run();
  const exp = setting(r, 'settings.update', 'update.pause-expiry');
  assert.equal(exp.present, true);
  assert.equal(exp.valueKind, 'string');
  assert.equal(exp.text, '2027-01-14T14:15:40Z');
  assert.deepEqual(dates(exp, 'reg-key-lastwrite'), ['2026-12-10T14:15:40.000Z']);
  const rdp = setting(r, 'settings.remote', 'rdp.deny-connections');
  assert.equal(rdp.number, 0);
  assert.deepEqual(dates(rdp, 'reg-key-lastwrite'), ['2026-12-10T14:09:51.000Z']);
  assert.deepEqual(svc(r, 'TermService'), { name: 'TermService', installed: true, state: 'running', startMode: 'auto', delayedStart: false, dates: [{ utc: '2026-12-10T14:09:52.000Z', source: 'event-time' }] });
  const tm = setting(r, 'settings.lockin', 'lockin.task-manager', 'profile');
  assert.equal(tm.present, true);
  assert.equal(tm.number, 1);
  assert.deepEqual(dates(tm, 'reg-key-lastwrite'), ['2026-12-10T14:21:03.000Z']);
  assert.equal(setting(r, 'settings.lockin', 'lockin.task-manager', 'machine').present, false);
});

test('sample PC: the installer in the Recycle Bin, with when it was deleted and whether its content is still there', NEEDS_PWSH, () => {
  const r = run();
  const c = r.checks['settings.recyclebin'];
  // The old deletion (3 November) is before the date: it sets how far back the bin reaches, and is not listed.
  assert.equal(c.coverageFrom, '2026-11-03T16:20:00.000Z');
  assert.deepEqual(c.rows, [{
    drive: 'C:', recordName: '$IQ7K2M9.exe', originalPath: PROFILE + '\\Downloads\\RemoteHelperSetup.exe', sizeBytes: 4718592,
    isFolder: false, contentThere: true,
    dates: [{ utc: '2026-12-10T15:02:44.000Z', source: 'recycle-deleted' }, { utc: '2026-12-10T15:02:44.000Z', source: 'file-created' }],
  }]);
  // Only the small $I records were read, never a deleted file itself.
  assert.ok(r.calls.filter((x) => x.startsWith('bytes|')).every((x) => /\\\$I[^\\]*$/.test(x) || /ReAgent\.xml$/i.test(x)), r.calls.join(' '));
});

// ---------- Exclusions hidden from administrators ----------

test('exclusions hidden by policy: failed hidden-by-policy, never empty, and Defender\'s row shows the policy', NEEDS_PWSH, () => {
  const r = run({ faults: 'hide-exclusions' });
  assertSound(r);
  const c = r.checks['settings.exclusions'];
  assert.equal(c.status, 'failed');
  assert.equal(code(c), 'hidden-by-policy');
  assert.deepEqual(c.rows, []);
  assert.match(c.error, /whatever is on it still applies/);
  assert.equal(r.checks['settings.defender'].rows[0].policyHideExclusions, 1);
  assert.deepEqual(statuses(r), Object.assign({}, SAMPLE, { exclusions: 'failed' }));
});

test('exclusions hidden, shown only by Defender\'s placeholder text: still hidden-by-policy, the placeholder never a row', NEEDS_PWSH, () => {
  const r = run({ faults: 'hide-exclusions-text-only' });
  assertSound(r);
  const c = r.checks['settings.exclusions'];
  assert.equal(code(c), 'hidden-by-policy');
  assert.ok(!c.rows.some((x) => /^N\/A/.test(x.value)));
  assert.equal(r.checks['settings.defender'].rows[0].policyHideExclusions, null);
});

test('hide policy pushed by device management while Defender still lists one: failed, the row it did read kept', NEEDS_PWSH, () => {
  const r = run({ faults: 'hide-exclusions-mdm' });
  assertSound(r);
  const c = r.checks['settings.exclusions'];
  assert.equal(code(c), 'hidden-by-policy');
  assert.deepEqual(c.rows.map((x) => x.value), [SVC]);
});

test('exclusions set by policy are listed beside Defender\'s own, each with its source', NEEDS_PWSH, () => {
  const r = run({ faults: 'policy-exclusion' });
  assertSound(r);
  assert.deepEqual(r.checks['settings.exclusions'].rows.map((x) => [x.kind, x.source, x.value, x.dates[0].utc]), [
    ['path', 'preference', SVC, '2026-12-10T14:12:08.000Z'],
    ['process', 'policy', 'svchost32.exe', '2026-12-10T14:13:00.000Z'],
    ['extension', 'policy', '.ps1', '2026-12-10T14:13:00.000Z'],
  ]);
});

// ---------- Defender replaced by another antivirus ----------

test('another antivirus in charge: Defender silent reads as "could not read" (statusRead false, nulls), never as "off"', NEEDS_PWSH, () => {
  const r = run({ faults: 'other-av' });
  const notes = assertSound(r);
  assert.deepEqual(statuses(r), SAMPLE);
  const d = r.checks['settings.defender'].rows[0];
  assert.equal(d.statusRead, false);
  for (const f of ['serviceEnabled', 'antivirusEnabled', 'realTimeProtection', 'behaviourMonitor', 'downloadScanning', 'tamperProtection', 'runningMode', 'signatureAgeDays']) assert.equal(d[f], null, f);
  // Its own settings came from its registry key, and a note says so.
  assert.equal(d.prefRealTimeOff, true);
  assert.equal(d.prefUnwantedAppBlocking, 1);
  assert.ok(notes.includes('settings.defender: Defender\'s settings were read from the registry, because it did not answer (error).'), notes.join('\n'));
  assert.ok(notes.includes('settings.exclusions: Defender\'s own list was read from the registry, because it did not answer (error).'), notes.join('\n'));
  // The exclusion is still found, from the registry.
  assert.deepEqual(r.checks['settings.exclusions'].rows.map((x) => [x.source, x.value]), [['preference', SVC]]);
  assert.deepEqual(r.checks['settings.antivirus'].rows.map((x) => [x.displayName, x.productState]), [['Contoso Antivirus', 266240]]);
  // Every name Security Center has recorded, newest first, with its first and last event.
  assert.deepEqual(r.checks['settings.antivirushistory'].rows.map((x) => [x.productName, x.events, x.dates.map((t) => t.utc)]), [
    ['Windows Defender', 3, ['2026-11-02T08:00:00.000Z', '2026-12-18T07:31:00.000Z']],
    ['Contoso Antivirus', 2, ['2026-12-10T14:31:00.000Z', '2026-12-12T09:00:00.000Z']],
  ]);
  assert.equal(svc(r, 'WinDefend').state, 'stopped');
});

test('Defender in passive mode beside another antivirus: its own answer, passed on as given', NEEDS_PWSH, () => {
  const r = run({ faults: 'defender-passive' });
  assertSound(r);
  const d = r.checks['settings.defender'].rows[0];
  assert.equal(d.statusRead, true);
  assert.equal(d.runningMode, 'Passive Mode');
  assert.equal(d.realTimeProtection, false);
});

test('Defender\'s commands missing altogether: registry fallback, with a note naming the source', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-mp-cmdlets' });
  const notes = assertSound(r);
  assert.equal(r.checks['settings.defender'].rows[0].statusRead, false);
  assert.ok(notes.includes('settings.defender: Microsoft Defender\'s PowerShell commands are not on this PC, so its status could not be asked for.'));
  assert.ok(notes.includes('settings.defender: Defender\'s settings were read from the registry, because its PowerShell commands are not on this PC.'));
  assert.equal(r.checks['settings.exclusions'].status, 'ok');
});

// ---------- One check throwing ----------

test('one check throwing (BitLocker): that check failed with a coded reason, every other check as before', NEEDS_PWSH, () => {
  const r = run({ faults: 'bitlocker-throw' });
  assertSound(r);
  const c = r.checks['settings.encryption'];
  assert.equal(c.status, 'failed');
  assert.equal(code(c), 'error');
  assert.match(c.error, /BitLocker service did not answer/);
  assert.deepEqual(statuses(r), Object.assign({}, SAMPLE, { encryption: 'failed' }));
});

test('a part of a check throwing keeps the other parts: devices list fails, deleted devices still read', NEEDS_PWSH, () => {
  const r = run({ faults: 'pnp-throw,devices-off' });
  assertSound(r);
  const c = r.checks['settings.devices'];
  assert.equal(c.status, 'failed');
  assert.match(c.error, /^error: the list of devices: /);
  assert.deepEqual(c.rows.map((x) => [x.kind, x.instanceId]).sort(), [
    ['deleted', 'HID\\VID_04F3&PID_2A1C\\6&1B2C3D4E&0&0000'],
    ['disabled', 'PCI\\VEN_10EC&DEV_8168&SUBSYS_00000000&REV_15\\4&1A2B3C4D&0&00E4'],
  ]);
});

test('WMI, an event log and Security Center failing each fail only their own check, never "nothing found"', NEEDS_PWSH, () => {
  const r = run({ faults: 'cim-av-throw,cim-service-throw,winevent-throw:System,cim-disk-throw' });
  assertSound(r);
  assert.equal(r.checks['settings.antivirus'].status, 'failed');
  const s = r.checks['settings.services'];
  assert.equal(s.status, 'failed');
  assert.match(s.error, /whether each service is running/);
  assert.match(s.error, /the System log/);
  // The start modes were still read; the state is null, not "stopped".
  assert.equal(s.rows.length, 16);
  assert.equal(svc(r, 'TermService').startMode, 'auto');
  assert.equal(svc(r, 'TermService').state, null);
  assert.equal(r.checks['settings.recyclebin'].status, 'failed');
  assert.equal(r.checks['settings.update'].status, 'ok');
});

test('a log that is not there is source-off (failed), not empty', NEEDS_PWSH, () => {
  const r = run({ faults: 'winevent-nolog:Microsoft-Windows-Windows Defender/Operational,winevent-nolog:Application' });
  assertSound(r);
  assert.equal(code(r.checks['settings.defenderevents']), 'source-off');
  assert.equal(code(r.checks['settings.antivirushistory']), 'source-off');
});

test('a subkey Windows will not open is counted and fails the check, with the rows that could be read', NEEDS_PWSH, () => {
  const r = run({ faults: 'subkey-throw:safeboot\\minimal\\vmms' });
  assertSound(r);
  const c = r.checks['settings.safeboot'];
  assert.equal(code(c), 'access-denied');
  assert.match(c.error, /1 safe-mode entries could not be opened/);
  assert.equal(c.rows.length, 6);
});

test('registry key times unreadable everywhere: the dated checks say so instead of passing undated', NEEDS_PWSH, () => {
  const r = run({ faults: 'regtime-broken' });
  assertSound(r);
  for (const id of ['update', 'remote', 'lockin', 'safeboot']) {
    assert.equal(r.checks['settings.' + id].status, 'failed', id);
    assert.match(r.checks['settings.' + id].error, /registry key times could not be read/, id);
  }
});

// ---------- The account's hive not loaded ----------

test('account not signed in: the account\'s settings are left out (never "not there") and those checks fail hive-not-loaded', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-hive' });
  assertSound(r);
  assert.equal(r.data.profile.hiveLoaded, false);
  const want = Object.assign({}, SAMPLE);
  for (const id of PROFILE_CHECKS) want[id] = 'failed';
  assert.deepEqual(statuses(r), want);
  for (const id of PROFILE_CHECKS) {
    const c = r.checks['settings.' + id];
    assert.equal(code(c), 'hive-not-loaded', id);
    assert.ok(!c.rows.some((x) => x.scope === 'profile'), id + ' has a row for the account');
  }
  // The machine rows were still read.
  assert.equal(r.checks['settings.lockin'].rows.length, S.settingsTable('settings').filter((e) => e.check === 'settings.lockin' && e.scope === 'machine').length);
  // The Recycle Bin is found by the account's SID, so it does not need the hive.
  assert.equal(r.checks['settings.recyclebin'].rows.length, 1);
  // Nothing was ever asked of the account's hive.
  assert.ok(!r.calls.some((x) => x.startsWith('getvalue|hkey_users\\')), 'a value was read from HKEY_USERS');
});

test('the account\'s settings are read from HKEY_USERS\\<SID>, never from the administrator\'s HKEY_CURRENT_USER', NEEDS_PWSH, () => {
  const r = run();
  const users = r.calls.filter((x) => x.startsWith('getvalue|hkey_users\\'));
  assert.ok(users.length > 0);
  assert.ok(users.every((x) => x.startsWith('getvalue|hkey_users\\' + SID.toLowerCase() + '\\')), users.join('\n'));
  assert.ok(!r.calls.some((x) => /hkey_current_user/i.test(x)));
});

test('Windows 10: the extended-updates hint read from the account\'s hive; without the hive, settings.windows fails but keeps its row', NEEDS_PWSH, () => {
  const r = run({ faults: 'windows10' });
  assertSound(r);
  assert.equal(r.checks['settings.windows'].rows[0].build, 19045);
  assert.equal(r.checks['settings.windows'].rows[0].esuEligibility, 3);
  const n = run({ faults: 'windows10,no-hive' });
  assertSound(n);
  const w = n.checks['settings.windows'];
  assert.equal(code(w), 'hive-not-loaded');
  assert.equal(w.rows[0].esuEligibility, null);
  assert.equal(w.rows[0].build, 19045);
});

// ---------- Constrained Language, self-test, bad input ----------

test('Constrained Language: every check failed constrained-language, one JSON object, exit 0', NEEDS_PWSH, () => {
  const r = run({ env: { TM_STUB_CLM: '1' } });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  assert.equal(r.data.host.languageMode, 'ConstrainedLanguage');
  assert.deepEqual(r.data.checks.map((c) => c.id), IDS);
  for (const c of r.data.checks) {
    assert.equal(c.status, 'failed');
    assert.equal(code(c), 'constrained-language');
    assert.deepEqual(c.rows, []);
  }
});

test('self-test: every check skipped (selftest), nothing read', NEEDS_PWSH, () => {
  const r = run({ input: { mode: 'selftest' } });
  assertSound(r);
  for (const c of r.data.checks) { assert.equal(c.status, 'skipped'); assert.equal(code(c), 'selftest'); }
  assert.ok(!r.calls.some((x) => x === 'bcd-enum' || x.startsWith('Get-Mp') || x.startsWith('bytes|')), r.calls.join(' '));
});

test('bad scan settings stop the script before anything is read: exit 1 and one @@FATAL@@ line, no JSON', NEEDS_PWSH, () => {
  for (const raw of [null, '{"profileSid":"S-1-5-18","sinceUnixMs":1797638400000,"profilePath":"C:\\\\Users\\\\x"}', 'not json',
    JSON.stringify({ profileSid: SID, sinceUnixMs: 1797638400000, profilePath: PROFILE, extra: 1 })]) {
    const r = run({ rawInput: raw });
    assert.equal(r.code, 1, String(raw));
    assert.equal(r.data, null);
    assert.ok(r.stderrLines.some((l) => l.startsWith('@@FATAL@@')), r.stderr);
    assert.ok(!r.stderrLines.some((l) => l.startsWith('@@STEP@@')));
  }
});

// ---------- Secrets ----------

test('BitLocker: protector TYPES only; the recovery password is never asked for and never in the output', NEEDS_PWSH, () => {
  const r = run({ faults: 'bitlocker-on' });
  assertSound(r);
  assert.deepEqual(r.checks['settings.encryption'].rows, [
    { mountPoint: 'C:', volumeType: 'OperatingSystem', volumeStatus: 'FullyEncrypted', protectionOn: true, locked: false, encryptedPercent: 100, protectorTypes: ['Tpm', 'RecoveryPassword'] },
    { mountPoint: 'D:', volumeType: 'Data', volumeStatus: 'FullyEncrypted', protectionOn: false, locked: true, encryptedPercent: 100, protectorTypes: ['Password'] },
  ]);
  assert.ok(!r.calls.includes('RecoveryPassword'), 'the stub recorded a read of the recovery password');
  assert.ok(!/102030-405060/.test(r.stdout + r.stderr), 'the recovery password reached the output');
  assert.ok(!/00000000-0000-4000-8000-000000000009/.test(r.stdout), 'a key protector id in the output');
});

test('BitLocker commands missing (Windows Home): settings.encryption skipped not-applicable', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-bitlocker' });
  assertSound(r);
  assert.equal(r.checks['settings.encryption'].status, 'skipped');
  assert.equal(code(r.checks['settings.encryption']), 'not-applicable');
});

test('Windows Server: settings.antivirus skipped not-applicable (no Security Center there)', NEEDS_PWSH, () => {
  const r = run({ faults: 'server' });
  assertSound(r);
  assert.equal(r.checks['settings.antivirus'].status, 'skipped');
  assert.match(r.checks['settings.antivirus'].error, /^not-applicable: Windows Security Center is not part of Windows Server$/);
});

// ---------- Row shapes and other scenarios ----------

test('every kind of registry value: binary as upper-case hex, multi-line text, unsigned DWORDs, 64-bit numbers, long text cut', NEEDS_PWSH, () => {
  const r = run({ faults: 'value-kinds' });
  assertSound(r);
  const map = setting(r, 'settings.lockin', 'lockin.keyboard-remap');
  assert.deepEqual([map.valueKind, map.number, map.text, map.textCut], ['binary', 20, '00000000000000000200000000003A0000000000', false]);
  const big = setting(r, 'settings.recovery', 'recovery.syskey-mode');
  assert.deepEqual([big.valueKind, big.number, big.text.length, big.textCut], ['binary', 600, 1024, true]);
  const multi = setting(r, 'settings.winlogon', 'winlogon.legal-text-old');
  assert.deepEqual([multi.valueKind, multi.text], ['multi-string', 'Line one\nLine two']);
  assert.equal(setting(r, 'settings.remote', 'assist.allow-full-control').number, 4294967295);
  const q = setting(r, 'settings.recovery', 'recovery.restore-interval');
  assert.deepEqual([q.valueKind, q.number], ['qword', 8589934592]);
  const saver = setting(r, 'settings.lockin', 'lockin.screensaver', 'profile');
  assert.deepEqual([saver.text.length, saver.textCut], [S.SETTING_TEXT_MAX_CHARS, true]);
  assert.equal(setting(r, 'settings.winlogon', 'winlogon.legal-caption').text, 'Microsoft Security Alert');
});

test('blocked programs: debuggers in both registry views, a program started on exit, DisallowRun for the PC and the account', NEEDS_PWSH, () => {
  const r = run({ faults: 'blocked-tools' });
  assertSound(r);
  const rows = r.checks['settings.blockedtools'].rows.map((x) => [x.kind, x.scope, x.location, x.target, x.command]);
  assert.deepEqual(rows, [
    ['ifeo-debugger', 'machine', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe', 'taskmgr.exe', 'C:\\Windows\\System32\\systray.exe'],
    ['ifeo-debugger', 'machine', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe', 'taskmgr.exe', 'C:\\Windows\\System32\\systray.exe'],
    ['silent-exit-monitor', 'machine', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SilentProcessExit\\regedit.exe', 'regedit.exe', SVC + '\\watch.exe'],
    ['disallow-run', 'machine', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\DisallowRun', 'mbam.exe', null],
    ['disallow-run', 'profile', 'HKEY_USERS\\' + SID + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\DisallowRun', 'taskmgr.exe', null],
    ['disallow-run', 'profile', 'HKEY_USERS\\' + SID + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\DisallowRun', 'regedit.exe', null],
  ]);
  assert.equal(setting(r, 'settings.lockin', 'lockin.disallow-run', 'profile').number, 1);
});

test('firewall: a profile switched off; read from the registry with a policy winning; a profile Windows did not give', NEEDS_PWSH, () => {
  const off = run({ faults: 'firewall-public-off' });
  assertSound(off);
  assert.deepEqual(off.checks['settings.firewall'].rows.find((x) => x.profile === 'public'), { profile: 'public', enabled: false, inbound: 'allow', outbound: 'allow', dates: [{ utc: '2025-06-01T09:00:00.000Z', source: 'reg-key-lastwrite' }] });
  const reg = run({ faults: 'no-firewall-cmdlet,firewall-registry-policy' });
  const notes = assertSound(reg);
  assert.ok(notes.includes('settings.firewall: The firewall\'s PowerShell commands are not on this PC, so its profiles were read from the registry.'));
  assert.deepEqual(reg.checks['settings.firewall'].rows.map((x) => [x.profile, x.enabled, x.inbound, x.outbound]),
    [['domain', true, 'not-configured', 'not-configured'], ['private', true, 'not-configured', 'not-configured'], ['public', false, 'block', 'not-configured']]);
  const thr = run({ faults: 'firewall-throw' });
  assertSound(thr);
  assert.equal(thr.checks['settings.firewall'].status, 'ok');
  const miss = run({ faults: 'firewall-missing-profile' });
  assertSound(miss);
  assert.equal(miss.checks['settings.firewall'].status, 'failed');
  assert.equal(miss.checks['settings.firewall'].rows.find((x) => x.profile === 'domain').enabled, null);
});

test('start-up settings: safe mode forced on, with the remote tool\'s service allowed in safe mode', NEEDS_PWSH, () => {
  const r = run({ faults: 'safeboot-on' });
  assertSound(r);
  assert.deepEqual(r.checks['settings.boot'].rows, [{ safeBoot: 'Network', safeBootAlternateShell: false, recoveryEnabled: false, bootStatusPolicy: 'IgnoreAllFailures', testSigning: null, integrityChecksOff: null, recoveryEnvironment: true }]);
  assert.deepEqual(r.checks['settings.safeboot'].rows.find((x) => x.name === 'RemoteHelper'), { mode: 'network', name: 'RemoteHelper', kind: 'Service', dates: [{ utc: '2026-12-10T14:40:00.000Z', source: 'reg-key-lastwrite' }] });
});

test('start-up settings: the tool refusing (error, or access-denied without admin), output not understood, translated words, recovery file', NEEDS_PWSH, () => {
  const f = run({ faults: 'bcd-fails' });
  assertSound(f);
  assert.match(f.checks['settings.boot'].error, /^error: the start-up settings could not be read \(Windows' boot settings tool ended with code 1\)$/);
  // The recovery file was still read.
  assert.equal(f.checks['settings.boot'].rows[0].recoveryEnvironment, true);
  const na = run({ faults: 'bcd-fails,not-admin' });
  assertSound(na);
  assert.equal(code(na.checks['settings.boot']), 'access-denied');
  const g = run({ faults: 'bcd-garbage' });
  assertSound(g);
  assert.match(g.checks['settings.boot'].error, /not laid out as expected/);
  const de = run({ faults: 'bcd-german' });
  const notes = assertSound(de);
  assert.equal(de.checks['settings.boot'].status, 'ok');
  assert.equal(de.checks['settings.boot'].rows[0].recoveryEnabled, null);
  assert.ok(notes.some((n) => /words this check does not know/.test(n)));
  const off = run({ faults: 'reagent-off' });
  assertSound(off);
  assert.equal(off.checks['settings.boot'].rows[0].recoveryEnvironment, false);
  for (const fault of ['no-reagent', 'reagent-locked']) {
    const x = run({ faults: fault });
    const n = assertSound(x);
    assert.equal(x.checks['settings.boot'].status, 'ok', fault);
    assert.equal(x.checks['settings.boot'].rows[0].recoveryEnvironment, null, fault);
    assert.ok(n.some((t) => t.startsWith('settings.boot: Windows\' recovery settings file')), fault);
  }
});

test('safe-mode list missing: canary-failed, not empty', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-safeboot-network' });
  assertSound(r);
  assert.equal(code(r.checks['settings.safeboot']), 'canary-failed');
});

test('devices switched off now and deleted since the date (one row per device, each deletion dated)', NEEDS_PWSH, () => {
  const r = run({ faults: 'devices-off' });
  assertSound(r);
  assert.deepEqual(r.checks['settings.devices'].rows, [
    { kind: 'disabled', instanceId: 'USB\\VID_0C45&PID_6713\\5&3A1B2C3D&0&7', name: 'Integrated Webcam', deviceClass: 'Camera', problemCode: 22, dates: [] },
    { kind: 'disabled', instanceId: 'PCI\\VEN_10EC&DEV_8168&SUBSYS_00000000&REV_15\\4&1A2B3C4D&0&00E4', name: 'Realtek PCIe GbE Family Controller', deviceClass: 'Net', problemCode: null, dates: [] },
    // Oldest first since the fix-and-join step (review ADV2-03): the device log is
    // read from the chosen date forwards, so a cap drops the newest removals,
    // never the ones nearest the scam. This test used to expect newest first.
    { kind: 'deleted', instanceId: 'HID\\VID_04F3&PID_2A1C\\6&1B2C3D4E&0&0000', name: null, deviceClass: null, problemCode: null,
      dates: [{ utc: '2026-12-10T14:35:00.000Z', source: 'event-time' }, { utc: '2026-12-10T14:36:00.000Z', source: 'event-time' }] },
  ]);
});

test('Recycle Bin: version-1 records, a deleted folder, a second drive, content already gone', NEEDS_PWSH, () => {
  const r = run({ faults: 'recycle-v1,recycle-folder,second-drive' });
  assertSound(r);
  const rows = r.checks['settings.recyclebin'].rows.map((x) => [x.drive, x.originalPath, x.sizeBytes, x.isFolder, x.contentThere]);
  assert.deepEqual(rows.sort(), [
    ['C:', PROFILE + '\\Desktop\\notes.txt', 120, null, false],
    ['C:', PROFILE + '\\Downloads\\RemoteHelperSetup.exe', 4718592, false, true],
    ['C:', PROFILE + '\\Pictures\\Holiday', 0, true, true],
    ['D:', 'D:\\Backups\\photos.zip', 1048576, null, false],
  ].sort());
  const gone = run({ faults: 'recycle-emptied-content' });
  assertSound(gone);
  assert.equal(gone.checks['settings.recyclebin'].rows[0].contentThere, false);
});

test('Recycle Bin: a record that cannot be read, a bin Windows will not open, no bin, no drive', NEEDS_PWSH, () => {
  const bad = run({ faults: 'recycle-bad' });
  assertSound(bad);
  assert.match(bad.checks['settings.recyclebin'].error, /^error: 1 Recycle Bin records could not be read/);
  assert.equal(bad.checks['settings.recyclebin'].rows.length, 1);
  const locked = run({ faults: 'recycle-locked' });
  assertSound(locked);
  assert.equal(code(locked.checks['settings.recyclebin']), 'access-denied');
  // The account never deleted anything on this PC: no bin folder, honestly empty.
  const none = run({ faults: 'no-recycle' });
  assertSound(none);
  assert.equal(none.checks['settings.recyclebin'].status, 'empty');
  const nod = run({ faults: 'no-drives' });
  assertSound(nod);
  assert.equal(code(nod.checks['settings.recyclebin']), 'canary-failed');
});

test('caps: Defender events past the row cap are truncated; one service keeps only its newest 50 dates', NEEDS_PWSH, () => {
  const r = run({ faults: 'defender-many-events,service-many-changes' });
  assertSound(r);
  const c = r.checks['settings.defenderevents'];
  assert.equal(c.status, 'ok');
  assert.equal(c.truncated, true);
  assert.equal(c.rows.length, S.CHECKS['settings.defenderevents'].maxRows);
  const wu = svc(r, 'wuauserv');
  assert.equal(wu.dates.length, 50);
  // Since the fix-and-join step (review ADV2-02) the changes since the chosen
  // date are read oldest first, so the 50 kept are the EARLIEST (nearest the
  // scam), not the newest. This test used to expect 00:59 first.
  assert.equal(wu.dates[0].utc, '2026-12-11T00:00:00.000Z');
  assert.equal(wu.dates[49].utc, '2026-12-11T00:49:00.000Z');
});

test('the start-type event without named fields: its fourth data field names the service', NEEDS_PWSH, () => {
  const r = run({ faults: 'service-event-no-names' });
  assertSound(r);
  assert.deepEqual(svc(r, 'RemoteRegistry').dates, [{ utc: '2026-12-10T14:11:00.000Z', source: 'event-time' }]);
  const n = run({ faults: 'no-termservice' });
  assertSound(n);
  assert.deepEqual(svc(n, 'TermService'), { name: 'TermService', installed: false, state: null, startMode: null, delayedStart: null, dates: [{ utc: '2026-12-10T14:09:52.000Z', source: 'event-time' }] });
});

test('S mode and Smart App Control: absent is "not known", never "off"; 1 is enforce', NEEDS_PWSH, () => {
  const none = run({ faults: 'no-ci-values' });
  assertSound(none);
  assert.deepEqual([none.checks['settings.windows'].rows[0].sMode, none.checks['settings.windows'].rows[0].smartAppControl], [null, null]);
  const on = run({ faults: 'smart-app-control-on' });
  assertSound(on);
  assert.equal(on.checks['settings.windows'].rows[0].smartAppControl, 'enforce');
  const gone = run({ faults: 'no-version-key' });
  assertSound(gone);
  assert.equal(code(gone.checks['settings.windows']), 'canary-failed');
});

test('32-bit PowerShell on 64-bit Windows: every check that reads the machine registry or System32 fails instead of passing', NEEDS_PWSH, () => {
  const r = run({ faults: 'wow64' });
  assertSound(r);
  for (const id of ['windows', 'defender', 'exclusions', 'update', 'services', 'remote', 'firewall', 'smartscreen', 'uac', 'lockin', 'blockedtools', 'winlogon', 'recovery', 'boot', 'safeboot']) {
    assert.equal(r.checks['settings.' + id].status, 'failed', id);
    assert.match(r.checks['settings.' + id].error, /32-bit program on 64-bit Windows/, id);
  }
  assert.equal(r.checks['settings.recyclebin'].status, 'ok');
});

test('a check over its time budget is timedOut (budget), keeping what it read', NEEDS_PWSH, () => {
  const script = tweaked(/(@\{ id = 'settings\.lockin'; +budgetMs = )\d+/, '$10');
  const r = run({ script });
  assert.equal(r.code, 0);
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  const c = r.checks['settings.lockin'];
  assert.equal(c.status, 'timedOut');
  assert.equal(code(c), 'budget');
  assert.equal(r.checks['settings.uac'].status, 'ok');
});

test('Security Center history past its event cap: truncated, with a note saying older products may be missing', NEEDS_PWSH, () => {
  const script = tweaked(/^\$AvHistoryMaxEvents = \d+/m, '$AvHistoryMaxEvents = 1');
  const r = run({ script, faults: 'other-av' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  const c = r.checks['settings.antivirushistory'];
  assert.equal(c.status, 'ok');
  assert.equal(c.truncated, true);
  assert.deepEqual(c.rows.map((x) => [x.productName, x.events]), [['Windows Defender', 1]]);
  assert.ok(c.notes.some((n) => /Only the newest 1 Security Center events were read/.test(n)));
});
