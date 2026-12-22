'use strict';

// Tests for the faults the review of the Issue Scanner update found, beyond the
// reviewers' own (review-*.test.js): the limits either side of each fix.
// All data is made up. No network, no Windows, no PowerShell.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const rules = require(path.join(ROOT, 'src/main/scanner/rules.js'));
const baseline = require(path.join(ROOT, 'src/main/scanner/baseline.js'));
const reportIpc = require(path.join(ROOT, 'src/main/report-ipc.js'));
const reportBuild = require(path.join(ROOT, 'src/renderer/report-build.js'));
const scam = require(path.join(ROOT, 'src/main/scam/judge-settings.js'));
global.window = global.window || {};
const jobs = require(path.join(ROOT, 'src/renderer/jobs-data.js'));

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
const ev = (d) => rules.evaluate(d, NOW);
const row = (d, key) => baseline.evaluate(d, { now: NOW }).rows.find((x) => x.key === key);
const find = (d, re) => ev(d).findings.find((f) => re.test(f.title));
// The scan page's own functions, cut out of scanner.js.
const SCANNER = read('src/renderer/scanner.js');
function protection(d) {
  const from = SCANNER.indexOf('  function protection(result)');
  return new Function(SCANNER.slice(from, SCANNER.indexOf('\n  }\n', from) + 4) + '\nreturn protection;')()({ data: d });
}

test('every "sign of malware" title the backup counts is one the findings list still raises', () => {
  const from = SCANNER.indexOf('const MALWARE_SIGNS');
  const titles = new Function(SCANNER.slice(from, SCANNER.indexOf('];', from) + 2) + '\nreturn MALWARE_SIGNS;')();
  const src = read('src/main/scanner/rules.js');
  assert.ok(titles.length >= 6);
  for (const t of titles) assert.ok(src.includes("'" + t + "'"), 'rules.js never raises "' + t + '"');
});

test('reallocated sectors follow Drive Health at each step, on this PC and on an external drive', () => {
  const at = (n, wear, external) => {
    const d = pc();
    d.physicalDisks[0].wearPct = wear || 0;
    if (external) { d.physicalDisks.push(Object.assign({}, d.physicalDisks[0], { number: 1, friendlyName: 'Example USB', isSystem: false, external: true })); }
    d.smart = [{ instance: 'IDE\\DiskExample\\5&1', diskNumber: external ? 1 : 0, external: !!external, reallocatedSectors: n, pendingSectors: 0, offlineUncorrectable: 0, reportedUncorrectable: 0 }];
    return find(d, /reallocated sectors/i);
  };
  assert.deepEqual([at(1).severity, at(3).severity, at(4).severity, at(18).severity, at(40).severity], ['info', 'info', 'warning', 'warning', 'critical']);
  assert.match(at(1).summary, /^1 sector on .* has been remapped/);
  assert.match(at(3).summary, /as Healthy \(\d+% health\)/);
  assert.match(at(10).summary, /as Caution \(72% health\)/);
  assert.match(at(10).recommendation, /plan a replacement/);
  assert.match(at(40).recommendation, /replace it/);
  for (const n of [1, 40]) { const f = at(n, 0, true); assert.equal(f.severity, 'info'); assert.equal(f.external, true); }
});

test('wear: gives Windows\' figure and never a grade, and a hard disk has none', () => {
  const d = pc();
  Object.assign(d.physicalDisks[0], { wearPct: 20, mediaType: 'SSD' });
  const said = 'Windows\' own counter says 20% of its rated life is used. Keep an eye on it. Drive Health reads the drive itself, so check it there too.';
  assert.equal(find(d, /^SSD wear/).summary, said);
  d.physicalDisks[0].healthStatus = 'Warning';
  assert.equal(find(d, /^SSD wear/).summary, said);
  Object.assign(d.physicalDisks[0], { healthStatus: 'Healthy', wearPct: 60, mediaType: 'HDD' });
  assert.equal(find(d, /worn|wear/i), undefined);
});

test('Defender off with the list of products not read: warned about, never "none" and never fine, in every place', () => {
  const d = pc();
  Object.assign(d.security, { defenderRTP: false, defenderAV: false, avProducts: null });
  d.notRead = { avProducts: 'timeout' };
  const f = find(d, /^Defender is off, and other antivirus could not be checked$/);
  assert.equal(f.severity, 'warning');
  assert.equal(row(d, 'antivirus').state, 'unchecked');
  assert.match(row(d, 'antivirus').found, /could not be read/);
  assert.deepEqual([protection(d).text, protection(d).ok], ['Antivirus not readable', false]);
  // Read, and none there: that is "off" everywhere.
  Object.assign(d.security, { avProducts: [] }); d.notRead = {};
  assert.equal(find(d, /^No real-time antivirus protection$/).severity, 'critical');
  assert.equal(row(d, 'antivirus').state, 'fail');
  assert.equal(protection(d).text, 'No antivirus active');
  // An older scan could not tell the two apart and keeps its answer.
  const old = pc(); delete old.notRead; Object.assign(old.security, { defenderRTP: false, avProducts: null });
  assert.equal(rules.antivirusState(old).state, 'off');
  assert.equal(protection(old).text, 'No antivirus active');
});

test('Defender did not answer but Windows says it is running: only the age of its definitions is missing', () => {
  const d = pc();
  Object.assign(d.security, { defenderRTP: null, defenderAV: null, defenderSigAgeDays: null });
  d.notRead = { defender: 'timeout' };
  const r = ev(d);
  assert.deepEqual(r.notChecked.map((x) => x.label), ['Age of the antivirus definitions']);
  assert.equal(row(d, 'antivirus').state, 'pass');
  assert.equal(row(d, 'definitions').state, 'unchecked');
  assert.equal(protection(d).text, 'Check antivirus');
});

test('virus definitions: the same limit in the list, on the card, on the scan page and in Scam recovery', () => {
  assert.equal(rules.SIG_MAX_DAYS, scam.RULES ? scam.RULES.signatureAgeDaysAsk : 7);
  for (const [age, old] of [[6, false], [7, false], [8, true]]) {
    const d = pc(); d.security.defenderSigAgeDays = age;
    assert.equal(!!find(d, /definitions out of date/), old, age + ' days, list');
    assert.equal(row(d, 'definitions').state, old ? 'fail' : 'pass', age + ' days, card');
    assert.equal(protection(d).ok, !old, age + ' days, scan page');
  }
});

test('the last update: the card and the list change on the same day', () => {
  for (let days = 38; days <= 62; days += 1) {
    const d = pc(); d.lastHotfix = new Date(NOW - (days + 0.6) * 86400000).toISOString();
    const f = ev(d).findings.find((x) => /^No recent Windows updates$|look stalled/.test(x.title));
    assert.equal(!!f, row(d, 'recent').state === 'fail', days + ' days');
    if (f) assert.equal(f.severity, days >= 60 ? 'warning' : 'info', days + ' days');
  }
});

test('Tamper Protection off: a warning only while Defender is in charge, as on the card', () => {
  const d = pc(); d.defenderExclusions.tamperOff = true;
  assert.equal(find(d, /Tamper Protection/).severity, 'warning');
  assert.equal(row(d, 'tamper').state, 'fail');
  d.security.avProducts.push({ name: 'Example Antivirus', state: 266240 });
  assert.equal(find(d, /Tamper Protection/), undefined);
  assert.equal(row(d, 'tamper'), undefined);
});

test('Windows 10 for organisations: updates only if one bought them, until 10 October 2028, and no date in the customer report', () => {
  const w10 = (editionId, caption, build) => { const d = pc(); Object.assign(d.system, { editionId, caption, displayVersion: '', buildNumber: build || 19045 }); return d; };
  const d = w10('Enterprise', 'Microsoft Windows 10 Enterprise');
  assert.deepEqual([rules.windowsSupport(d.system, NOW).status, rules.windowsSupport(d.system, NOW).esu], ['esu-only', 'org']);
  assert.match(find(d, /^Windows 10/).summary, /only still gets them if an organisation has bought Extended Security Updates for it, which can run until 10 October 2028/);
  assert.equal(row(d, 'supported').state, 'unchecked');
  assert.equal(rules.windowsSupport(d.system, Date.parse('2028-01-10T12:00:00Z')).status, 'esu-only');
  assert.equal(rules.windowsSupport(d.system, Date.parse('2028-10-11T12:00:00Z')).status, 'ended');
  assert.equal(reportIpc.scanFacts(Object.assign({ data: d, generatedAt: SCAN }, ev(d)), rules).esuUntil, '');
  // Pro follows the consumer programme; an older scan with no EditionID goes by name.
  assert.equal(rules.windowsSupport(w10('Professional', 'x').system, NOW).esuUntil, '2027-10-12');
  assert.equal(rules.windowsSupport(w10('', 'Microsoft Windows 10 Education').system, NOW).esu, 'org');
  assert.equal(rules.windowsSupport(w10('', 'Microsoft Windows 10 Pro Education').system, NOW).esu, 'consumer');
  // An older Windows 10: its own date for Home and Pro, no date for the others.
  assert.match(row(w10('Core', 'Microsoft Windows 10 Home', 19044), 'supported').found, /13 June 2023/);
  assert.match(row(w10('Enterprise', 'Microsoft Windows 10 Enterprise', 19044), 'supported').found, /before 14 October 2025/);
  // Every one of those older dates is Scam recovery's.
  for (const v of require(path.join(ROOT, 'src/main/scam/windows-support.json')).versions.filter((x) => x.windows === 10 && x.build !== 19045)) {
    const s = rules.windowsSupport({ buildNumber: v.build, editionId: 'Core' }, NOW);
    assert.deepEqual([s.status, s.end, s.version], ['ended', v.endOfUpdates, v.version]);
  }
  // Long-term servicing names are matched whole.
  const kind = (editionId) => rules.windowsSupport({ buildNumber: 19044, editionId, caption: 'Microsoft Windows 10' }, NOW).kind;
  assert.deepEqual(['EnterpriseS', 'EnterpriseSN', 'EnterpriseSEval', 'IoTEnterpriseS', 'EnterpriseSubscription', 'Enterprise'].map(kind), ['ltsc', 'ltsc', 'ltsc', 'ltsc', 'win10', 'win10']);
});

test('the customer report on an out-of-date Windows 11: today’s scan counts, the job’s first scan alone does not', () => {
  const d = pc(); Object.assign(d.system, { displayVersion: '24H2', buildNumber: 26100 });
  const facts = reportIpc.scanFacts(Object.assign({ data: d, generatedAt: SCAN }, ev(d)), rules);
  const live = { os: { name: 'Windows 11 Home', build: '26100' } };
  const keys = (input) => reportBuild.model(input).advice.map((a) => a.key);
  assert.ok(keys({ live: Object.assign({ scan: facts }, live) }).includes('win11-old'));
  assert.ok(!keys({ live, record: { startedAt: NOW, scan: { before: facts } } }).includes('win11-old'));
  assert.ok(!keys({ live: Object.assign({ scan: Object.assign({}, facts, { eos: false }) }, live) }).includes('win11-old'));
});

test('the second-scan note passes the job note rule with a count of checks not run', () => {
  for (const t of ['2 problems before, 0 now, 3 checks not run', '1 problem before, 12 now, 1 check not run', '999 problems before, 999 now, 45 checks not run']) assert.equal(jobs.cleanNote(t), t);
});

test('asking the scam gate quietly leaves no "refused" line in the log; a real refusal still does', async () => {
  const seen = [];
  const handlers = new Map();
  reportIpc.register({ handle: (ch, fn) => handlers.set(ch, fn) }, { getDataDir: () => '/tm-no-such-folder', readConfig: async () => ({}), brandName: async () => 'Example Shop', readPcbSettings: async () => ({}), scamGate: async (o) => { seen.push(o); return null; } });
  await handlers.get('report:branding')();
  assert.deepEqual(seen, [{ quiet: true }]);
  assert.match(read('src/main/main.js'), /const scamGateDep = \(o\) => scamGate\(o\);/, 'main passes the option on');
});

test('the scan page: the accounts line follows a full stop, and a refusal is not called a fault', () => {
  const src = read('src/renderer/scanner.js');
  const from = src.indexOf('  function withAccounts(');
  const to = src.indexOf('  // Is this PC protected?', from);
  assert.ok(from > 0 && to > from);
  const withAccounts = new Function(src.slice(from, to) + '\nreturn withAccounts;')();
  const data = { accountsChecked: { names: ['Alex Rowan'], notLoaded: [] } };
  assert.equal(withAccounts({ summary: 'PC - 1 thing to look at', data }), 'PC - 1 thing to look at. Per-user checks covered 1 Windows account: Alex Rowan.');
  assert.equal(withAccounts({ summary: 'Done.', data }), 'Done. Per-user checks covered 1 Windows account: Alex Rowan.');
  assert.equal(withAccounts({ summary: 'PC - no accounts', data: {} }), 'PC - no accounts');

  const a = src.indexOf('  let errorLead = null;');
  const b = src.indexOf('  // How many checks an incomplete scan could not run', a);
  assert.ok(a > 0 && b > a);
  const lead = { textContent: 'Please copy the details below.' };
  const els = { status: {}, results: {}, errorMsg: {}, errorDetail: {}, error: { querySelector: () => lead } };
  const showError = new Function('els', src.slice(a, b) + '\nreturn showError;')(els);
  showError('Refused', 'why', true);
  assert.match(lead.textContent, /^This is not a fault\./);
  assert.equal(els.errorDetail.textContent, 'why');
  showError('Broken', 'x', false);
  assert.equal(lead.textContent, 'Please copy the details below.');
});
