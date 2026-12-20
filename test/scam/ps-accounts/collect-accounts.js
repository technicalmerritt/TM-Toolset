'use strict';

// Scam recovery: tests of the "accounts and network" collector,
//   src/main/scam/collect-accounts.ps1.
//
// Loaded by test/scam/collect-accounts.test.js, so `node --test test/scam/` runs it.
//
// Two kinds of test:
//   1. Static: the script text against the contract (schema.js). Always run.
//   2. Stubbed runs: the collector is run by PowerShell 7 against a FAKE
//      Windows (harness.ps1 + stubs.ps1 + fixture-*.ps1 beside this file).
//      These need `pwsh`: the path in TM_TEST_PWSH, or pwsh on PATH. Without
//      it they are skipped.
//
// WHAT A PASS HERE DOES NOT SHOW. No test in this file touches Windows. The
// registry, the file system, the event logs, the accounts, the groups, the
// audit tool and the clock are all fakes, and the host is PowerShell 7, not
// the Windows PowerShell 5.1 the app uses. The functions that talk to Windows
// directly (Get-TmRegKeyTime, Test-TmIsAdmin, Get-TmCurrentSid,
// Resolve-TmSidName, Get-TmGroupMembersAdsi, Invoke-TmAuditpol,
// Read-TmFileHead) are REPLACED by the stubs, so their own bodies are only
// parsed, never run. Get-LocalUser, Get-LocalGroupMember, Get-WinEvent and
// Get-CimInstance are fakes too. A pass shows the JSON shape, the status
// rules, the date rules, the SID matching, the secret handling and the input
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
const SCRIPT = path.join(ROOT, 'src', 'main', 'scam', 'collect-accounts.ps1');
const SIBLING = path.join(ROOT, 'src', 'main', 'scam', 'collect-remote.ps1');
const HARNESS = path.join(__dirname, 'harness.ps1');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8');
const IDS = S.COLLECTORS.accounts.checks;

// Synthetic: not a real account, PC or customer.
const DOM = 'S-1-5-21-1111111111-2222222222-3333333333';
const SID = DOM + '-1001';
const SUPPORT = DOM + '-1003';
const PAT = DOM + '-1002';
const OTHER_DOMAIN = 'S-1-5-21-9999999999-8888888888-7777777777-1105';
const PROFILE = 'C:\\Users\\Sam Carter';
// The call was on Thursday 10 December 2026 at about 14:00 UTC; the scan is
// from a day before.
const INPUT = { sinceUtc: '2026-12-09T14:00:00Z', profileSid: SID, profilePath: PROFILE, mode: 'scan' };
// The auto-logon password stored by the scammer in the fake registry. It must
// never be read, let alone printed.
const CANARY = 'Canary-Pw-48213!';

// ---------------------------------------------------------------------------
// 1. Static tests
// ---------------------------------------------------------------------------

function sharedBlock(source) {
  const a = source.indexOf('# ==== shared-begin ====');
  const b = source.indexOf('# ==== shared-end ====');
  assert.ok(a >= 0 && b > a, 'the shared block markers are missing');
  return source.slice(a, b);
}
const code0 = (text) => text.replace(/^\s*#.*$/gm, '');

test('collect-accounts.ps1 passes the contract\'s collector lint (read-only, ASCII, no banned calls)', () => {
  assert.deepEqual(S.lintCollectorSource(SOURCE), []);
});

test('collect-accounts.ps1 has LF line ends, no tabs and no trailing spaces', () => {
  assert.ok(!SOURCE.includes('\r'), 'CR found');
  assert.ok(!SOURCE.includes('\t'), 'tab found');
  const n = SOURCE.split('\n').findIndex((l) => /\s$/.test(l));
  assert.equal(n, -1, 'trailing space on line ' + (n + 1));
});

test('collect-accounts.ps1 declares the contract\'s checks: same ids, order, budget, row cap and canBeEmpty', () => {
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
  assert.match(SOURCE, /^\$CollectorId\s+= 'accounts'$/m);
});

test('collect-accounts.ps1 carries the contract\'s settings table, unchanged, between its markers', () => {
  const a = SOURCE.indexOf('# ==== settings-table-begin ====');
  const b = SOURCE.indexOf('# ==== settings-table-end ====');
  assert.ok(a >= 0 && b > a, 'the settings table markers are missing');
  const between = SOURCE.slice(SOURCE.indexOf('\n', a) + 1, b);
  assert.equal(between.trimEnd(), S.psSettingsTable('accounts').trimEnd());
});

test('collect-accounts.ps1 asks Windows for the contract\'s lists: event numbers, logon kinds, groups, audit settings, browsers', () => {
  const list = (name) => {
    const m = new RegExp('^\\$' + name + '\\s*= @\\(([^)]*)\\)', 'm').exec(SOURCE);
    assert.ok(m, 'no $' + name + ' line');
    return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter((s) => s !== '');
  };
  assert.deepEqual(list('AccountEventIds').map(Number), Array.from(S.ACCOUNT_EVENT_IDS));
  assert.deepEqual(list('SigninTypes').map(Number), Array.from(S.SIGNIN_LOGON_TYPES));
  assert.deepEqual(list('WatchedGroups'), Object.keys(S.WATCHED_GROUPS));
  for (const guid of Object.keys(S.AUDIT_SUBCATEGORIES)) assert.ok(SOURCE.includes("'" + guid + "'"), 'audit setting ' + guid + ' is not asked for');
  for (const [, b] of Object.entries(S.EXTENSION_BROWSERS)) {
    assert.ok(SOURCE.includes("'" + b.userData.replace(/\\/g, '\\') + "'"), b.userData);
    assert.ok(SOURCE.includes(b.forcelistKey), b.forcelistKey);
  }
  for (const [log, ids] of Object.entries(S.REMOTE_SIGNIN_EVENTS)) for (const id of ids) assert.match(SOURCE, new RegExp("key = '" + log + "'[^\\n]*\\b" + id + '\\b'), log + ' ' + id);
  assert.match(SOURCE, /\$PermissionsMax\s+= 200\b/);
  assert.equal(S.EXTENSION_PERMISSIONS_MAX, 200);
});

test('collect-accounts.ps1 never names what the contract bans, even in a form the lint would miss', () => {
  const code = code0(SOURCE);
  assert.ok(!/reg(\.exe)?\s+load/i.test(code), 'reg load');
  assert.ok(!/Get-WmiObject|gwmi\b/i.test(code), 'Get-WmiObject');
  assert.ok(!/Start-Process|Invoke-Expression|\biex\b|Add-Type\b/i.test(code), 'starts a program, runs text as code or compiles C#');
  assert.ok(!/FilterHashtable/.test(code), 'FilterHashtable (FilterXPath is used so the filter is not translated)');
  assert.ok(!/Win32_Product/i.test(code), 'Win32_Product');
  assert.ok(!/(?<!Exception)\.Message\b/.test(code), 'event Message text (an exception\'s own Message is fine)');
  assert.ok(!/@[A-Za-z0-9-]+\.(com|co\.uk|net|org)\b/.test(SOURCE), 'an email address that is not at .example');
  // The secrets: never read, so never named as something to read.
  assert.ok(!/Get-Val\w*\s+[^\n]*DefaultPassword/i.test(code), 'the auto-logon password is read');
  assert.ok(!/Login Data|Web Data|Cookies|\.sqlite|\.ldb\b|Local State/i.test(code), 'a browser database or key file is named');
  assert.ok(!/netsh\s+wlan|keyMaterial|LsaRetrievePrivateData|CredEnumerate|cmdkey/i.test(code), 'a stored-credential or Wi-Fi key tool is named');
  assert.ok(!/HKCU:|HKEY_CURRENT_USER|\$env:APPDATA|\$env:LOCALAPPDATA|\$env:USERPROFILE/i.test(code), 'the elevated administrator\'s own registry or folders');
  assert.ok(!/\$ErrorActionPreference\s*=\s*'Continue'[^\n]*\n(?![\s\S]*LASTEXITCODE)/.test(code), 'a native command whose exit code is not checked');
});

test('collect-accounts.ps1 uses the same engine as the other collectors: its shared block is a byte-for-byte copy of collect-remote.ps1\'s',
  fs.existsSync(SIBLING) ? {} : { skip: 'collect-remote.ps1 is not in this checkout' }, () => {
    // If this fails, the block was changed in one file only. Copy the lines
    // between the two "shared" marks from collect-remote.ps1 into
    // collect-accounts.ps1 (nothing else in the file changes) and run these tests again.
    assert.equal(sharedBlock(SOURCE), sharedBlock(fs.readFileSync(SIBLING, 'utf8')));
    assert.ok(sharedBlock(SOURCE).length > 5000, 'the shared block is suspiciously short');
  });

test('the test PowerShell (harness, stubs, fixtures) is ASCII and holds only made-up people and addresses', () => {
  const files = fs.readdirSync(__dirname).filter((n) => n.endsWith('.ps1')).map((n) => path.join(__dirname, n));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(text), path.basename(f) + ' has a character outside ASCII');
    for (const m of text.match(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
      assert.ok(/\.(example|invalid|test)$/.test(m), path.basename(f) + ' has an address that is not at .example');
    }
    for (const m of text.match(/https?:\/\/[A-Za-z0-9.-]+/g) || []) {
      // The event XML's own namespace names are names, not addresses anything is fetched from.
      if (/^http:\/\/(schemas|manifests)\.microsoft\.com$/.test(m)) continue;
      assert.ok(/\.(example|invalid|test)$/.test(m), path.basename(f) + ' has a web address that is not at .example: ' + m);
    }
    // Only documentation addresses (RFC 5737) and private or local ones.
    for (const m of text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || []) {
      assert.ok(/^(203\.0\.113\.|198\.51\.100\.|192\.0\.2\.|192\.168\.|10\.|127\.|0\.0\.0\.0$)/.test(m) || /^\d+\.\d+\.\d+\.\d+$/.test(m) && /^1\.\d+\.\d+/.test(m),
        path.basename(f) + ' has an IP address that is not a documentation or private one: ' + m);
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

// Copies of the script with one number changed, so a cap can be reached with
// a small fixture. They live in the system temp folder and are removed when
// the tests end.
let tweakDir = null;
function tweaked(find, replace) {
  assert.ok(find.test(SOURCE), 'the line to change was not found: ' + find);
  if (!tweakDir) {
    tweakDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-collect-accounts-'));
    process.on('exit', () => { try { fs.rmSync(tweakDir, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
  }
  const file = path.join(tweakDir, 'collect-accounts-' + fs.readdirSync(tweakDir).length + '.ps1');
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
  if (process.env.TM_TEST_PS_COVERAGE) env.TM_STUB_COVERAGE = path.join(process.env.TM_TEST_PS_COVERAGE, 'accounts.lines');
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', o.script || SCRIPT, '-Fixture', o.fixture || 'scam-pc'],
    { env, encoding: 'utf8', timeout: 240000, maxBuffer: 64 * 1024 * 1024 });
  const out = { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', data: null, checks: {}, calls: null };
  out.stderrLines = out.stderr.split(/\r?\n/).filter((l) => l !== '');
  // Every registry value whose data the stubs were asked for, as "key|value" (a test aid).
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
  const settled = S.settleChecks('accounts', r.data);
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
    for (const row of c.rows) for (const d of row.dates || []) assert.ok(S.isIsoUtc(d.utc), c.id + ' has a date that is not ISO UTC');
    // A check that reads a log says how far back the log reaches whenever it read it.
    if (S.CHECKS[c.id].coverage && (c.status === 'ok' || c.status === 'empty')) assert.ok(S.isIsoUtc(c.coverageFrom), c.id + ' read its log but gives no coverageFrom');
    if (!S.CHECKS[c.id].coverage) assert.equal(c.coverageFrom, null, c.id);
  }
  // stderr: progress lines (one per check, in order), nothing else.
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
  // The stored auto-logon password is never read and never printed, whatever the scenario.
  assert.ok(!r.stdout.includes(CANARY) && !r.stderr.includes(CANARY), 'the auto-logon password appears in the output');
  if (r.calls) assert.ok(!r.calls.some((c) => /\|DefaultPassword$/i.test(c)), 'the auto-logon password\'s data was read');
  return notes;
}
const statuses = (r) => Object.fromEntries(r.data.checks.map((c) => [c.id.slice(9), c.status]));
const code = (check) => (check.error === null ? null : check.error.split(':')[0]);
const dateOf = (row, source) => row.dates.filter((d) => d.source === source).map((d) => d.utc);
const setting = (check, id, scope) => check.rows.find((x) => x.settingId === id && x.scope === (scope || 'machine'));
const ALL_SCAM = { local: 'ok', groups: 'ok', audit: 'ok', events: 'ok', signins: 'ok', remotesignins: 'ok', logscleared: 'empty', autologon: 'ok', proxy: 'ok', hosts: 'ok', dns: 'ok', portproxy: 'ok', extensions: 'ok' };

// ---------- A clean PC ----------

test('clean PC: a sound result, thirteen progress lines, and "nothing found" only where nothing is there', NEEDS_PWSH, () => {
  const r = run({ fixture: 'clean-pc' });
  const notes = assertSound(r);
  assert.deepEqual(statuses(r), { local: 'ok', groups: 'ok', audit: 'ok', events: 'empty', signins: 'ok', remotesignins: 'empty', logscleared: 'empty', autologon: 'ok', proxy: 'ok', hosts: 'empty', dns: 'ok', portproxy: 'empty', extensions: 'ok' });
  assert.equal(r.data.collector, 'accounts');
  // The Security log reaches back to 1 November, before the chosen date.
  assert.equal(r.checks['accounts.events'].coverageFrom, '2026-11-01T07:00:00.000Z');
  assert.equal(r.checks['accounts.signins'].coverageFrom, '2026-11-01T07:00:00.000Z');
  // Sam's own sign-in only; service sign-ins are left out.
  const si = r.checks['accounts.signins'].rows;
  assert.ok(si.every((x) => x.targetSid === SID), JSON.stringify(si));
  // Sam's own sessions at the PC (LOCAL) are not remote sign-ins, so the check
  // is "empty", and it still says how far back the logs reach.
  assert.equal(r.checks['accounts.remotesignins'].coverageFrom, '2026-10-20T08:00:00.000Z');
  assert.ok(notes.some((n) => /rdpcore does not exist/.test(n)), notes.join('\n'));
  // Auto-logon is off and no password is stored.
  const al = r.checks['accounts.autologon'];
  assert.equal(setting(al, 'autologon.enabled').text, '0');
  assert.equal(setting(al, 'autologon.password').present, false);
  // Every setting row is there, present or not.
  assert.equal(r.checks['accounts.proxy'].rows.length, S.settingsTable('accounts').filter((x) => x.check === 'accounts.proxy').length);
  assert.equal(r.checks['accounts.autologon'].rows.length, 6);
  const ext = r.checks['accounts.extensions'].rows;
  assert.equal(ext.length, 1);
  assert.equal(ext[0].name, 'Google Docs Offline', 'the __MSG_ name is looked up in the locale messages');
  assert.deepEqual(dateOf(ext[0], 'extension-installed'), ['2025-04-01T10:00:00.000Z']);
  assert.equal(ext[0].forcedByPolicy, false);
  assert.equal(ext[0].outsidePath, null);
});

// ---------- A PC a scammer has been on ----------

test('scam PC: a sound result with every check answered', NEEDS_PWSH, () => {
  const r = run();
  assertSound(r);
  assert.deepEqual(statuses(r), ALL_SCAM);
});

test('scam PC: the new administrator account is reported by SID, hidden from the sign-in screen, with its dates', NEEDS_PWSH, () => {
  const r = run();
  const rows = r.checks['accounts.local'].rows;
  const sup = rows.find((x) => x.sid === SUPPORT);
  assert.ok(sup, 'no row for the new account');
  assert.equal(sup.name, 'Support');
  assert.equal(sup.accountExists, true);
  assert.equal(sup.enabled, true);
  assert.equal(sup.hiddenFromSignIn, true);
  assert.equal(sup.source, 'local');
  assert.deepEqual(dateOf(sup, 'password-set'), ['2026-12-10T14:15:30.000Z']);
  assert.deepEqual(dateOf(sup, 'account-last-logon'), ['2026-12-10T14:40:00.000Z']);
  // The chosen account and the one the scan runs as are marked.
  const sam = rows.find((x) => x.sid === SID);
  assert.equal(sam.isChosen, true);
  assert.equal(sam.isRunningAs, true);
  assert.equal(sam.source, 'microsoft');
  assert.equal(sam.profilePath, PROFILE);
  // No row is matched by name: every row has an account SID.
  for (const x of rows) assert.match(x.sid, /^S-1-(5-21|12-1)-/);
  // In the groups: Administrators and Remote Desktop Users, by SID.
  const g = r.checks['accounts.groups'].rows;
  assert.ok(g.some((x) => x.groupSid === 'S-1-5-32-544' && x.memberSid === SUPPORT && x.resolved === true));
  assert.ok(g.some((x) => x.groupSid === 'S-1-5-32-555' && x.memberSid === SUPPORT));
  // The deleted account's SID left in Administrators: listed, not resolved.
  const orphan = g.find((x) => x.memberSid === PAT);
  assert.ok(orphan, 'the orphaned member is missing');
  assert.equal(orphan.memberName, null);
  assert.equal(orphan.resolved, false);
});

test('scam PC: a deleted account whose folder stayed is "accountExists false"; an unreachable domain\'s folder is never called deleted', NEEDS_PWSH, () => {
  const r = run();
  const rows = r.checks['accounts.local'].rows;
  const pat = rows.find((x) => x.sid === PAT);
  assert.ok(pat);
  assert.equal(pat.accountExists, false);
  assert.equal(pat.name, null);
  assert.equal(pat.enabled, null);
  assert.equal(pat.hasProfile, true);
  assert.equal(pat.profilePath, 'C:\\Users\\Pat', 'the %SystemDrive% in ProfileImagePath is expanded');
  const other = rows.find((x) => x.sid === OTHER_DOMAIN);
  assert.ok(other);
  assert.equal(other.accountExists, true);
  assert.equal(other.name, null);
  assert.ok((r.checks['accounts.local'].notes || []).some((n) => /could not look up/.test(n)));
});

test('scam PC: account changes since the date, read by field name, with the group and member by SID', NEEDS_PWSH, () => {
  const r = run();
  const ev = r.checks['accounts.events'].rows;
  assert.deepEqual(ev.map((x) => x.eventId), [4720, 4722, 4724, 4732, 4781, 4726], 'oldest first; the change before the date is left out');
  const made = ev.find((x) => x.eventId === 4720);
  assert.equal(made.targetSid, SUPPORT);
  assert.equal(made.targetName, 'Support');
  assert.equal(made.subjectSid, SID);
  assert.deepEqual(dateOf(made, 'event-time'), ['2026-12-10T14:15:00.000Z']);
  const added = ev.find((x) => x.eventId === 4732);
  assert.equal(added.groupSid, 'S-1-5-32-544');
  assert.equal(added.memberSid, SUPPORT);
  assert.equal(added.targetName, null, 'a "-" in the event is no name');
  assert.equal(ev.find((x) => x.eventId === 4781).targetName, 'Support', 'a rename gives the new name');
  assert.equal(ev.find((x) => x.eventId === 4726).targetSid, PAT);
});

test('scam PC: sign-ins include the Remote Desktop one from outside, the failed attempt and the password prompt, and leave out Windows\' own', NEEDS_PWSH, () => {
  const r = run();
  const si = r.checks['accounts.signins'].rows;
  const rdp = si.find((x) => x.eventId === 4624 && x.logonType === 10);
  assert.ok(rdp, JSON.stringify(si));
  assert.equal(rdp.targetSid, SUPPORT);
  assert.equal(rdp.address, '203.0.113.7');
  assert.equal(rdp.elevated, true);
  const failed = si.find((x) => x.eventId === 4625);
  assert.equal(failed.targetSid, 'S-1-0-0');
  assert.equal(failed.elevated, null);
  const explicit = si.filter((x) => x.eventId === 4648);
  assert.equal(explicit.length, 1, 'the SYSTEM account\'s 4648 is left out');
  assert.equal(explicit[0].targetName, 'Support');
  assert.equal(explicit[0].targetSid, null);
  // Service accounts and window-manager sessions are never listed.
  assert.ok(!si.some((x) => /^S-1-5-(18|19|20|90-|96-)/.test(x.targetSid || '')));
  assert.ok(!si.some((x) => x.targetName === 'UMFD-1'));
  for (let n = 1; n < si.length; n++) assert.ok(si[n - 1].dates[0].utc <= si[n].dates[0].utc, 'oldest first');
});

test('scam PC: Remote Desktop\'s own logs, with the reach of the shortest log as coverage', NEEDS_PWSH, () => {
  const r = run();
  const c = r.checks['accounts.remotesignins'];
  assert.ok(c.rows.some((x) => x.log === 'rcm' && x.eventId === 1149 && x.address === '203.0.113.7' && x.user === 'DESKTOP-7Q2K\\Support'));
  assert.ok(c.rows.some((x) => x.log === 'lsm' && x.eventId === 21 && x.sessionId === 3));
  assert.ok(c.rows.some((x) => x.log === 'rdpcore' && x.eventId === 131 && x.address === '203.0.113.7:50123'));
  // A session at the PC itself (LOCAL) is not from another computer. (A
  // "continue" inside a switch once let these through: see the collector.)
  assert.ok(!c.rows.some((x) => x.address === 'LOCAL'), JSON.stringify(c.rows));
  // The LSM log in the fixture begins on 10 December at 14:39:58 (the RCM
  // log's first event), later than the others.
  assert.equal(c.coverageFrom, '2026-12-10T14:39:58.000Z');
});

test('scam PC: auto-logon with a stored password reports only that a password is there, never the password', NEEDS_PWSH, () => {
  const r = run();
  const al = r.checks['accounts.autologon'];
  assert.equal(setting(al, 'autologon.enabled').text, '1');
  assert.equal(setting(al, 'autologon.user').text, 'Support');
  assert.equal(setting(al, 'autologon.count').number, 4294967295, 'a DWORD of -1 is reported unsigned');
  const pw = setting(al, 'autologon.password');
  assert.equal(pw.present, true);
  assert.equal(pw.valueKind, 'string');
  assert.equal(pw.number, null);
  assert.equal(pw.text, null);
  assert.ok(r.calls.length > 0, 'the stubs recorded no reads at all, so the next line would prove nothing');
  assert.ok(!r.calls.some((x) => /\|DefaultPassword$/i.test(x)), 'the password value was read');
  assert.ok(!r.stdout.includes(CANARY) && !r.stderr.includes(CANARY));
  assert.ok((al.notes || []).some((n) => /protected secret/.test(n)), 'the note on passwords kept as a protected secret is missing');
});

test('scam PC: a proxy set for the chosen account is read from HKU\\<SID>, not from the scan\'s own account', NEEDS_PWSH, () => {
  const r = run();
  const p = r.checks['accounts.proxy'];
  assert.equal(setting(p, 'proxy.enable', 'profile').number, 1);
  assert.equal(setting(p, 'proxy.server', 'profile').text, '203.0.113.20:8080');
  assert.deepEqual(dateOf(setting(p, 'proxy.server', 'profile'), 'reg-key-lastwrite'), ['2026-12-10T14:19:00.000Z']);
  assert.equal(setting(p, 'proxy.server', 'machine').present, false);
  assert.ok(r.calls.some((x) => x.startsWith('hkey_users\\' + SID.toLowerCase() + '\\')), 'the chosen account\'s hive was not read');
  assert.ok(!r.calls.some((x) => x.startsWith('hkey_current_user')), 'HKCU was read');
});

test('scam PC: the hosts file gives its working lines, those sending names elsewhere first, with its dates', NEEDS_PWSH, () => {
  const r = run();
  const h = r.checks['accounts.hosts'].rows;
  assert.deepEqual(h.map((x) => x.lineNumber), [6, 7, 5]);
  assert.equal(h[0].address, '203.0.113.9');
  assert.deepEqual(h[0].names, ['www.bank.example', 'bank.example']);
  assert.equal(h[0].defaultPath, true);
  assert.deepEqual(dateOf(h[0], 'file-modified'), ['2026-12-10T14:18:00.000Z']);
  assert.deepEqual(dateOf(h[0], 'file-created'), ['2019-12-07T09:12:00.000Z']);
  // Comment lines (also a commented-out localhost) are not listed.
  assert.ok(!h.some((x) => x.raw.trim().startsWith('#')));
  assert.equal(h[2].raw, '0.0.0.0 telemetry.example   # added by a privacy tool');
  assert.deepEqual(h[2].names, ['telemetry.example']);
});

test('scam PC: DNS servers set by hand and a port forward', NEEDS_PWSH, () => {
  const r = run();
  const d = r.checks['accounts.dns'].rows.find((x) => x.interfaceGuid === '{0A1B2C3D-0000-4000-8000-000000000003}');
  assert.deepEqual(d.staticServers, ['203.0.113.53', '203.0.113.54']);
  assert.deepEqual(d.dhcpServers, ['192.168.1.1']);
  assert.equal(d.interfaceAlias, 'Wi-Fi');
  assert.equal(d.family, 'ipv4');
  const p = r.checks['accounts.portproxy'].rows;
  assert.deepEqual(p.map((x) => [x.kind, x.listen, x.connect]), [['v4tov4', '0.0.0.0/3389', '203.0.113.7/443']]);
});

test('scam PC: an extension forced in by policy, one loaded from a folder outside the browser, and one switched off', NEEDS_PWSH, () => {
  const r = run();
  const c = r.checks['accounts.extensions'];
  const forced = c.rows.find((x) => x.extensionId === 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk');
  assert.ok(forced);
  assert.equal(forced.forcedByPolicy, true);
  assert.equal(forced.name, 'Secure Bank Helper');
  assert.equal(forced.installLocation, 7);
  assert.deepEqual(forced.permissions, ['tabs', 'webRequest', 'cookies', '<all_urls>'], 'only strings, with host permissions added');
  assert.deepEqual(dateOf(forced, 'extension-installed'), ['2026-12-10T14:22:30.000Z']);
  const unpacked = c.rows.find((x) => x.extensionId === 'abcdefghijklmnopabcdefghijklmnop');
  assert.ok(unpacked);
  assert.equal(unpacked.outsidePath, 'C:\\qb-help\\ext');
  assert.equal(unpacked.installLocation, 4);
  assert.equal(unpacked.name, 'QB Help');
  const edge = c.rows.find((x) => x.browser === 'edge');
  assert.equal(edge.browserProfile, 'Profile 1');
  assert.equal(edge.enabled, false);
  assert.equal(edge.manifestVersion, 2);
  // A component extension Chrome ships itself is not listed.
  assert.ok(!c.rows.some((x) => x.extensionId === 'nmmhkkegccagdldgiimedpiccmgmieda'));
  // A forced extension that is not installed yet is a note, not a row.
  assert.ok(!c.rows.some((x) => x.extensionId === 'mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm'));
  assert.ok((c.notes || []).some((n) => /forced in by a policy but are not in/.test(n)));
});

// ---------- The Security log ----------

test('Security log cleared on 12 December: the sign-in and account checks say how far back the log now reaches, and the clearing is listed', NEEDS_PWSH, () => {
  const r = run({ faults: 'security-cleared' });
  assertSound(r);
  // The approved sample's line: "Sign-ins before Sat 12 Dec - Windows' security log only goes back to 12 Dec on this PC".
  assert.equal(r.checks['accounts.signins'].coverageFrom, '2026-12-12T08:59:00.000Z');
  assert.equal(r.checks['accounts.events'].coverageFrom, '2026-12-12T08:59:00.000Z');
  assert.ok(Date.parse(r.checks['accounts.signins'].coverageFrom) > Date.parse(INPUT.sinceUtc));
  // "empty" with a coverage after the chosen date: the judge words it as "only from 12 Dec", never "none".
  assert.equal(r.checks['accounts.events'].status, 'empty');
  const lc = r.checks['accounts.logscleared'];
  assert.equal(lc.status, 'ok');
  const sec = lc.rows.find((x) => x.eventId === 1102);
  assert.ok(sec, JSON.stringify(lc.rows));
  assert.equal(sec.clearedLog, null, 'clearedLog is for System 104, which names the log; 1102 is the Security log itself (row.log)');
  assert.equal(sec.log, 'security');
  assert.equal(sec.subjectSid, SUPPORT);
  assert.deepEqual(dateOf(sec, 'event-time'), ['2026-12-12T08:59:00.000Z']);
  const sys = lc.rows.find((x) => x.eventId === 104);
  assert.equal(sys.clearedLog, 'Application');
  assert.equal(lc.coverageFrom, '2026-12-12T08:59:00.000Z', 'the later of the two logs\' oldest events');
});

test('Security log switched off, or with nothing in it: the log checks fail with source-off, never "nothing found"', NEEDS_PWSH, () => {
  for (const f of ['security-off', 'security-empty']) {
    const r = run({ faults: f });
    assertSound(r);
    for (const id of ['accounts.events', 'accounts.signins', 'accounts.logscleared']) {
      assert.equal(r.checks[id].status, 'failed', f + ' ' + id);
      assert.equal(code(r.checks[id]), 'source-off', f + ' ' + id);
      assert.equal(r.checks[id].coverageFrom, null);
    }
    assert.equal(r.checks['accounts.remotesignins'].status, 'ok');
  }
});

test('Security log refused or broken: those checks fail with the right code, the others carry on', NEEDS_PWSH, () => {
  const denied = run({ faults: 'winevent-denied:Security' });
  assertSound(denied);
  for (const id of ['accounts.events', 'accounts.signins', 'accounts.logscleared']) assert.equal(code(denied.checks[id]), 'access-denied', id);
  const broken = run({ faults: 'winevent-throw:Security' });
  assertSound(broken);
  for (const id of ['accounts.events', 'accounts.signins', 'accounts.logscleared']) assert.equal(code(broken.checks[id]), 'error', id);
  assert.deepEqual(Object.fromEntries(Object.entries(statuses(broken)).filter(([k]) => !['events', 'signins', 'logscleared'].includes(k))),
    Object.fromEntries(Object.entries(ALL_SCAM).filter(([k]) => !['events', 'signins', 'logscleared'].includes(k))));
});

test('events whose XML cannot be read: the check fails and says how many, never "nothing found"', NEEDS_PWSH, () => {
  const r = run({ faults: 'event-xml-broken' });
  assertSound(r);
  for (const id of ['accounts.events', 'accounts.signins', 'accounts.remotesignins']) {
    assert.equal(r.checks[id].status, 'failed', id);
    assert.match(r.checks[id].error, /^error: \d+ .* could not be read$/, id);
  }
});

test('more sign-ins than the check reads: the earliest are kept, with a cut-off note and truncated set', NEEDS_PWSH, () => {
  const r = run({ faults: 'many-signins' });
  const notes = assertSound(r);
  const c = r.checks['accounts.signins'];
  assert.equal(c.status, 'ok');
  assert.equal(c.truncated, true);
  assert.equal(c.rows.length, S.CHECKS['accounts.signins'].maxRows);
  assert.equal(c.rows[0].eventId, 4648, 'the scam-day events come first');
  assert.ok(notes.some((n) => /more sign-in events since the chosen date than this check reads/.test(n)), notes.join('\n'));
});

test('the account-change cap: a smaller cap on a copy of the script gives truncated and a note', NEEDS_PWSH, () => {
  const script = tweaked(/^\$EventReadMax\s+= 600\b/m, '$EventReadMax      = 3  ');
  const r = run({ script });
  const notes = assertSound(r);
  const c = r.checks['accounts.events'];
  assert.equal(c.truncated, true);
  assert.deepEqual(c.rows.map((x) => x.eventId), [4720, 4722, 4724]);
  assert.ok(notes.some((n) => n.startsWith('accounts.events: ')), notes.join('\n'));
});

// ---------- Remote Desktop logs ----------

test('the Remote Desktop read cap: a smaller cap on a copy of the script keeps the earliest events, with truncated and a note', NEEDS_PWSH, () => {
  const script = tweaked(/^\$RemoteReadMax\s+= 400\b/m, '$RemoteReadMax     = 1  ');
  const r = run({ script });
  const notes = assertSound(r);
  const c = r.checks['accounts.remotesignins'];
  assert.equal(c.truncated, true);
  assert.ok(c.rows.some((x) => x.log === 'lsm' && x.eventId === 21 && x.address === '203.0.113.7'));
  assert.ok(!c.rows.some((x) => x.log === 'lsm' && x.eventId === 24), 'the later LSM event was read past the cap');
  assert.ok(notes.some((n) => /^accounts\.remotesignins: The Remote Desktop log lsm has more events/.test(n)), notes.join('\n'));
});

test('no Remote Desktop logs at all: source-off with a note for each, never "nothing found"', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-rdp-logs' });
  const notes = assertSound(r);
  const c = r.checks['accounts.remotesignins'];
  assert.equal(c.status, 'failed');
  assert.equal(code(c), 'source-off');
  assert.equal(notes.filter((n) => /^accounts\.remotesignins: The Remote Desktop log \w+ does not exist/.test(n)).length, 3);
});

// ---------- Accounts without the LocalAccounts module ----------

test('no LocalAccounts module: accounts come from CIM and groups from the directory provider, each with a note', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-localaccounts' });
  const notes = assertSound(r);
  assert.deepEqual(statuses(r), ALL_SCAM);
  assert.ok(notes.some((n) => /^accounts\.local: Windows' local accounts module is not available/.test(n)), notes.join('\n'));
  assert.ok(notes.some((n) => /^accounts\.groups: Windows' local accounts module is not available/.test(n)), notes.join('\n'));
  const sup = r.checks['accounts.local'].rows.find((x) => x.sid === SUPPORT);
  assert.equal(sup.hiddenFromSignIn, true);
  assert.equal(sup.source, null, 'CIM cannot tell a Microsoft account from a local one');
  assert.deepEqual(dateOf(sup, 'password-set'), []);
  assert.ok(r.checks['accounts.groups'].rows.some((x) => x.memberSid === SUPPORT && x.groupSid === 'S-1-5-32-544'));
});

test('Get-LocalUser throws: the CIM fallback runs with a note; CIM throwing too fails the check, never "nothing found"', NEEDS_PWSH, () => {
  const a = run({ faults: 'localuser-throw' });
  const notes = assertSound(a);
  assert.equal(a.checks['accounts.local'].status, 'ok');
  assert.ok(notes.some((n) => /^accounts\.local: Windows' local accounts module gave an error/.test(n)), notes.join('\n'));
  const b = run({ faults: 'no-localaccounts,cim-user-throw' });
  assertSound(b);
  assert.equal(b.checks['accounts.local'].status, 'failed');
  assert.equal(code(b.checks['accounts.local']), 'error');
});

test('Get-LocalGroupMember throws on an orphaned member: the directory provider is used, with a note; both failing fails the check', NEEDS_PWSH, () => {
  const a = run({ faults: 'groupmember-throw' });
  const notes = assertSound(a);
  assert.equal(a.checks['accounts.groups'].status, 'ok');
  assert.ok(a.checks['accounts.groups'].rows.some((x) => x.memberSid === PAT && x.resolved === false));
  assert.ok(notes.some((n) => /^accounts\.groups: Get-LocalGroupMember gave an error/.test(n)), notes.join('\n'));
  const b = run({ faults: 'groupmember-throw,adsi-throw' });
  assertSound(b);
  assert.equal(b.checks['accounts.groups'].status, 'failed');
  assert.match(b.checks['accounts.groups'].error, /^error: the members of the group S-1-5-32-544: /);
});

// ---------- Audit settings ----------

test('audit settings: one row per watched setting, by GUID; the tool failing fails the check', NEEDS_PWSH, () => {
  const r = run();
  const rows = r.checks['accounts.audit'].rows;
  assert.deepEqual(rows.map((x) => x.subcategory).sort(), Object.keys(S.AUDIT_SUBCATEGORIES).sort());
  assert.equal(rows.find((x) => x.subcategory === '{0CCE9215-69AE-11D9-BED3-505054503030}').settingValue, 3);
  const f = run({ faults: 'auditpol-fail' });
  assertSound(f);
  assert.equal(f.checks['accounts.audit'].status, 'failed');
  assert.match(f.checks['accounts.audit'].error, /code 5/);
});

// ---------- The hosts file ----------

test('hosts file: missing is "empty" with a note; locked fails; moved is followed and noted; too long is cut with a note', NEEDS_PWSH, () => {
  const none = run({ faults: 'no-hosts' });
  assertSound(none);
  assert.equal(none.checks['accounts.hosts'].status, 'empty');
  assert.ok((none.checks['accounts.hosts'].notes || []).some((n) => /no hosts file/.test(n)));
  const locked = run({ faults: 'hosts-locked' });
  assertSound(locked);
  assert.equal(locked.checks['accounts.hosts'].status, 'failed');
  const moved = run({ faults: 'hosts-moved' });
  assertSound(moved);
  const m = moved.checks['accounts.hosts'];
  assert.equal(m.rows[0].path, 'C:\\ProgramData\\svc\\hosts');
  assert.equal(m.rows[0].defaultPath, false);
  assert.ok((m.notes || []).some((n) => /other than the usual one/.test(n)));
  const many = run({ faults: 'many-hosts' });
  assertSound(many);
  const h = many.checks['accounts.hosts'];
  assert.equal(h.truncated, true);
  assert.equal(h.rows.length, 500);
  assert.equal(h.rows[0].address, '203.0.113.9', 'the line sending a bank name elsewhere is kept, ahead of the blocking lines');
  assert.ok((h.notes || []).some((n) => /701 lines/.test(n)));
});

// ---------- The chosen account's hive and folder ----------

test('the chosen account is not signed in: its proxy and extension settings fail with hive-not-loaded, never "nothing found"', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-hive' });
  assertSound(r);
  for (const id of ['accounts.proxy', 'accounts.extensions']) {
    assert.equal(r.checks[id].status, 'failed', id);
    assert.equal(code(r.checks[id]), 'hive-not-loaded', id);
  }
  // The machine-wide half is still reported.
  assert.equal(setting(r.checks['accounts.proxy'], 'proxy.winhttp').present, true);
  assert.ok(!r.checks['accounts.proxy'].rows.some((x) => x.scope === 'profile'));
  assert.equal(r.checks['accounts.autologon'].status, 'ok');
});

test('the chosen account\'s folder is missing: extensions fail with profile-missing', NEEDS_PWSH, () => {
  const r = run({ faults: 'no-profile-folder' });
  assertSound(r);
  assert.equal(code(r.checks['accounts.extensions']), 'profile-missing');
});

test('a bad manifest: the extension is still listed, with a note that its name is not known', NEEDS_PWSH, () => {
  const r = run({ faults: 'bad-manifest' });
  assertSound(r);
  const docs = r.checks['accounts.extensions'].rows.find((x) => x.extensionId === 'ghbmnnjooekpmoecnnnilnnbdlolhkhi');
  assert.ok(docs);
  assert.equal(docs.name, null);
  assert.ok((r.checks['accounts.extensions'].notes || []).some((n) => /manifest of 1 extensions could not be read/.test(n)));
});

// ---------- One check throwing ----------

test('one check throwing (registry refused for port forwarding): that check fails with access-denied, the other twelve are untouched', NEEDS_PWSH, () => {
  const r = run({ faults: 'reg-throw:portproxy' });
  assertSound(r);
  assert.deepEqual(statuses(r), Object.assign({}, ALL_SCAM, { portproxy: 'failed' }));
  assert.equal(code(r.checks['accounts.portproxy']), 'access-denied');
  assert.deepEqual(r.checks['accounts.portproxy'].rows, []);
});

test('registry key times unreadable: rows are kept, the checks that use them fail with a reason, never read as complete', NEEDS_PWSH, () => {
  const r = run({ faults: 'regtime-broken' });
  assertSound(r);
  for (const id of ['accounts.autologon', 'accounts.proxy', 'accounts.dns', 'accounts.portproxy']) {
    assert.equal(r.checks[id].status, 'failed', id);
    assert.ok(r.checks[id].rows.length > 0, id + ' lost its rows');
  }
});

// ---------- Modes and settings ----------

test('selftest: every check is "skipped", nothing is read', NEEDS_PWSH, () => {
  const r = run({ input: { mode: 'selftest' } });
  assertSound(r);
  for (const c of r.data.checks) {
    assert.equal(c.status, 'skipped', c.id);
    assert.match(c.error, /^selftest/);
    assert.deepEqual(c.rows, []);
  }
  assert.ok(!r.calls.some((x) => /winlogon|internet settings|tcpip|portproxy|policies/i.test(x)), 'a check read the registry: ' + r.calls.join(', '));
});

test('PowerShell locked down (Constrained Language): every check is "failed" with that reason, not a crash', NEEDS_PWSH, () => {
  const r = run({ env: { TM_STUB_CLM: '1' } });
  assert.equal(r.code, 0, r.stderr.slice(0, 400));
  assert.ok(r.data, 'no JSON');
  assert.equal(r.data.host.languageMode, 'ConstrainedLanguage');
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  for (const c of S.settleChecks('accounts', r.data)) {
    assert.equal(c.status, 'failed', c.id);
    assert.match(c.error, /^constrained-language: /);
    assert.deepEqual(c.rows, []);
  }
});

test('bad scan settings stop the script before anything is read: exit 1, one @@FATAL@@ line, no JSON', NEEDS_PWSH, () => {
  const good = JSON.parse(S.collectorEnv(INPUT).TM_SCAM_INPUT);
  const cases = [
    [null, /No scan settings were passed/],
    ['not json', /./],
    [JSON.stringify(Object.assign({}, good, { profileSid: 'Sam Carter' })), /not an account SID/],
    [JSON.stringify(Object.assign({}, good, { profileSid: 'S-1-5-18' })), /not an account SID/],
    [JSON.stringify(Object.assign({}, good, { sinceUnixMs: '2026-12-10' })), /chosen date/],
    [JSON.stringify(Object.assign({}, good, { profilePath: 'C:\\Users\\..\\Windows' })), /./],
    [JSON.stringify(Object.assign({}, good, { mode: 'fix' })), /mode/],
    [JSON.stringify(Object.assign({}, good, { shopSubdomain: 'shop' })), /a setting this script does not know/],
  ];
  for (const [raw, why] of cases) {
    const r = run({ rawInput: raw });
    assert.equal(r.code, 1, String(raw));
    assert.equal(r.stdout.trim(), '', 'something was printed to stdout for ' + raw);
    assert.equal(r.stderrLines.length, 1, r.stderr);
    assert.match(r.stderrLines[0], /^@@FATAL@@/);
    assert.match(r.stderrLines[0], why);
    assert.deepEqual(r.calls, [], 'the registry was read for ' + raw);
    // A value from the settings is never repeated in the error.
    assert.ok(!r.stderr.includes('Sam Carter') && !r.stderr.includes('shop'));
  }
});
