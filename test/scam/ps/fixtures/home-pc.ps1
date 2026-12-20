# Fixture: a home PC a phone scammer has been on. SYNTHETIC: Sam Carter,
# DESKTOP-7Q2K, made-up IDs and .example addresses. Nothing here is from a
# real customer. The scam call was on 10 December 2026; the scammer had the
# customer run Supremo from Downloads, then set it up for unattended access.
#
# The harness sets $global:TmStubSid and $global:TmStubProfile first.

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$Hku  = 'HKU\' + $Sid
$Nano = @{ Status = 'Valid'; Subject = 'CN=Nanosystems S.r.l., O=Nanosystems S.r.l., L=Roma, C=IT'; Name = 'Nanosystems S.r.l.' }
$SupremoVer = @{ CompanyName = 'Nanosystems S.r.l.'; ProductName = 'Supremo Remote Desktop'; FileDescription = 'Supremo Remote Desktop'; OriginalFilename = 'Supremo.exe'; FileVersion = '5.1.1.2201' }

# ---------- Windows itself ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '26100' }
Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid) @{ ProfileImagePath = $Prof }
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer')
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') @{
  Desktop = '%USERPROFILE%\OneDrive\Desktop'
  '{374DE290-123F-4565-9164-39C4925E467B}' = '%USERPROFILE%\Downloads'
  Startup = '%USERPROFILE%\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
}
Add-FakeDir 'C:\Windows'
Add-FakeDir 'C:\Windows\Temp'
Add-FakeDir 'C:\ProgramData'
Add-FakeDir 'C:\Program Files'
Add-FakeDir 'C:\Program Files (x86)'
Add-FakeDir 'C:\Users\Public\Desktop'
Add-FakeDir $Prof '2023-06-01T10:00:00Z'
Add-FakeDir ($Prof + '\Downloads')
Add-FakeDir ($Prof + '\Desktop')
Add-FakeDir ($Prof + '\AppData\Local\Temp')
Add-FakeFile 'C:\Windows\System32\svchost.exe' @{ Version = @{ CompanyName = 'Microsoft Corporation'; ProductName = 'Microsoft Windows Operating System'; FileDescription = 'Host Process for Windows Services'; OriginalFilename = 'svchost.exe'; FileVersion = '10.0.26100.1' } }
Add-FakeFile 'C:\Windows\System32\spoolsv.exe'
Add-FakeFile 'C:\Windows\System32\dhcpcore.dll'
Add-FakeFile 'C:\Windows\System32\defrag.exe'
Add-FakeFile 'C:\Windows\System32\SecurityHealthSystray.exe'
Add-FakeFile 'C:\Windows\System32\rundll32.exe'
Add-FakeFile 'C:\Windows\explorer.exe'
Add-FakeFile 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'

Add-FakeNetwork 'Wi-Fi' 12 'Internet' 'NoTraffic' 9 'Native 802.11'
Add-FakeNetwork 'Ethernet 2' 7 'LocalNetwork' 'NoTraffic' 14 '802.3'
Add-FakeNetwork 'Helper VPN' 31 'NoTraffic' 'NoTraffic' 0 'Unspecified'

# ---------- Program files ----------
Add-FakeFile ($Prof + '\Downloads\Supremo.exe') @{
  Created = '2026-12-10T14:01:40Z'; Modified = '2026-12-10T14:01:44Z'; Length = 11534336; Version = $SupremoVer; Sig = $Nano
  Zone = "[ZoneTransfer]`r`nZoneId=3`r`nReferrerUrl=https://bank-security-help.example/start`r`nHostUrl=https://downloads.example/Supremo.exe`r`n"
}
Add-FakeFile 'C:\Program Files (x86)\Supremo\Supremo.exe' @{ Created = '2026-12-10T14:04:58Z'; Modified = '2026-12-10T14:04:58Z'; Length = 11534336; Version = $SupremoVer; Sig = $Nano }
Add-FakeFile 'C:\Program Files (x86)\Supremo\SupremoService.exe' @{ Created = '2026-12-10T14:05:02Z'; Modified = '2026-12-10T14:05:02Z'; Version = @{ CompanyName = 'Nanosystems S.r.l.'; ProductName = 'Supremo Remote Desktop'; FileDescription = 'Supremo Service'; OriginalFilename = 'SupremoService.exe'; FileVersion = '5.1.1.2201' }; Sig = $Nano }
$global:TmFake.Fs['c:\program files (x86)\supremo'].Created = [DateTime]'2026-12-10T14:04:55Z'
# An unsigned program in Windows' Temp folder: inside C:\Windows, but still signature-checked.
Add-FakeFile 'C:\Windows\Temp\Updater.exe' @{ Created = '2026-12-10T14:20:00Z'; Modified = '2026-12-10T14:20:00Z' }
# A signer with a letter outside ASCII must survive the trip unchanged.
$accent = 'NoMachine S.' + [char]0xE0 + ' r.l.'
Add-FakeFile 'C:\Program Files\NoMachine\bin\nxservice64.exe' @{ Version = @{ CompanyName = $accent; ProductName = 'NoMachine' }; Sig = @{ Status = 'Valid'; Subject = ('CN=' + $accent + ', C=LU'); Name = $accent } }
# A file whose signature check throws.
Add-FakeFile 'C:\Program Files\Odd Tool\odd.exe' @{ SigThrows = $true; Version = @{ ProductName = 'Odd Tool' } }
# A broken signature.
Add-FakeFile ($Prof + '\AppData\Local\Temp\helper.exe') @{ Created = '2026-12-10T14:22:10Z'; Modified = '2026-12-10T14:22:10Z'; Sig = @{ Status = 'HashMismatch'; Subject = 'CN=Example Software Ltd'; Name = 'Example Software Ltd' } }
# A OneDrive placeholder on the redirected Desktop: never opened.
Add-FakeFile ($Prof + '\OneDrive\Desktop\Invoice viewer.exe') @{ Attributes = 0x400020; Length = 5242880; Created = '2026-12-10T14:30:00Z'; Modified = '2026-12-10T14:30:00Z'; Version = @{ ProductName = 'MUST NOT BE READ' }; Sig = $Nano; Zone = 'MUST NOT BE READ' }
Add-FakeFile ($Prof + '\Downloads\holiday-photos.zip')
Add-FakeFile ($Prof + '\Downloads\SupremoHelper-setup.msi') @{ Created = '2026-12-10T14:02:30Z'; Modified = '2026-12-10T14:02:30Z' }
Add-FakeFile 'C:\ProgramData\Syncro\bin\Syncro.Service.Runner.exe' @{ Sig = @{ Status = 'Valid'; Subject = 'CN="Servably, Inc.", O="Servably, Inc.", C=US'; Name = 'Servably, Inc.' }; Version = @{ CompanyName = 'Servably, Inc.'; ProductName = 'Syncro' } }
$global:TmFake.Fs['c:\programdata\syncro'].Created = [DateTime]'2025-02-11T11:00:00Z'

# ---------- Running programs ----------
Add-FakeProcess @{ ProcessId = 0; Name = 'System Idle Process'; ExecutablePath = $null; SessionId = 0; CreationDate = $null; OwnerSid = $null }
Add-FakeProcess @{ ProcessId = 4; Name = 'System'; ExecutablePath = $null; SessionId = 0; CreationDate = '2026-12-18T07:30:00Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 900; Name = 'svchost.exe'; ExecutablePath = 'C:\Windows\System32\svchost.exe'; SessionId = 0; CreationDate = '2026-12-18T07:30:05Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 1210; Name = 'svchost.exe'; ExecutablePath = 'C:\Windows\System32\svchost.exe'; SessionId = 0; CreationDate = '2026-12-18T07:30:06Z'; OwnerSid = 'S-1-5-19' }
Add-FakeProcess @{ ProcessId = 1500; Name = 'spoolsv.exe'; ExecutablePath = 'C:\Windows\System32\spoolsv.exe'; SessionId = 0; CreationDate = '2026-12-18T07:30:09Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 4200; Name = 'explorer.exe'; ExecutablePath = 'C:\Windows\explorer.exe'; SessionId = 1; CreationDate = '2026-12-18T07:31:40Z'; OwnerSid = $Sid }
Add-FakeProcess @{ ProcessId = $PID; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'; SessionId = 1; CreationDate = '2026-12-20T09:00:00Z'; OwnerSid = 'S-1-5-21-1111111111-2222222222-3333333333-500' }
Add-FakeProcess @{ ProcessId = 6612; Name = 'Supremo.exe'; ExecutablePath = ($Prof + '\Downloads\Supremo.exe'); SessionId = 1; CreationDate = '2026-12-18T07:32:10Z'; OwnerSid = $Sid }
Add-FakeProcess @{ ProcessId = 2240; Name = 'SupremoService.exe'; ExecutablePath = 'C:\Program Files (x86)\Supremo\SupremoService.exe'; SessionId = 0; CreationDate = '2026-12-18T07:30:20Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 7001; Name = 'Updater.exe'; ExecutablePath = 'C:\Windows\Temp\Updater.exe'; SessionId = 1; CreationDate = '2026-12-18T07:33:00Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 7100; Name = 'nxservice64.exe'; ExecutablePath = 'C:\Program Files\NoMachine\bin\nxservice64.exe'; SessionId = 0; CreationDate = '2026-12-18T07:30:30Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 7200; Name = 'odd.exe'; ExecutablePath = 'C:\Program Files\Odd Tool\odd.exe'; SessionId = 1; CreationDate = '2026-12-19T10:00:00Z'; OwnerSid = $Sid }
Add-FakeProcess @{ ProcessId = 7300; Name = 'gone.exe'; ExecutablePath = ($Prof + '\AppData\Local\Temp\gone.exe'); SessionId = 1; CreationDate = '2026-12-19T10:05:00Z'; OwnerSid = $Sid }
Add-FakeProcess @{ ProcessId = 132; Name = 'Registry'; ExecutablePath = $null; SessionId = 0; CreationDate = '2026-12-18T07:29:58Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 7400; Name = 'Syncro.Service.Runner.exe'; ExecutablePath = 'C:\ProgramData\Syncro\bin\Syncro.Service.Runner.exe'; SessionId = 0; CreationDate = '2026-12-18T07:30:40Z'; OwnerSid = 'S-1-5-18' }
# A process with no name is left out.
Add-FakeProcess @{ ProcessId = 9999; Name = ''; ExecutablePath = $null; SessionId = 0; CreationDate = $null; OwnerSid = $null }

# ---------- Services ----------
Add-FakeService @{ Name = 'Dhcp'; DisplayName = '@%SystemRoot%\system32\dhcpcore.dll,-100'; Type = 32; Start = 2; State = 'Running'; ProcessId = 1210; Account = 'NT Authority\LocalService'; ImagePath = '%SystemRoot%\system32\svchost.exe -k LocalServiceNetworkRestricted -p'; ServiceDll = '%SystemRoot%\system32\dhcpcore.dll' }
Add-FakeService @{ Name = 'Spooler'; DisplayName = 'Print Spooler'; Type = 272; Start = 2; State = 'Running'; ProcessId = 1500; Account = 'LocalSystem'; ImagePath = '%SystemRoot%\System32\spoolsv.exe' }
Add-FakeService @{ Name = 'SupremoService'; DisplayName = 'Supremo Service'; Start = 2; State = 'Running'; ProcessId = 2240; Account = 'LocalSystem'; ImagePath = '"C:\Program Files (x86)\Supremo\SupremoService.exe" -service'; LastWrite = '2026-12-10T14:05:11Z' }
Add-FakeService @{ Name = 'AnyDesk'; DisplayName = 'AnyDesk Service'; Start = 4; State = 'Stopped'; Account = 'LocalSystem'; ImagePath = '"C:\Program Files (x86)\AnyDesk\AnyDesk.exe" --service'; LastWrite = '2025-01-15T12:00:00Z' }
Add-FakeService @{ Name = 'Syncro'; DisplayName = 'Syncro'; Start = 2; State = 'Running'; ProcessId = 7400; Account = 'LocalSystem'; ImagePath = 'C:\ProgramData\Syncro\bin\Syncro.Service.Runner.exe'; LastWrite = '2025-02-11T11:00:30Z' }
Add-FakeService @{ Name = 'SyncroLive'; DisplayName = 'SyncroLive'; Start = 3; State = 'Stopped'; Account = 'LocalSystem'; ImagePath = 'C:\ProgramData\Syncro\bin\SyncroLive.Service.exe' }
Add-FakeService @{ Name = 'UserHelperSvc'; DisplayName = 'User Helper'; Start = 3; State = 'Start Pending'; Account = 'LocalSystem'; ImagePath = '%LOCALAPPDATA%\Helper\helper-svc.exe' }
# A driver: never a row.
Add-FakeService @{ Name = 'disk'; DisplayName = 'Disk Driver'; Type = 1; Start = 0; ImagePath = 'System32\drivers\disk.sys' }
# A key with no Type at all (some keys under Services are not services).
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\.NET CLR Data' @{ }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\SysMain' @{ Type = 32; Start = 2; ImagePath = '%systemroot%\system32\svchost.exe -k LocalSystemNetworkRestricted -p' }

Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-10T14:05:11Z' @('SupremoService', '"C:\Program Files (x86)\Supremo\SupremoService.exe" -service', 'user mode service', 'auto start', 'LocalSystem')
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-12T09:15:00Z' @('SupremoService', '"C:\Program Files (x86)\Supremo\SupremoService.exe" -service', 'user mode service', 'auto start', 'LocalSystem')
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2025-02-11T11:00:31Z' @('Syncro', 'C:\ProgramData\Syncro\bin\Syncro.Service.Runner.exe', 'user mode service', 'auto start', 'LocalSystem')
Add-FakeEvent 'System' 'Service Control Manager' 7036 '2026-12-18T07:30:20Z' @('Supremo Service', 'running')

# ---------- Installed programs ----------
$Un = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
Add-FakeKey ($Un + '\NorthwindPhoto') @{ DisplayName = 'Northwind Photo Viewer'; Publisher = 'Northwind Example Ltd'; DisplayVersion = '4.2.0'; InstallDate = '20240301'; InstallLocation = 'C:\Program Files\Northwind Photo\'; UninstallString = '"C:\Program Files\Northwind Photo\unins000.exe"'; DisplayIcon = 'C:\Program Files\Northwind Photo\photo.exe,0' } '2026-11-20T08:00:00Z'
Add-FakeDir 'C:\Program Files\Northwind Photo' '2024-03-01T09:30:00Z'
Add-FakeFile 'C:\Program Files\Northwind Photo\photo.exe' @{ Sig = @{ Status = 'Valid'; Subject = 'CN=Northwind Example Ltd'; Name = 'Northwind Example Ltd' } }
Add-FakeFile 'C:\Program Files\Northwind Photo\unins000.exe'
Add-FakeKey ($Un + '\{11111111-2222-3333-4444-555555555555}') @{ DisplayName = 'Windows Component Helper'; SystemComponent = 1; InstallDate = 'yesterday'; UninstallString = 'MsiExec.exe /X{11111111-2222-3333-4444-555555555555}' }
# No DisplayName: never a row.
Add-FakeKey ($Un + '\KB5000001') @{ InstallDate = '20260101' }
$Un32 = 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
Add-FakeKey ($Un32 + '\{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}') @{ DisplayName = 'Supremo'; Publisher = 'Nanosystems S.r.l.'; DisplayVersion = '5.1.1'; InstallDate = '20261210'; InstallLocation = 'C:\Program Files (x86)\Supremo'; UninstallString = 'MsiExec.exe /X{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}'; DisplayIcon = '"C:\Program Files (x86)\Supremo\Supremo.exe",0' } '2026-12-10T14:05:00Z'
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Uninstall\ZoomUMX') @{ DisplayName = 'Zoom Workplace'; Publisher = 'Zoom Example Inc.'; UninstallString = '"%APPDATA%\Zoom\uninstall\Installer.exe" /uninstall' } '2025-09-09T09:09:09Z'

# ---------- Things that start by themselves ----------
$Cv = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion'
Add-FakeKey ($Cv + '\Run') ([ordered]@{ SecurityHealth = '%windir%\system32\SecurityHealthSystray.exe'; Supremo = '"C:\Program Files (x86)\Supremo\Supremo.exe" /tray'; PerUser = '%APPDATA%\Thing\thing.exe' }) '2026-12-10T14:05:20Z'
Add-FakeKey ($Cv + '\Explorer\StartupApproved\Run') @{ SecurityHealth = [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0); Supremo = [byte[]](3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8) }
Add-FakeKey ($Cv + '\RunOnce')
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Run') @{ OneDrive = '"%LOCALAPPDATA%\Microsoft\OneDrive\OneDrive.exe" /background' } '2025-05-05T05:05:05Z'
Add-FakeFile ($Prof + '\AppData\Local\Microsoft\OneDrive\OneDrive.exe') @{ Sig = @{ Status = 'Valid'; Subject = 'CN=Microsoft Corporation'; Name = 'Microsoft Corporation' } }
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\RunOnce') @{ Cleanup = 'cmd /c del "%TEMP%\x.tmp"' }
Add-FakeFile 'C:\Windows\System32\cmd.exe'
$Startup = $Prof + '\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
Add-FakeFile ($Startup + '\Remote Help.lnk') @{ Created = '2026-12-10T14:06:00Z'; Modified = '2026-12-10T14:06:00Z'; Shortcut = @{ target = ($Prof + '\Downloads\Supremo.exe'); arguments = '/minimized' } }
Add-FakeFile ($Startup + '\Broken.lnk') @{ Created = '2024-01-01T10:00:00Z'; Modified = '2024-01-01T10:00:00Z' }
Add-FakeFile ($Startup + '\desktop.ini')
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder') @{ 'Remote Help.lnk' = [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }
Add-FakeDir 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp'
Add-FakeFile 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp\tray.bat' @{ Created = '2024-02-02T10:00:00Z'; Modified = '2024-02-02T10:00:00Z' }

$task = '<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Settings><Enabled>{0}</Enabled></Settings><Actions Context="Author">{1}</Actions></Task>'
Add-FakeFile 'C:\Windows\System32\Tasks\Microsoft\Windows\Defrag\ScheduledDefrag' @{ Text = ($task -f 'true', '<Exec><Command>%windir%\system32\defrag.exe</Command><Arguments>-c -h -o</Arguments></Exec>'); Created = '2024-03-01T09:00:00Z'; Modified = '2026-10-01T09:00:00Z' }
Add-FakeFile 'C:\Windows\System32\Tasks\SupportUpdater' @{ Text = ($task -f 'true', ('<Exec><Command>"' + $Prof + '\AppData\Local\Temp\helper.exe"</Command></Exec><Exec><Command>rundll32.exe</Command><Arguments>shell32.dll,Control_RunDLL</Arguments></Exec>')); Created = '2026-12-10T14:23:00Z'; Modified = '2026-12-10T14:23:00Z' }
Add-FakeFile 'C:\Windows\System32\Tasks\OldBackup' @{ Text = ($task -f 'false', '<Exec><Command>C:\Tools\backup.exe</Command><Arguments>/nightly</Arguments></Exec>'); Created = '2022-01-01T09:00:00Z'; Modified = '2022-01-01T09:00:00Z' }
# A task that starts a COM handler, not a program: no row.
Add-FakeFile 'C:\Windows\System32\Tasks\Microsoft\Windows\Shell\IndexerAutomaticMaintenance' @{ Text = ($task -f 'true', '<ComHandler><ClassId>{00000000-0000-0000-0000-000000000001}</ClassId></ComHandler>') }

# ---------- Prefetch ----------
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' @{ EnablePrefetcher = 3 }
Add-FakeFile 'C:\Windows\Prefetch\POWERSHELL.EXE-AAAA1111.pf' @{ Created = '2025-01-10T08:00:00Z'; Modified = '2026-12-20T09:00:10Z' }
Add-FakeFile 'C:\Windows\Prefetch\SUPREMO.EXE-1A2B3C4D.pf' @{ Created = '2026-12-10T14:02:11Z'; Modified = '2026-12-18T07:32:20Z' }
Add-FakeFile 'C:\Windows\Prefetch\SUPREMO.EXE-9F8E7D6C.pf' @{ Created = '2026-12-10T14:05:30Z'; Modified = '2026-12-10T14:05:30Z' }
Add-FakeFile 'C:\Windows\Prefetch\SCREENCONNECT.WINDOWSCLIENT.E-0F0F0F0F.pf' @{ Created = '2024-08-08T08:08:08Z'; Modified = '2024-08-09T08:08:08Z' }
Add-FakeFile 'C:\Windows\Prefetch\MY-TOOL.EXE-00C0FFEE.pf' @{ Created = '2024-05-05T05:05:05Z'; Modified = '2024-05-05T05:05:05Z' }
Add-FakeFile 'C:\Windows\Prefetch\Layout.ini'
Add-FakeFile 'C:\Windows\Prefetch\NOTAHASH.pf'
Add-FakeDir 'C:\Windows\Prefetch\ReadyBoot'

# ---------- Remote tools' own records ----------
$SupLog = 'C:\ProgramData\SupremoRemoteDesktop\Log'
Add-FakeFile ($SupLog + '\Supremo.00.Incoming.log') @{ Created = '2026-12-10T14:02:00Z'; Modified = '2026-12-12T09:40:00Z'; Length = 420; Lines = @('2026-12-10 14:03:12:101 [Incoming] connection from LAPTOP-EXAMPLE9', '2026-12-10 14:48:55:007 [Incoming] connection closed', '2026-12-12 09:16:02:440 [Incoming] connection from LAPTOP-EXAMPLE9') }
Add-FakeFile ($SupLog + '\Supremo.01.Incoming.log') @{ Created = '2026-12-10T14:02:00Z'; Modified = '2026-12-10T14:02:30Z'; Length = 0; Lines = @() }
Add-FakeFile ($SupLog + '\SupremoService.00.Service.log') @{ Created = '2026-12-10T14:05:11Z'; Modified = '2026-12-18T07:30:20Z'; Lines = @(('x' * 700)) }
Add-FakeFile ($SupLog + '\Unrelated.txt')
Add-FakeKey 'HKLM\SOFTWARE\WOW6432Node\Supremo' @{ ClientID = '123 456 789'; version = '5.1.1' } '2026-12-18T07:32:12Z'
Add-FakeKey ($Hku + '\Software\Supremo') @{ version = '5.1.1' } '2026-12-10T14:02:05Z'

Add-FakeFile 'C:\ProgramData\AnyDesk\connection_trace.txt' @{ Created = '2025-01-15T12:00:00Z'; Modified = '2025-03-02T16:00:00Z'; Lines = @('Incoming    2025-03-02, 15:10    User    400000001    400000001') }
$svcTrace = New-Object System.Collections.ArrayList
for ($i = 1; $i -le 1000; $i++) {
  if ($i % 2 -eq 0 -and $i -le 900) { [void]$svcTrace.Add("info 2025-03-02 15:10:00.$i gsvc anynet.relay_conn - line $i") }
  else { [void]$svcTrace.Add("info 2025-03-02 15:10:00.$i gsvc app.session - line $i") }
}
Add-FakeFile 'C:\ProgramData\AnyDesk\ad_svc.trace' @{ Created = '2025-01-15T12:00:00Z'; Modified = '2025-03-02T16:00:00Z'; Length = 68000; Lines = @($svcTrace.ToArray()) }
Add-FakeFile 'C:\ProgramData\AnyDesk\service.conf' @{ Created = '2025-01-15T12:00:00Z'; Modified = '2025-03-02T15:59:00Z'; Lines = @('ad.anynet.pwd_hash=KEYMATERIAL-MUST-NOT-LEAVE', 'ad.anynet.pkey=KEYMATERIAL-MUST-NOT-LEAVE') }
Add-FakeFile ($Prof + '\AppData\Roaming\UltraViewer\Connection_IN_Log.txt') @{ Created = '2026-12-10T15:00:00Z'; Modified = '2026-12-10T15:20:00Z'; Lines = @('12/10/2026 03:01:07 PM | 90 000 001 | LAPTOP-EXAMPLE9') }
$Qa = $Prof + '\AppData\Local\Temp\QuickAssist\EBWebView\Default'
Add-FakeFile ($Qa + '\Secure Preferences') @{ Created = '2026-12-10T13:50:00Z'; Modified = '2026-12-10T13:58:00Z'; Lines = @('{"MUST":"NOT BE READ"}') }
Add-FakeFile ($Qa + '\Network Action Predictor') @{ Created = '2026-12-10T13:50:00Z'; Modified = '2026-12-10T13:51:00Z' }
Add-FakeFile ($Qa + '\Network\DIPS') @{ Created = '2026-12-10T13:50:00Z'; Modified = '2026-12-10T13:58:30Z' }
Add-FakeFile 'C:\ProgramData\Google\Chrome Remote Desktop\host.json' @{ Created = '2026-12-10T14:40:00Z'; Modified = '2026-12-10T14:40:00Z'; Lines = @('{"private_key":"KEYMATERIAL-MUST-NOT-LEAVE"}') }
Add-FakeKey 'HKLM\SOFTWARE\Google\Chrome Remote Desktop\paired-clients\clients' @{ 'client-one' = '{"clientName":"Chrome"}'; 'client-two' = '{"clientName":"Chrome"}' } '2026-12-10T14:41:00Z'
Add-FakeEvent 'Application' 'chromoting' 1 '2026-12-10T14:42:10Z' @('Client connected: helper@fraud.example/chromoting_ftl_0001')
Add-FakeEvent 'Application' 'chromoting' 2 '2026-12-10T14:47:00Z' @('Client disconnected: helper@fraud.example/chromoting_ftl_0001', ('y' * 600))
Add-FakeEvent 'Application' 'SomethingElse' 1 '2026-12-10T14:42:10Z' @('not ours')
Add-FakeFile 'C:\ProgramData\ZohoMeeting\log\LogFileTemp.log' @{ Created = '2026-12-10T16:00:00Z'; Modified = '2026-12-10T16:30:00Z'; Lines = @('starting session', 'Email: helper@fraud.example', 'session ended') }
Add-FakeFile ($Prof + '\AppData\Local\ZohoMeeting\log\unattended.log') @{ Created = '2026-12-10T16:00:00Z'; Modified = '2026-12-10T16:31:00Z'; Lines = @('nothing of note') }
Add-FakeFile ($Prof + '\AppData\Local\ZohoMeeting\log\readme.txt')

# ---------- The Syncro agent (a made-up account name) ----------
Add-FakeKey 'HKLM\SOFTWARE\WOW6432Node\RepairTech\Syncro' @{ shop_subdomain = 'northgate-example'; uuid = '00000000-aaaa-bbbb-cccc-000000000001' } '2025-02-11T11:00:40Z'
