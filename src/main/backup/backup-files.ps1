# Stage 1 — customer files. Copies the important user-data folders from every
# real profile on THIS PC to the job's folder on the TrueNAS share, using
# robocopy. Emits progress via @@STEP@@ and one JSON manifest on stdout.
#
# Credentials arrive via environment (TM_BK_USER / TM_BK_PASS) so they never
# appear on the command line. The destination is:
#   \\<NasHost>\<Share>\<Base>\<Sub>\Files\<timestamp>\<profile>\<folder>
param([string]$NasHost, [string]$Share, [string]$Base, [string]$Sub)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
trap {
  [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message)
  (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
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
$stamp = (Get-Date).ToString('yyyy-MM-dd_HHmm')
$out = [ordered]@{ ok = $false; dest = $null; stamp = $stamp; copied = @(); totalBytes = [int64]0; totalFiles = [int64]0; errors = @(); error = $null }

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

# Build the destination folder tree.
$jobRoot = $remote
foreach ($seg in @($Base, $Sub, 'Files', $stamp)) {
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
  @{ name = 'Chrome profile';        rel = 'AppData\Local\Google\Chrome\User Data' },
  @{ name = 'Edge profile';          rel = 'AppData\Local\Microsoft\Edge\User Data' },
  @{ name = 'Firefox profiles';      rel = 'AppData\Roaming\Mozilla\Firefox\Profiles' }
)
# Caches we never bother copying (huge, worthless to a customer).
$excludeDirs = @('Cache', 'Code Cache', 'GPUCache', 'Service Worker', 'ShaderCache', 'CacheStorage')

$skipProfiles = @('Public', 'Default', 'Default User', 'All Users', 'defaultuser0', 'WDAGUtilityAccount')
$profiles = Safe { Get-ChildItem -LiteralPath 'C:\Users' -Directory -ErrorAction SilentlyContinue | Where-Object { $skipProfiles -notcontains $_.Name } }
$profiles = @($profiles)

if (-not $profiles.Count) {
  $out.errors += 'No user profiles found under C:\Users.'
}

function DoCopy {
  param([string]$label, [string]$src, [string]$dst)
  if (-not (Test-Path -LiteralPath $src)) { return }
  Step ('Copying ' + $label)
  $xd = @()
  foreach ($d in $excludeDirs) { $xd += '/XD'; $xd += $d }
  # /MT:16 = 16 parallel copy threads. Big speedup on many-small-file folders
  # (browser profiles, Documents) where per-file overhead dominates. Compatible
  # with /ZB and the quiet-output flags; exit-code semantics are unchanged.
  $rcArgs = @($src, $dst, '/E', '/ZB', '/MT:16', '/R:1', '/W:1', '/XJ', '/NP', '/NFL', '/NDL', '/NJH', '/NJS', '/BYTES') + $xd
  Safe { & robocopy.exe @rcArgs | Out-Null }
  $code = $LASTEXITCODE
  $bytes = FolderBytes $dst
  $files = 0
  $fm = Safe { Get-ChildItem -LiteralPath $dst -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object }
  if ($fm) { $files = [int64]$fm.Count }
  $ok = ($code -lt 8)
  if (-not $ok) { $out.errors += ($label + ' — robocopy exit ' + $code) }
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
    DoCopy ("$pname \ $f") $src $dst
  }
  foreach ($e in $extra) {
    $src = Join-Path $prof.FullName $e.rel
    $dst = Join-Path (Join-Path $jobRoot $pname) ($e.rel -replace '[\\/]', '_')
    DoCopy ("$pname \ " + $e.name) $src $dst
  }
}

# Write a small manifest alongside the files for the technician.
Step 'Writing manifest'
Safe {
  $manifest = [ordered]@{
    job        = $Sub
    stamp      = $stamp
    machine    = $env:COMPUTERNAME
    totalBytes = $out.totalBytes
    totalFiles = $out.totalFiles
    items      = $out.copied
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
