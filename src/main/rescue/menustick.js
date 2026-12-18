'use strict';
// Menu sticks: a plain USB stick with ONE start-up menu (Microsoft's own boot
// manager): "TM Rescue" (the default, after 10 seconds) and "Install Windows 11".
// No Ventoy and no Rufus. Pure helpers; the IPC handlers are in menustick-ipc.js
// and the disk work is in menustick.ps1.
//
// Layout (MBR, so the same stick starts on UEFI and legacy BIOS PCs):
//   Partition 1  FAT32, active, TMRESCUE-23 / TMRESCUE-11, 10 GB (at most 32 GB)
//     bootmgr, boot\BCD (BIOS menu), efi\boot\bootx64.efi, efi\microsoft\boot\BCD
//     (UEFI menu), the Windows ISO's files with sources\install.wim split into
//     install.swm, install2.swm ..., tmrescue\tmrescue.wim, tm-menustick.json
//   Partition 2  exFAT, the rest, TMDATA-23 / TMDATA-11
//     TM-Toolset\, TM-Tools\ (with the .tm-rescue marker), TM-Jobs\ (empty)
//
// Where the boot manager comes from (owner's choice, documented in FOLLOWUPS):
// the TM Rescue ISO of the chosen variant. A 2023 stick takes bootmgr,
// efi\boot\bootx64.efi and efi\microsoft\boot\* from the TM Rescue 2023 build; a
// 2011 stick from the 2011 build. The BCD stores themselves always come from the
// Windows ISO (they hold its Setup entry) and are edited on the stick.
//
// The BCD commands are built HERE, as argument lists, and menustick.ps1 runs them
// as given (after its own copy of the store check). Every command names a store on
// the stick's partition 1; checkPlan() refuses anything else, so the PC's own
// start-up menu can never be touched.

const fsp = require('node:fs/promises');
const path = require('node:path');
const jobs = require('./jobs');
const slots = require('./slots');

const MiB = 1048576;
const GiB = 1073741824;
const MIN_BYTES = 15e9;                       // sold as "16 GB"
const P1_DEFAULT = 10 * GiB;
const P1_MAX = 32 * GiB - 64 * MiB;           // FAT32 as Windows formats it: at most 32 GB
const P1_SPARE = 512 * MiB;                   // room on top of the ISO files
const P2_SPARE = 256 * MiB;
const P2_MIN = 1 * GiB;
const DISK_OVERHEAD = 16 * MiB;               // MBR, alignment, rounding
const SPLIT_MB = 3800;                        // install.swm parts, each under FAT32's 4 GB
const FAT32_MAX_FILE = 4294967295;
const TIMEOUT_S = 10;
const VARIANTS = Object.freeze(['2023', '2011']);

const short = (variant) => (variant === '2011' ? '11' : '23');
function labels(variant) {
  const v = short(variant);
  return { p1: 'TMRESCUE-' + v, p2: 'TMDATA-' + v };   // FAT32 labels: 11 characters at most
}

// ---------- Names in the start-up menu ----------

// The shop's name as the boot manager can show it: printable ASCII from a small
// set (no quotes, slashes or braces, which bcdedit or PowerShell could misread),
// single spaces, at most 40 characters.
function cleanBrand(raw) {
  return String(raw == null ? '' : raw).replace(/[^A-Za-z0-9 .,&'()!+_-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
}
function entryNames(brand, variant) {
  const b = cleanBrand(brand);
  const tag = ' (' + (variant === '2011' ? '2011' : '2023') + ')';
  return { rescue: 'TM Rescue' + (b ? ' - ' + b : '') + tag, windows: 'Install Windows 11' + tag };
}
// What the PC's screen will show (the Done screen's preview).
function menuPreview(brand, variant) {
  const n = entryNames(brand, variant);
  return { entries: [n.rescue, n.windows], timeout: TIMEOUT_S };
}

// ---------- Partition sizes ----------

// p1Need: the Windows ISO plus the TM Rescue ISO (each ISO is at least as big as
// what is copied from it). p2Need: everything ticked for partition 2.
// Returns { ok, p1Bytes, p2Bytes } or { ok: false, why }.
function partitionPlan(o) {
  const size = Number(o && o.sizeBytes) || 0;
  const p1Need = Math.ceil((Math.max(0, Number(o && o.p1Need) || 0) + P1_SPARE) / MiB) * MiB;
  const p2Need = Math.max(0, Number(o && o.p2Need) || 0) + P2_SPARE;
  const usable = Math.floor((size - DISK_OVERHEAD) / MiB) * MiB;
  const gb = (n) => (Math.round((n / GiB) * 10) / 10) + ' GB';
  if (!(size >= MIN_BYTES)) return { ok: false, why: 'This stick is too small. A menu stick needs 16 GB or more.' };
  if (p1Need > P1_MAX) return { ok: false, why: 'The Windows ISO and TM Rescue together need ' + gb(p1Need) + ' on the start-up part, more than the 32 GB it can be. Choose a smaller Windows ISO.' };
  const want2 = Math.max(p2Need, P2_MIN);
  if (p1Need + want2 > usable) return { ok: false, why: 'That is more than this stick can hold: ' + gb(p1Need + want2) + ' needed and the stick is ' + gb(size) + '. Untick something, or use a bigger stick.' };
  // 10 GB, or more when the ISOs need it; less on a small stick, so part 2 has room.
  const p1 = Math.floor(Math.min(Math.max(P1_DEFAULT, p1Need), P1_MAX, usable - want2) / MiB) * MiB;
  return { ok: true, p1Bytes: p1, p2Bytes: usable - p1 };
}

// ---------- What is copied to partition 1 ----------
// Root-relative, backslash-separated, compared ignoring case.

// From the Windows ISO, in the "boot menu" step (before the BCD is edited).
const WIN_BOOT = Object.freeze({ dirs: ['boot', 'efi'], files: ['bootmgr', 'bootmgr.efi'] });
// Never copied from the Windows ISO by the plain file copy: the install image is
// split (or copied) on its own, and an answer file at the root would apply to
// every Setup started on any PC the stick is plugged into.
const WIN_EXCLUDE = Object.freeze(['sources\\install.wim', 'sources\\install.esd', 'sources\\install.swm', 'autounattend.xml']);
// From the TM Rescue ISO: its boot manager (over the Windows ISO's), never its BCD.
const RESCUE_BOOT = Object.freeze({ files: ['bootmgr', 'bootmgr.efi', 'efi\\boot\\bootx64.efi'], dirs: ['efi\\microsoft\\boot'], neverName: '^bcd(\\.log\\d*)?$' });
const RESCUE_WIM = 'tmrescue\\tmrescue.wim';

// ---------- BCD ----------

const ALLOWED_OPS = Object.freeze(['/create', '/set', '/displayorder', '/default', '/timeout']);
const NEW = '@NEW@';

function storePaths(letter) {
  return { bios: letter + ':\\boot\\BCD', uefi: letter + ':\\efi\\microsoft\\boot\\BCD' };
}
// The letter of partition 1 must be a plain drive letter and never the drive
// Windows runs from; the store must be one of the two on that partition.
function storeOk(store, p1Letter, sysLetter) {
  const L = String(p1Letter || '').toUpperCase();
  if (!/^[D-Z]$/.test(L)) return false;
  if (sysLetter && L === String(sysLetter).charAt(0).toUpperCase()) return false;
  const s = String(store || '').toLowerCase();
  const p = storePaths(L);
  return s === p.bios.toLowerCase() || s === p.uefi.toLowerCase();
}

// The bcdedit argument lists for one store. `capture: 'NEW'` marks the command
// whose printed GUID replaces @NEW@ in the ones after it; `mayExist` marks the one
// command allowed to fail (the {ramdiskoptions} object may already be there).
function bcdPlan(o) {
  const s = ['/store', o.store];
  const names = entryNames(o.brand, o.variant);
  const loader = o.firmware === 'uefi' ? '\\windows\\system32\\boot\\winload.efi' : '\\windows\\system32\\boot\\winload.exe';
  const dev = 'ramdisk=[boot]\\' + RESCUE_WIM + ',{ramdiskoptions}';
  return [
    { args: [...s, '/create', '{ramdiskoptions}', '/d', 'TM Rescue RAM disk'], mayExist: true },
    { args: [...s, '/set', '{ramdiskoptions}', 'ramdisksdidevice', 'boot'] },
    { args: [...s, '/set', '{ramdiskoptions}', 'ramdisksdipath', '\\boot\\boot.sdi'] },
    // The ISO's own Setup entry is {default} until the default changes below.
    { args: [...s, '/set', '{default}', 'description', names.windows] },
    { args: [...s, '/set', '{default}', 'bootmenupolicy', 'legacy'] },
    { args: [...s, '/create', '/d', names.rescue, '/application', 'osloader'], capture: 'NEW' },
    { args: [...s, '/set', NEW, 'device', dev] },
    { args: [...s, '/set', NEW, 'osdevice', dev] },
    { args: [...s, '/set', NEW, 'path', loader] },
    { args: [...s, '/set', NEW, 'systemroot', '\\windows'] },
    { args: [...s, '/set', NEW, 'detecthal', 'yes'] },
    { args: [...s, '/set', NEW, 'winpe', 'yes'] },
    { args: [...s, '/set', NEW, 'bootmenupolicy', 'legacy'] },
    { args: [...s, '/displayorder', NEW, '/addfirst'] },
    { args: [...s, '/default', NEW] },
    { args: [...s, '/timeout', String(TIMEOUT_S)] },
    { args: [...s, '/set', '{bootmgr}', 'displaybootmenu', 'yes'] },
  ];
}

// Both stores for partition 1 at `letter`, checked. Throws when anything in it
// would reach outside the stick.
function bcdPlans(o) {
  const p = storePaths(o.letter);
  const out = { bios: bcdPlan(Object.assign({}, o, { store: p.bios, firmware: 'bios' })), uefi: bcdPlan(Object.assign({}, o, { store: p.uefi, firmware: 'uefi' })) };
  for (const k of ['bios', 'uefi']) { const why = checkPlan(out[k], o.letter, o.sysLetter); if (why) throw new Error(why); }
  return out;
}

// '' when every command edits a store on partition 1 with an allowed operation;
// otherwise what is wrong.
function checkPlan(plan, p1Letter, sysLetter) {
  if (!Array.isArray(plan) || !plan.length) return 'The start-up menu plan is empty.';
  for (const c of plan) {
    const a = c && Array.isArray(c.args) ? c.args : null;
    if (!a || a.length < 3 || a.some((x) => typeof x !== 'string')) return 'A start-up menu command is malformed.';
    if (a[0] !== '/store' || !storeOk(a[1], p1Letter, sysLetter)) return "A start-up menu command doesn't name the stick's own menu, so nothing was changed.";
    if (!ALLOWED_OPS.includes(a[2])) return 'A start-up menu command is not one TM Toolset uses: ' + a[2];
    if (a.slice(2).some((x) => /^\/(store|sysstore|import|export|delete|deletevalue|bootsequence|mirror)$/i.test(x))) return 'A start-up menu command asks for something it may not do.';
  }
  return '';
}

// The GUID in bcdedit's "The entry {...} was successfully created." (any language:
// only the braces are looked for).
function parseGuid(out) {
  const m = /\{([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}/i.exec(String(out || ''));
  return m ? '{' + m[1].toLowerCase() + '}' : null;
}

// ---------- Partition 2 ----------

const TOOLS_DIR = slots.TOOLS_DIR;
// What is left out when TM-Tools is copied from the TMBOOT stick: licence keys stay
// with the original stick (Keys), the marker is written fresh, and the storage
// drivers come from the library instead when they are ticked.
function toolsSkip(rel, opts) {
  const r = String(rel || '').replace(/\//g, '\\').toLowerCase();
  if (r === 'keys' || r.startsWith('keys\\')) return true;
  if (r === slots.MARKER) return true;
  if (opts && opts.drivers && (r === 'drivers\\storage' || r.startsWith('drivers\\storage\\'))) return true;
  return false;
}

// ---------- Progress ----------

const STEPS = Object.freeze([
  { id: 'erase', label: 'Erase and partition' },
  { id: 'boot', label: 'Copy the boot menu' },
  { id: 'rescue', label: 'Copy TM Rescue' },
  { id: 'windows', label: 'Split and copy the Windows installer' },
  { id: 'data', label: 'Copy TM-Toolset and TM-Tools' },
  { id: 'check', label: 'Check every file' },
]);
const STEP_IDS = STEPS.map((s) => s.id);

// menustick.ps1 writes "@@STEP@@ms|<step>|<state>|<done>|<total>" to stderr;
// ps-runner hands over the part after @@STEP@@. state: start, run or end.
function parseStep(line) {
  const m = /^ms\|([a-z]+)\|(start|run|end)(?:\|(\d{1,15})\|(\d{1,15}))?$/.exec(String(line || '').trim());
  if (!m || !STEP_IDS.includes(m[1])) return null;
  return { step: m[1], state: m[2], done: m[3] ? Number(m[3]) : 0, total: m[4] ? Number(m[4]) : 0 };
}

// The whole job as one percentage. weights: { step: bytes }; state: { step, frac }
// with the steps before `step` finished.
function overallPct(weights, step, frac) {
  const total = STEP_IDS.reduce((n, id) => n + Math.max(0, Number(weights[id]) || 0), 0) || 1;
  let done = 0;
  for (const id of STEP_IDS) {
    if (id === step) { done += Math.max(0, Number(weights[id]) || 0) * Math.min(1, Math.max(0, Number(frac) || 0)); break; }
    done += Math.max(0, Number(weights[id]) || 0);
  }
  return Math.min(100, Math.max(0, Math.floor((done / total) * 100)));
}

// ---------- Which sticks may be used ----------

const isTmBoot = (disk) => !!(disk && (disk.ventoy || (disk.volumes || []).some((v) => /^TMBOOT$/i.test(String(v.label || '')))));
const isMenuStick = (disk) => !!(disk && (disk.volumes || []).some((v) => /^TM(RESCUE|DATA)-(23|11)$/i.test(String(v.label || ''))));

// Job folders under <root>\TM-Jobs whose results are not on their ticket yet
// (upload state other than "done", or a record that can't be read), apart from
// folders that were opened but never used. -1 when the TM-Jobs folder is a link or
// can't be read, or holds more job folders than can sensibly be checked (MAX_JOB_FOLDERS):
// treated as "has some". Every job folder is checked; none is skipped.
const MAX_JOB_FOLDERS = 5000;
async function pendingJobs(root, opts) {
  const max = Number(opts && opts.max) > 0 ? Number(opts.max) : MAX_JOB_FOLDERS;
  const dir = path.join(root, jobs.JOBS_DIR);
  let st;
  try { st = await fsp.lstat(dir); } catch (e) { return e && e.code === 'ENOENT' ? 0 : -1; }
  if (st.isSymbolicLink() || !st.isDirectory()) return -1;
  let names;
  try { names = await fsp.readdir(dir); } catch { return -1; }
  const ids = names.filter((x) => jobs.FOLDER_RE.test(x));
  if (ids.length > max) return -1;
  let n = 0;
  for (const id of ids) {
    const rec = await jobs.readJob(root, id);
    if (rec && rec.upload && rec.upload.state === 'done') continue;
    // A folder opened for a PC but never used (no job recorded, nothing in it but
    // job.json) holds no results, so it doesn't block the stick.
    if (rec && !(rec.jobsDone || []).length) {
      let inside = null;
      try { inside = (await fsp.readdir(path.join(dir, id))).filter((x) => x.toLowerCase() !== jobs.RECORD); } catch { inside = null; }
      if (inside && !inside.length) continue;
    }
    n++;
  }
  return n;
}

// The per-stick activated tools found under a TM-Tools folder (slots.PER_STICK).
async function activationsIn(toolsDir) {
  const out = [];
  if (!toolsDir) return out;
  for (const s of slots.PER_STICK) if (await slots.findTool(toolsDir, s)) out.push({ id: s.id, product: s.product, short: s.activate.short, how: s.activate.how });
  return out;
}

const list = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0] || '');

// Partitions of the stick that have no drive letter, so nothing on them can be read.
// Ventoy's own small VTOYEFI part (32 MiB, only Ventoy's boot files) often has none;
// it is not counted when Ventoy's data part (partition 1) has a letter.
function unseenParts(disk) {
  const vols = (disk && disk.volumes) || [];
  let n = Math.max(0, (Number(disk && disk.partitions) || 0) - vols.length);
  if (n > 0 && disk.ventoy && vols.some((v) => v && v.first)) n--;
  return n;
}

// What the Menu sticks card may do with one USB drive. `info` is bootStick.classify's
// answer (never offered stays never offered), `disk` the raw sticks.ps1 entry and
// x: { pending, activations: [{ short }], tm } (tm: a lettered part holds TM-Tools or
// TM-Jobs).
// Returns { offered, why, tag: { kind, text }, phrase, warn } (warn: what else erasing
// it removes, for the row, the confirm step and main's own question; '' when nothing).
function eligibility(info, disk, x) {
  const e = x || {};
  const tmboot = isTmBoot(disk);
  const menu = isMenuStick(disk);
  const no = (why, tag) => ({ offered: false, why, tag: tag || { kind: 'ghost', text: 'Not offered' }, phrase: '', warn: '' });
  // bootStick.classify refusals, apart from its own 8 GB size message (ours is 16 GB).
  if (!info || (!info.offered && !/too small/i.test(info.why || ''))) return no((info && info.why) || 'Not offered.');
  if (!(Number(disk && disk.sizeBytes) >= MIN_BYTES)) return no('Not offered: too small. A menu stick needs 16 GB or more.');
  const acts = (e.activations || []).map((a) => a.short);
  const lose = [disk.ventoy ? 'Ventoy' : '', acts.length ? "this stick's tool activations (" + list(acts) + ')' : ''].filter(Boolean);
  const own = tmboot ? { kind: 'bad', text: 'Your TMBOOT stick' } : menu ? { kind: 'bad', text: 'Menu stick' } : null;
  // A part with no drive letter can't be checked for TM-Jobs. On a TM stick (or one
  // where nothing at all has a letter) that could hide job results, so it is refused
  // rather than offered.
  if (unseenParts(disk) > 0 && (tmboot || menu || disk.ventoy || e.tm || !(disk.volumes || []).length)) {
    return no("Can't be chosen: part of this stick has no drive letter, so TM Toolset can't check it for job results that haven't been uploaded. Unplug it and plug it back in, or give that part a letter in Disk Management, then press Look again.",
      own || { kind: 'bad', text: "Can't be checked" });
  }
  if (e.pending) {
    const n = e.pending;
    const why = n < 0
      ? "Can't be chosen: its TM-Jobs folder can't be read safely, so TM Toolset can't tell whether it holds job results that haven't been uploaded."
      : "Can't be chosen: TM-Jobs on it holds " + n + ' job folder' + (n === 1 ? '' : 's') + " that haven't been uploaded."
        + (lose.length ? ' Erasing it would also remove ' + list(lose) + '.' : '') + ' Upload them from TM Rescue first.';
    return no(why, tmboot ? { kind: 'bad', text: 'Your TMBOOT stick' } : menu ? { kind: 'bad', text: 'Menu stick with jobs' } : { kind: 'bad', text: 'Holds job results' });
  }
  const letter = (disk.volumes || [])[0] && (disk.volumes || [])[0].letter;
  const warn = lose.length ? (tmboot ? 'This is your TMBOOT stick. ' : '') + 'Erasing it also removes ' + list(lose) + '.'
    : tmboot ? 'This is your TMBOOT stick: TM-Tools and everything else on it will be erased.' : '';
  const tag = tmboot ? own : acts.length ? { kind: 'bad', text: 'Has tool activations' } : { kind: 'fix', text: 'Will be wiped' };
  return { offered: true, why: '', tag, phrase: letter ? 'ERASE ' + letter : 'ERASE DISK ' + disk.number, warn };
}

// The typed phrase, as main compares it (spaces and case don't matter).
const typedOk = (typed, phrase) => !!phrase && String(typed || '').trim().replace(/\s+/g, ' ').toUpperCase() === phrase;

// tm-menustick.json on partition 1: what is on the stick, never a customer detail.
function markerJson(o) {
  return JSON.stringify({
    v: 1, kind: 'tm-menustick', variant: o.variant === '2011' ? '2011' : '2023', made: (o.now || new Date()).toISOString(),
    by: 'TM Toolset ' + String(o.version || ''), windowsIso: String(o.windowsIso || ''), rescueIso: String(o.rescueIso || ''),
    menu: entryNames(o.brand, o.variant),
  }, null, 2) + '\n';
}

module.exports = {
  MiB, GiB, MIN_BYTES, P1_DEFAULT, P1_MAX, SPLIT_MB, FAT32_MAX_FILE, TIMEOUT_S, VARIANTS, TOOLS_DIR,
  WIN_BOOT, WIN_EXCLUDE, RESCUE_BOOT, RESCUE_WIM, ALLOWED_OPS, NEW, STEPS, STEP_IDS,
  short, labels, cleanBrand, entryNames, menuPreview, partitionPlan,
  storePaths, storeOk, bcdPlan, bcdPlans, checkPlan, parseGuid, toolsSkip, parseStep, overallPct,
  isTmBoot, isMenuStick, unseenParts, MAX_JOB_FOLDERS, pendingJobs, activationsIn, eligibility, typedOk, markerJson,
};
