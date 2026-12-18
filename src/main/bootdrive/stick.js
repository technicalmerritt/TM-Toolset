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
// Electron's own fs treats app.asar as a folder and cannot copy or size it. Copying
// and sizing the app use the unpatched fs, where it is one ordinary file.
let rawFs = fs;
try { rawFs = require('original-fs'); } catch { /* plain Node (tests): fs is already unpatched */ }
const rawFsp = rawFs.promises;

const VENTOY = {
  version: '1.1.19',
  zip: 'ventoy-1.1.19-windows.zip',
  url: 'https://github.com/ventoy/Ventoy/releases/download/v1.1.19/ventoy-1.1.19-windows.zip',
  sha256: '08c5b2ffabcb81da89eb24fc3607842cb58ada3ee67579f16682208aef685b00',
};

const MIN_STICK_BYTES = 7.5e9;                 // sold as "8 GB"
const MARKER = 'tm-bootdrive.json';            // in <stick>:\ventoy, written by TM Toolset
const SEARCH_ROOT = '/TM-Boot';                // where Ventoy looks: the Windows and Tools folders inside it
// Storage drivers' automatic loading: Ventoy unpacks the archive to X:\ when a Windows
// installer under /TM-Boot/Windows starts, and offers the template. Ventoy passes the
// archive path to 7za unquoted, so neither name may contain a space.
const DRIVERS_ZIP = '/ventoy/TM-storage-drivers.zip';
const DRIVERS_XML = '/ventoy/script/TM-storage-drivers.xml';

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
  const named = vols.find((v) => v.label);
  const base = {
    label: named ? String(named.label).slice(0, 40) : '',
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

// Where files can be added to a stick WITHOUT erasing it (TM Toolset itself, and the
// saved settings). Same "never offered" rules as erasing, apart from the size limit.
function fileTarget(disk, appDisk, reserved) {
  const vols = disk.volumes || [];
  const no = (why) => ({ ok: false, why });
  if (disk.isSystem) return no('Windows starts from this drive.');
  if (disk.partsError) return no("Windows could not read this stick's layout. Unplug it and plug it back in.");
  if (appDisk != null && disk.number === appDisk) return no('TM Toolset is running from this stick. It updates itself from the Settings tab.');
  const held = vols.map((v) => reserved && reserved[v.letter]).find(Boolean);
  if (held) return no(held + ' is on this drive.');
  if (!disk.removable) return no('External hard drives and SSDs are left alone.');
  if (disk.offline) return no('Windows has this drive offline.');
  if (disk.readOnly) return no('The stick is write-protected.');
  const usable = (v) => !!v && /^(NTFS|exFAT|FAT32|FAT)$/i.test(v.fileSystem || '') && v.freeBytes != null;
  const v = disk.ventoy ? firstVolume(disk) : vols.find(usable);
  if (!usable(v)) return no("Windows can't open this stick. It may be locked, blank, or not in a Windows format.");
  return { ok: true, letter: v.letter, freeBytes: v.freeBytes, fileSystem: v.fileSystem };
}

const TOOLSET_DIR = 'TM-Toolset';
const COPYING = '.tm-copying';   // in <stick>:\TM-Toolset while the app is being copied

// The copy of TM Toolset on a stick, if there is one: { present, version, partial }.
// The version comes from the app's own package.json, so a stick that has updated
// itself since it was made is still read correctly.
async function readToolset(letter) {
  const dir = path.join(letter + ':\\', TOOLSET_DIR);
  // A link in place of the folder is never followed.
  const top = await rawFsp.lstat(dir).catch(() => null);
  if (!top || top.isSymbolicLink() || !top.isDirectory()) return { present: false, version: null, partial: false, link: !!(top && top.isSymbolicLink()) };
  const partial = await fsp.stat(path.join(dir, COPYING)).then(() => true, () => false);
  let version = null;
  for (const p of [['resources', 'app', 'package.json'], ['resources', 'app.asar', 'package.json']]) {
    try {
      const st = await fsp.stat(path.join(dir, ...p));
      if (!st.isFile() || st.size > 100000) continue;
      const raw = await fsp.readFile(path.join(dir, ...p), 'utf8');
      const j = JSON.parse(raw);
      if (j && typeof j.version === 'string' && /^\d+(\.\d+){1,3}$/.test(j.version)) { version = j.version; break; }
    } catch { /* not there, or not readable */ }
  }
  const exe = (await rawFsp.readdir(dir).catch(() => [])).some((n) => /\.exe$/i.test(n));
  return { present: !!version && exe, version: version && exe ? version : null, partial, link: false };
}

// Ventoy's menu shows plain ASCII reliably; anything else is dropped from a name.
const ascii = (s) => String(s || '').replace(/[^\x20-\x7E]/g, '').replace(/["\\]/g, '').trim();

// TM Rescue on a Ventoy stick: <stick>\TM-Boot\Rescue\00-TM-Rescue-<yyyy-mm>-<variant>.iso.
// Ventoy's list sorts by file name only, and image_list would hide every ISO not in
// it, so the "00-" prefix is what puts TM Rescue first while every other ISO stays
// visible. menu_alias gives it its friendly name.
const RESCUE_DIR = 'Rescue';
const RESCUE_STICK_RE = /^00-TM-Rescue-\d{4}-\d{2}[b-z]?-(2023|2011)\.iso$/;
const rescueStickName = (libFile) => '00-' + String(libFile || '');
// The boot menu name: "TM Rescue 2026-12 - <brand> (2023)". The month tells two builds
// on one stick apart.
function rescueAlias(file, brand) {
  const m = /^00-TM-Rescue-(\d{4}-\d{2}[b-z]?)-(2023|2011)\.iso$/.exec(String(file || ''));
  if (!m) return '';
  const b = ascii(brand).slice(0, 40);
  return 'TM Rescue ' + m[1] + (b ? ' - ' + b : '') + ' (' + m[2] + ')';
}
// The older TM Rescue ISOs a Make takes off a stick when it puts a newer one on:
// only names of our pattern that TM Toolset recorded putting there (records is the
// stick manifest's "rescue"), never the one being kept.
function rescueStale(names, records, keep) {
  const r = records && typeof records === 'object' && !Array.isArray(records) ? records : {};
  return (names || []).filter((n) => n !== keep && RESCUE_STICK_RE.test(n) && Object.prototype.hasOwnProperty.call(r, n));
}

// The stick's \ventoy\ventoy.json. `files` is [{ file, alias, dir }] for the ISOs on it;
// dir is 'Windows' (the default), 'Tools' or 'Rescue'. o.rescue: the TM Rescue file on
// the stick to start by default; without it the file is exactly as before.
function ventoyJson(files, opts) {
  const o = opts || {};
  const doc = {
    control: [
      { VTOY_DEFAULT_SEARCH_ROOT: SEARCH_ROOT },
      { VTOY_WIN11_BYPASS_NRO: o.localAccount ? '1' : '0' },
      { VTOY_WIN11_BYPASS_CHECK: o.skipChecks ? '1' : '0' },
    ],
  };
  const dirOf = (f) => (f.dir === 'Tools' ? 'Tools' : f.dir === RESCUE_DIR ? RESCUE_DIR : 'Windows');
  // TM Rescue is the default after 10 seconds, and Ventoy's second menu ("Boot in
  // normal mode") goes on by itself after 5, so a PC starts TM Rescue untouched.
  const rescue = o.rescue ? (files || []).find((f) => f && f.dir === RESCUE_DIR && f.file === o.rescue && RESCUE_STICK_RE.test(f.file)) : null;
  if (rescue) {
    doc.control.push({ VTOY_DEFAULT_IMAGE: SEARCH_ROOT + '/' + RESCUE_DIR + '/' + rescue.file }, { VTOY_MENU_TIMEOUT: '10' }, { VTOY_DEFAULT_MENU_MODE: '0' }, { VTOY_SECONDARY_TIMEOUT: '5' });
  }
  const named = (files || []).filter((f) => f && f.file && ascii(f.alias));
  const alias = named.filter((f) => f.dir === RESCUE_DIR).concat(named.filter((f) => f.dir !== RESCUE_DIR))
    .map((f) => ({ image: SEARCH_ROOT + '/' + dirOf(f) + '/' + f.file, alias: ascii(f.alias) }));
  if (alias.length) doc.menu_alias = alias;
  // o.drivers: only when the marker says autoLoad and both files are on the stick
  // (driversFilesPresent). No autosel or timeout, so Ventoy asks every time and waits.
  if (o.drivers) {
    doc.injection = [{ parent: SEARCH_ROOT + '/Windows', archive: DRIVERS_ZIP }];
    doc.auto_install = [{ parent: SEARCH_ROOT + '/Windows', template: [DRIVERS_XML] }];
  }
  // o.theme: the branded menu's keys from ventoy-theme.js (theme, menu_class, menu_tip),
  // only once its files are on the stick. Without it the file is exactly as before.
  if (o.theme && typeof o.theme === 'object') {
    for (const k of ['theme', 'menu_class', 'menu_tip']) if (o.theme[k] && typeof o.theme[k] === 'object') doc[k] = o.theme[k];
  }
  return JSON.stringify(doc, null, 2) + '\n';
}

// True when the automatic-loading archive and template are both on the stick as plain
// files (never a link). `root` is the stick's root, e.g. 'E:\\'.
async function driversFilesPresent(root) {
  for (const rel of [DRIVERS_ZIP, DRIVERS_XML]) {
    const st = await rawFsp.lstat(path.join(root, ...rel.split('/').filter(Boolean))).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) return false;
  }
  return true;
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
  try { entries = await rawFsp.readdir(dir, { withFileTypes: true }); } catch { return { bytes: 0, files: 0 }; }
  for (const e of entries) {
    const r = rel ? rel + '\\' + e.name : e.name;
    if (e.isSymbolicLink()) continue;
    if (skip && skip(r, e.isDirectory())) continue;
    if (e.isDirectory()) { const t = await treeSize(path.join(dir, e.name), skip, r); total += t.bytes; files += t.files; }
    else if (e.isFile()) { try { total += (await rawFsp.stat(path.join(dir, e.name))).size; files++; } catch { /* gone */ } }
  }
  return { bytes: total, files };
}

// Refuse to write through a link (symlink or junction) that is already at the
// destination: on a stick it could point at a folder on the PC or the network.
async function plainOrMissing(p, wantDir) {
  const st = await rawFsp.lstat(p).catch((e) => { if (e && e.code === 'ENOENT') return null; throw e; });
  if (!st) return;
  if (st.isSymbolicLink() || (wantDir ? !st.isDirectory() : !st.isFile())) {
    const err = new Error('There is a link or an unexpected item on the stick where a ' + (wantDir ? 'folder' : 'file') + ' should be: ' + p);
    err.code = 'ELINK';
    throw err;
  }
}

// Copy a folder. Links are not followed, at the source or (with o.noLinks) at the
// destination. `state.cancelled` stops it between files.
async function copyTree(src, dest, opts, rel) {
  const o = opts || {};
  if (o.noLinks) await plainOrMissing(dest, true);
  await rawFsp.mkdir(dest, { recursive: true });
  const entries = await rawFsp.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    if (o.state && o.state.cancelled) throw new Error('Cancelled.');
    const r = rel ? rel + '\\' + e.name : e.name;
    if (e.isSymbolicLink()) continue;
    if (o.skip && o.skip(r, e.isDirectory())) continue;
    const s = path.join(src, e.name); const d = path.join(dest, e.name);
    if (e.isDirectory()) await copyTree(s, d, o, r);
    else if (e.isFile()) {
      if (o.noLinks) await plainOrMissing(d, false);
      await rawFsp.copyFile(s, d);
      let n = 0; try { n = (await rawFsp.stat(s)).size; } catch { /* ignore */ }
      // o.verify: the copy must be the same size as the original.
      if (o.verify && (await rawFsp.stat(d)).size !== n) { const err = new Error('A copied file is not the same size as the original: ' + r); err.code = 'EVERIFY'; throw err; }
      if (o.onFile) o.onFile(n, r);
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

module.exports = { RESCUE_DIR, RESCUE_STICK_RE, rescueStickName, rescueAlias, rescueStale, plainOrMissing, TOOLSET_DIR, COPYING, fileTarget, readToolset, VENTOY, MARKER, SEARCH_ROOT, DRIVERS_ZIP, DRIVERS_XML, driversFilesPresent, MIN_STICK_BYTES, cmpVer, stickKey, firstVolume, erasePhrase, classify, ventoyJson, readMarker, treeSize, copyTree, ventoyRoot, runVentoy };
