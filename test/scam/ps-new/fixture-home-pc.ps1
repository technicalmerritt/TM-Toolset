# Fixture: a home PC a phone scammer has been on. SYNTHETIC: Sam Carter,
# DESKTOP-7Q2K, made-up IDs and .example addresses. Nothing here is from a
# real customer. The scam call was on 10 December 2026 at about 14:00 UTC; the
# tests scan from 10 December 00:00 UTC. The scammer had the customer run
# Supremo from Downloads, set it up as a service, and dropped more files.
#
# The harness sets $global:TmStubSid and $global:TmStubProfile first.

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$Hku  = 'HKU\' + $Sid
$Nano = @{ Status = 'Valid'; Subject = 'CN=Nanosystems S.r.l., O=Nanosystems S.r.l., L=Roma, C=IT'; Name = 'Nanosystems S.r.l.' }
$SupremoVer = @{ CompanyName = 'Nanosystems S.r.l.'; ProductName = 'Supremo Remote Desktop'; FileDescription = 'Supremo Remote Desktop'; OriginalFilename = 'Supremo.exe'; FileVersion = '5.1.1.2201' }
function New-Stamp { param($when) return @{ Created = $when; Modified = $when } }
# A time as the two-part number the servicing records use. The registry hands
# each part back as a SIGNED 32-bit number, so the low part can be negative.
function ConvertTo-TwoParts { param($when)
  $ft = ([DateTime]$when).ToUniversalTime().ToFileTimeUtc()
  $lo = $ft -band 0xFFFFFFFFL
  if ($lo -gt 0x7FFFFFFFL) { $lo = $lo - 0x100000000L }
  return @{ InstallTimeHigh = [int]($ft -shr 32); InstallTimeLow = [int]$lo }
}

# ---------- Windows itself ----------
# Installed on 2 March 2025 (seconds since 1970).
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '26100'; InstallDate = [int]1740909600 }
Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid) @{ ProfileImagePath = $Prof }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' @{ PROCESSOR_ARCHITECTURE = 'AMD64' }
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer')
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') @{
  Desktop = '%USERPROFILE%\OneDrive\Desktop'
  '{374DE290-123F-4565-9164-39C4925E467B}' = '%USERPROFILE%\Downloads'
}
Add-FakeDir 'C:\'
Add-FakeDir 'C:\Windows'
Add-FakeDir 'C:\Windows\Temp'
Add-FakeDir 'C:\ProgramData'
Add-FakeDir 'C:\Program Files'
Add-FakeDir 'C:\Program Files (x86)'
Add-FakeDir $Prof '2023-06-01T10:00:00Z'
Add-FakeDir ($Prof + '\Downloads')
Add-FakeDir ($Prof + '\Desktop')
Add-FakeDir ($Prof + '\OneDrive\Desktop')
Add-FakeDir ($Prof + '\AppData\Roaming')
Add-FakeDir ($Prof + '\AppData\Local')
Add-FakeFile 'C:\Windows\System32\svchost.exe'
Add-FakeFile 'C:\Windows\System32\spoolsv.exe'
Add-FakeFile 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'

# This scan: the fake PowerShell (its number is this test process's own) was
# started by the app, which runs from the technician's USB stick.
Add-FakeProcess @{ ProcessId = $PID; ParentProcessId = 4242; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'; CreationDate = '2026-12-19T10:00:05Z' }
Add-FakeProcess @{ ProcessId = 4242; ParentProcessId = 800; Name = 'TM Toolset.exe'; ExecutablePath = 'E:\TM Toolset\TM Toolset.exe'; CreationDate = '2026-12-19T09:55:00Z' }

# ---------- Installed programs ----------
$U64 = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\'
$U32 = 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\'
# New on the day of the call: every date is on or after the chosen date.
Add-FakeDir 'C:\Program Files (x86)\Supremo' '2026-12-10T14:04:55Z'
Add-FakeKey ($U32 + 'Supremo') @{ DisplayName = 'Supremo'; Publisher = 'Nanosystems S.r.l.'; DisplayVersion = '5.1.1'; InstallDate = '20261210'; InstallLocation = 'C:\Program Files (x86)\Supremo\'; UninstallString = '"C:\Program Files (x86)\Supremo\Uninstall.exe"' } '2026-12-10T14:05:10Z'
# Here for years, untouched: left out.
Add-FakeDir 'C:\Program Files\Office Suite' '2024-03-01T09:00:00Z'
Add-FakeKey ($U64 + '{0FF1CE00-0000-0000-0000-000000000001}') @{ DisplayName = 'Office Suite'; Publisher = 'Example Software Ltd'; InstallDate = '20240301'; InstallLocation = 'C:\Program Files\Office Suite' } '2024-03-01T09:10:00Z'
# Here for years but updated since the call: its key and InstallDate are new,
# its folder is old. Listed, with the old folder date to tell it apart.
Add-FakeDir 'C:\Program Files\Photo Viewer' '2023-08-15T11:00:00Z'
Add-FakeKey ($U64 + 'PhotoViewer') @{ DisplayName = 'Photo Viewer'; Publisher = 'Example Imaging'; InstallDate = '20261212'; InstallLocation = 'C:\Program Files\Photo Viewer'; SystemComponent = 1 } '2026-12-12T08:00:00Z'
# Installed the day before the chosen date: left out.
Add-FakeKey ($U64 + 'DayBefore') @{ DisplayName = 'Day Before Tool'; InstallDate = '20261209' } '2026-12-09T16:00:00Z'
# A key with no DisplayName is not a program entry.
Add-FakeKey ($U64 + 'KB5000001') @{ ParentKeyName = 'OperatingSystem' } '2026-12-12T03:00:00Z'
# The account's own list: a per-user install whose folder is written with %APPDATA%.
Add-FakeDir ($Prof + '\AppData\Roaming\Zoom\bin') '2026-12-11T10:15:00Z'
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Uninstall\ZoomUMX') @{ DisplayName = 'Zoom Workplace'; Publisher = 'Zoom Communications, Inc.'; InstallDate = '20261211'; InstallLocation = '%APPDATA%\Zoom\bin' } '2026-12-11T10:16:00Z'

# ---------- Services ----------
Add-FakeFile 'C:\Program Files (x86)\Supremo\SupremoService.exe' (New-Stamp '2026-12-10T14:05:02Z')
Add-FakeService @{ Name = 'SupremoService'; DisplayName = 'Supremo Service'; ImagePath = '"C:\Program Files (x86)\Supremo\SupremoService.exe" -service'; Account = 'LocalSystem'; State = 'Running'; LastWrite = '2026-12-10T14:05:03Z' }
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-10T14:05:03Z' @('SupremoService', '"C:\Program Files (x86)\Supremo\SupremoService.exe" -service', 'user mode service', 'auto start', 'LocalSystem')
# Installed twice since the call (the second time after an update).
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-14T09:30:00Z' @('SupremoService', '"C:\Program Files (x86)\Supremo\SupremoService.exe" -service', 'user mode service', 'auto start', 'LocalSystem')
# Installed during the call and removed again: only the event is left.
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-10T14:20:00Z' @('TempHelper', 'C:\Windows\Temp\helper.exe /svc', 'user mode service', 'demand start', 'LocalSystem')
# Drivers: counted in context, not listed as services.
Add-FakeService @{ Name = 'MpKslDrv1a2b'; Type = 1; Start = 3; ImagePath = '\??\C:\ProgramData\Antivirus\Definition Updates\MpKslDrv.sys'; LastWrite = '2026-12-12T06:00:00Z' }
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-12T06:00:00Z' @('MpKslDrv1a2b', '\??\C:\ProgramData\Antivirus\Definition Updates\MpKslDrv.sys', 'kernel mode driver', 'demand start', '')
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-12-10T14:22:00Z' @('gonedrv', '\??\C:\Windows\Temp\gone.sys', 'kernel mode driver', 'demand start', '')
# An install before the chosen date: the question to the log leaves it out.
Add-FakeEvent 'System' 'Service Control Manager' 7045 '2026-11-20T09:00:00Z' @('OldSvc', 'C:\Program Files\Old\old.exe', 'user mode service', 'auto start', 'LocalSystem')
Add-FakeFile 'C:\Program Files\Old\old.exe'
Add-FakeService @{ Name = 'OldSvc'; ImagePath = 'C:\Program Files\Old\old.exe'; LastWrite = '2026-11-20T09:00:00Z' }
# Windows' own, untouched.
Add-FakeService @{ Name = 'Spooler'; DisplayName = 'Print Spooler'; ImagePath = '%SystemRoot%\System32\spoolsv.exe'; State = 'Running' }
# Key rewritten since the call but the program is old: left out (the key time alone proves nothing).
Add-FakeFile 'C:\Program Files\Updated\upd.exe'
Add-FakeService @{ Name = 'UpdatedSvc'; ImagePath = '"C:\Program Files\Updated\upd.exe"'; LastWrite = '2026-12-15T12:00:00Z' }
# No event (say the log had rolled), key and program both new: listed.
Add-FakeFile 'C:\ProgramData\Quiet\q.exe' (New-Stamp '2026-12-11T20:00:00Z')
Add-FakeService @{ Name = 'QuietSvc'; DisplayName = 'Quiet Helper'; ImagePath = 'C:\ProgramData\Quiet\q.exe --run'; Account = 'LocalSystem'; State = 'Running'; LastWrite = '2026-12-11T20:00:05Z' }
# No event, key new, program gone: a leftover, listed.
Add-FakeService @{ Name = 'LeftoverSvc'; ImagePath = '"C:\ProgramData\Gone\gone.exe"'; Start = 3; LastWrite = '2026-12-13T08:00:00Z' }
# A per-user service copy, rewritten at every sign-in: left out.
Add-FakeService @{ Name = 'CDPUserSvc_3f2a1'; Type = 224; Start = 2; ImagePath = 'C:\Windows\system32\svchost.exe -k UnistackSvcGroup'; LastWrite = '2026-12-19T08:00:00Z' }
# A service hosted by svchost whose DLL is new: listed, after the others.
Add-FakeFile 'C:\Windows\System32\newsvc.dll' (New-Stamp '2026-12-14T03:00:00Z')
Add-FakeService @{ Name = 'HostedNew'; Type = 32; Start = 3; ImagePath = '%SystemRoot%\System32\svchost.exe -k netsvcs'; ServiceDll = '%SystemRoot%\System32\newsvc.dll'; LastWrite = '2026-12-14T03:00:10Z' }
# The System log reaches back to 2 November.
Add-FakeEvent 'System' 'EventLog' 6005 '2026-11-02T08:00:00Z' @()
Add-FakeEvent 'System' 'EventLog' 6013 '2026-12-19T09:59:00Z' @('86400')

# ---------- Program files in the account's folders ----------
Add-FakeFile ($Prof + '\Downloads\Supremo.exe') @{
  Created = '2026-12-10T14:01:40Z'; Modified = '2026-12-10T14:01:44Z'; Length = 11534336; Version = $SupremoVer; Sig = $Nano
  Zone = "[ZoneTransfer]`r`nZoneId=3`r`nReferrerUrl=https://bank-security-help.example/start`r`nHostUrl=https://downloads.example/Supremo.exe`r`n"
}
Add-FakeFile ($Prof + '\Downloads\old-setup.exe') (New-Stamp '2025-05-01T10:00:00Z')
Add-FakeFile ($Prof + '\Downloads\Invoice.pdf') (New-Stamp '2026-12-12T10:00:00Z')
# Windows' "*.exe" also fits this name; it is not a program and is left out.
Add-FakeFile ($Prof + '\Downloads\notes.exe1') (New-Stamp '2026-12-12T10:00:00Z')
Add-FakeFile ($Prof + '\Downloads\tools\sub\deep\ok.exe') (New-Stamp '2026-12-12T11:00:00Z')
Add-FakeFile ($Prof + '\Downloads\tools\sub\deep\deeper\too-deep.exe') (New-Stamp '2026-12-12T11:00:00Z')
# The Desktop is in OneDrive. One file is a cloud-only placeholder (not on
# this disk): it must be listed without anything inside it being read.
Add-FakeFile ($Prof + '\OneDrive\Desktop\AnyDesk.exe') @{ Created = '2026-12-10T14:30:00Z'; Modified = '2026-12-10T14:30:00Z'; Length = 5242880; Attributes = (0x20 -bor 0x400000); Zone = 'never read'; Sig = $Nano }
Add-FakeFile ($Prof + '\OneDrive\Desktop\helper.msi') @{ Created = '2026-12-11T09:00:00Z'; Modified = '2026-12-11T09:00:00Z'; Length = 2097152 }
Add-FakeFile ($Prof + '\run-me.exe') @{ Created = '2026-12-13T12:00:00Z'; Modified = '2026-12-13T12:00:00Z'; SigThrows = $true }
Add-FakeFile ($Prof + '\AppData\Roaming\Zoom\bin\Zoom.exe') @{ Created = '2026-12-11T10:15:30Z'; Modified = '2026-12-11T10:15:30Z'; Sig = @{ Status = 'Valid'; Subject = 'CN="Zoom Communications, Inc.", O="Zoom Communications, Inc.", C=US'; Name = 'Zoom Communications, Inc.' }; Version = @{ CompanyName = 'Zoom Communications, Inc.'; ProductName = 'Zoom Workplace' } }
Add-FakeFile ($Prof + '\AppData\Local\Temp\SupremoRemoteDesktop\SupremoHelper.exe') @{ Created = '2026-12-10T14:02:00Z'; Modified = '2026-12-10T14:02:00Z'; Sig = $Nano }
# A ClickOnce program sits five folders below AppData\Local: still found.
Add-FakeFile ($Prof + '\AppData\Local\Apps\2.0\AB12CD34.XYZ\EF56GH78.QRS\scre..tion_0123456789abcdef\ScreenConnect.WindowsClient.exe') (New-Stamp '2026-12-12T15:00:00Z')
Add-FakeFile ($Prof + '\AppData\Local\a\b\c\d\e\f\six-deep.exe') (New-Stamp '2026-12-12T15:00:00Z')
# The old-name link every profile has (hidden + system + link): not followed.
Add-FakeDir ($Prof + '\AppData\Local\Application Data') '2023-06-01T10:00:00Z' (0x10 -bor 0x400 -bor 0x2 -bor 0x4)
Add-FakeFile ($Prof + '\AppData\Local\Application Data\loop.exe') (New-Stamp '2026-12-12T15:00:00Z')
# A plain link (not hidden): followed.
Add-FakeDir ($Prof + '\AppData\Local\Linked') '2023-06-01T10:00:00Z' (0x10 -bor 0x400)
Add-FakeFile ($Prof + '\AppData\Local\Linked\via-link.exe') (New-Stamp '2026-12-12T16:00:00Z')
Add-FakeFile ($Prof + '\AppData\Local\Locked\hidden.exe') (New-Stamp '2026-12-12T16:00:00Z')
# In the places a person sees, batch and screensaver files count as programs;
# in AppData only .exe and .msi are looked for.
Add-FakeFile ($Prof + '\OneDrive\Desktop\Fix my PC.bat') @{ Created = '2026-12-10T14:40:00Z'; Modified = '2026-12-10T14:40:00Z'; Length = 212 }
Add-FakeFile ($Prof + '\Downloads\photos.scr') @{ Created = '2026-12-10T14:41:00Z'; Modified = '2026-12-10T14:41:00Z'; Length = 90112 }
Add-FakeFile ($Prof + '\AppData\Roaming\Zoom\bin\update.bat') (New-Stamp '2026-12-11T10:15:30Z')
# An "app execution alias": named .exe, but an empty link Windows remakes
# whenever a Store app updates. Not a program file.
Add-FakeFile ($Prof + '\AppData\Local\Microsoft\WindowsApps\winget.exe') @{ Created = '2026-12-12T03:12:00Z'; Modified = '2026-12-12T03:12:00Z'; Length = 0; Attributes = (0x20 -bor 0x400) }
# The top of the system drive.
Add-FakeFile 'C:\dropper.exe' @{ Created = '2026-12-10T14:25:00Z'; Modified = '2026-12-10T14:25:00Z'; Length = 77824 }
Add-FakeFile 'C:\old-tool.exe' (New-Stamp '2024-01-01T10:00:00Z')

# ---------- Prefetch ----------
Add-FakeFile 'C:\Windows\Prefetch\CHROME.EXE-0BADF00D.pf' @{ Created = '2026-10-20T09:00:00Z'; Modified = '2026-12-19T09:00:00Z' }
Add-FakeFile 'C:\Windows\Prefetch\POWERSHELL.EXE-AAAA1111.pf' @{ Created = '2026-11-05T09:00:00Z'; Modified = '2026-12-19T10:00:15Z' }
Add-FakeFile 'C:\Windows\Prefetch\SUPREMO.EXE-1A2B3C4D.pf' @{ Created = '2026-12-10T14:01:55Z'; Modified = '2026-12-14T16:00:00Z' }
# A name Windows cut at 29 characters.
Add-FakeFile 'C:\Windows\Prefetch\SCREENCONNECT.WINDOWSCLIENT.E-0F0F0F0F.pf' @{ Created = '2026-12-12T15:00:10Z'; Modified = '2026-12-12T15:00:10Z' }
Add-FakeFile 'C:\Windows\Prefetch\Layout.ini' (New-Stamp '2026-12-19T09:00:00Z')
Add-FakeFile 'C:\Windows\Prefetch\NOHASH.pf' (New-Stamp '2026-12-15T09:00:00Z')

# ---------- Windows 11's list of programs opened ----------
$latin = [Text.Encoding]::GetEncoding(28591)
$launch = $Prof + "\Downloads\Supremo.exe|2026-12-10 14:01:45.120`r`n" +
  "C:\Program Files\Office Suite\write.exe|2026-11-20 09:00:00.000`r`n" +
  "C:\dropper.exe|2026-12-10 14:25:30.000`r`n" +
  $Prof + "\Desk`r`n"
Add-FakeFile 'C:\Windows\appcompat\pca\PcaAppLaunchDic.txt' @{ Bytes = $latin.GetBytes($launch) }
$general = '2026-12-10 14:20:11.456|2|c:\users\%username%\downloads\supremo.exe|supremo remote desktop|nanosystems s.r.l.|5.1.1.2201|0006f1e2d3c4b5a69788|Abnormal process exit with code 0x1' + "`r`n" +
  '2026-11-28 08:00:00.000|0|%programfiles%\old\setup.exe|old tool|example ltd|1.0|0006000000000000aaaa|Installer failed | with a bar in the text' + "`r`n"
Add-FakeFile 'C:\Windows\appcompat\pca\PcaGeneralDb0.txt' @{ Bytes = ([byte[]](0xFF, 0xFE) + [Text.Encoding]::Unicode.GetBytes($general)) }
Add-FakeFile 'C:\Windows\appcompat\pca\PcaGeneralDb1.txt' @{ Bytes = (New-Object byte[] 0) }

# ---------- Firewall ----------
$Fw = 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules'
$QueryRule = 'TCP Query User{11111111-2222-3333-4444-555555555555}' + $Prof + '\downloads\supremo.exe'
Add-FakeFile 'C:\Program Files\Printer Suite\scan.exe'
Add-FakeFile 'C:\Program Files\WindowsApps\Example.Phone_1.0\Phone.exe'
$rules = [ordered]@{}
$rules['{AAAAAAAA-0000-0000-0000-000000000001}'] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=17|LPort=5353|App=%SystemRoot%\system32\svchost.exe|Svc=dnscache|Name=@FirewallAPI.dll,-28502|'
$rules['{BBBBBBBB-0000-0000-0000-000000000002}'] = 'v2.33|Action=Allow|Active=TRUE|Dir=Out|Protocol=6|App=C:\Program Files\Printer Suite\scan.exe|Name=Printer Suite (out)|'
$rules['{EEEEEEEE-0000-0000-0000-000000000005}'] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|App=C:\Program Files\Printer Suite\scan.exe|Name=Printer Suite|'
$rules['{CCCCCCCC-0000-0000-0000-000000000003}'] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|App=C:\Program Files\WindowsApps\Example.Phone_1.0\Phone.exe|Name=Phone|'
$rules['{DDDDDDDD-0000-0000-0000-000000000004}'] = 'v2.33|Action=Block|Active=FALSE|Dir=In|Protocol=6|App=' + $Prof + '\Downloads\gone-tool.exe|Name=gone-tool|'
$rules['{FFFFFFFF-0000-0000-0000-000000000006}'] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort=445|App=System|Name=File sharing|'
$rules['{99999999-0000-0000-0000-000000000007}'] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort=3389|Name=Port rule with no program|'
$rules[$QueryRule] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|Profile=Private|App=' + $Prof + '\downloads\supremo.exe|Name=Supremo Remote Desktop|Desc=Supremo Remote Desktop|Defer=User|'
Add-FakeKey $Fw $rules
$FwLog = 'Microsoft-Windows-Windows Firewall With Advanced Security/Firewall'
Add-FakeEvent $FwLog 'Microsoft-Windows-Windows Firewall With Advanced Security' 2097 '2026-12-10T14:02:30Z' @($QueryRule, 'Supremo Remote Desktop', 1, ($Prof + '\downloads\supremo.exe'))
# The same rule changed later: a later "added" record must not replace the first.
Add-FakeEvent $FwLog 'Microsoft-Windows-Windows Firewall With Advanced Security' 2097 '2026-12-14T09:31:00Z' @($QueryRule, 'Supremo Remote Desktop', 1, ($Prof + '\downloads\supremo.exe'))
# A rule-deleted record (another number) is not a date for the rule.
Add-FakeEvent $FwLog 'Microsoft-Windows-Windows Firewall With Advanced Security' 2006 '2026-12-01T09:00:00Z' @('{EEEEEEEE-0000-0000-0000-000000000005}', 'Printer Suite')

# ---------- Context: Windows updates and the clock ----------
Add-FakeEvent 'System' 'Microsoft-Windows-WindowsUpdateClient' 19 '2026-12-12T03:10:00Z' @('2026-12 Cumulative Update for Windows 11 Version 24H2 for x64-based Systems (KB5099001)', '{0f0f0f0f-1111-2222-3333-444444444444}', 200)
Add-FakeEvent 'System' 'Microsoft-Windows-WindowsUpdateClient' 19 '2026-12-01T03:10:00Z' @('Security Intelligence Update (KB2267602)', '{0f0f0f0f-1111-2222-3333-555555555555}', 200)
$Cbs = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\Packages\'
Add-FakeKey ($Cbs + 'Package_for_RollupFix~31bf3856ad364e35~amd64~~26100.2605.1.10') (ConvertTo-TwoParts '2026-12-12T03:09:30Z')
Add-FakeKey ($Cbs + 'Package_for_KB5090000~31bf3856ad364e35~amd64~~26100.2314.1.3') (ConvertTo-TwoParts '2026-11-12T03:00:00Z')
Add-FakeKey ($Cbs + 'Package_1_for_KB5099001~31bf3856ad364e35~amd64~~26100.2605.1.10') (ConvertTo-TwoParts '2026-12-12T03:09:00Z')
Add-FakeKey ($Cbs + 'Microsoft-Windows-Foundation-Package~31bf3856ad364e35~amd64~~10.0.26100.1') @{ CurrentState = 112 }
# The clock: a small correction, and Windows setting itself on waking
# (reason 2). Neither is a jump.
Add-FakeEvent 'System' 'Microsoft-Windows-Kernel-General' 1 '2026-12-11T08:00:00Z' @(([DateTime]'2026-12-11T08:00:00.5Z'), ([DateTime]'2026-12-11T08:00:00.2Z'), [uint32]1)
Add-FakeEvent 'System' 'Microsoft-Windows-Kernel-General' 1 '2026-12-12T07:00:00Z' @(([DateTime]'2026-12-12T07:00:00Z'), ([DateTime]'2026-12-11T23:00:00Z'), [uint32]2)
