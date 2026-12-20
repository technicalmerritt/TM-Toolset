# Fixture base: an ordinary home PC before anyone else touched it. SYNTHETIC:
# Sam Carter, DESKTOP-7Q2K, made-up SIDs and IDs, .example names and the
# 192.0.2.x / 203.0.113.x addresses kept for documentation. Nothing here is
# from a real customer. Every fixture starts from this one.
#
# The harness sets $global:TmStubSid and $global:TmStubProfile first.

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$Hku  = 'HKU\' + $Sid
$Dom  = 'S-1-5-21-1111111111-2222222222-3333333333'
$global:TmFake.CurrentSid = $Sid

# ---------- Windows itself ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '26200' }
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer')
Add-FakeDir 'C:\Windows\System32\drivers\etc'
Add-FakeDir 'C:\Users\Public'

# ---------- Accounts ----------
Add-FakeUser @{ Name = 'Administrator'; Sid = ($Dom + '-500'); Enabled = $false; Source = 'Local'; PasswordRequired = $true }
Add-FakeUser @{ Name = 'Guest'; Sid = ($Dom + '-501'); Enabled = $false; Source = 'Local'; PasswordRequired = $false }
Add-FakeUser @{ Name = 'DefaultAccount'; Sid = ($Dom + '-503'); Enabled = $false; Source = 'Local'; PasswordRequired = $false }
Add-FakeUser @{ Name = 'WDAGUtilityAccount'; Sid = ($Dom + '-504'); Enabled = $false; Source = 'Local'; PasswordRequired = $true; PasswordLastSet = '2025-03-02T10:05:00Z' }
Add-FakeUser @{ Name = 'Sam Carter'; Sid = $Sid; Enabled = $true; Source = 'MicrosoftAccount'; PasswordRequired = $true; PasswordLastSet = '2025-03-02T10:20:00Z'; LastLogon = '2026-12-19T08:01:00Z' }
$PL = 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
Add-FakeKey ($PL + '\S-1-5-18') @{ ProfileImagePath = @{ kind = 'ExpandString'; data = '%systemroot%\system32\config\systemprofile' } }
Add-FakeKey ($PL + '\' + $Sid) @{ ProfileImagePath = @{ kind = 'ExpandString'; data = $Prof } } '2025-03-02T10:21:00Z'
Add-FakeDir $Prof '2025-03-02T10:21:05Z'
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' ([ordered]@{ AutoAdminLogon = '0'; DefaultUserName = 'Sam Carter'; DefaultDomainName = 'DESKTOP-7Q2K'; Shell = 'explorer.exe' }) '2026-11-20T09:00:00Z'

# ---------- Groups ----------
Add-FakeMember 'S-1-5-32-544' ($Dom + '-500') 'DESKTOP-7Q2K\Administrator'
Add-FakeMember 'S-1-5-32-544' $Sid 'DESKTOP-7Q2K\Sam Carter'
$global:TmFake.Groups['S-1-5-32-555'] = New-Object System.Collections.ArrayList
$global:TmFake.Groups['S-1-5-32-580'] = New-Object System.Collections.ArrayList

# ---------- Audit settings (auditpol /get /category:* /r) ----------
$global:TmFake.Auditpol.lines = @(
  'Machine Name,Policy Target,Subcategory,Subcategory GUID,Inclusion Setting,Exclusion Setting,Setting Value'
  'DESKTOP-7Q2K,System,Security State Change,{0CCE9210-69AE-11D9-BED3-505054503030},Success,,1'
  'DESKTOP-7Q2K,System,Logon,{0CCE9215-69AE-11D9-BED3-505054503030},Success and Failure,,3'
  'DESKTOP-7Q2K,System,Other Logon/Logoff Events,{0CCE921C-69AE-11D9-BED3-505054503030},No Auditing,,0'
  'DESKTOP-7Q2K,System,Process Creation,{0CCE922B-69AE-11D9-BED3-505054503030},No Auditing,,0'
  'DESKTOP-7Q2K,System,Audit Policy Change,{0CCE922F-69AE-11D9-BED3-505054503030},Success,,1'
  'DESKTOP-7Q2K,System,User Account Management,{0CCE9235-69AE-11D9-BED3-505054503030},Success,,1'
  'DESKTOP-7Q2K,System,Security Group Management,{0CCE9237-69AE-11D9-BED3-505054503030},Success,,1'
  ''
)

# ---------- Event logs ----------
$SA = 'Microsoft-Windows-Security-Auditing'
$RCM = 'Microsoft-Windows-TerminalServices-RemoteConnectionManager/Operational'
$LSM = 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'
Add-FakeLog 'Security'
Add-FakeLog 'System'
Add-FakeLog $RCM
Add-FakeLog $LSM
# (The RdpCoreTS log is not on this PC, as on some Home editions.)
Add-FakeEvent 'Security' $SA 4608 '2026-11-01T07:00:00Z' @{}
Add-FakeEvent 'System' 'EventLog' 6005 '2026-10-15T07:00:00Z' @{}
Add-FakeEvent $LSM 'Microsoft-Windows-TerminalServices-LocalSessionManager' 21 '2026-10-20T08:00:00Z' ([ordered]@{ User = 'DESKTOP-7Q2K\Sam Carter'; SessionID = '1'; Address = 'LOCAL' }) 'EventXML'
# Sam signs in at the PC most days, before and after the chosen date.
Add-FakeEvent 'Security' $SA 4624 '2026-12-08T08:00:00Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = $Sid; TargetUserName = 'Sam Carter'; TargetDomainName = 'DESKTOP-7Q2K'; LogonType = '2'; IpAddress = '127.0.0.1'; WorkstationName = 'DESKTOP-7Q2K'; ProcessName = 'C:\Windows\System32\svchost.exe'; ElevatedToken = '%%1843' })
Add-FakeEvent 'Security' $SA 4624 '2026-12-14T08:00:00Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = $Sid; TargetUserName = 'Sam Carter'; TargetDomainName = 'DESKTOP-7Q2K'; LogonType = '2'; IpAddress = '127.0.0.1'; WorkstationName = 'DESKTOP-7Q2K'; ProcessName = 'C:\Windows\System32\svchost.exe'; ElevatedToken = '%%1843' })
# Windows itself signing in services: never listed.
Add-FakeEvent 'Security' $SA 4624 '2026-12-14T08:00:01Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = 'S-1-5-18'; TargetUserName = 'SYSTEM'; LogonType = '5'; IpAddress = '-'; WorkstationName = '-'; ProcessName = 'C:\Windows\System32\services.exe'; ElevatedToken = '%%1842' })
Add-FakeEvent 'Security' $SA 4624 '2026-12-14T08:00:02Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = 'S-1-5-90-0-2'; TargetUserName = 'DWM-2'; LogonType = '2'; IpAddress = '-'; WorkstationName = '-'; ProcessName = 'C:\Windows\System32\winlogon.exe'; ElevatedToken = '%%1842' })
Add-FakeEvent $LSM 'Microsoft-Windows-TerminalServices-LocalSessionManager' 21 '2026-12-14T08:00:03Z' ([ordered]@{ User = 'DESKTOP-7Q2K\Sam Carter'; SessionID = '1'; Address = 'LOCAL' }) 'EventXML'

# ---------- Settings ----------
Add-FakeKey ($Hku + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings') ([ordered]@{ ProxyEnable = [int]0; ProxyOverride = '<local>' }) '2026-06-01T09:00:00Z'
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\Connections' @{ WinHttpSettings = [byte[]](0x18, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }

# ---------- Network ----------
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters' @{ DataBasePath = @{ kind = 'ExpandString'; data = '%SystemRoot%\System32\drivers\etc' }; Hostname = 'DESKTOP-7Q2K' }
$Wifi = '{0A1B2C3D-0000-4000-8000-000000000003}'
Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\' + $Wifi) @{ DhcpNameServer = '192.168.1.1'; EnableDHCP = [int]1 } '2026-12-19T08:00:00Z'
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\{0A1B2C3D-0000-4000-8000-000000000004}' @{ EnableDHCP = [int]1 }
Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Services\Tcpip6\Parameters\Interfaces\' + $Wifi) @{ Dhcpv6Iaid = [int]1234 }
Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Control\Network\{4D36E972-E325-11CE-BFC1-08002BE10318}\' + $Wifi + '\Connection') @{ Name = 'Wi-Fi' }
$HostsText = @"
# Copyright (c) 1993-2009 Microsoft Corp.
#
# This is a sample HOSTS file used by Microsoft TCP/IP for Windows.
#
# localhost name resolution is handled within DNS itself.
#	127.0.0.1       localhost
#	::1             localhost
"@
Add-FakeFile 'C:\Windows\System32\drivers\etc\hosts' @{ Text = $HostsText; Created = '2019-12-07T09:12:00Z'; Modified = '2019-12-07T09:12:00Z' }

# ---------- Browsers ----------
$UD = $Prof + '\AppData\Local\Google\Chrome\User Data'
$DocsId = 'ghbmnnjooekpmoecnnnilnnbdlolhkhi'
Add-FakeDir ($UD + '\Default\Extensions\' + $DocsId) '2025-04-01T10:00:00Z'
Add-FakeFile ($UD + '\Default\Extensions\' + $DocsId + '\1.92.1_0\manifest.json') @{
  Text = '{ "name": "__MSG_extName__", "default_locale": "en_GB", "version": "1.92.1", "manifest_version": 3, "permissions": ["alarms", "storage", "unlimitedStorage"], "host_permissions": ["https://docs.google.example/*"] }'
  Modified = '2026-11-02T09:00:00Z'
}
Add-FakeFile ($UD + '\Default\Extensions\' + $DocsId + '\1.92.1_0\_locales\en_GB\messages.json') @{ Text = '{ "extName": { "message": "Google Docs Offline" } }' }
Add-FakeFile ($UD + '\Default\Secure Preferences') @{ Text = ('{ "extensions": { "settings": { "' + $DocsId + '": { "location": 1, "state": 1, "first_install_time": "13387975200000000", "install_time": "13387975200000000" } } }, "protection": { "macs": { } } }') }
Add-FakeFile ($UD + '\Default\Preferences') @{ Text = '{ "profile": { "name": "Person 1" }, "extensions": { "ui": { "developer_mode": false } } }' }
Add-FakeFile ($UD + '\Local State') @{ Text = '{ }' }
