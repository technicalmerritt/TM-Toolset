# Customer backups held on the workshop NAS (Backup tab, Stored backups and
# Restore files). One script, three actions:
#
#   -Action list    reads every backup folder under the backups folder:
#                   \\<NasHost>\<Share>\<Base>\<job>\<PC>\{Files|Image}\<stamp>
#                   and each file backup's _manifest.json. Copies nothing and
#                   deletes nothing.
#   -Action count   counts the files in each folder of one file backup now
#                   (TM_BK_ITEMS: { job, pc, stamp, rels: [{ item, rel }] }).
#   -Action delete  deletes backup folders (TM_BK_ITEMS: [{ id, job, pc, kind,
#                   stamp, sha, dueBy }]) that main took from its last list.
#
# SAFETY: only folders named exactly like a backup are ever listed or touched:
# a stamp folder (yyyy-MM-dd_HHmmss) under Files or Image, under a PC folder,
# under a job folder. A junction or link is never listed and never followed,
# at any level. Before deleting, each folder is checked again here: the same
# path segments, still no link on the way, the manifest unchanged since the
# list was read (its SHA-256), and still past its delete-by date. The delete
# walks the folder itself and never follows a link inside it: a link is removed
# as a link and what it points at is left alone (Remove-Item -Recurse is not
# used: Windows PowerShell 5.1 can follow junctions). Parent folders are only
# removed when they are empty afterwards.
#
# PRIVACY: no file names inside a backup are sent back. The job and PC folder
# names go to the app for the technician's screen only (main never logs them).
# Credentials arrive via environment (TM_BK_USER / TM_BK_PASS).
param([string]$NasHost, [string]$Share, [string]$Base, [string]$Action = 'list')

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
trap {
  if ($mapped) { try { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } catch { } }
  [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message)
  (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
  exit 1
}

$stampPattern = '^\d{4}-\d{2}-\d{2}_\d{6}$'
$maxRows = 1000

# ---- copied from backup-files.ps1: keep these identical ----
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
# ---- end of the copied functions ----

function IsLink {
  param([string]$p)
  $i = Safe { Get-Item -LiteralPath $p -Force -ErrorAction Stop }
  if (-not $i) { return $false }
  return [bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint)
}
# A single folder name: not empty, not . or .., no separator, drive colon,
# wildcard or control character.
function GoodSeg {
  param($s)
  $t = '' + $s
  if (-not $t -or $t.Length -gt 255 -or $t -eq '.' -or $t -eq '..') { return $false }
  if ($t -match '[\\/:*?"<>|]' -or $t -match '[\x00-\x1f]') { return $false }
  return $true
}
# Real folders inside a folder: never a junction or link.
function PlainDirs {
  param([string]$p)
  return @(Safe { Get-ChildItem -LiteralPath $p -Directory -Force -ErrorAction SilentlyContinue } |
    Where-Object { $_ -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | Sort-Object Name)
}
# The SHA-256 of the manifest's raw bytes ('' when there is none), so a delete
# can tell that the backup changed after the list was read.
function ManifestSha {
  param([string]$dir)
  $f = Join-Path $dir '_manifest.json'
  $fi = Safe { Get-Item -LiteralPath $f -Force -ErrorAction Stop }
  if (-not $fi -or $fi.PSIsContainer -or $fi.Length -gt 2MB -or ($fi.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return '' }
  $bytes = Safe { [IO.File]::ReadAllBytes($fi.FullName) }
  if ($null -eq $bytes) { return '' }
  $h = [Security.Cryptography.SHA256]::Create()
  try { return (([BitConverter]::ToString($h.ComputeHash([byte[]]$bytes))) -replace '-', '').ToLowerInvariant() } finally { $h.Dispose() }
}
# Files and bytes in a folder, walked by hand so a link inside is never
# followed. Names are never kept.
function TreeSize {
  param([string]$dir)
  $res = @{ files = [int64]0; bytes = [int64]0 }
  $stack = New-Object System.Collections.Stack
  $stack.Push($dir)
  while ($stack.Count) {
    $d = $stack.Pop()
    $kids = Safe { ([IO.DirectoryInfo]$d).GetFileSystemInfos() }
    foreach ($c in @($kids)) {
      if (-not $c) { continue }
      if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
      if ($c -is [IO.DirectoryInfo]) { $stack.Push($c.FullName) }
      else { $res.files++; $res.bytes += [int64]$c.Length }
    }
  }
  return $res
}
function Inside {
  param([string]$child, [string]$parent)
  $c = Safe { [IO.Path]::GetFullPath($child) }
  $p = Safe { [IO.Path]::GetFullPath($parent) }
  if (-not $c -or -not $p) { return $false }
  return $c.StartsWith($p.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
}
# The folder of one backup, checked: every segment a plain name, the kind
# Files or Image, the stamp a stamp, and no link on the way down from the
# share. Returns @{ path } or @{ reason = 'bad'|'link'|'gone' }.
function BackupDir {
  param($job, $pc, $kind, $stamp)
  if (-not (GoodSeg $job) -or -not (GoodSeg $pc)) { return @{ reason = 'bad' } }
  if (@('Files', 'Image') -notcontains ('' + $kind)) { return @{ reason = 'bad' } }
  if (('' + $stamp) -notmatch $stampPattern) { return @{ reason = 'bad' } }
  $p = $remote
  foreach ($s in @($baseSegs) + @(('' + $job), ('' + $pc), ('' + $kind), ('' + $stamp))) {
    $p = Join-Path $p $s
    if (-not (Test-Path -LiteralPath $p -PathType Container)) { return @{ reason = 'gone' } }
    if (IsLink $p) { return @{ reason = 'link' } }
  }
  if (-not (Inside $p $root)) { return @{ reason = 'bad' } }
  return @{ path = $p }
}
# Deletes a folder and everything in it without following any link inside it.
# A folder that is itself a link (swapped in after the checks) is refused, so
# what it points at is never emptied.
function RemoveTree {
  param([string]$dir)
  $self = [IO.DirectoryInfo]$dir
  if (-not $self.Exists -or ($self.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'link' }
  $kids = $self.GetFileSystemInfos()
  foreach ($c in @($kids)) {
    if (-not $c) { continue }
    if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      # The link itself goes; what it points at is not touched.
      if ($c -is [IO.DirectoryInfo]) {
        try { [IO.Directory]::Delete($c.FullName, $false) } catch { [IO.File]::Delete($c.FullName) }
      } else { [IO.File]::Delete($c.FullName) }
      continue
    }
    if ($c -is [IO.DirectoryInfo]) { RemoveTree $c.FullName; continue }
    if ($c.Attributes -band [IO.FileAttributes]::ReadOnly) { $c.Attributes = [IO.FileAttributes]::Normal }
    [IO.File]::Delete($c.FullName)
  }
  [IO.Directory]::Delete($dir, $false)
}
function IsEmptyDir {
  param([string]$p)
  try { return -not ([IO.Directory]::EnumerateFileSystemEntries($p).GetEnumerator().MoveNext()) } catch { return $false }
}

$u = $env:TM_BK_USER
$pw = $env:TM_BK_PASS
$remote = "\\$NasHost\$Share"
$baseSegs = @()
if ($Base) { $baseSegs = @($Base -split '[\\/]' | Where-Object { $_ }) }
foreach ($s in $baseSegs) { if (-not (GoodSeg $s)) { throw 'The backups folder in the NAS settings is not a plain folder path. Open "Edit target..." and save it again.' } }

Step 'Connecting to NAS'
Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null }
$mapped = $false
try {
  if ($u) { New-SmbMapping -RemotePath $remote -UserName $u -Password $pw -ErrorAction Stop | Out-Null }
  else { New-SmbMapping -RemotePath $remote -ErrorAction Stop | Out-Null }
  $mapped = $true
} catch {
  throw ('Could not connect to ' + $remote + ': ' + $_.Exception.Message)
}

$root = $remote
foreach ($s in $baseSegs) { $root = Join-Path $root $s }
$rootLink = $false
$p = $remote
foreach ($s in $baseSegs) { $p = Join-Path $p $s; if ((Test-Path -LiteralPath $p) -and (IsLink $p)) { $rootLink = $true } }
$today = (Get-Date).ToString('yyyy-MM-dd')
$out = [ordered]@{ ok = $true; reachable = $true; action = $Action; today = $today }

if ($rootLink) {
  $out.ok = $false
  $out.error = 'The backups folder on the NAS is a link, so TM Toolset will not read or delete anything in it.'
} elseif ($Action -eq 'list') {
  Step 'Reading the backups on the NAS'
  $rows = New-Object System.Collections.ArrayList
  $more = $false
  if (Test-Path -LiteralPath $root -PathType Container) {
    foreach ($job in (PlainDirs $root)) {
      if (-not (GoodSeg $job.Name)) { continue }
      foreach ($pc in (PlainDirs $job.FullName)) {
        if (-not (GoodSeg $pc.Name)) { continue }
        foreach ($kind in (PlainDirs $pc.FullName)) {
          if (@('Files', 'Image') -cnotcontains $kind.Name) { continue }
          foreach ($st in (PlainDirs $kind.FullName)) {
            if ($st.Name -notmatch $stampPattern) { continue }
            if ($rows.Count -ge $maxRows) { $more = $true; break }
            $row = [ordered]@{ job = $job.Name; pc = $pc.Name; kind = $kind.Name; stamp = $st.Name; hasManifest = $false; sha = '';
              startedAt = (StampTime $st.Name); takenAt = $null; lastRunAt = $null; deleteAfter = $null; totalBytes = $null; totalFiles = $null;
              failedFiles = $null; infected = $false; lastStatus = $null; runs = @(); items = @(); machine = $null; sizeBytes = $null }
            $man = ReadManifest $st.FullName
            if ($man) {
              $row.hasManifest = $true
              $row.sha = ManifestSha $st.FullName
              $row.takenAt = DayText $man.takenAt
              $row.lastRunAt = DayText $man.lastRunAt
              $row.deleteAfter = DayText $man.deleteAfter
              $row.totalBytes = Num $man.totalBytes
              $row.totalFiles = Num $man.totalFiles
              $row.failedFiles = Num $man.failedFiles
              $row.infected = ($man.infected -eq $true)
              $row.machine = $(if ($man.machine) { '' + $man.machine } else { $null })
              $runs = RunsFrom $man $st.Name
              $row.runs = @($runs)
              $row.lastStatus = @($runs)[-1].status
              $items = @()
              foreach ($it in @($man.items)) {
                if (-not $it -or -not $it.item) { continue }
                $items += [ordered]@{ item = ('' + $it.item); files = (Num $it.files); bytes = (Num $it.bytes); ok = [bool]$it.ok }
              }
              $row.items = @($items)
            }
            if ($kind.Name -eq 'Image') { $row.sizeBytes = (TreeSize $st.FullName).bytes }
            [void]$rows.Add($row)
          }
        }
      }
    }
  }
  $out.rows = @($rows)
  $out.more = $more
} elseif ($Action -eq 'count') {
  $req = Safe { ConvertFrom-Json -InputObject $env:TM_BK_ITEMS }
  $bd = $(if ($req) { BackupDir $req.job $req.pc 'Files' $req.stamp } else { @{ reason = 'bad' } })
  if (-not $bd.path) {
    $out.ok = $false; $out.reason = $bd.reason
    $out.error = 'That backup folder could not be read on the NAS. Read the list again.'
  } else {
    Step 'Counting the files in the backup on the NAS'
    $items = @()
    foreach ($r in @($req.rels)) {
      if (-not $r) { continue }
      $segs = @(('' + $r.rel) -split '[\\/]' | Where-Object { $_ })
      $ok = $segs.Count -ge 1
      $p = $bd.path
      foreach ($s in $segs) {
        if (-not (GoodSeg $s)) { $ok = $false; break }
        $p = Join-Path $p $s
        if ((Test-Path -LiteralPath $p) -and (IsLink $p)) { $ok = $false; break }
      }
      $n = $null; $b = $null
      if ($ok -and (Test-Path -LiteralPath $p -PathType Container) -and (Inside $p $bd.path)) { $sz = TreeSize $p; $n = $sz.files; $b = $sz.bytes }
      elseif ($ok) { $n = [int64]0; $b = [int64]0 }
      $items += [ordered]@{ item = ('' + $r.item); files = $n; bytes = $b }
    }
    $out.items = @($items)
  }
} elseif ($Action -eq 'delete') {
  # Windows PowerShell 5.1 hands a JSON array back as one object: piping the
  # variable lists its elements on every version.
  $parsed = Safe { ConvertFrom-Json -InputObject $env:TM_BK_ITEMS }
  $list = @($parsed | ForEach-Object { $_ })
  $deleted = @(); $failed = @(); $parents = 0
  foreach ($it in $list) {
    if (-not $it) { continue }
    $id = '' + $it.id
    $bd = BackupDir $it.job $it.pc $it.kind $it.stamp
    if (-not $bd.path) { $failed += [ordered]@{ id = $id; reason = $bd.reason }; continue }
    # The manifest must be the one the list was read with.
    $sha = ManifestSha $bd.path
    if ($sha -ne ('' + $it.sha)) { $failed += [ordered]@{ id = $id; reason = 'changed' }; continue }
    # Still past its delete-by date: the manifest's own date, or (no manifest)
    # the date main worked out from the folder's name or the register.
    $man = ReadManifest $bd.path
    $due = $null
    if ($man) { $due = DayText $man.deleteAfter }
    if (-not $due) { $due = DayText $it.dueBy }
    if (-not $due -or $due -ge $today) { $failed += [ordered]@{ id = $id; reason = 'notdue' }; continue }
    Step ('Deleting backup ' + ($deleted.Count + $failed.Count + 1) + ' of ' + $list.Count)
    try {
      RemoveTree $bd.path
      $deleted += [ordered]@{ id = $id }
    } catch {
      $failed += [ordered]@{ id = $id; reason = $(if ($_.Exception.Message -eq 'link') { 'link' } else { 'refused' }) }
      continue
    }
    # Empty parents go too: the Files or Image folder, the PC folder, the job folder.
    $kindDir = Split-Path -Parent $bd.path
    $pcDir = Split-Path -Parent $kindDir
    $jobDir = Split-Path -Parent $pcDir
    foreach ($d in @($kindDir, $pcDir, $jobDir)) {
      if (-not (Inside $d $root)) { break }
      if (-not (Test-Path -LiteralPath $d -PathType Container) -or (IsLink $d) -or -not (IsEmptyDir $d)) { break }
      try { [IO.Directory]::Delete($d, $false); $parents++ } catch { break }
    }
  }
  $out.deleted = @($deleted)
  $out.failed = @($failed)
  $out.parentsRemoved = $parents
} else {
  $out.ok = $false
  $out.error = 'Unknown action.'
}

if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } }
$out | ConvertTo-Json -Depth 8 -Compress
