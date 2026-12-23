'use strict';
// Where the Claude key may be kept, and how it stays on the stick it was typed on.
//
// The key lives in the `claude` block of tools.json (settings.js). tools.json
// is copied onto boot sticks and TM Rescue menu sticks, so the copy is always
// made through copyText() below: this stick's claude block never goes with it,
// and a claude block the other stick already has is kept. One key per stick
// means a lost stick can be switched off on its own.
//
// Pure apart from what is passed in, so it is tested without Electron.

const path = require('node:path');
const { withoutSignIn } = require('../ms-auth');

const KEY = 'claude';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function withoutClaude(cfg) {
  if (!isObj(cfg)) return cfg;
  const out = JSON.parse(JSON.stringify(cfg));
  delete out[KEY];
  return out;
}

function parse(text, recover) {
  try { return JSON.parse(String(text)); } catch { /* damaged */ }
  try { return typeof recover === 'function' ? recover(String(text)) : null; } catch { return null; }
}

// The tools.json text to put on another stick. mineText: this stick's file;
// theirsText: the file already there, or null. `recover` reads what it can of a
// damaged file. A file that cannot be understood is never copied as it is,
// because it could not be checked for a key.
function copyText(mineText, theirsText, recover) {
  const mine = parse(mineText, recover);
  if (!isObj(mine)) {
    const e = new Error('The saved settings on this PC could not be read, so they were not copied.');
    e.code = 'ESETTINGS';
    throw e;
  }
  const out = withoutClaude(withoutSignIn(mine));
  const theirs = theirsText == null ? null : parse(theirsText, recover);
  if (isObj(theirs) && isObj(theirs[KEY])) out[KEY] = theirs[KEY];
  return JSON.stringify(out, null, 2);
}

// Are two tools.json texts the same settings, apart from what never travels
// (the Microsoft 365 sign-in and the Claude key)?
function sameSettings(aText, bText) {
  let a; let b;
  try { a = JSON.parse(String(aText)); b = JSON.parse(String(bText)); } catch { return false; }
  if (!isObj(a) || !isObj(b)) return false;
  return JSON.stringify(withoutClaude(withoutSignIn(a))) === JSON.stringify(withoutClaude(withoutSignIn(b)));
}

// May the Claude key, or a question about a customer's PC, be saved here?
// '' when it may; otherwise which reason:
//   'single-file'  the portable single-file build, which unpacks to a temporary
//                  folder on the PC being worked on (so its data folder can sit
//                  beside the app and still be on the customer's PC);
//   'fallback'     the data folder is not the one next to the app, because that
//                  folder could not be written to.
function storageProblem({ dataDir, execPath, env }) {
  const e = env || {};
  if (e.PORTABLE_EXECUTABLE_DIR || e.PORTABLE_EXECUTABLE_FILE) return 'single-file';
  if (!dataDir || !execPath) return 'fallback';
  const beside = path.resolve(path.dirname(execPath), 'TM-Toolset-Data');
  const at = path.resolve(dataDir);
  const same = process.platform === 'win32' ? beside.toLowerCase() === at.toLowerCase() : beside === at;
  return same ? '' : 'fallback';
}

// Is the app on this PC's own Windows drive (an installed copy), not a stick?
function onSystemDrive(execPath, env) {
  const m = /^([A-Za-z]):/.exec(String(execPath || ''));
  const s = /^([A-Za-z]):/.exec(String((env && env.SystemDrive) || 'C:'));
  return !!(m && s && m[1].toUpperCase() === s[1].toUpperCase());
}

module.exports = { withoutClaude, copyText, sameSettings, storageProblem, onSystemDrive };
