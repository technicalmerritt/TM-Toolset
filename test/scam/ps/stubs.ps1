# TM Toolset - Scam recovery: a fake Windows for testing the collectors.
# TEST CODE, never shipped and never run by the app.
#
# The collectors reach Windows through a small set of cmdlets. This file
# defines functions with the same names, which PowerShell picks before the
# real cmdlets, and backs them with tables a fixture fills in ($TmFake). So a
# collector can be run end to end on any machine, a Linux container included,
# without touching a real registry, disk or event log.
#
# The three native seams in the collectors (Get-TmRegKeyTime, Test-TmIsAdmin,
# Get-TmShortcutTarget) are swapped by ALIAS, because an alias wins over the
# function of the same name that the collector itself defines.
#
# What this proves: the collector's own logic, its JSON and its failure
# handling. What it cannot prove: that Windows answers the way the fakes do.

$global:TmFake = @{
  Reg       = @{}     # 'hkey_local_machine\...' (lower case) -> @{ Name; Values; LastWrite }
  Fs        = @{}     # 'c:\...' (lower case) -> @{ Path; IsDir; Length; Created; Modified; Attributes; ... }
  Processes = New-Object System.Collections.ArrayList
  Services  = New-Object System.Collections.ArrayList
  Events    = New-Object System.Collections.ArrayList
  Networks  = New-Object System.Collections.ArrayList
  Adapters  = @{}
  LastBoot  = [DateTime]'2026-12-18T07:30:00Z'
}
$global:TmFaults   = @("$env:TM_STUB_FAULTS" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$global:TmCounters = @{ Sig = 0; Owner = 0 }
function global:Test-Fault { param([string]$name) return ($global:TmFaults -contains $name) }

# ---------- Fixture builders ----------
function global:ConvertTo-FakeRegPath { param([string]$p)
  $t = $p
  if ($t -like 'Registry::*') { $t = $t.Substring(10) }
  if ($t -like 'HKLM\*') { $t = 'HKEY_LOCAL_MACHINE\' + $t.Substring(5) }
  elseif ($t -like 'HKU\*') { $t = 'HKEY_USERS\' + $t.Substring(4) }
  return $t.TrimEnd('\')
}
function global:Add-FakeKey { param([string]$Path, $Values = $null, $LastWrite = $null)
  $full = ConvertTo-FakeRegPath $Path
  $parts = $full -split '\\'
  $walk = ''
  foreach ($part in $parts) {
    if ($walk) { $walk = $walk + '\' + $part } else { $walk = $part }
    $k = $walk.ToLowerInvariant()
    if (-not $global:TmFake.Reg.ContainsKey($k)) {
      $global:TmFake.Reg[$k] = @{ Name = $walk; Values = [ordered]@{}; LastWrite = [DateTime]'2024-03-01T09:00:00Z' }
    }
  }
  $node = $global:TmFake.Reg[$full.ToLowerInvariant()]
  if ($Values) { foreach ($n in @($Values.Keys)) { $node.Values[$n] = $Values[$n] } }
  if ($LastWrite) { $node.LastWrite = [DateTime]$LastWrite }
}
function global:Remove-FakeKeyTree { param([string]$Path)
  $k = (ConvertTo-FakeRegPath $Path).ToLowerInvariant()
  foreach ($name in @($global:TmFake.Reg.Keys)) { if ($name -eq $k -or $name.StartsWith($k + '\')) { $global:TmFake.Reg.Remove($name) } }
}
function global:Add-FakeDir { param([string]$Path, $Created = '2024-03-01T09:00:00Z')
  $parts = $Path.TrimEnd('\') -split '\\'
  $walk = ''
  foreach ($part in $parts) {
    if ($walk) { $walk = $walk + '\' + $part } else { $walk = $part }
    $k = $walk.ToLowerInvariant()
    if (-not $global:TmFake.Fs.ContainsKey($k)) {
      $global:TmFake.Fs[$k] = @{ Path = $walk; IsDir = $true; Length = 0; Created = [DateTime]'2024-03-01T09:00:00Z'; Modified = [DateTime]'2024-03-01T09:00:00Z'; Attributes = 16 }
    }
  }
  $global:TmFake.Fs[$Path.TrimEnd('\').ToLowerInvariant()].Created = [DateTime]$Created
}
# Spec keys: Created, Modified, Length, Attributes, Lines, Text, Zone, Version
# (@{ CompanyName; ProductName; FileDescription; OriginalFilename; FileVersion }),
# Sig (@{ Status; Subject; Name; IsOSBinary }), SigThrows, Unreadable, Deny,
# Shortcut (@{ target; arguments }).
function global:Add-FakeFile { param([string]$Path, $Spec = @{})
  $dir = $Path.Substring(0, $Path.LastIndexOf('\'))
  if (-not $global:TmFake.Fs.ContainsKey($dir.ToLowerInvariant())) { Add-FakeDir $dir }
  $e = @{ Path = $Path; IsDir = $false; Length = 1024; Created = [DateTime]'2024-03-01T09:00:00Z'; Modified = [DateTime]'2024-03-01T09:00:00Z'; Attributes = 32 }
  foreach ($n in @($Spec.Keys)) { $e[$n] = $Spec[$n] }
  $e.Created = [DateTime]$e.Created; $e.Modified = [DateTime]$e.Modified
  $global:TmFake.Fs[$Path.ToLowerInvariant()] = $e
}
function global:Remove-FakeTree { param([string]$Path)
  $k = $Path.TrimEnd('\').ToLowerInvariant()
  foreach ($name in @($global:TmFake.Fs.Keys)) { if ($name -eq $k -or $name.StartsWith($k + '\')) { $global:TmFake.Fs.Remove($name) } }
}
function global:Add-FakeProcess { param($Spec)
  $o = New-Object PSObject -Property @{ ProcessId = [uint32]$Spec.ProcessId; Name = $Spec.Name; ExecutablePath = $Spec.ExecutablePath; SessionId = $Spec.SessionId; CreationDate = $Spec.CreationDate; FakeOwnerSid = $Spec.OwnerSid }
  if ($o.CreationDate) { $o.CreationDate = ([DateTime]$o.CreationDate).ToLocalTime() }
  [void]$global:TmFake.Processes.Add($o)
}
# One call adds the service to the Services key and to the list WMI gives.
# Type 16 = its own program, 32 = shared (svchost), 1 = a driver.
function global:Add-FakeService { param($Spec)
  $type = 16; if ($null -ne $Spec.Type) { $type = $Spec.Type }
  $start = 2; if ($null -ne $Spec.Start) { $start = $Spec.Start }
  $vals = [ordered]@{ Type = [int]$type; Start = [int]$start }
  if ($Spec.ImagePath) { $vals.ImagePath = $Spec.ImagePath }
  if ($Spec.DisplayName) { $vals.DisplayName = $Spec.DisplayName }
  if ($Spec.Account) { $vals.ObjectName = $Spec.Account }
  Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Services\' + $Spec.Name) $vals $Spec.LastWrite
  if ($Spec.ServiceDll) { Add-FakeKey ('HKLM\SYSTEM\CurrentControlSet\Services\' + $Spec.Name + '\Parameters') @{ ServiceDll = $Spec.ServiceDll } }
  if (($type -band 0x30) -ne 0) {
    $modes = @('Boot', 'System', 'Auto', 'Manual', 'Disabled')
    $state = 'Stopped'; if ($Spec.State) { $state = $Spec.State }
    $procId = 0; if ($Spec.ProcessId) { $procId = $Spec.ProcessId }
    [void]$global:TmFake.Services.Add((New-Object PSObject -Property @{
      Name = $Spec.Name; DisplayName = $Spec.DisplayName; State = $state; StartMode = $modes[$start]
      StartName = $Spec.Account; PathName = $Spec.ImagePath; ProcessId = [uint32]$procId
    }))
  }
}
function global:Add-FakeEvent { param([string]$Log, [string]$Provider, [int]$Id, $Time, $Props = @())
  $list = @($Props | ForEach-Object { New-Object PSObject -Property @{ Value = $_ } })
  [void]$global:TmFake.Events.Add((New-Object PSObject -Property @{ Log = $Log; ProviderName = $Provider; Id = $Id; TimeCreated = ([DateTime]$Time).ToLocalTime(); Properties = $list }))
}
function global:Add-FakeNetwork { param([string]$Alias, [int]$Index, [string]$V4, [string]$V6, [int]$Ndis, [string]$MediaType)
  [void]$global:TmFake.Networks.Add((New-Object PSObject -Property @{ InterfaceAlias = $Alias; InterfaceIndex = $Index; IPv4Connectivity = $V4; IPv6Connectivity = $V6 }))
  $global:TmFake.Adapters[$Index] = New-Object PSObject -Property @{ InterfaceIndex = $Index; NdisPhysicalMedium = $Ndis; PhysicalMediaType = $MediaType }
}

# ---------- Fake objects ----------
function global:New-FakeKeyObject { param([string]$Key)
  $node = $global:TmFake.Reg[$Key]
  $leaf = $node.Name.Substring($node.Name.LastIndexOf('\') + 1)
  $subs = @($global:TmFake.Reg.Keys | Where-Object { $_.StartsWith($Key + '\') -and $_.Substring($Key.Length + 1).IndexOf('\') -lt 0 })
  $o = New-Object PSObject -Property @{ Name = $node.Name; PSChildName = $leaf; FakeKey = $Key; Handle = $null; ValueCount = $node.Values.Count; SubKeyCount = $subs.Count }
  $o | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value { return @($global:TmFake.Reg[$this.FakeKey].Values.Keys) }
  $o | Add-Member -MemberType ScriptMethod -Name GetValue -Value {
    param($n, $d, $opt)
    $vals = $global:TmFake.Reg[$this.FakeKey].Values
    if ($vals.Contains($n)) { return ,$vals[$n] }
    return $d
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
  $name = $e.Path.Substring($e.Path.LastIndexOf('\') + 1)
  $ver = $null
  if (-not $e.IsDir) {
    $v = @{ CompanyName = ''; ProductName = ''; FileDescription = ''; OriginalFilename = ''; FileVersion = '' }
    if ($e.Version) { foreach ($n in @($e.Version.Keys)) { $v[$n] = $e.Version[$n] } }
    $ver = New-Object PSObject -Property $v
  }
  return (New-Object PSObject -Property @{
    FullName = $e.Path; Name = $name; Length = [long]$e.Length; PSIsContainer = [bool]$e.IsDir; Attributes = [int]$e.Attributes
    CreationTimeUtc = [DateTime]::SpecifyKind($e.Created.ToUniversalTime(), 'Utc'); LastWriteTimeUtc = [DateTime]::SpecifyKind($e.Modified.ToUniversalTime(), 'Utc')
    VersionInfo = $ver
  })
}
function global:Get-FakeEntry { param([string]$p)
  $k = $p.TrimEnd('\').ToLowerInvariant()
  if ($global:TmFake.Fs.ContainsKey($k)) { return $global:TmFake.Fs[$k] }
  return $null
}

# ---------- The cmdlets the collectors use ----------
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
    if (-not $global:TmFake.Reg.ContainsKey($k)) { throw "Cannot find path because it does not exist. (stub)" }
    return (New-FakeKeyObject $k)
  }
  $e = Get-FakeEntry $p
  if (-not $e) { throw "Cannot find path because it does not exist. (stub)" }
  if ($e.Deny) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
  return (New-FakeFileObject $e)
}
function global:Get-ChildItem { [CmdletBinding()] param([string]$LiteralPath, [string]$Path, [switch]$Force, [switch]$File, [switch]$Recurse)
  $p = $LiteralPath; if (-not $p) { $p = $Path }
  $e = Get-FakeEntry $p
  if (-not $e) { throw "Cannot find path because it does not exist. (stub)" }
  if ($e.Deny) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
  $k = $p.TrimEnd('\').ToLowerInvariant() + '\'
  foreach ($name in @($global:TmFake.Fs.Keys | Sort-Object)) {
    if (-not $name.StartsWith($k)) { continue }
    if (-not $Recurse -and $name.Substring($k.Length).IndexOf('\') -ge 0) { continue }
    $c = $global:TmFake.Fs[$name]
    if ($File -and $c.IsDir) { continue }
    New-FakeFileObject $c
  }
}
function global:Get-Content { [CmdletBinding()] param([string]$LiteralPath, [string]$Stream, [switch]$Raw, [int]$Tail = -1, [int]$ReadCount = 1, $Encoding)
  $e = Get-FakeEntry $LiteralPath
  if (-not $e -or $e.IsDir) { throw "Cannot find path because it does not exist. (stub)" }
  if ($Stream) {
    if (Test-Fault 'no-streams') { throw (New-Object System.NotSupportedException 'The file system does not support alternate data streams. (stub)') }
    if (-not $e.Zone) { throw (New-Object System.IO.FileNotFoundException 'Could not open the alternate data stream. (stub)') }
    return $e.Zone
  }
  if ($e.Unreadable) { throw (New-Object System.IO.IOException 'The process cannot access the file because it is being used by another process. (stub)') }
  if ($null -ne $e.Text) { if ($Raw) { return $e.Text }; $lines = @($e.Text -split "`r?`n") }
  else { $lines = @($e.Lines) }
  if ($Raw) { return ($lines -join "`r`n") }
  if ($lines.Count -eq 0) { return }
  if ($Tail -ge 0 -and $lines.Count -gt $Tail) { $lines = @($lines[($lines.Count - $Tail)..($lines.Count - 1)]) }
  if ($ReadCount -eq 0) { return ,([string[]]$lines) }
  # Like the real cmdlet in Windows PowerShell, each line carries extra note
  # properties. A collector that passes these on unchanged gets them written
  # into the JSON as objects, so the tests would catch it.
  foreach ($l in $lines) { Add-Member -InputObject ([string]$l) -NotePropertyName PSPath -NotePropertyValue $LiteralPath -PassThru }
}
function global:Get-AuthenticodeSignature { [CmdletBinding()] param([string]$LiteralPath)
  $global:TmCounters.Sig++
  $e = Get-FakeEntry $LiteralPath
  if (-not $e) { throw "File not found. (stub)" }
  if ($e.SigThrows -or (Test-Fault 'authenticode-throw')) { throw (New-Object System.InvalidOperationException 'The signature could not be checked. (stub)') }
  $s = @{ Status = 'NotSigned'; Subject = $null; Name = $null; IsOSBinary = $false }
  if ($e.Sig) { foreach ($n in @($e.Sig.Keys)) { $s[$n] = $e.Sig[$n] } }
  $cert = $null
  if ($s.Subject) {
    $cert = New-Object PSObject -Property @{ Subject = $s.Subject; FakeName = $s.Name }
    $cert | Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value { param($type, $issuer) return $this.FakeName }
  }
  return (New-Object PSObject -Property @{ Status = $s.Status; SignerCertificate = $cert; IsOSBinary = [bool]$s.IsOSBinary; Path = $LiteralPath })
}
function global:Get-CimInstance { [CmdletBinding()] param([string]$ClassName, [string[]]$Property, [int]$OperationTimeoutSec = 0)
  switch ($ClassName) {
    'Win32_Process' {
      if (Test-Fault 'cim-process-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return @($global:TmFake.Processes.ToArray())
    }
    'Win32_Service' {
      if (Test-Fault 'cim-service-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      if (Test-Fault 'cim-service-empty') { return }
      return @($global:TmFake.Services.ToArray())
    }
    'Win32_OperatingSystem' {
      if (Test-Fault 'cim-os-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return (New-Object PSObject -Property @{ LastBootUpTime = $global:TmFake.LastBoot.ToLocalTime() })
    }
  }
  throw "The stub has no WMI class called $ClassName."
}
function global:Invoke-CimMethod { [CmdletBinding()] param($InputObject, [string]$MethodName, [int]$OperationTimeoutSec = 0)
  $global:TmCounters.Owner++
  if (Test-Fault 'owner-throw') { throw (New-Object System.InvalidOperationException 'Access denied. (stub)') }
  if (Test-Fault 'owner-slow') { Start-Sleep -Milliseconds 60 }
  return (New-Object PSObject -Property @{ Sid = $InputObject.FakeOwnerSid; ReturnValue = 0 })
}
function global:Get-WinEvent { [CmdletBinding()] param([string]$LogName, [string]$FilterXPath, [int]$MaxEvents = 0)
  foreach ($f in $global:TmFaults) { if ($f -eq ('winevent-throw:' + $LogName)) { throw (New-Object System.InvalidOperationException 'The event log could not be read. (stub)') } }
  $prov = $null; $id = $null
  if ($FilterXPath -match "@Name='([^']+)'") { $prov = $Matches[1] }
  if ($FilterXPath -match 'EventID=(\d+)') { $id = [int]$Matches[1] }
  $hits = @($global:TmFake.Events.ToArray() | Where-Object { $_.Log -eq $LogName -and (-not $prov -or $_.ProviderName -eq $prov) -and ($null -eq $id -or $_.Id -eq $id) } | Sort-Object TimeCreated -Descending)
  if ($hits.Count -eq 0) {
    $ex = New-Object System.Exception 'No events were found that match the specified selection criteria. (stub)'
    $PSCmdlet.ThrowTerminatingError((New-Object System.Management.Automation.ErrorRecord $ex, 'NoMatchingEventsFound', 'ObjectNotFound', $null))
  }
  if ($MaxEvents -gt 0 -and $hits.Count -gt $MaxEvents) { $hits = @($hits[0..($MaxEvents - 1)]) }
  return $hits
}
function global:Get-NetConnectionProfile { [CmdletBinding()] param()
  if (Test-Fault 'net-throw') { throw (New-Object System.InvalidOperationException 'The network list service is not running. (stub)') }
  if (Test-Fault 'net-empty') { return }
  return @($global:TmFake.Networks.ToArray())
}
function global:Get-NetAdapter { [CmdletBinding()] param([int]$InterfaceIndex)
  if (Test-Fault 'adapter-throw') { throw (New-Object System.InvalidOperationException 'No adapter. (stub)') }
  return $global:TmFake.Adapters[$InterfaceIndex]
}

# ---------- The native seams, swapped by alias ----------
function global:Get-StubRegKeyTime { param($key)
  if ((Test-Fault 'regtime-broken') -or $null -eq $key) { return $null }
  return [DateTime]::SpecifyKind($global:TmFake.Reg[$key.FakeKey].LastWrite.ToUniversalTime(), 'Utc')
}
function global:Test-StubIsAdmin { return (-not (Test-Fault 'not-admin')) }
function global:Get-StubShortcutTarget { param([string]$path)
  $e = Get-FakeEntry $path
  if ($e -and $e.Shortcut) { return $e.Shortcut }
  return $null
}
Set-Alias -Scope Global -Name Get-TmRegKeyTime -Value Get-StubRegKeyTime
Set-Alias -Scope Global -Name Test-TmIsAdmin -Value Test-StubIsAdmin
Set-Alias -Scope Global -Name Get-TmShortcutTarget -Value Get-StubShortcutTarget
