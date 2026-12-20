# TM Toolset - Scam recovery: runs collect-new.ps1 against the fake Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <collect-new.ps1> [-Fixture home-pc]
#
# The scan settings arrive the same way as in the app (TM_SCAM_INPUT). Other
# environment variables steer the fakes:
#   TM_STUB_FAULTS   comma-separated faults (see stubs.ps1 and the list below)
#   TM_STUB_CLM      1 = run the collector in Constrained Language mode
#   TM_STUB_CALLS    1 = print the order in which file contents were read, as
#                    one "@@CALLS@@[...]" line on stderr after the run
#   TM_STUB_COVERAGE a file to append the script lines that ran to (coverage.js)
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

. (Join-Path $PSScriptRoot ('fixture-' + $Fixture + '.ps1'))

# ---------- Faults that change the fake PC itself ----------
$Sid = $global:TmStubSid; $Prof = $global:TmStubProfile
$Pca = 'C:\Windows\appcompat\pca'
function Set-FakeText { param([string]$Path, [string]$Text, [string]$As)
  $enc = [Text.Encoding]::GetEncoding(28591)
  if ($As -eq 'utf16') { $enc = [Text.Encoding]::Unicode }
  $global:TmFake.Fs[$Path.ToLowerInvariant()].Bytes = $enc.GetBytes($Text)
}
if (Test-Fault 'no-hive') { Remove-FakeKeyTree ('HKU\' + $Sid) }
if (Test-Fault 'no-profile-folder') { Remove-FakeTree $Prof }
if (Test-Fault 'wow64') { [Environment]::SetEnvironmentVariable('PROCESSOR_ARCHITEW6432', 'AMD64'); [Environment]::SetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'x86') }
if (Test-Fault 'no-uninstall') { Remove-FakeKeyTree 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall' }
if (Test-Fault 'no-services-key') { Remove-FakeKeyTree 'HKLM\SYSTEM\CurrentControlSet\Services' }
if (Test-Fault 'empty-system-log') { foreach ($e in @($global:TmFake.Events.ToArray())) { if ($e.Log -eq 'System') { $global:TmFake.Events.Remove($e) } } }
if (Test-Fault 'many-7045') {
  for ($i = 1; $i -le 12; $i++) { Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-16T10:00:00Z' @(('BulkSvc' + $i), ('C:\ProgramData\Bulk\svc' + $i + '.exe'), 'user mode service', 'demand start', 'LocalSystem') }
}
if (Test-Fault 'no-prefetch-folder') { Remove-FakeTree 'C:\Windows\Prefetch' }
if (Test-Fault 'no-prefetch-files') { foreach ($k in @($global:TmFake.Fs.Keys)) { if ($k -like 'c:\windows\prefetch\*') { $global:TmFake.Fs.Remove($k) } } }
if (Test-Fault 'prefetch-off') { Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' @{ EnablePrefetcher = 0 } }
if (Test-Fault 'sysmain-off') { Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\SysMain' @{ Start = 4 } }
if (Test-Fault 'prefetch-denied') { $global:TmFake.Fs['c:\windows\prefetch'].Deny = $true }
if (Test-Fault 'no-pca') { Remove-FakeTree $Pca }
if (Test-Fault 'old-windows') { Remove-FakeTree $Pca; Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '19045' } }
if (Test-Fault 'no-build-number') { Remove-FakeTree $Pca; $global:TmFake.Reg['hkey_local_machine\software\microsoft\windows nt\currentversion'].Values.Remove('CurrentBuildNumber') }
if (Test-Fault 'pca-garbage') {
  Set-FakeText ($Pca + '\PcaAppLaunchDic.txt') "not a record`r`nnor is this|nor this`r`n" 'ansi'
  Set-FakeText ($Pca + '\PcaGeneralDb0.txt') "one|two`r`n" 'utf16'
}
if (Test-Fault 'pca-locked') { $global:TmFake.Fs[($Pca + '\PcaGeneralDb0.txt').ToLowerInvariant()].Unreadable = $true }
if (Test-Fault 'pca-utf16-launch') {
  # The launch list as two-byte text with no byte-order mark (some write-ups say it is).
  Set-FakeText ($Pca + '\PcaAppLaunchDic.txt') ($Prof + "\Downloads\Supremo.exe|2026-12-10 14:01:45.120`r`n") 'utf16'
}
if (Test-Fault 'pca-many') {
  $sb = New-Object System.Text.StringBuilder
  for ($i = 1; $i -le 1100; $i++) { [void]$sb.Append('C:\Tools\bulk' + $i + '.exe|2026-12-15 10:00:' + ('{0:00}' -f ($i % 60)) + ".000`r`n") }
  Set-FakeText ($Pca + '\PcaAppLaunchDic.txt') $sb.ToString() 'ansi'
}
if (Test-Fault 'no-firewall-key') { Remove-FakeKeyTree 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules' }
if (Test-Fault 'deny-folder') { $global:TmFake.Fs[($Prof + '\AppData\Local\Locked').ToLowerInvariant()].Deny = $true }
if (Test-Fault 'many-files') {
  for ($i = 1; $i -le 430; $i++) { Add-FakeFile ($Prof + '\AppData\Roaming\Bulk\tool' + $i + '.exe') @{ Created = '2026-12-16T10:00:00Z'; Modified = '2026-12-16T10:00:00Z' } }
}
if (Test-Fault 'many-folders') {
  for ($i = 1; $i -le 60; $i++) { Add-FakeFile ($Prof + '\AppData\Roaming\Wide\d' + $i + '\x.exe') @{ Created = '2026-12-16T10:00:00Z'; Modified = '2026-12-16T10:00:00Z' } }
}
if (Test-Fault 'no-servicing-key') { Remove-FakeKeyTree 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing' }
if (Test-Fault 'clock-jump') {
  # The clock was three days out and something put it right (reason 1).
  Add-FakeEvent 'System' 'Microsoft-Windows-Kernel-General' 1 '2026-12-13T09:00:00Z' @(([DateTime]'2026-12-13T09:00:00Z'), ([DateTime]'2026-12-10T09:00:00Z'), [uint32]1)
}
if (Test-Fault 'clock-future') { Add-FakeEvent 'System' 'EventLog' 6013 ([DateTime]::UtcNow.AddDays(40)) @('x') }
if (Test-Fault 'parent-reused') {
  foreach ($p in @($global:TmFake.Processes.ToArray())) { if ($p.ProcessId -eq 4242) { $p.CreationDate = ([DateTime]'2026-12-19T11:00:00Z').ToLocalTime() } }
}

# ---------- Line coverage (a development aid: see coverage.js) ----------
$global:TmHit = @{}
if ($env:TM_STUB_COVERAGE) {
  # The stub Get-Content is already in place, so ask for the real cmdlet by its full name.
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
if ($env:TM_STUB_CALLS -eq '1' -and $env:TM_STUB_CLM -ne '1') {
  [Console]::Error.WriteLine('@@CALLS@@' + (ConvertTo-Json -InputObject @($global:TmCalls.ToArray()) -Compress))
}
if ($null -eq $code) { $code = 0 }
exit $code
