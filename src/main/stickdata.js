'use strict';

// "Data on this stick": what the USB stick's data folder holds about jobs and
// customers, how old it is, how long it is kept, and deleting it.
//
// Pure logic over a data folder passed in, so it can be tested on a temp
// folder. It only ever touches the stores in the fixed table below, at the
// fixed places inside the data folder named there. It never takes a path from
// anyone. Before anything is read, changed or removed:
//   - the path is resolved and must sit inside the data folder;
//   - it must match one of the ALLOWED patterns (so tools.json, the Tools
//     folder, the licence and anything else not in the table can never be
//     removed, whatever goes wrong elsewhere);
//   - neither it nor any folder between it and the data folder may be a
//     symbolic link or a junction, and its real path must still be inside
//     the data folder. A link is never followed and never removed.
//
// The summary is counts, dates and sizes only. No name, ticket number, serial
// or file name leaves this module.
//
// Stores that have their own module are changed through it (saved builds
// through parts/pcb-builds.js, guided jobs through jobs-store.js, checklists
// through checklist-store.js, job records through job-record-store.js), so each file format stays in one place. The
// caller can pass the app's own store objects and queues in `hooks`, so a
// change made here waits for a save already in progress there.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const DAY = 86400000;
// A PC whose clock is before this is not trusted to age anything out.
const CLOCK_FLOOR = Date.UTC(2026, 0, 1);
// Identity cards are flagged this many days before they are removed.
const DUE_SOON_DAYS = 14;
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_WALK = 20000;

// What may ever be read, rewritten or removed, relative to the data folder
// ('/' separators). Matched case-insensitively, as Windows names are.
const CORRUPT = '\\.corrupt(?:-\\d{10,16})?(?:\\.bak)?';
const TMP = '\\.tmp-[A-Za-z0-9-]{1,40}';
const REMOVED = '\\.removed-\\d{10,16}\\.bak';
const ALLOWED = [
  new RegExp('^pcb-builds\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^checklists\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^job-records\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^jobs\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^parts-history\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^feedback\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^backup-register\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^logs/activity\\.log(?:' + TMP + ')?$', 'i'),
  /^Identity\/[^/]+\.json$/i,
  /^power-signatures\/[^/]+\.json$/i,
  /^feedback-audio\/[^/]+\.webm$/i,
  /^Firmware\/extracted_[^/]+(?:\/.+)?$/i,
  new RegExp('^tools\\.json' + CORRUPT + '$', 'i'),
  new RegExp('^(?:pcb-builds|checklists|job-records|jobs|parts-history|feedback|backup-register)\\.json' + CORRUPT + '$', 'i'),
  /^BitLocker-recovery-keys[A-Za-z0-9 ()_.-]{0,80}\.txt$/i,
  // Scam recovery: the case records and "Not on the list" notes, with the copies
  // kept aside when one was damaged or pruned (scam/library/cases.js).
  new RegExp('^scam-(?:cases|suggestions)\\.json(?:' + TMP + ')?$', 'i'),
  new RegExp('^scam-(?:cases|suggestions)\\.json(?:' + CORRUPT + '|' + REMOVED + ')$', 'i'),
  // Ask Claude: saved questions and answers (ask/saved.js).
  new RegExp('^claude-questions\\.json(?:' + TMP + ')?$', 'i'),
];
const SETTINGS_COPY_RE = new RegExp('^tools\\.json' + CORRUPT + '$', 'i');
const DATA_COPY_RE = new RegExp('^(?:pcb-builds|checklists|job-records|jobs|parts-history|feedback|backup-register)\\.json' + CORRUPT + '$', 'i');
// The scam case files' copies kept aside, listed and aged out with the other data copies.
const SCAM_COPY_RE = new RegExp('^scam-(?:cases|suggestions)\\.json(?:' + CORRUPT + '|' + REMOVED + ')$', 'i');
const BITLOCKER_RE = /^BitLocker-recovery-keys[A-Za-z0-9 ()_.-]{0,80}\.txt$/i;
const STAMP_RE = /\.(?:corrupt|removed)-(\d{10,16})/i;

// ---------------------------------------------------------------------------
// Path guards
// ---------------------------------------------------------------------------
function relOf(ctx, full) { return path.relative(ctx.root, full).split(path.sep).join('/'); }
function allowedRel(rel) {
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split('/').some((s) => s === '..' || s === '.' || s === '')) return false;
  return ALLOWED.some((re) => re.test(rel));
}
function insideRoot(ctx, full) {
  const r = path.resolve(full);
  return r !== ctx.root && r.startsWith(ctx.root + path.sep);
}
// Windows names are not case-sensitive, and realpath gives the name's own case.
const samePath = (a, b) => (process.platform === 'win32' ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);
async function lst(p) { try { return await fsp.lstat(p); } catch { return null; } }
function lstSync(p) { try { return fs.lstatSync(p); } catch { return null; } }

// Every folder from the data folder down to (not including) `full` must be a
// real folder, not a link or junction, and its real path must be where it
// claims to be.
async function parentsOk(ctx, full) {
  const parts = path.relative(ctx.root, path.dirname(full)).split(path.sep).filter(Boolean);
  let cur = ctx.root;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    const st = await lst(cur);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  try { return samePath(await fsp.realpath(path.dirname(full)), path.dirname(full)); } catch { return false; }
}
function parentsOkSync(ctx, full) {
  const parts = path.relative(ctx.root, path.dirname(full)).split(path.sep).filter(Boolean);
  let cur = ctx.root;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    const st = lstSync(cur);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  try { return samePath(fs.realpathSync.native(path.dirname(full)), path.dirname(full)); } catch { return false; }
}

// The path of a plain file the table allows, or null. `mayBeMissing`: a
// missing file is fine (returns { full, st: null }).
async function plainFile(ctx, rel, mayBeMissing) {
  const full = path.resolve(ctx.root, ...rel.split('/'));
  if (!insideRoot(ctx, full) || !allowedRel(relOf(ctx, full))) return null;
  if (!(await parentsOk(ctx, full))) { if (mayBeMissing && !(await lst(path.dirname(full)))) return { full, st: null }; ctx.skipped++; return null; }
  const st = await lst(full);
  if (!st) return mayBeMissing ? { full, st: null } : null;
  if (st.isSymbolicLink() || !st.isFile()) { ctx.skipped++; return null; }
  return { full, st };
}
function plainFileSync(ctx, rel) {
  const full = path.resolve(ctx.root, ...rel.split('/'));
  if (!insideRoot(ctx, full) || !allowedRel(relOf(ctx, full))) return null;
  if (!parentsOkSync(ctx, full)) return lstSync(path.dirname(full)) ? null : { full, st: null };
  const st = lstSync(full);
  if (!st) return { full, st: null };
  if (st.isSymbolicLink() || !st.isFile()) { ctx.skipped++; return null; }
  return { full, st };
}
// A real folder at a fixed place (not a link), or null.
async function realDir(ctx, rel) {
  const full = path.resolve(ctx.root, ...rel.split('/'));
  if (!insideRoot(ctx, full)) return null;
  if (!(await parentsOk(ctx, full))) return null;
  const st = await lst(full);
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory()) { ctx.skipped++; return null; }
  try { if (!samePath(await fsp.realpath(full), full)) return null; } catch { return null; }
  return full;
}

// Remove one plain file, after checking it once more just before.
async function unlinkChecked(ctx, full) {
  if (!insideRoot(ctx, full) || !allowedRel(relOf(ctx, full))) return false;
  if (!(await parentsOk(ctx, full))) return false;
  const st = await lst(full);
  if (!st || st.isSymbolicLink() || !st.isFile()) return false;
  try { await fsp.unlink(full); return true; } catch { return false; }
}
function unlinkCheckedSync(ctx, full) {
  if (!insideRoot(ctx, full) || !allowedRel(relOf(ctx, full))) return false;
  if (!parentsOkSync(ctx, full)) return false;
  const st = lstSync(full);
  if (!st || st.isSymbolicLink() || !st.isFile()) return false;
  try { fs.unlinkSync(full); return true; } catch { return false; }
}

// Remove a folder and what is in it. Links inside are left where they are
// (never followed, never removed), so a folder holding one stays behind.
async function rmTreeChecked(ctx, dir, budget) {
  if (!insideRoot(ctx, dir) || !allowedRel(relOf(ctx, dir))) return false;
  const st = await lst(dir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  try { if (!samePath(await fsp.realpath(dir), dir)) return false; } catch { return false; }
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return false; }
  for (const n of names) {
    if (budget.n-- <= 0) return false;
    const p = path.join(dir, n);
    const s = await lst(p);
    if (!s) continue;
    if (s.isSymbolicLink()) { ctx.skipped++; continue; }
    if (s.isDirectory()) await rmTreeChecked(ctx, p, budget);
    else if (s.isFile()) await unlinkChecked(ctx, p);
  }
  try { await fsp.rmdir(dir); return true; } catch { return false; }
}

async function treeBytes(ctx, dir, budget) {
  let total = 0;
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return 0; }
  for (const n of names) {
    if (budget.n-- <= 0) break;
    const p = path.join(dir, n);
    const s = await lst(p);
    if (!s || s.isSymbolicLink()) continue;
    if (s.isDirectory()) total += await treeBytes(ctx, p, budget);
    else if (s.isFile()) total += s.size;
  }
  return total;
}

// Read a JSON data file. { st: null } when missing; { bad: true } when it
// cannot be read as JSON; null when the path is refused (a link, say).
async function readJson(ctx, rel) {
  const f = await plainFile(ctx, rel, true);
  if (!f) return null;
  if (!f.st) return { full: f.full, st: null, data: null };
  if (f.st.size > MAX_JSON_BYTES) return { full: f.full, st: f.st, bad: true };
  try { return { full: f.full, st: f.st, data: JSON.parse(await fsp.readFile(f.full, 'utf8')) }; }
  catch { return { full: f.full, st: f.st, bad: true }; }
}
function readJsonSync(ctx, rel) {
  const f = plainFileSync(ctx, rel);
  if (!f) return null;
  if (!f.st) return { full: f.full, st: null, data: null };
  if (f.st.size > MAX_JSON_BYTES) return { full: f.full, st: f.st, bad: true };
  try { return { full: f.full, st: f.st, data: JSON.parse(fs.readFileSync(f.full, 'utf8')) }; }
  catch { return { full: f.full, st: f.st, bad: true }; }
}
const tmpName = (full) => full + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
// Write a data file the table allows: temp file, then rename over it.
async function writeAtomic(ctx, full, text) {
  const tmp = tmpName(full);
  if (!insideRoot(ctx, full) || !allowedRel(relOf(ctx, full)) || !allowedRel(relOf(ctx, tmp))) throw new Error('refused');
  if (!(await parentsOk(ctx, full))) throw new Error('refused');
  const st = await lst(full);
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error('refused');
  try { await fsp.writeFile(tmp, text, 'utf8'); await fsp.rename(tmp, full); }
  catch (e) { try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ } throw e; }
}
function writeAtomicSync(ctx, full, text) {
  const tmp = tmpName(full);
  if (!insideRoot(ctx, full) || !allowedRel(relOf(ctx, full)) || !allowedRel(relOf(ctx, tmp))) throw new Error('refused');
  if (!parentsOkSync(ctx, full)) throw new Error('refused');
  const st = lstSync(full);
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error('refused');
  try { fs.writeFileSync(tmp, text, 'utf8'); fs.renameSync(tmp, full); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
}

// Files directly in a fixed folder (or the data folder itself) whose names
// match `re`. Links are skipped (and counted in ctx.skipped).
async function filesIn(ctx, relDir, re) {
  const dir = relDir ? await realDir(ctx, relDir) : ctx.root;
  if (!dir) return [];
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!re.test(n)) continue;
    const full = path.join(dir, n);
    if (!allowedRel(relOf(ctx, full))) continue;
    const st = await lst(full);
    if (!st) continue;
    if (st.isSymbolicLink()) { ctx.skipped++; continue; }
    if (!st.isFile()) continue;
    out.push({ name: n, full, st });
  }
  return out;
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const parseTime = (v) => { if (typeof v === 'number') return num(v); const t = Date.parse(String(v == null ? '' : v)); return Number.isFinite(t) ? t : NaN; };
// A feedback note keeps its memo's full path from the day it was recorded;
// the stick may have had another drive letter then, so match by file name.
const memoName = (x) => String((x && x.audio) || '').split(/[\\/]/).pop().toLowerCase();
const stampOf = (name, st) => { const m = STAMP_RE.exec(name); return m ? Number(m[1]) : st.mtimeMs; };

// ---------------------------------------------------------------------------
// The stores. scan(ctx) -> { items: [{ at, bytes }], bytes } ; remove(ctx, test)
// -> { removed }, where test(at) says whether an entry of that age goes.
// ---------------------------------------------------------------------------
function pcbStoreOf(ctx) {
  const h = ctx.hooks.pcbStore;
  if (h) return typeof h === 'function' ? h() : h;
  if (!ctx._pcb) ctx._pcb = require('./parts/pcb-builds').createStore(ctx.root);
  return ctx._pcb;
}
function jobsStoreOf(ctx) {
  const h = ctx.hooks.jobsStore;
  if (h) return typeof h === 'function' ? h() : h;
  if (!ctx._jobs) ctx._jobs = require('./jobs-store').create({ file: path.join(ctx.root, 'jobs.json') });
  return ctx._jobs;
}
const queue = (ctx, name) => (typeof ctx.hooks[name] === 'function' ? ctx.hooks[name] : (fn) => fn());
// Feedback notes are also changed by the feedback handlers in main.js. Both go
// through the one queue in feedback-store.js, so neither can undo the other.
// Job records are also changed by the report handlers (report-ipc.js). Both go
// through the one queue in job-record-store.js.
const jobRecordQueue = (ctx) => (typeof ctx.hooks.jobRecordSerial === 'function' ? ctx.hooks.jobRecordSerial : require('./job-record-store').serial);
const feedbackQueue = (ctx) => (typeof ctx.hooks.feedbackSerial === 'function' ? ctx.hooks.feedbackSerial : require('./feedback-store').serial);

function pcbKind(kind) {
  return {
    async scan(ctx) {
      // Checked here first, so an unreadable file is reported, not copied
      // again by the store on every look at this page.
      const j = await readJson(ctx, 'pcb-builds.json');
      if (!j || !j.st) return { items: [], bytes: 0 };
      if (j.bad) return { items: [{ at: NaN }], bytes: j.st.size, bad: true };
      const a = (await pcbStoreOf(ctx).ages())[kind];
      return { items: a.times.map((at) => ({ at })), bytes: a.bytes };
    },
    async remove(ctx, test, days) {
      const j = await readJson(ctx, 'pcb-builds.json');
      if (!j || !j.st) return { removed: 0 };
      if (j.bad) {
        // Unreadable, so the app already treats it as empty. "Everything"
        // replaces it, so no customer name is left in it.
        if (days !== 0) return { removed: 0 };
        await writeAtomic(ctx, j.full, JSON.stringify({ version: 1, saved: [], history: [] }));
        return { removed: 1 };
      }
      // The store applies the same cutoff itself (entries changed before it go).
      const r = await pcbStoreOf(ctx).clear(kind, days * DAY);
      return { removed: r.removed };
    },
  };
}

const STORES = {
  'pcb-saved': Object.assign({ name: ['saved PC build', 'saved PC builds'], keepDays: null, allJobs: true }, pcbKind('saved')),
  'pcb-history': Object.assign({ name: ['PC Builder history entry', 'PC Builder history entries'], keepDays: 60, allJobs: true }, pcbKind('history')),

  checklists: {
    name: ['intake and QC checklist', 'intake and QC checklists'], keepDays: 90, allJobs: true,
    async scan(ctx) {
      const j = await readJson(ctx, 'checklists.json');
      if (!j || !j.st) return { items: [], bytes: 0 };
      if (j.bad) return { items: [{ at: NaN }], bytes: j.st.size, bad: true };
      const cs = require('./checklist-store');
      const t = (j.data && j.data.tickets && typeof j.data.tickets === 'object') ? j.data.tickets : {};
      const items = Object.keys(t).filter((k) => cs.validKey(k)).map((k) => ({ at: num(t[k] && t[k].updatedAt) }));
      return { items, bytes: j.st.size };
    },
    remove(ctx, test, days) {
      return queue(ctx, 'checklistSerial')(async () => {
        const j = await readJson(ctx, 'checklists.json');
        if (!j || !j.st) return { removed: 0 };
        const cs = require('./checklist-store');
        if (j.bad) {
          if (days !== 0) return { removed: 0 };
          await writeAtomic(ctx, j.full, JSON.stringify({ version: 1, tickets: {} }));
          return { removed: 1 };
        }
        const t = (j.data && j.data.tickets && typeof j.data.tickets === 'object') ? j.data.tickets : {};
        const keep = {};
        let removed = 0;
        for (const k of Object.keys(t)) {
          if (!cs.validKey(k)) continue;
          if (test(num(t[k] && t[k].updatedAt))) removed++; else keep[k] = t[k];
        }
        if (!removed) return { removed: 0 };
        // The store's own rules decide what is written back.
        const { db } = cs.clean({ version: 1, tickets: keep }, ctx.now);
        await writeAtomic(ctx, j.full, JSON.stringify(db));
        return { removed };
      });
    },
  },

  'job-records': {
    name: ['job record', 'job records'], keepDays: 90, allJobs: true,
    async scan(ctx) {
      const j = await readJson(ctx, 'job-records.json');
      if (!j || !j.st) return { items: [], bytes: 0 };
      if (j.bad) return { items: [{ at: NaN }], bytes: j.st.size, bad: true };
      const js = require('./job-record-store');
      const t = (j.data && j.data.tickets && typeof j.data.tickets === 'object') ? j.data.tickets : {};
      const items = Object.keys(t).filter((k) => js.validKey(k) === k).map((k) => ({ at: num(t[k] && t[k].updatedAt) }));
      return { items, bytes: j.st.size };
    },
    remove(ctx, test, days) {
      return jobRecordQueue(ctx)(async () => {
        const j = await readJson(ctx, 'job-records.json');
        if (!j || !j.st) return { removed: 0 };
        const js = require('./job-record-store');
        if (j.bad) {
          if (days !== 0) return { removed: 0 };
          await writeAtomic(ctx, j.full, JSON.stringify({ version: 1, tickets: {} }));
          return { removed: 1 };
        }
        const t = (j.data && j.data.tickets && typeof j.data.tickets === 'object') ? j.data.tickets : {};
        const keep = {};
        let removed = 0;
        for (const k of Object.keys(t)) {
          if (js.validKey(k) !== k) continue;
          if (test(num(t[k] && t[k].updatedAt))) removed++; else keep[k] = t[k];
        }
        if (!removed) return { removed: 0 };
        // The store's own rules decide what is written back.
        const { db } = js.clean({ version: 1, tickets: keep }, ctx.now);
        await writeAtomic(ctx, j.full, JSON.stringify(db));
        return { removed };
      });
    },
  },

  'activity-log': {
    name: ['activity log entry', 'activity log entries'], keepDays: 90, allJobs: true,
    async scan(ctx) {
      const f = await plainFile(ctx, 'logs/activity.log', true);
      if (!f || !f.st) return { items: [], bytes: 0 };
      let text = '';
      try { text = await fsp.readFile(f.full, 'utf8'); } catch { return { items: [], bytes: f.st.size }; }
      const items = [];
      for (const ln of text.split(/\r?\n/)) { const m = /^\[([^\]]+)\]/.exec(ln); const t = m ? Date.parse(m[1]) : NaN; if (Number.isFinite(t)) items.push({ at: t }); }
      return { items, bytes: f.st.size };
    },
    // Read and rewritten synchronously: the app adds log lines synchronously
    // (tmLog), so a line written while this runs cannot be lost.
    async remove(ctx, test) {
      const f = plainFileSync(ctx, 'logs/activity.log');
      if (!f || !f.st) return { removed: 0 };
      const lines = fs.readFileSync(f.full, 'utf8').split(/\r?\n/).filter(Boolean);
      // Lines without a date belong to the dated line above them.
      const out = []; let keeping = false; let removed = 0;
      for (const ln of lines) {
        const m = /^\[([^\]]+)\]/.exec(ln); const t = m ? Date.parse(m[1]) : NaN;
        if (Number.isFinite(t)) { keeping = !test(t); if (!keeping) removed++; }
        if (keeping) out.push(ln);
      }
      if (out.length === lines.length) return { removed: 0 };
      writeAtomicSync(ctx, f.full, out.length ? out.join('\n') + '\n' : '');
      return { removed };
    },
  },

  identity: {
    name: ['board identity card', 'board identity cards'], keepDays: 180, allJobs: true, dueSoon: true,
    async list(ctx) {
      const files = await filesIn(ctx, 'Identity', /\.json$/i);
      const out = [];
      for (const f of files) {
        let at = NaN;
        if (f.st.size <= 4 * 1024 * 1024) { try { at = parseTime(JSON.parse(await fsp.readFile(f.full, 'utf8')).captured); } catch { /* use the file time */ } }
        out.push({ full: f.full, at: Number.isFinite(at) ? at : f.st.mtimeMs, bytes: f.st.size });
      }
      return out;
    },
    async scan(ctx) { const l = await this.list(ctx); return { items: l, bytes: l.reduce((a, b) => a + b.bytes, 0) }; },
    async remove(ctx, test) {
      let removed = 0;
      for (const f of await this.list(ctx)) if (test(f.at) && await unlinkChecked(ctx, f.full)) removed++;
      return { removed };
    },
  },

  jobs: {
    name: ['guided job record', 'guided job records'], keepDays: 30, allJobs: true,
    async scan(ctx) {
      const f = await plainFile(ctx, 'jobs.json', true);
      if (!f || !f.st) return { items: [], bytes: 0 };
      const a = await jobsStoreOf(ctx).ages();
      return { items: a.times.map((at) => ({ at })), bytes: f.st.size };
    },
    // Counted by the store's own rule, the one removeOlder() uses: when this PC's
    // clock looks wrong nothing can be aged, so the count is 0 and says why.
    async count(ctx, test, days) {
      const f = await plainFile(ctx, 'jobs.json', true);
      if (!f || !f.st) return { count: 0 };
      const store = jobsStoreOf(ctx);
      if (typeof store.countOlder !== 'function') return { count: (await this.scan(ctx)).items.filter((i) => test(i.at)).length };
      const r = await store.countOlder(days * DAY);
      if (!r || r.ok === false) throw new Error('jobs');
      return r.clock === false ? { count: 0, clockWrong: true } : { count: Math.max(0, Number(r.count) || 0) };
    },
    async remove(ctx, test, days) {
      const f = await plainFile(ctx, 'jobs.json', true);
      if (!f || !f.st) return { removed: 0 };
      const r = await jobsStoreOf(ctx).removeOlder(days * DAY);
      if (!r || r.ok === false) throw new Error('jobs');
      return { removed: r.removed };
    },
  },

  'settings-copies': {
    name: ['old copy of the settings file', 'old copies of the settings file'], keepDays: 14, allJobs: false,
    async list(ctx) { return (await filesIn(ctx, '', SETTINGS_COPY_RE)).map((f) => ({ full: f.full, at: stampOf(f.name, f.st), bytes: f.st.size })); },
    async scan(ctx) { const l = await this.list(ctx); return { items: l, bytes: l.reduce((a, b) => a + b.bytes, 0) }; },
    async remove(ctx, test) { let removed = 0; for (const f of await this.list(ctx)) if (test(f.at) && await unlinkChecked(ctx, f.full)) removed++; return { removed }; },
  },

  'data-copies': {
    name: ['copy of a damaged data file', 'copies of damaged data files'], keepDays: 30, allJobs: true,
    async list(ctx) { return (await filesIn(ctx, '', DATA_COPY_RE)).concat(await filesIn(ctx, '', SCAM_COPY_RE)).map((f) => ({ full: f.full, at: stampOf(f.name, f.st), bytes: f.st.size })); },
    async scan(ctx) { const l = await this.list(ctx); return { items: l, bytes: l.reduce((a, b) => a + b.bytes, 0) }; },
    async remove(ctx, test) { let removed = 0; for (const f of await this.list(ctx)) if (test(f.at) && await unlinkChecked(ctx, f.full)) removed++; return { removed }; },
  },

  bitlocker: {
    name: ['saved BitLocker recovery key file', 'saved BitLocker recovery key files'], keepDays: null, allJobs: true,
    async list(ctx) { return (await filesIn(ctx, '', BITLOCKER_RE)).map((f) => ({ full: f.full, at: f.st.mtimeMs, bytes: f.st.size })); },
    async scan(ctx) { const l = await this.list(ctx); return { items: l, bytes: l.reduce((a, b) => a + b.bytes, 0) }; },
    async remove(ctx, test) { let removed = 0; for (const f of await this.list(ctx)) if (test(f.at) && await unlinkChecked(ctx, f.full)) removed++; return { removed }; },
  },

  // The only record of which customer backups are on the NAS and when each
  // should be deleted. Never aged out automatically and not part of
  // "everything about jobs and customers". The register writes synchronously,
  // so it is changed synchronously here too (nothing can run in between).
  'backup-register': {
    name: ['entry in the register of NAS backups', 'entries in the register of NAS backups'], keepDays: null, allJobs: false,
    takenAt: (e) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((e && e.takenAt) || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN; },
    async scan(ctx) {
      const j = readJsonSync(ctx, 'backup-register.json');
      if (!j || !j.st) return { items: [], bytes: 0 };
      if (j.bad || !Array.isArray(j.data)) return { items: [{ at: NaN }], bytes: j.st.size, bad: true };
      return { items: j.data.filter((e) => e && typeof e === 'object').map((e) => ({ at: this.takenAt(e) })), bytes: j.st.size };
    },
    async remove(ctx, test, days) {
      const j = readJsonSync(ctx, 'backup-register.json');
      if (!j || !j.st) return { removed: 0 };
      if (j.bad || !Array.isArray(j.data)) {
        if (days !== 0) return { removed: 0 };
        writeAtomicSync(ctx, j.full, '[]');
        return { removed: 1 };
      }
      const list = j.data.filter((e) => e && typeof e === 'object');
      const keep = list.filter((e) => !test(this.takenAt(e)));
      if (keep.length === list.length) return { removed: 0 };
      writeAtomicSync(ctx, j.full, JSON.stringify(keep, null, 1));
      return { removed: list.length - keep.length };
    },
  },

  // The technician's own notes about the app, with voice memos.
  feedback: {
    name: ['feedback note', 'feedback notes'], keepDays: null, allJobs: false,
    async memos(ctx) { return (await filesIn(ctx, 'feedback-audio', /\.webm$/i)).map((f) => { const m = /^memo-(\d{10,16})\.webm$/i.exec(f.name); return { full: f.full, at: m ? Number(m[1]) : f.st.mtimeMs, bytes: f.st.size }; }); },
    async scan(ctx) {
      const j = readJsonSync(ctx, 'feedback.json');
      const memos = await this.memos(ctx);
      const mBytes = memos.reduce((a, b) => a + b.bytes, 0);
      if (!j || !j.st) return { items: memos.map((m) => ({ at: m.at })), bytes: mBytes };
      if (j.bad) return { items: [{ at: NaN }], bytes: j.st.size + mBytes, bad: true };
      const items = (Array.isArray(j.data && j.data.items) ? j.data.items : []).filter((x) => x && typeof x === 'object');
      const linked = new Set(items.map(memoName).filter(Boolean));
      const loose = memos.filter((m) => !linked.has(path.basename(m.full).toLowerCase()));
      return { items: items.map((x) => ({ at: parseTime(x.created) })).concat(loose.map((m) => ({ at: m.at }))), bytes: j.st.size + mBytes };
    },
    remove(ctx, test, days) { return feedbackQueue(ctx)(() => this.removeNow(ctx, test, days)); },
    async removeNow(ctx, test, days) {
      let removed = 0;
      const j = readJsonSync(ctx, 'feedback.json');
      const memos = await this.memos(ctx);
      let protect = new Set(); let drop = new Set();
      if (j && j.st) {
        if (j.bad) {
          if (days !== 0) return { removed: 0 }; // unreadable: leave it, and every memo, where it is
          writeAtomicSync(ctx, j.full, JSON.stringify({ items: [] }, null, 2));
          removed++;
        } else {
          const items = (Array.isArray(j.data && j.data.items) ? j.data.items : []).filter((x) => x && typeof x === 'object');
          const keep = items.filter((x) => !test(parseTime(x.created)));
          protect = new Set(keep.map(memoName).filter(Boolean));
          drop = new Set(items.filter((x) => !keep.includes(x)).map(memoName).filter(Boolean));
          if (keep.length !== items.length) {
            writeAtomicSync(ctx, j.full, JSON.stringify(Object.assign({}, j.data, { items: keep }), null, 2));
            removed += items.length - keep.length;
          }
        }
      }
      // A memo goes with its note; a memo with no note goes by its own age.
      for (const m of memos) {
        const n = path.basename(m.full).toLowerCase();
        if (protect.has(n)) continue;
        if (drop.has(n)) { await unlinkChecked(ctx, m.full); continue; }
        if (test(m.at) && await unlinkChecked(ctx, m.full)) removed++;
      }
      return { removed };
    },
  },

  'parts-history': {
    name: ['parts search record', 'parts search records'], keepDays: null, allJobs: false,
    async scan(ctx) {
      const j = await readJson(ctx, 'parts-history.json');
      if (!j || !j.st) return { items: [], bytes: 0 };
      if (j.bad || !j.data || typeof j.data !== 'object' || Array.isArray(j.data)) return { items: [{ at: NaN }], bytes: j.st.size, bad: true };
      return { items: Object.values(j.data).filter((r) => r && typeof r === 'object').map((r) => ({ at: parseTime(r.last) })), bytes: j.st.size };
    },
    remove(ctx, test, days) {
      return queue(ctx, 'historySerial')(async () => {
        const j = await readJson(ctx, 'parts-history.json');
        if (!j || !j.st) return { removed: 0 };
        if (j.bad || !j.data || typeof j.data !== 'object' || Array.isArray(j.data)) {
          if (days !== 0) return { removed: 0 };
          await writeAtomic(ctx, j.full, '{}');
          return { removed: 1 };
        }
        const out = {}; let removed = 0;
        for (const k of Object.keys(j.data)) {
          const r = j.data[k];
          if (!r || typeof r !== 'object') continue;
          if (test(parseTime(r.last))) removed++; else out[k] = r;
        }
        if (!removed) return { removed: 0 };
        await writeAtomic(ctx, j.full, JSON.stringify(out));
        return { removed };
      });
    },
  },

  // Reference recordings the technician made on purpose: never aged out.
  signatures: {
    name: ['power signature', 'power signatures'], keepDays: null, allJobs: false,
    async list(ctx) {
      const out = [];
      for (const f of await filesIn(ctx, 'power-signatures', /\.json$/i)) {
        let at = NaN;
        if (f.st.size <= 8 * 1024 * 1024) { try { at = parseTime(JSON.parse(await fsp.readFile(f.full, 'utf8')).created); } catch { /* use the file time */ } }
        out.push({ full: f.full, at: Number.isFinite(at) ? at : f.st.mtimeMs, bytes: f.st.size });
      }
      return out;
    },
    async scan(ctx) { const l = await this.list(ctx); return { items: l, bytes: l.reduce((a, b) => a + b.bytes, 0) }; },
    async remove(ctx, test) { let removed = 0; for (const f of await this.list(ctx)) if (test(f.at) && await unlinkChecked(ctx, f.full)) removed++; return { removed }; },
  },

  // Only the folders the BIOS tab unpacks into (Firmware\extracted_*). The
  // firmware library itself is never touched.
  'firmware-extracted': {
    name: ['unpacked BIOS package', 'unpacked BIOS packages'], keepDays: null, allJobs: false,
    async list(ctx) {
      const dir = await realDir(ctx, 'Firmware');
      if (!dir) return [];
      let names = [];
      try { names = await fsp.readdir(dir); } catch { return []; }
      const out = [];
      for (const n of names) {
        if (!/^extracted_/i.test(n)) continue;
        const full = path.join(dir, n);
        if (!allowedRel(relOf(ctx, full))) continue;
        const st = await lst(full);
        if (!st) continue;
        if (st.isSymbolicLink()) { ctx.skipped++; continue; }
        if (!st.isDirectory()) continue;
        const m = /_(\d{12,14})$/.exec(n);
        out.push({ full, at: m ? Number(m[1]) : st.mtimeMs });
      }
      return out;
    },
    async scan(ctx) {
      const l = await this.list(ctx);
      const budget = { n: MAX_WALK };
      let bytes = 0;
      for (const f of l) bytes += await treeBytes(ctx, f.full, budget);
      return { items: l, bytes };
    },
    async remove(ctx, test) {
      let removed = 0;
      const budget = { n: MAX_WALK * 5 };
      for (const f of await this.list(ctx)) if (test(f.at) && await rmTreeChecked(ctx, f.full, budget)) removed++;
      return { removed };
    },
  },
};

// Ask Claude: saved questions (scrubbed text, but a customer's PC all the same).
// Changed through the one queue in ask/saved.js, and dated by its rule: a date
// a wrong clock gave counts as now. A damaged file goes by its own time.
const askAt = (ctx, at) => require('./ask/saved').datedAt(num(at), ctx.now);
STORES['ask-questions'] = {
  name: ['saved question for Claude', 'saved questions for Claude'], keepDays: 30, allJobs: true,
  async scan(ctx) {
    const j = await readJson(ctx, 'claude-questions.json');
    if (!j || !j.st) return { items: [], bytes: 0 };
    if (j.bad || !j.data || !Array.isArray(j.data.items)) return { items: [{ at: askAt(ctx, j.st.mtimeMs) }], bytes: j.st.size, bad: true };
    return { items: j.data.items.map((x) => ({ at: askAt(ctx, x && x.savedAt) })), bytes: j.st.size };
  },
  remove(ctx, test, days) {
    return require('./ask/saved').serial(async () => {
      // Cut-off writes hold the same text. main.js sweeps them at start-up; here
      // they go when everything does. No write is under way inside this queue.
      if (days === 0) for (const f of await filesIn(ctx, '', new RegExp('^claude-questions\\.json' + TMP + '$', 'i'))) await unlinkChecked(ctx, f.full);
      const j = await readJson(ctx, 'claude-questions.json');
      if (!j || !j.st) return { removed: 0 };
      if (j.bad || !j.data || !Array.isArray(j.data.items)) {
        const at = askAt(ctx, j.st.mtimeMs);
        if (!test(at)) {
          if (at !== j.st.mtimeMs) await fsp.utimes(j.full, new Date(at), new Date(at)).catch(() => { /* tried again next time */ });
          return { removed: 0 };
        }
        await writeAtomic(ctx, j.full, JSON.stringify({ version: 1, items: [] }));
        return { removed: 1 };
      }
      let wrong = false;
      const keep = [];
      for (const x of j.data.items) {
        const at = askAt(ctx, x && x.savedAt);
        if (test(at)) continue;
        if (x && typeof x === 'object' && Number.isFinite(at) && x.savedAt !== at) { x.savedAt = at; wrong = true; }
        keep.push(x);
      }
      if (keep.length === j.data.items.length && !wrong) return { removed: 0 };
      await writeAtomic(ctx, j.full, JSON.stringify({ version: 1, items: keep }));
      return { removed: j.data.items.length - keep.length };
    });
  },
};

// Scam recovery: the case records and notes (no names, no tickets; 23 to 24 months).
Object.assign(STORES, require('./scam/library/cases').STICK_STORES);

// Scam recovery job folders (scam\<job id>), through the job store main hands
// over (hooks.scamStore: readJobs, removeJob), which removes a folder without
// following links. Only a CLOSED job is ever removed here, or, when everything
// is being deleted, one that cannot be read (a damaged job keeps Syncro posting
// shut on every PC, so this is the way out). An open or clean job is never
// removed: it is the record of a scam job still in progress. Closed jobs are
// also removed by the job store itself 90 days after closing.
function scamJobsOf(ctx) {
  const st = ctx.hooks && ctx.hooks.scamStore;
  if (!st || typeof st.readJobs !== 'function' || typeof st.removeJob !== 'function') return null;
  return st;
}
async function scamJobList(ctx) {
  const st = scamJobsOf(ctx);
  if (!st) return [];
  const r = await st.readJobs();
  if (!r || r.ok !== true || !r.data || !Array.isArray(r.data.jobs)) throw new Error('unreadable');
  return r.data.jobs.map((x) => {
    const j = x && x.job;
    const when = j ? Date.parse(j.state === 'closed' ? (j.closedUtc || j.updatedUtc) : j.createdUtc) : NaN;
    return { jobId: x && x.jobId, damaged: !j, closed: !!j && j.state === 'closed', at: Number.isFinite(when) ? when : NaN };
  });
}
const scamRemovable = (j, test, days) => (j.closed && test(j.at)) || (j.damaged && days === 0);
STORES['scam-jobs'] = {
  name: ['scam recovery job folder', 'scam recovery job folders'], keepDays: null, allJobs: true,
  async scan(ctx) { const l = await scamJobList(ctx); return { items: l.map((j) => ({ at: j.at })), bytes: 0 }; },
  async count(ctx, test, days) { return { count: (await scamJobList(ctx)).filter((j) => scamRemovable(j, test, days)).length }; },
  async remove(ctx, test, days) {
    const st = scamJobsOf(ctx);
    let removed = 0;
    for (const j of await scamJobList(ctx)) {
      if (!scamRemovable(j, test, days)) continue;
      const r = await st.removeJob(j.jobId, { allowDamaged: j.damaged });
      if (r && r.ok === true) removed++;
    }
    return { removed };
  },
};

// The order the page lists them in.
const STORE_IDS = ['pcb-saved', 'checklists', 'job-records', 'activity-log', 'identity', 'jobs', 'settings-copies',
  'pcb-history', 'bitlocker', 'data-copies', 'backup-register', 'feedback', 'parts-history', 'signatures', 'firmware-extracted',
  'scam-jobs', 'scam-cases', 'scam-suggestions', 'ask-questions'];
// "Delete everything about jobs and customers". Not included, on purpose:
// the old settings copies (they are the saved keys and settings), the NAS
// backup register (the only record of what to delete from the NAS, and
// when), the technician's feedback notes, parts search history (part numbers
// and models only), power signatures and unpacked BIOS packages (reference
// material). Settings, keys, tools and the licence are not stores at all.
const ALL_JOBS = STORE_IDS.filter((id) => STORES[id].allJobs);
const KEEP_DAYS = Object.fromEntries(STORE_IDS.map((id) => [id, STORES[id].keepDays]));

function validDays(v) { return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3650 ? v : null; }
function storeName(id, n) { const s = STORES[id]; return s ? s.name[n === 1 ? 0 : 1] : ''; }

async function context(dataDir, hooks, now) {
  if (typeof dataDir !== 'string' || !dataDir || !path.isAbsolute(dataDir)) throw new Error('No data folder.');
  let root;
  try { root = await fsp.realpath(path.resolve(dataDir)); } catch { throw new Error('The data folder could not be found.'); }
  const st = await lst(root);
  if (!st || !st.isDirectory()) throw new Error('The data folder could not be found.');
  return { root, hooks: (hooks && typeof hooks === 'object') ? hooks : {}, now: Number.isFinite(now) ? now : Date.now(), skipped: 0 };
}
const testFor = (ctx, days) => (days === 0 ? () => true : (at) => Number.isFinite(at) && at < ctx.now - days * DAY);

// { id, count, oldest, newest, bytes, keepDays, dueSoon } for one store.
// Times are milliseconds (null when there is nothing with a date).
async function summaryOf(ctx, id) {
  const s = STORES[id];
  const r = await s.scan(ctx);
  const times = r.items.map((i) => i.at).filter(Number.isFinite);
  const out = {
    id, count: r.items.length,
    oldest: times.length ? Math.min(...times) : null,
    newest: times.length ? Math.max(...times) : null,
    bytes: Math.max(0, Math.round(r.bytes || 0)),
    keepDays: s.keepDays,
    dueSoon: 0,
  };
  if (s.dueSoon && s.keepDays) out.dueSoon = times.filter((t) => t < ctx.now - (s.keepDays - DUE_SOON_DAYS) * DAY).length;
  return out;
}

async function summary(dataDir, id, hooks, now) {
  if (!Object.prototype.hasOwnProperty.call(STORES, id)) throw new Error('Unknown store.');
  return summaryOf(await context(dataDir, hooks, now), id);
}
// Every store. A store that cannot be read is marked unreadable (never shown
// as empty, which would claim the stick holds nothing there), and the number
// of such stores (and of links skipped) comes back for the log.
async function summaryAll(dataDir, hooks, now) {
  const ctx = await context(dataDir, hooks, now);
  const items = []; let failed = 0;
  for (const id of STORE_IDS) {
    try { items.push(await summaryOf(ctx, id)); }
    catch { failed++; items.push({ id, count: 0, oldest: null, newest: null, bytes: 0, keepDays: STORES[id].keepDays, dueSoon: 0, unreadable: true }); }
  }
  return { items, failed, skipped: ctx.skipped };
}
// How many entries a delete would remove, by the same rule the delete uses.
// { count, clockWrong }: clockWrong when this PC's clock looks wrong, so a store
// that refuses to age anything then (guided jobs) would remove none.
async function countToRemoveDetail(dataDir, id, olderThanDays, hooks, now) {
  const days = validDays(olderThanDays);
  if (!Object.prototype.hasOwnProperty.call(STORES, id) || days === null) throw new Error('Refused.');
  const ctx = await context(dataDir, hooks, now);
  const test = testFor(ctx, days);
  const s = STORES[id];
  if (typeof s.count === 'function') {
    const r = await s.count(ctx, test, days);
    return { count: Math.max(0, Number(r && r.count) || 0), clockWrong: !!(r && r.clockWrong) };
  }
  return { count: (await s.scan(ctx)).items.filter((i) => test(i.at)).length, clockWrong: false };
}
async function countToRemove(dataDir, id, olderThanDays, hooks, now) {
  return (await countToRemoveDetail(dataDir, id, olderThanDays, hooks, now)).count;
}
async function remove(dataDir, id, olderThanDays, hooks, now) {
  const days = validDays(olderThanDays);
  if (!Object.prototype.hasOwnProperty.call(STORES, id) || days === null) throw new Error('Refused.');
  const ctx = await context(dataDir, hooks, now);
  const r = await STORES[id].remove(ctx, testFor(ctx, days), days);
  return { removed: Math.max(0, Number(r && r.removed) || 0), skipped: ctx.skipped };
}

// Start-up clean-up: each store with a keep period loses what is older.
// Never throws. Returns { removed, failed } (counts only).
async function prune(dataDir, hooks, now) {
  const out = { removed: 0, failed: 0, byStore: {} };
  try {
    const t = Number.isFinite(now) ? now : Date.now();
    if (!(t >= CLOCK_FLOOR)) return out; // this PC's clock cannot be trusted to age anything
    for (const id of STORE_IDS) {
      const keep = STORES[id].keepDays;
      if (!keep) continue;
      try {
        const r = await remove(dataDir, id, keep, hooks, t);
        if (r.removed) { out.removed += r.removed; out.byStore[id] = r.removed; }
      } catch { out.failed++; }
    }
  } catch { out.failed++; }
  return out;
}

module.exports = { STORE_IDS, ALL_JOBS, KEEP_DAYS, DUE_SOON_DAYS, validDays, storeName, summary, summaryAll, countToRemove, countToRemoveDetail, remove, prune, allowedRel };
