'use strict';
// TM Rescue: job folders on the TM stick.
//
//   TM-Jobs\T<ticket>-<serial>-<yyyy-mm-dd>\job.json
//
// One folder per ticket, PC and day. Logs, reports and certificates go in it;
// job.json records what was done and whether it went to the ticket:
//
//   { v: 1, ticket, serial, model, created, jobsDone: [{ job, at }],
//     upload: { state: 'none'|'failed'|'done', at, reason, doneAt } }
//
// doneAt is the last time the job went to its ticket. A job recorded after an
// upload sets the state back to 'none' (doneAt stays), so the folder shows as
// not uploaded again and the shut-down question counts it.
//
// Rules:
//   - Never a customer name: not in the folder name, not in job.json, not in a
//     log. The record is built from the fields above only, whatever is passed.
//   - The ticket is digits only (1 to 12). The serial keeps A-Z, a-z, 0-9 and
//     '-', at most 40 characters; a missing or placeholder serial becomes
//     NOSERIAL so a folder name is never empty.
//   - Folder ids from the renderer must match FOLDER_RE and are resolved here
//     under TM-Jobs; a renderer never sends a path.
//   - Nothing is written through a link: TM-Jobs, the job folder and job.json
//     are each checked first (plainOrMissing), and job.json is written to a
//     temp file and renamed into place.
//   - Changes to one job.json are made one at a time (a queue per folder), so a
//     tool closing while an upload is saved can't overwrite the other's change.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { plainOrMissing, writeAtomic } = require('../bootdrive/drivers');

const JOBS_DIR = 'TM-Jobs';
const RECORD = 'job.json';
const NO_SERIAL = 'NOSERIAL';
const FOLDER_RE = /^T(\d{1,12})-([A-Za-z0-9-]{1,40})-(\d{4}-\d{2}-\d{2})$/;
const MAX_RECENT = 10;
const MAX_LIST = 200;     // folders read when looking for ones not uploaded
const MAX_DONE = 100;
const MAX_RECORD = 64 * 1024;
// The jobs a tile can record (the Rescue home's own list).
const JOB_KEYS = Object.freeze(['files', 'hardware', 'drive', 'boot', 'virus', 'wipe', 'password']);
const UPLOAD_STATES = Object.freeze(['none', 'failed', 'done']);

// Serials that are not real ones (BIOS placeholders).
const JUNK_SERIAL = /^(?:to be filled by o\.?e\.?m\.?|default string|system serial number|not specified|none|n\/?a|0+|1234567890|123456789|serial|chassis serial number|invalid|oem|unknown)$/i;

function cleanTicket(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v).trim().replace(/^#/, '');
  return /^\d{1,12}$/.test(s) && !/^0+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : '';
}

function cleanSerial(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return NO_SERIAL;
  const raw = String(v).trim();
  if (!raw || JUNK_SERIAL.test(raw) || /^(.)\1+$/.test(raw)) return NO_SERIAL;
  const s = raw.replace(/[^A-Za-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s.length >= 3 ? s : NO_SERIAL;
}

// Printable ASCII, one line, capped: the PC model as shown.
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function pad(n) { return String(n).padStart(2, '0'); }
function dayOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function isoAt(v) {
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function folderName(ticket, serial, date) {
  const t = cleanTicket(ticket);
  if (!t) return '';
  return 'T' + t + '-' + cleanSerial(serial) + '-' + dayOf(date instanceof Date ? date : new Date());
}

function parseId(id) {
  const m = typeof id === 'string' ? FOLDER_RE.exec(id) : null;
  return m ? { ticket: m[1], serial: m[2], day: m[3] } : null;
}

// A record made only from the allowed fields, whatever the input held.
function normalise(raw, id) {
  const p = parseId(id) || {};
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const ticket = cleanTicket(r.ticket) || p.ticket || '';
  const serial = (r.serial != null ? cleanSerial(r.serial) : '') || p.serial || NO_SERIAL;
  const jobsDone = [];
  for (const j of Array.isArray(r.jobsDone) ? r.jobsDone.slice(-MAX_DONE) : []) {
    if (j && JOB_KEYS.includes(j.job) && isoAt(j.at)) jobsDone.push({ job: j.job, at: isoAt(j.at) });
  }
  const u = r.upload && typeof r.upload === 'object' ? r.upload : {};
  const state = UPLOAD_STATES.includes(u.state) ? u.state : 'none';
  return {
    v: 1,
    ticket,
    serial,
    model: cleanText(r.model, 80),
    created: isoAt(r.created) || (p.day ? new Date(p.day + 'T00:00:00').toISOString() : new Date(0).toISOString()),
    jobsDone,
    upload: { state, at: state === 'none' ? null : isoAt(u.at), reason: state === 'failed' ? cleanText(u.reason, 300) : '', doneAt: isoAt(u.doneAt) || (state === 'done' ? isoAt(u.at) : null) },
  };
}

function jobsDirOf(root) { return path.join(root, JOBS_DIR); }

async function readRecord(dir, id) {
  const file = path.join(dir, RECORD);
  try {
    const st = await fsp.lstat(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_RECORD) return null;
    return normalise(JSON.parse(await fsp.readFile(file, 'utf8')), id);
  } catch { return null; }
}

async function writeRecord(dir, rec) {
  await plainOrMissing(path.join(dir, RECORD), false);
  await writeAtomic(path.join(dir, RECORD), JSON.stringify(rec, null, 1) + '\n');
}

// The job folder for an id, checked: a plain folder under a plain TM-Jobs.
async function folderOf(root, id) {
  if (!root || !parseId(id)) return null;
  const jobs = jobsDirOf(root);
  const dir = path.join(jobs, id);
  try {
    const a = await fsp.lstat(jobs);
    const b = await fsp.lstat(dir);
    if (!a.isDirectory() || a.isSymbolicLink() || !b.isDirectory() || b.isSymbolicLink()) return null;
  } catch { return null; }
  return dir;
}

// Create (or open, when it is already there) today's folder for this ticket and
// PC. Returns { id, record, created }.
async function openJob(root, o) {
  const opts = o || {};
  const now = opts.now instanceof Date ? opts.now : new Date();
  const id = folderName(opts.ticket, opts.serial, now);
  if (!id) throw Object.assign(new Error('bad ticket'), { code: 'ETICKET' });
  const jobs = jobsDirOf(root);
  await plainOrMissing(jobs, true);
  await fsp.mkdir(jobs, { recursive: true });
  const dir = path.join(jobs, id);
  await plainOrMissing(dir, true);
  let created = false;
  try { await fsp.mkdir(dir); created = true; } catch (e) { if (!e || e.code !== 'EEXIST') throw e; }
  let rec = await readRecord(dir, id);
  if (!rec) {
    rec = normalise({ ticket: opts.ticket, serial: opts.serial, model: opts.model, created: now.toISOString() }, id);
    await writeRecord(dir, rec);
  }
  return { id, record: rec, created };
}

async function readJob(root, id) {
  const dir = await folderOf(root, id);
  if (!dir) return null;
  return readRecord(dir, id);
}

// One read-modify-write of a job.json at a time, per folder.
const queues = new Map();   // folder path -> the tail of its queue

async function updateOnce(root, id, fn) {
  const dir = await folderOf(root, id);
  if (!dir) throw Object.assign(new Error('no job'), { code: 'ENOJOB' });
  const cur = (await readRecord(dir, id)) || normalise({}, id);
  const next = normalise(fn(JSON.parse(JSON.stringify(cur))) || cur, id);
  await writeRecord(dir, next);
  return next;
}

function updateJob(root, id, fn) {
  const key = path.join(String(root || ''), String(id || ''));
  const prev = queues.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => updateOnce(root, id, fn));
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

function recordDone(root, id, job, now) {
  if (!JOB_KEYS.includes(job)) return Promise.reject(Object.assign(new Error('bad job'), { code: 'EJOB' }));
  const at = (now instanceof Date ? now : new Date()).toISOString();
  return updateJob(root, id, (r) => {
    r.jobsDone.push({ job, at });
    // Already on the ticket? This job isn't yet: show the folder as not uploaded.
    if (r.upload.state === 'done') r.upload = { state: 'none', at: null, reason: '', doneAt: r.upload.doneAt || r.upload.at };
    return r;
  });
}

// upload: { state, reason?, coveredAt? }. coveredAt is the time of the newest
// job the uploaded note listed: when jobs were recorded after it while the note
// was being posted, 'done' is saved as 'none' (with doneAt), because the
// ticket doesn't have those yet.
function setUpload(root, id, upload, now) {
  const u = upload || {};
  const state = UPLOAD_STATES.includes(u.state) ? u.state : 'none';
  const at = (now instanceof Date ? now : new Date()).toISOString();
  return updateJob(root, id, (r) => {
    const prevDone = r.upload.doneAt || null;
    if (state === 'done') {
      const covered = u.coveredAt === undefined ? null : (isoAt(u.coveredAt) || '');
      const newer = covered === null ? [] : r.jobsDone.filter((j) => !covered || j.at > covered);
      r.upload = newer.length ? { state: 'none', at: null, reason: '', doneAt: at } : { state: 'done', at, reason: '', doneAt: at };
    } else {
      r.upload = { state, at: state === 'none' ? null : at, reason: state === 'failed' ? String(u.reason || '') : '', doneAt: prevDone };
    }
    return r;
  });
}

// The newest job time in a record ('' when none), for setUpload's coveredAt.
function newestDone(rec) {
  let max = '';
  for (const j of (rec && rec.jobsDone) || []) if (j.at > max) max = j.at;
  return max;
}

// Every job folder on the stick, newest first (by created), at most `max`.
async function listJobs(root, max) {
  const cap = Math.max(1, Math.min(Number(max) || MAX_RECENT, MAX_LIST));
  const jobs = jobsDirOf(root);
  let names = [];
  try {
    const st = await fsp.lstat(jobs);
    if (!st.isDirectory() || st.isSymbolicLink()) return [];
    names = await fsp.readdir(jobs);
  } catch { return []; }
  const ids = names.filter((n) => FOLDER_RE.test(n)).sort().reverse().slice(0, MAX_LIST);
  const out = [];
  for (const id of ids) {
    const rec = await readJob(root, id);
    if (rec) out.push(Object.assign({ id }, rec));
  }
  out.sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0) || (a.id < b.id ? 1 : -1));
  return out.slice(0, cap);
}

// The last time each job was recorded: { files: iso, ... }.
function lastDone(rec) {
  const out = {};
  for (const j of (rec && rec.jobsDone) || []) out[j.job] = j.at;
  return out;
}

// Folders whose results are not on their ticket yet (for the shut-down question).
function notUploaded(list) {
  return (list || []).filter((j) => j && j.upload && j.upload.state !== 'done' && j.jobsDone && j.jobsDone.length);
}

module.exports = {
  JOBS_DIR, RECORD, NO_SERIAL, FOLDER_RE, JOB_KEYS, UPLOAD_STATES, MAX_RECENT,
  cleanTicket, cleanSerial, cleanText, dayOf, folderName, parseId, normalise,
  folderOf, openJob, readJob, updateJob, recordDone, setUpload, newestDone, listJobs, lastDone, notUploaded,
};
