'use strict';
// TM Rescue: the TOOL SLOTS catalogue.
//
// TM Toolset never downloads, ships or unpacks these tools. The technician puts
// their own licensed copies in TM-Tools on the TM stick, one folder per tool.
// This file says, for each slot, what to look for there, checks whether it is
// present, and starts it.
//
// Rules:
//   - The renderer only ever sends a slot id. Paths, arguments and folders all
//     come from this catalogue; nothing from the renderer reaches spawn().
//   - Only an .exe found at one of the slot's own relative paths under
//     TM-Tools is started: no shell, no arguments, working folder = the exe's
//     own folder.
//   - The lookup is case-insensitive (the stick is FAT32 or exFAT on Windows),
//     walks the path one folder at a time and refuses links and junctions at
//     every step, so a link on the stick can never point the launch somewhere
//     else.
//   - The maker's URL is only for the "Get it from the maker" link, opened in
//     the browser through main's openUrl. It is never fetched here.
//   - Logs get the slot id only, never a path.
//   - TM Rescue is 64-bit WinPE with no WoW64, so a 32-bit (or ARM) exe can
//     never start there. When main passes `machines`, each candidate's PE header
//     is read and only an exe built for this machine counts as found.
//   - launch() waits for Windows to say the process started (the child's
//     'spawn' event) before it reports success, and a start that fails never
//     counts as a close. Whether a close means the job is done is main's call
//     (rescue-ipc closeVerdict): it gets the exit code and how long it ran.

const fsp = require('node:fs/promises');
const path = require('node:path');

const TOOLS_DIR = 'TM-Tools';
const MARKER = '.tm-rescue';

// folders: the tool's folder under TM-Tools (first is the one the builder makes).
// exes: the program, relative to that folder. Backslash-separated, no '..'.
// activate: only for tools whose licence or activation belongs to one stick and
//   does not travel with the files (Menu sticks lists these on its Done screen).
//   n is the order shown, short the name used in sentences, how what to do.
const SLOTS = Object.freeze([
  { id: 'rstudio', slot: 'Data recovery', product: 'R-Studio Technician', url: 'https://www.r-tt.com/RStudio.shtml',
    folders: ['R-Studio', 'RStudio'], exes: ['RStudio64.exe', 'RStudio.exe', 'r-studio.exe'],
    activate: { n: 1, short: 'R-Studio', how: 'Start it from the stick: Help > Create Activation USB.' } },
  { id: 'killdisk', slot: 'Secure erase', product: 'Active KillDisk', url: 'https://www.killdisk.com/',
    folders: ['KillDisk', 'Active KillDisk'], exes: ['KillDisk.exe', 'KillDisk64.exe', 'ActiveKillDisk.exe'],
    activate: { n: 3, short: 'KillDisk', how: 'In its settings: your licence, logo and save folder.' } },
  { id: 'hdsentinel', slot: 'Drive health', product: 'HD Sentinel Pro Portable', url: 'https://www.hdsentinel.com/',
    folders: ['HDSentinel', 'Hard Disk Sentinel'], exes: ['HDSentinel.exe'],
    activate: { n: 2, short: 'HD Sentinel', how: 'Help > Enter registration key. Each stick uses one licence.' } },
  { id: 'multidrive', slot: 'Drive imaging', product: 'Atola MultiDrive', url: 'https://hddguru.com/software/MultiDrive/',
    folders: ['MultiDrive', 'Atola MultiDrive'], exes: ['MultiDrive.exe'] },
  { id: 'occt', slot: 'Stress test', product: 'OCCT', url: 'https://www.ocbase.com/',
    folders: ['OCCT'], exes: ['OCCT.exe'] },
  { id: 'hwinfo', slot: 'Hardware info', product: 'HWiNFO64', url: 'https://www.hwinfo.com/download/',
    folders: ['HWiNFO', 'HWiNFO64'], exes: ['HWiNFO64.exe'] },
  // startOnly: the exe is a launcher that hands over to the real scanner and
  // exits at once, so its exit says nothing about the job.
  { id: 'emsisoft', slot: 'Virus scan', product: 'Emsisoft Emergency Kit', url: 'https://www.emsisoft.com/en/help/1684/emsisoft-emergency-kit/',
    folders: ['Emsisoft', 'EmsisoftEmergencyKit', 'EEK'], exes: ['Start Emergency Kit Scanner.exe', 'bin64\\a2emergencykit.exe', 'bin64\\a2start.exe'], startOnly: true },
  { id: 'easeus', slot: 'Partitions', product: 'EaseUS Partition Master', url: 'https://www.easeus.com/partition-manager/',
    folders: ['EaseUS', 'EaseUS Partition Master'], exes: ['bin\\EPMUI.exe', 'EPMUI.exe', 'PartitionMaster.exe'] },
  { id: 'ntpwedit', slot: 'Passwords', product: 'NTPWEdit', url: 'https://www.cdslow.org.ru/en/ntpwedit/',
    folders: ['NTPWEdit'], exes: ['ntpwedit64.exe', 'ntpwedit.exe'] },
  { id: '7zip', slot: 'Zip files', product: '7-Zip', url: 'https://www.7-zip.org/',
    folders: ['7-Zip', '7zip'], exes: ['7zFM.exe'] },
  { id: 'autoruns', slot: 'Start-up items', product: 'Autoruns', url: 'https://learn.microsoft.com/sysinternals/downloads/autoruns',
    folders: ['Autoruns', 'Sysinternals'], exes: ['Autoruns64.exe', 'Autoruns.exe'] },
  { id: 'crystaldiskinfo', slot: 'Drive check', product: 'CrystalDiskInfo', url: 'https://crystalmark.info/en/software/crystaldiskinfo/',
    folders: ['CrystalDiskInfo'], exes: ['DiskInfo64.exe', 'DiskInfo32.exe', 'DiskInfoA64.exe'] },
].map((s) => Object.freeze(Object.assign({}, s, { folders: Object.freeze(s.folders.slice()), exes: Object.freeze(s.exes.slice()), activate: s.activate ? Object.freeze(Object.assign({}, s.activate)) : null }))));

// The slots activated per stick, in the order the Done screen lists them.
const PER_STICK = Object.freeze(SLOTS.filter((s) => s.activate).sort((a, b) => a.activate.n - b.activate.n));

const BY_ID = new Map(SLOTS.map((s) => [s.id, s]));

// A slot id from the renderer: one of the catalogue's own, nothing else.
function slotOf(id) {
  return typeof id === 'string' && BY_ID.has(id) ? BY_ID.get(id) : null;
}

// One relative path from the catalogue as its parts. Refuses anything odd, so a
// mistake in the catalogue can never walk out of TM-Tools.
function partsOf(rel) {
  const parts = String(rel || '').split('\\');
  if (!parts.length || parts.some((p) => !p || p === '.' || p === '..' || /[\/:*?"<>|\u0000-\u001f]/.test(p))) return null;
  return parts;
}

// Every relative path (folder\exe) a slot may be found at, in the order tried.
function candidates(slot) {
  const out = [];
  for (const f of slot.folders) for (const e of slot.exes) {
    const p = partsOf(f + '\\' + e);
    if (p) out.push(p);
  }
  return out;
}

// The entry in `dir` whose name matches `name` ignoring case, or null. An exact
// match wins over a case-insensitive one.
async function entryCi(dir, name, fs) {
  let names;
  try { names = await fs.readdir(dir); } catch { return null; }
  if (names.includes(name)) return name;
  const want = name.toLowerCase();
  return names.find((n) => n.toLowerCase() === want) || null;
}

// Walk `parts` under `root`, one level at a time, refusing links at every level.
// Returns the absolute path of a plain file, or null.
async function walk(root, parts, fs, join) {
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const hit = await entryCi(cur, parts[i], fs);
    if (!hit) return null;
    cur = join(cur, hit);
    let st;
    try { st = await fs.lstat(cur); } catch { return null; }
    if (st.isSymbolicLink()) return null;
    const last = i === parts.length - 1;
    if (last ? !st.isFile() : !st.isDirectory()) return null;
  }
  return /\.exe$/i.test(cur) ? cur : null;
}

// The TM-Tools folder under a stick root, or null when it is missing or a link.
async function toolsDirOf(root, opts) {
  const o = opts || {};
  const fs = o.fs || fsp;
  const join = o.join || path.join;
  if (!root) return null;
  const hit = await entryCi(root, TOOLS_DIR, fs);
  if (!hit) return null;
  const dir = join(root, hit);
  try {
    const st = await fs.lstat(dir);
    return st.isDirectory() && !st.isSymbolicLink() ? dir : null;
  } catch { return null; }
}

// PE machine types (IMAGE_FILE_MACHINE_*) an exe may be built for.
const MACHINE = Object.freeze({ i386: 0x014c, amd64: 0x8664, arm64: 0xaa64 });

// The machine types that can run natively on this process's architecture. WinPE
// has no WoW64 and no x64 emulation, so it is exactly one.
function machinesFor(arch) {
  if (arch === 'x64') return [MACHINE.amd64];
  if (arch === 'arm64') return [MACHINE.arm64];
  if (arch === 'ia32') return [MACHINE.i386];
  return [];
}

// The machine type in an exe's PE header, or -1 when it is not a PE file.
async function peMachine(file, fs) {
  const opener = fs && typeof fs.open === 'function' ? fs : fsp;
  let fh;
  try {
    fh = await opener.open(file, 'r');
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (bytesRead < 64 || buf.readUInt16LE(0) !== 0x5a4d) return -1;          // 'MZ'
    const pe = buf.readUInt32LE(0x3c);
    if (pe < 64 || pe + 6 > bytesRead || buf.readUInt32LE(pe) !== 0x00004550) return -1; // 'PE\0\0'
    return buf.readUInt16LE(pe + 4);
  } catch { return -1; } finally { if (fh) { try { await fh.close(); } catch { /* ignore */ } } }
}

// The exe for a slot under the TM-Tools folder:
//   { exe, wrongType }  exe is null when none is usable; wrongType is true when
//   a copy is there but built for another machine (32-bit, for example).
async function locate(toolsDir, slot, opts) {
  const o = opts || {};
  const fs = o.fs || fsp;
  const join = o.join || path.join;
  let wrongType = false;
  if (!toolsDir || !slot) return { exe: null, wrongType };
  for (const parts of candidates(slot)) {
    const hit = await walk(toolsDir, parts, fs, join);
    if (!hit) continue;
    if (Array.isArray(o.machines)) {
      const m = await peMachine(hit, fs);
      if (!o.machines.includes(m)) { wrongType = true; continue; }
    }
    return { exe: hit, wrongType: false };
  }
  return { exe: null, wrongType };
}

// The exe for a slot under the TM-Tools folder, or null.
async function findTool(toolsDir, slot, opts) {
  return (await locate(toolsDir, slot, opts)).exe;
}

// What the renderer may see: slot, product, maker link and found / missing.
// Never a path.
async function presence(toolsDir, opts) {
  const out = [];
  for (const s of SLOTS) {
    const hit = await locate(toolsDir, s, opts);
    out.push({ id: s.id, slot: s.slot, product: s.product, url: s.url, folder: s.folders[0], found: !!hit.exe, wrongType: !hit.exe && hit.wrongType });
  }
  return out;
}

// The message a tile shows when its tool is missing (the approved wording).
function missingText(slot) {
  return slot.product + " isn't on this stick. Add it to " + TOOLS_DIR + ' to use this.';
}

// The message when the only copy is built for another machine (a 32-bit exe on
// 64-bit TM Rescue, for example).
function wrongTypeText(slot) {
  return 'The copy of ' + slot.product + ' in ' + TOOLS_DIR + ' is not the 64-bit version, so TM Rescue cannot run it. Add the 64-bit version to ' + TOOLS_DIR + '\\' + slot.folders[0] + '.';
}

// How long launch() waits for Windows to say the process started.
const SPAWN_WAIT_MS = 10000;

// Start a slot's tool. Only the slot id is taken from the caller; the exe comes
// from locate(). deps: { toolsDir, spawn, machines?, fs?, join?, now?, onExit? }.
// onExit(slotId, { code, signal, ms, startOnly }) is called once, when a tool
// that did start closes. It is never called when the start fails.
// Returns { ok: true, data: { slot, startOnly } } or { ok: false, error }.
async function launch(slotId, deps) {
  const d = deps || {};
  const slot = slotOf(slotId);
  if (!slot) return { ok: false, error: 'That tool is not one TM Rescue knows about, so nothing was started.' };
  if (!d.toolsDir) return { ok: false, error: 'The TM-Tools folder was not found on the TM stick. Check the stick is plugged in, then try again.' };
  const hit = await locate(d.toolsDir, slot, d);
  if (!hit.exe) return { ok: false, error: hit.wrongType ? wrongTypeText(slot) : missingText(slot) };
  const exe = hit.exe;
  const cannot = { ok: false, error: 'Windows could not start ' + slot.product + '. Check the copy in ' + TOOLS_DIR + '\\' + slot.folders[0] + ' opens on its own, then try again.' };
  if (typeof d.spawn !== 'function') return { ok: false, error: 'The app could not start ' + slot.product + '. Try again.' };
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const startOnly = !!slot.startOnly;
  let child;
  try {
    const dirname = d.dirname || path.dirname;
    child = d.spawn(exe, [], { cwd: dirname(exe), detached: true, stdio: 'ignore', shell: false, windowsHide: false });
  } catch { return cannot; }
  if (!child || typeof child.on !== 'function') return cannot;
  const waitMs = Number.isFinite(d.spawnWaitMs) ? d.spawnWaitMs : SPAWN_WAIT_MS;
  // 'spawn' or 'error', whichever comes first. Nothing heard in time counts as
  // started only when Windows gave the process an id.
  const outcome = await new Promise((resolve) => {
    let settled = false;
    const fin = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => fin(child.pid ? 'spawn' : 'error'), waitMs);
    child.on('spawn', () => fin('spawn'));
    child.on('error', () => fin('error'));
  });
  if (outcome !== 'spawn') return cannot;
  const started = now();
  let closed = false;
  child.on('exit', (code, signal) => {
    if (closed) return;
    closed = true;
    if (typeof d.onExit === 'function') d.onExit(slot.id, { code: Number.isInteger(code) ? code : null, signal: signal || null, ms: Math.max(0, now() - started), startOnly });
  });
  if (typeof child.unref === 'function') child.unref();
  return { ok: true, data: { slot: slot.id, startOnly } };
}

module.exports = { SLOTS, PER_STICK, TOOLS_DIR, MARKER, MACHINE, slotOf, partsOf, candidates, toolsDirOf, machinesFor, peMachine, locate, findTool, presence, missingText, wrongTypeText, launch };
