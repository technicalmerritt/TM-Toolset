# TM Toolset - Scam recovery: settings collector (collect-settings.ps1)
# READ-ONLY. It changes nothing on the PC and writes nothing but one JSON
# object on stdout. It reads Windows' own settings for the sample's groups
# "Security settings" and "Damage and lock-in", for the PC and for ONE chosen
# Windows account:
#
#   settings.windows          which Windows this is (build, S mode, Smart App Control)
#   settings.defender         Microsoft Defender's status and a few policies
#   settings.exclusions       what Defender has been told to ignore
#   settings.defenderevents   Defender's own record of settings being changed
#   settings.antivirus        antivirus registered with Windows Security Center
#   settings.antivirushistory antivirus names seen in Security Center's log
#   settings.update           Windows Update paused or switched off
#   settings.services         security and update services, and start-type changes
#   settings.remote           Remote Desktop and Remote Assistance
#   settings.firewall         the three firewall profiles
#   settings.smartscreen      SmartScreen download checking
#   settings.uac              the "Do you want to allow this app" prompt
#   settings.lockin           Windows tools that have been switched off
#   settings.blockedtools     programs blocked or swapped for another
#   settings.winlogon         what runs at sign-in, messages shown before it
#   settings.recovery         start-up password, safe mode and System Restore values
#   settings.boot             how the PC is set to start (read-only boot settings)
#   settings.safeboot         what is allowed to run in safe mode
#   settings.encryption       drive encryption (protector TYPE names only)
#   settings.devices          devices switched off or removed
#   settings.recyclebin       what the chosen account's Recycle Bin shows was deleted
#
# It gathers FACTS only. What a value SHOULD be is judged in the main process.
# The contract for every field is src/main/scam/schema.js. No secret is read:
# a drive-encryption recovery key, a password or a product key never enters
# this script, and the settings table's one secret is tested by name only.
#
# Tested so far in a Linux container only: parsed, and run under PowerShell 7
# against the stubs in test/scam/ps-settings. Nothing has run on Windows yet.

$CollectorId      = 'settings'
$CollectorVersion = '0.1.0'

# The checks this script owns, in the order they run. The numbers repeat
# schema.js (CHECKS); test/scam/collect-settings.test.js compares them.
$CheckDefs = @(
  @{ id = 'settings.windows';          budgetMs = 5000;  maxRows = 1;    canBeEmpty = $false }
  @{ id = 'settings.defender';         budgetMs = 20000; maxRows = 1;    canBeEmpty = $false }
  @{ id = 'settings.exclusions';       budgetMs = 10000; maxRows = 500;  canBeEmpty = $true }
  @{ id = 'settings.defenderevents';   budgetMs = 20000; maxRows = 500;  canBeEmpty = $true }
  @{ id = 'settings.antivirus';        budgetMs = 10000; maxRows = 20;   canBeEmpty = $true; notApplicable = $true }
  @{ id = 'settings.antivirushistory'; budgetMs = 20000; maxRows = 50;   canBeEmpty = $true }
  @{ id = 'settings.update';           budgetMs = 5000;  maxRows = 13;   canBeEmpty = $false }
  @{ id = 'settings.services';         budgetMs = 20000; maxRows = 16;   canBeEmpty = $false }
  @{ id = 'settings.remote';           budgetMs = 5000;  maxRows = 7;    canBeEmpty = $false }
  @{ id = 'settings.firewall';         budgetMs = 15000; maxRows = 3;    canBeEmpty = $false }
  @{ id = 'settings.smartscreen';      budgetMs = 5000;  maxRows = 5;    canBeEmpty = $false }
  @{ id = 'settings.uac';              budgetMs = 5000;  maxRows = 5;    canBeEmpty = $false }
  @{ id = 'settings.lockin';           budgetMs = 10000; maxRows = 52;   canBeEmpty = $false }
  @{ id = 'settings.blockedtools';     budgetMs = 15000; maxRows = 300;  canBeEmpty = $true }
  @{ id = 'settings.winlogon';         budgetMs = 5000;  maxRows = 11;   canBeEmpty = $false }
  @{ id = 'settings.recovery';         budgetMs = 5000;  maxRows = 5;    canBeEmpty = $false }
  @{ id = 'settings.boot';             budgetMs = 15000; maxRows = 1;    canBeEmpty = $false }
  @{ id = 'settings.safeboot';         budgetMs = 10000; maxRows = 600;  canBeEmpty = $false }
  @{ id = 'settings.encryption';       budgetMs = 20000; maxRows = 30;   canBeEmpty = $true; notApplicable = $true }
  @{ id = 'settings.devices';          budgetMs = 30000; maxRows = 200;  canBeEmpty = $true }
  @{ id = 'settings.recyclebin';       budgetMs = 30000; maxRows = 1000; canBeEmpty = $true }
)

# Caps inside checks (the row caps are in the table above).
$AvHistoryMaxEvents = 5000   # Security Center events read for the antivirus history
$ServiceEventsMax   = 3000   # start-type-changed events read for settings.services
$DatesPerRowMax     = 50     # event dates kept on one row (the newest)
$DeviceEventsMax    = 2000   # device-deleted events read
$RecycleRecordMax   = 70000  # bytes read from one Recycle Bin record (a real one is under 600)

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

# ==== settings-table-begin ====
$SettingDefs = @(
  @{ id = 'update.pause-expiry'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseUpdatesExpiryTime'; secret = $false }
  @{ id = 'update.pause-start'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseUpdatesStartTime'; secret = $false }
  @{ id = 'update.pause-feature-start'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseFeatureUpdatesStartTime'; secret = $false }
  @{ id = 'update.pause-feature-end'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseFeatureUpdatesEndTime'; secret = $false }
  @{ id = 'update.pause-quality-start'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseQualityUpdatesStartTime'; secret = $false }
  @{ id = 'update.pause-quality-end'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseQualityUpdatesEndTime'; secret = $false }
  @{ id = 'update.policy-no-auto-update'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; value = 'NoAutoUpdate'; secret = $false }
  @{ id = 'update.policy-use-wu-server'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; value = 'UseWUServer'; secret = $false }
  @{ id = 'update.policy-wu-server'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'WUServer'; secret = $false }
  @{ id = 'update.policy-wu-status-server'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'WUStatusServer'; secret = $false }
  @{ id = 'update.policy-disable-access'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'DisableWindowsUpdateAccess'; secret = $false }
  @{ id = 'update.policy-no-internet-locations'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'DoNotConnectToWindowsUpdateInternetLocations'; secret = $false }
  @{ id = 'update.policy-disable-ux-access'; check = 'settings.update'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'SetDisableUXWUAccess'; secret = $false }
  @{ id = 'rdp.deny-connections'; check = 'settings.remote'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Terminal Server'; value = 'fDenyTSConnections'; secret = $false }
  @{ id = 'rdp.policy-deny-connections'; check = 'settings.remote'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services'; value = 'fDenyTSConnections'; secret = $false }
  @{ id = 'rdp.port'; check = 'settings.remote'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp'; value = 'PortNumber'; secret = $false }
  @{ id = 'rdp.network-level-auth'; check = 'settings.remote'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp'; value = 'UserAuthentication'; secret = $false }
  @{ id = 'rdp.service-dll'; check = 'settings.remote'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Services\TermService\Parameters'; value = 'ServiceDll'; secret = $false }
  @{ id = 'assist.allow-help'; check = 'settings.remote'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Remote Assistance'; value = 'fAllowToGetHelp'; secret = $false }
  @{ id = 'assist.allow-full-control'; check = 'settings.remote'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Remote Assistance'; value = 'fAllowFullControl'; secret = $false }
  @{ id = 'smartscreen.explorer'; check = 'settings.smartscreen'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer'; value = 'SmartScreenEnabled'; secret = $false }
  @{ id = 'smartscreen.policy'; check = 'settings.smartscreen'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\System'; value = 'EnableSmartScreen'; secret = $false }
  @{ id = 'smartscreen.edge-policy'; check = 'settings.smartscreen'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'SmartScreenEnabled'; secret = $false }
  @{ id = 'smartscreen.edge-policy'; check = 'settings.smartscreen'; scope = 'profile'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'SmartScreenEnabled'; secret = $false }
  @{ id = 'smartscreen.edge-user'; check = 'settings.smartscreen'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Edge\SmartScreenEnabled'; value = ''; secret = $false }
  @{ id = 'uac.enable-lua'; check = 'settings.uac'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'EnableLUA'; secret = $false }
  @{ id = 'uac.consent-admin'; check = 'settings.uac'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'ConsentPromptBehaviorAdmin'; secret = $false }
  @{ id = 'uac.consent-user'; check = 'settings.uac'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'ConsentPromptBehaviorUser'; secret = $false }
  @{ id = 'uac.secure-desktop'; check = 'settings.uac'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'PromptOnSecureDesktop'; secret = $false }
  @{ id = 'uac.remote-token-filter'; check = 'settings.uac'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'LocalAccountTokenFilterPolicy'; secret = $false }
  @{ id = 'lockin.task-manager'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableTaskMgr'; secret = $false }
  @{ id = 'lockin.task-manager'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableTaskMgr'; secret = $false }
  @{ id = 'lockin.registry-editor'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableRegistryTools'; secret = $false }
  @{ id = 'lockin.registry-editor'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableRegistryTools'; secret = $false }
  @{ id = 'lockin.lock-workstation'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableLockWorkstation'; secret = $false }
  @{ id = 'lockin.lock-workstation'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableLockWorkstation'; secret = $false }
  @{ id = 'lockin.change-password'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableChangePassword'; secret = $false }
  @{ id = 'lockin.change-password'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableChangePassword'; secret = $false }
  @{ id = 'lockin.fast-user-switching'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'HideFastUserSwitching'; secret = $false }
  @{ id = 'lockin.display-settings'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'NoDispCPL'; secret = $false }
  @{ id = 'lockin.display-settings'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'NoDispCPL'; secret = $false }
  @{ id = 'lockin.forced-wallpaper'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'Wallpaper'; secret = $false }
  @{ id = 'lockin.command-prompt'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\System'; value = 'DisableCMD'; secret = $false }
  @{ id = 'lockin.command-prompt'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Policies\Microsoft\Windows\System'; value = 'DisableCMD'; secret = $false }
  @{ id = 'lockin.run'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoRun'; secret = $false }
  @{ id = 'lockin.run'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoRun'; secret = $false }
  @{ id = 'lockin.control-panel'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoControlPanel'; secret = $false }
  @{ id = 'lockin.control-panel'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoControlPanel'; secret = $false }
  @{ id = 'lockin.folder-options'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFolderOptions'; secret = $false }
  @{ id = 'lockin.folder-options'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFolderOptions'; secret = $false }
  @{ id = 'lockin.desktop'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDesktop'; secret = $false }
  @{ id = 'lockin.desktop'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDesktop'; secret = $false }
  @{ id = 'lockin.shut-down'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoClose'; secret = $false }
  @{ id = 'lockin.shut-down'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoClose'; secret = $false }
  @{ id = 'lockin.log-off'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoLogoff'; secret = $false }
  @{ id = 'lockin.log-off'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoLogoff'; secret = $false }
  @{ id = 'lockin.start-menu-log-off'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'StartMenuLogOff'; secret = $false }
  @{ id = 'lockin.start-menu-log-off'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'StartMenuLogOff'; secret = $false }
  @{ id = 'lockin.search'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFind'; secret = $false }
  @{ id = 'lockin.search'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFind'; secret = $false }
  @{ id = 'lockin.right-click'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewContextMenu'; secret = $false }
  @{ id = 'lockin.right-click'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewContextMenu'; secret = $false }
  @{ id = 'lockin.taskbar-right-click'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoTrayContextMenu'; secret = $false }
  @{ id = 'lockin.taskbar-right-click'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoTrayContextMenu'; secret = $false }
  @{ id = 'lockin.windows-key'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoWinKeys'; secret = $false }
  @{ id = 'lockin.windows-key'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoWinKeys'; secret = $false }
  @{ id = 'lockin.hide-drives'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDrives'; secret = $false }
  @{ id = 'lockin.hide-drives'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDrives'; secret = $false }
  @{ id = 'lockin.block-drives'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewOnDrive'; secret = $false }
  @{ id = 'lockin.block-drives'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewOnDrive'; secret = $false }
  @{ id = 'lockin.taskbar-settings'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetTaskbar'; secret = $false }
  @{ id = 'lockin.taskbar-settings'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetTaskbar'; secret = $false }
  @{ id = 'lockin.settings-folders'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetFolders'; secret = $false }
  @{ id = 'lockin.settings-folders'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetFolders'; secret = $false }
  @{ id = 'lockin.disallow-run'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'DisallowRun'; secret = $false }
  @{ id = 'lockin.disallow-run'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'DisallowRun'; secret = $false }
  @{ id = 'lockin.restrict-run'; check = 'settings.lockin'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'RestrictRun'; secret = $false }
  @{ id = 'lockin.restrict-run'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'RestrictRun'; secret = $false }
  @{ id = 'lockin.keyboard-remap'; check = 'settings.lockin'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Keyboard Layout'; value = 'Scancode Map'; secret = $false }
  @{ id = 'lockin.swap-mouse'; check = 'settings.lockin'; scope = 'profile'; key = 'Control Panel\Mouse'; value = 'SwapMouseButtons'; secret = $false }
  @{ id = 'lockin.hide-icons'; check = 'settings.lockin'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; value = 'HideIcons'; secret = $false }
  @{ id = 'lockin.screensaver'; check = 'settings.lockin'; scope = 'profile'; key = 'Control Panel\Desktop'; value = 'SCRNSAVE.EXE'; secret = $false }
  @{ id = 'winlogon.shell'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'Shell'; secret = $false }
  @{ id = 'winlogon.userinit'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'Userinit'; secret = $false }
  @{ id = 'winlogon.user-shell'; check = 'settings.winlogon'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'Shell'; secret = $false }
  @{ id = 'winlogon.policy-shell'; check = 'settings.winlogon'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'Shell'; secret = $false }
  @{ id = 'winlogon.legal-caption'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'LegalNoticeCaption'; secret = $false }
  @{ id = 'winlogon.legal-text'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'LegalNoticeText'; secret = $false }
  @{ id = 'winlogon.legal-caption-old'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'LegalNoticeCaption'; secret = $false }
  @{ id = 'winlogon.legal-text-old'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'LegalNoticeText'; secret = $false }
  @{ id = 'winlogon.oem-phone'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\OEMInformation'; value = 'SupportPhone'; secret = $false }
  @{ id = 'winlogon.oem-url'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\OEMInformation'; value = 'SupportURL'; secret = $false }
  @{ id = 'winlogon.oem-maker'; check = 'settings.winlogon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\OEMInformation'; value = 'Manufacturer'; secret = $false }
  @{ id = 'recovery.syskey-mode'; check = 'settings.recovery'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\Lsa'; value = 'SecureBoot'; secret = $false }
  @{ id = 'recovery.safe-mode-shell'; check = 'settings.recovery'; scope = 'machine'; key = 'SYSTEM\CurrentControlSet\Control\SafeBoot'; value = 'AlternateShell'; secret = $false }
  @{ id = 'recovery.restore-policy-off'; check = 'settings.recovery'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows NT\SystemRestore'; value = 'DisableSR'; secret = $false }
  @{ id = 'recovery.restore-policy-config-off'; check = 'settings.recovery'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows NT\SystemRestore'; value = 'DisableConfig'; secret = $false }
  @{ id = 'recovery.restore-interval'; check = 'settings.recovery'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'; value = 'RPSessionInterval'; secret = $false }
)
# ==== settings-table-end ====

# Windows services whose start mode is reported (schema.js WATCHED_SERVICES, same order).
$WatchedServices = @('WinDefend', 'wscsvc', 'SecurityHealthService', 'mpssvc', 'BFE', 'wuauserv', 'UsoSvc', 'WaaSMedicSvc', 'BITS', 'EventLog', 'VSS', 'Schedule', 'TermService', 'RemoteRegistry', 'WinRM', 'sshd')
# Defender events read (schema.js DEFENDER_EVENT_IDS).
$DefenderEventIds = @(5001, 5004, 5007, 5010, 5012, 5013)

$out = New-Output
$Inv = [Globalization.CultureInfo]::InvariantCulture
$SinceXml = $Since.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", $Inv)

# A second-stage failure code (schema.js FAIL_CODES): Windows hides a list
# even from an administrator. Added here because the shared block above lists
# only the first-stage codes and must stay byte for byte the same.
$FailCodes = @($FailCodes) + @('hidden-by-policy')

# A 32-bit PowerShell on a 64-bit Windows is shown the 32-bit copy of
# HKEY_LOCAL_MACHINE\SOFTWARE, so the machine settings it reads are not the
# real ones. The app always starts the 64-bit PowerShell, so this should never
# happen; if it does, every registry check says so instead of passing.
# PROCESSOR_ARCHITEW6432 alone is not enough: on Windows on ARM an emulated
# x64 PowerShell may see it set to ARM64 while it is a 64-bit process with the
# real registry view [VERIFY on an ARM64 PC]. Only an x86 process counts.
$Wow64  = [bool]("$env:PROCESSOR_ARCHITEW6432") -and ("$env:PROCESSOR_ARCHITECTURE" -ieq 'x86')
$WowWhy = 'error: PowerShell ran as a 32-bit program on 64-bit Windows, so it was shown the 32-bit copy of the machine settings, which cannot be trusted'

# ---------- Native seams of this collector ----------
# The stub harness swaps each of these for a fake (by alias), so their bodies
# are parse-checked only until they run on a real Windows PC. Both only read.

# The boot settings of the running Windows, in the tool's read-only form
# (enumerate only). A native program: it is run with ErrorActionPreference
# 'Continue' so its error text does not throw, and its exit code is returned.
function Invoke-TmBcdEnum {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = @(& (JoinP $SysRoot 'System32\bcdedit.exe') /enum '{current}' 2>&1 | ForEach-Object { "$_" })
    return @{ code = $LASTEXITCODE; lines = $lines }
  } finally { $ErrorActionPreference = $old }
}

# The bytes of a file, opened for reading only and without stopping Windows
# from writing to it. A file longer than $maxBytes gives its last $maxBytes
# and cut = true. (The same as the function of this name in collect-new.ps1.)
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
function Find-Def { param([string]$id)
  foreach ($d in $CheckDefs) { if ($d.id -eq $id) { return $d } }
  throw ('No check called ' + $id + ' in this script.')
}
# The full registry name for display: HKLM\ and HKU\ written out.
function FullReg { param([string]$p)
  if ($p.StartsWith('HKLM\')) { return 'HKEY_LOCAL_MACHINE\' + $p.Substring(5) }
  if ($p.StartsWith('HKU\')) { return 'HKEY_USERS\' + $p.Substring(4) }
  return $p
}
function Test-HasValue { param($key, [string]$name)
  if ($null -eq $key) { return $false }
  foreach ($n in @($key.GetValueNames())) { if ("$n" -ieq $name) { return $true } }
  return $false
}
# true / false / null from a cmdlet's answer. Text "False" is false (a plain
# [bool] cast would call any text true).
function Bool { param($v)
  if ($null -eq $v) { return $null }
  if ($v -is [bool]) { return $v }
  $s = "$v"
  if ($s -eq 'True' -or $s -eq '1') { return $true }
  if ($s -eq 'False' -or $s -eq '0') { return $false }
  return $null
}
# A number or null. Whole numbers leave as whole numbers.
function Num { param($v)
  if ($null -eq $v) { return $null }
  $d = 0.0
  if (-not [double]::TryParse("$v", [Globalization.NumberStyles]::Float, $Inv, [ref]$d)) { return $null }
  if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return $null }
  if ([Math]::Floor($d) -eq $d -and [Math]::Abs($d) -lt 9e15) { return [long]$d }
  return $d
}
# A registry number that Windows stores unsigned (a DWORD) but .NET hands back signed.
function Get-ValUnsigned { param($key, [string]$name)
  $v = Get-ValNumber $key $name
  if ($null -eq $v) { return $null }
  if ($v -lt 0 -and $v -ge -2147483648) { $v = $v + 4294967296 }
  return [long]$v
}
# Text from bytes: a byte-order mark decides; without one, text with a zero in
# every second byte is two-byte text, anything else UTF-8.
function ConvertFrom-TmBytes { param([byte[]]$b)
  if ($null -eq $b -or $b.Length -eq 0) { return '' }
  if ($b.Length -ge 2 -and $b[0] -eq 0xFF -and $b[1] -eq 0xFE) { return [Text.Encoding]::Unicode.GetString($b, 2, $b.Length - 2) }
  if ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) { return [Text.Encoding]::UTF8.GetString($b, 3, $b.Length - 3) }
  $n = [Math]::Min($b.Length, 400)
  $zeros = 0
  for ($i = 1; $i -lt $n; $i += 2) { if ($b[$i] -eq 0) { $zeros++ } }
  if ($n -ge 8 -and ($zeros * 4) -ge $n) { return [Text.Encoding]::Unicode.GetString($b) }
  return [Text.Encoding]::UTF8.GetString($b)
}
# Out of time, tested between items. Unlike Test-Stop it does not stop at the
# row cap, so a loop can go on working out how far back its source reaches.
function Test-OutOfTime {
  if ($script:Watch.ElapsedMilliseconds -gt $script:Budget) { $script:TimedOut = $true; return $true }
  return $false
}

# ---------- Event logs ----------
# Always by event number and XPath, never by the event's message text.
# Events from one log, newest first. "None found" is an empty list; any other
# trouble is thrown to the caller.
function Get-Events { param([string]$log, [string]$xpath, [int]$max)
  try { return @(Get-WinEvent -LogName $log -FilterXPath $xpath -MaxEvents $max) }
  catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
  return @()
}
# The same, oldest first: used where the events nearest the chosen date are
# the ones that matter, so a cap drops the newest, never those.
function Get-EventsOldest { param([string]$log, [string]$xpath, [int]$max)
  try { return @(Get-WinEvent -LogName $log -FilterXPath $xpath -MaxEvents $max -Oldest) }
  catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
  return @()
}
# The time of the oldest event still in a log: how far back it reaches.
function Get-OldestUtc { param([string]$log)
  try {
    $e = @(Get-WinEvent -LogName $log -MaxEvents 1 -Oldest)
    if ($e.Count -gt 0) { return (Utc $e[0].TimeCreated) }
  } catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
  return $null
}
# A log that is not there is "Windows was not keeping this record", not "nothing in it".
function Get-LogFailText { param($err, [string]$what)
  if ("$($err.FullyQualifiedErrorId)" -like 'NoMatchingLogsFound*') { return ('source-off: ' + $what + ' does not exist or is switched off on this PC') }
  return (Get-FailText $err $what)
}
# The event's named data fields, from its XML (names are not translated).
function Get-EventFields { param($ev)
  $h = @{}
  try {
    $x = [xml]$ev.ToXml()
    foreach ($d in @($x.GetElementsByTagName('Data'))) {
      $n = $d.GetAttribute('Name')
      if ($n) { $h[$n] = $d.InnerText }
    }
  } catch { }
  return $h
}
# One of the event's data fields by position, as text, or null.
function Get-EventProp { param($ev, [int]$i)
  try {
    $p = @($ev.Properties)
    if ($i -lt $p.Count -and $null -ne $p[$i].Value) { return (Str "$($p[$i].Value)") }
  } catch { }
  return $null
}

# ---------- One registry value per setting (schema.js SETTINGS) ----------
# Exactly one row for every entry and scope of a check, the value there or
# not. The one secret (a stored password) is tested with GetValueNames only:
# its value is never asked for, so it cannot reach the output or a log.
$script:KeyCache = @{}
function Get-SettingKey { param([string]$path)
  if ($script:KeyCache.ContainsKey($path)) { return $script:KeyCache[$path] }
  $k = Open-Key $path
  $script:KeyCache[$path] = $k
  return $k
}
function Get-KindName { param($kind)
  switch ("$kind") {
    'DWord'        { return 'dword' }
    'QWord'        { return 'qword' }
    'String'       { return 'string' }
    'ExpandString' { return 'expand-string' }
    'MultiString'  { return 'multi-string' }
    'Binary'       { return 'binary' }
  }
  return 'other'
}
function Read-Setting { param($d)
  $root = 'HKLM\'
  if ($d.scope -eq 'profile') { $root = 'HKU\' + $Sid + '\' }
  $row = [ordered]@{ settingId = $d.id; scope = $d.scope; present = $false; valueKind = $null; number = $null; text = $null; textCut = $false; dates = @() }
  $key = Get-SettingKey ($root + $d.key)
  if ($null -eq $key) { return $row }
  $dates = New-Object System.Collections.ArrayList
  Add-Date $dates (Get-KeyTime $key) 'reg-key-lastwrite'
  $row.dates = @($dates.ToArray())
  $name = "$($d.value)"
  if (-not (Test-HasValue $key $name)) { return $row }
  $row.present = $true
  $kind = Get-KindName ($key.GetValueKind($name))
  $row.valueKind = $kind
  if ($d.secret) { return $row }
  $v = Get-Val $key $name
  switch ($kind) {
    'dword' {
      $n = [long]$v
      if ($n -lt 0) { $n = $n + 4294967296 }
      $row.number = $n
    }
    'qword' { $row.number = [long]$v }
    'binary' {
      $b = [byte[]]$v
      $row.number = [long]$b.Length
      $take = [Math]::Min($b.Length, 512)
      if ($take -gt 0) { $row.text = [BitConverter]::ToString($b, 0, $take).Replace('-', '') } else { $row.text = '' }
      $row.textCut = [bool]($b.Length -gt 512)
    }
    'multi-string' {
      $t = (@($v) | ForEach-Object { "$_" }) -join "`n"
      if ($t.Length -gt 4096) { $t = $t.Substring(0, 4096); $row.textCut = $true }
      $row.text = $t
    }
    'other' { }
    default {
      $t = "$v"
      if ($t.Length -gt 4096) { $t = $t.Substring(0, 4096); $row.textCut = $true }
      $row.text = $t
    }
  }
  return $row
}
# Every row of one settings check. A setting of the chosen account cannot be
# read while that account is not signed in: its row is left out (never
# written as "not there") and the check fails with hive-not-loaded.
function Add-SettingRows { param([string]$checkId)
  if ($Wow64) { Set-Fail $WowWhy }
  $hiveSaid = $false
  foreach ($d in $SettingDefs) {
    if ($d.check -ne $checkId) { continue }
    if (Test-Stop) { break }
    if ($d.scope -eq 'profile' -and -not $HiveLoaded) {
      if (-not $hiveSaid) { Set-Fail $HiveWhy; $hiveSaid = $true }
      continue
    }
    $row = $null
    try { $row = Read-Setting $d } catch { Set-Fail (Get-FailText $_ ('the setting ' + $d.id)); continue }
    Add-Row $row
  }
}

# ---------- Microsoft Defender's answers, asked once ----------
$script:MpPref = $null; $script:MpPrefWhy = $null; $script:MpPrefTried = $false
function Get-MpPrefOnce {
  if (-not $script:MpPrefTried) {
    $script:MpPrefTried = $true
    if (-not (Get-Command -Name Get-MpPreference -ErrorAction SilentlyContinue)) { $script:MpPrefWhy = 'its PowerShell commands are not on this PC' }
    else {
      try { $script:MpPref = Get-MpPreference }
      catch { $script:MpPref = $null; $script:MpPrefWhy = 'it did not answer (' + (Get-FailCode $_) + ')' }
      if ($null -eq $script:MpPref -and -not $script:MpPrefWhy) { $script:MpPrefWhy = 'it gave no answer' }
    }
  }
  return $script:MpPref
}
$DefenderKey = 'HKLM\SOFTWARE\Microsoft\Windows Defender'
$DefenderPolicyKey = 'HKLM\SOFTWARE\Policies\Microsoft\Windows Defender'
# "Hide exclusions from local administrators": the Group Policy value, or the
# same setting pushed by device management (both places are VERIFY).
function Get-HideExclusionsPolicy {
  foreach ($p in @(($DefenderPolicyKey + '\Exclusions'), 'HKLM\SOFTWARE\Microsoft\PolicyManager\current\device\Defender')) {
    $k = Open-Key $p
    if ($k -and (Test-HasValue $k 'HideExclusionsFromLocalAdmins')) { return (Get-ValUnsigned $k 'HideExclusionsFromLocalAdmins') }
  }
  return $null
}
$ExclusionKinds = @(
  @{ kind = 'path';      pref = 'ExclusionPath';      reg = 'Paths' }
  @{ kind = 'process';   pref = 'ExclusionProcess';   reg = 'Processes' }
  @{ kind = 'extension'; pref = 'ExclusionExtension'; reg = 'Extensions' }
  @{ kind = 'ip';        pref = 'ExclusionIpAddress'; reg = 'IpAddresses' }
)

# ======================================================================
# The checks
# ======================================================================

# ---------- settings.windows ----------
# Facts only (CR-05). Whether this Windows still gets security fixes is worked
# out in the main process. ProductName still says "Windows 10" on Windows 11.
$script:InstallType = $null
Invoke-Check (Find-Def 'settings.windows') {
  if ($Wow64) { Set-Fail $WowWhy }
  $k = Open-Key 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  if (-not $k) { Set-Fail 'canary-failed: Windows'' own version key was not there'; return }
  $buildText = Get-ValText $k 'CurrentBuildNumber'
  if ("$buildText" -notmatch '^[0-9]{1,9}$') { Set-Fail 'error: Windows did not give its build number, so which Windows this is could not be told'; return }
  $build = [int]$buildText
  $script:InstallType = Get-ValText $k 'InstallationType'
  $row = [ordered]@{
    productName = Get-ValText $k 'ProductName'; editionId = Get-ValText $k 'EditionID'; displayVersion = Get-ValText $k 'DisplayVersion'
    build = $build; updateRevision = Get-ValUnsigned $k 'UBR'; installationType = $script:InstallType
    sMode = $null; smartAppControl = $null; esuEligibility = $null; dates = @()
  }
  # S mode and Smart App Control (CR-07): absent = not known, never "off".
  Invoke-Part 'S mode and Smart App Control' {
    $ci = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy'
    if ($ci) {
      $dates = New-Object System.Collections.ArrayList
      Add-Date $dates (Get-KeyTime $ci) 'reg-key-lastwrite'
      $row.dates = @($dates.ToArray())
      $sku = Get-ValUnsigned $ci 'SkuPolicyRequired'
      if ($sku -eq 1) { $row.sMode = $true } elseif ($sku -eq 0) { $row.sMode = $false }
      $sac = Get-ValUnsigned $ci 'VerifiedAndReputablePolicyState'
      if ($sac -eq 0) { $row.smartAppControl = 'off' } elseif ($sac -eq 1) { $row.smartAppControl = 'enforce' } elseif ($sac -eq 2) { $row.smartAppControl = 'evaluation' }
    }
  }
  # The extended-updates hint matters on Windows 10 only, and lives in the account's own hive.
  if ($build -lt 22000) {
    if ($HiveLoaded) {
      Invoke-Part 'the extended security updates hint' {
        $ek = Open-Key ('HKU\' + $Sid + '\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Windows\ConsumerESU')
        if ($ek) { $row.esuEligibility = Get-ValUnsigned $ek 'ESUEligibility' }
      }
    } else { Set-Fail $HiveWhy }
  }
  Add-Row $row
}

# ---------- settings.defender ----------
# Defender's own answers where it gives them. When it will not answer
# (removed, broken, or another antivirus in charge) the row says statusRead
# false and every status field is null: "could not read", never "off".
Invoke-Check (Find-Def 'settings.defender') {
  if ($Wow64) { Set-Fail $WowWhy }
  $row = [ordered]@{
    statusRead = $false; serviceEnabled = $null; antivirusEnabled = $null; realTimeProtection = $null; behaviourMonitor = $null
    downloadScanning = $null; tamperProtection = $null; runningMode = $null; signatureAgeDays = $null
    prefRealTimeOff = $null; prefUnwantedAppBlocking = $null
    policyDisableAntiSpyware = $null; policyRealTimeOff = $null; policyHideExclusions = $null
  }
  $st = $null
  if (Get-Command -Name Get-MpComputerStatus -ErrorAction SilentlyContinue) {
    try { $st = Get-MpComputerStatus }
    catch { $st = $null; Note 'settings.defender' ('Microsoft Defender did not answer when asked for its status (' + (Get-FailCode $_) + '). Another antivirus may be in charge, or Defender is switched off or broken.') }
  } else {
    Note 'settings.defender' 'Microsoft Defender''s PowerShell commands are not on this PC, so its status could not be asked for.'
  }
  if ($st) {
    $row.statusRead         = $true
    $row.serviceEnabled     = Bool $st.AMServiceEnabled
    $row.antivirusEnabled   = Bool $st.AntivirusEnabled
    $row.realTimeProtection = Bool $st.RealTimeProtectionEnabled
    $row.behaviourMonitor   = Bool $st.BehaviorMonitorEnabled
    $row.downloadScanning   = Bool $st.IoavProtectionEnabled
    $row.tamperProtection   = Bool $st.IsTamperProtected
    $row.runningMode        = Str $st.AMRunningMode
    $row.signatureAgeDays   = Num $st.AntivirusSignatureAge
  }
  $pref = Get-MpPrefOnce
  if ($pref) {
    $row.prefRealTimeOff = Bool $pref.DisableRealtimeMonitoring
    $row.prefUnwantedAppBlocking = Num $pref.PUAProtection
    if ($st) { Note 'settings.defender' 'Read from Defender''s own answers (its status and its settings).' }
    else { Note 'settings.defender' 'Defender''s settings were read from its own answer; its status could not be.' }
  } else {
    # Fallback: Defender's own settings as it keeps them in the registry [OWN; VERIFY].
    Note 'settings.defender' ('Defender''s settings were read from the registry, because ' + $script:MpPrefWhy + '.')
    try {
      $rt = Open-Key ($DefenderKey + '\Real-Time Protection')
      if ($rt -and (Test-HasValue $rt 'DisableRealtimeMonitoring')) { $row.prefRealTimeOff = [bool]((Get-ValUnsigned $rt 'DisableRealtimeMonitoring') -eq 1) }
      $dk = Open-Key $DefenderKey
      if ($dk -and (Test-HasValue $dk 'PUAProtection')) { $row.prefUnwantedAppBlocking = Get-ValUnsigned $dk 'PUAProtection' }
    } catch { Note 'settings.defender' ('Defender''s settings could not be read from the registry either (' + (Get-FailCode $_) + '), so they are not known.') }
  }
  # Policies: raw numbers, null = not set.
  Invoke-Part 'Defender''s policies' {
    $pk = Open-Key $DefenderPolicyKey
    if ($pk -and (Test-HasValue $pk 'DisableAntiSpyware')) { $row.policyDisableAntiSpyware = Get-ValUnsigned $pk 'DisableAntiSpyware' }
    $prt = Open-Key ($DefenderPolicyKey + '\Real-Time Protection')
    if ($prt -and (Test-HasValue $prt 'DisableRealtimeMonitoring')) { $row.policyRealTimeOff = Get-ValUnsigned $prt 'DisableRealtimeMonitoring' }
    $row.policyHideExclusions = Get-HideExclusionsPolicy
  }
  Add-Row $row
}

# ---------- settings.exclusions ----------
# Defender's own list (Get-MpPreference, else its registry key) and the policy
# list. With "hide exclusions from administrators" on, Windows shows neither
# Get-MpPreference nor the registry the list: the check is then failed with
# hidden-by-policy, never empty. The date on a row is the last write of the
# registry key of that KIND, so it says "an exclusion of this kind changed at
# or after", not which one; settings.defenderevents gives firm times.
Invoke-Check (Find-Def 'settings.exclusions') {
  if ($Wow64) { Set-Fail $WowWhy }
  $hidden = $false
  $seen = @{}
  $script:PolicyHideNow = $null
  Invoke-Part 'the policy that hides exclusions' { $script:PolicyHideNow = Get-HideExclusionsPolicy }
  $policyHide = $script:PolicyHideNow
  $kindTime = {
    param([string]$reg)
    $t = $null
    try {
      $kk = Open-Key ($DefenderKey + '\Exclusions\' + $reg)
      if ($kk) { $t = Get-KeyTime $kk }
    } catch { $t = $null }
    return $t
  }
  $addRow = {
    param([string]$kind, [string]$source, [string]$value, $when)
    $id = $kind + '|' + $source + '|' + $value.ToLowerInvariant()
    if ($seen.ContainsKey($id)) { return }
    $seen[$id] = $true
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $when 'reg-key-lastwrite'
    Add-Row ([ordered]@{ kind = $kind; source = $source; value = (Cut $value 32767); dates = @($dates.ToArray()) })
  }
  $pref = Get-MpPrefOnce
  if ($pref) {
    foreach ($ek in $ExclusionKinds) {
      $when = & $kindTime $ek.reg
      foreach ($v in @($pref.($ek.pref))) {
        $t = Str $v
        if (-not $t) { continue }
        # What Get-MpPreference shows in place of a hidden list.
        if ($t -like 'N/A*') { $hidden = $true; continue }
        & $addRow $ek.kind 'preference' $t $when
      }
    }
    Note 'settings.exclusions' 'Defender''s own list was read from its own answer (Get-MpPreference).'
  } else {
    Note 'settings.exclusions' ('Defender''s own list was read from the registry, because ' + $script:MpPrefWhy + '.')
    foreach ($ek in $ExclusionKinds) {
      Invoke-Part ('Defender''s own list of ' + $ek.kind + ' exclusions') {
        $kk = Open-Key ($DefenderKey + '\Exclusions\' + $ek.reg)
        if ($kk) {
          $when = Get-KeyTime $kk
          foreach ($n in @($kk.GetValueNames())) { $t = Str $n; if ($t) { & $addRow $ek.kind 'preference' $t $when } }
        }
      }
    }
  }
  foreach ($ek in $ExclusionKinds) {
    Invoke-Part ('the policy list of ' + $ek.kind + ' exclusions') {
      $kk = Open-Key ($DefenderPolicyKey + '\Exclusions\' + $ek.reg)
      if ($kk) {
        $when = Get-KeyTime $kk
        foreach ($n in @($kk.GetValueNames())) { $t = Str $n; if ($t) { & $addRow $ek.kind 'policy' $t $when } }
      }
    }
  }
  if ($hidden -or $policyHide -eq 1) {
    Set-Fail 'hidden-by-policy: Windows is set to hide Microsoft Defender''s exclusion list, even from an administrator, so it could not be read; whatever is on it still applies'
  }
}

# ---------- settings.defenderevents ----------
# Defender's own log since the chosen date. For 5007 the old and new value are
# the event's named data fields; they hold a registry path, so an added
# exclusion shows as "...\Exclusions\Paths\<folder>" with a real time.
$DefenderLog = 'Microsoft-Windows-Windows Defender/Operational'
Invoke-Check (Find-Def 'settings.defenderevents') {
  try {
    $script:Coverage = Get-OldestUtc $DefenderLog
    $ids = (@($DefenderEventIds) | ForEach-Object { 'EventID=' + $_ }) -join ' or '
    $xp = "*[System[($ids) and TimeCreated[@SystemTime>='$SinceXml']]]"
    foreach ($e in @(Get-Events $DefenderLog $xp ($script:MaxRows + 1))) {
      if (Test-Stop) { break }
      $id = [int]$e.Id
      if ($DefenderEventIds -notcontains $id) { continue }
      $old = $null; $new = $null
      if ($id -eq 5007) {
        $f = Get-EventFields $e
        if ($f.ContainsKey('Old Value')) { $old = Str (Cut $f['Old Value'] 32767) }
        if ($f.ContainsKey('New Value')) { $new = Str (Cut $f['New Value'] 32767) }
      }
      $dates = New-Object System.Collections.ArrayList
      Add-Date $dates $e.TimeCreated 'event-time'
      Add-Row ([ordered]@{ eventId = $id; oldValue = $old; newValue = $new; dates = @($dates.ToArray()) })
    }
  } catch { Set-Fail (Get-LogFailText $_ 'Defender''s own log') }
}

# ---------- settings.antivirus ----------
# Products registered with Windows Security Center. Windows Server has no
# Security Center, so there the check does not apply.
Invoke-Check (Find-Def 'settings.antivirus') {
  if ("$script:InstallType" -like 'Server*') { Set-NotApplicable 'Windows Security Center is not part of Windows Server'; return }
  foreach ($p in @(Get-CimInstance -Namespace 'root\SecurityCenter2' -ClassName AntiVirusProduct -OperationTimeoutSec $CimTimeoutSec)) {
    if (Test-Stop) { break }
    $name = Str $p.displayName
    if (-not $name) { continue }
    Add-Row ([ordered]@{
      displayName  = $name
      instanceGuid = Str $p.instanceGuid
      productState = Num $p.productState
      productExe   = Str $p.pathToSignedProductExe
      reportingExe = Str $p.pathToSignedReportingExe
    })
  }
}

# ---------- settings.antivirushistory ----------
# Every antivirus NAME in Security Center's event 15, with how many events and
# the first and last of them. The name is the event's first data field. Some
# products write the event every few minutes, so only the newest
# $AvHistoryMaxEvents are read; past that the check is marked truncated.
Invoke-Check (Find-Def 'settings.antivirushistory') {
  try {
    $script:Coverage = Get-OldestUtc 'Application'
    $evs = @(Get-Events 'Application' "*[System[Provider[@Name='SecurityCenter'] and (EventID=15)]]" ($AvHistoryMaxEvents + 1))
    $cut = $evs.Count -gt $AvHistoryMaxEvents
    if ($cut) { $evs = @($evs[0..($AvHistoryMaxEvents - 1)]) }
    $byName = [ordered]@{}
    foreach ($e in $evs) {
      if (Test-OutOfTime) { break }
      $name = Get-EventProp $e 0
      if (-not $name) { continue }
      $k = $name.ToLowerInvariant()
      $t = $e.TimeCreated
      if (-not $byName.Contains($k)) { $byName[$k] = @{ name = $name; n = 0; first = $t; last = $t } }
      $x = $byName[$k]
      $x.n = $x.n + 1
      if ($t -lt $x.first) { $x.first = $t }
      if ($t -gt $x.last) { $x.last = $t }
    }
    foreach ($k in @($byName.Keys)) {
      if (Test-Stop) { break }
      $x = $byName[$k]
      $dates = New-Object System.Collections.ArrayList
      Add-Date $dates $x.first 'event-time'
      if ($x.last -ne $x.first) { Add-Date $dates $x.last 'event-time' }
      Add-Row ([ordered]@{ productName = (Cut $x.name 32767); events = [long]$x.n; dates = @($dates.ToArray()) })
    }
    if ($cut) {
      $script:Truncated = $true
      Note 'settings.antivirushistory' ("Only the newest $AvHistoryMaxEvents Security Center events were read, so an antivirus seen only before them is not listed.")
    }
  } catch { Set-Fail (Get-LogFailText $_ 'the Application log') }
}

# ---------- settings.update ----------
Invoke-Check (Find-Def 'settings.update') { Add-SettingRows 'settings.update' }

# ---------- settings.services ----------
# One row for every watched service, installed or not. Start mode from the
# service's own key; running or not from WMI; dates from System event 7040
# ("start type changed"), matched on the event's service-NAME field (the
# fourth, "param4" [VERIFY]), never its text. The key's last-write time is not
# used: Defender's own updates rewrite it.
Invoke-Check (Find-Def 'settings.services') {
  if ($Wow64) { Set-Fail $WowWhy }
  $state = @{}
  $wmiOk = $false
  try {
    foreach ($s in @(Get-CimInstance -ClassName Win32_Service -Property Name, State -OperationTimeoutSec $CimTimeoutSec)) {
      $n = Str $s.Name
      if ($n) { $state[$n.ToLowerInvariant()] = "$($s.State)" }
    }
    $wmiOk = $true
  } catch { Set-Fail (Get-FailText $_ 'whether each service is running') }
  $changes = @{}
  $seenEv = @{}
  try {
    $logOldest = Get-OldestUtc 'System'
    $script:Coverage = $logOldest
    # Two reads, so a noisy service cannot push the others out:
    # (1) every change since the chosen date, oldest first (the ones nearest
    #     the scam are kept if the cap is reached, and the check is then
    #     marked cut short);
    # (2) the newest changes in the whole log, to date a change made before
    #     the chosen date. If (2) is capped, the check only claims to reach
    #     back to the oldest event (2) read, or the chosen date if that is
    #     earlier and (1) was complete.
    $svcXp = "*[System[Provider[@Name='Service Control Manager'] and (EventID=7040)]]"
    $svcXpSince = "*[System[Provider[@Name='Service Control Manager'] and (EventID=7040) and TimeCreated[@SystemTime>='$SinceXml']]]"
    $inWin = @(Get-EventsOldest 'System' $svcXpSince ($ServiceEventsMax + 1))
    $winCut = $false
    if ($inWin.Count -gt $ServiceEventsMax) {
      $inWin = @($inWin[0..($ServiceEventsMax - 1)])
      $winCut = $true
      $script:Truncated = $true
      Note 'settings.services' ("Only the first $ServiceEventsMax start-type changes since the chosen date were read, so later changes are not dated.")
    }
    $evs = @(Get-Events 'System' $svcXp ($ServiceEventsMax + 1))
    if ($evs.Count -gt $ServiceEventsMax) {
      $evs = @($evs[0..($ServiceEventsMax - 1)])
      Note 'settings.services' ("Only the newest $ServiceEventsMax start-type changes were read, so older changes are not dated.")
      $oldestRead = Utc $evs[$evs.Count - 1].TimeCreated
      if (-not $winCut -and $oldestRead -and $oldestRead -gt $SinceXml) { $script:Coverage = $SinceXml }
      elseif ($oldestRead) { $script:Coverage = $oldestRead }
    }
    foreach ($e in @($inWin + $evs)) {
      if (Test-OutOfTime) { break }
      $f = Get-EventFields $e
      $svc = $null
      if ($f.ContainsKey('param4')) { $svc = Str $f['param4'] }
      if (-not $svc) { $svc = Get-EventProp $e 3 }
      if (-not $svc) { continue }
      $k = $svc.ToLowerInvariant()
      # The two reads overlap: one event is counted once.
      $evKey = "$($e.RecordId)|$(Utc $e.TimeCreated)|$k"
      if ($seenEv.ContainsKey($evKey)) { continue }
      $seenEv[$evKey] = $true
      if (-not $changes.ContainsKey($k)) { $changes[$k] = New-Object System.Collections.ArrayList }
      if ($changes[$k].Count -lt $DatesPerRowMax) { Add-Date $changes[$k] $e.TimeCreated 'event-time' }
    }
  } catch { Set-Fail (Get-LogFailText $_ 'the System log') }
  foreach ($name in $WatchedServices) {
    if ($script:TimedOut -or (Test-OutOfTime)) { break }
    $k = $name.ToLowerInvariant()
    $row = [ordered]@{ name = $name; installed = $false; state = $null; startMode = $null; delayedStart = $null; dates = @() }
    if ($changes.ContainsKey($k)) { $row.dates = @($changes[$k].ToArray()) }
    try {
      $sk = Open-Key ('HKLM\SYSTEM\CurrentControlSet\Services\' + $name)
      if ($sk) {
        $row.installed = $true
        $row.startMode = Get-StartMode (Get-ValUnsigned $sk 'Start')
        $row.delayedStart = [bool]((Get-ValUnsigned $sk 'DelayedAutostart') -eq 1)
        if ($wmiOk -and $state.ContainsKey($k)) {
          switch ($state[$k]) { 'Running' { $row.state = 'running' } 'Stopped' { $row.state = 'stopped' } default { $row.state = 'other' } }
        }
      }
    } catch { Set-Fail (Get-FailText $_ ('the service ' + $name)); continue }
    Add-Row $row
  }
}

# ---------- settings.remote ----------
Invoke-Check (Find-Def 'settings.remote') { Add-SettingRows 'settings.remote' }

# ---------- settings.firewall ----------
# The three profiles as Windows applies them (the active store, policy
# included). The date is the last write of the profile's registry key. If the
# firewall commands do not answer, the registry is read instead and a note
# says so [OWN; VERIFY].
$FirewallProfiles = @(
  @{ name = 'domain';  ps = 'Domain';  reg = 'DomainProfile' }
  @{ name = 'private'; ps = 'Private'; reg = 'StandardProfile' }
  @{ name = 'public';  ps = 'Public';  reg = 'PublicProfile' }
)
function Get-FirewallAction { param($v)
  switch ("$v") { 'Block' { return 'block' } 'Allow' { return 'allow' } 'NotConfigured' { return 'not-configured' } '1' { return 'block' } '0' { return 'allow' } }
  return $null
}
Invoke-Check (Find-Def 'settings.firewall') {
  if ($Wow64) { Set-Fail $WowWhy }
  $byName = @{}
  $fromCmd = $false
  if (Get-Command -Name Get-NetFirewallProfile -ErrorAction SilentlyContinue) {
    try {
      foreach ($p in @(Get-NetFirewallProfile -PolicyStore ActiveStore)) { $byName[("$($p.Name)").ToLowerInvariant()] = $p }
      $fromCmd = $true
    } catch { Note 'settings.firewall' ('The firewall did not answer when asked for its profiles (' + (Get-FailCode $_) + '), so they were read from the registry.') }
  } else {
    Note 'settings.firewall' 'The firewall''s PowerShell commands are not on this PC, so its profiles were read from the registry.'
  }
  foreach ($fp in $FirewallProfiles) {
    $row = [ordered]@{ profile = $fp.name; enabled = $null; inbound = $null; outbound = $null; dates = @() }
    try {
      $base = 'HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\' + $fp.reg
      $k = Open-Key $base
      if ($k) {
        $dates = New-Object System.Collections.ArrayList
        Add-Date $dates (Get-KeyTime $k) 'reg-key-lastwrite'
        $row.dates = @($dates.ToArray())
      }
      if ($fromCmd) {
        $p = $byName[$fp.ps.ToLowerInvariant()]
        if ($p) {
          $row.enabled = Bool ("$($p.Enabled)")
          $row.inbound = Get-FirewallAction $p.DefaultInboundAction
          $row.outbound = Get-FirewallAction $p.DefaultOutboundAction
        } else { Set-Fail ('error: Windows gave no settings for the ' + $fp.name + ' firewall profile') }
      } else {
        # A policy value wins over the local one.
        $pol = Open-Key ('HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\' + $fp.reg)
        foreach ($src in @($k, $pol)) {
          if (-not $src) { continue }
          if (Test-HasValue $src 'EnableFirewall') { $row.enabled = Bool (Get-ValUnsigned $src 'EnableFirewall') }
          if (Test-HasValue $src 'DefaultInboundAction') { $row.inbound = Get-FirewallAction (Get-ValUnsigned $src 'DefaultInboundAction') }
          if (Test-HasValue $src 'DefaultOutboundAction') { $row.outbound = Get-FirewallAction (Get-ValUnsigned $src 'DefaultOutboundAction') }
        }
        if ($k -and $null -eq $row.inbound) { $row.inbound = 'not-configured' }
        if ($k -and $null -eq $row.outbound) { $row.outbound = 'not-configured' }
        if (-not $k) { Set-Fail ('error: the ' + $fp.name + ' firewall profile''s settings were not in the registry') }
      }
    } catch { Set-Fail (Get-FailText $_ ('the ' + $fp.name + ' firewall profile')) }
    Add-Row $row
  }
}

# ---------- settings.smartscreen, settings.uac, settings.lockin ----------
Invoke-Check (Find-Def 'settings.smartscreen') { Add-SettingRows 'settings.smartscreen' }
Invoke-Check (Find-Def 'settings.uac') { Add-SettingRows 'settings.uac' }
Invoke-Check (Find-Def 'settings.lockin') { Add-SettingRows 'settings.lockin' }

# ---------- settings.blockedtools ----------
# Programs that cannot start, or start another program instead:
#   a "debugger" set on a program name (every subkey, 64- and 32-bit views),
#   a program started when another exits (SilentProcessExit),
#   the DisallowRun / RestrictRun lists, for the PC and the chosen account.
# Process Explorer and some developer tools set a debugger on purpose: shown,
# not judged here.
$IfeoRoots = @(
  'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options'
  'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows NT\CurrentVersion\Image File Execution Options'
)
$ExitMonitorRoots = @(
  'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SilentProcessExit'
  'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows NT\CurrentVersion\SilentProcessExit'
)
Invoke-Check (Find-Def 'settings.blockedtools') {
  if ($Wow64) { Set-Fail $WowWhy }
  $seen = @{}
  $add = {
    param([string]$kind, [string]$scope, [string]$location, [string]$target, $command, $key)
    $id = ($kind + '|' + $scope + '|' + $location + '|' + $target).ToLowerInvariant()
    if ($seen.ContainsKey($id)) { return }
    $seen[$id] = $true
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates (Get-KeyTime $key) 'reg-key-lastwrite'
    Add-Row ([ordered]@{ kind = $kind; scope = $scope; location = (FullReg $location); target = (Cut $target 32767); command = $command; dates = @($dates.ToArray()) })
  }
  $walk = {
    param([string]$root, [string]$valueName, [string]$kind)
    $k = Open-Key $root
    if (-not $k) { return }
    $unread = 0; $unreadWhy = $null
    foreach ($sub in @($k.GetSubKeyNames())) {
      if (Test-OutOfTime) { break }
      $sk = $null
      try { $sk = $k.OpenSubKey($sub) } catch { $unread++; $unreadWhy = $_; continue }
      if (-not $sk) { continue }
      if (Test-HasValue $sk $valueName) {
        $cmd = Get-ValText $sk $valueName
        if ($cmd) { $cmd = Cut $cmd 32767 }
        & $add $kind 'machine' ($root + '\' + $sub) $sub $cmd $sk
      }
      Close-Key $sk
    }
    if ($unread -gt 0) { Set-Fail (Get-FailText $unreadWhy ("$unread program entries under one of the blocked-program keys could not be opened")) }
  }
  foreach ($r in $IfeoRoots) { Invoke-Part 'the program debugger list' { & $walk $r 'Debugger' 'ifeo-debugger' } }
  foreach ($r in $ExitMonitorRoots) { Invoke-Part 'the programs started when another exits' { & $walk $r 'MonitorProcess' 'silent-exit-monitor' } }
  $lists = @(
    @{ scope = 'machine'; root = 'HKLM\' }
    @{ scope = 'profile'; root = ('HKU\' + $Sid + '\') }
  )
  foreach ($l in $lists) {
    if ($l.scope -eq 'profile' -and -not $HiveLoaded) { Set-Fail $HiveWhy; continue }
    foreach ($kind in @('disallow-run', 'restrict-run')) {
      $name = 'DisallowRun'; if ($kind -eq 'restrict-run') { $name = 'RestrictRun' }
      Invoke-Part ('the ' + $name + ' list') {
        $loc = $l.root + 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer\' + $name
        $k = Open-Key $loc
        if ($k) {
          foreach ($n in @($k.GetValueNames())) {
            if (Test-Stop) { break }
            $t = Get-ValText $k "$n"
            if ($t) { & $add $kind $l.scope $loc $t $null $k }
          }
        }
      }
    }
  }
}

# ---------- settings.winlogon, settings.recovery ----------
Invoke-Check (Find-Def 'settings.winlogon') { Add-SettingRows 'settings.winlogon' }
Invoke-Check (Find-Def 'settings.recovery') { Add-SettingRows 'settings.recovery' }

# ---------- settings.boot ----------
# Read WITHOUT changing anything: the boot settings tool in its enumerate-only
# form (element names such as "safeboot" are believed not to be translated
# [NEW; VERIFY]; "Yes" and "No" may be) and Windows RE's own settings file,
# %SystemRoot%\System32\Recovery\ReAgent.xml [NEW; VERIFY]. null = not set,
# or could not be told.
function ConvertFrom-YesNo { param([string]$v)
  if ($v -eq 'Yes') { return $true }
  if ($v -eq 'No') { return $false }
  $script:BootWordUnknown = $true
  return $null
}
Invoke-Check (Find-Def 'settings.boot') {
  # A 32-bit PowerShell is also shown the 32-bit System32, so neither the boot
  # settings tool nor the recovery settings file would be the real ones.
  if ($Wow64) { Set-Fail $WowWhy }
  $row = [ordered]@{ safeBoot = $null; safeBootAlternateShell = $null; recoveryEnabled = $null; bootStatusPolicy = $null; testSigning = $null; integrityChecksOff = $null; recoveryEnvironment = $null }
  $script:BootWordUnknown = $false
  try {
    $r = Invoke-TmBcdEnum
    if ($r.code -ne 0) {
      $code = 'error'; if (-not $out.host.isAdmin) { $code = 'access-denied' }
      Set-Fail ($code + ': the start-up settings could not be read (Windows'' boot settings tool ended with code ' + $r.code + ')')
    } else {
      $understood = $false
      foreach ($line in @($r.lines)) {
        $m = [regex]::Match("$line", '^\s*([A-Za-z]+)\s+(\S.*?)\s*$')
        if (-not $m.Success) { continue }
        $val = $m.Groups[2].Value
        switch ($m.Groups[1].Value.ToLowerInvariant()) {
          'identifier'             { $understood = $true }
          'safeboot'               { $row.safeBoot = $val }
          'safebootalternateshell' { $row.safeBootAlternateShell = ConvertFrom-YesNo $val }
          'recoveryenabled'        { $row.recoveryEnabled = ConvertFrom-YesNo $val }
          'bootstatuspolicy'       { $row.bootStatusPolicy = $val }
          'testsigning'            { $row.testSigning = ConvertFrom-YesNo $val }
          'nointegritychecks'      { $row.integrityChecksOff = ConvertFrom-YesNo $val }
        }
      }
      if (-not $understood) { Set-Fail 'error: the start-up settings were read but were not laid out as expected, so they could not be understood' }
      if ($script:BootWordUnknown) { Note 'settings.boot' 'Some start-up settings were written in words this check does not know (perhaps a non-English Windows), so they are shown as not known.' }
    }
  } catch { Set-Fail (Get-FailText $_ 'the start-up settings') }
  try {
    $xmlPath = JoinP $SysRoot 'System32\Recovery\ReAgent.xml'
    if (Test-Path -LiteralPath $xmlPath) {
      $rb = Read-TmFileBytes $xmlPath 1048576
      $x = [xml](ConvertFrom-TmBytes ([byte[]]$rb.bytes))
      $node = $x.SelectSingleNode('//InstallState')
      if ($node) {
        $s = $node.GetAttribute('state')
        if ($s -eq '1') { $row.recoveryEnvironment = $true } elseif ($s -eq '0') { $row.recoveryEnvironment = $false }
      }
      if ($null -eq $row.recoveryEnvironment) { Note 'settings.boot' 'Windows'' recovery settings file did not say whether the recovery environment is switched on, so that is not known.' }
    } else {
      Note 'settings.boot' 'Windows'' recovery settings file was not found, so whether the recovery environment is set up is not known.'
    }
  } catch { Note 'settings.boot' ('Windows'' recovery settings file could not be read (' + (Get-FailCode $_) + '), so whether the recovery environment is switched on is not known.') }
  Add-Row $row
}

# ---------- settings.safeboot ----------
# Every entry Windows allows to run in safe mode. A remote tool that adds its
# service here still runs in safe mode. The baseline is judgement's.
Invoke-Check (Find-Def 'settings.safeboot') {
  if ($Wow64) { Set-Fail $WowWhy }
  foreach ($m in @(@{ mode = 'minimal'; key = 'Minimal' }, @{ mode = 'network'; key = 'Network' })) {
    Invoke-Part ('the ' + $m.mode + ' safe-mode list') {
      $k = Open-Key ('HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\' + $m.key)
      if (-not $k) { Set-Fail ('canary-failed: the ' + $m.mode + ' safe-mode list was not there, and Windows always has one'); return }
      $unread = 0; $unreadWhy = $null
      foreach ($sub in @($k.GetSubKeyNames())) {
        if (Test-Stop) { break }
        $sk = $null
        try { $sk = $k.OpenSubKey($sub) } catch { $unread++; $unreadWhy = $_; continue }
        if (-not $sk) { continue }
        $dates = New-Object System.Collections.ArrayList
        Add-Date $dates (Get-KeyTime $sk) 'reg-key-lastwrite'
        Add-Row ([ordered]@{ mode = $m.mode; name = $sub; kind = (Get-ValText $sk ''); dates = @($dates.ToArray()) })
        Close-Key $sk
      }
      if ($unread -gt 0) { Set-Fail (Get-FailText $unreadWhy ("$unread safe-mode entries could not be opened")) }
    }
  }
}

# ---------- settings.encryption ----------
# One row per volume. Protector TYPE names only: the recovery key, key files
# and key ids are secrets and are never asked for.
Invoke-Check (Find-Def 'settings.encryption') {
  if (-not (Get-Command -Name Get-BitLockerVolume -ErrorAction SilentlyContinue)) { Set-NotApplicable 'BitLocker''s PowerShell commands are not on this edition of Windows'; return }
  foreach ($v in @(Get-BitLockerVolume)) {
    if (Test-Stop) { break }
    $mp = Str $v.MountPoint
    if (-not $mp) { continue }
    $types = New-Object System.Collections.ArrayList
    foreach ($kp in @($v.KeyProtector)) {
      if ($null -eq $kp) { continue }
      $t = "$($kp.KeyProtectorType)"
      if ($t -match '^[A-Za-z]{1,40}$' -and -not $types.Contains($t)) { [void]$types.Add($t) }
    }
    $prot = $null
    switch ("$($v.ProtectionStatus)") { 'On' { $prot = $true } 'Off' { $prot = $false } '1' { $prot = $true } '0' { $prot = $false } }
    $locked = $null
    switch ("$($v.LockStatus)") { 'Locked' { $locked = $true } 'Unlocked' { $locked = $false } '1' { $locked = $true } '0' { $locked = $false } }
    Add-Row ([ordered]@{
      mountPoint = $mp; volumeType = (Str "$($v.VolumeType)"); volumeStatus = (Str "$($v.VolumeStatus)")
      protectionOn = $prot; locked = $locked; encryptedPercent = (Num $v.EncryptionPercentage); protectorTypes = @($types.ToArray())
    })
  }
}

# ---------- settings.devices ----------
# Devices switched off now (problem code 22, and network adapters that are
# disabled), and devices deleted since the chosen date (Kernel-PnP event 420;
# an uninstalled device comes back at the next restart, so only the event
# shows it). The device's id is the event's DeviceInstanceId field [VERIFY].
$PnpLog = 'Microsoft-Windows-Kernel-PnP/Configuration'
Invoke-Check (Find-Def 'settings.devices') {
  $seen = @{}
  Invoke-Part 'the list of devices' {
    foreach ($d in @(Get-PnpDevice -PresentOnly)) {
      if (Test-Stop) { break }
      if ((Num $d.ConfigManagerErrorCode) -ne 22) { continue }
      $id = Str $d.InstanceId
      if (-not $id -or $seen.ContainsKey($id.ToLowerInvariant())) { continue }
      $seen[$id.ToLowerInvariant()] = $true
      $name = Str $d.FriendlyName; if (-not $name) { $name = Str $d.Name }
      Add-Row ([ordered]@{ kind = 'disabled'; instanceId = $id; name = $name; deviceClass = (Str $d.Class); problemCode = 22; dates = @() })
    }
  }
  Invoke-Part 'the list of network adapters' {
    foreach ($a in @(Get-NetAdapter)) {
      if (Test-Stop) { break }
      if ("$($a.Status)" -ne 'Disabled') { continue }
      $id = Str $a.PnPDeviceID
      if (-not $id -or $seen.ContainsKey($id.ToLowerInvariant())) { continue }
      $seen[$id.ToLowerInvariant()] = $true
      Add-Row ([ordered]@{ kind = 'disabled'; instanceId = $id; name = (Str $a.InterfaceDescription); deviceClass = 'Net'; problemCode = $null; dates = @() })
    }
  }
  try {
    $script:Coverage = Get-OldestUtc $PnpLog
    $byId = [ordered]@{}
    # Oldest first from the chosen date, so the removals nearest the scam are
    # kept; past the cap the check is marked cut short and says so.
    $devCut = $false
    $devEvs = @(Get-EventsOldest $PnpLog "*[System[(EventID=420) and TimeCreated[@SystemTime>='$SinceXml']]]" ($DeviceEventsMax + 1))
    if ($devEvs.Count -gt $DeviceEventsMax) {
      $devEvs = @($devEvs[0..($DeviceEventsMax - 1)])
      # Marked cut short after the rows are added: Test-Stop ends a loop as
      # soon as the flag is set.
      $devCut = $true
      Note 'settings.devices' ("Only the first $DeviceEventsMax device removals since the chosen date were read, so later removals are not listed.")
    }
    foreach ($e in $devEvs) {
      if (Test-OutOfTime) { break }
      $f = Get-EventFields $e
      $id = $null
      if ($f.ContainsKey('DeviceInstanceId')) { $id = Str $f['DeviceInstanceId'] }
      if (-not $id) { $id = Get-EventProp $e 0 }
      if (-not $id) { continue }
      $k = $id.ToLowerInvariant()
      if (-not $byId.Contains($k)) { $byId[$k] = @{ id = $id; dates = (New-Object System.Collections.ArrayList) } }
      if ($byId[$k].dates.Count -lt $DatesPerRowMax) { Add-Date $byId[$k].dates $e.TimeCreated 'event-time' }
    }
    foreach ($k in @($byId.Keys)) {
      if (Test-Stop) { break }
      Add-Row ([ordered]@{ kind = 'deleted'; instanceId = (Cut $byId[$k].id 32767); name = $null; deviceClass = $null; problemCode = $null; dates = @($byId[$k].dates.ToArray()) })
    }
    if ($devCut) { $script:Truncated = $true }
  } catch { Set-Fail (Get-LogFailText $_ 'the device log') }
}

# ---------- settings.recyclebin ----------
# The chosen account's Recycle Bin on every fixed drive:
# <drive>:\$Recycle.Bin\<SID>\$I* records [WEB; layout VERIFY on 24H2]:
#   0-7 version (1 or 2), 8-15 size, 16-23 deletion time (FILETIME, UTC), then
#   the original path: version 1 a fixed 520 bytes, version 2 a 4-byte count of
#   characters and then the UTF-16 text.
# Found by SID, so it does not need the account to be signed in. Only names
# and sizes are read, never the deleted files themselves.
function Read-RecycleRecord { param([string]$path)
  $r = Read-TmFileBytes $path $RecycleRecordMax
  $b = [byte[]]$r.bytes
  if ($r.cut -or $null -eq $b -or $b.Length -lt 28) { return $null }
  $ver = [BitConverter]::ToInt64($b, 0)
  $size = [BitConverter]::ToInt64($b, 8)
  $ft = [BitConverter]::ToInt64($b, 16)
  if ($ft -le 0) { return $null }
  $when = [DateTime]::FromFileTimeUtc($ft)
  $p = $null
  if ($ver -eq 1) {
    $p = [Text.Encoding]::Unicode.GetString($b, 24, [Math]::Min(520, $b.Length - 24))
  } elseif ($ver -eq 2) {
    $chars = [BitConverter]::ToInt32($b, 24)
    if ($chars -le 0 -or (28 + [long]$chars * 2) -gt $b.Length) { return $null }
    $p = [Text.Encoding]::Unicode.GetString($b, 28, $chars * 2)
  } else { return $null }
  $z = $p.IndexOf([char]0)
  if ($z -ge 0) { $p = $p.Substring(0, $z) }
  if (-not $p) { return $null }
  $sz = $null; if ($size -ge 0) { $sz = $size }
  return @{ deleted = $when; size = $sz; path = $p }
}
Invoke-Check (Find-Def 'settings.recyclebin') {
  $drives = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -Property DeviceID -OperationTimeoutSec $CimTimeoutSec |
    ForEach-Object { Str $_.DeviceID } | Where-Object { $_ -match '^[A-Za-z]:$' })
  if ($drives.Count -eq 0) { Set-Fail 'canary-failed: Windows listed no fixed drive, so no Recycle Bin could be looked in'; return }
  $oldest = $null
  $bad = 0
  foreach ($drv in $drives) {
    if ($script:TimedOut) { break }
    $bin = $drv + '\$Recycle.Bin\' + $Sid
    $there = $false
    try { $there = [bool](Test-Path -LiteralPath $bin) } catch { Set-Fail (Get-FailText $_ ('the Recycle Bin on drive ' + $drv.Substring(0, 1))); continue }
    if (-not $there) { continue }
    $items = $null
    try { $items = @(Get-ChildItem -LiteralPath $bin -Force -Filter '$I*') } catch { Set-Fail (Get-FailText $_ ('the Recycle Bin on drive ' + $drv.Substring(0, 1))); continue }
    foreach ($it in $items) {
      if (Test-OutOfTime) { break }
      if ($it.PSIsContainer) { continue }
      $rec = $null
      try { $rec = Read-RecycleRecord $it.FullName } catch { $rec = $null }
      if (-not $rec) { $bad++; continue }
      if ($null -eq $oldest -or $rec.deleted -lt $oldest) { $oldest = $rec.deleted }
      if ($rec.deleted -lt $Since) { continue }
      $rName = '$R' + $it.Name.Substring(2)
      $ri = Get-FileItem (JoinP $bin $rName)
      $isFolder = $null; $content = $false
      if ($ri) { $content = $true; $isFolder = [bool]$ri.PSIsContainer }
      elseif (Test-FileUnread) { $content = $null }
      $dates = New-Object System.Collections.ArrayList
      Add-Date $dates $rec.deleted 'recycle-deleted'
      Add-Date $dates $it.CreationTimeUtc 'file-created'
      Add-Row ([ordered]@{
        drive = $drv; recordName = $it.Name; originalPath = (Cut $rec.path 32767); sizeBytes = $rec.size
        isFolder = $isFolder; contentThere = $content; dates = @($dates.ToArray())
      })
    }
  }
  $script:Coverage = Utc $oldest
  if ($bad -gt 0) { Set-Fail ("error: $bad Recycle Bin records could not be read, so what they recorded is not listed") }
}

$out.checks = @($script:Checks.ToArray())
$out | ConvertTo-Json -Depth 8 -Compress
