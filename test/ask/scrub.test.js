'use strict';
// Ask Claude: private details come out, useful ones stay. Made-up details only.
//   node --test test/ask/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { makeScrubber } = require('../../src/main/ask/scrub.js');

const KNOWN = {
  pcName: 'DESKTOP-7Q2K',
  accounts: ['Alex Rowan', 'alexr', 'Admin', 'User', 'Jo'],
  serials: ['5CG1234ABC', 'To be filled by O.E.M.', 'Default string'],
  macs: ['00:1A:2B:3C:4D:5E'],
  extra: ['Sam Carter'],
};
const S = makeScrubber(KNOWN);
const none = makeScrubber({});
// [text, expected]: also proves nothing is left and a second pass changes nothing.
function each(scrub, rows) {
  for (const [text, want] of rows) {
    const got = scrub.clean(text);
    assert.equal(got, want, text);
    assert.deepEqual(scrub.left(got), [], 'left in: ' + got);
    assert.equal(scrub.clean(got), got, 'second pass: ' + got);
  }
}

test('known values go, however they are written', () => {
  each(S, [
    ['DESKTOP-7Q2K\\alexr signed in', '[PC name]\\[user] signed in'],
    ['desktop-7q2k$ failed', '[PC name]$ failed'],
    ['Alex Rowan, alex.rowan, ALEXROWAN and Alex%20Rowan', '[user], [user], [user] and [user]'],
    ['serial 5cg1234abc, disk_5CG1234ABC_0', 'serial [serial number], disk_[serial number]_0'],
    ['001A2B3C4D5E 00-1a-2b-3c-4d-5e 001a.2b3c.4d5e', '[MAC address] [MAC address] [MAC address]'],
    ['Booked in for Sam  Carter', 'Booked in for [removed]'],
  ]);
});

test('part of a longer word is not a match', () => {
  each(makeScrubber({ accounts: ['Ann', 'Sam'] }), [['Cannot plan the same Samsung drive', 'Cannot plan the same Samsung drive'], ['Ann_PC, (sam)', '[user]_PC, ([user])']]);
});

test('generic, filler and very short names are left alone, and do not count as left', () => {
  const text = 'Admin and User opened the System log. Jo. To be filled by O.E.M. Default string';
  each(S, [[text, text]]);
  const g = makeScrubber({ pcName: 'LAPTOP', accounts: ['Administrator', 'Owner', 'Lenovo', 'Windows'] });
  each(g, [['Windows on a Lenovo laptop', 'Windows on a Lenovo laptop'], ['C:\\Users\\Owner\\x', 'C:\\Users\\Owner\\x']]);
});

test('the longest name wins, whatever kind it is', () => {
  each(makeScrubber({ accounts: ['Alex Rowan'], extra: ['Alex'] }), [['Alex Rowan and Alex', '[user] and [removed]']]);
});

test('accented and non-Latin names', () => {
  const s = makeScrubber({ accounts: ['Jos\u00e9', '\u00c9lodie', '\u0418\u0432\u0430\u043d', '\u674e\u660e', 'Stra\u00dfe', '\u0130brahim'] });
  each(s, [
    ['Jose\u0301, JOS\u00c9 and Jose', '[user], [user] and [user]'],
    ['\u00e9lodie ELODIE', '[user] [user]'],
    ['\u0418\u0412\u0410\u041d.', '[user].'],
    ['\u674e\u660e\u7684\u7535\u8111', '[user]\u7684\u7535\u8111'],
    ['STRASSE', '[user]'],
    ['ibrahim', '[user]'],
    ['D:\\Users\\\u0410\u043d\u043d\u0430\\x', 'D:\\Users\\[user]\\x'],
  ]);
});

test('an account named like one of the labels does no harm', () => {
  each(makeScrubber({ accounts: ['removed', 'secret', 'address', 'name'] }), [['name at 10.0.0.1, x@mail.example', '[user] at [IP address], [email]']]);
});

test('invisible characters cannot hide a name', () => {
  each(S, [['al\u200bex\u00adr and Alex\u202e Rowan', '[user] and [user]'], ['a\u{e0041}b\u0007c', 'ab c']]);
});

test('user folders on any drive, old and new', () => {
  each(none, [
    ['C:\\Users\\Morgan Lee\\AppData\\x.dll', 'C:\\Users\\[user]\\AppData\\x.dll'],
    ['E:\\Documents and Settings\\Morgan\\x', 'E:\\Documents and Settings\\[user]\\x'],
    ['\\Device\\HarddiskVolume3\\Users\\morgan\\x', '\\Device\\HarddiskVolume3\\Users\\[user]\\x'],
    ['Users\\morgan\\x and C:/Users/morgan/x', 'Users\\[user]\\x and C:/Users/[user]/x'],
    ['C:\\\\Users\\\\morgan\\\\x', 'C:\\\\Users\\\\[user]\\\\x'],
    ['C:\\Users\\Morgan Lee could not be loaded', 'C:\\Users\\[user] could not be loaded'],
    ['C:\\Users\\morgan is locked; see D:\\Logs\\a', 'C:\\Users\\[user] is locked; see D:\\Logs\\a'],
    ['C:\\Users\\Public\\x C:\\Users\\Default\\y', 'C:\\Users\\Public\\x C:\\Users\\Default\\y'],
    ['BUILTIN\\Users can read', 'BUILTIN\\Users can read'],
    ['C:\\Users\\Admin\\OneDrive - Rowan Plumbing\\x', 'C:\\Users\\Admin\\OneDrive - [removed]\\x'],
  ]);
});

test('SIDs', () => {
  each(none, [
    ['HKU\\S-1-5-21-1111111111-222222222-333333333-1001_Classes', 'HKU\\[SID]_Classes'],
    ['Task-S-1-12-1-1-2-3-4 for (S-1-5-18)', 'Task-[SID] for ([SID])'],
  ]);
});

test('emails, web addresses and network paths', () => {
  each(none, [
    ['write to alex.rowan+pc@mail.example.', 'write to [email].'],
    ['sam%40mail.example', '[email]'],
    ['see https://portal.example/a?id=7, or ftp://files.example', 'see [web address], or [web address]'],
    ['www.shop.example and rowanplumbing.co.uk', '[web address] and [web address]'],
    ['server1.rowan.local', '[web address]'],
    ['open \\\\NAS\\Alex Photos\\2024\\a.txt now', 'open [network path] now'],
    ['\\\\?\\UNC\\srv\\share\\x', '[network path]'],
    ['\\Device\\Mup\\srv\\share', '[network path]'],
  ]);
});

test('paths, file names and numbers that help the diagnosis stay', () => {
  for (const t of [
    '\\\\.\\PHYSICALDRIVE0 and \\\\?\\C:\\x', 'C:\\Windows\\System32\\drivers\\amdppm.sys', 'C:\\Program Files\\\\x',
    'Microsoft.VisualBasic.dll, ntoskrnl.exe, .NET Runtime 4.0.30319', 'time.windows.com,0x9',
    'stop code 0x000000A5 (0x0000000000001000, 0xFFFF8A0112345678, 0x1, 0x0)',
    'driver 31.0.101.2111, version 1.2.3.4, build 10.0.19045.3803, 2.17.1246', '2026-12-21 10:11:12', 'std::string',
    'the password is wrong', 'event 10016, 482 times',
  ]) assert.equal(S.clean(t), t);
});

test('IP and MAC addresses', () => {
  each(none, [
    ['192.168.1.20:443 and 8.8.8.8.', '[IP address]:443 and [IP address].'],
    ['fe80::1c2d:3e4f%12 at 2001:db8:0:0:0:0:0:1', '[IP address] at [IP address]'],
    ['IP:fe80::1: failed, ::ffff:192.168.1.5', 'IP:[IP address]: failed, [IP address]'],
    ['AA-BB-CC-DD-EE-FF aa:bb:cc:dd:ee:ff', '[MAC address] [MAC address]'],
  ]);
});

test('BitLocker keys and product keys', () => {
  const k = ['111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888'];
  each(none, [
    ['key ' + k.join('-') + '.', 'key [BitLocker key].'],
    [k.join(''), '[BitLocker key]'],
    [k.join(' '), '[BitLocker key]'],
    [k.join('\u2013'), '[BitLocker key]'],
    [k.slice(0, 4).join('-\n') + '-\n' + k.slice(4).join('-'), '[BitLocker key]'],
    [k.slice(0, 5).join('-'), '[BitLocker key]'],
    ['AAAAA-BBBBB-CCCCC-DDDDD-EEEEE', '[product key]'],
    ['aaaaa-bbbbb-ccccc-ddddd-eeeee', '[product key]'],
    ['BCDFGHJKMPQRTVWXY2346789B', '[product key]'],
  ]);
  assert.equal(none.clean('111111-222222 of 333333'), '111111-222222 of 333333');
});

test('volume and device ids go, DCOM component ids stay', () => {
  const id = '{2593F8B9-4EAF-457C-B68A-50F6B8EA6B54}';
  each(none, [
    ['\\\\?\\Volume' + id + '\\', '\\\\?\\Volume[device id]\\'],
    ['The server could not bind to \\Device\\NetBT_Tcpip_' + id, 'The server could not bind to \\Device\\NetBT_Tcpip_[device id]'],
    ['adapter ' + id + ' reset', 'adapter [device id] reset'],
    ['id 2593f8b9-4eaf-457c-b68a-50f6b8ea6b54', 'id [device id]'],
  ]);
  for (const t of [
    'The server ' + id + ' did not register with DCOM within the required timeout.',
    'COM Server application with CLSID \n' + id + '\n and APPID \n{15C20B67-12E7-4BB6-92BB-7AFF07997402}',
    'DCOM got error "1084" attempting to start the service X with arguments "Unavailable" in order to run the server:\n' + id,
    'Der Dienst ' + id + ' konnte nicht mit DCOM registriert werden.',
  ]) assert.equal(none.clean(t), t);
});

test('API keys and passwords', () => {
  each(none, [
    ['sk-ant-TEST-not-a-key', '[secret]'],
    ['x-api-key: sk-ant-api03-' + 'a'.repeat(60) + ' end', 'x-api-key: [secret] end'],
    ['ghp_' + 'a'.repeat(36) + ' github_pat_' + 'b'.repeat(40), '[secret] [secret]'],
    ['AKIA' + 'ABCDEFGH12345678', '[secret]'],
    ['Authorization: Bearer ' + 'abc.'.repeat(8), 'Authorization: Bearer [secret]'],
    ['password: Winter2026 pwd=abc, PIN is 1234', 'password: [secret] pwd=[secret] PIN is [secret]'],
    ['-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----', '[secret]'],
  ]);
});

test('left names what it finds', () => {
  assert.deepEqual(S.left('Alex Rowan on DESKTOP-7Q2K at 10.0.0.1').sort(), ['account', 'ip', 'pc']);
  assert.deepEqual(S.left('nothing here'), []);
});

test('odd input is safe', () => {
  for (const known of [undefined, null, {}, { accounts: 'Alex', serials: [null, {}, 5], macs: ['x', '00:00:00:00:00:00'], pcName: 7 }, { accounts: ['.*+?(', '[a-z', '\\'] }]) {
    const s = makeScrubber(known);
    assert.equal(s.clean(null), '');
    assert.equal(s.clean(undefined), '');
    assert.equal(s.clean('fine\ud800'), 'fine\ufffd');
    assert.deepEqual(s.left('fine'), []);
  }
});

test('a long hostile event cannot stall it', () => {
  const s = makeScrubber({ ...KNOWN, accounts: Array.from({ length: 40 }, (_, i) => 'Alex Rowan ' + 'abcdefghij'[i % 10] + i) });
  for (const u of ['a', 'a.', '1', '1:', '-', '\\', '\\a a', 'a@', 'C:\\Users\\', '\\Users\\a a', '123456-', 'AAAAA-', 'http://', 'sk-', 'eyJa', '{',
    '-----BEGIN PRIVATE KEY-----', ' ', 'S-1-', 'password is ', 'OneDrive - ', 'Alex ', 'Alex Rowan', 'a.b@a.', '\\\\a\\', 'a:', '0.0.']) {
    const t0 = Date.now();
    s.clean(u.repeat(Math.ceil(100000 / u.length)));
    assert.ok(Date.now() - t0 < 1500, JSON.stringify(u) + ' took ' + (Date.now() - t0) + ' ms');
  }
});

test('the work domain goes, whole or in part, and an ordinary one stays', () => {
  each(makeScrubber({ pcName: 'DESKTOP-7Q2K', domains: ['corp.rowanplumbing.example', 'WORKGROUP', 'AzureAD'] }), [
    ['ROWANPLUMBING\\sam.carter signed in', '[work domain]\\sam.carter signed in'],
    ['no logon servers for corp.rowanplumbing.example', 'no logon servers for [work domain]'],
    ['WORKGROUP, AzureAD\\x and Microsoft Corp', 'WORKGROUP, AzureAD\\x and Microsoft Corp'],
  ]);
  each(makeScrubber({ domains: ['ROWANPLUMBINGLTD'] }), [['ROWANPLUMBINGLT\\x', '[work domain]\\x']]);   // Windows' 15-character form
});

test('the serial number in a device path goes, the maker and model stay', () => {
  each(none, [
    ['USB\\VID_05AC&PID_12A8\\00008030001A2D3C4E5F0A failed', 'USB\\VID_05AC&PID_12A8\\[device id] failed'],
    ['\\\\?\\usb#vid_0781&pid_5581#4C530001234567890123#{a5dcbf10-6530-11d2-901f-00c04fb951ed}', '\\\\?\\usb#vid_0781&pid_5581#[device id]#[device id]'],
    ['USBSTOR\\Disk&Ven_SanDisk&Prod_Ultra&Rev_1.00\\4C530001&0', 'USBSTOR\\Disk&Ven_SanDisk&Prod_Ultra&Rev_1.00\\[device id]'],
    ['IDE\\DiskWDC_WD10____01.0\\5&1a2b&0&0.0.0', 'IDE\\DiskWDC_WD10____01.0\\[device id]'],
    ['BTHENUM\\Dev_AABBCCDDEEFF\\7', 'BTHENUM\\Dev_[MAC address]\\7'],
  ]);
  for (const t of ['PCI\\VEN_8086&DEV_15BC has a problem', 'C:\\Program Files\\Some IDE\\bin\\a.exe']) assert.equal(none.clean(t), t);
});

test('the other ways a password is written', () => {
  each(none, [
    ['pw: hunter2 pass: hunter2 passwd: hunter2', 'pw: [secret] pass: [secret] passwd: [secret]'],
    ['PIN 4829, password hunter2', 'PIN [secret] password [secret]'],
    ['{"password":"correct horse","a":1}', '{"password":[secret],"a":1}'],
    ['token=' + 'a1'.repeat(100) + ' api_key: abc client_secret=x access_token=y', 'token=[secret] api_key: [secret] client_secret=[secret] access_token=[secret]'],
  ]);
  for (const t of ['the password is wrong', 'password 0xC000006A', '24 pin plug, pin 12', 'memory test pass 1000', 'PublicKeyToken=b77a5c561934e089', 'Token Elevation Type']) assert.equal(none.clean(t), t);
});

test('network paths with forward slashes, and names with other dashes', () => {
  each(S, [
    ['open //ROWAN-NAS/Alex Photos/a.txt now', 'open [network path] now'],
    ['\\\\ROWAN-NAS/share', '[network path]'],
    ['//DESKTOP-7Q2K/share', '[network path]'],
    ['DESKTOP\u20117Q2K DESKTOP\u20137Q2K DESKTOP\u22127Q2K', '[PC name] [PC name] [PC name]'],
    ['S\u20111\u20115\u201121\u20111\u20112\u20113\u20111001', '[SID]'],
    ['A\u034flex Rowan and Alex\u061c Rowan', '[user] and [user]'],
  ]);
  assert.equal(S.clean('and/or C:/Windows/x'), 'and/or C:/Windows/x');
});

test('details run together all go', () => {
  for (const n of [2, 3, 4]) each(none, [['S-1-5-21-1'.repeat(n), '[SID]'.repeat(n)], ['S-1-5-18'.repeat(n), '[SID]'.repeat(n)]]);
  each(S, [['S-1-5-21-1Alex RowanS-1-5-21-1', '[SID][user][SID]']]);
});

test('the new patterns cannot be stalled either', () => {
  for (const u of ['//a', '//a b/', 'VID_a\\', 'VID_a&', 'IDE\\Disk', 'pw', 'pin ', 'password:"', 'token=\'', 'Dev_', '&', 'S-1-5-21-1']) {
    const t0 = Date.now();
    S.clean(u.repeat(Math.ceil(100000 / u.length)));
    assert.ok(Date.now() - t0 < 1500, JSON.stringify(u) + ' took ' + (Date.now() - t0) + ' ms');
  }
});
