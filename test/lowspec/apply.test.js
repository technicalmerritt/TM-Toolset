'use strict';
// Low-spec PC: apply and put back, against a made-up registry (lowspec.ps1's
// own logic under PowerShell 7, with the Windows-only layer swapped out).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PWSH, SID, OFF, PLANTED, runPs, tmpDir } = require('./helpers');

const skip = PWSH ? false : 'TM_TEST_PWSH is not set';
const U = SID.toLowerCase();
const KEYS = {
  dsh: 'hklm|software\\policies\\microsoft\\dsh',
  edge: 'hklm|software\\policies\\microsoft\\edge',
  chrome: 'hklm|software\\policies\\google\\chrome',
  feeds: 'hklm|software\\policies\\microsoft\\windows\\windows feeds',
  urunOk: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\explorer\\startupapproved\\run',
  mrunOk: 'hklm|software\\microsoft\\windows\\currentversion\\explorer\\startupapproved\\run',
  personalize: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\themes\\personalize',
  metrics: 'hku|' + U + '\\control panel\\desktop\\windowmetrics',
  advanced: 'hku|' + U + '\\software\\microsoft\\windows\\currentversion\\explorer\\advanced',
  copilot: 'hku|' + U + '_classes\\local settings\\software\\microsoft\\windows\\currentversion\\appmodel\\systemappdata\\microsoft.copilot_8wekyb3d8bbwe\\copilotstartuptask',
  freq: 'hklm|software\\microsoft\\windows nt\\currentversion\\systemrestore',
};

// A made-up PC: one person signed in, two start-up programs, Copilot set to start.
const PC = `
$sid = $global:Sid
Fake-MakeKey 'HKU' $sid
Fake-MakeKey 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced')
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize') 'EnableTransparency' @{ t = 'dword'; d = 1 }
Fake-Put 'HKU' ($sid + '\\Control Panel\\Desktop\\WindowMetrics') 'MinAnimate' @{ t = 'sz'; d = '1' }
Fake-Run 'urun' 'Spotify' '"${PLANTED.path}" --autostart --user=${PLANTED.account} --pc=${PLANTED.pc}'
Fake-Run 'mrun' 'Steam' '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent'
Fake-Put 'HKLM' 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' 'Steam' @{ t = 'bin'; d = '020000000000000000000000' }
$app = $sid + '_Classes\\' + $script:LsAppRoot + '\\Microsoft.Copilot_8wekyb3d8bbwe\\CopilotStartupTask'
Fake-Put 'HKU' $app 'State' @{ t = 'dword'; d = 2 }
$ctx = @{ sid = $sid; managed = $false; build = 26100; now = [datetime]::UtcNow }
function Plan($rows, $rp) { return @{ sid = $sid; app = '0.97.0'; restorePoint = [bool]$rp; reading = @{ at = 1798540920000; memUsedGB = 3.2; memTotalGB = 3.9; cpuPct = 6; diskPct = 38; procs = 151; startup = 11; startSec = 161 }; rows = @($rows) } }
$all = @(@{ kind = 'fixed'; id = 'widgets' }, @{ kind = 'fixed'; id = 'edge-bg' }, @{ kind = 'fixed'; id = 'effects' }, @{ kind = 'startup'; id = 'su-spotify'; place = 'urun'; name = 'Spotify' }, @{ kind = 'startup'; id = 'su-steam'; place = 'mrun'; name = 'Steam' }, @{ kind = 'app'; id = 'app-copilot'; app = 'copilot'; task = 'CopilotStartupTask' })
function Result($extra) { $o = @{ log = @($global:FakeLog); files = (Fake-Files); reg = (Fake-Dump); sr = $global:FakeSrOn }; foreach ($k in $extra.Keys) { $o[$k] = $extra[$k] }; Out-Test $o }
`;
const run = (body) => runPs(PC + body).out;
const recordsOf = (out) => Object.values(out.files).map((t) => JSON.parse(t));
const by = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.result + (r.why ? ':' + r.why : '')]));
// Every write the script may ever make lands in one of these places.
const ALLOWED = [
  /^(set|del) HKLM\\SOFTWARE\\Policies\\Microsoft\\Dsh :: AllowNewsAndInterests$/,
  /^(set|del) HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Feeds :: EnableFeeds$/,
  /^(set|del) HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge :: (StartupBoostEnabled|BackgroundModeEnabled)$/,
  /^(set|del) HKLM\\SOFTWARE\\Policies\\Google\\Chrome :: BackgroundModeEnabled$/,
  /^(set|del) HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize :: EnableTransparency$/,
  /^(set|del) HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001\\Control Panel\\Desktop\\WindowMetrics :: MinAnimate$/,
  /^(set|del) HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced :: TaskbarAnimations$/,
  /^(set|del) HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\(Run|Run32|StartupFolder) :: [^\\]+$/,
  /^(set|del) HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\(Run|StartupFolder) :: [^\\]+$/,
  /^(set|del) HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001_Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData\\(Microsoft\.Copilot|MSTeams|MicrosoftTeams|Microsoft\.YourPhone)_8wekyb3d8bbwe\\[A-Za-z0-9._-]+ :: State$/,
  /^(set|del) HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore :: SystemRestorePointCreationFrequency$/,
  // Keys TM Toolset itself had to make, removed again only when they hold nothing.
  /^delkey HKLM\\SOFTWARE\\Policies\\(Microsoft\\Dsh|Microsoft\\Windows\\Windows Feeds|Microsoft\\Windows|Microsoft\\Edge|Google\\Chrome|Google)$/,
  /^delkey HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\(Run|Run32|StartupFolder)$/,
  /^delkey HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\(Advanced|StartupApproved\\(Run|StartupFolder)|StartupApproved)$/,
  /^(save \d+|rp|sr (True|False))$/,
];
const onlyAllowed = (log) => { for (const l of log) assert.ok(ALLOWED.some((re) => re.test(l)), 'a write outside the fixed places: ' + l); };

test('apply: the undo record is on disk before the first change, and every change is read back', { skip }, () => {
  const out = run(`
$res = Invoke-LsApply (Plan $all $false) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'done', 'edge-bg': 'done', effects: 'done', 'su-spotify': 'done', 'su-steam': 'done', 'app-copilot': 'done' });
  const firstWrite = out.log.findIndex((l) => /^(set|del)/.test(l));
  assert.strictEqual(out.log[0], 'save 6', 'the record, with all six rows, is saved first');
  assert.ok(firstWrite > 0);
  onlyAllowed(out.log);
  // What was written.
  assert.deepStrictEqual(out.reg[KEYS.dsh].AllowNewsAndInterests, { t: 'dword', d: 0 });
  assert.deepStrictEqual(out.reg[KEYS.edge], { BackgroundModeEnabled: { t: 'dword', d: 0 }, StartupBoostEnabled: { t: 'dword', d: 0 } });
  assert.deepStrictEqual(out.reg[KEYS.personalize].EnableTransparency, { t: 'dword', d: 0 });
  assert.deepStrictEqual(out.reg[KEYS.metrics].MinAnimate, { t: 'sz', d: '0' });
  assert.deepStrictEqual(out.reg[KEYS.advanced].TaskbarAnimations, { t: 'dword', d: 0 });
  assert.deepStrictEqual(out.reg[KEYS.urunOk].Spotify, { t: 'bin', d: OFF });
  assert.deepStrictEqual(out.reg[KEYS.mrunOk].Steam, { t: 'bin', d: OFF });
  assert.deepStrictEqual(out.reg[KEYS.copilot].State, { t: 'dword', d: 1 });
  // The record: what it was before, what we set, and that Windows accepted it.
  const [rec] = recordsOf(out);
  assert.strictEqual(out.res.record, rec.id);
  assert.deepStrictEqual(Object.keys(rec), ['kind', 'v', 'id', 'at', 'app', 'build', 'sid', 'state', 'backAt', 'restore', 'readings', 'rows']);
  assert.strictEqual(rec.kind, 'tm-lowspec-undo');
  assert.strictEqual(rec.v, 1);
  assert.strictEqual(rec.app, '0.97.0');
  assert.strictEqual(rec.build, 26100);
  assert.strictEqual(rec.state, 'open');
  assert.strictEqual(rec.restore, null);
  assert.ok(Number.isInteger(rec.at));
  assert.strictEqual(rec.rows.length, 6);
  assert.ok(rec.rows.every((r) => r.ok === true));
  const steam = rec.rows.find((r) => r.name === 'Steam');
  assert.deepStrictEqual(steam, { kind: 'startup', place: 'mrun', name: 'Steam', scope: 'machine', ok: true, madeKey: false, vals: [{ b: { t: 'bin', d: '020000000000000000000000' }, a: { t: 'bin', d: OFF }, k: 0 }] });
  const fx = rec.rows.find((r) => r.id === 'effects');
  assert.strictEqual(fx.scope, 'user');
  assert.deepStrictEqual(fx.vals.map((v) => v.b.t), ['dword', 'sz', 'none']);
  assert.strictEqual(rec.readings.before.memUsedGB, 3.2);
  assert.strictEqual(rec.readings.after, null);
});

test('apply: per-user settings go under the signed-in person\u2019s own key, never the administrator\u2019s', { skip }, () => {
  const out = run(`
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'effects' }, @{ kind = 'startup'; id = 'su-spotify'; place = 'urun'; name = 'Spotify' }) $false) $ctx
Result @{ res = $res }`);
  const writes = out.log.filter((l) => /^(set|del)/.test(l));
  assert.strictEqual(writes.length, 4);
  for (const l of writes) assert.match(l, /^set HKU\\S-1-5-21-1111111111-2222222222-3333333333-1001\\/);
  assert.doesNotMatch(out.log.join('\n'), /HKCU|HKEY_CURRENT_USER/);
});

test('apply: the restore point\u2019s two side effects are recorded first, and "one a day" is put straight back', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(out.log, [
    'save 1',                                                    // the record, before anything
    'save 1',                                                    // "switched System Restore on" written down...
    'sr True',                                                   // ...then done
    'save 1',                                                    // "one a day lifted" written down...
    'set HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore :: SystemRestorePointCreationFrequency',
    'rp',
    'del HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore :: SystemRestorePointCreationFrequency',
    'save 1',
    'set HKLM\\SOFTWARE\\Policies\\Microsoft\\Dsh :: AllowNewsAndInterests',
    'save 1',
  ]);
  assert.deepStrictEqual(out.res.restore, { asked: true, made: true, switchedOn: true, wasOn: false, error: '', srLeft: '', freqLeft: false, freqRead: true });
  assert.deepStrictEqual(recordsOf(out)[0].restore, { srWasOn: false, switchedOn: true, freqBefore: { t: 'none' }, freqSet: false, made: true });
  assert.strictEqual(out.sr, true);
  assert.deepStrictEqual(out.reg[KEYS.freq], {});
});

test('apply: no restore point asked for means System Restore is not touched at all', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $false) $ctx
Result @{ res = $res }`);
  assert.strictEqual(out.log.some((l) => /^(sr|rp)/.test(l) || /SystemRestore/.test(l)), false);
  assert.strictEqual(out.sr, false);
});

test('apply: if the restore point cannot be made, it stops with nothing changed and no record left', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$global:FakeRpFails = $true
$before = ConvertTo-Json (Fake-Dump) -Depth 8 -Compress
$res = Invoke-LsApply (Plan $all $true) $ctx
$after = ConvertTo-Json (Fake-Dump) -Depth 8 -Compress
Result @{ res = $res; same = ($before -eq ($after -replace ',"hklm\\|software\\\\\\\\microsoft\\\\\\\\windows nt\\\\\\\\currentversion\\\\\\\\systemrestore":\\{\\}', '')); before = $before; after = $after }`);
  assert.strictEqual(out.res.stopped, 'restore');
  assert.strictEqual(out.res.record, null);
  assert.strictEqual(out.res.rows.length, 0);
  assert.strictEqual(out.sr, false, 'System Restore is switched off again');
  assert.deepStrictEqual(out.files, {}, 'no undo record is left behind');
  assert.strictEqual(out.reg[KEYS.dsh], undefined);
  assert.strictEqual(out.reg[KEYS.urunOk], undefined);
  assert.deepStrictEqual(out.reg[KEYS.copilot].State, { t: 'dword', d: 2 });
  assert.deepStrictEqual(out.reg[KEYS.freq] || {}, {});
});

test('apply: a row Windows refuses is put back, reported, and kept out of the record', { skip }, () => {
  const out = run(`
# Edge's second value is thrown back; Spotify's is silently ignored.
$global:FakeRefuse['hklm|software\\policies\\microsoft\\edge|backgroundmodeenabled'] = 'throw'
$global:FakeRefuse['hku|' + $sid.ToLower() + '\\software\\microsoft\\windows\\currentversion\\explorer\\startupapproved\\run|spotify'] = 'ignore'
$res = Invoke-LsApply (Plan $all $false) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'done', 'edge-bg': 'refused:windows', effects: 'done', 'su-spotify': 'refused:windows', 'su-steam': 'done', 'app-copilot': 'done' });
  const [rec] = recordsOf(out);
  assert.deepStrictEqual(rec.rows.map((r) => r.id || r.name || r.app), ['widgets', 'effects', 'Steam', 'copilot']);
  // Edge's first value, which did go in, has been taken out again; the key we made is gone.
  assert.strictEqual(out.reg[KEYS.edge], undefined);
  assert.strictEqual(out.reg[KEYS.urunOk], undefined);
  onlyAllowed(out.log);
});

test('apply: when every row is refused there is no record at all', { skip }, () => {
  const out = run(`
$global:FakeRefuse['hklm|software\\policies\\microsoft\\dsh|allownewsandinterests'] = 'throw'
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $false) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'refused:windows' });
  assert.strictEqual(out.res.record, null);
  assert.deepStrictEqual(out.files, {});
});

test('apply: rows already off are left alone and not recorded; nothing to do means nothing written', { skip }, () => {
  const out = run(`
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Dsh' 'AllowNewsAndInterests' @{ t = 'dword'; d = 0 }
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Spotify' @{ t = 'bin'; d = $global:Off }
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }, @{ kind = 'startup'; id = 'su-spotify'; place = 'urun'; name = 'Spotify' }) $true) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'already', 'su-spotify': 'already' });
  assert.deepStrictEqual(out.log, [], 'not even a restore point');
  assert.deepStrictEqual(out.files, {});
});

test('apply: on a workplace-managed PC an all-users change is refused; one person\u2019s change still goes in', { skip }, () => {
  const out = run(`
$ctx.managed = $true
$res = Invoke-LsApply (Plan $all $false) $ctx
Result @{ res = $res }`);
  assert.deepStrictEqual(by(out.res.rows), { widgets: 'refused:managed', 'edge-bg': 'refused:managed', effects: 'done', 'su-spotify': 'done', 'su-steam': 'refused:managed', 'app-copilot': 'done' });
  assert.strictEqual(out.log.some((l) => /^(set|del) HKLM/.test(l)), false, 'nothing is written for all users');
  assert.ok(recordsOf(out)[0].rows.every((r) => r.scope === 'user'));
});

test('apply: a plan row that is not from TM Toolset\u2019s own lists changes nothing', { skip }, () => {
  const out = run(`
$bad = @(
  @{ kind = 'fixed'; id = 'defender' },
  @{ kind = 'fixed'; id = '..\\\\..\\\\SYSTEM' },
  @{ kind = 'startup'; id = 'su-a'; place = 'services'; name = 'Spotify' },
  @{ kind = 'startup'; id = 'su-b'; place = 'urun'; name = '..\\\\..\\\\Run\\\\Evil' },
  @{ kind = 'startup'; id = 'su-c'; place = 'urun'; name = '' },
  @{ kind = 'startup'; id = 'su-d'; place = 'urun'; name = 'NotThere' },
  @{ kind = 'app'; id = 'app-a'; app = 'copilot'; task = 'SomeOtherTask' },
  @{ kind = 'app'; id = 'app-b'; app = 'notepad'; task = 'CopilotStartupTask' },
  @{ kind = 'app'; id = 'app-c'; app = 'copilot'; task = '..\\\\..\\\\X' },
  @{ kind = 'service'; id = 'svc' }
)
$res = Invoke-LsApply (Plan $bad $false) $ctx
Result @{ res = $res }`);
  const got = by(out.res.rows);
  assert.strictEqual(got['su-d'], 'refused:missing');
  for (const id of ['defender', 'su-a', 'su-b', 'su-c', 'app-a', 'app-b', 'app-c', 'svc']) assert.strictEqual(got[id], 'refused:invalid', id);
  assert.deepStrictEqual(out.log, []);
  assert.deepStrictEqual(out.files, {});
});

test('the plan from main is checked: extra keys, wrong types and someone else\u2019s account are refused', { skip }, () => {
  const out = run(`
function B64($o) { return [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $o -Depth 8 -Compress))) }
$good = @{ v = 1; sid = $sid; app = '0.97.0'; restorePoint = $false; reading = $null; rows = @(@{ kind = 'fixed'; id = 'widgets' }) }
function With($k, $v) { $c = @{}; foreach ($x in $good.Keys) { $c[$x] = $good[$x] }; $c[$k] = $v; return $c }
$r = [ordered]@{}
$r.good = [bool](Read-LsPlan (B64 $good)).plan
$r.extraKey = (Read-LsPlan (B64 (With 'path' 'HKLM\\SYSTEM'))).error
$r.badSid = (Read-LsPlan (B64 (With 'sid' 'S-1-5-18'))).error
$r.badApp = (Read-LsPlan (B64 (With 'app' '0.97.0; calc'))).error
$r.badRp = (Read-LsPlan (B64 (With 'restorePoint' 'yes'))).error
$r.noRows = (Read-LsPlan (B64 (With 'rows' @()))).error
$r.rowExtra = (Read-LsPlan (B64 (With 'rows' @(@{ kind = 'fixed'; id = 'widgets'; sub = 'SOFTWARE\\X' })))).error
$r.rowId = (Read-LsPlan (B64 (With 'rows' @(@{ kind = 'fixed'; id = 'Bad Id' })))).error
$r.twice = (Read-LsPlan (B64 (With 'rows' @(@{ kind = 'fixed'; id = 'widgets' }, @{ kind = 'fixed'; id = 'widgets' })))).error
$r.reading = (Read-LsPlan (B64 (With 'reading' @{ at = 1; note = 'Alex Rowan' }))).error
$r.readingText = (Read-LsPlan (B64 (With 'reading' @{ at = 'now' }))).error
$r.notB64 = (Read-LsPlan '%%%').error
$r.tooMany = (Read-LsPlan (B64 (With 'rows' @(1..65 | ForEach-Object { @{ kind = 'fixed'; id = ('x' + $_) } })))).error
Out-Test $r`);
  assert.strictEqual(out.good, true);
  for (const k of Object.keys(out)) if (k !== 'good') assert.strictEqual(out[k], 'plan', k);
});

const APPLIED = `
$res = Invoke-LsApply (Plan $all $true) $ctx
$global:FakeLog.Clear()
$rec = (Read-LsRecord $res.record).record
`;

test('put back: still as we left it, so everything goes back exactly as it was', { skip }, () => {
  const out = run(`
$before = ConvertTo-Json (Fake-Dump) -Depth 8 -Compress
${APPLIED}
$back = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
$after = ConvertTo-Json (Fake-Dump) -Depth 8 -Compress
Result @{ back = $back; before = $before; after = $after }`);
  assert.ok(out.back.rows.every((r) => r.result === 'back'), JSON.stringify(out.back.rows));
  assert.strictEqual(out.back.rows.length, 6);
  // The registry is as it started (the keys we made are gone again).
  const strip = (t) => { const o = JSON.parse(t); for (const k of Object.keys(o)) if (Object.keys(o[k]).length === 0) delete o[k]; return o; };
  assert.deepStrictEqual(strip(out.after), strip(out.before));
  onlyAllowed(out.log);
  const [rec] = recordsOf(out);
  assert.strictEqual(rec.state, 'back');
  assert.ok(Number.isInteger(rec.backAt));
  assert.strictEqual(out.back.saved, true);
  // The rows name the setting, never where it lives.
  assert.deepStrictEqual(Object.keys(out.back.rows[0]).sort(), ['id', 'kind', 'other', 'parts', 'result', 'scope', 'why']);
  assert.doesNotMatch(JSON.stringify(out.back.rows), /SOFTWARE|Policies/i);
});

test('put back: already back means nothing to do; changed since means left alone and listed', { skip }, () => {
  const out = run(`
${APPLIED}
# Someone put Widgets back by hand (the value is gone again, as it was before).
Reg-Del 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Dsh' 'AllowNewsAndInterests'
# The customer switched Spotify back on in Task Manager.
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Spotify' @{ t = 'bin'; d = '020000000000000000000000' }
# Something else changed one of Edge's two values.
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'StartupBoostEnabled' @{ t = 'dword'; d = 1 }
# Copilot's switch was changed by Windows to something else.
Fake-Put 'HKU' $app 'State' @{ t = 'dword'; d = 3 }
$global:FakeLog.Clear()
$back = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
Result @{ back = $back }`);
  const got = Object.fromEntries(out.back.rows.map((r) => [r.id || r.name || r.app, r.result + (r.why ? ':' + r.why : '')]));
  // Edge: put back value by value. The one somebody changed is left; the one still as we left it goes back.
  assert.deepStrictEqual(got, { widgets: 'already', 'edge-bg': 'left:part', effects: 'back', Spotify: 'left:on-again', Steam: 'back', copilot: 'left:changed' });
  assert.deepStrictEqual(out.back.rows.find((r) => r.id === 'edge-bg').parts, ['changed', 'back']);
  // What was left alone was not written to.
  assert.strictEqual(out.log.some((l) => /StartupBoostEnabled|Spotify|State$|AllowNewsAndInterests/.test(l)), false, out.log.join('\n'));
  assert.deepStrictEqual(out.reg[KEYS.edge].StartupBoostEnabled, { t: 'dword', d: 1 });
  assert.strictEqual(out.reg[KEYS.edge].BackgroundModeEnabled, undefined, 'our value is gone again, as it was before');
  assert.deepStrictEqual(out.reg[KEYS.copilot].State, { t: 'dword', d: 3 });
  assert.deepStrictEqual(out.reg[KEYS.mrunOk].Steam, { t: 'bin', d: '020000000000000000000000' });
});

test('put back: one person\u2019s settings are left alone when that person is not signed in', { skip }, () => {
  const out = run(`
${APPLIED}
$gone = Fake-SignOut
$back = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
Result @{ back = $back }`);
  const got = Object.fromEntries(out.back.rows.map((r) => [r.id || r.name || r.app, r.result + (r.why ? ':' + r.why : '')]));
  assert.deepStrictEqual(got, { widgets: 'back', 'edge-bg': 'back', effects: 'left:signed-out', Spotify: 'left:signed-out', Steam: 'back', copilot: 'left:signed-out' });
  assert.strictEqual(out.log.some((l) => /HKU/.test(l)), false);
});

test('put back: System Restore is switched off again only if we switched it on; a record already put back is refused, and nothing is written', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
${APPLIED}
$one = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
$srAfter = $global:FakeSrOn
$global:FakeLog.Clear()
$two = Invoke-LsPutBack (Read-LsRecord $res.record).record @{ now = [datetime]::UtcNow }
$twoLog = @($global:FakeLog)
$global:FakeSrOn = $true
$res2 = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
$three = Invoke-LsPutBack (Read-LsRecord $res2.record).record @{ now = [datetime]::UtcNow }
Result @{ one = $one; two = $two; twoLog = $twoLog; three = $three; srAfter = $srAfter }`);
  assert.strictEqual(out.one.restore.systemRestore, 'back');
  assert.strictEqual(out.srAfter, false);
  assert.deepStrictEqual(out.two, { ok: false, error: 'record', why: 'closed' });
  assert.deepStrictEqual(out.twoLog, [], 'not one write, and not even a save');
  // It was on before we came: left on.
  assert.strictEqual(out.three.restore.systemRestore, 'none');
  assert.strictEqual(out.sr, true);
});

// ---- an edited record cannot steer put back ----

const TAMPER = `
${APPLIED}
$file = Join-Path $global:FakeDir ($res.record + '.json')
$text = [System.IO.File]::ReadAllText($file)
function Edit($change) {
  $o = ConvertFrom-Json -InputObject $text
  & $change $o
  $r = Read-LsRecordText (ConvertTo-Json -InputObject $o -Depth 8 -Compress)
  if ($r.error) { return $r.error }
  return 'accepted'
}
`;

test('an edited record is refused: path tricks, extra keys, wrong types, values we never write', { skip }, () => {
  const out = run(`${TAMPER}
$r = [ordered]@{}
$r.untouched = Edit { param($o) }
$r.extraTop = Edit { param($o) $o | Add-Member -NotePropertyName path -NotePropertyValue 'HKLM\\SYSTEM' }
$r.extraRow = Edit { param($o) $o.rows[0] | Add-Member -NotePropertyName sub -NotePropertyValue 'SOFTWARE\\Microsoft\\Windows Defender' }
$r.extraVal = Edit { param($o) $o.rows[0].vals[0] | Add-Member -NotePropertyName name -NotePropertyValue 'DisableAntiSpyware' }
$r.kind = Edit { param($o) $o.kind = 'something-else' }
$r.version = Edit { param($o) $o.v = 2 }
$r.idTrick = Edit { param($o) $o.id = '..\\..\\Windows\\win' }
$r.sidSystem = Edit { param($o) $o.sid = 'S-1-5-18' }
$r.sidTrick = Edit { param($o) $o.sid = ($o.sid + '\\..\\..') }
$r.atText = Edit { param($o) $o.at = '2026-12-29' }
$r.appText = Edit { param($o) $o.app = 'Alex Rowan' }
$r.state = Edit { param($o) $o.state = 'pending' }
$r.fixedUnknown = Edit { param($o) $o.rows[0].id = 'defender' }
$r.fixedScope = Edit { param($o) $o.rows[0].scope = 'user' }
$r.fixedSetOther = Edit { param($o) $o.rows[0].vals[0].a = @{ t = 'dword'; d = 1 } }
$r.fixedSetText = Edit { param($o) $o.rows[0].vals[0].a = @{ t = 'sz'; d = 'calc.exe' } }
$r.fixedFewerVals = Edit { param($o) $o.rows[1].vals = @($o.rows[1].vals[0]) }
$r.valType = Edit { param($o) $o.rows[0].vals[0].b = @{ t = 'expand'; d = '%TEMP%' } }
$r.valExtra = Edit { param($o) $o.rows[0].vals[0].b = @{ t = 'dword'; d = 1; root = 'HKLM' } }
$r.valLong = Edit { param($o) $o.rows[0].vals[0].b = @{ t = 'sz'; d = ('x' * 65) } }
$r.valNotNumber = Edit { param($o) $o.rows[0].vals[0].b = @{ t = 'dword'; d = '1' } }
$r.placeUnknown = Edit { param($o) $o.rows[3].place = 'services' }
$r.placeScope = Edit { param($o) $o.rows[3].place = 'mrun' }
$r.nameSlash = Edit { param($o) $o.rows[3].name = '..\\..\\..\\Policies\\System' }
$r.nameEmpty = Edit { param($o) $o.rows[3].name = '' }
$r.nameLong = Edit { param($o) $o.rows[3].name = ('n' * 300) }
$r.startupBeforeText = Edit { param($o) $o.rows[3].vals[0].b = @{ t = 'sz'; d = 'C:\\evil.exe' } }
$r.startupSetOn = Edit { param($o) $o.rows[3].vals[0].a = @{ t = 'bin'; d = '020000000000000000000000' } }
$r.appUnknown = Edit { param($o) $o.rows[5].app = 'defender' }
$r.appTask = Edit { param($o) $o.rows[5].task = '..\\..\\Run' }
$r.appSet = Edit { param($o) $o.rows[5].vals[0].a = @{ t = 'dword'; d = 2 } }
$r.rowKind = Edit { param($o) $o.rows[0].kind = 'service' }
$r.rowsNotList = Edit { param($o) $o.rows = 'all' }
$r.tooManyRows = Edit { param($o) $o.rows = @(1..65 | ForEach-Object { $o.rows[0] }) }
$r.restoreExtra = Edit { param($o) $o.restore | Add-Member -NotePropertyName cmd -NotePropertyValue 'x' }
$r.restoreFreq = Edit { param($o) $o.restore.freqBefore = @{ t = 'sz'; d = 'x' } }
$r.readingText = Edit { param($o) $o.readings.before | Add-Member -NotePropertyName who -NotePropertyValue 'Alex Rowan' }
$r.notJson = (Read-LsRecordText '{ not json').error
$r.huge = (Read-LsRecordText ('{"kind":"tm-lowspec-undo","pad":"' + ('x' * 300000) + '"}')).error
Out-Test $r`);
  assert.strictEqual(out.untouched, 'accepted');
  assert.strictEqual(out.huge, 'size');
  assert.strictEqual(out.notJson, 'json');
  for (const k of Object.keys(out)) if (k !== 'untouched') assert.notStrictEqual(out[k], 'accepted', k + ' was accepted');
});

test('an edited record on disk: a huge file, a wrong name inside, or an id with a path in it is never opened', { skip }, () => {
  const out = run(`${TAMPER}
$r = [ordered]@{}
$r.pathId = (Read-LsRecord '..\\..\\x').error
$r.missing = (Read-LsRecord 'ls-20200101-000000-0000').error
[System.IO.File]::WriteAllText((Join-Path $global:FakeDir 'ls-20200101-000000-aaaa.json'), $text)
$r.otherName = (Read-LsRecord 'ls-20200101-000000-aaaa').error
[System.IO.File]::WriteAllText((Join-Path $global:FakeDir 'ls-20200101-000000-bbbb.json'), ('x' * 300000))
$r.big = (Read-LsRecord 'ls-20200101-000000-bbbb').error
[System.IO.File]::WriteAllText((Join-Path $global:FakeDir 'notes.txt'), 'hello')
$r.listed = @(Get-LsRecords | ForEach-Object { $_.id })
$r.real = $res.record
Out-Test $r`);
  assert.strictEqual(out.pathId, 'id');
  assert.strictEqual(out.missing, 'missing');
  assert.strictEqual(out.otherName, 'id');
  assert.strictEqual(out.big, 'size');
  assert.deepStrictEqual(out.listed, [out.real], 'only the real record is listed');
});

test('a start-up name in an edited record is used only inside Windows\u2019 own start-up lists, and only where it still holds what we wrote', { skip }, () => {
  const out = run(`${TAMPER}
# The record is edited to name another program, one the customer has switched on.
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Backup Tool' @{ t = 'bin'; d = '020000000000000000000000' }
$o = ConvertFrom-Json -InputObject $text
$o.rows[3].name = 'Backup Tool'
$r = Read-LsRecordText (ConvertTo-Json -InputObject $o -Depth 8 -Compress)
$global:FakeLog.Clear()
$back = Invoke-LsPutBack $r.record @{ now = [datetime]::UtcNow }
Result @{ back = $back; accepted = [bool]$r.record }`);
  assert.strictEqual(out.accepted, true, 'a plain name passes the shape check');
  const row = out.back.rows.find((r) => r.name === 'Backup Tool');
  assert.strictEqual(row.result, 'left');
  assert.deepStrictEqual(out.reg[KEYS.urunOk]['Backup Tool'], { t: 'bin', d: '020000000000000000000000' }, 'the other program is untouched');
  onlyAllowed(out.log);
  assert.strictEqual(out.log.some((l) => /Backup Tool/.test(l)), false);
});

test('for Widgets, Edge, Chrome and window effects, where to write comes from the script, never from the file', { skip }, () => {
  const out = run(`${TAMPER}
# Every write a put back makes, for a record that passes the check, is in the fixed places.
$back = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
$t = [ordered]@{}
foreach ($id in @('widgets', 'feeds', 'edge-bg', 'chrome-bg', 'effects')) {
  $x = Get-LsTargets @{ kind = 'fixed'; id = $id } $sid
  $t[$id] = @($x.items | ForEach-Object { $_.root + '\\' + $_.sub + ' :: ' + $_.name + ' = ' + $_.want.t + ':' + $_.want.d })
}
Result @{ targets = $t; fields = @((Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).rows[0].PSObject.Properties.Name) }`);
  onlyAllowed(out.log);
  assert.deepStrictEqual(out.fields, ['kind', 'id', 'scope', 'ok', 'madeKey', 'vals'], 'a fixed row in the file holds no path and no value name');
  assert.deepStrictEqual(out.targets, {
    widgets: ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Dsh :: AllowNewsAndInterests = dword:0'],
    feeds: ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Feeds :: EnableFeeds = dword:0'],
    'edge-bg': ['HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge :: StartupBoostEnabled = dword:0', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge :: BackgroundModeEnabled = dword:0'],
    'chrome-bg': ['HKLM\\SOFTWARE\\Policies\\Google\\Chrome :: BackgroundModeEnabled = dword:0'],
    effects: [
      'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize :: EnableTransparency = dword:0',
      'HKU\\' + SID + '\\Control Panel\\Desktop\\WindowMetrics :: MinAnimate = sz:0',
      'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced :: TaskbarAnimations = dword:0',
    ],
  });
});

// ---- privacy ----

test('record privacy: no account name, PC name, command line, customer or ticket reaches the file', { skip }, () => {
  const out = run(`
$env:COMPUTERNAME = '${PLANTED.pc}'
$env:USERNAME = '${PLANTED.account}'
$env:USERPROFILE = 'C:\\Users\\${PLANTED.account}'
Fake-Run 'urun' 'OneNote ${PLANTED.ticket}' '"C:\\Users\\${PLANTED.account}\\note.exe" /customer:"${PLANTED.person}" /ticket:${PLANTED.ticket}'
$rows = $all + @(@{ kind = 'startup'; id = 'su-note'; place = 'urun'; name = 'OneNote ${PLANTED.ticket}' })
$res = Invoke-LsApply (Plan $rows $true) $ctx
$rec = (Read-LsRecord $res.record).record
$rec.readings.after = ConvertTo-LsReading ([pscustomobject]@{ at = 1798547460000; memUsedGB = 2.5 })
Save-LsRecord $rec
$check = Invoke-LsCheck $rec @()
$list = @(Get-LsStartup $sid @())
$back = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
Result @{ res = $res; check = $check; back = $back; list = $list }`);
  const files = Object.values(out.files);
  assert.strictEqual(files.length, 1);
  const text = files[0];
  // The one thing from the PC a record may carry is a start-up entry's own name
  // (it has to: put back needs it). Everything else planted is absent.
  for (const secret of [PLANTED.account, PLANTED.person, PLANTED.pc, 'Users\\\\', 'AppData', '.exe', '--autostart', '/customer', 'note.exe']) {
    assert.strictEqual(text.includes(secret), false, 'the record holds ' + secret);
  }
  const rec = JSON.parse(text);
  // A user is recorded only by the Windows account number.
  assert.strictEqual(rec.sid, SID);
  const allowedKeys = new Set(['kind', 'v', 'id', 'at', 'app', 'build', 'sid', 'state', 'backAt', 'restore', 'readings', 'rows', 'srWasOn', 'switchedOn', 'freqBefore', 'freqSet', 'made', 'before', 'after', 'memUsedGB', 'memTotalGB', 'cpuPct', 'diskPct', 'procs', 'startup', 'startSec', 'place', 'name', 'app', 'task', 'scope', 'ok', 'madeKey', 'vals', 'b', 'a', 'k', 't', 'd']);
  JSON.stringify(rec, (k, v) => { if (k && !/^\d+$/.test(k)) assert.ok(allowedKeys.has(k), 'unexpected key in the record: ' + k); return v; });
  // Both readings are figures only.
  assert.deepStrictEqual(Object.keys(rec.readings.after).sort(), ['at', 'memUsedGB']);
  // What comes back to main never carries a command line either.
  for (const part of [out.res, out.check, out.back, out.list]) {
    const s = JSON.stringify(part);
    assert.doesNotMatch(s, /Users\\\\|AppData|--autostart|\/customer/, s.slice(0, 200));
    assert.strictEqual(s.includes(PLANTED.account), false);
    assert.strictEqual(s.includes(PLANTED.person), false);
  }
  const spotify = out.list.find((e) => e.name === 'Spotify');
  assert.strictEqual(spotify.exe.toLowerCase(), 'spotify.exe');
  assert.deepStrictEqual(Object.keys(spotify).sort(), ['company', 'exe', 'known', 'label', 'measured', 'name', 'on', 'place', 'procs', 'running', 'scope', 'wsMB']);
});

test('a reading saved into a record is figures only: text, extra keys and odd numbers are refused', { skip }, () => {
  const out = run(`
$r = [ordered]@{}
$r.good = [bool](ConvertTo-LsReading ([pscustomobject]@{ at = 1798540920000; memUsedGB = 3.2; memTotalGB = 3.9; cpuPct = 6; diskPct = $null; procs = 151; startup = 11; startSec = 161 }))
$r.extra = $null -eq (ConvertTo-LsReading ([pscustomobject]@{ at = 1; pc = 'DESKTOP-7Q2K' }))
$r.text = $null -eq (ConvertTo-LsReading ([pscustomobject]@{ at = 'ten past' }))
$r.negative = $null -eq (ConvertTo-LsReading ([pscustomobject]@{ at = -5 }))
$r.list = $null -eq (ConvertTo-LsReading @(1, 2))
Out-Test $r`);
  assert.deepStrictEqual(out, { good: true, extra: true, text: true, negative: true, list: true });
});

test('after the restart: each change is checked again, and a setting that did not stay is reported', { skip }, () => {
  const out = run(`
${APPLIED}
Reg-Del 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Dsh' 'AllowNewsAndInterests'
$procs = @(@{ n = 'msedge'; win = $false }, @{ n = 'spotify'; win = $true })
$c = Invoke-LsCheck $rec $procs
Out-Test $c`);
  const got = Object.fromEntries(out.rows.map((r) => [r.id || r.name || r.app, [r.set, r.running]]));
  assert.deepStrictEqual(got.widgets, [false, false]);
  assert.deepStrictEqual(got['edge-bg'], [true, true], 'Edge is still running with no window: reported');
  assert.strictEqual(got.effects[0], true);
  assert.strictEqual(got.Steam[0], true);
});

// ---- from the three reviews ----

test('apply: where Windows did not say whether System Restore was on, a failed restore point never switches it off', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $null
$global:FakeRpFails = $true
function Get-LsSystemRestoreOn { return $null }
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
Result @{ res = $res }`);
  assert.strictEqual(out.res.stopped, 'restore');
  assert.deepStrictEqual(out.log.filter((l) => l.startsWith('sr ')), ['sr True'], 'switched on for the restore point, and never off again');
  // Windows never said it is on: "switchedOn" means READ as on, so it is false, and the answer is "unsure" whatever the switch reported.
  assert.strictEqual(out.res.restore.switchedOn, false, 'not read as on, so main is not told it is on');
  assert.strictEqual(out.res.restore.srLeft, 'unsure');
  assert.strictEqual(out.res.restore.wasOn, null);
  assert.deepStrictEqual(out.files, {}, 'and no record is left that a later put back could switch it off from');
  assert.strictEqual(out.reg[KEYS.dsh], undefined, 'nothing was changed');
});

test('apply: when System Restore cannot be switched on, no record is left that says TM Toolset switched it on', { skip }, () => {
  const out = run(`
$global:FakeSrOn = $false
$global:FakeSrThrows = $true
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $true) $ctx
Result @{ res = $res }`);
  assert.strictEqual(out.res.stopped, 'restore');
  assert.strictEqual(out.res.restore.switchedOn, false);
  assert.deepStrictEqual(out.files, {}, 'the technician may switch System Restore on by hand: nothing here would ever switch it off');
  assert.strictEqual(out.sr, false);
});

test('apply: a change Windows takes part of and will not give back stays in the record and is reported as part-changed', { skip }, () => {
  const out = run(`
# Window effects: the first value goes in, the second is refused, and the first cannot be written back.
$global:FakeAllow['hku|' + $sid.ToLower() + '\\software\\microsoft\\windows\\currentversion\\themes\\personalize|enabletransparency'] = 1
$global:FakeRefuse['hku|' + $sid.ToLower() + '\\control panel\\desktop\\windowmetrics|minanimate'] = 'throw'
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'effects' }, @{ kind = 'fixed'; id = 'widgets' }) $false) $ctx
$rec = (Read-LsRecord $res.record).record
$global:FakeAllow.Clear(); $global:FakeRefuse.Clear()
$back = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
Result @{ res = $res; back = $back; during = $rec }`);
  assert.deepStrictEqual(by(out.res.rows), { effects: 'refused:part', widgets: 'done' });
  assert.ok(out.res.record, 'there is a record');
  const fx = out.during.rows.find((r) => r.id === 'effects');
  assert.ok(fx, 'the part-changed row is still in the record');
  assert.strictEqual(fx.ok, false);
  assert.deepStrictEqual(fx.vals[0].b, { t: 'dword', d: 1 });
  // Put back can then finish the job.
  const got = Object.fromEntries(out.back.rows.map((r) => [r.id, r.result]));
  assert.strictEqual(got.effects, 'back');
  assert.deepStrictEqual(out.reg[KEYS.personalize].EnableTransparency, { t: 'dword', d: 1 });
});

test('put back: a row left because its person is signed out keeps the record open, so it is offered again', { skip }, () => {
  const out = run(`
${APPLIED}
$saved = Fake-SignOut
$one = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
$stateOne = (Read-LsRecord $res.record).record.state
$listed = @(Get-LsRecords | ForEach-Object { $_.state })
# The person signs in again.
Fake-SignIn $saved
$two = Invoke-LsPutBack (Read-LsRecord $res.record).record @{ now = [datetime]::UtcNow }
$stateTwo = (Read-LsRecord $res.record).record
Result @{ one = $one; two = $two; stateOne = $stateOne; listed = $listed; stateTwo = $stateTwo.state; backAt = $stateTwo.backAt }`);
  assert.strictEqual(out.one.state, 'open');
  assert.strictEqual(out.stateOne, 'open', 'the file still says open');
  assert.deepStrictEqual(out.listed, ['open'], 'so every stick offers it again');
  const two = Object.fromEntries(out.two.rows.map((r) => [r.id || r.name || r.app, r.result]));
  assert.deepStrictEqual(two, { widgets: 'already', 'edge-bg': 'already', effects: 'back', Spotify: 'back', Steam: 'already', copilot: 'back' });
  assert.strictEqual(out.two.state, 'back');
  assert.strictEqual(out.stateTwo, 'back');
  assert.ok(Number.isInteger(out.backAt));
});

test('put back: a row Windows will not take back keeps the record open too', { skip }, () => {
  const out = run(`
${APPLIED}
$global:FakeRefuse['hku|' + $sid.ToLower() + '\\software\\microsoft\\windows\\currentversion\\themes\\personalize|enabletransparency'] = 'ignore'
$one = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
Result @{ one = $one; state = (Read-LsRecord $res.record).record.state }`);
  const got = Object.fromEntries(out.one.rows.map((r) => [r.id || r.name || r.app, r.result + (r.why ? ':' + r.why : '')]));
  assert.strictEqual(got.effects, 'left:windows');
  assert.strictEqual(out.one.state, 'open');
  assert.strictEqual(out.state, 'open');
});

test('put back: a row changed by someone else since does not keep the record open', { skip }, () => {
  const out = run(`
${APPLIED}
Fake-Put 'HKLM' 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' 'Steam' @{ t = 'bin'; d = '020000000000000000000000' }
Fake-Put 'HKLM' 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' 'Steam' @{ t = 'bin'; d = '060000000000000000000000' }
$one = Invoke-LsPutBack $rec @{ now = [datetime]::UtcNow }
Result @{ one = $one; state = (Read-LsRecord $res.record).record.state }`);
  assert.strictEqual(out.one.state, 'back');
  assert.strictEqual(out.state, 'back');
});

test('an undo record is only believed when nobody but an administrator or Windows could have written it', { skip }, () => {
  const out = run(`
${APPLIED}
$id = $res.record
$file = Join-Path $global:FakeDir ($id + '.json')
$admin = @{ sid = 'S-1-5-32-544'; allow = $true; rights = 2032127 }
$usersRead = @{ sid = 'S-1-5-32-545'; allow = $true; rights = 1179817 }
$r = [ordered]@{}
$r.ok = [bool](Read-LsRecord $id).record
# 1. The file belongs to an ordinary user (planted, or swapped).
$global:FakeSec[$file] = @{ owner = '${SID}'; link = $false; rules = @($admin, $usersRead) }
$r.userOwned = (Read-LsRecord $id).error
$r.userOwnedListed = @(Get-LsRecords).Count
# 2. An administrator owns it, but ordinary users may write to it.
$global:FakeSec[$file] = @{ owner = 'S-1-5-32-544'; link = $false; rules = @($admin, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 1180063 }) }
$r.userWritable = (Read-LsRecord $id).error
# 3. "Everyone: full control".
$global:FakeSec[$file] = @{ owner = 'S-1-5-18'; link = $false; rules = @(@{ sid = 'S-1-1-0'; allow = $true; rights = 2032127 }) }
$r.everyone = (Read-LsRecord $id).error
$global:FakeSec.Clear()
# 4. The folder was made by an ordinary user before TM Toolset ever came.
$global:FakeSec[$global:FakeDir] = @{ owner = '${SID}'; link = $false; rules = @($admin) }
$r.folderOwned = (Read-LsRecord $id).error
$r.folderOwnedListed = @(Get-LsRecords).Count
$global:FakeSec.Clear()
# 5. The folder it sits in ("TM Toolset") lets ordinary users add things.
$global:FakeSec[(Split-Path -Parent $global:FakeDir)] = @{ owner = 'S-1-5-32-544'; link = $false; rules = @($admin, @{ sid = 'S-1-5-11'; allow = $true; rights = 4 }) }
$r.parentWritable = (Read-LsRecord $id).error
$global:FakeSec.Clear()
# 6. The folder is a link to somewhere else.
$global:FakeSec[$global:FakeDir] = @{ owner = 'S-1-5-32-544'; link = $true; rules = @($admin) }
$r.folderLink = (Read-LsRecord $id).error
$global:FakeSec.Clear()
# Nothing was put back, switched off or written while it was refused.
$global:FakeLog.Clear()
$global:FakeSec[$file] = @{ owner = '${SID}'; link = $false; rules = @($admin) }
$again = Read-LsRecord $id
$r.log = @($global:FakeLog)
$global:FakeSec.Clear()
$r.okAgain = [bool](Read-LsRecord $id).record
Out-Test $r`);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.userOwned, 'owner');
  assert.strictEqual(out.userOwnedListed, 0, 'a record an ordinary user owns is not listed, so it is never offered');
  assert.strictEqual(out.userWritable, 'owner');
  assert.strictEqual(out.everyone, 'owner');
  assert.strictEqual(out.folderOwned, 'folder');
  assert.strictEqual(out.folderOwnedListed, 0);
  assert.strictEqual(out.parentWritable, 'folder');
  assert.strictEqual(out.folderLink, 'folder');
  assert.deepStrictEqual(out.log, []);
  assert.strictEqual(out.okAgain, true);
});

test('the undo folder is never taken over: a link or somebody else\u2019s folder is refused with nothing set on it; a missing one is made already locked', { skip }, () => {
  const out = run(`
$base = Split-Path -Parent $global:FakeDir
$global:FakeDir = Join-Path (Join-Path $base 'TM Toolset') 'lowspec'
$parent = Split-Path -Parent $global:FakeDir
$user = @{ owner = '${SID}'; link = $false; rules = @(@{ sid = '${SID}'; allow = $true; rights = 2032127 }) }
$loose = @{ owner = 'S-1-5-32-544'; link = $false; rules = @(@{ sid = 'S-1-5-32-544'; allow = $true; rights = 2032127 }, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 1180063 }) }
function Try-Folder { $global:FakeLog.Clear(); $said = 'made'; try { & $script:RealNewFolder | Out-Null } catch { $said = 'refused' }; return @{ said = $said; log = @($global:FakeLog); safe = (Test-LsFolderSafe) } }
function Wipe { if (Test-Path -LiteralPath $parent) { Remove-Item -LiteralPath $parent -Recurse -Force }; $global:FakeSec.Clear(); $global:FakeLinkPaths.Clear(); $global:FakeBorn.Clear() }
$r = [ordered]@{}
# Neither folder is there: both are made already locked. Nothing is locked afterwards.
$r.fresh = Try-Folder
# Both there and ours: used as they are.
$r.again = Try-Folder
# A link where "lowspec" should be.
Wipe; New-Item -ItemType Directory -Path $global:FakeDir -Force | Out-Null
$global:FakeLinkPaths[$global:FakeDir] = $true
$r.link = Try-Folder
# A link where "TM Toolset" should be.
Wipe; New-Item -ItemType Directory -Path $parent -Force | Out-Null
$global:FakeLinkPaths[$parent] = $true
$r.parentLink = Try-Folder
# An ordinary user made both folders first.
Wipe; New-Item -ItemType Directory -Path $global:FakeDir -Force | Out-Null
$global:FakeSec[$parent] = $user; $global:FakeSec[$global:FakeDir] = $user
$r.theirs = Try-Folder
# An administrator made "TM Toolset"; an ordinary user made "lowspec" inside it.
Wipe; New-Item -ItemType Directory -Path $global:FakeDir -Force | Out-Null
$global:FakeSec[$global:FakeDir] = $user
$r.theirsInside = Try-Folder
# An administrator's own folder with loose permissions: tightened, then used.
Wipe; New-Item -ItemType Directory -Path $parent -Force | Out-Null
$global:FakeSec[$parent] = $loose
$r.loose = Try-Folder
# Somebody got in between the look and the making: Windows hands back THEIR folder.
Wipe
$global:FakeBorn['lowspec'] = $user
$r.raced = Try-Folder
# And with the folder refused, apply stops before anything is changed, and says it was the folder.
Wipe; New-Item -ItemType Directory -Path $global:FakeDir -Force | Out-Null
$global:FakeSec[$parent] = $user; $global:FakeSec[$global:FakeDir] = $user
$global:FakeLog.Clear()
function New-LsFolder { & $script:RealNewFolder }
$res = Invoke-LsApply (Plan @(@{ kind = 'fixed'; id = 'widgets' }) $false) $ctx
$r.stopped = $res.stopped; $r.why = $res.why
$r.applyLog = @($global:FakeLog)
$r.files = @(Get-ChildItem -LiteralPath $global:FakeDir -Force).Count
Out-Test $r`);
  assert.deepStrictEqual(out.fresh, { said: 'made', log: ['make TM Toolset', 'make lowspec'], safe: true });
  assert.deepStrictEqual(out.again, { said: 'made', log: [], safe: true });
  assert.strictEqual(out.link.said, 'refused');
  assert.deepStrictEqual(out.link.log, [], 'nothing is set on a link, or on the folder it is in');
  assert.deepStrictEqual([out.parentLink.said, out.parentLink.log], ['refused', []]);
  // Never taken over: no owner or permission is set on a folder that is somebody else's.
  assert.deepStrictEqual(out.theirs, { said: 'refused', log: [], safe: false });
  assert.deepStrictEqual(out.theirsInside, { said: 'refused', log: [], safe: false });
  assert.deepStrictEqual(out.loose, { said: 'made', log: ['lock TM Toolset', 'make lowspec'], safe: true });
  assert.deepStrictEqual(out.raced, { said: 'refused', log: ['make TM Toolset', 'make lowspec'], safe: false });
  assert.strictEqual(out.stopped, 'record');
  assert.strictEqual(out.why, 'folder');
  assert.deepStrictEqual(out.applyLog, [], 'nothing was written, to Windows or to the folder');
  assert.strictEqual(out.files, 0);
});

test('an edited record cannot make put back write another kind of value into a fixed setting', { skip }, () => {
  const out = run(`
${TAMPER}
$r = [ordered]@{}
$r.same = Edit { param($o) }
# Widgets is a number: text or bytes as "before" is refused.
$r.text = Edit { param($o) ($o.rows | Where-Object { $_.id -eq 'widgets' }).vals[0].b = [pscustomobject]@{ t = 'sz'; d = 'https://example.org/x' } }
$r.bytes = Edit { param($o) ($o.rows | Where-Object { $_.id -eq 'edge-bg' }).vals[1].b = [pscustomobject]@{ t = 'bin'; d = 'ffff' } }
# Window animation is text: a number as "before" is refused.
$r.number = Edit { param($o) ($o.rows | Where-Object { $_.id -eq 'effects' }).vals[1].b = [pscustomobject]@{ t = 'dword'; d = 7 } }
# The right kind, or "was not there", is still accepted.
$r.right = Edit { param($o) ($o.rows | Where-Object { $_.id -eq 'widgets' }).vals[0].b = [pscustomobject]@{ t = 'dword'; d = 1 } }
$r.none = Edit { param($o) ($o.rows | Where-Object { $_.id -eq 'effects' }).vals[1].b = [pscustomobject]@{ t = 'none' } }
Out-Test $r`);
  assert.deepStrictEqual(out, { same: 'accepted', text: 'row', bytes: 'row', number: 'row', right: 'accepted', none: 'accepted' });
});

test('saving a record swaps the new copy in for the old one: no spare file, and never a moment without the record', { skip }, () => {
  const out = run(`
${APPLIED}
$rec.readings.after = ConvertTo-LsReading ([pscustomobject]@{ at = 1798547460000; memUsedGB = 2.5 })
& $script:RealSave $rec
& $script:RealSave $rec
Result @{ id = $res.record }`);
  assert.deepStrictEqual(Object.keys(out.files), [out.id + '.json']);
  assert.strictEqual(JSON.parse(out.files[out.id + '.json']).readings.after.memUsedGB, 2.5);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'lowspec', 'lowspec.ps1'), 'utf8');
  const fn = src.slice(src.indexOf('function Save-LsRecord'), src.indexOf('function Remove-LsRecord'));
  assert.match(fn, /\.Flush\(\$true\)/, 'written through to the drive');
  assert.match(fn, /\[System\.IO\.File\]::Replace\(\$tmp, \$file, \$old\)/, 'swapped in, with the old copy kept under a spare name until the swap is over');
  assert.doesNotMatch(fn, /::Delete\(\$file\)/, 'the record itself is never deleted to make room for the new one');
  assert.match(fn, /FileMode\]::CreateNew/, 'the new copy is always a file of our own, never one that was already there');
});

test('after the restart: a program that starts through Update.exe is found by its real name, apps are looked for, and nothing is claimed when it cannot be told', { skip }, () => {
  const out = run(`
Fake-Run 'urun' 'Discord' '"C:\\Users\\${PLANTED.account}\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe'
Fake-Run 'urun' 'Mystery' 'rundll32 something,Start'
$rows = $all + @(@{ kind = 'startup'; id = 'su-discord'; place = 'urun'; name = 'Discord' }, @{ kind = 'startup'; id = 'su-mystery'; place = 'urun'; name = 'Mystery' })
$res = Invoke-LsApply (Plan $rows $false) $ctx
$rec = (Read-LsRecord $res.record).record
$procs = @(@{ n = 'discord'; ws = 200MB; win = $false }, @{ n = 'discord'; ws = 90MB; win = $false }, @{ n = 'update'; ws = 5MB; win = $false }, @{ n = 'copilot'; ws = 120MB; win = $false })
$c = Invoke-LsCheck $rec $procs
$quiet = Invoke-LsCheck $rec @()
$list = @(Get-LsStartup $sid $procs)
Result @{ c = $c; quiet = $quiet; list = $list }`);
  const got = Object.fromEntries(out.c.rows.map((r) => [r.id || r.name || r.app, r.running]));
  assert.strictEqual(got.Discord, true, 'Discord is running: found as discord.exe, not as Update.exe');
  assert.strictEqual(got.Spotify, false);
  assert.strictEqual(got.Mystery, null, 'no file name to look for: not claimed either way');
  assert.strictEqual(got.copilot, true, 'a Windows app is looked for too');
  const quiet = Object.fromEntries(out.quiet.rows.map((r) => [r.id || r.name || r.app, r.running]));
  assert.strictEqual(quiet.Discord, false);
  assert.strictEqual(quiet.copilot, false);
  const d = out.list.find((e) => e.name === 'Discord');
  assert.deepStrictEqual([d.running, d.procs, d.wsMB, d.measured], [true, 2, 290, true]);
  const m = out.list.find((e) => e.name === 'Mystery');
  assert.strictEqual(m.measured, false);
  assert.doesNotMatch(JSON.stringify(out.list), /AppData|Users/);
});
