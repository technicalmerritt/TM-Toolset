# Boot drive: the USB drives plugged in, for the "Make a bootable stick" screen.
# READ-ONLY, makes no changes. Output is one JSON document on stdout.
#
# Only drives on the USB bus are listed; drives inside the PC never are. "removable"
# is true for a USB stick and false for a USB hard drive or SSD (Windows calls those
# fixed disks), which the app does not offer for erasing.
#
# "ventoy" uses the same test as Ventoy's own installer: partition 1 starts at 1 MiB
# and partition 2 follows it directly and is exactly 32 MiB.

#   -Only N    look at disk N alone and skip counting its files (the quick check made
#              immediately before a stick is written to)

param([int]$Only = -1)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Emit($obj) { $obj | ConvertTo-Json -Depth 6 -Compress }

try {
  $out = @()
  $drives = @(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue)
  foreach ($disk in @(Get-Disk | Where-Object { "$($_.BusType)" -eq 'USB' -and ($Only -lt 0 -or $_.Number -eq $Only) } | Sort-Object Number)) {
    # A disk with no partitions gives an empty list; a real failure is reported, so a
    # stick whose layout could not be read is never mistaken for a blank one.
    $parts = @(); $partsError = $false
    try { $parts = @(Get-Partition -DiskNumber $disk.Number -ErrorAction Stop | Sort-Object Offset) }
    catch { if ("$($_.CategoryInfo.Category)" -ne 'ObjectNotFound' -and "$($_.Exception.Message)" -notmatch 'No MSFT_Partition objects found') { $partsError = $true } }

    $ventoy = $false
    if ($parts.Count -ge 2) {
      $p1 = $parts[0]; $p2 = $parts[1]
      if ([int64]$p1.Offset -eq 1048576 -and [int64]$p2.Size -eq 33554432 -and [int64]$p2.Offset -eq ([int64]$p1.Offset + [int64]$p1.Size)) { $ventoy = $true }
    }

    $vols = @()
    foreach ($p in $parts) {
      if (-not $p.DriveLetter -or "$($p.DriveLetter)" -notmatch '^[A-Za-z]$') { continue }
      $L = "$($p.DriveLetter)".ToUpper()
      $v = $null
      try { $v = Get-Volume -DriveLetter $L } catch { }
      $items = $null
      if ($Only -lt 0) { try {
        $items = @(Get-ChildItem -LiteralPath "$($L):\" -Force -ErrorAction Stop | Where-Object { $_.Name -ne 'System Volume Information' -and $_.Name -ne '$RECYCLE.BIN' }).Count
      } catch { } }
      $vols += [ordered]@{
        letter     = $L
        first      = ($p.PartitionNumber -eq $parts[0].PartitionNumber)
        label      = if ($v) { "$($v.FileSystemLabel)" } else { '' }
        fileSystem = if ($v) { "$($v.FileSystem)" } else { '' }
        sizeBytes  = if ($v) { [int64]$v.Size } else { [int64]$p.Size }
        freeBytes  = if ($v) { [int64]$v.SizeRemaining } else { $null }
        items      = $items
      }
    }

    $wmi = $drives | Where-Object { $_.Index -eq $disk.Number } | Select-Object -First 1
    $media = if ($wmi) { "$($wmi.MediaType)" } else { '' }

    $out += [ordered]@{
      number     = [int]$disk.Number
      id         = "$($disk.Path)"
      model      = "$($disk.FriendlyName)".Trim()
      sizeBytes  = [int64]$disk.Size
      removable  = ($media -match 'Removable')
      mediaType  = $media
      isSystem   = [bool]($disk.IsSystem -or $disk.IsBoot)
      readOnly   = [bool]$disk.IsReadOnly
      offline    = [bool]$disk.IsOffline
      partitions = $parts.Count
      partsError = $partsError
      ventoy     = $ventoy
      volumes    = @($vols)
    }
  }
  Emit ([ordered]@{ ok = $true; disks = @($out) })
} catch {
  Emit ([ordered]@{ ok = $false; error = "$($_.Exception.Message)" })
}
