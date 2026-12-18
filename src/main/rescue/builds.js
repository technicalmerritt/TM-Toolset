'use strict';
// TM Rescue: the builds kept in the installer library. SHARED between the
// Rescue builder (which writes them) and Menu sticks (which only reads them).
// Keep this file small: it is the one place the record format is defined.
//
// Where they live:
//   <library>\Rescue\<name>.iso          the TM Rescue ISOs (one per variant)
//   <library>\Rescue\rescue-builds.json  what TM Toolset recorded about each:
//
//   { "v": 1, "builds": { "<file>.iso": {
//       "variant": "2023" | "2011",      which Secure Boot certificate its boot files use
//       "name":    "TM Rescue 2026-12",  shown to the technician
//       "built":   ISO date,             when the builder finished
//       "size":    bytes,                size of the ISO when it was recorded
//       "sha256":  hex,                  optional
//       "windows": "Windows 11 26H2 (26300.9457)",  optional, the source ISO
//       "phoenix": "2026.10.25",         optional, PhoenixPE version
//       "tested":  "none" | "vm" | "bench"
//   } } }
//
// Rules:
//   - An ISO with no record, a record without a valid variant, or a size that no
//     longer matches the record is listed but never usable: its certificate is
//     not known, and the wrong one would make a stick that won't start.
//   - The renderer only ever sends a file name back; resolve() checks it is a
//     plain .iso of exactly that name in the Rescue folder (never a link).
//   - Nothing here deletes or moves an ISO.

const fsp = require('node:fs/promises');
const path = require('node:path');

const RESCUE_DIR = 'Rescue';
const RECORD = 'rescue-builds.json';
const VARIANTS = Object.freeze(['2023', '2011']);
const TESTED = Object.freeze(['none', 'vm', 'bench']);
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._() -]{0,120}\.iso$/i;
const MAX_RECORD = 256 * 1024;

const rescueDir = (libDir) => path.join(libDir, RESCUE_DIR);
const recordPath = (libDir) => path.join(rescueDir(libDir), RECORD);
const isoDateOk = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const text = (v, max) => (typeof v === 'string' ? v.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

// One record, made only from the allowed fields.
function normalise(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    variant: VARIANTS.includes(String(r.variant)) ? String(r.variant) : null,
    name: text(r.name, 60),
    built: isoDateOk(r.built) ? new Date(r.built).toISOString() : null,
    size: Number.isSafeInteger(r.size) && r.size > 0 ? r.size : null,
    sha256: typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.sha256) ? r.sha256.toLowerCase() : null,
    windows: text(r.windows, 80),
    phoenix: text(r.phoenix, 30),
    tested: TESTED.includes(r.tested) ? r.tested : 'none',
  };
}

async function readRecords(libDir) {
  try {
    const st = await fsp.lstat(recordPath(libDir));
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_RECORD) return {};
    const j = JSON.parse(await fsp.readFile(recordPath(libDir), 'utf8'));
    const b = j && typeof j === 'object' && j.builds && typeof j.builds === 'object' && !Array.isArray(j.builds) ? j.builds : {};
    const out = {};
    for (const [k, v] of Object.entries(b)) if (SAFE_FILE.test(k)) out[k] = normalise(v);
    return out;
  } catch { return {}; }
}

// The Rescue folder itself, or null when it is missing or a link.
async function plainDir(libDir) {
  try {
    const st = await fsp.lstat(rescueDir(libDir));
    return st.isDirectory() && !st.isSymbolicLink() ? rescueDir(libDir) : null;
  } catch { return null; }
}

// Every ISO in the Rescue folder, newest build first:
//   { file, sizeBytes, variant, name, built, tested, windows, phoenix, usable, why }
async function listBuilds(libDir) {
  const dir = await plainDir(libDir);
  if (!dir) return [];
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((n) => SAFE_FILE.test(n)); } catch { return []; }
  const recs = await readRecords(libDir);
  const out = [];
  for (const file of names) {
    let st;
    try { st = await fsp.lstat(path.join(dir, file)); } catch { continue; }
    if (!st.isFile() || st.isSymbolicLink()) continue;
    const r = recs[file] || null;
    let why = '';
    if (!r) why = "TM Toolset didn't build this ISO, so it doesn't know which certificate it uses.";
    else if (!r.variant) why = "Its record doesn't say which certificate it uses. Build it again.";
    else if (r.size && r.size !== st.size) why = 'It has changed since it was built. Build it again.';
    out.push({
      file, sizeBytes: st.size, variant: r ? r.variant : null, name: (r && r.name) || file.replace(/\.iso$/i, ''),
      built: r ? r.built : null, tested: r ? r.tested : 'none', windows: r ? r.windows : '', phoenix: r ? r.phoenix : '',
      usable: !why, why,
    });
  }
  out.sort((a, b) => (Date.parse(b.built || 0) || 0) - (Date.parse(a.built || 0) || 0) || (a.file < b.file ? -1 : 1));
  return out;
}

// The full path of a usable build, from a file name the renderer sent back, or
// null. `variant`, when given, must match the record.
async function resolve(libDir, file, variant) {
  if (typeof file !== 'string' || !SAFE_FILE.test(file) || file !== path.basename(file)) return null;
  const hit = (await listBuilds(libDir)).find((b) => b.file === file);
  if (!hit || !hit.usable || (variant && hit.variant !== variant)) return null;
  return { path: path.join(rescueDir(libDir), file), build: hit };
}

module.exports = { RESCUE_DIR, RECORD, VARIANTS, TESTED, SAFE_FILE, rescueDir, recordPath, normalise, readRecords, listBuilds, resolve };
