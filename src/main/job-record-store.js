'use strict';

// Job records for the customer report: what a guided job did, kept on the USB
// stick against the Syncro ticket it was for, so the report can still say what
// was done after a restart, after Finish, or on another day.
//
// One JSON file (job-records.json in the data folder), keyed by the Syncro
// ticket id and nothing else, modelled on checklist-store.js. Every record is
// rebuilt here from a strict shape, so whatever the renderer sends, the file
// can only ever hold:
//   - the job, its run id, three yes/no answers, step ticks and their short
//     results (the same rules as jobs.json, imported from jobs-store.js);
//   - the technician's name and a note for the customer typed on the report;
//   - numbers, fixed ids and on/off readings taken before and after the work;
//   - the NAMES of programs removed and start-up items switched on or off
//     (never a path, file name or command line: see cleanName), and the names
//     of the privacy settings applied;
//   - drive and battery identity only as a salted hash of the serial number
//     (never the serial itself), so the report can tell a replaced part from
//     the old one;
//   - a salted hash of this PC's id, so a record made on one PC is never used
//     on another.
// There is no customer-name field. Records are removed after KEEP_DAYS, and
// the newest MAX_TICKETS are kept. jobs.json is a separate store and is not
// changed by any of this.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const jobsStore = require('./jobs-store');

const KEEP_DAYS = 90;
const MAX_TICKETS = 300;
const DAY = 86400000;
const KEY_RE = /^\d{1,12}$/;
const CLOCK_FLOOR = Date.UTC(2026, 0, 1);
// A record that is not finished blocks a different job on the same ticket for
// this long, so two jobs cannot be mixed into one report.
const BUSY_MS = 12 * 3600 * 1000;
const RUN_RE = /^(newpc|repair|tuneup|health|visit|data|dead|used|virus|reinstall):(\d{10,14})$/;
const HEX16 = /^[0-9a-f]{16}$/;
const HEX12 = /^[0-9a-f]{12}$/;
const TECH_RE = /^[\p{L}\p{M} .'\-]{1,60}$/u;
const MAX_NOTES = 2000;
const MAX_NAME = 80;
const REPAIRS = new Set(['restorepoint', 'sfc', 'clearpending', 'dism', 'chkdsk', 'wureset', 'netreset', 'flushdns', 'cleartemp']);
const REPAIR_OUTCOMES = new Set(['clean', 'fixed', 'unfixed', 'pending', 'failed']);
const INSIGHTS = new Set(['drive-failing', 'drive-wearing', 'ram-bottleneck', 'ram-low', 'single-channel', 'xmp-off', 'secureboot-off', 'no-disk-data', 'no-mem-data']);
// The categories the Issue Scanner files its findings under (scanner/rules.js).
const SCAN_CATS = new Set(['Hardware', 'Maintenance', 'Network', 'Performance', 'Security', 'Stability', 'Storage', 'System']);
const WIN11 = new Set(['ready', 'firmware', 'unsure', 'no']);
// Readings a snapshot can hold. Also the keys a "partial" list may name.
const METRICS = ['privacy', 'bloat', 'startup', 'devices', 'crash', 'drives', 'freeC', 'battery', 'updates', 'av', 'activated', 'ram', 'insights'];
const PARTIAL_KEYS = new Set(METRICS.concat(['scan']));
const SRCS = new Set(['launch', 'start', 'finish']);
const MEDIA = new Set(['ssd', 'hdd', 'nvme', '']);
const STEP_STATES = new Set(['done', 'skip']);
const KINDS = new Set(['', 'ok', 'warn', 'bad']);
const OPT_KEYS = ['laptop', 'managed', 'data', 'move', 'dest', 'swap', 'build'];
const FLAGS = ['agent', 'emsisoft', 'asset', 'quote', 'backup'];
const REPORTED = ['saved', 'printed', 'posted'];
const MAX_OPS = 50;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

function validKey(k) {
  const s = String(k == null ? '' : k).trim();
  return KEY_RE.test(s) ? s : '';
}
function ticketNum(v) {
  const s = String(v == null ? '' : v).trim();
  return KEY_RE.test(s) ? s : null;
}

// A whole number between lo and hi, else null.
function int(v, lo, hi) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return null;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}
// A number (one decimal place) between lo and hi, else null.
function dec(v, lo, hi) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(lo, Math.min(hi, n)) * 10) / 10;
}
const bool = (v) => (v === true ? true : v === false ? false : null);
// A time that is real and not in the future (`limit` is "now", or the stamp
// used when this PC's clock cannot be trusted). 0 when it is not usable.
function time(v, limit) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= limit ? Math.floor(n) : 0;
}

// The name of a program, start-up item or setting, as shown in Windows. It is
// external data, so it is kept short and the whole name is dropped when it
// looks like anything other than a plain name: a path, a drive letter, an
// environment variable, a web address, an email address, a file name or a
// command line (any of which could carry a Windows user name).
const NAME_BAD = /[\\/:%"<>|@]|https?|\.(exe|bat|cmd|ps1|lnk|dll|msi|vbs|js)\b|\s-{1,2}[a-z]|\s\/[a-z]/i;
// A Windows account's security id ("S-1-5-21-\u2026", or "S-1-12-1-\u2026" for a work
// or school account). Some programs put it in their scheduled task names
// ("OneDrive Startup Task-S-1-5-21-\u2026"). It identifies the customer's account,
// so it is cut out and the readable part of the name kept.
const SID_RE = /[\s_-]*S-1-(?:5-21|12-1)(?:-\d+){1,6}/gi;
// The Windows user names on the PC being worked on (setPrivateWords, from
// main). A name that contains one has it cut out, like a SID. Very short and
// generic account names are left alone, or ordinary words would be cut.
const GENERIC_USERS = new Set(['user', 'users', 'admin', 'administrator', 'owner', 'guest', 'default', 'public', 'system', 'home', 'office']);
let privateRe = null;
function setPrivateWords(words) {
  const list = [...new Set((Array.isArray(words) ? words : [])
    .map((w) => String(w == null ? '' : w).normalize('NFC').trim())
    .filter((w) => w.length >= 3 && w.length <= 64 && !GENERIC_USERS.has(w.toLowerCase())))];
  const escRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  privateRe = list.length ? new RegExp('(^|[^\\p{L}\\p{N}])(?:' + list.map(escRe).join('|') + ')(?=$|[^\\p{L}\\p{N}])', 'giu') : null;
}
function cleanName(v, max) {
  if (typeof v !== 'string') return '';
  let s = v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || NAME_BAD.test(s)) return '';
  s = s.replace(SID_RE, ' ');
  if (privateRe) s = s.replace(privateRe, '$1 ');
  s = s.replace(/\s+/g, ' ').replace(/^[\s_.-]+|[\s_-]+$/g, '').trim();
  if (!s) return '';
  s = s.slice(0, Math.max(1, Math.min(MAX_NAME, max || MAX_NAME))).trim();
  return s;
}
function nameList(list, max, nameMax) {
  const out = [];
  const seen = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    if (out.length >= max) break;
    const n = cleanName(v, nameMax);
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}
function cleanNotes(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').slice(0, MAX_NOTES);
}
function cleanTech(v) {
  const s = typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  return TECH_RE.test(s) ? s : '';
}

// ---------------------------------------------------------------------------
// Identity of a drive or battery: a salted hash, never the serial itself.
// ---------------------------------------------------------------------------
const JUNK_SERIAL = /^(0+|none|null|n\/?a|unknown|default( string)?|to be filled.*|not specified|serial ?(number)?|system serial number|123456789|0123456789)$/i;
function usableSerial(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (s.length < 4 || s.length > 80 || JUNK_SERIAL.test(s) || /^(.)\1*$/.test(s.replace(/[\s.-]/g, ''))) return '';
  return s.toUpperCase();
}
function hashId(salt, value) {
  return crypto.createHash('sha256').update(String(salt) + '|' + String(value)).digest('hex').slice(0, 16);
}
// { idh, idq } from a raw part (with a serial) or a stored one (with idh).
// `fallback` is the text hashed when there is no usable serial (model and size).
function identity(raw, salt, fallback) {
  const serial = usableSerial(own(raw, 'serial'));
  if (serial && salt) return { idh: hashId(salt, serial), idq: 'serial' };
  const idh = own(raw, 'idh');
  if (typeof idh === 'string' && HEX16.test(idh) && (own(raw, 'idq') === 'serial' || own(raw, 'idq') === 'model')) return { idh, idq: own(raw, 'idq') };
  const fb = String(fallback || '').trim();
  if (fb && fb !== '|' && salt) return { idh: hashId(salt, 'model|' + fb.toUpperCase()), idq: 'model' };
  return { idh: '', idq: '' };
}
function pcHash(salt, machineId) {
  return crypto.createHash('sha256').update(String(salt) + '|' + String(machineId || '')).digest('hex').slice(0, 12);
}

// ---------------------------------------------------------------------------
// Readings (a "snapshot"): numbers, fixed ids and on/off values only.
// ---------------------------------------------------------------------------
function cleanMetric(key, v, salt) {
  if (v == null) return undefined;
  switch (key) {
    case 'privacy': {
      const total = int(own(v, 'total'), 0, 1000);
      const priv = int(own(v, 'priv'), 0, 1000);
      return total != null && priv != null && priv <= total ? { priv, total } : undefined;
    }
    case 'bloat': {
      const apps = int(own(v, 'apps'), 0, 100000);
      const flagged = int(own(v, 'flagged'), 0, 100000);
      return flagged != null ? { flagged, apps: apps == null ? null : apps } : undefined;
    }
    case 'startup': {
      const on = int(own(v, 'on'), 0, 10000);
      const total = int(own(v, 'total'), 0, 10000);
      return on != null ? { on, total: total == null ? null : total } : undefined;
    }
    case 'devices': {
      const problems = int(own(v, 'problems'), 0, 10000);
      return problems != null ? { problems } : undefined;
    }
    case 'crash': {
      const recent = int(own(v, 'recent'), 0, 10000);
      const events = int(own(v, 'events'), 0, 10000);
      return recent != null ? { recent, events: events == null ? 0 : events } : undefined;
    }
    case 'drives': {
      if (!Array.isArray(v)) return undefined;
      const out = [];
      for (const d of v) {
        if (out.length >= 8) break;
        if (!isObj(d)) continue;
        const model = cleanName(own(d, 'model'), 60);
        const sizeGB = int(own(d, 'sizeGB'), 0, 1000000);
        const id = identity(d, salt, model + '|' + (sizeGB == null ? '' : sizeGB));
        if (!id.idh) continue;
        const media = String(own(d, 'media') == null ? '' : own(d, 'media')).toLowerCase();
        out.push({
          idh: id.idh, idq: id.idq, sys: own(d, 'sys') === true, model,
          health: int(own(d, 'health'), 0, 100), sizeGB, temp: int(own(d, 'temp'), -40, 150),
          media: MEDIA.has(media) ? media : '',
        });
      }
      return out;
    }
    case 'freeC': {
      const gb = dec(own(v, 'gb'), 0, 1000000);
      const pct = int(own(v, 'pct'), 0, 100);
      return gb != null ? { gb, pct } : undefined;
    }
    case 'battery': {
      if (!isObj(v)) return undefined;
      const id = identity(v, salt, String(own(v, 'model') == null ? '' : own(v, 'model')).slice(0, 120));
      if (!id.idh) return undefined;
      return { idh: id.idh, idq: id.idq, health: int(own(v, 'health'), 0, 100), wear: dec(own(v, 'wear'), 0, 100), cycles: int(own(v, 'cycles'), 0, 20000) };
    }
    case 'updates': {
      if (!isObj(v)) return undefined;
      const out = { pending: int(own(v, 'pending'), 0, 10000), installedSince: int(own(v, 'installedSince'), 0, 10000), reboot: bool(own(v, 'reboot')) };
      return out.pending == null && out.installedSince == null && out.reboot == null ? undefined : out;
    }
    case 'av': {
      const st = own(v, 'state');
      if (st !== 'on' && st !== 'off' && st !== 'unknown') return undefined;
      return { state: st, name: cleanName(own(v, 'name'), 60) };
    }
    case 'activated': return typeof v === 'boolean' ? v : undefined;
    case 'ram': {
      const gb = dec(own(v, 'gb'), 0, 100000);
      if (gb == null) return undefined;
      return { gb, used: int(own(v, 'used'), 0, 64), slots: int(own(v, 'slots'), 0, 64) };
    }
    case 'insights': {
      if (!Array.isArray(v)) return undefined;
      return [...new Set(v.filter((x) => typeof x === 'string' && INSIGHTS.has(x)))].slice(0, 12);
    }
    default: return undefined;
  }
}
function cleanFrom(raw, limit) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const k of METRICS) {
    const f = own(raw, k);
    if (!isObj(f)) continue;
    const src = SRCS.has(own(f, 'src')) ? own(f, 'src') : '';
    const at = time(own(f, 'at'), limit);
    if (src || at) out[k] = { src, at };
  }
  return out;
}
// A whole snapshot. Unknown keys and unreadable metrics are left out.
function cleanSnap(raw, salt, limit) {
  if (!isObj(raw)) return null;
  const out = { at: time(own(raw, 'at'), limit), src: SRCS.has(own(raw, 'src')) ? own(raw, 'src') : '' };
  for (const k of METRICS) {
    const m = cleanMetric(k, own(raw, k), salt);
    if (m !== undefined) out[k] = m;
  }
  const from = cleanFrom(own(raw, 'from'), limit);
  if (Object.keys(from).length) out.from = from;
  return out;
}

// What the Issue Scanner found, as counts and flags only (never a finding's
// title or detail, which can name drives, files or programs).
function cleanScan(raw, limit) {
  if (!isObj(raw)) return null;
  const cats = {};
  const rc = own(raw, 'cats');
  if (isObj(rc)) for (const k of Object.keys(rc)) { if (SCAN_CATS.has(k)) { const n = int(rc[k], 0, 1000); if (n) cats[k] = n; } }
  const score = int(own(raw, 'score'), 0, 100);
  if (score == null) return null;
  const w = own(raw, 'win11');
  const out = {
    at: time(own(raw, 'at'), limit), score,
    critical: int(own(raw, 'critical'), 0, 1000) || 0, warning: int(own(raw, 'warning'), 0, 1000) || 0, info: int(own(raw, 'info'), 0, 1000) || 0,
    cats, eos: own(raw, 'eos') === true, win11: WIN11.has(w) ? w : '',
    reboot: bool(own(raw, 'reboot')), activated: bool(own(raw, 'activated')), avOff: bool(own(raw, 'avOff')),
  };
  // The job's first scan was run after work had started (job-record.js), so
  // the report never shows it as how the PC came in.
  if (own(raw, 'late') === true) out.late = true;
  // The scan could not make all of its checks (incomplete), how many it could
  // not make (notChecked), and for Windows 10 22H2 the last day of Extended
  // Security Updates (esuUntil, a date or ''). A record saved before these
  // existed reads false, 0 and ''.
  out.incomplete = own(raw, 'incomplete') === true;
  out.notChecked = int(own(raw, 'notChecked'), 0, 100) || 0;
  const esu = own(raw, 'esuUntil');
  out.esuUntil = typeof esu === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(esu) && Number.isFinite(Date.parse(esu + 'T00:00:00Z')) ? esu : '';
  return out;
}

function cleanSteps(raw, limit) {
  const out = {};
  if (!isObj(raw)) return out;
  let n = 0;
  for (const id of Object.keys(raw)) {
    if (n >= 80) break;
    if (!jobsStore.STEP_IDS.has(id)) continue;
    const s = raw[id];
    if (!isObj(s)) continue;
    const st = STEP_STATES.has(own(s, 'st')) ? own(s, 'st') : '';
    const note = jobsStore.cleanNote(own(s, 'note'));
    const kind = KINDS.has(own(s, 'kind')) ? own(s, 'kind') : '';
    if (!st && !note) continue;
    const rec = { st, at: time(own(s, 'at'), limit) };
    if (note) rec.note = note;
    if (kind) rec.kind = kind;
    out[id] = rec;
    n++;
  }
  return out;
}
function cleanAnswers(raw) {
  const out = {};
  for (const k of OPT_KEYS) if (typeof own(raw, k) === 'boolean') out[k] = own(raw, k);
  return out;
}
function emptyChanges() {
  return {
    debloat: { n: 0, failed: 0, names: [] },
    privacy: { items: [], failed: 0, restorePoint: false },
    startup: { off: [], on: [] },
    drivers: { n: 0, restart: false },
    repairs: [],
    cleanup: { mb: 0 },
    flags: { agent: false, emsisoft: false, asset: false, quote: false, backup: false },
    // The Thermals load test before and after the clean-out (numbers only).
    thermal: null,
    adopted: false,
  };
}
// bi/bl/bd: before the clean-out at idle, under load, hottest drive; ai/al/ad:
// after. typed: which of bi/bl/ai/al were typed in from HWiNFO.
const TH_TEMPS = ['bi', 'bl', 'bd', 'ai', 'al', 'ad'];
const TH_TYPED = ['bi', 'bl', 'ai', 'al'];
function cleanThermal(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  for (const k of TH_TEMPS) { const n = own(raw, k); if (Number.isInteger(n) && n >= 1 && n <= 149) out[k] = n; }
  if (!Object.keys(out).length) return null;
  const t = own(raw, 'typed');
  const typed = Array.isArray(t) ? TH_TYPED.filter((k) => t.includes(k) && out[k] != null) : [];
  if (typed.length) out.typed = typed;
  return out;
}
function privItems(list, max) {
  const out = [];
  const seen = new Set();
  for (const it of Array.isArray(list) ? list : []) {
    if (out.length >= max) break;
    const id = String(own(it, 'id') == null ? '' : own(it, 'id'));
    if (!/^[a-z0-9]{2,30}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: cleanName(own(it, 'name'), 80) });
  }
  return out;
}
function cleanRepair(r, limit) {
  const a = own(r, 'a');
  if (!REPAIRS.has(a)) return null;
  const x = own(r, 'x');
  const rec = { a, ok: own(r, 'ok') === true, x: Number.isInteger(x) && Math.abs(x) <= 0x7fffffff ? x : null, at: time(own(r, 'at'), limit) };
  // What SFC, DISM or Check Disk found (repairs.ps1's outcome), a fixed word.
  const o = own(r, 'o');
  if (typeof o === 'string' && REPAIR_OUTCOMES.has(o)) rec.o = o;
  return rec;
}
function cleanChanges(raw, limit) {
  const c = emptyChanges();
  if (!isObj(raw)) return c;
  const d = own(raw, 'debloat');
  if (isObj(d)) c.debloat = { n: int(own(d, 'n'), 0, 100000) || 0, failed: int(own(d, 'failed'), 0, 100000) || 0, names: nameList(own(d, 'names'), 60) };
  const p = own(raw, 'privacy');
  if (isObj(p)) c.privacy = { items: privItems(own(p, 'items'), 40), failed: int(own(p, 'failed'), 0, 1000) || 0, restorePoint: own(p, 'restorePoint') === true };
  const s = own(raw, 'startup');
  if (isObj(s)) {
    const off = nameList(own(s, 'off'), 60);
    const offLc = new Set(off.map((x) => x.toLowerCase()));
    c.startup = { off, on: nameList(own(s, 'on'), 60).filter((x) => !offLc.has(x.toLowerCase())) };
  }
  const dr = own(raw, 'drivers');
  if (isObj(dr)) c.drivers = { n: int(own(dr, 'n'), 0, 10000) || 0, restart: own(dr, 'restart') === true };
  const rp = own(raw, 'repairs');
  if (Array.isArray(rp)) c.repairs = rp.map((r) => cleanRepair(r, limit)).filter(Boolean).slice(-30);
  const cu = own(raw, 'cleanup');
  if (isObj(cu)) c.cleanup = { mb: int(own(cu, 'mb'), 0, 100000000) || 0 };
  const f = own(raw, 'flags');
  if (isObj(f)) for (const k of FLAGS) c.flags[k] = own(f, k) === true;
  c.thermal = cleanThermal(own(raw, 'thermal'));
  c.adopted = own(raw, 'adopted') === true;
  return c;
}
function cleanPartial(raw) {
  const out = { before: [], after: [], skipped: [] };
  if (!isObj(raw)) return out;
  for (const k of Object.keys(out)) {
    const l = own(raw, k);
    if (Array.isArray(l)) out[k] = [...new Set(l.filter((x) => typeof x === 'string' && PARTIAL_KEYS.has(x)))];
  }
  return out;
}

// Rebuild one record from scratch. Returns null when it is not a usable record.
// keepStamp: keep the stored updatedAt as it is (this PC's clock is not trusted).
function sanitizeRecord(raw, now, keepStamp) {
  if (!isObj(raw)) return null;
  const limit = keepStamp ? Infinity : now;
  const run = typeof own(raw, 'run') === 'string' ? own(raw, 'run') : '';
  const m = RUN_RE.exec(run);
  if (!m) return null;
  const job = m[1];
  if (own(raw, 'job') !== job || !jobsStore.JOB_IDS.has(job)) return null;
  const salt = typeof own(raw, 'salt') === 'string' && HEX16.test(own(raw, 'salt')) ? own(raw, 'salt') : '';
  if (!salt) return null;
  const at = Number(own(raw, 'updatedAt'));
  const sc = own(raw, 'scan');
  const rep = own(raw, 'reported');
  const out = {
    v: 1,
    ticketNumber: ticketNum(own(raw, 'ticketNumber')),
    run, job,
    pc: typeof own(raw, 'pc') === 'string' && HEX12.test(own(raw, 'pc')) ? own(raw, 'pc') : '',
    tech: cleanTech(own(raw, 'tech')),
    startedAt: time(own(raw, 'startedAt'), limit) || Number(m[2]),
    finishedAt: time(own(raw, 'finishedAt'), limit),
    updatedAt: Number.isFinite(at) && at > 0 && (keepStamp || at <= now) ? at : now,
    answers: cleanAnswers(own(raw, 'answers')),
    steps: cleanSteps(own(raw, 'steps'), limit),
    salt,
    before: cleanSnap(own(raw, 'before'), salt, limit),
    after: cleanSnap(own(raw, 'after'), salt, limit),
    scan: { before: cleanScan(own(sc, 'before'), limit), after: cleanScan(own(sc, 'after'), limit) },
    changes: cleanChanges(own(raw, 'changes'), limit),
    notes: cleanNotes(own(raw, 'notes')),
    reported: {},
    partial: cleanPartial(own(raw, 'partial')),
  };
  for (const k of REPORTED) out.reported[k] = time(own(rep, k), limit);
  return out;
}

// ---------------------------------------------------------------------------
// Clock rules (the same as checklist-store.js)
// ---------------------------------------------------------------------------
function clockOk(db, now) {
  if (!(Number(now) >= CLOCK_FLOOR)) return false;
  const tickets = isObj(db && db.tickets) ? db.tickets : {};
  for (const k of Object.keys(tickets)) {
    const at = Number(tickets[k] && tickets[k].updatedAt);
    if (Number.isFinite(at) && at > now + DAY) return false;
  }
  return true;
}
function saveStamp(db, now) {
  if (clockOk(db, now)) return now;
  let newest = 0;
  const tickets = isObj(db && db.tickets) ? db.tickets : {};
  for (const k of Object.keys(tickets)) {
    const at = Number(tickets[k] && tickets[k].updatedAt);
    if (Number.isFinite(at) && at > newest) newest = at;
  }
  return Math.max(Number(now) || 0, newest);
}

// Rebuild the whole file. Returns { db, changed } like checklist-store.clean.
function clean(db, now) {
  const trusted = clockOk(db, now);
  const cutoff = trusted ? now - KEEP_DAYS * DAY : -Infinity;
  const tickets = isObj(db && db.tickets) ? db.tickets : {};
  const before = JSON.stringify(tickets);
  const kept = [];
  for (const k of Object.keys(tickets)) {
    const key = validKey(k);
    if (!key || key !== k) continue;
    const raw = tickets[k];
    const at = Number(raw && raw.updatedAt);
    if (!Number.isFinite(at) || at < cutoff) continue;
    const r = sanitizeRecord(raw, now, !trusted);
    if (r) kept.push([key, r]);
  }
  kept.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out = {};
  for (const [k, r] of kept.slice(0, MAX_TICKETS)) out[k] = r;
  return { db: { version: 1, tickets: out }, changed: JSON.stringify(out) !== before };
}

// ---------------------------------------------------------------------------
// Changes to one record
// ---------------------------------------------------------------------------
class RecordError extends Error {}
const refuse = (msg) => { throw new RecordError(msg); };
const BUSY_MSG = (n) => 'Ticket #' + (n || '?') + ' already has a job in progress on this stick. Finish it first, or delete its job record in Settings > Data on this stick.';
const OTHER_PC = 'This ticket’s job record was made on another PC, so nothing was added to it. Start the job again on this PC.';
const NO_RECORD = 'This ticket has no job record yet, so the change was not saved. Start the job again.';

function newRecord(op, ctx) {
  const run = typeof own(op, 'run') === 'string' ? own(op, 'run') : '';
  const m = RUN_RE.exec(run);
  if (!m || own(op, 'job') !== m[1]) refuse('The job could not be recorded, because it was not recognised. Start the job again.');
  const salt = ctx.newSalt ? ctx.newSalt() : crypto.randomBytes(8).toString('hex');
  return {
    v: 1, ticketNumber: ctx.ticketNumber || null, run, job: m[1],
    pc: pcHash(salt, ctx.machineId), tech: cleanTech(own(op, 'tech')),
    startedAt: time(own(op, 'startedAt'), ctx.limit) || Math.min(Number(m[2]), ctx.limit),
    finishedAt: 0, updatedAt: ctx.now,
    answers: cleanAnswers(own(op, 'answers')), steps: {}, salt,
    before: null, after: null, scan: { before: null, after: null },
    changes: emptyChanges(), notes: '', reported: { saved: 0, printed: 0, posted: 0 },
    partial: { before: [], after: [], skipped: [] },
  };
}
function unionNames(a, b, max) { return nameList((a || []).concat(b || []), max); }

function applyChange(rec, kind, data, ctx) {
  const c = rec.changes;
  if (!isObj(data)) return;
  switch (kind) {
    case 'debloat': {
      const names = nameList(own(data, 'removed'), 60);
      c.debloat.n = Math.min(100000, c.debloat.n + (Array.isArray(own(data, 'removed')) ? Math.min(1000, own(data, 'removed').length) : (int(own(data, 'n'), 0, 1000) || 0)));
      c.debloat.failed = Math.min(100000, c.debloat.failed + (int(own(data, 'failed'), 0, 1000) || 0));
      c.debloat.names = unionNames(c.debloat.names, names, 60);
      break;
    }
    case 'privacy': {
      const items = privItems(own(data, 'applied'), 40);
      const have = new Set(c.privacy.items.map((i) => i.id));
      for (const it of items) if (!have.has(it.id) && c.privacy.items.length < 40) { c.privacy.items.push(it); have.add(it.id); }
      c.privacy.failed = Math.min(1000, c.privacy.failed + (int(own(data, 'failed'), 0, 1000) || 0));
      if (own(data, 'restorePoint') === true) c.privacy.restorePoint = true;
      break;
    }
    case 'startup': {
      const name = cleanName(own(data, 'name'), 80);
      if (!name) return;
      const lc = name.toLowerCase();
      const inOff = c.startup.off.some((x) => x.toLowerCase() === lc);
      if (own(data, 'off') === true) {
        // Switched off: if this job switched it on earlier, that is undone;
        // otherwise it is a start-up item this job stopped.
        const wasOn = c.startup.on.some((x) => x.toLowerCase() === lc);
        c.startup.on = c.startup.on.filter((x) => x.toLowerCase() !== lc);
        if (!wasOn && !inOff && c.startup.off.length < 60) c.startup.off.push(name);
      } else if (own(data, 'off') === false) {
        if (inOff) c.startup.off = c.startup.off.filter((x) => x.toLowerCase() !== lc);
        else if (!c.startup.on.some((x) => x.toLowerCase() === lc) && c.startup.on.length < 60) c.startup.on.push(name);
      }
      break;
    }
    case 'drivers': {
      c.drivers.n = Math.min(10000, c.drivers.n + (int(own(data, 'n'), 0, 1000) || 0));
      if (own(data, 'restart') === true) c.drivers.restart = true;
      break;
    }
    case 'repairs': {
      const r = cleanRepair({ a: own(data, 'action'), ok: own(data, 'ok'), x: own(data, 'exit'), o: own(data, 'outcome'), at: own(data, 'at') || ctx.now }, ctx.limit);
      if (r) { c.repairs.push(r); if (c.repairs.length > 30) c.repairs = c.repairs.slice(-30); }
      break;
    }
    case 'cleanup': {
      c.cleanup.mb = Math.min(100000000, c.cleanup.mb + (int(own(data, 'mb'), 0, 10000000) || 0));
      break;
    }
    case 'flags': {
      for (const k of FLAGS) if (own(data, k) === true) c.flags[k] = true;
      break;
    }
    case 'thermal': {
      // The latest readings replace the earlier ones (a repeat run replaces "after").
      const th = cleanThermal(data);
      if (th) c.thermal = th;
      break;
    }
    default: refuse('That change to the job record was not understood, so nothing was saved.');
  }
}

// Apply a list of ops to a record (null when the ticket has none yet).
// ctx = { now, limit, machineId, ticketNumber, newSalt? }. Returns the new
// record; throws RecordError (with a message for the technician) when the
// whole update must be refused. Nothing is changed in `record` itself.
function applyOps(record, ops, ctx) {
  if (!Array.isArray(ops) || !ops.length) refuse('There was nothing to save in the job record.');
  if (ops.length > MAX_OPS) refuse('Too many changes were sent at once, so nothing was saved. Try again.');
  const c = Object.assign({ now: Date.now() }, ctx || {});
  c.limit = Number.isFinite(c.limit) ? c.limit : c.now;
  let rec = record ? JSON.parse(JSON.stringify(record)) : null;
  for (const op of ops) {
    if (!isObj(op) || typeof op.op !== 'string') refuse('That change to the job record was not understood, so nothing was saved.');
    if (op.op === 'start') {
      const run = own(op, 'run');
      if (rec && rec.run === run) {
        // The same job again (a restart): keep everything, refresh the answers.
        if (rec.pc !== pcHash(rec.salt, c.machineId)) refuse(OTHER_PC);
        if (isObj(own(op, 'answers'))) rec.answers = cleanAnswers(own(op, 'answers'));
        const t = cleanTech(own(op, 'tech'));
        if (t) rec.tech = t;
      } else {
        if (rec && !rec.finishedAt && (c.now - Number(rec.updatedAt || 0)) < BUSY_MS) refuse(BUSY_MSG(rec.ticketNumber || c.ticketNumber));
        rec = newRecord(op, c);
      }
      continue;
    }
    if (!rec) refuse(NO_RECORD);
    if (rec.pc !== pcHash(rec.salt, c.machineId)) refuse(OTHER_PC);
    switch (op.op) {
      case 'before': {
        if (rec.finishedAt) break; // a late reading after Finish is never "before"
        const snap = cleanSnap(own(op, 'snap'), rec.salt, c.limit);
        if (!snap) break;
        rec.before = rec.before || { at: snap.at || c.now, src: snap.src };
        for (const k of METRICS) {
          if (snap[k] === undefined || rec.before[k] !== undefined) continue; // write-once per reading
          rec.before[k] = snap[k];
          rec.before.from = rec.before.from || {};
          rec.before.from[k] = { src: snap.src, at: snap.at || c.now };
        }
        if (snap.at && (!rec.before.at || snap.at < rec.before.at)) rec.before.at = snap.at;
        break;
      }
      case 'after': {
        const snap = cleanSnap(own(op, 'snap'), rec.salt, c.limit);
        if (snap) { if (!snap.at) snap.at = c.now; if (!snap.src) snap.src = 'finish'; rec.after = snap; }
        break;
      }
      case 'scan': {
        const f = cleanScan(own(op, 'facts'), c.limit);
        if (!f) break;
        if (!rec.scan.before) rec.scan.before = f; else rec.scan.after = f;
        break;
      }
      case 'change': {
        if (rec.finishedAt) break;
        applyChange(rec, own(op, 'kind'), own(op, 'data'), c);
        break;
      }
      case 'steps': {
        if (rec.finishedAt) break;
        rec.steps = cleanSteps(own(op, 'steps'), c.limit);
        if (isObj(own(op, 'answers'))) rec.answers = cleanAnswers(own(op, 'answers'));
        break;
      }
      case 'notes': rec.notes = cleanNotes(own(op, 'text')); break;
      case 'tech': { const t = cleanTech(own(op, 'name')); if (t || own(op, 'name') === '') rec.tech = t; break; }
      case 'finish': {
        if (isObj(own(op, 'steps'))) rec.steps = cleanSteps(own(op, 'steps'), c.limit);
        if (isObj(own(op, 'answers'))) rec.answers = cleanAnswers(own(op, 'answers'));
        if (!rec.finishedAt) rec.finishedAt = time(own(op, 'finishedAt'), c.limit) || c.limit;
        break;
      }
      case 'reported': {
        const how = own(op, 'how');
        if (!REPORTED.includes(how)) refuse('That change to the job record was not understood, so nothing was saved.');
        rec.reported[how] = c.limit;
        if (own(op, 'step') === true) rec.steps.report = { st: 'done', at: c.limit };
        break;
      }
      case 'partial': {
        const ph = own(op, 'phase');
        if (!['before', 'after', 'skipped'].includes(ph)) break;
        const keys = Array.isArray(own(op, 'keys')) ? own(op, 'keys').filter((x) => typeof x === 'string' && PARTIAL_KEYS.has(x)) : [];
        rec.partial[ph] = [...new Set(rec.partial[ph].concat(keys))];
        if (own(op, 'clear') === true) rec.partial[ph] = keys;
        break;
      }
      case 'adopted': if (!rec.finishedAt) rec.changes.adopted = true; break;
      default: refuse('That change to the job record was not understood, so nothing was saved.');
    }
  }
  if (rec) {
    if (c.ticketNumber) rec.ticketNumber = c.ticketNumber;
    rec.updatedAt = c.now;
  }
  return rec;
}

// What the renderer may see of a record: never the salt or the PC hash.
function publicRecord(rec, machineId) {
  if (!rec) return null;
  const out = JSON.parse(JSON.stringify(rec));
  const samePc = !!rec.pc && rec.pc === pcHash(rec.salt, machineId);
  delete out.salt; delete out.pc;
  out.samePc = samePc;
  return out;
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------
// One read-change-write at a time, for every user of the file (the IPC
// handlers here and Settings > Data on this stick).
function makeSerial() {
  let q = Promise.resolve();
  return (fn) => { const run = q.then(fn, fn); q = run.catch(() => {}); return run; };
}
const serial = makeSerial();
const FILE = 'job-records.json';

function createFileStore(opts) {
  const o = opts || {};
  const fileOf = () => (typeof o.file === 'function' ? o.file() : o.file);
  const machineId = () => { try { return typeof o.machineId === 'function' ? o.machineId() : String(o.machineId || ''); } catch { return ''; } };
  const report = (what, e) => { try { if (o.onError) o.onError(what, (e && (e.code || e.message)) || ''); } catch { /* ignore */ } };
  const nowOf = () => (typeof o.now === 'function' ? o.now() : Date.now());

  async function readRaw() {
    const p = fileOf();
    let raw;
    try { raw = await fsp.readFile(p, 'utf8'); } catch { return { version: 1, tickets: {} }; }
    try {
      const j = JSON.parse(raw);
      return isObj(j) && isObj(j.tickets) ? j : { version: 1, tickets: {} };
    } catch (e) {
      // Keep a copy of a file that cannot be read (only the newest copy is kept).
      try { await fsp.copyFile(p, p + '.corrupt-' + Date.now() + '.bak'); } catch { /* ignore */ }
      try { require('./stale-files').sweep(p).catch(() => {}); } catch { /* ignore */ }
      report('read', e);
      return { version: 1, tickets: {} };
    }
  }
  async function write(db) {
    const p = fileOf();
    const tmp = p + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try {
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(tmp, JSON.stringify(db), 'utf8');
      await fsp.rename(tmp, p);
      return true;
    } catch (e) {
      try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
      report('write', e);
      return false;
    }
  }
  async function readClean() {
    const { db, changed } = clean(await readRaw(), nowOf());
    if (changed) await write(db);
    return db;
  }

  function get(ticketId) {
    const key = validKey(ticketId);
    if (!key) return Promise.resolve(null);
    return serial(async () => publicRecord((await readClean()).tickets[key] || null, machineId()));
  }
  // { ok, error? }
  function update(ticketId, ticketNumber, ops) {
    const key = validKey(ticketId);
    return serial(async () => {
      if (!key) return { ok: false, error: 'Load a ticket first. A job record is only kept against a ticket.' };
      const db = await readClean();
      const now = nowOf();
      const stamp = saveStamp(db, now);
      let rec;
      try {
        rec = applyOps(db.tickets[key] || null, ops, { now: stamp, limit: Math.max(now, stamp), machineId: machineId(), ticketNumber: ticketNum(ticketNumber) });
      } catch (e) {
        if (e instanceof RecordError) return { ok: false, error: e.message };
        throw e;
      }
      const clean1 = sanitizeRecord(rec, stamp, stamp !== now);
      if (!clean1) return { ok: false, error: 'The job record could not be saved, because it was not complete. Start the job again.' };
      db.tickets[key] = clean1;
      const { db: out } = clean(db, now);
      if (!out.tickets[key]) return { ok: false, error: 'The job record could not be saved on the USB stick.' };
      const ok = await write(out);
      return ok ? { ok: true } : { ok: false, error: 'The job record could not be saved on the USB stick. Check the stick is plugged in and not full.' };
    });
  }
  // The ticket a run was recorded against, only for a record made on this PC.
  function findRun(run) {
    if (typeof run !== 'string' || !RUN_RE.test(run)) return Promise.resolve(null);
    return serial(async () => {
      const db = await readClean();
      const id = machineId();
      for (const k of Object.keys(db.tickets)) {
        const r = db.tickets[k];
        if (r.run === run && r.pc === pcHash(r.salt, id)) return { ticketId: k, ticketNumber: r.ticketNumber };
      }
      return null;
    });
  }
  // Windows was reinstalled and the guided job was carried across (jobs-store
  // adoptMoved): the same unfinished run, recorded on this PC under its old
  // machine id, is moved to the new one so the report covers the whole job.
  // Nothing else is changed, and a record made on any other PC is left alone.
  function rehome(ticketId, run, fromMachineId) {
    const key = validKey(ticketId);
    return serial(async () => {
      if (!key || typeof run !== 'string' || !RUN_RE.test(run) || !fromMachineId) return { ok: true, moved: false };
      const db = await readClean();
      const r = db.tickets[key];
      if (!r || r.run !== run || r.finishedAt || r.pc !== pcHash(r.salt, String(fromMachineId))) return { ok: true, moved: false };
      r.pc = pcHash(r.salt, machineId());
      const ok = await write(db);
      return ok ? { ok: true, moved: true } : { ok: false, error: 'The job record could not be moved on the USB stick.' };
    });
  }
  function clear(ticketId) {
    const key = validKey(ticketId);
    return serial(async () => {
      if (!key) return { ok: false, error: 'No ticket is loaded, so there is no job record to delete.' };
      const db = await readClean();
      if (!db.tickets[key]) return { ok: true, removed: 0 };
      delete db.tickets[key];
      const ok = await write(db);
      return ok ? { ok: true, removed: 1 } : { ok: false, error: 'The job record could not be deleted from the USB stick. Check the stick is plugged in, then try again.' };
    });
  }
  return { get, update, findRun, rehome, clear, readRaw };
}

module.exports = {
  validKey, sanitizeRecord, applyOps, publicRecord, clean, clockOk, saveStamp, cleanName, setPrivateWords, cleanTech, usableSerial, hashId, pcHash,
  cleanSnap, cleanScan, createFileStore, serial, makeSerial, RecordError,
  KEEP_DAYS, MAX_TICKETS, MAX_OPS, METRICS, FILE, REPAIRS, INSIGHTS, SCAN_CATS,
};
