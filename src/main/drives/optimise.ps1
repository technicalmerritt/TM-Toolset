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
# UTF-8 output, so Windows' own messages in other languages reach the app intact.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
$TaskPath = '\Microsoft\Windows\Defrag\'
$TaskName = 'ScheduledDefrag'

# Progress for the app (stderr; stdout carries only the final JSON).
function Step([string]$m) { try { [Console]::Error.WriteLine('@@STEP@@' + ($m -replace '[\r\n{}]', ' ')) } catch { } }

# Run a Windows command and return its text. In Windows PowerShell 5.1 a line on
# stderr would otherwise stop the script while $ErrorActionPreference is 'Stop'.
function Invoke-Native([scriptblock]$Block) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $text = (& $Block 2>&1 | ForEach-Object { "$_" }) -join "`n"; return [ordered]@{ text = $text; code = $LASTEXITCODE } }
  catch { return [ordered]@{ text = "$($_.Exception.Message)"; code = -1 } }
  finally { $ErrorActionPreference = $old }
}

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# 0 = TRIM on, 1 = off. Null when fsutil gives no answer (not a supported filesystem).
function Get-TrimState {
  $text = (Invoke-Native { fsutil behavior query DisableDeleteNotify }).text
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

# Fragmentation of a hard drive. First Windows' own analysis through WMI
# (Win32_Volume.DefragAnalysis: numbers, the same in every Windows language);
# if that fails, the text report of `defrag X: /A` ("Total fragmented space = N%").
function Get-Fragmentation([string]$L) {
  try {
    $vol = Get-CimInstance -ClassName Win32_Volume -Filter "DriveLetter='$($L):'" -ErrorAction Stop | Select-Object -First 1
    if ($vol) {
      $r = Invoke-CimMethod -InputObject $vol -MethodName DefragAnalysis -ErrorAction Stop
      if ($r -and $r.ReturnValue -eq 0 -and $r.DefragAnalysis) {
        # FilePercentFragmentation is the documented figure since Vista
        # (TotalPercentFragmentation is no longer filled in).
        $pct = $r.DefragAnalysis.FilePercentFragmentation
        $rec = [bool]$r.DefragRecommended
        # 0% while Windows still recommends a defrag doesn't add up: use the text report instead.
        if ($null -ne $pct -and -not ($pct -eq 0 -and $rec)) { return [ordered]@{ pct = [int]$pct; recommended = $rec; source = 'wmi' } }
      }
    }
  } catch { }
  $text = (Invoke-Native { defrag "$($L):" /A }).text
  foreach ($re in @('Total fragmented space\s*=\s*(\d{1,3})\s*%', 'Average fragmentation is\s+(\d{1,3})\s*%', 'fragmented[^\r\n]*?(\d{1,3})\s*%')) {
    $m = [regex]::Match($text, $re, 'IgnoreCase')
    if ($m.Success) { return [ordered]@{ pct = [int]$m.Groups[1].Value; recommended = $null; source = 'defrag' } }
  }
  return $null
}

# When Windows last optimised each drive: the storage optimiser writes event 258
# to the Application log for every run ("...completed retrim on Windows (C:)",
# "...completed defragmentation on Data (D:)"). Analysis-only runs are skipped.
function Get-LastOptimised([hashtable]$Media) {
  $out = @{}
  try {
    $events = Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Microsoft-Windows-Defrag'; Id = 258 } -MaxEvents 400 -ErrorAction Stop
  } catch { return $out }
  foreach ($e in $events) {
    $msg = "$($e.Message)"
    $m = [regex]::Match($msg, '\(([A-Za-z]):\)')
    if (-not $m.Success) { continue }
    $L = $m.Groups[1].Value.ToUpper()
    if ($out.ContainsKey($L)) { continue }   # newest first
    # The event names the volume as "Label (X:)". If the label doesn't match the drive in
    # front of us, it was another disk that had this letter (e.g. an earlier customer drive).
    $label = if ($Media -and $Media[$L]) { "$($Media[$L].label)" } else { '' }
    if ($label -and $msg -notmatch ([regex]::Escape($label) + '\s*\(' + $L + ':\)')) { continue }
    # Only runs positively identified as TRIM or defragmentation count. Anything else
    # (analysis, slab consolidation, wording in another language) is not reported.
    $kind = if ($msg -match '(?i)re-?trim') { 'trim' } elseif ($msg -match '(?i)defragment') { 'defrag' } else { $null }
    if (-not $kind) { continue }
    $out[$L] = [ordered]@{ when = $e.TimeCreated.ToString('o'); kind = $kind }
  }
  return $out
}

# The "Last run" date that Defragment and Optimize Drives (dfrgui) shows. The optimiser
# keeps it per volume in HKLM\SOFTWARE\Microsoft\Dfrg\Statistics\Volume{GUID}\LastRunTime
# as a 16-byte SYSTEMTIME (UTC), readable without admin. It is written by every optimiser
# run (scheduled maintenance, dfrgui, Optimize-Volume, this app), unlike event 258, which
# is missing on some PCs. All zeros = never run. Returns letter -> UTC [datetime].
function Get-DfrgLastRun {
  $out = @{}
  $root = 'HKLM:\SOFTWARE\Microsoft\Dfrg\Statistics'
  $byGuid = @{}
  foreach ($v in @(Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -and $_.Path })) {
    $g = [regex]::Match("$($v.Path)", 'Volume\{[0-9A-Fa-f-]+\}')
    if ($g.Success) { $byGuid[$g.Value.ToLower()] = "$($v.DriveLetter)".ToUpper() }
  }
  foreach ($k in @(Get-ChildItem $root -ErrorAction SilentlyContinue)) {
    $L = $byGuid["$($k.PSChildName)".ToLower()]
    if (-not $L) { continue }
    try {
      $b = [byte[]](Get-ItemProperty -Path $k.PSPath -Name LastRunTime -ErrorAction Stop).LastRunTime
      if (-not $b -or $b.Length -lt 16) { continue }
      $w = 0..7 | ForEach-Object { [int][BitConverter]::ToUInt16($b, $_ * 2) }
      if ($w[0] -lt 2000) { continue }
      $out[$L] = New-Object DateTime ($w[0], $w[1], $w[3], $w[4], $w[5], $w[6], $w[7], [DateTimeKind]::Utc)
    } catch { }
  }
  return $out
}

# Last optimiser run per letter: the dfrgui date, labelled TRIM / defragmented when an
# event 258 for that drive is within 10 minutes of it. Falls back to the event alone.
function Get-LastRun([hashtable]$Media) {
  $events = Get-LastOptimised $Media
  $reg = Get-DfrgLastRun
  $out = @{}
  foreach ($L in @($reg.Keys) + @($events.Keys) | Select-Object -Unique) {
    $ev = $events[$L]
    if ($reg.ContainsKey($L)) {
      $kind = $null
      if ($ev) { try { if ([math]::Abs(([datetime]::Parse($ev.when).ToUniversalTime() - $reg[$L]).TotalMinutes) -le 10) { $kind = $ev.kind } } catch { } }
      $out[$L] = [ordered]@{ when = $reg[$L].ToString('o'); kind = $kind; source = 'dfrg' }
    } elseif ($ev) {
      $out[$L] = [ordered]@{ when = $ev.when; kind = $ev.kind; source = 'event' }
    }
  }
  return $out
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
    $last = Get-LastRun $media
    foreach ($k in ($media.Keys | Sort-Object)) {
      $m = $media[$k]
      $vols += [ordered]@{ letter = $k; media = $m.media; label = $m.label; sizeGB = $m.sizeGB; freeGB = $m.freeGB; lastOptimised = $last[$k] }
    }
    $sys = "$env:SystemDrive".TrimEnd(':').ToUpper()
    Emit ([ordered]@{ ok = $true; isAdmin = $admin; systemDrive = $sys; trim = $trim; weeklyTask = $task; volumes = $vols })
    return
  }

  if ($Action -eq 'trimon' -or $Action -eq 'taskon') {
    if (-not $admin) { Emit ([ordered]@{ ok = $false; error = 'Run TM Toolset as administrator to change this.' }); return }
    if ($Action -eq 'trimon') {
      $r = Invoke-Native { fsutil behavior set DisableDeleteNotify 0 }
      $now = Get-TrimState
      # Only report success when Windows now says TRIM is on (a group policy can keep it off).
      if ($r.code -eq 0 -and $now.ntfsOn -eq $true) { Emit ([ordered]@{ ok = $true; trim = $now }) }
      else { Emit ([ordered]@{ ok = $false; trim = $now; error = 'TRIM is still off. A group policy ("Disable delete notifications") may be keeping it off.' }) }
    } else {
      Enable-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop | Out-Null
      $now = Get-WeeklyTask
      if ($now.enabled -eq $true) { Emit ([ordered]@{ ok = $true; weeklyTask = $now }) }
      else { Emit ([ordered]@{ ok = $false; weeklyTask = $now; error = 'The weekly optimisation task is still turned off. A group policy may be controlling it.' }) }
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
    Step "Checking fragmentation on $L`:"
    $frag = Get-Fragmentation $L
    if ($null -eq $frag) { Emit ([ordered]@{ ok = $false; letter = $L; fragPct = $null; error = "Couldn't read the fragmentation of drive $L`:." }); return }
    Emit ([ordered]@{ ok = $true; letter = $L; fragPct = $frag.pct; recommended = $frag.recommended; source = $frag.source })
    return
  }

  if (-not $admin) { Emit ([ordered]@{ ok = $false; error = 'Run TM Toolset as administrator to optimise drives.' }); return }

  if ($Action -eq 'retrim') {
    if ($media.media -ne 'SSD') { Emit ([ordered]@{ ok = $false; error = "Drive $L`: isn't an SSD, so TRIM doesn't apply." }); return }
    Step "Running TRIM on $L`:"
    Optimize-Volume -DriveLetter $L -ReTrim -ErrorAction Stop | Out-Null
    Emit ([ordered]@{ ok = $true; letter = $L; action = 'retrim' })
    return
  }

  if ($Action -eq 'defrag') {
    if ($media.media -eq 'SSD') { Emit ([ordered]@{ ok = $false; error = "Drive $L`: is an SSD. It is never defragmented; use TRIM." }); return }
    if ($media.media -ne 'HDD') { Emit ([ordered]@{ ok = $false; error = "Couldn't tell whether drive $L`: is a hard drive, so it was not defragmented." }); return }
    Step "Defragmenting $L`:"
    # Pass Windows' own progress messages on to the app.
    Optimize-Volume -DriveLetter $L -Defrag -Verbose -ErrorAction Stop 4>&1 | ForEach-Object {
      if ($_ -is [System.Management.Automation.VerboseRecord]) { Step $_.Message }
    }
    Emit ([ordered]@{ ok = $true; letter = $L; action = 'defrag' })
    return
  }
} catch {
  Emit ([ordered]@{ ok = $false; error = ("$($_.Exception.Message)").Trim() })
}
