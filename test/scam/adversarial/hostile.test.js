'use strict';

// Adversarial: hostile text in collector output. A scammer chooses file names,
// service names, registry values and what a tool writes to its own log.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers.js');
const I = require('../../../src/main/scam/identify.js');
const db = require('../../../src/main/scam/rmm-db.json');
const { S, J, d, file, svc, unin, proc, liveSvc, auto, tlog, pca, fw, syncroRow, ok, scan, LONG_BEFORE, LATER, DL, SUBDOMAIN_STANDIN } = H;

const HOSTILE = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf', '"quoted" name.exe',
  'C:\\Users\\Sam "The Man" Carter\\Down\nloads\\x.exe', 'a\u0000b.exe', '\u202Eexe.fdp.exe', '<img src=x onerror=alert(1)>.exe', '${7*7}',
  "'; DROP TABLE x;--", '..\\..\\..\\windows\\system32\\cmd.exe', 'C:\\' + 'A'.repeat(10240) + '.exe', '\ud83d\ude00'.repeat(300),
  'tool:syncro', 'check:quick.online', 'prog:x', 'ran:quickassist.exe', 'null', 'undefined', 'NaN', '0', 'true',
  'C:\\Windows\\System32\\__proto__\\constructor.exe', 'HKU|__proto__'];

// The contract now enforces its limits (HOS-04), so the rows a test hands in
// must obey them like a collector's: Zone.Identifier text and log lines are
// cut where the collector cuts them. Every other field takes the text whole.
const zoneCut = (s) => s.slice(0, S.ZONE_TEXT_MAX_CHARS);
const lineCut = (s) => s.slice(0, S.TOOLLOG_MAX_LINE_CHARS);
const rowsFor = (h, when) => ({
  'quick.processes': [proc(5000, h, h, 1, 'S-1-5-18', { company: h, product: h, description: h, originalFilename: h, fileVersion: h, sigStatus: 'Valid', signerName: h, signerSubject: h }), proc(5001, h, null, null, null, {})],
  'quick.services': [liveSvc(h, h, 5000, h), liveSvc(h, null, 5001, null, null)],
  'remote.uninstall': [unin('HKU', h, h, h, h, [d(when, 'folder-created')], { displayVersion: h, uninstallString: h })],
  'remote.services': [svc(h, h, h, [d(when, 'service-7045')], { account: h, imagePath: h })],
  'remote.autoruns': [auto('run-key', 'profile', h, h, h, [d(when, 'reg-key-lastwrite')], { command: h }), auto('scheduled-task', 'machine', h, h, null, [], { exeExists: null, enabled: null })],
  'remote.files': [file(h, ['typed-name', 'user-writable'], { company: h, product: h, description: h, originalFilename: h }, [d(when, 'file-created')], { zoneText: zoneCut('[ZoneTransfer]\nZoneId=3\nHostUrl=https://' + h.slice(0, 400) + '/x?token=SECRETTOKEN\nReferrerUrl=' + h) })],
  'remote.prefetch': [{ pfName: h, exeName: h, hash: h, nameCut: true, dates: [d(when, 'prefetch-created')] }],
  'remote.toollogs': [tlog('supremo.log-incoming', 'machine', h, [lineCut(h), lineCut('2026-12-11 10:00:00 ' + h)], [d(when, 'file-created')]), tlog('chrome-remote-desktop.paired-clients', 'machine', h, [], [], { value: h }), tlog('supremo.reg-client-id', 'machine', h, [], [], { value: h })],
  'remote.syncro': [syncroRow('HKLM32', [d(when, 'folder-created')], { keyPath: h, serviceNames: [h, '__proto__'] })],
  'newprog.uninstall': [unin('HKLM64', h, h, h, h, [d(when, 'folder-created')])],
  'newprog.services': [svc(h, h, h, [d(when, 'service-7045')]), svc(h + '2', null, null, [d(when, 'service-7045')])],
  'newprog.files': [file(h + '.msi', ['user-writable'], {}, [d(when, 'file-created')])],
  'newprog.prefetch': [{ pfName: h + 'x', exeName: h, hash: h, nameCut: false, dates: [d(when, 'prefetch-created')] }],
  'newprog.pca': [pca(h, [d(when, 'pca-last-launch')])],
  'newprog.firewall': [fw(h, h, h, [d(when, 'event-time')]), fw(h + '2', null, h, [], { queryUser: true, appExists: null })],
});

test('HOS-P1 hostile text in every field: no crash, tiles equal rows, nothing leaks, Object.prototype untouched', () => {
  let runs = 0;
  for (const h of HOSTILE) for (const when of [LONG_BEFORE, LATER]) {
    for (const extra of [{}, { typedName: h, syncroMatched: false, overrides: { [h]: { owner: 'ours', reason: h + ' reason' }, 'tool:syncro': { owner: 'ours', reason: h + ' because', by: h } }, ourPathPrefixes: [h], routinePublishers: [h], callWindows: [{ fromUtc: h, toUtc: h }], facts: { [h]: true }, host: { utcOffsetMinutes: 0, computerName: h } }]) {
      runs += 1;
      const label = JSON.stringify(h).slice(0, 40);
      let r;
      assert.doesNotThrow(() => { r = scan(rowsFor(h, when), extra); }, label);
      const counted = S.FINDING_STATUSES.reduce((n, s) => n + r.counts[s], 0);
      assert.equal(counted, r.findings.length, label + ': tiles equal rows');
      assert.equal(r.counts.total, r.findings.length, label);
      const out = JSON.stringify(r);
      assert.equal(out.includes(SUBDOMAIN_STANDIN), false, label + ': the Syncro subdomain is in the output');
      assert.equal(out.includes('SECRETTOKEN'), false, label + ': a download address\'s query text is in the output');
      assert.equal(Object.keys(Object.prototype).length, 0, label + ': Object.prototype was changed');
      assert.equal(({}).owner, undefined, label);
    }
  }
  assert.equal(runs, HOSTILE.length * 4);
});

test('HOS-P2 the matcher does not throw on hostile or wrong-typed input', () => {
  for (const h of HOSTILE.concat([null, undefined, 0, {}, [], true])) {
    assert.doesNotThrow(() => I.identifyFile({ path: h, company: h, product: h, description: h, originalFilename: h, sigStatus: 'Valid', signerName: h, signerSubject: h }, db));
    assert.doesNotThrow(() => I.identifyFile(h, db));
    assert.doesNotThrow(() => I.identifyName(h, db));
    assert.doesNotThrow(() => I.identifyService({ name: h, displayName: h, exePath: h }, db));
    assert.doesNotThrow(() => I.identifyUninstall({ keyName: h, displayName: h, publisher: h, installLocation: h }, db));
    assert.doesNotThrow(() => I.matchTypedName(h, db));
  }
});

test('HOS-01 two identical rows from a collector do not give two findings with the same id', () => {
  const u = unin('HKLM64', 'FooTool', 'Foo Tool', 'Foo Ltd', 'C:\\Program Files\\Foo', [d(LATER, 'folder-created')]);
  const r = scan({ 'newprog.uninstall': [u, Object.assign({}, u)] });
  const ids = r.findings.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids: ' + ids.filter((x, i) => ids.indexOf(x) !== i).join(', '));
});

test('HOS-02 a check id named twice in expectedChecks does not give two rows with the same id', () => {
  const r = J.judgeScan({ checks: H.checksFor({}), sinceUtc: H.SINCE, scanUtc: H.SCAN, host: H.HOST, expectedChecks: ['quick.online', 'quick.online'] });
  const ids = r.findings.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'rows: ' + ids.join(', ') + '; tiles ' + JSON.stringify(r.counts));
});

const timed = (fn) => { const t = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t) / 1e6; };

test('HOS-03 readZone stays quick on a large Zone.Identifier (the 1,024-character cut is only in the collector)', () => {
  const ms = timed(() => J.readZone('\n'.repeat(40000)));
  assert.ok(ms < 250, 'readZone took ' + ms.toFixed(0) + ' ms on 40,000 newlines (it grows with the square of the length: 1,000,000 did not finish in two minutes)');
});

test('HOS-04 the contract enforces its own limits (rows, Zone.Identifier text, tool-log lines)', () => {
  const problems = [];
  const zone = file(DL + 'x.exe', ['user-writable'], {}, [d(LATER, 'file-created')], { zoneText: 'x'.repeat(200000) });
  if (!S.validateCheck(ok('newprog.files', [zone])).length) problems.push('zoneText of 200,000 characters accepted (ZONE_TEXT_MAX_CHARS is ' + S.ZONE_TEXT_MAX_CHARS + ')');
  const log = tlog('supremo.log-incoming', 'machine', 'C:\\ProgramData\\SupremoRemoteDesktop\\Log\\Supremo.00.Incoming.log', Array.from({ length: 5000 }, () => 'y'.repeat(5000)), [d(LATER, 'file-created')]);
  if (!S.validateCheck(ok('remote.toollogs', [log])).length) problems.push('5,000 log lines of 5,000 characters accepted (limits are ' + S.TOOLLOG_MAX_LINES + ' lines of ' + S.TOOLLOG_MAX_LINE_CHARS + ')');
  const many = Array.from({ length: 5000 }, (_, i) => ({ interfaceAlias: 'n' + i, media: 'other', connectivity: 'none' }));
  if (!S.validateCheck(ok('quick.online', many)).length) problems.push('5,000 rows accepted for quick.online (maxRows is ' + S.CHECKS['quick.online'].maxRows + ')');
  const longName = unin('HKLM64', 'k', 'd'.repeat(1000000), null, null, [d(LATER, 'reg-key-lastwrite')]);
  if (!S.validateCheck(ok('newprog.uninstall', [longName])).length) problems.push('a 1,000,000-character displayName accepted (no length limit on any text field)');
  assert.deepEqual(problems, []);
});

test('HOS-05 path helpers stay quick on a long run of slashes or quotes', () => {
  const slashes = '\\'.repeat(65534) + 'x';
  const a = timed(() => S.pathKey(slashes));
  const b = timed(() => I.identifyUninstall({ keyName: 'k', displayName: 'd', publisher: null, installLocation: slashes }, db));
  const c = timed(() => I.identifyName('C:\\' + '"'.repeat(65534) + '\\x.exe', db));
  assert.ok(a < 250 && b < 250 && c < 250, 'pathKey ' + a.toFixed(0) + ' ms, identifyUninstall ' + b.toFixed(0) + ' ms, identifyName ' + c.toFixed(0) + ' ms on 65,534 characters (each doubles fourfold with length)');
});

test('HOS-06 the host read from a Zone.Identifier is a host name and nothing else', () => {
  const host = (line) => J.readZone('[ZoneTransfer]\r\nZoneId=3\r\n' + line + '\r\n').host;
  assert.equal(host('HostUrl=https://user:pw@files.example:8443/a?t=1'), 'files.example');
  const odd = {
    'HostUrl=https://dl.example\\secret-token-123\\file.exe': host('HostUrl=https://dl.example\\secret-token-123\\file.exe'),
    'HostUrl=https://<b>x</b>.example/a': host('HostUrl=https://<b>x</b>.example/a'),
    'HostUrl=https://files.example evil words here/a': host('HostUrl=https://files.example evil words here/a'),
    'HostUrl=file://C:/Users/Sam%20Carter/secret.exe': host('HostUrl=file://C:/Users/Sam%20Carter/secret.exe'),
  };
  const wrong = Object.entries(odd).filter(([, v]) => v !== null && !/^[a-z0-9.-]+$/.test(v)).map(([k, v]) => k + ' -> ' + JSON.stringify(v));
  assert.deepEqual(wrong, []);
});

test('HOS-07 isIsoUtc refuses dates that do not exist', () => {
  const accepted = ['2026-02-31T00:00:00Z', '2026-12-10T24:00:00Z', '2026-04-31T12:00:00Z'].filter((v) => S.isIsoUtc(v));
  assert.deepEqual(accepted, [], 'accepted as real dates (JavaScript rolls them forward to another day)');
});

test('HOS-08 a nonsense time-zone offset from the host block is not used to print dates', () => {
  const r = scan({ 'remote.files': [file('C:\\Program Files (x86)\\Supremo\\Supremo.exe', ['uninstall'], H.signed('Nanosystems S.r.l.', { product: 'Supremo Remote Desktop', originalFilename: 'Supremo.exe' }), [d(LONG_BEFORE, 'file-created')])] },
    { host: { computerName: 'DESKTOP-7Q2K', utcOffsetMinutes: 1e9 } });
  assert.doesNotMatch(H.allText(r), /\b3926\b/, 'a date from 2025 is printed as the year 3926');
});
