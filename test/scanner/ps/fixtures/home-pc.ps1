# TM Toolset - Issue Scanner tests: a made-up home PC. TEST DATA ONLY.
# Nothing here is a real person, PC, serial, account or address.
#
# A Windows 11 Home laptop: one NVMe system disk (C:), one USB disk in a caddy
# (E:), three accounts - Alex Rowan (the admin running the scan), Sam Carter
# (signed in, so the registry hive is loaded) and Jo Marsh (not signed in).
# Named changes (TM_STUB_FAULTS words) are at the end.
$F = $global:TmFake
$Sid1 = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
$Sid2 = 'S-1-5-21-1111111111-2222222222-3333333333-1002'
$Sid3 = 'S-1-5-21-1111111111-2222222222-3333333333-1003'
$F.MySid = $Sid1
$Now = [DateTime]::Now

# ---------- Accounts ----------
$pl = 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
Add-FakeKey ($pl + '\S-1-5-18') @{ ProfileImagePath = '%systemroot%\system32\config\systemprofile' }
Add-FakeKey ($pl + '\' + $Sid1) @{ ProfileImagePath = 'C:\Users\Alex Rowan' }
Add-FakeKey ($pl + '\' + $Sid2) @{ ProfileImagePath = 'C:\Users\Sam Carter' }
Add-FakeKey ($pl + '\' + $Sid3) @{ ProfileImagePath = 'C:\Users\Jo Marsh' }
Add-FakeKey 'HKU\.DEFAULT'
Add-FakeKey ('HKU\' + $Sid1)
Add-FakeKey ('HKU\' + $Sid1 + '_Classes')
Add-FakeKey ('HKU\' + $Sid2)
foreach ($u in @('Alex Rowan', 'Sam Carter', 'Jo Marsh')) { Add-FakeDir ('C:\Users\' + $u) }

# ---------- Windows ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '22631'; DisplayVersion = '23H2'; EditionID = 'Core'; UBR = 4529 }
$F.Cim['root\cimv2|win32_operatingsystem'] = @(@{ Caption = 'Microsoft Windows 11 Home'; Version = '10.0.22631'; BuildNumber = '22631'; OSArchitecture = '64-bit'; InstallDate = $Now.AddDays(-400); LastBootUpTime = $Now.AddHours(-30); TotalVisibleMemorySize = 16000000; FreePhysicalMemory = 8000000 })
$F.Cim['root\cimv2|win32_computersystem'] = @(@{ Manufacturer = 'Example Computers'; Model = 'Notebook 15'; SystemType = 'x64-based PC'; TotalPhysicalMemory = 17179869184 })
$F.Cim['root\cimv2|win32_bios'] = @(@{ SMBIOSBIOSVersion = 'F.21'; SerialNumber = '5CG1234ABC' })
$F.Cim['root\cimv2|win32_processor'] = @(@{ Name = 'Example CPU 8-Core'; NumberOfCores = 8; NumberOfLogicalProcessors = 16 })
$F.Cim['root\cimv2\security\microsofttpm|win32_tpm'] = @(@{ SpecVersion = '2.0, 0, 1.59' })

# ---------- Storage ----------
$F.Disks = @(
  @{ DeviceId = '0'; FriendlyName = 'Example NVMe 512GB'; MediaType = 'SSD'; BusType = 'NVMe'; Size = 512110190592; HealthStatus = 'Healthy'; OperationalStatus = 'OK'; Rel = @{ Wear = 3; Temperature = 38; PowerOnHours = 4120 } }
  @{ DeviceId = '2'; FriendlyName = 'Example Portable 1TB'; MediaType = 'HDD'; BusType = 'USB'; Size = 1000204886016; HealthStatus = 'Healthy'; OperationalStatus = 'OK'; Rel = @{ Wear = $null; Temperature = $null; PowerOnHours = $null } }
)
$F.Partitions = @(
  @{ DriveLetter = [char]0; DiskNumber = 0 }
  @{ DriveLetter = 'C'; DiskNumber = 0 }
  @{ DriveLetter = 'E'; DiskNumber = 2 }
)
$F.Volumes = @(
  @{ DriveLetter = 'C'; DriveType = 'Fixed'; Path = '\\?\Volume{11111111-aaaa-bbbb-cccc-000000000001}\'; FileSystemLabel = 'Windows'; FileSystem = 'NTFS'; Scan = 'NoErrorsFound' }
  @{ DriveLetter = 'E'; DriveType = 'Fixed'; Path = '\\?\Volume{11111111-aaaa-bbbb-cccc-000000000002}\'; FileSystemLabel = 'Backup'; FileSystem = 'NTFS'; Scan = 'NoErrorsFound' }
  @{ DriveLetter = [char]0; DriveType = 'Fixed'; Path = '\\?\Volume{11111111-aaaa-bbbb-cccc-000000000003}\'; FileSystemLabel = 'Recovery'; FileSystem = 'NTFS'; Scan = 'NoErrorsFound' }
)
$F.Cim['root\cimv2|win32_logicaldisk'] = @(
  @{ DeviceID = 'C:'; DriveType = 3; VolumeName = 'Windows'; Size = 510000000000; FreeSpace = 216000000000 }
  @{ DeviceID = 'E:'; DriveType = 3; VolumeName = 'Backup'; Size = 1000000000000; FreeSpace = 432000000000 }
  @{ DeviceID = 'D:'; DriveType = 5; VolumeName = ''; Size = $null; FreeSpace = $null }
)
$F.Cim['root\cimv2|win32_volume'] = @(
  @{ DriveLetter = 'C:'; DriveType = 3; DirtyBitSet = $false }
  @{ DriveLetter = 'E:'; DriveType = 3; DirtyBitSet = $true }
  @{ DriveLetter = $null; DriveType = 3; DirtyBitSet = $false }
)
$F.Cim['root\cimv2|win32_diskdrive'] = @(
  @{ Index = 0; PNPDeviceID = 'SCSI\DISK&VEN_NVME&PROD_EXAMPLE_NVME\5&1A2B3C&0&000000'; Model = 'Example NVMe 512GB'; SerialNumber = '0000_0000_0000_0001.' }
  @{ Index = 2; PNPDeviceID = 'USBSTOR\DISK&VEN_EXAMPLE&PROD_PORTABLE&REV_1.0\000000000A1B&0'; Model = 'Example Portable USB Device'; SerialNumber = 'EXAMPLE0002' }
)
$vs = New-Object 'byte[]' 512
# Attribute 5 (reallocated) = 8 and attribute 9 (power-on hours) = 3000, in the raw table.
$vs[2] = 5; $vs[7] = 8
$vs[14] = 9; $vs[19] = 0xB8; $vs[20] = 0x0B
$F.Cim['root\wmi|msstoragedriver_failurepredictdata'] = @(@{ InstanceName = 'USBSTOR\Disk&Ven_Example&Prod_Portable&Rev_1.0\000000000A1B&0_0'; VendorSpecific = $vs })
$F.Cim['root\wmi|msstoragedriver_failurepredictstatus'] = @(
  @{ InstanceName = 'USBSTOR\Disk&Ven_Example&Prod_Portable&Rev_1.0\000000000A1B&0_0'; PredictFailure = $true; Reason = 0 }
  @{ InstanceName = 'SCSI\Disk&Ven_NVMe&Prod_Example_NVMe\5&1a2b3c&0&000000_0'; PredictFailure = $false; Reason = 0 }
)
$F.Native['fsutil.exe'] = @{ state = 'ok'; code = 0; text = "NTFS DisableDeleteNotify = 0  (Disabled)`r`nReFS DisableDeleteNotify = 0  (Disabled)`r`n" }
$run = New-Object 'byte[]' 16
[BitConverter]::GetBytes([uint16]2026).CopyTo($run, 0); [BitConverter]::GetBytes([uint16]12).CopyTo($run, 2); [BitConverter]::GetBytes([uint16]18).CopyTo($run, 6); [BitConverter]::GetBytes([uint16]3).CopyTo($run, 8)
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Dfrg\Statistics\Volume{11111111-aaaa-bbbb-cccc-000000000001}' @{ LastRunTime = $run }

# ---------- Security ----------
$F.MpStatus = @{ RealTimeProtectionEnabled = $true; AntivirusEnabled = $true; AntivirusSignatureAge = 1; IsTamperProtected = $true }
$F.MpPref = @{ ExclusionPath = @('C:\Users\Sam Carter\Desktop'); ExclusionProcess = $null; ExclusionExtension = @('exe'); ExclusionIpAddress = $null }
foreach ($k in @('Paths', 'Processes', 'Extensions', 'IpAddresses')) { Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\' + $k) }
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\Paths' @{ 'C:\Users\Sam Carter\Desktop' = 0 }
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\Extensions' @{ 'exe' = 0 }
$F.Firewall = @(
  @{ Name = 'Domain'; Enabled = 'True'; DefaultInboundAction = 'Block' }
  @{ Name = 'Private'; Enabled = 'True'; DefaultInboundAction = 'Allow' }
  @{ Name = 'Public'; Enabled = 'True'; DefaultInboundAction = 'NotConfigured' }
)
$fwLocal = 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\'
Add-FakeKey ($fwLocal + 'DomainProfile') @{ EnableFirewall = 1; DefaultInboundAction = 1 }
Add-FakeKey ($fwLocal + 'StandardProfile') @{ EnableFirewall = 1 }
Add-FakeKey ($fwLocal + 'PublicProfile') @{ EnableFirewall = 1; DefaultInboundAction = 1 }
Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\PublicProfile' @{ EnableFirewall = 0 }
$F.Cim['root\securitycenter2|antivirusproduct'] = @(@{ displayName = 'Windows Defender'; productState = 397568 }, @{ displayName = 'Example Antivirus'; productState = 266240 })
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' @{ EnableLUA = 1; ConsentPromptBehaviorAdmin = 0; ConsentPromptBehaviorUser = 3; PromptOnSecureDesktop = 0; DisableTaskMgr = 1 }
$F.Cim['root\cimv2|softwarelicensingproduct'] = @(@{ LicenseStatus = 1; PartialProductKey = 'ABCDE' }, @{ LicenseStatus = 0; PartialProductKey = $null })
$F.BitLocker = @{ ProtectionStatus = 'Off'; VolumeStatus = 'FullyEncrypted'; EncryptionPercentage = 100; LockStatus = 'Unlocked' }

# ---------- Devices, startup, services ----------
$F.Cim['root\cimv2|win32_pnpentity'] = @(
  @{ Name = 'Example Keyboard'; ConfigManagerErrorCode = 0; PNPClass = 'Keyboard' }
  @{ Name = 'Unknown device'; ConfigManagerErrorCode = 28; PNPClass = $null }
  @{ Name = 'Example Card Reader'; ConfigManagerErrorCode = 10; PNPClass = 'USB' }
)
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' @{ SecurityHealth = '%windir%\system32\SecurityHealthSystray.exe'; Support = 'C:\support.exe' }
Add-FakeKey 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run' @{ Updater = 'C:\Program Files (x86)\Example Updater\updater.exe /silent' }
Add-FakeKey ('HKU\' + $Sid1 + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Run') @{ OneDrive = '"C:\Users\Alex Rowan\AppData\Local\Microsoft\OneDrive\OneDrive.exe" /background' }
Add-FakeKey ('HKU\' + $Sid2 + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Run') @{ Helper = '"%APPDATA%\helper\helper.exe" /start'; Script = 'wscript.exe //B "%TEMP%\run.vbs"'; Viewer = '%LOCALAPPDATA%\Viewer Tool\viewer.exe -tray' }
Add-FakeDir 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Startup'
Add-FakeDir 'C:\Users\Sam Carter\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup' @('Notes.lnk', 'desktop.ini')
$F.Cim['root\cimv2|win32_service'] = @(
  @{ Name = 'W32Time'; DisplayName = 'Windows Time'; State = 'Stopped'; StartMode = 'Manual' }
  @{ Name = 'ExampleSvc'; DisplayName = 'Example Service'; State = 'Stopped'; StartMode = 'Auto' }
  @{ Name = 'Spooler'; DisplayName = 'Print Spooler'; State = 'Running'; StartMode = 'Auto' }
  @{ Name = 'OtherSvc'; DisplayName = 'Other Service'; State = 'Stopped'; StartMode = 'Auto' }
)

# ---------- Events ----------
$F.Events = @(
  @{ LogName = 'System'; Id = 41; ProviderName = 'Microsoft-Windows-Kernel-Power'; Level = 1; TimeCreated = $Now.AddDays(-2); Message = 'The system has rebooted without cleanly shutting down first.'; Properties = @() }
  @{ LogName = 'System'; Id = 41; ProviderName = 'Microsoft-Windows-Kernel-Power'; Level = 1; TimeCreated = $Now.AddDays(-30); Message = 'Old.'; Properties = @() }
  @{ LogName = 'System'; Id = 7; ProviderName = 'disk'; Level = 2; TimeCreated = $Now.AddDays(-1); Message = 'The device, \Device\Harddisk2\DR2, has a bad block.'; Properties = @('\Device\Harddisk2\DR2') }
  @{ LogName = 'System'; Id = 7; ProviderName = 'disk'; Level = 2; TimeCreated = $Now.AddDays(-1); Message = ''; Properties = @('\Device\Harddisk2\DR2') }
  @{ LogName = 'System'; Id = 11; ProviderName = 'disk'; Level = 2; TimeCreated = $Now.AddDays(-3); Message = 'The driver detected a controller error on \Device\Harddisk0\DR0.'; Properties = @() }
  @{ LogName = 'System'; Id = 153; ProviderName = 'disk'; Level = 3; TimeCreated = $Now.AddDays(-1); Message = 'The IO operation was retried on \Device\Harddisk0\DR0.'; Properties = @() }
  @{ LogName = 'System'; Id = 1001; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Level = 2; TimeCreated = $Now.AddDays(-2); Message = "The computer has rebooted from a bugcheck.  The bugcheck was: 0x0000009f.`nA dump was saved."; Properties = @() }
  @{ LogName = 'System'; Id = 1001; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Level = 2; TimeCreated = $Now.AddDays(-5); Message = 'The computer has rebooted from a bugcheck.  The bugcheck was: 0x00000133.'; Properties = @() }
  @{ LogName = 'Application'; Id = 1000; ProviderName = 'Application Error'; Level = 2; TimeCreated = $Now.AddDays(-1); Message = 'Faulting application'; Properties = @('example.exe', '1.0') }
  @{ LogName = 'Application'; Id = 1000; ProviderName = 'Application Error'; Level = 2; TimeCreated = $Now.AddDays(-2); Message = 'Faulting application'; Properties = @('example.exe', '1.0') }
  @{ LogName = 'Application'; Id = 1000; ProviderName = 'Application Error'; Level = 2; TimeCreated = $Now.AddDays(-2); Message = 'Faulting application'; Properties = @('other.exe', '2.0') }
  @{ LogName = 'System'; Id = 19; ProviderName = 'Microsoft-Windows-WHEA-Logger'; Level = 3; TimeCreated = $Now.AddDays(-40); Message = 'A corrected hardware error has occurred.'; Properties = @() }
  @{ LogName = 'System'; Id = 20; ProviderName = 'Microsoft-Windows-WindowsUpdateClient'; Level = 2; TimeCreated = $Now.AddDays(-20); Message = 'Installation Failure'; Properties = @() }
  @{ LogName = 'System'; Id = 20; ProviderName = 'Microsoft-Windows-WindowsUpdateClient'; Level = 2; TimeCreated = $Now.AddDays(-25); Message = 'Installation Failure'; Properties = @() }
  @{ LogName = 'System'; Id = 19; ProviderName = 'Microsoft-Windows-WindowsUpdateClient'; Level = 4; TimeCreated = $Now.AddDays(-25); Message = 'Installation Successful'; Properties = @() }
)
Add-FakeDir 'C:\Windows\Minidump' @('121826-8000-01.dmp', '121926-9000-01.dmp', 'notes.txt')
$F.HotFix = @(@{ InstalledOn = $Now.AddDays(-12) }, @{ InstalledOn = $Now.AddDays(-45) }, @{ InstalledOn = $null })
$F.Sizes['c:\users\alex rowan\appdata\local\temp'] = @(1048576, 2097152)
$F.Sizes['c:\windows\temp'] = @(10485760)
$F.Sizes['c:\windows\softwaredistribution\download'] = @()
$F.Sizes['c:\windows\prefetch'] = @(524288)

# ---------- Battery, power ----------
$F.Cim['root\cimv2|win32_battery'] = @(@{ Name = 'Primary' })
$F.Cim['root\wmi|batterystaticdata'] = @(@{ DesignedCapacity = 50000 })
$F.Cim['root\wmi|batteryfullchargedcapacity'] = @(@{ FullChargedCapacity = 41000 })
$F.Cim['root\cimv2\power|win32_powerplan'] = @(
  @{ ElementName = 'Balanced'; InstanceID = 'Microsoft:PowerPlan\{381b4222-f694-41f0-9685-ff5bb260df2e}'; IsActive = $true }
  @{ ElementName = 'Power saver'; InstanceID = 'Microsoft:PowerPlan\{a1841308-3541-4fab-bc81-f71556f20b4a}'; IsActive = $false }
)

# ---------- Hosts, proxy ----------
$F.Hosts = [string][char]0xFEFF + "# Copyright (c) Microsoft Corp.`r`n#`r`n127.0.0.1 localhost`r`n  203.0.113.50 bank.example  `r`n`r`n"
$is = '\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
Add-FakeKey ('HKLM' + $is)
Add-FakeKey ('HKU\' + $Sid1 + $is) @{ ProxyEnable = 0; ProxyServer = '198.51.100.7:8080' }
Add-FakeKey ('HKU\' + $Sid2 + $is) @{ ProxyEnable = 1; AutoConfigURL = 'http://198.51.100.8/proxy.pac' }
Add-FakeKey 'HKLM\SOFTWARE\Policies\Google\Chrome' @{ ProxyMode = 'fixed_servers'; ProxyServer = '198.51.100.9:3128' }
Add-FakeKey ('HKU\' + $Sid2 + '\SOFTWARE\Policies\Microsoft\Edge') @{ ProxyPacUrl = 'http://198.51.100.8/edge.pac' }
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' @{ RPSessionInterval = 1 }

# ---------- Lock-out policies, defaults ----------
Add-FakeKey ('HKU\' + $Sid2 + '\Software\Microsoft\Windows\CurrentVersion\Policies\System') @{ DisableRegistryTools = 2 }
Add-FakeKey ('HKU\' + $Sid2 + '\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer') @{ NoRun = 0 }
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' @{ Userinit = 'C:\Windows\system32\userinit.exe,'; Shell = 'explorer.exe' }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager' @{ BootExecute = [string[]]@('autocheck autochk *') }
Add-FakeKey 'HKCR\exefile\shell\open\command' @{ '' = '"%1" %*' }
$F.Cim['root\cimv2|win32_printjob'] = @(
  @{ Name = 'Example Printer, 12'; Status = 'Error'; JobStatus = 'Error | Printing' }
  @{ Name = 'Example Printer, 13'; Status = 'Error'; JobStatus = 'Error' }
  @{ Name = 'Office Printer, 2'; Status = 'OK'; JobStatus = 'Printing' }
)

# ---------- Network ----------
$F.IpConfig = @(
  (New-Object PSObject -Property @{
    IPv4DefaultGateway = (New-Object PSObject -Property @{ NextHop = '192.0.2.1' })
    NetAdapter = (New-Object PSObject -Property @{ Status = 'Up' })
    IPv4Address = (New-Object PSObject -Property @{ IPAddress = '192.0.2.44' })
    DNSServer = @((New-Object PSObject -Property @{ AddressFamily = 2; ServerAddresses = @('192.0.2.1', '192.0.2.2') }), (New-Object PSObject -Property @{ AddressFamily = 23; ServerAddresses = @('2001:db8::1') }))
  })
)
$F.IpAddresses = @('192.0.2.44', '127.0.0.1', '169.254.10.20')
$F.NetProfiles = @('Internet')
$F.Ping = @(2, 4)

# ---------- Tasks ----------
$F.Tasks = @(
  @{ TaskName = 'ScheduledDefrag'; TaskPath = '\Microsoft\Windows\Defrag\'; State = 'Ready'; Actions = @(@{ Execute = '%windir%\system32\defrag.exe'; Arguments = '-c -h -o -$' }) }
  @{ TaskName = 'ExampleCom'; TaskPath = '\Microsoft\Windows\Example\'; State = 'Ready'; Actions = @(@{ Execute = $null; Arguments = $null }) }
  @{ TaskName = 'Updater'; TaskPath = '\'; State = 'Ready'; Actions = @(@{ Execute = 'C:\Users\Sam Carter\Desktop\update.exe'; Arguments = '/silent' }) }
  @{ TaskName = 'TempRunner'; TaskPath = '\'; State = 'Ready'; Actions = @(@{ Execute = 'powershell.exe'; Arguments = '-File C:\Users\Sam Carter\AppData\Local\Temp\r.ps1' }) }
  @{ TaskName = 'OldThing'; TaskPath = '\'; State = 'Disabled'; Actions = @(@{ Execute = 'C:\Users\Public\old.exe'; Arguments = '' }) }
  @{ TaskName = 'ExampleApp Update'; TaskPath = '\'; State = 'Ready'; Actions = @(@{ Execute = '"C:\Program Files (x86)\Example App\update.exe"'; Arguments = '/c' }) }
)

# ---------- Browsers ----------
Add-FakeDir 'C:\Users\Sam Carter\AppData\Local\Google\Chrome\User Data\Default\Extensions\aaaa'
Add-FakeDir 'C:\Users\Sam Carter\AppData\Local\Google\Chrome\User Data\Default\Extensions\bbbb'
Add-FakeDir 'C:\Users\Alex Rowan\AppData\Local\Google\Chrome\User Data\Default\Extensions\cccc'
Add-FakeDir 'C:\Users\Alex Rowan\AppData\Local\Microsoft\Edge\User Data\Default\Extensions\dddd'
Add-FakeDir 'C:\Users\Sam Carter\AppData\Roaming\Mozilla\Firefox\Profiles\abc.default\extensions' @('one.xpi', 'two.xpi')
Add-FakeDir 'C:\Users\Sam Carter\AppData\Roaming\Mozilla\Firefox\Profiles\def.other\extensions' @('three.xpi')

# ---------- Image health, clock ----------
$F.ImageState = 'Healthy'
$F.Native['dism.exe'] = @{ state = 'ok'; code = 0; text = "Deployment Image Servicing and Management tool`r`nNo component store corruption detected.`r`nThe operation completed successfully.`r`n" }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Parameters' @{ Type = 'NTP'; NtpServer = 'time.windows.com,0x9' }

# ---------- Named changes ----------
if (Test-Fault 'one-of-each') {
  # One of everything a list can hold: one disk, one volume, one account ...
  Remove-FakeKey ($pl + '\' + $Sid2); Remove-FakeKey ($pl + '\' + $Sid3); Remove-FakeKey ('HKU\' + $Sid2)
  $F.Disks = @($F.Disks[0]); $F.Partitions = @($F.Partitions[1]); $F.Volumes = @($F.Volumes[0])
  $F.Cim['root\cimv2|win32_logicaldisk'] = @($F.Cim['root\cimv2|win32_logicaldisk'][0])
  $F.Cim['root\cimv2|win32_volume'] = @(@{ DriveLetter = 'C:'; DriveType = 3; DirtyBitSet = $true })
  $F.Cim['root\cimv2|win32_diskdrive'] = @(@{ Index = 0; PNPDeviceID = 'SCSI\DISK&VEN_EXAMPLE&PROD_SATA\4&1A2B&0&000000'; Model = 'Example SATA'; SerialNumber = 'EXAMPLE0001' })
  $F.Cim['root\wmi|msstoragedriver_failurepredictdata'] = @(@{ InstanceName = 'SCSI\Disk&Ven_Example&Prod_SATA\4&1a2b&0&000000_0'; VendorSpecific = $vs })
  $F.Cim['root\wmi|msstoragedriver_failurepredictstatus'] = @(@{ InstanceName = 'SCSI\Disk&Ven_Example&Prod_SATA\4&1a2b&0&000000_0'; PredictFailure = $true; Reason = 1 })
  $F.Cim['root\securitycenter2|antivirusproduct'] = @($F.Cim['root\securitycenter2|antivirusproduct'][0])
  $F.Firewall = @($F.Firewall[0], @{ Name = 'Private'; Enabled = 'False'; DefaultInboundAction = 'Block' }, $F.Firewall[2])
  $F.Cim['root\cimv2|win32_pnpentity'] = @($F.Cim['root\cimv2|win32_pnpentity'][1])
  Remove-FakeKey 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'
  Remove-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
  $F.Dirs.Remove('c:\users\sam carter\appdata\roaming\microsoft\windows\start menu\programs\startup')
  $F.Cim['root\cimv2|win32_service'] = @($F.Cim['root\cimv2|win32_service'][0], $F.Cim['root\cimv2|win32_service'][1])
  $F.Events = @($F.Events[2], $F.Events[6], $F.Events[8])
  $F.Hosts = "203.0.113.50 bank.example`r`n"
  Remove-FakeKey 'HKLM\SOFTWARE\Policies\Google\Chrome'
  Add-FakeKey ('HKU\' + $Sid1 + '\SOFTWARE\Policies\Microsoft\Edge') @{ ProxyMode = 'pac_script' }
  Remove-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' @{ EnableLUA = 1; DisableTaskMgr = 1 }
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' @{ Shell = 'explorer.exe,C:\x\extra.exe' }
  Add-FakeKey ('HKU\' + $Sid1 + '\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.exe\UserChoice') @{ ProgId = 'badfile' }
  $F.Cim['root\cimv2|win32_printjob'] = @($F.Cim['root\cimv2|win32_printjob'][0])
  $F.IpConfig[0].DNSServer = @((New-Object PSObject -Property @{ AddressFamily = 2; ServerAddresses = @('192.0.2.1') }))
  $F.IpAddresses = @('169.254.10.20')
  $F.MpPref = @{ ExclusionPath = @('C:\Users\Alex Rowan\Desktop'); ExclusionProcess = 'tool.exe'; ExclusionExtension = 'exe'; ExclusionIpAddress = '198.51.100.20' }
  $F.Tasks = @($F.Tasks[0], $F.Tasks[3])
}
if (Test-Fault 'bare') {
  # A desktop with nothing in any list and nothing to report.
  Remove-FakeKey ($pl + '\' + $Sid2); Remove-FakeKey ($pl + '\' + $Sid3); Remove-FakeKey ('HKU\' + $Sid2)
  $F.Disks = @($F.Disks[0]); $F.Partitions = @($F.Partitions[1]); $F.Volumes = @($F.Volumes[0])
  $F.Cim['root\cimv2|win32_logicaldisk'] = @($F.Cim['root\cimv2|win32_logicaldisk'][0])
  $F.Cim['root\cimv2|win32_volume'] = @(@{ DriveLetter = 'C:'; DriveType = 3; DirtyBitSet = $false })
  $F.CimFault['MSStorageDriver_FailurePredictData'] = 'NotSupported'
  $F.CimFault['MSStorageDriver_FailurePredictStatus'] = 'NotSupported'
  $F.Cim['root\securitycenter2|antivirusproduct'] = @()
  $F.Cim['root\cimv2|win32_pnpentity'] = @($F.Cim['root\cimv2|win32_pnpentity'][0])
  foreach ($k in @('HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', ('HKU\' + $Sid1 + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'))) { Remove-FakeKey $k }
  $F.Cim['root\cimv2|win32_service'] = @($F.Cim['root\cimv2|win32_service'][2])
  $F.Events = @(); $F.HotFix = @(); $F.Hosts = "# nothing here`r`n"
  $F.Dirs.Remove('c:\windows\minidump')
  $F.Cim['root\cimv2|win32_battery'] = @()
  $F.Cim.Remove('root\wmi|batterystaticdata'); $F.Cim.Remove('root\wmi|batteryfullchargedcapacity')
  Remove-FakeKey 'HKLM\SOFTWARE\Policies\Google\Chrome'
  Remove-FakeKey ('HKU\' + $Sid1 + $is); Add-FakeKey ('HKU\' + $Sid1 + $is)
  Remove-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' @{ EnableLUA = 1 }
  $F.Cim['root\cimv2|win32_printjob'] = @()
  $F.IpAddresses = @(); $F.NetProfiles = @(); $F.IpConfig = @(); $F.Ping = @()
  $F.MpPref = @{ ExclusionPath = $null; ExclusionProcess = $null; ExclusionExtension = $null; ExclusionIpAddress = $null }
  $F.Tasks = @($F.Tasks[0])
  foreach ($k in @($F.Dirs.Keys)) { if ($k -like '*\extensions*') { $F.Dirs.Remove($k) } }
}
if (Test-Fault 'hidden-exclusions') {
  $F.MpPref = @{ ExclusionPath = @('N/A: Must be an administrator to view exclusions'); ExclusionProcess = @('N/A: Must be an administrator to view exclusions'); ExclusionExtension = @('N/A: Must be an administrator to view exclusions'); ExclusionIpAddress = @('N/A: Must be an administrator to view exclusions') }
  Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions' @{ HideExclusionsFromLocalAdmins = 1 }
}
if (Test-Fault 'policy-exclusions') {
  Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions\Paths' @{ 'C:\Tools' = 0; 'C:\Users\Sam Carter\Desktop' = 0 }
  Add-FakeKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions\Processes' @{ 'remote.exe' = 0 }
}
if (Test-Fault 'bitlocker-unknown') { $F.BitLocker = @{ ProtectionStatus = 'Unknown'; VolumeStatus = 'FullyEncrypted'; EncryptionPercentage = 100; LockStatus = 'Locked' } }
if (Test-Fault 'dirty-not-given') { $F.Cim['root\cimv2|win32_volume'] = @(@{ DriveLetter = 'C:'; DriveType = 3; DirtyBitSet = $null }, @{ DriveLetter = 'E:'; DriveType = 3; DirtyBitSet = $null }) }
if (Test-Fault 'dism-other-language') { $F.Native['dism.exe'] = @{ state = 'ok'; code = 0; text = "Outil Gestion et maintenance des images de deploiement`r`nAucun endommagement du magasin de composants n'a ete detecte.`r`n" } }
if (Test-Fault 'dism-repairable') { $F.Native['dism.exe'] = @{ state = 'ok'; code = 0; text = "The component store is repairable.`r`nThe operation completed successfully.`r`n" } }
if (Test-Fault 'dism-bad-exit') { $F.Native['dism.exe'] = @{ state = 'ok'; code = 87; text = "No component store corruption detected.`r`n" } }
if (Test-Fault 'dism-not-elevated') { $F.Native['dism.exe'] = @{ state = 'ok'; code = 740; text = "Error: 740`r`n" } }
if (Test-Fault 'dism-timeout') { $F.Native['dism.exe'] = @{ state = 'timeout'; code = $null; text = '' } }
if (Test-Fault 'fsutil-other-language') { $F.Native['fsutil.exe'] = @{ state = 'ok'; code = 0; text = "NTFS DisableDeleteNotify = 1  (Aktiviert)`r`n" } }
if (Test-Fault 'fsutil-no-setting') { $F.Native['fsutil.exe'] = @{ state = 'ok'; code = 0; text = "Etwas anderes`r`n" } }
if (Test-Fault 'fsutil-bad-exit') { $F.Native['fsutil.exe'] = @{ state = 'ok'; code = 1; text = "NTFS DisableDeleteNotify = 0`r`n" } }
if (Test-Fault 'many-tasks') {
  $more = @()
  for ($i = 1; $i -le 230; $i++) { $more += @{ TaskName = ('Bulk' + $i); TaskPath = '\'; State = 'Ready'; Actions = @(@{ Execute = ('C:\Bulk\app' + $i + '.exe'); Arguments = '' }) } }
  $F.Tasks = @($F.Tasks) + $more
}
if (Test-Fault 'usb-disk-hangs') { $F.Disks[1].Rel = 'hang' }
if (Test-Fault 'usb-disk-fails') { $F.Disks[1].Rel = 'fail' }
if (Test-Fault 'storage-space') { $F.Partitions = @($F.Partitions[0], $F.Partitions[1]) }
if (Test-Fault 'no-w32time-type') { Remove-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Parameters' }
if (Test-Fault 'clock-nosync') { Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Parameters' @{ Type = 'NoSync' } }
if (Test-Fault 'policy-text-value') { Add-FakeKey ('HKU\' + $Sid2 + '\Software\Policies\Microsoft\Windows\System') @{ DisableCMD = [byte[]]@(1, 0) } }
if (Test-Fault 'accented-name') {
  # A name with a letter outside ASCII (e-acute), built from its number so this file stays ASCII.
  $e = [string][char]0x00E9
  Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' @{ ('Caf' + $e) = ('C:\Tools\caf' + $e + '.exe /tray') }
}
