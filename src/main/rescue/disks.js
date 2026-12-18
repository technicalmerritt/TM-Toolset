'use strict';
// TM Rescue: the "Drives on this PC" strip. Pure decision logic, no I/O.
//
// disks.ps1 lists the disks (Get-Disk) with their partitions' drive letters.
// view() turns that into what the strip shows and what each disk may do:
//   - the TM stick (any disk holding a letter TM Toolset or TM-Tools/TM-Jobs
//     is on) and the WinPE X: RAM disk are never actionable;
//   - so is any disk Windows reports as the boot or system disk (inside WinPE
//     that is the stick or the RAM disk, never the customer's drive);
//   - a customer disk can be opened read-only (read-only first, then online)
//     unless it already is, and changes can be allowed after the technician
//     types the phrase shown (ALLOW DISK <n>).
// Every disk carries a key: a hash disks.ps1 makes from the disk's UniqueId,
// serial number, size and model. The renderer sends the key back with the disk
// number. Before every action main lists the disks again and decide() refuses
// unless disk <n> still has that key, and disks.ps1 checks the key once more
// (-Expect) right before it changes anything. So a drive swapped for another
// that Windows gives the same number is never acted on from a stale screen.

const SIZE_UNITS = [['TB', 1e12], ['GB', 1e9], ['MB', 1e6]];

function sizeText(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  for (const [u, f] of SIZE_UNITS) {
    if (n >= f * 0.95) {
      const v = n / f;
      return (v >= 100 || Math.abs(v - Math.round(v)) < 0.05 ? Math.round(v) : Math.round(v * 10) / 10) + ' ' + u;
    }
  }
  return Math.round(n / 1e3) + ' KB';
}

const KEY_RE = /^[0-9a-f]{32}$/;
const CHANGED = 'That drive has changed since the list was shown (another drive may have taken its number), so nothing was changed. Check the list, then try again.';

const text = (v, max) => String(v == null ? '' : v).replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const letterOf = (v) => { const m = /^([A-Za-z])/.exec(String(v || '').trim()); return m ? m[1].toUpperCase() : ''; };

function busLabel(bus) {
  const b = text(bus, 30).toLowerCase();
  if (b === 'nvme') return 'Internal NVMe';
  if (b === 'sata' || b === 'ata' || b === 'raid' || b === 'sas' || b === 'scsi') return 'Internal drive';
  if (b === 'usb') return 'USB drive';
  if (b === 'sd' || b === 'mmc') return 'Memory card';
  if (b === 'file backed virtual' || b === 'virtual') return 'Virtual disk';
  return 'Drive';
}

function kindOf(bus) {
  const b = text(bus, 30).toLowerCase();
  if (b === 'usb' || b === 'sd' || b === 'mmc') return 'usb';
  return 'internal';
}

// One disk from disks.ps1, checked and trimmed. null when it can't be used.
function cleanDisk(d) {
  if (!d || typeof d !== 'object') return null;
  const number = Number(d.number);
  if (!Number.isInteger(number) || number < 0 || number > 255) return null;
  const letters = [...new Set((Array.isArray(d.letters) ? d.letters : []).map(letterOf).filter(Boolean))].sort();
  return {
    number,
    model: text(d.model || d.friendlyName, 60),
    bus: text(d.bus, 30),
    size: Number(d.size) > 0 ? Number(d.size) : 0,
    offline: d.offline === true,
    readOnly: d.readOnly === true,
    boot: d.boot === true,
    system: d.system === true,
    letters,
    hasWindows: d.hasWindows === true,
    windowsLayout: d.windowsLayout === true,
    key: typeof d.key === 'string' && KEY_RE.test(d.key) ? d.key : '',
  };
}

// ctx: { protectLetters: ['F', 'G'] } (the stick's letters; X is always added).
function protectedWhy(d, ctx) {
  const protect = new Set(['X'].concat(((ctx && ctx.protectLetters) || []).map(letterOf).filter(Boolean)));
  if (d.letters.some((l) => protect.has(l))) return d.letters.includes('X') ? 'ramdisk' : 'stick';
  if (d.boot || d.system) return 'boot';
  return '';
}

function phraseFor(number) { return 'ALLOW DISK ' + number; }

function view(list, ctx) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const d = cleanDisk(raw);
    if (!d) continue;
    const why = protectedWhy(d, ctx);
    const state = d.offline ? 'offline' : (d.readOnly ? 'readonly' : 'online');
    out.push({
      number: d.number,
      title: why === 'stick' ? 'TM stick' : why === 'ramdisk' ? 'TM Rescue (in memory)' : busLabel(d.bus),
      size: sizeText(d.size),
      model: d.model,
      kind: why === 'stick' ? 'stick' : kindOf(d.bus),
      letters: d.letters,
      hasWindows: d.hasWindows,
      // Offline, Windows' files can't be looked at: the partition layout of a
      // Windows install (EFI + MSR + basic data, or an active NTFS partition)
      // is the hint until the disk is opened.
      windowsGuess: !d.hasWindows && d.windowsLayout,
      key: d.key,
      state,
      protected: !!why,
      protectedWhy: why,
      canOpenReadOnly: !why && (d.offline || !d.readOnly),
      canAllowChanges: !why && (d.offline || d.readOnly),
      phrase: why ? '' : phraseFor(d.number),
    });
  }
  out.sort((a, b) => (a.protected - b.protected) || (a.number - b.number));
  return out;
}

// May `action` run on disk `number` (which the screen showed with `key`) given
// a fresh list? { ok, disk } or { ok: false, error }.
function decide(list, ctx, number, action, confirm, key) {
  const n = Number(number);
  if (!Number.isInteger(n) || n < 0 || n > 255) return { ok: false, error: 'That drive is not one TM Rescue listed. Wait for the list to update, then try again.' };
  if (action !== 'readonly' && action !== 'allow') return { ok: false, error: 'TM Rescue does not know that action, so nothing was changed.' };
  const disk = view(list, ctx).find((d) => d.number === n);
  if (!disk) return { ok: false, error: 'That drive is not connected any more, so nothing was changed. The list updates by itself.' };
  if (!disk.key) return { ok: false, error: 'TM Rescue could not tell which drive that is, so nothing was changed. Wait for the list to update, then try again.' };
  if (typeof key !== 'string' || key !== disk.key) return { ok: false, error: CHANGED };
  if (disk.protected) {
    return { ok: false, error: disk.protectedWhy === 'stick'
      ? 'That is the TM stick TM Rescue is running from, so it was left alone.'
      : 'That is the disk TM Rescue started from, so it was left alone.' };
  }
  if (action === 'readonly' && !disk.canOpenReadOnly) return { ok: false, error: 'That drive is already open read-only.' };
  if (action === 'allow') {
    if (!disk.canAllowChanges) return { ok: false, error: 'Changes are already allowed on that drive.' };
    const typed = String(confirm == null ? '' : confirm).trim().replace(/\s+/g, ' ').toUpperCase();
    if (typed !== disk.phrase) return { ok: false, error: 'Type ' + disk.phrase + ' exactly to allow changes. Nothing was changed.' };
  }
  return { ok: true, disk };
}

module.exports = { sizeText, cleanDisk, busLabel, view, decide, phraseFor, protectedWhy, CHANGED, KEY_RE };
