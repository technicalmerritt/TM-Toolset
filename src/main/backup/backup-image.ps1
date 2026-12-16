# Stage 2 — full disk image, via the built-in Windows wbadmin. Captures all
# critical volumes (EFI/system/Windows) of THIS PC to the job's Image folder on
# the TrueNAS share, so it can be restored to a new SSD from Windows install
# media (System Image Recovery). Emits progress via @@STEP@@ and one JSON object.
#
# Credentials arrive via environment (TM_BK_USER / TM_BK_PASS). wbadmin itself
# requires -user/-password on its own command line for a network target (there is
# no way around that in wbadmin), but we never log them.
#
# Destination: \\<NasHost>\<Share>\<Base>\<Sub>\<this PC's name>\Image\<timestamp>
# (wbadmin then creates its own WindowsImageBackup\<ComputerName>\ beneath it.)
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

$u = $env:TM_BK_USER
$p = $env:TM_BK_PASS
$remote = "\\$NasHost\$Share"
$stamp = (Get-Date).ToString('yyyy-MM-dd_HHmmss')
$out = [ordered]@{ ok = $false; dest = $null; stamp = $stamp; exitCode = $null; error = $null }

# wbadmin must exist and we must be elevated.
$wb = Safe { (Get-Command wbadmin.exe -ErrorAction SilentlyContinue).Source }
if (-not $wb) { throw 'wbadmin is not available on this edition of Windows.' }
$admin = Safe {
  $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  (New-Object System.Security.Principal.WindowsPrincipal($id)).IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}
if (-not $admin) { throw 'A full disk image needs administrator rights — run the toolset as administrator.' }

# Pre-create the destination folder on the share (wbadmin writes under it).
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
$target = $remote
foreach ($seg in @($Base, $Sub, $env:COMPUTERNAME, 'Image', $stamp)) {
  if ($seg) { $target = Join-Path $target $seg }
}
Safe { New-Item -ItemType Directory -Path $target -Force | Out-Null }
$out.dest = $target
# Drop the mapping; wbadmin authenticates with its own -user/-password.
if ($mapped) { Safe { Remove-SmbMapping -RemotePath $remote -Force -ErrorAction SilentlyContinue | Out-Null }; $mapped = $false }

Step 'Starting image backup'
$wbArgs = @('start', 'backup', "-backupTarget:$target", '-allCritical', '-quiet')
if ($u) { $wbArgs += "-user:$u"; $wbArgs += "-password:$p" }

$lastPct = -1
$maxPct = -1
& $wb @wbArgs 2>&1 | ForEach-Object {
  $line = [string]$_
  $m = [regex]::Match($line, '(\d{1,3})%')
  if ($m.Success) {
    $pct = [int]$m.Groups[1].Value
    if ($pct -ne $lastPct) { $lastPct = $pct; Step ('Imaging ' + $pct + '%') }
    if ($pct -gt $maxPct) { $maxPct = $pct }
  } elseif ($line -match 'Overall progress|Creating a backup|successfully|completed') {
    Step ($line.Trim())
  }
}
$out.exitCode = $LASTEXITCODE
$out.ok = ($LASTEXITCODE -eq 0)
# How far wbadmin got (-1 = it never reported any progress). Once wbadmin has
# reported any progress it has started writing an image to the NAS, so a failed
# run is registered with a delete-by date like any other backup. wbadmin counts
# from 0% again for each volume, so the furthest it got on any volume is kept:
# a run that finished the EFI volume and stopped at 0% of C: has written to the NAS.
$out.progress = $lastPct
if ($maxPct -gt $out.progress) { $out.progress = $maxPct }
if (-not $out.ok) {
  $out.error = 'wbadmin exited with code ' + $LASTEXITCODE + '. Check the destination has space and the NAS account can write to it; see Windows Event Viewer > Applications and Services Logs > Microsoft > Windows > Backup for detail.'
}

$out | ConvertTo-Json -Compress
