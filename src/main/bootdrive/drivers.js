'use strict';
// Storage drivers for Windows Setup: the pure core (no Electron, no network, nothing run).
//
// - INF parsing and the "storage drivers only" selection of a maker's release folders
// - driver families and their version lines (the words the Boot drive page shows)
// - path safety, the index file (tm-drivers.json) with its exact file list and tree hash
// - the read-me, the Windows Setup template, and the set of drivers that Ventoy injects
// - the HP SoftPaq tail check, and the signer allowlists
//
// On every drive the drivers live in <root>\TM-Tools\Drivers\Storage (the TM Rescue
// layout). Paths inside the index are relative to that folder and use '/'.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { decodeText } = require('./xml-lite');

// ---------------------------------------------------------------------------
// Names, places and limits

const STORAGE_DIR = 'TM-Tools\\Drivers\\Storage';     // under any drive root or chosen folder
const STORAGE_REL = 'TM-Tools/Drivers/Storage';       // the same, inside the injection zip
const X_STORAGE = 'X:\\' + STORAGE_DIR;                // where Ventoy unpacks the zip in Setup
const INDEX_FILE = 'tm-drivers.json';
const README_FILE = 'READ-ME.txt';
const VENTOYIGNORE = '.ventoyignore';                  // harmless; TM-Tools is outside Ventoy's search root
const PACK_DIRS = { dell: 'Dell-WinPE', hp: 'HP-WinPE' };
const OWN_DIR = 'Own';
const NOT_LISTED = new Set([INDEX_FILE.toLowerCase(), README_FILE.toLowerCase(), VENTOYIGNORE]);

const MB = 1024 * 1024;
const LIMITS = {
  catalogue: 8 * MB,          // a maker's catalogue CAB
  html: 1 * MB,               // HP's WinPE index page
  cva: 256 * 1024,            // an HP .cva file
  dellPack: 200 * MB,
  hpPack: 250 * MB,
  lookupDriver: 64 * MB,
  listedTotal: 400 * MB,      // total unpacked size an archive listing may claim
  entries: 20000,             // entries in one archive
  library: 300 * MB,          // kept storage drivers in all
  own: 200 * MB,              // one own folder or zip
  ownFiles: 5000,
  index: 4 * MB,
  inf: 4 * MB,                // one INF file
  idleMs: 60000,              // a download that sends nothing for this long is stopped
  inject: 60 * MB,            // the automatic-loading set, unpacked
};

const CLASS_SCSI = '{4D36E97B-E325-11CE-BFC1-08002BE10318}';
const CLASS_HDC = '{4D36E96A-E325-11CE-BFC1-08002BE10318}';

// Signer organisations accepted for each maker's files (exact match, never a pattern).
// To be confirmed against the real files on the bench (FOLLOWUPS).
const SIGNERS = {
  dell: ['Dell Technologies Inc.', 'Dell Inc.'],
  hp: ['HP Inc.'],
  lenovo: ['Lenovo'],
  microsoft: ['Microsoft Corporation'],
};
const MS_CAT_CNS = ['Microsoft Windows Hardware Compatibility Publisher', 'Microsoft Windows'];

// Hosts the drivers code may download from (https only, exact names).
const HOSTS = ['downloads.dell.com', 'ftp.hp.com', 'ftp.ext.hp.com', 'hpia.hpcloud.hp.com', 'download.lenovo.com'];

function err(code, msg) {
  const e = new Error(msg);
  e.code = code;
  return e;
}

// ---------------------------------------------------------------------------
// Path safety

const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

// A relative path that is safe to write under any target folder, on any Windows drive.
function safeRel(p) {
  if (typeof p !== 'string' || p.length < 1 || p.length > 200) return false;
  if (!/^[A-Za-z0-9 ._()+&,'#\-[\]/]+$/.test(p)) return false;   // also rules out \ : $ and control chars
  if (p.startsWith('/')) return false;
  for (const seg of p.split('/')) {
    if (!seg || seg === '.' || seg === '..') return false;
    if (seg.endsWith('.') || seg.endsWith(' ')) return false;
    if (DEVICE_NAME.test(seg.split('.')[0].trim())) return false;
  }
  return true;
}

// The joined Windows path must be at most 259 characters (Setup's Load driver and
// Get-AuthenticodeSignature fail on longer ones).
function absOk(base, rel) {
  return path.win32.join(String(base || ''), String(rel || '').split('/').join('\\')).length <= 259;
}

const isHttpsAllowed = (u) => {
  try { const x = new URL(String(u)); return x.protocol === 'https:' && HOSTS.includes(x.hostname) && !x.username && !x.password && !x.port; } catch { return false; }
};

// Every plain file under `dir`, with sizes. Links, junctions and anything that isn't a
// plain file or folder stop the walk (ELINK). Iterative.
async function walkFiles(dir) {
  const out = [];
  const todo = [''];
  while (todo.length) {
    const rel = todo.pop();
    const abs = rel ? path.join(dir, ...rel.split('/')) : dir;
    const entries = await fsp.readdir(abs, { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      const a = path.join(abs, e.name);
      const st = await fsp.lstat(a);
      if (st.isSymbolicLink()) throw err('ELINK', 'There is a link among the driver files: ' + r);
      if (st.isDirectory()) todo.push(r);
      else if (st.isFile()) out.push({ rel: r, abs: a, size: st.size });
      else throw err('ELINK', 'There is an unexpected item among the driver files: ' + r);
    }
  }
  out.sort((x, y) => cmpRel(x.rel, y.rel));
  return out;
}

const cmpRel = (a, b) => { const x = a.toLowerCase(); const y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : (a < b ? -1 : a > b ? 1 : 0); };

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

// Rename with retries: Defender and the indexer briefly hold freshly written folders.
async function renameRetry(from, to, opts) {
  const o = opts || {};
  const rename = o.rename || fsp.rename;
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const waits = [200, 400, 800, 1600];
  for (let n = 0; ; n++) {
    try { return await rename(from, to); } catch (e) {
      if (n >= waits.length || !e || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await sleep(waits[n]);
    }
  }
}

// ---------------------------------------------------------------------------
// INF files

// Strip a ';' comment that is outside double quotes.
function stripComment(line) {
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') q = !q;
    else if (c === ';' && !q) return line.slice(0, i);
  }
  return line;
}

const unquote = (s) => {
  const t = String(s || '').trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).replace(/""/g, '"') : t;
};

// Split on a separator that is outside double quotes.
function splitOutside(s, sep) {
  const out = [];
  let q = false; let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') q = !q;
    else if (c === sep && !q) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

function firstEq(s) {
  let q = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') q = !q;
    else if (s[i] === '=' && !q) return i;
  }
  return -1;
}

// INF text -> sections { lowerName: [lines] } (comments gone, continuation lines joined).
function infSections(text) {
  const sections = Object.create(null);
  let cur = null;
  let carry = '';
  for (const raw of String(text).split(/\r\n|\n|\r/)) {
    let line = stripComment(carry + raw);
    carry = '';
    if (/\\\s*$/.test(line)) { carry = line.replace(/\\\s*$/, ''); continue; }
    line = line.trim();
    if (!line) continue;
    const m = /^\[([^\]]+)\]$/.exec(line);
    if (m) { cur = m[1].trim().toLowerCase(); if (!sections[cur]) sections[cur] = []; continue; }
    if (cur) sections[cur].push(line);
  }
  return sections;
}

// Parse an INF (Buffer or string). IDs are read only from the amd64 model sections named
// by [Manufacturer] (or the undecorated ones when no entry has an amd64 decoration).
function parseInf(input) {
  const text = Buffer.isBuffer(input) ? decodeText(input) : String(input || '');
  const sec = infSections(text);
  const strings = Object.create(null);
  const strSecs = Object.keys(sec).filter((k) => k === 'strings' || k.startsWith('strings.'));
  strSecs.sort((a, b) => (a === 'strings' ? -1 : b === 'strings' ? 1 : a < b ? -1 : 1));
  for (const k of strSecs) {
    for (const line of sec[k]) {
      const eq = firstEq(line);
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      if (!(key in strings)) strings[key] = unquote(line.slice(eq + 1));
    }
  }
  const resolve = (v) => String(v || '').replace(/%([^%]*)%/g, (m, k) => (k === '' ? '%' : (k.toLowerCase() in strings ? strings[k.toLowerCase()] : m)));
  const value = (v) => unquote(resolve(unquote(v)));

  const ver = Object.create(null);
  for (const line of sec.version || []) {
    const eq = firstEq(line);
    if (eq < 0) continue;
    ver[line.slice(0, eq).trim().toLowerCase()] = value(line.slice(eq + 1));
  }
  const dv = String(ver.driverver || '').split(',');
  const version = (dv[1] || '').trim();

  // [Manufacturer] -> model sections.
  const entries = [];
  for (const line of sec.manufacturer || []) {
    const eq = firstEq(line);
    const rhs = eq >= 0 ? line.slice(eq + 1) : line;
    const parts = splitOutside(rhs, ',').map((s) => value(s)).filter(Boolean);
    if (!parts.length) continue;
    entries.push({ models: parts[0], decos: parts.slice(1) });
  }
  const isAmd64 = (d) => /^ntamd64(\.|$)/i.test(d);
  const anyAmd64 = entries.some((e) => e.decos.some(isAmd64));
  const modelSections = [];
  for (const e of entries) {
    if (anyAmd64) { for (const d of e.decos.filter(isAmd64)) modelSections.push((e.models + '.' + d).toLowerCase()); }
    else modelSections.push(e.models.toLowerCase());
  }
  const ids = []; const ccOnly = []; const otherIds = [];
  const add = (arr, v) => { if (!arr.includes(v)) arr.push(v); };
  for (const name of [...new Set(modelSections)]) {
    for (const line of sec[name] || []) {
      const eq = firstEq(line);
      if (eq < 0) continue;
      const parts = splitOutside(line.slice(eq + 1), ',').map((s) => value(s).trim());
      for (const id of parts.slice(1)) {
        if (!id) continue;
        const up = id.toUpperCase();
        if (up.startsWith('PCI\\VEN_')) add(/&DEV_[0-9A-F]{4}/.test(up) ? ids : ccOnly, up);
        else add(otherIds, up);
      }
    }
  }
  const catalog = ver['catalogfile.ntamd64'] || ver.catalogfile || '';
  return {
    class: ver.class || '',
    classGuid: (ver.classguid || '').toUpperCase(),
    provider: ascii(ver.provider || '', 80),
    catalog: path.basename(String(catalog).trim()),
    version,
    modelSections: [...new Set(modelSections)],
    ids, ccOnly, otherIds,
  };
}

function ascii(s, max) {
  const t = String(s || '').replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();
  return max ? t.slice(0, max) : t;
}

const isStorageClass = (inf) => /^(scsiadapter|hdc)$/i.test(inf.class) || inf.classGuid === CLASS_SCSI || inf.classGuid === CLASS_HDC;

// 'ahci' when every PCI ID is a plain AHCI controller (&CC_0106): kept on disk for Load
// driver, never injected or loaded automatically (it would outrank Windows' storahci).
const roleOf = (inf) => (inf.ids.length && inf.ids.every((id) => /&CC_0106$/.test(id)) ? 'ahci' : 'bind');

// ---------------------------------------------------------------------------
// Families

const FAMILIES = [
  { id: 'vmd', name: 'Intel VMD', mode: 'major', blurb: "Intel laptops from 11th-gen Core (2020) on, including Core Ultra, when VMD is switched on. The one you'll need most." },
  { id: 'rst', name: 'Intel RST', mode: 'major', blurb: 'Older Intel PCs with the drive set to RAID or Optane.' },
  { id: 'amd', name: 'AMD RAID', mode: 'minor', blurb: "AMD Ryzen PCs with the drive set to RAID. Plain AMD NVMe doesn't need it." },
  { id: 'other', name: 'Intel VROC and others', mode: 'names', blurb: "Workstations and servers. You'll rarely need these." },
];
const OTHER_ORDER = ['VROC', 'RSTe', 'LSI MegaRAID', 'SmartPQI'];

// Family of a binding INF from its file name (and, for HP's RSTe folders, the release
// folder's name). Returns { id, name } where name is the card name, or for 'other' the
// short name of the kind of driver.
function familyOf(infName, releaseName, provider) {
  const b = path.basename(String(infName || '')).toLowerCase();
  const rel = String(releaseName || '');
  if (/^iastorvd.*\.inf$/.test(b)) return { id: 'vmd', name: 'Intel VMD' };
  if (['iastorac.inf', 'iastora.inf', 'iaahcic.inf'].includes(b) || /^iastorav.*\.inf$/.test(b)) return { id: 'rst', name: 'Intel RST' };
  if (b === 'rcbottom.inf' || b === 'rcraid.inf' || b === 'rccfg.inf') return { id: 'amd', name: 'AMD RAID' };
  const rste = /^(\d+\s*-\s*)?rste/i.test(rel);
  if (b === 'iastors.inf' || (rste && ['iaahci.inf', 'iaahcib.inf', 'iastorb.inf', 'iastore.inf'].includes(b))) return { id: 'other', name: 'RSTe' };
  if (['iavroc.inf', 'iastore.inf', 'iastorb.inf', 'iastort.inf', 'ianullvmd.inf'].includes(b)) return { id: 'other', name: 'VROC' };
  if (/^megasas/.test(b) || /^mpi3/.test(b)) return { id: 'other', name: 'LSI MegaRAID' };
  if (/^smartpqi/.test(b)) return { id: 'other', name: 'SmartPQI' };
  return { id: 'other', name: ascii(provider, 40) || 'Other' };
}

// Version keys: 'major' -> '20'; 'minor' -> '9.3'.
function versionKey(v, mode) {
  const p = String(v || '').split('.').map((x) => x.trim());
  if (!/^\d+$/.test(p[0] || '')) return '';
  const major = String(parseInt(p[0], 10));
  if (mode !== 'minor') return major;
  return /^\d+$/.test(p[1] || '') ? major + '.' + parseInt(p[1], 10) : major;
}
const cmpVer = (a, b) => {
  const x = String(a).split('.').map((n) => parseInt(n, 10) || 0); const y = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
};

const joinAnd = (xs) => (xs.length <= 1 ? (xs[0] || '') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]);

// "Version 20", "Versions 20 and 21", "Versions 19, 20 and 21", "Versions 14 to 18",
// "Versions 14, 17 and 18". A run is written "A to B" from four consecutive majors up
// (the approved sample lists Intel VMD 19, 20 and 21 one by one).
function formatVersions(list, mode) {
  const keys = [...new Set((list || []).map((v) => versionKey(v, mode)).filter(Boolean))].sort(cmpVer);
  if (!keys.length) return '';
  if (keys.length === 1) return 'Version ' + keys[0];
  if (keys.length >= 4 && mode !== 'minor') {
    const n = keys.map(Number);
    if (n.every((x, i) => i === 0 || x === n[i - 1] + 1)) return 'Versions ' + keys[0] + ' to ' + keys[keys.length - 1];
  }
  return 'Versions ' + joinAnd(keys);
}

// The family cards for the Boot drive page, in the fixed order, present ones only.
function familyCards(drivers) {
  const out = [];
  for (const f of FAMILIES) {
    const ds = (drivers || []).filter((d) => d.family === f.id && d.role === 'bind');
    if (!ds.length) continue;
    let versions;
    if (f.mode === 'names') {
      const names = [...new Set(ds.map((d) => d.name))];
      names.sort((a, b) => { const i = OTHER_ORDER.indexOf(a); const j = OTHER_ORDER.indexOf(b); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || (a < b ? -1 : a > b ? 1 : 0); });
      versions = names.slice(0, 4).join(', ');
    } else versions = formatVersions(ds.map((d) => d.version), f.mode);
    out.push({ id: f.id, name: f.name, versions, blurb: f.blurb, count: ds.length });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Selecting the storage drivers from a release folder

const lower = (s) => String(s).toLowerCase();
const dirOf = (rel) => { const k = rel.lastIndexOf('/'); return k < 0 ? '' : rel.slice(0, k); };
const joinRel = (a, b) => (a && b ? a + '/' + b : (a || b));

// Look at one release folder (whole and unchanged if kept). `rel` is where it goes under
// the Storage folder (e.g. 'Dell-WinPE/D_108HG_A00-00'), `source` is 'dell'|'hp'|'own-xxxxxxxx'.
// Kept when at least one INF in it is a binding storage INF ('bind', not 'ahci').
async function selectRelease(dir, opts) {
  const o = opts || {};
  const rel = String(o.rel || '');
  const name = o.name || path.basename(dir);
  const files = await walkFiles(dir);
  const res = { name, rel, kept: false, reason: '', drivers: [], files, bytes: files.reduce((s, f) => s + f.size, 0) };
  const bad = files.find((f) => !safeRel(joinRel(rel, f.rel)));
  if (bad) { res.reason = 'path'; return res; }
  const byDir = new Map();
  for (const f of files) { const d = dirOf(f.rel); if (!byDir.has(d)) byDir.set(d, new Map()); byDir.get(d).set(lower(path.posix.basename(f.rel)), path.posix.basename(f.rel)); }
  const infs = [];
  for (const f of files.filter((x) => /\.inf$/i.test(x.rel))) {
    if (f.size > LIMITS.inf) continue;
    let inf;
    try { inf = parseInf(await fsp.readFile(f.abs)); } catch { continue; }
    infs.push({ f, inf });
  }
  for (const { f, inf } of infs) {
    if (!isStorageClass(inf) || !inf.ids.length || !inf.catalog) continue;
    const cat = byDir.get(dirOf(f.rel)).get(lower(inf.catalog));
    if (!cat) continue;                                     // catalogue missing: not kept
    const fam = familyOf(f.rel, name, inf.provider);
    const companions = infs.filter((x) => x.f !== f && !x.inf.ids.length && !x.inf.ccOnly.length && /^(scsiadapter|hdc|system)$/i.test(x.inf.class))
      .map((x) => joinRel(rel, x.f.rel)).sort(cmpRel);
    res.drivers.push({
      inf: joinRel(rel, f.rel), release: rel, source: o.source || '', family: fam.id, role: roleOf(inf), name: fam.name,
      version: inf.version, provider: inf.provider, class: inf.class || (inf.classGuid === CLASS_HDC ? 'HDC' : 'SCSIAdapter'),
      ids: inf.ids, ccOnly: inf.ccOnly, cat, companions,
    });
  }
  res.drivers.sort((a, b) => cmpRel(a.inf, b.inf));
  res.kept = res.drivers.some((d) => d.role === 'bind');
  if (!res.kept) res.reason = infs.length ? 'not-storage' : 'no-inf';
  return res;
}

// Every top-level folder of a pack as a release folder. Dell: pass winpe\x64\storage.
// HP: pass x64_winpe10 (its 'network' folder is skipped).
async function selectReleases(parentDir, opts) {
  const o = opts || {};
  const skip = new Set((o.skip || []).map(lower));
  const kept = []; const dropped = [];
  const entries = await fsp.readdir(parentDir, { withFileTypes: true });
  entries.sort((a, b) => cmpRel(a.name, b.name));
  for (const e of entries) {
    const abs = path.join(parentDir, e.name);
    const st = await fsp.lstat(abs);
    if (st.isSymbolicLink()) throw err('ELINK', 'There is a link among the driver folders: ' + e.name);
    if (!st.isDirectory()) continue;
    if (skip.has(lower(e.name))) { dropped.push({ name: e.name, reason: 'skipped' }); continue; }
    const r = await selectRelease(abs, { rel: joinRel(o.prefix || '', e.name), name: e.name, source: o.source });
    if (r.kept) kept.push(r); else dropped.push({ name: e.name, reason: r.reason });
  }
  return { kept, dropped };
}

// Own drivers: each folder that directly holds an INF is a release folder (the topmost
// one when they nest). `prefix` is 'Own/own-xxxxxxxx'.
async function selectOwn(dir, opts) {
  const o = opts || {};
  const files = await walkFiles(dir);
  const infDirs = [...new Set(files.filter((f) => /\.inf$/i.test(f.rel)).map((f) => dirOf(f.rel)))].sort(cmpRel);
  const tops = infDirs.filter((d) => !infDirs.some((t) => t !== d && (t === '' || d.startsWith(t + '/'))));
  const kept = []; const dropped = [];
  for (const d of tops) {
    const abs = d ? path.join(dir, ...d.split('/')) : dir;
    const r = await selectRelease(abs, { rel: joinRel(o.prefix || '', d), name: d ? path.posix.basename(d) : path.basename(dir), source: o.source });
    if (r.kept) kept.push(r); else dropped.push({ name: d || '.', reason: r.reason });
  }
  return { kept, dropped, files: files.length, bytes: files.reduce((s, f) => s + f.size, 0) };
}

// ---------------------------------------------------------------------------
// The file list, tree hash and index

// The exact list of files under the given top folders of the Storage folder:
// [[relPath, size, sha256], ...] sorted by lower-case path.
async function buildFileList(storageDir, tops) {
  const list = [];
  for (const top of tops) {
    if (!safeRel(top)) throw err('EPATH', 'A driver folder name is not allowed: ' + top);
    const base = path.join(storageDir, ...top.split('/'));
    for (const f of await walkFiles(base)) {
      const r = top + '/' + f.rel;
      if (!safeRel(r)) throw err('EPATH', 'A driver file name is not allowed: ' + r);
      list.push([r, f.size, await sha256File(f.abs)]);
    }
  }
  list.sort((a, b) => cmpRel(a[0], b[0]));
  return list;
}

// SHA-256 of 'relPath\tsize\tsha256\n' lines from the index's own list, sorted by
// lower-case path. The read-me, the index and .ventoyignore are never part of it.
function treeHash(list) {
  const rows = (list || []).filter((x) => Array.isArray(x) && !NOT_LISTED.has(lower(x[0])));
  rows.sort((a, b) => cmpRel(String(a[0]), String(b[0])));
  const h = crypto.createHash('sha256');
  for (const [r, size, sha] of rows) h.update(r + '\t' + size + '\t' + lower(sha) + '\n');
  return h.digest('hex');
}

const HEX64 = /^[0-9a-f]{64}$/;
const ISO = (s) => typeof s === 'string' && s.length <= 40 && !Number.isNaN(Date.parse(s));

function makeIndex(o) {
  const list = (o.list || []).map((x) => [x[0], x[1], lower(x[2])]).sort((a, b) => cmpRel(a[0], b[0]));
  const now = o.now || new Date().toISOString();
  return {
    version: 1,
    by: String(o.by || 'TM Toolset'),
    updated: now,
    checked: o.checked || now,
    packs: o.packs || {},
    own: o.own || [],
    drivers: (o.drivers || []).slice().sort((a, b) => cmpRel(a.inf, b.inf)),
    files: { count: list.length, bytes: list.reduce((s, x) => s + x[1], 0), list, tree: treeHash(list) },
  };
}

// Check an index read from disk. Returns a clean copy or throws EINDEX.
function validateIndex(obj) {
  const bad = (why) => err('EINDEX', 'The storage drivers index is damaged (' + why + ').');
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.version !== 1) throw bad('version');
  const str = (v, max) => typeof v === 'string' && v.length <= (max || 200);
  const strArr = (a, max) => Array.isArray(a) && a.length <= 5000 && a.every((v) => str(v, max));
  const f = obj.files;
  if (!f || !Array.isArray(f.list)) throw bad('files');
  const list = [];
  for (const x of f.list) {
    if (!Array.isArray(x) || x.length !== 3 || !safeRel(x[0]) || !Number.isSafeInteger(x[1]) || x[1] < 0 || typeof x[2] !== 'string' || !HEX64.test(lower(x[2]))) throw bad('file list');
    list.push([x[0], x[1], lower(x[2])]);
  }
  const tree = treeHash(list);
  if (f.tree !== tree) throw bad('tree');
  if (!Array.isArray(obj.drivers)) throw bad('drivers');
  const drivers = obj.drivers.map((d) => {
    if (!d || typeof d !== 'object' || !safeRel(d.inf) || !safeRel(d.release) || !str(d.source, 20) || !/^(vmd|rst|amd|other)$/.test(d.family) || !/^(bind|ahci)$/.test(d.role)) throw bad('driver');
    if (!strArr(d.ids) || !strArr(d.ccOnly || []) || !Array.isArray(d.companions) || !d.companions.every(safeRel) || !str(d.cat, 120)) throw bad('driver ids');
    if (!d.inf.startsWith(d.release + '/')) throw bad('driver release');
    return { inf: d.inf, release: d.release, source: d.source, family: d.family, role: d.role, name: ascii(d.name, 80), version: ascii(d.version, 40), provider: ascii(d.provider, 80), class: ascii(d.class, 40), ids: d.ids.map((s) => s.toUpperCase()), ccOnly: (d.ccOnly || []).map((s) => s.toUpperCase()), cat: d.cat, companions: d.companions.slice() };
  });
  const own = Array.isArray(obj.own) ? obj.own.filter((x) => x && /^own-[0-9a-f]{8}$/.test(x.id)).map((x) => ({ id: x.id, title: ascii(x.title, 80), from: ascii(x.from, 10), added: ISO(x.added) ? x.added : '', drivers: Number.isSafeInteger(x.drivers) ? x.drivers : 0 })) : [];
  const packs = {};
  for (const k of ['dell', 'hp']) {
    const p = obj.packs && obj.packs[k];
    if (!p || typeof p !== 'object') continue;
    const c = {};
    for (const [key, v] of Object.entries(p)) {
      if (typeof v === 'string' && v.length <= 300) c[key] = v;
      else if (Number.isSafeInteger(v)) c[key] = v;
    }
    packs[k] = c;
  }
  return {
    version: 1, by: ascii(obj.by, 60), updated: ISO(obj.updated) ? obj.updated : '', checked: ISO(obj.checked) ? obj.checked : '',
    packs, own, drivers,
    files: { count: list.length, bytes: list.reduce((s, x) => s + x[1], 0), list, tree },
  };
}

async function lstatOrNull(p) {
  try { return await fsp.lstat(p); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
}

// { state: 'none'|'ready'|'damaged', index }. 'none' = no index and no pack folders.
async function readIndex(storageDir) {
  const p = path.join(storageDir, INDEX_FILE);
  let st = null;
  try { st = await lstatOrNull(p); } catch { st = null; }
  const hasFolders = async () => {
    for (const d of [PACK_DIRS.dell, PACK_DIRS.hp, OWN_DIR]) {
      const s = await lstatOrNull(path.join(storageDir, d)).catch(() => null);
      if (s) return true;
    }
    return false;
  };
  if (!st) return { state: (await hasFolders()) ? 'damaged' : 'none', index: null };
  if (!st.isFile() || st.size > LIMITS.index) return { state: 'damaged', index: null };
  try {
    const raw = await fsp.readFile(p);
    if (raw.length > LIMITS.index) return { state: 'damaged', index: null };
    return { state: 'ready', index: validateIndex(JSON.parse(decodeText(raw))) };
  } catch { return { state: 'damaged', index: null }; }
}

// Refuse to write through a link already at the destination.
async function plainOrMissing(p, wantDir) {
  const st = await lstatOrNull(p);
  if (!st) return;
  if (st.isSymbolicLink() || (wantDir ? !st.isDirectory() : !st.isFile())) throw err('ELINK', 'There is a link or an unexpected item where a ' + (wantDir ? 'folder' : 'file') + ' should be: ' + p);
}

// Write a small file atomically (temp name + rename with retries).
async function writeAtomic(file, data, opts) {
  await plainOrMissing(file, false);
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  await fsp.writeFile(tmp, data);
  try { await renameRetry(tmp, file, opts); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
}

async function writeIndex(storageDir, index, opts) {
  const text = JSON.stringify(index, null, 1) + '\n';
  if (Buffer.byteLength(text) > LIMITS.index) throw err('EBIG', 'The storage drivers index is too big.');
  await writeAtomic(path.join(storageDir, INDEX_FILE), text, opts);
}

// The status the Boot drive page shows (bootdrive:list data.drivers, without runningStick).
function driversStatus(state, index, where) {
  if (state !== 'ready' || !index) {
    return { state: state === 'damaged' ? 'damaged' : 'none', where, checkedAt: null, bytes: 0, packBytes: 0, files: 0, tree: null, injectBytes: 0, packs: { dell: null, hp: null }, families: [], own: [] };
  }
  let injectBytes = 0;
  try { injectBytes = injectionSet(index).bytes; } catch { injectBytes = 0; }
  const pk = (p) => (p ? { name: ascii(p.name, 80), version: ascii(p.version, 20) } : null);
  const sumUnder = (pre) => index.files.list.filter((x) => x[0].startsWith(pre)).reduce((n, x) => n + x[1], 0);
  return {
    state: 'ready', where, checkedAt: index.checked || null,
    bytes: index.files.bytes, packBytes: index.files.bytes - sumUnder(OWN_DIR + '/'), files: index.files.count, tree: index.files.tree, injectBytes,
    packs: { dell: pk(index.packs.dell), hp: pk(index.packs.hp) },
    families: familyCards(index.drivers),
    own: index.own.map((x) => ({ id: x.id, title: x.title, from: x.from, added: x.added, drivers: x.drivers, bytes: sumUnder(OWN_DIR + '/' + x.id + '/') })),
  };
}

// ---------------------------------------------------------------------------
// Read-me and Windows Setup template

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (d) => { const x = d instanceof Date ? d : new Date(d || Date.now()); return x.getDate() + ' ' + MONTHS[x.getMonth()] + ' ' + x.getFullYear(); };

// READ-ME.txt (ASCII, CRLF). layout 'boot' (a TM boot stick: adds the automatic-loading
// paragraph), 'plain' (any other drive or folder: adds the note about older copies) or
// 'library' (TM Toolset's own library on a PC: neither).
function readmeText(o) {
  const opts = o || {};
  const packs = opts.packs || {};
  const L = [];
  L.push('Storage drivers for Windows Setup');
  L.push('Put here by TM Toolset ' + ascii(opts.version || '', 20) + ' on ' + dayText(opts.date) + '.');
  L.push('');
  L.push('Use these when Windows Setup says "We couldn\'t find any drives", or the PC\'s NVMe drive is');
  L.push('missing from the list. Newer Intel laptops (11th-gen Core and later, including Core Ultra) need');
  L.push('the Intel VMD driver when VMD is switched on in the BIOS. RAID set-ups need their RAID driver.');
  L.push('');
  L.push('Load them yourself');
  L.push('1. On "Where do you want to install Windows?", choose Load driver, then Browse.');
  L.push('2. Open this stick and choose the ' + STORAGE_DIR + ' folder. Click OK.');
  L.push('   Leave "Hide drivers that aren\'t compatible with this computer\'s hardware" ticked.');
  L.push('   Setup then lists only the drivers that fit this PC.');
  L.push('3. Choose the driver it lists and click Install. If it lists several versions of the same');
  L.push('   driver, choose the highest version. The drive appears.');
  L.push('   AMD RAID: after the first driver installs, choose Load driver again and install the next');
  L.push('   one it lists (it can take two or three goes) until the drive appears.');
  L.push('   If nothing is listed, none of these drivers fits this PC. Look the laptop up in');
  L.push('   TM Toolset: Boot drive, Storage drivers.');
  L.push('');
  if (opts.layout === 'boot') {
    L.push('Automatic loading (TM boot sticks with it switched on)');
    L.push('Ventoy always copies the Intel VMD and AMD RAID drivers into memory when a Windows installer');
    L.push('starts. It then asks whether to use an installation template. Choose the line ending');
    L.push('TM-storage-drivers.xml and Setup loads the matching driver by itself, and adds these drivers to');
    L.push('the new Windows (it uses the ones that fit). Choose "Boot without" to start Setup as normal.');
    L.push('Older Intel RST RAID PCs: use "Load them yourself" above.');
    L.push('');
  }
  L.push("Don't switch VMD or RAID off in the BIOS on a PC that already has Windows. Windows then stops at");
  L.push('start-up with INACCESSIBLE_BOOT_DEVICE (0x7B). Load the driver instead. Switch the setting only');
  L.push("before a clean install, and only if you won't need RAID.");
  L.push('');
  L.push('What is in this folder');
  if (packs.dell) L.push('  Dell-WinPE  storage drivers from Dell\'s WinPE 11 driver pack ' + ascii(packs.dell.version, 20) + ' (downloads.dell.com)');
  if (packs.hp) L.push('  HP-WinPE    storage drivers from HP\'s WinPE driver pack ' + ascii(packs.hp.version, 20) + ' (ftp.hp.com)');
  if (opts.own) L.push('  Own         drivers added in TM Toolset');
  L.push('They are unchanged from the makers\' packs; only the storage drivers were kept.');
  if (opts.layout === 'plain') L.push('Older drivers TM Toolset copied here before are kept. When Setup lists several versions, choose the highest.');
  L.push('tm-drivers.json lists them for TM Toolset. Please don\'t edit it.');
  return L.join('\r\n') + '\r\n';
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// The Windows Setup answer file Ventoy offers (UTF-8, CRLF). One PathAndCredentials per
// folder (relative to the Storage folder, which Ventoy unpacks to X:\TM-Tools\Drivers\Storage).
function templateXml(folders) {
  const list = [...new Set(folders || [])];
  if (!list.length) throw err('EEMPTY', 'There are no drivers for automatic loading.');
  const L = [];
  L.push('<?xml version="1.0" encoding="utf-8"?>');
  L.push('<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">');
  L.push('  <settings pass="windowsPE">');
  L.push('    <component name="Microsoft-Windows-PnpCustomizationsWinPE" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">');
  L.push('      <DriverPaths>');
  list.forEach((rel, i) => {
    if (!safeRel(rel)) throw err('EPATH', 'A driver folder name is not allowed: ' + rel);
    const p = X_STORAGE + '\\' + rel.split('/').join('\\');
    if (p.length > 259) throw err('ELONG', "A driver's path is too long to copy there.");
    L.push('        <PathAndCredentials wcm:action="add" wcm:keyValue="' + (i + 1) + '">');
    L.push('          <Path>' + xmlEsc(p) + '</Path>');
    L.push('        </PathAndCredentials>');
  });
  L.push('      </DriverPaths>');
  L.push('    </component>');
  L.push('  </settings>');
  L.push('</unattend>');
  const out = L.join('\r\n') + '\r\n';
  if (out.includes('$$')) throw err('EPATH', 'The template would hold $$.');   // Ventoy expands $$NAME$$
  return out;
}

// ---------------------------------------------------------------------------
// The automatic-loading set (Ventoy injection)

// Intel VMD and AMD RAID from the makers' packs only (never rst, other or own drivers),
// whole release folders, de-duplicated by (INF name, DriverVer) with Dell first. Of the
// INFs in them only the Intel VMD and AMD RAID binding INFs and their companions go in
// (see filesOf). Over the cap, the oldest VMD majors go first.
// Returns { releases, dirs, files: [[rel,size,sha]], bytes, dropped }. `dirs` are the
// folders that directly hold the chosen INFs and their companions (for the template).
function injectionSet(index, maxBytes) {
  const cap = maxBytes || LIMITS.inject;
  const drivers = (index && index.drivers) || [];
  const list = (index && index.files && index.files.list) || [];
  const srcRank = (s) => (s === 'dell' ? 0 : s === 'hp' ? 1 : 9);
  const cands = drivers.filter((d) => d.role === 'bind' && (d.family === 'vmd' || d.family === 'amd') && (d.source === 'dell' || d.source === 'hp'));
  const releases = [...new Set(cands.map((d) => d.release))];
  const relSource = (r) => srcRank((cands.find((d) => d.release === r) || {}).source);
  releases.sort((a, b) => relSource(a) - relSource(b) || cmpRel(a, b));
  const seen = new Set();
  let chosen = [];
  for (const r of releases) {
    const keys = cands.filter((d) => d.release === r).map((d) => lower(path.posix.basename(d.inf)) + '|' + d.version);
    if (keys.every((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    chosen.push(r);
  }
  // Every file of the folder goes in except INFs: the only .inf files in the zip are the
  // Intel VMD and AMD RAID binding INFs and their companions, so Windows Setup can never
  // pick up an Intel RST INF (iaStorAC binds every Intel RAID controller by class code),
  // a plain-AHCI INF or any other INF that shares the folder. The .cat of a left-out
  // storage INF goes too, unless a kept INF uses it.
  const filesOf = (r) => {
    const inRel = drivers.filter((d) => d.release === r);
    const keepInf = new Set();
    const keepCat = new Set();
    for (const d of cands.filter((x) => x.release === r)) {
      keepInf.add(lower(d.inf));
      keepCat.add(lower(joinRel(dirOf(d.inf), d.cat)));
      for (const c of d.companions) keepInf.add(lower(c));
    }
    const skipCat = new Set(inRel.filter((d) => !keepInf.has(lower(d.inf))).map((d) => lower(joinRel(dirOf(d.inf), d.cat))).filter((c) => !keepCat.has(c)));
    return list.filter((x) => {
      if (!x[0].startsWith(r + '/')) return false;
      const n = lower(x[0]);
      if (n.endsWith('.inf')) return keepInf.has(n);
      return !skipCat.has(n);
    });
  };
  const total = (rs) => rs.reduce((s, r) => s + filesOf(r).reduce((t, x) => t + x[1], 0), 0);
  let dropped = 0;
  while (total(chosen) > cap) {
    const vmdMajor = (r) => Math.max(...cands.filter((d) => d.release === r && d.family === 'vmd').map((d) => parseInt(versionKey(d.version, 'major'), 10) || 0));
    const withVmd = chosen.filter((r) => cands.some((d) => d.release === r && d.family === 'vmd'));
    if (!withVmd.length) throw err('EBIG', 'The drivers for automatic loading are too big.');
    const low = Math.min(...withVmd.map(vmdMajor));
    const before = chosen.length;
    chosen = chosen.filter((r) => !(withVmd.includes(r) && vmdMajor(r) === low));
    dropped += before - chosen.length;
  }
  const files = [];
  for (const r of chosen) files.push(...filesOf(r));
  files.sort((a, b) => cmpRel(a[0], b[0]));
  const dirs = [];
  for (const r of chosen) {
    for (const d of cands.filter((x) => x.release === r)) {
      for (const p of [...d.companions, d.inf]) { const dd = dirOf(p); if (dd && !dirs.includes(dd)) dirs.push(dd); }
    }
  }
  return { releases: chosen, dirs, files, bytes: files.reduce((s, x) => s + x[1], 0), dropped };
}

// ---------------------------------------------------------------------------
// HP SoftPaq tail check

// From the first bytes of a PE file: the Security data directory (file offset, size).
function peSecurityDir(head) {
  const b = Buffer.from(head || []);
  if (b.length < 64 || b.readUInt16LE(0) !== 0x5A4D) throw err('hp-tail', 'Not a Windows program.');
  const pe = b.readUInt32LE(0x3C);
  if (pe + 24 + 2 > b.length || b.readUInt32LE(pe) !== 0x00004550) throw err('hp-tail', 'Not a Windows program.');
  const opt = pe + 24;
  const magic = b.readUInt16LE(opt);
  const nOff = magic === 0x20B ? opt + 108 : magic === 0x10B ? opt + 92 : -1;
  if (nOff < 0 || nOff + 4 > b.length) throw err('hp-tail', 'Unknown program header.');
  const n = b.readUInt32LE(nOff);
  if (n < 5) return { secOff: 0, secSize: 0 };
  const dd = nOff + 4 + 4 * 8;
  if (dd + 8 > b.length) throw err('hp-tail', 'Program header is cut short.');
  return { secOff: b.readUInt32LE(dd), secSize: b.readUInt32LE(dd + 4) };
}

// The 7z archive inside HP's SoftPaq must end right before the signature (0-7 zero bytes
// of alignment), the signature must run to the end of the file, and its WIN_CERTIFICATE
// length rounded up to 8 must equal the directory size. Anything else: hp-tail.
// o = { fileSize, offset, physicalSize, secOff, secSize, gap (Buffer), dwLength }
function peTail(o) {
  const fail = (why) => ({ ok: false, code: 'hp-tail', why });
  const end = Number(o.offset) + Number(o.physicalSize);
  if (![o.fileSize, o.offset, o.physicalSize, o.secOff, o.secSize].every((v) => Number.isSafeInteger(Number(v)) && Number(v) >= 0)) return fail('numbers');
  if (!o.secOff || !o.secSize) return fail('unsigned');
  const gap = o.secOff - end;
  if (gap < 0 || gap > 7) return fail('gap');
  const g = Buffer.from(o.gap || []);
  if (g.length !== gap || g.some((x) => x !== 0)) return fail('gap bytes');
  if (o.secOff + o.secSize !== o.fileSize) return fail('after signature');
  if ((Math.ceil(Number(o.dwLength) / 8) * 8) !== o.secSize) return fail('certificate length');
  return { ok: true };
}

// Reads what peTail needs from the file itself. slt = { offset, physicalSize } from 7za.
async function peTailFile(file, slt) {
  const fh = await fsp.open(file, 'r');
  try {
    const st = await fh.stat();
    const head = Buffer.alloc(Math.min(4096, st.size));
    await fh.read(head, 0, head.length, 0);
    const { secOff, secSize } = peSecurityDir(head);
    const end = Number(slt.offset) + Number(slt.physicalSize);
    const gapLen = secOff - end;
    const gap = Buffer.alloc(gapLen >= 0 && gapLen <= 7 ? gapLen : 0);
    if (gap.length) await fh.read(gap, 0, gap.length, end);
    let dwLength = -1;
    if (secOff && secOff + 8 <= st.size) { const c = Buffer.alloc(4); await fh.read(c, 0, 4, secOff); dwLength = c.readUInt32LE(0); }
    return Object.assign(peTail({ fileSize: st.size, offset: Number(slt.offset), physicalSize: Number(slt.physicalSize), secOff, secSize, gap, dwLength }), { secOff, secSize, dwLength });
  } finally { await fh.close(); }
}

// ---------------------------------------------------------------------------
// Signatures

// r is one entry from sigcheck.ps1. maker: 'dell'|'hp'|'lenovo' for maker files,
// 'microsoft' for driver catalogues (.cat).
function signerOk(r, maker) {
  const orgs = SIGNERS[maker];
  if (!r || !orgs || !Array.isArray(r.orgs)) return false;
  const orgOk = r.orgs.some((o) => typeof o === 'string' && orgs.includes(o));
  if (maker === 'microsoft') return r.status === 'Valid' && orgOk && Array.isArray(r.cns) && r.cns.some((c) => MS_CAT_CNS.includes(c));
  if (r.kind === 'xml') return r.valid === true && r.ekuCodeSign === true && orgOk;
  return r.status === 'Valid' && r.ekuCodeSign === true && orgOk;
}

// ---------------------------------------------------------------------------
// Coverage helpers

// 'PCI\VEN_8086&DEV_9A0B&CC_0104' -> 'PCI\VEN_8086&DEV_9A0B' ('' when not that shape).
function venDev(id) {
  const m = /^PCI\\VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/i.exec(String(id || ''));
  return m ? 'PCI\\VEN_' + m[1].toUpperCase() + '&DEV_' + m[2].toUpperCase() : '';
}

// VEN&DEV prefixes of the library's binding INFs ('bind' only), optionally one family.
function libraryVenDevs(index, family) {
  const set = new Set();
  for (const d of (index && index.drivers) || []) {
    if (d.role !== 'bind' || (family && d.family !== family)) continue;
    for (const id of d.ids) { const v = venDev(id); if (v) set.add(v); }
  }
  return set;
}

// Majors (or AMD major.minor) of one family in the library, sorted.
function libraryMajors(index, family) {
  const mode = family === 'amd' ? 'minor' : 'major';
  const ds = ((index && index.drivers) || []).filter((d) => d.role === 'bind' && d.family === family);
  return [...new Set(ds.map((d) => versionKey(d.version, mode)).filter(Boolean))].sort(cmpVer);
}

module.exports = {
  STORAGE_DIR, STORAGE_REL, X_STORAGE, INDEX_FILE, README_FILE, VENTOYIGNORE, PACK_DIRS, OWN_DIR, LIMITS, SIGNERS, MS_CAT_CNS, HOSTS, FAMILIES,
  safeRel, absOk, isHttpsAllowed, walkFiles, sha256File, renameRetry, plainOrMissing, writeAtomic,
  parseInf, infSections, isStorageClass, roleOf, familyOf, versionKey, cmpVer, formatVersions, joinAnd, familyCards,
  selectRelease, selectReleases, selectOwn,
  buildFileList, treeHash, makeIndex, validateIndex, readIndex, writeIndex, driversStatus,
  readmeText, templateXml, dayText, injectionSet,
  peSecurityDir, peTail, peTailFile, signerOk, venDev, libraryVenDevs, libraryMajors, ascii,
};
