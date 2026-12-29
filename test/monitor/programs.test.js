'use strict';
// What the reader sends is read one named field at a time: grouping, the two
// lists, the rows for Ask Claude, and privacy. Made-up names and figures.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const H = require('./helpers');
const P = require(path.join(H.MON, 'programs.js'));
const R = require(path.join(H.MON, 'rules.js'));

const NOW = 1700000600000;
const GB8 = Math.round(7.9 * H.GIB);
const quiet = () => R.judgePc({ now: NOW, hold: {}, since: {}, latest: {}, series: { cpu: H.points(NOW, 200, 20), mem: H.points(NOW, 200, 49), avail: [], disk: [], irq: [], ownCpu: [] } });
const short = () => R.judgePc({ now: NOW, hold: {}, since: {}, latest: { commitPct: 96 }, series: { cpu: H.points(NOW, 200, 58), mem: H.points(NOW, 200, 92), avail: [], disk: [], irq: [], ownCpu: [] } });
const facts = { memTotalBytes: GB8, cores: 4, threads: 8 };
const judged = (procs, pc, cpu) => R.judgePrograms({ rows: P.toRows(procs), pc, facts, cpuPct: cpu || 20, tmJob: false, ready: true });

const VIEW5 = () => P.cleanSample(H.readerSample({ procs: H.readerProcs([
  { n: 'chrome', x: 'chrome.exe', c: 38, cpu: 19, ws: 3174, cm: 5734, top: 900, d: 'Google Chrome', w: 'programs' },
  { n: 'Memory Compression', c: 1, cpu: 0, ws: 1130, cm: 0, k: 'c' },
  { n: 'svchost', x: 'svchost.exe', c: 61, cpu: 1, ws: 430, cm: 900, top: 120, d: 'Host Process for Windows Services', w: 'windows' },
  { n: 'MsMpEng', x: 'MsMpEng.exe', c: 1, cpu: 6, ws: 240, cm: 420, top: 420, d: 'Antimalware Service Executable', w: 'programdata' },
  { n: 'explorer', x: 'explorer.exe', c: 1, cpu: 0, ws: 120, cm: 210, top: 210, d: 'Windows Explorer', w: 'windows' },
  { n: 'TiWorker', x: 'TiWorker.exe', c: 1, cpu: 27, ws: 140, cm: 180, top: 180, d: 'Windows Modules Installer Worker', w: 'windows' },
  { n: 'OneDrive', x: 'OneDrive.exe', c: 1, cpu: 0, ws: 95, cm: 150, top: 150, d: 'Microsoft OneDrive', w: 'user' },
  { n: 'System', c: 1, cpu: 3, ws: 1, cm: 0, k: 's' },
], { own: { c: 6, cpu: 1, ws: 190, cm: 260 } }) })).procs;

test('grouping: the same file name in any letter case is one program, figures added up', () => {
  const procs = P.cleanSample({ procs: { rows: [
    { n: 'chrome', x: 'chrome.exe', c: 20, cpu: 10, ws: 1000, cm: 2000, top: 300, d: 'Google Chrome', w: 'programs' },
    { n: 'CHROME', x: 'Chrome.EXE', c: 18, cpu: 9, ws: 500, cm: 700, top: 450 },
    { n: 'notepad', c: 2, cpu: 0.5, ws: 20, cm: 30, top: 16 },
  ], tot: { c: 40, cpu: 21 } } }).procs;
  const rows = P.toRows(procs);
  assert.equal(rows.length, 2);
  const chrome = rows.find((r) => r.key === 'chrome.exe');
  assert.deepEqual([chrome.count, chrome.cpuPct, chrome.memMB, chrome.commitMB, chrome.topCommitMB], [38, 19, 1500, 2700, 450]);
  assert.equal(chrome.name, 'Google Chrome');
  assert.equal(chrome.sub, 'chrome.exe \u00b7 38 processes');
  assert.equal(chrome.where, 'Programs');
  // No file name from the reader: the counter's name, with .exe put back.
  const np = rows.find((r) => r.key === 'notepad.exe');
  assert.deepEqual([np.exe, np.name, np.sub, np.known], ['notepad.exe', 'notepad.exe', 'notepad.exe \u00b7 2 processes', null]);
});

test('grouping: System, Memory Compression and TM Toolset are told apart', () => {
  const rows = P.toRows(VIEW5());
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.deepEqual([by.system.kind, by.system.name, by.system.sub], ['system', 'System', 'Windows']);
  assert.deepEqual([by['memory compression'].kind, by['memory compression'].sub, by['memory compression'].commitMB], ['compression', 'Part of Windows', null]);
  assert.deepEqual([by['@own'].kind, by['@own'].name, by['@own'].sub, by['@own'].exe], ['own', 'TM Toolset', '6 processes', null]);
  assert.equal(by['msmpeng.exe'].name, 'Microsoft Defender Antivirus', 'the name the app knows it by');
  assert.equal(by['msmpeng.exe'].description, 'Antimalware Service Executable', "the file's own words, for Ask Claude");
  assert.equal(by['explorer.exe'].name, 'Windows Explorer', "not on the list: the file's own description");
  assert.deepEqual(by['svchost.exe'].services, ['SysMain', 'wuauserv']);
  assert.equal(by['svchost.exe'].busy.what, 'Windows Update');
});

test('Service Host is only excused as Windows Update when it was seen running from the Windows folder', () => {
  const host = (w) => P.toRows(P.cleanSample({ procs: { rows: [Object.assign({ n: 'svchost', x: 'svchost.exe', c: 4, cpu: 62, ws: 300, cm: 500, top: 200 }, w ? { w } : {})], tot: { c: 4, cpu: 62 }, svc: ['wuauserv'] } }).procs)[0];
  assert.equal(host('windows').busy.what, 'Windows Update');
  // Its busiest member's folder could not be read: named, but not excused.
  const unread = host(null);
  assert.deepEqual([unread.name, unread.busy, unread.where], ['Service Host', null, null]);
  // Its busiest member runs from a user folder: not Service Host at all.
  const fake = host('user');
  assert.deepEqual([fake.name, fake.known, fake.busy, fake.where], ['svchost.exe', null, null, 'a user folder']);
  const hot = R.judgePc({ now: NOW, hold: {}, since: {}, latest: {}, series: { cpu: H.points(NOW, 200, 92), mem: H.points(NOW, 200, 49), avail: [], disk: [], irq: [], ownCpu: [] } });
  const j = R.judgePrograms({ rows: [fake], pc: hot, facts, cpuPct: 92, tmJob: false, ready: true });
  assert.equal(j.rows[0].verdictCpu, 'High');
  assert.deepEqual(j.heldBusy, []);
  assert.equal(P.askRows(j)[0].where, 'a user folder', 'and Ask Claude is told where it runs from');
});

test('the panel lists for a memory problem match view 5', () => {
  const j = judged(VIEW5(), short(), 58);
  const lists = P.panelLists(j, { memShort: true, memTotalBytes: GB8, memUsedBytes: 7.3 * H.GIB, commitBytes: 11000 * H.MIB, totalCpuPct: 59 });
  assert.equal(lists.ready, true);
  assert.equal(lists.memShort, true);
  assert.deepEqual(lists.cpu.rows.map((r) => [r.name, r.sub, r.cpuPct, r.verdict]), [
    ['Windows Modules Installer', 'TiWorker.exe \u00b7 1 process', 27, 'Busy for now'],
    ['Google Chrome', 'chrome.exe \u00b7 38 processes', 19, 'Normal'],
    ['Microsoft Defender Antivirus', 'MsMpEng.exe \u00b7 1 process', 6, 'Normal'],
    ['System', 'Windows', 3, 'Normal'],
    ['Service Host', 'svchost.exe \u00b7 61 processes', 1, 'Nothing flagged'],
    ['TM Toolset', '6 processes', 1, 'Normal'],
  ]);
  assert.equal(lists.cpu.restPct, 2);
  assert.equal(lists.cpu.rows[0].note, 'Windows is installing updates or repairing its own files. It usually settles when that is done. A restart may be waiting.');
  assert.equal(lists.cpu.rows[3].note, 'Windows itself and its drivers.');
  assert.equal(lists.cpu.rows[1].note, null, 'the browser note belongs to the memory list');
  // Memory: most asked for first; Memory Compression ranks by what it holds.
  assert.deepEqual(lists.mem.rows.map((r) => [r.name, r.memText, r.commitText, r.verdict]), [
    ['Google Chrome', '3.1 GB', '5.6 GB', 'High'],
    ['Memory Compression', '1.1 GB', null, 'Symptom'],
    ['Service Host', '430 MB', '900 MB', 'Nothing flagged'],
    ['Microsoft Defender Antivirus', '240 MB', '420 MB', 'Normal'],
    ['TM Toolset', '190 MB', '260 MB', 'Normal'],
    ['Windows Explorer', '120 MB', '210 MB', 'Nothing flagged'],
  ]);
  assert.equal(lists.mem.rows[0].note, 'Web browser. Each tab and add-on is its own process, so memory grows with the number of tabs.');
  assert.equal(lists.mem.rows[1].note, 'Windows squeezing memory so it can avoid using the disk. A large figure is a sign the PC is short of memory, not a fault of its own.');
  assert.equal(lists.mem.rows[2].note, 'Windows services, grouped together.');
  assert.equal(lists.mem.rows[0].memSharePct, 39);
  assert.equal(lists.mem.rows[4].kind, 'own');
  assert.equal(lists.mem.restMB, Math.round(7.3 * 1024 - (3174 + 1130 + 430 + 240 + 190 + 120)));
  assert.equal(lists.mem.restCommitMB, 11000 - (5734 + 900 + 420 + 260 + 210));
  assert.equal(typeof lists.mem.restText, 'string');
});

test('the panel lists on a quiet PC: in memory now, biggest first, TM Toolset always shown', () => {
  const procs = VIEW5();
  const lists = P.panelLists(judged(procs, quiet()), { memShort: false, memTotalBytes: GB8, memUsedBytes: 6 * H.GIB, totalCpuPct: 59 });
  assert.deepEqual(lists.mem.rows.map((r) => r.name), ['Google Chrome', 'Memory Compression', 'Service Host', 'Microsoft Defender Antivirus', 'TM Toolset', 'Windows Modules Installer']);
  assert.ok(lists.mem.rows.length <= P.LIST_ROWS + 1);
  assert.equal(lists.mem.restCommitMB, null, 'committed memory was not read');
  // A row holds exactly these fields, and nothing else.
  for (const r of lists.cpu.rows.concat(lists.mem.rows)) {
    assert.deepEqual(Object.keys(r).sort(), ['commitMB', 'commitText', 'count', 'cpuPct', 'exe', 'id', 'kind', 'memMB', 'memSharePct', 'memText', 'name', 'note', 'sub', 'verdict']);
  }
  // Programs using next to nothing are left out of the processor list; TM Toolset stays.
  const idle = P.cleanSample({ procs: { rows: [{ n: 'a', cpu: 0.1, ws: 5, cm: 5 }, { n: 'b', cpu: 3, ws: 5, cm: 5 }], own: { c: 6, cpu: 0, ws: 190, cm: 260 }, tot: { c: 8, cpu: 3.1 } } }).procs;
  const l2 = P.panelLists(judged(idle, quiet()), { memTotalBytes: GB8 });
  assert.deepEqual(l2.cpu.rows.map((r) => r.id), ['b.exe', '@own']);
});

test('processor share is averaged over the last ticks; a program that goes away fades out', () => {
  const hist = new Map();
  const tick = (cpu) => P.smooth(hist, [{ key: 'a.exe', cpuPct: cpu }])[0].cpuPct;
  assert.equal(tick(30), 30);
  assert.equal(tick(10), 20);
  assert.equal(tick(20), 20);
  for (let i = 0; i < P.SMOOTH_TICKS; i++) tick(50);
  assert.equal(tick(50), 50, 'only the last ten ticks count');
  for (let i = 0; i < P.SMOOTH_TICKS - 1; i++) P.smooth(hist, []);
  assert.ok(hist.has('a.exe'));
  P.smooth(hist, []);
  assert.equal(hist.has('a.exe'), false, 'forgotten once it has been gone for ten ticks');
});

test('rows for Ask Claude: the ten that asked for most, fixed fields only', () => {
  const many = [];
  for (let i = 0; i < 25; i++) many.push({ n: 'tool' + i, x: 'tool' + i + '.exe', c: 1, cpu: i % 3, ws: 10 + i, cm: 20 + i * 10, top: 20, d: 'Made-up tool ' + i, w: i % 2 ? 'user' : 'other' });
  const procs = P.cleanSample(H.readerSample({ procs: H.readerProcs(many.concat([{ n: 'svchost', x: 'svchost.exe', c: 61, cpu: 1, ws: 430, cm: 900, top: 120, d: 'Host Process for Windows Services', w: 'windows' }])) })).procs;
  const rows = P.askRows(judged(procs, quiet()));
  assert.equal(rows.length, P.ASK_ROWS);
  assert.deepEqual(rows[0], { kind: 'program', exe: 'svchost.exe', description: 'Host Process for Windows Services', count: 61, cpuPct: 1, commitMB: 900, memMB: 430, where: 'Windows', services: ['SysMain', 'wuauserv'] });
  assert.deepEqual(rows.find((r) => r.kind === 'own'), { kind: 'own', exe: null, description: '', count: 6, cpuPct: 1, commitMB: 260, memMB: 190, where: null, services: [] });
  assert.deepEqual(rows.find((r) => r.exe === 'tool24.exe'), { kind: 'program', exe: 'tool24.exe', description: 'Made-up tool 24', count: 1, cpuPct: 0, commitMB: 260, memMB: 34, where: 'somewhere else', services: [] });
  assert.equal(rows.find((r) => r.exe === 'tool23.exe').where, 'a user folder');
  assert.ok(rows.every((r, i) => i === 0 || (rows[i - 1].commitMB >= r.commitMB)), 'most asked for first');
  for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ['commitMB', 'count', 'cpuPct', 'description', 'exe', 'kind', 'memMB', 'services', 'where']);
});

test('privacy: paths, titles, command lines, account names, addresses, labels and ids go in; none come out', () => {
  const raw = H.readerSample({ procs: H.readerProcs([
    { n: 'chrome', x: 'C:\\Users\\Alex Rowan\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', c: 3, cpu: 5, ws: 300, cm: 500, d: 'Google Chrome', w: 'user' },
    { n: 'C:\\Users\\Alex Rowan\\Desktop\\reader', c: 1, cpu: 1, ws: 30, cm: 50, d: 'C:\\Users\\Alex Rowan\\Documents\\tool.exe', w: 'C:\\Users\\Alex Rowan' },
    { n: 'viewer', x: '\\\\DESKTOP-7Q2K\\share\\viewer.exe', c: 1, cpu: 1, ws: 30, cm: 50, d: 'Viewer\u0000 for \u202eAlex', w: 'other' },
    { n: 'odd', c: 1, cpu: 1, ws: 30, cm: 50, d: 'x'.repeat(200), w: 'nowhere' },
  ], { svc: ['wuauserv', 'C:\\Users\\Alex Rowan\\svc', 'Alex Rowan', 'Themes'] }) });
  const c = P.cleanSample(raw);
  const all = JSON.stringify(c);
  for (const s of H.PLANTED) assert.ok(!all.includes(s), 'leaked: ' + s);
  assert.ok(!/4242|"pid"|"title"|"cmd"|"user"|"path"|"ip"|"mac"|"label"|"name":"Intel/.test(all));
  // Top level: only the fields the engine reads.
  assert.deepEqual(Object.keys(c).sort(), ['disks', 'irqPct', 'mem', 'net', 'procs', 'self']);
  assert.deepEqual(c.net, { rxBytesSec: 150000, txBytesSec: 12500 });
  assert.deepEqual(c.disks[0], { n: 0, letters: ['C:'], pct: 4 });
  const rows = c.procs.rows;
  assert.deepEqual(rows.map((r) => r.exe), ['chrome.exe', 'reader.exe', 'viewer.exe', 'odd.exe']);
  assert.equal(rows[1].description, '', 'a description that looks like a path is dropped');
  assert.equal(rows[1].where, null);
  assert.ok(!/[\u0000-\u001f\u202e]/.test(rows[2].description));
  assert.equal(rows[3].description.length, 60, 'first 60 characters');
  assert.equal(rows[3].where, null);
  assert.deepEqual(c.procs.services, ['wuauserv', 'Themes']);
  for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ['commitMB', 'count', 'cpuPct', 'description', 'exe', 'kind', 'memMB', 'topCommitMB', 'where']);
  // And nothing planted reaches the page lists or the Ask rows either.
  const j = judged(c.procs, short(), 58);
  const out = JSON.stringify([P.panelLists(j, { memShort: true, memTotalBytes: GB8 }), P.askRows(j)]);
  for (const s of ['C:\\\\Users', 'AppData', 'DESKTOP-7Q2K', '--user-data-dir', '4242', 'share']) assert.ok(!out.includes(s), 'leaked: ' + s);
});

test('a reader line that is not what was expected is dropped or tidied, never trusted', () => {
  assert.equal(P.cleanSample(null), null);
  assert.equal(P.cleanSample('text'), null);
  assert.equal(P.cleanSample([1, 2]), null);
  const c = P.cleanSample({ net: { rx: -5, tx: 'x' }, disks: [{ n: 'C', a: 50 }, { n: 0, a: 400, l: ['C:', 'zz', 'D:\\', 7] }, 'x'], mem: { cp: 9999, pf: -1, cb: 'x' }, irq: Infinity, self: { cpu: 'x', ws: null }, procs: { rows: 'no', own: { c: 0 }, tot: null, svc: 'x' } });
  assert.equal(c.net, null);
  assert.deepEqual(c.disks, [{ n: 0, letters: ['C:'], pct: 100 }]);
  assert.deepEqual(c.mem, { commitPct: 100, pagefilePct: null, commitBytes: null, commitLimitBytes: null });
  assert.equal(c.irqPct, null);
  assert.equal(c.self, null);
  assert.deepEqual(c.procs, { rows: [], own: null, total: { count: 0, cpuPct: 0 }, services: [] });
  // A list of one can arrive as the thing itself.
  assert.equal(P.cleanSample({ disks: { n: 2, a: 7, l: 'E:' } }).disks[0].letters[0], 'E:');
  // Too many rows are cut off.
  const many = { procs: { rows: Array.from({ length: 500 }, (_, i) => ({ n: 'p' + i })) } };
  assert.equal(P.cleanSample(many).procs.rows.length, 60);
});

test('the one-off hardware read: cores, memory fitted, SSD or hard disk; nothing shown when Windows does not say', () => {
  assert.deepEqual(P.cleanHardware({ cores: 4, threads: 8, fitted: 8589934592, disks: [{ n: 0, k: 'ssd' }, { n: 1, k: 'hdd' }, { n: 2, k: '' }, { n: 3, k: 'tape', model: 'ROWAN-DATA' }], serial: 'ABC123', pc: 'DESKTOP-7Q2K' }),
    { cores: 4, threads: 8, fittedBytes: 8589934592, disks: [{ n: 0, kind: 'SSD' }, { n: 1, kind: 'hard disk' }, { n: 2, kind: null }, { n: 3, kind: null }], signInSec: null });
  assert.deepEqual(P.cleanHardware({ cores: 0, threads: -2, fitted: 'x' }), { cores: null, threads: null, fittedBytes: null, disks: [], signInSec: null });
  // How long ago someone signed in: a whole number of seconds, or nothing.
  assert.equal(P.cleanHardware({ signin: 95.4 }).signInSec, 95);
  assert.equal(P.cleanHardware({ signin: 0 }).signInSec, 0);
  for (const odd of [-5, '95', null, NaN, {}]) assert.equal(P.cleanHardware({ signin: odd }).signInSec, null);
  assert.equal(P.cleanHardware(null), null);
});
