# TM Toolset - Scam recovery: runs act.ps1 against the fake Windows.
# TEST CODE, never shipped and never run by the app.
#
#   pwsh -NoProfile -File harness.ps1 -Script <act.ps1> -Cases <in.json> -Out <out.json>
#   pwsh -NoProfile -File harness.ps1 -Script <act.ps1> -Clm      (request in TM_SCAM_ACTION)
#
# Cases: a JSON list of { name, requestText, state, faults }. Each case runs
# act.ps1 once, in this one PowerShell process (so a whole batch costs one
# start-up), with:
#   - requestText in TM_SCAM_ACTION, exactly as main passes it;
#   - state as the fake PC (stubs.ps1), parsed with System.Text.Json so no
#     text is turned into a date;
#   - faults as the list of seams that fail.
# Out: a JSON list of { name, stdout, stderr, exit, state, log }, where state
# is the fake PC as the run left it.
param([Parameter(Mandatory = $true)][string]$Script, [string]$Cases, [string]$Out, [switch]$Clm)

$ErrorActionPreference = 'Stop'

$envs = @{
  SystemRoot = 'C:\Windows'; windir = 'C:\Windows'; SystemDrive = 'C:'; ProgramData = 'C:\ProgramData'; ALLUSERSPROFILE = 'C:\ProgramData'
  ProgramFiles = 'C:\Program Files'; 'ProgramFiles(x86)' = 'C:\Program Files (x86)'; ProgramW6432 = 'C:\Program Files'
  PUBLIC = 'C:\Users\Public'; COMPUTERNAME = 'DESKTOP-7Q2K'; PROCESSOR_ARCHITECTURE = 'AMD64'; PROCESSOR_ARCHITEW6432 = $null
}
foreach ($n in @($envs.Keys)) { [Environment]::SetEnvironmentVariable($n, $envs[$n]) }

if ($Clm) {
  $ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'
  & $Script
  exit $LASTEXITCODE
}

. (Join-Path $PSScriptRoot 'stubs.ps1')

function ConvertFrom-Element { param([System.Text.Json.JsonElement]$e)
  switch ($e.ValueKind) {
    'Object' { $o = [ordered]@{}; foreach ($p in $e.EnumerateObject()) { $o[$p.Name] = ConvertFrom-Element $p.Value }; return $o }
    'Array' { $l = New-Object System.Collections.ArrayList; foreach ($x in $e.EnumerateArray()) { [void]$l.Add((ConvertFrom-Element $x)) }; return ,$l }
    'String' { return $e.GetString() }
    'Number' { $n = [long]0; if ($e.TryGetInt64([ref]$n)) { return $n }; return $e.GetDouble() }
    'True' { return $true }
    'False' { return $false }
    default { return $null }
  }
}

$doc = [System.Text.Json.JsonDocument]::Parse([IO.File]::ReadAllText($Cases))
$results = New-Object System.Collections.ArrayList
$origOut = [Console]::Out
$origErr = [Console]::Error
foreach ($c in $doc.RootElement.EnumerateArray()) {
  $case = ConvertFrom-Element $c
  $global:Fake = $case['state']
  $global:FakeFaults = @($case['faults'])
  $global:FakeCounts = @{}
  $global:FakeLog = New-Object System.Collections.ArrayList
  [Environment]::SetEnvironmentVariable('TM_SCAM_ACTION', [string]$case['requestText'])
  $so = New-Object IO.StringWriter
  $se = New-Object IO.StringWriter
  [Console]::SetOut($so)
  [Console]::SetError($se)
  $global:LASTEXITCODE = $null
  try {
    & $Script
    $code = $LASTEXITCODE
  } catch {
    $se.WriteLine('@@HARNESS@@ ' + $_.Exception.Message)
    $code = 99
  } finally {
    [Console]::SetOut($origOut)
    [Console]::SetError($origErr)
  }
  if ($null -eq $code) { $code = 0 }
  [void]$results.Add([ordered]@{ name = $case['name']; stdout = $so.ToString(); stderr = $se.ToString(); exit = $code; state = $global:Fake; log = @($global:FakeLog.ToArray()) })
}
[IO.File]::WriteAllText($Out, (ConvertTo-Json -InputObject @($results.ToArray()) -Depth 64 -Compress))
