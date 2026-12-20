# TM Toolset - Scam recovery: the PC from the approved sample page.
# TEST CODE, never shipped and never run by the app. Synthetic data only.
#
# The clean PC, then what the scammer did on 10 December 2026 between 14:05
# and 15:05 (UTC), as the approved sample shows it:
#   - a Defender exclusion on a folder in the account's AppData\Roaming,
#   - Windows Update paused for five weeks,
#   - Remote Desktop switched on (and its service set to start automatically),
#   - Task Manager switched off for the account,
#   - the installer of the remote tool put in the Recycle Bin.

. (Join-Path $PSScriptRoot 'fixture-clean-pc.ps1')

$Svc = $Prof + '\AppData\Roaming\svc'

# Defender exclusion: in Defender's answer, in its registry key (the key's
# last write is when it changed) and in its own log (5007, with the time).
$global:TmFake.MpPref.ExclusionPath = @($Svc)
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\Paths' @{ $Svc = 0 } '2026-12-10T14:12:08Z'
Add-FakeEvent $DefLog 'Microsoft-Windows-Windows Defender' 5007 '2026-12-10T14:12:08Z' @() ([ordered]@{
  'Product Name' = 'Microsoft Defender Antivirus'; 'Product Version' = '4.18.24090.11'
  'Old Value' = ''; 'New Value' = ('HKLM\SOFTWARE\Microsoft\Windows Defender\Exclusions\Paths\' + $Svc + ' = 0x0')
})

# Windows Update paused until 14 January 2027.
Add-FakeKey 'HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' @{
  PauseUpdatesExpiryTime = '2027-01-14T14:15:40Z'; PauseUpdatesStartTime = '2026-12-10T14:15:40Z'
  PauseFeatureUpdatesStartTime = '2026-12-10T14:15:40Z'; PauseFeatureUpdatesEndTime = '2027-01-14T14:15:40Z'
  PauseQualityUpdatesStartTime = '2026-12-10T14:15:40Z'; PauseQualityUpdatesEndTime = '2027-01-14T14:15:40Z'
} '2026-12-10T14:15:40Z'

# Remote Desktop on, its service set to start automatically and running.
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Control\Terminal Server' @{ fDenyTSConnections = 0 } '2026-12-10T14:09:51Z'
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\TermService' @{ Start = 2 } '2026-12-10T14:09:52Z'
foreach ($s in @($global:TmFake.Services.ToArray())) { if ($s.Name -eq 'TermService') { $s.State = 'Running' } }
Add-FakeEvent 'System' 'Service Control Manager' 7040 '2026-12-10T14:09:52Z' @('Remote Desktop Services', 'demand start', 'auto start', 'TermService') @{ param1 = 'Remote Desktop Services'; param2 = 'demand start'; param3 = 'auto start'; param4 = 'TermService' }

# Task Manager switched off for the account.
Add-FakeKey ($HKU + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System') @{ DisableTaskMgr = 1 } '2026-12-10T14:21:03Z'

# The remote tool's installer, deleted at the end of the call.
Add-FakeFile ($bin + '\$IQ7K2M9.exe') (New-FakeRecycleRecord ($Prof + '\Downloads\RemoteHelperSetup.exe') 4718592 ([DateTime]'2026-12-10T15:02:44Z')) '2026-12-10T15:02:44Z'
Add-FakeFile ($bin + '\$RQ7K2M9.exe') ([byte[]](77, 90)) '2026-12-10T15:02:44Z'
