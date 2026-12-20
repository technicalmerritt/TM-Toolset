# Scam recovery: the Windows accounts on this PC, and the PC's own description.
#
# READ ONLY. Nothing on the PC is changed. Windows PowerShell 5.1, ASCII only.
#
# Prints one JSON object on stdout:
#   { "profiles": [ { "sid", "name", "path", "lastUseUtc" } ],
#     "computer": { "model", "serial", "windows" } }
#
# Where it reads:
#   HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList
#     Local accounts (S-1-5-21-...) and Microsoft Entra accounts (S-1-12-1-...)
#     only. ProfileImagePath is the account's folder: main keeps it and never
#     sends it to the screen. The app runs as administrator, often under
#     another account, so %USERPROFILE% is never used.
#   LocalProfileLoadTimeHigh/Low: when Windows last loaded the account (a
#     FILETIME). When it is missing, the date NTUSER.DAT was last written.
#   Win32_ComputerSystem, Win32_BIOS, Win32_OperatingSystem and the
#     CurrentVersion key: model, serial number and Windows edition, for the
#     report's facts block only.
#
# A value that cannot be read is left out or empty; the script never stops for
# one account. Nothing is logged.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$VerbosePreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

function Get-Text {
  param($v, [int]$max)
  if ($null -eq $v) { return '' }
  $s = [string]$v
  $s = ($s -replace '[\x00-\x1f\x7f]', ' ').Trim()
  if ($s.Length -gt $max) { $s = $s.Substring(0, $max) }
  return $s
}

function Get-IsoUtc {
  param([datetime]$d)
  return $d.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ', [Globalization.CultureInfo]::InvariantCulture)
}

$profiles = New-Object System.Collections.ArrayList
$listKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
$keys = @()
try { $keys = @(Get-ChildItem -LiteralPath $listKey) } catch { $keys = @() }

foreach ($k in $keys) {
  try {
    $sid = [string]$k.PSChildName
    if ($sid -cnotmatch '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*\z') { continue }
    if ($sid.Length -gt 184) { continue }
    $p = Get-ItemProperty -LiteralPath $k.PSPath
    $raw = [string]$p.ProfileImagePath
    if (-not $raw) { continue }
    $folder = [Environment]::ExpandEnvironmentVariables($raw)
    if ($folder -notmatch '^[A-Za-z]:\\') { continue }
    if ($folder.Length -gt 260) { continue }
    $name = Get-Text (Split-Path -Leaf $folder) 80
    if (-not $name) { continue }

    $last = $null
    try {
      $hi = $p.LocalProfileLoadTimeHigh
      $lo = $p.LocalProfileLoadTimeLow
      if ($null -ne $hi -and $null -ne $lo) {
        $ft = ([int64][uint32]$hi -shl 32) -bor [int64][uint32]$lo
        if ($ft -gt 0) { $last = [datetime]::FromFileTimeUtc($ft) }
      }
    } catch { $last = $null }
    if ($null -eq $last) {
      try {
        $nt = Join-Path $folder 'NTUSER.DAT'
        $fi = Get-Item -LiteralPath $nt -Force
        $last = $fi.LastWriteTimeUtc
      } catch { $last = $null }
    }
    $lastText = $null
    if ($null -ne $last -and $last.Year -ge 2000) { $lastText = Get-IsoUtc $last }

    [void]$profiles.Add([ordered]@{ sid = $sid; name = $name; path = $folder; lastUseUtc = $lastText })
  } catch { continue }
}

$model = ''
$serial = ''
$windows = ''
try {
  $cs = Get-CimInstance -ClassName Win32_ComputerSystem
  $model = Get-Text ((@([string]$cs.Manufacturer, [string]$cs.Model) | Where-Object { $_ }) -join ' ') 80
} catch { $model = '' }
try {
  $bios = Get-CimInstance -ClassName Win32_BIOS
  $serial = Get-Text $bios.SerialNumber 40
  if ($serial -match '^(0+|none|n/?a|default string|to be filled.*|system serial number)$') { $serial = '' }
} catch { $serial = '' }
try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem
  $caption = Get-Text (($os.Caption -replace '^Microsoft\s+', '')) 60
  $ver = ''
  try { $ver = Get-Text (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion 10 } catch { $ver = '' }
  $windows = Get-Text ((@($caption, $ver) | Where-Object { $_ }) -join ' ') 80
} catch { $windows = '' }

$out = [ordered]@{
  profiles = @($profiles)
  computer = [ordered]@{ model = $model; serial = $serial; windows = $windows }
}
$out | ConvertTo-Json -Depth 5 -Compress
