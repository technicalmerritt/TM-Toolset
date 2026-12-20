# TM Toolset - Scam recovery: runs a collector against the fake Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <collector.ps1> [-Fixture home-pc]
#
# The scan settings arrive the same way as in the app (TM_SCAM_INPUT). Other
# environment variables steer the fakes:
#   TM_STUB_FAULTS    comma-separated faults (see stubs.ps1 and the list below)
#                     Two of them run a COPY of the collector with one number
#                     at its top changed, so a time limit can be reached
#                     without waiting for it:
#                       budget:<check id>=<ms>   that check's time budget
#                       set:<Name>=<number>      a cap such as OwnerMaxMs
#   TM_STUB_PROFILE   the folder Windows "records" for the account, when it
#                     should differ from the one in the scan settings
#   TM_STUB_CLM       1 = run the collector in Constrained Language mode
#   TM_STUB_COVERAGE  a file to write the collector's executed line numbers to
param([Parameter(Mandatory = $true)][string]$Script, [string]$Fixture = 'home-pc')

$ErrorActionPreference = 'Stop'
if ($Fixture -notmatch '^[a-z0-9-]+$') { throw 'Fixture names are lower-case letters, digits and hyphens.' }

# What this PC's environment would say on Windows.
$envs = @{
  SystemRoot = 'C:\Windows'; windir = 'C:\Windows'; SystemDrive = 'C:'; ProgramData = 'C:\ProgramData'; ALLUSERSPROFILE = 'C:\ProgramData'
  ProgramFiles = 'C:\Program Files'; 'ProgramFiles(x86)' = 'C:\Program Files (x86)'; ProgramW6432 = 'C:\Program Files'
  PUBLIC = 'C:\Users\Public'; COMPUTERNAME = 'DESKTOP-7Q2K'; PROCESSOR_ARCHITECTURE = 'AMD64'; PROCESSOR_ARCHITEW6432 = $null
  ComSpec = 'C:\Windows\System32\cmd.exe'
}
foreach ($n in @($envs.Keys)) { [Environment]::SetEnvironmentVariable($n, $envs[$n]) }

. (Join-Path $PSScriptRoot 'stubs.ps1')

# The account the fixture is built around: the one in the scan settings when
# they are sound, else a default (so bad settings can be tested too).
$global:TmStubSid = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
$global:TmStubProfile = 'C:\Users\Sam Carter'
try {
  $given = $env:TM_SCAM_INPUT | ConvertFrom-Json
  if ("$($given.profileSid)" -cmatch '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*$') { $global:TmStubSid = "$($given.profileSid)" }
  if ("$($given.profilePath)" -match '^[A-Za-z]:\\[^"<>|?*]+$') { $global:TmStubProfile = "$($given.profilePath)".TrimEnd('\') }
} catch { }
if ($env:TM_STUB_PROFILE) { $global:TmStubProfile = "$env:TM_STUB_PROFILE" }

. (Join-Path (Join-Path $PSScriptRoot 'fixtures') ($Fixture + '.ps1'))

# ---------- Faults that change the fake PC itself ----------
$Sid = $global:TmStubSid; $Prof = $global:TmStubProfile
if (Test-Fault 'no-hive') { Remove-FakeKeyTree ('HKU\' + $Sid) }
if (Test-Fault 'no-profile-folder') { Remove-FakeTree $Prof }
if (Test-Fault 'no-profilelist') { Remove-FakeKeyTree ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid) }
if (Test-Fault 'no-prefetch') { foreach ($k in @($global:TmFake.Fs.Keys)) { if ($k -like 'c:\windows\prefetch\*') { $global:TmFake.Fs.Remove($k) } } }
if (Test-Fault 'no-prefetch-folder') { Remove-FakeTree 'C:\Windows\Prefetch' }
if (Test-Fault 'prefetch-off') { Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' @{ EnablePrefetcher = 0 } }
if (Test-Fault 'sysmain-off') { Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\SysMain' @{ Start = 4 } }
if (Test-Fault 'prefetch-denied') { $global:TmFake.Fs['c:\windows\prefetch'].Deny = $true }
if (Test-Fault 'no-tasks') { foreach ($k in @($global:TmFake.Fs.Keys)) { if ($k -like 'c:\windows\system32\tasks\*') { $global:TmFake.Fs.Remove($k) } } }
if (Test-Fault 'no-uninstall') { Remove-FakeKeyTree 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall' }
if (Test-Fault 'no-services-key') { Remove-FakeKeyTree 'HKLM\SYSTEM\CurrentControlSet\Services' }
if (Test-Fault 'no-own-process') { foreach ($p in @($global:TmFake.Processes.ToArray())) { if ($p.ProcessId -eq $PID) { $global:TmFake.Processes.Remove($p) } } }
if (Test-Fault 'wow64') { [Environment]::SetEnvironmentVariable('PROCESSOR_ARCHITEW6432', 'AMD64'); [Environment]::SetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'x86') }
if (Test-Fault 'log-unreadable') { $global:TmFake.Fs['c:\programdata\anydesk\connection_trace.txt'].Unreadable = $true }
if (Test-Fault 'many-procs') {
  for ($i = 1; $i -le 95; $i++) {
    $exe = 'C:\Program Files\Bulk Apps\app' + $i + '.exe'
    Add-FakeFile $exe @{ Sig = @{ Status = 'Valid'; Subject = 'CN=Bulk Apps Ltd'; Name = 'Bulk Apps Ltd' } }
    Add-FakeProcess @{ ProcessId = 20000 + $i; Name = 'app' + $i + '.exe'; ExecutablePath = $exe; SessionId = 1; CreationDate = '2026-12-19T08:00:00Z'; OwnerSid = $Sid }
  }
}
if (Test-Fault 'huge-procs') {
  for ($i = 1; $i -le 850; $i++) { Add-FakeProcess @{ ProcessId = 30000 + $i; Name = 'svchost.exe'; ExecutablePath = 'C:\Windows\System32\svchost.exe'; SessionId = 0; CreationDate = '2026-12-19T08:00:00Z'; OwnerSid = 'S-1-5-18' } }
}
if (Test-Fault 'many-files') {
  foreach ($d in @('\Downloads', '\Desktop', '\AppData\Local\Temp')) {
    for ($i = 1; $i -le 70; $i++) { Add-FakeFile ($Prof + $d + '\bulk' + $i + '.exe') @{ Created = '2026-12-11T10:00:00Z'; Modified = '2026-12-11T10:00:00Z' } }
  }
}
if (Test-Fault 'no-syncro-key') { Remove-FakeKeyTree 'HKLM\SOFTWARE\WOW6432Node\RepairTech'; Remove-FakeKeyTree 'HKLM\SOFTWARE\RepairTech' }
if (Test-Fault 'many-pf') {
  for ($i = 1; $i -le 1150; $i++) { Add-FakeFile ('C:\Windows\Prefetch\BULK' + $i + '.EXE-' + ('{0:X8}' -f $i) + '.pf') @{ Created = '2026-11-01T10:00:00Z'; Modified = '2026-11-02T10:00:00Z' } }
}

# ---------- A copy of the collector with one number changed ----------
# The stub Get-Content is already in place, so the real cmdlets are asked for by their full names.
$Copy = $null
$text = $null
foreach ($f in $global:TmFaults) {
  $m = [regex]::Match($f, '^budget:([a-z]+\.[a-z]+)=(-?\d+)$')
  $n = [regex]::Match($f, '^set:([A-Za-z]+)=(-?\d+)$')
  if (-not $m.Success -and -not $n.Success) { continue }
  if ($null -eq $text) { $text = Microsoft.PowerShell.Management\Get-Content -LiteralPath $Script -Raw }
  $before = $text
  if ($m.Success) { $text = [regex]::Replace($text, "(?m)^(  @\{ id = '" + [regex]::Escape($m.Groups[1].Value) + "';\s+budgetMs = )\d+", ('${1}' + $m.Groups[2].Value)) }
  else { $text = [regex]::Replace($text, '(?m)^(\$' + $n.Groups[1].Value + '\s+= )\d+', ('${1}' + $n.Groups[2].Value)) }
  if ($text -ceq $before) { throw ('The harness found nothing to change for ' + $f) }
}
if ($null -ne $text) {
  $Copy = Join-Path ([IO.Path]::GetTempPath()) ('tm-scam-' + [Guid]::NewGuid().ToString('N') + '.ps1')
  [IO.File]::WriteAllText($Copy, $text)
  $Script = $Copy
}

# ---------- Line coverage (a development aid) ----------
$global:TmHit = @{}
if ($env:TM_STUB_COVERAGE) {
  $total = @(Microsoft.PowerShell.Management\Get-Content -LiteralPath $Script).Count
  # Each breakpoint switches itself off the first time it is hit, or loops would crawl.
  $null = Set-PSBreakpoint -Script $Script -Line @(1..$total) -Action { $global:TmHit[$_.Line] = 1; $null = Disable-PSBreakpoint -Breakpoint $_ }
}

if ($env:TM_STUB_CLM -eq '1') { $ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage' }
& $Script
$code = $LASTEXITCODE
if ($env:TM_STUB_COVERAGE) {
  # A cmdlet, not a .NET call, so this also works after a Constrained Language run.
  $lines = @($global:TmHit.Keys | Sort-Object) -join ','
  Add-Content -LiteralPath $env:TM_STUB_COVERAGE -Value $lines
}
if ($Copy) { Microsoft.PowerShell.Management\Remove-Item -LiteralPath $Copy -Force -ErrorAction SilentlyContinue }
if ($null -eq $code) { $code = 0 }
exit $code
