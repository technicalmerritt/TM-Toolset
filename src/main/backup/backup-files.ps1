# Stage 1 — customer files. Copies the important user-data folders from every
# real profile on THIS PC to the job's folder on the TrueNAS share, using
# robocopy. Emits progress via @@STEP@@ and one JSON manifest on stdout.
#
# Credentials arrive via environment (TM_BK_USER / TM_BK_PASS) so they never
# appear on the command line. The destination is:
#   \\<NasHost>\<Share>\<Base>\<Sub>\<this PC's name>\Files\<timestamp>\<profile>\<folder>
# KeepDays is how long the backup is kept; the delete-by date goes in the manifest.
# SkipExtensions = '1' leaves browser extension folders out of the browser
# profiles (asked for when the PC may be infected).
#
# CARRYING ON (Continue): a failing drive often stops a backup part-way. Run it
# again into the same Files\<timestamp> folder and robocopy skips every file
# that is already there with the same size and time, so each run adds what is
# still missing. Nothing already on the NAS is ever deleted (no /PURGE, no
# /MIR). Continue is either the exact timestamp folder to carry on from, or
# 'auto' for the newest one under this PC's Files folder. Only folders named
# exactly like a timestamp are used, never a junction or link, and never
# anything outside this PC's Files folder. A folder that cannot be used means a
# new backup folder, never a failed run.
# Probe = '1' only looks for an earlier backup to carry on from and copies
# nothing. Gentle = '1' copies one file at a time and does not retry a file
# that cannot be read (for a failing drive); a later run can try it again.
# Infected = '1' marks the backup as taken from a PC that may be infected
# (written into the manifest as infected = true). A backup carried on from one
# that was marked keeps the mark, even when this run was not asked to set it.
#
# The most valuable folders go first, so a drive that dies part-way has given
# up the files that matter most: Desktop, Documents, Pictures and OneDrive for
# every account, then Outlook, then the shared Public folders, then Downloads,
# Videos, Music and the rest, then browser profiles.
#
# PRIVACY: the names of files that could not be copied go back to the app in the
# JSON only, for the technician to see on screen. They are never written to a
# progress line, the manifest or any log. The manifest's list of runs holds
# times and counts only.
param([string]$NasHost, [string]$Share, [string]$Base, [string]$Sub, [int]$KeepDays = 30, [string]$SkipExtensions = '', [string]$Continue = '', [string]$Probe = '', [string]$Gentle = '', [string]$Infected = '')

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
trap {
  # Stopping early must not leave the share connected with the NAS account.
  if ($mapped) { try { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } catch { } }
  [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message)
  # Whatever was copied before the stop is still on the NAS, so say where and
  # how much: the app registers it with a delete-by date. The manifest is not
  # written here (the NAS may be what failed, and a write could hang): it was
  # brought up to date after every folder, and a run it still calls "running"
  # is read as stopped when the backup is carried on from.
  if ($out) {
    $out.ok = $false; $out.error = $_.Exception.Message
    try { ($out | ConvertTo-Json -Depth 5 -Compress) } catch { (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress) }
  } else {
    (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
  }
  exit 1
}

function FolderBytes {
  param([string]$dir)
  if (-not (Test-Path -LiteralPath $dir)) { return [int64]0 }
  $m = Safe { Get-ChildItem -LiteralPath $dir -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum }
  if ($m -and $m.Sum) { return [int64]$m.Sum }
  return [int64]0
}

# ---- finding an earlier backup to carry on from ----
$stampPattern = '^\d{4}-\d{2}-\d{2}_\d{6}$'
function IsLink {
  param([string]$p)
  $i = Safe { Get-Item -LiteralPath $p -Force -ErrorAction Stop }
  if (-not $i) { return $false }
  return [bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint)
}
# True when no folder on the way from the share to this PC's Files folder is a
# junction or link (a folder that is not there yet is fine).
function PathIsPlain {
  $p = $remote
  $segs = @()
  if ($Base) { $segs += @($Base -split '[\\/]' | Where-Object { $_ }) }
  $segs += @($Sub, $env:COMPUTERNAME, 'Files')
  foreach ($s in $segs) {
    if (-not $s) { continue }
    $p = Join-Path $p $s
    if ((Test-Path -LiteralPath $p) -and (IsLink $p)) { return $false }
  }
  return $true
}
# The timestamp folder to carry on from, or $null. $want is a timestamp, or
# 'auto' for the newest one.
function FindPrevious {
  param([string]$want)
  if (-not (Test-Path -LiteralPath $filesRoot -PathType Container)) { return $null }
  if (-not (PathIsPlain)) { $out.resumeRefused = 'link'; return $null }
  $dirs = @(Safe { Get-ChildItem -LiteralPath $filesRoot -Directory -Force -ErrorAction SilentlyContinue } |
    Where-Object { $_ -and $_.Name -match $stampPattern -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
    Sort-Object Name -Descending)
  if ($want -ne 'auto') { $dirs = @($dirs | Where-Object { $_.Name -eq $want }) }
  foreach ($d in $dirs) {
    # The folder must really be inside this PC's Files folder.
    $parent = Safe { [IO.Path]::GetFullPath((Join-Path $filesRoot $d.Name)) }
    $root = Safe { [IO.Path]::GetFullPath($filesRoot) }
    if ($parent -and $root -and $parent.StartsWith($root.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { return $d.Name }
  }
  return $null
}
function StampTime {
  param([string]$s)
  $d = Safe { [datetime]::ParseExact($s, 'yyyy-MM-dd_HHmmss', [Globalization.CultureInfo]::InvariantCulture) }
  if ($d) { return $d.ToString('yyyy-MM-ddTHH:mm:ss') }
  return $null
}
function ReadManifest {
  param([string]$dir)
  $f = Join-Path $dir '_manifest.json'
  $fi = Safe { Get-Item -LiteralPath $f -Force -ErrorAction Stop }
  if (-not $fi -or $fi.PSIsContainer -or $fi.Length -gt 2MB -or ($fi.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
  $raw = Safe { [IO.File]::ReadAllText($fi.FullName) }
  if (-not $raw) { return $null }
  return (Safe { $raw | ConvertFrom-Json })
}
function Num { param($v) $n = [int64]0; if ($null -ne $v -and [int64]::TryParse(('' + $v), [ref]$n)) { return $n }; return $null }
# A time or date read back from a manifest, as text (newer PowerShell turns
# such strings into dates when it reads JSON).
function TimeText { param($v) if ($null -eq $v) { return $null }; if ($v -is [datetime]) { return $v.ToString('yyyy-MM-ddTHH:mm:ss') }; return ('' + $v) }
function DayText { param($v) if ($v -is [datetime]) { return $v.ToString('yyyy-MM-dd') }; $s = '' + $v; if ($s -match '^\d{4}-\d{2}-\d{2}$') { return $s }; return $null }
# Earlier runs from a manifest: times, status and counts only.
function RunsFrom {
  param($man, [string]$firstStamp)
  $runs = @()
  if ($man -and $man.runs) {
    foreach ($r in @($man.runs)) {
      if (-not $r) { continue }
      $st = '' + $r.status
      # A run that was still "running" when the manifest was last written was
      # stopped (the PC was turned off, or TM Toolset closed).
      if ($st -eq 'running' -or -not $st) { $st = 'stopped' }
      $runs += [ordered]@{ startedAt = (TimeText $r.startedAt); finishedAt = (TimeText $r.finishedAt); status = $st;
        gentle = [bool]$r.gentle; copiedFiles = (Num $r.copiedFiles); skippedFiles = (Num $r.skippedFiles); failedFiles = (Num $r.failedFiles) }
    }
  }
  if (-not $runs.Count) {
    # A backup from before runs were recorded: its manifest is written when it
    # ends, so no manifest means it was stopped.
    $runs += [ordered]@{ startedAt = (StampTime $firstStamp); finishedAt = $null; status = $(if ($man) { 'finished' } else { 'stopped' }); gentle = $false; copiedFiles = $null; skippedFiles = $null; failedFiles = $(if ($man) { Num $man.failedFiles } else { $null }) }
  }
  return ,$runs
}

$u = $env:TM_BK_USER
$p = $env:TM_BK_PASS
$remote = "\\$NasHost\$Share"
$stamp = (Get-Date).ToString('yyyy-MM-dd_HHmmss')
if ($KeepDays -lt 1) { $KeepDays = 30 }
$gentleOn = ($Gentle -eq '1')
$out = [ordered]@{ ok = $false; dest = $null; stamp = $stamp; copied = @(); profiles = @(); missing = @(); totalBytes = [int64]0; totalFiles = [int64]0; errors = @(); error = $null; failedFiles = @(); failedCount = 0; extensionsSkipped = ($SkipExtensions -eq '1');
  resumed = $false; resumeMissing = $false; resumeRefused = $null; startedAt = (StampTime $stamp); runCount = 1; gentle = $gentleOn;
  runCopied = [int64]0; runSkipped = [int64]0; runCopiedBytes = [int64]0; summaryKnown = $true }
# At most this many failed file names are sent back; failedCount has them all.
$maxFailedNames = 200
$jobRoot = $null
$thisRun = $null

Step 'Connecting to NAS'
Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null }
$mapped = $false
try {
  if ($u) { New-SmbMapping -RemotePath $remote -UserName $u -Password $p -ErrorAction Stop | Out-Null }
  else { New-SmbMapping -RemotePath $remote -ErrorAction Stop | Out-Null }
  $mapped = $true
} catch {
  throw ('Could not connect to ' + $remote + ': ' + $_.Exception.Message)
}

# This PC's folder for the job. The PC's name is part of it, so two PCs on one
# ticket never share a folder.
$filesRoot = $remote
foreach ($seg in @($Base, $Sub, $env:COMPUTERNAME, 'Files')) {
  if ($seg) { $filesRoot = Join-Path $filesRoot $seg }
}

if ($Probe -eq '1') {
  # Look only: is there an earlier backup of this PC for this job?
  $res = [ordered]@{ ok = $true; found = $false; stamp = $null; startedAt = $null; runCount = 0; totalFiles = $null; totalBytes = $null; lastStatus = $null; refused = $null }
  $prev = FindPrevious 'auto'
  $res.refused = $out.resumeRefused
  if ($prev) {
    $man = ReadManifest (Join-Path $filesRoot $prev)
    $runs = RunsFrom $man $prev
    $res.found = $true; $res.stamp = $prev; $res.startedAt = (StampTime $prev); $res.runCount = @($runs).Count
    $res.lastStatus = @($runs)[-1].status
    if ($man) { $res.totalFiles = (Num $man.totalFiles); $res.totalBytes = (Num $man.totalBytes) }
  }
  if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } }
  $res | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

# Carry on from an earlier backup of this PC when asked to.
$prevMan = $null
if ($Continue) {
  $want = $null
  if ($Continue -eq 'auto' -or $Continue -match $stampPattern) { $want = FindPrevious $Continue }
  if ($want) {
    $stamp = $want
    $out.resumed = $true
    $out.stamp = $stamp
    $out.startedAt = (StampTime $stamp)
    $prevMan = ReadManifest (Join-Path $filesRoot $stamp)
  } elseif ($Continue -ne 'auto') {
    # The folder the technician was told about is gone (or is a link): a new
    # backup is started instead, and the result says so.
    $out.resumeMissing = $true
  }
}
$jobRoot = Join-Path $filesRoot $stamp
Safe { New-Item -ItemType Directory -Path $jobRoot -Force | Out-Null }
$out.dest = $jobRoot
if ($out.resumed) { Step ('Backup folder: ' + $stamp + ' (carrying on from the earlier backup: files already copied are skipped)') }
else { Step ('Backup folder: ' + $stamp + ' (new)') }

# The manifest records every run of this backup folder: times and counts only.
$prevItems = @()
if ($prevMan -and $prevMan.items) { $prevItems = @($prevMan.items) }
$runs = @()
if ($out.resumed) { $runs = RunsFrom $prevMan $stamp }
$thisRun = [ordered]@{ startedAt = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss'); finishedAt = $null; status = 'running'; gentle = $gentleOn; copiedFiles = $null; skippedFiles = $null; failedFiles = 0 }
$out.runCount = @($runs).Count + 1
$prevDeleteAfter = $null
if ($prevMan) { $prevDeleteAfter = DayText $prevMan.deleteAfter }
# May be infected: asked for now, or already marked by an earlier run.
$infectedOn = ($Infected -eq '1') -or ($prevMan -and ($prevMan.infected -eq $true))

# Every folder ever copied into this backup: earlier runs' figures, updated by
# this run's for the folders it has copied. Robocopy never removes anything, so
# a folder copied again holds at least what it held: a lower figure only means
# the NAS could not be counted this time (it dropped, say), and the earlier
# figure is kept rather than the backup being reported as smaller or empty.
function MergedItems {
  $m = [ordered]@{}
  foreach ($it in @($prevItems)) {
    if ($it -and $it.item) { $m['' + $it.item] = [ordered]@{ item = ('' + $it.item); bytes = [int64](Num $it.bytes); files = [int64](Num $it.files); ok = [bool]$it.ok } }
  }
  foreach ($it in @($out.copied)) {
    $k = '' + $it.item
    $b = [int64]$it.bytes; $n = [int64]$it.files
    if ($m.Contains($k)) {
      if ([int64]$m[$k].bytes -gt $b) { $b = [int64]$m[$k].bytes }
      if ([int64]$m[$k].files -gt $n) { $n = [int64]$m[$k].files }
    }
    $m[$k] = [ordered]@{ item = $k; bytes = $b; files = $n; ok = [bool]$it.ok }
  }
  return ,@($m.Values)
}
function WriteManifest {
  param([string]$status)
  $items = MergedItems
  $tb = [int64]0; $tf = [int64]0
  foreach ($i in $items) { $tb += [int64]$i.bytes; $tf += [int64]$i.files }
  # The totals are for the whole backup, all runs together.
  $out.totalBytes = $tb; $out.totalFiles = $tf
  $thisRun.status = $status
  if ($status -ne 'running') { $thisRun.finishedAt = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss') }
  $thisRun.failedFiles = $out.failedCount
  if ($out.summaryKnown) { $thisRun.copiedFiles = $out.runCopied; $thisRun.skippedFiles = $out.runSkipped }
  else { $thisRun.copiedFiles = $null; $thisRun.skippedFiles = $null }
  $del = (Get-Date).AddDays($KeepDays).ToString('yyyy-MM-dd')
  if ($prevDeleteAfter -and $prevDeleteAfter -gt $del) { $del = $prevDeleteAfter }
  $first = StampTime $stamp
  $manifest = [ordered]@{
    job         = $Sub
    stamp       = $stamp
    machine     = $env:COMPUTERNAME
    takenAt     = $(if ($first) { $first.Substring(0, 10) } else { (Get-Date).ToString('yyyy-MM-dd') })
    lastRunAt   = (Get-Date).ToString('yyyy-MM-dd')
    deleteAfter = $del
    totalBytes  = $tb
    totalFiles  = $tf
    items       = $items
    missing     = $out.missing
    # Counts only: the names of files that failed are never written here.
    failedFiles = $out.failedCount
    extensionsLeftOut = $out.extensionsSkipped
    runs        = @($runs) + @($thisRun)
  }
  if ($infectedOn) { $manifest.infected = $true }
  $f = Join-Path $jobRoot '_manifest.json'
  $tmp = $f + '.tmp'
  Safe {
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $tmp -Encoding UTF8 -ErrorAction Stop
    Move-Item -LiteralPath $tmp -Destination $f -Force -ErrorAction Stop
  }
}
WriteManifest 'running'

# Known data folders to lift from each profile, most valuable first.
$mainFolders = @('Desktop', 'Documents', 'Pictures')
$otherFolders = @('Downloads', 'Videos', 'Music', 'Favorites', 'Links', 'Contacts', 'Saved Games')
# Mail (relative to the profile root). PST files are often the customer's only
# copy of years of email, so they come straight after the main folders.
$mail = @(
  @{ name = 'Outlook (local store)'; rel = 'AppData\Local\Microsoft\Outlook' },
  @{ name = 'Outlook Files';         rel = 'Documents\Outlook Files' }
)
# Browser data, last.
$browsers = @(
  @{ name = 'Chrome profile';        rel = 'AppData\Local\Google\Chrome\User Data' },
  @{ name = 'Edge profile';          rel = 'AppData\Local\Microsoft\Edge\User Data' },
  @{ name = 'Firefox profiles';      rel = 'AppData\Roaming\Mozilla\Firefox\Profiles' }
)
# Browser caches we never bother copying (huge, worthless to a customer). Only
# the browser profiles skip these names: a customer's own folder that happens to
# be called Cache is copied like any other.
$excludeDirs = @('Cache', 'Code Cache', 'GPUCache', 'Service Worker', 'ShaderCache', 'CacheStorage')
# Browser extension folders (Chrome and Edge, then Firefox). Left out only when
# the technician asks, on a PC that may be infected: adware extensions would
# otherwise come back with the profile.
$extensionDirs = @('Extensions', 'Local Extension Settings', 'Sync Extension Settings', 'Managed Extension Settings', 'Extension State', 'Extension Rules', 'Extension Scripts', 'browser-extension-data')

$skipProfiles = @('Public', 'Default', 'Default User', 'All Users', 'defaultuser0', 'WDAGUtilityAccount')
$profiles = Safe { Get-ChildItem -LiteralPath 'C:\Users' -Directory -ErrorAction SilentlyContinue | Where-Object { $skipProfiles -notcontains $_.Name } }
$profiles = @($profiles)
$out.profiles = @($profiles | ForEach-Object { $_.Name })

if (-not $profiles.Count) {
  $out.errors += 'No user profiles found under C:\Users.'
}

# Robocopy still prints its ERROR lines with /NFL. A file is only counted as
# failed once robocopy gives up on it (RETRY LIMIT EXCEEDED). If robocopy says
# files failed but no give-up line could be matched, every file named in an
# ERROR line is listed instead. With no retries (gentle mode) every ERROR line
# is final. Names are made relative to the folder copied.
function RoboFailures {
  param($lines, [string]$src, [string]$label, [int]$code, [switch]$NoRetry)
  $named = New-Object System.Collections.Generic.List[string]
  $gaveUp = New-Object System.Collections.Generic.List[string]
  $pending = $null
  foreach ($raw in @($lines)) {
    $line = ('' + $raw).Trim()
    $m = [regex]::Match($line, 'ERROR \d+ \(0x[0-9A-Fa-f]+\) [A-Za-z ]*?(?:File|Directory) (.+)$')
    if ($m.Success) {
      $pending = $m.Groups[1].Value.Trim()
      if (-not $named.Contains($pending)) { $named.Add($pending) }
      continue
    }
    if ($pending -and $line -match 'RETRY LIMIT EXCEEDED') {
      if (-not $gaveUp.Contains($pending)) { $gaveUp.Add($pending) }
      $pending = $null
    }
  }
  $list = $gaveUp
  if ($NoRetry -or ($list.Count -eq 0 -and $code -ge 8)) { $list = $named }
  $outNames = @()
  foreach ($f in $list) {
    $rel = $f
    if ($src -and $f.StartsWith($src, [System.StringComparison]::OrdinalIgnoreCase)) { $rel = $f.Substring($src.Length).TrimStart('\', '/') }
    $outNames += ($label + ' \ ' + $rel)
  }
  return $outNames
}

# The job summary robocopy prints at the end (English robocopy only):
#   Files :  Total  Copied  Skipped  Mismatch  FAILED  Extras
# Skipped files were already in the backup with the same size and time.
# Returns $null when no summary could be read.
function RoboSummary {
  param($lines)
  $res = $null
  foreach ($raw in @($lines)) {
    $line = '' + $raw
    $m = [regex]::Match($line, '^\s*Files\s*:\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$')
    if ($m.Success) {
      $res = @{ total = [int64]$m.Groups[1].Value; copied = [int64]$m.Groups[2].Value; skipped = [int64]$m.Groups[3].Value; failed = [int64]$m.Groups[5].Value; bytes = $null }
      continue
    }
    $b = [regex]::Match($line, '^\s*Bytes\s*:\s*(\d+)\s+(\d+)\s+')
    if ($b.Success -and $res) { $res.bytes = [int64]$b.Groups[2].Value }
  }
  return $res
}

function DoCopy {
  param([string]$label, [string]$src, [string]$dst, [switch]$SkipCaches, [switch]$CloudFolder, [switch]$Browser)
  if (-not (Test-Path -LiteralPath $src)) { return }
  Step ('Copying ' + $label)
  # /MT:16 = 16 parallel copy threads. Big speedup on many-small-file folders
  # (browser profiles, Documents) where per-file overhead dominates. Gentle
  # mode, for a failing drive, reads one file at a time (16 at once makes a
  # failing hard disk seek between them) and gives up on an unreadable file at
  # once instead of retrying it; the next run tries it again.
  # The job summary is kept (no /NJS) to count what was already there.
  # /XC: a file already in the backup with the same time but a different size
  # is left as it is. Nothing a person does changes a file without changing its
  # time; disk damage (or chkdsk cutting a file short) does, and must not
  # replace the good copy taken before. A copy left unfinished by a stopped run
  # does not have the source's time, so it is still copied again.
  if ($gentleOn) { $speed = @('/MT:1', '/R:0', '/W:0') } else { $speed = @('/MT:16', '/R:1', '/W:1') }
  $rcArgs = @($src, $dst, '/E', '/ZB', '/XC') + $speed + @('/NP', '/NFL', '/NDL', '/NJH', '/BYTES')
  if ($CloudFolder) {
    # A OneDrive folder. Its files and folders are reparse points, which /XJ
    # would skip, so /XJ is left off here. Files kept online only carry the
    # Offline attribute and are left out (/XA:O): reading one would make
    # Windows download it, and it is safe in OneDrive anyway.
    $rcArgs += '/XA:O'
  } else {
    $rcArgs += '/XJ'
  }
  if ($SkipCaches) { foreach ($d in $excludeDirs) { $rcArgs += '/XD'; $rcArgs += $d } }
  if ($Browser -and $out.extensionsSkipped) { foreach ($d in $extensionDirs) { $rcArgs += '/XD'; $rcArgs += $d } }
  $rcOut = Safe { & robocopy.exe @rcArgs 2>&1 }
  $code = $LASTEXITCODE
  $bytes = FolderBytes $dst
  $files = 0
  $fm = Safe { Get-ChildItem -LiteralPath $dst -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object }
  if ($fm) { $files = [int64]$fm.Count }
  $ok = ($code -lt 8)
  if (-not $ok) { $out.errors += ($label + ' — robocopy exit ' + $code) }
  $failed = @(RoboFailures $rcOut $src $label $code -NoRetry:$gentleOn)
  if ($failed.Count) {
    $out.failedCount += $failed.Count
    foreach ($n in $failed) { if (@($out.failedFiles).Count -lt $maxFailedNames) { $out.failedFiles += $n } }
  }
  $sum = RoboSummary $rcOut
  if ($sum) {
    $out.runCopied += $sum.copied
    $out.runSkipped += $sum.skipped
    if ($null -ne $sum.bytes) { $out.runCopiedBytes += $sum.bytes }
  } elseif ($code -lt 16) {
    # robocopy ran but its summary could not be read (not English). A fatal
    # error (16: the NAS has gone, say) copies nothing and prints no summary.
    $out.summaryKnown = $false
  }
  $out.copied += (@{ item = $label; bytes = $bytes; files = $files; ok = $ok })
  # Keep the manifest up to date, so a run that is cut off still leaves a
  # true record of what is in the backup. This also brings the totals up to
  # date (the whole backup, earlier runs included).
  WriteManifest 'running'
  Step ('Copied ' + [math]::Round($out.totalBytes / 1GB, 2) + ' GB so far')
}

function ProfileDst { param($prof, [string]$name) return (Join-Path (Join-Path $jobRoot $prof.Name) $name) }

# 1. Desktop, Documents and Pictures for every account, then the OneDrive
#    folders ("OneDrive", "OneDrive - Company"): with OneDrive backup switched
#    on, Desktop, Documents and Pictures live in there.
foreach ($prof in $profiles) {
  $pname = $prof.Name
  foreach ($f in $mainFolders) {
    $src = Join-Path $prof.FullName $f
    # The technician is told when one of the main folders is not where it is
    # expected (OneDrive backup or folder redirection moves them).
    if (-not (Test-Path -LiteralPath $src)) { $out.missing += "$pname \ $f" }
    DoCopy ("$pname \ $f") $src (ProfileDst $prof $f)
  }
}
foreach ($prof in $profiles) {
  $clouds = Safe { Get-ChildItem -LiteralPath $prof.FullName -Directory -Force -Filter 'OneDrive*' -ErrorAction SilentlyContinue }
  foreach ($od in @($clouds)) {
    if (-not $od) { continue }
    DoCopy ("$($prof.Name) \ " + $od.Name) $od.FullName (ProfileDst $prof $od.Name) -CloudFolder
  }
}
# 2. Outlook data files for every account.
foreach ($prof in $profiles) {
  foreach ($e in $mail) {
    DoCopy ("$($prof.Name) \ " + $e.name) (Join-Path $prof.FullName $e.rel) (ProfileDst $prof ($e.rel -replace '[\\/]', '_'))
  }
}
# 3. Shared files: accounting packages keep their company files in Public\Documents.
foreach ($f in @('Documents', 'Desktop')) {
  $src = Join-Path 'C:\Users\Public' $f
  $dst = Join-Path (Join-Path $jobRoot 'Public') $f
  DoCopy ("Public \ $f") $src $dst
}
# 4. Downloads, Videos, Music and the rest, for every account.
foreach ($prof in $profiles) {
  foreach ($f in $otherFolders) {
    DoCopy ("$($prof.Name) \ $f") (Join-Path $prof.FullName $f) (ProfileDst $prof $f)
  }
}
# 5. Browser profiles (bookmarks, saved passwords, history), without caches.
foreach ($prof in $profiles) {
  foreach ($e in $browsers) {
    DoCopy ("$($prof.Name) \ " + $e.name) (Join-Path $prof.FullName $e.rel) (ProfileDst $prof ($e.rel -replace '[\\/]', '_')) -SkipCaches -Browser
  }
}

# The totals now cover the whole backup (every run of it).
Step 'Writing manifest'
WriteManifest 'running'
$out.ok = ($out.totalFiles -gt 0 -and $out.errors.Count -eq 0)
if (-not $out.ok -and -not $out.error) {
  if ($out.totalFiles -le 0) { $out.error = 'Nothing was copied — no readable user data was found.' }
  elseif ($out.errors.Count) { $out.error = ($out.errors -join '; ') }
}
WriteManifest $(if ($out.ok) { 'complete' } else { 'not complete' })

if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } }

$out | ConvertTo-Json -Depth 5 -Compress
