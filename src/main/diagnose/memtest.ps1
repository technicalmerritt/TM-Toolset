# TM Toolset - Diagnose: Windows Memory Diagnostic. Two actions:
#   result  (default) - read the last MemoryDiagnostics-Results entry from the
#                       System event log (Event ID 1201 detailed, else 1101).
#   launch            - start mdsched.exe (schedules the test; reboots when the
#                       tech chooses "Restart now"). Requires administrator.
# Read-only except for 'launch'. ASCII-only; single JSON object on stdout.
param([string]$Action = 'result')

$ErrorActionPreference = 'Continue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + ((("" + $m) -replace '[^\x20-\x7E]', ' '))) } catch { } }
function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ').Trim() }
trap {
  try { [Console]::Out.WriteLine('{"ok":false,"error":"memtest-failed"}') } catch { }
  exit 0
}

if ($Action -eq 'launch') {
  $isAdmin = [bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
  if (-not $isAdmin) { [Console]::Out.WriteLine('{"ok":false,"error":"admin"}'); exit 0 }
  Step 'Opening Windows Memory Diagnostic...'
  Start-Process 'mdsched.exe' | Out-Null
  [Console]::Out.WriteLine('{"ok":true,"launched":true}')
  exit 0
}

# --- result ---
Step 'Reading last memory-diagnostic result...'
$ev = $null
try {
  $ev = Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-MemoryDiagnostics-Results' } -MaxEvents 20 -ErrorAction Stop
} catch {
  # Provider has never logged (no test has run) -> not an error, just no result.
  [Console]::Out.WriteLine('{"ok":true,"found":false}')
  exit 0
}
if (-not $ev) { [Console]::Out.WriteLine('{"ok":true,"found":false}'); exit 0 }

$pick = ($ev | Where-Object { $_.Id -eq 1201 } | Select-Object -First 1)
if (-not $pick) { $pick = ($ev | Where-Object { $_.Id -eq 1101 } | Select-Object -First 1) }
if (-not $pick) { $pick = ($ev | Select-Object -First 1) }

$msg = Clean $pick.Message
$low = $msg.ToLower()
$passed = $null
if ($low -match 'no errors|detected no|no problems') { $passed = $true }
elseif ($low -match 'error|problem|hardware|fault') { $passed = $false }
$timeStr = ''
try { $timeStr = $pick.TimeCreated.ToString('yyyy-MM-dd HH:mm') } catch { }

$o = [ordered]@{
  ok     = $true
  found  = $true
  id     = [int]$pick.Id
  passed = $passed
  result = $msg
  time   = $timeStr
}
$o | ConvertTo-Json -Compress
