# TM Toolset - Scam recovery: accounts and network collector (collect-accounts.ps1)
# READ-ONLY. It changes nothing on the PC and writes nothing but one JSON
# object on stdout. It reads who can sign in to this PC, what Windows' own
# logs say about accounts and sign-ins, and the network and browser settings
# a scammer changes to watch or redirect the customer:
#
#   accounts.local          every local account and every account folder, by SID
#   accounts.groups         who is in Administrators, Remote Desktop Users and
#                           Remote Management Users (group and member by SID)
#   accounts.audit          whether Windows is recording sign-ins and account changes
#   accounts.events         accounts created, changed or removed since the chosen date
#   accounts.signins        sign-ins to Windows since the chosen date
#   accounts.remotesignins  Remote Desktop's own logs since the chosen date
#   accounts.logscleared    every "log cleared" event still on the PC
#   accounts.autologon      signing in without a password (the stored password
#                           is never read: only whether one is there)
#   accounts.proxy          proxy settings, machine-wide and for the chosen account
#   accounts.hosts          the lines of the hosts file that do something
#   accounts.dns            name servers set by hand or handed out by the router
#   accounts.portproxy      ports Windows forwards to another computer
#   accounts.extensions     Chrome and Edge extensions in the chosen account
#
# It gathers FACTS only. Nothing is judged here; that is done in the main
# process. The contract for every field is src/main/scam/schema.js.
#
# SECRETS. No password, stored credential, Wi-Fi key or saved browser password
# is read. The auto-logon password is tested with GetValueNames() (is the value
# there?) and GetValueKind(); its data is never asked for. Browser extensions
# come from listing folders and reading manifest.json and the profile's
# preference files; no browser database is opened.
#
# Tested so far in a Linux container only: parsed, and run under PowerShell 7
# against the stubs in test/scam/ps-accounts. Nothing has run on Windows yet.

$CollectorId      = 'accounts'
$CollectorVersion = '0.1.0'

# The checks this script owns, in the order they run. The numbers repeat
# schema.js (CHECKS); test/scam/collect-accounts.test.js compares them.
$CheckDefs = @(
  @{ id = 'accounts.local';         budgetMs = 15000; maxRows = 200;  canBeEmpty = $false }
  @{ id = 'accounts.groups';        budgetMs = 15000; maxRows = 300;  canBeEmpty = $false }
  @{ id = 'accounts.audit';         budgetMs = 10000; maxRows = 6;    canBeEmpty = $false }
  @{ id = 'accounts.events';        budgetMs = 30000; maxRows = 500;  canBeEmpty = $true }
  @{ id = 'accounts.signins';       budgetMs = 45000; maxRows = 1000; canBeEmpty = $true }
  @{ id = 'accounts.remotesignins'; budgetMs = 20000; maxRows = 300;  canBeEmpty = $true }
  @{ id = 'accounts.logscleared';   budgetMs = 15000; maxRows = 100;  canBeEmpty = $true }
  @{ id = 'accounts.autologon';     budgetMs = 5000;  maxRows = 6;    canBeEmpty = $false }
  @{ id = 'accounts.proxy';         budgetMs = 5000;  maxRows = 22;   canBeEmpty = $false }
  @{ id = 'accounts.hosts';         budgetMs = 5000;  maxRows = 500;  canBeEmpty = $true }
  @{ id = 'accounts.dns';           budgetMs = 10000; maxRows = 100;  canBeEmpty = $true }
  @{ id = 'accounts.portproxy';     budgetMs = 5000;  maxRows = 100;  canBeEmpty = $true }
  @{ id = 'accounts.extensions';    budgetMs = 30000; maxRows = 500;  canBeEmpty = $true }
)

# Caps that keep the reads small and quick. Event reads ask for at most this
# many events per question; when a cap is reached the check says so in a note.
$EventReadMax      = 600     # account changes (rows are capped at 500)
$SigninReadMax     = 4000    # sign-in events per question (rows are capped at 1000)
$RemoteReadMax     = 400     # per Remote Desktop log (rows are capped at 300)
$ClearedReadMax    = 101     # log-cleared events per log (rows are capped at 100)
$HostsMaxBytes     = 1048576 # the first 1 MB of the hosts file is read
$HostsNamesMax     = 50      # names kept from one hosts line
$DnsServersMax     = 20      # servers kept per list
$ManifestMaxBytes  = 524288  # an extension's manifest.json or messages.json
$PrefsMaxBytes     = 8388608 # a browser profile's Preferences / Secure Preferences
$PermissionsMax    = 200     # schema.js EXTENSION_PERMISSIONS_MAX
$ShortTextMax      = 256     # names, addresses and paths taken from events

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

# The registry values the two settings checks read (accounts.autologon and
# accounts.proxy). This block is schema.js psSettingsTable('accounts'),
# unchanged; test/scam/collect-accounts.test.js compares the two.
# ==== settings-table-begin ====
$SettingDefs = @(
  @{ id = 'autologon.enabled'; check = 'accounts.autologon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'AutoAdminLogon'; secret = $false }
  @{ id = 'autologon.user'; check = 'accounts.autologon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'DefaultUserName'; secret = $false }
  @{ id = 'autologon.domain'; check = 'accounts.autologon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'DefaultDomainName'; secret = $false }
  @{ id = 'autologon.count'; check = 'accounts.autologon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'AutoLogonCount'; secret = $false }
  @{ id = 'autologon.force'; check = 'accounts.autologon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'ForceAutoLogon'; secret = $false }
  @{ id = 'autologon.password'; check = 'accounts.autologon'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'; value = 'DefaultPassword'; secret = $true }
  @{ id = 'proxy.enable'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyEnable'; secret = $false }
  @{ id = 'proxy.enable'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyEnable'; secret = $false }
  @{ id = 'proxy.server'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyServer'; secret = $false }
  @{ id = 'proxy.server'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyServer'; secret = $false }
  @{ id = 'proxy.auto-config'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'AutoConfigURL'; secret = $false }
  @{ id = 'proxy.auto-config'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'AutoConfigURL'; secret = $false }
  @{ id = 'proxy.override'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyOverride'; secret = $false }
  @{ id = 'proxy.override'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyOverride'; secret = $false }
  @{ id = 'proxy.per-machine'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxySettingsPerUser'; secret = $false }
  @{ id = 'proxy.winhttp'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\Connections'; value = 'WinHttpSettings'; secret = $false }
  @{ id = 'proxy.chrome-mode'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyMode'; secret = $false }
  @{ id = 'proxy.chrome-mode'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyMode'; secret = $false }
  @{ id = 'proxy.chrome-server'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyServer'; secret = $false }
  @{ id = 'proxy.chrome-server'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyServer'; secret = $false }
  @{ id = 'proxy.chrome-auto-config'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyPacUrl'; secret = $false }
  @{ id = 'proxy.chrome-auto-config'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyPacUrl'; secret = $false }
  @{ id = 'proxy.edge-mode'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyMode'; secret = $false }
  @{ id = 'proxy.edge-mode'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyMode'; secret = $false }
  @{ id = 'proxy.edge-server'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyServer'; secret = $false }
  @{ id = 'proxy.edge-server'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyServer'; secret = $false }
  @{ id = 'proxy.edge-auto-config'; check = 'accounts.proxy'; scope = 'machine'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyPacUrl'; secret = $false }
  @{ id = 'proxy.edge-auto-config'; check = 'accounts.proxy'; scope = 'profile'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyPacUrl'; secret = $false }
)
# ==== settings-table-end ====

# ---------- Native seams of this collector ----------
# Places that need something no cmdlet gives. The stub harness swaps each for
# a fake (by alias), so their bodies are parse-checked only until they run on
# a real Windows PC. All of them only read.

# The SID of the account this PowerShell runs as (the administrator who
# approved the app, which may or may not be the chosen account).
function Get-TmCurrentSid {
  try { return "$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)" } catch { return $null }
}

# The DOMAIN\name Windows gives for a SID, or null when it cannot say. Used
# only for account folders with no local account behind them.
function Resolve-TmSidName { param([string]$sid)
  try { return "$((New-Object Security.Principal.SecurityIdentifier $sid).Translate([Security.Principal.NTAccount]).Value)" } catch { return $null }
}

# The members of one local group, found by the group's SID through the WinNT
# directory provider. This is the fallback when Get-LocalGroupMember is
# missing or throws (it is believed to throw on a member SID whose account has
# gone [VERIFY]). The group's name is looked up from its SID, so a
# translated Windows gives the same answer. Throws when the group cannot be read.
function Get-TmGroupMembersAdsi { param([string]$groupSid)
  $gname = "$((New-Object Security.Principal.SecurityIdentifier $groupSid).Translate([Security.Principal.NTAccount]).Value)"
  $short = $gname.Substring($gname.IndexOf('\') + 1)
  $grp = [ADSI]('WinNT://./' + $short + ',group')
  $list = New-Object System.Collections.ArrayList
  foreach ($m in @($grp.Invoke('Members'))) {
    $bytes = [byte[]]($m.GetType().InvokeMember('objectSid', 'GetProperty', $null, $m, $null))
    $cls = "$($m.GetType().InvokeMember('Class', 'GetProperty', $null, $m, $null))"
    $msid = "$((New-Object Security.Principal.SecurityIdentifier ($bytes, 0)).Value)"
    $mname = Resolve-TmSidName $msid
    [void]$list.Add(@{ sid = $msid; name = $mname; kind = $cls })
  }
  return @($list.ToArray())
}

# auditpol in its read-only form (/get), with its CSV report (/r). It is a
# native program, so it runs with errors left as text and its exit code is checked.
function Invoke-TmAuditpol {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $lines = @()
  $code = $null
  try {
    $lines = @(& ($SysRoot + '\System32\auditpol.exe') /get /category:* /r 2>$null)
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $old }
  return @{ exit = $code; lines = @($lines | ForEach-Object { "$_" }) }
}

# The first $maxBytes of a file, opened for reading only and without stopping
# Windows from writing to it. cut = true when the file is longer.
function Read-TmFileHead { param([string]$path, [int]$maxBytes)
  $fs = $null
  try {
    $fs = New-Object System.IO.FileStream($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]'ReadWrite, Delete'))
    $len = [long]$fs.Length
    $want = [int][Math]::Min($len, [long]$maxBytes)
    $buf = New-Object byte[] $want
    $got = 0
    while ($got -lt $want) {
      $n = $fs.Read($buf, $got, $want - $got)
      if ($n -le 0) { break }
      $got += $n
    }
    if ($got -lt $want) {
      $short = New-Object byte[] $got
      [Array]::Copy($buf, $short, $got)
      $buf = $short
    }
    return @{ bytes = $buf; cut = [bool]($len -gt $maxBytes); length = $len }
  } finally { if ($fs) { $fs.Dispose() } }
}

# ---------- Small helpers of this collector ----------
$AccountSidRe = '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*\z'
$AnySidRe     = '^S-1-[0-9]+(-[0-9]+){1,14}\z'
function Test-AccountSid { param([string]$s) return [bool]($s -and $s.Length -le 184 -and $s -cmatch $AccountSidRe) }
function Test-AnySid { param([string]$s) return [bool]($s -and $s.Length -le 184 -and $s -cmatch $AnySidRe) }
# A field from an event: '-' and blanks mean "none"; long text is cut.
function EvText { param($v)
  if ($null -eq $v) { return $null }
  $s = "$v".Trim()
  if ($s.Length -eq 0 -or $s -eq '-') { return $null }
  return (Cut $s $ShortTextMax)
}
function EvSid { param($v)
  $s = EvText $v
  if ($s -and (Test-AnySid $s)) { return $s }
  return $null
}
function EvInt { param($v)
  $s = EvText $v
  if ($s -and $s -match '^[0-9]{1,9}\z') { return [int]$s }
  return $null
}

# Text from bytes: a byte-order mark decides; otherwise UTF-8, which also
# reads plain ASCII. Bad bytes become a replacement mark rather than an error.
function ConvertFrom-FileBytes { param([byte[]]$b)
  if ($null -eq $b -or $b.Length -eq 0) { return '' }
  if ($b.Length -ge 2 -and $b[0] -eq 0xFF -and $b[1] -eq 0xFE) { return [Text.Encoding]::Unicode.GetString($b, 2, $b.Length - 2) }
  if ($b.Length -ge 2 -and $b[0] -eq 0xFE -and $b[1] -eq 0xFF) { return [Text.Encoding]::BigEndianUnicode.GetString($b, 2, $b.Length - 2) }
  if ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) { return [Text.Encoding]::UTF8.GetString($b, 3, $b.Length - 3) }
  return [Text.Encoding]::UTF8.GetString($b)
}

# Events from one log that fit an XPath question. "None found" is an empty
# list; any other trouble (the log is missing, access refused) is thrown.
function Get-Events { param([string]$log, [string]$xpath, [int]$max, [bool]$oldest)
  try {
    if ($oldest) { return @(Get-WinEvent -LogName $log -FilterXPath $xpath -MaxEvents $max -Oldest) }
    return @(Get-WinEvent -LogName $log -FilterXPath $xpath -MaxEvents $max)
  } catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
  return @()
}
function Test-NoSuchLog { param($err) return [bool]("$($err.FullyQualifiedErrorId)" -like 'NoMatchingLogsFound*') }

# What Windows says about one log: whether it exists and is switched on, and
# the time of the oldest event still in it (null = the log is empty). Asked
# once per log and kept. A failure to ask is thrown to the caller.
$script:LogInfo = @{}
function Get-LogInfo { param([string]$log)
  if ($script:LogInfo.ContainsKey($log)) { return $script:LogInfo[$log] }
  $info = @{ exists = $true; enabled = $true; oldest = $null }
  $cfg = $null
  try { $cfg = Get-WinEvent -ListLog $log }
  catch {
    if (Test-NoSuchLog $_) { $info.exists = $false; $info.enabled = $false; $script:LogInfo[$log] = $info; return $info }
    throw
  }
  if ($cfg -and $null -ne $cfg.IsEnabled) { $info.enabled = [bool]$cfg.IsEnabled }
  $first = @()
  try { $first = @(Get-WinEvent -LogName $log -Oldest -MaxEvents 1) }
  catch { if ("$($_.FullyQualifiedErrorId)" -notlike 'NoMatchingEventsFound*') { throw } }
  if ($first.Count -gt 0) { $info.oldest = $first[0].TimeCreated }
  $script:LogInfo[$log] = $info
  return $info
}

# The named fields of one event, from its XML: EventData <Data Name="..."> and
# the elements inside UserData. Never the message text (translated and slow).
function Get-EventFields { param($e)
  $h = @{}
  $doc = New-Object System.Xml.XmlDocument
  $doc.XmlResolver = $null
  $doc.LoadXml([string]$e.ToXml())
  foreach ($n in @($doc.GetElementsByTagName('Data'))) {
    $nm = "$($n.GetAttribute('Name'))"
    if ($nm) { $h[$nm] = $n.InnerText }
  }
  foreach ($ud in @($doc.GetElementsByTagName('UserData'))) {
    foreach ($c in @($ud.ChildNodes)) {
      foreach ($f in @($c.ChildNodes)) { if ($f.NodeType -eq [System.Xml.XmlNodeType]::Element) { $h[$f.LocalName] = $f.InnerText } }
    }
  }
  return $h
}
function Get-Field { param($h, [string]$name) if ($h.ContainsKey($name)) { return $h[$name] }; return $null }

# An XPath "EventID=a or EventID=b ..." for a list of numbers.
function Get-IdFilter { param($ids) return '(' + ((@($ids) | ForEach-Object { 'EventID=' + [int]$_ }) -join ' or ') + ')' }

# How a registry value is stored, in the contract's words.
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

# Key times are asked for once per key and kept (several settings share a key).
$script:KeyTimeCache = @{}
function Get-KeyTimeOnce { param($key, [string]$path)
  $k = $path.ToLowerInvariant()
  if ($script:KeyTimeCache.ContainsKey($k)) { return $script:KeyTimeCache[$k] }
  $t = Get-KeyTime $key
  $script:KeyTimeCache[$k] = $t
  return $t
}

# One row for every entry of $SettingDefs that belongs to the check and every
# scope it has. A value that is there gives its kind and its data (cut at
# 4096 characters, or 512 bytes as hex for a binary value). A SECRET gives
# only whether it is there and its kind: its data is never asked for.
# A key Windows will not open gives no rows for its values and fails the
# check: a value that could not be read is never written down as "not there".
$SettingTextMax = 4096
$SettingBinaryMax = 512
function Add-SettingRows { param([string]$checkId)
  $script:KeyTimeCache = @{}
  $hiveSaid = $false
  foreach ($d in @($SettingDefs | Where-Object { $_.check -eq $checkId })) {
    if (Test-Stop) { break }
    if ($d.scope -eq 'profile' -and -not $HiveLoaded) {
      if (-not $hiveSaid) { Set-Fail $HiveWhy; $hiveSaid = $true }
      continue
    }
    $path = 'HKLM\' + $d.key
    if ($d.scope -eq 'profile') { $path = 'HKU\' + $Sid + '\' + $d.key }
    Invoke-Part ('the setting ' + $d.id) {
      $row = [ordered]@{ settingId = "$($d.id)"; scope = "$($d.scope)"; present = $false; valueKind = $null; number = $null; text = $null; textCut = $false; dates = @() }
      $key = Open-Key $path
      if ($key) {
        try {
          $names = @($key.GetValueNames())
          $there = $false
          foreach ($n in $names) { if ("$n" -ieq "$($d.value)") { $there = $true; break } }
          if ($there) {
            $row.present = $true
            $row.valueKind = Get-KindName ($key.GetValueKind("$($d.value)"))
            if (-not $d.secret) {
              $v = Get-Val $key "$($d.value)"
              switch ($row.valueKind) {
                'dword' { if ($null -ne $v) { $x = [long]$v; if ($x -lt 0) { $x = $x + 4294967296 }; $row.number = $x } }
                'qword' { if ($null -ne $v) { $row.number = [long]$v } }
                'binary' {
                  $bytes = [byte[]]$v
                  if ($null -eq $bytes) { $bytes = [byte[]]@() }
                  $row.number = [long]$bytes.Length
                  $take = [Math]::Min($bytes.Length, $SettingBinaryMax)
                  $sb = New-Object System.Text.StringBuilder
                  for ($i = 0; $i -lt $take; $i++) { [void]$sb.Append($bytes[$i].ToString('X2', $Inv)) }
                  $row.text = $sb.ToString()
                  $row.textCut = [bool]($bytes.Length -gt $SettingBinaryMax)
                }
                'multi-string' { if ($null -ne $v) { $t = (@($v) | ForEach-Object { "$_" }) -join "`n"; $row.textCut = [bool]($t.Length -gt $SettingTextMax); $row.text = Cut $t $SettingTextMax } }
                'string' { if ($null -ne $v) { $t = "$v"; $row.textCut = [bool]($t.Length -gt $SettingTextMax); $row.text = Cut $t $SettingTextMax } }
                'expand-string' { if ($null -ne $v) { $t = "$v"; $row.textCut = [bool]($t.Length -gt $SettingTextMax); $row.text = Cut $t $SettingTextMax } }
              }
            }
            $dates = New-Object System.Collections.ArrayList
            Add-Date $dates (Get-KeyTimeOnce $key $path) 'reg-key-lastwrite'
            $row.dates = @($dates.ToArray())
          }
        } finally { Close-Key $key }
      }
      Add-Row $row
    }
  }
}

# ---------- accounts.local ----------
# Every local account (Get-LocalUser, or WMI when the LocalAccounts module is
# missing, as it is on some 32-bit and locked-down PowerShell hosts) and every
# account folder Windows records (ProfileList), joined by SID. A folder whose
# SID no local account has is looked up: a work or school account that
# Windows can name is "there"; a SID of THIS PC's own accounts that Windows
# cannot name is an account that has gone. A SID of another domain that
# Windows cannot name is listed as there with no name, never as deleted.
$script:LocalAccounts = $null   # kept for accounts.groups: sid -> name
Invoke-Check $CheckDefs[0] {
  $accts = [ordered]@{}
  $viaModule = $false
  $moduleWhy = $null
  if (Get-Command -Name 'Get-LocalUser' -ErrorAction SilentlyContinue) {
    try {
      foreach ($u in @(Get-LocalUser)) {
        $s = "$($u.SID)"
        if (-not (Test-AccountSid $s)) { continue }
        $src = $null
        switch ("$($u.PrincipalSource)") {
          'Local'            { $src = 'local' }
          'MicrosoftAccount' { $src = 'microsoft' }
          'AzureAD'          { $src = 'entra' }
          'ActiveDirectory'  { $src = 'other' }
          'Unknown'          { $src = 'other' }
        }
        $pr = $null
        if ($null -ne $u.PasswordRequired) { $pr = [bool]$u.PasswordRequired }
        $en = $null
        if ($null -ne $u.Enabled) { $en = [bool]$u.Enabled }
        $accts[$s] = @{ name = (Str $u.Name); enabled = $en; source = $src; passwordRequired = $pr; passwordSet = $u.PasswordLastSet; lastLogon = $u.LastLogon }
      }
      $viaModule = $true
    } catch {
      $accts = [ordered]@{}
      $moduleWhy = (Get-FailText $_ '')
    }
  }
  if (-not $viaModule) {
    # WMI gives the same accounts without the password dates or the source.
    foreach ($u in @(Get-CimInstance -ClassName Win32_UserAccount -Filter 'LocalAccount=True' -Property SID, Name, Disabled, PasswordRequired -OperationTimeoutSec $CimTimeoutSec)) {
      $s = "$($u.SID)"
      if (-not (Test-AccountSid $s)) { continue }
      $en = $null
      if ($null -ne $u.Disabled) { $en = -not [bool]$u.Disabled }
      $pr = $null
      if ($null -ne $u.PasswordRequired) { $pr = [bool]$u.PasswordRequired }
      $accts[$s] = @{ name = (Str $u.Name); enabled = $en; source = $null; passwordRequired = $pr; passwordSet = $null; lastLogon = $null }
    }
    if ($moduleWhy) { Note 'accounts.local' 'Windows'' local accounts module gave an error, so the accounts were read from WMI instead: when each password was set, the last sign-in and whether an account is a Microsoft account are not known.' }
    else { Note 'accounts.local' 'Windows'' local accounts module is not available in this PowerShell, so the accounts were read from WMI instead: when each password was set, the last sign-in and whether an account is a Microsoft account are not known.' }
  }
  # Canary: the built-in Administrator account is always there (switched off or not).
  if ($accts.Count -eq 0) { Set-Fail 'canary-failed: Windows listed no local accounts at all, which is never true on a working PC'; return }
  $script:LocalAccounts = @{}
  foreach ($s in @($accts.Keys)) { $script:LocalAccounts[$s] = $accts[$s].name }

  # This PC's own account domain: every local account SID is it plus one number.
  $machinePrefix = $null
  foreach ($s in @($accts.Keys)) {
    if ($s -like 'S-1-5-21-*') { $machinePrefix = $s.Substring(0, $s.LastIndexOf('-')); break }
  }

  # Hidden from the sign-in screen: a DWORD 0 named after the account.
  $hidden = @{}
  Invoke-Part 'the list of accounts hidden from the sign-in screen' {
    $hk = Open-Key 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'
    if ($hk) {
      try {
        foreach ($n in @($hk.GetValueNames())) {
          if (-not "$n") { continue }
          $v = Get-ValNumber $hk "$n"
          if ($null -ne $v -and $v -eq 0) { $hidden["$n".ToLowerInvariant()] = $true }
        }
      } finally { Close-Key $hk }
    }
  }

  # Account folders Windows records, by SID.
  $profiles = [ordered]@{}
  $plPath = 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
  $pl = Open-Key $plPath
  if (-not $pl) { Set-Fail 'error: Windows'' list of account folders (ProfileList) was not found' }
  else {
    try {
      foreach ($s in @($pl.GetSubKeyNames())) {
        if (-not (Test-AccountSid "$s")) { continue }
        $sk = $null
        Invoke-Part 'one account folder entry' {
          $sk = $pl.OpenSubKey("$s")
          if ($sk) {
            $pp = Get-ValText $sk 'ProfileImagePath'
            $p = $null
            if ($pp) {
              $x = (Expand-Vars $pp $false).TrimEnd('\')
              if ($x -match '^[A-Za-z]:\\' -and -not $script:VarsLeft) { $p = $x } else { $p = $pp }
            }
            $profiles["$s"] = @{ path = $p; keyTime = (Get-KeyTime $sk) }
            Close-Key $sk
          }
        }
      }
    } finally { Close-Key $pl }
  }

  $me = Get-TmCurrentSid
  $unknownDomain = 0
  $order = New-Object System.Collections.ArrayList
  foreach ($s in @($accts.Keys)) { [void]$order.Add($s) }
  foreach ($s in @($profiles.Keys)) { if (-not $accts.Contains($s)) { [void]$order.Add($s) } }
  foreach ($s in @($order.ToArray())) {
    if (Test-Stop) { break }
    $a = $null; if ($accts.Contains($s)) { $a = $accts[$s] }
    $p = $null; if ($profiles.Contains($s)) { $p = $profiles[$s] }
    $row = [ordered]@{
      sid = $s; name = $null; accountExists = $true; enabled = $null; source = $null; passwordRequired = $null
      hiddenFromSignIn = $false; hasProfile = [bool]($null -ne $p); profilePath = $null
      isChosen = [bool]($s -eq $Sid); isRunningAs = [bool]($me -and $s -eq $me); dates = @()
    }
    $dates = New-Object System.Collections.ArrayList
    if ($a) {
      $row.name = $a.name; $row.enabled = $a.enabled; $row.source = $a.source; $row.passwordRequired = $a.passwordRequired
      Add-Date $dates $a.passwordSet 'password-set'
      Add-Date $dates $a.lastLogon 'account-last-logon'
    } else {
      $resolved = Resolve-TmSidName $s
      $ours = [bool]($machinePrefix -and $s.StartsWith($machinePrefix + '-') -and $s.Substring($machinePrefix.Length + 1).IndexOf('-') -lt 0)
      if ($resolved) {
        $row.name = Cut $resolved $ShortTextMax
        if ($s -like 'S-1-12-1-*') { $row.source = 'entra' } else { $row.source = 'other' }
      } elseif ($ours) {
        $row.accountExists = $false
      } else {
        if ($s -like 'S-1-12-1-*') { $row.source = 'entra' } else { $row.source = 'other' }
        $unknownDomain++
      }
    }
    if ($row.name -and $hidden.ContainsKey(("$($row.name)" -replace '^.*\\', '').ToLowerInvariant())) { $row.hiddenFromSignIn = $true }
    if ($p) {
      $row.profilePath = $p.path
      Add-Date $dates $p.keyTime 'reg-key-lastwrite'
      if ($p.path) {
        $item = Get-FileItem $p.path
        if ($item) { Add-Date $dates $item.CreationTimeUtc 'folder-created' }
        else { [void](Test-FileUnread) }
      }
    }
    $row.dates = @($dates.ToArray())
    Add-Row $row
  }
  if ($unknownDomain -gt 0) { Note 'accounts.local' ("$unknownDomain account folders belong to a work, school or domain account that Windows could not look up just now. They are listed with no name, not as deleted.") }
}

# ---------- accounts.groups ----------
# Members of the watched groups, group and member both by SID. Get-LocalGroupMember
# first; when it is missing or throws, the WinNT directory provider.
$WatchedGroups = @('S-1-5-32-544', 'S-1-5-32-555', 'S-1-5-32-580')
Invoke-Check $CheckDefs[1] {
  $haveCmd = [bool](Get-Command -Name 'Get-LocalGroupMember' -ErrorAction SilentlyContinue)
  $fallbacks = 0
  $adminCount = 0
  foreach ($g in $WatchedGroups) {
    if (Test-Stop) { break }
    $members = $null
    if ($haveCmd) {
      try {
        $members = @()
        foreach ($m in @(Get-LocalGroupMember -SID $g)) {
          $members += @{ sid = "$($m.SID)"; name = (Str $m.Name); kind = "$($m.ObjectClass)" }
        }
      } catch {
        # A group that does not exist on this Windows has no members to list.
        if ("$($_.FullyQualifiedErrorId)" -like 'GroupNotFound*') { $members = @(); Note 'accounts.groups' ('The group ' + $g + ' does not exist on this PC.'); continue }
        $members = $null
      }
    }
    if ($null -eq $members) {
      $fallbacks++
      try { $members = @(Get-TmGroupMembersAdsi $g) }
      catch { Set-Fail (Get-FailText $_ ('the members of the group ' + $g)); continue }
    }
    $seen = @{}
    foreach ($m in @($members)) {
      if (Test-Stop) { break }
      $ms = "$($m.sid)"
      if (-not (Test-AnySid $ms)) { continue }
      if ($seen.ContainsKey($ms)) { continue }
      $seen[$ms] = $true
      $kind = $null
      switch -Regex ("$($m.kind)") {
        '^(?i)user$'  { $kind = 'user' }
        '^(?i)group$' { $kind = 'group' }
        '^.+$'        { if (-not $kind) { $kind = 'other' } }
      }
      $nm = Str $m.name
      if ($nm) { $nm = Cut $nm $ShortTextMax }
      $resolved = [bool]($nm -and $nm -ne $ms)
      if (-not $resolved) { $nm = $null }
      if ($g -eq 'S-1-5-32-544') { $adminCount++ }
      Add-Row ([ordered]@{ groupSid = $g; memberSid = $ms; memberName = $nm; memberKind = $kind; resolved = $resolved })
    }
  }
  if ($fallbacks -gt 0) {
    if ($haveCmd) { Note 'accounts.groups' 'Get-LocalGroupMember gave an error for at least one group (it does when a member''s account has gone), so those members were read another way.' }
    else { Note 'accounts.groups' 'Windows'' local accounts module is not available in this PowerShell, so group members were read another way.' }
  }
  # Canary: Administrators always has a member (the built-in Administrator at least).
  if ($script:Fails.Count -eq 0 -and $adminCount -eq 0 -and -not $script:Truncated -and -not $script:TimedOut) {
    Set-Fail 'canary-failed: the Administrators group was listed with no members, which is never true on a working PC'
  }
}

# ---------- accounts.audit ----------
# Whether Windows writes the events the next checks read. auditpol prints a
# CSV report whose column names are translated; the subcategory GUID and the
# number in the last column are not, so only those two are used.
$AuditGuids = @(
  '{0CCE9215-69AE-11D9-BED3-505054503030}'
  '{0CCE921C-69AE-11D9-BED3-505054503030}'
  '{0CCE9235-69AE-11D9-BED3-505054503030}'
  '{0CCE9237-69AE-11D9-BED3-505054503030}'
  '{0CCE922B-69AE-11D9-BED3-505054503030}'
  '{0CCE922F-69AE-11D9-BED3-505054503030}'
)
Invoke-Check $CheckDefs[2] {
  $r = Invoke-TmAuditpol
  if ($null -eq $r.exit -or $r.exit -ne 0) { Set-Fail ('error: Windows'' audit settings could not be read (the audit tool ended with code ' + "$($r.exit)" + ')'); return }
  $found = @{}
  $odd = 0
  foreach ($line in @($r.lines)) {
    $m = [regex]::Match("$line", '\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}')
    if (-not $m.Success) { continue }
    $guid = $m.Value.ToUpperInvariant()
    if ($AuditGuids -notcontains $guid -or $found.ContainsKey($guid)) { continue }
    $last = @("$line".TrimEnd() -split ',')[-1].Trim().Trim('"')
    if ($last -notmatch '^[0-9]\z') { $odd++; continue }
    $found[$guid] = $true
    Add-Row ([ordered]@{ subcategory = $guid; settingValue = [int]$last })
  }
  $missing = 0
  foreach ($gid in $AuditGuids) { if (-not $found.ContainsKey($gid)) { $missing++ } }
  if ($odd -gt 0) { Note 'accounts.audit' ("$odd audit settings were in Windows' answer without a number this script could read.") }
  if ($missing -gt 0 -and $found.Count -gt 0) { Note 'accounts.audit' ("$missing of the $($AuditGuids.Count) audit settings this check looks for were not in Windows' answer, so whether they are on is not known.") }
}

# ---------- The Security log: how far back it reaches ----------
# accounts.events and accounts.signins both read it. An empty or switched-off
# log is 'failed' (source-off): it cannot show anything, and saying "nothing
# found" would be a guess.
function Set-SecurityCoverage {
  $info = Get-LogInfo 'Security'
  if (-not $info.exists) { Set-Fail 'source-off: this PC has no Security log'; return $false }
  if (-not $info.enabled) { Set-Fail 'source-off: the Security log is switched off on this PC'; return $false }
  if ($null -eq $info.oldest) { Set-Fail 'source-off: the Security log has nothing in it'; return $false }
  $script:Coverage = Utc $info.oldest
  return $true
}

# ---------- accounts.events ----------
# Account changes on or after the chosen date, oldest first, so the hours
# around the scam are the last to be cut by the cap.
$AccountEventIds = @(4720, 4722, 4723, 4724, 4725, 4726, 4738, 4781, 4732, 4733)
Invoke-Check $CheckDefs[3] {
  if (-not (Set-SecurityCoverage)) { return }
  $xp = "*[System[" + (Get-IdFilter $AccountEventIds) + " and TimeCreated[@SystemTime>='" + $SinceXml + "']]]"
  $evs = @(Get-Events 'Security' $xp $EventReadMax $true)
  # Marked as cut only after the loop: Test-Stop ends a loop once the check is cut.
  $readCap = [bool]($evs.Count -ge $EventReadMax)
  if ($readCap) { Note 'accounts.events' ("More than $EventReadMax account changes since the chosen date: the earliest are listed, later ones were not read.") }
  $unread = 0
  foreach ($e in $evs) {
    if (Test-Stop) { break }
    $id = [int]$e.Id
    if ($AccountEventIds -notcontains $id) { continue }
    $f = $null
    try { $f = Get-EventFields $e } catch { $unread++; continue }
    $row = [ordered]@{
      eventId = $id; targetSid = (EvSid (Get-Field $f 'TargetSid')); targetName = (EvText (Get-Field $f 'TargetUserName'))
      subjectSid = (EvSid (Get-Field $f 'SubjectUserSid')); subjectName = (EvText (Get-Field $f 'SubjectUserName'))
      groupSid = $null; memberSid = $null; dates = @()
    }
    if ($id -eq 4781) { $nn = EvText (Get-Field $f 'NewTargetUserName'); if ($nn) { $row.targetName = $nn } }
    if ($id -eq 4732 -or $id -eq 4733) {
      # Here Target is the GROUP and Member is the account added or removed.
      $row.groupSid = $row.targetSid
      $row.memberSid = EvSid (Get-Field $f 'MemberSid')
      $row.targetSid = $row.memberSid
      $mn = EvText (Get-Field $f 'MemberName')
      $row.targetName = $mn
    }
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $e.TimeCreated 'event-time'
    $row.dates = @($dates.ToArray())
    Add-Row $row
  }
  if ($readCap) { $script:Truncated = $true }
  if ($unread -gt 0) { Set-Fail ("error: $unread account events could not be read") }
}

# ---------- accounts.signins ----------
# Sign-ins on or after the chosen date: 4624 and 4625 of the logon types the
# contract keeps (asked of the log itself), and 4648. Service and system
# accounts are left out by SID. Two questions, each oldest first and capped;
# when one is capped, anything after its last event is dropped from both, so
# the list never has a hole in the middle.
$SigninTypes = @(2, 3, 7, 10, 11)
function Test-ServiceSid { param([string]$s)
  if (-not $s) { return $false }
  return [bool]($s -eq 'S-1-5-18' -or $s -eq 'S-1-5-19' -or $s -eq 'S-1-5-20' -or $s -like 'S-1-5-90-*' -or $s -like 'S-1-5-96-*')
}
Invoke-Check $CheckDefs[4] {
  if (-not (Set-SecurityCoverage)) { return }
  $typeFilter = ($SigninTypes | ForEach-Object { "Data[@Name='LogonType']='" + $_ + "'" }) -join ' or '
  $xpA = "*[System[(EventID=4624 or EventID=4625) and TimeCreated[@SystemTime>='" + $SinceXml + "']] and EventData[" + $typeFilter + "]]"
  $xpB = "*[System[(EventID=4648) and TimeCreated[@SystemTime>='" + $SinceXml + "']]]"
  $a = @(Get-Events 'Security' $xpA $SigninReadMax $true)
  $b = @(Get-Events 'Security' $xpB $SigninReadMax $true)
  $cutoff = $null
  foreach ($set in @(@{ list = $a }, @{ list = $b })) {
    if ($set.list.Count -ge $SigninReadMax) {
      $t = $set.list[$set.list.Count - 1].TimeCreated
      if ($null -eq $cutoff -or $t -lt $cutoff) { $cutoff = $t }
    }
  }
  if ($null -ne $cutoff) {
    Note 'accounts.signins' ('There were more sign-in events since the chosen date than this check reads: only those up to ' + (Utc $cutoff) + ' (UTC) are listed.')
    $script:Truncated = $true
  }
  $rowCap = $false
  $all = @(@($a) + @($b) | Where-Object { $null -eq $cutoff -or $_.TimeCreated -le $cutoff } | Sort-Object -Property TimeCreated)
  $unread = 0
  foreach ($e in $all) {
    if ($script:Watch.ElapsedMilliseconds -gt $script:Budget) { $script:TimedOut = $true; break }
    if ($script:Rows.Count -ge $script:MaxRows) { $script:Truncated = $true; $rowCap = $true; break }
    $id = [int]$e.Id
    $f = $null
    try { $f = Get-EventFields $e } catch { $unread++; continue }
    $lt = $null
    $tsid = $null
    $elev = $null
    if ($id -eq 4648) {
      if (Test-ServiceSid (EvSid (Get-Field $f 'SubjectUserSid'))) { continue }
    } else {
      $lt = EvInt (Get-Field $f 'LogonType')
      if ($null -eq $lt -or $SigninTypes -notcontains $lt) { continue }
      $tsid = EvSid (Get-Field $f 'TargetUserSid')
      if (Test-ServiceSid $tsid) { continue }
      # %%1842 = yes, %%1843 = no [OWN; VERIFY]. 4625 has no such field.
      $et = EvText (Get-Field $f 'ElevatedToken')
      if ($et -eq '%%1842') { $elev = $true } elseif ($et -eq '%%1843') { $elev = $false }
    }
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $e.TimeCreated 'event-time'
    Add-Row ([ordered]@{
      eventId = $id; logonType = $lt; targetSid = $tsid; targetName = (EvText (Get-Field $f 'TargetUserName'))
      address = (EvText (Get-Field $f 'IpAddress')); workstation = (EvText (Get-Field $f 'WorkstationName'))
      processName = (EvText (Get-Field $f 'ProcessName')); elevated = $elev; dates = @($dates.ToArray())
    })
  }
  if ($rowCap) { Note 'accounts.signins' ("The list stops at $($script:MaxRows) sign-ins; the earliest since the chosen date are the ones listed.") }
  if ($unread -gt 0) { Set-Fail ("error: $unread sign-in events could not be read") }
}

# ---------- accounts.remotesignins ----------
# Remote Desktop's own logs, on or after the chosen date. A log that does not
# exist on this PC is said in a note; one that is switched off fails the
# check. Coverage is the reach of the SHORTEST log that has events.
$RemoteLogs = @(
  @{ key = 'rcm';     log = 'Microsoft-Windows-TerminalServices-RemoteConnectionManager/Operational'; ids = @(1149) }
  @{ key = 'lsm';     log = 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational';     ids = @(21, 24, 25) }
  @{ key = 'rdpcore'; log = 'Microsoft-Windows-RemoteDesktopServices-RdpCoreTS/Operational';          ids = @(131) }
)
Invoke-Check $CheckDefs[5] {
  # A part runs in a scope of its own, so what it finds is kept in a table.
  $st = @{ missing = 0; latest = $null; capped = $false }
  $found = New-Object System.Collections.ArrayList
  foreach ($L in $RemoteLogs) {
    Invoke-Part ('the log ' + $L.log) {
      $info = Get-LogInfo $L.log
      if (-not $info.exists) { $st.missing++; Note 'accounts.remotesignins' ('The Remote Desktop log ' + $L.key + ' does not exist on this PC.'); return }
      if (-not $info.enabled) { Set-Fail ('source-off: the Remote Desktop log ' + $L.key + ' is switched off on this PC'); return }
      if ($null -ne $info.oldest -and ($null -eq $st.latest -or $info.oldest -gt $st.latest)) { $st.latest = $info.oldest }
      $xp = "*[System[" + (Get-IdFilter $L.ids) + " and TimeCreated[@SystemTime>='" + $SinceXml + "']]]"
      $evs = @(Get-Events $L.log $xp $RemoteReadMax $true)
      if ($evs.Count -ge $RemoteReadMax) { $st.capped = $true; Note 'accounts.remotesignins' ('The Remote Desktop log ' + $L.key + ' has more events since the chosen date than this check reads: the earliest are listed.') }
      foreach ($e in $evs) { [void]$found.Add(@{ key = $L.key; ev = $e }) }
    }
  }
  if ($st.missing -eq $RemoteLogs.Count) { Set-Fail 'source-off: none of the three Remote Desktop logs exists on this PC' }
  if ($null -ne $st.latest) { $script:Coverage = Utc $st.latest }
  $unread = 0
  foreach ($x in @($found.ToArray() | Sort-Object -Property { $_.ev.TimeCreated })) {
    if (Test-Stop) { break }
    $e = $x.ev
    $f = $null
    try { $f = Get-EventFields $e } catch { $unread++; continue }
    $user = $null; $addr = $null; $sess = $null; $atPc = $false
    switch ($x.key) {
      'rcm' {
        $u = EvText (Get-Field $f 'Param1'); $dom = EvText (Get-Field $f 'Param2')
        if ($u -and $dom) { $user = Cut ($dom + '\' + $u) $ShortTextMax } else { $user = $u }
        $addr = EvText (Get-Field $f 'Param3')
      }
      'lsm' {
        $user = EvText (Get-Field $f 'User')
        $addr = EvText (Get-Field $f 'Address')
        $sess = EvInt (Get-Field $f 'SessionID')
        # A session at the PC itself says LOCAL: not from another computer.
        # (A flag, not "continue": inside a switch, continue only ends the switch.)
        if (-not $addr -or $addr -ieq 'LOCAL') { $atPc = $true }
      }
      'rdpcore' { $addr = EvText (Get-Field $f 'ClientIP') }
    }
    if ($atPc) { continue }
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $e.TimeCreated 'event-time'
    Add-Row ([ordered]@{ log = $x.key; eventId = [int]$e.Id; user = $user; address = $addr; sessionId = $sess; dates = @($dates.ToArray()) })
  }
  if ($st.capped) { $script:Truncated = $true }
  if ($unread -gt 0) { Set-Fail ("error: $unread Remote Desktop events could not be read") }
}

# ---------- accounts.logscleared ----------
# Every "log cleared" event still on the PC, whatever its date, newest first:
# Security 1102 and System 104 (which names the log that was cleared).
Invoke-Check $CheckDefs[6] {
  $oldestEach = New-Object System.Collections.ArrayList
  $capHit = @{ v = $false }
  $logs = @(
    @{ key = 'security'; log = 'Security'; id = 1102 }
    @{ key = 'system';   log = 'System';   id = 104 }
  )
  $rows = New-Object System.Collections.ArrayList
  foreach ($L in $logs) {
    Invoke-Part ('the ' + $L.log + ' log') {
      $info = Get-LogInfo $L.log
      if (-not $info.exists -or -not $info.enabled) { Set-Fail ('source-off: the ' + $L.log + ' log is not there or is switched off'); return }
      if ($null -eq $info.oldest) { Set-Fail ('source-off: the ' + $L.log + ' log has nothing in it'); return }
      [void]$oldestEach.Add($info.oldest)
      $xp = "*[System[Provider[@Name='Microsoft-Windows-Eventlog'] and (EventID=" + $L.id + ")]]"
      $evs = @(Get-Events $L.log $xp $ClearedReadMax $false)
      if ($evs.Count -ge $ClearedReadMax) { $capHit.v = $true; Note 'accounts.logscleared' ('The ' + $L.log + ' log holds more "log cleared" events than this check reads: the newest are listed.') }
      foreach ($e in $evs) { [void]$rows.Add(@{ key = $L.key; ev = $e }) }
    }
  }
  if ($oldestEach.Count -eq $logs.Count) { $script:Coverage = Utc (@($oldestEach.ToArray() | Sort-Object)[-1]) }
  $unread = 0
  foreach ($x in @($rows.ToArray() | Sort-Object -Property { $_.ev.TimeCreated } -Descending)) {
    if (Test-Stop) { break }
    $e = $x.ev
    $f = $null
    try { $f = Get-EventFields $e } catch { $unread++; continue }
    $cleared = $null
    if ($x.key -eq 'system') { $cleared = EvText (Get-Field $f 'Channel') }
    $dates = New-Object System.Collections.ArrayList
    Add-Date $dates $e.TimeCreated 'event-time'
    Add-Row ([ordered]@{
      log = $x.key; eventId = [int]$e.Id; clearedLog = $cleared
      subjectSid = (EvSid (Get-Field $f 'SubjectUserSid')); subjectName = (EvText (Get-Field $f 'SubjectUserName')); dates = @($dates.ToArray())
    })
  }
  if ($capHit.v) { $script:Truncated = $true }
  if ($unread -gt 0) { Set-Fail ("error: $unread log-cleared events could not be read") }
}

# ---------- accounts.autologon ----------
# The password Windows may keep for signing in by itself is a SECRET: only
# whether it is there. A password kept as a protected secret instead (the
# Sysinternals Autologon way) cannot be seen without changing something.
Invoke-Check $CheckDefs[7] {
  Add-SettingRows 'accounts.autologon'
  Note 'accounts.autologon' 'Only a password stored in the registry is looked for. A sign-in password Windows keeps as a protected secret cannot be seen from here, so automatic sign-in may still be set up even when no password is listed.'
}

# ---------- accounts.proxy ----------
Invoke-Check $CheckDefs[8] {
  Add-SettingRows 'accounts.proxy'
}

# ---------- accounts.hosts ----------
# The file Windows' DataBasePath points at (normally ...\System32\drivers\etc),
# its lines that do something, and its two times. No hosts file at all is
# allowed by Windows and is 'empty' with a note. When the file has more lines
# than the cap, lines that point somewhere other than this PC or nowhere
# (0.0.0.0, 127.0.0.1, ::1, the usual ad-blocking lists) are kept first.
$HostsLocal = @('0.0.0.0', '127.0.0.1', '::1', '::', '0:0:0:0:0:0:0:0', '0:0:0:0:0:0:0:1')
Invoke-Check $CheckDefs[9] {
  $defaultDir = $SysRoot + '\System32\drivers\etc'
  $dir = $defaultDir
  $tk = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters'
  if (-not $tk) { Set-Fail 'error: the network settings key (Tcpip\Parameters) was not found, so where the hosts file is could not be told'; return }
  try {
    $db = Get-ValText $tk 'DataBasePath'
    if ($db) {
      $x = (Expand-Vars $db.Trim() $false).TrimEnd('\')
      if ($script:VarsLeft -or $x -notmatch '^[A-Za-z]:\\') { Set-Fail 'error: the hosts folder setting (DataBasePath) names a folder this check cannot work out'; return }
      $dir = $x
    }
  } finally { Close-Key $tk }
  $path = $dir + '\hosts'
  $isDefault = [bool]($dir -ieq $defaultDir)
  if (-not $isDefault) { Note 'accounts.hosts' 'Windows has been told to use a hosts file in a folder other than the usual one.' }
  $item = Get-FileItem $path
  if (-not $item) {
    if (Test-FileUnread) { return }
    Note 'accounts.hosts' 'There is no hosts file, which Windows allows.'
    return
  }
  $dates = New-Object System.Collections.ArrayList
  Add-Date $dates $item.CreationTimeUtc 'file-created'
  Add-Date $dates $item.LastWriteTimeUtc 'file-modified'
  $read = Read-TmFileHead $path $HostsMaxBytes
  if ($read.cut) { Note 'accounts.hosts' ('The hosts file is larger than ' + [int]($HostsMaxBytes / 1048576) + ' MB: only its start was read.'); $script:Truncated = $true }
  $text = ConvertFrom-FileBytes $read.bytes
  $away = New-Object System.Collections.ArrayList
  $local = New-Object System.Collections.ArrayList
  $n = 0
  foreach ($raw in ($text -split "`r`n|`n|`r")) {
    $n++
    $t = $raw.Trim()
    if (-not $t -or $t.StartsWith('#')) { continue }
    $body = $t
    $hash = $body.IndexOf('#')
    if ($hash -ge 0) { $body = $body.Substring(0, $hash).Trim() }
    $parts = @($body -split '\s+' | Where-Object { $_ })
    if ($parts.Count -eq 0) { continue }
    $names = @()
    if ($parts.Count -gt 1) { $names = @($parts[1..($parts.Count - 1)] | Select-Object -First $HostsNamesMax | ForEach-Object { Cut "$_" 255 }) }
    $row = [ordered]@{ path = $path; defaultPath = $isDefault; lineNumber = $n; address = (Cut "$($parts[0])" 255); names = @($names); raw = (Cut $raw.TrimEnd() 1000); dates = @($dates.ToArray()) }
    if ($HostsLocal -contains $parts[0]) { [void]$local.Add($row) } else { [void]$away.Add($row) }
  }
  foreach ($row in @($away.ToArray() + $local.ToArray())) { Add-Row $row }
  if ($read.cut -and $script:Rows.Count -eq 0) { Set-Fail 'error: the start of the hosts file holds nothing but comments and the rest was too large to read, so it is not known whether a line further down does something' }
  if ($script:Truncated -and ($away.Count + $local.Count) -gt $script:MaxRows) {
    Note 'accounts.hosts' ("The hosts file has $($away.Count + $local.Count) lines that do something; $($script:MaxRows) are listed, the ones that send names somewhere other than this PC first.")
  }
}

# ---------- accounts.dns ----------
# Name servers per network interface, IPv4 and IPv6, set by hand (NameServer)
# or handed out by the router (DhcpNameServer). Only interfaces that have one.
# The key time is weak: renewing a router lease rewrites it.
Invoke-Check $CheckDefs[10] {
  $aliases = @{}
  Invoke-Part 'the names of the network connections' {
    $nk = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Control\Network\{4D36E972-E325-11CE-BFC1-08002BE10318}'
    if ($nk) {
      try {
        foreach ($g in @($nk.GetSubKeyNames())) {
          $ck = $nk.OpenSubKey("$g\Connection")
          if ($ck) { $nm = Get-ValText $ck 'Name'; if ($nm) { $aliases["$g".ToUpperInvariant()] = (Cut $nm $ShortTextMax) }; Close-Key $ck }
        }
      } finally { Close-Key $nk }
    }
  }
  $fams = @(
    @{ family = 'ipv4'; path = 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces'; required = $true }
    @{ family = 'ipv6'; path = 'HKLM\SYSTEM\CurrentControlSet\Services\Tcpip6\Parameters\Interfaces'; required = $false }
  )
  foreach ($F in $fams) {
    Invoke-Part ('the ' + $F.family + ' network interfaces') {
      $ik = Open-Key $F.path
      if (-not $ik) {
        if ($F.required) { Set-Fail ('error: the list of ' + $F.family + ' network interfaces was not found') }
        return
      }
      try {
        foreach ($g in @($ik.GetSubKeyNames())) {
          if (Test-Stop) { break }
          if ("$g" -notmatch '^\{[0-9A-Fa-f-]{36}\}\z') { continue }
          $k = $ik.OpenSubKey("$g")
          if (-not $k) { continue }
          try {
            $st = @("$(Get-ValText $k 'NameServer')" -split '[,\s]+' | Where-Object { $_ } | Select-Object -First $DnsServersMax | ForEach-Object { Cut "$_" 64 })
            $dh = @("$(Get-ValText $k 'DhcpNameServer')" -split '[,\s]+' | Where-Object { $_ } | Select-Object -First $DnsServersMax | ForEach-Object { Cut "$_" 64 })
            if ($st.Count -eq 0 -and $dh.Count -eq 0) { continue }
            $dates = New-Object System.Collections.ArrayList
            Add-Date $dates (Get-KeyTime $k) 'reg-key-lastwrite'
            $alias = $null
            if ($aliases.ContainsKey("$g".ToUpperInvariant())) { $alias = $aliases["$g".ToUpperInvariant()] }
            Add-Row ([ordered]@{ interfaceGuid = "$g".ToUpperInvariant(); interfaceAlias = $alias; family = $F.family; staticServers = @($st); dhcpServers = @($dh); dates = @($dates.ToArray()) })
          } finally { Close-Key $k }
        }
      } finally { Close-Key $ik }
    }
  }
}

# ---------- accounts.portproxy ----------
# Ports Windows forwards (netsh interface portproxy keeps them here): the
# value name is where it listens, the data where it sends. No key = none.
Invoke-Check $CheckDefs[11] {
  $base = 'HKLM\SYSTEM\CurrentControlSet\Services\PortProxy'
  foreach ($kind in @('v4tov4', 'v4tov6', 'v6tov4', 'v6tov6')) {
    if (Test-Stop) { break }
    Invoke-Part ('port forwarding ' + $kind) {
      $p = $base + '\' + $kind + '\tcp'
      $k = Open-Key $p
      if (-not $k) { return }
      try {
        $t = Get-KeyTime $k
        foreach ($n in @($k.GetValueNames())) {
          if (Test-Stop) { break }
          $listen = Str "$n"
          $connect = Get-ValText $k "$n"
          if (-not $listen -or -not $connect) { continue }
          $dates = New-Object System.Collections.ArrayList
          Add-Date $dates $t 'reg-key-lastwrite'
          Add-Row ([ordered]@{ kind = $kind; listen = (Cut $listen $ShortTextMax); connect = (Cut $connect $ShortTextMax); dates = @($dates.ToArray()) })
        }
      } finally { Close-Key $k }
    }
  }
}

# ---------- accounts.extensions ----------
# Chrome and Edge extensions in the chosen account. For each browser profile
# folder: every Extensions\<id>\<version>\manifest.json (size-capped), plus
# every extension the profile's preference files say was loaded from a folder
# of its own (unpacked or from a command line), which lives outside
# Extensions. The preference files give how each was installed, when, and
# whether it is switched on. Force-install policies are read for the PC and
# for the chosen account. No browser database is opened.
$Browsers = @(
  @{ name = 'chrome'; userData = 'AppData\Local\Google\Chrome\User Data'; forcelist = 'SOFTWARE\Policies\Google\Chrome\ExtensionInstallForcelist' }
  @{ name = 'edge';   userData = 'AppData\Local\Microsoft\Edge\User Data'; forcelist = 'SOFTWARE\Policies\Microsoft\Edge\ExtensionInstallForcelist' }
)
$ExtIdRe = '^[a-p]{32}\z'

# A small JSON file, or null when it is missing, too big or not JSON. $why
# says which, for the caller's count.
$script:JsonWhy = $null
function Read-SmallJson { param([string]$path, [int]$max)
  $script:JsonWhy = $null
  $item = Get-FileItem $path
  if (-not $item) {
    if (Test-FileUnread) { $script:JsonWhy = 'unread' } else { $script:JsonWhy = 'missing' }
    return $null
  }
  # An online-only (cloud) file is never opened: reading it would make the
  # sync client download it, and this script only reads what is on the PC.
  if (Test-CloudOnly $item) { $script:JsonWhy = 'cloud'; return $null }
  if ([long]$item.Length -gt $max) { $script:JsonWhy = 'big'; return $null }
  $r = Read-TmFileHead $path $max
  $t = ConvertFrom-FileBytes $r.bytes
  try { return ($t | ConvertFrom-Json) } catch { $script:JsonWhy = 'bad'; return $null }
}
function Get-Prop { param($o, [string]$name)
  if ($null -eq $o) { return $null }
  $p = $o.PSObject.Properties[$name]
  if ($p) { return $p.Value }
  return $null
}
# "__MSG_appName__" names are looked up in the extension's own messages.json.
function Resolve-ExtName { param($manifest, [string]$dir)
  $n = Get-Prop $manifest 'name'
  if ($null -eq $n) { return $null }
  $n = "$n"
  $m = [regex]::Match($n, '^__MSG_([A-Za-z0-9_@]+)__\z')
  if (-not $m.Success) { return (Cut $n $ShortTextMax) }
  $loc = "$(Get-Prop $manifest 'default_locale')"
  if ($loc -notmatch '^[A-Za-z0-9_-]{1,20}\z') { $loc = 'en' }
  $msgs = Read-SmallJson ($dir + '\_locales\' + $loc + '\messages.json') $ManifestMaxBytes
  if ($null -eq $msgs) { return $null }
  foreach ($p in @($msgs.PSObject.Properties)) {
    if ($p.Name -ieq $m.Groups[1].Value) { $v = Get-Prop $p.Value 'message'; if ($v) { return (Cut "$v" $ShortTextMax) } }
  }
  return $null
}
function Get-ExtPermissions { param($manifest)
  $list = New-Object System.Collections.ArrayList
  foreach ($field in @('permissions', 'host_permissions')) {
    foreach ($p in @(Get-Prop $manifest $field)) {
      if ($p -is [string] -and $p -and $list.Count -lt $PermissionsMax -and -not $list.Contains($p)) { [void]$list.Add((Cut $p 200)) }
    }
  }
  return @($list.ToArray())
}
# Chrome's times: microseconds since 1 January 1601 (UTC), as text.
function ConvertFrom-ChromeTime { param($v)
  $s = "$v"
  if ($s -notmatch '^[0-9]{11,18}\z') { return $null }
  try { return [DateTime]::FromFileTimeUtc([long]$s * 10) } catch { return $null }
}

Invoke-Check $CheckDefs[12] {
  if (-not $ProfileExists) { Set-Fail $ProfileWhy; return }
  # Ids forced in by a policy, for the PC and for the chosen account.
  $forced = @{}
  foreach ($B in $Browsers) {
    $places = @('HKLM\' + $B.forcelist)
    if ($HiveLoaded) { $places += ('HKU\' + $Sid + '\' + $B.forcelist) } else { Set-Fail $HiveWhy }
    foreach ($p in $places) {
      Invoke-Part ('the extension policy of ' + $B.name) {
        $k = Open-Key $p
        if ($k) {
          try {
            foreach ($n in @($k.GetValueNames())) {
              $v = "$(Get-ValText $k "$n")"
              $id = @($v -split ';')[0].Trim().ToLowerInvariant()
              if ($id -match $ExtIdRe) { $forced[$B.name + '|' + $id] = $true }
            }
          } finally { Close-Key $k }
        }
      }
    }
  }
  $seenForced = @{}
  $cnt = @{ badManifests = 0; badPrefs = 0; cloudManifests = 0 }
  foreach ($B in $Browsers) {
    if (Test-Stop) { break }
    $ud = JoinP $ProfilePath $B.userData
    $udItem = Get-FileItem $ud
    if (-not $udItem) { [void](Test-FileUnread); continue }
    $profilesHere = New-Object System.Collections.ArrayList
    Invoke-Part ('the ' + $B.name + ' profile folders') {
      foreach ($d in @(Get-ChildItem -LiteralPath $ud -Force | Where-Object { $_.PSIsContainer })) { [void]$profilesHere.Add($d) }
    }
    foreach ($bp in @($profilesHere.ToArray())) {
      if (Test-Stop) { break }
      $bpDir = JoinP $ud $bp.Name
      $extDir = JoinP $bpDir 'Extensions'
      $hasExt = [bool](Test-There $extDir)
      $hasPrefs = [bool]((Test-There (JoinP $bpDir 'Preferences')) -or (Test-There (JoinP $bpDir 'Secure Preferences')))
      if (-not $hasExt -and -not $hasPrefs) { continue }
      Invoke-Part ('one ' + $B.name + ' profile') {
        # What the preference files say about each extension: Secure
        # Preferences first, Preferences filling gaps.
        $settings = @{}
        foreach ($pf in @('Secure Preferences', 'Preferences')) {
          $j = Read-SmallJson (JoinP $bpDir $pf) $PrefsMaxBytes
          if ($null -eq $j) {
            if ($script:JsonWhy -ne 'missing') {
              $cnt.badPrefs++
              # Extensions loaded from a folder outside the browser (unpacked
              # or from the command line) are listed ONLY in these files, so
              # without them the check cannot say it looked (CR-01).
              if ($script:JsonWhy -eq 'unread') { Set-Fail 'access-denied: a browser preference file could not be opened, so extensions loaded from a folder outside the browser could not be looked for' }
              else { Set-Fail 'error: a browser preference file could not be read (too big, not valid or stored online only), so extensions loaded from a folder outside the browser could not be looked for' }
            }
            continue
          }
          $es = Get-Prop (Get-Prop $j 'extensions') 'settings'
          if ($null -eq $es) { continue }
          foreach ($p in @($es.PSObject.Properties)) {
            if ($p.Name -match $ExtIdRe -and -not $settings.ContainsKey($p.Name)) { $settings[$p.Name] = $p.Value }
          }
        }
        $done = @{}
        $ids = @()
        if ($hasExt) { $ids = @(Get-ChildItem -LiteralPath $extDir -Force | Where-Object { $_.PSIsContainer -and $_.Name -cmatch $ExtIdRe }) }
        $work = New-Object System.Collections.ArrayList
        foreach ($idDir in $ids) { [void]$work.Add(@{ id = $idDir.Name; folder = $idDir; outside = $null }) }
        foreach ($sid2 in @($settings.Keys | Sort-Object)) {
          $st = $settings[$sid2]
          $loc = Get-Prop $st 'location'
          $sp = "$(Get-Prop $st 'path')"
          if (($loc -eq 4 -or $loc -eq 8) -and $sp -match '^[A-Za-z]:\\') { [void]$work.Add(@{ id = $sid2; folder = $null; outside = $sp.TrimEnd('\') }) }
        }
        foreach ($w in @($work.ToArray())) {
          if (Test-Stop) { break }
          if ($done.ContainsKey($w.id)) { continue }
          $done[$w.id] = $true
          $dates = New-Object System.Collections.ArrayList
          $verDir = $null
          if ($w.folder) {
            Add-Date $dates $w.folder.CreationTimeUtc 'folder-created'
            $idPath = JoinP $extDir $w.id
            $vers = @(Get-ChildItem -LiteralPath $idPath -Force | Where-Object { $_.PSIsContainer -and (Test-There (JoinP (JoinP $idPath $_.Name) 'manifest.json')) } | Sort-Object -Property LastWriteTimeUtc -Descending)
            if ($vers.Count -gt 0) { $verDir = JoinP $idPath $vers[0].Name }
          } else {
            $verDir = $w.outside
            $oi = Get-FileItem $w.outside
            if ($oi) { Add-Date $dates $oi.CreationTimeUtc 'folder-created' } else { [void](Test-FileUnread) }
          }
          $manifest = $null
          if ($verDir) {
            $mp = JoinP $verDir 'manifest.json'
            $manifest = Read-SmallJson $mp $ManifestMaxBytes
            if ($null -eq $manifest) { if ($script:JsonWhy -eq 'cloud') { $cnt.cloudManifests++ } else { $cnt.badManifests++ } }
            else { $mi = Get-FileItem $mp; if ($mi) { Add-Date $dates $mi.LastWriteTimeUtc 'file-modified' } }
          } else { $cnt.badManifests++ }
          $st = $null; if ($settings.ContainsKey($w.id)) { $st = $settings[$w.id] }
          $loc = $null
          $lv = Get-Prop $st 'location'
          if ($null -ne $lv -and "$lv" -match '^[0-9]{1,3}\z') { $loc = [int]"$lv" }
          $enabled = $null
          $state = Get-Prop $st 'state'
          $dr = Get-Prop $st 'disable_reasons'
          if ($null -ne $state -and "$state" -match '^[0-9]+\z') { $enabled = [bool]([int]"$state" -eq 1) }
          elseif ($null -ne $dr) {
            if ($dr -is [array]) { $enabled = [bool]($dr.Count -eq 0) }
            elseif ("$dr" -match '^[0-9]+\z') { $enabled = [bool]([long]"$dr" -eq 0) }
          }
          $inst = ConvertFrom-ChromeTime (Get-Prop $st 'first_install_time')
          if ($null -eq $inst) { $inst = ConvertFrom-ChromeTime (Get-Prop $st 'install_time') }
          Add-Date $dates $inst 'extension-installed'
          $outside = $null
          if ($w.outside -and -not (Under $w.outside $ud)) { $outside = Cut $w.outside 1000 }
          $mv = $null
          $mvv = Get-Prop $manifest 'manifest_version'
          if ($null -ne $mvv -and "$mvv" -match '^[0-9]{1,2}\z') { $mv = [int]"$mvv" }
          $ver = Str (Get-Prop $manifest 'version')
          if (-not $ver -and $w.folder -and $verDir) { $ver = Leaf $verDir }
          $isForced = [bool]($forced.ContainsKey($B.name + '|' + $w.id))
          if ($isForced) { $seenForced[$B.name + '|' + $w.id] = $true }
          $nameDir = $verDir
          Add-Row ([ordered]@{
            browser = $B.name; browserProfile = (Cut "$($bp.Name)" $ShortTextMax); extensionId = $w.id
            name = $(if ($manifest) { Resolve-ExtName $manifest $nameDir } else { $null })
            version = $(if ($ver) { Cut $ver 64 } else { $null }); manifestVersion = $mv
            permissions = @(Get-ExtPermissions $manifest); forcedByPolicy = $isForced; installLocation = $loc
            outsidePath = $outside; enabled = $enabled; dates = @($dates.ToArray())
          })
        }
      }
    }
  }
  if ($cnt.badManifests -gt 0) { Note 'accounts.extensions' ("The manifest of $($cnt.badManifests) extensions could not be read (missing, too big or not valid), so their name and permissions are not known.") }
  if ($cnt.cloudManifests -gt 0) { Note 'accounts.extensions' ("The manifest of $($cnt.cloudManifests) extensions is stored online only, so it was not opened (opening it would download it): their name and permissions are not known.") }
  if ($cnt.badPrefs -gt 0) { Note 'accounts.extensions' ("$($cnt.badPrefs) browser preference files could not be read (too big or not valid), so how some extensions were installed, when, and whether they are switched on is not known.") }
  $pending = 0
  foreach ($k in @($forced.Keys)) { if (-not $seenForced.ContainsKey($k)) { $pending++ } }
  if ($pending -gt 0) { Note 'accounts.extensions' ("$pending extensions are forced in by a policy but are not in this account's browser profiles (yet).") }
}

$out.checks = @($script:Checks.ToArray())
$out | ConvertTo-Json -Depth 8 -Compress
