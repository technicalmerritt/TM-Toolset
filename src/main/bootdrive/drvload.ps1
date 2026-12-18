# Storage drivers: Boot repair's loader, for a rescue system (WinPE) only.
# Loads into the RUNNING rescue system just the storage driver that matches this PC's
# storage chip, with drvload.exe. Nothing is installed on the PC's disks; it is gone
# after a restart. Output is one JSON document on stdout:
#   { ok, probe, matched: [ { inf, family, device } ], loaded: [ { inf, family, exit } ],
#     failed: [ { inf, family, exit } ], companions, companionsFailed, skipped, devices }
#   or { ok: false, probe, code } when nothing was loaded.
#
#   -ListFile <file>   UTF-8 JSON array written by TM Toolset in its own temp folder:
#                      [ { inf, ids, family, version, source, companions, role?, ccOnly? } ]
#                      with absolute paths. Entries with role 'ahci' are never chosen and
#                      ccOnly IDs never count.
#
# Choosing (plan 5): for each PCI device present, the INFs with an `ids` entry exactly
# equal (case-insensitive) to one of the device's own IDs. If several match, the highest
# DriverVer wins, then Dell before HP before own drivers. One INF per device; an INF chosen
# for two devices is loaded once. Its companions are loaded first.
#
# The device's IDs are its HardwareID list plus the CompatibleID entries that still name
# the chip (PCI\VEN_xxxx&DEV_xxxx, optionally &REV_xx): since Windows 10 the plain
# VEN&DEV IDs, which most storage INFs bind, are reported as compatible IDs. Class-only
# compatible IDs (PCI\VEN_8086&CC_0106, PCI\CC_0104) never count.
#
# If the hardware list can't be read (or lists no PCI device), nothing is loaded (probe 'none').
# Work is in functions; Main only runs when the script is not dot-sourced (tests stub
# Get-CimInstance, Get-WmiObject and Invoke-Drvload).

param(
  [string]$ListFile
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

$script:SettleSeconds = 5
$script:DrvloadPath = ''
$script:MaxEntries = 2000

# Printable ASCII only, capped.
function Get-Clean([object]$Value, [int]$Max = 300) {
  if ($null -eq $Value) { return '' }
  $s = ("$Value" -replace '[^\x20-\x7E]', '?').Trim()
  if ($s.Length -gt $Max) { $s = $s.Substring(0, $Max) }
  return $s
}

function Get-FileLeaf([string]$Path) {
  $p = "$Path" -replace '/', '\'
  $i = $p.LastIndexOf('\')
  if ($i -ge 0) { return $p.Substring($i + 1) }
  return $p
}

# drvload.exe of the RUNNING system (X:\Windows\System32 in WinPE), never a path from the list.
function Get-DrvloadPath {
  if ($script:DrvloadPath) { return $script:DrvloadPath }
  $root = "$env:SystemRoot"
  if (-not $root) { return '' }
  return (Join-Path (Join-Path $root 'System32') 'drvload.exe')
}

# An absolute path to an .inf file that exists, with no '..' part.
function Test-InfPath([object]$Path) {
  if ($Path -isnot [string]) { return $false }
  $p = [string]$Path
  if ($p.Length -lt 5 -or $p.Length -gt 400) { return $false }
  if (-not [System.IO.Path]::IsPathRooted($p)) { return $false }
  if (-not $p.EndsWith('.inf', [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
  foreach ($seg in ($p -split '[\\/]')) { if ($seg -eq '..' -or $seg -eq '.') { return $false } }
  try { return [bool](Test-Path -LiteralPath $p -PathType Leaf) } catch { return $false }
}

# Numeric compare of two DriverVer versions ("20.2.6.1025"): 1, 0 or -1.
function Compare-DrvVersion([string]$A, [string]$B) {
  $pa = @(("$A" -split '[^0-9]+') | Where-Object { $_ -ne '' })
  $pb = @(("$B" -split '[^0-9]+') | Where-Object { $_ -ne '' })
  $n = [Math]::Max($pa.Count, $pb.Count)
  for ($i = 0; $i -lt $n; $i++) {
    $x = [long]0; $y = [long]0
    if ($i -lt $pa.Count) { [void][long]::TryParse($pa[$i], [ref]$x) }
    if ($i -lt $pb.Count) { [void][long]::TryParse($pb[$i], [ref]$y) }
    if ($x -gt $y) { return 1 }
    if ($x -lt $y) { return -1 }
  }
  return 0
}

function Get-SourceRank([string]$Source) {
  switch -regex ("$Source") {
    '^dell$' { return 0 }
    '^hp$' { return 1 }
    '^own-' { return 2 }
    default { return 3 }
  }
}

# The list main wrote. Malformed entries are skipped (counted), never fatal.
function Read-DriverList([string]$File) {
  if (-not $File -or -not (Test-Path -LiteralPath $File -PathType Leaf)) { throw 'bad-list' }
  $raw = Get-Content -LiteralPath $File -Raw -Encoding UTF8
  $parsed = $raw | ConvertFrom-Json
  $items = @($parsed)
  $out = New-Object System.Collections.Generic.List[object]
  $skipped = 0
  foreach ($e in $items) {
    if ($out.Count -ge $script:MaxEntries) { $skipped++; continue }
    if ($null -eq $e -or $e -is [string] -or $e -is [ValueType]) { $skipped++; continue }
    if ("$($e.role)" -eq 'ahci') { $skipped++; continue }
    if (-not (Test-InfPath $e.inf)) { $skipped++; continue }
    $ids = New-Object System.Collections.Generic.List[string]
    foreach ($id in @($e.ids)) {
      if ($id -is [string] -and $id -match '^PCI\\VEN_[0-9A-Fa-f]{4}&DEV_[0-9A-Fa-f]{4}') { $ids.Add($id.ToUpperInvariant()) }
    }
    if ($ids.Count -eq 0) { $skipped++; continue }
    $comps = New-Object System.Collections.Generic.List[string]
    $badComp = $false
    foreach ($c in @($e.companions)) {
      if ($null -eq $c) { continue }
      if (Test-InfPath $c) { $comps.Add([string]$c) } else { $badComp = $true }
    }
    if ($badComp) { $skipped++; continue }
    $fam = "$($e.family)"
    if ($fam -notmatch '^(vmd|rst|amd|other)$') { $fam = 'other' }
    $out.Add([pscustomobject]@{
      inf = [string]$e.inf
      ids = $ids.ToArray()
      family = $fam
      version = (Get-Clean $e.version 40)
      rank = (Get-SourceRank "$($e.source)")
      companions = $comps.ToArray()
    })
  }
  return [pscustomobject]@{ entries = $out.ToArray(); skipped = $skipped }
}

# The PCI devices present: @( @{ ids = [string[]]; device = 'VEN_xxxx&DEV_xxxx' } ), or
# nothing ($null to the caller) when the hardware list can't be read or lists no PCI device.
# Callers wrap the result in @().
function Get-PciDevices {
  $rows = $null
  try { $rows = @(Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction Stop) } catch { $rows = $null }
  if ($null -eq $rows) {
    try { $rows = @(Get-WmiObject -Class Win32_PnPEntity -ErrorAction Stop) } catch { $rows = $null }
  }
  if ($null -eq $rows) { return }
  $out = New-Object System.Collections.Generic.List[object]
  foreach ($r in $rows) {
    if ($null -eq $r) { continue }
    $hw = @($r.HardwareID | Where-Object { $_ -is [string] } | ForEach-Object { $_.ToUpperInvariant() })
    if ($hw.Count -eq 0 -or -not ($hw[0].StartsWith('PCI\'))) { continue }
    $ids = New-Object System.Collections.Generic.List[string]
    foreach ($h in $hw) { if (-not $ids.Contains($h)) { $ids.Add($h) } }
    foreach ($c in @($r.CompatibleID)) {
      if ($c -isnot [string]) { continue }
      $u = $c.ToUpperInvariant()
      if ($u -match '^PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4}(&REV_[0-9A-F]{2})?$' -and -not $ids.Contains($u)) { $ids.Add($u) }
    }
    $dev = ''
    $m = [regex]::Match($hw[0], 'VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4}')
    if ($m.Success) { $dev = $m.Value }
    $out.Add([pscustomobject]@{ ids = $ids.ToArray(); device = $dev })
  }
  return $out.ToArray()
}

# One INF per device: exact ID match, highest DriverVer, then Dell, HP, own.
function Select-Drivers($Devices, $Entries) {
  $chosen = New-Object System.Collections.Generic.List[object]
  $seen = @{}
  foreach ($d in @($Devices)) {
    $best = $null
    foreach ($e in @($Entries)) {
      $hit = $false
      foreach ($id in $e.ids) { if ($d.ids -ccontains $id) { $hit = $true; break } }
      if (-not $hit) { continue }
      if ($null -eq $best) { $best = $e; continue }
      $cv = Compare-DrvVersion $e.version $best.version
      if ($cv -gt 0 -or ($cv -eq 0 -and $e.rank -lt $best.rank)) { $best = $e }
    }
    if ($null -eq $best) { continue }
    $key = $best.inf.ToUpperInvariant()
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $chosen.Add([pscustomobject]@{ entry = $best; device = $d.device })
  }
  return $chosen.ToArray()
}

# drvload.exe on one INF. Its output is captured and never reaches stdout. Returns the exit code.
function Invoke-Drvload([string]$Inf) {
  $exe = Get-DrvloadPath
  if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { return -1 }
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $o = & $exe $Inf 2>&1
    $code = $LASTEXITCODE
  } catch {
    $code = -2
  } finally {
    $ErrorActionPreference = $old
  }
  $null = $o
  if ($null -eq $code) { $code = -2 }
  return [int]$code
}

function Invoke-Settle {
  if ($script:SettleSeconds -gt 0) { Start-Sleep -Seconds $script:SettleSeconds }
  if (Get-Command -Name Update-HostStorageCache -ErrorAction SilentlyContinue) {
    try { Update-HostStorageCache -ErrorAction Stop | Out-Null } catch { }
  }
}

function Invoke-DrvloadList([string]$File) {
  $list = Read-DriverList $File
  $res = [ordered]@{ ok = $false; probe = 'none'; code = ''; matched = @(); loaded = @(); failed = @(); companions = 0; companionsFailed = 0; skipped = [int]$list.skipped; devices = 0 }
  # A PC always has PCI devices: an empty list means the hardware list didn't really read.
  $devices = @(Get-PciDevices)
  if ($devices.Count -eq 0) { $res.code = 'probe-none'; return $res }
  $res.probe = 'ok'
  $res.devices = $devices.Count
  $chosen = @(Select-Drivers $devices $list.entries)
  $matched = New-Object System.Collections.Generic.List[object]
  $loaded = New-Object System.Collections.Generic.List[object]
  $failed = New-Object System.Collections.Generic.List[object]
  if ($chosen.Count -gt 0 -and -not (Test-Path -LiteralPath (Get-DrvloadPath) -PathType Leaf)) {
    $res.code = 'no-drvload'
    return $res
  }
  $compDone = @{}
  foreach ($c in $chosen) {
    $e = $c.entry
    $matched.Add([ordered]@{ inf = (Get-FileLeaf $e.inf); family = $e.family; device = $c.device })
    foreach ($cp in $e.companions) {
      $k = $cp.ToUpperInvariant()
      if ($compDone.ContainsKey($k)) { continue }
      $compDone[$k] = $true
      $x = Invoke-Drvload $cp
      if ($x -eq 0) { $res.companions++ } else { $res.companionsFailed++ }
    }
    $code = Invoke-Drvload $e.inf
    $row = [ordered]@{ inf = (Get-FileLeaf $e.inf); family = $e.family; exit = $code }
    if ($code -eq 0) { $loaded.Add($row) } else { $failed.Add($row) }
  }
  if ($loaded.Count -gt 0) { Invoke-Settle }
  $res.ok = $true
  $res.matched = @($matched.ToArray())
  $res.loaded = @($loaded.ToArray())
  $res.failed = @($failed.ToArray())
  return $res
}

function Main {
  try {
    $res = Invoke-DrvloadList $ListFile
    $res | ConvertTo-Json -Depth 5 -Compress
  } catch {
    $code = 'error'
    if ("$($_.Exception.Message)" -eq 'bad-list') { $code = 'bad-list' }
    elseif ($_.Exception -is [System.ArgumentException] -or "$($_.FullyQualifiedErrorId)" -match 'Json') { $code = 'bad-list' }
    [ordered]@{ ok = $false; probe = 'none'; code = $code } | ConvertTo-Json -Depth 3 -Compress
  }
}

if ($MyInvocation.InvocationName -ne '.') { Main }
