# Test stand-ins for the Windows-only parts of lowspec.ps1: a made-up registry,
# a made-up undo-record folder, and a log of every write in the order it happened.
# Dot-source AFTER lowspec.ps1 -LoadOnly. ASCII only.

$global:FakeReg = @{}        # "HKLM|sub\key" (lower case) -> @{ name (lower) -> @{ name; val } }
# Keys, as Windows keeps them: a key exists once it has been made (writing a
# value makes every missing key on the way down), and it goes on existing after
# its last value is deleted, until something deletes the key itself.
$global:FakeKeys = @{}       # "HKLM|sub\key" (lower case) -> $true
$global:FakeNames = @{}      # the same key -> the last part of its name, as it was written
$global:FakeLog = New-Object System.Collections.ArrayList
$global:FakeRefuse = @{}     # "root|sub|name" (lower) -> 'throw' | 'ignore'
$global:FakeAllow = @{}      # "root|sub|name" (lower) -> how many more writes Windows takes before it refuses
$global:FakeSrThrows = $false
$global:FakeLinks = @{}      # folder -> @(@{ name; target })
$global:FakeSrOn = $true
$global:FakeRpFails = $false
$global:FakeDir = $env:TM_LS_TEST_DIR

function FakeKey([string]$Root, [string]$Sub) { return ($Root + '|' + $Sub).ToLowerInvariant() }
function Fake-AddKey([string]$Root, [string]$Sub) {
  $parts = @($Sub -split '\\')
  for ($i = 1; $i -le $parts.Count; $i++) {
    $k = FakeKey $Root (($parts[0..($i - 1)]) -join '\')
    $global:FakeKeys[$k] = $true
    $global:FakeNames[$k] = $parts[$i - 1]
  }
}
function Fake-Put([string]$Root, [string]$Sub, [string]$Name, $Val) {
  $k = FakeKey $Root $Sub
  Fake-AddKey $Root $Sub
  if (-not $global:FakeReg.ContainsKey($k)) { $global:FakeReg[$k] = @{} }
  $global:FakeReg[$k][$Name.ToLowerInvariant()] = @{ name = $Name; val = $Val }
}
function Fake-MakeKey([string]$Root, [string]$Sub) {
  $k = FakeKey $Root $Sub
  Fake-AddKey $Root $Sub
  if (-not $global:FakeReg.ContainsKey($k)) { $global:FakeReg[$k] = @{} }
}
# Every key there is, one per line, sorted (for "is the PC exactly as it was, keys and all?").
function Fake-KeyList { return ((@($global:FakeKeys.Keys | Sort-Object)) -join [char]10) }

function Reg-Get([string]$Root, [string]$Sub, [string]$Name) {
  $k = FakeKey $Root $Sub
  if (-not $global:FakeReg.ContainsKey($k)) { return @{ t = 'none' } }
  $e = $global:FakeReg[$k][$Name.ToLowerInvariant()]
  if ($null -eq $e) { return @{ t = 'none' } }
  # As on Windows: text with %NAMES% in it (t = 'esz' here) is not a kind Reg-Get hands back.
  if ($e.val.t -eq 'esz') { return @{ t = 'other' } }
  $c = @{}
  foreach ($x in $e.val.Keys) { $c[$x] = $e.val[$x] }
  return $c
}
function Reg-GetText([string]$Root, [string]$Sub, [string]$Name) {
  $k = FakeKey $Root $Sub
  if (-not $global:FakeReg.ContainsKey($k)) { return $null }
  $e = $global:FakeReg[$k][$Name.ToLowerInvariant()]
  if ($null -eq $e) { return $null }
  if ($e.val.t -eq 'sz' -or $e.val.t -eq 'esz') { return [string]$e.val.d }
  return $null
}
function Reg-Set([string]$Root, [string]$Sub, [string]$Name, $Val) {
  $rk = (FakeKey $Root $Sub) + '|' + $Name.ToLowerInvariant()
  $r = $global:FakeRefuse[$rk]
  [void]$global:FakeLog.Add('set ' + $Root + '\' + $Sub + ' :: ' + $Name)
  if ($global:FakeAllow.ContainsKey($rk)) { if ($global:FakeAllow[$rk] -le 0) { throw 'Access is denied.' }; $global:FakeAllow[$rk] = $global:FakeAllow[$rk] - 1 }
  if ($r -eq 'throw') { throw 'Access is denied.' }
  if ($r -eq 'ignore') { return }
  $c = @{}
  foreach ($x in $Val.Keys) { $c[$x] = $Val[$x] }
  Fake-Put $Root $Sub $Name $c
}
function Reg-Del([string]$Root, [string]$Sub, [string]$Name) {
  [void]$global:FakeLog.Add('del ' + $Root + '\' + $Sub + ' :: ' + $Name)
  $k = FakeKey $Root $Sub
  if ($global:FakeReg.ContainsKey($k)) { $global:FakeReg[$k].Remove($Name.ToLowerInvariant()) }
}
function FakeHasKey([string]$k) { return $global:FakeKeys.ContainsKey($k) }
function Reg-KeyExists([string]$Root, [string]$Sub) { return (FakeHasKey (FakeKey $Root $Sub)) }
function Reg-List([string]$Root, [string]$Sub) {
  $k = FakeKey $Root $Sub
  if (-not (FakeHasKey $k)) { return $null }
  $values = @()
  if ($global:FakeReg.ContainsKey($k)) { $values = @($global:FakeReg[$k].Values | ForEach-Object { $_.name }) }
  $keys = @()
  foreach ($other in @($global:FakeKeys.Keys)) {
    if ($other.StartsWith($k + '\')) {
      $rest = $other.Substring($k.Length + 1)
      if ($rest -notmatch '\\') { $keys += $global:FakeNames[$other] }
    }
  }
  return @{ values = $values; keys = $keys }
}
function Reg-DelKeyIfEmpty([string]$Root, [string]$Sub) {
  $l = Reg-List $Root $Sub
  if ($null -eq $l) { return }
  if (@($l.values).Count -gt 0 -or @($l.keys).Count -gt 0) { return }
  [void]$global:FakeLog.Add('delkey ' + $Root + '\' + $Sub)
  $k = FakeKey $Root $Sub
  $global:FakeReg.Remove($k); $global:FakeKeys.Remove($k)
}
function Get-LsCommand([string]$Root, [string]$Sub, [string]$Name) {
  $v = Reg-Get $Root $Sub $Name
  if ($v.t -eq 'sz') { return $v.d }
  return ''
}
function Get-LsFolder { return $global:FakeDir }
$script:RealNewFolder = ${function:New-LsFolder}
function New-LsFolder { if (-not (Test-Path -LiteralPath $global:FakeDir)) { New-Item -ItemType Directory -Path $global:FakeDir -Force | Out-Null }; return $global:FakeDir }
# A new folder, locked from the moment it exists. $global:FakeBorn[<folder name>]
# says who turns out to own it instead (somebody else got there first).
$global:FakeBorn = @{}
function New-LsLockedFolder([string]$Path) {
  [void]$global:FakeLog.Add('make ' + (Split-Path -Leaf $Path))
  if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
  $leaf = Split-Path -Leaf $Path
  if ($global:FakeBorn.ContainsKey($leaf)) { $global:FakeSec[$Path] = $global:FakeBorn[$leaf] }
}
# Who owns what: every file and folder is an administrator's unless a test says otherwise.
#   $global:FakeSec[<full path, or just the file or folder name>] = @{ owner; link; rules }
$global:FakeSec = @{}
$global:FakeLinkPaths = @{}
function Get-LsSecurity([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { throw 'not found' }
  if ($global:FakeSec.ContainsKey($Path)) { return $global:FakeSec[$Path] }
  $leaf = Split-Path -Leaf $Path
  if ($global:FakeSec.ContainsKey($leaf)) { return $global:FakeSec[$leaf] }
  return @{ owner = 'S-1-5-32-544'; link = $false; rules = @(@{ sid = 'S-1-5-32-544'; allow = $true; rights = 2032127 }, @{ sid = 'S-1-5-18'; allow = $true; rights = 2032127 }, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 1179817 }) }
}
function Test-LsIsLink([string]$Path) { return [bool]$global:FakeLinkPaths[$Path] }
function Set-LsFolderLock([string]$Path) { [void]$global:FakeLog.Add('lock ' + (Split-Path -Leaf $Path)); $global:FakeSec.Remove($Path); $global:FakeSec.Remove((Split-Path -Leaf $Path)) }
function Set-LsFileOwner([string]$Path) { }
$script:RealSave = ${function:Save-LsRecord}
# Saves can be made to go wrong part way through:
#   $global:FakeSaveFailsFrom = n   every save from the nth on fails (a full drive)
#   $global:FakeFolderGoesAt = n    the whole record folder is removed just before the nth save
$global:FakeSaveN = 0
$global:FakeSaveFailsFrom = 0
$global:FakeFolderGoesAt = 0
function Save-LsRecord($Rec) {
  $global:FakeSaveN++
  [void]$global:FakeLog.Add('save ' + @($Rec.rows).Count)
  if ($global:FakeFolderGoesAt -gt 0 -and $global:FakeSaveN -eq $global:FakeFolderGoesAt) {
    if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force }
  }
  if ($global:FakeSaveFailsFrom -gt 0 -and $global:FakeSaveN -ge $global:FakeSaveFailsFrom) { throw 'There is not enough space on the disk.' }
  & $script:RealSave $Rec
}
function Get-LsFolderLinks([string]$Dir) { if ($global:FakeLinks.ContainsKey($Dir)) { return @($global:FakeLinks[$Dir]) }; return @() }
function Get-LsStartupFolder([string]$Place, [string]$Sid) { if ($Place -eq 'mfolder') { return 'M:\Startup' }; return 'U:\Startup' }
function Get-LsFileInfo([string]$Path) { return @{ company = ''; product = '' } }
function Get-LsSystemRestoreOn { return $global:FakeSrOn }
# The restore points on the made-up PC. Switching System Restore off deletes them all, as Windows does.
$global:FakePoints = @{ ok = $true; mine = 0; other = 0 }
$global:FakeSrSticks = $false   # Windows says "done" but System Restore stays on
function Get-LsRestorePoints { return @{ ok = [bool]$global:FakePoints.ok; mine = [int]$global:FakePoints.mine; other = [int]$global:FakePoints.other } }
function Set-LsSystemRestore([bool]$On) {
  [void]$global:FakeLog.Add('sr ' + $On)
  if ($global:FakeSrThrows) { throw 'System Restore could not be changed.' }
  if ($global:FakeSrSticks -and -not $On) { return }
  $global:FakeSrOn = $On
  if (-not $On) { $global:FakePoints.mine = 0; $global:FakePoints.other = 0 }
}
function New-LsRestorePoint { [void]$global:FakeLog.Add('rp'); if ($global:FakeRpFails) { throw 'no restore point' }; $global:FakePoints.mine = [int]$global:FakePoints.mine + 1 }
function Step($o) { }

# Keys every Windows has from the day it is installed.
function Fake-StandardKeys {
  Fake-AddKey 'HKLM' 'SOFTWARE\Policies\Microsoft'
  Fake-AddKey 'HKLM' 'SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'
  Fake-AddKey 'HKLM' 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'
}
Fake-StandardKeys
# An empty registry again (with the keys every Windows has).
function Fake-Reset { $global:FakeReg = @{}; $global:FakeKeys = @{}; $global:FakeNames = @{}; Fake-StandardKeys }
# Keys every person's own part of the registry has from their first sign-in.
function Fake-StandardUser([string]$Sid) {
  Fake-AddKey 'HKU' ($Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer')
  Fake-AddKey 'HKU' ($Sid + '\Control Panel\Desktop')
}
# The person signs out: Windows unloads everything of theirs. -> what to hand Fake-SignIn later.
function Fake-SignOut {
  $saved = @{ reg = @{}; keys = @() }
  foreach ($k in @($global:FakeReg.Keys)) { if ($k.StartsWith('hku|')) { $saved.reg[$k] = $global:FakeReg[$k]; $global:FakeReg.Remove($k) } }
  foreach ($k in @($global:FakeKeys.Keys)) { if ($k.StartsWith('hku|')) { $saved.keys += $k; $global:FakeKeys.Remove($k) } }
  return $saved
}
function Fake-SignIn($Saved) {
  foreach ($k in $Saved.reg.Keys) { $global:FakeReg[$k] = $Saved.reg[$k] }
  foreach ($k in $Saved.keys) { $global:FakeKeys[$k] = $true }
}

$global:Sid = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
$global:Off = '030000000000000000000000'
function Fake-Run([string]$Place, [string]$Name, [string]$Cmd) {
  $p = Find-LsPlace $Place
  $root = 'HKLM'; $pre = ''
  if ($p.scope -eq 'user') { $root = 'HKU'; $pre = $global:Sid + '\' }
  Fake-Put $root ($pre + $p.run) $Name @{ t = 'sz'; d = $Cmd }
}
function Fake-Dump {
  $o = [ordered]@{}
  foreach ($k in @($global:FakeReg.Keys | Sort-Object)) {
    $vals = [ordered]@{}
    foreach ($n in @($global:FakeReg[$k].Keys | Sort-Object)) { $vals[$global:FakeReg[$k][$n].name] = $global:FakeReg[$k][$n].val }
    $o[$k] = $vals
  }
  return $o
}
function Fake-Files {
  $o = [ordered]@{}
  if (Test-Path -LiteralPath $global:FakeDir) {
    foreach ($f in @(Get-ChildItem -LiteralPath $global:FakeDir -File | Sort-Object Name)) { $o[$f.Name] = [System.IO.File]::ReadAllText($f.FullName) }
  }
  return $o
}
function Out-Test($o) { '@@OUT@@' + (ConvertTo-Json -InputObject $o -Depth 12 -Compress) }
