# TM Toolset - Debloat: uninstall one app. appx = silent (+ provisioned removal
# so it won't come back for new users). win32 = silent via msiexec where possible,
# else launches the vendor uninstaller. Streams output. ASCII-only.
param([string]$Kind = '', [string]$Key = '')

$ErrorActionPreference = 'Continue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + (("" + $m) -replace '[^\x20-\x7E]', ' ')) } catch { } }
trap {
  $e = [ordered]@{ ok = $false; error = (("" + $_.Exception.Message) -replace '[^\x20-\x7E]', ' ') }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}
# Split an UninstallString into the program and its arguments. A quoted
# "C:\...\x.exe" <args> wins. Unquoted paths often contain spaces
# (C:\Program Files\Vendor\uninstall.exe /S), so each place where ".exe" ends a
# word is tried in turn and the first one that is a real file is used. Only when
# none exists does it fall back to splitting at the first space.
function Split-UninstallCommand {
  param([string]$cmd)
  $r = @{ exe = ''; rest = '' }
  if ($cmd -match '^\s*"([^"]+)"\s*(.*)$') { $r.exe = $Matches[1]; $r.rest = $Matches[2]; return $r }
  foreach ($m in [regex]::Matches($cmd, '(?i)\.exe(?=\s|$)')) {
    $cand = $cmd.Substring(0, $m.Index + 4).Trim()
    $isFile = $false
    try { $isFile = [bool](Test-Path -LiteralPath $cand -PathType Leaf -ErrorAction Stop) } catch { $isFile = $false }
    if ($isFile) { $r.exe = $cand; $r.rest = $cmd.Substring($m.Index + 4).Trim(); return $r }
  }
  if ($cmd -match '^\s*(\S+)\s*(.*)$') { $r.exe = $Matches[1]; $r.rest = $Matches[2] }
  return $r
}

$out = [ordered]@{ ok = $false; kind = $Kind }
if (-not $Key) { $out.error = 'no-key'; ($out | ConvertTo-Json -Compress); exit 0 }

if ($Kind -eq 'appx') {
  Step "Removing app package: $Key"
  # -AllUsers removes it from every profile (not just the elevated account's),
  # matching the all-users listing; the provisioned-copy removal below then stops
  # it reinstalling for new users. Requires administrator rights.
  Remove-AppxPackage -Package $Key -AllUsers -ErrorAction Stop
  try {
    $prov = Get-AppxProvisionedPackage -Online -ErrorAction SilentlyContinue | Where-Object { $_.PackageName -eq $Key }
    if ($prov) { Step 'Removing the provisioned copy (stops it reinstalling for new users)...'; Remove-AppxProvisionedPackage -Online -PackageName $Key -ErrorAction SilentlyContinue | Out-Null }
  } catch { }
  $out.ok = $true
  Step 'Done.'
  ($out | ConvertTo-Json -Compress); exit 0
}

if ($Kind -eq 'win32') {
  $cmd = ''
  foreach ($base in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')) {
    $rp = Join-Path $base $Key
    # -LiteralPath: the key name is used exactly as given, never as a wildcard.
    if (Test-Path -LiteralPath $rp) {
      $ip = Get-ItemProperty -LiteralPath $rp -ErrorAction SilentlyContinue
      if ($ip.QuietUninstallString) { $cmd = "$($ip.QuietUninstallString)" }
      elseif ($ip.UninstallString) { $cmd = "$($ip.UninstallString)" }
      break
    }
  }
  if (-not $cmd) { $out.error = 'not-found'; ($out | ConvertTo-Json -Compress); exit 0 }

  $code = 0
  if ($cmd -match 'msiexec') {
    $g = [regex]::Match($cmd, '\{[0-9A-Fa-f\-]+\}').Value
    if ($g) {
      Step "msiexec /x $g /quiet /norestart"
      $p = Start-Process 'msiexec.exe' -ArgumentList @('/x', $g, '/quiet', '/norestart') -Wait -PassThru
      $code = $p.ExitCode
    } else {
      Step "Running: $cmd"
      $p = Start-Process 'cmd.exe' -ArgumentList @('/c', $cmd) -Wait -PassThru
      $code = $p.ExitCode
    }
  } else {
    # Split the UninstallString into its executable and the remaining arguments
    # and launch the exe directly. Going through cmd.exe /c re-parses the whole
    # string a second time, which mangles paths or args containing spaces, quotes
    # or shell metacharacters. See Split-UninstallCommand for how the program is
    # found. cmd /c is kept only if we cannot isolate an executable at all.
    $parts = Split-UninstallCommand $cmd
    $exe = $parts.exe; $rest = $parts.rest
    if ($exe) {
      Step "Launching uninstaller (may show its own window): $exe"
      if ($rest -and $rest.Trim()) { $p = Start-Process -FilePath $exe -ArgumentList $rest -Wait -PassThru }
      else { $p = Start-Process -FilePath $exe -Wait -PassThru }
      $code = $p.ExitCode
    } else {
      Step "Launching uninstaller (may show its own window): $cmd"
      $p = Start-Process 'cmd.exe' -ArgumentList @('/c', $cmd) -Wait -PassThru
      $code = $p.ExitCode
    }
  }
  if ($null -eq $code) { $code = 0 }
  $out.exitCode = $code
  $out.ok = ($code -eq 0 -or $code -eq 3010 -or $code -eq 1605)
  $out.restartRecommended = ($code -eq 3010)
  Step 'Finished.'
  ($out | ConvertTo-Json -Compress); exit 0
}

$out.error = 'unknown-kind'
($out | ConvertTo-Json -Compress)
