'use strict';
// TM Rescue: the builds kept in the installer library. SHARED between the
// Rescue builder (which records them) and Menu sticks (which only reads them,
// through listForSticks and resolve). This is the one place the record format
// is defined.
//
//   <library>\Rescue\TM-Rescue-<yyyy-mm>[b..]-<2023|2011>.iso   the ISOs
//   <library>\bootdrive.json, key "rescue"                     what is known about each:
//
//   "rescue": { "<file>.iso": {
//       "variant": "2023" | "2011",     which Secure Boot certificate its boot files use
//       "size": bytes, "sha256": hex,   as hashed when the builder copied it in
//       "made": ISO date,               when the builder finished
//       "windowsBuild": "26300.9457", "windowsVersion": "26H2",   the source ISO
//       "phoenixpe": "2026.10.25",
//       "tested": "none" | "vm" | "bench",
//       "testedAt": ISO date (optional)
//   } }
//
// Rules:
//   - Nothing here deletes an ISO by itself. removable() says which builds MAY be
//     offered for removal (never the newest bench-passed one); main asks first.
//   - Only ISOs with a record whose size still matches are listed: an ISO whose
//     certificate is not known must never be copied to a stick. Menu sticks also
//     need the record's checksum, and checkIso() hashes the ISO against it before
//     a stick is erased or anything is copied (Menu sticks and the Make screen).
//   - The renderer only ever sends a build name ("TM Rescue 2026-12") or a file
//     name back; main checks it against listBuilds(). resolve() turns a file name
//     into a path only for a usable build (a plain file, never a link).
//
// The record functions are pure (they change the manifest object they are given);
// main reads and writes bootdrive.json around them, one change at a time.

const fsp = require('node:fs/promises');
const path = require('node:path');

const RESCUE_DIR = 'Rescue';
const VARIANTS = Object.freeze(['2023', '2011']);
const TESTED = Object.freeze(['none', 'vm', 'bench']);
// TM-Rescue-2026-12-2023.iso, TM-Rescue-2026-12b-2011.iso (a second build that month)
const FILE_RE = /^TM-Rescue-(\d{4})-(\d{2})([b-z]?)-(2023|2011)\.iso$/;
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._() -]{0,120}\.iso$/i;

const rescueDir = (libraryDir) => path.join(libraryDir, RESCUE_DIR);
const okDate = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const short = (v, max) => (typeof v === 'string' ? v.replace(/[^\x20-\x7E]/g, '').trim().slice(0, max) : '');

// "TM-Rescue-2026-12b-2023.iso" -> { month: '2026-12b', variant: '2023', name: 'TM Rescue 2026-12b' }
function parseFile(file) {
  const m = FILE_RE.exec(String(file || ''));
  if (!m) return null;
  const month = m[1] + '-' + m[2] + m[3];
  return { month, variant: m[4], name: 'TM Rescue ' + month };
}

function records(manifest) {
  const r = manifest && manifest.rescue;
  return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
}

// Every recorded TM Rescue ISO that is in the Rescue folder as a plain file of the
// recorded size, newest first:
//   [{ file, variant, size, made, windowsBuild, windowsVersion, phoenixpe, sha256, tested, testedAt, name }]
async function listBuilds(libraryDir, manifest, opts) {
  const fs = (opts && opts.fs) || fsp;
  const dir = rescueDir(libraryDir);
  try { const st = await fs.lstat(dir); if (!st.isDirectory() || st.isSymbolicLink()) return []; } catch { return []; }
  let names = [];
  try { names = (await fs.readdir(dir)).filter((n) => FILE_RE.test(n)); } catch { return []; }
  const recs = records(manifest);
  const out = [];
  for (const file of names) {
    const r = recs[file];
    if (!r || typeof r !== 'object') continue;
    const p = parseFile(file);
    if (!p || r.variant !== p.variant) continue;
    let st;
    try { st = await fs.lstat(path.join(dir, file)); } catch { continue; }
    if (!st.isFile() || st.isSymbolicLink() || st.size !== r.size) continue;
    out.push({
      file, variant: p.variant, size: st.size, name: p.name, month: p.month,
      made: okDate(r.made) ? r.made : null,
      windowsBuild: short(r.windowsBuild, 20), windowsVersion: short(r.windowsVersion, 10),
      phoenixpe: short(r.phoenixpe, 20),
      sha256: typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/.test(r.sha256) ? r.sha256 : null,
      tested: TESTED.includes(r.tested) ? r.tested : 'none',
      testedAt: okDate(r.testedAt) ? r.testedAt : null,
    });
  }
  out.sort((a, b) => (Date.parse(b.made || 0) || 0) - (Date.parse(a.made || 0) || 0) || (a.file < b.file ? 1 : -1));
  return out;
}

// The file name for a new build: TM-Rescue-<yyyy-mm>-<variant>.iso, or with b, c ...
// after the month when a build of that month is already in the folder (either
// variant), so a second build in a month never replaces the first.
function isoName(date, variant, existing) {
  if (!VARIANTS.includes(String(variant))) throw new Error('bad variant');
  const d = date instanceof Date ? date : new Date(date);
  const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  const taken = new Set((existing || []).map((n) => String(n).toLowerCase()));
  const months = new Set([...taken].map((n) => { const p = parseFile(n.replace(/^tm-rescue/, 'TM-Rescue')); return p ? p.month : null; }).filter(Boolean));
  for (const suffix of ['', ...'bcdefghijklmnopqrstuvwxyz']) {
    const month = ym + suffix;
    if (!months.has(month)) return 'TM-Rescue-' + month + '-' + variant + '.iso';
  }
  throw new Error('too many builds this month');
}

// Like isoName, but for both variants of ONE build: the same month suffix for both.
function isoNames(date, variants, existing) {
  const first = isoName(date, variants[0], existing);
  const month = parseFile(first).month;
  return variants.map((v) => 'TM-Rescue-' + month + '-' + v + '.iso');
}

// Record one ISO the builder has just copied into the Rescue folder.
function recordBuild(manifest, rec) {
  const p = parseFile(rec && rec.file);
  if (!p || p.variant !== rec.variant) throw new Error('bad build record');
  if (!Number.isSafeInteger(rec.size) || rec.size <= 0) throw new Error('bad build size');
  if (typeof rec.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(rec.sha256)) throw new Error('bad build checksum');
  if (!manifest.rescue || typeof manifest.rescue !== 'object' || Array.isArray(manifest.rescue)) manifest.rescue = {};
  manifest.rescue[rec.file] = {
    variant: rec.variant, size: rec.size, sha256: rec.sha256,
    made: okDate(rec.made) ? new Date(rec.made).toISOString() : new Date().toISOString(),
    windowsBuild: short(rec.windowsBuild, 20), windowsVersion: short(rec.windowsVersion, 10),
    phoenixpe: short(rec.phoenixpe, 20), tested: 'none',
  };
  return manifest.rescue[rec.file];
}

// Mark every ISO of one build ("TM Rescue 2026-12") as passed on a real PC.
// Returns the number of records changed (0 when the build is not known).
function markPassed(manifest, name, when) {
  const recs = records(manifest);
  let n = 0;
  for (const [file, r] of Object.entries(recs)) {
    const p = parseFile(file);
    if (!p || p.name !== name || !r || typeof r !== 'object') continue;
    r.tested = 'bench';
    r.testedAt = okDate(when) ? when : new Date().toISOString();
    n++;
  }
  return n;
}

// Builds as the table shows them: one row per build, its ISOs inside, newest first.
// tested: the weakest of its ISOs ('none' < 'vm' < 'bench').
function groupBuilds(list) {
  const by = new Map();
  for (const b of list || []) {
    if (!by.has(b.name)) by.set(b.name, { name: b.name, month: b.month, made: b.made, windowsBuild: b.windowsBuild, windowsVersion: b.windowsVersion, phoenixpe: b.phoenixpe, isos: [] });
    const g = by.get(b.name);
    g.isos.push(b);
    if ((Date.parse(b.made || 0) || 0) > (Date.parse(g.made || 0) || 0)) g.made = b.made;
  }
  const rank = (t) => TESTED.indexOf(t);
  const out = [...by.values()].map((g) => Object.assign(g, {
    tested: g.isos.reduce((t, b) => (rank(b.tested) < rank(t) ? b.tested : t), 'bench'),
    variants: VARIANTS.filter((v) => g.isos.some((b) => b.variant === v)),
  }));
  out.sort((a, b) => (Date.parse(b.made || 0) || 0) - (Date.parse(a.made || 0) || 0) || (a.month < b.month ? 1 : -1));
  return out;
}

// The newest build that passed on a real PC, or null.
function newestPassed(groups) {
  return (groups || []).find((g) => g.tested === 'bench') || null;
}

// Which builds may be offered for removal: none while there are three or fewer;
// otherwise every build except the newest bench-passed one. Never removes anything.
function removable(groups) {
  const g = groups || [];
  if (g.length <= 3) return [];
  const keep = newestPassed(g);
  return g.filter((x) => x !== keep).map((x) => x.name);
}

// The ISO that goes on Ventoy sticks: the 2023 one when there is one (Ventoy's
// own boot loader starts it), from the newest bench-passed build, else the newest.
// Only builds whose record has a checksum: checkIso() refuses any other, so one
// without is never offered on the Make screen (Menu sticks lists it as unusable).
function pickForSticks(list) {
  const all = (list || []).filter((b) => b && typeof b.sha256 === 'string' && /^[0-9a-f]{64}$/.test(b.sha256));
  const pool = all.some((b) => b.variant === '2023') ? all.filter((b) => b.variant === '2023') : all;
  return pool.find((b) => b.tested === 'bench') || pool[0] || null;
}

// ---------- Menu sticks (reads only) ----------

// Every ISO in the Rescue folder as Menu sticks lists it, newest build first.
// Only the builds listBuilds() accepts are usable; anything else is shown with
// the reason it can't be used, because the wrong certificate would make a
// stick that won't start:
//   [{ file, sizeBytes, variant, name, built, tested, windows, phoenix, usable, why }]
async function listForSticks(libraryDir, manifest, opts) {
  const fs = (opts && opts.fs) || fsp;
  const dir = rescueDir(libraryDir);
  try { const st = await fs.lstat(dir); if (!st.isDirectory() || st.isSymbolicLink()) return []; } catch { return []; }
  let names = [];
  try { names = (await fs.readdir(dir)).filter((n) => SAFE_FILE.test(n)); } catch { return []; }
  const good = new Map((await listBuilds(libraryDir, manifest, opts)).map((b) => [b.file, b]));
  const recs = records(manifest);
  const out = [];
  for (const file of names) {
    let st;
    try { st = await fs.lstat(path.join(dir, file)); } catch { continue; }
    if (!st.isFile() || st.isSymbolicLink()) continue;
    const b = good.get(file);
    if (b && b.sha256) {
      const win = b.windowsBuild ? 'Windows 11 ' + (b.windowsVersion ? b.windowsVersion + ' ' : '') + '(' + b.windowsBuild + ')' : '';
      out.push({ file, sizeBytes: st.size, variant: b.variant, name: b.name, built: b.made, tested: b.tested, windows: win, phoenix: b.phoenixpe, sha256: b.sha256, usable: true, why: '' });
      continue;
    }
    const r = Object.prototype.hasOwnProperty.call(recs, file) ? recs[file] : null;
    const p = parseFile(file);
    let why;
    if (!r || typeof r !== 'object' || !p) why = "TM Toolset didn't build this ISO, so it doesn't know which certificate it uses.";
    else if (r.variant !== p.variant) why = "Its record doesn't say which certificate it uses. Build it again.";
    else if (b) why = "Its record has no checksum, so TM Toolset can't check it is the ISO that was built. Build it again.";
    else why = 'It has changed since it was built. Build it again.';
    out.push({ file, sizeBytes: st.size, variant: null, name: file.replace(/\.iso$/i, ''), built: null, tested: 'none', windows: '', phoenix: '', sha256: null, usable: false, why });
  }
  out.sort((a, b) => (Date.parse(b.built || 0) || 0) - (Date.parse(a.built || 0) || 0) || (a.file < b.file ? -1 : 1));
  return out;
}

// The full path of a usable build, from a file name the renderer sent back, or
// null. `variant`, when given, must match the record.
async function resolve(libraryDir, manifest, file, variant, opts) {
  if (typeof file !== 'string' || !SAFE_FILE.test(file) || file !== path.basename(file)) return null;
  const hit = (await listForSticks(libraryDir, manifest, opts)).find((b) => b.file === file);
  if (!hit || !hit.usable || (variant && hit.variant !== variant)) return null;
  return { path: path.join(rescueDir(libraryDir), file), build: hit };
}

// ---------- Before a TM Rescue ISO goes on a stick ----------

// Reads the ISO once (streamed, never all in memory), hashes it and compares it with
// the checksum the builder recorded. Menu sticks run this before the stick is erased,
// and the Make screen before Ventoy erases a stick or anything is copied, so a changed
// or damaged ISO never costs a stick. A record with no checksum is refused too.
// rec: { file, size, sha256 } from listBuilds/listForSticks. state.cancelled stops it
// (an Error with code 'ECANCELLED' is thrown). onProgress(done, total) about 4 times a
// second. Returns { ok: true } or { ok: false, code, why } (why: as the technician reads it).
const CHECK_CHUNK = 4 * 1048576;
async function checkIso(filePath, rec, state, onProgress, opts) {
  const fs = (opts && opts.fs) || fsp;
  const name = SAFE_FILE.test(String(rec && rec.file || '')) ? rec.file : 'The TM Rescue ISO';
  const again = ' Build TM Rescue again on the TM Rescue card, then choose the new build. Nothing on the stick was changed.';
  const want = rec && typeof rec.sha256 === 'string' && /^[0-9a-f]{64}$/.test(rec.sha256) ? rec.sha256 : null;
  if (!want) return { ok: false, code: 'ENOHASH', why: name + " has no checksum in its record, so TM Toolset can't check it is the ISO that was built." + again };
  const crypto = require('node:crypto');
  const hash = crypto.createHash('sha256');
  let fh = null; let done = 0; let total = 0; let last = 0;
  try {
    fh = await fs.open(filePath, 'r');
    const st = await fh.stat();
    if (!st.isFile()) return { ok: false, code: 'ECHANGED', why: name + ' is not a plain file any more, so it was not used.' + again };
    total = st.size;
    if (Number.isSafeInteger(rec.size) && rec.size !== total) return { ok: false, code: 'ECHANGED', why: name + ' has changed since it was built (it is a different size), so it was not used.' + again };
    const buf = Buffer.allocUnsafe(CHECK_CHUNK);
    for (;;) {
      if (state && state.cancelled) throw Object.assign(new Error('Cancelled.'), { code: 'ECANCELLED' });
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
      done += bytesRead;
      if (onProgress && Date.now() - last > 250) { last = Date.now(); onProgress(done, total); }
    }
  } catch (e) {
    if (e && e.code === 'ECANCELLED') throw e;
    return { ok: false, code: 'EREAD', why: name + " couldn't be read to check it" + (e && e.code ? ' (' + String(e.code).slice(0, 12) + ')' : '') + '. Check the installer library is still reachable, then try again. Nothing on the stick was changed.' };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
  if (onProgress) onProgress(done, total);
  if (done !== total || hash.digest('hex') !== want) return { ok: false, code: 'ECHANGED', why: name + " has changed since it was built (its checksum doesn't match the one recorded then), so it was not used." + again };
  return { ok: true };
}

module.exports = {
  RESCUE_DIR, VARIANTS, TESTED, FILE_RE, SAFE_FILE,
  rescueDir, parseFile, listBuilds, isoName, isoNames, recordBuild, markPassed,
  groupBuilds, newestPassed, removable, pickForSticks,
  listForSticks, resolve, checkIso,
};
