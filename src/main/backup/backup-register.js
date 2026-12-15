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

// Adds one finished backup and returns the entry that was written.
function add(file, info, nowMs) {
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
  const list = read(file);
  list.push(entry);
  const keep = list.length > MAX_ENTRIES ? list.slice(list.length - MAX_ENTRIES) : list;
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(keep, null, 1));
  fs.renameSync(tmp, file);
  return entry;
}

// Entries whose delete-by date has passed.
function due(file, nowMs) {
  const today = isoDay(Number.isFinite(nowMs) ? nowMs : Date.now());
  return read(file).filter((e) => e && typeof e.deleteAfter === 'string' && e.deleteAfter < today);
}

module.exports = { add, due, read, deleteAfter, isoDay };
