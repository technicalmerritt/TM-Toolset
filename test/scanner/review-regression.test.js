'use strict';

// Reviewer's tests (regression and rules). Each one shows a fault left in the
// Issue Scanner update: it fails until the fault is fixed.
// Everything here is made up: Alex Rowan, the "Example" drives. No network, no
// Windows, no PowerShell.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const rules = require(path.join(ROOT, 'src/main/scanner/rules.js'));
const baseline = require(path.join(ROOT, 'src/main/scanner/baseline.js'));
const scan = require(path.join(ROOT, 'src/main/scanner/scan.js'));
const reportIpc = require(path.join(ROOT, 'src/main/report-ipc.js'));

const NOW = Date.parse('2026-12-21T12:00:00Z');

// A healthy Windows 11 PC as collector 2.0 sends it.
function pc() {
  return {
    generatedAt: '2026-12-21T11:00:00Z', collectorVersion: '2.0.0', notRead: {}, tasksTruncated: false,
    system: { manufacturer: 'Example', model: 'Laptop 15', caption: 'Microsoft Windows 11 Home', displayVersion: '25H2', buildNumber: 26200, editionId: 'Core', cpu: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', ramGB: 15.8, tpmPresent: true, tpmVersion: '2.0', secureBoot: true, isAdmin: true },
    volumes: [{ drive: 'C:', label: 'Windows', sizeGB: 476, freeGB: 300, freePct: 63, isSystem: true, diskNumber: 0, busType: 'NVMe', external: false }],
    physicalDisks: [{ number: 0, friendlyName: 'Example NVMe 512GB', mediaType: 'SSD', busType: 'NVMe', healthStatus: 'Healthy', operational: 'OK', sizeGB: 476, isSystem: true, external: false, reliabilityRead: true, wearPct: 2, temperatureC: 35 }],
    smart: [], failurePredict: [], dirtyVolumes: [],
    security: {
      defenderRTP: true, defenderAV: true, defenderSigAgeDays: 1, avProducts: [{ name: 'Windows Defender', state: 397568 }], uac: 1, activation: 1, firewallDisabled: [],
      uacDetail: { enableLua: 1, consentAdmin: 5, consentUser: 3, promptOnSecureDesktop: 1 },
      firewallProfiles: ['domain', 'private', 'public'].map((profile) => ({ profile, enabled: true, inbound: 'block', source: 'cmdlet' })),
    },
    bitlocker: { protection: 'On', status: 'FullyEncrypted', pct: 100, locked: false },
    network: { hostsEntries: [], proxyServer: null, autoConfig: null, proxy: { machine: { perUser: null, enabled: null, server: null, autoConfig: null }, accounts: [{ account: 0, enabled: 0, server: null, autoConfig: null }], policy: [] } },
    events: { kernelPower41: 0, diskErrors: { total: 0, byDisk: [] }, bugchecks: [], appErrors: [] },
    startup: [], tasks: [], suspiciousTasks: [], policies: [], policyHijacks: [], lastHotfix: '2026-12-10T00:00:00Z', pendingReboot: false,
    defenderExclusions: { paths: [], processes: [], extensions: [], ipAddresses: [], tamperOff: false, hidden: false, hidePolicy: false, source: 'cmdlet' },
    accountsChecked: { names: ['Alex Rowan'] }, net: { smb1: false },
  };
}
function result(d) { return Object.assign({ data: d, generatedAt: d.generatedAt }, rules.evaluate(d, NOW)); }

// scanner.js counts the "signs of malware" the backup asks about (backup-ui.js,
// before browser profiles and Downloads are copied) by finding TITLE.
test('a lock-out policy still counts as a sign of malware for the backup question', () => {
  const d = pc();
  d.policies = [{ id: 'DisableTaskMgr', scope: 'machine', account: null, value: 1 }];
  d.policyHijacks = ['Task Manager disabled'];
  const src = read('src/renderer/scanner.js');
  const from = src.indexOf('const MALWARE_SIGNS');
  const to = src.indexOf('\n  }\n', src.indexOf('function malwareSigns', from)) + 4;
  const count = new Function('lastResult', src.slice(from, to) + '\nreturn malwareSigns();');
  const r = result(d);
  assert.ok(r.findings.some((f) => /^Restrictive policies set/.test(f.title)), 'the finding is raised');
  assert.equal(count(r), 1, 'titles raised: ' + r.findings.map((f) => f.title).join(' | '));
});

// scanner.js: "Names are shown on screen only; the ticket note and saved report
// do not carry this line." The finding detail goes into the saved report.
test('the saved HTML report carries no Windows account names', () => {
  const d = pc();
  d.policies = [{ id: 'DisableTaskMgr', scope: 'user', account: 0, value: 1 }];
  d.network.proxy.accounts = [{ account: 0, enabled: 1, server: '198.51.100.7:8080', autoConfig: null }];
  assert.doesNotMatch(scan.buildHtmlReport(result(d), 'Example Shop'), /Alex Rowan/);
});

// jobs-ui.js afterScan() marks the virus clean-up's second scan. It overwrites
// the amber "N checks could not run" that scanner.js has just set.
test('an incomplete second scan with no problems is not marked "ok" on the job step', async () => {
  const src = read('src/renderer/jobs-ui.js');
  const from = src.indexOf('  async function afterScan(which)');
  const body = src.slice(from, src.indexOf('\n  }\n', from) + 4);
  const step = { note: '3 checks could not run', kind: 'warn' };
  const entry = { job: 'virus', scan1: { cats: { Security: 2 }, at: 1 }, steps: { rescan: step } };
  const win = { report: { scanFacts: async () => ({ ok: true, data: { at: 2, cats: {}, incomplete: true, notChecked: 3 } }) }, dispatchEvent() {} };
  const run = new Function('window', 'entry', 'rescanStep', 'active', 'sumCats', 'plural', 'cleanNote', 'scheduleSave', 'render', 'CustomEvent',
    body + '\nreturn afterScan;')(win, entry, () => ({ id: 'rescan' }), () => ({ run: 'r1' }),
    (c) => Object.values(c || {}).reduce((n, v) => n + v, 0), (n, w) => n + ' ' + w + (n === 1 ? '' : 's'), (t) => t, () => {}, () => {}, class { });
  await run('rescan');
  assert.notEqual(step.kind, 'ok', 'step note: ' + step.note);
});

// Finish waits for a scan already running in the Issue Scan tab. That wait was
// longer than the old 120 s scan limit; the limit is now 210 s.
test('Finish waits at least as long as a scan may take', () => {
  // The wait for a running scan has its own limit, so the other waits that use
  // WAIT_MS are not made longer. The loop must be the one that uses it.
  const src = read('src/renderer/job-record.js');
  const wait = Number(/const SCAN_WAIT_MS = (\d+);/.exec(src)[1]);
  assert.match(src, /if \(busy\(\)\) \{\s*const until = Date\.now\(\) \+ SCAN_WAIT_MS;/);
  assert.ok(wait >= scan.SCAN_TIMEOUT_MS, 'waits ' + wait + ' ms for a scan that may take ' + scan.SCAN_TIMEOUT_MS + ' ms');
});

// Defender off is normal with another antivirus in charge. When the list of
// products could not be read, nobody knows whether one is.
test('Defender off and the antivirus list not read: not stated as "no antivirus"', () => {
  const d = pc();
  d.security.defenderRTP = false;
  d.security.defenderAV = false;
  d.security.avProducts = null;
  d.notRead.avProducts = 'failed';
  const r = result(d);
  const f = r.findings.find((x) => /antivirus/i.test(x.title) && x.severity === 'critical');
  assert.ok(!f || !/no other active AV was detected/.test(f.summary), f && f.summary);
  assert.notEqual(reportIpc.scanFacts(r, rules).avOff, true, 'the customer report says no antivirus is running');
});

// One fact, one answer: the card passes antivirus from Windows Security Center
// while the findings list says nothing is known about it.
test('the card and the findings list agree about an antivirus that Windows says is running', () => {
  const d = pc();
  d.security.defenderRTP = null;
  d.security.defenderAV = null;
  d.security.defenderSigAgeDays = null;
  d.notRead.defender = 'timeout';
  const passes = baseline.evaluate(d, { now: NOW }).rows.find((x) => x.key === 'antivirus').state === 'pass';
  const unread = rules.evaluate(d, NOW).notChecked.some((x) => x.check === 'defender' && x.label === 'Antivirus status');
  assert.ok(!(passes && unread), 'card: pass; findings list: "Antivirus status" could not be read, nothing is known about it');
});
