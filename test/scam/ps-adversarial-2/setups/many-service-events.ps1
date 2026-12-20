# settings, clean-pc: as service-disabled, but after the scam BITS changes
# its start type more than 3000 times (BITS moves between "auto start" and
# "demand start" by itself; here 3100 events). The collector reads only the
# newest 3000 7040 events ($ServiceEventsMax).
. (Join-Path $PSScriptRoot 'service-disabled.ps1')
$t0 = [DateTime]'2026-12-11T00:00:00Z'
for ($i = 0; $i -lt 3100; $i++) {
  $a = 'auto start'; $b = 'demand start'
  if ($i % 2) { $a = 'demand start'; $b = 'auto start' }
  Add-FakeEvent 'System' 'Service Control Manager' 7040 ($t0.AddSeconds(30 * $i)) @('Background Intelligent Transfer Service', $a, $b, 'BITS') @{ param1 = 'Background Intelligent Transfer Service'; param2 = $a; param3 = $b; param4 = 'BITS' }
}
