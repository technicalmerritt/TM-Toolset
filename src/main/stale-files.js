'use strict';

// Tidy-up for the leftovers a data file can leave beside it on the USB stick:
//   <file>.tmp-*            a write that was cut off (app closed, stick pulled)
//   <file>.<pid>.<x>.<y>.tmp   the same, in the form main.js uses for tools.json
//   <file>.corrupt-<time>*  the copy kept when the file could not be read
//   <file>.corrupt          the same for tools.json; main.js ages it out itself,
//                           so it is only touched here when everything goes
// These hold the same data as the file itself (customer names in saved builds,
// obfuscated tokens in tools.json), and deleting something in the app does not
// reach them. So: cut-off writes are removed once they are an hour old, only
// the newest recovery copy is kept, and that one is removed after 30 days.
// Best effort: nothing here throws, and the data file itself is never touched.

const fsp = require('fs/promises');
const path = require('path');

const TMP_MAX_AGE_MS = 60 * 60 * 1000;
const TMP_RE = /^\.tmp-|^\.[A-Za-z0-9.]{1,60}\.tmp$/;
const CORRUPT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

async function ageRef(full, name, base) {
  // Recovery copies carry their time in the name; fall back to the file time.
  const m = name.slice(base.length).match(/^\.corrupt-(\d{10,16})/);
  if (m) return Number(m[1]);
  try { return (await fsp.stat(full)).mtimeMs; } catch { return NaN; }
}

// opts: { now, all } - all: true also removes the newest recovery copy and
// every cut-off write (used when the user deletes everything on purpose).
// Returns { removed, kept, failed } (failed: could not be removed).
async function sweep(file, opts) {
  const now = (opts && Number.isFinite(opts.now)) ? opts.now : Date.now();
  const all = !!(opts && opts.all);
  const dir = path.dirname(file); const base = path.basename(file);
  const out = { removed: 0, kept: 0, failed: 0 };
  let names;
  try { names = await fsp.readdir(dir); } catch { out.failed++; return out; }
  const rm = async (name) => { try { await fsp.rm(path.join(dir, name), { force: true }); out.removed++; } catch { out.failed++; /* in use or read-only: leave it */ } };
  const corrupt = [];
  for (const name of names) {
    if (!name.startsWith(base + '.') || name === base) continue;
    const rest = name.slice(base.length);
    const full = path.join(dir, name);
    if (TMP_RE.test(rest)) {
      let at = NaN; try { at = (await fsp.stat(full)).mtimeMs; } catch { /* gone */ }
      if (all || (Number.isFinite(at) && now - at > TMP_MAX_AGE_MS)) await rm(name);
    } else if (rest === '.corrupt') {
      if (all) await rm(name);
    } else if (rest.startsWith('.corrupt-')) {
      corrupt.push({ name, at: await ageRef(full, name, base) });
    }
  }
  corrupt.sort((a, b) => (b.at || 0) - (a.at || 0)); // newest first
  for (let i = 0; i < corrupt.length; i++) {
    const c = corrupt[i];
    const old = !Number.isFinite(c.at) || now - c.at > CORRUPT_KEEP_MS;
    if (all || i > 0 || old) await rm(c.name); else out.kept++;
  }
  return out;
}

module.exports = { sweep, TMP_MAX_AGE_MS, CORRUPT_KEEP_MS };
