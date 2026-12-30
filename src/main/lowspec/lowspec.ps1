# Low-spec PC: everything this feature reads from or writes to Windows.
# Windows PowerShell 5.1. ASCII only.
#
#   -Mode facts     the parts the bands are judged by (memory, processor, Windows drive)
#   -Mode fair      the checks an idle reading needs (sign-in time, how Windows started, ...)
#   -Mode list      what could be switched off on this PC, and how each is set now
#   -Mode apply     make the chosen changes        (-PlanB64: the plan from TM Toolset)
#   -Mode check     after the restart: did each change take?   (-RecordId)
#   -Mode putback   put everything in one undo record back      (-RecordId)
#   -Mode attach    add a reading to an undo record             (-RecordId, -PlanB64)
#   -Mode table     the fixed list of settings (for the tests)
#   -LoadOnly       define the functions and stop (for the tests)
#
# Rules this file keeps:
#   - WHERE a setting is written comes from the fixed lists in this file, never
#     from the plan and never from an undo record. A start-up program's name
#     does come from the record, and is used only as a value name inside
#     Windows' own fixed start-up lists.
#   - Per-user settings are written for the person signed in at the screen
#     (HKEY_USERS\<their account number>), never the administrator's HKCU.
#   - The undo record is written before anything is changed, and then read back
#     from the PC through the same check "list" and "put back" use. Apply works
#     only from the record as it was read back: no record that put back would
#     accept, no change. A setting already held in a way the record could not
#     put back (Test-LsBefore) is refused and left exactly as it is.
#   - Each change is written, then read back. One that Windows refuses is put
#     back to how it was, reported, and taken out of the record. Nothing is forced.
#   - System Restore is switched off again only where it was known to be off
#     (Windows' own switch said off AND the PC held no restore point), and only
#     while the one restore point on the PC is TM Toolset's own. In every other
#     case it is left on (switching it off deletes the customer's restore
#     points) and the answer says so.
#   - The undo folder is never taken over: one that an administrator or Windows
#     does not already own is refused, and a new one is made already locked.
#   - Put back goes value by value: each value still as TM Toolset left it goes
#     back, each one changed since is left and listed. A record that has been
#     put back is never put back a second time.
#   - The undo record holds no account name, PC name, customer, ticket or
#     command line. A user is recorded only by Windows account number (SID).
#   - Every check can fail on its own: it then reports null ("not known").
#
# Output: one JSON object on stdout. Progress: @@STEP@@{json} lines on stderr.

param(
  [string]$Mode = 'list',
  [string]$PlanB64 = '',
  [string]$RecordId = '',
  [switch]$LoadOnly
)

$ErrorActionPreference = 'Stop'
# TM Toolset reads this script's output as UTF-8. Without this line Windows
# PowerShell writes it in the PC's own code page, and a start-up program's name
# with an accent or a (R) sign in it would come back changed.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

# ---- the fixed lists ----------------------------------------------------------

$script:LsVersion = 1
$script:LsMaxFile = 262144          # an undo record bigger than this is not read
$script:LsMaxRows = 64
$script:LsSidRe = '^S-1-(5-21|12-1)(-[0-9]{1,10}){3,6}$'
$script:LsIdRe = '^ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$'
$script:LsTaskRe = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
$script:LsOffBytes = '030000000000000000000000'
$script:LsRestoreName = 'TM Toolset: before low-spec changes'
# Who may own, and who may write to, the undo records and their folder:
# Administrators and Windows itself (SYSTEM). Nobody else.
$script:LsTrusted = @('S-1-5-32-544', 'S-1-5-18')
# Any right that changes a file or folder, its contents, its permissions or its
# owner: write data, append, write attributes (both kinds), delete, delete
# children, change permissions, take ownership, and the two "generic" forms.
$script:LsWriteMask = [long]1343029590

# Settings TM Toolset may change. scope: machine = all users, user = the person at the screen.
$script:LsFixed = @(
  @{ id = 'widgets'; scope = 'machine'; vals = @(
      @{ sub = 'SOFTWARE\Policies\Microsoft\Dsh'; name = 'AllowNewsAndInterests'; t = 'dword'; d = 0 }) },
  @{ id = 'feeds'; scope = 'machine'; vals = @(
      @{ sub = 'SOFTWARE\Policies\Microsoft\Windows\Windows Feeds'; name = 'EnableFeeds'; t = 'dword'; d = 0 }) },
  @{ id = 'edge-bg'; scope = 'machine'; vals = @(
      @{ sub = 'SOFTWARE\Policies\Microsoft\Edge'; name = 'StartupBoostEnabled'; t = 'dword'; d = 0 },
      @{ sub = 'SOFTWARE\Policies\Microsoft\Edge'; name = 'BackgroundModeEnabled'; t = 'dword'; d = 0 }) },
  @{ id = 'chrome-bg'; scope = 'machine'; vals = @(
      @{ sub = 'SOFTWARE\Policies\Google\Chrome'; name = 'BackgroundModeEnabled'; t = 'dword'; d = 0 }) },
  @{ id = 'effects'; scope = 'user'; vals = @(
      @{ sub = 'Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'; name = 'EnableTransparency'; t = 'dword'; d = 0 },
      @{ sub = 'Control Panel\Desktop\WindowMetrics'; name = 'MinAnimate'; t = 'sz'; d = '0' },
      @{ sub = 'Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; name = 'TaskbarAnimations'; t = 'dword'; d = 0 }) }
)

# Windows apps with their own start-up switch (per user). The key name is fixed here.
$script:LsApps = @(
  @{ app = 'copilot'; pfn = 'Microsoft.Copilot_8wekyb3d8bbwe' },
  @{ app = 'teams'; pfn = 'MSTeams_8wekyb3d8bbwe' },
  @{ app = 'teams-old'; pfn = 'MicrosoftTeams_8wekyb3d8bbwe' },
  @{ app = 'phonelink'; pfn = 'Microsoft.YourPhone_8wekyb3d8bbwe' }
)
$script:LsAppRoot = 'Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData'

# Windows' own start-up lists. run: where the entries are. ok: where Windows keeps on/off.
$script:LsPlaces = @(
  @{ place = 'mrun'; scope = 'machine'; run = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; ok = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
  @{ place = 'mrun32'; scope = 'machine'; run = 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; ok = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32' },
  @{ place = 'mfolder'; scope = 'machine'; run = ''; ok = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' },
  @{ place = 'urun'; scope = 'user'; run = 'Software\Microsoft\Windows\CurrentVersion\Run'; ok = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
  @{ place = 'ufolder'; scope = 'user'; run = ''; ok = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' }
)

$script:LsBrowsers = @('msedge', 'chrome', 'firefox', 'brave', 'opera', 'vivaldi', 'iexplore')
$script:LsReadingKeys = @('at', 'memUsedGB', 'memTotalGB', 'cpuPct', 'diskPct', 'procs', 'startup', 'startSec')

function Step($o) {
  try { [Console]::Error.WriteLine('@@STEP@@' + ($o | ConvertTo-Json -Compress -Depth 4)) } catch { }
}

# ---- Windows only: the registry (the tests swap these six for a made-up registry) ----

function Open-LsBase([string]$Root) {
  $hive = [Microsoft.Win32.RegistryHive]::Users
  if ($Root -eq 'HKLM') { $hive = [Microsoft.Win32.RegistryHive]::LocalMachine }
  return [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, [Microsoft.Win32.RegistryView]::Registry64)
}

# -> @{ t = 'none' } | @{ t = 'dword'; d = n } | @{ t = 'sz'; d = text } | @{ t = 'bin'; d = hex } | @{ t = 'other' }
function Reg-Get([string]$Root, [string]$Sub, [string]$Name) {
  $base = Open-LsBase $Root
  try {
    $key = $base.OpenSubKey($Sub, $false)
    if ($null -eq $key) { return @{ t = 'none' } }
    try {
      if (@($key.GetValueNames()) -notcontains $Name) {
        # Value names are not case-sensitive in Windows.
        $hit = @($key.GetValueNames() | Where-Object { $_ -ieq $Name })
        if ($hit.Count -eq 0) { return @{ t = 'none' } }
      }
      $kind = $key.GetValueKind($Name)
      $raw = $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($kind -eq [Microsoft.Win32.RegistryValueKind]::DWord) {
        return @{ t = 'dword'; d = [long][BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$raw), 0) }
      }
      if ($kind -eq [Microsoft.Win32.RegistryValueKind]::String) { return @{ t = 'sz'; d = [string]$raw } }
      if ($kind -eq [Microsoft.Win32.RegistryValueKind]::Binary) {
        return @{ t = 'bin'; d = (([byte[]]$raw | ForEach-Object { $_.ToString('x2') }) -join '') }
      }
      return @{ t = 'other' }
    } finally { $key.Close() }
  } finally { $base.Close() }
}

# Text exactly as Windows holds it: plain text, or text with %NAMES% in it (not
# filled in). $null when it is not there or is not text. Read only.
function Reg-GetText([string]$Root, [string]$Sub, [string]$Name) {
  $base = Open-LsBase $Root
  try {
    $key = $base.OpenSubKey($Sub, $false)
    if ($null -eq $key) { return $null }
    try {
      $hit = @($key.GetValueNames() | Where-Object { $_ -ieq $Name })
      if ($hit.Count -eq 0) { return $null }
      $kind = $key.GetValueKind($Name)
      if ($kind -ne [Microsoft.Win32.RegistryValueKind]::String -and $kind -ne [Microsoft.Win32.RegistryValueKind]::ExpandString) { return $null }
      return [string]$key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    } finally { $key.Close() }
  } finally { $base.Close() }
}

function Reg-Set([string]$Root, [string]$Sub, [string]$Name, $Val) {
  $base = Open-LsBase $Root
  try {
    $key = $base.CreateSubKey($Sub)
    try {
      if ($Val.t -eq 'dword') {
        $n = [BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]$Val.d), 0)
        $key.SetValue($Name, $n, [Microsoft.Win32.RegistryValueKind]::DWord)
      } elseif ($Val.t -eq 'sz') {
        $key.SetValue($Name, [string]$Val.d, [Microsoft.Win32.RegistryValueKind]::String)
      } elseif ($Val.t -eq 'bin') {
        $key.SetValue($Name, [byte[]](ConvertFrom-LsHex $Val.d), [Microsoft.Win32.RegistryValueKind]::Binary)
      } else { throw 'unsupported' }
    } finally { $key.Close() }
  } finally { $base.Close() }
}

function Reg-Del([string]$Root, [string]$Sub, [string]$Name) {
  $base = Open-LsBase $Root
  try {
    $key = $base.OpenSubKey($Sub, $true)
    if ($null -eq $key) { return }
    try { $key.DeleteValue($Name, $false) } finally { $key.Close() }
  } finally { $base.Close() }
}

function Reg-KeyExists([string]$Root, [string]$Sub) {
  $base = Open-LsBase $Root
  try {
    $key = $base.OpenSubKey($Sub, $false)
    if ($null -eq $key) { return $false }
    $key.Close()
    return $true
  } finally { $base.Close() }
}

# -> @{ values = @(names); keys = @(names) }, or $null when the key is not there
function Reg-List([string]$Root, [string]$Sub) {
  $base = Open-LsBase $Root
  try {
    $key = $base.OpenSubKey($Sub, $false)
    if ($null -eq $key) { return $null }
    try { return @{ values = @($key.GetValueNames()); keys = @($key.GetSubKeyNames()) } } finally { $key.Close() }
  } finally { $base.Close() }
}

# Removes a key only when it holds nothing at all. Never removes anything inside it.
function Reg-DelKeyIfEmpty([string]$Root, [string]$Sub) {
  $l = Reg-List $Root $Sub
  if ($null -eq $l) { return }
  if (@($l.values).Count -gt 0 -or @($l.keys).Count -gt 0) { return }
  $base = Open-LsBase $Root
  try { $base.DeleteSubKey($Sub, $false) } finally { $base.Close() }
}

# ---- pure helpers ---------------------------------------------------------------

function ConvertFrom-LsHex([string]$Hex) {
  $out = New-Object byte[] ($Hex.Length / 2)
  for ($i = 0; $i -lt $out.Length; $i++) { $out[$i] = [Convert]::ToByte($Hex.Substring($i * 2, 2), 16) }
  return , $out
}

function Test-LsInt($v) { return ($v -is [int] -or $v -is [long]) }
function Test-LsNum($v) { return ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal]) }

# The property names of a JSON object, or $null when it is not one.
function Get-LsKeys($o) {
  if ($null -eq $o -or $o -isnot [System.Management.Automation.PSCustomObject]) { return $null }
  return @($o.PSObject.Properties | ForEach-Object { $_.Name })
}

# Exactly these keys: no more, no fewer.
function Test-LsKeys($o, [string[]]$Want) {
  $have = Get-LsKeys $o
  if ($null -eq $have) { return $false }
  if (@($have).Count -ne @($Want).Count) { return $false }
  foreach ($k in $Want) { if ($have -cnotcontains $k) { return $false } }
  return $true
}

# A value as the record holds it -> a clean hashtable, or $null when it is not valid.
function ConvertTo-LsVal($o) {
  $keys = Get-LsKeys $o
  if ($null -eq $keys) {
    if ($o -is [hashtable] -and $o.ContainsKey('t')) { $keys = @($o.Keys) } else { return $null }
  }
  $t = $o.t
  if ($t -isnot [string]) { return $null }
  if ($t -ceq 'none') { if (@($keys).Count -ne 1) { return $null }; return @{ t = 'none' } }
  if (@($keys).Count -ne 2 -or $keys -cnotcontains 'd') { return $null }
  $d = $o.d
  if ($t -ceq 'dword') {
    if (-not (Test-LsInt $d) -or $d -lt 0 -or $d -gt 4294967295) { return $null }
    return @{ t = 'dword'; d = [long]$d }
  }
  if ($t -ceq 'sz') {
    if ($d -isnot [string] -or $d.Length -gt 64 -or $d -match '[\x00-\x1f]') { return $null }
    return @{ t = 'sz'; d = $d }
  }
  if ($t -ceq 'bin') {
    if ($d -isnot [string] -or $d.Length -gt 128 -or ($d.Length % 2) -ne 0 -or $d -cnotmatch '^[0-9a-f]*$') { return $null }
    return @{ t = 'bin'; d = $d }
  }
  return $null
}

function Test-LsSame($a, $b) {
  if ($null -eq $a -or $null -eq $b) { return $false }
  if ($a.t -cne $b.t) { return $false }
  if ($a.t -ceq 'none') { return $true }
  if ($a.t -ceq 'dword') { return ([long]$a.d -eq [long]$b.d) }
  return ([string]$a.d -ceq [string]$b.d)
}

# Can the undo record hold this as "how the setting was before"? One test, asked
# in two places: when a change is chosen (Invoke-LsApply, before anything is
# written) and when a record is read (Test-LsRecord). Because both ask here, a
# change is never made that the record would then refuse to put back.
#   fixed:   not there at all, or a value of the setting's own kind
#   startup: no entry at all, or Windows' own 12 bytes
#   app:     Windows' own number, 0 to 4
function Test-LsBefore($Kind, $Want, $Val) {
  if ($null -eq $Val -or $Val.t -isnot [string]) { return $false }
  if ($Kind -ceq 'fixed') {
    if ($null -eq $Want) { return $false }
    return ($Val.t -ceq 'none' -or $Val.t -ceq $Want.t)
  }
  if ($Kind -ceq 'startup') { return ($Val.t -ceq 'none' -or ($Val.t -ceq 'bin' -and ([string]$Val.d).Length -eq 24)) }
  if ($Kind -ceq 'app') { return ($Val.t -ceq 'dword' -and $Val.d -ge 0 -and $Val.d -le 4) }
  return $false
}

# A start-up entry's name: used only as a value name, so it cannot steer a path.
function Test-LsName($n) {
  if ($n -isnot [string]) { return $false }
  if ($n.Length -lt 1 -or $n.Length -gt 255) { return $false }
  if ($n -match '[\x00-\x1f]') { return $false }
  # A value name is never a path. Windows allows a backslash in one, but no
  # start-up program TM Toolset offers has it, so it is refused outright.
  if ($n.Contains('\')) { return $false }
  return $true
}

function Find-LsFixed([string]$Id) { foreach ($f in $script:LsFixed) { if ($f.id -ceq $Id) { return $f } }; return $null }
function Find-LsApp([string]$App) { foreach ($a in $script:LsApps) { if ($a.app -ceq $App) { return $a } }; return $null }
function Find-LsPlace([string]$Place) { foreach ($p in $script:LsPlaces) { if ($p.place -ceq $Place) { return $p } }; return $null }

# Where one row is written. Everything but a start-up entry's name comes from
# the fixed lists above. -> @{ scope; items = @(@{ root; sub; name; want }) } or $null.
function Get-LsTargets($Row, [string]$Sid) {
  if ($Sid -cnotmatch $script:LsSidRe) { return $null }
  $kind = $Row.kind
  if ($kind -ceq 'fixed') {
    if ($Row.id -isnot [string]) { return $null }
    $f = Find-LsFixed $Row.id
    if ($null -eq $f) { return $null }
    $items = @()
    foreach ($v in $f.vals) {
      if ($f.scope -eq 'machine') { $items += @{ root = 'HKLM'; sub = $v.sub; name = $v.name; want = @{ t = $v.t; d = $v.d } } }
      else { $items += @{ root = 'HKU'; sub = ($Sid + '\' + $v.sub); name = $v.name; want = @{ t = $v.t; d = $v.d } } }
    }
    return @{ scope = $f.scope; items = $items }
  }
  if ($kind -ceq 'startup') {
    if ($Row.place -isnot [string]) { return $null }
    $p = Find-LsPlace $Row.place
    if ($null -eq $p -or -not (Test-LsName $Row.name)) { return $null }
    $want = @{ t = 'bin'; d = $script:LsOffBytes }
    if ($p.scope -eq 'machine') { return @{ scope = 'machine'; items = @(@{ root = 'HKLM'; sub = $p.ok; name = $Row.name; want = $want }) } }
    return @{ scope = 'user'; items = @(@{ root = 'HKU'; sub = ($Sid + '\' + $p.ok); name = $Row.name; want = $want }) }
  }
  if ($kind -ceq 'app') {
    if ($Row.app -isnot [string] -or $Row.task -isnot [string]) { return $null }
    $a = Find-LsApp $Row.app
    if ($null -eq $a -or $Row.task -cnotmatch $script:LsTaskRe) { return $null }
    $parent = $Sid + '_Classes\' + $script:LsAppRoot + '\' + $a.pfn
    # The task must be one Windows itself lists under the app's own key.
    $live = Reg-List 'HKU' $parent
    if ($null -eq $live -or @($live.keys) -cnotcontains $Row.task) { return $null }
    return @{ scope = 'user'; items = @(@{ root = 'HKU'; sub = ($parent + '\' + $Row.task); name = 'State'; want = @{ t = 'dword'; d = 1 } }) }
  }
  return $null
}

# A reading: numbers only. -> clean hashtable, or $null.
function ConvertTo-LsReading($o) {
  if ($null -eq $o) { return $null }
  $keys = Get-LsKeys $o
  if ($null -eq $keys) { return $null }
  $out = @{}
  foreach ($k in $keys) {
    if ($script:LsReadingKeys -cnotcontains $k) { return $null }
    $v = $o.$k
    if ($null -eq $v) { $out[$k] = $null; continue }
    if (-not (Test-LsNum $v) -or $v -lt 0 -or $v -gt 1e15) { return $null }
    $out[$k] = $v
  }
  return $out
}

# An undo record read from disk: is every part exactly what TM Toolset writes?
# -> '' when it is, else a short reason (never shown with file contents).
function Test-LsRecord($o) {
  if (-not (Test-LsKeys $o @('kind', 'v', 'id', 'at', 'app', 'build', 'sid', 'state', 'backAt', 'restore', 'readings', 'rows'))) { return 'keys' }
  if ($o.kind -cne 'tm-lowspec-undo') { return 'kind' }
  if (-not (Test-LsInt $o.v) -or $o.v -ne $script:LsVersion) { return 'version' }
  if ($o.id -isnot [string] -or $o.id -cnotmatch $script:LsIdRe) { return 'id' }
  # Times are whole seconds since 1970 (UTC): a number, so nothing can ride in on them.
  foreach ($k in @('at', 'backAt')) {
    $v = $o.$k
    if ($k -eq 'backAt' -and $null -eq $v) { continue }
    if (-not (Test-LsInt $v) -or $v -lt 1600000000 -or $v -gt 4102444800) { return $k }
  }
  if ($o.app -isnot [string] -or $o.app -cnotmatch '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$') { return 'app' }
  if (-not (Test-LsInt $o.build) -or $o.build -lt 0 -or $o.build -gt 999999) { return 'build' }
  if ($o.sid -isnot [string] -or $o.sid -cnotmatch $script:LsSidRe) { return 'sid' }
  if ($o.state -cne 'open' -and $o.state -cne 'back') { return 'state' }
  if ($null -ne $o.restore) {
    if (-not (Test-LsKeys $o.restore @('srWasOn', 'switchedOn', 'freqBefore', 'freqSet', 'made'))) { return 'restore' }
    if ($null -ne $o.restore.srWasOn -and $o.restore.srWasOn -isnot [bool]) { return 'restore' }
    foreach ($k in @('switchedOn', 'freqSet', 'made')) { if ($o.restore.$k -isnot [bool]) { return 'restore' } }
    $fb = ConvertTo-LsVal $o.restore.freqBefore
    if ($null -eq $fb -or ($fb.t -cne 'none' -and $fb.t -cne 'dword')) { return 'restore' }
  }
  if (-not (Test-LsKeys $o.readings @('before', 'after'))) { return 'readings' }
  foreach ($k in @('before', 'after')) {
    if ($null -ne $o.readings.$k -and $null -eq (ConvertTo-LsReading $o.readings.$k)) { return 'readings' }
  }
  if ($null -eq $o.rows -or $o.rows -isnot [array]) { return 'rows' }
  if (@($o.rows).Count -gt $script:LsMaxRows) { return 'rows' }
  foreach ($r in @($o.rows)) {
    $kind = $r.kind
    $want = $null
    if ($kind -ceq 'fixed') { $want = @('kind', 'id', 'scope', 'ok', 'madeKey', 'vals') }
    elseif ($kind -ceq 'startup') { $want = @('kind', 'place', 'name', 'scope', 'ok', 'madeKey', 'vals') }
    elseif ($kind -ceq 'app') { $want = @('kind', 'app', 'task', 'scope', 'ok', 'madeKey', 'vals') }
    else { return 'row' }
    if (-not (Test-LsKeys $r $want)) { return 'row' }
    if ($r.scope -cne 'machine' -and $r.scope -cne 'user') { return 'row' }
    if ($r.ok -isnot [bool] -or $r.madeKey -isnot [bool]) { return 'row' }
    if ($null -eq $r.vals -or $r.vals -isnot [array] -or @($r.vals).Count -lt 1 -or @($r.vals).Count -gt 8) { return 'row' }
    foreach ($v in @($r.vals)) {
      if (-not (Test-LsKeys $v @('b', 'a', 'k'))) { return 'row' }
      if ($null -eq (ConvertTo-LsVal $v.b) -or $null -eq (ConvertTo-LsVal $v.a)) { return 'row' }
      # How many registry keys TM Toolset had to make for this value: a small
      # count, never a path. Put back uses it only to remove keys that are empty.
      if (-not (Test-LsInt $v.k) -or $v.k -lt 0 -or $v.k -gt 8) { return 'row' }
    }
    if ($kind -ceq 'fixed') {
      if ($r.id -isnot [string]) { return 'row' }
      $f = Find-LsFixed $r.id
      if ($null -eq $f -or $f.scope -cne $r.scope -or @($r.vals).Count -ne @($f.vals).Count) { return 'row' }
      # What we set must be what this file sets: an edited "a" cannot make put back write something else.
      for ($i = 0; $i -lt @($f.vals).Count; $i++) {
        if (-not (Test-LsSame (ConvertTo-LsVal @($r.vals)[$i].a) @{ t = $f.vals[$i].t; d = $f.vals[$i].d })) { return 'row' }
        # What it was before: not there at all, or a value of this setting's own
        # kind. An edited "b" cannot make put back write any other kind of value.
        if (-not (Test-LsBefore 'fixed' @{ t = $f.vals[$i].t; d = $f.vals[$i].d } (ConvertTo-LsVal @($r.vals)[$i].b))) { return 'row' }
      }
    } elseif ($kind -ceq 'startup') {
      if ($r.place -isnot [string]) { return 'row' }
      $p = Find-LsPlace $r.place
      if ($null -eq $p -or $p.scope -cne $r.scope -or -not (Test-LsName $r.name) -or @($r.vals).Count -ne 1) { return 'row' }
      $v = @($r.vals)[0]
      if (-not (Test-LsSame (ConvertTo-LsVal $v.a) @{ t = 'bin'; d = $script:LsOffBytes })) { return 'row' }
      # Before: no entry at all, or Windows' own 12 bytes.
      if (-not (Test-LsBefore 'startup' $null (ConvertTo-LsVal $v.b))) { return 'row' }
    } else {
      if ($r.app -isnot [string] -or $r.task -isnot [string]) { return 'row' }
      if ($null -eq (Find-LsApp $r.app) -or $r.task -cnotmatch $script:LsTaskRe -or $r.scope -cne 'user' -or @($r.vals).Count -ne 1) { return 'row' }
      $v = @($r.vals)[0]
      if (-not (Test-LsSame (ConvertTo-LsVal $v.a) @{ t = 'dword'; d = 1 })) { return 'row' }
      # Before: Windows' own number for a start-up switch.
      if (-not (Test-LsBefore 'app' $null (ConvertTo-LsVal $v.b))) { return 'row' }
    }
  }
  return ''
}

# A validated record -> plain hashtables (so it can be changed and written again).
function ConvertTo-LsRecord($o) {
  $rec = [ordered]@{ kind = 'tm-lowspec-undo'; v = $script:LsVersion; id = $o.id; at = [long]$o.at; app = $o.app; build = [int]$o.build; sid = $o.sid; state = $o.state; backAt = $o.backAt; restore = $null; readings = [ordered]@{ before = (ConvertTo-LsReading $o.readings.before); after = (ConvertTo-LsReading $o.readings.after) }; rows = @() }
  if ($null -ne $o.restore) {
    $rec.restore = [ordered]@{ srWasOn = $o.restore.srWasOn; switchedOn = $o.restore.switchedOn; freqBefore = (ConvertTo-LsVal $o.restore.freqBefore); freqSet = $o.restore.freqSet; made = $o.restore.made }
  }
  $rows = @()
  foreach ($r in @($o.rows)) {
    $row = [ordered]@{ kind = $r.kind }
    if ($r.kind -ceq 'fixed') { $row.id = $r.id }
    elseif ($r.kind -ceq 'startup') { $row.place = $r.place; $row.name = $r.name }
    else { $row.app = $r.app; $row.task = $r.task }
    $row.scope = $r.scope; $row.ok = $r.ok; $row.madeKey = $r.madeKey
    $vals = @()
    foreach ($v in @($r.vals)) { $vals += [ordered]@{ b = (ConvertTo-LsVal $v.b); a = (ConvertTo-LsVal $v.a); k = [int]$v.k } }
    $row.vals = @($vals)
    $rows += $row
  }
  $rec.rows = @($rows)
  return $rec
}

function ConvertTo-LsJson($rec) { return (ConvertTo-Json -InputObject $rec -Depth 8 -Compress) }

# Text from a file -> a checked record, or @{ error = reason }.
function Read-LsRecordText([string]$Text) {
  if ($null -eq $Text -or $Text.Length -gt $script:LsMaxFile) { return @{ error = 'size' } }
  $o = $null
  try { $o = ConvertFrom-Json -InputObject $Text } catch { return @{ error = 'json' } }
  $why = ''
  try { $why = Test-LsRecord $o } catch { $why = 'shape' }
  if ($why -ne '') { return @{ error = $why } }
  return @{ record = (ConvertTo-LsRecord $o) }
}

# The file name of a program from a start-up command line. Only the name
# leaves this function: the folders (which can hold an account name) do not.
function Get-LsExeLeaf([string]$Cmd) {
  if ([string]::IsNullOrWhiteSpace($Cmd)) { return '' }
  $c = $Cmd.Trim()
  $path = ''
  if ($c.StartsWith('"')) {
    $end = $c.IndexOf('"', 1)
    if ($end -gt 1) { $path = $c.Substring(1, $end - 1) }
  }
  if ($path -eq '') {
    $m = [regex]::Match($c, '^(.*?\.(exe|com|bat|cmd|scr))(\s|$)', 'IgnoreCase')
    if ($m.Success) { $path = $m.Groups[1].Value } else { $path = ($c -split '\s+')[0] }
  }
  $leaf = ($path -split '[\\/]')[-1]
  if ($leaf.Length -gt 64 -or $leaf -match '[\x00-\x1f"<>|:*?]') { return '' }
  return $leaf.ToLowerInvariant()
}

# The full path of that program (kept inside this script, to look up who made it).
function Get-LsExePath([string]$Cmd) {
  if ([string]::IsNullOrWhiteSpace($Cmd)) { return '' }
  $c = $Cmd.Trim()
  if ($c.StartsWith('"')) {
    $end = $c.IndexOf('"', 1)
    if ($end -gt 1) { return $c.Substring(1, $end - 1) }
  }
  $m = [regex]::Match($c, '^(.*?\.(exe|com|bat|cmd|scr))(\s|$)', 'IgnoreCase')
  if ($m.Success) { return $m.Groups[1].Value }
  return ''
}

# The program a start-up command really starts, for matching against what is
# running. Discord, Slack and classic Teams start as
#   Update.exe --processStart Discord.exe
# so the name after --processStart is the one to look for. Name only, lower case.
function Get-LsRunLeaf([string]$Cmd) {
  if ([string]::IsNullOrWhiteSpace($Cmd)) { return '' }
  $m = [regex]::Match($Cmd, '--processStart(?:AndWait)?[\s=]+"?([^"\s\\/:*?<>|]{1,64}\.exe)', 'IgnoreCase')
  if ($m.Success) { return $m.Groups[1].Value.ToLowerInvariant() }
  return (Get-LsExeLeaf $Cmd)
}

# Is one of Windows Update's own installers running? (The same names the idle
# reading watches for.) $Procs: @(@{ n = name, lower case, no ".exe" })
function Test-LsUpdating($Procs) {
  $names = @('tiworker', 'trustedinstaller', 'mousocoreworker', 'usoclient', 'wuauclt', 'dismhost', 'musnotification', 'sihclient')
  foreach ($p in @($Procs)) { if ($null -ne $p -and $names -contains [string]$p.n) { return $true } }
  return $false
}

# How Windows last started, from its own record (Kernel-Boot event 27):
# 0 a restart or a start from fully off, 1 a Fast Startup power-on, 2 woken from
# hibernation. The record must be from this start or later: after a Fast Startup
# power-on Windows goes on reporting the older start time, so "close to the
# start time" would miss it. $null when there is no usable record.
function Select-LsBootType($EventAt, $EventType, $BootAt) {
  if ($null -eq $EventAt -or $null -eq $BootAt -or $null -eq $EventType) { return $null }
  if ($EventAt -lt $BootAt.AddSeconds(-300)) { return $null }
  $bt = -1
  try { $bt = [int]$EventType } catch { return $null }
  if ($bt -ge 0 -and $bt -le 2) { return $bt }
  return $null
}

# Can only administrators and Windows itself change this file or folder?
# $Sec: @{ owner = account number; link = is it a link to somewhere else;
#          rules = @(@{ sid; allow; rights }) }  (from Get-LsSecurity)
function Test-LsLocked($Sec) {
  if ($null -eq $Sec) { return $false }
  if ($Sec.link) { return $false }
  if ($script:LsTrusted -cnotcontains [string]$Sec.owner) { return $false }
  foreach ($r in @($Sec.rules)) {
    if ($null -eq $r -or -not $r.allow) { continue }
    if ($script:LsTrusted -ccontains [string]$r.sid) { continue }
    if (([long]$r.rights -band $script:LsWriteMask) -ne 0) { return $false }
  }
  return $true
}

# Windows' on/off entry for a start-up item: no entry, or an even first byte, means on.
function Test-LsStartupOn($Val) {
  if ($null -eq $Val -or $Val.t -ceq 'none') { return $true }
  if ($Val.t -cne 'bin' -or $Val.d.Length -lt 2) { return $true }
  $b0 = [Convert]::ToByte($Val.d.Substring(0, 2), 16)
  return (($b0 -band 1) -eq 0)
}

# hdd | ssd | emmc | sd, or '' when Windows does not say.
function Get-LsDriveKind($Media, $Bus, $Spindle) {
  if ($Bus -eq 13) { return 'emmc' }
  if ($Bus -eq 12) { return 'sd' }
  if ($Media -eq 4 -or $Media -eq 5) { return 'ssd' }
  if ($Media -eq 3) { return 'hdd' }
  if ($null -ne $Spindle -and $Spindle -ge 1 -and $Spindle -le 100000) { return 'hdd' }
  return ''
}

# Windows' own record of the last start, if it is the start this PC is on now.
# $Events: @{ bootStart = [datetime] (UTC); bootMs = n }. -> seconds, or $null.
function Select-LsBootRecord($Events, $BootAt) {
  if ($null -eq $BootAt) { return $null }
  foreach ($e in @($Events)) {
    if ($null -eq $e -or $null -eq $e.bootStart) { continue }
    $gap = [Math]::Abs(($e.bootStart - $BootAt).TotalSeconds)
    if ($gap -le 180 -and $e.bootMs -gt 0 -and $e.bootMs -lt 3600000) { return [Math]::Round($e.bootMs / 1000) }
  }
  return $null
}

# ---- Windows only: thin readers (each one is swapped out in the tests) ------------

# -> @(@{ n = name without .exe, lower case; ws = bytes; win = has a window; sess = session })
function Get-LsProcs {
  $out = @()
  foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {
    try { $out += @{ n = ([string]$p.ProcessName).ToLowerInvariant(); ws = [long]$p.WorkingSet64; win = ($p.MainWindowHandle -ne [IntPtr]::Zero); sess = [int]$p.SessionId; id = [int]$p.Id } } catch { }
  }
  return $out
}

# The person signed in at the screen TM Toolset is on: the owner of Explorer in
# our own session. -> @{ sid; signInAt (UTC datetime) } with $null for what is not known.
function Get-LsDesktopUser {
  $res = @{ sid = $null; signInAt = $null }
  try {
    $mine = (Get-Process -Id $PID).SessionId
    $ex = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction Stop | Where-Object { $_.SessionId -eq $mine } | Sort-Object CreationDate)
    if ($ex.Count -gt 0) {
      $own = Invoke-CimMethod -InputObject $ex[0] -MethodName GetOwnerSid -ErrorAction Stop
      if ($own.Sid -cmatch $script:LsSidRe) { $res.sid = [string]$own.Sid }
      if ($ex[0].CreationDate) { $res.signInAt = ([datetime]$ex[0].CreationDate).ToUniversalTime() }
    }
  } catch { }
  return $res
}

# How many people are signed in: sessions with their own Explorer.
function Get-LsPeople {
  try {
    $s = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction Stop | ForEach-Object { $_.SessionId } | Sort-Object -Unique)
    return $s.Count
  } catch { return $null }
}

function Get-LsBuild {
  try { return [int](Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).BuildNumber } catch { return 0 }
}

# -> @{ domain; entra; mdm }: each $true, $false, or $null for not known.
function Get-LsManaged {
  $m = @{ domain = $null; entra = $null; mdm = $null }
  try { $m.domain = [bool](Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).PartOfDomain } catch { }
  try {
    $j = Reg-List 'HKLM' 'SYSTEM\CurrentControlSet\Control\CloudDomainJoin\JoinInfo'
    $m.entra = ($null -ne $j -and @($j.keys).Count -gt 0)
  } catch { }
  try {
    $e = Reg-List 'HKLM' 'SOFTWARE\Microsoft\Enrollments'
    $hit = $false
    if ($null -ne $e) {
      foreach ($k in @($e.keys)) {
        $pv = Reg-Get 'HKLM' ('SOFTWARE\Microsoft\Enrollments\' + $k) 'ProviderID'
        if ($pv.t -eq 'sz' -and $pv.d -ne '') { $hit = $true }
      }
    }
    $m.mdm = $hit
  } catch { }
  return $m
}

function Test-LsIsManaged($m) { return ($m.domain -eq $true -or $m.entra -eq $true -or $m.mdm -eq $true) }

# Windows needs a restart to finish an update?
function Get-LsPendingRestart {
  try {
    if (Reg-KeyExists 'HKLM' 'SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') { return $true }
    if (Reg-KeyExists 'HKLM' 'SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') { return $true }
    return $false
  } catch { return $null }
}

function Get-LsSystemRestoreOn {
  try {
    $v = Reg-Get 'HKLM' 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' 'RPSessionInterval'
    if ($v.t -eq 'dword') { return ($v.d -ge 1) }
    return $null
  } catch { return $null }
}

# The restore points on this PC, counted: TM Toolset's own (by their fixed
# name) and everybody else's. ok = $false when Windows would not list them.
function Get-LsRestorePoints {
  $r = @{ ok = $false; mine = 0; other = 0 }
  try {
    foreach ($p in @(Get-ComputerRestorePoint -ErrorAction Stop)) {
      if ($null -eq $p) { continue }
      if ([string]$p.Description -ceq $script:LsRestoreName) { $r.mine++ } else { $r.other++ }
    }
    $r.ok = $true
  } catch { $r.ok = $false }
  return $r
}

function Set-LsSystemRestore([bool]$On) {
  $drive = $env:SystemDrive + '\'
  if ($On) { Enable-ComputerRestore -Drive $drive -ErrorAction Stop } else { Disable-ComputerRestore -Drive $drive -ErrorAction Stop }
}

function New-LsRestorePoint {
  $before = 0
  try { $before = [int](@(Get-ComputerRestorePoint -ErrorAction Stop | ForEach-Object { $_.SequenceNumber }) | Measure-Object -Maximum).Maximum } catch { $before = -1 }
  Checkpoint-Computer -Description $script:LsRestoreName -RestorePointType 'MODIFY_SETTINGS' -ErrorAction Stop
  if ($before -ge 0) {
    $after = -1
    try { $after = [int](@(Get-ComputerRestorePoint -ErrorAction Stop | ForEach-Object { $_.SequenceNumber }) | Measure-Object -Maximum).Maximum } catch { $after = -1 }
    if ($after -ge 0 -and $after -le $before) { throw 'Windows did not make a new restore point.' }
  }
}

# The undo records' folder: only administrators and Windows itself can write to
# it, and the same goes for the folder it is in. A standard user can make
# folders in ProgramData, so neither folder is trusted just for being there:
# who owns it and who may write to it are checked every time a record is read.
function Get-LsFolder { return (Join-Path $env:ProgramData 'TM Toolset\lowspec') }

# Windows only: who owns a file or folder, and who may do what to it.
function Get-LsSecurity([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  $acl = Get-Acl -LiteralPath $Path -ErrorAction Stop
  $rules = @()
  foreach ($r in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
    $rules += @{ sid = [string]$r.IdentityReference.Value; allow = ("$($r.AccessControlType)" -eq 'Allow'); rights = [long][int]$r.FileSystemRights }
  }
  return @{
    owner = [string]$acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    link = [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
    rules = $rules
  }
}

# Windows only: is this path a link to somewhere else (a junction or a symbolic link)?
function Test-LsIsLink([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $false }
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  return [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
}

# Windows only: administrators and Windows full control, users read only,
# nothing inherited, owned by the Administrators group.
function Get-LsFolderAcl {
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  $none = [System.Security.AccessControl.PropagationFlags]::None
  foreach ($who in $script:LsTrusted) {
    $id = New-Object System.Security.Principal.SecurityIdentifier($who)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id, 'FullControl', $inherit, $none, 'Allow')))
  }
  $users = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545')
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($users, 'ReadAndExecute', $inherit, $none, 'Allow')))
  $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))
  return $acl
}

# Windows only: tightens a folder an administrator or Windows ALREADY owns.
# Never called on anybody else's folder (see New-LsFolder).
function Set-LsFolderLock([string]$Path) {
  Set-Acl -LiteralPath $Path -AclObject (Get-LsFolderAcl)
}

# Windows only: makes a folder that is locked from the moment it exists, so
# there is no instant at which it has the looser permissions of the folder it
# is in. If something is already there under that name, Windows hands that back
# unchanged: the caller checks what it got.
function New-LsLockedFolder([string]$Path) {
  [System.IO.Directory]::CreateDirectory($Path, (Get-LsFolderAcl)) | Out-Null
}

# Windows only: a record is owned by the Administrators group, whoever ran TM Toolset.
function Set-LsFileOwner([string]$Path) {
  $acl = Get-Acl -LiteralPath $Path -ErrorAction Stop
  if ($script:LsTrusted -ccontains [string]$acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) { return }
  $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))
  Set-Acl -LiteralPath $Path -AclObject $acl
}

# Both folders are real folders (not links to somewhere else), owned by
# administrators or Windows, and nobody else can write to them.
function Test-LsFolderSafe {
  $dir = Get-LsFolder
  foreach ($p in @((Split-Path -Parent $dir), $dir)) {
    $sec = $null
    try { $sec = Get-LsSecurity $p } catch { return $false }
    if (-not (Test-LsLocked $sec)) { return $false }
  }
  return $true
}

# Makes sure both folders are there and locked. A folder is NEVER taken over:
#   - not there: it is made already locked (New-LsLockedFolder);
#   - there, and owned by an administrator or Windows: it is used, and its
#     permissions are tightened if they are loose;
#   - there, and owned by anybody else, or a link to somewhere else: refused,
#     and nothing whatever is set on it. A standard user can make a folder in
#     ProgramData first and keep it open; changing its owner and permissions
#     afterwards would not take away what that user already holds.
# Whichever way a folder came to be there, it is checked again afterwards.
function New-LsFolder {
  $dir = Get-LsFolder
  foreach ($p in @((Split-Path -Parent $dir), $dir)) {
    if (Test-LsIsLink $p) { throw 'The undo folder is a link.' }
    if (Test-Path -LiteralPath $p) {
      if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw 'The undo folder is not a folder.' }
      $sec = Get-LsSecurity $p
      if ($sec.link) { throw 'The undo folder is a link.' }
      if ($script:LsTrusted -cnotcontains [string]$sec.owner) { throw 'The undo folder is somebody else''s.' }
      if (-not (Test-LsLocked $sec)) { Set-LsFolderLock $p }
    } else {
      New-LsLockedFolder $p
    }
    $now = Get-LsSecurity $p
    if (-not (Test-LsLocked $now)) { throw 'The undo folder could not be locked.' }
  }
  if (-not (Test-LsFolderSafe)) { throw 'The undo folder could not be locked.' }
  return $dir
}

# The new copy is written out in full and flushed to the drive, then swapped in
# for the old one in a single step. The old copy is kept under a spare name
# until the swap is over, so there is never a moment with no record: if Windows
# stops half way through the swap, the record is still there under one of the
# two spare names, and the next read puts it back under its own (Repair-LsRecordFile).
function Save-LsRecord($Rec) {
  $dir = Get-LsFolder
  $file = Join-Path $dir ($Rec.id + '.json')
  $tmp = $file + '.new'
  $old = $file + '.old'
  $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes((ConvertTo-LsJson $Rec))
  # Anything already there under a spare name is removed, never written into:
  # CreateNew then makes a file of our own, or fails. A file somebody left
  # there, or a second name for some other file, is never written through.
  foreach ($spare in @($tmp, $old)) { try { [System.IO.File]::Delete($spare) } catch { } }
  $fs = New-Object System.IO.FileStream($tmp, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true) } finally { $fs.Dispose() }
  Set-LsFileOwner $tmp
  if ([System.IO.File]::Exists($file)) {
    [System.IO.File]::Replace($tmp, $file, $old)
    try { [System.IO.File]::Delete($old) } catch { }
  } else { [System.IO.File]::Move($tmp, $file) }
}

function Remove-LsRecord($Rec) {
  $file = Join-Path (Get-LsFolder) ($Rec.id + '.json')
  if (Test-Path -LiteralPath $file) { [System.IO.File]::Delete($file) }
}

# One file, read safely. It is opened ONCE and held open (nobody can swap,
# rename or write to it meanwhile); who owns it and who could have written to it
# are checked while it is held; and the text that is believed is the text read
# through that same open file. -> @{ record } or @{ error }.
function Read-LsRecordFile([string]$File, [string]$Id) {
  $fs = $null
  try { $fs = New-Object System.IO.FileStream($File, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read) } catch { return @{ error = 'busy' } }
  try {
    if ($fs.Length -gt $script:LsMaxFile) { return @{ error = 'size' } }
    $info = Get-Item -LiteralPath $File -Force
    if ($info.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return @{ error = 'link' } }
    $sec = $null
    try { $sec = Get-LsSecurity $File } catch { return @{ error = 'owner' } }
    if (-not (Test-LsLocked $sec)) { return @{ error = 'owner' } }
    $bytes = New-Object byte[] ([int]$fs.Length)
    $got = 0
    while ($got -lt $bytes.Length) {
      $n = $fs.Read($bytes, $got, $bytes.Length - $got)
      if ($n -le 0) { break }
      $got += $n
    }
    $text = (New-Object System.Text.UTF8Encoding($false)).GetString($bytes, 0, $got)
    if ($text.Length -gt 0 -and [int][char]$text[0] -eq 65279) { $text = $text.Substring(1) }
    $r = Read-LsRecordText $text
    if ($r.record -and $r.record.id -cne $Id) { return @{ error = 'id' } }
    return $r
  } finally { $fs.Dispose() }
}

# A save cut short in the middle of its last step can leave a record under one
# of its two spare names and nothing under its own. The newest whole copy that
# passes every check is given its own name back. Only ever inside our folder,
# only for a checked id, and only when the record's own file is not there.
function Repair-LsRecordFile([string]$Id) {
  if ($Id -cnotmatch $script:LsIdRe) { return }
  $file = Join-Path (Get-LsFolder) ($Id + '.json')
  if ([System.IO.File]::Exists($file)) { return }
  foreach ($spare in @(($file + '.new'), ($file + '.old'))) {
    try {
      if (-not [System.IO.File]::Exists($spare)) { continue }
      $r = Read-LsRecordFile $spare $Id
      if ($r.record) { [System.IO.File]::Move($spare, $file); return }
    } catch { }
  }
}

# Is this file or folder there? -> $true, $false, or $null.
# $false only when Windows itself says there is no such thing. Any other
# trouble (it will not say, or will not let TM Toolset look) is $null: not
# known, which is never treated as "not there".
function Test-LsThere([string]$Path) {
  try {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    return [bool]($null -ne $item)
  } catch {
    if ($_.Exception -is [System.Management.Automation.ItemNotFoundException]) { return $false }
    return $null
  }
}

# One record by its id. The id is checked, and the file is always inside our
# folder. A record is only believed when the folder, the folder it is in and the
# file itself could have been written by nobody but an administrator or Windows.
# The error says what was READ, because the words on screen go by it:
#   'missing' Windows says the folder, the folder it is in, or the record's
#             file is not there (and no spare copy of it is there either)
#   'folder'  the folders are there, but not confirmed administrators-only
#   'busy'    the file is there and Windows would not open it, or would not say
#   'spare'   only a spare copy from a save cut short is there, and it did not read
#   anything else: the file was opened and is not a record TM Toolset will act on
function Read-LsRecord([string]$Id, [switch]$FolderChecked) {
  if ($Id -cnotmatch $script:LsIdRe) { return @{ error = 'id' } }
  if (-not $FolderChecked -and -not (Test-LsFolderSafe)) {
    # Not confirmed administrators-only. Is the folder there at all?
    $dir = Get-LsFolder
    foreach ($p in @((Split-Path -Parent $dir), $dir)) {
      $there = Test-LsThere $p
      if ($null -eq $there) { return @{ error = 'busy' } }
      if (-not $there) { return @{ error = 'missing' } }
    }
    # The folder is there. Is a file of this record in it? Looked for by name
    # only (nothing in the folder is opened), so that 'folder' always means
    # "the record is there, in a folder that is not trusted".
    $known = $true
    foreach ($tail in @('.json', '.json.new', '.json.old')) {
      $there = Test-LsThere (Join-Path $dir ($Id + $tail))
      if ($null -eq $there) { $known = $false } elseif ($there) { return @{ error = 'folder' } }
    }
    if ($known) { return @{ error = 'missing' } }
    return @{ error = 'busy' }
  }
  $file = Join-Path (Get-LsFolder) ($Id + '.json')
  try { Repair-LsRecordFile $Id } catch { }
  if (Test-Path -LiteralPath $file -PathType Leaf) { return (Read-LsRecordFile $file $Id) }
  # No such file, as far as that look went. "Missing" is said only when Windows
  # says so itself, and when no spare copy of the record is there either.
  $there = Test-LsThere $file
  if ($null -eq $there) { return @{ error = 'busy' } }
  foreach ($spare in @(($file + '.new'), ($file + '.old'))) {
    $left = Test-LsThere $spare
    if ($null -eq $left -or $left) { return @{ error = 'spare' } }
  }
  return @{ error = 'missing' }
}

# Does the record read back from the PC describe the very changes about to be
# made: the same person, the same rows in the same order, the same "before" and
# "after" for every value, and the same restore-point notes?
function Test-LsRecordHolds($Disk, $Rec) {
  if ($null -eq $Disk -or $null -eq $Rec) { return $false }
  if ($Disk.id -cne $Rec.id -or $Disk.sid -cne $Rec.sid -or $Disk.state -cne 'open') { return $false }
  $a = @($Disk.rows); $b = @($Rec.rows)
  if ($a.Count -ne $b.Count) { return $false }
  for ($n = 0; $n -lt $a.Count; $n++) {
    $x = $a[$n]; $y = $b[$n]
    if ($x.kind -cne $y.kind -or $x.scope -cne $y.scope -or [bool]$x.madeKey -ne [bool]$y.madeKey) { return $false }
    foreach ($k in @('id', 'place', 'name', 'app', 'task')) { if ([string]$x[$k] -cne [string]$y[$k]) { return $false } }
    $xv = @($x.vals); $yv = @($y.vals)
    if ($xv.Count -ne $yv.Count) { return $false }
    for ($i = 0; $i -lt $xv.Count; $i++) {
      if (-not (Test-LsSame $xv[$i].b $yv[$i].b) -or -not (Test-LsSame $xv[$i].a $yv[$i].a)) { return $false }
      if ([int]$xv[$i].k -ne [int]$yv[$i].k) { return $false }
    }
  }
  if (($null -eq $Disk.restore) -ne ($null -eq $Rec.restore)) { return $false }
  if ($null -ne $Rec.restore) {
    if (($null -eq $Disk.restore.srWasOn) -ne ($null -eq $Rec.restore.srWasOn)) { return $false }
    if ($null -ne $Rec.restore.srWasOn -and [bool]$Disk.restore.srWasOn -ne [bool]$Rec.restore.srWasOn) { return $false }
    foreach ($k in @('switchedOn', 'freqSet', 'made')) { if ([bool]$Disk.restore[$k] -ne [bool]$Rec.restore[$k]) { return $false } }
    if (-not (Test-LsSame $Disk.restore.freqBefore $Rec.restore.freqBefore)) { return $false }
  }
  return $true
}

# The only door into the part of Apply that changes anything. The record is
# saved, then read back from the PC through Read-LsRecord: the very same check
# "list" and "Put everything back" use (who could have written the folder and
# the file, then Test-LsRecord on every part). Apply carries on only with the
# record this hands back, so a change can only ever be made from a record that
# is on the PC and that put back will accept.
# -> @{ record = the record as read back } or @{ error = a short reason }.
# On an error nothing has been changed, and no half-made record is left behind.
function Start-LsRecord($Rec) {
  # Would it read back at all? Asked first, so a record that would not is never even written.
  $pre = $null
  try { $pre = Read-LsRecordText (ConvertTo-LsJson $Rec) } catch { $pre = @{ error = 'shape' } }
  if ($null -eq $pre -or $pre.error -or -not $pre.record) {
    $why = 'shape'
    if ($null -ne $pre -and $pre.error) { $why = [string]$pre.error }
    return @{ error = $why }
  }
  try { New-LsFolder | Out-Null } catch { return @{ error = 'folder' } }
  $why = ''
  $back = $null
  try { Save-LsRecord $Rec } catch { $why = 'save' }
  if ($why -eq '') {
    try { $back = Read-LsRecord $Rec.id } catch { $back = $null }
    if ($null -eq $back -or -not $back.record) {
      $why = 'read'
      if ($null -ne $back -and $back.error) { $why = [string]$back.error }
    } elseif (-not (Test-LsRecordHolds $back.record $Rec)) { $why = 'differs' }
  }
  if ($why -ne '') {
    # Only the two files this function itself has just written, by their exact names.
    try { Remove-LsRecord $Rec } catch { }
    try {
      $spare = (Join-Path (Get-LsFolder) ($Rec.id + '.json')) + '.new'
      if ([System.IO.File]::Exists($spare)) { [System.IO.File]::Delete($spare) }
    } catch { }
    return @{ error = $why }
  }
  return @{ record = $back.record }
}

# Windows only: the record files in our folder (a test stands in for this).
# -Sure: an error is thrown when Windows will not list the folder, so that
# "no such file" is never concluded from a list that could not be read.
function Get-LsRecordFiles([switch]$Sure) {
  if ($Sure) { return @(Get-ChildItem -LiteralPath (Get-LsFolder) -Filter 'ls-*.json*' -File -Force -ErrorAction Stop) }
  return @(Get-ChildItem -LiteralPath (Get-LsFolder) -Filter 'ls-*.json*' -File -ErrorAction SilentlyContinue)
}

# The ids of the records in our folder, newest first (a record left under a
# spare name by a save that was cut short counts too). The 50 newest; with
# -All, every one, and an error if Windows will not list the folder.
function Get-LsRecordIds([switch]$All) {
  $ids = @{}
  $files = @()
  if ($All) { $files = @(Get-LsRecordFiles -Sure) } else { $files = @(Get-LsRecordFiles) }
  foreach ($f in $files) {
    $m = [regex]::Match([string]$f.Name, '^(ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4})\.json(\.new|\.old)?$')
    if ($m.Success) { $ids[$m.Groups[1].Value] = $true }
  }
  if ($All) { return @($ids.Keys | Sort-Object -Descending) }
  return @($ids.Keys | Sort-Object -Descending | Select-Object -First 50)
}

# What is in the undo folder, as far as it could be READ from this PC. The
# words on screen go by this, so nothing here is a guess: a record is "not on
# this PC" only where Windows said its folder is not there, or listed the
# folder without it.
#   folder   'none'    Windows says the folder, or the folder it is in, is not there
#            'ok'      both are there, administrators-only, and the files were listed
#            'unsafe'  both are there, but not confirmed administrators-only: no
#                      file in the folder is opened or believed; `unread` names
#                      (why 'folder') the records that have a file in it
#            'unread'  Windows would not say whether they are there, or would not list the files
#   records  every record that read whole, newest first: @(@{ id; at; state; rows })
#   unread   @(@{ id; why }): a record whose file is there and did not read
#            (why is Read-LsRecord's word; 'more' = beyond the 50 newest, not opened)
#   more     there are more files than are named here
function Get-LsRecordStore {
  $r = @{ folder = 'unread'; records = @(); unread = @(); more = $false }
  # A folder somebody else could have written to holds nothing TM Toolset will act on.
  if (-not (Test-LsFolderSafe)) {
    # Not confirmed administrators-only. Is it there at all?
    $dir = Get-LsFolder
    foreach ($p in @((Split-Path -Parent $dir), $dir)) {
      $there = Test-LsThere $p
      if ($null -eq $there) { return $r }
      if (-not $there) { $r.folder = 'none'; return $r }
    }
    $r.folder = 'unsafe'
    # Which records have a file in it is looked at by NAME only, so that what is
    # said of a record ("still on this PC" or "not there") was read. Nothing
    # in the folder is opened, and nothing in it is believed.
    $names = $null
    try { $names = @(Get-LsRecordIds -All) } catch { $r.more = $true; return $r }
    $n = 0
    foreach ($id in $names) {
      $n++
      if ($n -gt 200) { $r.more = $true; break }
      $r.unread += @{ id = $id; why = 'folder' }
    }
    return $r
  }
  $ids = $null
  try { $ids = @(Get-LsRecordIds -All) } catch { return $r }
  $r.folder = 'ok'
  $n = 0
  foreach ($id in $ids) {
    $n++
    if ($n -gt 200) { $r.more = $true; break }
    if ($n -gt 50) { $r.unread += @{ id = $id; why = 'more' }; continue }
    $x = $null
    try { $x = Read-LsRecord $id -FolderChecked } catch { $x = @{ error = 'busy' } }
    if ($null -ne $x -and $x.record) {
      # done: the rows the record itself notes as changed and read back (a row the
      # Apply had not reached when it was stopped is in the record without that).
      $made = 0
      foreach ($w in @($x.record.rows)) { if ($w.ok -eq $true) { $made++ } }
      $r.records += @{ id = $x.record.id; at = $x.record.at; state = $x.record.state; rows = @($x.record.rows).Count; done = $made }
    }
    elseif ($null -eq $x -or [string]$x.error -cne 'missing') {
      $why = 'busy'
      if ($null -ne $x -and $x.error) { $why = [string]$x.error }
      $r.unread += @{ id = $id; why = $why }
    }
  }
  return $r
}

# Every readable record, newest first: @(@{ id; at; state; rows; done })
function Get-LsRecords {
  return @((Get-LsRecordStore).records)
}

# Every record on this PC that has not been put back, whole, newest first.
# (Apply looks in these for a value TM Toolset itself set earlier.)
function Get-LsOpenRecords {
  $out = @()
  try {
    $dir = Get-LsFolder
    if (-not (Test-Path -LiteralPath $dir)) { return $out }
    if (-not (Test-LsFolderSafe)) { return $out }
    foreach ($id in @(Get-LsRecordIds)) {
      $r = Read-LsRecord $id -FolderChecked
      if ($r.record -and $r.record.state -ceq 'open') { $out += $r.record }
    }
  } catch { }
  return $out
}

# Shortcuts in a Startup folder: @(@{ name = 'Thing.lnk'; target = full path or '' })
function Get-LsFolderLinks([string]$Dir) {
  $out = @()
  if ([string]::IsNullOrEmpty($Dir) -or -not (Test-Path -LiteralPath $Dir)) { return $out }
  $sh = $null
  try { $sh = New-Object -ComObject WScript.Shell } catch { $sh = $null }
  foreach ($f in @(Get-ChildItem -LiteralPath $Dir -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | Select-Object -First 40)) {
    $target = ''
    if ($sh -and $f.Extension -ieq '.lnk') { try { $target = [string]$sh.CreateShortcut($f.FullName).TargetPath } catch { $target = '' } }
    elseif ($f.Extension -ine '.lnk') { $target = $f.FullName }
    $out += @{ name = $f.Name; target = $target }
  }
  return $out
}

function Get-LsStartupFolder([string]$Place, [string]$Sid) {
  if ($Place -eq 'mfolder') { return (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\StartUp') }
  $v = Reg-Get 'HKU' ($Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders') 'Startup'
  if ($v.t -eq 'sz') { return $v.d }
  return ''
}

# Who made a program, and what it calls itself. The path stays in here.
function Get-LsFileInfo([string]$Path) {
  $r = @{ company = ''; product = '' }
  try {
    if ($Path -and (Test-Path -LiteralPath $Path -PathType Leaf)) {
      $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
      $r.company = [string]$vi.CompanyName
      $r.product = [string]$vi.FileDescription
      if ([string]::IsNullOrWhiteSpace($r.product)) { $r.product = [string]$vi.ProductName }
    }
  } catch { }
  return $r
}

function Get-LsCommand([string]$Root, [string]$Sub, [string]$Name) {
  # The command line itself: read here, never returned and never recorded.
  $base = Open-LsBase $Root
  try {
    $key = $base.OpenSubKey($Sub, $false)
    if ($null -eq $key) { return '' }
    try { return [string]$key.GetValue($Name, '') } finally { $key.Close() }
  } finally { $base.Close() }
}

# ---- shared logic (runs against the registry functions above) --------------------

function Limit-LsText([string]$s, [int]$max) {
  if ($null -eq $s) { return '' }
  $t = ($s -replace '[\x00-\x1f]', ' ').Trim()
  if ($t.Length -gt $max) { $t = $t.Substring(0, $max) }
  return $t
}

# Every start-up entry in Windows' own lists, for all users and for this person.
function Get-LsStartup([string]$Sid, $Procs) {
  $out = @()
  foreach ($p in $script:LsPlaces) {
    if ($p.scope -eq 'user' -and $Sid -cnotmatch $script:LsSidRe) { continue }
    $root = 'HKLM'; $pre = ''
    if ($p.scope -eq 'user') { $root = 'HKU'; $pre = $Sid + '\' }
    $entries = @()
    try {
      if ($p.run -ne '') {
        $l = Reg-List $root ($pre + $p.run)
        if ($null -ne $l) {
          foreach ($n in @($l.values)) {
            if (-not (Test-LsName $n)) { continue }
            $cmd = Get-LsCommand $root ($pre + $p.run) $n
            $entries += @{ name = $n; exe = (Get-LsExeLeaf $cmd); path = (Get-LsExePath $cmd); proc = (Get-LsRunLeaf $cmd) }
          }
        }
      } else {
        foreach ($f in @(Get-LsFolderLinks (Get-LsStartupFolder $p.place $Sid))) {
          if (-not (Test-LsName $f.name)) { continue }
          $leaf = ''
          if ($f.target) { $leaf = (($f.target -split '[\\/]')[-1]).ToLowerInvariant() }
          $entries += @{ name = $f.name; exe = $leaf; path = $f.target; proc = $leaf }
        }
      }
    } catch { continue }
    foreach ($e in ($entries | Select-Object -First 60)) {
      $val = @{ t = 'none' }
      try { $val = Reg-Get $root ($pre + $p.ok) $e.name } catch { }
      $info = Get-LsFileInfo ([Environment]::ExpandEnvironmentVariables([string]$e.path))
      $ws = 0; $running = $false; $count = 0
      # The program to look for among those running. Not known: it is not measured, and nothing is claimed.
      $pn = ''
      if ([string]$e.proc -match '\.exe$') { $pn = ([string]$e.proc -replace '\.exe$', '') }
      if ($pn -ne '') {
        foreach ($pr in @($Procs)) { if ($pr.n -eq $pn) { $running = $true; $count++; $ws += $pr.ws } }
      }
      $label = Limit-LsText $info.product 60
      if ($label -eq '') { $label = Limit-LsText (($e.name -replace '\.lnk$', '')) 60 }
      $out += [ordered]@{
        place = $p.place; scope = $p.scope; name = $e.name; label = $label; exe = $e.exe
        company = (Limit-LsText $info.company 60); on = (Test-LsStartupOn $val); known = ($val.t -eq 'none' -or ($val.t -eq 'bin' -and ([string]$val.d).Length -eq 24))
        running = $running; procs = $count; wsMB = [Math]::Round($ws / 1MB); measured = ($pn -ne '')
      }
    }
  }
  return $out
}

# off: every value is as TM Toolset sets it. on: none is. mixed: some are.
function Get-LsFixedState($f, [string]$Sid) {
  $t = Get-LsTargets @{ kind = 'fixed'; id = $f.id } $Sid
  if ($null -eq $t) { return 'unknown' }
  $same = 0
  foreach ($i in $t.items) {
    $cur = $null
    try { $cur = Reg-Get $i.root $i.sub $i.name } catch { return 'unknown' }
    if (Test-LsSame $cur $i.want) { $same++ }
  }
  if ($same -eq @($t.items).Count) { return 'off' }
  if ($same -eq 0) { return 'on' }
  return 'mixed'
}

# Are there settings of someone else's in the same policy key?
function Test-LsOtherPolicy($f) {
  if ($f.scope -ne 'machine') { return $false }
  $ours = @($f.vals | ForEach-Object { $_.name })
  $l = $null
  try { $l = Reg-List 'HKLM' $f.vals[0].sub } catch { return $false }
  if ($null -eq $l) { return $false }
  if (@($l.keys).Count -gt 0) { return $true }
  foreach ($n in @($l.values)) { if ($ours -notcontains $n) { return $true } }
  return $false
}

function Get-LsAppRows([string]$Sid) {
  $out = @()
  if ($Sid -cnotmatch $script:LsSidRe) { return $out }
  foreach ($a in $script:LsApps) {
    $parent = $Sid + '_Classes\' + $script:LsAppRoot + '\' + $a.pfn
    $l = $null
    try { $l = Reg-List 'HKU' $parent } catch { continue }
    if ($null -eq $l) { continue }
    foreach ($task in @($l.keys)) {
      if ($task -cnotmatch $script:LsTaskRe) { continue }
      $v = $null
      try { $v = Reg-Get 'HKU' ($parent + '\' + $task) 'State' } catch { continue }
      if ($v.t -ne 'dword') { continue }
      $out += [ordered]@{ app = $a.app; task = $task; state = [int]$v.d }
    }
  }
  return $out
}

# Is this folder of the person's kept in OneDrive? $true, $false, or $null.
function Get-LsOneDrive([string]$Sid) {
  $r = [ordered]@{ desktop = $null; documents = $null; pictures = $null }
  if ($Sid -cnotmatch $script:LsSidRe) { return $r }
  $sub = $Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
  $map = @{ desktop = 'Desktop'; documents = 'Personal'; pictures = 'My Pictures' }
  foreach ($k in @('desktop', 'documents', 'pictures')) {
    try {
      # Windows keeps these as text with %USERPROFILE% in it, so they are read as text of either kind.
      $v = Reg-GetText 'HKU' $sub $map[$k]
      if ($null -ne $v -and $v -ne '') { $r[$k] = [bool]($v -match '(?i)\\OneDrive( - [^\\]*)?(\\|$)') }
    } catch { }
  }
  return $r
}

function Get-LsBrowsers($Procs) {
  $out = @()
  foreach ($b in $script:LsBrowsers) {
    $n = 0; $w = 0; $ws = 0
    foreach ($p in @($Procs)) { if ($p.n -eq $b) { $n++; $ws += $p.ws; if ($p.win) { $w++ } } }
    $out += [ordered]@{ exe = $b; procs = $n; windows = $w; wsMB = [Math]::Round($ws / 1MB) }
  }
  return $out
}

function Get-LsUnix([datetime]$When) {
  return [long][Math]::Floor(($When.ToUniversalTime() - (New-Object datetime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc))).TotalSeconds)
}

# What a few named Windows extras hold right now: @(@{ id; procs; mb })
$script:LsUsing = @(
  @{ id = 'widgets'; names = @('widgets', 'widgetservice') },
  @{ id = 'feeds'; names = @('widgets', 'widgetservice') },
  @{ id = 'edge-bg'; names = @('msedge') },
  @{ id = 'chrome-bg'; names = @('chrome') },
  @{ id = 'app-copilot'; names = @('copilot') },
  @{ id = 'app-teams'; names = @('ms-teams') },
  @{ id = 'app-teams-old'; names = @('msteams') },
  @{ id = 'app-phonelink'; names = @('phoneexperiencehost', 'yourphone') }
)
function Get-LsUsing($Procs) {
  $out = @()
  foreach ($u in $script:LsUsing) {
    $n = 0; $ws = 0
    foreach ($p in @($Procs)) { if ($u.names -contains $p.n) { $n++; $ws += $p.ws } }
    $out += [ordered]@{ id = $u.id; procs = $n; mb = [Math]::Round($ws / 1MB) }
  }
  return $out
}

function New-LsId([datetime]$Now) {
  return ('ls-' + $Now.ToString('yyyyMMdd-HHmmss') + '-' + ('{0:x4}' -f (Get-Random -Minimum 0 -Maximum 65536)))
}

# The plan from TM Toolset, checked. -> @{ plan } or @{ error }.
function Read-LsPlan([string]$B64) {
  $o = $null
  try { $o = ConvertFrom-Json -InputObject ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($B64))) } catch { return @{ error = 'plan' } }
  if (-not (Test-LsKeys $o @('v', 'sid', 'app', 'restorePoint', 'reading', 'rows'))) { return @{ error = 'plan' } }
  if ($o.v -ne $script:LsVersion -or $o.sid -isnot [string] -or $o.sid -cnotmatch $script:LsSidRe) { return @{ error = 'plan' } }
  if ($o.app -isnot [string] -or $o.app -cnotmatch '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$') { return @{ error = 'plan' } }
  if ($o.restorePoint -isnot [bool]) { return @{ error = 'plan' } }
  $reading = $null
  if ($null -ne $o.reading) { $reading = ConvertTo-LsReading $o.reading; if ($null -eq $reading) { return @{ error = 'plan' } } }
  if ($null -eq $o.rows -or @($o.rows).Count -lt 1 -or @($o.rows).Count -gt $script:LsMaxRows) { return @{ error = 'plan' } }
  $rows = @()
  $seen = @{}
  foreach ($r in @($o.rows)) {
    $row = $null
    if ($r.kind -ceq 'fixed' -and (Test-LsKeys $r @('kind', 'id'))) { $row = @{ kind = 'fixed'; id = $r.id } }
    elseif ($r.kind -ceq 'startup' -and (Test-LsKeys $r @('kind', 'id', 'place', 'name'))) { $row = @{ kind = 'startup'; id = $r.id; place = $r.place; name = $r.name } }
    elseif ($r.kind -ceq 'app' -and (Test-LsKeys $r @('kind', 'id', 'app', 'task'))) { $row = @{ kind = 'app'; id = $r.id; app = $r.app; task = $r.task } }
    if ($null -eq $row -or $row.id -isnot [string] -or $row.id -cnotmatch '^[a-z0-9-]{1,40}$' -or $seen.ContainsKey($row.id)) { return @{ error = 'plan' } }
    $seen[$row.id] = $true
    $rows += $row
  }
  return @{ plan = @{ sid = $o.sid; app = $o.app; restorePoint = $o.restorePoint; reading = $reading; rows = $rows } }
}

function Write-LsVal($Item, $Val) {
  if ($Val.t -ceq 'none') { Reg-Del $Item.root $Item.sub $Item.name } else { Reg-Set $Item.root $Item.sub $Item.name $Val }
}

# How many of a key's own levels are not there yet, counted from the innermost
# (0 when the key exists). Writing a value makes every missing level; this
# count is what lets put back remove exactly those levels again, and no others.
function Get-LsMissingKeys([string]$Root, [string]$Sub) {
  $parts = @($Sub -split '\\')
  $n = 0
  for ($i = $parts.Count; $i -ge 1; $i--) {
    if (Reg-KeyExists $Root (($parts[0..($i - 1)]) -join '\')) { break }
    $n++
  }
  if ($n -gt 8) { $n = 8 }
  return $n
}

# Removes the keys TM Toolset itself made for one value: innermost first, at
# most $Made levels, each only when it holds nothing at all, and never a key
# near the top of the registry (the path is from the fixed lists; $Made is only
# a count, so an edited record can at worst remove an empty key on that path).
function Remove-LsMadeKeys($Item, [int]$Made) {
  if ($Made -lt 1) { return }
  $parts = @($Item.sub -split '\\')
  $floor = 3
  if ($Item.root -ceq 'HKU') { $floor = 4 }
  for ($n = 0; $n -lt $Made; $n++) {
    $depth = $parts.Count - $n
    if ($depth -lt $floor) { break }
    $sub = ($parts[0..($depth - 1)]) -join '\'
    Reg-DelKeyIfEmpty $Item.root $sub
    if (Reg-KeyExists $Item.root $sub) { break }
  }
}

# After Remove-LsMadeKeys: is a key TM Toolset itself made for this value still
# there with nothing in it? Then Windows would not remove it, and the value is
# not finished with. A key that is gone, or that now holds something (somebody
# else's setting, or another value of ours not yet back), is not "left".
function Test-LsMadeKeyLeft($Item, [int]$Made) {
  if ($Made -lt 1) { return $false }
  $parts = @($Item.sub -split '\\')
  $floor = 3
  if ($Item.root -ceq 'HKU') { $floor = 4 }
  for ($n = 0; $n -lt $Made; $n++) {
    $depth = $parts.Count - $n
    if ($depth -lt $floor) { break }
    $l = Reg-List $Item.root (($parts[0..($depth - 1)]) -join '\')
    if ($null -eq $l) { continue }
    return (@($l.values).Count -eq 0 -and @($l.keys).Count -eq 0)
  }
  return $false
}

# System Restore was known to be off, and TM Toolset switched it on: switch it
# off again, and READ BACK whether that took. One place, used by put back and
# by an Apply that stops because the restore point could not be made.
#   already      it is off now: nothing to do
#   back         switched off, and Windows now says off
#   kept-points  left on: a restore point that is not TM Toolset's own was seen on
#                the PC, and switching off deletes them all
#   kept-nolist  left on: Windows would not list the restore points, so there may
#                be one that is not TM Toolset's own (the answer must not say there IS one)
#   failed       Windows would not switch it off, or still says on afterwards
#   left         Windows will not say whether it is on, so nothing was tried
#   tried        the switch-off was asked for, and Windows will not say afterwards
#                whether it took (so the answer must not say "it was not switched off")
# Only "already" and "back" mean System Restore is off again.
function Undo-LsSystemRestore {
  $on = $null
  try { $on = Get-LsSystemRestoreOn } catch { $on = $null }
  if ($on -eq $false) { return 'already' }
  if ($on -ne $true) { return 'left' }
  $pts = $null
  try { $pts = Get-LsRestorePoints } catch { $pts = $null }
  if ($null -eq $pts -or -not $pts.ok) { return 'kept-nolist' }
  if ([int]$pts.other -gt 0) { return 'kept-points' }
  # What Windows says afterwards decides, whatever the switch itself reported.
  try { Set-LsSystemRestore $false } catch { }
  $now = $null
  try { $now = Get-LsSystemRestoreOn } catch { $now = $null }
  if ($now -eq $false) { return 'back' }
  if ($now -eq $true) { return 'failed' }
  return 'tried'
}

# Was System Restore on? $true, $false, or $null for "cannot be sure".
# "Off" is believed only when Windows' own switch says off AND the PC holds no
# restore point at all. A PC that says off but has restore points, or will not
# list them, is "cannot be sure": System Restore is then never switched off.
function Get-LsRestoreState {
  $on = Get-LsSystemRestoreOn
  if ($on -ne $false) { return $on }
  $pts = $null
  try { $pts = Get-LsRestorePoints } catch { $pts = $null }
  if ($null -eq $pts -or -not $pts.ok) { return $null }
  if (([int]$pts.mine + [int]$pts.other) -gt 0) { return $null }
  return $false
}

# A value TM Toolset itself set earlier and has not put back: what did it hold
# before that? Looked up in the open records (newest first) for the same row.
# Without this a second Apply would record OUR value as "how it was before",
# and putting that record back would leave the setting switched off for good.
# -> the earlier "before", or $null when no open record holds one.
function Find-LsEarlierBefore($Open, $Row, [string]$Scope, [string]$Sid, [int]$Index, $Want) {
  foreach ($rec in @($Open)) {
    if ($null -eq $rec) { continue }
    if ($Scope -ceq 'user' -and $rec.sid -cne $Sid) { continue }
    foreach ($r in @($rec.rows)) {
      if ($r.kind -cne $Row.kind -or $r.scope -cne $Scope) { continue }
      if ($Row.kind -ceq 'fixed' -and $r.id -cne $Row.id) { continue }
      if ($Row.kind -ceq 'startup' -and ($r.place -cne $Row.place -or $r.name -cne $Row.name)) { continue }
      if ($Row.kind -ceq 'app' -and ($r.app -cne $Row.app -or $r.task -cne $Row.task)) { continue }
      $vals = @($r.vals)
      if ($Index -ge $vals.Count) { continue }
      $b = $vals[$Index].b
      if ($null -ne $b -and -not (Test-LsSame $b $Want)) { return $b }
    }
  }
  return $null
}

# Every save after the first matters as much as the first: the record is what
# put back works from. A save that fails is tried once more after making the
# folder again (it may have been removed), and then read back.
# -> $true when the record is safely on the PC.
function Save-LsRecordSure($Rec) {
  try { Save-LsRecord $Rec; return $true } catch { }
  try {
    New-LsFolder | Out-Null
    Save-LsRecord $Rec
    $back = Read-LsRecord $Rec.id
    if ($back.record -and (Test-LsRecordHolds $back.record $Rec)) { return $true }
  } catch { }
  return $false
}

# The record could not be kept on the PC part way through Apply. Nothing may
# stay changed without a record, so everything THIS Apply has changed is put
# straight back from the copy in memory, and Apply stops.
#   $Live: the record's rows as Apply walked them; $Ids: the id the page knows each by.
#   $Carried: page id -> which of that row's values an EARLIER Apply of ours had
#     set already (their "before" was carried forward from that Apply's record).
# A carried value is not this Apply's to put back: it stays as it is, under the
# earlier record, which still holds how it was before and can still put it
# back. That is checked here, on the PC, at this moment: only a value an open
# record OTHER than this one still holds is left. If that earlier record has
# gone too (the whole folder was removed), the value would be left changed with
# no record at all, so it is put back with the rest, and counted in "also" so
# the answer can say so. "keys" counts the rows whose setting is as it was but
# for which an empty key TM Toolset made would not be removed.
function Undo-LsLost($Rec, $Live, $Ids, $Results, $Restore, $Ctx, $Carried) {
  $rows = @($Rec.rows)
  $idOf = @{}
  for ($j = 0; $j -lt $rows.Count; $j++) {
    for ($k = 0; $k -lt @($Live).Count; $k++) { if ([object]::ReferenceEquals(@($Live)[$k], $rows[$j])) { $idOf[$j] = [string]@($Ids)[$k] } }
  }
  $skip = @{}
  $shared = @{}
  $others = $null
  for ($j = 0; $j -lt $rows.Count; $j++) {
    if (-not $idOf.ContainsKey($j) -or $null -eq $Carried -or -not $Carried.ContainsKey($idOf[$j])) { continue }
    $mine = @($Carried[$idOf[$j]])
    if ($mine.Count -eq 0) { continue }
    $shared[$j] = $mine
    if ($null -eq $others) {
      $others = @()
      try { $others = @(Get-LsOpenRecords | Where-Object { $null -ne $_ -and $_.id -cne $Rec.id }) } catch { $others = @() }
    }
    $keep = @()
    foreach ($n in $mine) {
      $n = [int]$n
      $vals = @($rows[$j].vals)
      if ($n -ge $vals.Count) { continue }
      $held = $null
      try { $held = Find-LsEarlierBefore $others $rows[$j] ([string]$rows[$j].scope) ([string]$Rec.sid) $n $vals[$n].a } catch { $held = $null }
      if ($null -ne $held) { $keep += $n }
    }
    if ($keep.Count -gt 0) { $skip[$j] = $keep }
  }
  $pb = $null
  try { $pb = Invoke-LsPutBack $Rec $Ctx $skip } catch { $pb = $null }
  $byId = @{}
  $stuck = $false
  $also = 0
  $keys = 0
  for ($j = 0; $j -lt $rows.Count; $j++) {
    if (-not $idOf.ContainsKey($j)) { continue }
    $id = $idOf[$j]
    $res = 'left'
    if ($null -ne $pb -and $pb.ok -and $j -lt @($pb.rows).Count) {
      $res = [string]@($pb.rows)[$j].result
      if ($shared.ContainsKey($j)) {
        $parts = @(@($pb.rows)[$j].parts)
        foreach ($n in @($shared[$j])) { if ([int]$n -lt $parts.Count -and [string]$parts[[int]$n] -ceq 'back') { $also++ } }
      }
    }
    # The setting is as it was, but an empty key TM Toolset made for it would
    # not go: that is not "still switched off", and it is not nothing either.
    # (counted in "keys"; the record is kept for it if it can be).
    if ($null -ne $pb -and $pb.ok -and $j -lt @($pb.rows).Count -and @($pb.rows)[$j].keyLeft -eq $true) { $keys++; $stuck = $true }
    if ($res -ceq 'back') { $byId[$id] = 'lost-back' }
    elseif ($res -ceq 'already') { $byId[$id] = 'lost' }
    else { $byId[$id] = 'lost-stuck'; $stuck = $true }
  }
  $out = @()
  $seen = @{}
  foreach ($x in @($Results)) {
    $seen[[string]$x.id] = $true
    if ($byId.ContainsKey([string]$x.id)) { $out += [ordered]@{ id = $x.id; result = 'refused'; why = $byId[[string]$x.id] } } else { $out += $x }
  }
  foreach ($id in @($Ids)) {
    if ($seen.ContainsKey([string]$id)) { continue }
    $why = 'lost'
    if ($byId.ContainsKey([string]$id)) { $why = $byId[[string]$id] }
    $out += [ordered]@{ id = $id; result = 'refused'; why = $why }
  }
  if ($null -eq $pb -or -not $pb.ok) {
    # Putting back did not run to its end: nothing is known to be back, and
    # nothing is known about System Restore either ('unknown': the answer must
    # not say it is on, or off).
    $stuck = $true
    if ($Restore.switchedOn -or $Restore.srLeft -ne '') { $Restore.srLeft = 'unknown'; $Restore.switchedOn = $false }
  } elseif ($null -ne $pb.restore) {
    # System Restore: the word put back gives, which is what Windows said when
    # it was last asked. switchedOn is $true only where Windows was READ as on.
    $sr = [string]$pb.restore.systemRestore
    if ($sr -ceq 'back' -or $sr -ceq 'already') { $Restore.switchedOn = $false; $Restore.made = $false; $Restore.srLeft = '' }
    elseif ($sr -cne 'none') {
      $Restore.srLeft = $sr
      $Restore.switchedOn = [bool]($sr -ceq 'failed' -or $sr -ceq 'kept-points' -or $sr -ceq 'kept-nolist' -or $sr -ceq 'kept')
    }
    if ($sr -ceq 'failed' -or $sr -ceq 'left' -or $sr -ceq 'tried' -or $pb.restore.freq -ceq 'failed' -or $pb.restore.freq -ceq 'unread') { $stuck = $true }
    # The one-a-day setting: what put back found, not what step 3 thought.
    if ($pb.restore.freq -cne 'none') {
      $Restore.freqLeft = [bool]($pb.restore.freq -ceq 'failed' -or $pb.restore.freq -ceq 'unread')
      $Restore.freqRead = [bool]($pb.restore.freq -cne 'unread')
    }
  }
  # Nothing is left changed: no record is wanted. Something would not go back:
  # the record is the only way to try again, so it is kept if it can be.
  $keep = $null
  if (-not $stuck) { try { Remove-LsRecord $Rec } catch { } }
  else {
    $Rec.state = 'open'; $Rec.backAt = $null
    if (Save-LsRecordSure $Rec) { $keep = $Rec.id }
    else {
      # Not saved again: an older, whole copy may still be on the PC. It says at
      # least as much, and put back works from it, so the answer names it
      # rather than saying no record could be kept.
      try { $older = Read-LsRecord $Rec.id; if ($older.record -and $older.record.state -ceq 'open') { $keep = $Rec.id } } catch { }
    }
  }
  # Two lines on screen: "put straight back" is said only when everything was.
  if ($stuck) { Step @{ c = 'lost-stuck' } } else { Step @{ c = 'lost' } }
  return [ordered]@{ ok = $true; record = $keep; rows = @($out); restore = $Restore; stopped = 'lost'; also = $also; keys = $keys }
}

# Make the chosen changes. $Ctx: @{ sid (the person at the screen now); managed; build; now (UTC) }
function Invoke-LsApply($Plan, $Ctx) {
  $results = @()
  $work = @()
  $open = $null
  # The page's id of a row -> which of its values an earlier Apply of ours had
  # already set (see Undo-LsLost: those are not this Apply's to put back).
  $carried = @{}
  # 1. Read how every chosen setting is now. Nothing is written in this step.
  foreach ($r in $Plan.rows) {
    $t = $null
    try { $t = Get-LsTargets $r $Plan.sid } catch { $t = $null }
    if ($null -eq $t) { $results += [ordered]@{ id = $r.id; result = 'refused'; why = 'invalid' }; continue }
    if ($t.scope -eq 'machine' -and $Ctx.managed) { $results += [ordered]@{ id = $r.id; result = 'refused'; why = 'managed' }; continue }
    if ($r.kind -eq 'startup') {
      # The entry must still be in the start-up list it was found in.
      $there = $false
      try { foreach ($e in @(Get-LsStartup $Plan.sid @())) { if ($e.place -ceq $r.place -and $e.name -ceq $r.name) { $there = $true } } } catch { $there = $false }
      if (-not $there) { $results += [ordered]@{ id = $r.id; result = 'refused'; why = 'missing' }; continue }
    }
    $vals = @(); $bad = $false; $same = 0; $madeKey = $false
    foreach ($i in $t.items) {
      $cur = $null
      try { $cur = Reg-Get $i.root $i.sub $i.name } catch { $bad = $true; break }
      $clean = ConvertTo-LsVal $cur
      if ($null -eq $clean) { $bad = $true; break }
      # What is there now must be something the undo record can hold and put
      # back (Test-LsBefore, the same test the record is read with). A setting
      # already held in some other way is left exactly as it is.
      if (-not (Test-LsBefore $r.kind $i.want $clean)) { $bad = $true; break }
      $made = 0
      try { $made = [int](Get-LsMissingKeys $i.root $i.sub) } catch { $bad = $true; break }
      if ($made -gt 0) { $madeKey = $true }
      if (Test-LsSame $clean $i.want) { $same++ }
      $vals += [ordered]@{ b = $clean; a = $i.want; k = $made }
    }
    if ($bad) { $results += [ordered]@{ id = $r.id; result = 'refused'; why = 'unexpected' }; continue }
    if ($same -eq @($t.items).Count) { $results += [ordered]@{ id = $r.id; result = 'already'; why = '' }; continue }
    if ($same -gt 0) {
      # Part of this row is already as TM Toolset sets it. If an earlier Apply
      # of ours set that part and it has not been put back, "before" is what
      # that earlier record says, not our own value.
      if ($null -eq $open) { $open = @(Get-LsOpenRecords) }
      for ($n = 0; $n -lt @($vals).Count; $n++) {
        if (-not (Test-LsSame $vals[$n].b $vals[$n].a)) { continue }
        $earlier = Find-LsEarlierBefore $open $r $t.scope $Plan.sid $n $vals[$n].a
        if ($null -ne $earlier -and (Test-LsBefore $r.kind $vals[$n].a $earlier)) {
          $vals[$n].b = $earlier
          if (-not $carried.ContainsKey([string]$r.id)) { $carried[[string]$r.id] = @() }
          $carried[[string]$r.id] += $n
        }
      }
    }
    $row = [ordered]@{ kind = $r.kind }
    if ($r.kind -eq 'fixed') { $row.id = $r.id } elseif ($r.kind -eq 'startup') { $row.place = $r.place; $row.name = $r.name } else { $row.app = $r.app; $row.task = $r.task }
    $row.scope = $t.scope; $row.ok = $false; $row.madeKey = $madeKey; $row.vals = @($vals)
    $work += @{ id = $r.id; row = $row; items = $t.items }
  }
  # Every part of this is what was READ from Windows, never what a switch reported:
  # switchedOn: TM Toolset asked for System Restore to be switched on, and it is
  #   known to be on now: Windows said so when last asked, or a restore point was
  #   made afterwards (which Windows only does while it is on).
  # srLeft: where the switch-on could not simply be undone, why:
  #   ''            nothing to say (not switched on, off again, or switchedOn says it all)
  #   failed | kept-points | kept-nolist | left | tried   as Undo-LsSystemRestore says
  #                 (it was known to be off before; only failed, kept-points and
  #                 kept-nolist mean it was read as on, and switchedOn is $true only then)
  #   unsure        not known whether it was on before; the switch-on was asked for
  #                 and Windows will not say whether it is on now (switchedOn $false)
  #   kept | kept-unsure | unknown   only after a lost record (Undo-LsLost): put
  #                 back's own word, or 'unknown' when put back did not finish
  # freqLeft: Windows' one-a-day setting is not known to be back as it was.
  # freqRead: $false when that is because Windows would not let it be read back
  #   (so "still as TM Toolset set it" is not known either).
  $restore = [ordered]@{ asked = [bool]$Plan.restorePoint; made = $false; switchedOn = $false; wasOn = $null; error = ''; srLeft = ''; freqLeft = $false; freqRead = $true }
  if ($work.Count -eq 0) { return [ordered]@{ ok = $true; record = $null; rows = @($results); restore = $restore; stopped = '' } }

  # 2. The undo record, before anything is changed (the restore point included).
  $draft = [ordered]@{ kind = 'tm-lowspec-undo'; v = $script:LsVersion; id = (New-LsId $Ctx.now); at = (Get-LsUnix $Ctx.now); app = $Plan.app; build = [int]$Ctx.build; sid = $Plan.sid; state = 'open'; backAt = $null; restore = $null; readings = [ordered]@{ before = $Plan.reading; after = $null }; rows = @($work | ForEach-Object { $_.row }) }
  $freqRoot = 'HKLM'; $freqSub = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'; $freqName = 'SystemRestorePointCreationFrequency'
  # Windows makes at most one restore point a day unless this setting says
  # otherwise. It is changed, and put straight back, only when what is there now
  # is something the record can hold: not there at all, or a number. Held in any
  # other way, or not readable, it is left exactly as it is.
  $freqTouch = $false
  if ($Plan.restorePoint) {
    $srOn = Get-LsRestoreState
    $fb = $null
    try { $fb = ConvertTo-LsVal (Reg-Get $freqRoot $freqSub $freqName) } catch { $fb = $null }
    if ($null -ne $fb -and ($fb.t -ceq 'none' -or $fb.t -ceq 'dword')) { $freqTouch = $true } else { $fb = @{ t = 'none' } }
    if ($freqTouch -and (Test-LsSame $fb @{ t = 'dword'; d = 0 })) {
      # Already "no limit": if an earlier Apply of ours set that and never got
      # to put it back, "before" is what that earlier record says.
      if ($null -eq $open) { $open = @(Get-LsOpenRecords) }
      foreach ($o in @($open)) {
        if ($null -ne $o -and $null -ne $o.restore -and $o.restore.freqSet -and -not (Test-LsSame $o.restore.freqBefore @{ t = 'dword'; d = 0 })) { $fb = $o.restore.freqBefore; break }
      }
    }
    # $null here means it cannot be sure: the record keeps "not known", never a guess.
    $restore.wasOn = $srOn
    $draft.restore = [ordered]@{ srWasOn = $srOn; switchedOn = $false; freqBefore = $fb; freqSet = $false; made = $false }
  }
  # Saved, then read back from the PC through the same check list and put back
  # use. From here on $rec is the record AS READ BACK, and it is the only thing
  # steps 3 and 4 work from: where to write and what was there before both come
  # out of it. No record that reads back means there is nothing to work from,
  # so nothing can be written.
  $started = Start-LsRecord $draft
  if ($started.error -or -not $started.record) {
    $why = 'save'
    # The PC's clock: a date TM Toolset cannot believe would make a record that is never offered again.
    if ($started.error -ceq 'at') { $why = 'clock' }
    # The folder: somebody else's, or a link. It is never taken over.
    if ($started.error -ceq 'folder') { $why = 'folder' }
    return [ordered]@{ ok = $false; record = $null; rows = @($results); restore = $restore; stopped = 'record'; why = $why }
  }
  $rec = $started.record
  $draft = $null
  $live = @($rec.rows)
  $ids = @($work | ForEach-Object { $_.id })
  Step @{ c = 'record' }

  # 3. The restore point, with its two side effects written into the record first.
  if ($Plan.restorePoint) {
    $failed = ''
    # The undo record could not be saved before a side effect of the restore
    # point: nothing more is done, and the answer says THAT (restore.error
    # 'record'), not that Windows would not make the restore point.
    $recLost = $false
    try {
      if ($restore.wasOn -ne $true) {
        $rec.restore.switchedOn = $true
        if (-not (Save-LsRecordSure $rec)) { $rec.restore.switchedOn = $false; $recLost = $true; throw 'The undo record could not be saved.' }
        Set-LsSystemRestore $true
        # What Windows says afterwards, not what the switch reported: a switch
        # that reports nothing may have done nothing.
        $onNow = $null
        try { $onNow = Get-LsSystemRestoreOn } catch { $onNow = $null }
        $restore.switchedOn = [bool]($onNow -eq $true)
        # Known to be off, or not sure; read as on afterwards, or not: four lines on screen.
        if ($restore.wasOn -eq $false) { if ($restore.switchedOn) { Step @{ c = 'sr-on' } } else { Step @{ c = 'sr-on-asked' } } }
        elseif ($restore.switchedOn) { Step @{ c = 'sr-on-unknown' } } else { Step @{ c = 'sr-on-unknown-asked' } }
      } else { Step @{ c = 'sr-already' } }
      if ($freqTouch) {
        $rec.restore.freqSet = $true
        if (-not (Save-LsRecordSure $rec)) { $rec.restore.freqSet = $false; $recLost = $true; throw 'The undo record could not be saved.' }
        Reg-Set $freqRoot $freqSub $freqName @{ t = 'dword'; d = 0 }
      }
      New-LsRestorePoint
      $rec.restore.made = $true
      $restore.made = $true
      # Windows makes a restore point only while System Restore is on: after a
      # switch-on that was asked for, that settles that it is on.
      if ($rec.restore.switchedOn) { $restore.switchedOn = $true }
    } catch { $failed = 'restore' }
    # The "one a day" setting goes straight back, whether or not the point was
    # made, and is read back. The record's note of it is cleared only when it
    # reads back as it was before, or no longer holds what TM Toolset set
    # (somebody else has changed it since: no longer ours). Still holding our
    # value, or not readable: the note stays, so the record is kept for it.
    # Not readable afterwards: the note stays as well, and the answer says
    # "could not be read", never "is still as TM Toolset set it" (freqRead).
    if ($rec.restore.freqSet) {
      try {
        $cur = ConvertTo-LsVal (Reg-Get $freqRoot $freqSub $freqName)
        if ($null -ne $cur -and (Test-LsSame $cur @{ t = 'dword'; d = 0 }) -and -not (Test-LsSame $cur $rec.restore.freqBefore)) {
          Write-LsVal @{ root = $freqRoot; sub = $freqSub; name = $freqName } $rec.restore.freqBefore
        }
      } catch { }
      $cur = $null; $freqRead = $true
      try { $cur = ConvertTo-LsVal (Reg-Get $freqRoot $freqSub $freqName) } catch { $freqRead = $false }
      if (-not $freqRead) { $restore.freqRead = $false }
      elseif ($null -eq $cur -or (Test-LsSame $cur $rec.restore.freqBefore) -or -not (Test-LsSame $cur @{ t = 'dword'; d = 0 })) { $rec.restore.freqSet = $false }
    }
    $restore.freqLeft = [bool]$rec.restore.freqSet
    if ($failed -ne '') {
      # No restore point: stop here, with none of the chosen changes made.
      # What was done to make one is undone as far as it safely can be, and what
      # is still in place afterwards is read from Windows, never assumed:
      #   - System Restore goes off again only where it was known to be off
      #     before (Undo-LsSystemRestore: the steps put back takes, read back
      #     afterwards). The record said "switched on" before the switch was
      #     tried, so this is asked even if the switch-on itself reported an error.
      #   - Where it was not sure, it is left on (switching it off deletes every
      #     restore point the customer has) and the answer says so.
      #   - The record is dropped only when nothing of ours is left in place.
      #     System Restore still on where it was off before, or the one-a-day
      #     setting still not back: the record stays, so put back can finish.
      $srLeft = ''
      $srUnsure = $false
      if ($rec.restore.switchedOn -and $restore.wasOn -eq $false) {
        $srLeft = [string](Undo-LsSystemRestore)
        if ($srLeft -ceq 'back' -or $srLeft -ceq 'already') { $srLeft = '' }
        # "On now" is said only where Windows was READ as on: the switch-off was
        # refused, or was not tried because of a restore point that may not be
        # ours. 'left' and 'tried' mean Windows would not say: not known.
        $restore.switchedOn = [bool]($srLeft -ceq 'failed' -or $srLeft -ceq 'kept-points' -or $srLeft -ceq 'kept-nolist')
      } elseif ($rec.restore.switchedOn -and $restore.wasOn -ne $true) {
        # Not sure whether it was on before, and the switch-on was tried (the
        # record said so first). It is never switched off on a guess, but what
        # the answer says of it is what Windows says NOW, not what the switch
        # reported: a switch-on that reported an error may have taken all the
        # same, and one that reported nothing may not have. Where Windows will
        # not say, the answer is 'unsure', whatever the switch reported.
        $nowOn = $null
        try { $nowOn = Get-LsSystemRestoreOn } catch { $nowOn = $null }
        if ($nowOn -eq $true) { $restore.switchedOn = $true }
        elseif ($nowOn -eq $false) { $restore.switchedOn = $false }
        else { $restore.switchedOn = $false; $srUnsure = $true }
      } else { $restore.switchedOn = $false }
      # The record is kept for System Restore only where it was known to be off
      # before and is (or may be) still on. If it is kept at all, what it says
      # of System Restore is what the answer says: where "off before" was not
      # sure, switched on (or tried, and not known), which put back never undoes.
      $keepSr = [bool]($srLeft -ne '')
      if ($restore.wasOn -eq $false) { $rec.restore.switchedOn = $keepSr }
      else { $rec.restore.switchedOn = [bool]($restore.switchedOn -or $srUnsure) }
      $restore.srLeft = $srLeft
      # 'unsure': the switch-on was asked for and Windows will not say whether
      # System Restore is on now. No record is kept for it (it is never switched
      # off on a guess), but the answer must not say "nothing was changed".
      if ($srUnsure) { $restore.srLeft = 'unsure' }
      $restore.error = 'failed'
      if ($recLost) { $restore.error = 'record' }
      $keptId = $null
      if (-not $keepSr -and -not $rec.restore.freqSet) {
        try { Remove-LsRecord $rec } catch { }
      } else {
        $rec.rows = @()
        if (Save-LsRecordSure $rec) { $keptId = $rec.id }
        else {
          # Not saved again: an older, whole copy may still be there, and says at least as much.
          try { $older = Read-LsRecord $rec.id; if ($older.record -and $older.record.state -ceq 'open') { $keptId = $rec.id } } catch { }
        }
      }
      # Four different lines on screen, each saying only what was read:
      #   -left    something of ours is known to be still in place (System Restore
      #            read as on where it was read as off before, or the one-a-day
      #            setting read as still ours)
      #   -on      System Restore is on, and it is not known whether it was before
      #   -unsure  Windows will not say (System Restore, or the one-a-day setting)
      #   plain    nothing was changed
      $leftKnown = [bool](($restore.switchedOn -and $restore.wasOn -eq $false) -or ($restore.freqLeft -and $restore.freqRead))
      $notKnown = [bool]($srUnsure -or $srLeft -ceq 'left' -or $srLeft -ceq 'tried' -or ($restore.freqLeft -and -not $restore.freqRead))
      $st = @{ c = 'rp-failed' }
      if ($leftKnown) { $st.c = 'rp-failed-left' } elseif ($restore.switchedOn) { $st.c = 'rp-failed-on' } elseif ($notKnown) { $st.c = 'rp-failed-unsure' }
      # e: why no restore point was made, where that was not Windows' doing.
      if ($recLost) { $st.e = 'record' }
      Step $st
      return [ordered]@{ ok = $true; record = $keptId; rows = @($results); restore = $restore; stopped = 'restore' }
    }
    if (-not (Save-LsRecordSure $rec)) { return (Undo-LsLost $rec $live $ids $results $restore $Ctx $carried) }
    Step @{ c = 'rp-made' }
  }

  # 4. Each change: write, read back. One that Windows refuses goes back and out of the record.
  # The rows walked here are the read-back record's own, in the order they were
  # chosen ($ids holds the id the page knows each row by). After every row the
  # record is saved again; if it cannot be, everything is put back and Apply stops.
  for ($k = 0; $k -lt $live.Count; $k++) {
    $row = $live[$k]
    $id = $ids[$k]
    $t = $null
    try { $t = Get-LsTargets $row $rec.sid } catch { $t = $null }
    if ($null -eq $t -or @($t.items).Count -ne @($row.vals).Count) {
      # The row no longer matches this PC: nothing is written for it.
      $rec.rows = @($rec.rows | Where-Object { -not [object]::ReferenceEquals($_, $row) })
      $results += [ordered]@{ id = $id; result = 'refused'; why = 'invalid' }
      if (-not (Save-LsRecordSure $rec)) { return (Undo-LsLost $rec $live $ids $results $restore $Ctx $carried) }
      Step @{ c = 'row'; id = $id; r = 'refused'; w = 'invalid' }
      continue
    }
    $items = @($t.items)
    $written = @(); $okRow = $true
    for ($n = 0; $n -lt $items.Count; $n++) {
      $i = $items[$n]
      # Already as TM Toolset sets it (it was before, or an earlier Apply of ours set it): not written again.
      $nowVal = $null
      try { $nowVal = ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name) } catch { $nowVal = $null }
      if (Test-LsSame $nowVal $i.want) { continue }
      try {
        Reg-Set $i.root $i.sub $i.name $i.want
        $written += $n
        $back = ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name)
        if (-not (Test-LsSame $back $i.want)) { $okRow = $false; break }
      } catch { $okRow = $false; break }
    }
    if ($okRow) {
      $row.ok = $true
      $results += [ordered]@{ id = $id; result = 'done'; why = '' }
      if (-not (Save-LsRecordSure $rec)) { return (Undo-LsLost $rec $live $ids $results $restore $Ctx $carried) }
      Step @{ c = 'row'; id = $id; r = 'done' }
    } else {
      # Put back what was written, and read each one back: is it as it was before?
      $stuck = $false
      foreach ($n in $written) {
        $i = $items[$n]
        $was = @($row.vals)[$n].b
        try { Write-LsVal $i $was } catch { }
        $cur = $null
        try { $cur = ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name) } catch { $cur = $null }
        if (-not (Test-LsSame $cur $was)) { $stuck = $true }
      }
      $keyStuck = $false
      if (-not $stuck) {
        # Any key that had to be made for it goes too, if it holds nothing. One
        # that is still there and empty afterwards (Windows would not remove
        # it) is something of ours left on the PC: the row then stays in the
        # record, so put back can try again. The setting itself is as it was,
        # so it is reported as that ('key'), not as part-changed.
        for ($n = 0; $n -lt $items.Count; $n++) {
          $mk = [int]@($row.vals)[$n].k
          if ($mk -lt 1) { continue }
          try { Remove-LsMadeKeys $items[$n] $mk } catch { }
          $keyLeft = $true
          try { $keyLeft = [bool](Test-LsMadeKeyLeft $items[$n] $mk) } catch { $keyLeft = $true }
          if ($keyLeft) { $keyStuck = $true }
        }
      }
      if ($keyStuck) {
        $results += [ordered]@{ id = $id; result = 'refused'; why = 'key' }
        if (-not (Save-LsRecordSure $rec)) { return (Undo-LsLost $rec $live $ids $results $restore $Ctx $carried) }
        # w: why, where "nothing changed" would not be true of this row.
        Step @{ c = 'row'; id = $id; r = 'refused'; w = 'key' }
      } elseif ($stuck) {
        # Windows took part of the change and would not give it back. The row
        # stays in the record, so "Put everything back" can try again, and it is
        # reported as part-changed, never as "nothing was changed".
        $results += [ordered]@{ id = $id; result = 'refused'; why = 'part' }
        if (-not (Save-LsRecordSure $rec)) { return (Undo-LsLost $rec $live $ids $results $restore $Ctx $carried) }
        Step @{ c = 'row'; id = $id; r = 'refused'; w = 'part' }
      } else {
        $rec.rows = @($rec.rows | Where-Object { -not [object]::ReferenceEquals($_, $row) })
        $results += [ordered]@{ id = $id; result = 'refused'; why = 'windows' }
        if (-not (Save-LsRecordSure $rec)) { return (Undo-LsLost $rec $live $ids $results $restore $Ctx $carried) }
        Step @{ c = 'row'; id = $id; r = 'refused' }
      }
    }
  }
  $kept = @($rec.rows).Count
  # No row was changed. The record is kept only if put back would have something
  # to do: System Restore switched on here AND known to have been off before, or
  # the "one a day" setting still not back as it was.
  # (Where that was not sure, it is left on for good, and the answer says so.)
  if ($kept -eq 0 -and ($null -eq $rec.restore -or (-not ($rec.restore.switchedOn -and $rec.restore.srWasOn -eq $false) -and -not $rec.restore.freqSet))) {
    try { Remove-LsRecord $rec } catch { }
    return [ordered]@{ ok = $true; record = $null; rows = @($results); restore = $restore; stopped = '' }
  }
  return [ordered]@{ ok = $true; record = $rec.id; rows = @($results); restore = $restore; stopped = '' }
}

# The words a row is known by on screen: which setting it is, never where it is.
function Get-LsRowRef($Row) {
  if ($Row.kind -ceq 'fixed') { return [ordered]@{ kind = 'fixed'; id = $Row.id; scope = $Row.scope } }
  if ($Row.kind -ceq 'startup') { return [ordered]@{ kind = 'startup'; place = $Row.place; name = $Row.name; scope = $Row.scope } }
  return [ordered]@{ kind = 'app'; app = $Row.app; task = $Row.task; scope = $Row.scope }
}

# Put one record back, value by value. A value still as we left it goes back.
# One already back: nothing to do. One changed since by Windows or by somebody
# else: left alone and listed. So a row can be part put back; its "parts" then
# say which value went which way (in the fixed order of the setting's values):
#   back | already | changed | failed
# A row also carries keyLeft = $true when a value of it is back as it was but an
# empty key TM Toolset made for it would not be removed. The parts still say
# the truth about the values (back, or already); the key keeps the record open.
# A record that has been put back already is refused outright: putting it back
# a second time could undo a choice the customer has made since.
# The record is closed only when nothing of ours is known, or could still be,
# in place: a value or key Windows would not let be read, written or removed
# counts as "failed", which keeps the record open for another try.
#   $Skip (only from Undo-LsLost): row number -> the values of that row to leave
#   exactly as they are, because an earlier record that is still open holds
#   them. Their part is 'earlier'.
function Invoke-LsPutBack($Rec, $Ctx, $Skip = $null) {
  if ($Rec.state -cne 'open') { return [ordered]@{ ok = $false; error = 'record'; why = 'closed' } }
  $out = @()
  $sidLoaded = $true
  try { $sidLoaded = Reg-KeyExists 'HKU' $Rec.sid } catch { $sidLoaded = $false }
  $rowNo = -1
  foreach ($r in @($Rec.rows)) {
    $rowNo++
    $ref = Get-LsRowRef $r
    if ($r.scope -ceq 'user' -and -not $sidLoaded) { $ref.result = 'left'; $ref.why = 'signed-out'; $out += $ref; continue }
    $t = $null; $asked = $true
    try { $t = Get-LsTargets $r $Rec.sid } catch { $t = $null; $asked = $false }
    # Windows would not answer at all: that is not "changed since". Left for another try.
    if (-not $asked) { $ref.result = 'left'; $ref.why = 'windows'; $out += $ref; continue }
    if ($null -eq $t -or @($t.items).Count -ne @($r.vals).Count) { $ref.result = 'left'; $ref.why = 'changed'; $out += $ref; continue }
    $leave = @()
    if ($null -ne $Skip -and $Skip.ContainsKey($rowNo)) { $leave = @($Skip[$rowNo]) }
    $parts = @(); $onAgain = $false
    for ($n = 0; $n -lt @($t.items).Count; $n++) {
      $i = $t.items[$n]; $v = @($r.vals)[$n]
      if ($leave -contains $n) { $parts += 'earlier'; continue }
      $cur = $null; $read = $true
      try { $cur = ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name) } catch { $cur = $null; $read = $false }
      # Windows would not let it be read: nothing is known about it, so it is
      # not called "changed since". It may still be as TM Toolset left it.
      if (-not $read) { $parts += 'failed'; continue }
      if ($null -eq $cur) { $parts += 'changed'; continue }
      if (Test-LsSame $cur $v.b) { $parts += 'already'; continue }
      if (-not (Test-LsSame $cur $i.want)) {
        $parts += 'changed'
        if ($r.kind -ceq 'startup' -and (Test-LsStartupOn $cur)) { $onAgain = $true }
        continue
      }
      # Still exactly as TM Toolset left it: back to how it was, then read back.
      $part = 'failed'
      try {
        Write-LsVal $i $v.b
        $back = ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name)
        if (Test-LsSame $back $v.b) { $part = 'back' }
      } catch { $part = 'failed' }
      $parts += $part
    }
    # A key TM Toolset made for a value that is now back as it was: removed if
    # it holds nothing. If it is still there and empty afterwards, Windows
    # would not remove it. The value IS back, and its part goes on saying so;
    # the row says keyLeft, which keeps the record open for another try.
    $rowKeyLeft = $false
    for ($n = 0; $n -lt @($t.items).Count; $n++) {
      if ($parts[$n] -cne 'back' -and $parts[$n] -cne 'already') { continue }
      $mk = [int]@($r.vals)[$n].k
      if ($mk -lt 1) { continue }
      try { Remove-LsMadeKeys $t.items[$n] $mk } catch { }
      $keyLeft = $true
      try { $keyLeft = [bool](Test-LsMadeKeyLeft $t.items[$n] $mk) } catch { $keyLeft = $true }
      if ($keyLeft) { $rowKeyLeft = $true }
    }
    $nBack = @($parts | Where-Object { $_ -ceq 'back' }).Count
    $nChanged = @($parts | Where-Object { $_ -ceq 'changed' }).Count
    $nFailed = @($parts | Where-Object { $_ -ceq 'failed' }).Count
    if ($nFailed -gt 0) { $ref.result = 'left'; $ref.why = 'windows' }
    elseif ($nChanged -gt 0 -and $nBack -gt 0) { $ref.result = 'left'; $ref.why = 'part' }
    elseif ($nChanged -gt 0) { $ref.result = 'left'; $ref.why = 'changed'; if ($onAgain) { $ref.why = 'on-again' } }
    elseif ($nBack -gt 0) { $ref.result = 'back'; $ref.why = '' }
    else { $ref.result = 'already'; $ref.why = '' }
    $ref.parts = @($parts)
    if ($rowKeyLeft) { $ref.keyLeft = $true }
    if ($r.kind -ceq 'fixed' -and $nBack -gt 0) { $f = Find-LsFixed $r.id; $ref.other = (Test-LsOtherPolicy $f) }
    $out += $ref
  }
  # The restore point's two side effects. "failed" means Windows would not take
  # it this time: the record then stays open and it is tried again next time.
  $restore = [ordered]@{ freq = 'none'; systemRestore = 'none' }
  if ($null -ne $Rec.restore) {
    if ($Rec.restore.freqSet) {
      # already | back | left (changed since by somebody else) | failed (written,
      # and it reads back as something else) | unread (Windows would not let it
      # be read, so nothing is known about it: the answer must not say more).
      $item = @{ root = 'HKLM'; sub = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'; name = 'SystemRestorePointCreationFrequency' }
      $cur = $null; $read = $true
      try { $cur = ConvertTo-LsVal (Reg-Get $item.root $item.sub $item.name) } catch { $read = $false }
      if (-not $read) { $restore.freq = 'unread' }
      elseif (Test-LsSame $cur $Rec.restore.freqBefore) { $restore.freq = 'already' }
      elseif (Test-LsSame $cur @{ t = 'dword'; d = 0 }) {
        try { Write-LsVal $item $Rec.restore.freqBefore } catch { }
        $back = $null; $read = $true
        try { $back = ConvertTo-LsVal (Reg-Get $item.root $item.sub $item.name) } catch { $read = $false }
        if (-not $read) { $restore.freq = 'unread' }
        elseif (Test-LsSame $back $Rec.restore.freqBefore) { $restore.freq = 'back' }
        else { $restore.freq = 'failed' }
      }
      else { $restore.freq = 'left' }
    }
    if ($Rec.restore.switchedOn -and $Rec.restore.srWasOn -eq $false) {
      # Switching System Restore off deletes every restore point on the PC. It
      # goes off again only while the only points there are TM Toolset's own;
      # and whether it really went off is read back (Undo-LsSystemRestore).
      $restore.systemRestore = [string](Undo-LsSystemRestore)
    } elseif ($Rec.restore.switchedOn -and $null -eq $Rec.restore.srWasOn) {
      # It was not sure whether System Restore was on before TM Toolset switched
      # it on. It may well have been on already, and switching it off deletes
      # every restore point the customer has: so it is never switched off here.
      # What the answer says of it is what Windows says now:
      #   kept         Windows says it is on: left on, and the answer says so
      #   already      Windows says it is off: nothing left on to speak of
      #   kept-unsure  Windows will not say: the answer must not say it is on
      $nowOn = $null
      try { $nowOn = Get-LsSystemRestoreOn } catch { $nowOn = $null }
      if ($nowOn -eq $true) { $restore.systemRestore = 'kept' }
      elseif ($nowOn -eq $false) { $restore.systemRestore = 'already' }
      else { $restore.systemRestore = 'kept-unsure' }
    }
  }
  # A row left because its person is signed out, or because Windows refused, can
  # still go back another time, and so can a restore-point side effect Windows
  # refused: the record stays open, so it is offered again. The same goes when
  # Windows will not say whether System Restore is on ('left', or 'tried' when
  # the switch-off had been asked for): TM Toolset switched it on, it may still
  # be on, so the record is not closed on a guess. And the same for a row whose
  # made key would not go (keyLeft).
  $again = @($out | Where-Object { ($_.result -ceq 'left' -and ($_.why -ceq 'signed-out' -or $_.why -ceq 'windows')) -or $_.keyLeft -eq $true }).Count
  if ($restore.freq -ceq 'failed' -or $restore.freq -ceq 'unread' -or $restore.systemRestore -ceq 'failed' -or $restore.systemRestore -ceq 'left' -or $restore.systemRestore -ceq 'tried') { $again++ }
  $saved = $true
  if ($again -eq 0) {
    $Rec.state = 'back'
    $Rec.backAt = (Get-LsUnix $Ctx.now)
    try { Save-LsRecord $Rec } catch { $saved = $false }
  }
  return [ordered]@{ ok = $true; id = $Rec.id; at = $Rec.at; rows = @($out); restore = $restore; saved = $saved; state = $Rec.state }
}

# After the restart: is each change still set, and did the programs stay away?
function Invoke-LsCheck($Rec, $Procs) {
  $out = @()
  $startup = $null
  # Is the person's own part of the registry loaded (are they signed in)? Where
  # it is not, nothing read for their settings counts: "not as TM Toolset set
  # it" would only mean "not there to read".
  $loaded = $true
  try { $loaded = [bool](Reg-KeyExists 'HKU' $Rec.sid) } catch { $loaded = $false }
  foreach ($r in @($Rec.rows)) {
    $ref = Get-LsRowRef $r
    # set:  every value of the setting is as TM Toolset set it
    # part: some of its values are and some are not (an Apply or a put back
    #       that was stopped part way through the setting)
    # read: every value could be read (where one could not, "set" says nothing)
    # done: the record's own note that its Apply changed this setting and read it
    #       back (a row can be in the record without that: one the Apply had not
    #       reached when it was stopped, or one kept only for an empty key)
    $ref.set = $null; $ref.part = $false; $ref.read = $false; $ref.running = $null
    $ref.done = [bool]($r.ok -eq $true)
    $t = $null
    try { $t = Get-LsTargets $r $Rec.sid } catch { $t = $null }
    if ($null -ne $t -and @($t.items).Count -eq @($r.vals).Count) {
      $all = $true; $some = $false; $read = $true
      foreach ($i in $t.items) {
        $same = $false
        try { $same = [bool](Test-LsSame (ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name)) $i.want) } catch { $same = $false; $read = $false }
        if ($same) { $some = $true } else { $all = $false }
      }
      $ref.set = $all
      $ref.part = [bool]($some -and -not $all)
      $ref.read = $read
    }
    if ($r.kind -ceq 'startup') {
      if ($null -eq $startup) { try { $startup = @(Get-LsStartup $Rec.sid $Procs) } catch { $startup = @() } }
      foreach ($e in $startup) {
        if ($e.place -ceq $r.place -and $e.name -ceq $r.name) {
          # Not measured (the program's file name is not known): nothing is claimed either way.
          if ($e.measured) { $ref.running = [bool]$e.running }
          $ref.label = $e.label
        }
      }
    } elseif ($r.kind -ceq 'app') {
      foreach ($u in $script:LsUsing) {
        if ($u.id -ceq ('app-' + $r.app)) {
          $n = 0
          foreach ($p in @($Procs)) { if ($u.names -contains $p.n) { $n++ } }
          $ref.running = ($n -gt 0)
        }
      }
    } elseif ($r.kind -ceq 'fixed') {
      $names = @()
      if ($r.id -ceq 'widgets') { $names = @('widgets', 'widgetservice') }
      elseif ($r.id -ceq 'edge-bg') { $names = @('msedge') }
      elseif ($r.id -ceq 'chrome-bg') { $names = @('chrome') }
      if ($names.Count -gt 0) {
        $n = 0; $w = 0
        foreach ($p in @($Procs)) { if ($names -contains $p.n) { $n++; if ($p.win) { $w++ } } }
        # A browser with a window open is being used, not running in the background.
        if ($r.id -ceq 'widgets') { $ref.running = ($n -gt 0) } else { $ref.running = ($n -gt 0 -and $w -eq 0) }
      }
    }
    $out += $ref
  }
  return [ordered]@{ ok = $true; id = $Rec.id; at = $Rec.at; state = $Rec.state; app = $Rec.app; rows = @($out); restore = $Rec.restore; readings = $Rec.readings; loaded = $loaded }
}

if ($LoadOnly) { return }

# ---- Windows only: the modes ------------------------------------------------------

function Out-Ls($o) { ConvertTo-Json -InputObject $o -Depth 8 -Compress }

function Get-LsFacts {
  $f = [ordered]@{ ok = $true; build = 0; caption = ''; home = $null; memory = $null; cpu = $null; drive = $null; managed = (Get-LsManaged); laptop = $null; battery = $null }
  try {
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
    $f.build = [int]$os.BuildNumber
    $f.caption = Limit-LsText ([string]$os.Caption -replace '^Microsoft\s+', '') 60
    $f.home = [bool]($os.OperatingSystemSKU -in @(98, 99, 100, 101))
    $mem = [ordered]@{ usableBytes = [long]$os.TotalVisibleMemorySize * 1024; fittedBytes = $null; sticks = @(); slots = $null }
    try {
      $mods = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction Stop)
      $sum = 0; $sticks = @()
      foreach ($m in $mods) { if ($m.Capacity -gt 0) { $sum += [long]$m.Capacity; $sticks += [long]$m.Capacity } }
      if ($sum -gt 0) { $mem.fittedBytes = $sum; $mem.sticks = @($sticks) }
    } catch { }
    try {
      $slots = 0
      foreach ($a in @(Get-CimInstance Win32_PhysicalMemoryArray -ErrorAction Stop)) { if ($a.MemoryDevices -gt 0) { $slots += [int]$a.MemoryDevices } }
      if ($slots -gt 0 -and $slots -le 64) { $mem.slots = $slots }
    } catch { }
    $f.memory = $mem
  } catch { }
  try {
    $cpus = @(Get-CimInstance Win32_Processor -ErrorAction Stop)
    if ($cpus.Count -gt 0) {
      $cores = 0; $threads = 0
      foreach ($c in $cpus) { $cores += [int]$c.NumberOfCores; $threads += [int]$c.NumberOfLogicalProcessors }
      $f.cpu = [ordered]@{ name = (Limit-LsText ([string]$cpus[0].Name -replace '\s+', ' ') 80); cores = $cores; threads = $threads; mhz = [int]$cpus[0].MaxClockSpeed }
    }
  } catch { }
  try {
    $letter = ([string]$env:SystemDrive).TrimEnd(':')
    $d = [ordered]@{ letter = ($letter + ':'); kind = $null; sizeBytes = $null; rpm = $null; volBytes = $null; freeBytes = $null }
    try {
      $v = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $letter + ":'") -ErrorAction Stop
      if ($v.Size -gt 0) { $d.volBytes = [long]$v.Size; $d.freeBytes = [long]$v.FreeSpace }
    } catch { }
    try {
      $part = Get-Partition -DriveLetter $letter -ErrorAction Stop
      $pd = @(Get-PhysicalDisk -ErrorAction Stop | Where-Object { [string]$_.DeviceId -eq [string]$part.DiskNumber })
      if ($pd.Count -eq 1) {
        $media = 0; $bus = 0
        try { $media = [int](Get-CimInstance -Namespace root\Microsoft\Windows\Storage -ClassName MSFT_PhysicalDisk -Filter ("DeviceId='" + $part.DiskNumber + "'") -ErrorAction Stop).MediaType } catch { }
        try { $bus = [int](Get-CimInstance -Namespace root\Microsoft\Windows\Storage -ClassName MSFT_PhysicalDisk -Filter ("DeviceId='" + $part.DiskNumber + "'") -ErrorAction Stop).BusType } catch { }
        $spin = $null
        try { $spin = [long]$pd[0].SpindleSpeed } catch { }
        $kind = Get-LsDriveKind $media $bus $spin
        if ($kind -ne '') { $d.kind = $kind }
        if ($pd[0].Size -gt 0) { $d.sizeBytes = [long]$pd[0].Size }
        if ($kind -eq 'hdd' -and $null -ne $spin -and $spin -ge 1 -and $spin -le 100000) { $d.rpm = [int]$spin }
      }
    } catch { }
    $f.drive = $d
  } catch { }
  try {
    $types = @((Get-CimInstance Win32_SystemEnclosure -ErrorAction Stop).ChassisTypes)
    $f.laptop = [bool](@($types | Where-Object { $_ -in @(8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32) }).Count -gt 0)
  } catch { }
  try { $f.battery = [bool](@(Get-CimInstance Win32_Battery -ErrorAction Stop).Count -gt 0) } catch { }
  return $f
}

function Get-LsFair {
  $r = [ordered]@{ ok = $true; sid = $null; signInAt = $null; bootAt = $null; bootType = $null; people = $null; browsers = $null; startupOn = $null; startupTotal = $null; startSec = $null; pendingRestart = $null; updating = $null; nowAt = $null }
  $epoch = [datetime]'1970-01-01T00:00:00Z'
  $epoch = $epoch.ToUniversalTime()
  $r.nowAt = [long]([datetime]::UtcNow - $epoch).TotalMilliseconds
  $u = Get-LsDesktopUser
  $r.sid = $u.sid
  if ($null -ne $u.signInAt) { $r.signInAt = [long]($u.signInAt - $epoch).TotalMilliseconds }
  $boot = $null
  try { $boot = ([datetime](Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime).ToUniversalTime(); $r.bootAt = [long]($boot - $epoch).TotalMilliseconds } catch { }
  try {
    $ev = Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Boot'; Id = 27 } -MaxEvents 1 -ErrorAction Stop
    if ($ev) { $r.bootType = Select-LsBootType $ev.TimeCreated.ToUniversalTime() $ev.Properties[0].Value $boot }
  } catch { }
  $r.people = Get-LsPeople
  $procs = @()
  try { $procs = @(Get-LsProcs); $r.browsers = @(Get-LsBrowsers $procs); $r.updating = (Test-LsUpdating $procs) } catch { }
  try {
    if ($r.sid) {
      $su = @(Get-LsStartup $r.sid @())
      $r.startupTotal = $su.Count
      $r.startupOn = @($su | Where-Object { $_.on }).Count
    }
  } catch { }
  try {
    $evs = @()
    foreach ($e in @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Diagnostics-Performance/Operational'; Id = 100 } -MaxEvents 3 -ErrorAction Stop)) {
      $x = [xml]$e.ToXml()
      $bs = $null; $ms = 0
      foreach ($d in $x.Event.EventData.Data) {
        if ($d.Name -eq 'BootStartTime') { $bs = ([datetime]$d.'#text').ToUniversalTime() }
        if ($d.Name -eq 'BootTime') { $ms = [long]$d.'#text' }
      }
      $evs += @{ bootStart = $bs; bootMs = $ms }
    }
    $r.startSec = Select-LsBootRecord $evs $boot
  } catch { }
  $r.pendingRestart = Get-LsPendingRestart
  return $r
}

function Get-LsList {
  $u = Get-LsDesktopUser
  $sid = $u.sid
  $procs = @()
  try { $procs = @(Get-LsProcs) } catch { }
  $r = [ordered]@{ ok = $true; sid = $sid; build = (Get-LsBuild); managed = (Get-LsManaged); fixed = @(); apps = @(); startup = @(); browsers = @(); onedrive = $null; restore = $null; pendingRestart = (Get-LsPendingRestart); people = (Get-LsPeople); records = @(); store = [ordered]@{ folder = 'unread'; unread = @(); more = $false }; using = @() }
  foreach ($f in $script:LsFixed) {
    $state = 'unknown'
    if ($f.scope -eq 'machine' -or $sid) { $state = Get-LsFixedState $f ([string]$sid + '') }
    if ($f.scope -eq 'machine' -and -not $sid) {
      # All-users settings do not need the person: read them with a stand-in account number.
      $state = Get-LsFixedState $f 'S-1-5-21-0-0-0'
    }
    $r.fixed += [ordered]@{ id = $f.id; scope = $f.scope; state = $state; other = (Test-LsOtherPolicy $f) }
  }
  if ($sid) {
    try { $r.apps = @(Get-LsAppRows $sid) } catch { }
    try { $r.startup = @(Get-LsStartup $sid $procs) } catch { }
    $r.onedrive = Get-LsOneDrive $sid
  }
  try { $r.browsers = @(Get-LsBrowsers $procs) } catch { }
  try { $r.using = @(Get-LsUsing $procs) } catch { }
  $free = $null
  try { $free = [Math]::Round((Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $env:SystemDrive + "'") -ErrorAction Stop).FreeSpace / 1GB, 1) } catch { }
  # The same judgement Apply uses: "off" only when Windows says off and no restore point exists.
  $r.restore = [ordered]@{ on = (Get-LsRestoreState); freeGB = $free }
  # The undo records, and what was read of their folder (see Get-LsRecordStore).
  try {
    $store = Get-LsRecordStore
    $r.records = @($store.records)
    $r.store = [ordered]@{ folder = [string]$store.folder; unread = @($store.unread | ForEach-Object { [ordered]@{ id = [string]$_.id; why = [string]$_.why } }); more = [bool]$store.more }
  } catch { }
  return $r
}

try {
  if ($Mode -eq 'table') {
    Out-Ls ([ordered]@{ ok = $true; fixed = @($script:LsFixed | ForEach-Object { [ordered]@{ id = $_.id; scope = $_.scope; values = @($_.vals).Count } }); apps = @($script:LsApps | ForEach-Object { $_.app }); places = @($script:LsPlaces | ForEach-Object { [ordered]@{ place = $_.place; scope = $_.scope } }); readingKeys = @($script:LsReadingKeys) })
    exit 0
  }
  if ($env:OS -ne 'Windows_NT') { Out-Ls ([ordered]@{ ok = $false; error = 'windows' }); exit 0 }
  if ($Mode -eq 'facts') { Out-Ls (Get-LsFacts); exit 0 }
  if ($Mode -eq 'fair') { Out-Ls (Get-LsFair); exit 0 }
  if ($Mode -eq 'list') { Out-Ls (Get-LsList); exit 0 }
  if ($Mode -eq 'apply') {
    $p = Read-LsPlan $PlanB64
    if ($p.error) { Out-Ls ([ordered]@{ ok = $false; error = 'plan' }); exit 0 }
    $u = Get-LsDesktopUser
    # The plan must be for the person at the screen now.
    if (-not $u.sid -or $u.sid -cne $p.plan.sid) { Out-Ls ([ordered]@{ ok = $false; error = 'user' }); exit 0 }
    $ctx = @{ sid = $u.sid; managed = (Test-LsIsManaged (Get-LsManaged)); build = (Get-LsBuild); now = [datetime]::UtcNow }
    Out-Ls (Invoke-LsApply $p.plan $ctx)
    exit 0
  }
  if ($Mode -eq 'check' -or $Mode -eq 'putback' -or $Mode -eq 'attach') {
    $r = Read-LsRecord $RecordId
    if ($r.error) { Out-Ls ([ordered]@{ ok = $false; error = 'record'; why = $r.error }); exit 0 }
    if ($Mode -eq 'check') {
      $c = Invoke-LsCheck $r.record @(Get-LsProcs)
      $u = Get-LsDesktopUser
      $c.sameUser = $null
      if ($u.sid) { $c.sameUser = ($u.sid -ceq $r.record.sid) }
      Out-Ls $c
      exit 0
    }
    if ($Mode -eq 'putback') { Out-Ls (Invoke-LsPutBack $r.record @{ now = [datetime]::UtcNow }); exit 0 }
    $reading = $null
    try { $reading = ConvertTo-LsReading (ConvertFrom-Json -InputObject ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PlanB64)))) } catch { $reading = $null }
    if ($null -eq $reading) { Out-Ls ([ordered]@{ ok = $false; error = 'plan' }); exit 0 }
    $r.record.readings.after = $reading
    Save-LsRecord $r.record
    Out-Ls ([ordered]@{ ok = $true; id = $r.record.id })
    exit 0
  }
  Out-Ls ([ordered]@{ ok = $false; error = 'mode' })
  exit 0
} catch {
  # No detail: a Windows error message can hold a path with an account name in it.
  Out-Ls ([ordered]@{ ok = $false; error = 'failed' })
  exit 0
}
