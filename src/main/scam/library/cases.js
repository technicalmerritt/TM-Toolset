'use strict';

// Scam case records: one line per finished scam-recovery job, so the shop can
// see which scams its customers meet ("3 seen by us since Oct 2026").
//
// Two small JSON files in the USB stick's data folder, modelled on
// job-record-store.js:
//   scam-cases.json        { schema, cases: [ { id, v, month, type, loss_band,
//                            tags: { tag id: value id or list of value ids },
//                            tools?: [names] } ] }
//   scam-suggestions.json  { schema, suggestions: [ { id, month, text } ] }
//
// Every case is rebuilt here from the library's own fixed lists, so whatever
// the caller sends, a case can only ever hold:
//   - a random id (made from nothing about the customer);
//   - the month (YYYY-MM, never the day);
//   - a scam type id, tag value ids and a loss band id from the library;
//   - the names of remote-control programs, and only names that are on the
//     allow-list the caller passes in (the checker's own list of tools).
// There is no field for a name, an address, a ticket number, a sum of money
// or free text, and nothing that is not one of the above is kept. A case is
// still personal data in the shop's hands: it stays on the stick, is never
// synced, uploaded or logged, and is removed after 24 months.
//
// A "Not on the list" suggestion is a separate one-line note the technician
// types. It is kept in its own file, and refused when it looks as if it holds
// an email address, a phone number, a ticket number or a postcode.
//
// All file access goes through an fs-like object and a base folder passed in
// (createStore), so the tests run on a temp folder. Nothing here throws to
// the caller: every call resolves to { ok, ... } with flags. A file that
// cannot be read as a case list is never written over: it is moved aside as
// <file>.corrupt-<time>.bak first (the name stale-files.js and stickdata.js
// already know). The only thing ever reported for the log is counts.

const path = require('node:path');
const nodeCrypto = require('node:crypto');

const STORE_ID = 'scam-cases';
const FILE = 'scam-cases.json';
const SCHEMA = 'tm-scam-cases/1';
const CASES_KEY = 'cases';
const SUGGESTIONS_STORE_ID = 'scam-suggestions';
const SUGGESTIONS_FILE = 'scam-suggestions.json';
const SUGGESTIONS_SCHEMA = 'tm-scam-suggestions/1';
const SUGGESTIONS_KEY = 'suggestions';

const KEEP_MONTHS = 24;
// The same keep period for "Data on this stick", which counts in days. Two
// years with a leap day, so that screen never removes a case before the
// month rule here would.
const KEEP_DAYS = 731;
const MAX_CASES = 5000;
const MAX_SUGGESTIONS = 200;
const MAX_SUGGESTION_CHARS = 200;
const MAX_TOOLS = 8;
const MAX_ALLOWED_TOOLS = 1000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
// A PC whose clock is outside these is not trusted to date or age anything
// (the same floor as stickdata.js and job-record-store.js).
const CLOCK_FLOOR = Date.UTC(2026, 0, 1);
const CLOCK_CEILING = Date.UTC(2100, 0, 1);
const MIN_MONTH = '2026-01';

const MONTH_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const CASE_ID_RE = /^c-[0-9a-f]{8,16}$/;
const SUGGESTION_ID_RE = /^s-[0-9a-f]{8,16}$/;
// The name of a remote-control program as the checker lists it ("AnyDesk",
// "GoTo Resolve (GoToAssist)"). Plain ASCII, short, and never four digits in
// a row.
const TOOL_RE = /^[A-Za-z0-9][A-Za-z0-9 .,'+&()/_-]{0,39}$/;
const LOSS_KEY = 'loss_band';
// A loss band that says no band was given; left out of the "usual loss".
const LOSS_NOT_SAID = 'not-said';
const CASE_FIELDS = new Set(['month', 'typeId', 'tags', 'lossBand', 'tools']);
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------------------
// Months
// ---------------------------------------------------------------------------
const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const isMonth = (m) => typeof m === 'string' && MONTH_RE.test(m);
const timeOf = (now) => (now instanceof Date ? now.getTime() : Number(now));
const clockOk = (now) => { const t = timeOf(now); return Number.isFinite(t) && t >= CLOCK_FLOOR && t < CLOCK_CEILING; };

// The month a time falls in, in this PC's own time zone: "2026-12". '' when
// the time is not a real one.
function monthOf(now) {
  const d = new Date(timeOf(now));
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  if (y < 1000 || y > 9999) return '';
  return String(y) + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
// "2026-10" -> "Oct 2026", for "3 seen by us since Oct 2026". '' when not a month.
function monthLabel(m) {
  return isMonth(m) ? MONTH_NAMES[Number(m.slice(5, 7)) - 1] + ' ' + m.slice(0, 4) : '';
}
// The last moment of a month, never later than `now`: the age "Data on this
// stick" goes by, so "older than N days" only takes a case whose whole month
// is that old.
function monthEnd(m, now) {
  if (!isMonth(m)) return NaN;
  const end = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1).getTime() - 1;
  return Number.isFinite(now) ? Math.min(end, now) : end;
}

// Why a month cannot be used for a new case ('' when it can).
function monthProblem(month, now) {
  if (!isMonth(month)) return 'month';
  if (month < MIN_MONTH) return 'month-early';
  const cur = monthOf(now);
  if (!cur) return 'month-future';
  // One month of leeway, for a caller that worked the month out in UTC.
  if (monthIndex(month) > monthIndex(cur) + 1) return 'month-future';
  if (monthIndex(month) < monthIndex(cur) - KEEP_MONTHS) return 'month-old';
  return '';
}

// ---------------------------------------------------------------------------
// The library's lists, indexed once
// ---------------------------------------------------------------------------
function indexLibrary(lib) {
  const t = lib.getCaseTags();
  const lists = new Map();
  for (const src of [t.case_tags, t.optional_case_tags]) {
    for (const key of Object.keys(src || {})) {
      const ids = src[key].values.map((v) => v.id);
      lists.set(key, { many: src[key].pick === 'many', ids, set: new Set(ids), label: String(src[key].label || key) });
    }
  }
  const loss = lists.get(LOSS_KEY);
  if (!loss) throw new Error('no loss bands');
  const types = new Map();
  const groups = [];
  for (const g of lib.getGroups()) {
    groups.push(g.id);
    for (const id of g.types) types.set(id, g.id);
  }
  return { lists, types, groups, bands: loss.ids, bandSet: loss.set };
}

// The allow-list of tool names: lower-case name -> the spelling to store.
function toolAllowList(list) {
  const map = new Map();
  for (const v of Array.isArray(list) ? list.slice(0, MAX_ALLOWED_TOOLS) : []) {
    if (typeof v !== 'string') continue;
    const name = v.trim();
    if (!TOOL_RE.test(name) || /\d{4}/.test(name)) continue;
    if (!map.has(name.toLowerCase())) map.set(name.toLowerCase(), name);
  }
  return map;
}

// ---------------------------------------------------------------------------
// One case, rebuilt from the library's lists
// ---------------------------------------------------------------------------
// { ok, value? } for the answer to one tag. value is undefined when it was
// not answered.
function pickOne(v, list) {
  let x = v;
  if (Array.isArray(x)) {
    if (x.length === 0) return { ok: true };
    if (x.length !== 1) return { ok: false };
    x = x[0];
  }
  if (x == null || x === '') return { ok: true };
  if (typeof x !== 'string' || !list.set.has(x)) return { ok: false };
  return { ok: true, value: x };
}
function pickMany(v, list) {
  if (v == null || v === '') return { ok: true };
  const arr = Array.isArray(v) ? v : [v];
  if (arr.length > list.ids.length * 2 + 4) return { ok: false };
  const chosen = new Set();
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i];
    if (typeof x !== 'string' || !list.set.has(x)) return { ok: false };
    chosen.add(x);
  }
  // Always in the library's own order, each id once.
  const value = list.ids.filter((id) => chosen.has(id));
  return value.length ? { ok: true, value } : { ok: true };
}

// Build a case from what the caller sent. Pure. ix = indexLibrary(library);
// ctx = { now, allow: Map from toolAllowList }.
// -> { ok: true, record (without an id), ignored, toolsDropped }
//  | { ok: false, code, label? }   (label: the question whose answer was wrong)
function buildCase(input, ix, ctx) {
  const bad = (code, label) => ({ ok: false, code, label: label || '' });
  if (!isObj(input)) return bad('input');
  const month = own(input, 'month');
  const mp = monthProblem(month, ctx.now);
  if (mp) return bad(mp);
  const typeId = own(input, 'typeId');
  if (typeof typeId !== 'string' || !ix.types.has(typeId)) return bad('type');

  const tagsIn = own(input, 'tags');
  if (tagsIn != null && !isObj(tagsIn)) return bad('tags');
  const tags = {};
  let lossFromTags;
  if (tagsIn) {
    const keys = Object.keys(tagsIn);
    if (keys.length > 64) return bad('tags');
    for (const k of keys) if (!ix.lists.has(k)) return bad('tag-key');
    for (const [key, list] of ix.lists) {
      const r = (list.many ? pickMany : pickOne)(own(tagsIn, key), list);
      if (!r.ok) return key === LOSS_KEY ? bad('loss') : bad('tag', list.label);
      if (r.value === undefined) continue;
      if (key === LOSS_KEY) lossFromTags = r.value; else tags[key] = r.value;
    }
  }
  const lossIn = own(input, 'lossBand');
  let loss;
  if (lossIn == null || lossIn === '') loss = lossFromTags;
  else if (typeof lossIn === 'string' && ix.bandSet.has(lossIn) && (lossFromTags === undefined || lossFromTags === lossIn)) loss = lossIn;
  if (loss === undefined) return bad('loss');

  const toolsIn = own(input, 'tools');
  if (toolsIn != null && !Array.isArray(toolsIn)) return bad('tools');
  const tools = [];
  let toolsDropped = 0;
  if (toolsIn) {
    const n = Math.min(toolsIn.length, 64);
    toolsDropped += toolsIn.length - n;
    for (let i = 0; i < n; i++) {
      const t = toolsIn[i];
      const name = typeof t === 'string' ? ctx.allow.get(t.trim().toLowerCase()) : undefined;
      if (!name || tools.length >= MAX_TOOLS) { toolsDropped++; continue; }
      if (!tools.includes(name)) tools.push(name);
    }
  }

  const record = { id: '', v: 1, month, type: typeId, loss_band: loss, tags };
  if (tools.length) record.tools = tools;
  return { ok: true, record, ignored: Object.keys(input).filter((k) => !CASE_FIELDS.has(k)).length, toolsDropped };
}

// A case read back from the file, rebuilt by the same rules. null when it is
// not a case this library knows (so it is not counted, and not written back).
function cleanStored(raw, ix) {
  if (!isObj(raw)) return null;
  const id = own(raw, 'id');
  if (typeof id !== 'string' || !CASE_ID_RE.test(id)) return null;
  if (own(raw, 'v') !== 1) return null;
  const month = own(raw, 'month');
  if (!isMonth(month) || month < MIN_MONTH) return null;
  const type = own(raw, 'type');
  if (typeof type !== 'string' || !ix.types.has(type)) return null;
  const loss = own(raw, LOSS_KEY);
  if (typeof loss !== 'string' || !ix.bandSet.has(loss)) return null;
  const tagsIn = own(raw, 'tags');
  if (tagsIn != null && !isObj(tagsIn)) return null;
  const tags = {};
  if (tagsIn) {
    for (const k of Object.keys(tagsIn)) if (k === LOSS_KEY || !ix.lists.has(k)) return null;
    for (const [key, list] of ix.lists) {
      if (key === LOSS_KEY) continue;
      const v = own(tagsIn, key);
      if (v === undefined) continue;
      if (list.many ? !Array.isArray(v) || !v.length : typeof v !== 'string') return null;
      const r = (list.many ? pickMany : pickOne)(v, list);
      if (!r.ok || r.value === undefined) return null;
      tags[key] = r.value;
    }
  }
  const out = { id, v: 1, month, type, loss_band: loss, tags };
  // The allow-list was applied when the case was saved. Here only the shape
  // is checked, so a store opened without the checker's list (to prune, say)
  // does not strip the tools from every case.
  const toolsIn = own(raw, 'tools');
  if (Array.isArray(toolsIn)) {
    const tools = [];
    for (const t of toolsIn.slice(0, 64)) {
      if (typeof t !== 'string' || !TOOL_RE.test(t) || /\d{4}/.test(t) || tools.includes(t) || tools.length >= MAX_TOOLS) continue;
      tools.push(t);
    }
    if (tools.length) out.tools = tools;
  }
  return out;
}

// Every usable case in a raw list. -> { items, invalid }
function cleanCases(list, ix) {
  const items = [];
  const seen = new Set();
  let invalid = 0;
  for (const raw of list) {
    const c = cleanStored(raw, ix);
    if (!c || seen.has(c.id)) { invalid++; continue; }
    seen.add(c.id);
    items.push(c);
  }
  return { items, invalid };
}

// Cases whose month is more than 24 months before the month `now` falls in
// are removed. Nothing is removed when the clock cannot be trusted.
function pruneCases(cases, now) {
  const t = timeOf(now);
  if (!clockOk(t)) return { kept: cases.slice(), removed: 0, clock: false };
  const cutoff = pruneCutoff(t);
  const kept = cases.filter((c) => !tooOld(c, cutoff));
  return { kept, removed: cases.length - kept.length, clock: true };
}
// The first month still kept at time t, as a month number.
const pruneCutoff = (t) => monthIndex(monthOf(t)) - KEEP_MONTHS;
// An entry (a case or a suggestion, as stored) dated before the cutoff. An
// entry with no usable month is never aged out.
const tooOld = (el, cutoff) => isObj(el) && isMonth(own(el, 'month')) && monthIndex(own(el, 'month')) < cutoff;

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------
// Per type: count, first and last month, the three tools seen most, and the
// usual loss band. Per group: count, first and last month. Every type and
// group in the library is there, with zeros when nothing has been seen.
function computeStats(cases, ix) {
  const span = () => ({ count: 0, firstMonth: null, lastMonth: null });
  const note = (s, month) => {
    s.count++;
    if (!s.firstMonth || month < s.firstMonth) s.firstMonth = month;
    if (!s.lastMonth || month > s.lastMonth) s.lastMonth = month;
  };
  const all = span();
  const types = {};
  const groups = {};
  const work = new Map();
  for (const g of ix.groups) groups[g] = span();
  for (const id of ix.types.keys()) { types[id] = span(); work.set(id, { tools: new Map(), bands: new Map() }); }
  for (const c of cases) {
    const w = work.get(c.type);
    if (!w) continue;
    note(all, c.month);
    note(types[c.type], c.month);
    note(groups[ix.types.get(c.type)], c.month);
    for (const t of c.tools || []) w.tools.set(t, (w.tools.get(t) || 0) + 1);
    w.bands.set(c.loss_band, (w.bands.get(c.loss_band) || 0) + 1);
  }
  for (const [id, w] of work) {
    types[id].tools = [...w.tools].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, 3);
    // The band chosen most often among the cases where one was given. On a
    // tie, the larger loss.
    let best = null; let bestN = 0;
    const lossBands = {};
    for (const band of ix.bands) {
      const n = w.bands.get(band) || 0;
      if (!n) continue;
      lossBands[band] = n;
      if (band !== LOSS_NOT_SAID && n >= bestN) { best = band; bestN = n; }
    }
    types[id].lossBand = best;
    types[id].lossBands = lossBands;
  }
  return { total: all.count, firstMonth: all.firstMonth, lastMonth: all.lastMonth, types, groups };
}
const emptyStats = (ix) => (ix ? computeStats([], ix) : { total: 0, firstMonth: null, lastMonth: null, types: {}, groups: {} });

// ---------------------------------------------------------------------------
// A "Not on the list" suggestion
// ---------------------------------------------------------------------------
const SUGGEST_MSG = {
  input: 'That note was not saved, because there was nothing to save. Type one line describing the scam, then try again.',
  empty: 'That note was not saved, because it was empty. Type one line describing the scam, then try again.',
  long: 'That note was not saved, because it is far too long. Describe the scam in one line, then try again.',
  email: 'That note was not saved, because it looks as if it has an email address in it. Take it out and describe the scam in general words.',
  number: 'That note was not saved, because it has a long number in it, which could be a phone number, a ticket number or a sum of money. Take the number out and try again.',
  ticket: 'That note was not saved, because it looks as if it has a ticket or reference number in it. Take the number out and try again.',
  postcode: 'That note was not saved, because it looks as if it has a postcode in it. Take it out and describe the scam in general words.',
};
// What in a line looks like something that could identify a person ('' when
// nothing does).
function suggestionProblem(line) {
  if (/[^\s@]\s?@\s?[^\s@]/.test(line) || /\S\s?[([{]\s?at\s?[)\]}]\s?\S/i.test(line)) return 'email';
  if (/#\s?\d/.test(line) || /\b(?:ticket|job|ref|reference|invoice|order|case)\s*(?:no\.?|number|num)?\s*[:.#]?\s*\d/i.test(line)) return 'ticket';
  // Four digits in a row, or five or more digits with only spaces or
  // punctuation between them (a phone number however it is spaced).
  if (/\d{4}/.test(line) || /(?:\d[\s().,+\-_/]*){5,}/.test(line)) return 'number';
  if (/\b[A-Za-z]{1,2}\d[A-Za-z\d]?\s?\d[A-Za-z]{2}\b/.test(line)) return 'postcode';
  return '';
}
// One line, trimmed and capped. -> { ok: true, text } | { ok: false, code, error }
// The checks run on the whole line before it is cut to length, and again on
// what is left.
function checkSuggestion(text) {
  const bad = (code) => ({ ok: false, code, error: SUGGEST_MSG[code] });
  if (typeof text !== 'string') return bad('input');
  if (text.length > 20000) return bad('long');
  // NFKC folds look-alikes (full-width digits and @) to the plain ones.
  const line = text.normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!line) return bad('empty');
  const out = Array.from(line).slice(0, MAX_SUGGESTION_CHARS).join('').trim();
  const why = suggestionProblem(line) || suggestionProblem(out);
  if (why) return bad(why);
  return { ok: true, text: out };
}
// A suggestion read back from the file: the same checks again.
function cleanSuggestion(raw) {
  if (!isObj(raw)) return null;
  const id = own(raw, 'id');
  if (typeof id !== 'string' || !SUGGESTION_ID_RE.test(id)) return null;
  const month = own(raw, 'month');
  const r = checkSuggestion(own(raw, 'text'));
  if (!r.ok) return null;
  return { id, month: isMonth(month) ? month : '', text: r.text };
}
function cleanSuggestions(list) {
  const items = [];
  const seen = new Set();
  let invalid = 0;
  for (const raw of list) {
    const s = cleanSuggestion(raw);
    if (!s || seen.has(s.id)) { invalid++; continue; }
    seen.add(s.id);
    items.push(s);
  }
  return { items, invalid };
}

// ---------------------------------------------------------------------------
// The files
// ---------------------------------------------------------------------------
// Node's fs, fs.promises, or anything shaped like fs.promises. Needs
// readFile, writeFile, rename and lstat; uses mkdir, rm (or unlink) and
// copyFile when they are there.
function ioOf(fsLike) {
  if (!fsLike || (typeof fsLike !== 'object' && typeof fsLike !== 'function')) return null;
  const p = fsLike.promises && typeof fsLike.promises.readFile === 'function' ? fsLike.promises : fsLike;
  for (const k of ['readFile', 'writeFile', 'rename', 'lstat']) if (typeof p[k] !== 'function') return null;
  return p;
}
const isMissing = (e) => !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
// What is reported about a failure: the system's short code only (ENOSPC),
// never a message, which can hold a path.
const errCode = (e) => (e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,24}$/.test(e.code) ? e.code : '');

// Read a list file without changing anything.
// -> { state: 'missing' | 'ok' | 'corrupt' | 'blocked' | 'unreadable', list, bytes, code? }
//   corrupt:    there, but not a list this version can read
//   blocked:    not an ordinary file (a link or a folder): never read or written
//   unreadable: could not be read at all (stick pulled, say): never written over
async function rawRead(io, file, schema, key) {
  let st;
  try { st = await io.lstat(file); }
  catch (e) { return isMissing(e) ? { state: 'missing', list: [], bytes: 0 } : { state: 'unreadable', list: [], bytes: 0, code: errCode(e) }; }
  if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) || typeof st.isFile !== 'function' || !st.isFile()) return { state: 'blocked', list: [], bytes: 0 };
  const bytes = Number(st.size) || 0;
  if (bytes > MAX_FILE_BYTES) return { state: 'corrupt', list: [], bytes };
  let text;
  try { text = await io.readFile(file, 'utf8'); }
  catch (e) { return isMissing(e) ? { state: 'missing', list: [], bytes: 0 } : { state: 'unreadable', list: [], bytes, code: errCode(e) }; }
  let j;
  try { j = JSON.parse(String(text).replace(/^\ufeff/, '')); } catch { return { state: 'corrupt', list: [], bytes }; }
  if (!isObj(j) || own(j, 'schema') !== schema || !Array.isArray(own(j, key))) return { state: 'corrupt', list: [], bytes };
  return { state: 'ok', list: own(j, key), bytes };
}

async function removeQuietly(io, p) {
  try {
    if (typeof io.rm === 'function') await io.rm(p, { force: true });
    else if (typeof io.unlink === 'function') await io.unlink(p);
  } catch { /* ignore */ }
}
// Temp file, then rename over the real one. -> '' when written, else a code.
async function writeAtomic(io, file, text, rand) {
  const tmp = file + '.tmp-' + process.pid + '-' + rand(3).toString('hex');
  try {
    if (typeof io.mkdir === 'function') await io.mkdir(path.dirname(file), { recursive: true });
    await io.writeFile(tmp, text, 'utf8');
    await io.rename(tmp, file);
    return '';
  } catch (e) {
    await removeQuietly(io, tmp);
    return errCode(e) || 'FAILED';
  }
}
// A free name for the copy kept aside: <file>.corrupt-<time>.bak
async function asideName(io, file, now) {
  let t = Number.isFinite(now) && now > 0 ? Math.floor(now) : Date.now();
  for (let i = 0; i < 50; i++, t++) {
    const p = file + '.corrupt-' + t + '.bak';
    try { await io.lstat(p); } catch (e) { if (isMissing(e)) return p; return ''; }
  }
  return '';
}
// Move a file that cannot be read out of the way. true when it was moved.
async function moveAside(io, file, now) {
  const p = await asideName(io, file, now);
  if (!p) return false;
  try { await io.rename(file, p); return true; } catch { return false; }
}
// Keep a copy of a file some of whose entries are about to be left out.
async function copyAside(io, file, now) {
  const p = await asideName(io, file, now);
  if (!p) return false;
  try {
    if (typeof io.copyFile === 'function') await io.copyFile(file, p);
    else await io.writeFile(p, await io.readFile(file, 'utf8'), 'utf8');
    return true;
  } catch { await removeQuietly(io, p); return false; }
}

// One read-change-write at a time, for every user of the two files (the
// stores made here and "Data on this stick").
function makeSerial() {
  let q = Promise.resolve();
  return (fn) => { const run = q.then(fn, fn); q = run.catch(() => {}); return run; };
}
const serial = makeSerial();

// ---------------------------------------------------------------------------
// Messages for the technician (plain UK English; never any of what was sent)
// ---------------------------------------------------------------------------
const CASE_MSG = {
  input: 'The case was not saved, because it was not understood. Fill in the questions again, then try again.',
  month: 'The case was not saved, because its month was not a year and a month (for example 2026-12).',
  'month-early': 'The case was not saved, because its month is before 2026. Check the date and time on this PC, then try again.',
  'month-future': 'The case was not saved, because its month is later than the date on this PC. Check the date and time on this PC, then try again.',
  'month-old': 'The case was not saved, because its month is more than 24 months ago, and cases that old are not kept.',
  type: 'The case was not saved, because the scam type was not one in the library. Pick the type from the list again.',
  tags: 'The case was not saved, because the answers were not understood. Answer the questions again, then try again.',
  'tag-key': 'The case was not saved, because one of the answers was for a question the library does not have. Answer the questions again, then try again.',
  tag: 'The case was not saved, because one of the answers was not one in the list. Answer the questions again, then try again.',
  loss: 'The case was not saved, because the money lost must be one of the bands in the list, not a figure. Pick a band, then try again.',
  tools: 'The case was not saved, because the list of remote-control programs was not understood. Try again.',
};
const FILE_MSG = {
  library: 'The scam library could not be loaded, so nothing was saved. Close TM Toolset, open it again and try again.',
  'no-stick': 'Nothing was saved, because the data folder on the USB stick could not be found. Check the stick is plugged in, then try again.',
  blocked: 'Nothing was saved, because the list on the USB stick is not an ordinary file. Ask whoever looks after the stick to check its data folder.',
  unreadable: 'Nothing was saved, because the list on the USB stick could not be read. Check the stick is plugged in, then try again.',
  aside: 'Nothing was saved. The list on the USB stick is damaged and a copy of it could not be kept, so it was left as it is. Check the stick is not full or write-protected, then try again.',
  write: 'Check the stick is plugged in and not full, then try again.',
  failed: 'Something went wrong and nothing was saved. Try again.',
};

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------
// opts:
//   fs           fs-like object (node:fs, fs.promises or the same shape)
//   dir          the stick's data folder (absolute), or a function giving it
//   tools        the allow-list of remote-control program names, or a
//                function giving it. With no list, no tool name is kept.
//   library      the scam library (default: ./library.js)
//   now          () -> milliseconds (default Date.now)
//   randomBytes  (n) -> Buffer (default crypto.randomBytes)
//   onEvent      (name, counts) for the log: a fixed word and numbers only
function createStore(opts) {
  const o = isObj(opts) ? opts : {};
  const io = ioOf(o.fs);
  const rand = typeof o.randomBytes === 'function' ? o.randomBytes : nodeCrypto.randomBytes;
  const nowOf = () => { const n = typeof o.now === 'function' ? timeOf(o.now()) : Date.now(); return Number.isFinite(n) ? n : Date.now(); };
  const fileOf = (name) => {
    const d = typeof o.dir === 'function' ? o.dir() : o.dir;
    return typeof d === 'string' && d && path.isAbsolute(d) ? path.join(d, name) : '';
  };
  const allowOf = () => toolAllowList(typeof o.tools === 'function' ? o.tools() : o.tools);
  let ix = null;
  const ixOf = () => {
    if (ix) return ix;
    try { ix = indexLibrary(o.library || require('./library.js')); } catch { ix = null; }
    return ix;
  };
  // Counts only: every value that is not a whole number is left out, apart
  // from the system's own short error code.
  const event = (name, counts) => {
    if (typeof o.onEvent !== 'function') return;
    const out = {};
    for (const k of Object.keys(counts || {})) {
      const v = counts[k];
      if (Number.isInteger(v)) out[k] = v;
      else if (k === 'code' && typeof v === 'string' && /^[A-Z][A-Z0-9_]{1,24}$/.test(v)) out[k] = v;
    }
    try { o.onEvent(name, out); } catch { /* ignore */ }
  };
  const fail = (code, error, extra) => Object.assign({ ok: false, code, error }, extra || {});
  // Queue the work, and turn anything unexpected into a result.
  const run = (fn, onFail) => serial(async () => {
    try { return await fn(); }
    catch { event('failed', {}); return onFail ? onFail() : fail('failed', FILE_MSG.failed); }
  });
  const newId = (prefix, taken) => {
    for (let i = 0; i < 20; i++) {
      const id = prefix + Buffer.from(rand(i < 10 ? 4 : 8)).toString('hex');
      if (!taken.has(id)) return id;
    }
    return prefix + nodeCrypto.randomBytes(8).toString('hex');
  };

  // Read one of the two lists and keep what is usable.
  // -> { state, items, invalid, bytes, code? }
  async function readList(file, schema, key, cleaner) {
    const r = await rawRead(io, file, schema, key);
    if (r.state !== 'ok') return { state: r.state, items: [], invalid: 0, bytes: r.bytes, code: r.code };
    const c = cleaner(r.list);
    return { state: 'ok', items: c.items, invalid: c.invalid, bytes: r.bytes };
  }
  // Get a list ready to be written back. A damaged file is moved aside
  // first; a file with entries that will be left out is copied aside first.
  // -> { ok: true, items, keptAside, corrupt } | { ok: false, code }
  async function openForWrite(file, st, now) {
    if (st.state === 'blocked') return { ok: false, code: 'blocked' };
    if (st.state === 'unreadable') return { ok: false, code: 'unreadable' };
    if (st.state === 'corrupt') {
      if (!(await moveAside(io, file, now))) return { ok: false, code: 'aside' };
      event('kept-aside', { files: 1 });
      return { ok: true, items: [], keptAside: true, corrupt: true };
    }
    if (st.state === 'ok' && st.invalid > 0) {
      if (!(await copyAside(io, file, now))) return { ok: false, code: 'aside' };
      event('kept-aside', { files: 1, invalid: st.invalid });
      return { ok: true, items: st.items, keptAside: true, corrupt: false };
    }
    return { ok: true, items: st.items, keptAside: false, corrupt: false };
  }

  // Save one case: it is added to the end of the list. Nothing is aged out
  // here (that is prune), so a PC with a wrong clock cannot empty the list by
  // saving a case. extra.replaces: the id of a case to replace (the same job
  // opened again), so it is not counted twice.
  // -> { ok: true, id, record, count, replaced, capped, corrupt, keptAside,
  //      invalid, ignored, toolsDropped }
  //  | { ok: false, code, error }
  function addCase(input, extra) {
    return run(async () => {
      const lib = ixOf();
      if (!lib) return fail('library', FILE_MSG.library);
      const now = nowOf();
      let built;
      try { built = buildCase(input, lib, { now, allow: allowOf() }); } catch { built = { ok: false, code: 'input' }; }
      if (!built.ok) { event('case-refused', {}); return fail(built.code, CASE_MSG[built.code] || CASE_MSG.input, built.label ? { question: built.label } : null); }
      const file = io ? fileOf(FILE) : '';
      if (!file) return fail('no-stick', FILE_MSG['no-stick']);
      const st = await readList(file, SCHEMA, CASES_KEY, (l) => cleanCases(l, lib));
      const open = await openForWrite(file, st, now);
      if (!open.ok) { event('case-not-saved', { code: st.code || '' }); return fail(open.code, FILE_MSG[open.code]); }
      let cases = open.items;
      const rec = built.record;
      const replaces = isObj(extra) && typeof extra.replaces === 'string' && CASE_ID_RE.test(extra.replaces) ? extra.replaces : '';
      const at = replaces ? cases.findIndex((c) => c.id === replaces) : -1;
      if (at >= 0) { rec.id = replaces; cases[at] = rec; }
      else { rec.id = newId('c-', new Set(cases.map((c) => c.id))); cases.push(rec); }
      let capped = 0;
      if (cases.length > MAX_CASES) {
        // Oldest months go first; the case just saved is never the one dropped.
        const order = cases.map((c, i) => ({ c, i })).sort((a, b) => (a.c.month < b.c.month ? -1 : a.c.month > b.c.month ? 1 : a.i - b.i));
        const drop = new Set(order.filter((x) => x.c !== rec).slice(0, cases.length - MAX_CASES).map((x) => x.c));
        capped = drop.size;
        cases = cases.filter((c) => !drop.has(c));
      }
      const code = await writeAtomic(io, file, JSON.stringify({ schema: SCHEMA, cases }), rand);
      if (code) { event('case-not-saved', { code }); return fail('write', 'The case could not be saved on the USB stick. ' + FILE_MSG.write); }
      event('case-saved', { cases: cases.length, capped, invalid: st.invalid, toolsDropped: built.toolsDropped, ignored: built.ignored });
      return {
        ok: true, id: rec.id, record: clone(rec), count: cases.length, replaced: at >= 0,
        capped, corrupt: open.corrupt, keptAside: open.keptAside, invalid: st.invalid,
        ignored: built.ignored, toolsDropped: built.toolsDropped,
      };
    });
  }

  // Counts for the library screen. Reads only; changes nothing.
  // -> { ok, missing, corrupt, invalid, total, firstMonth, lastMonth,
  //      types: { id: { count, firstMonth, lastMonth, tools: [{ name, count }],
  //      lossBand, lossBands } }, groups: { id: { count, firstMonth, lastMonth } } }
  // Missing, damaged or unreadable: the same shape with zeros, and a flag.
  function stats() {
    const flags = { missing: false, corrupt: false, invalid: 0 };
    return run(async () => {
      const lib = ixOf();
      if (!lib) return Object.assign(fail('library', 'The scam library could not be loaded, so the counts cannot be shown. Close TM Toolset and open it again.'), flags, emptyStats(null));
      const file = io ? fileOf(FILE) : '';
      if (!file) return Object.assign(fail('no-stick', 'The counts cannot be shown, because the data folder on the USB stick could not be found. Check the stick is plugged in.'), flags, emptyStats(lib));
      const st = await readList(file, SCHEMA, CASES_KEY, (l) => cleanCases(l, lib));
      if (st.state === 'blocked' || st.state === 'unreadable') {
        event('cases-not-read', { code: st.code || '' });
        return Object.assign(fail(st.state, 'The counts cannot be shown, because the list of cases on the USB stick could not be read. Check the stick is plugged in.'), flags, emptyStats(lib));
      }
      return Object.assign({ ok: true }, flags, { missing: st.state === 'missing', corrupt: st.state === 'corrupt', invalid: st.invalid }, computeStats(st.items, lib));
    }, () => Object.assign(fail('failed', 'The counts cannot be shown, because something went wrong reading them. Try again.'), flags, emptyStats(ix)));
  }

  // Save a "Not on the list" one-liner.
  // -> { ok: true, id, text, count, duplicate, corrupt, keptAside } | { ok: false, code, error }
  function addSuggestion(text) {
    return run(async () => {
      let checked;
      try { checked = checkSuggestion(text); } catch { checked = { ok: false, code: 'input', error: SUGGEST_MSG.input }; }
      if (!checked.ok) { event('suggestion-refused', {}); return fail(checked.code, checked.error); }
      const file = io ? fileOf(SUGGESTIONS_FILE) : '';
      if (!file) return fail('no-stick', FILE_MSG['no-stick']);
      const now = nowOf();
      const st = await readList(file, SUGGESTIONS_SCHEMA, SUGGESTIONS_KEY, cleanSuggestions);
      const open = await openForWrite(file, st, now);
      if (!open.ok) { event('suggestion-not-saved', { code: st.code || '' }); return fail(open.code, FILE_MSG[open.code]); }
      let list = open.items;
      const same = list.find((s) => s.text.toLowerCase() === checked.text.toLowerCase());
      if (same && !open.keptAside) return { ok: true, id: same.id, text: same.text, count: list.length, duplicate: true, corrupt: false, keptAside: false };
      let rec = same;
      if (!rec) {
        const month = clockOk(now) ? monthOf(now) : '';
        rec = { id: newId('s-', new Set(list.map((s) => s.id))), month, text: checked.text };
        list.push(rec);
      }
      if (list.length > MAX_SUGGESTIONS) list = list.slice(list.length - MAX_SUGGESTIONS);
      const code = await writeAtomic(io, file, JSON.stringify({ schema: SUGGESTIONS_SCHEMA, suggestions: list }), rand);
      if (code) { event('suggestion-not-saved', { code }); return fail('write', 'The note could not be saved on the USB stick. ' + FILE_MSG.write); }
      event('suggestion-saved', { suggestions: list.length });
      return { ok: true, id: rec.id, text: rec.text, count: list.length, duplicate: !!same, corrupt: open.corrupt, keptAside: open.keptAside };
    });
  }

  // The saved suggestions, oldest first. Reads only.
  // -> { ok, missing, corrupt, suggestions: [{ id, month, text }] }
  function listSuggestions() {
    const empty = { missing: false, corrupt: false, suggestions: [] };
    return run(async () => {
      const file = io ? fileOf(SUGGESTIONS_FILE) : '';
      if (!file) return Object.assign(fail('no-stick', 'The notes cannot be shown, because the data folder on the USB stick could not be found. Check the stick is plugged in.'), empty);
      const st = await readList(file, SUGGESTIONS_SCHEMA, SUGGESTIONS_KEY, cleanSuggestions);
      if (st.state === 'blocked' || st.state === 'unreadable') return Object.assign(fail(st.state, 'The notes cannot be shown, because the list on the USB stick could not be read. Check the stick is plugged in.'), empty);
      return { ok: true, missing: st.state === 'missing', corrupt: st.state === 'corrupt', suggestions: clone(st.items) };
    }, () => Object.assign(fail('failed', 'The notes cannot be shown, because something went wrong reading them. Try again.'), empty));
  }

  // Remove one suggestion (once it has been turned into a library entry).
  // -> { ok, removed }
  function removeSuggestion(id) {
    return run(async () => {
      if (typeof id !== 'string' || !SUGGESTION_ID_RE.test(id)) return { ok: true, removed: 0 };
      const file = io ? fileOf(SUGGESTIONS_FILE) : '';
      if (!file) return fail('no-stick', FILE_MSG['no-stick'], { removed: 0 });
      const r = await rawRead(io, file, SUGGESTIONS_SCHEMA, SUGGESTIONS_KEY);
      if (r.state === 'missing' || r.state === 'corrupt') return { ok: true, removed: 0, missing: r.state === 'missing', corrupt: r.state === 'corrupt' };
      if (r.state !== 'ok') return fail(r.state, FILE_MSG[r.state], { removed: 0 });
      const keep = r.list.filter((s) => !(isObj(s) && own(s, 'id') === id));
      const removed = r.list.length - keep.length;
      if (!removed) return { ok: true, removed: 0 };
      const code = await writeAtomic(io, file, JSON.stringify({ schema: SUGGESTIONS_SCHEMA, suggestions: keep }), rand);
      if (code) { event('suggestion-not-removed', { code }); return fail('write', 'The note could not be removed from the USB stick. ' + FILE_MSG.write, { removed: 0 }); }
      event('suggestion-removed', { suggestions: keep.length });
      return { ok: true, removed };
    }, () => fail('failed', FILE_MSG.failed, { removed: 0 }));
  }

  // Remove cases (and suggestions) more than 24 months old. `now`:
  // milliseconds or a Date; the store's own clock when left out. Entries that
  // are not being removed are written back exactly as they were, and a
  // damaged file is left alone.
  // -> { ok, removed, suggestionsRemoved, clock, corrupt }
  function prune(now) {
    const none = { removed: 0, suggestionsRemoved: 0 };
    return run(async () => {
      const t = now == null ? nowOf() : timeOf(now);
      if (!clockOk(t)) return Object.assign({ ok: true, clock: false, corrupt: false }, none);
      const cutoff = pruneCutoff(t);
      const old = (el) => tooOld(el, cutoff);
      const out = Object.assign({ ok: true, clock: true, corrupt: false }, none);
      const jobs = [[FILE, SCHEMA, CASES_KEY, 'removed'], [SUGGESTIONS_FILE, SUGGESTIONS_SCHEMA, SUGGESTIONS_KEY, 'suggestionsRemoved']];
      for (const [name, schema, key, field] of jobs) {
        const file = io ? fileOf(name) : '';
        if (!file) return Object.assign(fail('no-stick', FILE_MSG['no-stick']), { clock: true, corrupt: false }, none);
        const r = await rawRemove(io, file, schema, key, old, rand);
        if (r.state === 'corrupt') out.corrupt = true;
        else if (r.state === 'blocked' || r.state === 'unreadable' || r.state === 'write') {
          out.ok = false; out.code = r.state;
          out.error = 'Old scam cases could not be removed from the USB stick. Check the stick is plugged in and not full.';
          event('prune-failed', { code: r.code || '' });
        } else out[field] = r.removed;
      }
      if (out.removed || out.suggestionsRemoved) event('pruned', { cases: out.removed, suggestions: out.suggestionsRemoved });
      return out;
    }, () => Object.assign(fail('failed', 'Old scam cases could not be removed, because something went wrong. Try again.'), { clock: true, corrupt: false }, none));
  }

  return { addCase, addSuggestion, stats, prune, listSuggestions, removeSuggestion };
}

// Remove the entries `goes(entry)` picks; the rest go back as they were.
// -> { state: 'missing' | 'ok' | 'corrupt' | 'blocked' | 'unreadable' | 'write', removed, code? }
async function rawRemove(io, file, schema, key, goes, rand) {
  const r = await rawRead(io, file, schema, key);
  if (r.state !== 'ok') return { state: r.state, removed: 0, code: r.code };
  const keep = r.list.filter((el) => !goes(el));
  const removed = r.list.length - keep.length;
  if (!removed) return { state: 'ok', removed: 0 };
  const code = await writeAtomic(io, file, JSON.stringify({ schema, [key]: keep }), rand || nodeCrypto.randomBytes);
  return code ? { state: 'write', removed: 0, code } : { state: 'ok', removed };
}

// ---------------------------------------------------------------------------
// For "Data on this stick" (stickdata.js). Shaped like the entries in its
// STORES table: { name, keepDays, allJobs, scan(ctx), remove(ctx, test, days) }
// with ctx = { root, now, skipped } (ctx.fs: an fs-like object, for tests).
// They do not need the library, so the data can be counted and deleted even
// if the library cannot be loaded. See the notes in module.exports for what
// stickdata.js has to add before it can use them.
// ---------------------------------------------------------------------------
function stickStore(fileName, schema, key, name) {
  const ioFor = (ctx) => ioOf((ctx && ctx.fs) || require('node:fs'));
  const fileFor = (ctx) => path.join(ctx.root, fileName);
  const at = (ctx, el) => (isObj(el) ? monthEnd(own(el, 'month'), Number(ctx.now)) : NaN);
  return {
    name, keepDays: KEEP_DAYS, allJobs: true,
    // -> { items: [{ at }], bytes, bad? }; at is NaN for an entry with no month.
    async scan(ctx) {
      const r = await rawRead(ioFor(ctx), fileFor(ctx), schema, key);
      if (r.state === 'missing') return { items: [], bytes: 0 };
      if (r.state === 'blocked') { ctx.skipped = (Number(ctx.skipped) || 0) + 1; return { items: [], bytes: 0 }; }
      if (r.state === 'unreadable') throw new Error('unreadable');
      if (r.state === 'corrupt') return { items: [{ at: NaN }], bytes: r.bytes, bad: true };
      return { items: r.list.map((el) => ({ at: at(ctx, el) })), bytes: r.bytes };
    },
    // test(at) says whether an entry of that age goes; days 0 means everything.
    remove(ctx, test, days) {
      return serial(async () => {
        const io = ioFor(ctx);
        const file = fileFor(ctx);
        const r = await rawRead(io, file, schema, key);
        if (r.state === 'missing') return { removed: 0 };
        if (r.state === 'blocked') { ctx.skipped = (Number(ctx.skipped) || 0) + 1; return { removed: 0 }; }
        if (r.state === 'unreadable') throw new Error('unreadable');
        if (r.state === 'corrupt') {
          // Unreadable, so the app already treats it as empty. "Everything"
          // replaces it, so nothing is left in it.
          if (days !== 0) return { removed: 0 };
          if (await writeAtomic(io, file, JSON.stringify({ schema, [key]: [] }), nodeCrypto.randomBytes)) throw new Error('write');
          return { removed: 1 };
        }
        const out = await rawRemove(io, file, schema, key, (el) => test(at(ctx, el)), nodeCrypto.randomBytes);
        if (out.state !== 'ok') throw new Error('write');
        return { removed: out.removed };
      });
    },
  };
}
const STICK_STORES = {
  [STORE_ID]: stickStore(FILE, SCHEMA, CASES_KEY, ['scam case record', 'scam case records']),
  [SUGGESTIONS_STORE_ID]: stickStore(SUGGESTIONS_FILE, SUGGESTIONS_SCHEMA, SUGGESTIONS_KEY, ['scam library suggestion', 'scam library suggestions']),
};

module.exports = {
  createStore,
  // Pure parts, exported for the tests and for a later step that shows a
  // record or builds the private ticket note from one.
  buildCase, cleanStored, cleanCases, pruneCases, computeStats, checkSuggestion, indexLibrary, toolAllowList,
  monthOf, monthLabel, monthEnd, isMonth, clockOk,
  serial, makeSerial,
  // To register with "Data on this stick" (not done here). stickdata.js needs:
  //   - STICK_FILES added to its ALLOWED table (each with the temp-file
  //     suffix) and to the list of names in DATA_COPY_RE and the CORRUPT
  //     entry, so the copies kept aside are listed and aged out too;
  //   - STICK_STORES[id] added to STORES, and both ids to STORE_IDS.
  STORE_ID, FILE, SUGGESTIONS_STORE_ID, SUGGESTIONS_FILE, STICK_FILES: [FILE, SUGGESTIONS_FILE], STICK_STORES,
  SCHEMA, SUGGESTIONS_SCHEMA, KEEP_MONTHS, KEEP_DAYS, MAX_CASES, MAX_SUGGESTIONS, MAX_SUGGESTION_CHARS, MAX_TOOLS, MIN_MONTH,
  CASE_ID_RE, SUGGESTION_ID_RE, TOOL_RE,
};
