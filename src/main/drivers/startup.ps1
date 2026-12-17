# TM Toolset - Start-up drivers check (Windows PowerShell 5.1). Reads only.
#
# Runs on the PC whose Windows is running (the customer's own PC, from the
# stick). Lists the drivers that load when Windows starts, asks Windows'
# own signature check about each file, reads Windows' blocked-driver log for
# the last 14 days, and works out what each driver that needs a look belongs
# to. It gives advice only: nothing is switched off, and nothing is changed.
#
# What it never does: write to the registry or to any file, run a native
# tool, or report that signature enforcement is "on" (it cannot prove that).
# "Fails Windows' signature check" is Windows' user-mode trust check, not the
# kernel's loading decision, so nothing here is called safe or good.
#
# Output conventions (ps-runner): one JSON object on stdout; progress on stderr
# as "@@STEP@@<id>" (list, sign <n> <m>, events, devices). Main turns the ids
# into words; no name from the PC is ever written to stderr.
#
# Every read of the system is one thin wrapper (Test-IsAdmin,
# Get-SafeBootOption, Get-BootupState, Get-StartOptions, Get-ServiceRows,
# Get-SignatureStatuses, Read-CiEvents, Get-DeviceRows, Get-ClassFilterRows,
# Get-FileProducts) so the logic can be tested against stubs. Anything that
# can hang (a failing disk, a stuck WMI provider) runs time-limited in its own
# runspace; results read before a time limit are kept.
param()
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

$script:GivenUp = $false
$script:LimitList = 10000
$script:LimitSign = 75000
$script:LimitEvents = 20000
$script:LimitDevices = 30000
$script:LimitBootup = 10000
$script:Days = 14
$script:MaxEvents = 300
$script:MaxItems = 40
$script:CiIds = @(3001, 3004, 3010, 3023, 3026, 3032, 3033, 3036, 3077, 3111, 3112)
$script:CiPolicy = @(3023, 3033, 3077, 3111)
$script:CiRevoked = @(3032, 3036, 3112, 3026)
$script:CiUnsigned = @(3001, 3004, 3010)
# Device classes with a word on the card (main turns the key into the word).
$script:ClassKeys = @('display', 'media', 'net', 'bluetooth', 'usb', 'image', 'camera', 'keyboard', 'mouse', 'hidclass', 'biometric', 'printer', 'scsiadapter', 'hdc', 'system')

# ---------------------------------------------------------------------------
# Output helpers
# ---------------------------------------------------------------------------

function Write-Step {
  param([string]$Id)
  try { [Console]::Error.WriteLine('@@STEP@@' + $Id) } catch { }
}

function Write-JsonOut {
  param($Obj)
  $j = $Obj | ConvertTo-Json -Depth 8 -Compress
  $j = [regex]::Replace($j, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [Console]::Out.WriteLine($j)
}

# Runs Script (text) in a separate runspace of this process with ArgList, and
# waits at most TimeoutMs. True when it finished in time (it may still have
# thrown: only what the script filled in says whether a read worked). One that
# runs over is asked to stop and left behind; it ends with the process.
# (Copied from bootrepair.ps1: the app has no shared PowerShell module.)
function Invoke-TimeLimited {
  param([string]$Script, [object[]]$ArgList, [int]$TimeoutMs)
  $ps = $null; $rs = $null
  try {
    $rs = [runspacefactory]::CreateRunspace()
    $rs.Open()
    $ps = [powershell]::Create()
    $ps.Runspace = $rs
    [void]$ps.AddScript($Script)
    foreach ($a in @($ArgList)) { [void]$ps.AddArgument($a) }
    $h = $ps.BeginInvoke()
    if ($h.AsyncWaitHandle.WaitOne([math]::Max(1, $TimeoutMs))) {
      try { [void]$ps.EndInvoke($h) } catch { }
      try { $ps.Dispose(); $rs.Dispose() } catch { }
      return $true
    }
    try { [void]$ps.BeginStop($null, $null) } catch { }
    return $false
  } catch {
    try { if ($ps) { $ps.Dispose() }; if ($rs) { $rs.Dispose() } } catch { }
    return $false
  }
}

# Printable ASCII only, spaces collapsed, at most Max characters. Accented
# letters lose their accents first (Peripherique, not P riph rique); control
# and direction marks, and anything else outside ASCII, are dropped.
function Get-PlainText {
  param($s, [int]$Max)
  if ($null -eq $s) { return '' }
  $t = '' + $s
  try { $t = [regex]::Replace($t.Normalize([Text.NormalizationForm]::FormD), '\p{Mn}', '') } catch { }
  # Latin-1 letters by hand too, for when Normalize cannot decompose them.
  $map = 'AAAAAAACEEEEIIIIDNOOOOO OUUUUYPsaaaaaaaceeeeiiiidnooooo ouuuuypy'
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $t.ToCharArray()) { $c = [int]$ch; if ($c -ge 0xC0 -and $c -le 0xFF) { [void]$sb.Append($map[$c - 0xC0]) } else { [void]$sb.Append($ch) } }
  $t = $sb.ToString()
  $t = [regex]::Replace($t, '[\x00-\x1F\x7F]', ' ')
  $t = (($t -replace '[^\x20-\x7E]', '') -replace '\s+', ' ').Trim()
  if ($Max -gt 0 -and $t.Length -gt $Max) { $t = $t.Substring(0, $Max).TrimEnd() }
  return $t
}

# A file name that may be shown on the page, or '' (the count still stands).
function Get-DriverFileName {
  param([string]$Path)
  $n = ('' + $Path).Trim().TrimEnd('\')
  if ($n.Contains('\')) { $n = ($n -split '\\')[-1] }
  if ($n -match '^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$' -and $n -notmatch '\.\.') { return $n }
  return ''
}

# ---------------------------------------------------------------------------
# Reads of this PC (thin wrappers; the tests replace them)
# ---------------------------------------------------------------------------

function Test-IsAdmin {
  try {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return [bool]$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

# Control\SafeBoot\Option exists only while Windows runs in Safe Mode.
# Returns @{ state = ok | absent | error; value }.
function Get-SafeBootOption {
  try {
    $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\SafeBoot\Option')
    if ($null -eq $k) { return @{ state = 'absent'; value = 0 } }
    try {
      $v = $k.GetValue('OptionValue')
      if ($null -eq $v) { return @{ state = 'error'; value = 0 } }
      return @{ state = 'ok'; value = [int]$v }
    } finally { $k.Close() }
  } catch { return @{ state = 'error'; value = 0 } }
}

# Win32_ComputerSystem.BootupState ("Normal boot", "Fail-safe boot", "Fail-safe
# with network boot"), or '' when it could not be read in time.
function Get-BootupState {
  $o = [hashtable]::Synchronized(@{ v = $null })
  $s = 'param($Out) $ErrorActionPreference = ''Stop''; $ProgressPreference = ''SilentlyContinue''; $Out.v = '''' + (Get-CimInstance -ClassName Win32_ComputerSystem).BootupState'
  if (-not (Invoke-TimeLimited $s @($o) $script:LimitBootup)) { $script:GivenUp = $true; return '' }
  if ($null -eq $o.v) { return '' }
  return ('' + $o.v)
}

# Control\SystemStartOptions (the start options of this start). @{ state; value }.
function Get-StartOptions {
  try {
    $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control')
    if ($null -eq $k) { return @{ state = 'error'; value = '' } }
    try {
      $v = $k.GetValue('SystemStartOptions')
      if ($null -eq $v) { return @{ state = 'error'; value = '' } }
      return @{ state = 'ok'; value = ('' + $v) }
    } finally { $k.Close() }
  } catch { return @{ state = 'error'; value = '' } }
}

# Every first-level key under Services: name, Start, Type, ImagePath (not
# expanded), Group, Owners. @{ state = ok | timeout | error; rows }.
function Get-ServiceRows {
  param([int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ rows = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList)); done = $false })
  $s = @'
  param($Out)
  $ErrorActionPreference = 'Stop'
  $root = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services')
  if ($null -eq $root) { return }
  try {
    foreach ($n in $root.GetSubKeyNames()) {
      $k = $null
      try {
        $k = $root.OpenSubKey($n)
        if ($null -eq $k) { continue }
        $dn = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
        $own = $k.GetValue('Owners', $null, $dn)
        [void]$Out.rows.Add(@{ name = $n; start = $k.GetValue('Start'); type = $k.GetValue('Type'); image = $k.GetValue('ImagePath', $null, $dn); group = $k.GetValue('Group'); owners = @($own | Where-Object { $_ }) })
      } catch { } finally { if ($k) { $k.Close() } }
    }
    $Out.done = $true
  } finally { $root.Close() }
'@
  if (-not (Invoke-TimeLimited $s @($o) $TimeoutMs)) { $script:GivenUp = $true; return @{ state = 'timeout'; rows = @($o.rows) } }
  if (-not $o.done) { return @{ state = 'error'; rows = @() } }
  return @{ state = 'ok'; rows = @($o.rows) }
}

# Windows' signature check for each file, all in one time-limited runspace.
# Returns @{ state = ok | timeout | error; results = @{ path = @{ status; signer } } }.
# status: Missing (not there, or empty), Error (the check threw), or the
# Get-AuthenticodeSignature status (Valid, NotSigned, HashMismatch, NotTrusted ...).
# Files not reached before the time limit have no entry.
function Get-SignatureStatuses {
  param([string[]]$Paths, [int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ results = [hashtable]::Synchronized(@{}); done = $false })
  $s = @'
  param($Paths, $Out)
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $total = @($Paths).Count; $i = 0
  foreach ($p in @($Paths)) {
    $i++
    if (($i % 5) -eq 1 -or $i -eq $total) { try { [Console]::Error.WriteLine('@@STEP@@sign ' + $i + ' ' + $total) } catch { } }
    $r = @{ status = ''; signer = '' }
    try {
      $fi = New-Object IO.FileInfo($p)
      if (-not $fi.Exists) {
        # Exists is also false when the read failed; only "not found" is Missing.
        $r.status = 'Error'
        try { $at = [IO.File]::GetAttributes($p); if (($at -band [IO.FileAttributes]::Directory) -ne 0) { $r.status = 'Missing' } }
        catch [IO.FileNotFoundException] { $r.status = 'Missing' }
        catch [IO.DirectoryNotFoundException] { $r.status = 'Missing' }
        catch { $r.status = 'Error' }
      }
      elseif ($fi.Length -le 0) { $r.status = 'Missing' }
      else {
        $sig = Get-AuthenticodeSignature -LiteralPath $p
        $r.status = '' + $sig.Status
        if ($sig.SignerCertificate) { $r.signer = '' + $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) }
      }
    } catch { $r.status = 'Error' }
    $Out.results[$p] = $r
  }
  $Out.done = $true
'@
  $ok = Invoke-TimeLimited $s @(@($Paths), $o) $TimeoutMs
  if (-not $ok) { $script:GivenUp = $true; return @{ state = 'timeout'; results = $o.results } }
  if (-not $o.done) { return @{ state = 'error'; results = $o.results } }
  return @{ state = 'ok'; results = $o.results }
}

# The live Code Integrity log, newest first, blocked-driver IDs only, the last
# Days days. @{ state = ok | partial | missing | error | timeout; records =
# @(@{ id; provider; time (UTC ISO); data = @(EventData values) }) }.
function Read-CiEvents {
  param([int]$Days, [int]$Max, [int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ state = ''; records = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList)) })
  $s = @'
  param($Days, $Max, $Ids, $Out)
  $rd = $null
  try {
    $xp = '*[System[(' + ((@($Ids) | ForEach-Object { 'EventID=' + $_ }) -join ' or ') + ') and TimeCreated[timediff(@SystemTime) <= ' + ([int64]$Days * 86400000) + ']]]'
    $q = New-Object System.Diagnostics.Eventing.Reader.EventLogQuery('Microsoft-Windows-CodeIntegrity/Operational', [System.Diagnostics.Eventing.Reader.PathType]::LogName, $xp)
    $q.ReverseDirection = $true
    $rd = New-Object System.Diagnostics.Eventing.Reader.EventLogReader($q)
    for ($i = 0; $i -lt $Max; $i++) {
      $e = $rd.ReadEvent()
      if (-not $e) { break }
      try {
        $d = @()
        foreach ($pp in @($e.Properties)) { $v = '' + $pp.Value; if ($v.Length -gt 400) { $v = $v.Substring(0, 400) }; $d += $v }
        $tm = ''
        if ($e.TimeCreated) { $tm = $e.TimeCreated.ToUniversalTime().ToString('s', [Globalization.CultureInfo]::InvariantCulture) + 'Z' }
        [void]$Out.records.Add(@{ id = [int]$e.Id; provider = ('' + $e.ProviderName); time = $tm; data = $d })
      } finally { $e.Dispose() }
    }
    $Out.state = 'ok'
  } catch [System.Diagnostics.Eventing.Reader.EventLogNotFoundException] {
    $Out.state = 'missing'
  } catch {
    if ($Out.records.Count -gt 0) { $Out.state = 'partial' } else { $Out.state = 'error' }
  } finally { if ($rd) { try { $rd.Dispose() } catch { } } }
'@
  $ok = Invoke-TimeLimited $s @($Days, $Max, $script:CiIds, $o) $TimeoutMs
  if (-not $ok) { $script:GivenUp = $true; return @{ state = 'timeout'; records = @($o.records) } }
  if (-not $o.state) { return @{ state = 'error'; records = @() } }
  return @{ state = $o.state; records = @($o.records) }
}

# Device rows from Enum\<bus>\<device>\<instance> whose Service is one of Names,
# or whose UpperFilters / LowerFilters name one of them, and which of them are
# present now (Get-PnpDevice -PresentOnly, as scan.ps1 does).
# @{ state = ok | timeout | error; rows = @(@{ service; cls; friendly; desc; upper; lower; present }) }.
function Get-DeviceRows {
  param([string[]]$Names, [int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ rows = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList)); done = $false })
  $s = @'
  param($Names, $Out)
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $want = @{}
  foreach ($n in @($Names)) { $want[('' + $n).ToLowerInvariant()] = $true }
  $present = @{}
  try { foreach ($d in @(Get-PnpDevice -PresentOnly -ErrorAction Stop)) { $present[('' + $d.InstanceId).ToUpperInvariant()] = $true } } catch { }
  $root = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Enum')
  if ($null -eq $root) { return }
  try {
    foreach ($bus in $root.GetSubKeyNames()) {
      $kb = $null
      try {
        $kb = $root.OpenSubKey($bus); if ($null -eq $kb) { continue }
        foreach ($dev in $kb.GetSubKeyNames()) {
          $kd = $null
          try {
            $kd = $kb.OpenSubKey($dev); if ($null -eq $kd) { continue }
            foreach ($inst in $kd.GetSubKeyNames()) {
              $ki = $null
              try {
                $ki = $kd.OpenSubKey($inst); if ($null -eq $ki) { continue }
                $svc = '' + $ki.GetValue('Service')
                $up = @($ki.GetValue('UpperFilters') | Where-Object { $_ }); $lo = @($ki.GetValue('LowerFilters') | Where-Object { $_ })
                $hit = $want.ContainsKey($svc.ToLowerInvariant())
                foreach ($f in ($up + $lo)) { if ($want.ContainsKey(('' + $f).ToLowerInvariant())) { $hit = $true } }
                if ($hit) {
                  $id = ($bus + '\' + $dev + '\' + $inst).ToUpperInvariant()
                  [void]$Out.rows.Add(@{ service = $svc; cls = ('' + $ki.GetValue('Class')); friendly = ('' + $ki.GetValue('FriendlyName')); desc = ('' + $ki.GetValue('DeviceDesc')); upper = $up; lower = $lo; present = $present.ContainsKey($id) })
                }
              } catch { } finally { if ($ki) { $ki.Close() } }
            }
          } catch { } finally { if ($kd) { $kd.Close() } }
        }
      } catch { } finally { if ($kb) { $kb.Close() } }
    }
    $Out.done = $true
  } finally { $root.Close() }
'@
  if (-not (Invoke-TimeLimited $s @(@($Names), $o) $TimeoutMs)) { $script:GivenUp = $true; return @{ state = 'timeout'; rows = @($o.rows) } }
  if (-not $o.done) { return @{ state = 'error'; rows = @() } }
  return @{ state = 'ok'; rows = @($o.rows) }
}

# Control\Class\{GUID}: the class's own name and its UpperFilters / LowerFilters.
# @{ state = ok | timeout | error; rows = @(@{ cls; upper; lower }) }.
function Get-ClassFilterRows {
  param([int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ rows = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList)); done = $false })
  $s = @'
  param($Out)
  $ErrorActionPreference = 'Stop'
  $root = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\Class')
  if ($null -eq $root) { return }
  try {
    foreach ($g in $root.GetSubKeyNames()) {
      if ($g -notmatch '^\{[0-9A-Fa-f-]{36}\}$') { continue }
      $k = $null
      try {
        $k = $root.OpenSubKey($g); if ($null -eq $k) { continue }
        $up = @($k.GetValue('UpperFilters') | Where-Object { $_ }); $lo = @($k.GetValue('LowerFilters') | Where-Object { $_ })
        if ($up.Count -or $lo.Count) { [void]$Out.rows.Add(@{ cls = ('' + $k.GetValue('Class')); upper = $up; lower = $lo }) }
      } catch { } finally { if ($k) { $k.Close() } }
    }
    $Out.done = $true
  } finally { $root.Close() }
'@
  if (-not (Invoke-TimeLimited $s @($o) $TimeoutMs)) { $script:GivenUp = $true; return @{ state = 'timeout'; rows = @($o.rows) } }
  if (-not $o.done) { return @{ state = 'error'; rows = @() } }
  return @{ state = 'ok'; rows = @($o.rows) }
}

# Version-info ProductName and CompanyName of each file.
# @{ state = ok | timeout | error; info = @{ path = @{ product; company } } }.
function Get-FileProducts {
  param([string[]]$Paths, [int]$TimeoutMs)
  $o = [hashtable]::Synchronized(@{ info = [hashtable]::Synchronized(@{}); done = $false })
  $s = @'
  param($Paths, $Out)
  foreach ($p in @($Paths)) {
    try { $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($p); $Out.info[$p] = @{ product = ('' + $v.ProductName); company = ('' + $v.CompanyName) } } catch { }
  }
  $Out.done = $true
'@
  if (-not (Invoke-TimeLimited $s @(@($Paths), $o) $TimeoutMs)) { $script:GivenUp = $true; return @{ state = 'timeout'; info = $o.info } }
  if (-not $o.done) { return @{ state = 'error'; info = @{} } }
  return @{ state = 'ok'; info = $o.info }
}

# ---------------------------------------------------------------------------
# Pure logic (tested directly)
# ---------------------------------------------------------------------------

# A. What kind of start this is. Safe: @{ state; value } from Get-SafeBootOption;
# Bootup: Win32_ComputerSystem.BootupState text ('' = not read); Opts: @{ state; value }.
# Safe Mode wins whichever source says so (advice is then withheld). Never "on".
function Get-SessionKind {
  param($Safe, [string]$Bootup, $Opts)
  $b = ('' + $Bootup).Trim()
  $safeMode = 'unknown'
  if ($Safe -and $Safe.state -eq 'ok' -and [int]$Safe.value -eq 1) { $safeMode = 'minimal' }
  elseif ($Safe -and $Safe.state -eq 'ok' -and [int]$Safe.value -eq 2) { $safeMode = 'network' }
  elseif ($b -match '^(?i)Fail-safe with network') { $safeMode = 'network' }
  elseif ($b -match '^(?i)Fail-safe') { $safeMode = 'minimal' }
  elseif ($Safe -and $Safe.state -eq 'ok') { $safeMode = 'unknown' }
  elseif ($Safe -and $Safe.state -eq 'absent') { $safeMode = 'none' }
  elseif ($b -match '^(?i)Normal boot$') { $safeMode = 'none' }
  $enf = 'unknown'
  if ($Opts -and $Opts.state -eq 'ok') {
    $u = ('' + $Opts.value).ToUpperInvariant()
    if ($u.Contains('DISABLE_INTEGRITY_CHECKS') -or $u.Contains('NOINTEGRITYCHECKS')) { $enf = 'off' }
    elseif ($u.Contains('TESTSIGNING')) { $enf = 'testsign' }
    else { $enf = 'not-detected' }
  }
  return [ordered]@{ safeMode = $safeMode; enforcement = $enf }
}

# A driver's ImagePath (registry data, never executed) as a full path on this
# PC, or '' when it is in a form that is not allowed. Root is %SystemRoot%.
function Resolve-LiveImagePath {
  param([string]$ImagePath, [string]$Name, [string]$Root)
  $r = ('' + $Root).TrimEnd('\')
  if ($r -notmatch '^[A-Za-z]:\\[A-Za-z0-9 ._\-\\()]+$') { return '' }
  $ip = ('' + $ImagePath).Trim().Trim('"').Trim()
  $full = ''
  if (-not $ip) {
    if (('' + $Name) -notmatch '^[A-Za-z0-9._ -]{1,64}$') { return '' }
    $full = $r + '\System32\drivers\' + $Name + '.sys'
  } elseif ($ip -match '^(?i)\\SystemRoot\\(.+)$') { $full = $r + '\' + $Matches[1] }
  elseif ($ip -match '^(?i)%SystemRoot%\\(.+)$') { $full = $r + '\' + $Matches[1] }
  elseif ($ip -match '^(?i)System32\\(.+)$') { $full = $r + '\System32\' + $Matches[1] }
  elseif ($ip -match '^\\\?\?\\([A-Za-z]:\\.+)$') { $full = $Matches[1] }
  elseif ($ip -match '^([A-Za-z]:\\.+)$') { $full = $Matches[1] }
  else { return '' }
  if ($full.Contains('..') -or $full.Contains('\\') -or $full.Contains('\.\') -or $full.EndsWith('\')) { return '' }
  if ($full -match '[^A-Za-z0-9 ._\-\\:()]') { return '' }
  if ($full.LastIndexOf(':') -ne 1) { return '' }
  if ([IO.Path]::DirectorySeparatorChar -eq '\') {
    try { $full = [IO.Path]::GetFullPath($full) } catch { return '' }
  }
  if ($full -notmatch '^[A-Za-z]:\\') { return '' }
  return $full
}

# B. The start-up drivers: Type kernel or file system driver, Start boot,
# system or automatic. Returns @(@{ name; path; owners; file }) sorted by name.
function Get-StartupServiceList {
  param($Rows, [string]$Root)
  $out = @()
  foreach ($s in @($Rows | Where-Object { $_ } | Sort-Object { '' + $_.name })) {
    if ($null -eq $s.type -or $null -eq $s.start) { continue }
    $ty = 0; $st = -1
    try { $ty = [int64]$s.type; $st = [int64]$s.start } catch { continue }
    if (($ty -band 3) -eq 0 -or ($ty -band 0xF0) -ne 0) { continue }
    if ($st -lt 0 -or $st -gt 2) { continue }
    $p = Resolve-LiveImagePath ('' + $s.image) ('' + $s.name) $Root
    $file = ''
    if ($p) { $file = Get-DriverFileName $p }
    elseif (('' + $s.image).Trim()) { $file = Get-DriverFileName ((('' + $s.image).Trim().Trim('"')) -replace '/', '\') }
    else { $file = Get-DriverFileName (('' + $s.name) + '.sys') }
    $out += @{ name = ('' + $s.name); path = $p; owners = @($s.owners | Where-Object { $_ }); file = $file }
  }
  return @($out)
}

# C. One Get-AuthenticodeSignature status as the item's state and reason.
function Get-SignState {
  param([string]$Status)
  switch ($Status) {
    'Valid' { return @{ state = 'pass'; reason = '' } }
    'NotSigned' { return @{ state = 'fails'; reason = 'unsigned' } }
    'HashMismatch' { return @{ state = 'fails'; reason = 'changed' } }
    'Missing' { return @{ state = 'missing'; reason = '' } }
    'Error' { return @{ state = 'unread'; reason = '' } }
    '' { return @{ state = 'unread'; reason = '' } }
  }
  return @{ state = 'fails'; reason = 'untrusted' }
}

# D. The path in a Code Integrity event, as a path without its drive or volume
# (\Windows\System32\drivers\x.sys), or '' when it is not a .sys path.
function Get-CiTail {
  param([string]$Path)
  $p = ('' + $Path).Trim()
  if ($p -notmatch '(?i)\.sys$') { return '' }
  if ($p -match '^(?i)\\Device\\HarddiskVolume\d+(\\.+)$') { return $Matches[1].ToLowerInvariant() }
  if ($p -match '^\\\?\?\\[A-Za-z]:(\\.+)$') { return $Matches[1].ToLowerInvariant() }
  if ($p -match '^[A-Za-z]:(\\.+)$') { return $Matches[1].ToLowerInvariant() }
  return ''
}

# D. Which drivers Windows blocked in the window. Records from Read-CiEvents;
# Drivers from Get-StartupServiceList; Now (UTC DateTime). Returns name ->
# @{ when (UTC ISO); reason; id }. Only a match on the whole path (without its
# drive) counts: a file of the same name in another folder is not blamed.
function Get-BlockedMatches {
  param($Records, $Drivers, [datetime]$Now, [int]$Days)
  $byTail = @{}
  foreach ($d in @($Drivers)) {
    if (-not $d.path) { continue }
    $t = ($d.path.Substring(2)).ToLowerInvariant()
    $byTail[$t] = $d.name
  }
  $from = $Now.AddDays(-$Days)
  $out = @{}
  foreach ($r in @($Records | Where-Object { $_ })) {
    $id = 0
    try { $id = [int]$r.id } catch { continue }
    if ($script:CiIds -notcontains $id) { continue }
    if ($r.provider -and ('' + $r.provider) -ne 'Microsoft-Windows-CodeIntegrity') { continue }
    $tm = $null
    try { $tm = [datetime]::ParseExact(('' + $r.time), "yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal) } catch { continue }
    if ($tm -lt $from -or $tm -gt $Now.AddDays(1)) { continue }
    $file = ''
    foreach ($v in @($r.data)) { if (('' + $v) -match '(?i)\.sys$' -and ('' + $v).Contains('\')) { $file = '' + $v; break } }
    $tail = Get-CiTail $file
    if (-not $tail -or -not $byTail.ContainsKey($tail)) { continue }
    $name = $byTail[$tail]
    $reason = 'unsigned'
    if ($script:CiPolicy -contains $id) { $reason = 'policy' } elseif ($script:CiRevoked -contains $id) { $reason = 'revoked' }
    $iso = $tm.ToString('s', [Globalization.CultureInfo]::InvariantCulture) + 'Z'
    if (-not $out.ContainsKey($name) -or $iso -gt $out[$name].when) { $out[$name] = @{ when = $iso; reason = $reason; id = $id; any3004 = ($id -eq 3004) } }
    elseif ($id -eq 3004) { $out[$name].any3004 = $true }
  }
  return $out
}

# The text after the last ';' of a DeviceDesc ("@oem12.inf,%desc%;Example HD Audio").
function Get-DeviceWords {
  param([string]$Text)
  $t = '' + $Text
  $i = $t.LastIndexOf(';')
  if ($i -ge 0) { $t = $t.Substring($i + 1) }
  return (Get-PlainText $t 60)
}

# E. What one driver belongs to. Name: service name; DevState: state of the
# device read; DevRows / ClassRows from the wrappers. Returns @{ used; device; cls; present }.
function Get-DriverUse {
  param([string]$Name, [string]$DevState, $DevRows, $ClassRows)
  if ($DevState -ne 'ok') { return @{ used = 'unknown'; device = ''; cls = ''; present = $false } }
  $n = $Name.ToLowerInvariant()
  $main = @(@($DevRows) | Where-Object { $_ -and ('' + $_.service).ToLowerInvariant() -eq $n })
  if ($main.Count) {
    $pick = @($main | Where-Object { $_.present })
    $d = $main[0]; if ($pick.Count) { $d = $pick[0] }
    $words = Get-DeviceWords ('' + $d.friendly)
    if (-not $words) { $words = Get-DeviceWords ('' + $d.desc) }
    $c = ('' + $d.cls).ToLowerInvariant()
    if ($script:ClassKeys -notcontains $c) { $c = '' }
    return @{ used = 'device'; device = $words; cls = $c; present = [bool]$d.present }
  }
  foreach ($row in (@($DevRows) + @($ClassRows))) {
    if (-not $row) { continue }
    foreach ($f in (@($row.upper) + @($row.lower))) { if (('' + $f).ToLowerInvariant() -eq $n) { return @{ used = 'filter'; device = ''; cls = ''; present = $false } } }
  }
  return @{ used = 'none'; device = ''; cls = ''; present = $false }
}

# Is this file part of Windows? Signed by "Microsoft Windows ...", or (no
# Owners, in System32\drivers, company Microsoft Corporation).
function Test-WindowsDriver {
  param([string]$Signer, $Owners, [string]$Path, [string]$Company, [string]$Root)
  if (('' + $Signer).StartsWith('Microsoft Windows', [StringComparison]::Ordinal)) { return $true }
  if (@($Owners | Where-Object { $_ }).Count) { return $false }
  $dir = ('' + $Root).TrimEnd('\') + '\System32\drivers\'
  if (-not ('' + $Path).StartsWith($dir, [StringComparison]::OrdinalIgnoreCase)) { return $false }
  return (('' + $Company).Trim() -eq 'Microsoft Corporation')
}

# 3.4. Each advice needs positive evidence; none in Safe Mode or an unknown start.
function Get-StartupAdvice {
  param($Item, [string]$SafeMode)
  if ($SafeMode -ne 'none') { return 'none' }
  $s = '' + $Item.state
  if ($s -ne 'fails' -and $s -ne 'blocked' -and $s -ne 'missing') { return 'none' }
  if ($Item.windows) { return 'windows' }
  if (($s -eq 'fails' -or $s -eq 'blocked') -and $Item.used -eq 'device' -and $Item.present) { return 'reinstall' }
  if (@('filter', 'none', 'unknown') -contains ('' + $Item.used) -and ('' + $Item.belongsTo)) { return 'program' }
  return 'none'
}

# ---------------------------------------------------------------------------
# The check
# ---------------------------------------------------------------------------

function Invoke-StartupCheck {
  param([datetime]$Now)
  $t0 = [Diagnostics.Stopwatch]::StartNew()
  if (-not (Test-IsAdmin)) { return [ordered]@{ ok = $false; code = 'not-admin' } }
  $root = ('' + $env:SystemRoot).TrimEnd('\')
  if ($root -notmatch '^[A-Za-z]:\\') { return [ordered]@{ ok = $false; code = 'script-error' } }

  # A. The kind of start.
  $session = Get-SessionKind (Get-SafeBootOption) (Get-BootupState) (Get-StartOptions)

  # B. The start-up drivers.
  Write-Step 'list'
  $svc = Get-ServiceRows $script:LimitList
  if ($svc.state -ne 'ok') { return [ordered]@{ ok = $false; code = 'timeout' } }
  $drivers = @(Get-StartupServiceList $svc.rows $root)
  if ($drivers.Count -eq 0) { return [ordered]@{ ok = $false; code = 'no-drivers' } }
  $limited = @()

  # C. Signatures, one runspace for all.
  $paths = @($drivers | Where-Object { $_.path } | ForEach-Object { $_.path } | Select-Object -Unique)
  Write-Step ('sign 0 ' + $paths.Count)
  $sig = @{ state = 'ok'; results = @{} }
  if ($paths.Count) { $sig = Get-SignatureStatuses $paths $script:LimitSign }
  if ($sig.state -eq 'timeout') { $limited += 'sign' }
  $items = @{}
  $notSigned = 0; $read = 0
  foreach ($d in $drivers) {
    $it = [ordered]@{ name = $d.name; file = $d.file; path = $d.path; state = 'unread'; reason = ''; when = ''; signer = ''; any3004 = $false }
    if ($d.path -and $sig.results -and $sig.results.ContainsKey($d.path)) {
      $sr = $sig.results[$d.path]
      $ss = Get-SignState ('' + $sr.status)
      $it.state = $ss.state; $it.reason = $ss.reason; $it.signer = Get-PlainText $sr.signer 80
      if ($ss.state -eq 'pass' -or $ss.state -eq 'fails') { $read++ }
      if ($ss.reason -eq 'unsigned') { $notSigned++ }
    }
    $items[$d.name] = $it
  }
  # Sanity guard: a mass of "no signature" means Windows' signature records are
  # not answering on this start, not that every driver is unsigned.
  $limit = [math]::Max(8, [math]::Ceiling($read * 0.3))
  if ($notSigned -gt $limit) { return [ordered]@{ ok = $false; code = 'catalog-unavailable' } }

  # D. The blocked-driver log (live, last 14 days). Each step has its own time
  # limit, so a signature read that hung does not stop this one.
  Write-Step 'events'
  $ci = Read-CiEvents $script:Days $script:MaxEvents $script:LimitEvents
  if ($ci.state -eq 'timeout') { $limited += 'events' }
  # A log that could not be read (or only in part) cannot back "none were blocked".
  $eventsUnread = @('partial', 'missing', 'error') -contains $ci.state
  $blocked = Get-BlockedMatches $ci.records $drivers $Now $script:Days
  foreach ($n in @($blocked.Keys)) {
    $it = $items[$n]
    if (-not $it -or $it.state -eq 'missing') { continue }
    $it.state = 'blocked'; $it.reason = $blocked[$n].reason; $it.when = $blocked[$n].when; $it.any3004 = [bool]$blocked[$n].any3004
  }

  # E. What each driver that needs a look belongs to (30 s for all of it).
  $look = @($drivers | Where-Object { @('fails', 'blocked', 'missing') -contains $items[$_.name].state })
  $devState = 'ok'; $devRows = @(); $clsRows = @(); $prod = @{}
  if ($look.Count) {
    Write-Step 'devices'
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $dv = Get-DeviceRows @($look | ForEach-Object { $_.name }) $script:LimitDevices
    $devState = $dv.state; $devRows = @($dv.rows)
    if ($devState -eq 'ok') {
      $left = [int]([math]::Max(1000, $script:LimitDevices - $sw.ElapsedMilliseconds))
      $cr = Get-ClassFilterRows $left
      if ($cr.state -ne 'ok') { $devState = $cr.state } else { $clsRows = @($cr.rows) }
    }
    $files = @($look | Where-Object { $_.path -and $items[$_.name].state -ne 'missing' } | ForEach-Object { $_.path })
    if ($files.Count) {
      $left = [int]([math]::Max(1000, $script:LimitDevices - $sw.ElapsedMilliseconds))
      $fp = Get-FileProducts $files $left
      $prod = $fp.info
      if ($fp.state -eq 'timeout' -and $devState -eq 'ok') { $devState = 'products' }
    }
    if ($devState -ne 'ok') { $limited += 'devices' }
  }

  # The answer: counts, and the drivers that need a look (40 at most).
  $order = @{ fails = 0; blocked = 1; missing = 2; unread = 3 }
  $out = @()
  $n = @{ fails = 0; blocked = 0; missing = 0; unread = 0; pass = 0 }
  $diskHint = $false
  foreach ($d in $drivers) {
    $it = $items[$d.name]
    $n[$it.state]++
    if ($it.state -eq 'pass') { continue }
    if ($it.reason -eq 'changed' -or $it.any3004) { $diskHint = $true }
    $use = @{ used = 'unknown'; device = ''; cls = ''; present = $false }
    $company = ''; $product = ''
    if ($it.state -ne 'unread') {
      $ds = $devState; if ($ds -eq 'products') { $ds = 'ok' }
      $use = Get-DriverUse $d.name $ds $devRows $clsRows
      if ($d.path -and $prod -and $prod.ContainsKey($d.path)) { $company = Get-PlainText $prod[$d.path].company 60; $product = Get-PlainText $prod[$d.path].product 60 }
    }
    $belongs = ''
    if ($use.used -eq 'device') { $belongs = $use.device }
    if (-not $belongs -and $it.state -ne 'unread') { if ($product) { $belongs = $product } else { $belongs = $company } }
    $win = $false
    if ($it.state -ne 'unread') { $win = Test-WindowsDriver $it.signer $d.owners $d.path $company $root }
    $row = [ordered]@{ file = $d.file; state = $it.state; reason = $it.reason; when = $it.when; belongsTo = $belongs; cls = $use.cls; used = $use.used; present = [bool]$use.present; windows = [bool]$win; advice = 'none' }
    $row.advice = Get-StartupAdvice $row $session.safeMode
    $out += , @($order[$it.state], $d.name, $row)
  }
  $sorted = @($out | Sort-Object @{ Expression = { $_[0] } }, @{ Expression = { $_[1] } } | Select-Object -First $script:MaxItems | ForEach-Object { $_[2] })
  return [ordered]@{
    ok = $true; session = $session
    checked = $drivers.Count; failing = $n.fails; blocked = $n.blocked; missing = $n.missing; unread = $n.unread; passed = $n.pass
    limited = @($limited | Select-Object -Unique); items = @($sorted); diskHint = $diskHint; eventsUnread = [bool]$eventsUnread; ms = [int64]$t0.ElapsedMilliseconds
  }
}

# A read that was given up on can still be stuck on its own thread, and
# PowerShell waits for that thread before the process ends. So once the answer
# is out, end the process here.
function Stop-IfReadLeftBehind {
  if (-not $script:GivenUp) { return }
  try { [Console]::Out.Flush(); [Console]::Error.Flush() } catch { }
  [Environment]::Exit(0)
}

function Invoke-Main {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $r = $null
  try { $r = Invoke-StartupCheck ([datetime]::UtcNow) }
  catch { $r = [ordered]@{ ok = $false; code = 'script-error' } }
  Write-JsonOut $r
  Stop-IfReadLeftBehind
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-Main }
