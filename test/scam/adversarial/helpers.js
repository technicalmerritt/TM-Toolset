'use strict';

// Shared builders for the adversarial tests. Every row is written by hand to
// the shapes in src/main/scam/schema.js and is checked against the contract
// before it is used, so a test can never fail (or pass) on rows the contract
// would refuse. Everything is made up: Sam Carter, DESKTOP-7Q2K, .example.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../../../src/main/scam/schema.js');
const J = require('../../../src/main/scam/judge.js');

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const DL = PROFILE + '\\Downloads\\';
const SINCE = '2026-12-10T09:00:00Z';
const SCAN = '2026-12-20T10:30:00Z';
const HOST = { computerName: 'DESKTOP-7Q2K', utcOffsetMinutes: 0 };
const BEFORE = '2026-08-01T10:00:00Z';
const LONG_BEFORE = '2025-03-01T10:00:00Z';
const INSIDE = '2026-12-10T14:00:00Z';
const LATER = '2026-12-12T11:00:00Z';

const d = (utc, source) => ({ utc, source });
const facts = (o) => Object.assign({ company: null, product: null, description: null, originalFilename: null, fileVersion: null, sigStatus: 'NotSigned', signerName: null, signerSubject: null, isOsBinary: false }, o || {});
const signed = (name, more) => Object.assign({ company: name, sigStatus: 'Valid', signerName: name, signerSubject: 'CN=' + name + ', O=' + name + ', C=GB' }, more || {});
const MS = { company: 'Microsoft Corporation', product: 'Microsoft Windows Operating System', sigStatus: 'Valid', signerName: 'Microsoft Windows', signerSubject: 'CN=Microsoft Windows, O=Microsoft Corporation, C=US', isOsBinary: true };
const proc = (pid, name, p, sessionId, ownerSid, f, start) => Object.assign({ pid, name, path: p, sessionId, ownerSid }, facts(f), { dates: [d(start || '2026-12-20T08:01:10Z', 'process-start')] });
const liveSvc = (name, displayName, pid, exePath, startMode) => ({ name, displayName, pid, startMode: startMode || 'auto', account: 'LocalSystem', exePath });
const unin = (hive, keyName, displayName, publisher, installLocation, dates, extra) => Object.assign({ hive, keyName, displayName, publisher, displayVersion: null, installLocation, uninstallString: null, systemComponent: false, dates }, extra || {});
const svc = (name, displayName, exePath, dates, extra) => Object.assign({ name, displayName, state: 'running', startMode: 'auto', account: 'LocalSystem', imagePath: exePath ? '"' + exePath + '"' : null, exePath, exeExists: exePath ? true : null, dates }, extra || {});
const auto = (kind, scope, location, name, exePath, dates, extra) => Object.assign({ kind, scope, location, name, command: exePath ? '"' + exePath + '"' : null, exePath, exeExists: true, enabled: true, dates }, extra || {});
const file = (p, origins, f, dates, extra) => Object.assign({ path: p, origins, exists: true, cloudOnly: false, sizeBytes: 1048576 }, facts(f), { zoneText: null, dates }, extra || {});
const pf = (exeName, hash, created, modified) => ({ pfName: exeName + '-' + hash + '.pf', exeName, hash, nameCut: exeName.length >= 29, dates: [d(created, 'prefetch-created'), d(modified, 'prefetch-modified')] });
const tlog = (artefact, scope, p, lines, dates, extra) => Object.assign({ artefact, scope, path: p, sizeBytes: lines.length ? 4096 : null, contentRead: lines.length > 0, lines, linesCut: false, value: null, eventId: null, dates }, extra || {});
const pca = (p, dates) => ({ file: 'PcaAppLaunchDic', path: p, recordType: null, product: null, company: null, fileVersion: null, programId: null, dates });
const fw = (ruleId, name, appPath, dates, extra) => Object.assign({ ruleId, name, action: 'allow', direction: 'in', active: true, appPath, appExists: true, queryUser: false, dates }, extra || {});
// shopSubdomain is a stand-in: it must never appear in any output.
const SUBDOMAIN_STANDIN = 'zz-subdomain-standin-example';
const syncroRow = (regView, dates, extra) => Object.assign({ regView, keyPath: regView === 'none' ? null : 'HKLM\\SOFTWARE\\WOW6432Node\\RepairTech\\Syncro', shopSubdomain: regView === 'none' ? null : SUBDOMAIN_STANDIN, hasUuid: regView !== 'none', serviceNames: ['Syncro', 'SyncroOvermind'], serviceRunning: true, dates }, extra || {});

const ok = (id, rows, coverageFrom) => ({ id, status: rows.length ? 'ok' : 'empty', rows, coverageFrom: coverageFrom || null, ms: 100, error: null });
const bad = (id, status, error, rows) => ({ id, status, rows: rows || [], coverageFrom: null, ms: 40, error });

// The checks whose contract defines a coverage date get one that reaches back
// past the chosen date, unless a test says otherwise.
const COVERAGE = { 'remote.prefetch': '2026-10-01T07:30:00Z', 'newprog.services': '2026-09-15T06:00:00Z', 'newprog.prefetch': '2026-10-01T07:30:00Z', 'newprog.pca': '2026-11-01T00:00:00Z' };

// Ordinary rows that stand in for "the rest of Windows" (five checks can never be empty).
const BASE = {
  'quick.online': [{ interfaceAlias: 'Wi-Fi', media: 'wifi', connectivity: 'internet' }],
  'quick.processes': [proc(4012, 'explorer.exe', 'C:\\Windows\\explorer.exe', 1, SID, MS)],
  'quick.services': [liveSvc('Spooler', 'Print Spooler', 2100, 'C:\\Windows\\System32\\spoolsv.exe')],
  'remote.uninstall': [unin('HKLM64', '7-Zip', '7-Zip 24.08 (x64)', 'Igor Pavlov', 'C:\\Program Files\\7-Zip', [d('2024-09-12T16:45:00Z', 'reg-key-lastwrite'), d('2024-09-12T16:44:30Z', 'folder-created')])],
  'remote.services': [svc('Spooler', 'Print Spooler', 'C:\\Windows\\System32\\spoolsv.exe', [d('2024-05-01T08:00:00Z', 'reg-key-lastwrite')])],
  'remote.prefetch': [pf('EXPLORER.EXE', '0A1B2C3D', '2026-10-01T07:30:00Z', '2026-12-20T08:01:20Z')],
};

/** The 16 settled checks for a scan: ordinary rows plus the rows given. */
function checksFor(rows, o) {
  const opts = o || {};
  const checks = S.CHECK_IDS.map((id) => {
    if (opts.checks && Object.prototype.hasOwnProperty.call(opts.checks, id)) return opts.checks[id];
    const cov = opts.coverage && Object.prototype.hasOwnProperty.call(opts.coverage, id) ? opts.coverage[id] : COVERAGE[id];
    return ok(id, (BASE[id] || []).concat((rows && rows[id]) || []), cov);
  });
  if (!opts.allowInvalid) for (const c of checks) assert.deepEqual(S.validateCheck(c), [], 'the test\'s own rows for ' + c.id + ' do not match the contract');
  return checks;
}

/** judgeScan with the REAL matcher (identify.js + rmm-db.json) unless deps says otherwise. */
function scan(rows, extra, o) {
  const opts = o || {};
  const checks = checksFor(rows, opts);
  return J.judgeScan(Object.assign({ checks, sinceUtc: SINCE, scanUtc: SCAN, host: HOST }, extra || {}), opts.deps);
}

const find = (r, id) => r.findings.find((f) => f.id === id);
const idsOf = (r, status) => r.findings.filter((f) => !status || f.status === status).map((f) => f.id);
const textOf = (f) => [f.title].concat(f.why).join(' ');

/** Tiles equal rows, whatever went in. */
function tilesEqualRows(r, label) {
  const n = r.findings.length;
  assert.equal(r.counts.total, n, label + ': total');
  assert.equal(S.FINDING_STATUSES.reduce((sum, s) => sum + r.counts[s], 0), n, label + ': the five tiles add up to the rows');
  for (const s of S.FINDING_STATUSES) assert.equal(r.counts[s], r.findings.filter((f) => f.status === s).length, label + ': tile ' + s);
  const ids = r.findings.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, label + ': finding ids are unique');
}

const loadFixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

/** A fixture's rows through judgeScan, on top of the ordinary rows. `extra` adds to or replaces the fixture's own. */
function runFixture(name, extra, o) {
  const fx = loadFixture(name);
  return scan(fx.rows, Object.assign({}, fx.extra, extra || {}), o);
}

/** The words a technician would read: headline, every title and every reason. */
const allText = (r) => [r.summary.text, r.reinstall.text].concat(r.findings.map(textOf)).join(' ');

module.exports = {
  S, J, SID, PROFILE, DL, SINCE, SCAN, HOST, BEFORE, LONG_BEFORE, INSIDE, LATER, SUBDOMAIN_STANDIN, COVERAGE, BASE, MS,
  d, facts, signed, proc, liveSvc, unin, svc, auto, file, pf, tlog, pca, fw, syncroRow, ok, bad,
  checksFor, scan, find, idsOf, textOf, tilesEqualRows, loadFixture, runFixture, allText,
};
