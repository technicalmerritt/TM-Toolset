# TM Toolset - Networking extras. DELIBERATELY SEPARATE from net.ps1 so a bug
# here cannot affect core networking (info/ping/discover/setprivate/speed).
#   Action = wifi     : current Wi-Fi interface details (netsh wlan show interfaces)
#   Action = dnsbench : DNS resolution-latency benchmark across common + current resolvers
# Streams @@STEP@@ for dnsbench; emits one JSON object. ASCII-only.
param([string]$Action = 'wifi')

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + (("" + $m) -replace '[^\x20-\x7E]', ' ')) } catch { } }
function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ').Trim() }
trap {
  $e = [ordered]@{ ok = $false; action = $Action; error = (("" + $_.Exception.Message) -replace '[^\x20-\x7E]', ' ') }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}

# Pull one "Label : value" field out of netsh output. Tolerant of the leading
# whitespace netsh uses; returns '' when the label is absent (non-English
# Windows may label fields differently, in which case the field reads blank).
function Get-NetshField { param([string]$Raw, [string]$Label)
  $m = [regex]::Match($Raw, '(?im)^\s*' + [regex]::Escape($Label) + '\s*:\s*(.+)$')
  if ($m.Success) { return (Clean $m.Groups[1].Value) }
  return ''
}

function Get-Wifi {
  $raw = ''
  try { $raw = (netsh wlan show interfaces 2>$null | Out-String) } catch { $raw = '' }
  if ((-not $raw) -or ($raw -match 'no wireless interface') -or ($raw -notmatch '(?im)^\s*SSID\s*:')) {
    return [ordered]@{ ok = $true; connected = $false }
  }
  $sig = Get-NetshField $raw 'Signal'
  $sigPct = $null
  $sm = [regex]::Match($sig, '(\d+)')
  if ($sm.Success) { $sigPct = [int]$sm.Groups[1].Value }
  return [ordered]@{
    ok        = $true
    connected = $true
    ssid      = Get-NetshField $raw 'SSID'
    state     = Get-NetshField $raw 'State'
    band      = Get-NetshField $raw 'Band'
    radio     = Get-NetshField $raw 'Radio type'
    signalPct = $sigPct
    rxMbps    = Get-NetshField $raw 'Receive rate (Mbps)'
    txMbps    = Get-NetshField $raw 'Transmit rate (Mbps)'
    channel   = Get-NetshField $raw 'Channel'
  }
}

function Get-Median {
  param($vals)
  if ((-not $vals) -or ($vals.Count -eq 0)) { return $null }
  $s = @($vals | Sort-Object)
  $n = $s.Count
  if (($n % 2) -eq 1) { return [double]$s[[int](($n - 1) / 2)] }
  return [double](($s[$n / 2 - 1] + $s[$n / 2]) / 2.0)
}

function Get-DnsBench {
  # Fair-benchmark method. Each resolver is queried DIRECTLY by IP, but the
  # Windows DNS Client cache is flushed before EVERY single lookup: without it,
  # Resolve-DnsName returns a locally cached record even when -Server is set, so
  # whichever resolver the OS already used (the current one, warmed by normal
  # browsing) always "wins" on repeat runs. Flushing forces a real round-trip to
  # the named server every time. We interleave resolvers inside each round and
  # take the MEDIAN across rounds so one blip or one warm cache cannot skew it.
  $domains = @('google.com', 'cloudflare.com', 'microsoft.com', 'wikipedia.org')
  $rounds  = 3
  $resolvers = @(
    [ordered]@{ name = 'Cloudflare'; ip = '1.1.1.1' },
    [ordered]@{ name = 'Google';     ip = '8.8.8.8' },
    [ordered]@{ name = 'Quad9';      ip = '9.9.9.9' }
  )
  $known = @('1.1.1.1', '8.8.8.8', '9.9.9.9')
  try {
    $cur = Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.ServerAddresses } |
      ForEach-Object { $_.ServerAddresses } |
      Select-Object -Unique
    foreach ($ip in $cur) {
      if ($ip -and ($known -notcontains $ip) -and ($ip -notmatch '^127\.') -and ($ip -notmatch '^169\.254\.')) {
        $resolvers += [ordered]@{ name = 'Current/ISP'; ip = $ip }
        $known += $ip
      }
    }
  } catch { }

  $acc = @{}
  foreach ($r in $resolvers) { $acc[$r.ip] = [ordered]@{ times = @(); fail = 0 } }

  for ($round = 1; $round -le $rounds; $round++) {
    Step ('Round ' + $round + ' of ' + $rounds + ' (flushing cache for a fair test)...')
    foreach ($d in $domains) {
      foreach ($r in $resolvers) {
        try { Clear-DnsClientCache -ErrorAction SilentlyContinue } catch { }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        try {
          $null = Resolve-DnsName -Name $d -Server $r.ip -Type A -DnsOnly -NoHostsFile -QuickTimeout -ErrorAction Stop
          $sw.Stop(); $acc[$r.ip].times += $sw.Elapsed.TotalMilliseconds
        } catch { $sw.Stop(); $acc[$r.ip].fail++ }
      }
    }
  }

  $out = @()
  foreach ($r in $resolvers) {
    $times = @($acc[$r.ip].times)
    $fail  = $acc[$r.ip].fail
    $med = $null; $avg = $null; $min = $null; $max = $null
    if ($times.Count -gt 0) {
      $med = [math]::Round((Get-Median $times), 1)
      $avg = [math]::Round((($times | Measure-Object -Average).Average), 1)
      $min = [math]::Round((($times | Measure-Object -Minimum).Minimum), 1)
      $max = [math]::Round((($times | Measure-Object -Maximum).Maximum), 1)
    }
    $out += [ordered]@{ name = $r.name; ip = $r.ip; medianMs = $med; avgMs = $avg; minMs = $min; maxMs = $max; samples = $times.Count; failed = $fail; total = ($domains.Count * $rounds); ok = ($times.Count -gt 0) }
  }
  return [ordered]@{ ok = $true; rounds = $rounds; resolvers = $out }
}

switch ($Action) {
  'wifi'     { (Get-Wifi)     | ConvertTo-Json -Depth 6 -Compress }
  'dnsbench' { (Get-DnsBench) | ConvertTo-Json -Depth 6 -Compress }
  default    { [Console]::Out.WriteLine('{"ok":false,"error":"unknown-action"}') }
}
