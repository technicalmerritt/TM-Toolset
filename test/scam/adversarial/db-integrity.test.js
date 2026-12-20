'use strict';

// Adversarial: the remote-tool list itself (rmm-db.json).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const I = require('../../../src/main/scam/identify.js');
const S = require('../../../src/main/scam/schema.js');
const file = path.join(__dirname, '..', '..', '..', 'src', 'main', 'scam', 'rmm-db.json');
const raw = fs.readFileSync(file, 'utf8');
const db = JSON.parse(raw);

test('DB-P1 the file is plain ASCII, passes its own checks, and the tier counts are as recorded', () => {
  assert.equal(/[^\x00-\x7f]/.test(raw), false);
  assert.deepEqual(I.checkDb(db), []);
  const c = I.countTools(db);
  // 281 at review. DB-01/DB-02 took out RDPView (tier 4): its only identifier was
  // DameWare's dwrcs.exe, so it could never be told apart from DameWare.
  assert.equal(c.total, 280);
  assert.deepEqual([c.byTier[1], c.byTier[2], c.byTier[3], c.byTier[4]], [67, 49, 64, 100]);
  assert.equal(c.remoteControl, 180);
  assert.equal(c.context, 100);
});

test('DB-P2 no two tools share an id, a name or an alias', () => {
  const ids = db.tools.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  const seen = new Map();
  for (const t of db.tools) for (const n of [t.name].concat(t.aliases || [])) {
    const k = I.key(n);
    assert.ok(!seen.has(k) || seen.get(k) === t.id, '"' + n + '" is in ' + t.id + ' and ' + seen.get(k));
    seen.set(k, t.id);
  }
});

test('DB-P3 no generic, never-match exe name is left as an identifier', () => {
  const generic = new Set(db.genericExe.map((e) => e.toLowerCase()));
  assert.ok(generic.has('putty.exe') || !db.tools.some((t) => (t.exe || []).includes('putty.exe')));
  for (const t of db.tools) {
    for (const e of (t.exe || [])) assert.equal(generic.has(e.toLowerCase()), false, t.id + ' lists generic ' + e);
    for (const e of (t.ofn || [])) assert.equal(generic.has(e.toLowerCase()), false, t.id + ' lists generic original file name ' + e);
  }
  for (const e of db.genericExe) assert.equal(I.identifyName(e, db).finding, false, e);
});

test('DB-P4 every tool-log artefact and probe in the contract points at a tool in the list', () => {
  const ids = new Set(db.tools.map((t) => t.id));
  for (const [k, a] of Object.entries(S.TOOLLOG_ARTEFACTS)) assert.ok(ids.has(a.tool), k + ' -> ' + a.tool);
  for (const t of S.TOOLLOG_TOOLS) assert.ok(ids.has(t), t);
});

test('DB-01 one exe name does not identify two different tools', () => {
  const owner = new Map();
  const clashes = [];
  for (const t of db.tools) for (const e of (t.exe || [])) {
    const k = e.toLowerCase();
    if (owner.has(k) && owner.get(k).id !== t.id) clashes.push(k + ': ' + owner.get(k).id + ' (tier ' + owner.get(k).tier + ') and ' + t.id + ' (tier ' + t.tier + ')');
    else owner.set(k, t);
  }
  assert.deepEqual(clashes, []);
});

test('DB-02 every tool has at least one thing the matcher can find it by', () => {
  const fields = ['exe', 'exeGlob', 'ofn', 'product', 'signers', 'signersShared', 'folders', 'services', 'uninstall'];
  const none = db.tools.filter((t) => !fields.some((f) => (t[f] || []).length)).map((t) => t.id + ' (tier ' + t.tier + ')');
  assert.deepEqual(none, []);
});

test('DB-03 signer lists hold company names, not private individuals\' names (the repository is public)', () => {
  // Code-signing certificates issued to a person carry that person's legal name.
  const people = ['Honcharuk Yuriy', 'Yurii Honcharuk', 'Maicon Luis Ferreira', 'IP Ter-Osipov Aleksey Vladimirovich', 'Christopher West', 'David Sparer', 'Open Source Developer, Dimitrij Gorodeckij', 'Markus Schmidt'];
  const found = [];
  for (const t of db.tools) for (const f of ['signers', 'signersShared', 'signersWeak']) for (const s of (t[f] || [])) if (people.includes(s)) found.push(t.id + '.' + f + ': ' + s);
  assert.deepEqual(found, [], 'a decision for the owner: these are public certificate names from LOLRMM, but they are named people');
});

test('DB-04 a tool is never recognised from a one-word everyday name alone', () => {
  const everyday = ['level', 'connect', 'access', 'remote', 'control', 'support', 'viewer', 'helper', 'desktop', 'screen', 'share', 'meeting', 'manager', 'agent', 'client', 'server', 'service', 'update', 'setup', 'pilot', 'splash', 'beam'];
  const hits = [];
  for (const w of everyday) {
    const r = I.identifyUninstall({ keyName: w, displayName: w[0].toUpperCase() + w.slice(1), publisher: 'Someone Else Ltd', installLocation: null }, db);
    if (r.finding) hits.push(w + ' -> ' + r.tool + ' (' + r.level + ')');
  }
  assert.deepEqual(hits, []);
});
