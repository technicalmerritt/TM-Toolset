'use strict';

// Dated facts about Windows support, as the Issue Scanner states them.
// Run with: node --test test/scanner/
//
// The dates in MICROSOFT below were read from Microsoft's own pages on
// 21 December 2026:
//   - "Windows 11 release information" (learn.microsoft.com/windows/release-health/windows11-release-information):
//     the "Home, Pro, Pro Education, and Pro for Workstations" column and the
//     "Enterprise, Education, IoT Enterprise, and Enterprise multi-session" column
//   - "Windows 11 Enterprise and Education" (learn.microsoft.com/lifecycle/products/windows-11-enterprise-and-education)
//   - "Windows 10 Extended Security Updates" (microsoft.com/en-gb/windows/extended-security-updates):
//     Windows 10 reached end of support on 14 October 2025; ESU is for version
//     22H2; the consumer programme ends on 12 October 2027
//   - "Lifecycle FAQ - Extended Security Updates" (learn.microsoft.com/lifecycle/faq/extended-security-updates):
//     Windows 10 ESU year 3 for organisations ends on 10 October 2028
// The app keeps these dates in three places (the contract keeps all three):
//   src/main/scanner/rules.js           WIN11_RELEASES and the Windows 10 dates
//   src/main/scam/windows-support.json  Scam recovery
//   src/main/bootdrive/bootdrive.js     KNOWN (Boot drive)
// This file fails when rules.js differs from Microsoft's dates above, or when a
// Home and Pro date differs between the three for a build more than one lists.
// No network: when Microsoft changes a date, the tables and this file are
// changed together, by hand, from the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const rules = require(path.join(ROOT, 'src/main/scanner/rules.js'));
const baseline = require(path.join(ROOT, 'src/main/scanner/baseline.js'));
const cards = require(path.join(ROOT, 'src/main/scanner/cards-ipc.js'));
const win11 = require(path.join(ROOT, 'src/main/scanner/win11.js'));
const reportIpc = require(path.join(ROOT, 'src/main/report-ipc.js'));
const reportBuild = require(path.join(ROOT, 'src/renderer/report-build.js'));
const SUPPORT = require(path.join(ROOT, 'src/main/scam/windows-support.json'));

// build: [version, last day for Home and Pro, last day for Enterprise and Education]
const MICROSOFT = {
  22000: ['21H2', '2023-10-10', '2024-10-08'],
  22621: ['22H2', '2024-10-08', '2025-10-14'],
  22631: ['23H2', '2025-11-11', '2026-11-10'],
  26100: ['24H2', '2026-10-13', '2027-10-12'],
  26200: ['25H2', '2027-10-12', '2028-10-10'],
  26300: ['26H2', '2028-10-10', '2029-10-09'],
  28000: ['26H1', '2028-03-14', '2029-03-13'],
};
const WIN10 = { build: 19045, end: '2025-10-14', esuEnd: '2027-10-12', esuOrgEnd: '2028-10-10' };

const at = (ymd, time) => Date.parse(ymd + 'T' + (time || '12:00:00') + 'Z');
const nextDay = (ymd) => new Date(at(ymd, '00:00:00') + 86400000).toISOString().slice(0, 10);
const UK_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const uk = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return `${d} ${UK_MONTHS[m - 1]} ${y}`; };

// A scan of an otherwise healthy PC with this Windows.
function scan(system, over) {
  return Object.assign({
    generatedAt: '2026-12-21T11:00:00Z',
    system: Object.assign({ manufacturer: 'Example', model: 'Laptop 15', serial: '5CG1234ABC', osArch: '64-bit', cpu: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', cpuCores: 4, ramGB: 15.8, tpmVersion: '2.0', tpmPresent: true, secureBoot: true, isAdmin: true }, system),
    volumes: [{ drive: 'C:', label: 'Windows', sizeGB: 476, freeGB: 300, freePct: 63 }],
    physicalDisks: [{ friendlyName: 'Example NVMe 512GB', mediaType: 'SSD', healthStatus: 'Healthy', operational: 'OK', sizeGB: 476, isSystem: true, wearPct: 2, temperatureC: 35 }],
    security: { defenderRTP: true, defenderAV: true, defenderSigAgeDays: 1, avProducts: [{ name: 'Windows Defender', state: 397568 }], firewallDisabled: [], uac: 1, activation: 1 },
    network: { proxyServer: null, autoConfig: null }, events: { kernelPower41: null, diskErrors: null, bugchecks: null },
    startup: [], suspiciousTasks: null, policyHijacks: null, lastHotfix: null, pendingReboot: false,
    defenderExclusions: { paths: [], processes: [], extensions: [], tamperOff: false }, bitlocker: { protection: 'On' }, net: { smb1: false },
  }, over || {});
}
const w11 = (build, extra) => Object.assign({ buildNumber: build, caption: 'Microsoft Windows 11 Home', editionId: 'Core', displayVersion: (MICROSOFT[build] || [''])[0] }, extra || {});
const w10 = (build, extra) => Object.assign({ buildNumber: build, caption: 'Microsoft Windows 10 Home', editionId: 'Core', displayVersion: build === 19045 ? '22H2' : '21H2' }, extra || {});
const lifecycle = (r) => r.findings.find((f) => f.category === 'System' && /Windows 1[01]|past end of support|Long-term servicing/.test(f.title));
const supported = (d, now) => baseline.evaluate(d, { now }).rows.find((x) => x.key === 'supported');
const everyWord = (f) => [f.title, f.summary, f.recommendation, f.explain, f.detail].join(' ');

// ---------------------------------------------------------------------------
// The tables
// ---------------------------------------------------------------------------

test('rules.js holds Microsoft\'s Windows 11 dates, both columns, for every release including 26H2 and 26H1', () => {
  const mine = {};
  for (const r of rules.WIN11_RELEASES) mine[r.build] = [r.name, r.end, r.endLong];
  assert.deepEqual(mine, MICROSOFT);
  assert.equal(rules.WIN11_RELEASES.length, Object.keys(MICROSOFT).length, 'no build listed twice');
  for (const r of rules.WIN11_RELEASES) assert.ok(r.endLong > r.end, r.name + ': Enterprise and Education run longer');
  assert.equal(rules.win11Release(26300).name, '26H2');
  assert.equal(rules.win11Release(28000).name, '26H1');
});

test('rules.js holds Microsoft\'s Windows 10 dates', () => {
  assert.equal(rules.WIN10_ESU_BUILD, WIN10.build);
  assert.equal(rules.WIN10_END, WIN10.end);
  assert.equal(rules.WIN10_ESU_END, WIN10.esuEnd);
  assert.equal(rules.WIN10_ESU_ORG_END, WIN10.esuOrgEnd);
});

test('the three tables agree: the scanner, Scam recovery and Boot drive give the same Home and Pro date for each build', () => {
  // Scam recovery's table.
  let shared = 0;
  for (const v of SUPPORT.versions) {
    if (v.windows === 11) {
      const mine = rules.win11Release(v.build);
      assert.ok(mine, 'Scam recovery lists Windows 11 build ' + v.build + ' and the scanner does not');
      assert.equal(mine.end, v.endOfUpdates, 'Windows 11 ' + v.version + ' (build ' + v.build + '): scanner ' + mine.end + ', Scam recovery ' + v.endOfUpdates);
      assert.equal(mine.name, v.version, 'build ' + v.build);
      shared += 1;
    }
    if (v.windows === 10 && v.build === rules.WIN10_ESU_BUILD) {
      assert.equal(rules.WIN10_END, v.endOfUpdates);
      assert.equal(rules.WIN10_ESU_END, v.esu.until);
      shared += 1;
    }
    // Only 22H2 has Extended Security Updates, in both tables.
    if (v.windows === 10 && v.build !== rules.WIN10_ESU_BUILD) assert.equal(v.esu, undefined, 'build ' + v.build);
  }
  assert.equal(shared, rules.WIN11_RELEASES.length + 1, 'every scanner build is in Scam recovery\'s table too');
  // Boot drive's table: not exported, so it is read from the source.
  const src = fs.readFileSync(path.join(ROOT, 'src/main/bootdrive/bootdrive.js'), 'utf8');
  const block = /const KNOWN = \[([\s\S]*?)\n\];/.exec(src);
  assert.ok(block, 'KNOWN was not found in bootdrive.js');
  const known = [];
  const re = /\{\s*os:\s*(\d+),\s*build:\s*(\d+),\s*version:\s*'([^']+)',\s*end:\s*'(\d{4}-\d{2}-\d{2})'/g;
  for (let m = re.exec(block[1]); m; m = re.exec(block[1])) known.push({ os: Number(m[1]), build: Number(m[2]), version: m[3], end: m[4] });
  assert.ok(known.length >= 8, 'read ' + known.length + ' rows from KNOWN');
  let both = 0;
  for (const k of known) {
    if (k.os === 11) {
      const mine = rules.win11Release(k.build);
      assert.ok(mine, 'Boot drive lists Windows 11 build ' + k.build + ' and the scanner does not');
      assert.equal(mine.end, k.end, 'Windows 11 ' + k.version + ' (build ' + k.build + '): scanner ' + mine.end + ', Boot drive ' + k.end);
      assert.equal(mine.name, k.version, 'build ' + k.build);
      both += 1;
    }
    if (k.os === 10 && k.build === rules.WIN10_ESU_BUILD) { assert.equal(rules.WIN10_END, k.end); both += 1; }
    const scamRow = SUPPORT.versions.find((v) => v.build === k.build && v.windows === k.os);
    if (scamRow) assert.equal(scamRow.endOfUpdates, k.end, 'build ' + k.build + ': Scam recovery ' + scamRow.endOfUpdates + ', Boot drive ' + k.end);
  }
  assert.equal(both, rules.WIN11_RELEASES.length + 1, 'every scanner build is in Boot drive\'s table too');
});

// ---------------------------------------------------------------------------
// Windows 11: each release, each column, on its last day and the day after
// ---------------------------------------------------------------------------

test('every Windows 11 release: supported on Microsoft\'s last day and out of support the day after, for both columns', () => {
  const editions = [
    [{ editionId: 'Core', caption: 'Microsoft Windows 11 Home' }, 1],
    [{ editionId: 'Professional', caption: 'Microsoft Windows 11 Pro' }, 1],
    [{ editionId: 'ProfessionalEducation', caption: 'Microsoft Windows 11 Pro Education' }, 1],
    [{ editionId: 'ProfessionalWorkstation', caption: 'Microsoft Windows 11 Pro for Workstations' }, 1],
    [{ editionId: 'Enterprise', caption: 'Microsoft Windows 11 Enterprise' }, 2],
    [{ editionId: 'Education', caption: 'Microsoft Windows 11 Education' }, 2],
    [{ editionId: 'IoTEnterprise', caption: 'Microsoft Windows 11 IoT Enterprise' }, 2],
    [{ editionId: 'ServerRdsh', caption: 'Microsoft Windows 11 Enterprise multi-session' }, 2],
  ];
  for (const build of Object.keys(MICROSOFT).map(Number)) {
    for (const [ed, col] of editions) {
      // "IoT Enterprise edition is not supported on Windows 11, version 26H1"
      // (Microsoft's release information page, read 22 December 2026): no date.
      if (build === 28000 && ed.editionId === 'IoTEnterprise') {
        const s = rules.windowsSupport(scan(w11(build, ed)).system, NOW);
        assert.deepEqual([s.status, s.why, s.end], ['unknown', 'edition', '']);
        continue;
      }
      const end = MICROSOFT[build][col];
      const label = `Windows 11 ${MICROSOFT[build][0]} ${ed.editionId}`;
      const d = scan(w11(build, ed));
      // The last day, late in the evening.
      let now = at(end, '23:00:00');
      let f = lifecycle(rules.evaluate(d, now));
      assert.equal(f.severity, 'ok', label + ' on ' + end);
      assert.equal(f.title, 'Windows 11');
      assert.ok(f.summary.includes('security updates until ' + uk(end)), label + ': ' + f.summary);
      assert.equal(supported(d, now).state, 'pass', label);
      assert.ok(supported(d, now).found.includes('supported until ' + uk(end)), label + ': ' + supported(d, now).found);
      assert.deepEqual(Object.assign({}, rules.windowsSupport(d.system, now), { build: undefined }), Object.assign({ kind: 'win11', status: 'supported', version: MICROSOFT[build][0], end, esuUntil: '', esu: '', edition: col === 1 ? 'homepro' : 'long', why: '' }, { build: undefined }));
      // The next day.
      now = at(nextDay(end), '00:00:01');
      f = lifecycle(rules.evaluate(d, now));
      assert.equal(f.severity, 'warning', label + ' the day after ' + end);
      assert.equal(f.title, `Windows 11 ${MICROSOFT[build][0]} — past end of support`);
      assert.ok(f.summary.includes('stopped security updates for this release of Windows 11 on ' + uk(end)), f.summary);
      assert.match(f.recommendation, /feature update/);
      assert.equal(supported(d, now).state, 'fail', label);
      assert.ok(supported(d, now).found.includes('ended on ' + uk(end)), supported(d, now).found);
    }
  }
});

test('the dates as they stand on 21 December 2026', () => {
  const now = at('2026-12-21');
  const sev = (sys) => lifecycle(rules.evaluate(scan(sys), now)).severity;
  assert.equal(sev(w11(26100)), 'warning', '24H2 Home ended on 13 October 2026');
  assert.equal(sev(w11(26100, { editionId: 'Enterprise', caption: 'Microsoft Windows 11 Enterprise' })), 'ok', '24H2 Enterprise runs to 12 October 2027');
  assert.equal(sev(w11(22631, { editionId: 'Enterprise', caption: 'Microsoft Windows 11 Enterprise' })), 'warning', '23H2 Enterprise ended on 10 November 2026');
  assert.equal(sev(w11(26200)), 'ok');
  assert.equal(sev(w11(26300)), 'ok');
  assert.equal(sev(w11(28000)), 'ok');
  // The card's line under the title.
  const osLine = (sys) => cards.buildCards({ data: scan(sys), generatedAt: '2026-12-21T11:00:00Z' }, now).osLine;
  assert.equal(osLine(w11(26300)), 'Windows 11 Home 26H2 · supported until 10 October 2028');
  assert.equal(osLine(w11(28000)), 'Windows 11 Home 26H1 · supported until 14 March 2028');
  assert.equal(osLine(w11(26100)), 'Windows 11 Home 24H2 · support has ended');
});

test('a Windows 11 build that is not in the table is "may be newer than the app knows": no date, never the nearest release', () => {
  const now = at('2026-12-21');
  for (const build of [22001, 22622, 25398, 26120, 26301, 27000, 27900, 28001, 29000, 30000]) {
    assert.equal(rules.win11Release(build), null, 'build ' + build);
    const d = scan(w11(build, { displayVersion: '27H2' }));
    const r = rules.evaluate(d, now);
    const f = lifecycle(r);
    assert.equal(f.title, 'Windows 11: support dates not known for this build', 'build ' + build);
    assert.equal(f.severity, 'info');
    assert.equal(f.notRead, true);
    assert.match(f.summary, /may be newer than the app/);
    assert.ok(!/\b20\d\d\b/.test(f.summary + f.recommendation), 'no date is claimed: ' + f.summary);
    assert.ok(!r.findings.some((x) => /past end of support/.test(x.title)), 'not called out of support');
    assert.equal(reportIpc.scanFacts(Object.assign({ data: d, generatedAt: d.generatedAt }, r), rules).eos, false);
    const rowS = supported(d, now);
    assert.equal(rowS.state, 'unchecked', 'build ' + build);
    assert.ok(!/\b20\d\d\b/.test(rowS.found + rowS.fix));
    const c = cards.buildCards({ data: d, generatedAt: '2026-12-21T11:00:00Z' }, now);
    assert.equal(c.osLine, 'Windows 11 Home 27H2', 'no "supported until" for an unknown build');
    assert.match(c.baseline.rows.find((x) => x.key === 'supported').fix, /may be newer than this version of TM Toolset knows/);
    assert.deepEqual(cards.supportFor(d.system, now).newer, true);
  }
  // The same in a far future, when every known release has ended: still no claim.
  const late = lifecycle(rules.evaluate(scan(w11(31000)), at('2031-01-01')));
  assert.equal(late.severity, 'info');
  // A build number as text (PowerShell can send one) is still matched exactly.
  assert.equal(rules.win11Release('26200').name, '25H2');
  assert.equal(rules.win11Release('26200.7462'), null);
});

test('the edition picks the column: EditionID first, the name only when an older scan has no EditionID', () => {
  const now = at('2027-01-15'); // 24H2: Home and Pro ended, Enterprise and Education still supported
  const status = (sys) => rules.windowsSupport(Object.assign({ buildNumber: 26100 }, sys), now);
  // Scam recovery's own list of Home and Pro edition names decides the Home and Pro column.
  for (const editionId of SUPPORT.homeProEditions) assert.equal(status({ editionId, caption: 'Microsoft Windows 11' }).status, 'ended', editionId);
  for (const editionId of ['Enterprise', 'EnterpriseN', 'EnterpriseEval', 'Education', 'EducationN', 'IoTEnterprise', 'ServerRdsh']) {
    const s = status({ editionId, caption: 'Microsoft Windows 11' });
    assert.equal(s.status, 'supported', editionId);
    assert.equal(s.end, '2027-10-12', editionId);
  }
  // The EditionID wins over a misleading name.
  assert.equal(status({ editionId: 'Core', caption: 'Microsoft Windows 11 Enterprise' }).status, 'ended');
  assert.equal(status({ editionId: 'Enterprise', caption: 'Microsoft Windows 11 Home' }).status, 'supported');
  // An edition the table has no column for: no date is claimed.
  for (const editionId of ['CloudEdition', 'PPIPro', 'SomethingNew']) {
    const s = status({ editionId, caption: 'Microsoft Windows 11 SE' });
    assert.equal(s.status, 'unknown', editionId);
    assert.equal(s.why, 'edition');
    assert.equal(s.end, '');
    const d = scan(w11(26100, { editionId, caption: 'Microsoft Windows 11 SE' }));
    const f = lifecycle(rules.evaluate(d, now));
    assert.equal(f.title, 'Windows 11: support dates not known for this edition');
    assert.equal(f.severity, 'info');
    assert.equal(supported(d, now).state, 'unchecked');
  }
  // Long-term servicing editions keep their own dates: a note, never the yearly dates.
  for (const sys of [{ editionId: 'EnterpriseS', caption: 'Microsoft Windows 11 Enterprise LTSC' }, { editionId: 'IoTEnterpriseS', caption: 'Microsoft Windows 11 IoT Enterprise LTSC' }, { caption: 'Microsoft Windows 10 Enterprise LTSC', buildNumber: 19044 }, { editionId: 'EnterpriseS', caption: 'Microsoft Windows 10 Enterprise', buildNumber: 19044 }]) {
    const d = scan(Object.assign(w11(26100), sys));
    const f = lifecycle(rules.evaluate(d, now));
    assert.match(f.title, /^Long-term servicing edition of Windows$/, JSON.stringify(sys));
    assert.equal(f.severity, 'info');
    assert.equal(supported(d, now).state, 'unchecked');
  }
  // Windows Server: no client lifecycle finding at all.
  const server = rules.evaluate(scan({ buildNumber: 26100, caption: 'Microsoft Windows Server 2025 Standard', editionId: 'ServerStandard' }), now);
  assert.equal(lifecycle(server), undefined);
  // Older scans (no EditionID): by name, as before. "Pro Education" follows Pro.
  const byName = (caption) => status({ caption }).status;
  assert.equal(byName('Microsoft Windows 11 Home'), 'ended');
  assert.equal(byName('Microsoft Windows 11 Pro'), 'ended');
  assert.equal(byName('Microsoft Windows 11 Pro Education'), 'ended');
  assert.equal(byName('Microsoft Windows 11 Education'), 'supported');
  assert.equal(byName('Microsoft Windows 11 Enterprise'), 'supported');
  assert.equal(byName('Microsoft Windows 11 IoT Enterprise'), 'supported');
});

// ---------------------------------------------------------------------------
// Windows 10 22H2 and Extended Security Updates: the five places
// ---------------------------------------------------------------------------

const NOW = at('2026-12-21');
const ESU_FACTS = [uk(WIN10.end), uk(WIN10.esuEnd)];
// The scan cannot see whether a PC is enrolled, so no text may say that it is or
// is not. Every "enrolled" has to sit behind a condition in the same sentence
// ("whether ... is enrolled", "only if it is enrolled", "a PC that is enrolled",
// "either this PC is not enrolled or ..."), and nothing may say the PC gets no
// security updates at all.
function claimsEnrolment(textIn) {
  const t = String(textIn || '');
  if (/no longer (gets|receives) (any )?security (updates|patches)/i.test(t)) return true;
  const re = /enrolled/gi;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const sentence = t.slice(0, m.index).split(/[.:;] /).pop();
    if (!/\b(whether|if|when|that is|either)\b/i.test(sentence)) return true;
  }
  return false;
}
const CLAIMS = { test: claimsEnrolment };

test('the "no claim about enrolment" check itself catches a claim', () => {
  for (const bad of ['This PC is enrolled in Extended Security Updates.', 'It is not enrolled.', 'Updates are arriving. This PC is enrolled.', 'This PC no longer gets security updates.', 'It no longer receives security patches.'])
    assert.equal(claimsEnrolment(bad), true, bad);
  for (const fine of ['It gets them only if it is enrolled in Extended Security Updates.', 'Look there to see whether this PC is enrolled.', 'They cover a PC that is enrolled.', 'So either this PC is not enrolled or its updates are not arriving.', 'It no longer gets free security updates.', ''])
    assert.equal(claimsEnrolment(fine), false, fine);
});

test('place 1, the finding: Windows 10 22H2 stopped getting free updates, and gets them only if enrolled, which the scan cannot tell', () => {
  const r = rules.evaluate(scan(w10(19045)), NOW);
  const f = lifecycle(r);
  assert.equal(f.title, 'Windows 10 — past end of support');
  assert.equal(f.severity, 'warning');
  assert.match(f.summary, /Windows 10 stopped getting free security updates on 14 October 2025\./);
  assert.match(f.summary, /still gets them until 12 October 2027 only if it is enrolled in Extended Security Updates, and this scan cannot tell whether it is\./);
  assert.match(f.recommendation, /^Look in Settings, Update & Security, Windows Update: it says there whether this PC is enrolled in Extended Security Updates\./);
  assert.match(f.explain, /ended support for Windows 10 on 14 October 2025/);
  assert.match(f.explain, /until 12 October 2027 for home users, and until 10 October 2028 for organisations/);
  assert.match(f.explain, /A PC that is not enrolled gets none/);
  for (const part of [f.summary, f.recommendation, f.explain]) {
    assert.ok(!/13 October 2026/.test(part), 'the old, wrong date is gone');
    assert.ok(!/no longer receives security patches|home users no longer can/i.test(part), part);
  }
  assert.ok(!CLAIMS.test(f.summary), f.summary);
  assert.ok(!CLAIMS.test(f.recommendation), f.recommendation);
  // The Windows 11 advice is still there.
  assert.match(f.detail, /^Windows 11 requirements:/);
});

test('place 2, "updates look stalled": still runs for Windows 10 22H2 until 12 October 2027', () => {
  const old = rules.evaluate(scan(w10(19045), { lastHotfix: '2026-10-01T12:00:00Z' }), NOW);
  const stalled = old.findings.find((f) => f.title === 'Windows updates look stalled');
  assert.ok(stalled, 'an 81-day-old last update on 22H2 is reported');
  assert.equal(stalled.severity, 'warning');
  assert.match(stalled.summary, /The last update was installed 81 days ago\./);
  assert.match(stalled.summary, /until 12 October 2027 when it is enrolled in Extended Security Updates, so either this PC is not enrolled or its updates are not arriving/);
  assert.match(stalled.recommendation, /Settings, Update & Security, Windows Update/);
  // The age is still on the end-of-support finding too.
  assert.match(lifecycle(old).detail, /Last update installed 81 days ago\./);
  // A recent update: nothing is stalled.
  const fresh = rules.evaluate(scan(w10(19045), { lastHotfix: '2026-12-10T12:00:00Z' }), NOW);
  assert.ok(!fresh.findings.some((f) => /stalled/.test(f.title)));
  assert.match(lifecycle(fresh).detail, /Last update installed 11 days ago\./);
  // On the last day of the programme the rule still runs; the day after, it does not.
  const lastDay = rules.evaluate(scan(w10(19045), { lastHotfix: '2027-06-01T00:00:00Z' }), at(WIN10.esuEnd, '22:00:00'));
  assert.ok(lastDay.findings.some((f) => /stalled/.test(f.title)));
  const after = rules.evaluate(scan(w10(19045), { lastHotfix: '2027-06-01T00:00:00Z' }), at(nextDay(WIN10.esuEnd), '00:00:01'));
  assert.ok(!after.findings.some((f) => /stalled/.test(f.title)), 'nothing is published any more: nothing is stalled');
  // Releases with no updates at all are never "stalled".
  for (const sys of [w10(19044), w11(26100)]) {
    const r = rules.evaluate(scan(sys, { lastHotfix: '2026-06-01T00:00:00Z' }), NOW);
    assert.ok(!r.findings.some((f) => /stalled/.test(f.title)), JSON.stringify(sys.buildNumber));
    assert.match(lifecycle(r).detail, /Last update installed \d+ days ago\./);
  }
  // A supported Windows 11 with an old last update is still stalled, as before.
  assert.ok(rules.evaluate(scan(w11(26200), { lastHotfix: '2026-09-01T00:00:00Z' }), NOW).findings.some((f) => f.title === 'Windows updates look stalled'));
});

test('place 3, the Security check card: the row can neither pass nor fail, and says why and where to look', () => {
  const d = scan(w10(19045), { lastHotfix: '2026-12-10T00:00:00Z' });
  const rowS = supported(d, NOW);
  assert.equal(rowS.state, 'unchecked');
  assert.equal(rowS.found, 'Windows 10 Home. Free security updates ended on 14 October 2025. It still gets them until 12 October 2027 only if it is enrolled in Extended Security Updates, which this check cannot see');
  assert.match(rowS.fix, /^Look in Settings, Update & Security, Windows Update to see whether this PC is enrolled\./);
  assert.ok(!CLAIMS.test(rowS.found + ' ' + rowS.fix));
  const c = cards.buildCards({ data: d, generatedAt: '2026-12-21T11:00:00Z' }, NOW);
  assert.equal(c.osLine, 'Windows 10 Home 22H2 · free security updates have ended');
  assert.ok(!/in order/.test(c.baseline.summary), 'a row that could not be settled is never "all in order"');
});

test('place 4, the customer report: the date and the condition, never "it no longer gets security updates"', () => {
  const d = scan(w10(19045));
  const facts = reportIpc.scanFacts(Object.assign({ data: d, generatedAt: new Date().toISOString() }, rules.evaluate(d)), rules);
  const ahead = Date.now() <= at(WIN10.esuEnd, '23:59:59');
  assert.equal(facts.esuUntil, ahead ? '2027-10-12' : '');
  assert.equal(facts.eos, true);
  const body = reportBuild.ADVICE.win10.body;
  const tech = reportBuild.ADVICE.win10.tech;
  assert.equal(reportBuild.ADVICE.win10.title({}), 'Windows 10 support has ended');
  const esu = 'It only gets security updates until 12 October 2027, and only if it is enrolled in Microsoft’s Extended Security Updates.';
  assert.equal(body({ win11: 'no', esuUntil: '2027-10-12' }), 'This PC can’t run Windows 11. ' + esu + ' Ask us about the options.');
  assert.equal(body({ win11: '', esuUntil: '2027-10-12' }), esu + ' Ask us whether this PC can move to Windows 11.');
  assert.equal(body({ win11: 'unsure', esuUntil: '2027-10-12' }), esu + ' Ask us whether this PC can move to Windows 11.');
  assert.equal(body({ win11: 'ready', esuUntil: '2027-10-12' }), 'This PC can run Windows 11. We can upgrade it for you so it keeps getting security updates.');
  assert.match(body({ win11: 'firmware', esuUntil: '2027-10-12' }), /^This PC can run Windows 11 after a settings change\./);
  // No date from the scan (no scan, an older saved job, another Windows 10 version,
  // or after the programme ended): true whether or not the PC is enrolled.
  assert.equal(body({ win11: 'no', esuUntil: '' }), 'This PC can’t run Windows 11, so it no longer gets free security updates. Ask us about the options.');
  assert.equal(body({ win11: '' }), 'It no longer gets free security updates. Ask us whether this PC can move to Windows 11.');
  for (const f of [{ win11: 'no', esuUntil: '2027-10-12' }, { win11: '', esuUntil: '2027-10-12' }, { win11: 'no' }, { win11: '' }, { win11: 'unsure' }, { win11: 'no', esuUntil: 'not a date' }]) {
    assert.ok(!/no longer gets security updates/.test(body(f)), body(f));
    assert.ok(!CLAIMS.test(body(f)), body(f));
  }
  assert.equal(body({ win11: 'no', esuUntil: 'not a date' }), body({ win11: 'no' }), 'a value that is not a date is not printed');
  // The technician line.
  assert.match(tech({ build: 19045, win11: 'no', esuUntil: '2027-10-12' }), /^Windows 10 \(build 19045\) is past end of support\. Extended Security Updates run until 12 October 2027 for a PC that is enrolled; the scan cannot tell whether this one is/);
  assert.equal(tech({ build: 19044, win11: 'no', esuUntil: '' }), 'Windows 10 (build 19044) is past end of support. Windows 11 check: not supported.');
});

test('place 5, the handout: carries the card row, with the dates and the condition', () => {
  const d = scan(w10(19045), { lastHotfix: '2026-12-10T00:00:00Z' });
  const html = cards.buildHandoutHtml(baseline.evaluate(d, { now: NOW }), { shop: 'Example Shop' });
  for (const words of ESU_FACTS.concat(['only if it is enrolled in Extended Security Updates', 'Settings, Update &amp; Security, Windows Update'])) assert.ok(html.includes(words), words);
  assert.ok(!html.includes('is in order'));
  // The note for the ticket says the same.
  const note = baseline.noteText(baseline.evaluate(d, { now: NOW }));
  assert.match(note, /Windows still supported: Not checked \(Windows 10 Home\. Free security updates ended on 14 October 2025\./);
});

test('the Windows 11 readiness advice names Extended Security Updates only where they exist, with the date and the condition', () => {
  const sys = { osArch: '64-bit', cpu: 'Intel(R) Core(TM) i5-4590 CPU @ 3.30GHz', cpuCores: 4, ramGB: 8, tpmVersion: '1.2', secureBoot: false, caption: 'Microsoft Windows 10 Home' };
  const esu = rules.win11Readiness(scan(Object.assign({ buildNumber: 19045 }, sys)), NOW);
  assert.equal(esu.verdict, 'no');
  assert.match(esu.advice, /Does not meet: Processor, TPM 2\.0\. Options: replace the PC, or keep Windows 10 on Extended Security Updates, which only cover a PC that is enrolled and end on 12 October 2027\./);
  const other = rules.win11Readiness(scan(Object.assign({ buildNumber: 19044 }, sys)), NOW);
  assert.ok(!/Extended Security Updates/.test(other.advice), other.advice);
  assert.match(other.advice, /The lasting option is to replace the PC\./);
  const late = rules.win11Readiness(scan(Object.assign({ buildNumber: 19045 }, sys)), at('2027-10-13'));
  assert.ok(!/Extended Security Updates/.test(late.advice));
  // Called directly with no date (as an older caller would): no ESU claim.
  assert.ok(!/Extended Security Updates/.test(win11.assess({ system: Object.assign({ buildNumber: 19045 }, sys) }).summary));
});

test('Extended Security Updates are for build 19045 only: other Windows 10 builds are out of support with no ESU sentence', () => {
  for (const build of [10240, 14393, 17763, 18363, 19041, 19042, 19043, 19044, 19046, 20000]) {
    const d = scan(w10(build));
    const r = rules.evaluate(d, NOW);
    const f = lifecycle(r);
    assert.equal(f.title, 'Windows 10 — past end of support', 'build ' + build);
    assert.equal(f.severity, 'warning');
    assert.ok(!/Extended Security Updates|enrol/i.test(f.summary + ' ' + f.recommendation + ' ' + f.explain), 'build ' + build + ': ' + f.summary);
    assert.match(f.summary, /ended support for Windows 10 on 14 October 2025/);
    assert.equal(rules.windowsSupport(d.system, NOW).esuUntil, '');
    const rowS = supported(d, NOW);
    assert.equal(rowS.state, 'fail', 'build ' + build);
    assert.ok(!/Extended Security Updates/.test(rowS.found + rowS.fix));
    assert.equal(reportIpc.scanFacts(Object.assign({ data: d, generatedAt: d.generatedAt }, r), rules).esuUntil, '');
  }
});

test('Windows 10 22H2 over time: the programme\'s last day is 12 October 2027', () => {
  const st = (ymd, time) => rules.windowsSupport(w10(19045), at(ymd, time));
  assert.equal(st('2025-10-14', '20:00:00').status, 'supported');
  assert.equal(st('2025-10-15', '00:00:01').status, 'esu-only');
  assert.equal(st('2026-10-14').status, 'esu-only', 'the consumer programme did not end in October 2026');
  assert.equal(st('2026-12-21').esuUntil, '2027-10-12');
  assert.equal(st('2027-10-12', '23:00:00').status, 'esu-only');
  assert.equal(st('2027-10-13', '00:00:01').status, 'ended');
  assert.equal(st('2027-10-13', '00:00:01').esuUntil, '');
  // After it: out of support; only organisations (until 10 October 2028) are mentioned, then no one.
  const d = scan(w10(19045));
  let f = lifecycle(rules.evaluate(d, at('2027-11-01')));
  assert.match(f.summary, /Extended Security Updates for home users ended on 12 October 2027\. This PC no longer receives security patches, unless an organisation pays for Extended Security Updates through volume licensing \(until 10 October 2028\)\./);
  assert.equal(supported(d, at('2027-11-01')).state, 'fail');
  assert.match(supported(d, at('2027-11-01')).found, /Support ended on 14 October 2025, and Extended Security Updates for home users ended on 12 October 2027/);
  f = lifecycle(rules.evaluate(d, at('2028-10-11')));
  assert.match(f.summary, /This PC no longer receives security patches\.$/);
});

test('Windows before 10, and a build that was not read', () => {
  const old = rules.evaluate(scan({ buildNumber: 7601, caption: 'Microsoft Windows 7 Professional' }), NOW);
  assert.equal(lifecycle(old).title, 'Windows 7 — past end of support');
  assert.equal(supported(scan({ buildNumber: 7601, caption: 'Microsoft Windows 7 Professional' }), NOW).state, 'fail');
  // No build: nothing is claimed either way, and the row is "not checked".
  const none = scan({ caption: 'Microsoft Windows' });
  const r = rules.evaluate(none, NOW);
  assert.equal(lifecycle(r), undefined);
  assert.ok(r.notChecked.some((x) => x.check === 'windowsVersion'));
  assert.equal(supported(none, NOW).state, 'unchecked');
  assert.equal(supported(none, NOW).found, 'The Windows version could not be read');
});
