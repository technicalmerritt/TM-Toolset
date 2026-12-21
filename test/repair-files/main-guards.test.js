'use strict';

// Repair Windows files (Stage 3): main.js and preload.js, read as text (main.js
// needs Electron, so it is not loaded). Other screens refuse while a file repair
// runs, closing the app asks in its own words, and every preload channel has
// exactly one ipcMain.handle. TEST CODE, never shipped.
//
// Run: node --test test/repair-files/main-guards.test.js
// NOTHING HERE HAS RUN ON WINDOWS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const MAIN = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
const PRE = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.js'), 'utf8');
const IPC = fs.readFileSync(path.join(ROOT, 'src', 'main', 'bootrepair', 'bootrepair-ipc.js'), 'utf8');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
// The body of one ipcMain.handle in main.js, up to the next handler.
function handlerBody(ch) {
  const at = MAIN.indexOf("ipcMain.handle('" + ch + "'");
  assert.ok(at >= 0, ch + ' is in main.js');
  const next = MAIN.indexOf('ipcMain.handle(', at + 10);
  return MAIN.slice(at, next < 0 ? undefined : next);
}

test('preload: repairFiles sends the check id only', () => {
  assert.match(PRE, /repairFiles: \(checkId\) => ipcRenderer\.invoke\('bootRepair:repairFiles', \{ checkId: String\(checkId \|\| ''\) \}\),/);
  const line = PRE.split('\n').find((l) => l.includes("'bootRepair:repairFiles'"));
  assert.doesNotMatch(line, /iso|path|disk|letter|confirm/i);
});

test('every preload channel has exactly one ipcMain.handle, app-wide', () => {
  const pre = [...new Set([...PRE.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]))];
  const handles = [];
  for (const f of walk(path.join(ROOT, 'src', 'main'))) {
    handles.push(...[...fs.readFileSync(f, 'utf8').matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1]));
  }
  const missing = pre.filter((c) => !handles.includes(c));
  const dup = handles.filter((c, i) => handles.indexOf(c) !== i);
  assert.deepEqual(missing, [], 'preload channels with no handler');
  assert.deepEqual([...new Set(dup)], [], 'channels handled twice');
  const br = [...IPC.matchAll(/ipcMain\.handle\('(bootRepair:[A-Za-z]+)'/g)].map((m) => m[1]).sort();
  const brPre = pre.filter((c) => c.startsWith('bootRepair:')).sort();
  assert.deepEqual(brPre, br);
  assert.ok(br.includes('bootRepair:repairFiles'));
  assert.equal(br.length, 10, 'scan, plan, run, formatEsp, check, repairFiles, cancel, openBackup, placeConsole, loadDrivers');
});

test('the progress event keeps the existing on/removeListener pattern', () => {
  assert.match(PRE, /'bootRepair:progress'/);
  assert.doesNotMatch(PRE, /ipcRenderer\.send\(/);
});

test('other screens refuse while a file repair runs, in its own words', () => {
  assert.match(MAIN, /const FILE_REPAIR_RUNNING_MSG = 'A Windows file repair is running on the Boot repair screen\. It can take an hour\. Wait for it to finish, then try again\.';/);
  assert.match(MAIN, /kind === 'files' \? FILE_REPAIR_RUNNING_MSG/);
  for (const ch of ['bootdrive:add', 'bootdrive:remove', 'repairs:run']) {
    const body = handlerBody(ch);
    const g = body.indexOf('bootRepairRefusal()');
    assert.ok(g > 0, ch + ' asks bootRepairRefusal');
    assert.match(body.slice(g - 40, g + 80), /const brBusy = bootRepairRefusal\(\); if \(brBusy\) return brBusy;/, ch);
  }
  // the library is held still before anything else in bootdrive:add
  const add = handlerBody('bootdrive:add');
  assert.ok(add.indexOf('bootRepairRefusal()') < add.indexOf('if (bootJob)'));
  const rem = handlerBody('bootdrive:remove');
  assert.ok(rem.indexOf('bootRepairRefusal()') < rem.indexOf('bootContext('));
});

test('closing the app during a file repair asks in its own words, same buttons', () => {
  assert.match(MAIN, /filesRunning = !!isBootRepairBusy\(\) && bootRepairBusyKind\(\) === 'files'/);
  assert.match(MAIN, /'A Windows file repair is still running\. Close anyway\?'/);
  assert.match(MAIN, /Closing TM Toolset does not stop it\./);
  assert.match(MAIN, /buttons: \['Keep TM Toolset open', 'Close anyway'\], defaultId: 0, cancelId: 0/);
});

test('main gives Boot repair the library lookup, the ISO release and keep-awake', () => {
  assert.match(MAIN, /libraryEntries: async \(\) => \{/);
  assert.match(MAIN, /dismountIso: \(p\) => bootDismount\(p\)/);
  assert.match(MAIN, /powerSaveBlocker\.start\('prevent-app-suspension'\)/);
  assert.match(MAIN, /powerSaveBlocker\.stop\(id\)/);
  assert.match(MAIN, /const \{ app, BrowserWindow, ipcMain, dialog, shell, nativeImage, powerSaveBlocker \} = require\('electron'\);/);
});

test('security invariants still hold', () => {
  assert.match(MAIN, /contextIsolation: true/);
  assert.match(MAIN, /nodeIntegration: false/);
  assert.match(MAIN, /sandbox: true/);
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:/);
});

test('bootrepair-ipc never logs an error message or the ISO path', () => {
  const files = IPC.slice(IPC.indexOf("ipcMain.handle('bootRepair:repairFiles'"), IPC.indexOf("ipcMain.handle('bootRepair:cancel'"));
  assert.doesNotMatch(files, /log\([^)]*(err\.message|x\.message|av\.iso\.path|job\.iso\b|[^-\w]args\b)/);
  assert.match(files, /rules\.logDetail\(/);
});
