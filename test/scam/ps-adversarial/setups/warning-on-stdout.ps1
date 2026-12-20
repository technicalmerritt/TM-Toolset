# ADV-01. A cmdlet that writes a WARNING. Real cmdlets do this now and then
# (a slow WMI provider, a module that is being retired). PowerShell's host
# writes a warning to STDOUT when the script is run with -File, so the text
# lands in front of the collector's JSON. This one holds a brace, as a
# provider message quoting a class path or a GUID would.
$global:AdvInnerCim = ${function:global:Get-CimInstance}
function global:Get-CimInstance {
  Write-Warning 'The WMI provider answered slowly, class {Win32_OperatingSystem}. (stub)'
  & $global:AdvInnerCim @args
}
