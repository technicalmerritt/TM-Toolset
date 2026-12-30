# Low-spec PC: the driver of the standing sweep tests (sweep-*.test.js, through
# sweep-lib.js). It runs the REAL functions of lowspec.ps1 against the made-up
# Windows of fake-windows.ps1, with that Windows made to misbehave case by case,
# and writes one line of JSON per case holding three things:
#   what the script answered          (a, steps, backs[].a)
#   what the made-up PC truly held    (t0, t1, backs[].t: System Restore, the
#                                      one-a-day setting, settings, keys, records)
#   what Windows said and was asked   (ev: every answer about System Restore, the
#                                      restore points and the one-a-day setting,
#                                      and every switch asked for, in order)
# sweep-lib.js then hands the script's answers to the real message code in
# src/main/lowspec/index.js and holds every sentence to said-table.js.
# Windows PowerShell 5.1 syntax. ASCII only. A test file: never shipped.
#
#   -Kind sr    System Restore: how it was, what the switches do, what Windows
#               says afterwards, the restore points, the one-a-day setting
#   -Kind lost  the same with the undo record lost part way (drive full, folder gone)
#   -Kind two   a second Apply on top of a first, with the record lost, the
#               folder gone, or the folder removed between the two
#   -Kind rec   one Apply's undo record in every state a record can be in on the
#               PC (there and whole, held open, damaged, removed, its folder
#               removed or not administrators-only or not listable, only a spare
#               copy left, crowded out by others, already put back): what the
#               script reads of it, a second Apply made in that state, and what
#               becomes of it when the state has passed
#   -Kind seq   whole runs, step by step: an Apply, a put back with the person
#               signed out, the undo folder removed, damaged or made somebody
#               else's, a second Apply, restarts, Refresh, and put back again;
#               a put back that left a row followed by a second Apply or a new
#               before reading; System Restore switched off, or our restore
#               point deleted, by somebody else; and (round six) an Apply
#               or a put back whose answer never reaches TM Toolset: the
#               script is stopped before any setting, part way, after the
#               settings but before the record is saved for the last time,
#               or it finishes and the answer is lost; or TM Toolset itself
#               is closed while the script runs.
#               After EVERY step: what the script answered, what Windows said,
#               and the PC's true state at that moment (settings, System
#               Restore, our restore points, each record's own file)
param([string]$Script, [string]$Fake, [string]$OutFile, [string]$Kind = 'sr', [int]$Part = 0, [int]$Parts = 1, [string]$Only = '')
$ErrorActionPreference = 'Stop'
. $Script -LoadOnly
. $Fake

# ---- this case's faults, and the note of everything Windows said -----------------
#   sayBefore  real | null            what Windows says of System Restore before anything is asked of it
#   sayAfter   real | null | nullAfterOff | nullOnce   and afterwards (nullOnce: only the first time)
#   swOn/swOff ok | throw (refused) | throwtake (an error, but it took) | silent (no error, nothing done)
#   ptsAfter   ok | other (a point that is not ours appears) | fail (Windows will not list them)
#   rp         ok | fail
#   freqBack   ok | ignore (no error, nothing done) | throw | noread (it cannot be read once written)
$global:P = @{}
$global:Ev = New-Object System.Collections.ArrayList
$global:Steps = New-Object System.Collections.ArrayList
$global:Touched = $false; $global:OffAsked = $false; $global:OtherAdded = $false; $global:SaidOnce = $false; $global:FreqWrites = 0
function Step($o) {
  $s = [ordered]@{ c = [string]$o.c }
  foreach ($k in @('id', 'r', 'w', 'e')) { if ($o.Contains($k)) { $s[$k] = [string]$o[$k] } }
  # "Undo record started, before anything is changed": the truth of it at this
  # very moment. saves: how many times the record has been saved so far.
  # pure: nothing has been written to the made-up Windows yet (no value set or
  # deleted, no key deleted, no System Restore switch, no restore point).
  if ($s.c -ceq 'record') {
    $s.saves = [int]$global:FakeSaveN
    $s.pure = [bool](@($global:FakeLog | Where-Object { $_ -like 'set *' -or $_ -like 'del *' -or $_ -like 'delkey *' -or $_ -like 'sr *' -or $_ -ceq 'rp' }).Count -eq 0)
  }
  [void]$global:Steps.Add($s)
}
# ---- the script is stopped part way (the whole-run sweep) ------------------------
# A process that is stopped writes nothing more. Here the script cannot be
# stopped from outside, so the made-up Windows is frozen instead: from the
# moment the rule says "stopped", every write (a value, a key, the undo record,
# System Restore, a restore point) does nothing and throws. Whatever the script
# goes on to try, the PC stays exactly as it was at that moment; its answer is
# thrown away, and what it "said" after that moment is dropped (DeadSteps, DeadEv).
#   row<n>   stopped at the write of a setting's value, once n have been written
#   save<n>  stopped at a save of the undo record, once n values have been written
$global:Dead = $false; $global:DieRule = ''; $global:RowW = 0; $global:DeadSteps = -1; $global:DeadEv = -1
function Die-Tick([string]$What) {
  if ($global:Dead) { throw 'stopped' }
  $r = [string]$global:DieRule
  if ($r -eq '') { return }
  $die = $false
  if ($What -ceq 'row' -and $r -match '^row(\d+)$') { if ($global:RowW -ge [int]$Matches[1]) { $die = $true } }
  if ($What -ceq 'save' -and $r -match '^save(\d+)$') { if ($global:RowW -ge [int]$Matches[1]) { $die = $true } }
  if ($die) { $global:Dead = $true; $global:DeadSteps = $global:Steps.Count; $global:DeadEv = $global:Ev.Count; throw 'stopped' }
  if ($What -ceq 'row') { $global:RowW++ }
}
function Die-Reset { $global:Dead = $false; $global:DieRule = ''; $global:RowW = 0; $global:DeadSteps = -1; $global:DeadEv = -1 }
# What the script said up to the moment it was stopped (all of it, if it was not).
function Die-Cut {
  if ($global:DeadSteps -ge 0) { while ($global:Steps.Count -gt $global:DeadSteps) { $global:Steps.RemoveAt($global:Steps.Count - 1) } }
  if ($global:DeadEv -ge 0) { while ($global:Ev.Count -gt $global:DeadEv) { $global:Ev.RemoveAt($global:Ev.Count - 1) } }
}
$script:SweepSave = ${function:Save-LsRecord}
function Save-LsRecord($Rec) { Die-Tick 'save'; & $script:SweepSave $Rec }
$script:SweepRemove = ${function:Remove-LsRecord}
function Remove-LsRecord($Rec) { Die-Tick 'other'; & $script:SweepRemove $Rec }
$script:SweepDelKey = ${function:Reg-DelKeyIfEmpty}
function Reg-DelKeyIfEmpty([string]$Root, [string]$Sub) { Die-Tick 'other'; & $script:SweepDelKey $Root $Sub }
function Get-LsSystemRestoreOn {
  $m = $global:P.sayAfter
  if (-not $global:Touched) { $m = $global:P.sayBefore }
  $v = $global:FakeSrOn
  if ($m -eq 'null') { $v = $null }
  if ($m -eq 'nullAfterOff' -and $global:OffAsked) { $v = $null }
  if ($m -eq 'nullOnce' -and -not $global:SaidOnce) { $global:SaidOnce = $true; $v = $null }
  if ($null -eq $v) { [void]$global:Ev.Add('say:null') } elseif ($v) { [void]$global:Ev.Add('say:on') } else { [void]$global:Ev.Add('say:off') }
  return $v
}
function Set-LsSystemRestore([bool]$On) {
  Die-Tick 'other'
  [void]$global:FakeLog.Add('sr ' + $On)
  $global:Touched = $true
  $m = $global:P.swOff
  if ($On) { $m = $global:P.swOn; [void]$global:Ev.Add('sw:on') } else { $global:OffAsked = $true; [void]$global:Ev.Add('sw:off') }
  if ($m -eq 'silent') { return }
  if ($m -eq 'throw') { throw 'System Restore could not be changed.' }
  $global:FakeSrOn = $On
  if (-not $On) { $global:FakePoints.mine = 0; $global:FakePoints.other = 0 }
  if ($m -eq 'throwtake') { throw 'System Restore reported an error.' }
}
function Get-LsRestorePoints {
  if ($global:Touched -and $global:P.ptsAfter -eq 'fail') { [void]$global:Ev.Add('pts:fail'); return @{ ok = $false; mine = 0; other = 0 } }
  if ($global:Touched -and $global:P.ptsAfter -eq 'other' -and $global:FakeSrOn -and -not $global:OtherAdded) { $global:FakePoints.other = [int]$global:FakePoints.other + 1; $global:OtherAdded = $true }
  [void]$global:Ev.Add('pts:' + [int]$global:FakePoints.mine + ':' + [int]$global:FakePoints.other)
  return @{ ok = [bool]$global:FakePoints.ok; mine = [int]$global:FakePoints.mine; other = [int]$global:FakePoints.other }
}
function New-LsRestorePoint {
  Die-Tick 'other'
  [void]$global:FakeLog.Add('rp'); $global:Touched = $true
  if ($global:P.rp -eq 'fail' -or -not $global:FakeSrOn) { [void]$global:Ev.Add('rp:fail'); throw 'no restore point' }
  $global:FakePoints.mine = [int]$global:FakePoints.mine + 1
  [void]$global:Ev.Add('rp:ok')
}
$script:FakeRegGet = ${function:Reg-Get}
$script:FakeRegSet = ${function:Reg-Set}
$script:FakeRegDel = ${function:Reg-Del}
$FreqValueName = 'SystemRestorePointCreationFrequency'
function Reg-Get([string]$Root, [string]$Sub, [string]$Name) {
  if ($Name -eq $FreqValueName) {
    if ($global:FreqWrites -gt 0 -and $global:P.freqBack -eq 'noread') { [void]$global:Ev.Add('fq:unread'); throw 'Access is denied.' }
    $v = & $script:FakeRegGet $Root $Sub $Name
    [void]$global:Ev.Add('fq:' + [string]$v.t + ':' + [string]$v.d)
    return $v
  }
  return (& $script:FakeRegGet $Root $Sub $Name)
}
function Reg-Set([string]$Root, [string]$Sub, [string]$Name, $Val) {
  if ($Name -eq $FreqValueName) { Die-Tick 'other' } else { Die-Tick 'row' }
  if ($Name -eq $FreqValueName) {
    $global:FreqWrites++
    if ($global:FreqWrites -gt 1 -and $global:P.freqBack -eq 'ignore') { return }
    if ($global:FreqWrites -gt 1 -and $global:P.freqBack -eq 'throw') { throw 'Access is denied.' }
  }
  & $script:FakeRegSet $Root $Sub $Name $Val
}
function Reg-Del([string]$Root, [string]$Sub, [string]$Name) {
  if ($Name -eq $FreqValueName) { Die-Tick 'other' } else { Die-Tick 'row' }
  if ($Name -eq $FreqValueName) {
    $global:FreqWrites++
    if ($global:P.freqBack -eq 'ignore') { return }
    if ($global:P.freqBack -eq 'throw') { throw 'Access is denied.' }
  }
  & $script:FakeRegDel $Root $Sub $Name
}

$sid = $global:Sid
$FK = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'
$EK = 'SOFTWARE\Policies\Microsoft\Edge'
$edgeKey = 'hklm|' + $EK.ToLowerInvariant()
$Behave = @{ sayBefore = 'real'; sayAfter = 'real'; swOn = 'ok'; swOff = 'ok'; ptsAfter = 'ok'; rp = 'ok'; freqBack = 'ok' }
# Every value there is (but the one-a-day setting, which is told apart), one per line.
function Snap {
  $lines = @()
  foreach ($k in @($global:FakeReg.Keys | Sort-Object)) {
    foreach ($n in @($global:FakeReg[$k].Keys | Sort-Object)) { $e = $global:FakeReg[$k][$n]; if ($e.name -eq $FreqValueName) { continue }; $lines += ($k + ' :: ' + $e.name + ' = ' + $e.val.t + ':' + [string]$e.val.d) }
  }
  return ($lines -join [string][char]10)
}
function FreqText { $v = & $script:FakeRegGet 'HKLM' $FK $FreqValueName; return ([string]$v.t + ':' + [string]$v.d) }
function Open-Ids { return @(Get-LsRecords | Where-Object { $_.state -ceq 'open' } | Sort-Object { $_.at }, { $_.id } -Descending | ForEach-Object { $_.id }) }
function PutBack($id) { $r = Read-LsRecord $id; if ($r.error) { return @{ ok = $false; error = 'record'; why = $r.error } }; return (Invoke-LsPutBack $r.record @{ now = [datetime]::UtcNow }) }
function Ctx($sec) { return @{ sid = $sid; managed = $false; build = 26100; now = ([datetime]::UtcNow).AddSeconds($sec) } }
function Plan($rows, $rp) { return @{ sid = $sid; app = '0.97.0'; restorePoint = [bool]$rp; reading = $null; rows = @($rows) } }
# How the made-up PC truly is now.
function Truth($snap0, $keys0) {
  $open = @(Open-Ids)
  $now = Snap
  $t = [ordered]@{ sr = [bool]$global:FakeSrOn; freq = (FreqText); other = [int]$global:FakePoints.other; mine = [int]$global:FakePoints.mine; reg = ($now -ceq $snap0); keys = ((Fake-KeyList) -ceq $keys0); snap = $now; open = $open; rec = $null }
  if ($open.Count -gt 0) {
    $rr = Read-LsRecord $open[0]
    if ($null -ne $rr.record) { $t.rec = [ordered]@{ rows = @($rr.record.rows).Count; restore = $rr.record.restore } }
  }
  return $t
}
function Take-Ev { $e = @($global:Ev); $global:Ev.Clear(); return ,$e }
function Take-Steps { $e = @($global:Steps); $global:Steps.Clear(); return ,$e }
# Put back whatever is offered: once with Windows still misbehaving as it did
# for the Apply (if $Faulty), then with Windows behaving, three more times at most.
function Run-Backs($snap0, $keys0, [bool]$Faulty) {
  $out = @()
  if ($Faulty) {
    $ids = @(Open-Ids)
    if ($ids.Count -gt 0) {
      $pb = PutBack $ids[0]
      $out += [ordered]@{ faults = $true; a = $pb; ev = (Take-Ev); t = (Truth $snap0 $keys0) }
    }
  }
  $global:P = $Behave.Clone(); $global:FakeRefuse = @{}; $global:FakeAllow = @{}; $global:OffAsked = $false; $global:SaidOnce = $true
  for ($try = 0; $try -lt 3; $try++) {
    $ids = @(Open-Ids)
    if ($ids.Count -eq 0) { break }
    $pb = PutBack $ids[0]
    $out += [ordered]@{ faults = $false; a = $pb; ev = (Take-Ev); t = (Truth $snap0 $keys0) }
  }
  return ,$out
}
function New-Pc {
  Fake-Reset; $global:FakeLog.Clear(); $global:FakeRefuse = @{}; $global:FakeAllow = @{}; $global:Steps.Clear(); $global:Ev.Clear()
  $global:FakeSaveN = 0; $global:FakeSaveFailsFrom = 0; $global:FakeFolderGoesAt = 0
  $global:FreqWrites = 0; $global:Touched = $false; $global:OffAsked = $false; $global:OtherAdded = $false; $global:SaidOnce = $false
  $global:P = $Behave.Clone()
  $global:FakeSrOn = $true; $global:FakePoints = @{ ok = $true; mine = 0; other = 3 }
}

$edge = @{ kind = 'fixed'; id = 'edge-bg' }
$chrome = @{ kind = 'fixed'; id = 'chrome-bg' }
$widgets = @{ kind = 'fixed'; id = 'widgets' }
$effects = @{ kind = 'fixed'; id = 'effects' }
$baseDir = $global:FakeDir
$n = 0
$sw = [System.IO.StreamWriter]::new($OutFile, $false)
function Skip-Case([string]$key) {
  if (($script:n % $Parts) -ne $Part) { return $true }
  if ($Only -ne '' -and $key -ne $Only) { return $true }
  return $false
}

if ($Kind -eq 'sr' -or $Kind -eq 'lost') {
  $inits = @('on', 'off', 'offpts', 'nosay-on', 'nosay-off')
  $freqs = @(@('none','ok'), @('none','ignore'), @('d24','ok'), @('d24','ignore'), @('d24','throw'), @('d24','noread'), @('sz','ok'), @('d0','ok'))
  $rps = @('ok', 'fail'); $rowss = @('ok', 'refused'); $loses = @('')
  $allOn = @('ok', 'throw', 'throwtake', 'silent'); $allOff = @('ok', 'throw', 'throwtake', 'silent')
  if ($Kind -eq 'lost') {
    # The record is lost at the nth save: the drive fills (full), or the folder goes (gone).
    $freqs = @(@('none','ok'), @('d24','ignore'), @('d24','noread'))
    $rps = @('ok'); $rowss = @('ok')
    $allOn = @('ok', 'silent'); $allOff = @('ok', 'silent')
    $loses = @('full2', 'full3', 'full4', 'full5', 'full6', 'full7', 'gone2', 'gone3', 'gone4', 'gone5', 'gone6', 'gone7')
  }
  foreach ($init in $inits) {
    $swOns = $allOn; if ($init -eq 'on') { $swOns = @('ok') }
    $swOffs = @('ok'); $ptss = @('ok'); $says = @('real', 'null', 'nullOnce')
    if ($init -eq 'off') { $swOffs = $allOff; $ptss = @('ok', 'other', 'fail'); $says = @('real', 'null', 'nullAfterOff', 'nullOnce') }
    foreach ($swOn in $swOns) { foreach ($swOff in $swOffs) { foreach ($say in $says) { foreach ($pts in $ptss) { foreach ($rp in $rps) { foreach ($fq in $freqs) { foreach ($rows in $rowss) { foreach ($lose in $loses) {
      $n++
      $key = "$init/$swOn/$swOff/$say/$pts/$rp/$($fq[0])/$($fq[1])/$rows"
      if ($lose -ne '') { $key = $key + '/' + $lose }
      if (Skip-Case $key) { continue }
      # ---- a fresh PC
      New-Pc
      $global:FakeDir = Join-Path $baseDir ('c' + $n)
      Fake-MakeKey 'HKU' $sid
      if ($init -eq 'off' -or $init -eq 'nosay-off') { $global:FakeSrOn = $false; $global:FakePoints = @{ ok = $true; mine = 0; other = 0 } }
      if ($init -eq 'offpts') { $global:FakeSrOn = $false; $global:FakePoints = @{ ok = $true; mine = 0; other = 2 } }
      if ($fq[0] -eq 'd24') { Fake-Put 'HKLM' $FK $FreqValueName @{ t = 'dword'; d = 24 } }
      if ($fq[0] -eq 'd0') { Fake-Put 'HKLM' $FK $FreqValueName @{ t = 'dword'; d = 0 } }
      if ($fq[0] -eq 'sz') { Fake-Put 'HKLM' $FK $FreqValueName @{ t = 'sz'; d = 'x' } }
      $global:P = @{ sayBefore = 'real'; sayAfter = $say; swOn = $swOn; swOff = $swOff; ptsAfter = $pts; rp = $rp; freqBack = $fq[1] }
      if ($init -like 'nosay-*') { $global:P.sayBefore = 'null' }
      if ($rows -eq 'refused') { $global:FakeRefuse[($edgeKey + '|startupboostenabled')] = 'ignore'; $global:FakeRefuse[($edgeKey + '|backgroundmodeenabled')] = 'ignore' }
      $plan = Plan @($edge) $true
      if ($lose -ne '') {
        $plan = Plan @($edge, $widgets) $true
        $at = [int]$lose.Substring(4)
        if ($lose -like 'full*') { $global:FakeSaveFailsFrom = $at } else { $global:FakeFolderGoesAt = $at }
      }
      $snap0 = Snap; $keys0 = Fake-KeyList
      $o = [ordered]@{ kind = $Kind; key = $key; ids = @($plan.rows | ForEach-Object { $_.id }); t0 = [ordered]@{ sr = [bool]$global:FakeSrOn; freq = (FreqText); other = [int]$global:FakePoints.other; snap = $snap0 } }
      $a = $null; $threw = ''
      try { $a = Invoke-LsApply $plan (Ctx 0) } catch { $threw = [string]$_ }
      $global:FakeSaveFailsFrom = 0; $global:FakeFolderGoesAt = 0
      $o.threw = $threw
      $o.a = $a
      $o.steps = (Take-Steps)
      $o.ev = (Take-Ev)
      $o.t1 = (Truth $snap0 $keys0)
      $o.backs = (Run-Backs $snap0 $keys0 $true)
      $sw.WriteLine((ConvertTo-Json -InputObject $o -Depth 9 -Compress))
      if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force }
    } } } } } } } }
  }
}

if ($Kind -eq 'two') {
  function Make-Pc {
    Fake-MakeKey 'HKU' $sid
    Fake-MakeKey 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced')
    Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
    Fake-Put 'HKU' ($sid + '\Control Panel\Desktop\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
    Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
  }
  # Somebody changes a setting by hand between the two Applies.
  function Hand($h) {
    if ($h -eq 'h1' -or $h -eq 'h1e') { $global:FakeReg[$edgeKey].Remove('backgroundmodeenabled') }
    if ($h -eq 'h2' -or $h -eq 'h2e') { Fake-Put 'HKLM' $EK 'BackgroundModeEnabled' @{ t = 'dword'; d = 1 } }
    if ($h -eq 'h1e' -or $h -eq 'h2e') {
      Fake-Put 'HKU' ($sid + '\Control Panel\Desktop\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
      Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
    }
  }
  foreach ($h in @('h1', 'h2', 'h1e', 'h2e')) {
    # What the PC must end as: the first Apply, the by-hand change, then the first record put back.
    New-Pc
    $global:FakeDir = Join-Path $baseDir ('ctl-' + $h)
    $global:FakePoints = @{ ok = $true; mine = 0; other = 2 }
    Make-Pc
    $a = Invoke-LsApply (Plan @($edge, $effects, $chrome) $false) (Ctx -100)
    Hand $h
    [void](PutBack $a.record)
    $E = Snap; $KeysEnd = Fake-KeyList
    foreach ($rp in @($false, $true)) { foreach ($mode in @('full', 'gone+full', 'gone', 'removed')) { foreach ($stuck in @($false, $true)) {
      if ($stuck -and $h -notlike 'h2*') { continue }
      $last = 9; if ($mode -eq 'removed') { $last = 1 }
      for ($at = 1; $at -le $last; $at++) {
        $n++
        $key = "$h/$rp/$mode/$stuck/$at"
        if (Skip-Case $key) { continue }
        New-Pc
        $global:FakeDir = Join-Path $baseDir ('c' + $n)
        $global:FakePoints = @{ ok = $true; mine = 0; other = 2 }
        Make-Pc
        $v0 = Snap; $keys0 = Fake-KeyList
        $a = Invoke-LsApply (Plan @($edge, $effects, $chrome) $false) (Ctx -100)
        Hand $h
        $v1 = Snap; $keys1 = Fake-KeyList
        $global:FakeSaveN = 0
        if ($mode -like '*full') { $global:FakeSaveFailsFrom = $at }
        if ($mode -like 'gone*') { $global:FakeFolderGoesAt = $at }
        # The folder is removed between the two Applies; the second then goes through.
        if ($mode -eq 'removed') { if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force } }
        # Windows takes this Apply's write of Edge's value, then refuses to take it back.
        if ($stuck) { $global:FakeAllow[$edgeKey + '|backgroundmodeenabled'] = 1 }
        $global:FakeLog.Clear(); $global:Steps.Clear(); $global:Ev.Clear()
        $b = $null; $threw = ''
        try { $b = Invoke-LsApply (Plan @($edge, $effects, $widgets) $rp) (Ctx 0) } catch { $threw = [string]$_ }
        $global:FakeSaveFailsFrom = 0; $global:FakeFolderGoesAt = 0
        $v2 = Snap
        $open2 = @(Open-Ids)
        $o = [ordered]@{ kind = 'two'; key = $key; h = $h; rp = $rp; mode = $mode; at = $at; stuck = $stuck; threw = $threw
          ids = @('edge-bg', 'effects', 'widgets'); first = [ordered]@{ done = @($a.rows | Where-Object { $_.result -ceq 'done' }).Count; record = [bool]$a.record }
          a = $b; steps = (Take-Steps); ev = (Take-Ev)
          t0 = [ordered]@{ sr = $true; freq = 'none:'; other = 2 }
          t1 = (Truth $v1 $keys1)
          v0 = $v0; v1 = $v1; v2 = $v2; vEnd = $E
          aThere = [bool]($open2 -contains $a.record); bOpen = [bool]($null -ne $b -and $null -ne $b.record -and ($open2 -contains $b.record)); open2 = $open2.Count
          wroteBoost = [bool](@($global:FakeLog | Where-Object { $_ -like '*StartupBoostEnabled*' }).Count)
          wroteTransp = [bool](@($global:FakeLog | Where-Object { $_ -like '*EnableTransparency*' }).Count) }
        # Windows behaves again. Put back whatever is offered, newest first, until nothing is.
        $global:FakeAllow = @{}; $global:FakeRefuse = @{}
        $o.pb = @()
        for ($try = 0; $try -lt 6; $try++) {
          $ids = @(Open-Ids)
          if ($ids.Count -eq 0) { break }
          $pb = PutBack $ids[0]
          $who = 'B'; if ($ids[0] -ceq $a.record) { $who = 'A' }
          $o.pb += [ordered]@{ who = $who; a = $pb; ev = (Take-Ev); snap = (Snap) }
        }
        $o.endOk = ((Snap) -ceq $E); $o.keysOk = ((Fake-KeyList) -ceq $KeysEnd); $o.openEnd = @(Open-Ids).Count
        $sw.WriteLine((ConvertTo-Json -InputObject $o -Depth 9 -Compress))
        if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force }
      }
    } } }
  }
}
if ($Kind -eq 'rec' -or $Kind -eq 'seq') {
  # Who owns the folders matters here: the real folder-making code, not the short stand-in.
  function New-LsFolder { & $script:RealNewFolder }
  # ---- every question about the folder and its files is written down (ev) --------
  #   there:<parent|folder|file|spare>:<name>:<yes|no|null>   "is it there?", and what Windows said
  #   safe:<yes|no>                                          both folders confirmed administrators-only?
  #   ls:ok:<names> | ls:fail                                the folder's record files, listed (or not)
  #   open:<name>:<ok|why>                                   one record file opened and read
  # (Run against an older lowspec.ps1, which has no Get-LsRecordStore, the list is
  # what that script handed over: the records that read, and nothing else.)
  $global:RecNoSay = ''; $global:RecNoList = $false
  $hasStore = [bool](Get-Command Get-LsRecordStore -ErrorAction SilentlyContinue)
  $script:RealThere = ${function:Test-LsThere}
  function Test-LsThere([string]$Path) {
    $dir = Get-LsFolder
    $which = 'file'
    if ($Path -ceq $dir) { $which = 'folder' } elseif ($Path -ceq (Split-Path -Parent $dir)) { $which = 'parent' } elseif ($Path -like '*.new' -or $Path -like '*.old') { $which = 'spare' }
    $v = $null
    if ($global:RecNoSay -cne $which) { $v = & $script:RealThere $Path }
    $word = 'null'
    if ($null -ne $v) { if ($v) { $word = 'yes' } else { $word = 'no' } }
    [void]$global:Ev.Add('there:' + $which + ':' + (Split-Path -Leaf $Path) + ':' + $word)
    return $v
  }
  $script:RealSafe = ${function:Test-LsFolderSafe}
  function Test-LsFolderSafe {
    $v = & $script:RealSafe
    if ($v) { [void]$global:Ev.Add('safe:yes') } else { [void]$global:Ev.Add('safe:no') }
    return $v
  }
  $script:RealFiles = ${function:Get-LsRecordFiles}
  function Get-LsRecordFiles([switch]$Sure) {
    if ($global:RecNoList) {
      if ($Sure) { [void]$global:Ev.Add('ls:fail'); throw 'Access is denied.' }
      return @()
    }
    $f = @(& $script:RealFiles -Sure:$Sure)
    if ($Sure) { [void]$global:Ev.Add('ls:ok:' + (@($f | ForEach-Object { $_.Name }) -join ',')) }
    return $f
  }
  $script:RealReadFile = ${function:Read-LsRecordFile}
  function Read-LsRecordFile([string]$File, [string]$Id) {
    $r = & $script:RealReadFile $File $Id
    $w = 'ok'
    if ($r.error) { $w = [string]$r.error }
    [void]$global:Ev.Add('open:' + (Split-Path -Leaf $File) + ':' + $w)
    return $r
  }
  # What the script's "list" hands main about the records (as Get-LsList writes it).
  function Store-Out {
    if (-not $hasStore) { return [ordered]@{ records = @(Get-LsRecords | ForEach-Object { [ordered]@{ id = [string]$_.id; at = $_.at; state = [string]$_.state; rows = [int]$_.rows } }); store = $null } }
    $st = Get-LsRecordStore
    return [ordered]@{ records = @($st.records | ForEach-Object { [ordered]@{ id = [string]$_.id; at = $_.at; state = [string]$_.state; rows = [int]$_.rows } }); store = [ordered]@{ folder = [string]$st.folder; unread = @($st.unread | ForEach-Object { [ordered]@{ id = [string]$_.id; why = [string]$_.why } }); more = [bool]$st.more } }
  }
  $userSid = 'S-1-5-21-1-2-3-1001'
  $theirs = @{ owner = $userSid; link = $false; rules = @(@{ sid = $userSid; allow = $true; rights = 2032127 }) }
  # An administrator's own folder that a standard user has been let write to.
  $loose = @{ owner = 'S-1-5-32-544'; link = $false; rules = @(@{ sid = 'S-1-5-32-544'; allow = $true; rights = 2032127 }, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 2032127 }) }
}
if ($Kind -eq 'rec') {
  $states = @('intact', 'held', 'garbage', 'cut', 'edited', 'file-removed', 'folder-removed', 'parent-removed', 'folder-theirs', 'folder-theirs-gone', 'parent-theirs', 'folder-loose', 'file-theirs', 'folder-nolist', 'folder-nosay', 'spare-good', 'spare-bad', 'spare-held', 'many', 'crowd', 'closed')
  foreach ($state in $states) {
    $n++
    $key = $state
    if (Skip-Case $key) { continue }
    New-Pc
    $global:FakeSec = @{}; $global:RecNoSay = ''; $global:RecNoList = $false
    $global:FakeDir = Join-Path (Join-Path $baseDir ('p' + $n)) 'lowspec'
    $global:FakePoints = @{ ok = $true; mine = 0; other = 2 }
    Fake-MakeKey 'HKU' $sid
    Fake-MakeKey 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced')
    Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
    Fake-Put 'HKU' ($sid + '\Control Panel\Desktop\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
    Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
    $v0 = Snap; $keys0 = Fake-KeyList
    # ---- the first Apply: two changes, their record on the PC
    $a = Invoke-LsApply (Plan @($edge, $chrome) $false) (Ctx -100)
    $dir = $global:FakeDir; $parent = Split-Path -Parent $dir
    $file = Join-Path $dir ($a.record + '.json')
    $text0 = [System.IO.File]::ReadAllText($file)
    $closed = $false
    if ($state -eq 'closed') { [void](PutBack $a.record); $closed = $true; $text0 = [System.IO.File]::ReadAllText($file) }
    $v1 = Snap; $keys1 = Fake-KeyList
    # ---- the state
    $hold = $null; $copies = @(); $heldFile = ''
    switch ($state) {
      'held' { $hold = [System.IO.File]::Open($file, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None); $heldFile = $file }
      'garbage' { [System.IO.File]::WriteAllText($file, '{ not a record') }
      'cut' { [System.IO.File]::WriteAllText($file, $text0.Substring(0, [int]($text0.Length / 2))) }
      'edited' { [System.IO.File]::WriteAllText($file, $text0.Replace('"tm-lowspec-undo"', '"tm-lowspec-und0"')) }
      'file-removed' { [System.IO.File]::Delete($file) }
      'folder-removed' { Remove-Item -LiteralPath $dir -Recurse -Force }
      'parent-removed' { Remove-Item -LiteralPath $parent -Recurse -Force }
      'folder-theirs' { $global:FakeSec[$dir] = $theirs }
      'folder-theirs-gone' { [System.IO.File]::Delete($file); $global:FakeSec[$dir] = $theirs }
      'parent-theirs' { $global:FakeSec[$parent] = $theirs }
      'folder-loose' { $global:FakeSec[$dir] = $loose }
      'file-theirs' { $global:FakeSec[$file] = $theirs }
      'folder-nolist' { $global:RecNoList = $true }
      'folder-nosay' { $global:FakeSec[$dir] = $theirs; $global:RecNoSay = 'folder' }
      'spare-good' { [System.IO.File]::Move($file, $file + '.new') }
      'spare-bad' { [System.IO.File]::Delete($file); [System.IO.File]::WriteAllText($file + '.new', $text0.Substring(0, [int]($text0.Length / 2))) }
      'spare-held' { [System.IO.File]::Move($file, $file + '.old'); $heldFile = $file + '.old'; $hold = [System.IO.File]::Open($heldFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None) }
      { $_ -eq 'many' -or $_ -eq 'crowd' } {
        # Newer records than ours, all put back long ago: 60 (ours is past the 50 that are opened), or 210 (ours is not even named).
        $count = 60; if ($state -eq 'crowd') { $count = 210 }
        $back = $text0.Replace('"state":"open"', '"state":"back"')
        for ($i = 0; $i -lt $count; $i++) {
          $id2 = 'ls-20991231-' + ('{0:d6}' -f $i) + '-00cc'
          $f2 = Join-Path $dir ($id2 + '.json')
          [System.IO.File]::WriteAllText($f2, $back.Replace($a.record, $id2))
          $copies += $f2
        }
      }
    }
    # The truth of the record's own file, whatever is said of it.
    function Rec-Truth {
      $t = [ordered]@{ parent = [bool](Test-Path -LiteralPath $parent); folder = [bool](Test-Path -LiteralPath $dir); file = [bool]([System.IO.File]::Exists($file)); spare = [bool]([System.IO.File]::Exists($file + '.new') -or [System.IO.File]::Exists($file + '.old')); same = $false; held = [bool]($null -ne $hold); trusted = [bool]($global:FakeSec.Count -eq 0); closed = $closed }
      # Does a copy of the record hold exactly what was saved? (A held file is not ours to open: it was not touched.)
      foreach ($f in @($file, ($file + '.new'), ($file + '.old'))) {
        if (-not [System.IO.File]::Exists($f)) { continue }
        if ($f -ceq $heldFile -and $null -ne $hold) { $t.same = $true; continue }
        try { if ([System.IO.File]::ReadAllText($f) -ceq $text0) { $t.same = $true } } catch { }
      }
      return $t
    }
    $o = [ordered]@{ kind = 'rec'; key = $key; state = $state; threw = ''; aId = [string]$a.record; ids = @('widgets', 'effects'); v0 = $v0; v1 = $v1
      t0 = [ordered]@{ sr = $true; freq = (FreqText); other = 2; snap = $v1 } }
    $o.truth = (Rec-Truth)
    $global:Ev.Clear()
    # ---- what the list reads, and what a put back (or the check after a restart) would be told
    $o.list = (Store-Out); $o.listEv = (Take-Ev)
    $rd = Read-LsRecord $a.record
    $o.read = [string]$rd.error; $o.readEv = (Take-Ev)
    $o.unchanged = ((Snap) -ceq $v1)
    # ---- a second Apply, made while the first record is in this state
    $global:Steps.Clear(); $global:FakeLog.Clear(); $global:FakeSaveN = 0
    $b = $null
    try { $b = Invoke-LsApply (Plan @($widgets, $effects) $false) (Ctx 0) } catch { $o.threw = [string]$_ }
    $o.a = $b; $o.steps = (Take-Steps); [void](Take-Ev)
    $o.bId = ''
    if ($null -ne $b -and $b.record) { $o.bId = [string]$b.record }
    $o.v2 = Snap; $o.keys2 = ((Fake-KeyList) -ceq $keys1)
    $o.t1 = (Truth $v1 $keys1)
    $o.truth2 = (Rec-Truth)
    $o.list2 = (Store-Out); $o.list2Ev = (Take-Ev)
    $o.bOpen = $false
    if ($o.bId -ne '') { $rb = Read-LsRecord $o.bId; $o.bOpen = [bool]($null -ne $rb.record -and $rb.record.state -ceq 'open') }
    [void](Take-Ev)
    # ---- the state passes: the other program lets go, the folder is put right, the crowd is cleared away
    if ($null -ne $hold) { $hold.Dispose(); $hold = $null }
    $global:FakeSec = @{}; $global:RecNoSay = ''; $global:RecNoList = $false
    foreach ($f2 in $copies) { if ([System.IO.File]::Exists($f2)) { [System.IO.File]::Delete($f2) } }
    [void](Take-Ev)
    $o.truth3 = (Rec-Truth)
    $o.list3 = (Store-Out); $o.list3Ev = (Take-Ev)
    $rd3 = Read-LsRecord $a.record
    $o.read3 = [string]$rd3.error; $o.read3Ev = (Take-Ev)
    # Put back whatever is offered, newest first, until nothing is.
    $o.pb = @()
    for ($try = 0; $try -lt 6; $try++) {
      $ids = @(Open-Ids)
      if ($ids.Count -eq 0) { break }
      $pb = PutBack $ids[0]
      $who = 'B'; if ($ids[0] -ceq $a.record) { $who = 'A' }
      $o.pb += [ordered]@{ who = $who; a = $pb; snap = (Snap) }
      [void](Take-Ev)
    }
    $o.endOk = ((Snap) -ceq $v0); $o.keysOk = ((Fake-KeyList) -ceq $keys0); $o.openEnd = @(Open-Ids).Count
    $sw.WriteLine((ConvertTo-Json -InputObject $o -Depth 9 -Compress))
    if (Test-Path -LiteralPath (Split-Path -Parent $global:FakeDir)) { Remove-Item -LiteralPath (Split-Path -Parent $global:FakeDir) -Recurse -Force }
  }
}
if ($Kind -eq 'seq') {
  $script:IdA = ''; $script:IdB = ''; $script:Saved = @{}; $script:SignedOut = $false
  # The truth of one record's own file at this moment, whatever is said of it.
  function Seq-Rec([string]$Id) {
    if ($Id -eq '') { return $null }
    $file = Join-Path $global:FakeDir ($Id + '.json')
    $t = [ordered]@{ file = [bool]([System.IO.File]::Exists($file)); spare = [bool]([System.IO.File]::Exists($file + '.new') -or [System.IO.File]::Exists($file + '.old')); same = $false; held = $false; trusted = [bool]($global:FakeSec.Count -eq 0); closed = $false }
    if ($t.file) {
      $txt = ''
      try { $txt = [System.IO.File]::ReadAllText($file) } catch { }
      $t.same = [bool]($script:Saved.ContainsKey($Id) -and ($txt -ceq $script:Saved[$Id]))
      $t.closed = [bool]($t.same -and $txt.Contains('"state":"back"'))
    }
    return $t
  }
  # What the script last wrote of a record (after an Apply or a put back that answered).
  function Seq-Note([string]$Id) {
    $file = Join-Path $global:FakeDir ($Id + '.json')
    if ([System.IO.File]::Exists($file)) { $script:Saved[$Id] = [System.IO.File]::ReadAllText($file) }
  }
  # One step, written down: the answer, what Windows said during it, the truth
  # afterwards, what a list read now would hand main (with what Windows said for
  # it), and what the script would say of each record if asked for it by name.
  function Seq-Step([string]$Op, $A, $Stp) {
    $st = [ordered]@{ op = $Op; a = $A; steps = $Stp; ev = (Take-Ev) }
    $st.t = [ordered]@{ sr = [bool]$global:FakeSrOn; mine = [int]$global:FakePoints.mine; other = [int]$global:FakePoints.other; freq = (FreqText); snap = (Snap); keys = (Fake-KeyList); out = [bool]$script:SignedOut }
    $st.recA = (Seq-Rec $script:IdA); $st.recB = (Seq-Rec $script:IdB)
    $st.idA = $script:IdA; $st.idB = $script:IdB
    $st.store = (Store-Out); $st.listEv = (Take-Ev)
    $st.readA = ''; $st.readEvA = @(); $st.readB = ''; $st.readEvB = @()
    # chkA / chkB: what the script's check mode answers for the record now (each
    # setting: is it as TM Toolset set it, in whole or in part; is the person's
    # part of the registry loaded). Main reads a record this way to settle an
    # Apply or a put back whose answer it never got.
    $st.chkA = $null; $st.chkB = $null
    if ($script:IdA -ne '') { $rr = Read-LsRecord $script:IdA; $st.readA = [string]$rr.error; $st.readEvA = (Take-Ev); $st.chkA = (Seq-Chk $rr) }
    if ($script:IdB -ne '') { $rr = Read-LsRecord $script:IdB; $st.readB = [string]$rr.error; $st.readEvB = (Take-Ev); $st.chkB = (Seq-Chk $rr) }
    return $st
  }
  function Seq-Chk($Read) {
    if ($Read.error) { return [ordered]@{ ok = $false; error = 'record'; why = [string]$Read.error } }
    $c = Invoke-LsCheck $Read.record @()
    $c.sameUser = [bool](-not $script:SignedOut)
    [void](Take-Ev)
    return $c
  }
  # The record an Apply left on the PC when its answer was lost: the file that was not there before.
  function Seq-Found([string]$Other) {
    if (-not (Test-Path -LiteralPath $global:FakeDir)) { return '' }
    foreach ($f in @(Get-ChildItem -LiteralPath $global:FakeDir -Filter 'ls-*.json' -File | Sort-Object Name)) { if ($f.BaseName -ne $Other) { return [string]$f.BaseName } }
    return ''
  }
  function Seq-Apply($Rows, $Rp, $Sec) {
    $global:Steps.Clear(); $global:FakeLog.Clear(); $global:FakeSaveN = 0
    $b = $null
    try { $b = Invoke-LsApply (Plan $Rows $Rp) (Ctx $Sec) } catch { $b = $null }
    return $b
  }
  $scenarios = @()
  foreach ($fate in @('keep', 'removed', 'garbage', 'theirs')) {
    # An Apply; put back while the person it was made for is signed out (a row is
    # left, the record stays open; System Restore goes off again where TM Toolset
    # switched it on, and the restore point with it); then the undo folder's fate.
    $ops = @('applyA', 'list', 'signout', 'pb:A', 'signin')
    if ($fate -ne 'keep') { $ops += ('folder:' + $fate) }
    $ops += @('status', 'list', 'pb:A', 'restart', 'list')
    if ($fate -eq 'theirs') { $ops += @('folder:right', 'list', 'pb:A', 'list') }
    $scenarios += @{ name = ('out-' + $fate); ops = $ops }
    # Two Applies with the undo folder's fate in between; the second is put
    # back, then the first is asked for.
    $ops = @('applyA')
    if ($fate -ne 'keep') { $ops += ('folder:' + $fate) }
    $ops += @('list', 'applyB', 'status', 'restart', 'list', 'pb:B', 'list', 'pb:A', 'restart', 'list')
    if ($fate -eq 'theirs') { $ops += @('folder:right', 'list', 'pb:A', 'list') }
    $scenarios += @{ name = ('two-' + $fate); ops = $ops }
  }
  # The folder goes between the Applies and nothing is read in between (no Refresh before the second Apply).
  $scenarios += @{ name = 'two-removed-unread'; ops = @('applyA', 'list', 'folder:removed', 'applyB', 'restart', 'pb:B', 'list', 'restart') }
  # An Apply that Windows never answers, though its undo record was started and its changes made.
  $scenarios += @{ name = 'silent'; ops = @('applyA-silent', 'list', 'pb:A', 'list') }
  # ---- round five, second set: a put back that left a row, and what is counted afterwards
  # A put back with the person signed out leaves one of the two changes; then a
  # second Apply (the first becomes "earlier", with ONE change still in place),
  # with and without Refresh in between; both put back in the end.
  $scenarios += @{ name = 'part-two'; ops = @('applyA', 'list', 'signout', 'pb:A', 'signin', 'list', 'applyB', 'status', 'restart', 'list', 'pb:B', 'list', 'pb:A', 'list') }
  $scenarios += @{ name = 'part-two-unread'; ops = @('applyA', 'signout', 'pb:A', 'signin', 'list', 'applyB', 'restart', 'status', 'pb:B', 'list') }
  # The same, and then the undo folder goes: the one change left can no longer be put back.
  $scenarios += @{ name = 'part-two-gone'; ops = @('applyA', 'list', 'signout', 'pb:A', 'signin', 'list', 'applyB', 'restart', 'list', 'folder:removed', 'list', 'pb:B', 'list', 'restart') }
  # The other order: a put back that left a row, a restart, then a NEW BEFORE READING
  # (the stick's note of the Apply goes; the one change left is still in place).
  $scenarios += @{ name = 'part-before'; ops = @('applyA', 'signout', 'pb:A', 'signin', 'restart', 'before', 'status', 'list', 'restart', 'list', 'pb:A', 'list') }
  # Two Applies, then the FIRST is put back with the person signed out (one left), and its folder goes.
  $scenarios += @{ name = 'two-part'; ops = @('applyA', 'list', 'applyB', 'list', 'signout', 'pb:A', 'signin', 'list', 'restart', 'list', 'folder:removed', 'list', 'restart') }
  # The first Apply's record is gone; the second Apply is put back; then a new before reading.
  $scenarios += @{ name = 'two-gone-before'; ops = @('applyA', 'folder:removed', 'list', 'applyB', 'list', 'pb:B', 'restart', 'before', 'status', 'list', 'restart', 'list') }
  # One Apply; the undo folder is removed; Refresh; a restart (what is said of the LAST Apply's record, once the PC has said it is gone).
  $scenarios += @{ name = 'gone'; ops = @('applyA', 'list', 'folder:removed', 'status', 'list', 'restart', 'status', 'list', 'pb:A') }
  # Somebody else switches System Restore off (every restore point goes with it), or Windows
  # deletes ours: nothing TM Toolset is told. What is on screen must still be true.
  $scenarios += @{ name = 'sr-off-outside'; ops = @('applyA', 'list', 'sr:offout', 'status', 'list', 'restart', 'list', 'folder:removed', 'list') }
  $scenarios += @{ name = 'point-gone'; ops = @('applyA', 'list', 'pts:gone', 'status', 'restart', 'list', 'folder:garbage', 'list') }
  # ---- round six: an Apply or a put back whose answer never reaches TM Toolset
  # The script is stopped before any setting (row0), between settings (row1),
  # part way through a setting (row3), after the settings and before the record
  # is saved for the last time (save4), or it finishes and the answer is lost
  # ("-silent"). TM Toolset reads the PC again at once; then a restart, Refresh,
  # and put back again.
  foreach ($at in @('lost:row0', 'lost:row1', 'lost:row3', 'lost:save4', 'silent')) {
    $nm = ($at -replace '^lost:', '')
    $scenarios += @{ name = ('lost-a-' + $nm); ops = @(('applyA-' + $at), 'restart', 'list', 'pb:A', 'list') }
    $scenarios += @{ name = ('lost-b-' + $nm); ops = @('applyA', 'list', ('pb:A-' + $at), 'restart', 'list', 'pb:A', 'list') }
  }
  # TM Toolset itself is closed while the script runs (the op ends with the app
  # opened again): nothing was read after the call, so until Refresh nothing is known.
  foreach ($at in @('crash:row0', 'crash:row1', 'crash:all')) {
    $nm = ($at -replace '^crash:', '')
    $scenarios += @{ name = ('crash-a-' + $nm); ops = @(('applyA-' + $at), 'status', 'list', 'restart', 'list', 'pb:A', 'list') }
  }
  foreach ($at in @('crash:row1', 'crash:all')) {
    $nm = ($at -replace '^crash:', '')
    $scenarios += @{ name = ('crash-b-' + $nm); ops = @('applyA', 'list', ('pb:A-' + $at), 'status', 'list', 'pb:A', 'list') }
  }
  # The round-five fault: the person signs out, put back puts one setting back and
  # leaves theirs, and the answer is lost. Their setting cannot be read until
  # they sign in again: until then nothing is known, across a restart too.
  $scenarios += @{ name = 'lost-b-out'; ops = @('applyA', 'list', 'signout', 'pb:A-silent', 'status', 'restart', 'signin', 'status', 'list', 'pb:A', 'list') }
  # The same, and "Put everything back" is pressed again while they are still signed out: its full answer settles it.
  $scenarios += @{ name = 'lost-b-out-again'; ops = @('applyA', 'list', 'signout', 'pb:A-silent', 'pb:A', 'restart', 'signin', 'list', 'pb:A', 'list') }
  # A second Apply's answer is lost while the first is still in place.
  $scenarios += @{ name = 'lost-second'; ops = @('applyA', 'list', 'applyB-silent', 'restart', 'list', 'pb:B', 'list', 'pb:A', 'list') }
  # ---- round six, second set (the checker's two faults)
  # The Apply is made, its answer is lost, and the person signs out before
  # TM Toolset reads the PC again ("-silentout"): their setting cannot be read,
  # so nothing is settled. "Put everything back" is pressed and answers in full:
  # one setting goes back and theirs is left. That answer is the first account
  # TM Toolset has of the Apply: from then on what was made and what is left is
  # known, across a restart, Refresh and their signing in again.
  $scenarios += @{ name = 'lost-a-out-again'; ops = @('applyA-silentout', 'status', 'pb:A', 'status', 'restart', 'list', 'signin', 'list', 'pb:A', 'list') }
  # The same with TM Toolset closed while the Apply ran (opened again, it knows
  # the Apply's record only by the time it was made).
  $scenarios += @{ name = 'crash-a-out-again'; ops = @('applyA-crash:all', 'signout', 'list', 'pb:A', 'status', 'signin', 'list', 'pb:A', 'list') }
  # TM Toolset is closed while the Apply runs. Opened again, a new before reading
  # is asked for at once ("trybefore": it has to wait until the PC has been
  # read); Refresh; a restart; the after reading and the figures; put back.
  $scenarios += @{ name = 'lost-a-readings'; ops = @('applyA-crash:all', 'trybefore', 'list', 'restart', 'after', 'status', 'pb:A', 'list') }
  foreach ($sc in $scenarios) { foreach ($sr0 in @('off', 'on')) { foreach ($rp in @($true, $false)) {
    $n++
    $key = $sc.name + '/' + $sr0 + '/' + $rp
    if (Skip-Case $key) { continue }
    New-Pc
    $global:FakeSec = @{}; $global:RecNoSay = ''; $global:RecNoList = $false
    $global:FakeDir = Join-Path (Join-Path $baseDir ('q' + $n)) 'lowspec'
    if ($sr0 -eq 'off') { $global:FakeSrOn = $false; $global:FakePoints = @{ ok = $true; mine = 0; other = 0 } }
    Fake-MakeKey 'HKU' $sid
    Fake-MakeKey 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced')
    Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
    Fake-Put 'HKU' ($sid + '\Control Panel\Desktop\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
    Fake-Put 'HKU' ($sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
    $script:IdA = ''; $script:IdB = ''; $script:Saved = @{}; $script:SignedOut = $false
    $hive = $null
    $v0 = Snap
    $store0 = (Store-Out); $store0Ev = (Take-Ev)
    $o = [ordered]@{ kind = 'seq'; key = $key; name = $sc.name; sr0 = $sr0; rp = $rp; v0 = $v0; keys0 = (Fake-KeyList); store0 = $store0; store0Ev = $store0Ev
      t0 = [ordered]@{ sr = [bool]$global:FakeSrOn; freq = (FreqText); other = [int]$global:FakePoints.other; snap = $v0 }; steps = @() }
    $global:Ev.Clear(); $global:Steps.Clear()
    foreach ($op in $sc.ops) {
      $a = $null; $stp = @(); $skip = $false; $pre = Snap; $keysPre = Fake-KeyList
      # (the rule that stops the script part way, if this step has one: "...-lost:row1", "...-crash:row1")
      Die-Reset
      $rule = ''
      if ($op -match '-(?:lost|crash):(row\d+|save\d+)$') { $rule = [string]$Matches[1] }
      if ($op -eq 'applyA' -or $op -eq 'applyA-silent' -or $op -eq 'applyA-silentout' -or $op -eq 'applyA-crash:all') {
        $a = Seq-Apply @($edge, $effects) $rp -100; $stp = (Take-Steps)
        if ($null -ne $a -and $a.record) { $script:IdA = [string]$a.record; Seq-Note $script:IdA }
        # (the person signs out as the Apply ends: before anything is read of the PC again)
        if ($op -eq 'applyA-silentout') { $hive = Fake-SignOut; $script:SignedOut = $true }
      } elseif ($op -like 'applyA-*') {
        # Stopped part way: no answer, and the PC is as it was at that moment.
        $global:DieRule = $rule
        [void](Seq-Apply @($edge, $effects) $rp -100)
        Die-Cut; $stp = (Take-Steps); Die-Reset
        $script:IdA = (Seq-Found $script:IdB)
        if ($script:IdA -ne '') { Seq-Note $script:IdA }
      } elseif ($op -eq 'applyB' -or $op -eq 'applyB-silent') {
        $a = Seq-Apply @($widgets) $false 0; $stp = (Take-Steps)
        if ($null -ne $a -and $a.record) { $script:IdB = [string]$a.record; Seq-Note $script:IdB }
      } elseif ($op -like 'pb:A-*') {
        if ($script:IdA -eq '') { $skip = $true }
        elseif ($rule -eq '') { $a = PutBack $script:IdA; if ($a.ok) { Seq-Note $script:IdA } }
        else {
          $global:DieRule = $rule
          try { [void](PutBack $script:IdA) } catch { }
          Die-Cut; Die-Reset
          Seq-Note $script:IdA
        }
      } elseif ($op -eq 'signout') { $hive = Fake-SignOut; $script:SignedOut = $true }
      elseif ($op -eq 'signin') { Fake-SignIn $hive; $script:SignedOut = $false }
      elseif ($op -eq 'pb:A') { if ($script:IdA -eq '') { $skip = $true } else { $a = PutBack $script:IdA; if ($a.ok) { Seq-Note $script:IdA } } }
      elseif ($op -eq 'pb:B') { if ($script:IdB -eq '') { $skip = $true } else { $a = PutBack $script:IdB; if ($a.ok) { Seq-Note $script:IdB } } }
      elseif ($op -eq 'folder:removed') { if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force } }
      elseif ($op -eq 'folder:garbage') { [System.IO.File]::WriteAllText((Join-Path $global:FakeDir ($script:IdA + '.json')), '{ not a record') }
      elseif ($op -eq 'folder:theirs') { $global:FakeSec[$global:FakeDir] = $theirs }
      elseif ($op -eq 'folder:right') { $global:FakeSec = @{} }
      # (not TM Toolset's doing: somebody switches System Restore off, and Windows drops every restore point; or Windows deletes ours)
      elseif ($op -eq 'sr:offout') { $global:FakeSrOn = $false; $global:FakePoints.mine = 0; $global:FakePoints.other = 0 }
      elseif ($op -eq 'pts:gone') { $global:FakePoints.mine = 0 }
      # ('before', 'trybefore', 'after': a reading is asked for in TM Toolset; nothing happens on the PC)
      if ($skip) { continue }
      $s1 = Seq-Step $op $a $stp
      $s1.pre = $pre; $s1.keysPre = $keysPre
      $o.steps += $s1
    }
    $sw.WriteLine((ConvertTo-Json -InputObject $o -Depth 10 -Compress))
    if (Test-Path -LiteralPath (Split-Path -Parent $global:FakeDir)) { Remove-Item -LiteralPath (Split-Path -Parent $global:FakeDir) -Recurse -Force }
  } } }
}
$sw.Close()
'@@DONE@@ ' + $n
