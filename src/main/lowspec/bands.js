'use strict';
// Low-spec PC: is this PC Low, Borderline or Fine? Pure: facts in, a band and
// the wording the screens need out. The lines are the owner-approved Notes:
//
//   Low-spec if any one is true: memory of 4 GB or less; a processor with 2
//   threads or fewer; Windows on a hard disk; Windows on eMMC or SD-card
//   storage of 64 GB or less; the Windows drive under 10% or 10 GB free.
//   Borderline if none of those, but any one of: memory over 4 GB and up to
//   8 GB; a 2-core processor; up to 4 threads on a chip slower than 2.0 GHz or
//   named Atom, Celeron, Pentium, Athlon, A4, A6, A9 or E-series; any eMMC
//   storage; a Windows drive under 128 GB; under 15% or 20 GB free.
//   Fine otherwise. If a part cannot be read, it counts as fine.
//
//   bandOf(facts) -> { band, parts, title, chip, pickerLine, whyLine, countLine, windows }
//
// facts (see facts.js): { windows, memory, cpu, drive }, any of them null.

const { BANDS, GIB } = require('./thresholds');
const X = require('./text');

const LEVELS = { low: 2, borderline: 1, fine: 0, unknown: 0 };
const LOW_POWER_NAME = /\b(Atom|Celeron|Pentium|Athlon)\b/i;
const AMD_A_SERIES = /\bA(4|6|9)[- ]\d{4}/i;
const AMD_E_SERIES = /\bE[12]?-\d{3,4}/i;

const pos = (v) => (X.isNum(v) && v > 0 ? v : null);

// A chip named Atom, Celeron, Pentium, Athlon, or an AMD A4, A6, A9 or E-series.
function lowPowerName(name) {
  const n = String(name || '');
  if (LOW_POWER_NAME.test(n)) return true;
  return /\bAMD\b/i.test(n) && (AMD_A_SERIES.test(n) || AMD_E_SERIES.test(n));
}

function memoryPart(m, windows) {
  const part = { id: 'memory', label: 'Memory', level: 'unknown', rules: [], short: '', why: '', head: 'Not read', detail: '', card: 'The memory could not be read, so it counts as fine.', lines: 'Low: 4 GB or less. Borderline: up to 8 GB.' };
  const fitted = m ? pos(m.fittedGB) : null;
  const usable = m ? pos(m.usableGB) : null;
  // Fitted when Windows reports it; else what Windows can use (never more than is fitted).
  const gb = fitted !== null ? fitted : usable;
  if (gb === null) return part;
  part.level = 'fine';
  if (gb <= BANDS.lowMemGB) { part.level = 'low'; part.rules.push('mem-low'); }
  else if (gb <= BANDS.borderMemGB) { part.level = 'borderline'; part.rules.push('mem-border'); }
  const shown = X.trim1(fitted !== null ? fitted : usable) + ' GB';
  part.short = shown + ' of memory';
  part.why = part.short;
  part.head = fitted !== null ? shown + ' fitted' : shown + ' usable';
  const bits = [];
  if (fitted !== null && usable !== null) bits.push(', ' + X.gbText(usable) + ' usable.');
  else bits.push('.');
  const sticks = (m.sticksGB || []).filter((s) => pos(s));
  let stickText = '';
  if (sticks.length) {
    const same = sticks.every((s) => s === sticks[0]);
    stickText = same
      ? X.cap(X.word(sticks.length)) + ' ' + X.trim1(sticks[0]) + ' GB ' + X.plural(sticks.length, 'stick')
      : 'Sticks of ' + X.joinAnd(sticks.map((s) => X.trim1(s) + ' GB'));
  }
  const slots = m ? pos(m.slots) : null;
  const slotText = slots !== null && Number.isInteger(slots) ? 'Windows reports ' + X.word(slots) + ' ' + X.plural(slots, 'slot') : '';
  if (stickText && slotText) bits.push(' ' + stickText + '; ' + slotText + '.');
  else if (stickText) bits.push(' ' + stickText + '.');
  else if (slotText) bits.push(' ' + slotText + '.');
  part.detail = bits.join('');
  part.card = part.head + '.';
  // "for Windows 11" is said only on a Windows 11 PC.
  if (windows === 11 && part.level === 'low') {
    part.card += gb === 4 ? ' 4 GB is Microsoft\u2019s minimum for Windows 11.' : ' Microsoft\u2019s minimum for Windows 11 is 4 GB.';
  }
  return part;
}

function cpuPart(c) {
  const part = { id: 'cpu', label: 'Processor', level: 'unknown', rules: [], short: '', why: '', head: 'Not read', detail: '', card: 'The processor could not be read, so it counts as fine.', lines: 'Low: 2 threads or fewer. Borderline: 2 cores, or a low-power chip.' };
  const threads = c && Number.isInteger(c.threads) && c.threads > 0 ? c.threads : null;
  const cores = c && Number.isInteger(c.cores) && c.cores > 0 ? c.cores : null;
  const mhz = c ? pos(c.mhz) : null;
  const name = X.plain(c ? c.name : '', 60);
  if (threads === null && cores === null) return part;
  part.level = 'fine';
  const slowChip = threads !== null && threads <= BANDS.slowThreads && ((mhz !== null && mhz < BANDS.slowMHz) || lowPowerName(name));
  if (threads !== null && threads <= BANDS.lowThreads) { part.level = 'low'; part.rules.push('cpu-threads'); }
  else {
    if (cores !== null && cores === BANDS.borderCores) { part.level = 'borderline'; part.rules.push('cpu-cores'); }
    if (slowChip) { part.level = 'borderline'; part.rules.push('cpu-lowpower'); }
  }
  const coreText = cores !== null ? cores + ' ' + X.plural(cores, 'core') : '';
  const threadText = threads !== null ? threads + ' ' + X.plural(threads, 'thread') : '';
  if (part.rules[0] === 'cpu-threads') { part.short = threadText; part.head = threadText; }
  else if (part.rules[0] === 'cpu-cores') { part.short = coreText; part.head = coreText; }
  else if (part.rules[0] === 'cpu-lowpower') { part.short = 'a low-power processor'; part.head = 'A low-power chip'; }
  else { part.head = coreText || threadText; }
  part.why = part.short;
  const both = [coreText, threadText].filter((t) => t && t !== part.head);
  const ghz = mhz !== null ? X.trim1(Math.round(mhz / 100) / 10) + ' GHz' : '';
  const tail = [name, ghz].filter(Boolean).join(', ');
  part.detail = (both.length ? ', ' + both.join(', ') : '') + '.' + (tail ? ' ' + tail + '.' : '');
  part.card = [coreText, threadText].filter(Boolean).join(', ') + (name ? ' (' + name + ')' : '') + '.';
  return part;
}

function drivePart(d) {
  const part = { id: 'drive', label: 'Windows drive', level: 'unknown', rules: [], short: '', why: '', head: 'Not read', detail: '', card: 'The Windows drive could not be read, so it counts as fine.', lines: 'Low: a hard disk, or nearly full. Borderline: under 128 GB, or filling up.' };
  if (!d) return part;
  const kind = ['hdd', 'ssd', 'emmc', 'sd'].includes(d.kind) ? d.kind : null;
  const size = pos(d.sizeBytes);
  const vol = pos(d.volBytes);
  const free = X.isNum(d.freeBytes) && d.freeBytes >= 0 && vol !== null ? d.freeBytes : null;
  const rpm = pos(d.rpm);
  if (kind === null && size === null && free === null) return part;
  const sizeGB = size !== null ? size / 1e9 : null;                 // as the maker sells it
  const freeGB = free !== null ? free / GIB : null;                 // as Windows shows it
  const freePct = free !== null ? (free / vol) * 100 : null;
  const low = [];
  const border = [];
  if (kind === 'hdd') low.push('drive-hdd');
  if ((kind === 'emmc' || kind === 'sd') && sizeGB !== null && sizeGB <= BANDS.lowEmmcGB + BANDS.sizeSlackGB) low.push('drive-emmc-small');
  if (free !== null && (freePct < BANDS.lowFreePct || freeGB < BANDS.lowFreeGB)) low.push('drive-full');
  if (kind === 'emmc') border.push('drive-emmc');
  if (sizeGB !== null && sizeGB < BANDS.smallDriveGB - BANDS.sizeSlackGB) border.push('drive-small');
  if (free !== null && (freePct < BANDS.borderFreePct || freeGB < BANDS.borderFreeGB)) border.push('drive-filling');
  part.level = low.length ? 'low' : border.length ? 'borderline' : 'fine';
  // Borderline rules that a Low rule already covers are not listed twice.
  const fired = low.length ? low : border;
  part.rules = fired.slice();

  const sizeText = X.driveSizeText(size);
  const kindText = kind === 'hdd' ? 'a hard disk' : kind === 'ssd' ? 'an SSD' : kind === 'emmc' ? 'eMMC storage' : kind === 'sd' ? 'SD-card storage' : 'a drive';
  const freeText = free !== null ? X.trim1(freeGB) + ' GB free' : '';
  const shorts = {
    'drive-hdd': ['a hard disk', 'Windows on a hard disk'],
    'drive-emmc-small': [(sizeText ? sizeText + ' of ' : '') + (kind === 'sd' ? 'SD-card storage' : 'eMMC storage'), 'Windows on ' + (sizeText ? sizeText + ' of ' : '') + (kind === 'sd' ? 'SD-card storage' : 'eMMC storage')],
    'drive-full': ['a nearly full Windows drive', 'the Windows drive nearly full'],
    'drive-emmc': ['eMMC storage', 'Windows on eMMC storage'],
    'drive-small': ['a ' + (sizeText || 'small') + ' Windows drive', 'a ' + (sizeText || 'small') + ' Windows drive'],
    'drive-filling': ['a Windows drive that is filling up', 'the Windows drive filling up'],
  };
  part.short = X.joinAnd(fired.map((r) => shorts[r][0]));
  part.why = X.joinAnd(fired.map((r) => shorts[r][1]));
  part.head = X.cap(kindText);
  const specs = [sizeText, kind === 'hdd' && rpm ? X.thousands(rpm) + ' rpm' : ''].filter(Boolean);
  const fullText = freePct !== null ? Math.round(100 - freePct) + '% full' : '';
  part.detail = (specs.length ? ', ' + specs.join(', ') : '') + '.' + (fullText ? ' ' + fullText + '.' : '');
  let card = X.cap(kindText) + (specs.length ? ' (' + specs.join(', ') + ')' : '');
  if (kind === 'hdd') card += ', not an SSD';
  card += '.';
  if (fired.includes('drive-full')) card += ' Nearly full: ' + freeText + '.';
  else if (fired.includes('drive-filling')) card += ' Filling up: ' + freeText + '.';
  part.card = card;
  return part;
}

function countLine(band, parts) {
  const lows = parts.filter((p) => p.level === 'low').length;
  const borders = parts.filter((p) => p.level === 'borderline').length;
  const unread = parts.filter((p) => p.level === 'unknown').map((p) => p.label.toLowerCase());
  let s;
  if (band === 'low') {
    s = 'One \u201cLow\u201d reading is enough. This PC has ' + X.word(lows) + (borders ? ', and ' + X.word(borders) + ' \u201cBorderline\u201d' : '') + '.';
  } else if (band === 'borderline') {
    s = 'No reading is \u201cLow\u201d. This PC has ' + X.word(borders) + ' \u201cBorderline\u201d, so the low-spec steps are offered, not added.';
  } else {
    s = 'No reading is \u201cLow\u201d or \u201cBorderline\u201d.';
  }
  if (unread.length) s += ' The ' + X.joinAnd(unread) + ' could not be read, so ' + (unread.length === 1 ? 'it counts' : 'they count') + ' as fine.';
  return s;
}

function bandOf(facts) {
  const f = X.isObj(facts) ? facts : {};
  const windows = f.windows === 10 || f.windows === 11 ? f.windows : null;
  // Screen order: memory, Windows drive, processor. Sentence order: memory, processor, drive.
  const mem = memoryPart(X.isObj(f.memory) ? f.memory : null, windows);
  const drive = drivePart(X.isObj(f.drive) ? f.drive : null);
  const cpu = cpuPart(X.isObj(f.cpu) ? f.cpu : null);
  const parts = [mem, drive, cpu];
  const top = Math.max(...parts.map((p) => LEVELS[p.level]));
  const band = top === 2 ? 'low' : top === 1 ? 'borderline' : 'fine';
  const said = [mem, cpu, drive];
  const list = (level) => said.filter((p) => p.level === level);
  const flagged = said.filter((p) => p.level === 'low' || p.level === 'borderline');
  const title = band === 'low' ? 'This PC is low-spec' : band === 'borderline' ? 'This PC is borderline' : 'This PC is not low-spec';
  const whyBits = [];
  if (list('low').length) whyBits.push('Low: ' + list('low').map((p) => p.why).join(', ') + '.');
  if (list('borderline').length) whyBits.push('Borderline: ' + list('borderline').map((p) => p.why).join(', ') + '.');
  return {
    band,
    windows,
    parts,
    title,
    chip: band === 'low' ? 'Yes (detected)' : band === 'borderline' ? 'Borderline (offered)' : 'No',
    // "4 GB of memory, 2 cores, a hard disk" ('' when nothing is flagged)
    summary: flagged.map((p) => p.short).join(', '),
    pickerLine: flagged.length ? title + ': ' + flagged.map((p) => p.short).join(', ') + '.' : title + '.',
    whyLine: whyBits.join(' '),
    countLine: countLine(band, parts),
  };
}

module.exports = { bandOf, lowPowerName, memoryPart, cpuPart, drivePart };
