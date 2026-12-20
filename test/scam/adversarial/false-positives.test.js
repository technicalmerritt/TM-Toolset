'use strict';

// Adversarial: ordinary programs that must not be called remote-control tools.
// The real list (rmm-db.json) and the real matcher are used throughout.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers.js');
const I = require('../../../src/main/scam/identify.js');
const db = require('../../../src/main/scam/rmm-db.json');
const { d, file, unin, svc, signed, scan, runFixture, facts, LONG_BEFORE, LATER } = H;

const F = (p, name, more) => Object.assign(facts(signed(name, more)), { path: p });
const U = (displayName, publisher, installLocation) => ({ keyName: displayName, displayName, publisher: publisher || null, installLocation: installLocation || null });

// ---- the matcher on its own ------------------------------------------------------

test('FP-P1 backup, maker-support and printer programs are not findings', () => {
  const files = {
    'Uranium Backup': F('C:\\Program Files (x86)\\Uranium Backup\\Uranium.exe', 'Nanosystems S.r.l.', { product: 'Uranium Backup', originalFilename: 'Uranium.exe' }),
    'Uranium Backup service': F('C:\\Program Files (x86)\\Uranium Backup\\UraniumService.exe', 'NANOSYSTEMS S.R.L.', { product: 'Uranium Backup' }),
    'Iperius Backup': F('C:\\Program Files (x86)\\Iperius Backup\\Iperius.exe', 'ENTER S.R.L.', { product: 'Iperius Backup' }),
    'Iperius Backup service': F('C:\\Program Files (x86)\\Iperius Backup\\IperiusService.exe', 'ENTER S.R.L.', { product: 'Iperius Backup Service' }),
    'AOMEI Backupper': F('C:\\Program Files (x86)\\AOMEI\\AOMEI Backupper\\7.3\\Backupper.exe', 'AOMEI International Network Limited', { product: 'AOMEI Backupper' }),
    'AOMEI Partition Assistant': F('C:\\Program Files (x86)\\AOMEI Partition Assistant\\PartAssist.exe', 'AOMEI International Network Limited', { product: 'AOMEI Partition Assistant' }),
    'HP Support Assistant': F('C:\\Program Files (x86)\\HP\\HP Support Framework\\HPSF.exe', 'HP Inc.', { product: 'HP Support Assistant' }),
    'HP Support Solutions': F('C:\\Program Files (x86)\\Hewlett-Packard\\HP Support Solutions\\HPSupportSolutionsFrameworkService.exe', 'HP Inc.', { product: 'HP Support Solutions Framework' }),
    'Dell SupportAssist': F('C:\\Program Files\\Dell\\SupportAssistAgent\\bin\\SupportAssistAgent.exe', 'Dell Inc', { product: 'Dell SupportAssist' }),
    'Dell SupportAssist Remediation': F('C:\\Program Files\\Dell\\SARemediation\\agent\\DellSupportAssistRemedationService.exe', 'Dell Inc', { product: 'Dell SupportAssist Remediation' }),
    'PuTTY': F('C:\\Program Files\\PuTTY\\putty.exe', 'Simon Tatham', { product: 'PuTTY suite', originalFilename: 'PuTTY' }),
    'Canon Remote UI': F('C:\\Program Files (x86)\\Canon\\IJ Network Tool\\Remote UI.exe', 'Canon Inc.', { product: 'Canon Remote UI', description: 'Remote UI Launcher' }),
    'Epson Remote Print': F('C:\\Program Files (x86)\\Epson Software\\Epson Remote Print\\EpsonRemotePrint.exe', 'SEIKO EPSON CORPORATION', { product: 'Epson Remote Print' }),
    'Brother Remote Setup': F('C:\\Program Files (x86)\\Brother\\Brmfl14c\\RemoteSetup.exe', 'Brother Industries, Ltd.', { product: 'Remote Setup', description: 'Remote Setup Program' }),
    'Radmin VPN': F('C:\\Program Files (x86)\\Radmin VPN\\RvRvpnGui.exe', 'Famatech Corp.', { product: 'Radmin VPN' }),
    'Google Chrome': F('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'Google LLC', { product: 'Google Chrome' }),
    'OneDrive': F('C:\\Users\\Sam Carter\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe', 'Microsoft Corporation', { product: 'Microsoft OneDrive' }),
    'Lenovo Vantage': F('C:\\Program Files (x86)\\Lenovo\\VantageService\\3.13\\LenovoVantageService.exe', 'Lenovo', { product: 'Lenovo Vantage Service' }),
  };
  for (const [label, f] of Object.entries(files)) {
    const r = I.identifyFile(f, db);
    assert.equal(r.finding, false, label + ' was matched to ' + r.tool + ' (' + r.level + ': ' + JSON.stringify(r.reasons) + ')');
  }
  for (const u of [U('Uranium Backup', 'Nanosystems S.r.l.', 'C:\\Program Files (x86)\\Uranium Backup'), U('Iperius Backup', 'Enter Srl'), U('AOMEI Backupper Standard', 'AOMEI International Network Limited'),
    U('HP Support Assistant', 'HP Inc.'), U('Dell SupportAssist', 'Dell Inc.'), U('PuTTY release 0.81 (64-bit)', 'Simon Tatham'), U('Canon Remote UI'), U('Epson Remote Print'), U('Brother Remote Setup'), U('Radmin VPN 1.4', 'Famatech')]) {
    const r = I.identifyUninstall(u, db);
    assert.equal(r.finding, false, 'installed entry "' + u.displayName + '" was matched to ' + r.tool + ' (' + r.level + ')');
  }
  for (const s of [{ name: 'UraniumService', displayName: 'Uranium Backup Service', exePath: 'C:\\Program Files (x86)\\Uranium Backup\\UraniumService.exe' }, { name: 'HPSupportSolutionsFrameworkService', displayName: 'HP Support Solutions Framework Service', exePath: null },
    { name: 'SupportAssistAgent', displayName: 'Dell SupportAssist', exePath: null }, { name: 'TermService', displayName: 'Remote Desktop Services', exePath: 'C:\\Windows\\System32\\termsrv.dll' },
    { name: 'RemoteRegistry', displayName: 'Remote Registry', exePath: null }, { name: 'RemoteAccess', displayName: 'Routing and Remote Access', exePath: null }, { name: 'WinRM', displayName: 'Windows Remote Management (WS-Management)', exePath: null }]) {
    const r = I.identifyService(s, db);
    assert.equal(r.finding, false, 'service ' + s.name + ' was matched to ' + r.tool);
  }
});

test('FP-P2 NVDA is the accessibility tool, Tailscale is context only, PuTTY is not matched', () => {
  const nvda = I.identifyFile(F('C:\\Program Files (x86)\\NVDA\\nvda.exe', 'NV Access Limited', { product: 'NVDA', company: 'NV Access' }), db);
  assert.equal(nvda.tool, 'nvda');
  assert.equal(nvda.remoteControl, false);
  const ts = I.identifyFile(F('C:\\Program Files\\Tailscale\\tailscaled.exe', 'Tailscale Inc.', { product: 'Tailscale' }), db);
  assert.equal(ts.remoteControl, false);
  assert.equal(I.identifyName('putty.exe', db).tool, null);
});

test('FP-04 an installed entry published by Microsoft or Google is not "like" a remote-control program', () => {
  for (const u of [U('Google Chrome', 'Google LLC'), U('Microsoft Edge', 'Microsoft Corporation'), U('Microsoft 365 Apps for business - en-gb', 'Microsoft Corporation'), U('Google Drive', 'Google LLC')]) {
    const r = I.identifyUninstall(u, db);
    assert.equal(r.tool, null, '"' + u.displayName + '" came back as ' + r.tool + ' (' + r.level + ', ' + JSON.stringify(r.reasons) + ')');
  }
});

test('FP-05 a program whose whole name is one everyday word is not a certain match on the name alone', () => {
  const r = I.identifyUninstall(U('Level', 'Some Spirit-Level App Ltd'), db);
  assert.equal(r.finding, false, 'installed entry "Level" from another publisher came back as ' + r.tool + ' (' + r.level + ')');
});

// ---- through the judgement ---------------------------------------------------------

test('FP-P3 backup tools, PuTTY, Tailscale and NVDA that were here before: no rows, nothing to decide', () => {
  const r = scan({
    'remote.files': [file('C:\\Program Files (x86)\\Uranium Backup\\Uranium.exe', ['uninstall'], signed('Nanosystems S.r.l.', { product: 'Uranium Backup' }), [d(LONG_BEFORE, 'file-created')]),
      file('C:\\Program Files (x86)\\Iperius Backup\\Iperius.exe', ['uninstall'], signed('ENTER S.R.L.', { product: 'Iperius Backup' }), [d(LONG_BEFORE, 'file-created')]),
      file('C:\\Program Files (x86)\\AOMEI Backupper\\Backupper.exe', ['uninstall'], signed('AOMEI International Network Limited', { product: 'AOMEI Backupper' }), [d(LONG_BEFORE, 'file-created')]),
      file('C:\\Program Files\\Tailscale\\tailscaled.exe', ['service'], signed('Tailscale Inc.', { product: 'Tailscale' }), [d(LONG_BEFORE, 'file-created')]),
      file('C:\\Program Files\\PuTTY\\putty.exe', ['uninstall'], signed('Simon Tatham', { product: 'PuTTY suite' }), [d(LONG_BEFORE, 'file-created')]),
      file('C:\\Program Files (x86)\\NVDA\\nvda.exe', ['autorun'], signed('NV Access Limited', { product: 'NVDA', company: 'NV Access' }), [d(LONG_BEFORE, 'file-created')])],
    'remote.uninstall': [unin('HKLM32', 'Uranium Backup', 'Uranium Backup', 'Nanosystems S.r.l.', 'C:\\Program Files (x86)\\Uranium Backup', [d(LONG_BEFORE, 'folder-created')])],
  });
  assert.equal(r.summary.headline, 'nothing-found');
  assert.equal(r.counts['needs-decision'], 0);
  assert.equal(r.findings.filter((f) => f.kind !== 'check').length, 0);
  H.tilesEqualRows(r, 'ordinary tools');
});

test('FP-P4 Uranium Backup installed since the date is never called Supremo', () => {
  const r = scan({
    'remote.files': [file('C:\\Program Files (x86)\\Uranium Backup\\Uranium.exe', ['uninstall'], signed('Nanosystems S.r.l.', { product: 'Uranium Backup' }), [d(LATER, 'file-created')])],
    'newprog.uninstall': [unin('HKLM32', 'Uranium Backup', 'Uranium Backup', 'Nanosystems S.r.l.', 'C:\\Program Files (x86)\\Uranium Backup', [d(LATER, 'folder-created')])],
  });
  assert.equal(r.findings.some((f) => f.kind === 'remote-tool'), false);
  assert.doesNotMatch(H.allText(r), /Supremo/);
});

test('FP-01 HP Support Solutions updated since the date is not an "action" row that "behaves like" remote control', () => {
  const r = runFixture('oem-tools-updated.json');
  const f = r.findings.find((x) => x.kind === 'new-program' && /hpsupportsolutions/i.test(x.id));
  assert.ok(!f || !(f.severity === 'action' && f.group === 'acts-like-remote-control'), f && (f.group + ' / ' + f.severity + ': ' + f.why.join(' ')));
});

test('FP-02 a signed Brother printer "Remote Setup" tool is not an "action" row that "behaves like" remote control', () => {
  const r = runFixture('oem-tools-updated.json');
  const f = r.findings.find((x) => x.kind === 'new-program' && /remotesetup/i.test(x.id));
  assert.ok(!f || !(f.severity === 'action' && f.group === 'acts-like-remote-control'), f && (f.group + ' / ' + f.severity + ': ' + f.why.join(' ')));
});

test('FP-03 Google Chrome installed since the date is not described as like a remote-control program', () => {
  const r = scan({ 'newprog.uninstall': [unin('HKLM64', 'Google Chrome', 'Google Chrome', 'Google LLC', 'C:\\Program Files\\Google\\Chrome\\Application', [d(LATER, 'folder-created'), d(LATER, 'reg-key-lastwrite')])] });
  assert.doesNotMatch(H.allText(r), /in common with a remote-control program/);
});

test('FP-P5 Tailscale and NVDA arriving since the date: shown, but never offered for removal as a scammer\'s tool', () => {
  const r = scan({
    'remote.files': [file('C:\\Program Files\\Tailscale\\tailscaled.exe', ['service'], signed('Tailscale Inc.', { product: 'Tailscale' }), [d(LATER, 'file-created')]),
      file('C:\\Program Files (x86)\\NVDA\\nvda.exe', ['autorun'], signed('NV Access Limited', { product: 'NVDA', company: 'NV Access' }), [d(LATER, 'file-created')])],
    'remote.services': [svc('Tailscale', 'Tailscale', 'C:\\Program Files\\Tailscale\\tailscaled.exe', [d(LATER, 'reg-key-lastwrite'), d(LATER, 'service-7045')])],
  });
  const nvda = r.findings.find((f) => /nvda/.test(f.id));
  assert.ok(nvda, 'NVDA has a row');
  assert.notEqual(nvda.severity, 'action');
  assert.match(H.textOf(nvda), /screen reader|accessib/i);
  const ts = r.findings.find((f) => /tailscale/.test(f.id));
  assert.ok(ts, 'Tailscale has a row');
  assert.equal(ts.offerRemoval, false);
  H.tilesEqualRows(r, 'tailscale+nvda');
});
