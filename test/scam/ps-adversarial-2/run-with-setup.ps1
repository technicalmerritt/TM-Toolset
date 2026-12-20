# TM Toolset - Scam recovery: second adversarial review of collect-settings.ps1
# and collect-accounts.ps1. TEST CODE, never shipped and never run by the app.
#
# This file is handed to the BUILDERS' OWN harness as its -Script:
#
#   pwsh -NoProfile -File ..\ps-settings\harness.ps1 -Script run-with-setup.ps1 [-Fixture clean-pc]
#   pwsh -NoProfile -File ..\ps-accounts\harness.ps1 -Script run-with-setup.ps1 [-Fixture scam-pc]
#
# So the fake Windows (their stubs, fixtures and faults) is built exactly as in
# their own tests, unchanged. This file then dot-sources ONE setup from
# .\setups that bends the fake PC into the shape a finding describes, and runs
# the real collector.
#
#   TM_ADV2_COLLECTOR  full path of the collector to run
#   TM_ADV2_SETUP      name of a file in .\setups (lower-case letters, digits, hyphens), or empty
#
# A setup may fill $global:Adv2Reads with the paths whose content was read;
# they are printed after the run as one "@@ADV2READS@@[...]" line on stderr.
$ErrorActionPreference = 'Stop'
$collector = "$env:TM_ADV2_COLLECTOR"
$setup = "$env:TM_ADV2_SETUP"
if (-not $collector) { throw 'TM_ADV2_COLLECTOR is not set.' }
if ($setup -and $setup -notmatch '^[a-z0-9-]+$') { throw 'Setup names are lower-case letters, digits and hyphens.' }

$Sid = $global:TmStubSid; $Prof = $global:TmStubProfile
$global:Adv2Reads = New-Object System.Collections.ArrayList
if ($setup) { . (Join-Path (Join-Path $PSScriptRoot 'setups') ($setup + '.ps1')) }

& $collector
$code = $LASTEXITCODE
[Console]::Error.WriteLine('@@ADV2READS@@' + (ConvertTo-Json -InputObject @($global:Adv2Reads.ToArray()) -Compress))
if ($null -eq $code) { $code = 0 }
exit $code
