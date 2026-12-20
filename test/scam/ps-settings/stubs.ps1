# TM Toolset - Scam recovery: a fake Windows for testing collect-settings.ps1.
# TEST CODE, never shipped and never run by the app.
#
# The collector reaches Windows through a small set of cmdlets. This file
# defines functions with the same names, which PowerShell picks before the
# real cmdlets, and backs them with tables a fixture fills in ($TmFake). So
# the collector runs end to end on any machine, a Linux container included,
# without touching a real registry, disk, event log or WMI.
#
# The collector's native seams (Get-TmRegKeyTime, Test-TmIsAdmin,
# Get-TmShortcutTarget, Invoke-TmBcdEnum, Read-TmFileBytes) are swapped by
# ALIAS, because an alias wins over the function of the same name that the
# collector itself defines. Their real bodies are therefore never run here.
#
# What this proves: the collector's own logic, its JSON and its failure
# handling. What it cannot prove: that Windows answers the way the fakes do.
#
# It follows the design of test/scam/ps-new/stubs.ps1 but stands alone, so
# neither can break the other.

$global:TmFake = @{
  Reg        = @{}     # 'hkey_local_machine\...' (lower case) -> @{ Name; Values; Kinds; LastWrite }
  Fs         = @{}     # 'c:\...' (lower case) -> @{ Path; IsDir; Created; Bytes; Deny; Unreadable }
  Services   = New-Object System.Collections.ArrayList   # what WMI lists: @{ Name; State }
  Events     = New-Object System.Collections.ArrayList
  Av         = New-Object System.Collections.ArrayList   # root\SecurityCenter2 AntiVirusProduct
  Drives     = @('C:')
  MpStatus   = $null
  MpPref     = $null
  Firewall   = New-Object System.Collections.ArrayList
  BitLocker  = New-Object System.Collections.ArrayList
  Pnp        = New-Object System.Collections.ArrayList
  Adapters   = New-Object System.Collections.ArrayList
  Bcd        = @{ code = 0; lines = @() }
  LastBoot   = [DateTime]'2026-12-18T07:30:00Z'
}
$global:TmFaults = @("$env:TM_STUB_FAULTS" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
# Every native call, in order, so a test can prove what was asked (and what never was).
$global:TmCalls = New-Object System.Collections.ArrayList
function global:Test-Fault { param([string]$name) return ($global:TmFaults -contains $name) }
function global:Add-Call { param([string]$what) [void]$global:TmCalls.Add($what) }

# ---------- Fixture builders ----------
function global:ConvertTo-FakeRegPath { param([string]$p)
  $t = $p
  if ($t -like 'Registry::*') { $t = $t.Substring(10) }
  if ($t -like 'HKLM\*') { $t = 'HKEY_LOCAL_MACHINE\' + $t.Substring(5) }
  elseif ($t -like 'HKU\*') { $t = 'HKEY_USERS\' + $t.Substring(4) }
  return $t.TrimEnd('\')
}
# Values keep their .NET type, which decides the kind (int = DWord, long =
# QWord, string = String, string[] = MultiString, byte[] = Binary). $Kinds
# overrides it by value name (for ExpandString). A plain @{} has no fixed
# order between runs: pass [ordered]@{} where the order of the values matters.
function global:Add-FakeKey { param([string]$Path, $Values = $null, $LastWrite = $null, $Kinds = $null)
  $full = ConvertTo-FakeRegPath $Path
  $walk = ''
  foreach ($part in ($full -split '\\')) {
    if ($walk) { $walk = $walk + '\' + $part } else { $walk = $part }
    $k = $walk.ToLowerInvariant()
    if (-not $global:TmFake.Reg.ContainsKey($k)) {
      $global:TmFake.Reg[$k] = @{ Name = $walk; Values = [ordered]@{}; Kinds = @{}; LastWrite = [DateTime]'2024-03-01T09:00:00Z' }
    }
  }
  $node = $global:TmFake.Reg[$full.ToLowerInvariant()]
  if ($Values) { foreach ($n in @($Values.Keys)) { $node.Values[$n] = $Values[$n] } }
  if ($Kinds) { foreach ($n in @($Kinds.Keys)) { $node.Kinds[$n] = $Kinds[$n] } }
  if ($LastWrite) { $node.LastWrite = [DateTime]$LastWrite }
}
function global:Remove-FakeKeyTree { param([string]$Path)
  $k = (ConvertTo-FakeRegPath $Path).ToLowerInvariant()
  foreach ($name in @($global:TmFake.Reg.Keys)) { if ($name -eq $k -or $name.StartsWith($k + '\')) { $global:TmFake.Reg.Remove($name) } }
}
function global:Remove-FakeValue { param([string]$Path, [string]$Name)
  $k = (ConvertTo-FakeRegPath $Path).ToLowerInvariant()
  if ($global:TmFake.Reg.ContainsKey($k)) { $global:TmFake.Reg[$k].Values.Remove($Name) }
}
function global:Add-FakeDir { param([string]$Path)
  $walk = ''
  foreach ($part in ($Path.TrimEnd('\') -split '\\')) {
    if ($walk) { $walk = $walk + '\' + $part } else { $walk = $part }
    $k = $walk.ToLowerInvariant()
    if (-not $global:TmFake.Fs.ContainsKey($k)) {
      $global:TmFake.Fs[$k] = @{ Path = $walk; IsDir = $true; Created = [DateTime]'2024-03-01T09:00:00Z'; Bytes = $null }
    }
  }
}
function global:Add-FakeFile { param([string]$Path, [byte[]]$Bytes = @(), $Created = '2024-03-01T09:00:00Z')
  $dir = $Path.Substring(0, $Path.LastIndexOf('\'))
  Add-FakeDir $dir
  $global:TmFake.Fs[$Path.ToLowerInvariant()] = @{ Path = $Path; IsDir = $false; Created = [DateTime]$Created; Bytes = $Bytes }
}
function global:Remove-FakeTree { param([string]$Path)
  $k = $Path.TrimEnd('\').ToLowerInvariant()
  foreach ($name in @($global:TmFake.Fs.Keys)) { if ($name -eq $k -or $name.StartsWith($k + '\')) { $global:TmFake.Fs.Remove($name) } }
}
# A Recycle Bin $I record in the version-2 layout (or version 1 with -V1).
function global:New-FakeRecycleRecord { param([string]$OriginalPath, [long]$Size, [DateTime]$Deleted, [switch]$V1)
  $ms = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter $ms
  if ($V1) { $w.Write([long]1) } else { $w.Write([long]2) }
  $w.Write([long]$Size)
  $w.Write([long]$Deleted.ToUniversalTime().ToFileTimeUtc())
  $text = [Text.Encoding]::Unicode.GetBytes($OriginalPath + [char]0)
  if ($V1) {
    $fixed = New-Object byte[] 520
    [Array]::Copy($text, $fixed, [Math]::Min(520, $text.Length))
    $w.Write($fixed)
  } else {
    $w.Write([int]($OriginalPath.Length + 1))
    $w.Write($text)
  }
  $w.Flush()
  return $ms.ToArray()
}
# Props by position, Data by name (what ToXml gives). Both keep their type.
function global:Add-FakeEvent { param([string]$Log, [string]$Provider, [int]$Id, $Time, $Props = @(), $Data = $null)
  $list = @($Props | ForEach-Object { New-Object PSObject -Property @{ Value = $_ } })
  $e = New-Object PSObject -Property @{ Log = $Log; ProviderName = $Provider; Id = $Id; TimeCreated = ([DateTime]$Time).ToLocalTime(); Properties = $list; FakeData = $Data }
  $e | Add-Member -MemberType ScriptMethod -Name ToXml -Value {
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('<Event xmlns="http://schemas.microsoft.com/win/2004/08/events/event"><System><Provider Name="')
    [void]$sb.Append([Security.SecurityElement]::Escape($this.ProviderName)).Append('"/><EventID>').Append($this.Id).Append('</EventID></System><EventData>')
    if ($this.FakeData) {
      foreach ($n in @($this.FakeData.Keys)) {
        [void]$sb.Append('<Data Name="').Append([Security.SecurityElement]::Escape($n)).Append('">').Append([Security.SecurityElement]::Escape("$($this.FakeData[$n])")).Append('</Data>')
      }
    }
    [void]$sb.Append('</EventData></Event>')
    return $sb.ToString()
  }
  [void]$global:TmFake.Events.Add($e)
}

# ---------- Fake objects ----------
function global:New-FakeKeyObject { param([string]$Key)
  $node = $global:TmFake.Reg[$Key]
  $o = New-Object PSObject -Property @{ Name = $node.Name; FakeKey = $Key; Handle = $null }
  $o | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value { return @($global:TmFake.Reg[$this.FakeKey].Values.Keys) }
  $o | Add-Member -MemberType ScriptMethod -Name GetValue -Value {
    param($n, $d, $opt)
    Add-Call ('getvalue|' + $this.FakeKey + '|' + $n)
    $vals = $global:TmFake.Reg[$this.FakeKey].Values
    if ($vals.Contains($n)) { return ,$vals[$n] }
    return $d
  }
  $o | Add-Member -MemberType ScriptMethod -Name GetValueKind -Value {
    param($n)
    $node = $global:TmFake.Reg[$this.FakeKey]
    if (-not $node.Values.Contains($n)) { throw (New-Object System.IO.IOException 'The specified registry key does not exist. (stub)') }
    if ($node.Kinds.ContainsKey($n)) { return $node.Kinds[$n] }
    $v = $node.Values[$n]
    if ($v -is [byte[]]) { return 'Binary' }
    if ($v -is [string[]] -or $v -is [object[]]) { return 'MultiString' }
    if ($v -is [long]) { return 'QWord' }
    if ($v -is [int]) { return 'DWord' }
    if ($v -is [string]) { return 'String' }
    return 'Unknown'
  }
  $o | Add-Member -MemberType ScriptMethod -Name GetSubKeyNames -Value {
    $k = $this.FakeKey
    $names = @($global:TmFake.Reg.Keys | Where-Object { $_.StartsWith($k + '\') -and $_.Substring($k.Length + 1).IndexOf('\') -lt 0 } | Sort-Object)
    return @($names | ForEach-Object { $n = $global:TmFake.Reg[$_].Name; $n.Substring($n.LastIndexOf('\') + 1) })
  }
  $o | Add-Member -MemberType ScriptMethod -Name OpenSubKey -Value {
    param($n)
    $k = ($this.FakeKey + '\' + "$n").ToLowerInvariant()
    foreach ($f in $global:TmFaults) { if ($f -like 'subkey-throw:*' -and $k -like ('*' + $f.Substring(13).ToLowerInvariant() + '*')) { throw (New-Object System.Security.SecurityException 'Requested registry access is not allowed. (stub)') } }
    if ($global:TmFake.Reg.ContainsKey($k)) { return (New-FakeKeyObject $k) }
    return $null
  }
  $o | Add-Member -MemberType ScriptMethod -Name Close -Value { }
  return $o
}
function global:New-FakeFileObject { param($e)
  $name = $e.Path.TrimEnd('\')
  $name = $name.Substring($name.LastIndexOf('\') + 1)
  $len = 0; if ($e.Bytes) { $len = $e.Bytes.Length }
  return (New-Object PSObject -Property @{
    FullName = $e.Path; Name = $name; PSIsContainer = [bool]$e.IsDir; Length = [long]$len
    CreationTimeUtc = [DateTime]::SpecifyKind($e.Created.ToUniversalTime(), 'Utc')
  })
}
function global:Get-FakeEntry { param([string]$p)
  $k = $p.TrimEnd('\').ToLowerInvariant()
  if ($global:TmFake.Fs.ContainsKey($k)) { return $global:TmFake.Fs[$k] }
  return $null
}

# ---------- The cmdlets the collector uses ----------
function global:Test-Path { [CmdletBinding()] param([string]$LiteralPath, [string]$Path)
  $p = $LiteralPath; if (-not $p) { $p = $Path }
  if ($p -like 'Registry::*') { return $global:TmFake.Reg.ContainsKey((ConvertTo-FakeRegPath $p).ToLowerInvariant()) }
  return ($null -ne (Get-FakeEntry $p))
}
function global:Get-Item { [CmdletBinding()] param([string]$LiteralPath, [string]$Path, [switch]$Force)
  $p = $LiteralPath; if (-not $p) { $p = $Path }
  if ($p -like 'Registry::*') {
    $k = (ConvertTo-FakeRegPath $p).ToLowerInvariant()
    foreach ($f in $global:TmFaults) { if ($f -like 'reg-throw:*' -and $k -like ('*' + $f.Substring(10).ToLowerInvariant() + '*')) { throw (New-Object System.Security.SecurityException 'Requested registry access is not allowed. (stub)') } }
    if (-not $global:TmFake.Reg.ContainsKey($k)) { throw 'Cannot find path because it does not exist. (stub)' }
    return (New-FakeKeyObject $k)
  }
  $e = Get-FakeEntry $p
  if (-not $e) { throw 'Cannot find path because it does not exist. (stub)' }
  if ($e.Deny) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
  return (New-FakeFileObject $e)
}
function global:Get-ChildItem { [CmdletBinding()] param([string]$LiteralPath, [string]$Path, [switch]$Force, [string]$Filter)
  $p = $LiteralPath; if (-not $p) { $p = $Path }
  $e = Get-FakeEntry $p
  if (-not $e) { throw 'Cannot find path because it does not exist. (stub)' }
  if ($e.Deny) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
  $k = $p.TrimEnd('\').ToLowerInvariant() + '\'
  foreach ($name in @($global:TmFake.Fs.Keys | Sort-Object)) {
    if (-not $name.StartsWith($k) -or $name.Substring($k.Length).IndexOf('\') -ge 0) { continue }
    $c = $global:TmFake.Fs[$name]
    $leaf = $c.Path.Substring($c.Path.LastIndexOf('\') + 1)
    if ($Filter -and -not ([WildcardPattern]::new($Filter, 'IgnoreCase').IsMatch($leaf))) { continue }
    New-FakeFileObject $c
  }
}
function global:Get-CimInstance { [CmdletBinding()] param([string]$ClassName, [string]$Namespace, [string[]]$Property, [string]$Filter, [int]$OperationTimeoutSec = 0)
  switch ($ClassName) {
    'Win32_OperatingSystem' { return (New-Object PSObject -Property @{ LastBootUpTime = $global:TmFake.LastBoot.ToLocalTime() }) }
    'Win32_Service' {
      if (Test-Fault 'cim-service-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return @($global:TmFake.Services.ToArray() | ForEach-Object { New-Object PSObject -Property $_ })
    }
    'AntiVirusProduct' {
      if ($Namespace -ne 'root\SecurityCenter2') { throw 'Invalid namespace (stub)' }
      if (Test-Fault 'cim-av-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return @($global:TmFake.Av.ToArray() | ForEach-Object { New-Object PSObject -Property $_ })
    }
    'Win32_LogicalDisk' {
      if (Test-Fault 'cim-disk-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      if ($Filter -ne 'DriveType=3') { throw 'The stub only lists fixed drives.' }
      return @($global:TmFake.Drives | ForEach-Object { New-Object PSObject -Property @{ DeviceID = $_ } })
    }
  }
  throw "The stub has no WMI class called $ClassName."
}
# Understands the questions the collector asks: a provider name, event
# numbers, "on or after" a time, -MaxEvents and -Oldest. Newest first, as on
# Windows, unless -Oldest. A log the fixture never named does not exist.
function global:Get-WinEvent { [CmdletBinding()] param([string]$LogName, [string]$FilterXPath, [int]$MaxEvents = 0, [switch]$Oldest)
  $prov = $null; $since = $null
  if ($FilterXPath -match "@Name='([^']+)'") { $prov = $Matches[1] }
  $ids = @([regex]::Matches("$FilterXPath", 'EventID=(\d+)') | ForEach-Object { [int]$_.Groups[1].Value })
  if ($FilterXPath -match "SystemTime>='([^']+)'") { $since = [DateTime]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal') }
  foreach ($f in $global:TmFaults) {
    if ($f -eq ('winevent-throw:' + $LogName)) { throw (New-Object System.InvalidOperationException 'The event log could not be read. (stub)') }
    if ($f -eq ('winevent-nolog:' + $LogName)) {
      $ex = New-Object System.Exception 'There is not an event log on the localhost computer that matches. (stub)'
      $PSCmdlet.ThrowTerminatingError((New-Object System.Management.Automation.ErrorRecord $ex, 'NoMatchingLogsFound', 'ObjectNotFound', $null))
    }
  }
  $hits = @($global:TmFake.Events.ToArray() | Where-Object {
    $_.Log -eq $LogName -and (-not $prov -or $_.ProviderName -eq $prov) -and ($ids.Count -eq 0 -or $ids -contains $_.Id) -and
    ($null -eq $since -or $_.TimeCreated.ToUniversalTime() -ge $since)
  } | Sort-Object TimeCreated -Descending:(-not $Oldest))
  if ($hits.Count -eq 0) {
    $ex = New-Object System.Exception 'No events were found that match the specified selection criteria. (stub)'
    $PSCmdlet.ThrowTerminatingError((New-Object System.Management.Automation.ErrorRecord $ex, 'NoMatchingEventsFound', 'ObjectNotFound', $null))
  }
  if ($MaxEvents -gt 0 -and $hits.Count -gt $MaxEvents) { $hits = @($hits[0..($MaxEvents - 1)]) }
  return $hits
}

# Cmdlets that exist only on some PCs: a fault leaves them out altogether, so
# the collector's "is this command here?" test is what is exercised.
if (-not (Test-Fault 'no-mp-cmdlets')) {
  function global:Get-MpComputerStatus { [CmdletBinding()] param()
    Add-Call 'Get-MpComputerStatus'
    if (Test-Fault 'mp-status-throw') { throw (New-Object System.InvalidOperationException 'Operation failed with the following error: 0x800106ba. (stub)') }
    return (New-Object PSObject -Property $global:TmFake.MpStatus)
  }
  function global:Get-MpPreference { [CmdletBinding()] param()
    Add-Call 'Get-MpPreference'
    if (Test-Fault 'mp-pref-throw') { throw (New-Object System.InvalidOperationException 'Operation failed with the following error: 0x800106ba. (stub)') }
    return (New-Object PSObject -Property $global:TmFake.MpPref)
  }
}
if (-not (Test-Fault 'no-firewall-cmdlet')) {
  function global:Get-NetFirewallProfile { [CmdletBinding()] param([string]$PolicyStore)
    if (Test-Fault 'firewall-throw') { throw (New-Object System.InvalidOperationException 'The firewall service did not answer. (stub)') }
    if ($PolicyStore -ne 'ActiveStore') { throw 'The stub expects the active store.' }
    return @($global:TmFake.Firewall.ToArray() | ForEach-Object { New-Object PSObject -Property $_ })
  }
}
if (-not (Test-Fault 'no-bitlocker')) {
  function global:Get-BitLockerVolume { [CmdletBinding()] param()
    if (Test-Fault 'bitlocker-throw') { throw (New-Object System.Runtime.InteropServices.COMException 'The BitLocker service did not answer. (stub)') }
    return @($global:TmFake.BitLocker.ToArray() | ForEach-Object {
      $v = $_
      # Each protector carries a recovery password, as on Windows. Reading it
      # is recorded, so a test can prove the collector never does.
      $kps = @($v.Protectors | ForEach-Object {
        $kp = New-Object PSObject -Property @{ KeyProtectorType = $_; KeyProtectorId = '{00000000-0000-4000-8000-000000000009}' }
        $kp | Add-Member -MemberType ScriptProperty -Name RecoveryPassword -Value { Add-Call 'RecoveryPassword'; return '102030-405060-708090-102030-405060-708090-102030-405060' }
        $kp
      })
      New-Object PSObject -Property @{
        MountPoint = $v.MountPoint; VolumeType = $v.VolumeType; VolumeStatus = $v.VolumeStatus; ProtectionStatus = $v.ProtectionStatus
        LockStatus = $v.LockStatus; EncryptionPercentage = $v.EncryptionPercentage; KeyProtector = $kps
      }
    })
  }
}
function global:Get-PnpDevice { [CmdletBinding()] param([switch]$PresentOnly)
  if (Test-Fault 'pnp-throw') { throw (New-Object System.InvalidOperationException 'The device list could not be read. (stub)') }
  return @($global:TmFake.Pnp.ToArray() | ForEach-Object { New-Object PSObject -Property $_ })
}
function global:Get-NetAdapter { [CmdletBinding()] param()
  return @($global:TmFake.Adapters.ToArray() | ForEach-Object { New-Object PSObject -Property $_ })
}

# ---------- The native seams, swapped by alias ----------
function global:Get-StubRegKeyTime { param($key)
  if ((Test-Fault 'regtime-broken') -or $null -eq $key) { return $null }
  return [DateTime]::SpecifyKind($global:TmFake.Reg[$key.FakeKey].LastWrite.ToUniversalTime(), 'Utc')
}
function global:Test-StubIsAdmin { return (-not (Test-Fault 'not-admin')) }
function global:Get-StubShortcutTarget { param([string]$path) return $null }
function global:Invoke-StubBcdEnum {
  Add-Call 'bcd-enum'
  return @{ code = $global:TmFake.Bcd.code; lines = @($global:TmFake.Bcd.lines) }
}
function global:Read-StubFileBytes { param([string]$path, [int]$maxBytes)
  $e = Get-FakeEntry $path
  if (-not $e -or $e.IsDir) { throw (New-Object System.IO.FileNotFoundException 'Could not find the file. (stub)') }
  Add-Call ('bytes|' + $e.Path)
  if ($e.Unreadable) { throw (New-Object System.IO.IOException 'The process cannot access the file because it is being used by another process. (stub)') }
  $b = [byte[]]$e.Bytes
  if ($null -eq $b) { $b = New-Object byte[] 0 }
  $cut = $false
  if ($b.Length -gt $maxBytes) {
    $tail = New-Object byte[] $maxBytes
    [Array]::Copy($b, $b.Length - $maxBytes, $tail, 0, $maxBytes)
    $b = $tail; $cut = $true
  }
  return @{ bytes = $b; cut = $cut }
}
Set-Alias -Scope Global -Name Get-TmRegKeyTime -Value Get-StubRegKeyTime
Set-Alias -Scope Global -Name Test-TmIsAdmin -Value Test-StubIsAdmin
Set-Alias -Scope Global -Name Get-TmShortcutTarget -Value Get-StubShortcutTarget
Set-Alias -Scope Global -Name Invoke-TmBcdEnum -Value Invoke-StubBcdEnum
Set-Alias -Scope Global -Name Read-TmFileBytes -Value Read-StubFileBytes
