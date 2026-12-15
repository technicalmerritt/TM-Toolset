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

function validKey(k) {
  const s = String(k == null ? '' : k).trim();
  return KEY_RE.test(s) ? s : '';
}

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  // Keep line breaks in notes; drop other control characters.
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max);
}

function sanitizeEntry(raw, now) {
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
  out.updatedAt = Number.isFinite(at) && at > 0 && at <= now ? at : now;
  return out;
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
  const cutoff = now - KEEP_DAYS * 86400000;
  const before = JSON.stringify((db && db.tickets) || {});
  const kept = [];
  const tickets = (db && db.tickets && typeof db.tickets === 'object') ? db.tickets : {};
  for (const k of Object.keys(tickets)) {
    const key = validKey(k);
    if (!key) continue; // includes the old shared "no-ticket" bucket
    const raw = tickets[k];
    const at = Number(raw && raw.updatedAt);
    if (!Number.isFinite(at) || at < cutoff) continue;
    const e = sanitizeEntry(raw, now);
    if (isEmpty(e)) continue;
    kept.push([key, e]);
  }
  kept.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out = {};
  for (const [k, e] of kept.slice(0, MAX_TICKETS)) out[k] = e;
  return { db: { version: 1, tickets: out }, changed: JSON.stringify(out) !== before };
}

module.exports = { validKey, sanitizeEntry, isEmpty, clean, KEEP_DAYS, MAX_TICKETS };
