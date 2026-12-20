'use strict';

// Shared by the adversarial tests. Everything planted here is synthetic: the
// phone numbers are from the ranges Ofcom keeps for drama (07700 900xxx,
// 0808 157 0xxx), the web names are made up, and no real person is named.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', '..', 'src', 'main', 'scam', 'library');
const VECTORS = path.join(__dirname, '..', 'vectors');

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));

/** A fresh, changeable copy of the three shipped files. */
function shipped() {
  return { types: readJson('scam-types.json'), advice: readJson('advice.json'), contacts: readJson('contacts.json') };
}

/** A temp folder that is removed when the test ends. */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-adv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Every string anywhere inside a value. */
function stringsIn(v, out) {
  const list = out || [];
  if (typeof v === 'string') list.push(v);
  else if (Array.isArray(v)) v.forEach((x) => stringsIn(x, list));
  else if (v && typeof v === 'object') Object.keys(v).forEach((k) => stringsIn(v[k], list));
  return list;
}

/** A small seeded random number generator, so a failing case can be found again. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
}

module.exports = { DIR, VECTORS, shipped, tempDir, stringsIn, seeded };
