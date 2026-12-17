# TM Toolset - Thermals (Option A: honest and limited, NO external kernel driver).
#   Action = read : ACPI thermal-zone temperatures (board-reported, approximate -
#                   NOT a true CPU die sensor), NVIDIA GPU temperature via
#                   nvidia-smi when that tool is present, and a best-effort fan
#                   readout (Windows rarely exposes fan RPM at all), the
#                   hottest drive temperature and whether it is on battery.
# Emits exactly one JSON object on stdout. @@STEP@@ progress to stderr. ASCII-only.
param([string]$Action = 'read')

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + (("" + $m) -replace '[^\x20-\x7E]', ' ')) } catch { } }
function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ').Trim() }
trap {
  $e = [ordered]@{ ok = $false; action = $Action; error = (("" + $_.Exception.Message) -replace '[^\x20-\x7E]', ' ') }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}

# ACPI thermal zones. CurrentTemperature is tenths of a Kelvin. These are
# board-reported aggregate sensors, not a true CPU die temperature - the UI
# labels them as approximate. Often empty on modern laptops even under admin.
function Get-AcpiZones {
  $zones = @()
  try {
    $raw = Get-CimInstance -Namespace 'root/wmi' -ClassName 'MSAcpi_ThermalZoneTemperature' -ErrorAction Stop
    foreach ($z in $raw) {
      if ($null -eq $z.CurrentTemperature) { continue }
      $c = [math]::Round((($z.CurrentTemperature / 10.0) - 273.15), 1)
      # ACPI sometimes reports placeholder/garbage; keep only plausible values.
      if (($c -lt 5) -or ($c -gt 125)) { continue }
      $name = Clean $z.InstanceName
      if (-not $name) { $name = 'Thermal zone' }
      $zones += [ordered]@{ name = $name; tempC = $c }
    }
  } catch { }
  return , $zones
}

# NVIDIA GPU temperature, only if nvidia-smi is already on the machine. We never
# bundle or install it (Option A ships no external binary).
# nvidia-smi is looked for ONLY in the two folders the NVIDIA driver installs it
# to, never by bare name: this app runs as administrator, and a bare name would
# run any nvidia-smi.exe/.cmd/.bat that some other program put on PATH.
function Find-NvidiaSmi {
  $dirs = @()
  if ($env:SystemRoot)   { $dirs += (Join-Path $env:SystemRoot 'System32') }
  if ($env:ProgramFiles) { $dirs += (Join-Path $env:ProgramFiles 'NVIDIA Corporation\NVSMI') }
  foreach ($d in $dirs) {
    $p = Join-Path $d 'nvidia-smi.exe'
    try { if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } } catch { }
  }
  return $null
}
function Get-NvidiaGpus {
  $smi = $null
  try { $smi = Find-NvidiaSmi } catch { }
  if (-not $smi) { return [ordered]@{ source = 'none'; gpus = @() } }
  $gpus = @()
  try {
    $lines = & $smi --query-gpu=name,temperature.gpu --format=csv,noheader,nounits 2>$null
    foreach ($ln in $lines) {
      $t = Clean $ln
      if (-not $t) { continue }
      $parts = $t -split '\s*,\s*'
      if ($parts.Count -ge 2) {
        $tc = $null
        $m = [regex]::Match($parts[1], '(\d+)')
        if ($m.Success) { $tc = [int]$m.Groups[1].Value }
        $gpus += [ordered]@{ name = (Clean $parts[0]); tempC = $tc }
      }
    }
  } catch { }
  return [ordered]@{ source = 'nvidia-smi'; gpus = $gpus }
}

# Fans. Win32_Fan almost never carries a real RPM on consumer hardware, so a
# blank result is reported as "not exposed", not an error.
function Get-Fans {
  try {
    $fans = @(Get-CimInstance -ClassName Win32_Fan -ErrorAction SilentlyContinue)
    if ((-not $fans) -or ($fans.Count -eq 0)) { return [ordered]@{ supported = $false; fans = @() } }
    $out = @()
    foreach ($f in $fans) {
      $speed = $null
      if ($f.DesiredSpeed -and ($f.DesiredSpeed -gt 0)) { $speed = [int64]$f.DesiredSpeed }
      $out += [ordered]@{ name = (Clean $f.Name); active = [bool]$f.ActiveCooling; speed = $speed }
    }
    return [ordered]@{ supported = $true; fans = $out }
  } catch { return [ordered]@{ supported = $false; fans = @() } }
}

# The hottest drive temperature (Storage reliability counters; needs admin,
# which the app always has). $null when no drive reports one.
function Get-DriveMaxC {
  $max = $null
  try {
    $disks = @(Get-PhysicalDisk -ErrorAction Stop)
    foreach ($d in $disks) {
      try {
        $r = $d | Get-StorageReliabilityCounter -ErrorAction Stop
        $t = $r.Temperature
        if (($null -ne $t) -and ($t -gt 0) -and ($t -lt 125)) {
          if (($null -eq $max) -or ($t -gt $max)) { $max = [int]$t }
        }
      } catch { }
    }
  } catch { }
  return $max
}

# True when a battery is discharging (Win32_Battery BatteryStatus 1), so the
# load test can stop: on battery a laptop slows itself and hides the heat.
function Get-OnBattery {
  try {
    $bats = @(Get-CimInstance -ClassName Win32_Battery -ErrorAction Stop)
    foreach ($b in $bats) { if ($b.BatteryStatus -eq 1) { return $true } }
  } catch { }
  return $false
}

function Get-Thermals {
  Step 'Reading ACPI thermal zones...'
  $zones = Get-AcpiZones
  Step 'Checking for NVIDIA GPU...'
  $gpu = Get-NvidiaGpus
  Step 'Reading fan state...'
  $fans = Get-Fans
  Step 'Reading drive temperatures...'
  $driveMax = Get-DriveMaxC
  $onBattery = Get-OnBattery
  return [ordered]@{
    ok             = $true
    zones          = @($zones)
    zonesSupported = ($zones.Count -gt 0)
    gpuSource      = $gpu.source
    gpus           = @($gpu.gpus)
    fansSupported  = $fans.supported
    fans           = @($fans.fans)
    driveMaxC      = $driveMax
    onBattery      = [bool]$onBattery
  }
}

switch ($Action) {
  'read'  { (Get-Thermals) | ConvertTo-Json -Depth 6 -Compress }
  default { [Console]::Out.WriteLine('{"ok":false,"error":"unknown-action"}') }
}
