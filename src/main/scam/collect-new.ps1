# TM Toolset - Scam recovery: new-program collector (collect-new.ps1)
# READ-ONLY. It changes nothing on the PC and writes nothing but one JSON
# object on stdout. It is the net for a program that is on no list: it gathers
# what FIRST APPEARED on this PC on or after the chosen date, for the PC and
# for ONE chosen Windows account:
#
#   newprog.uninstall  installed programs with a date on or after the chosen date
#   newprog.services   services installed since then (System event 7045), and
#                      services whose registry key changed AND whose program
#                      is new or has gone
#   newprog.files      program files created since then in the account's
#                      Downloads, Desktop and AppData folders, the folders
#                      every account can write to (Public, ProgramData,
#                      Windows\Temp) and the top of the system drive, with
#                      where each was downloaded from
#   newprog.prefetch   programs first run since then (Windows' Prefetch records)
#   newprog.pca        Windows 11's own list of programs opened (22H2 and later)
#   newprog.firewall   inbound firewall rules that name a program
#
# It gathers FACTS only. Nothing is matched against the tool list and nothing
# is judged here; that is done in the main process. The contract for every
# field is src/main/scam/schema.js.
#
# It also prints the top-level "context" object (described where it is built;
# its shape is in schema.js, CONTEXT_PARTS and validateContext): Windows
# updates installed since the chosen date, this scan's own footprint, clock
# facts and the machine's processor type. The main process needs them to
# avoid false alarms. Only this collector prints one.
#
# What the customer typed as the program's name (toolName) is used once, as a
# literal "contains" test on file names.
#
# Tested so far in a Linux container only: parsed, and run under PowerShell 7
# against the stubs in test/scam/ps-new. Nothing has run on Windows yet.

$CollectorId      = 'newprog'
$CollectorVersion = '0.1.0'

# The checks this script owns, in the order they run. The numbers repeat
# schema.js (CHECKS); test/scam/ps-new/collect-new.js compares them.
$CheckDefs = @(
  @{ id = 'newprog.uninstall'; budgetMs = 15000;  maxRows = 500;  canBeEmpty = $true }
  @{ id = 'newprog.services';  budgetMs = 30000;  maxRows = 300;  canBeEmpty = $true }
  @{ id = 'newprog.files';     budgetMs = 120000; maxRows = 400;  canBeEmpty = $true }
  @{ id = 'newprog.prefetch';  budgetMs = 10000;  maxRows = 1100; canBeEmpty = $true }
  @{ id = 'newprog.pca';       budgetMs = 10000;  maxRows = 1000; canBeEmpty = $true; notApplicable = $true }
  @{ id = 'newprog.firewall';  budgetMs = 15000;  maxRows = 500;  canBeEmpty = $true }
)

# Signature checks are the slow part of newprog.files.
$SigMaxFiles = 200     # at most this many files...
$SigMaxMs    = 60000   # ...and at most this long in total

# The search of the account's folders (newprog.files).
$WalkMaxMs      = 70000   # looking through folders stops here, leaving time to read the files found
$WalkMaxFound   = 5000    # new program files remembered before the search stops
$DepthDownloads = 3       # folders below Downloads that are looked in
$DepthDesktop   = 3
$DepthAppData   = 5       # deep enough for AppData\Local\Apps\2.0\<a>\<b>\<c> (ClickOnce)
$DepthPublic    = 2       # C:\Users\Public\Documents\<folder>
$DepthShared    = 1       # C:\ProgramData\<folder> and C:\Windows\Temp\<folder>: these hold many folders, so one level only

$EventMax    = 2000       # events read per question, newest first
$PcaMaxBytes = 4194304    # per file; a longer file is read from its end
$ContextMaxMs = 15000     # the "context" object stops asking new questions after this

# The block between the two "shared" marks below is a copy, unchanged, of the
# same block in collect-remote.ps1 (settings, helpers, the check engine and
# the header). test/scam/ps-new/collect-new.js reports when the two differ.

# ==== shared-begin ====
# Everything from here to "shared-end" is the same, byte for byte, in
# collect-quick.ps1, collect-remote.ps1 and collect-new.ps1 (the tests in
# test/scam/ps and test/scam/ps-new check it). Change one, change all three.
#
# Rules this block keeps for every collector:
#  - READ-ONLY. Nothing on the PC is changed: no registry hive is loaded, no
#    file is written, no service or setting is touched. The only output is one
#    JSON object on stdout, plus progress lines on stderr.
#  - The customer's own facts come from HKEY_USERS\<SID> and from the profile
#    folder Windows records for that SID (ProfileList), never from the
#    environment of the administrator who started the app.
#  - A check that could not look properly is 'failed' and says why. Only
#    'empty' means "looked properly, nothing there" (CR-01).
#  - "Windows would not say" is never written down as "not there".
#  - A check's error starts with a code from schema.js (FAIL_CODES), and the
#    account folder's name is taken out of it: the text is customer data.
#  - Paths are handled as plain text (Leaf, Parent, JoinP) so the same code
#    reads the same on every Windows language.

$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
# Under -File a warning (or verbose, debug or information text) is written to
# stdout, in front of the JSON. Nobody reads them, so they are switched off:
# here for this script, and globally for cmdlets that live in script modules,
# which only see the global setting. This is a setting of this PowerShell
# process, which ends with the scan; nothing on the PC is changed.
$WarningPreference     = 'SilentlyContinue'
$VerbosePreference     = 'SilentlyContinue'
$DebugPreference       = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
try {
  $global:WarningPreference     = 'SilentlyContinue'
  $global:VerbosePreference     = 'SilentlyContinue'
  $global:DebugPreference       = 'SilentlyContinue'
  $global:InformationPreference = 'SilentlyContinue'
} catch { }
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

function Stop-Fatal { param([string]$why) try { [Console]::Error.WriteLine('@@FATAL@@' + $why) } catch { }; exit 1 }

# ---------- Scan settings ----------
# They arrive as JSON in one environment variable (see schema.js). Every value
# is checked before it is used, and a value is never repeated in an error.
$in = $null
try { $in = $env:TM_SCAM_INPUT | ConvertFrom-Json } catch { }
if (-not $in -or -not $in.profileSid) { Stop-Fatal 'No scan settings were passed.' }

$knownSettings = @('sinceUnixMs', 'profileSid', 'profilePath', 'toolName', 'mode')
foreach ($p in @($in.PSObject.Properties)) {
  if ($knownSettings -notcontains $p.Name) { Stop-Fatal 'The scan settings are not valid: there is a setting this script does not know.' }
}

$Sid = $in.profileSid
if (-not ($Sid -is [string]) -or $Sid.Length -gt 184 -or $Sid -cnotmatch '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*\z') {
  Stop-Fatal 'The scan settings are not valid: the account (profileSid) is not an account SID.'
}

# (The patterns here end in \z, not $: in .NET a $ also matches just before a
# final line feed, which would let a value through with one on the end.)
$sinceMs = $in.sinceUnixMs
if (-not ($sinceMs -is [int] -or $sinceMs -is [long] -or $sinceMs -is [double] -or $sinceMs -is [decimal])) {
  Stop-Fatal 'The scan settings are not valid: the chosen date (sinceUnixMs) is not a number.'
}
$sinceMs = [double]$sinceMs
# 2000-01-01 to 2100-01-01. A comparison with NaN is false, so NaN is refused too.
if (-not ($sinceMs -ge 946684800000 -and $sinceMs -le 4102444800000)) {
  Stop-Fatal 'The scan settings are not valid: the chosen date (sinceUnixMs) is not between 2000 and 2100.'
}
$Since = (New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)).AddMilliseconds($sinceMs)

$ProfileGiven = $in.profilePath
if (-not ($ProfileGiven -is [string]) -or $ProfileGiven.Length -gt 260 -or
    $ProfileGiven -notmatch '^[A-Za-z]:\\[^\x00-\x1f"<>|?*]+\z' -or $ProfileGiven -match '(^|\\)\.\.(\\|\z)') {
  Stop-Fatal 'The scan settings are not valid: the account folder (profilePath) is not a full Windows folder path.'
}
$ProfileGiven = $ProfileGiven.TrimEnd('\')

# What the customer remembers the program being called. Only ever used as a
# literal, case-insensitive "contains" test; never as a pattern or a command.
$ToolName = ''
if ($null -ne $in.toolName) { $ToolName = "$($in.toolName)".Trim() }
if ($ToolName.Length -gt 60 -or $ToolName -match '[\x00-\x1f]') {
  Stop-Fatal 'The scan settings are not valid: the program name (toolName) is too long or has control characters.'
}
# Fewer than three letters or digits would be "contained" in nearly every file
# name, so such a name is treated as not given (schema.js TOOL_NAME_MIN; the
# main process refuses it before it gets here).
if ($ToolName.Length -gt 0 -and @([regex]::Matches($ToolName, '[\p{L}\p{N}]')).Count -lt 3) { $ToolName = '' }

$Mode = 'scan'
if ($null -ne $in.mode -and "$($in.mode)" -ne '') { $Mode = "$($in.mode)" }
if (@('scan', 'selftest') -cnotcontains $Mode) { Stop-Fatal 'The scan settings are not valid: the mode is not scan or selftest.' }

# ---------- PowerShell locked down ----------
# In Constrained Language mode (an app-control policy such as WDAC or
# AppLocker; whether Smart App Control does the same is NOT confirmed
# [VERIFY]) most of what the checks need is refused, so every check is reported as 'failed'
# with that reason instead of stopping half-way. Only things that mode allows
# are used in this block (no progress lines: writing to stderr is refused too).
$LangMode = "$($ExecutionContext.SessionState.LanguageMode)"
if ($LangMode -ne 'FullLanguage') {
  $iso = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'"
  $inv = [Globalization.CultureInfo]::InvariantCulture
  $there = $false
  try { $there = [bool](Test-Path -LiteralPath $ProfileGiven) } catch { $there = $false }
  $hive = $false
  try { $hive = [bool](Test-Path -LiteralPath ('Registry::HKEY_USERS\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer')) } catch { $hive = $false }
  $ptr = $null
  try { $ptr = [int][IntPtr]::Size } catch { $ptr = $null }
  $osArch = "$env:PROCESSOR_ARCHITEW6432"; if (-not $osArch) { $osArch = "$env:PROCESSOR_ARCHITECTURE" }
  $lockedChecks = @()
  foreach ($d in $CheckDefs) {
    $lockedChecks += [ordered]@{
      id = "$($d.id)"; status = 'failed'; rows = @(); coverageFrom = $null; ms = 0
      error = 'constrained-language: PowerShell is locked down on this PC (' + $LangMode + '), so this check could not run'
    }
  }
  $lockedOut = [ordered]@{
    schema = 1; collector = $CollectorId; collectorVersion = $CollectorVersion
    generatedAtUtc = [DateTime]::UtcNow.ToString($iso, $inv)
    input = [ordered]@{ sinceUtc = $Since.ToString($iso, $inv); profileSid = $Sid; mode = $Mode; toolNameGiven = [bool]($ToolName.Length -gt 0) }
    host = [ordered]@{
      computerName = $(if ($env:COMPUTERNAME) { "$env:COMPUTERNAME" } else { $null })
      isAdmin = $false; languageMode = $LangMode; psVersion = "$($PSVersionTable.PSVersion)"
      processArch = $(if ($env:PROCESSOR_ARCHITECTURE) { "$env:PROCESSOR_ARCHITECTURE" } else { $null })
      osArch = $(if ($osArch) { $osArch } else { $null })
      pointerSize = $ptr; osBuild = $null; lastBootUtc = $null; utcOffsetMinutes = $null
    }
    profile = [ordered]@{ sid = $Sid; path = $ProfileGiven; pathExists = $there; hiveLoaded = $hive }
    checks = @($lockedChecks)
  }
  $lockedOut | ConvertTo-Json -Depth 8 -Compress
  exit 0
}

# ---------- Small helpers ----------
function Step { param([int]$n, [int]$total, [string]$id) try { [Console]::Error.WriteLine('@@STEP@@' + $n + '/' + $total + ' ' + $id) } catch { } }

# A note on a check: something the technician should know that does not stop
# the check (a cap inside it was reached, one small part could not be read).
# It leaves in the check's own `notes` list (schema.js: at most 8 notes of at
# most 300 characters), so it reaches the main process with the result. A
# person reads it: one plain sentence, no field names. A note may be added
# after its check has finished.
$script:NotesById = @{}
function Note { param([string]$id, [string]$text)
  $t = ("$text" -replace '\s+', ' ').Trim()
  if (-not $t) { return }
  if ($t.Length -gt 300) { $t = $t.Substring(0, 300) }
  if (-not $script:NotesById.ContainsKey($id)) { $script:NotesById[$id] = New-Object System.Collections.ArrayList }
  $list = $script:NotesById[$id]
  if ($list.Count -ge 8 -or $list.Contains($t)) { return }
  [void]$list.Add($t)
  foreach ($done in @($script:Checks.ToArray())) { if ("$($done.id)" -eq $id) { $done.notes = @($list.ToArray()) } }
}

# Dates leave as ISO 8601 UTC ending in Z, written with the invariant culture
# so a PC set to another calendar (Thai, Hijri) still gives the same text.
# A date before 1980 is a blank the file system or registry filled in, not a
# date: it is dropped, so it can never become "first seen".
function Utc { param($d)
  if ($null -eq $d) { return $null }
  try {
    $u = ([DateTime]$d).ToUniversalTime()
    if ($u.Year -lt 1980) { return $null }
    return $u.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
  } catch { return $null }
}
function Add-Date { param($list, $d, [string]$source)
  $u = Utc $d
  if ($u) { [void]$list.Add([ordered]@{ utc = $u; source = $source }) }
}

# Text or null: an empty value becomes null, anything else passes unchanged.
function Str { param($v) if ($null -eq $v) { return $null }; $s = "$v"; if ($s.Length -eq 0) { return $null }; return $s }
function Leaf { param([string]$p)
  if (-not $p) { return '' }
  $t = $p.TrimEnd('\'); $i = $t.LastIndexOf('\')
  if ($i -lt 0) { return $t }
  return $t.Substring($i + 1)
}
function Parent { param([string]$p)
  if (-not $p) { return '' }
  $t = $p.TrimEnd('\'); $i = $t.LastIndexOf('\')
  if ($i -le 0) { return '' }
  $d = $t.Substring(0, $i)
  if ($d -match '^[A-Za-z]:$') { return $d + '\' }
  return $d
}
function JoinP { param([string]$a, [string]$b) return ($a.TrimEnd('\') + '\' + $b.TrimStart('\')) }
function Under { param([string]$p, [string]$root)
  if (-not $p -or -not $root) { return $false }
  return $p.StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
}
function PathKey { param([string]$p) return $p.Replace('/', '\').TrimEnd('\').ToLowerInvariant() }
function Cut { param([string]$s, [int]$max) if ($s.Length -gt $max) { return $s.Substring(0, $max) }; return $s }
function EnvOr { param([string]$name, [string]$fallback)
  $v = [Environment]::GetEnvironmentVariable($name)
  if ($v) { return $v }
  return $fallback
}

# How long one question to WMI may take. Without a limit a hung WMI holds the
# whole collector until the runner kills it, and every finished check is lost.
$CimTimeoutSec = 20

# ---------- Native seams ----------
# The three functions here are the only places that need something no cmdlet
# gives. The stub harness swaps each for a fake (by alias), so their bodies are
# parse-checked only until they run on a real Windows PC.

function Test-TmIsAdmin {
  try {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent()
    return [bool]((New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
  } catch { return $false }
}

# When a registry key was last written to. Windows PowerShell has no cmdlet for
# it, so this calls RegQueryInfoKey directly. The call is described in memory
# (Reflection.Emit): no C# is compiled, so nothing is written to disk and no
# csc.exe run is added to the Prefetch records this scan is about to read.
$script:RegInfoMethod = $null
$script:RegInfoTried  = $false
function Get-TmRegKeyTime { param($key)
  if ($null -eq $key) { return $null }
  if (-not $script:RegInfoTried) {
    $script:RegInfoTried = $true
    try {
      $asmName = New-Object System.Reflection.AssemblyName 'TmScamNative'
      $asm     = [System.Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly($asmName, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
      $module  = $asm.DefineDynamicModule('TmScamNative')
      $type    = $module.DefineType('TmScamNative.Reg', 'Public,Class,Abstract,Sealed')
      $ptr     = [IntPtr]
      $sig     = [Type[]]@([Microsoft.Win32.SafeHandles.SafeRegistryHandle], $ptr, $ptr, $ptr, $ptr, $ptr, $ptr, $ptr, $ptr, $ptr, $ptr, ([long].MakeByRefType()))
      $method  = $type.DefinePInvokeMethod('RegQueryInfoKeyW', 'advapi32.dll', 'Public,Static,PinvokeImpl', 'Standard', [int], $sig, 'Winapi', 'Unicode')
      $method.SetImplementationFlags(($method.GetMethodImplementationFlags() -bor [System.Reflection.MethodImplAttributes]::PreserveSig))
      $script:RegInfoMethod = $type.CreateType().GetMethod('RegQueryInfoKeyW')
    } catch { $script:RegInfoMethod = $null }
  }
  if (-not $script:RegInfoMethod) { return $null }
  try {
    $a = New-Object object[] 12
    $a[0] = $key.Handle
    for ($i = 1; $i -le 10; $i++) { $a[$i] = [IntPtr]::Zero }
    $a[11] = [long]0
    $rc = $script:RegInfoMethod.Invoke($null, $a)
    if ([int]$rc -ne 0) { return $null }
    $ft = [long]$a[11]
    if ($ft -le 0) { return $null }
    return [DateTime]::FromFileTimeUtc($ft)
  } catch { return $null }
}

# Where a shortcut points. Opening a .lnk this way only reads it (nothing is
# saved back).
function Get-TmShortcutTarget { param([string]$path)
  $shell = $null
  try {
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($path)
    return [ordered]@{ target = "$($lnk.TargetPath)"; arguments = "$($lnk.Arguments)" }
  } catch { return $null }
  finally { if ($shell) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch { } } }
}

# ---------- Registry (read-only) ----------
# Keys are opened through Get-Item and read with GetValue(..., DoNotExpand...):
# Get-ItemProperty would expand %LOCALAPPDATA% and friends to the
# administrator's folders, which is the wrong person.
function Open-Key { param([string]$path)
  $full = 'Registry::' + $path
  if ($path.StartsWith('HKLM\')) { $full = 'Registry::HKEY_LOCAL_MACHINE\' + $path.Substring(5) }
  elseif ($path.StartsWith('HKU\')) { $full = 'Registry::HKEY_USERS\' + $path.Substring(4) }
  if (-not (Test-Path -LiteralPath $full)) { return $null }
  return (Get-Item -LiteralPath $full)
}
function Close-Key { param($key) if ($key) { try { $key.Close() } catch { } } }
function Get-Val { param($key, [string]$name)
  if ($null -eq $key) { return $null }
  return $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
}
function Get-ValText { param($key, [string]$name)
  $v = Get-Val $key $name
  if ($null -eq $v) { return $null }
  if ($v -is [array]) { return (Str ($v -join ' ')) }
  return (Str $v)
}
function Get-ValNumber { param($key, [string]$name)
  $v = Get-Val $key $name
  if ($v -is [int] -or $v -is [long] -or $v -is [uint32]) { return [long]$v }
  return $null
}
# The last-write time of a key, counted so a check can tell "this one key gave
# no time" from "key times cannot be read on this PC at all".
$KeyTimeWhy = 'error: registry key times could not be read on this PC, so the dates that come from them are missing'
$script:KeyTimeHits   = 0
$script:KeyTimeMisses = 0
function Get-KeyTime { param($key)
  $t = $null
  try { $t = Get-TmRegKeyTime $key } catch { $t = $null }
  if ($null -eq $t) { $script:KeyTimeMisses++ } else { $script:KeyTimeHits++ }
  return $t
}

# ---------- Folders ----------
$SysRoot  = (EnvOr 'SystemRoot' 'C:\Windows').TrimEnd('\')
$WinTemp  = $SysRoot + '\Temp'
$ProgData = (EnvOr 'ProgramData' 'C:\ProgramData').TrimEnd('\')

# Variables that mean the same for everyone on this PC. Anything else in a
# command line (%APPDATA%, %USERPROFILE%...) depends on who runs it.
$script:MachineVars = @{}
foreach ($n in @('SystemRoot', 'windir', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData',
                 'ALLUSERSPROFILE', 'PUBLIC', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'ComSpec')) {
  $v = [Environment]::GetEnvironmentVariable($n)
  if ($v) { $script:MachineVars[$n.ToLowerInvariant()] = $v }
}
$script:ProfileVars = @{}

# Expand %NAME% from the two tables above. With -forProfile the per-user names
# resolve to the CHOSEN account's folders; without it they are left as written.
# $script:VarsLeft says afterwards whether a %name% was left as it was (a
# variable this script does not fill in). A lone percent sign is not a
# variable: folder names may have one.
$script:VarsLeft = $false
function Expand-Vars { param([string]$s, [bool]$forProfile)
  $script:VarsLeft = $false
  if (-not $s -or $s.IndexOf('%') -lt 0) { return $s }
  return [regex]::Replace($s, '%([^%\\/:*?"<>|]+)%', {
    param($m)
    $k = $m.Groups[1].Value.ToLowerInvariant()
    if ($script:MachineVars.ContainsKey($k)) { return $script:MachineVars[$k] }
    if ($forProfile -and $script:ProfileVars.ContainsKey($k)) { return $script:ProfileVars[$k] }
    $script:VarsLeft = $true
    return $m.Value
  })
}

# The program a command line starts, as a full path, or null when it cannot be
# told (a per-user variable in a machine-wide entry, a bare name not in System32).
function Resolve-Exe { param([string]$cmd, [bool]$forProfile)
  if (-not $cmd) { return $null }
  $c = (Expand-Vars $cmd.Trim() $forProfile)
  $left = $script:VarsLeft
  if ($c.StartsWith('\??\')) { $c = $c.Substring(4) }
  if ($c -match '^\\SystemRoot\\') { $c = $SysRoot + $c.Substring(11) }
  elseif ($c -match '^system32\\') { $c = $SysRoot + '\' + $c }
  $exe = $null
  if ($c.StartsWith('"')) {
    $e = $c.IndexOf('"', 1)
    if ($e -gt 1) { $exe = $c.Substring(1, $e - 1) }
  }
  if (-not $exe) {
    $m = [regex]::Match($c, '^(.+?\.(exe|com|scr|pif|bat|cmd|msi|dll|vbs|js|ps1|sys))(?=\s|,|$)', 'IgnoreCase')
    if ($m.Success) { $exe = $m.Groups[1].Value } else { $exe = @($c -split '\s+')[0] }
  }
  $exe = "$exe".Trim().Trim('"')
  if (-not $exe -or ($left -and $exe -match '%[^%\\/:*?"<>|]+%')) { return $null }
  if ($exe -match '^[A-Za-z]:\\' -or $exe.StartsWith('\\')) { return $exe }
  if ($exe.IndexOf('\') -lt 0 -and $exe.IndexOf('/') -lt 0) {
    if ($exe -notmatch '\.[A-Za-z0-9]{2,4}$') { $exe = $exe + '.exe' }
    $try = $SysRoot + '\System32\' + $exe
    try { if (Test-Path -LiteralPath $try) { return $try } } catch { }
  }
  return $null
}

# true / false, or null when Windows would not say.
function Test-There { param([string]$p)
  if (-not $p) { return $null }
  try { return [bool](Test-Path -LiteralPath $p) } catch { return $null }
}
# The file or folder at a path. Three answers, never two:
#   the item                           it is there and Windows gave its details
#   nothing, and Test-FileUnread false it is not there
#   nothing, and Test-FileUnread true  Windows would not say (refused, or an
#                                      error). That is NOT "the file has gone".
# Call Test-FileUnread straight after a Get-FileItem that gave nothing: it
# marks the check failed (one line, however many files) and answers true, so
# the caller can write "there, details not read" instead of "not there".
# BENCH-OWED: Test-Path answers false, with no error, for a path inside a
# folder Windows will not let this account look into; that case still reads as
# "not there" here.
$script:FileItemWhy = $null
function Get-FileItem { param([string]$p)
  $script:FileItemWhy = $null
  if (-not $p) { return $null }
  try {
    if (Test-Path -LiteralPath $p) { return (Get-Item -LiteralPath $p -Force) }
  } catch {
    $script:FileItemWhy = (Get-FailCode $_) + ': Windows would not give the details of one or more files or folders, so they are listed without them'
  }
  return $null
}
function Test-FileUnread {
  if (-not $script:FileItemWhy) { return $false }
  Set-Fail $script:FileItemWhy
  return $true
}
# A OneDrive (or other cloud) placeholder: reading its content would download
# it, so only its name, size and times are taken.
function Test-CloudOnly { param($item)
  try {
    $a = [int]$item.Attributes
    return [bool](($a -band 0x1000) -or ($a -band 0x40000) -or ($a -band 0x400000))
  } catch { return $false }
}

# ---------- File facts ----------
# Version strings are free text anyone can fake; the signature is the identity.
# Signature checks are slow, so they are capped per run by count and by time.
# NotChecked is given to: files in Windows' own folder (by design; the Temp
# folder inside it is checked), cloud-only files, and files past the cap. So a
# NotChecked file that is outside Windows and is not cloud-only was cut by the
# cap: the check's note says how many. CheckFailed is given when the signature
# check threw, or when Windows would not give the file's details at all.
$SigStatuses = @('Valid', 'NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError', 'NotSupportedFileFormat', 'Incompatible')
$script:SigDone    = 0
$script:SigCut     = 0
$script:SigWatch   = $null
$script:FactsCache = @{}
function Test-InWindows { param([string]$p) return ((Under $p $SysRoot) -and -not (Under $p $WinTemp)) }
function New-Facts {
  return [ordered]@{
    company = $null; product = $null; description = $null; originalFilename = $null; fileVersion = $null
    sigStatus = 'NotChecked'; signerName = $null; signerSubject = $null; isOsBinary = $null
  }
}
function Get-FileFacts { param($item, [string]$path)
  $key = PathKey $path
  if ($script:FactsCache.ContainsKey($key)) { return $script:FactsCache[$key] }
  $f = New-Facts
  if ($item -and -not (Test-CloudOnly $item)) {
    try {
      $v = $item.VersionInfo
      if ($v) {
        $f.company          = Str $v.CompanyName
        $f.product          = Str $v.ProductName
        $f.description      = Str $v.FileDescription
        $f.originalFilename = Str $v.OriginalFilename
        $f.fileVersion      = Str $v.FileVersion
      }
    } catch { }
    if (-not (Test-InWindows $path)) {
      if ($script:SigDone -ge $SigMaxFiles -or ($script:SigWatch -and $script:SigWatch.ElapsedMilliseconds -ge $SigMaxMs)) {
        $script:SigCut++
      } else {
        $script:SigDone++
        if (-not $script:SigWatch) { $script:SigWatch = New-Object Diagnostics.Stopwatch }
        $script:SigWatch.Start()
        try {
          $sig = Get-AuthenticodeSignature -LiteralPath $path
          $st = "$($sig.Status)"
          if ($SigStatuses -ccontains $st) { $f.sigStatus = $st } else { $f.sigStatus = 'UnknownError' }
          $cert = $sig.SignerCertificate
          if ($cert) {
            $f.signerSubject = Str $cert.Subject
            try { $f.signerName = Str ($cert.GetNameInfo('SimpleName', $false)) } catch { }
          }
          if ($sig.PSObject.Properties['IsOSBinary']) { $f.isOsBinary = [bool]$sig.IsOSBinary }
        } catch { $f.sigStatus = 'CheckFailed' }
        $script:SigWatch.Stop()
      }
    }
  }
  $script:FactsCache[$key] = $f
  return $f
}

# The program behind a service: the ServiceDll for a service that svchost hosts.
function Resolve-ServiceExe { param([string]$name, [string]$imagePath, $key)
  $exe = Resolve-Exe $imagePath $false
  if ($exe -and (Leaf $exe) -ieq 'svchost.exe') {
    $dll = $null
    $mine = $false
    try {
      if (-not $key) { $key = Open-Key ('HKLM\SYSTEM\CurrentControlSet\Services\' + $name); $mine = $true }
      if ($key) {
        $par = $key.OpenSubKey('Parameters')
        if ($par) { $dll = Get-ValText $par 'ServiceDll'; Close-Key $par }
        if (-not $dll) { $dll = Get-ValText $key 'ServiceDll' }
      }
    } catch { $dll = $null }
    if ($mine) { Close-Key $key }
    if ($dll) {
      $d = Resolve-Exe ('"' + $dll.Trim().Trim('"') + '"') $false
      if ($d) { return $d }
    }
  }
  return $exe
}
function Get-StartMode { param($n)
  if ($null -eq $n) { return $null }
  switch ("$n".ToLowerInvariant()) {
    '0' { return 'boot' }     'boot'     { return 'boot' }
    '1' { return 'system' }   'system'   { return 'system' }
    '2' { return 'auto' }     'auto'     { return 'auto' }
    '3' { return 'manual' }   'manual'   { return 'manual' }
    '4' { return 'disabled' } 'disabled' { return 'disabled' }
  }
  return $null
}

# ---------- The check engine (CR-01) ----------
# Each check runs inside Invoke-Check. Its body adds rows with Add-Row and
# reports trouble with Set-Fail; an exception anywhere in the body is caught.
#   rows, no trouble            -> ok
#   no rows, no trouble         -> empty, or failed (canary-failed) for a check
#                                  whose list can never really be empty
#   trouble, with or without rows -> failed, keeping the rows it did read
#   over its own time budget    -> timedOut, keeping the rows it did read
# A cmdlet that is still running cannot be interrupted from here: the budget
# is tested between items, and the runner's own timeout is the backstop.
#   Set-NotApplicable           -> skipped (not-applicable), for a check whose
#                                  source does not exist on this version of
#                                  Windows (schema.js CHECKS[id].notApplicable)
$script:Checks = New-Object System.Collections.ArrayList
$script:StepN  = 0
# The codes a failed check's reason may start with (schema.js FAIL_CODES whose
# status is 'failed' and which a collector can raise itself).
$FailCodes = @('constrained-language', 'hive-not-loaded', 'profile-missing', 'access-denied', 'source-off', 'canary-failed', 'error')
function Add-Row { param($row)
  if ($script:Rows.Count -ge $script:MaxRows) { $script:Truncated = $true; return }
  [void]$script:Rows.Add($row)
}
function Test-Stop {
  if ($script:Truncated) { return $true }
  if ($script:Watch.ElapsedMilliseconds -gt $script:Budget) { $script:TimedOut = $true; return $true }
  return $false
}
# An error's text is in Windows' display language and can hold a full path,
# and so the name of the customer's account folder. The chosen account's
# folder is taken out exactly; any other folder under \Users is taken out as
# well as a pattern can (a name with an apostrophe in it is cut short). The
# main process still treats every error and note as customer data.
function Hide-Account { param([string]$s)
  if (-not $s) { return $s }
  foreach ($hide in @($ProfilePath, $ProfileGiven)) {
    if ($hide) { $s = [regex]::Replace($s, [regex]::Escape("$hide"), '(the account folder)', 'IgnoreCase') }
  }
  return [regex]::Replace($s, '(?i)\b([a-z]:\\users\\)[^\\/:*?"<>|''\r\n]+', '$1(an account)')
}
function Set-Fail { param([string]$why)
  if (-not $why) { return }
  # Always a known code first: the contract refuses anything else.
  if ($FailCodes -cnotcontains @($why -split ':', 2)[0]) { $why = 'error: ' + $why }
  $why = Cut (Hide-Account $why) 600
  if (-not $script:Fails.Contains($why)) { [void]$script:Fails.Add($why) }
}
function Set-NotApplicable { param([string]$why) $script:NotApplicable = Cut (Hide-Account "$why") 600 }
function Get-ErrorCause { param($err)
  $ex = $err.Exception
  # PowerShell wraps an error thrown inside a .NET call; the cause is inside.
  $depth = 0
  while ($ex -is [System.Management.Automation.RuntimeException] -and $ex.InnerException -and $depth -lt 5) { $ex = $ex.InnerException; $depth++ }
  return $ex
}
function Get-FailCode { param($err)
  $ex = Get-ErrorCause $err
  if ($ex -is [UnauthorizedAccessException] -or $ex -is [Security.SecurityException]) { return 'access-denied' }
  return 'error'
}
function Get-FailText { param($err, [string]$what)
  $code = Get-FailCode $err
  $holder = @{ Exception = (Get-ErrorCause $err) }
  $text = Cut ("$($holder.Exception.Message)" -replace '\s+', ' ').Trim() 300
  if ($what) { return ($code + ': ' + $what + ': ' + $text) }
  return ($code + ': ' + $text)
}
# One part of a check (one registry view, one folder, one log). If it throws,
# the check is marked failed and the other parts still run.
function Invoke-Part { param([string]$what, [scriptblock]$body)
  try { $null = & $body } catch { Set-Fail (Get-FailText $_ $what) }
}
function Invoke-Check { param($def, [scriptblock]$body)
  $script:StepN++
  Step $script:StepN $CheckDefs.Count $def.id
  $script:Rows      = New-Object System.Collections.ArrayList
  $script:Fails     = New-Object System.Collections.ArrayList
  $script:TimedOut  = $false
  $script:Truncated = $false
  $script:Coverage  = $null
  $script:NotApplicable = $null
  $script:MaxRows   = [int]$def.maxRows
  $script:Budget    = [int]$def.budgetMs
  $script:KeyTimeHits   = 0
  $script:KeyTimeMisses = 0
  $script:Watch     = [Diagnostics.Stopwatch]::StartNew()

  $status = 'skipped'; $why = 'selftest'
  if ($Mode -ne 'selftest') {
    # Anything a body writes by accident is dropped here, so it can never reach stdout.
    try { $null = & $body } catch { Set-Fail (Get-FailText $_ '') }
    if ($script:KeyTimeMisses -gt 0 -and $script:KeyTimeHits -eq 0) {
      Set-Fail $KeyTimeWhy
    }
    $why = $null
    if ($script:Fails.Count -gt 0) {
      $why = (@($script:Fails.ToArray()) | Select-Object -First 3) -join '; '
      if ($script:Fails.Count -gt 3) { $why = $why + '; and ' + ($script:Fails.Count - 3) + ' more' }
    }
    if ($script:TimedOut) {
      $status = 'timedOut'
      $t = 'budget: stopped after ' + [int]($script:Watch.ElapsedMilliseconds / 1000) + ' s (the budget is ' + [int]($script:Budget / 1000) + ' s); what was read before that is listed'
      if ($why) { $why = $t + '; ' + $why } else { $why = $t }
    } elseif ($why) {
      $status = 'failed'
    } elseif ($script:NotApplicable -and $script:Rows.Count -eq 0) {
      # Only a check the contract says can be absent may excuse itself this way.
      if ($def.notApplicable) { $status = 'skipped'; $why = 'not-applicable: ' + $script:NotApplicable }
      else { $status = 'failed'; $why = 'error: this check said it does not apply to this version of Windows, which it always should' }
    } elseif ($script:Rows.Count -eq 0) {
      if ($def.canBeEmpty) { $status = 'empty' }
      else { $status = 'failed'; $why = 'canary-failed: nothing was found, and this list is never empty on a working PC' }
    } else {
      $status = 'ok'
    }
  }
  $rows = @()
  if ($status -ne 'skipped') { $rows = @($script:Rows.ToArray()) }
  $cover = $script:Coverage
  if ($status -eq 'skipped') { $cover = $null }
  if ($why -and $why.Length -gt 1900) { $why = $why.Substring(0, 1900) }
  $r = [ordered]@{
    id = "$($def.id)"; status = $status; rows = $rows; coverageFrom = $cover
    ms = [long]$script:Watch.ElapsedMilliseconds; error = $why
  }
  if ($script:Truncated -and $rows.Count -gt 0) { $r.truncated = $true }
  if ($script:NotesById.ContainsKey("$($def.id)")) { $r.notes = @($script:NotesById["$($def.id)"].ToArray()) }
  [void]$script:Checks.Add($r)
}

# ---------- Header ----------
# The chosen account: its folder as Windows records it (ProfileList), whether
# that folder is there, and whether its part of the registry is loaded (it is
# only while the account is signed in; it is never loaded by this script).
$ProfilePath = $ProfileGiven
try {
  $pk = Open-Key ('HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $Sid)
  if ($pk) {
    $pp = Get-ValText $pk 'ProfileImagePath'
    Close-Key $pk
    if ($pp) {
      $pp = (Expand-Vars $pp $false).TrimEnd('\')
      if ($pp -match '^[A-Za-z]:\\' -and -not $script:VarsLeft) { $ProfilePath = $pp }
    }
  }
} catch { }
$ProfileExists = $false
try { $ProfileExists = [bool](Test-Path -LiteralPath $ProfilePath) } catch { $ProfileExists = $false }
# Canary for the account's hive: every signed-in account has this key.
$HiveLoaded = $false
try { $HiveLoaded = [bool](Test-Path -LiteralPath ('Registry::HKEY_USERS\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer')) } catch { $HiveLoaded = $false }
$HiveWhy    = 'hive-not-loaded: the chosen account is not signed in, so its part of the registry could not be read (it is not loaded by this scan)'
$ProfileWhy = 'profile-missing: the folder of the chosen account was not found'

$script:ProfileVars['userprofile']  = $ProfilePath
$script:ProfileVars['appdata']      = $ProfilePath + '\AppData\Roaming'
$script:ProfileVars['localappdata'] = $ProfilePath + '\AppData\Local'
$script:ProfileVars['temp']         = $ProfilePath + '\AppData\Local\Temp'
$script:ProfileVars['tmp']          = $ProfilePath + '\AppData\Local\Temp'
$script:ProfileVars['homedrive']    = $ProfilePath.Substring(0, 2)
$script:ProfileVars['homepath']     = $ProfilePath.Substring(2)

function New-Output {
  $osArch = "$env:PROCESSOR_ARCHITEW6432"; if (-not $osArch) { $osArch = "$env:PROCESSOR_ARCHITECTURE" }
  $build = $null
  try {
    $k = Open-Key 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $b = Get-ValText $k 'CurrentBuildNumber'
    Close-Key $k
    if ($b -match '^[0-9]{1,9}$') { $build = [int]$b }
  } catch { $build = $null }
  $boot = $null
  try { $boot = Utc ((Get-CimInstance -ClassName Win32_OperatingSystem -Property LastBootUpTime -OperationTimeoutSec $CimTimeoutSec).LastBootUpTime) } catch { $boot = $null }
  $offset = $null
  try { $offset = [int][TimeZoneInfo]::Local.GetUtcOffset((Get-Date)).TotalMinutes } catch { $offset = $null }
  $ptr = $null
  try { $ptr = [int][IntPtr]::Size } catch { $ptr = $null }

  $o = [ordered]@{}
  $o.schema           = 1
  $o.collector        = $CollectorId
  $o.collectorVersion = $CollectorVersion
  $o.generatedAtUtc   = Utc ([DateTime]::UtcNow)
  $o.input = [ordered]@{
    sinceUtc      = Utc $Since
    profileSid    = $Sid
    mode          = $Mode
    toolNameGiven = [bool]($ToolName.Length -gt 0)
  }
  $o.host = [ordered]@{
    computerName     = Str $env:COMPUTERNAME
    isAdmin          = [bool](Test-TmIsAdmin)
    languageMode     = $LangMode
    psVersion        = Str "$($PSVersionTable.PSVersion)"
    processArch      = Str $env:PROCESSOR_ARCHITECTURE
    osArch           = Str $osArch
    pointerSize      = $ptr
    osBuild          = $build
    lastBootUtc      = $boot
    utcOffsetMinutes = $offset
  }
  $o.profile = [ordered]@{ sid = $Sid; path = $ProfilePath; pathExists = $ProfileExists; hiveLoaded = $HiveLoaded }
  return $o
}
# ==== shared-end ====

$out = New-Output
$Inv = [Globalization.CultureInfo]::InvariantCulture
$SinceXml = $Since.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", $Inv)

# ---------- Native seams of this collector ----------
# Two more places that need something no cmdlet gives. The stub harness swaps
# each for a fake (by alias), so their bodies are parse-checked only until
# they run on a real Windows PC. Both only read.

# The sub-folders of one folder, and the files in it whose names fit one of
# the patterns. The patterns are given to Windows itself, so a folder holding
# a hundred thousand cache files costs no more than an empty one. Throws when
# the folder cannot be opened.
function Get-TmFolderList { param([string]$dir, [string[]]$patterns, [bool]$wantDirs)
  $di = New-Object System.IO.DirectoryInfo $dir
  $files = New-Object System.Collections.ArrayList
  foreach ($p in $patterns) { foreach ($f in $di.GetFiles($p)) { [void]$files.Add($f) } }
  $dirs = @()
  if ($wantDirs) { $dirs = @($di.GetDirectories()) }
  return @{ files = @($files.ToArray()); dirs = $dirs }
}

# The bytes of a file, opened for reading only and without stopping Windows
# from writing to it. A file longer than $maxBytes gives its last $maxBytes
# (from an even position, so two-byte text stays in step) and cut = true.
function Read-TmFileBytes { param([string]$path, [int]$maxBytes)
  $fs = $null
  try {
    $fs = New-Object System.IO.FileStream($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]'ReadWrite, Delete'))
    $cut = $false
    $len = [long]$fs.Length
    if ($len -gt $maxBytes) {
      $cut = $true
      $from = $len - $maxBytes
      if (($from % 2) -ne 0) { $from++ }
      [void]$fs.Seek($from, [IO.SeekOrigin]::Begin)
      $len = $len - $from
    }
    $buf = New-Object byte[] ([int]$len)
    $got = 0
    while ($got -lt $buf.Length) {
      $n = $fs.Read($buf, $got, $buf.Length - $got)
      if ($n -le 0) { break }
      $got += $n
    }
    if ($got -lt $buf.Length) {
      $short = New-Object byte[] $got
      [Array]::Copy($buf, $short, $got)
      $buf = $short
    }
    return @{ bytes = $buf; cut = $cut }
  } finally { if ($fs) { $fs.Dispose() } }
}

# ---------- Small helpers of this collector ----------
# Mark of the Web: where a downloaded file came from. Only NTFS keeps it.
# Most files have none: the read then fails with "not found", and the answer
# is null. Any OTHER failure (a file system with no streams, access refused)
# is not "no mark": it is counted, and the check says so in a note.
$script:ZoneUnread = 0
function Get-ZoneText { param([string]$path)
  try {
    $t = Get-Content -LiteralPath $path -Stream 'Zone.Identifier' -Raw -ErrorAction Stop
    if ($null -eq $t) { return $null }
    return (Str (Cut "$t" 1024))
  } catch {
    $ex = Get-ErrorCause $_
    $notFound = ($ex -is [System.IO.FileNotFoundException]) -or ($ex -is [System.Management.Automation.ItemNotFoundException]) -or ("$($_.FullyQualifiedErrorId)" -like '*NotFound*')
    if (-not $notFound) { $script:ZoneUnread++ }
    return $null
  }
}

# Events from one log that fit an XPath question, newest first. "None found"
# is an empty list; any other trouble is thrown to the caller.
function Get-Events { param([string]$log, [string]$xpath, [int]$max)
  try { return @(Get-WinEvent -LogName $log -FilterXPath $xpath -MaxEvents $max) }
  catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
  return @()
}

# A registry number that Windows stores unsigned (a DWORD) but .NET hands
# back signed.
function Get-ValUnsigned { param($key, [string]$name)
  $v = Get-ValNumber $key $name
  if ($null -eq $v) { return $null }
  if ($v -lt 0) { $v = $v + 4294967296 }
  return [long]$v
}

# Text from bytes. A byte-order mark decides; without one, text with a zero in
# every second byte is two-byte (UTF-16) text and anything else is read as
# Western single-byte text (Windows-1252).
function ConvertFrom-TmBytes { param([byte[]]$b)
  if ($null -eq $b -or $b.Length -eq 0) { return '' }
  if ($b.Length -ge 2 -and $b[0] -eq 0xFF -and $b[1] -eq 0xFE) { return [Text.Encoding]::Unicode.GetString($b, 2, $b.Length - 2) }
  if ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) { return [Text.Encoding]::UTF8.GetString($b, 3, $b.Length - 3) }
  $n = [Math]::Min($b.Length, 400)
  $zeros = 0
  for ($i = 1; $i -lt $n; $i += 2) { if ($b[$i] -eq 0) { $zeros++ } }
  if ($n -ge 8 -and ($zeros * 4) -ge $n) { return [Text.Encoding]::Unicode.GetString($b) }
  try { return [Text.Encoding]::GetEncoding(1252).GetString($b) } catch { return [Text.Encoding]::GetEncoding(28591).GetString($b) }
}

# "2026-12-10 14:02:11.123" (UTC, as the PCA files write it) to a date, or null.
function ConvertTo-PcaTime { param([string]$s)
  $d = [DateTime]::MinValue
  $styles = [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal'
  $formats = [string[]]@('yyyy-MM-dd HH:mm:ss.fff', 'yyyy-MM-dd HH:mm:ss')
  if ([DateTime]::TryParseExact($s.Trim(), $formats, $Inv, $styles, [ref]$d)) { return $d }
  return $null
}

# ==== The top-level "context" object ====
# The contract's header has no place for what follows, and the main process
# needs it to avoid false alarms, so it is printed as one extra top-level
# object. It is part of the contract: schema.js validateCollectorOutput takes
# it from this collector only and checks it with validateContext; a context
# that does not fit is dropped by the main process, never trusted. Shape:
#
#   context.status   'ok', 'failed' (one part or more could not be read; each
#                    part says which) or 'skipped' (selftest)
#   context.error    null, or why
#   context.ms       time taken
#   context.ownFootprint   this scan's own traces, so they can be left out:
#       powershellPid, powershellPath, powershellStartUtc   this PowerShell
#       parentPid, parentPath, parentStartUtc               the program that started it (the app)
#       scriptPath                                          this file
#   context.arch     machineArch (the PC's own processor type, from the
#                    registry: an emulated program on an ARM64 PC is told
#                    AMD64), is64BitProcess, is64BitOs
#   context.clock    timeZoneId, daylightTime, utcOffsetMinutesAtSince,
#                    newestSystemEventUtc, changes { status, error, count,
#                    jumps, rows [{ utc, deltaSeconds, reason }], truncated },
#                    looksReliable (true, false, or null when it could not be
#                    told), reasons (why not)
#   context.windowsUpdates  status, error, osInstalledUtc (when this version
#                    of Windows was installed or upgraded to), rows [{ id,
#                    title, utc, source }], truncated. A Windows update
#                    re-creates files and rewrites registry keys, so "new
#                    since the chosen date" cannot be trusted across one.
#   context.driverInstalls  status, error, count, rows [{ name, imagePath,
#                    utc }], truncated. Drivers installed since the chosen
#                    date (event 7045). Filled in by newprog.services, whose
#                    rows are services only.
# Each part's status is 'ok' (rows), 'empty' (looked properly, nothing),
# 'failed' or 'skipped', with the same meaning as a check's.
$ClockJumpSeconds = 300                                              # a change of the clock by this much or more is a jump
$ToolBuiltUtc = New-Object DateTime 2026, 12, 1, 0, 0, 0, ([DateTimeKind]::Utc)   # a clock earlier than this is wrong
$ContextUpdatesMax = 200
$ContextJumpsMax   = 20
$ContextDriversMax = 50

$script:DriverInstalls = [ordered]@{ status = 'skipped'; error = 'selftest'; count = 0; rows = (New-Object System.Collections.ArrayList); truncated = $false }

function New-Context {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $fails = New-Object System.Collections.ArrayList
  $c = [ordered]@{ status = 'ok'; error = $null; ms = 0 }

  # --- this scan's own footprint ---
  $own = [ordered]@{ powershellPid = [int]$PID; powershellPath = $null; powershellStartUtc = $null; parentPid = $null; parentPath = $null; parentStartUtc = $null; scriptPath = (Str $PSCommandPath) }
  try {
    $me = Get-Process -Id $PID
    $own.powershellPath = Str $me.Path
    $own.powershellStartUtc = Utc $me.StartTime
  } catch { [void]$fails.Add('this PowerShell process') }
  try {
    $mine = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + [int]$PID) -Property ProcessId, ParentProcessId -OperationTimeoutSec $CimTimeoutSec
    $pp = $null
    if ($mine) { $pp = @($mine)[0].ParentProcessId }
    if ($null -ne $pp -and [int]$pp -gt 0) {
      $own.parentPid = [int]$pp
      $parent = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + [int]$pp) -Property ProcessId, ExecutablePath, CreationDate -OperationTimeoutSec $CimTimeoutSec
      if ($parent) {
        $p0 = @($parent)[0]
        $started = Utc $p0.CreationDate
        # A parent that started after its child is another program that was
        # given the same number once the real parent had gone.
        if ($started -and $own.powershellStartUtc -and $started -gt $own.powershellStartUtc) { $own.parentPid = $null }
        else { $own.parentPath = Str $p0.ExecutablePath; $own.parentStartUtc = $started }
      }
    }
  } catch { [void]$fails.Add('the program that started this scan') }
  $c.ownFootprint = $own

  # --- processor type (CR-14) ---
  $arch = [ordered]@{ machineArch = $null; is64BitProcess = $null; is64BitOs = $null }
  try {
    $k = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
    $arch.machineArch = Get-ValText $k 'PROCESSOR_ARCHITECTURE'
    Close-Key $k
  } catch { }
  try { $arch.is64BitProcess = [bool][Environment]::Is64BitProcess; $arch.is64BitOs = [bool][Environment]::Is64BitOperatingSystem } catch { }
  $c.arch = $arch

  # --- the clock ---
  $clock = [ordered]@{
    timeZoneId = $null; daylightTime = $null; utcOffsetMinutesAtSince = $null; newestSystemEventUtc = $null
    changes = [ordered]@{ status = 'ok'; error = $null; count = 0; jumps = 0; rows = @(); truncated = $false }
    looksReliable = $null; reasons = @()
  }
  try {
    $tz = [TimeZoneInfo]::Local
    $clock.timeZoneId = Str $tz.Id
    $clock.daylightTime = [bool]$tz.IsDaylightSavingTime([DateTime]::Now)
    $clock.utcOffsetMinutesAtSince = [int]$tz.GetUtcOffset($Since).TotalMinutes
  } catch { [void]$fails.Add('the time zone') }
  $reasons = New-Object System.Collections.ArrayList
  $clockKnown = $true
  $now = [DateTime]::UtcNow
  if ($now -lt $ToolBuiltUtc) { [void]$reasons.Add('clock-before-tool-build') }
  try {
    $newest = @(Get-Events 'System' '*' 1)
    if ($newest.Count -gt 0) {
      $t = ([DateTime]$newest[0].TimeCreated).ToUniversalTime()
      $clock.newestSystemEventUtc = Utc $t
      if ($t -gt $now.AddMinutes(10)) { [void]$reasons.Add('records-dated-in-the-future') }
    } else { $clockKnown = $false }
  } catch { $clockKnown = $false; [void]$fails.Add('the newest event in the System log') }
  if ($watch.ElapsedMilliseconds -lt $ContextMaxMs) {
    try {
      # Kernel-General event 1: the clock was changed. Its own fields are the
      # new time, the old time and (on current Windows) a reason number.
      # Reason 2 is Windows setting itself by the hardware clock on waking.
      $evs = @(Get-Events 'System' ("*[System[Provider[@Name='Microsoft-Windows-Kernel-General'] and (EventID=1) and TimeCreated[@SystemTime>='" + $SinceXml + "']]]") $EventMax)
      $jumps = New-Object System.Collections.ArrayList
      $jumpCount = 0
      foreach ($ev in $evs) {
        $p = @($ev.Properties)
        if ($p.Count -lt 2 -or -not ($p[0].Value -is [DateTime]) -or -not ($p[1].Value -is [DateTime])) { continue }
        $delta = [Math]::Round(([DateTime]$p[0].Value - [DateTime]$p[1].Value).TotalSeconds)
        if ([Math]::Abs($delta) -lt $ClockJumpSeconds) { continue }
        $reason = $null
        if ($p.Count -ge 3 -and $null -ne $p[2].Value -and "$($p[2].Value)" -match '^[0-9]{1,9}$') { $reason = [int]"$($p[2].Value)" }
        if ($reason -eq 2) { continue }
        $jumpCount++
        if ($jumps.Count -lt $ContextJumpsMax) { [void]$jumps.Add([ordered]@{ utc = (Utc $ev.TimeCreated); deltaSeconds = [long]$delta; reason = $reason }) }
      }
      $clock.changes.count = $evs.Count
      $clock.changes.jumps = $jumpCount
      $clock.changes.rows = @($jumps.ToArray())
      $clock.changes.truncated = [bool]($jumpCount -gt $jumps.Count -or $evs.Count -ge $EventMax)
      if ($evs.Count -eq 0) { $clock.changes.status = 'empty' }
      if ($jumpCount -gt 0) { [void]$reasons.Add('clock-jumped') }
    } catch {
      $clockKnown = $false
      $clock.changes.status = 'failed'; $clock.changes.error = (Get-FailText $_ 'clock-change events')
      [void]$fails.Add('clock-change events')
    }
  } else {
    $clockKnown = $false
    $clock.changes.status = 'skipped'; $clock.changes.error = 'budget'
    [void]$fails.Add('clock-change events (out of time)')
  }
  $clock.reasons = @($reasons.ToArray())
  if ($reasons.Count -gt 0) { $clock.looksReliable = $false } elseif ($clockKnown) { $clock.looksReliable = $true }
  $c.clock = $clock

  # --- Windows updates installed since the chosen date ---
  $upd = [ordered]@{ status = 'ok'; error = $null; osInstalledUtc = $null; rows = @(); truncated = $false }
  $updFails = New-Object System.Collections.ArrayList
  $updRows = New-Object System.Collections.ArrayList
  try {
    $k = Open-Key 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $secs = Get-ValUnsigned $k 'InstallDate'
    Close-Key $k
    if ($null -ne $secs -and $secs -gt 0) { $upd.osInstalledUtc = Utc ((New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)).AddSeconds([double]$secs)) }
  } catch { [void]$updFails.Add('when Windows was installed') }
  if ($watch.ElapsedMilliseconds -lt $ContextMaxMs) {
    try {
      # Windows Update's own "installed" event (19). Its first field is the
      # update's title, which carries the KB number whatever the language.
      $evs = @(Get-Events 'System' ("*[System[Provider[@Name='Microsoft-Windows-WindowsUpdateClient'] and (EventID=19) and TimeCreated[@SystemTime>='" + $SinceXml + "']]]") $EventMax)
      foreach ($ev in $evs) {
        $p = @($ev.Properties)
        $title = $null
        if ($p.Count -ge 1) { $title = Str $p[0].Value }
        $id = $null
        if ($title -and $title -match '(KB[0-9]{6,8})') { $id = $Matches[1] }
        if ($title) { $title = Cut $title 200 }
        [void]$updRows.Add(@{ when = ([DateTime]$ev.TimeCreated).ToUniversalTime(); row = [ordered]@{ id = $id; title = $title; utc = (Utc $ev.TimeCreated); source = 'update-event' } })
      }
    } catch { [void]$updFails.Add((Get-FailText $_ 'update events in the System log')) }
  } else { [void]$updFails.Add('budget: update events were not read') }
  if ($watch.ElapsedMilliseconds -lt $ContextMaxMs) {
    try {
      # Windows' own servicing records: one key per update package, with the
      # time it was installed as a two-part number.
      $root = Open-Key 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\Packages'
      if ($root) {
        foreach ($name in @($root.GetSubKeyNames())) {
          if ($watch.ElapsedMilliseconds -ge $ContextMaxMs) { [void]$updFails.Add('budget: not every servicing record was read'); break }
          if (-not "$name".StartsWith('Package_for_', [StringComparison]::OrdinalIgnoreCase)) { continue }
          $k = $root.OpenSubKey($name)
          if (-not $k) { continue }
          $hi = Get-ValUnsigned $k 'InstallTimeHigh'
          $lo = Get-ValUnsigned $k 'InstallTimeLow'
          Close-Key $k
          if ($null -eq $hi -or $null -eq $lo -or $hi -le 0) { continue }
          $when = $null
          try { $when = [DateTime]::FromFileTimeUtc(($hi * 4294967296) + $lo) } catch { $when = $null }
          if ($null -eq $when -or $when -lt $Since) { continue }
          $id = $null
          if ("$name" -match '(KB[0-9]{6,8})') { $id = $Matches[1] }
          [void]$updRows.Add(@{ when = $when; row = [ordered]@{ id = $id; title = (Cut "$name" 200); utc = (Utc $when); source = 'servicing-package' } })
        }
        Close-Key $root
      } else { [void]$updFails.Add('canary-failed: the servicing records were not found in the registry') }
    } catch { [void]$updFails.Add((Get-FailText $_ 'servicing records in the registry')) }
  } else { [void]$updFails.Add('budget: servicing records were not read') }
  $sorted = @($updRows.ToArray() | Sort-Object -Property @{ Expression = { $_.when }; Descending = $true })
  if ($sorted.Count -gt $ContextUpdatesMax) { $upd.truncated = $true; $sorted = @($sorted[0..($ContextUpdatesMax - 1)]) }
  $upd.rows = @($sorted | ForEach-Object { $_.row })
  if ($updFails.Count -gt 0) { $upd.status = 'failed'; $upd.error = (@($updFails.ToArray()) -join '; '); [void]$fails.Add('Windows updates') }
  elseif ($upd.rows.Count -eq 0) { $upd.status = 'empty' }
  $c.windowsUpdates = $upd

  # Filled in when newprog.services has run.
  $c.driverInstalls = $null

  if ($fails.Count -gt 0) { $c.status = 'failed'; $c.error = 'error: could not read: ' + (@($fails.ToArray()) -join ', ') }
  $c.ms = [long]$watch.ElapsedMilliseconds
  return $c
}

$context = $null
if ($Mode -eq 'selftest') { $context = [ordered]@{ status = 'skipped'; error = 'selftest'; ms = 0 } }
else {
  try { $context = New-Context }
  catch { $context = [ordered]@{ status = 'failed'; error = (Get-FailText $_ 'the context of the scan'); ms = 0 } }
}

# ---------- newprog.uninstall ----------
# One row per uninstall key that has a DisplayName and a date on or after the
# chosen date, or no date at all. InstallDate and the key's last-write time
# both move when a program updates, so every date is listed with its source
# and the main process takes the earliest. Entries whose every date is new
# come first, so they are the last to be cut by the row cap.
Invoke-Check $CheckDefs[0] {
  $views = @(
    @{ hive = 'HKLM64'; path = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall' }
    @{ hive = 'HKLM32'; path = 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' }
    @{ hive = 'HKU';    path = ('HKU\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion\Uninstall') }
  )
  # A 32-bit PowerShell on 64-bit Windows is shown the 32-bit list in place of
  # the main one. The app never starts it that way; if it ever happens, say so.
  $wow = [bool]"$env:PROCESSOR_ARCHITEW6432"
  if ($wow) { Set-Fail 'error: PowerShell is running as a 32-bit program on 64-bit Windows, so the main list of installed programs could not be read' }

  $found = New-Object System.Collections.ArrayList
  $seen = @{ main = 0 }
  foreach ($v in $views) {
    if ($v.hive -eq 'HKLM64' -and $wow) { continue }
    if ($v.hive -eq 'HKU' -and -not $HiveLoaded) { Set-Fail $HiveWhy; continue }
    Invoke-Part ('installed programs (' + $v.hive + ')') {
      $root = Open-Key $v.path
      if (-not $root) { return }
      foreach ($name in @($root.GetSubKeyNames())) {
        if (Test-Stop) { break }
        $k = $root.OpenSubKey($name)
        if (-not $k) { continue }
        $display = Get-ValText $k 'DisplayName'
        if (-not $display) { Close-Key $k; continue }
        if ($v.hive -eq 'HKLM64') { $seen.main++ }
        $forProfile = ($v.hive -eq 'HKU')
        $location = Get-ValText $k 'InstallLocation'

        # Each date, and whether it falls on or after the chosen date.
        $dates = New-Object System.Collections.ArrayList
        $inWindow = 0; $before = 0
        $day = Get-ValText $k 'InstallDate'
        if ($day -and $day -match '^[0-9]{8}$') {
          # Only the calendar day is known, and it is this PC's own day. It is
          # written as that day at 00:00 UTC (day precision: the judge must
          # not read a time into it), and it counts as "on or after" when the
          # END of that day on this PC's clock is after the chosen moment. If
          # the PC's time zone cannot be read, any day that could overlap in
          # some time zone counts (a day ends at most 12 hours after UTC's).
          try {
            $d = [DateTime]::ParseExact($day, 'yyyyMMdd', $Inv, [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal')
            Add-Date $dates $d 'uninstall-installdate'
            $dayEnd = $d.AddHours(36)
            try {
              $local = [DateTime]::SpecifyKind($d, [DateTimeKind]::Unspecified)
              $dayEnd = $d.AddDays(1) - [TimeZoneInfo]::Local.GetUtcOffset($local)
            } catch { }
            if ($dayEnd -gt $Since) { $inWindow++ } else { $before++ }
          } catch { }
        }
        $when = Get-KeyTime $k
        if ($null -ne $when) {
          Add-Date $dates $when 'reg-key-lastwrite'
          if ($when -ge $Since) { $inWindow++ } else { $before++ }
        }
        if ($location) {
          $folder = (Expand-Vars $location.Trim().Trim('"') $forProfile).TrimEnd('\')
          # $script:VarsLeft, not a search for "%": a folder name may hold one.
          if ($folder -match '^[A-Za-z]:\\' -and -not $script:VarsLeft) {
            $fi = Get-FileItem $folder
            if ($fi -and $fi.PSIsContainer) {
              Add-Date $dates $fi.CreationTimeUtc 'folder-created'
              if ($fi.CreationTimeUtc -ge $Since) { $inWindow++ } else { $before++ }
            } elseif (-not $fi) { $null = Test-FileUnread }
          }
        }
        # Kept: any date on or after the chosen date, or no date at all.
        if ($inWindow -eq 0 -and $dates.Count -gt 0) { Close-Key $k; continue }
        $rank = 1
        if ($dates.Count -eq 0) { $rank = 2 } elseif ($before -eq 0) { $rank = 0 }
        $sortTime = [DateTime]::MinValue
        if ($null -ne $when) { $sortTime = $when }

        [void]$found.Add(@{ rank = $rank; when = $sortTime; row = [ordered]@{
          hive            = $v.hive
          keyName         = "$name"
          displayName     = $display
          publisher       = Get-ValText $k 'Publisher'
          displayVersion  = Get-ValText $k 'DisplayVersion'
          installLocation = $location
          uninstallString = Get-ValText $k 'UninstallString'
          systemComponent = [bool]((Get-ValNumber $k 'SystemComponent') -eq 1)
          dates           = @($dates.ToArray())
        } })
        Close-Key $k
      }
      Close-Key $root
    }
  }
  foreach ($f in @($found.ToArray() | Sort-Object -Property @{ Expression = { $_.rank } }, @{ Expression = { $_.when }; Descending = $true })) {
    Add-Row $f.row
    if ($script:Truncated) { break }
  }
  # Canary: every PC has installed programs in the main list. Without this an
  # unreadable list would read as "nothing new".
  if (-not $wow -and $seen.main -eq 0 -and -not $script:TimedOut) {
    Set-Fail 'canary-failed: the main list of installed programs came back with nothing in it, and it is never empty on a working PC'
  }
}

# ---------- newprog.services ----------
# Two sources, because neither is enough alone:
#  1. System event 7045 ("a service was installed"), read from the event's
#     own fields: [0] the service's name, [1] its program, [4] its account.
#     Fields [2] and [3] are translated text and are not used. The System log
#     only reaches back so far: coverageFrom says how far.
#  2. The Services key, for when the log no longer reaches back: a service
#     whose key was written on or after the chosen date AND whose program was
#     created since then or has gone. The key time alone is not used: Windows
#     rewrites many service keys at every start and every update.
# Rows are Win32 services only. A DRIVER installed since the chosen date is
# counted in context.driverInstalls (the row has no way to say "driver").
function Add-DriverInstall { param([string]$name, [string]$image, $times)
  $di = $script:DriverInstalls
  $di.count = [int]$di.count + 1
  if ($di.rows.Count -ge $ContextDriversMax) { $di.truncated = $true; return }
  $first = @($times | Sort-Object)[0]
  [void]$di.rows.Add([ordered]@{ name = $name; imagePath = (Str $image); utc = (Utc $first) })
}
Invoke-Check $CheckDefs[1] {
  $di = $script:DriverInstalls
  $di.status = 'ok'; $di.error = $null

  # How far back the System log reaches.
  $logEmpty = @{ yes = $false }
  Invoke-Part 'the System log' {
    $first = @()
    try { $first = @(Get-WinEvent -LogName 'System' -Oldest -MaxEvents 1) }
    catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
    if ($first.Count -gt 0) { $script:Coverage = Utc $first[0].TimeCreated }
    else {
      Set-Fail 'source-off: the System log has nothing in it, so it cannot show which services were installed'
      $logEmpty.yes = $true
    }
  }

  $installed = @{}   # name in lower case -> @{ name; image; account; times }
  $eventsRead = @{ ok = $false; cut = $false }
  Invoke-Part 'service-installed events in the System log' {
    $evs = @(Get-Events 'System' ("*[System[Provider[@Name='Service Control Manager'] and (EventID=7045) and TimeCreated[@SystemTime>='" + $SinceXml + "']]]") $EventMax)
    $eventsRead.ok = $true
    if ($evs.Count -ge $EventMax) { $eventsRead.cut = $true }
    if ($evs.Count -ge $EventMax) { Set-Fail ('error: there are more than ' + $EventMax + ' service-installed events since the chosen date; only the newest ' + $EventMax + ' were read') }
    foreach ($ev in $evs) {
      $p = @($ev.Properties)
      if ($p.Count -lt 2) { continue }
      $n = "$($p[0].Value)"
      if (-not $n) { continue }
      $key = $n.ToLowerInvariant()
      if (-not $installed.ContainsKey($key)) {
        # Events come newest first, so these are from the latest install.
        $acct = $null
        if ($p.Count -ge 5) { $acct = Str $p[4].Value }
        $installed[$key] = @{ name = $n; image = (Str $p[1].Value); account = $acct; times = (New-Object System.Collections.ArrayList) }
      }
      [void]$installed[$key].times.Add(([DateTime]$ev.TimeCreated).ToUniversalTime())
    }
  }
  if (-not $eventsRead.ok) { $di.status = 'failed'; $di.error = 'error: the service-installed events could not be read' }
  elseif ($logEmpty.yes) { $di.status = 'failed'; $di.error = 'source-off: the System log has nothing in it' }
  elseif ($eventsRead.cut) { $di.status = 'failed'; $di.error = 'error: only the newest ' + $EventMax + ' service-installed events were read' }

  # Whether each service is running. Windows may not say (a broken WMI is
  # common on a sick PC); the row then has state null and the check carries on.
  # The list of services itself comes from the registry and the System log,
  # so it is still whole; the note travels with the result (check.notes).
  $states = @{}
  try {
    foreach ($s in @(Get-CimInstance -ClassName Win32_Service -Property Name, State -OperationTimeoutSec $CimTimeoutSec)) { $states["$($s.Name)".ToLowerInvariant()] = "$($s.State)" }
  } catch { $states = @{} }
  if ($states.Count -eq 0) { Note 'newprog.services' 'Windows would not say which services are running, so no service listed here says whether it is running' }

  $root = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services'
  $names = @()
  if ($root) { $names = @($root.GetSubKeyNames()) }
  if (-not $root -or $names.Count -eq 0) { Set-Fail 'canary-failed: the list of services was not found in the registry' }

  $found = New-Object System.Collections.ArrayList
  $fileSeen = @{}
  # One service as a row, or null when it is not one to list.
  #   $ev   its 7045 record, or null
  #   $k    its registry key, or null when the key has gone
  $build = {
    param([string]$name, $k, $ev)
    $image = $null; $when = $null; $display = $null; $start = $null; $account = $null
    if ($k) {
      $type = Get-ValNumber $k 'Type'
      $image = Get-ValText $k 'ImagePath'
      # 0x10 = its own program, 0x20 = shared (svchost). Anything else is a driver.
      if ($null -eq $type -or ($type -band 0x30) -eq 0) {
        if ($ev) { Add-DriverInstall $name $image $ev.times }
        return $null
      }
      $when = Get-KeyTime $k
      if (-not $ev -and ($null -eq $when -or $when -lt $Since)) { return $null }
      $display = Get-ValText $k 'DisplayName'
      $start = Get-StartMode (Get-ValNumber $k 'Start')
      $account = Get-ValText $k 'ObjectName'
    } else {
      # Installed since the chosen date and already removed. What is known is
      # what the event recorded.
      $image = $ev.image
      $account = $ev.account
      if ($image -and $image.Trim().Trim('"') -match '\.sys$') { Add-DriverInstall $name $image $ev.times; return $null }
    }
    $exe = $null
    if ($k) { $exe = Resolve-ServiceExe $name $image $k } else { $exe = Resolve-Exe $image $false }
    $exists = $null; $fi = $null; $unread = $false
    if ($exe) {
      $ek = PathKey $exe
      if (-not $fileSeen.ContainsKey($ek)) {
        $fileSeen[$ek] = Get-FileItem $exe
        # 'unread' = Windows would not give its details: that is not "gone",
        # and not "old" either.
        if (-not $fileSeen[$ek] -and (Test-FileUnread)) { $fileSeen[$ek] = 'unread' }
      }
      $fi = $fileSeen[$ek]
      if ($fi -is [string]) { $fi = $null; $unread = $true; $exists = Test-There $exe }
      elseif ($fi) { $exists = $true }
      else { $exists = Test-There $exe }
    }
    if (-not $ev) {
      $newFile = [bool]($fi -and $fi.CreationTimeUtc -ge $Since)
      # A file whose age Windows would not give is kept: it may be new.
      if (-not $newFile -and -not $unread -and $exists -ne $false) { return $null }
    }
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $when 'reg-key-lastwrite'
    $sortTime = [DateTime]::MinValue
    if ($null -ne $when) { $sortTime = $when }
    if ($ev) {
      # The first install in the period, and the latest when there were more.
      $sorted = @($ev.times.ToArray() | Sort-Object)
      Add-Date $dates $sorted[0] 'service-7045'
      if ($sorted.Count -gt 1 -and $sorted[$sorted.Count - 1] -ne $sorted[0]) { Add-Date $dates $sorted[$sorted.Count - 1] 'service-7045' }
      $sortTime = $sorted[$sorted.Count - 1]
    }
    if ($fi) { Add-Date $dates $fi.CreationTimeUtc 'file-created' }
    $state = $null
    $s = $states[$name.ToLowerInvariant()]
    if ($s) { if ($s -eq 'Running') { $state = 'running' } elseif ($s -eq 'Stopped') { $state = 'stopped' } else { $state = 'other' } }
    # Event-backed first, then programs outside Windows' own folder.
    $rank = 2
    if ($ev) { $rank = 0 } elseif (-not $exe -or -not (Test-InWindows $exe)) { $rank = 1 }
    return @{ rank = $rank; when = $sortTime; row = [ordered]@{
      name = $name; displayName = $display; state = $state; startMode = $start; account = $account
      imagePath = $image; exePath = $exe; exeExists = $exists; dates = @($dates.ToArray())
    } }
  }

  # The services the events name, whether or not their key is still there.
  $done = @{}
  foreach ($key in @($installed.Keys)) {
    if (Test-Stop) { break }
    $ev = $installed[$key]
    $k = $null
    if ($root) { try { $k = $root.OpenSubKey($ev.name) } catch { Set-Fail (Get-FailText $_ 'one or more service keys'); continue } }
    $r = & $build $ev.name $k $ev
    Close-Key $k
    $done[$key] = 1
    if ($r) { [void]$found.Add($r) }
  }
  # Then every other service whose key changed since the chosen date.
  foreach ($name in $names) {
    if (Test-Stop) { break }
    if ($done.ContainsKey("$name".ToLowerInvariant())) { continue }
    $k = $null
    try { $k = $root.OpenSubKey($name) } catch { Set-Fail (Get-FailText $_ 'one or more service keys'); continue }
    if (-not $k) { continue }
    $r = & $build "$name" $k $null
    Close-Key $k
    if ($r) { [void]$found.Add($r) }
  }
  Close-Key $root

  foreach ($f in @($found.ToArray() | Sort-Object -Property @{ Expression = { $_.rank } }, @{ Expression = { $_.when }; Descending = $true })) {
    Add-Row $f.row
    if ($script:Truncated) { break }
  }
}

# ---------- newprog.files ----------
# Program files CREATED on or after the chosen date (a copied or unzipped
# file gets the time of the copy) in the chosen account's Downloads and
# Desktop (wherever OneDrive has moved them), the top of its profile folder,
# its AppData\Roaming and AppData\Local, the folders every account can write
# to (C:\Users\Public, C:\ProgramData and C:\Windows\Temp, to a shallow
# depth) and the top of the system drive.
# Folders are searched level by level, nearest first, to a set depth.
#
# NOT searched: the Program Files folders, the rest of C:\Windows, other
# accounts' folders, other drives, and anything deeper than the depths set at
# the top of this file. A program put there shows up only through the other
# checks (a service, a start-up entry, an installed-programs entry, a run
# record). The main process says so beside this check's result.
#
# In AppData only .exe and .msi are looked for: it holds tens of thousands of
# folders, and each kind of file is one more question to Windows per folder.
# In the places a person sees (Downloads, Desktop, the top of the profile and
# of the drive) screensaver, .com and batch files are looked for as well.
#
# Not listed: the "app execution aliases" Windows keeps in
# AppData\Local\Microsoft\WindowsApps. They are named .exe but are empty
# links to Store apps, and Windows remakes them when a Store app updates.
#
# For each file found, the Zone.Identifier text (where it was downloaded
# from) is read FIRST, before the version details and the signature. A file
# that is only a OneDrive placeholder is listed by name, size and times
# alone: reading anything inside it would download it.
$FarFilePatterns  = @('*.exe', '*.msi')
$NearFilePatterns = @('*.exe', '*.msi', '*.scr', '*.com', '*.bat', '*.cmd')
Invoke-Check $CheckDefs[2] {
  if (-not $ProfileExists) { Set-Fail $ProfileWhy }

  # Where to look: folder, how deep, and whether it is one of the places a
  # person sees (those are listed first when the row cap is reached).
  $roots = New-Object System.Collections.ArrayList
  if ($ProfileExists) {
    $downloads = $ProfilePath + '\Downloads'
    $desktops = New-Object System.Collections.ArrayList
    [void]$desktops.Add($ProfilePath + '\Desktop')
    if ($HiveLoaded) {
      # OneDrive can move the Desktop, and Downloads can be moved by hand. The
      # registry says where, and the value is expanded with the CHOSEN
      # account's folder, not the administrator's.
      try {
        $sf = Open-Key ('HKU\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders')
        $moved = Get-ValText $sf 'Desktop'
        if ($moved) {
          $moved = (Expand-Vars $moved $true).TrimEnd('\')
          if ($moved -match '^[A-Za-z]:\\' -and -not $script:VarsLeft -and -not $desktops.Contains($moved)) { [void]$desktops.Add($moved) }
        }
        $moved = Get-ValText $sf '{374DE290-123F-4565-9164-39C4925E467B}'
        if ($moved) {
          $moved = (Expand-Vars $moved $true).TrimEnd('\')
          if ($moved -match '^[A-Za-z]:\\' -and -not $script:VarsLeft) { [void]$roots.Add(@{ dir = $moved; depth = $DepthDownloads; near = $true }) }
        }
        Close-Key $sf
      } catch { Set-Fail (Get-FailText $_ 'where the account keeps its Desktop and Downloads') }
    } else {
      # Without the account's registry the moved folders cannot be looked up.
      Set-Fail ($HiveWhy + '; a Desktop or Downloads folder that has been moved may have been missed')
    }
    [void]$roots.Add(@{ dir = $downloads; depth = $DepthDownloads; near = $true })
    # A Desktop that OneDrive has moved, found by its usual place even when
    # the registry could not be read. If the profile folder cannot be listed
    # here, nothing is lost quietly: the same folder is one of the folders
    # searched below, and a folder that cannot be opened there fails the check.
    try {
      foreach ($d in @((Get-TmFolderList $ProfilePath @() $true).dirs)) {
        if ("$($d.Name)" -like 'OneDrive*') {
          $guess = "$($d.FullName)".TrimEnd('\') + '\Desktop'
          if (-not $desktops.Contains($guess)) { [void]$desktops.Add($guess) }
        }
      }
    } catch { }
    foreach ($d in @($desktops.ToArray())) { [void]$roots.Add(@{ dir = $d; depth = $DepthDesktop; near = $true }) }
    [void]$roots.Add(@{ dir = $ProfilePath; depth = 0; near = $true })
  }
  $sysDrive = (EnvOr 'SystemDrive' 'C:').TrimEnd('\') + '\'
  [void]$roots.Add(@{ dir = $sysDrive; depth = 0; near = $true; top = $true })
  # Folders every account can write to, whoever is chosen: a tool dropped
  # there needs no installer and no administrator.
  $public = EnvOr 'PUBLIC' ''
  if ($public) { [void]$roots.Add(@{ dir = $public.TrimEnd('\'); depth = $DepthPublic; near = $true }) }
  [void]$roots.Add(@{ dir = $ProgData; depth = $DepthShared; near = $false })
  [void]$roots.Add(@{ dir = $WinTemp; depth = $DepthShared; near = $false })
  if ($ProfileExists) {
    [void]$roots.Add(@{ dir = ($ProfilePath + '\AppData\Roaming'); depth = $DepthAppData; near = $false })
    [void]$roots.Add(@{ dir = ($ProfilePath + '\AppData\Local'); depth = $DepthAppData; near = $false })
  }

  # The search: level by level across all the folders, so the nearest levels
  # are done first if time runs out.
  $queue = New-Object System.Collections.Queue
  foreach ($r in @($roots.ToArray())) {
    $isTop = [bool]$r.top
    if (-not (Test-There $r.dir)) { continue }
    $queue.Enqueue(@{ dir = $r.dir; level = 0; depth = [int]$r.depth; near = [bool]$r.near; top = $isTop })
  }
  $visited = @{}
  $found = New-Object System.Collections.ArrayList
  $unread = New-Object System.Collections.ArrayList
  $walkCut = $false
  $looked = 0
  while ($queue.Count -gt 0) {
    if ($script:Watch.ElapsedMilliseconds -gt $WalkMaxMs) { $walkCut = $true; break }
    if ($found.Count -ge $WalkMaxFound) { $script:Truncated = $true; break }
    $d = $queue.Dequeue()
    $vk = PathKey $d.dir
    if ($visited.ContainsKey($vk)) { continue }
    $visited[$vk] = 1
    $list = $null
    $patterns = $FarFilePatterns
    if ($d.near) { $patterns = $NearFilePatterns }
    try { $list = Get-TmFolderList $d.dir $patterns ($d.level -lt $d.depth) }
    catch { [void]$unread.Add($d.dir); continue }
    $looked++
    foreach ($f in @($list.files)) {
      $n = "$($f.Name)"
      # Windows' "*.exe" also fits "x.exe1" and "x.exe_old": the ending is checked again.
      $dot = $n.LastIndexOf('.')
      if ($dot -lt 0 -or $patterns -notcontains ('*' + $n.Substring($dot).ToLowerInvariant())) { continue }
      if ($f.CreationTimeUtc -lt $Since) { continue }
      # An empty link (an app execution alias), not a program file.
      $fa = 0; $fl = -1
      try { $fa = [int]$f.Attributes; $fl = [long]$f.Length } catch { $fa = 0; $fl = -1 }
      if (($fa -band 0x400) -and $fl -eq 0) { continue }
      # Listed (and signature-checked) first: a file with the name the customer
      # gave, then the places a person sees, then the rest.
      $rank = 2
      if ($d.near) { $rank = 1 }
      if ($ToolName -and $n.IndexOf($ToolName, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $rank = 0 }
      [void]$found.Add(@{ item = $f; path = "$($f.FullName)"; rank = $rank; when = $f.CreationTimeUtc; top = $d.top })
    }
    foreach ($s in @($list.dirs)) {
      # The old-name shortcuts Windows keeps in every profile ("Application
      # Data", "Local Settings"...) are hidden system links that point back
      # into the profile: following them would search the same folders twice.
      $a = 0
      try { $a = [int]$s.Attributes } catch { $a = 0 }
      if (($a -band 0x400) -and ($a -band 0x2) -and ($a -band 0x4)) { continue }
      $queue.Enqueue(@{ dir = "$($s.FullName)"; level = ($d.level + 1); depth = $d.depth; near = $d.near; top = $false })
    }
  }
  if ($looked -eq 0 -and $unread.Count -eq 0 -and $queue.Count -eq 0 -and -not $walkCut) {
    Set-Fail 'canary-failed: none of the folders to search could be seen'
  }
  if ($unread.Count -gt 0) {
    # Folder names only as far as the profile: the account's name is not repeated.
    $first = "$($unread[0])"
    if (Under $first $ProfilePath) { $first = '(the account folder)' + $first.Substring($ProfilePath.Length) }
    Set-Fail ('access-denied: ' + $unread.Count + ' folders could not be opened, so new program files in them are not listed (the first: ' + (Cut $first 160) + ')')
  }

  # The customer's name for it first, then nearest and newest; then the facts
  # of each, Zone.Identifier first.
  foreach ($c in @($found.ToArray() | Sort-Object -Property @{ Expression = { $_.rank } }, @{ Expression = { $_.when }; Descending = $true })) {
    if ($script:Rows.Count -ge $script:MaxRows) { $script:Truncated = $true; break }
    if ($script:Watch.ElapsedMilliseconds -gt $script:Budget) { $script:TimedOut = $true; break }
    $item = $c.item
    $cloud = Test-CloudOnly $item
    $zone = $null
    if (-not $cloud) { $zone = Get-ZoneText $c.path }
    $facts = Get-FileFacts $item $c.path
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $item.CreationTimeUtc 'file-created'
    Add-Date $dates $item.LastWriteTimeUtc 'file-modified'
    # Why it is listed. A file at the top of the system drive is in none of
    # the contract's groups (only an administrator can put one there), so its
    # list is empty unless its name is the one the customer gave.
    $origins = New-Object System.Collections.ArrayList
    if (-not $c.top) { [void]$origins.Add('user-writable') }
    if ($ToolName -and (Leaf $c.path).IndexOf($ToolName, [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$origins.Add('typed-name') }
    $size = $null
    try { $size = [long]$item.Length } catch { $size = $null }
    $row = [ordered]@{ path = $c.path; origins = @($origins.ToArray()); exists = $true; cloudOnly = [bool]$cloud; sizeBytes = $size }
    foreach ($fk in @($facts.Keys)) { $row[$fk] = $facts[$fk] }
    $row.zoneText = $zone
    $row.dates = @($dates.ToArray())
    Add-Row $row
  }
  if ($walkCut) {
    $script:TimedOut = $true
    Set-Fail ('error: the search of the folders is given ' + [int]($WalkMaxMs / 1000) + ' s of the time and stopped with ' + $queue.Count + ' folders still to look in; the nearest levels were searched first')
  }
  if ($script:SigCut -gt 0) { Note 'newprog.files' ("The signature of $($script:SigCut) program files was not checked, because the limit of $SigMaxFiles files or $([int]($SigMaxMs / 1000)) seconds was reached") }
  if ($script:ZoneUnread -gt 0) { Note 'newprog.files' ("Windows would not say whether $($script:ZoneUnread) files were downloaded from the internet (the drive keeps no such mark, or the read was refused)") }
}

# ---------- newprog.prefetch ----------
# One row per .pf file CREATED on or after the chosen date: about ten seconds
# after the program's first run from that folder. The name is cut by Windows
# at 29 characters, so a long program name must be compared by its start
# (nameCut). coverageFrom is the oldest record of all, whatever its date:
# when that is later than the chosen date, the records do not reach back.
Invoke-Check $CheckDefs[3] {
  $dir = $SysRoot + '\Prefetch'
  # Is Windows keeping these records at all?
  $off = $null
  try {
    $k = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters'
    if ($k) { if ((Get-ValNumber $k 'EnablePrefetcher') -eq 0) { $off = 'source-off: Windows is set not to keep these records (EnablePrefetcher is 0)' }; Close-Key $k }
  } catch { }
  if (-not $off) {
    try {
      $k = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services\SysMain'
      if ($k) { if ((Get-ValNumber $k 'Start') -eq 4) { $off = 'source-off: the SysMain service is switched off, so Windows may not be adding new records' }; Close-Key $k }
    } catch { }
  }

  $files = @()
  if (Test-Path -LiteralPath $dir) { $files = @(Get-ChildItem -LiteralPath $dir -Force | Where-Object { -not $_.PSIsContainer -and "$($_.Name)" -like '*.pf' }) }
  elseif (-not $off) { Set-Fail 'canary-failed: the Prefetch folder was not found' }

  $oldest = $null
  foreach ($f in $files) { if ($null -eq $oldest -or $f.CreationTimeUtc -lt $oldest) { $oldest = $f.CreationTimeUtc } }
  $script:Coverage = Utc $oldest

  foreach ($f in @($files | Where-Object { $_.CreationTimeUtc -ge $Since } | Sort-Object -Property CreationTimeUtc -Descending)) {
    if (Test-Stop) { break }
    $n = "$($f.Name)"
    $base = $n.Substring(0, $n.Length - 3)
    $dash = $base.LastIndexOf('-')
    if ($dash -le 0) { continue }
    $hash = $base.Substring($dash + 1)
    if ($hash -notmatch '^[0-9A-Fa-f]{1,8}$') { continue }
    $exeName = $base.Substring(0, $dash)
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $f.CreationTimeUtc 'prefetch-created'
    Add-Date $dates $f.LastWriteTimeUtc 'prefetch-modified'
    Add-Row ([ordered]@{ pfName = $n; exeName = $exeName; hash = $hash; nameCut = [bool]($exeName.Length -ge 29); dates = @($dates.ToArray()) })
  }

  if ($off) {
    if ($script:Rows.Count -gt 0) { Set-Fail ($off + '; the records already there are listed') } else { Set-Fail $off }
  } elseif ($files.Count -eq 0 -and $script:Fails.Count -eq 0) {
    Set-Fail 'canary-failed: no record was found although Windows is set to keep them (this scan itself runs a program, so there should be at least one)'
  }
}

# ---------- newprog.pca ----------
# Windows 11 (22H2 and later) keeps three text files of programs that were
# opened [review: UNK-10, confirmed on builds 22621 and 22631 only]:
#   PcaAppLaunchDic.txt   "full path|2026-12-10 14:02:11.123" (UTC): the last
#                         time each program was opened from the desktop
#   PcaGeneralDb0/1.txt   time|record type|path|product|company|version|
#                         program ID|message. The message is not taken.
#                         The path here is in lower case, and the account's
#                         name in it is written as %USERNAME%:
#                           c:\users\%username%\downloads\supremo.exe
#                         [review: UNK-10]. It is passed on AS RECORDED: the
#                         record does not say which account, so filling the
#                         name in would be a guess. The main process ties
#                         these rows to a file by FILE NAME, never by folder.
# Only lines dated on or after the chosen date are listed; coverageFrom is
# the oldest time in the files. On an older Windows the files do not exist
# and the check is 'skipped' (not-applicable). On a Windows that should have
# them and does not, or where the service that writes them (PcaSvc) is
# disabled, it is 'failed' (source-off): the record is switched off, and
# "nothing new was opened" would be a guess.
#   [BENCH-OWED: that a disabled PcaSvc stops the files being written; the
#   review also notes a Windows fault where a path with a letter outside the
#   Western set stops new lines being added.]
$PcaFirstBuild = 22621
$PcaTrim = [char[]]@([char]0xFEFF, [char]0, [char]32, [char]9, [char]13)   # byte-order mark, NUL, space, tab, CR
Invoke-Check $CheckDefs[4] {
  $dir = $SysRoot + '\appcompat\pca'
  # Is Windows keeping this record at all? (As newprog.prefetch asks of SysMain.)
  $off = $null
  try {
    $k = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services\PcaSvc'
    if ($k) { if ((Get-ValNumber $k 'Start') -eq 4) { $off = 'source-off: the Windows service that writes this record (PcaSvc) is switched off, so programs opened since it was switched off are not in it' }; Close-Key $k }
  } catch { }
  $defs = @(
    @{ file = 'PcaAppLaunchDic'; kind = 'launch' }
    @{ file = 'PcaGeneralDb0';   kind = 'general' }
    @{ file = 'PcaGeneralDb1';   kind = 'general' }
  )
  $there = New-Object System.Collections.ArrayList
  foreach ($d in $defs) {
    $p = $dir + '\' + $d.file + '.txt'
    if (Test-There $p) { [void]$there.Add(@{ file = $d.file; kind = $d.kind; path = $p }) }
  }
  if ($there.Count -eq 0) {
    $build = $out.host.osBuild
    if ($null -ne $build -and [int]$build -ge $PcaFirstBuild) {
      Set-Fail ('source-off: this Windows (build ' + [int]$build + ') normally keeps this record, but its files are not there')
    } elseif ($null -ne $build) {
      Set-NotApplicable ('this record only exists on Windows 11 22H2 and later (this PC is build ' + [int]$build + ')')
    } else {
      Set-NotApplicable 'the files of this record are not on this PC (it only exists on Windows 11 22H2 and later)'
    }
    return
  }

  $found = New-Object System.Collections.ArrayList
  $stats = @{ lines = 0; bad = 0; oldest = $null }
  foreach ($t in @($there.ToArray())) {
    if (Test-Stop) { break }
    Invoke-Part ('the file ' + $t.file + '.txt') {
      $read = Read-TmFileBytes $t.path $PcaMaxBytes
      $text = ConvertFrom-TmBytes $read.bytes
      $lines = @($text -split "`r?`n")
      # A file read from its middle starts part-way through a line.
      if ($read.cut -and $lines.Count -gt 0) { $lines = @($lines | Select-Object -Skip 1) }
      if ($read.cut) { Note 'newprog.pca' ('One of the files of this record is longer than ' + [int]($PcaMaxBytes / 1048576) + ' MB, so only its newest part was read') }
      foreach ($raw in $lines) {
        $line = "$raw".Trim($PcaTrim)
        if (-not $line) { continue }
        $stats.lines++
        $when = $null; $row = $null
        if ($t.kind -eq 'launch') {
          $bar = $line.LastIndexOf('|')
          if ($bar -gt 0) {
            $when = ConvertTo-PcaTime $line.Substring($bar + 1)
            $path = $line.Substring(0, $bar).Trim()
            if ($null -ne $when -and $path) {
              $row = [ordered]@{ file = $t.file; path = $path; recordType = $null; product = $null; company = $null; fileVersion = $null; programId = $null
                dates = @([ordered]@{ utc = (Utc $when); source = 'pca-last-launch' }) }
            }
          }
        } else {
          $f = @($line.Split([char[]]@('|'), 8))
          if ($f.Count -ge 3) {
            $when = ConvertTo-PcaTime $f[0]
            $path = "$($f[2])".Trim()
            if ($null -ne $when -and $path) {
              $type = $null
              if ("$($f[1])".Trim() -match '^[0-9]{1,4}$') { $type = [int]"$($f[1])".Trim() }
              $more = @($null, $null, $null, $null)
              for ($i = 3; $i -le 6; $i++) { if ($f.Count -gt $i) { $more[$i - 3] = Str "$($f[$i])".Trim() } }
              $row = [ordered]@{ file = $t.file; path = $path; recordType = $type; product = $more[0]; company = $more[1]; fileVersion = $more[2]; programId = $more[3]
                dates = @([ordered]@{ utc = (Utc $when); source = 'pca-record' }) }
            }
          }
        }
        if ($null -eq $row -or -not $row.dates[0].utc) { $stats.bad++; continue }
        if ($null -eq $stats.oldest -or $when -lt $stats.oldest) { $stats.oldest = $when }
        if ($when -ge $Since) { [void]$found.Add(@{ when = $when; row = $row }) }
      }
    }
  }
  $script:Coverage = Utc $stats.oldest
  foreach ($f in @($found.ToArray() | Sort-Object -Property @{ Expression = { $_.when }; Descending = $true })) {
    Add-Row $f.row
    if ($script:Truncated) { break }
  }
  # Lines there, and not one of them understood: the layout is not the one
  # this script knows, so "nothing new" would be a guess.
  if ($stats.lines -gt 0 -and $stats.bad -eq $stats.lines) {
    Set-Fail ('error: the files are there but none of their ' + $stats.lines + ' lines could be read as a record')
  } elseif ($stats.bad -gt 0) {
    Note 'newprog.pca' ("$($stats.bad) of the $($stats.lines) lines in this record could not be understood and were left out")
  }
  # BENCH-OWED: a record that has simply stopped (its newest line is long
  # before the PC was last started) is not flagged here. How soon after a
  # program is opened Windows writes these files is not known, so such a test
  # would be a guess; only the service's own switch is read.
  if ($off) {
    if ($script:Rows.Count -gt 0) { Set-Fail ($off + '; the records already there are listed') } else { Set-Fail $off }
  }
}

# ---------- newprog.firewall ----------
# Inbound firewall rules that name a program outside Windows' own folder and
# outside its Store apps, read straight from the registry (the cmdlets take
# minutes on a PC with many rules). Each rule is one line of text:
#   v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|App=C:\...\x.exe|Name=...|
# A rule proves the program asked to accept connections; a rule whose program
# has gone still names it. Rules carry no date: one is given only when the
# firewall's own log still holds the rule being added. All rules are listed,
# whatever the chosen date.
#   [review: UNK-15. The "Query User" value names made by the "allow this
#   app?" prompt, and the rule-added event numbers 2004 / 2097 / 2071, are
#   not confirmed by a source: check on the bench. The review's list also
#   has 2099 for Windows 10: that one records a rule being CHANGED, not
#   added, so it is left out on purpose; a rule whose only dated trace is a
#   change has no date here.]
$FirewallAddedIds = @(2004, 2097, 2071)
Invoke-Check $CheckDefs[5] {
  $k = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules'
  $ids = @()
  if ($k) { $ids = @($k.GetValueNames()) }
  # Canary: Windows ships hundreds of rules of its own.
  if (-not $k -or $ids.Count -eq 0) { Close-Key $k; Set-Fail 'canary-failed: the list of firewall rules was not found in the registry, and it is never empty on a working PC'; return }

  $storeApps = New-Object System.Collections.ArrayList
  foreach ($n in @('ProgramFiles', 'ProgramW6432')) { $b = EnvOr $n ''; if ($b) { [void]$storeApps.Add($b.TrimEnd('\') + '\WindowsApps') } }

  $found = New-Object System.Collections.ArrayList
  $byId = @{}
  foreach ($id in $ids) {
    if (Test-Stop) { break }
    if (-not "$id") { continue }
    $text = Get-ValText $k "$id"
    if (-not $text) { continue }
    $f = @{}
    foreach ($part in @($text.Split([char[]]@('|')))) {
      $eq = $part.IndexOf('=')
      if ($eq -le 0) { continue }
      $name = $part.Substring(0, $eq).ToLowerInvariant()
      if (-not $f.ContainsKey($name)) { $f[$name] = $part.Substring($eq + 1) }
    }
    if ("$($f['dir'])" -ine 'In') { continue }
    $app = "$($f['app'])".Trim().Trim('"')
    # "System" is Windows' own kernel, not a program file.
    if (-not $app -or $app -ieq 'System') { continue }
    $app = Expand-Vars $app $false
    # $script:VarsLeft, not a search for "%": a folder name may hold one.
    $isPath = [bool]($app -match '^[A-Za-z]:\\' -and -not $script:VarsLeft)
    if ($isPath) {
      if (Test-InWindows $app) { continue }
      $store = $false
      foreach ($s in @($storeApps.ToArray())) { if (Under $app $s) { $store = $true } }
      if ($store) { continue }
    }
    $action = $null
    if ("$($f['action'])" -ieq 'Allow') { $action = 'allow' } elseif ("$($f['action'])" -ieq 'Block') { $action = 'block' }
    $active = $null
    if ("$($f['active'])" -ieq 'TRUE') { $active = $true } elseif ("$($f['active'])" -ieq 'FALSE') { $active = $false }
    $exists = $null
    if ($isPath) { $exists = Test-There $app }
    $query = [bool]("$id".IndexOf('Query User', [StringComparison]::OrdinalIgnoreCase) -ge 0)
    # Most telling first: made by the prompt, the program gone, or a program
    # outside the two Program Files folders.
    $rank = 1
    if ($query -or $exists -eq $false -or -not $isPath) { $rank = 0 }
    else {
      $inProgramFiles = $false
      foreach ($n in @('ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432')) { $b = EnvOr $n ''; if ($b -and (Under $app $b)) { $inProgramFiles = $true } }
      if (-not $inProgramFiles) { $rank = 0 }
    }
    $dates = New-Object System.Collections.ArrayList
    $row = [ordered]@{
      ruleId = "$id"; name = (Str $f['name']); action = $action; direction = 'in'; active = $active
      appPath = $app; appExists = $exists; queryUser = $query; dates = $dates
    }
    $byId["$id".ToLowerInvariant()] = $row
    [void]$found.Add(@{ rank = $rank; order = $found.Count; row = $row })
  }
  Close-Key $k

  # When each rule was added, where the firewall's own log still says. The
  # rule's id is looked for among each event's first fields, so the layout of
  # the event does not have to be known. Trouble here costs the dates only.
  if ($found.Count -gt 0 -and -not (Test-Stop)) {
    try {
      $q = @($FirewallAddedIds | ForEach-Object { 'EventID=' + $_ }) -join ' or '
      $evs = @(Get-Events 'Microsoft-Windows-Windows Firewall With Advanced Security/Firewall' ('*[System[(' + $q + ')]]') $EventMax)
      $firstSeen = @{}
      foreach ($ev in $evs) {
        $p = @($ev.Properties)
        for ($i = 0; $i -lt $p.Count -and $i -lt 4; $i++) {
          $v = "$($p[$i].Value)".ToLowerInvariant()
          if ($v -and $byId.ContainsKey($v)) {
            $t = ([DateTime]$ev.TimeCreated).ToUniversalTime()
            if (-not $firstSeen.ContainsKey($v) -or $t -lt $firstSeen[$v]) { $firstSeen[$v] = $t }
            break
          }
        }
      }
      foreach ($v in @($firstSeen.Keys)) { Add-Date $byId[$v].dates $firstSeen[$v] 'event-time' }
    } catch { Note 'newprog.firewall' 'The firewall''s own log could not be read, so no rule here says when it was added' }
  }

  foreach ($f in @($found.ToArray() | Sort-Object -Property @{ Expression = { $_.rank } }, @{ Expression = { $_.order } })) {
    $f.row.dates = @($f.row.dates.ToArray())
    Add-Row $f.row
    if ($script:Truncated) { break }
  }
}

# ---------- Output ----------
if ($context -and $context.Contains('driverInstalls')) {
  $di = $script:DriverInstalls
  $state = "$($di.status)"
  if ($state -eq 'ok' -and [int]$di.count -eq 0) { $state = 'empty' }
  $context.driverInstalls = [ordered]@{ status = $state; error = $di.error; count = [int]$di.count; rows = @($di.rows.ToArray()); truncated = [bool]$di.truncated }
}
$out.checks = @($script:Checks.ToArray())
$out.context = $context
$out | ConvertTo-Json -Depth 8 -Compress
