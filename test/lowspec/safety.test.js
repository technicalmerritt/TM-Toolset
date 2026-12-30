'use strict';
// Low-spec PC: what the second round of reviews found in Apply, put back and
// the undo record. Each test here failed on the code before its fix.
//
//   - a second Apply must not record TM Toolset's own value as "how it was"
//   - put back goes value by value
//   - a record that cannot be kept part way through: everything goes straight back
//   - Windows' one-a-day restore point setting, held in an unusual way, is left alone
//   - keys TM Toolset had to make are removed again, at every level
//   - a record already put back is never put back twice
//   - a side effect Windows refused at put back keeps the record open
//   - System Restore is never switched off while anybody else's restore point exists
//   - the record is read through one open file; a save cut short loses nothing
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PWSH, SID, OFF, runPs, tmpDir } = require('./helpers');

const skip = PWSH ? false : 'TM_TEST_PWSH is not set';
const U = SID.toLowerCase();
const KEYS = {
  edge: 'hklm|software\\policies\\microsoft\\edge',
  chrome: 'hklm|software\\policies\\google\\chrome',
  personalize: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\themes\\personalize',
  metrics: 'hku|' + U + '\\control panel\\desktop\\windowmetrics',
  advanced: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\explorer\\advanced',
  urunOk: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\explorer\\startupapproved\\run',
  freq: 'hklm|software\\microsoft\\windows nt\\currentversion\\systemrestore',
};

// A made-up PC: one person signed in, three start-up programs, Copilot set to start.
const PC = `
$sid = $global:Sid
$app = $sid + '_Classes\\' + $script:LsAppRoot + '\\Microsoft.Copilot_8wekyb3d8bbwe\\CopilotStartupTask'
function Make-Pc {
  Fake-MakeKey 'HKU' $sid
  Fake-MakeKey 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced')
  Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
  Fake-Put 'HKU' ($sid + '\\Control Panel\\Desktop\\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
  Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
  Fake-Run 'urun' 'Spotify' '"C:\\Program Files\\Spotify\\Spotify.exe" --autostart'
  Fake-Run 'mrun' 'Steam' '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent'
  Fake-Run 'mrun32' 'Demo Player' '"C:\\Program Files (x86)\\Demo\\demo.exe" -tray'
  Fake-Put 'HKU' $app 'State' @{ t = 'dword'; d = 2 }
}
Make-Pc
function Ctx { return @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow } }
$ctx = Ctx
function Plan($rows, $rp) { return @{ sid = $sid; app = '0.97.0'; restorePoint = [bool]$rp; reading = $null; rows = @($rows) } }
$edge = @{ kind = 'fixed'; id = 'edge-bg' }
$chrome = @{ kind = 'fixed'; id = 'chrome-bg' }
$widgets = @{ kind = 'fixed'; id = 'widgets' }
$effects = @{ kind = 'fixed'; id = 'effects' }
$spotify = @{ kind = 'startup'; id = 'su-spotify'; place = 'urun'; name = 'Spotify' }
$steam = @{ kind = 'startup'; id = 'su-steam'; place = 'mrun'; name = 'Steam' }
$demo = @{ kind = 'startup'; id = 'su-demo'; place = 'mrun32'; name = 'Demo Player' }
$copilot = @{ kind = 'app'; id = 'app-copilot'; app = 'copilot'; task = 'CopilotStartupTask' }
$all = @($widgets, $edge, $chrome, $effects, $spotify, $steam, $demo, $copilot)
# Every value on the PC, as one text.
function Snap {
  $lines = @()
  foreach ($k in @($global:FakeReg.Keys | Sort-Object)) {
    foreach ($n in @($global:FakeReg[$k].Keys | Sort-Object)) { $e = $global:FakeReg[$k][$n]; $lines += ($k + ' :: ' + $e.name + ' = ' + $e.val.t + ':' + [string]$e.val.d) }
  }
  return ($lines -join [char]10)
}
function PutBack($id) { $r = Read-LsRecord $id; if ($r.error) { return @{ error = $r.error } }; return (Invoke-LsPutBack $r.record @{ now = [datetime]::UtcNow }) }
function Open-Ids { return @(Get-LsRecords | Where-Object { $_.state -ceq 'open' } | ForEach-Object { $_.id }) }
function Rows($o) { $h = [ordered]@{}; foreach ($r in @($o.rows)) { $n = $r.id; if (-not $n) { $n = $r.name }; if (-not $n) { $n = $r.app }; $h[[string]$n] = [string]$r.result + $(if ($r.why) { ':' + $r.why } else { '' }) }; return $h }
function Result($extra) { $o = @{ log = @($global:FakeLog); files = (Fake-Files); reg = (Fake-Dump); sr = $global:FakeSrOn }; foreach ($k in $extra.Keys) { $o[$k] = $extra[$k] }; Out-Test $o }
`;
const run = (body, opts) => runPs(PC + body, opts).out;
const writes = (log) => log.filter((l) => /^(set|del|delkey|sr) |^rp$/.test(l));

// ---- a second Apply ------------------------------------------------------------------

test('a second Apply does not record our own value as "how it was": putting the newest record back leaves nothing switched off', { skip }, () => {
  const out = run(`
$v0 = Snap; $k0 = Fake-KeyList
$one = Invoke-LsApply (Plan @($edge) $false) $ctx
# Somebody changes one of Edge's two settings by hand.
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'StartupBoostEnabled' @{ t = 'dword'; d = 1 }
$ctx2 = @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
$global:FakeLog.Clear()
$two = Invoke-LsApply (Plan @($edge) $false) $ctx2
$twoLog = @($global:FakeLog)
$rec2 = (Read-LsRecord $two.record).record
# "Put everything back" offers the newest record first.
$backTwo = PutBack $two.record
$mid = Fake-Dump
$backOne = PutBack $one.record
Result @{ one = (Rows $one); two = (Rows $two); twoLog = $twoLog; vals2 = @($rec2.rows[0].vals); backTwo = (Rows $backTwo); partsTwo = @($backTwo.rows[0].parts); mid = $mid; backOne = (Rows $backOne); partsOne = @($backOne.rows[0].parts); open = @(Open-Ids).Count; same = ((Snap) -ceq $v0) }`);
  assert.deepStrictEqual(out.one, { 'edge-bg': 'done' });
  assert.deepStrictEqual(out.two, { 'edge-bg': 'done' });
  // The second record: the hand-set value as it was found; the other value's
  // "before" is what the FIRST record says (not there), not the 0 we put there.
  assert.deepStrictEqual(out.vals2.map((v) => v.b), [{ t: 'dword', d: 1 }, { t: 'none' }]);
  // Only the value that needed changing was written the second time.
  assert.deepStrictEqual(writes(out.twoLog), ['set HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge :: StartupBoostEnabled']);
  // Putting the newest record back: the hand-set value returns, and OUR value goes.
  assert.deepStrictEqual(out.backTwo, { 'edge-bg': 'back' });
  assert.deepStrictEqual(out.mid[KEYS.edge], { StartupBoostEnabled: { t: 'dword', d: 1 } }, 'nothing of ours is left switched off');
  // The older record then has nothing left to do for the value that is back,
  // and leaves the one somebody set by hand.
  assert.deepStrictEqual(out.backOne, { 'edge-bg': 'left:changed' });
  assert.deepStrictEqual(out.partsOne, ['changed', 'already']);
  assert.strictEqual(out.open, 0);
});

test('a second Apply, older record put back first: still nothing of ours is left switched off', { skip }, () => {
  const out = run(`
$one = Invoke-LsApply (Plan @($edge) $false) $ctx
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'StartupBoostEnabled' @{ t = 'dword'; d = 1 }
$two = Invoke-LsApply (Plan @($edge) $false) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
$backOne = PutBack $one.record
$backTwo = PutBack $two.record
Result @{ backOne = (Rows $backOne); backTwo = (Rows $backTwo); keyList = (Fake-KeyList) }`);
  assert.deepStrictEqual(out.backOne, { 'edge-bg': 'back' });
  assert.strictEqual(out.reg[KEYS.edge], undefined, 'both values are as they were before TM Toolset first came');
  assert.doesNotMatch(out.keyList, /policies\\microsoft\\edge/, 'and the key TM Toolset made is gone');
});

test('an Apply stopped dead after lifting Windows\u2019 one-a-day limit: the next Apply puts the limit back as it really was', { skip }, () => {
  const out = run(`
$fk = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore'
Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'dword'; d = 1440 }
$v0 = Snap
# The first Apply is stopped dead just as it makes the restore point: the limit is left lifted.
# ("break" outside a loop unwinds straight out of Apply to the loop below: none of Apply's own tidying-up runs.)
function New-LsRestorePoint { break }
foreach ($once in @(1)) { Invoke-LsApply (Plan @($widgets) $true) $ctx | Out-Null }
$left = ConvertTo-LsVal (Reg-Get 'HKLM' $fk 'SystemRestorePointCreationFrequency')
$openAfterKill = @(Open-Ids).Count
function New-LsRestorePoint { [void]$global:FakeLog.Add('rp') }
$two = Invoke-LsApply (Plan @($widgets) $true) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
$after = ConvertTo-LsVal (Reg-Get 'HKLM' $fk 'SystemRestorePointCreationFrequency')
$backTwo = PutBack $two.record
Result @{ left = $left; openAfterKill = $openAfterKill; two = (Rows $two); after = $after; same = ((Snap) -ceq $v0) }`);
  assert.deepStrictEqual(out.left, { t: 'dword', d: 0 }, 'the stop left the limit lifted');
  assert.strictEqual(out.openAfterKill, 1, 'the first record is still there, saying what the limit was');
  assert.deepStrictEqual(out.two, { widgets: 'done' });
  assert.deepStrictEqual(out.after, { t: 'dword', d: 1440 }, 'after the second Apply the limit is as the customer had it');
  assert.strictEqual(out.same, true, 'and after put back the PC is exactly as it was');
});

// ---- put back, value by value ----------------------------------------------------------

test('put back goes value by value: the value somebody changed is left and listed, the rest of the row still goes back', { skip }, () => {
  const out = run(`
# (On this PC taskbar animations had never been set either way.)
Reg-Del 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced') 'TaskbarAnimations'
$v0 = Snap
$res = Invoke-LsApply (Plan @($effects, $spotify) $false) $ctx
# The customer switches taskbar animations back on in Windows.
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced') 'TaskbarAnimations' @{ t = 'dword'; d = 1 }
$global:FakeLog.Clear()
$pb = PutBack $res.record
Result @{ pb = $pb; rows = (Rows $pb); state = (Read-LsRecord $res.record).record.state }`);
  assert.deepStrictEqual(out.rows, { effects: 'left:part', Spotify: 'back' });
  assert.deepStrictEqual(out.pb.rows[0].parts, ['back', 'back', 'changed'], 'which value went which way, in the setting\u2019s own order');
  assert.deepStrictEqual(out.reg[KEYS.personalize].EnableTransparency, { t: 'dword', d: 1 }, 'see-through windows are back on');
  assert.deepStrictEqual(out.reg[KEYS.metrics].MinAnimate, { t: 'sz', d: '1' }, 'window animation is back on');
  assert.deepStrictEqual(out.reg[KEYS.advanced].TaskbarAnimations, { t: 'dword', d: 1 }, 'the customer\u2019s own choice stands');
  assert.strictEqual(out.log.some((l) => /TaskbarAnimations/.test(l)), false, 'the changed value was not written to');
  assert.strictEqual(out.reg[KEYS.urunOk], undefined, 'and Spotify starts with Windows again (the key TM Toolset made for it is gone too)');
  assert.strictEqual(out.state, 'back', 'nothing is left that could go back later, so the record closes');
});

test('put back, value by value: a value Windows will not take back keeps the record open, and the next put back finishes only what is left', { skip }, () => {
  const out = run(`
$v0 = Snap
$res = Invoke-LsApply (Plan @($effects) $false) $ctx
$global:FakeRefuse['hku|' + ($sid + '\\control panel\\desktop\\windowmetrics').ToLower() + '|minanimate'] = 'throw'
$one = PutBack $res.record
$state = (Read-LsRecord $res.record).record.state
$global:FakeRefuse.Clear(); $global:FakeLog.Clear()
$two = PutBack $res.record
Result @{ one = $one; state = $state; two = $two; same = ((Snap) -ceq $v0) }`);
  assert.strictEqual(out.one.rows[0].result + ':' + out.one.rows[0].why, 'left:windows');
  assert.deepStrictEqual(out.one.rows[0].parts, ['back', 'failed', 'back']);
  assert.strictEqual(out.state, 'open');
  assert.deepStrictEqual(out.two.rows[0].parts, ['already', 'back', 'already']);
  assert.deepStrictEqual(writes(out.log), ['set HKU\\' + SID + '\\Control Panel\\Desktop\\WindowMetrics :: MinAnimate']);
  assert.strictEqual(out.same, true);
});

// ---- the record cannot be kept part way through ----------------------------------------

test('the record folder is removed part way through Apply: it is made again, the record is saved whole, and everything can still be put back', { skip }, () => {
  const out = run(`
$v0 = Snap
$global:FakeFolderGoesAt = 4
$res = Invoke-LsApply (Plan $all $true) $ctx
$global:FakeFolderGoesAt = 0
$read = Read-LsRecord ([string]$res.record)
$open = @(Open-Ids)
$pb = PutBack $res.record
Result @{ res = (Rows $res); record = $res.record; readError = $read.error; rows = @($read.record.rows).Count; open = $open; back = (Rows $pb); same = ((Snap) -ceq $v0); saves = $global:FakeSaveN }`);
  assert.ok(out.saves >= 5, 'the folder really did go part way through');
  assert.ok(Object.values(out.res).every((r) => r === 'done'), JSON.stringify(out.res));
  assert.match(String(out.record), /^ls-/);
  assert.ok(!out.readError, 'the record Apply handed back is on the PC and reads back: ' + out.readError);
  assert.strictEqual(out.rows, 8);
  assert.deepStrictEqual(out.open, [out.record]);
  assert.ok(Object.values(out.back).every((r) => r === 'back'), JSON.stringify(out.back));
  assert.strictEqual(out.same, true);
});

test('the record cannot be saved from some point on (folder gone, or the drive full): nothing is reported done that is not on record, and nothing stays changed', { skip }, () => {
  const out = run(`
$cases = @()
foreach ($mode in @('full', 'gone')) {
  foreach ($sr in @($true, $false)) {
    for ($n = 2; $n -lt 40; $n++) {
      Fake-Reset; $global:FakeLog.Clear(); $global:FakeSaveN = 0; $global:FakeSrOn = $sr; $global:FakePoints = @{ ok = $true; mine = 0; other = 0 }
      if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force }
      Make-Pc
      $v0 = Snap; $k0 = Fake-KeyList
      $global:FakeSaveFailsFrom = $n
      if ($mode -eq 'gone') { $global:FakeFolderGoesAt = $n }
      $res = Invoke-LsApply (Plan $all $true) (Ctx)
      $reached = ($global:FakeSaveN -ge $n)
      $global:FakeSaveFailsFrom = 0; $global:FakeFolderGoesAt = 0
      if (-not $reached) { break }
      $done = @($res.rows | Where-Object { $_.result -ceq 'done' }).Count
      $readable = $false
      if ($res.record) { $readable = [bool](Read-LsRecord $res.record).record }
      $changed = ((Snap) -cne $v0)
      # Whatever an older, whole copy of the record still offers is put back too.
      foreach ($id in @(Open-Ids)) { PutBack $id | Out-Null }
      $cases += @{ mode = $mode; sr = $sr; n = $n; stopped = [string]$res.stopped; done = $done; record = [bool]$res.record; readable = $readable; changed = $changed; endSame = ((Snap) -ceq $v0); keysSame = ((Fake-KeyList) -ceq $k0); srEnd = $global:FakeSrOn; whys = @($res.rows | ForEach-Object { [string]$_.why } | Sort-Object -Unique) }
    }
  }
}
Out-Test @{ cases = $cases }`);
  assert.ok(out.cases.length >= 40, 'cases tried: ' + out.cases.length);
  const bad = [];
  for (const c of out.cases) {
    const at = c.mode + ' from save ' + c.n + ', System Restore ' + (c.sr ? 'on' : 'off');
    // A record id handed back must be a record on the PC.
    if (c.record && !c.readable) bad.push(at + ': a record id that is not on the PC');
    // Rows reported done need a record that reads back.
    if (c.done > 0 && !c.readable) bad.push(at + ': ' + c.done + ' reported done with no record on the PC');
    // No record: the PC must be exactly as it was.
    if (!c.record && c.changed) bad.push(at + ': no record, yet the PC is changed');
    // And in every case put back gets the PC back exactly.
    if (!c.endSame) bad.push(at + ': put back cannot undo it');
    if (c.srEnd !== c.sr) bad.push(at + ': System Restore is not as it was');
  }
  assert.deepStrictEqual(bad, [], bad.slice(0, 6).join('\n'));
  // The stop is reported as what it is, with a reason per row the page has words for.
  const lost = out.cases.filter((c) => c.stopped === 'lost');
  assert.ok(lost.length > 10, 'stopped for a lost record: ' + lost.length);
  for (const c of lost) for (const w of c.whys) assert.ok(['lost', 'lost-back', 'managed', 'missing', 'unexpected', 'invalid', 'windows'].includes(w), 'reason ' + w);
  assert.ok(lost.some((c) => c.whys.includes('lost-back')), 'some rows had been made and were put straight back');
});

// ---- Windows' one-a-day restore point setting ------------------------------------------

for (const c of [
  { what: 'held as text', set: "Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'sz'; d = '1440' }", val: { t: 'sz', d: '1440' } },
  { what: 'held as bytes', set: "Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'bin'; d = 'a005' }", val: { t: 'bin', d: 'a005' } },
  { what: 'of a kind TM Toolset never writes', set: "Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'esz'; d = '%X%' }", val: { t: 'esz', d: '%X%' } },
]) {
  test('Windows\u2019 one-a-day restore point setting ' + c.what + ' is left exactly as it is: never overwritten, never deleted', { skip }, () => {
    const out = run(`
$fk = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore'
${c.set}
$v0 = Snap
$res = Invoke-LsApply (Plan @($widgets) $true) $ctx
$applyLog = @($global:FakeLog)
$rec = (Read-LsRecord $res.record).record
$pb = PutBack $res.record
# And when the restore point cannot be made, "nothing was changed" is true of it too.
$global:FakeLog.Clear(); $global:FakeRpFails = $true
$res2 = Invoke-LsApply (Plan @($widgets) $true) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
Result @{ res = (Rows $res); applyLog = $applyLog; freqSet = $rec.restore.freqSet; made = $rec.restore.made; pbFreq = $pb.restore.freq; stopped2 = $res2.stopped; same = ((Snap) -ceq $v0) }`);
    assert.deepStrictEqual(out.res, { widgets: 'done' });
    assert.strictEqual(out.made, true, 'the restore point is still made');
    assert.strictEqual(out.freqSet, false);
    assert.strictEqual(out.applyLog.some((l) => /SystemRestorePointCreationFrequency/.test(l)), false, 'not one write to it: ' + out.applyLog.join('; '));
    assert.strictEqual(out.pbFreq, 'none');
    assert.strictEqual(out.stopped2, 'restore');
    assert.strictEqual(out.log.some((l) => /SystemRestorePointCreationFrequency/.test(l)), false);
    assert.deepStrictEqual(out.reg[KEYS.freq].SystemRestorePointCreationFrequency, c.val);
    assert.strictEqual(out.same, true);
  });
}

// ---- keys TM Toolset had to make ---------------------------------------------------------

test('keys TM Toolset had to make are removed again at every level, and only those: the PC ends with exactly the keys it began with', { skip }, () => {
  const out = run(`
$k0 = Fake-KeyList; $v0 = Snap
$res = Invoke-LsApply (Plan $all $false) $ctx
$kMid = Fake-KeyList
$rec = (Read-LsRecord $res.record).record
$pb = PutBack $res.record
Result @{ res = (Rows $res); k0 = $k0; kMid = $kMid; kEnd = (Fake-KeyList); same = ((Snap) -ceq $v0); ks = @($rec.rows | ForEach-Object { , @($_.vals | ForEach-Object { $_.k }) }) }`);
  assert.ok(Object.values(out.res).every((r) => r === 'done'));
  // Chrome's setting needed two keys made (Google, then Chrome); the 32-bit start-up list needed one.
  assert.match(out.kMid, /hklm\|software\\policies\\google\\chrome/);
  assert.match(out.kMid, /startupapproved\\run32/);
  assert.doesNotMatch(out.k0, /policies\\google|startupapproved\\run32/);
  assert.strictEqual(out.kEnd, out.k0, 'not one key left behind, not one taken away');
  assert.strictEqual(out.same, true);
  // The record holds a small count per value, never a path.
  assert.deepStrictEqual(out.ks, [[1], [1, 1], [2], [0, 0, 0], [2], [1], [1], [0]]);
});

test('a key that was there before, or that now holds somebody else\u2019s setting, is never removed; and an edited count cannot reach a key near the top', { skip }, () => {
  const out = run(`
# Google's key is already there (empty), and Edge's key holds a setting of somebody else's.
Fake-MakeKey 'HKLM' 'SOFTWARE\\Policies\\Google'
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'HomepageLocation' @{ t = 'sz'; d = 'https://intranet.example' }
$k0 = Fake-KeyList
$res = Invoke-LsApply (Plan @($chrome, $edge) $false) $ctx
$pb = PutBack $res.record
$kEnd = Fake-KeyList
# An edited record claims TM Toolset made eight levels of keys for Widgets.
$res2 = Invoke-LsApply (Plan @($widgets) $false) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
$file = Join-Path $global:FakeDir ($res2.record + '.json')
$o = ConvertFrom-Json ([System.IO.File]::ReadAllText($file))
$o.rows[0].vals[0].k = 8
[System.IO.File]::WriteAllText($file, (ConvertTo-Json -InputObject $o -Depth 8 -Compress))
$o.rows[0].vals[0].k = 9
$tooMany = (Read-LsRecordText (ConvertTo-Json -InputObject $o -Depth 8 -Compress)).error
# Everything else under Policies\\Microsoft has gone, so that key is empty too.
Reg-Del 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'HomepageLocation'; Reg-DelKeyIfEmpty 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge'
$global:FakeLog.Clear()
$pb2 = PutBack $res2.record
Result @{ k0 = $k0; kEnd = $kEnd; back2 = (Rows $pb2); tooMany = $tooMany; keyList = (Fake-KeyList) }`);
  assert.strictEqual(out.kEnd, out.k0);
  assert.match(out.kEnd, /hklm\|software\\policies\\google(\n|$)/, 'the empty key that was there before is still there');
  assert.match(out.kEnd, /hklm\|software\\policies\\microsoft\\edge(\n|$)/);
  assert.strictEqual(out.tooMany, 'row', 'a count over 8 is not a record TM Toolset wrote');
  assert.deepStrictEqual(out.back2, { widgets: 'back' });
  assert.deepStrictEqual(out.log.filter((l) => /^delkey/.test(l)), ['delkey HKLM\\SOFTWARE\\Policies\\Microsoft\\Dsh', 'delkey HKLM\\SOFTWARE\\Policies\\Microsoft'], 'empty keys on the setting\u2019s own path, and no nearer the top than that');
  assert.match(out.keyList, /hklm\|software\\policies(\n|$)/);
  assert.match(out.keyList, /hklm\|software(\n|$)/);
});

// ---- the restore point's side effects at put back ----------------------------------------

test('put back: a System Restore switch-off Windows refuses keeps the record open, and is tried again next time', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan @($widgets) $true) $ctx
$global:FakeSrThrows = $true
$one = PutBack $res.record
$stateOne = (Read-LsRecord $res.record).record.state
$global:FakeSrThrows = $false; $global:FakeSrSticks = $true
$two = PutBack $res.record
$stateTwo = (Read-LsRecord $res.record).record.state
$global:FakeSrSticks = $false
$three = PutBack $res.record
Result @{ one = $one.restore.systemRestore; rowsOne = (Rows $one); stateOne = $stateOne; two = $two.restore.systemRestore; stateTwo = $stateTwo; three = $three.restore.systemRestore; stateThree = (Read-LsRecord $res.record).record.state; open = @(Open-Ids).Count }`);
  assert.deepStrictEqual(out.rowsOne, { widgets: 'back' });
  assert.strictEqual(out.one, 'failed');
  assert.strictEqual(out.stateOne, 'open', 'not closed: it can still be tried again');
  // Windows said "done" but System Restore is still on: read back, and not believed.
  assert.strictEqual(out.two, 'failed');
  assert.strictEqual(out.stateTwo, 'open');
  assert.strictEqual(out.three, 'back');
  assert.strictEqual(out.stateThree, 'back');
  assert.strictEqual(out.sr, false);
  assert.strictEqual(out.open, 0);
});

test('put back: the one-a-day setting Windows will not take back is reported, keeps the record open, and goes back next time', { skip }, () => {
  const out = run(`
$fk = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore'
Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'dword'; d = 1440 }
$rk = 'hklm|' + $fk.ToLower() + '|systemrestorepointcreationfrequency'
# Apply: Windows takes the write to 0 and refuses the write back to 1440.
$global:FakeAllow[$rk] = 1
$res = Invoke-LsApply (Plan @($widgets) $true) $ctx
$one = PutBack $res.record
$stateOne = (Read-LsRecord $res.record).record.state
$global:FakeAllow.Clear()
$two = PutBack $res.record
Result @{ one = $one.restore.freq; stateOne = $stateOne; two = $two.restore.freq; end = (ConvertTo-LsVal (Reg-Get 'HKLM' $fk 'SystemRestorePointCreationFrequency')); stateTwo = (Read-LsRecord $res.record).record.state }`);
  assert.strictEqual(out.one, 'failed');
  assert.strictEqual(out.stateOne, 'open');
  assert.strictEqual(out.two, 'back');
  assert.deepStrictEqual(out.end, { t: 'dword', d: 1440 });
  assert.strictEqual(out.stateTwo, 'back');
});

// ---- System Restore and other people's restore points --------------------------------------

test('System Restore says off but the PC holds restore points: that is "cannot be sure", so it is switched on and never switched off', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$global:FakePoints = @{ ok = $true; mine = 0; other = 3 }
$state = Get-LsRestoreState
$res = Invoke-LsApply (Plan @($widgets) $true) $ctx
$rec = (Read-LsRecord $res.record).record
$pb = PutBack $res.record
# Windows will not list the points at all: the same.
$global:FakeSrOn = $false; $global:FakePoints = @{ ok = $false; mine = 0; other = 0 }
$stateNoList = Get-LsRestoreState
# Off, and no restore point anywhere: known to be off.
$global:FakePoints = @{ ok = $true; mine = 0; other = 0 }
$stateOff = Get-LsRestoreState
$global:FakeSrOn = $true
Result @{ state = $state; wasOn = $res.restore.wasOn; srWasOn = $rec.restore.srWasOn; switchedOn = $rec.restore.switchedOn; pb = $pb.restore.systemRestore; stateNoList = $stateNoList; stateOff = $stateOff; stateOn = (Get-LsRestoreState); points = $global:FakePoints }`);
  assert.strictEqual(out.state, null);
  assert.strictEqual(out.wasOn, null);
  assert.strictEqual(out.srWasOn, null);
  assert.strictEqual(out.switchedOn, true);
  assert.strictEqual(out.pb, 'kept');
  assert.deepStrictEqual(out.log.filter((l) => /^sr /.test(l)), ['sr True'], 'switched on once, never off');
  assert.strictEqual(out.stateNoList, null);
  assert.strictEqual(out.stateOff, false);
  assert.strictEqual(out.stateOn, true);
});

test('put back where System Restore was off: it goes off again only while the only restore point is TM Toolset\u2019s own', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
# 1. Only our own point: switched off again, as it was.
$a = Invoke-LsApply (Plan @($widgets) $true) $ctx
$pointsA = $global:FakePoints.mine
$pa = PutBack $a.record
$srA = $global:FakeSrOn
# 2. Windows Update makes a restore point of its own before put back: left on.
$b = Invoke-LsApply (Plan @($widgets) $true) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
$global:FakePoints.other = 1
$global:FakeLog.Clear()
$pb = PutBack $b.record
$srB = $global:FakeSrOn; $logB = @($global:FakeLog)
$stateB = (Read-LsRecord $b.record).record.state
# 3. Windows will not list the points: left on.
$global:FakeSrOn = $false; $global:FakePoints = @{ ok = $true; mine = 0; other = 0 }
$c = Invoke-LsApply (Plan @($widgets) $true) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(10) }
$global:FakePoints.ok = $false
$pc = PutBack $c.record
Result @{ pointsA = $pointsA; pa = $pa.restore.systemRestore; srA = $srA; pb = $pb.restore.systemRestore; srB = $srB; logB = $logB; stateB = $stateB; pointsB = $global:FakePoints.other; pc = $pc.restore.systemRestore }`);
  assert.strictEqual(out.pointsA, 1);
  assert.strictEqual(out.pa, 'back');
  assert.strictEqual(out.srA, false);
  assert.strictEqual(out.pb, 'kept-points');
  assert.strictEqual(out.srB, true, 'left on: switching it off would delete a restore point that is not ours');
  assert.deepStrictEqual(out.logB.filter((l) => /^sr /.test(l)), []);
  assert.strictEqual(out.stateB, 'back', 'a decision, not a failure: the record closes');
  // (its own word: nobody read that there IS another restore point, only that the list could not be had)
  assert.strictEqual(out.pc, 'kept-nolist');
  assert.strictEqual(out.sr, true);
});

// ---- the record file -----------------------------------------------------------------------

test('a record is read through one open file: what is checked is what is believed, even if the file is swapped during the check', { skip }, () => {
  const out = run(`
$res = Invoke-LsApply (Plan @($widgets) $false) $ctx
$file = Join-Path $global:FakeDir ($res.record + '.json')
$good = [System.IO.File]::ReadAllText($file)
# While TM Toolset is checking who owns the file, somebody swaps another one in under its name.
$script:PlainSec = \${function:Get-LsSecurity}
$global:Swaps = 0
function Get-LsSecurity([string]$Path) {
  if ($Path -eq $file -and $global:Swaps -eq 0) {
    $global:Swaps++
    # A record that would pass every check: the same one, renamed to Edge's setting, with its value twice.
    $o = ConvertFrom-Json $good
    $o.rows[0].id = 'edge-bg'
    $o.rows[0].vals = @($o.rows[0].vals[0], $o.rows[0].vals[0])
    $evil = ConvertTo-Json -InputObject $o -Depth 8 -Compress
    try { [System.IO.File]::Delete($file) } catch { }
    try { [System.IO.File]::WriteAllText($file, $evil) } catch { }
  }
  return (& $script:PlainSec $Path)
}
$r = Read-LsRecord $res.record
# (The swapped-in file is a record that reads back by itself: the test is a real one.)
$evilReads = [bool](Read-LsRecord $res.record).record
Result @{ swaps = $global:Swaps; error = $r.error; rowId = $(if ($r.record) { $r.record.rows[0].id } else { '' }); evilReads = $evilReads }`);
  assert.strictEqual(out.swaps, 1, 'the swap was tried during the check');
  assert.strictEqual(out.evilReads, true, 'the swapped-in file would have been believed, had it been the one read');
  // What is believed is the file that was open while it was checked, never the
  // one swapped in under its name. (On Windows the swap itself is refused while
  // the file is held; here it goes through, and the held file is still the one read.)
  assert.strictEqual(out.error || '', '');
  assert.strictEqual(out.rowId, 'widgets');
});

test('the source: a record is opened once, held against writers, checked, and read through the same handle', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'lowspec', 'lowspec.ps1'), 'utf8');
  const at = text.indexOf('\nfunction Read-LsRecordFile(');
  const fn = text.slice(at, text.indexOf('\nfunction ', at + 10));
  assert.match(fn, /FileStream\(\$File, \[System\.IO\.FileMode\]::Open, \[System\.IO\.FileAccess\]::Read, \[System\.IO\.FileShare\]::Read\)/);
  assert.ok(fn.indexOf('Get-LsSecurity $File') > fn.indexOf('New-Object System.IO.FileStream'), 'checked while it is held');
  assert.ok(fn.indexOf('$fs.Read(') > fn.indexOf('Test-LsLocked $sec'), 'read after the check, through the handle');
  assert.doesNotMatch(fn, /ReadAllText/);
  assert.doesNotMatch(text.slice(text.indexOf('\nfunction Read-LsRecord('), text.indexOf('\nfunction Test-LsRecordHolds(')), /ReadAllText/);
});

test('a save cut short at its last step loses nothing: the record is found under either spare name, listed, and given its own name back', { skip }, () => {
  const out = run(`
$res = Invoke-LsApply (Plan @($widgets, $spotify) $false) $ctx
$id = $res.record
$file = Join-Path $global:FakeDir ($id + '.json')
$r = [ordered]@{}
# Windows stopped with the new copy written and the swap not finished.
[System.IO.File]::Move($file, $file + '.new')
$r.listedNew = @(Get-LsRecords | ForEach-Object { $_.id + ':' + $_.state + ':' + $_.rows })
$r.namesNew = @(Get-ChildItem -LiteralPath $global:FakeDir -File | ForEach-Object { $_.Name })
# ... or with only the old copy left, under its spare name.
[System.IO.File]::Move($file, $file + '.old')
$r.readOld = [bool](Read-LsRecord $id).record
$r.namesOld = @(Get-ChildItem -LiteralPath $global:FakeDir -File | ForEach-Object { $_.Name })
# A half-written new copy never hides a whole old one.
[System.IO.File]::Move($file, $file + '.old')
[System.IO.File]::WriteAllText($file + '.new', '{"kind":"tm-lowspec-undo","v":1,"id":"' + $id + '","rows":[{"ki')
$r.readHalf = [bool](Read-LsRecord $id).record
# A spare copy an ordinary user owns is not believed.
[System.IO.File]::Delete($file + '.new')
[System.IO.File]::Move($file, $file + '.new')
$global:FakeSec[($id + '.json.new')] = @{ owner = '${SID}'; link = $false; rules = @() }
$r.readTheirs = (Read-LsRecord $id).error
$global:FakeSec.Clear()
$r.readBack = [bool](Read-LsRecord $id).record
# And put back works from the recovered record.
$pb = PutBack $id
$r.back = (Rows $pb)
$r.namesEnd = @(Get-ChildItem -LiteralPath $global:FakeDir -File | ForEach-Object { $_.Name })
Out-Test $r`);
  assert.deepStrictEqual(out.listedNew.length, 1);
  assert.match(out.listedNew[0], /^ls-.*:open:2$/);
  assert.deepStrictEqual(out.namesNew.map((n) => n.replace(/^ls-[0-9a-f-]+/, 'ID')), ['ID.json']);
  assert.strictEqual(out.readOld, true);
  assert.deepStrictEqual(out.namesOld.map((n) => n.replace(/^ls-[0-9a-f-]+/, 'ID')), ['ID.json']);
  assert.strictEqual(out.readHalf, true, 'the whole old copy is used when the new one is not a whole record');
  // Not believed, and not "missing" either: a copy of the record is there, and it did not read.
  assert.strictEqual(out.readTheirs, 'spare');
  assert.strictEqual(out.readBack, true);
  assert.deepStrictEqual(out.back, { widgets: 'back', Spotify: 'back' });
  assert.deepStrictEqual(out.namesEnd.map((n) => n.replace(/^ls-[0-9a-f-]+/, 'ID')).filter((n) => n === 'ID.json'), ['ID.json']);
});

test('saving never writes through a file somebody left under the spare name, and leaves no spare copy behind', { skip }, () => {
  const dir = tmpDir();
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'something of somebody else\u2019s');
  const out = run(`
$res = Invoke-LsApply (Plan @($widgets) $false) $ctx
$file = Join-Path $global:FakeDir ($res.record + '.json')
# A second name for some other file, planted where the next save will write its new copy.
& /bin/ln '${victim.replace(/'/g, "''")}' ($file + '.new')
& /bin/ln -s '${victim.replace(/'/g, "''")}' ($file + '.old')
$rec = (Read-LsRecord $res.record).record
$rec.readings.after = ConvertTo-LsReading ([pscustomobject]@{ at = 1798547460000; memUsedGB = 2.5 })
& $script:RealSave $rec
$names = @(Get-ChildItem -LiteralPath $global:FakeDir -Force | ForEach-Object { $_.Name })
Result @{ names = $names; id = $res.record; saved = (Read-LsRecord $res.record).record.readings.after.memUsedGB }`, { dir });
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'something of somebody else\u2019s', 'the other file was not written into');
  assert.strictEqual(out.saved, 2.5);
  assert.deepStrictEqual(out.names, [out.id + '.json']);
});

// ---- a record already put back ---------------------------------------------------------------

test('a record already put back is refused outright: the customer\u2019s later choice is not undone', { skip }, () => {
  const out = run(`
$res = Invoke-LsApply (Plan @($spotify, $widgets) $false) $ctx
$one = PutBack $res.record
# Later the customer switches Spotify's start-up off themselves, in Task Manager.
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Spotify' @{ t = 'bin'; d = '${OFF}' }
$global:FakeLog.Clear()
$two = PutBack $res.record
Result @{ one = (Rows $one); two = $two }`);
  assert.deepStrictEqual(out.one, { Spotify: 'back', widgets: 'back' });
  assert.deepStrictEqual(out.two, { ok: false, error: 'record', why: 'closed' });
  assert.deepStrictEqual(out.log, [], 'nothing written, nothing saved');
  assert.deepStrictEqual(out.reg[KEYS.urunOk].Spotify, { t: 'bin', d: OFF }, 'the customer\u2019s own choice stands');
});

// ---- the third round: no record is dropped or closed while something of ours is still in place ----
// (each of these failed on the code before its fix)

test('the restore point cannot be made and System Restore will not go off again: it is read back, the record stays, and the answer says it is still on', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$global:FakeRpFails = $true
$global:FakeSrSticks = $true      # Windows says "done" to the switch-off, and System Restore stays on
$v0 = Snap; $k0 = Fake-KeyList
$res = Invoke-LsApply (Plan $all $true) (Ctx)
$open = @(Open-Ids)
$rec = $null
if ($res.record) { $rec = (Read-LsRecord $res.record).record }
$srAfter = $global:FakeSrOn
$same = ((Snap) -ceq $v0)
$log = @($global:FakeLog)
# Later Windows does take it: put back finishes the job from that record.
$global:FakeSrSticks = $false
$pb = $null
if ($open.Count -gt 0) { $pb = PutBack $open[0] }
Out-Test @{ res = $res; open = $open; rec = $rec; srAfter = $srAfter; same = $same; log = $log; pb = $pb; srEnd = $global:FakeSrOn; openEnd = @(Open-Ids); keys = ((Fake-KeyList) -ceq $k0) }`);
  assert.strictEqual(out.res.stopped, 'restore');
  assert.strictEqual(out.res.rows.length, 0);
  assert.strictEqual(out.same, true, 'none of the chosen settings was written');
  assert.deepStrictEqual(writes(out.log).filter((l) => /^(sr|rp)/.test(l)), ['sr True', 'rp', 'sr False']);
  // System Restore is still on, by TM Toolset's doing: the answer says so, and does not say "off again".
  assert.strictEqual(out.srAfter, true);
  assert.strictEqual(out.res.restore.switchedOn, true, 'the answer does not claim it was switched off again');
  assert.strictEqual(out.res.restore.srLeft, 'failed');
  assert.strictEqual(out.res.restore.wasOn, false);
  // The record is kept, with no rows, saying exactly that.
  assert.ok(out.res.record, 'the record id is handed back');
  assert.deepStrictEqual(out.open, [out.res.record]);
  assert.strictEqual(out.rec.rows.length, 0);
  assert.strictEqual(out.rec.restore.switchedOn, true);
  assert.strictEqual(out.rec.restore.srWasOn, false);
  // And put back, from that record, ends on the customer's own setting: off.
  assert.strictEqual(out.pb.restore.systemRestore, 'back');
  assert.strictEqual(out.srEnd, false);
  assert.deepStrictEqual(out.openEnd, []);
  assert.strictEqual(out.keys, true);
});

test('the restore point cannot be made and the one-a-day setting does not go back: it is read back, the record stays, and put back finishes it', { skip }, () => {
  const out = run(`
$fk = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore'
Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'dword'; d = 1440 }
$global:FakeSrOn = $true
$global:FakeRpFails = $true
$v0 = Snap
# Windows takes the first write (the limit lifted) and silently drops the next (the limit put back).
$script:RealSet = \${function:Reg-Set}
$global:FreqWrites = 0
$global:FreqDrop = $true
function Reg-Set([string]$Root, [string]$Sub, [string]$Name, $Val) {
  if ($Name -ceq 'SystemRestorePointCreationFrequency') { $global:FreqWrites++; if ($global:FreqDrop -and $global:FreqWrites -gt 1) { return } }
  & $script:RealSet $Root $Sub $Name $Val
}
$res = Invoke-LsApply (Plan $all $true) (Ctx)
$open = @(Open-Ids)
$rec = $null
if ($res.record) { $rec = (Read-LsRecord $res.record).record }
$freqAfter = (Reg-Get 'HKLM' $fk 'SystemRestorePointCreationFrequency')
$global:FreqDrop = $false
$pb = $null
if ($open.Count -gt 0) { $pb = PutBack $open[0] }
Out-Test @{ res = $res; open = $open; rec = $rec; freqAfter = $freqAfter; pb = $pb; end = ((Snap) -ceq $v0); openEnd = @(Open-Ids); sr = $global:FakeSrOn }`);
  assert.strictEqual(out.res.stopped, 'restore');
  assert.deepStrictEqual(out.freqAfter, { t: 'dword', d: 0 }, 'the limit is still lifted');
  assert.strictEqual(out.res.restore.freqLeft, true, 'and the answer says so');
  assert.strictEqual(out.res.restore.switchedOn, false);
  assert.ok(out.res.record, 'the record id is handed back');
  assert.deepStrictEqual(out.open, [out.res.record]);
  assert.strictEqual(out.rec.restore.freqSet, true);
  assert.deepStrictEqual(out.rec.restore.freqBefore, { t: 'dword', d: 1440 });
  assert.strictEqual(out.pb.restore.freq, 'back');
  assert.strictEqual(out.end, true, 'put back ends on the customer\u2019s own setting');
  assert.deepStrictEqual(out.openEnd, []);
  assert.strictEqual(out.sr, true, 'System Restore was on, and is never touched');
});

test('a second Apply that loses its record puts back only what IT changed: a value an earlier, still-open record set stays under that record, which then puts it back', { skip }, () => {
  const out = run(`
$v0 = Snap; $k0 = Fake-KeyList
# First Apply: both of Edge's values. Its record stays open.
$a = Invoke-LsApply (Plan @($edge) $false) (Ctx)
# One of the two is taken back by hand.
$global:FakeReg['${KEYS.edge}'].Remove('backgroundmodeenabled')
$v1 = Snap
# Second Apply: Edge again, and Widgets. Its record is saved once, and never again (the drive is full).
$global:FakeSaveN = 0; $global:FakeSaveFailsFrom = 2
$global:FakeLog.Clear()
$b = Invoke-LsApply (Plan @($edge, $widgets) $false) (Ctx)
$global:FakeSaveFailsFrom = 0
$log = @($global:FakeLog)
$v2 = Snap
$open = @(Open-Ids)
$first = (Read-LsRecord $a.record).record
$boost = Reg-Get 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'StartupBoostEnabled'
$pb = PutBack $a.record
Out-Test @{ a = $a.record; b = $b; rows = (Rows $b); log = $log; asBefore = ($v2 -ceq $v1); open = $open; firstState = $first.state; firstVals = @($first.rows[0].vals); boost = $boost; pb = (Rows $pb); parts = @($pb.rows[0].parts); end = ((Snap) -ceq $v0); keys = ((Fake-KeyList) -ceq $k0); openEnd = @(Open-Ids) }`);
  assert.strictEqual(out.b.stopped, 'lost');
  assert.strictEqual(out.b.record, null);
  // This Apply's own change went back; Widgets had not been reached.
  assert.deepStrictEqual(out.rows, { 'edge-bg': 'refused:lost-back', widgets: 'refused:lost' });
  // The value the FIRST Apply set was not touched: the PC is exactly as it was before the second Apply.
  assert.strictEqual(out.asBefore, true, 'the PC is as it was before this Apply, the earlier change included');
  assert.deepStrictEqual(out.boost, { t: 'dword', d: 0 });
  assert.strictEqual(writes(out.log).some((l) => /StartupBoostEnabled/.test(l)), false, 'the earlier Apply\u2019s value is neither written nor removed');
  assert.strictEqual(out.b.also, 0);
  // The earlier record still describes the PC: open, holding that value as "set by us, not there before".
  assert.deepStrictEqual(out.open, [out.a]);
  assert.strictEqual(out.firstState, 'open');
  assert.deepStrictEqual(out.firstVals[0].b, { t: 'none' });
  // And putting it back ends on the customer's own settings, keys and all.
  assert.deepStrictEqual(out.pb, { 'edge-bg': 'back' });
  assert.deepStrictEqual(out.parts, ['back', 'already']);
  assert.strictEqual(out.end, true);
  assert.strictEqual(out.keys, true);
  assert.deepStrictEqual(out.openEnd, []);
});

test('a second Apply that loses its record when the earlier record has gone too (the folder was removed): the earlier value is put back as well, and counted', { skip }, () => {
  const out = run(`
$v0 = Snap
$a = Invoke-LsApply (Plan @($edge) $false) (Ctx)
$global:FakeReg['${KEYS.edge}'].Remove('backgroundmodeenabled')
# The whole folder goes just before the second save, and no save works after that.
$global:FakeSaveN = 0; $global:FakeSaveFailsFrom = 2; $global:FakeFolderGoesAt = 2
$b = Invoke-LsApply (Plan @($edge, $widgets) $false) (Ctx)
$global:FakeSaveFailsFrom = 0; $global:FakeFolderGoesAt = 0
Out-Test @{ b = $b; rows = (Rows $b); end = ((Snap) -ceq $v0); open = @(Open-Ids) }`);
  assert.strictEqual(out.b.stopped, 'lost');
  assert.deepStrictEqual(out.rows, { 'edge-bg': 'refused:lost-back', widgets: 'refused:lost' });
  // No record of any kind is left, so nothing may stay switched off: the PC is as the customer had it.
  assert.deepStrictEqual(out.open, []);
  assert.strictEqual(out.end, true);
  // And the answer counts the earlier value that went back with the rest, so the message can say so.
  assert.strictEqual(out.b.also, 1);
});

test('put back: a value Windows will not let be read is not called "changed since": the record stays open and the next put back finishes it', { skip }, () => {
  const out = run(`
$v0 = Snap; $k0 = Fake-KeyList
$a = Invoke-LsApply (Plan @($edge) $false) (Ctx)
$script:RealGet = \${function:Reg-Get}
$global:Blind = $true
function Reg-Get([string]$Root, [string]$Sub, [string]$Name) {
  if ($global:Blind -and $Name -ceq 'BackgroundModeEnabled') { throw 'Access is denied.' }
  & $script:RealGet $Root $Sub $Name
}
$one = PutBack $a.record
$open1 = @(Open-Ids)
$still = & $script:RealGet 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'BackgroundModeEnabled'
$global:Blind = $false
$two = PutBack $a.record
Out-Test @{ one = (Rows $one); parts1 = @($one.rows[0].parts); state1 = $one.state; open1 = $open1; still = $still; two = (Rows $two); state2 = $two.state; end = ((Snap) -ceq $v0); keys = ((Fake-KeyList) -ceq $k0); openEnd = @(Open-Ids) }`);
  assert.deepStrictEqual(out.still, { t: 'dword', d: 0 }, 'the value TM Toolset set is still there');
  assert.deepStrictEqual(out.parts1, ['back', 'failed']);
  assert.deepStrictEqual(out.one, { 'edge-bg': 'left:windows' });
  assert.strictEqual(out.state1, 'open');
  assert.deepStrictEqual(out.open1.length, 1, 'the record is not closed while our value may still be in place');
  assert.deepStrictEqual(out.two, { 'edge-bg': 'back' });
  assert.strictEqual(out.state2, 'back');
  assert.strictEqual(out.end, true);
  assert.strictEqual(out.keys, true);
  assert.deepStrictEqual(out.openEnd, []);
});

test('a key TM Toolset made that Windows will not remove: put back says the setting is back and keeps the record open for the key, and Apply keeps a refused row in the record for it', { skip }, () => {
  const out = run(`
$k0 = Fake-KeyList; $v0 = Snap
$script:RealDelKey = \${function:Reg-DelKeyIfEmpty}
$global:NoDel = $false
function Reg-DelKeyIfEmpty([string]$Root, [string]$Sub) {
  $l = Reg-List $Root $Sub
  if ($global:NoDel -and $null -ne $l -and @($l.values).Count -eq 0 -and @($l.keys).Count -eq 0) { throw 'Access is denied.' }
  & $script:RealDelKey $Root $Sub
}
$r = [ordered]@{}
# 1. Put back: the value goes back, the two keys made for it will not go.
$a = Invoke-LsApply (Plan @($chrome) $false) (Ctx)
$global:NoDel = $true
$one = PutBack $a.record
$r.one = (Rows $one); $r.parts1 = @($one.rows[0].parts); $r.keyLeft1 = $one.rows[0].keyLeft; $r.state1 = $one.state; $r.open1 = @(Open-Ids).Count; $r.keys1 = ((Fake-KeyList) -ceq $k0); $r.vals1 = ((Snap) -ceq $v0)
# Tried again while Windows still will not remove them: the setting is already back, the keys still there.
$again = PutBack $a.record
$r.again = (Rows $again); $r.partsAgain = @($again.rows[0].parts); $r.keyLeftAgain = $again.rows[0].keyLeft; $r.openAgain = @(Open-Ids).Count
$global:NoDel = $false
$two = PutBack $a.record
$r.two = (Rows $two); $r.keyLeft2 = [bool]$two.rows[0].keyLeft; $r.open2 = @(Open-Ids).Count; $r.keys2 = ((Fake-KeyList) -ceq $k0)
# 2. Apply: Windows makes the keys, refuses the value, and will not remove the keys again.
$script:RealSet = \${function:Reg-Set}
$global:Refuse = $true
function Reg-Set([string]$Root, [string]$Sub, [string]$Name, $Val) {
  if ($global:Refuse -and $Sub -ceq 'SOFTWARE\\Policies\\Google\\Chrome') { Fake-MakeKey $Root $Sub; throw 'Access is denied.' }
  & $script:RealSet $Root $Sub $Name $Val
}
$global:NoDel = $true
$b = Invoke-LsApply (Plan @($chrome) $false) (Ctx)
$r.apply = (Rows $b); $r.record = [bool]$b.record; $r.open3 = @(Open-Ids).Count; $r.keys3 = ((Fake-KeyList) -ceq $k0); $r.vals3 = ((Snap) -ceq $v0)
$global:NoDel = $false; $global:Refuse = $false
if ($b.record) { $three = PutBack $b.record; $r.three = (Rows $three); $r.keyLeft3 = [bool]$three.rows[0].keyLeft }
$r.open4 = @(Open-Ids).Count; $r.keys4 = ((Fake-KeyList) -ceq $k0); $r.vals4 = ((Snap) -ceq $v0)
Out-Test $r`);
  // Put back: the setting itself is back, but something of ours (two empty keys) is still on the PC.
  assert.strictEqual(out.vals1, true);
  assert.strictEqual(out.keys1, false);
  // The value went back, and its part and the row go on saying so: it is not
  // called "failed", and not "left as it is". The key has a word of its own.
  assert.deepStrictEqual(out.parts1, ['back']);
  assert.deepStrictEqual(out.one, { 'chrome-bg': 'back' });
  assert.strictEqual(out.keyLeft1, true);
  assert.strictEqual(out.state1, 'open');
  assert.strictEqual(out.open1, 1, 'so the record is not closed');
  // Again, with the keys still stuck: nothing more to put back, the key is still named, the record still open.
  assert.deepStrictEqual(out.again, { 'chrome-bg': 'already' });
  assert.deepStrictEqual(out.partsAgain, ['already']);
  assert.strictEqual(out.keyLeftAgain, true);
  assert.strictEqual(out.openAgain, 1);
  assert.deepStrictEqual(out.two, { 'chrome-bg': 'already' });
  assert.strictEqual(out.keyLeft2, false);
  assert.deepStrictEqual([out.open2, out.keys2], [0, true], 'the next put back removes the keys and closes the record');
  // Apply: nothing of the setting was written, but the keys are there: the row stays in the record.
  assert.strictEqual(out.vals3, true);
  assert.strictEqual(out.keys3, false);
  // The setting itself is exactly as it was, so it is not called part-changed.
  assert.deepStrictEqual(out.apply, { 'chrome-bg': 'refused:key' });
  assert.strictEqual(out.record, true, 'the record is kept while a key of ours is still on the PC');
  assert.strictEqual(out.open3, 1);
  assert.deepStrictEqual(out.three, { 'chrome-bg': 'already' });
  assert.strictEqual(out.keyLeft3, false);
  assert.deepStrictEqual([out.open4, out.keys4, out.vals4], [0, true, true]);
});

test('put back where Windows will not say whether System Restore is on: the record is not closed on a guess', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan @($widgets) $true) (Ctx)
# Windows stops answering the question.
$global:FakeSrOn = $null
$global:FakeLog.Clear()
$one = PutBack $res.record
$log = @($global:FakeLog)
$open1 = @(Open-Ids).Count
$global:FakeSrOn = $true
$two = PutBack $res.record
Out-Test @{ one = $one.restore.systemRestore; state1 = $one.state; open1 = $open1; log = $log; two = $two.restore.systemRestore; state2 = $two.state; sr = $global:FakeSrOn; open2 = @(Open-Ids).Count }`);
  assert.strictEqual(out.one, 'left');
  assert.strictEqual(out.log.some((l) => /^sr /.test(l)), false, 'nothing is switched on a guess');
  assert.deepStrictEqual([out.state1, out.open1], ['open', 1]);
  assert.strictEqual(out.two, 'back');
  assert.deepStrictEqual([out.state2, out.sr, out.open2], ['back', false, 0]);
});

// ---- the third round, second set: what the fresh check found ------------------------------
// (each of these failed on the code before its fix)

test('a row of several settings where one went back and its made key will not go: the parts tell the truth about the values, and the record stays open for the key', { skip }, () => {
  const out = run(`
$k0 = Fake-KeyList; $v0 = Snap
$script:RealDelKey = \${function:Reg-DelKeyIfEmpty}
$global:NoDel = $true
function Reg-DelKeyIfEmpty([string]$Root, [string]$Sub) {
  $l = Reg-List $Root $Sub
  if ($global:NoDel -and $null -ne $l -and @($l.values).Count -eq 0 -and @($l.keys).Count -eq 0) { throw 'Access is denied.' }
  & $script:RealDelKey $Root $Sub
}
$a = Invoke-LsApply (Plan @($edge, $widgets) $false) (Ctx)
$one = PutBack $a.record
$rows1 = (Rows $one)
$parts = @{}; $kl = @{}
foreach ($x in @($one.rows)) { $parts[[string]$x.id] = @($x.parts); $kl[[string]$x.id] = $x.keyLeft }
$vals1 = ((Snap) -ceq $v0)
$global:NoDel = $false
$two = PutBack $a.record
Out-Test @{ rows1 = $rows1; parts = $parts; kl = $kl; vals1 = $vals1; state1 = $one.state; two = (Rows $two); state2 = $two.state; keys = ((Fake-KeyList) -ceq $k0); open = @(Open-Ids).Count }`);
  assert.strictEqual(out.vals1, true, 'every value is back as it was');
  assert.deepStrictEqual(out.rows1, { 'edge-bg': 'back', widgets: 'back' });
  assert.deepStrictEqual(out.parts['edge-bg'], ['back', 'back']);
  assert.deepStrictEqual(out.kl, { 'edge-bg': true, widgets: true });
  assert.strictEqual(out.state1, 'open');
  assert.deepStrictEqual(out.two, { 'edge-bg': 'already', widgets: 'already' });
  assert.deepStrictEqual([out.state2, out.keys, out.open], ['back', true, 0]);
});

test('not known whether System Restore was on, and the switch-on reports an error yet takes: the answer says it was switched on, from what Windows says now', { skip }, () => {
  const out = run(`
$r = [ordered]@{}
function Try-It([string]$how, [bool]$points, $mute) {
  Fake-Reset; $global:FakeLog.Clear(); Make-Pc
  if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force }
  $global:FakeSrOn = $false; $global:FakeRpFails = $true; $global:Mute = $mute; $global:How = $how
  $global:FakePoints = @{ ok = $true; mine = 0; other = 0 }
  if ($points) { $global:FakePoints.other = 2 }      # Windows says off, yet restore points exist: "cannot be sure"
  $v0 = Snap
  $res = Invoke-LsApply (Plan @($widgets) $true) (Ctx)
  return @{ stopped = $res.stopped; record = $res.record; restore = $res.restore; srNow = $global:FakeSrOn; open = @(Open-Ids).Count; same = ((Snap) -ceq $v0); points = [int]$global:FakePoints.other; log = @($global:FakeLog | Where-Object { $_ -match '^(sr |rp$)' }) }
}
$global:Mute = 'never'; $global:How = 'works'; $global:Asked = 0
# What Windows says of System Restore: 'never' muted, 'always', or 'after' (it stops answering once the switch has been tried).
function Get-LsSystemRestoreOn { if ($global:Mute -ceq 'always' -or ($global:Mute -ceq 'after' -and $global:Asked -gt 0)) { return $null }; return $global:FakeSrOn }
function Set-LsSystemRestore([bool]$On) {
  [void]$global:FakeLog.Add('sr ' + $On)
  $global:Asked++
  if (-not $On) { $global:FakeSrOn = $false; $global:FakePoints.mine = 0; $global:FakePoints.other = 0; return }
  if ($global:How -ceq 'throws') { throw 'Windows reported an error.' }
  if ($global:How -ceq 'throws-takes') { $global:FakeSrOn = $true; throw 'Windows reported an error.' }
  if ($global:How -ceq 'silent-no') { return }
  $global:FakeSrOn = $true
}
$global:Asked = 0; $r.takes = Try-It 'throws-takes' $true 'never'
$global:Asked = 0; $r.fails = Try-It 'throws' $true 'never'
$global:Asked = 0; $r.silentNo = Try-It 'silent-no' $true 'never'
$global:Asked = 0; $r.muteTakes = Try-It 'throws-takes' $false 'always'
$global:Asked = 0; $r.wontSay = Try-It 'throws-takes' $true 'after'
$global:Asked = 0; $r.wontSayOk = Try-It 'works' $true 'after'
Out-Test $r`);
  // 1. The checker's case: Windows said off (but restore points existed), the switch-on errored, and it is on now.
  assert.strictEqual(out.takes.stopped, 'restore');
  assert.strictEqual(out.takes.srNow, true);
  assert.strictEqual(out.takes.restore.wasOn, null);
  assert.strictEqual(out.takes.restore.switchedOn, true, 'the answer must say System Restore was switched on');
  assert.strictEqual(out.takes.restore.srLeft, '');
  // Never switched off on a guess, so the customer's restore points are all still there.
  assert.deepStrictEqual(out.takes.log, ['sr True']);
  assert.strictEqual(out.takes.points, 2);
  assert.strictEqual(out.takes.same, true);
  // 2. The switch-on errored and did not take: nothing is changed, and that may be said.
  assert.deepStrictEqual([out.fails.srNow, out.fails.restore.switchedOn, out.fails.restore.srLeft, out.fails.record], [false, false, '', null]);
  // 3. The switch-on reported nothing, yet Windows still says off: it is not called "switched on and still on".
  assert.deepStrictEqual([out.silentNo.srNow, out.silentNo.restore.switchedOn, out.silentNo.restore.srLeft], [false, false, '']);
  // 4. Windows never says: the switch-on errored, so nothing is known. Not "switched on", and not "nothing was changed".
  assert.deepStrictEqual([out.muteTakes.restore.switchedOn, out.muteTakes.restore.srLeft], [false, 'unsure']);
  assert.deepStrictEqual([out.wontSay.restore.switchedOn, out.wontSay.restore.srLeft], [false, 'unsure']);
  // 5. Switched on without an error, and Windows then will not say: the switch's word alone is not a reading.
  //    "unsure", exactly as where the switch reported an error.
  assert.deepStrictEqual([out.wontSayOk.restore.switchedOn, out.wontSayOk.restore.srLeft], [false, 'unsure']);
  for (const c of Object.values(out)) { assert.strictEqual(c.same, true); assert.strictEqual(c.points === 2 || c.points === 0, true); assert.strictEqual(c.log.includes('sr False'), false, 'never switched off where "off before" was not sure'); }
});

test('System Restore was off, the restore point failed, the switch-off was asked for and Windows then will not say: that is "tried", not "it was not switched off"; the record stays for both Apply and put back', { skip }, () => {
  const out = run(`
$global:Mute = $false
function Get-LsSystemRestoreOn { if ($global:Mute) { return $null }; return $global:FakeSrOn }
function Set-LsSystemRestore([bool]$On) {
  [void]$global:FakeLog.Add('sr ' + $On)
  if ($On) { $global:FakeSrOn = $true; return }
  # Asked to switch off: Windows does it, and then stops answering the question.
  $global:FakeSrOn = $false; $global:FakePoints.mine = 0; $global:FakePoints.other = 0; $global:Mute = $true
}
$r = [ordered]@{}
# 1. Apply: the restore point fails.
$global:FakeSrOn = $false; $global:FakeRpFails = $true
$res = Invoke-LsApply (Plan @($widgets) $true) (Ctx)
$r.srLeft = $res.restore.srLeft; $r.switchedOn = $res.restore.switchedOn; $r.record = [bool]$res.record; $r.open1 = @(Open-Ids).Count
$r.log1 = @($global:FakeLog | Where-Object { $_ -match '^sr ' })
# Windows answers again: put back finds it off already, and closes the record.
$global:Mute = $false
if ($res.record) { $pb = PutBack $res.record; $r.pb1 = $pb.restore.systemRestore; $r.state1 = $pb.state }
$r.open2 = @(Open-Ids).Count
# 2. Put back: an Apply that worked, then the same Windows at put back.
$global:FakeSrOn = $false; $global:FakeRpFails = $false; $global:FakePoints = @{ ok = $true; mine = 0; other = 0 }
$res2 = Invoke-LsApply (Plan @($widgets) $true) @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow.AddSeconds(5) }
$global:FakeLog.Clear()
$one = PutBack $res2.record
$r.pb2 = $one.restore.systemRestore; $r.state2 = $one.state; $r.open3 = @(Open-Ids).Count
$r.log2 = @($global:FakeLog | Where-Object { $_ -match '^sr ' })
$global:Mute = $false
$two = PutBack $res2.record
$r.pb3 = $two.restore.systemRestore; $r.state3 = $two.state; $r.open4 = @(Open-Ids).Count; $r.sr = $global:FakeSrOn
Out-Test $r`);
  assert.deepStrictEqual(out.log1, ['sr True', 'sr False'], 'the switch-off WAS asked for');
  assert.strictEqual(out.srLeft, 'tried');
  assert.strictEqual(out.switchedOn, false, '"switchedOn" means read as on now, and Windows will not say');
  assert.deepStrictEqual([out.record, out.open1], [true, 1], 'the record is kept: it may still be on');
  assert.deepStrictEqual([out.pb1, out.state1, out.open2], ['already', 'back', 0]);
  assert.deepStrictEqual(out.log2, ['sr False']);
  assert.strictEqual(out.pb2, 'tried');
  assert.deepStrictEqual([out.state2, out.open3], ['open', 1], 'put back does not close the record on a guess');
  assert.deepStrictEqual([out.pb3, out.state3, out.open4, out.sr], ['already', 'back', 0, false]);
});

test('an Apply that loses its record and cannot save it again while a first copy is still on the PC: the answer names that record, and put back from it finishes', { skip }, () => {
  const out = run(`
$v0 = Snap; $k0 = Fake-KeyList
# Windows takes Edge's change, and will not take it back for now.
$script:RealSet = \${function:Reg-Set}
$script:RealDel = \${function:Reg-Del}
$global:Stuck = $true
function Reg-Del([string]$Root, [string]$Sub, [string]$Name) {
  if ($global:Stuck -and $Sub -ceq 'SOFTWARE\\Policies\\Microsoft\\Edge') { throw 'Access is denied.' }
  & $script:RealDel $Root $Sub $Name
}
# The drive fills up after the first save: every later save fails, and the first copy stays where it is.
$global:FakeSaveFailsFrom = 2
$res = Invoke-LsApply (Plan @($edge, $widgets) $false) (Ctx)
$global:FakeSaveFailsFrom = 0
$open = @(Open-Ids)
$changed = ((Snap) -cne $v0)
$global:Stuck = $false
$pb = $null
if ($open.Count -gt 0) { $pb = PutBack $open[0] }
Out-Test @{ stopped = $res.stopped; rows = (Rows $res); record = $res.record; open = $open; changed = $changed; pb = $(if ($pb) { Rows $pb } else { $null }); end = ((Snap) -ceq $v0); keys = ((Fake-KeyList) -ceq $k0); openEnd = @(Open-Ids).Count }`);
  assert.strictEqual(out.stopped, 'lost');
  assert.strictEqual(out.rows['edge-bg'], 'refused:lost-stuck');
  assert.strictEqual(out.changed, true, 'Edge is still switched off');
  assert.strictEqual(out.open.length, 1, 'the first copy of the record is still on the PC, and open');
  // The answer must not say "no record": it names the record that is there.
  assert.strictEqual(out.record, out.open[0]);
  assert.strictEqual(out.pb['edge-bg'], 'back');
  assert.deepStrictEqual([out.end, out.keys, out.openEnd], [true, true, 0], 'put back from that copy ends on the customer\u2019s own settings');
});

test('an Apply that loses its record, puts the change straight back, and cannot remove a key it made: counted in "keys", and the record is kept for it', { skip }, () => {
  const out = run(`
$v0 = Snap; $k0 = Fake-KeyList
$script:RealDelKey = \${function:Reg-DelKeyIfEmpty}
$global:NoDel = $true
function Reg-DelKeyIfEmpty([string]$Root, [string]$Sub) {
  $l = Reg-List $Root $Sub
  if ($global:NoDel -and $null -ne $l -and @($l.values).Count -eq 0 -and @($l.keys).Count -eq 0) { throw 'Access is denied.' }
  & $script:RealDelKey $Root $Sub
}
# The save after Chrome's change fails once (the record is lost at that moment); the next save works again.
$script:RealSave2 = \${function:Save-LsRecord}
$global:N = 0
function Save-LsRecord($Rec) { $global:N++; if ($global:N -eq 2 -or $global:N -eq 3) { throw 'There is not enough space on the disk.' }; & $script:RealSave2 $Rec }
$res = Invoke-LsApply (Plan @($chrome) $false) (Ctx)
$open = @(Open-Ids)
$vals = ((Snap) -ceq $v0); $keysSame = ((Fake-KeyList) -ceq $k0)
$global:NoDel = $false
$pb = $null
if ($open.Count -gt 0) { $pb = PutBack $open[0] }
Out-Test @{ stopped = $res.stopped; rows = (Rows $res); keys = $res.keys; record = $res.record; open = $open; vals = $vals; keysSame = $keysSame; pb = $(if ($pb) { Rows $pb } else { $null }); endKeys = ((Fake-KeyList) -ceq $k0); openEnd = @(Open-Ids).Count }`);
  assert.strictEqual(out.stopped, 'lost');
  assert.strictEqual(out.vals, true, 'the setting is as it was');
  assert.strictEqual(out.keysSame, false, 'but two empty keys of ours are still there');
  // The row is "put straight back" (it was), not "still switched off"; the key is counted on its own.
  assert.deepStrictEqual(out.rows, { 'chrome-bg': 'refused:lost-back' });
  assert.strictEqual(out.keys, 1);
  assert.strictEqual(out.open.length, 1, 'the record is kept while a key of ours is on the PC');
  assert.strictEqual(out.record, out.open[0]);
  assert.deepStrictEqual(out.pb, { 'chrome-bg': 'already' });
  assert.deepStrictEqual([out.endKeys, out.openEnd], [true, 0]);
});

test('a record kept only for the one-a-day setting, where it was not sure that System Restore was off: the record says truthfully that it was switched on, and put back says what Windows says then', { skip }, () => {
  const out = run(`
$fk = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore'
$script:RealSet = \${function:Reg-Set}
$global:FreqWrites = 0
$global:FreqDrop = $true
# Windows takes the first write (the limit lifted) and silently drops the next (the limit put back).
function Reg-Set([string]$Root, [string]$Sub, [string]$Name, $Val) {
  if ($Name -ceq 'SystemRestorePointCreationFrequency') { $global:FreqWrites++; if ($global:FreqDrop -and $global:FreqWrites -gt 1) { return } }
  & $script:RealSet $Root $Sub $Name $Val
}
function Try-It([bool]$offSince) {
  Fake-Reset; $global:FakeLog.Clear(); Make-Pc
  if (Test-Path -LiteralPath $global:FakeDir) { Remove-Item -LiteralPath $global:FakeDir -Recurse -Force }
  Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'dword'; d = 1440 }
  # Windows says off, yet restore points exist: "cannot be sure".
  $global:FakeSrOn = $false; $global:FakePoints = @{ ok = $true; mine = 0; other = 2 }; $global:FakeRpFails = $true
  $global:FreqWrites = 0; $global:FreqDrop = $true
  $v0 = Snap
  $res = Invoke-LsApply (Plan @($widgets) $true) (Ctx)
  $rec = $null
  if ($res.record) { $rec = (Read-LsRecord $res.record).record }
  $global:FreqDrop = $false
  # The customer switches System Restore off by hand before the put back (their restore points go with it: their choice).
  if ($offSince) { $global:FakeSrOn = $false }
  $global:FakeLog.Clear()
  $pb = $null
  if ($res.record) { $pb = PutBack $res.record }
  return @{ restore = $res.restore; record = [bool]$res.record; rec = $(if ($rec) { $rec.restore } else { $null }); pb = $(if ($pb) { $pb.restore } else { $null }); state = $(if ($pb) { $pb.state } else { '' }); sr = $global:FakeSrOn; srLog = @($global:FakeLog | Where-Object { $_ -match '^sr ' }); end = ((Snap) -ceq $v0); open = @(Open-Ids).Count }
}
Out-Test @{ a = (Try-It $false); b = (Try-It $true) }`);
  for (const c of [out.a, out.b]) {
    assert.deepStrictEqual([c.restore.switchedOn, c.restore.wasOn, c.restore.freqLeft, c.restore.srLeft], [true, null, true, '']);
    assert.strictEqual(c.record, true, 'the record is kept for the one-a-day setting');
    // What the kept record says of System Restore is what the answer said: switched on, not known to have been off.
    assert.deepStrictEqual([c.rec.switchedOn, c.rec.srWasOn, c.rec.freqSet], [true, null, true]);
    assert.strictEqual(c.pb.freq, 'back');
    assert.deepStrictEqual(c.srLog, [], 'put back never switches it off where "off before" was not sure');
    assert.deepStrictEqual([c.state, c.end, c.open], ['back', true, 0]);
  }
  assert.deepStrictEqual([out.a.pb.systemRestore, out.a.sr], ['kept', true], 'left on, and said');
  assert.deepStrictEqual([out.b.pb.systemRestore, out.b.sr], ['already', false], 'off now by the customer\u2019s own doing: not called "left on"');
});
