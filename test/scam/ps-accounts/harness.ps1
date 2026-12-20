# TM Toolset - Scam recovery: runs collect-accounts.ps1 against the fake Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <collect-accounts.ps1> [-Fixture scam-pc]
#
# The scan settings arrive the same way as in the app (TM_SCAM_INPUT). Other
# environment variables steer the fakes:
#   TM_STUB_FAULTS   comma-separated faults (see stubs.ps1 and the list below)
#   TM_STUB_CLM      1 = run the collector in Constrained Language mode
#   TM_STUB_CALLS    1 = print every registry value whose data was read, as
#                    one "@@CALLS@@[...]" line on stderr after the run
#   TM_STUB_COVERAGE a file to append the script lines that ran to (coverage.js)
param([Parameter(Mandatory = $true)][string]$Script, [string]$Fixture = 'scam-pc')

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

$global:TmStubSid = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
$global:TmStubProfile = 'C:\Users\Sam Carter'
try {
  $given = $env:TM_SCAM_INPUT | ConvertFrom-Json
  if ("$($given.profileSid)" -cmatch '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*$') { $global:TmStubSid = "$($given.profileSid)" }
  if ("$($given.profilePath)" -match '^[A-Za-z]:\\[^"<>|?*]+$') { $global:TmStubProfile = "$($given.profilePath)".TrimEnd('\') }
} catch { }

. (Join-Path $PSScriptRoot 'fixture-base.ps1')
. (Join-Path $PSScriptRoot ('fixture-' + $Fixture + '.ps1'))

# ---------- Faults that change the fake PC itself ----------
$Sid = $global:TmStubSid; $Prof = $global:TmStubProfile
if (Test-Fault 'no-hive') { Remove-FakeKeyTree ('HKU\' + $Sid) }
if (Test-Fault 'no-profile-folder') { Remove-FakeTree $Prof }
if (Test-Fault 'security-cleared') {
  # Someone cleared the Security log on Saturday 12 December at 08:59 UTC:
  # everything older is gone and the log starts with the "cleared" event.
  $cut = [DateTime]'2026-12-12T08:59:00Z'
  foreach ($e in @($global:TmFake.Events.ToArray())) { if ($e.Log -eq 'Security' -and $e.TimeCreated.ToUniversalTime() -lt $cut) { $global:TmFake.Events.Remove($e) } }
  Add-FakeEvent 'Security' 'Microsoft-Windows-Eventlog' 1102 $cut ([ordered]@{ SubjectUserSid = 'S-1-5-21-1111111111-2222222222-3333333333-1003'; SubjectUserName = 'Support'; SubjectDomainName = 'DESKTOP-7Q2K' }) 'LogFileCleared'
  Add-FakeEvent 'System' 'Microsoft-Windows-Eventlog' 104 '2026-12-12T08:59:20Z' ([ordered]@{ SubjectUserName = 'Support'; SubjectDomainName = 'DESKTOP-7Q2K'; Channel = 'Application'; BackupPath = '' }) 'LogFileCleared'
}
if (Test-Fault 'security-empty') { foreach ($e in @($global:TmFake.Events.ToArray())) { if ($e.Log -eq 'Security') { $global:TmFake.Events.Remove($e) } } }
if (Test-Fault 'security-off') { $global:TmFake.Logs['Security'].Enabled = $false }
if (Test-Fault 'no-rdp-logs') {
  foreach ($l in @('Microsoft-Windows-TerminalServices-RemoteConnectionManager/Operational', 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational', 'Microsoft-Windows-RemoteDesktopServices-RdpCoreTS/Operational')) { $global:TmFake.Logs.Remove($l) }
}
if (Test-Fault 'auditpol-fail') { $global:TmFake.Auditpol.exit = 5; $global:TmFake.Auditpol.lines = @('Error 0x00000005 occurred:', 'Access is denied.') }
if (Test-Fault 'no-hosts') { Remove-FakeTree 'C:\Windows\System32\drivers\etc\hosts' }
if (Test-Fault 'hosts-locked') { $global:TmFake.Fs['c:\windows\system32\drivers\etc\hosts'].Unreadable = $true }
if (Test-Fault 'hosts-moved') {
  Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters' @{ DataBasePath = @{ kind = 'ExpandString'; data = '%SystemDrive%\ProgramData\svc' } }
  Add-FakeFile 'C:\ProgramData\svc\hosts' @{ Text = "203.0.113.9 login.bank.example`r`n"; Created = '2026-12-10T14:18:00Z'; Modified = '2026-12-10T14:18:00Z' }
}
if (Test-Fault 'many-hosts') {
  $sb = New-Object System.Text.StringBuilder
  for ($i = 1; $i -le 700; $i++) { [void]$sb.Append('0.0.0.0 ads' + $i + ".tracker.example`r`n") }
  [void]$sb.Append("203.0.113.9 www.bank.example`r`n")
  Add-FakeFile 'C:\Windows\System32\drivers\etc\hosts' @{ Text = $sb.ToString(); Created = '2019-12-07T09:12:00Z'; Modified = '2026-12-10T14:18:00Z' }
}
if (Test-Fault 'many-signins') {
  for ($i = 0; $i -lt 4100; $i++) {
    Add-FakeEvent 'Security' 'Microsoft-Windows-Security-Auditing' 4624 (([DateTime]'2026-12-15T00:00:00Z').AddSeconds($i)) ([ordered]@{ TargetUserSid = $Sid; TargetUserName = 'Sam Carter'; LogonType = '3'; IpAddress = '192.168.1.20'; WorkstationName = 'LAPTOP-NAS'; ProcessName = '-'; ElevatedToken = '%%1843' })
  }
}
if (Test-Fault 'bad-manifest') { $global:TmFake.Fs[($Prof + '\AppData\Local\Google\Chrome\User Data\Default\Extensions\ghbmnnjooekpmoecnnnilnnbdlolhkhi\1.92.1_0\manifest.json').ToLowerInvariant()].Bytes = [Text.Encoding]::UTF8.GetBytes('{ "name": "Docs", // a comment') }

# ---------- Line coverage (a development aid: see coverage.js) ----------
$global:TmHit = @{}
if ($env:TM_STUB_COVERAGE) {
  $total = @(Microsoft.PowerShell.Management\Get-Content -LiteralPath $Script).Count
  $null = Set-PSBreakpoint -Script $Script -Line @(1..$total) -Action { $global:TmHit[$_.Line] = 1; $null = Disable-PSBreakpoint -Breakpoint $_ }
}

if ($env:TM_STUB_CLM -eq '1') { $ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage' }
& $Script
$code = $LASTEXITCODE
if ($env:TM_STUB_COVERAGE) {
  $lines = @($global:TmHit.Keys | Sort-Object) -join ','
  Microsoft.PowerShell.Management\Add-Content -LiteralPath $env:TM_STUB_COVERAGE -Value $lines
}
if ($env:TM_STUB_CALLS -eq '1' -and $env:TM_STUB_CLM -ne '1') {
  [Console]::Error.WriteLine('@@CALLS@@' + (ConvertTo-Json -InputObject @($global:TmCalls.ToArray()) -Compress))
}
if ($null -eq $code) { $code = 0 }
exit $code
