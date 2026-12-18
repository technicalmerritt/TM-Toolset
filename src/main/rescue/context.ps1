# TM Rescue: this PC's serial number and model, and the labels of the lettered
# drives. READ-ONLY, makes no changes. Output is one JSON document on stdout.
#
# Uses WMI only (Win32_BIOS, Win32_ComputerSystem, Win32_LogicalDisk,
# Win32_LogicalDiskToPartition), which WinPE has with its WMI package; the
# Storage cmdlets may be missing there. Each part is read on its own, so one
# that fails leaves the others.

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Emit($obj) { $obj | ConvertTo-Json -Depth 5 -Compress }
function Clean([string]$s, [int]$max) {
  if ($null -eq $s) { return '' }
  $t = ($s -replace '[^\x20-\x7E]', ' ' -replace '\s+', ' ').Trim()
  if ($t.Length -gt $max) { $t = $t.Substring(0, $max) }
  return $t
}

$out = [ordered]@{ ok = $true; serial = ''; model = ''; maker = ''; drives = @() }

try {
  $bios = Get-CimInstance -ClassName Win32_BIOS | Select-Object -First 1
  $out.serial = Clean "$($bios.SerialNumber)" 60
} catch { }

try {
  $cs = Get-CimInstance -ClassName Win32_ComputerSystem | Select-Object -First 1
  $out.model = Clean "$($cs.Model)" 80
  $out.maker = Clean "$($cs.Manufacturer)" 60
} catch { }

try {
  $map = @{}
  try {
    foreach ($l in @(Get-CimInstance -ClassName Win32_LogicalDiskToPartition)) {
      $dep = "$($l.Dependent.DeviceID)"
      $ant = "$($l.Antecedent.DeviceID)"
      if ($ant -match 'Disk #(\d+)') { $map[$dep] = [int]$Matches[1] }
    }
  } catch { }
  $list = @()
  foreach ($d in @(Get-CimInstance -ClassName Win32_LogicalDisk)) {
    $id = "$($d.DeviceID)"
    if ($id -notmatch '^[A-Za-z]:$') { continue }
    $disk = -1
    if ($map.ContainsKey($id)) { $disk = $map[$id] }
    $list += [ordered]@{
      letter = $id.Substring(0, 1).ToUpper()
      label  = Clean "$($d.VolumeName)" 32
      fs     = Clean "$($d.FileSystem)" 12
      type   = [int]$d.DriveType
      disk   = [int]$disk
    }
  }
  $out.drives = $list
} catch { }

Emit $out
