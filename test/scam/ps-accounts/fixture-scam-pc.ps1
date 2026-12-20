# Fixture: the same home PC after a phone scammer was on it. SYNTHETIC: Sam
# Carter, DESKTOP-7Q2K, made-up SIDs and IDs, .example names and the
# 203.0.113.x addresses kept for documentation. Nothing here is from a real
# customer. The call was on Thursday 10 December 2026 at about 14:00 UTC; the
# tests scan from Wednesday 9 December 14:00 UTC (a day before).
#
# What the scammer did, as the PC's own records show it:
#   14:15 made an account "Support", switched it on, reset its password, put
#         it in Administrators and hid it from the sign-in screen
#   14:16 set Windows to sign in as Support by itself, with a stored password
#   14:18 added lines to the hosts file
#   14:19 set a proxy for Sam, two DNS servers by hand and a port forward
#   14:22 forced a Chrome extension in by policy, and loaded another from a
#         folder outside Chrome
#   14:25 deleted the account of Pat (whose folder is still there)
#   14:40 signed in as Support over Remote Desktop from 203.0.113.7

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$Hku  = 'HKU\' + $Sid
$Dom  = 'S-1-5-21-1111111111-2222222222-3333333333'
$Support = $Dom + '-1003'
$Pat = $Dom + '-1002'
$SA = 'Microsoft-Windows-Security-Auditing'
$RCM = 'Microsoft-Windows-TerminalServices-RemoteConnectionManager/Operational'
$LSM = 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'
$RDP = 'Microsoft-Windows-RemoteDesktopServices-RdpCoreTS/Operational'
Add-FakeLog $RDP
Add-FakeEvent $RDP 'Microsoft-Windows-RemoteDesktopServices-RdpCoreTS' 98 '2026-11-03T09:00:00Z' @{}

# ---------- Accounts ----------
Add-FakeUser @{ Name = 'Support'; Sid = $Support; Enabled = $true; Source = 'Local'; PasswordRequired = $true; PasswordLastSet = '2026-12-10T14:15:30Z'; LastLogon = '2026-12-10T14:40:00Z' }
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList' @{ Support = [int]0 } '2026-12-10T14:15:40Z'
Add-FakeMember 'S-1-5-32-544' $Support 'DESKTOP-7Q2K\Support'
Add-FakeMember 'S-1-5-32-555' $Support 'DESKTOP-7Q2K\Support'
# Pat was an administrator; Windows leaves the deleted account's SID in the
# group with no name (an orphaned member).
Add-FakeMember 'S-1-5-32-544' $Pat $null
# Pat's account was deleted; the folder and its ProfileList entry stayed.
$PL = 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
Add-FakeKey ($PL + '\' + $Pat) @{ ProfileImagePath = @{ kind = 'ExpandString'; data = '%SystemDrive%\Users\Pat' } } '2025-05-01T12:00:00Z'
Add-FakeDir 'C:\Users\Pat' '2025-05-01T12:00:05Z'
# A work account's folder whose domain cannot be reached: listed, never as deleted.
Add-FakeKey ($PL + '\S-1-5-21-9999999999-8888888888-7777777777-1105') @{ ProfileImagePath = 'C:\Users\sam.carter' } '2025-09-01T08:00:00Z'

# ---------- Account events ----------
$E = { param($id, $when, $data) Add-FakeEvent 'Security' $SA $id $when $data }
& $E 4720 '2026-12-10T14:15:00Z' ([ordered]@{ TargetUserName = 'Support'; TargetDomainName = 'DESKTOP-7Q2K'; TargetSid = $Support; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter'; SubjectDomainName = 'DESKTOP-7Q2K' })
& $E 4722 '2026-12-10T14:15:01Z' ([ordered]@{ TargetUserName = 'Support'; TargetDomainName = 'DESKTOP-7Q2K'; TargetSid = $Support; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter' })
& $E 4724 '2026-12-10T14:15:30Z' ([ordered]@{ TargetUserName = 'Support'; TargetDomainName = 'DESKTOP-7Q2K'; TargetSid = $Support; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter' })
& $E 4732 '2026-12-10T14:15:35Z' ([ordered]@{ MemberName = '-'; MemberSid = $Support; TargetUserName = 'Administrators'; TargetDomainName = 'Builtin'; TargetSid = 'S-1-5-32-544'; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter' })
& $E 4781 '2026-12-10T14:15:50Z' ([ordered]@{ OldTargetUserName = 'Support1'; NewTargetUserName = 'Support'; TargetDomainName = 'DESKTOP-7Q2K'; TargetSid = $Support; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter' })
& $E 4726 '2026-12-10T14:25:00Z' ([ordered]@{ TargetUserName = 'Pat'; TargetDomainName = 'DESKTOP-7Q2K'; TargetSid = $Pat; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter' })
# A change before the chosen date: not listed.
& $E 4738 '2026-11-20T10:00:00Z' ([ordered]@{ TargetUserName = 'Sam Carter'; TargetSid = $Sid; SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter' })

# ---------- Sign-ins ----------
& $E 4624 '2026-12-10T14:40:00Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = $Support; TargetUserName = 'Support'; TargetDomainName = 'DESKTOP-7Q2K'; LogonType = '10'; IpAddress = '203.0.113.7'; WorkstationName = 'WIN-EXAMPLE01'; ProcessName = 'C:\Windows\System32\svchost.exe'; ElevatedToken = '%%1842' })
& $E 4625 '2026-12-10T14:39:00Z' ([ordered]@{ SubjectUserSid = 'S-1-0-0'; TargetUserSid = 'S-1-0-0'; TargetUserName = 'administrator'; LogonType = '3'; IpAddress = '203.0.113.7'; WorkstationName = 'WIN-EXAMPLE01'; ProcessName = '-' })
& $E 4648 '2026-12-10T14:16:10Z' ([ordered]@{ SubjectUserSid = $Sid; SubjectUserName = 'Sam Carter'; TargetUserName = 'Support'; TargetDomainName = 'DESKTOP-7Q2K'; TargetServerName = 'localhost'; IpAddress = '::1'; ProcessName = 'C:\Windows\System32\consent.exe' })
& $E 4648 '2026-12-10T14:16:11Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; SubjectUserName = 'DESKTOP-7Q2K$'; TargetUserName = 'UMFD-1'; TargetServerName = 'localhost'; IpAddress = '-'; ProcessName = 'C:\Windows\System32\winlogon.exe' })
& $E 4624 '2026-12-10T14:16:12Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = $Sid; TargetUserName = 'Sam Carter'; LogonType = '2'; IpAddress = '-'; WorkstationName = 'DESKTOP-7Q2K'; ProcessName = 'C:\Windows\System32\consent.exe'; ElevatedToken = '%%1842' })
& $E 4624 '2026-12-10T14:16:13Z' ([ordered]@{ SubjectUserSid = 'S-1-5-18'; TargetUserSid = 'S-1-5-96-0-1'; TargetUserName = 'UMFD-1'; LogonType = '2'; IpAddress = '-'; WorkstationName = '-'; ProcessName = 'C:\Windows\System32\wininit.exe'; ElevatedToken = '%%1842' })

# ---------- Remote Desktop's own logs ----------
Add-FakeEvent $RCM 'Microsoft-Windows-TerminalServices-RemoteConnectionManager' 1149 '2026-12-10T14:39:58Z' ([ordered]@{ Param1 = 'Support'; Param2 = 'DESKTOP-7Q2K'; Param3 = '203.0.113.7' }) 'EventXML'
Add-FakeEvent $LSM 'Microsoft-Windows-TerminalServices-LocalSessionManager' 21 '2026-12-10T14:40:01Z' ([ordered]@{ User = 'DESKTOP-7Q2K\Support'; SessionID = '3'; Address = '203.0.113.7' }) 'EventXML'
Add-FakeEvent $LSM 'Microsoft-Windows-TerminalServices-LocalSessionManager' 24 '2026-12-10T15:40:00Z' ([ordered]@{ User = 'DESKTOP-7Q2K\Support'; SessionID = '3'; Address = '203.0.113.7' }) 'EventXML'
Add-FakeEvent $RDP 'Microsoft-Windows-RemoteDesktopServices-RdpCoreTS' 131 '2026-12-10T14:39:57Z' ([ordered]@{ ConnType = 'TCP'; ClientIP = '203.0.113.7:50123' })

# ---------- Auto-logon, with a stored password (a canary: it must never be read) ----------
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' ([ordered]@{ AutoAdminLogon = '1'; DefaultUserName = 'Support'; DefaultPassword = 'Canary-Pw-48213!'; AutoLogonCount = [int]-1 }) '2026-12-10T14:16:00Z'

# ---------- Proxy, hosts, DNS, port forwarding ----------
Add-FakeKey ($Hku + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings') ([ordered]@{ ProxyEnable = [int]1; ProxyServer = '203.0.113.20:8080' }) '2026-12-10T14:19:00Z'
$HostsText = @"
# Copyright (c) 1993-2009 Microsoft Corp.
#
# localhost name resolution is handled within DNS itself.
#	127.0.0.1       localhost
0.0.0.0 telemetry.example   # added by a privacy tool
203.0.113.9	www.bank.example bank.example
203.0.113.10 support.microsoft.example
"@
Add-FakeFile 'C:\Windows\System32\drivers\etc\hosts' @{ Text = $HostsText; Created = '2019-12-07T09:12:00Z'; Modified = '2026-12-10T14:18:00Z' }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\{0A1B2C3D-0000-4000-8000-000000000003}' @{ NameServer = '203.0.113.53,203.0.113.54' } '2026-12-10T14:19:10Z'
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp' @{ '0.0.0.0/3389' = '203.0.113.7/443' } '2026-12-10T14:19:30Z'

# ---------- Browser extensions ----------
$UD = $Prof + '\AppData\Local\Google\Chrome\User Data'
$Forced = 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk'
$Unpacked = 'abcdefghijklmnopabcdefghijklmnop'
$Pending = 'mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm'
Add-FakeKey 'HKLM\SOFTWARE\Policies\Google\Chrome\ExtensionInstallForcelist' @{ '1' = ($Forced + ';https://update.helpdesk.example/crx') } '2026-12-10T14:22:00Z'
Add-FakeKey ($Hku + '\SOFTWARE\Policies\Google\Chrome\ExtensionInstallForcelist') @{ '1' = $Pending } '2026-12-10T14:22:01Z'
Add-FakeDir ($UD + '\Default\Extensions\' + $Forced) '2026-12-10T14:22:30Z'
Add-FakeFile ($UD + '\Default\Extensions\' + $Forced + '\2.0.1_0\manifest.json') @{
  Text = '{ "name": "Secure Bank Helper", "version": "2.0.1", "manifest_version": 3, "permissions": ["tabs", "webRequest", "cookies", { "not": "a string" }], "host_permissions": ["<all_urls>"] }'
  Modified = '2026-12-10T14:22:31Z'
}
# Loaded unpacked from a folder in the root of C:, as in the 2026 QuickBooks support scam write-up.
Add-FakeDir 'C:\qb-help' '2026-12-10T14:21:00Z'
Add-FakeFile 'C:\qb-help\ext\manifest.json' @{ Text = '{ "name": "QB Help", "version": "0.3", "manifest_version": 3, "permissions": ["scripting", "storage"] }'; Modified = '2026-12-10T14:21:30Z' }
$DocsId = 'ghbmnnjooekpmoecnnnilnnbdlolhkhi'
Add-FakeFile ($UD + '\Default\Secure Preferences') @{ Text = ('{ "extensions": { "settings": { ' +
  '"' + $DocsId + '": { "location": 1, "state": 1, "first_install_time": "13387975200000000" }, ' +
  '"' + $Forced + '": { "location": 7, "disable_reasons": 0, "install_time": "13441386150000000" }, ' +
  '"' + $Unpacked + '": { "location": 4, "path": "C:\\qb-help\\ext", "state": 1, "install_time": "13441386125000000" }, ' +
  '"nmmhkkegccagdldgiimedpiccmgmieda": { "location": 5, "path": "nmmhkkegccagdldgiimedpiccmgmieda\\1.0.0.6_0" } } } }') }
# Edge: a second profile with one extension that is switched off.
$EUD = $Prof + '\AppData\Local\Microsoft\Edge\User Data'
$EdgeExt = 'pppppppppppppppppppppppppppppppp'
Add-FakeDir ($EUD + '\Profile 1\Extensions\' + $EdgeExt) '2026-12-11T09:00:00Z'
Add-FakeFile ($EUD + '\Profile 1\Extensions\' + $EdgeExt + '\1.0_0\manifest.json') @{ Text = '{ "name": "Coupons", "version": "1.0", "manifest_version": 2, "permissions": ["storage"] }'; Modified = '2026-12-11T09:00:01Z' }
Add-FakeFile ($EUD + '\Profile 1\Preferences') @{ Text = ('{ "extensions": { "settings": { "' + $EdgeExt + '": { "location": 1, "disable_reasons": [1] } } } }') }
