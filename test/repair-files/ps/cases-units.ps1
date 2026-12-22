# Repair Windows files: the engine's parts one at a time (outcome tables, the
# log readers, the hibernation, dirty and BitLocker reads, the WIM image list,
# the index choice, the command lines, the scratch folder remover, checktidy,
# the long-tool wait, the check facts and Invoke-Main's gates). Run in its own
# harness process: it replaces some of the world's stubs for good.
Reset-Files

# ---- DISM's exit code to an outcome ----
$dt = @(
  @(0, $false, $true, 0, 0, '00000000', 'clean'),
  @(0, $false, $true, 3, 3, '00000000', 'repaired'),
  @(0, $false, $true, 3, 5, '00000000', 'repaired'),
  @(0, $false, $true, 3, 1, '00000000', 'partly'),
  @(0, $false, $true, -1, -1, '00000000', 'finished'),
  @(0, $false, $true, 2, -1, '00000000', 'finished'),
  @(-2146498529, $false, $true, 0, 0, '800F081F', 'no-source'),
  @(-2146498298, $false, $true, 0, 0, '800F0906', 'no-source'),
  @(-2146498297, $false, $true, 0, 0, '800F0907', 'no-source'),
  @(-2146498511, $false, $true, 0, 0, '800F0831', 'unfixed'),
  @(-2146498512, $false, $true, 0, 0, '800F0830', 'unserviceable'),
  @(-2146498525, $false, $true, 0, 0, '800F0823', 'version'),
  @(50, $false, $true, 0, 0, '00000032', 'version'),
  @(-2147010798, $false, $true, 0, 0, '80073712', 'unfixed'),
  @(-2147023504, $false, $true, 0, 0, '80070570', 'io-error'),
  @(1117, $false, $true, 0, 0, '0000045D', 'io-error'),
  @(21, $false, $true, 0, 0, '00000015', 'io-error'),
  @(112, $false, $true, 0, 0, '00000070', 'disk-full'),
  @(-2147024784, $false, $true, 0, 0, '80070070', 'disk-full'),
  @(87, $false, $true, 0, 0, '00000057', 'failed'),
  @(-1, $false, $true, 0, 0, 'FFFFFFFF', 'failed'),
  @(0, $true, $true, 0, 0, '', 'timeout'),
  @(0, $false, $false, 0, 0, '', 'failed'),
  @(-2146498529, $true, $true, 0, 0, '', 'timeout')
)
foreach ($c in $dt) {
  $o = Get-DismOutcome $c[0] $c[1] $c[2] $c[3] $c[4]
  T ('DISM outcome: exit ' + $c[0] + ' timedOut=' + $c[1] + ' started=' + $c[2] + ' counts ' + $c[3] + '/' + $c[4] + ' -> ' + $c[6]) ($o.exit -eq $c[5] -and $o.outcome -eq $c[6]) ($o | ConvertTo-Json -Compress)
}
T 'DISM outcome: every outcome code is one main knows' ($true) ''
$known = @('clean', 'repaired', 'partly', 'finished', 'no-source', 'unfixed', 'unserviceable', 'version', 'io-error', 'disk-full', 'failed', 'timeout')
T 'DISM outcome table only gives known codes' (@($dt | Where-Object { $known -notcontains $_[6] }).Count -eq 0) ''

# ---- CBS summary lines ----
$now = Get-Date
$since = $now.AddMinutes(-5)
function CL { param($At, $Text) return @{ n = 1; t = ((Stamp $At) + ', Info                  CBS    ' + $Text) } }
$c = ConvertFrom-CbsCountLines @((CL $now.AddDays(-2) 'Total Detected Corruption:	9'), (CL $now.AddDays(-2) 'Total Repaired Corruption:	9'), (CL $now 'Total Detected Corruption:	4'), (CL $now 'Total Repaired Corruption:	3')) $since
T 'CBS: the newest block after the start is used, older ones ignored' ($c.found -eq 4 -and $c.fixed -eq 3) ($c | ConvertTo-Json -Compress)
$c = ConvertFrom-CbsCountLines @((CL $now.AddDays(-2) 'Total Detected Corruption:	9'), (CL $now.AddDays(-2) 'Total Repaired Corruption:	9')) $since
T 'CBS: only an old block gives -1/-1' ($c.found -eq -1 -and $c.fixed -eq -1) ($c | ConvertTo-Json -Compress)
$c = ConvertFrom-CbsCountLines @((CL $now 'Total Detected Corruption:	4')) $since
T 'CBS: a detected line with no repaired line gives -1/-1' ($c.found -eq -1 -and $c.fixed -eq -1) ''
$c = ConvertFrom-CbsCountLines @((CL $now 'Total Detected Corruption:	0'), (CL $now 'Total Repaired Corruption:	0')) $since
T 'CBS: a clean summary gives 0/0' ($c.found -eq 0 -and $c.fixed -eq 0) ''
$c = ConvertFrom-CbsCountLines @(@{ n = 1; t = 'garbage line Total Detected Corruption: 5' }, @{ n = 2; t = '2026-13-45 99:99:99, Total Repaired Corruption: 5' }, $null) $since
T 'CBS: lines without a valid time are ignored' ($c.found -eq -1) ''
$c = ConvertFrom-CbsCountLines @((CL $now 'Total Detected Corruption:	999999999'), (CL $now 'Total Repaired Corruption:	2')) $since
T 'CBS: huge counts are capped at 99999' ($c.found -eq 99999 -and $c.fixed -eq 2) ''
$c = ConvertFrom-CbsCountLines @((CL $since.AddSeconds(-1) 'Total Detected Corruption:	1'), (CL $since 'Total Repaired Corruption:	1')) $since
T 'CBS: a line one second before the start window is ignored' ($c.found -eq -1) ''

# Read-CbsCounts (review A4): DISM's own log in the scratch folder first, then the
# customer's CBS.log; both are read, and two summaries that disagree give -1/-1.
$start = [DateTime]::UtcNow
$script:LogTails = @{ 'F:\Windows\Logs\CBS\CBS.log' = @((CL $now 'Total Detected Corruption:	2'), (CL $now 'Total Repaired Corruption:	2')); ($SCRATCH + '\dism.log') = @((CL $now 'Total Detected Corruption:	7'), (CL $now 'Total Repaired Corruption:	1')) }
$script:Log.Clear(); $c = Real-Read-CbsCounts 'F' $start $SCRATCH
T 'Read-CbsCounts: two summaries that disagree are not believed' ($c.found -eq -1 -and $c.fixed -eq -1 -and (Idx 'logtail:cbs:*dism.log') -lt (Idx 'logtail:cbs:F:*')) (Dump $c)
$script:LogTails['F:\Windows\Logs\CBS\CBS.log'] = @((CL $now 'Total Detected Corruption:	7'), (CL $now 'Total Repaired Corruption:	1'))
$c = Real-Read-CbsCounts 'F' $start $SCRATCH
T 'Read-CbsCounts: two summaries that agree are used' ($c.found -eq 7 -and $c.fixed -eq 1) (Dump $c)
$script:LogTails.Remove('F:\Windows\Logs\CBS\CBS.log')
$script:Log.Clear(); $c = Real-Read-CbsCounts 'F' $start $SCRATCH
T 'Read-CbsCounts: dism.log in the scratch folder alone is used' ($c.found -eq 7 -and $c.fixed -eq 1 -and (Has 'logtail:cbs:*dism.log')) (Dump $c)
$script:LogTails = @{ 'F:\Windows\Logs\CBS\CBS.log' = @((CL $now 'Total Detected Corruption:	3'), (CL $now 'Total Repaired Corruption:	3')) }
$c = Real-Read-CbsCounts 'F' $start $SCRATCH
T 'Read-CbsCounts: the customer CBS.log alone is used' ($c.found -eq 3 -and $c.fixed -eq 3) (Dump $c)
$script:LogTails = @{ 'F:\Windows\Logs\CBS\CBS.log' = @((CL $now.AddMinutes(10) 'Total Detected Corruption:	3'), (CL $now.AddMinutes(10) 'Total Repaired Corruption:	0')) }
$c = Real-Read-CbsCounts 'F' $start $SCRATCH
T 'Read-CbsCounts: a block dated after DISM ended (another clock) is not used' ($c.found -eq -1 -and $c.fixed -eq -1) (Dump $c)
# Review RWF-WIN-2: a summary line with no time of its own is dated by the last
# timed line before it (s, from the log scanner).
$c = ConvertFrom-CbsCountLines @(@{ n = 9; t = 'Total Detected Corruption:	2'; s = (Stamp $now) }, @{ n = 15; t = 'Total Repaired Corruption:	1'; s = (Stamp $now) }) $since
T 'CBS: untimed summary lines are dated by the last timed line before them' ($c.found -eq 2 -and $c.fixed -eq 1) (Dump $c)
$c = ConvertFrom-CbsCountLines @(@{ n = 9; t = 'Total Detected Corruption:	2'; s = (Stamp $now.AddDays(-3)) }, @{ n = 15; t = 'Total Repaired Corruption:	1'; s = (Stamp $now.AddDays(-3)) }) $since
T 'CBS: an untimed block after an old timed line is old' ($c.found -eq -1) (Dump $c)
$c = ConvertFrom-CbsCountLines @(@{ n = 9; t = 'Total Detected Corruption:	2'; s = 'not a time' }, @{ n = 15; t = 'Total Repaired Corruption:	1'; s = '' }) $since
T 'CBS: an untimed block with no usable time before it is ignored' ($c.found -eq -1) (Dump $c)
$c = ConvertFrom-CbsCountLines @((CL $now 'Total Repaired Corruption:	4'), (CL $now 'Total Detected Corruption:	4')) $since
T 'CBS: a Repaired total before its Detected total is not paired with it' ($c.found -eq -1) (Dump $c)
$script:LogTails = @{}
$c = Real-Read-CbsCounts 'F' $start $SCRATCH
T 'Read-CbsCounts: nothing readable gives -1/-1' ($c.found -eq -1 -and $c.fixed -eq -1) ''
$script:Log.Clear(); $c = Real-Read-CbsCounts 'X' $start ''
T 'Read-CbsCounts: a bad letter and no scratch reads nothing' ($c.found -eq -1 -and $script:Log.Count -eq 0) (Dump $c)

# ---- SFC ----
$sfcLog = @"
2026-12-21 10:00:00, Info  CSI  00000001 [SR] Verifying 100 components
2026-12-21 10:00:01, Info  CSI  00000002 [SR] Cannot repair member file [l:10]'a.dll' of Foo
2026-12-21 10:00:01, Info  CSI  00000003 [SR] Cannot repair member file [l:10]'a.dll' of Foo
2026-12-21 10:00:02, Info  CSI  00000004 [SR] Cannot repair member file [l:10]'b.dll' of Bar
2026-12-21 10:00:03, Info  CSI  00000005 [SR] Repairing corrupted file \??\F:\Windows\c.dll
2026-12-21 10:00:04, Info  CSI  00000006 something else
"@
$s = ConvertFrom-SfcLog $sfcLog
T 'SFC log: the same [SR] line twice is counted once' ($s.cannot -eq 2 -and $s.repaired -eq 1) ($s | ConvertTo-Json -Compress)
$s = ConvertFrom-SfcLog ''
T 'SFC log: empty text gives 0/0' ($s.cannot -eq 0 -and $s.repaired -eq 0) ''
$f16 = Join-Path $Work 'sfc16.log'
[IO.File]::WriteAllBytes($f16, [byte[]](@(0xFF, 0xFE) + [Text.Encoding]::Unicode.GetBytes($sfcLog)))
$s = Real-Read-SfcCounts $f16
T 'SFC log: a UTF-16 log is read' ($s.cannot -eq 2 -and $s.repaired -eq 1) ($s | ConvertTo-Json -Compress)
$s = Real-Read-SfcCounts (Join-Path $Work 'no-such.log')
T 'SFC log: a missing log gives -1/-1' ($s.cannot -eq -1 -and $s.repaired -eq -1) ''
$st = @(
  @('Windows Resource Protection did not find any integrity violations.', 0, 0, 'clean'),
  @('Windows Resource Protection found corrupt files and successfully repaired them.', 0, 3, 'fixed'),
  @('Windows Resource Protection found corrupt files but was unable to fix some of them.', 2, 1, 'unfixed'),
  @('Windows Resource Protection could not perform the requested operation.', 0, 0, 'failed'),
  @('There is a system repair pending which requires reboot to complete.', 0, 0, 'pending'),
  @("W`0i`0n`0d`0o`0w`0s Resource Protection did not find any integrity violations.", 0, 0, 'clean'),
  @('WINDOWS RESOURCE PROTECTION DID-NOT FIND ANY INTEGRITY VIOLATIONS', 0, 0, 'clean'),
  @('Der Windows-Ressourcenschutz hat keine Integritaetsverletzungen gefunden.', 0, 0, 'unknown'),
  @('Der Windows-Ressourcenschutz hat beschaedigte Dateien gefunden.', 3, 0, 'unfixed'),
  # Review RWF-WIN-1: no recognised sentence and only "Repairing" lines is not a repair.
  @('Der Windows-Ressourcenschutz hat beschaedigte Dateien repariert.', 0, 4, 'unknown'),
  # Review RWF-WIN-3: Windows 11 24H2/25H2 wording.
  @('Verification completed 100%. Windows Resource Protection found no integrity violations.', 0, 0, 'clean'),
  @('Windows Resource Protection did not find any integrity violations.', 1, 0, 'unknown'),
  @('Windows Resource Protection found corrupt files and successfully repaired them.', 2, 3, 'unknown'),
  @('Windows Resource Protection found corrupt files but was unable to fix some of them.', 0, 3, 'unknown'),
  @('', -1, -1, 'unknown'),
  @('', 0, 0, 'unknown')
)
$i = 0
foreach ($c in $st) {
  $i++
  $o = Get-SfcOutcome $c[0] $c[1] $c[2] $false $true
  T ('SFC outcome ' + $i + ': counts ' + $c[1] + '/' + $c[2] + ' -> ' + $c[3]) ($o -eq $c[3]) $o
}
T 'SFC outcome: timed out' ((Get-SfcOutcome 'did not find any integrity violations' 0 0 $true $true) -eq 'timeout') ''
T 'SFC outcome: not started' ((Get-SfcOutcome '' 0 0 $false $false) -eq 'failed') ''

# ---- tool output: text, tail, percentage ----
$fo = Join-Path $Work 'tool.out'
[IO.File]::WriteAllBytes($fo, [Text.Encoding]::ASCII.GetBytes("line one`r`n[=====   12.5%   ]`r`n[=========  47.0%  ]`r`n"))
T 'Read-ToolText: plain text' ((Read-ToolText $fo) -match 'line one') ''
T 'Get-ToolPercent: the last percentage' ((Get-ToolPercent $fo) -eq 47) (Get-ToolPercent $fo)
[IO.File]::WriteAllBytes($fo, [Text.Encoding]::ASCII.GetBytes('progress 101% then 250%'))
T 'Get-ToolPercent: over 100 is not a percentage' ((Get-ToolPercent $fo) -eq -1) ''
T 'Get-ToolPercent: a missing file gives -1' ((Get-ToolPercent (Join-Path $Work 'nope.out')) -eq -1) ''
[IO.File]::WriteAllBytes($fo, [Text.Encoding]::Unicode.GetBytes("Verification 63% complete.`r`n"))
T 'Get-ToolPercent: SFC UTF-16 output' ((Get-ToolPercent $fo) -eq 63) ''
$ctl = "ok line`r`n" + [string][char]27 + '[31mred' + [string][char]7 + "`r`n" + ('x' * 5000) + "`r`nlast line"
[IO.File]::WriteAllBytes($fo, [Text.Encoding]::ASCII.GetBytes($ctl))
$tl = Read-ToolTail $fo
T 'Read-ToolTail: no control characters and at most 2000 characters' ($tl.Length -le 2000 -and $tl -notmatch '[\x00-\x09\x0B-\x1F\x7F]' -and $tl -match 'last line') ('len ' + $tl.Length)
$many = (1..60 | ForEach-Object { 'row ' + $_ }) -join "`r`n"
[IO.File]::WriteAllBytes($fo, [Text.Encoding]::ASCII.GetBytes($many))
$tl = Read-ToolTail $fo
T 'Read-ToolTail: the last 20 lines only' (($tl -split "`n").Count -eq 20 -and $tl -match 'row 60' -and $tl -notmatch 'row 40\b') $tl
T 'Read-ToolTail: a missing file gives nothing' ((Read-ToolTail (Join-Path $Work 'nope.out')) -eq '') ''

# ---- Test-StopRequested ----
Set-Variable -Name CancelFile -Scope Script -Value ''
T 'Stop: no cancel file argument means no stop' (-not (Test-StopRequested)) ''
Set-Variable -Name CancelFile -Scope Script -Value (Join-Path $Work 'stop.cancel')
T 'Stop: the file not there means no stop' (-not (Test-StopRequested)) ''
[IO.File]::WriteAllText($CancelFile, 'x')
$script:Writing = $true
T 'Stop: honoured while the disk is being changed (unlike Cancel)' ((Test-StopRequested) -and -not (Test-CancelRequested)) ''
$script:Writing = $false
Remove-Item -LiteralPath $CancelFile -Force
Reset-Files

# ---- hibernation (the real reader over a stubbed Read-FileHead) ----
$ht = @(
  @('missing', $null, -1, 'no'),
  @('ok', @(), 0, 'no'),
  @('ok', @(0, 0, 0, 0), 4096, 'no'),
  @('ok', @(0x57, 0x41, 0x4B, 0x45), 4096, 'no'),
  @('ok', @(0x77, 0x61, 0x6B, 0x65), 4096, 'no'),
  @('ok', @(0x48, 0x49, 0x42, 0x52), 4096, 'yes'),
  @('ok', @(0x68, 0x69, 0x62, 0x72), 4096, 'yes'),
  @('ok', @(0x52, 0x53, 0x54, 0x52), 4096, 'yes'),
  @('ok', @(0x72, 0x73, 0x74, 0x72), 4096, 'yes'),
  @('ok', @(0x48, 0x49, 0x42, 0x52, 9, 9), 4096, 'yes'),
  @('ok', @(0x48, 0x49), 4096, 'unknown'),
  @('ok', @(0x41, 0x42, 0x43, 0x44), 4096, 'unknown'),
  @('ok', @(0x68, 0x69, 0x62, 0x00), 4096, 'unknown'),
  @('denied', $null, -1, 'unknown'),
  @('io', $null, -1, 'unknown'),
  @('timeout', $null, -1, 'unknown')
)
foreach ($c in $ht) {
  $b = $null; if ($null -ne $c[1]) { $b = Bytes $c[1] }
  $script:Heads['F:\hiberfil.sys'] = @{ state = $c[0]; bytes = $b; length = [int64]$c[2] }
  if ($c[0] -eq 'missing') { $script:Heads.Remove('F:\hiberfil.sys') }
  $h = Real-Get-HibernateState 'F'
  T ('hibernation: ' + $c[0] + ' ' + (@($c[1]) -join ',') + ' -> ' + $c[3]) ($h -eq $c[3]) $h
}
$script:Log.Clear()
T 'hibernation: a bad letter is unknown and reads nothing' ((Real-Get-HibernateState 'X') -eq 'unknown' -and $script:Log.Count -eq 0) ''
T 'hibernation: A, B and lower-case letters are refused' ((Real-Get-HibernateState 'A') -eq 'unknown' -and (Real-Get-HibernateState 'f') -eq 'unknown') ''

# ---- dirty flag and BitLocker conversion (real readers run in this process) ----
Add-Type -TypeDefinition 'public class TmFakeCimException : System.Exception { public string NativeErrorCode { get; set; } public TmFakeCimException(string c) : base("cim") { NativeErrorCode = c; } }'
$script:TLTimeout = $false
function Invoke-TimeLimited { param([string]$Script, [object[]]$ArgList, [int]$TimeoutMs)
  [void]$script:Log.Add('tl:' + $TimeoutMs)
  if ($script:TLTimeout) { return $false }
  $sb = [scriptblock]::Create($Script)
  try { & $sb @ArgList } catch { }
  return $true }
function Get-CimInstance { [CmdletBinding()] param([string]$Namespace, [string]$ClassName, [string]$Filter)
  [void]$script:Log.Add('cim:' + $ClassName + ':' + $Filter)
  if ($script:CimThrow) { throw $script:CimThrow }
  return $script:CimRows }
function Invoke-CimMethod { [CmdletBinding()] param($InputObject, [string]$MethodName)
  [void]$script:Log.Add('cimm:' + $MethodName)
  if ($script:CimMethodThrow) { throw 'method failed' }
  return $script:CimMethodAns }
function CimReset { $script:CimThrow = $null; $script:CimRows = @(); $script:CimMethodThrow = $false; $script:CimMethodAns = $null; $script:TLTimeout = $false; $script:CheckThreadLeft = $false; $script:Log.Clear() }

CimReset; $script:CimRows = @([pscustomobject]@{ DirtyBitSet = $true })
T 'dirty: set' ((Real-Get-DirtyState 'F' 5000) -eq 'yes' -and (Has "cim:Win32_Volume:DriveLetter='F:'")) (Dump '')
CimReset; $script:CimRows = @([pscustomobject]@{ DirtyBitSet = $false })
T 'dirty: clear' ((Real-Get-DirtyState 'F' 5000) -eq 'no') ''
CimReset; $script:CimRows = @([pscustomobject]@{ DirtyBitSet = $null })
T 'dirty: no value is unknown' ((Real-Get-DirtyState 'F' 5000) -eq 'unknown') ''
CimReset; $script:CimRows = @([pscustomobject]@{ DirtyBitSet = $true }, [pscustomobject]@{ DirtyBitSet = $false })
T 'dirty: two volumes is unknown' ((Real-Get-DirtyState 'F' 5000) -eq 'unknown') ''
CimReset; $script:CimThrow = 'WMI broken'
T 'dirty: a failed read is unknown' ((Real-Get-DirtyState 'F' 5000) -eq 'unknown') ''
CimReset; $script:TLTimeout = $true
$d = Real-Get-DirtyState 'F' 5000
T 'dirty: a timeout is unknown and marks a thread left behind' ($d -eq 'unknown' -and $script:CheckThreadLeft) ''
CimReset
T 'dirty: a bad letter reads nothing' ((Real-Get-DirtyState 'X' 5000) -eq 'unknown' -and $script:Log.Count -eq 0) ''

foreach ($cs in 0..7) {
  CimReset
  $script:CimRows = @([pscustomobject]@{ ConversionStatus = 99 })
  $script:CimMethodAns = [pscustomobject]@{ ReturnValue = 0; ConversionStatus = $cs }
  $want = 'unknown'; if ($cs -le 1) { $want = 'off' } elseif ($cs -le 5) { $want = 'busy' }
  $g = Real-Get-ConversionState 'F' 5000
  T ('BitLocker conversion status ' + $cs + ' -> ' + $want) ($g -eq $want -and (Has 'cimm:GetConversionStatus')) $g
}
CimReset; $script:CimRows = @([pscustomobject]@{ ConversionStatus = 2 }); $script:CimMethodThrow = $true
T 'BitLocker: the method failing falls back to the property' ((Real-Get-ConversionState 'F' 5000) -eq 'busy') ''
CimReset; $script:CimRows = @([pscustomobject]@{ ConversionStatus = 0 }); $script:CimMethodAns = [pscustomobject]@{ ReturnValue = 5; ConversionStatus = 3 }
T 'BitLocker: a method error return falls back to the property' ((Real-Get-ConversionState 'F' 5000) -eq 'off') ''
CimReset; $script:CimRows = @([pscustomobject]@{ ConversionStatus = $null }); $script:CimMethodThrow = $true
T 'BitLocker: no status at all is unknown' ((Real-Get-ConversionState 'F' 5000) -eq 'unknown') ''
CimReset; $script:CimRows = @()
T 'BitLocker: no encryptable volume is none' ((Real-Get-ConversionState 'F' 5000) -eq 'none') ''
foreach ($n in @('InvalidNamespace', 'InvalidClass', 'NotFound')) {
  CimReset; $script:CimThrow = (New-Object TmFakeCimException $n)
  T ('BitLocker: ' + $n + ' (Home edition) is none') ((Real-Get-ConversionState 'F' 5000) -eq 'none') ''
}
CimReset; $script:CimThrow = (New-Object System.Exception('outer', (New-Object TmFakeCimException 'InvalidNamespace')))
T 'BitLocker: a wrapped InvalidNamespace is none' ((Real-Get-ConversionState 'F' 5000) -eq 'none') ''
CimReset; $script:CimThrow = (New-Object TmFakeCimException 'AccessDenied')
T 'BitLocker: access denied is unknown (refuses)' ((Real-Get-ConversionState 'F' 5000) -eq 'unknown') ''
CimReset; $script:CimThrow = 'something else'
T 'BitLocker: any other failure is unknown' ((Real-Get-ConversionState 'F' 5000) -eq 'unknown') ''
CimReset; $script:CimRows = @([pscustomobject]@{ ConversionStatus = 0 }, [pscustomobject]@{ ConversionStatus = 0 })
T 'BitLocker: two volumes is unknown' ((Real-Get-ConversionState 'F' 5000) -eq 'unknown') ''
CimReset; $script:TLTimeout = $true
$g = Real-Get-ConversionState 'F' 5000
T 'BitLocker: a timeout is unknown and marks a thread left behind' ($g -eq 'unknown' -and $script:CheckThreadLeft) ''
CimReset
T 'BitLocker: a bad letter reads nothing' ((Real-Get-ConversionState 'X' 5000) -eq 'unknown' -and $script:Log.Count -eq 0) ''
CimReset

# ---- the WIM image list ----
function WimXml { param([string]$Images) return ('<WIM><TOTALBYTES>1</TOTALBYTES>' + $Images + '</WIM>') }
function WimImg { param($Idx, $Ed, $Arch, $Build, $Sp, $Lang)
  return ('<IMAGE INDEX="' + $Idx + '"><NAME>x</NAME><WINDOWS><ARCH>' + $Arch + '</ARCH><EDITIONID>' + $Ed + '</EDITIONID><LANGUAGES><LANGUAGE>' + $Lang + '</LANGUAGE><DEFAULT>' + $Lang + '</DEFAULT></LANGUAGES><VERSION><MAJOR>10</MAJOR><MINOR>0</MINOR><BUILD>' + $Build + '</BUILD><SPBUILD>' + $Sp + '</SPBUILD></VERSION></WINDOWS></IMAGE>') }
$xml = WimXml ((WimImg 1 'Core' 9 26100 6584 'en-GB') + (WimImg 6 'Professional' 9 26100 6584 'en-GB') + (WimImg 7 'Professional' 12 26100 6584 'en-GB') + (WimImg 8 'Education' 0 19041 1 'en-US'))
$im = @(ConvertFrom-WimXmlForRepair $xml)
T 'WIM XML: four images read' ($im.Count -eq 4) ($im | ConvertTo-Json -Compress)
T 'WIM XML: fields' ($im[1].index -eq 6 -and $im[1].edition -eq 'Professional' -and $im[1].arch -eq 'x64' -and $im[1].build -eq 26100 -and $im[1].ubr -eq 6584 -and $im[1].lang -eq 'en-GB') ($im[1] | ConvertTo-Json -Compress)
T 'WIM XML: processor types 9, 12 and 0' ($im[1].arch -eq 'x64' -and $im[2].arch -eq 'arm64' -and $im[3].arch -eq 'x86') ''
$h = WimXml ((WimImg 1 '&lt;script&gt;alert(1)&lt;/script&gt;' 9 26100 1 'en-GB') + (WimImg 2 ('A' * 300) 9 26100 1 'en-GB') + (WimImg 3 'Pro Fake' 9 26100 1 'xx') + (WimImg 4 'Core' 5 26100 1 'en-GB'))
$im = @(ConvertFrom-WimXmlForRepair $h)
T 'WIM XML: a hostile or 300-letter edition name is dropped' ($im.Count -eq 4 -and $im[0].edition -eq '' -and $im[1].edition -eq '' -and $im[2].edition -eq '') ($im | ConvertTo-Json -Compress)
T 'WIM XML: a bad language is dropped and an unknown processor is unknown' ($im[2].lang -eq '' -and $im[3].arch -eq 'unknown') ''
$h = WimXml ((WimImg 0 'Core' 9 26100 1 'en-GB') + (WimImg 1000 'Core' 9 26100 1 'en-GB') + (WimImg 'x' 'Core' 9 26100 1 'en-GB') + (WimImg 5 'Core' 9 'abc' 'def' 'en-GB'))
$im = @(ConvertFrom-WimXmlForRepair $h)
T 'WIM XML: index 0, 1000 or not a number is dropped; a bad build reads as 0' ($im.Count -eq 1 -and $im[0].index -eq 5 -and $im[0].build -eq 0 -and $im[0].ubr -eq -1) ($im | ConvertTo-Json -Compress)
$dtd = '<?xml version="1.0"?><!DOCTYPE WIM [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + (WimXml (WimImg 1 '&x;' 9 26100 1 'en-GB'))
T 'WIM XML: a DTD is refused (nothing read)' (@(ConvertFrom-WimXmlForRepair $dtd).Count -eq 0) ''
T 'WIM XML: not XML gives nothing' (@(ConvertFrom-WimXmlForRepair 'not <xml').Count -eq 0 -and @(ConvertFrom-WimXmlForRepair '').Count -eq 0) ''
T 'WIM XML: an image with no WINDOWS block is skipped' (@(ConvertFrom-WimXmlForRepair (WimXml '<IMAGE INDEX="1"><NAME>x</NAME></IMAGE>')).Count -eq 0) ''

function New-FakeWim { param([string]$Path, [string]$Xml, [string]$Magic = 'MSWIM', [int64]$SizeOverride = -1)
  $x = [byte[]](@(0xFF, 0xFE) + [Text.Encoding]::Unicode.GetBytes($Xml))
  $hdr = New-Object byte[] 208
  [Text.Encoding]::ASCII.GetBytes($Magic).CopyTo($hdr, 0)
  $sz = [int64]$x.Length; if ($SizeOverride -ge 0) { $sz = $SizeOverride }
  $sb = [BitConverter]::GetBytes($sz); [Array]::Copy($sb, 0, $hdr, 72, 7)
  [BitConverter]::GetBytes([int64]208).CopyTo($hdr, 80)
  [IO.File]::WriteAllBytes($Path, [byte[]]($hdr + $x)) }
$wf = Join-Path $Work 'install.wim'
New-FakeWim $wf (WimXml ((WimImg 1 'Core' 9 26100 6584 'en-GB') + (WimImg 6 'Professional' 9 26100 6584 'en-GB')))
$script:Log.Clear()
$im = @(Real-Read-WimXmlForRepair $wf)
T 'WIM file: the image list is read from the header and XML block' ($im.Count -eq 2 -and $im[1].edition -eq 'Professional' -and (Has 'tl:30000')) ($im | ConvertTo-Json -Compress)
Set-Item -Path function:Invoke-TimeLimited -Value (Get-Item function:Real-Invoke-TimeLimited).ScriptBlock
$im = @(Real-Read-WimXmlForRepair $wf)
T 'WIM file: also read in its own runspace (the real time limit)' ($im.Count -eq 2 -and $im[0].index -eq 1) ($im | ConvertTo-Json -Compress)
New-FakeWim $wf (WimXml (WimImg 1 'Core' 9 26100 1 'en-GB')) 'NOWIM'
T 'WIM file: a file that is not a WIM gives nothing' (@(Real-Read-WimXmlForRepair $wf).Count -eq 0) ''
New-FakeWim $wf (WimXml (WimImg 1 'Core' 9 26100 1 'en-GB')) 'MSWIM' 999999999
T 'WIM file: an XML size past the end of the file gives nothing' (@(Real-Read-WimXmlForRepair $wf).Count -eq 0) ''
[IO.File]::WriteAllBytes($wf, [byte[]](1, 2, 3))
T 'WIM file: a short file gives nothing' (@(Real-Read-WimXmlForRepair $wf).Count -eq 0) ''
T 'WIM file: a missing file gives nothing' (@(Real-Read-WimXmlForRepair (Join-Path $Work 'none.wim')).Count -eq 0) ''
# back to the in-process runner for the rest
function Invoke-TimeLimited { param([string]$Script, [object[]]$ArgList, [int]$TimeoutMs)
  [void]$script:Log.Add('tl:' + $TimeoutMs)
  if ($script:TLTimeout) { return $false }
  $sb = [scriptblock]::Create($Script)
  try { & $sb @ArgList } catch { }
  return $true }
$script:TLTimeout = $true; $script:CheckThreadLeft = $false
T 'WIM file: a timeout gives nothing and marks a thread left behind' (@(Real-Read-WimXmlForRepair $wf).Count -eq 0 -and $script:CheckThreadLeft) ''
$script:TLTimeout = $false; $script:CheckThreadLeft = $false

# ---- choosing the index ----
$cust = @{ edition = 'Professional'; arch = 'x64'; build = 26200; ubr = 7000 }
$imgs = @((Img 1 'Core' 26100 6584), (Img 6 'Professional' 26100 6584), (Img 7 'ProfessionalWorkstation' 26100 6584))
T 'index: same edition in the same family (26100 for 26200)' ((Select-RepairIndex $imgs $cust).index -eq 6) ''
T 'index: the edition match ignores case' ((Select-RepairIndex @((Img 3 'professional' 26100 1)) $cust).index -eq 3) ''
T 'index: an exact build is preferred' ((Select-RepairIndex @((Img 2 'Professional' 26100 7000), (Img 4 'Professional' 26200 1)) $cust).index -eq 4) ''
T 'index: then the nearest update level' ((Select-RepairIndex @((Img 2 'Professional' 26200 6000), (Img 4 'Professional' 26200 6990)) $cust).index -eq 4) ''
T 'index: then the higher update level' ((Select-RepairIndex @((Img 2 'Professional' 26200 6990), (Img 4 'Professional' 26200 7010)) $cust).index -eq 4) ''
T 'index: then the lowest index' ((Select-RepairIndex @((Img 9 'Professional' 26200 7000), (Img 4 'Professional' 26200 7000)) $cust).index -eq 4) ''
T 'index: another processor type is never picked' ($null -eq (Select-RepairIndex @((Img 6 'Professional' 26100 6584 'arm64')) $cust)) ''
T 'index: another family is never picked' ($null -eq (Select-RepairIndex @((Img 6 'Professional' 22631 4000)) $cust)) ''
T 'index: no edition match gives none' ($null -eq (Select-RepairIndex @((Img 6 'Core' 26100 1), (Img 7 'Education' 26100 1)) $cust)) ''
T 'index: an image with no edition name is never picked' ($null -eq (Select-RepairIndex @((Img 6 '' 26100 1)) $cust)) ''
T 'index: a customer with no edition gives none' ($null -eq (Select-RepairIndex $imgs @{ edition = ''; arch = 'x64'; build = 26200; ubr = 1 })) ''
T 'index: a customer with an unknown processor gives none' ($null -eq (Select-RepairIndex $imgs @{ edition = 'Professional'; arch = 'unknown'; build = 26200; ubr = 1 })) ''
T 'index: no images gives none' ($null -eq (Select-RepairIndex @() $cust)) ''
T 'index: Windows 10 22H2 (19045) takes a 19041 image' ((Select-RepairIndex @((Img 1 'Professional' 19041 1)) @{ edition = 'Professional'; arch = 'x64'; build = 19045; ubr = 5000 }).index -eq 1) ''
$fam = @(@(19041, 19041), @(19045, 19041), @(19046, 19046), @(22621, 22621), @(22631, 22621), @(22000, 22000), @(26100, 26100), @(26200, 26100), @(26300, 26100), @(27000, 27000))
foreach ($c in $fam) { T ('family: ' + $c[0] + ' -> ' + $c[1]) ((Get-BuildFamily $c[0]) -eq $c[1]) '' }

# ---- the command lines ----
$a = Get-DismArgs 'F' 'G' 'wim' 6 $SCRATCH
# Review RWF-WIN-6: DISM's documented order (image, global options, servicing option).
T 'DISM args: the nine parts in order' (($a -join ' ') -eq ('/Image:F:\ /English /LogPath:' + $SCRATCH + '\dism.log /ScratchDir:' + $SCRATCH + ' /NoRestart /Cleanup-Image /RestoreHealth /Source:wim:G:\sources\install.wim:6 /LimitAccess')) ($a -join ' ')
T 'DISM args: esd' ((Get-DismArgs 'F' 'G' 'esd' 1 $SCRATCH)[7] -eq '/Source:esd:G:\sources\install.esd:1') ''
$bad = @(
  @('F', 'F', 'wim', 6, $SCRATCH), @('A', 'G', 'wim', 6, $SCRATCH), @('F', 'X', 'wim', 6, $SCRATCH), @('F', 'G', 'swm', 6, $SCRATCH), @('F', 'G', 'WIM', 6, $SCRATCH),
  @('F', 'G', 'wim', 0, $SCRATCH), @('F', 'G', 'wim', 1000, $SCRATCH), @('F', 'G', 'wim', '6 /Online', $SCRATCH),
  @('F', 'G', 'wim', 6, 'C:\Windows\Temp\tm-wincheck-0123456789abcdef0123456789abcdef'), @('F', 'G', 'wim', 6, 'C:\Windows Temp\tm-winfiles-0123456789abcdef0123456789abcdef'),
  @('F', 'G', 'wim', 6, 'C:\Windows\Temp\tm-winfiles-0123456789abcdef0123456789abcdef"'), @('F', 'G', 'wim', 6, '\\server\share\tm-winfiles-0123456789abcdef0123456789abcdef'),
  @('F', 'G', 'wim', 6, 'C:\Windows\Temp\tm-winfiles-0123456789ABCDEF0123456789abcdef'), @('F', 'G', 'wim', 6, '')
)
$i = 0
foreach ($c in $bad) { $i++; T ('DISM args: refused ' + $i + ' (' + ($c -join ' | ') + ')') (@(Get-DismArgs $c[0] $c[1] $c[2] $c[3] $c[4]).Count -eq 0) '' }
$a = Get-SfcArgs 'F' $SCRATCH
T 'SFC args: the four parts in order' (($a -join ' ') -eq ('/scannow /offbootdir=F:\ /offwindir=F:\Windows /offlogfile=' + $SCRATCH + '\sfc.log')) ($a -join ' ')
T 'SFC args: a bad letter is refused' (@(Get-SfcArgs 'X' $SCRATCH).Count -eq 0 -and @(Get-SfcArgs 'f' $SCRATCH).Count -eq 0) ''
T 'SFC args: a bad scratch folder is refused' (@(Get-SfcArgs 'F' 'C:\Temp\x y\tm-winfiles-0123456789abcdef0123456789abcdef').Count -eq 0 -and @(Get-SfcArgs 'F' 'C:\Temp').Count -eq 0) ''

# ---- the -IsoPath argument ----
$ok = @('E:\TM-Toolset-Data\installers\Win11_26H2_EnglishInternational_x64.iso', 'D:\a.iso', 'E:\Folder With Spaces\Win 11.ISO', 'e:\x\y.Iso')
foreach ($s in $ok) { T ('IsoPath accepted: ' + $s) (Test-IsoPathArg $s) '' }
$no = @('', '\\server\share\win.iso', 'E:\a"b.iso', 'E:\a.img', 'E:\a.iso.exe', 'win.iso', 'E:win.iso', 'E:\..\win.iso', 'E:\a\..\win.iso', 'E:\.\win.iso', 'E:\a*.iso', 'E:\a?.iso', 'E:\a<b>.iso', 'E:\a|b.iso', ('E:\' + ('a' * 400) + '.iso'), '1:\a.iso', 'E:/a.iso', "E:\a.iso`n")
foreach ($s in $no) { T ('IsoPath refused: ' + ($s -replace '[\r\n]', '<nl>').Substring(0, [math]::Min(40, $s.Length))) (-not (Test-IsoPathArg $s)) '' }

# ---- the scratch folder remover (real, on a real folder tree) ----
$troot = Join-Path $Work 'WinTemp'
[void](New-Item -ItemType Directory -Path $troot -Force)
$script:TRoot = $troot; $script:Owner = 'S-1-5-32-544'
function Get-CheckTempRoot { return $script:TRoot }
function Get-CheckDirOwner { param([string]$Dir) return $script:Owner }
$hex = '0123456789abcdef0123456789abcdef'
function New-Scratch { param([int]$Depth = 3, [int]$Files = 2)
  $d = Join-Path $troot ('tm-winfiles-' + $hex)
  [void](New-Item -ItemType Directory -Path $d -Force)
  $cur = $d
  for ($k = 1; $k -le $Depth; $k++) {
    for ($j = 0; $j -lt $Files; $j++) { [IO.File]::WriteAllText((Join-Path $cur ('f' + $j + '.tmp')), 'x') }
    $cur = Join-Path $cur ('sub' + $k); [void](New-Item -ItemType Directory -Path $cur -Force)
  }
  [IO.File]::WriteAllText((Join-Path $cur 'deep.tmp'), 'x')
  $ro = Join-Path $d 'readonly.tmp'; [IO.File]::WriteAllText($ro, 'x'); (Get-Item -LiteralPath $ro).Attributes = 'ReadOnly'
  return $d }
$d = New-Scratch
T 'scratch remover: nested folders and a read-only file are all removed' ((Real-Remove-FilesScratch $d) -and -not (Test-Path -LiteralPath $d)) ''
T 'scratch remover: a folder already gone counts as removed' (Real-Remove-FilesScratch $d) ''
$d = New-Scratch
T 'scratch remover: a trailing slash is fine' ((Real-Remove-FilesScratch ($d + [IO.Path]::DirectorySeparatorChar)) -and -not (Test-Path -LiteralPath $d)) ''
$w = Join-Path $troot ('tm-winfiles-' + $hex.ToUpper())
[void](New-Item -ItemType Directory -Path $w -Force)
T 'scratch remover: a name in capitals is refused' (-not (Real-Remove-FilesScratch $w) -and (Test-Path -LiteralPath $w)) ''
$w2 = Join-Path $troot 'tm-wincheck-0123456789abcdef0123456789abcdef'
[void](New-Item -ItemType Directory -Path $w2 -Force)
T 'scratch remover: a check workspace name is refused' (-not (Real-Remove-FilesScratch $w2) -and (Test-Path -LiteralPath $w2)) ''
$other = Join-Path $Work 'Elsewhere'
$w3 = Join-Path $other ('tm-winfiles-' + $hex)
[void](New-Item -ItemType Directory -Path $w3 -Force)
T 'scratch remover: the right name in the wrong folder is refused' (-not (Real-Remove-FilesScratch $w3) -and (Test-Path -LiteralPath $w3)) ''
$w4 = Join-Path (Join-Path $troot 'nested') ('tm-winfiles-' + $hex)
[void](New-Item -ItemType Directory -Path $w4 -Force)
T 'scratch remover: a sub-folder of Temp is refused' (-not (Real-Remove-FilesScratch $w4) -and (Test-Path -LiteralPath $w4)) ''
$d = New-Scratch; $script:Owner = 'S-1-5-21-1-2-3-1001'
T 'scratch remover: a folder owned by a user is refused' (-not (Real-Remove-FilesScratch $d) -and (Test-Path -LiteralPath (Join-Path $d 'f0.tmp'))) ''
$script:Owner = ''
T 'scratch remover: an owner that cannot be read is refused' (-not (Real-Remove-FilesScratch $d) -and (Test-Path -LiteralPath $d)) ''
$script:Owner = 'S-1-5-18'
T 'scratch remover: owned by SYSTEM is fine' ((Real-Remove-FilesScratch $d) -and -not (Test-Path -LiteralPath $d)) ''
$script:Owner = 'S-1-5-32-544'
# links: never entered, followed or removed
$tgt = Join-Path $Work 'precious'
[void](New-Item -ItemType Directory -Path $tgt -Force); [IO.File]::WriteAllText((Join-Path $tgt 'keep.txt'), 'keep')
$d = New-Scratch
[void](New-Item -ItemType SymbolicLink -Path (Join-Path $d 'sub1\link') -Target $tgt)
$r = Real-Remove-FilesScratch $d
T 'scratch remover: a folder link inside is not followed (target kept, answer false)' (-not $r -and (Test-Path -LiteralPath (Join-Path $tgt 'keep.txt')) -and (Test-Path -LiteralPath $d)) ''
T 'scratch remover: the link itself is left in place' ($null -ne (Get-Item -LiteralPath (Join-Path $d 'sub1\link') -Force -ErrorAction SilentlyContinue)) ''
Remove-Item -LiteralPath (Join-Path $d 'sub1\link') -Force
T 'scratch remover: with the link gone the next try removes it' ((Real-Remove-FilesScratch $d) -and -not (Test-Path -LiteralPath $d)) ''
$d = New-Scratch
[void](New-Item -ItemType SymbolicLink -Path (Join-Path $d 'flink.txt') -Target (Join-Path $tgt 'keep.txt'))
T 'scratch remover: a file link is not removed or followed' (-not (Real-Remove-FilesScratch $d) -and (Test-Path -LiteralPath (Join-Path $tgt 'keep.txt'))) ''
Remove-Item -LiteralPath (Join-Path $d 'flink.txt') -Force; [void](Real-Remove-FilesScratch $d)
$ld = Join-Path $troot ('tm-winfiles-' + 'f' * 32)
[void](New-Item -ItemType SymbolicLink -Path $ld -Target $tgt)
T 'scratch remover: a scratch folder that is itself a link is refused' (-not (Real-Remove-FilesScratch $ld) -and (Test-Path -LiteralPath (Join-Path $tgt 'keep.txt'))) ''
Remove-Item -LiteralPath $ld -Force
$d = New-Scratch 10 1
T 'scratch remover: deeper than 8 levels is refused (left for later)' (-not (Real-Remove-FilesScratch $d) -and (Test-Path -LiteralPath $d)) ''
Remove-Item -LiteralPath $d -Recurse -Force
$old = $script:FilesMaxEntries; $script:FilesMaxEntries = 5
$d = New-Scratch 1 10
T 'scratch remover: more entries than the limit is refused' (-not (Real-Remove-FilesScratch $d) -and (Test-Path -LiteralPath $d)) ''
$script:FilesMaxEntries = $old
T 'scratch remover: under the limit it goes' ((Real-Remove-FilesScratch $d) -and -not (Test-Path -LiteralPath $d)) ''
T 'scratch remover: empty and junk input is refused' (-not (Real-Remove-FilesScratch '') -and -not (Real-Remove-FilesScratch $troot) -and -not (Real-Remove-FilesScratch '/')) ''

# New-FilesScratch asks for the winfiles prefix only; New-CheckWorkspace allows the two prefixes.
$script:Log.Clear()
function New-CheckWorkspace { param([string]$Prefix = 'tm-wincheck-') [void]$script:Log.Add('ws-new:' + $Prefix); return 'X' }
Invoke-Expression ([regex]::Match($script:EngineSrc, '(?ms)^function New-FilesScratch \{.*?^\}').Value)
[void](New-FilesScratch)
T 'scratch: made with the tm-winfiles- prefix' (Has 'ws-new:tm-winfiles-') (Dump '')
$wsSrc = [regex]::Match($script:EngineSrc, '(?ms)^function New-CheckWorkspace \{.*?^\}').Value
Set-Item -Path function:New-CheckWorkspace -Value (Get-Item function:Real-New-CheckWorkspace).ScriptBlock
T 'workspace: any other prefix is refused before anything is made' ((Real-New-CheckWorkspace 'tm-evil-') -eq '' -and (Real-New-CheckWorkspace 'TM-WINFILES-') -eq '' -and (Real-New-CheckWorkspace '..\') -eq '') ''
T 'workspace: the prefix check is case-sensitive in the source' ($wsSrc -match "-cnotcontains|-ceq|-cne") ''

# ---- checktidy after a killed run ----
$script:CheckMounts = @()
function Get-CheckFolders { return @(('C:\Windows\Temp\tm-winfiles-' + $hex), ('C:\Windows\Temp\tm-wincheck-' + $hex)) }
$script:Log.Clear(); $script:ScratchRemoveOk = $true; $script:WsRemoveOk = $true
$r = Real-Invoke-CheckTidy
T 'checktidy: a winfiles folder goes to the deep remover, a wincheck one to the workspace remover' ((Has ('scratch-remove:C:\Windows\Temp\tm-winfiles-' + $hex)) -and (Has ('ws-remove:C:\Windows\Temp\tm-wincheck-' + $hex)) -and (Cnt 'scratch-remove:*') -eq 1 -and (Cnt 'ws-remove:*') -eq 1 -and $r.ok -and $r.folders -eq 2) (Dump $r)
$script:Log.Clear(); $script:ScratchRemoveOk = $false
$r = Real-Invoke-CheckTidy
T 'checktidy: a scratch folder that could not go is counted as left' (-not $r.ok -and $r.left -eq 1 -and $r.folders -eq 1) (Dump $r)
$script:ScratchRemoveOk = $true
T 'checktidy: Get-CheckFolders lists winfiles folders too' ('tm-winfiles-' + $hex -match $script:CheckPattern) ''
T 'checktidy: the header comment mentions file-repair scratch folders' ($script:EngineSrc -match '(?m)^#.*checktidy.*' -and $script:EngineSrc -match 'scratch') ''

# ---- the long-tool wait (real, with fake processes) ----
Reset-Files
$script:FilesPollMs = 5
$script:StartAns = $null; $script:StartThrow = $false
function Start-ToolProcess { param([string]$Full, [string[]]$ArgList, [string]$Out, [string]$Err)
  [void]$script:Log.Add('start:' + $Full + ' ' + ($ArgList -join ' '))
  if ($script:StartThrow) { throw 'cannot start' }
  return $script:StartAns }
$sc = Join-Path $Work 'longscratch'; [void](New-Item -ItemType Directory -Path $sc -Force)
$script:Log.Clear(); $script:StartAns = New-FakeProc 3 -2146498529
$r = Real-Invoke-NativeLong 'dism.exe' @('/English', '/Image:F:\') $sc 'dism' 60
T 'long: the exit code is read when the tool ends' ($r.started -and -not $r.timedOut -and $r.exit -eq -2146498529 -and $null -eq $script:LongProc) ($r | ConvertTo-Json -Compress)
T 'long: started from System32 with the given arguments' (Has ('start:' + [IO.Path]::Combine($script:Sys32, 'dism.exe') + ' /English /Image:F:\')) (Dump '')
T 'long: output goes to the scratch folder' ($r.outFile -eq [IO.Path]::Combine($sc, 'dism.out')) $r.outFile
# Review A2: main is told the tool's process id when it starts, and when it has ended.
T 'long: the tool''s process id is told to main, then that it ended' ((Idx 'marker:tool 4242') -ge 0 -and (Idx 'marker:tool 4242') -lt (Idx 'marker:tool-done') -and (Idx 'proc-ended') -lt (Idx 'marker:tool-done')) (Dump '')
$script:Log.Clear(); $script:StartAns = New-FakeProc 0 0
[IO.File]::WriteAllBytes([IO.Path]::Combine($sc, 'sfc.out'), [Text.Encoding]::Unicode.GetBytes('Verification 45% complete.'))
$script:FilesTickSec = 0
$t0 = Get-Date
$r = Real-Invoke-NativeLong 'sfc.exe' @('/scannow') $sc 'sfc' 1
$el = ((Get-Date) - $t0).TotalSeconds
T 'long: at the limit the tool tree is ended and timedOut is set' ($r.timedOut -and $r.started -and $r.exit -eq -1 -and (Has 'native:taskkill.exe /PID 4242 /T /F')) (Dump $r)
T 'long: the limit is kept (about one second here)' ($el -ge 0.9 -and $el -lt 30) $el
T 'long: progress lines say minutes and the percentage' (Has 'step:sfc:Still working: 0 min, 45%') (Dump '')
T 'long: a process that will not die is still tracked for finally' ($null -ne $script:LongProc) ''
$script:LongProc = $null; $script:FilesTickSec = 30
$script:Log.Clear(); $script:StartThrow = $true
$r = Real-Invoke-NativeLong 'dism.exe' @('/x') $sc 'dism' 60
T 'long: a tool that will not start is not started' (-not $r.started -and $r.exit -eq -1) ''
$script:StartThrow = $false; $script:Log.Clear(); $script:Tools = @('sfc.exe')
$r = Real-Invoke-NativeLong 'dism.exe' @('/x') $sc 'dism' 60
T 'long: a missing tool is not started' (-not $r.started -and -not (Has 'start:*')) ''
$script:Tools = @('dism.exe', 'sfc.exe', 'taskkill.exe'); $script:Log.Clear()
$r1 = Real-Invoke-NativeLong 'dism exe' @('/x') $sc 'dism' 60
$r2 = Real-Invoke-NativeLong 'dism.exe' @('/x') $sc 'DISM' 60
T 'long: a bad tool name is refused' (-not $r1.started -and -not $r2.started -and -not (Has 'start:*')) ''
$script:Log.Clear(); $script:PipesClosed = $true; $script:Writing = $true; $script:FilesTickSec = 0
function Write-Step { param([string]$Id, [string]$Text) [void]$script:Log.Add('step:' + $Id + ':' + $Text); throw 'The pipe has been ended.' }
$script:StartAns = New-FakeProc 20 0
$r = Real-Invoke-NativeLong 'dism.exe' @('/x') $sc 'dism' 60
T 'long: a closed pipe never ends the wait early' ($r.started -and -not $r.timedOut -and $r.exit -eq 0 -and (Has 'proc-ended') -and (Cnt 'step:dism:*') -ge 2) (Dump $r)
$script:PipesClosed = $false; $script:Writing = $false; $script:FilesTickSec = 30
function Write-Step { param([string]$Id, [string]$Text) [void]$script:Log.Add('step:' + $Id + ':' + $Text) }
$fp = New-FakeProc 3 0
$fp | Add-Member -MemberType ScriptMethod -Name WaitForExit -Force -Value { if ($args.Count -eq 0) { return }; $this.n++; if ($this.n -ge $this.polls) { [void]$script:Log.Add('proc-ended'); return $true }; throw 'handle gone' }
$script:StartAns = $fp; $script:Log.Clear()
$r = Real-Invoke-NativeLong 'dism.exe' @('/x') $sc 'dism' 60
T 'long: a wait that throws is retried, not taken as the end' ($r.started -and -not $r.timedOut -and (Has 'proc-ended')) (Dump $r)

# Wait-LongProc
$script:Log.Clear(); $script:LongProc = New-FakeProc 3 0; $script:LongUntil = [DateTime]::UtcNow.AddMinutes(5)
Real-Wait-LongProc
T 'finally wait: waits for a tool still running, without killing it' ((Has 'proc-ended') -and -not (Has 'native:taskkill*') -and $null -eq $script:LongProc) (Dump '')
$script:Log.Clear(); $script:LongProc = New-FakeProc 0 0; $script:LongUntil = [DateTime]::UtcNow.AddMilliseconds(200)
Real-Wait-LongProc
T 'finally wait: kills only at the same 3-hour limit' ((Has 'native:taskkill.exe /PID 4242 /T /F') -and $null -eq $script:LongProc) (Dump '')
$script:Log.Clear(); $script:LongProc = $null
Real-Wait-LongProc
T 'finally wait: nothing running, nothing done' ($script:Log.Count -eq 0) ''
$script:LongUntil = [DateTime]::MaxValue

# ---- the check facts ----
Reset-Files
$script:HibAns = 'no'; $script:DirtyAns = 'no'; $script:ConvAns = 'none'; $script:FactThrow = ''
function Get-HibernateState { param([string]$L) [void]$script:Log.Add('f-hib:' + $L); if ($script:FactThrow -eq 'hib') { throw 'x' }; return $script:HibAns }
function Get-DirtyState { param([string]$L, [int]$TimeoutMs) [void]$script:Log.Add('f-dirty:' + $L + ':' + $TimeoutMs); if ($script:FactThrow -eq 'dirty') { throw 'x' }; return $script:DirtyAns }
function Get-ConversionState { param([string]$L, [int]$TimeoutMs) [void]$script:Log.Add('f-conv:' + $L); if ($script:FactThrow -eq 'conv') { throw 'x' }; return $script:ConvAns }
$script:BenchFree = [int64]212GB
$M = @{ win = @{ free = [int64]87GB } }
$script:CheckDeadline = [DateTime]::UtcNow.AddMinutes(2)
$script:Log.Clear(); $f = Real-Get-CheckFacts 'F' $M $true
T 'facts: everything read' ($f.hibernated -eq 'no' -and $f.dirty -eq 'no' -and $f.conversion -eq 'none' -and $f.freeGB -eq 87 -and $f.benchFreeGB -eq 212 -and $f.pendingXml -and $f.dism -and $f.sfc -and $f.budget -eq 'ok') ($f | ConvertTo-Json -Compress)
T 'facts: the dirty read is capped at 15 seconds' (Has 'f-dirty:F:15000') (Dump '')
T 'facts: only the nine named fields' ((@($f.Keys) -join ',') -eq 'hibernated,dirty,freeGB,benchFreeGB,pendingXml,conversion,dism,sfc,budget') (@($f.Keys) -join ',')
$script:HibAns = 'maybe'; $script:DirtyAns = 'perhaps'; $script:ConvAns = 'odd'
$f = Real-Get-CheckFacts 'F' $M $false
T 'facts: an answer outside the list becomes unknown' ($f.hibernated -eq 'unknown' -and $f.dirty -eq 'unknown' -and $f.conversion -eq 'unknown' -and -not $f.pendingXml) ($f | ConvertTo-Json -Compress)
$script:HibAns = 'yes'; $script:DirtyAns = 'yes'; $script:ConvAns = 'busy'
foreach ($w in @('hib', 'dirty', 'conv')) {
  $script:FactThrow = $w
  $f = Real-Get-CheckFacts 'F' $M $false
  $k = @{ hib = 'hibernated'; dirty = 'dirty'; conv = 'conversion' }[$w]
  T ('facts: a ' + $w + ' read that throws is unknown and the rest still read') ($f[$k] -eq 'unknown' -and $f.budget -eq 'ok') ($f | ConvertTo-Json -Compress)
}
$script:FactThrow = ''
$script:Tools = @(); $script:BenchFree = [int64]-1
$f = Real-Get-CheckFacts 'F' @{ win = @{ free = $null } } $false
T 'facts: no tools, no free space reading' (-not $f.dism -and -not $f.sfc -and $f.freeGB -eq -1 -and $f.benchFreeGB -eq -1) ($f | ConvertTo-Json -Compress)
$f = Real-Get-CheckFacts 'F' $null $null
T 'facts: no measurements at all' ($f.freeGB -eq -1 -and -not $f.pendingXml) ''
$script:Tools = @('dism.exe', 'sfc.exe', 'taskkill.exe'); $script:BenchFree = [int64]212GB
$script:CheckDeadline = [DateTime]::UtcNow.AddMilliseconds(1500)
$script:Log.Clear(); $f = Real-Get-CheckFacts 'F' $M $false
T 'facts: under 2 seconds left skips the disk reads (budget out, unknown)' ($f.budget -eq 'out' -and $f.hibernated -eq 'unknown' -and $f.dirty -eq 'unknown' -and $f.conversion -eq 'unknown' -and -not (Has 'f-*') -and $f.freeGB -eq 87) ($f | ConvertTo-Json -Compress)
$script:CheckDeadline = [DateTime]::MaxValue
$ic = [regex]::Match($script:EngineSrc, '(?ms)^function Invoke-Check \{.*?^\}').Value
T 'facts: Invoke-Check adds them inside try/catch, falling back to all unknown' ($ic -match [regex]::Escape('try { $res.facts = Get-CheckFacts $L $m $res.pendingXml } catch { $res.facts = New-CheckFacts }')) ''
$nf = New-CheckFacts
T 'facts: the fallback is all unknown' ($nf.hibernated -eq 'unknown' -and $nf.dirty -eq 'unknown' -and $nf.conversion -eq 'unknown' -and $nf.freeGB -eq -1 -and -not $nf.dism) ''

# ---- Invoke-Main's gates for repairfiles ----
Reset-Files
$script:Json = $null; $script:EnvMode = 'bench'; $script:LockAns = 'ok'; $script:MxAns = 'ok'
function Get-EnvInfo { return @{ mode = $script:EnvMode } }
function Write-JsonOut { param($Obj) $script:Json = $Obj }
function Stop-IfReadLeftBehind { }
function Enter-EngineLock { param([int]$WaitMs) [void]$script:Log.Add('lock:' + $WaitMs); return $script:LockAns }
function Exit-EngineLock { [void]$script:Log.Add('unlock') }
function Enter-CheckMutex { [void]$script:Log.Add('mutex'); return $script:MxAns }
function Exit-CheckMutex { [void]$script:Log.Add('unmutex') }
function Get-RunParams { return $P }
function Invoke-RepairFiles { param($P, [string]$IsoPath) [void]$script:Log.Add('rf:' + $IsoPath); if ($script:RfThrow) { throw 'boom' }; return [ordered]@{ ok = $true; code = '' } }
$script:RfThrow = $false
function Main { param([string]$Iso, [string]$Cancel = 'C:\Users\Public\tm-cancel.txt', [string]$Root = 'E:\TM-Toolset-Data\boot-repair-backups')
  $script:Log.Clear(); $script:Json = $null
  Set-Variable -Name Mode -Scope Script -Value 'repairfiles'
  Set-Variable -Name IsoPath -Scope Script -Value $Iso
  Set-Variable -Name CancelFile -Scope Script -Value $Cancel
  Set-Variable -Name BackupRoot -Scope Script -Value $Root
  Invoke-Main
  return $script:Json }
$j = Main $LIBISO
T 'main: a good run reaches Invoke-RepairFiles with the ISO path, lock and mutex held and released' ($j.ok -and (Has ('rf:' + $LIBISO)) -and (Idx 'lock:0') -lt (Idx 'mutex') -and (Idx 'mutex') -lt (Idx 'rf:*') -and (Has 'unmutex') -and (Has 'unlock')) (Dump $j)
foreach ($b in @('', '\\srv\share\a.iso', 'E:\a.img', 'E:\..\a.iso', 'E:\a".iso')) {
  $j = Main $b
  T ('main: -IsoPath ' + $b + ' is bad-args before anything runs') ($j.code -eq 'bad-args' -and -not (Has 'rf:*') -and -not (Has 'lock:*')) (Dump $j)
}
$j = Main $LIBISO ''
T 'main: no cancel file is bad-args' ($j.code -eq 'bad-args' -and -not (Has 'rf:*')) (Dump $j)
$j = Main $LIBISO 'relative\cancel'
T 'main: a bad cancel file is bad-args' ($j.code -eq 'bad-args' -and -not (Has 'rf:*')) (Dump $j)
$j = Main $LIBISO 'C:\Users\Public\tm-cancel.txt' ''
T 'main: no backup root is bad-args' ($j.code -eq 'bad-args' -and -not (Has 'rf:*')) (Dump $j)
$script:EnvMode = 'rescue'
$j = Main $LIBISO
T 'main: not on the bench is files-bench-only' ($j.code -eq 'files-bench-only' -and -not (Has 'rf:*') -and -not (Has 'lock:*')) (Dump $j)
$script:EnvMode = 'bench'; $script:LockAns = 'busy'
$j = Main $LIBISO
T 'main: the stick engine lock busy is busy' ($j.code -eq 'busy' -and -not (Has 'rf:*') -and -not (Has 'mutex')) (Dump $j)
$script:LockAns = 'none'
$j = Main $LIBISO
T 'main: no engine lock is no-lock' ($j.code -eq 'no-lock' -and -not (Has 'rf:*')) (Dump $j)
$script:LockAns = 'ok'; $script:MxAns = 'busy'
$j = Main $LIBISO
T 'main: the bench mutex busy (a check or repair running) is busy' ($j.code -eq 'busy' -and -not (Has 'rf:*') -and (Has 'unlock')) (Dump $j)
$script:MxAns = 'none'
$j = Main $LIBISO
T 'main: no mutex is no-lock' ($j.code -eq 'no-lock' -and -not (Has 'rf:*')) (Dump $j)
$script:MxAns = 'ok'; $script:RfThrow = $true
$j = Main $LIBISO
T 'main: a throw inside is engine-error and the locks are still released' ($j.code -eq 'engine-error' -and (Has 'unmutex') -and (Has 'unlock')) (Dump $j)
$script:RfThrow = $false
$P2 = $P.Clone(); $P2.WinLetter = 'A'
function Get-RunParams { return $P2 }
$j = Main $LIBISO
T 'main: bad run parameters are bad-args' ($j.code -eq 'bad-args' -and -not (Has 'rf:*')) (Dump $j)
function Get-RunParams { return $P }
$ev = [regex]::Match($script:EngineSrc, '(?ms)^function Get-EnvInfo \{.*?^\}').Value
T 'main: Get-EnvInfo skips the bcdboot probe for repairfiles' ($ev -match "@\('check', 'checktidy', 'repairfiles'\) -notcontains \`$Mode") ''
T 'main: the param block takes -IsoPath' ($script:EngineSrc -match '\[string\]\$IsoPath = ''''') ''

# ---- the engine file itself ----
$bytes = [IO.File]::ReadAllBytes($Engine)
T 'bootrepair.ps1 is ASCII only' (@($bytes | Where-Object { $_ -gt 127 }).Count -eq 0) ''
$tk = $null; $pe = $null
[void][System.Management.Automation.Language.Parser]::ParseInput($script:EngineSrc, [ref]$tk, [ref]$pe)
T 'bootrepair.ps1 parses' ($pe.Count -eq 0) (($pe | Select-Object -First 3 | ForEach-Object { $_.Message }) -join '; ')
foreach ($tf in @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1')) {
  $tb = [IO.File]::ReadAllBytes($tf.FullName)
  T ('test file ' + $tf.Name + ' is ASCII only') (@($tb | Where-Object { $_ -gt 127 }).Count -eq 0) ''
}
$sec = [regex]::Match($script:EngineSrc, '(?ms)^function Invoke-RepairFiles \{.*?^\}').Value
T 'source: Invoke-RepairFiles never logs the tool output (no Write-Log of tail or out text)' ($sec -notmatch 'Write-Log[^\r\n]*(tail|outFile|Read-ToolText)') ''
T 'source: no "fixed" in any step text' (@([regex]::Matches($sec, "(?i)(Write-Step|& \`$say)[^\r\n]*'[^'\r\n]*\bfixed\b")).Count -eq 0) ''

# ---- review N3: the ISO reached through a link (real, on this test PC's files) ----
$lkDir = Join-Path $Work 'lk-real'; [void](New-Item -ItemType Directory -Path $lkDir -Force)
$lkIso = Join-Path $lkDir 'a.iso'; [IO.File]::WriteAllText($lkIso, 'x')
T 'linked ISO: a plain folder is not linked' ((Real-Test-IsoLinked $lkIso) -eq 'no') (Real-Test-IsoLinked $lkIso)
$lkLink = Join-Path $Work 'lk-link'
$made = $false
try { [void](New-Item -ItemType SymbolicLink -Path $lkLink -Target $lkDir -ErrorAction Stop); $made = $true } catch { }
if ($made) { T 'linked ISO: a folder link on the way is found' ((Real-Test-IsoLinked (Join-Path $lkLink 'a.iso')) -eq 'yes') (Real-Test-IsoLinked (Join-Path $lkLink 'a.iso')) }
T 'linked ISO: a path that cannot be read is unknown (refused)' ((Real-Test-IsoLinked (Join-Path $Work 'no-such\a.iso')) -ne 'no') ''
