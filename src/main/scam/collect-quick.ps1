# TM Toolset - Scam recovery: quick collector (collect-quick.ps1)
# READ-ONLY. It changes nothing on the PC and writes nothing but one JSON
# object on stdout. It runs the moment the Scam recovery tab opens, so it is
# kept short: what is running right now, and whether the PC is online.
#
#   quick.online     one row per connected network, with Windows' own verdict
#                    on each (no traffic is sent to find out)
#   quick.processes  every running program: path, version details, signature,
#                    start time, desktop session and owner (by SID)
#   quick.services   every service that is running now
#
# It gathers FACTS only. Nothing is matched against the tool list and nothing
# is judged here; that is done in the main process. The contract for every
# field is src/main/scam/schema.js.
#
# Tested so far in a Linux container only: parsed, and run under PowerShell 7
# against the stubs in test/scam/ps. Nothing has run on Windows yet.

$CollectorId      = 'quick'
$CollectorVersion = '0.1.0'

# The checks this script owns, in the order they run. The numbers repeat
# schema.js (CHECKS); test/scam/ps/collectors.js compares them.
$CheckDefs = @(
  @{ id = 'quick.online';    budgetMs = 5000;  maxRows = 20;  canBeEmpty = $true }
  @{ id = 'quick.processes'; budgetMs = 60000; maxRows = 800; canBeEmpty = $false }
  @{ id = 'quick.services';  budgetMs = 15000; maxRows = 600; canBeEmpty = $false }
)

# Caps that keep this script to a few seconds on an ordinary PC.
$SigMaxFiles = 80      # signature checks: at most this many files...
$SigMaxMs    = 20000   # ...and at most this long in total
$OwnerMaxMs  = 8000    # owner look-ups: at most this long in total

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

# ---------- quick.online ----------
# Windows' own view of each connected network. 'empty' = no network is up.
Invoke-Check $CheckDefs[0] {
  $mediaTries = 0; $mediaErrors = 0; $mediaErr = $null
  foreach ($np in @(Get-NetConnectionProfile)) {
    if (Test-Stop) { break }
    $alias = Str $np.InterfaceAlias
    if (-not $alias) { continue }
    # Names on Windows 10 and 11; the numbers are the same values in case a
    # build hands back the raw number (4 Internet, 3 LocalNetwork, 2 Subnet).
    $v4 = "$($np.IPv4Connectivity)"; $v6 = "$($np.IPv6Connectivity)"
    $conn = 'none'
    if ($v4 -eq 'Internet' -or $v6 -eq 'Internet' -or $v4 -eq '4' -or $v6 -eq '4') { $conn = 'internet' }
    elseif (@('LocalNetwork', 'Subnet', '3', '2') -contains $v4 -or @('LocalNetwork', 'Subnet', '3', '2') -contains $v6) { $conn = 'local' }

    $media = 'other'
    $mediaTries++
    try {
      $ad = @(Get-NetAdapter -InterfaceIndex $np.InterfaceIndex)[0]
      if ($ad) {
        # NdisPhysicalMedium: 14 = 802.3 (wired), 9 = native 802.11, 1 = wireless LAN.
        $ndis = "$($ad.NdisPhysicalMedium)"; $text = "$($ad.PhysicalMediaType)"
        if ($ndis -eq '14' -or $ndis -eq '802.3' -or $text -eq '802.3') { $media = 'wired' }
        elseif ($ndis -eq '9' -or $ndis -eq '1' -or $text -like '*802.11*' -or $ndis -like '*802.11*') { $media = 'wifi' }
      }
    } catch { $media = 'other'; $mediaErrors++; $mediaErr = $_ }

    Add-Row ([ordered]@{ interfaceAlias = $alias; media = $media; connectivity = $conn })
  }
  # One adapter that cannot be looked up is 'other'. None at all is a failure of the look-up itself.
  if ($mediaTries -gt 0 -and $mediaErrors -eq $mediaTries) { Set-Fail (Get-FailText $mediaErr 'whether each connection is wired or Wi-Fi') }
}

# ---------- quick.processes ----------
# Every running program that has a name. Programs outside Windows' own folder
# are listed first, so they are the last to be cut if a cap is reached.
Invoke-Check $CheckDefs[1] {
  $outside = New-Object System.Collections.ArrayList
  $noPath  = New-Object System.Collections.ArrayList
  $inside  = New-Object System.Collections.ArrayList
  $sawMe = $false
  foreach ($p in @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, Name, ExecutablePath, SessionId, CreationDate -OperationTimeoutSec $CimTimeoutSec)) {
    $name = Str $p.Name
    if (-not $name) { continue }
    $id = [int]$p.ProcessId
    if ($id -eq $PID) { $sawMe = $true }
    $path = Str $p.ExecutablePath
    $e = @{ cim = $p; id = $id; name = $name; path = $path }
    if (-not $path) { [void]$noPath.Add($e) }
    elseif (Test-InWindows $path) { [void]$inside.Add($e) }
    else { [void]$outside.Add($e) }
  }
  # Canary: the list must hold this very PowerShell.
  if (-not $sawMe) { Set-Fail 'canary-failed: the PowerShell running this scan was not in the list of running programs, so the list cannot be trusted' }

  $ownerWatch = New-Object Diagnostics.Stopwatch
  $ownerCut = 0; $ownerTries = 0; $ownerHits = 0; $ownerErr = $null
  foreach ($e in @($outside.ToArray() + $noPath.ToArray() + $inside.ToArray())) {
    if (Test-Stop) { break }
    $p = $e.cim

    # Owner by SID (never by name). One call per program, so it is capped.
    $owner = $null
    if ($ownerWatch.ElapsedMilliseconds -lt $OwnerMaxMs) {
      $ownerWatch.Start()
      $ownerTries++
      try { $owner = Str ((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -OperationTimeoutSec $CimTimeoutSec).Sid) } catch { $owner = $null; $ownerErr = $_ }
      if ($owner) { $ownerHits++ }
      $ownerWatch.Stop()
    } else { $ownerCut++ }

    $session = $null
    if ($null -ne $p.SessionId) { $session = [int]$p.SessionId }

    $facts = New-Facts
    if ($e.path) {
      $key = PathKey $e.path
      if ($script:FactsCache.ContainsKey($key)) { $facts = $script:FactsCache[$key] }
      else {
        $item = Get-FileItem $e.path
        # Windows would not give the file's details: say "not checked because
        # it failed" (and mark the check), never the plain NotChecked that
        # means Windows' own folder, a cloud-only file or the cap.
        if (-not $item -and (Test-FileUnread)) { $facts = New-Facts; $facts.sigStatus = 'CheckFailed' }
        else { $facts = Get-FileFacts $item $e.path }
      }
    }

    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $p.CreationDate 'process-start'

    $row = [ordered]@{ pid = $e.id; name = $e.name; path = $e.path; sessionId = $session; ownerSid = $owner }
    foreach ($k in @($facts.Keys)) { $row[$k] = $facts[$k] }
    $row.dates = @($dates.ToArray())
    Add-Row $row
  }
  if ($script:SigCut -gt 0) { Note 'quick.processes' ("The signature of $($script:SigCut) program files was not checked, because the limit of $SigMaxFiles files or $([int]($SigMaxMs / 1000)) seconds was reached") }
  # Windows refuses the owner of a few protected programs: that is a null on
  # the row. No owner for any program at all means the look-up itself failed.
  if ($ownerTries -gt 0 -and $ownerHits -eq 0) {
    if ($ownerErr) { Set-Fail (Get-FailText $ownerErr 'who each program is running as') }
    else { Set-Fail 'error: who each program is running as: Windows gave no owner for any program' }
  }
  if ($ownerCut -gt 0) { Note 'quick.processes' ("Which account $ownerCut programs are running as was not looked up, because the limit of $([int]($OwnerMaxMs / 1000)) seconds was reached") }
}

# ---------- quick.services ----------
# Services running now. The file facts are on the process row with the same pid.
Invoke-Check $CheckDefs[2] {
  foreach ($s in @(Get-CimInstance -ClassName Win32_Service -Property Name, DisplayName, ProcessId, State, StartMode, StartName, PathName -OperationTimeoutSec $CimTimeoutSec)) {
    if (Test-Stop) { break }
    if ("$($s.State)" -ne 'Running') { continue }
    $name = Str $s.Name
    if (-not $name) { continue }
    $id = 0
    if ($null -ne $s.ProcessId) { $id = [int]$s.ProcessId }
    Add-Row ([ordered]@{
      name        = $name
      displayName = Str $s.DisplayName
      pid         = $id
      startMode   = Get-StartMode $s.StartMode
      account     = Str $s.StartName
      exePath     = Resolve-ServiceExe $name (Str $s.PathName) $null
    })
  }
}

$out.checks = @($script:Checks.ToArray())
$out | ConvertTo-Json -Depth 8 -Compress
