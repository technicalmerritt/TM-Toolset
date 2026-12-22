'use strict';

// Tests for the Issue Scanner's rules (src/main/scanner/rules.js) and the
// places that reuse its judgements: the Security check card (baseline.js,
// cards-ipc.js), the Windows 11 readiness check (win11.js), the customer report
// (report-ipc.js, job-record-store.js, report-build.js), the Syncro note
// (syncro.js) and Scam recovery's PC-facts fallback (scam-ipc.js).
// Run with: node --test test/scanner/
//
// Everything here is made up: Alex Rowan, DESKTOP-7Q2K, serial 5CG1234ABC, the
// "Example" drives, the 198.51.100.x addresses. No network, no Windows, no
// PowerShell: the scans are written by hand to the collector's shapes (the old
// 1.0 shape and the 2.0 shape in the scanner contract). A pass here shows the
// rules read those shapes as intended. It does not show what a real PC sends.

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
const store = require(path.join(ROOT, 'src/main/job-record-store.js'));
const syncro = require(path.join(ROOT, 'src/main/syncro.js'));
const reportBuild = require(path.join(ROOT, 'src/renderer/report-build.js'));

const NOW = Date.parse('2026-12-21T12:00:00Z');
const clone = (v) => JSON.parse(JSON.stringify(v));
const ev = (d, now) => rules.evaluate(d, now === undefined ? NOW : now);
const find = (r, re) => r.findings.find((f) => re.test(f.title));
const has = (r, re) => r.findings.some((f) => re.test(f.title));
const row = (b, key) => b.rows.find((x) => x.key === key);
const card = (d) => baseline.evaluate(d, { now: NOW });

// A healthy Windows 11 PC as the OLD collector (1.0) sent it: no notRead, and
// null for "nothing found" in the task, policy and proxy fields.
function oldPc(over) {
  return Object.assign({
    generatedAt: '2026-12-21T11:00:00Z',
    system: {
      manufacturer: 'Example', model: 'Laptop 15', serial: '5CG1234ABC', computerName: 'DESKTOP-7Q2K',
      caption: 'Microsoft Windows 11 Home', displayVersion: '25H2', buildNumber: 26200, osArch: '64-bit',
      cpu: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', cpuCores: 4, ramGB: 15.8, tpmVersion: '2.0', tpmPresent: true, secureBoot: true, isAdmin: true,
    },
    volumes: [{ drive: 'C:', label: 'Windows', sizeGB: 476, freeGB: 300, freePct: 63 }],
    physicalDisks: [{ friendlyName: 'Example NVMe 512GB', mediaType: 'SSD', healthStatus: 'Healthy', operational: 'OK', sizeGB: 476, isSystem: true, wearPct: 2, temperatureC: 35 }],
    security: { defenderRTP: true, defenderAV: true, defenderSigAgeDays: 1, avProducts: [{ name: 'Windows Defender', state: 397568 }], firewallDisabled: [], uac: 1, activation: 1 },
    network: { proxyServer: null, autoConfig: null },
    events: { kernelPower41: null, diskErrors: null, bugchecks: null },
    startup: [], suspiciousTasks: null, policyHijacks: null,
    lastHotfix: '2026-12-10T00:00:00Z', pendingReboot: false,
    defenderExclusions: { paths: [], processes: [], extensions: [], tamperOff: false },
    bitlocker: { protection: 'On' },
    net: { smb1: false },
  }, over || {});
}

// The same PC as collector 2.0 sends it: notRead present, the new fields filled.
function newPc(over) {
  const d = oldPc();
  d.collectorVersion = '2.0.0';
  d.notRead = {};
  d.system.editionId = 'Core';
  d.system.ubr = 4529;
  d.volumes = [{ drive: 'C:', label: 'Windows', sizeGB: 476, freeGB: 300, freePct: 63, isSystem: true, diskNumber: 0, busType: 'NVMe', external: false }];
  d.physicalDisks = [{ number: 0, friendlyName: 'Example NVMe 512GB', mediaType: 'SSD', busType: 'NVMe', healthStatus: 'Healthy', operational: 'OK', sizeGB: 476, isSystem: true, external: false, reliabilityRead: true, wearPct: 2, temperatureC: 35 }];
  d.smart = [];
  d.failurePredict = [];
  d.dirtyVolumes = [];
  d.security.uacDetail = { enableLua: 1, consentAdmin: 5, consentUser: 3, promptOnSecureDesktop: 1 };
  d.security.firewallProfiles = [
    { profile: 'domain', enabled: true, inbound: 'block', source: 'local' },
    { profile: 'private', enabled: true, inbound: 'block', source: 'local' },
    { profile: 'public', enabled: true, inbound: 'block', source: 'local' },
  ];
  d.bitlocker = { protection: 'On', status: 'FullyEncrypted', pct: 100, locked: false };
  d.network = { proxyServer: null, autoConfig: null, proxy: { machine: { perUser: null, enabled: null, server: null, autoConfig: null }, accounts: [{ account: 0, enabled: 0, server: null, autoConfig: null }], policy: [] } };
  d.policies = [];
  d.policyHijacks = [];
  d.tasks = [];
  d.suspiciousTasks = [];
  d.tasksTruncated = false;
  d.defenderExclusions = { paths: [], processes: [], extensions: [], ipAddresses: [], tamperOff: false, hidden: false, hidePolicy: false, source: 'preference' };
  d.imageHealth = 'Healthy';
  d.timeSync = { service: 'Running', type: 'NTP', source: null };
  d.accountsChecked = { names: ['Alex Rowan'] };
  return Object.assign(d, over || {});
}
const withSec = (d, sec) => Object.assign(d, { security: Object.assign({}, d.security, sec) });
const facts = (d) => reportIpc.scanFacts(Object.assign({ data: d, generatedAt: d.generatedAt }, ev(d)), rules);

// ---------------------------------------------------------------------------
// C2 / C6: "could not check" in the findings, the score, the card and the report
// ---------------------------------------------------------------------------

test('a healthy PC, old shape and new shape: score 100, complete, and the all-clear is "by this scan"', () => {
  for (const d of [oldPc(), newPc()]) {
    const r = ev(d);
    assert.equal(r.score, 100, JSON.stringify(r.findings.map((f) => f.title)));
    assert.equal(r.incomplete, false);
    assert.deepEqual(r.notChecked, []);
    assert.ok(!r.findings.some((f) => f.severity === 'warning' || f.severity === 'critical'));
    assert.match(r.summary, /no major issues found by this scan$/);
    assert.ok(!r.findings.some((f) => f.notRead === true), 'nothing was left unread');
  }
});

test('a scan that read nothing is incomplete: score 30, never "no major issues"', () => {
  const r = ev({});
  assert.equal(r.incomplete, true);
  assert.equal(r.score, 30, '14 core checks not read, 5 each');
  assert.equal(r.notChecked.length, 14);
  assert.deepEqual(r.notChecked.map((x) => x.check).sort(), rules.CORE_CHECKS.slice().sort());
  for (const x of r.notChecked) {
    assert.deepEqual(Object.keys(x).sort(), ['check', 'label', 'reason']);
    assert.equal(x.reason, 'old-scan');
    assert.ok(x.label && !/[a-z][A-Z]/.test(x.label), 'a plain name, not a field name: ' + x.label);
  }
  assert.ok(!/no major issues/.test(r.summary));
  assert.match(r.summary, /scan incomplete: 14 checks could not be run/);
  const note = find(r, /^Scan incomplete: 14 checks could not be run$/);
  assert.ok(note && note.severity === 'info' && note.notRead === true);
  assert.match(note.summary, /Antivirus status \(the scan did not record it\)/);
  assert.match(note.summary, /not counted as fine/);
  // The other "empty" inputs a failed scan can hand over.
  for (const empty of [null, undefined, { system: null, security: null }]) assert.equal(rules.evaluate(empty, NOW).incomplete, true);
});

test('each core check not read takes 5 off; the score is the lower of that and the usual penalty', () => {
  const d = newPc();
  d.notRead = { startup: 'timeout', tasks: 'skipped', events: 'failed' };
  d.startup = null; d.tasks = null; d.events = null;
  let r = ev(d);
  assert.equal(r.score, 85);
  assert.equal(r.incomplete, true);
  assert.match(r.summary, /scan incomplete: 3 checks could not be run/);
  // One warning (9) is a smaller drop than three missing checks (15): the cap wins.
  withSec(d, { uacDetail: { enableLua: 0, consentAdmin: 5, consentUser: 3, promptOnSecureDesktop: 1 } });
  r = ev(d);
  assert.equal(r.score, 85);
  assert.match(r.summary, /1 thing to look at; scan incomplete: 3 checks could not be run/);
  // Two criticals (44) are a bigger drop: the penalty wins.
  d.volumes[0].freeGB = 2; d.volumes[0].freePct = 1;
  withSec(d, { defenderRTP: false, avProducts: [] });
  r = ev(d);
  assert.ok(r.score < 85 && r.score >= 0, String(r.score));
  assert.match(r.summary, /critical issues? need attention; scan incomplete/);
});

test('the reason for each unread check is said in plain words', () => {
  const d = newPc();
  d.notRead = { secureBoot: 'no-cmdlet', tpm: 'denied', imageHealth: 'timeout', battery: 'skipped', hosts: 'failed', smart: 'no-answer', madeUpCheck: 'timeout', restore: 'some new reason' };
  d.imageHealth = null; d.smart = null;
  const r = ev(d);
  assert.equal(r.incomplete, false, 'none of these is a core check');
  assert.equal(r.score, 100);
  assert.match(r.summary, /no major issues found by this scan$/);
  const note = find(r, /^7 checks could not be run$/);
  assert.ok(note && note.notRead === true && note.severity === 'info', JSON.stringify(r.findings.map((f) => f.title)));
  for (const words of ['Secure Boot (this Windows does not have the command for it)', 'TPM (Windows refused access)', 'Windows system files (it took too long)',
    'Battery (the scan ran out of time before it got there)', 'Hosts file (the check ran into an error)', 'Drive SMART readings (Windows gave no answer)',
    'System Restore (the check ran into an error)']) assert.ok(note.summary.includes(words), words + ' in: ' + note.summary);
  assert.ok(!note.summary.includes('madeUpCheck'), 'a check name the app does not know is not shown');
  assert.equal(r.notChecked.length, 7);
});

test('a v2 field that is missing counts as not read even when notRead does not name it', () => {
  const d = newPc();
  delete d.security.uacDetail;
  delete d.security.firewallProfiles;
  delete d.policies;
  delete d.network.proxy;
  const r = ev(d);
  assert.deepEqual(r.notChecked.map((x) => x.check).sort(), ['firewall', 'policies', 'proxy', 'uac']);
  assert.ok(r.notChecked.every((x) => x.reason === 'no-answer'));
  assert.equal(r.score, 80);
  assert.equal(r.incomplete, true);
});

test('old scans: null for "none found" keeps today\'s reading; only an absent field is not read', () => {
  const d = oldPc();
  assert.equal(ev(d).incomplete, false, 'suspiciousTasks, policyHijacks and the proxy text are null on a clean old scan');
  delete d.suspiciousTasks;
  delete d.policyHijacks;
  delete d.startup;
  const r = ev(d);
  assert.deepEqual(r.notChecked.map((x) => x.check), ['startup', 'tasks', 'policies']);
  assert.equal(r.score, 85);
});

test('antivirus: one answer for the findings, the card and the report (contract 5.7)', () => {
  const cases = [
    // [what, security fields, notRead, finding title (or null), severity, card state, avOff]
    ['Defender on', { defenderRTP: true, avProducts: [{ name: 'Windows Defender', state: 397568 }] }, {}, null, null, 'pass', false],
    ['Defender silent, another product active', { defenderRTP: null, avProducts: [{ name: 'Example Antivirus', state: 266240 }] }, { defender: 'no-answer' }, null, null, 'pass', false],
    ['Defender off, nothing else', { defenderRTP: false, avProducts: [{ name: 'Windows Defender', state: 393472 }] }, {}, /^No real-time antivirus protection$/, 'critical', 'fail', true],
    ['Defender silent, products read, none active', { defenderRTP: null, avProducts: [] }, { defender: 'no-answer' }, /^No real-time antivirus protection$/, 'critical', 'fail', true],
    ['Defender silent, products not read', { defenderRTP: null, avProducts: null }, { defender: 'timeout', avProducts: 'timeout' }, /^Antivirus could not be checked$/, 'info', 'unchecked', null],
  ];
  for (const [what, sec, notRead, title, severity, state, avOff] of cases) {
    const d = withSec(newPc({ notRead }), sec);
    const r = ev(d);
    const st = rules.antivirusState(d);
    assert.equal(st.avOff, avOff, what);
    const f = r.findings.find((x) => /antivirus/i.test(x.title) && x.category === 'Security' && x.severity !== 'ok');
    if (title) { assert.ok(f && title.test(f.title), what + ': ' + (f && f.title)); assert.equal(f.severity, severity, what); } else assert.equal(f, undefined, what);
    assert.equal(row(card(d), 'antivirus').state, state, what);
    assert.equal(facts(d).avOff, avOff, what);
  }
  // The two "off" cases are worded differently.
  const silent = ev(withSec(newPc({ notRead: { defender: 'no-answer' } }), { defenderRTP: null, avProducts: [] }));
  assert.match(find(silent, /No real-time antivirus/).summary, /Defender did not answer and no other antivirus is running/);
  const unknown = ev(withSec(newPc({ notRead: { defender: 'timeout', avProducts: 'timeout' } }), { defenderRTP: null, avProducts: null }));
  assert.equal(find(unknown, /could not be checked/).notRead, true);
  assert.ok(!has(unknown, /Real-time protection active/), 'never "on" for a Defender that did not answer');
  // Defender standing down for another product is not a missing check.
  const other = ev(withSec(newPc({ notRead: { defender: 'no-answer' } }), { defenderRTP: null, avProducts: [{ name: 'Example Antivirus', state: 266240 }] }));
  assert.equal(other.incomplete, false);
  assert.equal(other.score, 100);
  // An old scan: null products there meant either "none" or "not read", so it cannot be called off.
  const old = withSec(oldPc(), { defenderRTP: null, avProducts: null });
  assert.equal(rules.antivirusState(old).state, 'unknown');
  assert.equal(row(card(old), 'antivirus').state, 'unchecked');
});

test('the Security check card: an unread row is "not checked", and the card never says all is in order over one', () => {
  const ok = card(newPc());
  assert.equal(ok.failed, 0);
  assert.equal(ok.unchecked, 0, JSON.stringify(ok.rows.filter((x) => x.state === 'unchecked')));
  assert.equal(ok.summary, 'Every setting that can be read from this PC is in order.');
  const d = withSec(newPc({ notRead: { firewall: 'denied', uac: 'failed', defender: 'timeout', avProducts: 'timeout' } }), { firewallProfiles: null, uacDetail: null, uac: null, firewallDisabled: null, defenderRTP: null, avProducts: null });
  const b = card(d);
  for (const key of ['firewall', 'uac', 'antivirus']) assert.equal(row(b, key).state, 'unchecked', key);
  assert.ok(!/in order/.test(b.summary), b.summary);
  assert.match(b.summary, /could not be read/);
  // The handout carries the same rows and the same summary.
  const html = cards.buildHandoutHtml(b, {});
  assert.ok(!html.includes('is in order'));
  assert.ok(html.includes('Not checked'));
  // And the report facts say the scan was incomplete.
  const f = facts(d);
  assert.equal(f.incomplete, true);
  assert.equal(f.notChecked, 4);
});

test('old saved scans: UAC and the firewall are "on", but the parts an old scan did not read are not passed', () => {
  const b = card(oldPc());
  assert.equal(row(b, 'uac').state, 'unchecked');
  assert.equal(row(b, 'uac').found, 'On; how often it asks could not be read');
  assert.equal(row(b, 'firewall').state, 'unchecked');
  assert.equal(row(b, 'firewall').found, 'On; whether incoming connections are blocked could not be read');
  // Off is still a fail on an old scan.
  const off = card(withSec(oldPc(), { uac: 0, firewallDisabled: 'Public' }));
  assert.equal(row(off, 'uac').state, 'fail');
  assert.equal(row(off, 'firewall').state, 'fail');
  assert.match(row(off, 'firewall').found, /^Off for: Public$/);
  const r = ev(withSec(oldPc(), { uac: 0, firewallDisabled: ['Public'] }));
  assert.ok(has(r, /^User Account Control disabled$/) && has(r, /^Windows Firewall partly disabled$/));
});

test('facts that should raise nothing still raise nothing on a complete scan', () => {
  // Earlier checks of these fed the rules an almost empty scan and expected no
  // findings at all. An almost empty scan is now "incomplete", so the same facts
  // are checked here on a complete scan: the findings must be exactly the
  // healthy PC's, and the score 100.
  const titles = (r) => r.findings.map((f) => f.severity + ': ' + f.title).sort();
  const healthy = titles(ev(oldPc()));
  const rawOk = { systemRoot: 'C:\\WINDOWS', userinit: 'C:\\Windows\\system32\\userinit.exe,', bootExecute: ['autocheck autochk *'], exefile: '"%1" %*' };
  const quiet = [
    ['Winlogon, BootExecute and the .exe association at their defaults', { defaults: [], assocHijack: [], defaultsRaw: rawOk }],
    ['Windows on another drive, Userinit without the trailing comma', { defaultsRaw: Object.assign({}, rawOk, { systemRoot: 'D:\\Windows', userinit: 'd:\\windows\\SYSTEM32\\userinit.exe' }) }],
    ['a scheduled disk check in BootExecute', { defaultsRaw: Object.assign({}, rawOk, { bootExecute: 'autocheck autochk /r \\??\\C:\nautocheck autochk *' }) }],
    ['a stopped Windows Time service', { timeSync: { service: 'Stopped', source: 'The following error occurred: The service has not been started. (0x80070426)' } }],
    ['a stopped Windows Time service with no source', { timeSync: { service: 'Stopped', source: '' } }],
    ['the usual stopped automatic services', { stoppedAutoServices: [{ name: 'gupdate', display: 'Google Update' }, { name: 'edgeupdate' }, { name: 'sppsvc' }, { name: 'MapsBroker' }, { name: 'RemoteRegistry' }, { name: 'WbioSrvc' },
      { name: 'TrustedInstaller' }, { name: 'tiledatamodelsvc' }, { name: 'CDPSvc' }, { name: 'CDPUserSvc_3a1f2' }, { name: 'OneSyncSvc_52b1c' }, { name: 'GoogleUpdaterService140.0.7273.0' }] }],
  ];
  for (const [what, over] of quiet) {
    const r = ev(oldPc(over));
    assert.deepEqual(titles(r), healthy, what);
    assert.equal(r.score, 100, what);
  }
  // The checks still bite when the fact is a bad one.
  assert.equal(find(ev(oldPc({ defaults: [], defaultsRaw: Object.assign({}, rawOk, { userinit: 'C:\\Windows\\system32\\userinit.exe,C:\\Users\\Public\\evil.exe,' }) })), /Core Windows startup values/).severity, 'critical');
  assert.ok(has(ev(oldPc({ stoppedAutoServices: [{ name: 'gupdate' }, { name: 'Spooler', display: 'Print Spooler' }] })), /automatic service/));
  // One old crash dump with no blue screen in the log: a note, nothing critical, score 100.
  let r = ev(oldPc({ minidumps: 1, events: { kernelPower41: null, diskErrors: null, bugchecks: [] } }));
  assert.equal(r.score, 100);
  assert.ok(!r.findings.some((f) => f.severity === 'critical' || f.severity === 'warning'));
  assert.equal(find(r, /^1 old crash dump file on disk/).severity, 'info');
  // Defender switched off beside an active third-party antivirus: not "leftover", no stale definitions, score 100.
  r = ev(withSec(oldPc(), { avProducts: [{ name: 'Windows Defender', state: 393472 }, { name: 'Example Antivirus', state: 266240 }], defenderRTP: false, defenderAV: false, defenderSigAgeDays: 4294967295 }));
  assert.equal(r.score, 100, JSON.stringify(titles(r)));
  assert.ok(!has(r, /Leftover antivirus|definitions out of date/));
  // A program dropped in the all-users Startup folder shows up in the scan, as a note.
  r = ev(oldPc({ startup: [{ name: 'evil.exe', command: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\evil.exe', source: 'StartupFolder' }] }));
  assert.equal(r.score, 100);
  assert.match(find(r, /^1 item starts from a user folder$/).detail, /Startup folder: evil\.exe/);
});

// ---------------------------------------------------------------------------
// The shared sample from the contract
// ---------------------------------------------------------------------------

test('the contract sample fragment (collector 2.0) is read as the contract says', () => {
  const frag = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contract-sample-fragment.json'), 'utf8'));
  const base = oldPc();
  const d = Object.assign({}, base, frag, {
    system: Object.assign({}, base.system, frag.system),
    security: Object.assign({}, base.security, frag.security),
    network: Object.assign({}, base.network, frag.network),
  });
  const r = ev(d);
  const titles = r.findings.map((f) => f.title);
  // UAC on, but administrators are never asked.
  assert.equal(find(r, /^User Account Control never asks administrators$/).severity, 'warning', titles.join(' | '));
  // The firewall is on, but the Private profile lets everything in.
  const fw = find(r, /^Windows Firewall lets every incoming connection in$/);
  assert.equal(fw.severity, 'warning');
  assert.match(fw.summary, /Private networks/);
  assert.ok(!has(r, /partly disabled/));
  // BitLocker: encrypted, protection off.
  assert.ok(has(r, /^System drive encrypted, but protection is switched off$/));
  // Proxy: the account's saved address is switched off (no finding for it); the Chrome policy is on.
  const px = find(r, /^A proxy is switched on$/);
  assert.equal(px.severity, 'warning');
  assert.match(px.summary, /a Chrome policy for the whole PC/);
  assert.ok(!/198\.51\.100\.7/.test(JSON.stringify(px)), 'the switched-off address is not reported as a proxy in use');
  assert.ok(!has(r, /A system proxy is configured/));
  // Policies: value 0 is not set; the others say whose they are.
  const pol = find(r, /^Restrictive policies set on this PC$/);
  assert.match(pol.summary, /Task Manager disabled \(whole PC\); Registry editor disabled \(one user account\)/);
  assert.ok(!/Run menu/.test(pol.summary), 'NoRun is 0: not set');
  // Startup and tasks: Downloads, the top of a drive, Desktop.
  assert.match(find(r, /^2 startup item\(s\) running from an unusual folder$/).summary, /a Downloads folder, the top of a drive/);
  assert.match(find(r, /^1 scheduled task\(s\) running from an unusual folder$/).summary, /a Desktop folder/);
  // Exclusions: a user's Desktop and every .exe.
  assert.match(find(r, /^Antivirus exclusions in suspicious locations$/).summary, /^2 Defender exclusion/);
  // The external drive: notes only, named, and said to be external.
  const ext = r.findings.filter((f) => f.external === true);
  assert.deepEqual(ext.map((f) => f.title).sort(), ['External drive E: marked "dirty"', 'External drive Example Portable 1TB (E:): predicts failure (SMART)']);
  for (const f of ext) { assert.equal(f.severity, 'info'); assert.match(f.summary, /external or USB drive, not part of this PC/); }
  assert.ok(!r.findings.some((f) => f.severity === 'critical'), 'nothing about the USB drive counts against this PC');
  // What was not read: SMART and the system-file check; neither is a core check.
  assert.deepEqual(r.notChecked, [
    { check: 'smart', label: 'Drive SMART readings', reason: 'no-answer' },
    { check: 'imageHealth', label: 'Windows system files', reason: 'timeout' },
  ]);
  assert.equal(r.incomplete, false);
  assert.ok(!has(r, /Component store/i), 'imageHealth null is "not read", not a state');
  // The clock: type NoSync.
  assert.ok(has(r, /^Clock not syncing to the internet$/));
  // Card rows for the same facts.
  const b = card(d);
  assert.equal(row(b, 'uac').state, 'fail');
  assert.equal(row(b, 'uac').found, 'On, but administrators are never asked before changes are made');
  assert.equal(row(b, 'firewall').state, 'fail');
  assert.equal(row(b, 'encryption').state, 'fail');
  assert.match(row(b, 'encryption').found, /encrypted, but protection is switched off/);
});

// ---------------------------------------------------------------------------
// External and USB drives are not "this PC"
// ---------------------------------------------------------------------------

function withUsbDrive(d) {
  d.volumes.push({ drive: 'E:', label: 'Backup', sizeGB: 931, freeGB: 20, freePct: 2, isSystem: false, diskNumber: 2, busType: 'USB', external: true });
  d.physicalDisks.push({ number: 2, friendlyName: 'Example Portable 1TB', mediaType: 'HDD', busType: 'USB', healthStatus: 'Warning', operational: 'Predictive Failure', sizeGB: 931, isSystem: false, external: true, reliabilityRead: true, wearPct: null, temperatureC: 72 });
  d.smart = [{ instance: 'SCSI\\Disk&Ven_Example&Prod_Portable\\000000_0', diskNumber: 2, external: true, reallocatedSectors: 40, pendingSectors: 12, offlineUncorrectable: 3, reportedUncorrectable: 0, powerOnHours: 50000 }];
  d.failurePredict = [{ instance: 'SCSI\\Disk&Ven_Example&Prod_Portable\\000000_0', diskNumber: 2, external: true }];
  d.dirtyVolumes = ['E:'];
  d.optimise = { trimOn: true, weeklyTask: true, volumes: [{ drive: 'C:', media: 'SSD', lastRun: new Date(Date.now() - 86400000).toISOString() }, { drive: 'E:', media: 'SSD', lastRun: null }] };
  d.events = { kernelPower41: null, bugchecks: null, diskErrors: { total: 9, byDisk: [{ harddisk: 2, model: 'Example Portable 1TB', serial: 'EXAMPLE0001', count: 9 }] } };
  return d;
}

test('faults on an external drive are notes: named, said to be external, and never counted against this PC', () => {
  const d = withUsbDrive(newPc());
  const r = ev(d);
  assert.equal(r.score, 100, JSON.stringify(r.findings.filter((f) => f.severity !== 'info' && f.severity !== 'ok').map((f) => f.title)));
  assert.match(r.summary, /no major issues found by this scan$/);
  const ext = r.findings.filter((f) => f.external === true);
  const want = [/nearly full/, /Windows reports it as "Warning"/, /bad sectors \(SMART\)/, /predicts failure \(SMART\)/, /marked "dirty"/, /disk errors in the event log/, /running hot/, /no record of TRIM on this PC/];
  for (const re of want) assert.ok(ext.some((f) => re.test(f.title)), re + ' among ' + ext.map((f) => f.title).join(' | '));
  for (const f of ext) {
    assert.equal(f.severity, 'info', f.title);
    assert.match(f.title, /^External drive /, f.title);
    assert.match(f.title, /E:|Example Portable 1TB/, 'names the drive: ' + f.title);
    assert.match(f.summary, /This is an external or USB drive, not part of this PC\.$/, f.title);
  }
  assert.ok(!r.findings.some((f) => f.external !== true && /E:|Portable/.test(f.title + f.summary)), 'nothing else mentions the USB drive');
  // Left out of the Syncro note, and out of its info count.
  const note = syncro.buildFindingsComment(Object.assign({ data: d }, r), 'Example Shop');
  assert.ok(!/External drive|Portable|E:/.test(note), note);
  assert.match(note, new RegExp('0 critical, 0 warning, ' + (r.counts.info - ext.length) + ' info'));
  // Left out of the report's numbers.
  const f = facts(d);
  assert.equal(f.info, r.counts.info - ext.length);
  assert.equal(f.critical, 0);
  assert.deepEqual(f.cats, {});
});

test('the same faults on an internal drive still count, as before', () => {
  const d = withUsbDrive(newPc());
  for (const v of d.volumes) v.external = false;
  for (const p of d.physicalDisks) p.external = false;
  for (const s of d.smart) s.external = false;
  for (const s of d.failurePredict) s.external = false;
  const r = ev(d);
  assert.ok(!r.findings.some((f) => f.external === true));
  for (const [re, sev] of [[/^E: \(Backup\) is nearly full$/, 'warning'], [/^Drive health: Example Portable 1TB \(E:\)$/, 'critical'], [/^Bad sectors detected \(SMART\): Example Portable 1TB \(E:\)$/, 'critical'],
    [/^Drive predicts imminent failure \(SMART\)$/, 'critical'], [/^Volume marked "dirty": E:$/, 'warning'], [/^Disk I\/O errors in the event log$/, 'critical']]) {
    const f = find(r, re);
    assert.ok(f, re + ' among ' + r.findings.map((x) => x.title).join(' | '));
    assert.equal(f.severity, sev, f.title);
  }
});

test('"external" not known (older scans, or the collector could not tell) is treated as part of this PC', () => {
  const d = withUsbDrive(newPc());
  for (const v of d.volumes) delete v.external;
  for (const p of d.physicalDisks) p.external = null;
  for (const s of d.smart) delete s.external;
  for (const s of d.failurePredict) delete s.external;
  const r = ev(d);
  assert.ok(!r.findings.some((f) => f.external === true));
  assert.ok(r.findings.some((f) => f.severity === 'critical'));
});

test('the Windows drive is the one the collector marks, never "C:" or "the first disk" when it says otherwise', () => {
  const d = newPc();
  // A caddy disk listed first and lettered C: on this boot would be wrong; here
  // Windows is on D: and a data drive holds C:.
  d.volumes = [
    { drive: 'C:', label: 'Data', sizeGB: 931, freeGB: 30, freePct: 3, isSystem: false, diskNumber: 1, busType: 'SATA', external: false },
    { drive: 'D:', label: 'Windows', sizeGB: 238, freeGB: 8, freePct: 3, isSystem: true, diskNumber: 0, busType: 'NVMe', external: false },
  ];
  d.physicalDisks = [
    { number: 1, friendlyName: 'Example HDD 1TB', mediaType: 'HDD', healthStatus: 'Healthy', sizeGB: 931, isSystem: false, external: false },
    { number: 0, friendlyName: 'Example NVMe 256GB', mediaType: 'SSD', healthStatus: 'Healthy', sizeGB: 238, isSystem: true, external: false },
  ];
  const r = ev(d);
  assert.equal(find(r, /^Very low disk space on D: \(Windows\)$/).severity, 'critical');
  assert.equal(find(r, /^C: \(Data\) is nearly full$/).severity, 'warning');
  // An external volume marked as the Windows volume (Windows To Go) is still the Windows drive.
  d.volumes[1].external = true;
  assert.ok(has(ev(d), /^Very low disk space on D:/));
});

test('Windows 11 readiness reads the system drive from the collector\'s marks, and a single disk sent as a bare object', () => {
  const sys = { osArch: '64-bit', cpu: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', cpuCores: 4, ramGB: 8, tpmVersion: '2.0', secureBoot: true, buildNumber: 19045, caption: 'Microsoft Windows 10 Home' };
  const diskRow = (w) => w.rows.find((x) => x.key === 'disk');
  // An external 32 GB stick listed first must not be judged as the system drive.
  let w = win11.assess({ system: sys,
    volumes: [{ drive: 'E:', sizeGB: 29, isSystem: false, diskNumber: 3, external: true }, { drive: 'C:', sizeGB: 237, isSystem: true, diskNumber: 0, external: false }],
    physicalDisks: [{ number: 3, friendlyName: 'Example USB 32GB', sizeGB: 29, external: true }, { number: 0, friendlyName: 'Example NVMe 256GB', sizeGB: 238, isSystem: true }] });
  assert.equal(diskRow(w).state, 'pass');
  assert.match(diskRow(w).found, /^238 GB/);
  // Windows on D:, marked by the collector; no system drive letter given.
  w = win11.assess({ system: sys, volumes: [{ drive: 'C:', sizeGB: 29, isSystem: false, diskNumber: 1 }, { drive: 'D:', sizeGB: 237, isSystem: true, diskNumber: 0 }], physicalDisks: [] });
  assert.match(diskRow(w).found, /^237 GB/);
  // PowerShell sends a list of one as a bare object.
  w = win11.assess({ system: sys, volumes: { drive: 'C:', sizeGB: 237 }, physicalDisks: { friendlyName: 'Example NVMe 256GB', sizeGB: 238, isSystem: true } });
  assert.equal(diskRow(w).state, 'pass');
  assert.match(diskRow(w).found, /^238 GB/);
  // No mark at all (an older scan): C:, as before.
  w = win11.assess({ system: sys, volumes: [{ drive: 'D:', sizeGB: 900 }, { drive: 'C:', sizeGB: 29 }] });
  assert.equal(diskRow(w).state, 'fail');
  // A disk number of null never matches disk 0.
  w = win11.assess({ system: sys, volumes: [{ drive: 'C:', sizeGB: 237, isSystem: true, diskNumber: null }], physicalDisks: [{ number: 0, sizeGB: 29, isSystem: false }] });
  assert.match(diskRow(w).found, /^237 GB/);
});

// ---------------------------------------------------------------------------
// Drive wording: BR-3, BR-4 (names the Drive Health grade), drive named
// ---------------------------------------------------------------------------

test('every internal drive fault names the drive in its title or summary', () => {
  const d = newPc();
  d.physicalDisks.push({ number: 1, friendlyName: 'Example HDD 2TB', mediaType: 'HDD', healthStatus: 'Healthy', sizeGB: 1863, isSystem: false, external: false, reliabilityRead: true });
  d.volumes.push({ drive: 'D:', label: 'Data', sizeGB: 1863, freeGB: 900, freePct: 48, isSystem: false, diskNumber: 1, external: false });
  d.smart = [{ instance: 'IDE\\DiskExample_HDD_2TB\\5&1', diskNumber: 1, external: false, reallocatedSectors: 12, pendingSectors: 0, offlineUncorrectable: 0, reportedUncorrectable: 0, powerOnHours: 44000 }];
  d.failurePredict = [{ instance: 'IDE\\DiskExample_HDD_2TB\\5&1', diskNumber: 1, external: false }];
  let r = ev(d);
  for (const re of [/^Reallocated sectors \(SMART\)$/, /^High drive age$/, /^Drive predicts imminent failure \(SMART\)$/]) {
    const f = find(r, re);
    assert.ok(f, String(re));
    assert.match(f.title + ' ' + f.summary, /Example HDD 2TB \(D:\)/, f.title);
  }
  d.smart[0].reallocatedSectors = 2;
  r = ev(d);
  assert.match(find(r, /^A few reallocated sectors/).summary, /Example HDD 2TB \(D:\)/);
  // An older scan has no disk number: the name comes from the SMART instance path.
  const old = oldPc({ smart: [{ instance: 'SCSI\\Disk&Ven_WDC&Prod_WD10EZEX-08WN4A0\\4&1&0&000000_0', reallocatedSectors: 0, pendingSectors: 8, offlineUncorrectable: 0, reportedUncorrectable: 0, powerOnHours: 100 }] });
  const f = find(ev(old), /^Bad sectors detected \(SMART\)/);
  assert.match(f.title, /WDC WD10EZEX-08WN4A0/);
  assert.match(f.detail, /^Drive: WDC WD10EZEX-08WN4A0\n/);
});

test('Windows "Warning" or "Unhealthy" drive health is Failing, as Drive Health grades it: critical, back up now', () => {
  for (const word of ['Warning', 'Unhealthy']) {
    const d = newPc();
    d.physicalDisks[0].healthStatus = word;
    const f = find(ev(d), /^Drive health: Example NVMe 512GB \(C:\)$/);
    assert.ok(f, word);
    assert.equal(f.severity, 'critical', word);
    assert.match(f.summary, /Drive Health grades a drive Windows reports this way as Failing\./);
    assert.match(f.recommendation, /Back up this drive now and plan a replacement/);
    assert.ok(!/monitor/i.test(f.summary + f.recommendation), 'not "monitor closely"');
  }
  // "Unknown" or blank is Windows not being able to read the status: no alarm.
  for (const word of ['Unknown', '', null]) {
    const d = newPc();
    d.physicalDisks[0].healthStatus = word;
    assert.ok(!has(ev(d), /^Drive health/), String(word));
  }
});

// ---------------------------------------------------------------------------
// Wording: BitLocker (BR-9) and the dirty volume (BR-5)
// ---------------------------------------------------------------------------

test('BitLocker: on says save the key now; off is only "not encrypted" when that was read', () => {
  const bl = (b, extra) => ev(newPc(Object.assign({ bitlocker: b }, extra || {})));
  let r = bl({ protection: 'On', status: 'FullyEncrypted', pct: 100, locked: false });
  let f = find(r, /^BitLocker is on: save the recovery key now$/);
  assert.equal(f.severity, 'info');
  assert.match(f.recommendation, /Save the recovery key now, while Windows still starts: TM Toolset → BIOS → BitLocker pre-work guard\./);
  r = bl({ protection: 'Off', status: 'FullyEncrypted', pct: 100, locked: false });
  f = find(r, /^System drive encrypted, but protection is switched off$/);
  assert.match(f.summary, /fully encrypted, but BitLocker protection is off/);
  assert.ok(!has(r, /not encrypted/));
  r = bl({ protection: 'Off', status: 'FullyDecrypted', pct: 0, locked: false });
  assert.equal(find(r, /^System drive not encrypted$/).summary, 'BitLocker is off and the Windows drive is not encrypted.');
  for (const b of [{ protection: null, status: null, pct: null, locked: null }, { protection: 'Unknown' }, { protection: 'Unknown', status: 'FullyDecrypted' }]) {
    r = bl(b, { notRead: { bitlocker: 'denied' } });
    f = find(r, /^BitLocker could not be read$/);
    assert.ok(f && f.notRead === true && f.severity === 'info', JSON.stringify(b));
    assert.match(f.summary, /does not mean the drive is unencrypted/);
    assert.ok(!has(r, /not encrypted/), JSON.stringify(b));
  }
  // The collector sent nothing and gave a reason.
  r = bl(null, { notRead: { bitlocker: 'no-cmdlet' } });
  assert.ok(has(r, /^BitLocker could not be read$/));
  // Same on the card: never "not encrypted" for a reading that was not made.
  assert.equal(row(card(newPc({ bitlocker: { protection: 'Unknown' } })), 'encryption').state, 'unchecked');
  assert.equal(row(card(newPc({ bitlocker: null, notRead: { bitlocker: 'denied' } })), 'encryption').state, 'unchecked');
  assert.equal(row(card(newPc({ bitlocker: { protection: 'Off', status: 'FullyDecrypted' } })), 'encryption').found, 'The Windows drive is not encrypted');
  assert.equal(row(card(newPc({ bitlocker: { protection: 'On', status: 'FullyEncrypted' } })), 'encryption').state, 'pass');
  // An old scan with only "Off": protection is off; encryption is not claimed either way.
  f = find(ev(oldPc({ bitlocker: { protection: 'Off' } })), /^BitLocker protection is off$/);
  assert.match(f.summary, /Whether the drive itself is encrypted could not be read/);
});

test('a dirty volume: back up first, the right tool for the Windows drive, and Windows may check it by itself at the next restart', () => {
  const d = newPc({ dirtyVolumes: ['C:'] });
  let f = find(ev(d), /^Volume marked "dirty": C:$/);
  assert.equal(f.severity, 'warning');
  assert.match(f.recommendation, /^Back up the files on it first\./);
  assert.match(f.recommendation, /TM Toolset → Repairs → Check Disk \(scan\), or the File-system check on this tab/);
  assert.match(f.recommendation, /runs at the next restart/);
  assert.ok(!/copy the data off before/.test(f.recommendation), 'no drive fault in this scan');
  assert.ok(!/hibernat/i.test(f.summary + f.recommendation));
  // A data drive. This test used to say "no next restart" for one. That was
  // wrong: Windows checks any drive marked this way when the PC next restarts
  // (Microsoft, "fsutil dirty", read 22 December 2026). chkdsk /f still needs none.
  d.volumes.push({ drive: 'D:', label: 'Data', sizeGB: 931, freeGB: 500, freePct: 54, isSystem: false, diskNumber: 1, external: false });
  d.dirtyVolumes = ['D:'];
  f = find(ev(d), /^Volume marked "dirty": D:$/);
  assert.match(f.recommendation, /Windows may run the check by itself at the next restart\./);
  assert.ok(!/A repair of that drive/.test(f.recommendation), f.recommendation);
  assert.match(f.recommendation, /For D:, run chkdsk \/f once the data is safe\./);
  // The scan also shows a drive fault: the data comes off before any chkdsk.
  d.dirtyVolumes = ['C:', 'D:'];
  d.failurePredict = [{ instance: 'IDE\\DiskExample\\1', diskNumber: 0, external: false }];
  f = find(ev(d), /^Volume marked "dirty": C:, D:$/);
  assert.match(f.recommendation, /^Back up the files on them first\. This scan also shows drive faults, so copy the data off before you restart the PC or run any chkdsk: Windows may run the check by itself at the next restart, and a repair writes to the drive\./);
  // An old scan (no marks): C: is the Windows drive.
  f = find(ev(oldPc({ dirtyVolumes: 'C:' })), /^Volume marked "dirty": C:$/);
  assert.match(f.recommendation, /Check Disk \(scan\)/);
});

// ---------------------------------------------------------------------------
// Proxy, policies, exclusions, startup places (the scanner's own tables; the
// agreement with Scam recovery is in rules-crosstab.test.js)
// ---------------------------------------------------------------------------

test('proxy: only a proxy that is switched on is reported; a saved address on an old scan is "could not tell"', () => {
  const px = (proxy, net) => ev(newPc({ network: Object.assign({ proxyServer: null, autoConfig: null, proxy }, net || {}) }));
  const off = { perUser: null, enabled: null, server: null, autoConfig: null };
  const quiet = (r, what) => assert.ok(!r.findings.some((f) => /proxy/i.test(f.title)), what);
  quiet(px({ machine: off, accounts: [{ account: 0, enabled: 0, server: '198.51.100.7:8080', autoConfig: null }], policy: [] }, { proxyServer: '198.51.100.7:8080' }), 'saved, switched off');
  quiet(px({ machine: off, accounts: [], policy: [{ browser: 'chrome', scope: 'machine', account: null, mode: 'direct', server: null, pacUrl: null }, { browser: 'edge', scope: 'user', account: 0, mode: 'system', server: null, pacUrl: null }] }), 'policy says direct or system');
  quiet(px({ machine: off, accounts: [{ account: 0, enabled: 1, server: '', autoConfig: '' }], policy: [] }), 'switched on with no address');
  const on = [
    [{ machine: off, accounts: [{ account: 0, enabled: 1, server: '198.51.100.7:8080', autoConfig: null }], policy: [] }, /a manual proxy for one user account/],
    [{ machine: { perUser: 0, enabled: 1, server: '198.51.100.9:3128', autoConfig: null }, accounts: [], policy: [] }, /a manual proxy for the whole PC/],
    [{ machine: off, accounts: [{ account: 0, enabled: 0, server: null, autoConfig: 'http://wpad.example/proxy.pac' }], policy: [] }, /a set-up script for one user account/],
    [{ machine: off, accounts: [], policy: [{ browser: 'edge', scope: 'user', account: 0, mode: 'pac_script', server: null, pacUrl: 'http://wpad.example/proxy.pac' }] }, /an Edge policy for one user account/],
  ];
  for (const [proxy, words] of on) {
    const f = find(px(proxy), /^A proxy is switched on$/);
    assert.ok(f, JSON.stringify(proxy));
    assert.equal(f.severity, 'warning');
    assert.match(f.summary, words);
    assert.ok(!/198\.51\.100|wpad/.test(f.title + f.summary + f.recommendation), 'the address stays in the detail (the Syncro note sends the summary)');
    assert.match(f.detail, /198\.51\.100|wpad/);
  }
  // The account is numbered, not named: the detail goes into the saved report.
  // (This test used to ask for the name there.)
  const whose = find(px(on[0][0]), /A proxy is switched on/).detail;
  assert.match(whose, /\(user account 1\)/);
  assert.ok(!/Alex Rowan/.test(whose));
  // Old scan: text only.
  const old = ev(oldPc({ network: { proxyServer: '198.51.100.7:8080', autoConfig: null } }));
  const f = find(old, /^A proxy address is saved$/);
  assert.equal(f.severity, 'info');
  assert.equal(f.notRead, true);
  assert.equal(f.summary, 'A proxy address is saved on this PC; this scan could not tell whether it is switched on.');
  assert.ok(!has(old, /A system proxy is configured/));
  assert.ok(!old.findings.some((x) => /proxy is switched on/i.test(x.title)));
});

test('lock-out policies: any value but 0 is set, and the finding says whose it is', () => {
  const pol = (policies, extra) => ev(newPc(Object.assign({ policies }, extra || {})));
  assert.ok(!has(pol([{ id: 'DisableTaskMgr', scope: 'machine', account: null, value: 0 }, { id: 'NoRun', scope: 'user', account: 0, value: 0 }]), /Restrictive policies/));
  const f = find(pol([{ id: 'DisableTaskMgr', scope: 'machine', account: null, value: 1 }, { id: 'DisableRegistryTools', scope: 'user', account: 0, value: 2 }, { id: 'DisableCMD', scope: 'user', account: 0, value: '2' },
    { id: 'NoDesktop', scope: 'user', account: 0, value: 1 }, { id: 'NoRun', scope: 'machine', account: null, value: 1 }, { id: 'NoControlPanel', scope: 'machine', account: null, value: 1 },
    { id: 'NoFolderOptions', scope: 'user', account: 0, value: 1 }, { id: 'SomethingElse', scope: 'machine', account: null, value: 1 }]), /^Restrictive policies set on this PC$/);
  assert.equal(f.severity, 'warning');
  for (const words of ['Task Manager disabled (whole PC)', 'Registry editor disabled (one user account)', 'Command Prompt disabled (one user account)', 'Desktop hidden (one user account)',
    'Run menu removed (whole PC)', 'Control Panel blocked (whole PC)', 'Folder Options removed (one user account)']) assert.ok(f.summary.includes(words), words);
  assert.ok(!/SomethingElse/.test(JSON.stringify(f)));
  // Numbered, never named: the detail goes into the saved report. (This test used
  // to ask for the name there.)
  assert.match(f.detail, /Registry editor disabled: user account 1/);
  assert.ok(!/Alex Rowan/.test(JSON.stringify(f)));
  // The detailed list wins over the old labels; the old labels are used only on an old scan.
  assert.ok(!has(pol([], { policyHijacks: ['Task Manager disabled'] }), /Restrictive policies/));
  const old = find(ev(oldPc({ policyHijacks: ['Task Manager disabled', 'Registry editor disabled'] })), /^Restrictive policies set on this account$/);
  assert.match(old.summary, /Task Manager disabled, Registry editor disabled/);
});

test('Defender exclusions: the risky ones warn, a hidden list is said, placeholders are never counted', () => {
  const ex = (o, extra) => ev(newPc(Object.assign({ defenderExclusions: Object.assign({ paths: [], processes: [], extensions: [], ipAddresses: [], tamperOff: false, hidden: false }, o) }, extra || {})));
  const risky = [
    ['paths', 'C:\\'], ['paths', 'D:'], ['paths', 'C:\\*'], ['paths', 'C:\\setup.exe'], ['paths', 'C:\\Windows'], ['paths', 'C:\\Windows\\System32\\'], ['paths', 'C:\\Program Files (x86)'], ['paths', '%SystemRoot%'], ['paths', 'C:\\Users'], ['paths', 'C:\\Users\\Alex\\Desktop'], ['paths', 'C:\\Users\\Alex\\AppData\\Local\\App'], ['paths', 'C:\\ProgramData\\svc'],
    ['paths', 'C:\\Windows\\Temp\\x'], ['paths', 'D:\\Work\\Temp\\build'], ['paths', 'C:\\$Recycle.Bin\\S-1-5-21'], ['paths', '%TEMP%\\x'], ['processes', 'C:\\Users\\Public\\run.exe'],
    ['extensions', 'exe'], ['extensions', '.ps1'], ['extensions', '*.dll'], ['extensions', 'VBS'], ['extensions', 'msi'], ['extensions', 'com'], ['extensions', 'js'], ['extensions', 'scr'], ['extensions', 'bat'], ['extensions', 'cmd'],
    ['ipAddresses', '198.51.100.20'],
  ];
  for (const [list, value] of risky) {
    const r = ex({ [list]: [value] });
    assert.equal((find(r, /^Antivirus exclusions in suspicious locations$/) || {}).severity, 'warning', list + ' ' + value);
    assert.ok(!r.findings.some((f) => /exclusion\(s\) configured/.test(f.title)), value);
  }
  // An ordinary folder at the top of a drive is a common choice, not a sign of malware.
  const calm = [['paths', 'C:\\Tools'], ['paths', 'D:\\Games\\'], ['paths', 'C:\\Program Files\\Example Accounts\\data'], ['paths', 'D:\\VMs\\disk1'], ['processes', 'C:\\Program Files\\Example\\sync.exe'], ['processes', 'sqlservr.exe'], ['extensions', 'log'], ['extensions', '.vhdx']];
  for (const [list, value] of calm) {
    const r = ex({ [list]: [value] });
    assert.ok(!has(r, /suspicious locations/), value);
    assert.equal(find(r, /^1 antivirus exclusion\(s\) configured$/).severity, 'info', value);
  }
  // A hidden list: said, as a warning; the placeholder Windows prints is not an exclusion.
  let r = ex({ hidden: true, paths: ['N/A: Must be an administrator to view exclusions'], extensions: ['N/A: Must be an administrator to view exclusions'] });
  assert.equal(find(r, /^Defender’s list of what it ignores is hidden$/).severity, 'warning');
  assert.ok(!r.findings.some((f) => /exclusion\(s\) configured|suspicious locations/.test(f.title)), 'placeholders are not counted');
  // The placeholder alone (an older scan, no "hidden" field) is read the same way.
  r = ev(oldPc({ defenderExclusions: { paths: 'N/A: Must be an administrator to view exclusions', processes: null, extensions: null, tamperOff: false } }));
  assert.ok(has(r, /list of what it ignores is hidden/));
  assert.ok(!r.findings.some((f) => /exclusion\(s\) configured/.test(f.title)));
  // Not read: could not check, nothing claimed.
  r = ex({ paths: null, processes: null, extensions: null, ipAddresses: null }, { notRead: { defenderExclusions: 'denied' } });
  assert.ok(!r.findings.some((f) => /exclusion/i.test(f.title) && f.notRead !== true));
  assert.ok(r.notChecked.some((x) => x.check === 'defenderExclusions' && x.reason === 'denied'));
  assert.equal(r.incomplete, true);
});

test('startup items and tasks: where the program runs from decides (contract 5.3)', () => {
  const places = [
    ['C:\\Users\\Alex\\AppData\\Local\\Temp\\upd.exe', 'temp', 'warning'], ['C:\\Windows\\Temp\\x.exe', 'temp', 'warning'],
    ['C:\\Users\\Public\\run.exe', 'public', 'warning'], ['C:/Users/Public/Documents/run.exe', 'public', 'warning'],
    ['C:\\$Recycle.Bin\\S-1-5-21\\a.exe', 'recycle', 'warning'],
    ['C:\\support.exe', 'drive-root', 'warning'], ['D:\\helper.cmd', 'drive-root', 'warning'],
    ['C:\\Users\\Alex\\Downloads\\helper.exe', 'downloads', 'warning'], ['C:\\Users\\Alex\\Desktop\\update.exe', 'desktop', 'warning'],
    ['C:\\Users\\Alex\\OneDrive\\Desktop\\update.exe', 'desktop', 'warning'], ['C:\\Users\\Alex\\OneDrive - Example Ltd\\Downloads\\x.exe', 'downloads', 'warning'],
    ['C:\\Users\\Alex\\Documents\\tool.exe', 'documents', 'note'], ['C:\\Users\\Alex\\OneDrive\\Documents\\tool.exe', 'documents', 'note'],
    ['C:\\Users\\Alex\\AppData\\Local\\Example\\app.exe', 'appdata', 'note'], ['C:\\ProgramData\\Example\\updater.exe', 'programdata', 'note'],
    ['C:\\Users\\Alex\\Videos\\run.exe', 'profile', 'note'],
    ['C:\\Program Files\\Example\\app.exe', '', ''], ['C:\\Windows\\System32\\svchost.exe', '', ''], ['C:\\Tools\\Example\\app.exe', '', ''],
  ];
  for (const [exe, place, grade] of places) {
    assert.deepEqual(rules.startPlace(exe, '"' + exe + '" /background'), { place, grade }, exe);
    // An older scan has no "exe": the same answer from the command line alone.
    assert.deepEqual(rules.startPlace(undefined, '"' + exe + '" /background'), { place, grade }, 'command only: ' + exe);
    assert.deepEqual(rules.startPlace(undefined, exe), { place, grade }, 'bare command: ' + exe);
  }
  // First match wins: Temp inside AppData is Temp; Public is not "a user's Documents".
  assert.equal(rules.startPlace('C:\\Users\\Alex\\AppData\\Local\\Temp\\Downloads\\x.exe', '').place, 'temp');
  // An argument does not make an installed program "run from the Desktop"...
  assert.deepEqual(rules.startPlace('C:\\Program Files\\Example Backup\\backup.exe', '"C:\\Program Files\\Example Backup\\backup.exe" --dest C:\\Users\\Alex\\Desktop\\Backups\\out.zip'), { place: '', grade: '' });
  // ...but a host program runs whatever its argument names.
  assert.equal(rules.startPlace('C:\\Windows\\System32\\wscript.exe', 'wscript.exe C:\\Users\\Alex\\Downloads\\x.vbs').grade, 'warning');
  assert.equal(rules.startPlace('C:\\Windows\\System32\\rundll32.exe', 'rundll32.exe C:\\evil.dll,Start').place, 'drive-root');
  assert.equal(rules.startPlace('C:\\Windows\\System32\\cmd.exe', 'cmd.exe /c C:\\Users\\Public\\run.bat').place, 'public');
  // An unquoted path with a space is not cut at the space.
  assert.deepEqual(rules.startPlace(undefined, 'C:\\Program Files\\Example\\app.exe /min'), { place: '', grade: '' });
  assert.deepEqual(rules.startPlace(undefined, 'C:\\Program Files\\Example\\app /min'), { place: '', grade: '' });

  // In a scan: collector 2.0 lists every task (tasks) and gives each program (exe).
  const d = newPc({
    startup: [
      { name: 'Helper', command: '"C:\\Users\\Alex\\Downloads\\helper.exe" /bg', exe: 'C:\\Users\\Alex\\Downloads\\helper.exe', source: 'Registry', account: 0 },
      { name: 'Chat', command: '"C:\\Users\\Alex\\AppData\\Local\\Example\\chat.exe"', exe: 'C:\\Users\\Alex\\AppData\\Local\\Example\\chat.exe', source: 'Registry', account: 0 },
      { name: 'Driver', command: '"C:\\Program Files\\Example\\tray.exe"', exe: 'C:\\Program Files\\Example\\tray.exe', source: 'Registry' },
      { name: 'note.lnk', command: 'C:\\Users\\Alex\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\note.lnk', source: 'StartupFolder' },
    ],
    tasks: [
      { name: 'Updater', path: '\\', run: 'C:\\Users\\Alex\\Desktop\\update.exe', exe: 'C:\\Users\\Alex\\Desktop\\update.exe' },
      { name: 'Sync', path: '\\Example\\', run: '"C:\\ProgramData\\Example\\sync.exe" /quiet', exe: 'C:\\ProgramData\\Example\\sync.exe' },
    ],
    suspiciousTasks: [{ name: 'Ignored', path: '\\', run: 'C:\\Users\\Public\\old.exe' }],
  });
  const r = ev(d);
  assert.equal(find(r, /^1 startup item\(s\) running from an unusual folder$/).severity, 'warning');
  assert.equal(find(r, /^1 scheduled task\(s\) running from an unusual folder$/).severity, 'warning');
  assert.ok(!JSON.stringify(r.findings).includes('Ignored'), 'tasks is used when present, not suspiciousTasks');
  const note = find(r, /^3 items start from a user folder$/);
  assert.equal(note.severity, 'info');
  assert.match(note.detail, /Startup: Chat/);
  assert.match(note.detail, /Startup folder: note\.lnk/);
  assert.match(note.detail, /Task: \\Example\\Sync/);
  // Temp and Public keep their own wording.
  const t = ev(newPc({ startup: [{ name: 'x', command: '%TEMP%\\x.exe', source: 'Registry' }], tasks: [{ name: 'Pub', path: '\\', run: 'C:\\Users\\Public\\run.vbs', exe: 'C:\\Users\\Public\\run.vbs' }] }));
  assert.ok(has(t, /^1 startup item\(s\) running from a temporary or public folder$/));
  assert.ok(has(t, /^1 scheduled task\(s\) running from a temporary or public folder$/));
  // An older scan: suspiciousTasks is all there is.
  const old = ev(oldPc({ suspiciousTasks: [{ name: 'Old', path: '\\', run: 'C:\\Users\\Public\\old.exe' }] }));
  assert.ok(has(old, /^1 scheduled task\(s\) running from a temporary or public folder$/));
  // The list was cut short: said, as "not everything was checked".
  const cut = find(ev(newPc({ tasksTruncated: true })), /^Not every scheduled task was checked$/);
  assert.ok(cut && cut.notRead === true && cut.severity === 'info');
});

test('the clock: "never syncs" is read from the setting on a 2.0 scan, and from the old words on an old one', () => {
  assert.ok(has(ev(newPc({ timeSync: { service: 'Stopped', type: 'NoSync', source: null } })), /^Clock not syncing to the internet$/));
  assert.ok(!has(ev(newPc({ timeSync: { service: 'Stopped', type: 'NTP', source: null } })), /Clock not syncing/), 'a stopped service on a home PC is normal');
  assert.ok(has(ev(oldPc({ timeSync: { service: 'Running', source: 'Local CMOS Clock' } })), /^Clock not syncing to the internet$/));
  assert.ok(!has(ev(oldPc({ timeSync: { service: 'Stopped', source: null } })), /Clock not syncing/));
});

// ---------------------------------------------------------------------------
// The customer report and the Syncro note
// ---------------------------------------------------------------------------

test('report facts: incomplete, how many checks were not run, and the ESU end date; nothing else new', () => {
  const f = facts(newPc());
  assert.equal(f.incomplete, false);
  assert.equal(f.notChecked, 0);
  assert.equal(f.esuUntil, '');
  assert.equal(f.score, 100);
  // Exactly three new keys on top of what was there before.
  assert.deepEqual(Object.keys(f).sort(), ['activated', 'at', 'avOff', 'cats', 'critical', 'eos', 'esuUntil', 'incomplete', 'info', 'notChecked', 'reboot', 'score', 'warning', 'win11'].sort());
  // Worked out from the scan's data, however the result object was stored.
  const d = newPc({ notRead: { events: 'timeout', imageHealth: 'timeout' }, events: null, imageHealth: null });
  const bare = reportIpc.scanFacts({ data: d, score: 95, counts: { critical: 0, warning: 0, info: 1 }, findings: [], generatedAt: d.generatedAt }, rules);
  assert.equal(bare.incomplete, true);
  assert.equal(bare.notChecked, 2);
  // Nothing readable: no facts.
  assert.equal(reportIpc.scanFacts(null, rules), null);
});

test('cleanScan keeps exactly the three new facts, in their types; an older saved job reads false, 0 and ""', () => {
  const base = { at: NOW, score: 70, critical: 0, warning: 1, info: 2, cats: { Security: 1 }, eos: true, win11: 'no', reboot: false, activated: true, avOff: false };
  const limit = NOW + 1000;
  const old = store.cleanScan(base, limit);
  assert.equal(old.incomplete, false);
  assert.equal(old.notChecked, 0);
  assert.equal(old.esuUntil, '');
  const full = store.cleanScan(Object.assign({}, base, { incomplete: true, notChecked: 6, esuUntil: '2027-10-12', madeUp: 'x', title: 'Bad sectors on Example HDD' }), limit);
  assert.equal(full.incomplete, true);
  assert.equal(full.notChecked, 6);
  assert.equal(full.esuUntil, '2027-10-12');
  assert.ok(!('madeUp' in full) && !('title' in full), 'nothing else is let through');
  // Types are held: a truthy non-boolean is not true; a count is 0 to 100; a date is a real YYYY-MM-DD.
  for (const [k, v, want] of [['incomplete', 'yes', false], ['incomplete', 1, false], ['notChecked', -3, 0], ['notChecked', 5000, 100], ['notChecked', 'six', 0], ['notChecked', null, 0], ['notChecked', 2.4, 2],
    ['esuUntil', '12 October 2027', ''], ['esuUntil', '2027-13-45', ''], ['esuUntil', 20271012, ''], ['esuUntil', '2027-10-12T00:00:00Z', ''], ['esuUntil', '<b>2027-10-12</b>', '']]) {
    assert.equal(store.cleanScan(Object.assign({}, base, { [k]: v }), limit)[k], want, k + ' = ' + JSON.stringify(v));
  }
});

test('the Syncro note leaves out external-drive notes and keeps everything else as it was', () => {
  const result = {
    score: 91, counts: { critical: 0, warning: 1, info: 3 }, generatedAt: '2026-12-21T11:00:00Z', data: { system: { manufacturer: 'Example', model: 'Laptop 15' } },
    findings: [
      { severity: 'warning', category: 'Security', title: 'A proxy is switched on', summary: 'Web traffic is set to go through a proxy.', recommendation: 'Confirm it is expected.' },
      { severity: 'info', category: 'Storage', title: 'External drive E: marked "dirty"', summary: 'Flagged. This is an external or USB drive, not part of this PC.', recommendation: 'Back up first.', external: true },
      { severity: 'info', category: 'Storage', title: 'External drive Example Portable 1TB: SSD wear', summary: 'Worn. This is an external or USB drive, not part of this PC.', external: true },
      { severity: 'info', category: 'Security', title: 'BitLocker is on: save the recovery key now', summary: 'Encrypted.', recommendation: 'Save the key.' },
    ],
  };
  const html = syncro.buildFindingsComment(result, 'Example Shop');
  assert.ok(!/External drive|Portable/.test(html));
  assert.match(html, /0 critical, 1 warning, 1 info/);
  assert.match(html, /<strong>INFO \(1\)<\/strong>/);
  assert.match(html, /A proxy is switched on/);
  assert.match(html, /BitLocker is on: save the recovery key now/);
  // Without any external finding the note is what it was.
  const plain = { score: 90, counts: { critical: 0, warning: 0, info: 1 }, findings: [{ severity: 'info', category: 'System', title: 'A <b>title</b>', summary: 'S' }] };
  const out = syncro.buildFindingsComment(plain, '');
  assert.match(out, /0 critical, 0 warning, 1 info/);
  assert.match(out, /A &lt;b&gt;title&lt;\/b&gt;/);
});

// What the report builder is given for a finished "Virus and malware removal"
// job whose second scan was saved with the job.
function reportInput(scanAfter, branding) {
  const t = NOW;
  return {
    now: t, branding: branding || { name: 'Example Shop', holdClear: false },
    job: { id: 'virus', name: 'Virus removal' },
    live: { os: { name: 'Windows 11 Home', build: '26200' } },
    record: {
      startedAt: t - 3600000, finishedAt: t, updatedAt: t,
      steps: { rescan: { st: 'done', at: t - 60000 } },
      scan: { before: { at: t - 3500000, score: 60, critical: 1, warning: 2, info: 0, cats: {}, eos: false, win11: '' }, after: scanAfter },
    },
  };
}

test('the customer report: "checked it is clear" needs a complete, clean second scan and no open scam job', () => {
  const clean = { at: NOW - 60000, score: 100, critical: 0, warning: 0, info: 1, cats: {}, eos: false, win11: '', incomplete: false, notChecked: 0, esuUntil: '' };
  const verdict = (input) => reportBuild.model(input).verdict;
  const all = (input) => JSON.stringify(reportBuild.model(input));
  assert.match(verdict(reportInput(clean)), /^We have cleaned up your computer and checked it is clear\./);
  // A job saved before the new facts existed reads the same way (false, 0, '').
  const older = Object.assign({}, clean); delete older.incomplete; delete older.notChecked; delete older.esuUntil;
  assert.match(verdict(reportInput(older)), /checked it is clear\./);
  // Held while Scam recovery has a job open on this PC.
  const held = verdict(reportInput(clean, { name: 'Example Shop', holdClear: true }));
  assert.match(held, /^We have cleaned up your computer and checked it again\./);
  assert.ok(!/clear/.test(held));
  // Only a clear "no" from main lets the report say it. (This test used to accept
  // anything but true, so a report whose shop details could not be read claimed
  // "clear" without knowing about an open scam job.)
  for (const b of [{ name: 'Example Shop' }, {}, null, { name: 'Example Shop', holdClear: 'no' }, { name: 'Example Shop', holdClear: null }]) {
    const input = reportInput(clean); input.branding = b;
    assert.match(verdict(input), /checked it again\./, JSON.stringify(b));
  }
  // An incomplete second scan is not a clean bill of health, and the technician page says so.
  const partial = Object.assign({}, clean, { incomplete: true, notChecked: 4, score: 80 });
  assert.match(verdict(reportInput(partial)), /checked it again\./);
  assert.match(all(reportInput(partial)), /scan incomplete \(4 checks could not be run\)/);
  assert.ok(!/scan incomplete/.test(all(reportInput(clean))));
  // A second scan with findings was never "clear".
  assert.match(verdict(reportInput(Object.assign({}, clean, { warning: 1, score: 91 }))), /checked it again\./);
});

test('report:branding carries one yes/no from the scam gate, and nothing else about the job', async () => {
  const handlers = new Map();
  const ipc = { handle: (ch, fn) => handlers.set(ch, fn) };
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tm-scanner-test-'));
  try {
    const mk = (scamGate) => {
      handlers.clear();
      reportIpc.register(ipc, { getDataDir: () => dir, readConfig: async () => ({}), brandName: async () => 'Example Shop', readPcbSettings: async () => ({ handout: {} }), scamGate });
      return handlers.get('report:branding');
    };
    const open = await mk(async () => ({ ok: false, error: 'A scam job is open on this PC.', scamOpen: true, why: 'job-open', jobId: 'scam-20261220T104000Z-00000001' }))();
    assert.equal(open.ok, true);
    assert.equal(open.data.holdClear, true);
    assert.ok(!/scam|job-open|00000001/i.test(JSON.stringify(open)), 'only the yes/no crosses: ' + JSON.stringify(open));
    assert.equal((await mk(async () => null)()).data.holdClear, false);
    assert.equal((await mk(undefined)()).data.holdClear, false, 'no gate wired: not held');
    // A gate that cannot answer fails closed: the report does not claim "clear".
    assert.equal((await mk(async () => { throw new Error('unreadable'); })()).data.holdClear, true);
    assert.deepEqual(Object.keys(open.data).sort(), ['contact', 'holdClear', 'logo', 'name', 'technician']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Scam recovery's PC facts when its own read gave none (SCAM-11 / C7)
// ---------------------------------------------------------------------------

test('scam fallback: the PC facts come from the last Issue Scan\'s data.system', async () => {
  const H = require('../scam-wire/helpers.js');
  const t = H.setup();
  try {
    const ipc = H.fakeIpc();
    const last = { data: { system: { manufacturer: 'Example', model: 'Laptop 15', serial: '5CG1234ABC', caption: 'Microsoft Windows 11 Home', displayVersion: '25H2' } }, sys: { manufacturer: 'Wrong', model: 'Wrong', serial: 'WRONG' } };
    const deps = Object.assign({}, t.deps, {
      readProfiles: async () => ({ profiles: [{ sid: H.SID, name: 'Sam Carter', path: H.PROFILE, lastUseUtc: '2026-12-19T09:00:00Z' }], computer: { model: '', serial: '', windows: '' } }),
      scanner: { getLastResult: () => last },
    });
    H.IPC.register(ipc, deps);
    const r = await ipc.handlers.get('scam:createJob')({ sender: H.fakeSender() }, { profileKey: H.SID, sinceUtc: H.SINCE, ticketNumber: '48213' });
    assert.equal(r.ok, true, JSON.stringify(r));
    const file = JSON.parse(fs.readFileSync(path.join(t.dir, 'scam', r.data.job.jobId, 'setup.json'), 'utf8'));
    assert.deepEqual(file.computer, { model: 'Example Laptop 15', serial: '5CG1234ABC', windows: 'Microsoft Windows 11 Home 25H2' });
  } finally { t.cleanup(); }
});
