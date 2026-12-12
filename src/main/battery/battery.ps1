# TM Toolset - battery health (read-only). No admin required.
# Uses the Windows battery report (design vs full-charge capacity, cycle count)
# plus the live charge level. Makes no changes.
# The raw report is also handed to main (reportXml, base64) where a tested
# parser reads the extra detail (runtime estimates, capacity history).

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
function Clean { param([string]$s, [int]$max = 120)
  if (-not $s) { return '' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) { $c = [int][char]$ch; if ($c -ge 32 -and $c -le 126) { [void]$sb.Append($ch) } }
  $r = $sb.ToString().Trim(); if ($r.Length -gt $max) { $r = $r.Substring(0, $max) }; return $r
}
# Whole number from firmware text; $null when blank or the "unknown" value
# 0xFFFFFFFF (which would overflow [int]).
function Num { param($v)
  $s = ("$v") -replace '[^0-9]', ''
  if (-not $s -or $s.Length -gt 15) { return $null }
  $d = [double]$s
  if ($d -ge 4294967295) { return $null }
  return $d
}
# On any unhandled error, still emit a valid JSON object (with diagnostics) so
# the tab shows a clean message instead of a raw failure - and we can see where.
trap {
  $e = [ordered]@{ error = "$($_.Exception.Message)"; line = $_.InvocationInfo.ScriptLineNumber; near = ("$($_.InvocationInfo.Line)").Trim() }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}

$out = [ordered]@{}
$out.generatedAt = (Get-Date).ToString('o')

# Remove reports left behind by an earlier run that was cut off.
Safe { Get-ChildItem -LiteralPath $env:TEMP -Filter 'tm_batt_*.xml' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddMinutes(-10) } | Remove-Item -Force }

$bats = @()
$reportRead = $false
$reportXml = $null
$tmp = Join-Path $env:TEMP ("tm_batt_" + ([guid]::NewGuid().ToString('N')) + ".xml")
try {
  Safe { powercfg /batteryreport /output "$tmp" /XML | Out-Null }
  if (Test-Path -LiteralPath $tmp) {
    $bytes = $null; try { $bytes = [IO.File]::ReadAllBytes($tmp) } catch { $bytes = $null }
    if ($bytes -and $bytes.Length -gt 0 -and $bytes.Length -le 4194304) { $reportXml = [Convert]::ToBase64String($bytes) }
    $xml = $null
    try { [xml]$xml = Get-Content -LiteralPath $tmp -Raw -Encoding UTF8 } catch { $xml = $null }
    if ($xml -and $xml.BatteryReport) {
      $reportRead = $true
      foreach ($b in @($xml.BatteryReport.Batteries.Battery)) {
        if (-not $b) { continue }
        try {
          $design = Num $b.DesignCapacity
          $full   = Num $b.FullChargeCapacity
          $cycNum = Num $b.CycleCount
          if ($cycNum -eq 0) { $cycNum = $null }   # 0 = not reported by the firmware
          # A brand-new pack can report full charge slightly ABOVE design capacity,
          # which would make wear negative and health read over 100%. Clamp to 0.
          $wear = $null
          if ($design -gt 0 -and $null -ne $full) { $wear = [math]::Round((1 - ($full / $design)) * 100, 1); if ($wear -lt 0) { $wear = 0 } }
          $bats += [ordered]@{
            id                 = (Clean "$($b.Id)" 90)
            manufacturer       = (Clean "$($b.Manufacturer)" 60)
            serial             = (Clean "$($b.SerialNumber)" 60)
            chemistry          = (Clean "$($b.Chemistry)" 20)
            relativeCapacity   = ("$($b.RelativeCapacity)".Trim() -eq '1')
            designCapacity     = $design
            fullChargeCapacity = $full
            cycleCount         = $cycNum
            wearPct            = $wear
          }
        } catch { }
      }
    }
  }
} finally {
  Safe { Remove-Item -LiteralPath $tmp -Force }
}

# Live charge / power state
$cur = $null; $onLine = $null
$w = @(Safe { @(Get-CimInstance Win32_Battery) })
$w = @($w | Where-Object { $_ })
if ($w.Count -gt 0) { $cur = $w[0].EstimatedChargeRemaining }
$live = @()
$bs = @(Safe { @(Get-CimInstance -Namespace root\wmi -ClassName BatteryStatus) })
foreach ($s in @($bs | Where-Object { $_ })) {
  try {
    if ($null -eq $onLine) { $onLine = [bool]$s.PowerOnline }
    $live += [ordered]@{
      instance          = (Clean "$($s.InstanceName)" 120)
      powerOnline       = [bool]$s.PowerOnline
      charging          = [bool]$s.Charging
      discharging       = [bool]$s.Discharging
      chargeRate        = (Safe { [double]$s.ChargeRate })
      dischargeRate     = (Safe { [double]$s.DischargeRate })
      voltage           = (Num $s.Voltage)
      remainingCapacity = (Num $s.RemainingCapacity)
    }
  } catch { }
}

$batCount = 0
try { $batCount = [int]((@($bats) | Measure-Object).Count) } catch { $batCount = 0 }

# Two packs (some ThinkPads): the PC's charge is the whole of both, not the first pack's.
if ($w.Count -gt 1) {
  $pct = $null
  try {
    $rem = 0; $fullSum = 0
    foreach ($l in @($live)) { if ($null -ne $l.remainingCapacity) { $rem += $l.remainingCapacity } }
    foreach ($b in @($bats)) { if ($null -ne $b.fullChargeCapacity) { $fullSum += $b.fullChargeCapacity } }
    if (@($live).Count -eq $w.Count -and $batCount -eq $w.Count -and $fullSum -gt 0 -and $rem -gt 0) { $pct = [int][math]::Min(100, [math]::Round(100 * $rem / $fullSum)) }
  } catch { $pct = $null }
  if ($null -eq $pct) {
    $vals = @($w | ForEach-Object { $_.EstimatedChargeRemaining } | Where-Object { $null -ne $_ })
    if ($vals.Count -gt 0) { $pct = [int][math]::Round((($vals | Measure-Object -Average).Average)) }
  }
  if ($null -ne $pct) { $cur = $pct }
}
$out.hasBattery       = ($batCount -gt 0)
$out.batteries        = @($bats)
$out.reportRead       = $reportRead
$out.wmiBatteryCount  = $w.Count
$out.currentChargePct = $cur
$out.onACPower        = $onLine
$out.live             = @($live)
$out.reportXml        = $reportXml

$out | ConvertTo-Json -Depth 5 -Compress
