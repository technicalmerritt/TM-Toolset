# TM Toolset - guided repairs. Runs a single named maintenance action and
# streams its output live. System-changing actions make a restore point first.
# Requires administrator rights (except clearing the user temp folder).

param([string]$Action = '')

$ErrorActionPreference = 'Continue'
$ProgressPreference    = 'SilentlyContinue'
# ASCII-only output contract: the main process parses a single JSON line on stdout
# and expects printable-ASCII @@STEP@@ progress on stderr. Localized Windows error
# text can carry non-ASCII bytes that break both, so force the encoding and strip
# anything outside printable ASCII from every free-text string we emit.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
function Asc { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ') }
function Step { param($m) try { [Console]::Error.WriteLine('@@STEP@@' + (Asc $m)) } catch { } }
function Safe { param([scriptblock]$b) try { & $b } catch { $null } }
# Export a registry key/value to a .reg file and confirm it actually wrote a
# non-empty backup. Returns $true ONLY when a restorable backup now exists, so
# callers can refuse to delete anything they could not first back up. This is
# what keeps 'clearpending' genuinely reversible.
function Export-Ok { param([string]$RegPath, [string]$File)
  try { reg.exe export $RegPath $File /y | Out-Null } catch { return $false }
  try { return ((Test-Path $File) -and ((Get-Item $File -ErrorAction Stop).Length -gt 0)) } catch { return $false }
}
trap {
  $e = [ordered]@{ action = $Action; ok = $false; error = (Asc $_.Exception.Message); line = $_.InvocationInfo.ScriptLineNumber }
  try { [Console]::Out.WriteLine(($e | ConvertTo-Json -Compress)) } catch { }
  exit 0
}

$isAdmin = [bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
$out = [ordered]@{ action = $Action; isAdmin = $isAdmin }

$needsAdmin = @('sfc', 'dism', 'chkdsk', 'wureset', 'netreset', 'flushdns', 'restorepoint', 'clearpending')
if ((-not $isAdmin) -and ($needsAdmin -contains $Action)) {
  $out.ok = $false; $out.error = 'admin'
  ($out | ConvertTo-Json -Depth 4 -Compress); exit 0
}

# Every line a tool printed, kept so Get-Outcome can read what it found.
$script:cliLines = New-Object System.Collections.Generic.List[string]
function Run-Cli {
  param([string]$exe, [string[]]$cliArgs)
  Step ("> $exe " + ($cliArgs -join ' '))
  $code = 0
  try {
    & $exe @cliArgs 2>&1 | ForEach-Object { $line = "$_"; if ($line.Trim().Length -gt 0) { Step $line; [void]$script:cliLines.Add((Asc $line)) } }
    $code = $LASTEXITCODE
  } catch {
    Step ("Error: " + $_.Exception.Message); $code = -1
  }
  if ($null -eq $code) { $code = 0 }
  return $code
}

# Returns $true ONLY when a new restore point actually landed. Uses -ErrorAction
# Stop (so a disabled/failed System Restore throws instead of being silently
# swallowed and reported as success) and verifies a new sequence number appeared
# (Checkpoint-Computer can be throttled silently). The result is recorded on
# $out.restorePoint so the technician knows whether a rollback point truly exists.
function New-RestorePoint {
  param([string]$desc)
  Step "Creating a system restore point ($desc)..."
  $made = $false
  try {
    Safe { Enable-ComputerRestore -Drive "$env:SystemDrive\" -ErrorAction SilentlyContinue }
    $rpBefore = 0
    try { $rpBefore = [int](@(Get-ComputerRestorePoint -ErrorAction Stop | ForEach-Object { $_.SequenceNumber }) | Measure-Object -Maximum).Maximum } catch { $rpBefore = 0 }
    Checkpoint-Computer -Description $desc -RestorePointType 'MODIFY_SETTINGS' -ErrorAction Stop
    $made = $true
    try {
      $rpAfter = [int](@(Get-ComputerRestorePoint -ErrorAction Stop | ForEach-Object { $_.SequenceNumber }) | Measure-Object -Maximum).Maximum
      if ($rpBefore -gt 0 -and $rpAfter -le $rpBefore) { $made = $false }
    } catch { }
    if ($made) { Step "Restore point created." }
    else { Step "Restore point was requested but no new one appeared - System Restore may be off or throttled. Proceeding; be aware there is no new rollback point." }
  } catch {
    Step "Restore point skipped: $($_.Exception.Message) - System Restore may be off, or one was already made in the last 24 hours."
    $made = $false
  }
  $script:restorePointMade = $made
}

# What SFC, DISM or CHKDSK found, read from what it printed (English Windows)
# and its exit code:
#   clean   - nothing wrong found
#   fixed   - found damage and repaired it
#   unfixed - found damage it could not repair
#   pending - SFC could not run: a repair is waiting for a restart
#   failed  - the tool could not finish
#   unknown - not recognised (for example a non-English Windows)
# SFC writes UTF-16, which arrives with a space between every letter, so the
# text is compared with everything but letters taken out.
function Get-Outcome {
  param([string]$action, [int]$exitCode, [string[]]$lines)
  $t = ((@($lines) -join ' ').ToLowerInvariant() -replace '[^a-z]', '')
  switch ($action) {
    'sfc' {
      if ($t -match 'systemrepairpending') { return 'pending' }
      if ($t -match 'foundcorruptfilesbutwasunabletofix') { return 'unfixed' }
      if ($t -match 'foundcorruptfilesandsuccessfullyrepaired') { return 'fixed' }
      if ($t -match 'didnotfindanyintegrityviolations') { return 'clean' }
      if ($t -match 'couldnotperformtherequestedoperation|couldnotstarttherepairservice') { return 'failed' }
      return 'unknown'
    }
    'dism' {
      if ($exitCode -ne 0) {
        if ($t -match 'sourcefilescouldnotbefound|sourcefilescouldnotbedownloaded') { return 'unfixed' }
        return 'failed'
      }
      if ($t -match 'componentstorecorruptionwasrepaired') { return 'fixed' }
      if ($t -match 'restoreoperationcompletedsuccessfully|nocomponentstorecorruptiondetected') { return 'clean' }
      return 'unknown'
    }
    'chkdsk' {
      if ($t -match 'foundnoproblems') { return 'clean' }
      if ($t -match 'spotfix|mustbefixedoffline|foundproblems|errorsfound|foundcorruption') { return 'unfixed' }
      if ($exitCode -eq 0) { return 'clean' }
      if ($exitCode -eq 1) { return 'fixed' }
      if ($exitCode -eq 3) { return 'unfixed' }
      return 'unknown'
    }
  }
  return $null
}

# Empty a temp folder without ever following a link. A junction or symbolic
# link is removed as a link (its target is left alone), because in Windows
# PowerShell 5.1 "Remove-Item -Recurse" follows junctions and would delete
# whatever they point at. Returns the bytes of the files actually deleted.
function Remove-TempTree {
  param([string]$dir)
  $bytes = [int64]0
  foreach ($it in @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) {
    try {
      $isLink = ((([int]$it.Attributes) -band 1024) -ne 0)   # 1024 = ReparsePoint
      if ($it.PSIsContainer) {
        if (-not $isLink) { $bytes += [int64](Remove-TempTree $it.FullName) }
        # Not recursive: removes an emptied folder, or only the link itself.
        [IO.Directory]::Delete($it.FullName, $false)
      } else {
        $len = [int64]0
        if (-not $isLink) { $len = [int64]$it.Length }
        Remove-Item -LiteralPath $it.FullName -Force -ErrorAction Stop
        $bytes += $len
      }
    } catch { }
  }
  return $bytes
}

$code = 0
$script:restorePointMade = $null
switch ($Action) {
  'restorepoint' {
    New-RestorePoint 'TM Toolset manual restore point'
    # The user explicitly asked for a restore point, so a failure to create one
    # is a failure of this action (unlike the best-effort pre-step calls below).
    if (-not $script:restorePointMade) { $code = 1 }
  }
  'sfc'    { $code = Run-Cli 'sfc.exe'      @('/scannow') }
  'dism'   { $code = Run-Cli 'dism.exe'     @('/Online', '/Cleanup-Image', '/RestoreHealth') }
  'chkdsk' { $code = Run-Cli 'chkdsk.exe'   @("$env:SystemDrive", '/scan') }
  'flushdns' { $code = Run-Cli 'ipconfig.exe' @('/flushdns') }
  'cleartemp' {
    Step 'Clearing temporary files...'
    $freed = [int64]0
    foreach ($p in @("$env:TEMP", "$env:SystemRoot\Temp")) {
      if ($p -and (Test-Path -LiteralPath $p)) {
        Step "Cleaning $p"
        $freed += [int64](Remove-TempTree $p)
      }
    }
    Step ("Done - freed roughly " + [math]::Round($freed / 1MB) + " MB (files in use were skipped).")
    # Reported so the guided job's junk-files step is ticked, as Disk Tools does.
    $out.freedBytes = [int64]$freed
  }
  'wureset' {
    New-RestorePoint 'TM Toolset - before Windows Update reset'
    Step 'Stopping Windows Update services...'
    foreach ($s in @('wuauserv', 'bits', 'cryptsvc', 'msiserver')) { Safe { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }; Step "  stopped $s" }
    Step 'Renaming SoftwareDistribution and catroot2...'
    $stamp = (Get-Date).ToString('yyyyMMddHHmmss')
    $sd = "$env:SystemRoot\SoftwareDistribution"; $cr = "$env:SystemRoot\System32\catroot2"
    Safe { if (Test-Path $sd) { Rename-Item $sd "$sd.old.$stamp" -Force -ErrorAction SilentlyContinue } }
    Safe { if (Test-Path $cr) { Rename-Item $cr "$cr.old.$stamp" -Force -ErrorAction SilentlyContinue } }
    Step 'Starting services...'
    foreach ($s in @('cryptsvc', 'bits', 'wuauserv', 'msiserver')) { Safe { Start-Service -Name $s -ErrorAction SilentlyContinue }; Step "  started $s" }
    Step 'Windows Update components reset. A restart is recommended.'
  }
  'netreset' {
    New-RestorePoint 'TM Toolset - before network reset'
    $code = Run-Cli 'netsh.exe' @('winsock', 'reset')
    $null = Run-Cli 'netsh.exe' @('int', 'ip', 'reset')
    $null = Run-Cli 'ipconfig.exe' @('/flushdns')
    Step 'Network stack reset. A RESTART is required to finish.'
  }
  'clearpending' {
    # Fixes SFC's "There is a system repair pending which requires reboot to
    # complete" when a reboot never clears it: a stuck servicing operation left a
    # pending.xml in the component store and/or stale reboot-pending flags.
    # Everything it touches is backed up first so it is fully reversible.
    New-RestorePoint 'TM Toolset - before clearing pending repair'
    $stamp = (Get-Date).ToString('yyyyMMddHHmmss')
    $bk = Join-Path $env:SystemDrive ("TM-Toolset-Backups\clearpending-$stamp")
    Safe { New-Item -ItemType Directory -Path $bk -Force -ErrorAction SilentlyContinue | Out-Null }
    Step "Backups will be saved to $bk (so this can be undone)."

    # 1) Conservative first: ask Windows servicing to revert the pending actions.
    Step 'Reverting pending servicing actions (DISM)...'
    $null = Run-Cli 'dism.exe' @('/Online', '/Cleanup-Image', '/RevertPendingActions')

    # 2) Clear the stuck pending.xml in the component store (WinSxS).
    $pend = Join-Path $env:WinDir 'WinSxS\pending.xml'
    if (Test-Path $pend) {
      Step 'Found pending.xml - backing it up and clearing it...'
      Safe { Copy-Item $pend (Join-Path $bk 'pending.xml') -Force -ErrorAction SilentlyContinue }
      # pending.xml is owned by TrustedInstaller; stop that service so the file
      # isn't held open, then take ownership + grant admin, then rename it aside.
      Safe { Stop-Service -Name 'TrustedInstaller' -Force -ErrorAction SilentlyContinue }
      $null = Run-Cli 'takeown.exe' @('/f', $pend)
      $null = Run-Cli 'icacls.exe' @($pend, '/grant', 'Administrators:F')
      $renamed = $false
      Safe { Rename-Item $pend "$pend.tmbak-$stamp" -Force -ErrorAction Stop; $renamed = $true }
      if ($renamed) { Step 'pending.xml cleared (renamed to pending.xml.tmbak).' }
      else { Step 'Could not rename pending.xml online (servicing may still hold it). If SFC still reports pending after a reboot, clear it from Recovery / WinRE.' }
    } else {
      Step 'No pending.xml in the component store (already clear).'
    }

    # 3) Clear the Component Based Servicing "reboot pending" flags (backed up).
    $cbs = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing'
    foreach ($k in @('RebootPending', 'RebootInProgress', 'PackagesPending')) {
      $full = Join-Path $cbs $k
      if (Test-Path $full) {
        if (Export-Ok ($full -replace '^HKLM:', 'HKLM') (Join-Path $bk "$k.reg")) {
          Step "Clearing CBS flag: $k"
          Safe { Remove-Item $full -Recurse -Force -ErrorAction SilentlyContinue }
        } else {
          Step "SKIPPED CBS flag $k - could not back it up first, so it was left unchanged (nothing lost)."
        }
      }
    }

    # 4) Clear a stuck PendingFileRenameOperations (Session Manager).
    $sm = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
    if (Safe { (Get-ItemProperty -Path $sm -Name 'PendingFileRenameOperations' -ErrorAction SilentlyContinue).PendingFileRenameOperations }) {
      if (Export-Ok 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager' (Join-Path $bk 'SessionManager.reg')) {
        Step 'Clearing stuck PendingFileRenameOperations...'
        Safe { Remove-ItemProperty -Path $sm -Name 'PendingFileRenameOperations' -ErrorAction SilentlyContinue }
      } else {
        Step 'SKIPPED PendingFileRenameOperations - could not back it up first, so it was left unchanged.'
      }
    }

    # 5) Clear the Windows Update "reboot required" marker.
    $wur = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
    if (Test-Path $wur) {
      if (Export-Ok 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired' (Join-Path $bk 'WURebootRequired.reg')) {
        Step 'Clearing Windows Update reboot-required flag...'
        Safe { Remove-Item $wur -Recurse -Force -ErrorAction SilentlyContinue }
      } else {
        Step 'SKIPPED Windows Update reboot-required flag - could not back it up first, so it was left unchanged.'
      }
    }

    Step 'Done. RESTART the PC, then run System File Checker again - it should now proceed.'
    Step "Backups (to undo): $bk"
  }
  default {
    $out.ok = $false; $out.error = 'unknown-action'
    ($out | ConvertTo-Json -Depth 4 -Compress); exit 0
  }
}

$out.exitCode = $code
$out.ok = ($code -eq 0)
if (@('sfc', 'dism', 'chkdsk') -contains $Action) { $out.outcome = (Get-Outcome $Action ([int]$code) @($script:cliLines)) }
$out.restartRecommended = (@('wureset', 'netreset', 'clearpending') -contains $Action)
# Report whether a rollback point actually exists for actions that attempt one,
# so the UI can be honest about it rather than implying one was always made.
if ($null -ne $script:restorePointMade) { $out.restorePoint = [bool]$script:restorePointMade }
Step 'Finished.'
$out | ConvertTo-Json -Depth 4 -Compress
