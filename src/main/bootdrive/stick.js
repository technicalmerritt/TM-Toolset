'use strict';
// Boot drive, stage 2: making a USB stick bootable with Ventoy and putting the
// Windows installers on it. Pure Node helpers; main.js holds the IPC handlers.
//
// Ventoy is not shipped with TM Toolset. One pinned version is downloaded from the
// project's own GitHub release the first time a stick is made, and is only used when
// its SHA-256 matches the value below (fail closed). Moving to a newer Ventoy is a
// TM Toolset update, never automatic: Ventoy releases are sometimes withdrawn.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const VENTOY = {
  version: '1.1.19',
  zip: 'ventoy-1.1.19-windows.zip',
  url: 'https://github.com/ventoy/Ventoy/releases/download/v1.1.19/ventoy-1.1.19-windows.zip',
  sha256: '08c5b2ffabcb81da89eb24fc3607842cb58ada3ee67579f16682208aef685b00',
};

const MIN_STICK_BYTES = 7.5e9;                 // sold as "8 GB"
const MARKER = 'tm-bootdrive.json';            // in <stick>:\ventoy, written by TM Toolset
const SEARCH_ROOT = '/TM-Boot/Windows';        // where Ventoy looks for installers

// -1, 0 or 1. Anything that isn't dotted numbers compares as 0.0.0.
function cmpVer(a, b) {
  const p = (v) => String(v || '').split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

// What the renderer is given instead of the device path (which holds the serial number).
const stickKey = (id) => crypto.createHash('sha256').update(String(id || '')).digest('hex').slice(0, 16);

// The volume on the first partition, where Ventoy keeps the files.
const firstVolume = (disk) => (disk.volumes || []).find((v) => v.first) || null;

// What to type before a stick is erased.
function erasePhrase(disk) {
  const v = (disk.volumes || [])[0];
  return v ? 'ERASE ' + v.letter : 'ERASE DISK ' + disk.number;
}

// Decide what may be done with one USB drive from sticks.ps1.
//   appDisk:  the disk number TM Toolset is running from (never offered)
//   marker:   the parsed <stick>:\ventoy\tm-bootdrive.json, or null
//   reserved: { LETTER: 'what TM Toolset keeps there' } for drives it is using
function classify(disk, appDisk, marker, reserved) {
  const vols = disk.volumes || [];
  // What is on it is only "known" when every partition could be opened and counted. A
  // locked (BitLocker) stick, or one in a format Windows can't read, must never be
  // described as empty.
  const known = !disk.partsError && vols.length > 0 && (disk.partitions || 0) === vols.length && vols.every((v) => Number.isInteger(v.items) && v.freeBytes != null && v.fileSystem);
  const used = known ? vols.reduce((n, v) => n + Math.max(0, v.sizeBytes - v.freeBytes), 0) : null;
  const items = known ? vols.reduce((n, v) => n + v.items, 0) : null;
  // Changes when anything the technician was shown about the stick changes.
  const seen = crypto.createHash('sha256').update(JSON.stringify([disk.id, disk.number, disk.sizeBytes, disk.partitions || 0, !!disk.ventoy, known, items,
    used == null ? null : Math.floor(used / (64 * 1048576)), vols.map((v) => [v.letter, v.label || '', v.fileSystem || ''])])).digest('hex').slice(0, 16);
  const base = {
    key: stickKey(disk.id), seen, number: disk.number, model: disk.model || 'USB drive', sizeBytes: disk.sizeBytes,
    letters: vols.map((v) => v.letter), known, usedBytes: used, items, ventoy: !!disk.ventoy,
    ventoyVersion: disk.ventoy && marker && typeof marker.ventoy === 'string' ? marker.ventoy : null,
    ours: !!(disk.ventoy && marker), offered: false, action: null, why: '',
  };
  const no = (why) => Object.assign(base, { why });
  if (disk.isSystem) return no('Not offered: Windows starts from this drive.');
  if (disk.partsError) return no("Not offered: Windows could not read this stick's layout. Unplug it, plug it back in and press Look again.");
  if (appDisk != null && disk.number === appDisk) return no('Not offered: TM Toolset is running from this stick.');
  const held = vols.map((v) => reserved && reserved[v.letter]).find(Boolean);
  if (held) return no('Not offered: ' + held + ' is on this drive.');
  if (!disk.removable) return no("Not offered: external hard drives and SSDs are left out so a backup drive can't be wiped by mistake.");
  if (disk.offline) return no('Not offered: Windows has this drive offline.');
  if (disk.readOnly) return no('Not offered: the stick is write-protected.');
  if (!(disk.sizeBytes >= MIN_STICK_BYTES)) return no('Not offered: too small. A boot stick needs 8 GB or more.');
  if (disk.ventoy) {
    const v = firstVolume(disk);
    if (!v) return no('Not offered yet: Windows has not given this stick a drive letter. Unplug it, plug it back in and press Look again.');
    return Object.assign(base, { offered: true, action: 'update', letter: v.letter, freeBytes: v.freeBytes, fileSystem: v.fileSystem || '' });
  }
  return Object.assign(base, { offered: true, action: 'erase', phrase: erasePhrase(disk) });
}

// Ventoy's menu shows plain ASCII reliably; anything else is dropped from a name.
const ascii = (s) => String(s || '').replace(/[^\x20-\x7E]/g, '').replace(/["\\]/g, '').trim();

// The stick's \ventoy\ventoy.json. `files` is [{ file, alias }] for the installers on it.
function ventoyJson(files, opts) {
  const o = opts || {};
  const doc = {
    control: [
      { VTOY_DEFAULT_SEARCH_ROOT: SEARCH_ROOT },
      { VTOY_WIN11_BYPASS_NRO: o.localAccount ? '1' : '0' },
      { VTOY_WIN11_BYPASS_CHECK: o.skipChecks ? '1' : '0' },
    ],
  };
  const alias = (files || []).filter((f) => f && f.file && ascii(f.alias)).map((f) => ({ image: SEARCH_ROOT + '/' + f.file, alias: ascii(f.alias) }));
  if (alias.length) doc.menu_alias = alias;
  return JSON.stringify(doc, null, 2) + '\n';
}

async function readMarker(letter) {
  try {
    const m = JSON.parse(await fsp.readFile(path.join(letter + ':\\', 'ventoy', MARKER), 'utf8'));
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch { return null; }
}

// Total size of a folder. `skip(relPath, isDir)` leaves things out.
async function treeSize(dir, skip, rel) {
  let total = 0; let files = 0;
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return { bytes: 0, files: 0 }; }
  for (const e of entries) {
    const r = rel ? rel + '\\' + e.name : e.name;
    if (e.isSymbolicLink()) continue;
    if (skip && skip(r, e.isDirectory())) continue;
    if (e.isDirectory()) { const t = await treeSize(path.join(dir, e.name), skip, r); total += t.bytes; files += t.files; }
    else if (e.isFile()) { try { total += (await fsp.stat(path.join(dir, e.name))).size; files++; } catch { /* gone */ } }
  }
  return { bytes: total, files };
}

// Copy a folder. Links are not followed. `state.cancelled` stops it between files.
async function copyTree(src, dest, opts, rel) {
  const o = opts || {};
  await fsp.mkdir(dest, { recursive: true });
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    if (o.state && o.state.cancelled) throw new Error('Cancelled.');
    const r = rel ? rel + '\\' + e.name : e.name;
    if (e.isSymbolicLink()) continue;
    if (o.skip && o.skip(r, e.isDirectory())) continue;
    const s = path.join(src, e.name); const d = path.join(dest, e.name);
    if (e.isDirectory()) await copyTree(s, d, o, r);
    else if (e.isFile()) {
      await fsp.copyFile(s, d);
      if (o.onFile) { let n = 0; try { n = (await fsp.stat(s)).size; } catch { /* ignore */ } o.onFile(n, r); }
    }
  }
}

// The folder inside the extracted zip that holds Ventoy2Disk.exe.
async function ventoyRoot(dir) {
  const has = (d) => fs.existsSync(path.join(d, 'Ventoy2Disk.exe')) && fs.existsSync(path.join(d, 'ventoy', 'version'));
  if (has(dir)) return dir;
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isDirectory() && has(path.join(dir, e.name))) return path.join(dir, e.name);
  return null;
}

// Run Ventoy's own installer on one disk. mode 'install' ERASES THE WHOLE DISK;
// 'update' keeps the files. Ventoy refuses to install to a disk that is not on the
// USB bus, and that check is never switched off here (/NoUSBCheck is never passed).
// Ventoy writes its result to cli_done.txt in its own folder: "0" is success.
function runVentoy(root, mode, number, onPercent, timeoutMs) {
  return new Promise((resolve) => {
    if (!Number.isInteger(number) || number < 1 || (mode !== 'install' && mode !== 'update')) { resolve({ ok: false, log: 'bad arguments' }); return; }
    const f = (n) => path.join(root, n);
    for (const n of ['cli_done.txt', 'cli_percent.txt', 'cli_log.txt']) { try { fs.rmSync(f(n), { force: true }); } catch { /* ignore */ } }
    const tail = () => { try { return fs.readFileSync(f('cli_log.txt'), 'utf8').trim().split(/\r?\n/).slice(-6).join(' | ').slice(-600); } catch { return ''; } };
    let child; let timer = null; let poll = null; let settled = false;
    const finish = (r) => { if (settled) return; settled = true; clearTimeout(timer); clearInterval(poll); resolve(r); };
    try {
      child = spawn(f('Ventoy2Disk.exe'), ['VTOYCLI', mode === 'install' ? '/I' : '/U', '/PhyDrive:' + number], { cwd: root, windowsHide: true, stdio: 'ignore' });
    } catch (e) { finish({ ok: false, start: false, log: String((e && e.message) || e) }); return; }
    child.on('error', (e) => finish({ ok: false, start: false, log: String((e && e.code) || (e && e.message) || e) }));
    child.on('exit', () => {
      let done = '';
      try { done = fs.readFileSync(f('cli_done.txt'), 'utf8').trim(); } catch { /* no result file */ }
      finish({ ok: done === '0', start: true, log: tail() });
    });
    poll = setInterval(() => {
      try { const n = parseInt(fs.readFileSync(f('cli_percent.txt'), 'utf8'), 10); if (onPercent && n >= 0 && n <= 100) onPercent(n); } catch { /* not written yet */ }
    }, 500);
    timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish({ ok: false, start: true, timedOut: true, log: tail() }); }, timeoutMs || 900000);
  });
}

module.exports = { VENTOY, MARKER, SEARCH_ROOT, MIN_STICK_BYTES, cmpVer, stickKey, firstVolume, erasePhrase, classify, ventoyJson, readMarker, treeSize, copyTree, ventoyRoot, runVentoy };
