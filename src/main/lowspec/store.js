'use strict';
// Low-spec PC: where a run has got to, kept on the stick so it survives the
// restart. One small file, lowspec.json, with one entry per PC (by the same
// machine id the guided jobs use).
//
// COUNTS AND FIGURES ONLY. No program name, account, PC name, customer or
// ticket is ever written here: every entry is rebuilt from the strict shape
// below, so nothing else can ride along. The names of what was changed live
// in the undo record on the customer's own PC, not on the stick.
//
//   { v: 1, pcs: { <machine id>: {
//       updatedAt,
//       run:      'tuneup:1798539000000' | ''   the guided job it belongs to
//       before:   figures | null                the idle reading before
//       after:    figures | null                the idle reading after
//       noAfter:  true when the technician finished without an after reading
//       parts:    { before: {memGB, driveKind, driveGB} | null, after: ... | null }
//       seen:     { edge, chrome }              seen running with no window open
//       applied:  { at, up (ms Windows had been running), record, done, refused, already, startup, extras: [setting ids],
//                   restorePoint, restoreAt, lost: '' | 'gone' | 'damaged' | 'unsafe' } | null
//                   (lost: what this PC last said of the undo record, where "Put everything back" could not use it)
//       back:     { at, back, left, still, open } | null     put back (still: how many of the rows left are
//                   still as TM Toolset set them, and can be put back another time)
//       earlier:  [{ at, done, of, record, lost: '' | 'gone' | 'damaged' | 'unsafe', restorePoint, restoreAt }]
//                 earlier Applies of this run that TM Toolset has no note of putting back
//                 (when, how many are not put back, of how many made, which undo record, and what the PC last said of that record)
//       leaveOut: true when the technician left it off the customer report
//       unsure:   { what: 'apply' | 'putback', at } | null   the outcome of that call is not known
//                 (written before the call is made; one word and a time, nothing else)
//   } } }

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const X = require('./text');

const FILE = 'lowspec.json';
const MAX_AGE_MS = 90 * 86400000;
const MAX_PCS = 300;
const RUN = /^(newpc|repair|tuneup|health|visit|data|dead|used|virus|reinstall):\d{10,16}$/;
const RECORD = /^ls-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/;
const EXTRAS = ['widgets', 'feeds', 'edge-bg', 'chrome-bg', 'effects'];
const KINDS = ['hdd', 'ssd', 'emmc', 'sd'];
// What this PC last said of an earlier Apply's undo record, where "Put everything back" could not use it.
const LOST_WORDS = ['gone', 'damaged', 'unsafe'];
const MAX_EARLIER = 6;

const num = (v, max) => (X.isNum(v) && v >= 0 && v <= max ? v : null);
const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const when = (v) => (Number.isInteger(v) && v > 1e12 && v < 5e12 ? v : null);

function cleanFigures(f) {
  if (!X.isObj(f)) return null;
  const at = when(f.at);
  const cpu = num(f.cpuPct, 100);
  const mem = num(f.memUsedGB, 4096);
  if (at === null || cpu === null || mem === null) return null;
  return {
    at, memUsedGB: mem, memTotalGB: num(f.memTotalGB, 4096), cpuPct: cpu, diskPct: num(f.diskPct, 100),
    procs: int(f.procs, 100000), startup: int(f.startup, 500), startSec: int(f.startSec, 3600),
    afterRestartMin: int(f.afterRestartMin, 100000), mains: typeof f.mains === 'boolean' ? f.mains : null,
    people: int(f.people, 100), ownMemGB: num(f.ownMemGB, 64), touches: int(f.touches, 1000) || 0,
    // An after reading: 'same' when the check after the restart had said the same person is
    // signed in, 'unchecked' when changes were made and it had not. A word, never a name.
    who: f.who === 'same' || f.who === 'unchecked' ? f.who : '',
  };
}

function cleanParts(p) {
  if (!X.isObj(p)) return null;
  return { memGB: num(p.memGB, 4096), driveKind: KINDS.includes(p.driveKind) ? p.driveKind : null, driveGB: num(p.driveGB, 100000) };
}

function cleanEntry(e) {
  if (!X.isObj(e)) return null;
  const out = {
    updatedAt: when(e.updatedAt) || 0,
    run: typeof e.run === 'string' && RUN.test(e.run) ? e.run : '',
    before: cleanFigures(e.before), after: cleanFigures(e.after), noAfter: e.noAfter === true,
    parts: { before: cleanParts(X.isObj(e.parts) ? e.parts.before : null), after: cleanParts(X.isObj(e.parts) ? e.parts.after : null) },
    seen: { edge: !!(X.isObj(e.seen) && e.seen.edge === true), chrome: !!(X.isObj(e.seen) && e.seen.chrome === true) },
    applied: null, back: null, leaveOut: e.leaveOut === true,
    // When a before reading last said "restart first" (a time, nothing else).
    wantBefore: when(e.wantBefore),
    // The outcome of a call that may have changed this PC was not received in
    // full: which call (one word) and when it was made (a time). Nothing else.
    // Set BEFORE the call is made; cleared only by the call's full answer, or
    // by a later read of the PC that settles it (index.js: the gate).
    unsure: null,
  };
  if (X.isObj(e.unsure) && when(e.unsure.at) !== null && (e.unsure.what === 'apply' || e.unsure.what === 'putback')) out.unsure = { what: e.unsure.what, at: when(e.unsure.at) };
  if (X.isObj(e.applied) && when(e.applied.at) !== null) {
    const a = e.applied;
    out.applied = {
      at: when(a.at), record: typeof a.record === 'string' && RECORD.test(a.record) ? a.record : '',
      // How long Windows had been running when the changes were made (ms): a
      // shorter time later means it has restarted, whatever the clock says.
      up: X.isNum(a.up) && a.up >= 0 && a.up < 1e12 ? Math.round(a.up) : null,
      done: int(a.done, 64) || 0, refused: int(a.refused, 64) || 0, already: int(a.already, 64) || 0, startup: int(a.startup, 64) || 0,
      extras: (Array.isArray(a.extras) ? a.extras : []).filter((x, i, l) => EXTRAS.includes(x) && l.indexOf(x) === i),
      restorePoint: a.restorePoint === true, restoreAt: when(a.restoreAt),
      lost: typeof a.record === 'string' && RECORD.test(a.record) && LOST_WORDS.includes(a.lost) ? a.lost : '',
    };
  }
  if (X.isObj(e.back) && when(e.back.at) !== null) {
    const left = int(e.back.left, 64) || 0;
    // (still: never more than were left; a stick written before it was kept has none, and "left" stands in)
    const still = int(e.back.still, 64);
    out.back = { at: when(e.back.at), back: int(e.back.back, 64) || 0, left, still: still === null ? left : Math.min(still, left), open: e.back.open === true, unsure: e.back.unsure === true };
  }
  // Earlier Applies not put back: counts, times, the record's id and one of three words. Nothing else.
  out.earlier = [];
  for (const x of Array.isArray(e.earlier) ? e.earlier.slice(0, MAX_EARLIER * 2) : []) {
    if (!X.isObj(x) || when(x.at) === null || typeof x.record !== 'string' || !RECORD.test(x.record)) continue;
    if (out.earlier.some((y) => y.record === x.record) || (out.applied && out.applied.record === x.record)) continue;
    const done = int(x.done, 64) || 0;
    // (of: how many that Apply made; never fewer than are still not put back)
    out.earlier.push({ at: when(x.at), done, of: Math.max(int(x.of, 64) || 0, done), record: x.record, lost: LOST_WORDS.includes(x.lost) ? x.lost : '', restorePoint: x.restorePoint === true, restoreAt: when(x.restoreAt) });
    if (out.earlier.length >= MAX_EARLIER) break;
  }
  return out;
}

const empty = () => cleanEntry({});

function createStore(opts) {
  const o = opts || {};
  const file = () => path.join(typeof o.dir === 'function' ? o.dir() : o.dir, FILE);
  const pc = () => { try { return String(typeof o.machineId === 'function' ? o.machineId() : o.machineId || ''); } catch { return ''; } };
  const now = () => (typeof o.now === 'function' ? o.now() : Date.now());
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  async function readAll() {
    let raw;
    try { raw = await fsp.readFile(file(), 'utf8'); } catch { return { v: 1, pcs: {} }; }
    if (raw.length > 4 * 1024 * 1024) return { v: 1, pcs: {} };
    let j;
    try { j = JSON.parse(raw); } catch { return { v: 1, pcs: {} }; }
    const db = { v: 1, pcs: {} };
    if (!X.isObj(j) || !X.isObj(j.pcs)) return db;
    const t = now();
    for (const k of Object.keys(j.pcs).slice(0, MAX_PCS * 2)) {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(k)) continue;
      const e = cleanEntry(j.pcs[k]);
      if (!e || !(e.updatedAt > t - MAX_AGE_MS)) continue;
      db.pcs[k] = e;
    }
    return db;
  }
  async function writeAll(db) {
    const keys = Object.keys(db.pcs).sort((a, b) => db.pcs[b].updatedAt - db.pcs[a].updatedAt).slice(0, MAX_PCS);
    const out = { v: 1, pcs: {} };
    for (const k of keys) out.pcs[k] = db.pcs[k];
    const p = file();
    const tmp = p + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    await fsp.writeFile(tmp, JSON.stringify(out));
    try { await fsp.rename(tmp, p); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw e; }
  }

  return {
    // This PC's entry (an empty one when there is none).
    get() { return serial(async () => { const id = pc(); const db = await readAll(); return (id && db.pcs[id]) || empty(); }); },
    // change(entry) edits the entry in place. -> the saved entry, or null when it could not be saved.
    update(change) {
      return serial(async () => {
        const id = pc();
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return null;
        const db = await readAll();
        const e = db.pcs[id] || empty();
        change(e);
        e.updatedAt = now();
        const clean = cleanEntry(e);
        db.pcs[id] = clean;
        try { await writeAll(db); return clean; } catch { return null; }
      });
    },
    clear() {
      return serial(async () => {
        const id = pc();
        const db = await readAll();
        if (!db.pcs[id]) return true;
        delete db.pcs[id];
        try { await writeAll(db); return true; } catch { return false; }
      });
    },
  };
}

module.exports = { createStore, cleanEntry, cleanFigures, cleanParts, FILE, EXTRAS, LOST_WORDS, MAX_EARLIER };
