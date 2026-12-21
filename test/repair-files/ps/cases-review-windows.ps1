# Repair Windows files: adversarial review, "correctness against real Windows".
# Each check here feeds the engine text in the shape Microsoft documents for the
# real tools (Microsoft Learn pages named beside each case) and asserts what a
# correct reading would give. A failing check is a finding in the review, not a
# flaky test. No real tool runs: these are the engine's own pure readers, plus
# the real CBS log scanner (Get-LogScanScript) run on a file in the work folder.
Reset-Files

# ---- 1. DISM's corruption summary in CBS.log has no time on its lines ----
# learn.microsoft.com/troubleshoot/windows-server/installing-updates-features-roles/fix-windows-update-errors
# ("Here's an example of the log summary" and "Example DISM command output"):
# the block starts "Checking System Update Readiness." and every line of it,
# "Total Detected Corruption: N" and "Total Repaired Corruption: M" included, is
# written WITHOUT the "yyyy-MM-dd HH:mm:ss, Info CBS" prefix. ConvertFrom-
# CbsCountLines only accepts a count on a line that starts with a time, so a
# real summary is never read, and 'clean' / 'repaired' / 'partly' (and the green
# card) can never happen on a real PC.
$now = Get-Date
$stampNow = $now.ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
$realCbs = @(
  ($stampNow + ', Info                  CBS    Repr: CBS Store check completes'),
  ($stampNow + ', Info                  CBS    Ensure CBS corruption flag is clear'),
  'Checking System Update Readiness.',
  '',
  'Summary:',
  'Operation: Detect and Repair ',
  'Operation result: 0x0',
  'Last Successful Step: Entire operation completes.',
  'Total Detected Corruption:	0',
  '	CBS Manifest Corruption:	0',
  '	CBS Metadata Corruption:	0',
  '	CSI Manifest Corruption:	0',
  '	CSI Metadata Corruption:	0',
  '	CSI Payload Corruption:	0',
  'Total Repaired Corruption:	0',
  '	CBS Manifest Repaired:	0',
  '	CSI Manifest Repaired:	0',
  '	CSI Payload Repaired:	0',
  '	CSI Store Metadata refreshed:	True',
  '',
  'Total Operation Time: 412 seconds.',
  ($stampNow + ', Info                  CBS    Reboot mark refs: 0')
) -join "`r`n"
$cbsFile = Join-Path $Work 'review-CBS.log'
[IO.File]::WriteAllText($cbsFile, $realCbs, [Text.Encoding]::ASCII)
$o = [hashtable]::Synchronized(@{ state = ''; lines = @(); total = 0 })
& ([scriptblock]::Create((Get-LogScanScript))) $cbsFile ([int64]4194304) 'cbs' $o
T 'review: the real CBS scanner keeps the two summary lines of a Microsoft-format block' ($o.state -eq 'ok' -and @($o.lines | Where-Object { ('' + $_.t) -match '^Total (Detected|Repaired) Corruption' }).Count -eq 2) (($o.lines | ForEach-Object { $_.t }) -join ' | ')
$c = ConvertFrom-CbsCountLines @($o.lines) $now.AddMinutes(-5)
T 'review: a Microsoft-format CBS summary (no time on its lines) written after DISM started is read as 0 found / 0 repaired' ($c.found -eq 0 -and $c.fixed -eq 0) ('got found=' + $c.found + ' fixed=' + $c.fixed + ' (the summary lines carry no time, so they are skipped)')
$d = Get-DismOutcome 0 $false $true ([int]$c.found) ([int]$c.fixed)
T 'review: DISM exit 0 with a clean Microsoft-format summary is "clean", not "finished"' ($d.outcome -eq 'clean') ('got ' + $d.outcome)

# The same block with damage that Windows repaired (Microsoft's sample counts,
# Operation result 0x0): should be 'repaired', is 'finished'.
$realCbs2 = $realCbs -replace 'Total Detected Corruption:\t0', "Total Detected Corruption:`t2" -replace 'Total Repaired Corruption:\t0', "Total Repaired Corruption:`t2"
[IO.File]::WriteAllText($cbsFile, $realCbs2, [Text.Encoding]::ASCII)
$o = [hashtable]::Synchronized(@{ state = ''; lines = @(); total = 0 })
& ([scriptblock]::Create((Get-LogScanScript))) $cbsFile ([int64]4194304) 'cbs' $o
$c = ConvertFrom-CbsCountLines @($o.lines) $now.AddMinutes(-5)
$d = Get-DismOutcome 0 $false $true ([int]$c.found) ([int]$c.fixed)
T 'review: DISM exit 0 with "Total Detected 2 / Total Repaired 2" in Microsoft format is "repaired"' ($d.outcome -eq 'repaired' -and $c.found -eq 2 -and $c.fixed -eq 2) ('got ' + $d.outcome + ' found=' + $c.found + ' fixed=' + $c.fixed)

# ---- 2. SFC's "no damage" sentence on current Windows 11 ----
# learn.microsoft.com/answers/a/12529592 (Windows 11 25H2, 2026): sfc /scannow
# prints "Verification completed 100%." and "Windows Resource Protection found
# no integrity violations." The engine only knows "did not find any integrity
# violations", so a clean scan on a 24H2/25H2 bench (the gate needs the bench to
# be the same or newer than the customer) shows "couldn't read what it found".
$sfc25 = "Initiating a system scan. This will take some time.`r`nInitiating the verification phase of the system scan.`r`nVerification completed 100%.`r`nWindows Resource Protection found no integrity violations.`r`n"
$s = Get-SfcOutcome $sfc25 0 0 $false $true
T 'review: SFC on Windows 11 25H2 ("found no integrity violations") with a clean log is "clean"' ($s -eq 'clean') ('got ' + $s)

# ---- 3. "Repairing" in SFC's log is not proof of a repair ----
# learn.microsoft.com/troubleshoot/windows-client/installing-updates-features-roles/analyze-sfc-program-log-file-entries:
# "[SR] Repairing corrupted file ... from store" is logged when verification
# finds a problem, and "Although the log file entry states that the SFC.exe
# program is repairing the changed file, no actual repair operation occurs when
# a file is verified." With no SFC sentence the engine recognises (the output
# unreadable, a new wording, another language), Get-SfcOutcome turns any such
# line into 'fixed', and the card and ticket note then say "Windows found
# damaged system files and repaired them." Windows never said that.
$verifyOnly = @"
2026-12-21 10:00:00, Info                  CSI    00000006 [SR] Verifying 100 components
2026-12-21 10:00:00, Info                  CSI    00000007 [SR] Beginning Verify and Repair transaction
2026-12-21 10:00:01, Info                  CSI    00000008 [SR] Repairing corrupted file [ml:520{260},l:36{18}]"\??\F:\Windows\inf"[l:18{9}]"netnb.inf" from store
2026-12-21 10:00:01, Info                  CSI    0000000a [SR] Verify complete
"@
$sl = ConvertFrom-SfcLog $verifyOnly
foreach ($txt in @('', "Der Windows-Ressourcenschutz hat besch`u{00E4}digte Dateien gefunden.")) {
  $s = Get-SfcOutcome $txt ([int]$sl.cannot) ([int]$sl.repaired) $false $true
  T ('review: an SFC log whose only "Repairing" line is from verification is never reported as repaired (output: "' + $(if ($txt) { $txt.Substring(0, [math]::Min(40, $txt.Length)) } else { 'none' }) + '")') ($s -ne 'fixed') ('got ' + $s + ' from cannot=' + $sl.cannot + ' repaired=' + $sl.repaired)
}

# ---- 4. DISM exit 3010 (ERROR_SUCCESS_REBOOT_REQUIRED) ----
# DISM's /NoRestart "suppresses reboot" (DISM global options page); DISM then
# ends with 3010 (0x00000BC2) when a restart is needed to finish. That is a
# success, but Get-DismOutcome calls it 'failed' ("Windows' repair stopped with
# an error.") and SFC is skipped.
$d = Get-DismOutcome 3010 $false $true -1 -1
T 'review: DISM exit 3010 (success, restart needed) is not reported as "failed"' ($d.outcome -ne 'failed') ('got ' + $d.outcome + ' exit ' + $d.exit)
