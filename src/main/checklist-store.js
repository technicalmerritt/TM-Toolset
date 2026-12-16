'use strict';

// Intake / QC checklists: the rules for what may be kept on the USB stick.
//
// A checklist is kept per Syncro ticket id and nothing else. Every entry is
// rebuilt here from a strict shape, so whatever the renderer sends, the file
// can only ever hold: which boxes were ticked, short notes, the ticket number
// and when it was last changed. No customer name is stored (the ticket has
// it), nothing is kept without a ticket, and entries older than KEEP_DAYS are
// removed.

const KEEP_DAYS = 90;
const MAX_TICKETS = 500;
const MAX_ITEMS = 60;
const MAX_ITEM_NOTE = 500;
const MAX_SECTION_NOTE = 2000;
const SECTIONS = ['intake', 'qc'];
const STATES = ['ok', 'issue', 'na'];
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const KEY_RE = /^\d{1,12}$/;
const DAY = 86400000;
// No PC with a working clock reads earlier than this (jobs-store.js and
// stickdata.js use the same floor).
const CLOCK_FLOOR = Date.UTC(2026, 0, 1);

function validKey(k) {
  const s = String(k == null ? '' : k).trim();
  return KEY_RE.test(s) ? s : '';
}

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  // Keep line breaks in notes; drop other control characters.
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max);
}

// keepStamp: keep the stored updatedAt as it is (used when this PC's clock
// cannot be trusted, so a wrong date is never written over a right one).
function sanitizeEntry(raw, now, keepStamp) {
  const out = { intake: { items: {}, note: '' }, qc: { items: {}, note: '' } };
  const src = (raw && typeof raw === 'object') ? raw : {};
  for (const sec of SECTIONS) {
    const s = (src[sec] && typeof src[sec] === 'object') ? src[sec] : {};
    out[sec].note = cleanText(s.note, MAX_SECTION_NOTE);
    const items = (s.items && typeof s.items === 'object' && !Array.isArray(s.items)) ? s.items : {};
    let n = 0;
    for (const id of Object.keys(items)) {
      if (n >= MAX_ITEMS) break;
      if (!ID_RE.test(id)) continue;
      const v = items[id];
      if (!v || typeof v !== 'object') continue;
      const state = STATES.indexOf(v.state) >= 0 ? v.state : '';
      const note = cleanText(v.note, MAX_ITEM_NOTE);
      if (!state && !note) continue;
      out[sec].items[id] = { state, note };
      n++;
    }
  }
  const num = String(src.ticketNumber == null ? '' : src.ticketNumber).trim();
  out.ticketNumber = /^\d{1,12}$/.test(num) ? num : null;
  const at = Number(src.updatedAt);
  out.updatedAt = Number.isFinite(at) && at > 0 && (keepStamp || at <= now) ? at : now;
  return out;
}

// Can this PC's clock be trusted for ageing checklists? Not when it reads
// earlier than the floor (a flat CMOS battery), or when any checklist was
// saved more than a day after "now" (this clock is behind the PC that saved it).
function clockOk(db, now) {
  if (!(Number(now) >= CLOCK_FLOOR)) return false;
  const tickets = (db && db.tickets && typeof db.tickets === 'object') ? db.tickets : {};
  for (const k of Object.keys(tickets)) {
    const at = Number(tickets[k] && tickets[k].updatedAt);
    if (Number.isFinite(at) && at > now + DAY) return false;
  }
  return true;
}

// The time to stamp on a checklist being saved now. With a clock that cannot
// be trusted, never earlier than the newest stamp already on the stick, so the
// entry is not aged out as soon as the stick is back on a PC with the right date.
function saveStamp(db, now) {
  if (clockOk(db, now)) return now;
  let newest = 0;
  const tickets = (db && db.tickets && typeof db.tickets === 'object') ? db.tickets : {};
  for (const k of Object.keys(tickets)) {
    const at = Number(tickets[k] && tickets[k].updatedAt);
    if (Number.isFinite(at) && at > newest) newest = at;
  }
  return Math.max(Number(now) || 0, newest);
}

function isEmpty(entry) {
  for (const sec of SECTIONS) {
    const s = entry && entry[sec];
    if (!s) continue;
    if (s.note) return false;
    if (s.items && Object.keys(s.items).length) return false;
  }
  return true;
}

// Rebuild the whole file from the strict shape. Returns { db, changed }:
// `changed` is true when anything was dropped or rewritten, so the caller can
// write the cleaned file back straight away (old data really leaves the stick).
function clean(db, now) {
  // With a clock that cannot be trusted nothing is aged out and no stored date
  // is changed, so a PC with the wrong date cannot wipe the checklists.
  const trusted = clockOk(db, now);
  const cutoff = trusted ? now - KEEP_DAYS * DAY : -Infinity;
  const before = JSON.stringify((db && db.tickets) || {});
  const kept = [];
  const tickets = (db && db.tickets && typeof db.tickets === 'object') ? db.tickets : {};
  for (const k of Object.keys(tickets)) {
    const key = validKey(k);
    if (!key) continue; // includes the old shared "no-ticket" bucket
    const raw = tickets[k];
    const at = Number(raw && raw.updatedAt);
    if (!Number.isFinite(at) || at < cutoff) continue;
    const e = sanitizeEntry(raw, now, !trusted);
    if (isEmpty(e)) continue;
    kept.push([key, e]);
  }
  kept.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out = {};
  for (const [k, e] of kept.slice(0, MAX_TICKETS)) out[k] = e;
  return { db: { version: 1, tickets: out }, changed: JSON.stringify(out) !== before };
}

module.exports = { validKey, sanitizeEntry, isEmpty, clean, clockOk, saveStamp, KEEP_DAYS, MAX_TICKETS, CLOCK_FLOOR };
