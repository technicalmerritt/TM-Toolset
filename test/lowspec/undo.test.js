'use strict';
// Low-spec PC: the promise "every change that is reported done can be put back".
//
// lowspec.ps1's own Apply and Put back run here against a made-up registry,
// from every state a setting can plausibly be found in. For each one, either
// the row is refused with nothing changed, or put back restores exactly what
// was there. A change that is made and then cannot be put back is the fault
// these tests exist to stop.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { LS, PWSH, SID, OFF, runPs } = require('./helpers');
const C = require(path.join(LS, 'catalogue'));

const skip = PWSH ? false : 'TM_TEST_PWSH is not set';
const U = SID.toLowerCase();
const KEYS = {
  dsh: 'hklm|software\\policies\\microsoft\\dsh',
  edge: 'hklm|software\\policies\\microsoft\\edge',
  urunOk: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\explorer\\startupapproved\\run',
  personalize: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\themes\\personalize',
  metrics: 'hku|' + U + '\\control panel\\desktop\\windowmetrics',
  advanced: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\explorer\\advanced',
  copilot: 'hku|' + U + '_classes\\local settings\\software\\microsoft\\windows\\currentversion\\appmodel\\systemappdata\\microsoft.copilot_8wekyb3d8bbwe\\copilotstartuptask',
};

// A made-up PC: one person signed in, one start-up program, Copilot set to start.
const PC = `
$sid = $global:Sid
Fake-MakeKey 'HKU' $sid
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
Fake-Put 'HKU' ($sid + '\\Control Panel\\Desktop\\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
Fake-Run 'urun' 'Spotify' '"C:\\Program Files\\Spotify\\Spotify.exe" --autostart'
$app = $sid + '_Classes\\' + $script:LsAppRoot + '\\Microsoft.Copilot_8wekyb3d8bbwe\\CopilotStartupTask'
Fake-Put 'HKU' $app 'State' @{ t = 'dword'; d = 2 }
$ctx = @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow }
function Plan($rows, $rp) { return @{ sid = $sid; app = '0.97.0'; restorePoint = [bool]$rp; reading = @{ at = 1798540920000; memUsedGB = 3.2; memTotalGB = 3.9; cpuPct = 6; diskPct = 38; procs = 151; startup = 11; startSec = 161 }; rows = @($rows) } }
$spotify = @{ kind = 'startup'; id = 'su-spotify'; place = 'urun'; name = 'Spotify' }
function Snap { return (ConvertTo-Json (Fake-Dump) -Depth 8 -Compress) }
function Result($extra) { $o = @{ log = @($global:FakeLog); files = (Fake-Files); reg = (Fake-Dump); sr = $global:FakeSrOn }; foreach ($k in $extra.Keys) { $o[$k] = $extra[$k] }; Out-Test $o }
`;
const run = (body) => runPs(PC + body).out;
const by = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.result + (r.why ? ':' + r.why : '')]));
// Empty keys do not count: Windows keeps them, and they hold nothing.
const strip = (t) => { const o = typeof t === 'string' ? JSON.parse(t) : t; for (const k of Object.keys(o)) if (Object.keys(o[k]).length === 0) delete o[k]; return o; };
const writes = (log) => log.filter((l) => /^(set|del|delkey|sr) |^rp$/.test(l));

// ---- 1. each kind of row, found holding a value of the wrong kind ----------------

// For each: how the PC is set beforehand, the row chosen, and where that value lives.
const WRONG_KIND = [
  { what: 'an all-users setting (Edge) left as text by a sloppy "reg add"', id: 'edge-bg', row: "@{ kind = 'fixed'; id = 'edge-bg' }",
    set: "Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'BackgroundModeEnabled' @{ t = 'sz'; d = '1' }", key: KEYS.edge, name: 'BackgroundModeEnabled', val: { t: 'sz', d: '1' } },
  { what: 'an all-users setting (Widgets) held as bytes', id: 'widgets', row: "@{ kind = 'fixed'; id = 'widgets' }",
    set: "Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Dsh' 'AllowNewsAndInterests' @{ t = 'bin'; d = '01000000' }", key: KEYS.dsh, name: 'AllowNewsAndInterests', val: { t: 'bin', d: '01000000' } },
  { what: 'one person\u2019s setting (window animations) held as a number where Windows keeps text', id: 'effects', row: "@{ kind = 'fixed'; id = 'effects' }",
    set: "Fake-Put 'HKU' ($sid + '\\Control Panel\\Desktop\\WindowMetrics') 'MinAnimate' @{ t = 'dword'; d = 1 }", key: KEYS.metrics, name: 'MinAnimate', val: { t: 'dword', d: 1 } },
  { what: 'one person\u2019s setting (see-through windows) held as text where Windows keeps a number', id: 'effects', row: "@{ kind = 'fixed'; id = 'effects' }",
    set: "Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize') 'EnableTransparency' @{ t = 'sz'; d = '1' }", key: KEYS.personalize, name: 'EnableTransparency', val: { t: 'sz', d: '1' } },
  { what: 'a start-up switch that is not Windows\u2019 own 12 bytes', id: 'su-steam', row: "@{ kind = 'startup'; id = 'su-steam'; place = 'urun'; name = 'Steam' }",
    set: "Fake-Run 'urun' 'Steam' '\"C:\\Program Files (x86)\\Steam\\steam.exe\" -silent'; Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Steam' @{ t = 'bin'; d = '02000000' }", key: KEYS.urunOk, name: 'Steam', val: { t: 'bin', d: '02000000' } },
  { what: 'a start-up switch held as a number', id: 'su-steam', row: "@{ kind = 'startup'; id = 'su-steam'; place = 'urun'; name = 'Steam' }",
    set: "Fake-Run 'urun' 'Steam' '\"C:\\Program Files (x86)\\Steam\\steam.exe\" -silent'; Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Steam' @{ t = 'dword'; d = 2 }", key: KEYS.urunOk, name: 'Steam', val: { t: 'dword', d: 2 } },
  { what: 'a Windows app\u2019s start-up switch held as text', id: 'app-copilot', row: "@{ kind = 'app'; id = 'app-copilot'; app = 'copilot'; task = 'CopilotStartupTask' }",
    set: "Fake-Put 'HKU' $app 'State' @{ t = 'sz'; d = '2' }", key: KEYS.copilot, name: 'State', val: { t: 'sz', d: '2' } },
  { what: 'a Windows app\u2019s start-up switch holding a number Windows does not use', id: 'app-copilot', row: "@{ kind = 'app'; id = 'app-copilot'; app = 'copilot'; task = 'CopilotStartupTask' }",
    set: "Fake-Put 'HKU' $app 'State' @{ t = 'dword'; d = 7 }", key: KEYS.copilot, name: 'State', val: { t: 'dword', d: 7 } },
  { what: 'a Windows app\u2019s start-up switch that is not there at all', id: 'app-copilot', row: "@{ kind = 'app'; id = 'app-copilot'; app = 'copilot'; task = 'CopilotStartupTask' }",
    set: "Reg-Del 'HKU' $app 'State'; $global:FakeLog.Clear()", key: KEYS.copilot, name: 'State', val: undefined },
];

for (const c of WRONG_KIND) {
  test('a setting already held in an unusual way is refused, nothing of it is changed, and the rest of the run can still be put back: ' + c.what, { skip }, () => {
    const out = run(`
${c.set}
$before = Snap
$res = Invoke-LsApply (Plan @(${c.row}, $spotify) $false) $ctx
$afterApply = Fake-Dump
$applyLog = @($global:FakeLog)
$read = Read-LsRecord ([string]$res.record)
$listed = @(Get-LsRecords)
$pb = $null
if ($read.record) { $pb = Invoke-LsPutBack $read.record @{ now = [datetime]::UtcNow } }
Result @{ res = $res; before = $before; afterApply = $afterApply; applyLog = $applyLog; readError = $read.error; listed = $listed.Count; pb = $pb; after = (Snap) }`);
    // The odd row: refused, with the reason the page turns into plain words.
    assert.deepStrictEqual(by(out.res.rows), { [c.id]: 'refused:unexpected', 'su-spotify': 'done' });
    // Nothing of it was written: the value is exactly as it was found.
    assert.deepStrictEqual((out.afterApply[c.key] || {})[c.name], c.val);
    const esc = c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.deepStrictEqual(out.applyLog.filter((l) => new RegExp(':: ' + esc + '$').test(l)), [], 'no write to the refused setting');
    if (c.id === 'effects') {
      // A row with several values is all or nothing: its other values were not touched either.
      assert.deepStrictEqual(writes(out.applyLog), ['set HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run :: Spotify']);
    }
    // The other row was made, its record reads back, is listed, and goes back.
    assert.deepStrictEqual(out.afterApply[KEYS.urunOk].Spotify, { t: 'bin', d: OFF });
    assert.ok(out.readError === null || out.readError === undefined, 'the record must read back through the check put back uses: ' + out.readError);
    assert.strictEqual(out.listed, 1, 'and be offered for "Put everything back"');
    assert.ok(out.pb, 'put back ran');
    assert.deepStrictEqual(out.pb.rows.map((r) => r.result), ['back']);
    assert.deepStrictEqual(strip(out.after), strip(out.before), 'the PC is exactly as it was found');
    // The record never held the refused row.
    const rec = JSON.parse(Object.values(out.files)[0]);
    assert.strictEqual(rec.rows.length, 1);
    assert.strictEqual(rec.rows[0].name, 'Spotify');
  });
}

test('a refused row alone: nothing is written, no record is made, and the answer says so', { skip }, () => {
  const out = run(`
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'BackgroundModeEnabled' @{ t = 'sz'; d = '1' }
$before = Snap
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'edge-bg' }) $true) $ctx
Result @{ res = $res; before = $before; after = (Snap) }`);
  assert.deepStrictEqual(by(out.res.rows), { 'edge-bg': 'refused:unexpected' });
  assert.strictEqual(out.res.ok, true);
  assert.strictEqual(out.res.record, null);
  assert.deepStrictEqual(out.log, [], 'not even the restore point: there was nothing to protect');
  assert.deepStrictEqual(out.files, {});
  assert.strictEqual(out.after, out.before);
});

test('the words for a refused row say what is wrong and what to do, for every kind of row', () => {
  const refs = C.FIXED.map((id) => ({ kind: 'fixed', id })).concat([{ kind: 'startup', place: 'urun', name: 'Spotify' }, { kind: 'app', app: 'copilot' }]);
  for (const ref of refs) {
    const t = C.refusedText(ref, C.rowName(ref, ''), 'unexpected');
    assert.match(t.text, /^This is already set on this PC in an unusual way, which TM Toolset could not be sure of putting back exactly as it was, so it was left alone\. Nothing was changed and nothing is recorded\. To do it by hand: /, JSON.stringify(ref));
    // The named Windows place: where to change it by hand.
    assert.match(t.text, /To do it by hand: (Settings, |right-click the taskbar|in Edge, open Settings|in Chrome, open Settings)/);
    assert.doesNotMatch(t.text, /HKEY|HKLM|HKU|registry|REG_|dword/i, 'plain words only');
  }
  assert.strictEqual(C.refusedText({ kind: 'startup', place: 'urun', name: 'Spotify' }, 'Spotify', 'unexpected').open, 'startup-apps');
});

// ---- 2. a record that would not read back: nothing at all is changed -------------

const NOTHING = (out, why) => {
  assert.strictEqual(out.res.ok, false);
  assert.strictEqual(out.res.stopped, 'record');
  assert.strictEqual(out.res.record, null);
  assert.strictEqual(out.res.why, why);
  assert.deepStrictEqual(writes(out.log), [], 'nothing was written: no setting, no System Restore, no restore point');
  assert.deepStrictEqual(out.files, {}, 'and no half-made record is left on the PC');
  assert.strictEqual(out.after, out.before, 'the PC is exactly as it was');
  assert.strictEqual(out.listed, 0);
};
const ALL = "@(@{ kind = 'fixed'; id = 'widgets' }, @{ kind = 'fixed'; id = 'edge-bg' }, @{ kind = 'fixed'; id = 'effects' }, $spotify, @{ kind = 'app'; id = 'app-copilot'; app = 'copilot'; task = 'CopilotStartupTask' })";
const TRY = `
$global:FakeSrOn = $false
$before = Snap
$res = Invoke-LsApply (Plan ${ALL} $true) $ctx
$listed = @(Get-LsRecords)
Result @{ res = $res; before = $before; after = (Snap); listed = $listed.Count }`;

test('a record that would not read back: the PC\u2019s date is wrong, so Apply stops with nothing changed', { skip }, () => {
  // A flat clock battery: the PC thinks it is 2015. A record dated then is one
  // "list" and "put back" would not believe, so no change may be made from it.
  const out = run(`
$ctx.now = (New-Object datetime 2015, 3, 2, 9, 30, 0, ([DateTimeKind]::Utc))
${TRY}`);
  NOTHING(out, 'clock');
});

test('a record that would not read back: the file just saved could have been written by someone else', { skip }, () => {
  const out = run(`
$script:PlainSec = \${function:Get-LsSecurity}
function Get-LsSecurity([string]$Path) {
  if ($Path -like '*.json') { return @{ owner = 'S-1-5-21-1111111111-2222222222-3333333333-1002'; link = $false; rules = @() } }
  return (& $script:PlainSec $Path)
}
${TRY}`);
  NOTHING(out, 'save');
});

test('a record that would not read back: whatever the reason, the same check put back uses decides, and nothing is written', { skip }, () => {
  // Stands for any way the record and its check could ever disagree: the check
  // says no, so Apply has nothing it is allowed to work from.
  const out = run(`
function Test-LsRecord($o) { return 'row' }
${TRY}`);
  NOTHING(out, 'save');
});

test('a record that reads back as something else (other rows, another person) is not acted on either', { skip }, () => {
  const out = run(`
$script:PlainRead = \${function:Read-LsRecord}
function Read-LsRecord([string]$Id, [switch]$FolderChecked) {
  $r = & $script:PlainRead $Id
  if ($r.record -and -not $global:Honest) { $r.record.rows = @($r.record.rows | Select-Object -First 2) }
  return $r
}
$global:Honest = $false
$global:FakeSrOn = $false
$before = Snap
$res = Invoke-LsApply (Plan ${ALL} $true) $ctx
$global:Honest = $true
$listed = @(Get-LsRecords)
Result @{ res = $res; before = $before; after = (Snap); listed = $listed.Count }`);
  NOTHING(out, 'save');
});

test('the undo record cannot be saved at all: nothing is changed', { skip }, () => {
  const out = run(`
function Save-LsRecord($Rec) { throw 'The disk is full.' }
${TRY}`);
  NOTHING(out, 'save');
});

test('Apply writes only from the record as it was read back: the first thing it does is save it and read it', { skip }, () => {
  const out = run(`
$script:PlainRead = \${function:Read-LsRecord}
function Read-LsRecord([string]$Id, [switch]$FolderChecked) { [void]$global:FakeLog.Add('read'); return (& $script:PlainRead $Id) }
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan ${ALL} $true) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(Object.values(by(out.res.rows)), ['done', 'done', 'done', 'done', 'done']);
  assert.deepStrictEqual(out.log.slice(0, 2), ['save 5', 'read'], 'saved with every row, then read back, before anything else');
  const first = out.log.findIndex((l) => /^(set|del|sr) |^rp$/.test(l));
  assert.ok(first > 1, 'no write, and no System Restore switch, before the record has been read back');
});

// ---- 3. every row the catalogue can offer, from every plausible state ------------

// The made-up PC for the walk, the states, and the judge. All in PowerShell, in
// one run per kind of row, so thousands of cases stay quick.
const WALK = `
$sid = $global:Sid
$ctx = @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow }
function Plan($rows) { return @{ sid = $sid; app = '0.97.0'; restorePoint = $false; reading = $null; rows = @($rows) } }
function Reset-Pc {
  Fake-Reset; $global:FakeLinks = @{}
  $global:FakeLog.Clear()
  if (Test-Path -LiteralPath $global:FakeDir) { Get-ChildItem -LiteralPath $global:FakeDir -File | Remove-Item -Force }
  Fake-MakeKey 'HKU' $sid
  Fake-StandardUser $sid
}
# Every value on the PC, as one text. Keys that hold nothing do not count.
function Snap {
  $lines = @()
  foreach ($k in @($global:FakeReg.Keys | Sort-Object)) {
    foreach ($n in @($global:FakeReg[$k].Keys | Sort-Object)) {
      $e = $global:FakeReg[$k][$n]
      $lines += ($k + ' :: ' + $e.name + ' = ' + $e.val.t + ':' + [string]$e.val.d)
    }
  }
  return ($lines -join [char]10)
}
# Every key that exists at all, anywhere (TM Toolset must not leave one behind
# that it made, at any level, nor take one away that was there before).
function PolKeys { return (Fake-KeyList) }

$long64 = 'x' * 64
$long65 = 'x' * 65
$States = @(
  @{ n = 'not there'; v = $null },
  @{ n = 'number 0'; v = @{ t = 'dword'; d = 0 } },
  @{ n = 'number 1'; v = @{ t = 'dword'; d = 1 } },
  @{ n = 'number 2'; v = @{ t = 'dword'; d = 2 } },
  @{ n = 'number 3'; v = @{ t = 'dword'; d = 3 } },
  @{ n = 'number 4'; v = @{ t = 'dword'; d = 4 } },
  @{ n = 'number 5'; v = @{ t = 'dword'; d = 5 } },
  @{ n = 'number 4294967295'; v = @{ t = 'dword'; d = 4294967295 } },
  @{ n = 'text 0'; v = @{ t = 'sz'; d = '0' } },
  @{ n = 'text 1'; v = @{ t = 'sz'; d = '1' } },
  @{ n = 'empty text'; v = @{ t = 'sz'; d = '' } },
  @{ n = 'text yes'; v = @{ t = 'sz'; d = 'yes' } },
  @{ n = 'text of 64'; v = @{ t = 'sz'; d = $long64 } },
  @{ n = 'text of 65'; v = @{ t = 'sz'; d = $long65 } },
  @{ n = 'bytes off (03)'; v = @{ t = 'bin'; d = '030000000000000000000000' } },
  @{ n = 'bytes on (02)'; v = @{ t = 'bin'; d = '020000000000000000000000' } },
  @{ n = 'bytes on (06)'; v = @{ t = 'bin'; d = '060000000000000000000000' } },
  @{ n = 'bytes off with a time'; v = @{ t = 'bin'; d = '0300000012345678abcdef01' } },
  @{ n = 'bytes off (07)'; v = @{ t = 'bin'; d = '070000000000000000000000' } },
  @{ n = '4 bytes'; v = @{ t = 'bin'; d = '02000000' } },
  @{ n = 'no bytes'; v = @{ t = 'bin'; d = '' } },
  @{ n = '13 bytes'; v = @{ t = 'bin'; d = '02000000000000000000000000' } },
  @{ n = '65 bytes'; v = @{ t = 'bin'; d = ('ab' * 65) } },
  @{ n = 'a kind Windows has that TM Toolset never writes'; v = @{ t = 'other' } },
  @{ n = 'text with %NAMES% in it'; v = @{ t = 'esz'; d = '%SystemRoot%\\x' } }
)
function State($name) { foreach ($s in $States) { if ($s.n -ceq $name) { return $s } }; throw ('no state ' + $name) }

# The judge, written out separately from the script's own test: may this state be
# changed and put back? (The record can hold: fixed = not there, or the
# setting's own kind; start-up = not there, or 12 bytes; app = a number 0 to 4.)
function Judge($kind, $want, $st) {
  $v = $st.v
  if ($null -eq $v) { return ($kind -ne 'app') }
  if ($v.t -eq 'dword') { if ($kind -eq 'app') { return ($v.d -le 4) }; return ($kind -eq 'fixed' -and $want.t -eq 'dword') }
  if ($v.t -eq 'sz') { return ($kind -eq 'fixed' -and $want.t -eq 'sz' -and $v.d.Length -le 64) }
  if ($v.t -eq 'bin') { return ($kind -eq 'startup' -and $v.d.Length -eq 24) }
  return $false
}
function Same($want, $st) {
  if ($null -eq $st.v -or $st.v.t -ne $want.t) { return $false }
  return ([string]$st.v.d -ceq [string]$want.d)
}

$global:Fails = New-Object System.Collections.ArrayList
$global:Tally = @{ cases = 0; done = 0; already = 0; refused = 0 }
function Fail($what, $msg) { if ($global:Fails.Count -lt 40) { [void]$global:Fails.Add($what + ' -> ' + $msg) } }

# One case: set the PC up, put each value in its state, apply the one row, judge.
function Run-Case($what, $row, [scriptblock]$Setup, $With, $sts) {
  Reset-Pc
  & $Setup $With
  $t = Get-LsTargets $row $sid
  if ($null -eq $t) { Fail $what 'the row has no place to write: the made-up PC is wrong'; return }
  $items = @($t.items)
  $names = @()
  $allOk = $true; $allSame = $true
  for ($n = 0; $n -lt $items.Count; $n++) {
    $st = $sts[$n]
    $names += $st.n
    if ($null -ne $st.v) { Fake-Put $items[$n].root $items[$n].sub $items[$n].name $st.v }
    if (-not (Judge $row.kind $items[$n].want $st)) { $allOk = $false }
    if (-not (Same $items[$n].want $st)) { $allSame = $false }
  }
  $what = $what + ' [' + ($names -join ' | ') + ']'
  $expect = 'done'
  if (-not $allOk) { $expect = 'refused' } elseif ($allSame) { $expect = 'already' }
  $before = Snap; $polBefore = PolKeys
  $global:FakeLog.Clear()
  $global:Tally.cases++
  $res = $null
  try { $res = Invoke-LsApply (Plan @($row)) $ctx } catch { Fail $what ('Apply threw: ' + $_.Exception.Message); return }
  $r = @($res.rows)[0]
  $got = [string]$r.result
  $wrote = @($global:FakeLog | Where-Object { $_ -match '^(set|del|delkey|sr) ' -or $_ -eq 'rp' })
  if ($got -ceq 'done') {
    # Reported done: it must be recorded, listed, and put back exactly.
    $global:Tally.done++
    $read = Read-LsRecord ([string]$res.record)
    if (-not $read.record) { Fail $what ('reported done, but its undo record does not read back (' + $read.error + '): it can never be put back'); return }
    if (@(Get-LsRecords).Count -ne 1) { Fail $what 'reported done, but the record is not listed'; return }
    foreach ($i in $items) { if (-not (Test-LsSame (ConvertTo-LsVal (Reg-Get $i.root $i.sub $i.name)) $i.want)) { Fail $what 'reported done, but a value is not as TM Toolset sets it' } }
    $pb = Invoke-LsPutBack $read.record @{ now = [datetime]::UtcNow }
    foreach ($b in @($pb.rows)) { if ($b.result -cne 'back') { Fail $what ('put back said ' + $b.result + ':' + $b.why) } }
    if ((Snap) -cne $before) { Fail $what 'put back did not restore exactly what was there' }
    if ((PolKeys) -cne $polBefore) { Fail $what 'put back left a key behind that TM Toolset made, or took one away' }
  } else {
    # Refused, or nothing to do: nothing changed, nothing recorded.
    $global:Tally[$got]++
    if ($wrote.Count -gt 0) { Fail $what ('not done (' + $got + ':' + $r.why + '), yet something was written: ' + ($wrote -join '; ')) }
    if ((Snap) -cne $before) { Fail $what ('not done (' + $got + '), yet the PC changed') }
    if ($null -ne $res.record -or @(Get-ChildItem -LiteralPath $global:FakeDir -File -ErrorAction SilentlyContinue).Count -gt 0) { Fail $what 'not done, yet an undo record was left' }
    if ($got -ceq 'refused' -and $r.why -cne 'unexpected') { Fail $what ('refused for the wrong reason: ' + $r.why) }
  }
  if ($got -cne $expect) { Fail $what ('expected ' + $expect + ', got ' + $got + ':' + $r.why) }
}

# A row with one value: every state. A row with several: each value through
# every state while the others are all not there, all on, or all off; then a
# fixed scatter of full mixes.
function Walk-Row($what, $row, [scriptblock]$Setup, $With) {
  Reset-Pc
  & $Setup $With
  $items = @((Get-LsTargets $row $sid).items)
  if ($items.Count -eq 1) { foreach ($s in $States) { Run-Case $what $row $Setup $With @($s) }; return }
  $grounds = @('not there', 'on', 'off')
  for ($n = 0; $n -lt $items.Count; $n++) {
    foreach ($s in $States) {
      foreach ($g in $grounds) {
        $sts = @()
        for ($m = 0; $m -lt $items.Count; $m++) {
          if ($m -eq $n) { $sts += $s; continue }
          $want = $items[$m].want
          if ($g -eq 'not there') { $sts += (State 'not there') }
          elseif ($g -eq 'off') { if ($want.t -eq 'dword') { $sts += (State 'number 0') } else { $sts += (State 'text 0') } }
          else { if ($want.t -eq 'dword') { $sts += (State 'number 1') } else { $sts += (State 'text 1') } }
        }
        Run-Case $what $row $Setup $With $sts
      }
    }
  }
  [long]$seed = 20261229
  for ($c = 0; $c -lt 80; $c++) {
    $sts = @()
    for ($m = 0; $m -lt $items.Count; $m++) { $seed = ([long]$seed * 1103515245 + 12345) % 2147483648; $sts += $States[[int](($seed -shr 8) % $States.Count)] }
    Run-Case $what $row $Setup $With $sts
  }
}
function Walk-Out($covered) { Out-Test @{ fails = @($global:Fails); tally = $global:Tally; covered = @($covered); states = $States.Count } }
`;

const walk = (body) => runPs(WALK + body).out;
const checkWalk = (t, out, covered, least) => {
  t.diagnostic('walked ' + out.tally.cases + ' cases over ' + out.states + ' states: ' + out.tally.done + ' changed and put back exactly, ' + out.tally.refused + ' refused with nothing changed, ' + out.tally.already + ' already off');
  assert.deepStrictEqual(out.fails, [], out.fails.length + ' case(s) broke the promise; the first few:\n' + out.fails.slice(0, 8).join('\n'));
  assert.deepStrictEqual(out.covered, covered, 'every row the catalogue can offer was walked');
  assert.ok(out.tally.cases >= least, 'cases walked: ' + out.tally.cases);
  assert.strictEqual(out.tally.done + out.tally.already + out.tally.refused, out.tally.cases);
  // Not an empty promise: plenty were changed and put back, and plenty were refused.
  assert.ok(out.tally.done > 0 && out.tally.refused > 0 && out.tally.already > 0, JSON.stringify(out.tally));
};

test('every setting the catalogue can offer (Widgets, News, Edge, Chrome, window effects), from every state: refused with nothing changed, or put back exactly', { skip }, (t) => {
  const out = walk(`
$covered = @()
foreach ($f in $script:LsFixed) {
  $covered += $f.id
  Walk-Row ('setting ' + $f.id) @{ kind = 'fixed'; id = $f.id } { param($x) } $null
}
Walk-Out $covered`);
  checkWalk(t, out, C.FIXED, 25 * 3 + (2 * 25 * 3 + 80) + (3 * 25 * 3 + 80));
});

test('a start-up program in every one of Windows\u2019 start-up lists, from every state: refused with nothing changed, or put back exactly', { skip }, (t) => {
  const out = walk(`
$covered = @()
foreach ($p in $script:LsPlaces) {
  $covered += $p.place
  $place = $p.place
  if ($p.run -ne '') {
    Walk-Row ('start-up ' + $place) @{ kind = 'startup'; id = 'su-demo'; place = $place; name = 'Demo Player' } { param($x) Fake-Run $x 'Demo Player' '"C:\\Program Files\\Demo\\demo.exe" -tray' } $place
  } else {
    Walk-Row ('start-up ' + $place) @{ kind = 'startup'; id = 'su-demo'; place = $place; name = 'Demo Player.lnk' } { param($x) $global:FakeLinks[(Get-LsStartupFolder $x $sid)] = @(@{ name = 'Demo Player.lnk'; target = 'C:\\Program Files\\Demo\\demo.exe' }) } $place
  }
}
Walk-Out $covered`);
  checkWalk(t, out, C.PLACES, 25 * 5);
});

test('every Windows app with its own start-up switch, from every state: refused with nothing changed, or put back exactly', { skip }, (t) => {
  const out = walk(`
$covered = @()
foreach ($a in $script:LsApps) {
  $covered += $a.app
  $key = $sid + '_Classes\\' + $script:LsAppRoot + '\\' + $a.pfn + '\\DemoStartupTask'
  Walk-Row ('app ' + $a.app) @{ kind = 'app'; id = 'app-demo'; app = $a.app; task = 'DemoStartupTask' } { param($x) Fake-MakeKey 'HKU' $x } $key
}
Walk-Out $covered`);
  checkWalk(t, out, C.APPS, 25 * 4);
});

test('the script has one test for "can this be put back", and both Apply and the record check ask it', () => {
  const fs = require('node:fs');
  const text = fs.readFileSync(path.join(LS, 'lowspec.ps1'), 'utf8');
  const body = (name) => { const at = text.indexOf('\nfunction ' + name + '('); assert.ok(at > 0, name); const end = text.indexOf('\nfunction ', at + 10); return text.slice(at, end < 0 ? text.length : end); };
  assert.match(body('Test-LsRecord'), /Test-LsBefore 'fixed'/);
  assert.match(body('Test-LsRecord'), /Test-LsBefore 'startup'/);
  assert.match(body('Test-LsRecord'), /Test-LsBefore 'app'/);
  const apply = body('Invoke-LsApply');
  assert.match(apply, /Test-LsBefore \$r\.kind \$i\.want \$clean/);
  // Apply saves its first record only through the door that reads it back, and
  // every write comes after that door in the file.
  const door = apply.indexOf('Start-LsRecord $draft');
  assert.ok(door > 0);
  for (const w of ['Reg-Set ', 'Write-LsVal ', 'Set-LsSystemRestore ', 'New-LsRestorePoint', 'Reg-Del ']) {
    let at = apply.indexOf(w);
    while (at >= 0) { assert.ok(at > door, w + 'before the record has been read back'); at = apply.indexOf(w, at + 1); }
  }
  assert.match(body('Start-LsRecord'), /Read-LsRecord \$Rec\.id/);
  assert.match(body('Read-LsRecord'), /Read-LsRecordFile \$file \$Id/);
  assert.match(body('Read-LsRecordFile'), /Read-LsRecordText \$text/);
  assert.match(body('Read-LsRecordText'), /Test-LsRecord \$o/);
});

// ---- 4. System Restore, where Windows will not say whether it is on ---------------

const SR = `
# $global:SrSays: what Windows says about System Restore. $null = it will not say; otherwise it says how things are.
function Get-LsSystemRestoreOn { if ($null -eq $global:SrSays) { return $null }; return $global:FakeSrOn }
function Step($o) { [void]$global:FakeLog.Add('step ' + $o.c) }
`;

test('System Restore not known: the record says "not known", it is switched on, and put back never switches it off', { skip }, () => {
  const out = run(SR + `
$global:SrSays = $null
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
$file = [System.IO.File]::ReadAllText((Join-Path $global:FakeDir ($res.record + '.json')))
$applyLog = @($global:FakeLog)
$global:FakeLog.Clear()
# Later, on any stick: Windows now says it is on (TM Toolset switched it on).
$global:SrSays = $true
$one = Invoke-LsPutBack (Read-LsRecord $res.record).record @{ now = [datetime]::UtcNow }
$two = Invoke-LsPutBack (Read-LsRecord $res.record).record @{ now = [datetime]::UtcNow }
Result @{ res = $res; file = $file; applyLog = $applyLog; one = $one; two = $two }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'done' });
  const rec = JSON.parse(out.file);
  // "Was it on: not known" is kept as exactly that, never as a guess.
  assert.strictEqual(rec.restore.srWasOn, null);
  assert.strictEqual(rec.restore.switchedOn, true);
  assert.strictEqual(rec.restore.made, true);
  assert.strictEqual(out.res.restore.wasOn, null);
  assert.strictEqual(out.res.restore.switchedOn, true);
  assert.deepStrictEqual(out.applyLog.filter((l) => /^sr /.test(l)), ['sr True']);
  // The page is told which: "not known", not "was off".
  // (and, Windows not saying afterwards either, "asked to switch it on", not "it is on now")
  assert.ok(out.applyLog.includes('step sr-on-unknown-asked'));
  assert.ok(!out.applyLog.includes('step sr-on') && !out.applyLog.includes('step sr-on-unknown'));
  // Put back: the setting goes back, System Restore stays on, and the answer says so.
  assert.deepStrictEqual(out.one.rows.map((r) => r.result), ['back']);
  assert.strictEqual(out.one.restore.systemRestore, 'kept');
  assert.deepStrictEqual(out.two, { ok: false, error: 'record', why: 'closed' }, 'a record already put back is not put back again');
  assert.deepStrictEqual(out.log.filter((l) => /^sr /.test(l)), [], 'System Restore was never switched off');
  assert.strictEqual(out.sr, true, 'still on: the customer\u2019s restore points are safe');
});

test('System Restore known to be off: the page is told "was off", and put back switches it off again', { skip }, () => {
  const out = run(SR + `
$global:SrSays = $false
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
$applyLog = @($global:FakeLog)
$global:SrSays = $true
$one = Invoke-LsPutBack (Read-LsRecord $res.record).record @{ now = [datetime]::UtcNow }
Result @{ res = $res; applyLog = $applyLog; one = $one }`);
  assert.ok(out.applyLog.includes('step sr-on'));
  assert.ok(!out.applyLog.includes('step sr-on-unknown'));
  assert.strictEqual(out.one.restore.systemRestore, 'back');
  assert.strictEqual(out.sr, false);
});

test('System Restore not known and no change made in the end: no record is left offering a put back that could do nothing', { skip }, () => {
  const out = run(SR + `
$global:SrSays = $null
$global:FakeSrOn = $false
$global:FakeRefuse['hklm|software\\policies\\microsoft\\dsh|allownewsandinterests'] = 'throw'
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
$listed = @(Get-LsRecords)
Result @{ res = $res; listed = $listed.Count }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'refused:windows' });
  assert.strictEqual(out.res.record, null);
  assert.deepStrictEqual(out.files, {});
  assert.strictEqual(out.listed, 0);
  // Main is still told, so the card can say System Restore was switched on and left on.
  assert.strictEqual(out.res.restore.switchedOn, true);
  assert.strictEqual(out.res.restore.wasOn, null);
  assert.strictEqual(out.sr, true);
});

test('System Restore known to be off and no change made in the end: the record stays, so put back can switch it off again', { skip }, () => {
  const out = run(SR + `
$global:SrSays = $false
$global:FakeSrOn = $false
$global:FakeRefuse['hklm|software\\policies\\microsoft\\dsh|allownewsandinterests'] = 'throw'
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
$global:SrSays = $true
$one = Invoke-LsPutBack (Read-LsRecord $res.record).record @{ now = [datetime]::UtcNow }
Result @{ res = $res; one = $one }`);
  assert.match(String(out.res.record), /^ls-/);
  assert.strictEqual(out.one.restore.systemRestore, 'back');
  assert.strictEqual(out.sr, false);
});

test('no change made in the end, but Windows\u2019 one-a-day restore point setting could not be put back: the record stays, and put back finishes the job', { skip }, () => {
  const out = run(SR + `
$global:SrSays = $true
$global:FakeSrOn = $true
$fk = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore'
Fake-Put 'HKLM' $fk 'SystemRestorePointCreationFrequency' @{ t = 'dword'; d = 1440 }
# Windows takes the first write (to 0) and refuses the next (back to 1440).
$global:FakeAllow['hklm|' + $fk.ToLower() + '|systemrestorepointcreationfrequency'] = 1
$global:FakeRefuse['hklm|software\\policies\\microsoft\\dsh|allownewsandinterests'] = 'throw'
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
$mid = ConvertTo-LsVal (Reg-Get 'HKLM' $fk 'SystemRestorePointCreationFrequency')
$listed = @(Get-LsRecords)
$global:FakeAllow.Clear(); $global:FakeRefuse.Clear()
$one = $null
if ($listed.Count -eq 1) { $one = Invoke-LsPutBack (Read-LsRecord $listed[0].id).record @{ now = [datetime]::UtcNow } }
$end = ConvertTo-LsVal (Reg-Get 'HKLM' $fk 'SystemRestorePointCreationFrequency')
Result @{ res = $res; mid = $mid; listed = $listed.Count; one = $one; end = $end }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'refused:windows' });
  assert.deepStrictEqual(out.mid, { t: 'dword', d: 0 }, 'left at 0 by the refused write');
  assert.strictEqual(out.listed, 1, 'the record is still there to put it back from');
  assert.strictEqual(out.one.restore.freq, 'back');
  assert.deepStrictEqual(out.end, { t: 'dword', d: 1440 });
  assert.strictEqual(out.sr, true, 'System Restore was on and stays on');
});
