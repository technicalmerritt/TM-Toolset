# TM Toolset - Scam recovery: a FAKE Windows for act.ps1.
# TEST CODE, never shipped and never run by the app.
#
# Every native seam of act.ps1 (the Get-Tm*/Set-Tm*/... functions near its
# top) has a fake here, named Stub-<seam>. harness.ps1 points an alias with
# the seam's own name at each fake: an alias wins over a function of the same
# name, so act.ps1 calls the fake while its own body stays as written.
#
# The fake PC is one JSON-shaped object in $global:Fake (see fake-pc.js):
#   reg       { "<HIVE>\<key path>": { "<value name>": { kind, data } } }
#             kinds as RegistryValueKind names; DWord data unsigned, Binary
#             data upper-case hex, MultiString data a list
#   procs     [ { pid, name, path, startUtc } ]
#   services  { name: { state, pid } }          (the live part; config is in reg)
#   adapters  { alias: enabled }
#   msi       [ product codes Windows Installer knows ]
#   msiExit   exit code msiexec gives (default 0)
#   programs  { "<uninstaller path, lower case>": { exitCode, removes: [reg key], timedOut } }
#   sigs      { "<path, lower case>": { status, subject, isOsBinary } }
#   files     { "<path, lower case>": { path, dir, reparse, unreadable, size,
#               created, modified, b64 | sha256, sddl, zone, lnk: {target, arguments} } }
#   drives    { "C:": { fixed } }
#   mp        { path: [], process: [], extension: [], ip: [] }
#   tasks     { "<task path>": { enabled, commands: [] } }
#   firewall  { ruleId: { enabled, program } }
#   users     { sid: { name, enabled } }
#   admins    [ sids ]
#   currentSid, isAdmin, wow64, now
#
# Faults ($global:FakeFaults): 'seam' makes every call of that seam throw;
# 'seam@N' makes only its Nth call throw. Mutating seams: reg-write,
# reg-delete, proc-stop, svc-stop, sc, adapter-set, program, move, write-new,
# sddl-set, file-delete, write-bytes, mp-remove, mp-add, task-set, fw-set,
# user-set, netsh. Others: admins-fail, mp-tamper (removing an exclusion does
# nothing, as Tamper Protection would), sig-fail.
#
# Every call that changes something is appended to $global:FakeLog.

function Test-Fault { param([string]$name) return (@($global:FakeFaults) -contains $name) }
function Step-Fault { param([string]$seam, [string]$message)
  if (-not $global:FakeCounts.ContainsKey($seam)) { $global:FakeCounts[$seam] = 0 }
  $global:FakeCounts[$seam]++
  $n = $global:FakeCounts[$seam]
  if ((Test-Fault $seam) -or (Test-Fault ($seam + '@' + $n))) {
    if (-not $message) { $message = 'Access is denied.' }
    throw (New-Object System.UnauthorizedAccessException $message)
  }
}
function Add-Log { param([string]$what) [void]$global:FakeLog.Add($what) }
function New-Map { return [ordered]@{} }
function New-List { return ,(New-Object System.Collections.ArrayList) }

# ---------- Registry ----------
function Find-FakeKey { param([string]$full)
  foreach ($k in @($global:Fake['reg'].Keys)) { if ($k -ieq $full) { return $k } }
  return $null
}
function Find-FakeValueName { param($map, [string]$name)
  foreach ($n in @($map.Keys)) { if ($n -ieq $name) { return $n } }
  return $null
}
function ConvertTo-FakeData { param([string]$kind, $data)
  switch ($kind) {
    'DWord' { $n = [long]$data; if ($n -gt 2147483647) { $n = $n - 4294967296 }; return [int]$n }
    'QWord' { return [long]$data }
    'MultiString' { return ,([string[]]@($data | ForEach-Object { [string]$_ })) }
    'Binary' {
      $h = [string]$data
      $b = New-Object byte[] ($h.Length / 2)
      for ($i = 0; $i -lt $b.Length; $i++) { $b[$i] = [Convert]::ToByte($h.Substring($i * 2, 2), 16) }
      return ,$b
    }
    default { return [string]$data }
  }
}
function ConvertFrom-FakeData { param([string]$kind, $data)
  switch ($kind) {
    'DWord' { $n = [long][int]$data; if ($n -lt 0) { $n = $n + 4294967296 }; return $n }
    'QWord' { return [long]$data }
    'MultiString' { $l = New-Object System.Collections.ArrayList; foreach ($x in @($data)) { [void]$l.Add([string]$x) }; return ,$l }
    'Binary' { return [BitConverter]::ToString([byte[]]$data).Replace('-', '') }
    default { return [string]$data }
  }
}
function Stub-Read-TmRegValue { param([string]$hive, [string]$sub, [string]$name)
  $k = Find-FakeKey ($hive + '\' + $sub)
  if (-not $k) { return @{ keyExists = $false; present = $false; kind = $null; data = $null } }
  $map = $global:Fake['reg'][$k]
  $n = Find-FakeValueName $map $name
  if ($null -eq $n) { return @{ keyExists = $true; present = $false; kind = $null; data = $null } }
  $v = $map[$n]
  return @{ keyExists = $true; present = $true; kind = [string]$v['kind']; data = (ConvertTo-FakeData $v['kind'] $v['data']) }
}
function Stub-Test-TmRegKey { param([string]$hive, [string]$sub)
  $full = $hive + '\' + $sub
  if (Find-FakeKey $full) { return $true }
  foreach ($k in @($global:Fake['reg'].Keys)) { if ($k.StartsWith($full + '\', [StringComparison]::OrdinalIgnoreCase)) { return $true } }
  return $false
}
function Stub-Get-TmSubKeyNames { param([string]$hive, [string]$sub)
  $pre = $hive + '\'
  if ($sub) { $pre = $pre + $sub + '\' }
  $names = New-Object System.Collections.ArrayList
  foreach ($k in @($global:Fake['reg'].Keys)) {
    if ($k.StartsWith($pre, [StringComparison]::OrdinalIgnoreCase)) {
      $n = $k.Substring($pre.Length).Split('\')[0]
      if ($n -and -not ($names -contains $n)) { [void]$names.Add($n) }
    }
  }
  return @($names.ToArray())
}
function Stub-Write-TmRegValue { param([string]$hive, [string]$sub, [string]$name, [string]$kind, $data)
  Step-Fault 'reg-write'
  $full = $hive + '\' + $sub
  $k = Find-FakeKey $full
  if (-not $k) { $k = $full; $global:Fake['reg'][$k] = (New-Map) }
  $map = $global:Fake['reg'][$k]
  $n = Find-FakeValueName $map $name
  if ($null -eq $n) { $n = $name }
  $map[$n] = [ordered]@{ kind = $kind; data = (ConvertFrom-FakeData $kind $data) }
  Add-Log ('reg-write ' + $full + ' ' + $name + ' ' + $kind)
}
function Stub-Remove-TmRegValue { param([string]$hive, [string]$sub, [string]$name)
  Step-Fault 'reg-delete'
  $k = Find-FakeKey ($hive + '\' + $sub)
  if (-not $k) { return }
  $map = $global:Fake['reg'][$k]
  $n = Find-FakeValueName $map $name
  if ($null -ne $n) { $map.Remove($n); Add-Log ('reg-delete ' + $hive + '\' + $sub + ' ' + $name) }
}
function Remove-FakeKeyTree { param([string]$full)
  foreach ($k in @($global:Fake['reg'].Keys)) {
    if ($k -ieq $full -or $k.StartsWith($full + '\', [StringComparison]::OrdinalIgnoreCase)) { $global:Fake['reg'].Remove($k) }
  }
}

# ---------- Host ----------
function Stub-Test-TmIsAdmin { return [bool]$global:Fake['isAdmin'] }
function Stub-Get-TmCurrentSid { return [string]$global:Fake['currentSid'] }
function Stub-Test-TmWow64 { return [bool]$global:Fake['wow64'] }
function Stub-Get-TmNowUtc { return [DateTime]::Parse([string]$global:Fake['now'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AdjustToUniversal,AssumeUniversal') }

# ---------- Processes and services ----------
function Stub-Get-TmProcess { param([long]$id)
  foreach ($p in $global:Fake['procs']) {
    if ([long]$p['pid'] -eq $id) { return @{ pid = [long]$p['pid']; name = [string]$p['name']; path = $p['path']; startUtc = $p['startUtc'] } }
  }
  return $null
}
function Stub-Stop-TmProcess { param([long]$id)
  Step-Fault 'proc-stop'
  foreach ($p in @($global:Fake['procs'])) { if ([long]$p['pid'] -eq $id) { $global:Fake['procs'].Remove($p) } }
  Add-Log ('proc-stop ' + $id)
}
function Stub-Get-TmRunningPaths { return @($global:Fake['procs'] | ForEach-Object { $_['path'] } | Where-Object { $_ }) }
function Stub-Get-TmServiceLive { param([string]$name)
  foreach ($n in @($global:Fake['services'].Keys)) {
    if ($n -ieq $name) { $s = $global:Fake['services'][$n]; return @{ exists = $true; state = [string]$s['state']; pid = [long]$s['pid'] } }
  }
  return @{ exists = $false; state = $null; pid = $null }
}
function Stub-Stop-TmService { param([string]$name, [int]$waitSec)
  Step-Fault 'svc-stop'
  foreach ($n in @($global:Fake['services'].Keys)) {
    if ($n -ieq $name) {
      $s = $global:Fake['services'][$n]
      foreach ($p in @($global:Fake['procs'])) { if ([long]$p['pid'] -eq [long]$s['pid']) { $global:Fake['procs'].Remove($p) } }
      $s['state'] = 'stopped'; $s['pid'] = 0
    }
  }
  Add-Log ('svc-stop ' + $name)
}
# sc.exe config <name> start= <mode>
function Stub-Invoke-TmSc { param([string[]]$argv)
  Add-Log ('sc ' + ($argv -join ' '))
  try { Step-Fault 'sc' } catch { return 5 }
  if ($argv.Count -ne 4 -or $argv[0] -cne 'config' -or $argv[2] -cne 'start=') { return 87 }
  $sub = 'SYSTEM\CurrentControlSet\Services\' + $argv[1]
  if (-not (Stub-Test-TmRegKey 'HKLM' $sub)) { return 1060 }
  $start = @{ 'boot' = 0; 'system' = 1; 'auto' = 2; 'delayed-auto' = 2; 'demand' = 3; 'disabled' = 4 }[$argv[3]]
  if ($null -eq $start) { return 87 }
  $saved = $global:FakeFaults
  $global:FakeFaults = @()
  try {
    Stub-Write-TmRegValue 'HKLM' $sub 'Start' 'DWord' $start
    if ($argv[3] -eq 'delayed-auto') { Stub-Write-TmRegValue 'HKLM' $sub 'DelayedAutostart' 'DWord' 1 }
    elseif ($argv[3] -eq 'auto' -and (Stub-Read-TmRegValue 'HKLM' $sub 'DelayedAutostart').present) { Stub-Write-TmRegValue 'HKLM' $sub 'DelayedAutostart' 'DWord' 0 }
  } finally { $global:FakeFaults = $saved }
  return 0
}
# netsh interface portproxy delete|add <kind> listenport= listenaddress= [connectport= connectaddress=]
function Stub-Invoke-TmNetsh { param([string[]]$argv)
  Add-Log ('netsh ' + ($argv -join ' '))
  try { Step-Fault 'netsh' } catch { return 1 }
  if ($argv.Count -lt 6 -or $argv[0] -cne 'interface' -or $argv[1] -cne 'portproxy') { return 1 }
  $kv = @{}
  foreach ($a in $argv[4..($argv.Count - 1)]) { $i = $a.IndexOf('='); if ($i -lt 1) { return 1 }; $kv[$a.Substring(0, $i)] = $a.Substring($i + 1) }
  $sub = 'SYSTEM\CurrentControlSet\Services\PortProxy\' + $argv[3] + '\tcp'
  $name = $kv['listenaddress'] + '/' + $kv['listenport']
  $saved = $global:FakeFaults
  $global:FakeFaults = @()
  try {
    if ($argv[2] -ceq 'delete') {
      if (-not (Stub-Read-TmRegValue 'HKLM' $sub $name).present) { return 1 }
      Stub-Remove-TmRegValue 'HKLM' $sub $name
    } elseif ($argv[2] -ceq 'add') {
      Stub-Write-TmRegValue 'HKLM' $sub $name 'String' ($kv['connectaddress'] + '/' + $kv['connectport'])
    } else { return 1 }
  } finally { $global:FakeFaults = $saved }
  return 0
}

# ---------- Network adapters ----------
function Stub-Get-TmAdapter { param([string]$alias)
  foreach ($n in @($global:Fake['adapters'].Keys)) { if ($n -ceq $alias) { return @{ exists = $true; enabled = [bool]$global:Fake['adapters'][$n] } } }
  return @{ exists = $false; enabled = $null }
}
function Stub-Set-TmAdapterEnabled { param([string]$alias, [bool]$on)
  Step-Fault 'adapter-set'
  if (-not $global:Fake['adapters'].Contains($alias)) { throw 'tool-failed: the network adapter was not found' }
  $global:Fake['adapters'][$alias] = $on
  Add-Log ('adapter-set ' + $alias + ' ' + $on)
}

# ---------- Programs ----------
function Stub-Test-TmMsiProduct { param([string]$code) return (@($global:Fake['msi']) -contains $code) }
function Stub-Get-TmSignature { param([string]$path)
  if (Test-Fault 'sig-fail') { throw 'The signature could not be read.' }
  $s = $global:Fake['sigs'][$path.ToLowerInvariant()]
  if ($null -eq $s) { return @{ status = 'NotSigned'; subject = $null; isOsBinary = $false } }
  return @{ status = [string]$s['status']; subject = $s['subject']; isOsBinary = [bool]$s['isOsBinary'] }
}
function Stub-Invoke-TmProgram { param([string]$exe, $arguments, [int]$waitMs)
  $shown = $arguments
  if ($arguments -is [array]) { $shown = ($arguments | ForEach-Object { '[' + $_ + ']' }) -join ' ' }
  Add-Log ('program ' + $exe + ' ' + $shown)
  Step-Fault 'program' 'The program could not be started.'
  $key = $exe.ToLowerInvariant()
  if ($key -eq 'c:\windows\system32\msiexec.exe') {
    $code = @($arguments)[1]
    $exit = 0
    if ($global:Fake.Contains('msiExit')) { $exit = [int]$global:Fake['msiExit'] }
    if ($exit -eq 0 -or $exit -eq 3010) {
      foreach ($k in @($global:Fake['reg'].Keys)) { if ($k -match '\\Uninstall\\' -and $k.EndsWith('\' + $code, [StringComparison]::OrdinalIgnoreCase)) { Remove-FakeKeyTree $k } }
      $global:Fake['msi'].Remove($code)
    }
    return @{ timedOut = $false; exitCode = $exit }
  }
  $p = $global:Fake['programs'][$key]
  if ($null -eq $p) { throw (New-Object System.ComponentModel.Win32Exception 2) }
  if ($p['timedOut']) { return @{ timedOut = $true; exitCode = $null } }
  foreach ($k in @($p['removes'])) { Remove-FakeKeyTree $k }
  return @{ timedOut = $false; exitCode = [int]$p['exitCode'] }
}

# ---------- Files ----------
function Get-FakeFile { param([string]$p) return $global:Fake['files'][$p.ToLowerInvariant()] }
function Test-FakeImplicitDir { param([string]$p)
  $pre = $p.TrimEnd('\').ToLowerInvariant() + '\'
  foreach ($k in @($global:Fake['files'].Keys)) { if ($k.StartsWith($pre)) { return $true } }
  return $false
}
function Get-FakeBytes { param($f)
  if ($f['b64']) { return ,([Convert]::FromBase64String([string]$f['b64'])) }
  return ,(New-Object byte[] 0)
}
function Set-FakeBytes { param($f, [byte[]]$bytes)
  $f['b64'] = [Convert]::ToBase64String($bytes)
  $f['size'] = [long]$bytes.Length
  $h = [Security.Cryptography.SHA256]::Create()
  $f['sha256'] = [BitConverter]::ToString($h.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
}
function Stub-Get-TmFileInfo { param([string]$p)
  $f = Get-FakeFile $p
  if ($null -eq $f) {
    if (Test-FakeImplicitDir $p) { return @{ exists = $true; unreadable = $false; isDir = $true; isReparse = $false; sizeBytes = $null; createdUtc = $null; modifiedUtc = $null } }
    return @{ exists = $false; unreadable = $false }
  }
  if ($f['unreadable']) { return @{ exists = $false; unreadable = $true } }
  $dir = [bool]$f['dir']
  $size = $null
  if (-not $dir) { $size = [long]$f['size'] }
  return @{ exists = $true; unreadable = $false; isDir = $dir; isReparse = [bool]$f['reparse']; sizeBytes = $size; createdUtc = $f['created']; modifiedUtc = $f['modified'] }
}
function Stub-Get-TmDriveFixed { param([string]$drive)
  $d = $global:Fake['drives'][$drive.ToUpperInvariant()]
  return ($null -ne $d -and [bool]$d['fixed'])
}
function Stub-Get-TmFixedDrives { return @($global:Fake['drives'].Keys | Where-Object { [bool]$global:Fake['drives'][$_]['fixed'] }) }
function Stub-Get-TmSha256 { param([string]$path)
  $f = Get-FakeFile $path
  if ($null -eq $f) { throw (New-Object System.IO.FileNotFoundException 'not found') }
  return [string]$f['sha256']
}
function Stub-Get-TmSddl { param([string]$path) $f = Get-FakeFile $path; if ($null -eq $f) { throw 'not found' }; return [string]$f['sddl'] }
# Only the access part (from "D:" to the end, or to "S:") is replaced.
function Stub-Set-TmSddl { param([string]$path, [string]$sddl)
  Step-Fault 'sddl-set'
  $f = Get-FakeFile $path
  if ($null -eq $f) { throw 'not found' }
  $m = [regex]::Match($sddl, 'D:.*?(?=S:|$)')
  if (-not $m.Success) { throw 'no access part' }
  $old = [string]$f['sddl']
  $o = [regex]::Match($old, 'D:.*?(?=S:|$)')
  if ($o.Success) { $f['sddl'] = $old.Substring(0, $o.Index) + $m.Value + $old.Substring($o.Index + $o.Length) } else { $f['sddl'] = $old + $m.Value }
  Add-Log ('sddl-set ' + $path)
}
function Stub-Get-TmZoneText { param([string]$path) $f = Get-FakeFile $path; if ($null -eq $f) { return $null }; return $f['zone'] }
function Stub-New-TmLockedFolder { param([string]$path)
  $key = $path.ToLowerInvariant()
  if ($null -eq $global:Fake['files'][$key]) {
    $global:Fake['files'][$key] = [ordered]@{ path = $path; dir = $true; reparse = $false; sddl = 'O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)' }
  }
  Add-Log ('new-locked-folder ' + $path)
}
function Stub-Test-TmLockedFolder { param([string]$path)
  $f = Get-FakeFile $path
  if ($null -eq $f) { return $false }
  return ([string]$f['sddl']).EndsWith('D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
}
function Stub-Move-TmFile { param([string]$from, [string]$to)
  Step-Fault 'move' 'The process cannot access the file because it is being used by another process.'
  $f = Get-FakeFile $from
  if ($null -eq $f -or $f['dir']) { throw (New-Object System.IO.FileNotFoundException 'not found') }
  if ($null -ne (Get-FakeFile $to)) { throw (New-Object System.IO.IOException 'Cannot create a file when that file already exists.') }
  $global:Fake['files'].Remove($from.ToLowerInvariant())
  $f['path'] = $to
  $global:Fake['files'][$to.ToLowerInvariant()] = $f
  Add-Log ('move ' + $from + ' -> ' + $to)
}
function Stub-Write-TmNewTextFile { param([string]$path, [string]$text)
  Step-Fault 'write-new'
  if ($null -ne (Get-FakeFile $path)) { throw (New-Object System.IO.IOException 'The file exists.') }
  $f = [ordered]@{ path = $path; dir = $false; reparse = $false; created = $global:Fake['now']; modified = $global:Fake['now']; sddl = 'O:BAD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)' }
  Set-FakeBytes $f ([Text.Encoding]::UTF8.GetBytes($text))
  $global:Fake['files'][$path.ToLowerInvariant()] = $f
  Add-Log ('write-new ' + $path)
}
function Stub-Read-TmTextFile { param([string]$path)
  $f = Get-FakeFile $path
  if ($null -eq $f) { throw (New-Object System.IO.FileNotFoundException 'not found') }
  return [Text.Encoding]::UTF8.GetString((Get-FakeBytes $f))
}
function Stub-Remove-TmFile { param([string]$path)
  Step-Fault 'file-delete'
  $f = Get-FakeFile $path
  if ($null -ne $f -and $f['dir']) { throw 'Remove-TmFile was given a folder' }
  $global:Fake['files'].Remove($path.ToLowerInvariant())
  Add-Log ('file-delete ' + $path)
}
function Stub-Read-TmFileBytes { param([string]$path)
  $f = Get-FakeFile $path
  if ($null -eq $f -or $f['unreadable']) { throw (New-Object System.UnauthorizedAccessException 'Access is denied.') }
  return ,(Get-FakeBytes $f)
}
function Stub-Write-TmFileBytes { param([string]$path, [byte[]]$bytes)
  Step-Fault 'write-bytes'
  $f = Get-FakeFile $path
  if ($null -eq $f) { throw 'not found' }
  Set-FakeBytes $f $bytes
  $f['modified'] = $global:Fake['now']
  Add-Log ('write-bytes ' + $path)
}
function Stub-Get-TmChildDirs { param([string]$path)
  $pre = $path.TrimEnd('\').ToLowerInvariant() + '\'
  $names = New-Object System.Collections.ArrayList
  foreach ($k in @($global:Fake['files'].Keys)) {
    if ($k.StartsWith($pre)) {
      $rest = $k.Substring($pre.Length)
      $i = $rest.IndexOf('\')
      $n = $null
      if ($i -gt 0) { $n = $rest.Substring(0, $i) } elseif ($global:Fake['files'][$k]['dir']) { $n = $rest }
      if ($n) {
        $orig = ([string]$global:Fake['files'][$k]['path']).Substring($pre.Length).Split('\')[0]
        if (-not ($names -contains $orig)) { [void]$names.Add($orig) }
      }
    }
  }
  return @($names.ToArray())
}
function Stub-Get-TmShortcutTarget { param([string]$path)
  $f = Get-FakeFile $path
  if ($null -eq $f -or $null -eq $f['lnk']) { return $null }
  return @{ target = [string]$f['lnk']['target']; arguments = [string]$f['lnk']['arguments'] }
}

# ---------- Defender ----------
function Stub-Get-TmMpList { param([string]$kind) return @($global:Fake['mp'][$kind] | ForEach-Object { [string]$_ }) }
function Stub-Remove-TmMpExclusion { param([string]$kind, [string]$value)
  Step-Fault 'mp-remove'
  Add-Log ('mp-remove ' + $kind)
  if (Test-Fault 'mp-tamper') { return }
  $l = $global:Fake['mp'][$kind]
  foreach ($x in @($l)) { if ($x -eq $value) { $l.Remove($x) } }
}
function Stub-Add-TmMpExclusion { param([string]$kind, [string]$value)
  Step-Fault 'mp-add'
  Add-Log ('mp-add ' + $kind)
  [void]$global:Fake['mp'][$kind].Add($value)
}

# ---------- Scheduled tasks ----------
function Find-FakeTask { param([string]$p) foreach ($n in @($global:Fake['tasks'].Keys)) { if ($n -ieq $p) { return $n } }; return $null }
function Stub-Get-TmTaskInfo { param([string]$taskPath)
  $n = Find-FakeTask $taskPath
  if (-not $n) { return @{ exists = $false; enabled = $null; commands = @() } }
  $t = $global:Fake['tasks'][$n]
  return @{ exists = $true; enabled = [bool]$t['enabled']; commands = @($t['commands'] | ForEach-Object { [string]$_ }) }
}
function Stub-Set-TmTaskEnabled { param([string]$taskPath, [bool]$on)
  Step-Fault 'task-set'
  $n = Find-FakeTask $taskPath
  if (-not $n) { throw 'The system cannot find the file specified.' }
  $global:Fake['tasks'][$n]['enabled'] = $on
  Add-Log ('task-set ' + $taskPath + ' ' + $on)
}

# ---------- Firewall ----------
function Stub-Get-TmFirewallRule { param([string]$ruleId)
  if (-not $global:Fake['firewall'].Contains($ruleId)) { return @{ exists = $false; enabled = $null; program = $null } }
  $r = $global:Fake['firewall'][$ruleId]
  return @{ exists = $true; enabled = [bool]$r['enabled']; program = $r['program'] }
}
function Stub-Set-TmFirewallRuleEnabled { param([string]$ruleId, [bool]$on)
  Step-Fault 'fw-set'
  $global:Fake['firewall'][$ruleId]['enabled'] = $on
  Add-Log ('fw-set ' + $ruleId + ' ' + $on)
}

# ---------- Accounts ----------
function Stub-Get-TmLocalUser { param([string]$sid)
  if (-not $global:Fake['users'].Contains($sid)) { return @{ exists = $false; name = $null; enabled = $null } }
  $u = $global:Fake['users'][$sid]
  return @{ exists = $true; name = [string]$u['name']; enabled = [bool]$u['enabled'] }
}
function Stub-Set-TmLocalUserEnabled { param([string]$sid, [bool]$on)
  Step-Fault 'user-set'
  $global:Fake['users'][$sid]['enabled'] = $on
  Add-Log ('user-set ' + $sid + ' ' + $on)
}
function Stub-Get-TmAdminMemberSids {
  if (Test-Fault 'admins-fail') { throw 'Failed to compare two elements in the array.' }
  return @($global:Fake['admins'] | ForEach-Object { [string]$_ })
}

# Waiting: counted, never slept, so a run that waits a minute on Windows takes no time here.
function Stub-Start-Sleep { param([int]$Seconds, [int]$Milliseconds) $global:FakeCounts['sleep'] = 1 + [int]$global:FakeCounts['sleep'] }
Set-Alias -Name 'Start-Sleep' -Value 'Stub-Start-Sleep' -Scope Global -Force

$TmSeams = @(
  'Read-TmRegValue', 'Test-TmRegKey', 'Get-TmSubKeyNames', 'Write-TmRegValue', 'Remove-TmRegValue',
  'Test-TmIsAdmin', 'Get-TmCurrentSid', 'Test-TmWow64', 'Get-TmNowUtc',
  'Get-TmProcess', 'Stop-TmProcess', 'Get-TmRunningPaths', 'Get-TmServiceLive', 'Stop-TmService', 'Invoke-TmSc', 'Invoke-TmNetsh',
  'Get-TmAdapter', 'Set-TmAdapterEnabled', 'Test-TmMsiProduct', 'Get-TmSignature', 'Invoke-TmProgram',
  'Get-TmFileInfo', 'Get-TmDriveFixed', 'Get-TmFixedDrives', 'Get-TmSha256', 'Get-TmSddl', 'Set-TmSddl', 'Get-TmZoneText',
  'New-TmLockedFolder', 'Test-TmLockedFolder', 'Move-TmFile', 'Write-TmNewTextFile', 'Read-TmTextFile', 'Remove-TmFile',
  'Read-TmFileBytes', 'Write-TmFileBytes', 'Get-TmChildDirs', 'Get-TmShortcutTarget',
  'Get-TmMpList', 'Remove-TmMpExclusion', 'Add-TmMpExclusion', 'Get-TmTaskInfo', 'Set-TmTaskEnabled',
  'Get-TmFirewallRule', 'Set-TmFirewallRuleEnabled', 'Get-TmLocalUser', 'Set-TmLocalUserEnabled', 'Get-TmAdminMemberSids'
)
foreach ($s in $TmSeams) { Set-Alias -Name $s -Value ('Stub-' + $s) -Scope Global -Force }
