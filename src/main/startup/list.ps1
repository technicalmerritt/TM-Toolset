# TM Toolset - enumerate ALL startup items (read-only).
# Registry Run keys, Startup folders, and logon/boot scheduled tasks, each with
# its enabled/disabled state and the identifiers needed to toggle it.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
trap { try { [Console]::Error.WriteLine('@@FATAL@@' + $_.Exception.Message) } catch { }; exit 1 }

# Pull the executable path out of a Run command / task action line.
function Get-ExePath {
  param([string]$cmd)
  $c = "$cmd".Trim()
  if ($c.Length -eq 0) { return '' }
  if ($c.StartsWith('"')) { $e = $c.IndexOf('"', 1); if ($e -gt 1) { return $c.Substring(1, $e - 1) } }
  $m = [regex]::Match($c, '^(.*?\.exe)(\s|$)', 'IgnoreCase')
  if ($m.Success) { return $m.Groups[1].Value }
  $sp = $c.IndexOf(' '); if ($sp -gt 0) { return $c.Substring(0, $sp) }
  return $c
}

# Windows records enable/disable state (as Task Manager does) in StartupApproved.
# First byte: even (2/6) = enabled, odd (3) = disabled. No entry = enabled.
function Get-ApprovedState {
  param($approvedKey, $valueName)
  try {
    $v = (Get-ItemProperty -Path $approvedKey -Name $valueName -ErrorAction SilentlyContinue).$valueName
    if ($null -eq $v) { return $true }
    return (($v[0] -band 1) -eq 0)
  } catch { return $true }
}

# Every Windows account on this PC, not only the admin account running the
# app. A customer with a standard account is often elevated with a separate
# admin, and then HKCU and $env:APPDATA are the admin's, not the customer's.
# Registry checks read each loaded user hive under HKEY_USERS (as privacy.ps1
# does); file checks read each profile folder. The running account comes first.
# Local and Microsoft accounts have S-1-5-21 SIDs; work accounts on a PC joined
# to Microsoft Entra ID (Azure AD) have S-1-12-1 SIDs.
function Get-UserAccounts {
  $me = ''
  try { $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value } catch { $me = '' }
  $loaded = @{}
  foreach ($k in @(Get-ChildItem 'Registry::HKEY_USERS' -ErrorAction SilentlyContinue)) {
    $sid = "$($k.PSChildName)"
    if ($sid -match '^S-1-(5-21|12-1)-[0-9-]+$') { $loaded[$sid] = $true }
  }
  $list = @()
  foreach ($p in @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList' -ErrorAction SilentlyContinue)) {
    $sid = "$($p.PSChildName)"
    if ($sid -notmatch '^S-1-(5-21|12-1)-[0-9-]+$') { continue }
    $dir = "$((Get-ItemProperty -LiteralPath $p.PSPath -Name ProfileImagePath -ErrorAction SilentlyContinue).ProfileImagePath)"
    if (-not $dir) { continue }
    $dir = [Environment]::ExpandEnvironmentVariables($dir)
    $hive = $null
    if ($sid -eq $me) { $hive = 'HKCU:' } elseif ($loaded.ContainsKey($sid)) { $hive = "Registry::HKEY_USERS\$sid" }
    $list += New-Object PSObject -Property @{ sid = $sid; name = (Split-Path -Path $dir -Leaf); home = $dir; hive = $hive; me = ($sid -eq $me) }
  }
  $mine = @($list | Where-Object { $_.me })
  if (-not $mine.Count) {
    $myName = "$env:USERNAME"; if (-not $myName) { $myName = 'this account' }
    $mine = @(New-Object PSObject -Property @{ sid = $me; name = $myName; home = "$env:USERPROFILE"; hive = 'HKCU:'; me = $true })
  }
  return @($mine + @($list | Where-Object { -not $_.me }))
}

$accounts = @(Safe { Get-UserAccounts })
if (-not $accounts.Count) { $accounts = @(New-Object PSObject -Property @{ sid = ''; name = "$env:USERNAME"; home = "$env:USERPROFILE"; hive = 'HKCU:'; me = $true }) }

$items = @()

# ---------- Registry Run keys ----------
# One Run key per Windows account with a loaded hive. Another account's entries
# carry its SID so toggle.ps1 switches them in that account's own hive.
$runKeys = @()
foreach ($a in $accounts) {
  if (-not $a.hive) { continue }
  if ($a.me) {
    $runKeys += @{ hive = 'HKCU'; bit = '64'; path = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; approved = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'; scope = 'User'; sid = ''; account = "$($a.name)" }
  } else {
    $runKeys += @{ hive = 'HKU'; bit = '64'; path = "$($a.hive)\SOFTWARE\Microsoft\Windows\CurrentVersion\Run"; approved = "$($a.hive)\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"; scope = 'User'; sid = "$($a.sid)"; account = "$($a.name)" }
  }
}
$runKeys += @(
  @{ hive = 'HKLM'; bit = '64'; path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run';                 approved = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run';   scope = 'Machine' },
  @{ hive = 'HKLM'; bit = '32'; path = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run';     approved = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32'; scope = 'Machine' }
)
foreach ($rk in $runKeys) {
  $p = Get-ItemProperty -Path $rk.path -ErrorAction SilentlyContinue
  if ($p) {
    # Leave out only the five properties PowerShell adds itself. A real start-up
    # entry whose name happens to begin with "PS" must still be listed.
    $p.PSObject.Properties | Where-Object { @('PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider') -notcontains $_.Name } | ForEach-Object {
      $suffix = ''
      if ($rk.bit -eq '32') { $suffix = ' (32-bit)' }
      $hiveId = $rk.hive
      $where = "$($rk.hive)\...\Run$suffix"
      if ($rk.hive -eq 'HKU') { $hiveId = "HKU:$($rk.sid)"; $where = "Account $($rk.account)\...\Run" }
      elseif ($rk.hive -eq 'HKCU') { $where = "HKCU (account $($rk.account))\...\Run" }
      $e = [ordered]@{
        id       = "reg|$hiveId|$($rk.bit)|$($_.Name)"
        name     = "$($_.Name)"
        type     = 'Registry'
        command  = "$($_.Value)"
        location = $where
        scope    = $rk.scope
        enabled  = (Get-ApprovedState $rk.approved "$($_.Name)")
        regHive  = $rk.hive
        regBit   = $rk.bit
        regValue = "$($_.Name)"
      }
      if ($rk.hive -eq 'HKU') { $e.regSid = $rk.sid }
      $items += $e
    }
  }
}

# ---------- Startup folders ----------
# Every account's own Startup folder. Its on/off state lives in that account's
# hive, so an account whose hive is not loaded is listed as on and cannot be
# switched here (sign in as that account, or use Task Manager there).
$folders = @()
foreach ($a in $accounts) {
  if (-not $a.home) { continue }
  $fp = Join-Path $a.home 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  if ($a.me) { $folders += @{ scope = 'User'; key = 'User'; path = $fp; approved = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'; sid = ''; account = "$($a.name)" } }
  elseif ($a.hive) { $folders += @{ scope = 'User'; key = "User:$($a.sid)"; path = $fp; approved = "$($a.hive)\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder"; sid = "$($a.sid)"; account = "$($a.name)" } }
  else { $folders += @{ scope = 'User'; key = "User:$($a.sid)"; path = $fp; approved = $null; sid = "$($a.sid)"; account = "$($a.name)" } }
}
$folders += @{ scope = 'Machine'; key = 'Machine'; path = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Startup"; approved = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'; sid = ''; account = '' }
foreach ($f in $folders) {
  Get-ChildItem -LiteralPath $f.path -File -ErrorAction SilentlyContinue | ForEach-Object {
    $where = "$($f.scope) Startup folder"
    if ($f.account) { $where = "Startup folder (account $($f.account))" }
    $on = $true
    if ($f.approved) { $on = (Get-ApprovedState $f.approved "$($_.Name)") }
    $e = [ordered]@{
      id          = "folder|$($f.key)|$($_.Name)"
      name        = "$($_.Name)"
      type        = 'Startup folder'
      command     = "$($_.FullName)"
      location    = $where
      scope       = $f.scope
      enabled     = $on
      folderScope = $f.scope
      folderFile  = "$($_.Name)"
    }
    if ($f.sid) { $e.folderSid = $f.sid }
    if ($f.scope -eq 'User' -and -not $f.approved) { $e.locked = $true }
    $items += $e
  }
}

# ---------- Scheduled tasks with logon/boot triggers (third-party) ----------
# Build via the pipeline so the collection returns out of the Safe scope.
$taskItems = Safe {
  @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {
    $_.TaskPath -notlike '\Microsoft\*' -and
    (@($_.Triggers) | Where-Object { "$($_.CimClass.CimClassName)" -match 'Logon|Boot' }).Count -gt 0
  } | ForEach-Object {
    $t = $_
    $act = (@($t.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)".Trim() }) -join '  ;  ')
    [ordered]@{
      id       = "task|$($t.TaskPath)$($t.TaskName)"
      name     = "$($t.TaskName)"
      type     = 'Scheduled task'
      command  = "$act"
      location = "Task Scheduler: $($t.TaskPath)"
      scope    = 'Task'
      enabled  = ($t.State -ne 'Disabled')
      taskName = "$($t.TaskName)"
      taskPath = "$($t.TaskPath)"
    }
  })
}
foreach ($ti in @($taskItems)) { if ($ti) { $items += $ti } }

# ---------- Enrich each item: exe path, signature, publisher ----------
$enriched = @()
foreach ($it in @($items)) {
  if (-not $it) { continue }
  $exe = Get-ExePath "$($it.command)"
  $it.exePath = "$exe"
  $it.signed = ''
  $it.signer = ''
  $it.publisher = ''
  if ($exe -and (Test-Path -LiteralPath $exe -ErrorAction SilentlyContinue)) {
    $sig = Safe { Get-AuthenticodeSignature -LiteralPath $exe -ErrorAction SilentlyContinue }
    if ($sig) {
      $st = "$($sig.Status)"
      if ($st -eq 'Valid') { $it.signed = 'valid' } elseif ($st -eq 'NotSigned') { $it.signed = 'unsigned' } else { $it.signed = 'invalid' }
      $subj = "$($sig.SignerCertificate.Subject)"
      if ($subj -match 'CN=([^,]+)') { $it.signer = ($matches[1]).Trim() }
    }
    $vi = Safe { (Get-Item -LiteralPath $exe -ErrorAction SilentlyContinue).VersionInfo }
    if ($vi) { $it.publisher = "$($vi.CompanyName)" }
  }
  $enriched += $it
}
$items = $enriched

# accounts: the Windows accounts whose own start-up items were read (screen only).
[ordered]@{ items = @($items); accounts = @($accounts | ForEach-Object { "$($_.name)" }); notLoaded = @($accounts | Where-Object { -not $_.hive } | ForEach-Object { "$($_.name)" }) } | ConvertTo-Json -Depth 6 -Compress
