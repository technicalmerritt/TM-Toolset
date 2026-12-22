# Repair Windows files: the engine test harness (PowerShell 7 on any OS).
# Loads every $script: line and every column-0 function of bootrepair.ps1 (the
# same approach as the Check this Windows suites), then the stubbed world and
# the case files. Each case adds { name, ok, info } to $script:TR; the list is
# printed as one JSON line at the end. Nothing here runs a real Windows tool,
# mounts anything or touches a real disk: the world replaces every wrapper.
param([string]$Engine, [string]$Work, [string[]]$Cases)
$ErrorActionPreference = 'Stop'
$src = Get-Content -LiteralPath $Engine -Raw
foreach ($m in [regex]::Matches($src, '(?m)^\$script:\w+ = .*$')) { Invoke-Expression $m.Value }
$fnCount = 0
foreach ($m in [regex]::Matches($src, '(?ms)^function ([\w-]+) \{.*?^\}')) { Invoke-Expression $m.Value; $fnCount++ }
$script:EngineSrc = $src
$script:TR = New-Object System.Collections.ArrayList
function T { param([string]$Name, $Cond, $Info) [void]$script:TR.Add([ordered]@{ name = $Name; ok = [bool]$Cond; info = ('' + $Info) }) }
function TT { param([string]$Name, [scriptblock]$Cond, [scriptblock]$Info)
  $ok = $false; $msg = ''
  try { $ok = [bool](& $Cond) } catch { $msg = 'threw: ' + $_ + ' @ ' + $_.InvocationInfo.ScriptLineNumber }
  if (-not $ok -and $Info -and -not $msg) { try { $msg = '' + (& $Info) } catch { } }
  T $Name $ok $msg }
T 'engine functions loaded' ($fnCount -ge 150) $fnCount
. (Join-Path $PSScriptRoot 'world.ps1')
foreach ($c in $Cases) { . (Join-Path $PSScriptRoot $c) }
$script:TR | ConvertTo-Json -Depth 4 -Compress
