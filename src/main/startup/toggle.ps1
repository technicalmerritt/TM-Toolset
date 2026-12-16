# TM Toolset - enable/disable a single startup item.
# Receives a base64-encoded JSON item (+ enable flag) and makes the change the
# same way Task Manager does (reversible). Machine-wide items need admin.

param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

# Always export a .reg backup of a key before we change it.
function Backup-RegKey {
  param($psKey)
  try {
    $regKey = $psKey -replace '^HKLM:\\', 'HKLM\' -replace '^HKCU:\\', 'HKCU\' -replace '^Registry::HKEY_USERS\\', 'HKU\'
    $dir = Join-Path $env:USERPROFILE 'Documents\TM Toolset Backups\Registry'
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $safe = ($regKey -replace '[\\:><|]', '_')
    $file = Join-Path $dir "$safe-$stamp.reg"
    & reg.exe export "$regKey" "$file" /y 2>$null | Out-Null
  } catch { }
}

function Set-Approved {
  param($approvedKey, $valueName, [bool]$enable)
  Backup-RegKey $approvedKey
  if (-not (Test-Path $approvedKey)) { New-Item -Path $approvedKey -Force | Out-Null }
  $bytes = New-Object byte[] 12
  $bytes[0] = $(if ($enable) { 2 } else { 3 })
  New-ItemProperty -Path $approvedKey -Name $valueName -Value $bytes -PropertyType Binary -Force | Out-Null
}

# Another Windows account's hive (an entry from list.ps1 that carries its SID).
# Only a real user SID is accepted, and only while that account's hive is loaded.
function UserHive {
  param([string]$sid)
  if ("$sid" -notmatch '^S-1-(5-21|12-1)-[0-9-]+$') { throw 'Unknown Windows account.' }
  $root = "Registry::HKEY_USERS\$sid"
  if (-not (Test-Path -LiteralPath $root)) { throw 'That Windows account is not signed in, so its start-up items cannot be changed from here. Sign in as that account and switch the item off there, or use Task Manager.' }
  return $root
}

try {
  $json = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload))
  $it = $json | ConvertFrom-Json
  $enable = [bool]$it.enable

  switch ($it.type) {
    'Registry' {
      $key = "$($it.regHive)|$($it.regBit)"
      $approved = switch ($key) {
        'HKCU|64' { 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' }
        'HKLM|64' { 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' }
        'HKLM|32' { 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32' }
        'HKU|64'  { (UserHive "$($it.regSid)") + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' }
        default   { throw 'Unknown registry location.' }
      }
      Set-Approved $approved $it.regValue $enable
    }
    'Startup folder' {
      $approved = if ($it.folderScope -eq 'User' -and "$($it.folderSid)") {
        (UserHive "$($it.folderSid)") + '\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
      } elseif ($it.folderScope -eq 'User') {
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
      } else {
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
      }
      Set-Approved $approved $it.folderFile $enable
    }
    'Scheduled task' {
      if ($enable) { Enable-ScheduledTask -TaskName $it.taskName -TaskPath $it.taskPath -ErrorAction Stop | Out-Null }
      else { Disable-ScheduledTask -TaskName $it.taskName -TaskPath $it.taskPath -ErrorAction Stop | Out-Null }
    }
    default { throw "Unknown item type: $($it.type)" }
  }

  [ordered]@{ ok = $true } | ConvertTo-Json -Compress
} catch {
  [ordered]@{ ok = $false; message = "$($_.Exception.Message)" } | ConvertTo-Json -Compress
}
