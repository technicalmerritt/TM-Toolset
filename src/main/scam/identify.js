'use strict';

// Scam recovery: which program is this?
//
// Pure functions, no I/O. The caller loads the tool list once
// (require('./rmm-db.json')) and passes it in. Every function answers one
// question only: WHICH program something is, and how sure we are. Whether it
// matters (severity) comes from timing and persistence, and whose it is (ours,
// the customer's, a stranger's) is decided elsewhere.
//
// The rules, from the second-pass review (tools.md TOOLS-07/08 with the
// verifier's corrections):
//
//   * Only a signature with Status 'Valid' counts towards identity. Signer
//     strings are normalised before comparing (case, punctuation, accents,
//     spaces), so "Servably Inc." and "Servably, Inc." are one signer.
//   * A signer name alone is NOT certain identity unless that signer makes
//     only this tool. Nanosystems S.r.l. signs Supremo AND Uranium Backup.
//     Otherwise a second fact has to agree: product name, original file name,
//     file name or folder. The company name is not a second fact: it only
//     repeats who the maker is.
//   * Generic file names (svchost.exe, setup.exe, agent.exe ...) never match
//     by name. They count only as the second fact beside the tool's signer.
//   * Windows' own files, and anything validly signed by Microsoft, match only
//     the tools that list a Microsoft signer (Quick Assist, Remote Help ...).
//   * "Name and signer disagree" is its own reason: a file named like one
//     program but validly signed by a remote-control tool's maker.
//   * Tier 4 is context only. NVDA is a screen reader: accessibility wording,
//     never remote-control wording. See wording().
//   * A publisher that is a broad signer (Microsoft, Google) says nothing
//     about an installed entry: Google Chrome is not Chrome Remote Desktop.
//   * A tool whose whole name is an everyday word (Level, Remotely) is not
//     recognised from an installed entry's name alone (everydayNames).
//   * A signing certificate issued to a private person carries that person's
//     name. The list holds those as "sha256:<hash of the normalised name>",
//     so the matching still works and no person is named in a public file.
//
// Result of every identify* function (never null; `tool` is null for no match):
//   { tool, name, tier, kind, level, reasons, remoteControl, offerRemoval,
//     accessibility, finding, disguised, claimsToBe, ownerCheck, others }
// `level` is one of schema.IDENTITY_LEVELS. `finding` is false for 'weak': a
// weak match is never shown on its own (the one exception is `disguised`).
// `ownerCheck` is set when whose copy this is has to be decided elsewhere
// ('syncro': compare the agent's account with the shop's, in the main process).

const crypto = require('node:crypto');
const S = require('./schema.js');

const LEVELS = S.IDENTITY_LEVELS;                       // certain, strong, likely, weak
const RANK = { certain: 4, strong: 3, likely: 2, weak: 1 };

// Reason ids. The text is for developers and tests; UI wording is written
// when the screens are approved.
const REASONS = Object.freeze({
  'signer-only': 'Valid signature from a signer that only signs this tool.',
  'signer-shared': 'Valid signature from a signer on this tool\'s list that also signs other products.',
  'signer-unverified': 'Valid signature from a signer we have not confirmed for this tool.',
  'signer-not-listed': 'Validly signed, but by a signer that is not on this tool\'s list.',
  'nothing-else-agrees': 'The signer also signs other products and nothing else points to this tool.',
  'product-name': 'The product name or file description in the file matches.',
  'original-file-name': 'The original file name in the file matches.',
  'file-name': 'The file name matches.',
  'file-name-pattern': 'The file name matches a pattern.',
  'file-name-generic': 'A generic file name, counted only beside the signer.',
  'folder': 'The file is in one of the tool\'s known folders.',
  'company': 'The company name in the file matches (supporting only).',
  'unsigned': 'The file is not signed.',
  'signature-not-valid': 'The file has a signature that is not valid. That is worse than no signature, not better.',
  'signature-not-checked': 'The signature was not checked.',
  'name-signer-disagree': 'The file is named like one program but is validly signed by the maker of a remote-control tool.',
  'service-name': 'The service name matches exactly.',
  'uninstall-entry': 'The installed-programs entry matches a known entry for this tool.',
  'uninstall-name': 'The installed-programs entry has this tool\'s name.',
  'uninstall-name-everyday': 'The installed-programs entry has this tool\'s name, but the name is an everyday word, so it counts only beside something else.',
  'publisher': 'The publisher of the entry matches (supporting only).',
  'name-cut-29': 'Prefetch cut the name at 29 characters, so it was compared by its start.',
  'context-only': 'Context only: not a remote-control program, never offered for removal.',
  'accessibility': 'Accessibility software. Never described as a remote-control tool.',
});

// Microsoft's own code-signing names (normalised), always treated as "broad":
// a signer with so many products that its name alone says nothing. The list
// file adds more (broadSigners). A file validly signed by a broad signer, or
// marked as an operating-system file, matches only a tool that lists that
// signer AND has a second fact; on its own it is not even a weak match. The
// hardware-compatibility publisher is left out on purpose: it signs other
// makers' drivers.
const MICROSOFT_SIGNERS = new Set(['microsoftcorporation', 'microsoftwindows', 'microsoftwindowspublisher']);

// ---------------------------------------------------------------------------
// Normalising
// ---------------------------------------------------------------------------

// Lower case, accents removed, anything that is not a letter or digit becomes
// one space. Letters of every script are kept (some signers are Chinese).
function fold(s) {
  return String(s == null ? '' : s)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\u0131/g, 'i')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// fold() with the spaces removed: the comparison key for signers, companies
// and typed names. "ENTER S.R.L." and "Enter Srl" give the same key.
function key(s) {
  return fold(s).replace(/ /g, '');
}

const signerKey = key;

// A signer in the list is a name, or "sha256:<64 hex>" (the hash of the
// name's key) for a certificate issued to a private person.
const HASHED_SIGNER = /^sha256:([0-9a-f]{64})$/;
function hashOfKey(k) { return crypto.createHash('sha256').update(k, 'utf8').digest('hex'); }
/** What to write in the list for a person's name: hashSigner('Jo Bloggs') gives "sha256:...". */
function hashSigner(name) { return 'sha256:' + hashOfKey(key(name)); }
// The index key of one signer entry of the list.
function signerIndexKey(entry) {
  const m = HASHED_SIGNER.exec(String(entry == null ? '' : entry).trim().toLowerCase());
  return m ? '#' + m[1] : key(entry);
}

// The signer of a file: SimpleName when the collector gave one, otherwise the
// CN of the certificate subject.
function signerOf(facts) {
  const f = facts || {};
  if (typeof f.signerName === 'string' && f.signerName.trim()) return f.signerName.trim();
  if (typeof f.signerSubject === 'string') {
    const m = /(?:^|,)\s*CN=("(?:[^"]|"")*"|[^,]+)/i.exec(f.signerSubject);
    if (m) return m[1].replace(/^"|"$/g, '').replace(/""/g, '"').trim();
  }
  return '';
}

function lowerPath(p) {
  return typeof p === 'string' ? p.replace(/\//g, '\\').toLowerCase() : '';
}

// Quotes cut from both ends with a loop: /^"+|"+$/ is slow on a long run of quotes.
function stripQuotes(s) {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) === 34) a += 1;
  while (b > a && s.charCodeAt(b - 1) === 34) b -= 1;
  return s.slice(a, b);
}

function leafName(p) {
  const s = stripQuotes(lowerPath(p)).trim();
  const i = s.lastIndexOf('\\');
  return i === -1 ? s : s.slice(i + 1);
}

// A folder path with exactly one backslash at its end (a loop, for the same reason).
function withEndSlash(p) {
  let end = p.length;
  while (end > 0 && (p.charCodeAt(end - 1) === 92 || p.charCodeAt(end - 1) === 47)) end -= 1;
  return p.slice(0, end) + '\\';
}

// "anydesk (1).exe" and "anydesk - copy.exe" are still anydesk.exe: browsers
// and Explorer add these when a file of that name is already there.
function withoutCopySuffix(name) {
  const m = /^(.*?)(?:\s*\(\d+\)|\s+-\s+copy)+(\.[a-z0-9]{1,5})$/.exec(name);
  return m && m[1] ? m[1] + m[2] : name;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// "anydesk-*.exe" as a whole-name test. `*` never crosses a folder.
function globRe(glob, whole) {
  const body = String(glob).toLowerCase().split('*').map(escapeRe).join('[^\\\\]*');
  return new RegExp(whole ? '^' + body + '$' : body);
}

function list(v) {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [];
}

// ---------------------------------------------------------------------------
// Index (built once per database object)
// ---------------------------------------------------------------------------

const INDEXES = new WeakMap();

function addTo(map, k, v) {
  if (!k) return;
  const cur = map.get(k);
  if (cur) { if (!cur.includes(v)) cur.push(v); } else map.set(k, [v]);
}

function indexOf(db) {
  if (!db || typeof db !== 'object' || !Array.isArray(db.tools)) throw new TypeError('identify: the tool list is missing or not in the expected shape');
  const hit = INDEXES.get(db);
  if (hit) return hit;

  const ix = {
    tools: db.tools,
    genericExe: new Set(list(db.genericExe).map((s) => s.toLowerCase())),
    genericServices: new Set(list(db.genericServices).map(fold)),
    broad: new Set(Array.from(MICROSOFT_SIGNERS).concat(list(db.broadSigners).map(key))),
    exe: new Map(), exeWeak: new Map(), globs: [],
    ofn: new Map(), product: new Map(), company: new Map(),
    signers: new Map(),            // key (or '#' + hash) -> [{ t, kind: 'only' | 'shared' | 'weak' }]
    hashedSigners: false,          // true when the list holds a hashed signer
    hashCache: new Map(),
    everyday: new Set(list(db.everydayNames).map(key)),
    folders: [],                   // { t, frag, re }
    services: new Map(), serviceGlobs: [],
    uninstall: new Map(), uninstallGlobs: [],
    names: [],                     // { t, text, k, words }
    lures: new Map(),              // word -> [t]
    hasSigners: [],
  };

  db.tools.forEach((tool, t) => {
    for (const n of list(tool.exe)) {
      const lower = n.toLowerCase();
      if (ix.genericExe.has(lower)) addTo(ix.exeWeak, lower, t); else addTo(ix.exe, lower, t);
    }
    for (const n of list(tool.exeWeak)) addTo(ix.exeWeak, n.toLowerCase(), t);
    for (const g of list(tool.exeGlob)) ix.globs.push({ t, re: globRe(g, true) });
    for (const n of list(tool.ofn)) { const lower = n.toLowerCase(); if (!ix.genericExe.has(lower)) addTo(ix.ofn, lower, t); }
    for (const n of list(tool.product)) addTo(ix.product, fold(n), t);
    for (const n of list(tool.company)) addTo(ix.company, key(n), t);
    for (const [field, kind] of [['signers', 'only'], ['signersShared', 'shared'], ['signersWeak', 'weak']]) {
      for (const n of list(tool[field])) {
        const k = signerIndexKey(n);
        if (!k) continue;
        if (k[0] === '#') ix.hashedSigners = true;
        const cur = ix.signers.get(k) || [];
        if (!cur.some((e) => e.t === t)) cur.push({ t, kind });
        ix.signers.set(k, cur);
      }
    }
    ix.hasSigners[t] = list(tool.signers).length + list(tool.signersShared).length > 0;
    for (const f of list(tool.folders)) {
      const frag = lowerPath(f);
      ix.folders.push({ t, frag, re: frag.includes('*') ? globRe(frag, false) : null });
    }
    for (const n of list(tool.services)) {
      if (n.includes('*')) ix.serviceGlobs.push({ t, re: globRe(n, true) });
      else if (!ix.genericServices.has(fold(n))) addTo(ix.services, n.toLowerCase(), t);
    }
    for (const n of list(tool.uninstall)) {
      if (n.includes('*')) ix.uninstallGlobs.push({ t, re: globRe(n, true) });
      else addTo(ix.uninstall, n.toLowerCase(), t);
    }
    for (const n of [tool.name].concat(list(tool.aliases))) {
      const k = key(n);
      if (k) ix.names.push({ t, text: n, k, words: fold(n).split(' ') });
    }
    for (const w of list(tool.lure)) addTo(ix.lures, key(w), t);
  });

  INDEXES.set(db, ix);
  return ix;
}

// The list's entries for a signer (or publisher) key: by name, and by hash
// when the list holds hashed signers.
function signersFor(ix, k) {
  if (!k) return [];
  const plain = ix.signers.get(k) || [];
  if (!ix.hashedSigners) return plain;
  let h = ix.hashCache.get(k);
  if (h === undefined) {
    h = '#' + hashOfKey(k);
    if (ix.hashCache.size >= 5000) ix.hashCache.clear();
    ix.hashCache.set(k, h);
  }
  const hashed = ix.signers.get(h);
  return hashed ? plain.concat(hashed) : plain;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

function noMatch() {
  return {
    tool: null, name: null, tier: null, kind: null, level: null, reasons: [],
    remoteControl: false, offerRemoval: false, accessibility: false,
    finding: false, disguised: false, claimsToBe: null, ownerCheck: null, others: [],
  };
}

function tierInfo(tier) {
  return S.TIERS[tier] || S.TIERS[4];
}

function result(ix, t, level, reasons, extra) {
  const tool = ix.tools[t];
  const info = tierInfo(tool.tier);
  const accessibility = tool.kind === S.ACCESSIBILITY_KIND;
  const rs = reasons.slice();
  if (accessibility) rs.push('accessibility'); else if (!info.remoteControl) rs.push('context-only');
  const disguised = !!(extra && extra.disguised);
  return {
    tool: tool.id,
    name: tool.name,
    tier: tool.tier,
    kind: tool.kind,
    level,
    reasons: rs,
    remoteControl: info.remoteControl && !accessibility,
    offerRemoval: info.offerRemoval && !accessibility,
    accessibility,
    finding: level !== 'weak' || disguised,
    disguised,
    claimsToBe: (extra && extra.claimsToBe) || null,
    ownerCheck: typeof tool.ownerCheck === 'string' ? tool.ownerCheck : null,
    others: (extra && extra.others) || [],
  };
}

// Which wording a tool may be given. Everything that describes a tool to a
// person goes through this, so tier 4 and NVDA can never be called a
// remote-control program by accident.
//   'remote-control'  tiers 1 to 3
//   'context'         tier 4: say what it is and when it was used, nothing more
//   'accessibility'   NVDA: a screen reader; leave it alone
function wording(toolOrResult) {
  const x = toolOrResult || {};
  if (x.kind === S.ACCESSIBILITY_KIND || x.accessibility === true) return 'accessibility';
  return tierInfo(x.tier).remoteControl ? 'remote-control' : 'context';
}

function findTool(db, id) {
  const ix = indexOf(db);
  return ix.tools.find((tool) => tool.id === id) || null;
}

// Counts for the screens, always worked out from the list itself: never type
// "189 tools" into a page.
function countTools(db) {
  const ix = indexOf(db);
  const byTier = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const tool of ix.tools) byTier[tool.tier] = (byTier[tool.tier] || 0) + 1;
  const remoteControl = byTier[1] + byTier[2] + byTier[3];
  return { total: ix.tools.length, remoteControl, context: byTier[4], byTier };
}

// The stronger of several results for the same thing (say identifyService on
// the service and identifyFile on its program). Weak and empty results lose.
function strongest(results) {
  let best = noMatch();
  for (const r of results || []) {
    if (!r || !r.tool) continue;
    const a = (RANK[r.level] || 0) + (r.disguised ? 0.5 : 0);
    const b = (RANK[best.level] || 0) + (best.disguised ? 0.5 : 0);
    if (a > b) best = r;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function sigReason(status) {
  if (status === 'NotSigned') return 'unsigned';
  if (status === 'NotChecked' || status === 'CheckFailed' || status == null || status === '') return 'signature-not-checked';
  return 'signature-not-valid';   // HashMismatch, NotTrusted, UnknownError, Incompatible, NotSupportedFileFormat
}

// The file name as it was given (case kept), for the lure test.
function originalLeaf(f) {
  const src = typeof f.name === 'string' && f.name ? f.name : typeof f.path === 'string' ? f.path : '';
  return src.replace(/^.*[\\/]/, '');
}

// Words of a file name: "GoogleMeetSetup.exe" gives google, meet, setup;
// "GoToMeeting.exe" gives go, to, meeting (so it is not "meet").
function nameWords(fileName) {
  const stem = fileName.replace(/\.[a-z0-9]{1,5}$/i, '');
  return stem.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
}

// Evidence per tool for one file.
function fileEvidence(ix, facts) {
  const ev = new Map();
  const at = (t) => { let e = ev.get(t); if (!e) { e = { signer: null, product: false, ofn: false, name: null, folder: false, company: false }; ev.set(t, e); } return e; };

  const path = lowerPath(facts.path);
  const rawName = typeof facts.name === 'string' && facts.name ? leafName(facts.name) : leafName(facts.path);
  const names = rawName ? Array.from(new Set([rawName, withoutCopySuffix(rawName)])) : [];

  for (const n of names) {
    for (const t of ix.exe.get(n) || []) at(t).name = 'exact';
    for (const t of ix.exeWeak.get(n) || []) { const e = at(t); if (!e.name) e.name = 'generic'; }
    if (!ix.genericExe.has(n)) for (const g of ix.globs) if (g.re.test(n)) { const e = at(g.t); if (e.name !== 'exact') e.name = 'pattern'; }
  }
  if (path) for (const f of ix.folders) if (f.re ? f.re.test(path) : path.includes(f.frag)) at(f.t).folder = true;

  const ofn = typeof facts.originalFilename === 'string' ? facts.originalFilename.trim().toLowerCase() : '';
  if (ofn) for (const t of ix.ofn.get(ofn) || []) at(t).ofn = true;
  for (const text of [facts.product, facts.description]) {
    const p = fold(text);
    if (p) for (const t of ix.product.get(p) || []) at(t).product = true;
  }
  const co = key(facts.company);
  if (co) for (const t of ix.company.get(co) || []) at(t).company = true;

  const valid = facts.sigStatus === 'Valid';
  const sKey = valid ? key(signerOf(facts)) : '';
  if (sKey) for (const s of signersFor(ix, sKey)) at(s.t).signer = s.kind;

  return { ev, valid, sKey };
}

function secondFacts(e) {
  const out = [];
  if (e.product) out.push('product-name');
  if (e.ofn) out.push('original-file-name');
  if (e.name === 'exact') out.push('file-name'); else if (e.name === 'pattern') out.push('file-name-pattern'); else if (e.name === 'generic') out.push('file-name-generic');
  if (e.folder) out.push('folder');
  return out;
}

// One tool's level from its evidence, or null when the evidence is nothing.
function judge(ix, t, e, ctx) {
  const second = secondFacts(e);
  if (ctx.valid && e.signer === 'only') return { level: 'certain', reasons: ['signer-only'].concat(second) };
  if (ctx.valid && e.signer === 'shared') {
    if (second.length) return { level: 'certain', reasons: ['signer-shared'].concat(second) };
    return ix.broad.has(ctx.sKey) ? null : { level: 'weak', reasons: ['signer-shared', 'nothing-else-agrees'] };
  }
  if (ctx.valid && e.signer === 'weak') {
    return second.length
      ? { level: 'strong', reasons: ['signer-unverified'].concat(second) }
      : { level: 'weak', reasons: ['signer-unverified', 'nothing-else-agrees'] };
  }

  // No listed signer agrees: version details and names only.
  const named = e.name === 'exact' || e.name === 'pattern';
  const reasons = [];
  let level = null;
  if (e.product || e.ofn) level = 'strong';
  else if ((named || e.folder) && e.company) level = 'strong';
  else if (named || e.folder) level = 'likely';
  else if (e.company) level = 'weak';
  if (!level) return null;                               // a generic name alone is nothing
  if (e.product) reasons.push('product-name');
  if (e.ofn) reasons.push('original-file-name');
  if (e.name === 'exact') reasons.push('file-name'); else if (e.name === 'pattern') reasons.push('file-name-pattern');
  if (e.folder) reasons.push('folder');
  if (e.company) reasons.push('company');
  if (ctx.valid) { if (ctx.sKey && ix.hasSigners[t]) reasons.push('signer-not-listed'); } else reasons.push(sigReason(ctx.sigStatus));
  return { level, reasons };
}

function factCount(e) {
  return (e.signer ? 2 : 0) + (e.product ? 1 : 0) + (e.ofn ? 1 : 0) + (e.name === 'exact' ? 1.5 : e.name === 'pattern' ? 1 : e.name === 'generic' ? 0.25 : 0) + (e.folder ? 1 : 0) + (e.company ? 0.5 : 0);
}

/**
 * Which tool is this file?
 * @param {object} facts  a quick.processes or remote.files row, or any object with:
 *   path or name, company, product, description, originalFilename,
 *   sigStatus (schema.SIG_STATUSES), signerName, signerSubject, isOsBinary
 * @param {object} db     the parsed rmm-db.json
 */
function identifyFile(facts, db) {
  const ix = indexOf(db);
  const f = facts && typeof facts === 'object' ? facts : {};
  const { ev, valid, sKey } = fileEvidence(ix, f);
  const ctx = { valid, sKey, sigStatus: f.sigStatus };

  // Windows' own files and files signed by a broad signer (Microsoft, Google):
  // only tools that list that signer may match (dwm.exe is not Teramind,
  // WebView2 inside a tool's folder is not the tool).
  const microsoft = f.isOsBinary === true || (valid && ix.broad.has(sKey));

  const judged = [];
  for (const [t, e] of ev) {
    if (microsoft && !e.signer) continue;
    const j = judge(ix, t, e, ctx);
    if (j) judged.push({ t, e, level: j.level, reasons: j.reasons, score: RANK[j.level] * 100 + factCount(e) * 10 - ix.tools[t].tier });
  }
  if (!judged.length) return noMatch();
  judged.sort((a, b) => b.score - a.score || a.t - b.t);
  let best = judged[0];

  // Name and signer disagree: validly signed by a remote-control tool's maker,
  // but the name or the version details belong to some OTHER program on the
  // list, or the name carries a meeting app's name. The signer wins and the
  // claim is recorded. A name the signer's own tool also uses is no claim.
  let claim = null;
  let winner = null;
  if (valid && !microsoft) {
    const bySigner = judged.filter((j) => (j.e.signer === 'only' || j.e.signer === 'shared') && tierInfo(ix.tools[j.t].tier).remoteControl);
    if (bySigner.length) {
      const signerTools = new Set(signersFor(ix, sKey).map((s) => s.t));
      const ownName = bySigner.some((j) => j.e.name);
      const ownDetails = bySigner.some((j) => j.e.product || j.e.ofn);
      for (const j of judged) {
        if (signerTools.has(j.t)) continue;
        const byName = !ownName && (j.e.name === 'exact' || j.e.name === 'pattern');
        const byDetails = !ownDetails && (j.e.product || j.e.ofn);
        if (byName || byDetails) { claim = j.t; break; }
      }
      if (claim === null && !ownName) {
        for (const w of nameWords(originalLeaf(f))) {
          const t = (ix.lures.get(w) || []).find((x) => !signerTools.has(x));
          if (t !== undefined) { claim = t; break; }
        }
      }
      if (claim !== null) winner = bySigner[0];
    }
  }
  if (winner) best = winner;

  const others = judged
    .filter((j) => j !== best && j.level === best.level && j.t !== claim)
    .slice(0, 5).map((j) => ({ tool: ix.tools[j.t].id, level: j.level }));
  const reasons = winner ? best.reasons.concat('name-signer-disagree') : best.reasons;
  return result(ix, best.t, best.level, reasons, { others, disguised: !!winner, claimsToBe: winner ? ix.tools[claim].id : null });
}

/**
 * Which tool does this file NAME belong to, when the file itself has gone
 * (Prefetch, BAM, a Program Compatibility record)? Never better than 'likely'.
 * @param {string} name  a file name or path, any case
 * @param {object} db
 * @param {{nameCut?: boolean}} [opts]  nameCut: Prefetch cut the name at 29 characters
 */
function identifyName(name, db, opts) {
  const ix = indexOf(db);
  const n = withoutCopySuffix(leafName(name));
  if (!n) return noMatch();
  const cut = !!(opts && opts.nameCut) && n.length >= 29;
  const hits = [];
  if (cut) {
    for (const [full, tools] of ix.exe) if (full.length >= n.length && full.startsWith(n)) for (const t of tools) hits.push({ t, how: 'file-name' });
  } else {
    for (const t of ix.exe.get(n) || []) hits.push({ t, how: 'file-name' });
    if (!hits.length && !ix.genericExe.has(n)) for (const g of ix.globs) if (g.re.test(n)) hits.push({ t: g.t, how: 'file-name-pattern' });
  }
  if (!hits.length) return noMatch();
  hits.sort((a, b) => ix.tools[a.t].tier - ix.tools[b.t].tier || a.t - b.t);
  const best = hits[0];
  const others = hits.slice(1, 6).filter((h) => h.t !== best.t).map((h) => ({ tool: ix.tools[h.t].id, level: 'likely' }));
  return result(ix, best.t, 'likely', cut ? [best.how, 'name-cut-29'] : [best.how], { others });
}

// ---------------------------------------------------------------------------
// Services and installed-programs entries
// ---------------------------------------------------------------------------

/**
 * Which tool is this service? An exact, non-generic service name is 'strong';
 * the program's name or folder alone is 'likely'. When the program's file
 * facts are to hand, also call identifyFile on them and keep strongest().
 * @param {{name?: string, displayName?: string|null, exePath?: string|null}} row
 */
function identifyService(row, db) {
  const ix = indexOf(db);
  const r = row && typeof row === 'object' ? row : {};
  const byTool = new Map();
  const add = (t, reason) => { const cur = byTool.get(t) || []; if (!cur.includes(reason)) cur.push(reason); byTool.set(t, cur); };

  for (const text of [r.name, r.displayName]) {
    if (typeof text !== 'string' || !text.trim()) continue;
    const lower = text.trim().toLowerCase();
    if (ix.genericServices.has(fold(lower))) continue;
    for (const t of ix.services.get(lower) || []) add(t, 'service-name');
    for (const g of ix.serviceGlobs) if (g.re.test(lower)) add(g.t, 'service-name');
  }
  if (typeof r.exePath === 'string' && r.exePath) {
    const { ev } = fileEvidence(ix, { path: r.exePath });
    for (const [t, e] of ev) {
      if (e.name === 'exact') add(t, 'file-name'); else if (e.name === 'pattern') add(t, 'file-name-pattern');
      if (e.folder) add(t, 'folder');
    }
  }
  return pickByReasons(ix, byTool, (reasons) => (reasons.includes('service-name') ? 'strong' : 'likely'));
}

// "TeamViewer 15", "UltraViewer version 6.6", "AnyDesk (64-bit)": a tool's own
// name followed only by version words. "Radmin VPN" is NOT Radmin.
const VERSION_WORD = /^(?:v|ver|version|x64|x86|64|32|bit|\d+)$/;

/**
 * Which tool is this installed-programs entry? A listed entry is 'strong'.
 * An entry that simply carries the tool's name is 'likely', or 'strong' when
 * its publisher is one of the tool's makers. A publisher alone is 'weak'.
 * @param {{keyName?: string, displayName?: string, publisher?: string|null, installLocation?: string|null}} row
 */
function identifyUninstall(row, db) {
  const ix = indexOf(db);
  const r = row && typeof row === 'object' ? row : {};
  const byTool = new Map();
  const add = (t, reason) => { const cur = byTool.get(t) || []; if (!cur.includes(reason)) cur.push(reason); byTool.set(t, cur); };

  for (const text of [r.keyName, r.displayName]) {
    if (typeof text !== 'string' || !text.trim()) continue;
    const lower = text.trim().toLowerCase();
    for (const t of ix.uninstall.get(lower) || []) add(t, 'uninstall-entry');
    for (const g of ix.uninstallGlobs) if (g.re.test(lower)) add(g.t, 'uninstall-entry');
  }
  const words = fold(r.displayName).split(' ').filter(Boolean);
  if (words.length) {
    for (const n of ix.names) {
      if (n.k.length < 5 || n.words.length > words.length) continue;
      if (!n.words.every((w, i) => words[i] === w)) continue;
      if (!words.slice(n.words.length).every((w) => VERSION_WORD.test(w))) continue;
      // A name that is an everyday word ("Level") is not enough on its own.
      add(n.t, ix.everyday.has(n.k) ? 'uninstall-name-everyday' : 'uninstall-name');
    }
  }
  // A broad publisher (Microsoft, Google) publishes so much that its name
  // says nothing: Google Chrome is not Chrome Remote Desktop (FP-03).
  const pub = key(r.publisher);
  if (pub && !ix.broad.has(pub)) {
    for (const s of signersFor(ix, pub)) add(s.t, 'publisher');
    for (const t of ix.company.get(pub) || []) add(t, 'publisher');
  }
  if (typeof r.installLocation === 'string' && r.installLocation) {
    const path = withEndSlash(lowerPath(r.installLocation));
    for (const f of ix.folders) if (f.re ? f.re.test(path) : path.includes(f.frag)) add(f.t, 'folder');
  }
  return pickByReasons(ix, byTool, (reasons) => {
    if (reasons.includes('uninstall-entry')) return 'strong';
    const backed = reasons.includes('publisher') || reasons.includes('folder');
    if (reasons.includes('uninstall-name')) return reasons.includes('publisher') ? 'strong' : 'likely';
    if (reasons.includes('uninstall-name-everyday')) return reasons.includes('publisher') ? 'strong' : backed ? 'likely' : 'weak';
    if (reasons.includes('folder')) return 'likely';
    return 'weak';                                        // publisher only: Uranium Backup is not Supremo
  });
}

function pickByReasons(ix, byTool, levelOf) {
  const judged = [];
  for (const [t, reasons] of byTool) {
    const level = levelOf(reasons);
    judged.push({ t, reasons, level, score: RANK[level] * 100 + reasons.length * 10 - ix.tools[t].tier });
  }
  if (!judged.length) return noMatch();
  judged.sort((a, b) => b.score - a.score || a.t - b.t);
  const best = judged[0];
  const others = judged.slice(1).filter((j) => j.level === best.level).slice(0, 5).map((j) => ({ tool: ix.tools[j.t].id, level: j.level }));
  return result(ix, best.t, best.level, best.reasons, { others });
}

// ---------------------------------------------------------------------------
// The technician's free-text box
// ---------------------------------------------------------------------------

// Edit distance with swaps of neighbouring letters counted once, stopping
// early when it passes `max`.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}

// Tidy what was typed: text only (an object is not turned into "[object
// Object]"), width and compatibility forms folded (full-width letters become
// ordinary ones), control and direction-override characters removed, cut to
// the contract's length on a whole character.
function cleanTypedName(text) {
  if (typeof text !== 'string' && typeof text !== 'number') return '';
  const tidy = String(text).normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim();
  let out = '';
  for (const ch of tidy) {                               // by whole character: never half an emoji
    if (out.length + ch.length > S.TOOL_NAME_MAX) break;
    out += ch;
  }
  // A lone half of a surrogate pair (typed that way) is not text.
  return out.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').trim();
}

/**
 * What the customer remembers the program being called, as typed.
 * Finds tools by exact name, start of the name ("supr" finds Supremo), a word
 * inside the name, or a near miss ("suprimo", "any desk", "team veiwer").
 * Always returns the cleaned text as `keyword`, match or not, so the scan can
 * still look for it as a literal word (pass it as collectorEnv's toolName;
 * never build a command line or a regular expression from it).
 * @returns {{text: string, keyword: string, matched: boolean, best: object|null, matches: object[]}}
 */
function matchTypedName(text, db) {
  const ix = indexOf(db);
  const known = (tool) => (typeof tool.evidence === 'string' && tool.evidence && !/^none/.test(tool.evidence) ? 1 : 0);
  const cleaned = cleanTypedName(text);
  // `keyword` is what may be used to search file names: '' when the text is
  // too short for that ("e" is in almost every file name). `text` is always
  // what was typed, tidied, for showing back.
  const out = { text: cleaned, keyword: S.usableToolName(cleaned) ? cleaned : '', matched: false, best: null, matches: [] };
  const q = key(cleaned);
  if (q.length < 2) return out;
  const qWords = fold(cleaned).split(' ');

  const bestPerTool = new Map();
  const offer = (n, how, score) => {
    const cur = bestPerTool.get(n.t);
    if (!cur || score > cur.score) bestPerTool.set(n.t, { n, how, score });
  };
  for (const n of ix.names) {
    const c = n.k;
    if (q === c) { offer(n, 'exact', 100); continue; }
    if (q.length >= 3 && c.startsWith(q)) { offer(n, 'prefix', 90 - Math.min(9, c.length - q.length)); continue; }
    if (q.length >= 4 && n.words.includes(q)) { offer(n, 'word', 82); continue; }
    if (q.length >= 3 && n.words.some((w) => w.length > q.length && w.startsWith(q))) { offer(n, 'word', 80); continue; }
    if (qWords.length > 1 && c.length >= 5 && qWords.some((w) => w === c)) { offer(n, 'word', 78); continue; }
    if (q.length >= 4 && c.includes(q)) { offer(n, 'contains', 70); continue; }
    if (c.length >= 5 && q.length > c.length && q.includes(c)) { offer(n, 'contains', 65); continue; }
    if (q.length >= 5 && c.length >= 5) {
      const max = q.length <= 7 ? 1 : 2;
      const d = editDistance(q, c, max);
      if (d <= max) { offer(n, 'near', 60 - d * 5); continue; }
      // a slip inside one word of the name: "conectwise" for ConnectWise Control
      if (n.words.some((w) => w.length >= 5 && editDistance(q, w, 1) <= 1)) { offer(n, 'near', 54); continue; }
      // a slip while still typing the start of a longer name: "ultravew" for UltraViewer
      if (c.length > q.length + 1 && [q.length - 1, q.length, q.length + 1].some((len) => editDistance(q, c.slice(0, len), 1) <= 1)) offer(n, 'near', 50);
    }
  }

  const matches = Array.from(bestPerTool.values())
    // equal scores: tools with recorded use in scams first, then by tier, then by name
    .sort((a, b) => b.score - a.score || known(ix.tools[b.n.t]) - known(ix.tools[a.n.t]) || ix.tools[a.n.t].tier - ix.tools[b.n.t].tier || ix.tools[a.n.t].name.localeCompare(ix.tools[b.n.t].name))
    .slice(0, 10)
    .map((m) => {
      const tool = ix.tools[m.n.t];
      const info = tierInfo(tool.tier);
      const accessibility = tool.kind === S.ACCESSIBILITY_KIND;
      return {
        tool: tool.id, name: tool.name, tier: tool.tier, kind: tool.kind,
        matchedOn: m.n.text, how: m.how, score: m.score,
        remoteControl: info.remoteControl && !accessibility, accessibility,
      };
    });
  out.matches = matches;
  out.best = matches[0] || null;
  out.matched = matches.length > 0;
  return out;
}

// ---------------------------------------------------------------------------
// Checking the list itself
// ---------------------------------------------------------------------------

// Fields the matcher does not read yet. They are kept because a later slice
// will (Store apps, browser extensions): never count them as "can be matched".
const UNREAD_FIELDS = ['appx', 'ext'];
const TOOL_FIELDS = ['id', 'name', 'aliases', 'tier', 'kind', 'exe', 'exeGlob', 'exeWeak', 'ofn', 'product', 'company',
  'signers', 'signersShared', 'signersWeak', 'signerNote', 'folders', 'services', 'uninstall', 'appx', 'ext', 'lure',
  'evidence', 'verify', 'note', 'ownerCheck', 'source', 'dated'];
const LIST_FIELDS = ['aliases', 'exe', 'exeGlob', 'exeWeak', 'ofn', 'product', 'company', 'signers', 'signersShared', 'signersWeak',
  'folders', 'services', 'uninstall', 'appx', 'ext', 'lure', 'verify'];

/**
 * Problems with a tool list ([] = sound). Run by the tests on the shipped
 * file, and worth running on any refreshed list before it replaces it.
 */
function checkDb(db) {
  const problems = [];
  if (!db || typeof db !== 'object' || !Array.isArray(db.tools)) return ['the tool list has no "tools" array'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(db.dated))) problems.push('dated: must be a date, YYYY-MM-DD');
  for (const f of ['genericExe', 'genericServices', 'broadSigners']) if (!Array.isArray(db[f]) || db[f].some((x) => typeof x !== 'string' || !x)) problems.push(f + ': must be a list of text');
  if (db.everydayNames !== undefined && (!Array.isArray(db.everydayNames) || db.everydayNames.some((x) => typeof x !== 'string' || !x))) problems.push('everydayNames: must be a list of text');
  const exeOwner = new Map();
  const generic = new Set(list(db.genericExe).map((s) => s.toLowerCase()));
  const genericServices = new Set(list(db.genericServices).map(fold));
  const ids = new Set();
  const onlySigner = new Map();
  db.tools.forEach((tool, i) => {
    const where = 'tools[' + i + '] ' + (tool && tool.id ? tool.id : '?');
    if (!tool || typeof tool !== 'object') { problems.push(where + ': not an object'); return; }
    for (const k of Object.keys(tool)) if (!TOOL_FIELDS.includes(k)) problems.push(where + ': unexpected field ' + k);
    if (typeof tool.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tool.id)) problems.push(where + ': id must be lower-case words joined by hyphens');
    else if (ids.has(tool.id)) problems.push(where + ': id is used twice'); else ids.add(tool.id);
    if (typeof tool.name !== 'string' || !tool.name.trim()) problems.push(where + ': name is missing');
    if (![1, 2, 3, 4].includes(tool.tier)) problems.push(where + ': tier must be 1 to 4');
    if (typeof tool.kind !== 'string' || !tool.kind) problems.push(where + ': kind is missing');
    if (tool.kind === S.ACCESSIBILITY_KIND && tool.tier !== 4) problems.push(where + ': accessibility software must be tier 4');
    if (tool.dated !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(tool.dated))) problems.push(where + ': dated must be YYYY-MM-DD');
    for (const f of LIST_FIELDS) {
      if (tool[f] === undefined) continue;
      if (!Array.isArray(tool[f]) || !tool[f].length || tool[f].some((x) => typeof x !== 'string' || !x.trim())) problems.push(where + ': ' + f + ' must be a list of text with at least one entry');
    }
    for (const n of list(tool.exe)) {
      if (n !== n.toLowerCase()) problems.push(where + ': exe names must be lower case (' + n + ')');
      if (generic.has(n.toLowerCase())) problems.push(where + ': generic file name in exe (' + n + ')');
      if (n.includes('*')) problems.push(where + ': pattern in exe, belongs in exeGlob (' + n + ')');
      // One file name must not identify two tools: the lower tier would win by accident.
      const k = n.toLowerCase();
      if (exeOwner.has(k) && exeOwner.get(k) !== tool.id) problems.push(where + ': exe name is also on ' + exeOwner.get(k) + ' (' + n + ')');
      else exeOwner.set(k, tool.id);
    }
    for (const g of list(tool.exeGlob)) {
      if (g.replace(/\.[a-z0-9]+$/i, '').replace(/\*/g, '').length < 6) problems.push(where + ': pattern has fewer than 6 fixed characters (' + g + ')');
    }
    for (const n of list(tool.services)) if (genericServices.has(fold(n))) problems.push(where + ': generic service name (' + n + ')');
    for (const f of list(tool.folders)) {
      const fixed = f.replace(/[\\*]/g, '').length;
      const whole = f.startsWith('\\') && f.endsWith('\\');    // a whole folder name, not part of one
      if (fixed < (whole ? 4 : 6)) problems.push(where + ': folder fragment is too short (' + f + ')');
    }
    for (const fld of ['signers', 'signersShared', 'signersWeak']) for (const n of list(tool[fld])) {
      if (/^sha256:/i.test(n.trim()) && !HASHED_SIGNER.test(n.trim())) problems.push(where + ': a hashed signer must be "sha256:" and 64 lower-case hex characters');
    }
    for (const n of list(tool.signers)) {
      const k = signerIndexKey(n);
      if (onlySigner.has(k) && onlySigner.get(k) !== tool.id) problems.push(where + ': signer is marked as signing only one tool but is on two (' + n + ', also ' + onlySigner.get(k) + ')');
      onlySigner.set(k, tool.id);
    }
    // Something the matcher really reads (not appx or ext: UNREAD_FIELDS).
    const hasIndicator = ['exe', 'exeGlob', 'ofn', 'product', 'signers', 'signersShared', 'folders', 'services', 'uninstall']
      .some((f) => list(tool[f]).length > 0);
    if (!hasIndicator) problems.push(where + ': nothing the matcher can find this tool by');
  });
  // a signer that signs only one tool must not also sit on another tool's shared list
  db.tools.forEach((tool) => {
    for (const f of ['signersShared', 'signersWeak']) for (const n of list(tool[f])) {
      const owner = onlySigner.get(signerIndexKey(n));
      if (owner && owner !== tool.id) problems.push('tools ' + tool.id + ': ' + f + ' holds a signer that ' + owner + ' claims as its own (' + n + ')');
    }
  });
  return problems;
}

module.exports = {
  LEVELS, REASONS, MICROSOFT_SIGNERS,
  // normalising
  fold, key, signerKey, signerOf, hashSigner,
  // identity
  identifyFile, identifyName, identifyService, identifyUninstall, strongest,
  // the free-text box
  matchTypedName,
  // the list
  findTool, countTools, wording, checkDb, UNREAD_FIELDS,
};
