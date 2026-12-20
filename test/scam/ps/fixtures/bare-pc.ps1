# Fixture: a freshly set-up Windows PC nobody has been on. SYNTHETIC: nothing
# here is from a real customer. It has no remote-control program, no Syncro
# agent, nothing that starts by itself and no network, so the checks that are
# allowed to find nothing come back 'empty' (and the others still find Windows).
#
# The harness sets $global:TmStubSid and $global:TmStubProfile first.

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$Hku  = 'HKU\' + $Sid

Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '26100' }
Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid) @{ ProfileImagePath = $Prof }
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer')
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Run')
Add-FakeDir 'C:\Windows'
Add-FakeDir 'C:\Windows\Temp'
Add-FakeDir 'C:\ProgramData'
Add-FakeDir 'C:\Program Files'
Add-FakeDir 'C:\Program Files (x86)'
Add-FakeDir 'C:\Users\Public\Desktop'
Add-FakeDir $Prof '2026-12-01T10:00:00Z'
Add-FakeDir ($Prof + '\Downloads')
Add-FakeDir ($Prof + '\Desktop')
Add-FakeDir ($Prof + '\AppData\Local\Temp')
Add-FakeFile ($Prof + '\Downloads\welcome.pdf')
Add-FakeFile 'C:\Windows\System32\svchost.exe'
Add-FakeFile 'C:\Windows\System32\spoolsv.exe'
Add-FakeFile 'C:\Windows\System32\dhcpcore.dll'
Add-FakeFile 'C:\Windows\explorer.exe'
Add-FakeFile 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'

Add-FakeProcess @{ ProcessId = 4; Name = 'System'; ExecutablePath = $null; SessionId = 0; CreationDate = '2026-12-20T08:00:00Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 900; Name = 'svchost.exe'; ExecutablePath = 'C:\Windows\System32\svchost.exe'; SessionId = 0; CreationDate = '2026-12-20T08:00:05Z'; OwnerSid = 'S-1-5-18' }
Add-FakeProcess @{ ProcessId = 4200; Name = 'explorer.exe'; ExecutablePath = 'C:\Windows\explorer.exe'; SessionId = 1; CreationDate = '2026-12-20T08:01:40Z'; OwnerSid = $Sid }
Add-FakeProcess @{ ProcessId = $PID; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'; SessionId = 1; CreationDate = '2026-12-20T09:00:00Z'; OwnerSid = $Sid }

Add-FakeService @{ Name = 'Dhcp'; DisplayName = 'DHCP Client'; Type = 32; Start = 2; State = 'Running'; ProcessId = 900; Account = 'NT Authority\LocalService'; ImagePath = '%SystemRoot%\system32\svchost.exe -k LocalServiceNetworkRestricted -p'; ServiceDll = '%SystemRoot%\system32\dhcpcore.dll' }
Add-FakeService @{ Name = 'Spooler'; DisplayName = 'Print Spooler'; Type = 272; Start = 2; State = 'Running'; ProcessId = 1500; Account = 'LocalSystem'; ImagePath = '%SystemRoot%\System32\spoolsv.exe' }

# One installed program, with nothing that names a program file.
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{22222222-3333-4444-5555-666666666666}' @{ DisplayName = 'Windows Component Helper'; UninstallString = 'MsiExec.exe /X{22222222-3333-4444-5555-666666666666}' }

# Nothing starts by itself: empty Run keys, and one task that starts a COM handler, not a program.
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
$task = '<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Settings><Enabled>true</Enabled></Settings><Actions Context="Author"><ComHandler><ClassId>{00000000-0000-0000-0000-000000000001}</ClassId></ComHandler></Actions></Task>'
Add-FakeFile 'C:\Windows\System32\Tasks\Microsoft\Windows\Shell\IndexerAutomaticMaintenance' @{ Text = $task }

Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' @{ EnablePrefetcher = 3 }
Add-FakeFile 'C:\Windows\Prefetch\POWERSHELL.EXE-AAAA1111.pf' @{ Created = '2026-12-20T09:00:10Z'; Modified = '2026-12-20T09:00:10Z' }
