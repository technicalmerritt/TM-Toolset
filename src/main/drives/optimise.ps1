# Drive optimisation: TRIM for SSDs, defragmentation for hard drives, and the
# weekly Windows "Optimize Drives" task. Output is one JSON document on stdout.
#
#   -Action info                  read-only status for every drive letter
#   -Action analyse  -Letter C    fragmentation of a hard drive (read-only, admin)
#   -Action retrim   -Letter C    TRIM an SSD (Optimize-Volume -ReTrim, admin)
#   -Action defrag   -Letter D    defragment a hard drive (admin); never an SSD
#   -Action trimon                turn TRIM back on for the PC (admin)
#   -Action taskon                turn the weekly optimisation task back on (admin)
#
# The main process checks the drive letter and action before this runs.

param(
  [ValidateSet('info', 'analyse', 'retrim', 'defrag', 'trimon', 'taskon')][string]$Action = 'info',
  [ValidatePattern('^[A-Za-z]?$')][string]$Letter = ''
)

$ErrorActionPreference = 'Stop'
$TaskPath = '\Microsoft\Windows\Defrag\'
$TaskName = 'ScheduledDefrag'

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# 0 = TRIM on, 1 = off. Null when fsutil gives no answer (not a supported filesystem).
function Get-TrimState {
  $text = (& fsutil behavior query DisableDeleteNotify 2>&1) -join "`n"
  $ntfs = [regex]::Match($text, 'NTFS\s+DisableDeleteNotify\s*=\s*([01])')
  $refs = [regex]::Match($text, 'ReFS\s+DisableDeleteNotify\s*=\s*([01])')
  return [ordered]@{
    ntfsOn = if ($ntfs.Success) { $ntfs.Groups[1].Value -eq '0' } else { $null }
    refsOn = if ($refs.Success) { $refs.Groups[1].Value -eq '0' } else { $null }
  }
}

function Get-WeeklyTask {
  try {
    $t = Get-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop
    $i = Get-ScheduledTaskInfo -TaskPath $TaskPath -TaskName $TaskName -ErrorAction SilentlyContinue
    $last = if ($i -and $i.LastRunTime -and $i.LastRunTime.Year -gt 2000) { $i.LastRunTime.ToString('o') } else { $null }
    return [ordered]@{ found = $true; enabled = ("$($t.State)" -ne 'Disabled'); state = "$($t.State)"; lastRun = $last }
  } catch {
    return [ordered]@{ found = $false; enabled = $null; state = 'not found'; lastRun = $null }
  }
}

# Fragmentation from `defrag X: /A`. The report ends with a line like
# "Average fragmentation is 12%" on current Windows. Null when it can't be read.
function Get-Fragmentation([string]$L) {
  $text = (& defrag "$($L):" /A 2>&1) -join "`n"
  $m = [regex]::Match($text, 'Average fragmentation is\s+(\d{1,3})\s*%', 'IgnoreCase')
  if ($m.Success) { return [int]$m.Groups[1].Value }
  $m2 = [regex]::Match($text, 'fragmented[^\r\n]*?(\d{1,3})\s*%', 'IgnoreCase')
  if ($m2.Success) { return [int]$m2.Groups[1].Value }
  return $null
}

# Media type for each drive letter: SSD, HDD or Unspecified.
function Get-MediaByLetter {
  $map = @{}
  foreach ($v in @(Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -and $_.DriveType -eq 'Fixed' })) {
    $media = 'Unknown'
    try {
      $part = Get-Partition -DriveLetter $v.DriveLetter -ErrorAction Stop
      $disk = Get-Disk -Number $part.DiskNumber -ErrorAction Stop
      $pd = Get-PhysicalDisk -ErrorAction SilentlyContinue | Where-Object { $_.DeviceId -eq $disk.Number } | Select-Object -First 1
      if ($pd -and "$($pd.MediaType)" -in @('SSD', 'HDD')) { $media = "$($pd.MediaType)" }
    } catch { }
    $map["$($v.DriveLetter)"] = [ordered]@{ media = $media; label = "$($v.FileSystemLabel)"; sizeGB = [math]::Round($v.Size / 1GB, 1); freeGB = [math]::Round($v.SizeRemaining / 1GB, 1) }
  }
  return $map
}

function Emit($obj) { $obj | ConvertTo-Json -Depth 6 -Compress }

try {
  $admin = Test-Admin
  if ($Action -eq 'info') {
    $task = Get-WeeklyTask
    $trim = Get-TrimState
    $vols = @()
    $media = Get-MediaByLetter
    foreach ($k in ($media.Keys | Sort-Object)) {
      $m = $media[$k]
      $vols += [ordered]@{ letter = $k; media = $m.media; label = $m.label; sizeGB = $m.sizeGB; freeGB = $m.freeGB }
    }
    Emit ([ordered]@{ ok = $true; isAdmin = $admin; trim = $trim; weeklyTask = $task; volumes = $vols })
    return
  }

  if ($Action -eq 'trimon' -or $Action -eq 'taskon') {
    if (-not $admin) { Emit ([ordered]@{ ok = $false; error = 'Run TM Toolset as administrator to change this.' }); return }
    if ($Action -eq 'trimon') {
      & fsutil behavior set DisableDeleteNotify 0 | Out-Null
      Emit ([ordered]@{ ok = $true; trim = (Get-TrimState) })
    } else {
      Enable-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop | Out-Null
      Emit ([ordered]@{ ok = $true; weeklyTask = (Get-WeeklyTask) })
    }
    return
  }

  # Everything below is about one drive letter.
  if (-not $Letter) { Emit ([ordered]@{ ok = $false; error = 'No drive chosen.' }); return }
  $L = $Letter.ToUpper()
  $media = (Get-MediaByLetter)[$L]
  if (-not $media) { Emit ([ordered]@{ ok = $false; error = "Drive $L`: was not found." }); return }

  if ($Action -eq 'analyse') {
    if (-not $admin) { Emit ([ordered]@{ ok = $false; error = 'Run TM Toolset as administrator to check fragmentation.' }); return }
    if ($media.media -eq 'SSD') { Emit ([ordered]@{ ok = $false; error = "Drive $L`: is an SSD. Fragmentation doesn't apply: use TRIM instead." }); return }
    $frag = Get-Fragmentation $L
    $err = $null
    if ($null -eq $frag) { $err = "Couldn't read the fragmentation of drive $L`:." }
    Emit ([ordered]@{ ok = ($null -ne $frag); letter = $L; fragPct = $frag; error = $err })
    return
  }

  if (-not $admin) { Emit ([ordered]@{ ok = $false; error = 'Run TM Toolset as administrator to optimise drives.' }); return }

  if ($Action -eq 'retrim') {
    if ($media.media -ne 'SSD') { Emit ([ordered]@{ ok = $false; error = "Drive $L`: isn't an SSD, so TRIM doesn't apply." }); return }
    Optimize-Volume -DriveLetter $L -ReTrim -ErrorAction Stop | Out-Null
    Emit ([ordered]@{ ok = $true; letter = $L; action = 'retrim' })
    return
  }

  if ($Action -eq 'defrag') {
    if ($media.media -eq 'SSD') { Emit ([ordered]@{ ok = $false; error = "Drive $L`: is an SSD. It is never defragmented; use TRIM." }); return }
    if ($media.media -ne 'HDD') { Emit ([ordered]@{ ok = $false; error = "Couldn't tell whether drive $L`: is a hard drive, so it was not defragmented." }); return }
    Optimize-Volume -DriveLetter $L -Defrag -ErrorAction Stop | Out-Null
    Emit ([ordered]@{ ok = $true; letter = $L; action = 'defrag' })
    return
  }
} catch {
  Emit ([ordered]@{ ok = $false; error = ("$($_.Exception.Message)").Trim() })
}
