# TM Toolset - Scam recovery: runs collect-settings.ps1 against the fake Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <collect-settings.ps1> [-Fixture clean-pc]
#
# The scan settings arrive the same way as in the app (TM_SCAM_INPUT). Other
# environment variables steer the fakes:
#   TM_STUB_FAULTS   comma-separated faults (see stubs.ps1 and the list below)
#   TM_STUB_CLM      1 = run the collector in Constrained Language mode
#   TM_STUB_CALLS    1 = print the native calls, as one "@@CALLS@@[...]" line on
#                    stderr after the run
param([Parameter(Mandatory = $true)][string]$Script, [string]$Fixture = 'clean-pc')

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

. (Join-Path $PSScriptRoot ('fixture-' + $Fixture + '.ps1'))
. (Join-Path $PSScriptRoot 'faults.ps1')

# ---------- Line coverage (a development aid: see coverage.js) ----------
$global:TmHit = @{}
if ($env:TM_STUB_COVERAGE) {
  # The stub Get-ChildItem and friends are in place, so ask for the real cmdlet by its full name.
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
  Microsoft.PowerShell.Management\Add-Content -LiteralPath $env:TM_STUB_COVERAGE -Value $lines
}
if ($env:TM_STUB_CALLS -eq '1' -and $env:TM_STUB_CLM -ne '1') {
  [Console]::Error.WriteLine('@@CALLS@@' + (ConvertTo-Json -InputObject @($global:TmCalls.ToArray()) -Compress))
}
if ($null -eq $code) { $code = 0 }
exit $code
