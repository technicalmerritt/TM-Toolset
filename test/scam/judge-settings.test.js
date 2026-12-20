'use strict';

// Tests for src/main/scam/judge-settings.js: the second-stage checks
// (collect-settings.ps1, collect-accounts.ps1) turned into findings in the
// approved sample's groups, the Windows support table, the reinstall reasons
// these checks add, and the small join in judge.js.
// Run with: node --test test/scam/
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, ExampleCorp, the IDs,
// the .example addresses. Nothing ran on Windows: the fixtures were written
// by hand to the row shapes in schema.js (and pass its validator).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../../src/main/scam/schema.js');
const A = require('../../src/main/scam/actions-schema.js');
const ACT = require('../../src/main/scam/actions.js');
const J = require('../../src/main/scam/judge.js');
const JS = require('../../src/main/scam/judge-settings.js');
const SUPPORT = require('../../src/main/scam/windows-support.json');
const X = require('./fixtures/stage2-samples.js');

const FIXTURES = path.join(__dirname, 'fixtures');
const load = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name + '.json'), 'utf8'));
const SINCE = '2026-12-09T14:00:00Z';
const SCAN = '2026-12-20T10:30:00Z';
const SESSION = { startUtc: '2026-12-10T14:05:00Z', endUtc: '2026-12-10T15:40:00Z' };
const FIXTURE_FILES = ['settings-clean-pc', 'accounts-clean-pc', 'settings-sample-pc', 'accounts-sample-pc', 'settings-work-pc', 'accounts-work-pc',
  'settings-half-failed', 'accounts-half-failed', 'settings-emsisoft', 'settings-out-of-support'];

// The PCs the fixtures describe: a settings file and an accounts file each.
const PCS = {
  'sample-pc': ['settings-sample-pc', 'accounts-sample-pc'],
  'clean-pc': ['settings-clean-pc', 'accounts-clean-pc'],
  'work-pc': ['settings-work-pc', 'accounts-work-pc', { workPc: true }],
  'half-failed': ['settings-half-failed', 'accounts-half-failed'],
  emsisoft: ['settings-emsisoft', 'accounts-clean-pc'],
  'out-of-support': ['settings-out-of-support', 'accounts-clean-pc'],
};
const checksOf = (pc) => load(PCS[pc][0]).checks.concat(load(PCS[pc][1]).checks);
function judge(pc, extra) {
  const input = Object.assign({ checks: checksOf(pc), sinceUtc: SINCE, scanUtc: SCAN, utcOffsetMinutes: 0, sessions: [SESSION] }, PCS[pc][2] || {}, extra || {});
  const r = JS.judgeSettings(input);
  invariants(r, pc, input.checks);
  return r;
}
const inGroup = (r, g) => r.findings.filter((f) => f.group === g);
const rowsOf = (r, g) => inGroup(r, g).map((f) => [f.title, f.status]);
const byId = (r, id) => { const f = r.findings.find((x) => x.id === id); assert.ok(f, 'no finding ' + id + ' among ' + r.findings.map((x) => x.id).join(', ')); return f; };
const allText = (f) => [f.title].concat(f.why).join(' ');

// What every result must hold, whatever the PC.
function invariants(r, label, checks) {
  assert.ok(Array.isArray(r.findings), label);
  for (const f of r.findings) {
    assert.ok(S.FINDING_STATUSES.includes(f.status), label + ': ' + f.id + ' has status ' + f.status);
    assert.ok(JS.GROUPS.includes(f.group), label + ': ' + f.id + ' has no known group');
    assert.ok(A.isFindingId(f.id), label + ': ' + f.id + ' is not a usable finding id');
    assert.equal(typeof f.title, 'string');
    assert.ok(f.title.length > 0 && f.why.every((w) => typeof w === 'string' && w.length > 0), label + ': ' + f.id + ' has an empty title or sentence');
    if (f.kind === 'change') {
      assert.equal(f.status, 'needs-decision', label + ': ' + f.id);
      assert.ok(['action', 'ask', 'info'].includes(f.severity), label + ': ' + f.id);
      assert.ok(Array.isArray(f.offers) && Array.isArray(f.actionIds) && Array.isArray(f.dates) && Array.isArray(f.reinstall), label + ': ' + f.id);
      // Fix or Leave with a reason: a finding with no fix says what to do by hand.
      if (!f.offers.length) assert.ok(typeof f.fixByHand === 'string' && f.fixByHand.length > 10, label + ': ' + f.id + ' offers no fix and says nothing about one');
      for (const id of f.reinstall) assert.ok(JS.REINSTALL_REASONS_STAGE2[id] || S.REINSTALL_REASONS[id], label + ': unknown reinstall reason ' + id);
      // Timing words follow the evidence: a key's last-write time is never "added at".
      if (f.when.strength === 'weak') assert.doesNotMatch(allText(f), /\b(Added|Set|Paused|Switched on|Switched off|Made|Installed) \d/, label + ': ' + f.id + ' words a weak date as a firm one');
    } else {
      assert.equal(f.kind, 'check', label + ': ' + f.id);
      assert.ok(f.status === 'clear' || f.status === 'could-not-check', label + ': ' + f.id);
    }
    // CR-01: "nothing found" only ever "in what we checked".
    for (const w of f.why) if (/nothing found/i.test(w)) assert.match(w, /nothing found in what we checked/i, label + ': ' + f.id);
  }
  // Ids are unique, so the tiles count each row once.
  assert.equal(new Set(r.findings.map((f) => f.id)).size, r.findings.length, label + ': doubled finding id');
  const tiles = J.countTiles(r.findings);
  assert.equal(tiles.total, r.findings.length, label + ': tiles do not add up to the rows');
  // Every offer is one actions.js will list, and every row it names is in the scan.
  for (const f of r.findings.filter((x) => x.offers && x.offers.length)) {
    assert.equal(ACT.listActionsFor(f).length, f.offers.length, label + ': ' + f.id + ' has an offer actions.js would not show');
    for (const o of f.offers) {
      assert.deepEqual(f.actionIds.includes(o.actionId), true);
      for (const ref of o.rows) {
        assert.ok(A.actionsForCheck(ref.checkId).includes(o.actionId), label + ': ' + o.actionId + ' does not apply to ' + ref.checkId);
        assert.equal(A.findRow(checks, ref.checkId, ref.rowKey).ok, true, label + ': ' + f.id + ' points at a row that is not in the scan');
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The fixtures themselves
// ---------------------------------------------------------------------------

test('every fixture is a sound collector result and holds only made-up data', () => {
  for (const name of FIXTURE_FILES) {
    const o = load(name);
    assert.deepEqual(S.validateCollectorOutput(o), [], name);
    const text = JSON.stringify(o);
    for (const m of text.match(/[a-z0-9-]+(\.[a-z0-9-]+)+\.[a-z]{2,}/gi) || []) {
      if (/\.(exe|dll|txt|docx|scr|json)$/i.test(m) || /^\d/.test(m)) continue;
      assert.match(m, /\.example$/i, name + ': ' + m + ' is not an .example name');
    }
    assert.doesNotMatch(text, /@[a-z0-9-]+\./i, name + ': an email address');
  }
});

// ---------------------------------------------------------------------------
// The approved sample
// ---------------------------------------------------------------------------

test('the approved sample PC gives exactly the sample\'s rows in the three groups', () => {
  const r = judge('sample-pc');
  const sorted = (rows) => rows.map((x) => x.join(' | ')).sort();
  assert.deepEqual(sorted(rowsOf(r, 'security')), sorted([
    ['Defender told to ignore a folder', 'needs-decision'],
    ['Windows Update was paused for 5 weeks', 'needs-decision'],
    ['Remote Desktop is on', 'needs-decision'],
    ['Firewall, SmartScreen, tamper protection, antivirus still installed', 'clear'],
  ]));
  assert.deepEqual(sorted(rowsOf(r, 'damage')), sorted([
    ['Task Manager has been switched off', 'needs-decision'],
    ['No start-up password, no deleted accounts, no bulk file deletions, no devices disabled', 'clear'],
  ]));
  // "Files copied off this PC" in the sample comes from the remote tool's own log (stage 1), not from here.
  assert.deepEqual(sorted(rowsOf(r, 'accounts-network')), sorted([
    ['No new Windows accounts, no password changes', 'clear'],
    ['Sign-ins before Sat 12 Dec', 'could-not-check'],
  ]));
});

test('sample: the sentences, dates and offers', () => {
  const r = judge('sample-pc');
  const ex = r.findings.find((f) => f.title === 'Defender told to ignore a folder');
  assert.equal(ex.why[0], 'Added 10 Dec, 14:31, during the remote session.');
  assert.equal(ex.why[1], 'C:\\Users\\sam\\AppData\\Roaming\\svc');
  assert.equal(ex.when.timing, 'inside');
  assert.equal(ex.when.source, 'event-time');
  assert.equal(ex.duringSession, true);
  assert.deepEqual(ex.actionIds, ['remove-defender-exclusion']);
  assert.equal(ex.severity, 'action');
  assert.ok(ex.dates.some((x) => x.source === 'reg-key-lastwrite' && x.strength === 'weak'), 'the key time is kept, marked weak');

  const up = byId(r, 'change:update-paused');
  assert.equal(up.why[0], 'Paused 10 Dec, 14:33, during the remote session.');
  assert.equal(up.when.source, 'setting-value');
  assert.deepEqual(up.actionIds, ['resume-windows-update']);
  assert.equal(up.offers[0].rows.length, 6, 'every pause value is offered for one fix');

  const rdp = byId(r, 'change:remote-desktop');
  assert.equal(rdp.severity, 'info', 'on before the chosen date: not raised as the scammer\'s work');
  assert.equal(rdp.when.timing, 'before');
  assert.deepEqual(rdp.actionIds, ['switch-off-remote-desktop']);

  const tm = byId(r, 'change:lockin.task-manager');
  assert.equal(tm.when.timing, 'possibly-inside');
  assert.equal(tm.when.strength, 'weak');
  assert.match(tm.why[0], /changed on or after the chosen date \(last change 10 Dec, 14:35\)/);
  assert.doesNotMatch(allText(tm), /added at|set at/i);
  assert.equal(tm.why[1], 'It stops the customer seeing what is running.');
  assert.deepEqual(tm.actionIds, ['remove-lockin-policy']);

  const sec = byId(r, 'clear:security');
  assert.equal(sec.why[0], 'All as expected.');
  assert.equal(sec.why[1], 'Windows 11 25H2 is still getting security updates.');
  const dmg = byId(r, 'clear:damage');
  assert.equal(dmg.why[0], 'Recycle Bin and device list checked.');
  const acc = byId(r, 'clear:accounts-network');
  assert.equal(acc.why[0], 'Proxy, hosts file, DNS and browser extensions unchanged.');
  const log = byId(r, 'check:security-log');
  assert.equal(log.why[0], 'Windows\' security log only goes back to 12 Dec on this PC.');
  assert.deepEqual(log.checkIds.sort(), ['accounts.events', 'accounts.signins']);
  assert.ok(log.reasons.includes('coverage-short'));
  assert.equal(r.windows.status, 'supported');
});

test('sample: the times follow the PC\'s own clock', () => {
  const r = judge('sample-pc', { utcOffsetMinutes: 60 });
  assert.equal(r.findings.find((f) => f.title === 'Defender told to ignore a folder').why[0], 'Added 10 Dec, 15:31, during the remote session.');
  const noOffset = judge('sample-pc', { utcOffsetMinutes: null });
  assert.equal(noOffset.findings.find((f) => f.title === 'Defender told to ignore a folder').why[0], 'Added 10 Dec, 14:31 (UTC), during the remote session.');
});

test('a session that cannot be shown is not claimed', () => {
  const r = judge('sample-pc', { sessions: [] });
  const ex = r.findings.find((f) => f.title === 'Defender told to ignore a folder');
  assert.equal(ex.why[0], 'Added 10 Dec, 14:31.');
  assert.equal(ex.duringSession, null);
});

// ---------------------------------------------------------------------------
// Clean, half failed, work PC, Emsisoft, out of support
// ---------------------------------------------------------------------------

test('a clean PC gives one clear row per group and nothing else', () => {
  const r = judge('clean-pc');
  assert.deepEqual(r.findings.map((f) => f.id), ['clear:security', 'clear:damage', 'clear:accounts-network']);
  assert.equal(byId(r, 'clear:security').title, 'Firewall, SmartScreen, tamper protection, antivirus still installed');
  assert.deepEqual(r.checks, { all: 34, expected: 34, looked: 34 });
  assert.equal(r.facts.protectionOff, undefined);
  // Empty checks are worded "nothing found in what we checked", never on their own.
  assert.ok(byId(r, 'clear:accounts-network').why.some((w) => w === 'For the hosts file, Remote Desktop sign-ins, wiped logs and forwarded ports: nothing found in what we checked.'));
});

test('half the checks failed: never reads as clean, and each failed part is named', () => {
  const r = judge('half-failed');
  const failed = checksOf('half-failed').filter((c) => c.status !== 'ok' && c.status !== 'empty' || c.truncated);
  assert.ok(failed.length >= 15);
  for (const c of failed) {
    const row = byId(r, 'check:' + c.id);
    assert.equal(row.status, 'could-not-check', c.id);
  }
  // The clear rows claim only what came back sound.
  const sec = byId(r, 'clear:security');
  assert.doesNotMatch(sec.title, /Firewall|SmartScreen|tamper|antivirus/);
  for (const p of sec.parts) for (const id of p.checks) assert.ok(['ok', 'empty'].includes(checksOf('half-failed').find((c) => c.id === id).status), p.part);
  const dmg = byId(r, 'clear:damage');
  // CORRECTED in the fix-and-join step (logic ADV2-06): accounts.events stopped at one
  // item here, and only its event 4726 can show an account made and removed without a
  // folder, so "no deleted accounts" is no longer claimed.
  assert.equal(dmg.title, 'No bulk file deletions');
  assert.equal(dmg.why[0], 'Recycle Bin checked.');
  assert.doesNotMatch(allText(byId(r, 'clear:accounts-network')), /Proxy|hosts file|browser extensions|who is an administrator/);
  // The truncated check says so, in English.
  assert.match(byId(r, 'check:accounts.events').why.join(' '), /stopped at one item\./);
  // Through judge.js: the headline is not "nothing found".
  const scan = J.judgeScan({ checks: checksOf('half-failed'), expectedChecks: S.STAGE2_CHECK_IDS, sinceUtc: SINCE, scanUtc: SCAN, host: { utcOffsetMinutes: 0 } });
  assert.equal(scan.summary.headline, 'could-not-check');
  assert.notEqual(scan.reinstall.level, 'no-reason-found');
  assert.ok(scan.reinstall.reasons.some((x) => x.id === 'checks-could-not-run'));
});

test('a work PC: organisation policies are said to be set by an organisation, never as the scammer\'s work', () => {
  const r = judge('work-pc');
  assert.equal(r.organisation, true);
  const org = r.findings.filter((f) => f.organisation);
  assert.ok(org.length >= 6, 'policy findings are marked as the organisation\'s');
  for (const f of org) {
    assert.match(f.title, /\(set by an organisation\)$/);
    assert.equal(f.severity, 'info');
    assert.deepEqual(f.reinstall, []);
    assert.ok(f.why.some((w) => /organisation looks after/.test(w)));
  }
  for (const f of r.findings) assert.doesNotMatch(allText(f), /scam/i);
  // CORRECTED in the fix-and-join step (logic ADV2-04): a value dated inside the chosen
  // period is never put down to an organisation, even on a work PC. The extension a
  // policy forces, installed on 10 Dec, is therefore a finding of its own.
  assert.deepEqual(r.findings.filter((f) => f.kind === 'change' && f.severity !== 'info').map((f) => f.id.split(':').slice(0, 2).join(':')), ['change:extension']);
  assert.equal(r.facts.protectionOff, undefined, 'an organisation\'s exclusion does not count as protection switched off');
  assert.equal(r.facts.standardUser, true, 'the work account is not in Administrators (matched by SID)');
  // CORRECTED in the fix-and-join step (logic ADV2-04): a work or school account alone is
  // NOT enough to tell (anyone in a family can sign in with a school account); only the
  // technician's "used for work" answer is. No collector reads a domain or Entra join yet.
  const viaEntra = JS.judgeSettings({ checks: checksOf('work-pc'), sinceUtc: SINCE, scanUtc: SCAN, utcOffsetMinutes: 0 });
  assert.equal(viaEntra.organisation, false);
  // The same policies on a home PC are not excused.
  const home = JS.judgeSettings({ checks: load('settings-work-pc').checks.concat(load('accounts-clean-pc').checks), sinceUtc: SINCE, scanUtc: SCAN, utcOffsetMinutes: 0 });
  assert.equal(home.organisation, false);
  assert.ok(home.findings.some((f) => f.kind === 'change' && f.severity === 'action' && !f.organisation));
});

test('Emsisoft in place of Defender is not a finding, nor are the exclusions it makes for itself', () => {
  const r = judge('emsisoft');
  assert.deepEqual(r.findings.map((f) => f.id), ['clear:security', 'clear:damage', 'clear:accounts-network']);
  const sec = byId(r, 'clear:security');
  assert.equal(sec.title, 'Firewall, SmartScreen, Emsisoft Anti-Malware in place of Defender, antivirus still installed');
  assert.ok(sec.why.includes('2 exclusions in Defender belong to installed security software, which adds them for itself.'));
  // The same Defender state with nothing in its place IS a finding.
  const alone = checksOf('emsisoft').map((c) => (c.id === 'settings.antivirus' ? Object.assign({}, c, { rows: c.rows.slice(0, 1) }) : c));
  const bare = JS.judgeSettings({ checks: alone.map((c) => (c.id === 'settings.defender' ? Object.assign({}, c, { rows: [Object.assign({}, c.rows[0], { runningMode: 'Normal' })] }) : c)), sinceUtc: SINCE, scanUtc: SCAN });
  assert.ok(bare.findings.some((f) => f.id === 'change:defender-off'));
  assert.equal(bare.facts.protectionOff, true);
});

test('out-of-support Windows: the sentence comes from the table, and reinstall is offered with the right advice', () => {
  const r = judge('out-of-support');
  const f = byId(r, 'change:windows-support');
  assert.equal(f.title, 'This version of Windows no longer gets security updates');
  assert.equal(f.why[0], 'This version of Windows stopped getting security updates on 13 October 2026.');
  assert.deepEqual(f.reinstall, ['windows-out-of-support']);
  assert.equal(r.windows.status, 'ended');
  assert.ok(!byId(r, 'clear:security').why.some((w) => /security updates/.test(w)), 'the clear row does not claim updates');
  assert.match(JS.REINSTALL_REASONS_STAGE2['windows-out-of-support'].note, /Reinstalling the same version would not fix that/);
});

// ---------------------------------------------------------------------------
// The Windows support table (CR-05)
// ---------------------------------------------------------------------------

test('windows-support.json: every row is dated, sourced and in order', () => {
  assert.match(SUPPORT.checkedOn, /^\d{4}-\d{2}-\d{2}$/);
  const names = Object.values(SUPPORT.sources).map((x) => x.title.split(/ \(| \|/)[0]);
  for (const v of SUPPORT.versions) {
    assert.ok([10, 11].includes(v.windows), JSON.stringify(v));
    assert.ok(Number.isInteger(v.build) && v.build >= 10240, JSON.stringify(v));
    assert.match(v.endOfUpdates, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(typeof v.source === 'string' && names.some((n) => v.source.includes(n)), v.version + ': its source names none of the pages in sources: ' + v.source);
  }
  for (const src of Object.values(SUPPORT.sources)) assert.match(src.url, /^https:\/\/(learn|www)\.microsoft\.com\//, src.title);
  assert.equal(new Set(SUPPORT.versions.map((v) => v.windows + ':' + v.build)).size, SUPPORT.versions.length, 'a build is in the table twice');
});

test('windowsSupport: supported, ended, ESU only, and "could not tell"', () => {
  const W = (o) => Object.assign({ build: 26200, editionId: 'Core' }, o);
  assert.equal(JS.windowsSupport(W(), SCAN).sentence, 'Windows 11 25H2 is still getting security updates.');
  assert.equal(JS.windowsSupport(W({ editionId: 'Professional' }), SCAN).status, 'supported');
  const ended = JS.windowsSupport(W({ build: 26100 }), SCAN);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.sentence, 'This version of Windows stopped getting security updates on 13 October 2026.');
  // The last day still counts.
  assert.equal(JS.windowsSupport(W({ build: 26100 }), '2026-10-13T20:00:00Z').status, 'supported');
  const esu = JS.windowsSupport(W({ build: 19045 }), SCAN);
  assert.equal(esu.status, 'esu-only');
  assert.equal(esu.esuUntil, '2027-10-12');
  assert.match(esu.sentence, /we could not tell from this PC whether it is/);
  assert.equal(JS.windowsSupport(W({ build: 19045 }), '2027-10-13T12:00:00Z').status, 'ended');
  assert.equal(JS.windowsSupport(W({ build: 19044 }), SCAN).sentence, 'This version of Windows stopped getting security updates on 13 June 2023.');
  for (const odd of [W({ build: 26999 }), W({ editionId: 'Enterprise' }), W({ editionId: null }), W({ build: 9600 }), { build: null }, null]) {
    const s = JS.windowsSupport(odd, SCAN);
    assert.equal(s.status, 'unknown', JSON.stringify(odd));
    assert.match(s.sentence, /could not tell/, JSON.stringify(odd));
    assert.doesNotMatch(s.sentence, /still getting/);
  }
});

test('a build not in the table gives a "could not check" row, never a clear one', () => {
  const checks = checksOf('clean-pc').map((c) => (c.id === 'settings.windows' ? Object.assign({}, c, { rows: [Object.assign({}, c.rows[0], { build: 26999 })] }) : c));
  const r = JS.judgeSettings({ checks, sinceUtc: SINCE, scanUtc: SCAN });
  const row = byId(r, 'check:windows-support');
  assert.equal(row.status, 'could-not-check');
  assert.match(row.why[0], /not in our table/);
  assert.ok(!byId(r, 'clear:security').why.some((w) => /security updates/.test(w)));
  const esu = JS.judgeSettings({ checks: checks.map((c) => (c.id === 'settings.windows' ? Object.assign({}, c, { rows: [Object.assign({}, c.rows[0], { build: 19045 })] }) : c)), sinceUtc: SINCE, scanUtc: SCAN });
  const f = byId(esu, 'change:windows-support');
  assert.equal(f.severity, 'ask');
  assert.deepEqual(f.reinstall, []);
});

// ---------------------------------------------------------------------------
// Rules not in the fixtures
// ---------------------------------------------------------------------------

// Changes the clean PC by check id: { 'settings.x': (rows) => rows }.
function cleanWith(changes, extra) {
  const checks = checksOf('clean-pc').map((c) => {
    if (!changes[c.id]) return c;
    const rows = changes[c.id](X.clone(c.rows));
    return Object.assign({}, c, { rows, status: rows.length ? 'ok' : 'empty' });
  });
  for (const c of checks) assert.deepEqual(S.validateCheck(c), [], c.id);
  const r = JS.judgeSettings(Object.assign({ checks, sinceUtc: SINCE, scanUtc: SCAN, utcOffsetMinutes: 0, sessions: [SESSION] }, extra || {}));
  invariants(r, 'cleanWith', checks);
  return r;
}
const setRow = (id, scope, values) => (rows) => rows.map((r) => (r.settingId === id && (!scope || r.scope === scope) ? Object.assign(r, { present: true, textCut: false }, values) : r));
const T = (utc, source) => [{ utc, source: source || 'reg-key-lastwrite' }];

test('a new hidden administrator account: needs a decision, offers switching it off, and recommends a reinstall', () => {
  const NEW = 'S-1-5-21-1111111111-2222222222-3333333333-1005';
  const r = cleanWith({
    'accounts.local': (rows) => rows.concat([{ sid: NEW, name: 'Support', accountExists: true, enabled: true, source: 'local', passwordRequired: true, hiddenFromSignIn: true, hasProfile: false, profilePath: null, isChosen: false, isRunningAs: false, dates: T('2026-12-10T14:15:00Z', 'password-set') }]),
    'accounts.groups': (rows) => rows.concat([{ groupSid: 'S-1-5-32-544', memberSid: NEW, memberName: 'DESKTOP-7Q2K\\Support', memberKind: 'user', resolved: true }]),
    'accounts.events': () => [
      { eventId: 4720, targetSid: NEW, targetName: 'Support', subjectSid: X.SID, subjectName: 'Sam Carter', groupSid: null, memberSid: null, dates: T('2026-12-10T14:14:50Z', 'event-time') },
      { eventId: 4732, targetSid: null, targetName: 'Administrators', subjectSid: X.SID, subjectName: 'Sam Carter', groupSid: 'S-1-5-32-544', memberSid: NEW, dates: T('2026-12-10T14:15:10Z', 'event-time') },
    ],
  });
  const f = byId(r, 'change:account:' + NEW);
  assert.equal(f.title, 'A new administrator account: Support');
  assert.equal(f.why[0], 'Made 10 Dec, 14:14, during the remote session.');
  assert.ok(f.why.includes('It does not appear on the sign-in screen.'));
  assert.deepEqual(f.actionIds, ['disable-account']);
  assert.deepEqual(f.reinstall, ['new-or-hidden-admin-account']);
  assert.ok(!r.findings.some((x) => x.id === 'clear:accounts-network' && /No new Windows accounts/.test(x.title)), 'the clear row no longer claims "no new accounts"');
  // The new account's first password is not a second finding.
  assert.ok(!r.findings.some((x) => x.id === 'change:password:' + NEW));
});

test('the chosen account and the account the scan runs as are never offered for switching off; built-in accounts are never "new"', () => {
  const r = cleanWith({
    'accounts.local': (rows) => rows.map((a) => Object.assign(a, { hiddenFromSignIn: true })),
  });
  for (const f of r.findings.filter((x) => x.id.startsWith('change:account:'))) {
    assert.deepEqual(f.actionIds, [], f.id);
    assert.ok(!/-50[0134]$/.test(f.id), 'built-in account raised: ' + f.id);
  }
});

test('a password change, by moment or by event, is a finding; one before the chosen date is not', () => {
  const r = cleanWith({ 'accounts.local': (rows) => { rows[0].dates = rows[0].dates.map((x) => (x.source === 'password-set' ? { utc: '2026-12-10T14:50:00Z', source: 'password-set' } : x)); return rows; } });
  const f = byId(r, 'change:password:' + X.SID);
  assert.equal(f.title, 'The password for Sam Carter was changed');
  assert.match(f.why[0], /^Changed 10 Dec, 14:50, during the remote session\./);
  assert.ok(!r.findings.some((x) => x.id === 'clear:accounts-network' && /password/.test(x.title)));
  // ...but not when the change is this job's own (after the job began).
  const own = cleanWith({ 'accounts.local': (rows) => { rows[0].dates = rows[0].dates.map((x) => (x.source === 'password-set' ? { utc: '2026-12-20T10:10:00Z', source: 'password-set' } : x)); return rows; } }, { jobStartUtc: '2026-12-20T10:00:00Z' });
  assert.ok(!own.findings.some((x) => x.id === 'change:password:' + X.SID));
});

test('security logs cleared in the period: a finding, the logs-cleared reason and fact', () => {
  const r = cleanWith({ 'accounts.logscleared': () => [X.clone(X.SAMPLE.logCleared)] });
  const f = byId(r, 'change:logs-cleared');
  assert.equal(f.title, 'Windows\' Security log was wiped');
  assert.deepEqual(f.reinstall, ['logs-cleared']);
  assert.equal(r.facts.logsCleared, true);
  // Cleared before the chosen date: no finding, but the clear row says so.
  const old = cleanWith({ 'accounts.logscleared': () => [Object.assign(X.clone(X.SAMPLE.logCleared), { dates: T('2026-10-01T09:00:00Z', 'event-time') })] });
  assert.ok(!old.findings.some((x) => x.id === 'change:logs-cleared'));
  assert.ok(byId(old, 'clear:accounts-network').why.some((w) => /last wiped before the chosen date, on 1 Oct/.test(w)));
});

test('a debugger on Task Manager or a replaced shell recommends a reinstall; Process Explorer\'s own swap does not', () => {
  const r = cleanWith({ 'settings.blockedtools': () => [X.clone(X.SAMPLE.blockedTool)] });
  const f = r.findings.find((x) => x.id.startsWith('change:blocked:'));
  assert.equal(f.title, 'taskmgr.exe is set to start something else');
  assert.deepEqual(f.reinstall, ['debugger-or-shell-replaced']);
  // CORRECTED in the fix-and-join step (logic ADV2-08): Process Explorer's swap is let
  // through only from a folder that needs an administrator to write to. C:\Tools does
  // not, so it is raised; from Program Files it is not.
  const pe = cleanWith({ 'settings.blockedtools': () => [Object.assign(X.clone(X.SAMPLE.blockedTool), { command: '"C:\\Program Files\\Sysinternals\\procexp64.exe"' })] });
  assert.ok(!pe.findings.some((x) => x.id.startsWith('change:blocked:')));
  const tools = cleanWith({ 'settings.blockedtools': () => [Object.assign(X.clone(X.SAMPLE.blockedTool), { command: '"C:\\Tools\\procexp64.exe"' })] });
  assert.ok(tools.findings.some((x) => x.id.startsWith('change:blocked:')));
  const sh = cleanWith({ 'settings.winlogon': setRow('winlogon.shell', null, { valueKind: 'string', text: 'explorer.exe, C:\\ProgramData\\svc\\run.exe', dates: T('2026-12-10T14:20:00Z') }) });
  assert.deepEqual(byId(sh, 'change:winlogon.shell').reinstall, ['debugger-or-shell-replaced']);
});

test('an exclusion over a folder that holds an unidentified program recommends a reinstall; an exclusion alone sets protectionOff', () => {
  const ex = { kind: 'path', source: 'preference', value: 'C:\\Users\\sam\\AppData\\Roaming\\svc', dates: T('2026-12-10T14:31:04Z') };
  const programs = [{ id: 'program:svc', kind: 'new-program', status: 'needs-decision', path: 'C:\\Users\\sam\\AppData\\Roaming\\svc\\svchost32.exe', signature: { status: 'NotSigned' } }];
  const r = cleanWith({ 'settings.exclusions': () => [ex] }, { programs });
  const f = r.findings.find((x) => x.id.startsWith('change:exclusion:'));
  assert.deepEqual(f.reinstall, ['exclusion-holds-unknown-program']);
  assert.ok(f.why.some((w) => /It holds svchost32\.exe, a new program found by this check\./.test(w)));
  assert.equal(r.facts.protectionOff, true);
  const alone = cleanWith({ 'settings.exclusions': () => [ex] });
  assert.deepEqual(alone.findings.find((x) => x.id.startsWith('change:exclusion:')).reinstall, []);
  // A signed program in it is not "unidentified".
  const signed = cleanWith({ 'settings.exclusions': () => [ex] }, { programs: [Object.assign({}, programs[0], { signature: { status: 'Valid' } })] });
  assert.deepEqual(signed.findings.find((x) => x.id.startsWith('change:exclusion:')).reinstall, []);
});

test('a remote tool allowed to run in safe mode, and boot changes, raise deep-persistence', () => {
  const r = cleanWith({ 'settings.safeboot': (rows) => rows.concat([X.clone(X.SAMPLE.safeBootEntry)]) });
  const f = r.findings.find((x) => x.id.startsWith('change:safeboot:'));
  assert.equal(f.title, 'SupremoService is allowed to run in safe mode');
  assert.deepEqual(f.reinstall, ['deep-persistence']);
  const b = cleanWith({ 'settings.boot': (rows) => [Object.assign(rows[0], { safeBoot: 'Network' })] });
  assert.deepEqual(byId(b, 'change:boot.safeboot').reinstall, ['deep-persistence']);
});

test('Smart App Control and S mode are not findings unless their key changed in the period, and then only a question with no fix', () => {
  assert.ok(!judge('clean-pc').findings.some((f) => f.id === 'change:smart-app-control'), 'off, as on most PCs');
  const r = cleanWith({ 'settings.windows': (rows) => [Object.assign(rows[0], { dates: T('2026-12-10T14:25:00Z') })] });
  const f = byId(r, 'change:smart-app-control');
  assert.equal(f.severity, 'ask');
  assert.deepEqual(f.offers, []);
  assert.match(f.why.join(' '), /cannot be switched back on from here/);
  const sMode = cleanWith({ 'settings.windows': (rows) => [Object.assign(rows[0], { sMode: true, smartAppControl: 'enforce' })] });
  assert.ok(!sMode.findings.some((x) => x.kind === 'change'));
});

test('Remote Desktop switched on in the period on a Pro PC is raised; on Home it is a question', () => {
  const on = (edition) => cleanWith({
    'settings.windows': (rows) => [Object.assign(rows[0], { editionId: edition })],
    'settings.remote': setRow('rdp.deny-connections', null, { valueKind: 'dword', number: 0, dates: T('2026-12-10T14:40:00Z') }),
  });
  const pro = byId(on('Professional'), 'change:remote-desktop');
  assert.equal(pro.severity, 'action', 'on a Pro PC and its key changed in the period');
  assert.equal(pro.when.timing, 'possibly-inside');
  assert.equal(byId(on('Core'), 'change:remote-desktop').severity, 'ask');
});

test('the auto-logon password is reported as present or not, never as its value', () => {
  const CANARY = 'Canary-Value-7Q2K';
  const r = cleanWith({
    'accounts.autologon': (rows) => setRow('autologon.password', null, { valueKind: 'string', text: null, dates: T('2026-12-10T14:30:00Z') })(
      setRow('autologon.user', null, { valueKind: 'string', text: 'Sam Carter', dates: T('2026-12-10T14:30:00Z') })(
        setRow('autologon.enabled', null, { valueKind: 'string', text: '1', dates: T('2026-12-10T14:30:00Z') })(rows))),
  });
  const f = byId(r, 'change:autologon');
  assert.ok(f.why.includes('A password for it is stored in plain text in the registry.'));
  assert.doesNotMatch(JSON.stringify(r), new RegExp(CANARY));
  assert.equal(S.SETTINGS['autologon.password'].secret, true, 'the contract keeps the value in PowerShell');
});

test('hosts lines, proxies, port forwarding and DNS: findings with the fix the table allows', () => {
  const r = cleanWith({
    'accounts.hosts': () => [X.clone(X.SAMPLE.hostsLine)],
    'accounts.portproxy': () => [X.clone(X.SAMPLE.portProxy)],
    'accounts.dns': () => [X.clone(X.SAMPLE.dnsServer)],
    'accounts.proxy': (rows) => setRow('proxy.server', 'profile', { valueKind: 'string', text: '203.0.113.5:8080', dates: T('2026-12-10T14:17:00Z') })(
      setRow('proxy.enable', 'profile', { valueKind: 'dword', number: 1, dates: T('2026-12-10T14:17:00Z') })(rows)),
  });
  const host = r.findings.find((f) => f.id.startsWith('change:hosts:'));
  assert.equal(host.title, 'The hosts file sends www.bank.example somewhere else');
  assert.match(host.why[1], /changed on or after the chosen date \(last change 10 Dec, 14:18\), but not necessarily this line/);
  assert.deepEqual(host.actionIds, ['remove-hosts-line']);
  assert.deepEqual(r.findings.find((f) => f.id.startsWith('change:portproxy:')).actionIds, ['remove-port-proxy']);
  assert.deepEqual(byId(r, 'change:proxy:profile').actionIds, ['remove-proxy']);
  assert.equal(r.findings.find((f) => f.id.startsWith('change:dns:')).severity, 'ask');
  // A well-known name server set by hand is someone's choice, not a finding.
  const pub = cleanWith({ 'accounts.dns': () => [Object.assign(X.clone(X.SAMPLE.dnsServer), { staticServers: ['1.1.1.1'] })] });
  assert.ok(!pub.findings.some((f) => f.id.startsWith('change:dns:')));
});

test('a bulk deletion is 20 items within an hour; a few deletions are not', () => {
  const item = (i, at) => Object.assign(X.clone(X.SAMPLE.recycled), { recordName: '$I' + String(i).padStart(6, '0') + '.docx', dates: T(at, 'recycle-deleted') });
  const many = Array.from({ length: 24 }, (_, i) => item(i, '2026-12-10T15:' + String(10 + i).padStart(2, '0') + ':00Z'));
  const r = cleanWith({ 'settings.recyclebin': () => many });
  const f = byId(r, 'change:recycle-bulk');
  assert.equal(f.title, '24 files and folders were deleted at once');
  // Review ADV2-24: "Deleted from 10 Dec" was not a sentence; the wording now says what was deleted.
  assert.match(f.why[0], /^Items were deleted from 10 Dec, 15:10, during the remote session\./);
  assert.ok(!r.findings.some((x) => x.id === 'clear:damage' && /no bulk file deletions/.test(x.title)));
  const few = cleanWith({ 'settings.recyclebin': () => many.slice(0, 5) });
  assert.ok(!few.findings.some((x) => x.id === 'change:recycle-bulk'));
});

test('an antivirus removed in the period is a finding; Defender itself is not', () => {
  const r = cleanWith({ 'settings.antivirushistory': () => [Object.assign(X.clone(X.SAMPLE.securityProductHistory), { productName: 'Example Antivirus Plus' })] });
  const f = r.findings.find((x) => x.id.startsWith('change:antivirus-removed:'));
  assert.equal(f.title, 'Example Antivirus Plus is no longer installed');
  assert.match(f.why[0], /Windows last heard from it on 10 Dec, 14:20\./);
  const def = cleanWith({ 'settings.antivirushistory': () => [Object.assign(X.clone(X.SAMPLE.securityProductHistory), { productName: 'Windows Defender' })] });
  assert.ok(!def.findings.some((x) => x.id.startsWith('change:antivirus-removed:')));
});

test('a doubled, malformed or missing check is a "could not check" row', () => {
  const base = checksOf('clean-pc');
  const doubled = JS.judgeSettings({ checks: base.concat([base.find((c) => c.id === 'settings.firewall')]), sinceUtc: SINCE, scanUtc: SCAN });
  assert.equal(byId(doubled, 'check:settings.firewall').status, 'could-not-check');
  assert.doesNotMatch(byId(doubled, 'clear:security').title, /Firewall/);
  const bad = JS.judgeSettings({ checks: base.map((c) => (c.id === 'settings.uac' ? Object.assign({}, c, { rows: [{ nonsense: true }] }) : c)), sinceUtc: SINCE, scanUtc: SCAN });
  assert.equal(byId(bad, 'check:settings.uac').errorCode, 'malformed-output');
  const missing = JS.judgeSettings({ checks: base.filter((c) => c.id !== 'accounts.hosts'), sinceUtc: SINCE, scanUtc: SCAN });
  assert.deepEqual(byId(missing, 'check:accounts.hosts').reasons, ['missing']);
  // With no second-stage check at all, nothing is added.
  const none = JS.judgeSettings({ checks: [], sinceUtc: SINCE, scanUtc: SCAN });
  assert.deepEqual(none.findings, []);
  assert.equal(none.checks.expected, 0);
  // Naming a stage-2 check expects it.
  const named = JS.judgeSettings({ checks: [], expectedChecks: ['settings.firewall'], sinceUtc: SINCE, scanUtc: SCAN });
  assert.deepEqual(named.findings.map((f) => f.id), ['check:settings.firewall']);
});

test('other coverage-short checks say how far back their record goes', () => {
  const checks = checksOf('clean-pc').map((c) => (c.id === 'settings.devices' ? Object.assign({}, c, { coverageFrom: '2026-12-15T06:00:00Z' }) : c));
  const r = JS.judgeSettings({ checks, sinceUtc: SINCE, scanUtc: SCAN, utcOffsetMinutes: 0 });
  const row = byId(r, 'check:settings.devices');
  assert.equal(row.title, 'Devices switched off or removed before Tue 15 Dec');
  assert.equal(row.why[0], 'The device log only goes back to 15 Dec on this PC.');
  assert.doesNotMatch(byId(r, 'clear:damage').title, /devices/);
});

// ---------------------------------------------------------------------------
// Reinstall reasons and facts
// ---------------------------------------------------------------------------

test('the new reinstall reasons are documented in the contract\'s style and do not change the contract\'s tables', () => {
  for (const [id, def] of Object.entries(JS.REINSTALL_REASONS_STAGE2)) {
    assert.match(id, /^[a-z][a-z-]+$/);
    assert.ok(S.REINSTALL_LEVELS.includes(def.level), id);
    assert.ok(typeof def.note === 'string' && def.note.endsWith('.'), id);
    assert.ok(!Object.prototype.hasOwnProperty.call(S.REINSTALL_REASONS, id), id + ' clashes with the contract');
  }
  assert.ok(Object.isFrozen(JS.REINSTALL_REASONS_STAGE2) && Object.isFrozen(JS.REINSTALL_THRESHOLDS_STAGE2));
  assert.equal(J.REINSTALL_REASONS, S.REINSTALL_REASONS);
  assert.equal(JS.REINSTALL_REASONS_STAGE2['new-or-hidden-admin-account'].level, 'recommend');
  assert.equal(JS.REINSTALL_REASONS_STAGE2['windows-out-of-support'].level, 'offer');
});

test('reinstallReasons: organisation findings never count; thresholds switch reasons off', () => {
  const f = (id, reasons, extra) => Object.assign({ id, kind: 'change', title: id, reinstall: reasons, organisation: false }, extra || {});
  const list = [f('change:a', ['debugger-or-shell-replaced']), f('change:b', ['windows-out-of-support']), f('change:c', ['new-or-hidden-admin-account'], { organisation: true })];
  assert.deepEqual(JS.reinstallReasons(list).map((r) => r.id).sort(), ['debugger-or-shell-replaced', 'windows-out-of-support']);
  assert.deepEqual(JS.reinstallReasons(list, { windowsOutOfSupportCounts: false }).map((r) => r.id), ['debugger-or-shell-replaced']);
  assert.deepEqual(JS.reinstallReasons(list, { organisationCounts: true }).map((r) => r.id).sort(), ['debugger-or-shell-replaced', 'new-or-hidden-admin-account', 'windows-out-of-support']);
});

test('mergeFacts: the answer that raises the advice wins; an unknown is filled from the other side', () => {
  assert.deepEqual(JS.mergeFacts({ logsCleared: true }, { logsCleared: false }), { logsCleared: true });
  assert.deepEqual(JS.mergeFacts({ logsCleared: false }, { logsCleared: true }), { logsCleared: true });
  assert.deepEqual(JS.mergeFacts({ standardUser: false }, { standardUser: true }), { standardUser: false });
  assert.deepEqual(JS.mergeFacts({ standardUser: true }, { standardUser: null }), { standardUser: true });
  assert.deepEqual(JS.mergeFacts({}, { malwareFound: true, dateUncertain: null }), { malwareFound: true, dateUncertain: null });
  assert.deepEqual(JS.mergeFacts(null, undefined), {});
});

test('admin approval is only judged when the job\'s start is known', () => {
  const consent = { eventId: 4624, logonType: 2, targetSid: X.SID, targetName: 'Sam Carter', address: '-', workstation: 'DESKTOP-7Q2K', processName: 'C:\\Windows\\System32\\consent.exe', elevated: true, dates: T('2026-12-10T14:26:00Z', 'event-time') };
  const r = cleanWith({ 'accounts.signins': (rows) => rows.concat([consent]) }, { jobStartUtc: '2026-12-20T10:00:00Z' });
  assert.equal(r.facts.adminApprovalSeen, true);
  const none = cleanWith({}, { jobStartUtc: '2026-12-20T10:00:00Z' });
  assert.equal(none.facts.adminApprovalSeen, false);
  const noStart = cleanWith({ 'accounts.signins': (rows) => rows.concat([consent]) });
  assert.equal(noStart.facts.adminApprovalSeen, undefined);
});

// ---------------------------------------------------------------------------
// Through judge.js
// ---------------------------------------------------------------------------

test('judgeScan: the second-stage rows join the first stage\'s, the tiles still count every row', () => {
  const stage1 = load('case-supremo-helpline');
  for (const pc of Object.keys(PCS)) {
    const extra = PCS[pc][2] || {};
    const r = J.judgeScan(Object.assign({}, stage1.input, { checks: stage1.checks.concat(checksOf(pc)), sinceUtc: SINCE, scanUtc: SCAN }, extra));
    assert.equal(r.counts.total, r.findings.length, pc);
    const sum = S.FINDING_STATUSES.reduce((n, s) => n + r.counts[s], 0);
    assert.equal(sum, r.findings.length, pc);
    assert.equal(r.checks.all, S.ALL_CHECK_IDS.length, pc);
    assert.equal(r.checks.expected, S.ALL_CHECK_IDS.length, pc);
    for (const g of JS.GROUPS) assert.ok(r.findings.some((f) => f.group === g), pc + ': nothing in ' + g);
    for (const reason of r.reinstall.reasons) assert.ok(S.REINSTALL_REASONS[reason.id] || JS.REINSTALL_REASONS_STAGE2[reason.id], pc + ': ' + reason.id);
    // The first stage's own rows are unchanged in number.
    const alone = J.judgeScan(Object.assign({}, stage1.input, { checks: stage1.checks, sinceUtc: SINCE, scanUtc: SCAN }));
    assert.equal(r.findings.filter((f) => !JS.GROUPS.includes(f.group)).length, alone.findings.length, pc);
  }
});

test('judgeScan: the new reasons reach the advice, and lowering it still needs a typed reason', () => {
  const r = J.judgeScan({ checks: checksOf('out-of-support'), expectedChecks: S.STAGE2_CHECK_IDS, sinceUtc: SINCE, scanUtc: SCAN, host: { utcOffsetMinutes: 0 } });
  const reason = r.reinstall.reasons.find((x) => x.id === 'windows-out-of-support');
  assert.ok(reason, 'windows-out-of-support is a reason');
  assert.equal(reason.level, 'offer');
  assert.equal(reason.text, JS.REINSTALL_REASONS_STAGE2['windows-out-of-support'].note);
  assert.deepEqual(reason.findingIds, ['change:windows-support']);
  assert.equal(r.reinstall.level, 'offer');
  assert.equal(J.overrideReinstall(r.reinstall, { level: 'no-reason-found' }).ok, false);
  assert.equal(J.overrideReinstall(r.reinstall, { level: 'recommend' }).ok, true);
  assert.equal(J.overrideReinstall(r.reinstall, { level: 'no-reason-found', reason: 'Customer is buying a new PC this week.' }).ok, true);

  const NEW = 'S-1-5-21-1111111111-2222222222-3333333333-1005';
  const checks = checksOf('clean-pc').map((c) => {
    if (c.id === 'accounts.local') return Object.assign({}, c, { rows: c.rows.concat([{ sid: NEW, name: 'Support', accountExists: true, enabled: true, source: 'local', passwordRequired: true, hiddenFromSignIn: true, hasProfile: false, profilePath: null, isChosen: false, isRunningAs: false, dates: [] }]) });
    if (c.id === 'accounts.groups') return Object.assign({}, c, { rows: c.rows.concat([{ groupSid: 'S-1-5-32-544', memberSid: NEW, memberName: 'DESKTOP-7Q2K\\Support', memberKind: 'user', resolved: true }]) });
    return c;
  });
  const hid = J.judgeScan({ checks, expectedChecks: S.STAGE2_CHECK_IDS, sinceUtc: SINCE, scanUtc: SCAN });
  assert.equal(hid.reinstall.level, 'recommend');
  assert.ok(hid.reinstall.reasons.some((x) => x.id === 'new-or-hidden-admin-account'));
});

test('judgeScan without second-stage checks is unchanged', () => {
  const stage1 = load('case-clean-pc');
  const r = J.judgeScan(Object.assign({}, stage1.input, { checks: stage1.checks }));
  // CORRECTED in the fix-and-join step (logic ADV2-11): "all" counts every check that
  // exists, so a first-stage-only run reads as part of a scan.
  assert.equal(r.checks.all, S.ALL_CHECK_IDS.length);
  assert.equal(r.checks.expected, S.CHECK_IDS.length);
  assert.ok(r.findings.every((f) => !JS.GROUPS.includes(f.group)));
});
