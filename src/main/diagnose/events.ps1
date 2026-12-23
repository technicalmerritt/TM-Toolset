# TM Toolset - Diagnose: recent-problems triage. Reads the System + Application
# event logs (last 7 days) and groups the nasties into plain-English categories.
# Read-only. ASCII-only; plain arrays.
#
# Output: { ok, days, total, cutOff, noiseCut, safeMode, categories: [...], sources: [...] }
#   cutOff: real problems may be missing (a limit was passed or a read failed).
#   noiseCut: only the Safe Mode errors were too many to count them all.
#   categories[].from[] names the source and event ID of the sample beside it.
#   sources[] is one row per log + provider + event ID (+ category), with the
#   newest message in full, up to 2000 characters.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
trap { try { [Console]::Out.WriteLine('{"ok":false,"error":"events-failed","categories":[]}') } catch { }; exit 0 }

# Keeps accents and other alphabets. Control characters and line breaks become one
# space; the invisible left-to-right marks Windows puts round dates are dropped.
function Clean { param($s)
  if ($null -eq $s) { return '' }
  return (("" + $s) -replace '[\u200E\u200F\u202A-\u202E\u2066-\u2069]', '' -replace '[\p{Cc}\s]+', ' ').Trim()
}
# Shortens without leaving half of a two-part character at the end.
function Cut { param([string]$s, [int]$n)
  if ($s.Length -le $n) { return $s }
  if ([char]::IsHighSurrogate($s[$n - 1])) { $n-- }
  return $s.Substring(0, $n)
}
# The values Windows filled into the message, as text.
function Get-Values { param($e)
  $v = @()
  try { foreach ($p in $e.Properties) { if ($p.Value -is [string] -or $p.Value -is [ValueType]) { $v += ('' + $p.Value) } } } catch { }
  return , $v
}

$since = (Get-Date).AddDays(-7)
$inv   = [Globalization.CultureInfo]::InvariantCulture

# ---- Is Windows in Safe Mode now? The Option key is only there in Safe Mode. ----
$safeMode = 'unknown'
try {
  $sb = 'HKLM:\SYSTEM\CurrentControlSet\Control\SafeBoot'
  if (Test-Path -LiteralPath $sb -ErrorAction Stop) {
    if (-not (Test-Path -LiteralPath ($sb + '\Option') -ErrorAction Stop)) { $safeMode = 'none' }
    else {
      $ov = (Get-ItemProperty -LiteralPath ($sb + '\Option') -ErrorAction Stop).OptionValue
      if ($ov -eq 1) { $safeMode = 'minimal' } elseif ($ov -eq 2) { $safeMode = 'network' }
    }
  }
} catch { }

# ---- Reading the logs ----
# One read. hit = there were more than Max. part = some events came back, but the
# log also gave an error, so others may be missing. "Nothing matched" is a good read.
# Get-WinEvent also reports an error for each event whose wording Windows cannot
# find, and still returns the event. Its error IDs do not tell the two apart, but
# the method that failed does (method names are the same in every language).
function Read-Log { param([hashtable]$Filter, [int]$Max)
  $r = @{ ok = $true; hit = $false; part = $false; events = @() }
  $bad = $null
  try { $r.events = @(Get-WinEvent @Filter -MaxEvents ($Max + 1) -ErrorAction SilentlyContinue -ErrorVariable bad) } catch { $r.ok = $false; return $r }
  foreach ($b in @($bad)) {
    if (-not $b -or ('' + $b.FullyQualifiedErrorId) -like 'NoMatchingEventsFound*' -or ('' + $b.Exception.StackTrace) -match 'FormatDescription') { continue }
    if ($r.events.Count) { $r.part = $true } else { $r.ok = $false }
  }
  if ($r.events.Count -gt $Max) { $r.hit = $true; $r.events = @($r.events[0..($Max - 1)]) }
  return $r
}
# Windows refuses a Select with more than about 20 conditions, so long lists are
# split over several. An event that matches two of them still comes back once.
function New-Query { param([string]$Log, [string[]]$Select, [string[]]$Suppress)
  $q = ''
  foreach ($x in $Select) { $q += '<Select Path="' + $Log + '">*[' + $x + ']</Select>' }
  foreach ($x in $Suppress) { if ($x) { $q += '<Suppress Path="' + $Log + '">*[' + $x + ']</Suppress>' } }
  return @{ FilterXml = [xml]('<QueryList><Query Id="0" Path="' + $Log + '">' + $q + '</Query></QueryList>') }
}
function Names { param([string[]]$n) return ('Provider[' + ((@($n) | ForEach-Object { "@Name='" + $_ + "'" }) -join ' or ') + ']') }

$when = "TimeCreated[@SystemTime&gt;='" + $since.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss', $inv) + ".000Z']"
$errs = '(Level=1 or Level=2) and ' + $when
# Error 1084 is Windows' own "This service cannot be started in Safe Mode".
$dcom = (Names 'Microsoft-Windows-DistributedCOM') + ' and EventID=10005'
$scm  = Names 'Service Control Manager'
$scmStart = $scm + ' and (EventID=7000 or EventID=7001)'
$safeNoise = @(("System[$dcom] and EventData[Data='1084']"), ("System[$scmStart] and EventData[Data='%%1084']"))
# 1068: "the dependency service failed to start". Safe Mode logs many of these too,
# but so does a real failure, so they are read apart and judged one by one below.
$depends = "System[$scm and EventID=7001] and EventData[Data='%%1068']"
$apart = $safeNoise + $depends

$seen = New-Object 'System.Collections.Generic.HashSet[string]'
$all  = New-Object System.Collections.ArrayList
# Reads overlap, so each event is taken once, by its number in the log.
function Add-Events { param([string]$log, $events)
  foreach ($e in $events) {
    $t = 0; try { $t = $e.TimeCreated.Ticks } catch { }
    $key = $log + ':' + $e.RecordId
    if ($null -eq $e.RecordId) { $key += $t.ToString() + ':' + $e.ProviderName + ':' + $e.Id + ':' + $e.Message }
    if (-not $seen.Add($key)) { continue }
    [void]$all.Add(@{ e = $e; log = $log; src = (Clean $e.ProviderName); id = [int]$e.Id; ticks = $t; safe = $false })
  }
}
$cutOff = $false
$noiseCut = $false

# System log: critical + error, with the Safe Mode noise and the 1068 errors left out
# by Windows itself, so hundreds of those can never use up the places meant for real
# faults.
$sys = Read-Log (New-Query 'System' @("System[$errs]") $apart) 500
if (-not $sys.ok) {
  # That kind of read was refused: take the newest 500 of everything instead.
  $sys = Read-Log @{ FilterHashtable = @{ LogName = 'System'; StartTime = $since; Level = 1, 2 } } 500
  if (-not $sys.ok) { [Console]::Out.WriteLine('{"ok":false,"error":"events-failed","categories":[]}'); exit 0 }
}
Add-Events 'System' $sys.events
if ($sys.part) { $cutOff = $true }
if ($sys.hit) {
  # Only a flood gets here. Read the kinds that matter most on their own, so the
  # flood cannot push them out either.
  $cutOff = $true
  $store = @('disk', 'Ntfs', 'Microsoft-Windows-Ntfs', 'atapi', 'storahci', 'stornvme', 'nvme', 'storvsc', 'UASPStor'),
           @('iaStor', 'iaStorA', 'iaStorAC', 'iaStorAV', 'iaStorAVC', 'iaStorB', 'iaStorE', 'iaStorF', 'iaStorS', 'iaStorV', 'iaStorVD'),
           @('amdsata', 'amd_sata', 'amdxata', 'amd_xata', 'nvstor', 'nvstor32', 'nvstor64')
  $kinds = @(
    @{ s = @(("System[$errs and ((" + (Names 'Microsoft-Windows-Kernel-Power') + ' and EventID=41) or EventID=6008)]')) },
    @{ s = @(("System[$errs and ((" + (Names 'Microsoft-Windows-WER-SystemErrorReporting', 'BugCheck') + ' and EventID=1001) or (' + (Names 'volmgr') + ' and EventID=161))]')) },
    @{ s = @(("System[$errs and " + (Names 'Microsoft-Windows-WHEA-Logger', 'WHEA-Logger') + ']')) },
    @{ s = @($store | ForEach-Object { "System[$errs and " + (Names $_) + ']' }) },
    @{ s = @("System[$errs and $scm]"); not = $apart }
  )
  foreach ($k in $kinds) { Add-Events 'System' (Read-Log (New-Query 'System' $k.s $k.not) 200).events }
}

# The errors left out above, each kind read on its own with its own limit. The service
# ones come at the start of Windows, so hundreds of newer DCOM errors must not push
# them out: the 1068 errors are traced back to them. Too many Safe Mode errors hide
# nothing real. Too many 1068 errors might.
foreach ($q in $apart) {
  $r = Read-Log (New-Query 'System' @($q -replace '^System\[', "System[$errs and ") @()) 1000
  if ($r.part -or -not $r.ok) { $cutOff = $true }
  if ($r.hit) { if ($q -eq $depends) { $cutOff = $true } else { $noiseCut = $true } }
  Add-Events 'System' $r.events
}

# Application log: crashes + hangs.
$app = Read-Log (New-Query 'Application' @("System[$errs and (EventID=1000 or EventID=1002 or " + (Names 'Application Error', 'Application Hang', '.NET Runtime', '.NET Runtime Optimization Service') + ')]') @()) 300
if (-not $app.ok) { $app = Read-Log @{ FilterHashtable = @{ LogName = 'Application'; StartTime = $since; Level = 1, 2 } } 300 }
if ($app.hit -or $app.part -or -not $app.ok) { $cutOff = $true }
Add-Events 'Application' $app.events

# ---- What is only Safe Mode noise? Decided by the error in the event, never by
# the source alone: any other DCOM or service error stays where it was. ----
$chain = @()
$blocked = @()
foreach ($x in $all) {
  if ($x.log -ne 'System') { continue }
  if ($x.id -eq 10005 -and $x.src -eq 'Microsoft-Windows-DistributedCOM') {
    $v = Get-Values $x.e
    if ($v.Count -and $v[0] -eq '1084') { $x.safe = $true }
  } elseif ($x.src -eq 'Service Control Manager' -and ($x.id -eq 7000 -or $x.id -eq 7001)) {
    $v = Get-Values $x.e
    if ($v.Count -lt 2) { continue }
    if ($v[-1] -eq '%%1084') { $x.safe = $true; $blocked += @{ x = $x; names = @($v[0..($v.Count - 2)]) } }
    # A 1068 is noise only if the service it needs was itself held back by
    # Safe Mode, in the same start of Windows.
    elseif ($x.id -eq 7001 -and $v[-1] -eq '%%1068' -and $v.Count -ge 3) { $chain += @{ x = $x; name = $v[0]; needs = $v[1] } }
  }
}
if ($chain.Count -and $blocked.Count) {
  $starts = Read-Log (New-Query 'System' @("System[$when and " + (Names 'Microsoft-Windows-Kernel-General') + ' and EventID=12]') @()) 200
  if ($starts.events.Count -and -not $starts.hit -and -not $starts.part) {
    $on = @($starts.events | ForEach-Object { $_.TimeCreated.Ticks })
    function Start-Of { param($t) $n = 0; foreach ($s in $on) { if ($s -le $t) { $n++ } }; return $n }
    $held = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($b in $blocked) { $n = Start-Of $b.x.ticks; foreach ($name in $b.names) { [void]$held.Add("$n|$name") } }
    foreach ($c in $chain) { $c.start = Start-Of $c.x.ticks }
    do {
      $more = $false
      foreach ($c in $chain) {
        if (-not $c.x.safe -and $held.Contains("$($c.start)|$($c.needs)")) { $c.x.safe = $true; [void]$held.Add("$($c.start)|$($c.name)"); $more = $true }
      }
    } while ($more)
  }
}

# ---- Grouping ----
$cat = [ordered]@{}
$source = [ordered]@{}
$MEAN = @{
  power    = 'Unexpected shutdowns / power loss - the PC lost power or was force powered-off. Causes: PSU, overheating, a crash, or just hard power-offs at the wall.'
  disk     = 'Disk / storage errors - the drive reported read/write or controller errors. Often a failing drive or a bad cable - check Drive Health.'
  whea     = 'Hardware errors (WHEA) - the CPU/memory/PCIe reported hardware errors. Often RAM, CPU or overheating.'
  bsod     = 'Blue screens (bugcheck) - Windows crashed. Open Crash Analysis for the decoded cause.'
  service  = 'Service failures - a Windows service crashed or would not start.'
  appcrash = 'Application crashes/hangs - a program stopped working.'
  other    = 'Other critical/error events worth a glance.'
  safemode = 'Normal in Safe Mode - Windows keeps most services switched off in Safe Mode and logs an error each time something asks for one. These are not faults.'
}
function AddEvt { param($k, $x)
  $e = $x.e
  if (-not $cat.Contains($k)) { $cat[$k] = [ordered]@{ key = $k; count = 0; latest = ''; samples = @(); from = @() } }
  # Use the indexer, NOT .count: on an ordered dictionary ".count" resolves to
  # the built-in .Count (number of keys = 4), not the stored tally.
  $cat[$k]['count'] = [int]$cat[$k]['count'] + 1
  $ts = ''
  try { $ts = $e.TimeCreated.ToString('yyyy-MM-dd HH:mm', $inv) } catch { }
  if (-not $cat[$k].latest) { $cat[$k].latest = $ts }

  $sk = $x.log + '|' + $x.src + '|' + $x.id + '|' + $k
  $new = -not $source.Contains($sk)
  $want = @($cat[$k].samples).Count -lt 3
  $m = ''
  if ($new -or $want) {
    $m = Clean $e.Message
    # Windows has no wording for a driver that has since been removed.
    if (-not $m) { $m = Clean ((Get-Values $e) -join ' ') }
  }
  if ($new) { $source[$sk] = [ordered]@{ log = $x.log; provider = $x.src; id = $x.id; count = 0; latest = $ts; category = $k; text = (Cut $m 2000) } }
  $source[$sk]['count'] = [int]$source[$sk]['count'] + 1
  if ($want) {
    $short = Cut $m 180; if ($short.Length -lt $m.Length) { $short += '...' }
    # The same words again say nothing new, so the three samples are different ones.
    $same = $false
    foreach ($s in $cat[$k].samples) { if ($s.EndsWith('  ' + $short, [StringComparison]::Ordinal)) { $same = $true } }
    if (-not $same) { $cat[$k].samples += ($ts + '  ' + $short); $cat[$k].from += ($x.src + ' ' + $x.id) }
  }
}

foreach ($x in @($all | Sort-Object { $_.ticks } -Descending)) {
  $id = $x.id; $src = $x.src
  if ($x.log -eq 'Application') {
    if ($id -in 1000, 1002 -or $src -match 'Application Error|Application Hang|.NET Runtime') { AddEvt 'appcrash' $x }
    continue
  }
  $k = 'other'
  if ($x.safe) { $k = 'safemode' }
  elseif ($id -eq 41 -and $src -match 'Kernel-Power') { $k = 'power' }
  elseif ($id -eq 6008) { $k = 'power' }
  # Event Viewer calls this source BugCheck; its real name is WER-SystemErrorReporting.
  elseif ($id -eq 1001 -and $src -match 'BugCheck|WER-SystemErrorReporting') { $k = 'bsod' }
  elseif ($src -match 'WHEA') { $k = 'whea' }
  # volmgr 161 = Windows crashed and could not write the dump: a crash, not a disk fault.
  elseif ($src -eq 'volmgr' -and $id -eq 161) { $k = 'bsod' }
  # Storage errors only from the storage drivers themselves (Windows' own and the
  # usual Intel, AMD and NVIDIA controller drivers, e.g. atapi 11 "controller error").
  # An ID such as 7 or 11 means something else from any other provider, and other
  # volmgr errors (46 = no crash dump could be set up) are not drive faults, so
  # those stay under 'other'.
  elseif ($src -match '^(Microsoft-Windows-)?(disk|Ntfs|atapi|storahci|stornvme|nvme|iaStor\w*|amd_?sata|amd_?xata|nvstor\w*|storvsc|UASPStor)$') { $k = 'disk' }
  elseif ($src -match 'Service Control Manager' -or ($id -in 7000, 7001, 7031, 7034)) { $k = 'service' }
  AddEvt $k $x
}

$cats = @()
foreach ($k in $cat.Keys) {
  $c = $cat[$k]
  $cats += [ordered]@{ key = $k; count = $c['count']; latest = $c['latest']; meaning = $MEAN[$k]; samples = @($c['samples']); from = @($c['from']) }
}
# Most first, with the Safe Mode group always last.
$cats = @($cats | Sort-Object { $_['key'] -eq 'safemode' }, { - $_['count'] })
$rows = @($source.Values | Sort-Object { $_['category'] -eq 'safemode' }, { - $_['count'] })
$total = 0; foreach ($c in $cats) { $total += $c['count'] }
[ordered]@{ ok = $true; days = 7; total = $total; cutOff = $cutOff; noiseCut = $noiseCut; safeMode = $safeMode; categories = $cats; sources = $rows } | ConvertTo-Json -Depth 6 -Compress
