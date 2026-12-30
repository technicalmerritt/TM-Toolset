'use strict';

// Guided jobs: where a job got to on each PC, kept on the USB stick.
//
// One small JSON file (jobs.json in the data folder), keyed by the app's
// machine id (a salted hash of the PC's MachineGuid, the same one licensing
// uses). It holds ONLY which job was chosen, three yes/no answers, and which
// steps are done or skipped, with a time and a short result such as
// "3 problems". No customer name, ticket, serial, file name or free text can
// be stored: everything the renderer sends is rebuilt here from a strict
// shape. Job and step names must be ones the app knows, and result text is
// kept only when every word is a number or comes from the fixed list below.
//
// Entries are deleted when the job is finished and otherwise expire after
// MAX_AGE_DAYS, so the stick does not build up a history of PCs it has seen.

const fs = require('node:fs');
const crypto = require('node:crypto');
const fsp = fs.promises;
const path = require('node:path');

const MAX_AGE_DAYS = 30;
const MAX_MACHINES = 60;
const MAX_STEPS = 80;
// The jobs and steps in renderer/jobs-data.js. Anything else is dropped, so a
// name can never be smuggled in as a job or step id.
const JOB_IDS = new Set(['newpc', 'repair', 'tuneup', 'health', 'visit', 'data', 'dead', 'used', 'virus', 'reinstall']);
const STEP_IDS = new Set(['ticket', 'intake', 'asset', 'spec', 'updates', 'debloat', 'debloatask', 'privacy', 'startup', 'drivers', 'agent', 'emsisoft',
  'drives', 'battery', 'scan', 'quick', 'symptom', 'crash', 'thermals', 'backup', 'copy', 'verify', 'restore', 'quote', 'fix', 'cleanup', 'backups', 'qc',
  'report', 'power', 'boottools', 'firmware', 'board', 'auth', 'capacity', 'gpu', 'activation', 'av',
  'unbox', 'lookover', 'inside', 'dust', 'fans', 'paste', 'charger', 'screenkeys', 'drivenoise', 'basics', 'drain', 'reseat', 'cables',
  'newdrive', 'newbattery', 'bkcheck', 'filesopen',
  'malware', 'browser', 'winrepair', 'rescan', 'malware2', 'passwords', 'summary', 'bootstick', 'install', 'assetrefresh',
  'partrec', 'retest', 'assetupd', 'buildcheck', 'bios', 'xmp', 'burnin', 'loadtemps', 'memtest',
  'lowspec-before', 'lowspec-changes', 'lowspec-after']);
// Every word a tool uses in a result ("3 problems found", "Worst drive 98%").
const NOTE_WORDS = new Set(('all applied as at backup bloat check checks clean cleaned clear could crash crashes device disabled drive drivers estimate event events ' +
  'failed finished flagged found freed gb health install installed item items links look made major mb no not nothing of off ok on private problem problems ' +
  'readable ready record removed report run saved sent startup switched syncro ticked to wear worst yet ' +
  'active antivirus chkdsk date defender dism emsisoft fix needs out repaired restart sfc up ' +
  'complete file files folder folders runs match matches restored there ' +
  'before now different mhz errors storage memory battery fan screen keyboard motherboard graphics power supply other ' +
  'load after idle was ' +
  'change changes reading taken without figures low borderline processor person checked ' +
    'then put back earlier ' +
    'outcome known press refresh').split(' '));
// A small number, or a count with thousands commas ("48,213").
const NOTE_NUM = /^(\d{1,4}(\.\d)?%?|\d{1,3}(,\d{3}){1,2})$/;
const MACHINE_RE = /^[A-Z0-9-]{4,40}$/;
const STATES = new Set(['done', 'skip']);
const KINDS = new Set(['', 'ok', 'warn', 'bad']);
// `lowspec` is the technician's own yes or no to the low-spec steps (the chip
// at the top of the job); without it the app goes by what it read from the PC.
const OPT_KEYS = ['laptop', 'managed', 'data', 'move', 'dest', 'swap', 'build', 'lowspec'];
// Groups "Add steps from another job…" can add (renderer/jobs-data.js ADD_GROUPS).
const ADD_KEYS = new Set(['repair:fix', 'tuneup:inside', 'repair:swap', 'data:copy', 'reinstall:install', 'tuneup:lowspec']);
// The kinds of part "Which part did you fit?" offers. The part's name is never kept.
const PART_KINDS = new Set(['storage', 'memory', 'battery', 'fan', 'screen', 'keyboard', 'motherboard', 'graphics', 'power', 'other']);
// The Issue scan's areas, for the first scan's counts (numbers only).
const SCAN_CATS = new Set(['Hardware', 'Maintenance', 'Network', 'Performance', 'Security', 'Stability', 'Storage', 'System']);
// A salted fingerprint (HMAC-SHA256, first 16 hex characters). Set by main only.
const SIG_RE = /^[0-9a-f]{16}$/;
// Drive Health's surface read tests, kept for the rest of the job so a restart
// does not lose them: numbers only (disk number, its size, and the counts and
// timings the test measured, and a hash standing for the drive). No model,
// serial or file name.
const SURFACE_KEYS = ['disk', 'sizeGB', 'readErrors', 'slow', 'maxMs', 'avgMs', 'tested', 'at'];
const MAX_SURFACE = 16;
function cleanSurface(list, now) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list.slice(0, MAX_SURFACE)) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const rec = {};
    for (const k of SURFACE_KEYS) {
      const n = r[k];
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1e7) rec[k] = Math.round(n * 10) / 10;
    }
    // sig: a 32-bit hash standing for the drive (not its serial), so a result
    // is never applied to another drive given the same disk number.
    if (Number.isInteger(r.sig) && r.sig >= 0 && r.sig <= 4294967295) rec.sig = r.sig;
    if (!Number.isInteger(rec.disk) || rec.disk > 255) continue;
    rec.at = cleanTime(r.at, now);
    if (out.some((x) => x.disk === rec.disk)) continue;
    out.push(rec);
  }
  return out;
}

function emptyDb() { return { version: 1, machines: {} }; }

// The first Issue scan's problem counts per area, so the second scan can be
// compared with it: { cats: { Security: 4, ... }, at }. Numbers only.
function cleanScan1(v, now) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const src = (v.cats && typeof v.cats === 'object' && !Array.isArray(v.cats)) ? v.cats : {};
  const cats = {};
  for (const k of Object.keys(src)) {
    if (!SCAN_CATS.has(k)) continue;
    const n = src[k];
    if (Number.isInteger(n) && n >= 0 && n <= 999) cats[k] = n;
  }
  return { cats, at: cleanTime(v.at, now) };
}
function cleanPart(v) {
  return (v && typeof v === 'object' && !Array.isArray(v) && PART_KINDS.has(v.kind)) ? { kind: v.kind } : null;
}
// The Thermals load test (Group C): numbers only. bi/bl/bd = before the
// clean-out at idle, under load, hottest drive; ai/al/ad = after. bt/at = when
// each was read. typed = which of bi/bl/ai/al were typed in from HWiNFO.
const TH_TEMPS = ['bi', 'bl', 'bd', 'ai', 'al', 'ad'];
const TH_TYPED = ['bi', 'bl', 'ai', 'al'];
function cleanThermal(v, now) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const k of TH_TEMPS) if (Number.isInteger(v[k]) && v[k] >= 1 && v[k] <= 149) out[k] = v[k];
  if (!Object.keys(out).length) return null;
  if (out.bi != null || out.bl != null) out.bt = cleanTime(v.bt, now);
  if (out.ai != null || out.al != null) out.at = cleanTime(v.at, now);
  const typed = Array.isArray(v.typed) ? TH_TYPED.filter((k) => v.typed.includes(k) && out[k] != null) : [];
  if (typed.length) out.typed = typed;
  return out;
}
function cleanAdded(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const k of v.slice(0, 10)) if (typeof k === 'string' && ADD_KEYS.has(k) && !out.includes(k)) out.push(k);
  return out;
}

// Result text shown beside a step ("3 problems found", "All private"). It is
// made by the app from counts, never typed by anyone, but treat it as
// untrusted: short, and every word must be a small number or a known word. A
// note with anything else in it (a name, a serial, an address) is dropped whole.
function cleanNote(v) {
  const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (!t || t.length > 48) return '';
  for (const raw of t.split(' ')) {
    const w = raw.replace(/,$/, '');
    if (!w || !(NOTE_NUM.test(w) || NOTE_WORDS.has(w.toLowerCase()))) return '';
  }
  return t;
}

function cleanTime(v, now) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return now;
  return Math.min(Math.floor(n), now);
}

// Rebuild an entry from scratch. Returns null when it is not a usable entry.
function sanitize(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = { job: null, dismissed: false, opts: {}, steps: {}, startedAt: 0, updatedAt: now };
  if (typeof input.job === 'string' && JOB_IDS.has(input.job)) out.job = input.job;
  out.dismissed = input.dismissed === true && !out.job;
  if (!out.job && !out.dismissed) return null;
  const opts = (input.opts && typeof input.opts === 'object' && !Array.isArray(input.opts)) ? input.opts : {};
  for (const k of OPT_KEYS) if (typeof opts[k] === 'boolean') out.opts[k] = opts[k];
  out.startedAt = cleanTime(input.startedAt, now);
  const steps = (input.steps && typeof input.steps === 'object' && !Array.isArray(input.steps)) ? input.steps : {};
  let n = 0;
  for (const id of Object.keys(steps)) {
    if (n >= MAX_STEPS) break;
    if (!STEP_IDS.has(id)) continue;
    const s = steps[id];
    if (!s || typeof s !== 'object') continue;
    const st = STATES.has(s.st) ? s.st : '';
    const note = cleanNote(s.note);
    const kind = KINDS.has(s.kind) ? s.kind : '';
    if (!st && !note) continue; // nothing worth keeping
    const rec = { st, at: cleanTime(s.at, now) };
    if (note) rec.note = note;
    if (kind) rec.kind = kind;
    out.steps[id] = rec;
    n++;
  }
  if (out.job) {
    const surf = cleanSurface(input.surface, now);
    if (surf.length) out.surface = surf;
    const s1 = cleanScan1(input.scan1, now);
    if (s1) out.scan1 = s1;
    const part = cleanPart(input.part);
    if (part) out.part = part;
    const added = cleanAdded(input.added);
    if (added.length) out.added = added;
    const th = cleanThermal(input.thermal, now);
    if (th) out.thermal = th;
  }
  return out;
}

// A PC's clock can be badly wrong (flat CMOS battery, never set). Entries are
// stamped by the PC that saved them and read by another, so the age test is
// only trusted when this PC's clock is believable: not before the app was
// built, and not before the newest entry already in the file.
const CLOCK_FLOOR = Date.UTC(2026, 0, 1);
function clockOk(db, now) {
  if (!(now >= CLOCK_FLOOR)) return false;
  for (const e of Object.values((db && db.machines) || {})) if (e && Number(e.updatedAt) > now + 86400000) return false;
  return true;
}
function expired(e, now) { return !(Number(e && e.updatedAt) > now - MAX_AGE_DAYS * 86400000); }

function prune(db, now = Date.now()) {
  const m = db.machines || {};
  const byAge = clockOk(db, now);
  let removed = 0;
  for (const id of Object.keys(m)) {
    const e = m[id];
    if (!MACHINE_RE.test(id) || !e || typeof e !== 'object' || (byAge && expired(e, now))) { delete m[id]; removed++; }
  }
  const ids = Object.keys(m);
  if (ids.length > MAX_MACHINES) {
    ids.sort((a, b) => Number(m[a].updatedAt) - Number(m[b].updatedAt));
    for (const id of ids.slice(0, ids.length - MAX_MACHINES)) { delete m[id]; removed++; }
  }
  db.machines = m;
  return removed;
}

// The two values a job is matched on after Windows is reinstalled: this PC's
// BIOS serial (only a real one, never "To be filled by O.E.M.") and the ticket
// id in the top bar. Neither is ever stored: only a salted fingerprint.
const TICKET_RE = /^\d{1,12}$/;
function idsOf(ids, meaningful) {
  const o = ids && typeof ids === 'object' ? ids : {};
  const serial = typeof o.serial === 'string' ? o.serial.trim() : '';
  const okSerial = serial.length >= 4 && serial.length <= 100 && !/[\u0000-\u001f\u007f]/.test(serial) && (typeof meaningful !== 'function' || meaningful(serial));
  const t = typeof o.ticketId === 'number' ? String(o.ticketId) : (typeof o.ticketId === 'string' ? o.ticketId.trim() : '');
  return { serial: okSerial ? serial.toUpperCase() : '', ticketId: TICKET_RE.test(t) ? t : '' };
}

function create({ file, saltFile, meaningful, onError }) {
  const report = (what, e) => { try { if (onError) onError(what, (e && (e.code || e.message)) || ''); } catch { /* ignore */ } };

  // A random salt made once on this stick (never synced or shown). Without it
  // no fingerprint is made, so a job simply cannot be carried across.
  let salt = null;
  async function getSalt() {
    if (salt || !saltFile) return salt;
    try {
      const t = (await fsp.readFile(saltFile, 'utf8')).trim();
      if (/^[0-9a-f]{64}$/.test(t)) { salt = Buffer.from(t, 'hex'); return salt; }
    } catch { /* not made yet */ }
    try {
      const fresh = crypto.randomBytes(32);
      await fsp.mkdir(path.dirname(saltFile), { recursive: true });
      await fsp.writeFile(saltFile, fresh.toString('hex'), { encoding: 'utf8', flag: 'wx' });
      salt = fresh;
    } catch (e) {
      // Another save made it first: read that one.
      try { const t = (await fsp.readFile(saltFile, 'utf8')).trim(); if (/^[0-9a-f]{64}$/.test(t)) salt = Buffer.from(t, 'hex'); } catch { report('salt', e); }
    }
    return salt;
  }
  async function sign(kind, value) {
    if (!value) return '';
    const k = await getSalt();
    if (!k) return '';
    return crypto.createHmac('sha256', k).update(kind + ':' + value).digest('hex').slice(0, 16);
  }
  // Carry the fingerprints over from the stored entry of the same job, and set
  // them from what main read this time.
  async function withSigs(clean, prev, ids) {
    if (!clean.job) return clean;
    const same = prev && typeof prev === 'object' && prev.job === clean.job && Number(prev.startedAt) === clean.startedAt;
    const v = idsOf(ids, meaningful);
    const pc = v.serial ? await sign('pc', v.serial) : '';
    const tk = v.ticketId ? await sign('tk', v.ticketId) : '';
    const keepPc = same && SIG_RE.test(String(prev.pcSig || '')) ? prev.pcSig : '';
    const keepTk = same && SIG_RE.test(String(prev.tkSig || '')) ? prev.tkSig : '';
    if (pc || keepPc) clean.pcSig = pc || keepPc;
    if (tk || keepTk) clean.tkSig = tk || keepTk;
    return clean;
  }

  async function read() {
    let raw;
    try { raw = await fsp.readFile(file, 'utf8'); } catch { return emptyDb(); } // no file yet
    try {
      const j = JSON.parse(raw);
      if (j && j.machines && typeof j.machines === 'object' && !Array.isArray(j.machines)) return { version: 1, machines: j.machines };
      return emptyDb();
    } catch (e) {
      // Nothing here is worth rescuing (it is only tick marks), so start again.
      report('read', e);
      return emptyDb();
    }
  }

  async function write(db) {
    const tmp = file + '.tmp-' + process.pid;
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(tmp, JSON.stringify(db), 'utf8');
      await fsp.rename(tmp, file);
      return true;
    } catch (e) {
      try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
      report('write', e);
      return false;
    }
  }

  // Writes are queued so two quick saves cannot interleave and lose a tick.
  let chain = Promise.resolve();
  function queued(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function get(machineId) {
    if (!MACHINE_RE.test(String(machineId || ''))) return null;
    // Reading never deletes anything from the stick: a PC with a wrong clock
    // must not be able to wipe other PCs' jobs just by opening the app.
    // Expired entries are removed the next time something is saved.
    const db = await read();
    const now = Date.now();
    const e = db.machines[machineId];
    if (!e || typeof e !== 'object') return null;
    if (clockOk(db, now) && expired(e, now)) return null;
    const clean = sanitize(e, now);
    // sanitize() stamps "now"; keep the real last-saved time so the app can
    // tell how old the job is.
    if (clean) clean.updatedAt = cleanTime(e.updatedAt, now);
    return clean;
  }

  function save(machineId, entry, ids) {
    return queued(async () => {
      if (!MACHINE_RE.test(String(machineId || ''))) return { ok: false, error: 'This PC could not be identified, so the job was not saved.' };
      const now = Date.now();
      const clean = sanitize(entry, now);
      if (!clean) return { ok: false, error: 'There was nothing to save.' };
      const db = await read();
      prune(db, now);
      db.machines[machineId] = await withSigs(clean, db.machines[machineId], ids);
      const ok = await write(db);
      return ok ? { ok: true } : { ok: false, error: 'The job could not be saved on the USB stick. Check the stick is plugged in and not full.' };
    });
  }

  function clear(machineId) {
    return queued(async () => {
      const db = await read();
      prune(db);
      if (db.machines[machineId]) delete db.machines[machineId];
      const ok = await write(db);
      return ok ? { ok: true } : { ok: false, error: 'The saved job could not be removed from the USB stick.' };
    });
  }

  // For the "what is stored on this stick" view and for wiping everything.
  async function count() { const db = await read(); prune(db); return Object.keys(db.machines).length; }
  function clearAll() { return queued(async () => ((await write(emptyDb())) ? { ok: true } : { ok: false, error: 'Saved jobs could not be removed from the USB stick.' })); }

  // When each saved job was last changed (valid entries only). Read-only.
  async function ages() {
    const db = await read();
    const list = Object.keys(db.machines).filter((id) => MACHINE_RE.test(id) && db.machines[id] && typeof db.machines[id] === 'object');
    return { times: list.map((id) => Number(db.machines[id].updatedAt)), bytes: list.length ? Buffer.byteLength(JSON.stringify(db.machines)) : 0 };
  }
  // The one rule for which jobs an "older than" removal takes, shared by
  // countOlder() and removeOlder() so the count asked about is what goes.
  // null: the clock cannot be trusted, so nothing can be aged. With nothing
  // stored there is nothing to age, so the clock does not matter then.
  function olderIds(db, age, now) {
    if (!Object.keys(db.machines).length) return [];
    if (age > 0 && !clockOk(db, now)) return null;
    return Object.keys(db.machines).filter((id) => {
      const e = db.machines[id];
      return age === 0 || !(Number(e && e.updatedAt) >= now - age);
    });
  }
  // How many jobs removeOlder(olderThanMs) would remove now. Read-only.
  // { ok, count, clock: false } when this PC's clock looks wrong (count is 0).
  async function countOlder(olderThanMs) {
    const age = Number(olderThanMs);
    if (!(Number.isFinite(age) && age >= 0)) return { ok: false, count: 0, error: 'Choose which jobs to remove.' };
    const ids = olderIds(await read(), age, Date.now());
    return ids ? { ok: true, count: ids.length } : { ok: true, count: 0, clock: false };
  }
  // Remove jobs not changed for longer than olderThanMs (0 = all). An age
  // test is only made when this PC's clock is believable (see clockOk).
  function removeOlder(olderThanMs) {
    return queued(async () => {
      const age = Number(olderThanMs);
      if (!(Number.isFinite(age) && age >= 0)) return { ok: false, removed: 0, error: 'Choose which jobs to remove.' };
      const db = await read();
      const now = Date.now();
      const ids = olderIds(db, age, now);
      if (!ids) return { ok: true, removed: 0, clock: false };
      let removed = 0;
      for (const id of ids) { delete db.machines[id]; removed++; }
      if (!removed) return { ok: true, removed: 0 };
      const ok = await write(db);
      return ok ? { ok: true, removed } : { ok: false, removed: 0, error: 'Saved jobs could not be removed from the USB stick.' };
    });
  }

  // After Windows is reinstalled the machine id changes. When this PC has no
  // job, find the job saved under another machine id for this same PC (serial
  // fingerprint) and this same ticket (ticket fingerprint). Both must match; a
  // made-up serial or no ticket never matches. Expired entries are not offered.
  async function findIn(db, machineId, ids, now) {
    const v = idsOf(ids, meaningful);
    if (!v.serial || !v.ticketId) return null;
    const own = db.machines[machineId];
    if (own && typeof own === 'object' && JOB_IDS.has(own.job)) return null;
    const pc = await sign('pc', v.serial);
    const tk = await sign('tk', v.ticketId);
    if (!pc || !tk) return null;
    const byAge = clockOk(db, now);
    let best = null;
    for (const id of Object.keys(db.machines)) {
      if (id === machineId || !MACHINE_RE.test(id)) continue;
      const e = db.machines[id];
      if (!e || typeof e !== 'object' || !JOB_IDS.has(e.job)) continue;
      if (byAge && expired(e, now)) continue;
      if (e.pcSig !== pc || e.tkSig !== tk) continue;
      if (!best || Number(e.updatedAt) > Number(best.e.updatedAt)) best = { id, e };
    }
    return best;
  }
  // { found: false } or { found: true, entry } (the entry as get() returns it,
  // with no fingerprints). Read-only.
  async function findMoved(machineId, ids) {
    if (!MACHINE_RE.test(String(machineId || ''))) return { found: false };
    const db = await read();
    const now = Date.now();
    const hit = await findIn(db, machineId, ids, now);
    if (!hit) return { found: false };
    const clean = sanitize(hit.e, now);
    if (!clean || !clean.job) return { found: false };
    clean.updatedAt = cleanTime(hit.e.updatedAt, now);
    return { found: true, entry: clean };
  }
  // Move that job to this machine id (checked again first).
  function adoptMoved(machineId, ids) {
    return queued(async () => {
      if (!MACHINE_RE.test(String(machineId || ''))) return { ok: false, error: 'This PC could not be identified, so the job was not moved.' };
      const db = await read();
      const now = Date.now();
      const hit = await findIn(db, machineId, ids, now);
      if (!hit) return { ok: false, error: 'The earlier job for this PC and ticket was not found. It may be more than ' + MAX_AGE_DAYS + ' days old, or the ticket in the top bar is different.' };
      const clean = sanitize(hit.e, now);
      if (!clean || !clean.job) return { ok: false, error: 'The earlier job could not be read.' };
      clean.updatedAt = cleanTime(hit.e.updatedAt, now);
      if (SIG_RE.test(String(hit.e.pcSig || ''))) clean.pcSig = hit.e.pcSig;
      if (SIG_RE.test(String(hit.e.tkSig || ''))) clean.tkSig = hit.e.tkSig;
      delete db.machines[hit.id];
      db.machines[machineId] = clean;
      const ok = await write(db);
      if (!ok) return { ok: false, error: 'The job could not be moved on the USB stick. Check the stick is plugged in and not full.' };
      const out = sanitize(clean, now);
      out.updatedAt = clean.updatedAt;
      // `from` (the old machine id) is for main only, to move the job record too.
      return { ok: true, entry: out, from: hit.id };
    });
  }

  return { get, save, clear, count, clearAll, ages, countOlder, removeOlder, findMoved, adoptMoved };
}

module.exports = { cleanSurface, cleanScan1, cleanThermal, create, sanitize, prune, cleanNote, clockOk, idsOf, JOB_IDS, STEP_IDS, NOTE_WORDS, OPT_KEYS, ADD_KEYS, PART_KINDS, MAX_AGE_DAYS };
