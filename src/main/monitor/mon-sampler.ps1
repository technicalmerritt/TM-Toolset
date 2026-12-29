# TM Toolset header monitor: the small background reader. READ-ONLY.
# Windows PowerShell 5.1, ASCII only. One long-lived hidden process, started
# and stopped by src/main/monitor/reader.js. It changes nothing on the PC.
#
# Every tick (3 seconds) it writes one line to stdout:
#   @@SAMPLE@@{"net":{..},"disks":[..],"mem":{..},"irq":1.2,"self":{..},"procs":{..}}
# and once, a few seconds after it starts:
#   @@HW@@{"cores":4,"threads":8,"fitted":8589934592,"disks":[{"n":0,"k":"ssd"}],"signin":95}
# Its first line says whether the control pipe could be used:
#   @@HELLO@@{"v":1,"ctl":true}
#
# What it reads, and how:
#   - Network: adapter byte counts from .NET's NetworkInterface table. Only the
#     busiest adapter's two rates leave this script. No adapter name, no address.
#   - Disk busy, committed memory, page file, interrupt and DPC time: .NET
#     PerformanceCounter objects. .NET looks counters up by their English names
#     on every language of Windows (it reads the 009 name table itself), which
#     Get-Counter does not. No WMI in the loop: its cost would land in WmiPrvSE.
#   - Each counter is read by itself. One that is missing or broken gives null
#     for that reading and is tried again later. It never stops the reader.
#   - The program list (only while the panel is open): one read of the whole
#     Process counter set, added up by program name.
#   - What a program is: its file's own description. The path is used to read
#     that and to say "runs from Windows / Programs / ProgramData / a user
#     folder / somewhere else", then thrown away. It is never written out.
#     A group of processes is described by its busiest member, so one busy
#     look-alike cannot hide behind the real ones that share its name.
#   - WMI is asked three small things only (cores, memory fitted, SSD or hard
#     disk), plus a program's path or service name when .NET cannot give it.
#     Each question has a 5 second limit, and after two slow answers WMI is
#     left alone for the rest of this reader's life.
#
# Never read: window titles, command lines, account names, volume labels, the
# PC's name. Process ids are used inside this script only and are never written.
#
# Control: main sends "procs 1|0", "pause 1|0" and "own <ids>" down a named pipe
# (not stdin: Windows PowerShell reads a redirected stdin itself). The reader
# first writes the one-off word main put in its environment (TM_MON_TOKEN), so
# main knows the connection is its own reader and not another program that
# found the pipe. When the pipe closes, or the app's process has gone, the
# reader ends by itself.
param(
  [int]$IntervalMs = 3000,
  [int]$ParentPid = 0,
  [string]$Pipe = '',
  [string]$OwnPids = '',
  [int]$Top = 14,
  [switch]$Procs,
  [switch]$NoHardware,
  [switch]$NoWmi,         # an earlier reader stuck: leave WMI alone
  [switch]$LoadOnly,      # tests: define the functions, then stop
  [switch]$TestSource,    # tests: made-up readings in place of Windows counters
  [int]$MaxTicks = 0      # tests: stop after this many ticks
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
if ($IntervalMs -lt 2000 -and -not $TestSource) { $IntervalMs = 2000 }
$script:Inv = [System.Globalization.CultureInfo]::InvariantCulture

# ---------------------------------------------------------------------------
# Pure helpers (no Windows needed; tested with PowerShell 7)
# ---------------------------------------------------------------------------

# A JSON string in plain ASCII: anything else is written as \uXXXX, so the
# console's code page can never garble a program's name.
function ConvertTo-JsonText { param([string]$Text)
  if ($null -eq $Text) { return '""' }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $Text.ToCharArray()) {
    $code = [int]$ch
    if ($code -eq 34) { [void]$sb.Append('\"') }
    elseif ($code -eq 92) { [void]$sb.Append('\\') }
    elseif ($code -lt 32 -or $code -gt 126) { [void]$sb.Append('\u' + $code.ToString('x4')) }
    else { [void]$sb.Append($ch) }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

# A JSON number with a full stop for the decimal point on every language of
# Windows, or null.
function ConvertTo-JsonNum { param($Value, [int]$Digits = 0)
  if ($null -eq $Value) { return 'null' }
  $d = 0.0
  try { $d = [double]$Value } catch { return 'null' }
  if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return 'null' }
  return ([math]::Round($d, $Digits)).ToString($script:Inv)
}

# One line of text: control characters out, spaces closed up, cut to $Max.
function Get-ShortText { param([string]$Text, [int]$Max = 60)
  if (-not $Text) { return '' }
  $s = ($Text -replace '[\x00-\x1F\x7F]', ' ') -replace '\s+', ' '
  $s = $s.Trim()
  if ($s.Length -gt $Max) { $s = $s.Substring(0, $Max).Trim() }
  return $s
}

# Where a program runs from. The answer is one of five words; the path itself
# goes no further than this function's caller.
function Get-WhereClass { param([string]$Path, [string]$WinDir)
  if (-not $Path) { return '' }
  $x = $Path.ToLower().Replace('/', '\')
  if ($x.StartsWith('\\?\')) { $x = $x.Substring(4) }
  $w = ''
  if ($WinDir) { $w = $WinDir.ToLower().Replace('/', '\').TrimEnd('\') }
  if ($w -and $x.StartsWith($w + '\')) { return 'windows' }
  if ($x -match '^[a-z]:\\program files( \(x86\))?\\') { return 'programs' }
  if ($x -match '^[a-z]:\\programdata\\') { return 'programdata' }
  if ($x -match '^[a-z]:\\users\\') { return 'user' }
  return 'other'
}

# The file name at the end of a path (works for \ and /).
function Get-LeafName { param([string]$Path)
  if (-not $Path) { return '' }
  return @($Path -split '[\\/]')[-1]
}

# "0 C: D:" (a PhysicalDisk counter instance) -> disk number and drive letters.
# Letters only: never a volume label.
function Split-DiskInstance { param([string]$Name)
  $n = -1
  if ($Name -match '^\s*(\d+)') { $n = [int]$Matches[1] }
  $letters = @([regex]::Matches($Name, '(?<![A-Za-z])[A-Za-z]:') | ForEach-Object { $_.Value.ToUpper() })
  return @{ n = $n; l = $letters }
}

# The busiest adapter's rates in bytes a second, from two readings of the
# adapters' byte counts ($Prev and $Cur: key -> @(received, sent)). Not the sum:
# a virtual switch or VPN adapter carries the same bytes as the real one.
function Get-NetBusiest { param($Prev, $Cur, [double]$Seconds)
  if (-not $Prev -or -not $Cur -or $Seconds -le 0.2) { return $null }
  $best = $null
  $count = 0
  foreach ($id in @($Cur.Keys)) {
    if (-not $Prev.ContainsKey($id)) { continue }
    $rx = ([double]$Cur[$id][0] - [double]$Prev[$id][0]) / $Seconds
    $tx = ([double]$Cur[$id][1] - [double]$Prev[$id][1]) / $Seconds
    if ($rx -lt 0) { $rx = 0 }      # a count that started again
    if ($tx -lt 0) { $tx = 0 }
    $count++
    if ($null -eq $best -or ($rx + $tx) -gt ($best.rx + $best.tx)) { $best = @{ rx = $rx; tx = $tx } }
  }
  if ($null -eq $best) { return $null }
  $best.n = $count
  return $best
}

# One control line from main. Returns $true when it changed something.
function Set-CtlState { param([string]$Line, $State)
  if (-not $Line) { return $false }
  $t = $Line.Trim()
  if ($t -cmatch '^procs ([01])$') {
    $on = ($Matches[1] -eq '1')
    if ($State.procs -ne $on) { $State.procs = $on; $State.primed = $false; return $true }
    return $false
  }
  if ($t -cmatch '^pause ([01])$') {
    $on = ($Matches[1] -eq '1')
    if ($State.paused -ne $on) { $State.paused = $on; $State.primed = $false; return $true }
    return $false
  }
  if ($t -cmatch '^own ?([0-9,]*)$') {
    $set = @{}
    foreach ($p in @($Matches[1] -split ',')) {
      if ($p -match '^\d{1,10}$') { $set[[int64]$p] = $true }
    }
    $set[[int64]$PID] = $true      # this reader is part of TM Toolset too
    $State.own = $set
    return $false
  }
  return $false
}

# Adds the processes up by program name.
#   $Rows: one array per process: name, id, CPU time (100 ns), its time stamp
#          (100 ns), private working set, private bytes, working set (bytes).
#   $Last: id -> @(CPU time, time stamp) from the tick before, or $null.
#   $Own:  ids of TM Toolset's own processes (added up apart, as "own").
# Paired by process id, not by name: names such as chrome#3 move to another
# process when one closes. A CPU time that went down means the id was reused.
# Each group remembers its busiest member (topId: most processor, then most
# memory): that is the one whose file is looked up.
function Group-ProcRows { param($Rows, $Last, [int]$Logical, $Own)
  if ($Logical -lt 1) { $Logical = 1 }
  $cur = @{}
  $groups = @{}
  $ownG = @{ c = 0; cpu = 0.0; ws = 0.0; cm = 0.0 }
  $totC = 0
  $totCpu = 0.0
  foreach ($r in $Rows) {
    $name = [string]$r[0]
    $id = [int64]$r[1]
    $c = [double]$r[2]
    $ts = [double]$r[3]
    if (-not $name) { continue }
    $cur[$id] = @($c, $ts)
    $pct = 0.0
    if ($Last -and $Last.ContainsKey($id)) {
      $p = $Last[$id]
      $dt = $ts - [double]$p[1]
      if ($dt -gt 0 -and $c -ge [double]$p[0]) { $pct = ($c - [double]$p[0]) / $dt * 100 / $Logical }
    }
    if ($pct -gt 100) { $pct = 100 }
    $key = $name.ToLower()
    $isComp = ($key -eq 'memory compression')
    $mem = [double]$r[4]
    if ($isComp -or $mem -lt 0) { $mem = [double]$r[6] }    # no private figure: the working set
    if ($mem -lt 0) { $mem = 0 }
    $commit = [double]$r[5]
    if ($commit -lt 0) { $commit = 0 }
    $totC++
    $totCpu += $pct
    if ($Own -and $Own.ContainsKey($id)) {
      $ownG.c++; $ownG.cpu += $pct; $ownG.ws += $mem; $ownG.cm += $commit
      continue
    }
    if (-not $groups.ContainsKey($key)) {
      $groups[$key] = @{ n = $name; c = 0; cpu = 0.0; ws = 0.0; cm = 0.0; top = 0.0; topId = $id; topCpu = -1.0; topMem = -1.0; k = 'p'; busy = (New-Object System.Collections.ArrayList) }
    }
    $g = $groups[$key]
    $g.c++; $g.cpu += $pct; $g.ws += $mem; $g.cm += $commit
    if ($pct -gt $g.topCpu -or ($pct -eq $g.topCpu -and $mem -gt $g.topMem)) { $g.topId = $id; $g.topCpu = $pct; $g.topMem = $mem }
    if ($commit -gt $g.top) { $g.top = $commit }
    if ($key -eq 'system' -and $id -eq 4) { $g.k = 's' }
    if ($isComp) { $g.k = 'c' }
    if ($key -eq 'svchost') { [void]$g.busy.Add(@($id, $pct, $mem)) }
  }
  if ($totCpu -gt 100) { $totCpu = 100 }
  return @{ groups = $groups; own = $ownG; totC = $totC; totCpu = $totCpu; cur = $cur }
}

# The programs worth sending: the top few by processor, by memory in use and by
# memory asked for, plus System and Memory Compression when they are there.
function Select-TopGroups { param($Groups, [int]$Count)
  $all = @($Groups.Values)
  $pick = @{}
  foreach ($g in @($all | Sort-Object { $_.cpu } -Descending | Select-Object -First $Count)) { $pick[$g.n.ToLower()] = $g }
  foreach ($g in @($all | Sort-Object { $_.ws } -Descending | Select-Object -First $Count)) { $pick[$g.n.ToLower()] = $g }
  foreach ($g in @($all | Sort-Object { $_.cm } -Descending | Select-Object -First $Count)) { $pick[$g.n.ToLower()] = $g }
  foreach ($k in @('system', 'memory compression')) { if ($Groups.ContainsKey($k)) { $pick[$k] = $Groups[$k] } }
  return @($pick.Values)
}

# The ids of a group's two busiest processes (by processor, then by memory).
function Get-BusiestIds { param($Group)
  $rows = @($Group.busy | Sort-Object @{ Expression = { $_[1] }; Descending = $true }, @{ Expression = { $_[2] }; Descending = $true } | Select-Object -First 2)
  return @($rows | ForEach-Object { [int64]$_[0] })
}

# The services behind Service Host's two busiest processes. $Names holds one
# name for each of those processes, busiest first ('' when it runs no service).
# When the busiest runs none it may not be Service Host at all, so nothing is
# said: the next one's "Windows Update" must not be taken as the reason.
function Select-Services { param($Names)
  $list = @($Names)
  if ($list.Count -lt 1 -or -not $list[0]) { return @() }
  return @($list | Where-Object { $_ })
}

# What is known about a group's busiest member, or $null to look it up.
# $Cache: "name|id" -> @{ x; d; w }. $Tries: the same key -> failed lookups so far.
# A lookup that found no file is tried again on later ticks, three times in all,
# before the empty answer is kept: the process may have closed mid-read.
function Get-CachedFriendly { param($Cache, [string]$Key, [int64]$TopId)
  $ck = $Key + '|' + $TopId
  if ($Cache.ContainsKey($ck)) { return $Cache[$ck] }
  return $null
}
function Set-CachedFriendly { param($Cache, $Tries, [string]$Key, [int64]$TopId, $Found)
  $ck = $Key + '|' + $TopId
  if ($Found -and $Found.x) { $Cache[$ck] = $Found; [void]$Tries.Remove($ck); return $true }
  $n = 1
  if ($Tries.ContainsKey($ck)) { $n = [int]$Tries[$ck] + 1 }
  $Tries[$ck] = $n
  if ($n -ge 3) { $Cache[$ck] = @{ x = ''; d = ''; w = '' }; [void]$Tries.Remove($ck); return $true }
  return $false
}

# For each group in the list: what its busiest member is, and the services
# behind Service Host. At most $Budget files are looked up a tick; after that a
# member is remembered. A group whose busiest member has not been looked up yet
# keeps the name it had, but is given no folder for this tick: main then does
# not treat it as the real thing. $Last: name -> the last answer for that name.
function Get-GroupFacts { param($Picked, $Cache, $Tries, $Last, [int]$Budget = 8)
  $looked = 0
  $services = @()
  $now = @{}
  foreach ($grp in @($Picked | Sort-Object { $_.ws + $_.cm } -Descending)) {     # the biggest first
    $key = $grp.n.ToLower()
    if ($grp.k -eq 'p') {
      $f = Get-CachedFriendly $Cache $key $grp.topId
      if ($null -eq $f -and $looked -lt $Budget) {
        $looked++
        $found = $null
        try { $found = Get-Friendly $grp.topId } catch { $found = $null }
        [void](Set-CachedFriendly $Cache $Tries $key $grp.topId $found)
        if ($found) { $f = $found } else { $f = @{ x = ''; d = ''; w = '' } }
      }
      if ($f) {
        if ($f.x) { $Last[$key] = $f }
        $now[$key] = $f
      } elseif ($Last.ContainsKey($key)) {
        $now[$key] = @{ x = $Last[$key].x; d = $Last[$key].d; w = '' }
      }
    }
    if ($key -eq 'svchost') {
      $names = @()
      foreach ($id in (Get-BusiestIds $grp)) { $n = ''; try { $n = [string](Get-ServiceName $id) } catch { $n = '' }; $names += $n }
      $services = @(Select-Services $names)
    }
  }
  return @{ now = $now; services = $services }
}

# The "procs" part of a sample. $Friendly: name (lower case) -> @{ x; d; w },
# for this tick's busiest member of each group. No process id and no path is written.
function ConvertTo-ProcsJson { param($Grouped, $Picked, $Friendly, $Services)
  $mb = 1048576.0
  $parts = New-Object System.Collections.ArrayList
  foreach ($g in @($Picked | Sort-Object { $_.cm } -Descending)) {
    $key = $g.n.ToLower()
    $f = $null
    if ($Friendly -and $Friendly.ContainsKey($key)) { $f = $Friendly[$key] }
    $x = ''; $d = ''; $w = ''
    if ($f) { $x = [string]$f.x; $d = [string]$f.d; $w = [string]$f.w }
    $s = '{"n":' + (ConvertTo-JsonText (Get-ShortText $g.n 64))
    if ($x) { $s += ',"x":' + (ConvertTo-JsonText (Get-ShortText (Get-LeafName $x) 64)) }
    $s += ',"c":' + (ConvertTo-JsonNum $g.c) + ',"cpu":' + (ConvertTo-JsonNum $g.cpu 1)
    $s += ',"ws":' + (ConvertTo-JsonNum ($g.ws / $mb)) + ',"cm":' + (ConvertTo-JsonNum ($g.cm / $mb)) + ',"top":' + (ConvertTo-JsonNum ($g.top / $mb))
    if ($d) { $s += ',"d":' + (ConvertTo-JsonText (Get-ShortText $d 60)) }
    if ($w) { $s += ',"w":' + (ConvertTo-JsonText $w) }
    $s += ',"k":"' + $g.k + '"}'
    [void]$parts.Add($s)
  }
  $o = $Grouped.own
  $out = '{"rows":[' + ($parts -join ',') + ']'
  $out += ',"tot":{"c":' + (ConvertTo-JsonNum $Grouped.totC) + ',"cpu":' + (ConvertTo-JsonNum $Grouped.totCpu 1) + '}'
  $out += ',"own":{"c":' + (ConvertTo-JsonNum $o.c) + ',"cpu":' + (ConvertTo-JsonNum $o.cpu 1) + ',"ws":' + (ConvertTo-JsonNum ($o.ws / $mb)) + ',"cm":' + (ConvertTo-JsonNum ($o.cm / $mb)) + '}'
  $svc = @($Services | Where-Object { $_ -match '^[A-Za-z0-9_.$-]{1,60}$' } | Select-Object -First 2 | ForEach-Object { ConvertTo-JsonText $_ })
  $out += ',"svc":[' + ($svc -join ',') + ']}'
  return $out
}

# One @@SAMPLE@@ line (without the marker).
function ConvertTo-SampleJson { param($Net, $Disks, $Mem, $Irq, $Self, [string]$ProcsJson)
  $s = '{"net":'
  if ($Net) { $s += '{"rx":' + (ConvertTo-JsonNum $Net.rx) + ',"tx":' + (ConvertTo-JsonNum $Net.tx) + ',"n":' + (ConvertTo-JsonNum $Net.n) + '}' } else { $s += 'null' }
  $dl = New-Object System.Collections.ArrayList
  foreach ($d in @($Disks)) {
    if (-not $d) { continue }
    $letters = @($d.l | Where-Object { $_ -match '^[A-Za-z]:$' } | ForEach-Object { ConvertTo-JsonText $_ })
    [void]$dl.Add('{"n":' + (ConvertTo-JsonNum $d.n) + ',"l":[' + ($letters -join ',') + '],"a":' + (ConvertTo-JsonNum $d.a 1) + '}')
  }
  $s += ',"disks":[' + ($dl -join ',') + ']'
  $s += ',"mem":{"cp":' + (ConvertTo-JsonNum $Mem.cp 1) + ',"pf":' + (ConvertTo-JsonNum $Mem.pf 1) + ',"cb":' + (ConvertTo-JsonNum $Mem.cb) + ',"cl":' + (ConvertTo-JsonNum $Mem.cl) + '}'
  $s += ',"irq":' + (ConvertTo-JsonNum $Irq 1)
  $s += ',"self":{"cpu":' + (ConvertTo-JsonNum $Self.cpu) + ',"ws":' + (ConvertTo-JsonNum $Self.ws) + '}'
  if ($ProcsJson) { $s += ',"procs":' + $ProcsJson }
  return $s + '}'
}

function ConvertTo-HardwareJson { param($Hw)
  $dl = New-Object System.Collections.ArrayList
  foreach ($d in @($Hw.disks)) {
    if (-not $d) { continue }
    [void]$dl.Add('{"n":' + (ConvertTo-JsonNum $d.n) + ',"k":' + (ConvertTo-JsonText ([string]$d.k)) + '}')
  }
  return '{"cores":' + (ConvertTo-JsonNum $Hw.cores) + ',"threads":' + (ConvertTo-JsonNum $Hw.threads) + ',"fitted":' + (ConvertTo-JsonNum $Hw.fitted) + ',"disks":[' + ($dl -join ',') + '],"signin":' + (ConvertTo-JsonNum $Hw.signin) + '}'
}

# Seconds since the oldest of the signed-in person's own programs started: how
# long ago someone signed in. $Rows: one array per process in this session:
# name (lower case, no ".exe"), start time. Windows' own parts of a session
# start before anyone signs in, so they are left out.
function Get-SignInSeconds { param($Rows, [DateTime]$Now)
  $skip = @('winlogon', 'csrss', 'dwm', 'fontdrvhost', 'logonui', 'wininit', 'smss', 'services', 'lsass', 'svchost', 'idle', 'system')
  $first = $null
  foreach ($r in @($Rows)) {
    if (-not $r -or $skip -contains [string]$r[0]) { continue }
    $t = $r[1]
    if ($t -isnot [DateTime] -or $t -gt $Now) { continue }
    if ($null -eq $first -or $t -lt $first) { $first = $t }
  }
  if ($null -eq $first) { return $null }
  return [math]::Floor(($Now - $first).TotalSeconds)
}

# One WMI question with a 5 second limit. After two slow answers WMI is not
# asked again by this reader: on a PC whose WMI hangs, every question would
# otherwise hold the readings up. Returns a list (empty when nothing came back).
$script:cimSlow = 0
if ($NoWmi) { $script:cimSlow = 2 }
$script:cimSlowMs = 4000
function Get-CimRows { param([string]$Class, [string[]]$Property, [string]$Filter = '', [string]$Namespace = '')
  if ($script:cimSlow -ge 2) { return @() }
  $rows = @()
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $a = @{ ClassName = $Class; Property = $Property; OperationTimeoutSec = 5; ErrorAction = 'Stop' }
    if ($Filter) { $a.Filter = $Filter }
    if ($Namespace) { $a.Namespace = $Namespace }
    $rows = @(Get-CimInstance @a)
  } catch { $rows = @() }
  if ($sw.ElapsedMilliseconds -ge $script:cimSlowMs) { $script:cimSlow++ }
  return $rows
}

# ---------------------------------------------------------------------------
# Readers (Windows). Each one fails soft: null for what it could not read.
# ---------------------------------------------------------------------------

# A performance counter that is made when first read and made again after a failure.
function New-Slot { param([string]$Cat, [string]$Name, [string]$Inst, [bool]$Rate)
  return @{ cat = $Cat; name = $Name; inst = $Inst; rate = $Rate; ctr = $null; fails = 0; skip = 0 }
}
function Read-Slot { param($Slot)
  if ($Slot.skip -gt 0) { $Slot.skip--; return $null }
  try {
    if (-not $Slot.ctr) {
      $Slot.ctr = New-Object System.Diagnostics.PerformanceCounter($Slot.cat, $Slot.name, $Slot.inst, $true)
      $first = [double]$Slot.ctr.NextValue()
      if ($Slot.rate) { return $null }      # the first reading of a rate is always 0
      return $first
    }
    $v = [double]$Slot.ctr.NextValue()
    $Slot.fails = 0
    return $v
  } catch {
    try { if ($Slot.ctr) { $Slot.ctr.Dispose() } } catch { }
    $Slot.ctr = $null
    $Slot.fails++
    $Slot.skip = [math]::Min(100, $Slot.fails * 10)     # try again later, not every tick
    return $null
  }
}

function Get-RawNet {
  $cur = @{}
  try {
    foreach ($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
      try {
        if ("$($n.OperationalStatus)" -ne 'Up') { continue }
        $t = "$($n.NetworkInterfaceType)"
        if ($t -eq 'Loopback' -or $t -eq 'Tunnel') { continue }
        $s = $n.GetIPv4Statistics()     # the adapter's totals for all traffic, despite the name
        $cur[[string]$n.Id] = @([double]$s.BytesReceived, [double]$s.BytesSent)
      } catch { }
    }
  } catch { return $null }
  return $cur
}

$script:diskSlots = @{}
$script:diskSeen = 0
function Get-RawDisks {
  $out = @()
  $script:diskSeen++
  if ($script:diskSeen % 10 -eq 1) {     # look for new or removed drives every 10 ticks
    try {
      $names = @((New-Object System.Diagnostics.PerformanceCounterCategory 'PhysicalDisk').GetInstanceNames() | Where-Object { $_ -ne '_Total' })
      foreach ($k in @($script:diskSlots.Keys)) {
        if ($names -notcontains $k) {
          try { if ($script:diskSlots[$k].ctr) { $script:diskSlots[$k].ctr.Dispose() } } catch { }
          $script:diskSlots.Remove($k)
        }
      }
      foreach ($nm in $names) {
        if (-not $script:diskSlots.ContainsKey($nm)) { $script:diskSlots[$nm] = New-Slot 'PhysicalDisk' '% Idle Time' $nm $true }
      }
    } catch { }
  }
  foreach ($nm in @($script:diskSlots.Keys)) {
    $idle = Read-Slot $script:diskSlots[$nm]
    if ($null -eq $idle) { continue }
    $act = [math]::Min(100, [math]::Max(0, 100 - $idle))
    $parts = Split-DiskInstance $nm
    if ($parts.n -lt 0) { continue }
    $out += @{ n = $parts.n; l = $parts.l; a = $act }
  }
  return $out
}

$script:memSlots = $null
function Get-RawMem {
  if (-not $script:memSlots) {
    $script:memSlots = @{
      cp = (New-Slot 'Memory' '% Committed Bytes In Use' '' $false)
      pf = (New-Slot 'Paging File' '% Usage' '_Total' $false)
      cb = (New-Slot 'Memory' 'Committed Bytes' '' $false)
      cl = (New-Slot 'Memory' 'Commit Limit' '' $false)
    }
  }
  return @{ cp = (Read-Slot $script:memSlots.cp); pf = (Read-Slot $script:memSlots.pf); cb = (Read-Slot $script:memSlots.cb); cl = (Read-Slot $script:memSlots.cl) }
}

$script:irqSlots = $null
function Get-RawIrq {
  if (-not $script:irqSlots) {
    $script:irqSlots = @((New-Slot 'Processor' '% Interrupt Time' '_Total' $true), (New-Slot 'Processor' '% DPC Time' '_Total' $true))
  }
  $a = Read-Slot $script:irqSlots[0]
  $b = Read-Slot $script:irqSlots[1]
  if ($null -eq $a -and $null -eq $b) { return $null }
  $sum = 0.0
  if ($null -ne $a) { $sum += $a }
  if ($null -ne $b) { $sum += $b }
  return [math]::Min(100, [math]::Max(0, $sum))
}

function Get-RawSelf {
  try {
    $me = [System.Diagnostics.Process]::GetCurrentProcess()
    $me.Refresh()
    return @{ cpu = $me.TotalProcessorTime.TotalMilliseconds; ws = ($me.WorkingSet64 / 1MB) }
  } catch { return @{ cpu = $null; ws = $null } }
}

# One read of the whole Process counter set. A figure that Windows does not
# give is -1 for that process.
$script:procCat = $null
function Get-RawProcRows {
  $rows = New-Object System.Collections.ArrayList
  if (-not $script:procCat) { $script:procCat = New-Object System.Diagnostics.PerformanceCounterCategory 'Process' }
  $d = $script:procCat.ReadCategory()
  $ids = $d['ID Process']
  $cpu = $d['% Processor Time']
  $wsp = $d['Working Set - Private']
  $pb = $d['Private Bytes']
  $ws = $d['Working Set']
  if (-not $ids -or -not $cpu) { return ,$rows }
  foreach ($key in @($ids.Keys)) {
    try {
      # .NET keys this table in lower case; the entry itself keeps the name as Windows writes it.
      $name = [string]$ids[$key].InstanceName
      if (-not $name) { $name = "$key" }
      $name = $name -replace '#\d+$', ''
      if ($name -eq '_Total' -or $name -eq 'Idle') { continue }
      $c = $cpu[$key]
      $v4 = -1.0; $v5 = -1.0; $v6 = -1.0
      if ($wsp) { try { $v4 = [double]$wsp[$key].RawValue } catch { } }
      if ($pb) { try { $v5 = [double]$pb[$key].RawValue } catch { } }
      if ($ws) { try { $v6 = [double]$ws[$key].RawValue } catch { } }
      [void]$rows.Add(@($name, [int64]$ids[$key].RawValue, [double]$c.RawValue, [double]$c.Sample.TimeStamp100nSec, $v4, $v5, $v6))
    } catch { }
  }
  return ,$rows
}

# What a program is, from its file. The path stays inside these two functions.
function Get-FriendlyFromPath { param([string]$Path, [string]$WinDir)
  $desc = ''
  try { $desc = [string][System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path).FileDescription } catch { }
  return @{ x = (Get-LeafName $Path); d = (Get-ShortText $desc 60); w = (Get-WhereClass $Path $WinDir) }
}
function Get-Friendly { param([int64]$ProcId)
  $path = $null
  try {
    $p = [System.Diagnostics.Process]::GetProcessById([int]$ProcId)
    try { $path = [string]$p.MainModule.FileName } catch { }
    try { $p.Dispose() } catch { }
  } catch { }
  if (-not $path) {
    # Protected processes (antivirus, parts of Windows) refuse the read above.
    try { $path = [string]@(Get-CimRows 'Win32_Process' @('ExecutablePath') ("ProcessId=" + $ProcId))[0].ExecutablePath } catch { }
  }
  if (-not $path) { return @{ x = ''; d = ''; w = '' } }
  $r = Get-FriendlyFromPath $path ([string]$env:SystemRoot)
  $path = $null
  return $r
}

# The Windows service a Service Host process runs (its short name, such as wuauserv).
$script:svcCache = @{}
function Get-ServiceName { param([int64]$ProcId)
  if ($script:svcCache.ContainsKey($ProcId)) { return $script:svcCache[$ProcId] }
  $name = ''
  try { $name = [string]@(Get-CimRows 'Win32_Service' @('Name') ("ProcessId=" + $ProcId))[0].Name } catch { }
  if ($script:svcCache.Count -gt 400) { $script:svcCache = @{} }
  $script:svcCache[$ProcId] = $name
  return $name
}

# The name and start time of each process in this reader's own Windows session
# (the signed-in person's). Only the name is compared, and neither is written out.
function Get-SessionStarts {
  $rows = New-Object System.Collections.ArrayList
  $mine = -1
  try { $mine = [System.Diagnostics.Process]::GetCurrentProcess().SessionId } catch { return ,$rows }
  foreach ($p in [System.Diagnostics.Process]::GetProcesses()) {
    try { if ($p.SessionId -eq $mine) { [void]$rows.Add(@(("" + $p.ProcessName).ToLower(), $p.StartTime)) } } catch { }
    try { $p.Dispose() } catch { }
  }
  return ,$rows
}

# The one-off hardware read: cores, memory fitted, SSD or hard disk, and how
# long ago someone signed in.
function Get-Hardware {
  $h = @{ cores = $null; threads = $null; fitted = $null; disks = @(); signin = $null }
  try { $h.signin = Get-SignInSeconds (Get-SessionStarts) ([DateTime]::Now) } catch { }
  try {
    $c = 0; $t = 0
    foreach ($p in @(Get-CimRows 'Win32_Processor' @('NumberOfCores', 'NumberOfLogicalProcessors'))) { $c += [int]$p.NumberOfCores; $t += [int]$p.NumberOfLogicalProcessors }
    if ($c -gt 0) { $h.cores = $c }
    if ($t -gt 0) { $h.threads = $t }
  } catch { }
  try {
    $sum = 0.0
    foreach ($m in @(Get-CimRows 'Win32_PhysicalMemory' @('Capacity'))) { $sum += [double]$m.Capacity }
    if ($sum -gt 0) { $h.fitted = $sum }
  } catch { }
  try {
    foreach ($d in @(Get-CimRows 'MSFT_PhysicalDisk' @('DeviceId', 'MediaType') '' 'root\Microsoft\Windows\Storage')) {
      $k = ''
      if ([int]$d.MediaType -eq 4) { $k = 'ssd' } elseif ([int]$d.MediaType -eq 3) { $k = 'hdd' }
      if ("$($d.DeviceId)" -match '^\d+$') { $h.disks += @{ n = [int]$d.DeviceId; k = $k } }
    }
  } catch { }
  return $h
}

# ---------------------------------------------------------------------------
# Test source: made-up readings, so the loop itself can be run without Windows.
# ---------------------------------------------------------------------------
if ($TestSource) {
  $script:fakeTick = 0
  function Get-RawNet { $script:fakeTick++; return @{ 'a' = @((1000000.0 * $script:fakeTick), (100000.0 * $script:fakeTick)); 'b' = @((10.0 * $script:fakeTick), 0.0) } }
  function Get-RawDisks { return @(@{ n = 0; l = @('C:'); a = 4.0 }, @{ n = 1; l = @(); a = 61.5 }) }
  function Get-RawMem { return @{ cp = 41.2; pf = 3.0; cb = 3500000000.0; cl = 8500000000.0 } }
  function Get-RawIrq { return 1.5 }
  function Get-RawProcRows {
    $rows = New-Object System.Collections.ArrayList
    $ts = [double][DateTime]::UtcNow.Ticks
    foreach ($p in [System.Diagnostics.Process]::GetProcesses()) {
      try { [void]$rows.Add(@(("" + $p.ProcessName), [int64]$p.Id, [double]$p.TotalProcessorTime.Ticks, $ts, [double]$p.WorkingSet64, [double]$p.PrivateMemorySize64, [double]$p.WorkingSet64)) } catch { }
      try { $p.Dispose() } catch { }
    }
    return ,$rows
  }
  function Get-Friendly { param([int64]$ProcId) return (Get-FriendlyFromPath 'C:\Users\Alex Rowan\AppData\Local\Made Up\tool.exe' 'C:\Windows') }
  function Get-ServiceName { param([int64]$ProcId) return 'wuauserv' }
  function Get-Hardware { return @{ cores = 4; threads = 8; fitted = 8589934592.0; disks = @(@{ n = 0; k = 'ssd' }, @{ n = 1; k = 'hdd' }); signin = 95 } }
}

if ($LoadOnly) { return }

# ---------------------------------------------------------------------------
# The loop
# ---------------------------------------------------------------------------
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'BelowNormal' } catch { }

function Write-Line { param([string]$Text)
  try { [Console]::Out.WriteLine($Text); [Console]::Out.Flush() } catch { }
}

$script:state = @{ procs = [bool]$Procs; paused = $false; primed = $false; own = @{} }
[void](Set-CtlState ('own ' + $OwnPids) $script:state)
$script:logical = [Environment]::ProcessorCount
$script:procLast = $null
$script:friendly = @{}
$script:friendlyTries = @{}
$script:friendlyLast = @{}
$script:netLast = $null
$script:netAt = $null

# The control pipe. Without it main restarts the reader to change what it reads.
$script:ctlReader = $null
$script:ctlTask = $null
if ($Pipe) {
  try {
    $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $Pipe, [System.IO.Pipes.PipeDirection]::InOut, [System.IO.Pipes.PipeOptions]::Asynchronous)
    $client.Connect(3000)
    # Who we are, first: main takes no connection that does not start with this.
    $token = [string]$env:TM_MON_TOKEN
    if ($token -match '^[0-9a-f]{16,128}$') {
      $hello = [System.Text.Encoding]::ASCII.GetBytes($token + "`n")
      $client.Write($hello, 0, $hello.Length)
      $client.Flush()
    }
    $token = $null
    $script:ctlReader = New-Object System.IO.StreamReader($client)
    $script:ctlTask = $script:ctlReader.ReadLineAsync()
  } catch { $script:ctlReader = $null; $script:ctlTask = $null }
}
$env:TM_MON_TOKEN = $null      # used once; nothing this reader starts could inherit it
$ctlOn = 'false'
if ($script:ctlTask) { $ctlOn = 'true' }
Write-Line ('@@HELLO@@{"v":1,"ctl":' + $ctlOn + '}')

# Every control line that has arrived. Ends the reader when main closed the pipe.
function Read-Ctl {
  $changed = $false
  while ($script:ctlTask -and $script:ctlTask.IsCompleted) {
    $line = $null
    try { $line = $script:ctlTask.Result } catch { $line = $null }
    if ($null -eq $line) { exit 0 }      # the app has gone, or the monitor was switched off
    if (Set-CtlState $line $script:state) { $changed = $true }
    try { $script:ctlTask = $script:ctlReader.ReadLineAsync() } catch { exit 0 }
  }
  return $changed
}
# Waits, but comes back at once when a control line arrives.
function Wait-Ctl { param([int]$Ms)
  if ($Ms -lt 1) { return }
  if ($script:ctlTask) { try { [void]$script:ctlTask.Wait($Ms) } catch { } }
  else { Start-Sleep -Milliseconds $Ms }
}
function Test-ParentGone {
  if ($ParentPid -le 0) { return $false }
  try { $p = [System.Diagnostics.Process]::GetProcessById($ParentPid); $gone = $p.HasExited; try { $p.Dispose() } catch { }; return [bool]$gone } catch { return $true }
}

function Read-Procs {
  $rows = Get-RawProcRows
  $g = Group-ProcRows $rows $script:procLast $script:logical $script:state.own
  $script:procLast = $g.cur
  if (-not $script:state.primed) { $script:state.primed = $true; return '' }     # rates need two reads
  $picked = Select-TopGroups $g.groups $Top
  $facts = Get-GroupFacts $picked $script:friendly $script:friendlyTries $script:friendlyLast 8
  if ($script:friendly.Count -gt 600) { $script:friendly = @{} }
  if ($script:friendlyTries.Count -gt 600) { $script:friendlyTries = @{} }
  if ($script:friendlyLast.Count -gt 600) { $script:friendlyLast = @{} }
  return (ConvertTo-ProcsJson $g $picked $facts.now $facts.services)
}

$tick = 0
while ($true) {
  if (Test-ParentGone) { exit 0 }
  [void](Read-Ctl)
  if ($script:state.paused) {
    # Paused (the window is minimised): no readings at all.
    $script:netLast = $null; $script:procLast = $null; $script:state.primed = $false
    Wait-Ctl 2000
    continue
  }
  $t0 = [DateTime]::UtcNow
  $tick++

  $net = $null
  try {
    $cur = Get-RawNet
    if ($cur -and $script:netLast -and $script:netAt) { $net = Get-NetBusiest $script:netLast $cur ($t0 - $script:netAt).TotalSeconds }
    $script:netLast = $cur
    $script:netAt = $t0
  } catch { }
  $disks = @(); try { $disks = @(Get-RawDisks) } catch { }
  $mem = @{ cp = $null; pf = $null; cb = $null; cl = $null }; try { $mem = Get-RawMem } catch { }
  $irq = $null; try { $irq = Get-RawIrq } catch { }
  $self = Get-RawSelf
  $procsJson = ''
  $wasPrimed = $script:state.primed
  if ($script:state.procs) { try { $procsJson = Read-Procs } catch { $procsJson = '' } }
  else { $script:procLast = $null; $script:state.primed = $false }

  Write-Line ('@@SAMPLE@@' + (ConvertTo-SampleJson $net $disks $mem $irq $self $procsJson))

  if (-not $NoHardware -and $tick -eq 2) {
    try { Write-Line ('@@HW@@' + (ConvertTo-HardwareJson (Get-Hardware))) } catch { }
  }
  if ($MaxTicks -gt 0 -and $tick -ge $MaxTicks) { exit 0 }

  # The first program list follows a second after the panel opens, not a whole tick.
  $wait = $IntervalMs
  if ($script:state.procs -and -not $wasPrimed) { $wait = [math]::Min($IntervalMs, 1000) }
  while ($true) {
    $left = $wait - [int]([DateTime]::UtcNow - $t0).TotalMilliseconds
    if ($left -lt 1) { break }
    Wait-Ctl $left
    if (Read-Ctl) {
      if ($script:state.paused) { break }
      if ($script:state.procs -and -not $script:state.primed) {
        # The panel has just opened: take the first read now, send the list a second later.
        try { [void](Read-Procs) } catch { }
        $wait = [int]([DateTime]::UtcNow - $t0).TotalMilliseconds + 1000
      }
    }
  }
}
