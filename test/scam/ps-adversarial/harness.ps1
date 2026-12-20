# TM Toolset - Scam recovery: adversarial runs of the collectors.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <collector.ps1> -Family ps|ps-new
#        [-Fixture home-pc] [-Setup <name>]
#
# It builds the same fake Windows as the builders' own harnesses (their stubs
# and fixtures are dot-sourced unchanged from ..\ps and ..\ps-new), then
# dot-sources ONE file from .\setups that bends the fake PC into the shape a
# review finding describes, and runs the collector.
#
# The scan settings arrive the same way as in the app (TM_SCAM_INPUT).
#   TM_STUB_FAULTS   the builders' own fault names, passed through to their stubs
param(
  [Parameter(Mandatory = $true)][string]$Script,
  [Parameter(Mandatory = $true)][string]$Family,
  [string]$Fixture = 'home-pc',
  [string]$Setup = ''
)

$ErrorActionPreference = 'Stop'
if ($Family -cne 'ps' -and $Family -cne 'ps-new') { throw 'Family is ps or ps-new.' }
if ($Fixture -notmatch '^[a-z0-9-]+$') { throw 'Fixture names are lower-case letters, digits and hyphens.' }
if ($Setup -and $Setup -notmatch '^[a-z0-9-]+$') { throw 'Setup names are lower-case letters, digits and hyphens.' }

# What this PC's environment would say on Windows.
$envs = @{
  SystemRoot = 'C:\Windows'; windir = 'C:\Windows'; SystemDrive = 'C:'; ProgramData = 'C:\ProgramData'; ALLUSERSPROFILE = 'C:\ProgramData'
  ProgramFiles = 'C:\Program Files'; 'ProgramFiles(x86)' = 'C:\Program Files (x86)'; ProgramW6432 = 'C:\Program Files'
  PUBLIC = 'C:\Users\Public'; COMPUTERNAME = 'DESKTOP-7Q2K'; PROCESSOR_ARCHITECTURE = 'AMD64'; PROCESSOR_ARCHITEW6432 = $null
  ComSpec = 'C:\Windows\System32\cmd.exe'
}
foreach ($n in @($envs.Keys)) { [Environment]::SetEnvironmentVariable($n, $envs[$n]) }

$base = Join-Path (Split-Path -Parent $PSScriptRoot) $Family
. (Join-Path $base 'stubs.ps1')

# The account the fixture is built around: the one in the scan settings when
# they are sound, else a default.
$global:TmStubSid = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
$global:TmStubProfile = 'C:\Users\Sam Carter'
try {
  $given = $env:TM_SCAM_INPUT | ConvertFrom-Json
  if ("$($given.profileSid)" -cmatch '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*\z') { $global:TmStubSid = "$($given.profileSid)" }
  if ("$($given.profilePath)" -match '^[A-Za-z]:\\[^\x00-\x1f"<>|?*]+\z') { $global:TmStubProfile = "$($given.profilePath)".TrimEnd('\') }
} catch { }

if ($Family -ceq 'ps') { . (Join-Path (Join-Path $base 'fixtures') ($Fixture + '.ps1')) }
else { . (Join-Path $base ('fixture-' + $Fixture + '.ps1')) }

$Sid = $global:TmStubSid; $Prof = $global:TmStubProfile
if ($Setup) { . (Join-Path (Join-Path $PSScriptRoot 'setups') ($Setup + '.ps1')) }

& $Script
$code = $LASTEXITCODE
if ($null -eq $code) { $code = 0 }
exit $code
