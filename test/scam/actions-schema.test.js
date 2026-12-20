'use strict';

// Tests for src/main/scam/actions-schema.js: the contract for fixing things.
// Run with: node --test test/scam/
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, ticket 48213, invented
// ids and .example names. This repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const S = require('../../src/main/scam/schema.js');
const A = require('../../src/main/scam/actions-schema.js');
const X = require('./fixtures/stage2-samples.js');

const { SID, OTHER_SID, PROFILE, SAMPLE, clone, d } = X;
const PWSH = process.env.TM_TEST_PWSH || '';

const JOB = 'scam-20261220T101500Z-3fa9c2d1';
const NOW = '2026-12-20T10:15:00Z';
const LATER = '2026-12-20T10:20:00Z';
const HASH = 'ab'.repeat(32);
const TOOL = PROFILE + '\\Downloads\\Supremo.exe';
const PROTECT = { appRoots: ['E:\\TM Toolset'], pids: [4321], paths: ['C:\\Program Files\\RepairTech\\Syncro'] };
const GUID = '{0A1B2C3D-1111-4222-8333-444455556666}';

const FACTS = { company: 'Nanosystems S.r.l.', product: 'Supremo', description: 'Supremo Remote Desktop', originalFilename: 'Supremo.exe', fileVersion: '4.11.0', sigStatus: 'Valid', signerName: 'Nanosystems S.r.l.', signerSubject: 'CN=Nanosystems S.r.l., O=Nanosystems S.r.l., C=IT', isOsBinary: false };

// One sound first-stage row for each shape an action can be built from.
const ROW = {
  process: Object.assign({ pid: 5120, name: 'Supremo.exe', path: TOOL, sessionId: 1, ownerSid: SID }, FACTS, { dates: [d('2026-12-10T14:05:00Z', 'process-start')] }),
  liveService: { name: 'SupremoService', displayName: 'Supremo Service', pid: 2260, startMode: 'auto', account: 'LocalSystem', exePath: 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe' },
  network: { interfaceAlias: 'Wi-Fi', media: 'wifi', connectivity: 'internet' },
  uninstall: { hive: 'HKLM64', keyName: GUID, displayName: 'Remote Helper', publisher: null, displayVersion: '1.2.0', installLocation: null, uninstallString: 'MsiExec.exe /X' + GUID, systemComponent: false, dates: [d('2026-12-10T14:06:00Z', 'reg-key-lastwrite')] },
  file: Object.assign({ path: TOOL, origins: ['process'], exists: true, cloudOnly: false, sizeBytes: 9338880 }, FACTS, { zoneText: null, dates: [d('2026-12-10T14:03:00Z', 'file-created'), d('2026-12-10T14:03:05Z', 'file-modified')] }),
  runKey: { kind: 'run-key', scope: 'profile', location: 'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Supremo', command: '"' + TOOL + '" -silent', exePath: TOOL, exeExists: false, enabled: true, dates: [d('2026-12-10T14:06:30Z', 'reg-key-lastwrite')] },
  shortcut: { kind: 'startup-folder', scope: 'profile', location: PROFILE + '\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Helper.lnk', name: 'Helper.lnk', command: '"' + TOOL + '"', exePath: TOOL, exeExists: false, enabled: true, dates: [d('2026-12-10T14:06:40Z', 'file-created')] },
  task: { kind: 'scheduled-task', scope: 'machine', location: '\\Helper\\Keep Alive', name: 'Keep Alive', command: TOOL + ' -silent', exePath: TOOL, exeExists: true, enabled: true, dates: [d('2026-12-10T14:07:00Z', 'file-created')] },
  service: { name: 'SupremoService', displayName: 'Supremo Service', state: 'stopped', startMode: 'auto', account: 'LocalSystem', imagePath: '"C:\\Program Files (x86)\\Supremo\\SupremoService.exe" -service', exePath: 'C:\\Program Files (x86)\\Supremo\\SupremoService.exe', exeExists: true, dates: [d('2026-12-10T14:06:00Z', 'reg-key-lastwrite')] },
  firewall: { ruleId: '{11112222-3333-4444-5555-666677778888}', name: 'Supremo', action: 'allow', direction: 'in', active: true, appPath: TOOL, appExists: true, queryUser: false, dates: [d('2026-12-10T14:05:10Z', 'event-time')] },
};
const setting = (settingId, scope, over) => Object.assign({ settingId, scope, present: true, valueKind: 'dword', number: 1, text: null, textCut: false, dates: [] }, over);

// The rows each action is built from in these tests, and what main also passes.
const CASES = {
  'stop-process': { rows: [['quick.processes', ROW.process]] },
  'stop-service': { rows: [['quick.services', ROW.liveService]] },
  'disconnect-network': { rows: [['quick.online', ROW.network], ['quick.online', Object.assign({}, ROW.network, { interfaceAlias: 'Ethernet', media: 'wired' })]] },
  'remove-program': { rows: [['remote.uninstall', ROW.uninstall]], ctx: { identity: 'weak', owner: 'unknown' } },
  'quarantine-file': { rows: [['remote.files', ROW.file]] },
  'remove-defender-exclusion': { rows: [['settings.exclusions', SAMPLE.defenderExclusion]] },
  'resume-windows-update': { rows: [['settings.update', setting('update.pause-expiry', 'machine', { valueKind: 'string', number: null, text: '2027-01-24T10:00:00Z' })], ['settings.update', setting('update.policy-no-auto-update', 'machine')]] },
  'remove-lockin-policy': { rows: [['settings.lockin', setting('lockin.task-manager', 'profile')], ['settings.lockin', setting('lockin.registry-editor', 'profile')]] },
  'switch-off-remote-desktop': { rows: [['settings.remote', setting('rdp.deny-connections', 'machine', { number: 0 })]] },
  'remove-proxy': { rows: [['accounts.proxy', setting('proxy.enable', 'profile')], ['accounts.proxy', setting('proxy.server', 'profile', { valueKind: 'string', number: null, text: '203.0.113.7:8080' })]] },
  'remove-startup-entry': { rows: [['remote.autoruns', ROW.runKey]] },
  'remove-startup-shortcut': { rows: [['remote.autoruns', ROW.shortcut]] },
  'disable-scheduled-task': { rows: [['remote.autoruns', ROW.task]] },
  'disable-service': { rows: [['remote.services', ROW.service]] },
  'remove-hosts-line': { rows: [['accounts.hosts', SAMPLE.hostsLine]] },
  'remove-port-proxy': { rows: [['accounts.portproxy', SAMPLE.portProxy]] },
  'disable-firewall-rule': { rows: [['newprog.firewall', ROW.firewall]] },
  'disable-account': { rows: [['accounts.local', SAMPLE.account]] },
};
const build = (actionId, change, ctx) => {
  const c = CASES[actionId];
  const rows = c.rows.map(([checkId, row], i) => ({ checkId, row: i === 0 && change ? Object.assign(clone(row), change) : clone(row) }));
  return A.buildTarget(actionId, rows, Object.assign({ profileSid: SID, protect: PROTECT }, c.ctx, ctx));
};
const targetOf = (actionId) => {
  if (actionId === 'delete-expired-quarantine') return { quarantineIds: ['q-0123456789abcdef'] };
  const r = build(actionId);
  assert.equal(r.ok, true, actionId + ': ' + r.error);
  return r.target;
};
// A sound state for an action: only its own state fields.
const STATE = {
  running: true, state: 'running', adapters: ['Wi-Fi'], present: true, exists: true, sizeBytes: 9338880, sha256: HASH, quarantineId: null, quarantinePath: null,
  listed: true, values: [{ settingId: 'lockin.task-manager', scope: 'profile', present: true, valueKind: 'dword', number: 1, text: null }], valueKind: 'string', text: 'x',
  enabled: true, startMode: 'auto', delayedStart: false, linePresent: true, fileSha256: HASH, connect: '203.0.113.7/443', records: 1,
};
const stateOf = (actionId) => Object.fromEntries(A.ACTIONS[actionId].state.map((k) => [k, STATE[k]]));
const allFrozen = (o, seen) => {
  const s = seen || new Set();
  if (!o || typeof o !== 'object' || s.has(o)) return true;
  s.add(o);
  return Object.isFrozen(o) && Object.keys(o).every((k) => allFrozen(o[k], s));
};

// ---------------------------------------------------------------------------
// 1. The tables
// ---------------------------------------------------------------------------

test('tables: every table is frozen all the way down', () => {
  for (const k of ['ACTION_KINDS', 'RECHECK_FACTS', 'ACTIONS', 'ACTION_IDS', 'DECISION_IDS', 'DISMANTLE_ORDER', 'SETTING_FIXES', 'SETTINGS_ACTIONS', 'PROTECTED_FIELDS', 'SAFETY_RULES', 'ACTION_ERRORS', 'RESULT_STATUSES',
    'JOURNAL_PHASES', 'JOURNAL_KEYS', 'JOB_FOLDER', 'JOB_STATES', 'JOB_TRANSITIONS', 'QUARANTINE', 'SYNCRO_NOTE_COUNTS', 'ACTION_BANS', 'RENDERER_KEYS', 'PUT_BACK_KEYS', 'PS_KEYS', 'RESULT_KEYS', 'EVIDENCE_KINDS', 'EVIDENCE_SOURCES']) {
    assert.ok(allFrozen(A[k]), k);
  }
  assert.throws(() => { A.ACTIONS['stop-process'].recheck.push('x'); }, TypeError);
});

test('actions: every action is whole and points only at things that exist', () => {
  assert.equal(A.ACTION_IDS.length, 19);
  for (const id of A.ACTION_IDS) {
    const a = A.ACTIONS[id];
    assert.match(id, /^[a-z]+(-[a-z]+)+$/, id);
    assert.deepEqual(Object.keys(a).sort(), ['appliesTo', 'confirm', 'does', 'kind', 'label', 'putBack', 'recheck', 'rows', 'state', 'target', 'thing'], id);
    assert.ok(A.ACTION_KINDS[a.kind], id + ' kind');
    assert.ok(a.label.length >= 4 && a.label.length <= 40, id + ' label');
    assert.match(a.confirm, /\?/, id + ' confirm asks a question');
    for (const t of [a.label, a.confirm, a.does, a.putBack || '']) assert.doesNotMatch(t, /[^\u0020-\u007e]/, id + ' text is plain ASCII, no emoji');
    assert.ok(['one', 'many'].includes(a.rows), id);
    for (const c of a.appliesTo) assert.ok(S.ALL_CHECK_IDS.includes(c), id + ' applies to a real check: ' + c);
    assert.ok(a.recheck.length >= 1, id + ' re-checks something');
    for (const f of a.recheck) assert.ok(A.RECHECK_FACTS[f], id + ' recheck ' + f);
    assert.ok(a.state.length >= 1, id + ' records a state');
    assert.ok(Object.keys(a.target).length >= 1, id + ' has a target');
    if (a.thing !== null) assert.ok(a.target[a.thing], id + ' thing is a target field');
    // What the screens promise goes with the kind.
    assert.equal(a.putBack === null, a.kind === 'cannot-undo', id + ' put-back goes with its kind');
    if (a.kind === 'cannot-undo') assert.match(a.confirm, /cannot be (undone|put back)|Nothing is removed/, id + ' says it cannot be undone');
    if (a.kind === 'put-back') assert.match(a.confirm, /from this job|reconnect/, id + ' says it can be put back');
    if (a.kind === 'quarantine') assert.match(a.confirm, /30 days/, id + ' says 30 days');
  }
  // Only the expired-quarantine action is not built from scan rows.
  assert.deepEqual(A.ACTION_IDS.filter((id) => A.ACTIONS[id].appliesTo.length === 0), ['delete-expired-quarantine']);
});

test('actions: everything the owner asked to be fixable has an action, of the right kind', () => {
  const kind = (id) => A.ACTIONS[id].kind;
  assert.equal(kind('stop-process'), 'cannot-undo');
  assert.equal(kind('stop-service'), 'cannot-undo');
  assert.equal(kind('disconnect-network'), 'put-back');          // reconnect is its put-back
  assert.match(A.ACTIONS['disconnect-network'].putBack, /^Reconnect/);
  assert.equal(kind('remove-program'), 'cannot-undo');
  assert.equal(kind('quarantine-file'), 'quarantine');
  for (const id of ['remove-defender-exclusion', 'resume-windows-update', 'remove-lockin-policy', 'switch-off-remote-desktop', 'remove-startup-entry', 'disable-scheduled-task', 'disable-service',
    'remove-hosts-line', 'remove-proxy', 'remove-port-proxy', 'disable-firewall-rule', 'disable-account']) assert.equal(kind(id), 'put-back', id);
  assert.equal(kind('remove-startup-shortcut'), 'quarantine');
  // No "fix all": no action applies to every check, and a request carries one action.
  assert.ok(!A.ACTION_IDS.some((id) => /(^|-)(all|everything)(-|$)/.test(id)));
  assert.deepEqual(A.DECISION_IDS, ['leave', 'undo-leave']);
  for (const id of A.DISMANTLE_ORDER) assert.ok(A.ACTIONS[id], id);
});

test('recheck facts: each is used, says what must hold, and fails to a real status', () => {
  const used = new Set(A.ACTION_IDS.flatMap((id) => A.ACTIONS[id].recheck));
  for (const [id, f] of Object.entries(A.RECHECK_FACTS)) {
    assert.ok(used.has(id), id + ' is used by an action');
    assert.ok(['changed-since-scan', 'refused', 'failed'].includes(f.onFail), id);
    assert.ok(f.says.length > 20, id);
  }
  // A fact about the PC that no longer holds is "changed-since-scan", never "failed" or "done".
  for (const id of ['process-same', 'file-same', 'settings-same', 'entry-same', 'hosts-line-same', 'account-same']) assert.equal(A.RECHECK_FACTS[id].onFail, 'changed-since-scan');
});

test('setting fixes: only known, non-secret settings; each belongs to an action that reads its check', () => {
  for (const [id, fix] of Object.entries(A.SETTING_FIXES)) {
    const s = S.SETTINGS[id];
    assert.ok(s, id + ' is in schema.SETTINGS');
    assert.equal(s.secret, false, id + ' is not a secret');
    assert.ok(A.SETTINGS_ACTIONS.includes(fix.action), id);
    assert.ok(A.ACTIONS[fix.action].appliesTo.includes(s.check), id + ' is read by a check its action applies to');
    assert.ok(['delete', 'set-dword'].includes(fix.op), id);
    assert.equal(fix.op === 'set-dword', typeof fix.number === 'number', id);
    assert.ok(fix.when.present === true || Array.isArray(fix.when.numberIs), id);
    assert.ok(fix.plain, id);
  }
  assert.deepEqual(A.SETTINGS_ACTIONS, ['resume-windows-update', 'remove-lockin-policy', 'switch-off-remote-desktop', 'remove-proxy']);
  // The auto-logon password is never a target, and nothing about auto-logon is changed in this stage.
  assert.ok(!Object.keys(A.SETTING_FIXES).some((id) => id.startsWith('autologon.')));
  // Remote Desktop is switched OFF by writing 1, not by deleting the value.
  assert.deepEqual([A.SETTING_FIXES['rdp.deny-connections'].op, A.SETTING_FIXES['rdp.deny-connections'].number], ['set-dword', 1]);
});

test('settingFix: a fix only for a row that is there, whole and as expected', () => {
  assert.equal(A.settingFix(setting('lockin.task-manager', 'profile')).fix.action, 'remove-lockin-policy');
  assert.equal(A.settingFix(setting('lockin.task-manager', 'profile', { present: false })).why, 'not-as-expected');
  assert.equal(A.settingFix(setting('rdp.deny-connections', 'machine', { number: 1 })).why, 'not-as-expected');   // already off
  assert.equal(A.settingFix(setting('rdp.deny-connections', 'machine', { number: 0 })).why, '');
  assert.equal(A.settingFix(setting('proxy.server', 'profile', { valueKind: 'string', text: 'x', textCut: true })).why, 'value-cut');
  assert.equal(A.settingFix(setting('uac.enable-lua', 'machine', { number: 0 })).why, 'no-fix');
  assert.equal(A.settingFix(setting('autologon.password', 'machine')).why, 'secret');
  assert.equal(A.settingFix(null).why, 'no-fix');
  assert.equal(A.settingFix({ settingId: 'made.up' }).fix, null);
});

// ---------------------------------------------------------------------------
// 2. The safety rules
// ---------------------------------------------------------------------------

test('safety rules: each has an id, an owner and words; a named check is a real export', () => {
  const ids = A.SAFETY_RULES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const r of A.SAFETY_RULES) {
    assert.ok(r.rule.length > 30, r.id);
    assert.ok(r.by.length >= 1 && r.by.every((b) => ['contract', 'main', 'powershell'].includes(b)), r.id);
    assert.equal(r.by.includes('contract'), r.check !== null, r.id + ': a rule the contract enforces names its check');
    if (r.check) assert.ok(A[r.check] !== undefined, r.id + ' -> ' + r.check);
  }
  for (const id of ['renderer-sends-ids-only', 'main-resolves-target', 'powershell-table-only', 'recheck-first', 'journal-before-change', 'move-or-export-never-delete', 'process-must-match',
    'protected-targets', 'uninstaller-only-when-trusted', 'no-restart', 'no-secrets-in-journal']) assert.ok(ids.includes(id), id);
});

test('rule renderer-sends-ids-only: exactly jobId, findingId, actionId and an optional reason', () => {
  const ok = { jobId: JOB, findingId: 'tool:supremo', actionId: 'stop-process' };
  assert.deepEqual(A.validateRendererRequest(ok), []);
  assert.deepEqual(A.validateRendererRequest(Object.assign({ reason: 'Customer confirmed it is not theirs' }, ok)), []);
  assert.deepEqual(A.RENDERER_KEYS, ['jobId', 'findingId', 'actionId', 'reason']);
  for (const extra of ['target', 'path', 'pid', 'command', 'rows', 'checkId', 'rowKey', 'mode', 'protect']) {
    assert.match(A.validateRendererRequest(Object.assign({ [extra]: 'C:\\Windows\\System32\\cmd.exe' }, ok)).join('\n'), /unexpected field/, extra);
  }
  assert.match(A.validateRendererRequest(Object.assign({}, ok, { actionId: 'format-drive' })).join('\n'), /not in the table/);
  assert.match(A.validateRendererRequest(Object.assign({}, ok, { actionId: 'put-back' })).join('\n'), /not in the table/);   // put-back has its own request
  assert.match(A.validateRendererRequest(Object.assign({}, ok, { jobId: '..\\..\\x' })).join('\n'), /jobId/);
  assert.match(A.validateRendererRequest(Object.assign({}, ok, { findingId: 'x' })).join('\n'), /findingId/);
  assert.match(A.validateRendererRequest(Object.assign({}, ok, { reason: 'x'.repeat(501) })).join('\n'), /reason/);
  assert.match(A.validateRendererRequest(Object.assign({}, ok, { reason: { toString: () => 'x' } })).join('\n'), /reason/);
  for (const bad of [null, undefined, 'x', 7, [], [ok]]) assert.notDeepEqual(A.validateRendererRequest(bad), []);
  // Leaving a finding needs a typed reason; taking that back does not.
  assert.match(A.validateRendererRequest({ jobId: JOB, findingId: 'tool:supremo', actionId: 'leave' }).join('\n'), /say why/);
  assert.match(A.validateRendererRequest({ jobId: JOB, findingId: 'tool:supremo', actionId: 'leave', reason: '   ' }).join('\n'), /say why/);
  assert.deepEqual(A.validateRendererRequest({ jobId: JOB, findingId: 'tool:supremo', actionId: 'leave', reason: 'The customer uses it for work' }), []);
  assert.deepEqual(A.validateRendererRequest({ jobId: JOB, findingId: 'tool:supremo', actionId: 'undo-leave' }), []);
});

test('put-back request: exactly jobId, entrySeq and an optional reason', () => {
  assert.deepEqual(A.validatePutBackRequest({ jobId: JOB, entrySeq: 2 }), []);
  assert.deepEqual(A.validatePutBackRequest({ jobId: JOB, entrySeq: 2, reason: 'Customer needs it back' }), []);
  assert.match(A.validatePutBackRequest({ jobId: JOB, entrySeq: 2, target: {} }).join('\n'), /unexpected field/);
  for (const seq of [0, -1, 1.5, '2', null]) assert.match(A.validatePutBackRequest({ jobId: JOB, entrySeq: seq }).join('\n'), /entrySeq/);
  assert.notDeepEqual(A.validatePutBackRequest(null), []);
});

test('rule main-resolves-target: findRow finds exactly one stored row by its key, or refuses', () => {
  const second = Object.assign(clone(ROW.process), { pid: 6000 });
  const checks = [{ id: 'quick.processes', status: 'ok', rows: [ROW.process, second], coverageFrom: null, ms: 1, error: null }];
  const key = S.rowKey('quick.processes', ROW.process);
  assert.deepEqual(A.findRow(checks, 'quick.processes', key), { ok: true, row: ROW.process });
  assert.deepEqual(A.findRow(checks, 'quick.processes', S.rowKey('quick.processes', { pid: 1 })), { ok: false, error: 'row-not-found' });
  assert.deepEqual(A.findRow(checks, 'quick.services', key), { ok: false, error: 'row-not-found' });
  assert.deepEqual(A.findRow(checks, 'quick.processes', null), { ok: false, error: 'row-not-found' });
  assert.deepEqual(A.findRow(null, 'quick.processes', key), { ok: false, error: 'row-not-found' });
  // Two rows with one key: nothing is done on a guess.
  const twice = [{ id: 'quick.processes', status: 'ok', rows: [ROW.process, clone(ROW.process)], coverageFrom: null, ms: 1, error: null }];
  assert.deepEqual(A.findRow(twice, 'quick.processes', key), { ok: false, error: 'row-ambiguous' });
  // The same check listed twice is not trusted either.
  assert.deepEqual(A.findRow(checks.concat(checks), 'quick.processes', key), { ok: false, error: 'row-not-found' });
});

test('rule main-resolves-target: every action builds a sound target from stored rows, with exactly its fields', () => {
  for (const id of Object.keys(CASES)) {
    const r = build(id);
    assert.equal(r.ok, true, id + ': ' + r.error);
    assert.deepEqual(Object.keys(r.target).sort(), Object.keys(A.ACTIONS[id].target).sort(), id);
    assert.deepEqual(A.validateTarget(id, r.target, PROTECT), [], id);
    // A target is plain data: it survives the trip to PowerShell and into the journal.
    assert.deepEqual(JSON.parse(JSON.stringify(r.target)), r.target, id);
  }
  assert.deepEqual(Object.keys(CASES).sort(), A.ACTION_IDS.filter((id) => id !== 'delete-expired-quarantine').sort());
  assert.deepEqual(targetOf('stop-process'), { pid: 5120, name: 'Supremo.exe', path: TOOL, startUtc: '2026-12-10T14:05:00Z' });
  assert.deepEqual(targetOf('quarantine-file'), { path: TOOL, sizeBytes: 9338880, createdUtc: '2026-12-10T14:03:00Z', modifiedUtc: '2026-12-10T14:03:05Z' });
  assert.deepEqual(targetOf('disconnect-network'), { interfaceAliases: ['Wi-Fi', 'Ethernet'] });
  assert.deepEqual(targetOf('remove-lockin-policy'), {
    profileSid: SID,
    values: [{ settingId: 'lockin.task-manager', scope: 'profile', present: true, valueKind: 'dword', number: 1, text: null }, { settingId: 'lockin.registry-editor', scope: 'profile', present: true, valueKind: 'dword', number: 1, text: null }],
  });
  assert.equal(targetOf('switch-off-remote-desktop').profileSid, null);   // machine settings carry no account
  assert.deepEqual(targetOf('disable-scheduled-task'), { taskPath: '\\Helper\\Keep Alive', taskName: 'Keep Alive', command: TOOL + ' -silent' });
  assert.deepEqual(targetOf('disable-account'), { sid: OTHER_SID, name: 'Support' });
});

test('rule main-resolves-target: buildTarget refuses rows from the wrong check, unsound rows and the wrong number of rows', () => {
  assert.deepEqual(A.buildTarget('made-up', [], {}), { ok: false, error: 'not-in-table' });
  assert.deepEqual(A.buildTarget('stop-process', [], {}), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(A.buildTarget('stop-process', [{ checkId: 'remote.files', row: ROW.file }], {}), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(A.buildTarget('stop-process', [{ checkId: 'quick.processes', row: ROW.process }, { checkId: 'quick.processes', row: ROW.process }], {}), { ok: false, error: 'action-not-offered' });
  // A row the scan contract would refuse is never acted on.
  assert.deepEqual(build('stop-process', { pid: 'C:\\x' }), { ok: false, error: 'row-not-found' });
  assert.deepEqual(build('stop-process', { extra: 1 }), { ok: false, error: 'row-not-found' });
  // A settings row can only be carried by the action its fix belongs to.
  assert.deepEqual(A.buildTarget('remove-lockin-policy', [{ checkId: 'settings.lockin', row: setting('lockin.screensaver', 'profile') }], { profileSid: SID }), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(A.buildTarget('remove-proxy', [{ checkId: 'accounts.proxy', row: setting('proxy.server', 'profile', { valueKind: 'string', number: null, text: 'x', textCut: true }) }], { profileSid: SID }), { ok: false, error: 'value-cut' });
  assert.deepEqual(A.buildTarget('remove-lockin-policy', [{ checkId: 'settings.lockin', row: setting('lockin.task-manager', 'profile') }], {}), { ok: false, error: 'bad-request' });   // no chosen account given
  // More than MULTI_MAX rows is not one finding.
  const many = Array.from({ length: A.MULTI_MAX + 1 }, (_, i) => ({ checkId: 'quick.online', row: Object.assign({}, ROW.network, { interfaceAlias: 'Adapter ' + i }) }));
  assert.deepEqual(A.buildTarget('disconnect-network', many, {}), { ok: false, error: 'action-not-offered' });
  // The expired-quarantine target is never built from scan rows.
  assert.deepEqual(A.buildTarget('delete-expired-quarantine', [{ checkId: 'remote.files', row: ROW.file }], {}), { ok: false, error: 'action-not-offered' });
});

test('rule process-must-match: a process target carries pid, path and start time, and all three are re-checked', () => {
  assert.deepEqual(A.ACTIONS['stop-process'].target, { pid: 'number', name: 'string', path: 'path', startUtc: 'iso' });
  assert.ok(A.ACTIONS['stop-process'].recheck.includes('process-same'));
  assert.match(A.RECHECK_FACTS['process-same'].says, /number.*path.*start time/);
  // Windows gave no path, or no start time: the right process cannot be proved, so nothing is stopped.
  assert.deepEqual(build('stop-process', { path: null }), { ok: false, error: 'cannot-match-process' });
  assert.deepEqual(build('stop-process', { dates: [] }), { ok: false, error: 'cannot-match-process' });
  assert.deepEqual(build('stop-service', { exePath: null }), { ok: false, error: 'cannot-match-process' });
  const t = targetOf('stop-process');
  for (const k of ['pid', 'path', 'startUtc']) {
    const cut = clone(t);
    delete cut[k];
    assert.match(A.validateTarget('stop-process', cut).join('\n'), new RegExp('target\\.' + k + ': is missing'));
  }
  assert.match(A.validateTarget('stop-process', Object.assign(clone(t), { startUtc: '10 December' })).join('\n'), /startUtc/);
  // A service is asked to stop; its process is never ended by force.
  assert.match(A.ACTIONS['stop-service'].does, /Never ends the process by force/);
});

test('rule protected-targets: the Windows folder, this app and the shop\'s own agent are never a target', () => {
  assert.equal(A.protectedReason(TOOL, PROTECT), '');
  for (const p of ['C:\\Windows\\System32\\svchost.exe', 'c:\\WINDOWS\\explorer.exe', 'D:\\Windows\\System32\\x.dll', 'C:\\Windows']) assert.equal(A.protectedReason(p, PROTECT), 'windows-folder', p);
  assert.equal(A.protectedReason('C:\\WinNT\\x.exe', { windowsDir: 'C:\\WinNT' }), 'windows-folder');
  assert.equal(A.protectedReason('C:\\Windows.old\\x.exe', PROTECT), '');                       // not the Windows folder
  assert.equal(A.protectedReason('E:\\TM Toolset\\TM Toolset.exe', PROTECT), 'this-app');
  assert.equal(A.protectedReason('e:\\tm toolset\\data\\scam\\x', PROTECT), 'this-app');
  assert.equal(A.protectedReason('E:\\TM Toolset 2\\x.exe', PROTECT), '');                       // a different folder
  assert.equal(A.protectedReason('C:\\Program Files\\RepairTech\\Syncro\\Syncro.Service.exe', PROTECT), 'ours');
  for (const p of ['', null, 'Supremo.exe', '\\\\server\\share\\x.exe', '\\\\?\\C:\\x.exe', 'C:\\Users\\..\\Windows\\x.exe', 'C:\\Temp\\x.exe:stream', 'C:\\Temp\\*.exe', 'C:\\Temp\\x.exe.', 'C:/Temp/x.exe',
    'C:\\Temp/../Windows/x.exe', 'C:\\Temp\\\\x.exe', 'C:\\Temp\\', 'C:\\Temp \\x.exe', 'C:\\']) {
    assert.equal(A.protectedReason(p, PROTECT), 'bad-path', String(p));
    assert.equal(A.isLocalPath(p), false, String(p));
  }
  // Each action that names a program refuses a protected one, from rows and from a finished target alike.
  assert.deepEqual(build('stop-process', { path: 'C:\\Windows\\System32\\svchost.exe' }), { ok: false, error: 'protected-target' });
  assert.deepEqual(build('stop-process', { isOsBinary: true }), { ok: false, error: 'protected-target' });
  assert.deepEqual(build('quarantine-file', { isOsBinary: true }), { ok: false, error: 'protected-target' });
  assert.deepEqual(build('quarantine-file', { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts' }), { ok: false, error: 'protected-target' });
  assert.deepEqual(build('quarantine-file', { path: 'E:\\TM Toolset\\resources\\app.asar' }), { ok: false, error: 'protected-target' });
  assert.deepEqual(build('stop-service', { exePath: 'C:\\Program Files\\RepairTech\\Syncro\\Syncro.Service.exe' }), { ok: false, error: 'protected-target' });
  assert.deepEqual(build('disable-service', { exePath: 'C:\\Windows\\System32\\wuaueng.dll' }), { ok: false, error: 'protected-target' });
  assert.match(A.validateTarget('quarantine-file', Object.assign(targetOf('quarantine-file'), { path: 'C:\\Windows\\notepad.exe' }), PROTECT).join('\n'), /^protected: target\.path \(windows-folder\)/);
  // Process numbers 0 and 4 are Windows itself.
  assert.match(A.validateTarget('stop-process', Object.assign(targetOf('stop-process'), { pid: 4 }), PROTECT).join('\n'), /^protected:/);
  // Anything the owner label says is ours refuses every action, whatever the rows say.
  for (const id of Object.keys(CASES)) assert.deepEqual(build(id, null, { owner: 'ours' }), { ok: false, error: 'ours' }, id);
  // Every action that touches a program file checks the rule at fix time too.
  for (const id of Object.keys(A.PROTECTED_FIELDS)) assert.ok(A.ACTIONS[id].recheck.includes('target-not-protected'), id);
});

test('rule uninstaller-only-when-trusted: Windows Installer, or a signed uninstaller of a certain program; otherwise dismantle', () => {
  const file = Object.assign(clone(ROW.file), { path: 'C:\\Program Files\\Helper\\unins000.exe' });
  const own = Object.assign(clone(ROW.uninstall), { keyName: 'RemoteHelper_is1', uninstallString: '"C:\\Program Files\\Helper\\unins000.exe" /SILENT' });
  const m = (f) => A.chooseRemovalMethod(f).method;
  assert.equal(m({ row: ROW.uninstall, identity: 'weak', owner: 'unknown', uninstallerFile: null }), 'msi');
  assert.equal(m({ row: Object.assign(clone(ROW.uninstall), { uninstallString: 'C:\\Windows\\System32\\msiexec.exe /I ' + GUID.toLowerCase() }), identity: null }), 'msi');
  // A product-code key whose command is NOT Windows Installer for that code is not an MSI.
  assert.equal(m({ row: Object.assign(clone(ROW.uninstall), { uninstallString: '"C:\\Temp\\bad.exe" /X' + GUID }), identity: 'weak' }), 'dismantle');
  assert.equal(m({ row: Object.assign(clone(ROW.uninstall), { uninstallString: 'MsiExec.exe /X{99999999-1111-4222-8333-444455556666}' }), identity: 'weak' }), 'dismantle');
  assert.equal(m({ row: own, identity: 'certain', owner: 'unknown', uninstallerFile: file }), 'own-uninstaller');
  for (const identity of ['strong', 'likely', 'weak', null, undefined]) assert.equal(m({ row: own, identity, uninstallerFile: file }), 'dismantle', String(identity));
  for (const sigStatus of ['NotSigned', 'HashMismatch', 'NotTrusted', 'NotChecked', 'CheckFailed']) assert.equal(m({ row: own, identity: 'certain', uninstallerFile: Object.assign(clone(file), { sigStatus }) }), 'dismantle', sigStatus);
  assert.equal(m({ row: own, identity: 'certain', uninstallerFile: null }), 'dismantle');
  assert.equal(m({ row: own, identity: 'certain', uninstallerFile: Object.assign(clone(file), { exists: false }) }), 'dismantle');
  assert.equal(m({ row: own, identity: 'certain', uninstallerFile: Object.assign(clone(file), { signerSubject: null }) }), 'dismantle');
  assert.equal(m({ row: Object.assign(clone(own), { uninstallString: null }), identity: 'certain', uninstallerFile: file }), 'dismantle');
  assert.equal(m({ row: ROW.uninstall, identity: 'certain', owner: 'ours', uninstallerFile: file }), 'none');
  assert.equal(m(null), 'dismantle');
  // The action itself: MSI by product code, or the signed uninstaller with the signer the scan saw.
  assert.deepEqual(targetOf('remove-program'), { hive: 'HKLM64', keyName: GUID, displayName: 'Remote Helper', method: 'msi', productCode: GUID, uninstallString: null, uninstallerPath: null, signerSubject: null });
  const r = A.buildTarget('remove-program', [{ checkId: 'newprog.uninstall', row: own }], { identity: 'certain', owner: 'unknown', uninstallerFile: file, protect: PROTECT });
  assert.deepEqual(r, { ok: true, target: { hive: 'HKLM64', keyName: 'RemoteHelper_is1', displayName: 'Remote Helper', method: 'own-uninstaller', productCode: null, uninstallString: own.uninstallString, uninstallerPath: file.path, signerSubject: FACTS.signerSubject } });
  assert.deepEqual(A.buildTarget('remove-program', [{ checkId: 'newprog.uninstall', row: own }], { identity: 'likely', uninstallerFile: file }), { ok: false, error: 'uninstaller-not-trusted' });
  // A target cannot mix the two routes, and 'dismantle' is not a method of this action.
  const t = targetOf('remove-program');
  assert.notDeepEqual(A.validateTarget('remove-program', Object.assign(clone(t), { uninstallString: 'x.exe' })), []);
  assert.notDeepEqual(A.validateTarget('remove-program', Object.assign(clone(t), { method: 'dismantle' })), []);
  assert.notDeepEqual(A.validateTarget('remove-program', Object.assign(clone(t), { productCode: '{99999999-1111-4222-8333-444455556666}' })), []);
  assert.ok(A.ACTIONS['remove-program'].recheck.includes('removal-route-trusted'));
  assert.equal(A.RECHECK_FACTS['removal-route-trusted'].onFail, 'refused');
  assert.match(A.ACTIONS['remove-program'].does, /never adds a restart switch/);
});

test('rule move-or-export-never-delete: files are moved, settings are recorded, the rest is disabled', () => {
  for (const id of ['quarantine-file', 'remove-startup-shortcut']) assert.equal(A.ACTIONS[id].kind, 'quarantine', id);
  // Everything that removes a value records enough state to write it back.
  for (const id of A.ACTION_IDS.filter((x) => A.ACTIONS[x].kind === 'put-back')) assert.ok(A.ACTIONS[id].putBack && A.ACTIONS[id].state.length, id);
  assert.deepEqual(A.ACTIONS['remove-startup-entry'].state, ['present', 'valueKind', 'text']);
  assert.match(A.ACTIONS['remove-hosts-line'].does, /copies the hosts file to the evidence folder first/);
  for (const id of ['disable-scheduled-task', 'disable-service', 'disable-firewall-rule', 'disable-account']) assert.match(A.ACTIONS[id].does, /Never deletes/, id);
  // A start-up entry is only removed once the program it starts has gone.
  for (const id of ['remove-startup-entry', 'remove-startup-shortcut']) assert.ok(A.ACTIONS[id].recheck.includes('program-gone'), id);
  assert.deepEqual(build('remove-startup-entry', { exeExists: true }), { ok: false, error: 'program-not-gone' });
  assert.deepEqual(build('remove-startup-entry', { exeExists: null }), { ok: false, error: 'program-not-gone' });
  assert.deepEqual(build('remove-startup-shortcut', { exeExists: true }), { ok: false, error: 'program-not-gone' });
  // Each start-up action only takes its own kind of entry.
  assert.deepEqual(A.buildTarget('remove-startup-entry', [{ checkId: 'remote.autoruns', row: ROW.task }], {}), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(A.buildTarget('disable-scheduled-task', [{ checkId: 'remote.autoruns', row: ROW.runKey }], {}), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(A.buildTarget('remove-startup-shortcut', [{ checkId: 'remote.autoruns', row: ROW.runKey }], {}), { ok: false, error: 'action-not-offered' });
  // Already off: nothing to do, said as such.
  assert.deepEqual(build('disable-scheduled-task', { enabled: false }), { ok: false, error: 'already-so' });
  assert.deepEqual(build('disable-service', { startMode: 'disabled' }), { ok: false, error: 'already-so' });
  assert.deepEqual(build('disable-firewall-rule', { active: false }), { ok: false, error: 'already-so' });
  // A file that is gone, or only a OneDrive placeholder, is not quarantined; nor one the scan could not pin down.
  assert.deepEqual(build('quarantine-file', { exists: false, sizeBytes: null, dates: [] }), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(build('quarantine-file', { cloudOnly: true }), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(build('quarantine-file', { dates: [] }), { ok: false, error: 'cannot-match-file' });
  // The one deletion: a quarantined file past its date.
  assert.equal(A.ACTION_IDS.filter((id) => /^delete/.test(id)).join(), 'delete-expired-quarantine');
  assert.deepEqual(A.ACTIONS['delete-expired-quarantine'].recheck, ['quarantine-past-date']);
});

test('rule accounts-disable-only: never the chosen account, never the account the app runs as, never deleted', () => {
  assert.deepEqual(build('disable-account', { isChosen: true }), { ok: false, error: 'chosen-account' });
  assert.deepEqual(build('disable-account', { isRunningAs: true }), { ok: false, error: 'running-account' });
  assert.deepEqual(build('disable-account', { enabled: false }), { ok: false, error: 'already-so' });
  assert.deepEqual(build('disable-account', { accountExists: false, name: null, enabled: null, source: null, passwordRequired: null, hasProfile: true, profilePath: 'C:\\Users\\Support' }), { ok: false, error: 'action-not-offered' });
  assert.deepEqual(A.ACTIONS['disable-account'].recheck, ['account-same', 'account-not-needed']);
  assert.match(A.RECHECK_FACTS['account-not-needed'].says, /another enabled administrator account remains/);
  assert.equal(A.ACTION_ERRORS['last-administrator'].status, 'refused');
  assert.match(A.ACTIONS['disable-account'].does, /Never deletes it, never changes its password/);
  assert.ok(!A.ACTION_IDS.some((id) => /account/.test(id) && id !== 'disable-account'));
  assert.match(A.validateTarget('disable-account', { sid: 'Support', name: 'Support' }).join('\n'), /target\.sid/);
});

test('hosts, exclusions and port proxies: the target is the exact thing the scan saw', () => {
  assert.deepEqual(targetOf('remove-hosts-line'), { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts', lineNumber: 23, raw: '203.0.113.9 www.bank.example' });
  assert.deepEqual(build('remove-hosts-line', { defaultPath: false, path: 'C:\\Users\\Public\\hosts' }), { ok: false, error: 'not-default-hosts' });
  assert.match(A.validateTarget('remove-hosts-line', { path: 'C:\\Temp\\hosts', lineNumber: 1, raw: 'x' }).join('\n'), /hosts file in the Windows folder/);
  assert.match(A.validateTarget('remove-hosts-line', { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts', lineNumber: 0, raw: 'x' }).join('\n'), /lineNumber/);
  assert.deepEqual(targetOf('remove-defender-exclusion'), { kind: 'path', source: 'preference', value: PROFILE + '\\Downloads' });
  assert.deepEqual(targetOf('remove-port-proxy'), { kind: 'v4tov4', listen: '0.0.0.0/3389', connect: '203.0.113.7/443' });
  // The hosts file is in the Windows folder: the only target there, and only ever one line of it.
  assert.ok(!A.PROTECTED_FIELDS['remove-hosts-line']);
  assert.deepEqual(A.ACTIONS['remove-hosts-line'].recheck, ['hosts-default-file', 'hosts-line-same']);
});

test('start-up entries and tasks: only the keys the scan reads, and never one of Windows\' own tasks', () => {
  const t = targetOf('remove-startup-entry');
  const v = (change) => A.validateTarget('remove-startup-entry', Object.assign(clone(t), change)).join('\n');
  assert.equal(v({}), '');
  assert.equal(v({ scope: 'machine', location: 'hklm\\software\\microsoft\\windows\\currentversion\\run' }), '');       // registry paths ignore case
  assert.equal(v({ kind: 'runonce-key', location: 'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce' }), '');
  for (const location of ['HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    'HKU\\.DEFAULT\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKU\\' + SID + '\\Software\\Evil\\..\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKU\\' + SID + '_Classes\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run\\x', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce']) {
    assert.match(v({ location }), /start-up keys the scan reads/, location);
  }
  // The key must go with the kind and the scope the row claims.
  assert.match(v({ scope: 'machine' }), /start-up keys the scan reads/);
  assert.match(v({ kind: 'runonce-key' }), /start-up keys the scan reads/);
  for (const k of A.RUN_KEYS) {
    assert.ok(A.isRunKey(k.kind, k.scope, k.key.replace('<SID>', SID)), k.key);
    assert.doesNotMatch(k.key, /HKCU|HKEY_CURRENT_USER/);
  }
  assert.equal(A.isRunKey('run-key', 'profile', null), false);
  assert.equal(A.RUN_KEYS.length, 8);

  const task = targetOf('disable-scheduled-task');
  const tv = (change) => A.validateTarget('disable-scheduled-task', Object.assign(clone(task), change)).join('\n');
  assert.equal(tv({}), '');
  assert.match(tv({ taskPath: 'Helper\\Keep Alive' }), /starts with a backslash/);
  assert.match(tv({ taskPath: '\\Helper\\..\\Microsoft\\Keep Alive' }), /starts with a backslash/);
  assert.match(tv({ taskPath: '\\Helper\\\\Keep Alive' }), /starts with a backslash/);
  assert.match(tv({ taskName: 'Something else' }), /last part of the task path/);
  assert.match(tv({ taskPath: '\\Microsoft\\Windows\\UpdateOrchestrator\\Keep Alive' }), /^protected: target\.taskPath \(windows-component\)/);
  assert.deepEqual(build('disable-scheduled-task', { location: '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', name: 'ScheduledDefrag' }), { ok: false, error: 'protected-target' });
  // A hosts line or a command line may hold a tab; nothing else among the control characters gets through.
  assert.deepEqual(build('remove-hosts-line', { raw: '203.0.113.9\twww.bank.example' }).ok, true);
  assert.match(A.validateTarget('remove-hosts-line', { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts', lineNumber: 3, raw: 'a\u0000b' }).join('\n'), /target\.raw/);
  assert.match(A.validateTarget('remove-hosts-line', { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts', lineNumber: 3, raw: 'a\nb' }).join('\n'), /target\.raw/);
});

test('validateTarget: exactly the fields of the action, of the right type; problems never repeat a value', () => {
  for (const id of A.ACTION_IDS) {
    const t = targetOf(id);
    assert.deepEqual(A.validateTarget(id, t, PROTECT), [], id);
    assert.match(A.validateTarget(id, Object.assign(clone(t), { extra: 'SECRET-VALUE' })).join('\n'), /unexpected field/, id);
    for (const k of Object.keys(t)) {
      const cut = clone(t);
      delete cut[k];
      assert.match(A.validateTarget(id, cut).join('\n'), new RegExp('target\\.' + k + ': is missing'), id + '.' + k);
      const wrong = A.validateTarget(id, Object.assign(clone(t), { [k]: { evil: 'SECRET-VALUE' } })).join('\n');
      assert.ok(wrong.length > 0, id + '.' + k + ' wrong type');
      assert.doesNotMatch(wrong, /SECRET-VALUE/, id + '.' + k);
    }
  }
  assert.deepEqual(A.validateTarget('made-up', {}), ['action: is not in the table']);
  assert.deepEqual(A.validateTarget('stop-process', null), ['target: must be an object']);
  assert.deepEqual(A.validateTarget('stop-process', []), ['target: must be an object']);
  // Settings targets: known fixable settings only, once each, of the carrying action, with the account when one is needed.
  const t = targetOf('remove-lockin-policy');
  const v = (change) => A.validateTarget('remove-lockin-policy', Object.assign(clone(t), change)).join('\n');
  assert.match(v({ values: [] }), /values/);
  assert.match(v({ values: [t.values[0], t.values[0]] }), /twice/);
  assert.match(v({ values: [Object.assign({}, t.values[0], { settingId: 'autologon.password', scope: 'machine' })] }), /no fix/);
  assert.match(v({ values: [Object.assign({}, t.values[0], { settingId: 'uac.enable-lua', scope: 'machine' })] }), /no fix/);
  assert.match(v({ values: [Object.assign({}, t.values[0], { settingId: 'proxy.enable' })] }), /another action/);
  assert.match(v({ values: [Object.assign({}, t.values[0], { scope: 'everywhere' })] }), /not read/);
  assert.match(v({ values: [Object.assign({}, t.values[0], { present: false })] }), /not there to fix/);
  assert.match(v({ values: [Object.assign({}, t.values[0], { key: 'HKLM\\SOFTWARE\\Evil' })] }), /wrong fields/);   // no registry path can ride along
  assert.match(v({ profileSid: null }), /profileSid/);
  assert.match(A.validateTarget('switch-off-remote-desktop', Object.assign(targetOf('switch-off-remote-desktop'), { profileSid: SID })).join('\n'), /profileSid/);
  assert.match(A.validateTarget('disconnect-network', { interfaceAliases: ['Wi-Fi', 'Wi-Fi'] }).join('\n'), /interfaceAliases/);
  assert.match(A.validateTarget('delete-expired-quarantine', { quarantineIds: ['..\\x'] }).join('\n'), /quarantineIds/);
});

test('actionText: the button and the sentence for one finding, as plain text', () => {
  assert.deepEqual(A.actionText('stop-process', targetOf('stop-process')), {
    label: 'Stop Supremo.exe now',
    confirm: 'Stop Supremo.exe now? It closes on this PC straight away and anyone connected through it is cut off. Nothing is removed, so it can start again until it is removed or stopped from starting.',
    kindSays: 'This cannot be put back.',
  });
  assert.match(A.actionText('remove-program', targetOf('remove-program')).confirm, /^Remove Remote Helper from this PC\? This cannot be undone/);
  assert.equal(A.actionText('remove-lockin-policy', targetOf('remove-lockin-policy')).confirm, 'Switch Task Manager, Registry Editor back on? The setting that turned it off is removed. It can be put back from this job.');
  assert.match(A.actionText('remove-hosts-line', targetOf('remove-hosts-line')).confirm, /www\.bank\.example will go to its real address again/);
  assert.equal(A.actionText('quarantine-file', targetOf('quarantine-file')).kindSays, A.ACTION_KINDS.quarantine.says);
  // A name from the PC is text, never a template: "$&" and "{thing}" stay as typed.
  assert.equal(A.actionText('stop-process', Object.assign(targetOf('stop-process'), { name: '$& {thing} <b>' })).label, 'Stop $& {thing} <b> now');
  for (const id of A.ACTION_IDS) {
    const text = A.actionText(id, targetOf(id));
    assert.doesNotMatch(text.label + text.confirm, /\{thing\}/, id);
  }
  assert.equal(A.actionText('made-up', {}), null);
  assert.equal(A.actionText('stop-process', null), null);
});

test('actionsForCheck: which actions can be built from a check\'s rows', () => {
  assert.deepEqual(A.actionsForCheck('quick.processes'), ['stop-process']);
  assert.deepEqual(A.actionsForCheck('remote.autoruns'), ['remove-startup-entry', 'remove-startup-shortcut', 'disable-scheduled-task']);
  assert.deepEqual(A.actionsForCheck('remote.files'), ['quarantine-file']);
  assert.deepEqual(A.actionsForCheck('accounts.signins'), []);
  // Reported only in this stage: nothing changes these.
  for (const c of ['settings.defender', 'settings.uac', 'settings.smartscreen', 'settings.winlogon', 'settings.blockedtools', 'settings.firewall', 'accounts.autologon', 'accounts.dns', 'accounts.extensions', 'accounts.groups']) assert.deepEqual(A.actionsForCheck(c), [], c);
});

// ---------------------------------------------------------------------------
// 3. Main -> PowerShell, and back
// ---------------------------------------------------------------------------

const psRequest = (actionId, mode, over) => Object.assign({
  schema: A.ACTIONS_SCHEMA_VERSION, mode: mode || 'recheck', requestId: '0123456789abcdef', jobId: JOB, seq: 1, actionId, target: targetOf(actionId),
  expect: mode && mode !== 'recheck' ? stateOf(actionId) : null, restore: mode === 'put-back' ? stateOf(actionId) : null, protect: clone(PROTECT),
}, over);

test('rule powershell-table-only: one validated request; nothing outside the table gets through', () => {
  for (const id of A.ACTION_IDS) {
    assert.deepEqual(A.validatePsRequest(psRequest(id)), [], id + ' recheck');
    assert.deepEqual(A.validatePsRequest(psRequest(id, 'apply')), [], id + ' apply');
    const putBack = A.validatePsRequest(psRequest(id, 'put-back'));
    if (A.ACTIONS[id].putBack === null) assert.match(putBack.join('\n'), /cannot be put back/, id);
    else assert.deepEqual(putBack, [], id + ' put-back');
  }
  const bad = (over) => A.validatePsRequest(psRequest('stop-process', 'recheck', over)).join('\n');
  assert.match(bad({ actionId: 'format-drive' }), /not in the table/);
  assert.match(bad({ mode: 'force' }), /mode/);
  assert.match(bad({ command: 'cmd /c del' }), /unexpected field/);
  assert.match(bad({ requestId: 'x' }), /requestId/);
  assert.match(bad({ seq: 0 }), /seq/);
  assert.match(bad({ schema: 2 }), /schema/);
  assert.match(bad({ expect: { running: true } }), /expect: must be null in mode recheck/);
  assert.match(bad({ protect: {} }), /protect/);
  assert.match(bad({ protect: Object.assign(clone(PROTECT), { pids: [] }) }), /protect/);
  assert.match(bad({ protect: Object.assign(clone(PROTECT), { appRoots: ['relative\\path'] }) }), /protect/);
  assert.match(bad({ target: Object.assign(targetOf('stop-process'), { path: 'C:\\Windows\\System32\\lsass.exe' }) }), /protected/);
  assert.match(bad({ target: Object.assign(targetOf('stop-process'), { path: 'E:\\TM Toolset\\TM Toolset.exe' }) }), /protected: target\.path \(this-app\)/);
  const missing = psRequest('stop-process');
  delete missing.protect;
  assert.match(A.validatePsRequest(missing).join('\n'), /protect: is missing/);
  // apply and put-back must say what they expect to find; put-back also what to write back.
  assert.match(A.validatePsRequest(psRequest('disable-account', 'apply', { expect: null })).join('\n'), /expect/);
  assert.match(A.validatePsRequest(psRequest('disable-account', 'put-back', { restore: null })).join('\n'), /restore/);
  assert.match(A.validatePsRequest(psRequest('disable-account', 'apply', { expect: { enabled: true, password: 'x' } })).join('\n'), /expect/);
  assert.match(A.validatePsRequest(psRequest('disable-account', 'apply', { restore: { enabled: true } })).join('\n'), /restore: must be null/);
  for (const v of [null, 'x', [], 7]) assert.notDeepEqual(A.validatePsRequest(v), []);
  // The app at the top of the stick: the whole drive is its own.
  assert.deepEqual(A.validatePsRequest(psRequest('stop-process', 'recheck', { protect: { appRoots: ['E:\\'], pids: [4321], paths: [] } })), []);
  assert.equal(A.protectedReason('E:\\anything\\x.exe', { appRoots: ['E:\\'] }), 'this-app');
  // One environment variable holds 32,767 characters: a request that would not fit is refused, not cut.
  const long = Object.assign(targetOf('remove-startup-entry'), { command: '"' + TOOL + '" ' + 'x'.repeat(A.ACTION_ENV_MAX_CHARS) });
  assert.match(A.validatePsRequest(psRequest('remove-startup-entry', 'recheck', { target: long })).join('\n'), /too large to hand to PowerShell/);
  assert.throws(() => A.actionEnv(psRequest('remove-startup-entry', 'recheck', { target: long })), /not valid/);
  assert.equal(A.ACTION_ERRORS['too-large'].status, 'refused');
  assert.ok(A.ACTION_ENV_MAX_CHARS < 32767);
});

test('actionEnv: one ASCII JSON value in TM_SCAM_ACTION, and only for a sound request', () => {
  const t = Object.assign(targetOf('disable-account'), { name: 'Zo\u00eb \u2014 Support' });
  const env = A.actionEnv(psRequest('disable-account', 'recheck', { target: t }));
  assert.deepEqual(Object.keys(env), ['TM_SCAM_ACTION']);
  assert.equal(A.ACTION_ENV, 'TM_SCAM_ACTION');
  assert.match(env.TM_SCAM_ACTION, /^[\u0020-\u007e]+$/);
  assert.match(env.TM_SCAM_ACTION, /Zo\\u00eb \\u2014 Support/);
  assert.deepEqual(JSON.parse(env.TM_SCAM_ACTION).target, t);
  assert.throws(() => A.actionEnv(psRequest('stop-process', 'recheck', { actionId: 'format-drive' })), /not valid/);
  assert.throws(() => A.actionEnv(null), /not valid/);
  // The message names the problem, never the target's values.
  try {
    A.actionEnv(psRequest('stop-process', 'recheck', { target: Object.assign(targetOf('stop-process'), { path: 'C:\\Windows\\SECRET-NAME.exe' }) }));
    assert.fail('should have thrown');
  } catch (e) {
    assert.doesNotMatch(e.message, /SECRET-NAME/);
  }
});

const result = (actionId, mode, status, over) => Object.assign({
  schema: A.ACTIONS_SCHEMA_VERSION, requestId: '0123456789abcdef', actionId, mode, status, error: null, differs: [],
  before: status === 'ready' || status === 'done' ? stateOf(actionId) : null, after: status === 'done' ? stateOf(actionId) : null, ms: 40, notes: [],
}, over);

test('result: five outcomes and "ready"; the error code goes with the status', () => {
  assert.deepEqual(A.RESULT_STATUSES, ['done', 'nothing-to-do', 'changed-since-scan', 'refused', 'failed']);
  assert.equal(A.RECHECK_READY, 'ready');
  for (const [code, e] of Object.entries(A.ACTION_ERRORS)) {
    assert.ok(A.RESULT_STATUSES.includes(e.status) && e.status !== 'done', code);
    assert.match(e.says, /[.]$/, code);
    assert.doesNotMatch(e.says, /[^\u0020-\u007e]/, code);
    assert.doesNotMatch(code, /:/, code);
  }
  // Every status but done has at least one code.
  for (const st of A.RESULT_STATUSES.filter((x) => x !== 'done')) assert.ok(Object.values(A.ACTION_ERRORS).some((e) => e.status === st), st);
  // Every refusal buildTarget can give is a known code.
  for (const code of ['not-in-table', 'ours', 'action-not-offered', 'row-not-found', 'row-ambiguous', 'bad-request', 'protected-target', 'uninstaller-not-trusted', 'cannot-match-process', 'cannot-match-file',
    'value-cut', 'program-not-gone', 'not-default-hosts', 'chosen-account', 'running-account', 'already-so', 'not-expired']) assert.ok(A.ACTION_ERRORS[code], code);

  assert.deepEqual(A.validateResult(result('disable-account', 'recheck', 'ready')), []);
  assert.deepEqual(A.validateResult(result('disable-account', 'apply', 'done', { after: { enabled: false } })), []);
  assert.deepEqual(A.validateResult(result('disable-account', 'apply', 'changed-since-scan', { error: 'changed', differs: ['account-same'] })), []);
  assert.deepEqual(A.validateResult(result('disable-account', 'apply', 'refused', { error: 'last-administrator', differs: ['account-not-needed'] })), []);
  assert.deepEqual(A.validateResult(result('disable-account', 'apply', 'nothing-to-do', { error: 'already-so', before: { enabled: false } })), []);
  assert.deepEqual(A.validateResult(result('disable-account', 'apply', 'failed', { error: 'access-denied: Windows said no', after: { enabled: true } })), []);

  const bad = (status, over, mode) => A.validateResult(result('disable-account', mode || 'apply', status, over)).join('\n');
  assert.match(bad('ready'), /ready is only for a recheck/);
  assert.match(bad('done', null, 'recheck'), /a recheck changes nothing/);
  assert.match(bad('ready', { after: { enabled: false } }, 'recheck'), /no state after/);
  assert.match(bad('done', { error: 'changed' }), /must be null/);
  assert.match(bad('done', { after: null }), /after: is needed/);
  assert.match(bad('done', { before: null }), /before: is needed/);
  assert.match(bad('failed'), /must say why/);
  assert.match(bad('failed', { error: 'it broke' }), /known code/);
  assert.match(bad('failed', { error: 'changed' }), /does not go with status failed/);
  assert.match(bad('refused', { error: 'access-denied' }), /does not go with status refused/);
  assert.match(bad('changed-since-scan', { error: 'changed' }), /must name what changed/);
  assert.match(bad('changed-since-scan', { error: 'changed', differs: ['file-same'] }), /does not check/);
  assert.match(bad('changed-since-scan', { error: 'changed', differs: ['the password is hunter2'] }), /known facts/);
  assert.match(bad('refused', { error: 'ours', after: { enabled: false } }), /nothing was changed/);
  assert.match(bad('fixed'), /known status/);
  assert.match(bad('done', { after: { enabled: false, name: 'Support' } }), /does not record/);
  assert.match(bad('done', { extra: 1 }), /unexpected field/);
  assert.match(bad('done', { ms: -1 }), /ms/);
  assert.match(bad('done', { notes: ['x'.repeat(301)] }), /notes/);
  for (const v of [null, 'done', [], 1]) assert.notDeepEqual(A.validateResult(v), []);
});

test('rule bad-result-is-not-done: only a sound result for THIS request passes; anything else is failed', () => {
  const req = psRequest('disable-account', 'apply');
  const good = result('disable-account', 'apply', 'done', { after: { enabled: false } });
  assert.deepEqual(A.settleResult(req, good), good);
  // PowerShell 5.1 prints an empty list as null and a one-item list as a bare value.
  const flat = result('disable-account', 'apply', 'changed-since-scan', { error: 'changed', differs: 'account-same', notes: null });
  assert.deepEqual(A.settleResult(req, flat).differs, ['account-same']);
  assert.deepEqual(A.settleResult(req, flat).notes, []);
  const cases = [null, undefined, '', 'done', [], [good], {}, { status: 'done' }, Object.assign({}, good, { requestId: 'fedcba9876543210' }), Object.assign({}, good, { actionId: 'stop-process' }),
    Object.assign({}, good, { mode: 'recheck' }), Object.assign({}, good, { after: null }), Object.assign({}, good, { status: 'Done' })];
  for (const raw of cases) {
    const r = A.settleResult(req, raw);
    assert.equal(r.status, 'failed', JSON.stringify(raw));
    assert.match(r.error, /^malformed-result: /);
    assert.equal(r.after, null);
    assert.deepEqual(A.validateResult(r), []);
  }
  assert.equal(A.settleResult(null, good).status, 'failed');
  assert.equal(A.settleResult(undefined, undefined).status, 'failed');
  // failedResult: a sound failed or refused result; a code that is neither becomes a plain error.
  assert.deepEqual(A.validateResult(A.failedResult(req, 'script-timeout')), []);
  assert.equal(A.failedResult(req, 'script-timeout: stopped after 60 seconds').status, 'failed');
  assert.equal(A.failedResult(req, 'journal-not-written').status, 'refused');
  assert.deepEqual([A.failedResult(req, 'already-so').status, A.failedResult(req, 'already-so').error], ['failed', 'error']);
  assert.deepEqual([A.failedResult(req, 'made-up').status, A.failedResult(req, 'made-up').error], ['failed', 'error']);
  assert.equal(A.failedResult(null, 'error').status, 'failed');
});

// ---------------------------------------------------------------------------
// 4. The journal
// ---------------------------------------------------------------------------

const ACCOUNT = { sid: OTHER_SID, name: 'Support' };
const entry = (seq, phase, over) => Object.assign({
  v: 1, jobId: JOB, seq, atUtc: NOW, phase, intentSeq: null, actionId: 'disable-account', findingId: 'account:' + OTHER_SID, target: clone(ACCOUNT),
  before: { enabled: true }, after: null, result: null, reverses: null, reason: null,
}, over);
const DONE = { status: 'done', error: null, differs: [] };
const journal = () => [
  entry(1, 'intent'),
  entry(2, 'result', { intentSeq: 1, after: { enabled: false }, result: clone(DONE) }),
  entry(3, 'decision', { actionId: 'leave', findingId: 'tool:teamviewer', target: null, before: null, reason: 'The customer uses it for work' }),
  entry(4, 'intent', { actionId: 'put-back', reverses: 2, before: { enabled: false }, reason: 'It was the customer\'s son\'s account' }),
  entry(5, 'result', { actionId: 'put-back', reverses: 2, intentSeq: 4, before: { enabled: false }, after: { enabled: true }, result: clone(DONE) }),
  entry(6, 'intent', { actionId: 'stop-process', findingId: 'tool:supremo', target: targetOf('stop-process'), before: { running: true } }),
  entry(7, 'result', { actionId: 'stop-process', findingId: 'tool:supremo', target: targetOf('stop-process'), before: { running: true }, intentSeq: 6, result: { status: 'changed-since-scan', error: 'changed', differs: ['process-same'] } }),
];

test('journal entry: job id, seq, time, action, finding, target, state before and after, result, and what a put-back reverses', () => {
  assert.deepEqual(A.JOURNAL_KEYS, ['v', 'jobId', 'seq', 'atUtc', 'phase', 'intentSeq', 'actionId', 'findingId', 'target', 'before', 'after', 'result', 'reverses', 'reason']);
  assert.equal(A.JOURNAL_FILE, 'journal.jsonl');
  const j = journal();
  assert.deepEqual(A.validateJournal(j), []);
  for (const e of j) assert.deepEqual(A.validateJournalEntry(e, e.actionId === 'put-back' ? 'disable-account' : undefined), [], 'seq ' + e.seq);
  const bad = (seq, over, stateAction) => A.validateJournalEntry(Object.assign(clone(j[seq - 1]), over), stateAction).join('\n');
  assert.match(bad(1, { extra: 1 }), /unexpected field/);
  assert.match(bad(1, { jobId: 'x' }), /jobId/);
  assert.match(bad(1, { seq: 0 }), /seq/);
  assert.match(bad(1, { atUtc: '20/12/2026' }), /atUtc/);
  assert.match(bad(1, { phase: 'done' }), /phase/);
  assert.match(bad(1, { actionId: 'format-drive' }), /not in the table/);
  assert.match(bad(1, { target: { sid: OTHER_SID } }), /not a sound target/);
  assert.match(bad(1, { target: { sid: OTHER_SID, name: 'Support', path: 'C:\\x' } }), /not a sound target/);
  assert.match(bad(1, { reverses: 1 }), /reverses/);
  // An intent is written BEFORE the change: it has the state found and nothing after.
  assert.match(bad(1, { before: null }), /records the state found/);
  assert.match(bad(1, { after: { enabled: false } }), /no result and no state after/);
  assert.match(bad(1, { result: clone(DONE) }), /no result and no state after/);
  assert.match(bad(1, { intentSeq: 1 }), /intentSeq/);
  // A result names its intent and says how it went.
  assert.match(bad(2, { intentSeq: null }), /intentSeq/);
  assert.match(bad(2, { intentSeq: 2 }), /earlier intent/);
  assert.match(bad(2, { result: null }), /status, error, differs/);
  assert.match(bad(2, { result: { status: 'done', error: null, differs: [], pid: 1 } }), /status, error, differs/);
  assert.match(bad(2, { result: { status: 'done', error: 'changed', differs: [] } }), /does not go with the status/);
  assert.match(bad(2, { result: { status: 'failed', error: 'changed', differs: [] } }), /does not go with the status/);
  assert.match(bad(2, { result: { status: 'ready', error: null, differs: [] } }), /known status/);
  assert.match(bad(2, { after: null }), /records the state it left/);
  // A decision changes nothing, and leaving needs its reason.
  assert.match(bad(3, { reason: null }), /needs a reason/);
  assert.match(bad(3, { target: clone(ACCOUNT) }), /must be null for a decision/);
  assert.match(bad(3, { actionId: 'disable-account' }), /leave or undo-leave/);
  // A put-back says what it reverses.
  assert.match(bad(4, { reverses: null }, 'disable-account'), /reverses/);
});

test('rule no-secrets-in-journal: nothing that looks like a secret, and only the action\'s own state fields', () => {
  const j = journal();
  const bad = (over) => A.validateJournalEntry(Object.assign(clone(j[1]), over)).join('\n');
  for (const name of ['password', 'Password', 'defaultPassword', 'apiToken', 'api_key', 'apiKey', 'secret', 'syncroSubdomain', 'recoveryKey', 'recovery_password', 'productKey', 'wifiKey', 'credential', 'cookie', 'passphrase']) {
    assert.match(bad({ before: { enabled: true, [name]: 'x' } }), /does not record|looks like a secret/, name);
    assert.match(A.validateJournalEntry(Object.assign(clone(j[1]), { [name]: 'x' })).join('\n'), /looks like a secret/, name);
  }
  assert.match(bad({ after: { enabled: false, name: 'Support' } }), /does not record/);
  assert.match(bad({ before: { enabled: 'x'.repeat(A.STATE_MAX_CHARS) } }), /larger than the contract allows/);
  // A settings state can only name fixable, non-secret settings, even nested.
  const t = targetOf('remove-lockin-policy');
  const e = entry(1, 'intent', { actionId: 'remove-lockin-policy', findingId: 'check:settings.lockin', target: t, before: { values: t.values } });
  assert.deepEqual(A.validateJournalEntry(e), []);
  assert.match(A.validateJournalEntry(Object.assign(clone(e), { before: { values: [{ settingId: 'autologon.password', scope: 'machine', present: true, valueKind: 'string', number: null, text: 'hunter2' }] } })).join('\n'), /no fix/);
  assert.match(A.validateJournalEntry(Object.assign(clone(e), { before: { values: [{ settingId: 'lockin.task-manager', nested: { token: 'x' } }] } })).join('\n'), /looks like a secret/);
  // The secret setting can never be a target in the first place.
  assert.ok(S.SETTINGS['autologon.password'].secret);
  assert.equal(A.SETTING_FIXES['autologon.password'], undefined);
  // The reason is the technician's own words: bounded, and never a place for an object.
  assert.match(bad({ reason: 'x'.repeat(501) }), /reason/);
  assert.match(bad({ reason: { token: 'x' } }), /reason/);
});

test('rule journal-before-change: intent first, then its one result; no gaps; nothing out of order', () => {
  const j = journal();
  assert.deepEqual(A.validateJournal([]), []);
  assert.deepEqual(A.validateJournal(j.slice(0, 1)), []);            // an interrupted fix is a sound journal
  assert.notDeepEqual(A.validateJournal(null), []);
  assert.match(A.validateJournal(j.slice(1)).join('\n'), /seq: must be 1/);
  assert.match(A.validateJournal([j[1], j[0]]).join('\n'), /seq: must be/);
  assert.match(A.validateJournal([j[0], entry(2, 'result', { intentSeq: 1, after: { enabled: false }, result: clone(DONE), jobId: 'scam-20261220T101500Z-00000000' })]).join('\n'), /same job/);
  // A result with no intent before it.
  assert.match(A.validateJournal([entry(1, 'decision', { actionId: 'undo-leave', target: null, before: null }), entry(2, 'result', { intentSeq: 1, after: { enabled: false }, result: clone(DONE) })]).join('\n'), /no intent with that seq/);
  // Two results for one intent.
  assert.match(A.validateJournal([j[0], j[1], entry(3, 'result', { intentSeq: 1, after: { enabled: false }, result: clone(DONE) })]).join('\n'), /already has a result/);
  // A result for a different target than its intent.
  assert.match(A.validateJournal([j[0], entry(2, 'result', { intentSeq: 1, target: { sid: SID, name: 'Sam Carter' }, after: { enabled: false }, result: clone(DONE) })]).join('\n'), /does not match its intent/);
  assert.match(A.validateJournal([j[0], entry(2, 'result', { intentSeq: 1, findingId: 'account:other', after: { enabled: false }, result: clone(DONE) })]).join('\n'), /does not match its intent/);
  // Too many entries is refused outright.
  assert.match(A.validateJournal(new Array(A.JOURNAL_MAX_ENTRIES + 1).fill(j[0])).join('\n'), /more entries/);
  assert.match(A.SAFETY_RULES.find((r) => r.id === 'journal-before-change').rule, /BEFORE the change/);
});

test('journal: a put-back reverses one finished fix that can be put back, once', () => {
  const j = journal();
  const put = (reverses, over) => entry(8, 'intent', Object.assign({ actionId: 'put-back', reverses, before: { enabled: false } }, over));
  // Already put back.
  assert.match(A.validateJournal(j.concat([put(2)])).join('\n'), /already been put back/);
  // Not a finished fix: an intent, a decision, a fix that did not happen, a put-back, something later.
  for (const seq of [1, 3, 5, 7, 9]) assert.match(A.validateJournal(j.concat([put(seq, seq === 7 ? { target: targetOf('stop-process'), before: { running: true } } : {})])).join('\n'), /not a finished fix|not a sound target/, 'seq ' + seq);
  // A fix that cannot be put back.
  const stopped = j.slice(0, 5).concat([j[5], entry(7, 'result', { actionId: 'stop-process', findingId: 'tool:supremo', target: targetOf('stop-process'), before: { running: true }, after: { running: false }, intentSeq: 6, result: clone(DONE) })]);
  assert.deepEqual(A.validateJournal(stopped), []);
  assert.match(A.validateJournal(stopped.concat([put(7, { target: targetOf('stop-process'), before: { running: false } })])).join('\n'), /cannot be put back/);
  // A put-back aimed at a different target than the fix.
  assert.match(A.validateJournal(j.slice(0, 2).concat([entry(3, 'intent', { actionId: 'put-back', reverses: 2, target: { sid: SID, name: 'Sam Carter' }, before: { enabled: false } })])).join('\n'), /target of the fix it reverses/);

  assert.deepEqual(A.canPutBack(j.slice(0, 2), 2), { ok: true, entry: j[1] });
  assert.deepEqual(A.canPutBack(j, 2), { ok: false, error: 'already-put-back' });
  assert.deepEqual(A.canPutBack(j, 1), { ok: false, error: 'not-a-fix' });
  assert.deepEqual(A.canPutBack(j, 3), { ok: false, error: 'not-a-fix' });
  assert.deepEqual(A.canPutBack(j, 5), { ok: false, error: 'not-a-fix' });
  assert.deepEqual(A.canPutBack(j, 7), { ok: false, error: 'not-a-fix' });       // changed-since-scan: nothing was done
  assert.deepEqual(A.canPutBack(j, 99), { ok: false, error: 'not-a-fix' });
  assert.deepEqual(A.canPutBack(stopped, 7), { ok: false, error: 'cannot-undo' });
  // An interrupted put-back: the state is not known, so it is not offered again.
  assert.deepEqual(A.canPutBack(j.slice(0, 4), 2), { ok: false, error: 'changed-since-fix' });
  // A put-back that did not happen can be tried again.
  const failed = j.slice(0, 4).concat([entry(5, 'result', { actionId: 'put-back', reverses: 2, intentSeq: 4, before: { enabled: false }, result: { status: 'failed', error: 'access-denied', differs: [] } })]);
  assert.deepEqual(A.validateJournal(failed), []);
  assert.equal(A.canPutBack(failed, 2).ok, true);
  // A journal that is not sound answers no.
  assert.deepEqual(A.canPutBack(j.slice(1), 2), { ok: false, error: 'bad-request' });
  assert.deepEqual(A.canPutBack(null, 2), { ok: false, error: 'bad-request' });
  for (const code of ['already-put-back', 'not-a-fix', 'cannot-undo', 'changed-since-fix', 'bad-request']) assert.equal(A.ACTION_ERRORS[code].status, 'refused', code);
});

test('journal: openIntents finds interrupted fixes; journalLine writes one ASCII line', () => {
  const j = journal();
  assert.deepEqual(A.openIntents(j), []);
  assert.deepEqual(A.openIntents(j.slice(0, 6)).map((e) => e.seq), [6]);
  assert.deepEqual(A.openIntents(j.slice(0, 1)).map((e) => e.seq), [1]);
  assert.deepEqual(A.openIntents(null), []);
  const e = entry(1, 'intent', { target: { sid: OTHER_SID, name: 'Zo\u00eb' }, reason: 'Not theirs \u2014 confirmed' });
  const line = A.journalLine(e);
  assert.match(line, /^[\u0020-\u007e]+\n$/);
  assert.deepEqual(JSON.parse(line), e);
  assert.equal(line.split('\n').length, 2);
  assert.throws(() => A.journalLine(Object.assign(clone(e), { password: 'x' })), /not valid/);
  assert.throws(() => A.journalLine(null), /not valid/);
  // A reason with a line break still makes one line.
  assert.equal(A.journalLine(Object.assign(clone(e), { reason: 'line one\nline two' })).trimEnd().includes('\n'), false);
  assert.equal(A.journalLine(j[3], 'disable-account').endsWith('\n'), true);
});

// ---------------------------------------------------------------------------
// 5. The job folder, evidence and quarantine
// ---------------------------------------------------------------------------

const job = (over) => Object.assign({
  v: 1, jobId: JOB, state: 'open', createdUtc: NOW, updatedUtc: NOW, cleanUtc: null, closedUtc: null, closedAs: null, pcKey: A.pcKeyFor('DESKTOP-7Q2K', SID), computerName: 'DESKTOP-7Q2K',
  profileSid: SID, profileName: 'Sam Carter', sinceUtc: '2026-12-09T00:00:00Z', ticketNumber: 48213, scans: 2, journalSeq: 7, syncro: { notePostedUtc: null }, purgeAfterUtc: null,
}, over);
const cleanJob = (over) => job(Object.assign({ state: 'clean', cleanUtc: LATER }, over));
const closedJob = (over) => job(Object.assign({ state: 'closed', cleanUtc: LATER, closedUtc: LATER, closedAs: 'clean', purgeAfterUtc: A.purgeAfter(LATER) }, over));

test('job folder: one folder per job on the stick, named by the job id only', () => {
  const F = A.JOB_FOLDER;
  assert.deepEqual([F.root, F.jobFile, F.journalFile, F.manifestFile, F.evidenceFilesDir, F.reportDir], ['scam', 'job.json', 'journal.jsonl', 'evidence\\manifest.json', 'evidence\\files', 'report']);
  assert.equal(A.scanFileName(1), 'scan-001.json');
  assert.equal(A.scanFileName(99), 'scan-099.json');
  for (const n of [0, 100, 1.5, '1', null]) assert.throws(() => A.scanFileName(n));
  assert.equal(A.newJobId(NOW, '3fa9c2d1'), JOB);
  assert.match(A.newJobId(NOW), /^scam-20261220T101500Z-[0-9a-f]{8}$/);
  assert.notEqual(A.newJobId(NOW), A.newJobId(NOW));
  assert.throws(() => A.newJobId('today'));
  assert.throws(() => A.newJobId(NOW, 'Sam'));
  assert.ok(A.isJobId(JOB));
  // A job id is safe as a folder name and says nothing about who.
  for (const bad of ['scam-20261220T101500Z-3FA9C2D1', 'scam-..\\x', 'scam-20261220T101500Z-3fa9c2d1\\..', 'Sam Carter', '', null, 48213]) assert.equal(A.isJobId(bad), false, String(bad));
  assert.doesNotMatch(JOB, /sam|carter|desktop|48213/i);
  // Caps and retention are numbers, not hopes.
  for (const [k, v] of Object.entries(F.caps)) assert.ok(Number.isInteger(v) && v > 0, k);
  assert.equal(F.retentionDaysAfterClose, 90);
  assert.ok(F.rules.some((r) => /never copied to the stick/.test(r)));
  assert.ok(F.rules.some((r) => /synced, uploaded or logged/.test(r)));
  // The same PC gives the same key; the key does not show the name.
  assert.equal(A.pcKeyFor('desktop-7q2k ', OTHER_SID), A.pcKeyFor('DESKTOP-7Q2K', SID));
  assert.notEqual(A.pcKeyFor('DESKTOP-9Z9Z', SID), A.pcKeyFor('DESKTOP-7Q2K', SID));
  assert.match(A.pcKeyFor('DESKTOP-7Q2K', SID), /^[0-9a-f]{16}$/);
  assert.match(A.pcKeyFor(null, null), /^[0-9a-f]{16}$/);
});

test('job folder: scan results are stored with main-only fields stripped', () => {
  assert.deepEqual(S.MAIN_ONLY_FIELDS, { syncro: ['shopSubdomain'] });
  const raw = [{ id: 'remote.syncro', status: 'ok', rows: [{ regView: 'HKLM64', keyPath: 'SOFTWARE\\RepairTech\\Syncro', shopSubdomain: 'made-up-shop', hasUuid: true, serviceNames: ['Syncro'], serviceRunning: true, dates: [] }], coverageFrom: null, ms: 1, error: null }];
  assert.deepEqual(S.validateCheck(raw[0]), []);
  const stored = A.storableScan(raw);
  assert.deepEqual(stored, raw.map((c) => S.stripMainOnly(c)));
  assert.doesNotMatch(JSON.stringify(stored), /made-up-shop|shopSubdomain/);
  assert.equal(stored[0].rows[0].hasUuid, true);
  assert.match(JSON.stringify(raw), /made-up-shop/);                 // the scan main holds in memory is not changed
  assert.deepEqual(A.storableScan(null), []);
});

test('job: its state and its dates tell one story', () => {
  assert.deepEqual(A.validateJob(job()), []);
  assert.deepEqual(A.validateJob(cleanJob()), []);
  assert.deepEqual(A.validateJob(closedJob()), []);
  assert.deepEqual(A.validateJob(closedJob({ cleanUtc: null, closedAs: 'abandoned' })), []);
  assert.deepEqual(A.validateJob(job({ computerName: null, profileName: null, ticketNumber: null, scans: 0, journalSeq: 0 })), []);
  const bad = (j) => A.validateJob(j).join('\n');
  assert.match(bad(job({ extra: 1 })), /unexpected field/);
  assert.match(bad(job({ state: 'done' })), /state/);
  assert.match(bad(job({ cleanUtc: LATER })), /an open job has no clean or closed date/);
  assert.match(bad(cleanJob({ cleanUtc: null })), /a clean job has a clean date/);
  assert.match(bad(cleanJob({ scans: 0 })), /without a scan/);
  assert.match(bad(closedJob({ purgeAfterUtc: null })), /when it may be deleted/);
  assert.match(bad(closedJob({ closedAs: 'abandoned' })), /abandoned has none/);
  assert.match(bad(closedJob({ cleanUtc: null })), /needs a clean date/);
  assert.match(bad(job({ syncro: { notePostedUtc: LATER } })), /only have been posted after the job was clean/);
  assert.match(bad(job({ syncro: { notePostedUtc: null, apiToken: 'x' } })), /syncro/);
  assert.match(bad(job({ profileSid: 'Sam Carter' })), /profileSid/);
  assert.match(bad(job({ ticketNumber: 'T-48213' })), /ticketNumber/);
  assert.match(bad(job({ pcKey: 'DESKTOP-7Q2K' })), /pcKey/);
  for (const v of [null, undefined, 'x', [], 1]) assert.notDeepEqual(A.validateJob(v), []);
  const missing = job();
  delete missing.syncro;
  assert.match(bad(missing), /syncro: is missing/);
});

test('job: retention is 90 days after closing, and only a sound closed job is ever deleted', () => {
  assert.equal(A.purgeAfter('2026-12-20T10:20:00Z'), '2027-03-20T10:20:00.000Z');
  assert.throws(() => A.purgeAfter('soon'));
  const closed = closedJob();
  assert.equal(A.purgeDue(closed, '2027-03-20T10:20:00Z'), false);
  assert.equal(A.purgeDue(closed, '2027-03-20T10:20:01Z'), true);
  assert.equal(A.purgeDue(job(), '2099-01-01T00:00:00Z'), false);
  assert.equal(A.purgeDue(cleanJob(), '2099-01-01T00:00:00Z'), false);
  assert.equal(A.purgeDue(closedJob({ extra: 1 }), '2099-01-01T00:00:00Z'), false);
  assert.equal(A.purgeDue(null, '2099-01-01T00:00:00Z'), false);
  assert.equal(A.purgeDue(closed, 'tomorrow'), false);
});

const LOG = 'C:\\ProgramData\\SupremoRemoteDesktop\\Log\\Supremo.00.Incoming.log';
const copied = (n, over) => Object.assign({
  n, kind: 'copied', file: 'evidence\\files\\' + A.evidenceFileName(n, LOG), originalPath: LOG, sizeBytes: 20480, sha256: HASH, createdUtc: '2026-12-10T14:05:00Z', modifiedUtc: '2026-12-10T15:40:00Z',
  zoneText: null, copiedAtUtc: NOW, computerName: 'DESKTOP-7Q2K', source: 'tool-log', quarantineId: null, seq: null, note: null,
}, over);
const quarantined = (n, over) => copied(n, Object.assign({ kind: 'quarantined', file: null, originalPath: TOOL, sizeBytes: 9338880, zoneText: '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://download.example/Supremo.exe', source: 'quarantine', quarantineId: 'q-0123456789abcdef', seq: 9 }, over));
const manifest = (entries) => ({ v: 1, jobId: JOB, entries });

test('evidence manifest (CR-12): SHA-256 per file, and when and from where it was copied', () => {
  assert.deepEqual(A.MANIFEST_ENTRY_KEYS, ['n', 'kind', 'file', 'originalPath', 'sizeBytes', 'sha256', 'createdUtc', 'modifiedUtc', 'zoneText', 'copiedAtUtc', 'computerName', 'source', 'quarantineId', 'seq', 'note']);
  const good = manifest([copied(1), quarantined(2), copied(3, { kind: 'not-copied', file: null, sizeBytes: 99999999999, sha256: null, note: 'Too big to copy (over 50 MB).' })]);
  assert.deepEqual(A.validateManifest(good), []);
  assert.deepEqual(A.validateManifest(manifest([])), []);
  const bad = (entries, over) => A.validateManifest(Object.assign(manifest(entries), over)).join('\n');
  assert.match(bad([copied(1, { sha256: null })]), /needs its size and SHA-256/);
  assert.match(bad([copied(1, { sha256: 'ABCD' })]), /needs its size and SHA-256/);
  assert.match(bad([copied(1, { copiedAtUtc: null })]), /copiedAtUtc/);
  assert.match(bad([copied(1, { originalPath: 'Supremo.log' })]), /originalPath/);
  assert.match(bad([copied(2)]), /\.n: must be 1/);
  assert.match(bad([copied(1, { file: 'evidence\\files\\..\\..\\job.json' })]), /evidence file name/);
  assert.match(bad([copied(1, { file: 'evidence\\files\\Supremo.exe' })]), /evidence file name/);
  assert.match(bad([copied(1, { sizeBytes: A.JOB_FOLDER.caps.evidenceFileBytes + 1 })]), /over the cap for one evidence file/);
  assert.match(bad([copied(1, { extra: 1 })]), /exactly the fields/);
  assert.match(bad([copied(1, { kind: 'stolen' })]), /kind/);
  assert.match(bad([quarantined(1, { sha256: null })]), /needs its SHA-256 and its quarantine id/);
  assert.match(bad([quarantined(1, { quarantineId: null })]), /needs its SHA-256 and its quarantine id/);
  assert.match(bad([quarantined(1, { file: 'evidence\\files\\0001-Supremo.exe.evidence' })]), /must be null when nothing was copied/);
  // A quarantined file is never copied to the stick.
  assert.match(bad([copied(1, { source: 'quarantine' })]), /never copied to the stick/);
  assert.match(bad([copied(1, { kind: 'not-copied', file: null, sha256: null })]), /must say why/);
  assert.match(bad([copied(1)], { jobId: 'x' }), /jobId/);
  assert.match(bad([copied(1)], { extra: 1 }), /v, jobId, entries/);
  assert.match(bad(null), /entries: must be a list/);
  // The whole job's evidence has a cap.
  const big = Array.from({ length: 11 }, (_, i) => copied(i + 1, { sizeBytes: A.JOB_FOLDER.caps.evidenceFileBytes }));
  assert.match(A.validateManifest(manifest(big)).join('\n'), /over the cap for one job/);
  for (const v of [null, 'x', []]) assert.notDeepEqual(A.validateManifest(v), []);
});

test('evidence: file names cannot run and carry no path; only tool logs and the hosts file are copied', () => {
  assert.equal(A.evidenceFileName(7, LOG), '0007-Supremo.00.Incoming.log.evidence');
  assert.equal(A.evidenceFileName(1, 'C:\\Users\\Sam Carter\\run me.exe'), '0001-run_me.exe.evidence');
  assert.equal(A.evidenceFileName(1, '..\\..\\evil'), '0001-evil.evidence');
  assert.equal(A.evidenceFileName(1, 'C:\\x\\...'), '0001-file.evidence');
  assert.equal(A.evidenceFileName(1, null), '0001-file.evidence');
  assert.match(A.evidenceFileName(2000, 'C:\\x\\' + 'a'.repeat(300) + '.log'), /^2000-a{60}\.evidence$/);
  for (const n of [0, 2001, 1.5, '1']) assert.throws(() => A.evidenceFileName(n, LOG));
  for (const name of ['C:\\a\\b.exe', 'C:\\a\\b.lnk', 'C:\\a\\b.ps1', 'C:\\a\\CON', 'C:\\a\\x y?.cmd']) assert.match(A.evidenceFileName(3, name), /^0003-[A-Za-z0-9._-]{1,60}\.evidence$/, name);

  const log = { artefact: 'supremo.log-incoming', scope: 'machine', path: LOG, sizeBytes: 20480, contentRead: true, lines: [], linesCut: false, value: null, eventId: null, dates: [] };
  assert.equal(A.evidenceSourceAllowed('remote.toollogs', log), 'tool-log');
  assert.equal(A.evidenceSourceAllowed('accounts.hosts', SAMPLE.hostsLine), 'hosts-file');
  assert.equal(A.evidenceSourceAllowed('accounts.hosts', Object.assign(clone(SAMPLE.hostsLine), { defaultPath: false })), '');
  // Never a program, never a registry artefact, never a made-up artefact.
  assert.equal(A.evidenceSourceAllowed('remote.files', ROW.file), '');
  assert.equal(A.evidenceSourceAllowed('newprog.files', ROW.file), '');
  assert.equal(A.evidenceSourceAllowed('remote.toollogs', Object.assign({}, log, { artefact: 'made.up' })), '');
  assert.equal(A.evidenceSourceAllowed('remote.toollogs', Object.assign({}, log, { path: '\\\\server\\share\\x.log' })), '');
  for (const [id, a] of Object.entries(S.TOOLLOG_ARTEFACTS)) {
    const got = A.evidenceSourceAllowed('remote.toollogs', Object.assign({}, log, { artefact: id }));
    assert.equal(got, a.kind === 'file' && a.read === 'lines' ? 'tool-log' : '', id);
  }
  assert.equal(A.evidenceSourceAllowed('remote.toollogs', null), '');
});

const record = (over) => Object.assign({
  v: 1, quarantineId: 'q-0123456789abcdef', jobId: JOB, seq: 9, originalPath: TOOL, sizeBytes: 9338880, sha256: HASH, createdUtc: '2026-12-10T14:03:00Z', modifiedUtc: '2026-12-10T14:03:05Z',
  sddl: 'O:BAG:BAD:(A;;FA;;;BA)', zoneText: null, quarantinedAtUtc: NOW, keepUntilUtc: A.keepUntil(NOW),
}, over);

test('quarantine: on the PC, locked, with a record beside each file, kept 30 days and nothing left running', () => {
  const Q = A.QUARANTINE;
  assert.equal(Q.days, 30);
  assert.deepEqual(Q.leavesBehind, []);                             // no scheduled task, service or start-up entry
  assert.equal(Q.fileExtension, '.tmq');
  assert.deepEqual(Q.aclSids, ['S-1-5-18', 'S-1-5-32-544']);        // SYSTEM and Administrators, by SID
  assert.equal(Q.aclSddl, 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)');
  // The quarantine file type is not one Windows runs.
  assert.doesNotMatch(Q.fileExtension, /^\.(exe|dll|com|scr|bat|cmd|ps1|vbs|js|msi|lnk|pif|cpl|hta|jar)$/i);
  // Same drive as the file: the move is a rename and nothing is copied.
  const pc = { systemDrive: 'C:', programData: 'C:\\ProgramData' };
  assert.equal(A.quarantineFolderFor(TOOL, JOB, pc), 'C:\\ProgramData\\TM Toolset\\Quarantine\\' + JOB);
  assert.equal(A.quarantineFolderFor('d:\\Downloads\\x.exe', JOB, pc), 'D:\\TM Toolset Quarantine\\' + JOB);
  assert.equal(A.quarantineFolderFor('\\\\nas\\share\\x.exe', JOB, pc), null);
  assert.equal(A.quarantineFolderFor(TOOL, 'Sam Carter', pc), null);
  assert.equal(A.quarantineFolderFor(TOOL, JOB, null), null);
  assert.equal(A.quarantineFolderFor(TOOL, JOB, { systemDrive: 'C', programData: 'C:\\ProgramData' }), null);
  // Not on the stick, and never a removable or network drive.
  assert.ok(A.ACTIONS['quarantine-file'].recheck.includes('drive-fixed'));
  assert.equal(A.ACTION_ERRORS['removable-drive'].status, 'refused');
  assert.ok(A.isQuarantineId('q-0123456789abcdef'));
  for (const bad of ['q-123', 'Q-0123456789ABCDEF', '..\\q-0123456789abcdef', '', null]) assert.equal(A.isQuarantineId(bad), false, String(bad));
});

test('quarantine record: what is needed to put the file back, and the date it is kept until', () => {
  assert.deepEqual(A.QUARANTINE_RECORD_KEYS, ['v', 'quarantineId', 'jobId', 'seq', 'originalPath', 'sizeBytes', 'sha256', 'createdUtc', 'modifiedUtc', 'sddl', 'zoneText', 'quarantinedAtUtc', 'keepUntilUtc']);
  assert.deepEqual(A.validateQuarantineRecord(record()), []);
  assert.equal(A.keepUntil('2026-12-20T10:15:00Z'), '2027-01-19T10:15:00.000Z');
  assert.throws(() => A.keepUntil('today'));
  const bad = (over) => A.validateQuarantineRecord(record(over)).join('\n');
  assert.match(bad({ keepUntilUtc: '2099-01-01T00:00:00Z' }), /30 days after/);
  assert.match(bad({ keepUntilUtc: NOW }), /30 days after/);
  assert.match(bad({ sha256: 'x' }), /sha256/);
  assert.match(bad({ originalPath: 'C:\\Windows\\System32\\x.dll' }), /nothing is ever quarantined from/);
  assert.match(bad({ originalPath: '..\\x' }), /originalPath/);
  assert.match(bad({ quarantineId: 'x' }), /quarantineId/);
  assert.match(bad({ extra: 1 }), /exactly the fields/);
  assert.match(bad({ sizeBytes: A.QUARANTINE.maxFileBytes + 1 }), /sizeBytes/);
  for (const v of [null, 'x', []]) assert.notDeepEqual(A.validateQuarantineRecord(v), []);

  // Past its date by the clock given; an unsound record or an unreadable clock is NOT expired.
  assert.equal(A.quarantineExpired(record(), '2027-01-19T10:15:00Z'), false);
  assert.equal(A.quarantineExpired(record(), '2027-01-19T10:15:01Z'), true);
  assert.equal(A.quarantineExpired(record({ sha256: 'x' }), '2099-01-01T00:00:00Z'), false);
  assert.equal(A.quarantineExpired(record({ keepUntilUtc: '2020-01-01T00:00:00Z' }), '2099-01-01T00:00:00Z'), false);   // a date that was edited
  assert.equal(A.quarantineExpired(null, '2099-01-01T00:00:00Z'), false);
  assert.equal(A.quarantineExpired(record(), 'later'), false);

  // The one deletion: built only from records past their date, never from a guess.
  const old = record({ quarantineId: 'q-00000000000000aa' });
  assert.deepEqual(A.expiredQuarantineTarget([record(), old, old, null, record({ sha256: 'x' })], '2027-02-01T00:00:00Z'), { ok: true, target: { quarantineIds: ['q-0123456789abcdef', 'q-00000000000000aa'] } });
  assert.deepEqual(A.expiredQuarantineTarget([record()], NOW), { ok: false, error: 'not-expired' });
  assert.deepEqual(A.expiredQuarantineTarget(null, NOW), { ok: false, error: 'not-expired' });
  const many = Array.from({ length: 30 }, (_, i) => record({ quarantineId: 'q-' + String(i).padStart(16, '0') }));
  assert.equal(A.expiredQuarantineTarget(many, '2027-02-01T00:00:00Z').target.quarantineIds.length, A.MULTI_MAX);
  assert.match(A.EXPIRED_QUARANTINE_FINDING, /^quarantine:/);
  assert.ok(A.isFindingId(A.EXPIRED_QUARANTINE_FINDING));
  // Put-back after the date is refused, and says so.
  assert.equal(A.ACTION_ERRORS['quarantine-expired'].status, 'refused');
  assert.match(A.ACTION_KINDS.quarantine.says, /kept for 30 days/);
});

// ---------------------------------------------------------------------------
// 6. Job states and the Syncro gate
// ---------------------------------------------------------------------------

test('job states: open, clean, closed, and the only moves between them', () => {
  assert.deepEqual(A.JOB_STATES, ['open', 'clean', 'closed']);
  const moves = [];
  for (const from of A.JOB_STATES) for (const to of A.JOB_STATES) if (A.canMove(from, to)) moves.push(from + '>' + to);
  assert.deepEqual(moves, ['open>clean', 'open>closed', 'clean>open', 'clean>closed']);
  assert.equal(A.canMove('closed', 'open'), false);
  assert.equal(A.canMove('toString', 'open'), false);
  assert.equal(A.canMove(null, 'open'), false);
});

test('mayMarkClean: every finding decided, a scan after the last change, nothing interrupted, and the technician says so', () => {
  const counts = { 'needs-decision': 0, fixed: 3, left: 1, clear: 20, 'could-not-check': 0 };
  const ok = { counts, openIntents: 0, lastScanUtc: LATER, lastChangeUtc: NOW, couldNotCheckAccepted: false, confirmed: true };
  assert.deepEqual(A.mayMarkClean(ok), { ok: true, why: [] });
  assert.deepEqual(A.mayMarkClean(Object.assign({}, ok, { lastChangeUtc: null })), { ok: true, why: [] });
  const why = (over) => A.mayMarkClean(Object.assign({}, ok, over));
  assert.match(why({ counts: Object.assign({}, counts, { 'needs-decision': 1 }) }).why.join('\n'), /still need a decision/);
  assert.match(why({ counts: Object.assign({}, counts, { 'could-not-check': 2 }) }).why.join('\n'), /could not run/);
  assert.equal(why({ counts: Object.assign({}, counts, { 'could-not-check': 2 }), couldNotCheckAccepted: true }).ok, true);
  assert.match(why({ openIntents: 1 }).why.join('\n'), /interrupted/);
  assert.match(why({ lastScanUtc: NOW, lastChangeUtc: LATER }).why.join('\n'), /older than the last change/);
  assert.match(why({ lastScanUtc: NOW, lastChangeUtc: NOW }).why.join('\n'), /older than the last change/);
  assert.match(why({ lastScanUtc: null }).why.join('\n'), /no scan yet/);
  assert.match(why({ confirmed: false }).why.join('\n'), /not confirmed/);
  assert.match(why({ confirmed: 'yes' }).why.join('\n'), /not confirmed/);
  // Anything missing means no.
  assert.match(why({ counts: null }).why.join('\n'), /not been counted/);
  assert.match(why({ counts: { fixed: 1 } }).why.join('\n'), /not been counted/);
  assert.match(why({ openIntents: undefined }).why.join('\n'), /interrupted/);
  assert.match(why({ lastChangeUtc: 'yesterday' }).why.join('\n'), /older than the last change/);
  for (const v of [null, undefined, 'x', {}]) assert.equal(A.mayMarkClean(v).ok, false);
  for (const line of A.mayMarkClean(null).why) assert.match(line, /\.$/);
});

test('rule syncro-gate: anything may be sent only for a sound job in state clean, once; everything else is no', () => {
  assert.equal(A.maySendToSyncro(cleanJob()), true);
  assert.equal(A.maySendToSyncro(job()), false);                                              // open: switched off
  assert.equal(A.maySendToSyncro(closedJob()), false);                                        // closed: finished
  assert.equal(A.maySendToSyncro(closedJob({ cleanUtc: null, closedAs: 'abandoned' })), false);
  assert.equal(A.maySendToSyncro(cleanJob({ syncro: { notePostedUtc: LATER } })), false);     // the one note has gone
  // Fail closed: unreadable, malformed, nearly right, or hostile.
  const hostile = new Proxy({}, { get() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
  const nearly = [null, undefined, '', 'clean', 0, true, [], [cleanJob()], {}, { state: 'clean' }, cleanJob({ state: 'Clean' }), cleanJob({ cleanUtc: null }), cleanJob({ scans: 0 }), cleanJob({ extra: true }),
    cleanJob({ jobId: 'x' }), cleanJob({ syncro: null }), cleanJob({ syncro: {} }), cleanJob({ syncro: { notePostedUtc: undefined } }), cleanJob({ v: 2 }), cleanJob({ closedUtc: LATER }), hostile];
  for (const j of nearly) assert.equal(A.maySendToSyncro(j), false);
  const cut = cleanJob();
  delete cut.state;
  assert.equal(A.maySendToSyncro(cut), false);
  assert.equal(typeof A.maySendToSyncro(cleanJob()), 'boolean');
  assert.doesNotThrow(() => A.maySendToSyncro(hostile));
});

test('syncroOffForPc: off while any job for this PC is open, and off when one cannot be read', () => {
  assert.equal(A.syncroOffForPc([]), false);
  assert.equal(A.syncroOffForPc([cleanJob(), closedJob()]), false);
  assert.equal(A.syncroOffForPc([closedJob(), job()]), true);
  assert.equal(A.syncroOffForPc([closedJob(), null]), true);                  // a job file that could not be read
  assert.equal(A.syncroOffForPc([closedJob(), cleanJob({ extra: 1 })]), true);
  for (const v of [null, undefined, 'x', {}]) assert.equal(A.syncroOffForPc(v), true);
});

test('Syncro note: counts only, whole numbers, nothing else', () => {
  const note = Object.fromEntries(A.SYNCRO_NOTE_COUNTS.map((k) => [k, 1]));
  assert.deepEqual(A.validateSyncroNote(note), []);
  assert.deepEqual(A.validateSyncroNote(Object.assign({}, note, { remoteToolsFound: 0, reinstallAdvised: 0 })), []);
  for (const extra of ['computerName', 'profileName', 'paths', 'tools', 'text', 'jobId', 'jobFolder']) assert.match(A.validateSyncroNote(Object.assign({ [extra]: 'DESKTOP-7Q2K' }, note)).join('\n'), /unexpected field/, extra);
  for (const v of ['3', 1.5, -1, null, 'Supremo', [1], 100001]) assert.match(A.validateSyncroNote(Object.assign({}, note, { programsRemoved: v })).join('\n'), /programsRemoved/, String(v));
  assert.match(A.validateSyncroNote(Object.assign({}, note, { reinstallAdvised: 2 })).join('\n'), /0 or 1/);
  const cut = Object.assign({}, note);
  delete cut.findingsLeft;
  assert.match(A.validateSyncroNote(cut).join('\n'), /findingsLeft/);
  for (const v of [null, 'x', []]) assert.notDeepEqual(A.validateSyncroNote(v), []);
  for (const k of A.SYNCRO_NOTE_COUNTS) assert.doesNotMatch(k, /name|path|folder|account$|text|sid/i, k);
});

// ---------------------------------------------------------------------------
// 7. The action script
// ---------------------------------------------------------------------------

test('psActionTables: one line per action and per fixable setting, quoted for PowerShell', () => {
  const text = A.psActionTables();
  const lines = text.split('\n');
  assert.equal(lines[0], '$ActionDefs = @(');
  assert.equal(lines[lines.length - 1], ')');
  assert.match(text, /^[\u0009\u000a\u0020-\u007e]+$/);
  const mid = lines.indexOf('$SettingFixes = @(');
  const run = lines.indexOf('$RunKeys = @(');
  assert.equal(mid, A.ACTION_IDS.length + 2);
  assert.equal(lines.slice(1, mid - 1).length, A.ACTION_IDS.length);
  const fixes = lines.slice(mid + 1, run - 1);
  assert.equal(lines.slice(run + 1, -1).length, A.RUN_KEYS.length);
  assert.ok(lines.includes('  @{ kind = \'run-key\'; scope = \'profile\'; key = \'HKU\\<SID>\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\' }'));
  const want = Object.keys(A.SETTING_FIXES).reduce((n, id) => n + S.SETTINGS[id].scopes.length, 0);
  assert.equal(fixes.length, want);
  assert.ok(lines.includes('  @{ id = \'stop-process\'; kind = \'cannot-undo\'; putBack = $false; recheck = \'target-not-protected,process-same\' }'));
  assert.ok(lines.includes('  @{ id = \'rdp.deny-connections\'; scope = \'machine\'; action = \'switch-off-remote-desktop\'; key = \'SYSTEM\\CurrentControlSet\\Control\\Terminal Server\'; value = \'fDenyTSConnections\'; op = \'set-dword\'; number = 1 }'));
  // Never HKCU, never the secret.
  assert.doesNotMatch(text, /HKCU|HKEY_CURRENT_USER|DefaultPassword/);
  // The table is the same every time it is made.
  assert.equal(A.psActionTables(), text);
});

test('psActionTables: PowerShell reads its own form back', { skip: PWSH ? false : 'set TM_TEST_PWSH to run' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-actions-'));
  try {
    const file = path.join(dir, 'tables.ps1');
    fs.writeFileSync(file, A.psActionTables() + '\n$a = @($ActionDefs | ForEach-Object { New-Object PSObject -Property $_ } | Select-Object id, kind, putBack, recheck)\n'
      + '$f = @($SettingFixes | ForEach-Object { New-Object PSObject -Property $_ } | Select-Object id, scope, action, key, value, op, number)\n'
      + '$r = @($RunKeys | ForEach-Object { New-Object PSObject -Property $_ } | Select-Object kind, scope, key)\n'
      + '[ordered]@{ actions = $a; fixes = $f; run = $r } | ConvertTo-Json -Depth 4 -Compress\n');
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', file], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    assert.deepEqual(got.actions, A.ACTION_IDS.map((id) => ({ id, kind: A.ACTIONS[id].kind, putBack: A.ACTIONS[id].putBack !== null, recheck: A.ACTIONS[id].recheck.join(',') })));
    const want = [];
    for (const [id, fix] of Object.entries(A.SETTING_FIXES)) for (const scope of S.SETTINGS[id].scopes) want.push({ id, scope, action: fix.action, key: S.SETTINGS[id].key, value: S.SETTINGS[id].value, op: fix.op, number: fix.number });
    assert.deepEqual(got.fixes, want);
    assert.deepEqual(got.run, A.RUN_KEYS.map((k) => ({ kind: k.kind, scope: k.scope, key: k.key })));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rule no-restart and the action script lint: no restart, no delete where disable will do, no eval, no writing to the stick', () => {
  const lint = (line) => A.lintActionSource(line).join('\n');
  assert.deepEqual(A.lintActionSource('$ErrorActionPreference = \'Stop\'\nDisable-LocalUser -SID $sid\nStop-Process -Id $p.Id -Force\n# shutdown /r is never used\n<# Restart-Computer #>\n'), []);
  for (const line of ['Restart-Computer -Force', 'Stop-Computer', 'shutdown.exe /r /t 0', '& shutdown /l', 'logoff 1', 'msiexec /x $code /forcerestart', 'Remove-WindowsFeature x -Restart']) assert.match(lint(line), /restart: /, line);
  for (const line of ['Remove-LocalUser -SID $sid', 'net user Support /delete', 'net1.exe user Support hunter2', 'sc.exe delete SupremoService', 'Unregister-ScheduledTask -TaskName x', 'schtasks /delete /tn x',
    'Remove-NetFirewallRule -Name x', 'Remove-LocalGroupMember -Group x -Member y', 'Set-LocalUser -SID $sid -Password $p', 'Remove-Service x']) assert.match(lint(line), /delete-not-disable: /, line);
  for (const line of ['Remove-Item $dir -Recurse -Force', 'cmd /c rd /s /q C:\\x', 'del /f /q x', 'Format-Volume -DriveLetter D', 'Clear-RecycleBin -Force', 'vssadmin delete shadows /all', 'wevtutil cl Security', 'Clear-EventLog Security']) assert.match(lint(line), /wide-delete: |eval: /, line);
  for (const line of ['Invoke-Expression $cmd', 'iex $cmd', 'Add-Type -TypeDefinition $src', '[ScriptBlock]::Create($x)', 'powershell -EncodedCommand $b', 'cmd /c $uninstall', 'cmd.exe /c "x"']) assert.match(lint(line), /eval: /, line);
  for (const line of ['$x | Out-File $journal', 'Add-Content -Path $journal -Value $line', 'Set-Content $p $v', 'Start-Transcript']) assert.match(lint(line), /writes-to-stick: /, line);
  // What the script needs in order to do its job is not banned.
  for (const line of ['netsh interface portproxy delete v4tov4 listenport=3389 listenaddress=0.0.0.0', 'Disable-NetAdapter -Name $a -Confirm:$false', 'Enable-NetAdapter -Name $a', 'Disable-LocalUser -SID $sid', 'Enable-LocalUser -SID $sid',
    'Disable-ScheduledTask -TaskPath $p -TaskName $n', 'Set-Service -Name $n -StartupType Disabled', 'Stop-Service -Name $n', 'Stop-Process -Id $p.Id -Force', 'Remove-MpPreference -ExclusionPath $v', 'Add-MpPreference -ExclusionPath $v',
    'Set-NetFirewallRule -Name $id -Enabled False', '[IO.File]::Move($from, $to)', '[IO.File]::WriteAllText($record, $json)', '[IO.File]::Delete($expired)', '$key.DeleteValue($name, $false)',
    '$key.SetValue($name, 1, [Microsoft.Win32.RegistryValueKind]::DWord)', 'Start-Process -FilePath $msiexec -ArgumentList $list -Wait -PassThru', 'msiexec.exe /x $code /qn /norestart', 'Get-FileHash -LiteralPath $p -Algorithm SHA256']) {
    assert.deepEqual(A.lintActionSource(line), [], line);
  }
  // The collector bans that hold here too.
  assert.match(lint('Get-WmiObject Win32_Product'), /win32-product/);
  assert.match(lint('$x = "caf\u00e9"'), /non-ascii/);
  for (const id of A.SHARED_BAN_IDS) assert.ok(S.COLLECTOR_BANS.some((b) => b.id === id), id);
  // A fix script must be able to write the registry and move a file: those collector bans are NOT shared.
  for (const id of ['registry-write', 'file-write', 'system-change', 'settings-change', 'read-only-tool']) assert.ok(!A.SHARED_BAN_IDS.includes(id), id);
  for (const b of A.ACTION_BANS) { assert.doesNotThrow(() => new RegExp(b.re, 'i')); assert.match(b.why, /\.$/); }
  assert.deepEqual(A.lintActionSource(null), []);
  // No action's own description promises a restart or a sign-out.
  for (const id of A.ACTION_IDS) assert.doesNotMatch(A.ACTIONS[id].does, /\brestarts the PC\b|\bsigns? (them|the user) out\b/, id);
});
