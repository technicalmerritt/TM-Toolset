# TM Toolset - File-system check (read-only; shown as "File-system check" on
# the Issue Scanner tab, not to be confused with Drive Health's Surface read test). Needs admin.
# Runs Repair-Volume -Scan on each fixed volume (the online equivalent of
# chkdsk /scan) and reports whether errors were found. Makes no repairs.
#
# Only this PC's own volumes are checked. A volume on an external disk (USB,
# SD, MMC or 1394: often a customer's drive in a caddy) is left out and named
# in skippedExternal, so its result is never shown as part of this PC. A volume
# whose disk could not be worked out is still checked.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

# The same rule as the Issue Scanner collector and the Drives tab: the disk
# Windows runs from is never external; a disk on USB, SD, MMC or 1394 is; a
# disk whose bus Windows did not give is unknown ($null); anything else is
# part of this PC.
function Get-External { param([bool]$IsSystem, $Bus)
  if ($IsSystem) { return $false }
  $b = "$Bus".Trim().ToUpperInvariant()
  if (-not $b -or $b -eq 'UNKNOWN') { return $null }
  if (@('USB', 'SD', 'MMC', '1394') -contains $b) { return $true }
  return $false
}

$out = [ordered]@{}
$out.generatedAt = (Get-Date).ToString('o')

$admin = Safe {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
$out.isAdmin = [bool]$admin

# Disk number -> bus, and the number of the disk Windows runs from.
$busOfDisk = @{}
try { foreach ($d in @(Get-PhysicalDisk -ErrorAction Stop)) { $busOfDisk["$($d.DeviceId)"] = "$($d.BusType)" } } catch { $busOfDisk = @{} }
$sysLetter = ("$env:SystemDrive").TrimEnd(':').ToUpperInvariant()
$sysDisk = $null
try { if ($sysLetter) { $sysDisk = "$((Get-Partition -DriveLetter $sysLetter -ErrorAction Stop).DiskNumber)" } } catch { $sysDisk = $null }

# Lists are built here and assigned as @(...): returned from a script block,
# PowerShell would turn a one-item list into a bare object.
$results = @()
$skipped = @()
$vols = @()
try { $vols = @(Get-Volume -ErrorAction Stop | Where-Object { $_.DriveLetter -and $_.DriveType -eq 'Fixed' }) } catch { $vols = @() }
foreach ($v in $vols) {
  $letter = "$($v.DriveLetter)".ToUpperInvariant()
  $ext = $null
  if ($letter -eq $sysLetter) { $ext = $false }
  else {
    $dn = $null
    try { $dn = "$((Get-Partition -DriveLetter $letter -ErrorAction Stop).DiskNumber)" } catch { $dn = $null }
    if ($dn -and $busOfDisk.ContainsKey($dn)) { $ext = Get-External ($null -ne $sysDisk -and $dn -eq $sysDisk) $busOfDisk[$dn] }
  }
  if ($ext -eq $true) { $skipped += "$letter`:"; continue }
  Step "Scanning $letter`: (this can take a while)"
  $r = Safe { "$(Repair-Volume -DriveLetter $letter -Scan -ErrorAction SilentlyContinue)" }
  if (-not $r) { $r = 'Unknown' }
  $results += [ordered]@{
    drive  = "$letter`:"
    label  = "$($v.FileSystemLabel)"
    fs     = "$($v.FileSystem)"
    result = $r
  }
}
$out.volumes = @($results)
$out.skippedExternal = @($skipped)

Step 'Finishing up'
$out | ConvertTo-Json -Depth 5 -Compress
