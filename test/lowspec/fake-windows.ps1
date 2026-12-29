# Test stand-ins for the Windows-only parts of lowspec.ps1: a made-up registry,
# a made-up undo-record folder, and a log of every write in the order it happened.
# Dot-source AFTER lowspec.ps1 -LoadOnly. ASCII only.

$global:FakeReg = @{}        # "HKLM|sub\key" (lower case) -> @{ name (lower) -> @{ name; val } }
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
function Fake-Put([string]$Root, [string]$Sub, [string]$Name, $Val) {
  $k = FakeKey $Root $Sub
  if (-not $global:FakeReg.ContainsKey($k)) { $global:FakeReg[$k] = @{}; $global:FakeNames[$k] = ($Sub -split '\\')[-1] }
  $global:FakeReg[$k][$Name.ToLowerInvariant()] = @{ name = $Name; val = $Val }
}
function Fake-MakeKey([string]$Root, [string]$Sub) {
  $k = FakeKey $Root $Sub
  if (-not $global:FakeReg.ContainsKey($k)) { $global:FakeReg[$k] = @{}; $global:FakeNames[$k] = ($Sub -split '\\')[-1] }
}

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
function FakeHasKey([string]$k) {
  if ($global:FakeReg.ContainsKey($k)) { return $true }
  foreach ($other in @($global:FakeReg.Keys)) { if ($other.StartsWith($k + '\')) { return $true } }
  return $false
}
function Reg-KeyExists([string]$Root, [string]$Sub) { return (FakeHasKey (FakeKey $Root $Sub)) }
function Reg-List([string]$Root, [string]$Sub) {
  $k = FakeKey $Root $Sub
  if (-not (FakeHasKey $k)) { return $null }
  $values = @()
  if ($global:FakeReg.ContainsKey($k)) { $values = @($global:FakeReg[$k].Values | ForEach-Object { $_.name }) }
  $keys = @()
  foreach ($other in @($global:FakeReg.Keys)) {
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
  $global:FakeReg.Remove((FakeKey $Root $Sub))
}
function Get-LsCommand([string]$Root, [string]$Sub, [string]$Name) {
  $v = Reg-Get $Root $Sub $Name
  if ($v.t -eq 'sz') { return $v.d }
  return ''
}
function Get-LsFolder { return $global:FakeDir }
$script:RealNewFolder = ${function:New-LsFolder}
function New-LsFolder { if (-not (Test-Path -LiteralPath $global:FakeDir)) { New-Item -ItemType Directory -Path $global:FakeDir -Force | Out-Null }; return $global:FakeDir }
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
function Save-LsRecord($Rec) {
  [void]$global:FakeLog.Add('save ' + @($Rec.rows).Count)
  & $script:RealSave $Rec
}
function Get-LsFolderLinks([string]$Dir) { if ($global:FakeLinks.ContainsKey($Dir)) { return @($global:FakeLinks[$Dir]) }; return @() }
function Get-LsStartupFolder([string]$Place, [string]$Sid) { if ($Place -eq 'mfolder') { return 'M:\Startup' }; return 'U:\Startup' }
function Get-LsFileInfo([string]$Path) { return @{ company = ''; product = '' } }
function Get-LsSystemRestoreOn { return $global:FakeSrOn }
function Set-LsSystemRestore([bool]$On) { [void]$global:FakeLog.Add('sr ' + $On); if ($global:FakeSrThrows) { throw 'System Restore could not be changed.' }; $global:FakeSrOn = $On }
function New-LsRestorePoint { [void]$global:FakeLog.Add('rp'); if ($global:FakeRpFails) { throw 'no restore point' } }
function Step($o) { }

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
