# TM Toolset - Scam recovery: carry out ONE fix, or put one back.
#
# This is the only script of the scam feature that CHANGES the customer's PC.
# It does exactly the actions in the table below and nothing else.
#
# Input: one JSON request in the environment variable TM_SCAM_ACTION, built
# and checked by main (src/main/scam/actions.js, actions-schema.js). This
# script checks it again against its own copy of the tables and refuses
# anything that is not in them. Output: one JSON object on stdout (the
# result), progress lines on stderr.
#
# Modes:
#   recheck   reads only. Says 'ready' with the state found, or why not.
#   apply     re-reads, compares with what recheck found ("expect"), and only
#             then makes the ONE change. Re-reads to confirm.
#   put-back  checks the state is still what the fix left ("expect"), writes
#             back "restore", and re-reads to confirm.
#
# Rules this script keeps (actions-schema.js SAFETY_RULES):
#   - Nothing under the Windows folder, nothing signed by Microsoft as part of
#     Windows, nothing of this app and nothing labelled ours is ever touched.
#   - Nothing is deleted that can be disabled, moved or written back: files go
#     to the locked quarantine folder on the same drive, services, tasks,
#     firewall rules and accounts are switched off. The one deletion is a
#     quarantined file (and its record) past its 30 days.
#   - No restart, no sign-out, no network access, no text run as code, no
#     command line built from the request. The programs it starts are Windows'
#     own tools by full path (msiexec, sc, netsh) with checked arguments, and a
#     trusted uninstaller exactly as the scan saw its command.
#   - It never writes to the USB stick: main writes the journal and evidence.
#   - The customer's settings are read from HKEY_USERS\<SID>, never HKCU.
#
# Windows PowerShell 5.1. ASCII only. NOTHING HERE HAS RUN ON WINDOWS: it was
# run under PowerShell 7 on Linux against stubs (test/scam/ps-actions).

$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
$WarningPreference     = 'SilentlyContinue'
$VerbosePreference     = 'SilentlyContinue'
$DebugPreference       = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
try {
  $global:WarningPreference     = 'SilentlyContinue'
  $global:VerbosePreference     = 'SilentlyContinue'
  $global:DebugPreference       = 'SilentlyContinue'
  $global:InformationPreference = 'SilentlyContinue'
} catch { }
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

$script:Started   = [DateTime]::UtcNow
$script:CanAnswer = $false
$script:Req       = $null

trap {
  if ($script:CanAnswer) {
    $what = 'error: something unexpected went wrong in the fix script'
    try { Write-Result 'failed' $what @() $null $null @() } catch { }
  }
  try { [Console]::Error.WriteLine('@@FATAL@@ The fix script stopped unexpectedly.') } catch { }
  exit 1
}

# ---------- PowerShell locked down ----------
# In Constrained Language mode (an app-control policy such as WDAC or
# AppLocker) nothing below can run. Answer with the one refusal it allows,
# using only what that mode permits (no .NET calls, output by the pipeline),
# and echo the request's ids only when they look right.
$raw = "$env:TM_SCAM_ACTION"
$LangMode = "$($ExecutionContext.SessionState.LanguageMode)"
if ($LangMode -ne 'FullLanguage') {
  $p = $null
  try { $p = $raw | ConvertFrom-Json } catch { $p = $null }
  $rid = ''; $aid = ''; $mod = ''
  if ($p) { $rid = "$($p.requestId)"; $aid = "$($p.actionId)"; $mod = "$($p.mode)" }
  if ($rid -cnotmatch '^[0-9a-f]{16}$' -or $aid -cnotmatch '^[a-z]+(-[a-z]+)*$' -or @('recheck', 'apply', 'put-back') -cnotcontains $mod) { exit 1 }
  Write-Output ('{"schema":1,"requestId":"' + $rid + '","actionId":"' + $aid + '","mode":"' + $mod + '","status":"refused","error":"constrained-language","differs":[],"before":null,"after":null,"ms":0,"notes":[]}')
  exit 0
}

# ==== action-tables-begin ====
$ActionDefs = @(
  @{ id = 'stop-process'; kind = 'cannot-undo'; putBack = $false; recheck = 'target-not-protected,process-same' }
  @{ id = 'stop-service'; kind = 'cannot-undo'; putBack = $false; recheck = 'target-not-protected,service-same,service-process-same' }
  @{ id = 'disconnect-network'; kind = 'put-back'; putBack = $true; recheck = 'adapters-up' }
  @{ id = 'remove-program'; kind = 'cannot-undo'; putBack = $false; recheck = 'target-not-protected,uninstall-entry-same,removal-route-trusted' }
  @{ id = 'quarantine-file'; kind = 'quarantine'; putBack = $true; recheck = 'target-not-protected,drive-fixed,file-same,file-not-running' }
  @{ id = 'remove-defender-exclusion'; kind = 'put-back'; putBack = $true; recheck = 'exclusion-listed' }
  @{ id = 'resume-windows-update'; kind = 'put-back'; putBack = $true; recheck = 'settings-same' }
  @{ id = 'remove-lockin-policy'; kind = 'put-back'; putBack = $true; recheck = 'settings-same' }
  @{ id = 'switch-off-remote-desktop'; kind = 'put-back'; putBack = $true; recheck = 'settings-same' }
  @{ id = 'remove-proxy'; kind = 'put-back'; putBack = $true; recheck = 'settings-same' }
  @{ id = 'remove-startup-entry'; kind = 'put-back'; putBack = $true; recheck = 'entry-same,program-gone' }
  @{ id = 'remove-startup-shortcut'; kind = 'quarantine'; putBack = $true; recheck = 'target-not-protected,drive-fixed,entry-same,program-gone' }
  @{ id = 'disable-scheduled-task'; kind = 'put-back'; putBack = $true; recheck = 'target-not-protected,entry-same' }
  @{ id = 'disable-service'; kind = 'put-back'; putBack = $true; recheck = 'target-not-protected,service-same' }
  @{ id = 'remove-hosts-line'; kind = 'put-back'; putBack = $true; recheck = 'hosts-default-file,hosts-line-same' }
  @{ id = 'remove-port-proxy'; kind = 'put-back'; putBack = $true; recheck = 'port-proxy-same' }
  @{ id = 'disable-firewall-rule'; kind = 'put-back'; putBack = $true; recheck = 'target-not-protected,firewall-rule-same' }
  @{ id = 'disable-account'; kind = 'put-back'; putBack = $true; recheck = 'account-same,account-not-needed' }
  @{ id = 'delete-expired-quarantine'; kind = 'cannot-undo'; putBack = $false; recheck = 'quarantine-past-date' }
)
$SettingFixes = @(
  @{ id = 'update.pause-expiry'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseUpdatesExpiryTime'; op = 'delete'; number = $null }
  @{ id = 'update.pause-start'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseUpdatesStartTime'; op = 'delete'; number = $null }
  @{ id = 'update.pause-feature-start'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseFeatureUpdatesStartTime'; op = 'delete'; number = $null }
  @{ id = 'update.pause-feature-end'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseFeatureUpdatesEndTime'; op = 'delete'; number = $null }
  @{ id = 'update.pause-quality-start'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseQualityUpdatesStartTime'; op = 'delete'; number = $null }
  @{ id = 'update.pause-quality-end'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'; value = 'PauseQualityUpdatesEndTime'; op = 'delete'; number = $null }
  @{ id = 'update.policy-no-auto-update'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; value = 'NoAutoUpdate'; op = 'delete'; number = $null }
  @{ id = 'update.policy-use-wu-server'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; value = 'UseWUServer'; op = 'delete'; number = $null }
  @{ id = 'update.policy-wu-server'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'WUServer'; op = 'delete'; number = $null }
  @{ id = 'update.policy-wu-status-server'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'WUStatusServer'; op = 'delete'; number = $null }
  @{ id = 'update.policy-disable-access'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'DisableWindowsUpdateAccess'; op = 'delete'; number = $null }
  @{ id = 'update.policy-no-internet-locations'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'DoNotConnectToWindowsUpdateInternetLocations'; op = 'delete'; number = $null }
  @{ id = 'update.policy-disable-ux-access'; scope = 'machine'; action = 'resume-windows-update'; key = 'SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'; value = 'SetDisableUXWUAccess'; op = 'delete'; number = $null }
  @{ id = 'rdp.deny-connections'; scope = 'machine'; action = 'switch-off-remote-desktop'; key = 'SYSTEM\CurrentControlSet\Control\Terminal Server'; value = 'fDenyTSConnections'; op = 'set-dword'; number = 1 }
  @{ id = 'rdp.policy-deny-connections'; scope = 'machine'; action = 'switch-off-remote-desktop'; key = 'SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services'; value = 'fDenyTSConnections'; op = 'delete'; number = $null }
  @{ id = 'lockin.task-manager'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableTaskMgr'; op = 'delete'; number = $null }
  @{ id = 'lockin.task-manager'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableTaskMgr'; op = 'delete'; number = $null }
  @{ id = 'lockin.registry-editor'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableRegistryTools'; op = 'delete'; number = $null }
  @{ id = 'lockin.registry-editor'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableRegistryTools'; op = 'delete'; number = $null }
  @{ id = 'lockin.lock-workstation'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableLockWorkstation'; op = 'delete'; number = $null }
  @{ id = 'lockin.lock-workstation'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableLockWorkstation'; op = 'delete'; number = $null }
  @{ id = 'lockin.change-password'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableChangePassword'; op = 'delete'; number = $null }
  @{ id = 'lockin.change-password'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'DisableChangePassword'; op = 'delete'; number = $null }
  @{ id = 'lockin.fast-user-switching'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'HideFastUserSwitching'; op = 'delete'; number = $null }
  @{ id = 'lockin.display-settings'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'NoDispCPL'; op = 'delete'; number = $null }
  @{ id = 'lockin.display-settings'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'NoDispCPL'; op = 'delete'; number = $null }
  @{ id = 'lockin.forced-wallpaper'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; value = 'Wallpaper'; op = 'delete'; number = $null }
  @{ id = 'lockin.command-prompt'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Policies\Microsoft\Windows\System'; value = 'DisableCMD'; op = 'delete'; number = $null }
  @{ id = 'lockin.command-prompt'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Policies\Microsoft\Windows\System'; value = 'DisableCMD'; op = 'delete'; number = $null }
  @{ id = 'lockin.run'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoRun'; op = 'delete'; number = $null }
  @{ id = 'lockin.run'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoRun'; op = 'delete'; number = $null }
  @{ id = 'lockin.control-panel'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoControlPanel'; op = 'delete'; number = $null }
  @{ id = 'lockin.control-panel'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoControlPanel'; op = 'delete'; number = $null }
  @{ id = 'lockin.folder-options'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFolderOptions'; op = 'delete'; number = $null }
  @{ id = 'lockin.folder-options'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFolderOptions'; op = 'delete'; number = $null }
  @{ id = 'lockin.desktop'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDesktop'; op = 'delete'; number = $null }
  @{ id = 'lockin.desktop'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDesktop'; op = 'delete'; number = $null }
  @{ id = 'lockin.shut-down'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoClose'; op = 'delete'; number = $null }
  @{ id = 'lockin.shut-down'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoClose'; op = 'delete'; number = $null }
  @{ id = 'lockin.log-off'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoLogoff'; op = 'delete'; number = $null }
  @{ id = 'lockin.log-off'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoLogoff'; op = 'delete'; number = $null }
  @{ id = 'lockin.start-menu-log-off'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'StartMenuLogOff'; op = 'delete'; number = $null }
  @{ id = 'lockin.start-menu-log-off'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'StartMenuLogOff'; op = 'delete'; number = $null }
  @{ id = 'lockin.search'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFind'; op = 'delete'; number = $null }
  @{ id = 'lockin.search'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoFind'; op = 'delete'; number = $null }
  @{ id = 'lockin.right-click'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewContextMenu'; op = 'delete'; number = $null }
  @{ id = 'lockin.right-click'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewContextMenu'; op = 'delete'; number = $null }
  @{ id = 'lockin.taskbar-right-click'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoTrayContextMenu'; op = 'delete'; number = $null }
  @{ id = 'lockin.taskbar-right-click'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoTrayContextMenu'; op = 'delete'; number = $null }
  @{ id = 'lockin.windows-key'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoWinKeys'; op = 'delete'; number = $null }
  @{ id = 'lockin.windows-key'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoWinKeys'; op = 'delete'; number = $null }
  @{ id = 'lockin.hide-drives'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDrives'; op = 'delete'; number = $null }
  @{ id = 'lockin.hide-drives'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoDrives'; op = 'delete'; number = $null }
  @{ id = 'lockin.block-drives'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewOnDrive'; op = 'delete'; number = $null }
  @{ id = 'lockin.block-drives'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoViewOnDrive'; op = 'delete'; number = $null }
  @{ id = 'lockin.taskbar-settings'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetTaskbar'; op = 'delete'; number = $null }
  @{ id = 'lockin.taskbar-settings'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetTaskbar'; op = 'delete'; number = $null }
  @{ id = 'lockin.settings-folders'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetFolders'; op = 'delete'; number = $null }
  @{ id = 'lockin.settings-folders'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'NoSetFolders'; op = 'delete'; number = $null }
  @{ id = 'lockin.disallow-run'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'DisallowRun'; op = 'delete'; number = $null }
  @{ id = 'lockin.disallow-run'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'DisallowRun'; op = 'delete'; number = $null }
  @{ id = 'lockin.restrict-run'; scope = 'machine'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'RestrictRun'; op = 'delete'; number = $null }
  @{ id = 'lockin.restrict-run'; scope = 'profile'; action = 'remove-lockin-policy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'; value = 'RestrictRun'; op = 'delete'; number = $null }
  @{ id = 'proxy.enable'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyEnable'; op = 'set-dword'; number = 0 }
  @{ id = 'proxy.enable'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyEnable'; op = 'set-dword'; number = 0 }
  @{ id = 'proxy.server'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyServer'; op = 'delete'; number = $null }
  @{ id = 'proxy.server'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'ProxyServer'; op = 'delete'; number = $null }
  @{ id = 'proxy.auto-config'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'AutoConfigURL'; op = 'delete'; number = $null }
  @{ id = 'proxy.auto-config'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'; value = 'AutoConfigURL'; op = 'delete'; number = $null }
  @{ id = 'proxy.chrome-mode'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyMode'; op = 'delete'; number = $null }
  @{ id = 'proxy.chrome-mode'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyMode'; op = 'delete'; number = $null }
  @{ id = 'proxy.chrome-server'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyServer'; op = 'delete'; number = $null }
  @{ id = 'proxy.chrome-server'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyServer'; op = 'delete'; number = $null }
  @{ id = 'proxy.chrome-auto-config'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyPacUrl'; op = 'delete'; number = $null }
  @{ id = 'proxy.chrome-auto-config'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Google\Chrome'; value = 'ProxyPacUrl'; op = 'delete'; number = $null }
  @{ id = 'proxy.edge-mode'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyMode'; op = 'delete'; number = $null }
  @{ id = 'proxy.edge-mode'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyMode'; op = 'delete'; number = $null }
  @{ id = 'proxy.edge-server'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyServer'; op = 'delete'; number = $null }
  @{ id = 'proxy.edge-server'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyServer'; op = 'delete'; number = $null }
  @{ id = 'proxy.edge-auto-config'; scope = 'machine'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyPacUrl'; op = 'delete'; number = $null }
  @{ id = 'proxy.edge-auto-config'; scope = 'profile'; action = 'remove-proxy'; key = 'SOFTWARE\Policies\Microsoft\Edge'; value = 'ProxyPacUrl'; op = 'delete'; number = $null }
)
$RunKeys = @(
  @{ kind = 'run-key'; scope = 'machine'; key = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' }
  @{ kind = 'run-key'; scope = 'machine'; key = 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run' }
  @{ kind = 'run-key'; scope = 'machine'; key = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run' }
  @{ kind = 'runonce-key'; scope = 'machine'; key = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce' }
  @{ kind = 'runonce-key'; scope = 'machine'; key = 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce' }
  @{ kind = 'run-key'; scope = 'profile'; key = 'HKU\<SID>\Software\Microsoft\Windows\CurrentVersion\Run' }
  @{ kind = 'run-key'; scope = 'profile'; key = 'HKU\<SID>\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run' }
  @{ kind = 'runonce-key'; scope = 'profile'; key = 'HKU\<SID>\Software\Microsoft\Windows\CurrentVersion\RunOnce' }
)
# ==== action-tables-end ====

# ==== local-tables-begin ====
$TargetSpec = @{
  'stop-process' = 'pid=number;name=string;path=path;startUtc=iso'
  'stop-service' = 'name=string;pid=number;exePath=path'
  'disconnect-network' = 'interfaceAliases=strings'
  'remove-program' = 'hive=oneOf:HKLM64|HKLM32|HKU;keyName=string;displayName=string;method=oneOf:msi|own-uninstaller;productCode=string?;uninstallString=string?;uninstallerPath=string?;signerSubject=string?'
  'quarantine-file' = 'path=path;sizeBytes=number;createdUtc=iso;modifiedUtc=iso'
  'remove-defender-exclusion' = 'kind=oneOf:path|process|extension|ip;source=oneOf:preference|policy;value=string'
  'resume-windows-update' = 'profileSid=sid?;values=settings'
  'remove-lockin-policy' = 'profileSid=sid?;values=settings'
  'switch-off-remote-desktop' = 'profileSid=sid?;values=settings'
  'remove-proxy' = 'profileSid=sid?;values=settings'
  'remove-startup-entry' = 'kind=oneOf:run-key|runonce-key;scope=oneOf:machine|profile;location=string;name=string;command=string;exePath=path'
  'remove-startup-shortcut' = 'path=path;name=string;command=string?;exePath=path'
  'disable-scheduled-task' = 'taskPath=string;taskName=string;command=string?'
  'disable-service' = 'name=string;imagePath=string;exePath=path;startMode=oneOf:boot|system|auto|manual'
  'remove-hosts-line' = 'path=path;lineNumber=number;raw=string'
  'remove-port-proxy' = 'kind=oneOf:v4tov4|v4tov6|v6tov4|v6tov6;listen=string;connect=string'
  'disable-firewall-rule' = 'ruleId=string;appPath=string'
  'disable-account' = 'sid=sid;name=string'
  'delete-expired-quarantine' = 'quarantineIds=quarantine-ids'
}
$StateSpec = @{
  'stop-process' = 'running'
  'stop-service' = 'state'
  'disconnect-network' = 'adapters'
  'remove-program' = 'present'
  'quarantine-file' = 'exists,sizeBytes,sha256,quarantineId,quarantinePath'
  'remove-defender-exclusion' = 'listed'
  'resume-windows-update' = 'values'
  'remove-lockin-policy' = 'values'
  'switch-off-remote-desktop' = 'values'
  'remove-proxy' = 'values'
  'remove-startup-entry' = 'present,valueKind,text'
  'remove-startup-shortcut' = 'exists,sizeBytes,sha256,quarantineId,quarantinePath'
  'disable-scheduled-task' = 'enabled'
  'disable-service' = 'startMode,delayedStart'
  'remove-hosts-line' = 'linePresent,fileSha256'
  'remove-port-proxy' = 'present,connect'
  'disable-firewall-rule' = 'enabled'
  'disable-account' = 'enabled'
  'delete-expired-quarantine' = 'records'
}
$FactFail = @{
  'target-not-protected' = 'refused'
  'process-same' = 'changed-since-scan'
  'service-same' = 'changed-since-scan'
  'service-process-same' = 'changed-since-scan'
  'adapters-up' = 'changed-since-scan'
  'uninstall-entry-same' = 'changed-since-scan'
  'removal-route-trusted' = 'refused'
  'file-same' = 'changed-since-scan'
  'file-not-running' = 'failed'
  'drive-fixed' = 'refused'
  'exclusion-listed' = 'changed-since-scan'
  'settings-same' = 'changed-since-scan'
  'entry-same' = 'changed-since-scan'
  'program-gone' = 'refused'
  'hosts-default-file' = 'refused'
  'hosts-line-same' = 'changed-since-scan'
  'port-proxy-same' = 'changed-since-scan'
  'firewall-rule-same' = 'changed-since-scan'
  'account-same' = 'changed-since-scan'
  'account-not-needed' = 'refused'
  'quarantine-past-date' = 'refused'
}
$ErrStatus = @{
  'already-so' = 'nothing-to-do'
  'changed' = 'changed-since-scan'
  'bad-request' = 'refused'
  'not-in-table' = 'refused'
  'job-not-open' = 'refused'
  'no-job-folder' = 'refused'
  'journal-not-written' = 'refused'
  'finding-not-found' = 'refused'
  'action-not-offered' = 'refused'
  'row-not-found' = 'refused'
  'row-ambiguous' = 'refused'
  'reason-needed' = 'refused'
  'protected-target' = 'refused'
  'ours' = 'refused'
  'uninstaller-not-trusted' = 'refused'
  'program-not-gone' = 'refused'
  'cannot-match-process' = 'refused'
  'cannot-match-file' = 'refused'
  'too-large' = 'refused'
  'value-cut' = 'refused'
  'not-default-hosts' = 'refused'
  'removable-drive' = 'refused'
  'chosen-account' = 'refused'
  'running-account' = 'refused'
  'last-administrator' = 'refused'
  'not-admin' = 'refused'
  'constrained-language' = 'refused'
  'cannot-undo' = 'refused'
  'already-put-back' = 'refused'
  'not-a-fix' = 'refused'
  'changed-since-fix' = 'refused'
  'original-place-taken' = 'refused'
  'quarantine-expired' = 'refused'
  'quarantine-missing' = 'refused'
  'hash-mismatch' = 'refused'
  'not-expired' = 'refused'
  'access-denied' = 'failed'
  'in-use' = 'failed'
  'tool-failed' = 'failed'
  'partly-done' = 'failed'
  'script-timeout' = 'failed'
  'script-failed' = 'failed'
  'malformed-result' = 'failed'
  'error' = 'failed'
}
# ==== local-tables-end ====

# Inner limits.
$UninstallWaitMs   = 600000
$EntryGoneChecks   = 60    # once a second: up to a minute for an uninstall entry to go
$ProcessGoneChecks = 20    # every quarter second: up to 5 seconds for a process to end
$ServiceStopSec    = 30
$QuarantineMaxBytes = [long]4294967296
$QuarantineDays    = 30
$LockedFolderSddl  = 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'
$LockedFileSddl    = 'D:PAI(A;;FA;;;SY)(A;;FA;;;BA)'
$StateTextMax      = 10000
$IsoFormat         = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'"
$Inv               = [Globalization.CultureInfo]::InvariantCulture

function Step { param([string]$what) try { [Console]::Error.WriteLine('@@STEP@@' + $what) } catch { } }
function Stop-Fatal { param([string]$why) try { [Console]::Error.WriteLine('@@FATAL@@' + $why) } catch { }; exit 1 }

# ---------- JSON, read and written by hand ----------
# ConvertFrom-Json differs between PowerShell versions (7 turns date-like text
# into dates; 5.1 makes one-item lists into single values in places), and the
# request must be read exactly. So it is parsed here: objects become ordered
# dictionaries, whole numbers [long], other numbers [double]. A name given
# twice, trailing text or a nesting deeper than 20 is refused.
$script:JsText = ''
$script:JsPos  = 0
$JsStr = New-Object regex '\G"((?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*)"'
$JsNum = New-Object regex '\G-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?'
$JsWs  = New-Object regex '\G[ \t\r\n]*'
function Skip-JsSpace { $m = $JsWs.Match($script:JsText, $script:JsPos); $script:JsPos += $m.Length }
function Expand-JsString { param([string]$s)
  if ($s.IndexOf('\') -lt 0) { return $s }
  return [regex]::Replace($s, '\\(["\\/bfnrt]|u[0-9a-fA-F]{4})', {
    param($m)
    $e = $m.Groups[1].Value
    switch -casesensitive ($e) {
      '"' { return '"' }   '\' { return '\' }   '/' { return '/' }
      'b' { return [string][char]8 }   'f' { return [string][char]12 }
      'n' { return "`n" }  'r' { return "`r" }  't' { return "`t" }
    }
    return [string][char][Convert]::ToInt32($e.Substring(1), 16)
  })
}
function Read-JsValue { param([int]$depth)
  if ($depth -gt 20) { throw 'json: nested too deeply' }
  Skip-JsSpace
  if ($script:JsPos -ge $script:JsText.Length) { throw 'json: ended early' }
  $c = $script:JsText[$script:JsPos]
  if ($c -eq [char]'{') {
    $script:JsPos++
    $o = [ordered]@{}
    Skip-JsSpace
    if ($script:JsPos -lt $script:JsText.Length -and $script:JsText[$script:JsPos] -eq [char]'}') { $script:JsPos++; return $o }
    while ($true) {
      Skip-JsSpace
      $m = $JsStr.Match($script:JsText, $script:JsPos)
      if (-not $m.Success) { throw 'json: a name was expected' }
      $script:JsPos += $m.Length
      $k = Expand-JsString $m.Groups[1].Value
      Skip-JsSpace
      if ($script:JsPos -ge $script:JsText.Length -or $script:JsText[$script:JsPos] -ne [char]':') { throw 'json: a colon was expected' }
      $script:JsPos++
      $v = Read-JsValue ($depth + 1)
      if ($o.Contains($k)) { throw 'json: a name is given twice' }
      $o[$k] = $v
      Skip-JsSpace
      if ($script:JsPos -ge $script:JsText.Length) { throw 'json: ended early' }
      $c = $script:JsText[$script:JsPos]
      $script:JsPos++
      if ($c -eq [char]'}') { return $o }
      if ($c -ne [char]',') { throw 'json: a comma was expected' }
    }
  }
  if ($c -eq [char]'[') {
    $script:JsPos++
    $list = New-Object System.Collections.ArrayList
    Skip-JsSpace
    if ($script:JsPos -lt $script:JsText.Length -and $script:JsText[$script:JsPos] -eq [char]']') { $script:JsPos++; return ,@() }
    while ($true) {
      $v = Read-JsValue ($depth + 1)
      [void]$list.Add($v)
      Skip-JsSpace
      if ($script:JsPos -ge $script:JsText.Length) { throw 'json: ended early' }
      $c = $script:JsText[$script:JsPos]
      $script:JsPos++
      if ($c -eq [char]']') { return ,($list.ToArray()) }
      if ($c -ne [char]',') { throw 'json: a comma was expected' }
    }
  }
  if ($c -eq [char]'"') {
    $m = $JsStr.Match($script:JsText, $script:JsPos)
    if (-not $m.Success) { throw 'json: bad text' }
    $script:JsPos += $m.Length
    return (Expand-JsString $m.Groups[1].Value)
  }
  foreach ($lit in @('true', 'false', 'null')) {
    if ($script:JsPos + $lit.Length -le $script:JsText.Length -and $script:JsText.Substring($script:JsPos, $lit.Length) -ceq $lit) {
      $script:JsPos += $lit.Length
      if ($lit -eq 'true') { return $true }
      if ($lit -eq 'false') { return $false }
      return $null
    }
  }
  $m = $JsNum.Match($script:JsText, $script:JsPos)
  if (-not $m.Success -or $m.Length -eq 0) { throw 'json: unexpected character' }
  $script:JsPos += $m.Length
  $t = $m.Value
  if ($t -match '^-?[0-9]+$') {
    $n = [long]0
    if ([long]::TryParse($t, [Globalization.NumberStyles]::AllowLeadingSign, $Inv, [ref]$n)) { return $n }
  }
  return [double]::Parse($t, $Inv)
}
function ConvertFrom-TmJson { param([string]$text)
  $script:JsText = $text
  $script:JsPos = 0
  $v = Read-JsValue 0
  Skip-JsSpace
  if ($script:JsPos -ne $script:JsText.Length) { throw 'json: text after the end' }
  return ,$v
}

function Format-JsString { param([string]$s)
  $e = [regex]::Replace($s, '[\\"\x00-\x1f\x7f-\uffff]', {
    param($m)
    $ch = [int][char]$m.Value
    if ($ch -eq 92) { return '\\' }
    if ($ch -eq 34) { return '\"' }
    return ('\u' + $ch.ToString('x4'))
  })
  return '"' + $e + '"'
}
# JSON text of a value: ASCII only. With $sorted the names of every object are
# sorted, so two states can be compared as text (Canon).
function ConvertTo-TmJson { param($v, [bool]$sorted)
  if ($null -eq $v) { return 'null' }
  if ($v -is [bool]) { if ($v) { return 'true' } else { return 'false' } }
  if ($v -is [string] -or $v -is [char]) { return (Format-JsString ([string]$v)) }
  if ($v -is [int] -or $v -is [long] -or $v -is [int16] -or $v -is [byte] -or $v -is [uint16] -or $v -is [uint32] -or $v -is [uint64]) { return ([string]$v) }
  if ($v -is [double] -or $v -is [single] -or $v -is [decimal]) {
    $d = [double]$v
    if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return 'null' }
    if ([Math]::Floor($d) -eq $d -and [Math]::Abs($d) -lt 9e15) { return ([long]$d).ToString($Inv) }
    return $d.ToString('R', $Inv)
  }
  if ($v -is [System.Collections.IDictionary]) {
    $keys = @($v.Keys | ForEach-Object { [string]$_ })
    if ($sorted) { [Array]::Sort($keys, [StringComparer]::Ordinal) }
    $parts = New-Object System.Collections.ArrayList
    foreach ($k in $keys) { [void]$parts.Add((Format-JsString $k) + ':' + (ConvertTo-TmJson $v[$k] $sorted)) }
    return '{' + ($parts.ToArray() -join ',') + '}'
  }
  if ($v -is [System.Collections.IEnumerable]) {
    $parts = New-Object System.Collections.ArrayList
    foreach ($x in $v) { [void]$parts.Add((ConvertTo-TmJson $x $sorted)) }
    return '[' + ($parts.ToArray() -join ',') + ']'
  }
  return (Format-JsString ([string]$v))
}
function Canon { param($v) return (ConvertTo-TmJson $v $true) }

# ---------- The result ----------
function Write-Result { param([string]$status, $err, $differs, $before, $after, $notes)
  $r = $script:Req
  $ms = [long]([DateTime]::UtcNow - $script:Started).TotalMilliseconds
  if ($ms -lt 0) { $ms = 0 }
  $d = New-Object System.Collections.ArrayList
  foreach ($x in @($differs)) { if ($x -and -not $d.Contains($x)) { [void]$d.Add([string]$x) } }
  $n = New-Object System.Collections.ArrayList
  foreach ($x in @($notes)) { if ($x -and $n.Count -lt 8) { $t = [string]$x; if ($t.Length -gt 300) { $t = $t.Substring(0, 300) }; [void]$n.Add($t) } }
  if ($null -ne $err) { $err = [string]$err; if ($err.Length -gt 2000) { $err = $err.Substring(0, 2000) } }
  $out = [ordered]@{
    schema = 1; requestId = $r['requestId']; actionId = $r['actionId']; mode = $r['mode']
    status = $status; error = $err; differs = @($d.ToArray()); before = $before; after = $after; ms = $ms; notes = @($n.ToArray())
  }
  [Console]::Out.Write((ConvertTo-TmJson $out $false))
  [Console]::Out.Flush()
  exit 0
}
function Write-Refused { param([string]$err) Write-Result $ErrStatus[($err -split ':')[0].Trim()] $err @() $null $null @() }

# ---------- The request ----------
if (-not $raw) { Stop-Fatal 'No fix request was passed.' }
if ($raw.Length -gt 30000) { Stop-Fatal 'The fix request is too large.' }
if ($raw -match '[^\x20-\x7e]') { Stop-Fatal 'The fix request is not plain ASCII JSON.' }

try { $Req = ConvertFrom-TmJson $raw } catch { Stop-Fatal 'The fix request could not be read.' }
if (-not ($Req -is [System.Collections.IDictionary])) { Stop-Fatal 'The fix request is not an object.' }
$script:Req = $Req
$PsKeys = @('schema', 'mode', 'requestId', 'jobId', 'seq', 'actionId', 'target', 'expect', 'restore', 'protect')
# The ids must be sound before anything can be answered in JSON at all.
if (-not ($Req['requestId'] -is [string]) -or $Req['requestId'] -cnotmatch '^[0-9a-f]{16}\z') { Stop-Fatal 'The fix request has no request id.' }
if (-not ($Req['mode'] -is [string]) -or @('recheck', 'apply', 'put-back') -cnotcontains $Req['mode']) { Stop-Fatal 'The fix request has no mode.' }
if (-not ($Req['actionId'] -is [string]) -or $Req['actionId'] -cnotmatch '^[a-z]+(-[a-z]+)*\z') { Stop-Fatal 'The fix request has no action.' }
$script:CanAnswer = $true

$Mode     = $Req['mode']
$ActionId = $Req['actionId']
$ActionDef = $null
foreach ($a in $ActionDefs) { if ($a.id -ceq $ActionId) { $ActionDef = $a } }
if ($null -eq $ActionDef) { Write-Refused 'not-in-table' }

# ---------- Checking values ----------
function Test-Text { param($v)
  return ($v -is [string] -and $v.Length -ge 1 -and $v.Length -le 32767 -and $v -notmatch '[\x00-\x08\x0a-\x1f\x7f]')
}
function Test-Whole { param($v) return (($v -is [long] -or $v -is [int]) -and $v -ge 0) }
function Test-Iso { param($v)
  if (-not ($v -is [string]) -or $v -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?Z\z') { return $false }
  $d = [DateTime]::MinValue
  return [DateTime]::TryParse($v, $Inv, [Globalization.DateTimeStyles]'AdjustToUniversal,AssumeUniversal', [ref]$d)
}
function Test-Sid { param($v) return ($v -is [string] -and $v.Length -le 184 -and $v -cmatch '^S-1-(5-21|12-1)-[0-9]+(-[0-9]+)*\z') }
# A full path on a lettered drive: no UNC, no device path, no "..", no "/", no
# empty part, no wildcard, no stream, no control character.
function Test-LocalPath { param($v)
  if (-not ($v -is [string]) -or $v.Length -lt 4 -or $v.Length -gt 32767) { return $false }
  if ($v -cnotmatch '^[A-Za-z]:\\[^\x00-\x1f"<>|?*/]+\z') { return $false }
  if ($v.Substring(2).Contains(':')) { return $false }
  $parts = $v.Split('\')
  for ($i = 1; $i -lt $parts.Length; $i++) {
    $s = $parts[$i]
    if ($s -eq '' -or $s -eq '.' -or $s -eq '..' -or $s -match '[. ]\z') { return $false }
  }
  return $true
}
function Test-QuarantineId { param($v) return ($v -is [string] -and $v -cmatch '^q-[0-9a-f]{16}\z') }
function Test-JobId { param($v) return ($v -is [string] -and $v -cmatch '^scam-\d{8}T\d{6}Z-[0-9a-f]{8}\z') }
function Test-List { param($v) return ($v -is [array]) }
function Get-Keys { param($o) return @($o.Keys | ForEach-Object { [string]$_ }) }
function Test-ExactKeys { param($o, [string[]]$keys)
  if (-not ($o -is [System.Collections.IDictionary])) { return $false }
  $have = Get-Keys $o
  if ($have.Count -ne $keys.Count) { return $false }
  foreach ($k in $keys) { if ($have -cnotcontains $k) { return $false } }
  return $true
}

$SettingKinds = @('dword', 'qword', 'string', 'expand-string', 'multi-string', 'binary', 'other')
$SeenKeys = @('settingId', 'scope', 'present', 'valueKind', 'number', 'text')
function Find-Fix { param([string]$id, [string]$scope)
  foreach ($f in $SettingFixes) { if ($f.id -ceq $id -and $f.scope -ceq $scope) { return $f } }
  return $null
}
function Test-SeenList { param($v, [bool]$forTarget)
  if (-not (Test-List $v) -or $v.Count -lt 1 -or $v.Count -gt 20) { return $false }
  $seen = @{}
  foreach ($e in $v) {
    if (-not (Test-ExactKeys $e $SeenKeys)) { return $false }
    if (-not ($e['settingId'] -is [string]) -or -not ($e['scope'] -is [string])) { return $false }
    $f = Find-Fix $e['settingId'] $e['scope']
    if ($null -eq $f -or $f.action -cne $ActionId) { return $false }
    $k = $e['settingId'] + '|' + $e['scope']
    if ($seen.ContainsKey($k)) { return $false }
    $seen[$k] = $true
    if (-not ($e['present'] -is [bool])) { return $false }
    if ($null -ne $e['valueKind'] -and $SettingKinds -cnotcontains $e['valueKind']) { return $false }
    if ($null -ne $e['number'] -and -not ($e['number'] -is [long] -or $e['number'] -is [double])) { return $false }
    if ($null -ne $e['text'] -and -not ($e['text'] -is [string] -and $e['text'].Length -le 4096)) { return $false }
    if ($forTarget -and (-not $e['present'] -or $null -eq $e['valueKind'] -or $e['valueKind'] -eq 'other')) { return $false }
  }
  return $true
}
function Test-Field { param([string]$spec, $v)
  if ($spec -like 'oneOf?:*') { return ($null -eq $v -or ($v -is [string] -and $spec.Substring(7).Split('|') -ccontains $v)) }
  if ($spec -like 'oneOf:*') { return ($v -is [string] -and $spec.Substring(6).Split('|') -ccontains $v) }
  switch -casesensitive ($spec) {
    'string'  { return (Test-Text $v) }
    'string?' { return ($null -eq $v -or (Test-Text $v)) }
    'number'  { return (Test-Whole $v) }
    'path'    { return (Test-LocalPath $v) }
    'iso'     { return (Test-Iso $v) }
    'sid'     { return (Test-Sid $v) }
    'sid?'    { return ($null -eq $v -or (Test-Sid $v)) }
    'strings' {
      if (-not (Test-List $v) -or $v.Count -lt 1 -or $v.Count -gt 20) { return $false }
      $u = @{}
      foreach ($x in $v) { if (-not (Test-Text $x) -or $u.ContainsKey($x)) { return $false }; $u[$x] = 1 }
      return $true
    }
    'quarantine-ids' {
      if (-not (Test-List $v) -or $v.Count -lt 1 -or $v.Count -gt 20) { return $false }
      $u = @{}
      foreach ($x in $v) { if (-not (Test-QuarantineId $x) -or $u.ContainsKey($x)) { return $false }; $u[$x] = 1 }
      return $true
    }
    'settings' { return (Test-SeenList $v $true) }
  }
  return $false
}

function Test-State { param($s)
  if (-not ($s -is [System.Collections.IDictionary])) { return $false }
  $allowed = $StateSpec[$ActionId].Split(',')
  foreach ($k in (Get-Keys $s)) {
    if ($allowed -cnotcontains $k) { return $false }
    if ($k -match 'pass|secret|token|key|credential|cookie|wifi') { return $false }
  }
  return ((ConvertTo-TmJson $s $false).Length -le 12000)
}

# ---------- Validate the request against this script's own tables ----------
function Get-RequestFault {
  foreach ($k in (Get-Keys $Req)) { if ($PsKeys -cnotcontains $k) { return 'request: unexpected field' } }
  foreach ($k in $PsKeys) { if (-not $Req.Contains($k)) { return ('request.' + $k + ': is missing') } }
  if (-not ($Req['schema'] -is [long]) -or $Req['schema'] -ne 1) { return 'request.schema: must be 1' }
  if (-not (Test-JobId $Req['jobId'])) { return 'request.jobId: is not a job id' }
  if (-not ($Req['seq'] -is [long]) -or $Req['seq'] -lt 1) { return 'request.seq: is not a journal entry number' }
  # protect
  $p = $Req['protect']
  if (-not ($p -is [System.Collections.IDictionary])) { return 'request.protect: must be an object' }
  foreach ($k in (Get-Keys $p)) { if (@('appRoots', 'pids', 'paths', 'windowsDir', 'sids') -cnotcontains $k) { return 'request.protect: unexpected field' } }
  foreach ($k in @('appRoots', 'pids', 'paths')) { if (-not $p.Contains($k) -or -not (Test-List $p[$k]) -or $p[$k].Count -gt 200) { return ('request.protect.' + $k + ': must be a list') } }
  if ($p['appRoots'].Count -lt 1) { return 'request.protect.appRoots: must name this app''s folders' }
  foreach ($x in @($p['appRoots']) + @($p['paths'])) { if (-not ((Test-LocalPath $x) -or ($x -is [string] -and $x -cmatch '^[A-Za-z]:\\\z'))) { return 'request.protect: a folder is not a local path' } }
  if ($p['pids'].Count -lt 1) { return 'request.protect.pids: must name this app''s processes' }
  foreach ($x in $p['pids']) { if (-not (Test-Whole $x) -or $x -lt 1) { return 'request.protect.pids: must be process numbers' } }
  if ($p.Contains('windowsDir') -and -not (Test-LocalPath $p['windowsDir'])) { return 'request.protect.windowsDir: must be a local path' }
  if ($p.Contains('sids')) {
    if (-not (Test-List $p['sids']) -or $p['sids'].Count -gt 20) { return 'request.protect.sids: must be a short list' }
    foreach ($x in $p['sids']) { if (-not (Test-Sid $x)) { return 'request.protect.sids: must be account SIDs' } }
  }
  # target: exactly the fields of the action, each of its type
  $t = $Req['target']
  if (-not ($t -is [System.Collections.IDictionary])) { return 'request.target: must be an object' }
  $spec = @{}
  foreach ($pair in $TargetSpec[$ActionId].Split(';')) { $i = $pair.IndexOf('='); $spec[$pair.Substring(0, $i)] = $pair.Substring($i + 1) }
  foreach ($k in (Get-Keys $t)) { if (-not $spec.ContainsKey($k)) { return 'request.target: unexpected field' } }
  foreach ($k in @($spec.Keys)) {
    if (-not $t.Contains($k)) { return ('request.target.' + $k + ': is missing') }
    if (-not (Test-Field $spec[$k] $t[$k])) { return ('request.target.' + $k + ': is not valid') }
  }
  # expect and restore by mode
  if ($Mode -eq 'recheck') {
    if ($null -ne $Req['expect']) { return 'request.expect: must be null for a recheck' }
  } elseif (-not (Test-State $Req['expect'])) { return 'request.expect: is not a state of this action' }
  if ($Mode -eq 'put-back') {
    if (-not $ActionDef.putBack) { return 'request.mode: this action cannot be put back' }
    if (-not (Test-State $Req['restore'])) { return 'request.restore: is not a state of this action' }
  } elseif ($null -ne $Req['restore']) { return 'request.restore: must be null' }
  # The rules the contract adds per action.
  switch -casesensitive ($ActionId) {
    'remove-program' {
      $msi = ($t['method'] -eq 'msi')
      if ($msi -ne ($null -ne $t['productCode']) -or $msi -eq ($null -ne $t['uninstallString']) -or $msi -eq ($null -ne $t['uninstallerPath']) -or $msi -eq ($null -ne $t['signerSubject'])) { return 'request.target: the fields do not go with the removal method' }
      if ($msi -and ($t['productCode'] -cnotmatch '^\{[0-9A-Fa-f]{8}-([0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}\}\z' -or $t['productCode'] -cne $t['keyName'])) { return 'request.target.productCode: is not the entry''s product code' }
      if (-not $msi -and -not (Test-LocalPath $t['uninstallerPath'])) { return 'request.target.uninstallerPath: must be a local path' }
      if ($t['keyName'].Contains('\')) { return 'request.target.keyName: is not a key name' }
    }
    'remove-hosts-line' {
      if ($t['lineNumber'] -lt 1) { return 'request.target.lineNumber: must be 1 or more' }
      if ($t['path'] -cnotmatch '^[A-Za-z]:\\[Ww][Ii][Nn][Dd][Oo][Ww][Ss]\\[Ss][Yy][Ss][Tt][Ee][Mm]32\\[Dd][Rr][Ii][Vv][Ee][Rr][Ss]\\[Ee][Tt][Cc]\\[Hh][Oo][Ss][Tt][Ss]\z') { return 'request.target.path: must be the hosts file' }
    }
    'disable-scheduled-task' {
      $tp = $t['taskPath']
      $parts = $tp.Split('\')
      if (-not $tp.StartsWith('\') -or $parts.Length -lt 2 -or $tp -match '[/:*?"<>|]') { return 'request.target.taskPath: is not a task path' }
      for ($i = 1; $i -lt $parts.Length; $i++) { if ($parts[$i] -eq '' -or $parts[$i] -eq '.' -or $parts[$i] -eq '..') { return 'request.target.taskPath: is not a task path' } }
      if ($parts[$parts.Length - 1] -cne $t['taskName']) { return 'request.target.taskName: is not the last part of the task path' }
    }
    'remove-startup-entry' { if ($null -eq (Find-RunKey $t['kind'] $t['scope'] $t['location'])) { return 'request.target.location: is not a start-up key the scan reads' } }
    'disable-service' { if ($t['name'] -match '[\\/*?\[\]"]') { return 'request.target.name: is not a service name' } }
    'stop-service' { if ($t['name'] -match '[\\/*?\[\]"]') { return 'request.target.name: is not a service name' } }
    'disable-firewall-rule' { if ($t['ruleId'] -match '[*?\[\]]') { return 'request.target.ruleId: is not a rule id' } }
  }
  if ($t.Contains('values')) {
    $prof = $false
    foreach ($e in $t['values']) { if ($e['scope'] -eq 'profile') { $prof = $true } }
    if ($prof -ne ($null -ne $t['profileSid'])) { return 'request.target.profileSid: is needed when, and only when, a setting is the account''s' }
  }
  foreach ($name in @('expect', 'restore')) {
    $s = $Req[$name]
    if ($s -is [System.Collections.IDictionary] -and $s.Contains('values') -and -not (Test-SeenList $s['values'] $false)) { return ('request.' + $name + '.values: is not a list of this action''s settings') }
  }
  return $null
}

# The Run and RunOnce keys the scan reads, as (hive, path below it).
function Find-RunKey { param([string]$kind, [string]$scope, [string]$location)
  foreach ($k in $RunKeys) {
    if ($k.kind -cne $kind -or $k.scope -cne $scope) { continue }
    if ($scope -eq 'machine') {
      if ($location -ieq $k.key) { return @{ hive = 'HKLM'; sub = $location.Substring(5); sid = $null } }
      continue
    }
    $i = $k.key.IndexOf('<SID>')
    $head = $k.key.Substring(0, $i)
    $tail = $k.key.Substring($i + 5)
    if ($location.Length -gt $head.Length + $tail.Length -and $location.StartsWith($head, [StringComparison]::OrdinalIgnoreCase) -and $location.EndsWith($tail, [StringComparison]::OrdinalIgnoreCase)) {
      $sid = $location.Substring($head.Length, $location.Length - $head.Length - $tail.Length)
      if (Test-Sid $sid) { return @{ hive = 'HKU'; sub = $location.Substring(4); sid = $sid } }
    }
  }
  return $null
}

$fault = Get-RequestFault
if ($fault) { Write-Refused ('bad-request: ' + $fault) }
$T       = $Req['target']
$Expect  = $Req['expect']
$Restore = $Req['restore']
$JobId   = $Req['jobId']
$Protect = $Req['protect']

# ---------- Small helpers ----------
function Utc { param($d)
  if ($null -eq $d) { return $null }
  try {
    $u = ([DateTime]$d).ToUniversalTime()
    if ($u.Year -lt 1980) { return $null }
    return $u.ToString($IsoFormat, $Inv)
  } catch { return $null }
}
function Parse-Utc { param([string]$s)
  $d = [DateTime]::MinValue
  if ([DateTime]::TryParse($s, $Inv, [Globalization.DateTimeStyles]'AdjustToUniversal,AssumeUniversal', [ref]$d)) { return $d }
  return $null
}
function EnvOr { param([string]$name, [string]$fallback)
  $v = [Environment]::GetEnvironmentVariable($name)
  if ($v) { return $v }
  return $fallback
}
function PathKey { param([string]$p) if (-not $p) { return '' }; return $p.Replace('/', '\').TrimEnd('\').ToLowerInvariant() }
function Under { param([string]$p, [string]$root)
  if (-not $p -or -not $root) { return $false }
  $k = PathKey $p; $r = PathKey $root
  return ($k -eq $r -or $k.StartsWith($r + '\'))
}
function Leaf { param([string]$p)
  if (-not $p) { return '' }
  $t = $p.TrimEnd('\'); $i = $t.LastIndexOf('\')
  if ($i -lt 0) { return $t }
  return $t.Substring($i + 1)
}
function Parent { param([string]$p)
  if (-not $p) { return '' }
  $t = $p.TrimEnd('\'); $i = $t.LastIndexOf('\')
  if ($i -le 0) { return '' }
  $d = $t.Substring(0, $i)
  if ($d -match '^[A-Za-z]:$') { return $d + '\' }
  return $d
}
function NameKey { param([string]$n) if (-not $n) { return '' }; $k = $n.ToLowerInvariant(); if ($k.EndsWith('.exe')) { $k = $k.Substring(0, $k.Length - 4) }; return $k }

$SysRoot  = (EnvOr 'SystemRoot' 'C:\Windows').TrimEnd('\')
$SysDrive = (EnvOr 'SystemDrive' 'C:').TrimEnd('\').ToUpperInvariant()
$ProgData = (EnvOr 'ProgramData' 'C:\ProgramData').TrimEnd('\')

$script:MachineVars = @{}
foreach ($n in @('SystemRoot', 'windir', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData',
                 'ALLUSERSPROFILE', 'PUBLIC', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432')) {
  $v = [Environment]::GetEnvironmentVariable($n)
  if ($v) { $script:MachineVars[$n.ToLowerInvariant()] = $v }
}
# %NAME% for the names that mean the same for everyone; anything else is left as written.
function Expand-MachineVars { param([string]$s)
  if (-not $s -or $s.IndexOf('%') -lt 0) { return $s }
  return [regex]::Replace($s, '%([^%\\/:*?"<>|]+)%', {
    param($m)
    $k = $m.Groups[1].Value.ToLowerInvariant()
    if ($script:MachineVars.ContainsKey($k)) { return $script:MachineVars[$k] }
    return $m.Value
  })
}
# The program a command line starts, as a full path, or $null when it cannot be told.
function Get-ExeOf { param([string]$cmd)
  if (-not $cmd) { return $null }
  $c = (Expand-MachineVars $cmd.Trim())
  if ($c.StartsWith('\??\')) { $c = $c.Substring(4) }
  if ($c -match '^\\SystemRoot\\') { $c = $SysRoot + $c.Substring(11) }
  elseif ($c -match '^system32\\') { $c = $SysRoot + '\' + $c }
  $exe = $null
  if ($c.StartsWith('"')) { $e = $c.IndexOf('"', 1); if ($e -gt 1) { $exe = $c.Substring(1, $e - 1) } }
  if (-not $exe) {
    $m = [regex]::Match($c, '^(.+?\.(exe|com|scr|pif|bat|cmd|msi|dll|vbs|js|ps1|sys))(?=\s|,|$)', 'IgnoreCase')
    if ($m.Success) { $exe = $m.Groups[1].Value } else { $exe = @($c -split '\s+')[0] }
  }
  $exe = "$exe".Trim().Trim('"')
  if ($exe -match '^[A-Za-z]:\\') { return $exe }
  if ($exe -and $exe.IndexOf('\') -lt 0 -and $exe.IndexOf('/') -lt 0) {
    if ($exe -notmatch '\.[A-Za-z0-9]{2,4}$') { $exe = $exe + '.exe' }
    return ($SysRoot + '\System32\' + $exe)
  }
  return $null
}

# ---------- Failures of re-check facts ----------
$script:Fails = New-Object System.Collections.ArrayList
function Clear-Fails { $script:Fails.Clear() }
function Add-Fail { param($fact, [string]$code, [string]$detail)
  $e = $code
  if ($detail) { $e = $code + ': ' + $detail }
  [void]$script:Fails.Add(@{ fact = $fact; code = $code; error = $e; status = $ErrStatus[$code] })
}
function Get-FailsOf { param([string]$status) return @($script:Fails | Where-Object { $_.status -eq $status }) }
function Get-Differs {
  $d = New-Object System.Collections.ArrayList
  foreach ($f in $script:Fails) { if ($f.fact -and -not $d.Contains($f.fact)) { [void]$d.Add($f.fact) } }
  return @($d.ToArray())
}

# ---------- Native seams ----------
# Every place this script touches Windows is one of the functions below. Each
# does one thing. The test harness swaps each for a fake (by alias), so their
# bodies are parse-checked only until they run on a real Windows PC.

function Test-TmIsAdmin {
  try {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent()
    return [bool]((New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
  } catch { return $false }
}
function Get-TmCurrentSid { return [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
function Test-TmWow64 { return ([IntPtr]::Size -eq 4 -and [bool]$env:PROCESSOR_ARCHITEW6432) }
function Get-TmNowUtc { return [DateTime]::UtcNow }

function Open-TmBaseKey { param([string]$hive)
  $view = [Microsoft.Win32.RegistryView]::Registry64
  if ($hive -ceq 'HKLM') { return [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view) }
  if ($hive -ceq 'HKU') { return [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::Users, $view) }
  throw 'error: unknown registry hive'
}
# One registry value: whether its key and the value are there, its kind
# (RegistryValueKind name) and its data as stored (never expanded).
function Read-TmRegValue { param([string]$hive, [string]$sub, [string]$name)
  $base = Open-TmBaseKey $hive
  try {
    $k = $base.OpenSubKey($sub, $false)
    if ($null -eq $k) { return @{ keyExists = $false; present = $false; kind = $null; data = $null } }
    try {
      if (@($k.GetValueNames()) -notcontains $name) { return @{ keyExists = $true; present = $false; kind = $null; data = $null } }
      $kind = "$($k.GetValueKind($name))"
      $data = $k.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      return @{ keyExists = $true; present = $true; kind = $kind; data = $data }
    } finally { $k.Close() }
  } finally { $base.Close() }
}
function Test-TmRegKey { param([string]$hive, [string]$sub)
  $base = Open-TmBaseKey $hive
  try {
    $k = $base.OpenSubKey($sub, $false)
    if ($null -eq $k) { return $false }
    $k.Close()
    return $true
  } finally { $base.Close() }
}
function Get-TmSubKeyNames { param([string]$hive, [string]$sub)
  $base = Open-TmBaseKey $hive
  try {
    $k = $base
    if ($sub) { $k = $base.OpenSubKey($sub, $false) }
    if ($null -eq $k) { return @() }
    return @($k.GetSubKeyNames())
  } finally { $base.Close() }
}
function Write-TmRegValue { param([string]$hive, [string]$sub, [string]$name, [string]$kind, $data)
  $base = Open-TmBaseKey $hive
  try {
    $k = $base.CreateSubKey($sub)
    if ($null -eq $k) { throw 'access-denied: the registry key could not be opened for writing' }
    try { $k.SetValue($name, $data, [Microsoft.Win32.RegistryValueKind]$kind) } finally { $k.Close() }
  } finally { $base.Close() }
}
function Remove-TmRegValue { param([string]$hive, [string]$sub, [string]$name)
  $base = Open-TmBaseKey $hive
  try {
    $k = $base.OpenSubKey($sub, $true)
    if ($null -eq $k) { return }
    try { $k.DeleteValue($name, $false) } finally { $k.Close() }
  } finally { $base.Close() }
}

# A process by number, with the same fields the scan read (Win32_Process).
function Get-TmProcess { param([long]$id)
  $p = @(Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = ' + [string][long]$id) -Property ProcessId, Name, ExecutablePath, CreationDate -OperationTimeoutSec 20)
  if ($p.Count -eq 0) { return $null }
  return @{ pid = [long]$p[0].ProcessId; name = "$($p[0].Name)"; path = $p[0].ExecutablePath; startUtc = (Utc $p[0].CreationDate) }
}
function Stop-TmProcess { param([long]$id) Stop-Process -Id $id -Force -ErrorAction Stop }
function Get-TmRunningPaths { return @(Get-CimInstance -ClassName Win32_Process -Property ExecutablePath -OperationTimeoutSec 20 | ForEach-Object { $_.ExecutablePath } | Where-Object { $_ }) }

function Get-TmServiceLive { param([string]$name)
  $s = @(Get-CimInstance -ClassName Win32_Service -Property Name, State, ProcessId -OperationTimeoutSec 20 | Where-Object { "$($_.Name)" -eq $name })
  if ($s.Count -eq 0) { return @{ exists = $false; state = $null; pid = $null } }
  $st = 'other'
  if ("$($s[0].State)" -eq 'Running') { $st = 'running' } elseif ("$($s[0].State)" -eq 'Stopped') { $st = 'stopped' }
  return @{ exists = $true; state = $st; pid = [long]$s[0].ProcessId }
}
# Asks the Service Control Manager to stop the service and waits. Never forces.
function Stop-TmService { param([string]$name, [int]$waitSec)
  $sc = New-Object System.ServiceProcess.ServiceController $name
  try {
    $sc.Stop()
    $sc.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds($waitSec))
  } finally { $sc.Dispose() }
}
function Invoke-TmSc { param([string[]]$argv)
  $exe = $SysRoot + '\System32\sc.exe'
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $null = & $exe @argv 2>&1; return [int]$LASTEXITCODE } finally { $ErrorActionPreference = $old }
}
function Invoke-TmNetsh { param([string[]]$argv)
  $exe = $SysRoot + '\System32\netsh.exe'
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $null = & $exe @argv 2>&1; return [int]$LASTEXITCODE } finally { $ErrorActionPreference = $old }
}

function Get-TmAdapter { param([string]$alias)
  $a = @(Get-NetAdapter -IncludeHidden -ErrorAction Stop | Where-Object { "$($_.Name)" -eq $alias })
  if ($a.Count -ne 1) { return @{ exists = $false; enabled = $null } }
  return @{ exists = $true; enabled = [bool]("$($a[0].AdminStatus)" -eq 'Up') }
}
function Set-TmAdapterEnabled { param([string]$alias, [bool]$on)
  $a = @(Get-NetAdapter -IncludeHidden -ErrorAction Stop | Where-Object { "$($_.Name)" -eq $alias })
  if ($a.Count -ne 1) { throw 'tool-failed: the network adapter was not found' }
  if ($on) { Enable-NetAdapter -InputObject $a[0] -Confirm:$false -ErrorAction Stop } else { Disable-NetAdapter -InputObject $a[0] -Confirm:$false -ErrorAction Stop }
}

# Windows Installer: is this product code installed (state 5)?
function Test-TmMsiProduct { param([string]$code)
  $inst = New-Object -ComObject WindowsInstaller.Installer
  try {
    $state = $inst.GetType().InvokeMember('ProductState', [Reflection.BindingFlags]::GetProperty, $null, $inst, @($code))
    return ([int]$state -eq 5)
  } finally { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($inst) } catch { } }
}
function Get-TmSignature { param([string]$path)
  $s = Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop
  $subject = $null
  if ($s.SignerCertificate) { $subject = "$($s.SignerCertificate.Subject)" }
  return @{ status = "$($s.Status)"; subject = $subject; isOsBinary = [bool]$s.IsOSBinary }
}
# Starts a program by its full path and waits. $arguments is passed as given,
# never through a shell.
function Invoke-TmProgram { param([string]$exe, $arguments, [int]$waitMs)
  $p = $null
  if ($null -eq $arguments -or "$arguments" -eq '') { $p = Start-Process -FilePath $exe -PassThru -ErrorAction Stop }
  else { $p = Start-Process -FilePath $exe -ArgumentList $arguments -PassThru -ErrorAction Stop }
  if (-not $p.WaitForExit($waitMs)) { return @{ timedOut = $true; exitCode = $null } }
  return @{ timedOut = $false; exitCode = [int]$p.ExitCode }
}

# A file or folder: there, not there, or "Windows would not say" (unreadable).
function Get-TmFileInfo { param([string]$p)
  $i = $null
  try { $i = Get-Item -LiteralPath $p -Force -ErrorAction Stop }
  catch [System.Management.Automation.ItemNotFoundException] { return @{ exists = $false; unreadable = $false } }
  catch { return @{ exists = $false; unreadable = $true } }
  $dir = [bool]$i.PSIsContainer
  $size = $null
  if (-not $dir) { $size = [long]$i.Length }
  return @{ exists = $true; unreadable = $false; isDir = $dir; isReparse = [bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint)
            sizeBytes = $size; createdUtc = (Utc $i.CreationTimeUtc); modifiedUtc = (Utc $i.LastWriteTimeUtc) }
}
# A fixed drive inside the PC: Windows calls it fixed AND its disk is not on USB, SD or MMC.
function Get-TmDriveFixed { param([string]$drive)
  $di = New-Object IO.DriveInfo ($drive + '\')
  if ("$($di.DriveType)" -ne 'Fixed') { return $false }
  try {
    $disk = Get-Partition -DriveLetter $drive.Substring(0, 1) -ErrorAction Stop | Get-Disk -ErrorAction Stop
    if (@('USB', 'SD', 'MMC', 'Unknown', '1394') -contains "$($disk.BusType)") { return $false }
  } catch { return $false }
  return $true
}
function Get-TmFixedDrives { return @([IO.DriveInfo]::GetDrives() | Where-Object { "$($_.DriveType)" -eq 'Fixed' } | ForEach-Object { $_.Name.Substring(0, 2).ToUpperInvariant() }) }
function Get-TmSha256 { param([string]$path) return (Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() }
function Get-TmSddl { param([string]$path) return "$((Get-Acl -LiteralPath $path -ErrorAction Stop).Sddl)" }
# Writes only the access part (DACL) of an SDDL: the owner is left alone.
function Set-TmSddl { param([string]$path, [string]$sddl)
  $acl = Get-Acl -LiteralPath $path -ErrorAction Stop
  $acl.SetSecurityDescriptorSddlForm($sddl, [System.Security.AccessControl.AccessControlSections]::Access)
  Set-Acl -LiteralPath $path -AclObject $acl -ErrorAction Stop
}
function Get-TmZoneText { param([string]$path)
  try {
    $z = Get-Content -LiteralPath $path -Stream 'Zone.Identifier' -Raw -ErrorAction Stop
    if ($null -eq $z) { return $null }
    $z = "$z"
    if ($z.Length -gt 1024) { $z = $z.Substring(0, 1024) }
    return $z
  } catch { return $null }
}
# Creates the folder (and any missing parents) and locks the folder itself:
# inheritance off, SYSTEM and Administrators only, by SID.
function New-TmLockedFolder { param([string]$path)
  [void][IO.Directory]::CreateDirectory($path)
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetSecurityDescriptorSddlForm($LockedFolderSddl)
  Set-Acl -LiteralPath $path -AclObject $acl -ErrorAction Stop
}
# Is this folder locked as above: rules protected, and every Allow rule for SYSTEM or Administrators?
function Test-TmLockedFolder { param([string]$path)
  $acl = Get-Acl -LiteralPath $path -ErrorAction Stop
  if (-not $acl.AreAccessRulesProtected) { return $false }
  foreach ($r in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
    if ("$($r.AccessControlType)" -ne 'Allow') { continue }
    if (@('S-1-5-18', 'S-1-5-32-544') -notcontains $r.IdentityReference.Value) { return $false }
  }
  return $true
}
function Move-TmFile { param([string]$from, [string]$to) [IO.File]::Move($from, $to) }
# Writes a NEW file; never overwrites one.
function Write-TmNewTextFile { param([string]$path, [string]$text)
  $fs = New-Object IO.FileStream ($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $b = [Text.Encoding]::UTF8.GetBytes($text); $fs.Write($b, 0, $b.Length) } finally { $fs.Dispose() }
}
function Read-TmTextFile { param([string]$path) return [IO.File]::ReadAllText($path) }
# One file, by its full path. Never a folder.
function Remove-TmFile { param([string]$path) [IO.File]::Delete($path) }
function Read-TmFileBytes { param([string]$path) return ,([IO.File]::ReadAllBytes($path)) }
# Fix-and-join (actions ADV2-08): the new bytes go to a file beside the old one
# and are then swapped in, so a write cut off part way never leaves half a
# hosts file. File.Replace keeps the old file's permissions and attributes.
# [VERIFY on the bench: Replace on the hosts file while Defender watches it.]
function Write-TmFileBytes { param([string]$path, [byte[]]$bytes)
  $tmp = $path + '.tm-' + [Guid]::NewGuid().ToString('N').Substring(0, 8) + '.tmp'
  try {
    [IO.File]::WriteAllBytes($tmp, $bytes)
    if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, $null) } else { [IO.File]::Move($tmp, $path) }
  } finally {
    if ([IO.File]::Exists($tmp)) { try { [IO.File]::Delete($tmp) } catch { } }
  }
}
function Get-TmChildDirs { param([string]$path)
  if (-not [IO.Directory]::Exists($path)) { return @() }
  return @([IO.Directory]::GetDirectories($path) | ForEach-Object { Leaf $_ })
}
# Where a shortcut points. Opening a .lnk this way only reads it.
function Get-TmShortcutTarget { param([string]$path)
  $shell = $null
  try {
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($path)
    return @{ target = "$($lnk.TargetPath)"; arguments = "$($lnk.Arguments)" }
  } catch { return $null }
  finally { if ($shell) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch { } } }
}

# Microsoft Defender's own exclusion lists (not the policy ones).
$MpProps = @{ path = 'ExclusionPath'; process = 'ExclusionProcess'; extension = 'ExclusionExtension'; ip = 'ExclusionIpAddress' }
function Get-TmMpList { param([string]$kind)
  $mp = Get-MpPreference -ErrorAction Stop
  return @($mp.($MpProps[$kind]) | Where-Object { $null -ne $_ } | ForEach-Object { "$_" })
}
function Remove-TmMpExclusion { param([string]$kind, [string]$value)
  switch ($kind) {
    'path'      { Remove-MpPreference -ExclusionPath $value -ErrorAction Stop }
    'process'   { Remove-MpPreference -ExclusionProcess $value -ErrorAction Stop }
    'extension' { Remove-MpPreference -ExclusionExtension $value -ErrorAction Stop }
    'ip'        { Remove-MpPreference -ExclusionIpAddress $value -ErrorAction Stop }
  }
}
function Add-TmMpExclusion { param([string]$kind, [string]$value)
  switch ($kind) {
    'path'      { Add-MpPreference -ExclusionPath $value -ErrorAction Stop }
    'process'   { Add-MpPreference -ExclusionProcess $value -ErrorAction Stop }
    'extension' { Add-MpPreference -ExclusionExtension $value -ErrorAction Stop }
    'ip'        { Add-MpPreference -ExclusionIpAddress $value -ErrorAction Stop }
  }
}

# A scheduled task through the Task Scheduler's own interface (no wildcards):
# whether it is there and switched on, and each program action as the scan
# writes it ("<command> <arguments>").
function Get-TmTaskInfo { param([string]$taskPath)
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $folder = Parent $taskPath
  if (-not $folder) { $folder = '\' }
  $task = $null
  try { $task = $svc.GetFolder($folder).GetTask((Leaf $taskPath)) } catch { return @{ exists = $false; enabled = $null; commands = @() } }
  $cmds = New-Object System.Collections.ArrayList
  foreach ($a in @($task.Definition.Actions)) {
    if ([int]$a.Type -ne 0) { continue }
    $prog = "$($a.Path)".Trim()
    if (-not $prog) { continue }
    $c = $prog
    if ("$($a.Arguments)") { $c = $prog + ' ' + "$($a.Arguments)" }
    [void]$cmds.Add($c)
  }
  return @{ exists = $true; enabled = [bool]$task.Enabled; commands = @($cmds.ToArray()) }
}
function Set-TmTaskEnabled { param([string]$taskPath, [bool]$on)
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $folder = Parent $taskPath
  if (-not $folder) { $folder = '\' }
  $task = $svc.GetFolder($folder).GetTask((Leaf $taskPath))
  $task.Enabled = $on
}

function Get-TmFirewallRule { param([string]$ruleId)
  $r = @(Get-NetFirewallRule -Name ([Management.Automation.WildcardPattern]::Escape($ruleId)) -PolicyStore PersistentStore -ErrorAction SilentlyContinue)
  if ($r.Count -ne 1) { return @{ exists = $false; enabled = $null; program = $null } }
  $app = $null
  try { $app = "$((Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $r[0] -ErrorAction Stop).Program)" } catch { $app = $null }
  return @{ exists = $true; enabled = [bool]("$($r[0].Enabled)" -eq 'True'); program = $app }
}
function Set-TmFirewallRuleEnabled { param([string]$ruleId, [bool]$on)
  $r = @(Get-NetFirewallRule -Name ([Management.Automation.WildcardPattern]::Escape($ruleId)) -PolicyStore PersistentStore -ErrorAction Stop)
  if ($r.Count -ne 1) { throw 'tool-failed: the firewall rule was not found' }
  if ($on) { Enable-NetFirewallRule -InputObject $r[0] -ErrorAction Stop } else { Disable-NetFirewallRule -InputObject $r[0] -ErrorAction Stop }
}

function Get-TmLocalUser { param([string]$sid)
  $u = $null
  try { $u = Get-LocalUser -SID $sid -ErrorAction Stop } catch { return @{ exists = $false; name = $null; enabled = $null } }
  return @{ exists = $true; name = "$($u.Name)"; enabled = [bool]$u.Enabled }
}
function Set-TmLocalUserEnabled { param([string]$sid, [bool]$on)
  if ($on) { Enable-LocalUser -SID $sid -ErrorAction Stop } else { Disable-LocalUser -SID $sid -ErrorAction Stop }
}
# Members of the built-in Administrators group, by SID. Get-LocalGroupMember
# is known to throw on a member SID with no account behind it; then the group
# is read through ADSI, found by its SID's translated name.
function Get-TmAdminMemberSids {
  try { return @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction Stop | ForEach-Object { "$($_.SID.Value)" }) } catch { }
  $nt = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544').Translate([Security.Principal.NTAccount]).Value
  $gname = $nt.Substring($nt.IndexOf('\') + 1)
  $g = [ADSI]('WinNT://./' + $gname + ',group')
  $out = New-Object System.Collections.ArrayList
  foreach ($m in @($g.psbase.Invoke('Members'))) {
    $bytes = $m.GetType().InvokeMember('objectSid', [Reflection.BindingFlags]::GetProperty, $null, $m, $null)
    [void]$out.Add((New-Object Security.Principal.SecurityIdentifier ([byte[]]$bytes, 0)).Value)
  }
  return @($out.ToArray())
}

# ---------- Shared checks ----------
# Why a path may never be touched, or '' when nothing forbids it. Checked here
# on the PC, as well as in main: any drive's \Windows and the Windows folder
# this PC reports, this app's folders, the folders of things labelled ours,
# a short (8.3) name, and a reparse point anywhere along the path.
function Get-PathProtection { param([string]$p, [bool]$walk)
  if (-not (Test-LocalPath $p)) { return 'not a full local path' }
  $k = PathKey $p
  if ($k -match '^[a-z]:\\windows(\\|$)') { return 'it is in the Windows folder' }
  if (Under $p $SysRoot) { return 'it is in the Windows folder' }
  if ($Protect.Contains('windowsDir') -and (Under $p $Protect['windowsDir'])) { return 'it is in the Windows folder' }
  foreach ($r in $Protect['appRoots']) { if (Under $p $r) { return 'it is part of this app' } }
  foreach ($r in $Protect['paths']) { if (Under $p $r) { return 'it belongs to the shop''s own support agent' } }
  foreach ($s in $p.Split('\')) { if ($s -match '~[0-9]') { return 'the path uses a short name, so where it really leads cannot be told' } }
  if ($walk) {
    $cur = $p
    while ($cur -and $cur -notmatch '^[A-Za-z]:\\?$') {
      $i = Get-TmFileInfo $cur
      if ($i.exists -and $i.isReparse) { return 'the path goes through a link (reparse point)' }
      $cur = Parent $cur
    }
  }
  return ''
}
function Add-ProtectFails { param([string]$p, [bool]$walk, [bool]$signature)
  $why = Get-PathProtection $p $walk
  if ($why) { Add-Fail 'target-not-protected' 'protected-target' $why; return }
  if ($signature) {
    $i = Get-TmFileInfo $p
    if ($i.exists -and -not $i.isDir) {
      try {
        $s = Get-TmSignature $p
        if ($s.isOsBinary) { Add-Fail 'target-not-protected' 'protected-target' 'it is signed by Microsoft as part of Windows' }
      } catch { }
    }
  }
}
function Add-PidFails { param([long]$id)
  if ($id -lt 5 -or $id -eq $PID -or (@($Protect['pids']) -contains $id)) { Add-Fail 'target-not-protected' 'protected-target' 'it is part of Windows or of this app' }
}
function Get-ErrCode { param($err)
  $m = ''
  try { $m = "$($err.Exception.Message)" } catch { $m = '' }
  $c = ($m -split ':')[0].Trim()
  if ($ErrStatus.ContainsKey($c) -and $ErrStatus[$c] -eq 'failed') { return $m }
  $e = $err.Exception
  while ($e) {
    if ($e -is [System.UnauthorizedAccessException] -or $e -is [System.Security.SecurityException]) { return 'access-denied' }
    if ($e -is [System.IO.IOException] -and ($e.HResult -band 0xFFFF) -in @(32, 33)) { return 'in-use' }
    if ($e -is [System.ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq 5) { return 'access-denied' }
    $e = $e.InnerException
  }
  if ($m -match 'Access is denied|0x80070005') { return 'access-denied' }
  return 'tool-failed'
}

# ---------- Registry values as the scan writes them ----------
$KindNames = @{ DWord = 'dword'; QWord = 'qword'; String = 'string'; ExpandString = 'expand-string'; MultiString = 'multi-string'; Binary = 'binary' }
$KindBack  = @{ 'dword' = 'DWord'; 'qword' = 'QWord'; 'string' = 'String'; 'expand-string' = 'ExpandString'; 'multi-string' = 'MultiString'; 'binary' = 'Binary' }
# @{ seen = [ordered]{settingId, scope, present, valueKind, number, text}; cut = bool }
function ConvertTo-Seen { param([string]$id, [string]$scope, $r)
  $s = [ordered]@{ settingId = $id; scope = $scope; present = $false; valueKind = $null; number = $null; text = $null }
  $cut = $false
  if (-not $r.present) { return @{ seen = $s; cut = $false } }
  $s.present = $true
  $kind = 'other'
  if ($KindNames.ContainsKey([string]$r.kind)) { $kind = $KindNames[[string]$r.kind] }
  $s.valueKind = $kind
  $v = $r.data
  switch ($kind) {
    'dword' { $n = [long]$v; if ($n -lt 0) { $n = $n + 4294967296 }; $s.number = $n }
    'qword' { $s.number = [long]$v }
    'binary' {
      $b = [byte[]]$v
      $s.number = [long]$b.Length
      if ($b.Length -gt 512) { $cut = $true; $s.text = [BitConverter]::ToString($b, 0, 512).Replace('-', '') }
      elseif ($b.Length -gt 0) { $s.text = [BitConverter]::ToString($b).Replace('-', '') } else { $s.text = '' }
    }
    'multi-string' { $t = (@($v) | ForEach-Object { "$_" }) -join "`n"; if ($t.Length -gt 4096) { $t = $t.Substring(0, 4096); $cut = $true }; $s.text = $t }
    'other' { $cut = $true }
    default { $t = "$v"; if ($t.Length -gt 4096) { $t = $t.Substring(0, 4096); $cut = $true }; $s.text = $t }
  }
  return @{ seen = $s; cut = $cut }
}
# The data to write for a seen value, typed for SetValue.
function ConvertFrom-Seen { param($e)
  switch ([string]$e['valueKind']) {
    'dword' {
      $n = [long]$e['number']
      if ($n -lt 0 -or $n -gt 4294967295) { throw 'error: a number is out of range for a DWORD' }
      if ($n -gt 2147483647) { $n = $n - 4294967296 }
      return [int]$n
    }
    'qword' { return [long]$e['number'] }
    'string' { return [string]$e['text'] }
    'expand-string' { return [string]$e['text'] }
    'multi-string' { if ([string]$e['text'] -eq '') { return ,([string[]]@()) }; return ,([string[]]([string]$e['text']).Split("`n")) }
    'binary' {
      $h = [string]$e['text']
      if ($h.Length % 2 -ne 0 -or $h -notmatch '^[0-9A-Fa-f]*$') { throw 'error: binary data is not hex' }
      $b = New-Object byte[] ($h.Length / 2)
      for ($i = 0; $i -lt $b.Length; $i++) { $b[$i] = [Convert]::ToByte($h.Substring($i * 2, 2), 16) }
      return ,$b
    }
  }
  throw 'error: this kind of value cannot be written back'
}

# ======================================================================
# The actions. Each has:
#   Read     ($t, $hint)  -> @{ state = <the action's state fields>; x = <what the checks need> }
#   Facts    ($t, $r)     adds the re-check facts that do not hold (Add-Fail)
#   Already  ($t, $r)     true when the change is already so
#   Same     the fact named when the state is not what was expected
#   Apply    ($t, $r)     makes the change; may return @{ hint; notes; failHint }
#   Want     ($t, $before, $out, $after) -> the state the change should leave
#   Restore  ($t, $r, $expect, $restore) writes the earlier state back (put-back)
# ======================================================================
$H = @{}

# ---------- stop-process ----------
$H['stop-process'] = @{
  Same = 'process-same'
  Read = { param($t, $hint)
    $p = Get-TmProcess $t['pid']
    $match = $false
    if ($p) { $match = ((PathKey $p.path) -eq (PathKey $t['path']) -and $p.startUtc -ceq $t['startUtc'] -and (NameKey $p.name) -eq (NameKey $t['name'])) }
    return @{ state = [ordered]@{ running = [bool]$match }; x = @{ p = $p; match = $match } }
  }
  Facts = { param($t, $r)
    Add-PidFails $t['pid']
    Add-ProtectFails $t['path'] $false $true
    if ($r.x.p -and -not $r.x.match) {
      if (-not $r.x.p.path) { Add-Fail 'process-same' 'changed' 'Windows did not give the program path of the process with this number' }
      else { Add-Fail 'process-same' 'changed' 'the process with this number is not the program the scan saw' }
    }
  }
  Already = { param($t, $r) return ($null -eq $r.x.p) }
  Apply = { param($t, $r)
    Stop-TmProcess $t['pid']
    for ($i = 0; $i -lt $ProcessGoneChecks; $i++) {
      if ($null -eq (Get-TmProcess $t['pid'])) { break }
      Start-Sleep -Milliseconds 250
    }
    return $null
  }
  Want = { param($t, $before, $out, $after) return [ordered]@{ running = $false } }
}

# ---------- Services ----------
function Get-ServiceConfig { param([string]$name)
  $sub = 'SYSTEM\CurrentControlSet\Services\' + $name
  $ip = Read-TmRegValue 'HKLM' $sub 'ImagePath'
  if (-not $ip.keyExists) { return @{ exists = $false } }
  $st = Read-TmRegValue 'HKLM' $sub 'Start'
  $dl = Read-TmRegValue 'HKLM' $sub 'DelayedAutostart'
  $dll = Read-TmRegValue 'HKLM' ($sub + '\Parameters') 'ServiceDll'
  if (-not $dll.present) { $dll = Read-TmRegValue 'HKLM' $sub 'ServiceDll' }
  $mode = $null
  if ($st.present) {
    switch ([string]$st.data) { '0' { $mode = 'boot' } '1' { $mode = 'system' } '2' { $mode = 'auto' } '3' { $mode = 'manual' } '4' { $mode = 'disabled' } }
  }
  $image = $null
  if ($ip.present) { $image = [string]$ip.data }
  $dllPath = $null
  if ($dll.present) { $dllPath = [string]$dll.data }
  $exe = Get-ExeOf $image
  if ($exe -and (Leaf $exe) -ieq 'svchost.exe' -and $dllPath) { $d = Get-ExeOf ('"' + $dllPath.Trim().Trim('"') + '"'); if ($d) { $exe = $d } }
  return @{ exists = $true; imagePath = $image; exe = $exe; startMode = $mode; delayedStart = [bool]($dl.present -and [long]$dl.data -eq 1) }
}

$H['stop-service'] = @{
  Same = 'service-process-same'
  Read = { param($t, $hint)
    $live = Get-TmServiceLive $t['name']
    $cfg = Get-ServiceConfig $t['name']
    $st = 'missing'
    if ($live.exists) { $st = $live.state }
    return @{ state = [ordered]@{ state = $st }; x = @{ live = $live; cfg = $cfg } }
  }
  Facts = { param($t, $r)
    Add-PidFails $t['pid']
    Add-ProtectFails $t['exePath'] $false $true
    if ($r.x.cfg.exists -and $r.x.cfg.exe) { $why = Get-PathProtection $r.x.cfg.exe $false; if ($why) { Add-Fail 'target-not-protected' 'protected-target' $why } }
    if (-not $r.x.live.exists -or -not $r.x.cfg.exists) { Add-Fail 'service-same' 'changed' 'the service is no longer there'; return }
    if ((PathKey $r.x.cfg.exe) -ne (PathKey $t['exePath'])) { Add-Fail 'service-same' 'changed' 'the service now runs a different program' }
    if ($r.x.live.state -eq 'running' -and $r.x.live.pid -ne $t['pid']) { Add-Fail 'service-process-same' 'changed' 'the service is running as a different process' }
  }
  Already = { param($t, $r) return ($r.x.live.exists -and $r.x.live.state -eq 'stopped') }
  Apply = { param($t, $r) Stop-TmService $t['name'] $ServiceStopSec; return $null }
  Want = { param($t, $before, $out, $after) return [ordered]@{ state = 'stopped' } }
}

$H['disable-service'] = @{
  Same = 'service-same'
  Read = { param($t, $hint)
    $cfg = Get-ServiceConfig $t['name']
    $s = [ordered]@{ startMode = $null; delayedStart = $null }
    if ($cfg.exists) { $s.startMode = $cfg.startMode; $s.delayedStart = $cfg.delayedStart }
    return @{ state = $s; x = @{ cfg = $cfg } }
  }
  Facts = { param($t, $r)
    Add-ProtectFails $t['exePath'] $false $true
    $c = $r.x.cfg
    if ($c.exists -and $c.exe) { $why = Get-PathProtection $c.exe $false; if ($why) { Add-Fail 'target-not-protected' 'protected-target' $why } }
    if (-not $c.exists) { Add-Fail 'service-same' 'changed' 'the service is no longer there'; return }
    if ($c.imagePath -cne $t['imagePath'] -or (PathKey $c.exe) -ne (PathKey $t['exePath'])) { Add-Fail 'service-same' 'changed' 'the service now runs a different program' }
    elseif ($c.startMode -ne 'disabled' -and $c.startMode -ne $t['startMode']) { Add-Fail 'service-same' 'changed' 'the service starts differently from when the scan looked' }
  }
  Already = { param($t, $r) return ($r.x.cfg.exists -and $r.x.cfg.startMode -eq 'disabled') }
  # Review ADV2-01: put-back re-runs Facts, so a service re-pointed at another
  # program since the fix is never switched back on.
  BackUsesFacts = $true
  Apply = { param($t, $r)
    $code = Invoke-TmSc @('config', $t['name'], 'start=', 'disabled')
    if ($code -eq 5) { throw 'access-denied' }
    if ($code -ne 0) { throw ('tool-failed: Windows'' service tool ended with code ' + $code) }
    return $null
  }
  # Switching off leaves the "delayed" mark as it is; only the start mode is the change.
  Want = { param($t, $before, $out, $after) return [ordered]@{ startMode = 'disabled'; delayedStart = $after.delayedStart } }
  Restore = { param($t, $r, $expect, $restore)
    $m = $null
    switch ([string]$restore['startMode']) { 'auto' { $m = 'auto'; if ($restore['delayedStart'] -eq $true) { $m = 'delayed-auto' } } 'manual' { $m = 'demand' } 'boot' { $m = 'boot' } 'system' { $m = 'system' } }
    if (-not $m) { throw 'error: the start mode to put back is not one this script writes' }
    $code = Invoke-TmSc @('config', $t['name'], 'start=', $m)
    if ($code -eq 5) { throw 'access-denied' }
    if ($code -ne 0) { throw ('tool-failed: Windows'' service tool ended with code ' + $code) }
    return $null
  }
}

# ---------- disconnect-network ----------
$H['disconnect-network'] = @{
  Same = 'adapters-up'
  Read = { param($t, $hint)
    $list = New-Object System.Collections.ArrayList
    $missing = $false
    foreach ($alias in $t['interfaceAliases']) {
      $a = Get-TmAdapter $alias
      if (-not $a.exists) { $missing = $true }
      [void]$list.Add([ordered]@{ alias = $alias; enabled = $a.enabled })
    }
    return @{ state = [ordered]@{ adapters = @($list.ToArray()) }; x = @{ missing = $missing } }
  }
  Facts = { param($t, $r)
    if ($r.x.missing) { Add-Fail 'adapters-up' 'changed' 'a network adapter is no longer there'; return }
    $on = @($r.state.adapters | Where-Object { $_.enabled -eq $true }).Count
    if ($on -gt 0 -and $on -lt $r.state.adapters.Count) { Add-Fail 'adapters-up' 'changed' 'some of the adapters are already switched off' }
  }
  Already = { param($t, $r) return (-not $r.x.missing -and @($r.state.adapters | Where-Object { $_.enabled -ne $false }).Count -eq 0) }
  Apply = { param($t, $r) foreach ($alias in $t['interfaceAliases']) { Set-TmAdapterEnabled $alias $false }; return $null }
  Want = { param($t, $before, $out, $after)
    return [ordered]@{ adapters = @($t['interfaceAliases'] | ForEach-Object { [ordered]@{ alias = $_; enabled = $false } }) }
  }
  Restore = { param($t, $r, $expect, $restore)
    $want = @($restore['adapters'])
    if ($want.Count -ne $t['interfaceAliases'].Count) { throw 'error: the adapters to put back are not the ones this fix switched off' }
    for ($i = 0; $i -lt $want.Count; $i++) {
      if (-not ($want[$i] -is [System.Collections.IDictionary]) -or $want[$i]['alias'] -cne $t['interfaceAliases'][$i]) { throw 'error: the adapters to put back are not the ones this fix switched off' }
    }
    foreach ($w in $want) { if ($w['enabled'] -eq $true) { Set-TmAdapterEnabled $w['alias'] $true } }
    return $null
  }
}

# ---------- remove-program ----------
function Find-UninstallEntry { param($t)
  $sub = $null
  $cands = New-Object System.Collections.ArrayList
  $tail = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $t['keyName']
  switch ($t['hive']) {
    'HKLM64' { [void]$cands.Add(@{ hive = 'HKLM'; sub = ('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\' + $t['keyName']) }) }
    'HKLM32' { [void]$cands.Add(@{ hive = 'HKLM'; sub = ('SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\' + $t['keyName']) }) }
    'HKU' {
      # The request names no account for an HKU entry (contract gap): every
      # signed-in account is looked at, and it must be found in exactly one.
      foreach ($sid in (Get-TmSubKeyNames 'HKU' '')) {
        if (-not (Test-Sid $sid)) { continue }
        if (Test-TmRegKey 'HKU' ($sid + '\' + $tail)) { [void]$cands.Add(@{ hive = 'HKU'; sub = ($sid + '\' + $tail) }) }
      }
    }
  }
  $found = New-Object System.Collections.ArrayList
  foreach ($c in $cands) {
    $dn = Read-TmRegValue $c.hive $c.sub 'DisplayName'
    if (-not $dn.keyExists) { continue }
    $us = Read-TmRegValue $c.hive $c.sub 'UninstallString'
    $c.displayName = $null; if ($dn.present) { $c.displayName = [string]$dn.data }
    $c.uninstallString = $null; if ($us.present) { $c.uninstallString = [string]$us.data }
    [void]$found.Add($c)
  }
  if ($found.Count -gt 1) {
    $same = @($found | Where-Object { $_.displayName -ceq $t['displayName'] -and $_.uninstallString -ceq $t['uninstallString'] })
    if ($same.Count -eq 1) { return @{ found = $true; ambiguous = $false; e = $same[0] } }
    return @{ found = $true; ambiguous = $true; e = $null }
  }
  if ($found.Count -eq 1) { return @{ found = $true; ambiguous = $false; e = $found[0] } }
  return @{ found = $false; ambiguous = $false; e = $null }
}
# The part of an uninstall command after the program, when the command starts
# exactly with the checked uninstaller (in quotes or not); otherwise $null.
function Split-UninstallCommand { param([string]$cmd, [string]$exe)
  if (-not $cmd -or -not $exe) { return $null }
  $c = $cmd.Trim()
  if ($c.StartsWith('"')) {
    $e = $c.IndexOf('"', 1)
    if ($e -lt 2) { return $null }
    if ((PathKey (Expand-MachineVars $c.Substring(1, $e - 1))) -ne (PathKey $exe)) { return $null }
    return $c.Substring($e + 1).Trim()
  }
  if ($c.Length -lt $exe.Length -or (PathKey $c.Substring(0, $exe.Length)) -ne (PathKey $exe)) { return $null }
  if ($c.Length -gt $exe.Length -and $c[$exe.Length] -ne [char]' ') { return $null }
  return $c.Substring($exe.Length).Trim()
}
$H['remove-program'] = @{
  Same = 'uninstall-entry-same'
  Read = { param($t, $hint)
    $f = Find-UninstallEntry $t
    return @{ state = [ordered]@{ present = [bool]$f.found }; x = $f }
  }
  Facts = { param($t, $r)
    $msi = ($t['method'] -eq 'msi')
    if (-not $msi) { Add-ProtectFails $t['uninstallerPath'] $true $true }
    if ($r.x.ambiguous) { Add-Fail 'uninstall-entry-same' 'row-ambiguous' 'more than one account has an installed-programs entry with this name'; return }
    if (-not $r.x.found) { return }
    $e = $r.x.e
    if ($e.displayName -cne $t['displayName']) { Add-Fail 'uninstall-entry-same' 'changed' 'the installed-programs entry has a different name' }
    if (-not $msi -and $e.uninstallString -cne $t['uninstallString']) { Add-Fail 'uninstall-entry-same' 'changed' 'the uninstall command is not the one the scan saw' }
    if ($msi) {
      $known = $false
      try { $known = Test-TmMsiProduct $t['productCode'] } catch { $known = $false }
      if (-not $known) { Add-Fail 'removal-route-trusted' 'uninstaller-not-trusted' 'Windows Installer does not know this product code' }
      if ($e.uninstallString -and $e.uninstallString.ToUpperInvariant().IndexOf($t['productCode'].ToUpperInvariant()) -lt 0) { Add-Fail 'uninstall-entry-same' 'changed' 'the uninstall command no longer names this product code' }
    } else {
      $cmdExe = Get-ExeOf $t['uninstallString']
      if ((PathKey $cmdExe) -ne (PathKey $t['uninstallerPath']) -or $null -eq (Split-UninstallCommand $t['uninstallString'] $t['uninstallerPath'])) { Add-Fail 'removal-route-trusted' 'uninstaller-not-trusted' 'the uninstall command does not start the file that was checked' }
      $i = Get-TmFileInfo $t['uninstallerPath']
      if (-not $i.exists -or $i.isDir) { Add-Fail 'removal-route-trusted' 'uninstaller-not-trusted' 'the uninstaller file is not there' }
      else {
        $sig = $null
        try { $sig = Get-TmSignature $t['uninstallerPath'] } catch { $sig = $null }
        if (-not $sig -or $sig.status -ne 'Valid' -or $sig.subject -cne $t['signerSubject']) { Add-Fail 'removal-route-trusted' 'uninstaller-not-trusted' 'the uninstaller no longer carries a valid signature from the same signer' }
      }
    }
  }
  Already = { param($t, $r) return (-not $r.x.found) }
  Apply = { param($t, $r)
    $notes = New-Object System.Collections.ArrayList
    $res = $null
    if ($t['method'] -eq 'msi') {
      $res = Invoke-TmProgram ($SysRoot + '\System32\msiexec.exe') @('/x', $t['productCode'], '/qn', '/norestart') $UninstallWaitMs
    } else {
      # The program's own uninstaller, exactly as the scan saw its command:
      # the file that was checked, and the rest of the command unchanged.
      $rest = Split-UninstallCommand $t['uninstallString'] $t['uninstallerPath']
      if ($null -eq $rest) { throw 'error: the uninstall command could not be split safely' }
      $res = Invoke-TmProgram $t['uninstallerPath'] $rest $UninstallWaitMs
    }
    if ($res.timedOut) { return @{ notes = @('The uninstaller was still running after 10 minutes. It was left running.'); failHint = 'tool-failed: the uninstaller did not finish in time' } }
    $code = $res.exitCode
    if ($code -eq 3010 -or $code -eq 1641) { [void]$notes.Add('Windows wants a restart to finish removing it. This app does not restart the PC.') }
    # Some uninstallers hand over to a copy of themselves and return at once: wait for the entry to go.
    for ($i = 0; $i -lt $EntryGoneChecks; $i++) {
      if (-not (Find-UninstallEntry $t).found) { break }
      Start-Sleep -Seconds 1
    }
    $hint = 'tool-failed: the uninstaller ended with code ' + $code + ' and the program is still listed'
    if ($code -eq 1618) { $hint = 'tool-failed: another installation is running; wait for it to finish, then try again' }
    return @{ notes = @($notes.ToArray()); failHint = $hint }
  }
  Want = { param($t, $before, $out, $after) return [ordered]@{ present = $false } }
}

# ---------- Quarantine (quarantine-file, remove-startup-shortcut) ----------
function Get-QuarantineFolder { param([string]$path)
  $drive = $path.Substring(0, 2).ToUpperInvariant()
  if ($drive -eq $SysDrive) {
    if ($ProgData.Substring(0, 2).ToUpperInvariant() -ne $SysDrive) { return $null }
    return ($ProgData + '\TM Toolset\Quarantine\' + $JobId)
  }
  return ($drive + '\TM Toolset Quarantine\' + $JobId)
}
function Read-QuarantineState { param($t, $hint)
  $path = $t['path']
  $f = Get-TmFileInfo $path
  $s = [ordered]@{ exists = $false; sizeBytes = $null; sha256 = $null; quarantineId = $null; quarantinePath = $null }
  $x = @{ f = $f; tooLarge = $false; rec = $null; tmq = $null; recordPath = $null }
  if ($f.exists -and -not $f.isDir) {
    $s.exists = $true
    $s.sizeBytes = $f.sizeBytes
    if ($f.sizeBytes -gt $QuarantineMaxBytes) { $x.tooLarge = $true } else { $s.sha256 = Get-TmSha256 $path }
    return @{ state = $s; x = $x }
  }
  if ($hint -and $hint['quarantinePath'] -is [string] -and (Test-QuarantineId $hint['quarantineId'])) {
    $tmq = $hint['quarantinePath']
    $recPath = $tmq.Substring(0, $tmq.Length - 4) + '.json'
    $x.recordPath = $recPath
    $qi = Get-TmFileInfo $tmq
    $x.tmq = $qi
    $ri = Get-TmFileInfo $recPath
    if ($ri.exists -and -not $ri.isDir) { try { $x.rec = ConvertFrom-TmJson (Read-TmTextFile $recPath) } catch { $x.rec = $null } }
    if ($qi.exists -and -not $qi.isDir) {
      $s.sizeBytes = $qi.sizeBytes
      $s.sha256 = Get-TmSha256 $tmq
      $s.quarantinePath = $tmq
      if ($x.rec -is [System.Collections.IDictionary] -and $x.rec['quarantineId'] -ceq $hint['quarantineId']) { $s.quarantineId = $hint['quarantineId'] }
    }
  }
  return @{ state = $s; x = $x }
}
function Add-QuarantineFileFails { param([string]$path, $r, [bool]$sameFile, [string]$fact)
  Add-ProtectFails $path $true $true
  if (-not (Get-TmDriveFixed $path.Substring(0, 2))) { Add-Fail 'drive-fixed' 'removable-drive' '' }
  $f = $r.x.f
  if ($f.unreadable) { Add-Fail $fact 'changed' 'Windows would not give the details of the file'; return }
  if (-not $f.exists) { return }
  if ($f.isDir) { Add-Fail $fact 'changed' 'it is a folder now; a folder is never moved'; return }
  if ($r.x.tooLarge) { Add-Fail $fact 'too-large' 'the file is larger than 4 GB' }
  if ($sameFile -and ($f.sizeBytes -ne $T['sizeBytes'] -or $f.createdUtc -cne $T['createdUtc'] -or $f.modifiedUtc -cne $T['modifiedUtc'])) { Add-Fail $fact 'changed' 'the file''s size or times are not the ones the scan saw' }
}
function Invoke-Quarantine { param($t, $r)
  $path = $t['path']
  $folder = Get-QuarantineFolder $path
  if (-not $folder) { throw 'error: the quarantine folder could not be worked out' }
  $qid = 'q-' + $Req['requestId']
  # Our own folder must not lead anywhere else: no link along the way.
  $why = ''
  $cur = $folder
  while ($cur -and $cur -notmatch '^[A-Za-z]:\\?$') { $i = Get-TmFileInfo $cur; if ($i.exists -and ($i.isReparse -or -not $i.isDir)) { $why = 'x' }; $cur = Parent $cur }
  if ($why) { throw 'error: the quarantine folder is not a plain folder, so nothing was moved' }
  $fi = Get-TmFileInfo $folder
  if (-not $fi.exists) { New-TmLockedFolder $folder }
  if (-not (Test-TmLockedFolder $folder)) { throw 'error: the quarantine folder is not locked as it should be, so nothing was moved' }
  $tmq = $folder + '\' + $qid + '.tmq'
  $rec = $folder + '\' + $qid + '.json'
  if ((Get-TmFileInfo $tmq).exists -or (Get-TmFileInfo $rec).exists) { throw 'error: a quarantine file with this id is already there' }
  $f = $r.x.f
  $now = Get-TmNowUtc
  $sddl = $null
  try { $sddl = Get-TmSddl $path } catch { $sddl = $null }
  $record = [ordered]@{
    v = 1; quarantineId = $qid; jobId = $JobId; seq = $Req['seq']; originalPath = $path; sizeBytes = $f.sizeBytes; sha256 = $r.state.sha256
    createdUtc = $f.createdUtc; modifiedUtc = $f.modifiedUtc; sddl = $sddl; zoneText = (Get-TmZoneText $path)
    quarantinedAtUtc = $now.ToString($IsoFormat, $Inv); keepUntilUtc = $now.AddDays($QuarantineDays).ToString($IsoFormat, $Inv)
  }
  # The record first, so a file is never in quarantine without it.
  Write-TmNewTextFile $rec (ConvertTo-TmJson $record $false)
  try { Move-TmFile $path $tmq }
  catch {
    $code = Get-ErrCode $_
    try { Remove-TmFile $rec } catch { }
    throw $code
  }
  $notes = @()
  # A moved file keeps its own permissions: lock the file itself as well.
  # Fix-and-join (actions ADV2-11): the move has happened, so the result stays 'done'
  # (the journal must match the PC, and put-back needs it); the note says plainly
  # what was not done and what to do.
  try { Set-TmSddl $tmq $LockedFileSddl } catch { $notes = @('The file was moved to the locked folder, but its own permissions could not be tightened, so another account on this PC might still open it there. Scan again; if it still shows, put it back and remove it by hand.') }
  return @{ hint = @{ quarantineId = $qid; quarantinePath = $tmq }; notes = $notes }
}
function Add-QuarantineBackFails { param($t, $r, $expect)
  $path = $t['path']
  $folder = Get-QuarantineFolder $path
  $qid = $expect['quarantineId']
  if (-not $folder -or -not (Test-QuarantineId $qid) -or $expect['quarantinePath'] -cne ($folder + '\' + $qid + '.tmq')) { Add-Fail $null 'quarantine-missing' 'the quarantine record does not match this job'; return }
  Add-ProtectFails $path $true $false
  if ($r.x.f.exists -or $r.x.f.unreadable) { Add-Fail $null 'original-place-taken' ''; return }
  $pi = Get-TmFileInfo (Parent $path)
  if (-not $pi.exists -or -not $pi.isDir) { Add-Fail $null 'original-place-taken' 'the folder it came from is no longer there'; return }
  $rec = $r.x.rec
  if (-not $r.x.tmq -or -not $r.x.tmq.exists -or -not ($rec -is [System.Collections.IDictionary])) { Add-Fail $null 'quarantine-missing' ''; return }
  if ($rec['quarantineId'] -cne $qid -or $rec['jobId'] -cne $JobId -or $rec['originalPath'] -cne $path) { Add-Fail $null 'quarantine-missing' 'the record is for another file'; return }
  $keep = $null
  if ($rec['keepUntilUtc'] -is [string]) { $keep = Parse-Utc $rec['keepUntilUtc'] }
  if ($null -eq $keep) { Add-Fail $null 'quarantine-missing' 'the record could not be read'; return }
  if ((Get-TmNowUtc) -gt $keep) { Add-Fail $null 'quarantine-expired' ''; return }
  if ($r.state.sha256 -cne $expect['sha256'] -or $rec['sha256'] -cne $expect['sha256']) { Add-Fail $null 'hash-mismatch' '' }
}
function Invoke-QuarantineBack { param($t, $r, $expect)
  $path = $t['path']
  $tmq = $expect['quarantinePath']
  Move-TmFile $tmq $path
  $notes = New-Object System.Collections.ArrayList
  $sddl = $r.x.rec['sddl']
  if ($sddl -is [string] -and $sddl) {
    try { Set-TmSddl $path $sddl } catch { [void]$notes.Add('The file is back, but its permissions could not be put back as they were.') }
  }
  try { Remove-TmFile $r.x.recordPath } catch { [void]$notes.Add('The quarantine record could not be removed.') }
  return @{ notes = @($notes.ToArray()) }
}
$QuarantineWant = { param($t, $before, $out, $after)
  $q = $null; $p = $null
  if ($out -and $out.hint) { $q = $out.hint.quarantineId; $p = $out.hint.quarantinePath }
  return [ordered]@{ exists = $false; sizeBytes = $before.sizeBytes; sha256 = $before.sha256; quarantineId = $q; quarantinePath = $p }
}

$H['quarantine-file'] = @{
  Same = 'file-same'
  Read = { param($t, $hint) return (Read-QuarantineState $t $hint) }
  Facts = { param($t, $r)
    Add-QuarantineFileFails $t['path'] $r $true 'file-same'
    if ($r.x.f.exists -and -not $r.x.f.isDir) {
      $k = PathKey $t['path']
      if (@(Get-TmRunningPaths | Where-Object { (PathKey $_) -eq $k }).Count -gt 0) { Add-Fail 'file-not-running' 'in-use' 'a program started from this file is running: stop it first' }
    }
  }
  Already = { param($t, $r) return (-not $r.x.f.exists -and -not $r.x.f.unreadable) }
  Apply = { param($t, $r) return (Invoke-Quarantine $t $r) }
  Want = $QuarantineWant
  BackFacts = { param($t, $r, $expect, $restore) Add-QuarantineBackFails $t $r $expect }
  Restore = { param($t, $r, $expect, $restore) return (Invoke-QuarantineBack $t $r $expect) }
}

function Add-ProgramGoneFails { param([string]$exe)
  $i = Get-TmFileInfo $exe
  if ($i.exists) { Add-Fail 'program-gone' 'program-not-gone' '' }
  elseif ($i.unreadable) { Add-Fail 'program-gone' 'program-not-gone' 'whether the program is still there could not be told' }
}
$H['remove-startup-shortcut'] = @{
  Same = 'entry-same'
  Read = { param($t, $hint) return (Read-QuarantineState $t $hint) }
  Facts = { param($t, $r)
    Add-QuarantineFileFails $t['path'] $r $false 'entry-same'
    Add-ProgramGoneFails $t['exePath']
    if ($r.x.f.exists -and -not $r.x.f.isDir) {
      if ((Leaf $t['path']) -cne $t['name']) { Add-Fail 'entry-same' 'changed' 'the shortcut name does not match' }
      $lnk = Get-TmShortcutTarget $t['path']
      if (-not $lnk -or (PathKey (Expand-MachineVars $lnk.target)) -ne (PathKey $t['exePath'])) { Add-Fail 'entry-same' 'changed' 'the shortcut no longer points at the program the scan saw' }
    }
  }
  Already = { param($t, $r) return (-not $r.x.f.exists -and -not $r.x.f.unreadable) }
  Apply = { param($t, $r) return (Invoke-Quarantine $t $r) }
  Want = $QuarantineWant
  BackFacts = { param($t, $r, $expect, $restore) Add-QuarantineBackFails $t $r $expect }
  Restore = { param($t, $r, $expect, $restore) return (Invoke-QuarantineBack $t $r $expect) }
}

# ---------- remove-defender-exclusion ----------
$PolicySubs = @{ path = 'Paths'; process = 'Processes'; extension = 'Extensions'; ip = 'IpAddresses' }
function Get-ExclusionPolicyKey { param([string]$kind) return ('SOFTWARE\Policies\Microsoft\Windows Defender\Exclusions\' + $PolicySubs[$kind]) }
$H['remove-defender-exclusion'] = @{
  Same = 'exclusion-listed'
  Read = { param($t, $hint)
    $listed = $false; $why = $null
    if ($t['source'] -eq 'preference') {
      try {
        $l = Get-TmMpList $t['kind']
        if (@($l | Where-Object { $_ -like 'N/A*' }).Count -gt 0) { $why = 'Defender hides its exclusions from administrators on this PC (a policy), so this has to be changed by hand' }
        else { $listed = [bool](@($l | Where-Object { $_ -eq $t['value'] }).Count -gt 0) }
      } catch { $why = 'Defender''s settings could not be read' }
    } else {
      $v = Read-TmRegValue 'HKLM' (Get-ExclusionPolicyKey $t['kind']) $t['value']
      $listed = [bool]$v.present
    }
    return @{ state = [ordered]@{ listed = $listed }; x = @{ why = $why } }
  }
  Facts = { param($t, $r) if ($r.x.why) { Add-Fail 'exclusion-listed' 'tool-failed' $r.x.why } }
  Already = { param($t, $r) return (-not $r.x.why -and -not $r.state.listed) }
  Apply = { param($t, $r)
    if ($t['source'] -eq 'preference') { Remove-TmMpExclusion $t['kind'] $t['value'] }
    else { Remove-TmRegValue 'HKLM' (Get-ExclusionPolicyKey $t['kind']) $t['value'] }
    return @{ failHint = 'tool-failed: Defender still lists it (Tamper Protection or a policy may be keeping it): change it in Windows Security by hand' }
  }
  Want = { param($t, $before, $out, $after) return [ordered]@{ listed = $false } }
  Restore = { param($t, $r, $expect, $restore)
    if ($restore['listed'] -ne $true) { throw 'error: there is nothing to put back' }
    if ($t['source'] -eq 'preference') { Add-TmMpExclusion $t['kind'] $t['value'] }
    else { Write-TmRegValue 'HKLM' (Get-ExclusionPolicyKey $t['kind']) $t['value'] 'String' '0' }
    return $null
  }
}

# ---------- Settings (resume-windows-update, remove-lockin-policy, switch-off-remote-desktop, remove-proxy) ----------
function Get-SettingPlace { param($t, $e)
  $f = Find-Fix $e['settingId'] $e['scope']
  if ($null -eq $f -or $f.action -cne $ActionId) { throw 'error: a setting is not in this script''s table' }
  if ($f.scope -eq 'profile') { return @{ fix = $f; hive = 'HKU'; sub = ($t['profileSid'] + '\' + $f.key); name = $f.value } }
  return @{ fix = $f; hive = 'HKLM'; sub = $f.key; name = $f.value }
}
$SettingsHandler = @{
  Same = 'settings-same'
  Read = { param($t, $hint)
    $list = New-Object System.Collections.ArrayList
    $cut = $false
    $hiveMissing = ($null -ne $t['profileSid'] -and -not (Test-TmRegKey 'HKU' $t['profileSid']))
    foreach ($e in $t['values']) {
      $pl = Get-SettingPlace $t $e
      $r = @{ present = $false }
      if (-not ($pl.hive -eq 'HKU' -and $hiveMissing)) { $r = Read-TmRegValue $pl.hive $pl.sub $pl.name }
      $c = ConvertTo-Seen $e['settingId'] $e['scope'] $r
      if ($c.cut) { $cut = $true }
      [void]$list.Add($c.seen)
    }
    return @{ state = [ordered]@{ values = @($list.ToArray()) }; x = @{ cut = $cut; hiveMissing = $hiveMissing } }
  }
  Facts = { param($t, $r)
    if ($r.x.hiveMissing) { Add-Fail 'settings-same' 'changed' 'the account is not signed in, so its settings cannot be read'; return }
    if ($r.x.cut) { Add-Fail 'settings-same' 'value-cut' '' ; return }
    $now = @($r.state.values)
    $was = @($t['values'])
    for ($i = 0; $i -lt $was.Count; $i++) {
      if ((Canon $now[$i]) -cne (Canon $was[$i])) { Add-Fail 'settings-same' 'changed' 'a setting is not what the scan saw'; return }
    }
  }
  Already = { param($t, $r)
    if ($r.x.hiveMissing -or $r.x.cut) { return $false }
    foreach ($s in $r.state.values) {
      $f = Find-Fix $s.settingId $s.scope
      if ($f.op -eq 'delete' -and $s.present) { return $false }
      if ($f.op -eq 'set-dword' -and -not ($s.present -and $s.valueKind -eq 'dword' -and $s.number -eq $f.number)) { return $false }
    }
    return $true
  }
  Apply = { param($t, $r)
    foreach ($e in $t['values']) {
      $pl = Get-SettingPlace $t $e
      if ($pl.fix.op -eq 'delete') { Remove-TmRegValue $pl.hive $pl.sub $pl.name }
      elseif ($pl.fix.op -eq 'set-dword') { Write-TmRegValue $pl.hive $pl.sub $pl.name 'DWord' ([int]$pl.fix.number) }
      else { throw 'error: this script does not know that change' }
    }
    return $null
  }
  Want = { param($t, $before, $out, $after)
    $list = New-Object System.Collections.ArrayList
    foreach ($e in $t['values']) {
      $f = Find-Fix $e['settingId'] $e['scope']
      if ($f.op -eq 'delete') { [void]$list.Add([ordered]@{ settingId = $e['settingId']; scope = $e['scope']; present = $false; valueKind = $null; number = $null; text = $null }) }
      else { [void]$list.Add([ordered]@{ settingId = $e['settingId']; scope = $e['scope']; present = $true; valueKind = 'dword'; number = [long]$f.number; text = $null }) }
    }
    return [ordered]@{ values = @($list.ToArray()) }
  }
  Restore = { param($t, $r, $expect, $restore)
    $want = @($restore['values'])
    $was = @($t['values'])
    if ($want.Count -ne $was.Count) { throw 'error: the settings to put back are not the ones this fix changed' }
    for ($i = 0; $i -lt $want.Count; $i++) { if ($want[$i]['settingId'] -cne $was[$i]['settingId'] -or $want[$i]['scope'] -cne $was[$i]['scope']) { throw 'error: the settings to put back are not the ones this fix changed' } }
    foreach ($e in $want) {
      $pl = Get-SettingPlace $t $e
      if ($e['present'] -eq $true) {
        if (-not $KindBack.ContainsKey([string]$e['valueKind'])) { throw 'error: a setting is of a kind that cannot be written back' }
        Write-TmRegValue $pl.hive $pl.sub $pl.name $KindBack[[string]$e['valueKind']] (ConvertFrom-Seen $e)
      } else { Remove-TmRegValue $pl.hive $pl.sub $pl.name }
    }
    return $null
  }
}
foreach ($id in @('resume-windows-update', 'remove-lockin-policy', 'switch-off-remote-desktop', 'remove-proxy')) { $H[$id] = $SettingsHandler }

# ---------- remove-startup-entry ----------
$H['remove-startup-entry'] = @{
  Same = 'entry-same'
  Read = { param($t, $hint)
    $place = Find-RunKey $t['kind'] $t['scope'] $t['location']
    $s = [ordered]@{ present = $false; valueKind = $null; text = $null }
    $hiveMissing = ($place.hive -eq 'HKU' -and -not (Test-TmRegKey 'HKU' $place.sid))
    $big = $false
    if (-not $hiveMissing) {
      $v = Read-TmRegValue $place.hive $place.sub $t['name']
      if ($v.present) {
        $s.present = $true
        $k = 'other'; if ($KindNames.ContainsKey([string]$v.kind)) { $k = $KindNames[[string]$v.kind] }
        $s.valueKind = $k
        if ($k -eq 'string' -or $k -eq 'expand-string') { $s.text = [string]$v.data; if ($s.text.Length -gt $StateTextMax) { $big = $true; $s.text = $s.text.Substring(0, $StateTextMax) } }
      }
    }
    return @{ state = $s; x = @{ place = $place; hiveMissing = $hiveMissing; big = $big } }
  }
  Facts = { param($t, $r)
    Add-ProgramGoneFails $t['exePath']
    if ($r.x.hiveMissing) { Add-Fail 'entry-same' 'changed' 'the account is not signed in, so its start-up entries cannot be read'; return }
    if ($r.x.big) { Add-Fail 'entry-same' 'too-large' 'the entry is too long to record'; return }
    if ($r.state.present -and ($r.state.text -cne $t['command'] -or @('string', 'expand-string') -notcontains $r.state.valueKind)) { Add-Fail 'entry-same' 'changed' 'the entry no longer starts the same command' }
  }
  Already = { param($t, $r) return (-not $r.x.hiveMissing -and -not $r.state.present) }
  Apply = { param($t, $r) Remove-TmRegValue $r.x.place.hive $r.x.place.sub $t['name']; return $null }
  Want = { param($t, $before, $out, $after) return [ordered]@{ present = $false; valueKind = $null; text = $null } }
  Restore = { param($t, $r, $expect, $restore)
    if ($restore['present'] -ne $true -or @('string', 'expand-string') -cnotcontains $restore['valueKind'] -or -not ($restore['text'] -is [string])) { throw 'error: the entry to put back is not one this script writes' }
    $place = $r.x.place
    if ($r.x.hiveMissing) { throw 'tool-failed: the account is not signed in, so its start-up entries cannot be written' }
    Write-TmRegValue $place.hive $place.sub $t['name'] $KindBack[$restore['valueKind']] ([string]$restore['text'])
    return $null
  }
}

# ---------- disable-scheduled-task ----------
$H['disable-scheduled-task'] = @{
  Same = 'entry-same'
  Read = { param($t, $hint)
    $i = Get-TmTaskInfo $t['taskPath']
    $en = $null
    if ($i.exists) { $en = [bool]$i.enabled }
    return @{ state = [ordered]@{ enabled = $en }; x = @{ task = $i } }
  }
  Facts = { param($t, $r)
    if ($t['taskPath'] -match '^\\microsoft(\\|$)') { Add-Fail 'target-not-protected' 'protected-target' 'Windows keeps its own tasks there'; return }
    $task = $r.x.task
    $cmds = @()
    if ($task.exists) { $cmds = @($task.commands) }
    if ($t['command']) { $cmds = @($cmds) + @($t['command']) }
    foreach ($c in $cmds) {
      $exe = Get-ExeOf $c
      if ($exe) { $why = Get-PathProtection $exe $false; if ($why) { Add-Fail 'target-not-protected' 'protected-target' ('the task runs a program that ' + $why.Replace('it is', 'is')); break } }
    }
    if ($task.exists -and $t['command'] -and @($task.commands) -cnotcontains $t['command']) { Add-Fail 'entry-same' 'changed' 'the task no longer starts the same command' }
  }
  # Review ADV2-02: put-back re-runs Facts, and the task must start nothing
  # but the command it started when it was switched off.
  BackUsesFacts = $true
  BackFacts = { param($t, $r, $expect, $restore)
    $task = $r.x.task
    if (-not $task.exists) { Add-Fail 'entry-same' 'changed' 'the task is no longer there'; return }
    foreach ($c in @($task.commands)) { if ($c -cne $t['command']) { Add-Fail 'entry-same' 'changed' 'the task now starts another command as well'; return } }
  }
  Already = { param($t, $r) return (-not $r.x.task.exists -or $r.x.task.enabled -eq $false) }
  Apply = { param($t, $r) Set-TmTaskEnabled $t['taskPath'] $false; return $null }
  Want = { param($t, $before, $out, $after) return [ordered]@{ enabled = $false } }
  Restore = { param($t, $r, $expect, $restore)
    if ($restore['enabled'] -ne $true) { throw 'error: there is nothing to put back' }
    Set-TmTaskEnabled $t['taskPath'] $true
    return $null
  }
}

# ---------- remove-hosts-line ----------
# The hosts file is read as bytes and decoded as the scan decodes it. It is
# only rewritten when encoding the text again gives back exactly the same
# bytes, so nothing but the one line changes.
function Read-HostsFile { param([string]$path)
  $bytes = Read-TmFileBytes $path
  $enc = $null; $pre = 0
  if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) { $enc = New-Object Text.UnicodeEncoding ($false, $true); $pre = 2 }
  elseif ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) { $enc = New-Object Text.UTF8Encoding $true; $pre = 3 }
  else {
    $n = [Math]::Min($bytes.Length, 400); $zeros = 0
    for ($i = 1; $i -lt $n; $i += 2) { if ($bytes[$i] -eq 0) { $zeros++ } }
    if ($n -ge 8 -and ($zeros * 4) -ge $n) { $enc = New-Object Text.UnicodeEncoding ($false, $false) } else { $enc = New-Object Text.UTF8Encoding $false }
  }
  $text = $enc.GetString($bytes, $pre, $bytes.Length - $pre)
  $back = Get-HostsBytes $enc $pre $bytes $text
  $exact = ($back.Length -eq $bytes.Length)
  if ($exact) { for ($i = 0; $i -lt $bytes.Length; $i++) { if ($back[$i] -ne $bytes[$i]) { $exact = $false; break } } }
  $parts = [regex]::Split($text, '(\r\n|\n|\r)')
  return @{ bytes = $bytes; enc = $enc; pre = $pre; text = $text; parts = $parts; exact = $exact; sha = (Get-BytesSha $bytes) }
}
function Get-HostsBytes { param($enc, [int]$pre, [byte[]]$orig, [string]$text)
  $body = $enc.GetBytes($text)
  if ($pre -eq 0) { return ,$body }
  $all = New-Object byte[] ($pre + $body.Length)
  [Array]::Copy($orig, 0, $all, 0, $pre)
  [Array]::Copy($body, 0, $all, $pre, $body.Length)
  return ,$all
}
function Get-BytesSha { param([byte[]]$b)
  $h = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($h.ComputeHash($b)).Replace('-', '').ToLowerInvariant()) } finally { $h.Dispose() }
}
function Get-HostsLine { param($parts, [long]$n)
  $i = [int](($n - 1) * 2)
  if ($n -lt 1 -or $i -ge $parts.Length) { return $null }
  return $parts[$i]
}
function Test-HostsLineAnywhere { param($parts, [string]$raw)
  for ($i = 0; $i -lt $parts.Length; $i += 2) { if ($parts[$i].TrimEnd() -ceq $raw) { return $true } }
  return $false
}
# The text with a line put back as line number ($i / 2 + 1), ending in $sep;
# a line past the end becomes the last line, with no line end after it.
function Join-HostsAt { param($parts, [int]$i, [string]$raw, [string]$sep)
  $list = New-Object System.Collections.ArrayList
  foreach ($p in $parts) { [void]$list.Add($p) }
  if ($i -lt $list.Count) { $list.InsertRange($i, [object[]]@($raw, $sep)) }
  else {
    if ($list.Count -gt 0) { [void]$list.Add($sep) }
    [void]$list.Add($raw)
  }
  return (($list.ToArray()) -join '')
}
function Get-HostsDefault {
  $def = $SysRoot + '\System32\drivers\etc'
  $v = Read-TmRegValue 'HKLM' 'SYSTEM\CurrentControlSet\Services\Tcpip\Parameters' 'DataBasePath'
  if (-not $v.present) { return $true }
  $x = (Expand-MachineVars ([string]$v.data).Trim()).TrimEnd('\')
  return ($x -ieq $def)
}
$H['remove-hosts-line'] = @{
  Same = 'hosts-line-same'
  Read = { param($t, $hint)
    $isDefault = (Get-HostsDefault) -and ((PathKey $t['path']) -eq (PathKey ($SysRoot + '\System32\drivers\etc\hosts')))
    $hf = $null; $why = $null
    try { $hf = Read-HostsFile $t['path'] } catch { $why = 'the hosts file could not be read' }
    $s = [ordered]@{ linePresent = $false; fileSha256 = $null }
    if ($hf) {
      $line = Get-HostsLine $hf.parts $t['lineNumber']
      $s.linePresent = [bool]($null -ne $line -and $line.TrimEnd() -ceq $t['raw'])
      $s.fileSha256 = $hf.sha
    }
    return @{ state = $s; x = @{ isDefault = $isDefault; hf = $hf; why = $why } }
  }
  Facts = { param($t, $r)
    if (-not $r.x.isDefault) { Add-Fail 'hosts-default-file' 'not-default-hosts' ''; return }
    if ($r.x.why) { Add-Fail 'hosts-line-same' 'access-denied' $r.x.why; return }
    if ($t['raw'].Length -ge 1000) { Add-Fail 'hosts-line-same' 'too-large' 'the line is too long to be sure of it'; return }
    if (-not $r.x.hf.exact) { Add-Fail 'hosts-line-same' 'error' 'the hosts file is not text this app can write back exactly' ; return }
    if (-not $r.state.linePresent -and (Test-HostsLineAnywhere $r.x.hf.parts $t['raw'])) { Add-Fail 'hosts-line-same' 'changed' 'the line has moved in the file' }
  }
  Already = { param($t, $r) return ($r.x.isDefault -and $r.x.hf -and $r.x.hf.exact -and -not (Test-HostsLineAnywhere $r.x.hf.parts $t['raw'])) }
  Apply = { param($t, $r)
    $hf = $r.x.hf
    $list = New-Object System.Collections.ArrayList
    foreach ($p in $hf.parts) { [void]$list.Add($p) }
    $i = [int](($t['lineNumber'] - 1) * 2)
    # The line and the line end after it; for a last line with no line end,
    # the line end before it, so the rest of the file is unchanged.
    if ($i + 1 -lt $list.Count) { $list.RemoveRange($i, 2) }
    elseif ($i -gt 0) { $list.RemoveRange($i - 1, 2) }
    else { $list.RemoveAt($i) }
    $text = ($list.ToArray()) -join ''
    $bytes = Get-HostsBytes $hf.enc $hf.pre $hf.bytes $text
    Write-TmFileBytes $t['path'] $bytes
    $newParts = [regex]::Split($text, '(\r\n|\n|\r)')
    $line = Get-HostsLine $newParts $t['lineNumber']
    return @{ wanted = [ordered]@{ linePresent = [bool]($null -ne $line -and $line.TrimEnd() -ceq $t['raw']); fileSha256 = (Get-BytesSha $bytes) } }
  }
  Want = { param($t, $before, $out, $after) return $out.wanted }
  # The contract: back at its old place when the file has not changed since the fix, otherwise at the end.
  LooseExpect = $true
  BackAlready = { param($t, $r, $expect, $restore) return ($r.x.hf -and (Test-HostsLineAnywhere $r.x.hf.parts $t['raw'])) }
  BackFacts = { param($t, $r, $expect, $restore)
    if (-not $r.x.isDefault) { Add-Fail 'hosts-default-file' 'not-default-hosts' ''; return }
    if ($r.x.why) { Add-Fail $null 'access-denied' $r.x.why; return }
    if (-not $r.x.hf.exact) { Add-Fail $null 'changed-since-fix' 'the hosts file is not text this app can write back exactly' }
  }
  Restore = { param($t, $r, $expect, $restore)
    $hf = $r.x.hf
    $sep = "`r`n"
    if ($hf.parts.Length -gt 1) { $sep = $hf.parts[1] }
    $notes = @()
    $i = [int](($t['lineNumber'] - 1) * 2)
    $text = $null
    if ($r.state.fileSha256 -ceq $expect['fileSha256']) {
      # Unchanged since the fix: the line goes back at its place. The line end
      # it had is not recorded, so each kind is tried and the one that gives
      # back the file as it was before the fix (its hash) is kept.
      foreach ($try in @($sep, "`r`n", "`n", "`r")) {
        $cand = Join-HostsAt $hf.parts $i $t['raw'] $try
        if ($null -eq $text) { $text = $cand }
        if ((Get-BytesSha (Get-HostsBytes $hf.enc $hf.pre $hf.bytes $cand)) -ceq $restore['fileSha256']) { $text = $cand; break }
      }
    } else {
      $notes = @('The hosts file had changed since the fix, so the line was put back at the end.')
      $list = New-Object System.Collections.ArrayList
      foreach ($p in $hf.parts) { [void]$list.Add($p) }
      if ($list.Count -gt 0 -and $list[$list.Count - 1] -eq '') { $list[$list.Count - 1] = $t['raw']; [void]$list.Add($sep); [void]$list.Add('') }
      else { if ($list.Count -gt 0) { [void]$list.Add($sep) }; [void]$list.Add($t['raw']); [void]$list.Add($sep) }
      $text = ($list.ToArray()) -join ''
    }
    $bytes = Get-HostsBytes $hf.enc $hf.pre $hf.bytes $text
    if ($notes.Count -eq 0 -and (Get-BytesSha $bytes) -cne $restore['fileSha256']) { $notes = @('The line is back in its place, but the file is not byte for byte as before (its spacing or line ends differ).') }
    Write-TmFileBytes $t['path'] $bytes
    $newParts = [regex]::Split($text, '(\r\n|\n|\r)')
    $line = Get-HostsLine $newParts $t['lineNumber']
    return @{ notes = $notes; wanted = [ordered]@{ linePresent = [bool]($null -ne $line -and $line.TrimEnd() -ceq $t['raw']); fileSha256 = (Get-BytesSha $bytes) } }
  }
}

# ---------- remove-port-proxy ----------
function Split-HostPort { param([string]$s)
  $i = $s.LastIndexOf('/')
  if ($i -lt 1) { return $null }
  $a = $s.Substring(0, $i); $p = $s.Substring($i + 1)
  if ($a -cnotmatch '^[0-9A-Za-z.:*\-]{1,255}\z' -or $p -cnotmatch '^[0-9]{1,5}\z' -or [int]$p -lt 1 -or [int]$p -gt 65535) { return $null }
  return @{ address = $a; port = $p }
}
$H['remove-port-proxy'] = @{
  Same = 'port-proxy-same'
  Read = { param($t, $hint)
    $v = Read-TmRegValue 'HKLM' ('SYSTEM\CurrentControlSet\Services\PortProxy\' + $t['kind'] + '\tcp') $t['listen']
    $s = [ordered]@{ present = [bool]$v.present; connect = $null }
    if ($v.present) { $s.connect = [string]$v.data }
    return @{ state = $s; x = @{} }
  }
  Facts = { param($t, $r)
    if (-not (Split-HostPort $t['listen']) -or -not (Split-HostPort $t['connect'])) { Add-Fail 'port-proxy-same' 'bad-request' 'the forwarding is not written as address/port'; return }
    if ($r.state.present -and $r.state.connect -cne $t['connect']) { Add-Fail 'port-proxy-same' 'changed' 'the port is now forwarded somewhere else' }
  }
  Already = { param($t, $r) return (-not $r.state.present) }
  Apply = { param($t, $r)
    $l = Split-HostPort $t['listen']
    $code = Invoke-TmNetsh @('interface', 'portproxy', 'delete', $t['kind'], ('listenport=' + $l.port), ('listenaddress=' + $l.address))
    if ($code -ne 0) { throw ('tool-failed: Windows'' network tool ended with code ' + $code) }
    return $null
  }
  Want = { param($t, $before, $out, $after) return [ordered]@{ present = $false; connect = $null } }
  Restore = { param($t, $r, $expect, $restore)
    if ($restore['present'] -ne $true -or $restore['connect'] -cne $t['connect']) { throw 'error: the forwarding to put back is not the one this fix removed' }
    $l = Split-HostPort $t['listen']; $c = Split-HostPort $t['connect']
    $code = Invoke-TmNetsh @('interface', 'portproxy', 'add', $t['kind'], ('listenport=' + $l.port), ('listenaddress=' + $l.address), ('connectport=' + $c.port), ('connectaddress=' + $c.address))
    if ($code -ne 0) { throw ('tool-failed: Windows'' network tool ended with code ' + $code) }
    return $null
  }
}

# ---------- disable-firewall-rule ----------
$H['disable-firewall-rule'] = @{
  Same = 'firewall-rule-same'
  Read = { param($t, $hint)
    $f = Get-TmFirewallRule $t['ruleId']
    $en = $null
    if ($f.exists) { $en = [bool]$f.enabled }
    return @{ state = [ordered]@{ enabled = $en }; x = @{ rule = $f } }
  }
  Facts = { param($t, $r)
    $f = $r.x.rule
    if (-not $f.exists) { Add-Fail 'firewall-rule-same' 'changed' 'the rule is no longer there'; return }
    $prog = Expand-MachineVars $f.program
    # Review ADV2-09: a rule for a Windows program, this app or the shop's agent is never switched off.
    if (Test-LocalPath $prog) { $why = Get-PathProtection $prog $false; if ($why) { Add-Fail 'target-not-protected' 'protected-target' $why } }
    if ((PathKey $prog) -ne (PathKey $t['appPath'])) { Add-Fail 'firewall-rule-same' 'changed' 'the rule now names a different program' }
  }
  # Review ADV2-02: put-back re-runs Facts (same program, not protected).
  BackUsesFacts = $true
  Already = { param($t, $r) return ($r.x.rule.exists -and $r.x.rule.enabled -eq $false) }
  Apply = { param($t, $r) Set-TmFirewallRuleEnabled $t['ruleId'] $false; return $null }
  Want = { param($t, $before, $out, $after) return [ordered]@{ enabled = $false } }
  Restore = { param($t, $r, $expect, $restore)
    if ($restore['enabled'] -ne $true) { throw 'error: there is nothing to put back' }
    Set-TmFirewallRuleEnabled $t['ruleId'] $true
    return $null
  }
}

# ---------- disable-account ----------
$H['disable-account'] = @{
  Same = 'account-same'
  Read = { param($t, $hint)
    $u = Get-TmLocalUser $t['sid']
    $en = $null
    if ($u.exists) { $en = [bool]$u.enabled }
    return @{ state = [ordered]@{ enabled = $en }; x = @{ user = $u } }
  }
  Facts = { param($t, $r)
    $me = $null
    try { $me = Get-TmCurrentSid } catch { $me = $null }
    if (-not $me -or $me -ceq $t['sid']) { Add-Fail 'account-not-needed' 'running-account' ''; return }
    # Review ADV2-05: the job's chosen account (main passes it in protect.sids) is never switched off.
    if ($Protect.Contains('sids') -and @($Protect['sids']) -contains $t['sid']) { Add-Fail 'account-not-needed' 'chosen-account' ''; return }
    $u = $r.x.user
    if (-not $u.exists) { Add-Fail 'account-same' 'changed' 'the account is no longer there'; return }
    if ($u.name -ne $t['name']) { Add-Fail 'account-same' 'changed' 'the account has a different name now' }
    if ($u.enabled -eq $false) { return }
    $admins = $null
    try { $admins = @(Get-TmAdminMemberSids) } catch { $admins = $null }
    if ($null -eq $admins) { Add-Fail 'account-not-needed' 'last-administrator' 'the administrators could not be listed, so it is not certain another one remains'; return }
    if ($admins -contains $t['sid']) {
      $others = 0
      foreach ($s in $admins) {
        if ($s -eq $t['sid'] -or -not (Test-Sid $s)) { continue }
        $o = Get-TmLocalUser $s
        if ($o.exists -and $o.enabled) { $others++ }
      }
      if ($others -lt 1) { Add-Fail 'account-not-needed' 'last-administrator' '' }
    }
  }
  Already = { param($t, $r) return ($r.x.user.exists -and $r.x.user.enabled -eq $false -and $r.x.user.name -eq $t['name']) }
  Apply = { param($t, $r) Set-TmLocalUserEnabled $t['sid'] $false; return $null }
  Want = { param($t, $before, $out, $after) return [ordered]@{ enabled = $false } }
  Restore = { param($t, $r, $expect, $restore)
    if ($restore['enabled'] -ne $true) { throw 'error: there is nothing to put back' }
    Set-TmLocalUserEnabled $t['sid'] $true
    return $null
  }
}

# ---------- delete-expired-quarantine ----------
function Get-QuarantineRoots {
  $roots = New-Object System.Collections.ArrayList
  [void]$roots.Add($ProgData + '\TM Toolset\Quarantine')
  foreach ($d in (Get-TmFixedDrives)) { if ($d -ne $SysDrive) { [void]$roots.Add($d + '\TM Toolset Quarantine') } }
  return @($roots.ToArray())
}
function Find-QuarantineRecord { param([string]$qid)
  $hits = New-Object System.Collections.ArrayList
  foreach ($root in (Get-QuarantineRoots)) {
    $ri = Get-TmFileInfo $root
    if (-not $ri.exists -or $ri.isReparse -or -not $ri.isDir) { continue }
    foreach ($name in (Get-TmChildDirs $root)) {
      if (-not (Test-JobId $name)) { continue }
      $dir = $root + '\' + $name
      $di = Get-TmFileInfo $dir
      if (-not $di.exists -or $di.isReparse) { continue }
      $rec = $dir + '\' + $qid + '.json'
      $tmq = $dir + '\' + $qid + '.tmq'
      $a = Get-TmFileInfo $rec; $b = Get-TmFileInfo $tmq
      if ($a.exists -or $b.exists) { [void]$hits.Add(@{ dir = $dir; rec = $rec; tmq = $tmq; recThere = [bool]$a.exists; tmqThere = [bool]$b.exists }) }
    }
  }
  return @($hits.ToArray())
}
$H['delete-expired-quarantine'] = @{
  Same = 'quarantine-past-date'
  Read = { param($t, $hint)
    $list = New-Object System.Collections.ArrayList
    $found = @{}
    foreach ($qid in $t['quarantineIds']) {
      $hits = @(Find-QuarantineRecord $qid)
      $found[$qid] = $hits
      $rp = $false; $fp = $false
      foreach ($h in $hits) { if ($h.recThere) { $rp = $true }; if ($h.tmqThere) { $fp = $true } }
      [void]$list.Add([ordered]@{ quarantineId = $qid; recordPresent = $rp; filePresent = $fp })
    }
    return @{ state = [ordered]@{ records = @($list.ToArray()) }; x = @{ found = $found } }
  }
  Facts = { param($t, $r)
    $now = Get-TmNowUtc
    foreach ($qid in $t['quarantineIds']) {
      $hits = @($r.x.found[$qid])
      if ($hits.Count -eq 0) { continue }
      if ($hits.Count -gt 1) { Add-Fail 'quarantine-past-date' 'row-ambiguous' 'a quarantine id is in more than one place'; return }
      $h = $hits[0]
      if (-not $h.recThere) { Add-Fail 'quarantine-past-date' 'quarantine-missing' 'a quarantined file has no record beside it'; return }
      $rec = $null
      try { $rec = ConvertFrom-TmJson (Read-TmTextFile $h.rec) } catch { $rec = $null }
      if (-not ($rec -is [System.Collections.IDictionary]) -or $rec['quarantineId'] -cne $qid -or -not ($rec['keepUntilUtc'] -is [string])) { Add-Fail 'quarantine-past-date' 'quarantine-missing' 'a quarantine record could not be read'; return }
      $keep = Parse-Utc $rec['keepUntilUtc']
      if ($null -eq $keep -or $now -le $keep) { Add-Fail 'quarantine-past-date' 'not-expired' ''; return }
    }
  }
  Already = { param($t, $r) return (@($r.state.records | Where-Object { $_.recordPresent -or $_.filePresent }).Count -eq 0) }
  Apply = { param($t, $r)
    foreach ($qid in $t['quarantineIds']) {
      foreach ($h in @($r.x.found[$qid])) {
        if ($h.tmqThere) { Remove-TmFile $h.tmq }
        if ($h.recThere) { Remove-TmFile $h.rec }
      }
    }
    return $null
  }
  Want = { param($t, $before, $out, $after)
    return [ordered]@{ records = @($t['quarantineIds'] | ForEach-Object { [ordered]@{ quarantineId = $_; recordPresent = $false; filePresent = $false } }) }
  }
}

# ======================================================================
# The engine
# ======================================================================
function Out-Fails { param($state)
  $ref = @(Get-FailsOf 'refused')
  if ($ref.Count) { Write-Result 'refused' $ref[0].error (Get-Differs) $state $null @() }
}
function Out-OtherFails { param($state)
  $chg = @(Get-FailsOf 'changed-since-scan')
  if ($chg.Count) { Write-Result 'changed-since-scan' $chg[0].error (Get-Differs) $state $null @() }
  $fl = @(Get-FailsOf 'failed')
  if ($fl.Count) { Write-Result 'failed' $fl[0].error (Get-Differs) $state $null @() }
  $nd = @(Get-FailsOf 'nothing-to-do')
  if ($nd.Count) { Write-Result 'nothing-to-do' $nd[0].error @() $state $null @() }
}
function Get-NotesOf { param($out) if ($out -is [System.Collections.IDictionary] -and $out.Contains('notes')) { return @($out.notes) }; return @() }
function Get-HintOf { param($out) if ($out -is [System.Collections.IDictionary] -and $out.Contains('hint')) { return $out.hint }; return $null }

if (-not (Test-TmIsAdmin)) { Write-Refused 'not-admin' }
if (Test-TmWow64) { Write-Result 'failed' 'error: this is the 32-bit PowerShell, which sees a different part of the registry; nothing was done' @() $null $null @() }
$Handler = $H[$ActionId]
if ($null -eq $Handler) { Write-Refused 'not-in-table' }

if ($Mode -eq 'put-back') {
  Step 'put-back'
  $R = & $Handler.Read $T $Expect
  if ((Canon $R.state) -ceq (Canon $Restore)) { Write-Result 'nothing-to-do' 'already-so' @() $R.state $null @() }
  if ($Handler.BackAlready -and (& $Handler.BackAlready $T $R $Expect $Restore)) { Write-Result 'nothing-to-do' 'already-so' @() $R.state $null @() }
  Clear-Fails
  if ($Handler.BackUsesFacts) {
    # The same identity and protection checks a fix makes. "Changed" here
    # means changed since the fix, so it is refused as such, never applied.
    & $Handler.Facts $T $R
    $chg = @(Get-FailsOf 'changed-since-scan')
    Out-Fails $R.state
    if ($chg.Count) { Write-Result 'refused' 'changed-since-fix' (Get-Differs) $R.state $null @() }
    Clear-Fails
  }
  if ($Handler.BackFacts) { & $Handler.BackFacts $T $R $Expect $Restore }
  $chg = @(Get-FailsOf 'changed-since-scan')
  if ($chg.Count -and $Handler.BackUsesFacts) { Write-Result 'refused' 'changed-since-fix' (Get-Differs) $R.state $null @() }
  Out-Fails $R.state
  Out-OtherFails $R.state
  if (-not $Handler.LooseExpect -and (Canon $R.state) -cne (Canon $Expect)) {
    Write-Result 'refused' 'changed-since-fix' @($Handler.Same) $R.state $null @()
  }
  if (-not $Handler.Restore) { Write-Refused 'cannot-undo' }
  $out = $null; $err = $null
  try { $out = & $Handler.Restore $T $R $Expect $Restore } catch { $err = Get-ErrCode $_ }
  $R2 = $null
  try { $R2 = & $Handler.Read $T $null } catch { $R2 = $null }
  if ($null -eq $R2) { Write-Result 'failed' 'error: the state after putting it back could not be read' @() $R.state $null (Get-NotesOf $out) }
  $want = $Restore
  if ($out -is [System.Collections.IDictionary] -and $out.Contains('wanted')) { $want = $out.wanted }
  if (-not $err -and (Canon $R2.state) -ceq (Canon $want)) { Write-Result 'done' $null @() $R.state $R2.state (Get-NotesOf $out) }
  $code = $err
  if ((Canon $R2.state) -cne (Canon $R.state)) { $code = 'partly-done'; if ($err) { $code = 'partly-done: ' + $err } }
  elseif (-not $code) { $code = 'tool-failed' }
  Write-Result 'failed' $code @() $R.state $R2.state (Get-NotesOf $out)
}

Step $Mode
$R = & $Handler.Read $T $null
Clear-Fails
& $Handler.Facts $T $R
Out-Fails $R.state
if (& $Handler.Already $T $R) { Write-Result 'nothing-to-do' 'already-so' @() $R.state $null @() }
Out-OtherFails $R.state
if ($Mode -eq 'recheck') { Write-Result 'ready' $null @() $R.state $null @() }

# apply: only when the state is still exactly what the re-check found.
if ((Canon $R.state) -cne (Canon $Expect)) {
  Write-Result 'changed-since-scan' 'changed: it is not what the first check found a moment ago' @($Handler.Same) $R.state $null @()
}
$out = $null; $err = $null
try { $out = & $Handler.Apply $T $R } catch { $err = Get-ErrCode $_ }
$R2 = $null
try { $R2 = & $Handler.Read $T (Get-HintOf $out) } catch { $R2 = $null }
if ($null -eq $R2) { Write-Result 'failed' 'error: the state after the change could not be read' @() $R.state $null (Get-NotesOf $out) }
$want = & $Handler.Want $T $R.state $out $R2.state
if (-not $err -and (Canon $R2.state) -ceq (Canon $want)) { Write-Result 'done' $null @() $R.state $R2.state (Get-NotesOf $out) }
$code = $err
if ((Canon $R2.state) -cne (Canon $R.state)) { $code = 'partly-done'; if ($err) { $code = 'partly-done: ' + $err } }
elseif (-not $code) {
  $code = 'tool-failed'
  if ($out -is [System.Collections.IDictionary] -and $out.Contains('failHint') -and $out.failHint) { $code = $out.failHint }
}
Write-Result 'failed' $code @() $R.state $R2.state (Get-NotesOf $out)
