'use strict';

// Issue Scanner, collector side: collect.ps1 and surface.ps1.
//
// Two halves:
//   1. Checks on the script text (always run): plain ASCII, read-only, every
//      CIM read has a time limit, the check names and reason codes are the
//      contract's.
//   2. The scripts run on PowerShell 7 against a fake Windows (test/scanner/ps):
//      the shape of the answer, one-item lists, and what a failed, missing,
//      refused or hung read looks like. Skipped when PowerShell 7 is not found
//      (set TM_TEST_PWSH to its path).
//
// What half 2 shows is the JSON shape and the script's own logic. It does NOT
// show how Windows PowerShell 5.1 or a real Windows behaves: nothing here has
// been run on Windows.

const { test, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const COLLECT = path.join(ROOT, 'src', 'main', 'scanner', 'collect.ps1');
const SURFACE = path.join(ROOT, 'src', 'main', 'scanner', 'surface.ps1');
const HARNESS = path.join(__dirname, 'ps', 'harness.ps1');
const PROBE = path.join(__dirname, 'ps', 'helpers-probe.ps1');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'ps', 'contract-sample-fragment.json'), 'utf8'));
const collectSrc = fs.readFileSync(COLLECT, 'utf8');
const surfaceSrc = fs.readFileSync(SURFACE, 'utf8');

const CHECKS = ('system windowsVersion secureBoot tpm memory volumes volumeDisks optimise physicalDisks smart failurePredict '
  + 'dirtyVolumes pendingReboot defender defenderExclusions avProducts firewall uac activation bitlocker problemDevices startup '
  + 'tasks services events appEvents minidumps lastHotfix junk battery powerPlan hosts proxy policies restore defaults printJobs '
  + 'net browserExt imageHealth timeSync accounts').split(' ');
const REASONS = ['no-cmdlet', 'denied', 'timeout', 'skipped', 'failed', 'no-answer'];

function findPwsh() {
  if (process.env.TM_TEST_PWSH) return fs.existsSync(process.env.TM_TEST_PWSH) ? process.env.TM_TEST_PWSH : '';
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['pwsh'], { encoding: 'utf8' });
  return which.status === 0 ? String(which.stdout).split(/\r?\n/)[0].trim() : '';
}
const PWSH = findPwsh();
const skipPs = PWSH ? false : 'PowerShell 7 (pwsh) not found: set TM_TEST_PWSH to run the scanner scripts against the fake Windows';

// Lines of a script that are code (comment lines and here-string text dropped
// only where a test says so).
const codeLines = (src) => src.split('\n').filter((l) => !/^\s*#/.test(l));

// ---------------------------------------------------------------------------
// 1. The script text
// ---------------------------------------------------------------------------
test('both scripts are plain ASCII with Unix line ends, no tabs, no trailing spaces', () => {
  for (const [name, src] of [['collect.ps1', collectSrc], ['surface.ps1', surfaceSrc]]) {
    const bad = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /[^\x20-\x7E]/.test(l) || / $/.test(l));
    assert.deepEqual(bad.slice(0, 5), [], name + ' has a line that is not plain ASCII, or ends in a space');
  }
});

test('collect.ps1 is version 2.0.0 and its step total matches its Step calls', () => {
  assert.match(collectSrc, /^\$out\.collectorVersion = '2\.0\.0'$/m);
  const steps = collectSrc.split('\n').filter((l) => /^\s*Step '/.test(l)).length;
  const total = Number(/^\$script:StepTotal = (\d+)$/m.exec(collectSrc)[1]);
  assert.equal(total, steps);
  assert.equal(total, 11);
});

test('collect.ps1 keeps the time limits of the contract', () => {
  const num = (name) => Number(new RegExp('^\\$' + name + '\\s+= (\\d+)', 'm').exec(collectSrc)[1]);
  assert.equal(num('BudgetMs'), 150000);
  assert.equal(num('CimTimeoutSec'), 20);
  assert.equal(num('LimitMs'), 20000);
  assert.equal(num('DiskLimitMs'), 15000);
  assert.equal(num('EventLimitMs'), 30000);
  assert.equal(num('TaskLimitMs'), 30000);
  assert.equal(num('ImageLimitMs'), 60000);
  assert.equal(num('MaxTasks'), 200);
  // The budget plus the longest a started read may overrun stays inside scan.js's 210 s.
  assert.ok(num('BudgetMs') + num('TailMs') + 20000 <= 210000);
});

test('every CIM read goes through Read-Cim, which sets the time limit', () => {
  const uses = codeLines(collectSrc).filter((l) => /Get-CimInstance|Get-WmiObject|gwmi\b|gcim\b/.test(l));
  assert.equal(uses.length, 1, 'only Read-Cim may call Get-CimInstance');
  assert.match(uses[0], /\$r\.rows = @\(Get-CimInstance @a\)/);
  assert.match(collectSrc, /OperationTimeoutSec = \$CimTimeoutSec/);
  assert.doesNotMatch(collectSrc, /Get-WmiObject/);
});

test('check names and reason codes used by collect.ps1 are the contract\'s', () => {
  const names = new Set();
  for (const m of collectSrc.matchAll(/Set-NotRead '([A-Za-z]+)'/g)) names.add(m[1]);
  for (const m of collectSrc.matchAll(/Set-Failed '([A-Za-z]+)'/g)) names.add(m[1]);
  for (const m of collectSrc.matchAll(/Read-Events '([A-Za-z]+)'/g)) names.add(m[1]);
  for (const l of collectSrc.split('\n')) {
    const m = /Test-Go ((?:'[A-Za-z]+'(?:, )?)+)/.exec(l);
    if (m) for (const n of m[1].matchAll(/'([A-Za-z]+)'/g)) names.add(n[1]);
  }
  const unknown = [...names].filter((n) => !CHECKS.includes(n));
  assert.deepEqual(unknown, []);
  const unused = CHECKS.filter((n) => !names.has(n));
  assert.deepEqual(unused, [], 'every check of the contract can be reported as not read');
  // A reason written as a literal is one of the six.
  const why = new Set();
  for (const m of collectSrc.matchAll(/Set-NotRead '[A-Za-z]+' '([a-z-]+)'/g)) why.add(m[1]);
  // A reason held in a variable comes from Get-Reason or from a read's state.
  const fromGetReason = /function Get-Reason \{[\s\S]*?\n\}/.exec(collectSrc)[0];
  for (const m of fromGetReason.matchAll(/return '([a-z-]+)'/g)) why.add(m[1]);
  assert.deepEqual([...why].filter((w) => !REASONS.includes(w)), []);
});

test('collect.ps1 never decides on words in a command\'s output, and never asks the time service', () => {
  const code = codeLines(collectSrc).join('\n');
  assert.doesNotMatch(code, /w32tm/i, 'w32tm output is localised (and /resync changes the clock)');
  assert.doesNotMatch(code, /chkntfs|fsutil(\.exe)?\s+dirty/i);
  assert.doesNotMatch(code, /netsh/i);
  // Dism is asked in English and read by exit code first.
  assert.match(code, /\/English \/Online \/Cleanup-Image \/CheckHealth/);
  assert.doesNotMatch(code, /RestoreHealth|ScanHealth|StartComponentCleanup/i);
  // The Windows image check is the read-only one.
  assert.match(code, /Repair-WindowsImage -Online -CheckHealth/);
});

test('the scanner scripts are read-only: no command that changes the PC', () => {
  // Verbs that change something. Local helper functions of the collector that
  // only fill its own tables are named here and nowhere else.
  const own = new Set(['Set-NotRead', 'Set-Failed', 'New-Object', 'New-TmRunspace', 'Stop-Now', 'Start-Sleep', 'Invoke-Limited', 'Invoke-Native',
    'Stop-Tree', 'Repair-WindowsImage', 'Repair-Volume', 'Expand-For', 'Join-Dir', 'Open-RegKey', 'Close-RegKey']);
  const changing = /^(Set|New|Remove|Clear|Add|Stop|Start|Restart|Enable|Disable|Invoke|Repair|Rename|Move|Copy|Out|Export|Register|Unregister|Install|Uninstall|Update|Reset|Write|Mount|Dismount|Format|Initialize|Optimize|Suspend|Resume|Unblock|Import|Save|Push|Send|Publish|Expand|Join|Open|Close|Lock|Unlock|Grant|Revoke|Protect|Unprotect|Backup|Restore|Checkpoint|Compress|Edit|Limit|Merge|Split|Sync|Use|Wait|Debug|Trace|Deny|Submit|Approve|Complete|Confirm|Connect|Disconnect|Enter|Exit|Hide|Show|Pop|Redo|Undo|Request|Resize|Step|Switch)-[A-Za-z]+$/;
  const allowed = new Set([...own, 'Confirm-SecureBootUEFI', 'Write-Output']);
  for (const [name, src] of [['collect.ps1', collectSrc], ['surface.ps1', surfaceSrc]]) {
    const found = new Set();
    for (const l of codeLines(src)) for (const m of l.matchAll(/(?<![\w\\-])([A-Z][a-z]+-[A-Za-z0-9]+)\b/g)) if (changing.test(m[1]) && !allowed.has(m[1])) found.add(m[1]);
    assert.deepEqual([...found], [], name + ' uses a command that could change the PC');
    const code = codeLines(src).join('\n');
    assert.doesNotMatch(code, /Set-ItemProperty|New-ItemProperty|Remove-Item|reg(\.exe)?\s+(add|delete|import)|sc(\.exe)?\s+(config|start|stop)|\bnet\s+(start|stop)\b|\bbcdedit\b|\bschtasks\b|\bshutdown\b/i);
    assert.doesNotMatch(code, /\.(SetValue|DeleteValue|DeleteSubKey|DeleteSubKeyTree|CreateSubKey)\(/);
    assert.doesNotMatch(code, /WriteAllText|WriteAllBytes|WriteAllLines|AppendAllText|\.Delete\(|\[IO\.File\]::(Move|Copy|Create)/i);
    assert.doesNotMatch(code, /OpenSubKey\([^)]*,\s*\$true\)/, 'registry keys are opened read-only');
  }
  // Stop-Tree only ever ends a program this script started itself, at its limit.
  assert.equal((codeLines(collectSrc).join('\n').match(/Stop-Tree /g) || []).length, 2, 'its definition and its one use');
  assert.match(collectSrc, /if \(-not \$p\.WaitForExit\(\(Get-Limit \$TimeoutMs\)\)\) \{\s+Stop-Tree \$p\n/);
  assert.match(collectSrc, /\$psi\.Arguments = "\/PID \$\(\$Process\.Id\) \/T \/F"/);
  // The two Repair- commands are the read-only forms.
  assert.equal((collectSrc.match(/Repair-WindowsImage/g) || []).length, (collectSrc.match(/Repair-WindowsImage -Online -CheckHealth/g) || []).length + codeCommentCount(collectSrc, 'Repair-WindowsImage'));
  assert.doesNotMatch(collectSrc, /Repair-Volume/);
  const rv = codeLines(surfaceSrc).filter((l) => /Repair-Volume/.test(l));
  assert.equal(rv.length, 1);
  assert.match(rv[0], /Repair-Volume -DriveLetter \$letter -Scan /);
  assert.doesNotMatch(codeLines(surfaceSrc).join('\n'), /-OfflineScanAndFix|-SpotFix/);
});
function codeCommentCount(src, word) {
  return src.split('\n').filter((l) => /^\s*#/.test(l)).join('\n').split(word).length - 1;
}

test('the block an older suite runs on its own is still there, word for word, before the print-job marker', () => {
  const start = collectSrc.indexOf('$out.defaultsRaw = Safe {');
  const end = collectSrc.indexOf('# ---------- Stuck print jobs');
  assert.ok(start > 0 && end > start);
  const block = collectSrc.slice(start, end);
  for (const w of ['systemRoot', 'userinit', 'bootExecute', 'exefile']) assert.match(block, new RegExp('^    ' + w + '\\s+= ', 'm'), w);
  assert.doesNotMatch(block, /Set-NotRead|Test-Go|Read-Cim|Invoke-Limited/, 'the block must run with only Safe and Get-ItemProperty');
});

test('collect.ps1 writes one line of pure-ASCII JSON and ends the process itself after a read was given up on', () => {
  assert.match(collectSrc, /\$json = \$out \| ConvertTo-Json -Depth 8 -Compress/);
  assert.match(collectSrc, /\[regex\]::Replace\(\$json, '\[\^\\x00-\\x7F\]'/);
  assert.match(collectSrc, /^if \(\$script:LeftBehind -gt 0\) \{ Stop-Now \}$/m);
  // Nothing is written after the answer.
  const tail = collectSrc.slice(collectSrc.indexOf('[Console]::Out.WriteLine($json)'));
  assert.doesNotMatch(tail, /\bStep '/);
});

test('surface.ps1 leaves external volumes out and lists them', () => {
  assert.match(surfaceSrc, /if \(\$ext -eq \$true\) \{ \$skipped \+= /);
  assert.match(surfaceSrc, /^\$out\.volumes = @\(\$results\)$/m);
  assert.match(surfaceSrc, /^\$out\.skippedExternal = @\(\$skipped\)$/m);
});

// ---------------------------------------------------------------------------
// 2. The scripts against the fake Windows
// ---------------------------------------------------------------------------
let seq = 0;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scanner-test-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* left for the system to clear */ } });

function runPs(script, faults, fixture) {
  const dump = path.join(TMP, 'dump-' + (++seq) + '.json');
  const env = Object.assign({}, process.env, { TM_STUB_FAULTS: faults || '', TM_STUB_DUMP: dump, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' });
  return new Promise((resolve, reject) => {
    execFile(PWSH, ['-NoProfile', '-NonInteractive', '-File', HARNESS, '-Script', script, '-Fixture', fixture || 'home-pc'],
      { env, encoding: 'buffer', timeout: 120000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        const out = stdout.toString('utf8');
        const errText = stderr.toString('utf8');
        if (err && err.code !== 0 && !out.includes('{')) return reject(new Error('The script gave no JSON (' + (err.message || err) + '):\n' + errText.slice(0, 2000)));
        // As ps-runner.js does: from the first { to the last }.
        const a = out.indexOf('{'), b = out.lastIndexOf('}');
        let data = null;
        try { data = JSON.parse(out.slice(a, b + 1)); } catch (e) { return reject(new Error('The JSON did not parse: ' + e.message + '\n' + out.slice(0, 500))); }
        let calls = [], runspaces = 0;
        try { const d = JSON.parse(fs.readFileSync(dump, 'utf8')); calls = d.calls || []; runspaces = d.runspaces || 0; } catch { /* no log */ }
        resolve({ data, raw: stdout, stderr: errText, steps: errText.split(/\r?\n/).filter((l) => l.startsWith('@@STEP@@')), code: err ? err.code : 0, calls, runspaces });
      });
  });
}
const collect = (faults, fixture) => runPs(COLLECT, faults, fixture);
const surface = (faults, fixture) => runPs(SURFACE, faults, fixture);
const only = (obj) => Object.keys(obj).sort();
function assertReasons(notRead) {
  for (const [k, v] of Object.entries(notRead)) {
    assert.ok(CHECKS.includes(k), 'notRead names an unknown check: ' + k);
    assert.ok(REASONS.includes(v), 'notRead.' + k + ' has an unknown reason: ' + v);
  }
}

// The lists of the answer: [dotted path]. Each must be a JSON list, never a
// bare object, whatever it holds.
const LISTS = ['accountsChecked.names', 'accountsChecked.notLoaded', 'volumes', 'optimise.volumes', 'physicalDisks', 'smart', 'security.firewallDisabled',
  'security.firewallProfiles', 'security.avProducts', 'problemDevices', 'startup', 'stoppedAutoServices', 'events.diskErrors.byDisk', 'events.bugchecks',
  'events.appErrors', 'network.hostsEntries', 'network.proxy.accounts', 'network.proxy.policy', 'failurePredict', 'dirtyVolumes', 'policyHijacks', 'policies',
  'defaults', 'assocHijack', 'printJobs', 'net.dns', 'net.apipa', 'defenderExclusions.paths', 'defenderExclusions.processes', 'defenderExclusions.extensions',
  'defenderExclusions.ipAddresses', 'suspiciousTasks', 'tasks'];
const at = (obj, dotted) => dotted.split('.').reduce((v, k) => (v == null ? v : v[k]), obj);

// Does `got` have the keys and value types of the contract sample?
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const PARTIAL = new Set(['', '.system', '.security', '.network']); // the sample is a fragment of these
const EXAMPLE = new Set(['.notRead']);                             // an example of content, not a shape
function sameShape(sample, got, where, problems) {
  const ts = typeOf(sample), tg = typeOf(got);
  if (EXAMPLE.has(where)) { if (tg !== ts) problems.push(where + ': ' + tg + ', the sample has ' + ts); return; }
  if (ts === 'null') return; // the sample shows this field as "not read": any type when read
  if (tg === 'null') { problems.push(where + ': null, the sample has ' + ts); return; }
  if (ts !== tg) { problems.push(where + ': ' + tg + ', the sample has ' + ts); return; }
  if (ts === 'object') {
    for (const k of Object.keys(sample)) {
      if (!(k in got)) { problems.push(where + '.' + k + ': missing'); continue; }
      sameShape(sample[k], got[k], where + '.' + k, problems);
    }
    if (!PARTIAL.has(where)) for (const k of Object.keys(got)) if (!(k in sample)) problems.push(where + '.' + k + ': not in the contract');
  } else if (ts === 'array' && sample.length && typeOf(sample[0]) === 'object') {
    const required = Object.keys(sample[0]).filter((k) => sample.every((s) => k in s));
    const allowed = new Set(sample.flatMap((s) => Object.keys(s)));
    const types = {};
    for (const s of sample) for (const k of Object.keys(s)) (types[k] = types[k] || new Set()).add(typeOf(s[k]));
    got.forEach((g, i) => {
      const w = where + '[' + i + ']';
      if (typeOf(g) !== 'object') { problems.push(w + ': ' + typeOf(g) + ', the sample has object'); return; }
      for (const k of required) if (!(k in g)) problems.push(w + '.' + k + ': missing');
      for (const k of Object.keys(g)) {
        if (!allowed.has(k)) { problems.push(w + '.' + k + ': not in the contract'); continue; }
        const t = typeOf(g[k]);
        const seen = [...types[k]].filter((x) => x !== 'null');
        if (t !== 'null' && seen.length && !types[k].has(t)) problems.push(w + '.' + k + ': ' + t + ', the sample has ' + [...types[k]].join(' or '));
      }
    });
  } else if (ts === 'array' && sample.length) {
    got.forEach((g, i) => { if (typeOf(g) !== typeOf(sample[0])) problems.push(where + '[' + i + ']: ' + typeOf(g)); });
  }
}

describe('collect.ps1 against the fake Windows (PowerShell 7, not Windows)', { skip: skipPs, concurrency: 4 }, () => {
  it('a readable PC: everything read, the shape of the contract sample', async () => {
    const r = await collect('');
    const d = r.data;
    assert.equal(r.code, 0);
    assert.equal(d.collectorVersion, '2.0.0');
    assert.deepEqual(d.notRead, {});
    const problems = [];
    sameShape(SAMPLE, d, '', problems);
    assert.deepEqual(problems, []);
    for (const p of LISTS) assert.ok(Array.isArray(at(d, p)), p + ' is not a list');
    // 11 steps, numbered 1/11 to 11/11, on stderr only.
    assert.equal(r.steps.length, 11);
    assert.match(r.steps[0], /^@@STEP@@1\/11 Reading system information$/);
    assert.match(r.steps[10], /^@@STEP@@11\/11 Finishing up$/);
    assert.doesNotMatch(r.raw.toString('utf8'), /@@STEP@@/);
    // No read was given up on, so the script ends in the ordinary way.
    assert.ok(!r.calls.includes('Stop-Now'));
    // One second runspace, reused for every limited read.
    assert.equal(r.runspaces, 1);
    // Every CIM read carried the 20-second limit.
    const cim = r.calls.filter((c) => c.startsWith('cim:'));
    assert.ok(cim.length >= 15);
    assert.deepEqual(cim.filter((c) => !c.endsWith(':20')), []);
  });

  it('a readable PC: the new facts (version, disks, external, security, proxy, policies, startup, tasks)', async () => {
    const d = (await collect('')).data;
    assert.equal(d.system.buildNumber, 22631);
    assert.equal(d.system.editionId, 'Core');
    assert.equal(d.system.ubr, 4529);
    assert.equal(d.system.serial, '5CG1234ABC');
    // Volumes and disks: the USB caddy is external, the system disk never is.
    assert.deepEqual(d.volumes.map((v) => [v.drive, v.isSystem, v.diskNumber, v.busType, v.external]), [['C:', true, 0, 'NVMe', false], ['E:', false, 2, 'USB', true]]);
    assert.deepEqual(d.physicalDisks.map((p) => [p.number, p.isSystem, p.external, p.reliabilityRead]), [[0, true, false, true], [2, false, true, false]]);
    assert.deepEqual(d.smart.map((s) => [s.diskNumber, s.external, s.reallocatedSectors]), [[2, true, 8]]);
    assert.deepEqual(d.failurePredict.map((s) => [s.diskNumber, s.external, s.reason]), [[2, true, 0]]);
    assert.deepEqual(d.dirtyVolumes, ['E:']);
    // User Account Control and the firewall, as values.
    assert.deepEqual(d.security.uacDetail, { enableLua: 1, consentAdmin: 0, consentUser: 3, promptOnSecureDesktop: 0 });
    assert.equal(d.security.uac, 1);
    assert.deepEqual(d.security.firewallProfiles, [
      { profile: 'domain', enabled: true, inbound: 'block', source: 'cmdlet' },
      { profile: 'private', enabled: true, inbound: 'allow', source: 'cmdlet' },
      { profile: 'public', enabled: true, inbound: 'not-configured', source: 'cmdlet' },
    ]);
    assert.deepEqual(d.security.firewallDisabled, []);
    assert.deepEqual(d.bitlocker, { protection: 'Off', status: 'FullyEncrypted', pct: 100, locked: false });
    // Proxy: a typed server is not the same as a proxy that is switched on.
    assert.deepEqual(d.network.proxy.machine, { perUser: null, enabled: null, server: null, autoConfig: null });
    assert.deepEqual(d.network.proxy.accounts, [
      { account: 0, enabled: 0, server: '198.51.100.7:8080', autoConfig: null },
      { account: 1, enabled: 1, server: null, autoConfig: 'http://198.51.100.8/proxy.pac' },
    ]);
    assert.deepEqual(d.network.proxy.policy, [
      { browser: 'chrome', scope: 'machine', account: null, mode: 'fixed_servers', server: '198.51.100.9:3128', pacUrl: null },
      { browser: 'edge', scope: 'user', account: 1, mode: null, server: null, pacUrl: 'http://198.51.100.8/edge.pac' },
    ]);
    // The older fields are still there, with their old meaning.
    assert.equal(d.network.proxyServer, '198.51.100.7:8080');
    assert.equal(d.network.autoConfig, 'http://198.51.100.8/proxy.pac');
    // Lock-out policies: machine and user, with the value; zero is listed but is not a hijack.
    assert.deepEqual(d.policies, [
      { id: 'DisableTaskMgr', scope: 'machine', account: null, value: 1 },
      { id: 'DisableRegistryTools', scope: 'user', account: 1, value: 2 },
      { id: 'NoRun', scope: 'user', account: 1, value: 0 },
    ]);
    assert.deepEqual(d.policyHijacks, ['Task Manager disabled', 'Registry editor disabled']);
    // Startup: the program each entry runs, with each account's own folders.
    const exe = Object.fromEntries(d.startup.map((s) => [s.name, s.exe]));
    assert.equal(exe.SecurityHealth, 'C:\\Windows\\system32\\SecurityHealthSystray.exe');
    assert.equal(exe.Updater, 'C:\\Program Files (x86)\\Example Updater\\updater.exe');
    assert.equal(exe.Helper, 'C:\\Users\\Sam Carter\\AppData\\Roaming\\helper\\helper.exe');
    assert.equal(exe.Viewer, 'C:\\Users\\Sam Carter\\AppData\\Local\\Viewer Tool\\viewer.exe');
    assert.equal(exe.Script, 'wscript.exe');
    for (const s of d.startup) { assert.ok('exe' in s, s.name + ' has no exe'); assert.ok(s.exe === null || typeof s.exe === 'string'); }
    assert.ok(d.startup.some((s) => s.source === 'StartupFolder' && s.exe === null), 'a Startup-folder file that is not a program has exe null');
    // Tasks: the full list (not only the suspicious ones), with exe.
    assert.deepEqual(d.tasks.map((t) => [t.name, t.exe]), [['Updater', 'C:\\Users\\Sam Carter\\Desktop\\update.exe'], ['TempRunner', 'powershell.exe']]);
    assert.deepEqual(d.suspiciousTasks.map((t) => t.name), ['TempRunner']);
    assert.equal(d.tasksTruncated, false);
    assert.deepEqual(d.defenderExclusions, { paths: ['C:\\Users\\Sam Carter\\Desktop'], processes: [], extensions: ['exe'], ipAddresses: [], tamperOff: false, hidden: false, hidePolicy: false, source: 'cmdlet' });
    assert.equal(d.imageHealth, 'Healthy');
    assert.deepEqual(d.timeSync, { service: 'Stopped', type: 'NTP', source: null });
    assert.deepEqual(d.accountsChecked, { names: ['Alex Rowan', 'Sam Carter', 'Jo Marsh'], registry: 2, folders: 3, notLoaded: ['Jo Marsh'] });
  });

  it('C1: one of everything is still a list of one', async () => {
    const d = (await collect('one-of-each')).data;
    assert.deepEqual(d.notRead, {});
    const one = ['volumes', 'physicalDisks', 'smart', 'failurePredict', 'dirtyVolumes', 'security.avProducts', 'security.firewallDisabled', 'problemDevices',
      'startup', 'events.diskErrors.byDisk', 'events.bugchecks', 'events.appErrors', 'network.hostsEntries', 'network.proxy.accounts', 'network.proxy.policy',
      'policyHijacks', 'policies', 'defaults', 'assocHijack', 'printJobs', 'net.dns', 'net.apipa', 'defenderExclusions.paths', 'defenderExclusions.processes',
      'defenderExclusions.extensions', 'defenderExclusions.ipAddresses', 'tasks', 'accountsChecked.names', 'optimise.volumes'];
    for (const p of one) {
      const v = at(d, p);
      assert.ok(Array.isArray(v), p + ' is not a list: ' + JSON.stringify(v));
      assert.equal(v.length, 1, p + ' should hold one item: ' + JSON.stringify(v));
    }
    for (const p of LISTS) assert.ok(Array.isArray(at(d, p)), p + ' is not a list');
    assert.deepEqual(d.security.firewallDisabled, ['Private']);
    assert.deepEqual(d.defaultsRaw.bootExecute, ['autocheck autochk *']);
  });

  it('C1: nothing of anything is an empty list, not null and not "not read"', async () => {
    const d = (await collect('bare')).data;
    assert.deepEqual(d.notRead, {});
    for (const p of LISTS.filter((x) => !['accountsChecked.names', 'volumes', 'optimise.volumes', 'physicalDisks', 'security.firewallProfiles', 'problemDevices', 'tasks', 'network.proxy.accounts', 'policies'].includes(x))) {
      assert.deepEqual(at(d, p), [], p);
    }
    // SMART "not supported" is looked-and-none, not a failed read.
    assert.deepEqual(d.smart, []);
    assert.deepEqual(d.failurePredict, []);
    // No battery is an answer.
    assert.equal(d.battery, null);
    assert.equal(d.powerPlan.isLaptop, false);
    assert.equal(d.lastHotfix, null);
    assert.equal(d.minidumps, 0);
  });

  it('names outside ASCII arrive whole, on a wire that is pure ASCII', async () => {
    const r = await collect('accented-name');
    assert.ok(r.raw.every((b) => b < 0x80), 'stdout holds a byte outside ASCII');
    const s = r.data.startup.find((x) => x.name === 'Caf\u00e9');
    assert.ok(s, 'the accented name was lost');
    assert.equal(s.exe, 'C:\\Tools\\caf\u00e9.exe');
  });

  // [name, faults, check(data, run)]
  const cases = [
    ['antivirus status fails: null, never "off"', 'Get-MpComputerStatus=fail', (d) => {
      assert.deepEqual(d.notRead, { defender: 'failed' });
      assert.equal(d.security.defenderRTP, null); assert.equal(d.security.defenderAV, null); assert.equal(d.security.defenderSigAgeDays, null);
      assert.equal(d.defenderExclusions.tamperOff, null);
      // The exclusion lists are a different read and were still read.
      assert.deepEqual(d.defenderExclusions.paths, ['C:\\Users\\Sam Carter\\Desktop']);
    }],
    ['antivirus command missing', 'Get-MpComputerStatus=missing', (d) => { assert.deepEqual(d.notRead, { defender: 'no-cmdlet' }); assert.equal(d.security.defenderRTP, null); }],
    ['antivirus status hangs: its check times out, the rest of the scan still runs', 'Get-MpComputerStatus=hang,set:LimitMs=1200', (d, r) => {
      assert.deepEqual(d.notRead, { defender: 'timeout' });
      assert.equal(d.security.defenderRTP, null);
      assert.equal(d.imageHealth, 'Healthy');
      assert.equal(d.tasks.length, 2);
      assert.ok(r.calls.includes('Stop-Now'), 'the process is ended once the answer is written');
      assert.equal(r.runspaces, 2, 'the stuck runspace is left and a fresh one made');
      assert.equal(r.steps.length, 11);
    }],
    ['exclusions: Defender command fails, the registry answers', 'Get-MpPreference=fail', (d) => {
      assert.deepEqual(d.notRead, {});
      assert.deepEqual(d.defenderExclusions, { paths: ['C:\\Users\\Sam Carter\\Desktop'], processes: [], extensions: ['exe'], ipAddresses: [], tamperOff: false, hidden: false, hidePolicy: false, source: 'registry' });
    }],
    ['exclusions: neither route answers: null lists, not empty ones', 'Get-MpPreference=fail,reg-deny:HKLM:\\SOFTWARE\\Microsoft\\Windows Defender\\Exclusions', (d) => {
      assert.deepEqual(d.notRead, { defenderExclusions: 'failed' });
      for (const k of ['paths', 'processes', 'extensions', 'ipAddresses']) assert.equal(d.defenderExclusions[k], null, k);
      assert.equal(d.defenderExclusions.source, null);
      assert.equal(d.defenderExclusions.tamperOff, false);
    }],
    ['exclusions hidden from administrators: said so, not shown as none', 'hidden-exclusions', (d) => {
      assert.deepEqual(d.notRead, {});
      assert.equal(d.defenderExclusions.hidden, true);
      assert.equal(d.defenderExclusions.hidePolicy, true);
      assert.ok(!JSON.stringify(d.defenderExclusions).includes('N/A'), 'the placeholder text is not passed on as an exclusion');
    }],
    ['exclusions set by policy are added to the local ones', 'policy-exclusions', (d) => {
      assert.deepEqual(d.defenderExclusions.paths, ['C:\\Users\\Sam Carter\\Desktop', 'C:\\Tools']);
      assert.deepEqual(d.defenderExclusions.processes, ['remote.exe']);
      assert.equal(d.defenderExclusions.source, 'both');
    }],
    ['firewall: command missing, the registry answers (policy wins)', 'Get-NetFirewallProfile=missing', (d) => {
      assert.deepEqual(d.notRead, {});
      assert.deepEqual(d.security.firewallProfiles, [
        { profile: 'domain', enabled: true, inbound: 'block', source: 'registry' },
        { profile: 'private', enabled: true, inbound: 'not-configured', source: 'registry' },
        { profile: 'public', enabled: false, inbound: 'block', source: 'registry' },
      ]);
      assert.deepEqual(d.security.firewallDisabled, ['Public']);
    }],
    ['firewall: nothing answers: null, never "all on"', 'Get-NetFirewallProfile=missing,reg-deny:HKLM:\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess', (d) => {
      assert.deepEqual(d.notRead, { firewall: 'no-cmdlet' });
      assert.equal(d.security.firewallProfiles, null);
      assert.equal(d.security.firewallDisabled, null);
    }],
    ['BitLocker says Unknown: protection null, not Off', 'bitlocker-unknown', (d) => {
      assert.deepEqual(d.notRead, { bitlocker: 'no-answer' });
      assert.deepEqual(d.bitlocker, { protection: null, status: 'FullyEncrypted', pct: 100, locked: true });
    }],
    ['BitLocker command missing', 'Get-BitLockerVolume=missing', (d) => { assert.deepEqual(d.notRead, { bitlocker: 'no-cmdlet' }); assert.equal(d.bitlocker, null); }],
    ['BitLocker read fails', 'Get-BitLockerVolume=fail', (d) => { assert.deepEqual(d.notRead, { bitlocker: 'failed' }); assert.equal(d.bitlocker, null); }],
    ['BitLocker read refused', 'Get-BitLockerVolume=denied', (d) => { assert.deepEqual(d.notRead, { bitlocker: 'denied' }); assert.equal(d.bitlocker, null); }],
    ['operating-system read refused: version still known from the registry', 'cim:Win32_OperatingSystem=AccessDenied', (d) => {
      assert.deepEqual(d.notRead, { system: 'denied', memory: 'denied' });
      assert.equal(d.system.caption, null); assert.equal(d.system.lastBoot, null); assert.equal(d.system.uptimeHours, null);
      assert.equal(d.system.buildNumber, 22631); assert.equal(d.system.displayVersion, '23H2');
      assert.equal(d.system.serial, '5CG1234ABC');
      assert.equal(d.memory, null);
    }],
    ['Windows version not readable anywhere: build null, never 0', 'cim:Win32_OperatingSystem=AccessDenied,reg-deny:HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', (d) => {
      assert.equal(d.notRead.windowsVersion, 'denied');
      assert.equal(d.system.buildNumber, null); assert.equal(d.system.displayVersion, null); assert.equal(d.system.editionId, null); assert.equal(d.system.ubr, null);
    }],
    ['a CIM read that never answers costs one check', 'cim:Win32_Service=hang:30000,set:CimTimeoutSec=1', (d, r) => {
      assert.deepEqual(d.notRead, { services: 'timeout', timeSync: 'timeout' });
      assert.equal(d.stoppedAutoServices, null);
      assert.deepEqual(d.timeSync, { service: null, type: 'NTP', source: null });
      assert.ok(r.calls.includes('cim:Win32_Service:1'));
    }],
    ['SMART not supported: looked and none', 'cim:MSStorageDriver_FailurePredictData=NotSupported', (d) => { assert.deepEqual(d.notRead, {}); assert.deepEqual(d.smart, []); assert.equal(d.failurePredict.length, 1); }],
    ['SMART refused: not read', 'cim:MSStorageDriver_FailurePredictData=AccessDenied', (d) => { assert.deepEqual(d.notRead, { smart: 'denied' }); assert.equal(d.smart, null); }],
    ['failure prediction class missing', 'cim:MSStorageDriver_FailurePredictStatus=InvalidClass', (d) => { assert.deepEqual(d.notRead, { failurePredict: 'no-cmdlet' }); assert.equal(d.failurePredict, null); }],
    ['dirty flag not given by Windows: null, not "none dirty"', 'dirty-not-given', (d) => { assert.deepEqual(d.notRead, { dirtyVolumes: 'no-answer' }); assert.equal(d.dirtyVolumes, null); }],
    ['dirty flag read refused', 'cim:Win32_Volume=AccessDenied', (d) => { assert.deepEqual(d.notRead, { dirtyVolumes: 'denied' }); assert.equal(d.dirtyVolumes, null); }],
    ['image health: Repairable', 'fake:ImageState=Repairable', (d) => { assert.deepEqual(d.notRead, {}); assert.equal(d.imageHealth, 'Repairable'); }],
    ['image health: NonRepairable is reported as NotRepairable', 'fake:ImageState=NonRepairable', (d) => { assert.equal(d.imageHealth, 'NotRepairable'); }],
    ['image health: cmdlet missing, Dism in English answers', 'Repair-WindowsImage=missing', (d, r) => {
      assert.deepEqual(d.notRead, {}); assert.equal(d.imageHealth, 'Healthy');
      assert.ok(r.calls.includes('native:dism.exe /English /Online /Cleanup-Image /CheckHealth'));
    }],
    ['image health: Dism says repairable', 'dism-repairable,Repair-WindowsImage=missing', (d) => { assert.equal(d.imageHealth, 'Repairable'); }],
    ['image health: Dism answers in another language: not read, never Healthy', 'dism-other-language,Repair-WindowsImage=missing', (d) => { assert.deepEqual(d.notRead, { imageHealth: 'no-answer' }); assert.equal(d.imageHealth, null); }],
    ['image health: Dism ends with an error code: its text is not trusted', 'dism-bad-exit,Repair-WindowsImage=missing', (d) => { assert.deepEqual(d.notRead, { imageHealth: 'failed' }); assert.equal(d.imageHealth, null); }],
    ['image health: Dism not elevated', 'dism-not-elevated,Repair-WindowsImage=missing', (d) => { assert.deepEqual(d.notRead, { imageHealth: 'denied' }); assert.equal(d.imageHealth, null); }],
    ['image health: Dism runs out of time', 'dism-timeout,Repair-WindowsImage=missing', (d) => { assert.deepEqual(d.notRead, { imageHealth: 'timeout' }); assert.equal(d.imageHealth, null); }],
    ['image health: the cmdlet hangs: timeout, and Dism is not started on top of it', 'Repair-WindowsImage=hang,set:ImageLimitMs=1200', (d, r) => {
      assert.deepEqual(d.notRead, { imageHealth: 'timeout' }); assert.equal(d.imageHealth, null);
      assert.ok(!r.calls.some((c) => c.startsWith('native:dism.exe')));
      assert.deepEqual(d.timeSync, { service: 'Stopped', type: 'NTP', source: null }, 'the check after it still ran');
    }],
    ['clock: set never to sync', 'clock-nosync', (d) => { assert.deepEqual(d.notRead, {}); assert.deepEqual(d.timeSync, { service: 'Stopped', type: 'NoSync', source: null }); }],
    ['clock: no setting to read', 'no-w32time-type', (d) => { assert.deepEqual(d.notRead, { timeSync: 'no-answer' }); assert.deepEqual(d.timeSync, { service: 'Stopped', type: null, source: null }); }],
    ['User Account Control and policies: key refused', 'reg-deny:HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', (d) => {
      assert.deepEqual(d.notRead, { uac: 'denied', policies: 'denied' });
      assert.equal(d.security.uac, null); assert.equal(d.security.uacDetail, null);
      assert.equal(d.policies, null); assert.equal(d.policyHijacks, null);
    }],
    ['a policy value that is not a number still counts as set', 'policy-text-value', (d) => {
      assert.deepEqual(d.policies.find((p) => p.id === 'DisableCMD'), { id: 'DisableCMD', scope: 'user', account: 1, value: null });
      assert.ok(d.policyHijacks.includes('Command Prompt disabled'));
    }],
    ['event log fails: counts are null, not 0', 'Get-WinEvent=fail', (d) => {
      assert.deepEqual(d.notRead, { events: 'failed', appEvents: 'failed' });
      assert.deepEqual(d.events, { kernelPower41: null, diskErrors: null, bugchecks: null, appErrors: null });
      assert.equal(d.wheaErrors, null); assert.equal(d.wuErrors, null);
    }],
    ['event log refused', 'Get-WinEvent=denied', (d) => { assert.deepEqual(d.notRead, { events: 'denied', appEvents: 'denied' }); assert.equal(d.events.kernelPower41, null); }],
    ['Secure Boot on a PC without UEFI: an answer (null), not a failed read', 'Confirm-SecureBootUEFI=unsupported', (d) => { assert.deepEqual(d.notRead, {}); assert.equal(d.system.secureBoot, null); }],
    ['Secure Boot refused', 'Confirm-SecureBootUEFI=denied', (d) => { assert.deepEqual(d.notRead, { secureBoot: 'denied' }); assert.equal(d.system.secureBoot, null); }],
    ['TPM command missing: both TPM facts null', 'Get-Tpm=missing', (d) => { assert.deepEqual(d.notRead, { tpm: 'no-cmdlet' }); assert.equal(d.system.tpmPresent, null); assert.equal(d.system.tpmVersion, null); }],
    ['TPM version refused', 'cim:Win32_Tpm=AccessDenied', (d) => { assert.deepEqual(d.notRead, { tpm: 'denied' }); assert.equal(d.system.tpmVersion, null); }],
    ['more tasks than the list holds: cut at 200 and said so', 'many-tasks', (d) => { assert.equal(d.tasksTruncated, true); assert.equal(d.tasks.length, 200); assert.deepEqual(d.notRead, {}); }],
    ['task list missing', 'Get-ScheduledTask=missing', (d) => {
      assert.deepEqual(d.notRead, { optimise: 'no-cmdlet', tasks: 'no-cmdlet' });
      assert.equal(d.tasks, null); assert.equal(d.suspiciousTasks, null);
      assert.equal(d.optimise.taskFound, null); assert.equal(d.optimise.taskEnabled, null);
    }],
    ['task list hangs', 'Get-ScheduledTask=hang,set:TaskLimitMs=1200', (d, r) => {
      assert.deepEqual(d.notRead, { optimise: 'timeout', tasks: 'timeout' });
      assert.equal(d.tasks, null); assert.equal(d.suspiciousTasks, null);
      assert.equal(d.imageHealth, 'Healthy');
      assert.ok(r.calls.includes('Stop-Now'));
    }],
    ['one disk\'s counters hang: that disk only', 'usb-disk-hangs,set:DiskLimitMs=1200', (d) => {
      assert.deepEqual(d.notRead, {});
      assert.deepEqual(d.physicalDisks.map((p) => p.reliabilityRead), [true, false]);
      assert.equal(d.physicalDisks[0].wearPct, 3);
    }],
    ['one disk\'s counters fail: that disk only', 'usb-disk-fails', (d) => { assert.deepEqual(d.physicalDisks.map((p) => p.reliabilityRead), [true, false]); }],
    ['a volume with no disk behind it: its disk facts are null', 'storage-space', (d) => {
      // This used to expect volumeDisks "not read". A data volume on a storage
      // space never has a disk behind it, so such a PC would be told about a failed
      // check on every scan; only the Windows drive having no disk counts as one.
      assert.deepEqual(d.notRead, {});
      assert.deepEqual(d.volumes.map((v) => [v.drive, v.diskNumber, v.busType, v.external]), [['C:', 0, 'NVMe', false], ['E:', null, null, null]]);
    }],
    ['partition map fails: external unknown, the system volume still not external', 'Get-Partition=fail', (d) => {
      assert.deepEqual(d.notRead, { volumeDisks: 'failed' });
      assert.deepEqual(d.volumes.map((v) => [v.drive, v.isSystem, v.diskNumber, v.busType, v.external]), [['C:', true, null, null, false], ['E:', false, null, null, null]]);
      assert.equal(d.physicalDisks.length, 2);
    }],
    ['disk list fails: null, not "no disks"', 'Get-PhysicalDisk=fail', (d) => {
      assert.deepEqual(d.notRead, { volumeDisks: 'failed', physicalDisks: 'failed' });
      assert.equal(d.physicalDisks, null);
      assert.equal(d.smart[0].diskNumber, 2); assert.equal(d.smart[0].external, null);
    }],
    ['volume list refused', 'cim:Win32_LogicalDisk=AccessDenied', (d) => {
      assert.deepEqual(d.notRead, { volumes: 'denied', optimise: 'skipped' });
      assert.equal(d.volumes, null); assert.equal(d.optimise.volumes, null);
    }],
    ['TRIM: the digit is read whatever the language', 'fsutil-other-language', (d) => { assert.deepEqual(d.notRead, {}); assert.equal(d.optimise.trimOn, false); }],
    ['TRIM: no setting in the answer', 'fsutil-no-setting', (d) => { assert.deepEqual(d.notRead, { optimise: 'no-answer' }); assert.equal(d.optimise.trimOn, null); }],
    ['TRIM: fsutil ends with an error code', 'fsutil-bad-exit', (d) => { assert.deepEqual(d.notRead, { optimise: 'failed' }); assert.equal(d.optimise.trimOn, null); }],
    ['hosts file refused', 'hosts=denied', (d) => { assert.deepEqual(d.notRead, { hosts: 'denied' }); assert.equal(d.network.hostsEntries, null); }],
    ['account list refused: only the running account, and said so', 'reg-deny:HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList', (d) => {
      assert.deepEqual(d.notRead, { accounts: 'denied' });
      assert.deepEqual(d.accountsChecked, { names: ['Alex Rowan'], registry: 1, folders: 1, notLoaded: [] });
    }],
    ['last update unreadable', 'Get-HotFix=fail', (d) => { assert.deepEqual(d.notRead, { lastHotfix: 'failed' }); assert.equal(d.lastHotfix, null); }],
    ['Security Center missing (Windows Server): antivirus list not read', 'cim:AntiVirusProduct=InvalidNamespace', (d) => { assert.deepEqual(d.notRead, { avProducts: 'no-cmdlet' }); assert.equal(d.security.avProducts, null); }],
    ['activation refused', 'cim:SoftwareLicensingProduct=AccessDenied', (d) => { assert.deepEqual(d.notRead, { activation: 'denied' }); assert.equal(d.security.activation, null); }],
    ['problem devices refused', 'cim:Win32_PnPEntity=AccessDenied', (d) => { assert.deepEqual(d.notRead, { problemDevices: 'denied' }); assert.equal(d.problemDevices, null); }],
    ['print jobs class missing', 'cim:Win32_PrintJob=InvalidClass', (d) => { assert.deepEqual(d.notRead, { printJobs: 'no-cmdlet' }); assert.equal(d.printJobs, null); }],
    ['network settings fail: the parts that were read stay', 'Get-NetIPConfiguration=fail', (d) => {
      assert.deepEqual(d.notRead, { net: 'failed' });
      assert.equal(d.net.ipv4, null); assert.equal(d.net.gateway, null); assert.equal(d.net.dns, null); assert.equal(d.net.gatewayPing, null);
      assert.deepEqual(d.net.apipa, ['169.254.10.20']); assert.equal(d.net.dnsResolves, true);
    }],
    ['DNS test cannot run', 'Resolve-DnsName=missing', (d) => { assert.deepEqual(d.notRead, { net: 'no-cmdlet' }); assert.equal(d.net.dnsResolves, null); assert.equal(d.net.ipv4, '192.0.2.44'); }],
    ['startup keys refused', 'reg-deny:HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', (d) => { assert.deepEqual(d.notRead, { startup: 'denied' }); assert.equal(d.startup, null); }],
    ['proxy settings refused', 'reg-deny:HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', (d) => {
      assert.equal(d.notRead.proxy, 'denied'); assert.equal(d.network.proxy, null);
    }],
    ['core Windows values refused: the three answers are null together', 'reg-deny:HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', (d) => {
      assert.ok(REASONS.includes(d.notRead.defaults), JSON.stringify(d.notRead));
      assert.equal(d.defaults, null); assert.equal(d.assocHijack, null); assert.equal(d.defaultsRaw, null);
    }],
  ];
  for (const [name, faults, check] of cases) {
    it(name, async () => {
      const r = await collect(faults);
      assert.equal(r.code, 0, 'the script still ends normally');
      assert.equal(typeOf(r.data.notRead), 'object');
      assertReasons(r.data.notRead);
      check(r.data, r);
    });
  }

  it('the budget is spent: every read not yet started is "skipped", and the answer is still written', async () => {
    const r = await collect('set:BudgetMs=0');
    const d = r.data;
    assert.equal(r.code, 0);
    assertReasons(d.notRead);
    const names = only(d.notRead);
    assert.ok(names.length >= 38, 'only ' + names.length + ' checks were skipped');
    assert.deepEqual([...new Set(Object.values(d.notRead))], ['skipped']);
    // Nothing that was skipped reads as fine.
    for (const k of ['volumes', 'physicalDisks', 'smart', 'failurePredict', 'dirtyVolumes', 'pendingReboot', 'bitlocker', 'problemDevices', 'startup', 'tasks',
      'suspiciousTasks', 'stoppedAutoServices', 'minidumps', 'lastHotfix', 'junk', 'net', 'optimise', 'powerPlan', 'timeSync', 'battery', 'restoreEnabled', 'policies', 'policyHijacks', 'defaults', 'assocHijack',
      'defaultsRaw', 'printJobs', 'browserExt', 'imageHealth', 'memory', 'wheaErrors', 'wuErrors']) assert.equal(d[k], null, k);
    for (const k of ['defenderRTP', 'defenderAV', 'firewallProfiles', 'firewallDisabled', 'avProducts', 'uac', 'uacDetail', 'activation']) assert.equal(d.security[k], null, 'security.' + k);
    assert.equal(d.network.hostsEntries, null); assert.equal(d.network.proxy, null);
    assert.equal(d.defenderExclusions, null);
    assert.equal(d.collectorVersion, '2.0.0');
    assert.equal(r.steps.length, 11);
    // No second runspace was started and no CIM read was made.
    assert.equal(r.calls.filter((c) => c.startsWith('cim:')).length, 0);
  });

  it('the collector\'s own helpers, run for real (second runspace, a real program, reasons)', { skip: fs.existsSync('/bin/sh') ? false : 'needs /bin/sh' }, async () => {
    const out = await new Promise((resolve, reject) => {
      execFile(PWSH, ['-NoProfile', '-NonInteractive', '-File', PROBE, '-Script', COLLECT],
        { env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }), encoding: 'utf8', timeout: 120000 },
        (err, stdout, stderr) => (err ? reject(new Error(String(err.message) + '\n' + stderr)) : resolve(stdout)));
    });
    const p = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
    assert.deepEqual(p.limitedOk, { state: 'ok', sum: 5 });
    assert.deepEqual(p.limitedFail, { state: 'failed', before: 1 }, 'what was stored before the failure is kept');
    assert.equal(p.limitedMissing.state, 'no-cmdlet');
    assert.equal(p.limitedDenied.state, 'denied');
    assert.equal(p.limitedTimeout.state, 'timeout');
    assert.equal(p.limitedTimeout.before, 1);
    assert.equal(p.limitedTimeout.after, null);
    assert.ok(p.limitedTimeout.ms >= 900 && p.limitedTimeout.ms < 5000, 'gave up after about a second, not after 30: ' + p.limitedTimeout.ms);
    assert.equal(p.limitedTimeout.leftBehind, 1);
    assert.deepEqual(p.limitedAfterTimeout, { state: 'ok', v: 7 }, 'the next read gets a fresh runspace');
    assert.deepEqual(p.limitedSoftError, { state: 'failed', after: null });
    assert.deepEqual(p.nativeOk, { state: 'ok', code: 3, text: 'hello' });
    assert.equal(p.nativeTimeout.state, 'timeout');
    assert.ok(p.nativeTimeout.ms < 5000, 'the program was stopped at its limit');
    assert.equal(p.nativeMissing.state, 'no-cmdlet');
    assert.equal(p.limitNormal, 20000);
    assert.deepEqual(p.budgetSpent, { go: false, limited: 'skipped', native: 'skipped', cim: 'skipped', notRead: { x: 'skipped', y: 'skipped' } });
    assert.deepEqual(p.reasons, { denied: 'denied', security: 'denied', inner: 'denied', missing: 'no-cmdlet', other: 'failed', win32no: 'no-cmdlet', win32den: 'denied' });
    assert.deepEqual(p.exe, {
      quoted: 'C:\\Program Files\\App One\\app.exe', spaces: 'C:\\Program Files\\App One\\app.exe', host: 'rundll32.exe', bare: 'cmd',
      envMachine: 'C:\\Windows\\system32\\notepad.exe', envAccount: 'C:\\Users\\Sam Carter\\AppData\\Roaming\\tool\\tool.exe',
      envTemp: 'C:\\Users\\Sam Carter\\AppData\\Local\\Temp\\run me.bat', envRunning: 'C:\\Users\\Alex Rowan\\AppData\\Roaming\\tool\\tool.exe',
      script: 'C:\\Users\\Sam Carter\\go.vbs', json: null, unknown: null, whole: 'C:\\Tools\\thing', empty: null, dollar: 'C:\\Users\\Cash$1\\a.exe',
    });
    assert.deepEqual(p.place, { windows: true, pf: true, pf86: true, lookalike: false, user: false, bare: false });
    // Section 3 of the contract, case by case.
    assert.deepEqual(p.external, { system: false, usb: true, sd: true, mmc: true, fw: true, nvme: false, sata: false, unknown: null, empty: null, nothing: null });
    assert.deepEqual(p.values, { num: 12, numNot: null, numNull: null, numList: null, text: 'a', textEmpty: null, flagTrue: true, flagOne: true, flagFalse: false, flagOther: null, flagNull: null, list: 1, bytes: 'Byte[]' });
  });
});

describe('surface.ps1 against the fake Windows (PowerShell 7, not Windows)', { skip: skipPs, concurrency: 4 }, () => {
  it('checks this PC\'s own volumes and leaves the USB one out', async () => {
    const r = await surface('');
    assert.deepEqual(only(r.data), ['generatedAt', 'isAdmin', 'skippedExternal', 'volumes']);
    assert.deepEqual(r.data.volumes, [{ drive: 'C:', label: 'Windows', fs: 'NTFS', result: 'NoErrorsFound' }]);
    assert.deepEqual(r.data.skippedExternal, ['E:']);
    assert.deepEqual(r.calls.filter((c) => c.startsWith('scan:')), ['scan:C'], 'the external volume was never scanned');
  });
  it('one volume is a list of one; nothing skipped is an empty list', async () => {
    const r = await surface('one-of-each');
    assert.ok(Array.isArray(r.data.volumes)); assert.equal(r.data.volumes.length, 1);
    assert.deepEqual(r.data.skippedExternal, []);
  });
  it('a volume whose disk cannot be worked out is still checked (unknown is not external)', async () => {
    for (const f of ['Get-PhysicalDisk=fail', 'Get-Partition=fail']) {
      const r = await surface(f);
      assert.deepEqual(r.data.volumes.map((v) => v.drive), ['C:', 'E:'], f);
      assert.deepEqual(r.data.skippedExternal, [], f);
    }
  });
  it('no volume list: empty lists, and nothing is scanned', async () => {
    const r = await surface('Get-Volume=fail');
    assert.deepEqual(r.data.volumes, []); assert.deepEqual(r.data.skippedExternal, []);
    assert.equal(r.calls.filter((c) => c.startsWith('scan:')).length, 0);
  });
  it('a scan that gives nothing is "Unknown", never a clean result', async () => {
    const r = await surface('Repair-Volume=fail');
    assert.deepEqual(r.data.volumes.map((v) => v.result), ['Unknown']);
  });
});
