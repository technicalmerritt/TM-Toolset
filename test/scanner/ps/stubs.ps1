# TM Toolset - Issue Scanner tests: a fake Windows for the collector.
# TEST CODE, never shipped and never run by the app.
#
# Loaded by harness.ps1 into the collector's own runspace AND into every
# second runspace the collector opens for a time-limited read. Both see the
# same $global:TmFake table, which a fixture fills in.
#
# A function with a cmdlet's name wins over the cmdlet, so the collector's
# calls land here. The collector's own small functions that touch Windows
# directly (the registry, folders, programs) are swapped by alias in
# harness.ps1; their fakes are at the end of this file.
#
# These fakes answer the way the author believes Windows answers. They are not
# Windows: a pass against them shows the collector's logic and JSON shape only.

# A CIM error as the collector reads it: an exception that carries the
# CIM error's name (AccessDenied, InvalidClass, NotSupported ...).
class TmFakeCimError : System.Exception {
  [string]$NativeErrorCode
  TmFakeCimError([string]$m, [string]$c) : base($m) { $this.NativeErrorCode = $c }
}

function New-FakeWindows {
  return @{
    Faults = @{}; CimFault = @{}; MySid = 'S-1-5-21-1111111111-2222222222-3333333333-1001'; Admin = $true
    Reg = @{}; RegDeny = (New-Object System.Collections.ArrayList)
    Cim = @{}; Disks = @(); Partitions = @(); Volumes = @(); Tasks = @()
    SecureBoot = $true; Tpm = @{ TpmPresent = $true }
    MpStatus = $null; MpPref = $null; Firewall = @(); BitLocker = $null
    Events = @(); HotFix = @(); Sizes = @{}; Dirs = @{}; Hosts = $null
    IpConfig = @(); IpAddresses = @(); NetProfiles = @(); Smb1 = $false; DnsOk = $true; Ping = @()
    ImageState = 'Healthy'; Native = @{}; Runspaces = 0; Calls = (New-Object System.Collections.ArrayList)
  }
}

# ---------- Faults ----------
# $TmFake.Faults[<command>] is one of: missing, denied, unsupported, hang,
# slow:<ms>, or any other word for a plain failure.
function Invoke-Fault { param([string]$Name)
  [void]$global:TmFake.Calls.Add($Name)
  $f = "$($global:TmFake.Faults[$Name])"
  if (-not $f) { return }
  if ($f -eq 'missing') { throw (New-Object System.Management.Automation.CommandNotFoundException ('The term ' + $Name + ' is not recognized (fake).')) }
  if ($f -eq 'denied') { throw (New-Object System.UnauthorizedAccessException 'Access is denied (fake).') }
  if ($f -eq 'unsupported') { throw (New-Object System.PlatformNotSupportedException 'Cmdlet not supported on this platform (fake).') }
  if ($f -eq 'hang') { Microsoft.PowerShell.Utility\Start-Sleep -Seconds 120; return }
  if ($f -like 'slow:*') { Microsoft.PowerShell.Utility\Start-Sleep -Milliseconds ([int]$f.Substring(5)); return }
  throw ('Fake failure of ' + $Name + '.')
}
function New-NotFound { param([string]$What)
  $ex = New-Object System.Exception ('No ' + $What + ' objects found (fake).')
  return (New-Object System.Management.Automation.ErrorRecord ($ex, 'CmdletizationQuery_NotFound', [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null))
}
function ConvertTo-FakeObject { param($Table)
  if ($null -eq $Table) { return $null }
  if ($Table -is [System.Collections.IDictionary]) { return (New-Object PSObject -Property $Table) }
  return $Table
}

# ---------- The fake registry ----------
function ConvertTo-FakeKey { param([string]$Path)
  $p = "$Path".Replace('/', '\')
  if ($p -like 'Registry::*') { $p = $p.Substring(10) }
  $p = $p.Trim('\')
  $i = $p.IndexOf('\')
  $head = $p; $rest = ''
  if ($i -ge 0) { $head = $p.Substring(0, $i); $rest = $p.Substring($i + 1).Trim('\') }
  switch ($head.TrimEnd(':').ToUpperInvariant()) {
    'HKLM' { $head = 'HKLM' } 'HKEY_LOCAL_MACHINE' { $head = 'HKLM' }
    'HKCU' { $head = 'HKU\' + $global:TmFake.MySid } 'HKEY_CURRENT_USER' { $head = 'HKU\' + $global:TmFake.MySid }
    'HKU' { $head = 'HKU' } 'HKEY_USERS' { $head = 'HKU' }
    'HKCR' { $head = 'HKCR' } 'HKEY_CLASSES_ROOT' { $head = 'HKCR' }
  }
  if ($rest) { return ($head + '\' + $rest) }
  return $head
}
function Add-FakeKey { param([string]$Path, [hashtable]$Values = @{})
  $full = ConvertTo-FakeKey $Path
  $parts = $full -split '\\'
  for ($i = 1; $i -le $parts.Count; $i++) {
    $p = ($parts[0..($i - 1)] -join '\')
    $k = $p.ToLowerInvariant()
    if (-not $global:TmFake.Reg.ContainsKey($k)) { $global:TmFake.Reg[$k] = @{ Path = $p; Values = @{} } }
  }
  $entry = $global:TmFake.Reg[$full.ToLowerInvariant()]
  foreach ($n in @($Values.Keys)) { $entry.Values[$n] = $Values[$n] }
}
function Remove-FakeKey { param([string]$Path)
  $k = (ConvertTo-FakeKey $Path).ToLowerInvariant()
  foreach ($x in @($global:TmFake.Reg.Keys)) { if ($x -eq $k -or $x.StartsWith($k + '\')) { $global:TmFake.Reg.Remove($x) } }
}
function Test-FakeDenied { param([string]$Key)
  foreach ($d in @($global:TmFake.RegDeny.ToArray())) { if ($Key -eq $d -or $Key.StartsWith($d + '\')) { throw (New-Object System.UnauthorizedAccessException 'Requested registry access is not allowed (fake).') } }
}
function Get-FakeRegValues { param([string]$Path)
  $k = (ConvertTo-FakeKey $Path).ToLowerInvariant()
  Test-FakeDenied $k
  if (-not $global:TmFake.Reg.ContainsKey($k)) { return $null }
  $h = @{}
  $v = $global:TmFake.Reg[$k].Values
  foreach ($n in @($v.Keys)) { $h[$n] = $v[$n] }
  return $h
}
function Get-FakeRegSubKeys { param([string]$Path)
  $k = (ConvertTo-FakeKey $Path).ToLowerInvariant()
  Test-FakeDenied $k
  $depth = ($k -split '\\').Count + 1
  foreach ($x in @($global:TmFake.Reg.Keys | Sort-Object)) {
    if ($x.StartsWith($k + '\') -and ($x -split '\\').Count -eq $depth) { ($global:TmFake.Reg[$x].Path -split '\\')[-1] }
  }
}
# Get-ItemProperty, for the one block of the collector that still uses it.
function Get-ItemProperty { [CmdletBinding()] param([Parameter(Position = 0)][string]$Path, [string]$Name)
  $h = $null
  try { $h = Get-FakeRegValues $Path } catch { return $null }
  if ($null -eq $h) { return $null }
  $o = New-Object PSObject
  foreach ($n in @($h.Keys)) {
    $shown = "$n"; if (-not $shown) { $shown = '(default)' }
    if ($Name -and $shown -ne $Name) { continue }
    $o | Add-Member -NotePropertyName $shown -NotePropertyValue $h[$n]
  }
  return $o
}

# ---------- CIM ----------
function Get-CimInstance { [CmdletBinding()] param([string]$ClassName, [string]$Namespace = 'root\cimv2', [string]$Filter, [string[]]$Property, [int]$OperationTimeoutSec)
  [void]$global:TmFake.Calls.Add('cim:' + $ClassName + ':' + $OperationTimeoutSec)
  $f = "$($global:TmFake.CimFault[$ClassName])"
  if ($f -like 'hang:*') { Microsoft.PowerShell.Utility\Start-Sleep -Milliseconds ([int]$f.Substring(5)); throw [TmFakeCimError]::new('The operation timed out (fake).', '') }
  if ($f) { throw [TmFakeCimError]::new(('Fake CIM error ' + $f), $f) }
  $key = ($Namespace.Replace('/', '\') + '|' + $ClassName).ToLowerInvariant()
  if (-not $global:TmFake.Cim.ContainsKey($key)) { throw [TmFakeCimError]::new('Invalid class (fake).', 'InvalidClass') }
  $rows = @($global:TmFake.Cim[$key] | ForEach-Object { ConvertTo-FakeObject $_ })
  if ($Filter -eq 'DriveType=3') { $rows = @($rows | Where-Object { $_.DriveType -eq 3 }) }
  elseif ($Filter -eq 'IsActive = true') { $rows = @($rows | Where-Object { $_.IsActive }) }
  elseif ($Filter -eq 'ConfigManagerErrorCode <> 0') { $rows = @($rows | Where-Object { $_.ConfigManagerErrorCode -ne 0 }) }
  elseif ($Filter -eq "Name='W32Time'") { $rows = @($rows | Where-Object { $_.Name -eq 'W32Time' }) }
  elseif ($Filter -like 'ApplicationID=*') { $rows = @($rows | Where-Object { $_.PartialProductKey }) }
  elseif ($Filter) { throw ('The fake CIM does not know the filter: ' + $Filter) }
  return $rows
}

# ---------- Storage ----------
function Get-PhysicalDisk { Invoke-Fault 'Get-PhysicalDisk'; foreach ($d in @($global:TmFake.Disks)) { ConvertTo-FakeObject $d } }
function Get-Partition { [CmdletBinding()] param($DriveLetter)
  Invoke-Fault 'Get-Partition'
  $rows = @($global:TmFake.Partitions | ForEach-Object { ConvertTo-FakeObject $_ })
  if ($PSBoundParameters.ContainsKey('DriveLetter')) {
    $hit = @($rows | Where-Object { "$($_.DriveLetter)" -eq "$DriveLetter" })
    if (-not $hit.Count) { throw (New-NotFound 'MSFT_Partition') }
    return $hit
  }
  return $rows
}
function Get-Volume { [CmdletBinding()] param() Invoke-Fault 'Get-Volume'; foreach ($v in @($global:TmFake.Volumes)) { ConvertTo-FakeObject $v } }
function Get-StorageReliabilityCounter { param([Parameter(ValueFromPipeline = $true)]$Disk)
  process {
    Invoke-Fault 'Get-StorageReliabilityCounter'
    $rel = $Disk.Rel
    if ($null -eq $rel) { return }
    if ("$rel" -eq 'fail') { throw 'Fake failure of the reliability counter.' }
    if ("$rel" -eq 'hang') { Microsoft.PowerShell.Utility\Start-Sleep -Seconds 120; return }
    ConvertTo-FakeObject $rel
  }
}
function Repair-Volume { [CmdletBinding()] param($DriveLetter, [switch]$Scan)
  Invoke-Fault 'Repair-Volume'
  if (-not $Scan) { throw 'The fake Repair-Volume only scans.' }
  [void]$global:TmFake.Calls.Add('scan:' + $DriveLetter)
  foreach ($v in @($global:TmFake.Volumes)) { if ("$($v.DriveLetter)" -eq "$DriveLetter") { return $v.Scan } }
}

# ---------- Tasks, Secure Boot, TPM, Defender, firewall, BitLocker ----------
function Get-ScheduledTask { [CmdletBinding()] param()
  Invoke-Fault 'Get-ScheduledTask'
  foreach ($t in @($global:TmFake.Tasks)) {
    New-Object PSObject -Property @{ TaskName = $t.TaskName; TaskPath = $t.TaskPath; State = $t.State; Actions = @($t.Actions | ForEach-Object { ConvertTo-FakeObject $_ }) }
  }
}
function Confirm-SecureBootUEFI { Invoke-Fault 'Confirm-SecureBootUEFI'; return $global:TmFake.SecureBoot }
function Get-Tpm { Invoke-Fault 'Get-Tpm'; return (ConvertTo-FakeObject $global:TmFake.Tpm) }
function Get-MpComputerStatus { Invoke-Fault 'Get-MpComputerStatus'; return (ConvertTo-FakeObject $global:TmFake.MpStatus) }
function Get-MpPreference { Invoke-Fault 'Get-MpPreference'; return (ConvertTo-FakeObject $global:TmFake.MpPref) }
function Get-NetFirewallProfile { [CmdletBinding()] param($PolicyStore)
  Invoke-Fault 'Get-NetFirewallProfile'
  if ("$PolicyStore" -ne 'ActiveStore') { throw 'The fake firewall is only asked for the active store.' }
  foreach ($p in @($global:TmFake.Firewall)) { ConvertTo-FakeObject $p }
}
function Get-BitLockerVolume { [CmdletBinding()] param($MountPoint) Invoke-Fault 'Get-BitLockerVolume'; return (ConvertTo-FakeObject $global:TmFake.BitLocker) }

# ---------- The event log ----------
function Get-WinEvent { [CmdletBinding()] param([hashtable]$FilterHashtable, [int]$MaxEvents)
  Invoke-Fault 'Get-WinEvent'
  [void]$global:TmFake.Calls.Add('events:max=' + $MaxEvents)
  $f = $FilterHashtable
  $hits = @()
  foreach ($e in @($global:TmFake.Events)) {
    if ($f.LogName -and $e.LogName -ne $f.LogName) { continue }
    if ($f.ContainsKey('Id') -and $e.Id -ne $f.Id) { continue }
    if ($f.ProviderName -and $e.ProviderName -ne $f.ProviderName) { continue }
    if ($f.ContainsKey('Level') -and (@($f.Level) -notcontains $e.Level)) { continue }
    if ($f.StartTime -and $e.TimeCreated -lt $f.StartTime) { continue }
    $hits += $e
  }
  if (-not $hits.Count) {
    Write-Error -Message 'No events were found that match the specified selection criteria (fake).' -ErrorId 'NoMatchingEventsFound' -Category ObjectNotFound
    return
  }
  foreach ($e in @($hits | Select-Object -First $MaxEvents)) {
    New-Object PSObject -Property @{ TimeCreated = $e.TimeCreated; Message = $e.Message; Id = $e.Id; Properties = @($e.Properties | ForEach-Object { New-Object PSObject -Property @{ Value = $_ } }) }
  }
}
function Get-HotFix { Invoke-Fault 'Get-HotFix'; foreach ($h in @($global:TmFake.HotFix)) { ConvertTo-FakeObject $h } }

# ---------- Folder sizes (the junk check, in the second runspace) ----------
function Test-Path { param([string]$LiteralPath, $PathType)
  return $global:TmFake.Sizes.ContainsKey((ConvertTo-FakePath $LiteralPath))
}
function Get-ChildItem { [CmdletBinding()] param([string]$LiteralPath, [switch]$Recurse, [switch]$File, [switch]$Force)
  Invoke-Fault 'Get-ChildItem'
  foreach ($n in @($global:TmFake.Sizes[(ConvertTo-FakePath $LiteralPath)])) { New-Object PSObject -Property @{ Length = [long]$n } }
}
function ConvertTo-FakePath { param([string]$Path) return ("$Path".Replace('/', '\').TrimEnd('\').ToLowerInvariant()) }

# ---------- Network ----------
function Get-NetIPConfiguration { Invoke-Fault 'Get-NetIPConfiguration'; foreach ($c in @($global:TmFake.IpConfig)) { $c } }
function Get-NetIPAddress { [CmdletBinding()] param($AddressFamily)
  Invoke-Fault 'Get-NetIPAddress'
  if (-not @($global:TmFake.IpAddresses).Count) { throw (New-NotFound 'MSFT_NetIPAddress') }
  foreach ($a in @($global:TmFake.IpAddresses)) { New-Object PSObject -Property @{ IPAddress = $a } }
}
function Get-NetConnectionProfile {
  Invoke-Fault 'Get-NetConnectionProfile'
  if (-not @($global:TmFake.NetProfiles).Count) { throw (New-NotFound 'MSFT_NetConnectionProfile') }
  foreach ($p in @($global:TmFake.NetProfiles)) { New-Object PSObject -Property @{ IPv4Connectivity = $p } }
}
function Get-SmbServerConfiguration { Invoke-Fault 'Get-SmbServerConfiguration'; return (New-Object PSObject -Property @{ EnableSMB1Protocol = $global:TmFake.Smb1 }) }
function Resolve-DnsName { [CmdletBinding()] param($Name, $Type, [switch]$QuickTimeout)
  Invoke-Fault 'Resolve-DnsName'
  if ($global:TmFake.DnsOk) { return (New-Object PSObject -Property @{ Name = $Name; IPAddress = '203.0.113.10' }) }
}
function Test-Connection { [CmdletBinding()] param($ComputerName, $Count)
  Invoke-Fault 'Test-Connection'
  foreach ($ms in @($global:TmFake.Ping)) { New-Object PSObject -Property @{ ResponseTime = $ms } }
}

# ---------- Windows image health ----------
function Repair-WindowsImage { [CmdletBinding()] param([switch]$Online, [switch]$CheckHealth, [switch]$ScanHealth, [switch]$RestoreHealth)
  Invoke-Fault 'Repair-WindowsImage'
  if (-not $Online -or -not $CheckHealth -or $ScanHealth -or $RestoreHealth) { throw 'The fake image check only answers -Online -CheckHealth.' }
  return (New-Object PSObject -Property @{ ImageHealthState = $global:TmFake.ImageState })
}

# ---------- Fakes for the collector's own seams (aliased by harness.ps1) ----------
function Get-FakeMySid { return $global:TmFake.MySid }
function Test-FakeIsAdmin { return [bool]$global:TmFake.Admin }
function Test-FakeFolder { param([string]$Path) return $global:TmFake.Dirs.ContainsKey((ConvertTo-FakePath $Path)) }
function Get-FakeChildren { param([string]$Path, [string]$Kind = 'Any')
  $key = ConvertTo-FakePath $Path
  if (-not $global:TmFake.Dirs.ContainsKey($key)) { return }
  foreach ($c in @($global:TmFake.Dirs[$key])) {
    if ($Kind -eq 'File' -and $c.dir) { continue }
    if ($Kind -eq 'Directory' -and -not $c.dir) { continue }
    @{ name = $c.name; path = ("$Path".Replace('/', '\').TrimEnd('\') + '\' + $c.name) }
  }
}
function Get-FakeHostsText {
  if ("$($global:TmFake.Faults['hosts'])" -eq 'denied') { throw (New-Object System.UnauthorizedAccessException 'Access to the hosts file is denied (fake).') }
  return $global:TmFake.Hosts
}
function Invoke-FakeNative { param([string]$Exe, [string]$Arguments, [int]$TimeoutMs)
  $leaf = ("$Exe".Replace('/', '\') -split '\\')[-1].ToLowerInvariant()
  [void]$global:TmFake.Calls.Add('native:' + $leaf + ' ' + $Arguments)
  $r = $global:TmFake.Native[$leaf]
  if ($null -eq $r) { return @{ state = 'no-cmdlet'; code = $null; text = '' } }
  return @{ state = $r.state; code = $r.code; text = "$($r.text)" }
}
# Adds a folder (and its parents) to the fake file system.
function Add-FakeDir { param([string]$Path, [object[]]$Children = @())
  $p = "$Path".TrimEnd('\')
  $parts = $p -split '\\'
  for ($i = 1; $i -le $parts.Count; $i++) {
    $k = ($parts[0..($i - 1)] -join '\').ToLowerInvariant()
    if (-not $global:TmFake.Dirs.ContainsKey($k)) { $global:TmFake.Dirs[$k] = @() }
    if ($i -gt 1) {
      $parent = ($parts[0..($i - 2)] -join '\').ToLowerInvariant()
      if (-not @($global:TmFake.Dirs[$parent] | Where-Object { $_.name -eq $parts[$i - 1] }).Count) { $global:TmFake.Dirs[$parent] = @($global:TmFake.Dirs[$parent]) + @{ name = $parts[$i - 1]; dir = $true } }
    }
  }
  foreach ($c in @($Children)) {
    if ($c -is [string]) { $global:TmFake.Dirs[$p.ToLowerInvariant()] = @($global:TmFake.Dirs[$p.ToLowerInvariant()]) + @{ name = $c; dir = $false } }
  }
}
