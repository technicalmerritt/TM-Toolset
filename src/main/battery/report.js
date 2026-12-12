'use strict';

// Parser for the Windows battery report (powercfg /batteryreport /xml).
// Kept free of Electron so it can be unit-tested against real sample reports.
// The report is machine-generated with a fixed shape: scalar facts are child
// elements, repeating records (HistoryEntry, UsageEntry) are self-closing
// elements carrying attributes. Nothing here is ever inserted as HTML; the
// renderer shows these values with textContent.

const UNKNOWN32 = 4294967295; // 0xFFFFFFFF: firmware "unknown"

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => { const c = +n; return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; })
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => { const c = parseInt(n, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; })
    .replace(/&amp;/g, '&');
}
// Printable text only, trimmed, capped.
function clean(s, max) {
  const t = decodeEntities(s || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > (max || 120) ? t.slice(0, max || 120) : t;
}
function block(xml, tag) {
  const m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>').exec(xml);
  return m ? m[1] : '';
}
function blocks(xml, tag) {
  const out = []; const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'g'); let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}
function text(xml, tag, max) { return clean(block(xml, tag), max); }
function attrsOf(tagText) {
  const a = {}; const re = /([A-Za-z_][\w.-]*)\s*=\s*"([^"]*)"/g; let m;
  while ((m = re.exec(tagText))) a[m[1]] = decodeEntities(m[2]);
  return a;
}
function selfClosing(xml, tag) {
  const out = []; const re = new RegExp('<' + tag + '\\b([^>]*?)/?>', 'g'); let m;
  while ((m = re.exec(xml))) out.push(attrsOf(m[1]));
  return out;
}
// Non-negative integer, or null when blank, unparseable or the firmware's
// "unknown" value.
function int(v) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return n >= UNKNOWN32 ? null : n;
}
// ISO 8601 duration (PnDTnHnMnS) to seconds; null if unparseable.
function duration(v) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(v || '').trim());
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + Math.round(+(m[4] || 0));
}
function isoDate(v) {
  const s = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s) ? s : null;
}
// Runtimes over 3 days are firmware/report nonsense (seen: P22582DT...).
function runtime(v) { const s = duration(v); return s != null && s > 0 && s <= 3 * 86400 ? s : null; }

const DUMMY_SERIAL = /^(0+|0{5} 0{2}\/0{2}\/0{4}|n\/?a|none|unknown|default string|to be filled.*)$/i;

function parseBattery(b) {
  const design = int(text(b, 'DesignCapacity', 20));
  const full = int(text(b, 'FullChargeCapacity', 20));
  const cyclesRaw = int(text(b, 'CycleCount', 20));
  const serial = text(b, 'SerialNumber', 60);
  const relative = text(b, 'RelativeCapacity', 4) === '1';
  return {
    id: text(b, 'Id', 90),
    manufacturer: text(b, 'Manufacturer', 60),
    serial: DUMMY_SERIAL.test(serial) ? '' : serial,
    chemistry: text(b, 'Chemistry', 20),
    manufactureDate: text(b, 'ManufactureDate', 30),
    longTerm: text(b, 'LongTerm', 4) !== '0',
    relativeCapacity: relative,
    designCapacity: design,
    fullChargeCapacity: full,
    // 0 means "not reported" (Microsoft's own report shows '-').
    cycleCount: cyclesRaw ? cyclesRaw : null,
  };
}

function median(a) { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; }

// History rows: capacity per day/week since Windows was installed. Drops empty
// rows (0/0), garbage rows (design far from the usual, full far above design)
// and keeps the most recent `max` rows.
function parseHistory(xml, max) {
  const rows = selfClosing(block(xml, 'History'), 'HistoryEntry').map((a) => ({
    start: isoDate(a.StartDate), end: isoDate(a.EndDate),
    design: int(a.DesignCapacity), full: int(a.FullChargeCapacity),
    cycles: int(a.CycleCount) || null,
    changed: a.BatteryChanged === '1',
    estDesignSec: runtime(a.EstimatedDesignActiveTime), estFullSec: runtime(a.EstimatedFullChargeActiveTime),
  })).filter((r) => r.start);
  const usable = rows.filter((r) => r.design > 0 && r.full > 0);
  const md = median(usable.map((r) => r.design));
  const ok = usable.filter((r) => md && r.design >= md * 0.5 && r.design <= md * 1.5 && r.full <= r.design * 1.25);
  const keep = ok.slice(-(max || 400));
  return { rows: keep, total: rows.length, dropped: rows.length - ok.length, changedAt: rows.filter((r) => r.changed).map((r) => r.start).slice(-5) };
}

function parse(input) {
  let xml = String(input || '');
  if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1);
  if (!/<BatteryReport\b/.test(xml)) return null;
  const info = block(xml, 'ReportInformation');
  const sys = block(xml, 'SystemInformation');
  const est = block(xml, 'RuntimeEstimates');
  const estDesign = block(est, 'DesignCapacity');
  const estFull = block(est, 'FullChargeCapacity');
  const batteries = blocks(block(xml, 'Batteries'), 'Battery').map(parseBattery);
  return {
    scanTime: isoDate(text(info, 'ScanTime', 30)),
    system: {
      // ComputerName is deliberately not read (personal data).
      manufacturer: text(sys, 'SystemManufacturer', 60),
      product: text(sys, 'SystemProductName', 80),
      biosVersion: text(sys, 'BIOSVersion', 60),
      platformRole: text(sys, 'PlatformRole', 30),
      connectedStandby: text(sys, 'ConnectedStandby', 4) === '1',
    },
    batteries,
    runtime: {
      designCapacity: int(text(estDesign, 'Capacity', 20)), designSec: runtime(text(estDesign, 'ActiveRuntime', 40)),
      fullCapacity: int(text(estFull, 'Capacity', 20)), fullSec: runtime(text(estFull, 'ActiveRuntime', 40)),
    },
    history: parseHistory(xml, 400),
  };
}

module.exports = { parse, _test: { duration, int, clean, runtime } };
