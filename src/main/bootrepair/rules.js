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
};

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
// The plan's warning (and the start confirmation's line) for a failing drive. A
// repair is not blocked: the technician decides.
function healthWarning(h) {
  const c = cleanHealth(h);
  if (c.state !== 'failing') return '';
  return (c.pct >= 0 ? 'This drive is failing (' + c.pct + '% health left).' : 'Windows reports this drive as failing.')
    + ' Copy the customer\'s data off first: a boot repair writes to the drive and could fail partway on a failing drive.';
}
function healthConfirm(h) {
  const c = cleanHealth(h);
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
const LOG_KEYS = ['mode', 'code', 'detail', 'how', 'recovery', 'health', 'smart', 'failing', 'disk', 'build', 'kind', 'firmware', 'cert', 'installs', 'offered', 'skipped', 'protected', 'files', 'bytes', 'exit', 'verified', 'fresh', 'api', 'ms'];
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
  return { ok: true, plan: { public: pub, engine, options, formatPhrase: pub.formatPhrase, confirm, mode: o.mode === 'rescue' ? 'rescue' : 'bench' } };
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
  const mode = x.mode === 'format' ? 'format' : 'run';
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
  a.push('-Fresh', x.fresh ? '1' : '0', '-Bench', e.bench === '0' ? '0' : '1', '-SameAsWin', e.sameAsWin === '1' ? '1' : '0');
  const letters = String(x.appLetters || '');
  if (letters && !/^[A-Z](,[A-Z])*$/.test(letters)) throw new Error('bad letters');
  if (letters) a.push('-AppLetter', letters);
  if (!/^[A-Za-z]:\\[^"*?<>|]*$/.test(String(x.backupRoot || ''))) throw new Error('bad backup folder');
  a.push('-BackupRoot', x.backupRoot);
  // The engine accepts only a drive path here; an absolute POSIX path is let through so the tests can run off Windows.
  if (x.cancelFile) { if (!/^(?:[A-Za-z]:\\|\/)[^"*?<>|]*$/.test(String(x.cancelFile))) throw new Error('bad cancel file'); a.push('-CancelFile', x.cancelFile); }
  return a;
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

module.exports = {
  TTL_MS, MESSAGES, WARNINGS, SKIPPED, PROTECTED, LAUNCHER_TAG, LETTER_DETAIL, HEALTH_STATES, RECOVERY, RECOVERY_NEXT,
  validIdent, identKey, makeStore, messageFor, letterDetail, letterHow, warningText, formatPhrase, phraseMatches,
  cleanHealth, cleanHint, worseHealth, healthWarning, healthConfirm, confirmDetail, recoveryState,
  logDetail, parseProgress, isWinPE, publicScan, buildPlan, engineArgs, bcdbootArgs, launcherCmd,
  GUID, VOLPATH, TEMP_LETTER,
};
