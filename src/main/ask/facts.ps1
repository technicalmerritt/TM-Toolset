# TM Toolset - Ask Claude: the facts about this PC that go with a question.
# Read-only. ASCII-only; plain arrays.
#
# Two parts come back:
#   the facts    make, model, Windows, processor, memory, BIOS, and the state of
#                UEFI, Secure Boot, TPM, BitLocker and Safe Mode. Each state has
#                its own "unknown", so a reading that failed is never taken for
#                "off" or "not there".
#   private      this PC's name, account names, work domain, serial numbers and
#                network addresses. Main uses them ONLY to find and remove them from the
#                text. They are never sent, shown or logged. private.complete is
#                false when the PC name or the account list could not be read, and main
#                then refuses. private.unread names anything else that could not be
#                read, which the preview tells the technician.
#
# BitLocker is status only: it asks for the protection and conversion status and
# nothing else, so no key protector or recovery key is ever loaded.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
trap { try { [Console]::Out.WriteLine('{"ok":false,"error":"facts-failed"}') } catch { }; exit 0 }

# Control characters out, everything else (accents too) kept.
function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[\x00-\x1F\x7F-\x9F]', ' ').Trim() }
function Step { param([string]$m) try { [Console]::Error.WriteLine('@@STEP@@' + $m) } catch { } }

function Get-One { param([string]$Class) try { return @(Get-CimInstance -ClassName $Class -ErrorAction Stop)[0] } catch { return $null } }

# A registry value, or $null when it is not there or cannot be read.
function Get-Reg { param([string]$Path, [string]$Name)
  try { return (Get-ItemProperty -Path $Path -Name $Name -ErrorAction Stop).$Name } catch { return $null }
}

# 'none' | 'minimal' | 'network' | 'unknown'
function Get-SafeModeState {
  try {
    if (-not (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control' -ErrorAction Stop)) { return 'unknown' }
    if (-not (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\SafeBoot\Option' -ErrorAction Stop)) { return 'none' }
  } catch { return 'unknown' }
  $v = Get-Reg 'HKLM:\SYSTEM\CurrentControlSet\Control\SafeBoot\Option' 'OptionValue'
  if ($v -eq 1) { return 'minimal' }
  if ($v -eq 2) { return 'network' }
  return 'unknown'
}

# @{ uefi = yes|no|unknown; secureBoot = on|off|unknown }
function Get-Firmware {
  try {
    if (Confirm-SecureBootUEFI -ErrorAction Stop) { return @{ uefi = 'yes'; secureBoot = 'on' } }
    return @{ uefi = 'yes'; secureBoot = 'off' }
  } catch { }
  # The command failed: a legacy BIOS, or it is not available (Safe Mode, no admin rights).
  $uefi = 'unknown'
  $fw = Clean $env:firmware_type
  $pe = Get-Reg 'HKLM:\SYSTEM\CurrentControlSet\Control' 'PEFirmwareType'
  if ($fw -eq 'UEFI' -or $pe -eq 2) { $uefi = 'yes' }
  elseif ($fw -eq 'Legacy' -or $pe -eq 1) { $uefi = 'no' }
  # A legacy BIOS has no Secure Boot at all, so it is off there.
  if ($uefi -eq 'no') { return @{ uefi = 'no'; secureBoot = 'off' } }
  $sb = Get-Reg 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State' 'UEFISecureBootEnabled'
  $state = 'unknown'
  if ($sb -eq 1) { $state = 'on' } elseif ($null -ne $sb -and $sb -eq 0) { $state = 'off' }
  return @{ uefi = $uefi; secureBoot = $state }
}

# 'on' | 'off' (there, but switched off) | 'none' | 'unknown'
function Get-TpmState { param([string]$SafeMode)
  $t = @()
  try { $t = @(Get-CimInstance -Namespace 'root\cimv2\security\microsofttpm' -ClassName Win32_Tpm -ErrorAction Stop) } catch { return 'unknown' }
  if ($t.Count -eq 0 -or $null -eq $t[0]) {
    # Safe Mode may not load the TPM driver, so "nothing found" proves nothing there.
    if ($SafeMode -eq 'none') { return 'none' }
    return 'unknown'
  }
  $e = $t[0].IsEnabled_InitialValue
  if ($null -eq $e) { return 'unknown' }
  if ($e) { return 'on' }
  return 'off'
}

# The Windows drive: 'on' | 'suspended' (encrypted, protection off) | 'off' (not encrypted) | 'unknown'
function Get-BitLockerState {
  $v = $null
  try {
    $drive = Clean $env:SystemDrive
    if ($drive -notmatch '^[A-Za-z]:$') { return 'unknown' }
    $v = @(Get-CimInstance -Namespace 'root\cimv2\Security\MicrosoftVolumeEncryption' -ClassName Win32_EncryptableVolume -Filter ("DriveLetter='" + $drive + "'") -ErrorAction Stop)[0]
  } catch { return 'unknown' }
  if ($null -eq $v -or $null -eq $v.ProtectionStatus) { return 'unknown' }
  if ([int]$v.ProtectionStatus -eq 1) { return 'on' }
  if ([int]$v.ProtectionStatus -ne 0) { return 'unknown' }
  # Protection is off. That is also what a suspended drive says, so ask how much is encrypted.
  try {
    $c = Invoke-CimMethod -InputObject $v -MethodName GetConversionStatus -ErrorAction Stop
    if ($null -eq $c -or $null -eq $c.ReturnValue -or [int64]$c.ReturnValue -ne 0 -or $null -eq $c.ConversionStatus) { return 'unknown' }
    if ([int]$c.ConversionStatus -eq 0) { return 'off' }
    return 'suspended'
  } catch { return 'unknown' }
}

# Serial numbers makers leave as a filler are not this PC's own.
function Test-RealId { param([string]$s)
  if ($s.Length -lt 4) { return $false }
  if ($s -match '^(0+|F+|[0\-]+|[F\-]+|1234567890?|none|n/a|unknown|invalid|not (specified|applicable|available)|default string|system serial number|chassis serial number|base board serial number|to be filled by o\.?e\.?m\.?|o\.?e\.?m\.?)$') { return $false }
  return $true
}

Step 'Reading this PC'
$cs   = Get-One 'Win32_ComputerSystem'
$os   = Get-One 'Win32_OperatingSystem'
$bios = Get-One 'Win32_BIOS'
$cpu  = Get-One 'Win32_Processor'
$csp  = Get-One 'Win32_ComputerSystemProduct'
$bb   = Get-One 'Win32_BaseBoard'
$enc  = Get-One 'Win32_SystemEnclosure'
$nt   = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'

$o = [ordered]@{ ok = $true }
$o.make = Clean $cs.Manufacturer
$o.model = Clean $cs.Model
$o.productNumber = Clean $cs.SystemSKUNumber
$name = Clean $os.Caption
$dv = Clean (Get-Reg $nt 'DisplayVersion')
if ($name -and $dv) { $name = $name + ' ' + $dv }
$o.osName = $name
$build = Clean $os.BuildNumber
$ubr = Get-Reg $nt 'UBR'
if ($build -and $null -ne $ubr) { $build = $build + '.' + $ubr }
$o.osBuild = $build
$o.cpu = ((Clean $cpu.Name) -replace '\s+', ' ')
$ram = $null
try { $sum = 0.0; foreach ($m in @(Get-CimInstance -ClassName Win32_PhysicalMemory -ErrorAction Stop)) { $sum += [double]$m.Capacity }; if ($sum -gt 0) { $ram = [int][math]::Round($sum / 1GB) } } catch { }
try { if (-not $ram -and $cs.TotalPhysicalMemory) { $ram = [int][math]::Round([double]$cs.TotalPhysicalMemory / 1GB) } } catch { }
$o.ramGB = $ram
$o.biosVersion = Clean $bios.SMBIOSBIOSVersion
$rel = ''
try { if ($bios.ReleaseDate) { $rel = ([datetime]$bios.ReleaseDate).ToString('yyyy-MM-dd', [System.Globalization.CultureInfo]::InvariantCulture) } } catch { }
$o.biosDate = $rel

Step 'Reading the BIOS, TPM and BitLocker state'
$safe = Get-SafeModeState
$fw = Get-Firmware
$o.uefi = $fw.uefi
$o.secureBoot = $fw.secureBoot
$o.tpm = Get-TpmState $safe
$o.bitlocker = Get-BitLockerState
$o.safeMode = $safe

Step 'Reading the names to leave out'
# complete: the PC name and the account list were read. Without them nothing is sent.
# unread: other names that could not be read. The question can still go, and the
# preview asks the technician to look for them.
$complete = $true
$unread = @()
$pc = Clean $env:COMPUTERNAME
if (-not $pc) { $pc = Clean $cs.Name }
if (-not $pc) { $complete = $false }

$accounts = @()
# Every account with a folder on this PC, from Windows' own list (this works in
# Safe Mode and covers work and school accounts).
try {
  foreach ($p in @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList' -ErrorAction Stop)) {
    if ($p.PSChildName -notmatch '^S-1-(5-21|12-1)-') { continue }
    $path = Clean (Get-ItemProperty -LiteralPath $p.PSPath -ErrorAction Stop).ProfileImagePath
    if ($path) { $accounts += ($path -split '[\\/]')[-1] }
  }
} catch { $complete = $false }
# The names people see: the account and its full name.
try {
  foreach ($u in @(Get-CimInstance -ClassName Win32_UserAccount -Filter 'LocalAccount=True' -ErrorAction Stop)) { $accounts += (Clean $u.Name); $accounts += (Clean $u.FullName) }
} catch { $unread += 'people' }
$accounts += Clean $env:USERNAME
# The registered owner is often the maker or a filler, which is not a name.
$owner = Clean (Get-Reg $nt 'RegisteredOwner')
if ($owner -and $owner -notmatch '^(windows user|user|owner|admin|administrator|microsoft|windows|hp|hewlett-packard|dell|lenovo|acer|asus|n/a|none|unknown)$') { $accounts += $owner }
$accounts = @($accounts | Where-Object { $_ } | Sort-Object -Unique)

# The work domain (or workgroup) often carries the business name. The app may be
# run from a local account, so the last sign-in is asked as well as this one.
$domains = @()
if ($null -eq $cs) { $unread += 'domain' }
$domains += Clean $cs.Domain
$domains += Clean $env:USERDOMAIN
$domains += Clean $env:USERDNSDOMAIN
$domains += Clean (Get-Reg 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' 'DefaultDomainName')
foreach ($n in @('LastLoggedOnUser', 'LastLoggedOnSAMUser')) {
  $last = Clean (Get-Reg 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI' $n)
  if ($last -match '^([^\\]+)\\') { $domains += $matches[1] }
}
$domains = @($domains | Where-Object { $_ -and $_ -ne '.' -and $_ -ne $pc -and $_ -ne 'WORKGROUP' } | Sort-Object -Unique)

$serials = @((Clean $bios.SerialNumber), (Clean $bb.SerialNumber), (Clean $enc.SerialNumber), (Clean $csp.IdentifyingNumber), (Clean $csp.UUID))
if ($null -eq $bios -or $null -eq $csp) { $unread += 'serials' }
try { foreach ($d in @(Get-CimInstance -ClassName Win32_DiskDrive -ErrorAction Stop)) { $serials += (Clean $d.SerialNumber) } } catch { $unread += 'serials' }
$serials = @($serials | Where-Object { $_ -and (Test-RealId $_) } | Sort-Object -Unique)

$macs = @()
try { foreach ($n in @(Get-CimInstance -ClassName Win32_NetworkAdapter -ErrorAction Stop)) { if ($n.MACAddress) { $macs += (Clean $n.MACAddress) } } } catch { }   # any address in this form is taken out by its pattern
$macs = @($macs | Sort-Object -Unique)

# A maker that puts the serial number in the product number: leave it out.
if ($serials -contains $o.productNumber) { $o.productNumber = '' }

$o.private = [ordered]@{ complete = $complete; unread = @($unread | Select-Object -Unique); pcName = $pc; accounts = @($accounts); domains = @($domains); serials = @($serials); macs = @($macs) }
$o | ConvertTo-Json -Depth 5 -Compress
