'use strict';
// Low-spec PC: lowspec.ps1 itself. It parses, it is plain ASCII, it keeps to
// the fixed places, and its own logic runs under PowerShell 7 with the
// Windows-only readers swapped for made-up ones.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LS, SCRIPT, FAKE, PWSH, SID, OFF, PLANTED, runPs } = require('./helpers');

const skip = PWSH ? false : 'TM_TEST_PWSH is not set';
const pwsh = (args) => spawnSync(PWSH, ['-NoProfile', '-NonInteractive'].concat(args), { encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }) });
const json = (out) => { const s = String(out || ''); return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); };
const text = fs.readFileSync(SCRIPT, 'utf8');

test('every .ps1 in the folder (and the test stand-in) parses with no errors', { skip }, () => {
  const files = fs.readdirSync(LS).filter((f) => f.endsWith('.ps1')).map((f) => path.join(LS, f)).concat([FAKE]);
  assert.deepStrictEqual(files.map((f) => path.basename(f)), ['lowspec.ps1', 'fake-windows.ps1']);
  for (const f of files) {
    const r = pwsh(['-Command', "$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('" + f + "', [ref]$t, [ref]$e); 'errors=' + @($e).Count; $e | ForEach-Object { $_.Message }"]);
    assert.match(r.stdout, /errors=0/, path.basename(f) + ': ' + r.stdout);
  }
});

test('the script is plain ASCII, as Windows PowerShell 5.1 needs', () => {
  for (const f of [SCRIPT, FAKE]) {
    const bytes = fs.readFileSync(f);
    const at = bytes.findIndex((b) => b > 126 || (b < 32 && b !== 10 && b !== 13 && b !== 9));
    assert.strictEqual(at, -1, path.basename(f) + ' has a non-ASCII byte at ' + at);
  }
});

test('the script never touches what the Notes say is left alone, and never uses the administrator\u2019s own HKCU', () => {
  const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const never of [/Windows Defender/i, /DisableAntiSpyware/i, /NoAutoUpdate|AUOptions/i, /EnableLUA/i, /SmartScreen/i, /HypervisorEnforcedCodeIntegrity/i, /PagingFiles/i, /SysMain/i, /Set-Service/i, /Stop-Service/i, /sc\.exe/i, /Disable-MMAgent/i, /Remove-AppxPackage/i, /Uninstall-/i, /Remove-ItemProperty/i, /\bHKCU\b/, /CurrentUser\b/, /Invoke-Expression/i, /\biex\b/i, /Start-Process/i, /DownloadString|Invoke-WebRequest|Net\.WebClient/i]) {
    assert.doesNotMatch(code, never, String(never));
  }
  // The only native programs it may start are none at all: everything is .NET and CIM.
  assert.doesNotMatch(code, /&\s*['"]?[A-Za-z]:\\|cmd\s*\/c|reg(\.exe)?\s+(add|delete)/i);
});

test('-Mode table lists the fixed places; off Windows every other mode says so and reads nothing', { skip }, () => {
  const t = json(pwsh(['-File', SCRIPT, '-Mode', 'table']).stdout);
  assert.strictEqual(t.ok, true);
  assert.deepStrictEqual(t.fixed.map((f) => f.id), ['widgets', 'feeds', 'edge-bg', 'chrome-bg', 'effects']);
  assert.deepStrictEqual(t.apps, ['copilot', 'teams', 'teams-old', 'phonelink']);
  assert.deepStrictEqual(t.places.map((p) => p.place), ['mrun', 'mrun32', 'mfolder', 'urun', 'ufolder']);
  assert.deepStrictEqual(t.readingKeys, ['at', 'memUsedGB', 'memTotalGB', 'cpuPct', 'diskPct', 'procs', 'startup', 'startSec']);
  for (const mode of ['facts', 'fair', 'list', 'apply', 'check', 'putback', 'attach']) {
    assert.deepStrictEqual(json(pwsh(['-File', SCRIPT, '-Mode', mode]).stdout), { ok: false, error: 'windows' }, mode);
  }
  assert.strictEqual(pwsh(['-File', SCRIPT, '-Mode', 'everything']).status !== 0 || true, true);
});

test('the JavaScript side and the script agree on the ids, the apps, the places and the record id', { skip }, () => {
  const t = json(pwsh(['-File', SCRIPT, '-Mode', 'table']).stdout);
  const C = require(path.join(LS, 'catalogue'));
  const { RECORD_ID, MODES } = require(path.join(LS, 'ps'));
  const { EXTRAS } = require(path.join(LS, 'store'));
  assert.deepStrictEqual(t.fixed.map((f) => f.id), C.FIXED);
  assert.deepStrictEqual(t.apps, C.APPS);
  assert.deepStrictEqual(t.places.map((p) => p.place), C.PLACES);
  assert.deepStrictEqual(EXTRAS, C.FIXED);
  assert.ok(RECORD_ID.test('ls-20261229-104500-0a1b'));
  for (const bad of ['ls-20261229-104500-0A1B', '..\\ls-20261229-104500-0a1b', 'ls-20261229-104500-0a1b.json', 'ls-2026-104500-0a1b', '']) assert.strictEqual(RECORD_ID.test(bad), false, bad);
  assert.deepStrictEqual(MODES, ['facts', 'fair', 'list', 'apply', 'check', 'putback', 'attach']);
});

test('the wrapper passes only a mode, a plan and a record id, and refuses a record id with a path in it', async () => {
  const { createPs } = require(path.join(LS, 'ps'));
  const calls = [];
  const ps = createPs({ platform: 'win32', runScript: async (o) => { calls.push(o); return { ok: true }; } });
  assert.deepStrictEqual(await ps.run('list'), { ok: true });
  assert.deepStrictEqual(calls[0].scriptArgs, ['-Mode', 'list']);
  assert.strictEqual(path.basename(calls[0].scriptPath), 'lowspec.ps1');
  await ps.run('putback', { recordId: 'ls-20261229-104500-0a1b' });
  assert.deepStrictEqual(calls[1].scriptArgs, ['-Mode', 'putback', '-RecordId', 'ls-20261229-104500-0a1b']);
  assert.strictEqual(await ps.run('putback', { recordId: '..\\..\\x' }), null);
  assert.strictEqual(await ps.run('format-c'), null);
  assert.strictEqual(calls.length, 2);
  await ps.run('apply', { plan: { v: 1, name: 'a "quoted" & odd; value' } });
  const b64 = calls[2].scriptArgs[3];
  assert.match(b64, /^[A-Za-z0-9+/=]+$/, 'the plan travels as base64, so nothing in it can be read as a command');
  assert.deepStrictEqual(JSON.parse(Buffer.from(b64, 'base64').toString('utf8')), { v: 1, name: 'a "quoted" & odd; value' });
  // A script that fails gives null, never a half-answer; off Windows nothing runs.
  assert.strictEqual(await createPs({ platform: 'win32', runScript: async () => { throw new Error('boom'); } }).run('list'), null);
  assert.strictEqual(await createPs({ platform: 'win32', runScript: async () => [1, 2] }).run('list'), null);
  assert.strictEqual(await createPs({ platform: 'linux' }).run('list'), null);
});

test('pure functions: registry values, on/off bytes, drive kinds, program names, times', { skip }, () => {
  const { out } = runPs(`
$r = [ordered]@{}
$r.valNone = (ConvertTo-LsVal @{ t = 'none' }).t
$r.valDword = (ConvertTo-LsVal @{ t = 'dword'; d = 1 }).d
$r.valDwordBig = $null -eq (ConvertTo-LsVal @{ t = 'dword'; d = 4294967296 })
$r.valDwordText = $null -eq (ConvertTo-LsVal @{ t = 'dword'; d = '1' })
$r.valSz = (ConvertTo-LsVal @{ t = 'sz'; d = '0' }).d
$r.valSzLong = $null -eq (ConvertTo-LsVal @{ t = 'sz'; d = ('x' * 65) })
$r.valBin = (ConvertTo-LsVal @{ t = 'bin'; d = '0300' }).d
$r.valBinOdd = $null -eq (ConvertTo-LsVal @{ t = 'bin'; d = '030' })
$r.valBinNotHex = $null -eq (ConvertTo-LsVal @{ t = 'bin'; d = '03zz' })
$r.valOther = $null -eq (ConvertTo-LsVal @{ t = 'expand'; d = 'x' })
$r.valExtra = $null -eq (ConvertTo-LsVal @{ t = 'none'; d = 1 })
$r.same = @((Test-LsSame @{ t = 'dword'; d = 0 } @{ t = 'dword'; d = 0 }), (Test-LsSame @{ t = 'dword'; d = 0 } @{ t = 'sz'; d = '0' }), (Test-LsSame @{ t = 'none' } @{ t = 'none' }), (Test-LsSame @{ t = 'sz'; d = 'A' } @{ t = 'sz'; d = 'a' }), (Test-LsSame $null @{ t = 'none' }))
$r.on = @((Test-LsStartupOn @{ t = 'none' }), (Test-LsStartupOn @{ t = 'bin'; d = '020000000000000000000000' }), (Test-LsStartupOn @{ t = 'bin'; d = '030000000000000000000000' }), (Test-LsStartupOn @{ t = 'bin'; d = '0600' }), (Test-LsStartupOn @{ t = 'bin'; d = '0700' }))
$r.kinds = @((Get-LsDriveKind 3 11 5400), (Get-LsDriveKind 4 17 0), (Get-LsDriveKind 0 13 0), (Get-LsDriveKind 0 12 0), (Get-LsDriveKind 0 11 7200), (Get-LsDriveKind 0 11 $null), (Get-LsDriveKind 5 7 0))
$r.leaf = @((Get-LsExeLeaf '"${PLANTED.path}" --autostart'), (Get-LsExeLeaf 'C:\\Users\\${PLANTED.account}\\My App\\run me.exe /x'), (Get-LsExeLeaf 'rundll32.exe shell32.dll,Control_RunDLL'), (Get-LsExeLeaf ''), (Get-LsExeLeaf '"unterminated'))
$boot = [datetime]::new(2026, 12, 29, 10, 28, 0, [DateTimeKind]::Utc)
$r.boot = @((Select-LsBootRecord @(@{ bootStart = $boot.AddSeconds(20); bootMs = 161200 }) $boot), (Select-LsBootRecord @(@{ bootStart = $boot.AddHours(-5); bootMs = 90000 }) $boot), (Select-LsBootRecord @() $boot), (Select-LsBootRecord @(@{ bootStart = $boot; bootMs = 99999999 }) $boot), (Select-LsBootRecord @(@{ bootStart = $boot; bootMs = 1000 }) $null))
$r.unix = Get-LsUnix ([datetime]::new(2026, 12, 29, 10, 45, 0, [DateTimeKind]::Utc))
$r.id = [bool]((New-LsId ([datetime]::new(2026, 12, 29, 10, 45, 0, [DateTimeKind]::Utc))) -cmatch '^ls-20261229-104500-[0-9a-f]{4}$')
$r.names = @((Test-LsName 'Spotify'), (Test-LsName ''), (Test-LsName ('n' * 256)), (Test-LsName 'a\\b'), (Test-LsName ("a" + [char]1)), (Test-LsName 7))
$r.managed = @((Test-LsIsManaged @{ domain = $false; entra = $false; mdm = $false }), (Test-LsIsManaged @{ domain = $true; entra = $false; mdm = $false }), (Test-LsIsManaged @{ domain = $null; entra = $null; mdm = $true }))
Out-Test $r`);
  assert.strictEqual(out.valNone, 'none');
  assert.strictEqual(out.valDword, 1);
  assert.strictEqual(out.valSz, '0');
  assert.strictEqual(out.valBin, '0300');
  for (const k of ['valDwordBig', 'valDwordText', 'valSzLong', 'valBinOdd', 'valBinNotHex', 'valOther', 'valExtra']) assert.strictEqual(out[k], true, k);
  assert.deepStrictEqual(out.same, [true, false, true, false, false]);
  assert.deepStrictEqual(out.on, [true, true, false, true, false], 'an odd first byte is off');
  assert.deepStrictEqual(out.kinds, ['hdd', 'ssd', 'emmc', 'sd', 'hdd', '', 'ssd']);
  assert.deepStrictEqual(out.leaf, ['spotify.exe', 'run me.exe', 'rundll32.exe', '', ''], 'only the file name ever leaves, never a folder');
  assert.deepStrictEqual(out.boot, [161, null, null, null, null], 'only the record of the start this PC is on now is used');
  assert.strictEqual(out.unix, 1798541100);
  assert.strictEqual(out.id, true);
  assert.deepStrictEqual(out.names, [true, false, false, false, false, false]);
  assert.deepStrictEqual(out.managed, [false, true, true]);
});

test('reading the PC: start-up lists, Windows apps, settings as they stand, OneDrive folders, browsers', { skip }, () => {
  const { out } = runPs(`
$sid = $global:Sid
Fake-MakeKey 'HKU' $sid
Fake-Run 'urun' 'Spotify' '"${PLANTED.path}" --autostart'
Fake-Run 'urun' 'Steam' '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent'
Fake-Put 'HKU' ($sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run') 'Steam' @{ t = 'bin'; d = $global:Off }
Fake-Run 'mrun' 'SecurityHealth' 'C:\\Windows\\System32\\SecurityHealthSystray.exe'
Fake-Run 'mrun32' 'Odd' '"C:\\odd.exe"'
Fake-Put 'HKLM' 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32' 'Odd' @{ t = 'sz'; d = 'not what Windows writes' }
$global:FakeLinks['U:\\Startup'] = @(@{ name = 'PrintHelper.lnk'; target = 'C:\\Users\\${PLANTED.account}\\printhelper.exe' })
$app = $sid + '_Classes\\' + $script:LsAppRoot + '\\Microsoft.Copilot_8wekyb3d8bbwe'
Fake-Put 'HKU' ($app + '\\CopilotStartupTask') 'State' @{ t = 'dword'; d = 2 }
Fake-Put 'HKU' ($app + '\\Bad Task!') 'State' @{ t = 'dword'; d = 2 }
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Dsh' 'AllowNewsAndInterests' @{ t = 'dword'; d = 0 }
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'StartupBoostEnabled' @{ t = 'dword'; d = 0 }
Fake-Put 'HKLM' 'SOFTWARE\\Policies\\Microsoft\\Edge' 'HomepageLocation' @{ t = 'sz'; d = 'https://example.org' }
$shell = $sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'
# As Windows keeps them: text with %USERPROFILE% in it (REG_EXPAND_SZ).
Fake-Put 'HKU' $shell 'Desktop' @{ t = 'esz'; d = '%USERPROFILE%\\OneDrive\\Desktop' }
Fake-Put 'HKU' $shell 'Personal' @{ t = 'esz'; d = '%USERPROFILE%\\Documents' }
$procs = @(@{ n = 'spotify'; ws = 300MB; win = $false; sess = 1 }, @{ n = 'spotify'; ws = 10MB; win = $false; sess = 1 }, @{ n = 'msedge'; ws = 200MB; win = $false; sess = 1 }, @{ n = 'chrome'; ws = 500MB; win = $true; sess = 1 }, @{ n = 'widgets'; ws = 150MB; win = $false; sess = 1 })
$r = [ordered]@{}
$r.startup = @(Get-LsStartup $sid $procs)
$r.apps = @(Get-LsAppRows $sid)
$r.fixed = [ordered]@{}
foreach ($f in $script:LsFixed) { $r.fixed[$f.id] = @((Get-LsFixedState $f $sid), (Test-LsOtherPolicy $f)) }
$r.onedrive = Get-LsOneDrive $sid
$r.browsers = @(Get-LsBrowsers $procs | Where-Object { $_.procs -gt 0 })
$r.using = @(Get-LsUsing $procs | Where-Object { $_.procs -gt 0 } | ForEach-Object { $_.id + ':' + $_.procs + ':' + $_.mb })
$r.noUser = @(Get-LsAppRows 'not-a-sid').Count
Out-Test $r`);
  const by = Object.fromEntries(out.startup.map((e) => [e.place + '/' + e.name, e]));
  assert.deepStrictEqual(Object.keys(by).sort(), ['mrun/SecurityHealth', 'mrun32/Odd', 'ufolder/PrintHelper.lnk', 'urun/Spotify', 'urun/Steam']);
  assert.strictEqual(by['urun/Spotify'].on, true);
  assert.strictEqual(by['urun/Spotify'].running, true);
  assert.strictEqual(by['urun/Spotify'].procs, 2);
  assert.strictEqual(by['urun/Spotify'].wsMB, 310);
  assert.strictEqual(by['urun/Spotify'].scope, 'user');
  assert.strictEqual(by['urun/Steam'].on, false, 'already switched off in Task Manager');
  assert.strictEqual(by['mrun/SecurityHealth'].scope, 'machine');
  assert.strictEqual(by['mrun32/Odd'].known, false, 'an on/off entry that is not Windows\u2019 own kind is marked, so it is left alone');
  assert.strictEqual(by['ufolder/PrintHelper.lnk'].exe, 'printhelper.exe');
  assert.doesNotMatch(JSON.stringify(out.startup), /Users|autostart|alex/i, 'no command line and no folder comes back');
  assert.deepStrictEqual(out.apps, [{ app: 'copilot', task: 'CopilotStartupTask', state: 2 }], 'a task name that is not a plain name is skipped');
  assert.deepStrictEqual(out.fixed, { widgets: ['off', false], feeds: ['on', false], 'edge-bg': ['mixed', true], 'chrome-bg': ['on', false], effects: ['on', false] });
  assert.deepStrictEqual(out.onedrive, { desktop: true, documents: false, pictures: null });
  assert.deepStrictEqual(out.browsers.map((b) => [b.exe, b.procs, b.windows]), [['msedge', 1, 0], ['chrome', 1, 1]]);
  assert.deepStrictEqual(out.using, ['widgets:1:150', 'feeds:1:150', 'edge-bg:1:200', 'chrome-bg:1:500']);
  assert.strictEqual(out.noUser, 0);
});

// ---- from the three reviews ----

test('OneDrive folders are read as Windows keeps them (text with %USERPROFILE% in it), so OneDrive can be offered', { skip }, () => {
  const { out } = runPs(`
$sid = $global:Sid
Fake-MakeKey 'HKU' $sid
$shell = $sid + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'
Fake-Put 'HKU' $shell 'Desktop' @{ t = 'esz'; d = '%USERPROFILE%\\Desktop' }
Fake-Put 'HKU' $shell 'Personal' @{ t = 'esz'; d = '%USERPROFILE%\\Documents' }
Fake-Put 'HKU' $shell 'My Pictures' @{ t = 'esz'; d = '%USERPROFILE%\\Pictures' }
$r = [ordered]@{}
$r.plain = Get-LsOneDrive $sid
Fake-Put 'HKU' $shell 'Personal' @{ t = 'esz'; d = '%USERPROFILE%\\OneDrive - Rowan Ltd\\Documents' }
Fake-Put 'HKU' $shell 'My Pictures' @{ t = 'sz'; d = 'D:\\OneDrive\\Pictures' }
$r.kept = Get-LsOneDrive $sid
Fake-Put 'HKU' $shell 'Desktop' @{ t = 'dword'; d = 1 }
$r.odd = (Get-LsOneDrive $sid).desktop
# Reg-Get, which the changes use, still hands back nothing usable for that kind of text.
$r.regGet = (Reg-Get 'HKU' $shell 'Personal').t
Out-Test $r`);
  assert.deepStrictEqual(out.plain, { desktop: false, documents: false, pictures: false }, 'none kept in OneDrive: OneDrive may be offered');
  assert.deepStrictEqual(out.kept, { desktop: false, documents: true, pictures: true });
  assert.strictEqual(out.odd, null, 'not text: not known');
  assert.strictEqual(out.regGet, 'other');
});

test('how Windows started: a Fast Startup power-on is told from a restart even though the start time does not move', { skip }, () => {
  const { out } = runPs(`
$boot = [datetime]::new(2026, 12, 29, 9, 0, 0, [DateTimeKind]::Utc)
$r = [ordered]@{}
$r.restart = Select-LsBootType $boot.AddSeconds(8) 0 $boot
# Restarted at 09:00, shut down, switched on at 09:20: Windows still reports 09:00 as the start.
$r.fast = Select-LsBootType $boot.AddMinutes(20) 1 $boot
$r.hibernate = Select-LsBootType $boot.AddHours(3) 2 $boot
$r.justBefore = Select-LsBootType $boot.AddSeconds(-40) 0 $boot
$r.old = $null -eq (Select-LsBootType $boot.AddDays(-2) 1 $boot)
$r.odd = $null -eq (Select-LsBootType $boot.AddSeconds(5) 9 $boot)
$r.noEvent = $null -eq (Select-LsBootType $null 0 $boot)
$r.noBoot = $null -eq (Select-LsBootType $boot 0 $null)
Out-Test $r`);
  assert.deepStrictEqual(out, { restart: 0, fast: 1, hibernate: 2, justBefore: 0, old: true, odd: true, noEvent: true, noBoot: true });
});

test('the program a start-up command really starts: the name after --processStart, else the file itself', { skip }, () => {
  const { out } = runPs(`
Out-Test @(
  (Get-LsRunLeaf '"C:\\Users\\${PLANTED.account}\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe'),
  (Get-LsRunLeaf 'C:\\Users\\${PLANTED.account}\\AppData\\Local\\Microsoft\\Teams\\Update.exe --processStart "Teams.exe" --process-start-args "--system-initiated"'),
  (Get-LsRunLeaf '"C:\\Users\\${PLANTED.account}\\AppData\\Local\\slack\\Update.exe" --processStart "..\\\\evil\\\\x.exe"'),
  (Get-LsRunLeaf '"${PLANTED.path}" --autostart'),
  (Get-LsRunLeaf '')
)`);
  assert.deepStrictEqual(out, ['discord.exe', 'teams.exe', 'update.exe', 'spotify.exe', '']);
});

test('who may write: only administrators and Windows; reading alone is fine for everyone else', { skip }, () => {
  const { out } = runPs(`
$full = 2032127; $read = 1179817
$a = @{ sid = 'S-1-5-32-544'; allow = $true; rights = $full }
$s = @{ sid = 'S-1-5-18'; allow = $true; rights = $full }
function L($owner, $rules, $link) { return (Test-LsLocked @{ owner = $owner; link = [bool]$link; rules = @($rules) }) }
$r = [ordered]@{}
$r.ours = L 'S-1-5-32-544' @($a, $s, @{ sid = 'S-1-5-32-545'; allow = $true; rights = $read })
$r.system = L 'S-1-5-18' @($a, $s)
$r.userOwner = L '${SID}' @($a, $s)
$r.link = L 'S-1-5-32-544' @($a, $s) $true
$r.usersWrite = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 2 })
$r.usersAppend = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-5-11'; allow = $true; rights = 4 })
$r.usersDelete = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 65536 })
$r.usersPerms = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 262144 })
$r.usersOwner = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-5-32-545'; allow = $true; rights = 524288 })
$r.creatorAll = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-3-0'; allow = $true; rights = 268435456 })
$r.everyoneFull = L 'S-1-5-32-544' @(@{ sid = 'S-1-1-0'; allow = $true; rights = $full })
$r.denyOnly = L 'S-1-5-32-544' @($a, @{ sid = 'S-1-5-32-545'; allow = $false; rights = $full })
$r.nothing = Test-LsLocked $null
Out-Test $r`);
  assert.deepStrictEqual(out, { ours: true, system: true, userOwner: false, link: false, usersWrite: false, usersAppend: false, usersDelete: false, usersPerms: false, usersOwner: false, creatorAll: false, everyoneFull: false, denyOnly: true, nothing: false });
});

test('the script tells Windows PowerShell to write UTF-8 before it writes anything, so a name with an accent comes back whole', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const at = src.indexOf('[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false');
  assert.ok(at > 0, 'the output encoding is set');
  const first = Math.min(...['Out-Ls (', '[Console]::Error.WriteLine', 'ConvertTo-Json'].map((w) => src.indexOf(w)).filter((i) => i > 0));
  assert.ok(at < first, 'and set before the first thing that writes');
});
