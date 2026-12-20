# TM Toolset - Scam recovery: a fake Windows for testing collect-new.ps1.
# TEST CODE, never shipped and never run by the app.
#
# The collector reaches Windows through a small set of cmdlets. This file
# defines functions with the same names, which PowerShell picks before the
# real cmdlets, and backs them with tables a fixture fills in ($TmFake). So
# the collector can be run end to end on any machine, a Linux container
# included, without touching a real registry, disk or event log.
#
# The collector's native seams (Get-TmRegKeyTime, Test-TmIsAdmin,
# Get-TmShortcutTarget, Get-TmFolderList, Read-TmFileBytes) are swapped by
# ALIAS, because an alias wins over the function of the same name that the
# collector itself defines. Their real bodies are therefore never run here.
#
# What this proves: the collector's own logic, its JSON and its failure
# handling. What it cannot prove: that Windows answers the way the fakes do.
#
# It follows the same design as test/scam/ps/stubs.ps1 (the fake Windows of
# the other two collectors) but stands alone, so neither can break the other.

$global:TmFake = @{
  Reg       = @{}     # 'hkey_local_machine\...' (lower case) -> @{ Name; Values; LastWrite }
  Fs        = @{}     # 'c:\...' (lower case) -> @{ Path; IsDir; Length; Created; Modified; Attributes; ... }
  Processes = New-Object System.Collections.ArrayList
  Services  = New-Object System.Collections.ArrayList
  Events    = New-Object System.Collections.ArrayList
  LastBoot  = [DateTime]'2026-12-18T07:30:00Z'
  Self      = @{ Path = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'; Start = [DateTime]'2026-12-19T10:00:05Z' }
}
$global:TmFaults = @("$env:TM_STUB_FAULTS" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
# Every read of a file's CONTENT, in order: 'zone|path', 'version|path',
# 'signature|path', 'bytes|path'. The tests use it to prove what was read
# first, and that a cloud-only file was never opened.
$global:TmCalls = New-Object System.Collections.ArrayList
function global:Test-Fault { param([string]$name) return ($global:TmFaults -contains $name) }
function global:Add-Call { param([string]$what, [string]$path) [void]$global:TmCalls.Add($what + '|' + $path) }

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
  $walk = ''
  foreach ($part in ($full -split '\\')) {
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
function global:Add-FakeDir { param([string]$Path, $Created = '2024-03-01T09:00:00Z', [int]$Attributes = 16)
  $walk = ''
  foreach ($part in ($Path.TrimEnd('\') -split '\\')) {
    if ($walk) { $walk = $walk + '\' + $part } else { $walk = $part }
    $k = $walk.ToLowerInvariant()
    if (-not $global:TmFake.Fs.ContainsKey($k)) {
      $global:TmFake.Fs[$k] = @{ Path = $walk; IsDir = $true; Length = 0; Created = [DateTime]'2024-03-01T09:00:00Z'; Modified = [DateTime]'2024-03-01T09:00:00Z'; Attributes = 16 }
    }
  }
  $e = $global:TmFake.Fs[$Path.TrimEnd('\').ToLowerInvariant()]
  $e.Created = [DateTime]$Created
  $e.Attributes = $Attributes
}
# Spec keys: Created, Modified, Length, Attributes, Zone, Version
# (@{ CompanyName; ProductName; FileDescription; OriginalFilename; FileVersion }),
# Sig (@{ Status; Subject; Name; IsOSBinary }), SigThrows, Bytes (byte[]), Unreadable.
function global:Add-FakeFile { param([string]$Path, $Spec = @{})
  $dir = $Path.Substring(0, $Path.LastIndexOf('\'))
  if ($dir -match '^[A-Za-z]:$') { $dir = $dir + '\' }
  if (-not $global:TmFake.Fs.ContainsKey($dir.TrimEnd('\').ToLowerInvariant())) { Add-FakeDir $dir }
  $e = @{ Path = $Path; IsDir = $false; Length = 1024; Created = [DateTime]'2024-03-01T09:00:00Z'; Modified = [DateTime]'2024-03-01T09:00:00Z'; Attributes = 32 }
  foreach ($n in @($Spec.Keys)) { $e[$n] = $Spec[$n] }
  $e.Created = [DateTime]$e.Created; $e.Modified = [DateTime]$e.Modified
  $global:TmFake.Fs[$Path.ToLowerInvariant()] = $e
}
function global:Remove-FakeTree { param([string]$Path)
  $k = $Path.TrimEnd('\').ToLowerInvariant()
  foreach ($name in @($global:TmFake.Fs.Keys)) { if ($name -eq $k -or $name.StartsWith($k + '\')) { $global:TmFake.Fs.Remove($name) } }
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
    $state = 'Stopped'; if ($Spec.State) { $state = $Spec.State }
    [void]$global:TmFake.Services.Add((New-Object PSObject -Property @{ Name = $Spec.Name; State = $state }))
  }
}
# Props keep their type: a date stays a date, as an event's own fields do.
function global:Add-FakeEvent { param([string]$Log, [string]$Provider, [int]$Id, $Time, $Props = @())
  $list = @($Props | ForEach-Object { New-Object PSObject -Property @{ Value = $_ } })
  [void]$global:TmFake.Events.Add((New-Object PSObject -Property @{ Log = $Log; ProviderName = $Provider; Id = $Id; TimeCreated = ([DateTime]$Time).ToLocalTime(); Properties = $list }))
}
function global:Add-FakeProcess { param($Spec)
  $o = New-Object PSObject -Property @{ ProcessId = [uint32]$Spec.ProcessId; ParentProcessId = [uint32]$Spec.ParentProcessId; Name = $Spec.Name; ExecutablePath = $Spec.ExecutablePath; CreationDate = $null }
  if ($Spec.CreationDate) { $o.CreationDate = ([DateTime]$Spec.CreationDate).ToLocalTime() }
  [void]$global:TmFake.Processes.Add($o)
}

# ---------- Fake objects ----------
function global:New-FakeKeyObject { param([string]$Key)
  $node = $global:TmFake.Reg[$Key]
  $o = New-Object PSObject -Property @{ Name = $node.Name; FakeKey = $Key; Handle = $null }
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
# -Bare gives what System.IO hands back (the folder-list seam): no
# PSIsContainer, which only the provider cmdlets add.
function global:New-FakeFileObject { param($e, [switch]$Bare)
  $name = $e.Path.TrimEnd('\')
  $name = $name.Substring($name.LastIndexOf('\') + 1)
  $props = @{
    FullName = $e.Path; Name = $name; Length = [long]$e.Length; Attributes = [int]$e.Attributes; FakeEntry = $e
    CreationTimeUtc = [DateTime]::SpecifyKind($e.Created.ToUniversalTime(), 'Utc'); LastWriteTimeUtc = [DateTime]::SpecifyKind($e.Modified.ToUniversalTime(), 'Utc')
  }
  if (-not $Bare) { $props.PSIsContainer = [bool]$e.IsDir }
  $o = New-Object PSObject -Property $props
  # Reading version details opens the file, so it is a script property that
  # records the read (on Windows it is one too).
  $o | Add-Member -MemberType ScriptProperty -Name VersionInfo -Value {
    $x = $this.FakeEntry
    if ($x.IsDir) { return $null }
    Add-Call 'version' $x.Path
    $v = @{ CompanyName = ''; ProductName = ''; FileDescription = ''; OriginalFilename = ''; FileVersion = '' }
    if ($x.Version) { foreach ($n in @($x.Version.Keys)) { $v[$n] = $x.Version[$n] } }
    return (New-Object PSObject -Property $v)
  }
  return $o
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
  return (New-FakeFileObject $e)
}
function global:Get-ChildItem { [CmdletBinding()] param([string]$LiteralPath, [string]$Path, [switch]$Force)
  $p = $LiteralPath; if (-not $p) { $p = $Path }
  $e = Get-FakeEntry $p
  if (-not $e) { throw 'Cannot find path because it does not exist. (stub)' }
  if ($e.Deny) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
  $k = $p.TrimEnd('\').ToLowerInvariant() + '\'
  foreach ($name in @($global:TmFake.Fs.Keys | Sort-Object)) {
    if (-not $name.StartsWith($k) -or $name.Substring($k.Length).IndexOf('\') -ge 0) { continue }
    New-FakeFileObject $global:TmFake.Fs[$name]
  }
}
# Only the Zone.Identifier read is used by this collector. Like the real
# cmdlet in Windows PowerShell, the text carries extra note properties: a
# collector that passed it on unchanged would get them written into the JSON.
function global:Get-Content { [CmdletBinding()] param([string]$LiteralPath, [string]$Stream, [switch]$Raw)
  $e = Get-FakeEntry $LiteralPath
  if (-not $e -or $e.IsDir) { throw 'Cannot find path because it does not exist. (stub)' }
  if (-not $Stream) { throw 'The stub only reads the Zone.Identifier stream.' }
  Add-Call 'zone' $e.Path
  if (Test-Fault 'no-streams') { throw (New-Object System.NotSupportedException 'The file system does not support alternate data streams. (stub)') }
  if (-not $e.Zone) { throw (New-Object System.IO.FileNotFoundException 'Could not open the alternate data stream. (stub)') }
  return (Add-Member -InputObject ([string]$e.Zone) -NotePropertyName PSPath -NotePropertyValue $LiteralPath -PassThru)
}
function global:Get-AuthenticodeSignature { [CmdletBinding()] param([string]$LiteralPath)
  $e = Get-FakeEntry $LiteralPath
  if (-not $e) { throw 'File not found. (stub)' }
  Add-Call 'signature' $e.Path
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
function global:Get-CimInstance { [CmdletBinding()] param([string]$ClassName, [string[]]$Property, [string]$Filter, [int]$OperationTimeoutSec = 0)
  switch ($ClassName) {
    'Win32_Process' {
      if (Test-Fault 'cim-process-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      $want = $null
      if ($Filter -match '^ProcessId=(\d+)$') { $want = [uint32]$Matches[1] }
      return @($global:TmFake.Processes.ToArray() | Where-Object { $null -eq $want -or $_.ProcessId -eq $want })
    }
    'Win32_Service' {
      if (Test-Fault 'cim-service-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return @($global:TmFake.Services.ToArray())
    }
    'Win32_OperatingSystem' {
      if (Test-Fault 'cim-os-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return (New-Object PSObject -Property @{ LastBootUpTime = $global:TmFake.LastBoot.ToLocalTime() })
    }
  }
  throw "The stub has no WMI class called $ClassName."
}
function global:Get-Process { [CmdletBinding()] param([int]$Id)
  if (Test-Fault 'process-throw') { throw (New-Object System.InvalidOperationException 'Cannot find a process with that identifier. (stub)') }
  return (New-Object PSObject -Property @{ Id = $Id; Path = $global:TmFake.Self.Path; StartTime = $global:TmFake.Self.Start.ToLocalTime() })
}
# Understands the three things the collector's questions use: a provider
# name, one or more event numbers, and "on or after" a time. Newest first,
# as on Windows, unless -Oldest.
function global:Get-WinEvent { [CmdletBinding()] param([string]$LogName, [string]$FilterXPath, [int]$MaxEvents = 0, [switch]$Oldest)
  $prov = $null; $ids = @(); $since = $null
  if ($FilterXPath -match "@Name='([^']+)'") { $prov = $Matches[1] }
  $ids = @([regex]::Matches("$FilterXPath", 'EventID=(\d+)') | ForEach-Object { [int]$_.Groups[1].Value })
  if ($FilterXPath -match "SystemTime>='([^']+)'") { $since = [DateTime]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal') }
  foreach ($f in $global:TmFaults) {
    if ($f -eq ('winevent-throw:' + $LogName) -or ($prov -and $f -eq ('winevent-throw:' + $LogName + ':' + $prov))) { throw (New-Object System.InvalidOperationException 'The event log could not be read. (stub)') }
    if ($f -eq ('winevent-denied:' + $LogName)) { throw (New-Object System.UnauthorizedAccessException 'Attempted to perform an unauthorized operation. (stub)') }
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

# ---------- The native seams, swapped by alias ----------
function global:Get-StubRegKeyTime { param($key)
  if ((Test-Fault 'regtime-broken') -or $null -eq $key) { return $null }
  return [DateTime]::SpecifyKind($global:TmFake.Reg[$key.FakeKey].LastWrite.ToUniversalTime(), 'Utc')
}
function global:Test-StubIsAdmin { return (-not (Test-Fault 'not-admin')) }
function global:Get-StubShortcutTarget { param([string]$path) return $null }
# What System.IO.DirectoryInfo gives: the sub-folders, and the files whose
# names fit a pattern. Windows' "*.exe" also fits "x.exe1" (an old short-name
# habit); the fake keeps that habit so the collector's own check is tested.
function global:Get-StubFolderList { param([string]$dir, [string[]]$patterns, [bool]$wantDirs)
  $e = Get-FakeEntry $dir
  if (-not $e -or -not $e.IsDir) { throw (New-Object System.IO.DirectoryNotFoundException 'Could not find a part of the path. (stub)') }
  if ($e.Deny) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
  if (Test-Fault 'slow-folders') { Start-Sleep -Milliseconds 40 }
  $k = $dir.TrimEnd('\').ToLowerInvariant() + '\'
  $files = New-Object System.Collections.ArrayList
  $dirs = New-Object System.Collections.ArrayList
  foreach ($name in @($global:TmFake.Fs.Keys | Sort-Object)) {
    if (-not $name.StartsWith($k) -or $name.Substring($k.Length).IndexOf('\') -ge 0) { continue }
    $c = $global:TmFake.Fs[$name]
    if ($c.IsDir) { if ($wantDirs) { [void]$dirs.Add((New-FakeFileObject $c -Bare)) }; continue }
    foreach ($p in $patterns) {
      if ($name -like ($p + '*')) { [void]$files.Add((New-FakeFileObject $c -Bare)); break }
    }
  }
  return @{ files = @($files.ToArray()); dirs = @($dirs.ToArray()) }
}
function global:Read-StubFileBytes { param([string]$path, [int]$maxBytes)
  $e = Get-FakeEntry $path
  if (-not $e -or $e.IsDir) { throw (New-Object System.IO.FileNotFoundException 'Could not find the file. (stub)') }
  Add-Call 'bytes' $e.Path
  if ($e.Unreadable) { throw (New-Object System.IO.IOException 'The process cannot access the file because it is being used by another process. (stub)') }
  $b = [byte[]]$e.Bytes
  $cut = $false
  if ($b.Length -gt $maxBytes) {
    $from = $b.Length - $maxBytes
    if (($from % 2) -ne 0) { $from++ }
    $tail = New-Object byte[] ($b.Length - $from)
    [Array]::Copy($b, $from, $tail, 0, $tail.Length)
    $b = $tail; $cut = $true
  }
  return @{ bytes = $b; cut = $cut }
}
Set-Alias -Scope Global -Name Get-TmRegKeyTime -Value Get-StubRegKeyTime
Set-Alias -Scope Global -Name Test-TmIsAdmin -Value Test-StubIsAdmin
Set-Alias -Scope Global -Name Get-TmShortcutTarget -Value Get-StubShortcutTarget
Set-Alias -Scope Global -Name Get-TmFolderList -Value Get-StubFolderList
Set-Alias -Scope Global -Name Read-TmFileBytes -Value Read-StubFileBytes
