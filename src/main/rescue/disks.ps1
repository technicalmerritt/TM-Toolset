# TM Rescue: list the PC's disks, or open one read-only, or allow changes on one.
# Output is one JSON document on stdout. Only ever run inside WinPE (main checks).
#
#   -Action list                      read-only: every disk, its state and drive letters
#   -Action readonly -Number 1        read-only first, then online, then letters
#   -Action allow    -Number 1        writable, online, letters
#   -Protect 'F,G'                    letters of the TM stick: a disk holding one of
#                                     these (or X:, the RAM disk), or a boot or
#                                     system disk, is never changed. main checks the
#                                     same thing first; this is the second check.
#   -Expect <key>                     required for readonly / allow: the key the list
#                                     gave this disk. If disk -Number has another key
#                                     now (a drive was swapped and took its number),
#                                     nothing is changed.
#
# key: the first 32 hex characters of SHA-256 over UniqueId|SerialNumber|Size|
# FriendlyName, so it is the same for one disk across lists and differs when
# another disk takes its number.
#
# hasWindows: a lettered partition has \Windows\System32\config\SYSTEM.
# windowsLayout: the partition table looks like a Windows install (GPT with an
# EFI system partition, an MSR and a basic data partition, or MBR with an active
# NTFS partition). That is the only hint while a disk is offline.
#
# Drive letters are only added to basic data partitions (GPT basic data, or MBR
# FAT/NTFS/exFAT), never to EFI, MSR or recovery partitions.

param(
  [ValidateSet('list', 'readonly', 'allow')][string]$Action = 'list',
  [ValidateRange(-1, 255)][int]$Number = -1,
  [ValidatePattern('^[A-Za-z](,[A-Za-z])*$|^$')][string]$Protect = '',
  [ValidatePattern('^[0-9a-f]{32}$|^$')][string]$Expect = ''
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Emit($obj) { $obj | ConvertTo-Json -Depth 6 -Compress }
function Clean([string]$s, [int]$max) {
  if ($null -eq $s) { return '' }
  $t = ($s -replace '[^\x20-\x7E]', ' ' -replace '\s+', ' ').Trim()
  if ($t.Length -gt $max) { $t = $t.Substring(0, $max) }
  return $t
}

$BASIC_GPT = '{ebd0a0a2-b9e5-4433-87c0-68b6b72699c7}'
$ESP_GPT = '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'
$MSR_GPT = '{e3c9e316-0b5c-4db8-817d-f92df00215ae}'
$BASIC_MBR = @(1, 4, 6, 7, 11, 12, 14)

function Letters($n) {
  $out = @()
  try {
    foreach ($p in @(Get-Partition -DiskNumber $n -ErrorAction Stop)) {
      $l = "$($p.DriveLetter)".Trim()
      if ($l -match '^[A-Za-z]$') { $out += $l.ToUpper() }
    }
  } catch { }
  return ,$out
}

function HasWindows($letters) {
  foreach ($l in $letters) {
    if ($l -eq 'X') { continue }
    try { if (Test-Path -LiteralPath ($l + ':\Windows\System32\config\SYSTEM')) { return $true } } catch { }
  }
  return $false
}

function WindowsLayout($n) {
  $esp = $false; $msr = $false; $basic = $false; $activeNtfs = $false
  try {
    foreach ($p in @(Get-Partition -DiskNumber $n -ErrorAction Stop)) {
      $g = "$($p.GptType)".ToLower()
      if ($g -eq $ESP_GPT) { $esp = $true }
      elseif ($g -eq $MSR_GPT) { $msr = $true }
      elseif ($g -eq $BASIC_GPT) { $basic = $true }
      elseif (-not $g -and $null -ne $p.MbrType -and [int]$p.MbrType -eq 7 -and [bool]$p.IsActive) { $activeNtfs = $true }
    }
  } catch { }
  return (($esp -and $msr -and $basic) -or $activeNtfs)
}

function DiskKey($d) {
  $s = "$($d.UniqueId)|$($d.SerialNumber)|$([int64]$d.Size)|$($d.FriendlyName)"
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $h = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($s)) } finally { $sha.Dispose() }
  return ((($h | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 32))
}

function DiskInfo($d) {
  $letters = Letters $d.Number
  return [ordered]@{
    number     = [int]$d.Number
    key        = (DiskKey $d)
    model      = Clean "$($d.FriendlyName)" 60
    bus        = Clean "$($d.BusType)" 30
    size       = [int64]$d.Size
    offline    = [bool]$d.IsOffline
    readOnly   = [bool]$d.IsReadOnly
    boot       = [bool]$d.IsBoot
    system     = [bool]$d.IsSystem
    letters    = $letters
    hasWindows = (HasWindows $letters)
    windowsLayout = (WindowsLayout $d.Number)
  }
}

function IsProtected($d) {
  if ($d.IsBoot -or $d.IsSystem) { return $true }
  $guard = @('X')
  if ($Protect) { $guard += ($Protect.ToUpper() -split ',') }
  foreach ($l in (Letters $d.Number)) { if ($guard -contains $l) { return $true } }
  return $false
}

function AddLetters($n) {
  foreach ($p in @(Get-Partition -DiskNumber $n -ErrorAction SilentlyContinue)) {
    if ("$($p.DriveLetter)".Trim() -match '^[A-Za-z]$') { continue }
    $basic = $false
    if ($p.GptType) { $basic = ("$($p.GptType)".ToLower() -eq $BASIC_GPT) }
    elseif ($null -ne $p.MbrType) { $basic = ($BASIC_MBR -contains [int]$p.MbrType) }
    if (-not $basic) { continue }
    try { Add-PartitionAccessPath -DiskNumber $n -PartitionNumber $p.PartitionNumber -AssignDriveLetter -ErrorAction Stop } catch { }
  }
}

try {
  if (-not (Get-Command Get-Disk -ErrorAction SilentlyContinue)) {
    Emit ([ordered]@{ ok = $false; error = 'storage-cmdlets-missing' }); exit 0
  }

  if ($Action -eq 'list') {
    $disks = @()
    foreach ($d in @(Get-Disk | Sort-Object Number)) { $disks += (DiskInfo $d) }
    Emit ([ordered]@{ ok = $true; disks = $disks }); exit 0
  }

  if ($Number -lt 0) { Emit ([ordered]@{ ok = $false; error = 'no-disk' }); exit 0 }
  if (-not $Expect) { Emit ([ordered]@{ ok = $false; error = 'no-key' }); exit 0 }
  $d = Get-Disk -Number $Number
  if ((DiskKey $d) -ne $Expect) { Emit ([ordered]@{ ok = $false; error = 'changed' }); exit 0 }
  if (IsProtected $d) { Emit ([ordered]@{ ok = $false; error = 'protected' }); exit 0 }

  if ($Action -eq 'readonly') {
    # Read-only BEFORE online, so the disk is never online and writable, even for a moment.
    Set-Disk -Number $Number -IsReadOnly $true
    if ($d.IsOffline) { Set-Disk -Number $Number -IsOffline $false }
  } else {
    if ($d.IsOffline) { Set-Disk -Number $Number -IsOffline $false }
    Set-Disk -Number $Number -IsReadOnly $false
  }
  try { Update-Disk -Number $Number -ErrorAction SilentlyContinue } catch { }
  AddLetters $Number
  $after = Get-Disk -Number $Number
  Emit ([ordered]@{ ok = $true; disk = (DiskInfo $after) })
} catch {
  Emit ([ordered]@{ ok = $false; error = 'failed'; detail = (Clean "$($_.Exception.Message)" 200) })
}
