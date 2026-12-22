# TM Toolset - Issue Scanner tests: runs the collector's own helper functions
# for real (no fakes), as far as that is possible away from Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File helpers-probe.ps1 -Script <collect.ps1>
#
# It loads the top of the collector (everything above the registry helpers:
# the limits, Get-Reason, Read-Cim, Invoke-Limited, Invoke-Native) and tries:
#   - a second runspace that answers, one that fails, one that runs over its
#     limit, one that calls a command that is not there
#   - a real program that ends, one that runs over its limit (and is killed),
#     and one that does not exist
#   - the functions that need no Windows: Get-ExeOf, Expand-For, Get-External,
#     Test-SystemPlace, Get-Num, Get-Text, ConvertTo-Flag
# Prints one JSON object. The programs are /bin/sh and sleep, so this half is
# skipped by the test on a PC that has no /bin/sh.
param([Parameter(Mandatory = $true)][string]$Script)
$ErrorActionPreference = 'Stop'
$text = Get-Content -LiteralPath $Script -Raw
$cut = $text.IndexOf('Step ''Reading system information''')
if ($cut -lt 0) { throw 'The probe could not find where the collector''s helpers end.' }
$head = $text.Substring(0, $cut)
# The collector's own trap would end this probe on the first error it is meant to see.
$head = [regex]::Replace($head, '(?m)^trap \{.*$', '')
foreach ($n in @('SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP')) {
  $v = @{ SystemRoot = 'C:\Windows'; ProgramFiles = 'C:\Program Files'; 'ProgramFiles(x86)' = 'C:\Program Files (x86)'; ProgramW6432 = 'C:\Program Files'; USERPROFILE = 'C:\Users\Alex Rowan'; APPDATA = 'C:\Users\Alex Rowan\AppData\Roaming'; LOCALAPPDATA = 'C:\Users\Alex Rowan\AppData\Local'; TEMP = 'C:\Users\Alex Rowan\AppData\Local\Temp'; TMP = 'C:\Users\Alex Rowan\AppData\Local\Temp' }[$n]
  [Environment]::SetEnvironmentVariable($n, $v)
}
. ([scriptblock]::Create($head))
$ErrorActionPreference = 'Stop'

$r = [ordered]@{}
$sw = [Diagnostics.Stopwatch]::StartNew()

# ---------- The second runspace ----------
$a = Invoke-Limited '$Out[''sum''] = $A.x + $A.y' @{ x = 2; y = 3 } 5000
$r.limitedOk = [ordered]@{ state = $a.state; sum = $a.out['sum'] }
$a = Invoke-Limited '$Out[''before''] = 1; throw ''boom''' $null 5000
$r.limitedFail = [ordered]@{ state = $a.state; before = $a.out['before'] }
$a = Invoke-Limited 'Get-TmNoSuchCommand' $null 5000
$r.limitedMissing = [ordered]@{ state = $a.state }
$a = Invoke-Limited 'throw (New-Object System.UnauthorizedAccessException ''no'')' $null 5000
$r.limitedDenied = [ordered]@{ state = $a.state }
$t0 = $sw.ElapsedMilliseconds
$a = Invoke-Limited '$Out[''before''] = 1; Start-Sleep -Seconds 30; $Out[''after''] = 1' $null 1000
$r.limitedTimeout = [ordered]@{ state = $a.state; before = $a.out['before']; after = $a.out['after']; ms = ($sw.ElapsedMilliseconds - $t0); leftBehind = $script:LeftBehind }
$a = Invoke-Limited '$Out[''v''] = 7' $null 5000
$r.limitedAfterTimeout = [ordered]@{ state = $a.state; v = $a.out['v'] }
# A non-terminating error inside the body counts as a failure (the body runs with Stop).
$a = Invoke-Limited 'Write-Error ''soft''; $Out[''after''] = 1' $null 5000
$r.limitedSoftError = [ordered]@{ state = $a.state; after = $a.out['after'] }

# ---------- A real program ----------
if (Test-Path -LiteralPath '/bin/sh') {
  $n = Invoke-Native '/bin/sh' '-c "echo hello; exit 3"' 5000
  $r.nativeOk = [ordered]@{ state = $n.state; code = $n.code; text = $n.text.Trim() }
  $t0 = $sw.ElapsedMilliseconds
  $n = Invoke-Native '/bin/sh' '-c "sleep 30"' 1000
  $r.nativeTimeout = [ordered]@{ state = $n.state; code = $n.code; ms = ($sw.ElapsedMilliseconds - $t0) }
  $n = Invoke-Native '/tm-no-such-folder/no-such-program' '' 5000
  $r.nativeMissing = [ordered]@{ state = $n.state }
}

# ---------- The budget ----------
$r.limitNormal = Get-Limit 20000
$BudgetMs = 0
$r.budgetSpent = [ordered]@{ go = (Test-Go 'x', 'y'); limited = (Invoke-Limited '$Out[''v''] = 1' $null 5000).state; native = (Invoke-Native '/bin/sh' '-c "exit 0"' 5000).state; cim = (Read-Cim 'Win32_Anything').why; notRead = $script:NotRead }
$BudgetMs = 150000

# ---------- Reasons ----------
$r.reasons = [ordered]@{
  denied   = Get-Reason (New-Object System.UnauthorizedAccessException 'x')
  security = Get-Reason (New-Object System.Security.SecurityException 'x')
  inner    = Get-Reason (New-Object System.Exception ('outer', (New-Object System.UnauthorizedAccessException 'x')))
  missing  = Get-Reason (New-Object System.Management.Automation.CommandNotFoundException 'x')
  other    = Get-Reason (New-Object System.InvalidOperationException 'x')
  win32no  = Get-Reason (New-Object System.ComponentModel.Win32Exception 2)
  win32den = Get-Reason (New-Object System.ComponentModel.Win32Exception 5)
}

# ---------- Functions that need no Windows ----------
$sam = New-Object PSObject -Property @{ home = 'C:\Users\Sam Carter' }
$r.exe = [ordered]@{
  quoted      = Get-ExeOf '"C:\Program Files\App One\app.exe" /start' $null
  spaces      = Get-ExeOf 'C:\Program Files\App One\app.exe /start' $null
  host        = Get-ExeOf 'rundll32.exe C:\Tools\thing.dll,Run' $null
  bare        = Get-ExeOf 'cmd /c start x' $null
  envMachine  = Get-ExeOf '%SystemRoot%\system32\notepad.exe' $null
  envAccount  = Get-ExeOf '%APPDATA%\tool\tool.exe -q' $sam
  envTemp     = Get-ExeOf '"%TEMP%\run me.bat"' $sam
  envRunning  = Get-ExeOf '%APPDATA%\tool\tool.exe -q' $null
  script      = Get-ExeOf 'C:\Users\Sam Carter\go.vbs //x' $null
  json        = Get-ExeOf 'C:\Tools\data.json' $null
  unknown     = Get-ExeOf 'C:\Tools\thing' $null
  whole       = Get-ExeOf 'C:\Tools\thing' $null $true
  empty       = Get-ExeOf '   ' $null
  dollar      = Get-ExeOf '%USERPROFILE%\a.exe' (New-Object PSObject -Property @{ home = 'C:\Users\Cash$1' })
}
$r.place = [ordered]@{
  windows  = Test-SystemPlace 'C:\WINDOWS\System32\x.exe'
  pf       = Test-SystemPlace 'c:\program files\a\b.exe'
  pf86     = Test-SystemPlace 'C:\Program Files (x86)\a\b.exe'
  lookalike = Test-SystemPlace 'C:\WindowsOld\x.exe'
  user     = Test-SystemPlace 'C:\Users\Sam Carter\x.exe'
  bare     = Test-SystemPlace 'powershell.exe'
}
$r.external = [ordered]@{
  system = Get-External $true 'USB'; usb = Get-External $false 'usb'; sd = Get-External $false 'SD'; mmc = Get-External $false 'MMC'; fw = Get-External $false '1394'
  nvme = Get-External $false 'NVMe'; sata = Get-External $false 'SATA'; unknown = Get-External $false 'Unknown'; empty = Get-External $false ''; nothing = Get-External $false $null
}
$r.values = [ordered]@{
  num = Get-Num '12'; numNot = Get-Num 'abc'; numNull = Get-Num $null; numList = Get-Num @(1, 2)
  text = Get-Text '  a  '; textEmpty = Get-Text '   '
  flagTrue = ConvertTo-Flag 'True'; flagOne = ConvertTo-Flag 1; flagFalse = ConvertTo-Flag 'False'; flagOther = ConvertTo-Flag 'NotConfigured'; flagNull = ConvertTo-Flag $null
  list = @(Get-Val @{ a = [string[]]@('one') } 'a').Count; bytes = (Get-Val @{ a = [byte[]]@(1, 2, 3) } 'a').GetType().Name
}
[Console]::Out.WriteLine(($r | ConvertTo-Json -Depth 6 -Compress))
[Environment]::Exit(0)
