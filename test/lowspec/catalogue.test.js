'use strict';
// Low-spec PC: what is offered on a PC, and what is not.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { LS, SID, PLANTED } = require('./helpers');
const C = require(path.join(LS, 'catalogue'));

// What lowspec.ps1 -Mode list reads on a made-up Windows 11 Home laptop.
function raw(over) {
  return Object.assign({
    ok: true, sid: SID, build: 26100, managed: { domain: false, entra: false, mdm: false },
    fixed: [{ id: 'widgets', scope: 'machine', state: 'on', other: false }, { id: 'feeds', scope: 'machine', state: 'on', other: false }, { id: 'edge-bg', scope: 'machine', state: 'on', other: false }, { id: 'chrome-bg', scope: 'machine', state: 'on', other: false }, { id: 'effects', scope: 'user', state: 'on', other: false }],
    apps: [{ app: 'copilot', task: 'CopilotStartupTask', state: 2 }, { app: 'teams', task: 'TeamsTfwStartupTask', state: 2 }, { app: 'phonelink', task: 'YourPhone', state: 1 }],
    startup: [
      { place: 'urun', name: 'Spotify', label: 'Spotify', exe: 'Spotify.exe', company: 'Spotify AB', on: true, known: true, running: true, procs: 5, wsMB: 310 },
      { place: 'urun', name: 'Steam', label: 'Steam', exe: 'steam.exe', company: 'Valve Corporation', on: true, known: true, running: true, procs: 3, wsMB: 180 },
      { place: 'urun', name: 'Discord', label: 'Discord', exe: 'Update.exe', company: 'Discord Inc.', on: true, known: true, running: false, procs: 0, wsMB: 0 },
      { place: 'urun', name: 'OneDrive', label: 'Microsoft OneDrive', exe: 'OneDrive.exe', company: 'Microsoft Corporation', on: true, known: true, running: true, procs: 1, wsMB: 90 },
      { place: 'mrun', name: 'SecurityHealth', label: 'Windows Security notification icon', exe: 'SecurityHealthSystray.exe', company: 'Microsoft Corporation', on: true, known: true, running: true, procs: 1, wsMB: 12 },
      { place: 'mrun', name: 'RtkAudUService', label: 'Realtek HD Audio Universal Service', exe: 'RtkAudUService64.exe', company: 'Realtek Semiconductor', on: true, known: true, running: true, procs: 1, wsMB: 9 },
      { place: 'mrun32', name: 'Adobe Updater', label: 'Adobe Updater Startup Utility', exe: 'AdobeARM.exe', company: 'Adobe Inc.', on: true, known: true, running: false, procs: 0, wsMB: 0 },
      { place: 'urun', name: 'GoogleUpdateTaskUser', label: 'Google Update', exe: 'GoogleUpdate.exe', company: 'Google LLC', on: true, known: true, running: false, procs: 0, wsMB: 0 },
      { place: 'ufolder', name: 'PrintHelper.lnk', label: 'PrintHelper', exe: 'printhelper.exe', company: 'Acme Print Ltd', on: true, known: true, running: true, procs: 1, wsMB: 40 },
      { place: 'urun', name: 'CCleaner Smart Cleaning', label: 'CCleaner', exe: 'CCleaner64.exe', company: 'Piriform', on: false, known: true, running: false, procs: 0, wsMB: 0 },
    ],
    browsers: [{ exe: 'msedge', procs: 6, windows: 0, wsMB: 420 }, { exe: 'chrome', procs: 0, windows: 0, wsMB: 0 }],
    onedrive: { desktop: false, documents: false, pictures: false },
    restore: { on: true, freeGB: 200 }, pendingRestart: false, people: 1,
    records: [], using: [{ id: 'widgets', procs: 2, mb: 150 }, { id: 'edge-bg', procs: 6, mb: 420 }, { id: 'app-copilot', procs: 1, mb: 60 }],
  }, over || {});
}
const build = (over, ctx) => C.buildCatalogue(C.cleanList(raw(over)), Object.assign({ windows: 11, home: true, managed: false, seen: { edge: false, chrome: false }, hasBefore: true }, ctx || {}));
const ids = (c) => c.rows.map((r) => r.id);
const row = (c, name) => c.rows.find((r) => r.name.startsWith(name));

test('a made-up Windows 11 PC: what is ticked, what needs the customer, and what is never offered', () => {
  const c = build();
  assert.deepStrictEqual(c.rows.map((r) => r.name + (r.ticked ? ' [x]' : ' [ ]')), [
    'Spotify [x]', 'Steam [x]', 'Discord [ ]', 'OneDrive [ ]', 'PrintHelper [ ]', 'Copilot [x]', 'Microsoft Teams [ ]',
    'Widgets [x]', 'Microsoft Edge: staying on when closed [x]', 'See-through windows and animations [x]',
  ]);
  assert.strictEqual(c.summary, '6 of 10 are ticked for you: low risk, nothing the customer relies on, and each can be put back. The other 4 need the customer\u2019s say-so first.');
  assert.deepStrictEqual(c.counts, { rows: 10, ticked: 6 });
  assert.deepStrictEqual(c.groups.map((g) => g.id), ['startup', 'windows', 'feel']);
  // Never offered: security, hardware helpers, update helpers, an entry already off.
  for (const never of ['Security', 'Realtek', 'Updater', 'Google Update', 'CCleaner']) assert.strictEqual(row(c, never), undefined, never);
  assert.match(c.leftOn, /^Left switched on: Windows Security notification icon, Realtek HD Audio Universal Service and the update helpers, which deliver security fixes\./);
  assert.strictEqual(row(c, 'Spotify').using, '310 MB');
  assert.strictEqual(row(c, 'Spotify').usingSub, '5 processes');
  assert.strictEqual(row(c, 'Discord').using, 'Not running now');
  assert.strictEqual(row(c, 'See-through').using, 'Feel only');
  assert.strictEqual(row(c, 'Spotify').scope, 'This user');
  assert.strictEqual(row(c, 'Widgets').scope, 'All users');
  // An unknown program is offered unticked, with a warning.
  assert.match(row(c, 'PrintHelper').check, /Only if you know what it is/);
  assert.strictEqual(c.leftAlone.items.length, 6);
  assert.strictEqual(c.restorePoint.ticked, true);
  assert.strictEqual(c.blocked, '');
});

test('every row id maps to a target main made itself; the page never sees a registry place', () => {
  const c = build();
  for (const id of ids(c)) {
    assert.match(id, /^[a-z0-9-]{1,40}$/);
    assert.ok(c.targets.has(id));
  }
  assert.deepStrictEqual(c.targets.get('widgets'), { kind: 'fixed', id: 'widgets' });
  assert.deepStrictEqual(c.targets.get('app-copilot'), { kind: 'app', id: 'app-copilot', app: 'copilot', task: 'CopilotStartupTask' });
  const sp = c.targets.get(C.stableId('urun', 'Spotify'));
  assert.deepStrictEqual(sp, { kind: 'startup', id: C.stableId('urun', 'Spotify'), place: 'urun', name: 'Spotify' });
  // The rows the page gets hold words only: no path, no value, no place.
  const shown = JSON.stringify(c.rows);
  assert.doesNotMatch(shown, /HKLM|HKU|SOFTWARE\\|Policies|urun|mrun|\.exe/i);
  assert.deepStrictEqual(Object.keys(c.rows[0]).sort(), ['check', 'feelOnly', 'group', 'id', 'loses', 'name', 'scope', 'ticked', 'using', 'usingSub', 'what']);
});

test('Edge and Chrome are offered only when seen running with no window open', () => {
  // Edge in the background now -> offered. Chrome not running -> not even mentioned.
  let c = build();
  assert.ok(ids(c).includes('edge-bg'));
  assert.match(row(c, 'Microsoft Edge').what, /^Offered because Edge was running with no window open just now\./);
  assert.strictEqual(ids(c).includes('chrome-bg'), false);
  assert.strictEqual(c.notOffered.some((l) => /Chrome/.test(l)), false);
  // Chrome running, but with a window open -> named as not offered, with the reason.
  c = build({ browsers: [{ exe: 'msedge', procs: 4, windows: 1, wsMB: 300 }, { exe: 'chrome', procs: 9, windows: 2, wsMB: 800 }] });
  assert.strictEqual(ids(c).includes('edge-bg'), false);
  assert.strictEqual(ids(c).includes('chrome-bg'), false);
  assert.ok(c.notOffered.includes('Google Chrome: not offered. It was not running in the background in the before reading, so there is nothing to gain, and no reason to make Chrome say \u201cManaged by your organisation\u201d.'));
  assert.ok(c.notOffered.some((l) => /^Microsoft Edge: not offered\./.test(l)));
  // Seen in the background during the before reading -> offered, even though it is not running now.
  c = build({ browsers: [] }, { seen: { edge: true, chrome: true } });
  assert.ok(ids(c).includes('edge-bg') && ids(c).includes('chrome-bg'));
  assert.match(row(c, 'Google Chrome').what, /with no window open in the before reading\./);
  // Chrome in the background now -> offered.
  c = build({ browsers: [{ exe: 'chrome', procs: 3, windows: 0, wsMB: 200 }] });
  assert.ok(ids(c).includes('chrome-bg'));
  assert.match(row(c, 'Google Chrome').loses, /Managed by your organisation/);
});

test('OneDrive is offered only when Desktop, Documents and Pictures are all known not to be kept in it', () => {
  let c = build();
  assert.strictEqual(row(c, 'OneDrive').ticked, false);
  assert.match(row(c, 'OneDrive').check, /Ask first/);
  c = build({ onedrive: { desktop: true, documents: false, pictures: false } });
  assert.strictEqual(row(c, 'OneDrive'), undefined);
  assert.ok(c.notOffered.some((l) => /^OneDrive: not offered\. Desktop, Documents or Pictures on this PC are kept in OneDrive/.test(l)));
  c = build({ onedrive: { desktop: false, documents: null, pictures: false } });
  assert.strictEqual(row(c, 'OneDrive'), undefined);
  assert.ok(c.notOffered.some((l) => /could not tell whether Desktop, Documents and Pictures are kept in OneDrive/.test(l)));
  c = build({ onedrive: null });
  assert.strictEqual(row(c, 'OneDrive'), undefined);
});

test('rows that are already off are not offered again, and are named', () => {
  const c = build({
    fixed: [{ id: 'widgets', state: 'off' }, { id: 'edge-bg', state: 'off' }, { id: 'effects', state: 'off' }, { id: 'chrome-bg', state: 'on' }, { id: 'feeds', state: 'on' }],
    apps: [{ app: 'copilot', task: 'CopilotStartupTask', state: 1 }],
  });
  for (const id of ['widgets', 'edge-bg', 'effects', 'app-copilot']) assert.strictEqual(ids(c).includes(id), false, id);
  assert.ok(c.notOffered.includes('Widgets: already switched off.'));
  assert.ok(c.notOffered.includes('Microsoft Edge: staying on when closed: already switched off.'));
  assert.ok(c.notOffered.includes('See-through windows and animations: already switched off.'));
  // A start-up entry already off is simply not listed.
  assert.strictEqual(row(c, 'CCleaner'), undefined);
  // A setting whose state could not be read is not offered either.
  const u = build({ fixed: [{ id: 'widgets', state: 'who knows' }] });
  assert.deepStrictEqual(ids(u).filter((i) => C.FIXED.includes(i)), []);
});

test('Windows 10 gets "News and interests", Windows 11 gets "Widgets", never both', () => {
  const ten = build({ build: 19045 }, { windows: 10 });
  assert.ok(ids(ten).includes('feeds'));
  assert.strictEqual(ids(ten).includes('widgets'), false);
  assert.strictEqual(row(ten, 'News and interests').loses, 'The weather button and its news panel on the taskbar.');
  const eleven = build();
  assert.ok(ids(eleven).includes('widgets'));
  assert.strictEqual(ids(eleven).includes('feeds'), false);
  const unknown = build({}, { windows: null });
  assert.strictEqual(ids(unknown).includes('widgets') || ids(unknown).includes('feeds'), false);
  // Home edition: the row warns that Windows may ignore the setting.
  assert.match(row(eleven, 'Widgets').what, /On a Home edition Windows may ignore this setting/);
  assert.doesNotMatch(row(build({}, { home: false }), 'Widgets').what, /Home edition/);
});

test('a workplace-managed PC: nothing for all users is offered, and the page is told why', () => {
  for (const managed of [{ domain: true, entra: false, mdm: false }, { domain: false, entra: true, mdm: false }, { domain: false, entra: false, mdm: true }]) {
    const c = build({ managed });
    assert.ok(c.rows.length > 0);
    assert.ok(c.rows.every((r) => r.scope === 'This user'), JSON.stringify(managed));
    for (const id of ['widgets', 'edge-bg', 'chrome-bg']) assert.strictEqual(ids(c).includes(id), false);
    assert.ok(c.notOffered.includes('This PC is managed by a workplace (domain, Entra or device management), so changes for all users are not offered here.'));
    assert.strictEqual(c.ready.find((r) => r.id === 'managed').state, 'info');
  }
  // An all-users start-up entry is left out too.
  const c = build({ managed: { domain: true }, startup: [{ place: 'mrun', name: 'Steam', label: 'Steam', exe: 'steam.exe', company: 'Valve', on: true, known: true }] });
  assert.strictEqual(row(c, 'Steam'), undefined);
});

test('nobody signed in at the screen: nothing for one person is offered', () => {
  const c = build({ sid: null });
  assert.ok(c.rows.every((r) => r.scope === 'All users'));
  assert.ok(c.notOffered.some((l) => /could not tell who is signed in at the screen/.test(l)));
});

test('an update restart waiting, or a second person signed in, blocks the changes with a plain reason', () => {
  assert.match(build({ pendingRestart: true }).blocked, /^Windows needs a restart to finish an update\./);
  assert.match(build({ people: 2 }).blocked, /^A second person is signed in\./);
  assert.strictEqual(build({ people: null, pendingRestart: null }).blocked, '');
});

test('the restore point is left unticked only when System Restore is off and the drive is short of space', () => {
  assert.strictEqual(build({ restore: { on: false, freeGB: 6 } }).restorePoint.ticked, false);
  assert.match(build({ restore: { on: false, freeGB: 6 } }).restorePoint.note, /short of space/);
  const off = build({ restore: { on: false, freeGB: 200 } }).restorePoint;
  assert.strictEqual(off.ticked, true);
  assert.strictEqual(off.label, 'Create a System Restore point first. System Restore is off: this switches it on');
  assert.strictEqual(build().restorePoint.label, 'Create a System Restore point first (recommended)');
  assert.strictEqual(build().restorePoint.note, '');
  assert.strictEqual(off.note, '');
});

test('where Windows will not say whether System Restore is on, the tick box says it will be switched on and left on', () => {
  const unknown = build({ restore: { on: null, freeGB: 200 } }).restorePoint;
  assert.strictEqual(unknown.ticked, true);
  assert.strictEqual(unknown.label, 'Create a System Restore point first (recommended)');
  assert.strictEqual(unknown.note, 'TM Toolset could not be sure whether System Restore is on: this switches it on, and it is left on afterwards.');
  // Short of space as well: left unticked, and the note still says what ticking it would do.
  const short = build({ restore: { on: null, freeGB: 6 } }).restorePoint;
  assert.strictEqual(short.ticked, false);
  assert.strictEqual(short.note, 'Left unticked: the Windows drive is short of space. If ticked, System Restore is switched on and left on.');
  // Anything that is not a plain yes or no from the script counts as "did not say".
  assert.strictEqual(build({ restore: { on: 'maybe', freeGB: 200 } }).restorePoint.note, unknown.note);
  assert.strictEqual(build({ restore: { freeGB: 200 } }).restorePoint.note, unknown.note);
});

test('what the script says is cleaned: junk rows, odd places and over-long names are dropped', () => {
  const list = C.cleanList(raw({
    sid: 'S-1-5-21-1; evil',
    fixed: [{ id: 'made-up', state: 'on' }, { id: 'widgets', state: 'on' }, 'x', null],
    apps: [{ app: 'copilot', task: '..\\..\\x', state: 2 }, { app: 'notepad', task: 'T', state: 2 }, { app: 'teams', task: 'TeamsTfwStartupTask', state: '2' }],
    startup: [{ place: 'hklm', name: 'X', on: true }, { place: 'urun', name: '', on: true }, { place: 'urun', name: 'a'.repeat(300), on: true }, { place: 'urun', name: 'Bad\u0001Name', on: true }, { place: 'urun', name: '..\\..\\Policies', on: true }, { place: 'urun', name: 'Fine', exe: 'C:\\x\\y.exe', on: true }, 7],
    records: [{ id: 'ls-20261229-104500-0a1b', at: 1798541100, state: 'open', rows: 5 }, { id: '../../x', at: 1, state: 'open' }, { id: 'ls-20261229-104500-0a1c', at: 1798541100, state: 'weird' }],
    using: [{ id: 'widgets', procs: -1, mb: 'lots' }, { id: 'BAD ID', procs: 1, mb: 1 }],
  }));
  assert.strictEqual(list.sid, null);
  assert.deepStrictEqual(Object.keys(list.fixed), ['widgets']);
  assert.deepStrictEqual(list.apps, []);
  assert.deepStrictEqual(list.startup.map((e) => e.name), ['Fine']);
  assert.strictEqual(list.startup[0].exe, '', 'a path is not a file name');
  assert.deepStrictEqual(list.records, [{ id: 'ls-20261229-104500-0a1b', at: 1798541100000, state: 'open', rows: 5, done: 5 }]);
  assert.deepStrictEqual(list.using, { widgets: { procs: 0, mb: 0 } });
  assert.strictEqual(C.cleanList(null), null);
  assert.strictEqual(C.cleanList({ ok: false, error: 'windows' }), null);
});

test('what was read of the undo folder: taken only as the script says it, and anything not understood makes the list "not whole" (never "not there")', () => {
  const A = 'ls-20261229-104500-0a1b';
  const B = 'ls-20261229-104500-0a1c';
  const store = (over, records) => C.cleanList(raw(Object.assign({ records: records || [] }, over))).store;
  // An older script, or an answer that says nothing of the folder: not read.
  assert.deepStrictEqual(store({}), { folder: 'unread', unread: [], more: false });
  assert.deepStrictEqual(store({ store: { folder: 'gone', unread: [], more: false } }), { folder: 'unread', unread: [], more: false });
  assert.deepStrictEqual(store({ store: { folder: 'ok', unread: 'none', more: false } }), { folder: 'unread', unread: [], more: false });
  // As the script says it.
  assert.deepStrictEqual(store({ store: { folder: 'none', unread: [], more: false } }), { folder: 'none', unread: [], more: false });
  assert.deepStrictEqual(store({ store: { folder: 'ok', unread: [{ id: A, why: 'busy' }, { id: B, why: 'json', extra: 'C:\\Users\\Alex Rowan' }], more: false } }),
    { folder: 'ok', unread: [{ id: A, why: 'busy' }, { id: B, why: 'json' }], more: false });
  // An entry that is not a record id and a plain word, or a record that was not taken: the list is not whole.
  assert.deepStrictEqual(store({ store: { folder: 'ok', unread: [{ id: '..\\x', why: 'busy' }, { id: A, why: 'Not A Word' }, { id: B, why: 'busy' }], more: false } }),
    { folder: 'ok', unread: [{ id: B, why: 'busy' }], more: true });
  assert.strictEqual(store({ store: { folder: 'ok', unread: [], more: false } }, [{ id: A, at: 1798541100, state: 'open', rows: 2 }, { id: 'bad', at: 1, state: 'open' }]).more, true);
  assert.strictEqual(store({ store: { folder: 'ok', unread: Array.from({ length: 201 }, () => ({ id: A, why: 'more' })), more: false } }).more, true);
});

test('security, update helpers and hardware helpers are recognised whoever made them', () => {
  const kind = (label, name, exe, company) => C.classify({ label, name: name || label, exe: exe || '', company: company || '' }).kind;
  for (const l of ['McAfee LiveSafe', 'Malwarebytes Tray', 'Windows Defender', 'ESET Security', 'Norton 360']) assert.strictEqual(kind(l), 'keep', l);
  for (const l of ['Google Update', 'Adobe Updater Startup Utility', 'Java Update Scheduler', 'Microsoft Edge Update', 'Brave AutoUpdate']) assert.strictEqual(kind(l), 'keep', l);
  for (const l of ['Realtek Audio', 'Synaptics TouchPad', 'ELAN Touchpad', 'NVIDIA Display', 'Logitech Options', 'HP Hotkey Support']) assert.strictEqual(kind(l), 'keep', l);
  // Discord and Teams start through a file called Update.exe: still the program, not an update helper.
  assert.strictEqual(kind('Discord', 'Discord', 'update.exe'), 'known');
  assert.strictEqual(kind('Spotify'), 'known');
  assert.strictEqual(kind('Open Source Pen Tool'), 'keep');
  assert.strictEqual(kind('Opensuite Helper'), 'unknown');
  assert.strictEqual(kind('PrintHelper', 'PrintHelper', 'printhelper.exe', 'Acme Print Ltd'), 'unknown');
  assert.strictEqual(kind('Cortana', 'Cortana', 'cortana.exe', 'Microsoft Corporation'), 'keep');
});

test('nothing private rides out in a row: an account name in a path or a label is not shown', () => {
  const c = build({ startup: [{ place: 'urun', name: 'Spotify', label: 'Spotify', exe: PLANTED.path, company: 'Spotify AB', on: true, known: true, procs: 1, wsMB: 10 }] });
  assert.doesNotMatch(JSON.stringify(c.rows), new RegExp(PLANTED.account.replace('.', '\\.')));
  assert.doesNotMatch(JSON.stringify([...c.targets.values()]), /Users\\/);
});

test('the words for a refused row say what to do by hand, and never force it', () => {
  const t = C.refusedText({ kind: 'fixed', id: 'edge-bg' }, 'Microsoft Edge', 'windows');
  assert.match(t.text, /^Windows did not accept this, so nothing was changed and nothing is recorded\. To do it by hand: in Edge, open Settings, System and performance/);
  const s = C.refusedText({ kind: 'startup', place: 'urun', name: 'Steam' }, 'Steam', 'windows');
  assert.strictEqual(s.open, 'startup-apps');
  assert.strictEqual(s.button, 'Open Startup settings');
  assert.match(C.refusedText({ kind: 'fixed', id: 'widgets' }, 'Widgets', 'managed').text, /managed by a workplace/);
  assert.match(C.leftText({ kind: 'startup', place: 'urun', name: 'Steam' }, 'Steam', 'on-again'), /someone has switched it back on in Task Manager\. That is their choice, not ours to undo/);
  assert.match(C.backText({ kind: 'fixed', id: 'edge-bg' }, { other: false }), /\u201cManaged by your organisation\u201d goes\.$/);
  assert.match(C.backText({ kind: 'fixed', id: 'edge-bg' }, { other: true }), /still says \u201cManaged by your organisation\u201d/);
});

// ---- from the three reviews ----

test('more security programs are never offered: named makers, and anything that calls itself antivirus, security or a firewall', () => {
  const cls = (label, name, exe, company) => C.classify({ label, name: name || label, exe: exe || '', company: company || '' });
  for (const c of [
    ['Avira Security', 'Avira SystrayStartTrigger', 'avira.systray.exe', 'Avira Operations GmbH'],
    ['G DATA Security Client', 'G DATA AntiVirus Tray', 'avktray.exe', 'G DATA CyberDefense AG'],
    ['TotalAV', 'TotalAV', 'totalav.exe', 'TotalAV'],
    ['ZoneAlarm', 'ZoneAlarm', 'zatray.exe', 'Check Point Software Technologies'],
    ['COMODO Internet Security', 'COMODO Internet Security', 'cistray.exe', 'COMODO'],
    ['K7 TotalSecurity', 'K7TSecurity', 'k7tsecurity.exe', 'K7 Computing'],
    ['HP Wolf Security', 'HPWolf', 'hpwolf.exe', 'HP Inc.'],
    ['Tray', 'tray', 'tray.exe', 'Acme Anti-Virus Ltd'],
    ['Acme Firewall', 'fw', 'fw.exe', 'Acme'],
  ]) assert.deepStrictEqual(cls(...c), { kind: 'keep', why: 'security' }, c[0]);
  // And none of them reaches the list.
  const c = build({ startup: [{ place: 'mrun', name: 'Avira SystrayStartTrigger', label: 'Avira Security', exe: 'avira.systray.exe', company: 'Avira Operations GmbH', on: true, known: true, running: true, procs: 1, wsMB: 80 }] });
  assert.strictEqual(c.rows.some((r) => /avira/i.test(r.name)), false);
});

test('"Origin" means the EA launcher only by its own file: ORIGIN PC\u2019s control centre is not ticked as a games launcher', () => {
  const cls = (label, name, exe, company) => C.classify({ label, name, exe, company });
  const pc = cls('ORIGIN Control Center', 'OriginCC', 'controlcenter.exe', 'ORIGIN PC');
  assert.strictEqual(pc.kind, 'unknown', 'not known, so it is offered unticked with "ask first"');
  assert.strictEqual(cls('Origin', 'Origin', 'Origin.exe', 'Electronic Arts').known.name, 'EA app');
  assert.strictEqual(cls('EA', 'EADM', 'EADesktop.exe', 'Electronic Arts').known.name, 'EA app');
  assert.strictEqual(cls('EA app', 'EA app', 'launcher.exe', '').known.name, 'EA app');
  const c = build({ startup: [{ place: 'mrun', name: 'OriginCC', label: 'ORIGIN Control Center', exe: 'controlcenter.exe', company: 'ORIGIN PC', on: true, known: true, running: true, procs: 1, wsMB: 30 }] });
  assert.strictEqual(row(c, 'ORIGIN Control Center').ticked, false);
});

test('a sound, touchpad or graphics helper is left on even when its name also holds a known program\u2019s word', () => {
  const kind = (label, name, exe, company) => C.classify({ label, name: name || label, exe: exe || '', company: company || '' });
  assert.deepStrictEqual(kind('Steam Audio Driver Helper', 'SteamAudio', 'steamaudio.exe', 'Valve'), { kind: 'keep', why: 'hardware' });
  assert.deepStrictEqual(kind('Zoom Touchpad Service', 'ZoomTP', 'zoomtp.exe', 'Acme'), { kind: 'keep', why: 'hardware' });
  // The programs themselves are still known.
  assert.strictEqual(kind('Steam', 'Steam', 'steam.exe', 'Valve Corporation').kind, 'known');
  assert.strictEqual(kind('Zoom', 'Zoom', 'Zoom.exe', 'Zoom Video Communications').kind, 'known');
  assert.strictEqual(kind('Discord', 'Discord', 'update.exe', 'Discord Inc.').kind, 'known');
});

test('a start-up program whose own file is not known is shown as "Not measured", never as "Not running now"', () => {
  const c = build({ startup: [
    { place: 'urun', name: 'Mystery', label: 'Mystery', exe: 'rundll32.exe', company: 'Acme', on: true, known: true, running: false, procs: 0, wsMB: 0, measured: false },
    { place: 'urun', name: 'Quiet', label: 'Quiet', exe: 'quiet.exe', company: 'Acme', on: true, known: true, running: false, procs: 0, wsMB: 0, measured: true },
    { place: 'urun', name: 'Old', label: 'Old script', exe: 'old.exe', company: 'Acme', on: true, known: true, running: false, procs: 0, wsMB: 0 },
  ] });
  assert.deepStrictEqual([row(c, 'Mystery').using, row(c, 'Mystery').usingSub], ['Not measured', 'its program is not known']);
  assert.strictEqual(row(c, 'Quiet').using, 'Not running now');
  assert.strictEqual(row(c, 'Old script').using, 'Not running now');
});

test('the words for a part-changed row, and for a start-up row that could not be looked for after the restart', () => {
  const t = C.refusedText({ kind: 'fixed', id: 'effects' }, 'See-through windows and animations', 'part');
  assert.match(t.text, /^Windows took part of this change, refused the rest, and would not take the first part back, so it is part-changed\. It is in the undo record on this PC: \u201cPut everything back\u201d tries again\.$/);
  assert.doesNotMatch(t.text, /nothing was changed/);
  const ref = { kind: 'startup', place: 'urun', name: 'Mystery' };
  assert.deepStrictEqual(C.checkText(ref, 'Mystery', { set: true, running: null }), { state: 'ok', text: 'Mystery: start-up is still switched off' });
  assert.deepStrictEqual(C.checkText(ref, 'Mystery', { set: true, running: false }), { state: 'ok', text: 'Mystery did not start' });
  assert.deepStrictEqual(C.checkText(ref, 'Mystery', { set: true, running: true }), { state: 'bad', text: 'Mystery is running, though its start-up is switched off' });
});
