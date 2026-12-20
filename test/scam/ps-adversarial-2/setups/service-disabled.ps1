# settings, clean-pc: during the scam (10 December, 14:10 UTC) Windows Update
# (wuauserv) was set to Disabled; System event 7040 records it. The control
# for many-service-events.
if (-not $global:TmFake.Reg.ContainsKey('hkey_local_machine\system\currentcontrolset\services\wuauserv')) { throw 'setup: the fixture has no wuauserv key' }
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\wuauserv' @{ Start = 4 } '2026-12-10T14:10:00Z'
Add-FakeEvent 'System' 'Service Control Manager' 7040 '2026-12-10T14:10:00Z' @('Windows Update', 'demand start', 'disabled', 'wuauserv') @{ param1 = 'Windows Update'; param2 = 'demand start'; param3 = 'disabled'; param4 = 'wuauserv' }
