'use strict';

// Guided jobs: where a job got to on each PC, kept on the USB stick.
//
// One small JSON file (jobs.json in the data folder), keyed by the app's
// machine id (a salted hash of the PC's MachineGuid, the same one licensing
// uses). It holds ONLY which job was chosen, three yes/no answers, and which
// steps are done or skipped, with a time and a short result such as
// "3 problems". No customer name, ticket, serial, file name or free text can
// be stored: everything the renderer sends is rebuilt here from a strict
// shape, and result text is cut down to a small safe alphabet.
//
// Entries are deleted when the job is finished and otherwise expire after
// MAX_AGE_DAYS, so the stick does not build up a history of PCs it has seen.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const MAX_AGE_DAYS = 30;
const MAX_MACHINES = 60;
const MAX_STEPS = 60;
const JOB_RE = /^[a-z][a-z0-9-]{1,23}$/;
const STEP_RE = /^[a-z][a-z0-9-]{1,31}$/;
const MACHINE_RE = /^[A-Z0-9-]{4,40}$/;
const STATES = new Set(['done', 'skip']);
const KINDS = new Set(['', 'ok', 'warn', 'bad']);
const OPT_KEYS = ['laptop', 'managed', 'data'];

function emptyDb() { return { version: 1, machines: {} }; }

// Result text shown beside a step ("14 apps found", "Up to date"). It is made
// by the app from counts, never typed by anyone, but treat it as untrusted:
// letters, digits and light punctuation only, and short.
function cleanNote(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').replace(/[^A-Za-z0-9 %.,:+()/-]/g, '').replace(/ {2,}/g, ' ').trim().slice(0, 48);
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
  if (typeof input.job === 'string' && JOB_RE.test(input.job)) out.job = input.job;
  out.dismissed = input.dismissed === true && !out.job;
  if (!out.job && !out.dismissed) return null;
  const opts = (input.opts && typeof input.opts === 'object' && !Array.isArray(input.opts)) ? input.opts : {};
  for (const k of OPT_KEYS) if (typeof opts[k] === 'boolean') out.opts[k] = opts[k];
  out.startedAt = cleanTime(input.startedAt, now);
  const steps = (input.steps && typeof input.steps === 'object' && !Array.isArray(input.steps)) ? input.steps : {};
  let n = 0;
  for (const id of Object.keys(steps)) {
    if (n >= MAX_STEPS) break;
    if (!STEP_RE.test(id)) continue;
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
  return out;
}

function prune(db, now = Date.now()) {
  const cutoff = now - MAX_AGE_DAYS * 86400000;
  const m = db.machines || {};
  let removed = 0;
  for (const id of Object.keys(m)) {
    const e = m[id];
    if (!MACHINE_RE.test(id) || !e || !(Number(e.updatedAt) > cutoff)) { delete m[id]; removed++; }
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
    const db = await read();
    const now = Date.now();
    const removed = prune(db, now);
    if (removed) queued(() => write(db));
    const e = db.machines[machineId];
    return e ? sanitize(e, now) : null;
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

  return { get, save, clear, count, clearAll };
}

module.exports = { create, sanitize, prune, cleanNote, MAX_AGE_DAYS };
