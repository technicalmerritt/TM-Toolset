# Tests the TrueNAS backup target: can we reach the SMB share, is the base
# folder writable, and how much free space is there.
# Credentials arrive via environment (TM_BK_USER / TM_BK_PASS) so they never
# appear on the command line / process list. Emits one JSON object on stdout.
param([string]$NasHost, [string]$Share, [string]$Base)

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

$u = $env:TM_BK_USER
$p = $env:TM_BK_PASS
$remote = "\\$NasHost\$Share"
$out = [ordered]@{ ok = $false; reachable = $false; writable = $false; freeBytes = $null; totalBytes = $null; path = $remote; error = $null }

Step 'Connecting to NAS'
Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null }
$mapped = $false
try {
  if ($u) { New-SmbMapping -RemotePath $remote -UserName $u -Password $p -ErrorAction Stop | Out-Null }
  else { New-SmbMapping -RemotePath $remote -ErrorAction Stop | Out-Null }
  $mapped = $true
  $out.reachable = $true
} catch {
  $out.error = 'Could not connect: ' + $_.Exception.Message
}

if ($out.reachable) {
  $baseDir = if ($Base) { Join-Path $remote $Base } else { $remote }

  Step 'Checking backups folder'
  Safe { if (-not (Test-Path -LiteralPath $baseDir)) { New-Item -ItemType Directory -Path $baseDir -Force | Out-Null } }

  Step 'Testing write access'
  $probe = Join-Path $baseDir ('.tmwrite_' + [guid]::NewGuid().ToString('N') + '.tmp')
  try {
    Set-Content -LiteralPath $probe -Value 'tm' -ErrorAction Stop
    Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
    $out.writable = $true
  } catch {
    $out.error = 'Connected, but the folder is not writable: ' + $_.Exception.Message
  }

  Step 'Reading free space'
  Safe {
    Add-Type -ErrorAction Stop @"
using System;
using System.Runtime.InteropServices;
public static class TMDisk {
  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  public static extern bool GetDiskFreeSpaceEx(string lpDirectoryName, out ulong lpFreeBytesAvailable, out ulong lpTotalNumberOfBytes, out ulong lpTotalNumberOfFreeBytes);
}
"@
    $free = [uint64]0; $total = [uint64]0; $tfree = [uint64]0
    $dir = $baseDir
    if (-not $dir.EndsWith('\')) { $dir = $dir + '\' }
    if ([TMDisk]::GetDiskFreeSpaceEx($dir, [ref]$free, [ref]$total, [ref]$tfree)) {
      $out.freeBytes = [int64]$free
      $out.totalBytes = [int64]$total
    }
  }
}

$out.ok = ($out.reachable -and $out.writable)

if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null } }

$out | ConvertTo-Json -Compress
