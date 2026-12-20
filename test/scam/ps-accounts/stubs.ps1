# TM Toolset - Scam recovery: a fake Windows for testing collect-accounts.ps1.
# TEST CODE, never shipped and never run by the app.
#
# The collector reaches Windows through a small set of cmdlets. This file
# defines functions with the same names, which PowerShell picks before the
# real cmdlets, and backs them with tables a fixture fills in ($TmFake). So
# the collector can be run end to end on any machine, a Linux container
# included, without touching a real registry, disk or event log.
#
# The collector's native seams (Get-TmRegKeyTime, Test-TmIsAdmin,
# Get-TmCurrentSid, Resolve-TmSidName, Get-TmGroupMembersAdsi,
# Invoke-TmAuditpol, Read-TmFileHead) are swapped by ALIAS, because an alias
# wins over the function of the same name that the collector itself defines.
# Their real bodies are therefore never run here.
#
# What this proves: the collector's own logic, its JSON and its failure
# handling. What it cannot prove: that Windows answers the way the fakes do.
#
# Same design as test/scam/ps-new/stubs.ps1, but it stands alone, so neither
# can break the other.

$global:TmFake = @{
  Reg        = @{}     # 'hkey_local_machine\...' (lower case) -> @{ Name; Values; LastWrite }
  Fs         = @{}     # 'c:\...' (lower case) -> @{ Path; IsDir; Length; Created; Modified; Bytes; Deny; Unreadable }
  Events     = New-Object System.Collections.ArrayList
  Logs       = @{}     # log name -> @{ Enabled }
  LocalUsers = New-Object System.Collections.ArrayList
  Groups     = @{}     # group SID -> list of @{ sid; name; kind }
  SidNames   = @{}     # SID -> DOMAIN\name that Windows can give for it
  CurrentSid = $null
  Auditpol   = @{ exit = 0; lines = @() }
  LastBoot   = [DateTime]'2026-12-18T07:30:00Z'
}
$global:TmFaults = @("$env:TM_STUB_FAULTS" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
# Every read of a registry VALUE'S DATA, as 'key|value'. The tests use it to
# prove the auto-logon password was never asked for.
$global:TmCalls = New-Object System.Collections.ArrayList
function global:Test-Fault { param([string]$name) return ($global:TmFaults -contains $name) }

# ---------- Fixture builders ----------
function global:ConvertTo-FakeRegPath { param([string]$p)
  $t = $p
  if ($t -like 'Registry::*') { $t = $t.Substring(10) }
  if ($t -like 'HKLM\*') { $t = 'HKEY_LOCAL_MACHINE\' + $t.Substring(5) }
  elseif ($t -like 'HKU\*') { $t = 'HKEY_USERS\' + $t.Substring(4) }
  return $t.TrimEnd('\')
}
# A value is stored as it comes: [int] is a DWORD, [long] a QWORD, [string] a
# string, [string[]] a multi-string, [byte[]] binary. @{ kind = 'ExpandString';
# data = '...' } stores an expandable string.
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
function global:Add-FakeDir { param([string]$Path, $Created = '2024-03-01T09:00:00Z')
  $walk = ''
  foreach ($part in ($Path.TrimEnd('\') -split '\\')) {
    if ($walk) { $walk = $walk + '\' + $part } else { $walk = $part }
    $k = $walk.ToLowerInvariant()
    if (-not $global:TmFake.Fs.ContainsKey($k)) {
      $global:TmFake.Fs[$k] = @{ Path = $walk; IsDir = $true; Length = 0; Created = [DateTime]'2024-03-01T09:00:00Z'; Modified = [DateTime]'2024-03-01T09:00:00Z' }
    }
  }
  $global:TmFake.Fs[$Path.TrimEnd('\').ToLowerInvariant()].Created = [DateTime]$Created
}
# Text files are given as text (stored as UTF-8) or as Bytes.
function global:Add-FakeFile { param([string]$Path, $Spec = @{})
  $dir = $Path.Substring(0, $Path.LastIndexOf('\'))
  if ($dir -match '^[A-Za-z]:$') { $dir = $dir + '\' }
  if (-not $global:TmFake.Fs.ContainsKey($dir.TrimEnd('\').ToLowerInvariant())) { Add-FakeDir $dir }
  $e = @{ Path = $Path; IsDir = $false; Length = 0; Created = [DateTime]'2024-03-01T09:00:00Z'; Modified = [DateTime]'2024-03-01T09:00:00Z'; Bytes = [byte[]]@() }
  foreach ($n in @($Spec.Keys)) { $e[$n] = $Spec[$n] }
  if ($null -ne $Spec.Text) { $e.Bytes = [Text.Encoding]::UTF8.GetBytes([string]$Spec.Text) }
  $e.Length = [long]@($e.Bytes).Count
  if ($null -ne $Spec.Length) { $e.Length = [long]$Spec.Length }
  $e.Created = [DateTime]$e.Created; $e.Modified = [DateTime]$e.Modified
  $global:TmFake.Fs[$Path.ToLowerInvariant()] = $e
}
function global:Remove-FakeTree { param([string]$Path)
  $k = $Path.TrimEnd('\').ToLowerInvariant()
  foreach ($name in @($global:TmFake.Fs.Keys)) { if ($name -eq $k -or $name.StartsWith($k + '\')) { $global:TmFake.Fs.Remove($name) } }
}
function global:Add-FakeLog { param([string]$Log, [bool]$Enabled = $true) $global:TmFake.Logs[$Log] = @{ Enabled = $Enabled } }
# One event. Data goes into <EventData><Data Name="...">; with -UserData it
# goes into <UserData><(that element)> instead, as the Remote Desktop and
# log-cleared events have it.
function global:Add-FakeEvent { param([string]$Log, [string]$Provider, [int]$Id, $Time, $Data = @{}, [string]$UserData = '')
  $t = ([DateTime]$Time).ToUniversalTime()
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append("<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='" + [Security.SecurityElement]::Escape($Provider) + "'/>")
  [void]$sb.Append('<EventID>' + $Id + "</EventID><TimeCreated SystemTime='" + $t.ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'", [Globalization.CultureInfo]::InvariantCulture) + "'/></System>")
  if ($UserData) {
    [void]$sb.Append("<UserData><" + $UserData + " xmlns='http://manifests.microsoft.com/win/2004/08/windows/eventlog'>")
    foreach ($n in @($Data.Keys)) { [void]$sb.Append('<' + $n + '>' + [Security.SecurityElement]::Escape([string]$Data[$n]) + '</' + $n + '>') }
    [void]$sb.Append('</' + $UserData + '></UserData>')
  } else {
    [void]$sb.Append('<EventData>')
    foreach ($n in @($Data.Keys)) { [void]$sb.Append("<Data Name='" + $n + "'>" + [Security.SecurityElement]::Escape([string]$Data[$n]) + '</Data>') }
    [void]$sb.Append('</EventData>')
  }
  [void]$sb.Append('</Event>')
  $lt = $null
  if ($Data.Contains('LogonType')) { $lt = [string]$Data['LogonType'] }
  $o = New-Object PSObject -Property @{ Log = $Log; ProviderName = $Provider; Id = $Id; TimeCreated = $t.ToLocalTime(); FakeXml = $sb.ToString(); FakeLogonType = $lt }
  $o | Add-Member -MemberType ScriptMethod -Name ToXml -Value {
    if (Test-Fault 'event-xml-broken') { throw (New-Object System.InvalidOperationException 'The event could not be rendered. (stub)') }
    return $this.FakeXml
  }
  [void]$global:TmFake.Events.Add($o)
}
function global:Add-FakeUser { param($Spec)
  $o = New-Object PSObject -Property @{
    Name = $Spec.Name; SID = $Spec.Sid; Enabled = [bool]$Spec.Enabled; PrincipalSource = $Spec.Source
    PasswordRequired = [bool]$Spec.PasswordRequired; PasswordLastSet = $null; LastLogon = $null
  }
  if ($Spec.PasswordLastSet) { $o.PasswordLastSet = ([DateTime]$Spec.PasswordLastSet).ToLocalTime() }
  if ($Spec.LastLogon) { $o.LastLogon = ([DateTime]$Spec.LastLogon).ToLocalTime() }
  [void]$global:TmFake.LocalUsers.Add($o)
  $global:TmFake.SidNames[$Spec.Sid] = 'DESKTOP-7Q2K\' + $Spec.Name
}
function global:Add-FakeMember { param([string]$Group, [string]$Sid, $Name, [string]$Kind = 'User')
  if (-not $global:TmFake.Groups.ContainsKey($Group)) { $global:TmFake.Groups[$Group] = New-Object System.Collections.ArrayList }
  [void]$global:TmFake.Groups[$Group].Add(@{ sid = $Sid; name = $Name; kind = $Kind })
}

# ---------- Fake objects ----------
function global:New-FakeKeyObject { param([string]$Key)
  $node = $global:TmFake.Reg[$Key]
  $o = New-Object PSObject -Property @{ Name = $node.Name; FakeKey = $Key; Handle = $null }
  $o | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value { return @($global:TmFake.Reg[$this.FakeKey].Values.Keys) }
  $o | Add-Member -MemberType ScriptMethod -Name GetValue -Value {
    param($n, $d, $opt)
    [void]$global:TmCalls.Add($this.FakeKey + '|' + $n)
    $vals = $global:TmFake.Reg[$this.FakeKey].Values
    if ($vals.Contains($n)) {
      $v = $vals[$n]
      if ($v -is [hashtable] -and $v.ContainsKey('kind')) { return ,$v.data }
      return ,$v
    }
    return $d
  }
  $o | Add-Member -MemberType ScriptMethod -Name GetValueKind -Value {
    param($n)
    $vals = $global:TmFake.Reg[$this.FakeKey].Values
    if (-not $vals.Contains($n)) { throw (New-Object System.IO.IOException 'The specified registry key does not exist. (stub)') }
    $v = $vals[$n]
    if ($v -is [hashtable] -and $v.ContainsKey('kind')) { return $v.kind }
    if ($v -is [int]) { return 'DWord' }
    if ($v -is [long]) { return 'QWord' }
    if ($v -is [byte[]]) { return 'Binary' }
    if ($v -is [string[]] -or $v -is [object[]]) { return 'MultiString' }
    return 'String'
  }
  $o | Add-Member -MemberType ScriptMethod -Name GetSubKeyNames -Value {
    $k = $this.FakeKey
    $names = @($global:TmFake.Reg.Keys | Where-Object { $_.StartsWith($k + '\') -and $_.Substring($k.Length + 1).IndexOf('\') -lt 0 } | Sort-Object)
    return @($names | ForEach-Object { $n = $global:TmFake.Reg[$_].Name; $n.Substring($n.LastIndexOf('\') + 1) })
  }
  $o | Add-Member -MemberType ScriptMethod -Name OpenSubKey -Value {
    param($n)
    $k = ($this.FakeKey + '\' + "$n").ToLowerInvariant()
    if ($global:TmFake.Reg.ContainsKey($k)) { return (New-FakeKeyObject $k) }
    return $null
  }
  $o | Add-Member -MemberType ScriptMethod -Name Close -Value { }
  return $o
}
function global:New-FakeFileObject { param($e)
  $name = $e.Path.TrimEnd('\')
  $name = $name.Substring($name.LastIndexOf('\') + 1)
  return (New-Object PSObject -Property @{
    FullName = $e.Path; Name = $name; Length = [long]$e.Length; PSIsContainer = [bool]$e.IsDir; Attributes = $(if ($e.IsDir) { 16 } else { 32 })
    CreationTimeUtc = [DateTime]::SpecifyKind($e.Created.ToUniversalTime(), 'Utc'); LastWriteTimeUtc = [DateTime]::SpecifyKind($e.Modified.ToUniversalTime(), 'Utc')
  })
}
function global:Get-FakeEntry { param([string]$p)
  $k = $p.TrimEnd('\').ToLowerInvariant()
  if ($global:TmFake.Fs.ContainsKey($k)) { return $global:TmFake.Fs[$k] }
  return $null
}
function global:Stop-NotFound { param($cmdlet, [string]$id, [string]$text)
  $ex = New-Object System.Exception ($text + ' (stub)')
  $cmdlet.ThrowTerminatingError((New-Object System.Management.Automation.ErrorRecord $ex, $id, 'ObjectNotFound', $null))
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
  if ($e.ItemDenied) { throw (New-Object System.UnauthorizedAccessException 'Access to the path is denied. (stub)') }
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
function global:Get-CimInstance { [CmdletBinding()] param([string]$ClassName, [string[]]$Property, [string]$Filter, [int]$OperationTimeoutSec = 0)
  switch ($ClassName) {
    'Win32_UserAccount' {
      if (Test-Fault 'cim-user-throw') { throw (New-Object System.InvalidOperationException 'The WMI service did not answer. (stub)') }
      return @($global:TmFake.LocalUsers.ToArray() | ForEach-Object { New-Object PSObject -Property @{ SID = $_.SID; Name = $_.Name; Disabled = (-not $_.Enabled); PasswordRequired = $_.PasswordRequired } })
    }
    'Win32_OperatingSystem' { return (New-Object PSObject -Property @{ LastBootUpTime = $global:TmFake.LastBoot.ToLocalTime() }) }
  }
  throw "The stub has no WMI class called $ClassName."
}
# The LocalAccounts module: missing altogether with the fault 'no-localaccounts'
# (as on a 32-bit or locked-down PowerShell host).
if (-not (Test-Fault 'no-localaccounts')) {
  function global:Get-LocalUser { [CmdletBinding()] param()
    if (Test-Fault 'localuser-throw') { throw (New-Object System.InvalidOperationException 'An unspecified error occurred. (stub)') }
    return @($global:TmFake.LocalUsers.ToArray())
  }
  function global:Get-LocalGroupMember { [CmdletBinding()] param([string]$SID)
    if (-not $global:TmFake.Groups.ContainsKey($SID)) {
      $ex = New-Object System.Exception 'Group was not found. (stub)'
      $PSCmdlet.ThrowTerminatingError((New-Object System.Management.Automation.ErrorRecord $ex, 'GroupNotFound', 'ObjectNotFound', $null))
    }
    $list = @($global:TmFake.Groups[$SID].ToArray())
    # Believed to happen on Windows PowerShell 5.1: one member whose account
    # has gone and the whole call fails.
    foreach ($m in $list) { if (-not $m.name -and (Test-Fault 'groupmember-throw')) { throw (New-Object System.InvalidOperationException 'Failed to compare two elements in the array. (stub)') } }
    return @($list | ForEach-Object { New-Object PSObject -Property @{ SID = $_.sid; Name = $_.name; ObjectClass = $_.kind } })
  }
}
# Understands what the collector's questions use: a provider name, event
# numbers, "on or after" a time, and a list of logon types. Newest first, as
# on Windows, unless -Oldest. -ListLog says whether a log exists.
function global:Get-WinEvent { [CmdletBinding()] param([string]$LogName, [string]$ListLog, [string]$FilterXPath, [int]$MaxEvents = 0, [switch]$Oldest)
  $name = $LogName; if ($ListLog) { $name = $ListLog }
  foreach ($f in $global:TmFaults) {
    if ($f -eq ('winevent-throw:' + $name)) { throw (New-Object System.InvalidOperationException 'The event log could not be read. (stub)') }
    if ($f -eq ('winevent-denied:' + $name)) { throw (New-Object System.UnauthorizedAccessException 'Attempted to perform an unauthorized operation. (stub)') }
  }
  if (-not $global:TmFake.Logs.ContainsKey($name)) { Stop-NotFound $PSCmdlet 'NoMatchingLogsFound' 'There is not an event log on the localhost computer that matches.' }
  if ($ListLog) { return (New-Object PSObject -Property @{ LogName = $name; IsEnabled = [bool]$global:TmFake.Logs[$name].Enabled }) }
  $prov = $null; $since = $null
  if ($FilterXPath -match "Provider\[@Name='([^']+)'\]") { $prov = $Matches[1] }
  $ids = @([regex]::Matches("$FilterXPath", 'EventID=(\d+)') | ForEach-Object { [int]$_.Groups[1].Value })
  $types = @([regex]::Matches("$FilterXPath", "Data\[@Name='LogonType'\]='(\d+)'") | ForEach-Object { $_.Groups[1].Value })
  if ($FilterXPath -match "SystemTime>='([^']+)'") { $since = [DateTime]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal') }
  $hits = @($global:TmFake.Events.ToArray() | Where-Object {
    $_.Log -eq $name -and (-not $prov -or $_.ProviderName -eq $prov) -and ($ids.Count -eq 0 -or $ids -contains $_.Id) -and
    ($null -eq $since -or $_.TimeCreated.ToUniversalTime() -ge $since) -and
    ($types.Count -eq 0 -or $_.Id -eq 4648 -or $types -contains $_.FakeLogonType)
  } | Sort-Object TimeCreated -Descending:(-not $Oldest))
  if ($hits.Count -eq 0) { Stop-NotFound $PSCmdlet 'NoMatchingEventsFound' 'No events were found that match the specified selection criteria.' }
  if ($MaxEvents -gt 0 -and $hits.Count -gt $MaxEvents) { $hits = @($hits[0..($MaxEvents - 1)]) }
  return $hits
}

# ---------- The native seams, swapped by alias ----------
function global:Get-StubRegKeyTime { param($key)
  if ((Test-Fault 'regtime-broken') -or $null -eq $key) { return $null }
  return [DateTime]::SpecifyKind($global:TmFake.Reg[$key.FakeKey].LastWrite.ToUniversalTime(), 'Utc')
}
function global:Test-StubIsAdmin { return (-not (Test-Fault 'not-admin')) }
function global:Get-StubCurrentSid { return $global:TmFake.CurrentSid }
function global:Resolve-StubSidName { param([string]$sid)
  if ($global:TmFake.SidNames.ContainsKey($sid)) { return $global:TmFake.SidNames[$sid] }
  return $null
}
function global:Get-StubGroupMembersAdsi { param([string]$groupSid)
  if (Test-Fault 'adsi-throw') { throw (New-Object System.Runtime.InteropServices.COMException 'The group name could not be found. (stub)') }
  if (-not $global:TmFake.Groups.ContainsKey($groupSid)) { return @() }
  return @($global:TmFake.Groups[$groupSid].ToArray() | ForEach-Object { @{ sid = $_.sid; name = $(if ($_.name) { $_.name } else { $_.sid }); kind = $_.kind } })
}
function global:Invoke-StubAuditpol { return @{ exit = $global:TmFake.Auditpol.exit; lines = @($global:TmFake.Auditpol.lines) } }
function global:Read-StubFileHead { param([string]$path, [int]$maxBytes)
  $e = Get-FakeEntry $path
  if (-not $e -or $e.IsDir) { throw (New-Object System.IO.FileNotFoundException 'Could not find the file. (stub)') }
  if ($e.Unreadable) { throw (New-Object System.IO.IOException 'The process cannot access the file because it is being used by another process. (stub)') }
  $b = [byte[]]$e.Bytes
  $cut = $false
  if ($b.Length -gt $maxBytes) {
    $head = New-Object byte[] $maxBytes
    [Array]::Copy($b, $head, $maxBytes)
    $b = $head; $cut = $true
  }
  return @{ bytes = $b; cut = $cut; length = [long]$e.Length }
}
Set-Alias -Scope Global -Name Get-TmRegKeyTime -Value Get-StubRegKeyTime
Set-Alias -Scope Global -Name Test-TmIsAdmin -Value Test-StubIsAdmin
Set-Alias -Scope Global -Name Get-TmCurrentSid -Value Get-StubCurrentSid
Set-Alias -Scope Global -Name Resolve-TmSidName -Value Resolve-StubSidName
Set-Alias -Scope Global -Name Get-TmGroupMembersAdsi -Value Get-StubGroupMembersAdsi
Set-Alias -Scope Global -Name Invoke-TmAuditpol -Value Invoke-StubAuditpol
Set-Alias -Scope Global -Name Read-TmFileHead -Value Read-StubFileHead
