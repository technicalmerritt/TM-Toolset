'use strict';
// Boot repair: the pure rules (no Electron, no PowerShell, no disk access), so
// they can be tested with plain Node.
//
//   validIdent(ident)            the identity record the engine's scan returns
//   buildPlan(entry, opts)       the plan the page shows; makes NO PowerShell call
//   engineArgs(engine, extra)    the engine's command line, from a plan only
//   makeStore(ttlMs, now)        random 128-bit ids, expiry, single use
//   publicScan(scan, keyFor)     what the page may see (no identities, no numbers it could send back)
//   messageFor(code)             plain UK English for each short code
//   cleanHealth / healthWarning  drive health (fixed state + whole %), the failing-drive warning
//   cleanHint / worseHealth      Drive Health's reading from the page, combined: the worse one wins
//   confirmDetail(confirm, h)    the start confirmation's text for the latest health
//   recoveryState                Windows recovery check after a repair (fixed labels)
//   formatPhrase / phraseMatches the typed "FORMAT <disk number>" check
//   logDetail(fields)            counts, codes, build and disk NUMBER only
//   parseProgress(line)          '@@STEP@@' text to { step, msg } or a '#' marker
//   isWinPE(platform, env, exists)
//   launcherCmd()                the small TM-BootFix.cmd placed next to TM Toolset.exe
//   publicCheck(r, plan, extras) Check this Windows: the page's view, rebuilt from fixed codes only
//   checkText / checkVerdict / checkNext / checkLog   its sentences, steps and log fields

const crypto = require('node:crypto');
// The drive health bands and the "worse of two readings" rule, shared with the
// Drive Health and Boot repair screens (one place, so they cannot drift apart).
const driveVerdict = require('../../renderer/drive-verdict.js');

const TTL_MS = 10 * 60 * 1000;
const GUID = /^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$/;
const SIG = /^[0-9A-Fa-f]{8}$/;
const NUM = /^\d{1,16}$/;
const VOLPATH = /^\\\\\?\\Volume\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}\\$/;
const WIN_LETTER = /^[C-WYZ]$/;     // never A, B or X (X: is the rescue system itself)
const TEMP_LETTER = /^[D-WYZ]$/;    // a temporary letter is never A, B, C or X
const MAX_ESP = 2147483648;

function validIdent(id) {
  if (!id || typeof id !== 'object') return false;
  const s = (v) => String(v == null ? '' : v);
  if (s(id.style) === 'GPT') { if (!GUID.test(s(id.diskGuid))) return false; }
  else if (s(id.style) === 'MBR') { if (!SIG.test(s(id.diskSig))) return false; }
  else return false;
  if (!NUM.test(s(id.diskSize)) || !NUM.test(s(id.partOffset)) || !NUM.test(s(id.partSize))) return false;
  if (id.partGuid && !GUID.test(s(id.partGuid))) return false;
  if (!WIN_LETTER.test(s(id.winLetter))) return false;
  if (!(GUID.test(s(id.winPartGuid)) || NUM.test(s(id.winOffset)))) return false;
  if (!Number.isInteger(id.diskNumber) || id.diskNumber < 0 || id.diskNumber > 999) return false;
  if (id.volGuid && !VOLPATH.test(s(id.volGuid))) return false;
  return true;
}

// The identity as one string: what "the same install" means across scans.
function identKey(id) {
  if (!id) return '';
  return [id.style, id.diskGuid || id.diskSig, id.diskSize, id.partGuid || '', id.partOffset, id.winPartGuid || id.winOffset].join('|');
}

function makeStore(ttlMs, now) {
  const clock = typeof now === 'function' ? now : Date.now;
  const ttl = Number.isFinite(ttlMs) ? ttlMs : TTL_MS;
  const map = new Map();
  const sweep = () => { const t = clock(); for (const [k, v] of map) if (v.exp <= t) map.delete(k); };
  return {
    put(value) { sweep(); const id = crypto.randomBytes(16).toString('hex'); map.set(id, { value, exp: clock() + ttl }); return id; },
    expiresAt(id) { const e = map.get(String(id || '')); return e ? e.exp : 0; },
    peek(id) { sweep(); const e = map.get(String(id || '')); return e ? e.value : null; },
    take(id) { sweep(); const k = String(id || ''); const e = map.get(k); if (!e) return null; map.delete(k); return e.value; },
    clear() { map.clear(); },
    size() { sweep(); return map.size; },
  };
}

const MESSAGES = {
  'not-admin': 'TM Toolset is not running as administrator, so it cannot reach the drives. Close it and start it again, choosing Yes when Windows asks.',
  'no-storage': 'This system has no way to list disk partitions (no Storage tools and no diskpart), so nothing can be repaired from here. Use the manual steps instead: they are in TM-BootFix.cmd next to TM Toolset.exe on the stick (open a command prompt there and type TM-BootFix.cmd manual).',
  'no-bcdboot': 'bcdboot.exe is not part of this system, so boot files cannot be written from here. Use a bench PC running Windows 10 or 11.',
  'diskpart-unreadable': 'The disk tool\'s output was not in a language TM Toolset can read, so nothing was changed. Use the manual steps instead: they are in TM-BootFix.cmd next to TM Toolset.exe on the stick (open a command prompt there and type TM-BootFix.cmd manual).',
  'changed': 'The drive has changed since it was checked (it may have been unplugged or re-plugged), so nothing was written. Press Look again.',
  'protected-disk': 'That drive holds the system TM Toolset is running on, or the stick it runs from, so it was left alone.',
  'ambiguous-disk': 'Two connected drives look identical (one is probably a clone of the other), so TM Toolset cannot tell them apart. Disconnect the one you are not repairing, then press Look again.',
  'esp-not-found': 'This drive has no boot partition (EFI system partition), so there is nowhere to put the boot files. Creating one is not supported yet.',
  'esp-multiple': 'This drive has more than one boot partition, so TM Toolset cannot tell which one is used. Repair it by hand.',
  'other-disk': 'The boot files for this Windows are probably on another drive. TM Toolset only repairs the boot partition on the same drive as Windows.',
  'esp-too-big': 'The partition marked as the boot partition is larger than 2 GB, which is not normal, so it was left alone. Check the drive in Disk Management.',
  'esp-type': 'The partition is not the kind TM Toolset expected (it is not a boot partition), so nothing was written. Press Look again.',
  'not-fat': 'The boot partition is not formatted as FAT32, so boot files cannot be written to it. It can be formatted and rebuilt: choose Format boot partition.',
  'no-free-letter': 'There is no free drive letter to use for the boot partition. Remove a USB drive or network drive and try again.',
  'letter-mismatch': 'The temporary drive letter did not point at the boot partition, so nothing was written. Press Look again.',
  'letter-not-removed': 'The boot files were handled, but the temporary drive letter could not be removed. Restart the PC to clear it.',
  'backup-failed': 'The current boot files could not be copied to the stick, so nothing was changed. Check the stick has at least 200 MB free.',
  'backup-on-ram': 'There is nowhere safe to keep a copy of the old boot files: TM Toolset\'s data folder is not on the TM Toolset stick (it may be on the rescue system\'s temporary RAM drive). Run TM Toolset from its own folder on the stick.',
  'source-missing': 'The Windows folder on that drive is incomplete, so it cannot be used as the source of new boot files. Nothing was changed.',
  'bitlocker-locked': 'Windows on this drive is locked by BitLocker. Unlock it with the 48-digit recovery key first (double-click the drive on a bench PC, or manage-bde -unlock in the rescue system), then press Look again. The customer can find the key at aka.ms/myrecoverykey, signed in with their Microsoft account.',
  'cert-unsupported': 'This Windows needs boot files signed with Microsoft\'s 2023 certificate, and the bcdboot on this system is too old to write them. Run the repair from an up-to-date Windows 11 bench PC.',
  'bcdboot-failed': 'Windows could not write the boot files. Nothing else was changed and a copy of the old files is on the stick. You can try again with a fresh boot menu, or format the boot partition and rebuild it.',
  'verify-failed': 'The boot files were written, but the check found a problem. The old files are on the stick.',
  'cancelled': 'Stopped. Nothing was changed.',
  'arch-unsupported': 'This Windows is for a different kind of processor (for example ARM) from the system TM Toolset is running on. Repairing it from here is not supported yet.',
  'no-active': 'This older (MBR) drive has no active partition, so TM Toolset cannot tell where the boot files belong. Repair it by hand.',
  'mbr-raw': 'The active partition on this older (MBR) drive cannot be read, so the boot files cannot be written to it. Formatting it is not supported yet.',
  'format-failed': 'The boot partition could not be formatted. Nothing else was changed and a copy of anything readable is on the stick.',
  'engine-error': 'The boot repair stopped unexpectedly. Press Look again to check the drive before trying again.',
  'no-systemroot': 'This system does not say where Windows is (no SystemRoot), so nothing can be repaired from here. Use the manual steps instead: they are in TM-BootFix.cmd next to TM Toolset.exe on the stick (open a command prompt there and type TM-BootFix.cmd manual).',
  'bad-args': 'That repair request was not understood, so nothing was changed. Press Look again and choose the drive again.',
  'no-powershell': 'PowerShell is not part of this rescue system, so TM Toolset cannot repair boot files from here. Double-click TM-BootFix.cmd next to TM Toolset.exe on the stick: it shows the manual steps to type.',
  'timeout': 'The boot repair took too long and was stopped. Press Look again to check the drive before trying again.',
  'no-plan': 'That plan has expired or has already been used. Press Look again and choose the drive again.',
  'busy': 'A boot repair is already running, here or in a TM-BootFix command window. Wait for it to finish, then try again.',
  'other-job': 'Another job is running in TM Toolset (for example a backup, a restore, a partition change, a scan or a load test). Wait for it to finish, then try again.',
  'no-format': 'Formatting is only offered when the boot partition cannot be read, or after a repair failed.',
  'no-repair': 'The boot partition needs formatting before boot files can be written to it. Choose Format boot partition.',
  'no-fresh': 'A fresh boot menu is only offered after a normal repair has failed.',
  'stale-key': 'That choice is out of date. Press Look again and choose the drive again.',
  'not-offered': 'That drive cannot be repaired here.',
  'no-dialog': 'The app could not ask you to confirm, so nothing was changed. Restart TM Toolset and try again.',
  // Check this Windows (bench, reads only)
  'check-bench-only': 'Check this Windows only works on a bench PC, with the customer\'s drive in a caddy or dock. It can\'t run from the rescue stick.',
  'check-failed': 'The check stopped unexpectedly. Nothing on the customer\'s disk was changed. Press Look again, then try the check again.',
  'check-no-temp': 'This PC has nowhere safe to keep the check\'s working files, so the check was not started. Nothing was changed.',
  'check-no-space': 'This PC\'s own drive has less than 1 GB free, so the check was not started. Free some space on this PC and try again.',
  'check-left-over': 'Part of an earlier check is still loaded on this PC and could not be cleared, so the check was not started. Nothing was changed. Restart this PC, then try again.',
  'no-lock': 'TM Toolset\'s data folder could not be written to, so nothing was started. Check the stick is not write-protected.',
  // Load storage drivers (rescue system only)
  'drivers-rescue-only': 'Storage drivers can only be loaded when Boot repair runs in a rescue system (Medicat or Hiren\'s BootCD PE). On the bench the customer\'s drive is in a caddy or dock and needs no storage driver.',
  'drivers-none': 'No storage drivers were found on the stick. Put them on with Boot drive, Storage drivers, on a PC with internet.',
  'drivers-failed': 'The storage drivers could not be loaded. Nothing on the PC\'s disks was changed. Press Look again, then try once more, or use Load driver in Windows Setup instead.',
};
// Load storage drivers: words that go with the codes above.
const DRIVERS_PROBE_NONE = 'TM Toolset couldn\'t read this PC\'s hardware list, so it didn\'t load anything. Use Load driver in Windows Setup instead.';
const DRIVERS_BOOT_BUSY = 'A job is running on the Boot drive page (for example making a stick or fetching drivers). Wait for it to finish, then try again.';
const DRIVERS_CONFIRM = {
  message: 'Load the storage drivers from the stick?',
  detail: 'TM Toolset loads only the driver that matches this PC\'s storage chip, into this rescue system. Nothing is installed on the PC\'s disks and it is gone after a restart. If the PC uses a RAID array, its driver may check the array when it starts.',
  button: 'Load storage drivers',
};
const DRIVER_FAMILY_NAMES = { vmd: 'Intel VMD', rst: 'Intel RST', amd: 'AMD RAID', other: 'A storage driver' };
// The same codes, where the check needs its own words.
const CHECK_MESSAGES = {
  timeout: 'The check took too long and was stopped. Nothing on the customer\'s disk was changed. The drive may be slow or failing.',
  cancelled: 'Stopped. Nothing was changed.',
  busy: 'A boot repair or a Windows check is already running, here or in a TM-BootFix command window. Wait for it to finish, then try again.',
};
function checkMessage(code) {
  const c = String(code || '');
  if (CHECK_MESSAGES[c]) return CHECK_MESSAGES[c];
  if (MESSAGES[c]) return MESSAGES[c];
  return MESSAGES['check-failed'];
}

// Which part of the temporary letter check failed (the engine's fixed label), as
// one more sentence in the letter-mismatch message. Never a letter, GUID or serial.
const LETTER_DETAIL = {
  'assign-failed': 'Windows would not give the boot partition a drive letter.',
  'letter-in-use': 'That letter was already in use by another drive.',
  'not-seen': 'Windows did not show the new letter on the boot partition in time.',
  'points-elsewhere': 'The letter pointed at a different partition.',
  'seen-twice': 'Windows showed the letter on more than one partition.',
  'no-volume-id': 'Windows could not say which partition the letter belongs to.',
  'two-disks': 'Two connected drives now look identical, so the letter could not be checked. Disconnect the one you are not repairing.',
};
// How the temporary letter was given (the engine's fixed label), for the app log only.
const LETTER_HOW = ['storage', 'mountvol', 'diskpart'];
const letterHow = (h) => (LETTER_HOW.includes(String(h || '')) ? String(h) : '');
const letterDetail = (d) => (Object.prototype.hasOwnProperty.call(LETTER_DETAIL, String(d || '')) ? String(d) : '');

function messageFor(code, detail) {
  const c = String(code || '');
  const base = MESSAGES[c] || 'The boot repair could not be completed. Press Look again and try once more.';
  const d = c === 'letter-mismatch' ? letterDetail(detail) : '';
  if (!d) return base;
  return base.replace(/ Press Look again\.$/, ' ' + LETTER_DETAIL[d] + ' Press Look again.');
}

const WARNINGS = {
  'bitlocker-recovery': 'This Windows uses BitLocker. After the repair the PC may ask for the 48-digit recovery key once. Have it ready before you start.',
  'cert-unknown': 'The current boot files could not be read, so TM Toolset cannot tell which Microsoft certificate this PC trusts. It will write the 2011-signed boot manager, which suits most PCs. If the PC then shows a Secure Boot error, repair it again choosing the 2023 certificate.',
  'cert-revoked-2011': 'This PC\'s firmware no longer trusts Microsoft\'s 2011 certificate, so the boot manager signed with the 2023 certificate is used.',
  'cert-downgrade': 'The current boot manager is signed with Microsoft\'s 2023 certificate. Writing the 2011 one may stop the PC starting while Secure Boot is on.',
  'old-bcdboot': 'The bcdboot on this system is older than Windows 11 24H2 (build 26100.8037), so it may choose the boot manager\'s certificate from this PC rather than the customer\'s. The result is checked afterwards.',
  'esp-full': 'The boot partition is almost full. If writing fails, format the boot partition and rebuild it.',
  'rescue-no-nvram': 'No new entry is added to the PC\'s firmware boot menu. The existing Windows Boot Manager entry and the fallback boot file are used. If the PC does not start, choose the drive once in its boot menu (F12 or similar).',
  'isSystem-rescue': 'The rescue system reports this drive as a system drive. That is common when started from a Ventoy stick, so it is allowed here. Make sure it is the customer\'s drive.',
  'firmware-mismatch': 'This drive is set up for a different start-up mode (UEFI or legacy BIOS) from the one the PC used to start the rescue stick. Check the PC\'s firmware settings after the repair.',
  'needs-format': 'The boot partition cannot be read as FAT32. It has to be formatted and rebuilt.',
  'signer-unchecked': 'The new boot manager\'s certificate could not be checked on this system.',
  'bench-firmware-changed': 'This bench PC\'s own firmware boot menu changed during the repair. Check this PC still starts normally.',
  'letter-left': 'A temporary drive letter may still be on the boot partition. Restart the PC to clear it.',
  'other-loader': 'Another operating system (probably Linux) also starts from this boot partition. After the repair Windows will probably start by default, and the other system may need choosing from the PC\'s boot menu (F12 or similar). Its files are not deleted, and they are in the copy on the stick.',
};
const warningText = (id) => WARNINGS[id] || '';

// Drive health from the scan (the engine's Get-HealthVerdict, the same bands as the
// Drives tab: below 55% is Failing, below 85% Caution). Only a fixed state and a
// whole percentage ever reach the page; -1 means the percentage is not known.
const HEALTH_STATES = ['ok', 'worn', 'failing', 'unknown'];
function cleanHealth(h) {
  const st = h && HEALTH_STATES.includes(String(h.state)) ? String(h.state) : 'unknown';
  const n = Number(h && h.pct);
  const pct = Number.isInteger(n) && n >= 0 && n <= 100 ? n : -1;
  return { state: st, pct: st === 'unknown' ? -1 : pct };
}
// Drive Health's reading of the same disk, sent by the page (bootrepair-ui.js
// reads it through drives:list and works it out with drive-verdict.js). Only a
// fixed state and a whole percentage; null when the page sent none. It can only
// ever make the verdict worse: worseHealth keeps the worse of the two.
function cleanHint(h) { return h && typeof h === 'object' ? cleanHealth(h) : null; }
function worseHealth(a, b) { return cleanHealth(driveVerdict.worse(cleanHealth(a), b ? cleanHealth(b) : null)); }
// The plan's warning (and the start confirmation's line) for a failing drive,
// and for one graded Caution ("worn"): a drive with a pending or uncorrectable
// sector is never Healthy (drive-verdict.js), so it arrives here as worn at
// best. A repair is not blocked: the technician decides.
function healthWarning(h) {
  const c = cleanHealth(h);
  if (c.state === 'worn') {
    return 'This drive is graded Caution' + (c.pct >= 0 ? ' (' + c.pct + '% health left)' : '')
      + '. Copy the customer\'s data off first: a boot repair writes to the drive, and a drive with bad sectors or heavy wear can fail partway.';
  }
  if (c.state !== 'failing') return '';
  return (c.pct >= 0 ? 'This drive is failing (' + c.pct + '% health left).' : 'Windows reports this drive as failing.')
    + ' Copy the customer\'s data off first: a boot repair writes to the drive and could fail partway on a failing drive.';
}
function healthConfirm(h) {
  const c = cleanHealth(h);
  if (c.state === 'worn') return 'Warning: this drive is graded Caution' + (c.pct >= 0 ? ' (' + c.pct + '% health left)' : '') + '. Copy the customer\'s data off first.';
  if (c.state !== 'failing') return '';
  return 'Warning: ' + (c.pct >= 0 ? 'this drive is failing (' + c.pct + '% health left).' : 'Windows reports this drive as failing.') + ' Copy the customer\'s data off first.';
}

// Windows recovery (WinRE) after a repair: the engine's fixed check result.
const RECOVERY = ['recovery-linked', 'recovery-not-linked', 'recovery-unknown'];
const recoveryState = (r) => (RECOVERY.includes(String(r || '')) ? String(r) : '');
const RECOVERY_NEXT = 'When Windows starts, open Command Prompt as administrator and type reagentc /disable, then reagentc /enable. That switches Windows recovery back on: reagentc /info should then say Enabled.';

// Why a drive is protected, for the page's "protected, can't be picked" list.
// Short labels only; the engine's reasons are mapped here, never shown raw.
const PROTECTED = {
  'system-drive': { pill: 'Running Windows', what: 'this PC\'s own drive' },
  'boot': { pill: 'Running Windows', what: 'this PC\'s own drive' },
  'system': { pill: 'Running Windows', what: 'this PC\'s own drive' },
  'app-drive': { pill: 'App runs from here', what: 'TM Toolset stick' },
  'ventoy': { pill: 'Rescue stick', what: 'boot stick (Ventoy or Medicat)' },
  'pe-source': { pill: 'Rescue system', what: 'the stick the rescue system started from' },
  'offline': { pill: 'Offline', what: 'offline in Windows' },
  'read-only': { pill: 'Read-only', what: 'read-only' },
  'clone': { pill: 'Looks identical to another drive', what: 'an identical copy of another connected drive' },
  'no-identity': { pill: 'Cannot be identified', what: 'no disk ID' },
};

const SKIPPED = {
  'unreadable-volume': 'partition could not be read (it might be BitLocker-locked or damaged)',
  'no-letter': 'large NTFS partition has no drive letter, so it was not checked for Windows',
};

function formatPhrase(diskNumber) { return 'FORMAT ' + String(Number(diskNumber)); }
function phraseMatches(typed, phrase) {
  const t = String(typed == null ? '' : typed).trim().replace(/\s+/g, ' ').toUpperCase();
  return !!phrase && t === String(phrase);
}

// What a log line may say: short codes, counts, sizes, build numbers, mode and the
// disk NUMBER. Anything else (labels, models, serials, paths, keys) is dropped.
const LOG_KEYS = ['mode', 'code', 'detail', 'how', 'recovery', 'health', 'smart', 'failing', 'disk', 'build', 'kind', 'firmware', 'cert', 'installs', 'offered', 'skipped', 'protected', 'files', 'bytes', 'exit', 'verified', 'fresh', 'api',
  'verdict', 'why', 'states', 'oks', 'leads', 'problems', 'unread', 'limited', 'gate', 'stopped', 'hives', 'folders', 'left',
  'probe', 'matched', 'loaded', 'companions', 'failed', 'families', 'ms'];
function logDetail(fields) {
  const out = [];
  for (const k of LOG_KEYS) {
    if (!fields || !(k in fields)) continue;
    const v = fields[k];
    if (typeof v === 'number' && Number.isFinite(v)) out.push(k + ' ' + Math.round(v));
    else if (typeof v === 'boolean') out.push(k + ' ' + (v ? 'yes' : 'no'));
    else if (typeof v === 'string' && /^[a-z0-9-]{1,30}$/.test(v)) out.push(k + ' ' + v);
  }
  return out.join(', ');
}

function parseProgress(line) {
  const s = String(line == null ? '' : line);
  if (s.startsWith('#')) {
    let m = /^#letter ([D-WYZ]) ?(\S*)$/.exec(s);
    if (m) return { marker: 'letter', letter: m[1], vol: VOLPATH.test(m[2]) ? m[2] : '' };
    if (s === '#letter-removed') return { marker: 'letter-removed' };
    if (s === '#writing') return { marker: 'writing' };
    return { marker: 'unknown' };
  }
  const m = /^([a-z-]{1,20}): (.{1,200})$/.exec(s);
  if (m) return { step: m[1], msg: m[2] };
  return { step: '', msg: s.slice(0, 200) };
}

function isWinPE(platform, env, exists) {
  if (platform !== 'win32') return false;
  const sd = String((env && env.SystemDrive) || '').toUpperCase();
  if (sd !== 'X:') return false;
  try { return !!(exists && exists('X:\\Windows\\System32\\wpeinit.exe')); } catch { return false; }
}

const cleanShown = (v) => String(v == null ? '' : v).replace(/[^\x20-\x7E]/g, ' ').trim().slice(0, 60);
const gbText = (gb) => (Number.isFinite(Number(gb)) && Number(gb) > 0 ? Math.round(Number(gb)) + ' GB' : 'unknown size');

// bcdboot's arguments, the same as the engine's Get-BcdbootArgs (the engine's are the ones that run).
function bcdbootArgs(winLetter, target, firmware, locale, cert, caps) {
  const a = [winLetter + ':\\Windows', '/s', target + ':', '/f', firmware];
  if (locale) a.push('/l', locale);
  a.push('/v');
  if (firmware === 'UEFI') {
    if (caps && caps.supportsOffline) a.push('/offline');
    if (cert === '2023') a.push('/bootex');
  }
  return a;
}

// The page's view of a scan: identities, partition numbers and the engine's own
// ids are removed; each install gets an opaque key from keyFor(entry).
function publicScan(scan, keyFor) {
  const s = scan || {};
  const installs = (Array.isArray(s.installs) ? s.installs : []).map((e) => {
    const out = {
      key: keyFor(e),
      offered: !!e.offered,
      why: e.why ? String(e.why) : '',
      whyText: e.why ? messageFor(e.why) : '',
      warnings: (Array.isArray(e.warnings) ? e.warnings : []).filter((w) => WARNINGS[w]).map((w) => ({ id: w, text: warningText(w) })),
      disk: e.disk ? { number: Number(e.disk.number), model: cleanShown(e.disk.model), sizeGB: Number(e.disk.sizeGB) || 0, bus: cleanShown(e.disk.bus), style: e.disk.style === 'MBR' ? 'MBR' : 'GPT' } : null,
      windows: e.windows ? { letter: /^[A-Z]$/.test(String(e.windows.letter)) ? e.windows.letter : '', name: cleanShown(e.windows.name), build: Number(e.windows.build) || 0, arch: cleanShown(e.windows.arch), lastUsed: /^\d{4}-\d\d-\d\d$/.test(String(e.windows.lastUsed)) ? e.windows.lastUsed : '', bitlocker: cleanShown(e.windows.bitlocker), sizeGB: Number(e.windows.sizeGB) > 0 ? Math.round(Number(e.windows.sizeGB)) : 0, usedGB: Number(e.windows.usedGB) >= 0 && e.windows.usedGB !== null && e.windows.usedGB !== '' ? Math.round(Number(e.windows.usedGB)) : -1 } : null,
      boot: e.boot ? { kind: cleanShown(e.boot.kind), status: cleanShown(e.boot.status), onWindows: !!(e.ident && e.ident.sameAsWin), sizeMB: Number(e.boot.sizeMB) || 0, freeMB: Number.isFinite(Number(e.boot.freeMB)) ? Number(e.boot.freeMB) : -1, files: e.boot.files ? { bcd: !!e.boot.files.bcd, bootmgfw: !!e.boot.files.bootmgfw, fallback: !!e.boot.files.fallback } : null, signer: cleanShown(e.boot.signer) } : null,
      firmware: e.firmware === 'BIOS' ? 'BIOS' : (e.firmware === 'UEFI' ? 'UEFI' : ''),
      cert: e.cert ? { auto: e.cert.auto === '2023' ? '2023' : '2011', can2023: !!e.cert.can2023 } : null,
      health: cleanHealth(e.health),
    };
    return out;
  });
  // Protected drives: model, size and letters for the list; the reason as a fixed label.
  const protectedDisks = (Array.isArray(s.protectedDisks) ? s.protectedDisks : []).slice(0, 16).map((x) => {
    const r = (Array.isArray(x && x.reasons) ? x.reasons : []).map(String).filter((k) => PROTECTED[k]);
    const first = PROTECTED[r[0]] || { pill: 'Protected', what: 'protected' };
    return {
      model: cleanShown(x && x.model), sizeGB: Number(x && x.sizeGB) || 0,
      letters: (Array.isArray(x && x.letters) ? x.letters : []).map(String).filter((l) => /^[A-Z]$/.test(l)).slice(0, 6),
      pill: first.pill, what: first.what,
    };
  });
  const skipped = (Array.isArray(s.skipped) ? s.skipped : []).filter((x) => x && SKIPPED[x.reason]).map((x) => ({ reason: x.reason, count: Number(x.count) || 0, text: SKIPPED[x.reason] }));
  const env = s.env || {};
  const bc = env.bcdboot || {};
  let hint = '';
  if (!installs.length) {
    hint = s.mode === 'rescue'
      ? 'No Windows was found on the drives in this PC. Check the drive is connected, and that a BitLocker-locked drive has been unlocked.'
      : 'No other Windows drive was found. Connect the customer\'s drive with a USB caddy or dock, then press Look again. This PC\'s own Windows drive cannot be repaired from inside itself: start the PC from the Medicat stick, or connect the drive to a bench PC.';
  }
  return {
    mode: s.mode === 'rescue' ? 'rescue' : 'bench',
    env: { winpe: !!env.winpe, firmware: cleanShown(env.firmware), storageApi: cleanShown(env.storageApi), bcdboot: { version: cleanShown(bc.version), supportsBootex: !!bc.supportsBootex, supportsOffline: !!bc.supportsOffline }, manageBde: !!env.manageBde },
    installs,
    skipped,
    protectedCount: Number(s.protectedCount) || 0,
    protectedDisks,
    hint,
  };
}

// The plan: what will be done to which partition, in plain words, with the
// commands. entry: one scan install (with ident). opts: { cert, mode, env, last,
// smart } where smart is Drive Health's reading from the page (cleanHint), if any.
// Returns { ok, code } or { ok: true, plan } where plan.public is for the page
// and plan.engine for the engine's command line.
function buildPlan(entry, opts) {
  const o = opts || {};
  if (!entry || !entry.offered || !validIdent(entry.ident)) return { ok: false, code: 'not-offered' };
  const id = entry.ident;
  const firmware = entry.firmware === 'BIOS' ? 'BIOS' : (entry.firmware === 'UEFI' ? 'UEFI' : '');
  if (!firmware) return { ok: false, code: 'not-offered' };
  if (firmware === 'BIOS' && id.style !== 'MBR') return { ok: false, code: 'esp-type' };
  const want = String(o.cert || 'auto');
  if (!['auto', '2011', '2023'].includes(want)) return { ok: false, code: 'bad-args' };
  const env = o.env || {};
  const caps = env.bcdboot || {};
  const warnings = (Array.isArray(entry.warnings) ? entry.warnings.slice() : []).filter((w) => WARNINGS[w]);
  let cert = '2011';
  if (firmware === 'UEFI') {
    const auto = entry.cert && entry.cert.auto === '2023' ? '2023' : '2011';
    const can2023 = !!(entry.cert && entry.cert.can2023);
    cert = want === 'auto' ? auto : want;
    if (cert === '2023' && !can2023) return { ok: false, code: 'cert-unsupported' };
    if (want !== 'auto') { const i = warnings.indexOf('cert-unknown'); if (i >= 0) warnings.splice(i, 1); }
    if (cert === '2011' && entry.cert && entry.cert.existing === '2023') warnings.push('cert-downgrade');
  }
  const locale = entry.source && entry.source.enGB ? 'en-GB' : '';
  const status = entry.boot ? String(entry.boot.status) : '';
  const last = o.last || null;
  const gptEsp = firmware === 'UEFI' && id.style === 'GPT' && !id.sameAsWin && Number(id.partSize) <= MAX_ESP;
  const needsFormat = status === 'raw' || status === 'not-fat';
  const options = {
    canRepair: !needsFormat,
    canFresh: !needsFormat && !!(last && Array.isArray(last.next) && last.next.includes('fresh')),
    canFormat: gptEsp && (needsFormat || status === 'unreadable' || !!(last && Array.isArray(last.next) && last.next.includes('format'))),
  };
  const sizeMB = entry.boot ? Number(entry.boot.sizeMB) || 0 : 0;
  const disk = entry.disk || {};
  const win = entry.windows || {};
  const W = String(id.winLetter);
  const T = id.sameAsWin ? W : '<free letter>';
  const winName = cleanShown(win.name) + (win.build ? ' (build ' + Number(win.build) + ')' : '');
  const diskName = 'disk ' + id.diskNumber + ' (' + (cleanShown(disk.model) || 'unnamed drive') + ', ' + gbText(disk.sizeGB) + ')';
  const partName = firmware === 'UEFI' ? 'the ' + sizeMB + ' MB boot partition' : (id.sameAsWin ? 'the boot files at the top of ' + W + ':' : 'the ' + sizeMB + ' MB active (System Reserved) partition');
  const store = firmware === 'UEFI' ? T + ':\\EFI\\Microsoft\\Boot\\BCD' : T + ':\\Boot\\BCD';
  const steps = [{ id: 'recheck', text: 'Check the drive is still the same one', command: '' }];
  if (!id.sameAsWin) {
    steps.push({ id: 'letter', text: 'Give the boot partition a temporary drive letter (a free one, chosen at the time)', command: id.volGuid ? 'mountvol <free letter>: ' + id.volGuid : 'diskpart: select disk ' + id.diskNumber + ', select the boot partition, assign letter=<free letter>' });
  }
  steps.push({ id: 'backup', text: 'Copy its current files to the TM Toolset stick', command: 'copy to TM-Toolset-Data\\boot-repair-backups\\<date and time>' });
  if (options.canFresh) steps.push({ id: 'fresh', text: 'Only if you choose a fresh boot menu: set the old boot menu aside (it is in the copy too)', command: 'rename ' + store + ' to BCD.tm-old-<date and time>' });
  if (options.canFormat) steps.push({ id: 'format', text: 'Only if you choose to format: erase the boot partition and make it FAT32 again', command: 'format <boot partition by its volume ID> /FS:FAT32 /Q /V:SYSTEM' });
  steps.push({ id: 'bcdboot', text: 'Write fresh boot files from Windows on ' + W + ':', command: 'bcdboot ' + bcdbootArgs(W, T, firmware, locale, cert, caps).join(' ') });
  steps.push({ id: 'verify', text: 'Check the new boot files point at this Windows', command: 'bcdedit /store ' + store + ' /enum all /v' });
  if (!id.sameAsWin) steps.push({ id: 'unletter', text: 'Remove the temporary drive letter', command: 'mountvol <free letter>: /D' });

  const willChange = [firmware === 'UEFI'
    ? 'The ' + sizeMB + ' MB boot partition on disk ' + id.diskNumber + ': its Windows boot files are replaced.'
    : (id.sameAsWin ? 'The \\Boot folder and bootmgr at the top of ' + W + ': are replaced.' : 'The ' + sizeMB + ' MB active partition on disk ' + id.diskNumber + ': its \\Boot folder and bootmgr are replaced.')];
  const wontChange = [
    id.sameAsWin ? 'Everything else on ' + W + ': (Windows is only read)' : 'Windows on ' + W + ': (only read)',
    'Every other partition and every other drive',
    'The PC\'s firmware boot menu (no entry is added or removed)',
  ];
  if (firmware === 'BIOS') warnings.push('bios-bootsector');
  // Windows' own check from the scan, and Drive Health's full SMART reading when
  // the page has it: the worse of the two counts everywhere below.
  const health = worseHealth(entry.health, cleanHint(o.smart));
  const hw = healthWarning(health);
  const summary = 'Rebuild the Windows boot files for ' + winName + ' on ' + diskName + '. Only ' + partName + ' on that drive is changed. Its current files are copied to the TM Toolset stick first.';
  const engine = {
    style: id.style, diskGuid: id.style === 'GPT' ? id.diskGuid : '', diskSig: id.style === 'MBR' ? String(id.diskSig).toUpperCase() : '',
    diskSize: String(id.diskSize), partGuid: id.partGuid || '', partOffset: String(id.partOffset), partSize: String(id.partSize),
    winLetter: W, winPartGuid: id.winPartGuid || '', winOffset: String(id.winOffset || ''),
    firmware, cert, locale, bench: o.mode === 'rescue' ? '0' : '1', sameAsWin: id.sameAsWin ? '1' : '0',
    diskNumber: id.diskNumber, build: Number(win.build) || 0, identKey: identKey(id),
  };
  const confirm = {
    message: 'Repair the boot files on disk ' + id.diskNumber + '?',
    head: (cleanShown(disk.model) || 'Unnamed drive') + ', ' + gbText(disk.sizeGB) + '\n' + winName + ' on ' + W + ':\nBoot partition: ' + (sizeMB ? sizeMB + ' MB' : 'size unknown'),
    tail: '\n\nIts current files are copied to the TM Toolset stick first. Windows itself is only read.',
  };
  confirm.detail = confirmDetail(confirm, health);
  const pub = {
    summary, steps, willChange, wontChange,
    warnings: (hw ? [{ id: 'drive-failing', text: hw }] : []).concat([...new Set(warnings)].map((w) => ({ id: w, text: w === 'bios-bootsector' ? 'On an older BIOS PC this rewrites the boot files only, not the start-up code at the very beginning of the disk. If the PC still does not start, that needs repairing separately.' : warningText(w) }))),
    health,
    cert, firmware, options,
    formatPhrase: options.canFormat ? formatPhrase(id.diskNumber) : '',
  };
  // For Check this Windows (main only): the words for its sub line and ticket note.
  const signer = entry.cert && ['2011', '2023'].includes(String(entry.cert.existing)) ? String(entry.cert.existing) : 'unknown';
  const facts = { model: cleanShown(disk.model), sizeGB: Number(disk.sizeGB) || 0, bus: cleanShown(disk.bus), winName: cleanShown(win.name), letter: W, style: id.style, firmware, signer };
  return { ok: true, plan: { public: pub, engine, options, formatPhrase: pub.formatPhrase, confirm, facts, mode: o.mode === 'rescue' ? 'rescue' : 'bench' } };
}

// The start confirmation's text with the failing-drive line for health h (the
// latest verdict: the plan's, made worse by a Drive Health reading that came
// in after the plan was shown).
function confirmDetail(confirm, h) {
  const c = confirm || {};
  const hc = healthConfirm(h);
  return String(c.head || '') + (hc ? '\n\n' + hc : '') + String(c.tail || '');
}

// The engine's command line for a plan. Every value is checked again here.
function engineArgs(engine, extra) {
  const e = engine || {}; const x = extra || {};
  // No mode means a repair (as before); any mode not listed here is refused.
  const mode = x.mode == null || x.mode === '' ? 'run' : String(x.mode);
  if (!['run', 'format', 'check'].includes(mode)) throw new Error('bad mode');
  const a = ['-Mode', mode];
  if (e.style === 'GPT' && GUID.test(e.diskGuid)) a.push('-DiskGuid', e.diskGuid);
  else if (e.style === 'MBR' && SIG.test(e.diskSig)) a.push('-DiskSig', e.diskSig);
  else throw new Error('bad identity');
  if (!NUM.test(e.diskSize) || !NUM.test(e.partOffset) || !NUM.test(e.partSize)) throw new Error('bad identity');
  a.push('-DiskSize', e.diskSize, '-PartOffset', e.partOffset, '-PartSize', e.partSize);
  if (e.partGuid) { if (!GUID.test(e.partGuid)) throw new Error('bad identity'); a.push('-PartGuid', e.partGuid); }
  if (!WIN_LETTER.test(e.winLetter)) throw new Error('bad identity');
  a.push('-WinLetter', e.winLetter);
  if (GUID.test(e.winPartGuid)) a.push('-WinPartGuid', e.winPartGuid);
  else if (NUM.test(e.winOffset)) a.push('-WinOffset', e.winOffset);
  else throw new Error('bad identity');
  if (!['UEFI', 'BIOS'].includes(e.firmware) || !['2011', '2023'].includes(e.cert)) throw new Error('bad plan');
  a.push('-Firmware', e.firmware, '-Cert', e.cert);
  if (e.locale === 'en-GB') a.push('-Locale', 'en-GB');
  a.push('-Fresh', x.fresh && mode !== 'check' ? '1' : '0', '-Bench', e.bench === '0' ? '0' : '1', '-SameAsWin', e.sameAsWin === '1' ? '1' : '0');
  const letters = String(x.appLetters || '');
  if (letters && !/^[A-Z](,[A-Z])*$/.test(letters)) throw new Error('bad letters');
  if (letters) a.push('-AppLetter', letters);
  if (!/^[A-Za-z]:\\[^"*?<>|]*$/.test(String(x.backupRoot || ''))) throw new Error('bad backup folder');
  a.push('-BackupRoot', x.backupRoot);
  // The engine accepts only a drive path here; an absolute POSIX path is let through so the tests can run off Windows.
  if (x.cancelFile) { if (!/^(?:[A-Za-z]:\\|\/)[^"*?<>|]*$/.test(String(x.cancelFile))) throw new Error('bad cancel file'); a.push('-CancelFile', x.cancelFile); }
  return a;
}

// ---------------------------------------------------------------------------
// Check this Windows (bench, reads only). The engine returns fixed codes and
// counts; every sentence the page or the ticket note shows is made here, from
// those codes only. Anything the engine sends that is not on these lists is
// dropped (an unknown code, state or reason makes that row "Could not read").
// ---------------------------------------------------------------------------
const CHECK_ROWS = [
  { id: 'boot', name: 'Boot files' },
  { id: 'start', name: 'Last good start' },
  { id: 'updates', name: 'Windows updates' },
  { id: 'files', name: 'Windows files' },
  { id: 'packages', name: 'Driver packages' },
  { id: 'drivers', name: 'Start-up drivers' },
  { id: 'blocked', name: 'Blocked-driver log' },
  { id: 'version', name: 'Version match' },
  { id: 'restore', name: 'Restore points' },
];
// row id -> code -> the states it may have
const CHECK_CODES = {
  boot: { 'boot-ok': ['ok'], 'boot-ok-leads': ['check'], 'boot-unreadable': ['problem'], 'boot-no-bootmgr': ['problem'], 'boot-bad-bootmgr': ['problem'], 'boot-no-bcd': ['problem'], 'boot-no-fallback': ['problem'], 'boot-bcd-unreadable': ['problem'], 'boot-no-loader': ['problem'], 'boot-no-default': ['problem'], 'boot-unread': ['unread'] },
  start: { 'start-clean': ['ok'], 'start-dirty': ['check'], 'start-asleep': ['check'], 'start-unread': ['unread'] },
  updates: { 'updates-none': ['ok'], 'updates-failed': ['check'], 'updates-pending': ['check'], 'updates-failed-pending': ['check'], 'updates-unread': ['unread'] },
  files: { 'files-clean': ['ok'], 'files-no-record': ['ok'], 'files-repaired': ['check'], 'files-damaged': ['problem'], 'files-hive': ['problem'], 'files-missing': ['problem'], 'files-unread': ['unread'] },
  packages: { 'packages-none': ['ok'], 'packages-removed': ['check'], 'packages-unread': ['unread'] },
  drivers: { 'drivers-ok': ['ok'], 'drivers-orphan': ['check'], 'drivers-missing': ['problem'], 'drivers-missing-late': ['check'], 'drivers-filter': ['problem', 'check'], 'drivers-unread': ['unread'] },
  blocked: { 'blocked-none': ['ok'], 'blocked-some': ['check'], 'blocked-unread': ['unread'] },
  version: { 'version-ok': ['ok'], 'version-older': ['problem'], 'version-behind': ['problem'], 'version-unread': ['unread'] },
  restore: { 'restore-none': ['note'], 'restore-some': ['ok'], 'restore-unread': ['unread'] },
};
const CHECK_REASONS = {
  missing: 'The file is not on the disk.',
  denied: 'Windows would not allow it to be read.',
  io: 'The drive gave a read error. It may be failing.',
  timeout: 'It took too long, so the check moved on. The drive may be slow or failing.',
  corrupt: 'The log is damaged.',
  stopped: 'The check was stopped first.',
  tool: 'A Windows tool this needs is missing from this PC.',
  'no-hive': 'Windows\' settings store could not be opened.',
  'no-volpath': 'Windows gave no way to reach the boot partition without a drive letter.',
  odd: 'The boot menu is written in a way this check does not understand, so it can\'t tell where it points.',
};
const CHECK_LEADS = ['recovery-off', 'other-loader', 'esp-full', 'mbr-code'];
const CHECK_WHO = ['cleanup', 'update', 'manual'];
const CHECK_GATES = ['ok', 'older', 'behind', 'too-old', 'unknown'];
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;
const INF_OK = /^oem\d{1,4}\.inf$/i;
const VERSION_NAME = /^[0-9A-Za-z]{2,6}$/;
// Stage 2's Start-up drivers check on the Drivers tab is in the build, so
// "Try next" points at it (after the Startup Settings step).
const HAS_STARTUP_CHECK = true;

const clampInt = (v, lo, hi, dflt) => { const n = Number(v); if (!Number.isFinite(n)) return dflt; return Math.min(hi, Math.max(lo, Math.round(n))); };
const isoOrEmpty = (v) => (ISO_UTC.test(String(v == null ? '' : v)) && !Number.isNaN(Date.parse(String(v))) ? String(v) : '');

// One engine row, rebuilt from the whitelists. The result has every field the
// sentences use, and nothing else.
function cleanCheckRow(id, raw) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const codes = CHECK_CODES[id];
  const reason = Object.prototype.hasOwnProperty.call(CHECK_REASONS, String(x.reason)) ? String(x.reason) : '';
  let code = String(x.code || ''); let state = String(x.state || '');
  if (!Object.prototype.hasOwnProperty.call(codes, code) || !codes[code].includes(state)) { code = id + '-unread'; state = 'unread'; }
  const r = { id, state, code, reason: state === 'unread' ? reason : '' };
  if (id === 'boot') r.leads = [...new Set((Array.isArray(x.leads) ? x.leads : []).map(String).filter((l) => CHECK_LEADS.includes(l)))];
  if (id === 'start') { r.at = isoOrEmpty(x.at); r.stale = x.stale === true; if (state !== 'unread' && !r.at) { r.state = 'unread'; r.code = 'start-unread'; r.reason = 'corrupt'; } }
  if (['updates', 'files', 'packages', 'drivers', 'blocked', 'restore'].includes(id)) r.n = clampInt(x.n, 0, 9999, 0);
  if (['updates', 'files', 'packages', 'blocked', 'restore'].includes(id)) r.at = isoOrEmpty(x.at);
  if (id === 'files') { r.found = clampInt(x.found, 0, 9999, 0); r.fixed = clampInt(x.fixed, 0, 9999, 0); }
  if (id === 'packages') { r.hours = clampInt(x.hours, -1, 168, -1); r.who = CHECK_WHO.includes(String(x.who)) ? String(x.who) : ''; }
  if (id === 'drivers') { r.n2 = clampInt(x.n2, 0, 9999, 0); r.total = clampInt(x.total, 0, 9999, 0); }
  if (id === 'drivers' || id === 'blocked') {
    r.names = (Array.isArray(x.names) ? x.names : []).slice(0, 5).map((nm) => {
      // Tested as sent, never after cleaning: a cut or altered name would be a different file.
      const f = typeof (nm && nm.file) === 'string' ? nm.file : ''; const i = typeof (nm && nm.inf) === 'string' ? nm.inf : '';
      return { file: NAME_OK.test(f) && f.trim() === f ? f : '', inf: INF_OK.test(i) ? i.toLowerCase() : '' };
    }).filter((nm) => nm.file);
  }
  // A count that is needed for the sentence must be there.
  if (['updates-failed', 'updates-failed-pending', 'files-missing', 'packages-removed', 'drivers-orphan', 'drivers-missing', 'drivers-missing-late', 'drivers-filter', 'blocked-some', 'restore-some'].includes(r.code) && r.n < 1) { r.state = 'unread'; r.code = id + '-unread'; r.reason = ''; }
  return r;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "9 Dec" or "9 Dec 2025" (local time of this PC), from an ISO UTC time.
function checkDay(iso, now) {
  if (!isoOrEmpty(iso)) return '';
  const d = new Date(iso); const n = new Date(typeof now === 'number' ? now : Date.now());
  return d.getDate() + ' ' + MON[d.getMonth()] + (d.getFullYear() !== n.getFullYear() ? ' ' + d.getFullYear() : '');
}
// "9 Dec, 18:30" (year added when it is not this year).
function checkWhen(iso, now) {
  const day = checkDay(iso, now);
  if (!day) return '';
  const d = new Date(iso);
  return day + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function checkSpan(h) {
  if (h < 1) return 'less than an hour';
  if (h === 1) return '1 hour';
  if (h < 48) return h + ' hours';
  return Math.floor(h / 24) + ' days';
}
const ending = (s, add) => (add ? s.replace(/\.$/, '') + ' (' + add + ').' : s);

// Version names for "This PC is on {b}. The customer's Windows is {c}."
function versionWords(v, withFamily) {
  const o = v && typeof v === 'object' ? v : {};
  const fam = [10, 11].includes(Number(o.family)) ? Number(o.family) : 0;
  const name = VERSION_NAME.test(String(o.name || '')) ? String(o.name) : '';
  const build = clampInt(o.build, 0, 999999, 0);
  const core = name || (build ? 'build ' + build : 'an unknown version');
  return withFamily && fam ? 'Windows ' + fam + ' ' + core : core;
}
function versionFull(v) {
  const o = v && typeof v === 'object' ? v : {};
  const fam = [10, 11].includes(Number(o.family)) ? Number(o.family) : 0;
  const name = VERSION_NAME.test(String(o.name || '')) ? String(o.name) : '';
  if (!fam && !name) return '';
  return (fam ? 'Windows ' + fam : 'Windows') + (name ? ' ' + name : '');
}

// The page sentence, its small line and the ticket-note sentence for one row.
// ctx: { part, b, c, signer, now }
function checkText(row, ctx) {
  const c = ctx || {}; const r = row || {};
  const part = c.part || 'EFI partition';
  const n = r.n || 0;
  const pl = (k, one, many) => (k === 1 ? one : many);
  const reason = CHECK_REASONS[r.reason] || '';
  const day = checkDay(r.at, c.now); const when = checkWhen(r.at, c.now);
  const out = (text, small, note) => ({ text, small: small || '', note: note == null ? text : note });
  const leadText = { 'recovery-off': 'Windows recovery is not linked to this Windows.', 'other-loader': 'Another operating system also starts from this partition.', 'esp-full': 'The ' + part + ' is almost full.' };
  switch (r.code) {
    case 'boot-ok':
    case 'boot-ok-leads': {
      const leads = (r.leads || []).filter((l) => leadText[l]).map((l) => leadText[l]);
      const small = (r.code === 'boot-ok-leads' ? leads : []).slice();
      if ((r.leads || []).includes('mbr-code')) small.push('On this older disk, the start-up code at the very beginning of the disk is not checked.');
      if (c.signer === '2011') small.push('The boot manager is signed with Microsoft\'s older 2011 certificate. If the PC shows a Secure Boot error, a boot repair can replace it.');
      return out('Present and pointing at this Windows.', small.join(' '), 'Boot files present and pointing at this Windows.' + (r.code === 'boot-ok-leads' && leads.length ? ' ' + leads.join(' ') : ''));
    }
    case 'boot-unreadable': return out('The ' + part + ' cannot be read.', 'It probably needs formatting and rebuilding.', 'The ' + part + ' cannot be read. It probably needs formatting and rebuilding.');
    case 'boot-no-bcd': return out('The boot menu is missing from the ' + part + '.');
    case 'boot-no-bootmgr': return out('The boot manager is missing from the ' + part + '.');
    case 'boot-bad-bootmgr': return out('The boot manager on the ' + part + ' is damaged.');
    case 'boot-no-fallback': return out('The fallback boot file is missing from the EFI partition.');
    case 'boot-bcd-unreadable': return out('The boot menu on the ' + part + ' cannot be read.');
    case 'boot-no-loader': return out('The boot menu has no entry that starts this Windows.');
    case 'boot-no-default': return out('The boot menu does not start this Windows by default.');
    case 'boot-unread': return out('Could not read the boot files.', reason, 'Boot files could not be read.');
    case 'start-clean': return out(when + '. The last shutdown finished cleanly.', r.stale ? 'Windows\' log stops here, but the disk was used after this date.' : '', 'Last good start ' + when + '. The last shutdown finished cleanly.');
    case 'start-dirty': return out(when + '. The last shutdown did not finish cleanly.', r.stale ? 'Windows\' log stops here, but the disk was used after this date.' : '', 'Last good start ' + when + '. The last shutdown did not finish cleanly.');
    case 'start-asleep': return out(when + '. Windows was asleep or hibernated, not shut down.', r.stale ? 'Windows\' log stops here, but the disk was used after this date.' : '', 'Last good start ' + when + '. Windows was asleep or hibernated, not shut down.');
    case 'start-unread': return out('Could not read when Windows last started.', reason, 'Last start could not be read.');
    case 'updates-none': return out('No failed or unfinished updates found.', '', 'No failed or unfinished Windows updates found.');
    case 'updates-failed':
    case 'updates-failed-pending': {
      const on = day ? ' on ' + day : '';
      const text = pl(n, '1 update failed to install' + on + '.', n + ' updates failed to install' + on + '.');
      const note = pl(n, '1 Windows update failed to install' + on + '.', n + ' Windows updates failed to install' + on + '.');
      if (r.code === 'updates-failed') return out(text, '', note);
      return out(text, 'An update was also part-way through installing.', note + ' A Windows update was part-way through installing.');
    }
    case 'updates-pending': return out('An update was part-way through installing.', 'Windows had changes waiting for its next start.', 'A Windows update was part-way through installing.');
    case 'updates-unread': return out('Could not read the update history.', reason, 'Update history could not be read.');
    case 'files-damaged': return out('Windows\' own repair log reports damaged components.', 'Components are the parts Windows is built from.' + (day ? ' Recorded on ' + day + '.' : ''), ending('Windows\' own repair log reports damaged components.', day ? 'recorded ' + day : ''));
    case 'files-repaired': return out('Windows\' own repair log reports damage that was repaired.', day ? 'Recorded on ' + day + '.' : '', ending('Windows\' own repair log reports damage that was repaired.', day ? 'recorded ' + day : ''));
    case 'files-clean': return out('Windows\' own repair log reports no damage.', day ? 'Recorded on ' + day + '.' : '', ending('Windows\' own repair log reports no damage.', day ? 'recorded ' + day : ''));
    case 'files-no-record': return out('No file check is recorded in Windows\' repair log.');
    case 'files-hive': return out('Windows\' settings store is damaged.', 'This is the registry, where Windows keeps its settings.', 'Windows\' settings store (the registry) is damaged.');
    case 'files-missing': return out(pl(n, '1 file Windows needs to start is missing.', n + ' files Windows needs to start are missing.'));
    case 'files-unread': return out('Could not read Windows\' own repair log.', reason, 'Windows\' own repair log could not be read.');
    case 'packages-removed': {
      const timed = r.hours >= 0;
      const tail = timed ? ' ' + checkSpan(r.hours) + ' before the last shutdown.' : (day ? ' on ' + day + '.' : '.');
      const who = { cleanup: 'Removed by Windows\' automatic clean-up.', update: 'Removed by Windows Update.', manual: 'Removed by a program or by hand.' }[r.who] || '';
      return out(pl(n, '1 driver package was removed', n + ' driver packages were removed') + tail, who, pl(n, '1 driver package removed', n + ' driver packages removed') + tail);
    }
    case 'packages-none': return out('No driver packages were removed in the week before the last shutdown.');
    case 'packages-unread': return out('Could not read the driver install log.', reason, 'Driver install log could not be read.');
    case 'drivers-ok': return out('All files present.', r.total ? pl(r.total, '1 start-up driver checked.', r.total + ' start-up drivers checked.') : '', 'Start-up drivers: all files present.');
    case 'drivers-orphan': return out(pl(n, 'All files present. 1 start-up driver\'s installer package is no longer on the disk.', 'All files present. ' + n + ' start-up drivers\' installer packages are no longer on the disk.'), '', pl(n, 'Start-up drivers: all files present. 1 driver\'s installer package is no longer on the disk.', 'Start-up drivers: all files present. ' + n + ' drivers\' installer packages are no longer on the disk.'));
    case 'drivers-missing':
    case 'drivers-missing-late': {
      const more = r.n2 ? ' ' + pl(r.n2, '1 more has no installer package on the disk.', r.n2 + ' more have no installer package on the disk.') : '';
      if (r.code === 'drivers-missing') return out(pl(n, '1 start-up driver file is missing.', n + ' start-up driver files are missing.') + more, '', pl(n, 'Start-up drivers: 1 file missing.', 'Start-up drivers: ' + n + ' files missing.'));
      return out(pl(n, '1 start-up driver has no file on the disk.', n + ' start-up drivers have no file on the disk.') + more,
        pl(n, 'Windows is set to carry on starting without it. Often left behind by an uninstalled program.', 'Windows is set to carry on starting without them. Often left behind by an uninstalled program.'),
        pl(n, 'Start-up drivers: 1 has no file on the disk (Windows is set to start without it).', 'Start-up drivers: ' + n + ' have no file on the disk (Windows is set to start without them).'));
    }
    case 'drivers-filter': return out(pl(n, '1 filter driver that Windows is told to load is not on the disk.', n + ' filter drivers that Windows is told to load are not on the disk.'), '', pl(n, 'Start-up drivers: 1 listed filter driver is not on the disk.', 'Start-up drivers: ' + n + ' listed filter drivers are not on the disk.'));
    case 'drivers-unread': return out('Could not read the start-up drivers.', reason, 'Start-up drivers could not be read.');
    case 'blocked-none': return out('No entries found.', 'This is where Windows records drivers it refused to load.', 'Blocked-driver log: no entries.');
    case 'blocked-some': {
      const on = day ? ', ' + (n === 1 ? 'on ' : 'most recently on ') + day : '';
      return out(pl(n, 'Windows refused to load 1 driver' + on + '.', 'Windows refused to load ' + n + ' drivers' + on + '.'), '', pl(n, 'Blocked-driver log: 1 driver refused' + on + '.', 'Blocked-driver log: ' + n + ' drivers refused' + on + '.'));
    }
    case 'blocked-unread': return out('Could not read the blocked-driver log.', (reason ? reason + ' ' : '') + 'This is where Windows records drivers it refused to load.', 'Blocked-driver log could not be read.');
    case 'version-ok': return out('This PC is on ' + c.b + '. The customer\'s Windows is ' + c.c + '.', 'This PC\'s Windows is new enough to repair it.', 'Bench PC on ' + c.b + ', customer\'s Windows on ' + c.c + '.');
    case 'version-older': return out('This PC is on ' + c.b + '. The customer\'s Windows is ' + c.c + '.', 'Windows file repair is not available from this PC.', 'Bench PC on ' + c.b + ', customer\'s Windows on ' + c.c + '. Windows file repair not available from the bench.');
    case 'version-behind': return out('This PC is on ' + c.b + '. The customer\'s Windows is ' + c.c + '.', 'This PC is behind the customer\'s Windows on updates, so Windows file repair is not available from it.', 'Bench PC on ' + c.b + ', customer\'s Windows on ' + c.c + '. Bench PC is behind on updates, so Windows file repair is not available from it.');
    case 'version-unread': return out('Could not read the customer\'s Windows version.', reason, 'Windows version could not be read.');
    case 'restore-none': return out('None. There is nothing to roll back to.', '', 'No restore points on the disk.');
    case 'restore-some': return out(
      pl(n, '1 saved copy that System Restore may be able to use' + (day ? ', from ' + day : '') + '.', n + ' saved copies that System Restore may be able to use' + (day ? ', newest ' + day : '') + '.'),
      'System Restore can only be run at the laptop, from its recovery screen. ' + pl(n, 'It may belong to a backup program instead.', 'Some of these may belong to a backup program instead.'),
      pl(n, '1 saved copy (a possible restore point) on the disk' + (day ? ', from ' + day : '') + '.', n + ' saved copies (possible restore points) on the disk' + (day ? ', newest ' + day : '') + '.'));
    case 'restore-unread': return out('Could not read the restore points.', reason, 'Restore points could not be read.');
    default: return out('Could not read this.', '', 'Could not be read.');
  }
}

function checkVerdict(verdict, also) {
  if (verdict === 'likely') return { kind: 'likely', tone: 'ok', headline: 'A boot repair should help', sub: also ? 'The boot files are damaged. Other problems were found too, so the boot repair may not be the only fix needed.' : 'The boot files are damaged.' };
  if (verdict === 'unlikely') return { kind: 'unlikely', tone: 'warn', headline: 'A boot repair is unlikely to help', sub: 'The boot files look fine, so the fault is probably inside Windows.' };
  return { kind: 'unclear', tone: 'plain', headline: 'Could not tell if a boot repair will help', sub: 'The boot files could not be read. You can still run the boot repair.' };
}

// "Try next, in this order" (plan 5.2). Empty when the card is hidden.
// x: { verdict, also, rows (by id), gate, pendingXml, b, c, now }
function checkNext(x) {
  const o = x || {}; const rows = o.rows || {};
  if (o.verdict === 'likely' && !o.also) return [];
  const steps = [{ text: 'Copy the customer\'s data or take an image first', small: 'Do this before anything else. It is the only undo.' }];
  const rs = rows.restore || {};
  if (rs.code === 'restore-some') {
    const day = checkDay(rs.at, o.now);
    steps.push({ text: 'At the laptop, try System Restore from the recovery screen', small: rs.n === 1
      ? '1 saved copy is on the disk' + (day ? ', from ' + day : '') + '. If it is a restore point, the recovery screen will list it. It can\'t be run from the bench.'
      : rs.n + ' saved copies are on the disk' + (day ? ', newest ' + day : '') + '. If they are restore points, the recovery screen will list them. It can\'t be run from the bench.' });
  }
  const notLikely = o.verdict === 'unlikely' || o.verdict === 'unclear';
  if (notLikely) {
    steps.push({ text: 'At the laptop, open Startup Settings. Try Safe Mode, then "Disable driver signature enforcement"', small: 'That option lets Windows load drivers it does not trust, for one start only. If Windows starts that way, a driver is the fault.' });
    if (HAS_STARTUP_CHECK) steps.push({ text: 'If it starts, run the Start-up drivers check from the stick', small: 'It is on the Drivers tab. It lists the drivers Windows blocked or does not trust.' });
  }
  if (o.pendingXml === true) steps.push({ text: 'If an update was part-way through, Windows can be told to undo it', small: 'Only for a Windows that will not start, and only after an image. At the recovery screen\'s Command Prompt: DISM /Image:C:\\ /Cleanup-Image /RevertPendingActions. Check which letter Windows has there first.' });
  const fs = rows.files || {};
  if (notLikely || fs.state === 'check' || fs.state === 'problem') {
    if (o.gate === 'older') steps.push({ text: 'Repair Windows files from a PC with the same or newer Windows', small: 'This PC is on ' + o.b + ', so it can\'t repair a ' + o.c + ' install.' });
    else if (o.gate === 'behind') steps.push({ text: 'Repair Windows files from a PC with the same or newer Windows', small: 'This PC is behind on updates, so it can\'t repair this install.' });
    else steps.push({ text: 'Repair Windows files with DISM and SFC from a PC with the same or newer Windows', small: '' });
  }
  if (fs.code === 'files-hive') steps.push({ text: 'Windows\' settings store is damaged: plan for a reinstall, or a restore from an image', small: 'A boot repair or a file repair will not mend it.' });
  if (o.verdict === 'unlikely') steps.push({ text: 'At the laptop, check the firmware (BIOS) settings', small: 'The boot order, and that Secure Boot and UEFI mode have not been changed. The check can\'t see these from the bench.' });
  return steps;
}

function sizeWords(gb) {
  const v = Number(gb);
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v >= 1000) { const tb = Math.round(v / 100) / 10; return (tb % 1 === 0 ? tb.toFixed(0) : tb.toFixed(1)) + ' TB'; }
  return Math.round(v) + ' GB';
}

// What the page gets for a finished check. r: the engine's JSON; plan: the plan
// main holds (facts for the sub line, firmware, signer); extras: { now }.
function publicCheck(r, plan, extras) {
  const x = r && typeof r === 'object' ? r : {};
  const p = plan || {}; const f = p.facts || {}; const e = p.engine || {};
  const now = extras && typeof extras.now === 'number' ? extras.now : Date.now();
  // Rows by id: the first row with each id; anything else is ignored.
  const raw = {};
  (Array.isArray(x.rows) ? x.rows : []).slice(0, 32).forEach((row) => { const id = row && String(row.id); if (CHECK_CODES[id] && !raw[id]) raw[id] = row; });
  const rows = {};
  CHECK_ROWS.forEach((d) => { rows[d.id] = cleanCheckRow(d.id, raw[d.id]); });
  // The verdict comes from the boot files row only (plan 2.5).
  const bc = rows.boot.code;
  const kind = rows.boot.state === 'problem' ? 'likely' : (bc === 'boot-ok' || bc === 'boot-ok-leads' ? 'unlikely' : 'unclear');
  const also = kind === 'likely' && (rows.files.state === 'problem' || rows.drivers.state === 'problem');
  const vb = x.versions && x.versions.bench; const vc = x.versions && x.versions.customer;
  const sameFam = vb && vc && Number(vb.family) === Number(vc.family);
  const b = versionWords(vb, !sameFam); const c = versionWords(vc, !sameFam);
  const gate = CHECK_GATES.includes(String(x.gate)) ? String(x.gate) : 'unknown';
  const firmware = f.firmware || e.firmware;
  const ctx = { part: firmware === 'BIOS' ? 'active partition' : 'EFI partition', b, c, signer: firmware === 'UEFI' ? f.signer : '', now };
  const LABEL = { ok: 'OK', check: 'Check', problem: 'Problem', unread: 'Not read', note: 'Note' };
  const stopped = x.stopped === true;
  const outRows = CHECK_ROWS.map((d) => {
    const row = rows[d.id];
    const t = checkText(row, ctx);
    let note = t.note;
    if (row.state === 'unread' && row.reason === 'stopped') note = note + ' ' + CHECK_REASONS.stopped;
    return { id: d.id, name: d.name, state: row.state, text: t.text, small: t.small, names: row.names || [], note: LABEL[row.state] + ' · ' + note };
  });
  const verdict = checkVerdict(kind, also);
  const winWords = versionFull(vc) || f.winName || 'Windows';
  const L = /^[C-WYZ]$/.test(String(f.letter || e.winLetter || '')) ? String(f.letter || e.winLetter) : '';
  const drive = [f.model || 'Unnamed drive', sizeWords(f.sizeGB)].filter(Boolean).join(' ');
  const bus = f.bus === 'USB' ? 'USB caddy' : (f.bus || '');
  const sub = [winWords + (L ? ' on ' + L + ':' : ''), drive, bus].filter(Boolean).join(' · ');
  const opening = 'Checked ' + winWords + ' on a ' + drive + ', on the bench with the drive connected to a bench PC. The disk was only read.' + (stopped ? ' The check was stopped before it finished.' : '');
  const limited = Array.isArray(x.limited) ? [...new Set(x.limited.map(String).filter((id) => CHECK_CODES[id]))].length : 0;
  return {
    verdict,
    sub,
    rows: outRows,
    next: checkNext({ verdict: kind, also, rows, gate, pendingXml: x.pendingXml === true, b, c, now }),
    versions: { bench: versionFull(vb), customer: versionFull(vc) },
    fileRepair: { shown: false },
    noteLines: { opening, verdict: verdict.headline + '.', verdictSub: verdict.sub, closing: 'Nothing was changed on the disk.' },
    stopped,
    stoppedText: stopped ? 'Stopped. This is what was read before the stop.' : '',
    limited,
    // For main's log only (never sent to the page): see checkLog.
    _log: { verdict: kind, why: kind === 'likely' ? bc : (kind === 'unlikely' ? 'boot-fine' : 'boot-unread'), rows, gate, stopped, limited, build: clampInt(vc && vc.build, 0, 999999, 0) },
  };
}

// The log line's fields for a finished check: codes and counts only.
function checkLog(pub) {
  const l = (pub && pub._log) || {};
  const rows = l.rows || {};
  const letters = { ok: 'o', check: 'c', problem: 'p', unread: 'u', note: 'n' };
  const st = CHECK_ROWS.map((d) => (rows[d.id] ? letters[rows[d.id].state] || 'u' : 'u'));
  const count = (s) => st.filter((ch) => ch === s).length;
  return { verdict: l.verdict, why: l.why, states: st.join(''), oks: count('o'), leads: count('c'), problems: count('p'), unread: count('u'), limited: l.limited || 0, gate: l.gate, stopped: !!l.stopped };
}

// The small launcher placed next to TM Toolset.exe so it is easy to find from a
// rescue system. It only calls the real TM-BootFix.cmd inside the app folder.
const LAUNCHER_TAG = 'rem TM Toolset boot repair launcher';
function launcherCmd() {
  return [
    '@echo off',
    LAUNCHER_TAG + ' (made by TM Toolset; safe to delete).',
    'setlocal EnableExtensions',
    'set "TMBF=%~dp0resources\\app\\src\\main\\bootrepair\\TM-BootFix.cmd"',
    'if not exist "%TMBF%" set "TMBF=%~dp0resources\\app.asar.unpacked\\src\\main\\bootrepair\\TM-BootFix.cmd"',
    'if not exist "%TMBF%" goto missing',
    'call "%TMBF%" %*',
    'exit /b %errorlevel%',
    ':missing',
    'echo The boot repair files were not found inside the TM Toolset folder.',
    'echo Update TM Toolset on this stick, then try again.',
    'pause',
    'exit /b 1',
    '',
  ].join('\r\n');
}

// drvload.ps1's answer, cleaned for the page: family names and INF file names only.
// Returns { ok: true, data } or { ok: false, code, probe }.
const INF_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.()+-]{0,79}\.inf$/i;
function cleanDrvload(r) {
  const x = r && typeof r === 'object' ? r : {};
  if (x.ok !== true || x.probe !== 'ok') return { ok: false, code: 'drivers-failed', probe: x.probe === 'ok' ? 'ok' : 'none', why: /^[a-z-]{1,20}$/.test(String(x.code || '')) ? String(x.code) : 'error' };
  const fam = (f) => (Object.prototype.hasOwnProperty.call(DRIVER_FAMILY_NAMES, String(f)) ? String(f) : 'other');
  const rows = (a) => (Array.isArray(a) ? a : (a && typeof a === 'object' ? [a] : [])).slice(0, 32)
    .filter((y) => y && INF_NAME.test(String(y.inf || '')))
    .map((y) => ({ family: DRIVER_FAMILY_NAMES[fam(y.family)], id: fam(y.family), inf: String(y.inf) }));
  const matched = rows(x.matched);
  const loaded = rows(x.loaded);
  const failed = rows(x.failed);
  const ids = [...new Set(loaded.map((y) => y.id))];
  const n = (v) => (Number.isInteger(v) && v >= 0 && v < 1000 ? v : 0);
  return {
    ok: true,
    data: {
      probe: 'ok',
      matched: matched.length,
      families: [...new Set(loaded.map((y) => y.family))],
      loaded: loaded.map((y) => ({ family: y.family, inf: y.inf })),
      failed: failed.map((y) => ({ family: y.family, inf: y.inf })),
    },
    log: { probe: 'ok', matched: matched.length, loaded: loaded.length, companions: n(x.companions), failed: failed.length + n(x.companionsFailed), families: ids.length ? ids.sort().join('-') : 'none' },
  };
}

module.exports = {
  TTL_MS, MESSAGES, WARNINGS, SKIPPED, PROTECTED, LAUNCHER_TAG, LETTER_DETAIL, HEALTH_STATES, RECOVERY, RECOVERY_NEXT,
  validIdent, identKey, makeStore, messageFor, letterDetail, letterHow, warningText, formatPhrase, phraseMatches,
  cleanHealth, cleanHint, worseHealth, healthWarning, healthConfirm, confirmDetail, recoveryState,
  logDetail, parseProgress, isWinPE, publicScan, buildPlan, engineArgs, bcdbootArgs, launcherCmd,
  GUID, VOLPATH, TEMP_LETTER,
  DRIVERS_PROBE_NONE, DRIVERS_BOOT_BUSY, DRIVERS_CONFIRM, DRIVER_FAMILY_NAMES, cleanDrvload,
  CHECK_ROWS, CHECK_CODES, CHECK_REASONS, CHECK_MESSAGES, HAS_STARTUP_CHECK,
  checkMessage, cleanCheckRow, checkText, checkVerdict, checkNext, publicCheck, checkLog, checkDay, checkWhen, checkSpan, versionWords,
};
