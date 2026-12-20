'use strict';

// Adversarial: what the technician types as "the name the customer remembers".

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers.js');
const I = require('../../../src/main/scam/identify.js');
const db = require('../../../src/main/scam/rmm-db.json');
const { S, d, file, signed, scan, LATER, DL, SID, PROFILE, SINCE } = H;

const envFor = (toolName) => S.collectorEnv({ sinceUtc: SINCE, profileSid: SID, profilePath: PROFILE, toolName });

test('TN-P1 empty, tiny, huge, regex-looking and wrong-typed names never throw; the keyword always fits the collector', () => {
  const inputs = ['', ' ', 'a', 'ab', 'x'.repeat(5000), '.*', '(', '[a-z]+', '\\', '^any$', 'any|desk', '$(calc)', '`calc`', '"; calc; "', null, undefined, 0, {}, [], ['supremo'],
    'SUPREMO\n\r\tx', 'supremo\u0000', '   supremo   ', '\uff33\uff55\uff50\uff52\uff45\uff4d\uff4f', 'a\u0301'.repeat(40), '\ud83d\ude00\ud83d\ude00\ud83d\ude00', '\u202Eomerpus', "any'desk", 'any"desk'];
  for (const t of inputs) {
    let r;
    assert.doesNotThrow(() => { r = I.matchTypedName(t, db); }, String(JSON.stringify(t)).slice(0, 30));
    assert.equal(typeof r.keyword, 'string');
    assert.ok(r.keyword.length <= S.TOOL_NAME_MAX);
    assert.doesNotMatch(r.keyword, /[\u0000-\u001f]/);
    assert.doesNotThrow(() => envFor(r.keyword));
    assert.match(Object.values(envFor(r.keyword))[0], /^[\x20-\x7e]*$/, 'what crosses to PowerShell is plain ASCII');
  }
});

test('TN-P2 regex characters are text, not patterns', () => {
  for (const t of ['.*', '(', '[a-z]+', '\\', '.', '?', '+', '|']) assert.equal(I.matchTypedName(t, db).matches.length, 0, t);
  assert.equal(I.matchTypedName('supremo.*', db).best.tool, 'supremo');
  assert.equal(I.matchTypedName('teem viewer', db).best.tool, 'teamviewer');
  assert.equal(I.matchTypedName('uranium', db).matched, false, 'Uranium Backup is not Supremo');
});

test('TN-01 a one- or two-letter name is not used to search file names', () => {
  // collect-remote.ps1 (line 1084) and collect-new.ps1 (line 1435) tag every file whose name CONTAINS the
  // text, with no minimum length, and judge.js shows anything tagged "typed-name" as "behaves like remote control".
  const problems = [];
  for (const t of ['e', 'a', 'pc']) {
    const kw = I.matchTypedName(t, db).keyword;
    let crosses = kw.length > 0;
    try { envFor(kw); } catch (e) { crosses = false; }
    if (!crosses) continue;
    const r = scan({ 'newprog.files': [file(DL + 'ChromeSetup.exe', ['user-writable', 'typed-name'], signed('Google LLC', { product: 'Google Chrome Installer' }), [d(LATER, 'file-created')])] }, { typedName: t });
    const row = r.findings.find((f) => f.kind === 'new-program');
    if (row && row.group === 'acts-like-remote-control') problems.push(JSON.stringify(t) + ' crosses to the collector as the search text, and ChromeSetup.exe then reads "' + row.group + '", severity ' + row.severity);
  }
  assert.deepEqual(problems, []);
});

test('TN-02 the keyword is tidy text: no object dumps, no direction-override characters, no half characters, folded width', () => {
  const problems = [];
  if (I.matchTypedName({}, db).keyword === '[object Object]') problems.push('an object becomes the search text "[object Object]"');
  if (/[\u202a-\u202e\u2066-\u2069\u200b-\u200f]/.test(I.matchTypedName('\u202Eomerpus', db).keyword)) problems.push('a right-to-left override character is kept in the search text');
  const cut = I.matchTypedName('x'.repeat(59) + '\ud83d\ude00', db).keyword;
  if (/[\ud800-\udbff]$/.test(cut)) problems.push('cutting to 60 characters leaves half an emoji at the end');
  if (I.matchTypedName('\uff33\uff55\uff50\uff52\uff45\uff4d\uff4f', db).keyword !== 'Supremo') problems.push('full-width letters match Supremo in the list but are sent to the collector unfolded, where they match no file name');
  assert.deepEqual(problems, []);
});
