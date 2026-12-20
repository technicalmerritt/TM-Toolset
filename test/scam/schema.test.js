'use strict';

// Tests for src/main/scam/schema.js, the shared contract of the Scam recovery
// engine. Run with: node --test test/scam/
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, invented IDs and
// .example addresses. This repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const S = require('../../src/main/scam/schema.js');

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const T0 = '2026-12-09T00:00:00Z';
const PROBE = path.join(__dirname, 'fixtures', 'contract-probe.ps1');

const clone = (o) => JSON.parse(JSON.stringify(o));
const d = (utc, source) => ({ utc, source });
const facts = (over) => Object.assign({
  company: 'Nanosystems S.r.l.', product: 'Supremo Remote Desktop', description: 'Supremo', originalFilename: 'Supremo.exe', fileVersion: '5.1.1.0',
  sigStatus: 'Valid', signerName: 'Nanosystems S.r.l.', signerSubject: 'CN=Nanosystems S.r.l., O=Nanosystems S.r.l., L=Roma, C=IT', isOsBinary: false,
}, over || {});

// One believable row for every row shape.
const SAMPLE = {
  network: { interfaceAlias: 'Wi-Fi', media: 'wifi', connectivity: 'internet' },
  process: Object.assign({ pid: 4312, name: 'Supremo.exe', path: PROFILE + '\\Downloads\\Supremo.exe', sessionId: 1, ownerSid: SID },
    facts(), { dates: [d('2026-12-10T14:02:11Z', 'process-start')] }),
  liveService: { name: 'SupremoService', displayName: 'Supremo Service', pid: 2280, startMode: 'auto', account: 'LocalSystem', exePath: 'C:\\ProgramData\\SupremoRemoteDesktop\\SupremoService.exe' },
  uninstall: {
    hive: 'HKLM32', keyName: 'AnyDesk', displayName: 'AnyDesk', publisher: 'AnyDesk Software GmbH', displayVersion: '9.0.1',
    installLocation: 'C:\\Program Files (x86)\\AnyDesk', uninstallString: '"C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe" --uninstall', systemComponent: false,
    dates: [d('2026-12-10T00:00:00Z', 'uninstall-installdate'), d('2026-12-10T14:05:40.1234567Z', 'reg-key-lastwrite')],
  },
  service: {
    name: 'SupremoService', displayName: 'Supremo Service', state: 'running', startMode: 'auto', account: 'LocalSystem',
    imagePath: '"C:\\ProgramData\\SupremoRemoteDesktop\\SupremoService.exe" -service', exePath: 'C:\\ProgramData\\SupremoRemoteDesktop\\SupremoService.exe', exeExists: true,
    dates: [d('2026-12-10T14:06:02Z', 'service-7045')],
  },
  autorun: {
    kind: 'run-key', scope: 'profile', location: 'HKEY_USERS\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'UltraViewer',
    command: '"C:\\Program Files (x86)\\UltraViewer\\UltraViewer_Desktop.exe" /startup', exePath: 'C:\\Program Files (x86)\\UltraViewer\\UltraViewer_Desktop.exe', exeExists: true, enabled: true, dates: [],
  },
  file: Object.assign({ path: PROFILE + '\\Downloads\\Supremo.exe', origins: ['user-writable', 'typed-name'], exists: true, cloudOnly: false, sizeBytes: 9876543 },
    facts(), {
      zoneText: '[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://secure-bank-help.example/\r\nHostUrl=https://downloads.example/Supremo.exe\r\n',
      dates: [d('2026-12-10T14:01:55Z', 'file-created'), d('2026-11-02T09:00:00Z', 'file-modified')],
    }),
  prefetch: { pfName: 'SUPREMO.EXE-1A2B3C4D.pf', exeName: 'SUPREMO.EXE', hash: '1A2B3C4D', nameCut: false, dates: [d('2026-12-10T14:02:21Z', 'prefetch-created'), d('2026-12-10T15:40:03Z', 'prefetch-modified')] },
  toollog: {
    artefact: 'supremo.log-incoming', scope: 'machine', path: 'C:\\ProgramData\\SupremoRemoteDesktop\\Log\\Supremo.00.Incoming.log', sizeBytes: 2048, contentRead: true,
    lines: ['2026-12-10 14:03:07:120 [Incoming] connection from WIN-EXAMPLE01'], linesCut: false, value: null, eventId: null,
    dates: [d('2026-12-10T14:03:07Z', 'file-created'), d('2026-12-10T15:39:50Z', 'file-modified')],
  },
  syncro: { regView: 'HKLM32', keyPath: 'HKLM\\SOFTWARE\\WOW6432Node\\RepairTech\\Syncro', shopSubdomain: 'example-shop', hasUuid: true, serviceNames: ['Syncro', 'SyncroOvermind'], serviceRunning: true, dates: [] },
  pca: { file: 'PcaAppLaunchDic', path: PROFILE + '\\Downloads\\Supremo.exe', recordType: null, product: null, company: null, fileVersion: null, programId: null, dates: [d('2026-12-10T14:02:11.000Z', 'pca-last-launch')] },
  firewall: { ruleId: 'TCP Query User{0A1B2C3D-0000-4000-8000-000000000001}' + PROFILE + '\\downloads\\supremo.exe', name: 'supremo.exe', action: 'allow', direction: 'in', active: true, appPath: PROFILE + '\\Downloads\\Supremo.exe', appExists: true, queryUser: true, dates: [] },
};
// The second stage's sample rows (settings and accounts) live in one shared
// file, so the collectors', the judgement's and the fix actions' tests use the
// same ones. Their own tests are in schema-stage2.test.js.
Object.assign(SAMPLE, require('./fixtures/stage2-samples.js').SAMPLE);

const okCheck = (id, rows) => ({ id, status: 'ok', rows: rows || [clone(SAMPLE[S.CHECKS[id].row])], coverageFrom: null, ms: 12, error: null });
const emptyCheck = (id) => ({ id, status: 'empty', rows: [], coverageFrom: null, ms: 3, error: null });

function goodOutput(collector) {
  return {
    schema: S.SCHEMA_VERSION,
    collector,
    collectorVersion: '1.0.0',
    generatedAtUtc: '2026-12-20T10:15:00Z',
    input: { sinceUtc: T0, profileSid: SID, mode: 'scan', toolNameGiven: true },
    host: {
      computerName: 'DESKTOP-7Q2K', isAdmin: true, languageMode: 'FullLanguage', psVersion: '5.1.26100.1', processArch: 'AMD64', osArch: 'AMD64',
      pointerSize: 8, osBuild: 26200, lastBootUtc: '2026-12-19T08:00:00Z', utcOffsetMinutes: 0,
    },
    profile: { sid: SID, path: PROFILE, pathExists: true, hiveLoaded: true },
    checks: S.COLLECTORS[collector].checks.map((id) => okCheck(id)),
  };
}

// ---------------------------------------------------------------------------
// The lists
// ---------------------------------------------------------------------------

test('every exported list is frozen all the way down', () => {
  const frozen = (o, at) => {
    if (!o || typeof o !== 'object') return;
    assert.ok(Object.isFrozen(o), at + ' is not frozen');
    for (const k of Object.keys(o)) frozen(o[k], at + '.' + k);
  };
  for (const [name, v] of Object.entries(S)) if (typeof v !== 'function') frozen(v, name);
  assert.throws(() => { S.CHECKS['quick.online'].budgetMs = 1; }, TypeError);
  assert.throws(() => { S.ROWS.syncro.fields.extra = 'string'; }, TypeError);
});

test('checks: 16 of them, unique, each owned by exactly one collector script', () => {
  assert.equal(S.CHECK_IDS.length, 16);
  assert.equal(new Set(S.CHECK_IDS).size, 16);
  assert.deepEqual(S.COLLECTOR_IDS, ['quick', 'remote', 'newprog']);
  assert.deepEqual(S.COLLECTOR_IDS.map((c) => S.COLLECTORS[c].script), ['collect-quick.ps1', 'collect-remote.ps1', 'collect-new.ps1']);
  assert.deepEqual(S.COLLECTORS.quick.checks, ['quick.online', 'quick.processes', 'quick.services']);
  assert.deepEqual(S.COLLECTORS.remote.checks, ['remote.uninstall', 'remote.services', 'remote.autoruns', 'remote.files', 'remote.prefetch', 'remote.toollogs', 'remote.syncro']);
  assert.deepEqual(S.COLLECTORS.newprog.checks, ['newprog.uninstall', 'newprog.services', 'newprog.files', 'newprog.prefetch', 'newprog.pca', 'newprog.firewall']);
  const owned = S.COLLECTOR_IDS.flatMap((c) => S.COLLECTORS[c].checks);
  assert.deepEqual(owned, S.CHECK_IDS);
});

test('checks: each has a row shape, a title, a budget, a cap and says what empty means', () => {
  for (const id of S.CHECK_IDS) {
    const c = S.CHECKS[id];
    assert.equal(c.id, id);
    assert.ok(S.ROWS[c.row], id + ' row shape');
    assert.ok(S.COLLECTORS[c.collector].checks.includes(id));
    assert.ok(['machine', 'both'].includes(c.scope), id + ' scope');
    assert.equal(typeof c.usesSince, 'boolean');
    assert.equal(typeof c.canBeEmpty, 'boolean');
    assert.ok(c.budgetMs >= 1000 && c.maxRows >= 1, id + ' budget and cap');
    assert.ok(c.title.length > 5 && c.emptyMeans.length > 5, id + ' wording');
    assert.ok(!/\b(RAT|RMM|exe)\b/.test(c.title), id + ' title is plain English');
  }
});

test('collector timeouts are the budgets plus the start-up allowance, and above ps-runner\'s 120 s default', () => {
  for (const c of Object.values(S.COLLECTORS)) {
    const sum = c.checks.reduce((n, id) => n + S.CHECKS[id].budgetMs, 0);
    assert.equal(c.timeoutMs, sum + S.SCRIPT_START_ALLOWANCE_MS);
    assert.ok(c.timeoutMs > 120000);
  }
});

test('row shapes: every row that can carry a date uses the dates list, with known sources', () => {
  for (const [name, shape] of Object.entries(S.ROWS)) {
    const names = Object.keys(shape.fields);
    assert.ok(!names.some((n) => /(Utc|Date|Time)$/.test(n)), name + ' has a bare date field');
    if (names.includes('dates')) {
      assert.ok(Array.isArray(shape.dateSources) && shape.dateSources.length, name + ' date sources');
      for (const src of shape.dateSources) assert.ok(S.DATE_SOURCES[src], name + ' ' + src);
    } else {
      assert.equal(shape.dateSources, null);
    }
  }
  for (const [id, src] of Object.entries(S.DATE_SOURCES)) {
    assert.ok(['day', 'instant'].includes(src.precision), id);
    assert.equal(typeof src.resets, 'boolean', id);
  }
  // The two dates that reset when a program updates must be marked as such.
  assert.equal(S.DATE_SOURCES['uninstall-installdate'].resets, true);
  assert.equal(S.DATE_SOURCES['uninstall-installdate'].precision, 'day');
  assert.equal(S.DATE_SOURCES['reg-key-lastwrite'].resets, true);
  assert.equal(S.DATE_SOURCES['prefetch-created'].resets, false);
});

test('tool-log artefacts: known tools, real path templates, and nothing that reads key material', () => {
  const tools = new Set();
  for (const [id, a] of Object.entries(S.TOOLLOG_ARTEFACTS)) {
    assert.ok(S.TOOLLOG_TOOLS.includes(a.tool), id);
    assert.ok(id.startsWith(a.tool + '.'), id);
    assert.ok(['file', 'registry', 'event'].includes(a.kind), id);
    assert.ok(['lines', 'times', 'value', 'count', 'events'].includes(a.read), id);
    assert.ok(a.paths.length >= 1, id);
    for (const p of a.paths) {
      assert.ok(!/%(APPDATA|LOCALAPPDATA|USERPROFILE|TEMP)%|HKCU/i.test(p), id + ' uses a path that resolves to the wrong person');
    }
    tools.add(a.tool);
  }
  assert.deepEqual([...tools].sort(), [...S.TOOLLOG_TOOLS].sort());
  assert.equal(S.TOOLLOG_ARTEFACTS['chrome-remote-desktop.host-json'].read, 'times');
  assert.equal(S.TOOLLOG_ARTEFACTS['anydesk.conf-service'].read, 'times');
  // Quick Assist does leave evidence, in the profile's own Temp folder.
  assert.match(S.TOOLLOG_ARTEFACTS['quick-assist.first-session'].paths[0], /^\{profile\}\\AppData\\Local\\Temp\\QuickAssist\\EBWebView\\Default\\/);
  // Supremo logs live under ProgramData.
  assert.match(S.TOOLLOG_ARTEFACTS['supremo.log-incoming'].paths[0], /^%ProgramData%\\SupremoRemoteDesktop\\Log\\/);
});

test('judgement vocabulary', () => {
  assert.deepEqual(S.IDENTITY_LEVELS, ['certain', 'strong', 'likely', 'weak']);
  assert.deepEqual(Object.keys(S.IDENTITY), S.IDENTITY_LEVELS);
  assert.match(S.IDENTITY.certain, /Valid/);
  assert.deepEqual(Object.keys(S.TIERS), ['1', '2', '3', '4']);
  for (const t of [1, 2, 3]) assert.deepEqual([S.TIERS[t].remoteControl, S.TIERS[t].offerRemoval], [true, true]);
  assert.deepEqual([S.TIERS[4].remoteControl, S.TIERS[4].offerRemoval], [false, false]);
  assert.equal(S.ACCESSIBILITY_KIND, 'accessibility');
  assert.deepEqual(S.OWNER_LABELS, ['ours', 'customers-own', 'work', 'makers-support-tool', 'old', 'not-recognised']);
  assert.equal(S.DEFAULT_OWNER, 'not-recognised');
  assert.ok(S.OWNER_LABELS.includes(S.DEFAULT_OWNER));
  assert.deepEqual(S.FINDING_STATUSES, ['needs-decision', 'fixed', 'left', 'clear', 'could-not-check']);
  assert.deepEqual(S.SEVERITIES, ['action', 'ask', 'info']);
  assert.deepEqual(S.REINSTALL_LEVELS, ['recommend', 'offer', 'no-reason-found']);
  for (const [id, r] of Object.entries(S.REINSTALL_REASONS)) {
    assert.match(id, /^[a-z]+(-[a-z]+)*$/);
    assert.ok(S.REINSTALL_LEVELS.includes(r.level), id);
    assert.ok(r.note.length > 10, id);
  }
  for (const level of S.REINSTALL_LEVELS) assert.ok(Object.values(S.REINSTALL_REASONS).some((r) => r.level === level), level);
  // Checks that could not run must stand in the way of "no reason found".
  assert.equal(S.REINSTALL_REASONS['checks-could-not-run'].level, 'offer');
  for (const [code, f] of Object.entries(S.FAIL_CODES)) assert.ok(['failed', 'timedOut', 'skipped'].includes(f.status), code);
});

// ---------------------------------------------------------------------------
// validateCheck
// ---------------------------------------------------------------------------

test('validateCheck: a sound ok result for every check', () => {
  for (const id of S.CHECK_IDS) assert.deepEqual(S.validateCheck(okCheck(id)), [], id);
});

test('validateCheck: the sample rows cover every field of every shape', () => {
  for (const [name, shape] of Object.entries(S.ROWS)) {
    assert.deepEqual(Object.keys(SAMPLE[name]).sort(), Object.keys(shape.fields).sort(), name);
  }
});

test('validateCheck: status rules (CR-01)', () => {
  // ok with nothing in it is not ok.
  assert.match(S.validateCheck(okCheck('remote.autoruns', [])).join('\n'), /needs at least one row/);
  // empty really is empty.
  assert.deepEqual(S.validateCheck(emptyCheck('remote.autoruns')), []);
  const emptyWithRows = Object.assign(emptyCheck('remote.autoruns'), { rows: [clone(SAMPLE.autorun)] });
  assert.match(S.validateCheck(emptyWithRows).join('\n'), /empty must have no rows/);
  assert.match(S.validateCheck(Object.assign(emptyCheck('remote.autoruns'), { truncated: true })).join('\n'), /cannot be truncated/);
  assert.match(S.validateCheck(Object.assign(emptyCheck('remote.autoruns'), { error: 'x' })).join('\n'), /error: must be null/);
  // failed, timedOut and skipped must say why.
  for (const status of ['failed', 'timedOut', 'skipped']) {
    const c = { id: 'remote.autoruns', status, rows: [], coverageFrom: null, ms: 0, error: null };
    assert.match(S.validateCheck(c).join('\n'), /must say why/, status);
    assert.match(S.validateCheck(Object.assign({}, c, { error: '   ' })).join('\n'), /must say why/, status);
    // ...with a code that belongs to that status (a code for another status is refused).
    const code = { failed: 'access-denied', timedOut: 'budget', skipped: 'selftest' }[status];
    assert.deepEqual(S.validateCheck(Object.assign({}, c, { error: code })), [], status);
    assert.deepEqual(S.validateCheck(Object.assign({}, c, { error: code + ': some detail; error: more' })), [], status);
    for (const other of ['access-denied', 'budget', 'selftest'].filter((x) => x !== code)) {
      assert.match(S.validateCheck(Object.assign({}, c, { error: other })).join('\n'), /does not go with status/, status + ' ' + other);
    }
    assert.match(S.validateCheck(Object.assign({}, c, { error: 'something went wrong' })).join('\n'), /must start with a known code/, status);
    assert.match(S.validateCheck(Object.assign({}, c, { error: code + ': ' + 'x'.repeat(S.ERROR_MAX_CHARS) })).join('\n'), /longer than the contract allows/, status);
  }
  // Only a check whose source can be missing from a version of Windows may be "not applicable".
  assert.deepEqual(S.CHECK_IDS.filter((id) => S.CHECKS[id].notApplicable), ['newprog.pca']);
  const na = (id) => S.validateCheck({ id, status: 'skipped', rows: [], coverageFrom: null, ms: 0, error: 'not-applicable: no such files' });
  assert.deepEqual(na('newprog.pca'), []);
  assert.match(na('remote.autoruns').join('\n'), /cannot be not-applicable/);
  // failed and timedOut may keep the rows they did get; skipped may not.
  const partial = { id: 'remote.autoruns', status: 'failed', rows: [clone(SAMPLE.autorun)], coverageFrom: null, ms: 9, error: 'hive-not-loaded' };
  assert.deepEqual(S.validateCheck(partial), []);
  assert.deepEqual(S.validateCheck(Object.assign({}, partial, { status: 'timedOut', error: 'budget' })), []);
  assert.match(S.validateCheck(Object.assign({}, partial, { status: 'skipped', error: 'selftest' })).join('\n'), /skipped must have no rows/);
  // An unknown status is refused.
  assert.match(S.validateCheck(Object.assign(emptyCheck('remote.autoruns'), { status: 'partial' })).join('\n'), /status: is not one of/);
});

test('validateCheck: a source that always has something can never be "empty"', () => {
  const never = S.CHECK_IDS.filter((id) => !S.CHECKS[id].canBeEmpty);
  assert.deepEqual(never, ['quick.processes', 'quick.services', 'remote.uninstall', 'remote.services', 'remote.prefetch']);
  for (const id of never) assert.match(S.validateCheck(emptyCheck(id)).join('\n'), /can never be empty/, id);
  for (const id of S.CHECK_IDS.filter((x) => S.CHECKS[x].canBeEmpty)) assert.deepEqual(S.validateCheck(emptyCheck(id)), [], id);
});

test('validateCheck: envelope faults', () => {
  assert.deepEqual(S.validateCheck(null), ['check: must be an object']);
  assert.deepEqual(S.validateCheck([]), ['check: must be an object']);
  assert.match(S.validateCheck(Object.assign(okCheck('quick.online'), { id: 'quick.nope' })).join('\n'), /not a known check/);
  const missing = okCheck('quick.online');
  delete missing.ms;
  assert.match(S.validateCheck(missing).join('\n'), /quick\.online\.ms: is missing/);
  assert.match(S.validateCheck(Object.assign(okCheck('quick.online'), { note: 'hello' })).join('\n'), /unexpected field \(unexpected name\)/);
  assert.match(S.validateCheck(Object.assign(okCheck('quick.online'), { ms: -1 })).join('\n'), /ms: must be a number/);
  assert.match(S.validateCheck(Object.assign(okCheck('quick.online'), { ms: '12' })).join('\n'), /ms: must be a number/);
  assert.match(S.validateCheck(Object.assign(okCheck('quick.online'), { rows: null })).join('\n'), /rows: must be a list/);
  assert.match(S.validateCheck(Object.assign(okCheck('quick.online'), { truncated: 'yes' })).join('\n'), /truncated: must be true or false/);
  assert.deepEqual(S.validateCheck(Object.assign(okCheck('quick.online'), { truncated: true })), []);
  assert.deepEqual(S.validateCheck(Object.assign(okCheck('remote.prefetch'), { coverageFrom: '2026-11-01T08:00:00Z' })), []);
  assert.match(S.validateCheck(Object.assign(okCheck('remote.prefetch'), { coverageFrom: '01/11/2026 08:00' })).join('\n'), /coverageFrom/);
});

test('validateCheck: a row must have exactly the named fields, of the right type', () => {
  for (const id of S.CHECK_IDS) {
    const shape = S.ROWS[S.CHECKS[id].row];
    for (const field of Object.keys(shape.fields)) {
      const row = clone(SAMPLE[S.CHECKS[id].row]);
      delete row[field];
      assert.match(S.validateCheck(okCheck(id, [row])).join('\n'), new RegExp('rows\\[0\\]\\.' + field + ': is missing'), id + ' ' + field);
    }
    const extra = Object.assign(clone(SAMPLE[S.CHECKS[id].row]), { surprise: 1 });
    assert.match(S.validateCheck(okCheck(id, [extra])).join('\n'), /rows\[0\]: unexpected field \(unexpected name\)/, id);
  }
  const bad = (id, change) => S.validateCheck(okCheck(id, [Object.assign(clone(SAMPLE[S.CHECKS[id].row]), change)])).join('\n');
  assert.match(bad('quick.processes', { pid: '4312' }), /pid: must be a number/);
  assert.match(bad('quick.processes', { name: '' }), /name: must be a non-empty string/);
  assert.match(bad('quick.processes', { path: 7 }), /path: must be a string or null/);
  assert.match(bad('quick.processes', { sigStatus: 'Signed' }), /sigStatus: is not one of the allowed values/);
  assert.match(bad('quick.processes', { isOsBinary: 'no' }), /isOsBinary: must be true, false or null/);
  assert.match(bad('remote.uninstall', { hive: 'HKCU' }), /hive: is not one of the allowed values/);
  assert.match(bad('remote.uninstall', { systemComponent: null }), /systemComponent: must be true or false/);
  assert.match(bad('remote.services', { startMode: 'Automatic' }), /startMode: is not one of the allowed values/);
  assert.equal(bad('remote.services', { startMode: null, state: null }), '');
  assert.match(bad('remote.files', { origins: ['somewhere'] }), /origins: must be a list of allowed values/);
  assert.match(bad('remote.files', { origins: 'service' }), /origins: must be a list of allowed values/);
  assert.match(bad('remote.toollogs', { artefact: 'supremo.made-up' }), /artefact: is not one of the allowed values/);
  assert.match(bad('remote.toollogs', { lines: [1, 2] }), /lines: must be a list of strings/);
  assert.match(bad('remote.syncro', { serviceNames: 'Syncro' }), /serviceNames: must be a list of strings/);
  assert.match(S.validateCheck(okCheck('quick.online', ['a row'])).join('\n'), /rows\[0\]: must be an object/);
});

test('validateCheck: dates are UTC, carry a source, and the source must suit the row', () => {
  const withDates = (id, dates) => S.validateCheck(okCheck(id, [Object.assign(clone(SAMPLE[S.CHECKS[id].row]), { dates })])).join('\n');
  assert.equal(withDates('remote.prefetch', []), '');
  assert.equal(withDates('remote.prefetch', [d('2026-12-10T14:02:21.1234567Z', 'prefetch-created')]), '');
  assert.match(withDates('remote.prefetch', 'yesterday'), /dates: must be a list/);
  assert.match(withDates('remote.prefetch', [{ utc: '2026-12-10T14:02:21Z' }]), /source: is not a known date source/);
  assert.match(withDates('remote.prefetch', [d('2026-12-10T14:02:21Z', 'guess')]), /source: is not a known date source/);
  assert.match(withDates('remote.prefetch', [d('2026-12-10T14:02:21Z', 'uninstall-installdate')]), /not a date source this row can have/);
  // Local time, an offset, a culture format and a nonsense date are all refused.
  for (const utc of ['2026-12-10T14:02:21', '2026-12-10T14:02:21+00:00', '10/12/2026 14:02:21', '2026-13-45T25:61:61Z', '', null, 1796911331000]) {
    assert.match(withDates('remote.prefetch', [d(utc, 'prefetch-created')]), /utc: must be an ISO date in UTC ending in Z/, String(utc));
  }
  assert.match(withDates('remote.prefetch', [Object.assign(d('2026-12-10T14:02:21Z', 'prefetch-created'), { note: 'x' })]), /unexpected field \(unexpected name\)/);
  // A collector never writes the judgement-only source.
  for (const shape of Object.values(S.ROWS)) assert.ok(!(shape.dateSources || []).includes('tool-log-line'));
});

test('validateCheck: problems never repeat a value, and a flood of bad rows is capped', () => {
  const row = Object.assign(clone(SAMPLE.syncro), { shopSubdomain: { nested: 'SECRETVALUE-1' }, hasUuid: 'SECRETVALUE-2' });
  row['SECRETVALUE-3 as a field name!'] = true;
  const text = S.validateCheck(okCheck('remote.syncro', [row])).join('\n');
  assert.match(text, /shopSubdomain: must be a string or null/);
  assert.match(text, /unexpected field \(unexpected name\)/);
  assert.ok(!text.includes('SECRETVALUE'), text);

  const many = Array.from({ length: 200 }, () => ({ interfaceAlias: 1, media: 2, connectivity: 3 }));
  const problems = S.validateCheck(okCheck('quick.online', many));
  assert.ok(problems.length <= 25, String(problems.length));
  assert.match(problems.join('\n'), /and \d+ more problems/);
});

// ---------------------------------------------------------------------------
// validateCollectorOutput
// ---------------------------------------------------------------------------

test('validateCollectorOutput: a sound result from each collector', () => {
  for (const c of S.COLLECTOR_IDS) assert.deepEqual(S.validateCollectorOutput(goodOutput(c)), [], c);
});

test('validateCollectorOutput: header faults', () => {
  assert.deepEqual(S.validateCollectorOutput(null), ['output: must be an object']);
  assert.deepEqual(S.validateCollectorOutput('{}'), ['output: must be an object']);
  const bad = (change) => S.validateCollectorOutput(Object.assign(goodOutput('quick'), change)).join('\n');
  assert.match(bad({ schema: 2 }), /schema: must be 1/);
  assert.match(bad({ collector: 'slow' }), /collector: is not one of/);
  assert.match(bad({ collectorVersion: '' }), /collectorVersion/);
  assert.match(bad({ generatedAtUtc: '20/12/2026 10:15' }), /generatedAtUtc/);
  assert.match(bad({ checks: {} }), /checks: must be a list/);
  assert.match(bad({ debug: true }), /output: unexpected field \(unexpected name\)/);
  assert.match(bad({ input: { sinceUtc: '12/09/2026 00:00:00', profileSid: SID, mode: 'scan', toolNameGiven: false } }), /input\.sinceUtc/);
  assert.match(bad({ input: { sinceUtc: T0, profileSid: 'Sam Carter', mode: 'scan', toolNameGiven: false } }), /input\.profileSid/);
  assert.match(bad({ input: { sinceUtc: T0, profileSid: SID, mode: 'deep', toolNameGiven: false } }), /input\.mode/);
  assert.match(bad({ input: { sinceUtc: T0, profileSid: SID, mode: 'scan', toolNameGiven: false, toolName: 'Supremo' } }), /input: unexpected field toolName/);
  const host = (change) => bad({ host: Object.assign(goodOutput('quick').host, change) });
  assert.match(host({ isAdmin: 'True' }), /host\.isAdmin/);
  assert.match(host({ languageMode: '' }), /host\.languageMode/);
  assert.match(host({ lastBootUtc: 'yesterday' }), /host\.lastBootUtc/);
  assert.match(host({ pointerSize: '8' }), /host\.pointerSize/);
  // An unreadable host value may be null without sinking the scan (ARM64 and odd PCs).
  assert.equal(host({ computerName: null, psVersion: null, processArch: null, osArch: null, pointerSize: null, osBuild: null, lastBootUtc: null, utcOffsetMinutes: null }), '');
  const profile = (change) => bad({ profile: Object.assign(goodOutput('quick').profile, change) });
  assert.match(profile({ sid: 'S-1-5-18' }), /profile\.sid: must be an account SID/);
  assert.match(profile({ hiveLoaded: null }), /profile\.hiveLoaded/);
  assert.equal(profile({ sid: 'S-1-12-1-1111111111-2222222222-3333333333-4444444444' }), '');
});

test('validateCollectorOutput: exactly one result per check the collector owns', () => {
  const o = goodOutput('remote');
  o.checks = o.checks.filter((c) => c.id !== 'remote.syncro');
  assert.match(S.validateCollectorOutput(o).join('\n'), /checks: remote\.syncro is missing/);

  const twice = goodOutput('remote');
  twice.checks.push(okCheck('remote.syncro'));
  assert.match(S.validateCollectorOutput(twice).join('\n'), /remote\.syncro appears more than once/);

  const stray = goodOutput('remote');
  stray.checks.push(okCheck('quick.online'));
  assert.match(S.validateCollectorOutput(stray).join('\n'), /quick\.online does not belong to this collector/);

  const broken = goodOutput('remote');
  broken.checks[0].rows[0].hive = 'HKCU';
  assert.match(S.validateCollectorOutput(broken).join('\n'), /remote\.uninstall\.rows\[0\]\.hive/);
});

// ---------------------------------------------------------------------------
// settleChecks and friends: a broken collector never reads as "nothing found"
// ---------------------------------------------------------------------------

test('settleChecks: sound results pass through unchanged', () => {
  for (const c of S.COLLECTOR_IDS) {
    const o = goodOutput(c);
    const settled = S.settleChecks(c, o);
    assert.deepEqual(settled.map((x) => x.id), S.COLLECTORS[c].checks);
    assert.deepEqual(settled, o.checks);
  }
});

test('settleChecks: whatever the script printed, the answer is never "empty" or "ok"', () => {
  const garbage = [undefined, null, 0, '', 'not json', [], {}, { checks: [] }, { schema: 1, collector: 'remote' }, { schema: 99, collector: 'remote', checks: [] }, goodOutput('quick')];
  for (const g of garbage) {
    const settled = S.settleChecks('remote', g);
    assert.equal(settled.length, 7);
    for (const c of settled) {
      assert.equal(c.status, 'failed');
      assert.equal(S.errorCode(c), 'malformed-output');
      assert.deepEqual(c.rows, []);
      assert.deepEqual(S.validateCheck(c), []);
    }
  }
  assert.throws(() => S.settleChecks('slow', goodOutput('quick')), /Unknown collector/);
});

test('settleChecks: one bad check fails alone; a missing or doubled check fails too', () => {
  const o = goodOutput('remote');
  o.checks[2].rows[0].kind = 'cron';                              // remote.autoruns: bad value
  o.checks = o.checks.filter((c) => c.id !== 'remote.prefetch');  // missing
  o.checks.push(okCheck('remote.syncro'));                        // doubled
  o.checks[3] = emptyCheck('remote.files');                       // honest empty
  o.checks[1] = emptyCheck('remote.services');                    // impossible empty
  const by = Object.fromEntries(S.settleChecks('remote', o).map((c) => [c.id, c]));
  assert.equal(by['remote.uninstall'].status, 'ok');
  assert.equal(by['remote.files'].status, 'empty');
  assert.equal(by['remote.toollogs'].status, 'ok');
  assert.deepEqual([by['remote.autoruns'].status, S.errorCode(by['remote.autoruns'])], ['failed', 'malformed-output']);
  assert.deepEqual([by['remote.services'].status, S.errorCode(by['remote.services'])], ['failed', 'malformed-output']);
  assert.deepEqual([by['remote.prefetch'].status, S.errorCode(by['remote.prefetch'])], ['failed', 'missing-from-output']);
  assert.deepEqual([by['remote.syncro'].status, S.errorCode(by['remote.syncro'])], ['failed', 'malformed-output']);
  assert.match(by['remote.autoruns'].error, /rows\[0\]\.kind/);
});

test('settleChecks: undoes the PowerShell 5.1 one-item-list quirk, without changing its input', () => {
  const o = goodOutput('remote');
  const syncro = o.checks.find((c) => c.id === 'remote.syncro');
  syncro.rows = Object.assign(clone(SAMPLE.syncro), { serviceNames: 'Syncro', dates: d('2026-03-01T09:00:00Z', 'folder-created') });  // bare object, bare string, bare date
  const files = o.checks.find((c) => c.id === 'remote.files');
  files.rows[0].origins = 'service';
  files.rows[0].dates = null;
  const before = clone(o);
  const by = Object.fromEntries(S.settleChecks('remote', o).map((c) => [c.id, c]));
  assert.deepEqual(o, before);
  assert.equal(by['remote.syncro'].status, 'ok');
  assert.deepEqual(by['remote.syncro'].rows[0].serviceNames, ['Syncro']);
  assert.deepEqual(by['remote.syncro'].rows[0].dates, [d('2026-03-01T09:00:00Z', 'folder-created')]);
  assert.deepEqual(by['remote.files'].rows[0].origins, ['service']);
  assert.deepEqual(by['remote.files'].rows[0].dates, []);
  // rows: null with status ok is still refused (ok needs a row).
  const none = goodOutput('quick');
  none.checks[0].rows = null;
  assert.equal(S.settleChecks('quick', none)[0].status, 'failed');
});

test('checksWhenScriptFails and failedCheck', () => {
  const timedOut = S.checksWhenScriptFails('newprog', 'timedOut', 'script-timeout: stalled at newprog.files');
  assert.deepEqual(timedOut.map((c) => c.id), S.COLLECTORS.newprog.checks);
  for (const c of timedOut) {
    assert.equal(c.status, 'timedOut');
    assert.equal(S.errorCode(c), 'script-timeout');
    assert.deepEqual(S.validateCheck(c), []);
  }
  for (const c of S.checksWhenScriptFails('quick', 'failed')) assert.deepEqual([c.status, S.errorCode(c)], ['failed', 'script-failed']);
  assert.throws(() => S.checksWhenScriptFails('quick', 'empty'), /failed or timedOut/);
  assert.throws(() => S.failedCheck('quick.online', 'ok', 'x'), /only for/);
  assert.throws(() => S.failedCheck('quick.online', 'empty', 'x'), /only for/);
  assert.throws(() => S.failedCheck('quick.nope', 'failed', 'x'), /Unknown check/);
  assert.equal(S.errorCode(S.failedCheck('quick.online', 'failed', 'Access is denied.')), 'error');
  assert.equal(S.errorCode(okCheck('quick.online')), '');
  assert.equal(S.errorCode(S.failedCheck('quick.online', 'skipped', 'selftest')), 'selftest');
});

test('every check failed: nothing in the whole scan can be worded as "nothing found"', () => {
  const all = [
    ...S.checksWhenScriptFails('quick', 'failed', 'script-failed: blocked'),
    ...S.settleChecks('remote', 'rubbish'),
    ...S.checksWhenScriptFails('newprog', 'timedOut', 'script-timeout'),
  ];
  assert.deepEqual(all.map((c) => c.id), S.CHECK_IDS);
  assert.equal(all.filter((c) => c.status === 'empty' || c.status === 'ok').length, 0);
});

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

test('validateCollectorInput', () => {
  const good = { sinceUtc: T0, profileSid: SID, profilePath: PROFILE };
  assert.deepEqual(S.validateCollectorInput(good), []);
  assert.deepEqual(S.validateCollectorInput(Object.assign({}, good, { toolName: 'Supremo', mode: 'selftest' })), []);
  assert.deepEqual(S.validateCollectorInput(Object.assign({}, good, { toolName: null })), []);
  assert.deepEqual(S.validateCollectorInput(Object.assign({}, good, { toolName: '-Mode "x"; $(calc) `n' })), []);  // free text is allowed: it is only ever a literal
  assert.deepEqual(S.validateCollectorInput(Object.assign({}, good, { profilePath: 'D:\\Users\\Zo\u00eb Carter' })), []);
  const bad = (change) => S.validateCollectorInput(Object.assign({}, good, change)).join('\n');
  assert.match(bad({ sinceUtc: '2026-12-09' }), /sinceUtc/);
  assert.match(bad({ sinceUtc: '2026-12-09T00:00:00+00:00' }), /sinceUtc/);
  assert.match(bad({ profileSid: 'S-1-5-18' }), /profileSid/);
  assert.match(bad({ profileSid: 'Sam Carter' }), /profileSid/);
  assert.match(bad({ profilePath: 'Users\\Sam Carter' }), /profilePath/);
  assert.match(bad({ profilePath: 'C:\\Users\\Sam"Carter' }), /profilePath/);
  assert.match(bad({ profilePath: '' }), /profilePath/);
  assert.match(bad({ toolName: 'x'.repeat(61) }), /toolName/);
  assert.match(bad({ toolName: 'two\nlines' }), /toolName/);
  assert.match(bad({ toolName: 7 }), /toolName/);
  // Too short to search file names with: refused, so "e" can never tag every file on the PC.
  for (const t of ['e', 'pc', '.*', 'a b', '--']) assert.match(bad({ toolName: t }), /toolName: must have 3 letters or digits/, t);
  for (const t of ['', '   ', 'abc', 'a b c', 'Zo\u00eb', '\u30b5\u30dd\u30fc\u30c8', null, undefined]) assert.deepEqual(S.validateCollectorInput(Object.assign({}, good, { toolName: t })), [], String(t));
  assert.equal(S.TOOL_NAME_MIN, 3);
  assert.match(bad({ mode: 'deep' }), /mode/);
  // Nothing else may be passed to PowerShell: above all, not the shop's Syncro subdomain.
  assert.match(bad({ shopSubdomain: 'example-shop' }), /unexpected field shopSubdomain/);
  assert.deepEqual(S.validateCollectorInput(null), ['input: must be an object']);
  // Problems do not repeat what was typed.
  assert.ok(!bad({ profilePath: 'relative\\Sam Carter', toolName: 'y'.repeat(99) }).includes('Sam Carter'));
});

test('collectorEnv: one ASCII-only JSON value, the date as a number', () => {
  const env = S.collectorEnv({ sinceUtc: '2026-12-09T13:30:00.5Z', profileSid: SID, profilePath: 'C:\\Users\\Zo\u00eb \u0141ukasz \ud83d\ude00', toolName: '  Supr\u00e9mo  ' });
  assert.deepEqual(Object.keys(env), [S.INPUT_ENV]);
  assert.equal(S.INPUT_ENV, 'TM_SCAM_INPUT');
  const text = env.TM_SCAM_INPUT;
  assert.ok(/^[\x20-\x7e]+$/.test(text), 'ASCII only');
  assert.deepEqual(JSON.parse(text), {
    sinceUnixMs: Date.parse('2026-12-09T13:30:00.5Z'),
    profileSid: SID,
    profilePath: 'C:\\Users\\Zo\u00eb \u0141ukasz \ud83d\ude00',
    toolName: 'Supr\u00e9mo',
    mode: 'scan',
  });
  assert.equal(JSON.parse(S.collectorEnv({ sinceUtc: T0, profileSid: SID, profilePath: PROFILE }).TM_SCAM_INPUT).toolName, '');
  assert.equal(JSON.parse(S.collectorEnv({ sinceUtc: T0, profileSid: SID, profilePath: PROFILE, mode: 'selftest' }).TM_SCAM_INPUT).mode, 'selftest');
  assert.throws(() => S.collectorEnv({ sinceUtc: T0, profileSid: SID }), /Scan settings are not valid/);
  assert.throws(() => S.collectorEnv({ sinceUtc: T0, profileSid: SID, profilePath: PROFILE, shopSubdomain: 'example-shop' }), /Scan settings are not valid/);
});

test('stepLine and parseStep', () => {
  assert.equal(S.stepLine(3, 7, 'remote.files'), '@@STEP@@3/7 remote.files');
  assert.deepEqual(S.parseStep('3/7 remote.files'), { n: 3, total: 7, checkId: 'remote.files' });   // what ps-runner hands to onProgress
  assert.deepEqual(S.parseStep(S.stepLine(1, 3, 'quick.online')), { n: 1, total: 3, checkId: 'quick.online' });
  assert.equal(S.parseStep('3/7 Reading something'), null);
  assert.equal(S.parseStep('3/7 remote.nope'), null);
  assert.equal(S.parseStep(''), null);
  assert.equal(S.parseStep(null), null);
});

// ---------------------------------------------------------------------------
// Privacy and small helpers
// ---------------------------------------------------------------------------

test('stripMainOnly: the Syncro subdomain found on the PC never leaves main', () => {
  assert.deepEqual(S.MAIN_ONLY_FIELDS, { syncro: ['shopSubdomain'] });
  const c = okCheck('remote.syncro');
  const stripped = S.stripMainOnly(c);
  assert.ok(!JSON.stringify(stripped).includes('example-shop'));
  assert.ok(!('shopSubdomain' in stripped.rows[0]));
  assert.equal(stripped.rows[0].hasUuid, true);
  assert.equal(c.rows[0].shopSubdomain, 'example-shop', 'the original is untouched');
  // Other checks pass through with nothing removed.
  assert.deepEqual(S.stripMainOnly(okCheck('remote.files')), okCheck('remote.files'));
  assert.equal(S.stripMainOnly(null), null);
});

test('isIsoUtc, isSid, asArray, pathKey', () => {
  assert.ok(S.isIsoUtc('2026-12-10T14:02:11Z'));
  assert.ok(S.isIsoUtc('2026-12-10T14:02:11.1234567Z'));   // DateTime.ToString('o') on a UTC value
  assert.ok(!S.isIsoUtc('2026-12-10T14:02:11.12345678Z'));
  assert.ok(!S.isIsoUtc('2026-12-10 14:02:11Z'));
  assert.ok(!S.isIsoUtc(new Date()));
  assert.ok(S.isSid(SID));
  assert.ok(S.isSid('S-1-12-1-1111111111-2222222222-3333333333-4444444444'));
  assert.ok(!S.isSid('S-1-5-18'));
  assert.ok(!S.isSid(SID + ' '));
  assert.deepEqual(S.asArray(null), []);
  assert.deepEqual(S.asArray(undefined), []);
  assert.deepEqual(S.asArray({ a: 1 }), [{ a: 1 }]);
  assert.deepEqual(S.asArray([1, 2]), [1, 2]);
  assert.equal(S.pathKey('C:\\Users\\Sam Carter\\Downloads\\Supremo.EXE'), S.pathKey('c:/users/sam carter/downloads/supremo.exe'));
  assert.equal(S.pathKey('C:\\ProgramData\\SupremoRemoteDesktop\\'), 'c:\\programdata\\supremoremotedesktop');
  assert.equal(S.pathKey(null), '');
});

// ---------------------------------------------------------------------------
// Collector lint
// ---------------------------------------------------------------------------

test('lintCollectorSource: catches what a collector must never do', () => {
  const hit = (line) => S.lintCollectorSource('$x = 1\n' + line + '\n').map((p) => p.split(': ')[1]);
  assert.deepEqual(hit('Get-CimInstance Win32_Product'), ['win32-product']);
  assert.deepEqual(hit('Get-WmiObject -Class win32_product'), ['win32-product']);
  assert.deepEqual(hit('if ($ev.Message -match "added") { }'), ['event-message-text']);
  assert.deepEqual(hit('$events | Where-Object { $_.Message -like "*team*" }'), ['event-message-text']);
  assert.deepEqual(hit('cmd /c "fsutil usn readjournal C:"'), ['usn-readjournal']);
  assert.deepEqual(hit('& reg.exe load HKLM\\TM_User "$p\\NTUSER.DAT"'), ['registry-write']);
  assert.deepEqual(hit('reg export HKLM\\SOFTWARE\\Supremo "$f"'), ['registry-write']);
  assert.deepEqual(hit('Set-ItemProperty -Path $k -Name Start -Value 4'), ['registry-write']);
  assert.deepEqual(hit('$rows | Out-File "$dir\\rows.txt"'), ['file-write']);
  assert.deepEqual(hit('Copy-Item $log $evidence'), ['file-write']);
  assert.deepEqual(hit('Remove-Item -LiteralPath $f'), ['file-write']);
  assert.deepEqual(hit('Stop-Service SupremoService'), ['system-change']);
  assert.deepEqual(hit('& sc.exe delete SupremoService'), ['system-change']);
  assert.deepEqual(hit('taskkill /IM Supremo.exe /F'), ['system-change']);
  assert.deepEqual(hit('ipconfig /flushdns'), ['system-change']);
  assert.deepEqual(hit('Test-NetConnection example.com'), ['network']);
  assert.deepEqual(hit('$logs = Join-Path $env:APPDATA "AnyDesk"'), ['elevated-user-path']);
  assert.deepEqual(hit('Get-ItemProperty "HKCU:\\Software\\Supremo"'), ['elevated-user-path']);
  assert.deepEqual(hit('$t = [Environment]::GetFolderPath("Desktop")'), ['elevated-user-path']);
  assert.deepEqual(hit('net localgroup Administrators'), ['account-by-name']);
  assert.deepEqual(hit('$name = "Zo\u00eb"'), ['non-ascii']);
  const n = S.lintCollectorSource('$a = 1\n$b = 2\nGet-CimInstance Win32_Product\n')[0];
  assert.match(n, /^line 3: win32-product: /);
});

test('lintCollectorSource: leaves honest read-only code alone', () => {
  const ok = [
    '# Never query Win32_Product, never reg load, never $env:APPDATA (comment lines are ignored)',
    '<# a block comment that mentions Set-ItemProperty',
    '   and Remove-Item #>',
    '$ErrorActionPreference = \'Stop\'',
    'trap { try { [Console]::Error.WriteLine(\'@@FATAL@@\' + $_.Exception.Message) } catch { }; exit 1 }',
    '$in = $env:TM_SCAM_INPUT | ConvertFrom-Json',
    '$hive = "Registry::HKEY_USERS\\$($in.profileSid)"',
    '$run = Get-ItemProperty -LiteralPath "$hive\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"',
    '$logs = Join-Path $env:ProgramData \'SupremoRemoteDesktop\\Log\'',
    '$svc = Get-CimInstance Win32_Service | Where-Object { $_.State -eq \'Running\' }',
    '$sig = Get-AuthenticodeSignature -LiteralPath $path',
    '$zone = Get-Content -LiteralPath $path -Stream Zone.Identifier -ErrorAction SilentlyContinue',
    '$ev = Get-WinEvent -FilterHashtable @{ LogName = \'System\'; Id = 7045; StartTime = $since }',
    '$name = "$($ev.Properties[0].Value)"',
    '$net = Get-NetConnectionProfile',
    '$obj = New-Object PSObject -Property @{ a = 1 }',
    '$out | ConvertTo-Json -Depth 8 -Compress',
  ].join('\n');
  assert.deepEqual(S.lintCollectorSource(ok), []);
  assert.deepEqual(S.lintCollectorSource(''), []);
  assert.deepEqual(S.lintCollectorSource(null), []);
  for (const b of S.COLLECTOR_BANS) assert.doesNotThrow(() => new RegExp(b.re, 'i'), b.id);
});

// ---------------------------------------------------------------------------
// Contract revision after review: limits, notes, context, fail-closed strip
// ---------------------------------------------------------------------------

test('validateCheck: the contract enforces its own limits', () => {
  const row = (id, change) => S.validateCheck(okCheck(id, [Object.assign(clone(SAMPLE[S.CHECKS[id].row]), change)])).join('\n');
  assert.equal(row('remote.files', { zoneText: 'x'.repeat(S.ZONE_TEXT_MAX_CHARS) }), '');
  assert.match(row('remote.files', { zoneText: 'x'.repeat(S.ZONE_TEXT_MAX_CHARS + 1) }), /zoneText: is longer than 1024 characters/);
  assert.equal(row('remote.toollogs', { lines: Array.from({ length: S.TOOLLOG_MAX_LINES }, () => 'y'.repeat(S.TOOLLOG_MAX_LINE_CHARS)) }), '');
  assert.match(row('remote.toollogs', { lines: Array.from({ length: S.TOOLLOG_MAX_LINES + 1 }, () => 'y') }), /lines: has more than 400 lines/);
  assert.match(row('remote.toollogs', { lines: ['y'.repeat(S.TOOLLOG_MAX_LINE_CHARS + 1)] }), /lines: has a line longer than 500 characters/);
  // A Windows path can be 32,767 characters long; nothing may be longer.
  assert.equal(row('remote.files', { path: 'C:\\' + 'a'.repeat(S.TEXT_MAX_CHARS - 3) }), '');
  assert.match(row('remote.files', { path: 'C:\\' + 'a'.repeat(S.TEXT_MAX_CHARS) }), /path: is longer than the contract allows/);
  assert.match(row('remote.uninstall', { publisher: 'p'.repeat(S.TEXT_MAX_CHARS + 1) }), /publisher: is longer than the contract allows/);
  assert.match(row('remote.syncro', { serviceNames: Array.from({ length: S.LIST_MAX_ITEMS + 1 }, () => 's') }), /serviceNames: has more items/);
  // No more rows than the check's own cap, and the rows past the cap are not even read.
  for (const id of S.CHECK_IDS) {
    const one = clone(SAMPLE[S.CHECKS[id].row]);
    const atCap = okCheck(id, Array.from({ length: S.CHECKS[id].maxRows }, () => one));
    assert.deepEqual(S.validateCheck(atCap), [], id);
    atCap.rows.push('not even a row');
    assert.deepEqual(S.validateCheck(atCap), [id + '.rows: has more rows than this check may return'], id);
  }
  // A check over a limit settles as failed, never as a cut-down success.
  const o = goodOutput('remote');
  o.checks.find((c) => c.id === 'remote.files').rows[0].zoneText = 'x'.repeat(5000);
  const settled = S.settleChecks('remote', o).find((c) => c.id === 'remote.files');
  assert.deepEqual([settled.status, S.errorCode(settled), settled.rows.length], ['failed', 'malformed-output', 0]);
  assert.deepEqual(S.validateCheck(settled), []);
});

test('validateCheck: notes are optional, short and few; a one-item list from PowerShell 5.1 is repaired', () => {
  const c = okCheck('newprog.services');
  assert.deepEqual(S.validateCheck(Object.assign({}, c, { notes: [] })), []);
  assert.deepEqual(S.validateCheck(Object.assign({}, c, { notes: ['Windows would not say which services are running.'] })), []);
  for (const notes of ['a note', [''], [7], ['x'.repeat(S.NOTE_MAX_CHARS + 1)], Array.from({ length: S.NOTES_MAX + 1 }, () => 'n')]) {
    assert.match(S.validateCheck(Object.assign({}, c, { notes })).join('\n'), /notes: must be a list of at most 8 short texts/);
  }
  assert.deepEqual(S.normaliseCheck(Object.assign({}, c, { notes: 'one note' })).notes, ['one note']);
  assert.equal('notes' in S.normaliseCheck(c), false);
  // A failed check keeps its notes too.
  assert.deepEqual(S.validateCheck({ id: 'newprog.services', status: 'failed', rows: [], coverageFrom: null, ms: 3, error: 'access-denied', notes: ['n'] }), []);
});

test('validateCollectorOutput: the optional context object (newprog only)', () => {
  const ctx = { status: 'ok', error: null, ms: 12, ownFootprint: { powershellPid: 4312 }, arch: null, clock: { looksReliable: true }, windowsUpdates: { status: 'empty', rows: [] }, driverInstalls: null };
  assert.deepEqual(S.validateContext(ctx), []);
  assert.deepEqual(S.validateContext({ status: 'skipped', error: 'selftest', ms: 0 }), []);
  assert.deepEqual(S.validateCollectorOutput(Object.assign(goodOutput('newprog'), { context: ctx })), []);
  assert.deepEqual(S.validateCollectorOutput(goodOutput('newprog')), [], 'context is optional');
  assert.match(S.validateCollectorOutput(Object.assign(goodOutput('remote'), { context: ctx })).join('\n'), /context: only the newprog collector returns one/);
  const bad = (change) => S.validateContext(Object.assign({}, ctx, change)).join('\n');
  assert.match(bad({ status: 'empty' }), /context\.status/);
  assert.match(bad({ error: 'x' }), /context\.error: must be null when status is ok/);
  assert.match(bad({ ms: -1 }), /context\.ms/);
  assert.match(bad({ clock: 'fine' }), /context\.clock: must be an object or null/);
  assert.match(bad({ 'SECRETVALUE as a name': 1 }), /context: unexpected field \(unexpected name\)/);
  assert.match(bad({ windowsUpdates: { rows: Array.from({ length: 30000 }, () => 'KB0000000') } }), /larger than the contract allows/);
  assert.deepEqual(S.validateContext(null), ['context: must be an object']);
  // settleChecks is about the checks: a context, sound or not, never changes them.
  const o = Object.assign(goodOutput('newprog'), { context: 'nonsense' });
  assert.deepEqual(S.settleChecks('newprog', o).map((c) => c.status), S.settleChecks('newprog', goodOutput('newprog')).map((c) => c.status));
});

test('stripMainOnly fails closed: the subdomain goes whatever the check looks like', () => {
  const row = clone(SAMPLE.syncro);
  assert.equal(typeof row.shopSubdomain, 'string');
  const shapes = [
    okCheck('remote.syncro', [row]),
    { id: 'remote.syncro', status: 'ok', rows: row },
    { id: 'remote.Syncro', rows: [row] },
    { id: 'something-else', rows: [[row]], extra: { deeper: { shopSubdomain: row.shopSubdomain } } },
    [row, [row]],
    row,
  ];
  for (const s of shapes) {
    const before = JSON.stringify(s);
    const out = JSON.stringify(S.stripMainOnly(s));
    assert.equal(out.includes(row.shopSubdomain), false, before.slice(0, 60));
    assert.equal(out.includes('shopSubdomain'), false);
    assert.equal(JSON.stringify(s), before, 'the object passed in is not changed');
  }
  for (const v of [null, undefined, 7, 'text', true]) assert.equal(S.stripMainOnly(v), v);
  // Everything else survives, a field called __proto__ included, and nothing reaches Object.prototype.
  const odd = JSON.parse('{"id":"remote.syncro","rows":[{"__proto__":{"polluted":true},"regView":"none","hasUuid":false}]}');
  const kept = S.stripMainOnly(odd);
  assert.equal(kept.rows[0].regView, 'none');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(kept.rows[0]), Object.prototype);
  // Nested far deeper than a collector prints: dropped, no stack overflow.
  let deep = { shopSubdomain: 'example-shop' };
  for (let i = 0; i < 5000; i += 1) deep = { rows: [deep] };
  assert.equal(JSON.stringify(S.stripMainOnly(deep)).includes('example-shop'), false);
});

test('isIsoUtc: only dates that exist; pathKey: quick on a long run of slashes', () => {
  for (const v of ['2026-02-28T23:59:59Z', '2024-02-29T00:00:00.1234567Z', '2026-12-31T00:00:00.5Z']) assert.equal(S.isIsoUtc(v), true, v);
  for (const v of ['2026-02-29T00:00:00Z', '2026-02-31T00:00:00Z', '2026-04-31T12:00:00Z', '2026-12-10T24:00:00Z', '2026-12-10T23:60:00Z', '2026-00-10T00:00:00Z']) assert.equal(S.isIsoUtc(v), false, v);
  assert.equal(S.pathKey('C:/Users/Sam Carter\\Downloads\\\\'), 'c:\\users\\sam carter\\downloads');
  assert.equal(S.pathKey('\\'.repeat(200000)), '');
  assert.equal(S.pathKey(null), '');
});

// ---------------------------------------------------------------------------
// Fixtures: this repository is public
// ---------------------------------------------------------------------------

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test('fixtures under test/scam hold no real-looking email address, and .ps1 fixtures are lint-clean', () => {
  const files = walk(__dirname);
  for (const f of files.filter((x) => /\.(json|txt|log|csv|ps1)$/i.test(x))) {
    const text = fs.readFileSync(f, 'utf8');
    const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g) || [];
    const real = emails.filter((e) => !/\.(example|invalid|test)$/i.test(e));
    assert.equal(real.length, 0, path.basename(f) + ' holds an email address that is not at a .example domain');
  }
  assert.deepEqual(S.lintCollectorSource(fs.readFileSync(PROBE, 'utf8')), []);
});

// ---------------------------------------------------------------------------
// End to end through a real PowerShell (optional)
// ---------------------------------------------------------------------------
// Set TM_TEST_PWSH to a PowerShell executable to run the probe fixture for
// real: powershell.exe on Windows (the 5.1 the app uses) or pwsh elsewhere.
// It proves the TM_SCAM_INPUT channel and the JSON shape. It does not prove
// anything a collector reads from Windows.

const PWSH = process.env.TM_TEST_PWSH || '';

function runProbe(input) {
  const env = Object.assign({}, process.env, S.collectorEnv(input));
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PROBE], { env, encoding: 'utf8', timeout: 60000 });
  const out = String(r.stdout || '');
  const a = out.indexOf('{');
  const b = out.lastIndexOf('}');    // the same first-{-to-last-} rule as ps-runner.js
  return { code: r.status, stderr: String(r.stderr || ''), data: a >= 0 && b > a ? JSON.parse(out.slice(a, b + 1)) : null };
}

test('probe through PowerShell: settings arrive, an accented folder survives, the result validates', { skip: PWSH ? false : 'set TM_TEST_PWSH to run' }, () => {
  const folder = 'C:\\Users\\Zo\u00eb Carter';
  const r = runProbe({ sinceUtc: '2026-12-09T13:30:00Z', profileSid: SID, profilePath: folder, toolName: 'Supremo' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  assert.equal(Date.parse(r.data.input.sinceUtc), Date.parse('2026-12-09T13:30:00Z'));
  assert.equal(r.data.input.toolNameGiven, true);
  assert.equal(r.data.profile.path, folder);
  const steps = r.stderr.split(/\r?\n/).map(S.parseStep).filter(Boolean);
  assert.deepEqual(steps.map((s) => s.checkId), S.COLLECTORS.quick.checks);
  const by = Object.fromEntries(S.settleChecks('quick', r.data).map((c) => [c.id, c]));
  assert.equal(by['quick.processes'].status, 'ok');
  assert.equal(by['quick.processes'].rows.length, 1);
  assert.equal(by['quick.processes'].rows[0].dates[0].source, 'process-start');
  // The probe does not look at the network. It used to say 'not-applicable';
  // the contract now keeps that word for checks that can be absent from a
  // version of Windows (CHECKS[id].notApplicable), so the probe says 'failed'.
  assert.deepEqual([by['quick.online'].status, S.errorCode(by['quick.online'])], ['failed', 'error']);
});

test('probe through PowerShell: selftest skips every check; no settings is a clean failure', { skip: PWSH ? false : 'set TM_TEST_PWSH to run' }, () => {
  const r = runProbe({ sinceUtc: T0, profileSid: SID, profilePath: PROFILE, mode: 'selftest' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(S.validateCollectorOutput(r.data), []);
  assert.equal(r.data.input.toolNameGiven, false);
  for (const c of S.settleChecks('quick', r.data)) assert.deepEqual([c.status, S.errorCode(c)], ['skipped', 'selftest']);

  const bare = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', PROBE], { env: Object.assign({}, process.env, { TM_SCAM_INPUT: '' }), encoding: 'utf8', timeout: 60000 });
  assert.equal(bare.status, 1);
  assert.match(String(bare.stderr), /@@FATAL@@No scan settings were passed\./);
  assert.equal(String(bare.stdout).trim(), '');
});
