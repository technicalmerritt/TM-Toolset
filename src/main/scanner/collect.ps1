# TM Toolset - Issue Scanner data collector
# READ-ONLY. Gathers system diagnostics and emits a single JSON object on stdout.
# Makes no changes to the system. Every section is wrapped so one failure can't
# abort the whole scan; checks that need elevation simply return null when denied.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

# Progress markers go to stderr (never stdout) so they can't corrupt the JSON.
# Each marker carries a step index and the fixed total so the UI can show a real
# progress bar ("step N of M"), not just a spinner. Keep $StepTotal in sync with
# the number of Step calls below.
$script:StepN     = 0
$script:StepTotal = 11
function Step { param($m) $script:StepN++; try { [Console]::Error.WriteLine('@@STEP@@' + [string]$script:StepN + '/' + [string]$script:StepTotal + ' ' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }

# Every Windows account on this PC, not only the admin account running the
# app. A customer with a standard account is often elevated with a separate
# admin, and then HKCU and $env:APPDATA are the admin's, not the customer's.
# Registry checks read each loaded user hive under HKEY_USERS (as privacy.ps1
# does); file checks read each profile folder. The running account comes first.
# Local and Microsoft accounts have S-1-5-21 SIDs; work accounts on a PC joined
# to Microsoft Entra ID (Azure AD) have S-1-12-1 SIDs.
function Get-UserAccounts {
  $me = ''
  try { $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value } catch { $me = '' }
  $loaded = @{}
  foreach ($k in @(Get-ChildItem 'Registry::HKEY_USERS' -ErrorAction SilentlyContinue)) {
    $sid = "$($k.PSChildName)"
    if ($sid -match '^S-1-(5-21|12-1)-[0-9-]+$') { $loaded[$sid] = $true }
  }
  $list = @()
  foreach ($p in @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList' -ErrorAction SilentlyContinue)) {
    $sid = "$($p.PSChildName)"
    if ($sid -notmatch '^S-1-(5-21|12-1)-[0-9-]+$') { continue }
    $dir = "$((Get-ItemProperty -LiteralPath $p.PSPath -Name ProfileImagePath -ErrorAction SilentlyContinue).ProfileImagePath)"
    if (-not $dir) { continue }
    $dir = [Environment]::ExpandEnvironmentVariables($dir)
    $hive = $null
    if ($sid -eq $me) { $hive = 'HKCU:' } elseif ($loaded.ContainsKey($sid)) { $hive = "Registry::HKEY_USERS\$sid" }
    $list += New-Object PSObject -Property @{ sid = $sid; name = (Split-Path -Path $dir -Leaf); home = $dir; hive = $hive; me = ($sid -eq $me) }
  }
  $mine = @($list | Where-Object { $_.me })
  if (-not $mine.Count) {
    $myName = "$env:USERNAME"; if (-not $myName) { $myName = 'this account' }
    $mine = @(New-Object PSObject -Property @{ sid = $me; name = $myName; home = "$env:USERPROFILE"; hive = 'HKCU:'; me = $true })
  }
  return @($mine + @($list | Where-Object { -not $_.me }))
}

# Any terminating error is reported to stderr with a FATAL marker; nothing goes to stdout.
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

Step 'Reading system information'

$out = [ordered]@{}
$out.generatedAt      = (Get-Date).ToString('o')
$out.collectorVersion = '1.0.0'

# The accounts the per-user checks below read (startup, proxy, policy and .exe
# hijacks, browser extensions). Names are for the screen only.
$accounts = @(Safe { Get-UserAccounts })
if (-not $accounts.Count) { $accounts = @(New-Object PSObject -Property @{ sid = ''; name = "$env:USERNAME"; home = "$env:USERPROFILE"; hive = 'HKCU:'; me = $true }) }
$hives = @($accounts | Where-Object { $_.hive })
$homes = @($accounts | Where-Object { $_.home -and (Test-Path -LiteralPath $_.home) })
$out.accountsChecked = [ordered]@{
  names    = @($accounts | ForEach-Object { "$($_.name)" })
  registry = $hives.Count
  folders  = $homes.Count
  notLoaded = @($accounts | Where-Object { -not $_.hive } | ForEach-Object { "$($_.name)" })
}

# ---------- System / OS ----------
$os   = Safe { Get-CimInstance Win32_OperatingSystem }
$cs   = Safe { Get-CimInstance Win32_ComputerSystem }
$bios = Safe { Get-CimInstance Win32_BIOS }
$cpu  = Safe { Get-CimInstance Win32_Processor | Select-Object -First 1 }

$isAdmin = Safe {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

$sys = [ordered]@{}
$sys.caption        = $os.Caption
$sys.version        = $os.Version
$sys.buildNumber    = [int]($os.BuildNumber)
$sys.displayVersion = Safe { (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion }
$sys.osArch         = $os.OSArchitecture
$sys.installDate    = Safe { $os.InstallDate.ToString('o') }
$sys.lastBoot       = Safe { $os.LastBootUpTime.ToString('o') }
$sys.uptimeHours    = Safe { [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1) }
$sys.manufacturer   = $cs.Manufacturer
$sys.model          = $cs.Model
$sys.systemType     = $cs.SystemType
$sys.cpu            = $cpu.Name
$sys.cpuCores       = $cpu.NumberOfCores
$sys.cpuLogical     = $cpu.NumberOfLogicalProcessors
$sys.ramGB          = Safe { [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) }
$sys.biosVersion    = $bios.SMBIOSBIOSVersion
$sys.serial         = $bios.SerialNumber
$sys.isAdmin        = [bool]$isAdmin
$sys.secureBoot     = Safe { [bool](Confirm-SecureBootUEFI) }
$sys.tpmPresent     = Safe { [bool]((Get-Tpm).TpmPresent) }
$sys.tpmVersion     = Safe { (Get-CimInstance -Namespace 'root\cimv2\security\microsofttpm' -ClassName Win32_Tpm).SpecVersion }
$out.system = $sys

# ---------- Memory ----------
$mem = [ordered]@{}
if ($os) {
  $mem.totalMB = [math]::Round($os.TotalVisibleMemorySize / 1024)
  $mem.freeMB  = [math]::Round($os.FreePhysicalMemory / 1024)
  if ($os.TotalVisibleMemorySize) {
    $mem.usedPct = [math]::Round((1 - ($os.FreePhysicalMemory / $os.TotalVisibleMemorySize)) * 100)
  }
}
$out.memory = $mem

# ---------- Volumes (fixed disks) ----------
$out.volumes = Safe {
  Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
    $freePct = 0
    if ($_.Size) { $freePct = [math]::Round(($_.FreeSpace / $_.Size) * 100) }
    [ordered]@{
      drive   = $_.DeviceID
      label   = $_.VolumeName
      sizeGB  = [math]::Round($_.Size / 1GB, 1)
      freeGB  = [math]::Round($_.FreeSpace / 1GB, 1)
      freePct = $freePct
    }
  }
}

# ---------- Drive optimisation (TRIM / defrag) ----------
# When Windows' storage optimiser last ran on each fixed drive: the "Last run" date that
# Defragment and Optimize Drives shows, from HKLM\SOFTWARE\Microsoft\Dfrg\Statistics\
# Volume{GUID}\LastRunTime (16-byte SYSTEMTIME, UTC; all zeros = never). Readable without
# admin. Same source as src/main/drives/optimise.ps1 (Get-DfrgLastRun).
$out.optimise = Safe {
  $trimText = (cmd /c 'fsutil behavior query DisableDeleteNotify' 2>$null) -join "`n"
  $ntfs = [regex]::Match($trimText, 'NTFS\s+DisableDeleteNotify\s*=\s*([01])')
  $task = Safe { Get-ScheduledTask -TaskPath '\Microsoft\Windows\Defrag\' -TaskName 'ScheduledDefrag' -ErrorAction Stop }
  $byGuid = @{}
  foreach ($v in @(Get-Volume | Where-Object { $_.DriveLetter -and $_.DriveType -eq 'Fixed' -and $_.Path })) {
    $g = [regex]::Match("$($v.Path)", 'Volume\{[0-9A-Fa-f-]+\}')
    if ($g.Success) { $byGuid[$g.Value.ToLower()] = "$($v.DriveLetter)".ToUpper() }
  }
  $runs = @{}
  foreach ($k in @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Dfrg\Statistics')) {
    $L = $byGuid["$($k.PSChildName)".ToLower()]
    if (-not $L) { continue }
    $b = Safe { [byte[]](Get-ItemProperty -Path $k.PSPath -Name LastRunTime -ErrorAction Stop).LastRunTime }
    if (-not $b -or $b.Length -lt 16) { continue }
    $w = 0..7 | ForEach-Object { [int][BitConverter]::ToUInt16($b, $_ * 2) }
    if ($w[0] -lt 2000) { continue }
    $runs[$L] = Safe { (New-Object DateTime ($w[0], $w[1], $w[3], $w[4], $w[5], $w[6], $w[7], [DateTimeKind]::Utc)).ToString('o') }
  }
  $vols = @()
  foreach ($L in @($byGuid.Values | Sort-Object -Unique)) {
    $media = Safe {
      $part = Get-Partition -DriveLetter $L -ErrorAction Stop
      $pd = Get-PhysicalDisk | Where-Object { "$($_.DeviceId)" -eq "$($part.DiskNumber)" } | Select-Object -First 1
      "$($pd.MediaType)"
    }
    $vols += [ordered]@{ drive = "$($L):"; media = if ($media -in @('SSD', 'HDD')) { $media } else { 'Unknown' }; lastRun = $runs[$L] }
  }
  [ordered]@{
    trimOn      = if ($ntfs.Success) { $ntfs.Groups[1].Value -eq '0' } else { $null }
    taskFound   = [bool]$task
    taskEnabled = if ($task) { "$($task.State)" -ne 'Disabled' } else { $null }
    volumes     = $vols
  }
}

Step 'Checking storage and drive health'
# ---------- Physical disks + SMART / reliability ----------
# Work out which physical disk hosts the OS (system) drive, so rules can flag a
# mechanical system drive without false-flagging a PC that correctly has an SSD
# boot drive plus an HDD data drive.
$sysDiskNumber = Safe {
  $letter = ($env:SystemDrive).TrimEnd(':')
  $part = Get-Partition -DriveLetter $letter -ErrorAction Stop
  [int]$part.DiskNumber
}

$out.physicalDisks = Safe {
  Get-PhysicalDisk | ForEach-Object {
    $rc = $_ | Get-StorageReliabilityCounter
    $isSystem = $false
    try { if ($null -ne $sysDiskNumber -and [int]$_.DeviceId -eq [int]$sysDiskNumber) { $isSystem = $true } } catch { }
    [ordered]@{
      friendlyName = $_.FriendlyName
      mediaType    = "$($_.MediaType)"
      busType      = "$($_.BusType)"
      sizeGB       = [math]::Round($_.Size / 1GB)
      healthStatus = "$($_.HealthStatus)"
      operational  = "$($_.OperationalStatus)"
      wearPct      = $rc.Wear
      temperatureC = $rc.Temperature
      powerOnHours = $rc.PowerOnHours
      isSystem     = $isSystem
    }
  }
}

# ---------- SMART failure attributes (needs admin; root\wmi) ----------
# Parses MSStorageDriver_FailurePredictData raw bytes for the attributes that
# actually predict drive failure (5/187/196/197/198 + power-on hours/temp).
$out.smart = Safe {
  @(Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictData | ForEach-Object {
    $vs = $_.VendorSpecific
    $attrs = @{}
    if ($vs -and $vs.Count -ge 362) {
      for ($i = 2; $i -lt 362; $i += 12) {
        $id = [int]$vs[$i]
        if ($id -eq 0) { continue }
        $raw = [int64]$vs[$i + 5] + ([int64]$vs[$i + 6] -shl 8) + ([int64]$vs[$i + 7] -shl 16) + ([int64]$vs[$i + 8] -shl 24)
        $attrs["$id"] = $raw
      }
    }
    [ordered]@{
      instance              = "$($_.InstanceName)"
      reallocatedSectors    = $attrs['5']
      reportedUncorrectable = $attrs['187']
      reallocationEvents    = $attrs['196']
      pendingSectors        = $attrs['197']
      offlineUncorrectable  = $attrs['198']
      powerOnHours          = $attrs['9']
      temperatureC          = $attrs['194']
    }
  })
}

# ---------- Pending reboot ----------
$out.pendingReboot = Safe {
  $pend = $false
  $keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending',
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
  )
  foreach ($k in $keys) { if (Test-Path $k) { $pend = $true } }
  $pfro = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager').PendingFileRenameOperations
  if ($pfro) { $pend = $true }
  [bool]$pend
}

Step 'Checking security and antivirus'
# ---------- Security ----------
$mp = Safe { Get-MpComputerStatus }
$sec = [ordered]@{}
$sec.defenderRTP        = $mp.RealTimeProtectionEnabled
$sec.defenderAV         = $mp.AntivirusEnabled
$sec.defenderSigAgeDays = $mp.AntivirusSignatureAge
# The profiles that are off, always as a list: [] when every profile is on, one or more
# names otherwise. null only when the profiles could not be read. (Returned through Safe,
# PowerShell would unroll the list: an empty one would arrive as null and one name as a
# bare string, so it is built here and assigned directly.)
$fwOff = $null
try {
  $fwProfiles = @(Get-NetFirewallProfile -ErrorAction Stop)
  if ($fwProfiles.Count -gt 0) { $fwOff = @($fwProfiles | Where-Object { -not $_.Enabled } | ForEach-Object { [string]$_.Name }) }
} catch { $fwOff = $null }
$sec.firewallDisabled   = $fwOff
$sec.avProducts         = Safe { Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { [ordered]@{ name = $_.displayName; state = $_.productState } } }
$sec.uac                = Safe { (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System').EnableLUA }
$sec.activation         = Safe {
  (Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" |
    Select-Object -First 1).LicenseStatus
}
$out.security = $sec

# ---------- BitLocker (system drive) ----------
$out.bitlocker = Safe {
  $v = Get-BitLockerVolume -MountPoint $env:SystemDrive
  [ordered]@{ protection = "$($v.ProtectionStatus)"; status = "$($v.VolumeStatus)"; pct = $v.EncryptionPercentage }
}

Step 'Checking devices and drivers'
# ---------- Problem devices ----------
$out.problemDevices = Safe {
  Get-CimInstance Win32_PnPEntity |
    Where-Object { $_.ConfigManagerErrorCode -ne $null -and $_.ConfigManagerErrorCode -ne 0 } |
    ForEach-Object { [ordered]@{ name = $_.Name; errorCode = [int]$_.ConfigManagerErrorCode; class = $_.PNPClass } }
}

# ---------- Startup items ----------
$out.startup = Safe {
  $items = @()
  # account: which Windows account (its place in accountsChecked.names) an entry
  # belongs to; none for machine-wide entries.
  $runKeys = @(
    @{ path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; account = $null },
    @{ path = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; account = $null }
  )
  for ($i = 0; $i -lt $accounts.Count; $i++) {
    if ($accounts[$i].hive) { $runKeys += @{ path = ($accounts[$i].hive + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'); account = $i } }
  }
  foreach ($k in $runKeys) {
    $p = Get-ItemProperty -Path $k.path -ErrorAction SilentlyContinue
    if ($p) {
      $acct = $k.account
      $p.PSObject.Properties | Where-Object { @('PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider') -notcontains $_.Name } | ForEach-Object {
        $e = [ordered]@{ name = $_.Name; command = "$($_.Value)"; source = 'Registry' }
        if ($null -ne $acct) { $e.account = $acct }
        $items += $e
      }
    }
  }
  $folders = @(@{ path = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Startup"; account = $null })
  for ($i = 0; $i -lt $accounts.Count; $i++) {
    if ($accounts[$i].home) { $folders += @{ path = (Join-Path $accounts[$i].home 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'); account = $i } }
  }
  foreach ($f in $folders) {
    $acct = $f.account
    Get-ChildItem -LiteralPath $f.path -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
      $e = [ordered]@{ name = $_.Name; command = $_.FullName; source = 'StartupFolder' }
      if ($null -ne $acct) { $e.account = $acct }
      $items += $e
    }
  }
  $items
}

# ---------- Services: automatic but not running ----------
$out.stoppedAutoServices = Safe {
  Get-CimInstance Win32_Service |
    Where-Object { $_.StartMode -eq 'Auto' -and $_.State -ne 'Running' } |
    ForEach-Object { [ordered]@{ name = $_.Name; display = $_.DisplayName; state = $_.State } }
}

Step 'Reading event logs and crash history'
# ---------- Event log signals (last 14 days) ----------
$since = (Get-Date).AddDays(-14)
$ev = [ordered]@{}
$ev.kernelPower41 = Safe { @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41; StartTime = $since }).Count }
# Disk controller errors, grouped by which physical disk, with model/serial.
# Level = 1,2 (Critical/Error) only. The 'disk' provider also logs Level-3 Warning
# retries (e.g. event 153 "the IO operation ... was retried", event 51 paging
# warnings) that are frequently transient and recover - counting those as a
# critical failing-drive signal produced false alarms, so they are excluded here.
$ev.diskErrors = Safe {
  $evs = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'disk'; Level = @(1, 2); StartTime = $since } -ErrorAction SilentlyContinue)
  $groups = @{}
  foreach ($e in $evs) {
    $hd = $null
    if ("$($e.Message)" -match 'Harddisk(\d+)') { $hd = $Matches[1] }
    else { foreach ($pp in @($e.Properties)) { if ("$($pp.Value)" -match 'Harddisk(\d+)') { $hd = $Matches[1]; break } } }
    $key = if ($hd) { $hd } else { 'unknown' }
    if (-not $groups.ContainsKey($key)) { $groups[$key] = 0 }
    $groups[$key] = $groups[$key] + 1
  }
  $dd = @{}
  Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue | ForEach-Object { $dd["$($_.Index)"] = $_ }
  $byDisk = @()
  foreach ($k in $groups.Keys) {
    $drv = $dd[$k]
    $byDisk += [ordered]@{
      harddisk = $k
      model    = if ($drv) { "$($drv.Model)".Trim() } else { 'Unidentified disk' }
      serial   = if ($drv) { "$($drv.SerialNumber)".Trim() } else { $null }
      count    = $groups[$k]
    }
  }
  [ordered]@{ total = $evs.Count; byDisk = $byDisk }
}
$ev.bugchecks     = Safe {
  @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 1001; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; StartTime = $since } |
    Select-Object -First 10 | ForEach-Object { [ordered]@{ time = $_.TimeCreated.ToString('o'); msg = (($_.Message -split "`n")[0]).Trim() } })
}
$ev.appErrors = Safe {
  @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000; StartTime = $since } |
    Group-Object { "$($_.Properties[0].Value)" } | Sort-Object Count -Descending | Select-Object -First 8 |
    ForEach-Object { [ordered]@{ app = "$($_.Name)"; count = $_.Count } })
}
$out.events    = $ev
$out.minidumps = Safe { @(Get-ChildItem "$env:SystemRoot\Minidump\*.dmp").Count }

# ---------- Windows Update recency ----------
$out.lastHotfix = Safe { (Get-HotFix | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1).InstalledOn.ToString('o') }

# ---------- Reclaimable junk ----------
function DirSizeMB { param($p)
  Safe {
    if (Test-Path $p) {
      $sum = (Get-ChildItem $p -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
      [math]::Round($sum / 1MB)
    } else { 0 }
  }
}
$out.junk = [ordered]@{
  userTempMB = DirSizeMB $env:TEMP
  winTempMB  = DirSizeMB "$env:SystemRoot\Temp"
  wuCacheMB  = DirSizeMB "$env:SystemRoot\SoftwareDistribution\Download"
  prefetchMB = DirSizeMB "$env:SystemRoot\Prefetch"
  minidumpMB = DirSizeMB "$env:SystemRoot\Minidump"
}

# ---------- Battery health (laptops) ----------
$out.battery = Safe {
  $stat = Get-CimInstance -Namespace root\WMI -ClassName BatteryStaticData
  $full = Get-CimInstance -Namespace root\WMI -ClassName BatteryFullChargedCapacity
  if ($stat -and $full -and $stat.DesignedCapacity) {
    $wear = [math]::Round((1 - ($full.FullChargedCapacity / $stat.DesignedCapacity)) * 100)
    if ($wear -lt 0) { $wear = 0 }  # new packs can read full > design -> negative wear
    [ordered]@{ designedCapacity = $stat.DesignedCapacity; fullChargedCapacity = $full.FullChargedCapacity; wearPct = $wear }
  } else { $null }
}

# ---------- Active power plan (Power Saver is a common hidden cause of slowness) ----------
# isLaptop lets the rules soften the finding on battery-powered machines, where
# Power Saver can be a deliberate choice, versus a desktop stuck on it.
$out.powerPlan = Safe {
  $active = Get-CimInstance -Namespace root\cimv2\power -ClassName Win32_PowerPlan -Filter "IsActive = true" -ErrorAction Stop |
    Select-Object -First 1
  $hasBattery = $null -ne (Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($active) {
    # ElementName is localised; InstanceID carries the stable GUID.
    $guid = ''
    if ($active.InstanceID -match '\{([0-9a-fA-F-]+)\}') { $guid = $Matches[1].ToLower() }
    [ordered]@{ name = "$($active.ElementName)"; guid = $guid; isLaptop = [bool]$hasBattery }
  } else { $null }
}

# ---------- Network tamper indicators ----------
$out.network = [ordered]@{
  hostsEntries = Safe { @(Get-Content "$env:SystemRoot\System32\drivers\etc\hosts" | ForEach-Object { $_.Trim([char]0xFEFF).Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') }) }
  # The first account that has one set (the running account is read first).
  proxyServer  = Safe { foreach ($a in $hives) { $v = "$((Get-ItemProperty -Path ($a.hive + '\Software\Microsoft\Windows\CurrentVersion\Internet Settings') -ErrorAction SilentlyContinue).ProxyServer)"; if ($v) { $v; break } } }
  autoConfig   = Safe { foreach ($a in $hives) { $v = "$((Get-ItemProperty -Path ($a.hive + '\Software\Microsoft\Windows\CurrentVersion\Internet Settings') -ErrorAction SilentlyContinue).AutoConfigURL)"; if ($v) { $v; break } } }
}

# ---------- System protection (fast registry check; VSS enumeration can hang) ----------
$out.restoreEnabled = Safe { if ((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' -Name RPSessionInterval -ErrorAction SilentlyContinue).RPSessionInterval -gt 0) { $true } else { $false } }

Step 'Checking for malware indicators'
$since60 = (Get-Date).AddDays(-60)

# ---------- Drive failure prediction (SMART predict) + dirty bit ----------
$out.failurePredict = Safe {
  @(Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus |
    Where-Object { $_.PredictFailure } |
    ForEach-Object { [ordered]@{ instance = "$($_.InstanceName)"; reason = $_.Reason } })
}
$out.dirtyVolumes = Safe {
  $dirty = @()
  Get-Volume | Where-Object { $_.DriveLetter } | ForEach-Object {
    $q = cmd /c "fsutil dirty query $($_.DriveLetter):" 2>$null
    if ("$q" -match 'is\s+Dirty') { $dirty += "$($_.DriveLetter):" }
  }
  $dirty
}

# ---------- WHEA hardware errors (60 days) ----------
$out.wheaErrors = Safe { @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since60 }).Count }

# ---------- Windows Update failures (60 days) ----------
$out.wuErrors = Safe { @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WindowsUpdateClient'; Level = 2; StartTime = $since60 }).Count }

# ---------- Group Policy hijack keys (malware restriction tricks) ----------
$out.policyHijacks = Safe {
  $checks = @(
    @{ name = 'Registry editor disabled';  path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\System';   val = 'DisableRegistryTools' },
    @{ name = 'Task Manager disabled';      path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\System';   val = 'DisableTaskMgr' },
    @{ name = 'Command Prompt disabled';    path = 'HKCU:\Software\Policies\Microsoft\Windows\System';                  val = 'DisableCMD' },
    @{ name = 'Desktop hidden';             path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer'; val = 'NoDesktop' },
    @{ name = 'Run menu removed';           path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer'; val = 'NoRun' },
    @{ name = 'Control Panel blocked';      path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer'; val = 'NoControlPanel' },
    @{ name = 'Folder Options removed';     path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer'; val = 'NoFolderOptions' }
  )
  # Read in every account's hive; each restriction is listed once.
  $hits = @()
  foreach ($c in $checks) {
    foreach ($a in $hives) {
      $v = (Get-ItemProperty -Path ($a.hive + $c.path.Substring(5)) -Name $c.val -ErrorAction SilentlyContinue).($c.val)
      if ($v -eq 1 -and ($hits -notcontains $c.name)) { $hits += $c.name }
    }
  }
  $hits
}

# ---------- Default registry value tamper (classic malware persistence) ----------
$out.defaults = Safe {
  $issues = @()
  $winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  $userinit = (Get-ItemProperty $winlogon -Name Userinit -ErrorAction SilentlyContinue).Userinit
  if ($userinit -and ($userinit -notmatch 'userinit\.exe')) { $issues += "Userinit = $userinit" }
  $shell = (Get-ItemProperty $winlogon -Name Shell -ErrorAction SilentlyContinue).Shell
  if ($shell -and ($shell -ne 'explorer.exe')) { $issues += "Shell = $shell" }
  $sm = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
  $boot = (Get-ItemProperty $sm -Name BootExecute -ErrorAction SilentlyContinue).BootExecute
  if ($boot -and (("$boot") -notmatch 'autocheck')) { $issues += "BootExecute = $boot" }
  $issues
}

# ---------- File association hijack (.exe) ----------
$out.assocHijack = Safe {
  $issues = @()
  foreach ($a in $hives) {
    $uc = (Get-ItemProperty -Path ($a.hive + '\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.exe\UserChoice') -ErrorAction SilentlyContinue).ProgId
    if ($uc -and ($uc -ne 'exefile') -and ($issues -notcontains ".exe UserChoice = $uc")) { $issues += ".exe UserChoice = $uc" }
  }
  $cmd = (Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\exefile\shell\open\command' -ErrorAction SilentlyContinue).'(default)'
  if ($cmd -and ($cmd -notmatch '"%1"')) { $issues += "exefile open command = $cmd" }
  $issues
}

# ---------- Raw values behind the two checks above ----------
# rules.js compares these with the Windows defaults, which also catches a second
# program added after the genuine one (the checks above only see a missing original).
$out.defaultsRaw = Safe {
  [ordered]@{
    systemRoot  = "$env:SystemRoot"
    userinit    = "$((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name Userinit -ErrorAction SilentlyContinue).Userinit)"
    bootExecute = @((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name BootExecute -ErrorAction SilentlyContinue).BootExecute | ForEach-Object { "$_" })
    exefile     = "$((Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\exefile\shell\open\command' -ErrorAction SilentlyContinue).'(default)')"
  }
}

# ---------- Stuck print jobs (Win32_PrintJob is non-blocking, unlike Get-PrintJob) ----------
$out.printJobs = Safe {
  $jobs = @(Get-CimInstance Win32_PrintJob -OperationTimeoutSec 10)
  $stuck = @($jobs | Where-Object { "$($_.Status) $($_.JobStatus)" -match 'Error|Blocked|Offline|Paused|PaperOut' })
  @($stuck | Group-Object { ($_.Name -split ',')[0] } | ForEach-Object { [ordered]@{ printer = $_.Name; stuck = $_.Count; total = $_.Count } })
}

Step 'Checking network health'
# ---------- Network diagnostics ----------
$cfg = Safe { Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1 }
$net = [ordered]@{}
$net.ipv4        = Safe { $cfg.IPv4Address.IPAddress }
$net.gateway     = Safe { $cfg.IPv4DefaultGateway.NextHop }
$net.dns         = Safe { @($cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | Select-Object -ExpandProperty ServerAddresses) }
$net.apipa       = Safe { @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -like '169.254.*' } | Select-Object -ExpandProperty IPAddress) }
$net.internet    = Safe { "$((Get-NetConnectionProfile | Select-Object -First 1).IPv4Connectivity)" }
$net.dnsResolves = Safe { [bool](Resolve-DnsName -Name 'www.microsoft.com' -Type A -QuickTimeout -ErrorAction SilentlyContinue) }
$net.smb1        = Safe { [bool]((Get-SmbServerConfiguration).EnableSMB1Protocol) }
$net.gatewayPing = Safe {
  $gw = $cfg.IPv4DefaultGateway.NextHop
  if ($gw) {
    $p = @(Test-Connection -ComputerName $gw -Count 2 -ErrorAction SilentlyContinue)
    if ($p.Count -gt 0) { [ordered]@{ ok = $true; avgMs = [math]::Round(($p | Measure-Object -Property ResponseTime -Average).Average) } }
    else { [ordered]@{ ok = $false } }
  }
}
$out.net = $net

Step 'Checking antivirus exclusions and persistence'
# ---------- Defender exclusions + tamper protection ----------
$out.defenderExclusions = Safe {
  $mp = Get-MpPreference
  [ordered]@{
    paths      = @($mp.ExclusionPath)
    processes  = @($mp.ExclusionProcess)
    extensions = @($mp.ExclusionExtension)
    tamperOff  = ((Get-MpComputerStatus).IsTamperProtected -eq $false)
  }
}

# ---------- Suspicious scheduled tasks (Temp/AppData persistence) ----------
$out.suspiciousTasks = Safe {
  @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.State -ne 'Disabled' } | ForEach-Object {
    $t = $_
    foreach ($a in @($t.Actions)) {
      $exec = "$($a.Execute) $($a.Arguments)"
      if ($exec -match '(?i)\\Temp\\|\\AppData\\|\\ProgramData\\|\\Users\\Public|%TEMP%|%APPDATA%') {
        [ordered]@{ name = "$($t.TaskName)"; path = "$($t.TaskPath)"; run = $exec.Trim() }
      }
    }
  } | Where-Object { $_ })
}

Step 'Checking browsers'
# ---------- Browser extension counts ----------
# The highest count in any one account, so each figure is one person's browser.
$out.browserExt = Safe {
  $ext = [ordered]@{ chrome = 0; edge = 0; firefox = 0 }
  foreach ($a in $homes) {
    $c = @(Get-ChildItem -LiteralPath (Join-Path $a.home 'AppData\Local\Google\Chrome\User Data\Default\Extensions') -Directory -ErrorAction SilentlyContinue).Count
    $e = @(Get-ChildItem -LiteralPath (Join-Path $a.home 'AppData\Local\Microsoft\Edge\User Data\Default\Extensions') -Directory -ErrorAction SilentlyContinue).Count
    $f = @(Get-ChildItem -Path (Join-Path $a.home 'AppData\Roaming\Mozilla\Firefox\Profiles\*\extensions\*') -ErrorAction SilentlyContinue).Count
    if ($c -gt $ext.chrome) { $ext.chrome = $c }
    if ($e -gt $ext.edge) { $ext.edge = $e }
    if ($f -gt $ext.firefox) { $ext.firefox = $f }
  }
  $ext
}

Step 'Checking system integrity and clock'
# ---------- Windows image health (DISM CheckHealth, fast) ----------
$out.imageHealth = Safe {
  $o = "$(& dism.exe /Online /Cleanup-Image /CheckHealth 2>$null)"
  if ($o -match 'No component store corruption') { 'Healthy' }
  elseif ($o -match 'is repairable') { 'Repairable' }
  elseif ($o -match 'not repairable') { 'NotRepairable' }
  else { 'Unknown' }
}

# ---------- Time sync ----------
$out.timeSync = Safe {
  $svc = (Get-Service w32time -ErrorAction SilentlyContinue).Status
  $src = "$(& w32tm /query /source 2>$null)".Trim()
  [ordered]@{ service = "$svc"; source = $src }
}

Step 'Finishing up'
$out | ConvertTo-Json -Depth 6 -Compress
