'use strict';

// Tests for src/main/scam/owner.js: whose is a remote tool?
// Run with: node --test test/scam/
//
// Everything here is made up. "example-shop" stands in for a Syncro
// subdomain; this repository is public.

const test = require('node:test');
const assert = require('node:assert/strict');

const S = require('../../src/main/scam/schema.js');
const O = require('../../src/main/scam/owner.js');

const SINCE = '2026-12-10T09:00:00Z';

// A remote.syncro row. Reading shopSubdomain throws: owner.js must never touch it.
function syncroRow(over) {
  const row = Object.assign({ regView: 'HKLM32', keyPath: 'HKLM\\SOFTWARE\\WOW6432Node\\RepairTech\\Syncro', hasUuid: true, serviceNames: ['Syncro', 'SyncroOvermind'], serviceRunning: true, dates: [] }, over || {});
  Object.defineProperty(row, 'shopSubdomain', { enumerable: true, get() { throw new Error('owner.js read shopSubdomain'); } });
  return row;
}
const ourSyncro = { state: 'ours', timing: 'before', firstSeenUtc: '2026-03-14T10:12:00Z' };

test('the default label is "not recognised" and nothing is suggested without evidence', () => {
  const l = O.labelTool({ tool: 'teamviewer', timing: 'inside', firstSeenUtc: '2026-12-10T14:00:00Z', sinceUtc: SINCE });
  assert.equal(l.owner, S.DEFAULT_OWNER);
  assert.equal(l.owner, 'not-recognised');
  assert.equal(l.auto, true);
  assert.equal(l.suggestion, null);
  assert.equal(l.override, null);
  assert.deepEqual(O.labelTool(null).owner, 'not-recognised');
  assert.deepEqual(O.labelTool({}).owner, 'not-recognised');
});

test('every owner label has plain text', () => {
  for (const k of S.OWNER_LABELS) assert.ok(O.OWNER_TEXT[k] && typeof O.OWNER_TEXT[k] === 'string', k);
  for (const k of O.SYNCRO_STATES) assert.ok(O.SYNCRO_TEXT[k], k);
});

test('a Syncro row: live or leftover, and whose, from the answer main gives', () => {
  assert.equal(O.syncroRowState(syncroRow(), true), 'ours');
  assert.equal(O.syncroRowState(syncroRow(), false), 'someone-elses');
  assert.equal(O.syncroRowState(syncroRow(), null), 'cannot-tell');
  assert.equal(O.syncroRowState(syncroRow(), undefined), 'cannot-tell');
  assert.equal(O.syncroRowState(syncroRow(), 'yes'), 'cannot-tell', 'only true and false count as an answer');
  // A key with no service is a leftover, not a live agent.
  assert.equal(O.syncroRowState(syncroRow({ serviceNames: [], serviceRunning: false }), true), 'leftover-ours');
  assert.equal(O.syncroRowState(syncroRow({ serviceNames: [], serviceRunning: false }), false), 'leftover-someone-elses');
  assert.equal(O.syncroRowState(syncroRow({ serviceNames: [], serviceRunning: false }), null), 'leftover');
});

test('Syncro on the whole PC: the worse registry view wins, and "no rows" is not "no Syncro" when it was seen elsewhere', () => {
  assert.equal(O.syncroState([], true).state, null);
  assert.equal(O.syncroState([syncroRow()], true).state, 'ours');
  const two = [syncroRow({ regView: 'HKLM32' }), syncroRow({ regView: 'HKLM64' })];
  assert.equal(O.syncroState(two, { HKLM32: true, HKLM64: false }).state, 'someone-elses');
  assert.equal(O.syncroState(two, { HKLM32: true }).state, 'cannot-tell', 'a view with no answer cannot be assumed ours');
  assert.equal(O.syncroState(two, { HKLM32: true, HKLM64: true }).state, 'ours');
  assert.equal(O.syncroState([], true, { seenElsewhere: true }).state, 'cannot-tell');
  const s = O.syncroState([syncroRow({ serviceRunning: false })], true);
  assert.equal(s.live, true);
  assert.equal(s.running, false);
});

test('Syncro is ours only when main says the account matched', () => {
  const ours = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'before', firstSeenUtc: '2026-03-14T10:12:00Z', sinceUtc: SINCE, syncro: { state: 'ours' } });
  assert.equal(ours.owner, 'ours');
  assert.equal(ours.basis, 'syncro-account-matched');
  assert.equal(ours.auto, true);

  for (const state of ['someone-elses', 'cannot-tell', 'leftover', 'leftover-ours', 'leftover-someone-elses']) {
    const l = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'before', firstSeenUtc: '2026-03-14T10:12:00Z', sinceUtc: SINCE, syncro: { state } });
    assert.equal(l.owner, 'not-recognised', state);
    assert.equal(l.syncroState, state);
    assert.ok(l.why.length > 0, state);
  }
  // No state at all (the Syncro check gave nothing): never a silent pass.
  const none = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'before', sinceUtc: SINCE });
  assert.equal(none.owner, 'not-recognised');
  assert.equal(none.syncroState, 'cannot-tell');
});

test('someone else\'s Syncro is its own state and is marked high severity', () => {
  const l = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'before', firstSeenUtc: '2024-01-01T00:00:00Z', sinceUtc: SINCE, syncro: { state: 'someone-elses' } });
  assert.equal(l.syncroState, 'someone-elses');
  assert.equal(l.highSeverity, true);
  assert.equal(l.basis, 'syncro-account-differs');
  assert.match(l.why.join(' '), /different Syncro account/);
  assert.match(l.why.join(' '), /not ours/);
});

test('a Syncro that matches our account but first appeared in the period is not auto-labelled ours', () => {
  const l = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'inside', firstSeenUtc: '2026-12-12T10:00:00Z', sinceUtc: SINCE, syncro: { state: 'ours' } });
  assert.equal(l.owner, 'not-recognised');
  assert.equal(l.suggestion, 'ours');
  assert.equal(l.basis, 'account-matches-but-new');
});

test('Splashtop is ours only by association with our Syncro and a first date before the chosen date', () => {
  const yes = O.labelTool({ tool: 'splashtop', timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', sinceUtc: SINCE, syncro: ourSyncro });
  assert.equal(yes.owner, 'ours');
  assert.equal(yes.basis, 'with-our-syncro');
  assert.ok(yes.caveats.includes('splashtop-log-not-read'), 'the label must say its own log was not read');

  const cases = {
    'first seen in the period': { timing: 'inside', firstSeenUtc: '2026-12-10T15:00:00Z', syncro: ourSyncro },
    'cannot be dated': { timing: 'unknown', firstSeenUtc: null, syncro: ourSyncro },
    'no Syncro at all': { timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', syncro: { state: null } },
    'Syncro cannot be told': { timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', syncro: { state: 'cannot-tell', timing: 'before', firstSeenUtc: '2026-03-14T10:12:00Z' } },
    'someone else\'s Syncro': { timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', syncro: { state: 'someone-elses', timing: 'before', firstSeenUtc: '2026-03-14T10:12:00Z' } },
    'our Syncro is itself new': { timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', syncro: { state: 'ours', timing: 'inside', firstSeenUtc: '2026-12-12T10:00:00Z' } },
    'older than our agent': { timing: 'before', firstSeenUtc: '2025-01-05T09:00:00Z', syncro: ourSyncro },
    'our agent has no date': { timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', syncro: { state: 'ours', timing: 'unknown', firstSeenUtc: null } },
    'a leftover of ours': { timing: 'before', firstSeenUtc: '2026-03-14T10:15:30Z', syncro: { state: 'leftover-ours', timing: 'before', firstSeenUtc: '2026-03-14T10:12:00Z' } },
  };
  for (const [name, f] of Object.entries(cases)) {
    const l = O.labelTool(Object.assign({ tool: 'splashtop', sinceUtc: SINCE }, f));
    assert.equal(l.owner, 'not-recognised', name);
  }
  // Within the allowance: a day-precision date a few hours before the agent's.
  const close = O.labelTool({ tool: 'splashtop', timing: 'before', firstSeenUtc: '2026-03-14T00:00:00Z', sinceUtc: SINCE, syncro: ourSyncro });
  assert.equal(close.owner, 'ours');
});

test('nothing first seen on or after the chosen date is ever labelled ours automatically', () => {
  const states = [null].concat(O.SYNCRO_STATES);
  for (const tool of ['syncro', 'splashtop', 'teamviewer', 'supremo']) {
    for (const state of states) {
      for (const syncroTiming of ['before', 'inside', 'unknown']) {
        const l = O.labelTool({ tool, ownerCheck: tool === 'syncro' ? 'syncro' : null, timing: 'inside', firstSeenUtc: '2026-12-11T10:00:00Z', sinceUtc: SINCE, usedInWindow: true, syncro: { state, timing: syncroTiming, firstSeenUtc: '2026-03-14T10:12:00Z' } });
        assert.notEqual(l.owner, 'ours', tool + ' / ' + state + ' / ' + syncroTiming);
      }
    }
  }
});

test('other tools: the app only suggests, from dates and use', () => {
  const old = O.labelTool({ tool: 'teamviewer', timing: 'before', firstSeenUtc: '2024-03-01T00:00:00Z', sinceUtc: SINCE, usedInWindow: false });
  assert.equal(old.owner, 'not-recognised');
  assert.equal(old.suggestion, 'customers-own-or-old');

  const used = O.labelTool({ tool: 'teamviewer', timing: 'before', firstSeenUtc: '2024-03-01T00:00:00Z', sinceUtc: SINCE, usedInWindow: true });
  assert.equal(used.suggestion, 'ask-who-used-it');

  // Inside the margin (30 days by default): no suggestion.
  const recent = O.labelTool({ tool: 'teamviewer', timing: 'before', firstSeenUtc: '2026-12-01T00:00:00Z', sinceUtc: SINCE, usedInWindow: false });
  assert.equal(recent.suggestion, null);
  assert.equal(O.OWNER_RULES.oldMarginDays, 30);

  const inside = O.labelTool({ tool: 'teamviewer', timing: 'inside', firstSeenUtc: '2026-12-11T00:00:00Z', sinceUtc: SINCE, usedInWindow: true });
  assert.equal(inside.suggestion, null);
});

test('the technician can change any label to any other, and the change is recorded with the reason', () => {
  const base = O.labelTool({ tool: 'teamviewer', timing: 'before', firstSeenUtc: '2024-03-01T00:00:00Z', sinceUtc: SINCE });
  const frozen = JSON.stringify(base);
  for (const to of S.OWNER_LABELS) {
    const r = O.applyOverride(base, { owner: to, reason: 'Customer says her son uses it to help her', by: 'Alex (technician)', atUtc: '2026-12-20T11:00:00Z' }, { timing: 'before' });
    assert.equal(r.ok, true, to);
    assert.equal(r.label.owner, to);
    assert.equal(r.label.auto, false);
    assert.equal(r.label.basis, 'technician');
    assert.deepEqual(r.label.override, { from: 'not-recognised', to, reason: 'Customer says her son uses it to help her', by: 'Alex (technician)', atUtc: '2026-12-20T11:00:00Z', insideWindow: false, keptAlthoughNew: false, contradicts: [] });
    assert.match(r.label.why[r.label.why.length - 1], /Reason given: Customer says her son uses it/);
  }
  assert.equal(JSON.stringify(base), frozen, 'the original label is not changed');

  // From ours to something else, too.
  const ours = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'before', sinceUtc: SINCE, syncro: { state: 'ours' } });
  const back = O.applyOverride(ours, { owner: 'not-recognised', reason: 'Not installed by us' });
  assert.equal(back.ok, true);
  assert.equal(back.label.override.from, 'ours');
  assert.deepEqual(back.label.override.contradicts, ['syncro-account-is-ours']);
  assert.equal(back.label.override.by, null);
  assert.equal(back.label.override.atUtc, null);
});

test('an override needs a real label and a typed reason', () => {
  const base = O.labelTool({ tool: 'teamviewer', timing: 'before', sinceUtc: SINCE });
  for (const bad of [null, {}, { owner: 'customers-own' }, { owner: 'customers-own', reason: '  ' }, { owner: 'customers-own', reason: 'ok' }, { owner: 'mine', reason: 'a good reason' }, { owner: 'ours', reason: 'x'.repeat(301) }, { owner: 'ours', reason: 'a good reason', atUtc: 'yesterday' }]) {
    const r = O.applyOverride(base, bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(typeof r.error === 'string' && r.error.length > 10);
  }
  assert.equal(O.applyOverride(null, { owner: 'ours', reason: 'a good reason' }).ok, false);
});

test('keeping a tool that arrived in the period is allowed but says so; so is contradicting the PC', () => {
  const fresh = O.labelTool({ tool: 'anydesk', timing: 'inside', firstSeenUtc: '2026-12-10T14:00:00Z', sinceUtc: SINCE });
  const kept = O.applyOverride(fresh, { owner: 'customers-own', reason: 'Customer insists it is hers' }, { timing: 'inside' });
  assert.equal(kept.ok, true);
  assert.equal(kept.label.override.insideWindow, true);
  assert.equal(kept.label.override.keptAlthoughNew, true);
  assert.match(kept.label.why.join(' '), /Scammers often tell people to keep/);

  // Marking it old or not recognised is not "keeping".
  assert.equal(O.applyOverride(fresh, { owner: 'old', reason: 'Nobody knows it' }, { timing: 'inside' }).label.override.keptAlthoughNew, false);

  const theirs = O.labelTool({ tool: 'syncro', ownerCheck: 'syncro', timing: 'inside', sinceUtc: SINCE, syncro: { state: 'someone-elses' } });
  const forced = O.applyOverride(theirs, { owner: 'ours', reason: 'Our second Syncro account' }, { timing: 'inside' });
  assert.equal(forced.ok, true);
  assert.deepEqual(forced.label.override.contradicts, ['syncro-account-differs']);
  assert.equal(forced.label.highSeverity, false);
  assert.match(forced.label.why.join(' '), /does not agree with what the PC says/);
});

test('owner counts are numbers only, one per label', () => {
  const findings = [
    { owner: { owner: 'ours' } }, { owner: { owner: 'ours' } }, { owner: { owner: 'customers-own' } },
    { owner: { owner: 'not-recognised' } }, { owner: null }, {}, null, { owner: { owner: 'something-else' } },
  ];
  assert.deepEqual(O.countOwners(findings), { ours: 2, 'customers-own': 1, work: 0, 'makers-support-tool': 0, old: 0, 'not-recognised': 1 });
  assert.deepEqual(Object.keys(O.countOwners([])), S.OWNER_LABELS.slice());
});

test('owner.js never returns or reads the account name', () => {
  const rows = [syncroRow(), syncroRow({ regView: 'HKLM64' })];
  const out = [O.syncroState(rows, true), O.syncroState(rows, false), O.syncroState(rows, { HKLM32: true, HKLM64: false })];
  assert.ok(!JSON.stringify(out).includes('shopSubdomain'));
  const src = require('node:fs').readFileSync(require.resolve('../../src/main/scam/owner.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.ok(!/shopSubdomain|shop_subdomain/.test(code), 'owner.js code must not name the subdomain field');
});
