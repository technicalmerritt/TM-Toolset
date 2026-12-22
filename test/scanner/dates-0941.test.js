'use strict';
// 0.94.1: Windows support dates in the Issue Scanner, and the TM Rescue refusal. Made-up PCs.
const test = require('node:test');
const assert = require('node:assert');
const rules = require('../../src/main/scanner/rules');
const scan = require('../../src/main/scanner/scan');
const support = require('../../src/main/scam/windows-support.json');

const NOW = Date.parse('2026-12-22T12:00:00Z');
const life = (caption, buildNumber, now = NOW) => rules
  .evaluate({ system: { caption, buildNumber, isAdmin: true } }, now)
  .findings.filter((f) => f.category === 'System' && /Windows 1[01]/.test(f.title));
const text = (f) => [f.title, f.summary, f.explain, f.recommendation].join(' ');

test('Windows 11 26H2 and 26H1 get their own dates', () => {
  assert.match(text(life('Microsoft Windows 11 Home', 26300)[0]), /security updates until 10 October 2028/);
  assert.match(text(life('Microsoft Windows 11 Enterprise', 26300)[0]), /until 9 October 2029/);
  assert.match(text(life('Microsoft Windows 11 Pro', 28000)[0]), /until 14 March 2028/);
  const f = life('Microsoft Windows 11 Home', 26300, Date.parse('2027-10-20T12:00:00Z'))[0];
  assert.equal(f.severity, 'ok');
});

test('a build not in the table is given no date and is not called out of support', () => {
  for (const b of [26400, 27900, 29500]) {
    const f = life('Microsoft Windows 11 Home', b)[0];
    assert.equal(f.severity, 'info'); // the full scanner update says the dates are not known (0.94.1 said only "Windows 11")
    assert.doesNotMatch(f.title + f.summary, /\b20\d\d-|until \d/);
  }
});

test('older releases keep their dates', () => {
  assert.equal(life('Microsoft Windows 11 Home', 26100)[0].severity, 'warning');
  assert.match(text(life('Microsoft Windows 11 Home', 26200)[0]), /12 October 2027/);
});

test('Windows 10 wording: 22H2 home, 22H2 organisation, older versions', () => {
  const home = text(life('Microsoft Windows 10 Home', 19045)[0]);
  assert.match(home, /until 12 October 2027 only if it is enrolled/);
  assert.doesNotMatch(home, /13 October 2026|home users no longer can|no longer receives/);
  assert.match(text(life('Microsoft Windows 10 Enterprise', 19045)[0]), /organisation has bought.*10 October 2028/);
  assert.match(text(life('Microsoft Windows 10 Home', 19041)[0]), /stopped getting security updates on 14 December 2021/);
});

test('the scanner agrees with the Scam recovery table', () => {
  const s = JSON.stringify(support);
  for (const [b, name] of [[26200, '25H2'], [26300, '26H2'], [28000, '26H1']]) {
    const r = rules.win11Release(b);
    assert.equal(r.name, name);
    assert.ok(s.includes(r.end), name + ' ' + r.end);
  }
  assert.ok(s.includes('2027-10-12'));
});

test('a scan is refused in TM Rescue and allowed in ordinary Windows', async () => {
  const none = () => false;
  assert.equal(scan.winpeRefusal({ platform: 'win32', env: { SystemDrive: 'C:', SystemRoot: 'C:\\Windows' }, exists: none }), null);
  const r = scan.winpeRefusal({ platform: 'win32', env: { SystemDrive: 'X:', SystemRoot: 'X:\\Windows' }, exists: () => true });
  assert.equal(r.code, 'winpe');
  assert.match(r.detail, /Nothing was scanned/);
});
