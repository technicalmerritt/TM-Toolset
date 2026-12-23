# Runs events.ps1 against made-up event logs (TM_STUB_EVENTS, a JSON file), away
# from Windows. Get-WinEvent here works out the script's real query with .NET's own
# XPath, so a wrong query fails the tests. It is stricter than nothing, but it is
# not Windows: see FOLLOWUPS.md for what still needs a real PC.
param([string]$Script)
$fx = [IO.File]::ReadAllText($env:TM_STUB_EVENTS) | ConvertFrom-Json
$global:StubNow = Get-Date
$n = 100000
$global:StubEvents = @(foreach ($f in $fx.events) {
  $n--
  $t = $global:StubNow.AddMinutes(-1 * $f.ago)
  $d = @($f.data | Where-Object { $null -ne $_ })
  $x = New-Object xml
  $esc = { param($s) [Security.SecurityElement]::Escape([string]$s) }
  $x.LoadXml('<Event><System><Provider Name="' + (& $esc $f.src) + '"/><EventID>' + $f.id + '</EventID><Level>' + $f.level + '</Level></System><EventData>' + (($d | ForEach-Object { '<Data>' + (& $esc $_) + '</Data>' }) -join '') + '</EventData></Event>')
  [pscustomobject]@{ Log = $f.log; Level = $f.level; Xml = $x.CreateNavigator()
    Id = $f.id; ProviderName = $f.src; RecordId = $n; TimeCreated = $t; Message = $f.msg
    Properties = @($d | ForEach-Object { [pscustomobject]@{ Value = $_ } }) }
})
$global:StubEvents = @($global:StubEvents | Sort-Object TimeCreated -Descending)

function Test-StubPath($ev, [string]$path) {
  # Windows allows about 20 conditions in one Select; past that it refuses the query.
  if ([regex]::Matches($path, '!?[<>]?=').Count -gt 20) { throw 'The specified query is invalid' }
  # Times are compared as dates on Windows; plain XPath 1.0 would compare numbers.
  $ok = $true
  $m = [regex]::Match($path, "TimeCreated\[@SystemTime>='([^']+)'\]")
  if ($m.Success) {
    $from = [datetime]::Parse($m.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture, 'AdjustToUniversal')
    $ok = $ev.TimeCreated.ToUniversalTime() -ge $from
    $path = $path.Replace($m.Value, 'true()')
  }
  return ($ok -and $null -ne $ev.Xml.SelectSingleNode($path))
}
# An error from finding an event's wording, as opposed to one from reading the log.
class StubWordingError : Exception {
  StubWordingError() : base('The message resource is present but the message was not found') { }
  [string] get_StackTrace() { return '   at System.Diagnostics.Eventing.Reader.EventLogRecord.FormatDescription()' }
}
function Get-WinEvent {
  [CmdletBinding()] param([xml]$FilterXml, [hashtable]$FilterHashtable, [int]$MaxEvents)
  if ($env:TM_STUB_CALLS) { [IO.File]::AppendAllText($env:TM_STUB_CALLS, $(if ($FilterXml) { $FilterXml.OuterXml } else { 'HASHTABLE ' + $FilterHashtable.LogName }) + "`n") }
  if ($env:TM_STUB_FAULT -eq 'service') { Write-Error -Message 'The event log service is unavailable.' -ErrorId 'ServiceDown'; return }
  if ($FilterXml -and $env:TM_STUB_FAULT -eq 'xml') { throw 'The specified query is invalid' }
  # The faults that hit one log only: 'app' (cannot be read), 'part' and 'apppart' (some
  # events, then a read error), 'wording' (every event has no message).
  $log = $(if ($FilterXml) { $FilterXml.QueryList.Query.Path } else { $FilterHashtable.LogName })
  if ($env:TM_STUB_FAULT -eq 'app' -and $log -eq 'Application') { Write-Error -Message 'Access is denied' -ErrorId 'Access is denied'; return }
  $part = ($env:TM_STUB_FAULT -eq 'part' -and $log -eq 'System') -or ($env:TM_STUB_FAULT -eq 'apppart' -and $log -eq 'Application')
  $got = 0
  foreach ($ev in $global:StubEvents) {
    if ($FilterXml) {
      $q = $FilterXml.QueryList.Query
      $hit = $false
      foreach ($s in $q.SelectNodes('Select')) { if ($ev.Log -eq $s.GetAttribute('Path') -and (Test-StubPath $ev $s.InnerText)) { $hit = $true; break } }
      if ($hit) { foreach ($s in $q.SelectNodes('Suppress')) { if (Test-StubPath $ev $s.InnerText) { $hit = $false; break } } }
      if (-not $hit) { continue }
    } elseif ($ev.Log -ne $FilterHashtable.LogName -or $ev.Level -notin $FilterHashtable.Level -or $ev.TimeCreated -lt $FilterHashtable.StartTime) { continue }
    if ($env:TM_STUB_FAULT -eq 'wording') { $x = New-Object StubWordingError; Write-Error -Exception $x -ErrorId $x.Message }
    $ev; $got++
    if ($got -ge $MaxEvents) { return }
  }
  if ($got -and $part) { Write-Error -Message 'The event log file is corrupted' -ErrorId 'The event log file is corrupted' }
  if (-not $got) { Write-Error -Message 'No events were found that match the specified selection criteria.' -ErrorId 'NoMatchingEventsFound' }
}
function Test-Path { [CmdletBinding()] param([string]$LiteralPath)
  if ($env:TM_STUB_SAFE -eq 'unread') { throw 'no access' }
  if ($LiteralPath -like '*\SafeBoot\Option') { return [bool]($env:TM_STUB_SAFE -in '1', '2') }
  return $true
}
function Get-ItemProperty { [CmdletBinding()] param([string]$LiteralPath) return [pscustomobject]@{ OptionValue = [int]$env:TM_STUB_SAFE } }
& $Script
