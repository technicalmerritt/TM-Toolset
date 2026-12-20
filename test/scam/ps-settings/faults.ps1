# TM Toolset - Scam recovery: faults that change the fake PC itself.
# TEST CODE, never shipped and never run by the app. Dot-sourced by harness.ps1
# after the fixture. (Faults that make a fake cmdlet throw or vanish are in
# stubs.ps1.) Each is named in TM_STUB_FAULTS, comma-separated.

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$HKU  = 'HKU\' + $Sid
$DefLog = 'Microsoft-Windows-Windows Defender/Operational'

# The account is not signed in: its hive is not loaded.
if (Test-Fault 'no-hive') { Remove-FakeKeyTree $HKU }

# A 32-bit PowerShell on 64-bit Windows.
if (Test-Fault 'wow64') { [Environment]::SetEnvironmentVariable('PROCESSOR_ARCHITEW6432', 'AMD64'); [Environment]::SetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'x86') }

# "Hide exclusions from local administrators" set by policy: Get-MpPreference
# shows a placeholder line instead of the list [VERIFY the exact text].
if ((Test-Fault 'hide-exclusions') -or (Test-Fault 'hide-exclusions-text-only')) {
  $na = 'N/A: Must be an administrator to view exclusions'
  $global:TmFake.MpPref.ExclusionPath = @($na); $global:TmFake.MpPref.ExclusionProcess = @($na)
  $global:TmFake.MpPref.ExclusionExtension = @($na); $global:TmFake.MpPref.ExclusionIpAddress = @($na)
}
if (Test-Fault 'hide-exclusions') { Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions' @{ HideExclusionsFromLocalAdmins = 1 } '2026-12-10T14:12:00Z' }
# The same setting pushed by device management only, with Defender's answer still showing a list.
if (Test-Fault 'hide-exclusions-mdm') { Add-FakeKey 'HKLM\SOFTWARE\Microsoft\PolicyManager\current\device\Defender' @{ HideExclusionsFromLocalAdmins = 1 } '2026-12-10T14:12:00Z' }

# An exclusion by policy as well as Defender's own.
if (Test-Fault 'policy-exclusion') {
  Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions\Processes' @{ 'svchost32.exe' = '0' } '2026-12-10T14:13:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions\Extensions' @{ '.ps1' = '0' } '2026-12-10T14:13:00Z'
}

# Another antivirus has taken over: Defender switched itself off and will not
# answer (its cmdlets throw, as on a PC where it is disabled), Security Center
# lists the other product, and its own events show the handover.
if (Test-Fault 'other-av') {
  $global:TmFaults = @($global:TmFaults) + @('mp-status-throw', 'mp-pref-throw')
  $global:TmFake.Av.Clear()
  [void]$global:TmFake.Av.Add(@{ displayName = 'Contoso Antivirus'; instanceGuid = '{0B1C2D3E-4F50-4617-8293-A4B5C6D7E8F9}'; productState = 266240
    pathToSignedProductExe = 'C:\Program Files\Contoso\Antivirus\cav.exe'; pathToSignedReportingExe = 'C:\Program Files\Contoso\Antivirus\cavsvc.exe' })
  Add-FakeEvent 'Application' 'SecurityCenter' 15 '2026-12-10T14:31:00Z' @('Contoso Antivirus', 'SECURITY_PRODUCT_STATE_ON')
  Add-FakeEvent 'Application' 'SecurityCenter' 15 '2026-12-12T09:00:00Z' @('Contoso Antivirus', 'SECURITY_PRODUCT_STATE_ON')
  Add-FakeEvent 'Application' 'SecurityCenter' 15 '2026-12-10T14:31:05Z' @('Windows Defender', 'SECURITY_PRODUCT_STATE_SNOOZED')
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows Defender\Real-Time Protection' @{ DisableRealtimeMonitoring = 1 } '2026-12-10T14:31:00Z'
  foreach ($s in @($global:TmFake.Services.ToArray())) { if ($s.Name -eq 'WinDefend') { $s.State = 'Stopped' } }
}
# Defender in passive mode beside another antivirus: it still answers.
if (Test-Fault 'defender-passive') {
  $global:TmFake.MpStatus.AMRunningMode = 'Passive Mode'
  $global:TmFake.MpStatus.RealTimeProtectionEnabled = $false
  $global:TmFake.MpStatus.AntivirusEnabled = $false
}

# Windows Server: no Security Center.
if (Test-Fault 'server') { Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ InstallationType = 'Server'; ProductName = 'Windows Server 2022 Standard'; EditionID = 'ServerStandard' } }
# Windows 10 22H2, with the extended security updates hint in the account's hive.
if (Test-Fault 'windows10') {
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '19045'; DisplayVersion = '22H2'; UBR = 6456 }
  if ($global:TmFake.Reg.ContainsKey((ConvertTo-FakeRegPath $HKU).ToLowerInvariant())) {
    Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Windows\ConsumerESU') @{ ESUEligibility = 3 } '2026-10-20T08:00:00Z'
  }
}
if (Test-Fault 'no-version-key') { Remove-FakeKeyTree 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' }
if (Test-Fault 'no-ci-values') { Remove-FakeKeyTree 'HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy' }
if (Test-Fault 'smart-app-control-on') { Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy' @{ VerifiedAndReputablePolicyState = 1 } }

# Settings of every kind of registry value, for the row shapes.
if (Test-Fault 'value-kinds') {
  # A binary keyboard remap (Caps Lock off), a multi-line notice, a negative DWORD and a 64-bit number.
  Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Keyboard Layout' @{ 'Scancode Map' = [byte[]](0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 58, 0, 0, 0, 0, 0) } '2026-12-10T14:25:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' @{ LegalNoticeCaption = 'Microsoft Security Alert'; LegalNoticeText = 'Your computer has been locked. Call 0800 000 0000.' } '2026-12-10T14:26:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' @{ LegalNoticeText = [string[]]@('Line one', 'Line two') } '2026-12-10T14:26:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\OEMInformation' @{ SupportPhone = '0800 000 0000' } '2026-12-10T14:26:30Z'
  Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Remote Assistance' @{ fAllowFullControl = -1 }
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' @{ RPSessionInterval = [long]8589934592 }
  Add-FakeKey ($HKU + '\Control Panel\Desktop') @{ 'SCRNSAVE.EXE' = ('x' * 5000) }
  # A huge binary value: only its first 512 bytes are shown.
  Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Lsa' @{ SecureBoot = (New-Object byte[] 600) }
}

# Blocked programs: a debugger on Task Manager (both views), a program started
# when the registry editor exits, and DisallowRun lists for the PC and the account.
if (Test-Fault 'blocked-tools') {
  $ifeo = 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options'
  Add-FakeKey ($ifeo + '\taskmgr.exe') @{ Debugger = 'C:\Windows\System32\systray.exe' } '2026-12-10T14:22:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe' @{ Debugger = 'C:\Windows\System32\systray.exe' } '2026-12-10T14:22:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SilentProcessExit\regedit.exe' @{ MonitorProcess = ($Prof + '\AppData\Roaming\svc\watch.exe'); ReportingMode = 1 } '2026-12-10T14:23:00Z'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer\DisallowRun' @{ '1' = 'mbam.exe' } '2026-12-10T14:24:00Z'
  Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer\DisallowRun') ([ordered]@{ '1' = 'taskmgr.exe'; '2' = 'regedit.exe' }) '2026-12-10T14:24:00Z'
  Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer') @{ DisallowRun = 1 } '2026-12-10T14:24:00Z'
}

# Firewall: the public profile switched off.
if (Test-Fault 'firewall-public-off') {
  foreach ($p in @($global:TmFake.Firewall.ToArray())) { if ($p.Name -eq 'Public') { $p.Enabled = 'False'; $p.DefaultInboundAction = 'Allow' } }
}
# Firewall from the registry: a policy value wins over the local one.
if (Test-Fault 'firewall-registry-policy') {
  Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\PublicProfile' @{ EnableFirewall = 1; DefaultInboundAction = 1 }
  Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\PublicProfile' @{ EnableFirewall = 0 } '2026-12-10T14:30:00Z'
}
if (Test-Fault 'firewall-missing-profile') { $global:TmFake.Firewall.RemoveAt(0) }

# Start-up settings: safe mode forced on, and the tool refusing.
if (Test-Fault 'safeboot-on') {
  $global:TmFake.Bcd.lines = @($global:TmFake.Bcd.lines) + @('safeboot                Network', 'safebootalternateshell  No', 'bootstatuspolicy        IgnoreAllFailures')
  $global:TmFake.Bcd.lines = @($global:TmFake.Bcd.lines | ForEach-Object { $_ -replace '^recoveryenabled\s+Yes$', 'recoveryenabled         No' })
  Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\Network\RemoteHelper' @{ '' = 'Service' } '2026-12-10T14:40:00Z'
}
if (Test-Fault 'bcd-fails') { $global:TmFake.Bcd = @{ code = 1; lines = @('The boot configuration data store could not be opened.', 'Access is denied.') } }
if (Test-Fault 'bcd-garbage') { $global:TmFake.Bcd = @{ code = 0; lines = @('nothing useful here') } }
# A German Windows: the element names stay, the yes and no are translated [VERIFY].
if (Test-Fault 'bcd-german') { $global:TmFake.Bcd.lines = @($global:TmFake.Bcd.lines | ForEach-Object { $_ -replace '\bYes$', 'Ja' }) }
if (Test-Fault 'no-reagent') { Remove-FakeTree 'C:\Windows\System32\Recovery' }
if (Test-Fault 'reagent-off') {
  $global:TmFake.Fs['c:\windows\system32\recovery\reagent.xml'].Bytes = [Text.Encoding]::Unicode.GetPreamble() + [Text.Encoding]::Unicode.GetBytes('<?xml version="1.0"?><WindowsRE version="2.0"><InstallState state="0"/></WindowsRE>')
}
if (Test-Fault 'reagent-locked') { $global:TmFake.Fs['c:\windows\system32\recovery\reagent.xml'].Unreadable = $true }
if (Test-Fault 'no-safeboot-network') { Remove-FakeKeyTree 'HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\Network' }

# BitLocker on, with protector types (their secrets are never asked for).
if (Test-Fault 'bitlocker-on') {
  $global:TmFake.BitLocker.Clear()
  [void]$global:TmFake.BitLocker.Add(@{ MountPoint = 'C:'; VolumeType = 'OperatingSystem'; VolumeStatus = 'FullyEncrypted'; ProtectionStatus = 'On'; LockStatus = 'Unlocked'; EncryptionPercentage = 100; Protectors = @('Tpm', 'RecoveryPassword') })
  [void]$global:TmFake.BitLocker.Add(@{ MountPoint = 'D:'; VolumeType = 'Data'; VolumeStatus = 'FullyEncrypted'; ProtectionStatus = 'Off'; LockStatus = 'Locked'; EncryptionPercentage = 100; Protectors = @('Password') })
}

# Devices switched off and deleted since the date.
if (Test-Fault 'devices-off') {
  [void]$global:TmFake.Pnp.Add(@{ InstanceId = 'USB\VID_0C45&PID_6713\5&3A1B2C3D&0&7'; FriendlyName = 'Integrated Webcam'; Class = 'Camera'; ConfigManagerErrorCode = 22 })
  [void]$global:TmFake.Adapters.Add(@{ Name = 'Ethernet'; Status = 'Disabled'; PnPDeviceID = 'PCI\VEN_10EC&DEV_8168&SUBSYS_00000000&REV_15\4&1A2B3C4D&0&00E4'; InterfaceDescription = 'Realtek PCIe GbE Family Controller' })
  Add-FakeEvent 'Microsoft-Windows-Kernel-PnP/Configuration' 'Microsoft-Windows-Kernel-PnP' 420 '2026-12-10T14:35:00Z' @('HID\VID_04F3&PID_2A1C\6&1B2C3D4E&0&0000') @{ DeviceInstanceId = 'HID\VID_04F3&PID_2A1C\6&1B2C3D4E&0&0000'; DriverName = 'input.inf' }
  Add-FakeEvent 'Microsoft-Windows-Kernel-PnP/Configuration' 'Microsoft-Windows-Kernel-PnP' 420 '2026-12-10T14:36:00Z' @('HID\VID_04F3&PID_2A1C\6&1B2C3D4E&0&0000') @{ DeviceInstanceId = 'HID\VID_04F3&PID_2A1C\6&1B2C3D4E&0&0000'; DriverName = 'input.inf' }
  # Before the date: not listed.
  Add-FakeEvent 'Microsoft-Windows-Kernel-PnP/Configuration' 'Microsoft-Windows-Kernel-PnP' 420 '2026-11-01T10:00:00Z' @('USB\VID_1234&PID_5678\1') @{ DeviceInstanceId = 'USB\VID_1234&PID_5678\1' }
}

# Recycle Bin oddities.
$bin = 'C:\$Recycle.Bin\' + $Sid
if (Test-Fault 'recycle-v1') {
  Add-FakeFile ($bin + '\$IV1REC.txt') (New-FakeRecycleRecord ($Prof + '\Desktop\notes.txt') 120 ([DateTime]'2026-12-11T09:00:00Z') -V1) '2026-12-11T09:00:00Z'
}
if (Test-Fault 'recycle-folder') {
  Add-FakeFile ($bin + '\$IFOLDER') (New-FakeRecycleRecord ($Prof + '\Pictures\Holiday') 0 ([DateTime]'2026-12-10T14:50:00Z')) '2026-12-10T14:50:00Z'
  Add-FakeDir ($bin + '\$RFOLDER')
}
if (Test-Fault 'recycle-emptied-content') {
  foreach ($k in @($global:TmFake.Fs.Keys)) { if ($k -like ('c:\$recycle.bin\' + $Sid.ToLowerInvariant() + '\$r*')) { $global:TmFake.Fs.Remove($k) } }
}
if (Test-Fault 'recycle-bad') {
  Add-FakeFile ($bin + '\$IBROKEN.txt') ([byte[]](2, 0, 0, 0)) '2026-12-12T09:00:00Z'
}
if (Test-Fault 'recycle-locked') { $global:TmFake.Fs[$bin.ToLowerInvariant()].Deny = $true }
if (Test-Fault 'no-recycle') { Remove-FakeTree $bin }
if (Test-Fault 'second-drive') {
  $global:TmFake.Drives = @('C:', 'D:')
  $b2 = 'D:\$Recycle.Bin\' + $Sid
  Add-FakeDir $b2
  Add-FakeFile ($b2 + '\$ID2REC.zip') (New-FakeRecycleRecord 'D:\Backups\photos.zip' 1048576 ([DateTime]'2026-12-10T14:55:00Z')) '2026-12-10T14:55:00Z'
}
if (Test-Fault 'no-drives') { $global:TmFake.Drives = @() }

# Defender's log: an exclusion removed (old and new value), and a log with many events.
if (Test-Fault 'defender-many-events') {
  for ($i = 0; $i -lt 510; $i++) { Add-FakeEvent $DefLog 'Microsoft-Windows-Windows Defender' 5007 ([DateTime]'2026-12-11T00:00:00Z').AddSeconds($i) @() @{ 'Old Value' = ''; 'New Value' = ('HKLM\SOFTWARE\Microsoft\Windows Defender\Features\X' + $i + ' = 0x1') } }
}

# Many start-type changes for one service: only the newest dates are kept.
if (Test-Fault 'service-many-changes') {
  for ($i = 0; $i -lt 60; $i++) { Add-FakeEvent 'System' 'Service Control Manager' 7040 ([DateTime]'2026-12-11T00:00:00Z').AddMinutes($i) @('Windows Update', 'auto start', 'demand start', 'wuauserv') @{ param4 = 'wuauserv' } }
}
# The event's named field missing: the fourth data field is used instead.
if (Test-Fault 'service-event-no-names') {
  Add-FakeEvent 'System' 'Service Control Manager' 7040 '2026-12-10T14:11:00Z' @('Remote Registry', 'disabled', 'auto start', 'RemoteRegistry')
}
if (Test-Fault 'no-termservice') { Remove-FakeKeyTree 'HKLM\SYSTEM\CurrentControlSet\Services\TermService' }
