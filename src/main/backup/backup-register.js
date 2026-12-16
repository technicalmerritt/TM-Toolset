'use strict';

// Register of customer backups held on the workshop NAS: what was taken, when,
// and the date it should be deleted by. It lives in the data folder on the
// stick. PRIVACY: it holds a ticket number, never a customer or account name.

const fs = require('node:fs');

const MAX_ENTRIES = 500;

// Dates are the PC's own calendar days (yyyy-mm-dd), the same as the backup
// script writes into its manifest.
function dayOf(d) {
  const two = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}
function isoDay(ms) { return dayOf(new Date(ms)); }

// The date a backup taken at `takenMs` should be deleted by (yyyy-mm-dd).
function deleteAfter(takenMs, keepDays) {
  const days = (Number.isInteger(keepDays) && keepDays >= 1 && keepDays <= 3650) ? keepDays : 30;
  const d = new Date(takenMs);
  return dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
}

function cleanTicket(v) { return String(v == null ? '' : v).replace(/[^0-9A-Za-z-]/g, '').slice(0, 20); }
function cleanStamp(v) { return String(v == null ? '' : v).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 40); }

function read(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

// Like read(), but tells a missing register apart from one that is there and
// cannot be understood. A file that cannot be opened at all (locked, no
// permission) throws, so it is never written over.
function readForAdd(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { list: [], unreadable: false };
    throw e;
  }
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return { list, unreadable: false };
  } catch { /* fall through */ }
  return { list: [], unreadable: true };
}

// Adds one backup (finished, or stopped part-way) and returns the entry that
// was written. info: { ticket, stage, stamp, bytes, keepDays, partial, infected }.
// `report` (optional) is filled in with what else happened:
//   copiedUnreadable: the old register could not be read, so it was kept as
//     backup-register.json.corrupt-<ms>.bak and a new one started;
//   dropped: how many entries past their delete-by date were removed to stay
//     within MAX_ENTRIES. An entry that is not yet due is never removed.
function add(file, info, nowMs, report) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const i = info || {};
  const bytes = Number(i.bytes);
  const entry = {
    ticket: cleanTicket(i.ticket),
    stage: i.stage === 'image' ? 'image' : 'files',
    stamp: cleanStamp(i.stamp),
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : null,
    takenAt: isoDay(now),
    deleteAfter: deleteAfter(now, i.keepDays),
  };
  // A run that stopped part-way still left files on the NAS; one taken from a
  // PC that may be infected needs scanning before it is restored.
  if (i.partial === true) entry.partial = true;
  if (i.infected === true) entry.infected = true;
  const rep = (report && typeof report === 'object') ? report : {};
  const got = readForAdd(file);
  if (got.unreadable) {
    // Keep the old register before starting again: it is the only record of
    // which backups are on the NAS. If the copy fails, nothing is written.
    fs.copyFileSync(file, file + '.corrupt-' + now + '.bak');
    rep.copiedUnreadable = true;
  }
  const list = got.list;
  list.push(entry);
  // Over the limit: drop the oldest entries whose delete-by date has passed,
  // and only those.
  let over = list.length - MAX_ENTRIES;
  let keep = list;
  rep.dropped = 0;
  if (over > 0) {
    const today = isoDay(now);
    keep = list.filter((e) => {
      if (over > 0 && e !== entry && (!e || typeof e !== 'object' || (typeof e.deleteAfter === 'string' && e.deleteAfter < today))) { over--; rep.dropped++; return false; }
      return true;
    });
  }
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 10);
  try {
    fs.writeFileSync(tmp, JSON.stringify(keep, null, 1));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
  return entry;
}

// Entries whose delete-by date has passed.
function due(file, nowMs) {
  const today = isoDay(Number.isFinite(nowMs) ? nowMs : Date.now());
  return read(file).filter((e) => e && typeof e.deleteAfter === 'string' && e.deleteAfter < today);
}

module.exports = { add, due, read, deleteAfter, isoDay };
