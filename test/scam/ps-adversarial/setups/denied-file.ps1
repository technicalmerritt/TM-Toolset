# ADV-04. A program file that is there (Test-Path says so) but whose details
# Windows will not give: Get-Item throws "access denied". The fake PC already
# has Supremo.exe in Downloads, running, and named by a start-up shortcut.
$global:TmFake.Fs[($Prof + '\Downloads\Supremo.exe').ToLowerInvariant()].Deny = $true
