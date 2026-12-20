'use strict';

// Tests for the second stage of src/main/scam/schema.js: the settings and
// accounts collectors' checks, rows and rules. Run with: node --test test/scam/
//
// Everything here is made up (see fixtures/stage2-samples.js). This
// repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const S = require('../../src/main/scam/schema.js');
const X = require('./fixtures/stage2-samples.js');

const { SID, OTHER_SID, PROFILE, T0, SAMPLE, clone, absent, sampleRows, okCheck, emptyCheck, goodOutput } = X;
const PWSH = process.env.TM_TEST_PWSH || '';
const problemsOf = (c) => S.validateCheck(c).join('\n');
const withRow = (id, change) => problemsOf(okCheck(id, [Object.assign(clone(SAMPLE[S.CHECKS[id].row]), change)]));
// A sound settings result with some of its rows changed.
const settingCheck = (id, changes) => {
  const rows = sampleRows(id);
  for (const [settingId, scope, change] of changes) {
    const row = rows.find((r) => r.settingId === settingId && r.scope === scope);
    assert.ok(row, settingId + ' ' + scope);
    Object.assign(row, change);
  }
  return okCheck(id, rows);
};

// ---------------------------------------------------------------------------
// The lists
// ---------------------------------------------------------------------------

test('second stage: two more collectors; the first-stage lists are left as they were', () => {
  assert.deepEqual(S.ALL_COLLECTOR_IDS, ['quick', 'remote', 'newprog', 'settings', 'accounts']);
  assert.deepEqual(S.STAGE2_COLLECTOR_IDS, ['settings', 'accounts']);
  assert.deepEqual(S.COLLECTOR_IDS, ['quick', 'remote', 'newprog']);
  assert.deepEqual(S.ALL_COLLECTOR_IDS.map((c) => S.COLLECTORS[c].stage), [1, 1, 1, 2, 2]);
  assert.equal(S.COLLECTORS.settings.script, 'collect-settings.ps1');
  assert.equal(S.COLLECTORS.accounts.script, 'collect-accounts.ps1');
  assert.deepEqual(S.ALL_CHECK_IDS, S.CHECK_IDS.concat(S.STAGE2_CHECK_IDS));
  assert.deepEqual(Object.keys(S.CHECKS), S.ALL_CHECK_IDS);
  assert.equal(new Set(S.ALL_CHECK_IDS).size, S.ALL_CHECK_IDS.length);
  assert.deepEqual(S.STAGE2_COLLECTOR_IDS.flatMap((c) => S.COLLECTORS[c].checks), S.STAGE2_CHECK_IDS);
  assert.deepEqual(S.COLLECTORS.settings.checks, [
    'settings.windows', 'settings.defender', 'settings.exclusions', 'settings.defenderevents', 'settings.antivirus', 'settings.antivirushistory',
    'settings.update', 'settings.services', 'settings.remote', 'settings.firewall', 'settings.smartscreen', 'settings.uac',
    'settings.lockin', 'settings.blockedtools', 'settings.winlogon', 'settings.recovery', 'settings.boot', 'settings.safeboot',
    'settings.encryption', 'settings.devices', 'settings.recyclebin',
  ]);
  assert.deepEqual(S.COLLECTORS.accounts.checks, [
    'accounts.local', 'accounts.groups', 'accounts.audit', 'accounts.events', 'accounts.signins', 'accounts.remotesignins', 'accounts.logscleared',
    'accounts.autologon', 'accounts.proxy', 'accounts.hosts', 'accounts.dns', 'accounts.portproxy', 'accounts.extensions',
  ]);
});

test('second stage: each check has a row shape, a title, a budget, a cap, a group and says what empty means', () => {
  for (const id of S.STAGE2_CHECK_IDS) {
    const c = S.CHECKS[id];
    assert.equal(c.id, id);
    assert.ok(S.ROWS[c.row], id + ' row shape');
    assert.equal(c.collector, id.split('.')[0]);
    assert.ok(S.COLLECTORS[c.collector].checks.includes(id));
    assert.ok(['machine', 'both'].includes(c.scope), id + ' scope');
    assert.equal(typeof c.usesSince, 'boolean');
    assert.equal(typeof c.canBeEmpty, 'boolean');
    assert.ok(c.budgetMs >= 1000 && c.maxRows >= 1, id + ' budget and cap');
    assert.ok(c.title.length > 5 && c.emptyMeans.length > 5, id + ' wording');
    assert.ok(!/\b(RAT|RMM|exe|IFEO|RDP|registry|policy|GPO)\b/i.test(c.title), id + ' title is plain English');
    assert.ok(!c.canBeEmpty ? /^Never: /.test(c.emptyMeans) : !/^Never/.test(c.emptyMeans), id + ' empty wording matches canBeEmpty');
  }
  // Every check, first stage included, sits in one of the sample's five groups.
  for (const id of S.ALL_CHECK_IDS) assert.ok(Object.prototype.hasOwnProperty.call(S.CHECK_GROUPS, S.CHECKS[id].group), id);
  assert.deepEqual(Object.keys(S.CHECK_GROUPS), ['remote-tools', 'new-programs', 'security', 'damage', 'accounts-network']);
  assert.deepEqual([...new Set(S.COLLECTORS.settings.checks.map((id) => S.CHECKS[id].group))], ['security', 'damage']);
  assert.deepEqual([...new Set(S.COLLECTORS.accounts.checks.map((id) => S.CHECKS[id].group))], ['accounts-network']);
  // Checks that look back to the chosen date, and the ones that say how far back their source reaches.
  assert.deepEqual(S.STAGE2_CHECK_IDS.filter((id) => S.CHECKS[id].usesSince),
    ['settings.defenderevents', 'settings.devices', 'settings.recyclebin', 'accounts.events', 'accounts.signins', 'accounts.remotesignins']);
  assert.deepEqual(S.STAGE2_CHECK_IDS.filter((id) => S.CHECKS[id].coverage),
    ['settings.defenderevents', 'settings.antivirushistory', 'settings.services', 'settings.devices', 'settings.recyclebin',
      'accounts.events', 'accounts.signins', 'accounts.remotesignins', 'accounts.logscleared']);
  assert.deepEqual(S.STAGE2_CHECK_IDS.filter((id) => S.CHECKS[id].notApplicable), ['settings.antivirus', 'settings.encryption']);
});

test('second stage: collector timeouts', () => {
  assert.equal(S.COLLECTORS.settings.timeoutMs, 340000);
  assert.equal(S.COLLECTORS.accounts.timeoutMs, 270000);
});

test('dates: the arrival-date sources are untouched; moments are a separate list', () => {
  // timeline.js works out "first seen" from DATE_SOURCES and has a label for each: nothing may be added there by this stage.
  assert.deepEqual(Object.keys(S.DATE_SOURCES), ['uninstall-installdate', 'reg-key-lastwrite', 'file-created', 'file-modified', 'folder-created',
    'prefetch-created', 'prefetch-modified', 'process-start', 'service-7045', 'event-time', 'pca-last-launch', 'pca-record', 'tool-log-line']);
  assert.deepEqual(Object.keys(S.MOMENT_SOURCES), ['password-set', 'account-last-logon', 'recycle-deleted', 'extension-installed']);
  for (const k of Object.keys(S.MOMENT_SOURCES)) assert.ok(!Object.prototype.hasOwnProperty.call(S.DATE_SOURCES, k), k);
  const withMoments = Object.entries(S.ROWS).filter(([, shape]) => shape.moments).map(([name, shape]) => [name, shape.moments]);
  assert.deepEqual(withMoments, [['recycled', ['recycle-deleted']], ['account', ['password-set', 'account-last-logon']], ['browserExtension', ['extension-installed']]]);
  for (const [, list] of withMoments) for (const m of list) assert.ok(S.MOMENT_SOURCES[m], m);
});

// ---------------------------------------------------------------------------
// The settings table
// ---------------------------------------------------------------------------

const SETTING_CHECKS = ['settings.update', 'settings.remote', 'settings.smartscreen', 'settings.uac', 'settings.lockin', 'settings.winlogon', 'settings.recovery', 'accounts.autologon', 'accounts.proxy'];

test('settings table: every entry is well formed and marked with how sure the research was', () => {
  assert.deepEqual(S.STAGE2_CHECK_IDS.filter((id) => S.CHECKS[id].row === 'setting'), SETTING_CHECKS);
  assert.deepEqual(S.SURE_MARKS, ['MS', 'WEB', 'OWN', 'VERIFY', 'NEW']);
  const places = new Set();
  for (const [id, s] of Object.entries(S.SETTINGS)) {
    assert.ok(/^[a-z]+\.[a-z0-9-]+$/.test(id), id);
    assert.ok(SETTING_CHECKS.includes(s.check), id + ' check');
    assert.ok(Array.isArray(s.scopes) && s.scopes.length >= 1 && s.scopes.every((x) => S.SETTING_SCOPES.includes(x)) && new Set(s.scopes).size === s.scopes.length, id + ' scopes');
    assert.ok(S.SURE_MARKS.includes(s.sure), id + ' sure');
    assert.ok(typeof s.note === 'string' && s.note.length > 5, id + ' note');
    assert.equal(typeof s.secret, 'boolean', id);
    // A key under the root, never a root of its own and never the elevated user's hive.
    assert.ok(typeof s.key === 'string' && /^[A-Za-z]/.test(s.key) && !/\\$/.test(s.key) && !/\\\\/.test(s.key), id + ' key');
    assert.ok(!/^(HK|Registry::)/i.test(s.key) && !/CURRENT_USER/i.test(s.key), id + ' key has no root');
    assert.ok(typeof s.value === 'string', id + ' value');
    assert.ok(/^[\x20-\x7e]*$/.test(s.key + s.value), id + ' is ASCII (it is carried in a .ps1)');
    for (const scope of s.scopes) {
      const place = (scope + '|' + s.key + '|' + s.value).toLowerCase();
      assert.ok(!places.has(place), id + ' reads a place another setting already reads');
      places.add(place);
    }
  }
  assert.deepEqual(S.SETTING_IDS, Object.keys(S.SETTINGS));
  // Exactly one secret: the stored auto-logon password. Presence only.
  assert.deepEqual(S.SETTING_IDS.filter((id) => S.SETTINGS[id].secret), ['autologon.password']);
  assert.equal(S.SETTINGS['autologon.password'].value, 'DefaultPassword');
  // A check that reads the chosen account's hive is scope 'both', so a hive that is not loaded fails it.
  for (const id of SETTING_CHECKS) {
    const usesProfile = Object.values(S.SETTINGS).some((s) => s.check === id && s.scopes.includes('profile'));
    assert.equal(S.CHECKS[id].scope, usesProfile ? 'both' : 'machine', id);
  }
});

test('settings table: one row per setting and scope, and that count is the check\'s cap', () => {
  const both = S.settingsTable('settings').concat(S.settingsTable('accounts'));
  assert.equal(both.length, Object.values(S.SETTINGS).reduce((n, s) => n + s.scopes.length, 0));
  for (const id of SETTING_CHECKS) {
    const rows = S.settingsTable(S.CHECKS[id].collector).filter((e) => e.check === id);
    assert.equal(rows.length, S.CHECKS[id].maxRows, id);
    assert.equal(S.CHECKS[id].canBeEmpty, false, id);
  }
  assert.ok(S.settingsTable('settings').every((e) => e.check.startsWith('settings.')));
  assert.ok(S.settingsTable('accounts').every((e) => e.check.startsWith('accounts.')));
  assert.deepEqual(S.settingsTable('quick'), []);
  assert.deepEqual(Object.keys(S.settingsTable('accounts')[0]), ['id', 'check', 'scope', 'key', 'value', 'secret']);
});

test('settings table: the PowerShell form a collector carries', () => {
  for (const c of S.STAGE2_COLLECTOR_IDS) {
    const text = S.psSettingsTable(c);
    const lines = text.split('\n');
    assert.equal(lines[0], '$SettingDefs = @(');
    assert.equal(lines[lines.length - 1], ')');
    assert.equal(lines.length - 2, S.settingsTable(c).length);
    assert.ok(/^[\x20-\x7e\n]*$/.test(text), c + ' is ASCII');
    for (const line of lines.slice(1, -1)) assert.match(line, /^ {2}@\{ id = '[a-z0-9.-]+'; check = '[a-z.]+'; scope = '(machine|profile)'; key = '[^']+'; value = '[^']*'; secret = \$(true|false) \}$/);
    // The table itself must not trip the collector lint (it names DefaultPassword as a value to test for, never to read).
    assert.deepEqual(S.lintCollectorSource(text), [], c);
  }
  assert.match(S.psSettingsTable('accounts'), /id = 'autologon\.password'; .* value = 'DefaultPassword'; secret = \$true \}/);
});

test('settings table: PowerShell reads its own form back', { skip: PWSH ? false : 'set TM_TEST_PWSH to run' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-settings-'));
  try {
    for (const c of S.STAGE2_COLLECTOR_IDS) {
      const file = path.join(dir, c + '.ps1');
      fs.writeFileSync(file, S.psSettingsTable(c) + '\n$SettingDefs | ForEach-Object { New-Object PSObject -Property $_ } | Select-Object id, check, scope, key, value, secret | ConvertTo-Json -Depth 3 -Compress\n');
      const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', file], { encoding: 'utf8', timeout: 60000 });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), S.settingsTable(c), c);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('settingPath: HKEY_LOCAL_MACHINE, or HKEY_USERS\\<SID> for the chosen account; never HKCU', () => {
  assert.deepEqual(S.settingPath('rdp.deny-connections', 'machine'), {
    root: 'HKEY_LOCAL_MACHINE', key: 'SYSTEM\\CurrentControlSet\\Control\\Terminal Server', value: 'fDenyTSConnections',
    display: 'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server : fDenyTSConnections',
  });
  const p = S.settingPath('lockin.task-manager', 'profile', SID);
  assert.deepEqual([p.root, p.key, p.value], ['HKEY_USERS', SID + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'DisableTaskMgr']);
  assert.equal(S.settingPath('smartscreen.edge-user', 'profile', SID).display.endsWith(' : (default)'), true);
  assert.equal(S.settingPath('lockin.task-manager', 'profile'), null, 'a profile setting needs the SID');
  assert.equal(S.settingPath('lockin.task-manager', 'profile', 'S-1-5-18'), null, 'and it must be an account SID');
  assert.equal(S.settingPath('rdp.deny-connections', 'profile', SID), null, 'a machine-only setting has no profile place');
  assert.equal(S.settingPath('made.up', 'machine'), null);
  assert.equal(S.settingPath('__proto__', 'machine'), null);
});

// ---------------------------------------------------------------------------
// Row keys
// ---------------------------------------------------------------------------

test('row keys: every shape says what tells its rows apart, from its own fields', () => {
  assert.deepEqual(Object.keys(S.ROW_KEYS).sort(), Object.keys(S.ROWS).sort());
  for (const [name, fields] of Object.entries(S.ROW_KEYS)) {
    if (fields === null) continue;
    for (const f of fields) {
      assert.ok(Object.prototype.hasOwnProperty.call(S.ROWS[name].fields, f), name + '.' + f);
      assert.notEqual(S.ROWS[name].fields[f], 'dates', name + '.' + f);
      assert.notEqual(S.ROWS[name].fields[f], 'string[]', name + '.' + f);
    }
  }
  // Event lists have no identity, so nothing can point at one of their rows.
  assert.deepEqual(Object.keys(S.ROW_KEYS).filter((k) => S.ROW_KEYS[k] === null),
    ['toollog', 'syncro', 'pca', 'defenderEvent', 'accountEvent', 'signIn', 'remoteSignIn', 'logCleared']);
});

test('rowKey: one string per row; null when there is nothing to go by', () => {
  assert.equal(S.rowKey('settings.lockin', SAMPLE.setting), '["lockin.task-manager","profile"]');
  assert.equal(S.rowKey('accounts.local', SAMPLE.account), JSON.stringify([OTHER_SID]));
  assert.equal(S.rowKey('accounts.hosts', SAMPLE.hostsLine), JSON.stringify(['C:\\Windows\\System32\\drivers\\etc\\hosts', 23]));
  assert.equal(S.rowKey('settings.exclusions', SAMPLE.defenderExclusion), JSON.stringify(['path', 'preference', PROFILE + '\\Downloads']));
  assert.equal(S.rowKey('settings.windows', SAMPLE.windows), '[]');
  assert.equal(S.rowKey('quick.processes', { pid: 4312 }), '[4312]');
  assert.equal(S.rowKey('accounts.signins', SAMPLE.signIn), null);
  assert.equal(S.rowKey('accounts.local', {}), null);
  assert.equal(S.rowKey('accounts.local', { sid: ['x'] }), null);
  assert.equal(S.rowKey('made.up', SAMPLE.account), null);
  assert.equal(S.rowKey('accounts.local', null), null);
  // Different rows of a sound result have different keys.
  for (const id of S.STAGE2_CHECK_IDS) {
    const keys = sampleRows(id).map((r) => S.rowKey(id, r));
    if (keys[0] !== null) assert.equal(new Set(keys).size, keys.length, id);
  }
});

// ---------------------------------------------------------------------------
// validateCheck
// ---------------------------------------------------------------------------

test('validateCheck: a sound ok result for every second-stage check', () => {
  for (const id of S.STAGE2_CHECK_IDS) assert.deepEqual(S.validateCheck(okCheck(id)), [], id);
});

test('validateCheck: second-stage rows must have exactly their fields', () => {
  for (const id of S.STAGE2_CHECK_IDS) {
    const shape = S.ROWS[S.CHECKS[id].row];
    const rows = sampleRows(id);
    for (const field of Object.keys(shape.fields)) {
      const cut = clone(rows);
      delete cut[0][field];
      assert.match(problemsOf(okCheck(id, cut)), new RegExp('rows\\[0\\]\\.' + field + ': is missing'), id + ' ' + field);
    }
    const extra = clone(rows);
    extra[0].surprise = 1;
    assert.match(problemsOf(okCheck(id, extra)), /unexpected field \(unexpected name\)/, id);
  }
  assert.match(withRow('settings.windows', { smartAppControl: 'on' }), /smartAppControl: is not one of the allowed values/);
  assert.match(withRow('settings.windows', { build: '26200' }), /build: must be a number/);
  assert.match(withRow('settings.defender', { statusRead: null }), /statusRead: must be true or false/);
  assert.match(withRow('settings.defenderevents', { eventId: 1116 }), /eventId: is not one of the allowed values/);
  assert.match(withRow('settings.exclusions', { kind: 'folder' }), /kind: is not one of the allowed values/);
  assert.match(withRow('settings.blockedtools', { kind: 'debugger' }), /kind: is not one of the allowed values/);
  assert.match(withRow('accounts.groups', { groupSid: 'S-1-5-32-545' }), /groupSid: is not one of the allowed values/);
  assert.match(withRow('accounts.events', { eventId: 4688 }), /eventId: is not one of the allowed values/);
  assert.match(withRow('accounts.signins', { eventId: 4634 }), /eventId: is not one of the allowed values/);
  assert.match(withRow('accounts.remotesignins', { log: 'security' }), /log: is not one of the allowed values/);
  assert.match(withRow('accounts.portproxy', { kind: 'tcp' }), /kind: is not one of the allowed values/);
  assert.match(withRow('accounts.extensions', { browser: 'firefox' }), /browser: is not one of the allowed values/);
});

test('validateCheck: which second-stage checks can never be "empty"', () => {
  const never = S.STAGE2_CHECK_IDS.filter((id) => !S.CHECKS[id].canBeEmpty);
  assert.deepEqual(never, ['settings.windows', 'settings.defender', 'settings.update', 'settings.services', 'settings.remote', 'settings.firewall',
    'settings.smartscreen', 'settings.uac', 'settings.lockin', 'settings.winlogon', 'settings.recovery', 'settings.boot', 'settings.safeboot',
    'accounts.local', 'accounts.groups', 'accounts.audit', 'accounts.autologon', 'accounts.proxy']);
  for (const id of never) assert.match(problemsOf(emptyCheck(id)), /can never be empty/, id);
  for (const id of S.STAGE2_CHECK_IDS.filter((x) => S.CHECKS[x].canBeEmpty)) assert.deepEqual(S.validateCheck(emptyCheck(id)), [], id);
  // Only the two whose source can be missing from a Windows may be "not applicable".
  const na = (id) => S.validateCheck({ id, status: 'skipped', rows: [], coverageFrom: null, ms: 0, error: 'not-applicable: no such thing here' });
  assert.deepEqual(na('settings.antivirus'), []);
  assert.deepEqual(na('settings.encryption'), []);
  assert.match(na('settings.exclusions').join('\n'), /cannot be not-applicable/);
  assert.match(na('accounts.hosts').join('\n'), /cannot be not-applicable/);
});

test('validateCheck: exclusions Windows hides from administrators are a failure, never "nothing found" (CR-01)', () => {
  assert.equal(S.FAIL_CODES['hidden-by-policy'].status, 'failed');
  const hidden = { id: 'settings.exclusions', status: 'failed', rows: [], coverageFrom: null, ms: 40, error: 'hidden-by-policy: HideExclusionsFromLocalAdmins is on' };
  assert.deepEqual(S.validateCheck(hidden), []);
  assert.equal(S.errorCode(hidden), 'hidden-by-policy');
  assert.match(problemsOf(Object.assign({}, hidden, { status: 'empty' })), /error: must be null when status is empty/);
  assert.match(problemsOf(Object.assign({}, hidden, { status: 'skipped' })), /does not go with status skipped/);
  // The policy list can still be read when Defender's own list is hidden: those rows are kept.
  const part = Object.assign({}, hidden, { rows: [Object.assign(clone(SAMPLE.defenderExclusion), { source: 'policy' })] });
  assert.deepEqual(S.validateCheck(part), []);
});

test('validateCheck: a settings check has one row per setting and scope', () => {
  // Every setting there, each of them absent: sound.
  for (const id of SETTING_CHECKS) assert.deepEqual(S.validateCheck(okCheck(id)), [], id);
  // A value that is there.
  const on = settingCheck('settings.lockin', [['lockin.task-manager', 'profile', { present: true, valueKind: 'dword', number: 1, dates: [{ utc: '2026-12-10T14:12:00Z', source: 'reg-key-lastwrite' }] }]]);
  assert.deepEqual(S.validateCheck(on), []);
  // One missing with status ok is refused...
  const short = okCheck('settings.lockin');
  short.rows.pop();
  assert.match(problemsOf(short), /a setting of this check has no row/);
  // ...but a check that failed part-way (the account's hive is not loaded) keeps what it got.
  const machineOnly = { id: 'settings.lockin', status: 'failed', rows: sampleRows('settings.lockin').filter((r) => r.scope === 'machine'), coverageFrom: null, ms: 9, error: 'hive-not-loaded' };
  assert.deepEqual(S.validateCheck(machineOnly), []);
  // Listed twice.
  const twice = okCheck('settings.uac');
  twice.rows[1] = clone(twice.rows[0]);
  assert.match(problemsOf(twice), /this setting is listed twice/);
  // A setting of another check, or read in a place it does not have.
  const wrongCheck = okCheck('settings.uac');
  wrongCheck.rows[0] = absent('rdp.port', 'machine');
  assert.match(problemsOf(wrongCheck), /settingId: belongs to another check/);
  const wrongScope = okCheck('settings.uac');
  wrongScope.rows[0] = absent('uac.enable-lua', 'profile');
  assert.match(problemsOf(wrongScope), /scope: this setting is not read in that place/);
  assert.match(problemsOf(settingCheck('settings.uac', [['uac.enable-lua', 'machine', { settingId: 'made.up' }]])), /settingId: is not one of the allowed values/);
  // A value that is not there cannot carry one; a value that is there must say how it was stored.
  assert.match(problemsOf(settingCheck('settings.uac', [['uac.enable-lua', 'machine', { number: 0 }]])), /a setting that is not there cannot have a value/);
  assert.match(problemsOf(settingCheck('settings.uac', [['uac.enable-lua', 'machine', { present: true }]])), /valueKind: is missing for a value that is there/);
  assert.match(problemsOf(settingCheck('settings.uac', [['uac.enable-lua', 'machine', { present: true, valueKind: 'DWord', number: 0 }]])), /valueKind: is not one of the allowed values/);
  // Text limits; binary is upper-case hex of at most SETTING_BINARY_MAX_BYTES bytes.
  const text = (t, kind) => problemsOf(settingCheck('settings.winlogon', [['winlogon.legal-text', 'machine', { present: true, valueKind: kind || 'string', text: t }]]));
  assert.equal(text('x'.repeat(S.SETTING_TEXT_MAX_CHARS)), '');
  assert.match(text('x'.repeat(S.SETTING_TEXT_MAX_CHARS + 1)), /text: is longer than the contract allows/);
  const bin = (t) => problemsOf(settingCheck('accounts.proxy', [['proxy.winhttp', 'machine', { present: true, valueKind: 'binary', number: 600, text: t, textCut: true }]]));
  assert.equal(bin('2800AF00'.repeat(S.SETTING_BINARY_MAX_BYTES / 4)), '');
  assert.match(bin('00'.repeat(S.SETTING_BINARY_MAX_BYTES + 1)), /text: is longer than the contract allows/);
  assert.match(bin('2800af'), /a binary value must be upper-case hex/);
});

test('validateCheck: the stored auto-logon password is true or false, never the value', () => {
  const present = settingCheck('accounts.autologon', [['autologon.password', 'machine', { present: true, valueKind: 'string' }]]);
  assert.deepEqual(S.validateCheck(present), []);
  const leakedText = settingCheck('accounts.autologon', [['autologon.password', 'machine', { present: true, valueKind: 'string', text: 'Tr0ub4dor-example' }]]);
  assert.match(problemsOf(leakedText), /this setting is a secret, so only whether it exists may be reported/);
  assert.ok(!problemsOf(leakedText).includes('Tr0ub4dor'), 'a problem never repeats a value');
  const leakedLength = settingCheck('accounts.autologon', [['autologon.password', 'machine', { present: true, valueKind: 'string', number: 17 }]]);
  assert.match(problemsOf(leakedLength), /this setting is a secret/);
  // A result that carries the value does not survive settling: the check reads failed with no rows.
  const o = goodOutput('accounts');
  o.checks[o.checks.findIndex((c) => c.id === 'accounts.autologon')] = leakedText;
  const settled = S.settleChecks('accounts', o).find((c) => c.id === 'accounts.autologon');
  assert.deepEqual([settled.status, S.errorCode(settled), settled.rows.length], ['failed', 'malformed-output', 0]);
  assert.ok(!JSON.stringify(settled).includes('Tr0ub4dor'));
});

test('validateCheck: fixed sets (firewall profiles, watched services, audit settings)', () => {
  const fw = okCheck('settings.firewall');
  fw.rows.pop();
  assert.match(problemsOf(fw), /one of the fixed set has no row/);
  const fw2 = okCheck('settings.firewall');
  fw2.rows[2].profile = 'domain';
  assert.match(problemsOf(fw2), /profile: is listed twice/);
  const sv = okCheck('settings.services');
  sv.rows.shift();
  assert.match(problemsOf(sv), /one of the fixed set has no row/);
  assert.deepEqual(S.validateCheck({ id: 'settings.services', status: 'timedOut', rows: sv.rows, coverageFrom: null, ms: 20000, error: 'budget' }), []);
  assert.match(withRow('settings.services', { name: 'SupremoService' }), /name: is not one of the allowed values/);
  // sshd is not on most PCs: a row for it with installed false.
  const noSsh = okCheck('settings.services');
  Object.assign(noSsh.rows.find((r) => r.name === 'sshd'), { installed: false, state: null, startMode: null, delayedStart: null, dates: [] });
  assert.deepEqual(S.validateCheck(noSsh), []);
  // Audit: a GUID Windows did not print is "not known", so one row is enough, but never the same one twice.
  assert.deepEqual(S.validateCheck(okCheck('accounts.audit')), []);
  assert.match(problemsOf(okCheck('accounts.audit', [clone(SAMPLE.auditSetting), clone(SAMPLE.auditSetting)])), /subcategory: is listed twice/);
});

test('validateCheck: second-stage limits and formats', () => {
  assert.match(withRow('accounts.local', { sid: 'S-1-5-18' }), /sid: must be an account SID/);
  assert.match(withRow('accounts.local', { accountExists: false }), /an account that has gone cannot have a name or be enabled/);
  assert.match(withRow('accounts.local', { accountExists: false, name: null, enabled: null, hasProfile: false }), /a row needs an account or an account folder/);
  assert.equal(withRow('accounts.local', { accountExists: false, name: null, enabled: null, source: null, passwordRequired: null, hasProfile: true, profilePath: 'C:\\Users\\Support', dates: [] }), '');
  assert.match(withRow('accounts.groups', { memberSid: 'Support' }), /memberSid: must be a SID/);
  assert.equal(withRow('accounts.groups', { memberSid: 'S-1-5-11', memberKind: 'group' }), '');
  assert.match(withRow('accounts.events', { targetSid: 'DESKTOP-7Q2K\\Support' }), /targetSid: must be a SID or null/);
  assert.match(withRow('accounts.signins', { targetSid: 'x' }), /targetSid: must be a SID or null/);
  assert.equal(withRow('accounts.signins', { targetSid: 'S-1-5-18' }), '');
  assert.equal(withRow('accounts.hosts', { raw: 'x'.repeat(S.HOSTS_LINE_MAX_CHARS) }), '');
  assert.match(withRow('accounts.hosts', { raw: 'x'.repeat(S.HOSTS_LINE_MAX_CHARS + 1) }), /raw: is longer than 1000 characters/);
  assert.match(withRow('accounts.hosts', { lineNumber: 0 }), /lineNumber: must be a whole number, 1 or more/);
  assert.match(withRow('accounts.extensions', { extensionId: 'not-an-id' }), /extensionId: must be 32 letters a to p/);
  assert.match(withRow('accounts.extensions', { permissions: Array.from({ length: S.EXTENSION_PERMISSIONS_MAX + 1 }, () => 'tabs') }), /permissions: has more than 200 items/);
  assert.match(withRow('settings.recyclebin', { drive: 'C:\\' }), /drive: must be a drive letter and a colon/);
  // Drive encryption: type names only. A recovery password would have digits and dashes in it.
  assert.equal(withRow('settings.encryption', { protectorTypes: ['Tpm', 'RecoveryPassword'] }), '');
  const leak = withRow('settings.encryption', { protectorTypes: ['111111-222222-333333-444444-555555-666666-777777-888888'] });
  assert.match(leak, /protectorTypes: must be type names only/);
  assert.ok(!leak.includes('111111'));
  // No more rows than the cap.
  for (const id of S.STAGE2_CHECK_IDS) {
    const over = okCheck(id);
    while (over.rows.length <= S.CHECKS[id].maxRows) over.rows.push('not even a row');
    assert.ok(S.validateCheck(over).includes(id + '.rows: has more rows than this check may return'), id);
  }
});

test('validateCheck: dates on second-stage rows', () => {
  const dates = (id, list) => withRow(id, { dates: list });
  // Moments ride only on the shapes that name them.
  assert.equal(dates('accounts.local', [{ utc: '2026-12-10T14:15:00Z', source: 'password-set' }, { utc: '2026-12-11T09:00:00Z', source: 'account-last-logon' }, { utc: '2026-12-10T14:14:50Z', source: 'folder-created' }]), '');
  assert.match(dates('accounts.local', [{ utc: '2026-12-10T14:15:00Z', source: 'recycle-deleted' }]), /source: is not a date source this row can have/);
  assert.match(dates('settings.recyclebin', [{ utc: '2026-12-10T14:15:00Z', source: 'password-set' }]), /source: is not a date source this row can have/);
  assert.match(dates('accounts.extensions', [{ utc: '2026-12-10T14:15:00Z', source: 'reg-key-lastwrite' }]), /source: is not a date source this row can have/);
  assert.match(dates('accounts.local', [{ utc: '2026-12-10T14:15:00Z', source: 'made-up' }]), /source: is not a known date source/);
  assert.match(dates('accounts.local', [{ utc: '10/12/2026 14:15', source: 'password-set' }]), /utc: must be an ISO date in UTC ending in Z/);
  // A first-stage row can never carry a moment.
  const file = { id: 'remote.files', status: 'ok', rows: [Object.assign(clone(require('./fixtures/case-supremo-helpline.json').checks.find((c) => c.id === 'remote.files').rows[0]), { dates: [{ utc: '2026-12-10T14:15:00Z', source: 'password-set' }] })], coverageFrom: null, ms: 1, error: null };
  assert.match(problemsOf(file), /source: is not a date source this row can have/);
  // PowerShell 5.1 prints a one-item list as a bare object: normaliseCheck puts it right for the new list fields too.
  const bare = okCheck('accounts.hosts');
  bare.rows[0].names = 'www.bank.example';
  bare.rows[0].dates = bare.rows[0].dates[0];
  assert.deepEqual(S.validateCheck(S.normaliseCheck(bare)), []);
});

// ---------------------------------------------------------------------------
// Whole results, input and settling
// ---------------------------------------------------------------------------

test('validateCollectorOutput: a sound result from each second-stage collector', () => {
  for (const c of S.STAGE2_COLLECTOR_IDS) assert.deepEqual(S.validateCollectorOutput(goodOutput(c)), [], c);
  // A check that belongs to the other collector is refused, a missing one is named, and only newprog may send context.
  const mixed = goodOutput('settings');
  mixed.checks.push(okCheck('accounts.hosts'));
  assert.match(S.validateCollectorOutput(mixed).join('\n'), /accounts\.hosts does not belong to this collector/);
  const short = goodOutput('accounts');
  short.checks = short.checks.filter((c) => c.id !== 'accounts.signins');
  assert.match(S.validateCollectorOutput(short).join('\n'), /checks: accounts\.signins is missing/);
  const ctx = Object.assign(goodOutput('settings'), { context: { status: 'ok', error: null, ms: 1 } });
  assert.match(S.validateCollectorOutput(ctx).join('\n'), /context: only the newprog collector returns one/);
  assert.match(S.validateCollectorOutput(Object.assign(goodOutput('settings'), { collector: 'slow' })).join('\n'), /collector: is not one of quick, remote, newprog, settings, accounts/);
});

test('collectorEnv: the same one value for all five collectors, with nothing added', () => {
  const input = { sinceUtc: T0, profileSid: SID, profilePath: PROFILE, toolName: 'Supremo' };
  const env = S.collectorEnv(input);
  assert.deepEqual(Object.keys(env), ['TM_SCAM_INPUT']);
  assert.deepEqual(JSON.parse(env.TM_SCAM_INPUT), { sinceUnixMs: Date.parse(T0), profileSid: SID, profilePath: PROFILE, toolName: 'Supremo', mode: 'scan' });
  // The header a second-stage collector prints back is the same four fields.
  assert.deepEqual(Object.keys(goodOutput('settings').input), ['sinceUtc', 'profileSid', 'mode', 'toolNameGiven']);
});

test('settleChecks: second-stage results pass through; anything broken reads failed, never empty', () => {
  for (const c of S.STAGE2_COLLECTOR_IDS) {
    const o = goodOutput(c);
    const settled = S.settleChecks(c, o);
    assert.deepEqual(settled.map((x) => x.id), S.COLLECTORS[c].checks);
    assert.deepEqual(settled, o.checks);
    for (const bad of [null, 'text', [], {}, { checks: [] }]) {
      const all = S.settleChecks(c, bad);
      assert.deepEqual(all.map((x) => x.id), S.COLLECTORS[c].checks);
      for (const x of all) { assert.deepEqual([x.status, x.rows.length], ['failed', 0]); assert.deepEqual(S.validateCheck(x), []); }
    }
  }
  // The wrong collector's output is not accepted as this one's.
  for (const x of S.settleChecks('settings', goodOutput('accounts'))) assert.deepEqual([x.status, S.errorCode(x)], ['failed', 'malformed-output']);
  // One check missing and one malformed: only those two fail.
  const o = goodOutput('accounts');
  o.checks = o.checks.filter((c) => c.id !== 'accounts.dns');
  o.checks.find((c) => c.id === 'accounts.hosts').rows[0].lineNumber = 'twenty-three';
  const by = Object.fromEntries(S.settleChecks('accounts', o).map((c) => [c.id, c]));
  assert.deepEqual([by['accounts.dns'].status, S.errorCode(by['accounts.dns'])], ['failed', 'missing-from-output']);
  assert.deepEqual([by['accounts.hosts'].status, S.errorCode(by['accounts.hosts']), by['accounts.hosts'].rows.length], ['failed', 'malformed-output', 0]);
  assert.equal(Object.values(by).filter((c) => c.status === 'ok').length, S.COLLECTORS.accounts.checks.length - 2);
  // An "empty" from a check that can never be empty does not survive.
  const e = goodOutput('settings');
  e.checks[e.checks.findIndex((c) => c.id === 'settings.lockin')] = emptyCheck('settings.lockin');
  const lockin = S.settleChecks('settings', e).find((c) => c.id === 'settings.lockin');
  assert.deepEqual([lockin.status, S.errorCode(lockin)], ['failed', 'malformed-output']);
  // A script that gave nothing at all.
  const dead = S.checksWhenScriptFails('settings', 'timedOut', 'script-timeout: stalled at settings.recyclebin');
  assert.deepEqual(dead.map((c) => c.id), S.COLLECTORS.settings.checks);
  for (const c of dead) { assert.equal(c.status, 'timedOut'); assert.deepEqual(S.validateCheck(c), []); }
  assert.throws(() => S.settleChecks('made-up', {}), /Unknown collector/);
});

test('progress lines name second-stage checks', () => {
  assert.deepEqual(S.parseStep(S.stepLine(3, 21, 'settings.exclusions')), { n: 3, total: 21, checkId: 'settings.exclusions' });
  assert.equal(S.parseStep('3/21 settings.made-up'), null);
});

test('main-only fields: the second stage adds none, and stripping leaves its rows whole', () => {
  assert.deepEqual(S.MAIN_ONLY_FIELDS, { syncro: ['shopSubdomain'] });
  for (const id of S.STAGE2_CHECK_IDS) assert.deepEqual(S.stripMainOnly(okCheck(id)), okCheck(id), id);
});

// ---------------------------------------------------------------------------
// Collector lint: the read-only forms pass, the changing forms do not
// ---------------------------------------------------------------------------

test('lintCollectorSource: second-stage bans', () => {
  const hit = (line) => [...new Set(S.lintCollectorSource(line).map((p) => p.split(': ')[1]))];
  assert.deepEqual(hit('& bcdedit.exe /set "{current}" safeboot minimal'), ['read-only-tool']);
  assert.deepEqual(hit('& bcdedit /deletevalue "{current}" safeboot'), ['read-only-tool']);
  assert.deepEqual(hit('reagentc /disable'), ['read-only-tool']);
  assert.deepEqual(hit('& manage-bde.exe -off C:'), ['read-only-tool']);
  assert.deepEqual(hit('auditpol /set /subcategory:"Logon" /success:enable'), ['read-only-tool']);
  assert.deepEqual(hit('wevtutil cl Security'), ['read-only-tool']);
  assert.deepEqual(hit('vssadmin delete shadows /all /quiet'), ['read-only-tool']);
  assert.deepEqual(hit('Disable-LocalUser -SID $sid'), ['settings-change']);
  assert.deepEqual(hit('Remove-LocalGroupMember -SID S-1-5-32-544 -Member $m'), ['settings-change']);
  assert.deepEqual(hit('Disable-NetAdapter -Name $alias -Confirm:$false'), ['settings-change']);
  assert.deepEqual(hit('Set-DnsClientServerAddress -InterfaceIndex 4 -ResetServerAddresses'), ['settings-change']);
  assert.deepEqual(hit('Clear-RecycleBin -Force'), ['settings-change']);
  assert.deepEqual(hit('Disable-ComputerRestore -Drive "C:\\"'), ['settings-change']);
  assert.deepEqual(hit('Suspend-BitLocker -MountPoint C:'), ['settings-change']);
  assert.deepEqual(hit('Set-NetFirewallProfile -All -Enabled True'), ['settings-change']);
  assert.deepEqual(hit('$pw = $k.GetValue(\'DefaultPassword\')'), ['secret-read']);
  assert.deepEqual(hit('$pw = (Get-ItemProperty -LiteralPath $winlogon).DefaultPassword'), ['secret-read']);
  assert.deepEqual(hit('netsh wlan show profile name=$n key=clear'), ['secret-read']);
  assert.deepEqual(hit('$key = (Get-CimInstance SoftwareLicensingService).OA3xOriginalProductKey'), ['secret-read']);
  assert.deepEqual(hit('$rp = $vol.KeyProtector | ForEach-Object { $_.RecoveryPassword }'), ['secret-read']);
  assert.deepEqual(hit('& manage-bde.exe -protectors -get C:').sort(), ['read-only-tool', 'secret-read']);
  assert.deepEqual(hit('$db = Join-Path $userData "Default\\Login Data"'), ['secret-read']);
  assert.deepEqual(hit('cmdkey /list'), ['secret-read']);
});

test('lintCollectorSource: leaves the second stage\'s honest read-only code alone', () => {
  const ok = [
    '$bcd = & bcdedit.exe /enum \'{current}\' 2>&1',
    '$re = & reagentc.exe /info 2>&1',
    '$audit = & auditpol.exe /get /category:* /r 2>&1',
    '$mp = Get-MpPreference',
    '$st = Get-MpComputerStatus',
    '$av = Get-CimInstance -Namespace root\\SecurityCenter2 -ClassName AntiVirusProduct',
    '$fw = Get-NetFirewallProfile',
    '$vols = Get-BitLockerVolume',
    '$types = @($vol.KeyProtector | ForEach-Object { "$($_.KeyProtectorType)" })',
    '$users = Get-LocalUser',
    '$members = Get-LocalGroupMember -SID \'S-1-5-32-544\'',
    '$hasPassword = @($key.GetValueNames()) -contains \'DefaultPassword\'',
    '$dev = Get-PnpDevice -PresentOnly',
    '$hosts = [IO.File]::ReadAllLines($hostsPath)',
    '$ev = Get-WinEvent -LogName Security -FilterXPath $xpath -MaxEvents 1000',
    '$sid = "$($ev.Properties[4].Value)"',
    '$bytes = [IO.File]::ReadAllBytes($record)',
    '$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json',
  ].join('\n');
  assert.deepEqual(S.lintCollectorSource(ok), []);
  for (const b of S.COLLECTOR_BANS) assert.doesNotThrow(() => new RegExp(b.re, 'i'), b.id);
  assert.deepEqual(S.COLLECTOR_BANS.map((b) => b.id).slice(-3), ['read-only-tool', 'settings-change', 'secret-read']);
});

test('lintCollectorSource: the three first-stage collectors still pass with the new bans', () => {
  for (const c of S.COLLECTOR_IDS) {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'scam', S.COLLECTORS[c].script), 'utf8');
    assert.deepEqual(S.lintCollectorSource(source), [], c);
  }
});
