# TM Toolset - Issue Scanner tests: runs a scanner script against the fake Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <collect.ps1|surface.ps1> [-Fixture home-pc]
#
# TM_STUB_FAULTS is a comma-separated list that bends the fake PC:
#   <Command>=<fault>      missing, denied, unsupported, hang, slow:<ms>, fail
#   cim:<Class>=<Code>     that CIM class fails with the named CIM error
#                          (AccessDenied, NotSupported ...), or hang:<ms>
#   reg-deny:<key>         reading that registry key (and below) is refused
#   reg-remove:<key>       that registry key (and below) is not there
#   fake:<name>=<value>    a simple value of the fake PC (ImageState, SecureBoot ...)
#   set:<Name>=<number>    runs a COPY of the script with that number at its
#                          top changed, so a time limit can be reached quickly
#   <word>                 a named change made by the fixture (see fixtures/)
# TM_STUB_DUMP=<file>     writes the fakes' call log there after the run
param([Parameter(Mandatory = $true)][string]$Script, [string]$Fixture = 'home-pc')

$ErrorActionPreference = 'Stop'
if ($Fixture -notmatch '^[a-z0-9-]+$') { throw 'Fixture names are lower-case letters, digits and hyphens.' }

# What this PC's environment would say on Windows.
$envs = @{
  SystemRoot = 'C:\Windows'; windir = 'C:\Windows'; SystemDrive = 'C:'; ProgramData = 'C:\ProgramData'; ALLUSERSPROFILE = 'C:\ProgramData'
  ProgramFiles = 'C:\Program Files'; 'ProgramFiles(x86)' = 'C:\Program Files (x86)'; ProgramW6432 = 'C:\Program Files'
  PUBLIC = 'C:\Users\Public'; COMPUTERNAME = 'DESKTOP-7Q2K'; USERNAME = 'Alex Rowan'; USERPROFILE = 'C:\Users\Alex Rowan'
  APPDATA = 'C:\Users\Alex Rowan\AppData\Roaming'; LOCALAPPDATA = 'C:\Users\Alex Rowan\AppData\Local'
  TEMP = 'C:\Users\Alex Rowan\AppData\Local\Temp'; TMP = 'C:\Users\Alex Rowan\AppData\Local\Temp'
}
foreach ($n in @($envs.Keys)) { [Environment]::SetEnvironmentVariable($n, $envs[$n]) }

$StubsPath = Join-Path $PSScriptRoot 'stubs.ps1'
. $StubsPath
$global:TmFake = New-FakeWindows

$global:TmFaults = @("$env:TM_STUB_FAULTS" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
function Test-Fault { param([string]$Name) return ($global:TmFaults -contains $Name) }

. (Join-Path (Join-Path $PSScriptRoot 'fixtures') ($Fixture + '.ps1'))

# ---------- Faults ----------
$text = $null
foreach ($f in $global:TmFaults) {
  if ($f -match '^set:([A-Za-z]+)=(-?\d+)$') {
    if ($null -eq $text) { $text = Microsoft.PowerShell.Management\Get-Content -LiteralPath $Script -Raw }
    $before = $text
    $text = [regex]::Replace($text, '(?m)^(\$' + $Matches[1] + '\s+= )\d+', ('${1}' + $Matches[2]))
    if ($text -ceq $before) { throw ('The harness found nothing to change for ' + $f) }
  }
  elseif ($f -match '^cim:([A-Za-z_0-9]+)=(.+)$') { $global:TmFake.CimFault[$Matches[1]] = $Matches[2] }
  elseif ($f -match '^reg-deny:(.+)$') { [void]$global:TmFake.RegDeny.Add((ConvertTo-FakeKey $Matches[1]).ToLowerInvariant()) }
  elseif ($f -match '^reg-remove:(.+)$') { Remove-FakeKey $Matches[1] }
  elseif ($f -match '^fake:([A-Za-z]+)=(.*)$') {
    $v = $Matches[2]
    if ($v -eq 'true') { $v = $true } elseif ($v -eq 'false') { $v = $false } elseif ($v -eq 'null') { $v = $null }
    $global:TmFake[$Matches[1]] = $v
  }
  elseif ($f -match '^([A-Za-z-]+)=(.+)$') { $global:TmFake.Faults[$Matches[1]] = $Matches[2] }
}
$Copy = $null
if ($null -ne $text) {
  $Copy = Join-Path ([IO.Path]::GetTempPath()) ('tm-scanner-' + [Guid]::NewGuid().ToString('N') + '.ps1')
  [IO.File]::WriteAllText($Copy, $text)
  $Script = $Copy
}

# ---------- The collector's seams ----------
# An alias wins over a function, so these replace the collector's own
# functions of the same name with the fakes in stubs.ps1.
function New-FakeRunspace {
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $rs.SessionStateProxy.SetVariable('TmFake', $global:TmFake)
  $ps = [powershell]::Create()
  $ps.Runspace = $rs
  [void]$ps.AddScript(('. ''' + $StubsPath.Replace("'", "''") + ''''), $false)
  [void]$ps.Invoke()
  $ps.Dispose()
  $global:TmFake.Runspaces = $global:TmFake.Runspaces + 1
  return $rs
}
Set-Alias -Name New-TmRunspace -Value New-FakeRunspace -Scope Global
Set-Alias -Name Get-RegValues -Value Get-FakeRegValues -Scope Global
Set-Alias -Name Get-RegSubKeys -Value Get-FakeRegSubKeys -Scope Global
Set-Alias -Name Get-MySid -Value Get-FakeMySid -Scope Global
Set-Alias -Name Test-IsAdmin -Value Test-FakeIsAdmin -Scope Global
Set-Alias -Name Test-Folder -Value Test-FakeFolder -Scope Global
Set-Alias -Name Get-Children -Value Get-FakeChildren -Scope Global
Set-Alias -Name Get-HostsText -Value Get-FakeHostsText -Scope Global
Set-Alias -Name Invoke-Native -Value Invoke-FakeNative -Scope Global
# The collector ends its own process once its answer is written, when it gave
# up on a read. Here that is only noted, so the call log can still be saved;
# the harness then ends the process the same way at its own last line.
function Stop-FakeNow { [void]$global:TmFake.Calls.Add('Stop-Now') }
Set-Alias -Name Stop-Now -Value Stop-FakeNow -Scope Global

& $Script
$code = $LASTEXITCODE
if ($env:TM_STUB_DUMP) {
  $dump = @{ calls = @($global:TmFake.Calls.ToArray()); runspaces = $global:TmFake.Runspaces }
  [IO.File]::WriteAllText($env:TM_STUB_DUMP, ($dump | Microsoft.PowerShell.Utility\ConvertTo-Json -Depth 4 -Compress))
}
if ($Copy) { Microsoft.PowerShell.Management\Remove-Item -LiteralPath $Copy -Force -ErrorAction SilentlyContinue }
if ($null -eq $code) { $code = 0 }
try { [Console]::Out.Flush(); [Console]::Error.Flush() } catch { }
[Environment]::Exit($code)
