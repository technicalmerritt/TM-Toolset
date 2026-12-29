'use strict';
// The background reader script, as far as it can be tested away from Windows:
// it is plain ASCII, its pure helpers give the right answers under PowerShell 7
// with made-up inputs, the loop writes the lines main expects, and the control
// pipe works end to end (a unix socket stands in for the Windows named pipe).
// The Windows counters themselves can only be tested on a Windows PC.
//
// Set TM_TEST_PWSH to a PowerShell 7 to run these; without it they are skipped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const H = require('./helpers');
const P = require(path.join(H.MON, 'programs.js'));
const { createReader } = require(path.join(H.MON, 'reader.js'));

const SCRIPT = path.join(H.MON, 'mon-sampler.ps1');
const PWSH = process.env.TM_TEST_PWSH || '';
const skip = PWSH && fs.existsSync(PWSH) ? false : 'TM_TEST_PWSH is not set to a PowerShell 7';
const ENV = Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' });
const source = fs.readFileSync(SCRIPT, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(25); }
  return !!fn();
}

test('the script is plain ASCII with no tabs, as Windows PowerShell 5.1 needs', () => {
  assert.ok(!/[^\x0a\x0d\x20-\x7e]/.test(source));
  assert.ok(!source.startsWith('\ufeff'));
});

test('the script never reads what it must not: titles, command lines, account, PC or adapter names, addresses, labels', () => {
  const code = source.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const word of ['MainWindowTitle', 'CommandLine', 'GetOwner', 'UserName', 'COMPUTERNAME', 'MachineName', 'USERPROFILE', 'VolumeName', 'FileSystemLabel',
    'MACAddress', 'IPAddress', 'Get-NetAdapter', 'Get-NetIPAddress', 'SerialNumber', 'Win32_ComputerSystemProduct']) {
    assert.ok(!new RegExp(word, 'i').test(code), 'the script mentions ' + word);
  }
  // Nothing is written anywhere but its own output, and nothing is changed.
  for (const word of ['Out-File', 'Set-Content', 'Add-Content', 'Export-', 'Start-Transcript', 'Write-EventLog', 'Invoke-WebRequest', 'Invoke-RestMethod', 'Net.WebClient',
    'Set-ItemProperty', 'New-Item', 'Remove-Item', 'Stop-Process', 'Start-Process', 'Invoke-Expression', 'iex ']) {
    assert.ok(!code.includes(word), 'the script uses ' + word);
  }
});

test('WMI is only asked through the one function that sets a time limit, and names keep the case Windows gives them', () => {
  const code = source.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.equal((code.match(/Get-CimInstance/g) || []).length, 1, 'Get-CimInstance is called in one place only');
  assert.match(code, /OperationTimeoutSec = 5/);
  assert.ok(!/Get-WmiObject|gwmi|\[wmi/i.test(code));
  // The Process counter table is keyed in lower case; the name shown comes from the entry itself.
  assert.match(code, /\$name = \[string\]\$ids\[\$key\]\.InstanceName/);
  // The pipe word is read from the environment, written once, and cleared.
  assert.match(code, /\$env:TM_MON_TOKEN = \$null/);
  assert.ok(!/param\([^)]*Token/i.test(code), 'the word is never a command-line argument');
});

function runHelpers() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmmon-ps-'));
  const file = path.join(dir, 'helpers-check.ps1');
  fs.writeFileSync(file, [
    "param([string]$Script)",
    ". $Script -LoadOnly",
    "$o = [ordered]@{}",
    "$o.text = @((ConvertTo-JsonText ('a\"b\\c' + [char]233 + [char]9 + [char]0x4e2d)), (ConvertTo-JsonText $null), (ConvertTo-JsonText ''))",
    "$o.num = @((ConvertTo-JsonNum 1.26 1), (ConvertTo-JsonNum 12.6), (ConvertTo-JsonNum $null), (ConvertTo-JsonNum ([double]::NaN)), (ConvertTo-JsonNum 'x'), (ConvertTo-JsonNum ([double]::PositiveInfinity)), (ConvertTo-JsonNum 1234567.891 2))",
    "$o.short = @((Get-ShortText (\"  Made`tup   tool`r`n name \" )), (Get-ShortText ('x' * 200)).Length, (Get-ShortText $null), (Get-ShortText 'abcdef' 3))",
    "$w = 'C:\\Windows'",
    "$o.where = @(",
    "  (Get-WhereClass 'C:\\Windows\\System32\\svchost.exe' $w), (Get-WhereClass 'c:\\WINDOWS\\system32\\x.exe' $w), (Get-WhereClass 'C:\\Windowsfake\\x.exe' $w),",
    "  (Get-WhereClass 'C:\\Program Files (x86)\\Made Up\\tool.exe' $w), (Get-WhereClass 'D:\\Program Files\\Made Up\\tool.exe' $w), (Get-WhereClass 'C:\\ProgramData\\Made Up\\tool.exe' $w),",
    "  (Get-WhereClass 'C:\\Users\\Alex Rowan\\AppData\\Local\\Made Up\\tool.exe' $w), (Get-WhereClass 'D:\\Tools\\tool.exe' $w), (Get-WhereClass '\\\\?\\C:\\Windows\\explorer.exe' $w),",
    "  (Get-WhereClass '' $w), (Get-WhereClass '\\\\DESKTOP-7Q2K\\share\\tool.exe' $w), (Get-WhereClass 'C:/Users/Alex Rowan/tool.exe' $w), (Get-WhereClass 'C:\\Program Files\\x.exe' ''))",
    "$o.leaf = @((Get-LeafName 'C:\\Users\\Alex Rowan\\tool.exe'), (Get-LeafName 'C:/a/b.exe'), (Get-LeafName 'plain.exe'), (Get-LeafName ''))",
    "$o.disk = @((Split-DiskInstance '0 C: D:'), (Split-DiskInstance '1'), (Split-DiskInstance '2 e:'), (Split-DiskInstance '_Total'), (Split-DiskInstance 'HarddiskVolume3'))",
    "$prev = @{ a = @(1000.0, 500.0); b = @(0.0, 0.0); gone = @(5.0, 5.0) }",
    "$cur = @{ a = @(4000.0, 800.0); b = @(90000.0, 100.0); fresh = @(5.0, 5.0) }",
    "$o.net = @((Get-NetBusiest $prev $cur 3), (Get-NetBusiest $prev $cur 0.1), (Get-NetBusiest $null $cur 3), (Get-NetBusiest @{ a = @(9000.0, 9000.0) } @{ a = @(10.0, 9300.0) } 3), (Get-NetBusiest @{ z = @(1.0, 1.0) } $cur 3))",
    "$st = @{ procs = $false; paused = $false; primed = $true; own = @{} }",
    "$ctl = New-Object System.Collections.ArrayList",
    "foreach ($line in @('procs 1', 'procs 1', 'pause 1', 'pause 0', 'own 12,34', 'procs 2', 'exit', 'procs 0; pause 1', 'PROCS 0', '', 'own 12,x', '  procs 0  ')) {",
    "  $r = Set-CtlState $line $st",
    "  [void]$ctl.Add(@($r, $st.procs, $st.paused, $st.primed, (@($st.own.Keys | Where-Object { $_ -ne $PID } | Sort-Object) -join ',')))",
    "  $st.primed = $true",
    "}",
    "$o.ctl = $ctl",
    "[void](Set-CtlState 'own 12,34' $st); $o.ownHasReader = @($st.own.ContainsKey([int64]$PID), $st.own.Count)",
    "$me = Group-ProcRows @(,@('powershell', [int64]$PID, 0.0, 30000000.0, (60 * 1048576.0), (80 * 1048576.0), (70 * 1048576.0))) $null 8 $st.own",
    "$o.readerIsOwn = @($me.groups.Count, $me.own.c, ($me.own.ws / 1048576.0))",
    "[void](Set-CtlState 'own ' $st); $o.ownEmpty = @($st.own.Keys | Where-Object { $_ -ne $PID }).Count",
    // name, id, CPU time, time stamp (100 ns), private working set, private bytes, working set
    "$mb = 1048576.0",
    "$last = @{ [int64]100 = @(10000000.0, 0.0); [int64]101 = @(0.0, 0.0); [int64]4 = @(0.0, 0.0); [int64]900 = @(50000000.0, 0.0); [int64]4100 = @(0.0, 0.0); [int64]700 = @(0.0, 0.0); [int64]701 = @(0.0, 0.0); [int64]702 = @(0.0, 0.0) }",
    "$rows = @(",
    "  ,@('chrome', [int64]100, 22000000.0, 30000000.0, (300 * $mb), (500 * $mb), (350 * $mb))",
    "  ,@('Chrome', [int64]101, 24000000.0, 30000000.0, (200 * $mb), (900 * $mb), (250 * $mb))",
    "  ,@('chrome', [int64]102, 99000000.0, 30000000.0, (100 * $mb), (100 * $mb), (120 * $mb))",   // new this tick: no rate yet
    "  ,@('System', [int64]4, 7200000.0, 30000000.0, (1 * $mb), (0 * $mb), (1 * $mb))",
    "  ,@('Memory Compression', [int64]2400, 0.0, 30000000.0, (0 * $mb), (0 * $mb), (1130 * $mb))",
    "  ,@('reused', [int64]900, 1000000.0, 30000000.0, (10 * $mb), (10 * $mb), (12 * $mb))",        // CPU time went down: the id was reused
    "  ,@('tmtoolset', [int64]4100, 2400000.0, 30000000.0, (190 * $mb), (260 * $mb), (220 * $mb))",
    "  ,@('svchost', [int64]700, 2400000.0, 30000000.0, (20 * $mb), (30 * $mb), (25 * $mb))",
    "  ,@('svchost', [int64]701, 12000000.0, 30000000.0, (40 * $mb), (120 * $mb), (45 * $mb))",
    "  ,@('svchost', [int64]702, 4800000.0, 30000000.0, (90 * $mb), (60 * $mb), (95 * $mb))",
    "  ,@('nofigures', [int64]950, 0.0, 30000000.0, -1.0, -1.0, (7 * $mb))",
    "  ,@('', [int64]951, 0.0, 30000000.0, 1.0, 1.0, 1.0)",
    ")",
    "$g = Group-ProcRows $rows $last 8 @{ [int64]4100 = $true }",
    "$flat = @{}",
    "foreach ($k in $g.groups.Keys) { $x = $g.groups[$k]; $flat[$k] = @($x.n, $x.c, [math]::Round($x.cpu, 2), ($x.ws / $mb), ($x.cm / $mb), ($x.top / $mb), $x.k) }",
    "$o.groups = $flat",
    "$o.own = @($g.own.c, [math]::Round($g.own.cpu, 2), ($g.own.ws / $mb), ($g.own.cm / $mb))",
    "$o.tot = @($g.totC, [math]::Round($g.totCpu, 2))",
    "$o.curCount = $g.cur.Count",
    "$o.first = @((Group-ProcRows $rows $null 8 $null).totCpu, (Group-ProcRows $rows $null 0 $null).totC)",
    "$o.top1 = @((Select-TopGroups $g.groups 1) | ForEach-Object { $_.n.ToLower() } | Sort-Object)",
    "$o.busiest = @(Get-BusiestIds $g.groups['svchost'])",
    "$friendly = @{ chrome = @{ x = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'; d = 'Google Chrome'; w = 'programs' }; reused = @{ x = 'C:\\Users\\Alex Rowan\\AppData\\Local\\Made Up\\tool.exe'; d = ('Made-up tool ' * 12); w = 'user' } }",
    "$o.procsJson = ConvertTo-ProcsJson $g (Select-TopGroups $g.groups 20) $friendly @('wuauserv', 'bad name', 'C:\\Users\\Alex Rowan\\svc', 'SysMain', 'Themes')",
    "$o.sampleJson = @(",
    "  (ConvertTo-SampleJson $null @(@{ n = 0; l = @('C:', 'DATA', 'd:'); a = 4.04 }, $null) @{ cp = 41.26; pf = $null; cb = 3500000000.0; cl = 8500000000.0 } 1.55 @{ cpu = 120; ws = 61 } ''),",
    "  (ConvertTo-SampleJson @{ rx = 1500000.4; tx = 12500; n = 2 } @() @{ cp = $null; pf = $null; cb = $null; cl = $null } $null @{ cpu = $null; ws = $null } '{\"rows\":[]}'))",
    "$o.hwJson = @((ConvertTo-HardwareJson @{ cores = 4; threads = 8; fitted = 8589934592.0; disks = @(@{ n = 0; k = 'ssd' }, @{ n = 1; k = '' }) }), (ConvertTo-HardwareJson @{ cores = $null; threads = $null; fitted = $null; disks = @() }))",
    "$o.friendly = Get-FriendlyFromPath 'C:\\Users\\Alex Rowan\\AppData\\Local\\Made Up\\tool.exe' 'C:\\Windows'",
    // The busiest member of a group is the one looked up. 555 is a look-alike in a user folder.
    "$script:asked = New-Object System.Collections.ArrayList",
    "$script:fails = @{ [int64]777 = 2; [int64]888 = 99 }",
    "function Get-Friendly { param([int64]$ProcId)",
    "  [void]$script:asked.Add($ProcId)",
    "  if ($script:fails.ContainsKey($ProcId) -and $script:fails[$ProcId] -gt 0) { $script:fails[$ProcId]--; return @{ x = ''; d = ''; w = '' } }",
    "  if ($ProcId -eq 555) { return (Get-FriendlyFromPath 'C:\\Users\\Alex Rowan\\AppData\\Roaming\\chrome.exe' 'C:\\Windows') }",
    "  if ($ProcId -eq 701 -or $ProcId -eq 702) { return (Get-FriendlyFromPath 'C:\\Windows\\System32\\svchost.exe' 'C:\\Windows') }",
    "  return (Get-FriendlyFromPath 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' 'C:\\Windows')",
    "}",
    "$script:svcOf = @{ [int64]701 = ''; [int64]702 = 'wuauserv' }",
    "function Get-ServiceName { param([int64]$ProcId) return $script:svcOf[$ProcId] }",
    "function Row { param($n, $id, $cpu, $m) return ,@($n, [int64]$id, [double]$cpu, 30000000.0, ($m * 1048576.0), ($m * 1048576.0), ($m * 1048576.0)) }",
    "$zero = @{}; foreach ($id in 100, 101, 555, 701, 702, 777, 888) { $zero[[int64]$id] = @(0.0, 0.0) }",
    "$cache = @{}; $tries = @{}; $lastF = @{}",
    "$tickA = Group-ProcRows @((Row 'chrome' 100 2400000 300), (Row 'chrome' 101 1200000 200), (Row 'chrome' 555 96000000 90), (Row 'svchost' 701 12000000 40), (Row 'svchost' 702 4800000 90)) $zero 8 @{}",
    "$o.topIds = @($tickA.groups['chrome'].topId, $tickA.groups['svchost'].topId)",
    "$fa = Get-GroupFacts (Select-TopGroups $tickA.groups 20) $cache $tries $lastF 8",
    "$o.factsA = @($fa.now['chrome'].x, $fa.now['chrome'].w, $fa.now['svchost'].w, (@($fa.services) -join ','), (@($script:asked) -join ','))",
    "$o.jsonA = ConvertTo-ProcsJson $tickA (Select-TopGroups $tickA.groups 20) $fa.now $fa.services",
    // The real one is the busiest now: it is looked up by itself, and the look-alike is remembered apart from it.
    "$script:asked.Clear(); $script:svcOf = @{ [int64]701 = 'wuauserv'; [int64]702 = '' }",
    "$tickB = Group-ProcRows @((Row 'chrome' 100 96000000 300), (Row 'chrome' 101 1200000 200), (Row 'chrome' 555 2400000 90), (Row 'svchost' 701 12000000 40), (Row 'svchost' 702 4800000 90)) $zero 8 @{}",
    "$fb = Get-GroupFacts (Select-TopGroups $tickB.groups 20) $cache $tries $lastF 8",
    "$o.factsB = @($fb.now['chrome'].w, (@($fb.services) -join ','), (@($script:asked) -join ','))",
    "$script:asked.Clear()",
    "$fc = Get-GroupFacts (Select-TopGroups $tickA.groups 20) $cache $tries $lastF 8",
    "$o.factsC = @($fc.now['chrome'].w, $script:asked.Count)",
    // No look-ups left this tick: a new busiest member keeps the name, with no folder.
    "$tickD = Group-ProcRows @((Row 'chrome' 100 2400000 300), (Row 'chrome' 101 96000000 200)) $zero 8 @{}",
    "$fd = Get-GroupFacts (Select-TopGroups $tickD.groups 20) $cache $tries $lastF 0",
    "$o.factsD = @($fd.now['chrome'].x, $fd.now['chrome'].d, $fd.now['chrome'].w, $script:asked.Count)",
    "$o.jsonD = ConvertTo-ProcsJson $tickD (Select-TopGroups $tickD.groups 20) $fd.now $fd.services",
    // A look-up that found nothing is tried again; three empty answers and it is left alone.
    "$slow = Group-ProcRows @((Row 'madeup' 777 2400000 50), (Row 'other' 888 2400000 40)) $zero 8 @{}",
    "$seen = New-Object System.Collections.ArrayList",
    "foreach ($i in 1..5) { $script:asked.Clear(); $fs = Get-GroupFacts (Select-TopGroups $slow.groups 20) $cache $tries $lastF 8; [void]$seen.Add(@([string]$fs.now['madeup'].x, [string]$fs.now['other'].x, (@($script:asked | Sort-Object) -join ','))) }",
    "$o.retries = $seen",
    "$o.services = @((@(Select-Services @('', 'wuauserv')) -join ','), (@(Select-Services @('wuauserv', '')) -join ','), (@(Select-Services @('SysMain', 'wuauserv')) -join ','), (@(Select-Services @()) -join ','))",
    // How long ago someone signed in: the oldest of their own programs, not Windows' parts of the session.
    "$t0 = [DateTime]'2026-12-29T09:00:00'",
    "$o.signin = @(",
    "  (Get-SignInSeconds @(@('winlogon', $t0.AddDays(-6)), @('csrss', $t0.AddDays(-6)), @('dwm', $t0.AddDays(-6)), @('fontdrvhost', $t0.AddDays(-6)), @('svchost', $t0.AddMinutes(-9)), @('explorer', $t0.AddSeconds(-95.6)), @('sihost', $t0.AddSeconds(-97)), @('powershell', $t0.AddSeconds(-5))) $t0),",
    "  (Get-SignInSeconds @(@('winlogon', $t0.AddDays(-6)), @('dwm', $t0.AddDays(-6))) $t0),",
    "  (Get-SignInSeconds @() $t0),",
    "  (Get-SignInSeconds @(@('explorer', $t0.AddSeconds(30)), @('sihost', 'not a time'), $null) $t0),",
    "  (Get-SignInSeconds @(,@('explorer', $t0.AddDays(-3))) $t0))",
    "$o.hwSignin = ConvertTo-HardwareJson @{ cores = 2; threads = 4; fitted = $null; disks = @(); signin = 95 }",
    // WMI: one way in, with a time limit; after two slow answers it is left alone.
    "$script:cimCalls = New-Object System.Collections.ArrayList",
    "$script:cimDelay = 0; $script:cimThrow = $false",
    "function Get-CimInstance { param($ClassName, $Property, $Filter, $Namespace, $OperationTimeoutSec, $ErrorAction)",
    "  [void]$script:cimCalls.Add(@([string]$ClassName, (@($Property) -join '+'), [string]$Filter, [string]$Namespace, [string]$OperationTimeoutSec, [string]$ErrorAction))",
    "  if ($script:cimDelay) { Start-Sleep -Milliseconds $script:cimDelay }",
    "  if ($script:cimThrow) { throw 'WMI is broken' }",
    "  return @(@{ NumberOfCores = 4 }, @{ NumberOfCores = 2 })",
    "}",
    "$script:cimSlow = 0; $script:cimSlowMs = 60",
    "$c1 = @(Get-CimRows 'Win32_Processor' @('NumberOfCores', 'NumberOfLogicalProcessors'))",
    "$c2 = @(Get-CimRows 'MSFT_PhysicalDisk' @('DeviceId') '' 'root\\Microsoft\\Windows\\Storage')",
    "$c3 = @(Get-CimRows 'Win32_Service' @('Name') 'ProcessId=701')",
    "$script:cimThrow = $true; $c4 = @(Get-CimRows 'Win32_PhysicalMemory' @('Capacity')); $script:cimThrow = $false",
    "$o.cim = @{ rows = @($c1.Count, $c2.Count, $c3.Count, $c4.Count); calls = $script:cimCalls.ToArray(); slowAfterFast = $script:cimSlow }",
    "$script:cimDelay = 90",
    "$s1 = @(Get-CimRows 'Win32_Processor' @('NumberOfCores')).Count; $s2 = @(Get-CimRows 'Win32_Processor' @('NumberOfCores')).Count",
    "$before = $script:cimCalls.Count",
    "$s3 = @(Get-CimRows 'Win32_Processor' @('NumberOfCores')).Count; $s4 = @(Get-CimRows 'Win32_Service' @('Name') 'ProcessId=701').Count",
    "$o.cimSlow = @($s1, $s2, $s3, $s4, ($script:cimCalls.Count - $before), $script:cimSlow)",
    "'@@OUT@@' + ($o | ConvertTo-Json -Depth 6 -Compress)",
  ].join('\n'));
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', file, '-Script', SCRIPT], { env: ENV, encoding: 'utf8', timeout: 50000 });
  try { fs.unlinkSync(file); fs.rmdirSync(dir); } catch { /* left in the temp folder */ }
  const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('@@OUT@@'));
  assert.ok(line, 'the helper run gave no answer: ' + String(r.stderr || '').slice(0, 400));
  return JSON.parse(line.slice(7));
}

test('pure helpers under PowerShell 7 with made-up inputs', { skip }, async (t) => {
  const o = runHelpers();

  await t.test('text is written as ASCII JSON that reads back exactly', () => {
    assert.equal(o.text[0], '"a\\"b\\\\c\\u00e9\\u0009\\u4e2d"');
    assert.equal(JSON.parse(o.text[0]), 'a"b\\c\u00e9\t\u4e2d');
    assert.deepEqual(o.text.slice(1), ['""', '""']);
  });
  await t.test('numbers: a full stop, rounded, or null', () => {
    assert.deepEqual(o.num, ['1.3', '13', 'null', 'null', 'null', 'null', '1234567.89']);
  });
  await t.test('one line of text, cut to length', () => {
    assert.deepEqual(o.short, ['Made up tool name', 60, '', 'abc']);
  });
  await t.test('where a program runs from: one of five words, never the path', () => {
    assert.deepEqual(o.where, ['windows', 'windows', 'other', 'programs', 'programs', 'programdata', 'user', 'other', 'windows', '', 'other', 'user', 'programs']);
    assert.deepEqual(o.leaf, ['tool.exe', 'b.exe', 'plain.exe', '']);
  });
  await t.test('a disk counter name gives a number and drive letters only', () => {
    assert.deepEqual(o.disk, [{ n: 0, l: ['C:', 'D:'] }, { n: 1, l: [] }, { n: 2, l: ['E:'] }, { n: -1, l: [] }, { n: -1, l: [] }].map((d) => Object.assign({}, d)));
  });
  await t.test('network: the busiest adapter, not the sum; a count that started again is 0', () => {
    assert.deepEqual([o.net[0].rx, Math.round(o.net[0].tx * 10) / 10, o.net[0].n], [30000, 33.3, 2]);
    assert.equal(o.net[1], null);
    assert.equal(o.net[2], null);
    assert.deepEqual([o.net[3].rx, o.net[3].tx], [0, 100]);
    assert.equal(o.net[4], null, 'no adapter was there both times');
  });
  await t.test('control lines: three fixed commands, anything else ignored', () => {
    const rows = o.ctl.map((r) => ({ changed: r[0], procs: r[1], paused: r[2], primed: r[3], own: r[4] }));
    assert.deepEqual(rows[0], { changed: true, procs: true, paused: false, primed: false, own: '' });
    assert.deepEqual(rows[1], { changed: false, procs: true, paused: false, primed: true, own: '' });
    assert.deepEqual(rows[2], { changed: true, procs: true, paused: true, primed: false, own: '' });
    assert.deepEqual(rows[3], { changed: true, procs: true, paused: false, primed: false, own: '' });
    assert.deepEqual(rows[4], { changed: false, procs: true, paused: false, primed: true, own: '12,34' });
    for (const i of [5, 6, 7, 8, 9, 10]) assert.deepEqual(rows[i], { changed: false, procs: true, paused: false, primed: true, own: '12,34' }, 'line ' + i);
    assert.deepEqual(rows[11], { changed: true, procs: false, paused: false, primed: false, own: '12,34' });
    assert.equal(o.ownEmpty, 0);
  });
  await t.test("the reader counts itself as part of TM Toolset, whatever main's list says", () => {
    // Main cannot know the reader's process id for certain, so the reader adds its own.
    assert.deepEqual(o.ownHasReader, [true, 3]);
    assert.deepEqual(o.readerIsOwn, [0, 1, 60], 'its PowerShell is in the TM Toolset row, not a row of its own');
  });
  await t.test('a group is described by its busiest member, so a busy look-alike cannot borrow the real one\'s folder', () => {
    assert.deepEqual(o.topIds, [555, 701]);
    // chrome.exe: three processes, the busy one runs from a user folder.
    assert.deepEqual(o.factsA.slice(0, 3), ['chrome.exe', 'user', 'windows']);
    assert.deepEqual(o.factsA[4].split(',').sort(), ['555', '701'], 'only the busiest member of each group was looked up');
    const row = JSON.parse(o.jsonA).rows.find((r) => r.n === 'chrome');
    assert.deepEqual([row.x, row.w, row.c], ['chrome.exe', 'user', 3]);
    // The real one is busiest: looked up by itself. Then the look-alike again: remembered, apart from the real one.
    assert.deepEqual([o.factsB[0], o.factsB[2]], ['programs', '100']);
    assert.deepEqual(o.factsC, ['user', 0]);
    assert.ok(!/Alex|Rowan|AppData|Roaming|\b555\b/.test(o.jsonA));
  });
  await t.test('Service Host: no service is named unless its busiest process runs one', () => {
    assert.equal(o.factsA[3], '', 'the busiest runs no service, so the next one\'s Windows Update is not given as the reason');
    assert.equal(o.factsB[1], 'wuauserv');
    assert.deepEqual(o.services, ['', 'wuauserv', 'SysMain,wuauserv', '']);
    assert.deepEqual(JSON.parse(o.jsonA).svc, []);
  });
  await t.test('no look-ups left this tick: the name is kept, but no folder is given', () => {
    assert.deepEqual([o.factsD[0], o.factsD[2], o.factsD[3]], ['chrome.exe', '', 0]);
    const row = JSON.parse(o.jsonD).rows[0];
    assert.equal(row.x, 'chrome.exe');
    assert.ok(!('w' in row));
  });
  await t.test('a look-up that found nothing is tried again on later ticks, three times in all', () => {
    // 777 answers on its third try; 888 never does and is left alone after three.
    assert.deepEqual(o.retries, [['', '', '777,888'], ['', '', '777,888'], ['chrome.exe', '', '777,888'], ['chrome.exe', '', ''], ['chrome.exe', '', '']]);
  });
  await t.test('how long ago someone signed in: their oldest program, not the parts of Windows that were there before', () => {
    assert.deepEqual(o.signin, [97, null, null, null, 259200]);
    assert.deepEqual(JSON.parse(o.hwSignin), { cores: 2, threads: 4, fitted: null, disks: [], signin: 95 });
  });
  await t.test('WMI is asked through one function: a 5 second limit, errors swallowed, and left alone after two slow answers', () => {
    assert.deepEqual(o.cim.rows, [2, 2, 2, 0]);
    assert.deepEqual(o.cim.calls.slice(0, 4), [
      ['Win32_Processor', 'NumberOfCores+NumberOfLogicalProcessors', '', '', '5', 'Stop'],
      ['MSFT_PhysicalDisk', 'DeviceId', '', 'root\\Microsoft\\Windows\\Storage', '5', 'Stop'],
      ['Win32_Service', 'Name', 'ProcessId=701', '', '5', 'Stop'],
      ['Win32_PhysicalMemory', 'Capacity', '', '', '5', 'Stop'],
    ]);
    assert.equal(o.cim.slowAfterFast, 0);
    assert.deepEqual(o.cimSlow, [2, 2, 0, 0, 0, 2], 'two slow answers, then WMI is not asked again');
  });
  await t.test('grouping: by name in any case, paired by process id, own processes apart', () => {
    // 30,000,000 ticks = 3 seconds on 8 threads: 12,000,000 ticks of processor time is 5%.
    assert.deepEqual(o.groups.chrome, ['chrome', 3, 15, 600, 1500, 900, 'p']);
    assert.deepEqual(o.groups.system, ['System', 1, 3, 1, 0, 0, 's']);
    assert.deepEqual(o.groups['memory compression'], ['Memory Compression', 1, 0, 1130, 0, 0, 'c'], 'its working set, as it has no private figure');
    assert.deepEqual(o.groups.reused, ['reused', 1, 0, 10, 10, 10, 'p'], 'a reused id is not given a rate');
    assert.deepEqual(o.groups.svchost, ['svchost', 3, 8, 150, 210, 120, 'p']);
    assert.deepEqual(o.groups.nofigures, ['nofigures', 1, 0, 7, 0, 0, 'p']);
    assert.equal(o.groups.tmtoolset, undefined);
    assert.deepEqual(o.own, [1, 1, 190, 260]);
    assert.deepEqual(o.tot, [11, 27]);
    assert.equal(o.curCount, 11);
    assert.deepEqual(o.first, [0, 11], 'the first read has no rates');
    assert.deepEqual(o.top1, ['chrome', 'memory compression', 'system']);
    assert.deepEqual(o.busiest, [701, 702]);
  });
  await t.test('the program list: no process id and no path is written', () => {
    const j = JSON.parse(o.procsJson);
    assert.ok(!/[^\x20-\x7e]/.test(o.procsJson));
    assert.deepEqual(j.rows[0], { n: 'chrome', x: 'chrome.exe', c: 3, cpu: 15, ws: 600, cm: 1500, top: 900, d: 'Google Chrome', w: 'programs', k: 'p' });
    const reused = j.rows.find((r) => r.n === 'reused');
    assert.equal(reused.x, 'tool.exe');
    assert.equal(reused.w, 'user');
    assert.ok(reused.d.length <= 60);
    assert.deepEqual(j.rows.find((r) => r.n === 'System'), { n: 'System', c: 1, cpu: 3, ws: 1, cm: 0, top: 0, k: 's' });
    assert.deepEqual(j.tot, { c: 11, cpu: 27 });
    assert.deepEqual(j.own, { c: 1, cpu: 1, ws: 190, cm: 260 });
    assert.deepEqual(j.svc, ['wuauserv', 'SysMain']);
    assert.ok(!/Alex|Rowan|AppData|Users|4100|"id"|\b70[012]\b/.test(o.procsJson));
    for (const r of j.rows) for (const k of Object.keys(r)) assert.ok(['n', 'x', 'c', 'cpu', 'ws', 'cm', 'top', 'd', 'w', 'k'].includes(k), 'unexpected field ' + k);
  });
  await t.test('a sample line and the hardware line read back as JSON', () => {
    assert.deepEqual(JSON.parse(o.sampleJson[0]), { net: null, disks: [{ n: 0, l: ['C:', 'd:'], a: 4 }], mem: { cp: 41.3, pf: null, cb: 3500000000, cl: 8500000000 }, irq: 1.6, self: { cpu: 120, ws: 61 } });
    assert.deepEqual(JSON.parse(o.sampleJson[1]), { net: { rx: 1500000, tx: 12500, n: 2 }, disks: [], mem: { cp: null, pf: null, cb: null, cl: null }, irq: null, self: { cpu: null, ws: null }, procs: { rows: [] } });
    assert.deepEqual(JSON.parse(o.hwJson[0]), { cores: 4, threads: 8, fitted: 8589934592, disks: [{ n: 0, k: 'ssd' }, { n: 1, k: '' }], signin: null });
    assert.deepEqual(JSON.parse(o.hwJson[1]), { cores: null, threads: null, fitted: null, disks: [], signin: null });
  });
  await t.test('what a program is, from its path: the file name and where it runs from; the path is not kept', () => {
    assert.deepEqual(Object.keys(o.friendly).sort(), ['d', 'w', 'x']);
    assert.equal(o.friendly.x, 'tool.exe');
    assert.equal(o.friendly.w, 'user');
    assert.equal(o.friendly.d, '');
  });
});

function runLoop(args, ms) {
  return new Promise((resolve) => {
    const child = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', SCRIPT].concat(args), { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString('latin1'); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, ms || 30000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, lines: out.split(/\r?\n/).filter(Boolean) }); });
  });
}

test('the loop with made-up readings: hello, samples, the hardware once, then it stops', { skip }, async () => {
  const r = await runLoop(['-TestSource', '-IntervalMs', '300', '-MaxTicks', '4', '-Procs', '-ParentPid', String(process.pid), '-OwnPids', String(process.pid)]);
  assert.equal(r.code, 0);
  assert.ok(!/[^\x0a\x0d\x20-\x7e]/.test(r.out), 'plain ASCII output');
  assert.equal(r.lines[0], '@@HELLO@@{"v":1,"ctl":false}');
  const kinds = r.lines.map((l) => l.replace(/^(@@[A-Z]+@@).*$/, '$1'));
  assert.deepEqual(kinds, ['@@HELLO@@', '@@SAMPLE@@', '@@SAMPLE@@', '@@HW@@', '@@SAMPLE@@', '@@SAMPLE@@']);
  const samples = r.lines.filter((l) => l.startsWith('@@SAMPLE@@')).map((l) => JSON.parse(l.slice(10)));
  assert.equal(samples[0].net, null, 'rates need two readings');
  assert.equal(samples[0].procs, undefined, 'and so does the program list');
  assert.deepEqual(Object.keys(samples[1]).sort(), ['disks', 'irq', 'mem', 'net', 'procs', 'self']);
  assert.equal(samples[1].net.n, 2);
  assert.ok(samples[1].net.rx > 100000, 'the busiest adapter, not the idle one');
  assert.deepEqual(samples[1].disks, [{ n: 0, l: ['C:'], a: 4 }, { n: 1, l: [], a: 61.5 }]);
  assert.deepEqual(samples[1].mem, { cp: 41.2, pf: 3, cb: 3500000000, cl: 8500000000 });
  assert.equal(samples[1].irq, 1.5);
  assert.ok(samples[1].self.ws > 0);
  assert.ok(samples[1].procs.rows.length > 0);
  assert.ok(samples[1].procs.own.c >= 1, 'this test run is counted apart, as the app would be');
  assert.deepEqual(samples[1].procs.svc, []);
  assert.deepEqual(JSON.parse(r.lines.find((l) => l.startsWith('@@HW@@')).slice(6)), { cores: 4, threads: 8, fitted: 8589934592, disks: [{ n: 0, k: 'ssd' }, { n: 1, k: 'hdd' }], signin: 95 });
  // The made-up path the stub looks programs up by never leaves the script.
  assert.ok(!/Alex|Rowan|AppData|Made Up|Users\\\\/.test(r.out));
  for (const row of samples[1].procs.rows) {
    assert.ok(!('id' in row) && !('pid' in row) && !('path' in row));
    if (row.x) assert.equal(row.x, 'tool.exe');
  }
  // And main reads every one of them.
  for (const s of samples) assert.ok(P.cleanSample(s));
  assert.ok(P.toRows(P.cleanSample(samples[1]).procs).length > 0);
});

test('the loop: no hardware read when told not to, and no program list unless asked', { skip }, async () => {
  const r = await runLoop(['-TestSource', '-IntervalMs', '250', '-MaxTicks', '3', '-NoHardware']);
  assert.equal(r.code, 0);
  assert.ok(!r.lines.some((l) => l.startsWith('@@HW@@')));
  assert.ok(r.lines.filter((l) => l.startsWith('@@SAMPLE@@')).every((l) => !('procs' in JSON.parse(l.slice(10)))));
});

test('the reader ends by itself when the app that started it has gone', { skip }, async () => {
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  const pid = Number(gone.stdout);
  assert.ok(pid > 1);
  const started = Date.now();
  const r = await runLoop(['-TestSource', '-IntervalMs', '300', '-ParentPid', String(pid)], 20000);
  assert.equal(r.code, 0);
  assert.ok(Date.now() - started < 15000);
  assert.deepEqual(r.lines.filter((l) => l.startsWith('@@SAMPLE@@')), [], 'it stops before taking a reading');
});

test('the reader ends by itself when main closes the control pipe', { skip }, async () => {
  const sock = path.join(os.tmpdir(), 'tmmon-test-' + process.pid + '-a.sock');
  try { fs.unlinkSync(sock); } catch { /* not there */ }
  let conn = null;
  const server = net.createServer((c) => { conn = c; c.on('error', () => {}); });
  await new Promise((r) => server.listen(sock, r));
  const child = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', SCRIPT, '-TestSource', '-IntervalMs', '300', '-Pipe', sock, '-NoHardware'], { env: ENV, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  let code = null;
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (c) => { code = c; });
  try {
    assert.ok(await until(() => /@@SAMPLE@@/.test(out), 25000), 'no sample arrived');
    assert.match(out, /@@HELLO@@\{"v":1,"ctl":true\}/);
    assert.ok(conn, 'the reader connected to the pipe');
    conn.destroy();
    assert.ok(await until(() => code !== null, 8000), 'the reader kept running after the pipe closed');
    assert.equal(code, 0);
  } finally {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
    await new Promise((r) => server.close(r));
    try { fs.unlinkSync(sock); } catch { /* gone */ }
  }
});

test('end to end with the real reader: the list on and off, pause and resume, and stop, all over the pipe', { skip }, async () => {
  const samples = [];
  const hw = [];
  let spawned = 0;
  let child = null;
  const reader = createReader({
    spawn: (cmd, args, opts) => { spawned++; child = spawn(cmd, args, Object.assign({}, opts, { env: Object.assign({}, ENV, { TM_MON_TOKEN: opts.env.TM_MON_TOKEN }) })); return child; },
    psPath: PWSH, scriptPath: SCRIPT, parentPid: process.pid, platform: 'linux', tmpdir: os.tmpdir, intervalMs: 300, extraArgs: ['-TestSource'],
    onSample: (s) => samples.push(s), onHardware: (h) => hw.push(h),
  });
  try {
    reader.setOwnPids([process.pid]);
    reader.start();
    assert.ok(await until(() => samples.length >= 2, 25000), 'no samples arrived');
    assert.equal(reader.hasControl(), true);
    assert.equal(reader.status(), 'running');
    assert.ok(samples.every((s) => !s.procs), 'no program list while the panel is shut');
    assert.ok(await until(() => hw.length === 1, 5000));

    reader.setProcs(true);
    assert.ok(await until(() => samples.some((s) => s.procs), 6000), 'the list did not arrive after the panel opened');
    const withList = samples.find((s) => s.procs);
    assert.ok(withList.procs.own.c >= 1);

    reader.setProcs(false);
    await sleep(700);
    const mark = samples.length;
    assert.ok(await until(() => samples.length >= mark + 2, 5000));
    assert.ok(samples.slice(mark).every((s) => !s.procs), 'the list stops when the panel shuts');

    reader.setPaused(true);
    await sleep(700);
    const quiet = samples.length;
    await sleep(1500);
    assert.equal(samples.length, quiet, 'paused: no readings at all');
    reader.setPaused(false);
    assert.ok(await until(() => samples.length > quiet, 6000), 'readings did not come back after the pause');

    assert.equal(spawned, 1, 'one reader throughout: nothing was restarted');
    assert.equal(hw.length, 1);
    let closed = false;
    child.on('close', () => { closed = true; });
    reader.stop();
    assert.ok(await until(() => closed, 8000), 'the reader was still running after stop');
    assert.equal(reader.status(), 'stopped');
  } finally {
    try { reader.stop(); } catch { /* stopped */ }
    try { if (child) child.kill('SIGKILL'); } catch { /* gone */ }
  }
});
