# Restore files from a file backup on the workshop NAS onto THIS PC (Backup
# tab, Restore files). Three actions:
#
#   -Action accounts  the Windows accounts on this PC (C:\Users), which one is
#                     signed in, and the free space on C:. Does not use the NAS.
#   -Action check     compares the backup with this PC without copying anything
#                     (robocopy list-only): files to copy, the same, newer on
#                     this PC (kept), older on this PC (replaced).
#   -Action copy      copies the files, then counts each folder on the NAS and
#                     on this PC. Optionally keeps the backup's older copies of
#                     files that are newer on this PC to one side, and scans
#                     what was restored with Microsoft Defender.
#
# What to copy arrives from main in TM_BK_ITEMS (JSON): the backup folder
# (job, PC, stamp) and, per folder, the folder inside the backup (rel), the
# folder on this PC (dest) and its account. Main built every path from its own
# lists; this script checks each one again before using it.
#
# SAFETY: robocopy never deletes anything on this PC (no /MIR, /PURGE or /MOV)
# and never replaces a file that is newer on this PC (/XO). Permissions from
# the old PC are not copied (/COPY:DAT): files take the new folder's own. The
# backup on the NAS is only read. Nothing is written outside the chosen
# account's folder under C:\Users, and never through a junction or link:
# robocopy's /XJ only covers the backup's side, and it writes through a link
# that is already on this PC, so every link inside a folder restored to is
# found first and the backup's folder or file at that place is left out
# (/XD, /XF). The older copies put to one side are checked the same way.
#
# PRIVACY: account and folder names go in progress lines for the technician's
# screen only (main does not log them). File names go back in the JSON only
# (at most 200, the files that are newer on this PC), never in a progress line.
# Credentials arrive via environment (TM_BK_USER / TM_BK_PASS).
param([string]$NasHost, [string]$Share, [string]$Base, [string]$Action = 'check')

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

$usersRoot = 'C:\Users'
$stampPattern = '^\d{4}-\d{2}-\d{2}_\d{6}$'
$maxNames = 200
# The same accounts the backup leaves out (backup-files.ps1).
$skipProfiles = @('Public', 'Default', 'Default User', 'All Users', 'defaultuser0', 'WDAGUtilityAccount')

function IsLink {
  param([string]$p)
  $i = Safe { Get-Item -LiteralPath $p -Force -ErrorAction Stop }
  if (-not $i) { return $false }
  return [bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint)
}
function GoodSeg {
  param($s)
  $t = '' + $s
  if (-not $t -or $t.Length -gt 255 -or $t -eq '.' -or $t -eq '..') { return $false }
  if ($t -match '[\\/:*?"<>|]' -or $t -match '[\x00-\x1f]') { return $false }
  return $true
}
function Inside {
  param([string]$child, [string]$parent)
  $c = Safe { [IO.Path]::GetFullPath($child) }
  $p = Safe { [IO.Path]::GetFullPath($parent) }
  if (-not $c -or -not $p) { return $false }
  return $c.StartsWith($p.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
}
function Segs { param([string]$p) return @(('' + $p) -split '[\\/]' | Where-Object { $_ }) }
function FreeBytes {
  $letter = $usersRoot.Substring(0, 1)
  $v = Safe { Get-Volume -DriveLetter $letter -ErrorAction Stop }
  if ($v -and $v.SizeRemaining) { return [int64]$v.SizeRemaining }
  $d = Safe { New-Object IO.DriveInfo ($usersRoot) }
  if ($d) { return [int64]$d.AvailableFreeSpace }
  return $null
}
# Files in a folder, walked by hand so a link is never followed. $pst counts
# only .pst files.
function CountFiles {
  param([string]$dir, [switch]$Pst)
  $n = [int64]0
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return $n }
  $stack = New-Object System.Collections.Stack
  $stack.Push($dir)
  while ($stack.Count) {
    $d = $stack.Pop()
    $kids = Safe { ([IO.DirectoryInfo]$d).GetFileSystemInfos() }
    foreach ($c in @($kids)) {
      if (-not $c) { continue }
      if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
      if ($c -is [IO.DirectoryInfo]) { $stack.Push($c.FullName); continue }
      if ($Pst -and $c.Extension -ne '.pst') { continue }
      $n++
    }
  }
  return $n
}

# ---- accounts: no NAS needed ----
if ($Action -eq 'accounts') {
  $signed = $null
  $ex = Safe { Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction Stop | Select-Object -First 1 }
  if ($ex) { $o = Safe { Invoke-CimMethod -InputObject $ex -MethodName GetOwner -ErrorAction Stop }; if ($o -and $o.User) { $signed = '' + $o.User } }
  $acc = @()
  foreach ($d in @(Safe { Get-ChildItem -LiteralPath $usersRoot -Directory -Force -ErrorAction SilentlyContinue })) {
    if (-not $d -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
    if ($skipProfiles -contains $d.Name -or -not (GoodSeg $d.Name)) { continue }
    $acc += [ordered]@{ name = $d.Name; signedIn = ($signed -and $d.Name -eq $signed) }
  }
  [ordered]@{ ok = $true; accounts = @($acc); freeBytes = (FreeBytes) } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

$req = Safe { ConvertFrom-Json -InputObject $env:TM_BK_ITEMS }
if (-not $req) { throw 'Nothing to restore was given.' }
$pairs = @($req.pairs | ForEach-Object { $_ })

$u = $env:TM_BK_USER
$pw = $env:TM_BK_PASS
$remote = "\\$NasHost\$Share"
$baseSegs = Segs $Base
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

# The backup folder, checked: plain names, a stamp, no link on the way down.
$stampDir = $null
if ((GoodSeg $req.job) -and (GoodSeg $req.pc) -and (('' + $req.stamp) -match $stampPattern)) {
  $p = $remote
  $okPath = $true
  foreach ($s in @($baseSegs) + @(('' + $req.job), ('' + $req.pc), 'Files', ('' + $req.stamp))) {
    $p = Join-Path $p $s
    if (-not (Test-Path -LiteralPath $p -PathType Container) -or (IsLink $p)) { $okPath = $false; break }
  }
  if ($okPath) { $stampDir = $p }
}
if (-not $stampDir) { throw 'That backup folder could not be read on the NAS. Read the list again in Restore files.' }

# One folder to restore: its source on the NAS and its folder on this PC,
# both checked. Returns $null when either is not safe to use.
function PairPaths {
  param($pr)
  $src = $stampDir
  $rel = Segs $pr.rel
  if (-not $rel.Count) { return $null }
  foreach ($s in $rel) {
    if (-not (GoodSeg $s)) { return $null }
    $src = Join-Path $src $s
    if ((Test-Path -LiteralPath $src) -and (IsLink $src)) { return $null }
  }
  if (-not (Inside $src $stampDir)) { return $null }
  $acct = '' + $pr.account
  if (-not (GoodSeg $acct)) { return $null }
  $acctDir = Join-Path $usersRoot $acct
  if (-not (Test-Path -LiteralPath $acctDir -PathType Container) -or (IsLink $acctDir)) { return $null }
  $dest = '' + $pr.dest
  if (-not (Inside $dest $acctDir)) { return $null }
  $full = Safe { [IO.Path]::GetFullPath($dest) }
  $homeFull = Safe { [IO.Path]::GetFullPath($acctDir) }
  if (-not $full -or -not $homeFull) { return $null }
  $p = $homeFull
  foreach ($s in (Segs $full.Substring($homeFull.TrimEnd('\', '/').Length))) {
    if (-not (GoodSeg $s)) { return $null }
    $p = Join-Path $p $s
    if ((Test-Path -LiteralPath $p) -and (IsLink $p)) { return $null }
  }
  $older = $null
  if ($pr.older) {
    $older = '' + $pr.older
    if (-not (Inside $older $acctDir)) { return $null }
    $op = $homeFull
    $of = Safe { [IO.Path]::GetFullPath($older) }
    if (-not $of) { return $null }
    foreach ($s in (Segs $of.Substring($homeFull.TrimEnd('\', '/').Length))) {
      if (-not (GoodSeg $s)) { return $null }
      $op = Join-Path $op $s
      if ((Test-Path -LiteralPath $op) -and (IsLink $op)) { return $null }
    }
  }
  return @{ src = $src; dest = $full; older = $older; pst = ($pr.mode -eq 'pst') }
}

# robocopy in list-only mode: what a copy would do, file by file. English
# robocopy only (the same as the backup's own summary reading).
#   New File        not on this PC                  -> copied
#   Newer / Changed this PC's copy is older or odd  -> replaced by the backup's
#   Older           this PC's copy is newer         -> kept (/XO)
#   same / Tweaked  already here and the same       -> skipped
# Links (junctions, symbolic links) inside a folder on THIS PC, found without
# following any. Robocopy would write through them, so the backup's folder or
# file at the same place is left out of the copy: the result is the /XD and
# /XF arguments, and how many files of the backup that leaves out.
$maxLinks = 100
function DestLinks {
  param($pp)
  $res = @{ args = @(); count = 0; files = [int64]0; tooMany = $false }
  if (-not (Test-Path -LiteralPath $pp.dest -PathType Container)) { return $res }
  $root = $pp.dest.TrimEnd('\', '/')
  $dirs = @(); $files = @()
  $stack = New-Object System.Collections.Stack
  $stack.Push($pp.dest)
  while ($stack.Count) {
    $d = $stack.Pop()
    $kids = Safe { ([IO.DirectoryInfo]$d).GetFileSystemInfos() }
    foreach ($c in @($kids)) {
      if (-not $c) { continue }
      if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        $rel = $c.FullName.Substring($root.Length).TrimStart('\', '/')
        if (-not $rel) { continue }
        # Only a place the backup has something for matters.
        $src = Join-Path $pp.src $rel
        if (-not (Test-Path -LiteralPath $src)) { continue }
        # Left out by what it is in the backup (a folder or a file).
        if (Test-Path -LiteralPath $src -PathType Container) { $dirs += $src } else { $files += $src }
        $res.count++
        continue
      }
      if ($c -is [IO.DirectoryInfo]) { $stack.Push($c.FullName) }
    }
  }
  if ($res.count -gt $maxLinks) { $res.tooMany = $true; return $res }
  foreach ($x in $dirs) { if (Test-Path -LiteralPath $x -PathType Container) { $res.files += (CountFiles $x -Pst:$pp.pst) } }
  foreach ($x in $files) {
    $fi = Safe { Get-Item -LiteralPath $x -Force -ErrorAction Stop }
    if ($fi -and -not $fi.PSIsContainer -and -not ($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -and (-not $pp.pst -or $fi.Extension -eq '.pst')) { $res.files++ }
  }
  if ($dirs.Count) { $res.args += @('/XD') + $dirs }
  if ($files.Count) { $res.args += @('/XF') + $files }
  return $res
}
# True when no folder on the way from $base down to $path (both on this PC)
# is a link.
function NoLinkBelow {
  param([string]$base, [string]$path)
  $p = $base.TrimEnd('\', '/')
  if ($path.TrimEnd('\', '/') -eq $p) { return $true }
  if (-not (Inside $path $base)) { return $false }
  foreach ($s in (Segs $path.Substring($p.Length))) {
    $p = Join-Path $p $s
    if ((Test-Path -LiteralPath $p) -and (IsLink $p)) { return $false }
  }
  return $true
}

function ListOnly {
  param($pp)
  $res = @{ newC = [int64]0; same = [int64]0; newerPc = [int64]0; olderPc = [int64]0; bytes = [int64]0; names = (New-Object System.Collections.Generic.List[string]); known = $false; code = $null }
  if (-not (Test-Path -LiteralPath $pp.src -PathType Container)) { $res.known = $true; return $res }
  $rc = @($pp.src, $pp.dest)
  if ($pp.pst) { $rc += '*.pst' }
  $rc += @('/L', '/E', '/XO', '/XJ', '/V', '/FP', '/NDL', '/NJH', '/NJS', '/NP', '/BYTES', '/R:0', '/W:0')
  if ($pp.excl) { $rc += $pp.excl }
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $lines = & robocopy.exe @rc 2>&1
  $res.code = $LASTEXITCODE
  $ErrorActionPreference = $prev
  $srcRoot = $pp.src.TrimEnd('\', '/')
  foreach ($raw in @($lines)) {
    $m = [regex]::Match(('' + $raw), '^\s*(New File|Newer|Older|same|Changed|Tweaked)\s+(\d+)\s+(.+?)\s*$', 'IgnoreCase')
    if (-not $m.Success) { continue }
    $res.known = $true
    $tag = $m.Groups[1].Value.ToLowerInvariant()
    $size = [int64]$m.Groups[2].Value
    switch ($tag) {
      'new file' { $res.newC++; $res.bytes += $size }
      'newer' { $res.olderPc++; $res.bytes += $size }
      'changed' { $res.olderPc++; $res.bytes += $size }
      'older' {
        $res.newerPc++
        $f = $m.Groups[3].Value
        if ($f.StartsWith($srcRoot, [StringComparison]::OrdinalIgnoreCase)) { $f = $f.Substring($srcRoot.Length).TrimStart('\', '/') }
        $res.names.Add($f)
      }
      default { $res.same++ }
    }
  }
  # Nothing listed at all (an empty folder) is still a known answer.
  if (-not $res.known -and $res.code -lt 8) { $res.known = (@($lines | Where-Object { ('' + $_).Trim() }).Count -eq 0) }
  return $res
}

$out = [ordered]@{ ok = $true; action = $Action; perItem = @(); newerNames = @(); newerCount = [int64]0; needBytes = [int64]0; freeBytes = $null; known = $true }
$checked = @()
foreach ($pr in $pairs) {
  if (-not $pr) { continue }
  $pp = PairPaths $pr
  if (-not $pp) { throw ('A folder to restore is not safe to use, so nothing was copied. Go back to step 2 and choose the folders again.') }
  $checked += @{ pr = $pr; pp = $pp }
}

if ($Action -eq 'check') {
  Step 'Checking this PC against the backup'
  $names = New-Object System.Collections.Generic.List[string]
  foreach ($c in $checked) {
    $lk = DestLinks $c.pp
    if ($lk.tooMany) { throw ('A folder on this PC has more than ' + $maxLinks + ' links in it, so nothing was copied. Copy that folder by hand.') }
    $c.pp.excl = $lk.args
    $l = ListOnly $c.pp
    if (-not $l.known) { $out.known = $false }
    $out.perItem += [ordered]@{ item = ('' + $c.pr.item); newC = $l.newC; same = $l.same; newerPc = $l.newerPc; olderPc = $l.olderPc; bytes = $l.bytes }
    $out.needBytes += $l.bytes
    $out.newerCount += $l.newerPc
    foreach ($n in $l.names) { if ($names.Count -lt $maxNames) { $names.Add(('' + $c.pr.label) + '\' + $n) } }
  }
  $out.newerNames = @($names)
  $out.freeBytes = FreeBytes
} elseif ($Action -eq 'copy') {
  $i = 0
  $total = [int64]0
  foreach ($c in $checked) {
    $i++
    $pr = $c.pr; $pp = $c.pp
    $label = '' + $pr.label
    $nas = CountFiles $pp.src -Pst:$pp.pst
    $res = [ordered]@{ item = ('' + $pr.item); nas = $nas; pc = [int64]0; keptNewer = [int64]0; olderSaved = [int64]0; ok = $true; code = $null }
    if (-not (Test-Path -LiteralPath $pp.src -PathType Container)) {
      Step ($label + ': not in the backup on the NAS')
      $res.ok = $false
      $out.perItem += $res
      continue
    }
    # Links already inside the folder on this PC: never written through.
    $lk = DestLinks $pp
    if ($lk.tooMany) {
      Step ($label + ': not copied, the folder on this PC has more than ' + $maxLinks + ' links in it')
      $res.ok = $false; $res.pc = $null
      $out.perItem += $res
      continue
    }
    $pp.excl = $lk.args
    # Files newer on this PC: kept. Their backup copies go to one side if asked.
    $before = ListOnly $pp
    $res.keptNewer = $before.newerPc
    if ($pp.older -and $before.newerPc -gt 0) {
      foreach ($rel in $before.names) {
        if (-not $rel) { continue }
        $from = Join-Path $pp.src $rel
        $to = Join-Path $pp.older $rel
        if (-not (Inside $from $pp.src) -or -not (Inside $to $pp.older)) { continue }
        if (Test-Path -LiteralPath $to) { continue }
        if (-not (NoLinkBelow $pp.older (Split-Path -Parent $to))) { continue }
        $ok = Safe {
          New-Item -ItemType Directory -Path (Split-Path -Parent $to) -Force -ErrorAction Stop | Out-Null
          [IO.File]::Copy($from, $to, $false)
          (Get-Item -LiteralPath $to -Force).LastWriteTimeUtc = (Get-Item -LiteralPath $from -Force).LastWriteTimeUtc
          $true
        }
        if ($ok) { $res.olderSaved++ }
      }
    }
    Step ($label + ': copying')
    Safe { New-Item -ItemType Directory -Path $pp.dest -Force -ErrorAction Stop | Out-Null }
    $rc = @($pp.src, $pp.dest)
    if ($pp.pst) { $rc += '*.pst' }
    $rc += @('/E', '/XO', '/XJ', '/R:1', '/W:1', '/MT:8', '/COPY:DAT', '/DCOPY:DAT', '/NP', '/NFL', '/NDL', '/NJH', '/BYTES')
    if ($pp.excl) { $rc += $pp.excl }
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $null = & robocopy.exe @rc 2>&1
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    $res.code = $code
    if ($code -ge 8) { $res.ok = $false }
    # What is on this PC now, of the backup's files: everything except what a
    # list-only run would still copy as new.
    # Files left out because their place on this PC is a link are not there.
    $after = ListOnly $pp
    $res.pc = [Math]::Max([int64]0, [int64]($nas - $after.newC - $lk.files))
    if (-not $after.known) { $res.pc = $null; $out.known = $false }
    if ($lk.count -gt 0) {
      Step ($label + ': ' + $lk.count + ' place' + $(if ($lk.count -eq 1) { ' is a link' } else { 's are links' }) + ' on this PC, so nothing was copied into ' + $(if ($lk.count -eq 1) { 'it' } else { 'them' }))
      if ($lk.files -gt 0) { $res.ok = $false }
    }
    $total += [int64]$res.pc
    $extra = ''
    if ($res.keptNewer -gt 0) { $extra = ' (' + $res.keptNewer + ' newer on this PC kept)' }
    Step ($label + ': ' + $res.pc + ' files' + $extra)
    $out.perItem += $res
  }
  $out.total = $total
  # Microsoft Defender scan of every folder that was restored to.
  $out.scan = [ordered]@{ ran = $false; available = $false; threats = $false; folders = 0 }
  if ($req.scan -eq $true) {
    $mp = Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe'
    if ($env:ProgramFiles -and (Test-Path -LiteralPath $mp)) {
      $out.scan.available = $true
      $dirs = @($checked | ForEach-Object { $_.pp.dest } | Where-Object { Test-Path -LiteralPath $_ -PathType Container } | Select-Object -Unique)
      foreach ($d in $dirs) {
        Step ('Scanning with Microsoft Defender: ' + ($out.scan.folders + 1) + ' of ' + $dirs.Count)
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $null = & $mp -Scan -ScanType 3 -File $d 2>&1
        $code = $LASTEXITCODE
        $ErrorActionPreference = $prev
        $out.scan.folders++
        # 2: threats were found (Defender deals with them as it is set to).
        if ($code -eq 2) { $out.scan.threats = $true }
      }
      $out.scan.ran = $true
    }
  }
  $out.freeBytes = FreeBytes
} else {
  $out.ok = $false
  $out.error = 'Unknown action.'
}

if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } }
$out | ConvertTo-Json -Depth 6 -Compress
