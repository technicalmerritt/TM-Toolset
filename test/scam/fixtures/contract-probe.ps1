# TM Toolset - Scam recovery: contract probe. A TEST FIXTURE, not a collector.
# READ-ONLY. It proves two things about src/main/scam/schema.js end to end:
#   1. the scan settings arrive through the TM_SCAM_INPUT environment variable;
#   2. a result built the house way (ordered hashtables, ConvertTo-Json) passes
#      the validators, including a row with a one-item dates list.
# It answers as the 'quick' collector. In selftest mode every check is skipped;
# in scan mode quick.processes holds one row: this PowerShell process.

$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

$in = $null
try { $in = $env:TM_SCAM_INPUT | ConvertFrom-Json } catch { }
if (-not $in -or -not $in.profileSid) { [Console]::Error.WriteLine('@@FATAL@@No scan settings were passed.'); exit 1 }

# The chosen date arrives as a number so that no version of ConvertFrom-Json
# and no culture setting can change it.
$since = (New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)).AddMilliseconds([double]$in.sinceUnixMs)

# Dates leave as ISO 8601 UTC ending in Z, whatever the PC's time zone.
function Utc { param($d) if ($null -eq $d) { return $null }; return ([DateTime]$d).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'") }
function Step { param([int]$n, [int]$total, [string]$id) try { [Console]::Error.WriteLine('@@STEP@@' + $n + '/' + $total + ' ' + $id) } catch { } }
function Result { param([string]$id, [string]$status, $rows, [string]$why, [long]$ms)
  $e = $null; if ($why) { $e = $why }
  return [ordered]@{ id = $id; status = $status; rows = @($rows); coverageFrom = $null; ms = $ms; error = $e }
}

$isAdmin = $false
try { $isAdmin = [bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) } catch { $isAdmin = $false }
$osArch = "$env:PROCESSOR_ARCHITEW6432"; if (-not $osArch) { $osArch = "$env:PROCESSOR_ARCHITECTURE" }
$offset = $null
try { $offset = [int][TimeZoneInfo]::Local.GetUtcOffset((Get-Date)).TotalMinutes } catch { $offset = $null }

$out = [ordered]@{}
$out.schema           = 1
$out.collector        = 'quick'
$out.collectorVersion = '0.0.0-probe'
$out.generatedAtUtc   = Utc (Get-Date)
$out.input = [ordered]@{
  sinceUtc      = Utc $since
  profileSid    = "$($in.profileSid)"
  mode          = "$($in.mode)"
  toolNameGiven = [bool]("$($in.toolName)".Length -gt 0)
}
$out.host = [ordered]@{
  computerName     = $(if ($env:COMPUTERNAME) { "$env:COMPUTERNAME" } else { $null })
  isAdmin          = $isAdmin
  languageMode     = "$($ExecutionContext.SessionState.LanguageMode)"
  psVersion        = "$($PSVersionTable.PSVersion)"
  processArch      = $(if ($env:PROCESSOR_ARCHITECTURE) { "$env:PROCESSOR_ARCHITECTURE" } else { $null })
  osArch           = $(if ($osArch) { $osArch } else { $null })
  pointerSize      = [IntPtr]::Size
  osBuild          = $null
  lastBootUtc      = $null
  utcOffsetMinutes = $offset
}
# The probe looks at no profile: it echoes the folder it was given, to prove
# that a name with an accent survives the round trip.
$out.profile = [ordered]@{ sid = "$($in.profileSid)"; path = "$($in.profilePath)"; pathExists = $false; hiveLoaded = $false }

$ids = @('quick.online', 'quick.processes', 'quick.services')
$checks = @()
$n = 0
foreach ($id in $ids) {
  $n++
  Step $n $ids.Count $id
  $sw = [Diagnostics.Stopwatch]::StartNew()
  if ("$($in.mode)" -eq 'selftest') { $checks += Result $id 'skipped' @() 'selftest' 0; continue }
  # The probe looks at nothing but itself. The contract keeps 'not-applicable'
  # for a check whose source does not exist on this version of Windows, and
  # these two exist on every version, so the honest word here is 'failed'.
  if ($id -ne 'quick.processes') { $checks += Result $id 'failed' @() 'error: the probe only lists itself' 0; continue }
  try {
    $p = Get-Process -Id $PID
    $row = [ordered]@{
      pid = [int]$PID; name = "$($p.ProcessName)"; path = $(if ($p.Path) { "$($p.Path)" } else { $null })
      sessionId = $null; ownerSid = $null
      company = $null; product = $null; description = $null; originalFilename = $null; fileVersion = $null
      sigStatus = 'NotChecked'; signerName = $null; signerSubject = $null; isOsBinary = $null
      dates = @([ordered]@{ utc = (Utc $p.StartTime); source = 'process-start' })
    }
    $checks += Result $id 'ok' @($row) '' $sw.ElapsedMilliseconds
  } catch {
    $checks += Result $id 'failed' @() ('error: ' + $_.Exception.Message) $sw.ElapsedMilliseconds
  }
}
$out.checks = @($checks)

$out | ConvertTo-Json -Depth 8 -Compress
