# TM Toolset - GPU LIVE sensor collector (Phase 2)
# READ-ONLY. Long-running: emits one compact JSON line per tick, prefixed with
# @@SAMPLE@@, then sleeps. The parent process reads stdout line-by-line and
# forwards each sample to the renderer; it kills this process to stop.
#
# Sources (no third-party tools):
#   - All vendors: Windows GPU performance counters via Get-Counter
#       \GPU Engine(*)\Utilization Percentage   -> overall busy % (max across
#                                                   engine instances = Task Manager)
#       \GPU Adapter Memory(*)\Dedicated Usage  -> dedicated VRAM in use (bytes)
#   - NVIDIA only (when the driver's nvidia-smi is installed): full temp/clocks/fan/power set.
# Temperature/clock/fan/power for AMD/Intel are NOT exposed by Windows without a
# tool like HWiNFO, so they stay null and the UI says so honestly.
#
# NOTE: cannot be executed on the Linux build box - verify on Windows before trusting.
#
# Args: [0] interval ms (default 2000)   [1] max minutes safety cap (default 60)

param(
  [int]$IntervalMs = 2000,
  [int]$MaxMinutes = 60
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

if ($IntervalMs -lt 1000) { $IntervalMs = 1000 }   # floor: never hammer the box
if ($MaxMinutes -lt 1)    { $MaxMinutes = 1 }
if ($MaxMinutes -gt 240)  { $MaxMinutes = 240 }

function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ').Trim() }
# Number-or-null: nvidia-smi returns [N/A] / [Not Supported] for unsupported
# sensors (fan on laptops, power on low-end cards). Treat anything that isn't a
# clean number as null, never 0.
function NInt { param($v) $t = ("" + $v).Trim(); if ($t -match '^-?\d+(\.\d+)?$') { [int][math]::Round([double]$t) } else { $null } }
function NNum { param($v) $t = ("" + $v).Trim(); if ($t -match '^-?\d+(\.\d+)?$') { [math]::Round([double]$t, 1) } else { $null } }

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

# Detect nvidia-smi once. If absent, we rely on perf counters alone.
$haveSmi = $false
$smiPath = $null
try { $smiPath = Find-NvidiaSmi; if ($smiPath) { $haveSmi = $true } } catch { }
$nvQuery = 'name,temperature.gpu,utilization.gpu,power.draw,power.limit,clocks.current.graphics,clocks.current.memory,fan.speed,memory.total,memory.used,pcie.link.gen.current,pcie.link.width.current'

# Windows GPU performance counters, both read in ONE Get-Counter call (a call
# costs about a second, so two would halve the sample rate).
#   util: the busiest engine across all instances, which is how Task Manager
#         reports a single GPU figure (averaging would read far too low). 0-100.
#   vram: dedicated memory in use. GPU Adapter Memory instances are already
#         per-adapter totals (not per-process), so the largest is the adapter
#         actually using VRAM. A genuine 0 (idle iGPU) is reported as 0, not null.
# LIMITATION: these are the English counter names. Get-Counter wants localized
# paths, so on non-English Windows this returns nulls and the UI says the
# sensors can't be read. NVIDIA cards are unaffected (they use nvidia-smi).
$perfPaths = @('\GPU Engine(*)\Utilization Percentage', '\GPU Adapter Memory(*)\Dedicated Usage')
function Read-Perf {
  $r = @{ util = $null; vram = $null }
  try {
    $cs = @((Get-Counter -Counter $perfPaths -ErrorAction SilentlyContinue).CounterSamples)
    $u = @($cs | Where-Object { $_ -and $_.Path -like '*utilization percentage' })
    $v = @($cs | Where-Object { $_ -and $_.Path -like '*dedicated usage' })
    if ($u.Count) {
      $m = ($u | Measure-Object -Property CookedValue -Maximum).Maximum
      if ($null -ne $m) { $r.util = [int][math]::Round([math]::Min(100, [math]::Max(0, [double]$m))) }
    }
    if ($v.Count) {
      $b = ($v | Measure-Object -Property CookedValue -Maximum).Maximum
      if ($null -ne $b -and $b -ge 0) { $r.vram = [int][math]::Round([double]$b / 1MB) }
    }
  } catch { }
  return $r
}

function Read-Nvidia {
  if (-not $haveSmi) { return $null }
  try {
    $raw = & $smiPath "--query-gpu=$nvQuery" --format=csv,noheader,nounits 2>$null
    foreach ($line in @($raw)) {
      $t = ("" + $line).Trim()
      if (-not $t) { continue }
      # nvidia-smi CSV uses ", " (comma + space) - split on comma AND trim.
      $c = $t -split '\s*,\s*'
      if ($c.Count -ge 12) {
        return [ordered]@{
          name         = Clean $c[0]
          tempC        = NInt  $c[1]
          utilPct      = NInt  $c[2]
          powerW       = NNum  $c[3]
          powerLimitW  = NNum  $c[4]
          coreClockMHz = NInt  $c[5]
          memClockMHz  = NInt  $c[6]
          fanPct       = NInt  $c[7]
          vramTotalMB  = NInt  $c[8]
          vramUsedMB   = NInt  $c[9]
          pcieGen      = NInt  $c[10]
          pcieWidth    = NInt  $c[11]
        }
      }
    }
  } catch { }
  return $null
}

$deadline = (Get-Date).AddMinutes($MaxMinutes)

while ((Get-Date) -lt $deadline) {
  $t0 = Get-Date
  $nv = Read-Nvidia
  # nvidia-smi already gives per-GPU utilisation and VRAM, so skip the slower
  # performance counters when it answered; they are the fallback for everything else.
  $perf = if ($nv) { @{ util = $null; vram = $null } } else { Read-Perf }
  $sample = [ordered]@{
    ts         = (Get-Date).ToString('o')
    util       = $perf.util
    vramUsedMB = $perf.vram
    nvidia     = $nv
  }
  try {
    $json = $sample | ConvertTo-Json -Depth 4 -Compress
    [Console]::Out.WriteLine('@@SAMPLE@@' + $json)
    [Console]::Out.Flush()
  } catch { }
  # Sleep for what's left of the interval so the cadence stays close to it
  # (the read itself can take a second); never less than 250 ms between reads.
  $left = $IntervalMs - [int]((Get-Date) - $t0).TotalMilliseconds
  if ($left -lt 250) { $left = 250 }
  Start-Sleep -Milliseconds $left
}
