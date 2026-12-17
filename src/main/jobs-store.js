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
const fsp = fs.promises;
const path = require('node:path');

const MAX_AGE_DAYS = 30;
const MAX_MACHINES = 60;
const MAX_STEPS = 60;
// The jobs and steps in renderer/jobs-data.js. Anything else is dropped, so a
// name can never be smuggled in as a job or step id.
const JOB_IDS = new Set(['newpc', 'repair', 'tuneup', 'health', 'visit', 'data', 'dead', 'used']);
const STEP_IDS = new Set(['ticket', 'intake', 'asset', 'spec', 'updates', 'debloat', 'debloatask', 'privacy', 'startup', 'drivers', 'agent', 'emsisoft',
  'drives', 'battery', 'scan', 'quick', 'symptom', 'crash', 'thermals', 'backup', 'copy', 'verify', 'restore', 'quote', 'fix', 'cleanup', 'backups', 'qc',
  'report', 'power', 'boottools', 'firmware', 'board', 'auth', 'capacity', 'gpu', 'activation', 'av',
  'unbox', 'lookover', 'inside', 'dust', 'fans', 'paste', 'charger', 'screenkeys', 'drivenoise', 'basics', 'drain', 'reseat', 'cables',
  'newdrive', 'newbattery', 'bkcheck', 'filesopen']);
// Every word a tool uses in a result ("3 problems found", "Worst drive 98%").
const NOTE_WORDS = new Set(('all applied as at backup bloat check checks clean cleaned clear could crash crashes device disabled drive drivers estimate event events ' +
  'failed finished flagged found freed gb health install installed item items links look made major mb no not nothing of off ok on private problem problems ' +
  'readable ready record removed report run saved sent startup switched syncro ticked to wear worst yet ' +
  'active antivirus chkdsk date defender dism emsisoft fix needs out repaired restart sfc up ' +
  'complete file files folder folders runs match matches restored there').split(' '));
// A small number, or a count with thousands commas ("48,213").
const NOTE_NUM = /^(\d{1,4}(\.\d)?%?|\d{1,3}(,\d{3}){1,2})$/;
const MACHINE_RE = /^[A-Z0-9-]{4,40}$/;
const STATES = new Set(['done', 'skip']);
const KINDS = new Set(['', 'ok', 'warn', 'bad']);
const OPT_KEYS = ['laptop', 'managed', 'data', 'move', 'dest'];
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

function create({ file, onError }) {
  const report = (what, e) => { try { if (onError) onError(what, (e && (e.code || e.message)) || ''); } catch { /* ignore */ } };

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

  function save(machineId, entry) {
    return queued(async () => {
      if (!MACHINE_RE.test(String(machineId || ''))) return { ok: false, error: 'This PC could not be identified, so the job was not saved.' };
      const now = Date.now();
      const clean = sanitize(entry, now);
      if (!clean) return { ok: false, error: 'There was nothing to save.' };
      const db = await read();
      prune(db, now);
      db.machines[machineId] = clean;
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

  return { get, save, clear, count, clearAll, ages, countOlder, removeOlder };
}

module.exports = { cleanSurface, create, sanitize, prune, cleanNote, clockOk, JOB_IDS, STEP_IDS, NOTE_WORDS, MAX_AGE_DAYS };
