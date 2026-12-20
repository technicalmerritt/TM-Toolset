# TM Toolset - Scam recovery: a fake Windows 11 PC with nothing wrong with it.
# TEST CODE, never shipped and never run by the app. Synthetic data only: the
# account (Sam Carter), the PC name (DESKTOP-7Q2K) and every value are made up.
#
# Every check should come back 'ok', or 'empty' where nothing is the honest
# answer (no exclusions, no Defender events since the date, no blocked
# programs, nothing in the Recycle Bin since the date, no devices off).
# Other fixtures start from this one and change only what they are about.

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$HKU  = 'HKU\' + $Sid
$Old  = '2025-06-01T09:00:00Z'   # long before the call

# ---------- Windows itself ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{
  ProductName = 'Windows 10 Home'; EditionID = 'Core'; DisplayVersion = '24H2'; CurrentBuildNumber = '26100'; UBR = 2605; InstallationType = 'Client'
}
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy' @{ SkuPolicyRequired = 0; VerifiedAndReputablePolicyState = 0 } $Old

# The account: its ProfileList entry, its folder, and its hive (loaded: signed in).
Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid) @{ ProfileImagePath = $Prof } $Old
Add-FakeDir $Prof
Add-FakeKey ($HKU + '\Software\Microsoft\Windows\CurrentVersion\Explorer') $null $Old
Add-FakeKey ($HKU + '\Control Panel\Mouse') @{ SwapMouseButtons = '0' } $Old
Add-FakeKey ($HKU + '\Control Panel\Desktop') @{ WallPaper = 'C:\Windows\web\wallpaper\Windows\img0.jpg' } $Old
Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced') @{ HideIcons = 0 } $Old
Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Edge\SmartScreenEnabled') @{ '' = 1 } $Old

# ---------- Microsoft Defender, in charge and healthy ----------
$global:TmFake.MpStatus = @{
  AMServiceEnabled = $true; AntivirusEnabled = $true; RealTimeProtectionEnabled = $true; BehaviorMonitorEnabled = $true
  IoavProtectionEnabled = $true; IsTamperProtected = $true; AMRunningMode = 'Normal'; AntivirusSignatureAge = 0
}
# Get-MpPreference gives null, not an empty list, for a kind with no exclusions.
$global:TmFake.MpPref = @{
  DisableRealtimeMonitoring = $false; PUAProtection = 1
  ExclusionPath = $null; ExclusionProcess = $null; ExclusionExtension = $null; ExclusionIpAddress = $null
}
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows Defender' @{ PUAProtection = 1 } $Old
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows Defender\Real-Time Protection' @{ DisableRealtimeMonitoring = 0 } $Old
foreach ($k in @('Paths', 'Processes', 'Extensions', 'IpAddresses')) { Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\' + $k) $null $Old }
Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender' $null $Old
$DefLog = 'Microsoft-Windows-Windows Defender/Operational'
# Defender's log reaches back to October; nothing of note since the call.
Add-FakeEvent $DefLog 'Microsoft-Windows-Windows Defender' 1150 '2026-10-01T08:00:00Z'
Add-FakeEvent $DefLog 'Microsoft-Windows-Windows Defender' 2000 '2026-12-15T08:00:00Z'

[void]$global:TmFake.Av.Add(@{ displayName = 'Windows Defender'; instanceGuid = '{D68DDC3A-831F-4fae-9E44-DA132C1ACF46}'; productState = 397568
  pathToSignedProductExe = 'windowsdefender://'; pathToSignedReportingExe = '%ProgramFiles%\Windows Defender\MsMpeng.exe' })
Add-FakeEvent 'Application' 'Windows Error Reporting' 1001 '2026-09-01T08:00:00Z'
Add-FakeEvent 'Application' 'SecurityCenter' 15 '2026-11-02T08:00:00Z' @('Windows Defender', 'SECURITY_PRODUCT_STATE_ON')
Add-FakeEvent 'Application' 'SecurityCenter' 15 '2026-12-18T07:31:00Z' @('Windows Defender', 'SECURITY_PRODUCT_STATE_ON')

# ---------- Windows Update: not paused, no policies ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' @{ ActiveHoursStart = 8; ActiveHoursEnd = 17 } $Old

# ---------- Services ----------
# Name, start (0-4), delayed, WMI state. sshd is not installed.
$svcs = @(
  @('WinDefend', 2, 0, 'Running'), @('wscsvc', 2, 1, 'Running'), @('SecurityHealthService', 3, 0, 'Running'), @('mpssvc', 2, 0, 'Running')
  @('BFE', 2, 0, 'Running'), @('wuauserv', 3, 0, 'Stopped'), @('UsoSvc', 2, 1, 'Running'), @('WaaSMedicSvc', 3, 0, 'Stopped')
  @('BITS', 3, 0, 'Stopped'), @('EventLog', 2, 0, 'Running'), @('VSS', 3, 0, 'Stopped'), @('Schedule', 2, 0, 'Running')
  @('TermService', 3, 0, 'Stopped'), @('RemoteRegistry', 4, 0, 'Stopped'), @('WinRM', 3, 0, 'Stopped')
)
foreach ($s in $svcs) {
  Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Services\' + $s[0]) @{ Start = $s[1]; DelayedAutostart = $s[2] } $Old
  [void]$global:TmFake.Services.Add(@{ Name = $s[0]; State = $s[3] })
}
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\TermService\Parameters' @{ ServiceDll = '%SystemRoot%\System32\termsrv.dll' } $Old @{ ServiceDll = 'ExpandString' }
Add-FakeEvent 'System' 'EventLog' 6005 '2026-08-01T08:00:00Z'
# Windows Update changing its own start type, long ago: param4 is the service's key name.
Add-FakeEvent 'System' 'Service Control Manager' 7040 '2026-11-20T03:00:00Z' @('Background Intelligent Transfer Service', 'auto start', 'demand start', 'BITS') @{ param1 = 'Background Intelligent Transfer Service'; param2 = 'auto start'; param3 = 'demand start'; param4 = 'BITS' }

# ---------- Remote access: Remote Desktop off ----------
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Terminal Server' @{ fDenyTSConnections = 1 } $Old
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' @{ PortNumber = 3389; UserAuthentication = 1 } $Old
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Remote Assistance' @{ fAllowToGetHelp = 1; fAllowFullControl = 0 } $Old

# ---------- Firewall: on for all three ----------
foreach ($p in @('Domain', 'Private', 'Public')) {
  [void]$global:TmFake.Firewall.Add(@{ Name = $p; Enabled = 'True'; DefaultInboundAction = 'Block'; DefaultOutboundAction = 'Allow' })
}
foreach ($k in @('DomainProfile', 'StandardProfile', 'PublicProfile')) {
  Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\' + $k) @{ EnableFirewall = 1 } $Old
}

# ---------- SmartScreen, UAC, lock-in ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer' @{ SmartScreenEnabled = 'Warn' } $Old
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' @{
  EnableLUA = 1; ConsentPromptBehaviorAdmin = 5; ConsentPromptBehaviorUser = 3; PromptOnSecureDesktop = 1; LegalNoticeCaption = ''; LegalNoticeText = ''
} $Old
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer' @{ NoDriveTypeAutoRun = 145 } $Old
Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer') $null $Old
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Keyboard Layout' $null $Old

# ---------- Blocked programs: Windows' own debugger-less entries ----------
foreach ($root in @('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options', 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows NT\CurrentVersion\Image File Execution Options')) {
  Add-FakeKey ($root + '\DllNXOptions') @{ 'mscoree.dll' = 1 } $Old
  Add-FakeKey ($root + '\winword.exe') @{ UseLargePages = 0 } $Old
}

# ---------- Sign-in screen and recovery ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' @{ Shell = 'explorer.exe'; Userinit = 'C:\Windows\system32\userinit.exe,'; LegalNoticeCaption = ''; LegalNoticeText = '' } $Old
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\OEMInformation' @{ Manufacturer = 'Contoso Computers'; SupportURL = 'https://support.contoso.example' } $Old
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Lsa' @{ LsaPid = 728 } $Old
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' @{ RPSessionInterval = 1 } $Old

# ---------- Start-up settings ----------
$global:TmFake.Bcd = @{ code = 0; lines = @(
  'Windows Boot Loader', '-------------------', 'identifier              {current}', 'device                  partition=C:',
  'path                    \WINDOWS\system32\winload.efi', 'description             Windows 11', 'locale                  en-GB',
  'recoverysequence        {11111111-2222-4333-8444-555555555555}', 'displaymessageoverride  Recovery', 'recoveryenabled         Yes',
  'isolatedcontext         Yes', 'allowedinmemorysettings 0x15000075', 'osdevice                partition=C:', 'systemroot              \WINDOWS',
  'resumeobject            {11111111-2222-4333-8444-666666666666}', 'nx                      OptIn', 'bootmenupolicy          Standard'
) }
Add-FakeFile 'C:\Windows\System32\Recovery\ReAgent.xml' ([Text.Encoding]::UTF8.GetBytes(
  '<?xml version=''1.0'' encoding=''utf-8''?><WindowsRE version="2.0"><WinreBCD id="{11111111-2222-4333-8444-555555555555}"/><InstallState state="1"/><OsInstallAvailable state="0"/></WindowsRE>'))

# ---------- Safe mode lists ----------
foreach ($m in @('Minimal', 'Network')) {
  Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\' + $m + '\AppMgmt') @{ '' = 'Service' } $Old
  Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\' + $m + '\{4d36e967-e325-11ce-bfc1-08002be10318}') @{ '' = 'DiskDrive' } $Old
  Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\' + $m + '\vmms') @{ '' = 'Service' } $Old
}
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\Network\Netman' @{ '' = 'Service' } $Old

# ---------- BitLocker: off on the system drive ----------
[void]$global:TmFake.BitLocker.Add(@{ MountPoint = 'C:'; VolumeType = 'OperatingSystem'; VolumeStatus = 'FullyDecrypted'; ProtectionStatus = 'Off'; LockStatus = 'Unlocked'; EncryptionPercentage = 0; Protectors = @() })

# ---------- Devices: all on ----------
[void]$global:TmFake.Pnp.Add(@{ InstanceId = 'PCI\VEN_8086&DEV_A0F0&SUBSYS_00000000&REV_20\3&11583659&0&A3'; FriendlyName = 'Intel(R) Wi-Fi 6 AX201 160MHz'; Class = 'Net'; ConfigManagerErrorCode = 0 })
[void]$global:TmFake.Pnp.Add(@{ InstanceId = 'USB\VID_046D&PID_C52B\6&2A0B1C3D&0&1'; FriendlyName = 'USB Receiver'; Class = 'USB'; ConfigManagerErrorCode = 0 })
[void]$global:TmFake.Adapters.Add(@{ Name = 'Wi-Fi'; Status = 'Up'; PnPDeviceID = 'PCI\VEN_8086&DEV_A0F0&SUBSYS_00000000&REV_20\3&11583659&0&A3'; InterfaceDescription = 'Intel(R) Wi-Fi 6 AX201 160MHz' })
Add-FakeEvent 'Microsoft-Windows-Kernel-PnP/Configuration' 'Microsoft-Windows-Kernel-PnP' 400 '2026-07-01T08:00:00Z' @('USB\VID_046D&PID_C52B\6&2A0B1C3D&0&1')

# ---------- Recycle Bin: one old deletion, nothing since the date ----------
$bin = 'C:\$Recycle.Bin\' + $Sid
Add-FakeDir $bin
Add-FakeFile ($bin + '\$IAB12CD.docx') (New-FakeRecycleRecord ($Prof + '\Documents\Old letter.docx') 18432 ([DateTime]'2026-11-03T16:20:00Z')) '2026-11-03T16:20:00Z'
Add-FakeFile ($bin + '\$RAB12CD.docx') ([byte[]](1, 2, 3)) '2026-11-03T16:20:00Z'
