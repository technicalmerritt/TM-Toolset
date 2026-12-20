# settings, clean-pc: as device-removed, but after the scam the PC logs more
# than 2000 ordinary 420 events (one software device that Windows removes and
# re-adds at every restart or sleep, here 2100 times). The collector reads
# only the newest 2000 ($DeviceEventsMax).
$PnpLog = 'Microsoft-Windows-Kernel-PnP/Configuration'
$Adv2Nic = 'PCI\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03\3&11583659&0&E8'
Add-FakeEvent $PnpLog 'Microsoft-Windows-Kernel-PnP' 420 '2026-12-10T14:35:00Z' @($Adv2Nic) @{ DeviceInstanceId = $Adv2Nic; DriverName = 'oem12.inf' }
$sw = 'SWD\MMDEVAPI\{0.0.0.00000000}.{5C3B2A10-0000-0000-0000-000000000001}'
$t0 = [DateTime]'2026-12-11T00:00:00Z'
for ($i = 0; $i -lt 2100; $i++) {
  Add-FakeEvent $PnpLog 'Microsoft-Windows-Kernel-PnP' 420 ($t0.AddSeconds(60 * $i)) @($sw) @{ DeviceInstanceId = $sw }
}
