# TM Toolset - GPU collector
# READ-ONLY. Emits a single JSON object describing the graphics adapter(s),
# the CPU name (for the bottleneck check), and live NVIDIA sensors when
# nvidia-smi is present. Makes no changes.
# NOTE: cannot be executed on the Linux build box — verify on Windows before trusting.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ').Trim() }
# Number-or-null (same rule as collect-gpu-live.ps1): nvidia-smi prints [N/A] or
# [Not Supported] for a sensor it cannot read. Anything that is not a clean
# number is null, never 0.
function AsInt { param($v) $t = ("" + $v).Trim(); if ($t -match '^-?\d+(\.\d+)?$') { [int][math]::Round([double]$t) } else { $null } }
function AsNum { param($v) $t = ("" + $v).Trim(); if ($t -match '^-?\d+(\.\d+)?$') { [math]::Round([double]$t, 1) } else { $null } }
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
trap { try { [Console]::Out.WriteLine('{"ok":false,"error":"gpu-scan-failed","adapters":[]}') } catch { }; exit 0 }

$out = [ordered]@{}
$out.ok = $true
$out.generatedAt = (Get-Date).ToString('o')

Step 'Processor'
$cpu = Safe { Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1 }
$out.cpu = [ordered]@{ name = Clean $cpu.Name }

# VRAM from the registry (Win32_VideoController.AdapterRAM caps at 4 GB), keyed by DriverDesc.
Step 'Graphics memory'
$vramByDesc = @{}
Safe {
  $base = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
  foreach ($k in (Get-ChildItem $base -ErrorAction SilentlyContinue)) {
    $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
    if ($p -and $p.'HardwareInformation.qwMemorySize') {
      $desc = Clean $p.DriverDesc
      if ($desc) { $vramByDesc[$desc] = [int64]$p.'HardwareInformation.qwMemorySize' }
    }
  }
}

# Device status / Code 43 from PnP, keyed by PNPDeviceID.
$pnpById = @{}
Safe {
  foreach ($e in (Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.PNPClass -eq 'Display' })) {
    $id = ("" + $e.PNPDeviceID).ToUpper()
    if ($id) { $pnpById[$id] = [ordered]@{ status = Clean $e.Status; errorCode = [int]$e.ConfigManagerErrorCode } }
  }
}

Step 'Graphics adapters'
# NOTE: $pid is a read-only automatic variable in PowerShell — never assign it.
# Each adapter is built inside its own Safe{} so one bad controller is skipped,
# not fatal; $ctrl captures the pipeline item because $_ is not bound inside Safe.
$adapters = Safe {
  Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {
    $ctrl = $_
    Safe {
      $name = Clean $ctrl.Name
      $pnpId = ("" + $ctrl.PNPDeviceID).ToUpper()
      $vram = $null
      if ($name -and $vramByDesc.ContainsKey($name)) { $vram = [math]::Round($vramByDesc[$name] / 1MB) }
      elseif ($ctrl.AdapterRAM) { $vram = [math]::Round([double]$ctrl.AdapterRAM / 1MB) }
      $st = $pnpById[$pnpId]
      [ordered]@{
        name          = $name
        driverVersion = Clean $ctrl.DriverVersion
        driverDate    = Safe { ([datetime]$ctrl.DriverDate).ToString('yyyy-MM-dd') }
        vramMB        = $vram
        resolution    = if ($ctrl.CurrentHorizontalResolution) { "$($ctrl.CurrentHorizontalResolution) x $($ctrl.CurrentVerticalResolution)" } else { $null }
        horiz         = [int]$ctrl.CurrentHorizontalResolution
        vert          = [int]$ctrl.CurrentVerticalResolution
        refreshHz     = [int]$ctrl.CurrentRefreshRate
        pnpDeviceId   = $pnpId
        deviceStatus  = if ($st) { $st.status } else { Clean $ctrl.Status }
        errorCode     = if ($st) { [int]$st.errorCode } else { 0 }
      }
    }
  }
}
if ($null -eq $adapters) { $adapters = @() }
$out.adapters = @($adapters | Where-Object { $_ -ne $null })

# Live NVIDIA sensors — only if the driver's own nvidia-smi is installed. Absent on
# AMD/Intel/no-driver, in which case nvidia stays null and the tab hides temps.
Step 'NVIDIA sensors'
$out.nvidia = $null
Safe {
  $smi = Find-NvidiaSmi
  if ($smi) {
    $q = 'name,temperature.gpu,utilization.gpu,power.draw,power.limit,clocks.current.graphics,clocks.current.memory,pcie.link.gen.current,pcie.link.width.current,memory.total'
    $raw = & $smi "--query-gpu=$q" --format=csv,noheader,nounits 2>$null
    $rows = @()
    foreach ($line in @($raw)) {
      if (-not ("" + $line).Trim()) { continue }
      $c = ("" + $line).Split(',')
      if ($c.Count -ge 10) {
        $rows += [ordered]@{
          name         = Clean $c[0]
          tempC        = AsInt $c[1]
          utilPct      = AsInt $c[2]
          powerW       = AsNum $c[3]
          powerLimitW  = AsNum $c[4]
          coreClockMHz = AsInt $c[5]
          memClockMHz  = AsInt $c[6]
          pcieGen      = Clean $c[7]
          pcieWidth    = Clean $c[8]
          vramTotalMB  = AsInt $c[9]
        }
      }
    }
    if ($rows.Count) { $out.nvidia = [ordered]@{ present = $true; rows = @($rows) } }
  }
}

$out | ConvertTo-Json -Depth 6 -Compress
