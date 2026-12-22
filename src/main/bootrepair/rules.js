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
  // Repair Windows files (bench; changes the customer's disk). Design 5.1, word for word.
  'no-check': 'That check is out of date. Press Check this Windows again, then choose Repair Windows files.',
  'files-bench-only': 'Windows file repair only works on a bench PC. It can\'t run from the rescue stick.',
  'older-windows': 'This PC\'s Windows is older than the customer\'s. Update this PC first.',
  'behind-updates': 'This PC is behind the customer\'s Windows on updates. Update this PC first.',
  'win-too-old': 'Windows file repair only works for Windows 10 and Windows 11.',
  'version-unknown': 'The customer\'s Windows version could not be read, so Windows file repair is not offered.',
  'drive-failing': 'This drive is failing, and an hour of repairs could finish it off. Copy the customer\'s data off it instead.',
  'bitlocker-busy': 'BitLocker is still encrypting or decrypting this drive. Windows file repair can\'t run until that has finished.',
  'hibernated': 'Windows on this disk was left hibernated, or shut down with Fast Start-up. Changing its files now could damage it when it wakes, so Windows file repair is not offered.',
  'hibernate-unsure': 'TM Toolset could not tell whether Windows on this disk was left hibernated. Changing its files while it is could damage it, so Windows file repair is not offered.',
  'dirty-volume': 'Windows has marked this disk as needing a disk check (chkdsk) first. Windows file repair is not offered until that is done.',
  'low-space-disk': 'The customer\'s Windows partition has less than 4 GB free, which is too little for a file repair.',
  'low-space-bench': 'This PC\'s own drive has less than 4 GB free, which is too little for a file repair. Free some space on this PC.',
  'no-dism': 'A Windows tool this needs (DISM or SFC) is missing from this PC.',
  'no-sfc': 'A Windows tool this needs (DISM or SFC) is missing from this PC.',
  'no-iso': 'There is no matching Windows ISO in the installer library. It needs {need}, {arch}. Add one on the Boot drive tab, then check again.',
  'iso-missing': 'The Windows ISO is no longer in the installer library. Nothing was changed. Check again.',
  'iso-on-target': 'The Windows ISO is on the customer\'s own disk, so it was not used. Nothing was changed.',
  'iso-no-mount': 'Windows could not open that ISO. It may be damaged: download it again on the Boot drive tab, then check again. Nothing was changed.',
  'iso-linked': 'The installer library reaches that ISO through a linked folder, so TM Toolset can\'t be sure it isn\'t on the customer\'s own disk. Nothing was changed. Keep the ISO in the installer library itself, then check again.',
  'no-image-file': 'That ISO has no Windows image in it, so it can\'t be used. Nothing was changed.',
  'split-image': 'That ISO holds a split Windows image, which can\'t be used for repairs. Nothing was changed. Add a standard Microsoft ISO.',
  'no-source-edition': 'That ISO does not hold the customer\'s edition of Windows ({edition}). Nothing was changed. Add an ISO that does.',
  'check-incomplete': 'The check was stopped before it finished, so Windows file repair is not offered. Press Look again, then check this Windows again.',
  'files-failed': 'Windows file repair could not start. Nothing on the customer\'s disk was changed. Press Look again, then check this Windows again.',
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
// Repair Windows files adds stage..lang (after build) and mins (before ms): outcome
// codes, counts and minutes only, never a path, an ISO name or the tools' own words.
const LOG_KEYS = ['mode', 'code', 'detail', 'how', 'recovery', 'health', 'smart', 'failing', 'disk', 'build',
  'stage', 'dism', 'sfc', 'found', 'fixed', 'cannot', 'repaired', 'iso', 'level', 'lang',
  'kind', 'firmware', 'cert', 'installs', 'offered', 'skipped', 'protected', 'files', 'bytes', 'exit', 'verified', 'fresh', 'api',
  'verdict', 'why', 'states', 'oks', 'leads', 'problems', 'unread', 'limited', 'gate', 'stopped', 'hives', 'folders', 'left',
  'probe', 'matched', 'loaded', 'companions', 'failed', 'families', 'mins', 'ms'];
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
    if (s === '#iso-mounted') return { marker: 'iso-mounted' };
    if (s === '#iso-released') return { marker: 'iso-released' };
    // Repair Windows files: the process id of DISM or SFC once started, and that it ended.
    m = /^#tool ([1-9]\d{0,9})$/.exec(s);
    if (m && Number(m[1]) <= 4294967295) return { marker: 'tool', pid: Number(m[1]) };
    if (s === '#tool-done') return { marker: 'tool-done' };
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
  if (!['run', 'format', 'check', 'repairfiles'].includes(mode)) throw new Error('bad mode');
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
  a.push('-Fresh', x.fresh && mode !== 'check' && mode !== 'repairfiles' ? '1' : '0', '-Bench', e.bench === '0' ? '0' : '1', '-SameAsWin', e.sameAsWin === '1' ? '1' : '0');
  const letters = String(x.appLetters || '');
  if (letters && !/^[A-Z](,[A-Z])*$/.test(letters)) throw new Error('bad letters');
  if (letters) a.push('-AppLetter', letters);
  if (!/^[A-Za-z]:\\[^"*?<>|]*$/.test(String(x.backupRoot || ''))) throw new Error('bad backup folder');
  a.push('-BackupRoot', x.backupRoot);
  // The engine accepts only a drive path here; an absolute POSIX path is let through so the tests can run off Windows.
  if (x.cancelFile) { if (!/^(?:[A-Za-z]:\\|\/)[^"*?<>|]*$/.test(String(x.cancelFile))) throw new Error('bad cancel file'); a.push('-CancelFile', x.cancelFile); }
  // Repair Windows files: Stop needs the cancel file, and the ISO main chose from
  // its own library lookup (never from the page). The engine checks both again.
  if (mode === 'repairfiles') {
    if (!x.cancelFile) throw new Error('bad cancel file');
    if (!isoPathOk(x.isoPath)) throw new Error('bad iso');
    a.push('-IsoPath', String(x.isoPath));
  }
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

// Whether "Try next" has a Repair Windows files line (and so whether the button is
// drawn): the card is shown and the verdict is not likely, or the files row found
// something.
function filesStepWanted(verdict, rows) {
  const r = rows || {};
  if (verdict === 'likely' && !(r.files && r.files.state === 'problem') && !(r.drivers && r.drivers.state === 'problem')) return false;
  const fs = r.files || {};
  return verdict === 'unlikely' || verdict === 'unclear' || fs.state === 'check' || fs.state === 'problem';
}

// "Try next, in this order" (plan 5.2). Empty when the card is hidden.
// x: { verdict, also, rows (by id), gate, pendingXml, b, c, now, files, need }
// files: main's availability for Repair Windows files (filesAvailability), when it
// worked one out; need: the customer's version in words, for the no-ISO line.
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
  if (filesStepWanted(o.verdict, rows)) {
    const older = { text: 'Repair Windows files from a PC with the same or newer Windows', small: 'This PC is on ' + o.b + ', so it can\'t repair a ' + o.c + ' install.' };
    const behind = { text: 'Repair Windows files from a PC with the same or newer Windows', small: 'This PC is behind on updates, so it can\'t repair this install.' };
    const generic = { text: 'Repair Windows files with DISM and SFC from a PC with the same or newer Windows', small: '' };
    const fr = HAS_FILE_REPAIR && o.files && typeof o.files === 'object' ? o.files : null;
    if (!fr) {
      // Stage 1 only (or the feature switched off): today's three lines.
      if (o.gate === 'older') steps.push(older);
      else if (o.gate === 'behind') steps.push(behind);
      else steps.push(generic);
    } else {
      const code = String(fr.code || '');
      if (code === '') steps.push({ text: 'Repair Windows files', small: 'Use the button below. It changes the customer\'s disk, so take the image first.' });
      else if (code === 'older-windows') steps.push(older);
      else if (code === 'behind-updates') steps.push(behind);
      else if (code === 'no-iso') steps.push({ text: 'Add a matching Windows ISO to the installer library, then repair Windows files', small: 'It needs ' + (o.need || 'the same Windows version as the customer\'s') + '. Add it on the Boot drive tab, then check again.' });
      else if (['win-too-old', 'version-unknown', 'arch-unsupported', 'check-incomplete'].includes(code)) steps.push(generic);
      else steps.push({ text: 'Repair Windows files', small: 'It isn\'t available for this disk at the moment. The reason is under the button below.' });
    }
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
  // Repair Windows files: main's availability (filesAvailability), when it worked one out.
  const av = HAS_FILE_REPAIR && extras && extras.files && typeof extras.files === 'object' ? extras.files : null;
  const cust = cleanVersion(vc);
  const next = checkNext({ verdict: kind, also, rows, gate, pendingXml: x.pendingXml === true, b, c, now, files: av, need: versionFull(cust) });
  const shown = !!av && filesStepWanted(kind, rows) && next.length > 0;
  const fileRepair = av
    ? filesPublic(av, { shown, rec: { facts: f, engine: e, versions: { customer: cust }, bitlocker: !!(p.public && Array.isArray(p.public.warnings) && p.public.warnings.some((w) => w && w.id === 'bitlocker-recovery')) } })
    : { shown: false };
  const closing = extras && extras.repaired === true
    ? 'The check itself changed nothing. A Windows file repair was run on this disk earlier: see its own note.'
    : 'Nothing was changed on the disk.';
  return {
    verdict,
    sub,
    rows: outRows,
    next,
    versions: { bench: versionFull(vb), customer: versionFull(vc) },
    fileRepair,
    noteLines: { opening, verdict: verdict.headline + '.', verdictSub: verdict.sub, closing },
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

// ===== Repair Windows files: sentences and notes (MAIN) =====
// Stage 3 of Check this Windows (bench only; it changes the customer's disk).
// Main decides whether the button is offered (filesAvailability), picks the ISO
// from the installer library (matchIso) and builds every sentence the page and
// the ticket note show from the engine's fixed codes (publicFiles). Nothing the
// tools printed reaches a sentence: their last lines go only to "Show what
// Windows said", cleaned of paths, and never to a log or a note.
// HAS_FILE_REPAIR switches the whole feature off in one place (design D2: it
// must be false in any build that goes to the fleet before bench part C passes).
const HAS_FILE_REPAIR = true;
const EDITION_NAME = { Core: 'Home', CoreSingleLanguage: 'Home', Professional: 'Pro', Education: 'Education', Enterprise: 'Enterprise', ProfessionalWorkstation: 'Pro' };
// 26300 -> 26H2 follows the sample; it is a guess until the bench (42d).
const BUILD_NAME = { 19044: '21H2', 19045: '22H2', 22621: '22H2', 22631: '23H2', 26100: '24H2', 26200: '25H2', 26300: '26H2' };
const ARCH_WORDS = { x64: '64-bit', arm64: 'Arm', x86: '32-bit' };
const ARCHES = ['x64', 'arm64', 'x86'];
const FILES_MIN_GB = 4;
const ISO_LANG = /^[a-z]{2}-[A-Z]{2}$/;

// The engine's version facts, rebuilt from whitelists (null when there are none).
function cleanVersion(v) {
  if (!v || typeof v !== 'object') return null;
  const s = (x, re) => (re.test(String(x == null ? '' : x)) ? String(x) : '');
  return {
    family: [10, 11].includes(Number(v.family)) ? Number(v.family) : 0,
    name: s(v.name, VERSION_NAME),
    build: clampInt(v.build, 0, 999999, 0),
    ubr: clampInt(v.ubr, -1, 999999, -1),
    arch: ARCHES.includes(String(v.arch)) ? String(v.arch) : '',
    edition: s(v.edition, /^[A-Za-z0-9]{1,40}$/),
    lang: s(v.lang, /^[0-9A-Fa-f]{4}$/).toUpperCase(),
  };
}

// Builds that take the same repair files (a guess until bench 16 / 42d).
function isoFamily(build) {
  const b = clampInt(build, 0, 999999, 0);
  if (b >= 19041 && b <= 19045) return 19041;
  if (b === 22621 || b === 22631) return 22621;
  if (b === 26100 || b === 26200 || b === 26300) return 26100;
  return b;
}
function isoWords(info) {
  const b = clampInt(info && info.build, 0, 999999, 0);
  return 'Windows ' + (b >= 22000 ? 11 : 10) + ' ' + (BUILD_NAME[b] || 'build ' + b);
}
// The customer's InstallLanguage (hex LCID) as the library's language tag.
function langOf(code) {
  const c = String(code == null ? '' : code).toUpperCase();
  return c === '0809' ? 'en-GB' : (c === '0409' ? 'en-US' : '');
}

// The best ISO in the installer library for the customer's Windows, or null.
// lib: { ok, list: [{ file, size, info, verified, path }] } (main's own lookup;
// listEntries leaves info out when a file's size has changed since it was checked).
// The engine chooses the image index inside it after mounting.
function matchIso(lib, cust) {
  const c = cleanVersion(cust);
  if (!lib || lib.ok !== true || !Array.isArray(lib.list) || !c || !c.build || !c.arch) return null;
  const want = EDITION_NAME[c.edition] || c.edition;
  const cu = c.ubr >= 0 ? c.ubr : 0;
  const cands = [];
  for (const r of lib.list.slice(0, 500)) {
    if (!r || typeof r !== 'object' || !r.info || typeof r.info !== 'object') continue;
    const i = r.info;
    const ib = clampInt(i.build, 0, 999999, 0);
    if (!ib || String(i.arch) !== c.arch || isoFamily(ib) !== isoFamily(c.build)) continue;
    if (!/\.(wim|esd)$/i.test(String(i.imageFile || ''))) continue;
    const eds = Array.isArray(i.editions) ? i.editions.map(String) : [];
    if (eds.length && !eds.includes(want)) continue;
    if (typeof r.file !== 'string' || !r.file || !Number.isSafeInteger(r.size) || r.size <= 0) continue;
    cands.push({ r, ib, iu: clampInt(i.ubr, 0, 999999, 0), lang: ISO_LANG.test(String(i.lang || '')) ? String(i.lang) : '' });
  }
  if (!cands.length) return null;
  cands.sort((x, y) => {
    const ex = x.ib === c.build ? 0 : 1; const ey = y.ib === c.build ? 0 : 1;
    if (ex !== ey) return ex - ey;
    const dx = Math.abs(x.iu - cu); const dy = Math.abs(y.iu - cu);
    if (dx !== dy) return dx - dy;
    if (x.iu !== y.iu) return y.iu - x.iu;
    const vx = x.r.verified === true ? 0 : 1; const vy = y.r.verified === true ? 0 : 1;
    if (vx !== vy) return vx - vy;
    return x.r.file < y.r.file ? -1 : (x.r.file > y.r.file ? 1 : 0);
  });
  const b = cands[0];
  const cl = langOf(c.lang);
  return {
    file: b.r.file, size: b.r.size, verified: b.r.verified === true,
    // Main only: never sent to the page.
    path: typeof b.r.path === 'string' ? b.r.path : '',
    info: { build: b.ib, ubr: b.iu, lang: b.lang, arch: c.arch, imageFile: String(b.r.info.imageFile) },
    sameLevel: b.ib === c.build && b.iu === c.ubr,
    sameLang: cl && b.lang ? cl === b.lang : null,
  };
}

// Is Repair Windows files available for this check record? The first refusal, in
// the design's order (4.3; rows 2, 5 and 12 are the engine's own). rec: main's check
// record ({ mode, health, gate, versions: { bench, customer }, sys (cleanFacts),
// stopped }). lib: main's library lookup. Returns { code, iso, sameLevel, sameLang }
// where code '' means available.
function filesAvailability(rec, lib) {
  const r = rec && typeof rec === 'object' ? rec : {};
  const sys = r.sys && typeof r.sys === 'object' ? r.sys : null;
  const vers = r.versions && typeof r.versions === 'object' ? r.versions : {};
  const cust = cleanVersion(vers.customer); const bench = cleanVersion(vers.bench);
  const out = (code, iso) => ({ code, iso: iso || null, sameLevel: iso ? iso.sameLevel : false, sameLang: iso ? iso.sameLang : null });
  const low = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < FILES_MIN_GB;
  if (r.stopped === true || !sys || sys.budget === 'out' || !cust) return out('check-incomplete');
  if (r.mode !== 'bench') return out('files-bench-only');
  if (sys.conversion !== 'none' && sys.conversion !== 'off') return out('bitlocker-busy');
  if (r.health === 'failing') return out('drive-failing');
  if (bench && bench.arch && cust.arch && bench.arch !== cust.arch) return out('arch-unsupported');
  const gate = String(r.gate || '');
  if (gate !== 'ok') return out({ older: 'older-windows', behind: 'behind-updates', 'too-old': 'win-too-old' }[gate] || 'version-unknown');
  if (sys.hibernated === 'yes') return out('hibernated');
  if (sys.hibernated !== 'no') return out('hibernate-unsure');
  if (sys.dirty === 'yes') return out('dirty-volume');
  if (low(sys.freeGB)) return out('low-space-disk');
  if (low(sys.benchFreeGB)) return out('low-space-bench');
  if (sys.dism === false) return out('no-dism');
  if (sys.sfc === false) return out('no-sfc');
  const iso = matchIso(lib, vers.customer);
  if (!iso) return out('no-iso');
  // The library on the customer's own Windows drive (design 4.3: fail closed).
  const wl = String((r.engine && r.engine.winLetter) || '').toUpperCase();
  if (wl && String(iso.path || '').slice(0, 1).toUpperCase() === wl) return out('iso-on-target');
  return out('', iso);
}

// Where a Repair Windows files refusal needs words of its own (the shared
// MESSAGES sentence is about boot files or the check).
const FILES_MESSAGES = {
  busy: CHECK_MESSAGES.busy,
  timeout: 'Windows file repair took too long to start and was stopped before it changed anything. Nothing on the customer\'s disk was changed. Press Look again, then check this Windows again.',
  'check-no-temp': 'This PC has nowhere safe to keep the repair\'s working files, so Windows file repair was not started. Nothing was changed.',
  'source-missing': 'The Windows folder on that drive is incomplete, so Windows file repair can\'t run on it. Nothing was changed.',
  'engine-error': MESSAGES['files-failed'],
  // Main itself failed after the disk was being changed (no card could be built).
  'files-lost': 'Windows file repair stopped unexpectedly, and files on the customer\'s disk may have been changed. Press Look again, then check this Windows before trying anything else on this disk.',
};
// The sentence for a Repair Windows files refusal, with the no-ISO and edition
// fill-ins from the check record. A code with no sentence gets files-failed.
function filesMessage(code, rec) {
  const c = String(code || '');
  let m = FILES_MESSAGES[c] || MESSAGES[c] || MESSAGES['files-failed'];
  const cust = cleanVersion(rec && rec.versions && rec.versions.customer);
  if (c === 'no-iso') m = m.replace('{need}', versionFull(cust) || 'the same Windows version as the customer\'s').replace('{arch}', ARCH_WORDS[cust && cust.arch] || 'the same processor type');
  if (c === 'no-source-edition') m = m.replace('{edition}', (cust && EDITION_NAME[cust.edition]) || 'this edition');
  return m;
}

// The words about the disk that the question, main's dialog and the note share.
function filesWords(rec) {
  const r = rec && typeof rec === 'object' ? rec : {};
  const f = r.facts || {}; const e = r.engine || {};
  const cust = cleanVersion(r.versions && r.versions.customer);
  const lt = String(f.letter || e.winLetter || '');
  const model = cleanShown(f.model);
  return {
    winWords: versionFull(cust) || cleanShown(f.winName) || 'Windows',
    L: WIN_LETTER.test(lt) ? lt : '',
    model,
    drive: [model || 'Unnamed drive', sizeWords(f.sizeGB)].filter(Boolean).join(' '),
    sizeGB: f.sizeGB,
    bus: cleanShown(f.bus),
    disk: Number.isInteger(e.diskNumber) ? e.diskNumber : -1,
  };
}

const LEVEL_WARN = 'This ISO isn\'t at the same update level as the customer\'s Windows, so Windows may say it couldn\'t find the repair files.';
const LANG_WARN = 'This ISO isn\'t in the same language as the customer\'s Windows, so Windows may say it couldn\'t find the repair files.';
// The in-page question (sample frame 1). Every string is shown with textContent.
function filesAsk(rec, av) {
  const w = filesWords(rec); const a = av || {};
  return {
    title: 'Repair Windows files?',
    message: 'This runs Windows\' own file repair against ' + w.winWords + (w.L ? ' on ' + w.L + ':' : '') + ' (' + w.drive + (w.bus === 'USB' ? ', in the USB caddy' : '') + '). First DISM mends the store of Windows parts, then SFC puts back damaged system files. It changes the customer\'s disk and can take an hour.',
    tick: 'I have an image or a copy of the customer\'s data.',
    tickSmall: 'That is the only undo.',
    isoLine: a.iso && a.iso.info ? 'Repair files come from a matching Windows ISO in the installer library. Found: ' + isoWords(a.iso.info) + '.' : '',
    warn: !a.sameLevel ? LEVEL_WARN : (a.sameLang === false ? LANG_WARN : ''),
    bitlocker: rec && rec.bitlocker === true ? WARNINGS['bitlocker-recovery'] : '',
    cancel: 'Cancel',
    ok: 'Repair Windows files',
  };
}

// fileRepair in the check result: whether the button is drawn, and if so whether
// it works or why not. ctx: { shown, rec }.
function filesPublic(av, ctx) {
  const a = av || {}; const x = ctx || {};
  const code = String(a.code || '');
  const shown = HAS_FILE_REPAIR && x.shown === true;
  const available = shown && code === '';
  const reason = code ? filesMessage(code, x.rec) : '';
  return {
    shown, available, why: code, reason,
    source: available && a.iso && a.iso.info ? isoWords(a.iso.info) : '',
    note: available || !code ? '' : 'Not available. ' + reason,
    ask: available ? filesAsk(x.rec, a) : null,
  };
}

// Main's own dialog, the one that counts (design 5.4).
function filesConfirm(rec) {
  const w = filesWords(rec);
  return {
    message: 'Repair Windows files on disk ' + w.disk + '?',
    detail: (w.model || 'Unnamed drive') + ', ' + gbText(w.sizeGB) + '\n' + w.winWords + (w.L ? ' on ' + w.L + ':' : '') + '\n\nDISM and then SFC will change files on this disk. It can take an hour and should not be interrupted: keep this PC on mains power and leave the drive connected. The only undo is an image or a copy of the customer\'s data.',
    ok: 'Repair Windows files',
    tick: 'I have an image or a copy of the customer\'s data',
  };
}

// Every drive path (C:\...) and network path (\\...) is replaced, from where it
// starts to the end of its line: a folder name can hold spaces (a user's own
// name), so there is no safe place to end it sooner.
function scrubPaths(s) {
  return String(s).replace(/[A-Za-z]:\\[^\n]*/g, '[path]').replace(/\\\\[^\n]*/g, '[path]');
}
// The tools' last lines for "Show what Windows said": printable ASCII, no paths.
function filesTail(s) {
  return scrubPaths(String(s == null ? '' : s).replace(/[^\x09\x0A\x20-\x7E]/g, ' ')).slice(0, 2000);
}

const NOT_KNOWN = 'The state of Windows on the disk is not known.';
const TIMED_OUT = 'It was still running after 3 hours and was stopped. ' + NOT_KNOWN;
const LOST = 'TM Toolset lost track of it before it finished. ' + NOT_KNOWN;
// outcome -> [text, small, pill label, pill tone]
const DISM_ROWS = {
  clean: ['Windows found no damage in its store of parts.', '', 'No damage', 'ok'],
  finished: ['Windows finished, but TM Toolset couldn\'t read how much it found or repaired.', '', 'Finished', 'flat'],
  'no-source': ['Windows couldn\'t find the repair files it needed in the ISO.', 'This is common when the ISO isn\'t at the same update level or language as the customer\'s Windows.', 'No repair files', 'warn'],
  unfixed: ['Windows says its store of parts is damaged and couldn\'t mend it.', '', 'Not repaired', 'bad'],
  unserviceable: ['Windows says this install can\'t be repaired this way.', '', 'Can\'t be repaired', 'bad'],
  version: ['This PC\'s repair tools are too old for the customer\'s Windows. Update this PC, then try again.', '', 'Tools too old', 'bad'],
  'io-error': ['The drive gave read or write errors. Stop, and check the drive\'s health before anything else.', '', 'Drive errors', 'bad'],
  'disk-full': ['A disk ran out of space.', '', 'Out of space', 'bad'],
  failed: ['Windows\' repair stopped with an error.', '', 'Failed', 'bad'],
  timeout: [TIMED_OUT, '', 'Timed out', 'bad'],
  ended: [LOST, '', 'Not known', 'bad'],
  'not-run': ['Not run.', '', 'Not run', 'flat'],
};
const SFC_ROWS = {
  clean: ['Windows found no damaged system files.', 'No damage', 'ok'],
  fixed: ['Windows found damaged system files and repaired them.', 'Repaired', 'ok'],
  pending: ['Windows wouldn\'t check system files because an update is part-way through on this disk.', 'Update pending', 'warn'],
  failed: ['Windows couldn\'t run the check.', 'Failed', 'bad'],
  unknown: ['It ran, but TM Toolset couldn\'t read what it found.', 'Not read', 'flat'],
  timeout: [TIMED_OUT, 'Timed out', 'bad'],
  'not-run': ['Not run, because of how the first step ended.', 'Not run', 'flat'],
  stopped: ['Not run, because you stopped it after DISM.', 'Not run', 'flat'],
  ended: [LOST, 'Not known', 'bad'],
};
const count0 = (v) => clampInt(v, -1, 99999, -1);
// DISM outcomes after which SFC runs (the engine's rule, step 5).
const SFC_AFTER = ['clean', 'repaired', 'partly', 'finished', 'no-source'];
// SFC was skipped because the engine's drive check between the two tools failed
// (review A3): DISM ended normally, so the reason is the drive, not DISM.
function sfcSkipped(code) {
  if (code === 'bitlocker-locked' || code === 'bitlocker-busy') return 'Not run, because the drive\'s BitLocker state couldn\'t be confirmed as safe after the first step.';
  if (code === 'engine-error') return 'Not run, because TM Toolset hit a problem after the first step.';
  return 'Not run, because the drive couldn\'t be confirmed as the same one after the first step.';
}

function dismRow(d) {
  const outcome = Object.prototype.hasOwnProperty.call(DISM_ROWS, String(d.outcome)) || d.outcome === 'repaired' || d.outcome === 'partly' ? String(d.outcome) : 'failed';
  const n = count0(d.found); const m = count0(d.fixed);
  const pl = (k) => (k === 1 ? '1 damaged part' : k + ' damaged parts');
  if (outcome === 'repaired') {
    const text = n === 1 ? 'Windows found 1 damaged part and repaired it.' : (n > 1 ? 'Windows found ' + n + ' damaged parts and repaired all of them.' : 'Windows found damaged parts and repaired all of them.');
    return { text, small: '', pill: ['Repaired', 'ok'] };
  }
  if (outcome === 'partly') {
    if (n > 0 && m > 0) return { text: 'Windows found ' + pl(n) + ' and repaired ' + m + '.', small: '', pill: ['Partly repaired', 'warn'] };
    if (n > 0 && m === 0) return { text: 'Windows found ' + pl(n) + ' and couldn\'t repair ' + (n === 1 ? 'it' : 'any of them') + '.', small: '', pill: ['Not repaired', 'bad'] };
    return { text: 'Windows found damaged parts and repaired some of them.', small: '', pill: ['Partly repaired', 'warn'] };
  }
  const r = DISM_ROWS[outcome];
  return { text: r[0], small: r[1], pill: [r[2], r[3]] };
}
function sfcRow(s) {
  const outcome = Object.prototype.hasOwnProperty.call(SFC_ROWS, String(s.outcome)) || s.outcome === 'unfixed' ? String(s.outcome) : 'unknown';
  if (outcome === 'unfixed') {
    const n = count0(s.cannot);
    return { text: 'Windows found damaged system files and couldn\'t repair ' + (n > 0 ? n : 'some') + ' of them.', small: '', pill: ['Not repaired', 'bad'] };
  }
  const r = SFC_ROWS[outcome];
  return { text: r[0], small: '', pill: [r[1], r[2]] };
}

// The result card, its "Show what Windows said" text and its ticket note, for a
// run that may have changed the disk (wrote). clean: the engine's answer through
// cleanFilesResult; null only with opts.ended ('dism' or 'sfc': the engine was
// killed or answered nothing while that tool was running; main knows nothing
// else). opts.dismMins / opts.sfcMins: main's own minutes for an ended run (-1:
// not known). opts.lingering: the engine was lost (not ended by main) while a
// tool may still be running. Returns { card, tail, noteLines, wrote, stopped };
// no paths, no file names, no raw codes.
function publicFiles(clean, rec, av, opts) {
  const o = opts || {}; const a = av || {};
  const w = filesWords(rec);
  const cust = cleanVersion(rec && rec.versions && rec.versions.customer);
  let x;
  if (o.ended === 'dism' || o.ended === 'sfc') {
    const atSfc = o.ended === 'sfc';
    const info = a.iso && a.iso.info ? a.iso.info : null;
    x = {
      ok: false, code: 'ended',
      dism: { ran: true, outcome: atSfc ? 'finished' : 'ended', found: -1, fixed: -1, mins: clampInt(o.dismMins, -1, 999, -1) },
      sfc: { ran: atSfc, outcome: atSfc ? 'ended' : 'not-run', cannot: -1, repaired: -1, mins: clampInt(o.sfcMins, -1, 999, -1) },
      iso: info ? { build: info.build, ubr: info.ubr, lang: info.lang, sameLevel: a.sameLevel === true } : { build: 0, ubr: 0, lang: '', sameLevel: false },
      stopped: false, tail: { dism: '', sfc: '' },
    };
  } else {
    x = clean && typeof clean === 'object' ? clean : {};
  }
  const d = x.dism && typeof x.dism === 'object' ? x.dism : {};
  const s = x.sfc && typeof x.sfc === 'object' ? x.sfc : {};
  const iso = x.iso && typeof x.iso === 'object' ? x.iso : {};
  const stopped = x.stopped === true;
  const code = /^[a-z-]{1,30}$/.test(String(x.code || '')) ? String(x.code) : '';
  const dO = String(d.outcome || ''); const sO = String(s.outcome || '');
  const dr = dismRow(d);
  const sr = sO === 'not-run' && !stopped && code && SFC_AFTER.includes(dO)
    ? { text: sfcSkipped(code), small: '', pill: ['Not run', 'flat'] } : sfcRow(s);
  const name = (tool, t) => {
    const mins = clampInt(t.mins, -1, 999, -1);
    return t.ran === true && mins >= 0 ? tool + ', ' + Math.max(1, mins) + ' min' : tool;
  };
  // Headline and tone (never red; green only for a run that went all the way and
  // where both tools reported nothing left to repair). Stopped is the headline
  // only when DISM itself ended normally: a DISM that timed out or was lost
  // "did not finish", whatever Stop asked for (review E2E-1).
  const dismBad = dO === 'timeout' || dO === 'ended';
  const sfcBad = sO === 'timeout' || sO === 'ended';
  const stoppedShown = stopped && !dismBad;
  const toEnd = !stopped && x.ok === true && code === '' && s.ran === true && !sfcBad;
  const headline = stoppedShown ? 'Windows file repair was stopped after the first step'
    : (toEnd ? 'Windows file repair ran to the end' : 'Windows file repair did not finish');
  const tone = toEnd && (dO === 'clean' || dO === 'repaired') && (sO === 'clean' || sO === 'fixed') ? 'ok' : 'warn';
  // The ISO line, when the engine got as far as opening it.
  const ib = clampInt(iso.build, 0, 999999, 0);
  const cl = langOf(cust && cust.lang);
  const il = ISO_LANG.test(String(iso.lang || '')) ? String(iso.lang) : '';
  const sameLang = cl && il ? cl === il : null;
  const isoSentence = ib > 0 ? 'Repair files came from a ' + isoWords({ build: ib }) + ' ISO' + (iso.sameLevel === true ? '' : ', at a different update level from the customer\'s Windows') + (sameLang === false ? ', in a different language' : '') + '.' : '';
  // Next, first match (design 5.4; the text follows "Next:", so it starts in lower case).
  // What DISM or SFC said comes before Stop (review E2E-1), and a stopped card has
  // no "run it again" line, as the sample draws it (review E2E-4).
  const LOOK = 'press Look again, then Check this Windows, before trying anything else on this disk.';
  let next = ''; let again = true;
  if (o.lingering === true) {
    // The engine was lost while DISM or SFC ran, and the tool may still be running:
    // main keeps the ISO and the working files, and Boot repair busy, until it ends.
    next = 'leave this PC on and the drive connected: Windows\' repair may still be running. Boot repair stays busy until it has ended. Then press Look again and check this Windows before trying anything else on this disk.';
    again = false;
  } else if (dismBad || sfcBad || code !== '') { next = LOOK; again = false; }
  else if (dO === 'io-error') { next = 'check the drive\'s health on the Drives tab before anything else on this disk.'; again = !stopped; }
  else if (stopped) { next = ''; again = false; }
  else if (dO === 'no-source') { next = 'for a better match, add an ISO made for the same Windows update level, then check and repair again.'; again = false; }
  // This PC's DISM is too old for the customer's Windows (review E2E-2).
  else if (dO === 'version') { next = 'update this PC\'s Windows, then check and repair again.'; again = false; }
  // DISM failed in a way that skips SFC: nothing says the disk is better (review E2E-2).
  else if (['unfixed', 'unserviceable', 'failed', 'disk-full'].includes(dO)) { next = LOOK; again = false; }
  else if (sO === 'pending') next = 'if an update was part-way through, Windows can be told to undo it. Only for a Windows that will not start, and only after an image. At the recovery screen\'s Command Prompt: DISM /Image:C:\\ /Cleanup-Image /RevertPendingActions. Check which letter Windows has there first.';
  else next = 'put the drive back in the PC and start it.';
  const card = {
    tone, headline,
    sub: 'Files on the customer\'s disk may have been changed. This doesn\'t show that the PC will start: put the drive back and start it to find out.',
    rows: [
      { id: 'dism', name: name('DISM', d), text: dr.text, small: dr.small, pill: dr.pill },
      { id: 'sfc', name: name('SFC', s), text: sr.text, small: sr.small, pill: sr.pill },
    ],
    isoLine: isoSentence,
    next,
    again,
  };
  const noteLines = {
    opening: 'Ran Windows\' own file repair against ' + w.winWords + ' on a ' + w.drive + ', on the bench with the drive connected to a bench PC.'
      + (stoppedShown ? ' It was stopped after the first step.' : (toEnd ? '' : ' It did not finish.')),
    rows: [{ label: 'DISM', text: dr.text }, { label: 'SFC', text: sr.text }],
    closing: (isoSentence ? isoSentence + ' ' : '') + 'Files on the disk may have been changed. The PC has not been started yet, so this doesn\'t show it will start.',
  };
  const t = x.tail && typeof x.tail === 'object' ? x.tail : {};
  return { card, tail: { dism: filesTail(t.dism), sfc: filesTail(t.sfc) }, noteLines, wrote: true, stopped };
}
// ===== end of Repair Windows files: sentences and notes (MAIN) =====

// ===== Repair Windows files: engine-facing (ENGINE) =====
// What the engine's -Mode repairfiles may answer, and the only reader of that
// answer in main (cleanFilesResult). Anything not on these lists is dropped or
// replaced with a safe default; the tools' own words (tail) are kept for the
// screen only, as printable ASCII with every path taken out.

// Every refusal code the engine can give for a file repair (design 4.3, plan 1.8).
const FILES_REFUSALS = [
  'files-bench-only', 'changed', 'ambiguous-disk', 'protected-disk', 'esp-type', 'esp-multiple', 'esp-too-big',
  'bitlocker-locked', 'bitlocker-busy', 'drive-failing', 'source-missing', 'arch-unsupported',
  'older-windows', 'behind-updates', 'win-too-old', 'version-unknown', 'hibernated', 'hibernate-unsure',
  'dirty-volume', 'low-space-disk', 'low-space-bench', 'no-dism', 'no-sfc', 'iso-missing', 'iso-on-target',
  'iso-no-mount', 'iso-linked', 'no-image-file', 'split-image', 'no-source-edition', 'check-no-temp', 'cancelled', 'busy', 'no-lock',
  'bad-args', 'engine-error', 'not-admin',
];
const DISM_OUTCOMES = ['clean', 'repaired', 'partly', 'finished', 'no-source', 'unfixed', 'unserviceable', 'version', 'io-error', 'disk-full', 'failed', 'timeout', 'not-run'];
const SFC_OUTCOMES = ['clean', 'fixed', 'unfixed', 'pending', 'failed', 'unknown', 'timeout', 'not-run', 'stopped'];
const FILES_STAGES = ['preflight', 'iso', 'dism', 'sfc', 'done'];

// -IsoPath: a drive path to a .iso file, no quotes or wildcards, no . or .. parts
// (the engine's Test-IsoPathArg says the same).
function isoPathOk(p) {
  if (typeof p !== 'string' || p.length > 400) return false;
  if (!/^[A-Za-z]:\\[^"*?<>|]*\.iso$/i.test(p)) return false;
  return !/\\\.{1,2}(\\|$)/.test(p);
}

// "Still working: 23 min, 41%" (the engine's 30-second line) -> { mins, pct }.
// pct is -1 when absent or over 100. null when the text is anything else.
function parseStill(msg) {
  const m = /^Still working: (\d{1,3}) min(?:, (\d{1,3})%)?$/.exec(String(msg == null ? '' : msg));
  if (!m) return null;
  let pct = m[2] == null ? -1 : Number(m[2]);
  if (pct > 100) pct = -1;
  return { mins: Number(m[1]), pct };
}

// The tools' own words, for "Show what Windows said" only: printable ASCII,
// every drive path and network path replaced, at most 2000 characters.
function cleanFilesTail(t) {
  let s = typeof t === 'string' ? t : '';
  s = scrubPaths(s.replace(/[^\x09\x0A\x20-\x7E]/g, ' '));
  if (s.length > 2000) s = s.slice(s.length - 2000);
  return s;
}

// The engine's JSON for a file repair (plan 1.9), every field checked.
function cleanFilesResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const obj = (v) => (v && typeof v === 'object' ? v : {});
  const int = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo && v <= hi ? v : dflt);
  const hex = (v) => (typeof v === 'string' && /^[0-9A-F]{8}$/.test(v) ? v : '');
  const d = obj(r.dism); const s = obj(r.sfc); const iso = obj(r.iso); const tail = obj(r.tail);
  return {
    ok: r.ok === true,
    code: typeof r.code === 'string' && /^[a-z-]{1,30}$/.test(r.code) ? r.code : '',
    stage: FILES_STAGES.includes(r.stage) ? r.stage : 'preflight',
    dism: {
      ran: d.ran === true,
      exit: hex(d.exit),
      outcome: DISM_OUTCOMES.includes(d.outcome) ? d.outcome : 'failed',
      found: int(d.found, -1, 99999, -1),
      fixed: int(d.fixed, -1, 99999, -1),
      mins: int(d.mins, 0, 999, 0),
    },
    sfc: {
      ran: s.ran === true,
      exit: hex(s.exit),
      outcome: SFC_OUTCOMES.includes(s.outcome) ? s.outcome : 'unknown',
      cannot: int(s.cannot, -1, 99999, -1),
      repaired: int(s.repaired, -1, 99999, -1),
      mins: int(s.mins, 0, 999, 0),
    },
    iso: {
      build: int(iso.build, 0, 999999, 0),
      ubr: int(iso.ubr, 0, 999999, 0),
      lang: typeof iso.lang === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(iso.lang) ? iso.lang : '',
      sameLevel: iso.sameLevel === true,
    },
    stopped: r.stopped === true,
    wrote: r.wrote === true,
    left: r.left === true,
    tail: { dism: cleanFilesTail(tail.dism), sfc: cleanFilesTail(tail.sfc) },
    ms: int(r.ms, 0, 86400000, 0),
  };
}

// The check's facts for Repair Windows files (plan 2.1). null when the check
// gave none (it stopped before the version step): main then says check-incomplete.
function cleanFacts(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  const tri = (v) => (['yes', 'no', 'unknown'].includes(v) ? v : 'unknown');
  const gb = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e6 ? Math.floor(v) : -1);
  return {
    hibernated: tri(f.hibernated),
    dirty: tri(f.dirty),
    conversion: ['none', 'off', 'busy', 'unknown'].includes(f.conversion) ? f.conversion : 'unknown',
    freeGB: gb(f.freeGB),
    benchFreeGB: gb(f.benchFreeGB),
    pendingXml: f.pendingXml === true,
    dism: f.dism === true,
    sfc: f.sfc === true,
    budget: f.budget === 'out' ? 'out' : 'ok',
  };
}
// ===== end of Repair Windows files: engine-facing (ENGINE) =====

module.exports = {
  TTL_MS, MESSAGES, WARNINGS, SKIPPED, PROTECTED, LAUNCHER_TAG, LETTER_DETAIL, HEALTH_STATES, RECOVERY, RECOVERY_NEXT,
  validIdent, identKey, makeStore, messageFor, letterDetail, letterHow, warningText, formatPhrase, phraseMatches,
  cleanHealth, cleanHint, worseHealth, healthWarning, healthConfirm, confirmDetail, recoveryState,
  logDetail, parseProgress, isWinPE, publicScan, buildPlan, engineArgs, bcdbootArgs, launcherCmd,
  GUID, VOLPATH, TEMP_LETTER,
  DRIVERS_PROBE_NONE, DRIVERS_BOOT_BUSY, DRIVERS_CONFIRM, DRIVER_FAMILY_NAMES, cleanDrvload,
  CHECK_ROWS, CHECK_CODES, CHECK_REASONS, CHECK_MESSAGES, HAS_STARTUP_CHECK,
  checkMessage, cleanCheckRow, checkText, checkVerdict, checkNext, publicCheck, checkLog, checkDay, checkWhen, checkSpan, versionWords,
  // Repair Windows files (Stage 3)
  HAS_FILE_REPAIR, EDITION_NAME, BUILD_NAME, cleanVersion, isoFamily, isoWords, langOf, matchIso,
  filesAvailability, filesPublic, filesAsk, filesConfirm, filesMessage, publicFiles, filesStepWanted,
  FILES_REFUSALS, DISM_OUTCOMES, SFC_OUTCOMES, FILES_STAGES, cleanFilesResult, cleanFacts, parseStill, isoPathOk,
};
