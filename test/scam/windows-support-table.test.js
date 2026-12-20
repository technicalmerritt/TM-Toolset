'use strict';

// Scam recovery (CR-05): pins the contents of windows-support.json to what
// Microsoft's pages said when they were checked on 2026-12-20 (see
// src/main/scam/windows-support.sources.md). If Microsoft changes a date,
// re-read the pages, change the table and the sources file, then this list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const JS = require('../../src/main/scam/judge-settings.js');
const SUPPORT = require('../../src/main/scam/windows-support.json');

const SOURCES_MD = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'windows-support.sources.md'), 'utf8');
const TODAY = '2026-12-20T10:30:00Z';

// [windows, version, build, last day of updates for Home and Pro]
const VERIFIED = [
  [11, '26H2', 26300, '2028-10-10'],
  [11, '26H1', 28000, '2028-03-14'],
  [11, '25H2', 26200, '2027-10-12'],
  [11, '24H2', 26100, '2026-10-13'],
  [11, '23H2', 22631, '2025-11-11'],
  [11, '22H2', 22621, '2024-10-08'],
  [11, '21H2', 22000, '2023-10-10'],
  [10, '22H2', 19045, '2025-10-14'],
  [10, '21H2', 19044, '2023-06-13'],
  [10, '21H1', 19043, '2022-12-13'],
  [10, '20H2', 19042, '2022-05-10'],
  [10, '2004', 19041, '2021-12-14'],
  [10, '1909', 18363, '2021-05-11'],
  [10, '1903', 18362, '2020-12-08'],
  [10, '1809', 17763, '2020-11-10'],
  [10, '1803', 17134, '2019-11-12'],
  [10, '1709', 16299, '2019-04-09'],
  [10, '1703', 15063, '2018-10-09'],
  [10, '1607', 14393, '2018-04-10'],
  [10, '1511', 10586, '2017-10-10'],
  [10, '1507', 10240, '2017-05-09'],
];

test('windows-support.json: every version, build and end date matches the checked list', () => {
  assert.deepEqual(SUPPORT.versions.map((v) => [v.windows, v.version, v.build, v.endOfUpdates]), VERIFIED);
});

test('windows-support.json: no row is still marked as unchecked', () => {
  for (const v of SUPPORT.versions) {
    assert.equal(v.buildSure, undefined, v.version + ' still carries buildSure');
    assert.doesNotMatch(JSON.stringify(v), /\bOWN\b|from memory/, v.version);
  }
});

test('windows-support.json: each row names a release information page (its build) and a lifecycle page (its date)', () => {
  for (const v of SUPPORT.versions) {
    assert.ok(v.source.includes('Windows ' + v.windows + ' release information (build ' + v.build), v.windows + ' ' + v.version + ': ' + v.source);
    assert.ok(v.source.includes('Windows ' + v.windows + ' Home and Pro (Microsoft Lifecycle)'), v.windows + ' ' + v.version + ': ' + v.source);
  }
});

test('windows-support.json: every source page was read on checkedOn, from Microsoft', () => {
  assert.equal(SUPPORT.checkedOn, '2026-12-20');
  for (const [key, src] of Object.entries(SUPPORT.sources)) {
    assert.equal(src.read, SUPPORT.checkedOn, key);
    assert.match(src.url, /^https:\/\/(learn|www)\.microsoft\.com\//, key);
  }
  assert.deepEqual(Object.keys(SUPPORT.sources).sort(), ['editions', 'esu-faq', 'w10-esu', 'w10-lifecycle', 'w10-release', 'w11-lifecycle', 'w11-release']);
});

test('windows-support.json: Windows 10 22H2 has consumer ESU to 12 October 2027 and no other row has ESU', () => {
  const w10 = SUPPORT.versions.find((v) => v.windows === 10 && v.version === '22H2');
  assert.equal(w10.esu.until, '2027-10-12');
  assert.match(w10.esu.source, /12 October, 2027/);
  assert.match(w10.esu.source, /22H2 Home, Professional, Pro Education or Workstations/);
  assert.match(w10.note, /2028-10-10/, 'the commercial ESU gap is written down');
  assert.deepEqual(SUPPORT.versions.filter((v) => v.esu).map((v) => v.windows + ':' + v.version), ['10:22H2']);
});

test('windows-support.json: only Home and Pro editions are listed', () => {
  assert.deepEqual(SUPPORT.homeProEditions, [
    'Core', 'CoreN', 'CoreSingleLanguage', 'CoreCountrySpecific',
    'Professional', 'ProfessionalN', 'ProfessionalSingleLanguage', 'ProfessionalEducation', 'ProfessionalEducationN',
    'ProfessionalWorkstation', 'ProfessionalWorkstationN',
  ]);
  for (const e of SUPPORT.homeProEditions) assert.match(e, /^(Core|Professional)/, e);
});

test('the sources file lists every row with its build and date', () => {
  for (const [win, version, build, end] of VERIFIED) {
    const row = new RegExp('^\\| ' + win + ' \\| ' + version + ' \\| ' + build + ' \\| ' + end, 'm');
    assert.match(SOURCES_MD, row, win + ' ' + version);
  }
  for (const src of Object.values(SUPPORT.sources)) assert.ok(SOURCES_MD.includes(src.url), src.url);
});

test('windowsSupport on 20 December 2026: what the report says for each build on Home', () => {
  const expect = {
    26300: 'supported', 28000: 'supported', 26200: 'supported', 26100: 'ended', 22631: 'ended', 22621: 'ended', 22000: 'ended',
    19045: 'esu-only', 19044: 'ended', 19043: 'ended', 19042: 'ended', 19041: 'ended', 18363: 'ended', 18362: 'ended',
    17763: 'ended', 17134: 'ended', 16299: 'ended', 15063: 'ended', 14393: 'ended', 10586: 'ended', 10240: 'ended',
  };
  for (const [win, version, build] of VERIFIED) {
    const s = JS.windowsSupport({ build, editionId: 'Core' }, TODAY);
    assert.equal(s.status, expect[build], win + ' ' + version + ': ' + s.sentence);
    assert.equal(s.name, 'Windows ' + win + ' ' + version);
  }
  assert.equal(JS.windowsSupport({ build: 26300, editionId: 'Core' }, TODAY).untilText, 'Security updates for it end on 10 October 2028.');
  assert.equal(JS.windowsSupport({ build: 28000, editionId: 'Core' }, TODAY).untilText, 'Security updates for it end on 14 March 2028.');
  assert.match(JS.windowsSupport({ build: 19045, editionId: 'Professional' }, TODAY).sentence, /14 October 2025\. It still gets them until 12 October 2027 only if it is enrolled/);
});

test('windowsSupport: editions the table does not cover read "could not tell", never "supported"', () => {
  for (const editionId of ['Enterprise', 'EnterpriseS', 'EnterpriseSN', 'IoTEnterprise', 'IoTEnterpriseS', 'Education', 'EducationN', 'CloudEdition', 'ServerRdsh']) {
    for (const build of [26100, 26200, 19044, 19045]) {
      const s = JS.windowsSupport({ build, editionId }, TODAY);
      assert.equal(s.status, 'unknown', editionId + ' ' + build);
      assert.match(s.sentence, /could not tell/);
    }
  }
});

test('windowsSupport: a newer build than the table knows reads "could not tell"', () => {
  for (const build of [26400, 28100, 27000, 22635, 19046]) {
    const s = JS.windowsSupport({ build, editionId: 'Professional' }, TODAY);
    assert.equal(s.status, 'unknown', String(build));
    assert.match(s.sentence, /not in our table \(checked 20 December 2026\)/);
  }
});
