# TM Toolset - junk cleanup (CCleaner-style). Two modes:
#   -Mode scan            -> measure reclaimable space per category (no changes)
#   -Mode clean -Ids a,b  -> delete the chosen categories, report space freed
# Only well-known safe junk is touched. Files in use are skipped.

param([string]$Mode = 'scan', [string]$Ids = '')

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
trap {
  $e = [ordered]@{ mode = $Mode; error = "$($_.Exception.Message)"; line = $_.InvocationInfo.ScriptLineNumber }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}

function Get-Cats {
  $c = @()
  $c += @{ id = 'user-temp';    label = 'User temporary files';              type = 'contents'; paths = @("$env:TEMP") }
  $c += @{ id = 'win-temp';     label = 'Windows temporary files';           type = 'contents'; paths = @("$env:SystemRoot\Temp") }
  $c += @{ id = 'win-update';   label = 'Windows Update cache';              type = 'contents'; paths = @("$env:SystemRoot\SoftwareDistribution\Download") }
  $c += @{ id = 'wer';          label = 'Windows error reports';             type = 'contents'; paths = @("$env:LOCALAPPDATA\Microsoft\Windows\WER", "$env:ProgramData\Microsoft\Windows\WER") }
  $c += @{ id = 'prefetch';     label = 'Prefetch data (rebuilds itself)';   type = 'contents'; paths = @("$env:SystemRoot\Prefetch") }
  $c += @{ id = 'thumbnails';   label = 'Thumbnail & icon cache';            type = 'glob';     paths = @("$env:LOCALAPPDATA\Microsoft\Windows\Explorer\thumbcache_*.db", "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\iconcache_*.db") }
  $c += @{ id = 'browser-cache'; label = 'Browser caches (Chrome, Edge, Firefox)'; type = 'glob'; paths = @("$env:LOCALAPPDATA\Google\Chrome\User Data\*\Cache\*", "$env:LOCALAPPDATA\Microsoft\Edge\User Data\*\Cache\*", "$env:LOCALAPPDATA\Mozilla\Firefox\Profiles\*\cache2\*") }
  $c += @{ id = 'recycle-bin';  label = 'Recycle Bin';                        type = 'recycle'; paths = @() }
  return $c
}

# The items a category covers, one level only: the contents of each folder, or
# whatever each wildcard matches. Nothing here looks inside a sub-folder.
function Get-CatItems {
  param($cat)
  $items = @()
  foreach ($p in $cat.paths) {
    if ($cat.type -eq 'glob') {
      $items += @(Get-Item -Path $p -Force -ErrorAction SilentlyContinue)
    } elseif (Test-Path -LiteralPath $p) {
      $items += @(Get-ChildItem -LiteralPath $p -Force -ErrorAction SilentlyContinue)
    }
  }
  return $items
}

# A junction or symbolic link. These are never followed: Windows PowerShell 5.1
# would otherwise count, and delete, whatever the link points at.
function Test-Link {
  param($item)
  return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Measure-Cat {
  param($cat)
  $sum = [int64]0; $cnt = 0
  if ($cat.type -eq 'recycle') {
    foreach ($d in (Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue)) {
      $rb = Join-Path $d.Root '$Recycle.Bin'
      if (Test-Path $rb) { Get-ChildItem -LiteralPath $rb -Force -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $sum += [int64]$_.Length; $cnt++ } }
    }
  } else {
    $todo = New-Object System.Collections.Stack
    foreach ($i in (Get-CatItems $cat)) { if ($i) { $todo.Push($i) } }
    while ($todo.Count -gt 0) {
      $i = $todo.Pop()
      if (Test-Link $i) { continue }
      if ($i.PSIsContainer) {
        foreach ($ch in @(Get-ChildItem -LiteralPath $i.FullName -Force -ErrorAction SilentlyContinue)) { if ($ch) { $todo.Push($ch) } }
      } else {
        $sum += [int64]$i.Length; $cnt++
      }
    }
  }
  return @{ bytes = $sum; count = $cnt }
}

# Deletes one file or folder. A link is removed as a link and its target is
# left alone; a real folder is emptied the same way, level by level, and then
# removed. -Recurse is never used, so nothing outside the folder can be reached.
function Remove-Tree {
  param($item)
  if (-not $item) { return }
  if ($item.PSIsContainer) {
    if (-not (Test-Link $item)) {
      foreach ($ch in @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue)) { Remove-Tree $ch }
      # A read-only folder cannot be removed until the flag is cleared.
      if ($item.Attributes -band [IO.FileAttributes]::ReadOnly) { Safe { $item.Attributes = [IO.FileAttributes]::Directory } }
    }
    # Removes an empty folder, or just the link. It fails, harmlessly, when a
    # file inside was in use and is still there.
    Safe { [IO.Directory]::Delete($item.FullName, $false) }
  } else {
    Safe { Remove-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue }
  }
}

function Clean-Cat {
  param($cat)
  if ($cat.type -eq 'recycle') {
    Safe { Clear-RecycleBin -Force -ErrorAction SilentlyContinue }
    return
  }
  foreach ($i in (Get-CatItems $cat)) { Remove-Tree $i }
}

$out = [ordered]@{ mode = $Mode }

if ($Mode -eq 'clean') {
  $wanted = @(($Ids -split ',') | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -gt 0 })
  $cleaned = @(); $total = [int64]0
  foreach ($c in (Get-Cats)) {
    if ($wanted -notcontains $c.id) { continue }
    Step "Cleaning $($c.label)..."
    $before = [int64](Measure-Cat $c)['bytes']
    Clean-Cat $c
    # Measure AGAIN and report the delta actually reclaimed: files that are
    # locked / in use (open browser caches, thumbcache, in-use temp) are not
    # deleted and must not be counted as freed.
    $after = [int64](Measure-Cat $c)['bytes']
    $freed = [int64]([math]::Max(0, $before - $after))
    $total += $freed
    $cleaned += [ordered]@{ id = $c.id; label = $c.label; freedBytes = $freed }
  }
  $out.cleaned = @($cleaned)
  $out.totalFreed = [int64]$total
  Step 'Done.'
  $out | ConvertTo-Json -Depth 5 -Compress
  exit 0
}

# scan
$cats = @(); $total = [int64]0
foreach ($c in (Get-Cats)) {
  Step "Measuring $($c.label)..."
  $m = Measure-Cat $c
  # Indexer, not .bytes/.count: .count on a hashtable resolves to .Count (=2).
  $total += [int64]$m['bytes']
  $cats += [ordered]@{ id = $c.id; label = $c.label; bytes = [int64]$m['bytes']; count = [int]$m['count'] }
}
$out.categories = @($cats)
$out.totalBytes = [int64]$total
Step 'Done.'
$out | ConvertTo-Json -Depth 5 -Compress
