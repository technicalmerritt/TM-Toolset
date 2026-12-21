# TM Toolset - Boot repair engine (Windows PowerShell 5.1).
#
# Rebuilds the Windows boot files on the boot partition (EFI system partition,
# or the active partition on an old MBR/BIOS disk) of a customer's drive, the
# way a technician would by hand: give the boot partition a temporary drive
# letter, run "bcdboot <Windows> /s <letter>: /f UEFI", check, remove the letter.
#
# Two situations:
#   bench  - the customer's drive is in a USB caddy on a working Windows PC;
#   rescue - the customer's PC is started from a WinPE stick (Medicat "Mini
#            Windows 10" and the like; SystemDrive X:, MiniNT key present).
#
# Modes: scan | run | format | cleanup | console | check | checktidy | repairfiles
#   scan     reads only. JSON on stdout. Lists Windows installs and their boot
#            partition, with an identity record main keeps to itself.
#   run      re-checks everything against the identity main passes back, then
#            backs up and repairs. Refuses with a short code on any difference.
#   format   the explicit escalation: quick-format the EFI partition (GPT only,
#            by volume GUID or the re-fetched partition object), then repair.
#   cleanup  removes a temporary letter left behind by a killed run, only if
#            the letter still points at the same volume.
#   console  the same scan and run, typed at a console (TM-BootFix.cmd).
#   check    bench only, reads only: "Check this Windows". Re-checks the identity
#            like run, then reads copies of the customer's boot menu, hives and
#            event logs in a workspace on the bench PC and returns nine findings
#            and a verdict (is a boot repair likely to help?). Never writes to
#            the customer's disk; the only native tools are reg.exe and
#            bcdedit.exe, on those copies.
#   checktidy unloads the check's two fixed hive mounts and removes leftover
#            check workspaces and file-repair scratch folders (after a killed or
#            abandoned check or file repair). Counts only.
#   repairfiles bench only, CHANGES THE CUSTOMER'S DISK: "Repair Windows files".
#            Re-checks the identity and every gate itself, mounts a Windows ISO
#            read-only, runs DISM /RestoreHealth offline against the disk with
#            that ISO as the only source, then SFC offline; dismounts and tidies.
#
# Output conventions (ps-runner): one JSON object on stdout; progress on stderr
# as "@@STEP@@<step>: <plain words>" and markers "@@STEP@@#letter L {guid}",
# "@@STEP@@#letter-removed", "@@STEP@@#writing", "@@STEP@@#iso-mounted",
# "@@STEP@@#iso-released", "@@STEP@@#tool <process id>", "@@STEP@@#tool-done".
#
# Safety: every side effect goes through a small wrapper (Invoke-Native,
# Add-TempLetter, Remove-TempLetter, Copy-EspBackup, Format-EspVolume,
# Get-FreeLetter, Test-CancelRequested, Rename-OldBcd) so the logic can be
# tested against stubs. Native tools are run only from the RUNNING system's
# System32 folder, never from PATH or from the customer's disk. Nothing here
# writes to the firmware (NVRAM): bcdboot always gets /s.
param(
  [string]$Mode = 'scan',
  [string]$AppLetter = '',
  [string]$BackupRoot = '',
  [string]$CancelFile = '',
  [string]$DiskGuid = '',
  [string]$DiskSig = '',
  [string]$DiskSize = '',
  [string]$PartGuid = '',
  [string]$PartOffset = '',
  [string]$PartSize = '',
  [string]$WinLetter = '',
  [string]$WinPartGuid = '',
  [string]$WinOffset = '',
  [string]$Firmware = '',
  [string]$Cert = '',
  [string]$Locale = '',
  [string]$Fresh = '0',
  [string]$Bench = '1',
  [string]$SameAsWin = '0',
  [string]$Letter = '',
  [string]$VolumeGuid = '',
  [string]$IsoPath = ''
)

$script:EspType = '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'
$script:BasicDataType = '{ebd0a0a2-b9e5-4433-87c0-68b6b72699c7}'
$script:MaxEspBytes = [int64]2147483648
$script:ConsoleMode = $false
$script:Writing = $false
$script:RefreshTimeoutSec = 15
$script:RefreshGivenUp = $false
$script:LetterHow = ''
$script:HealthTimeoutMs = 20000
$script:HealthGivenUp = $false

# ---------------------------------------------------------------------------
# Output helpers
# ---------------------------------------------------------------------------

function Write-Step {
  param([string]$Id, [string]$Text)
  if ($script:ConsoleMode) { Write-Host ('  - ' + $Text); return }
  try { [Console]::Error.WriteLine('@@STEP@@' + $Id + ': ' + $Text) } catch { }
}

function Write-Marker {
  param([string]$Text)
  if ($script:ConsoleMode) { return }
  try { [Console]::Error.WriteLine('@@STEP@@#' + $Text) } catch { }
}

function Get-CleanText {
  param($s)
  if ($null -eq $s) { return '' }
  return ((('' + $s) -replace '[^\x20-\x7E]', ' ').Trim())
}

function ConvertTo-PartStyle {
  param($v)
  $s = ('' + $v).Trim().ToUpper()
  if ($s -eq '1' -or $s -eq 'MBR') { return 'MBR' }
  if ($s -eq '2' -or $s -eq 'GPT') { return 'GPT' }
  return 'RAW'
}

function ConvertTo-BusName {
  param($v)
  $s = ('' + $v).Trim()
  $map = @{ '0' = 'Unknown'; '1' = 'SCSI'; '2' = 'ATAPI'; '3' = 'ATA'; '4' = '1394'; '5' = 'SSA'; '6' = 'Fibre Channel'; '7' = 'USB'; '8' = 'RAID'; '9' = 'iSCSI'; '10' = 'SAS'; '11' = 'SATA'; '12' = 'SD'; '13' = 'MMC'; '14' = 'Virtual'; '15' = 'Virtual'; '16' = 'Storage Spaces'; '17' = 'NVMe' }
  if ($map.ContainsKey($s)) { return $map[$s] }
  return (Get-CleanText $s)
}

function Format-Sig {
  param($v)
  if ($null -eq $v -or ('' + $v) -eq '') { return '' }
  try { return ('{0:X8}' -f [uint32]$v) } catch { return '' }
}

function Get-VolGuidPath {
  param($paths)
  foreach ($a in @($paths)) {
    $m = [regex]::Match(('' + $a), '^\\\\\?\\Volume\{[0-9A-Fa-f-]{36}\}\\$')
    if ($m.Success) { return $m.Value }
  }
  return ''
}

# ---------------------------------------------------------------------------
# Pure rules (no side effects; unit tested)
# ---------------------------------------------------------------------------

# A disk's identity: GPT disk GUID or MBR signature. '' = no usable identity.
function Get-DiskIdentity {
  param($Disk)
  if ($Disk.style -eq 'GPT' -and ('' + $Disk.guid) -match '^\{[0-9A-Fa-f-]{36}\}$' -and $Disk.guid -ne '{00000000-0000-0000-0000-000000000000}') { return 'GPT:' + $Disk.guid.ToUpper() }
  if ($Disk.style -eq 'MBR' -and ('' + $Disk.signature) -match '^[0-9A-F]{8}$' -and $Disk.signature -ne '00000000') { return 'MBR:' + $Disk.signature }
  return ''
}

function Get-IdentityCounts {
  param($Disks)
  $c = @{}
  foreach ($d in @($Disks)) {
    $id = Get-DiskIdentity $d
    if (-not $id) { continue }
    if ($c.ContainsKey($id)) { $c[$id]++ } else { $c[$id] = 1 }
  }
  return $c
}

# The same test as Ventoy's own installer (and bootdrive/sticks.ps1): partition 1
# starts at 1 MiB, partition 2 follows it directly and is exactly 32 MiB. When the
# sizes come from diskpart they are rounded, so the test is looser (safer) there.
function Test-VentoyLayout {
  param($Disk)
  $ps = @($Disk.parts | Sort-Object { [int64]$_.offset })
  if ($ps.Count -lt 2) { return $false }
  $p1 = $ps[0]; $p2 = $ps[1]
  if ([int64]$p1.offset -ne 1048576) { return $false }
  if ($Disk.approx) {
    return ([math]::Abs([int64]$p2.size - 33554432) -le 1048576 -and [int64]$p2.offset -gt [int64]$p1.offset)
  }
  return ([int64]$p2.size -eq 33554432 -and [int64]$p2.offset -eq ([int64]$p1.offset + [int64]$p1.size))
}

# Why a disk must never be offered or written. Returns reasons (protected) and
# warnings (shown, not protecting). Ctx: mode, systemDrive, appLetters,
# backupLetter, peSource.
function Get-ProtectedReasons {
  param($Disk, $Ctx, $IdCounts)
  $reasons = @(); $warnings = @()
  $letters = @($Disk.parts | ForEach-Object { '' + $_.letter } | Where-Object { $_ })
  if ($Ctx.systemDrive -and ($letters -contains $Ctx.systemDrive)) { $reasons += 'system-drive' }
  foreach ($l in @($Ctx.appLetters) + @($Ctx.backupLetter)) {
    if ($l -and ($letters -contains $l)) { $reasons += 'app-drive'; break }
  }
  if (Test-VentoyLayout $Disk) { $reasons += 'ventoy' }
  if ($Ctx.peSource -and ($letters -contains $Ctx.peSource)) { $reasons += 'pe-source' }
  if ($Disk.isBoot) { $reasons += 'boot' }
  if ($Disk.isSystem) {
    if ($Ctx.mode -eq 'rescue') { $warnings += 'isSystem-rescue' } else { $reasons += 'system' }
  }
  if ($Disk.isOffline) { $reasons += 'offline' }
  if ($Disk.isReadOnly) { $reasons += 'read-only' }
  $id = Get-DiskIdentity $Disk
  if (-not $id) { $reasons += 'no-identity' }
  elseif ($IdCounts -and $IdCounts.ContainsKey($id) -and $IdCounts[$id] -gt 1) { $reasons += 'clone' }
  return @{ reasons = @($reasons); warnings = @($warnings) }
}

function Get-EspStatus {
  param($Fs)
  $f = ('' + $Fs).Trim().ToUpper()
  if ($f -eq 'FAT32' -or $f -eq 'FAT' -or $f -eq 'FAT16' -or $f -eq 'FAT12') { return 'ok' }
  if ($f -eq '' -or $f -eq 'RAW') { return 'raw' }
  return 'not-fat'
}

function Test-IsEsp {
  param($Part, [string]$Style)
  if ($Style -eq 'GPT') { return (('' + $Part.gptType).ToLower() -eq $script:EspType) }
  if ($Style -eq 'MBR') { return ([int]$Part.mbrType -eq 239) }
  return $false
}

# The boot partition for a Windows install, on the SAME disk only.
# Returns @{ kind = esp|mbr-active|missing|multiple|other-disk|no-active; part }
function Find-BootPartition {
  param($Disk, $AllDisks, $ProtectedNumbers)
  $esps = @($Disk.parts | Where-Object { Test-IsEsp $_ $Disk.style })
  if ($esps.Count -eq 1) { return @{ kind = 'esp'; part = $esps[0] } }
  if ($esps.Count -gt 1) { return @{ kind = 'multiple'; part = $null } }
  if ($Disk.style -eq 'MBR') {
    $act = @($Disk.parts | Where-Object { $_.isActive })
    if ($act.Count -eq 1) { return @{ kind = 'mbr-active'; part = $act[0] } }
    return @{ kind = 'no-active'; part = $null }
  }
  foreach ($o in @($AllDisks)) {
    if ($o.number -eq $Disk.number) { continue }
    if ($ProtectedNumbers -contains [string]$o.number) { continue }
    if (@($o.parts | Where-Object { Test-IsEsp $_ $o.style }).Count -gt 0) { return @{ kind = 'other-disk'; part = $null } }
  }
  return @{ kind = 'missing'; part = $null }
}

function Get-WindowsName {
  param([int]$Build)
  if ($Build -ge 22000) { return 'Windows 11' }
  if ($Build -ge 10240) { return 'Windows 10' }
  if ($Build -ge 9600) { return 'Windows 8.1' }
  if ($Build -ge 9200) { return 'Windows 8' }
  if ($Build -ge 7600) { return 'Windows 7' }
  if ($Build -gt 0) { return 'Windows' }
  return 'Windows (version unknown)'
}

# The machine type of a PE file (ntoskrnl.exe) from its first bytes.
function Get-PeMachineFromBytes {
  param([byte[]]$Bytes)
  if (-not $Bytes -or $Bytes.Length -lt 64) { return 'unknown' }
  if ($Bytes[0] -ne 0x4D -or $Bytes[1] -ne 0x5A) { return 'unknown' }
  $pe = [BitConverter]::ToInt32($Bytes, 0x3C)
  if ($pe -lt 0 -or $pe + 6 -gt $Bytes.Length) { return 'unknown' }
  if ($Bytes[$pe] -ne 0x50 -or $Bytes[$pe + 1] -ne 0x45 -or $Bytes[$pe + 2] -ne 0 -or $Bytes[$pe + 3] -ne 0) { return 'unknown' }
  $m = [BitConverter]::ToUInt16($Bytes, $pe + 4)
  if ($m -eq 0x8664) { return 'x64' }
  if ($m -eq 0xAA64) { return 'arm64' }
  if ($m -eq 0x14C) { return 'x86' }
  return 'unknown'
}

# The UEFI fallback boot file (\EFI\Boot\<name>) for a CPU type. bcdboot writes the
# one that matches the Windows it copies from: bootx64.efi on Intel and AMD PCs,
# bootaa64.efi on ARM PCs. Unknown type: '' (the caller then accepts any of them).
function Get-FallbackBootName {
  param([string]$Arch)
  switch ($Arch) { 'x64' { return 'bootx64.efi' } 'arm64' { return 'bootaa64.efi' } 'x86' { return 'bootia32.efi' } default { return '' } }
}

# Is the fallback boot file in this boot partition (root such as 'S:\' or a volume
# GUID path ending in '\')? Checked for the Windows' own CPU type when it is known.
function Test-FallbackBootFile {
  param([string]$Root, [string]$Arch)
  $n = Get-FallbackBootName $Arch
  if ($n) { return (Test-PathFile ($Root + 'EFI\Boot\' + $n)) }
  foreach ($x in @('bootx64.efi', 'bootaa64.efi', 'bootia32.efi')) { if (Test-PathFile ($Root + 'EFI\Boot\' + $x)) { return $true } }
  return $false
}

function Get-RunningArch {
  $a = '' + $env:PROCESSOR_ARCHITEW6432
  if (-not $a) { $a = '' + $env:PROCESSOR_ARCHITECTURE }
  switch ($a.ToUpper()) { 'AMD64' { return 'x64' } 'ARM64' { return 'arm64' } 'X86' { return 'x86' } default { return 'unknown' } }
}

# Signer family of a boot manager from the certificate names on it.
function Get-SignerFamily {
  param([string[]]$Names)
  $all = (@($Names) -join ' | ')
  if ($all -match 'Windows UEFI CA 2023') { return '2023' }
  if ($all -match 'Windows Production PCA 2011') { return '2011' }
  return 'unknown'
}

# Which Microsoft Windows CAs the firmware's Secure Boot db holds (rescue mode only).
function Get-DbFamilies {
  param([byte[]]$Bytes)
  $r = @{ has2011 = $false; has2023 = $false; read = $false }
  if (-not $Bytes -or $Bytes.Length -eq 0) { return $r }
  $r.read = $true
  $a = [Text.Encoding]::ASCII.GetString($Bytes)
  if ($a -match 'Windows UEFI CA 2023') { $r.has2023 = $true }
  if ($a -match 'Windows Production PCA 2011') { $r.has2011 = $true }
  return $r
}

# Which boot manager to write when the technician leaves it on automatic.
# Existing: signer family of the current bootmgfw.efi. Db: Get-DbFamilies (or $null).
function Resolve-CertChoice {
  param([string]$Existing, $Db, [bool]$HasEfiEx, [bool]$SupportsBootex, $Dbx)
  $warn = @()
  $auto = '2011'
  if ($Dbx -and $Dbx.read -and $Dbx.has2011) {
    # This PC's firmware has revoked the 2011 CA (KB5025885): only a 2023-signed boot manager can start.
    $auto = '2023'
    $warn += 'cert-revoked-2011'
  } elseif ($Existing -eq '2023' -or $Existing -eq '2011') {
    $auto = $Existing
  } elseif ($Db -and $Db.read -and $Db.has2023 -and -not $Db.has2011) {
    $auto = '2023'
  } else {
    $warn += 'cert-unknown'
  }
  $can2023 = [bool]($HasEfiEx -and $SupportsBootex)
  return @{ auto = $auto; warnings = @($warn); can2023 = $can2023; existing = $Existing }
}

function Get-BcdbootCaps {
  param([string]$Text)
  return @{ supportsBootex = [bool]($Text -match '(?i)/bootex\b'); supportsOffline = [bool]($Text -match '(?i)/offline\b') }
}

# The exact bcdboot arguments. /s is always there: without it bcdboot writes to
# the RUNNING PC's own boot partition and firmware.
function Get-BcdbootArgs {
  param([string]$WinLetter, [string]$TargetLetter, [string]$FirmwareKind, [string]$LocaleName, [string]$CertFamily, $Caps)
  $a = @(($WinLetter + ':\Windows'), '/s', ($TargetLetter + ':'), '/f', $FirmwareKind)
  if ($LocaleName) { $a += @('/l', $LocaleName) }
  $a += '/v'
  if ($FirmwareKind -eq 'UEFI') {
    if ($Caps -and $Caps.supportsOffline) { $a += '/offline' }
    if ($CertFamily -eq '2023') { $a += '/bootex' }
  }
  return $a
}

# A free letter, searched Z..D. Never A, B, C or X, never a letter in use, never
# one in Exclude (the app's and the backup's letters).
function Select-FreeLetter {
  param($Used, $Exclude)
  $u = @{}
  foreach ($l in @($Used) + @($Exclude)) { if ($l) { $u[('' + $l).Substring(0, 1).ToUpper()] = $true } }
  foreach ($c in [char[]]'ZYWVUTSRQPONMLKJIHGFED') {
    $s = [string]$c
    if (-not $u.ContainsKey($s)) { return $s }
  }
  return ''
}

# ---- diskpart (tier 2: English output only) ----

function ConvertFrom-DiskpartSize {
  param([string]$Text)
  $m = [regex]::Match(('' + $Text).Trim(), '^(\d+)\s*(B|KB|MB|GB|TB)$', 'IgnoreCase')
  if (-not $m.Success) { return [int64]-1 }
  $n = [int64]$m.Groups[1].Value
  switch ($m.Groups[2].Value.ToUpper()) { 'B' { return $n } 'KB' { return $n * 1024 } 'MB' { return $n * 1048576 } 'GB' { return $n * 1073741824 } 'TB' { return $n * 1099511627776 } }
  return [int64]-1
}

# A diskpart table (header line, dashes line, rows) as rows of name -> text,
# cut by the positions of the dashes. The '*' marker (selected item) is ignored.
function ConvertFrom-DiskpartTable {
  param([string[]]$Lines)
  $rows = @()
  for ($i = 1; $i -lt $Lines.Count; $i++) {
    if ($Lines[$i] -notmatch '^\s*-{2,}(\s+-{2,})+\s*$') { continue }
    $dash = $Lines[$i]; $head = $Lines[$i - 1]
    $cols = @()
    foreach ($m in [regex]::Matches($dash, '-+')) { $cols += @{ start = $m.Index; len = $m.Length } }
    $names = @()
    for ($c = 0; $c -lt $cols.Count; $c++) {
      $st = $cols[$c].start
      $en = $head.Length
      if ($c + 1 -lt $cols.Count) { $en = [math]::Min($head.Length, $cols[$c + 1].start) }
      if ($st -lt $head.Length) { $names += $head.Substring($st, $en - $st).Trim() } else { $names += '' }
    }
    for ($j = $i + 1; $j -lt $Lines.Count; $j++) {
      $ln = $Lines[$j]
      if ($ln -match '^\s*$') { break }
      $row = @{}
      for ($c = 0; $c -lt $cols.Count; $c++) {
        $st = $cols[$c].start
        $en = $ln.Length
        if ($c + 1 -lt $cols.Count) { $en = [math]::Min($ln.Length, $cols[$c + 1].start) }
        if ($st -lt $ln.Length) { $row[$names[$c]] = $ln.Substring($st, $en - $st).Trim() } else { $row[$names[$c]] = '' }
      }
      $row['_selected'] = ($ln -match '^\s*\*')
      $rows += $row
    }
    break
  }
  return ,$rows
}

function ConvertFrom-DiskpartListDisk {
  param([string[]]$Lines)
  $text = $Lines -join "`n"
  if ($text -notmatch 'Disk ###') { return @{ ok = $false; disks = @() } }
  $out = @()
  foreach ($r in (ConvertFrom-DiskpartTable $Lines)) {
    $m = [regex]::Match(('' + $r['Disk ###']).Replace('*', '').Trim(), '^Disk (\d+)$')
    if (-not $m.Success) { continue }
    $out += @{ number = [int]$m.Groups[1].Value; status = ('' + $r['Status']); size = (ConvertFrom-DiskpartSize $r['Size']); gpt = (('' + $r['Gpt']).Trim() -eq '*') }
  }
  return @{ ok = $true; disks = @($out) }
}

function ConvertFrom-DiskpartDetailDisk {
  param([string[]]$Lines)
  $r = @{ ok = $false; model = ''; diskId = ''; type = ''; readOnly = $false; bootDisk = $false; system = $false; volumes = @() }
  $first = @($Lines | Where-Object { $_ -match '\S' } | Select-Object -First 1)
  if ($first.Count) { $r.model = Get-CleanText $first[0] }
  foreach ($ln in $Lines) {
    if ($ln -match '^\s*Disk ID\s*:\s*(\S+)') { $r.diskId = $Matches[1].Trim().ToUpper(); $r.ok = $true }
    elseif ($ln -match '^\s*Type\s*:\s*(.+)$') { $r.type = Get-CleanText $Matches[1] }
    elseif ($ln -match '^\s*Read-only\s*:\s*(\S+)') { $r.readOnly = ($Matches[1] -match '^Yes') }
    elseif ($ln -match '^\s*Current Read-only State\s*:\s*(\S+)') { if ($Matches[1] -match '^Yes') { $r.readOnly = $true } }
    elseif ($ln -match '^\s*Boot Disk\s*:\s*(\S+)') { $r.bootDisk = ($Matches[1] -match '^Yes') }
  }
  $vols = ConvertFrom-DiskpartTable $Lines
  foreach ($v in $vols) { if (('' + $v['Info']) -match 'System') { $r.system = $true }; if (('' + $v['Info']) -match 'Boot') { $r.bootDisk = $true } }
  $r.volumes = $vols
  return $r
}

function ConvertFrom-DiskpartDetailPartition {
  param([string[]]$Lines)
  $r = @{ ok = $false; type = ''; active = $false; offset = [int64]-1; partId = ''; letter = ''; fs = ''; label = '' }
  foreach ($ln in $Lines) {
    if ($ln -match '^\s*Type\s*:\s*(\S+)') { $r.type = $Matches[1].Trim().ToLower() }
    elseif ($ln -match '^\s*Active\s*:\s*(\S+)') { $r.active = ($Matches[1] -match '^Yes') }
    elseif ($ln -match '^\s*Offset in Bytes\s*:\s*(\d+)') { $r.offset = [int64]$Matches[1]; $r.ok = $true }
    elseif ($ln -match '^\s*Partition Id\s*:\s*(\{[0-9A-Fa-f-]{36}\})') { $r.partId = $Matches[1].ToUpper() }
  }
  $vols = ConvertFrom-DiskpartTable $Lines
  if ($vols.Count -ge 1) {
    $v = $vols[0]
    $l = ('' + $v['Ltr']).Trim()
    if ($l -match '^[A-Za-z]$') { $r.letter = $l.ToUpper() }
    $r.fs = ('' + $v['Fs']).Trim().ToUpper()
    $r.label = Get-CleanText $v['Label']
  }
  return $r
}

# Split one diskpart session's output into per-partition chunks by the English
# "Partition N is now the selected partition." lines.
function Split-DiskpartPartitions {
  param([string[]]$Lines)
  $chunks = @{}
  $cur = $null
  foreach ($ln in $Lines) {
    $m = [regex]::Match($ln, '^\s*Partition (\d+) is now the selected partition')
    if ($m.Success) { $cur = [int]$m.Groups[1].Value; $chunks[$cur] = New-Object System.Collections.ArrayList; continue }
    if ($null -ne $cur) { [void]$chunks[$cur].Add($ln) }
  }
  return $chunks
}

# ---- bcdedit ----

# Blocks of element -> value, matched on element names only (headings are
# translated, element names are not).
function ConvertFrom-BcdeditEnum {
  param([string[]]$Lines)
  $blocks = @()
  $cur = $null; $last = ''
  $all = @($Lines)
  for ($i = 0; $i -lt $all.Count; $i++) {
    $ln = '' + $all[$i]
    $next = ''
    if ($i + 1 -lt $all.Count) { $next = '' + $all[$i + 1] }
    if ($next -match '^-{3,}\s*$') {
      if ($cur) { $blocks += $cur }
      $cur = @{ _heading = (Get-CleanText $ln) }
      $i++
      continue
    }
    if ($ln -match '^\s*$') { continue }
    if ($null -eq $cur) { continue }
    if ($ln -match '^(\S+)\s+(.*)$') {
      $k = $Matches[1].ToLower(); $v = $Matches[2].Trim()
      # The first element is the identifier, whose name is translated on some
      # Windows languages (Bezeichner, identificateur ...): kept by position too.
      if (-not $cur.ContainsKey('_first')) { $cur['_first'] = $v }
      $cur[$k] = $v; $last = $k
    } elseif ($ln -match '^\s+(\S.*)$' -and $last) {
      $cur[$last] = ($cur[$last] + ' ' + $Matches[1].Trim())
    }
  }
  if ($cur) { $blocks += $cur }
  return ,$blocks
}

# Does a BCD store boot this Windows? Loader: device and osdevice are
# partition=<Win>: and path is winload. Default: {bootmgr}'s default is that
# loader and its device is the boot partition.
function Test-BcdStore {
  param($Blocks, [string]$WinL, [string]$BootL, [string]$FirmwareKind)
  $want = 'partition=' + $WinL.ToUpper() + ':'
  $loaders = @($Blocks | Where-Object { ('' + $_['path']) -match '(?i)\\Windows\\system32\\winload\.(efi|exe)$' -and ('' + $_['device']).ToUpper() -eq $want -and ('' + $_['osdevice']).ToUpper() -eq $want })
  $r = @{ loader = ($loaders.Count -gt 0); default = $false; loaderId = '' }
  if (-not $r.loader) { return $r }
  $ids = @($loaders | ForEach-Object { ('' + $_['identifier']).ToLower() })
  $r.loaderId = $ids[0]
  $mgr = @($Blocks | Where-Object { ('' + $_['identifier']).ToLower() -eq '{9dea862c-5cdd-4e70-acc1-f32b344d4795}' -or ('' + $_['identifier']).ToLower() -eq '{bootmgr}' -or ('' + $_['path']) -match '(?i)\\EFI\\Microsoft\\Boot\\bootmgfw\.efi$' })
  if ($mgr.Count -eq 0) { return $r }
  $m = $mgr[0]
  $r.default = (($ids -contains ('' + $m['default']).ToLower()) -and (('' + $m['device']).ToUpper() -eq ('partition=' + $BootL.ToUpper() + ':')))
  return $r
}

function Compare-FirmwareText {
  param([string]$Before, [string]$After)
  $norm = { param($t) ((('' + $t) -split "`r?`n") | ForEach-Object { $_.TrimEnd() } | Where-Object { $_ -ne '' }) -join "`n" }
  return ((& $norm $Before) -eq (& $norm $After))
}

function Find-FirmwareEntry {
  param($Blocks, [string]$BootL)
  $want = 'partition=' + $BootL.ToUpper() + ':'
  return (@($Blocks | Where-Object { ('' + $_['device']).ToUpper() -eq $want }).Count -gt 0)
}

# Is Windows recovery (WinRE) still linked to this Windows' boot entry? From the
# same read-only 'bcdedit /store <boot partition>\...\BCD /enum all /v' the check
# already makes: the loader's 'recoverysequence' must name an entry in the store
# whose device is a RAM disk from a .wim file (how a WinRE entry starts). Element
# names are not translated; values that are (Yes/No) are never read. bcdboot
# erases an existing entry's values for this Windows unless /m is used
# (Microsoft's BCDBoot options), so a repair can drop the link.
# Returns recovery-linked | recovery-not-linked | recovery-unknown (fixed labels).
function Test-RecoveryLink {
  param($Blocks, [string]$LoaderId)
  $g = '^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$'
  $id = ('' + $LoaderId).Trim().ToLower()
  if ($id -notmatch $g) { return 'recovery-unknown' }
  $ld = @($Blocks | Where-Object { ('' + $_['identifier']).Trim().ToLower() -eq $id })
  if ($ld.Count -ne 1) { return 'recovery-unknown' }
  $rs = ('' + $ld[0]['recoverysequence']).Trim().ToLower()
  if (-not $rs) { return 'recovery-not-linked' }
  if ($rs -notmatch $g) { return 'recovery-unknown' }
  $re = @($Blocks | Where-Object { ('' + $_['identifier']).Trim().ToLower() -eq $rs })
  if ($re.Count -eq 0) { return 'recovery-not-linked' }
  if ($re.Count -gt 1) { return 'recovery-unknown' }
  $dev = ('' + $re[0]['device']) + ' ' + ('' + $re[0]['osdevice'])
  if ($dev -match '(?i)\bramdisk=\S*\.wim\b') { return 'recovery-linked' }
  return 'recovery-unknown'
}

# Drive health in the same terms as the Drives tab (renderer/drives-ui.js) when
# only Windows' own readings are there (no ATA or NVMe pass-through here): health
# is 100 minus wear, capped at 40 when Windows' health is anything but Healthy
# (Warning, Unhealthy, or Unknown with live readings on an internal drive, as the
# Drives tab does); below 55 is Failing, below 85 Caution ('worn'). When only
# Windows' failure flag says failing, no higher percentage is shown beside it.
# A USB bridge that does not pass SMART on (no live temperature or power-on
# hours) gives placeholder zeros, so its wear is never trusted: 'unknown', never
# a false alarm. Windows' own failure flags (Unhealthy, Warning, Predictive
# Failure, SMART PredictFailure) make it 'failing' even without a percentage.
# 'Unknown' health alone (no wear reading) is not a fault.
# The engine never reads serial numbers, so a bridged drive's wear counts only
# with live readings (temperature or power-on hours), like the Drives tab's check.
# R: @{ hs; op; wear; temp; poh; bus; predict }. Returns @{ state; pct }
# with state ok | worn | failing | unknown and pct 1..100, or -1 when not known.
function Get-HealthVerdict {
  param($R)
  $v = @{ state = 'unknown'; pct = -1 }
  if (-not $R) { return $v }
  $num = { param($x) $n = [double]-1; try { if ($null -ne $x -and ('' + $x) -match '^\s*\d+(\.\d+)?\s*$') { $n = [double]$x } } catch { }; return $n }
  $hs = ('' + $R.hs).Trim().ToLower()
  if ($hs -eq '0') { $hs = 'healthy' } elseif ($hs -eq '1') { $hs = 'warning' } elseif ($hs -eq '2') { $hs = 'unhealthy' } elseif ($hs -eq '5') { $hs = 'unknown' }
  $ops = @((('' + $R.op) -split ',') | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ })
  $flag = ($R.predict -eq $true) -or ($ops -contains 'predictive failure') -or ($ops -contains '5') -or $hs -eq 'unhealthy' -or $hs -eq 'warning'
  $bus = ConvertTo-BusName $R.bus
  $bridged = ($bus -eq 'USB' -or $bus -eq 'SCSI')
  $live = ((& $num $R.temp) -gt 0) -or ((& $num $R.poh) -gt 0)
  $placeholder = ($bridged -and -not $live)
  $wear = & $num $R.wear
  if ($wear -ge 0 -and $wear -le 255 -and -not $placeholder) {
    $h = 100 - [math]::Round($wear)
    if ($hs -eq 'unhealthy' -or $hs -eq 'warning' -or ($hs -and $hs -ne 'healthy' -and $live -and -not $bridged)) { $h = [math]::Min($h, 40) }
    $v.pct = [int][math]::Max(1, [math]::Min(100, $h))
  }
  if ($flag -and $v.pct -ge 55) { $v.pct = -1 }
  if ($flag) { $v.state = 'failing' }
  elseif ($v.pct -ge 0) { if ($v.pct -lt 55) { $v.state = 'failing' } elseif ($v.pct -lt 85) { $v.state = 'worn' } else { $v.state = 'ok' } }
  return $v
}

# manage-bde -status (English) -> letter -> locked|on|off
function ConvertFrom-ManageBdeStatus {
  param([string[]]$Lines)
  $r = @{}
  $cur = ''
  foreach ($ln in $Lines) {
    if ($ln -match '^\s*Volume ([A-Za-z]):') { $cur = $Matches[1].ToUpper(); $r[$cur] = 'off'; continue }
    if (-not $cur) { continue }
    if ($ln -match '^\s*Lock Status\s*:\s*Locked') { $r[$cur] = 'locked' }
    elseif ($ln -match '^\s*Protection Status\s*:\s*Protection On' -and $r[$cur] -ne 'locked') { $r[$cur] = 'on' }
    elseif ($ln -match '^\s*Conversion Status\s*:\s*(Fully|Used Space Only) Encrypted' -and $r[$cur] -eq 'off') { $r[$cur] = 'on' }
  }
  # Not English (no "Conversion Status" line at all): say nothing rather than report every volume as off.
  if (-not (@($Lines | Where-Object { $_ -match '^\s*Conversion Status\s*:' }).Count)) { return @{} }
  return $r
}

# Find the planned target again in a fresh inventory and check every recorded
# value. Any difference: 'changed'. Returns @{ ok; code; disk; esp; win }.
function Test-TargetMatch {
  param($P, $Inv, $Ctx)
  $bad = { param($c) return @{ ok = $false; code = $c; disk = $null; esp = $null; win = $null } }
  if (($P.Bench -eq '1') -ne ($Ctx.mode -eq 'bench')) { return (& $bad 'changed') }
  $want = ''
  if ($P.DiskGuid) { $want = 'GPT:' + $P.DiskGuid.ToUpper() } elseif ($P.DiskSig) { $want = 'MBR:' + $P.DiskSig.ToUpper() }
  if (-not $want) { return (& $bad 'changed') }
  $same = @($Inv.disks | Where-Object { (Get-DiskIdentity $_) -eq $want })
  if ($same.Count -eq 0) { return (& $bad 'changed') }
  if ($same.Count -gt 1) { return (& $bad 'ambiguous-disk') }
  $d = $same[0]
  if (('' + [int64]$d.size) -ne $P.DiskSize) { return (& $bad 'changed') }
  $pr = Get-ProtectedReasons $d $Ctx (Get-IdentityCounts $Inv.disks)
  if ($pr.reasons.Count -gt 0) {
    if ($pr.reasons -contains 'clone') { return (& $bad 'ambiguous-disk') }
    return (& $bad 'protected-disk')
  }
  $esp = @($d.parts | Where-Object { ('' + [int64]$_.offset) -eq $P.PartOffset -and ('' + [int64]$_.size) -eq $P.PartSize -and ((-not $P.PartGuid) -or (('' + $_.guid).ToUpper() -eq $P.PartGuid.ToUpper())) })
  if ($esp.Count -ne 1) { return (& $bad 'changed') }
  $e = $esp[0]
  if ($P.PartGuid -and -not $e.guid) { return (& $bad 'changed') }
  if ($P.Firmware -eq 'UEFI') {
    if (-not (Test-IsEsp $e $d.style)) { return (& $bad 'esp-type') }
    if (@($d.parts | Where-Object { Test-IsEsp $_ $d.style }).Count -ne 1) { return (& $bad 'esp-multiple') }
    if ([int64]$e.size -gt $script:MaxEspBytes) { return (& $bad 'esp-too-big') }
  } elseif ($P.Firmware -eq 'BIOS') {
    if ($d.style -ne 'MBR' -or -not $e.isActive) { return (& $bad 'esp-type') }
  } else { return (& $bad 'changed') }
  $win = @($d.parts | Where-Object { ('' + $_.letter) -eq $P.WinLetter })
  if ($win.Count -ne 1) { return (& $bad 'changed') }
  $w = $win[0]
  if ($P.WinPartGuid) { if (('' + $w.guid).ToUpper() -ne $P.WinPartGuid.ToUpper()) { return (& $bad 'changed') } }
  elseif (('' + [int64]$w.offset) -ne $P.WinOffset) { return (& $bad 'changed') }
  $isSame = ([int64]$w.offset -eq [int64]$e.offset)
  if ($isSame -ne ($P.SameAsWin -eq '1')) { return (& $bad 'changed') }
  if ($Ctx.systemDrive -and $P.WinLetter -eq $Ctx.systemDrive) { return (& $bad 'protected-disk') }
  return @{ ok = $true; code = ''; disk = $d; esp = $e; win = $w }
}

# Where the backup goes must survive a restart and must not be the drive being
# repaired. Returns '' or 'backup-on-ram'.
function Test-BackupLocation {
  param([string]$Root, $Ctx, $Inv, $TargetDisk, [string]$DriveType)
  $m = [regex]::Match(('' + $Root), '^([A-Za-z]):\\')
  if (-not $m.Success) { return 'backup-on-ram' }
  $l = $m.Groups[1].Value.ToUpper()
  if ($l -eq 'X') { return 'backup-on-ram' }
  if ($DriveType -eq 'Ram') { return 'backup-on-ram' }
  if ($Ctx.mode -eq 'rescue' -and $l -eq $Ctx.systemDrive) { return 'backup-on-ram' }
  if ($TargetDisk) {
    foreach ($p in @($TargetDisk.parts)) { if (('' + $p.letter) -eq $l) { return 'backup-on-ram' } }
  }
  return ''
}

function New-BackupFolderName {
  param([datetime]$Now)
  return $Now.ToString('yyyy-MM-dd_HHmmss', [Globalization.CultureInfo]::InvariantCulture)
}

# Is partition P2 on disk D2 exactly the planned boot partition?
function Test-IsPlannedPart {
  param($D2, $P2, $Disk, $Esp)
  $id = Get-DiskIdentity $Disk
  if (-not $id -or (Get-DiskIdentity $D2) -ne $id) { return $false }
  if ([int64]$P2.offset -ne [int64]$Esp.offset -or [int64]$P2.size -ne [int64]$Esp.size) { return $false }
  return ((('' + $P2.guid).ToUpper()) -eq (('' + $Esp.guid).ToUpper()))
}

# Does letter L point at exactly the planned boot partition, and nothing else?
# Two ways to know, and they must not disagree:
#   1. the inventory lists L on one partition, and it is the planned one;
#   2. the mount manager says L is volume MountVol (mountvol L:\ /L), that is the
#      planned boot partition's volume, and the inventory lists that volume on
#      exactly one partition: the planned one.
# The Storage service's inventory can lag behind the mount manager (a letter
# given by mountvol or diskpart, or one it has not caught up with yet), so the
# letter may be missing from it; the volume GUID path does not change with the
# letter, so route 2 still holds. A letter the inventory shows on another
# partition, or on two, is always refused.
# A clone of the planned disk (same disk ID, partition IDs, offsets and sizes)
# cannot be told apart from it, so while two disks carry the planned disk ID
# nothing is accepted.
# Returns @{ ok; detail; d; p }. detail ('' when ok): not-seen, points-elsewhere,
# seen-twice, no-volume-id, two-disks. Fixed labels only, never a GUID or a letter.
function Test-LetterTarget {
  param($Inv, [string]$L, $Disk, $Esp, [string]$MountVol)
  $no = { param($why) return @{ ok = $false; detail = $why; d = $null; p = $null } }
  $id = Get-DiskIdentity $Disk
  if (-not $id -or @($Inv.disks | Where-Object { (Get-DiskIdentity $_) -eq $id }).Count -ne 1) { return (& $no 'two-disks') }
  $byL = @()
  foreach ($d2 in @($Inv.disks)) { foreach ($p2 in @($d2.parts)) { if (('' + $p2.letter) -eq $L) { $byL += , @{ d = $d2; p = $p2 } } } }
  if ($byL.Count -gt 1) { return (& $no 'seen-twice') }
  $invHit = $null
  if ($byL.Count -eq 1) {
    if (-not (Test-IsPlannedPart $byL[0].d $byL[0].p $Disk $Esp)) { return (& $no 'points-elsewhere') }
    $invHit = $byL[0]
  }
  $mv = ('' + (Get-VolGuidPath @($MountVol))).ToUpper()
  $planVol = ('' + (Get-VolGuidPath @($Esp.volPath))).ToUpper()
  if ($mv) {
    if ($planVol -and $mv -ne $planVol) { return (& $no 'points-elsewhere') }
    $byV = @()
    foreach ($d2 in @($Inv.disks)) { foreach ($p2 in @($d2.parts)) { if ($p2.volPath -and ('' + $p2.volPath).ToUpper() -eq $mv) { $byV += , @{ d = $d2; p = $p2 } } } }
    if ($byV.Count -gt 1) { return (& $no 'seen-twice') }
    if ($byV.Count -eq 1) {
      if (-not (Test-IsPlannedPart $byV[0].d $byV[0].p $Disk $Esp)) { return (& $no 'points-elsewhere') }
      $h = $byV[0]
      if ($invHit) { $h = $invHit }
      return @{ ok = $true; detail = ''; d = $h.d; p = $h.p }
    }
    # The mount manager knows the volume but the inventory lists it nowhere: only
    # the letter in the inventory can say which partition it is (and it agrees,
    # or the planned volume above would have differed).
    if ($invHit) { return @{ ok = $true; detail = ''; d = $invHit.d; p = $invHit.p } }
    return (& $no 'no-volume-id')
  }
  # The mount manager was not asked or did not answer: the inventory alone.
  if ($invHit) { return @{ ok = $true; detail = ''; d = $invHit.d; p = $invHit.p } }
  return (& $no 'not-seen')
}

function Limit-Output {
  param([string[]]$Lines)
  $t = @($Lines | ForEach-Object { Get-CleanText $_ } | Where-Object { $_ -ne '' })
  if ($t.Count -gt 20) { $t = $t[($t.Count - 20)..($t.Count - 1)] }
  $s = $t -join "`n"
  if ($s.Length -gt 2000) { $s = $s.Substring($s.Length - 2000) }
  return $s
}

# ---------------------------------------------------------------------------
# Wrappers around side effects (tests replace these)
# ---------------------------------------------------------------------------

# A Windows tool from the RUNNING system's System32, never from PATH, another
# drive or the customer's disk. Run with EAP Continue; the exit code decides.
function Invoke-Native {
  param([string]$Exe, [string[]]$ArgList, [string[]]$InputLines)
  if ($Exe -notmatch '^[A-Za-z0-9_-]+\.(exe|com)$') { return @{ exit = -1; out = @(); missing = $true } }
  $full = [IO.Path]::Combine($script:Sys32, $Exe)
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return @{ exit = -1; out = @(); missing = $true } }
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $out = @(); $code = -1
  try {
    if ($InputLines) { $out = @($InputLines | & $full @ArgList 2>&1 | ForEach-Object { '' + $_ }) }
    else { $out = @(& $full @ArgList 2>&1 | ForEach-Object { '' + $_ }) }
    $code = $LASTEXITCODE
  } catch { $out += ('' + $_.Exception.Message) } finally { $ErrorActionPreference = $old }
  if ($null -eq $code) { $code = -1 }
  return @{ exit = [int]$code; out = @($out); missing = $false }
}

function Invoke-Diskpart {
  param([string[]]$ScriptLines)
  $f = [IO.Path]::Combine([IO.Path]::GetTempPath(), ('tm-bootrepair-' + [guid]::NewGuid().ToString('N') + '.txt'))
  try {
    [IO.File]::WriteAllLines($f, $ScriptLines, (New-Object System.Text.ASCIIEncoding))
    return (Invoke-Native 'diskpart.exe' @('/s', $f))
  } finally { try { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue } catch { } }
}

function Get-InventoryCim {
  $disks = @()
  foreach ($d in @(Get-Disk -ErrorAction Stop | Sort-Object Number)) {
    $style = ConvertTo-PartStyle $d.PartitionStyle
    $guid = ''
    if (('' + $d.Guid) -match '^\{?[0-9A-Fa-f-]{36}\}?$') { $guid = ('{' + ('' + $d.Guid).Trim('{', '}') + '}').ToUpper() }
    $parts = @()
    foreach ($p in @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue | Sort-Object Offset)) {
      $vol = $null
      try { $vol = Get-Volume -Partition $p -ErrorAction SilentlyContinue } catch { }
      $l = '' + $p.DriveLetter
      if ($l -notmatch '^[A-Za-z]$') { $l = '' }
      $pg = ''
      if (('' + $p.Guid) -match '^\{?[0-9A-Fa-f-]{36}\}?$') { $pg = ('{' + ('' + $p.Guid).Trim('{', '}') + '}').ToUpper() }
      $mbr = 0
      try { if ($null -ne $p.MbrType) { $mbr = [int]$p.MbrType } } catch { }
      $parts += @{
        number = [int]$p.PartitionNumber; guid = $pg; gptType = ('' + $p.GptType).ToLower(); mbrType = $mbr
        isActive = [bool]$p.IsActive; offset = [int64]$p.Offset; size = [int64]$p.Size; letter = $l.ToUpper()
        volPath = $(if (Get-VolGuidPath $p.AccessPaths) { Get-VolGuidPath $p.AccessPaths } elseif ($vol) { Get-VolGuidPath @($vol.Path) } else { '' })
        fs = $(if ($vol) { ('' + $vol.FileSystem).Trim().ToUpper() } else { '' })
        free = $(if ($vol -and $null -ne $vol.SizeRemaining) { [int64]$vol.SizeRemaining } else { [int64]-1 })
      }
    }
    $disks += @{
      number = [int]$d.Number; guid = $guid; signature = $(if ($style -eq 'MBR') { Format-Sig $d.Signature } else { '' })
      model = (Get-CleanText $d.FriendlyName); size = [int64]$d.Size; bus = (ConvertTo-BusName $d.BusType); style = $style
      isBoot = [bool]$d.IsBoot; isSystem = [bool]$d.IsSystem; isOffline = [bool]$d.IsOffline; isReadOnly = [bool]$d.IsReadOnly
      approx = $false; parts = @($parts)
    }
  }
  return @{ code = ''; api = 'cim'; disks = @($disks) }
}

function Get-InventoryDiskpart {
  $r = Invoke-Diskpart @('list disk')
  if ($r.missing -or $r.exit -ne 0) { return @{ code = 'no-storage'; api = 'diskpart'; disks = @() } }
  $ld = ConvertFrom-DiskpartListDisk $r.out
  if (-not $ld.ok) { return @{ code = 'diskpart-unreadable'; api = 'diskpart'; disks = @() } }
  $disks = @()
  foreach ($e in $ld.disks) {
    $n = $e.number
    # An empty card reader has no media to read; any other disk that cannot be read stops the scan
    # (a disk missing from the list would also be missing from the clone and protection checks).
    if ($e.size -le 0 -or $e.status -match 'No Media') { continue }
    $dd = Invoke-Diskpart @("select disk $n", 'detail disk', 'list partition')
    if ($dd.exit -ne 0) { return @{ code = 'diskpart-unreadable'; api = 'diskpart'; disks = @() } }
    $det = ConvertFrom-DiskpartDetailDisk $dd.out
    if (-not $det.ok) { return @{ code = 'diskpart-unreadable'; api = 'diskpart'; disks = @() } }
    $text = $dd.out -join "`n"
    $plist = @()
    $ptIdx = -1
    for ($i = 0; $i -lt $dd.out.Count; $i++) { if ($dd.out[$i] -match 'Partition ###') { $ptIdx = $i; break } }
    if ($ptIdx -ge 0) { $plist = ConvertFrom-DiskpartTable ([string[]]$dd.out[$ptIdx..($dd.out.Count - 1)]) }
    $style = 'RAW'
    if ($det.diskId -match '^\{[0-9A-F-]{36}\}$') { $style = 'GPT' } elseif ($det.diskId -match '^[0-9A-F]{8}$') { $style = 'MBR' }
    $parts = @()
    $nums = @()
    foreach ($pr in $plist) { $m = [regex]::Match(('' + $pr['Partition ###']).Replace('*', '').Trim(), '^Partition (\d+)$'); if ($m.Success) { $nums += @{ n = [int]$m.Groups[1].Value; size = (ConvertFrom-DiskpartSize $pr['Size']) } } }
    if ($nums.Count) {
      $sl = @("select disk $n")
      foreach ($x in $nums) { $sl += @("select partition $($x.n)", 'detail partition') }
      $dp = Invoke-Diskpart $sl
      if ($dp.exit -ne 0) { return @{ code = 'diskpart-unreadable'; api = 'diskpart'; disks = @() } }
      $chunks = Split-DiskpartPartitions $dp.out
      foreach ($x in $nums) {
        if (-not $chunks.ContainsKey($x.n)) { return @{ code = 'diskpart-unreadable'; api = 'diskpart'; disks = @() } }
        $pd = ConvertFrom-DiskpartDetailPartition ([string[]]$chunks[$x.n])
        if (-not $pd.ok) { return @{ code = 'diskpart-unreadable'; api = 'diskpart'; disks = @() } }
        $gt = ''; $mt = 0
        if ($pd.type -match '^[0-9a-f-]{36}$') { $gt = '{' + $pd.type + '}' } elseif ($pd.type -match '^[0-9a-f]{2}$') { $mt = [Convert]::ToInt32($pd.type, 16) }
        $parts += @{ number = $x.n; guid = $pd.partId; gptType = $gt; mbrType = $mt; isActive = $pd.active; offset = $pd.offset; size = $x.size; letter = $pd.letter; volPath = ''; fs = $pd.fs; free = [int64]-1 }
      }
    }
    $disks += @{
      number = $n; guid = $(if ($style -eq 'GPT') { $det.diskId } else { '' }); signature = $(if ($style -eq 'MBR') { $det.diskId } else { '' })
      model = $det.model; size = $e.size; bus = $det.type; style = $style
      isBoot = $det.bootDisk; isSystem = $det.system; isOffline = ($e.status -match 'Offline'); isReadOnly = $det.readOnly
      approx = $true; parts = @($parts | Sort-Object { [int64]$_.offset })
    }
  }
  return @{ code = ''; api = 'diskpart'; disks = @($disks) }
}

function Get-Inventory {
  if ($script:Ctx.storageApi -eq 'cim') { return (Get-InventoryCim) }
  if ($script:Ctx.storageApi -eq 'diskpart') { return (Get-InventoryDiskpart) }
  return @{ code = 'no-storage'; api = 'none'; disks = @() }
}

function Get-UsedLetters {
  param($Inv)
  $u = @{}
  try { foreach ($d in [IO.DriveInfo]::GetDrives()) { $u[$d.Name.Substring(0, 1).ToUpper()] = $true } } catch { }
  try { foreach ($p in @(Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue)) { if ($p.Name.Length -eq 1) { $u[$p.Name.ToUpper()] = $true } } } catch { }
  # Mapped network drives of every signed-in user (an elevated process does not see them).
  try { foreach ($k in @(Get-ChildItem -LiteralPath 'Registry::HKEY_USERS' -ErrorAction SilentlyContinue)) { foreach ($n in @(Get-ChildItem -LiteralPath ($k.PSPath + '\Network') -ErrorAction SilentlyContinue)) { if ($n.PSChildName.Length -eq 1) { $u[$n.PSChildName.ToUpper()] = $true } } } } catch { }
  if ($Inv) { foreach ($d in @($Inv.disks)) { foreach ($p in @($d.parts)) { if ($p.letter) { $u[$p.letter] = $true } } } }
  return @($u.Keys)
}

function Get-FreeLetter {
  param($Inv)
  $ex = @('A', 'B', 'C', 'X') + @($script:Ctx.appLetters) + @($script:Ctx.backupLetter) + @($script:Ctx.systemDrive)
  return (Select-FreeLetter (Get-UsedLetters $Inv) $ex)
}

function Test-LetterPresent {
  param([string]$L)
  return (@(Get-UsedLetters $null) -contains $L)
}

# The volume a letter points at, as the mount manager says (mountvol <L>:\ /L).
# mountvol sees the letter the way this process (and so bcdboot) sees it, so when
# it runs and does not name a volume, that is the answer: ''. Windows' own volume
# list (Win32_Volume, the system-wide view) is asked only when this system has no
# mountvol at all. Never the Storage service's cached view.
# mountvol's exit code is not documented, so the output decides. It must name
# exactly one volume (its usage text lists every volume, and that is never an
# answer), and with a non-zero exit code that volume must be all it printed.
function Resolve-LetterVolumeGuid {
  param([string]$L)
  $r = Invoke-Native 'mountvol.exe' @(($L + ':\'), '/L')
  if ($r.missing) { return (Get-LetterVolumeFromWmi $L) }
  $lines = @(@($r.out) | ForEach-Object { ('' + $_).Trim() } | Where-Object { $_ -ne '' })
  $vols = @($lines | ForEach-Object { Get-VolGuidPath $_ } | Where-Object { $_ } | ForEach-Object { $_.ToUpper() } | Select-Object -Unique)
  $any = @($lines | Where-Object { $_ -match '\\\\\?\\Volume\{' })
  if ($vols.Count -ne 1 -or $any.Count -ne 1) { return '' }
  if ($r.exit -ne 0 -and $lines.Count -ne 1) { return '' }
  return (Get-VolGuidPath $any[0])
}

function Get-LetterVolumeFromWmi {
  param([string]$L)
  if ($L -notmatch '^[A-Za-z]$') { return '' }
  if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { return '' }
  try {
    $v = @(Get-CimInstance -ClassName Win32_Volume -Filter ("DriveLetter = '" + $L.ToUpper() + ":'") -ErrorAction Stop)
    if ($v.Count -ne 1) { return '' }
    return (Get-VolGuidPath @($v[0].DeviceID))
  } catch { return '' }
}

# Asks the Storage service to read the disks again (its view can lag behind the
# mount manager: a letter given by mountvol or diskpart, or one it has not caught
# up with yet). Not every system has it (older or cut-down rescue systems).
# Each refresh is given at most RefreshTimeoutSec (15 s); one that runs over (a dying
# drive can make the rescan crawl) is stopped and no more are asked for in this run.
function Update-StorageCache {
  if ($script:Ctx.storageApi -ne 'cim' -or $script:RefreshGivenUp) { return }
  if (-not (Get-Command Update-HostStorageCache -ErrorAction SilentlyContinue)) { return }
  $limit = 15
  if ($script:RefreshTimeoutSec -is [int] -and $script:RefreshTimeoutSec -gt 0) { $limit = $script:RefreshTimeoutSec }
  $j = $null
  try {
    $j = Update-HostStorageCache -AsJob -ErrorAction Stop
    if (-not $j) { return }
    if (-not (Wait-Job -Job $j -Timeout $limit)) {
      $script:RefreshGivenUp = $true
      try { Stop-Job -Job $j -ErrorAction SilentlyContinue } catch { }
    }
  } catch {
  } finally {
    if ($j) { try { Remove-Job -Job $j -Force -ErrorAction SilentlyContinue } catch { } }
  }
}

function Wait-Ms {
  param([int]$Ms)
  Start-Sleep -Milliseconds $Ms
}

# Up to about 3 seconds for a removed letter to go (letters change a moment after the call).
function Wait-LetterGone {
  param([string]$L)
  for ($i = 0; $i -lt 6; $i++) {
    if (-not (Test-LetterPresent $L)) { return $true }
    Wait-Ms 500
  }
  return (-not (Test-LetterPresent $L))
}

# diskpart by disk and partition number, only after the disk's identity is read
# again and diskpart shows that partition number is the planned partition (offset
# and partition ID). Verb: assign or remove. remove only goes ahead while diskpart
# shows L on that partition: its docs only say it removes "from the volume with
# focus", so a letter held by anything else is never handed to it.
function Invoke-DiskpartLetter {
  param($Disk, $Part, [string]$L, [string]$Verb)
  if (@('assign', 'remove') -notcontains $Verb) { return $false }
  if ($L -notmatch '^[A-Za-z]$') { return $false }
  $dd = Invoke-Diskpart @("select disk $($Disk.number)", 'detail disk')
  $det = ConvertFrom-DiskpartDetailDisk $dd.out
  $want = $Disk.guid
  if (-not $want) { $want = $Disk.signature }
  if (-not $want -or -not $det.ok -or $det.diskId -ne ('' + $want).ToUpper()) { return $false }
  $dp = Invoke-Diskpart @("select disk $($Disk.number)", "select partition $($Part.number)", 'detail partition')
  if ($dp.exit -ne 0) { return $false }
  $pd = ConvertFrom-DiskpartDetailPartition $dp.out
  if (-not $pd.ok -or [int64]$pd.offset -ne [int64]$Part.offset) { return $false }
  if ($Part.guid -and ('' + $pd.partId).ToUpper() -ne ('' + $Part.guid).ToUpper()) { return $false }
  if ($Verb -eq 'remove' -and $pd.letter -ne $L.ToUpper()) { return $false }
  $r = Invoke-Diskpart @("select disk $($Disk.number)", "select partition $($Part.number)", "$Verb letter=$L")
  return ($r.exit -eq 0)
}

function Add-TempLetter {
  param($Disk, $Part, [string]$L)
  $script:LetterHow = ''
  $claimed = ''
  if ($script:Ctx.storageApi -eq 'cim') {
    try {
      $dk = Get-Disk -Number $Disk.number -ErrorAction Stop
      $kg = ''
      if (('' + $dk.Guid) -match '^\{?[0-9A-Fa-f-]{36}\}?$') { $kg = ('{' + ('' + $dk.Guid).Trim('{', '}') + '}').ToUpper() }
      $ks = ''
      if ((ConvertTo-PartStyle $dk.PartitionStyle) -eq 'MBR') { $ks = Format-Sig $dk.Signature }
      if (('' + $Disk.guid) -ne $kg -or ('' + $Disk.signature) -ne $ks) { return $false }
      $p = Get-Partition -DiskNumber $Disk.number -PartitionNumber $Part.number -ErrorAction Stop
      if ([int64]$p.Offset -ne [int64]$Part.offset -or [int64]$p.Size -ne [int64]$Part.size) { return $false }
      if ($Part.guid) { $pg = ''; if (('' + $p.Guid) -match '^\{?[0-9A-Fa-f-]{36}\}?$') { $pg = ('{' + ('' + $p.Guid).Trim('{', '}') + '}').ToUpper() }; if ($pg -ne ('' + $Part.guid).ToUpper()) { return $false } }
      Add-PartitionAccessPath -InputObject $p -AccessPath ($L + ':\') -ErrorAction Stop
      $claimed = 'storage'
      if (Test-LetterPresent $L) { $script:LetterHow = 'storage'; return $true }
    } catch { }
    # The Storage service can refuse a letter for an EFI system partition: give it
    # by the volume's own name instead, then (Microsoft's documented way for an ESP)
    # by diskpart. A way that reports success but leaves no letter (mountvol's exit
    # code is not documented) does not stop the next one being tried. Whichever gave
    # it, the letter is checked before anything is read or written.
    if ($Part.volPath) {
      $r = Invoke-Native 'mountvol.exe' @(($L + ':\'), $Part.volPath)
      if ($r.exit -eq 0) { $claimed = 'mountvol'; if (Test-LetterPresent $L) { $script:LetterHow = 'mountvol'; return $true } }
    }
    if (Invoke-DiskpartLetter $Disk $Part $L 'assign') { $script:LetterHow = 'diskpart'; return $true }
    if ($claimed) { $script:LetterHow = $claimed; return $true }
    return $false
  }
  # diskpart: by number, only after the disk's identity is read again.
  $dd = Invoke-Diskpart @("select disk $($Disk.number)", 'detail disk')
  $det = ConvertFrom-DiskpartDetailDisk $dd.out
  $want = $Disk.guid
  if (-not $want) { $want = $Disk.signature }
  if (-not $det.ok -or $det.diskId -ne $want) { return $false }
  $r = Invoke-Diskpart @("select disk $($Disk.number)", "select partition $($Part.number)", "assign letter=$L")
  if ($r.exit -eq 0) { $script:LetterHow = 'diskpart' }
  return ($r.exit -eq 0)
}

function Remove-TempLetter {
  param($Disk, $Part, [string]$L)
  if ($script:Ctx.storageApi -eq 'cim') {
    try {
      Update-StorageCache
      $p = Get-Partition -DiskNumber $Disk.number -PartitionNumber $Part.number -ErrorAction Stop
      Remove-PartitionAccessPath -InputObject $p -AccessPath ($L + ':\') -ErrorAction Stop
      if (Wait-LetterGone $L) { return $true }
    } catch { }
  }
  if ($script:Ctx.storageApi -ne 'cim') {
    if (Invoke-DiskpartLetter $Disk $Part $L 'remove') { return $true }
  }
  # mountvol, only while the letter still points at the boot partition (whichever way it was given).
  if ($Part.volPath) {
    $now = Resolve-LetterVolumeGuid $L
    if ($now -and $now.ToUpper() -eq ('' + $Part.volPath).ToUpper()) {
      $r = Invoke-Native 'mountvol.exe' @(($L + ':\'), '/D')
      if ($r.exit -eq 0 -and (Wait-LetterGone $L)) { return $true }
    }
  }
  # Storage service tier, last: diskpart takes L off that one partition only.
  if ($script:Ctx.storageApi -eq 'cim' -and (Invoke-DiskpartLetter $Disk $Part $L 'remove')) { return (Wait-LetterGone $L) }
  return $false
}

# Checks letter L points at exactly the planned boot partition (Test-LetterTarget),
# asking again for up to about 10 seconds: a letter shows up a moment after it is
# given, and the Storage service's view is refreshed before each new look. A letter
# seen on another partition, or on two, is refused at once. FirstInv: an inventory
# just read (used for the first look). Returns @{ ok; detail; d; p }.
function Confirm-LetterTarget {
  param([string]$L, $Disk, $Esp, $FirstInv)
  $waits = @(0, 500, 1000, 1500, 2000, 2500, 2500)
  $last = 'not-seen'
  for ($i = 0; $i -lt $waits.Count; $i++) {
    if ($waits[$i] -gt 0) { Wait-Ms $waits[$i] }
    $inv = $null
    if ($i -eq 0 -and $FirstInv) { $inv = $FirstInv } else { if ($i -gt 0) { Update-StorageCache }; $inv = Get-Inventory }
    if (-not $inv -or $inv.code) { continue }
    if (-not (Test-LetterPresent $L)) { $last = 'not-seen'; continue }
    $t = Test-LetterTarget $inv $L $Disk $Esp (Resolve-LetterVolumeGuid $L)
    if ($t.ok) { return $t }
    $last = $t.detail
    if ($t.detail -eq 'points-elsewhere' -or $t.detail -eq 'seen-twice') { return $t }
  }
  return @{ ok = $false; detail = $last; d = $null; p = $null }
}

function Test-CancelRequested {
  if ($script:Writing) { return $false }
  if (-not $CancelFile) { return $false }
  try { return [IO.File]::Exists($CancelFile) } catch { return $false }
}

function Get-Sha256 {
  param([string]$Path)
  $sha = [Security.Cryptography.SHA256]::Create()
  $fs = [IO.File]::OpenRead($Path)
  try { return ([BitConverter]::ToString($sha.ComputeHash($fs)) -replace '-', '') } finally { $fs.Dispose(); $sha.Dispose() }
}

# Copy the boot partition's files to Dest\files with a manifest (path, size,
# SHA-256) and a README. MbrOnly: only \Boot, bootmgr, BOOTNXT and \EFI (the
# active partition may be Windows itself). Checks for a cancel between files.
function Copy-EspBackup {
  param([string]$Root, [string]$Dest, [bool]$MbrOnly)
  $res = @{ ok = $false; cancelled = $false; files = 0; bytes = [int64]0; error = '' }
  try {
    $items = @()
    $top = @(Get-ChildItem -LiteralPath $Root -Force -ErrorAction Stop)
    if ($MbrOnly) { $top = @($top | Where-Object { @('boot', 'bootmgr', 'bootnxt', 'efi') -contains $_.Name.ToLower() }) }
    foreach ($t in $top) {
      if ($t.PSIsContainer) { $items += @(Get-ChildItem -LiteralPath $t.FullName -Recurse -Force -File -ErrorAction Stop) }
      else { $items += $t }
    }
    $need = [int64]0
    foreach ($f in $items) { $need += [int64]$f.Length }
    try {
      $di = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Dest))
      if ($di.AvailableFreeSpace -lt ($need + 10485760)) { $res.error = 'no-room'; return $res }
    } catch { }
    $filesDir = [IO.Path]::Combine($Dest, 'files')
    New-Item -ItemType Directory -Path $filesDir -Force -ErrorAction Stop | Out-Null
    $list = @()
    $rootFull = (Get-Item -LiteralPath $Root -Force -ErrorAction Stop).FullName.TrimEnd('\') + '\'
    foreach ($f in $items) {
      if (Test-CancelRequested) { $res.cancelled = $true; return $res }
      $rel = $f.FullName.Substring($rootFull.Length)
      $to = [IO.Path]::Combine($filesDir, $rel)
      $dir = Split-Path -Parent $to
      if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force -ErrorAction Stop | Out-Null }
      Copy-Item -LiteralPath $f.FullName -Destination $to -Force -ErrorAction Stop
      $h1 = Get-Sha256 $f.FullName
      $h2 = Get-Sha256 $to
      if ($h1 -ne $h2) { $res.error = 'hash-mismatch'; return $res }
      $list += [ordered]@{ path = $rel; size = [int64]$f.Length; sha256 = $h1 }
      $res.files++; $res.bytes += [int64]$f.Length
    }
    $manifest = [ordered]@{ tool = 'TM Toolset boot repair'; created = (Get-Date).ToUniversalTime().ToString('o'); kind = $(if ($MbrOnly) { 'mbr-boot-files' } else { 'efi-partition' }); empty = ($list.Count -eq 0); count = $list.Count; bytes = $res.bytes; files = @($list) }
    [IO.File]::WriteAllText(([IO.Path]::Combine($Dest, 'manifest.json')), ($manifest | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding $false))
    $readme = @(
      'TM Toolset - copy of a boot partition, taken before a boot repair.',
      '',
      'The "files" folder holds everything that was on the boot partition (or, for an',
      'old BIOS/MBR PC, its \Boot folder, bootmgr and BOOTNXT). manifest.json lists',
      'every file with its size and SHA-256.',
      '',
      'To put the old files back by hand (from an administrator command prompt):',
      '  1. diskpart',
      '     list disk, select disk <the customer''s disk>, list partition,',
      '     select partition <the small FAT32 boot partition>, assign letter=W',
      '     (use any FREE letter), exit',
      '  2. robocopy "<this folder>\files" W:\ /E',
      '  3. diskpart: select the same partition again, remove letter=W, exit',
      '',
      'If this copy is empty, the boot partition had no readable files when it was taken.'
    )
    [IO.File]::WriteAllLines(([IO.Path]::Combine($Dest, 'README.txt')), $readme, (New-Object System.Text.ASCIIEncoding))
    $res.ok = $true
    return $res
  } catch {
    $res.error = 'copy-failed'
    return $res
  }
}

# A RAW or unreadable boot partition has nothing to copy: the manifest says so.
function Write-EmptyBackup {
  param([string]$Dest)
  try {
    New-Item -ItemType Directory -Path ([IO.Path]::Combine($Dest, 'files')) -Force -ErrorAction Stop | Out-Null
    $mf = [ordered]@{ tool = 'TM Toolset boot repair'; created = (Get-Date).ToUniversalTime().ToString('o'); kind = 'efi-partition'; empty = $true; note = 'The boot partition could not be read (not FAT or blank), so there was nothing to copy.'; count = 0; bytes = 0; files = @() }
    [IO.File]::WriteAllText(([IO.Path]::Combine($Dest, 'manifest.json')), ($mf | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding $false))
    return $true
  } catch { return $false }
}

function Test-BackupManifest {
  param([string]$Dest)
  $r = @{ ok = $false; files = 0; bytes = [int64]0 }
  try {
    $m = Get-Content -LiteralPath ([IO.Path]::Combine($Dest, 'manifest.json')) -Raw -ErrorAction Stop | ConvertFrom-Json
    $n = 0; $b = [int64]0
    foreach ($f in @($m.files)) {
      if ($null -eq $f) { continue }
      $rel = '' + $f.path
      if (-not $rel -or [IO.Path]::IsPathRooted($rel) -or $rel -match '(^|[\\/])\.\.([\\/]|$)') { return $r }
      $p = [IO.Path]::Combine($Dest, 'files', $rel)
      if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { return $r }
      if ((Get-Item -LiteralPath $p -Force).Length -ne [int64]$f.size) { return $r }
      if ((Get-Sha256 $p) -ne $f.sha256) { return $r }
      $n++; $b += [int64]$f.size
    }
    if ($n -ne [int]$m.count -or $b -ne [int64]$m.bytes) { return $r }
    $r.ok = $true; $r.files = $n; $r.bytes = $b
    return $r
  } catch { return $r }
}

# Quick-format the EFI partition as FAT32. By the re-fetched partition object
# (Storage cmdlets) or by its volume GUID path (format.com). Never by a letter.
function Format-EspVolume {
  param($Disk, $Part, [string]$VolPath)
  if ($script:Ctx.storageApi -eq 'cim') {
    try {
      $p = Get-Partition -DiskNumber $Disk.number -PartitionNumber $Part.number -ErrorAction Stop
      if ([int64]$p.Offset -ne [int64]$Part.offset -or [int64]$p.Size -ne [int64]$Part.size -or ('' + $p.GptType).ToLower() -ne $script:EspType) { return @{ ok = $false; how = 'refused' } }
      Format-Volume -Partition $p -FileSystem FAT32 -NewFileSystemLabel 'SYSTEM' -Force -Confirm:$false -ErrorAction Stop | Out-Null
      return @{ ok = $true; how = 'object' }
    } catch { }
  }
  if ($VolPath -notmatch '^\\\\\?\\Volume\{[0-9A-Fa-f-]{36}\}\\$') { return @{ ok = $false; how = 'no-volume-path' } }
  $r = Invoke-Native 'format.com' @($VolPath, '/FS:FAT32', '/Q', '/Y', '/V:SYSTEM') @('', '', '')
  return @{ ok = ($r.exit -eq 0); how = 'volume-path' }
}

# Sets the old BCD hive aside (with its BCD.LOG* transaction logs, so they are
# never replayed into the new hive). Restore-OldBcd puts them back.
function Rename-OldBcd {
  param([string]$L, [string]$FirmwareKind, [string]$Stamp)
  $dir = $L + ':\EFI\Microsoft\Boot\'
  if ($FirmwareKind -eq 'BIOS') { $dir = $L + ':\Boot\' }
  try {
    foreach ($n in @('BCD', 'BCD.LOG', 'BCD.LOG1', 'BCD.LOG2')) {
      if (Test-Path -LiteralPath ($dir + $n) -PathType Leaf) { Rename-Item -LiteralPath ($dir + $n) -NewName ($n + '.tm-old-' + $Stamp) -Force -ErrorAction Stop }
    }
    return $true
  } catch { return $false }
}

function Restore-OldBcd {
  param([string]$L, [string]$FirmwareKind, [string]$Stamp)
  $dir = $L + ':\EFI\Microsoft\Boot\'
  if ($FirmwareKind -eq 'BIOS') { $dir = $L + ':\Boot\' }
  try {
    if (Test-Path -LiteralPath ($dir + 'BCD') -PathType Leaf) { return $false }
    foreach ($n in @('BCD', 'BCD.LOG', 'BCD.LOG1', 'BCD.LOG2')) {
      $old = $dir + $n + '.tm-old-' + $Stamp
      if ((Test-Path -LiteralPath $old -PathType Leaf) -and -not (Test-Path -LiteralPath ($dir + $n))) { Rename-Item -LiteralPath $old -NewName $n -Force -ErrorAction Stop }
    }
    return $true
  } catch { return $false }
}

function Get-FirmwareText {
  $r = Invoke-Native 'bcdedit.exe' @('/enum', 'firmware')
  if ($r.exit -ne 0) { return $null }
  return ($r.out -join "`n")
}

function Get-BcdStoreLines {
  param([string]$L, [string]$FirmwareKind)
  $store = $L + ':\EFI\Microsoft\Boot\BCD'
  if ($FirmwareKind -eq 'BIOS') { $store = $L + ':\Boot\BCD' }
  $r = Invoke-Native 'bcdedit.exe' @('/store', $store, '/enum', 'all', '/v')
  if ($r.exit -ne 0) { return @() }
  return @($r.out)
}

function Test-PathFile {
  param([string]$Path)
  try { return [IO.File]::Exists($Path) } catch { return $false }
}

function Test-PathDir {
  param([string]$Path)
  try { return [IO.Directory]::Exists($Path) } catch { return $false }
}

# Another operating system's boot loader on the boot partition (Linux shim, GRUB,
# systemd-boot, rEFInd). Only says whether one is there: folder names are never
# shown or logged. OEM folders such as \EFI\HP or \EFI\Dell do not count.
function Test-OtherLoader {
  param([string]$Root)
  $names = @('ubuntu', 'debian', 'fedora', 'opensuse', 'suse', 'centos', 'redhat', 'rocky', 'almalinux', 'arch', 'manjaro', 'mint', 'linuxmint', 'pop', 'elementary', 'kali', 'zorin', 'gentoo', 'void', 'nixos', 'endeavouros', 'grub', 'refind', 'systemd', 'linux')
  $files = @('shimx64.efi', 'grubx64.efi', 'mmx64.efi', 'systemd-bootx64.efi', 'refind_x64.efi', 'shimaa64.efi', 'grubaa64.efi')
  $efi = [IO.Path]::Combine($Root, 'EFI')
  $dirs = @()
  try { $dirs = @([IO.Directory]::GetDirectories($efi)) } catch { return $false }
  foreach ($d in $dirs) {
    $n = ([IO.Path]::GetFileName($d)).ToLower()
    if ($n -eq 'microsoft') { continue }
    if ($n -ne 'boot' -and $names -contains $n) { return $true }
    $here = @()
    try { $here = @([IO.Directory]::GetFiles($d) | ForEach-Object { ([IO.Path]::GetFileName($_)).ToLower() }) } catch { $here = @() }
    foreach ($f in $files) { if ($here -contains $f) { return $true } }
  }
  return $false
}

function Get-WinFiles {
  param([string]$L)
  $w = $L + ':\Windows\'
  $r = @{ system = (Test-PathFile ($w + 'System32\config\SYSTEM')); winloadEfi = (Test-PathFile ($w + 'System32\winload.efi')); winloadExe = (Test-PathFile ($w + 'System32\winload.exe')); efiEx = (Test-PathDir ($w + 'Boot\EFI_EX')); enGB = (Test-PathDir ($w + 'Boot\EFI\en-GB')); enGBPcat = (Test-PathDir ($w + 'Boot\PCAT\en-GB')); lastUsed = '' }
  try { $r.lastUsed = (Get-Item -LiteralPath ($w + 'System32\config\SOFTWARE') -Force -ErrorAction Stop).LastWriteTimeUtc.ToString('yyyy-MM-dd') } catch { }
  return $r
}

function Get-WinVersion {
  param([string]$L)
  $p = $L + ':\Windows\System32\ntoskrnl.exe'
  $r = @{ build = 0; arch = 'unknown' }
  try { $r.build = [int](Get-Item -LiteralPath $p -Force -ErrorAction Stop).VersionInfo.FileBuildPart } catch { }
  try {
    $fs = [IO.File]::OpenRead($p)
    try { $buf = New-Object byte[] 4096; $n = $fs.Read($buf, 0, 4096); $r.arch = Get-PeMachineFromBytes ($buf[0..($n - 1)]) } finally { $fs.Dispose() }
  } catch { }
  return $r
}

# BitLocker state by letter: locked | on | off. Empty when it cannot be read.
function Get-BitLockerStates {
  $r = @{}
  try {
    foreach ($v in @(Get-CimInstance -Namespace 'root/cimv2/Security/MicrosoftVolumeEncryption' -ClassName Win32_EncryptableVolume -ErrorAction Stop)) {
      $l = ('' + $v.DriveLetter).TrimEnd(':').ToUpper()
      if ($l -notmatch '^[A-Z]$') { continue }
      $st = 'off'
      if ([int]$v.ProtectionStatus -eq 1) { $st = 'on' }
      try { $ls = Invoke-CimMethod -InputObject $v -MethodName GetLockStatus -ErrorAction Stop; if ([int]$ls.LockStatus -eq 1) { $st = 'locked' } } catch { }
      $r[$l] = $st
    }
    return $r
  } catch { }
  $m = Invoke-Native 'manage-bde.exe' @('-status')
  if ($m.exit -eq 0) { return (ConvertFrom-ManageBdeStatus $m.out) }
  return $r
}

function Get-FileSignerNames {
  param([string]$Path)
  $names = @()
  try {
    $s = Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction Stop
    if ($s.SignerCertificate) {
      $names += $s.SignerCertificate.Subject; $names += $s.SignerCertificate.Issuer
      try {
        $ch = New-Object Security.Cryptography.X509Certificates.X509Chain
        $ch.ChainPolicy.RevocationMode = 'NoCheck'
        [void]$ch.Build($s.SignerCertificate)
        foreach ($e in $ch.ChainElements) { $names += $e.Certificate.Subject }
      } catch { }
    }
  } catch { }
  return @($names)
}

function Get-SecureBootDb {
  if (-not (Get-Command Get-SecureBootUEFI -ErrorAction SilentlyContinue)) { return $null }
  try { return [byte[]](Get-SecureBootUEFI -Name db -ErrorAction Stop).Bytes } catch { return $null }
}

# The file system Windows reports for a lettered volume ('' when it cannot be read).
function Get-LetterFs {
  param([string]$L)
  try { return ('' + (New-Object IO.DriveInfo ($L + ':\')).DriveFormat).Trim().ToUpper() } catch { return '' }
}

function Get-SecureBootDbx {
  if (-not (Get-Command Get-SecureBootUEFI -ErrorAction SilentlyContinue)) { return $null }
  try { return [byte[]](Get-SecureBootUEFI -Name dbx -ErrorAction Stop).Bytes } catch { return $null }
}

# Runs Script (text) in a separate runspace of this process with ArgList, and waits
# at most TimeoutMs. True when it finished in time. One that runs over (a dying
# drive or a stuck WMI provider can hang a read) is asked to stop and left behind;
# it never holds up the scan, and it ends with the process.
function Invoke-TimeLimited {
  param([string]$Script, [object[]]$ArgList, [int]$TimeoutMs)
  $ps = $null; $rs = $null
  try {
    $rs = [runspacefactory]::CreateRunspace()
    $rs.Open()
    $ps = [powershell]::Create()
    $ps.Runspace = $rs
    [void]$ps.AddScript($Script)
    foreach ($a in @($ArgList)) { [void]$ps.AddArgument($a) }
    $h = $ps.BeginInvoke()
    if ($h.AsyncWaitHandle.WaitOne([math]::Max(1, $TimeoutMs))) {
      try { [void]$ps.EndInvoke($h) } catch { }
      try { $ps.Dispose(); $rs.Dispose() } catch { }
      return $true
    }
    try { [void]$ps.BeginStop($null, $null) } catch { }
    return $false
  } catch {
    try { if ($ps) { $ps.Dispose() }; if ($rs) { $rs.Dispose() } } catch { }
    return $false
  }
}

# The health read itself (run by Read-DiskHealth in its own runspace). Per disk
# number: Windows' health and operational status, the reliability counter (wear,
# temperature, power-on hours), the bus, and SMART's failure prediction
# (MSStorageDriver_FailurePredictStatus, matched to a disk number through
# Win32_DiskDrive's device path, or Win32_DiskDrive saying 'Pred Fail'). Serial
# numbers are never read; device paths stay inside this script. Each
# disk's record is stored as soon as it is read, so a later read that hangs only
# leaves the disks after it unknown. Any part that is missing (WinPE, a USB bridge)
# is simply left out.
function Get-HealthReadScript {
  return @'
  param($Numbers, $Out)
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $pds = @{}
  try { foreach ($pd in @(Get-PhysicalDisk)) { $pds[('' + $pd.DeviceId)] = $pd } } catch { }
  foreach ($n in @($Numbers)) {
    $k = '' + $n
    $pd = $pds[$k]
    if (-not $pd) { continue }
    $r = @{ hs = ('' + $pd.HealthStatus); op = ((@($pd.OperationalStatus) | ForEach-Object { '' + $_ }) -join ','); bus = ('' + $pd.BusType); wear = $null; temp = $null; poh = $null; predict = $null }
    try {
      $rc = $pd | Get-StorageReliabilityCounter
      if ($rc) { $r.wear = $rc.Wear; $r.temp = $rc.Temperature; $r.poh = $rc.PowerOnHours }
    } catch { }
    $Out[$k] = $r
  }
  try {
    $byPnp = @{}
    foreach ($d in @(Get-CimInstance -ClassName Win32_DiskDrive)) {
      $byPnp[('' + $d.PNPDeviceID).ToUpper()] = '' + $d.Index
      if (('' + $d.Status) -eq 'Pred Fail' -and $Out.ContainsKey('' + $d.Index)) { $Out['' + $d.Index].predict = $true }
    }
    foreach ($s in @(Get-CimInstance -Namespace 'root\wmi' -ClassName MSStorageDriver_FailurePredictStatus)) {
      $inst = (('' + $s.InstanceName).ToUpper()) -replace '_\d+$', ''
      if ($byPnp.ContainsKey($inst)) { $k = $byPnp[$inst]; if ($Out.ContainsKey($k) -and [bool]$s.PredictFailure) { $Out[$k].predict = $true } }
    }
  } catch { }
'@
}

# Health readings for these disk numbers: number (text) -> raw record. Given at
# most HealthTimeoutMs (20 s) in all; what was read by then is kept, the rest is
# unknown, and no more reads are asked for in this run.
function Read-DiskHealth {
  param([int[]]$Numbers)
  $out = [hashtable]::Synchronized(@{})
  if (-not $Numbers -or $script:HealthGivenUp) { return $out }
  $limit = 20000
  if ($script:HealthTimeoutMs -is [int] -and $script:HealthTimeoutMs -gt 0) { $limit = $script:HealthTimeoutMs }
  $done = Invoke-TimeLimited (Get-HealthReadScript) @([int[]]$Numbers, $out) $limit
  if (-not $done) { $script:HealthGivenUp = $true }
  return $out
}

function Get-DriveTypeOf {
  param([string]$Root)
  try { return ('' + (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Root))).DriveType) } catch { return '' }
}

function Write-InProgress {
  param([string]$L, [string]$Vol)
  if (-not $BackupRoot) { return }
  try {
    New-Item -ItemType Directory -Path $BackupRoot -Force -ErrorAction Stop | Out-Null
    $o = [ordered]@{ letter = $L; volume = $Vol; time = (Get-Date).ToUniversalTime().ToString('o') }
    [IO.File]::WriteAllText(([IO.Path]::Combine($BackupRoot, '.inprogress.json')), ($o | ConvertTo-Json -Compress), (New-Object System.Text.ASCIIEncoding))
  } catch { }
}

function Clear-InProgress {
  if (-not $BackupRoot) { return }
  try { Remove-Item -LiteralPath ([IO.Path]::Combine($BackupRoot, '.inprogress.json')) -Force -ErrorAction SilentlyContinue } catch { }
}

# One engine at a time per stick, across processes: the app, a second copy left
# running after "Close anyway", and TM-BootFix.cmd in another window all use the
# same backup folder. An open handle with no sharing is the lock, so Windows
# drops it the moment the process ends (no stale lock after a crash or a kill).
# Returns 'ok', 'busy' (another engine holds it) or 'none' (the folder cannot be
# written; the backup step then fails before anything is changed).
function Enter-EngineLock {
  param([int]$WaitMs = 0)
  if (-not $BackupRoot) { return 'none' }
  if ($script:EngineLock) { return 'ok' }
  $p = [IO.Path]::Combine($BackupRoot, '.engine.lock')
  $until = [DateTime]::UtcNow.AddMilliseconds([math]::Max(0, $WaitMs))
  while ($true) {
    try {
      New-Item -ItemType Directory -Path $BackupRoot -Force -ErrorAction Stop | Out-Null
      $script:EngineLock = New-Object IO.FileStream($p, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
      return 'ok'
    } catch {
      $e = $_.Exception
      while ($e.InnerException) { $e = $e.InnerException }
      # Sharing or lock violation on Windows (32, 33); EAGAIN/EWOULDBLOCK in the Linux tests.
      $h = $e.HResult -band 0xFFFF
      if (-not ($e -is [IO.IOException]) -or @(32, 33, 11, 35) -notcontains $h) { return 'none' }
      if ([DateTime]::UtcNow -ge $until) { return 'busy' }
      Start-Sleep -Milliseconds 250
    }
  }
}

function Exit-EngineLock {
  if ($script:EngineLock) { try { $script:EngineLock.Dispose() } catch { }; $script:EngineLock = $null }
}

function Read-InProgress {
  if (-not $BackupRoot) { return $null }
  try {
    $o = Get-Content -LiteralPath ([IO.Path]::Combine($BackupRoot, '.inprogress.json')) -Raw -ErrorAction Stop | ConvertFrom-Json
    if (('' + $o.letter) -match '^[D-WYZ]$' -and ('' + $o.volume) -match '^(\\\\\?\\Volume\{[0-9A-Fa-f-]{36}\}\\)?$') { return @{ letter = '' + $o.letter; volume = '' + $o.volume } }
  } catch { }
  return $null
}

function Test-ToolPresent {
  param([string]$Exe)
  try { return (Test-Path -LiteralPath ([IO.Path]::Combine($script:Sys32, $Exe)) -PathType Leaf) } catch { return $false }
}

function Test-StorageCim {
  if (-not (Get-Command Get-Disk -ErrorAction SilentlyContinue)) { return $false }
  try { $null = Get-CimInstance -Namespace 'root/Microsoft/Windows/Storage' -ClassName MSFT_Disk -ErrorAction Stop; return $true } catch { return $false }
}

function Get-RegValue {
  param([string]$Name)
  try { return (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control' -Name $Name -ErrorAction Stop).$Name } catch { return $null }
}

function Test-WinPE {
  try { return (Test-Path -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\MiniNT') } catch { return $false }
}

function Test-IsAdmin {
  try { return [bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) } catch { return $false }
}

function Get-EnvInfo {
  $winpe = Test-WinPE
  $sd = ('' + $env:SystemDrive).TrimEnd('\').TrimEnd(':').ToUpper()
  $fw = 'unknown'
  $pet = Get-RegValue 'PEFirmwareType'
  if ($null -ne $pet) { if ([int]$pet -eq 2) { $fw = 'uefi' } elseif ([int]$pet -eq 1) { $fw = 'bios' } }
  if ($fw -eq 'unknown') { $ft = ('' + $env:firmware_type).ToUpper(); if ($ft -eq 'UEFI') { $fw = 'uefi' } elseif ($ft -eq 'LEGACY' -or $ft -eq 'BIOS') { $fw = 'bios' } }
  $pes = ''
  $src = Get-RegValue 'PEBootRamdiskSourceDrive'
  if (('' + $src) -match '^([A-Za-z]):') { $pes = $Matches[1].ToUpper() }
  $api = 'none'
  if (Test-StorageCim) { $api = 'cim' } elseif (Test-ToolPresent 'diskpart.exe') { $api = 'diskpart' }
  $apps = @()
  foreach ($a in (('' + $AppLetter) -split ',')) { if ($a.Trim() -match '^[A-Za-z]$') { $apps += $a.Trim().ToUpper() } }
  $bl = ''
  if (('' + $BackupRoot) -match '^([A-Za-z]):\\') { $bl = $Matches[1].ToUpper() }
  $caps = @{ supportsBootex = $false; supportsOffline = $false }
  $ver = ''
  if ((Test-ToolPresent 'bcdboot.exe') -and @('check', 'checktidy', 'repairfiles') -notcontains $Mode) {
    $h = Invoke-Native 'bcdboot.exe' @('/?')
    $caps = Get-BcdbootCaps ($h.out -join "`n")
    try { $ver = Get-CleanText (Get-Item -LiteralPath ([IO.Path]::Combine($script:Sys32, 'bcdboot.exe'))).VersionInfo.FileVersion } catch { }
  }
  $db = $null; $dbx = $null
  if ($winpe) { $db = Get-DbFamilies (Get-SecureBootDb); $dbx = Get-DbFamilies (Get-SecureBootDbx) }
  return @{
    mode = $(if ($winpe) { 'rescue' } else { 'bench' }); winpe = $winpe; systemDrive = $sd; firmware = $fw; peSource = $pes
    storageApi = $api; admin = (Test-IsAdmin); arch = (Get-RunningArch); appLetters = @($apps); backupLetter = $bl
    bcdboot = @{ present = (Test-ToolPresent 'bcdboot.exe'); version = $ver; supportsBootex = $caps.supportsBootex; supportsOffline = $caps.supportsOffline }
    tools = @{ bcdedit = (Test-ToolPresent 'bcdedit.exe'); diskpart = (Test-ToolPresent 'diskpart.exe'); mountvol = (Test-ToolPresent 'mountvol.exe'); manageBde = (Test-ToolPresent 'manage-bde.exe'); format = (Test-ToolPresent 'format.com'); robocopy = (Test-ToolPresent 'robocopy.exe') }
    db = $db; dbx = $dbx
  }
}

# ---------------------------------------------------------------------------
# Scan
# ---------------------------------------------------------------------------

function Invoke-Scan {
  $ctx = $script:Ctx
  $out = [ordered]@{
    ok = $true; code = ''; mode = $ctx.mode
    env = [ordered]@{ winpe = $ctx.winpe; firmware = $ctx.firmware; storageApi = $ctx.storageApi; arch = $ctx.arch; admin = $ctx.admin
      bcdboot = [ordered]@{ present = $ctx.bcdboot.present; version = $ctx.bcdboot.version; supportsBootex = $ctx.bcdboot.supportsBootex; supportsOffline = $ctx.bcdboot.supportsOffline }
      manageBde = $ctx.tools.manageBde; mountvol = $ctx.tools.mountvol; secureBootDb = $(if ($ctx.db -and $ctx.db.read) { 'read' } else { 'not-read' }) }
    installs = @(); skipped = @(); protectedCount = 0; protectedDisks = @(); leftover = $null
  }
  $out.leftover = Read-InProgress
  if (-not $ctx.admin) { $out.ok = $false; $out.code = 'not-admin'; return $out }
  if ($ctx.storageApi -eq 'none') { $out.ok = $false; $out.code = 'no-storage'; return $out }
  if (-not $ctx.bcdboot.present) { $out.ok = $false; $out.code = 'no-bcdboot'; return $out }
  Write-Step 'scan' 'Listing the drives'
  $inv = Get-Inventory
  if ($inv.code) { $out.ok = $false; $out.code = $inv.code; return $out }
  $idc = Get-IdentityCounts $inv.disks
  $prot = @(); $dwarn = @{}; $protList = @()
  foreach ($d in $inv.disks) {
    $pr = Get-ProtectedReasons $d $ctx $idc
    if ($pr.reasons.Count) {
      $prot += [string]$d.number
      # For the page's "protected, can't be picked" list (shown, never logged).
      $protList += [ordered]@{ number = $d.number; model = $d.model; sizeGB = [math]::Round([int64]$d.size / 1e9); bus = $d.bus
        letters = @($d.parts | ForEach-Object { '' + $_.letter } | Where-Object { $_ -match '^[A-Z]$' }); reasons = @($pr.reasons) }
    }
    $dwarn[[string]$d.number] = @($pr.warnings)
  }
  $out.protectedCount = $prot.Count
  $out.protectedDisks = @($protList)
  Write-Step 'scan' 'Looking for Windows on each drive'
  $bl = Get-BitLockerStates
  $skip = @{}
  $addSkip = { param($why) if ($skip.ContainsKey($why)) { $skip[$why]++ } else { $skip[$why] = 1 } }
  $installs = @()
  foreach ($d in $inv.disks) {
    if ($prot -contains [string]$d.number) { continue }
    foreach ($p in $d.parts) {
      $isData = ((('' + $p.gptType).ToLower() -eq $script:BasicDataType) -or (@(7, 11, 12, 14) -contains [int]$p.mbrType))
      $L = '' + $p.letter
      if (-not $L) {
        if ($isData -and ($p.fs -eq '' -or $p.fs -eq 'RAW')) { & $addSkip 'unreadable-volume' }
        elseif ($isData -and $p.fs -eq 'NTFS' -and [int64]$p.size -gt 10GB) { & $addSkip 'no-letter' }
        continue
      }
      if ($L -eq $ctx.systemDrive) { continue }
      $blState = ''
      if ($bl.ContainsKey($L)) { $blState = $bl[$L] }
      if ($blState -eq 'locked') {
        $installs += [ordered]@{ id = ("$($d.number)-$($p.number)"); offered = $false; why = 'bitlocker-locked'; warnings = @()
          disk = [ordered]@{ number = $d.number; model = $d.model; sizeGB = [math]::Round($d.size / 1e9); bus = $d.bus; style = $d.style }
          windows = [ordered]@{ letter = $L; name = 'Unknown (locked)'; build = 0; arch = 'unknown'; lastUsed = ''; bitlocker = 'locked' }
          boot = [ordered]@{ kind = 'missing'; status = 'unknown'; sizeMB = 0; freeMB = -1; files = $null; signer = 'unknown' }
          source = [ordered]@{ efiEx = $false; enGB = $false }; cert = [ordered]@{ auto = '2011'; warnings = @(); can2023 = $false; existing = 'unknown' }
          firmware = ''; ident = $null }
        continue
      }
      if ($p.fs -ne 'NTFS') {
        if ($isData -and ($p.fs -eq '' -or $p.fs -eq 'RAW')) { & $addSkip 'unreadable-volume' }
        continue
      }
      $wf = Get-WinFiles $L
      if (-not $wf.system -or -not ($wf.winloadEfi -or $wf.winloadExe)) { continue }
      $wv = Get-WinVersion $L
      $warn = @($dwarn[[string]$d.number])
      $why = ''
      $bp = Find-BootPartition $d $inv.disks $prot
      $boot = [ordered]@{ kind = $bp.kind; status = 'missing'; sizeMB = 0; freeMB = -1; files = $null; signer = 'unknown' }
      $fwKind = ''
      $sameAsWin = $false
      if ($bp.part) {
        $e = $bp.part
        $boot.sizeMB = [math]::Round([int64]$e.size / 1048576)
        if ([int64]$e.free -ge 0) { $boot.freeMB = [math]::Round([int64]$e.free / 1048576) }
        $sameAsWin = ([int64]$e.offset -eq [int64]$p.offset)
        if ($bp.kind -eq 'esp') {
          $fwKind = 'UEFI'
          $boot.status = Get-EspStatus $e.fs
          # Get-Volume can come back empty (some rescue systems): a volume whose folders can be read is not RAW.
          if ($boot.status -eq 'raw' -and $e.volPath -and (Test-PathDir $e.volPath)) { $boot.status = 'unknown' }
          if ([int64]$e.size -gt $script:MaxEspBytes) { $why = 'esp-too-big' }
          if ($boot.status -eq 'ok' -and $e.volPath) {
            if (Test-PathDir $e.volPath) {
              $boot.files = [ordered]@{ bcd = (Test-PathFile ($e.volPath + 'EFI\Microsoft\Boot\BCD')); bootmgfw = (Test-PathFile ($e.volPath + 'EFI\Microsoft\Boot\bootmgfw.efi')); fallback = (Test-FallbackBootFile $e.volPath $wv.arch) }
              if ($boot.files.bootmgfw) { $boot.signer = Get-SignerFamily (Get-FileSignerNames ($e.volPath + 'EFI\Microsoft\Boot\bootmgfw.efi')) }
              if (Test-OtherLoader $e.volPath) { $warn += 'other-loader' }
            } else { $boot.status = 'unknown' }
          } elseif ($boot.status -eq 'ok') { $boot.status = 'unknown' }
          if ($boot.status -eq 'raw' -or $boot.status -eq 'not-fat') { $warn += 'needs-format' }
          if ($boot.freeMB -ge 0 -and $boot.freeMB -lt 32 -and $boot.status -eq 'ok') { $warn += 'esp-full' }
        } else {
          $fwKind = 'BIOS'
          $st = ('' + $e.fs).ToUpper()
          if ($st -eq 'NTFS' -or (Get-EspStatus $st) -eq 'ok') { $boot.status = 'ok' } else { $boot.status = 'raw'; $why = 'mbr-raw' }
        }
      } else {
        $map = @{ 'missing' = 'esp-not-found'; 'multiple' = 'esp-multiple'; 'other-disk' = 'other-disk'; 'no-active' = 'no-active' }
        $why = $map[$bp.kind]
      }
      if ($ctx.arch -ne 'unknown' -and $wv.arch -ne $ctx.arch) { if (-not $why) { $why = 'arch-unsupported' } }
      if ($blState -eq 'on') { $warn += 'bitlocker-recovery' }
      if ($ctx.mode -eq 'rescue' -and (($fwKind -eq 'UEFI' -and $ctx.firmware -eq 'bios') -or ($fwKind -eq 'BIOS' -and $ctx.firmware -eq 'uefi'))) { $warn += 'firmware-mismatch' }
      $cc = Resolve-CertChoice $boot.signer $ctx.db $wf.efiEx $ctx.bcdboot.supportsBootex $ctx.dbx
      if ($fwKind -eq 'UEFI') {
        foreach ($w in $cc.warnings) { $warn += $w }
        if (-not $ctx.bcdboot.supportsOffline) { $warn += 'old-bcdboot' }
        if ($ctx.mode -eq 'rescue') { $warn += 'rescue-no-nvram' }
      }
      $ident = $null
      if ($bp.part) {
        $ident = [ordered]@{ style = $d.style; diskGuid = $d.guid; diskSig = $d.signature; diskSize = ('' + [int64]$d.size); diskNumber = $d.number
          partGuid = $bp.part.guid; partOffset = ('' + [int64]$bp.part.offset); partSize = ('' + [int64]$bp.part.size); partNumber = $bp.part.number; volGuid = $bp.part.volPath
          winLetter = $L; winPartGuid = $p.guid; winOffset = ('' + [int64]$p.offset); sameAsWin = $sameAsWin }
      }
      $offered = (-not $why -and $null -ne $ident)
      $installs += [ordered]@{
        id = ("$($d.number)-$($p.number)"); offered = $offered; why = $why; warnings = @($warn | Select-Object -Unique)
        disk = [ordered]@{ number = $d.number; model = $d.model; sizeGB = [math]::Round($d.size / 1e9); bus = $d.bus; style = $d.style }
        windows = [ordered]@{ letter = $L; name = (Get-WindowsName $wv.build); build = $wv.build; arch = $wv.arch; lastUsed = $wf.lastUsed; bitlocker = $(if ($blState) { $blState } else { 'unknown' })
          sizeGB = [math]::Round([int64]$p.size / 1e9); usedGB = $(if ([int64]$p.free -ge 0) { [math]::Round(([int64]$p.size - [int64]$p.free) / 1e9) } else { -1 }) }
        boot = $boot
        source = [ordered]@{ efiEx = $wf.efiEx; enGB = $(if ($fwKind -eq 'BIOS') { $wf.enGBPcat } else { $wf.enGB }) }
        cert = [ordered]@{ auto = $cc.auto; warnings = @($cc.warnings); can2023 = $cc.can2023; existing = $boot.signer }
        firmware = $fwKind
        ident = $ident
      }
    }
  }
  # Drive health for each drive holding a Windows install (best effort, time-limited).
  if ($installs.Count) {
    Write-Step 'scan' 'Reading drive health'
    $hr = $null
    try { $hr = Read-DiskHealth ([int[]]@($installs | ForEach-Object { [int]$_.disk.number } | Select-Object -Unique)) } catch { $hr = $null }
    foreach ($i in $installs) {
      $k = '' + $i.disk.number
      $hv = @{ state = 'unknown'; pct = -1 }
      if ($hr -and $hr.ContainsKey($k)) { try { $hv = Get-HealthVerdict $hr[$k] } catch { } }
      $i['health'] = [ordered]@{ state = $hv.state; pct = $hv.pct }
    }
  }
  $out.installs = @($installs)
  $out.skipped = @($skip.Keys | Sort-Object | ForEach-Object { [ordered]@{ reason = $_; count = $skip[$_] } })
  return $out
}

# ---------------------------------------------------------------------------
# Run (repair) and format
# ---------------------------------------------------------------------------

function Add-Check {
  param($Res, [string]$Id, [bool]$Ok, [string]$Text)
  $Res.checks += [ordered]@{ id = $Id; ok = $Ok; text = $Text }
}

# Kind: 'run' or 'format'. P: the validated parameters.
function Invoke-Repair {
  param($P, [string]$Kind)
  $ctx = $script:Ctx
  $res = [ordered]@{ ok = $false; code = ''; detail = ''; how = ''; recovery = ''; verified = $false; checks = @(); backup = $null; bcdbootExit = $null; output = ''; warnings = @(); next = @(); formatted = $false }
  $assigned = $false; $L = ''; $disk = $null; $esp = $null; $vol = ''
  $fwBefore = $null
  $script:Writing = $false
  try {
    Write-Step 'recheck' 'Checking the drive is still the same one'
    if (-not $ctx.admin) { $res.code = 'not-admin'; return $res }
    if (-not $ctx.bcdboot.present) { $res.code = 'no-bcdboot'; return $res }
    $inv = Get-Inventory
    if ($inv.code) { $res.code = $inv.code; return $res }
    $m = Test-TargetMatch $P $inv $ctx
    if (-not $m.ok) { $res.code = $m.code; return $res }
    $disk = $m.disk; $esp = $m.esp
    if ($Kind -eq 'format' -and ($P.Firmware -ne 'UEFI' -or $disk.style -ne 'GPT' -or -not (Test-IsEsp $esp 'GPT') -or [int64]$esp.size -gt $script:MaxEspBytes -or $P.SameAsWin -eq '1')) { $res.code = 'esp-type'; return $res }
    $wf = Get-WinFiles $P.WinLetter
    if (-not $wf.system -or -not ($wf.winloadEfi -or $wf.winloadExe)) { $res.code = 'source-missing'; return $res }
    $wv = Get-WinVersion $P.WinLetter
    if ($ctx.arch -ne 'unknown' -and $wv.arch -ne $ctx.arch) { $res.code = 'arch-unsupported'; return $res }
    if ($P.Firmware -eq 'UEFI' -and $P.Cert -eq '2023' -and -not ($wf.efiEx -and $ctx.bcdboot.supportsBootex)) { $res.code = 'cert-unsupported'; return $res }
    $bc = Test-BackupLocation $BackupRoot $ctx $inv $disk (Get-DriveTypeOf $BackupRoot)
    if ($bc) { $res.code = $bc; return $res }
    if (Test-CancelRequested) { $res.code = 'cancelled'; return $res }

    # A temporary letter (or, MBR with Windows on the active partition, Windows' own letter, untouched).
    if ($P.SameAsWin -eq '1') {
      $L = $P.WinLetter
    } else {
      Write-Step 'letter' 'Giving the boot partition a temporary drive letter'
      $L = Get-FreeLetter $inv
      if (-not $L) { $res.code = 'no-free-letter'; return $res }
      Write-InProgress $L $esp.volPath
      Write-Marker ('letter ' + $L + ' ' + $esp.volPath)
      $assigned = $true
      $added = Add-TempLetter $disk $esp $L
      $res.how = $script:LetterHow
      if (-not $added -and -not (Test-LetterPresent $L)) {
        # A letter can show up a moment after the call that gave it.
        Wait-Ms 1000
        if (-not (Test-LetterPresent $L)) { $assigned = $false; Clear-InProgress; Write-Marker 'letter-removed'; $res.code = 'letter-mismatch'; $res.detail = 'assign-failed'; return $res }
      }
      # Given (or there anyway): it must point at exactly the planned boot partition before anything is read or written.
      $hit = Confirm-LetterTarget $L $disk $esp $null
      if (-not $hit.ok) {
        $res.code = 'letter-mismatch'; $res.detail = $hit.detail
        if (-not $added -and ($hit.detail -eq 'points-elsewhere' -or $hit.detail -eq 'seen-twice')) {
          # Windows said no and the letter belongs to something else: not ours to remove.
          $res.detail = 'letter-in-use'; $assigned = $false; Clear-InProgress; Write-Marker 'letter-removed'
        }
        return $res
      }
      $disk = $hit.d; $esp = $hit.p
    }
    # The file system as Windows sees it through the letter (the inventory may not have said).
    if (-not ('' + $esp.fs)) { $lf = Get-LetterFs $L; if ($lf) { $esp.fs = $lf } }
    $vol = $esp.volPath
    if (-not $vol -and $ctx.tools.mountvol) {
      $vol = Resolve-LetterVolumeGuid $L
      if ($vol -and $assigned) { $esp.volPath = $vol; Write-InProgress $L $vol; Write-Marker ('letter ' + $L + ' ' + $vol) }
    }
    if (Test-CancelRequested) { $res.code = 'cancelled'; return $res }

    # The file system must be right for a normal repair.
    if ($Kind -eq 'run') {
      if ($P.Firmware -eq 'UEFI' -and (Get-EspStatus $esp.fs) -ne 'ok') { $res.code = 'not-fat'; $res.next = @('format'); return $res }
      if ($P.Firmware -eq 'BIOS' -and -not (('' + $esp.fs) -eq 'NTFS' -or (Get-EspStatus $esp.fs) -eq 'ok')) { $res.code = 'not-fat'; return $res }
    }
    if ($ctx.mode -eq 'bench' -and $P.Firmware -eq 'UEFI') { $fwBefore = Get-FirmwareText }

    # Back up first. No verified copy, no write.
    Write-Step 'backup' 'Copying the current boot files to the TM Toolset stick'
    $folder = New-BackupFolderName (Get-Date)
    $dest = [IO.Path]::Combine($BackupRoot, $folder)
    $readable = $true
    if ($Kind -eq 'format' -and (Get-EspStatus $esp.fs) -ne 'ok' -and -not (Test-PathDir ($L + ':\'))) { $readable = $false }
    if ($readable) {
      $cb = Copy-EspBackup ($L + ':\') $dest ($P.Firmware -eq 'BIOS')
      if ($cb.cancelled) { $res.code = 'cancelled'; return $res }
      if (-not $cb.ok) { $res.code = 'backup-failed'; return $res }
    } else {
      if (-not (Write-EmptyBackup $dest)) { $res.code = 'backup-failed'; return $res }
    }
    $bm = Test-BackupManifest $dest
    if (-not $bm.ok) { $res.code = 'backup-failed'; return $res }
    $res.backup = [ordered]@{ folder = $folder; files = $bm.files; bytes = $bm.bytes }
    if (Test-CancelRequested) { $res.code = 'cancelled'; return $res }

    # The backup can take minutes: check once more that the drive, Windows and the letter are unchanged.
    $inv3 = Get-Inventory
    if ($inv3.code) { $res.code = $inv3.code; return $res }
    $m3 = Test-TargetMatch $P $inv3 $ctx
    if (-not $m3.ok) { $res.code = $m3.code; return $res }
    if ($P.SameAsWin -ne '1') {
      $hit3 = Confirm-LetterTarget $L $disk $esp $inv3
      if (-not $hit3.ok) { $res.code = 'letter-mismatch'; $res.detail = $hit3.detail; return $res }
    }

    # Point of no return. The marker goes first and the cancel file is read once more after it, so a
    # stop that main accepted just before it saw the marker is still honoured.
    Write-Marker 'writing'
    if (Test-CancelRequested) { $res.code = 'cancelled'; return $res }
    $script:Writing = $true
    if ($Kind -eq 'format') {
      Write-Step 'format' 'Formatting the boot partition'
      $fr = Format-EspVolume $disk $esp $vol
      if (-not $fr.ok) { $res.code = 'format-failed'; return $res }
      $res.formatted = $true
    } elseif ($P.Fresh -eq '1') {
      if (-not (Rename-OldBcd $L $P.Firmware $folder)) { $res.code = 'bcdboot-failed'; return $res }
    }
    Write-Step 'bcdboot' 'Writing fresh boot files from Windows'
    $args2 = Get-BcdbootArgs $P.WinLetter $L $P.Firmware $P.Locale $P.Cert $ctx.bcdboot
    $br = Invoke-Native 'bcdboot.exe' $args2
    $res.bcdbootExit = $br.exit
    $res.output = Limit-Output $br.out
    if ($br.exit -ne 0) {
      if ($P.Fresh -eq '1' -and $Kind -eq 'run') { [void](Restore-OldBcd $L $P.Firmware $folder) }
      $res.code = 'bcdboot-failed'
      $nx = @()
      if ($P.Fresh -ne '1' -and $Kind -eq 'run') { $nx += 'fresh' }
      if ($P.Firmware -eq 'UEFI' -and $disk.style -eq 'GPT' -and $Kind -eq 'run') { $nx += 'format' }
      $res.next = $nx
      return $res
    }

    Write-Step 'verify' 'Checking the new boot files point at this Windows'
    if ($P.Firmware -eq 'UEFI') {
      $f1 = Test-PathFile ($L + ':\EFI\Microsoft\Boot\bootmgfw.efi'); $f2 = Test-PathFile ($L + ':\EFI\Microsoft\Boot\BCD'); $f3 = Test-FallbackBootFile ($L + ':\') $wv.arch
      Add-Check $res 'files' ($f1 -and $f2 -and $f3) $(if ($f1 -and $f2 -and $f3) { 'Boot manager, boot menu and fallback boot file are all there.' } else { 'One or more boot files are missing.' })
    } else {
      $f1 = Test-PathFile ($L + ':\bootmgr'); $f2 = Test-PathFile ($L + ':\Boot\BCD')
      Add-Check $res 'files' ($f1 -and $f2) $(if ($f1 -and $f2) { 'bootmgr and the boot menu are there.' } else { 'bootmgr or the boot menu is missing.' })
    }
    $blocks = ConvertFrom-BcdeditEnum (Get-BcdStoreLines $L $P.Firmware)
    $bt = Test-BcdStore $blocks $P.WinLetter $L $P.Firmware
    Add-Check $res 'bcd-loader' $bt.loader $(if ($bt.loader) { 'The boot menu has an entry that starts this Windows.' } else { 'The boot menu has no entry for this Windows.' })
    Add-Check $res 'bcd-default' $bt.default $(if ($bt.default) { 'That entry is the default.' } else { 'That entry is not the default, or the boot manager points elsewhere.' })
    if ($P.Firmware -eq 'UEFI') {
      $fam = Get-SignerFamily (Get-FileSignerNames ($L + ':\EFI\Microsoft\Boot\bootmgfw.efi'))
      if ($fam -eq 'unknown') { Add-Check $res 'signer' $true 'The boot manager''s certificate could not be read on this system, so it was not checked.'; $res.warnings += 'signer-unchecked' }
      else { Add-Check $res 'signer' ($fam -eq $P.Cert) $(if ($fam -eq $P.Cert) { "Boot manager signed with Microsoft's $fam certificate, as planned." } else { "Boot manager signed with Microsoft's $fam certificate, but $($P.Cert) was planned." }) }
    }
    # Windows recovery (WinRE), from the same read of the new boot menu. Not a failed
    # check when the link is gone: Windows starts without it. The page, the ticket
    # note and the console then say how to switch it back on (reagentc /disable, then /enable).
    $res.recovery = Test-RecoveryLink $blocks $bt.loaderId
    if ($res.recovery -eq 'recovery-linked') { Add-Check $res 'recovery' $true 'Windows recovery (the blue recovery screen) is still linked to this Windows.' }
    $bm2 = Test-BackupManifest $dest
    Add-Check $res 'backup' $bm2.ok $(if ($bm2.ok) { 'The copy of the old boot files is complete.' } else { 'The copy of the old boot files could not be checked again.' })
    if ($ctx.mode -eq 'bench' -and $P.Firmware -eq 'UEFI' -and $null -ne $fwBefore) {
      $fwAfter = Get-FirmwareText
      $same = ($null -ne $fwAfter -and (Compare-FirmwareText $fwBefore $fwAfter))
      Add-Check $res 'bench-firmware' $same $(if ($same) { "This PC's own boot menu (firmware) was not changed." } else { "This PC's own boot menu (firmware) list changed during the repair. Check this PC still starts normally." })
      if (-not $same) { $res.warnings += 'bench-firmware-changed' }
    }
    if ($ctx.mode -eq 'rescue' -and $P.Firmware -eq 'UEFI') {
      $ft = Get-FirmwareText
      $has = ($null -ne $ft -and (Find-FirmwareEntry (ConvertFrom-BcdeditEnum (($ft -split "`r?`n"))) $L))
      $res.checks += [ordered]@{ id = 'firmware-entry'; ok = $true; info = $true; text = $(if ($has) { "The PC's boot menu already has an entry for this boot partition." } else { "No boot menu entry was found for this boot partition. If the PC does not start, choose the drive once in its boot menu (F12 or similar)." }) }
    }
    $res.ok = $true
  } catch {
    if (-not $res.code) { $res.code = 'engine-error' }
  } finally {
    if ($assigned) {
      Write-Step 'unletter' 'Removing the temporary drive letter'
      $removed = $false
      try { $removed = Remove-TempLetter $disk $esp $L } catch { }
      $gone = -not (Test-LetterPresent $L)
      if ($gone) { Write-Marker 'letter-removed'; Clear-InProgress }
      Add-Check $res 'letter-removed' $gone $(if ($gone) { 'The temporary drive letter was removed.' } else { "The temporary drive letter $L`: could not be removed. Restart this PC to clear it." })
      if (-not $gone) { $res.ok = $false; if (-not $res.code) { $res.code = 'letter-not-removed' } }
    }
    $script:Writing = $false
  }
  if ($res.ok) {
    $bad = @($res.checks | Where-Object { -not $_.ok })
    if ($bad.Count -gt 0) {
      $res.ok = $false; $res.code = 'verify-failed'
      if ($Kind -eq 'run') { $nx = @(); if ($P.Fresh -ne '1') { $nx += 'fresh' }; if ($P.Firmware -eq 'UEFI' -and $disk -and $disk.style -eq 'GPT') { $nx += 'format' }; $res.next = $nx }
    } else { $res.verified = $true }
  }
  return $res
}

function Invoke-Cleanup {
  param([string]$L, [string]$Vol)
  $r = [ordered]@{ ok = $false; code = ''; removed = $false }
  if ($L -notmatch '^[D-WYZ]$' -or $Vol -notmatch '^\\\\\?\\Volume\{[0-9A-Fa-f-]{36}\}\\$') { $r.code = 'bad-args'; return $r }
  if (-not (Test-LetterPresent $L)) { Clear-InProgress; $r.ok = $true; return $r }
  $now = Resolve-LetterVolumeGuid $L
  if (-not $now -or $now.ToUpper() -ne $Vol.ToUpper()) { $r.code = 'changed'; return $r }
  $x = Invoke-Native 'mountvol.exe' @(($L + ':\'), '/D')
  if ($x.exit -eq 0 -and -not (Test-LetterPresent $L)) { $r.ok = $true; $r.removed = $true; Clear-InProgress; return $r }
  $r.code = 'letter-not-removed'
  return $r
}

function Get-RunParams {
  return @{ DiskGuid = $DiskGuid; DiskSig = $DiskSig; DiskSize = $DiskSize; PartGuid = $PartGuid; PartOffset = $PartOffset; PartSize = $PartSize
    WinLetter = $WinLetter; WinPartGuid = $WinPartGuid; WinOffset = $WinOffset; Firmware = $Firmware; Cert = $Cert; Locale = $Locale
    Fresh = $Fresh; Bench = $Bench; SameAsWin = $SameAsWin }
}

# The same checks main makes before it passes anything here.
function Test-RunParams {
  param($P)
  $g = '^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$'
  if (-not (($P.DiskGuid -match $g -and -not $P.DiskSig) -or ($P.DiskSig -match '^[0-9A-Fa-f]{8}$' -and -not $P.DiskGuid))) { return $false }
  foreach ($n in @($P.DiskSize, $P.PartOffset, $P.PartSize)) { if (('' + $n) -notmatch '^\d{1,16}$') { return $false } }
  if ($P.PartGuid -and $P.PartGuid -notmatch $g) { return $false }
  if ($P.WinLetter -notmatch '^[C-WYZ]$') { return $false }
  if (-not (($P.WinPartGuid -match $g) -or ($P.WinOffset -match '^\d{1,16}$'))) { return $false }
  if (@('UEFI', 'BIOS') -notcontains $P.Firmware) { return $false }
  if (@('2011', '2023') -notcontains $P.Cert) { return $false }
  if ($P.Locale -and $P.Locale -ne 'en-GB') { return $false }
  foreach ($b in @($P.Fresh, $P.Bench, $P.SameAsWin)) { if (@('0', '1') -notcontains $b) { return $false } }
  return $true
}

# ---------------------------------------------------------------------------
# Console (TM-BootFix.cmd)
# ---------------------------------------------------------------------------

function Get-ConsoleBackupRoot {
  $up = $PSScriptRoot
  for ($i = 0; $i -lt 5; $i++) { if ($up) { $up = Split-Path -Parent $up } }
  if ($up -and (Test-Path -LiteralPath ([IO.Path]::Combine($up, 'TM Toolset.exe')) -PathType Leaf)) { return [IO.Path]::Combine($up, 'TM-Toolset-Data', 'boot-repair-backups') }
  return ''
}

# The drive health line for the console list and the warning before REPAIR (the
# same words as the app's plan). Only the fixed state and the percentage. In the
# console this is Windows' own check only; the app also uses Drive Health's full
# SMART reading (FOLLOWUPS 30i).
function Get-ConsoleHealthTag {
  param($H)
  if (-not $H) { return '' }
  $p = [int]$H.pct
  if ($H.state -eq 'failing') { return $(if ($p -ge 0) { ' DRIVE FAILING (' + $p + '% health)' } else { ' DRIVE FAILING' }) }
  if ($H.state -eq 'worn' -and $p -ge 0) { return (' drive worn (' + $p + '% health)') }
  return ''
}

function Get-HealthWarningText {
  param($H)
  if (-not $H -or $H.state -ne 'failing') { return '' }
  $p = [int]$H.pct
  $head = $(if ($p -ge 0) { 'This drive is failing (' + $p + '% health left).' } else { 'Windows reports this drive as failing.' })
  return ($head + ' Copy the customer''s data off first: a boot repair writes to the drive and could fail partway on a failing drive.')
}

function Write-RecoveryNextStep {
  param($R)
  if (-not $R -or -not $R.ok -or -not $R.verified -or $R.recovery -eq 'recovery-linked') { return }
  Write-Host ''
  Write-Host 'Next step (Windows recovery may not be linked any more):'
  Write-Host '  When Windows starts, open Command Prompt as administrator and type reagentc /disable, then reagentc /enable. That switches Windows recovery back on: reagentc /info should then say Enabled.'
}

function Invoke-Console {
  $script:ConsoleMode = $true
  Write-Host ''
  Write-Host 'TM Toolset - boot repair (console)'
  Write-Host '==================================='
  Write-Host 'This rebuilds the Windows boot files on the small boot partition of the'
  Write-Host 'drive you choose. Nothing is changed until you type REPAIR.'
  Write-Host ''
  $root = Get-ConsoleBackupRoot
  if (-not $root) { Write-Host 'The TM Toolset folder could not be found next to this script, so there is nowhere safe to keep a backup. Nothing was changed.'; return }
  Set-Variable -Name BackupRoot -Scope Script -Value $root
  if ((Enter-EngineLock 0) -eq 'busy') { Write-Host 'Another boot repair is running from this stick (in TM Toolset or another window). Wait for it to finish, then try again. Nothing was changed.'; return }
  $m = [regex]::Match($root, '^([A-Za-z]):'); if ($m.Success) { $script:Ctx.appLetters = @($m.Groups[1].Value.ToUpper()); $script:Ctx.backupLetter = $m.Groups[1].Value.ToUpper() }
  $s = Invoke-Scan
  if (-not $s.ok) { Write-Host ('Cannot continue: ' + $s.code + '. Use the manual steps in TM-BootFix.cmd (run it with the word manual).'); return }
  $lo = $s.leftover
  if ($lo -and $lo.volume) { $c = Invoke-Cleanup $lo.letter $lo.volume; if ($c.removed) { Write-Host ('Removed a temporary letter ' + $lo.letter + ': left by an earlier run.') } }
  Write-Host ('Mode: ' + $s.mode + '   (rescue = started from a rescue stick; bench = this PC''s own Windows)')
  $list = @($s.installs | Where-Object { $_.offered })
  if ($list.Count -eq 0) {
    Write-Host 'No Windows install that can be repaired was found.'
    foreach ($i in $s.installs) { Write-Host ('  ' + $i.windows.letter + ': ' + $i.windows.name + ' - not offered: ' + $i.why) }
    if ($s.mode -eq 'bench') { Write-Host "This PC's own Windows drive cannot be repaired from inside itself. Start the PC from the Medicat stick, or connect the drive to a bench PC." }
    return
  }
  for ($i = 0; $i -lt $list.Count; $i++) {
    $x = $list[$i]
    Write-Host ('  {0}. {1} (build {2}) on {3}:  disk {4}, {5} {6} GB, boot partition {7} MB [{8}]{9}' -f ($i + 1), $x.windows.name, $x.windows.build, $x.windows.letter, $x.disk.number, $x.disk.model, $x.disk.sizeGB, $x.boot.sizeMB, $x.boot.status, (Get-ConsoleHealthTag $x.health))
  }
  # Only Windows' own health check runs here (no full SMART read, unlike TM
  # Toolset's Drive Health), so say so rather than imply a drive is fine.
  Write-Host '  Drive health here is Windows'' own check only (not full SMART), so a failing'
  Write-Host '  drive can show no warning. If in doubt, copy the customer''s data off first.'
  $pick = Read-Host 'Type the number of the Windows to repair (or press Enter to stop)'
  if ($pick -notmatch '^\d+$' -or [int]$pick -lt 1 -or [int]$pick -gt $list.Count) { Write-Host 'Stopped. Nothing was changed.'; return }
  $x = $list[[int]$pick - 1]
  $id = $x.ident
  $cert = $x.cert.auto
  if ($x.firmware -eq 'UEFI' -and $cert -eq '2023' -and -not $x.cert.can2023) { Write-Host 'This Windows needs boot files signed with the 2023 certificate, and this system cannot write them. Nothing was changed.'; return }
  $loc = ''
  if ($x.source.enGB) { $loc = 'en-GB' }
  $P = @{ DiskGuid = $id.diskGuid; DiskSig = $id.diskSig; DiskSize = $id.diskSize; PartGuid = $id.partGuid; PartOffset = $id.partOffset; PartSize = $id.partSize
    WinLetter = $id.winLetter; WinPartGuid = $id.winPartGuid; WinOffset = $id.winOffset; Firmware = $x.firmware; Cert = $cert; Locale = $loc
    Fresh = '0'; Bench = $(if ($s.mode -eq 'bench') { '1' } else { '0' }); SameAsWin = $(if ($id.sameAsWin) { '1' } else { '0' }) }
  if ($P.DiskGuid) { $P.DiskSig = '' }
  Write-Host ''
  Write-Host 'The plan:'
  Write-Host ('  1. Check disk ' + $id.diskNumber + ' is still the same drive.')
  if ($P.SameAsWin -ne '1') { Write-Host '  2. Give its boot partition a temporary FREE drive letter (chosen now, never S: by habit).' }
  Write-Host ('  3. Copy the boot partition''s files to ' + $root)
  Write-Host ('  4. bcdboot ' + (@(Get-BcdbootArgs $P.WinLetter '<letter>' $P.Firmware $P.Locale $P.Cert $script:Ctx.bcdboot) -join ' '))
  Write-Host '  5. Check the new boot menu points at this Windows, then remove the temporary letter.'
  foreach ($w in $x.warnings) { Write-Host ('  Note: ' + $w) }
  $hw = Get-HealthWarningText $x.health
  if ($hw) { Write-Host ''; Write-Host ('  WARNING: ' + $hw) }
  $t = Read-Host 'Type REPAIR to go ahead (anything else stops)'
  if ($t.Trim().ToUpper() -ne 'REPAIR') { Write-Host 'Stopped. Nothing was changed.'; return }
  $kind = 'run'
  if ($x.boot.status -eq 'raw' -or $x.boot.status -eq 'not-fat') { $kind = '' }
  $r = $null
  if ($kind -eq 'run') {
    $r = Invoke-Repair $P 'run'
    Write-Host ''
    Write-Host ('Result: ' + $(if ($r.ok -and $r.verified) { 'repaired and checked' } else { 'not repaired (' + $r.code + $(if ($r.detail) { ', ' + $r.detail } else { '' }) + $(if ($r.detail -and $r.how) { ', given by ' + $r.how } else { '' }) + ')' }))
    foreach ($c in $r.checks) { Write-Host ('  [' + $(if ($c.ok) { 'ok' } else { '!!' }) + '] ' + $c.text) }
    Write-RecoveryNextStep $r
    if ($r.output) { Write-Host ''; Write-Host 'bcdboot said:'; Write-Host $r.output }
  }
  $canFormat = ($x.firmware -eq 'UEFI' -and $x.disk.style -eq 'GPT' -and $P.SameAsWin -ne '1') -and (($kind -eq '') -or ($r -and (@($r.next) -contains 'format')))
  if (-not $canFormat) { return }
  Write-Host ''
  Write-Host 'The boot partition can be formatted (erased) and rebuilt. Everything on it is erased;'
  Write-Host 'a copy of anything readable is taken first.'
  $phrase = 'FORMAT ' + $id.diskNumber
  $t = Read-Host ('Type ' + $phrase + ' to format the boot partition on disk ' + $id.diskNumber + ' (anything else stops)')
  if ((($t.Trim().ToUpper()) -replace '\s+', ' ') -ne $phrase) { Write-Host 'Stopped. Nothing more was changed.'; return }
  $t = Read-Host 'Are you sure? Type YES'
  if ($t.Trim().ToUpper() -ne 'YES') { Write-Host 'Stopped. Nothing more was changed.'; return }
  $r = Invoke-Repair $P 'format'
  Write-Host ('Result: ' + $(if ($r.ok -and $r.verified) { 'formatted, rebuilt and checked' } else { 'not repaired (' + $r.code + $(if ($r.detail) { ', ' + $r.detail } else { '' }) + $(if ($r.detail -and $r.how) { ', given by ' + $r.how } else { '' }) + ')' }))
  foreach ($c in $r.checks) { Write-Host ('  [' + $(if ($c.ok) { 'ok' } else { '!!' }) + '] ' + $c.text) }
  Write-RecoveryNextStep $r
}

# ---------------------------------------------------------------------------
# Check this Windows (modes check and checktidy): bench only, reads only
# ---------------------------------------------------------------------------
# Reads a customer's Windows disk (in a caddy on the bench PC) and says whether
# a boot repair is likely to help. Nothing on the customer's disk is opened for
# writing: hives, the boot menu and event logs are COPIED to a workspace in the
# bench PC's own %SystemRoot%\Temp and only the copies are opened; text logs are
# read in place with read access and full sharing. The only native tools are
# reg.exe and bcdedit.exe, both on those copies. Every read of the customer's
# disk is time-limited (Invoke-TimeLimited); after the first one that is given
# up on, no further read of that disk is tried. Each wrapper below sits at
# column 0 so the tests can replace it with a stub.

$script:CheckGivenUp = $false      # a read of the customer's disk was abandoned
$script:CheckThreadLeft = $false   # some other time-limited read was abandoned
$script:CheckMutex = $null
$script:CheckDeadline = [DateTime]::MaxValue
$script:CheckSoftSec = 180
$script:CheckRowIds = @('boot', 'start', 'updates', 'files', 'packages', 'drivers', 'blocked', 'version', 'restore')
$script:CheckPattern = '^tm-(wincheck|winfiles)-[0-9a-f]{32}$'
$script:CheckMounts = @('TMWC_SYS', 'TMWC_SW')
$script:CheckMinFree = [int64]1073741824

# One check (or tidy) at a time on this whole bench PC, whichever stick it runs
# from. Released in Invoke-Main's finally, and by Windows when the process ends.
function Enter-CheckMutex {
  if ($script:CheckMutex) { return 'ok' }
  try {
    $mx = New-Object System.Threading.Mutex($false, 'Global\TMToolset-WinCheck')
    $got = $false
    try { $got = $mx.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $got = $true }
    if (-not $got) { try { $mx.Dispose() } catch { }; return 'busy' }
    $script:CheckMutex = $mx
    return 'ok'
  } catch { return 'none' }
}

function Exit-CheckMutex {
  if ($script:CheckMutex) {
    try { $script:CheckMutex.ReleaseMutex() } catch { }
    try { $script:CheckMutex.Dispose() } catch { }
    $script:CheckMutex = $null
  }
}

function Get-CheckTempRoot {
  $r = '' + $env:SystemRoot
  if (-not $r) { return '' }
  return [IO.Path]::Combine($r, 'Temp')
}

# Owned by Administrators, with access for Administrators and SYSTEM only and
# nothing inherited from %SystemRoot%\Temp. $true when that is set.
function Protect-CheckDir {
  param([string]$Dir)
  try {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))
    foreach ($sid in @('S-1-5-32-544', 'S-1-5-18')) {
      $id = New-Object System.Security.Principal.SecurityIdentifier($sid)
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    [IO.Directory]::SetAccessControl($Dir, $acl)
    return $true
  } catch { return $false }
}

# The owner of a folder as a SID ('S-1-5-32-544'), or '' when it cannot be read.
function Get-CheckDirOwner {
  param([string]$Dir)
  try { return ('' + ([IO.Directory]::GetAccessControl($Dir, [System.Security.AccessControl.AccessControlSections]::Owner)).GetOwner([System.Security.Principal.SecurityIdentifier]).Value) } catch { return '' }
}

# The workspace: %SystemRoot%\Temp\tm-wincheck-<32 hex>, owned by Administrators
# and readable by administrators and SYSTEM only. '' when it cannot be made that
# way. Ordinary users may make files in %SystemRoot%\Temp's new folders until
# the folder is protected, so a folder with anything in it once protected is
# not used.
function New-CheckWorkspace {
  param([string]$Prefix = 'tm-wincheck-')
  if (@('tm-wincheck-', 'tm-winfiles-') -cnotcontains $Prefix) { return '' }
  $root = Get-CheckTempRoot
  if (-not $root) { return '' }
  $dir = [IO.Path]::Combine($root, $Prefix + [guid]::NewGuid().ToString('N'))
  try {
    [void][IO.Directory]::CreateDirectory($dir)
    if (-not (Protect-CheckDir $dir)) { throw 'not protected' }
    if (@([IO.Directory]::GetFileSystemEntries($dir)).Count -gt 0) { [void](Remove-CheckWorkspace $dir); return '' }
    return $dir
  } catch {
    try { if ([IO.Directory]::Exists($dir)) { [IO.Directory]::Delete($dir, $false) } } catch { }
    return ''
  }
}

# Deletes the files in a workspace, then the folder. Only a folder directly in
# %SystemRoot%\Temp whose name matches the pattern and whose owner is
# Administrators or SYSTEM (ordinary users can make folders there, and could
# swap one for a link while it is being emptied); never through a link (a link
# in place of the folder, or inside it, is left alone); never recursive. True
# when the folder is gone.
function Remove-CheckWorkspace {
  param([string]$Dir)
  try {
    $d = ('' + $Dir).TrimEnd('\')
    if (-not $d) { return $false }
    $name = ($d -split '\\')[-1]
    if ($name -notmatch $script:CheckPattern) { return $false }
    $root = Get-CheckTempRoot
    if (-not $root -or $d.Substring(0, $d.Length - $name.Length).TrimEnd('\') -ne $root.TrimEnd('\')) { return $false }
    if (-not [IO.Directory]::Exists($d)) { return $true }
    $di = New-Object IO.DirectoryInfo($d)
    if (($di.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
    if (@('S-1-5-32-544', 'S-1-5-18') -notcontains (Get-CheckDirOwner $d)) { return $false }
    foreach ($f in @($di.GetFileSystemInfos())) {
      if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      if (($f.Attributes -band [IO.FileAttributes]::Directory) -ne 0) { continue }
      try { $f.Attributes = [IO.FileAttributes]::Normal; $f.Delete() } catch { }
    }
    [IO.Directory]::Delete($d, $false)
    return (-not [IO.Directory]::Exists($d))
  } catch { return $false }
}

function Get-CheckFolders {
  $root = Get-CheckTempRoot
  if (-not $root) { return @() }
  try { return @([IO.Directory]::GetDirectories($root, 'tm-win*') | Where-Object { (($_ -split '\\')[-1]) -match $script:CheckPattern }) } catch { return @() }
}

# Unloads the two fixed mounts and removes every leftover workspace. Counts only.
function Invoke-CheckTidy {
  $r = [ordered]@{ ok = $true; hives = 0; folders = 0; left = 0 }
  foreach ($h in $script:CheckMounts) {
    $q = Read-RegLines ('HKLM\' + $h) @()
    if ($q.exit -ne 0) { continue }
    if (Dismount-CheckHive $h) { $r.hives++ } else { $r.left++ }
  }
  foreach ($f in @(Get-CheckFolders)) {
    # A file repair's scratch folder has DISM's own sub-folders in it: the
    # bounded deep remover. A check's workspace never has any.
    $gone = $false
    if ((($f -split '\\')[-1]) -match $script:FilesPattern) { $gone = Remove-FilesScratch $f } else { $gone = Remove-CheckWorkspace $f }
    if ($gone) { $r.folders++ } else { $r.left++ }
  }
  if ($r.left -gt 0) { $r.ok = $false }
  return $r
}

function Get-CheckBudget {
  param([datetime]$Until, [int]$Cap)
  $ms = [int][math]::Floor(($Until - [DateTime]::UtcNow).TotalMilliseconds)
  if ($Cap -gt 0 -and $ms -gt $Cap) { $ms = $Cap }
  if ($ms -lt 1) { $ms = 1 }
  return $ms
}

# Copies one file from the customer's disk to the workspace, time-limited.
# ok | missing | denied | io | timeout. A timeout stops every later read of the disk.
function Copy-ForCheck {
  param([string]$Src, [string]$Dst, [int]$TimeoutMs)
  if ($script:CheckGivenUp) { return 'timeout' }
  $o = [hashtable]::Synchronized(@{ status = '' })
  $sc = @'
  param($Src, $Dst, $Out)
  try {
    [IO.File]::Copy($Src, $Dst, $true)
    [IO.File]::SetAttributes($Dst, [IO.FileAttributes]::Normal)
    $Out.status = 'ok'
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    if ($e -is [IO.FileNotFoundException] -or $e -is [IO.DirectoryNotFoundException]) { $Out.status = 'missing' }
    elseif ($e -is [UnauthorizedAccessException]) { $Out.status = 'denied' }
    else { $Out.status = 'io' }
  }
'@
  $done = Invoke-TimeLimited $sc @($Src, $Dst, $o) $TimeoutMs
  if (-not $done) { $script:CheckGivenUp = $true; return 'timeout' }
  $s = '' + $o.status
  if (@('ok', 'missing', 'denied', 'io') -notcontains $s) { return 'io' }
  return $s
}

# Existence and length of files on the customer's disk, in one time-limited
# read: path -> ok | missing | empty | io, or timeout for all.
function Test-FilesForCheck {
  param([string[]]$Paths, [int]$TimeoutMs)
  $r = @{}
  $list = @(@($Paths) | Where-Object { $_ } | Select-Object -Unique)
  if ($list.Count -eq 0) { return $r }
  if ($script:CheckGivenUp) { foreach ($p in $list) { $r[$p] = 'timeout' }; return $r }
  $o = [hashtable]::Synchronized(@{})
  $sc = @'
  param($Paths, $Out)
  foreach ($p in @($Paths)) {
    try {
      $fi = New-Object IO.FileInfo($p)
      if ($fi.Exists) { if ($fi.Length -gt 0) { $Out[$p] = 'ok' } else { $Out[$p] = 'empty' } }
      else {
        # FileInfo.Exists is also false when the read itself failed (a bad
        # sector, access denied, an unreadable volume). Only "not found" is
        # 'missing'; any other failure is a read error.
        $st = 'io'
        try { $at = [IO.File]::GetAttributes($p); if (($at -band [IO.FileAttributes]::Directory) -ne 0) { $st = 'missing' } }
        catch [IO.FileNotFoundException] { $st = 'missing' }
        catch [IO.DirectoryNotFoundException] { $st = 'missing' }
        catch { $st = 'io' }
        $Out[$p] = $st
      }
    } catch { $Out[$p] = 'io' }
  }
'@
  $done = Invoke-TimeLimited $sc @([string[]]$list, $o) $TimeoutMs
  if (-not $done) { $script:CheckGivenUp = $true; foreach ($p in $list) { $r[$p] = 'timeout' }; return $r }
  foreach ($p in $list) {
    $s = '' + $o[$p]
    if (@('ok', 'missing', 'empty', 'io') -notcontains $s) { $s = 'io' }
    $r[$p] = $s
  }
  return $r
}

# The first Count bytes of a file on the customer's disk and its length.
# @{ state = ok | missing | denied | io | timeout; bytes; length }
function Read-FileHead {
  param([string]$Path, [int]$Count, [int]$TimeoutMs)
  if ($script:CheckGivenUp) { return @{ state = 'timeout'; bytes = $null; length = [int64]-1 } }
  $o = [hashtable]::Synchronized(@{ state = ''; bytes = $null; length = [int64]-1 })
  $sc = @'
  param($Path, $Count, $Out)
  $fs = $null
  try {
    $fs = New-Object IO.FileStream($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    $buf = New-Object byte[] $Count
    $got = 0
    while ($got -lt $Count) { $n = $fs.Read($buf, $got, $Count - $got); if ($n -le 0) { break }; $got += $n }
    $Out.length = [int64]$fs.Length
    if ($got -lt $Count) { $b2 = New-Object byte[] $got; [Array]::Copy($buf, $b2, $got); $buf = $b2 }
    $Out.bytes = $buf
    $Out.state = 'ok'
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    if ($e -is [IO.FileNotFoundException] -or $e -is [IO.DirectoryNotFoundException]) { $Out.state = 'missing' }
    elseif ($e -is [UnauthorizedAccessException]) { $Out.state = 'denied' }
    else { $Out.state = 'io' }
  } finally { if ($fs) { $fs.Dispose() } }
'@
  $done = Invoke-TimeLimited $sc @($Path, [int]$Count, $o) $TimeoutMs
  if (-not $done) { $script:CheckGivenUp = $true; return @{ state = 'timeout'; bytes = $null; length = [int64]-1 } }
  $s = '' + $o.state
  if (@('ok', 'missing', 'denied', 'io') -notcontains $s) { $s = 'io' }
  return @{ state = $s; bytes = $o.bytes; length = [int64]$o.length }
}

# Another operating system on the boot partition (Test-OtherLoader), time-limited.
# $true, $false, or $null when it could not be read in time.
function Test-OtherLoaderForCheck {
  param([string]$Root, [int]$TimeoutMs)
  if ($script:CheckGivenUp) { return $null }
  $o = [hashtable]::Synchronized(@{ v = $null })
  $fn = '' + ${function:Test-OtherLoader}
  $sc = @'
  param($Root, $Fn, $Out)
  try { $f = [scriptblock]::Create($Fn); $Out.v = [bool](& $f $Root) } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Root, $fn, $o) $TimeoutMs
  if (-not $done) { $script:CheckGivenUp = $true; return $null }
  return $o.v
}

function Mount-CheckHive {
  param([string]$Name, [string]$File)
  $r = Invoke-Native 'reg.exe' @('load', ('HKLM\' + $Name), $File)
  return ($r.exit -eq 0)
}

function Dismount-CheckHive {
  param([string]$Name)
  for ($i = 0; $i -lt 3; $i++) {
    $r = Invoke-Native 'reg.exe' @('unload', ('HKLM\' + $Name))
    if ($r.exit -eq 0) { return $true }
    if ($i -lt 2) { Start-Sleep -Milliseconds 500 }
  }
  return $false
}

function Read-RegLines {
  param([string]$Key, [string[]]$ArgList)
  $r = Invoke-Native 'reg.exe' (@('query', $Key) + @($ArgList))
  return @{ exit = $r.exit; out = @($r.out); missing = [bool]$r.missing }
}

# 'reg query' output -> list of @{ key; values = @{ <name in lower case> = @{ type; data } } }.
# Key lines start HKEY_LOCAL_MACHINE\; value lines are four spaces, name, four
# spaces, REG_ type, four spaces, data. Anything else (blank lines, the translated
# "End of search" line) is ignored. REG_DWORD / REG_QWORD data becomes a number,
# REG_MULTI_SZ data an array (reg.exe prints the separators as \0).
function ConvertFrom-RegQuery {
  param([string[]]$Lines)
  $res = New-Object System.Collections.ArrayList
  $cur = $null
  foreach ($ln0 in @($Lines)) {
    $ln = ('' + $ln0).TrimEnd("`r", "`n")
    if ($ln.StartsWith('HKEY_LOCAL_MACHINE\', [StringComparison]::OrdinalIgnoreCase)) { $cur = @{ key = $ln.TrimEnd(); values = @{} }; [void]$res.Add($cur); continue }
    if ($null -eq $cur) { continue }
    $m = [regex]::Match($ln, '^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{4}(.*)$')
    if (-not $m.Success) { $m = [regex]::Match($ln, '^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s*$') }
    if (-not $m.Success) { continue }
    $type = $m.Groups[2].Value
    $raw = ''
    if ($m.Groups.Count -gt 3) { $raw = $m.Groups[3].Value }
    $data = $raw
    if ($type -eq 'REG_DWORD' -or $type -eq 'REG_QWORD') {
      $data = $null
      if ($raw.Trim() -match '^0x([0-9A-Fa-f]{1,16})$') { try { $data = [Convert]::ToInt64($Matches[1], 16) } catch { $data = $null } }
    } elseif ($type -eq 'REG_MULTI_SZ') {
      $data = @(($raw -split [regex]::Escape('\0')) | Where-Object { $_ -ne '' })
    }
    $cur.values[$m.Groups[1].Value.Trim().ToLower()] = @{ type = $type; data = $data }
  }
  # Callers wrap the call in @(...): a unary comma here would nest the array.
  return $res.ToArray()
}

# One value from a single-key reg query, or $null.
function Get-RegQueryValue {
  param([string]$Key, [string]$Name)
  $q = Read-RegLines $Key @('/v', $Name)
  if ($q.exit -ne 0) { return $null }
  foreach ($k in @(ConvertFrom-RegQuery $q.out)) { if ($k.values.ContainsKey($Name.ToLower())) { return $k.values[$Name.ToLower()].data } }
  return $null
}

# The script text that reads a saved event log file (runs in a bare runspace,
# all on its one thread). Never FormatDescription or Message: only the id, the
# provider, the time (UTC) and the EventData values, each cut to 260 characters.
function Get-EvtxReadScript {
  return @'
  param($Path, $XPath, $Max, $Out)
  $ErrorActionPreference = 'Stop'
  $rd = $null; $n = 0
  try {
    $q = New-Object System.Diagnostics.Eventing.Reader.EventLogQuery($Path, [System.Diagnostics.Eventing.Reader.PathType]::FilePath, $XPath)
    $q.ReverseDirection = $true
    $rd = New-Object System.Diagnostics.Eventing.Reader.EventLogReader($q)
    for ($i = 0; $i -lt $Max; $i++) {
      $e = $rd.ReadEvent()
      if ($null -eq $e) { break }
      try {
        $vals = New-Object System.Collections.ArrayList
        foreach ($p in @($e.Properties)) { $s = '' + $p.Value; if ($s.Length -gt 260) { $s = $s.Substring(0, 260) }; [void]$vals.Add($s) }
        $t = ''
        if ($null -ne $e.TimeCreated) { $t = ([DateTime]$e.TimeCreated).ToUniversalTime().ToString('s', [Globalization.CultureInfo]::InvariantCulture) + 'Z' }
        [void]$Out.records.Add(@{ id = [int]$e.Id; provider = ('' + $e.ProviderName); time = $t; data = @($vals) })
        $n++
      } finally { $e.Dispose() }
    }
    $Out.state = 'ok'
  } catch {
    $x = $_.Exception
    while ($x.InnerException) { $x = $x.InnerException }
    $tn = $x.GetType().FullName
    $h = $x.HResult -band 0xFFFF
    if ($n -gt 0) { $Out.state = 'partial' }
    elseif ($tn -match 'EventLogNotFoundException$' -or $x -is [IO.FileNotFoundException] -or $x -is [IO.DirectoryNotFoundException] -or $h -eq 2 -or $h -eq 3) { $Out.state = 'missing' }
    elseif ($x -is [UnauthorizedAccessException] -or $tn -match 'UnauthorizedAccess' -or $h -eq 5) { $Out.state = 'denied' }
    elseif ($tn -match 'PSArgumentException$|TypeLoadException$|RuntimeException$|PlatformNotSupportedException$' -or $h -eq 1722 -or $h -eq 1753 -or $h -eq 1717) { $Out.state = 'tool' }
    else { $Out.state = 'corrupt' }
  } finally { if ($rd) { try { $rd.Dispose() } catch { } } }
'@
}

# Records from a saved event log copy in the workspace, newest first.
# @{ state = ok | partial | missing | denied | corrupt | tool | timeout; records }
function Read-EvtxRecords {
  param([string]$Path, [string]$XPath, [int]$Max, [int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ state = ''; records = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList)) })
  $done = Invoke-TimeLimited (Get-EvtxReadScript) @($Path, $XPath, [int]$Max, $o) $TimeoutMs
  if (-not $done) { $script:CheckThreadLeft = $true; return @{ state = 'timeout'; records = @() } }
  $s = '' + $o.state
  if (@('ok', 'partial', 'missing', 'denied', 'corrupt', 'tool') -notcontains $s) { $s = 'tool' }
  return @{ state = $s; records = @($o.records.ToArray()) }
}

# The script text that scans the tail of a text log on the customer's disk for
# fixed markers (ordinal tests first). It hands back only the marked lines,
# each with its line number, never the whole log.
function Get-LogScanScript {
  return @'
  param($Path, $MaxBytes, $Kind, $Out)
  $fs = $null
  try {
    $fs = New-Object IO.FileStream($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    $len = [int64]$fs.Length
    $start = [int64]0
    if ($len -gt [int64]$MaxBytes) { $start = $len - [int64]$MaxBytes }
    [void]$fs.Seek($start, [IO.SeekOrigin]::Begin)
    $want = [int]($len - $start)
    $buf = New-Object byte[] $want
    $got = 0
    while ($got -lt $want) { $n = $fs.Read($buf, $got, $want - $got); if ($n -le 0) { break }; $got += $n }
    $text = [Text.Encoding]::UTF8.GetString($buf, 0, $got)
    $buf = $null
    $lines = $text -split "`r?`n"
    $text = $null
    $first = 0
    if ($start -gt 0) { $first = 1 }
    if ($Kind -eq 'cbs') { $marks = @('Total Detected Corruption', 'Total Repaired Corruption', 'STATUS_SXS_COMPONENT_STORE_CORRUPT', '0x80073712', '0x800f0831', '0x800f0830', 'Attempting to mark store corrupt', '[SR]') }
    else { $marks = @('>>>', '<<<', 'cmd:', 'oem') }
    $keep = New-Object System.Collections.ArrayList
    # s: the time of the last line before this one that starts with a time. A CBS
    # summary block ("Total Detected Corruption: N") is written with no time on
    # its own lines, so this is the only way to date it.
    $stamp = ''
    $isCbs = ($Kind -eq 'cbs')
    for ($i = $first; $i -lt $lines.Count; $i++) {
      $ln = $lines[$i]
      if ($isCbs -and $ln.Length -ge 20 -and $ln[4] -eq '-' -and $ln[10] -eq ' ' -and $ln[19] -eq ',') { $stamp = $ln.Substring(0, 19) }
      foreach ($mk in $marks) {
        if ($ln.IndexOf($mk, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
          if ($ln.Length -gt 400) { $ln = $ln.Substring(0, 400) }
          [void]$keep.Add(@{ n = $i; t = $ln; s = $stamp })
          break
        }
      }
    }
    $Out.lines = $keep.ToArray()
    $Out.total = $lines.Count - $first
    $Out.state = 'ok'
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    if ($e -is [IO.FileNotFoundException] -or $e -is [IO.DirectoryNotFoundException]) { $Out.state = 'missing' }
    elseif ($e -is [UnauthorizedAccessException]) { $Out.state = 'denied' }
    else { $Out.state = 'io' }
  } finally { if ($fs) { $fs.Dispose() } }
'@
}

# @{ state = ok | missing | denied | io | timeout; lines = @(@{ n; t }); total }
function Read-LogTail {
  param([string]$Path, [int64]$MaxBytes, [string]$Kind, [int]$TimeoutMs)
  if ($script:CheckGivenUp) { return @{ state = 'timeout'; lines = @(); total = 0 } }
  $o = [hashtable]::Synchronized(@{ state = ''; lines = @(); total = 0 })
  $done = Invoke-TimeLimited (Get-LogScanScript) @($Path, [int64]$MaxBytes, $Kind, $o) $TimeoutMs
  if (-not $done) { $script:CheckGivenUp = $true; return @{ state = 'timeout'; lines = @(); total = 0 } }
  $s = '' + $o.state
  if (@('ok', 'missing', 'denied', 'io') -notcontains $s) { $s = 'io' }
  return @{ state = $s; lines = @($o.lines); total = [int]$o.total }
}

# The last-write date (UTC, yyyy-MM-dd) of a copy in the workspace (a copy keeps
# its source's date). '' when it cannot be read.
function Get-CopyDate {
  param([string]$Path)
  try { return ([IO.File]::GetLastWriteTimeUtc($Path)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) } catch { return '' }
}

# Free bytes on the drive that holds a path (the bench PC's own), or -1.
function Get-WorkspaceFree {
  param([string]$Path)
  try { return [int64](New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Path))).AvailableFreeSpace } catch { return [int64]-1 }
}

# A kernel file's build and revision (ntoskrnl.exe), time-limited. @{ kbuild; krev } or $null.
function Get-KernelVersion {
  param([string]$Path, [int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ kbuild = 0; krev = -1; done = $false })
  $sc = @'
  param($Path, $Out)
  try { $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($Path); $Out.kbuild = [int]$v.FileBuildPart; $Out.krev = [int]$v.FilePrivatePart; $Out.done = $true } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Path, $o) $TimeoutMs
  if (-not $done) { $script:CheckGivenUp = $true; return $null }
  if (-not $o.done -or [int]$o.kbuild -le 0) { return $null }
  return @{ kbuild = [int]$o.kbuild; krev = [int]$o.krev }
}

# Version facts from one 'reg query' of a CurrentVersion key.
function ConvertFrom-VersionKey {
  param($Values)
  $v = @{ build = 0; ubr = -1; name = ''; edition = '' }
  if (-not $Values) { return $v }
  $b = $null
  if ($Values.ContainsKey('currentbuildnumber')) { $b = $Values['currentbuildnumber'].data }
  if (-not (('' + $b) -match '^\d{1,6}$') -and $Values.ContainsKey('currentbuild')) { $b = $Values['currentbuild'].data }
  if (('' + $b) -match '^\d{1,6}$') { $v.build = [int]$b }
  if ($Values.ContainsKey('ubr') -and $null -ne $Values['ubr'].data -and $Values['ubr'].data -is [long]) { $v.ubr = [int]$Values['ubr'].data }
  $n = ''
  if ($Values.ContainsKey('displayversion')) { $n = '' + $Values['displayversion'].data }
  if (-not $n -and $Values.ContainsKey('releaseid')) { $n = '' + $Values['releaseid'].data }
  if ($n -match '^[0-9A-Za-z]{2,6}$') { $v.name = $n }
  if ($Values.ContainsKey('editionid')) { $e = '' + $Values['editionid'].data; if ($e -match '^[A-Za-z0-9]{1,40}$') { $v.edition = $e } }
  return $v
}

function Get-VersionValues {
  param([string]$Key)
  $q = Read-RegLines $Key @()
  if ($q.exit -ne 0) { return $null }
  $ks = @(ConvertFrom-RegQuery $q.out)
  foreach ($k in $ks) { if ($k.key.TrimEnd('\') -ieq $Key.TrimEnd('\')) { return $k.values } }
  if ($ks.Count -gt 0) { return $ks[0].values }
  return $null
}

function Get-VersionFamily {
  param([int]$Build)
  if ($Build -ge 22000) { return 11 }
  if ($Build -ge 10240) { return 10 }
  return 0
}

# This bench PC's version facts, read the same way as the customer's.
function Get-BenchVersion {
  $v = ConvertFrom-VersionKey (Get-VersionValues 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion')
  $k = Get-KernelVersion ([IO.Path]::Combine($script:Sys32, 'ntoskrnl.exe')) 10000
  $r = [ordered]@{ family = (Get-VersionFamily $v.build); name = $v.name; build = $v.build; ubr = $v.ubr; kbuild = 0; krev = -1; arch = (Get-RunningArch) }
  if ($k) { $r.kbuild = $k.kbuild; $r.krev = $k.krev }
  return $r
}

# The customer's version facts from the loaded SOFTWARE copy and its kernel file.
function Get-OfflineVersion {
  param([string]$SwMount, [string]$L, [string]$Cs, [string]$Arch, [int]$TimeoutMs)
  $v = ConvertFrom-VersionKey (Get-VersionValues ('HKLM\' + $SwMount + '\Microsoft\Windows NT\CurrentVersion'))
  $r = [ordered]@{ family = (Get-VersionFamily $v.build); name = $v.name; build = $v.build; ubr = $v.ubr; kbuild = 0; krev = -1; arch = $Arch; edition = $v.edition; lang = '' }
  $k = Get-KernelVersion ($L + ':\Windows\System32\ntoskrnl.exe') $TimeoutMs
  if ($k) { $r.kbuild = $k.kbuild; $r.krev = $k.krev }
  if ($Cs) { $lg = Get-RegQueryValue ($Cs + '\Control\Nls\Language') 'InstallLanguage'; if (('' + $lg) -match '^[0-9A-Fa-f]{4}$') { $r.lang = ('' + $lg).ToUpper() } }
  return $r
}

# Can this bench PC's Windows repair the customer's? (plan 4.2) ok | older | behind | too-old | unknown
function Test-VersionGate {
  param($Bench, $Cust)
  if (-not $Bench -or -not $Cust) { return 'unknown' }
  $bk = [int]$Bench.kbuild; $ck = [int]$Cust.kbuild; $bb = [int]$Bench.build; $cb = [int]$Cust.build
  if ($bk -le 0 -or $ck -le 0 -or $bb -le 0 -or $cb -le 0) { return 'unknown' }
  if ($ck -lt 10240) { return 'too-old' }
  if ($bk -lt $ck) { return 'older' }
  if ($bk -eq $ck -and [int]$Bench.krev -lt [int]$Cust.krev) { return 'behind' }
  if ($bb -lt $cb) { return 'older' }
  if ($bb -eq $cb -and [int]$Bench.ubr -lt [int]$Cust.ubr) { return 'behind' }
  $same = (($bb -ge 22000) -eq ($cb -ge 22000))
  $bn = '' + $Bench.name; $cn = '' + $Cust.name
  if ($same -and $bn -match '^\d\dH[12]$' -and $cn -match '^\d\dH[12]$' -and [string]::CompareOrdinal($bn, $cn) -lt 0) { return 'older' }
  return 'ok'
}

# Restore points (saved copies of the Windows volume): Win32_ShadowCopy under a
# time limit, rows whose VolumeName is this volume. @{ state = ok | unread; n; at; reason }
function Get-ShadowCopyInfo {
  param([string]$VolPath, [int]$TimeoutMs)
  if (-not $VolPath) { return @{ state = 'unread'; n = 0; at = ''; reason = 'no-volpath' } }
  $o = [hashtable]::Synchronized(@{ done = $false; n = 0; at = '' })
  $sc = @'
  param($Vol, $Out)
  $ErrorActionPreference = 'Stop'
  try {
    $n = 0; $newest = $null
    foreach ($s in @(Get-CimInstance -ClassName Win32_ShadowCopy)) {
      if (('' + $s.VolumeName) -ine $Vol) { continue }
      $n++
      $d = $s.InstallDate
      if ($d -is [DateTime] -and ($null -eq $newest -or $d -gt $newest)) { $newest = $d }
    }
    $Out.n = $n
    if ($newest) { $Out.at = $newest.ToUniversalTime().ToString('s', [Globalization.CultureInfo]::InvariantCulture) + 'Z' }
    $Out.done = $true
  } catch { }
'@
  $done = Invoke-TimeLimited $sc @($VolPath, $o) $TimeoutMs
  if (-not $done) { $script:CheckThreadLeft = $true; return @{ state = 'unread'; n = 0; at = ''; reason = 'timeout' } }
  if (-not $o.done) { return @{ state = 'unread'; n = 0; at = ''; reason = 'tool' } }
  return @{ state = 'ok'; n = [int]$o.n; at = ('' + $o.at); reason = '' }
}

# ---- pure logic for the check (tested directly) ----

$script:IsoUtc = '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$'

function ConvertTo-CheckTime {
  param([string]$Iso)
  if (('' + $Iso) -notmatch $script:IsoUtc) { return $null }
  try { return [DateTime]::ParseExact($Iso, "yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal) } catch { return $null }
}

function ConvertTo-CheckIso {
  param($T)
  if ($null -eq $T) { return '' }
  return ([DateTime]$T).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
}

# Is a boot manager's first 4 KB (and its length) a whole PE file for this
# processor? ok | bad. Arch 'unknown' skips the processor test.
function Test-BootMgrHead {
  param([byte[]]$Bytes, [int64]$Length, [string]$Arch)
  if (-not $Bytes -or $Bytes.Length -lt 64) { return 'bad' }
  $mach = Get-PeMachineFromBytes $Bytes
  if ($mach -eq 'unknown') { return 'bad' }
  if ($Arch -and $Arch -ne 'unknown' -and $mach -ne $Arch) { return 'bad' }
  $pe = [BitConverter]::ToInt32($Bytes, 0x3C)
  if ($pe + 24 -gt $Bytes.Length) { return 'bad' }
  $ns = [BitConverter]::ToUInt16($Bytes, $pe + 6)
  $opt = [BitConverter]::ToUInt16($Bytes, $pe + 20)
  if ($ns -lt 1 -or $ns -gt 96) { return 'bad' }
  $tab = $pe + 24 + $opt
  if ($tab + 40 * $ns -gt $Bytes.Length) { return 'bad' }
  $end = [int64]0
  for ($i = 0; $i -lt $ns; $i++) {
    $o = $tab + 40 * $i
    $size = [int64][BitConverter]::ToUInt32($Bytes, $o + 16)
    $ptr = [int64][BitConverter]::ToUInt32($Bytes, $o + 20)
    if ($size -gt 0 -and $ptr + $size -gt $end) { $end = $ptr + $size }
  }
  if ($Length -lt $end) { return 'bad' }
  return 'ok'
}

# The boot menu test without a letter for the boot partition (plan 2.4 row 1).
# A loader: path is winload, device and osdevice are partition=<WinL>:. Default:
# the boot manager entry's default is one of those loaders. A loader with the
# right path whose device is in a form the parser does not know makes it 'odd'.
# A block's identifier: the English element name, or the block's first element
# when that is an identifier ({bootmgr}, {current}, a GUID).
function Get-BcdBlockId {
  param($B)
  $id = ('' + $B['identifier']).Trim()
  if (-not $id) { $f = ('' + $B['_first']).Trim(); if ($f -match '^\{[0-9A-Za-z-]{1,40}\}$') { $id = $f } }
  return $id.ToLower()
}

function Test-BcdStoreOffline {
  param($Blocks, [string]$WinL)
  $want = 'PARTITION=' + $WinL.ToUpper() + ':'
  $r = @{ loader = $false; default = $false; odd = $false; loaderId = '' }
  $known = { param($v) $u = ('' + $v).Trim().ToUpper(); return ($u -match '^PARTITION=[A-Z]:$' -or $u -eq 'UNKNOWN') }
  $good = @(); $odd = $false
  foreach ($b in @($Blocks)) {
    if (('' + $b['path']) -notmatch '(?i)\\Windows\\system32\\winload\.(efi|exe)$') { continue }
    $dev = ('' + $b['device']).Trim().ToUpper(); $osd = ('' + $b['osdevice']).Trim().ToUpper()
    # Windows recovery (and other RAM-disk entries) start from a .wim, never from this
    # Windows: they are neither this Windows' loader nor a sign of an odd store.
    if ($dev.StartsWith('RAMDISK=') -or $osd.StartsWith('RAMDISK=')) { continue }
    if ($dev -eq $want -and $osd -eq $want) { $good += $b; continue }
    if (-not (& $known $dev) -or -not (& $known $osd)) { $odd = $true }
  }
  if ($good.Count -eq 0) { $r.odd = $odd; return $r }
  $r.loader = $true
  $ids = @($good | ForEach-Object { Get-BcdBlockId $_ })
  $r.loaderId = $ids[0]
  $mgr = @($Blocks | Where-Object { (Get-BcdBlockId $_) -eq '{9dea862c-5cdd-4e70-acc1-f32b344d4795}' -or (Get-BcdBlockId $_) -eq '{bootmgr}' -or ('' + $_['path']) -match '(?i)\\EFI\\Microsoft\\Boot\\bootmgfw\.efi$' })
  if ($mgr.Count -gt 0) { $r.default = ($ids -contains ('' + $mgr[0]['default']).Trim().ToLower()) }
  return $r
}

# The verdict from row 1's facts only (plan 2.5).
# B: @{ unreadable; bootmgr; bcdFile; fallback; bcdRead; loader; default; unread }
#   bootmgr: ok | missing | bad | unread; bcdFile: ok | missing | unread;
#   fallback: ok | missing | skip | unread; bcdRead: ok | unreadable | unread;
#   loader / default: $true | $false | $null (not known); unread: reason or ''.
function Get-BootVerdict {
  param($B)
  if ($B.unreadable) { return @{ verdict = 'likely'; why = 'boot-unreadable' } }
  if ($B.bootmgr -eq 'missing') { return @{ verdict = 'likely'; why = 'boot-no-bootmgr' } }
  if ($B.bootmgr -eq 'bad') { return @{ verdict = 'likely'; why = 'boot-bad-bootmgr' } }
  if ($B.bcdFile -eq 'missing') { return @{ verdict = 'likely'; why = 'boot-no-bcd' } }
  if ($B.fallback -eq 'missing') { return @{ verdict = 'likely'; why = 'boot-no-fallback' } }
  if ($B.bcdRead -eq 'unreadable') { return @{ verdict = 'likely'; why = 'boot-bcd-unreadable' } }
  if ($B.loader -eq $false -and -not $B.unread) { return @{ verdict = 'likely'; why = 'boot-no-loader' } }
  if ($B.loader -eq $true -and $B.default -eq $false) { return @{ verdict = 'likely'; why = 'boot-no-default' } }
  $allRead = (-not $B.unread) -and $B.bootmgr -eq 'ok' -and $B.bcdFile -eq 'ok' -and ($B.fallback -eq 'ok' -or $B.fallback -eq 'skip') -and $B.bcdRead -eq 'ok' -and $B.loader -eq $true -and $B.default -eq $true
  if ($allRead) { return @{ verdict = 'unlikely'; why = 'boot-fine' } }
  return @{ verdict = 'unclear'; why = 'boot-unread' }
}

function Get-RecTime {
  param($Rec)
  return ('' + $Rec.time)
}

# Row 2 from the filtered System log records (any order) and logEnd.
function Get-StartSummary {
  param($Records, [string]$LogEnd, [string]$LastUsed)
  $r = @{ state = 'unread'; code = 'start-unread'; at = ''; stale = $false; reason = 'corrupt' }
  $recs = @(@($Records) | Where-Object { $_ -and (('' + $_.time) -match $script:IsoUtc) } | Sort-Object { '' + $_.time } -Descending)
  $kg = 'Microsoft-Windows-Kernel-General'
  $starts = @($recs | Where-Object { $_.provider -eq $kg -and [int]$_.id -eq 12 })
  if ($starts.Count -eq 0) { $starts = @($recs | Where-Object { $_.provider -eq 'EventLog' -and ([int]$_.id -eq 6005 -or [int]$_.id -eq 6009) }) }
  if ($starts.Count -eq 0) { return $r }
  $ls = '' + $starts[0].time
  $r.at = $ls
  $clean = @($recs | Where-Object { (('' + $_.time) -gt $ls) -and (($_.provider -eq $kg -and [int]$_.id -eq 13) -or ($_.provider -eq 'EventLog' -and [int]$_.id -eq 6006)) })
  if ($clean.Count -gt 0) { $r.state = 'ok'; $r.code = 'start-clean' }
  elseif ($recs[0].provider -eq 'Microsoft-Windows-Kernel-Power' -and [int]$recs[0].id -eq 42) { $r.state = 'check'; $r.code = 'start-asleep' }
  else { $r.state = 'check'; $r.code = 'start-dirty' }
  $r.reason = ''
  $le = ConvertTo-CheckTime $LogEnd
  if ($le -and ('' + $LastUsed) -match '^\d{4}-\d\d-\d\d$') {
    try {
      $lu = [DateTime]::ParseExact($LastUsed, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)
      $r.stale = ($le -lt $lu.AddDays(-2))
    } catch { }
  }
  return $r
}

# Row 3, events part: failed updates in the 14 days before logEnd with no later install.
# @{ n; at }
function Get-UpdateSummary {
  param($Records, [string]$LogEnd)
  $wu = 'Microsoft-Windows-WindowsUpdateClient'
  $recs = @(@($Records) | Where-Object { $_ -and $_.provider -eq $wu -and ([int]$_.id -eq 19 -or [int]$_.id -eq 20) -and (('' + $_.time) -match $script:IsoUtc) })
  $res = @{ n = 0; at = '' }
  if ($recs.Count -eq 0) { return $res }
  $end = ConvertTo-CheckTime $LogEnd
  if (-not $end) { $end = ConvertTo-CheckTime ((@($recs | Sort-Object { '' + $_.time } -Descending))[0].time) }
  $from = ConvertTo-CheckIso ($end.AddDays(-14)); $to = ConvertTo-CheckIso $end
  $keyOf = {
    param($x)
    foreach ($v in @($x.data)) { if (('' + $v) -match '\{?[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}?') { return $Matches[0].Trim('{', '}').ToLower() } }
    return (@($x.data) -join '|')
  }
  $fails = @{}; $installs = @{}
  foreach ($x in $recs) {
    $k = & $keyOf $x
    $t = '' + $x.time
    if ([int]$x.id -eq 20) { if (-not $fails.ContainsKey($k) -or $fails[$k] -lt $t) { $fails[$k] = $t } }
    else { if (-not $installs.ContainsKey($k) -or $installs[$k] -lt $t) { $installs[$k] = $t } }
  }
  foreach ($k in @($fails.Keys)) {
    $t = $fails[$k]
    if ($t -lt $from -or $t -gt $to) { continue }
    if ($installs.ContainsKey($k) -and $installs[$k] -gt $t) { continue }
    $res.n++
    if ($t -gt $res.at) { $res.at = $t }
  }
  return $res
}

# Row 4 (c): CBS.log marker lines -> @{ found; fixed; block; corrupt; cannot; sr; at }
# at is the record's date as written (local time, 'yyyy-MM-dd HH:mm:ss') or ''.
function ConvertFrom-CbsScan {
  param($Lines)
  $r = @{ found = 0; fixed = 0; block = $false; corrupt = $false; cannot = 0; sr = $false; at = '' }
  $all = @(@($Lines) | Where-Object { $_ })
  $bi = -1; $bn = -1
  for ($i = 0; $i -lt $all.Count; $i++) { if (('' + $all[$i].t).IndexOf('Total Detected Corruption:', [StringComparison]::OrdinalIgnoreCase) -ge 0) { $bi = $i; $bn = [int]$all[$i].n } }
  $dateOf = { param($t) if (('' + $t) -match '^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)') { return $Matches[1] }; return '' }
  if ($bi -ge 0) {
    $r.block = $true
    if (('' + $all[$bi].t) -match '(?i)Total Detected Corruption:\s*(\d{1,6})') { $r.found = [int]$Matches[1] }
    for ($j = $bi; $j -lt $all.Count; $j++) { if (('' + $all[$j].t) -match '(?i)Total Repaired Corruption:\s*(\d{1,6})') { $r.fixed = [int]$Matches[1]; break } }
    $r.at = & $dateOf $all[$bi].t
  }
  $markers = @('STATUS_SXS_COMPONENT_STORE_CORRUPT', '0x80073712', '0x800f0831', '0x800f0830', 'Attempting to mark store corrupt')
  foreach ($x in $all) {
    if ([int]$x.n -le $bn) { continue }
    foreach ($mk in $markers) { if (('' + $x.t).IndexOf($mk, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $r.corrupt = $true; break } }
  }
  $sr = @($all | Where-Object { ('' + $_.t).IndexOf('[SR]', [StringComparison]::Ordinal) -ge 0 })
  if ($sr.Count -gt 0) {
    $r.sr = $true
    $vi = -1
    foreach ($x in $sr) { if (('' + $x.t).IndexOf('[SR] Verifying', [StringComparison]::Ordinal) -ge 0) { $vi = [int]$x.n } }
    $seen = @{}
    foreach ($x in $sr) {
      if ([int]$x.n -le $vi) { continue }
      $t = '' + $x.t
      $p = $t.IndexOf('Cannot repair member file', [StringComparison]::OrdinalIgnoreCase)
      if ($p -ge 0) { $seen[$t.Substring($p)] = $true }
    }
    $r.cannot = $seen.Count
    if (-not $r.at) { $r.at = & $dateOf $sr[-1].t }
  }
  return $r
}

# Row 5: setupapi.dev.log marker lines -> driver packages removed in the 7 days
# before logEnd. BiasMin: ActiveTimeBias (UTC = local + bias) or $null.
# @{ ok (complete sections seen); n; at; hours; who; infs }
function ConvertFrom-SetupApiSections {
  param($Lines, $BiasMin, [string]$LogEnd, [bool]$LogEndOwn)
  $r = @{ ok = $false; n = 0; at = ''; hours = -1; who = ''; infs = @() }
  $secs = New-Object System.Collections.ArrayList
  $cur = $null
  foreach ($x in @(@($Lines) | Where-Object { $_ })) {
    $t = '' + $x.t
    if ($t -match '^>>>\s+\[(.+)\]\s*$') { $cur = @{ title = $Matches[1]; time = ''; cmd = ''; exit = ''; infs = @() }; [void]$secs.Add($cur); $cur.infs += @([regex]::Matches($t, '(?i)\boem\d{1,4}\.inf\b') | ForEach-Object { $_.Value.ToLower() }); continue }
    if ($null -eq $cur) { continue }
    if ($t -match '^>>>\s' -and $t.IndexOf('Section start', [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $t -match '(\d{4}/\d\d/\d\d \d\d:\d\d:\d\d)\.\d{3}') { if (-not $cur.time) { $cur.time = $Matches[1] }; continue }
    if ($t -match '^<<<\s+\[Exit status:\s*([A-Za-z_]+)') { $cur.exit = $Matches[1].ToUpper(); $cur = $null; continue }
    if (-not $cur.cmd -and $t -match '^\s*cmd:\s*(.*)$') { $cur.cmd = $Matches[1] }
    $cur.infs += @([regex]::Matches($t, '(?i)\boem\d{1,4}\.inf\b') | ForEach-Object { $_.Value.ToLower() })
  }
  $complete = @($secs | Where-Object { $_.exit -and $_.time })
  if ($complete.Count -eq 0) { return $r }
  $r.ok = $true
  $bias = 0
  if ($null -ne $BiasMin) { $bias = [int]$BiasMin }
  $removed = @()
  foreach ($s in $complete) {
    if ($s.title -notmatch '^(Delete|Uninstall) Driver Package' -or $s.exit -ne 'SUCCESS') { continue }
    try { $lt = [DateTime]::ParseExact($s.time, 'yyyy/MM/dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture) } catch { continue }
    $u = [DateTime]::SpecifyKind($lt.AddMinutes($bias), [DateTimeKind]::Utc)
    $removed += @{ utc = $u; cmd = $s.cmd; infs = $s.infs }
  }
  if ($removed.Count -eq 0) { return $r }
  $end = ConvertTo-CheckTime $LogEnd
  if (-not $end) { $end = (@($removed | Sort-Object { $_.utc } -Descending))[0].utc }
  $in = @($removed | Where-Object { $_.utc -le $end -and $_.utc -ge $end.AddDays(-7) })
  if ($in.Count -eq 0) { return $r }
  $r.n = $in.Count
  $newest = (@($in | Sort-Object { $_.utc } -Descending))[0].utc
  $r.at = ConvertTo-CheckIso $newest
  if ($null -ne $BiasMin -and $LogEndOwn -and (ConvertTo-CheckTime $LogEnd)) {
    $h = [int][math]::Floor(($end - $newest).TotalHours)
    if ($h -ge 0 -and $h -le 168) { $r.hours = $h }
  }
  $whos = @($in | ForEach-Object {
    $c = ('' + $_.cmd).ToLower()
    if ($c -match 'pnpclean|cleanmgr') { 'cleanup' } elseif ($c -match 'tiworker|dism|wuauclt') { 'update' } else { 'manual' }
  } | Select-Object -Unique)
  if ($whos.Count -eq 1) { $r.who = $whos[0] }
  $r.infs = @($in | ForEach-Object { $_.infs } | Select-Object -Unique)
  return $r
}

# A driver's ImagePath (registry data, never executed) as a full path on the
# customer's Windows letter L, or '' when it is in a form that is not allowed.
function Resolve-OfflineImagePath {
  param([string]$ImagePath, [string]$Name, [string]$L)
  if ($L -notmatch '^[C-WYZ]$') { return '' }
  $ip = ('' + $ImagePath).Trim().Trim('"').Trim()
  $base = $L.ToUpper() + ':\'
  $full = ''
  if (-not $ip) {
    if (('' + $Name) -notmatch '^[A-Za-z0-9._ -]{1,64}$') { return '' }
    $full = $base + 'Windows\System32\drivers\' + $Name + '.sys'
  } elseif ($ip -match '^(?i)\\SystemRoot\\(.+)$') { $full = $base + 'Windows\' + $Matches[1] }
  elseif ($ip -match '^(?i)%SystemRoot%\\(.+)$') { $full = $base + 'Windows\' + $Matches[1] }
  elseif ($ip -match '^(?i)System32\\(.+)$') { $full = $base + 'Windows\System32\' + $Matches[1] }
  elseif ($ip -match '^\\\?\?\\[A-Za-z]:\\(.+)$') { $full = $base + $Matches[1] }
  else { return '' }
  if ($full.Contains('..') -or $full.Contains('\\') -or $full.Contains('\.\') -or $full.EndsWith('\')) { return '' }
  if ($full -match '[^A-Za-z0-9 ._\-\\:()]') { return '' }
  if ($full.LastIndexOf(':') -ne 1) { return '' }
  if ([IO.Path]::DirectorySeparatorChar -eq '\') {
    try { $full = [IO.Path]::GetFullPath($full) } catch { return '' }
  }
  if (-not $full.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)) { return '' }
  return $full
}

function Get-CheckFileName {
  param([string]$Path)
  $n = ('' + $Path).TrimEnd('\')
  if ($n.Contains('\')) { $n = ($n -split '\\')[-1] }
  if ($n -match '^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$') { return $n }
  return ''
}

# The start-up driver services from the six Services queries.
# Svc: name -> @{ start; type; image; owners; errorControl }
function Get-StartupDrivers {
  param($Svc)
  $out = @()
  foreach ($n in @($Svc.Keys | Sort-Object)) {
    $s = $Svc[$n]
    if ($null -eq $s.type -or $null -eq $s.start) { continue }
    if ((([int64]$s.type) -band 3) -eq 0) { continue }
    if ([int64]$s.start -ne 0 -and [int64]$s.start -ne 1) { continue }
    $out += $n
  }
  return @($out)
}

# Row 6 (plan 2.4). Svc as above; Classes: @(@{ class; filters = @(names) });
# Files: path -> ok | missing | empty | io | timeout. Returns the row's fields.
function Get-StartupDriverFindings {
  param($Svc, $Classes, $Files, [string]$L)
  $r = @{ state = 'ok'; code = 'drivers-ok'; n = 0; n2 = 0; total = 0; names = @(); reason = '' }
  $startup = @(Get-StartupDrivers $Svc)
  $r.total = $startup.Count
  $pathOf = @{}
  foreach ($n in @($Svc.Keys)) { $pathOf[$n] = Resolve-OfflineImagePath $Svc[$n].image $n $L }
  $fileState = { param($p) if (-not $p) { return 'io' }; $s = '' + $Files[$p]; if (-not $s) { return 'io' }; return $s }
  $hard = @(); $late = @(); $orph = @(); $tested = 0; $readErr = $false
  foreach ($n in $startup) {
    $p = $pathOf[$n]
    $fs = & $fileState $p
    if ($fs -eq 'timeout') { $r.state = 'unread'; $r.code = 'drivers-unread'; $r.reason = 'timeout'; $r.total = $startup.Count; return $r }
    $infs = @(@($Svc[$n].owners) | Where-Object { ('' + $_) -match '^(?i)oem\d{1,4}\.inf$' } | ForEach-Object { ('' + $_).ToLower() })
    $inf = ''
    if ($infs.Count -gt 0) { $inf = $infs[0] }
    $item = @{ file = $(if ($p) { Get-CheckFileName $p } else { Get-CheckFileName ($n + '.sys') }); inf = $inf }
    if ($fs -eq 'ok') { $tested++ }
    # A path that resolved but could not be read: never counted as present.
    if ($p -and $fs -ne 'ok' -and $fs -ne 'missing' -and $fs -ne 'empty') { $readErr = $true }
    if ($fs -eq 'missing' -or $fs -eq 'empty') {
      $tested++
      $ec = $Svc[$n].errorControl
      if ($null -ne $ec -and ([int64]$ec -eq 2 -or [int64]$ec -eq 3)) { $hard += $item } else { $late += $item }
      continue
    }
    if ($inf) {
      $ip = $L.ToUpper() + ':\Windows\INF\' + $inf
      $is = & $fileState $ip
      if ($is -eq 'missing' -or $is -eq 'empty') { $orph += $item }
    }
  }
  $fBad = @(); $fCheck = @()
  $diskClasses = @('diskdrive', 'volume', 'scsiadapter', 'hdc', 'system')
  foreach ($c in @($Classes)) {
    foreach ($f in @($c.filters)) {
      $fn = ('' + $f).Trim()
      if (-not $fn) { continue }
      $miss = $false
      if (-not $Svc.ContainsKey($fn)) { $miss = $true }
      else {
        $fs = & $fileState $pathOf[$fn]
        if ($fs -eq 'timeout') { $r.state = 'unread'; $r.code = 'drivers-unread'; $r.reason = 'timeout'; return $r }
        if ($fs -eq 'missing' -or $fs -eq 'empty') { $miss = $true }
        elseif ($pathOf[$fn] -and $fs -ne 'ok') { $readErr = $true }
      }
      if (-not $miss) { continue }
      $item = @{ file = (Get-CheckFileName ($fn + '.sys')); inf = '' }
      if ($pathOf.ContainsKey($fn) -and $pathOf[$fn]) { $item.file = Get-CheckFileName $pathOf[$fn] }
      if ($diskClasses -contains ('' + $c.class).ToLower()) { $fBad += $item } else { $fCheck += $item }
    }
  }
  if ($startup.Count -gt 0 -and $tested -eq 0) { $r.state = 'unread'; $r.code = 'drivers-unread'; $r.reason = 'io'; return $r }
  # total is how many were checked (plan 2.4 row 6), not how many there are.
  $r.total = $tested
  $pick = $null
  if ($hard.Count -gt 0) { $r.state = 'problem'; $r.code = 'drivers-missing'; $r.n = $hard.Count; $r.n2 = $orph.Count; $pick = $hard }
  elseif ($fBad.Count -gt 0) { $r.state = 'problem'; $r.code = 'drivers-filter'; $r.n = $fBad.Count; $pick = $fBad }
  elseif ($late.Count -gt 0) { $r.state = 'check'; $r.code = 'drivers-missing-late'; $r.n = $late.Count; $r.n2 = $orph.Count; $pick = $late }
  elseif ($fCheck.Count -gt 0) { $r.state = 'check'; $r.code = 'drivers-filter'; $r.n = $fCheck.Count; $pick = $fCheck }
  elseif ($orph.Count -gt 0) { $r.state = 'check'; $r.code = 'drivers-orphan'; $r.n = $orph.Count; $pick = $orph }
  if ($pick) { $r.names = @($pick | Select-Object -First 5 | ForEach-Object { [ordered]@{ file = $_.file; inf = $_.inf } }) }
  # "All files present" is only said when every file that could be named was read.
  elseif ($readErr) { $r.state = 'unread'; $r.code = 'drivers-unread'; $r.reason = 'io'; $r.total = 0 }
  return $r
}

# Row 7: Code Integrity records -> @{ n; at; names }
function Get-BlockedSummary {
  param($Records, [string]$LogEnd)
  $ids = @(3001, 3002, 3004, 3010, 3023, 3026, 3032, 3033, 3036, 3077)
  $recs = @(@($Records) | Where-Object { $_ -and $_.provider -eq 'Microsoft-Windows-CodeIntegrity' -and ($ids -contains [int]$_.id) -and (('' + $_.time) -match $script:IsoUtc) })
  $res = @{ n = 0; at = ''; names = @() }
  if ($recs.Count -eq 0) { return $res }
  $end = ConvertTo-CheckTime $LogEnd
  if (-not $end) { $end = ConvertTo-CheckTime ((@($recs | Sort-Object { '' + $_.time } -Descending))[0].time) }
  $from = ConvertTo-CheckIso ($end.AddDays(-30)); $to = ConvertTo-CheckIso $end
  $seen = @{}; $order = @()
  foreach ($x in @($recs | Sort-Object { '' + $_.time } -Descending)) {
    $t = '' + $x.time
    if ($t -lt $from -or $t -gt $to) { continue }
    $name = ''
    foreach ($v in @($x.data)) { $s = '' + $v; if ($s.Contains('\') -and $s -match '(?i)\.sys$') { $name = ($s -split '\\')[-1].ToLower(); break } }
    if (-not $name) { continue }
    if (-not $seen.ContainsKey($name)) { $seen[$name] = $t; $order += $name }
    if ($t -gt $res.at) { $res.at = $t }
  }
  $res.n = $order.Count
  $res.names = @($order | Select-Object -First 5 | ForEach-Object { $nm = ''; if ($_ -match '^[A-Za-z0-9._ -]{1,64}$') { $nm = $_ }; [ordered]@{ file = $nm; inf = '' } })
  return $res
}

function New-CheckRow {
  param([string]$Id)
  $r = [ordered]@{ id = $Id; state = 'unread'; code = ($Id + '-unread'); reason = 'stopped' }
  switch ($Id) {
    'boot' { $r.leads = @() }
    'start' { $r.at = ''; $r.stale = $false }
    'updates' { $r.n = 0; $r.at = '' }
    'files' { $r.n = 0; $r.found = 0; $r.fixed = 0; $r.at = '' }
    'packages' { $r.n = 0; $r.hours = -1; $r.at = ''; $r.who = '' }
    'drivers' { $r.n = 0; $r.n2 = 0; $r.total = 0; $r.names = @() }
    'blocked' { $r.n = 0; $r.at = ''; $r.names = @() }
    'restore' { $r.n = 0; $r.at = '' }
  }
  return $r
}

function Set-RowUnread {
  param($Row, [string]$Reason)
  $Row.state = 'unread'; $Row.code = $Row.id + '-unread'; $Row.reason = $Reason
}

# Local time text ('yyyy-MM-dd HH:mm:ss') with ActiveTimeBias -> ISO UTC, or ''.
function ConvertFrom-LocalStamp {
  param([string]$Text, $BiasMin)
  if (('' + $Text) -notmatch '^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$') { return '' }
  try {
    $t = [DateTime]::ParseExact($Text, 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
    if ($null -ne $BiasMin) { $t = $t.AddMinutes([int]$BiasMin) }
    return ConvertTo-CheckIso ([DateTime]::SpecifyKind($t, [DateTimeKind]::Utc))
  } catch { return '' }
}

function Read-ServicesTable {
  param([string]$Cs)
  $svc = @{}
  $re = '^HKEY_LOCAL_MACHINE\\' + [regex]::Escape($Cs.Substring(5)) + '\\Services\\([^\\]+)$'
  foreach ($v in @('Start', 'Type', 'ImagePath', 'Owners', 'Group', 'ErrorControl')) {
    $q = Read-RegLines ($Cs + '\Services') @('/s', '/v', $v)
    if ($q.exit -eq 1) { continue }
    if ($q.exit -ne 0) { return $null }
    foreach ($k in @(ConvertFrom-RegQuery $q.out)) {
      $m = [regex]::Match($k.key, $re, 'IgnoreCase')
      if (-not $m.Success) { continue }
      $n = $m.Groups[1].Value
      if (-not $svc.ContainsKey($n)) { $svc[$n] = @{ start = $null; type = $null; image = ''; owners = @(); group = ''; errorControl = $null } }
      $lv = $v.ToLower()
      if (-not $k.values.ContainsKey($lv)) { continue }
      $d = $k.values[$lv].data
      switch ($lv) {
        'start' { $svc[$n].start = $d }
        'type' { $svc[$n].type = $d }
        'imagepath' { $svc[$n].image = '' + $d }
        'owners' { $svc[$n].owners = @($d) }
        'group' { $svc[$n].group = '' + $d }
        'errorcontrol' { $svc[$n].errorControl = $d }
      }
    }
  }
  return $svc
}

function Read-ClassFilters {
  param([string]$Cs)
  $by = @{}
  $re = '^HKEY_LOCAL_MACHINE\\' + [regex]::Escape($Cs.Substring(5)) + '\\Control\\Class\\(\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\})$'
  foreach ($v in @('UpperFilters', 'LowerFilters', 'Class')) {
    $q = Read-RegLines ($Cs + '\Control\Class') @('/s', '/v', $v)
    if ($q.exit -eq 1) { continue }
    if ($q.exit -ne 0) { return $null }
    foreach ($k in @(ConvertFrom-RegQuery $q.out)) {
      $m = [regex]::Match($k.key, $re, 'IgnoreCase')
      if (-not $m.Success) { continue }
      $g = $m.Groups[1].Value.ToLower()
      if (-not $by.ContainsKey($g)) { $by[$g] = @{ class = ''; filters = @() } }
      $lv = $v.ToLower()
      if (-not $k.values.ContainsKey($lv)) { continue }
      if ($lv -eq 'class') { $by[$g].class = '' + $k.values[$lv].data }
      else { $by[$g].filters += @($k.values[$lv].data) }
    }
  }
  return @($by.Values)
}

# ---- the check itself ----

function Invoke-Check {
  param($P)
  $ctx = $script:Ctx
  $t0 = [DateTime]::UtcNow
  $script:CheckDeadline = $t0.AddSeconds($script:CheckSoftSec)
  $refuse = { param($c) return [ordered]@{ ok = $false; code = $c } }
  $rows = [ordered]@{}
  foreach ($id in $script:CheckRowIds) { $rows[$id] = New-CheckRow $id }
  $res = [ordered]@{ ok = $true; code = ''; mode = 'bench'; verdict = 'unclear'; why = 'boot-unread'; also = $false; rows = @(); versions = [ordered]@{ bench = $null; customer = $null }; gate = 'unknown'; pendingXml = $false; logEnd = ''; limited = @(); stopped = $false; left = $false; ms = 0 }
  $ws = ''; $mounted = @(); $limited = New-Object System.Collections.ArrayList
  $started = $false
  try {
    # ---- gates: nothing has been read from the customer's disk yet ----
    if (-not $ctx.admin) { return (& $refuse 'not-admin') }
    if ($ctx.mode -ne 'bench') { return (& $refuse 'check-bench-only') }
    $inv = Get-Inventory
    if ($inv.code) { return (& $refuse $inv.code) }
    $m = Test-TargetMatch $P $inv $ctx
    if (-not $m.ok) { return (& $refuse $m.code) }
    $bl = Get-BitLockerStates
    if ($bl -and $bl.ContainsKey($P.WinLetter) -and $bl[$P.WinLetter] -eq 'locked') { return (& $refuse 'bitlocker-locked') }
    $bc = Test-BackupLocation $BackupRoot $ctx $inv $m.disk (Get-DriveTypeOf $BackupRoot)
    if ($bc) { return (& $refuse $bc) }
    # Leftovers from a killed run first (their names are fixed), then a fresh workspace.
    [void](Invoke-CheckTidy)
    # A mount name still in use (it would not unload) makes reg load fail on this
    # PC, which must not read as damage on the customer's disk: refuse instead.
    foreach ($h in $script:CheckMounts) { if ((Read-RegLines ('HKLM\' + $h) @()).exit -eq 0) { return (& $refuse 'check-left-over') } }
    $ws = New-CheckWorkspace
    if (-not $ws) { return (& $refuse 'check-no-temp') }
    $wl = ''
    if ($ws -match '^([A-Za-z]):\\') { $wl = $Matches[1].ToUpper() }
    $onTarget = $false
    foreach ($pt in @($m.disk.parts)) { if ($wl -and ('' + $pt.letter).ToUpper() -eq $wl) { $onTarget = $true } }
    if (-not $wl -or $onTarget -or $wl -eq $P.WinLetter) { [void](Remove-CheckWorkspace $ws); $ws = ''; return (& $refuse 'check-no-temp') }
    $free = Get-WorkspaceFree $ws
    if ($free -ge 0 -and $free -lt $script:CheckMinFree) { [void](Remove-CheckWorkspace $ws); $ws = ''; return (& $refuse 'check-no-space') }
    $started = $true

    $L = $P.WinLetter
    $W = $L + ':\Windows\'
    $uefi = ($P.Firmware -eq 'UEFI')
    $B = ''
    if ($P.SameAsWin -eq '1') { $B = $L + ':\' } elseif (('' + $m.esp.volPath) -match '^\\\\\?\\Volume\{[0-9A-Fa-f-]{36}\}\\$') { $B = '' + $m.esp.volPath }
    $j = { param($n) return [IO.Path]::Combine($ws, $n) }
    # Is it time to stop? 'cancelled', 'timeout' or ''.
    $halt = {
      if (Test-CancelRequested) { return 'cancelled' }
      if ($script:CheckGivenUp -or [DateTime]::UtcNow -gt $script:CheckDeadline) { return 'timeout' }
      return ''
    }
    $haltAt = ''
    $endRows = {
      param([string[]]$Ids, [string]$Why)
      foreach ($id in $Ids) {
        if ($Why -eq 'cancelled') { Set-RowUnread $rows[$id] 'stopped' }
        else { Set-RowUnread $rows[$id] 'timeout'; if (-not $limited.Contains($id)) { [void]$limited.Add($id) } }
      }
    }
    $arch = 'unknown'
    $bootFacts = @{ unreadable = $false; bootmgr = 'unread'; bcdFile = 'unread'; fallback = 'unread'; bcdRead = 'unread'; loader = $null; default = $null; unread = 'stopped' }

    # ---- step 1: boot files ----
    $h = & $halt
    if ($h) { $haltAt = $h; & $endRows $script:CheckRowIds $h }
    else {
      Write-Step 'boot' 'Reading the boot files'
      $row = $rows['boot']
      $until = [DateTime]::UtcNow.AddSeconds(15)
      try {
        $kh = Read-FileHead ($W + 'System32\ntoskrnl.exe') 4096 (Get-CheckBudget $until 5000)
        if ($kh.state -eq 'ok') { $arch = Get-PeMachineFromBytes $kh.bytes }
        if (-not $B) { Set-RowUnread $row 'no-volpath'; $bootFacts.unread = 'no-volpath' }
        else {
          $bf = [ordered]@{}
          if ($uefi) {
            $bf.bootmgr = $B + 'EFI\Microsoft\Boot\bootmgfw.efi'; $bf.bcd = $B + 'EFI\Microsoft\Boot\BCD'
            $fb = @{ x64 = 'bootx64.efi'; arm64 = 'bootaa64.efi'; x86 = 'bootia32.efi' }
            if ($fb.ContainsKey($arch)) { $bf.fallback = $B + 'EFI\Boot\' + $fb[$arch] }
          } else { $bf.bootmgr = $B + 'bootmgr'; $bf.bcd = $B + 'Boot\BCD' }
          $ft = Test-FilesForCheck @($bf.Values) (Get-CheckBudget $until 10000)
          $fstate = { param($k) if (-not $bf.Contains($k)) { return 'skip' }; $s = '' + $ft[$bf[$k]]; if ($s -eq 'empty') { return 'missing' }; return $s }
          $sm = & $fstate 'bootmgr'; $sb = & $fstate 'bcd'; $sf = & $fstate 'fallback'
          # The partition itself: FAT on UEFI; NTFS or FAT on BIOS. An empty file
          # system name with readable boot files is not 'unreadable'.
          $fsName = ('' + $m.esp.fs).Trim().ToUpper()
          $readable = ($sm -eq 'ok' -or $sb -eq 'ok' -or $sf -eq 'ok')
          if ($P.SameAsWin -ne '1') {
            if ($uefi) { $es = Get-EspStatus $fsName; if ($es -eq 'not-fat' -or ($es -eq 'raw' -and -not $readable)) { $bootFacts.unreadable = $true } }
            elseif (-not ($fsName -eq 'NTFS' -or (Get-EspStatus $fsName) -eq 'ok') -and -not $readable) { $bootFacts.unreadable = $true }
          }
          $why = ''
          foreach ($s in @($sm, $sb, $sf)) { if (@('io', 'timeout', 'denied') -contains $s -and -not $why) { $why = $s } }
          $bootFacts.bootmgr = $(if ($sm -eq 'ok' -or $sm -eq 'missing') { $sm } else { 'unread' })
          $bootFacts.bcdFile = $(if ($sb -eq 'ok' -or $sb -eq 'missing') { $sb } else { 'unread' })
          $bootFacts.fallback = $(if ($sf -eq 'ok' -or $sf -eq 'missing' -or $sf -eq 'skip') { $sf } else { 'unread' })
          $bootFacts.unread = $why
          if ($uefi -and $sm -eq 'ok') {
            $hd = Read-FileHead $bf.bootmgr 4096 (Get-CheckBudget $until 5000)
            if ($hd.state -eq 'ok') { if ((Test-BootMgrHead $hd.bytes $hd.length $arch) -eq 'bad') { $bootFacts.bootmgr = 'bad' } }
            else { $bootFacts.bootmgr = 'unread'; if (-not $bootFacts.unread) { $bootFacts.unread = $(if ($hd.state -eq 'missing') { 'io' } else { $hd.state }) } }
          }
          if ($sb -eq 'ok') {
            $copy = & $j 'BCD'
            $cs0 = Copy-ForCheck $bf.bcd $copy (Get-CheckBudget $until 10000)
            if ($cs0 -eq 'ok') {
              foreach ($lg in @('BCD.LOG', 'BCD.LOG1', 'BCD.LOG2')) { if (-not $script:CheckGivenUp) { [void](Copy-ForCheck ($bf.bcd.Substring(0, $bf.bcd.Length - 3) + $lg) (& $j $lg) (Get-CheckBudget $until 5000)) } }
              $be = Invoke-Native 'bcdedit.exe' @('/store', $copy, '/enum', 'all', '/v')
              if ($be.missing) { $bootFacts.unread = 'tool' }
              elseif ($be.exit -ne 0) { $bootFacts.bcdRead = 'unreadable' }
              else {
                $blocks = ConvertFrom-BcdeditEnum $be.out
                if (@($blocks).Count -eq 0) { $bootFacts.bcdRead = 'unreadable' }
                else {
                  $bootFacts.bcdRead = 'ok'
                  $bt = Test-BcdStoreOffline $blocks $L
                  if ($bt.odd) { $bootFacts.unread = 'odd' }
                  else {
                    $bootFacts.loader = [bool]$bt.loader
                    if ($bt.loader) { $bootFacts.default = [bool]$bt.default }
                  }
                  $leads = @()
                  if ($bt.loader -and (Test-RecoveryLink $blocks $bt.loaderId) -eq 'recovery-not-linked') { $leads += 'recovery-off' }
                  if ($uefi -and $P.SameAsWin -ne '1') {
                    $ol = Test-OtherLoaderForCheck $B (Get-CheckBudget $until 5000)
                    if ($ol -eq $true) { $leads += 'other-loader' }
                    if ([int64]$m.esp.free -ge 0 -and [int64]$m.esp.free -lt 33554432) { $leads += 'esp-full' }
                  }
                  if ($m.disk.style -eq 'MBR') { $leads += 'mbr-code' }
                  $row.leads = @($leads)
                }
              }
            } elseif ($cs0 -eq 'missing') { $bootFacts.bcdFile = 'missing' }
            elseif (-not $bootFacts.unread) { $bootFacts.unread = $cs0 }
          }
        }
      } catch { if (-not $bootFacts.unread) { $bootFacts.unread = 'io' } }
      if ($script:CheckGivenUp -and -not $bootFacts.unread -and $bootFacts.bcdRead -ne 'ok') { $bootFacts.unread = 'timeout' }
      $v = Get-BootVerdict $bootFacts
      $res.verdict = $v.verdict; $res.why = $v.why
      if ($v.verdict -eq 'likely') { $row.state = 'problem'; $row.code = $v.why; $row.reason = '' }
      elseif ($v.verdict -eq 'unlikely') {
        $row.reason = ''
        $real = @(@($row.leads) | Where-Object { $_ -ne 'mbr-code' })
        if ($real.Count -gt 0) { $row.state = 'check'; $row.code = 'boot-ok-leads' } else { $row.state = 'ok'; $row.code = 'boot-ok' }
      } else {
        $rsn = '' + $bootFacts.unread
        if (@('missing', 'denied', 'io', 'timeout', 'corrupt', 'stopped', 'tool', 'no-hive', 'no-volpath', 'odd') -notcontains $rsn) { $rsn = 'io' }
        Set-RowUnread $row $rsn
        if ($rsn -eq 'timeout' -and -not $limited.Contains('boot')) { [void]$limited.Add('boot') }
      }
    }

    # ---- step 2: last start (System.evtx copy) ----
    $evt = $null; $evtState = 'unread'; $logEndOwn = $false; $logEnd = ''
    if (-not $haltAt) { $h = & $halt; if ($h) { $haltAt = $h; & $endRows @($script:CheckRowIds | Select-Object -Skip 1) $h } }
    if (-not $haltAt) {
      Write-Step 'start' 'Reading the last start and shutdown'
      $row = $rows['start']
      try {
        $copy = & $j 'System.evtx'
        $cs1 = Copy-ForCheck ($W + 'System32\winevt\Logs\System.evtx') $copy 30000
        if ($cs1 -ne 'ok') { Set-RowUnread $row $cs1; $evtState = $cs1; if ($cs1 -eq 'timeout') { [void]$limited.Add('start') } }
        else {
          $one = Read-EvtxRecords $copy '*' 1 10000
          if (($one.state -eq 'ok' -or $one.state -eq 'partial') -and @($one.records).Count -gt 0 -and (('' + $one.records[0].time) -match $script:IsoUtc)) { $logEnd = '' + $one.records[0].time; $logEndOwn = $true }
          $xp = '*[System[(EventID=12 or EventID=13 or EventID=19 or EventID=20 or EventID=41 or EventID=42 or EventID=6005 or EventID=6006 or EventID=6008 or EventID=6009)]]'
          $evt = Read-EvtxRecords $copy $xp 4000 20000
          if ($evt.state -eq 'ok' -or $evt.state -eq 'partial') {
            $evtState = 'ok'
            if ($evt.state -eq 'partial') { [void]$limited.Add('start') }
            if (-not $logEnd) {
              $nw = @(@($evt.records) | Where-Object { ('' + $_.time) -match $script:IsoUtc } | Sort-Object { '' + $_.time } -Descending)
              if ($nw.Count -gt 0) { $logEnd = '' + $nw[0].time }
            }
            $ss = Get-StartSummary $evt.records $logEnd ''
            $row.state = $ss.state; $row.code = $ss.code; $row.at = $ss.at; $row.reason = $ss.reason
          } else {
            $evtState = $evt.state
            $rs = $evt.state
            if ($rs -eq 'partial') { $rs = 'corrupt' }
            Set-RowUnread $row $rs
            if ($rs -eq 'timeout') { [void]$limited.Add('start') }
          }
        }
      } catch { Set-RowUnread $row 'io' }
      $res.logEnd = $logEnd
    }

    # ---- step 3: updates; the hive copies are made and loaded here ----
    $sysOk = $false; $swOk = $false; $hiveFault = $false; $hiveUnread = ''; $cs = ''; $bias = $null; $swDate = ''
    if (-not $haltAt) { $h = & $halt; if ($h) { $haltAt = $h; & $endRows @($script:CheckRowIds | Select-Object -Skip 2) $h } }
    if (-not $haltAt) {
      Write-Step 'updates' 'Reading Windows updates'
      $row = $rows['updates']
      try {
        $cfg = $W + 'System32\config\'
        foreach ($hv in @(@{ name = 'SYSTEM'; mount = 'TMWC_SYS'; ms = 30000 }, @{ name = 'SOFTWARE'; mount = 'TMWC_SW'; ms = 60000 })) {
          if ($script:CheckGivenUp) { if (-not $hiveUnread) { $hiveUnread = 'timeout' }; continue }
          $until = [DateTime]::UtcNow.AddMilliseconds($hv.ms)
          $dst = & $j $hv.name
          $c = Copy-ForCheck ($cfg + $hv.name) $dst (Get-CheckBudget $until 0)
          if ($c -eq 'missing') { $hiveFault = $true; continue }
          if ($c -ne 'ok') { if (-not $hiveUnread) { $hiveUnread = $c }; continue }
          foreach ($lg in @('.LOG1', '.LOG2')) { if (-not $script:CheckGivenUp) { [void](Copy-ForCheck ($cfg + $hv.name + $lg) ($dst + $lg) (Get-CheckBudget $until 0)) } }
          if ($script:CheckGivenUp) { if (-not $hiveUnread) { $hiveUnread = 'timeout' }; continue }
          if ((Get-CopyLength $dst) -le 0) { $hiveFault = $true; continue }
          if ($hv.name -eq 'SOFTWARE') { $swDate = Get-CopyDate $dst }
          if (Mount-CheckHive $hv.mount $dst) {
            $mounted += $hv.mount
            if ($hv.mount -eq 'TMWC_SYS') { $sysOk = $true } else { $swOk = $true }
          } else { $hiveFault = $true }
        }
        if ($sysOk) {
          $sel = Get-RegQueryValue 'HKLM\TMWC_SYS\Select' 'Default'
          if ($null -ne $sel -and $sel -is [long] -and $sel -ge 1 -and $sel -le 9) {
            $cs = 'HKLM\TMWC_SYS\ControlSet00' + $sel
            $bv = Get-RegQueryValue ($cs + '\Control\TimeZoneInformation') 'ActiveTimeBias'
            if ($null -ne $bv -and $bv -is [long]) { if ($bv -gt 2147483647) { $bv = $bv - 4294967296 }; if ($bv -ge -1440 -and $bv -le 1440) { $bias = [int]$bv } }
          } else { $hiveFault = $true; $sysOk = $false }
        }
        $pending = $false; $pendUnread = $false
        $px = $W + 'WinSxS\pending.xml'
        $pt = Test-FilesForCheck @($px) 5000
        if ($pt[$px] -eq 'ok' -or $pt[$px] -eq 'empty') { $pending = $true; $res.pendingXml = $true }
        elseif ($pt[$px] -ne 'missing') { $pendUnread = $true }
        if ($swOk) {
          $cbsKey = 'HKLM\TMWC_SW\Microsoft\Windows\CurrentVersion\Component Based Servicing\'
          foreach ($k in @('RebootPending', 'PackagesPending')) { if ((Read-RegLines ($cbsKey + $k) @()).exit -eq 0) { $pending = $true } }
        }
        $fails = @{ n = 0; at = '' }
        if ($evtState -eq 'ok' -and $evt) { $fails = Get-UpdateSummary $evt.records $logEnd }
        # Decided on what was read (plan 2.4 row 3), but "none found" needs the
        # failed-update history: with that log unread, nothing found is unread.
        if ($evtState -ne 'ok' -and -not $pending) {
          $rs = $evtState
          if (@('missing', 'denied', 'io', 'timeout', 'corrupt', 'tool') -notcontains $rs) { $rs = 'io' }
          Set-RowUnread $row $rs
        } else {
          $row.reason = ''; $row.n = [int]$fails.n; $row.at = '' + $fails.at
          if ($fails.n -gt 0 -and $pending) { $row.state = 'check'; $row.code = 'updates-failed-pending' }
          elseif ($fails.n -gt 0) { $row.state = 'check'; $row.code = 'updates-failed' }
          elseif ($pending) { $row.state = 'check'; $row.code = 'updates-pending' }
          else { $row.state = 'ok'; $row.code = 'updates-none' }
        }
      } catch { Set-RowUnread $row 'io' }
      # The start row's "used after this date" line needs SOFTWARE's date.
      if ($rows['start'].state -ne 'unread' -and $logEnd -and $swDate) {
        $st2 = Get-StartSummary $evt.records $logEnd $swDate
        $rows['start'].stale = [bool]$st2.stale
      }
    }

    # ---- step 4: Windows files ----
    if (-not $haltAt) { $h = & $halt; if ($h) { $haltAt = $h; & $endRows @($script:CheckRowIds | Select-Object -Skip 3) $h } }
    if (-not $haltAt) {
      Write-Step 'files' 'Reading Windows'' own repair log'
      $row = $rows['files']
      try {
        $crit = @('ntoskrnl.exe', 'hal.dll', 'ci.dll', 'ntdll.dll', 'smss.exe', 'csrss.exe', 'wininit.exe', 'services.exe', 'lsass.exe', 'winlogon.exe')
        if ($uefi) { $crit += 'winload.efi' } else { $crit += 'winload.exe' }
        $paths = @($crit | ForEach-Object { $W + 'System32\' + $_ })
        $ct = Test-FilesForCheck $paths 10000
        $missN = 0; $critUnread = ''
        foreach ($p in $paths) { $s = '' + $ct[$p]; if ($s -eq 'missing' -or $s -eq 'empty') { $missN++ } elseif ($s -ne 'ok' -and -not $critUnread) { $critUnread = $s } }
        if ($critUnread) { $missN = 0; if ($critUnread -eq 'timeout') { [void]$limited.Add('files') } }
        $cbs = Read-LogTail ($W + 'Logs\CBS\CBS.log') 33554432 'cbs' 30000
        $cb = $null
        if ($cbs.state -eq 'ok') { $cb = ConvertFrom-CbsScan $cbs.lines }
        elseif ($cbs.state -eq 'timeout' -and -not $limited.Contains('files')) { [void]$limited.Add('files') }
        $row.reason = ''
        if ($hiveFault) { $row.state = 'problem'; $row.code = 'files-hive' }
        elseif ($missN -gt 0) { $row.state = 'problem'; $row.code = 'files-missing'; $row.n = $missN }
        elseif ($cb) {
          $row.found = [int]$cb.found; $row.fixed = [int]$cb.fixed
          $row.at = ConvertFrom-LocalStamp $cb.at $bias
          if ($cb.found -gt $cb.fixed -or $cb.corrupt -or $cb.cannot -gt 0) { $row.state = 'problem'; $row.code = 'files-damaged' }
          elseif ($cb.found -gt 0) { $row.state = 'check'; $row.code = 'files-repaired' }
          elseif ($cb.block -or $cb.sr) { $row.state = 'ok'; $row.code = 'files-clean' }
          else { $row.state = 'ok'; $row.code = 'files-no-record'; $row.at = '' }
        } else {
          $rs = $cbs.state
          if (@('missing', 'denied', 'io', 'timeout') -notcontains $rs) { $rs = 'io' }
          Set-RowUnread $row $rs
        }
      } catch { Set-RowUnread $row 'io' }
    }

    # ---- step 5: driver packages and start-up drivers ----
    if (-not $haltAt) { $h = & $halt; if ($h) { $haltAt = $h; & $endRows @($script:CheckRowIds | Select-Object -Skip 4) $h } }
    if (-not $haltAt) {
      Write-Step 'drivers' 'Reading the start-up drivers'
      $row = $rows['packages']
      try {
        $sa = Read-LogTail ($W + 'INF\setupapi.dev.log') 4194304 'setupapi' 10000
        if ($sa.state -ne 'ok') { Set-RowUnread $row $sa.state; if ($sa.state -eq 'timeout') { [void]$limited.Add('packages') } }
        else {
          $pk = ConvertFrom-SetupApiSections $sa.lines $bias $logEnd $logEndOwn
          if (-not $pk.ok) { Set-RowUnread $row 'corrupt' }
          elseif ($pk.n -gt 0) { $row.state = 'check'; $row.code = 'packages-removed'; $row.reason = ''; $row.n = [int]$pk.n; $row.hours = [int]$pk.hours; $row.at = '' + $pk.at; $row.who = '' + $pk.who }
          else { $row.state = 'ok'; $row.code = 'packages-none'; $row.reason = '' }
        }
      } catch { Set-RowUnread $row 'io' }
      $row = $rows['drivers']
      try {
        if (-not $cs) { Set-RowUnread $row $(if ($hiveUnread) { $hiveUnread } else { 'no-hive' }) }
        else {
          $svc = Read-ServicesTable $cs
          $cls = Read-ClassFilters $cs
          if ($null -eq $svc -or $null -eq $cls) { Set-RowUnread $row 'no-hive' }
          else {
            $startup = @(Get-StartupDrivers $svc)
            $want = @{}
            foreach ($n in $startup) { $want[$n] = $true }
            foreach ($c in @($cls)) { foreach ($f in @($c.filters)) { if ($f) { $want['' + $f] = $true } } }
            $paths = @()
            foreach ($n in @($want.Keys)) {
              if (-not $svc.ContainsKey($n)) { continue }
              $p = Resolve-OfflineImagePath $svc[$n].image $n $L
              if ($p) { $paths += $p }
              foreach ($o in @($svc[$n].owners)) { if (('' + $o) -match '^(?i)oem\d{1,4}\.inf$') { $paths += ($L.ToUpper() + ':\Windows\INF\' + ('' + $o).ToLower()) } }
            }
            $ftest = Test-FilesForCheck $paths 20000
            $f = Get-StartupDriverFindings $svc $cls $ftest $L
            foreach ($k in @('state', 'code', 'n', 'n2', 'total', 'reason')) { $row[$k] = $f[$k] }
            $row.names = @($f.names)
            if ($f.reason -eq 'timeout') { [void]$limited.Add('drivers') }
          }
        }
      } catch { Set-RowUnread $row 'io' }
    }

    # ---- step 6: blocked-driver log ----
    if (-not $haltAt) { $h = & $halt; if ($h) { $haltAt = $h; & $endRows @($script:CheckRowIds | Select-Object -Skip 6) $h } }
    if (-not $haltAt) {
      Write-Step 'blocked' 'Reading the blocked-driver log'
      $row = $rows['blocked']
      try {
        $until = [DateTime]::UtcNow.AddSeconds(15)
        $copy = & $j 'CodeIntegrity.evtx'
        $c = Copy-ForCheck ($W + 'System32\winevt\Logs\Microsoft-Windows-CodeIntegrity%4Operational.evtx') $copy (Get-CheckBudget $until 10000)
        if ($c -ne 'ok') { Set-RowUnread $row $c; if ($c -eq 'timeout') { [void]$limited.Add('blocked') } }
        else {
          $xp = '*[System[(EventID=3001 or EventID=3002 or EventID=3004 or EventID=3010 or EventID=3023 or EventID=3026 or EventID=3032 or EventID=3033 or EventID=3036 or EventID=3077)]]'
          $ci = Read-EvtxRecords $copy $xp 1000 (Get-CheckBudget $until 0)
          if ($ci.state -eq 'ok' -or $ci.state -eq 'partial') {
            if ($ci.state -eq 'partial') { [void]$limited.Add('blocked') }
            $bs = Get-BlockedSummary $ci.records $logEnd
            $row.reason = ''
            if ($bs.n -gt 0) { $row.state = 'check'; $row.code = 'blocked-some'; $row.n = [int]$bs.n; $row.at = '' + $bs.at; $row.names = @($bs.names) }
            else { $row.state = 'ok'; $row.code = 'blocked-none' }
          } else { Set-RowUnread $row $ci.state; if ($ci.state -eq 'timeout') { [void]$limited.Add('blocked') } }
        }
      } catch { Set-RowUnread $row 'io' }
    }

    # ---- step 7: version match and restore points ----
    if (-not $haltAt) { $h = & $halt; if ($h) { $haltAt = $h; & $endRows @('version', 'restore') $h } }
    if (-not $haltAt) {
      Write-Step 'version' 'Comparing the Windows versions'
      $row = $rows['version']
      try {
        $bench = Get-BenchVersion
        $res.versions.bench = $bench
        if (-not $swOk) { Set-RowUnread $row $(if ($hiveUnread) { $hiveUnread } else { 'no-hive' }) }
        else {
          $cust = Get-OfflineVersion 'TMWC_SW' $L $cs $arch 5000
          $res.versions.customer = $cust
          $g = Test-VersionGate $bench $cust
          $res.gate = $g
          $row.reason = ''
          switch ($g) {
            'ok' { $row.state = 'ok'; $row.code = 'version-ok' }
            'older' { $row.state = 'problem'; $row.code = 'version-older' }
            'too-old' { $row.state = 'problem'; $row.code = 'version-older' }
            'behind' { $row.state = 'problem'; $row.code = 'version-behind' }
            default { Set-RowUnread $row '' }
          }
        }
      } catch { Set-RowUnread $row 'io' }
      # Facts for "Repair Windows files" (Stage 3): main decides from these
      # whether to offer it. They never make the check fail.
      try { $res.facts = Get-CheckFacts $L $m $res.pendingXml } catch { $res.facts = New-CheckFacts }
      $row = $rows['restore']
      try {
        $sc2 = Get-ShadowCopyInfo ('' + $m.win.volPath) 15000
        if ($sc2.state -eq 'ok') {
          $row.reason = ''
          if ($sc2.n -gt 0) { $row.state = 'ok'; $row.code = 'restore-some'; $row.n = [int]$sc2.n; $row.at = '' + $sc2.at }
          else { $row.state = 'note'; $row.code = 'restore-none' }
        } else { Set-RowUnread $row $sc2.reason; if ($sc2.reason -eq 'timeout') { [void]$limited.Add('restore') } }
      } catch { Set-RowUnread $row 'io' }
    }
    if ($haltAt -eq 'cancelled') { $res.stopped = $true; $res.code = 'cancelled' }
  } finally {
    # Unload first: a loaded hive holds its file open, so the folder can't go before it.
    foreach ($mt in @($mounted)) { [void](Dismount-CheckHive $mt) }
    if ($ws) { if (-not (Remove-CheckWorkspace $ws)) { $res.left = $true } }
  }
  if (-not $started) { return (& $refuse 'check-failed') }
  $res.also = ($res.verdict -eq 'likely' -and ($rows['files'].state -eq 'problem' -or $rows['drivers'].state -eq 'problem'))
  $res.rows = @($script:CheckRowIds | ForEach-Object { $rows[$_] })
  $res.limited = @($limited | Select-Object -Unique)
  $res.ms = [int][math]::Round(([DateTime]::UtcNow - $t0).TotalMilliseconds)
  return $res
}

# ---------------------------------------------------------------------------
# Repair Windows files (Stage 3 of Check this Windows; bench only)
# ---------------------------------------------------------------------------
# The one part of Check this Windows that CHANGES THE CUSTOMER'S DISK. Windows'
# own file repair is run offline against the disk in the caddy: DISM
# /Cleanup-Image /RestoreHealth with a Windows ISO from the installer library
# as its only source (/LimitAccess), then SFC /offbootdir /offwindir. Every
# gate the check used is tested again here, from the disk itself: nothing main
# or the page decided is trusted. The ISO is mounted read-only and dismounted
# in finally; DISM's scratch folder lives on the bench PC and is removed in
# finally. DISM is never stopped part-way (after a cancel "the image state is
# unknown"); the only kill is the 3-hour limit per tool. The tools' own output
# goes back to main in the JSON (tail) only: never on stderr, never in a log.
# Each wrapper is at column 0 so the tests can replace it with a stub.

$script:FilesPattern = '^tm-winfiles-[0-9a-f]{32}\z'
$script:FilesMinFree = [int64]4294967296
$script:FilesLimitSec = 10800
$script:FilesPollMs = 2000
$script:FilesTickSec = 30
$script:FilesMaxDepth = 8
$script:FilesMaxEntries = 20000
$script:LongProc = $null
$script:IsoMountTimedOut = $false   # the last Mount-IsoReadOnly gave up waiting (the mount may still finish)
$script:LongUntil = [DateTime]::MaxValue
$script:LongTool = ''

# -IsoPath: a drive path to a .iso file, no quotes or wildcards, no . or .. parts.
function Test-IsoPathArg {
  param([string]$Path)
  $s = '' + $Path
  if ($s -cnotmatch '^[A-Za-z]:\\[^"*?<>|]*\.[Ii][Ss][Oo]\z') { return $false }
  if ($s -match '\\\.{1,2}(\\|$)') { return $false }
  if ($s.Length -gt 400) { return $false }
  return $true
}

# Like Test-CancelRequested, but also once the disk is being changed: DISM is
# never stopped, so a Stop pressed during DISM is honoured after it, by not
# starting SFC.
function Test-StopRequested {
  if (-not $CancelFile) { return $false }
  try { return [IO.File]::Exists($CancelFile) } catch { return $false }
}

# The default facts: everything unknown (and so refused where that matters).
function New-CheckFacts {
  return [ordered]@{ hibernated = 'unknown'; dirty = 'unknown'; freeGB = -1; benchFreeGB = -1; pendingXml = $false; conversion = 'unknown'; dism = $false; sfc = $false; budget = 'ok' }
}

# The facts main needs after a check to say whether "Repair Windows files" can
# be offered (design 4.3). Each read uses what is left of the check's own time;
# with under 2 seconds left the disk reads are skipped and budget is 'out'.
function Get-CheckFacts {
  param([string]$L, $M, $PendingXml)
  $f = New-CheckFacts
  try { $f.pendingXml = [bool]$PendingXml } catch { }
  try { $f.dism = [bool](Test-ToolPresent 'dism.exe') } catch { }
  try { $f.sfc = [bool](Test-ToolPresent 'sfc.exe') } catch { }
  try { if ($M -and $M.win -and $null -ne $M.win.free -and [int64]$M.win.free -ge 0) { $f.freeGB = [int64][math]::Floor([int64]$M.win.free / 1GB) } } catch { }
  try { $bf = [int64](Get-WorkspaceFree (Get-CheckTempRoot)); if ($bf -ge 0) { $f.benchFreeGB = [int64][math]::Floor($bf / 1GB) } } catch { }
  if ((Get-CheckBudget $script:CheckDeadline 0) -lt 2000) { $f.budget = 'out'; return $f }
  try { $f.hibernated = Get-HibernateState $L } catch { }
  try { $f.dirty = Get-DirtyState $L (Get-CheckBudget $script:CheckDeadline 15000) } catch { }
  try { $f.conversion = Get-ConversionState $L (Get-CheckBudget $script:CheckDeadline 15000) } catch { }
  foreach ($k in @('hibernated', 'dirty')) { if (@('yes', 'no', 'unknown') -notcontains $f[$k]) { $f[$k] = 'unknown' } }
  if (@('none', 'off', 'busy', 'unknown') -notcontains $f.conversion) { $f.conversion = 'unknown' }
  return $f
}

# Is a hibernation or Fast Start-up image still live on this Windows? From the
# first four bytes of hiberfil.sys (design 4.3; the values are from memory and
# bench step 52 must confirm them). Fails closed: anything not recognised as
# used up or absent is 'unknown', which refuses. yes | no | unknown
function Get-HibernateState {
  param([string]$L)
  if ($L -cnotmatch '^[C-WYZ]\z') { return 'unknown' }
  $h = Read-FileHead ($L + ':\hiberfil.sys') 4 5000
  if ($h.state -eq 'missing') { return 'no' }
  if ($h.state -ne 'ok') { return 'unknown' }
  if ([int64]$h.length -eq 0) { return 'no' }
  $b = [byte[]]@($h.bytes)
  if ($b.Length -lt 4) { return 'unknown' }
  $b = $b[0..3]
  $is = { param([int[]]$x) for ($i = 0; $i -lt 4; $i++) { if ([int]$b[$i] -ne $x[$i]) { return $false } }; return $true }
  if (& $is @(0, 0, 0, 0)) { return 'no' }
  if ((& $is @(0x57, 0x41, 0x4B, 0x45)) -or (& $is @(0x77, 0x61, 0x6B, 0x65))) { return 'no' }
  foreach ($x in @(@(0x48, 0x49, 0x42, 0x52), @(0x68, 0x69, 0x62, 0x72), @(0x52, 0x53, 0x54, 0x52), @(0x72, 0x73, 0x74, 0x72))) { if (& $is $x) { return 'yes' } }
  return 'unknown'
}

# The volume's dirty flag (chkdsk wanted), time-limited. yes | no | unknown.
function Get-DirtyState {
  param([string]$L, [int]$TimeoutMs = 15000)
  if ($L -cnotmatch '^[C-WYZ]\z') { return 'unknown' }
  $o = [hashtable]::Synchronized(@{ state = ''; done = $false })
  $sc = @'
  param($L, $Out)
  try {
    $v = @(Get-CimInstance -ClassName Win32_Volume -Filter ("DriveLetter='" + $L + ":'") -ErrorAction Stop)
    if ($v.Count -ne 1 -or $null -eq $v[0].DirtyBitSet) { return }
    if ([bool]$v[0].DirtyBitSet) { $Out.state = 'yes' } else { $Out.state = 'no' }
    $Out.done = $true
  } catch { }
'@
  $done = Invoke-TimeLimited $sc @($L, $o) $TimeoutMs
  if (-not $done) { $script:CheckThreadLeft = $true; return 'unknown' }
  if (-not $o.done) { return 'unknown' }
  if (@('yes', 'no') -notcontains ('' + $o.state)) { return 'unknown' }
  return ('' + $o.state)
}

# BitLocker conversion (encrypting, decrypting, or paused part-way), time-limited.
# none (no BitLocker on this PC or volume) | off (fully on or fully off) | busy | unknown.
# A missing class or namespace is 'none' (Home editions have no BitLocker WMI);
# a timeout or any other failure is 'unknown', which refuses (bitlocker-busy).
function Get-ConversionState {
  param([string]$L, [int]$TimeoutMs = 15000)
  if ($L -cnotmatch '^[C-WYZ]\z') { return 'unknown' }
  $o = [hashtable]::Synchronized(@{ state = ''; code = -1; done = $false })
  $sc = @'
  param($L, $Out)
  try {
    $v = @(Get-CimInstance -Namespace 'root/cimv2/Security/MicrosoftVolumeEncryption' -ClassName Win32_EncryptableVolume -Filter ("DriveLetter='" + $L + ":'") -ErrorAction Stop)
    if ($v.Count -eq 0) { $Out.state = 'none'; $Out.done = $true; return }
    if ($v.Count -ne 1) { return }
    $cs = $null
    try { $x = Invoke-CimMethod -InputObject $v[0] -MethodName GetConversionStatus -ErrorAction Stop; if ($null -ne $x -and [int]$x.ReturnValue -eq 0) { $cs = $x.ConversionStatus } } catch { }
    if ($null -eq $cs) { $cs = $v[0].ConversionStatus }
    if ($null -eq $cs) { return }
    $Out.code = [int]$cs; $Out.state = 'read'; $Out.done = $true
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    $n = ''
    try { $n = '' + $e.NativeErrorCode } catch { }
    if (-not $n) { try { $n = '' + $e.ErrorCode } catch { } }
    if (@('InvalidNamespace', 'InvalidClass', 'NotFound') -contains $n) { $Out.state = 'none'; $Out.done = $true }
  }
'@
  $done = Invoke-TimeLimited $sc @($L, $o) $TimeoutMs
  if (-not $done) { $script:CheckThreadLeft = $true; return 'unknown' }
  if (-not $o.done) { return 'unknown' }
  if (('' + $o.state) -eq 'none') { return 'none' }
  if (('' + $o.state) -ne 'read') { return 'unknown' }
  $c = [int]$o.code
  if ($c -eq 0 -or $c -eq 1) { return 'off' }
  if ($c -ge 2 -and $c -le 5) { return 'busy' }
  return 'unknown'
}

# DISM's scratch folder: %SystemRoot%\Temp\tm-winfiles-<32 hex>, protected like
# a check workspace. '' when it cannot be made that way.
function New-FilesScratch {
  return (New-CheckWorkspace 'tm-winfiles-')
}

# Deletes a file repair's scratch folder with everything in it (DISM makes
# sub-folders there). Only a folder directly in %SystemRoot%\Temp whose name
# matches tm-winfiles-<32 hex>, owned by Administrators or SYSTEM, and not a
# link. At most 8 levels and 20,000 entries. A link inside is never entered,
# followed or removed: it is left, and the answer is false (checktidy tries
# again later). True when the folder is gone.
function Remove-FilesScratch {
  param([string]$Dir)
  try {
    $d = ('' + $Dir).TrimEnd('\', '/')
    if (-not $d) { return $false }
    $name = ($d -split '[\\/]')[-1]
    if ($name -cnotmatch $script:FilesPattern) { return $false }
    $root = Get-CheckTempRoot
    if (-not $root -or $d.Substring(0, $d.Length - $name.Length).TrimEnd('\', '/') -ne $root.TrimEnd('\', '/')) { return $false }
    if (-not [IO.Directory]::Exists($d)) { return $true }
    $di = New-Object IO.DirectoryInfo($d)
    if (($di.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
    if (@('S-1-5-32-544', 'S-1-5-18') -notcontains (Get-CheckDirOwner $d)) { return $false }
    $budget = @{ n = 0 }
    $all = Remove-FilesTree $di 1 $budget
    if (-not $all) { return $false }
    [IO.Directory]::Delete($d, $false)
    return (-not [IO.Directory]::Exists($d))
  } catch { return $false }
}

# The inside of Remove-FilesScratch: files, then sub-folders depth-first.
function Remove-FilesTree {
  param($Di, [int]$Depth, $Budget)
  if ($Depth -gt $script:FilesMaxDepth) { return $false }
  $items = @()
  try { $items = @($Di.GetFileSystemInfos()) } catch { return $false }
  foreach ($f in $items) {
    $Budget.n++
    if ($Budget.n -gt $script:FilesMaxEntries) { return $false }
    $at = $f.Attributes
    $isDir = (($at -band [IO.FileAttributes]::Directory) -ne 0)
    # A link is never entered, followed or removed: it is left, and so is the folder.
    if (($at -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
    if ($isDir) {
      if (-not (Remove-FilesTree $f ($Depth + 1) $Budget)) { return $false }
      try { [IO.Directory]::Delete($f.FullName, $false) } catch { return $false }
    } else {
      try { $f.Attributes = [IO.FileAttributes]::Normal; $f.Delete() } catch { return $false }
    }
  }
  return $true
}

# The family a build belongs to for choosing a source (design 4.4; the table is
# a guess until bench step 16): builds that take the same updates.
function Get-BuildFamily {
  param([int]$Build)
  if ($Build -ge 19041 -and $Build -le 19045) { return 19041 }
  if ($Build -eq 22621 -or $Build -eq 22631) { return 22621 }
  if ($Build -eq 26100 -or $Build -eq 26200 -or $Build -eq 26300) { return 26100 }
  return $Build
}

# The image list of a WIM or ESD file, from its XML block (a copy of inspect.ps1's
# Read-WimXml; nothing is decompressed and DISM is not used). Read with DTDs
# refused; an edition name that is not plain letters and digits is dropped.
# @(@{ index; edition; arch; build; ubr; lang }), empty when it cannot be read.
function Read-WimXmlForRepair {
  param([string]$File)
  $o = [hashtable]::Synchronized(@{ text = ''; done = $false })
  $sc = @'
  param($File, $Out)
  $fs = $null
  try {
    $fs = [IO.File]::Open($File, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $hdr = New-Object byte[] 208
    if ($fs.Read($hdr, 0, 208) -ne 208) { return }
    if ([Text.Encoding]::ASCII.GetString($hdr, 0, 5) -ne 'MSWIM') { return }
    $sizeBytes = New-Object byte[] 8
    [Array]::Copy($hdr, 72, $sizeBytes, 0, 7)
    $size = [BitConverter]::ToInt64($sizeBytes, 0)
    $offset = [BitConverter]::ToInt64($hdr, 80)
    if ($size -le 0 -or $size -gt 64MB -or $offset -le 0 -or ($offset + $size) -gt $fs.Length) { return }
    $buf = New-Object byte[] $size
    [void]$fs.Seek($offset, [IO.SeekOrigin]::Begin)
    $read = 0
    while ($read -lt $size) { $n = $fs.Read($buf, $read, [int]($size - $read)); if ($n -le 0) { break }; $read += $n }
    $Out.text = ([Text.Encoding]::Unicode.GetString($buf, 0, $read)).TrimStart([char]0xFEFF)
    $Out.done = $true
  } catch { } finally { if ($fs) { $fs.Dispose() } }
'@
  $done = Invoke-TimeLimited $sc @($File, $o) 30000
  if (-not $done) { $script:CheckThreadLeft = $true; return @() }
  if (-not $o.done) { return @() }
  return @(ConvertFrom-WimXmlForRepair ('' + $o.text))
}

# The XML text of a WIM image list to image records (pure; the tests feed it).
function ConvertFrom-WimXmlForRepair {
  param([string]$Text)
  $images = @()
  if (-not $Text) { return @() }
  $xml = $null
  try {
    $st = New-Object System.Xml.XmlReaderSettings
    $st.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $st.XmlResolver = $null
    $rd = [System.Xml.XmlReader]::Create((New-Object IO.StringReader($Text)), $st)
    $xml = New-Object System.Xml.XmlDocument
    $xml.XmlResolver = $null
    $xml.Load($rd)
    $rd.Close()
  } catch { return @() }
  $archNames = @{ '0' = 'x86'; '9' = 'x64'; '12' = 'arm64' }
  foreach ($im in @($xml.SelectNodes('/WIM/IMAGE'))) {
    try {
      $w = $im.SelectSingleNode('WINDOWS')
      if (-not $w) { continue }
      $idx = '' + $im.GetAttribute('INDEX')
      if ($idx -cnotmatch '^[1-9][0-9]{0,2}\z') { continue }
      $ed = '' + $w.SelectSingleNode('EDITIONID').InnerText
      if ($ed -cnotmatch '^[A-Za-z0-9]{1,40}\z') { $ed = '' }
      $ar = '' + $w.SelectSingleNode('ARCH').InnerText
      if ($archNames.ContainsKey($ar)) { $ar = $archNames[$ar] } else { $ar = 'unknown' }
      $b = '' + $w.SelectSingleNode('VERSION/BUILD').InnerText
      $u = '' + $w.SelectSingleNode('VERSION/SPBUILD').InnerText
      $lg = ''
      $dn = $w.SelectSingleNode('LANGUAGES/DEFAULT')
      if ($dn) { $lg = '' + $dn.InnerText }
      if (-not $lg) { $ln = $w.SelectSingleNode('LANGUAGES/LANGUAGE'); if ($ln) { $lg = '' + $ln.InnerText } }
      if ($lg -cnotmatch '^[a-z]{2}-[A-Z]{2}\z') { $lg = '' }
      $images += @{ index = [int]$idx; edition = $ed; arch = $ar; build = $(if ($b -cmatch '^\d{1,6}\z') { [int]$b } else { 0 }); ubr = $(if ($u -cmatch '^\d{1,6}\z') { [int]$u } else { -1 }); lang = $lg }
    } catch { continue }
  }
  return @($images)
}

# The image to repair from (design 4.4; pure): same edition, processor type and
# family; then the same build, the nearest update level, the higher one, the
# lowest index. $null when none qualifies.
function Select-RepairIndex {
  param($Images, $Cust)
  if (-not $Cust) { return $null }
  $ce = '' + $Cust.edition; $ca = '' + $Cust.arch; $cb = [int]$Cust.build; $cu = [int]$Cust.ubr
  if (-not $ce -or $cb -le 0 -or @('x64', 'arm64', 'x86') -notcontains $ca) { return $null }
  $fam = Get-BuildFamily $cb
  $ok = @(@($Images) | Where-Object { $_ -and $_.edition -and [string]::Equals(('' + $_.edition), $ce, [StringComparison]::OrdinalIgnoreCase) -and ('' + $_.arch) -eq $ca -and [int]$_.build -gt 0 -and (Get-BuildFamily ([int]$_.build)) -eq $fam })
  if ($ok.Count -eq 0) { return $null }
  $best = $null; $bk = $null
  foreach ($x in $ok) {
    $k = @($(if ([int]$x.build -eq $cb) { 0 } else { 1 }), [math]::Abs([int]$x.ubr - $cu), (-1 * [int]$x.ubr), [int]$x.index)
    if ($null -eq $best) { $best = $x; $bk = $k; continue }
    for ($i = 0; $i -lt 4; $i++) { if ($k[$i] -lt $bk[$i]) { $best = $x; $bk = $k; break }; if ($k[$i] -gt $bk[$i]) { break } }
  }
  return $best
}

# The DISM and SFC command lines, element by element (design 4.5). Every part is
# checked: no spaces, quotes or other characters a command line could misread.
# @() when anything does not fit.
function Get-DismArgs {
  param([string]$L, [string]$M, [string]$Kind, $Index, [string]$Scratch)
  if ($L -cnotmatch '^[C-WYZ]\z' -or $M -cnotmatch '^[C-WYZ]\z' -or $L -eq $M) { return @() }
  if (@('wim', 'esd') -cnotcontains $Kind) { return @() }
  if (('' + $Index) -cnotmatch '^[1-9][0-9]{0,2}\z') { return @() }
  if (('' + $Scratch) -cnotmatch '^[A-Za-z]:\\[A-Za-z0-9\\._-]+\\tm-winfiles-[0-9a-f]{32}\z') { return @() }
  # DISM's documented order: the image, then the global options, then the
  # servicing option and its arguments.
  $a = @(('/Image:' + $L + ':\'), '/English', ('/LogPath:' + $Scratch + '\dism.log'), ('/ScratchDir:' + $Scratch), '/NoRestart', '/Cleanup-Image', '/RestoreHealth', ('/Source:' + $Kind + ':' + $M + ':\sources\install.' + $Kind + ':' + $Index), '/LimitAccess')
  foreach ($x in $a) { if ($x -cnotmatch '^[A-Za-z0-9:\\._/-]+\z') { return @() } }
  return $a
}

function Get-SfcArgs {
  param([string]$L, [string]$Scratch)
  if ($L -cnotmatch '^[C-WYZ]\z') { return @() }
  if (('' + $Scratch) -cnotmatch '^[A-Za-z]:\\[A-Za-z0-9\\._-]+\\tm-winfiles-[0-9a-f]{32}\z') { return @() }
  $a = @('/scannow', ('/offbootdir=' + $L + ':\'), ('/offwindir=' + $L + ':\Windows'), ('/offlogfile=' + $Scratch + '\sfc.log'))
  foreach ($x in $a) { if ($x -cnotmatch '^[A-Za-z0-9:\\._/=-]+\z') { return @() } }
  return $a
}

# The ISO wrappers. Each cmdlet runs in its own time-limited runspace.
# Get-IsoImage: attached | detached | unknown
function Get-IsoImage {
  param([string]$Path)
  $o = [hashtable]::Synchronized(@{ state = ''; done = $false })
  $sc = @'
  param($Path, $Out)
  try { $i = Get-DiskImage -ImagePath $Path -ErrorAction Stop; if ($i.Attached) { $Out.state = 'attached' } else { $Out.state = 'detached' }; $Out.done = $true } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Path, $o) 15000
  if (-not $done) { $script:CheckThreadLeft = $true; return 'unknown' }
  if (-not $o.done -or @('attached', 'detached') -notcontains ('' + $o.state)) { return 'unknown' }
  return ('' + $o.state)
}

# Mounts the ISO read-only. True when Windows said it did.
function Mount-IsoReadOnly {
  param([string]$Path)
  $o = [hashtable]::Synchronized(@{ done = $false })
  $sc = @'
  param($Path, $Out)
  try { $null = Mount-DiskImage -ImagePath $Path -Access ReadOnly -PassThru -ErrorAction Stop; $Out.done = $true } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Path, $o) 60000
  if (-not $done) { $script:CheckThreadLeft = $true; $script:IsoMountTimedOut = $true; return $false }
  return [bool]$o.done
}

# Is the ISO reached through a link? 'no' | 'yes' | 'unknown'. A folder on the
# way to it (or the file itself) that is a junction, a symbolic link or a volume
# mount point could lead to the customer's own disk, which the drive-letter
# checks cannot see (design 4.3: the source never on the disk being changed).
function Test-IsoLinked {
  param([string]$Path)
  try {
    $full = [IO.Path]::GetFullPath($Path)
    $root = [IO.Path]::GetPathRoot($full)
    if (-not $root -or $full.Length -le $root.Length) { return 'unknown' }
    $cur = $full
    for ($i = 0; $i -lt 64 -and $cur -and $cur.Length -gt $root.Length; $i++) {
      $a = [IO.File]::GetAttributes($cur)
      if (($a -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return 'yes' }
      $cur = [IO.Path]::GetDirectoryName($cur)
    }
    if ($cur -and $cur.Length -gt $root.Length) { return 'unknown' }
    return 'no'
  } catch { return 'unknown' }
}

# The drive letter Windows gave the mounted ISO, or ''.
function Get-IsoLetter {
  param([string]$Path)
  $o = [hashtable]::Synchronized(@{ letter = '' })
  $sc = @'
  param($Path, $Out)
  try { $v = Get-DiskImage -ImagePath $Path -ErrorAction Stop | Get-Volume -ErrorAction Stop; if ($v -and $v.DriveLetter) { $Out.letter = ('' + $v.DriveLetter).ToUpper() } } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Path, $o) 15000
  if (-not $done) { $script:CheckThreadLeft = $true; return '' }
  $l = '' + $o.letter
  if ($l -cnotmatch '^[A-Z]\z') { return '' }
  return $l
}

function Dismount-IsoImage {
  param([string]$Path)
  $o = [hashtable]::Synchronized(@{ done = $false })
  $sc = @'
  param($Path, $Out)
  try { $null = Dismount-DiskImage -ImagePath $Path -ErrorAction Stop; $Out.done = $true } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Path, $o) 60000
  if (-not $done) { $script:CheckThreadLeft = $true; return $false }
  return [bool]$o.done
}

# The disk number that holds a drive letter, or -1 (no partition: a mounted ISO
# is a virtual CD drive; or it cannot be read).
function Get-IsoDiskNumber {
  param([string]$Letter)
  if ($Letter -cnotmatch '^[A-Za-z]\z') { return -1 }
  $o = [hashtable]::Synchronized(@{ n = -1 })
  $sc = @'
  param($Letter, $Out)
  try { $p = @(Get-Partition -DriveLetter $Letter -ErrorAction Stop); if ($p.Count -eq 1) { $Out.n = [int]$p[0].DiskNumber } } catch { }
'@
  $done = Invoke-TimeLimited $sc @($Letter, $o) 15000
  if (-not $done) { $script:CheckThreadLeft = $true; return -1 }
  return [int]$o.n
}

function Test-IsoFile {
  param([string]$Path)
  try { return [IO.File]::Exists($Path) } catch { return $false }
}

# sources\install.wim, else install.esd, on the mounted ISO. @{ kind = wim | esd | swm | ''; path }
function Get-IsoImageFile {
  param([string]$M)
  if ($M -cnotmatch '^[A-Z]\z') { return @{ kind = ''; path = '' } }
  foreach ($k in @('wim', 'esd', 'swm')) {
    $p = $M + ':\sources\install.' + $k
    try { if ([IO.File]::Exists($p)) { return @{ kind = $k; path = $p } } } catch { }
  }
  return @{ kind = ''; path = '' }
}

# Starts a tool with its output redirected to files (the pattern inspect.ps1
# uses). The process object, or $null.
function Start-ToolProcess {
  param([string]$Full, [string[]]$ArgList, [string]$Out, [string]$Err)
  return (Start-Process -FilePath $Full -ArgumentList $ArgList -RedirectStandardOutput $Out -RedirectStandardError $Err -WindowStyle Hidden -PassThru -ErrorAction Stop)
}

# Ends a tool's whole process tree (the 3-hour limit only).
function Stop-ToolTree {
  param($Proc)
  $id = -1
  try { $id = [int]$Proc.Id } catch { }
  if ($id -gt 0) { [void](Invoke-Native 'taskkill.exe' @('/PID', ('' + $id), '/T', '/F')) }
  try { [void]$Proc.WaitForExit(60000) } catch { }
}

# The last percentage in a tool's output file so far (shared read), or -1.
function Get-ToolPercent {
  param([string]$File)
  $t = Read-ToolText $File 8192
  if (-not $t) { return -1 }
  $ms = [regex]::Matches($t, '(\d{1,3})(\.\d)?\s*%')
  if ($ms.Count -eq 0) { return -1 }
  $v = [int]$ms[$ms.Count - 1].Groups[1].Value
  if ($v -gt 100) { return -1 }
  return $v
}

# A tool's output file as text (the last MaxBytes of it), read with full sharing:
# UTF-16 when it has NUL bytes, otherwise the OEM code page. '' when unreadable.
function Read-ToolText {
  param([string]$File, [int]$MaxBytes = 262144)
  $fs = $null
  try {
    if (-not $File) { return '' }
    $fs = New-Object IO.FileStream($File, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    $len = [int64]$fs.Length
    $start = [int64]0
    if ($len -gt [int64]$MaxBytes) { $start = $len - [int64]$MaxBytes }
    if ($start % 2 -ne 0) { $start++ }
    [void]$fs.Seek($start, [IO.SeekOrigin]::Begin)
    $want = [int]($len - $start)
    $buf = New-Object byte[] $want
    $got = 0
    while ($got -lt $want) { $n = $fs.Read($buf, $got, $want - $got); if ($n -le 0) { break }; $got += $n }
    $nul = $false
    for ($i = 0; $i -lt $got; $i++) { if ($buf[$i] -eq 0) { $nul = $true; break } }
    if ($nul) { return [Text.Encoding]::Unicode.GetString($buf, 0, $got).TrimStart([char]0xFEFF) }
    $enc = $null
    try { $enc = [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage) } catch { $enc = [Text.Encoding]::ASCII }
    return $enc.GetString($buf, 0, $got)
  } catch { return '' } finally { if ($fs) { $fs.Dispose() } }
}

# What the page may show behind "Show what Windows said": the last 20 lines,
# at most 2000 characters, printable ASCII only. Never logged.
function Read-ToolTail {
  param([string]$File)
  $t = Read-ToolText $File 65536
  if (-not $t) { return '' }
  $s = Limit-Output @($t -split '[\r\n]+')
  $s = $s -replace '[^\x0A\x20-\x7E]', ' '
  if ($s.Length -gt 2000) { $s = $s.Substring($s.Length - 2000) }
  return $s
}

# Runs one tool for up to LimitSec (design 4.5). Nothing but the tool ending or
# the limit leaves the wait: the progress line and the output read are each in
# try/catch, so a closed pipe (the app was closed) never jumps out while DISM
# or SFC is still writing. @{ exit; outFile; timedOut; minutes; started }
function Invoke-NativeLong {
  param([string]$Exe, [string[]]$ArgList, [string]$Scratch, [string]$Tool, [int]$LimitSec)
  $r = @{ exit = -1; outFile = ''; timedOut = $false; minutes = 0; started = $false }
  if ($Exe -cnotmatch '^[A-Za-z0-9_-]+\.exe\z' -or $Tool -cnotmatch '^[a-z]{1,8}\z') { return $r }
  if (-not (Test-ToolPresent $Exe)) { return $r }
  $full = [IO.Path]::Combine($script:Sys32, $Exe)
  $out = [IO.Path]::Combine($Scratch, $Tool + '.out')
  $err = [IO.Path]::Combine($Scratch, $Tool + '.err')
  $r.outFile = $out
  $t0 = [DateTime]::UtcNow
  $p = $null
  try { $p = Start-ToolProcess $full $ArgList $out $err } catch { $p = $null }
  if (-not $p) { return $r }
  $r.started = $true
  # Reading the handle once now keeps the exit code readable later.
  try { $null = $p.Handle } catch { }
  # Main is told the tool's process id: if this engine is lost while the tool
  # runs, main waits for the tool to end before it releases anything it uses.
  $pidNo = 0
  try { $pidNo = [int]$p.Id } catch { $pidNo = 0 }
  if ($pidNo -gt 0) { try { Write-Marker ('tool ' + $pidNo) } catch { } }
  $script:LongProc = $p
  $script:LongTool = $Tool
  $script:LongUntil = $t0.AddSeconds([math]::Max(1, $LimitSec))
  $tick = $t0
  while ($true) {
    $ended = $false
    try { $ended = [bool]$p.WaitForExit($script:FilesPollMs) } catch { try { Start-Sleep -Milliseconds $script:FilesPollMs } catch { }; try { $ended = [bool]$p.HasExited } catch { $ended = $false } }
    if ($ended) { break }
    $now = [DateTime]::UtcNow
    if ($now -ge $script:LongUntil) {
      try { Stop-ToolTree $p } catch { }
      $r.timedOut = $true
      break
    }
    if (($now - $tick).TotalSeconds -ge $script:FilesTickSec) {
      $tick = $now
      try {
        $mins = [int][math]::Min(999, [math]::Floor(($now - $t0).TotalMinutes))
        $txt = 'Still working: ' + $mins + ' min'
        $pc = Get-ToolPercent $out
        if ($pc -ge 0) { $txt += ', ' + $pc + '%' }
        Write-Step $Tool $txt
      } catch { }
    }
  }
  if (-not $r.timedOut) {
    try { $p.WaitForExit() } catch { }
    $ec = $null
    try { $ec = $p.ExitCode } catch { $ec = $null }
    if ($null -ne $ec) { try { $r.exit = [int]$ec } catch { $r.exit = -1 } }
  }
  $r.minutes = [int][math]::Max(0, [math]::Min(999, [math]::Floor(([DateTime]::UtcNow - $t0).TotalMinutes)))
  $gone = $false
  try { $gone = [bool]$p.HasExited } catch { $gone = $false }
  if ($gone) { $script:LongProc = $null; try { Write-Marker 'tool-done' } catch { } }
  return $r
}

# In finally: never dismount or delete anything while a tool may still be
# writing to the customer's disk from them. Waits for it; the only kill is the
# same 3-hour limit the tool started with.
function Wait-LongProc {
  $p = $script:LongProc
  if ($null -eq $p) { return }
  while ($true) {
    $gone = $false
    try { $gone = [bool]$p.HasExited } catch { $gone = $false }
    if ($gone) { break }
    try { if ([bool]$p.WaitForExit($script:FilesPollMs)) { break } } catch { try { Start-Sleep -Milliseconds $script:FilesPollMs } catch { } }
    if ([DateTime]::UtcNow -ge $script:LongUntil) { try { Stop-ToolTree $p } catch { }; break }
  }
  $script:LongProc = $null
  try { Write-Marker 'tool-done' } catch { }
}

# DISM's answer as an outcome code, from its exit code (design 4.6); the counts
# only refine a clean exit. @{ exit = 8 hex digits or ''; outcome }
function Get-DismOutcome {
  param([int]$Exit, [bool]$TimedOut, [bool]$Started, [int]$Found, [int]$Fixed)
  if (-not $Started) { return @{ exit = ''; outcome = 'failed' } }
  if ($TimedOut) { return @{ exit = ''; outcome = 'timeout' } }
  $hex = '{0:X8}' -f [int]$Exit
  $o = 'failed'
  switch ($hex) {
    # 3010 (0BC2): it worked, and a restart would finish it (/NoRestart). Offline
    # there is nothing to restart, so it is read like 0 (bench step 31 confirms).
    { @('00000000', '00000BC2') -contains $_ } {
      if ($Found -lt 0 -or $Fixed -lt 0) { $o = 'finished' }
      elseif ($Found -eq 0) { $o = 'clean' }
      elseif ($Fixed -ge $Found) { $o = 'repaired' }
      else { $o = 'partly' }
    }
    { @('800F081F', '800F0906', '800F0907') -contains $_ } { $o = 'no-source' }
    { @('800F0831', '80073712') -contains $_ } { $o = 'unfixed' }
    '800F0830' { $o = 'unserviceable' }
    { @('800F0823', '00000032') -contains $_ } { $o = 'version' }
    { @('80070570', '0000045D', '8007045D', '00000015') -contains $_ } { $o = 'io-error' }
    { @('00000070', '80070070') -contains $_ } { $o = 'disk-full' }
  }
  return @{ exit = $hex; outcome = $o }
}

# The last corruption summary written by this run of DISM (design 4.6). DISM's
# own log is read first: it is in this run's new scratch folder, so everything
# in it is from this run. Then the customer's CBS.log (bench step 40 says which
# an offline run writes to), where a block counts only when it is dated from 60
# seconds before DISM started to 2 minutes after it ended (this PC's clock): an
# old block written by a customer PC whose clock was ahead is never taken as
# this run's. When both logs have a block and they disagree, neither is
# believed. @{ found; fixed }, -1 each when not read.
function Read-CbsCounts {
  param([string]$L, [datetime]$StartUtc, [string]$Scratch)
  $since = $StartUtc.ToLocalTime().AddSeconds(-60)
  $until = [DateTime]::UtcNow.ToLocalTime().AddSeconds(120)
  $files = @()
  if ($Scratch) { $files += ,@([IO.Path]::Combine($Scratch, 'dism.log'), [datetime]::MinValue, [datetime]::MaxValue) }
  if ($L -cmatch '^[C-WYZ]\z') { $files += ,@(($L + ':\Windows\Logs\CBS\CBS.log'), $since, $until) }
  $got = New-Object System.Collections.ArrayList
  foreach ($f in $files) {
    $t = $null
    try { $t = Read-LogTail $f[0] ([int64]4194304) 'cbs' 15000 } catch { $t = $null }
    if (-not $t -or $t.state -ne 'ok') { continue }
    $c = ConvertFrom-CbsCountLines @($t.lines) $f[1] $f[2]
    if ($c.found -ge 0 -and $c.fixed -ge 0) { [void]$got.Add($c) }
  }
  if ($got.Count -eq 0) { return @{ found = -1; fixed = -1 } }
  if ($got.Count -gt 1 -and ($got[0].found -ne $got[1].found -or $got[0].fixed -ne $got[1].fixed)) { return @{ found = -1; fixed = -1 } }
  return $got[0]
}

# Pure: the last Detected / Repaired pair dated from Since to Until. A line is
# dated by its own time, or (a summary line, which has none) by s: the time of
# the last line before it that had one. A Repaired total counts only after a
# Detected total of the same block. -1 each when the pair is not complete.
function ConvertFrom-CbsCountLines {
  param($Lines, [datetime]$Since, [datetime]$Until = [datetime]::MaxValue)
  $found = -1; $fixed = -1
  foreach ($x in @($Lines)) {
    if (-not $x) { continue }
    $ln = '' + $x.t
    $st = ''
    $m = [regex]::Match($ln, '^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d),')
    if ($m.Success) { $st = $m.Groups[1].Value }
    elseif (('' + $x.s) -cmatch '^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\z') { $st = '' + $x.s }
    if (-not $st) { continue }
    $at = [datetime]::MinValue
    if (-not [datetime]::TryParseExact($st, 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$at)) { continue }
    if ($at -lt $Since -or $at -gt $Until) { continue }
    $d = [regex]::Match($ln, 'Total Detected Corruption:\s*(\d{1,9})')
    if ($d.Success) { $found = [int][math]::Min(99999, [int64]$d.Groups[1].Value); $fixed = -1; continue }
    $p = [regex]::Match($ln, 'Total Repaired Corruption:\s*(\d{1,9})')
    if ($p.Success -and $found -ge 0) { $fixed = [int][math]::Min(99999, [int64]$p.Groups[1].Value) }
  }
  if ($found -lt 0 -or $fixed -lt 0) { return @{ found = -1; fixed = -1 } }
  return @{ found = $found; fixed = $fixed }
}

# SFC's own log: distinct [SR] lines that could not be repaired, and that were.
# @{ cannot; repaired }, -1 each when the log cannot be read.
function Read-SfcCounts {
  param([string]$LogFile)
  $t = Read-ToolText $LogFile 4194304
  if (-not $t) { return @{ cannot = -1; repaired = -1 } }
  return (ConvertFrom-SfcLog $t)
}

function ConvertFrom-SfcLog {
  param([string]$Text)
  $cant = New-Object 'System.Collections.Generic.HashSet[string]'
  $rep = New-Object 'System.Collections.Generic.HashSet[string]'
  foreach ($ln in @(('' + $Text) -split '[\r\n]+')) {
    $i = $ln.IndexOf('[SR]')
    if ($i -lt 0) { continue }
    $k = $ln.Substring($i).Trim()
    if ($k.IndexOf('Cannot repair member file', [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$cant.Add($k) }
    elseif ($k.IndexOf('Repairing', [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$rep.Add($k) }
  }
  return @{ cannot = [int][math]::Min(99999, $cant.Count); repaired = [int][math]::Min(99999, $rep.Count) }
}

# SFC's answer as an outcome code (design 4.6): its words reduced to letters,
# checked against the counts from its log; disagreement is 'unknown'. With no
# words it recognises (a bench PC in another language, new wording) only a
# "Cannot repair member file" line counts: Windows writes "[SR] Repairing ..."
# while it verifies, before any repair (Microsoft KB 928228), so a repair is
# reported only when SFC's own sentence says so.
function Get-SfcOutcome {
  param([string]$Text, [int]$Cannot, [int]$Repaired, [bool]$TimedOut, [bool]$Started)
  if (-not $Started) { return 'failed' }
  if ($TimedOut) { return 'timeout' }
  $s = (('' + $Text).ToLowerInvariant()) -replace '[^a-z]', ''
  $w = ''
  if ($s.Contains('systemrepairpending')) { $w = 'pending' }
  elseif ($s.Contains('foundcorruptfilesbutwasunabletofix')) { $w = 'unfixed' }
  elseif ($s.Contains('foundcorruptfilesandsuccessfullyrepaired')) { $w = 'fixed' }
  elseif ($s.Contains('didnotfindanyintegrityviolations') -or $s.Contains('foundnointegrityviolations')) { $w = 'clean' }
  elseif ($s.Contains('couldnotperformtherequestedoperation')) { $w = 'failed' }
  if (-not $w) {
    if ($Cannot -gt 0) { return 'unfixed' }
    return 'unknown'
  }
  if ($w -eq 'clean' -and ($Cannot -gt 0 -or $Repaired -gt 0)) { return 'unknown' }
  if ($w -eq 'fixed' -and $Cannot -gt 0) { return 'unknown' }
  if ($w -eq 'unfixed' -and $Cannot -eq 0) { return 'unknown' }
  return $w
}

# Identity, the bench PC's own disk, and BitLocker, from a fresh inventory.
# Used before the ISO, before DISM and again before SFC. @{ code; m; inv }
function Test-FilesTarget {
  param($P, $Ctx)
  $no = { param($c) return @{ code = $c; m = $null; inv = $null } }
  $inv = Get-Inventory
  if (-not $inv) { return (& $no 'changed') }
  if ($inv.code) { return (& $no ('' + $inv.code)) }
  $m = Test-TargetMatch $P $inv $Ctx
  if (-not $m.ok) { return (& $no ('' + $m.code)) }
  # Never the bench PC's own Windows disk (Test-TargetMatch refuses it too).
  if ($m.disk.isSystem -or $m.disk.isBoot) { return (& $no 'protected-disk') }
  $sd = ('' + $Ctx.systemDrive).ToUpper()
  foreach ($d in @($inv.disks)) {
    foreach ($pt in @($d.parts)) {
      if ($sd -and ('' + $pt.letter).ToUpper() -eq $sd -and [int]$d.number -eq [int]$m.disk.number) { return (& $no 'protected-disk') }
    }
  }
  $bl = Get-BitLockerStates
  if ($bl -and $bl.ContainsKey($P.WinLetter) -and $bl[$P.WinLetter] -eq 'locked') { return (& $no 'bitlocker-locked') }
  $cv = Get-ConversionState $P.WinLetter 15000
  if ($cv -ne 'none' -and $cv -ne 'off') { return (& $no 'bitlocker-busy') }
  return @{ code = ''; m = $m; inv = $inv }
}

# Is this drive letter on that disk, by the inventory?
function Test-LetterOnDisk {
  param($Disk, [string]$Letter)
  if (-not $Disk -or -not $Letter) { return $false }
  foreach ($pt in @($Disk.parts)) { if (('' + $pt.letter).ToUpper() -eq $Letter.ToUpper()) { return $true } }
  return $false
}

# The customer's version facts, read again by the engine itself: a copy of the
# SOFTWARE hive in a workspace on the bench PC, loaded, read, unloaded, deleted.
# Then the processor types and the version gate. @{ code; cust; bench; left }
function Read-FilesVersions {
  param([string]$L)
  $r = @{ code = ''; cust = $null; bench = $null; left = $false }
  $ws = ''; $mounted = $false
  try {
    $arch = 'unknown'
    $kh = Read-FileHead ($L + ':\Windows\System32\ntoskrnl.exe') 4096 5000
    if ($kh.state -eq 'ok') { $arch = Get-PeMachineFromBytes $kh.bytes }
    [void](Invoke-CheckTidy)
    if ((Read-RegLines 'HKLM\TMWC_SW' @()).exit -eq 0) { $r.code = 'version-unknown' }
    else {
      $ws = New-CheckWorkspace
      if (-not $ws) { $r.code = 'check-no-temp' }
      else {
        $cfg = $L + ':\Windows\System32\config\'
        $dst = [IO.Path]::Combine($ws, 'SOFTWARE')
        $until = [DateTime]::UtcNow.AddSeconds(60)
        $c = Copy-ForCheck ($cfg + 'SOFTWARE') $dst (Get-CheckBudget $until 0)
        if ($c -ne 'ok') { $r.code = 'version-unknown' }
        else {
          foreach ($lg in @('.LOG1', '.LOG2')) { if (-not $script:CheckGivenUp) { [void](Copy-ForCheck ($cfg + 'SOFTWARE' + $lg) ($dst + $lg) (Get-CheckBudget $until 0)) } }
          if ($script:CheckGivenUp -or (Get-CopyLength $dst) -le 0) { $r.code = 'version-unknown' }
          elseif (-not (Mount-CheckHive 'TMWC_SW' $dst)) { $r.code = 'version-unknown' }
          else {
            $mounted = $true
            $r.cust = Get-OfflineVersion 'TMWC_SW' $L '' $arch 5000
          }
        }
      }
    }
  } catch { $r.code = 'version-unknown' }
  finally {
    if ($mounted) { if (-not (Dismount-CheckHive 'TMWC_SW')) { $r.left = $true } }
    if ($ws) { if (-not (Remove-CheckWorkspace $ws)) { $r.left = $true } }
  }
  if ($r.code) { return $r }
  try { $r.bench = Get-BenchVersion } catch { $r.bench = $null }
  if (-not $r.cust -or -not $r.bench) { $r.code = 'version-unknown'; return $r }
  $ca = '' + $r.cust.arch; $ba = '' + $r.bench.arch
  if (@('x64', 'arm64', 'x86') -notcontains $ca -or @('x64', 'arm64', 'x86') -notcontains $ba) { $r.code = 'version-unknown'; return $r }
  if ($ca -ne $ba) { $r.code = 'arch-unsupported'; return $r }
  if (-not ('' + $r.cust.edition)) { $r.code = 'version-unknown'; return $r }
  switch (Test-VersionGate $r.bench $r.cust) {
    'ok' { }
    'older' { $r.code = 'older-windows' }
    'behind' { $r.code = 'behind-updates' }
    'too-old' { $r.code = 'win-too-old' }
    default { $r.code = 'version-unknown' }
  }
  return $r
}

function New-FilesResult {
  return [ordered]@{ ok = $false; code = ''; stage = 'preflight'
    dism = [ordered]@{ ran = $false; exit = ''; outcome = 'not-run'; found = -1; fixed = -1; mins = 0 }
    sfc = [ordered]@{ ran = $false; exit = ''; outcome = 'not-run'; cannot = -1; repaired = -1; mins = 0 }
    iso = [ordered]@{ build = 0; ubr = 0; lang = ''; sameLevel = $false }
    stopped = $false; wrote = $false; left = $false; tail = [ordered]@{ dism = ''; sfc = '' }; ms = 0 }
}

# Repair Windows files (design 4.5). A refusal sets code and returns; nothing
# leaves past finally, which waits for a running tool, dismounts the ISO if
# this run mounted it, and removes the scratch folder.
function Invoke-RepairFiles {
  param($P, [string]$IsoPath)
  $ctx = $script:Ctx
  $t0 = [DateTime]::UtcNow
  $res = New-FilesResult
  $weMounted = $false; $scratch = ''
  $script:LongProc = $null
  # Once the disk is being changed nothing about telling main may stop the run.
  $say = { param($i, $t) try { Write-Step $i $t } catch { } }
  $mark = { param($t) try { Write-Marker $t } catch { } }
  try {
    # ---- step 1: every gate again, from the disk itself (design 4.3) ----
    & $say 'recheck' 'Checking the drive is still the same one'
    if (-not $ctx.admin) { $res.code = 'not-admin'; return $res }
    if ($ctx.mode -ne 'bench') { $res.code = 'files-bench-only'; return $res }
    if ($P.WinLetter -cnotmatch '^[C-WYZ]\z' -or -not (Test-IsoPathArg $IsoPath)) { $res.code = 'bad-args'; return $res }
    $L = $P.WinLetter
    # Cheap and harmless, so read first; reported in the design's order (after 2-9).
    $hasDism = [bool](Test-ToolPresent 'dism.exe'); $hasSfc = [bool](Test-ToolPresent 'sfc.exe')
    $g = Test-FilesTarget $P $ctx
    if ($g.code) { $res.code = $g.code; return $res }
    $m = $g.m; $disk = [int]$m.disk.number
    $hv = @{ state = 'unknown'; pct = -1 }
    try { $hr = Read-DiskHealth ([int[]]@($disk)); if ($hr -and $hr.ContainsKey('' + $disk)) { $hv = Get-HealthVerdict $hr['' + $disk] } } catch { }
    if ($hv.state -eq 'failing') { $res.code = 'drive-failing'; return $res }
    $wf = Get-WinFiles $L
    if (-not $wf -or -not $wf.system) { $res.code = 'source-missing'; return $res }
    $ver = Read-FilesVersions $L
    if ($ver.left) { $res.left = $true }
    if ($ver.code) { $res.code = $ver.code; return $res }
    $cust = $ver.cust
    $hs = Get-HibernateState $L
    if ($hs -eq 'yes') { $res.code = 'hibernated'; return $res }
    if ($hs -ne 'no') { $res.code = 'hibernate-unsure'; return $res }
    # The dirty flag refuses only when it is known to be set (design 4.3).
    if ((Get-DirtyState $L 15000) -eq 'yes') { $res.code = 'dirty-volume'; return $res }
    $wfree = [int64]-1
    try { if ($null -ne $m.win.free) { $wfree = [int64]$m.win.free } } catch { }
    if ($wfree -lt $script:FilesMinFree) { $res.code = 'low-space-disk'; return $res }
    $bfree = [int64](Get-WorkspaceFree (Get-CheckTempRoot))
    if ($bfree -lt $script:FilesMinFree) { $res.code = 'low-space-bench'; return $res }
    if (-not $hasDism) { $res.code = 'no-dism'; return $res }
    if (-not $hasSfc) { $res.code = 'no-sfc'; return $res }
    if (Test-CancelRequested) { $res.code = 'cancelled'; $res.stopped = $true; return $res }

    # ---- step 2: the ISO, mounted read-only ----
    $res.stage = 'iso'
    & $say 'iso' 'Opening the Windows ISO'
    if (-not (Test-IsoFile $IsoPath)) { $res.code = 'iso-missing'; return $res }
    if ((Test-IsoLinked $IsoPath) -ne 'no') { $res.code = 'iso-linked'; return $res }
    $il = $IsoPath.Substring(0, 1).ToUpper()
    if ($il -eq $L -or (Test-LetterOnDisk $m.disk $il)) { $res.code = 'iso-on-target'; return $res }
    $idn = Get-IsoDiskNumber $il
    if ($idn -eq $disk) { $res.code = 'iso-on-target'; return $res }
    if ($idn -lt 0) { $res.code = 'iso-missing'; return $res }
    if (Test-CancelRequested) { $res.code = 'cancelled'; $res.stopped = $true; return $res }
    $ist = Get-IsoImage $IsoPath
    if ($ist -eq 'unknown') { $res.code = 'iso-missing'; return $res }
    if ($ist -eq 'detached') {
      # Told to main first, so a killed run still has its ISO dismounted.
      & $mark 'iso-mounted'
      $weMounted = $true
      $script:IsoMountTimedOut = $false
      # Windows refuses to open some ISO files (damaged, or a download it will
      # not mount): that is not the same as the file being gone.
      if (-not (Mount-IsoReadOnly $IsoPath)) { $res.code = 'iso-no-mount'; return $res }
    }
    $M = ''
    $until = [DateTime]::UtcNow.AddSeconds(30)
    for ($i = 0; $i -lt 20 -and -not $M; $i++) {
      $M = Get-IsoLetter $IsoPath
      if ($M -or [DateTime]::UtcNow -ge $until) { break }
      Wait-Ms 300
    }
    if (-not $M) { $res.code = 'iso-missing'; return $res }
    if ($M -eq $L -or (Test-LetterOnDisk $m.disk $M)) { $res.code = 'iso-on-target'; return $res }
    if ($M -cnotmatch '^[C-WYZ]\z') { $res.code = 'iso-missing'; return $res }
    $mdn = Get-IsoDiskNumber $M
    if ($mdn -ge 0 -and $mdn -eq $disk) { $res.code = 'iso-on-target'; return $res }
    $imf = Get-IsoImageFile $M
    if ($imf.kind -eq 'swm') { $res.code = 'split-image'; return $res }
    if (@('wim', 'esd') -notcontains $imf.kind) { $res.code = 'no-image-file'; return $res }
    $pick = Select-RepairIndex @(Read-WimXmlForRepair $imf.path) $cust
    if (-not $pick) { $res.code = 'no-source-edition'; return $res }
    $res.iso.build = [int]$pick.build
    $res.iso.ubr = [int][math]::Max(0, [int]$pick.ubr)
    $res.iso.lang = $(if (('' + $pick.lang) -cmatch '^[a-z]{2}-[A-Z]{2}\z') { '' + $pick.lang } else { '' })
    $res.iso.sameLevel = ([int]$pick.build -eq [int]$cust.build -and [int]$pick.ubr -eq [int]$cust.ubr)

    # ---- step 3: last checks before anything is written ----
    if (Test-CancelRequested) { $res.code = 'cancelled'; $res.stopped = $true; return $res }
    $g2 = Test-FilesTarget $P $ctx
    if ($g2.code) { $res.code = $g2.code; return $res }
    if ([int]$g2.m.disk.number -ne $disk) { $res.code = 'changed'; return $res }
    $scratch = New-FilesScratch
    if (-not $scratch) { $res.code = 'check-no-temp'; return $res }
    $sl = ''
    if ($scratch -cmatch '^([A-Za-z]):\\') { $sl = $Matches[1].ToUpper() }
    if (-not $sl -or $sl -eq $L -or $sl -eq $M -or (Test-LetterOnDisk $g2.m.disk $sl)) { $res.code = 'check-no-temp'; return $res }
    $dargs = @(Get-DismArgs $L $M $imf.kind $pick.index $scratch)
    $sargs = @(Get-SfcArgs $L $scratch)
    if ($dargs.Count -eq 0 -or $sargs.Count -eq 0) { $res.code = 'bad-args'; return $res }
    if (Test-CancelRequested) { $res.code = 'cancelled'; $res.stopped = $true; return $res }

    # ---- step 4: DISM (from here on the customer's disk is being changed) ----
    $res.stage = 'dism'
    & $mark 'writing'
    $script:Writing = $true
    $res.wrote = $true
    & $say 'dism' 'Mending the store of Windows parts'
    $dStart = [DateTime]::UtcNow
    $t = Invoke-NativeLong 'dism.exe' $dargs $scratch 'dism' $script:FilesLimitSec
    $res.dism.ran = [bool]$t.started
    $res.dism.mins = [int][math]::Max(0, [math]::Min(999, [int]$t.minutes))
    $cn = @{ found = -1; fixed = -1 }
    if ($t.started -and -not $t.timedOut -and @(0, 3010) -contains [int]$t.exit) { try { $cn = Read-CbsCounts $L $dStart $scratch } catch { } }
    $o = Get-DismOutcome ([int]$t.exit) ([bool]$t.timedOut) ([bool]$t.started) ([int]$cn.found) ([int]$cn.fixed)
    $res.dism.exit = $o.exit; $res.dism.outcome = $o.outcome
    $res.dism.found = [int]$cn.found; $res.dism.fixed = [int]$cn.fixed
    try { $res.tail.dism = Read-ToolTail $t.outFile } catch { }

    # ---- step 5: between the tools ----
    $sfcOk = @('clean', 'repaired', 'partly', 'finished', 'no-source') -contains $res.dism.outcome
    if (Test-StopRequested) { $res.stopped = $true; $res.sfc.outcome = 'stopped' }
    elseif ($sfcOk) {
      $g3 = Test-FilesTarget $P $ctx
      if ($g3.code) { $res.code = $g3.code }
      elseif ([int]$g3.m.disk.number -ne $disk) { $res.code = 'changed' }
      else {
        & $say 'sfc' 'Putting back damaged system files'
        if (Test-StopRequested) { $res.stopped = $true; $res.sfc.outcome = 'stopped' }
        else {
          # ---- step 6: SFC ----
          $res.stage = 'sfc'
          $t2 = Invoke-NativeLong 'sfc.exe' $sargs $scratch 'sfc' $script:FilesLimitSec
          $res.sfc.ran = [bool]$t2.started
          $res.sfc.mins = [int][math]::Max(0, [math]::Min(999, [int]$t2.minutes))
          if ($t2.started -and -not $t2.timedOut) { $res.sfc.exit = '{0:X8}' -f [int]$t2.exit }
          $sc = @{ cannot = -1; repaired = -1 }
          $text = ''
          if ($t2.started) {
            try { $sc = Read-SfcCounts ([IO.Path]::Combine($scratch, 'sfc.log')) } catch { }
            try { $text = Read-ToolText $t2.outFile } catch { }
          }
          $res.sfc.cannot = [int]$sc.cannot; $res.sfc.repaired = [int]$sc.repaired
          $res.sfc.outcome = Get-SfcOutcome $text ([int]$sc.cannot) ([int]$sc.repaired) ([bool]$t2.timedOut) ([bool]$t2.started)
          try { $res.tail.sfc = Read-ToolTail $t2.outFile } catch { }
          $res.stage = 'done'
        }
      }
    }
    if ($res.stopped -and -not $res.code) { $res.stage = 'done' }
  } catch {
    if (-not $res.code) { $res.code = 'engine-error' }
  } finally {
    # A tool still running (an exception above) is waited for before anything it
    # reads from is taken away.
    Wait-LongProc
    if ($res.stage -ne 'preflight' -or $weMounted -or $scratch) { & $say 'tidy' 'Closing the ISO and tidying up' }
    if ($weMounted) {
      $rel = $false
      for ($k = 0; $k -lt 2 -and -not $rel; $k++) {
        try { $rel = [bool](Dismount-IsoImage $IsoPath) } catch { $rel = $false }
        if (-not $rel -and $k -eq 0) { Wait-Ms 2000 }
      }
      # A mount that never happened, or one already let go, needs nothing.
      if (-not $rel) { try { $rel = ((Get-IsoImage $IsoPath) -eq 'detached') } catch { $rel = $false } }
      # A mount that gave up waiting may still finish after this: never call that
      # one released. Main dismounts it again once this engine has ended.
      if ($script:IsoMountTimedOut) { $rel = $false }
      if ($rel) { & $mark 'iso-released' } else { $res.left = $true }
    }
    if ($scratch) {
      $gone = $false
      try { $gone = [bool](Remove-FilesScratch $scratch) } catch { $gone = $false }
      if (-not $gone) { $res.left = $true }
    }
    $res.ok = ($res.code -eq '')
    $res.ms = [int][math]::Round(([DateTime]::UtcNow - $t0).TotalMilliseconds)
  }
  return $res
}

function Get-CopyLength {
  param([string]$Path)
  try { return [int64](New-Object IO.FileInfo($Path)).Length } catch { return [int64]-1 }
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

function Write-JsonOut {
  param($Obj)
  $j = $Obj | ConvertTo-Json -Depth 10 -Compress
  $j = [regex]::Replace($j, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [Console]::Out.WriteLine($j)
}

# A health read that was given up on (Read-DiskHealth) can still be stuck in a
# driver or WMI call on its own thread, and PowerShell waits for that thread before
# the process ends, which would hold up the app (or the console window) long after
# the answer was written. So once the answer is out, end the process here.
function Stop-IfReadLeftBehind {
  if (-not $script:HealthGivenUp -and -not $script:RefreshGivenUp -and -not $script:CheckGivenUp -and -not $script:CheckThreadLeft) { return }
  try { [Console]::Out.Flush(); [Console]::Error.Flush() } catch { }
  [Environment]::Exit(0)
}

function Invoke-Main {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $root = '' + $env:SystemRoot
  if (-not $root) { Write-JsonOut ([ordered]@{ ok = $false; code = 'no-systemroot' }); return }
  $script:Sys32 = [IO.Path]::Combine($root, 'System32')
  if ($BackupRoot -and $BackupRoot -notmatch '^[A-Za-z]:\\[^"*?<>|]*$') { Write-JsonOut ([ordered]@{ ok = $false; code = 'bad-args' }); return }
  if ($CancelFile -and $CancelFile -notmatch '^[A-Za-z]:\\[^"*?<>|]*$') { Write-JsonOut ([ordered]@{ ok = $false; code = 'bad-args' }); return }
  if ($Mode -eq 'repairfiles' -and -not (Test-IsoPathArg $IsoPath)) { Write-JsonOut ([ordered]@{ ok = $false; code = 'bad-args' }); return }
  $r = $null; $consoleDone = $false
  try {
    $script:Ctx = Get-EnvInfo
    switch ($Mode) {
      'scan' { $r = Invoke-Scan }
      'run' { $p = Get-RunParams; if (-not (Test-RunParams $p) -or -not $BackupRoot) { $r = [ordered]@{ ok = $false; code = 'bad-args' } } elseif ((Enter-EngineLock 0) -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } } else { $r = Invoke-Repair $p 'run' } }
      'format' { $p = Get-RunParams; if (-not (Test-RunParams $p) -or -not $BackupRoot) { $r = [ordered]@{ ok = $false; code = 'bad-args' } } elseif ((Enter-EngineLock 0) -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } } else { $r = Invoke-Repair $p 'format' } }
      # A run that was just killed (timeout) may take a few seconds to let go.
      'cleanup' { if ((Enter-EngineLock 10000) -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy'; removed = $false } } else { $r = Invoke-Cleanup $Letter $VolumeGuid } }
      'console' { Invoke-Console; $consoleDone = $true }
      # Check this Windows: the same arguments as run; bench only; the stick's
      # engine lock and the bench-wide mutex for the whole check.
      'check' {
        $p = Get-RunParams
        if (-not (Test-RunParams $p) -or -not $BackupRoot) { $r = [ordered]@{ ok = $false; code = 'bad-args' } }
        elseif ($script:Ctx.mode -ne 'bench') { $r = [ordered]@{ ok = $false; code = 'check-bench-only' } }
        else {
          $lk = Enter-EngineLock 0
          if ($lk -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } }
          elseif ($lk -ne 'ok') { $r = [ordered]@{ ok = $false; code = 'no-lock' } }
          else {
            $mx = Enter-CheckMutex
            if ($mx -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } }
            elseif ($mx -ne 'ok') { $r = [ordered]@{ ok = $false; code = 'no-lock' } }
            else { $r = Invoke-Check $p }
          }
        }
      }
      # Repair Windows files: the same arguments as run plus -IsoPath; bench
      # only; the stick's engine lock (none refuses too: the lock is held for
      # the whole run) and the bench-wide mutex, both released below.
      'repairfiles' {
        $p = Get-RunParams
        if (-not (Test-RunParams $p) -or -not $BackupRoot -or -not $CancelFile) { $r = [ordered]@{ ok = $false; code = 'bad-args' } }
        elseif ($script:Ctx.mode -ne 'bench') { $r = [ordered]@{ ok = $false; code = 'files-bench-only' } }
        else {
          $lk = Enter-EngineLock 0
          if ($lk -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } }
          elseif ($lk -ne 'ok') { $r = [ordered]@{ ok = $false; code = 'no-lock' } }
          else {
            $mx = Enter-CheckMutex
            if ($mx -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } }
            elseif ($mx -ne 'ok') { $r = [ordered]@{ ok = $false; code = 'no-lock' } }
            else { $r = Invoke-RepairFiles $p $IsoPath }
          }
        }
      }
      'checktidy' {
        if ((Enter-EngineLock 10000) -eq 'busy') { $r = [ordered]@{ ok = $false; code = 'busy' } }
        elseif ((Enter-CheckMutex) -ne 'ok') { $r = [ordered]@{ ok = $false; code = 'busy' } }
        else { $r = Invoke-CheckTidy }
      }
      default { $r = [ordered]@{ ok = $false; code = 'bad-args' } }
    }
  } catch {
    $r = [ordered]@{ ok = $false; code = 'engine-error' }
  } finally {
    Exit-CheckMutex
    Exit-EngineLock
  }
  if (-not $consoleDone) { Write-JsonOut $r }
  Stop-IfReadLeftBehind
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-Main }
