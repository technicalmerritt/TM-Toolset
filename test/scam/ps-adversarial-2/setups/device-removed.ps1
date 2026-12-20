# settings, clean-pc: during the scam (10 December, 14:35 UTC) the network
# adapter was uninstalled, so Kernel-PnP logged event 420 for it. A handful
# of ordinary 420 events follow. The control for many-device-events.
$PnpLog = 'Microsoft-Windows-Kernel-PnP/Configuration'
$Adv2Nic = 'PCI\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03\3&11583659&0&E8'
Add-FakeEvent $PnpLog 'Microsoft-Windows-Kernel-PnP' 420 '2026-12-10T14:35:00Z' @($Adv2Nic) @{ DeviceInstanceId = $Adv2Nic; DriverName = 'oem12.inf' }
for ($i = 0; $i -lt 5; $i++) {
  $id = 'SWD\PRINTENUM\{0A1B2C3D-0000-0000-0000-00000000000' + $i + '}'
  Add-FakeEvent $PnpLog 'Microsoft-Windows-Kernel-PnP' 420 (([DateTime]'2026-12-12T09:00:00Z').AddMinutes($i)) @($id) @{ DeviceInstanceId = $id }
}
