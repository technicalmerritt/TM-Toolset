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
# PRIVACY: the names of files that could not be copied go back to the app in the
# JSON only, for the technician to see on screen. They are never written to a
# progress line, the manifest or any log.
param([string]$NasHost, [string]$Share, [string]$Base, [string]$Sub, [int]$KeepDays = 30, [string]$SkipExtensions = '')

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
  # how much: the app registers it with a delete-by date.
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

$u = $env:TM_BK_USER
$p = $env:TM_BK_PASS
$remote = "\\$NasHost\$Share"
$stamp = (Get-Date).ToString('yyyy-MM-dd_HHmmss')
if ($KeepDays -lt 1) { $KeepDays = 30 }
$out = [ordered]@{ ok = $false; dest = $null; stamp = $stamp; copied = @(); profiles = @(); missing = @(); totalBytes = [int64]0; totalFiles = [int64]0; errors = @(); error = $null; failedFiles = @(); failedCount = 0; extensionsSkipped = ($SkipExtensions -eq '1') }
# At most this many failed file names are sent back; failedCount has them all.
$maxFailedNames = 200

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

# Build the destination folder tree. The PC's name is part of it, so two PCs on
# one ticket never share a folder.
$jobRoot = $remote
foreach ($seg in @($Base, $Sub, $env:COMPUTERNAME, 'Files', $stamp)) {
  if ($seg) { $jobRoot = Join-Path $jobRoot $seg }
}
Safe { New-Item -ItemType Directory -Path $jobRoot -Force | Out-Null }
$out.dest = $jobRoot

# Known data folders to lift from each profile.
$folders = @('Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'Favorites', 'Links', 'Contacts', 'Saved Games')
# Mail + browser data (relative to the profile root).
$extra = @(
  @{ name = 'Outlook (local store)'; rel = 'AppData\Local\Microsoft\Outlook' },
  @{ name = 'Outlook Files';         rel = 'Documents\Outlook Files' },
  @{ name = 'Chrome profile';        rel = 'AppData\Local\Google\Chrome\User Data';         caches = $true },
  @{ name = 'Edge profile';          rel = 'AppData\Local\Microsoft\Edge\User Data';        caches = $true },
  @{ name = 'Firefox profiles';      rel = 'AppData\Roaming\Mozilla\Firefox\Profiles';      caches = $true }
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
# ERROR line is listed instead. Names are made relative to the folder copied.
function RoboFailures {
  param($lines, [string]$src, [string]$label, [int]$code)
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
  if ($list.Count -eq 0 -and $code -ge 8) { $list = $named }
  $outNames = @()
  foreach ($f in $list) {
    $rel = $f
    if ($src -and $f.StartsWith($src, [System.StringComparison]::OrdinalIgnoreCase)) { $rel = $f.Substring($src.Length).TrimStart('\', '/') }
    $outNames += ($label + ' \ ' + $rel)
  }
  return $outNames
}

function DoCopy {
  param([string]$label, [string]$src, [string]$dst, [switch]$SkipCaches, [switch]$CloudFolder, [switch]$Browser)
  if (-not (Test-Path -LiteralPath $src)) { return }
  Step ('Copying ' + $label)
  # /MT:16 = 16 parallel copy threads. Big speedup on many-small-file folders
  # (browser profiles, Documents) where per-file overhead dominates. Compatible
  # with /ZB and the quiet-output flags; exit-code semantics are unchanged.
  $rcArgs = @($src, $dst, '/E', '/ZB', '/MT:16', '/R:1', '/W:1', '/NP', '/NFL', '/NDL', '/NJH', '/NJS', '/BYTES')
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
  $failed = @(RoboFailures $rcOut $src $label $code)
  if ($failed.Count) {
    $out.failedCount += $failed.Count
    foreach ($n in $failed) { if (@($out.failedFiles).Count -lt $maxFailedNames) { $out.failedFiles += $n } }
  }
  $out.copied += (@{ item = $label; bytes = $bytes; files = $files; ok = $ok })
  $out.totalBytes += $bytes
  $out.totalFiles += $files
  Step ('Copied ' + [math]::Round($out.totalBytes / 1GB, 2) + ' GB so far')
}

foreach ($prof in $profiles) {
  $pname = $prof.Name
  foreach ($f in $folders) {
    $src = Join-Path $prof.FullName $f
    $dst = Join-Path (Join-Path $jobRoot $pname) $f
    # The technician is told when one of the main folders is not where it is
    # expected (OneDrive backup or folder redirection moves them).
    if (($f -eq 'Desktop' -or $f -eq 'Documents' -or $f -eq 'Pictures') -and -not (Test-Path -LiteralPath $src)) { $out.missing += "$pname \ $f" }
    DoCopy ("$pname \ $f") $src $dst
  }
  foreach ($e in $extra) {
    $src = Join-Path $prof.FullName $e.rel
    $dst = Join-Path (Join-Path $jobRoot $pname) ($e.rel -replace '[\\/]', '_')
    if ($e.caches) { DoCopy ("$pname \ " + $e.name) $src $dst -SkipCaches -Browser }
    else { DoCopy ("$pname \ " + $e.name) $src $dst }
  }
  # OneDrive folders ("OneDrive", "OneDrive - Company"). With OneDrive backup
  # switched on, Desktop, Documents and Pictures live in here.
  $clouds = Safe { Get-ChildItem -LiteralPath $prof.FullName -Directory -Force -Filter 'OneDrive*' -ErrorAction SilentlyContinue }
  foreach ($od in @($clouds)) {
    if (-not $od) { continue }
    $dst = Join-Path (Join-Path $jobRoot $pname) $od.Name
    DoCopy ("$pname \ " + $od.Name) $od.FullName $dst -CloudFolder
  }
}

# Shared files: accounting packages keep their company files in Public\Documents.
foreach ($f in @('Documents', 'Desktop')) {
  $src = Join-Path 'C:\Users\Public' $f
  $dst = Join-Path (Join-Path $jobRoot 'Public') $f
  DoCopy ("Public \ $f") $src $dst
}

# Write a small manifest alongside the files for the technician.
Step 'Writing manifest'
Safe {
  $manifest = [ordered]@{
    job        = $Sub
    stamp      = $stamp
    machine    = $env:COMPUTERNAME
    takenAt     = (Get-Date).ToString('yyyy-MM-dd')
    deleteAfter = (Get-Date).AddDays($KeepDays).ToString('yyyy-MM-dd')
    totalBytes = $out.totalBytes
    totalFiles = $out.totalFiles
    items      = $out.copied
    missing    = $out.missing
    # Counts only: the names of files that failed are never written here.
    failedFiles = $out.failedCount
    extensionsLeftOut = $out.extensionsSkipped
  }
  $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $jobRoot '_manifest.json') -Encoding UTF8 -ErrorAction SilentlyContinue
}

$out.ok = ($out.totalFiles -gt 0 -and $out.errors.Count -eq 0)
if (-not $out.ok -and -not $out.error) {
  if ($out.totalFiles -le 0) { $out.error = 'Nothing was copied — no readable user data was found.' }
  elseif ($out.errors.Count) { $out.error = ($out.errors -join '; ') }
}

if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } }

$out | ConvertTo-Json -Depth 5 -Compress
