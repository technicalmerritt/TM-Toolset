# TM Toolset - Issue Scanner data collector
# READ-ONLY. Gathers system diagnostics and emits a single JSON object on stdout.
# Makes no changes to the system.
#
# Three rules this script keeps (collector 2.0.0):
#   1. A list is always a JSON list: [] for none, [x] for one. PowerShell unrolls
#      a list that is returned from a script block or function (one item becomes
#      a bare object), so every list is built in a variable and assigned as @(...).
#   2. A check that could not run is "not read", never "fine": its field is null
#      and the check is named in notRead with one reason code
#      (no-cmdlet, denied, timeout, skipped, failed, no-answer).
#   3. Every read has its own time limit, so one hung read costs one check, not
#      the whole scan. No decision rests on words in a command's output.
#
# Nothing here has been run on Windows by the author of this version: the logic
# was run on PowerShell 7 against stubs. Each "bench-owed" note marks a Windows
# behaviour that still needs checking on a real PC.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

# Progress markers go to stderr (never stdout) so they can't corrupt the JSON.
# Each marker carries a step index and the fixed total so the UI can show a real
# progress bar ("step N of M"), not just a spinner. Keep $StepTotal in sync with
# the number of Step calls below.
$script:StepN     = 0
$script:StepTotal = 11
function Step { param($m) $script:StepN++; try { [Console]::Error.WriteLine('@@STEP@@' + [string]$script:StepN + '/' + [string]$script:StepTotal + ' ' + $m) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }

# ---------- Time limits ----------
# The whole collector has BudgetMs. Once it is spent, every read not yet started
# is "skipped" and the JSON is still written. scan.js allows 210 s in all.
$BudgetMs      = 150000
$CimTimeoutSec = 20       # every CIM read (-OperationTimeoutSec)
$LimitMs       = 20000    # a cmdlet with no time limit of its own
$DiskLimitMs   = 15000    # one disk's reliability counters
$EventLimitMs  = 30000    # one event-log query
$TaskLimitMs   = 30000    # the scheduled-task list
$ImageLimitMs  = 60000    # the Windows image health check
$TailMs        = 30000    # how far past the budget a read that has started may run
$MaxEvents     = 2000     # events fetched by one query
$MaxTasks      = 200      # entries in the tasks list
$script:Clock   = [Diagnostics.Stopwatch]::StartNew()
$script:NotRead = [ordered]@{}

# The first reason given for a check is the one kept.
function Set-NotRead { param([string]$Check, [string]$Why)
  if (-not $script:NotRead.Contains($Check)) { $script:NotRead[$Check] = $Why }
}
function Test-Budget { return ($script:Clock.ElapsedMilliseconds -lt $BudgetMs) }
# A limit cut down so that a read started near the end of the budget still ends
# well inside the runner's limit.
function Get-Limit { param([int]$Ms)
  $left = $BudgetMs - $script:Clock.ElapsedMilliseconds + $TailMs
  return [int][math]::Max(1000, [math]::Min([double]$Ms, [double]$left))
}

# Why a read failed, as one of the reason codes. Never reads the message text.
# NativeErrorCode is CIM's own error name (AccessDenied, InvalidClass ...) on a
# CIM error and the Win32 error number on a failed program start. [bench-owed:
# the names are from the .NET types, not from a run on Windows.]
function Get-Reason { param($Err)
  $ex = $null
  if ($Err -is [Management.Automation.ErrorRecord]) { $ex = $Err.Exception } elseif ($Err -is [Exception]) { $ex = $Err }
  for ($i = 0; $i -lt 6 -and $null -ne $ex; $i++) {
    if ($ex -is [Management.Automation.CommandNotFoundException]) { return 'no-cmdlet' }
    if ($ex -is [UnauthorizedAccessException] -or $ex -is [Security.SecurityException]) { return 'denied' }
    $native = ''
    try { $native = "$($ex.NativeErrorCode)" } catch { $native = '' }
    if ($native -eq 'AccessDenied' -or $native -eq '5') { return 'denied' }
    if ($native -eq 'InvalidClass' -or $native -eq 'InvalidNamespace' -or $native -eq '2' -or $native -eq '3') { return 'no-cmdlet' }
    $hr = 0
    try { $hr = [int]$ex.HResult } catch { $hr = 0 }
    if ($hr -eq -2147024891) { return 'denied' }   # 0x80070005, access denied
    $ex = $ex.InnerException
  }
  return 'failed'
}
function Get-NativeCode { param($Err)
  try { return "$($Err.Exception.NativeErrorCode)" } catch { return '' }
}

# One CIM read with its own limit: @{ ok; rows; why; native }. rows is a list.
function Read-Cim { param([string]$Class, [string]$Namespace = 'root\cimv2', [string]$Filter = '', [string[]]$Property = $null)
  $r = @{ ok = $false; rows = @(); why = 'failed'; native = '' }
  if (-not (Test-Budget)) { $r.why = 'skipped'; return $r }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try {
    $a = @{ ClassName = $Class; Namespace = $Namespace; OperationTimeoutSec = $CimTimeoutSec; ErrorAction = 'Stop' }
    if ($Filter) { $a.Filter = $Filter }
    if ($Property) { $a.Property = $Property }
    $r.rows = @(Get-CimInstance @a)
    $r.ok = $true
    $r.why = ''
  } catch {
    $r.why = Get-Reason $_
    $r.native = Get-NativeCode $_
    # A read that failed only when its limit was reached is a timeout.
    if ($r.why -eq 'failed' -and $sw.ElapsedMilliseconds -ge (($CimTimeoutSec * 1000) - 500)) { $r.why = 'timeout' }
  }
  return $r
}

# A cmdlet with no time limit of its own runs in a second runspace of this
# process, and is given TimeoutMs (the pattern of Invoke-TimeLimited in Boot
# repair). Body is script text; it gets $Out (a shared table for its answers)
# and $A (its arguments). Returns @{ state; out }, state being ok, timeout,
# skipped or a failure reason. What the body stored before a timeout is kept.
# A read that runs over is asked to stop and its runspace is left behind (it
# ends with the process); the next read gets a new one.
# [bench-owed: module auto-loading in the second runspace for the Storage,
# Defender, BitLocker, NetSecurity, ScheduledTasks and Dism cmdlets.]
#
# Most of these commands are functions inside a Windows module, and a module's
# function does not see the "Stop" set below (Microsoft's about_Scopes, read 22
# December 2026: "Functions from a module don't run in a child scope of the
# calling scope"). An ordinary error would then come back as "no rows". So every
# such command is given -ErrorAction Stop itself, or is run through Read-Rows.
$script:WorkRs = $null
$script:LeftBehind = 0
# For the reads that list many things (disks, tasks, connections): one item that
# fails must not lose the rest. Gives @{ rows; err }: the rows that came back and
# the first error. No rows and an error is a failure.
$RowsHead = @'
function Read-Rows { param([string]$Name, [hashtable]$With = @{})
  $e = $null
  $rows = @(& $Name @With -ErrorAction SilentlyContinue -ErrorVariable e)
  $first = $null
  foreach ($x in @($e)) { if ($null -ne $x) { $first = $x; break } }
  if ($rows.Count -eq 0 -and $null -ne $first) { throw $first }
  return @{ rows = $rows; err = $first }
}
'@
# Ends this process at once, after the answer is written (see the last lines).
function Stop-Now {
  try { [Console]::Out.Flush(); [Console]::Error.Flush() } catch { }
  [Environment]::Exit(0)
}
function New-TmRunspace {
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  return $rs
}
function Invoke-Limited { param([string]$Body, $A, [int]$TimeoutMs)
  $res = @{ state = 'failed'; out = [hashtable]::Synchronized(@{}) }
  if (-not (Test-Budget)) { $res.state = 'skipped'; return $res }
  $ps = $null
  try {
    if ($null -eq $script:WorkRs) { $script:WorkRs = New-TmRunspace }
    $text = 'param($Out, $A)' + "`n" + '$ErrorActionPreference = ''Stop''' + "`n" + '$ProgressPreference = ''SilentlyContinue''' + "`n" + 'try {' + "`n" + $Body + "`n" + '} catch { $Out[''__err''] = $_ }'
    $ps = [powershell]::Create()
    $ps.Runspace = $script:WorkRs
    [void]$ps.AddScript($text, $true)
    [void]$ps.AddArgument($res.out)
    [void]$ps.AddArgument($A)
    $h = $ps.BeginInvoke()
    if ($h.AsyncWaitHandle.WaitOne((Get-Limit $TimeoutMs))) {
      $res.state = 'ok'
      try { [void]$ps.EndInvoke($h) } catch { $res.state = Get-Reason $_ }
      if ($res.out.ContainsKey('__err')) { $res.state = Get-Reason $res.out['__err'] }
      try { $ps.Dispose() } catch { }
      return $res
    }
    try { [void]$ps.BeginStop($null, $null) } catch { }
    $script:WorkRs = $null
    $script:LeftBehind++
    $res.state = 'timeout'
    return $res
  } catch {
    try { if ($ps) { $ps.Dispose() } } catch { }
    $script:WorkRs = $null
    $res.state = 'failed'
    return $res
  }
}
# Why one part of a limited read is missing.
function Get-PartWhy { param($Res, [string]$ErrKey)
  if ($Res.out.ContainsKey($ErrKey)) { return (Get-Reason $Res.out[$ErrKey]) }
  if ($Res.state -eq 'ok') { return 'failed' }
  return $Res.state
}

# Ends a program and everything it started (Dism.exe starts DismHost.exe).
# taskkill /T follows the tree, so it runs while the parent is still alive, as in
# ps-runner.js. Its own output is kept away from stdout, which carries the JSON.
# Kill($true) does the same where .NET has it; Windows PowerShell has only Kill().
function Stop-Tree { param($Process)
  $tk = $null
  try {
    $exe = "$env:SystemRoot".TrimEnd('\') + '\System32\taskkill.exe'
    if ([IO.File]::Exists($exe)) {
      $psi = New-Object Diagnostics.ProcessStartInfo
      $psi.FileName = $exe
      $psi.Arguments = "/PID $($Process.Id) /T /F"
      $psi.UseShellExecute = $false
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      $psi.CreateNoWindow = $true
      $tk = [Diagnostics.Process]::Start($psi)
      [void]$tk.WaitForExit(5000)
    }
  } catch { }
  try { if ($tk) { $tk.Dispose() } } catch { }
  try { $Process.Kill($true) } catch { try { $Process.Kill() } catch { } }
}
# A Windows program, started as a process and given TimeoutMs; it is ended, with
# anything it started, if it runs over. Returns @{ state; code; text }: state is ok (it ended; code is
# its exit code), timeout, skipped or a failure reason.
function Invoke-Native { param([string]$Exe, [string]$Arguments, [int]$TimeoutMs)
  $r = @{ state = 'failed'; code = $null; text = '' }
  if (-not (Test-Budget)) { $r.state = 'skipped'; return $r }
  $p = $null
  try {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $Exe
    $psi.Arguments = $Arguments
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $p = [Diagnostics.Process]::Start($psi)
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit((Get-Limit $TimeoutMs))) {
      Stop-Tree $p
      $r.state = 'timeout'
      return $r
    }
    $r.code = [int]$p.ExitCode
    # The program has ended. Its output normally ends with it; a helper program
    # it started can hold the pipe open, so the wait for the text is limited too.
    if (-not $outTask.Wait(5000)) { $r.state = 'timeout'; return $r }
    $r.text = "$($outTask.Result)"
    $r.state = 'ok'
  } catch {
    $r.state = Get-Reason $_
  } finally {
    try { if ($p) { $p.Dispose() } } catch { }
  }
  return $r
}

# Every check starts with Test-Go: once the budget is spent the check is
# "skipped" and its fields stay null. An error inside a check is recorded with
# Set-Failed and the scan carries on.
function Test-Go { param([string[]]$Checks)
  if (Test-Budget) { return $true }
  foreach ($c in @($Checks)) { Set-NotRead $c 'skipped' }
  return $false
}
function Set-Failed { param([string]$Check, $Err) Set-NotRead $Check (Get-Reason $Err) }
# Is the error (or one inside it) of this .NET type?
function Test-ErrType { param($Err, [type]$Type)
  $ex = $null
  if ($Err -is [Management.Automation.ErrorRecord]) { $ex = $Err.Exception } elseif ($Err -is [Exception]) { $ex = $Err }
  for ($i = 0; $i -lt 6 -and $null -ne $ex; $i++) {
    if ($Type.IsInstanceOfType($ex)) { return $true }
    $ex = $ex.InnerException
  }
  return $false
}

# ---------- The registry ----------
# Read through .NET so that "the key is not there" (null), "access refused"
# (an error) and "read" are three different answers. Paths are written the
# PowerShell way: HKLM:\..., HKCU:\..., Registry::HKEY_USERS\<sid>\...
function Open-RegKey { param([string]$Path)
  $p = "$Path"
  if ($p -like 'Registry::*') { $p = $p.Substring(10) }
  $i = $p.IndexOf('\')
  $head = $p; $sub = ''
  if ($i -ge 0) { $head = $p.Substring(0, $i); $sub = $p.Substring($i + 1).Trim('\') }
  $root = $null
  switch ($head.TrimEnd(':').ToUpperInvariant()) {
    'HKLM'               { $root = [Microsoft.Win32.Registry]::LocalMachine }
    'HKEY_LOCAL_MACHINE' { $root = [Microsoft.Win32.Registry]::LocalMachine }
    'HKCU'               { $root = [Microsoft.Win32.Registry]::CurrentUser }
    'HKEY_CURRENT_USER'  { $root = [Microsoft.Win32.Registry]::CurrentUser }
    'HKU'                { $root = [Microsoft.Win32.Registry]::Users }
    'HKEY_USERS'         { $root = [Microsoft.Win32.Registry]::Users }
    'HKCR'               { $root = [Microsoft.Win32.Registry]::ClassesRoot }
    'HKEY_CLASSES_ROOT'  { $root = [Microsoft.Win32.Registry]::ClassesRoot }
  }
  if ($null -eq $root) { throw ('Unknown registry root: ' + $head) }
  if (-not $sub) { return $root }
  return $root.OpenSubKey($sub)
}
# Closes a key that Open-RegKey opened (never one of the five roots).
function Close-RegKey { param($Key)
  try { if ($null -ne $Key -and "$($Key.Name)".Contains('\')) { $Key.Close() } } catch { }
}
# A key's values as a table (value name -> value, names not case-sensitive), or
# $null when the key is not there. Text is given as stored, %VARIABLES% not expanded.
function Get-RegValues { param([string]$Path)
  $k = Open-RegKey $Path
  if ($null -eq $k) { return $null }
  $h = @{}
  try {
    foreach ($n in @($k.GetValueNames())) { $h[$n] = $k.GetValue($n, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
  } finally { Close-RegKey $k }
  return $h
}
# The names of a key's subkeys (the caller wraps the answer in @()). Nothing
# when the key is not there.
function Get-RegSubKeys { param([string]$Path)
  $k = Open-RegKey $Path
  if ($null -eq $k) { return }
  $names = @()
  try { $names = @($k.GetSubKeyNames()) } finally { Close-RegKey $k }
  foreach ($n in $names) { $n }
}
function Get-Val { param($Table, [string]$Name)
  if ($null -eq $Table -or -not $Table.ContainsKey($Name)) { return $null }
  $v = $Table[$Name]
  # A list (a multi-line or binary value) is handed back whole: a plain
  # "return" would unroll it, and a one-item list would become a bare item.
  if ($v -is [array]) { return , $v }
  return $v
}
# A folder and something inside it, joined with one backslash.
function Join-Dir { param([string]$Folder, [string]$Child) return ("$Folder".TrimEnd('\') + '\' + $Child) }
# A registry value as a whole number, or $null when it is absent or not a number.
function Get-Num { param($v)
  if ($null -eq $v) { return $null }
  if ($v -is [array]) { return $null }
  $n = [long]0
  if ([long]::TryParse("$v", [ref]$n)) { return $n }
  return $null
}
# A registry value as text, or $null when it is absent or empty.
function Get-Text { param($v)
  if ($null -eq $v) { return $null }
  $s = "$v".Trim()
  if ($s) { return $s }
  return $null
}
function ConvertTo-Flag { param($v)
  if ($null -eq $v) { return $null }
  if ($v -is [bool]) { return $v }
  $s = "$v"
  if ($s -eq 'True' -or $s -eq '1') { return $true }
  if ($s -eq 'False' -or $s -eq '0') { return $false }
  return $null
}

# ---------- Small seams (the tests swap these for fakes) ----------
function Get-MySid { return [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
function Test-Folder { param([string]$Path) return [bool](Test-Path -LiteralPath $Path -PathType Container) }
function Test-IsAdmin {
  return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
# What is in a folder, as { name; path } rows: Kind is File, Directory or Any.
# Nothing when the folder is not there.
function Get-Children { param([string]$Path, [string]$Kind = 'Any')
  $a = @{ LiteralPath = $Path; Force = $true; ErrorAction = 'SilentlyContinue' }
  if ($Kind -eq 'File') { $a.File = $true } elseif ($Kind -eq 'Directory') { $a.Directory = $true }
  foreach ($f in @(Get-ChildItem @a)) { @{ name = "$($f.Name)"; path = "$($f.FullName)" } }
}
# The hosts file as one piece of text, or $null when there is no hosts file.
function Get-HostsText {
  $p = Join-Dir "$env:SystemRoot" 'System32\drivers\etc\hosts'
  if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { return $null }
  return [IO.File]::ReadAllText($p)
}

# Every Windows account on this PC, not only the admin account running the
# app. A customer with a standard account is often elevated with a separate
# admin, and then HKCU and $env:APPDATA are the admin's, not the customer's.
# Registry checks read each loaded user hive under HKEY_USERS (as privacy.ps1
# does); file checks read each profile folder. The running account comes first.
# Local and Microsoft accounts have S-1-5-21 SIDs; work accounts on a PC joined
# to Microsoft Entra ID (Azure AD) have S-1-12-1 SIDs.
function Get-UserAccounts {
  $me = ''
  try { $me = "$(Get-MySid)" } catch { $me = '' }
  $loaded = @{}
  foreach ($sid in @(Get-RegSubKeys 'Registry::HKEY_USERS')) {
    if ("$sid" -match '^S-1-(5-21|12-1)-[0-9-]+$') { $loaded["$sid"] = $true }
  }
  $list = @()
  $root = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
  foreach ($sid in @(Get-RegSubKeys $root)) {
    if ("$sid" -notmatch '^S-1-(5-21|12-1)-[0-9-]+$') { continue }
    $dir = Get-Text (Get-Val (Get-RegValues ($root + '\' + $sid)) 'ProfileImagePath')
    if (-not $dir) { continue }
    $dir = [Environment]::ExpandEnvironmentVariables($dir)
    $hive = $null
    if ($sid -eq $me) { $hive = 'HKCU:' } elseif ($loaded.ContainsKey("$sid")) { $hive = "Registry::HKEY_USERS\$sid" }
    $list += New-Object PSObject -Property @{ sid = "$sid"; name = ($dir.TrimEnd('\') -split '\\')[-1]; home = $dir; hive = $hive; me = ($sid -eq $me) }
  }
  $mine = @($list | Where-Object { $_.me })
  if (-not $mine.Count) {
    $myName = "$env:USERNAME"; if (-not $myName) { $myName = 'this account' }
    $mine = @(New-Object PSObject -Property @{ sid = $me; name = $myName; home = "$env:USERPROFILE"; hive = 'HKCU:'; me = $true })
  }
  return @($mine + @($list | Where-Object { -not $_.me }))
}

# ---------- Where a startup entry or task runs from ----------
# %VARIABLES% in Text, expanded. For an entry that belongs to an account, the
# five per-user folders are that account's own, not the running account's.
function Expand-For { param([string]$Text, $Account)
  $t = "$Text"
  if ($null -ne $Account -and $Account.home) {
    $h = "$($Account.home)".TrimEnd('\')
    $map = [ordered]@{ USERPROFILE = $h; LOCALAPPDATA = ($h + '\AppData\Local'); APPDATA = ($h + '\AppData\Roaming'); TEMP = ($h + '\AppData\Local\Temp'); TMP = ($h + '\AppData\Local\Temp') }
    foreach ($n in @($map.Keys)) { $t = [regex]::Replace($t, ('(?i)%' + $n + '%'), ("$($map[$n])").Replace('$', '$$')) }
  }
  return [Environment]::ExpandEnvironmentVariables($t)
}
# The program a command line starts: a quoted path, or the text up to the first
# program-like file name, quotes removed and variables expanded. For cmd,
# powershell, rundll32, wscript, cscript and mshta it is that host program.
# $null when it cannot be worked out. Whole: the text is a program path with no
# arguments (a task's Execute field), so with no file name found it is all of it.
$ExeExt = 'exe|com|bat|cmd|scr|vbs|js|ps1|lnk'
function Get-ExeOf { param([string]$Command, $Account, [bool]$Whole = $false)
  $t = "$Command".Trim()
  if (-not $t) { return $null }
  $exe = $null
  if ($t.StartsWith('"')) {
    $end = $t.IndexOf('"', 1)
    if ($end -gt 1) { $exe = $t.Substring(1, $end - 1) }
  } else {
    $first = ($t -split '\s+', 2)[0]
    if (($first -match ('(?i)\.(' + $ExeExt + ')$')) -or ($first -notmatch '[\\/]')) { $exe = $first }
    else {
      $m = [regex]::Match($t, ('(?i)^(.+?\.(' + $ExeExt + '))(?=[\s,"]|$)'))
      if ($m.Success) { $exe = $m.Groups[1].Value } elseif ($Whole) { $exe = $t }
    }
  }
  if (-not $exe) { return $null }
  $exe = (Expand-For $exe $Account).Trim()
  if (-not $exe) { return $null }
  return $exe
}
# Is Exe inside Windows' own folder or a Program Files folder?
function Test-SystemPlace { param([string]$Exe)
  $e = "$Exe".ToLowerInvariant().Replace('/', '\')
  foreach ($root in @($env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432)) {
    if (-not $root) { continue }
    $r = "$root".TrimEnd('\').ToLowerInvariant() + '\'
    if ($e.StartsWith($r)) { return $true }
  }
  return $false
}

# ---------- External and USB disks ----------
# One rule, the Drives tab's: the disk Windows runs from is never external; a
# disk on USB, SD, MMC or 1394 is; a disk whose bus Windows did not give is
# unknown ($null); anything else (SATA, NVMe, RAID ...) is part of this PC.
function Get-External { param([bool]$IsSystem, $Bus)
  if ($IsSystem) { return $false }
  $b = "$Bus".Trim().ToUpperInvariant()
  if (-not $b -or $b -eq 'UNKNOWN') { return $null }
  if (@('USB', 'SD', 'MMC', '1394') -contains $b) { return $true }
  return $false
}

# Any terminating error is reported to stderr with a FATAL marker; nothing goes to stdout.
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

Step 'Reading system information'

$out = [ordered]@{}
$out.generatedAt      = (Get-Date).ToString('o')
$out.collectorVersion = '2.0.0'
# Filled in at the very end; set here so it sits near the top of the JSON.
$out.notRead          = $null
$out.tasksTruncated   = $false

# The accounts the per-user checks below read (startup, proxy, policy and .exe
# hijacks, browser extensions). Names are for the screen only. If the list of
# accounts cannot be read, only the running account is checked and the scan
# says so (notRead.accounts).
$accounts = @()
try { $accounts = @(Get-UserAccounts) } catch { Set-Failed 'accounts' $_; $accounts = @() }
if (-not $accounts.Count) { $accounts = @(New-Object PSObject -Property @{ sid = ''; name = "$env:USERNAME"; home = "$env:USERPROFILE"; hive = 'HKCU:'; me = $true }) }
$hives = @($accounts | Where-Object { $_.hive })
$homes = @($accounts | Where-Object { $_.home -and (Test-Folder $_.home) })
$out.accountsChecked = [ordered]@{
  names     = @($accounts | ForEach-Object { "$($_.name)" })
  registry  = $hives.Count
  folders   = $homes.Count
  notLoaded = @($accounts | Where-Object { -not $_.hive } | ForEach-Object { "$($_.name)" })
}

# ---------- System / OS ----------
# Four CIM reads. A read that fails leaves its own fields null and names
# "system" in notRead; the fields from the reads that worked are still given.
$os = $null; $cs = $null; $bios = $null; $cpu = $null
if (Test-Go 'system', 'memory') {
  $r = Read-Cim 'Win32_OperatingSystem'
  if ($r.ok -and $r.rows.Count) { $os = $r.rows[0] } else { $why = $r.why; if ($r.ok) { $why = 'no-answer' }; Set-NotRead 'system' $why; Set-NotRead 'memory' $why }
  $r = Read-Cim 'Win32_ComputerSystem'
  if ($r.ok -and $r.rows.Count) { $cs = $r.rows[0] } else { $why = $r.why; if ($r.ok) { $why = 'no-answer' }; Set-NotRead 'system' $why }
  $r = Read-Cim 'Win32_BIOS'
  if ($r.ok -and $r.rows.Count) { $bios = $r.rows[0] } else { $why = $r.why; if ($r.ok) { $why = 'no-answer' }; Set-NotRead 'system' $why }
  $r = Read-Cim 'Win32_Processor'
  if ($r.ok -and $r.rows.Count) { $cpu = $r.rows[0] } else { $why = $r.why; if ($r.ok) { $why = 'no-answer' }; Set-NotRead 'system' $why }
}

$sys = [ordered]@{}
$sys.caption        = $os.Caption
$sys.version        = $os.Version
# The build number, the display version (22H2 ...), the edition and the update
# revision. The build comes from CIM, or failing that from the registry; it is
# null, never 0, when neither gave it.
$cv = $null
try { $cv = Get-RegValues 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' } catch { Set-Failed 'windowsVersion' $_ }
$build = $null
if ($os) { $build = Get-Num $os.BuildNumber }
if ($null -eq $build) { $build = Get-Num (Get-Val $cv 'CurrentBuildNumber') }
if ($null -eq $build -or $build -le 0) { $build = $null; Set-NotRead 'windowsVersion' 'no-answer' }
if ($null -eq $cv) { Set-NotRead 'windowsVersion' 'no-answer' }
$sys.buildNumber    = $build
$sys.displayVersion = Get-Text (Get-Val $cv 'DisplayVersion')
$sys.editionId      = Get-Text (Get-Val $cv 'EditionID')
$sys.ubr            = Get-Num (Get-Val $cv 'UBR')
$sys.osArch         = $os.OSArchitecture
$sys.installDate    = Safe { $os.InstallDate.ToString('o') }
$sys.lastBoot       = Safe { $os.LastBootUpTime.ToString('o') }
$sys.uptimeHours    = Safe { [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1) }
$sys.manufacturer   = $cs.Manufacturer
$sys.model          = $cs.Model
$sys.systemType     = $cs.SystemType
$sys.cpu            = $cpu.Name
$sys.cpuCores       = $cpu.NumberOfCores
$sys.cpuLogical     = $cpu.NumberOfLogicalProcessors
$sys.ramGB          = $null
if ($cs -and $cs.TotalPhysicalMemory) { $sys.ramGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) }
$sys.biosVersion    = $bios.SMBIOSBIOSVersion
$sys.serial         = $bios.SerialNumber
$isAdmin = $false
try { $isAdmin = [bool](Test-IsAdmin) } catch { $isAdmin = $false }
$sys.isAdmin        = $isAdmin

# Secure Boot. On a PC that starts the old (BIOS) way the command says "not
# supported on this platform": that is an answer (null, as before), not a
# failed read. Any other error is a failed read.
# [bench-owed: the error type on a BIOS PC is from memory, not from a run.]
$sys.secureBoot = $null
if (Test-Go 'secureBoot') {
  $res = Invoke-Limited '$Out[''v''] = [bool](Confirm-SecureBootUEFI -ErrorAction Stop)' $null $LimitMs
  if ($res.state -eq 'ok' -and $res.out.ContainsKey('v')) { $sys.secureBoot = [bool]$res.out['v'] }
  elseif ($res.out.ContainsKey('__err') -and (Test-ErrType $res.out['__err'] ([PlatformNotSupportedException]))) { $sys.secureBoot = $null }
  else { Set-NotRead 'secureBoot' $res.state }
}

# TPM: is there one (Get-Tpm), and, when there is, its version (CIM, needs
# admin). When Get-Tpm does not answer, both are null and "tpm" is not read.
$sys.tpmPresent = $null
$sys.tpmVersion = $null
if (Test-Go 'tpm') {
  $res = Invoke-Limited '$t = Get-Tpm -ErrorAction Stop; $Out[''present''] = $t.TpmPresent' $null $LimitMs
  if ($res.state -eq 'ok' -and $null -ne $res.out['present']) { $sys.tpmPresent = [bool]$res.out['present'] }
  else { $why = $res.state; if ($why -eq 'ok') { $why = 'no-answer' }; Set-NotRead 'tpm' $why }
  if ($sys.tpmPresent -eq $true) {
    $r = Read-Cim 'Win32_Tpm' 'root\cimv2\security\microsofttpm'
    if ($r.ok) { if ($r.rows.Count) { $sys.tpmVersion = $r.rows[0].SpecVersion } }
    else { Set-NotRead 'tpm' $r.why }
  }
}
$out.system = $sys

# ---------- Memory ----------
$out.memory = $null
if ($os) {
  $mem = [ordered]@{}
  $mem.totalMB = [math]::Round($os.TotalVisibleMemorySize / 1024)
  $mem.freeMB  = [math]::Round($os.FreePhysicalMemory / 1024)
  if ($os.TotalVisibleMemorySize) {
    $mem.usedPct = [math]::Round((1 - ($os.FreePhysicalMemory / $os.TotalVisibleMemorySize)) * 100)
  }
  $out.memory = $mem
}

# ---------- The storage map: physical disks, partitions, volumes ----------
# One read, in the second runspace, used by the volume, disk and optimise
# checks below. Each of its three parts is stored as soon as it has been read,
# so a part that hangs does not lose the parts before it.
$StorageBody = $RowsHead + "`n" + @'
try {
  $got = Read-Rows 'Get-PhysicalDisk'
  $disks = @($got.rows)
  $list = New-Object System.Collections.ArrayList
  foreach ($d in $disks) {
    [void]$list.Add(@{ raw = $d; id = "$($d.DeviceId)"; friendlyName = $d.FriendlyName; mediaType = "$($d.MediaType)"; busType = "$($d.BusType)"; size = $d.Size; health = "$($d.HealthStatus)"; operational = "$($d.OperationalStatus)" })
  }
  $Out['disks'] = $list
  if ($got.err) { $Out['disksErr'] = $got.err }
} catch { $Out['disksErr'] = $_ }
try {
  $list = New-Object System.Collections.ArrayList
  foreach ($p in @(Get-Partition -ErrorAction Stop)) {
    $l = "$($p.DriveLetter)"
    if ($l -match '^[A-Za-z]$') { [void]$list.Add(@{ letter = $l.ToUpperInvariant(); disk = "$($p.DiskNumber)" }) }
  }
  $Out['parts'] = $list
} catch { $Out['partsErr'] = $_ }
try {
  $list = New-Object System.Collections.ArrayList
  foreach ($v in @(Get-Volume -ErrorAction Stop)) {
    $l = "$($v.DriveLetter)"
    if ($l -match '^[A-Za-z]$') { [void]$list.Add(@{ letter = $l.ToUpperInvariant(); driveType = "$($v.DriveType)"; path = "$($v.Path)" }) }
  }
  $Out['vols'] = $list
} catch { $Out['volsErr'] = $_ }
'@
$stDisks = $null; $stParts = $null; $stVols = $null
$stDisksWhy = 'skipped'; $stPartsWhy = 'skipped'; $stVolsWhy = 'skipped'
if (Test-Budget) {
  $st = Invoke-Limited $StorageBody $null $LimitMs
  # Every PC that is running has a disk, so an empty list is no answer. Disks that
  # came back with an error beside them are used, and the check is still named.
  if ($st.out.ContainsKey('disks')) {
    $stDisks = @($st.out['disks'].ToArray())
    if ($stDisks.Count -eq 0) { $stDisks = $null; $stDisksWhy = 'no-answer' }
    elseif ($st.out.ContainsKey('disksErr')) { Set-NotRead 'physicalDisks' (Get-PartWhy $st 'disksErr') }
  } else { $stDisksWhy = Get-PartWhy $st 'disksErr' }
  if ($st.out.ContainsKey('parts')) { $stParts = @($st.out['parts'].ToArray()) } else { $stPartsWhy = Get-PartWhy $st 'partsErr' }
  if ($st.out.ContainsKey('vols'))  { $stVols  = @($st.out['vols'].ToArray()) }  else { $stVolsWhy  = Get-PartWhy $st 'volsErr' }
}
# Drive letter -> disk number, and disk number -> disk.
$diskOfLetter = @{}
foreach ($p in @($stParts)) { if ($null -ne $p) { $n = Get-Num $p.disk; if ($null -ne $n) { $diskOfLetter[$p.letter] = [int]$n } } }
$sysLetter = ("$env:SystemDrive").TrimEnd(':').ToUpperInvariant()
# Which physical disk hosts the OS (system) drive, so rules can flag a
# mechanical system drive without false-flagging a PC that correctly has an SSD
# boot drive plus an HDD data drive.
$sysDiskNumber = $null
if ($sysLetter -and $diskOfLetter.ContainsKey($sysLetter)) { $sysDiskNumber = $diskOfLetter[$sysLetter] }
$diskByNumber = @{}
foreach ($d in @($stDisks)) {
  if ($null -eq $d) { continue }
  $n = Get-Num $d.id
  $d.number = $null
  if ($null -ne $n) { $d.number = [int]$n; $diskByNumber[[int]$n] = $d }
  $d.isSystem = ($null -ne $sysDiskNumber -and $null -ne $d.number -and $d.number -eq $sysDiskNumber)
  $d.external = Get-External $d.isSystem $d.busType
}
# External, for something that sits on disk number N (null when N is unknown).
function Get-ExternalOfDisk { param($Number)
  if ($null -eq $Number) { return $null }
  if ($diskByNumber.ContainsKey([int]$Number)) { return $diskByNumber[[int]$Number].external }
  return $null
}

# ---------- Volumes (fixed disks) ----------
# Each volume says which disk it is on and whether that disk is external, so a
# customer's drive in a USB caddy is never reported as part of this PC.
$out.volumes = $null
$volLetters = $null
if (Test-Go 'volumes', 'volumeDisks') {
  $r = Read-Cim 'Win32_LogicalDisk' 'root\cimv2' 'DriveType=3'
  if (-not $r.ok) { Set-NotRead 'volumes' $r.why }
  elseif (-not $r.rows.Count) { Set-NotRead 'volumes' 'no-answer' }
  else {
    try {
      $list = @()
      $volLetters = @{}
      $missing = $false
      foreach ($v in $r.rows) {
        $freePct = 0
        if ($v.Size) { $freePct = [math]::Round(($v.FreeSpace / $v.Size) * 100) }
        $letter = ("$($v.DeviceID)").TrimEnd(':').ToUpperInvariant()
        $volLetters[$letter] = $true
        $isSys = ($letter -and $letter -eq $sysLetter)
        $num = $null; $bus = $null; $ext = $null
        if ($diskOfLetter.ContainsKey($letter)) { $num = $diskOfLetter[$letter] }
        if ($null -ne $num -and $diskByNumber.ContainsKey($num)) {
          $bus = "$($diskByNumber[$num].busType)"
          if (-not $bus) { $bus = $null }
          # The disk's own answer, so a disk and the volumes on it always agree (a
          # second volume on the USB disk Windows runs from is not external).
          $ext = $diskByNumber[$num].external
          if ($isSys) { $ext = $false }
        } else {
          # The disk was not found (a storage space or a dynamic disk, or the map
          # was not read): all three are unknown. For a data volume that is how
          # such a PC always answers, so it is not a failed check; for the volume
          # Windows runs from it is one. That volume is still never external.
          $num = $null
          if ($isSys) { $ext = $false; $missing = $true }
        }
        $list += [ordered]@{
          drive      = $v.DeviceID
          label      = $v.VolumeName
          sizeGB     = [math]::Round($v.Size / 1GB, 1)
          freeGB     = [math]::Round($v.FreeSpace / 1GB, 1)
          freePct    = $freePct
          isSystem   = [bool]$isSys
          diskNumber = $num
          busType    = $bus
          external   = $ext
        }
      }
      $out.volumes = @($list)
      if ($null -eq $stParts) { Set-NotRead 'volumeDisks' $stPartsWhy }
      elseif ($null -eq $stDisks) { Set-NotRead 'volumeDisks' $stDisksWhy }
      elseif ($missing) { Set-NotRead 'volumeDisks' 'no-answer' }
    } catch { $out.volumes = $null; $volLetters = $null; Set-Failed 'volumes' $_ }
  }
}

# ---------- Scheduled tasks (one read, used twice) ----------
# The whole task list is read once, here, in the second runspace. The optimise
# check below needs one task from it; the persistence checks later use the rest.
$TaskBody = $RowsHead + "`n" + @'
$list = New-Object System.Collections.ArrayList
$got = Read-Rows 'Get-ScheduledTask'
foreach ($t in @($got.rows)) {
  $acts = New-Object System.Collections.ArrayList
  foreach ($act in @($t.Actions)) { if ($null -ne $act) { [void]$acts.Add(@{ execute = "$($act.Execute)"; arguments = "$($act.Arguments)" }) } }
  [void]$list.Add(@{ name = "$($t.TaskName)"; path = "$($t.TaskPath)"; state = "$($t.State)"; actions = $acts })
}
$Out['tasks'] = $list
if ($got.err) { $Out['tasksErr'] = $got.err }
'@
$allTasks = $null
$tasksWhy = 'skipped'
if (Test-Budget) {
  $res = Invoke-Limited $TaskBody $null $TaskLimitMs
  # Windows always has scheduled tasks of its own: an empty list is no answer. A
  # list that came with an error (one damaged task, say) is used, and the check is
  # still named.
  if ($res.state -eq 'ok' -and $res.out.ContainsKey('tasks') -and $res.out['tasks'].Count) {
    $allTasks = @($res.out['tasks'].ToArray())
    if ($res.out.ContainsKey('tasksErr')) { Set-NotRead 'tasks' (Get-PartWhy $res 'tasksErr') }
  }
  else { $tasksWhy = $res.state; if ($tasksWhy -eq 'ok') { $tasksWhy = 'no-answer' } }
}

# ---------- Drive optimisation (TRIM / defrag) ----------
# When Windows' storage optimiser last ran on each fixed drive: the "Last run" date that
# Defragment and Optimize Drives shows, from HKLM\SOFTWARE\Microsoft\Dfrg\Statistics\
# Volume{GUID}\LastRunTime (16-byte SYSTEMTIME, UTC; all zeros = never). Readable without
# admin. Same source as src/main/drives/optimise.ps1 (Get-DfrgLastRun).
# TRIM is asked of fsutil, as the Drives tab does; only the setting's name and
# its digit are read (never a translated word), and only when fsutil ended with
# exit code 0. [bench-owed: the line on a non-English Windows.]
$out.optimise = $null
if (Test-Go 'optimise') {
  try {
    $opt = [ordered]@{ trimOn = $null; taskFound = $null; taskEnabled = $null; volumes = $null }
    $nat = Invoke-Native (Join-Dir "$env:SystemRoot" 'System32\fsutil.exe') 'behavior query DisableDeleteNotify' $LimitMs
    if ($nat.state -ne 'ok') { Set-NotRead 'optimise' $nat.state }
    elseif ($nat.code -ne 0) { Set-NotRead 'optimise' 'failed' }
    else {
      $m = [regex]::Match($nat.text, 'NTFS\s+DisableDeleteNotify\s*=\s*([01])')
      if (-not $m.Success) { $m = [regex]::Match($nat.text, '(?m)^\s*DisableDeleteNotify\s*=\s*([01])') }
      if ($m.Success) { $opt.trimOn = ($m.Groups[1].Value -eq '0') } else { Set-NotRead 'optimise' 'no-answer' }
    }
    if ($null -eq $allTasks) { Set-NotRead 'optimise' $tasksWhy }
    else {
      $task = $null
      foreach ($t in $allTasks) { if ($t.name -eq 'ScheduledDefrag' -and ("$($t.path)").Trim('\') -eq 'Microsoft\Windows\Defrag') { $task = $t; break } }
      $opt.taskFound = [bool]$task
      if ($task) { $opt.taskEnabled = ($task.state -ne 'Disabled') }
    }
    if ($null -eq $stVols) { Set-NotRead 'optimise' $stVolsWhy }
    elseif ($null -eq $volLetters) { Set-NotRead 'optimise' 'skipped' }
    else {
      $byGuid = @{}
      foreach ($v in $stVols) {
        if ($v.driveType -ne 'Fixed' -or -not $v.path) { continue }
        if (-not $volLetters.ContainsKey($v.letter)) { continue }
        $g = [regex]::Match("$($v.path)", 'Volume\{[0-9A-Fa-f-]+\}')
        if ($g.Success) { $byGuid[$g.Value.ToLowerInvariant()] = $v.letter }
      }
      $runs = @{}
      $statKey = 'HKLM:\SOFTWARE\Microsoft\Dfrg\Statistics'
      foreach ($k in @(Get-RegSubKeys $statKey)) {
        $L = $byGuid[("$k").ToLowerInvariant()]
        if (-not $L) { continue }
        $b = Get-Val (Get-RegValues ($statKey + '\' + $k)) 'LastRunTime'
        if ($null -eq $b -or $b -isnot [byte[]] -or $b.Length -lt 16) { continue }
        $w = @(0..7 | ForEach-Object { [int][BitConverter]::ToUInt16($b, $_ * 2) })
        if ($w[0] -lt 2000) { continue }
        $runs[$L] = Safe { (New-Object DateTime ($w[0], $w[1], $w[3], $w[4], $w[5], $w[6], $w[7], [DateTimeKind]::Utc)).ToString('o') }
      }
      $vols = @()
      foreach ($L in @($byGuid.Values | Sort-Object -Unique)) {
        $media = 'Unknown'
        if ($diskOfLetter.ContainsKey($L) -and $diskByNumber.ContainsKey($diskOfLetter[$L])) {
          $mt = "$($diskByNumber[$diskOfLetter[$L]].mediaType)"
          if ($mt -eq 'SSD' -or $mt -eq 'HDD') { $media = $mt }
        }
        $vols += [ordered]@{ drive = "$($L):"; media = $media; lastRun = $runs[$L] }
      }
      $opt.volumes = @($vols)
    }
    $out.optimise = $opt
  } catch { $out.optimise = $null; Set-Failed 'optimise' $_ }
}

Step 'Checking storage and drive health'
# ---------- Physical disks + SMART / reliability ----------
# The reliability counters (wear, temperature, power-on hours) are read one
# disk at a time, each with its own limit, so one disk that does not answer
# costs only its own counters. reliabilityRead says whether a disk gave any.
$out.physicalDisks = $null
if (Test-Go 'physicalDisks') {
  if ($null -eq $stDisks) { Set-NotRead 'physicalDisks' $stDisksWhy }
  else {
    try {
      $list = @()
      $overruns = 0
      foreach ($d in $stDisks) {
        $wear = $null; $temp = $null; $hours = $null; $got = $false
        if ($overruns -lt 2 -and (Test-Budget)) {
          $res = Invoke-Limited '$rc = $A.disk | Get-StorageReliabilityCounter -ErrorAction Stop; if ($null -ne $rc) { $Out[''wear''] = $rc.Wear; $Out[''temp''] = $rc.Temperature; $Out[''hours''] = $rc.PowerOnHours }' @{ disk = $d.raw } $DiskLimitMs
          if ($res.state -eq 'timeout') { $overruns++ }
          if ($res.state -eq 'ok') {
            $wear = $res.out['wear']; $temp = $res.out['temp']; $hours = $res.out['hours']
            $got = ($null -ne $wear -or $null -ne $temp -or $null -ne $hours)
          }
        }
        $sizeGB = $null
        if ($null -ne $d.size) { $sizeGB = [math]::Round($d.size / 1GB) }
        $list += [ordered]@{
          friendlyName    = $d.friendlyName
          mediaType       = $d.mediaType
          busType         = $d.busType
          sizeGB          = $sizeGB
          healthStatus    = $d.health
          operational     = $d.operational
          wearPct         = $wear
          temperatureC    = $temp
          powerOnHours    = $hours
          isSystem        = [bool]$d.isSystem
          number          = $d.number
          external        = $d.external
          reliabilityRead = [bool]$got
        }
      }
      $out.physicalDisks = @($list)
    } catch { $out.physicalDisks = $null; Set-Failed 'physicalDisks' $_ }
  }
}

# Win32_DiskDrive, read once: it ties a SMART instance name to a disk number
# (PNPDeviceID -> Index) and gives the model and serial for disk errors.
$driveByIndex = @{}
$drivesRead = $false
if (Test-Budget) {
  $r = Read-Cim 'Win32_DiskDrive' 'root\cimv2' '' @('Index', 'PNPDeviceID', 'Model', 'SerialNumber')
  if ($r.ok) { $drivesRead = $true; foreach ($d in $r.rows) { $driveByIndex["$($d.Index)"] = $d } }
}
# The disk number behind a SMART instance name: the name is the disk's PnP id
# with "_0" on the end (the same match Boot repair makes).
function Get-DiskOfInstance { param([string]$Instance)
  $want = ("$Instance" -replace '_\d+$', '').ToUpperInvariant()
  if (-not $want) { return $null }
  foreach ($k in @($driveByIndex.Keys)) {
    if (("$($driveByIndex[$k].PNPDeviceID)").ToUpperInvariant() -eq $want) { return [int](Get-Num $k) }
  }
  return $null
}

# ---------- SMART failure attributes (needs admin; root\wmi) ----------
# Parses MSStorageDriver_FailurePredictData raw bytes for the attributes that
# actually predict drive failure (5/187/196/197/198 + power-on hours/temp).
# A PC whose disks do not offer this class (NVMe, most USB) answers "not
# supported": that is "looked, none" ([]). Any other error is a failed read.
# [bench-owed: that the error is named NotSupported on Windows.]
$out.smart = $null
if (Test-Go 'smart') {
  $r = Read-Cim 'MSStorageDriver_FailurePredictData' 'root\wmi'
  if (-not $r.ok -and $r.native -eq 'NotSupported') { $out.smart = @() }
  elseif (-not $r.ok) { Set-NotRead 'smart' $r.why }
  else {
    try {
      $list = @()
      foreach ($row in $r.rows) {
        $vs = $row.VendorSpecific
        $attrs = @{}
        if ($vs -and $vs.Count -ge 362) {
          for ($i = 2; $i -lt 362; $i += 12) {
            $id = [int]$vs[$i]
            if ($id -eq 0) { continue }
            $raw = [int64]$vs[$i + 5] + ([int64]$vs[$i + 6] -shl 8) + ([int64]$vs[$i + 7] -shl 16) + ([int64]$vs[$i + 8] -shl 24)
            $attrs["$id"] = $raw
          }
        }
        $num = Get-DiskOfInstance "$($row.InstanceName)"
        $list += [ordered]@{
          instance              = "$($row.InstanceName)"
          reallocatedSectors    = $attrs['5']
          reportedUncorrectable = $attrs['187']
          reallocationEvents    = $attrs['196']
          pendingSectors        = $attrs['197']
          offlineUncorrectable  = $attrs['198']
          powerOnHours          = $attrs['9']
          temperatureC          = $attrs['194']
          diskNumber            = $num
          external              = Get-ExternalOfDisk $num
        }
      }
      $out.smart = @($list)
    } catch { $out.smart = $null; Set-Failed 'smart' $_ }
  }
}

# ---------- Pending reboot ----------
$out.pendingReboot = $null
if (Test-Go 'pendingReboot') {
  try {
    $pend = $false
    $keys = @(
      'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending',
      'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
    )
    foreach ($k in $keys) { if ($null -ne (Get-RegValues $k)) { $pend = $true } }
    $pfro = Get-Val (Get-RegValues 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager') 'PendingFileRenameOperations'
    if ($pfro) { $pend = $true }
    $out.pendingReboot = [bool]$pend
  } catch { $out.pendingReboot = $null; Set-Failed 'pendingReboot' $_ }
}

Step 'Checking security and antivirus'
# ---------- Security ----------
# Defender is asked once. If it does not answer, the three values are null and
# "defender" is in notRead: on a PC with another antivirus that is normal, and
# the rules decide from the antivirus list what it means.
$sec = [ordered]@{}
$sec.defenderRTP        = $null
$sec.defenderAV         = $null
$sec.defenderSigAgeDays = $null
$tamper = $null
if (Test-Go 'defender') {
  $res = Invoke-Limited '$s = Get-MpComputerStatus -ErrorAction Stop; $Out[''rtp''] = $s.RealTimeProtectionEnabled; $Out[''av''] = $s.AntivirusEnabled; $Out[''age''] = $s.AntivirusSignatureAge; $Out[''tamper''] = $s.IsTamperProtected; $Out[''read''] = $true' $null $LimitMs
  if ($res.state -eq 'ok' -and $res.out['read']) {
    $sec.defenderRTP        = ConvertTo-Flag $res.out['rtp']
    $sec.defenderAV         = ConvertTo-Flag $res.out['av']
    $sec.defenderSigAgeDays = $res.out['age']
    $tamper                 = ConvertTo-Flag $res.out['tamper']
    if ($null -eq $sec.defenderRTP -or $null -eq $sec.defenderAV) { Set-NotRead 'defender' 'no-answer' }
  } else { $why = $res.state; if ($why -eq 'ok') { $why = 'no-answer' }; Set-NotRead 'defender' $why }
}

# The firewall's three profiles as Windows applies them (the active store,
# policy included), read as the Scam recovery collector reads them. If the
# firewall commands do not answer, the registry is read instead: a policy value
# wins over the local one. firewallDisabled (the profiles that are off) is
# worked out from the same list, so the two can never disagree.
$FirewallProfiles = @(
  @{ name = 'domain';  ps = 'Domain';  reg = 'DomainProfile' }
  @{ name = 'private'; ps = 'Private'; reg = 'StandardProfile' }
  @{ name = 'public';  ps = 'Public';  reg = 'PublicProfile' }
)
function Get-FirewallAction { param($v)
  switch ("$v") { 'Block' { return 'block' } 'Allow' { return 'allow' } 'NotConfigured' { return 'not-configured' } '1' { return 'block' } '0' { return 'allow' } }
  return $null
}
$sec.firewallDisabled = $null
$sec.firewallProfiles = $null
if (Test-Go 'firewall') {
  $fw = $null
  $res = Invoke-Limited '$list = New-Object System.Collections.ArrayList; foreach ($p in @(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction Stop)) { [void]$list.Add(@{ name = "$($p.Name)"; enabled = "$($p.Enabled)"; inbound = "$($p.DefaultInboundAction)" }) }; $Out[''profiles''] = $list' $null $LimitMs
  if ($res.state -eq 'ok' -and $res.out.ContainsKey('profiles')) {
    $byName = @{}
    foreach ($p in @($res.out['profiles'].ToArray())) { $byName[("$($p.name)").ToLowerInvariant()] = $p }
    $list = @()
    foreach ($fp in $FirewallProfiles) {
      $p = $byName[$fp.ps.ToLowerInvariant()]
      if ($p) { $list += [ordered]@{ profile = $fp.name; enabled = (ConvertTo-Flag $p.enabled); inbound = (Get-FirewallAction $p.inbound); source = 'cmdlet' } }
    }
    if ($list.Count -eq $FirewallProfiles.Count) { $fw = @($list) }
  }
  $cmdWhy = $res.state; if ($cmdWhy -eq 'ok') { $cmdWhy = 'no-answer' }
  if ($null -eq $fw) {
    try {
      $list = @()
      foreach ($fp in $FirewallProfiles) {
        $own   = Get-RegValues ('HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\' + $fp.reg)
        $pol   = Get-RegValues ('HKLM:\SOFTWARE\Policies\Microsoft\WindowsFirewall\' + $fp.reg)
        if ($null -eq $own) { $list = $null; break }
        $en = $null; $inb = $null
        foreach ($src in @($own, $pol)) {
          if ($null -eq $src) { continue }
          if ($src.ContainsKey('EnableFirewall')) { $en = ConvertTo-Flag (Get-Num $src['EnableFirewall']) }
          if ($src.ContainsKey('DefaultInboundAction')) { $inb = Get-FirewallAction (Get-Num $src['DefaultInboundAction']) }
        }
        if ($null -eq $inb) { $inb = 'not-configured' }
        $list += [ordered]@{ profile = $fp.name; enabled = $en; inbound = $inb; source = 'registry' }
      }
      if ($null -ne $list) { $fw = @($list) }
    } catch { $fw = $null }
  }
  if ($null -eq $fw) { Set-NotRead 'firewall' $cmdWhy }
  else {
    $sec.firewallProfiles = @($fw)
    # A profile whose on/off state Windows did not give is not listed as off;
    # its "enabled" is null in firewallProfiles and the rules read it there.
    $shown = @{ domain = 'Domain'; private = 'Private'; public = 'Public' }
    $sec.firewallDisabled = @($fw | Where-Object { $_.enabled -eq $false } | ForEach-Object { $shown[$_.profile] })
  }
}

# Other antivirus products registered with Windows Security.
$sec.avProducts = $null
if (Test-Go 'avProducts') {
  $r = Read-Cim 'AntiVirusProduct' 'root/SecurityCenter2'
  if (-not $r.ok) { Set-NotRead 'avProducts' $r.why }
  else {
    $list = @()
    foreach ($p in $r.rows) { $list += [ordered]@{ name = $p.displayName; state = $p.productState } }
    $sec.avProducts = @($list)
  }
}

# User Account Control: the four values the rules need. A value that is not
# there is null inside uacDetail; the whole thing is null only when the key
# could not be read.
$sec.uac = $null
$sec.uacDetail = $null
if (Test-Go 'uac') {
  try {
    $k = Get-RegValues 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
    if ($null -eq $k) { Set-NotRead 'uac' 'no-answer' }
    else {
      $sec.uac = Get-Val $k 'EnableLUA'
      $sec.uacDetail = [ordered]@{
        enableLua             = Get-Num (Get-Val $k 'EnableLUA')
        consentAdmin          = Get-Num (Get-Val $k 'ConsentPromptBehaviorAdmin')
        consentUser           = Get-Num (Get-Val $k 'ConsentPromptBehaviorUser')
        promptOnSecureDesktop = Get-Num (Get-Val $k 'PromptOnSecureDesktop')
      }
    }
  } catch { $sec.uac = $null; $sec.uacDetail = $null; Set-Failed 'uac' $_ }
}

# Windows activation (the licence row that has a product key).
$sec.activation = $null
if (Test-Go 'activation') {
  $r = Read-Cim 'SoftwareLicensingProduct' 'root\cimv2' "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" @('LicenseStatus')
  if (-not $r.ok) { Set-NotRead 'activation' $r.why }
  elseif ($r.rows.Count) { $sec.activation = $r.rows[0].LicenseStatus }
}
$out.security = $sec

# ---------- BitLocker (system drive) ----------
# protection is "On" or "Off" only. When Windows says it does not know (a
# locked or half-set-up volume answers "Unknown"), protection is null and
# "bitlocker" is in notRead: the word "Unknown" is never passed on as a state.
$out.bitlocker = $null
if (Test-Go 'bitlocker') {
  $res = Invoke-Limited '$v = Get-BitLockerVolume -MountPoint $A.drive -ErrorAction Stop; $Out[''protection''] = "$($v.ProtectionStatus)"; $Out[''status''] = "$($v.VolumeStatus)"; $Out[''pct''] = $v.EncryptionPercentage; $Out[''lock''] = "$($v.LockStatus)"; $Out[''read''] = $true' @{ drive = "$env:SystemDrive" } $LimitMs
  if ($res.state -eq 'ok' -and $res.out['read']) {
    $prot = $null
    if ($res.out['protection'] -eq 'On') { $prot = 'On' } elseif ($res.out['protection'] -eq 'Off') { $prot = 'Off' }
    $locked = $null
    if ($res.out['lock'] -eq 'Locked') { $locked = $true } elseif ($res.out['lock'] -eq 'Unlocked') { $locked = $false }
    $out.bitlocker = [ordered]@{ protection = $prot; status = (Get-Text $res.out['status']); pct = $res.out['pct']; locked = $locked }
    if ($null -eq $prot) { Set-NotRead 'bitlocker' 'no-answer' }
  } else { $why = $res.state; if ($why -eq 'ok') { $why = 'no-answer' }; Set-NotRead 'bitlocker' $why }
}

Step 'Checking devices and drivers'
# ---------- Problem devices ----------
$out.problemDevices = $null
if (Test-Go 'problemDevices') {
  $r = Read-Cim 'Win32_PnPEntity' 'root\cimv2' 'ConfigManagerErrorCode <> 0' @('Name', 'ConfigManagerErrorCode', 'PNPClass')
  if (-not $r.ok) { Set-NotRead 'problemDevices' $r.why }
  else {
    $list = @()
    foreach ($d in $r.rows) {
      if ($null -eq $d.ConfigManagerErrorCode -or $d.ConfigManagerErrorCode -eq 0) { continue }
      $list += [ordered]@{ name = $d.Name; errorCode = [int]$d.ConfigManagerErrorCode; class = $d.PNPClass }
    }
    $out.problemDevices = @($list)
  }
}

# ---------- Startup items ----------
# exe is the program an entry starts, with %VARIABLES% expanded. For an entry
# that belongs to an account they are that account's folders, not those of the
# admin account running this scan.
$out.startup = $null
if (Test-Go 'startup') {
  try {
    $items = @()
    # account: which Windows account (its place in accountsChecked.names) an entry
    # belongs to; none for machine-wide entries.
    $runKeys = @(
      @{ path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; account = $null },
      @{ path = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; account = $null }
    )
    for ($i = 0; $i -lt $accounts.Count; $i++) {
      if ($accounts[$i].hive) { $runKeys += @{ path = ($accounts[$i].hive + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'); account = $i } }
    }
    foreach ($k in $runKeys) {
      $vals = Get-RegValues $k.path
      if ($null -eq $vals) { continue }
      $acct = $k.account
      $who = $null
      if ($null -ne $acct) { $who = $accounts[$acct] }
      # get_Keys(): ".Keys" would give the value of a Run entry called "Keys".
      foreach ($n in @($vals.get_Keys() | Sort-Object)) {
        $cmd = "$($vals[$n])"
        $name = "$n"
        # The key's unnamed value, shown the way Windows shows it.
        if (-not $name) { if (-not $cmd) { continue }; $name = '(default)' }
        $e = [ordered]@{ name = $name; command = $cmd; source = 'Registry' }
        if ($null -ne $acct) { $e.account = $acct }
        $e.exe = Get-ExeOf $cmd $who
        $items += $e
      }
    }
    $folders = @(@{ path = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Startup"; account = $null })
    for ($i = 0; $i -lt $accounts.Count; $i++) {
      if ($accounts[$i].home) { $folders += @{ path = (Join-Dir $accounts[$i].home 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'); account = $i } }
    }
    foreach ($f in $folders) {
      $acct = $f.account
      foreach ($file in @(Get-Children $f.path 'File')) {
        $e = [ordered]@{ name = $file.name; command = $file.path; source = 'StartupFolder' }
        if ($null -ne $acct) { $e.account = $acct }
        # A file in a Startup folder is itself what runs; exe is its path when
        # it is a program or a shortcut, null for anything else (desktop.ini).
        $e.exe = $null
        if ("$($file.path)" -match ('(?i)\.(' + $ExeExt + ')$')) { $e.exe = "$($file.path)" }
        $items += $e
      }
    }
    $out.startup = @($items)
  } catch { $out.startup = $null; Set-Failed 'startup' $_ }
}

# ---------- Services: automatic but not running ----------
$out.stoppedAutoServices = $null
$w32State = $null
$servicesRead = $false
if (Test-Go 'services') {
  $r = Read-Cim 'Win32_Service' 'root\cimv2' '' @('Name', 'DisplayName', 'State', 'StartMode')
  if (-not $r.ok) { Set-NotRead 'services' $r.why }
  else {
    $servicesRead = $true
    $list = @()
    foreach ($s in $r.rows) {
      if ("$($s.Name)" -eq 'W32Time') { $w32State = "$($s.State)" }
      if ($s.StartMode -eq 'Auto' -and $s.State -ne 'Running') { $list += [ordered]@{ name = $s.Name; display = $s.DisplayName; state = $s.State } }
    }
    $out.stoppedAutoServices = @($list)
  }
}

Step 'Reading event logs and crash history'
# ---------- Event log signals (last 14 days) ----------
# Each query runs in the second runspace with its own limit and fetches at
# most MaxEvents events. "No events match" is an answer (0); it is told from a
# failed query by the error's id, not by its wording. An event whose message
# cannot be built also gives an error, but the event itself still comes back: an
# error only counts when nothing came back at all.
$EventHead = @'
$e = $null
$rows = @(Get-WinEvent -FilterHashtable $A.filter -MaxEvents $A.max -ErrorAction SilentlyContinue -ErrorVariable e)
if ($rows.Count -eq 0) { foreach ($x in @($e)) { if ($null -ne $x -and "$($x.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw $x } } }
'@
$EventCount = $EventHead + "`n" + '$Out[''count''] = $rows.Count'
$EventDisk = $EventHead + "`n" + @'
$groups = @{}
foreach ($ev in $rows) {
  $hd = $null
  if ("$($ev.Message)" -match 'Harddisk(\d+)') { $hd = $Matches[1] }
  else { foreach ($pp in @($ev.Properties)) { if ("$($pp.Value)" -match 'Harddisk(\d+)') { $hd = $Matches[1]; break } } }
  $key = 'unknown'
  if ($hd) { $key = $hd }
  if (-not $groups.ContainsKey($key)) { $groups[$key] = 0 }
  $groups[$key] = $groups[$key] + 1
}
$Out['groups'] = $groups
$Out['count'] = $rows.Count
'@
$EventBug = $EventHead + "`n" + @'
$list = New-Object System.Collections.ArrayList
foreach ($ev in @($rows | Select-Object -First 10)) { [void]$list.Add(@{ time = $ev.TimeCreated.ToString('o'); msg = (("$($ev.Message)" -split "`n")[0]).Trim() }) }
$Out['list'] = $list
$Out['count'] = $rows.Count
'@
$EventApp = $EventHead + "`n" + @'
$counts = @{}
foreach ($ev in $rows) {
  $app = ''
  $props = @($ev.Properties)
  if ($props.Count) { $app = "$($props[0].Value)" }
  if (-not $counts.ContainsKey($app)) { $counts[$app] = 0 }
  $counts[$app] = $counts[$app] + 1
}
$Out['counts'] = $counts
$Out['count'] = $rows.Count
'@
# One event query: @{ ok; out }. A failure names Check in notRead.
function Read-Events { param([string]$Check, [string]$Body, [hashtable]$Filter)
  $r = @{ ok = $false; out = $null }
  if (-not (Test-Budget)) { Set-NotRead $Check 'skipped'; return $r }
  $res = Invoke-Limited $Body @{ filter = $Filter; max = $MaxEvents } $EventLimitMs
  if ($res.state -eq 'ok' -and $res.out.ContainsKey('count')) { $r.ok = $true; $r.out = $res.out; return $r }
  $why = $res.state; if ($why -eq 'ok') { $why = 'no-answer' }
  Set-NotRead $Check $why
  return $r
}
$since = (Get-Date).AddDays(-14)
$ev = [ordered]@{ kernelPower41 = $null; diskErrors = $null; bugchecks = $null; appErrors = $null }
$q = Read-Events 'events' $EventCount @{ LogName = 'System'; Id = 41; StartTime = $since }
if ($q.ok) { $ev.kernelPower41 = [int]$q.out['count'] }
# Disk controller errors, grouped by which physical disk, with model/serial.
# Level = 1,2 (Critical/Error) only. The 'disk' provider also logs Level-3 Warning
# retries (e.g. event 153 "the IO operation ... was retried", event 51 paging
# warnings) that are frequently transient and recover - counting those as a
# critical failing-drive signal produced false alarms, so they are excluded here.
$q = Read-Events 'events' $EventDisk @{ LogName = 'System'; ProviderName = 'disk'; Level = @(1, 2); StartTime = $since }
if ($q.ok) {
  try {
    $groups = $q.out['groups']
    $byDisk = @()
    foreach ($k in @($groups.get_Keys() | Sort-Object)) {
      $drv = $driveByIndex["$k"]
      $model = 'Unidentified disk'; $serial = $null
      if ($drv) { $model = "$($drv.Model)".Trim(); $serial = "$($drv.SerialNumber)".Trim() }
      $byDisk += [ordered]@{ harddisk = "$k"; model = $model; serial = $serial; count = $groups[$k] }
    }
    $ev.diskErrors = [ordered]@{ total = [int]$q.out['count']; byDisk = @($byDisk) }
  } catch { $ev.diskErrors = $null; Set-Failed 'events' $_ }
}
$q = Read-Events 'events' $EventBug @{ LogName = 'System'; Id = 1001; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; StartTime = $since }
if ($q.ok) {
  $list = @()
  foreach ($b in @($q.out['list'].ToArray())) { $list += [ordered]@{ time = $b.time; msg = $b.msg } }
  $ev.bugchecks = @($list)
}
$q = Read-Events 'appEvents' $EventApp @{ LogName = 'Application'; Id = 1000; StartTime = $since }
if ($q.ok) {
  $counts = $q.out['counts']
  $list = @()
  foreach ($k in @($counts.get_Keys() | Sort-Object -Property @{ Expression = { $counts[$_] }; Descending = $true }, @{ Expression = { "$_" } } | Select-Object -First 8)) {
    $list += [ordered]@{ app = "$k"; count = $counts[$k] }
  }
  $ev.appErrors = @($list)
}
$out.events = $ev

$out.minidumps = $null
if (Test-Go 'minidumps') {
  try { $out.minidumps = @(Get-Children (Join-Dir "$env:SystemRoot" 'Minidump') 'File' | Where-Object { $_.name -like '*.dmp' }).Count }
  catch { $out.minidumps = $null; Set-Failed 'minidumps' $_ }
}

# ---------- Windows Update recency ----------
# null with no notRead entry means Windows lists no dated update at all.
$out.lastHotfix = $null
if (Test-Go 'lastHotfix') {
  $res = Invoke-Limited '$h = @(Get-HotFix -ErrorAction Stop | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1); if ($h.Count) { $Out[''on''] = $h[0].InstalledOn.ToString(''o'') }; $Out[''read''] = $true' $null $LimitMs
  if ($res.state -eq 'ok' -and $res.out['read']) { $out.lastHotfix = $res.out['on'] }
  else { $why = $res.state; if ($why -eq 'ok') { $why = 'no-answer' }; Set-NotRead 'lastHotfix' $why }
}

# ---------- Reclaimable junk ----------
# Five folders are measured in the second runspace, each stored as soon as it
# is done. A folder that is not there is 0; one not measured in time is null.
$JunkBody = @'
foreach ($n in @($A.order)) {
  $p = $A.folders[$n]
  if (Test-Path -LiteralPath $p) {
    $sum = (Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    $Out[$n] = [math]::Round($sum / 1MB)
  } else { $Out[$n] = 0 }
}
'@
$junkFolders = [ordered]@{
  userTempMB = "$env:TEMP"
  winTempMB  = "$env:SystemRoot\Temp"
  wuCacheMB  = "$env:SystemRoot\SoftwareDistribution\Download"
  prefetchMB = "$env:SystemRoot\Prefetch"
  minidumpMB = "$env:SystemRoot\Minidump"
}
$junk = [ordered]@{ userTempMB = $null; winTempMB = $null; wuCacheMB = $null; prefetchMB = $null; minidumpMB = $null }
if (Test-Go 'junk') {
  $res = Invoke-Limited $JunkBody @{ order = @($junkFolders.Keys); folders = $junkFolders } $LimitMs
  foreach ($n in @($junkFolders.Keys)) { if ($res.out.ContainsKey($n)) { $junk[$n] = $res.out[$n] } }
  if ($res.state -ne 'ok') { Set-NotRead 'junk' $res.state }
}
# Nothing measured at all: the whole answer is null. Some folders measured
# before a limit was hit: those stay, the rest are null, and "junk" is not read.
if (-not @($junk.Values | Where-Object { $null -ne $_ }).Count) { $junk = $null }
$out.junk = $junk

# ---------- Battery health (laptops) ----------
# Win32_Battery says whether there is a battery at all. No battery is an
# answer (null, nothing in notRead); a battery whose capacities cannot be read
# is a failed read.
$out.battery = $null
$hasBattery = $null
if (Test-Go 'battery') {
  $battWhy = $null
  $r = Read-Cim 'Win32_Battery'
  if ($r.ok) { $hasBattery = ($r.rows.Count -gt 0) } else { $battWhy = $r.why }
  if ($hasBattery -ne $false) {
    $stat = Read-Cim 'BatteryStaticData' 'root\WMI'
    $full = Read-Cim 'BatteryFullChargedCapacity' 'root\WMI'
    if (-not $stat.ok) { if (-not $battWhy) { $battWhy = $stat.why } }
    elseif (-not $full.ok) { if (-not $battWhy) { $battWhy = $full.why } }
    elseif ($stat.rows.Count -and $full.rows.Count -and $stat.rows[0].DesignedCapacity) {
      $design = $stat.rows[0].DesignedCapacity
      $fullCap = $full.rows[0].FullChargedCapacity
      $wear = [math]::Round((1 - ($fullCap / $design)) * 100)
      if ($wear -lt 0) { $wear = 0 }  # new packs can read full > design -> negative wear
      $out.battery = [ordered]@{ designedCapacity = $design; fullChargedCapacity = $fullCap; wearPct = $wear }
      $hasBattery = $true
      $battWhy = $null
    } elseif (-not $battWhy) { $battWhy = 'no-answer' }
    if ($battWhy) { Set-NotRead 'battery' $battWhy }
  }
}

# ---------- Active power plan (Power Saver is a common hidden cause of slowness) ----------
# isLaptop lets the rules soften the finding on battery-powered machines, where
# Power Saver can be a deliberate choice, versus a desktop stuck on it. It is
# null when the battery could not be asked.
$out.powerPlan = $null
if (Test-Go 'powerPlan') {
  $r = Read-Cim 'Win32_PowerPlan' 'root\cimv2\power' 'IsActive = true'
  if (-not $r.ok) { Set-NotRead 'powerPlan' $r.why }
  elseif (-not $r.rows.Count) { Set-NotRead 'powerPlan' 'no-answer' }
  else {
    $active = $r.rows[0]
    # ElementName is localised; InstanceID carries the stable GUID.
    $guid = ''
    if ("$($active.InstanceID)" -match '\{([0-9a-fA-F-]+)\}') { $guid = $Matches[1].ToLower() }
    $out.powerPlan = [ordered]@{ name = "$($active.ElementName)"; guid = $guid; isLaptop = $hasBattery }
  }
}

# ---------- Network tamper indicators ----------
$netw = [ordered]@{ hostsEntries = $null; proxyServer = $null; autoConfig = $null; proxy = $null }
if (Test-Go 'hosts') {
  try {
    $text = Get-HostsText
    $lines = @()
    if ($null -ne $text) {
      foreach ($l in @("$text" -split "`r?`n")) {
        $t = $l.Trim([char]0xFEFF).Trim()
        if ($t -and -not $t.StartsWith('#')) { $lines += $t }
      }
    }
    $netw.hostsEntries = @($lines)
  } catch { $netw.hostsEntries = $null; Set-Failed 'hosts' $_ }
}
# The proxy as it is actually set: the on/off switch, the server and the
# automatic-setup address for the PC and for every account, and the proxy that
# Chrome or Edge policy forces. A server that is typed in but switched off is
# then not mistaken for a proxy in use.
if (Test-Go 'proxy') {
  try {
    $is = 'Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    $m = Get-RegValues ('HKLM:\' + $is)
    $mp = Get-RegValues 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CurrentVersion\Internet Settings'
    $machine = [ordered]@{
      perUser    = Get-Num (Get-Val $mp 'ProxySettingsPerUser')
      enabled    = Get-Num (Get-Val $m 'ProxyEnable')
      server     = Get-Text (Get-Val $m 'ProxyServer')
      autoConfig = Get-Text (Get-Val $m 'AutoConfigURL')
    }
    $perAccount = @()
    $firstServer = $null; $firstAuto = $null
    for ($i = 0; $i -lt $accounts.Count; $i++) {
      if (-not $accounts[$i].hive) { continue }
      $k = Get-RegValues ($accounts[$i].hive + '\' + $is)
      $server = Get-Text (Get-Val $k 'ProxyServer')
      $auto = Get-Text (Get-Val $k 'AutoConfigURL')
      $perAccount += [ordered]@{ account = $i; enabled = (Get-Num (Get-Val $k 'ProxyEnable')); server = $server; autoConfig = $auto }
      # The first account that has one set (the running account is read first).
      if ($null -eq $firstServer -and $server) { $firstServer = $server }
      if ($null -eq $firstAuto -and $auto) { $firstAuto = $auto }
    }
    $policy = @()
    $browsers = @(@{ browser = 'chrome'; key = 'SOFTWARE\Policies\Google\Chrome' }, @{ browser = 'edge'; key = 'SOFTWARE\Policies\Microsoft\Edge' })
    foreach ($b in $browsers) {
      $places = @(@{ root = 'HKLM:'; scope = 'machine'; account = $null })
      for ($i = 0; $i -lt $accounts.Count; $i++) { if ($accounts[$i].hive) { $places += @{ root = $accounts[$i].hive; scope = 'user'; account = $i } } }
      foreach ($pl in $places) {
        $k = Get-RegValues ($pl.root + '\' + $b.key)
        if ($null -eq $k) { continue }
        if (-not ($k.ContainsKey('ProxyMode') -or $k.ContainsKey('ProxyServer') -or $k.ContainsKey('ProxyPacUrl'))) { continue }
        $policy += [ordered]@{ browser = $b.browser; scope = $pl.scope; account = $pl.account; mode = (Get-Text (Get-Val $k 'ProxyMode')); server = (Get-Text (Get-Val $k 'ProxyServer')); pacUrl = (Get-Text (Get-Val $k 'ProxyPacUrl')) }
      }
    }
    $netw.proxyServer = $firstServer
    $netw.autoConfig  = $firstAuto
    $netw.proxy = [ordered]@{ machine = $machine; accounts = @($perAccount); policy = @($policy) }
  } catch { $netw.proxyServer = $null; $netw.autoConfig = $null; $netw.proxy = $null; Set-Failed 'proxy' $_ }
}
$out.network = $netw

# ---------- System protection (fast registry check; VSS enumeration can hang) ----------
$out.restoreEnabled = $null
if (Test-Go 'restore') {
  try {
    $v = Get-Num (Get-Val (Get-RegValues 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore') 'RPSessionInterval')
    $out.restoreEnabled = ($null -ne $v -and $v -gt 0)
  } catch { $out.restoreEnabled = $null; Set-Failed 'restore' $_ }
}

Step 'Checking for malware indicators'
$since60 = (Get-Date).AddDays(-60)

# ---------- Drive failure prediction (SMART predict) + dirty bit ----------
$out.failurePredict = $null
if (Test-Go 'failurePredict') {
  $r = Read-Cim 'MSStorageDriver_FailurePredictStatus' 'root\wmi'
  if (-not $r.ok -and $r.native -eq 'NotSupported') { $out.failurePredict = @() }
  elseif (-not $r.ok) { Set-NotRead 'failurePredict' $r.why }
  else {
    $list = @()
    foreach ($row in $r.rows) {
      if (-not $row.PredictFailure) { continue }
      $num = Get-DiskOfInstance "$($row.InstanceName)"
      $list += [ordered]@{ instance = "$($row.InstanceName)"; reason = $row.Reason; diskNumber = $num; external = (Get-ExternalOfDisk $num) }
    }
    $out.failurePredict = @($list)
  }
}
# The "needs checking" flag of each fixed volume, from Win32_Volume.DirtyBitSet
# ("If true, the Chkdsk method is automatically run by the system at the next
# restart" - Microsoft's Win32_Volume page, read 21 December 2026). fsutil's
# words are no longer read. When no volume gives the flag, it was not read.
$out.dirtyVolumes = $null
if (Test-Go 'dirtyVolumes') {
  $r = Read-Cim 'Win32_Volume' 'root\cimv2' 'DriveType=3' @('DriveLetter', 'DirtyBitSet')
  if (-not $r.ok) { Set-NotRead 'dirtyVolumes' $r.why }
  else {
    $dirty = @()
    $answered = 0
    foreach ($v in $r.rows) {
      $l = "$($v.DriveLetter)"
      if (-not $l) { continue }
      if ($null -eq $v.DirtyBitSet) { continue }
      $answered++
      $l = $l.TrimEnd(':').ToUpperInvariant()
      if ($null -ne $volLetters -and -not $volLetters.ContainsKey($l)) { continue }
      if ($v.DirtyBitSet -eq $true) { $dirty += ($l + ':') }
    }
    if ($answered -eq 0) { Set-NotRead 'dirtyVolumes' 'no-answer' } else { $out.dirtyVolumes = @($dirty) }
  }
}

# ---------- WHEA hardware errors (60 days) ----------
$out.wheaErrors = $null
$q = Read-Events 'events' $EventCount @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since60 }
if ($q.ok) { $out.wheaErrors = [int]$q.out['count'] }

# ---------- Windows Update failures (60 days) ----------
$out.wuErrors = $null
$q = Read-Events 'events' $EventCount @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WindowsUpdateClient'; Level = 2; StartTime = $since60 }
if ($q.ok) { $out.wuErrors = [int]$q.out['count'] }

# ---------- Group Policy hijack keys (malware restriction tricks) ----------
# Each of the seven lock-out values, for the PC and for every account, with the
# number it holds (policies). policyHijacks keeps its plain labels: a label is
# listed when the value is any number other than 0, in either place.
$PolicyDefs = @(
  @{ id = 'DisableTaskMgr';       label = 'Task Manager disabled';    key = 'Software\Microsoft\Windows\CurrentVersion\Policies\System' }
  @{ id = 'DisableRegistryTools'; label = 'Registry editor disabled'; key = 'Software\Microsoft\Windows\CurrentVersion\Policies\System' }
  @{ id = 'DisableCMD';           label = 'Command Prompt disabled';  key = 'Software\Policies\Microsoft\Windows\System' }
  @{ id = 'NoDesktop';            label = 'Desktop hidden';           key = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' }
  @{ id = 'NoRun';                label = 'Run menu removed';         key = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' }
  @{ id = 'NoControlPanel';       label = 'Control Panel blocked';    key = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' }
  @{ id = 'NoFolderOptions';      label = 'Folder Options removed';   key = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' }
)
$out.policyHijacks = $null
$out.policies = $null
if (Test-Go 'policies') {
  try {
    $places = @(@{ root = 'HKLM:'; scope = 'machine'; account = $null })
    for ($i = 0; $i -lt $accounts.Count; $i++) { if ($accounts[$i].hive) { $places += @{ root = $accounts[$i].hive; scope = 'user'; account = $i } } }
    $rows = @()
    $hits = @()
    foreach ($c in $PolicyDefs) {
      foreach ($pl in $places) {
        $k = Get-RegValues ($pl.root + '\' + $c.key)
        if ($null -eq $k -or -not $k.ContainsKey($c.id)) { continue }
        $v = Get-Num $k[$c.id]
        $rows += [ordered]@{ id = $c.id; scope = $pl.scope; account = $pl.account; value = $v }
        # A value that is there but is not a number is listed too: it is not 0.
        if (($null -eq $v -or $v -ne 0) -and ($hits -notcontains $c.label)) { $hits += $c.label }
      }
    }
    $out.policies = @($rows)
    $out.policyHijacks = @($hits)
  } catch { $out.policies = $null; $out.policyHijacks = $null; Set-Failed 'policies' $_ }
}

# ---------- Default registry value tamper (classic malware persistence) ----------
$out.defaults = $null
if (Test-Go 'defaults') {
  try {
    $issues = @()
    $wl = Get-RegValues 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $userinit = Get-Val $wl 'Userinit'
    if ($userinit -and ($userinit -notmatch 'userinit\.exe')) { $issues += "Userinit = $userinit" }
    $shell = Get-Val $wl 'Shell'
    if ($shell -and ($shell -ne 'explorer.exe')) { $issues += "Shell = $shell" }
    $boot = Get-Val (Get-RegValues 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager') 'BootExecute'
    if ($boot -and (("$boot") -notmatch 'autocheck')) { $issues += "BootExecute = $boot" }
    $out.defaults = @($issues)
  } catch { $out.defaults = $null; Set-Failed 'defaults' $_ }
}

# ---------- File association hijack (.exe) ----------
$out.assocHijack = $null
if (Test-Go 'defaults') {
  try {
    $issues = @()
    foreach ($a in $hives) {
      $uc = Get-Val (Get-RegValues ($a.hive + '\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.exe\UserChoice')) 'ProgId'
      if ($uc -and ($uc -ne 'exefile') -and ($issues -notcontains ".exe UserChoice = $uc")) { $issues += ".exe UserChoice = $uc" }
    }
    $cmd = Get-Val (Get-RegValues 'Registry::HKEY_CLASSES_ROOT\exefile\shell\open\command') ''
    if ($cmd -and ($cmd -notmatch '"%1"')) { $issues += "exefile open command = $cmd" }
    $out.assocHijack = @($issues)
  } catch { $out.assocHijack = $null; Set-Failed 'defaults' $_ }
}

# ---------- Raw values behind the two checks above ----------
# rules.js compares these with the Windows defaults, which also catches a second
# program added after the genuine one (the checks above only see a missing original).
$out.defaultsRaw = Safe {
  [ordered]@{
    systemRoot  = "$env:SystemRoot"
    userinit    = "$((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name Userinit -ErrorAction SilentlyContinue).Userinit)"
    bootExecute = @((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name BootExecute -ErrorAction SilentlyContinue).BootExecute | ForEach-Object { "$_" })
    exefile     = "$((Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\exefile\shell\open\command' -ErrorAction SilentlyContinue).'(default)')"
  }
}

# ---------- Stuck print jobs (Win32_PrintJob is non-blocking, unlike Get-PrintJob) ----------
# (The block above is kept word for word: an older test runs it on its own.)
if (-not (Test-Budget)) { Set-NotRead 'defaults' 'skipped' }
if ($null -eq $out.defaultsRaw) { Set-NotRead 'defaults' 'failed' }
# The three "defaults" answers stand or fall together.
if ($script:NotRead.Contains('defaults')) { $out.defaults = $null; $out.assocHijack = $null; $out.defaultsRaw = $null }
$out.printJobs = $null
if (Test-Go 'printJobs') {
  $r = Read-Cim 'Win32_PrintJob'
  if (-not $r.ok) { Set-NotRead 'printJobs' $r.why }
  else {
    $byPrinter = [ordered]@{}
    foreach ($j in $r.rows) {
      if ("$($j.Status) $($j.JobStatus)" -notmatch 'Error|Blocked|Offline|Paused|PaperOut') { continue }
      $name = ("$($j.Name)" -split ',')[0]
      if (-not $byPrinter.Contains($name)) { $byPrinter[$name] = 0 }
      $byPrinter[$name] = $byPrinter[$name] + 1
    }
    $list = @()
    foreach ($name in @($byPrinter.Keys)) { $list += [ordered]@{ printer = $name; stuck = $byPrinter[$name]; total = $byPrinter[$name] } }
    $out.printJobs = @($list)
  }
}

Step 'Checking network health'
# ---------- Network diagnostics ----------
# Two reads in the second runspace: the settings, then the two live tests.
# Each value is stored as soon as it is known. "Windows has none of these" (no
# connection, no such address) is an answer; any other error is a failed read.
$NetHead = $RowsHead + "`n" + @'
function Get-OrNone { param([string]$Name, [hashtable]$With = @{})
  try { foreach ($row in @((Read-Rows $Name $With).rows)) { $row } }
  catch {
    if ($_.Exception -is [Management.Automation.CommandNotFoundException]) { throw }
    if ("$($_.CategoryInfo.Category)" -ne 'ObjectNotFound') { throw }
  }
}
'@
$NetConfigBody = $NetHead + "`n" + @'
try {
  $cfg = @(Get-OrNone 'Get-NetIPConfiguration' | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1)
  $ip = $null; $gw = $null
  $dns = New-Object System.Collections.ArrayList
  if ($cfg.Count) {
    $ip = @($cfg[0].IPv4Address | ForEach-Object { "$($_.IPAddress)" })
    $gw = @($cfg[0].IPv4DefaultGateway | ForEach-Object { "$($_.NextHop)" })
    foreach ($d in @($cfg[0].DNSServer | Where-Object { $_.AddressFamily -eq 2 })) { foreach ($addr in @($d.ServerAddresses)) { [void]$dns.Add("$addr") } }
  }
  $Out['ipv4'] = $ip; $Out['gateway'] = $gw; $Out['dns'] = $dns; $Out['cfg'] = $true
} catch { $Out['cfgErr'] = $_ }
try {
  $list = New-Object System.Collections.ArrayList
  foreach ($addr in @(Get-OrNone 'Get-NetIPAddress' @{ AddressFamily = 'IPv4' })) { if ("$($addr.IPAddress)" -like '169.254.*') { [void]$list.Add("$($addr.IPAddress)") } }
  $Out['apipa'] = $list
} catch { $Out['apipaErr'] = $_ }
try {
  $p = @(Get-OrNone 'Get-NetConnectionProfile' | Select-Object -First 1)
  $v = ''
  if ($p.Count) { $v = "$($p[0].IPv4Connectivity)" }
  $Out['internet'] = $v
} catch { $Out['internetErr'] = $_ }
# Only a value Windows gave: nothing at all is never "off".
try { $v = (Get-SmbServerConfiguration -ErrorAction Stop).EnableSMB1Protocol; if ($null -ne $v) { $Out['smb1'] = [bool]$v } } catch { $Out['smb1Err'] = $_ }
'@
$NetLiveBody = @'
try { $Out['dnsResolves'] = [bool](Resolve-DnsName -Name 'www.microsoft.com' -Type A -QuickTimeout -ErrorAction SilentlyContinue) } catch { $Out['dnsErr'] = $_ }
try {
  if ($A.gateway) {
    $p = @(Test-Connection -ComputerName $A.gateway -Count 2 -ErrorAction SilentlyContinue)
    if ($p.Count -gt 0) { $Out['ping'] = @{ ok = $true; avgMs = [math]::Round(($p | Measure-Object -Property ResponseTime -Average).Average) } }
    else { $Out['ping'] = @{ ok = $false } }
  }
  $Out['pingDone'] = $true
} catch { $Out['pingErr'] = $_ }
'@
# One value, or a list when there is more than one (as before).
function Get-OneOrList { param($v)
  $a = @($v | Where-Object { $null -ne $_ })
  if ($a.Count -eq 0) { return $null }
  if ($a.Count -eq 1) { return $a[0] }
  return , $a
}
$net = [ordered]@{ ipv4 = $null; gateway = $null; dns = $null; apipa = $null; internet = $null; dnsResolves = $null; smb1 = $null; gatewayPing = $null }
$netTried = $false
if (Test-Go 'net') {
  $netTried = $true
  $res = Invoke-Limited $NetConfigBody $null $LimitMs
  $gateway = $null
  if ($res.out['cfg']) {
    $net.ipv4    = Get-OneOrList $res.out['ipv4']
    $net.gateway = Get-OneOrList $res.out['gateway']
    $net.dns     = @($res.out['dns'].ToArray())
    $gateway = @($res.out['gateway'] | Where-Object { $_ })[0]
  } else { Set-NotRead 'net' (Get-PartWhy $res 'cfgErr') }
  if ($res.out.ContainsKey('apipa')) { $net.apipa = @($res.out['apipa'].ToArray()) } else { Set-NotRead 'net' (Get-PartWhy $res 'apipaErr') }
  if ($res.out.ContainsKey('internet')) { $net.internet = "$($res.out['internet'])" } else { Set-NotRead 'net' (Get-PartWhy $res 'internetErr') }
  if ($res.out.ContainsKey('smb1')) { $net.smb1 = [bool]$res.out['smb1'] } else { Set-NotRead 'net' (Get-PartWhy $res 'smb1Err') }
  if (Test-Budget) {
    $res = Invoke-Limited $NetLiveBody @{ gateway = $gateway } $LimitMs
    if ($res.out.ContainsKey('dnsResolves')) { $net.dnsResolves = [bool]$res.out['dnsResolves'] } else { Set-NotRead 'net' (Get-PartWhy $res 'dnsErr') }
    if ($res.out['pingDone']) {
      $p = $res.out['ping']
      if ($p) { if ($p.ok) { $net.gatewayPing = [ordered]@{ ok = $true; avgMs = $p.avgMs } } else { $net.gatewayPing = [ordered]@{ ok = $false } } }
    } else { Set-NotRead 'net' (Get-PartWhy $res 'pingErr') }
  } else { Set-NotRead 'net' 'skipped' }
}
# Not started at all: null. Partly read: the parts that were read stay.
if (-not $netTried) { $net = $null }
$out.net = $net

Step 'Checking antivirus exclusions and persistence'
# ---------- Defender exclusions + tamper protection ----------
# Defender's own answer first (Get-MpPreference). In place of a list it will
# not show, Defender gives a line that starts "N/A": that line is dropped and
# hidden is set, so a hidden list is never taken for an empty one. If Defender
# does not answer, its lists are read from the registry. Lists set by policy
# are always added. hidePolicy says whether a policy hides exclusions from
# local administrators.
$ExclusionKinds = @(
  @{ field = 'paths';       pref = 'ExclusionPath';      reg = 'Paths';       policy = $true }
  @{ field = 'processes';   pref = 'ExclusionProcess';   reg = 'Processes';   policy = $true }
  @{ field = 'extensions';  pref = 'ExclusionExtension'; reg = 'Extensions';  policy = $true }
  @{ field = 'ipAddresses'; pref = 'ExclusionIpAddress'; reg = 'IpAddresses'; policy = $false }
)
$PrefBody = @'
$p = Get-MpPreference -ErrorAction Stop
if ($null -eq $p) { return }
foreach ($n in @($A.names)) {
  $list = New-Object System.Collections.ArrayList
  foreach ($v in @($p.$n)) { if ($null -ne $v -and "$v") { [void]$list.Add("$v") } }
  $Out[$n] = $list
}
$Out['read'] = $true
'@
$out.defenderExclusions = $null
if (Test-Go 'defenderExclusions') {
  $ex = [ordered]@{ paths = $null; processes = $null; extensions = $null; ipAddresses = $null; tamperOff = $null; hidden = $false; hidePolicy = $null; source = $null }
  if ($null -ne $tamper) { $ex.tamperOff = ($tamper -eq $false) }
  $lists = @{}
  $fromCmd = $false; $fromReg = $false
  $res = Invoke-Limited $PrefBody @{ names = @($ExclusionKinds | ForEach-Object { $_.pref }) } $LimitMs
  $prefWhy = $res.state; if ($prefWhy -eq 'ok') { $prefWhy = 'no-answer' }
  if ($res.state -eq 'ok' -and $res.out['read']) {
    $fromCmd = $true
    foreach ($ek in $ExclusionKinds) {
      $list = @()
      foreach ($v in @($res.out[$ek.pref].ToArray())) {
        if ("$v" -like 'N/A*') { $ex.hidden = $true; continue }
        if ($list -notcontains "$v") { $list += "$v" }
      }
      $lists[$ek.field] = $list
    }
  }
  $defKey = 'HKLM:\SOFTWARE\Microsoft\Windows Defender\Exclusions'
  $polKey = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions'
  if (-not $fromCmd) {
    # Defender's own lists from the registry. Every one of the four keys must be
    # there and readable, or the lists were not read.
    try {
      $regLists = @{}
      foreach ($ek in $ExclusionKinds) {
        $k = Get-RegValues ($defKey + '\' + $ek.reg)
        if ($null -eq $k) { $regLists = $null; break }
        $regLists[$ek.field] = @($k.get_Keys() | ForEach-Object { "$_" } | Where-Object { $_ } | Sort-Object)
      }
      if ($null -ne $regLists) { $lists = $regLists; $fromReg = $true }
    } catch { $fromReg = $false }
  }
  if ($fromCmd -or $fromReg) {
    # Lists set by policy, added when they are not already there.
    try {
      foreach ($ek in $ExclusionKinds) {
        if (-not $ek.policy) { continue }
        $k = Get-RegValues ($polKey + '\' + $ek.reg)
        if ($null -eq $k) { continue }
        foreach ($n in @($k.get_Keys() | Sort-Object)) {
          if (-not "$n") { continue }
          if (@($lists[$ek.field]) -notcontains "$n") { $lists[$ek.field] = @($lists[$ek.field]) + "$n"; if ($fromCmd) { $fromReg = $true } }
        }
      }
    } catch { }
    foreach ($ek in $ExclusionKinds) { $ex[$ek.field] = @($lists[$ek.field]) }
    if ($fromCmd -and $fromReg) { $ex.source = 'both' } elseif ($fromCmd) { $ex.source = 'cmdlet' } else { $ex.source = 'registry' }
  } else { Set-NotRead 'defenderExclusions' $prefWhy }
  try {
    $hp = $false
    foreach ($place in @($polKey, 'HKLM:\SOFTWARE\Microsoft\PolicyManager\current\device\Defender')) {
      $v = Get-Num (Get-Val (Get-RegValues $place) 'HideExclusionsFromLocalAdmins')
      if ($null -ne $v -and $v -ne 0) { $hp = $true }
    }
    $ex.hidePolicy = $hp
  } catch { $ex.hidePolicy = $null }
  $out.defenderExclusions = $ex
}

# ---------- Scheduled tasks ----------
# suspiciousTasks is as before (tasks that run from Temp, AppData, ProgramData
# or the Public folder). tasks is new: every action of every task that is not
# disabled and whose program is NOT inside Windows' own folder or a Program
# Files folder, with the program worked out (exe; null when it could not be).
# Actions that start no program (COM handlers) are not listed.
$out.suspiciousTasks = $null
$out.tasks = $null
if (Test-Go 'tasks') {
  if ($null -eq $allTasks) { Set-NotRead 'tasks' $tasksWhy }
  else {
    try {
      $sus = @()
      $rows = @()
      $cut = $false
      foreach ($t in $allTasks) {
        if ($t.state -eq 'Disabled') { continue }
        foreach ($a in @($t.actions.ToArray())) {
          $exec = "$($a.execute) $($a.arguments)"
          if ($exec -match '(?i)\\Temp\\|\\AppData\\|\\ProgramData\\|\\Users\\Public|%TEMP%|%APPDATA%') {
            $sus += [ordered]@{ name = $t.name; path = $t.path; run = $exec.Trim() }
          }
          if (-not ("$($a.execute)").Trim()) { continue }
          $exe = Get-ExeOf $a.execute $null $true
          if ($null -ne $exe -and (Test-SystemPlace $exe)) { continue }
          if ($rows.Count -ge $MaxTasks) { $cut = $true; continue }
          $rows += [ordered]@{ name = $t.name; path = $t.path; run = $exec.Trim(); exe = $exe }
        }
      }
      $out.suspiciousTasks = @($sus)
      $out.tasks = @($rows)
      $out.tasksTruncated = [bool]$cut
    } catch { $out.suspiciousTasks = $null; $out.tasks = $null; Set-Failed 'tasks' $_ }
  }
}

Step 'Checking browsers'
# ---------- Browser extension counts ----------
# The highest count in any one account, so each figure is one person's browser.
$out.browserExt = $null
if (Test-Go 'browserExt') {
  try {
    $ext = [ordered]@{ chrome = 0; edge = 0; firefox = 0 }
    foreach ($a in $homes) {
      $c = @(Get-Children (Join-Dir $a.home 'AppData\Local\Google\Chrome\User Data\Default\Extensions') 'Directory').Count
      $e = @(Get-Children (Join-Dir $a.home 'AppData\Local\Microsoft\Edge\User Data\Default\Extensions') 'Directory').Count
      $f = 0
      foreach ($prof in @(Get-Children (Join-Dir $a.home 'AppData\Roaming\Mozilla\Firefox\Profiles') 'Directory')) {
        $f += @(Get-Children (Join-Dir $prof.path 'extensions') 'Any').Count
      }
      if ($c -gt $ext.chrome) { $ext.chrome = $c }
      if ($e -gt $ext.edge) { $ext.edge = $e }
      if ($f -gt $ext.firefox) { $ext.firefox = $f }
    }
    $out.browserExt = $ext
  } catch { $out.browserExt = $null; Set-Failed 'browserExt' $_ }
}

Step 'Checking system integrity and clock'
# ---------- Windows image health (CheckHealth, fast) ----------
# Asked first of the DISM cmdlet, whose answer is a named state and not a
# sentence. [bench-owed: the property is read as ImageHealthState; Microsoft's
# Repair-WindowsImage page (read 21 December 2026) names the output type but
# not its properties.] If the cmdlet gives nothing usable, dism.exe is asked
# with /English ("Displays command-line output in English", Microsoft's DISM
# global options page, read 21 December 2026) and its answer is taken only when
# it ended with exit code 0 and says one of the two sentences known for
# certain. Anything else is "not read": the word "Unknown" is never passed on.
$out.imageHealth = $null
if (Test-Go 'imageHealth') {
  $imgSw = [Diagnostics.Stopwatch]::StartNew()
  $state = $null
  $why = 'no-answer'
  $res = Invoke-Limited '$r = Repair-WindowsImage -Online -CheckHealth -ErrorAction Stop; $Out[''state''] = "$($r.ImageHealthState)"' $null $ImageLimitMs
  if ($res.state -eq 'ok') {
    switch ("$($res.out['state'])") { 'Healthy' { $state = 'Healthy' } 'Repairable' { $state = 'Repairable' } 'NonRepairable' { $state = 'NotRepairable' } }
  } else { $why = $res.state }
  $left = $ImageLimitMs - $imgSw.ElapsedMilliseconds
  if ($null -eq $state -and $res.state -ne 'timeout' -and $res.state -ne 'skipped' -and $left -ge 5000) {
    $nat = Invoke-Native (Join-Dir "$env:SystemRoot" 'System32\Dism.exe') '/English /Online /Cleanup-Image /CheckHealth' ([int]$left)
    if ($nat.state -ne 'ok') { $why = $nat.state }
    elseif ($nat.code -eq 740 -or $nat.code -eq 5) { $why = 'denied' }
    elseif ($nat.code -ne 0) { $why = 'failed' }
    elseif ($nat.text -match 'No component store corruption detected') { $state = 'Healthy' }
    elseif ($nat.text -match 'The component store is repairable') { $state = 'Repairable' }
    else { $why = 'no-answer' }
  }
  if ($null -ne $state) { $out.imageHealth = $state } else { Set-NotRead 'imageHealth' $why }
}

# ---------- Time sync ----------
# Whether the clock is set to sync at all: the Type value of the Windows Time
# service's Parameters key (NoSync, NTP, NT5DS or AllSync - Microsoft's
# "Windows Time service tools and settings" page, read 21 December 2026).
# A value set by policy wins over the service's own ("the values defined by Group
# Policy overwrite any preexisting values", same page, read 22 December 2026).
# w32tm is no longer run, so nothing rests on its words; source stays in the
# answer, always null, for the readers that expect the field.
$out.timeSync = $null
if (Test-Go 'timeSync') {
  try {
    $ts = [ordered]@{ service = $null; type = $null; source = $null }
    if ($servicesRead) { $ts.service = $w32State }
    else {
      $r = Read-Cim 'Win32_Service' 'root\cimv2' "Name='W32Time'" @('Name', 'State')
      if ($r.ok) { if ($r.rows.Count) { $ts.service = "$($r.rows[0].State)" } } else { Set-NotRead 'timeSync' $r.why }
    }
    $ts.type = Get-Text (Get-Val (Get-RegValues 'HKLM:\SOFTWARE\Policies\Microsoft\W32Time\Parameters') 'Type')
    if ($null -eq $ts.type) { $ts.type = Get-Text (Get-Val (Get-RegValues 'HKLM:\SYSTEM\CurrentControlSet\Services\W32Time\Parameters') 'Type') }
    if ($null -eq $ts.type) { Set-NotRead 'timeSync' 'no-answer' }
    $out.timeSync = $ts
  } catch { $out.timeSync = $null; Set-Failed 'timeSync' $_ }
}

Step 'Finishing up'
# Every check that could not be read, with why. {} when everything was read.
$out.notRead = $script:NotRead
$json = $out | ConvertTo-Json -Depth 8 -Compress
# Plain ASCII on the wire: anything else (an accented name, say) is written as
# a JSON \uXXXX escape, so no code page can garble it.
$json = [regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
[Console]::Out.WriteLine($json)
# A read that was given up on can still be stuck in a driver or WMI call on its
# own thread, and PowerShell waits for that thread before the process ends,
# which would hold the scan up long after the answer was written. So once the
# answer is out, end the process here (as Boot repair does).
if ($script:LeftBehind -gt 0) { Stop-Now }
