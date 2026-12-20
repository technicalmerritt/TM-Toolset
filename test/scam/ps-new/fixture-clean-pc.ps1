# Fixture: a working PC on which nothing is new since the chosen date.
# SYNTHETIC. Every source can be read and none holds anything dated on or
# after 10 December 2026, so every check must come back 'empty': the one
# status that may be worded as "nothing found".

$Sid  = $global:TmStubSid
$Prof = $global:TmStubProfile
$Hku  = 'HKU\' + $Sid

Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' @{ CurrentBuildNumber = '26100'; InstallDate = [int]1740909600 }
Add-FakeKey ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid) @{ ProfileImagePath = $Prof }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' @{ PROCESSOR_ARCHITECTURE = 'ARM64' }
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer')
Add-FakeKey ($Hku + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') @{ Desktop = '%USERPROFILE%\Desktop' }
Add-FakeDir 'C:\'
Add-FakeDir 'C:\Windows\Temp'
Add-FakeDir $Prof '2023-06-01T10:00:00Z'
Add-FakeDir ($Prof + '\Downloads')
Add-FakeDir ($Prof + '\Desktop')
Add-FakeDir ($Prof + '\AppData\Roaming')
Add-FakeDir ($Prof + '\AppData\Local')
Add-FakeFile 'C:\Windows\System32\svchost.exe'
Add-FakeFile 'C:\Windows\System32\spoolsv.exe'
Add-FakeProcess @{ ProcessId = $PID; ParentProcessId = 4242; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'; CreationDate = '2026-12-19T10:00:05Z' }
Add-FakeProcess @{ ProcessId = 4242; ParentProcessId = 800; Name = 'TM Toolset.exe'; ExecutablePath = 'E:\TM Toolset\TM Toolset.exe'; CreationDate = '2026-12-19T09:55:00Z' }

Add-FakeDir 'C:\Program Files\Office Suite' '2024-03-01T09:00:00Z'
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{0FF1CE00-0000-0000-0000-000000000001}' @{ DisplayName = 'Office Suite'; InstallDate = '20240301'; InstallLocation = 'C:\Program Files\Office Suite' } '2024-03-01T09:10:00Z'
Add-FakeService @{ Name = 'Spooler'; DisplayName = 'Print Spooler'; ImagePath = '%SystemRoot%\System32\spoolsv.exe'; State = 'Running' }
Add-FakeEvent 'System' 'EventLog' 6005 '2026-09-01T08:00:00Z' @()
Add-FakeEvent 'System' 'EventLog' 6013 '2026-12-19T09:59:00Z' @('86400')
Add-FakeFile ($Prof + '\Downloads\old-setup.exe') @{ Created = '2025-05-01T10:00:00Z'; Modified = '2025-05-01T10:00:00Z' }
Add-FakeFile 'C:\Windows\Prefetch\CHROME.EXE-0BADF00D.pf' @{ Created = '2026-10-20T09:00:00Z'; Modified = '2026-12-19T09:00:00Z' }
$latin = [Text.Encoding]::GetEncoding(28591)
Add-FakeFile 'C:\Windows\appcompat\pca\PcaAppLaunchDic.txt' @{ Bytes = $latin.GetBytes("C:\Program Files\Office Suite\write.exe|2026-11-20 09:00:00.000`r`n") }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules' ([ordered]@{
  '{AAAAAAAA-0000-0000-0000-000000000001}' = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=17|LPort=5353|App=%SystemRoot%\system32\svchost.exe|Svc=dnscache|Name=@FirewallAPI.dll,-28502|'
})
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\Packages\Microsoft-Windows-Foundation-Package~31bf3856ad364e35~amd64~~10.0.26100.1' @{ CurrentState = 112 }
