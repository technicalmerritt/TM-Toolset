'use strict';

// Scam recovery: tests of the two PowerShell collectors,
//   src/main/scam/collect-quick.ps1 and src/main/scam/collect-remote.ps1.
//
// Loaded by test/scam/collectors-ps.test.js, so `node --test test/scam/` runs it.
//
// Two kinds of test:
//   1. Static: the script text against the contract (schema.js). Always run.
//   2. Stubbed runs: each collector is run by PowerShell 7 against a FAKE
//      Windows (harness.ps1 + stubs.ps1 + fixtures/). These need `pwsh`: the
//      path in TM_TEST_PWSH, or pwsh on PATH. Without it they are skipped.
//
// WHAT A PASS HERE DOES NOT SHOW. No test in this file touches Windows. The
// cmdlets, the registry, the file system and the event log are all fakes, and
// the host is PowerShell 7, not the Windows PowerShell 5.1 the app uses. A
// pass shows the JSON shape, the status rules and the input checks. Whether
// the real cmdlets behave like the fakes is a bench job on a real Windows PC.
//
// The stubbed runs take about a minute. Where PowerShell 7 has no ICU
// libraries (a bare Linux container), run with
// DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 or pwsh will not start.
//
// TM_TEST_PS_COVERAGE=<folder> makes every stubbed run record which lines of
// the collector ran (see coverage.js beside this file).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const S = require(path.join(ROOT, 'src', 'main', 'scam', 'schema.js'));
const SCRIPTS = {
  quick: path.join(ROOT, 'src', 'main', 'scam', 'collect-quick.ps1'),
  remote: path.join(ROOT, 'src', 'main', 'scam', 'collect-remote.ps1'),
};
const HARNESS = path.join(__dirname, 'harness.ps1');
const SOURCE = { quick: fs.readFileSync(SCRIPTS.quick, 'utf8'), remote: fs.readFileSync(SCRIPTS.remote, 'utf8') };

// Synthetic: not a real account, PC or customer.
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const INPUT = { sinceUtc: '2026-12-09T13:30:00Z', profileSid: SID, profilePath: PROFILE, toolName: '', mode: 'scan' };

// ---------------------------------------------------------------------------
// 1. Static tests
// ---------------------------------------------------------------------------

// Reads a PowerShell table written one entry per line as
//   @{ name = 'text'; other = @('a', 'b'); flag = $true; n = 12 }
function parseTableLine(line) {
  const out = {};
  let i = line.indexOf('@{') + 2;
  const end = line.lastIndexOf('}');
  const skip = () => { while (i < end && /[\s;]/.test(line[i])) i++; };
  const quoted = () => {
    assert.equal(line[i], '\'', 'expected a quoted string at column ' + i + ' of: ' + line);
    const close = line.indexOf('\'', i + 1);
    const text = line.slice(i + 1, close);
    i = close + 1;
    return text;
  };
  for (skip(); i < end; skip()) {
    const m = /^(\w+) = /.exec(line.slice(i));
    assert.ok(m, 'could not read the table line: ' + line);
    i += m[0].length;
    if (line[i] === '\'') out[m[1]] = quoted();
    else if (line.startsWith('@(', i)) {
      i += 2;
      const list = [];
      while (line[i] !== ')') { list.push(quoted()); while (line[i] === ',' || line[i] === ' ') i++; }
      i++;
      out[m[1]] = list;
    } else {
      const w = /^(\$true|\$false|\d+)/.exec(line.slice(i));
      assert.ok(w, 'could not read the value of ' + m[1] + ' in: ' + line);
      i += w[0].length;
      out[m[1]] = w[0] === '$true' ? true : w[0] === '$false' ? false : Number(w[0]);
    }
  }
  return out;
}
function tableLines(source, name) {
  const lines = source.split('\n');
  const start = lines.findIndex((l) => l.startsWith('$' + name + ' = @('));
  assert.ok(start >= 0, 'no $' + name + ' table');
  const stop = lines.findIndex((l, n) => n > start && l === ')');
  return lines.slice(start + 1, stop);
}
function sharedBlock(source) {
  const a = source.indexOf('# ==== shared-begin ====');
  const b = source.indexOf('# ==== shared-end ====');
  assert.ok(a >= 0 && b > a, 'the shared block markers are missing');
  return source.slice(a, b);
}

for (const which of ['quick', 'remote']) {
  test('collect-' + which + '.ps1 passes the contract\'s collector lint (read-only, ASCII, no banned calls)', () => {
    assert.deepEqual(S.lintCollectorSource(SOURCE[which]), []);
  });

  test('collect-' + which + '.ps1 has LF line ends, no tabs and no trailing spaces', () => {
    assert.ok(!SOURCE[which].includes('\r'), 'CR found');
    assert.ok(!SOURCE[which].includes('\t'), 'tab found');
    const n = SOURCE[which].split('\n').findIndex((l) => /\s$/.test(l));
    assert.equal(n, -1, 'trailing space on line ' + (n + 1));
  });

  test('collect-' + which + '.ps1 declares the contract\'s checks: same ids, order, budget, row cap and canBeEmpty', () => {
    const got = tableLines(SOURCE[which], 'CheckDefs').filter((l) => l.trim().startsWith('@{')).map(parseTableLine);
    const want = S.COLLECTORS[which].checks.map((id) => {
      const c = S.CHECKS[id];
      return { id, budgetMs: c.budgetMs, maxRows: c.maxRows, canBeEmpty: c.canBeEmpty };
    });
    assert.deepEqual(got, want);
  });

  test('collect-' + which + '.ps1 never names what the contract bans, even in a form the lint would miss', () => {
    const src = SOURCE[which];
    assert.ok(!/reg(\.exe)?\s+load/i.test(src), 'reg load');
    assert.ok(!/Get-WmiObject|gwmi\b/i.test(src), 'Get-WmiObject (not in PowerShell 7, slower than CIM)');
    assert.ok(!/Start-Process|Invoke-Expression|\biex\b|Add-Type\b/i.test(src), 'starts a program, runs text as code or compiles C#');
    assert.ok(!/FilterHashtable/.test(src.replace(/^\s*#.*$/gm, '')), 'FilterHashtable (FilterXPath is used so the filter is not translated)');
    assert.ok(!/@[A-Za-z0-9-]+\.(com|co\.uk|net|org)\b/.test(src), 'an email address that is not at .example');
  });
}

test('the shared block is byte-for-byte the same in both collectors', () => {
  assert.equal(sharedBlock(SOURCE.quick), sharedBlock(SOURCE.remote));
  assert.ok(sharedBlock(SOURCE.quick).length > 5000, 'the shared block is suspiciously short');
});

test('collect-remote.ps1 carries the contract\'s tool-log table unchanged, and nothing else', () => {
  const lines = tableLines(SOURCE.remote, 'ToolLogs');
  const got = {};
  for (const l of lines) {
    if (!l.trim().startsWith('@{')) continue;
    const e = parseTableLine(l);
    const id = e.id; delete e.id;
    got[id] = e;
  }
  const want = {};
  for (const [id, a] of Object.entries(S.TOOLLOG_ARTEFACTS)) {
    const e = { kind: a.kind, read: a.read, paths: [...a.paths] };
    if (a.filter) e.filter = [...a.filter];
    if (a.valueName) e.valueName = a.valueName;
    if (a.provider) e.provider = a.provider;
    want[id] = e;
  }
  assert.deepEqual(Object.keys(got), Object.keys(want), 'ids and their order');
  for (const id of Object.keys(want)) assert.deepEqual(got[id], want[id], id);
});

test('every tool-log entry sits under a comment that says where the path came from', () => {
  const lines = tableLines(SOURCE.remote, 'ToolLogs');
  let sourced = false;
  let entries = 0;
  for (const l of lines) {
    const t = l.trim();
    if (t === '') { sourced = false; continue; }
    if (t.startsWith('#')) { if (/\[(WEB|LOLRMM|VERIFIER|VERIFY)[^\]]*\]/.test(t)) sourced = true; continue; }
    entries++;
    assert.ok(sourced, 'no source marker ([WEB ...], [LOLRMM], [VERIFIER ...] or [VERIFY]) above: ' + t.slice(0, 60));
  }
  assert.equal(entries, Object.keys(S.TOOLLOG_ARTEFACTS).length);
});

test('the test PowerShell (harness, stubs, fixtures) is ASCII and holds only made-up people and addresses', () => {
  const files = [HARNESS, path.join(__dirname, 'stubs.ps1')];
  for (const n of fs.readdirSync(path.join(__dirname, 'fixtures'))) files.push(path.join(__dirname, 'fixtures', n));
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(text), path.basename(f) + ' has a character outside ASCII');
    for (const m of text.match(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
      assert.ok(/\.(example|invalid|test)$/.test(m), path.basename(f) + ' has an address that is not at .example');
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

const cache = new Map();
function plan(which, o) {
  const env = Object.assign({}, process.env, { TM_STUB_FAULTS: o.faults || '' }, o.env || {});
  delete env.TM_SCAM_INPUT;
  if (o.rawInput !== undefined) { if (o.rawInput !== null) env.TM_SCAM_INPUT = o.rawInput; }
  else Object.assign(env, S.collectorEnv(Object.assign({}, INPUT, o.input || {})));
  if (process.env.TM_TEST_PS_COVERAGE) env.TM_STUB_COVERAGE = path.join(process.env.TM_TEST_PS_COVERAGE, which + '.lines');
  const args = ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', SCRIPTS[which], '-Fixture', o.fixture || 'home-pc'];
  return { key: JSON.stringify([which, o]), env, args };
}
function settle(code, stdout, stderr) {
  const out = { code, stdout: stdout || '', stderr: stderr || '', data: null, checks: {} };
  out.stderrLines = out.stderr.split(/\r?\n/).filter((l) => l !== '');
  // The same rule as ps-runner: the JSON is from the first { to the last }.
  const a = out.stdout.indexOf('{');
  const b = out.stdout.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { out.data = JSON.parse(out.stdout.slice(a, b + 1)); } catch (_) { out.data = null; }
  }
  if (out.data && Array.isArray(out.data.checks)) for (const c of out.data.checks) out.checks[c.id] = c;
  return out;
}
/**
 * Run one collector against the fake Windows (each distinct run happens once).
 * @param {'quick'|'remote'} which
 * @param {{ faults?: string, fixture?: string, input?: object, rawInput?: string|null, env?: object }} [o]
 */
function run(which, o = {}) {
  const p = plan(which, o);
  if (cache.has(p.key)) return cache.get(p.key);
  const r = spawnSync(PWSH, p.args, { env: p.env, encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const out = settle(r.status, r.stdout, r.stderr);
  cache.set(p.key, out);
  return out;
}
/**
 * Do several runs side by side, so a test with dozens of them does not take a
 * minute. Afterwards run() returns each of them at once.
 * @param {Array<['quick'|'remote', object]>} list
 */
async function warm(list) {
  // One at a time under coverage: the runs append to one file.
  const lanes = process.env.TM_TEST_PS_COVERAGE ? 1 : Math.max(1, Math.min(4, os.cpus().length));
  const todo = list.map(([which, o]) => plan(which, o || {})).filter((p) => !cache.has(p.key));
  const one = (p) => new Promise((resolve) => {
    const child = spawn(PWSH, p.args, { env: p.env });
    let so = ''; let se = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { so += d; });
    child.stderr.on('data', (d) => { se += d; });
    const timer = setTimeout(() => child.kill(), 180000);
    child.on('error', () => { clearTimeout(timer); cache.set(p.key, settle(null, so, se)); resolve(); });
    child.on('close', (code) => { clearTimeout(timer); cache.set(p.key, settle(code, so, se)); resolve(); });
  });
  const lane = async () => { for (let p = todo.shift(); p; p = todo.shift()) await one(p); };
  await Promise.all(Array.from({ length: lanes }, lane));
}

// Everything every good run must satisfy, whatever the scenario.
function assertSound(which, r) {
  assert.equal(r.code, 0, 'exit code; stderr was: ' + r.stderr.slice(0, 600));
  assert.ok(r.data, 'stdout was not JSON: ' + r.stdout.slice(0, 300));
  assert.ok(r.stdout.trimStart().startsWith('{') && r.stdout.trimEnd().endsWith('}'), 'stdout holds something besides the JSON');
  assert.deepEqual(S.validateCollectorOutput(r.data), [], 'the contract\'s validator');
  // What main does with it: every check passes through settleChecks untouched.
  const settled = S.settleChecks(which, r.data);
  assert.deepEqual(settled.map((c) => c.id), S.COLLECTORS[which].checks);
  for (const c of settled) assert.equal(c.status, r.checks[c.id].status, c.id + ' changed status when settled: ' + c.error);
  for (const c of r.data.checks) {
    // CR-01: only 'ok' and 'empty' may have no error; the others must say why.
    if (c.status === 'ok' || c.status === 'empty') assert.equal(c.error, null, c.id);
    else assert.ok(typeof c.error === 'string' && c.error.length > 0, c.id + ' is ' + c.status + ' with no reason');
    if (c.status === 'empty') { assert.equal(c.rows.length, 0); assert.ok(S.CHECKS[c.id].canBeEmpty, c.id + ' may never be empty'); }
    assert.ok(Number.isInteger(c.ms) && c.ms >= 0, c.id + '.ms');
    assert.ok(c.rows.length <= S.CHECKS[c.id].maxRows, c.id + ' has more rows than its cap');
  }
  // stderr: progress lines (one per check, in order), nothing else. Notes
  // used to be written there as @@NOTE@@ lines, which ps-runner drops; since
  // the review they travel in the result itself (check.notes).
  const steps = [];
  for (const l of r.stderrLines) {
    assert.ok(l.startsWith('@@STEP@@'), 'unexpected stderr line: ' + l.slice(0, 200));
    steps.push(l.slice(8));
  }
  return steps;
}
function assertSteps(which, steps) {
  const ids = S.COLLECTORS[which].checks;
  assert.deepEqual(steps, ids.map((id, n) => (n + 1) + '/' + ids.length + ' ' + id));
  for (const [n, s] of steps.entries()) assert.deepEqual(S.parseStep(s), S.parseStep(S.stepLine(n + 1, ids.length, ids[n]).slice(8)));
}
const statuses = (r) => Object.fromEntries(r.data.checks.map((c) => [c.id, c.status]));
const rowBy = (check, field, value) => check.rows.find((x) => x[field] === value);
const dateOf = (row, source) => row.dates.filter((d) => d.source === source).map((d) => d.utc);

// The runs most tests below share, started side by side before the first of them.
test('stubbed runs start (PowerShell 7 against the fake Windows)', NEEDS_PWSH, async () => {
  const q = ['', 'cim-process-throw', 'net-throw', 'net-empty', 'cim-service-empty', 'no-own-process', 'owner-throw', 'authenticode-throw', 'adapter-throw', 'many-procs', 'huge-procs', 'not-admin'];
  const r = ['', 'no-hive', 'no-profile-folder', 'no-profilelist', 'prefetch-off', 'sysmain-off', 'prefetch-off,no-prefetch', 'prefetch-denied', 'no-prefetch-folder', 'no-prefetch',
    'many-pf', 'no-uninstall', 'no-services-key', 'no-tasks', 'wow64', 'winevent-throw:System', 'winevent-throw:Application', 'cim-service-throw', 'cim-process-throw', 'log-unreadable',
    'reg-throw:Uninstall', 'subkey-throw:Services', 'regtime-broken', 'no-streams', 'authenticode-throw', 'many-files', 'reg-throw:User Shell Folders', 'no-syncro-key'];
  await warm([...q.map((f) => ['quick', f ? { faults: f } : {}]), ...r.map((f) => ['remote', f ? { faults: f } : {}])]);
  assert.equal(run('quick').code, 0, run('quick').stderr.slice(0, 600));
  assert.equal(run('remote').code, 0, run('remote').stderr.slice(0, 600));
});

// ---------- collect-quick.ps1 ----------

test('quick: a home PC gives a sound result, three progress lines and the facts the contract asks for', NEEDS_PWSH, () => {
  const r = run('quick');
  assertSteps('quick', assertSound('quick', r));
  assert.deepEqual(statuses(r), { 'quick.online': 'ok', 'quick.processes': 'ok', 'quick.services': 'ok' });
  assert.equal(r.data.collector, 'quick');
  assert.equal(r.data.input.profileSid, SID);
  assert.equal(r.data.input.sinceUtc, '2026-12-09T13:30:00.000Z');
  assert.equal(r.data.input.toolNameGiven, false);
  assert.equal(r.data.host.computerName, 'DESKTOP-7Q2K');
  assert.equal(r.data.host.isAdmin, true);
  assert.equal(r.data.host.languageMode, 'FullLanguage');
  assert.deepEqual(r.data.profile, { sid: SID, path: PROFILE, pathExists: true, hiveLoaded: true });

  assert.deepEqual(r.checks['quick.online'].rows, [
    { interfaceAlias: 'Wi-Fi', media: 'wifi', connectivity: 'internet' },
    { interfaceAlias: 'Ethernet 2', media: 'wired', connectivity: 'local' },
    { interfaceAlias: 'Helper VPN', media: 'other', connectivity: 'none' },
  ]);

  const procs = r.checks['quick.processes'];
  const sup = rowBy(procs, 'name', 'Supremo.exe');
  assert.equal(sup.path, PROFILE + '\\Downloads\\Supremo.exe');
  assert.equal(sup.sessionId, 1);
  assert.equal(sup.ownerSid, SID);
  assert.equal(sup.sigStatus, 'Valid');
  assert.equal(sup.signerSubject, 'CN=Nanosystems S.r.l., O=Nanosystems S.r.l., L=Roma, C=IT');
  assert.deepEqual(dateOf(sup, 'process-start'), ['2026-12-18T07:32:10.000Z']);
  // A signer with a letter outside ASCII arrives unchanged.
  assert.equal(rowBy(procs, 'name', 'nxservice64.exe').signerName, 'NoMachine S.\u00e0 r.l.');
  // Windows' own files are not signature-checked; its Temp folder is.
  assert.equal(rowBy(procs, 'name', 'spoolsv.exe').sigStatus, 'NotChecked');
  assert.equal(rowBy(procs, 'name', 'Updater.exe').sigStatus, 'NotSigned');
  // One file whose signature check throws does not sink the check.
  assert.equal(rowBy(procs, 'name', 'odd.exe').sigStatus, 'CheckFailed');
  // A program whose file has gone is still listed.
  assert.equal(rowBy(procs, 'name', 'gone.exe').sigStatus, 'NotChecked');
  // A process Windows gives no path for is listed with path null; one with no name is not.
  assert.equal(rowBy(procs, 'name', 'System').path, null);
  assert.equal(procs.rows.length, 15);
  // Programs outside Windows come first, so a row cap cuts Windows' own first.
  const firstWindows = procs.rows.findIndex((x) => x.path && /^C:\\Windows\\(?!Temp\\)/i.test(x.path));
  const lastOutside = procs.rows.map((x) => !!x.path && !/^C:\\Windows\\(?!Temp\\)/i.test(x.path)).lastIndexOf(true);
  assert.ok(lastOutside < firstWindows, 'programs outside Windows must be listed before Windows\' own');

  const svcs = r.checks['quick.services'];
  assert.deepEqual(svcs.rows.map((x) => x.name).sort(), ['Dhcp', 'Spooler', 'SupremoService', 'Syncro']);
  // A service hosted by svchost is reported by its own DLL, not by svchost.
  assert.match(rowBy(svcs, 'name', 'Dhcp').exePath, /\\dhcpcore\.dll$/);
  assert.equal(rowBy(svcs, 'name', 'SupremoService').exePath, 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe');
  assert.equal(rowBy(svcs, 'name', 'SupremoService').pid, 2240);
});

test('quick: a check whose source throws is "failed" with the error text, and the other checks still run', NEEDS_PWSH, () => {
  const r = run('quick', { faults: 'cim-process-throw' });
  assertSteps('quick', assertSound('quick', r));
  assert.deepEqual(statuses(r), { 'quick.online': 'ok', 'quick.processes': 'failed', 'quick.services': 'ok' });
  assert.equal(r.checks['quick.processes'].rows.length, 0);
  assert.equal(r.checks['quick.processes'].error, 'error: The WMI service did not answer. (stub)');
  assert.equal(S.errorCode(r.checks['quick.processes']), 'error');

  const net = run('quick', { faults: 'net-throw' });
  assertSound('quick', net);
  assert.equal(net.checks['quick.online'].status, 'failed');
  assert.match(net.checks['quick.online'].error, /\(stub\)/);
  assert.equal(net.checks['quick.processes'].status, 'ok');
});

test('quick: a check that may be empty and finds nothing is "empty"; one that may not is "failed" (CR-01)', NEEDS_PWSH, () => {
  const off = run('quick', { faults: 'net-empty' });
  assertSound('quick', off);
  assert.equal(off.checks['quick.online'].status, 'empty');
  assert.deepEqual(off.checks['quick.online'].rows, []);

  const svc = run('quick', { faults: 'cim-service-empty' });
  assertSound('quick', svc);
  assert.equal(svc.checks['quick.services'].status, 'failed');
  assert.equal(S.errorCode(svc.checks['quick.services']), 'canary-failed');
});

test('quick: the process list must contain this PowerShell itself (canary), else it is "failed" with its rows kept', NEEDS_PWSH, () => {
  const r = run('quick', { faults: 'no-own-process' });
  assertSound('quick', r);
  const c = r.checks['quick.processes'];
  assert.equal(c.status, 'failed');
  assert.equal(S.errorCode(c), 'canary-failed');
  assert.equal(c.rows.length, 14);
});

test('quick: parts that fail inside a check leave facts null and say so, without losing the rows', NEEDS_PWSH, () => {
  const own = run('quick', { faults: 'owner-throw' });
  assertSound('quick', own);
  const p = own.checks['quick.processes'];
  assert.equal(p.rows.length, 15);
  assert.ok(p.rows.every((x) => x.ownerSid === null));
  assert.equal(p.status, 'failed');
  assert.equal(p.error, 'error: who each program is running as: Access denied. (stub)');

  const sig = run('quick', { faults: 'authenticode-throw' });
  assertSound('quick', sig);
  const q = sig.checks['quick.processes'];
  assert.equal(q.rows.length, 15);
  assert.equal(rowBy(q, 'name', 'Supremo.exe').sigStatus, 'CheckFailed');
  assert.equal(rowBy(q, 'name', 'Supremo.exe').signerSubject, null);

  const media = run('quick', { faults: 'adapter-throw' });
  assertSound('quick', media);
  const o = media.checks['quick.online'];
  assert.equal(o.rows.length, 3);
  assert.ok(o.rows.every((x) => x.media === 'other'));
  assert.equal(o.status, 'failed');
  assert.equal(o.error, 'error: whether each connection is wired or Wi-Fi: No adapter. (stub)');
});

test('quick: the signature cap is honoured and reported (rows NotChecked, plus a note in the result)', NEEDS_PWSH, () => {
  const r = run('quick', { faults: 'many-procs' });
  assertSound('quick', r);
  const c = r.checks['quick.processes'];
  assert.equal(c.status, 'ok');
  assert.equal(c.rows.length, 110);
  const checked = c.rows.filter((x) => x.path && !/^C:\\Windows\\(?!Temp\\)/i.test(x.path) && x.sigStatus !== 'NotChecked').length;
  assert.equal(checked, 80, 'files signature-checked');
  assert.deepEqual(c.notes, ['The signature of 21 program files was not checked, because the limit of 80 files or 20 seconds was reached']);
});

test('quick: at the row cap the list stops and says truncated', NEEDS_PWSH, () => {
  const r = run('quick', { faults: 'huge-procs' });
  assertSound('quick', r);
  const c = r.checks['quick.processes'];
  assert.equal(c.rows.length, S.CHECKS['quick.processes'].maxRows);
  assert.equal(c.truncated, true);
  // The programs outside Windows survive the cut.
  assert.ok(rowBy(c, 'name', 'Supremo.exe'));
});

test('quick: not running as administrator is reported in the header, not hidden', NEEDS_PWSH, () => {
  const r = run('quick', { faults: 'not-admin' });
  assertSound('quick', r);
  assert.equal(r.data.host.isAdmin, false);
});

test('quick: a fresh PC with no network gives "empty" for the network check and "ok" for the lists that are never empty', NEEDS_PWSH, () => {
  const r = run('quick', { fixture: 'bare-pc' });
  assertSteps('quick', assertSound('quick', r));
  assert.deepEqual(statuses(r), { 'quick.online': 'empty', 'quick.processes': 'ok', 'quick.services': 'ok' });
});

// ---------- collect-remote.ps1 ----------

test('remote: a home PC gives a sound result with seven progress lines', NEEDS_PWSH, () => {
  const r = run('remote');
  assertSteps('remote', assertSound('remote', r));
  for (const c of r.data.checks) assert.equal(c.status, 'ok', c.id + ': ' + c.error);
  assert.equal(r.data.collector, 'remote');
  assert.deepEqual(r.data.profile, { sid: SID, path: PROFILE, pathExists: true, hiveLoaded: true });
  assert.deepEqual(r.data.checks.map((c) => c.rows.length), [4, 8, 12, 18, 5, 18, 1]);
});

test('remote.uninstall: all three registry views, the day as written, and paths of the CHOSEN account', NEEDS_PWSH, () => {
  const c = run('remote').checks['remote.uninstall'];
  assert.deepEqual(c.rows.map((x) => x.hive), ['HKLM64', 'HKLM64', 'HKLM32', 'HKU']);
  const sup = rowBy(c, 'displayName', 'Supremo');
  assert.equal(sup.hive, 'HKLM32');
  assert.deepEqual(dateOf(sup, 'uninstall-installdate'), ['2026-12-10T00:00:00.000Z']);
  assert.deepEqual(dateOf(sup, 'reg-key-lastwrite'), ['2026-12-10T14:05:00.000Z']);
  assert.deepEqual(dateOf(sup, 'folder-created'), ['2026-12-10T14:04:55.000Z']);
  // An InstallDate that is not a date gives no date (and no failure).
  assert.deepEqual(dateOf(rowBy(c, 'displayName', 'Windows Component Helper'), 'uninstall-installdate'), []);
  assert.equal(rowBy(c, 'displayName', 'Windows Component Helper').systemComponent, true);
  // The raw string is passed on unexpanded.
  assert.equal(rowBy(c, 'displayName', 'Zoom Workplace').uninstallString, '"%APPDATA%\\Zoom\\uninstall\\Installer.exe" /uninstall');
});

test('remote.services: registry facts, running state, both service-installed events, and no drivers', NEEDS_PWSH, () => {
  const c = run('remote').checks['remote.services'];
  assert.deepEqual(c.rows.map((x) => x.name), ['AnyDesk', 'Dhcp', 'Spooler', 'SupremoService', 'Syncro', 'SyncroLive', 'SysMain', 'UserHelperSvc']);
  const sup = rowBy(c, 'name', 'SupremoService');
  assert.equal(sup.state, 'running');
  assert.equal(sup.startMode, 'auto');
  assert.equal(sup.exePath, 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe');
  assert.equal(sup.exeExists, true);
  // Earliest and latest install event: a re-install on the 12th is not lost.
  assert.deepEqual(dateOf(sup, 'service-7045'), ['2026-12-10T14:05:11.000Z', '2026-12-12T09:15:00.000Z']);
  const any = rowBy(c, 'name', 'AnyDesk');
  assert.deepEqual([any.state, any.startMode, any.exeExists], ['stopped', 'disabled', false]);
  // A service path that only makes sense for another account is not guessed at.
  assert.equal(rowBy(c, 'name', 'UserHelperSvc').exePath, null);
  assert.equal(rowBy(c, 'name', 'UserHelperSvc').state, 'other');
  // A service Windows did not list as a service object still appears from the registry, state unknown.
  assert.equal(rowBy(c, 'name', 'SysMain').state, null);
});

test('remote.autoruns: Run keys, Startup folders and scheduled tasks, with the on/off switch Windows keeps', NEEDS_PWSH, () => {
  const c = run('remote').checks['remote.autoruns'];
  const key = (x) => x.kind + '|' + x.scope + '|' + x.name;
  assert.deepEqual(c.rows.map(key), [
    'run-key|machine|SecurityHealth', 'run-key|machine|Supremo', 'run-key|machine|PerUser',
    'run-key|profile|OneDrive', 'runonce-key|profile|Cleanup',
    'startup-folder|machine|tray.bat', 'startup-folder|profile|Broken.lnk', 'startup-folder|profile|Remote Help.lnk',
    'scheduled-task|machine|OldBackup', 'scheduled-task|machine|SupportUpdater', 'scheduled-task|machine|SupportUpdater', 'scheduled-task|machine|ScheduledDefrag',
  ]);
  const sup = c.rows.find((x) => x.kind === 'run-key' && x.name === 'Supremo');
  assert.equal(sup.enabled, false, 'switched off in Task Manager');
  assert.equal(c.rows.find((x) => x.name === 'SecurityHealth').enabled, true);
  assert.equal(c.rows.find((x) => x.name === 'PerUser').enabled, null, 'no record either way');
  // The profile Run key is the chosen account's, and its variables are that account's.
  const od = c.rows.find((x) => x.name === 'OneDrive');
  assert.equal(od.location, 'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run');
  assert.equal(od.exePath, PROFILE + '\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe');
  // A shortcut is followed to its target; one that cannot be read is listed with nulls.
  const lnk = c.rows.find((x) => x.name === 'Remote Help.lnk');
  assert.equal(lnk.exePath, PROFILE + '\\Downloads\\Supremo.exe');
  assert.equal(lnk.command, '"' + PROFILE + '\\Downloads\\Supremo.exe" /minimized');
  assert.equal(c.rows.find((x) => x.name === 'Broken.lnk').exePath, null);
  // A task with two programs is two rows; a switched-off task says so.
  const tasks = c.rows.filter((x) => x.name === 'SupportUpdater');
  assert.deepEqual(tasks.map((x) => x.exePath), [PROFILE + '\\AppData\\Local\\Temp\\helper.exe', 'C:\\Windows\\System32\\rundll32.exe']);
  assert.equal(c.rows.find((x) => x.name === 'OldBackup').enabled, false);
  assert.equal(c.rows.find((x) => x.name === 'ScheduledDefrag').location, '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag');
});

test('remote.files: why each file is listed, signature, download mark, and files that are not on the disk', NEEDS_PWSH, () => {
  const c = run('remote').checks['remote.files'];
  const dl = rowBy(c, 'path', PROFILE + '\\Downloads\\Supremo.exe');
  assert.deepEqual([...dl.origins].sort(), ['autorun', 'process', 'user-writable']);
  assert.equal(dl.sigStatus, 'Valid');
  assert.equal(dl.signerName, 'Nanosystems S.r.l.');
  assert.equal(dl.originalFilename, 'Supremo.exe');
  assert.equal(dl.sizeBytes, 11534336);
  assert.match(dl.zoneText, /^\[ZoneTransfer\]\r?\nZoneId=3\r?\nReferrerUrl=https:\/\/bank-security-help\.example\/start/);
  assert.ok(dl.zoneText.length <= S.ZONE_TEXT_MAX_CHARS);
  assert.deepEqual(dateOf(dl, 'file-created'), ['2026-12-10T14:01:40.000Z']);
  // A broken signature is reported as such, with the name it claims.
  const helper = rowBy(c, 'path', PROFILE + '\\AppData\\Local\\Temp\\helper.exe');
  assert.deepEqual([helper.sigStatus, helper.signerName], ['HashMismatch', 'Example Software Ltd']);
  // A file that only exists in the cloud is never opened: no version text, no signature, no download mark.
  const cloud = rowBy(c, 'path', PROFILE + '\\OneDrive\\Desktop\\Invoice viewer.exe');
  assert.deepEqual([cloud.exists, cloud.cloudOnly, cloud.sigStatus, cloud.product, cloud.zoneText], [true, true, 'NotChecked', null, null]);
  // A file something points at but that is gone is listed as missing.
  const gone = rowBy(c, 'path', 'C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe');
  assert.deepEqual([gone.exists, gone.sizeBytes, gone.sigStatus, gone.dates.length], [false, null, 'NotChecked', 0]);
  // The chosen account's %APPDATA%, not the administrator's.
  assert.ok(rowBy(c, 'path', PROFILE + '\\AppData\\Roaming\\Zoom\\uninstall\\Installer.exe'));
  // Windows' own folder is left out; its Temp folder is kept.
  assert.ok(!c.rows.some((x) => /^C:\\Windows\\System32\\/i.test(x.path)));
  assert.equal(rowBy(c, 'path', 'C:\\Windows\\Temp\\Updater.exe').sigStatus, 'NotSigned');
  // Things that are not programs are not listed.
  assert.ok(!c.rows.some((x) => /holiday-photos\.zip$/.test(x.path)));
  for (const x of c.rows) for (const o of x.origins) assert.ok(S.FILE_ORIGINS.includes(o), o);
});

test('remote.files: the name the customer remembers is a plain "contains" test, never a pattern', NEEDS_PWSH, () => {
  const named = run('remote', { input: { toolName: 'sUpReMo' } });
  assertSound('remote', named);
  assert.equal(named.data.input.toolNameGiven, true);
  const c = named.checks['remote.files'];
  const typed = c.rows.filter((x) => x.origins.includes('typed-name')).map((x) => x.path).sort();
  assert.deepEqual(typed, [
    'C:\\Program Files (x86)\\Supremo\\Supremo.exe', 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe',
    PROFILE + '\\Downloads\\Supremo.exe', PROFILE + '\\Downloads\\SupremoHelper-setup.msi',
  ].sort());
  // The name itself is not echoed anywhere.
  assert.ok(!named.stdout.includes('sUpReMo'));
  assert.ok(!named.stderr.includes('sUpReMo'));

  // As a pattern this would fit every Supremo file; as plain text it is in no
  // file's name. (The contract now refuses a name with fewer than three
  // letters or digits, so the old case '.*' can no longer be sent.)
  const pattern = run('remote', { input: { toolName: 'Sup.*' } });
  assertSound('remote', pattern);
  assert.equal(pattern.data.input.toolNameGiven, true);
  assert.ok(!pattern.checks['remote.files'].rows.some((x) => x.origins.includes('typed-name')));
});

test('remote.prefetch: every record, the name cut-off flag, and how far back the records reach', NEEDS_PWSH, () => {
  const c = run('remote').checks['remote.prefetch'];
  assert.deepEqual(c.rows.map((x) => x.pfName), [
    'SUPREMO.EXE-9F8E7D6C.pf', 'SUPREMO.EXE-1A2B3C4D.pf', 'POWERSHELL.EXE-AAAA1111.pf', 'SCREENCONNECT.WINDOWSCLIENT.E-0F0F0F0F.pf', 'MY-TOOL.EXE-00C0FFEE.pf',
  ]);
  assert.deepEqual(c.rows.map((x) => x.nameCut), [false, false, false, true, false]);
  // The LAST dash splits name from hash.
  assert.deepEqual([c.rows[4].exeName, c.rows[4].hash], ['MY-TOOL.EXE', '00C0FFEE']);
  const first = c.rows[1];
  assert.deepEqual(dateOf(first, 'prefetch-created'), ['2026-12-10T14:02:11.000Z']);
  assert.deepEqual(dateOf(first, 'prefetch-modified'), ['2026-12-18T07:32:20.000Z']);
  assert.equal(c.coverageFrom, '2024-03-01T09:00:00.000Z');
});

test('remote.toollogs: log lines are passed on, secrets files are never opened, and nothing is promised', NEEDS_PWSH, () => {
  const r = run('remote');
  const c = r.checks['remote.toollogs'];
  for (const x of c.rows) {
    assert.ok(S.TOOLLOG_ARTEFACTS[x.artefact], x.artefact);
    assert.ok(Array.isArray(x.lines) && x.lines.every((l) => typeof l === 'string'));
    assert.ok(x.lines.length <= S.TOOLLOG_MAX_LINES);
    assert.ok(x.lines.every((l) => l.length <= S.TOOLLOG_MAX_LINE_CHARS));
    // An artefact the contract says is times-only is never read.
    if (S.TOOLLOG_ARTEFACTS[x.artefact].read === 'times') assert.deepEqual([x.contentRead, x.lines.length, x.value], [false, 0, null], x.artefact);
  }
  const inc = c.rows.filter((x) => x.artefact === 'supremo.log-incoming');
  assert.deepEqual(inc.map((x) => x.path), ['C:\\ProgramData\\SupremoRemoteDesktop\\Log\\Supremo.00.Incoming.log', 'C:\\ProgramData\\SupremoRemoteDesktop\\Log\\Supremo.01.Incoming.log']);
  assert.equal(inc[0].lines.length, 3);
  assert.match(inc[0].lines[0], /connection from LAPTOP-EXAMPLE9$/);
  // An empty log is a row with no lines: "the log exists and is empty" is a fact.
  assert.deepEqual([inc[1].contentRead, inc[1].lines.length, inc[1].sizeBytes], [true, 0, 0]);
  // A long line is cut to the contract's length.
  assert.equal(rowBy(c, 'artefact', 'supremo.log-service').lines[0].length, S.TOOLLOG_MAX_LINE_CHARS);
  // A filtered log keeps only the lines with a wanted phrase, newest last, and says when it was cut.
  const trace = rowBy(c, 'artefact', 'anydesk.trace-service');
  assert.equal(trace.lines.length, S.TOOLLOG_MAX_LINES);
  assert.equal(trace.linesCut, true);
  assert.ok(trace.lines.every((l) => l.includes('anynet.relay_conn')));
  assert.match(trace.lines[trace.lines.length - 1], /line 900$/);
  assert.match(trace.lines[0], /line 102$/);
  // This PC's own Supremo ID; the per-account key exists but has no ID.
  const ids = c.rows.filter((x) => x.artefact === 'supremo.reg-client-id');
  assert.deepEqual(ids.map((x) => [x.scope, x.path, x.value, x.contentRead]), [
    ['machine', 'HKLM\\SOFTWARE\\WOW6432Node\\Supremo', '123 456 789', true],
    ['profile', 'HKU\\' + SID + '\\Software\\Supremo', null, false],
  ]);
  assert.equal(rowBy(c, 'artefact', 'chrome-remote-desktop.paired-clients').value, '2');
  // Events come from their properties (never the translated message), newest first.
  const ev = c.rows.filter((x) => x.artefact === 'chrome-remote-desktop.events');
  assert.deepEqual(ev.map((x) => x.eventId), [2, 1]);
  assert.deepEqual(ev[1].lines, ['Client connected: helper@fraud.example/chromoting_ftl_0001']);
  assert.deepEqual(dateOf(ev[1], 'event-time'), ['2026-12-10T14:42:10.000Z']);
  assert.equal(ev[0].lines[1].length, S.TOOLLOG_MAX_LINE_CHARS);
  // Only the "Email:" line of a Zoho log; a log with no such line is a row with none.
  assert.deepEqual(rowBy(c, 'artefact', 'zoho-assist.log-temp').lines, ['Email: helper@fraud.example']);
  assert.deepEqual(rowBy(c, 'artefact', 'zoho-assist.log-unattended').lines, []);
  // Quick Assist: times only.
  assert.deepEqual(dateOf(rowBy(c, 'artefact', 'quick-assist.first-session'), 'file-created'), ['2026-12-10T13:50:00.000Z']);
  assert.deepEqual(dateOf(rowBy(c, 'artefact', 'quick-assist.last-session-end'), 'file-modified'), ['2026-12-10T13:58:30.000Z']);
  // Key material and the content of files that must not be read never leave the PC.
  assert.ok(!r.stdout.includes('KEYMATERIAL'), 'a secrets file was read');
  assert.ok(!r.stdout.includes('MUST NOT BE READ') && !/"MUST"/.test(r.stdout), 'a file that must not be opened was read');
});

test('remote.syncro: the account name stays in main (stripMainOnly removes it) and is never on stderr', NEEDS_PWSH, () => {
  const r = run('remote');
  const c = r.checks['remote.syncro'];
  assert.equal(c.rows.length, 1);
  const row = c.rows[0];
  assert.deepEqual([row.regView, row.keyPath, row.hasUuid, row.serviceRunning], ['HKLM32', 'HKLM\\SOFTWARE\\WOW6432Node\\RepairTech\\Syncro', true, true]);
  assert.deepEqual(row.serviceNames, ['Syncro', 'SyncroLive']);
  assert.equal(row.shopSubdomain, 'northgate-example');
  assert.ok(!r.stderr.includes('northgate-example'));
  const safe = S.stripMainOnly(c);
  assert.ok(!JSON.stringify(safe).includes('northgate-example'));
  // The agent's own identifier is reported as present or not, never copied.
  assert.ok(!r.stdout.includes('00000000-aaaa-bbbb-cccc-000000000001'));
});

test('remote: a fresh PC gives "empty" where nothing may be found and "ok" where something always is', NEEDS_PWSH, () => {
  const r = run('remote', { fixture: 'bare-pc' });
  assertSteps('remote', assertSound('remote', r));
  assert.deepEqual(statuses(r), {
    'remote.uninstall': 'ok', 'remote.services': 'ok', 'remote.autoruns': 'empty', 'remote.files': 'empty',
    'remote.prefetch': 'ok', 'remote.toollogs': 'empty', 'remote.syncro': 'empty',
  });
});

test('remote: the chosen account not signed in is "failed: hive-not-loaded" (never loaded here), machine rows kept', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'no-hive' });
  assertSound('remote', r);
  assert.equal(r.data.profile.hiveLoaded, false);
  assert.deepEqual(statuses(r), {
    'remote.uninstall': 'failed', 'remote.services': 'ok', 'remote.autoruns': 'failed', 'remote.files': 'failed',
    'remote.prefetch': 'ok', 'remote.toollogs': 'failed', 'remote.syncro': 'ok',
  });
  for (const id of ['remote.uninstall', 'remote.autoruns', 'remote.files', 'remote.toollogs']) {
    assert.equal(S.errorCode(r.checks[id]), 'hive-not-loaded', id);
    assert.ok(r.checks[id].rows.length > 0, id + ' lost its machine rows');
  }
  assert.deepEqual(r.checks['remote.uninstall'].rows.map((x) => x.hive), ['HKLM64', 'HKLM64', 'HKLM32']);
  assert.ok(!r.checks['remote.autoruns'].rows.some((x) => x.kind.endsWith('-key') && x.scope === 'profile'));
});

test('remote: the chosen account\'s folder missing is "failed: profile-missing" for the checks that read it', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'no-profile-folder' });
  assertSound('remote', r);
  assert.equal(r.data.profile.pathExists, false);
  assert.deepEqual(statuses(r), {
    'remote.uninstall': 'ok', 'remote.services': 'ok', 'remote.autoruns': 'failed', 'remote.files': 'failed',
    'remote.prefetch': 'ok', 'remote.toollogs': 'failed', 'remote.syncro': 'ok',
  });
  for (const id of ['remote.autoruns', 'remote.files', 'remote.toollogs']) assert.equal(S.errorCode(r.checks[id]), 'profile-missing', id);
});

test('remote: the folder Windows records for the account (ProfileList) wins over the one in the scan settings', NEEDS_PWSH, () => {
  const r = run('remote', { env: { TM_STUB_PROFILE: 'D:\\Profiles\\sam' } });
  assertSound('remote', r);
  assert.equal(r.data.profile.path, 'D:\\Profiles\\sam');
  for (const c of r.data.checks) assert.equal(c.status, 'ok', c.id + ': ' + c.error);
  assert.ok(rowBy(r.checks['remote.files'], 'path', 'D:\\Profiles\\sam\\Downloads\\Supremo.exe'));
  assert.ok(!r.stdout.includes('Sam Carter'), 'the folder from the scan settings was used somewhere');

  // No record at all: the folder in the scan settings is used.
  const none = run('remote', { faults: 'no-profilelist' });
  assertSound('remote', none);
  assert.equal(none.data.profile.path, PROFILE);
});

test('remote: an account folder with an accent, a space and a percent sign is read like any other', NEEDS_PWSH, () => {
  const odd = 'C:\\Users\\Zo\u00eb 100%';
  const r = run('remote', { input: { profilePath: odd } });
  assertSound('remote', r);
  assert.equal(r.data.profile.path, odd);
  for (const c of r.data.checks) assert.equal(c.status, 'ok', c.id + ': ' + c.error);
  assert.deepEqual(r.data.checks.map((c) => c.rows.length), [4, 8, 12, 18, 5, 18, 1]);
  assert.ok(rowBy(r.checks['remote.files'], 'path', odd + '\\Downloads\\Supremo.exe'));
  assert.ok(rowBy(r.checks['remote.toollogs'], 'path', odd + '\\AppData\\Roaming\\UltraViewer\\Connection_IN_Log.txt'));
});

test('remote.prefetch: switched off, unreadable, missing and empty are four different answers, none of them "empty"', NEEDS_PWSH, () => {
  const expectFail = (faults, code, rows, re) => {
    const r = run('remote', { faults });
    assertSound('remote', r);
    const c = r.checks['remote.prefetch'];
    assert.equal(c.status, 'failed', faults);
    assert.equal(S.errorCode(c), code, faults + ': ' + c.error);
    assert.equal(c.rows.length, rows, faults);
    if (re) assert.match(c.error, re);
    return c;
  };
  // Windows told not to keep records: what is already there is still listed.
  expectFail('prefetch-off', 'source-off', 5, /EnablePrefetcher is 0/);
  expectFail('sysmain-off', 'source-off', 5, /SysMain/);
  expectFail('prefetch-off,no-prefetch', 'source-off', 0);
  expectFail('prefetch-denied', 'access-denied', 0);
  expectFail('no-prefetch-folder', 'canary-failed', 0);
  // Records are kept, the folder is there, and it is empty: this scan itself should have left one.
  expectFail('no-prefetch', 'canary-failed', 0);
});

test('remote.prefetch: at the row cap the newest are kept, truncated is set, and coverage is the oldest LISTED', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'many-pf' });
  assertSound('remote', r);
  const c = r.checks['remote.prefetch'];
  assert.equal(c.status, 'ok');
  assert.equal(c.rows.length, S.CHECKS['remote.prefetch'].maxRows);
  assert.equal(c.truncated, true);
  assert.equal(c.rows[0].pfName, 'SUPREMO.EXE-9F8E7D6C.pf');
  assert.equal(c.coverageFrom, '2026-11-01T10:00:00.000Z');
});

test('remote: canaries: a source that is never empty coming back empty is "failed"', NEEDS_PWSH, () => {
  const un = run('remote', { faults: 'no-uninstall' });
  assertSound('remote', un);
  assert.equal(un.checks['remote.uninstall'].status, 'failed');
  assert.equal(S.errorCode(un.checks['remote.uninstall']), 'canary-failed');
  assert.equal(un.checks['remote.uninstall'].rows.length, 2, 'the other two views are still listed');

  const sv = run('remote', { faults: 'no-services-key' });
  assertSound('remote', sv);
  assert.equal(sv.checks['remote.services'].status, 'failed');
  assert.equal(S.errorCode(sv.checks['remote.services']), 'canary-failed');

  const tk = run('remote', { faults: 'no-tasks' });
  assertSound('remote', tk);
  assert.equal(tk.checks['remote.autoruns'].status, 'failed');
  assert.equal(S.errorCode(tk.checks['remote.autoruns']), 'canary-failed');
  assert.equal(tk.checks['remote.autoruns'].rows.length, 8, 'Run keys and Startup folders are still listed');
});

test('remote: 32-bit PowerShell on 64-bit Windows cannot see the main program list, and says so', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'wow64' });
  assertSound('remote', r);
  const c = r.checks['remote.uninstall'];
  assert.equal(c.status, 'failed');
  assert.match(c.error, /32-bit program on 64-bit Windows/);
  assert.ok(!c.rows.some((x) => x.hive === 'HKLM64'));
});

test('remote: one part of a check failing marks the check "failed" with the reason and keeps the other parts', NEEDS_PWSH, () => {
  const sysLog = run('remote', { faults: 'winevent-throw:System' });
  assertSound('remote', sysLog);
  let c = sysLog.checks['remote.services'];
  assert.deepEqual([c.status, c.rows.length], ['failed', 8]);
  assert.match(c.error, /^error: service-installed events in the System log: The event log could not be read\. \(stub\)$/);
  assert.ok(c.rows.every((x) => dateOf(x, 'service-7045').length === 0));

  const appLog = run('remote', { faults: 'winevent-throw:Application' });
  assertSound('remote', appLog);
  c = appLog.checks['remote.toollogs'];
  assert.deepEqual([c.status, c.rows.length], ['failed', 16]);
  assert.match(c.error, /chrome-remote-desktop\.events/);
  assert.equal(appLog.checks['remote.services'].status, 'ok');

  const cim = run('remote', { faults: 'cim-service-throw' });
  assertSound('remote', cim);
  c = cim.checks['remote.services'];
  assert.deepEqual([c.status, c.rows.length], ['failed', 8]);
  assert.ok(c.rows.every((x) => x.state === null), 'a state was reported although it could not be read');
  // The contract's serviceRunning may be null since the review: "could not
  // tell" is null (never false, which would read as a leftover agent) PLUS a
  // failed check that says why, and a note.
  assert.equal(cim.checks['remote.syncro'].status, 'failed');
  assert.match(cim.checks['remote.syncro'].error, /^error: whether the Syncro services are running: /);
  assert.equal(cim.checks['remote.syncro'].rows[0].serviceRunning, null);
  assert.deepEqual(cim.checks['remote.syncro'].notes, ['Windows would not say whether the Syncro agent is running']);

  const proc = run('remote', { faults: 'cim-process-throw' });
  assertSound('remote', proc);
  c = proc.checks['remote.files'];
  assert.equal(c.status, 'failed');
  assert.match(c.error, /^error: programs running now: /);
  assert.ok(c.rows.length > 0 && !c.rows.some((x) => x.origins.includes('process')));

  const log = run('remote', { faults: 'log-unreadable' });
  assertSound('remote', log);
  c = log.checks['remote.toollogs'];
  assert.deepEqual([c.status, c.rows.length], ['failed', 18]);
  const bad = rowBy(c, 'artefact', 'anydesk.trace-connections');
  assert.deepEqual([bad.contentRead, bad.lines.length], [false, 0]);
  assert.equal(bad.dates.length, 2, 'the file times are still reported');
});

test('remote: registry access refused is "failed: access-denied", and remote.files says its own list is short', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'reg-throw:Uninstall' });
  assertSound('remote', r);
  const c = r.checks['remote.uninstall'];
  assert.deepEqual([c.status, c.rows.length], ['failed', 0]);
  assert.equal(S.errorCode(c), 'access-denied');
  const f = r.checks['remote.files'];
  assert.equal(f.status, 'failed');
  assert.match(f.error, /the list of installed programs was not read in full/);
  assert.ok(f.rows.length > 0);

  const sub = run('remote', { faults: 'subkey-throw:Services' });
  assertSound('remote', sub);
  assert.equal(S.errorCode(sub.checks['remote.services']), 'access-denied');
  // The cause, not PowerShell's wrapper text.
  assert.ok(!/Exception calling/.test(sub.checks['remote.services'].error));
  assert.match(sub.checks['remote.files'].error, /the list of services was not read in full/);
});

test('remote: key times unreadable is "failed" on the checks that date things by them; the rows stay', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'regtime-broken' });
  assertSound('remote', r);
  assert.deepEqual(statuses(r), {
    'remote.uninstall': 'failed', 'remote.services': 'failed', 'remote.autoruns': 'failed', 'remote.files': 'ok',
    'remote.prefetch': 'ok', 'remote.toollogs': 'failed', 'remote.syncro': 'failed',
  });
  assert.deepEqual(r.data.checks.map((c) => c.rows.length), [4, 8, 12, 18, 5, 18, 1]);
  assert.match(r.checks['remote.uninstall'].error, /registry key times could not be read/);
  for (const x of r.checks['remote.uninstall'].rows) assert.deepEqual(dateOf(x, 'reg-key-lastwrite'), []);
});

test('remote: a drive with no alternate data streams (FAT, exFAT) gives no download mark and no failure', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'no-streams' });
  assertSound('remote', r);
  const c = r.checks['remote.files'];
  assert.equal(c.status, 'ok');
  assert.ok(c.rows.every((x) => x.zoneText === null));
});

test('remote: signature checks that all throw give CheckFailed rows, not a lost check', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'authenticode-throw' });
  assertSound('remote', r);
  const c = r.checks['remote.files'];
  assert.equal(c.rows.length, 18);
  assert.ok(c.rows.filter((x) => x.exists && !x.cloudOnly).every((x) => x.sigStatus === 'CheckFailed'));
});

test('remote.files: the signature cap is honoured and reported (rows NotChecked, plus a note in the result)', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'many-files' });
  assertSound('remote', r);
  const c = r.checks['remote.files'];
  assert.equal(c.status, 'ok');
  assert.equal(c.rows.length, 198);
  const onDisk = c.rows.filter((x) => x.exists && !x.cloudOnly);
  assert.equal(onDisk.filter((x) => x.sigStatus !== 'NotChecked').length, 150, 'files signature-checked');
  assert.equal(onDisk.filter((x) => x.sigStatus === 'NotChecked').length, 42);
  // The files something on the PC points at are checked before the ones that are merely lying in Downloads.
  assert.equal(rowBy(c, 'path', 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe').sigStatus, 'Valid');
  assert.deepEqual(c.notes, ['The signature of 42 program files was not checked, because the limit of 150 files or 45 seconds was reached']);
});

test('remote.files and remote.autoruns: not being able to read where the account keeps its folders is a failure, not a guess', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'reg-throw:User Shell Folders' });
  assertSound('remote', r);
  const f = r.checks['remote.files'];
  assert.equal(f.status, 'failed');
  assert.match(f.error, /access-denied: where the account keeps its Desktop and Downloads: /);
  assert.ok(f.rows.length > 0);
  const a = r.checks['remote.autoruns'];
  assert.equal(a.status, 'failed');
  assert.match(a.error, /^access-denied: where the account keeps its Startup folder: /);
  assert.equal(a.rows.length, 12, 'the usual Startup folder is still read');
});

test('remote.syncro: Syncro services and folder with no registry key is one row that says so', NEEDS_PWSH, () => {
  const r = run('remote', { faults: 'no-syncro-key' });
  assertSound('remote', r);
  const c = r.checks['remote.syncro'];
  assert.equal(c.status, 'ok');
  assert.equal(c.rows.length, 1);
  const row = c.rows[0];
  assert.deepEqual([row.regView, row.keyPath, row.shopSubdomain, row.hasUuid, row.serviceRunning], ['none', null, null, false, true]);
  assert.deepEqual(row.serviceNames, ['Syncro', 'SyncroLive']);
  assert.deepEqual(dateOf(row, 'folder-created'), ['2025-02-11T11:00:00.000Z']);
});

// ---------- time limits ----------
// The harness runs a COPY of the collector with one number at its top changed
// (a budget, or a cap), so the limit is reached without waiting for it.

test('quick: a check that runs past its budget is "timedOut" and keeps the rows it had', NEEDS_PWSH, () => {
  // Each owner look-up takes 60 ms in the fake; the budget is cut to 400 ms.
  const r = run('quick', { faults: 'owner-slow,budget:quick.processes=400' });
  assertSteps('quick', assertSound('quick', r));
  const c = r.checks['quick.processes'];
  assert.equal(c.status, 'timedOut');
  assert.equal(S.errorCode(c), 'budget');
  assert.ok(c.rows.length < 15, 'the list was not cut short');
  assert.ok(c.ms >= 400);
  // The checks after it still run.
  assert.equal(r.checks['quick.services'].status, 'ok');
});

test('quick: the cap on owner look-ups is honoured and reported (ownerSid null, plus a note in the result)', NEEDS_PWSH, () => {
  const r = run('quick', { faults: 'set:OwnerMaxMs=0' });
  assertSound('quick', r);
  const c = r.checks['quick.processes'];
  assert.equal(c.status, 'ok');
  assert.equal(c.rows.length, 15);
  assert.ok(c.rows.every((x) => x.ownerSid === null));
  assert.deepEqual(c.notes, ['Which account 15 programs are running as was not looked up, because the limit of 0 seconds was reached']);
});

test('every check with a loop stops at its budget: "timedOut", code "budget", never a canary failure and never "empty"', NEEDS_PWSH, async () => {
  const ids = [...S.COLLECTORS.quick.checks, ...S.COLLECTORS.remote.checks].filter((id) => id !== 'remote.syncro');
  await warm([...ids, 'remote.syncro'].map((id) => [id.split('.')[0], { faults: 'budget:' + id + '=-1' }]));
  for (const id of ids) {
    const which = id.split('.')[0];
    const r = run(which, { faults: 'budget:' + id + '=-1' });
    assertSteps(which, assertSound(which, r));
    const c = r.checks[id];
    assert.equal(c.status, 'timedOut', id + ': ' + c.error);
    assert.equal(S.errorCode(c), 'budget', id);
    assert.ok(!/canary-failed/.test(c.error), id + ' blamed a canary for its own time limit: ' + c.error);
    for (const other of r.data.checks) if (other.id !== id) assert.notEqual(other.status, 'timedOut', other.id);
  }
  // A list that was cut short makes remote.files say its own list may be short.
  const cut = run('remote', { faults: 'budget:remote.services=-1' });
  assert.equal(cut.checks['remote.files'].status, 'failed');
  assert.match(cut.checks['remote.files'].error, /the list of services was not read in full/);
  // remote.syncro has no loop to stop in: it is one short look-up and always runs to its end.
  const syn = run('remote', { faults: 'budget:remote.syncro=-1' });
  assertSound('remote', syn);
  assert.equal(syn.checks['remote.syncro'].status, 'ok');
});

// ---------- both: modes and input ----------

for (const which of ['quick', 'remote']) {
  test(which + ': selftest mode touches nothing: every check is "skipped" with the reason "selftest"', NEEDS_PWSH, () => {
    // Every source is rigged to throw: selftest must not go near them.
    const r = run(which, { input: { mode: 'selftest' }, faults: 'cim-process-throw,cim-service-throw,net-throw,reg-throw:Uninstall,winevent-throw:System' });
    assertSteps(which, assertSound(which, r));
    assert.equal(r.data.input.mode, 'selftest');
    for (const c of r.data.checks) assert.deepEqual([c.status, c.rows.length, c.error, c.coverageFrom], ['skipped', 0, 'selftest', null], c.id);
  });

  test(which + ': PowerShell locked down (Constrained Language) makes every check "failed" with that reason, not a crash', NEEDS_PWSH, () => {
    const r = run(which, { env: { TM_STUB_CLM: '1' } });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(S.validateCollectorOutput(r.data), []);
    assert.equal(r.data.host.languageMode, 'ConstrainedLanguage');
    assert.equal(r.data.checks.length, S.COLLECTORS[which].checks.length);
    for (const c of r.data.checks) {
      assert.deepEqual([c.status, c.rows.length], ['failed', 0], c.id);
      assert.equal(S.errorCode(c), 'constrained-language', c.id);
    }
  });

  test(which + ': bad scan settings stop the script before anything is read: exit 1, one @@FATAL@@ line, no JSON', NEEDS_PWSH, async () => {
    const good = { sinceUnixMs: 1796823000000, profileSid: SID, profilePath: PROFILE, toolName: '', mode: 'scan' };
    const bad = (change) => JSON.stringify(Object.assign({}, good, change));
    const without = (name) => { const o = Object.assign({}, good); delete o[name]; return JSON.stringify(o); };
    const cases = [
      ['no settings at all', null, null],
      ['empty settings', '', null],
      ['not JSON', '{not json', null],
      ['JSON that is not an object', '[1,2]', null],
      ['no account', without('profileSid'), null],
      ['a built-in account, not a person\'s', bad({ profileSid: 'S-1-5-18' }), null],
      ['a lower-case SID', bad({ profileSid: SID.toLowerCase() }), null],
      ['a SID with a path in it', bad({ profileSid: SID + '\\..\\S-1-5-18' }), 'S-1-5-18'],
      ['a SID with a wildcard', bad({ profileSid: 'S-1-5-21-*' }), null],
      ['a SID that is a number', bad({ profileSid: 15 }), null],
      ['a very long SID', bad({ profileSid: 'S-1-5-21' + '-1234567890'.repeat(20) }), null],
      ['no date', without('sinceUnixMs'), null],
      ['a date as text', bad({ sinceUnixMs: '1796823000000' }), null],
      ['a date as a date string', bad({ sinceUnixMs: '2026-12-09T13:30:00Z' }), null],
      ['a date before 2000', bad({ sinceUnixMs: 1 }), null],
      ['a date after 2100', bad({ sinceUnixMs: 9e15 }), null],
      ['a date that is true', bad({ sinceUnixMs: true }), null],
      ['no folder', without('profilePath'), null],
      ['a folder that is not a full path', bad({ profilePath: 'Users\\Sam Carter' }), 'Sam Carter'],
      ['a folder that climbs out with ..', bad({ profilePath: 'C:\\Users\\Sam Carter\\..\\Public' }), 'Public'],
      ['a network folder', bad({ profilePath: '\\\\server\\share\\sam' }), 'server'],
      ['a folder with a quote in it', bad({ profilePath: 'C:\\Users\\Sam" ; calc ; "' }), 'calc'],
      ['a folder with a wildcard', bad({ profilePath: 'C:\\Users\\*' }), null],
      ['a folder that is a list', bad({ profilePath: ['C:\\Users\\Sam Carter'] }), null],
      ['a setting the script does not know', bad({ extra: 'surprise-value' }), 'surprise-value'],
      ['a mode it does not know', bad({ mode: 'Scan' }), null],
      ['a mode that is a number', bad({ mode: 2 }), null],
      ['a program name that is too long', bad({ toolName: 'x'.repeat(S.TOOL_NAME_MAX + 1) }), 'xxxxxxxx'],
      ['a program name with a line break', bad({ toolName: 'supremo\nremote' }), 'supremo'],
    ];
    await warm(cases.map((c) => [which, { rawInput: c[1] }]));
    for (const [what, raw, mustNotEcho] of cases) {
      const r = run(which, { rawInput: raw });
      assert.equal(r.code, 1, what + ': exit code');
      assert.equal(r.stdout.trim(), '', what + ': stdout must be empty');
      assert.equal(r.stderrLines.length, 1, what + ': stderr was ' + JSON.stringify(r.stderr.slice(0, 300)));
      assert.match(r.stderrLines[0], /^@@FATAL@@(No scan settings were passed\.|The scan settings are not valid: .+)$/, what);
      if (mustNotEcho) assert.ok(!r.stderr.includes(mustNotEcho), what + ': the bad value was repeated in the error');
    }
  });

  test(which + ': settings at the edges of what is allowed are accepted', NEEDS_PWSH, async () => {
    const good = { sinceUnixMs: 1796823000000, profileSid: SID, profilePath: PROFILE };
    const edges = [{}, { sinceUnixMs: 946684800000.5 }, { profilePath: PROFILE + '\\' }, { profileSid: 'S-1-12-1-1111111111-2222222222-3333333333-4444444444' },
      { toolName: 'x'.repeat(S.TOOL_NAME_MAX), mode: 'selftest' }, { toolName: null }];
    await warm(edges.map((e) => [which, { rawInput: JSON.stringify(Object.assign({}, good, e)) }]));
    const ok = (change) => {
      const r = run(which, { rawInput: JSON.stringify(Object.assign({}, good, change)) });
      assert.equal(r.code, 0, JSON.stringify(change) + ': ' + r.stderr.slice(0, 300));
      assert.deepEqual(S.validateCollectorOutput(r.data), [], JSON.stringify(change));
      return r;
    };
    // toolName and mode left out; a date with a fraction; a trailing backslash; an Entra ID account.
    assert.equal(ok({}).data.input.mode, 'scan');
    assert.equal(ok({ sinceUnixMs: 946684800000.5 }).data.input.sinceUtc, '2000-01-01T00:00:00.000Z');
    assert.equal(ok({ profilePath: PROFILE + '\\' }).data.profile.path, PROFILE);
    assert.equal(ok({ profileSid: 'S-1-12-1-1111111111-2222222222-3333333333-4444444444' }).data.profile.sid, 'S-1-12-1-1111111111-2222222222-3333333333-4444444444');
    assert.equal(ok({ toolName: 'x'.repeat(S.TOOL_NAME_MAX), mode: 'selftest' }).data.input.toolNameGiven, true);
    assert.equal(ok({ toolName: null }).data.input.toolNameGiven, false);
  });
}

test('quick finishes in a few seconds against the fake PC (the real figure is a bench job)', NEEDS_PWSH, () => {
  const r = run('quick');
  const total = r.data.checks.reduce((n, c) => n + c.ms, 0);
  assert.ok(total < 5000, 'the three checks took ' + total + ' ms against fakes');
});
