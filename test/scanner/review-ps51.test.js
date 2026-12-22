'use strict';

// Review of the collector on Windows PowerShell: each test here states what the
// collector should do. They were written to FAIL on commit 3d95615.
//
// PowerShell 7 on a fake Windows, as in collector-ps.test.js. Nothing here was
// run on Windows. All data is made up.
//
// The point of the first group: Get-PhysicalDisk, Get-Partition, Get-Volume,
// Get-ScheduledTask, Get-MpPreference, Get-SmbServerConfiguration and most of
// the other commands the collector time-limits are FUNCTIONS that live in a
// module. Microsoft's about_Scopes (read 22 December 2026): "Functions from a
// module don't run in a child scope of the calling scope." So the
// $ErrorActionPreference = 'Stop' that Invoke-Limited sets in its own local
// scope does not reach them, and an ordinary (non-terminating) error comes back
// as "no rows". stubs.ps1 defines its fakes as plain functions that throw,
// which hides this.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const COLLECT = path.join(ROOT, 'src', 'main', 'scanner', 'collect.ps1');
const HARNESS = path.join(__dirname, 'ps', 'harness.ps1');
const rules = require('../../src/main/scanner/rules');
const baseline = require('../../src/main/scanner/baseline');

function findPwsh() {
  if (process.env.TM_TEST_PWSH) return fs.existsSync(process.env.TM_TEST_PWSH) ? process.env.TM_TEST_PWSH : '';
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['pwsh'], { encoding: 'utf8' });
  return which.status === 0 ? String(which.stdout).split(/\r?\n/)[0].trim() : '';
}
const PWSH = findPwsh();
const skip = PWSH ? false : 'PowerShell 7 (pwsh) not found: set TM_TEST_PWSH';

// Runs collect.ps1 through the shared harness. before: PowerShell run first in
// the collector's runspace; second: PowerShell run in each second runspace;
// soft: commands that are replaced there by a module's own function that writes
// an ordinary error, the way a Windows CIM command does.
function run({ before = '', second = '', soft = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-rv-'));
  try {
    const mod = path.join(dir, 'TmSoft.psm1');
    fs.writeFileSync(mod, soft.map((n) => `function ${n} { [CmdletBinding()] param() $PSCmdlet.WriteError((New-Object Management.Automation.ErrorRecord ((New-Object Exception 'The operation failed (fake).'), 'HRESULT 0x800106ba', 'NotSpecified', $null))) }`).join('\n'));
    const two = path.join(dir, 'second.ps1');
    fs.writeFileSync(two, `${soft.map((n) => `Remove-Item function:${n}`).join('\n')}\n${soft.length ? `Import-Module '${mod}' -Global` : ''}\n${second}\n`);
    const wrap = path.join(dir, 'wrap.ps1');
    fs.writeFileSync(wrap, [
      'function global:New-ReviewRunspace {',
      '  $rs = New-FakeRunspace',
      '  $ps = [powershell]::Create(); $ps.Runspace = $rs',
      `  [void]$ps.AddScript(". '${two}'", $false); [void]$ps.Invoke(); $ps.Dispose()`,
      '  return $rs',
      '}',
      'Set-Alias -Name New-TmRunspace -Value New-ReviewRunspace -Scope Global',
      before,
      `& '${COLLECT}'`,
    ].join('\n'));
    const env = { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', TM_STUB_FAULTS: '', TM_STUB_DUMP: '' };
    const r = spawnSync(PWSH, ['-NoProfile', '-File', HARNESS, '-Script', wrap], { encoding: 'utf8', env, timeout: 120000 });
    const out = String(r.stdout);
    assert.ok(out.includes('{'), 'no JSON: ' + r.stderr);
    return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe('a Windows module command that fails with an ordinary error is "not read", never "none"', { skip }, () => {
  let d;
  const get = () => (d || (d = run({ soft: ['Get-PhysicalDisk', 'Get-Partition', 'Get-Volume', 'Get-ScheduledTask', 'Get-MpPreference', 'Get-SmbServerConfiguration'] })));

  test('Defender exclusions: the registry is used, as when the command throws', () => {
    const x = get().defenderExclusions;
    assert.equal(x.source, 'registry');
    assert.deepEqual(x.paths, ['C:\\Users\\Sam Carter\\Desktop']);
  });
  test('scheduled tasks', () => {
    assert.ok(get().notRead.tasks, 'tasks came back as ' + JSON.stringify(d.tasks) + ' with nothing in notRead');
    assert.equal(d.tasks, null);
  });
  test('the weekly drive-optimisation task is unknown, not missing', () => {
    assert.notEqual(get().optimise && d.optimise.taskFound, false);
  });
  test('physical disks', () => {
    assert.ok(get().notRead.physicalDisks, 'physicalDisks came back as ' + JSON.stringify(d.physicalDisks) + ' with nothing in notRead');
    assert.equal(d.physicalDisks, null);
  });
  test('the scan is marked incomplete', () => {
    assert.equal(rules.evaluate(get()).incomplete, true);
  });
  test('SMB 1 is not passed on the security card', () => {
    assert.notEqual(get().net.smb1, false);
    const row = JSON.stringify(baseline.evaluate(d)).match(/"smb1"[^}]*/);
    assert.ok(row && !/"pass"/.test(row[0]), row && row[0]);
  });
});

test('one event whose message cannot be built does not lose the whole event check', { skip }, () => {
  // Get-WinEvent writes an ordinary error for such an event and still gives the event.
  const d = run({
    second: "Rename-Item function:Get-WinEvent Get-StubEvent\nfunction global:Get-WinEvent { [CmdletBinding()] param([hashtable]$FilterHashtable, [int]$MaxEvents) Get-StubEvent -FilterHashtable $FilterHashtable -MaxEvents $MaxEvents; if ($FilterHashtable.Id -eq 41) { Write-Error -Message 'The description string for parameter reference (%1) could not be found.' -ErrorId 'The description string for parameter reference (%1) could not be found.' } }",
  });
  assert.equal(typeof d.events.kernelPower41, 'number', 'kernelPower41 is ' + d.events.kernelPower41 + ', notRead.events is ' + d.notRead.events);
  assert.ok(d.events.kernelPower41 > 0);
});

test('a PC that starts from a USB disk: a second volume on that same disk is not external', { skip }, () => {
  const d = run({
    before: [
      "$global:TmFake.Disks[0].BusType = 'USB'",
      "$global:TmFake.Partitions += @{ DriveLetter = 'F'; DiskNumber = 0 }",
      "$global:TmFake.Cim['root\\cimv2|win32_logicaldisk'] += @{ DeviceID = 'F:'; DriveType = 3; VolumeName = 'Data'; Size = 100000000000; FreeSpace = 50000000000 }",
    ].join('\n'),
  });
  const disk = d.physicalDisks.find((x) => x.number === 0);
  const vol = d.volumes.find((x) => x.drive === 'F:');
  assert.equal(disk.external, false);
  assert.equal(vol.diskNumber, 0);
  assert.equal(vol.external, disk.external, 'the disk and the volume on it disagree');
});

test('a Run value called "Keys" does not hide the other startup entries', { skip }, () => {
  const d = run({
    before: [
      'function global:Get-ReviewRegValues { param([string]$Path)',
      "  if ($Path -like 'HKLM:\\SOFTWARE\\Microsoft\\*\\Run') { return @{ Keys = 'C:\\support.exe'; Hidden = 'C:\\Users\\Public\\helper.exe' } }",
      '  return (Get-FakeRegValues $Path)',
      '}',
      'Set-Alias -Name Get-RegValues -Value Get-ReviewRegValues -Scope Global',
    ].join('\n'),
  });
  const names = d.startup.map((x) => x.name);
  assert.ok(names.includes('Hidden'), names.join(', '));
  assert.ok(names.includes('Keys'), names.join(', '));
});

test('a program that is stopped at its time limit takes its helper program with it', { skip: skip || !fs.existsSync('/bin/sh') }, () => {
  // Dism.exe starts DismHost.exe. ps-runner.js already stops the whole tree.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-rv-'));
  const pidFile = path.join(dir, 'pid');
  try {
    const ps = path.join(dir, 'kill.ps1');
    fs.writeFileSync(ps, [
      `$t = [IO.File]::ReadAllText('${COLLECT}')`,
      "$h = $t.Substring(0, $t.IndexOf('Step ''Reading system information'''))",
      "$h = [regex]::Replace($h, '(?m)^trap \\{.*$', '')",
      '. ([scriptblock]::Create($h))',
      `$r = Invoke-Native '/bin/sh' '-c "sleep 45 & echo $! > ${pidFile}; wait"' 1500`,
      '[Console]::Out.WriteLine($r.state)',
    ].join('\n'));
    const r = spawnSync(PWSH, ['-NoProfile', '-File', ps], { encoding: 'utf8', env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }, timeout: 60000 });
    assert.match(r.stdout, /timeout/);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    // Ended but not yet cleared away by the system's first process ("Z"): that
    // program is not running. (In a container it can stay listed like that.)
    try { if (/^\d+ \(.*\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'))) alive = false; } catch { /* no /proc */ }
    if (alive) { try { process.kill(pid); } catch { /* gone */ } }
    assert.equal(alive, false, 'the helper program was still running after the read was given up on');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- The other side of the same fixes ----------

const VOL_F = "$global:TmFake.Cim['root\\cimv2|win32_logicaldisk'] += @{ DeviceID = 'F:'; DriveType = 3; VolumeName = 'Data'; Size = 100000000000; FreeSpace = 50000000000 }";

test('one damaged task or disk: the rest are still used, and the check is still named', { skip }, () => {
  const bad = (n) => `Rename-Item function:${n} Get-Real${n.slice(4)}\nfunction global:${n} { [CmdletBinding()] param() Get-Real${n.slice(4)}; Write-Error -Message 'The system cannot find the file specified (fake).' -ErrorId 'HRESULT 0x80070002' }`;
  const d = run({ second: bad('Get-ScheduledTask') + '\n' + bad('Get-PhysicalDisk') });
  assert.ok(Array.isArray(d.tasks) && d.tasks.length > 0, JSON.stringify(d.tasks));
  assert.equal(d.notRead.tasks, 'failed');
  assert.ok(d.physicalDisks.length > 0);
  assert.equal(d.notRead.physicalDisks, 'failed');
  assert.equal(d.optimise.taskFound, true);
  const r = rules.evaluate(d);
  assert.equal(r.incomplete, true);
  assert.deepEqual(r.notChecked.map((x) => x.check).sort(), ['physicalDisks', 'tasks']);
});

test('no disk, no volume or no task at all is no answer: a running Windows always has them', { skip }, () => {
  const d = run({ before: "$global:TmFake.Disks = @(); $global:TmFake.Tasks = @(); $global:TmFake.Cim['root\\cimv2|win32_logicaldisk'] = @()" });
  assert.equal(d.notRead.physicalDisks, 'no-answer'); assert.equal(d.physicalDisks, null);
  assert.equal(d.notRead.tasks, 'no-answer'); assert.equal(d.tasks, null);
  assert.equal(d.notRead.volumes, 'no-answer'); assert.equal(d.volumes, null);
});

test('the Windows drive with no disk found is named; a data volume with none is not', { skip }, () => {
  const none = (l) => `$global:TmFake.Partitions = @($global:TmFake.Partitions | Where-Object { $_.DriveLetter -ne '${l}' })`;
  assert.equal(run({ before: none('C') }).notRead.volumeDisks, 'no-answer');
  const d = run({ before: VOL_F });
  assert.equal(d.notRead.volumeDisks, undefined);
  assert.equal(d.volumes.find((x) => x.drive === 'F:').external, null);
});

test('one network connection that fails does not turn the others into "no connection"', { skip }, () => {
  const d = run({ second: "Rename-Item function:Get-NetIPConfiguration Get-RealIPConfiguration\nfunction global:Get-NetIPConfiguration { [CmdletBinding()] param() Get-RealIPConfiguration; Write-Error -Message 'No MSFT_NetConnectionProfile objects found (fake).' -ErrorId 'CmdletizationQuery_NotFound' -Category ObjectNotFound }" });
  assert.ok(d.net.ipv4, JSON.stringify(d.net));
  assert.equal(d.notRead.net, undefined);
});

test('clock: a policy that switches syncing off wins over the service setting', { skip }, () => {
  const d = run({ before: "Add-FakeKey 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\W32Time\\Parameters' @{ Type = 'NoSync' }" });
  assert.equal(d.timeSync.type, 'NoSync');
  assert.ok(rules.evaluate(d).findings.some((f) => f.title === 'Clock not syncing to the internet'));
});

test('Defender gives no settings object: the exclusions are not taken as read', { skip }, () => {
  const d = run({ before: '$global:TmFake.MpPref = $null' });
  assert.equal(d.defenderExclusions.source, 'registry');
});
