# PS-01, the service caller. The program behind a service is there (Test-Path
# says so) but Windows will not give its details: Get-Item throws "access
# denied". The fake PC already has the Supremo service and its program.
$global:TmFake.Fs['c:\program files (x86)\supremo\supremoservice.exe'].Deny = $true
