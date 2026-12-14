# Boot drive: what kind of drive a letter is on. READ-ONLY, makes no changes.
# Output is one JSON document on stdout.
#
#   -Letter E     the drive TM Toolset is running from (or any letter to look at)
#
# "ventoy.detected" uses the same test as Ventoy's own installer: partition 1 starts
# at 1 MiB and partition 2 follows it directly and is exactly 32 MiB.

param([ValidatePattern('^[A-Za-z]$')][string]$Letter = 'C')

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Emit($obj) { $obj | ConvertTo-Json -Depth 5 -Compress }

try {
  $L = $Letter.ToUpper()
  $vol = Get-Volume -DriveLetter $L
  $part = Get-Partition -DriveLetter $L
  $disk = Get-Disk -Number $part.DiskNumber
  $parts = @(Get-Partition -DiskNumber $disk.Number | Sort-Object Offset)

  $ventoy = $false
  if ($parts.Count -ge 2) {
    $p1 = $parts[0]; $p2 = $parts[1]
    if ([int64]$p1.Offset -eq 1048576 -and [int64]$p2.Size -eq 33554432 -and [int64]$p2.Offset -eq ([int64]$p1.Offset + [int64]$p1.Size)) { $ventoy = $true }
  }

  Emit ([ordered]@{
    ok         = $true
    letter     = $L
    label      = "$($vol.FileSystemLabel)"
    fileSystem = "$($vol.FileSystem)"
    sizeGB     = [math]::Round($vol.Size / 1GB, 1)
    freeGB     = [math]::Round($vol.SizeRemaining / 1GB, 1)
    disk       = [ordered]@{
      number   = [int]$disk.Number
      model    = "$($disk.FriendlyName)".Trim()
      busType  = "$($disk.BusType)"
      sizeGB   = [math]::Round($disk.Size / 1GB, 1)
      isUsb    = ("$($disk.BusType)" -eq 'USB')
      isSystem = [bool]($disk.IsSystem -or $disk.IsBoot)
    }
    ventoy     = [ordered]@{ detected = $ventoy }
  })
} catch {
  Emit ([ordered]@{ ok = $false; error = "$($_.Exception.Message)" })
}
