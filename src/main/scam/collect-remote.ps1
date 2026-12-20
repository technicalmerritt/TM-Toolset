# TM Toolset - Scam recovery: remote-tool collector (collect-remote.ps1)
# READ-ONLY. It changes nothing on the PC and writes nothing but one JSON
# object on stdout. It gathers everything the list of remote-control programs
# is later matched against, for the PC and for ONE chosen Windows account:
#
#   remote.uninstall  installed programs (64-bit, 32-bit and the account's own list)
#   remote.services   every Windows service, with when it was installed
#   remote.autoruns   Run keys, Startup folders and scheduled tasks
#   remote.files      details of the program files those point at, of programs
#                     running now, and of programs in the account's Downloads,
#                     Desktop and Temp folders
#   remote.prefetch   Windows' record of programs that have been run
#   remote.toollogs   the logs and settings remote-control programs keep
#   remote.syncro     which Syncro account an agent on this PC reports to
#
# It gathers FACTS only. Nothing is matched against the tool list and nothing
# is judged here; that is done in the main process. The only program names in
# this file are the path patterns needed to find the tools' own logs. The
# contract for every field is src/main/scam/schema.js.
#
# The chosen date (sinceUtc) is read and echoed but filters nothing here: the
# contract has these checks return everything and leaves the dating to the
# main process. What the customer typed as the program's name (toolName) is
# used once, as a literal "contains" test on file and folder names.
#
# Tested so far in a Linux container only: parsed, and run under PowerShell 7
# against the stubs in test/scam/ps. Nothing has run on Windows yet.

$CollectorId      = 'remote'
$CollectorVersion = '0.1.0'

# The checks this script owns, in the order they run. The numbers repeat
# schema.js (CHECKS); test/scam/ps/collectors.js compares them.
$CheckDefs = @(
  @{ id = 'remote.uninstall'; budgetMs = 15000; maxRows = 1500; canBeEmpty = $false }
  @{ id = 'remote.services';  budgetMs = 20000; maxRows = 800;  canBeEmpty = $false }
  @{ id = 'remote.autoruns';  budgetMs = 30000; maxRows = 600;  canBeEmpty = $true }
  @{ id = 'remote.files';     budgetMs = 90000; maxRows = 400;  canBeEmpty = $true }
  @{ id = 'remote.prefetch';  budgetMs = 10000; maxRows = 1100; canBeEmpty = $false }
  @{ id = 'remote.toollogs';  budgetMs = 20000; maxRows = 200;  canBeEmpty = $true }
  @{ id = 'remote.syncro';    budgetMs = 5000;  maxRows = 4;    canBeEmpty = $true }
)

# Signature checks are the slow part of remote.files.
$SigMaxFiles = 150     # at most this many files...
$SigMaxMs    = 45000   # ...and at most this long in total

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

# ---------- Program files worth a closer look ----------
# The checks below note every program a service, a start-up entry, an
# installed program or a running process points at. remote.files then reports
# on each one. Files in Windows' own folder are left out (its Temp folder is
# kept); so are network paths, which would mean traffic.
$script:Cand     = [ordered]@{}                               # path key -> @{ path; origins; done }
$script:CandGaps = New-Object System.Collections.ArrayList    # lists that were not read in full
function Add-Cand { param([string]$path, [string]$origin)
  if (-not $path -or $path -notmatch '^[A-Za-z]:\\') { return }
  if (Test-InWindows $path) { return }
  $k = PathKey $path
  if (-not $script:Cand.Contains($k)) { $script:Cand[$k] = @{ path = $path; origins = (New-Object System.Collections.ArrayList); done = $false } }
  if (-not $script:Cand[$k].origins.Contains($origin)) { [void]$script:Cand[$k].origins.Add($origin) }
}
# Called after a check that feeds remote.files: if that check did not finish
# cleanly, remote.files must say its own list may be short.
function Note-Gap { param([string]$what)
  $last = $script:Checks[$script:Checks.Count - 1]
  if ($last.status -eq 'timedOut') { [void]$script:CandGaps.Add($what); return }
  if ($last.status -ne 'failed') { return }
  # Reasons that remote.files reports itself, or that cost no program file, do not count.
  foreach ($f in @($script:Fails.ToArray())) {
    if ($f -ne $HiveWhy -and $f -ne $ProfileWhy -and $f -ne $KeyTimeWhy) { [void]$script:CandGaps.Add($what); return }
  }
}
# Program files directly in one folder (not in its sub-folders), newest first.
function Add-FilesIn { param([string]$dir, [string]$origin, [int]$max, [string[]]$exts, [string]$nameHas)
  if (-not $dir) { return }
  Invoke-Part ('the ' + $origin + ' folders') {
    if (-not (Test-Path -LiteralPath $dir)) { return }
    $found = New-Object System.Collections.ArrayList
    foreach ($f in @(Get-ChildItem -LiteralPath $dir -Force)) {
      if ($f.PSIsContainer) { continue }
      $n = "$($f.Name)"
      $dot = $n.LastIndexOf('.')
      if ($dot -lt 0 -or $exts -notcontains $n.Substring($dot).ToLowerInvariant()) { continue }
      if ($nameHas -and $n.IndexOf($nameHas, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
      [void]$found.Add($f)
    }
    foreach ($f in @($found.ToArray() | Sort-Object -Property CreationTimeUtc -Descending | Select-Object -First $max)) { Add-Cand "$($f.FullName)" $origin }
  }
}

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

# ---------- remote.uninstall ----------
# One row per uninstall key that has a DisplayName. InstallDate and the key's
# last-write time both move when a program updates, so each date carries its
# source and the main process takes the earliest.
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
        $forProfile = ($v.hive -eq 'HKU')
        $location = Get-ValText $k 'InstallLocation'
        $uninstall = Get-ValText $k 'UninstallString'

        $dates = New-Object System.Collections.ArrayList
        $day = Get-ValText $k 'InstallDate'
        if ($day -and $day -match '^[0-9]{8}$') {
          # Only the calendar day is known: it is written as that day at 00:00 UTC.
          try { Add-Date $dates ([DateTime]::ParseExact($day, 'yyyyMMdd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal')) 'uninstall-installdate' } catch { }
        }
        Add-Date $dates (Get-KeyTime $k) 'reg-key-lastwrite'
        if ($location) {
          $folder = (Expand-Vars $location.Trim().Trim('"') $forProfile).TrimEnd('\')
          if ($folder -match '^[A-Za-z]:\\' -and -not $script:VarsLeft) {
            $fi = Get-FileItem $folder
            if ($fi -and $fi.PSIsContainer) { Add-Date $dates $fi.CreationTimeUtc 'folder-created' }
            elseif (-not $fi) { $null = Test-FileUnread }
          }
        }

        # Its icon and its uninstaller are the two programs an entry names.
        $icon = Get-ValText $k 'DisplayIcon'
        if ($icon) { Add-Cand (Resolve-Exe ('"' + ($icon -replace ',\s*-?[0-9]+\s*$', '').Trim().Trim('"') + '"') $forProfile) 'uninstall' }
        Add-Cand (Resolve-Exe $uninstall $forProfile) 'uninstall'

        Add-Row ([ordered]@{
          hive            = $v.hive
          keyName         = "$name"
          displayName     = $display
          publisher       = Get-ValText $k 'Publisher'
          displayVersion  = Get-ValText $k 'DisplayVersion'
          installLocation = $location
          uninstallString = $uninstall
          systemComponent = [bool]((Get-ValNumber $k 'SystemComponent') -eq 1)
          dates           = @($dates.ToArray())
        })
        Close-Key $k
      }
      Close-Key $root
    }
  }
  # Canary: every PC has installed programs in the main list.
  if (-not $wow -and -not $script:TimedOut -and @($script:Rows.ToArray() | Where-Object { $_.hive -eq 'HKLM64' }).Count -eq 0) {
    Set-Fail 'canary-failed: the main list of installed programs came back with nothing in it, and it is never empty on a working PC'
  }
}
Note-Gap 'installed programs'

# ---------- remote.services ----------
# Win32 services from the Services key (drivers are left out). A service whose
# program has gone is still a row: it is a leftover of something removed.
Invoke-Check $CheckDefs[1] {
  # When each service was installed: System event 7045, read from the event's
  # own fields (Properties[0] is the service name), never from its text.
  $installed = @{}
  $ServiceEventsMax = 3000
  Invoke-Part 'service-installed events in the System log' {
    $evs = @()
    try { $evs = @(Get-WinEvent -LogName 'System' -FilterXPath "*[System[Provider[@Name='Service Control Manager'] and (EventID=7045)]]" -MaxEvents $ServiceEventsMax) }
    catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
    # The newest are read first, so a full read means older installs have no date from this log.
    if ($evs.Count -ge $ServiceEventsMax) { Note 'remote.services' ('Only the newest ' + $ServiceEventsMax + ' service-installed records in the System log were read, so a service installed before those has no install date from that log') }
    foreach ($ev in $evs) {
      $n = "$($ev.Properties[0].Value)".ToLowerInvariant()
      if (-not $n) { continue }
      if (-not $installed.ContainsKey($n)) { $installed[$n] = New-Object System.Collections.ArrayList }
      [void]$installed[$n].Add($ev.TimeCreated)
    }
  }
  $states = @{}
  Invoke-Part 'whether each service is running' {
    foreach ($s in @(Get-CimInstance -ClassName Win32_Service -Property Name, State -OperationTimeoutSec $CimTimeoutSec)) { $states["$($s.Name)".ToLowerInvariant()] = "$($s.State)" }
    if ($states.Count -eq 0) { Set-Fail 'canary-failed: Windows named no service at all when asked which are running, so no row says whether its service is running' }
  }

  $root = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services'
  if (-not $root) { Set-Fail 'canary-failed: the list of services was not found in the registry'; return }
  $created = @{}
  foreach ($name in @($root.GetSubKeyNames())) {
    if (Test-Stop) { break }
    $k = $null
    try { $k = $root.OpenSubKey($name) } catch { Set-Fail (Get-FailText $_ 'one or more service keys'); continue }
    if (-not $k) { continue }
    $type = Get-ValNumber $k 'Type'
    # 0x10 = its own program, 0x20 = shared (svchost). Anything else is a driver.
    if ($null -eq $type -or ($type -band 0x30) -eq 0) { Close-Key $k; continue }

    $image = Get-ValText $k 'ImagePath'
    $exe = Resolve-ServiceExe "$name" $image $k
    $state = $null
    $s = $states["$name".ToLowerInvariant()]
    if ($s) { if ($s -eq 'Running') { $state = 'running' } elseif ($s -eq 'Stopped') { $state = 'stopped' } else { $state = 'other' } }

    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates (Get-KeyTime $k) 'reg-key-lastwrite'
    $seen = $installed["$name".ToLowerInvariant()]
    if ($seen) {
      # The first install, and the latest one when it was installed again.
      $sorted = @($seen.ToArray() | Sort-Object)
      Add-Date $dates $sorted[0] 'service-7045'
      if ($sorted.Count -gt 1 -and $sorted[$sorted.Count - 1] -ne $sorted[0]) { Add-Date $dates $sorted[$sorted.Count - 1] 'service-7045' }
    }
    $exists = $null
    if ($exe) {
      $ek = PathKey $exe
      if (-not $created.ContainsKey($ek)) {
        $created[$ek] = Get-FileItem $exe
        # 'unread' = Windows would not give its details: that is not "gone".
        if (-not $created[$ek] -and (Test-FileUnread)) { $created[$ek] = 'unread' }
      }
      $fi = $created[$ek]
      if ($fi -is [string]) { $exists = Test-There $exe }
      elseif ($fi) { $exists = $true; Add-Date $dates $fi.CreationTimeUtc 'file-created' }
      else { $exists = Test-There $exe }
      Add-Cand $exe 'service'
    }

    Add-Row ([ordered]@{
      name        = "$name"
      displayName = Get-ValText $k 'DisplayName'
      state       = $state
      startMode   = Get-StartMode (Get-ValNumber $k 'Start')
      account     = Get-ValText $k 'ObjectName'
      imagePath   = $image
      exePath     = $exe
      exeExists   = $exists
      dates       = @($dates.ToArray())
    })
    Close-Key $k
  }
  Close-Key $root
}
Note-Gap 'services'

# ---------- remote.autoruns ----------
# Run keys, Startup folders and scheduled tasks that start a program.
# enabled: true or false when Windows holds an on/off record for the entry
# (Task Manager's Start-up page, or the task's own setting); null when there
# is no such record, which for a Run key means it does run.
function Get-Approved { param($key, [string]$name)
  if (-not $key) { return $null }
  try {
    $b = $key.GetValue($name, $null)
    if ($b -is [byte[]] -and $b.Length -ge 1) { return [bool](($b[0] -band 1) -eq 0) }
  } catch { }
  return $null
}
Invoke-Check $CheckDefs[2] {
  $cv  = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion'
  $cv32 = 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion'
  $ucv = 'HKU\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion'
  $runKeys = @(
    @{ kind = 'run-key';     scope = 'machine'; path = ($cv + '\Run');                    approved = ($cv + '\Explorer\StartupApproved\Run') }
    @{ kind = 'run-key';     scope = 'machine'; path = ($cv32 + '\Run');                  approved = ($cv + '\Explorer\StartupApproved\Run32') }
    @{ kind = 'run-key';     scope = 'machine'; path = ($cv + '\Policies\Explorer\Run');  approved = $null }
    @{ kind = 'runonce-key'; scope = 'machine'; path = ($cv + '\RunOnce');                approved = $null }
    @{ kind = 'runonce-key'; scope = 'machine'; path = ($cv32 + '\RunOnce');              approved = $null }
    @{ kind = 'run-key';     scope = 'profile'; path = ($ucv + '\Run');                   approved = ($ucv + '\Explorer\StartupApproved\Run') }
    @{ kind = 'run-key';     scope = 'profile'; path = ($ucv + '\Policies\Explorer\Run'); approved = $null }
    @{ kind = 'runonce-key'; scope = 'profile'; path = ($ucv + '\RunOnce');               approved = $null }
  )
  if (-not $HiveLoaded) { Set-Fail $HiveWhy }
  foreach ($rk in $runKeys) {
    if ($rk.scope -eq 'profile' -and -not $HiveLoaded) { continue }
    Invoke-Part ('start-up entries in the registry (' + $rk.scope + ')') {
      $k = Open-Key $rk.path
      if (-not $k) { return }
      $ok = $null
      if ($rk.approved) { $ok = Open-Key $rk.approved }
      $forProfile = ($rk.scope -eq 'profile')
      $when = Get-KeyTime $k
      foreach ($vn in @($k.GetValueNames())) {
        if (Test-Stop) { break }
        if (-not "$vn") { continue }
        $cmd = Get-ValText $k "$vn"
        $exe = Resolve-Exe $cmd $forProfile
        $dates = New-Object System.Collections.ArrayList
        Add-Date $dates $when 'reg-key-lastwrite'
        Add-Cand $exe 'autorun'
        Add-Row ([ordered]@{
          kind = $rk.kind; scope = $rk.scope; location = $rk.path; name = "$vn"; command = $cmd
          exePath = $exe; exeExists = (Test-There $exe); enabled = (Get-Approved $ok "$vn"); dates = @($dates.ToArray())
        })
      }
      Close-Key $ok
      Close-Key $k
    }
  }

  # Startup folders: everyone's, and the chosen account's (which the account
  # can have moved; the registry says where, when its hive is loaded).
  $userStartup = $ProfilePath + '\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  if ($HiveLoaded) {
    try {
      $sf = Open-Key ($ucv + '\Explorer\User Shell Folders')
      $moved = Get-ValText $sf 'Startup'
      Close-Key $sf
      if ($moved) {
        $moved = (Expand-Vars $moved $true).TrimEnd('\')
        if ($moved -match '^[A-Za-z]:\\' -and -not $script:VarsLeft) { $userStartup = $moved }
      }
    } catch { Set-Fail (Get-FailText $_ 'where the account keeps its Startup folder') }
  }
  if (-not $ProfileExists) { Set-Fail $ProfileWhy }
  $folders = @(
    @{ scope = 'machine'; dir = ($ProgData + '\Microsoft\Windows\Start Menu\Programs\StartUp'); approved = ($cv + '\Explorer\StartupApproved\StartupFolder') }
    @{ scope = 'profile'; dir = $userStartup; approved = ($ucv + '\Explorer\StartupApproved\StartupFolder') }
  )
  foreach ($sf in $folders) {
    if ($sf.scope -eq 'profile' -and -not $ProfileExists) { continue }
    Invoke-Part ('the Startup folder (' + $sf.scope + ')') {
      if (-not (Test-Path -LiteralPath $sf.dir)) { return }
      $ok = $null
      if ($sf.scope -eq 'machine' -or $HiveLoaded) { $ok = Open-Key $sf.approved }
      $forProfile = ($sf.scope -eq 'profile')
      foreach ($f in @(Get-ChildItem -LiteralPath $sf.dir -Force)) {
        if (Test-Stop) { break }
        if ($f.PSIsContainer -or "$($f.Name)" -ieq 'desktop.ini') { continue }
        $full = "$($f.FullName)"
        $cmd = $full; $exe = $full
        if ("$($f.Name)" -like '*.lnk') {
          $cmd = $null; $exe = $null
          $lnk = Get-TmShortcutTarget $full
          if ($lnk -and $lnk.target) {
            $cmd = "$($lnk.target)"
            if ($lnk.arguments) { $cmd = '"' + $cmd + '" ' + $lnk.arguments }
            $exe = Resolve-Exe ('"' + $lnk.target + '"') $forProfile
          }
        }
        $dates = New-Object System.Collections.ArrayList
        Add-Date $dates $f.CreationTimeUtc 'file-created'
        Add-Date $dates $f.LastWriteTimeUtc 'file-modified'
        Add-Cand $exe 'autorun'
        Add-Row ([ordered]@{
          kind = 'startup-folder'; scope = $sf.scope; location = $full; name = "$($f.Name)"; command = $cmd
          exePath = $exe; exeExists = (Test-There $exe); enabled = (Get-Approved $ok "$($f.Name)"); dates = @($dates.ToArray())
        })
      }
      Close-Key $ok
    }
  }

  # Scheduled tasks, read from the task files Windows keeps (one XML file per
  # task). Tasks outside \Microsoft\ are listed first so they are the last to
  # be cut. A task that starts a COM handler names no program and has no row.
  Invoke-Part 'scheduled tasks' {
    $tasksRoot = $SysRoot + '\System32\Tasks'
    $files = @()
    if (Test-Path -LiteralPath $tasksRoot) { $files = @(Get-ChildItem -LiteralPath $tasksRoot -Recurse -Force -File) }
    # Canary: Windows ships dozens of tasks.
    if ($files.Count -eq 0) { Set-Fail 'canary-failed: no scheduled task was found, and Windows always has some'; return }
    $own = New-Object System.Collections.ArrayList
    $windows = New-Object System.Collections.ArrayList
    foreach ($f in $files) {
      if ("$($f.FullName)".Substring($tasksRoot.Length) -like '\Microsoft\*') { [void]$windows.Add($f) } else { [void]$own.Add($f) }
    }
    $unread = 0
    foreach ($f in @($own.ToArray() + $windows.ToArray())) {
      if (Test-Stop) { break }
      $rel = "$($f.FullName)".Substring($tasksRoot.Length)
      $xml = $null
      try { $xml = [xml](Get-Content -LiteralPath $f.FullName -Raw) } catch { $unread++; continue }
      if (-not $xml -or -not $xml.Task) { $unread++; continue }
      $enabled = $true
      if ("$($xml.Task.Settings.Enabled)".Trim() -ieq 'false') { $enabled = $false }
      # A task that runs as the chosen account (matched by SID, never by name)
      # has its program worked out with THAT account's folders, as a Run key
      # in its hive is. A task whose file names the account another way stays
      # a machine entry. BENCH-OWED: that the task file holds the SID.
      $forProfile = $false
      try {
        foreach ($pr in @($xml.Task.Principals.Principal)) {
          if ($pr -and "$($pr.UserId)".Trim() -ieq $Sid) { $forProfile = $true }
        }
      } catch { $forProfile = $false }
      $scope = 'machine'
      if ($forProfile) { $scope = 'profile' }
      foreach ($x in @($xml.Task.Actions.Exec)) {
        if (-not $x) { continue }
        $program = "$($x.Command)".Trim()
        if (-not $program) { continue }
        $cmd = $program
        if ("$($x.Arguments)") { $cmd = $program + ' ' + "$($x.Arguments)" }
        $exe = Resolve-Exe ('"' + $program.Trim('"') + '"') $forProfile
        $dates = New-Object System.Collections.ArrayList
        Add-Date $dates $f.CreationTimeUtc 'file-created'
        Add-Date $dates $f.LastWriteTimeUtc 'file-modified'
        Add-Cand $exe 'autorun'
        Add-Row ([ordered]@{
          kind = 'scheduled-task'; scope = $scope; location = $rel; name = (Leaf $rel); command = $cmd
          exePath = $exe; exeExists = (Test-There $exe); enabled = $enabled; dates = @($dates.ToArray())
        })
      }
    }
    if ($unread -gt 0) { Set-Fail ('error: ' + $unread + ' scheduled task files could not be read') }
  }
}
Note-Gap 'start-up entries'

# ---------- remote.files ----------
# Facts about each program file noted above, plus programs running now, the
# programs in the remote tools' own folders, and the programs lying in the
# chosen account's Downloads, Desktop and Temp folders (top level only). A file
# that is named somewhere but has gone still gets a row.
#
# The folders the tools below keep their logs and working copies in. Source
# for each is beside the log patterns further down; the Temp copy of Supremo
# is from tools.md 3.1 [LOLRMM, WEB ANY.RUN].
$ToolFolders = @(
  '%ProgramData%\SupremoRemoteDesktop'
  '{profile}\AppData\Local\Temp\SupremoRemoteDesktop'
  '%ProgramData%\AnyDesk'
  '{profile}\AppData\Roaming\AnyDesk'
  '%ProgramFiles%\TeamViewer'
  '%ProgramFiles(x86)%\TeamViewer'
  '{profile}\AppData\Roaming\TeamViewer'
  '%ProgramFiles(x86)%\UltraViewer'
  '%ProgramFiles%\UltraViewer'
  '{profile}\AppData\Roaming\UltraViewer'
  '%ProgramData%\ZohoMeeting'
  '{profile}\AppData\Local\ZohoMeeting'
)
# A path pattern with %ProgramData% and friends and {profile} filled in, or
# null when a variable in it does not exist on this Windows.
function Expand-Template { param([string]$tpl)
  $p = Expand-Vars $tpl $false
  if ($script:VarsLeft) { return $null }
  return $p.Replace('{profile}', $ProfilePath)
}
Invoke-Check $CheckDefs[3] {
  if (-not $HiveLoaded) { Set-Fail $HiveWhy }
  if (-not $ProfileExists) { Set-Fail $ProfileWhy }
  foreach ($g in @($script:CandGaps.ToArray())) { Set-Fail ('error: the list of ' + $g + ' was not read in full, so some of the program files it names may be missing here') }

  Invoke-Part 'programs running now' {
    $sawMe = $false
    foreach ($p in @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, Name, ExecutablePath -OperationTimeoutSec $CimTimeoutSec)) {
      if ($null -ne $p.ProcessId -and [int]$p.ProcessId -eq $PID) { $sawMe = $true }
      Add-Cand (Str $p.ExecutablePath) 'process'
    }
    # Canary, as in quick.processes: the list must hold this very PowerShell.
    if (-not $sawMe) { Set-Fail 'canary-failed: the PowerShell running this scan was not in the list of running programs, so the files of running programs may be missing here' }
  }

  foreach ($t in $ToolFolders) {
    if ($t.IndexOf('{profile}') -ge 0 -and -not $ProfileExists) { continue }
    Add-FilesIn (Expand-Template $t) 'tool-folder' 10 @('.exe') ''
  }

  # Where the account keeps downloads and its desktop. OneDrive can move the
  # Desktop; the registry says where, and the value is expanded with the
  # CHOSEN account's folder, not the administrator's.
  $userDirs = New-Object System.Collections.ArrayList
  if ($ProfileExists) {
    foreach ($d in @('\Downloads', '\Desktop', '\AppData\Local\Temp')) { [void]$userDirs.Add($ProfilePath + $d) }
    if ($HiveLoaded) {
      try {
        $sf = Open-Key ('HKU\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders')
        foreach ($vn in @('Desktop', '{374DE290-123F-4565-9164-39C4925E467B}')) {
          $moved = Get-ValText $sf $vn
          if (-not $moved) { continue }
          $moved = (Expand-Vars $moved $true).TrimEnd('\')
          if ($moved -match '^[A-Za-z]:\\' -and -not $script:VarsLeft -and -not $userDirs.Contains($moved)) { [void]$userDirs.Add($moved) }
        }
        Close-Key $sf
      } catch { Set-Fail (Get-FailText $_ 'where the account keeps its Desktop and Downloads') }
    }
  }
  $public = EnvOr 'PUBLIC' ''
  if ($public) { [void]$userDirs.Add($public.TrimEnd('\') + '\Desktop'); [void]$userDirs.Add($public.TrimEnd('\') + '\Downloads') }
  foreach ($d in @($userDirs.ToArray())) { Add-FilesIn $d 'user-writable' 60 @('.exe') '' }

  # The name the customer remembers: a literal "contains" test on names.
  if ($ToolName) {
    foreach ($c in @($script:Cand.Values)) {
      if ((Leaf $c.path).IndexOf($ToolName, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and -not $c.origins.Contains('typed-name')) { [void]$c.origins.Add('typed-name') }
    }
    foreach ($d in @($userDirs.ToArray())) { Add-FilesIn $d 'typed-name' 20 @('.exe', '.msi') $ToolName }
    $bases = New-Object System.Collections.ArrayList
    foreach ($n in @('ProgramFiles', 'ProgramFiles(x86)', 'ProgramData')) { $b = EnvOr $n ''; if ($b -and -not $bases.Contains($b)) { [void]$bases.Add($b) } }
    if ($ProfileExists) { foreach ($d in @('\AppData\Local', '\AppData\Roaming', '\AppData\Local\Programs')) { [void]$bases.Add($ProfilePath + $d) } }
    foreach ($b in @($bases.ToArray())) {
      $named = New-Object System.Collections.ArrayList
      Invoke-Part 'folders with the name the customer gave' {
        if (-not (Test-Path -LiteralPath $b)) { return }
        foreach ($f in @(Get-ChildItem -LiteralPath $b -Force)) {
          if ($f.PSIsContainer -and "$($f.Name)".IndexOf($ToolName, [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$named.Add("$($f.FullName)") }
        }
      }
      foreach ($dir in @($named.ToArray() | Select-Object -First 10)) { Add-FilesIn $dir 'typed-name' 10 @('.exe') '' }
    }
  }

  # Most telling first, so those are the last to be cut by the row cap.
  foreach ($origin in @('process', 'service', 'autorun', 'tool-folder', 'typed-name', 'user-writable', 'uninstall')) {
    if (Test-Stop) { break }
    foreach ($c in @($script:Cand.Values)) {
      if ($c.done -or -not $c.origins.Contains($origin)) { continue }
      if (Test-Stop) { break }
      $c.done = $true
      $item = Get-FileItem $c.path
      if ($item -and $item.PSIsContainer) { continue }
      # Windows would not give the file's details: the row says it is there
      # and that it was not checked, and the check is marked failed. It is
      # never written as "gone".
      $unread = $false
      if (-not $item) { $unread = Test-FileUnread }
      $cloud = $false; $size = $null; $zone = $null
      $facts = New-Facts
      if ($unread) { $facts.sigStatus = 'CheckFailed' }
      $dates = New-Object System.Collections.ArrayList
      if ($item) {
        $cloud = Test-CloudOnly $item
        $size = [long]$item.Length
        Add-Date $dates $item.CreationTimeUtc 'file-created'
        Add-Date $dates $item.LastWriteTimeUtc 'file-modified'
        $facts = Get-FileFacts $item $c.path
        if (-not $cloud) { $zone = Get-ZoneText $c.path }
      }
      $row = [ordered]@{ path = $c.path; origins = @($c.origins.ToArray()); exists = [bool]($item -or $unread); cloudOnly = [bool]$cloud; sizeBytes = $size }
      foreach ($k in @($facts.Keys)) { $row[$k] = $facts[$k] }
      $row.zoneText = $zone
      $row.dates = @($dates.ToArray())
      Add-Row $row
    }
  }
  if ($script:SigCut -gt 0) { Note 'remote.files' ("The signature of $($script:SigCut) program files was not checked, because the limit of $SigMaxFiles files or $([int]($SigMaxMs / 1000)) seconds was reached") }
  if ($script:ZoneUnread -gt 0) { Note 'remote.files' ("Windows would not say whether $($script:ZoneUnread) files were downloaded from the internet (the drive keeps no such mark, or the read was refused)") }
}

# ---------- remote.prefetch ----------
# One row per .pf file. The name is cut by Windows at 29 characters, so a
# long program name must be compared by its start (nameCut). The file's
# creation time is the first run from that folder; coverageFrom is the oldest.
Invoke-Check $CheckDefs[4] {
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
  $oldestListed = $null
  foreach ($f in @($files | Sort-Object -Property CreationTimeUtc -Descending)) {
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
    if (-not $script:Truncated) { $oldestListed = $f.CreationTimeUtc }
  }
  # How far back the records reach: the oldest record in the folder, or, when
  # the list had to be cut (newest are kept), the oldest record listed.
  foreach ($f in $files) { if ($null -eq $oldest -or $f.CreationTimeUtc -lt $oldest) { $oldest = $f.CreationTimeUtc } }
  if ($script:Truncated -or $script:TimedOut) { $oldest = $oldestListed }
  $script:Coverage = Utc $oldest

  if ($off) {
    if ($script:Rows.Count -gt 0) { Set-Fail ($off + '; the records already there are listed') } else { Set-Fail $off }
  } elseif ($script:Rows.Count -eq 0 -and $script:Fails.Count -eq 0 -and -not $script:TimedOut) {
    Set-Fail 'canary-failed: no record was found although Windows is set to keep them (this scan itself runs a program, so there should be at least one)'
  }
}

# ---------- remote.toollogs ----------
# The logs and settings seven remote-control programs keep. The table repeats
# TOOLLOG_ARTEFACTS in schema.js (a test compares the two). Each line's
# comment gives where the path comes from and how far it can be trusted:
#   [WEB ...]    confirmed on a page fetched during the review
#   [LOLRMM]     from the LOLRMM data
#   [VERIFIER]   the review's second reader checked it against a source
#   [VERIFY]     not confirmed: check on the bench before relying on it
# Every path is desk research. None has been seen on a real PC yet.
#   read = 'lines'  raw lines (only those holding one of `filter`, when given)
#          'times'  file times only: the content is NEVER read (key material)
#          'value'  one registry value     'count'  how many entries a key holds
#          'events' an event's own fields (never its translated text)
$ToolLogs = @(
  # Supremo: folder and the five names [WEB RULER project] [VERIFIER TOOLS-10]. The ".*." rotation number is [VERIFY].
  # These logs name the remote COMPUTER. A remote Supremo ID is not confirmed anywhere: never promise one.
  @{ id = 'supremo.log-incoming'; kind = 'file'; read = 'lines'; paths = @('%ProgramData%\SupremoRemoteDesktop\Log\Supremo.*.Incoming.log') }
  @{ id = 'supremo.log-client'; kind = 'file'; read = 'lines'; paths = @('%ProgramData%\SupremoRemoteDesktop\Log\Supremo.*.Client.log') }
  @{ id = 'supremo.log-reports'; kind = 'file'; read = 'lines'; paths = @('%ProgramData%\SupremoRemoteDesktop\Log\Supremo.*.ReportsQueue.log') }
  @{ id = 'supremo.log-filetransfer'; kind = 'file'; read = 'lines'; paths = @('%ProgramData%\SupremoRemoteDesktop\Log\Supremo.*.FileTransfer.log') }
  @{ id = 'supremo.log-service'; kind = 'file'; read = 'lines'; paths = @('%ProgramData%\SupremoRemoteDesktop\Log\SupremoService.*.Service.log') }
  # This PC's own Supremo ID: [WEB vendor FAQ] [VERIFIER TOOLS-10]. The 64-bit key is a guess for a 64-bit build [VERIFY].
  @{ id = 'supremo.reg-client-id'; kind = 'registry'; read = 'value'; valueName = 'ClientID'; paths = @('HKLM\SOFTWARE\WOW6432Node\Supremo', 'HKLM\SOFTWARE\Supremo', 'HKU\{sid}\Software\Supremo') }

  # AnyDesk: [LOLRMM] and several published write-ups (web.md RAT-09). Installed copy under ProgramData, portable copy under the account.
  @{ id = 'anydesk.trace-connections'; kind = 'file'; read = 'lines'; paths = @('%ProgramData%\AnyDesk\connection_trace.txt', '{profile}\AppData\Roaming\AnyDesk\connection_trace.txt') }
  @{ id = 'anydesk.trace-service'; kind = 'file'; read = 'lines'; filter = @('anynet.relay_conn', 'External address', 'anynet.any_socket', 'anynet.connection_mgr'); paths = @('%ProgramData%\AnyDesk\ad_svc.trace') }
  @{ id = 'anydesk.trace-ui'; kind = 'file'; read = 'lines'; filter = @('Client-ID', 'Logged in from', 'Incoming session', 'local_file_transfer', 'Preparing files in'); paths = @('{profile}\AppData\Roaming\AnyDesk\ad.trace') }
  # Holds a password hash and a private key [VERIFIER OWN-10, Synacktiv]: times only.
  @{ id = 'anydesk.conf-service'; kind = 'file'; read = 'times'; paths = @('%ProgramData%\AnyDesk\service.conf') }

  # TeamViewer: [WEB Synacktiv, via web.md RAT-09]. The portable (QuickSupport) copy logs under the account [VERIFY].
  @{ id = 'teamviewer.connections-incoming'; kind = 'file'; read = 'lines'; paths = @('%ProgramFiles%\TeamViewer\Connections_incoming.txt', '%ProgramFiles(x86)%\TeamViewer\Connections_incoming.txt') }
  @{ id = 'teamviewer.logfile'; kind = 'file'; read = 'lines'; filter = @('CreatePassiveSession', 'AddParticipant', 'SessionTerminate', 'AuthenticationPasswordLogin_Passive', 'incoming remote control'); paths = @('%ProgramFiles%\TeamViewer\TeamViewer*_Logfile*.log', '%ProgramFiles(x86)%\TeamViewer\TeamViewer*_Logfile*.log', '{profile}\AppData\Roaming\TeamViewer\TeamViewer*_Logfile*.log') }

  # UltraViewer: [WEB RULER project] [VERIFIER TOOLS-12]. The 64-bit Program Files copy is a guess [VERIFY].
  @{ id = 'ultraviewer.log-incoming'; kind = 'file'; read = 'lines'; paths = @('{profile}\AppData\Roaming\UltraViewer\Connection_IN_Log.txt') }
  @{ id = 'ultraviewer.log-connection'; kind = 'file'; read = 'lines'; paths = @('%ProgramFiles(x86)%\UltraViewer\ConnectionLog.log', '%ProgramFiles%\UltraViewer\ConnectionLog.log') }

  # Quick Assist: [WEB one blog, untested versions] [VERIFIER TOOLS-11]. Under Temp, so cleaners remove it:
  # its absence proves nothing. Times only (a browser profile; nothing in it names the helper).
  @{ id = 'quick-assist.first-session'; kind = 'file'; read = 'times'; paths = @('{profile}\AppData\Local\Temp\QuickAssist\EBWebView\Default\Secure Preferences') }
  @{ id = 'quick-assist.last-session-start'; kind = 'file'; read = 'times'; paths = @('{profile}\AppData\Local\Temp\QuickAssist\EBWebView\Default\Network Action Predictor') }
  @{ id = 'quick-assist.last-session-end'; kind = 'file'; read = 'times'; paths = @('{profile}\AppData\Local\Temp\QuickAssist\EBWebView\Default\Network\DIPS') }

  # Chrome Remote Desktop: host.json [WEB RSM] [VERIFIER TOOLS-17] holds a private key: times only.
  @{ id = 'chrome-remote-desktop.host-json'; kind = 'file'; read = 'times'; paths = @('%ProgramData%\Google\Chrome Remote Desktop\host.json') }
  # Paired clients [WEB RSM] [VERIFIER TOOLS-17: check both registry views]. Whether each client is a value or a sub-key is [VERIFY]: both are counted.
  @{ id = 'chrome-remote-desktop.paired-clients'; kind = 'registry'; read = 'count'; paths = @('HKLM\SOFTWARE\Google\Chrome Remote Desktop\paired-clients\clients', 'HKLM\SOFTWARE\WOW6432Node\Google\Chrome Remote Desktop\paired-clients\clients') }
  # Application log, source "chromoting" [WEB single source] [VERIFY]. The event numbers are not relied on.
  @{ id = 'chrome-remote-desktop.events'; kind = 'event'; read = 'events'; provider = 'chromoting'; paths = @('Application') }

  # Zoho Assist: [WEB RULER project] [VERIFIER TOOLS-12]. "Email:" is the address recorded for the session,
  # not proof of who the scammer is. RULER spells the last file two ways, so every .log there is taken.
  @{ id = 'zoho-assist.log-temp'; kind = 'file'; read = 'lines'; filter = @('Email:'); paths = @('%ProgramData%\ZohoMeeting\log\LogFileTemp.log') }
  @{ id = 'zoho-assist.log-tray'; kind = 'file'; read = 'lines'; filter = @('Email:'); paths = @('%ProgramData%\ZohoMeeting\log\LogFileTray.log') }
  @{ id = 'zoho-assist.log-unattended'; kind = 'file'; read = 'lines'; filter = @('Email:'); paths = @('{profile}\AppData\Local\ZohoMeeting\log\*.log') }
)
$LogMaxLines   = 400       # per file; when cut, the NEWEST lines are kept
$LogMaxChars   = 500       # per line
$LogMaxFiles   = 6         # per path pattern, newest first
$LogBigBytes   = 16777216  # a filtered log bigger than this is read from its end only...
$LogBigTail    = 100000    # ...this many lines
$LogMaxEvents  = 100

# The raw lines of one log in one text encoding: its last $tail lines, or all
# of it when $tail is 0.
function Read-LogRaw { param([string]$path, [int]$tail, [string]$enc)
  if ($tail -gt 0) { return @(Get-Content -LiteralPath $path -Tail $tail -Encoding $enc) }
  $raw = Get-Content -LiteralPath $path -ReadCount 0 -Encoding $enc
  if ($null -eq $raw) { return @() }
  return @($raw)
}
# How much of the text is NUL characters (0 to 1), from its first 200 lines.
# Two-byte text read as UTF-8 comes back with a NUL after every letter.
function Get-NulShare { param($lines)
  $chars = 0; $nuls = 0; $n = 0
  foreach ($l in $lines) {
    if ($n -ge 200) { break }
    $n++
    $s = "$l"
    $chars += $s.Length
    foreach ($ch in $s.ToCharArray()) { if ($ch -eq [char]0) { $nuls++ } }
  }
  if ($chars -eq 0) { return 0 }
  return ($nuls / $chars)
}
# The lines of one log, already cut to size. Throws when the file cannot be
# read. ok = $false when the text did not decode: the log is then NOT read
# (never "read, and nothing of interest in it").
# Every log is first read as UTF-8 (a byte-order mark, when the file has one,
# is honoured by Get-Content). Text that comes back mostly NULs is two-byte
# text with no mark: it is read again as UTF-16. BENCH-OWED: the real
# encoding of each tool's log, and Get-Content -Tail with -Encoding Unicode
# on Windows PowerShell 5.1.
function Read-LogLines { param([string]$path, $filter, [long]$size)
  $kept = New-Object System.Collections.ArrayList
  $cut = $false
  $tail = 0
  if (-not $filter) { $tail = $LogMaxLines + 1 }
  elseif ($size -gt $LogBigBytes) { $tail = $LogBigTail; $cut = $true }
  $raw = @(Read-LogRaw $path $tail 'UTF8')
  if ((Get-NulShare $raw) -gt 0.2) {
    $raw = @(Read-LogRaw $path $tail 'Unicode')
    if ((Get-NulShare $raw) -gt 0.2) { return @{ lines = @(); cut = $false; ok = $false } }
  }
  if (-not $filter) {
    if ($raw.Count -gt $LogMaxLines) { $cut = $true; $raw = @($raw[($raw.Count - $LogMaxLines)..($raw.Count - 1)]) }
    foreach ($l in $raw) { [void]$kept.Add((Cut ("$l".Replace("$([char]0)", '')) $LogMaxChars)) }
  } else {
    foreach ($l in $raw) {
      $s = "$l".Replace("$([char]0)", '')
      foreach ($f in $filter) {
        if ($s.IndexOf($f, [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$kept.Add((Cut $s $LogMaxChars)); break }
      }
    }
    if ($kept.Count -gt $LogMaxLines) { $cut = $true; $kept.RemoveRange(0, $kept.Count - $LogMaxLines) }
  }
  return @{ lines = @($kept.ToArray()); cut = $cut; ok = $true }
}
Invoke-Check $CheckDefs[5] {
  # Canary: the machine-wide logs live under ProgramData.
  if (-not (Test-There $ProgData)) { Set-Fail 'canary-failed: the ProgramData folder could not be seen, so the logs kept there were not looked for' }
  if (-not $ProfileExists) { Set-Fail $ProfileWhy }
  if (-not $HiveLoaded) { Set-Fail $HiveWhy }

  # Files and registry first, events last, so a busy event log cannot crowd the files out.
  foreach ($pass in @('files', 'events')) {
    foreach ($a in $ToolLogs) {
      if (Test-Stop) { break }
      if (($a.kind -eq 'event') -ne ($pass -eq 'events')) { continue }
      foreach ($tpl in $a.paths) {
        if (Test-Stop) { break }
        $scope = 'machine'
        if ($tpl.IndexOf('{profile}') -ge 0 -or $tpl.IndexOf('{sid}') -ge 0) { $scope = 'profile' }

        if ($a.kind -eq 'file') {
          if ($scope -eq 'profile' -and -not $ProfileExists) { continue }
          $p = Expand-Template $tpl
          if (-not $p) { continue }
          Invoke-Part ('the ' + $a.id + ' files') {
            $leaf = Leaf $p
            $found = @()
            if ($leaf.IndexOf('*') -ge 0 -or $leaf.IndexOf('?') -ge 0) {
              $dir = Parent $p
              if (Test-Path -LiteralPath $dir) { $found = @(Get-ChildItem -LiteralPath $dir -Force | Where-Object { -not $_.PSIsContainer -and "$($_.Name)" -like $leaf }) }
            } elseif (Test-Path -LiteralPath $p) {
              $one = Get-Item -LiteralPath $p -Force
              if (-not $one.PSIsContainer) { $found = @($one) }
            }
            foreach ($f in @($found | Sort-Object -Property LastWriteTimeUtc -Descending | Select-Object -First $LogMaxFiles)) {
              if (Test-Stop) { break }
              $lines = @(); $cut = $false; $read = $false
              if ($a.read -eq 'lines') {
                try {
                  $r = Read-LogLines "$($f.FullName)" $a.filter ([long]$f.Length)
                  if ($r.ok) { $lines = @($r.lines); $cut = [bool]$r.cut; $read = $true }
                  else { Set-Fail ('error: one of the ' + $a.id + ' files is not in a text encoding this scan can read, so it was not read') }
                } catch { Set-Fail (Get-FailText $_ ('one of the ' + $a.id + ' files could not be read')) }
              }
              $dates = New-Object System.Collections.ArrayList
              Add-Date $dates $f.CreationTimeUtc 'file-created'
              Add-Date $dates $f.LastWriteTimeUtc 'file-modified'
              Add-Row ([ordered]@{
                artefact = $a.id; scope = $scope; path = "$($f.FullName)"; sizeBytes = [long]$f.Length
                contentRead = $read; lines = $lines; linesCut = $cut; value = $null; eventId = $null; dates = @($dates.ToArray())
              })
            }
          }
        }
        elseif ($a.kind -eq 'registry') {
          if ($scope -eq 'profile' -and -not $HiveLoaded) { continue }
          $kp = $tpl.Replace('{sid}', $Sid)
          Invoke-Part ('the ' + $a.id + ' setting') {
            $k = Open-Key $kp
            if (-not $k) { return }
            $value = $null
            if ($a.read -eq 'value') { $value = Get-ValText $k $a.valueName }
            else { $value = "$([int]$k.ValueCount + [int]$k.SubKeyCount)" }
            $dates = New-Object System.Collections.ArrayList
            Add-Date $dates (Get-KeyTime $k) 'reg-key-lastwrite'
            Add-Row ([ordered]@{
              artefact = $a.id; scope = $scope; path = $kp; sizeBytes = $null
              contentRead = [bool]($null -ne $value); lines = @(); linesCut = $false; value = $value; eventId = $null; dates = @($dates.ToArray())
            })
            Close-Key $k
          }
        }
        else {
          Invoke-Part ('the ' + $a.id + ' events') {
            $evs = @()
            try { $evs = @(Get-WinEvent -LogName $tpl -FilterXPath ("*[System[Provider[@Name='" + $a.provider + "']]]") -MaxEvents $LogMaxEvents) }
            catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
            foreach ($ev in $evs) {
              if (Test-Stop) { break }
              $lines = New-Object System.Collections.ArrayList
              foreach ($pr in @($ev.Properties)) {
                if ($lines.Count -ge 20) { break }
                [void]$lines.Add((Cut "$($pr.Value)" $LogMaxChars))
              }
              $dates = New-Object System.Collections.ArrayList
              Add-Date $dates $ev.TimeCreated 'event-time'
              Add-Row ([ordered]@{
                artefact = $a.id; scope = 'machine'; path = $tpl; sizeBytes = $null
                contentRead = $true; lines = @($lines.ToArray()); linesCut = $false; value = $null; eventId = [int]$ev.Id; dates = @($dates.ToArray())
              })
            }
          }
        }
      }
    }
  }
}

# ---------- remote.syncro ----------
# Which Syncro account an agent on this PC reports to. "Is Syncro" is not "is
# ours": scammers have used Syncro itself. This script only reports what the
# PC says. The shop's own account name is never sent here; the comparison is
# made in the main process, and shopSubdomain goes no further than that.
#   Registry key and value names: [WEB Syncro community script] [VERIFIER OWN-02], not Syncro's own documentation.
#   Services Syncro and SyncroOvermind: [WEB]. SyncroLive: [VERIFY].
#   Folders: ProgramData\Syncro [WEB community script]; Program Files\RepairTech\Syncro (older installs) [WEB].
# A key with no service is a leftover of an agent that was removed, not a live agent.
Invoke-Check $CheckDefs[6] {
  $services = New-Object System.Collections.ArrayList
  foreach ($n in @('Syncro', 'SyncroOvermind', 'SyncroLive')) {
    $k = Open-Key ('HKLM\SYSTEM\CurrentControlSet\Services\' + $n)
    if ($k) { [void]$services.Add($n); Close-Key $k }
  }
  # running: true or false, or null when Windows would not say (the check is
  # then failed as well). No registered service at all is a plain false.
  # Windows does not care about the letter case of a service's name.
  $live = @{ running = $false; known = $true }
  if ($services.Count -gt 0) {
    $live.known = $false
    $wanted = @{}
    foreach ($n in @($services.ToArray())) { $wanted["$n".ToLowerInvariant()] = $true }
    Invoke-Part 'whether the Syncro services are running' {
      $seen = 0
      foreach ($s in @(Get-CimInstance -ClassName Win32_Service -Property Name, State -OperationTimeoutSec $CimTimeoutSec)) {
        $seen++
        if ($wanted.ContainsKey("$($s.Name)".ToLowerInvariant()) -and "$($s.State)" -eq 'Running') { $live.running = $true }
      }
      if ($seen -gt 0) { $live.known = $true }
      else { Set-Fail 'canary-failed: Windows named no service at all, so whether the Syncro agent is running is not known' }
    }
    if (-not $live.known) { Note 'remote.syncro' 'Windows would not say whether the Syncro agent is running' }
  }
  $running = $null
  if ($live.known) { $running = [bool]$live.running }
  $folderDates = New-Object System.Collections.ArrayList
  foreach ($t in @('%ProgramData%\Syncro', '%ProgramFiles%\RepairTech\Syncro', '%ProgramFiles(x86)%\RepairTech\Syncro')) {
    $d = Expand-Template $t
    if (-not $d) { continue }
    $fi = Get-FileItem $d
    if ($fi -and $fi.PSIsContainer) { [void]$folderDates.Add($fi.CreationTimeUtc) }
    elseif (-not $fi) { $null = Test-FileUnread }
  }

  $keys = 0
  foreach ($view in @(@{ id = 'HKLM32'; path = 'HKLM\SOFTWARE\WOW6432Node\RepairTech\Syncro' }, @{ id = 'HKLM64'; path = 'HKLM\SOFTWARE\RepairTech\Syncro' })) {
    $k = Open-Key $view.path
    if (-not $k) { continue }
    $keys++
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates (Get-KeyTime $k) 'reg-key-lastwrite'
    foreach ($fd in @($folderDates.ToArray())) { Add-Date $dates $fd 'folder-created' }
    Add-Row ([ordered]@{
      regView = $view.id; keyPath = $view.path; shopSubdomain = (Get-ValText $k 'shop_subdomain'); hasUuid = [bool](Get-ValText $k 'uuid')
      serviceNames = @($services.ToArray()); serviceRunning = $running; dates = @($dates.ToArray())
    })
    Close-Key $k
  }
  if ($keys -eq 0 -and ($services.Count -gt 0 -or $folderDates.Count -gt 0)) {
    $dates = New-Object System.Collections.ArrayList
    foreach ($fd in @($folderDates.ToArray())) { Add-Date $dates $fd 'folder-created' }
    Add-Row ([ordered]@{
      regView = 'none'; keyPath = $null; shopSubdomain = $null; hasUuid = $false
      serviceNames = @($services.ToArray()); serviceRunning = $running; dates = @($dates.ToArray())
    })
  }
}

$out.checks = @($script:Checks.ToArray())
$out | ConvertTo-Json -Depth 8 -Compress
