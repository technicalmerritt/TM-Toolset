'use strict';

// Review tests (facts and agreement): each one FAILS on the code as reviewed and
// proves one fault, where the findings list, the Security check card, the
// customer report, Scam recovery, Drive Health or Boot repair do not agree
// about the same made-up PC, or where the wording says more than the scan read.
// Run with: node --test test/scanner/review-facts.test.js
// All data is made up. No network, no Windows.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const rules = require(path.join(ROOT, 'src/main/scanner/rules.js'));
const baseline = require(path.join(ROOT, 'src/main/scanner/baseline.js'));
const cards = require(path.join(ROOT, 'src/main/scanner/cards-ipc.js'));
const reportIpc = require(path.join(ROOT, 'src/main/report-ipc.js'));
const reportBuild = require(path.join(ROOT, 'src/renderer/report-build.js'));
const verdict = require(path.join(ROOT, 'src/renderer/drive-verdict.js'));
const scam = require(path.join(ROOT, 'src/main/scam/judge-settings.js'));

const SCAN = '2026-12-20T10:30:00Z';
const NOW = Date.parse(SCAN);

function pc() {
  return {
    collectorVersion: '2.0.0', notRead: {}, generatedAt: SCAN,
    system: { manufacturer: 'Example', model: 'Laptop 15', serial: '5CG1234ABC', caption: 'Microsoft Windows 11 Home', editionId: 'Core', displayVersion: '25H2', buildNumber: 26200, osArch: '64-bit',
      cpu: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', cpuCores: 4, ramGB: 15.8, tpmVersion: '2.0', tpmPresent: true, secureBoot: true, isAdmin: true },
    volumes: [{ drive: 'C:', label: 'Windows', sizeGB: 476, freeGB: 300, freePct: 63, isSystem: true, diskNumber: 0, external: false }],
    physicalDisks: [{ number: 0, friendlyName: 'Example SSD 512GB', mediaType: 'SSD', busType: 'SATA', healthStatus: 'Healthy', operational: 'OK', sizeGB: 476, isSystem: true, external: false, reliabilityRead: true, wearPct: 0, temperatureC: 35 }],
    smart: [], failurePredict: [], dirtyVolumes: [],
    security: {
      defenderRTP: true, defenderAV: true, defenderSigAgeDays: 0, avProducts: [{ name: 'Windows Defender', state: 397568 }], activation: 1, uac: 1,
      uacDetail: { enableLua: 1, consentAdmin: 5, consentUser: 3, promptOnSecureDesktop: 1 }, firewallDisabled: [],
      firewallProfiles: ['domain', 'private', 'public'].map((profile) => ({ profile, enabled: true, inbound: 'block', source: 'cmdlet' })),
    },
    network: { proxyServer: null, autoConfig: null, proxy: { machine: { perUser: null, enabled: null, server: null, autoConfig: null }, accounts: [], policy: [] } },
    events: { kernelPower41: null, diskErrors: null, bugchecks: null },
    startup: [], tasks: [], suspiciousTasks: [], tasksTruncated: false, policies: [], policyHijacks: [],
    lastHotfix: '2026-12-10T00:00:00Z', pendingReboot: false,
    defenderExclusions: { paths: [], processes: [], extensions: [], ipAddresses: [], tamperOff: false, hidden: false, hidePolicy: false, source: 'preference' },
    bitlocker: { protection: 'On', status: 'FullyEncrypted', pct: 100, locked: false },
    net: { smb1: false }, accountsChecked: { names: ['Alex Rowan'] },
  };
}
const windows = (caption, editionId, displayVersion, buildNumber) => { const d = pc(); Object.assign(d.system, { caption, editionId, displayVersion, buildNumber }); return d; };
const ev = (d) => rules.evaluate(d, NOW);
const row = (d, key) => baseline.evaluate(d, { now: NOW }).rows.find((x) => x.key === key);
const facts = (d) => reportIpc.scanFacts(Object.assign({ data: d, generatedAt: d.generatedAt }, ev(d)), rules);
const report = (d) => reportBuild.model({ live: { os: { name: d.system.caption, build: String(d.system.buildNumber) }, scan: facts(d) }, current: {} });

// One internal drive with these readings, and the grade Drive Health gives it.
function drive(c) {
  const d = pc();
  Object.assign(d.physicalDisks[0], { healthStatus: c.health || 'Healthy', wearPct: c.wear || 0 });
  d.smart = [{ instance: 'IDE\\DiskExample\\5&1', diskNumber: 0, external: false, reallocatedSectors: c.realloc || 0, pendingSectors: c.pending || 0, offlineUncorrectable: 0, reportedUncorrectable: 0, powerOnHours: 1000 }];
  const g = verdict.gradeFacts({ health: c.health || 'Healthy', wearPct: c.wear || 0, reallocated: c.realloc || 0, pending: c.pending || 0 });
  return { d, grade: g.label };
}

test('RF-1: one drive never gets two different Drive Health grades in one findings list', () => {
  for (const c of [{ health: 'Warning', wear: 20 }, { pending: 10, wear: 20 }, { realloc: 10, wear: 20 }]) {
    const { d, grade } = drive(c);
    for (const f of ev(d).findings) {
      const m = /Drive Health (?:rates|grades)[^.]*? as (Healthy|Caution|Failing)/.exec(f.summary);
      if (m) assert.equal(m[1], grade, JSON.stringify(c) + ': "' + f.title + '" says ' + m[1] + ', Drive Health says ' + grade);
    }
  }
});

test('RF-2: reallocated sectors are not "not urgent" or "monitor" on a drive Drive Health grades Caution or Failing', () => {
  const nine = drive({ realloc: 9 });
  assert.equal(nine.grade, 'Caution');
  const a = ev(nine.d).findings.find((f) => /reallocated/i.test(f.title));
  assert.doesNotMatch(a.summary, /not urgent/, 'Drive Health: Caution, the report: plan to replace it');
  const many = drive({ realloc: 40 });
  assert.equal(many.grade, 'Failing');
  const b = ev(many.d).findings.find((f) => /reallocated/i.test(f.title));
  assert.equal(b.severity, 'critical', 'every other Failing drive is critical');
  assert.doesNotMatch(b.recommendation, /and monitor/);
});

test('RF-3: Defender off, list of antivirus products not read: never "no other antivirus"', () => {
  // Microsoft: with another antivirus on Windows 10 and 11, Defender goes to
  // "Disabled mode (happens automatically)". So Defender off proves nothing
  // when the list of products could not be read.
  const d = pc();
  Object.assign(d.security, { defenderRTP: false, avProducts: null });
  d.notRead = { avProducts: 'timeout' };
  assert.notEqual(facts(d).avOff, true, 'the customer report must not say "No antivirus is running"');
  assert.doesNotMatch(JSON.stringify(ev(d).findings), /no other active AV was detected/);
  assert.notEqual(row(d, 'antivirus').found, 'No antivirus is protecting this PC in real time');
});

test('RF-4: an older Windows 10 is given its own end date, or none, on the Security check card', () => {
  for (const [build, version] of [[19044, '21H2'], [19042, '20H2'], [17763, '1809']]) {
    const d = windows('Microsoft Windows 10 Home', 'Core', version, build);
    const real = scam.windowsSupport({ build, editionId: 'Core', productName: 'Windows 10 Home', displayVersion: version }, SCAN);
    assert.equal(real.status, 'ended');
    assert.doesNotMatch(row(d, 'supported').found, /Support ended on 14 October 2025/, version + ' stopped getting updates on ' + real.endOfUpdates);
  }
});

test('RF-5: Windows 10 22H2 Enterprise and Education are not given the consumer Extended Security Updates date as their limit', () => {
  // Microsoft: the consumer programme (12 October 2027) covers Home, Professional,
  // Pro Education and Workstations. Enterprise and Education use the paid one,
  // whose third year ends on 10 October 2028.
  for (const [caption, id] of [['Microsoft Windows 10 Enterprise', 'Enterprise'], ['Microsoft Windows 10 Education', 'Education']]) {
    const d = windows(caption, id, '22H2', 19045);
    const f = ev(d).findings.find((x) => /^Windows 10 — past end of support/.test(x.title));
    assert.doesNotMatch(f.summary, /until 12 October 2027 only if/, id + ' finding');
    assert.doesNotMatch(row(d, 'supported').found, /until 12 October 2027 only if/, id + ' card');
    assert.notEqual(facts(d).esuUntil, '2027-10-12', id + ' report');
  }
});

test('RF-6: when the card fails "Updates installed recently", the findings list says so too', () => {
  for (const days of [41, 50, 59]) {
    const d = pc();
    d.lastHotfix = new Date(NOW - days * 86400000).toISOString();
    assert.equal(row(d, 'recent').state, 'fail');
    assert.ok(ev(d).findings.some((f) => f.severity !== 'ok' && /update/i.test(f.title)), days + ' days: card "fail", list says "' + ev(d).summary.split('—').pop().trim() + '"');
  }
});

test('RF-7: Tamper Protection off is not a warning while another antivirus is in charge', () => {
  const d = pc();
  Object.assign(d.security, { defenderRTP: false, avProducts: [{ name: 'Windows Defender', state: 393472 }, { name: 'Example Antivirus', state: 266240 }] });
  d.defenderExclusions.tamperOff = true;
  assert.equal(row(d, 'tamper'), undefined, 'the card leaves it out');
  assert.ok(!ev(d).findings.some((f) => f.severity === 'warning' && /Tamper/.test(f.title)), 'the list warns about it');
});

test('RF-8: a Windows 11 release that is past support is mentioned in the customer report, as in the list and on the card', () => {
  const d = windows('Microsoft Windows 11 Home', 'Core', '24H2', 26100);
  assert.ok(ev(d).findings.some((f) => /24H2 — past end of support/.test(f.title)));
  assert.equal(row(d, 'supported').state, 'fail');
  assert.equal(facts(d).eos, true);
  assert.ok(report(d).advice.some((a) => /Windows/.test(a.title)), 'the report has no word about it');
});

test('RF-9: the Windows 11 readiness card never says "passes" or "upgrade" about what was not read', () => {
  const none = { collectorVersion: '2.0.0', generatedAt: SCAN, notRead: { system: 'timeout' }, system: {} };
  const c = cards.buildCards({ data: none, generatedAt: SCAN }, NOW).win11;
  assert.ok(c.rows.every((r) => r.state === 'unsure'));
  assert.doesNotMatch(c.summary, /Everything else passes/);
  const d = pc();
  Object.assign(d.system, { caption: null, buildNumber: null, displayVersion: null, editionId: null });
  d.notRead = { windowsVersion: 'failed' };
  assert.doesNotMatch(cards.buildCards({ data: d, generatedAt: SCAN }, NOW).win11.summary, /then upgrade through Windows Update/, 'the PC may already be on Windows 11');
});
