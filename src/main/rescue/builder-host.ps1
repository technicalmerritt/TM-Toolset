# TM Rescue builder: read-only questions about this PC, and PEBakery processes.
#
#   -Action hyperv          is Hyper-V turned on? READ-ONLY: it never turns it on or off.
#   -Action find  -Root D   PEBakery processes whose program is inside folder D
#   -Action stop  -Root D -ProcId N
#                           stop process N and what it started, but ONLY when its
#                           program is still inside folder D (the build folder's
#                           PhoenixPE copy), so nothing else can ever be stopped
#   -Action show  -Root D -ProcId N
#                           bring that PEBakery window to the front (same check)
#
# Output: one JSON document on stdout. Native commands (taskkill) run with
# ErrorActionPreference Continue and are judged by $LASTEXITCODE.

param(
  [Parameter(Mandatory = $true)][ValidateSet('hyperv', 'find', 'stop', 'show')][string]$Action,
  [string]$Root = '',
  [int]$ProcId = 0
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Emit($obj) { $obj | ConvertTo-Json -Depth 4 -Compress }

function Inside([string]$exe, [string]$dir) {
  if (-not $exe -or -not $dir) { return $false }
  $d = $dir.TrimEnd('\') + '\'
  return $exe.StartsWith($d, [StringComparison]::OrdinalIgnoreCase)
}

function Ours([string]$dir) {
  $out = @()
  foreach ($p in @(Get-CimInstance -ClassName Win32_Process -Filter "Name LIKE 'PEBakery%'" -ErrorAction SilentlyContinue)) {
    if (Inside "$($p.ExecutablePath)" $dir) { $out += [ordered]@{ pid = [int]$p.ProcessId; name = "$($p.Name)" } }
  }
  return ,$out
}

try {
  switch ($Action) {
    'hyperv' {
      $state = 'unknown'
      try {
        $f = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='Microsoft-Hyper-V-All'" -ErrorAction Stop
        if (-not $f) { $state = 'absent' }
        elseif ([int]$f.InstallState -eq 1) { $state = 'on' }
        else { $state = 'off' }
      } catch { $state = 'unknown' }
      Emit ([ordered]@{ ok = $true; hyperv = $state })
    }
    'find' {
      if (-not $Root) { throw 'No folder given.' }
      Emit ([ordered]@{ ok = $true; procs = (Ours $Root) })
    }
    'stop' {
      if (-not $Root -or $ProcId -le 0) { throw 'No process given.' }
      $hit = @(Ours $Root | Where-Object { $_.pid -eq $ProcId })
      if (-not $hit.Count) { Emit ([ordered]@{ ok = $true; stopped = $false }); break }
      $tk = Join-Path $env:SystemRoot 'System32\taskkill.exe'
      $ErrorActionPreference = 'Continue'
      & $tk /PID $ProcId /T /F 2>&1 | Out-Null
      $code = $LASTEXITCODE
      $ErrorActionPreference = 'Stop'
      Emit ([ordered]@{ ok = $true; stopped = ($code -eq 0) })
    }
    'show' {
      if (-not $Root -or $ProcId -le 0) { throw 'No process given.' }
      $hit = @(Ours $Root | Where-Object { $_.pid -eq $ProcId })
      $shown = $false
      if ($hit.Count) { try { $shown = [bool](New-Object -ComObject WScript.Shell).AppActivate($ProcId) } catch { $shown = $false } }
      Emit ([ordered]@{ ok = $true; shown = $shown })
    }
  }
} catch {
  Emit ([ordered]@{ ok = $false; error = "$($_.Exception.Message)" })
}
