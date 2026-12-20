'use strict';

// Tests for src/main/scam/judge.js: checks -> findings, tiles, new programs,
// and the "should Windows be reinstalled?" advice.
// Run with: node --test test/scam/
//
// Two matchers are used. The STUB below is a small name table, so the rules
// in judge.js are tested without leaning on the real tool list. The REAL one
// (identify.js with rmm-db.json) is used on the fixtures as well, to show the
// two fit together.
//
// Everything here is made up: Sam Carter, DESKTOP-7Q2K, the IDs, the .example
// addresses. Nothing ran on Windows: the rows are written by hand to the
// shapes in schema.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../../src/main/scam/schema.js');
const J = require('../../src/main/scam/judge.js');

const FIXTURES = path.join(__dirname, 'fixtures');
const CASES = ['clean-pc', 'supremo-helpline', 'half-failed', 'strangers-syncro', 'nvda'];
const load = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'case-' + name + '.json'), 'utf8'));

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const SINCE = '2026-12-10T09:00:00Z';
const SCAN = '2026-12-20T10:30:00Z';
const HOST = { computerName: 'DESKTOP-7Q2K', utcOffsetMinutes: 0 };
const BEFORE = '2026-08-01T10:00:00Z';     // well before the chosen date
const INSIDE = '2026-12-10T14:00:00Z';     // on the day, after the chosen time

// ---------------------------------------------------------------------------
// The stub matcher
// ---------------------------------------------------------------------------

const TOOLS = {
  supremo: { name: 'Supremo', tier: 1, kind: 'remote-desktop' },
  anydesk: { name: 'AnyDesk', tier: 1, kind: 'remote-desktop' },
  syncro: { name: 'Syncro', tier: 3, kind: 'rmm-agent', ownerCheck: 'syncro' },
  splashtop: { name: 'Splashtop', tier: 1, kind: 'remote-desktop' },
  nvda: { name: 'NVDA', tier: 4, kind: 'accessibility' },
  zoom: { name: 'Zoom', tier: 4, kind: 'meeting-app' },
  'quick-assist': { name: 'Quick Assist', tier: 1, kind: 'windows-store-app' },
};
// Lower-case file name, service name or installed-programs name -> tool id.
const NAMES = {
  'supremo.exe': 'supremo', 'supremoservice.exe': 'supremo', supremoservice: 'supremo',
  'anydesk.exe': 'anydesk', anydesk: 'anydesk',
  'syncro.service.exe': 'syncro', 'syncro.overmind.service.exe': 'syncro', syncro: 'syncro', syncroovermind: 'syncro',
  'srservice.exe': 'splashtop', splashtopremoteservice: 'splashtop', 'splashtop streamer': 'splashtop',
  'nvda.exe': 'nvda', nvda: 'nvda',
  'zoom.exe': 'zoom',
  'quickassist.exe': 'quick-assist',
};
function stubMatcher(opts) {
  const o = opts || {};
  const hit = (key) => {
    const id = NAMES[String(key || '').toLowerCase()];
    if (!id) return null;
    const t = TOOLS[id];
    const level = (o.levels && o.levels[id]) || 'strong';
    const accessibility = t.kind === S.ACCESSIBILITY_KIND;
    const tier = S.TIERS[t.tier];
    const disguised = !!(o.disguised && o.disguised[id]);
    return {
      tool: id, name: t.name, tier: t.tier, kind: t.kind, level, reasons: ['stub'],
      remoteControl: tier.remoteControl && !accessibility, offerRemoval: tier.offerRemoval && !accessibility, accessibility,
      finding: level !== 'weak', disguised, claimsToBe: disguised ? 'Windows Update' : null, ownerCheck: t.ownerCheck || null, others: [],
    };
  };
  const leafOf = (p) => String(p || '').split(/[\\/]/).pop();
  return {
    identifyFile: (row) => hit(leafOf(row && (row.path || row.name))),
    identifyName: (name) => hit(leafOf(name)),
    identifyService: (row) => hit(row && row.name),
    identifyUninstall: (row) => hit(row && row.displayName),
    findTool: (id) => (TOOLS[id] ? Object.assign({ id }, TOOLS[id]) : null),
  };
}
const STUB = stubMatcher();
const MATCHERS = { 'real matcher': undefined, 'stub matcher': { matcher: STUB } };

// ---------------------------------------------------------------------------
// Row builders (the shapes in schema.js ROWS)
// ---------------------------------------------------------------------------

const d = (utc, source) => ({ utc, source });
const facts = (o) => Object.assign({ company: null, product: null, description: null, originalFilename: null, fileVersion: null, sigStatus: 'NotSigned', signerName: null, signerSubject: null, isOsBinary: false }, o || {});
const signed = (name) => ({ company: name, sigStatus: 'Valid', signerName: name, signerSubject: 'CN=' + name + ', O=' + name + ', C=GB' });
const MS = { company: 'Microsoft Corporation', product: 'Microsoft Windows Operating System', sigStatus: 'Valid', signerName: 'Microsoft Windows', signerSubject: 'CN=Microsoft Windows, O=Microsoft Corporation, L=Redmond, S=Washington, C=US', isOsBinary: true };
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
const syncroRow = (regView, dates, extra) => Object.assign({ regView, keyPath: regView === 'none' ? null : 'HKLM\\SOFTWARE\\WOW6432Node\\RepairTech\\Syncro', shopSubdomain: 'someone-else-example', hasUuid: true, serviceNames: ['Syncro', 'SyncroOvermind'], serviceRunning: true, dates }, extra || {});

const ok = (id, rows, coverageFrom) => ({ id, status: rows.length ? 'ok' : 'empty', rows, coverageFrom: coverageFrom || null, ms: 100, error: null });
const bad = (id, status, error, rows) => ({ id, status, rows: rows || [], coverageFrom: null, ms: 40, error });

const RUNKEY_U = 'HKU\\' + SID + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUNKEY_M = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run';
const DL = PROFILE + '\\Downloads\\';

// Five checks can never come back empty on a real PC (there is always a
// process, a service, an installed program, a run record). These ordinary
// rows stand in for "the rest of Windows" in every hand-written scan.
const BASE = {
  'quick.processes': [proc(4012, 'explorer.exe', 'C:\\Windows\\explorer.exe', 1, SID, MS)],
  'quick.services': [liveSvc('Spooler', 'Print Spooler', 2100, 'C:\\Windows\\System32\\spoolsv.exe')],
  'remote.uninstall': [unin('HKLM64', '7-Zip', '7-Zip 24.08 (x64)', 'Igor Pavlov', 'C:\\Program Files\\7-Zip', [d('2024-09-12T16:45:00Z', 'reg-key-lastwrite'), d('2024-09-12T16:44:30Z', 'folder-created')])],
  'remote.services': [svc('Spooler', 'Print Spooler', 'C:\\Windows\\System32\\spoolsv.exe', [d('2024-05-01T08:00:00Z', 'reg-key-lastwrite')])],
  'remote.prefetch': [pf('EXPLORER.EXE', '0A1B2C3D', '2026-10-01T07:30:00Z', '2026-12-20T08:01:20Z')],
};

/**
 * Run judgeScan over hand-written rows, added to the ordinary rows above.
 * Checks not named are empty and sound. Every check is validated against the
 * contract first, so a test can never pass by accident on rows the contract
 * would refuse.
 */
// The four checks whose contract defines a reach (coverageFrom) get one that
// goes back past the chosen date unless a test says otherwise: after review
// (FC-04) a reach that is not reported is "could not check", not "clear".
const COVERAGE = { 'remote.prefetch': '2026-10-01T07:30:00Z', 'newprog.services': '2026-09-15T06:00:00Z', 'newprog.prefetch': '2026-10-01T07:30:00Z', 'newprog.pca': '2026-11-01T00:00:00Z' };
// FIX-AND-JOIN: judge.js now counts every check that exists, first and second
// stage (logic ADV2-11), so a run of the sixteen first-stage checks alone is
// "part of a scan" and never gives "no reason found". These tests are about the
// first-stage rules, so the helpers hand in the 34 second-stage checks of the
// clean PC as well (STAGE2_CLEAN), with the chosen account left unmarked so
// that the tests' own facts still decide "standard user".
function stage2Clean() {
  const read = (n) => JSON.parse(fs.readFileSync(path.join(FIXTURES, n), 'utf8')).checks;
  const checks = JSON.parse(JSON.stringify(read('settings-clean-pc.json').concat(read('accounts-clean-pc.json'))));
  for (const c of checks) if (c.id === 'accounts.local') for (const r of c.rows) r.isChosen = false;
  return checks;
}
const STAGE2_CLEAN = stage2Clean();
const withStage2 = (checks) => checks.concat(JSON.parse(JSON.stringify(STAGE2_CLEAN)));
function scan(rows, extra, opts) {
  const o = opts || {};
  const cov = (id) => (o.coverage && Object.prototype.hasOwnProperty.call(o.coverage, id) ? o.coverage[id] : COVERAGE[id]);
  const checks = withStage2(S.CHECK_IDS.map((id) => (o.checks && o.checks[id]) || ok(id, (BASE[id] || []).concat((rows && rows[id]) || []), cov(id))));
  if (!o.allowInvalid) for (const c of checks) assert.deepEqual(S.validateCheck(c), [], 'the test\'s own rows for ' + c.id + ' do not match the contract');
  const deps = { matcher: o.matcher || STUB };
  if (o.thresholds) deps.reinstallThresholds = o.thresholds;
  const result = J.judgeScan(Object.assign({ checks, sinceUtc: SINCE, scanUtc: SCAN, host: HOST }, extra || {}), deps);
  invariants(result, 'scan');
  return result;
}
const find = (r, id) => r.findings.find((f) => f.id === id);
const need = (r, id) => { const f = find(r, id); assert.ok(f, 'no finding ' + id + ' among ' + r.findings.map((x) => x.id).join(', ')); return f; };
const ids = (r, status) => r.findings.filter((f) => !status || f.status === status).map((f) => f.id);
const text = (f) => [f.title].concat(f.why).join(' ');

/** What must hold for every result, whatever went in. */
function invariants(r, label) {
  const n = r.findings.length;
  const c = r.counts;
  // The five tiles are counted from the rows and add up to them.
  assert.deepEqual(Object.keys(c).sort(), S.FINDING_STATUSES.concat('total').sort(), label);
  assert.equal(c.total, n, label + ': total');
  assert.equal(S.FINDING_STATUSES.reduce((sum, s) => sum + c[s], 0), n, label + ': the five tiles add up to the rows');
  for (const s of S.FINDING_STATUSES) assert.equal(c[s], r.findings.filter((f) => f.status === s).length, label + ': tile ' + s);
  assert.deepEqual(J.countTiles(r.findings), c, label);

  const seen = new Set();
  for (const f of r.findings) {
    assert.ok(typeof f.id === 'string' && f.id && !seen.has(f.id), label + ': id ' + f.id + ' is unique');
    seen.add(f.id);
    assert.ok(S.FINDING_STATUSES.includes(f.status), label + ': status of ' + f.id);
    assert.ok(typeof f.title === 'string' && f.title, label + ': title of ' + f.id);
    assert.ok(Array.isArray(f.why) && f.why.length > 0 && f.why.every((w) => typeof w === 'string' && w.trim().length > 5), label + ': ' + f.id + ' says why');
    // FIX-AND-JOIN: the second-stage rows the helpers now hand in (judge-settings.js) have
    // their own shape and their own invariants (judge-settings.test.js); only the shared
    // ones are checked here.
    if (Array.isArray(f.checkIds) && f.checkIds.length > 0 && f.checkIds.every((id) => S.STAGE2_CHECK_IDS.includes(id))) continue;
    assert.ok(Array.isArray(f.checkIds) && f.checkIds.length > 0 && f.checkIds.every((id) => S.CHECK_IDS.includes(id)), label + ': ' + f.id + ' names its checks');
    assert.ok(Array.isArray(f.evidence), label);
    if (f.kind === 'check') {
      assert.equal(f.severity, null, label);
      assert.ok(f.status === 'clear' || f.status === 'could-not-check', label + ': a check row is clear or could-not-check');
      assert.equal(f.id, 'check:' + f.checkId, label);
      if (f.status === 'could-not-check') assert.ok(f.reasons.length > 0 && f.reason === f.reasons[0], label + ': ' + f.id + ' gives its reason');
    } else {
      assert.ok(S.SEVERITIES.includes(f.severity), label + ': severity of ' + f.id);
      assert.ok(['remote-tool', 'context-tool', 'new-program'].includes(f.kind), label);
      assert.notEqual(f.status, 'clear', label);
      assert.notEqual(f.status, 'could-not-check', label);
      assert.ok(['before', 'inside', 'unknown'].includes(f.firstSeen.timing), label);
    }
    if (f.kind === 'context-tool') {
      // Tier 4 and accessibility software: context only.
      assert.equal(f.offerRemoval, false, label + ': ' + f.id + ' is never offered for removal');
      assert.ok(!/remote[- ]control/i.test(text(f)), label + ': ' + f.id + ' is not called a remote-control program: ' + text(f));
    }
    if (f.kind === 'new-program') assert.equal(f.offerRemoval, false, label);
    if (f.kind === 'remote-tool' && f.owner.owner === 'ours') assert.equal(f.offerRemoval, false, label + ': our own tool is not offered for removal');
  }
  // At most one row per check, and a check that could not look ALWAYS has one.
  for (const id of S.CHECK_IDS) assert.ok(r.findings.filter((f) => f.kind === 'check' && f.checkId === id).length <= 1, label);
  // Rows come worst first.
  const order = ['needs-decision', 'could-not-check', 'left', 'fixed', 'clear'];
  const pos = r.findings.map((f) => order.indexOf(f.status));
  assert.deepEqual(pos, pos.slice().sort((a, b) => a - b), label + ': rows are in order');

  // The headline can never say "nothing found" while something is open or unchecked.
  assert.ok(['needs-decision', 'could-not-check', 'nothing-found'].includes(r.summary.headline), label);
  if (c['needs-decision'] > 0) assert.equal(r.summary.headline, 'needs-decision', label);
  else if (c['could-not-check'] > 0) assert.equal(r.summary.headline, 'could-not-check', label);
  else assert.equal(r.summary.headline, 'nothing-found', label);
  assert.ok(!/\bclean\b/i.test(r.summary.text), label + ': the summary never says "clean"');

  // Context entries (tier 4 that was already here) never read as remote control.
  for (const x of r.context) assert.ok(!/remote[- ]control/i.test(x.text) && ['context', 'accessibility'].includes(x.wording), label + ': ' + x.text);

  // The advice.
  assert.ok(S.REINSTALL_LEVELS.includes(r.reinstall.level), label);
  assert.equal(r.reinstall.text, J.REINSTALL_TEXT[r.reinstall.level], label);
  for (const reason of r.reinstall.reasons) {
    assert.ok(J.REINSTALL_REASONS[reason.id], label + ': reason ' + reason.id);
    assert.equal(reason.level, J.REINSTALL_REASONS[reason.id].level, label);
    // After review: every reason id is in the contract now, so nothing is "local".
    assert.ok(S.REINSTALL_REASONS[reason.id], label + ': reason ' + reason.id + ' is in the contract');
    assert.equal(Object.prototype.hasOwnProperty.call(reason, 'local'), false, label);
    for (const fid of reason.findingIds) assert.ok(seen.has(fid), label + ': reason ' + reason.id + ' points at a row');
  }
  if (r.reinstall.level === 'no-reason-found') {
    assert.equal(r.reinstall.reasons.length, 0, label);
    assert.ok(r.reinstall.grounds.every((g) => g.state === 'met' || g.state === 'not-applicable'), label);
  }

  // The timeline is tied to the rows and is in order.
  const times = r.timeline.entries.map((e) => Date.parse(e.utc));
  assert.ok(times.every((t) => Number.isFinite(t)), label);
  assert.deepEqual(times, times.slice().sort((a, b) => a - b), label + ': timeline in order');
  for (const e of r.timeline.entries.concat(r.timeline.undated)) assert.ok(seen.has(e.findingId), label + ': timeline entry belongs to a row');
  for (const s of r.sessions) assert.ok(Date.parse(s.startUtc) <= Date.parse(s.endUtc), label);
}

// ---------------------------------------------------------------------------
// 1. The fixtures
// ---------------------------------------------------------------------------

test('fixtures: each one is sound against the contract, has all sixteen checks, and is synthetic', () => {
  for (const name of CASES) {
    const fx = load(name);
    assert.ok(fx.about && fx.note && fx.input && fx.expect, name);
    assert.deepEqual(fx.checks.map((c) => c.id), S.CHECK_IDS, name + ': every check, once, in order');
    for (const c of fx.checks) assert.deepEqual(S.validateCheck(c), [], name + ' ' + c.id);
    assert.equal(fx.input.host.computerName, 'DESKTOP-7Q2K', name);
    const raw = JSON.stringify(fx);
    // No address that is not under .example, and no real Syncro host.
    for (const m of raw.match(/https?:\/\/[^/"\\\s]+/g) || []) assert.ok(/\.example$/.test(m), name + ': ' + m);
    assert.ok(!/syncromsp\.com|@[a-z0-9-]+\.(com|co\.uk|net|org)/i.test(raw), name);
    for (const m of raw.match(/C:\\\\Users\\\\[^\\"]+/g) || []) assert.equal(m, 'C:\\\\Users\\\\Sam Carter', name);
  }
});

for (const [label, deps] of Object.entries(MATCHERS)) {
  test('fixtures (' + label + '): the five tiles always equal the number of rows, and every row is well formed', () => {
    for (const name of CASES) {
      const fx = load(name);
      const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }), deps);
      invariants(r, name + ' / ' + label);
      assert.deepEqual(r.problems, [], name);
      assert.equal(r.sinceUtc, fx.input.sinceUtc);
    }
  });

  test('fixtures (' + label + '): the Syncro account name never comes out, with or without the main-only field', () => {
    for (const name of CASES) {
      const fx = load(name);
      const full = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }), deps);
      const out = JSON.stringify(full);
      assert.ok(!out.includes('shopSubdomain'), name + ': the field name is not in the output');
      for (const secret of fx.mustNotLeak || []) assert.ok(!out.includes(secret), name + ': "' + secret + '" must not appear in the output');
      // What the renderer would be given (schema.stripMainOnly) judges the same.
      const stripped = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks.map(S.stripMainOnly) }), deps);
      assert.deepEqual(stripped, full, name + ': same result without the main-only field');
    }
    assert.ok(load('supremo-helpline').mustNotLeak.length && load('strangers-syncro').mustNotLeak.length, 'the two Syncro fixtures name what must not leak');
  });
}

test('fixtures: the stub and the real matcher lead to the same rows', () => {
  for (const name of CASES) {
    const fx = load(name);
    const real = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }));
    const stub = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }), { matcher: STUB });
    const brief = (r) => r.findings.map((f) => [f.id, f.status, f.severity]);
    assert.deepEqual(brief(stub), brief(real), name);
    assert.equal(stub.reinstall.level, real.reinstall.level, name);
  }
});

test('judgeScan does not change what it is given, and gives the same answer twice', () => {
  const freeze = (v) => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
  for (const name of CASES) {
    const fx = freeze(load(name));
    const input = Object.freeze(Object.assign({}, fx.input, { checks: fx.checks }));
    const a = J.judgeScan(input);
    const b = J.judgeScan(input);
    assert.deepEqual(a, b, name);
    assert.deepEqual(JSON.parse(JSON.stringify(fx)), load(name), name + ': the input is untouched');
  }
});

test('blank and missing values the contract allows never break judgement or show up as "null" in the wording', () => {
  let runs = 0;
  for (const name of CASES) {
    const fx = load(name);
    fx.checks.forEach((c, ci) => c.rows.forEach((row, ri) => {
      for (const k of Object.keys(row)) {
        for (const v of [null, '', [], 0]) {
          const checks = JSON.parse(JSON.stringify(fx.checks));
          checks[ci].rows[ri][k] = v;
          if (S.validateCheck(checks[ci]).length) continue;      // the contract refuses it; that path is the CR-01 "wrong shape" test
          const r = J.judgeScan(Object.assign({}, fx.input, { checks }));
          const label = name + ' ' + c.id + '[' + ri + '].' + k + ' = ' + JSON.stringify(v);
          assert.equal(r.counts.total, r.findings.length, label);
          assert.equal(S.FINDING_STATUSES.reduce((sum, st) => sum + r.counts[st], 0), r.findings.length, label);
          for (const f of r.findings) for (const w of [f.title].concat(f.why)) assert.ok(!/\bnull\b|undefined|NaN|\[object/.test(w), label + ': ' + w);
          runs += 1;
        }
      }
    }));
  }
  assert.ok(runs > 1000, 'the fixtures give plenty of fields to blank: ' + runs);
});

test('clean PC: sixteen checks, sixteen "nothing found" rows, and the wording stops short of "clean"', () => {
  const fx = load('clean-pc');
  // CORRECTED in the fix-and-join step (logic ADV2-11): the sixteen first-stage checks
  // alone are part of a scan now that 34 second-stage checks exist, so they never
  // read "Every check ran" or give "no reason found". The whole scan does.
  const part = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }));
  assert.equal(part.summary.partial, true);
  assert.match(part.summary.text, /The other 34 checks were not part of it, so this is not a full result\./);
  assert.equal(part.reinstall.level, 'offer');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: withStage2(fx.checks) }));
  assert.deepEqual(r.counts, { 'needs-decision': 0, fixed: 0, left: 0, clear: 19, 'could-not-check': 0, total: 19 }, 'sixteen first-stage rows and the three second-stage clear rows');
  assert.deepEqual(ids(r).filter((id) => id.startsWith('check:')).sort(), S.CHECK_IDS.map((id) => 'check:' + id).sort());
  assert.equal(r.summary.headline, 'nothing-found');
  assert.equal(r.summary.actionNow, 0);
  assert.match(r.summary.text, /not the same as proof that nothing happened/);
  assert.equal(r.reinstall.level, 'no-reason-found');
  assert.match(r.reinstall.text, /not the same as saying the PC is clean/);
  assert.deepEqual(r.sessions, []);
  assert.deepEqual(r.context, []);
  assert.equal(r.newPrograms.listed, 0);
  assert.equal(r.online, true);
  assert.match(need(r, 'check:quick.online').why[0], /connected to the internet/);
  // An empty check says what its being empty means, in the contract's words.
  // After review (SEAM-01): a clear row reads in plain English (judge.CLEAR_TEXT),
  // not in the contract's wording for collector authors (CHECKS[id].emptyMeans).
  assert.equal(need(r, 'check:remote.toollogs').why[0], J.CLEAR_TEXT['remote.toollogs']);
  assert.deepEqual(Object.keys(J.CLEAR_TEXT).sort(), S.CHECK_IDS.slice().sort(), 'every check has its plain-English "nothing found" line');
  for (const [id, line] of Object.entries(J.CLEAR_TEXT)) assert.ok(!/\b[A-Z]{3,}_[A-Z_]{2,}\b|\.pf\b|skipped|not-applicable|\bNever\b/.test(line), id + ': ' + line);
  assert.match(need(r, 'check:remote.files').why[0], /^3 items were looked at\. Nothing among them needs a decision\.$/);
});

test('Supremo helpline case: the worked example', () => {
  const fx = load('supremo-helpline');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }));
  const e = fx.expect;
  assert.equal(r.summary.headline, e.headline);

  // Supremo itself: arrived in the period, a service, two sessions.
  const sup = need(r, e.supremo.id);
  assert.equal(sup.kind, 'remote-tool');
  assert.equal(sup.status, 'needs-decision');
  assert.equal(sup.severity, 'action');
  assert.equal(sup.firstSeen.timing, 'inside');
  assert.equal(sup.firstSeen.utc, '2026-12-10T14:02:11Z');
  assert.equal(sup.firstSeen.source, 'file-created', 'the maker\'s build time (file-modified, 18 Nov) is not when it arrived');
  assert.deepEqual(sup.persistence, e.supremo.persistence);
  assert.equal(sup.machineWide, true);
  assert.equal(sup.runningNow, true);
  assert.equal(sup.present, true);
  assert.equal(sup.offerRemoval, true);
  assert.equal(sup.owner.owner, 'not-recognised');
  assert.equal(sup.owner.auto, true);
  assert.equal(sup.identity.level, 'certain');
  assert.equal(sup.sessions.length, e.supremo.sessions);
  assert.equal(r.findings[0].id, 'tool:supremo', 'the worst row comes first');
  const supText = text(sup);
  assert.match(supText, /first appeared on 10 Dec 2026 at 14:02/);
  assert.match(supText, /2 remote sessions show in its own records/);
  assert.match(supText, /approximate/);
  assert.match(supText, /can be reached with nobody at the PC/);
  assert.match(supText, /downloaded from download\.supremo\.example/);
  assert.match(supText, /Disconnect this PC from the internet/);
  // Supremo's logs name the other COMPUTER, not a confirmed ID: none is promised or passed on.
  assert.ok(!/\bID\b/.test(supText));
  assert.ok(!JSON.stringify(r).includes('WIN-HELPDESK-04'), 'raw log lines are not copied into the result');
  assert.ok(!JSON.stringify(r).includes('123 456 789'), 'nor the Supremo ID read from the registry');

  // The two sessions: one during the call, one in the night.
  assert.deepEqual(r.sessions.map((s) => [s.id, s.findingId, s.startUtc.slice(0, 16), s.endUtc.slice(0, 16), s.inWindow]), [
    ['session:supremo:1', 'tool:supremo', '2026-12-10T14:08', '2026-12-10T14:52', true],
    ['session:supremo:2', 'tool:supremo', '2026-12-11T02:11', '2026-12-11T02:34', true],
  ]);

  // The unsigned program left behind.
  const helper = need(r, e.helper.id);
  assert.equal(helper.kind, 'new-program');
  assert.equal(helper.title, 'winhelper.exe');
  assert.equal(helper.status, 'needs-decision');
  assert.equal(helper.severity, 'action');
  const reasonIds = helper.reasons.map((x) => x.id);
  for (const id of e.helper.reasons) assert.ok(reasonIds.includes(id), 'reason ' + id + ' in ' + reasonIds.join(', '));
  assert.ok(helper.neverHide.includes('unsigned-in-user-folder'));
  assert.deepEqual(helper.signature, { status: 'NotSigned', signer: null });
  assert.deepEqual(helper.arrival, { fromInternet: true, host: 'files.helper-tools.example', referrerHost: 'files.helper-tools.example' });
  assert.deepEqual(helper.persistence, ['starts-with-windows']);
  assert.equal(helper.machineWide, false, 'a per-user Run entry needed no administrator rights');
  assert.equal(helper.severityFrom.duringSession, true);
  assert.equal(helper.offerRemoval, false, 'an unknown program is never removed on a guess');
  assert.match(text(helper), /It was downloaded from files\.helper-tools\.example\./);
  assert.match(text(helper), /not on our list of remote-control programs/);

  // Our own agent and its Splashtop are kept, and say why.
  for (const id of e.ours) {
    const f = need(r, id);
    assert.equal(f.status, 'left', id);
    assert.equal(f.severity, 'info', id);
    assert.equal(f.owner.owner, 'ours', id);
    assert.equal(f.offerRemoval, false, id);
    assert.equal(f.firstSeen.timing, 'before', id);
  }
  assert.equal(need(r, 'tool:syncro').owner.basis, 'syncro-account-matched');
  assert.equal(need(r, 'tool:syncro').firstSeen.utc, '2026-03-14T10:12:00Z', 'the earliest date, not the update on 1 Dec');
  assert.equal(need(r, 'tool:splashtop').owner.basis, 'with-our-syncro');
  assert.ok(need(r, 'tool:splashtop').owner.caveats.includes('splashtop-log-not-read'));
  assert.ok(!/Disconnect/.test(text(need(r, 'tool:syncro'))), 'our own running agent is no reason to pull the cable');
  assert.deepEqual(r.syncro, { state: 'ours', live: true, running: true });

  assert.deepEqual(r.counts, { 'needs-decision': 2, fixed: 0, left: 2, clear: 1, 'could-not-check': 0, total: 5 });
  assert.equal(r.summary.actionNow, 2);

  // The advice: recommend, and each reason points at its rows.
  assert.equal(r.reinstall.level, 'recommend');
  const got = r.reinstall.reasons.map((x) => x.id);
  for (const id of e.reinstallReasons) assert.ok(got.includes(id), id + ' in ' + got.join(', '));
  const by = Object.fromEntries(r.reinstall.reasons.map((x) => [x.id, x]));
  assert.deepEqual(by['unattended-sessions-outside-call'].findingIds, ['tool:supremo']);
  assert.match(by['unattended-sessions-outside-call'].details[0], /Supremo: one session outside the call/);
  assert.deepEqual(by['unidentified-program-persists'].findingIds, [e.helper.id]);
  assert.ok(!got.includes('unidentified-admin-program'), 'the helper has only a per-user start-up entry');
  assert.equal(r.reinstall.reasons[0].level, 'recommend', 'the strongest reasons come first');

  // The timeline holds the story in order, tied to the rows.
  const what = r.timeline.entries.filter((x) => x.inWindow).map((x) => x.what);
  const at = (needle) => { const i = what.findIndex((w) => w.includes(needle)); assert.ok(i !== -1, needle + ' in the timeline'); return i; };
  assert.ok(at('Program file: Supremo.exe') < at('Remote session started: Supremo'));
  assert.ok(at('Remote session started: Supremo') < at('Program file: winhelper.exe'));
  assert.ok(at('Program file: winhelper.exe') < at('Remote session ended: Supremo'));
  assert.equal(r.timeline.entries.filter((x) => /Remote session started/.test(x.what)).length, 2);
  assert.equal(r.timeline.undated.length, 0);
});

test('Supremo helpline case: the customer\'s call times change what counts as "outside the call"', () => {
  const fx = load('supremo-helpline');
  const run = (callWindows) => J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, callWindows })).reinstall.reasons.find((x) => x.id === 'unattended-sessions-outside-call');
  // The call covered the afternoon session only: the night one is outside.
  assert.match(run([{ fromUtc: '2026-12-10T13:55:00Z', toUtc: '2026-12-10T15:00:00Z' }]).details[0], /one session outside/);
  // Two calls, one for each session: nothing was outside a call.
  assert.equal(run([{ fromUtc: '2026-12-10T13:55:00Z', toUtc: '2026-12-10T15:00:00Z' }, { fromUtc: '2026-12-11T02:00:00Z', toUtc: '2026-12-11T02:40:00Z' }]), undefined);
  // The call was on another day altogether: both sessions were outside it.
  assert.match(run([{ fromUtc: '2026-12-12T10:00:00Z', toUtc: '2026-12-12T10:30:00Z' }]).details[0], /2 sessions outside/);
  // A call window that is not a pair of dates is ignored, not trusted.
  assert.match(run([{ fromUtc: 'lunchtime', toUtc: 'teatime' }]).details[0], /one session outside/);
});

test('half the checks failed: it must NOT read as clean', () => {
  const fx = load('half-failed');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }));
  assert.equal(r.counts['needs-decision'], 0);
  assert.equal(r.counts['could-not-check'], 9);
  assert.equal(r.counts.clear, 7);
  assert.equal(r.counts.total, 16);
  assert.deepEqual(ids(r, 'could-not-check').sort(), fx.expect.failedIds.map((id) => 'check:' + id).sort());
  assert.equal(r.summary.headline, 'could-not-check');
  assert.notEqual(r.summary.headline, 'nothing-found');
  assert.match(r.summary.text, /^9 checks could not be completed, so we cannot say nothing is there\./);
  assert.notEqual(r.reinstall.level, 'no-reason-found');
  assert.equal(r.reinstall.level, 'offer');
  const reason = r.reinstall.reasons.find((x) => x.id === 'checks-could-not-run');
  assert.equal(reason.details[0], '8 checks.', 'the one skipped because this Windows has no such record is not counted against the PC');
  assert.equal(r.reinstall.grounds.find((g) => g.id === 'nothing-else-found').state, 'not-met');

  // Each row gives its own reason, in words, with the collector's detail.
  const u = need(r, 'check:remote.uninstall');
  assert.equal(u.errorCode, 'hive-not-loaded');
  assert.equal(u.reason, 'failed');
  assert.equal(u.why[0], S.FAIL_CODES['hive-not-loaded'].note);
  assert.equal(u.detail, 'the account is not signed in');
  assert.equal(u.rowsRead, 2);
  assert.match(u.why[1], /It did read 2 items before it stopped/);
  const f = need(r, 'check:remote.files');
  assert.equal(f.reason, 'timedOut');
  assert.equal(f.errorCode, 'budget');
  assert.match(f.why.join(' '), /It did read one item before it stopped/);
  const p = need(r, 'check:newprog.pca');
  assert.equal(p.reason, 'skipped');
  assert.equal(p.notApplicable, true);
  assert.equal(p.status, 'could-not-check', 'skipped still shows as could not check');
  assert.equal(need(r, 'check:remote.prefetch').detail, 'SysMain is disabled');
});

test('half the checks failed: the owner can make a not-applicable skip count as well', () => {
  const fx = load('half-failed');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }), { reinstallThresholds: { notApplicableCounts: true } });
  assert.equal(r.reinstall.reasons.find((x) => x.id === 'checks-could-not-run').details[0], '9 checks.');
});

test('a stranger\'s Syncro: not ours, high severity, and Splashtop is not ours by association', () => {
  const fx = load('strangers-syncro');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }));
  const e = fx.expect;
  const syn = need(r, e.syncro.id);
  assert.equal(syn.status, 'needs-decision');
  assert.equal(syn.severity, 'action');
  assert.equal(syn.owner.owner, 'not-recognised');
  assert.equal(syn.owner.syncroState, 'someone-elses');
  assert.equal(syn.owner.basis, 'syncro-account-differs');
  assert.equal(syn.owner.highSeverity, true);
  assert.equal(syn.offerRemoval, true);
  assert.match(text(syn), /reports to a different Syncro account\. It is not ours\./);
  assert.match(text(syn), /Disconnect this PC from the internet/);
  const spl = need(r, 'tool:splashtop');
  assert.equal(spl.owner.owner, e.splashtopOwner);
  assert.equal(spl.owner.basis, 'with-someone-elses-syncro');
  assert.equal(spl.status, 'needs-decision');
  assert.deepEqual(r.syncro, { state: 'someone-elses', live: true, running: true });
  assert.equal(r.counts.left, 0, 'nothing is kept as ours');
  assert.equal(r.counts['needs-decision'], 2);
  assert.ok(S.REINSTALL_LEVELS.indexOf(r.reinstall.level) <= S.REINSTALL_LEVELS.indexOf(e.reinstallAtLeast));
  assert.ok(r.reinstall.reasons.some((x) => x.id === 'admin-level-remote-control'));
});

test('a stranger\'s Syncro: with no answer from main it is "cannot tell", never ours', () => {
  const fx = load('strangers-syncro');
  for (const answer of [null, undefined, 'yes', 1]) {
    const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, syncroMatched: answer }));
    const syn = need(r, 'tool:syncro');
    assert.equal(r.syncro.state, 'cannot-tell', String(answer));
    assert.equal(syn.owner.owner, 'not-recognised');
    assert.equal(syn.status, 'needs-decision');
    assert.equal(syn.owner.basis, 'syncro-account-not-compared');
    assert.match(text(syn), /we cannot tell whose it is/);
    assert.equal(r.counts.left, 0);
  }
});

test('a Syncro that matches but arrived in the period is not marked ours by itself', () => {
  const fx = load('strangers-syncro');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, syncroMatched: true }));
  const syn = need(r, 'tool:syncro');
  assert.equal(syn.firstSeen.timing, 'inside');
  assert.equal(syn.owner.owner, 'not-recognised');
  assert.equal(syn.owner.basis, 'account-matches-but-new');
  assert.equal(syn.owner.suggestion, 'ours');
  assert.equal(syn.status, 'needs-decision');
  assert.equal(syn.severity, 'ask', 'asked about, not alarmed about');
  assert.equal(need(r, 'tool:splashtop').owner.owner, 'not-recognised');
  // The technician says "we installed it today": recorded, and kept.
  const r2 = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, syncroMatched: true, overrides: { 'tool:syncro': { owner: 'ours', reason: 'Installed by us this morning for this job', by: 'JM', atUtc: SCAN } } }));
  const kept = need(r2, 'tool:syncro');
  assert.equal(kept.status, 'left');
  assert.equal(kept.owner.owner, 'ours');
  assert.equal(kept.owner.auto, false);
  assert.equal(kept.owner.override.reason, 'Installed by us this morning for this job');
  assert.equal(kept.offerRemoval, false);
});

test('NVDA: accessibility wording, context only, never a remote-control row and never offered for removal', () => {
  const fx = load('nvda');
  for (const [label, deps] of Object.entries(MATCHERS)) {
    // CORRECTED in the fix-and-join step (logic ADV2-11): the whole scan, with the clean
    // PC's second-stage checks, is needed for "no reason found"; they add three clear rows.
    const r = J.judgeScan(Object.assign({}, fx.input, { checks: withStage2(fx.checks) }), deps);
    assert.equal(r.counts['needs-decision'], 0, label);
    assert.equal(r.counts.clear, 19, label);
    assert.equal(r.summary.headline, 'nothing-found', label);
    assert.ok(!find(r, 'tool:nvda'), label + ': no row for NVDA');
    assert.equal(r.context.length, 1, label);
    const x = r.context[0];
    assert.equal(x.tool, 'nvda', label);
    assert.equal(x.wording, 'accessibility', label);
    assert.match(x.text, /^NVDA( screen reader)? is accessibility software: a screen reader used by blind and partially sighted people\./, label);
    assert.match(x.text, /Leave it in place\./, label);
    assert.ok(!/remote|remov|uninstall/i.test(x.text), label + ': ' + x.text);
    assert.equal(r.reinstall.level, 'no-reason-found', label);
    assert.ok(!JSON.stringify(r.findings).includes('NVDA'), label + ': NVDA is in no row at all');
  }
});

test('NVDA that arrived in the period is asked about gently, still as accessibility software', () => {
  const NV = 'C:\\Program Files (x86)\\NVDA\\nvda.exe';
  const NVA = Object.assign(signed('NV Access Limited'), { product: 'NVDA' });
  const r = scan({
    'quick.processes': [proc(6240, 'nvda.exe', NV, 1, SID, NVA)],
    'remote.files': [file(NV, ['process'], NVA, [d(INSIDE, 'file-created'), d('2026-09-28T04:00:00Z', 'file-modified')])],
    'remote.autoruns': [auto('run-key', 'machine', RUNKEY_M, 'NVDA', NV, [d(INSIDE, 'reg-key-lastwrite')])],
  });
  const f = need(r, 'tool:nvda');
  assert.equal(f.kind, 'context-tool');
  assert.equal(f.wording, 'accessibility');
  assert.equal(f.status, 'needs-decision');
  assert.equal(f.severity, 'ask', 'never "action" for a screen reader, even new, running and starting with Windows');
  assert.equal(f.offerRemoval, false);
  assert.deepEqual(f.persistence, ['starts-with-windows'], 'recorded, but it does not raise the severity');
  assert.equal(f.severityFrom.persistence, false);
  assert.match(f.why[0], /accessibility software: a screen reader/);
  assert.match(text(f), /Leave it in place unless they say they did not ask for it/);
  assert.ok(!/remote|Disconnect/i.test(text(f)), text(f));
  assert.deepEqual(r.context, []);
  // It is not a reason to reinstall Windows either.
  assert.ok(!r.reinstall.reasons.some((x) => x.findingIds.includes('tool:nvda')));
});

// ---------------------------------------------------------------------------
// 2. CR-01: a check that could not look is always a visible row
// ---------------------------------------------------------------------------

test('CR-01: every way a check can fail gives a "could not check" row, for every check', () => {
  const clean = load('clean-pc');
  const ways = {
    'failed, no code': (c) => [Object.assign({}, c, { status: 'failed', rows: [], error: 'error' })],
    'failed, access denied': (c) => [Object.assign({}, c, { status: 'failed', rows: [], error: 'access-denied: Windows said no' })],
    'failed, unknown words': (c) => [Object.assign({}, c, { status: 'failed', rows: [], error: 'something nobody planned for' })],
    'timed out': (c) => [Object.assign({}, c, { status: 'timedOut', rows: [], error: 'script-timeout' })],
    'timed out with rows': (c) => [Object.assign({}, c, { status: 'timedOut', error: 'budget: stopped after 90 s' })],
    skipped: (c) => [Object.assign({}, c, { status: 'skipped', rows: [], error: 'selftest' })],
    missing: () => [],
    'sent twice': (c) => [c, c],
    'not an object': () => [null],
    'wrong shape': (c) => [Object.assign({}, c, { status: 'ok', rows: [{ nonsense: true }] })],
    'unknown status': (c) => [Object.assign({}, c, { status: 'fine' })],
    'cut short': (c) => [Object.assign({}, c, { truncated: true })],
  };
  let tried = 0;
  for (const id of S.CHECK_IDS) {
    for (const [way, make] of Object.entries(ways)) {
      const checks = clean.checks.flatMap((c) => (c.id === id ? make(c) : [c]));
      const r = J.judgeScan(Object.assign({}, clean.input, { checks }), { matcher: STUB });
      const label = id + ' / ' + way;
      invariants(r, label);
      const row = need(r, 'check:' + id);
      assert.equal(row.status, 'could-not-check', label);
      assert.ok(row.why[0].length > 10, label);
      assert.equal(r.counts['could-not-check'], 1, label);
      assert.equal(r.counts.clear, 15, label);
      assert.equal(r.counts.total, 16, label);
      assert.equal(r.summary.headline, 'could-not-check', label + ': never "nothing found"');
      assert.notEqual(r.reinstall.level, 'no-reason-found', label + ': never "no reason found" either');
      assert.ok(r.reinstall.reasons.some((x) => x.id === 'checks-could-not-run' && x.findingIds.includes('check:' + id)), label);
      tried += 1;
    }
  }
  assert.equal(tried, 16 * 12);
});

test('CR-01: the row says which kind of failure it was', () => {
  const clean = load('clean-pc');
  const run = (change) => need(J.judgeScan(Object.assign({}, clean.input, { checks: clean.checks.flatMap((c) => (c.id === 'remote.services' ? change(c) : [c])) }), { matcher: STUB }), 'check:remote.services');
  assert.deepEqual([run(() => []).reason, run(() => []).why[0]], ['missing', 'This check was not run.']);
  assert.match(run((c) => [c, c]).why[0], /came back twice, so neither result is trusted/);
  const shape = run((c) => [Object.assign({}, c, { rows: [{ nonsense: true }] })]);
  assert.deepEqual([shape.reason, shape.errorCode, shape.why[0]], ['malformed', 'malformed-output', S.FAIL_CODES['malformed-output'].note]);
  const cut = run((c) => [Object.assign({}, c, { truncated: true })]);
  assert.deepEqual(cut.reasons, ['truncated']);
  assert.match(cut.why[0], /There was more than this check could list: it stopped at 2 items/);
  // After review (SEAM-02): the contract now holds an error to a known code,
  // so words nobody planned for are a malformed check (still "could not
  // check"), where they used to be read as the code 'error'.
  const unknownWords = run((c) => [Object.assign({}, c, { status: 'failed', rows: [], error: 'something nobody planned for' })]);
  assert.deepEqual([unknownWords.status, unknownWords.reason, unknownWords.errorCode], ['could-not-check', 'malformed', 'malformed-output']);
  for (const [code, def] of Object.entries(S.FAIL_CODES)) {
    const row = run((c) => [Object.assign({}, c, { status: def.status, rows: [], error: code + ': detail here' })]);
    // 'not-applicable' is only for a check whose source can be absent (FC-10): on any other it is malformed.
    if (code === 'not-applicable') { assert.deepEqual([row.reason, row.errorCode, row.notApplicable], ['malformed', 'malformed-output', false], code); continue; }
    assert.deepEqual([row.reason, row.errorCode, row.why[0], row.detail], [def.status, code, def.note, 'detail here'], code);
  }
  const pcaRow = need(J.judgeScan(Object.assign({}, clean.input, { checks: clean.checks.map((c) => (c.id === 'newprog.pca' ? Object.assign({}, c, { status: 'skipped', rows: [], coverageFrom: null, error: 'not-applicable: Windows 10' }) : c)) }), { matcher: STUB }), 'check:newprog.pca');
  assert.deepEqual([pcaRow.reason, pcaRow.errorCode, pcaRow.notApplicable, pcaRow.detail], ['skipped', 'not-applicable', true, 'Windows 10']);
});

test('CR-01: records that do not reach back to the chosen date are "could not check", with the date', () => {
  for (const id of S.CHECK_IDS.filter((x) => S.CHECKS[x].coverage)) {
    const r = scan({}, {}, { coverage: { [id]: '2026-12-15T06:00:00Z' } });
    const row = need(r, 'check:' + id);
    assert.equal(row.status, 'could-not-check', id);
    assert.deepEqual(row.reasons, ['coverage-short'], id);
    assert.match(row.why[0], /only goes back to 15 Dec 2026 at 06:00, which is after the chosen date/, id);
    assert.equal(r.summary.headline, 'could-not-check', id);
    assert.equal(r.reinstall.level, 'offer', id);
    assert.deepEqual(r.reinstall.reasons.map((x) => x.id), ['logs-do-not-reach-back'], id);
    assert.equal(r.reinstall.grounds.find((g) => g.id === 'logs-reach-back').state, 'not-met', id);
    // Reaching back far enough is sound.
    assert.equal(need(scan({}, {}, { coverage: { [id]: '2026-10-01T00:00:00Z' } }), 'check:' + id).status, 'clear', id);
  }
  assert.ok(S.CHECK_IDS.some((x) => S.CHECKS[x].coverage), 'some checks have a coverage date');
});

test('CR-01: what a failed check did read is used, and the check still shows as failed', () => {
  const AD = DL + 'AnyDesk.exe';
  const rows = [file(AD, ['user-writable'], signed('AnyDesk Software GmbH'), [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')])];
  const r = scan({}, {}, { checks: { 'remote.files': bad('remote.files', 'timedOut', 'budget: stopped after 90 s', rows) } });
  assert.equal(need(r, 'tool:anydesk').severity, 'action');
  const row = need(r, 'check:remote.files');
  assert.equal(row.status, 'could-not-check');
  assert.equal(row.rowsRead, 1);
  assert.equal(r.counts['needs-decision'], 1);
  assert.equal(r.counts['could-not-check'], 1);
  // CORRECTED in the fix-and-join step: scan() now hands in the clean second-stage checks
  // too (logic ADV2-11), which add three clear rows.
  assert.equal(r.counts.clear, 18);
  assert.equal(r.counts.total, 20, 'sixteen checks, one of them failed, plus the tool it still found, plus three second-stage clear rows');
  assert.match(r.summary.text, /^One thing needs a decision\. One check could not be completed\.$/);
});

test('rows of a check that is the wrong shape are not trusted at all', () => {
  const good = file(DL + 'AnyDesk.exe', ['user-writable'], null, [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')]);
  const r = scan({}, {}, { allowInvalid: true, checks: { 'remote.files': ok('remote.files', [good, { path: 7 }]) } });
  assert.ok(!find(r, 'tool:anydesk'));
  assert.equal(need(r, 'check:remote.files').reason, 'malformed');
});

test('a check with an id the contract does not have is ignored and said so; a shorter expected list is honoured', () => {
  const clean = load('clean-pc');
  const r = J.judgeScan(Object.assign({}, clean.input, { checks: clean.checks.concat([{ id: 'made.up', status: 'ok', rows: [], coverageFrom: null, ms: 1, error: null }, 'text']) }), { matcher: STUB });
  assert.equal(r.counts.total, 16);
  assert.deepEqual(r.problems, ['2 check result(s) with an unknown id were ignored.']);
  const quick = clean.checks.filter((c) => c.id.startsWith('quick.'));
  const q = J.judgeScan(Object.assign({}, clean.input, { checks: quick, expectedChecks: quick.map((c) => c.id) }), { matcher: STUB });
  invariants(q, 'quick only');
  assert.deepEqual(q.counts, { 'needs-decision': 0, fixed: 0, left: 0, clear: 3, 'could-not-check': 0, total: 3 });
  // With no checks at all, all sixteen are "not run": never an empty, clean-looking result.
  const none = J.judgeScan({ checks: [], sinceUtc: SINCE }, { matcher: STUB });
  invariants(none, 'no checks');
  assert.equal(none.counts['could-not-check'], 16);
  assert.equal(none.summary.headline, 'could-not-check');
});

test('judgeScan needs a chosen date', () => {
  assert.throws(() => J.judgeScan({ checks: [] }), TypeError);
  assert.throws(() => J.judgeScan({ checks: [], sinceUtc: '10/12/2026' }), TypeError);
  assert.throws(() => J.judgeScan(null), TypeError);
});

// ---------------------------------------------------------------------------
// 3. Severity: timing and persistence, never identity
// ---------------------------------------------------------------------------

const AD = DL + 'AnyDesk.exe';
const AD_INSTALLED = 'C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe';
const ADF = Object.assign(signed('AnyDesk Software GmbH'), { product: 'AnyDesk' });
const adFile = (created, p) => file(p || AD, p ? ['service'] : ['user-writable'], ADF, [d(created, 'file-created'), d('2026-06-01T00:00:00Z', 'file-modified')]);
const adRan = pf('ANYDESK.EXE', 'A1B2C3D4', '2026-08-01T10:00:10Z', '2026-12-12T10:00:00Z');
const adService = (when, extra) => svc('AnyDesk', 'AnyDesk Service', AD_INSTALLED, [d(when, 'reg-key-lastwrite')], Object.assign({ state: 'stopped' }, extra || {}));

const TIMING_CASES = {
  'new in the period': { rows: { 'remote.files': [adFile(INSIDE)] }, timing: 'inside', severity: 'action' },
  'here before, not run since': { rows: { 'remote.files': [adFile(BEFORE)] }, timing: 'before', severity: 'info' },
  'here before, run since': { rows: { 'remote.files': [adFile(BEFORE)], 'remote.prefetch': [adRan] }, timing: 'before', severity: 'ask' },
  'here before, a service, not run since': { rows: { 'remote.files': [adFile(BEFORE, AD_INSTALLED)], 'remote.services': [adService(BEFORE)] }, timing: 'before', severity: 'ask', persistence: true },
  'here before, a service, run since': { rows: { 'remote.files': [adFile(BEFORE, AD_INSTALLED)], 'remote.services': [adService(BEFORE)], 'remote.prefetch': [adRan] }, timing: 'before', severity: 'action', persistence: true },
  'only dates that move': { rows: { 'remote.uninstall': [unin('HKLM32', 'AnyDesk', 'AnyDesk', 'AnyDesk Software GmbH', null, [d('2026-12-12T00:00:00Z', 'uninstall-installdate'), d('2026-12-12T03:00:00Z', 'reg-key-lastwrite')])] }, timing: 'unknown', severity: 'ask' },
  'only dates that move, a service': { rows: { 'remote.services': [adService('2026-12-12T03:00:00Z')] }, timing: 'unknown', severity: 'action', persistence: true },
};

test('severity comes from when it arrived, whether it has run since, and whether it stays', () => {
  for (const [name, c] of Object.entries(TIMING_CASES)) {
    const r = scan(c.rows);
    const f = need(r, 'tool:anydesk');
    assert.equal(f.firstSeen.timing, c.timing, name);
    assert.equal(f.severity, c.severity, name);
    assert.equal(f.status, 'needs-decision', name);
    assert.equal(f.severityFrom.timing, c.timing, name);
    assert.equal(f.severityFrom.persistence, !!c.persistence, name);
    assert.equal(f.owner.owner, 'not-recognised', name + ': nothing is labelled by guesswork');
    assert.equal(r.counts['needs-decision'], 1, name);
  }
  const moving = need(scan(TIMING_CASES['only dates that move'].rows), 'tool:anydesk');
  assert.equal(moving.firstSeen.basis, 'only-dates-that-move');
  assert.match(text(moving), /We cannot tell when it arrived: the only dates found are ones that move when a program updates/);
  const old = need(scan(TIMING_CASES['here before, not run since'].rows), 'tool:anydesk');
  assert.match(text(old), /It was on this PC before the chosen date\. The earliest sign is 1 Aug 2026 at 10:00/);
  assert.equal(old.owner.suggestion, 'customers-own-or-old');
});

test('identity never changes severity: certain, strong, likely and disguised all get the same', () => {
  for (const [name, c] of Object.entries(TIMING_CASES)) {
    const seen = [];
    for (const level of ['certain', 'strong', 'likely']) {
      for (const disguised of [false, true]) {
        const r = scan(c.rows, {}, { matcher: stubMatcher({ levels: { anydesk: level }, disguised: { anydesk: disguised } }) });
        const f = need(r, 'tool:anydesk');
        assert.equal(f.identity.level, level);
        assert.equal(f.identity.disguised, disguised);
        assert.equal(f.severity, c.severity, name + ' / ' + level + (disguised ? ' / disguised' : ''));
        seen.push(f.why[0]);
      }
    }
    // The wording does change with how sure we are; the severity did not.
    assert.equal(new Set(seen).size, 3, name);
  }
  const sure = need(scan(TIMING_CASES['new in the period'].rows, {}, { matcher: stubMatcher({ levels: { anydesk: 'certain' } }) }), 'tool:anydesk');
  assert.match(sure.why[0], /signed by its maker, so we are sure which program it is/);
  const guess = need(scan(TIMING_CASES['new in the period'].rows, {}, { matcher: stubMatcher({ levels: { anydesk: 'likely' } }) }), 'tool:anydesk');
  assert.match(guess.why[0], /^This looks like AnyDesk.*No signature confirms it\.$/);
  const mask = need(scan(TIMING_CASES['new in the period'].rows, {}, { matcher: stubMatcher({ disguised: { anydesk: true } }) }), 'tool:anydesk');
  assert.match(text(mask), /The file is named like something else \(Windows Update\) but is signed by the maker of AnyDesk\./);
});

test('a weak match is never a remote-tool row; the file stays in the new-programs list and says why', () => {
  const weak = stubMatcher({ levels: { anydesk: 'weak' } });
  const r = scan({ 'newprog.files': [adFile(INSIDE)] }, {}, { matcher: weak });
  assert.ok(!find(r, 'tool:anydesk'));
  const p = need(r, 'prog:' + S.pathKey(AD));
  assert.equal(p.kind, 'new-program');
  assert.ok(p.reasons.some((x) => x.id === 'weak-list-match'));
  assert.ok(p.neverHide.includes('weak-list-match'));
  assert.match(text(p), /something in common with a remote-control program on our list, but not enough to say it is one/);
  // The same weak match on a file that was here before is nothing at all.
  const old = scan({ 'remote.files': [adFile(BEFORE)] }, {}, { matcher: weak });
  assert.equal(old.counts['needs-decision'], 0);
  assert.equal(old.newPrograms.hereBefore, 1);
});

test('persistence: what counts and what does not', () => {
  const pers = (rows) => need(scan(rows), 'tool:anydesk').persistence;
  assert.deepEqual(pers({ 'remote.services': [adService(BEFORE)] }), ['service', 'starts-with-windows', 'unattended-access']);
  assert.deepEqual(pers({ 'remote.services': [adService(BEFORE, { startMode: 'manual' })] }), ['service'], 'a service that is started by hand');
  assert.deepEqual(pers({ 'remote.files': [adFile(BEFORE)], 'remote.services': [adService(BEFORE, { exeExists: false })] }), [], 'a service whose program has gone');
  assert.deepEqual(pers({ 'remote.files': [adFile(BEFORE)], 'remote.autoruns': [auto('run-key', 'profile', RUNKEY_U, 'AnyDesk', AD, [d(BEFORE, 'reg-key-lastwrite')])] }), ['starts-with-windows']);
  assert.deepEqual(pers({ 'remote.files': [adFile(BEFORE)], 'remote.autoruns': [auto('run-key', 'profile', RUNKEY_U, 'AnyDesk', AD, [d(BEFORE, 'reg-key-lastwrite')], { enabled: false })] }), [], 'a start-up entry that is switched off');
  assert.deepEqual(pers({ 'remote.files': [adFile(BEFORE)] }), []);
  // Machine-wide (needed administrator rights) or not.
  assert.equal(need(scan({ 'remote.files': [adFile(INSIDE)] }), 'tool:anydesk').machineWide, false);
  assert.equal(need(scan({ 'remote.services': [adService(INSIDE)] }), 'tool:anydesk').machineWide, true);
  assert.equal(need(scan({ 'remote.files': [adFile(INSIDE)], 'remote.autoruns': [auto('run-key', 'machine', RUNKEY_M, 'AnyDesk', AD, [d(INSIDE, 'reg-key-lastwrite')])] }), 'tool:anydesk').machineWide, true);
  assert.equal(need(scan({ 'remote.uninstall': [unin('HKU', 'AnyDesk', 'AnyDesk', null, null, [d(INSIDE, 'reg-key-lastwrite')])] }), 'tool:anydesk').machineWide, false);
});

test('a fresh copy downloaded in the period, of a tool that was already installed, raises the severity', () => {
  const installed = unin('HKLM32', 'AnyDesk', 'AnyDesk', 'AnyDesk Software GmbH', 'C:\\Program Files (x86)\\AnyDesk', [d('2025-02-01T10:00:00Z', 'folder-created'), d('2025-02-01T10:00:05Z', 'reg-key-lastwrite')]);
  const without = need(scan({ 'remote.uninstall': [installed] }), 'tool:anydesk');
  assert.equal(without.severity, 'info');
  const r = scan({ 'remote.uninstall': [installed], 'remote.files': [adFile(INSIDE)] });
  const f = need(r, 'tool:anydesk');
  assert.equal(f.firstSeen.timing, 'before', 'the earliest date still wins');
  assert.equal(f.severity, 'ask');
  assert.equal(f.severityFrom.newCopy, true);
  assert.match(text(f), /A fresh copy of it was downloaded since the chosen date\./);
});

test('traces without the program: said plainly, and "running now" only pulls the cable when the PC is online', () => {
  const gone = need(scan({ 'remote.prefetch': [pf('ANYDESK.EXE', 'A1B2C3D4', INSIDE, INSIDE)] }), 'tool:anydesk');
  assert.equal(gone.present, false);
  assert.equal(gone.severity, 'action');
  assert.match(gone.why[0], /AnyDesk has been used on this PC: traces of it remain, but the program itself was not found\./);
  const running = { 'quick.processes': [proc(8804, 'AnyDesk.exe', AD, 1, SID, ADF)], 'remote.files': [adFile(INSIDE)] };
  const offline = scan(running);
  assert.equal(offline.online, false);
  assert.ok(text(need(offline, 'tool:anydesk')).includes('It is running now.'));
  assert.ok(!/Disconnect/.test(text(need(offline, 'tool:anydesk'))));
  const online = scan(Object.assign({ 'quick.online': [{ interfaceAlias: 'Ethernet', media: 'wired', connectivity: 'internet' }] }, running));
  assert.equal(online.online, true);
  assert.match(text(need(online, 'tool:anydesk')), /It is running now and this PC is online\. Disconnect this PC from the internet before doing anything else\./);
  assert.ok(!find(online, 'check:quick.online'), 'the online check was drawn on, so it is not also a "nothing found" row');
});

// ---------------------------------------------------------------------------
// 4. Parts of Windows, and tier 4
// ---------------------------------------------------------------------------

const QA = 'C:\\Program Files\\WindowsApps\\MicrosoftCorporationII.QuickAssist_2.0.35.0_x64__8wekyb3d8bbwe\\Microsoft.RemoteAssistance.QuickAssist\\QuickAssist.exe';
const QA_FACTS = { company: 'Microsoft Corporation', product: 'Quick Assist', description: 'Quick Assist', sigStatus: 'Valid', signerName: 'Microsoft Corporation', signerSubject: 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US', isOsBinary: false };
const QA_TEMP = PROFILE + '\\AppData\\Local\\Temp\\QuickAssist\\EBWebView\\Default\\';

test('Quick Assist is on every PC: being there is not a finding, being used is', () => {
  for (const [label, deps] of Object.entries(MATCHERS)) {
    const matcher = deps && deps.matcher;
    const o = matcher ? { matcher } : { matcher: J.defaultMatcher() };
    const there = scan({ 'remote.files': [file(QA, ['tool-folder'], QA_FACTS, [d('2026-12-12T03:00:00Z', 'file-created'), d('2026-12-01T00:00:00Z', 'file-modified')])] }, {}, o);
    assert.ok(!find(there, 'tool:quick-assist'), label + ': an update in the period is not a finding');
    assert.equal(there.partOfWindowsUnused, 1, label);
    assert.equal(there.counts['needs-decision'], 0, label);
    assert.equal(there.summary.headline, 'nothing-found', label);

    const used = scan({
      'remote.files': [file(QA, ['tool-folder'], QA_FACTS, [d('2024-05-01T00:00:00Z', 'file-created'), d('2024-04-01T00:00:00Z', 'file-modified')])],
      'remote.toollogs': [
        tlog('quick-assist.last-session-start', 'profile', QA_TEMP + 'Network Action Predictor', [], [d('2026-12-10T14:05:00Z', 'file-created'), d('2026-12-10T14:05:00Z', 'file-modified')]),
        tlog('quick-assist.last-session-end', 'profile', QA_TEMP + 'Network\\DIPS', [], [d('2026-12-10T14:05:00Z', 'file-created'), d('2026-12-10T14:40:00Z', 'file-modified')]),
      ],
    }, {}, o);
    const f = need(used, 'tool:quick-assist');
    assert.equal(f.kind, 'remote-tool', label);
    assert.equal(f.title, 'Quick Assist', label);
    assert.equal(f.status, 'needs-decision', label);
    assert.equal(f.sessions.length, 1, label);
    assert.deepEqual(used.sessions.map((s) => [s.tool, s.startUtc, s.endUtc, s.basis]), [['quick-assist', '2026-12-10T14:05:00.000Z', '2026-12-10T14:40:00.000Z', 'file-times']], label);
    assert.equal(f.firstSeen.timing, 'inside', label + ': the old program file says nothing; the first sign of use is in the period');
    assert.equal(f.severity, 'action', label);
    assert.ok(!f.evidence.some((e) => e.kind === 'file') || f.firstSeen.utc >= SINCE, label);
    assert.match(text(f), /One remote session shows in its own records since the chosen date/, label);
    assert.equal(used.partOfWindowsUnused, 0, label);
  }
});

test('tier 4 that was already here is context, not a row; tier 4 that is new is a row for context, never for removal', () => {
  const ZM = PROFILE + '\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe';
  const ZF = signed('Zoom Video Communications, Inc.');
  const before = scan({ 'remote.files': [file(ZM, ['user-writable'], ZF, [d(BEFORE, 'file-created'), d(BEFORE, 'file-modified')])], 'remote.prefetch': [pf('ZOOM.EXE', 'B1B2C3D4', BEFORE, '2026-12-11T10:00:00Z')] });
  assert.ok(!find(before, 'tool:zoom'));
  assert.equal(before.counts['needs-decision'], 0);
  assert.deepEqual(before.context.map((x) => [x.tool, x.wording, x.usedSince]), [['zoom', 'context', true]]);
  assert.match(before.context[0].text, /^Zoom is a meeting app\..*It was on this PC before the chosen date and has been used since\.$/);

  const fresh = scan({ 'remote.files': [file(ZM, ['user-writable'], ZF, [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')])], 'quick.processes': [proc(9001, 'Zoom.exe', ZM, 1, SID, ZF)], 'quick.online': [{ interfaceAlias: 'Wi-Fi', media: 'wifi', connectivity: 'internet' }] });
  const f = need(fresh, 'tool:zoom');
  assert.equal(f.kind, 'context-tool');
  assert.equal(f.wording, 'context');
  assert.equal(f.status, 'needs-decision');
  assert.equal(f.severity, 'action', 'timing still sets the severity');
  assert.equal(f.offerRemoval, false);
  assert.match(text(f), /Zoom is a meeting app\./);
  assert.match(text(f), /It is listed for context\. Ask the customer whether they installed it or were asked to\./);
  assert.ok(!/Disconnect|reached with nobody/.test(text(f)), text(f));
  assert.deepEqual(fresh.context, []);
  // A context tool is no reason to reinstall on its own.
  assert.ok(!fresh.reinstall.reasons.some((x) => x.findingIds.includes('tool:zoom')));
});

test('wordingOf: remote control, context, or accessibility', () => {
  assert.equal(J.wordingOf({ tier: 1, kind: 'remote-desktop' }), 'remote-control');
  assert.equal(J.wordingOf({ tier: 3, kind: 'rmm-agent' }), 'remote-control');
  assert.equal(J.wordingOf({ tier: 4, kind: 'tunnel-vpn' }), 'context');
  assert.equal(J.wordingOf({ tier: 4, kind: 'accessibility' }), 'accessibility');
  assert.equal(J.wordingOf({ tier: 1, accessibility: true }), 'accessibility', 'accessibility wins whatever the tier says');
  assert.equal(J.wordingOf({ tier: 9 }), 'context');
  assert.equal(J.wordingOf(null), 'context');
});

// ---------------------------------------------------------------------------
// 5. Syncro states through judgeScan
// ---------------------------------------------------------------------------

const SYNCRO_EXE = 'C:\\Program Files\\RepairTech\\Syncro\\Syncro.Service.exe';
const SERV = signed('Servably, Inc.');
function syncroRows(when, o) {
  const x = o || {};
  const rows = {
    'remote.syncro': [syncroRow('HKLM32', [d(when, 'reg-key-lastwrite'), d(when, 'folder-created')], x.row)],
    'remote.files': [file(SYNCRO_EXE, ['service'], SERV, [d(when, 'file-created'), d(when, 'file-modified')])],
  };
  if (x.live !== false) {
    rows['remote.services'] = [svc('Syncro', 'Syncro', SYNCRO_EXE, [d(when, 'reg-key-lastwrite')], { state: x.running === false ? 'stopped' : 'running' })];
    if (x.running !== false) rows['quick.processes'] = [proc(3410, 'Syncro.Service.exe', SYNCRO_EXE, 0, 'S-1-5-18', SERV)];
  }
  return rows;
}

test('Syncro: ours only when main says the account matched and it was here before the chosen date', () => {
  const ours = scan(syncroRows('2026-03-14T10:12:00Z'), { syncroMatched: true });
  const f = need(ours, 'tool:syncro');
  assert.equal(f.status, 'left');
  assert.equal(f.severity, 'info');
  assert.equal(f.owner.owner, 'ours');
  assert.equal(f.owner.auto, true);
  assert.equal(f.offerRemoval, false);
  assert.equal(ours.counts.left, 1);
  assert.equal(ours.counts['needs-decision'], 0);
  assert.match(text(f), /This Syncro agent reports to our Syncro account\./);
  assert.equal(ours.reinstall.level, 'no-reason-found', 'our own agent is not exposure');

  // The same agent, same dates: a different account. Old or not, it is high severity.
  const theirs = scan(syncroRows('2026-03-14T10:12:00Z'), { syncroMatched: false });
  const g = need(theirs, 'tool:syncro');
  assert.equal(g.firstSeen.timing, 'before');
  assert.equal(g.status, 'needs-decision');
  assert.equal(g.severity, 'action');
  assert.equal(g.owner.syncroState, 'someone-elses');
  assert.equal(g.owner.owner, 'not-recognised');
  assert.equal(theirs.counts.left, 0);
  assert.notEqual(theirs.reinstall.level, 'no-reason-found');
});

test('Syncro: our agent that is installed but not running is asked about, not waved through', () => {
  const r = scan(syncroRows('2026-03-14T10:12:00Z', { running: false, row: { serviceRunning: false } }), { syncroMatched: true });
  const f = need(r, 'tool:syncro');
  assert.equal(f.owner.owner, 'ours');
  assert.equal(f.status, 'needs-decision');
  assert.equal(f.severity, 'ask');
  assert.match(text(f), /Our agent is installed but is not running\. Check whether it was switched off\./);
  assert.deepEqual(r.syncro, { state: 'ours', live: true, running: false });
});

test('Syncro: settings left behind with no service are a leftover, and whose leftover still matters', () => {
  const left = (matched) => {
    const r = scan({ 'remote.syncro': [syncroRow('HKLM32', [d('2026-03-14T10:12:00Z', 'reg-key-lastwrite')], { serviceNames: [], serviceRunning: false })] }, { syncroMatched: matched });
    return [r, need(r, 'tool:syncro')];
  };
  const [r1, mine] = left(true);
  assert.equal(r1.syncro.state, 'leftover-ours');
  assert.equal(mine.severity, 'info');
  assert.equal(mine.present, false);
  assert.match(text(mine), /Settings from our Syncro agent are left on this PC but no Syncro service is installed/);
  const [r2, theirs] = left(false);
  assert.equal(r2.syncro.state, 'leftover-someone-elses');
  assert.equal(theirs.severity, 'ask');
  assert.equal(theirs.status, 'needs-decision');
  assert.match(text(theirs), /someone else's agent was here/);
  const [r3, unknown] = left(null);
  assert.equal(r3.syncro.state, 'leftover');
  assert.equal(unknown.severity, 'info');
  for (const r of [r1, r2, r3]) assert.deepEqual([r.syncro.live, r.syncro.running], [false, false]);
});

test('Syncro: two registry views that disagree take the worse answer', () => {
  const rows = syncroRows('2026-03-14T10:12:00Z');
  rows['remote.syncro'].push(syncroRow('HKLM64', [d('2026-03-14T10:12:00Z', 'reg-key-lastwrite')], { keyPath: 'HKLM\\SOFTWARE\\RepairTech\\Syncro' }));
  const r = scan(rows, { syncroMatched: { HKLM32: true, HKLM64: false } });
  assert.equal(r.syncro.state, 'someone-elses');
  assert.equal(need(r, 'tool:syncro').severity, 'action');
  const both = scan(rows, { syncroMatched: { HKLM32: true, HKLM64: true } });
  assert.equal(both.syncro.state, 'ours');
  assert.equal(need(both, 'tool:syncro').status, 'left');
});

test('Syncro seen by its service but with the account check failed is "cannot tell", and the failed check shows', () => {
  const rows = syncroRows('2026-03-14T10:12:00Z');
  delete rows['remote.syncro'];
  const r = scan(rows, { syncroMatched: true }, { checks: { 'remote.syncro': bad('remote.syncro', 'failed', 'access-denied') } });
  const f = need(r, 'tool:syncro');
  assert.equal(f.owner.owner, 'not-recognised', 'main said "matched", but nothing was read to match: not ours');
  assert.equal(f.status, 'needs-decision');
  assert.equal(r.syncro.state, 'cannot-tell');
  assert.equal(need(r, 'check:remote.syncro').status, 'could-not-check');
});

// ---------------------------------------------------------------------------
// 6. The technician's own labels
// ---------------------------------------------------------------------------

test('owner changes: applied, recorded with the reason, and the tiles follow', () => {
  const fx = load('supremo-helpline');
  const base = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }));
  const change = { owner: 'customers-own', reason: '  Sam uses it with her son  every week ', by: 'JM', atUtc: SCAN };
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, overrides: { 'tool:supremo': change } }));
  invariants(r, 'override');
  const f = need(r, 'tool:supremo');
  assert.equal(f.status, 'left');
  assert.equal(f.owner.owner, 'customers-own');
  assert.equal(f.owner.auto, false);
  assert.equal(f.owner.basis, 'technician');
  assert.deepEqual(f.owner.override, { from: 'not-recognised', to: 'customers-own', reason: 'Sam uses it with her son every week', by: 'JM', atUtc: SCAN, insideWindow: true, keptAlthoughNew: true, contradicts: [] });
  assert.match(text(f), /Marked as "Customer's own" by JM\. Reason given: Sam uses it with her son every week/);
  assert.match(text(f), /Scammers often tell people to keep the program they installed/);
  assert.equal(f.severity, base.findings.find((x) => x.id === 'tool:supremo').severity, 'the label does not rewrite what the PC showed');
  assert.equal(r.counts.left, base.counts.left + 1);
  assert.equal(r.counts['needs-decision'], base.counts['needs-decision'] - 1);
  assert.equal(r.counts.total, base.counts.total);
  assert.deepEqual(r.problems, []);

  // "Old, nobody's" stays open: it is worth removing.
  const old = need(J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, overrides: { 'tool:supremo': { owner: 'old', reason: 'Nobody knows what it is', by: 'JM' } } })), 'tool:supremo');
  assert.equal(old.status, 'needs-decision');
  assert.equal(old.severity, 'info');
  assert.equal(old.offerRemoval, true);

  // Our own agent can be un-marked, with a reason.
  const not = need(J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, overrides: { 'tool:syncro': { owner: 'not-recognised', reason: 'We closed this customer\'s contract in June' } } })), 'tool:syncro');
  assert.equal(not.status, 'needs-decision');
  assert.equal(not.owner.owner, 'not-recognised');
  assert.deepEqual(not.owner.override.contradicts, ['syncro-account-is-ours']);
});

test('owner changes: one with no reason, a made-up label or an id that is not there is refused and said so', () => {
  const fx = load('supremo-helpline');
  const run = (overrides) => J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, overrides }));
  const base = run(undefined);
  // No change at all is not a problem.
  assert.deepEqual(run({ 'tool:supremo': null }).problems, []);
  for (const badChange of [{ owner: 'customers-own' }, { owner: 'customers-own', reason: ' x ' }, { owner: 'friend', reason: 'A friend of the family' }, 'ours', 7]) {
    const r = run({ 'tool:supremo': badChange });
    invariants(r, 'bad override');
    assert.equal(need(r, 'tool:supremo').status, 'needs-decision');
    assert.equal(need(r, 'tool:supremo').owner.override, null);
    assert.equal(r.problems.length, 1, JSON.stringify(badChange));
    assert.match(r.problems[0], /^An owner change was not applied: /);
    assert.deepEqual(r.counts, base.counts);
  }
  const stray = run({ 'tool:teamviewer': { owner: 'ours', reason: 'Ours, honest' }, [fx.expect.helper.id]: { owner: 'ours', reason: 'Ours, honest' } });
  assert.deepEqual(stray.problems, ['2 owner changes were not applied: no remote tool in this scan has the ids they were for.']);
  assert.deepEqual(stray.counts, base.counts);
});

test('owner changes: saying a stranger\'s Syncro is ours is allowed, recorded, and marked as disagreeing with the PC', () => {
  const fx = load('strangers-syncro');
  const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks, overrides: { 'tool:syncro': { owner: 'ours', reason: 'New shop account, set up last week', by: 'JM' } } }));
  const f = need(r, 'tool:syncro');
  assert.equal(f.status, 'left');
  assert.deepEqual(f.owner.override.contradicts, ['syncro-account-differs']);
  assert.match(text(f), /This does not agree with what the PC says: the agent reports to a different Syncro account\./);
  assert.equal(f.owner.syncroState, 'someone-elses', 'what the PC said is kept beside the label');
});

// ---------------------------------------------------------------------------
// 7. New programs: reasons, hiding and never hiding
// ---------------------------------------------------------------------------

const prog = (o) => Object.assign({ path: DL + 'thing.exe', name: 'thing.exe', facts: facts(), origins: [], zone: null, service: false, autorun: false, firewall: null, running: false }, o);
const MOZ = signed('Mozilla Corporation');

test('classifyProgram: what is hidden as routine', () => {
  const cases = [
    ['windows-itself', prog({ path: 'C:\\Windows\\System32\\newthing.exe', facts: facts(MS) })],
    ['windows-itself', prog({ path: 'C:\\Windows\\WinSxS\\amd64_x\\thing.exe', facts: facts(Object.assign({}, signed('Microsoft Windows'), { isOsBinary: null })) })],
    ['routine-publisher', prog({ path: 'C:\\Program Files\\Mozilla Firefox\\updater.exe', facts: facts(MOZ) })],
    ['routine-publisher', prog({ path: PROFILE + '\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', facts: facts(signed('Google LLC')) })],
    ['routine-publisher', prog({ path: 'C:\\Program Files\\Mozilla Firefox\\updater.exe', facts: facts(Object.assign({}, MOZ, { signerName: null, signerSubject: 'CN="MOZILLA  CORPORATION", O=Mozilla Corporation, C=US' })) })],
    ['security-update', prog({ path: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.24090.11-0\\MpCmdRun.exe', facts: facts(signed('Microsoft Corporation')) })],
    ['security-update', prog({ path: 'C:\\Windows\\Temp\\mpam-fe.exe', name: 'mpam-fe.exe', facts: facts(signed('Microsoft Corporation')) })],
    ['our-tools', prog({ path: 'E:\\TM Toolset\\tools\\thing.exe' })],
  ];
  for (const [rule, c] of cases) {
    const got = J.classifyProgram(c, { ourPathPrefixes: ['E:\\TM Toolset\\'] });
    assert.deepEqual([got.place, got.hideRule, got.group], ['hidden', rule, null], c.path);
    assert.deepEqual(got.neverHide, [], c.path);
  }
  // The caller can add the installed antivirus as a routine publisher.
  const av = prog({ path: 'C:\\Program Files\\Example AV\\avupdate.exe', facts: facts(signed('Example Security Ltd')) });
  assert.equal(J.classifyProgram(av).place, 'quiet');
  assert.equal(J.classifyProgram(av, { routinePublishers: ['Example Security Ltd'] }).hideRule, 'routine-publisher');
});

test('classifyProgram: what a routine publisher does NOT get hidden for', () => {
  const shown = (c, why) => { const got = J.classifyProgram(c, { ourPathPrefixes: ['E:\\TM Toolset'] }); assert.equal(got.place, 'finding', why); return got; };
  // The company name inside the file is not a signature.
  shown(prog({ path: 'C:\\Program Files\\Mozilla Firefox\\updater.exe', facts: facts({ company: 'Mozilla Corporation', sigStatus: 'NotSigned' }) }), 'not signed');
  shown(prog({ path: 'C:\\Program Files\\Mozilla Firefox\\updater.exe', facts: facts(Object.assign({}, MOZ, { sigStatus: 'HashMismatch' })) }), 'a broken signature');
  shown(prog({ path: 'C:\\Program Files\\Mozilla Firefox\\updater.exe', facts: facts(Object.assign({}, MOZ, { sigStatus: 'NotChecked' })) }), 'a signature nobody checked');
  // The right signer in the wrong place.
  assert.equal(shown(prog({ path: DL + 'firefox-update.exe', facts: facts(MOZ) }), 'in Downloads').group, 'new-and-unknown');
  // A signer that only looks like one on the list.
  assert.notEqual(J.classifyProgram(prog({ path: 'C:\\Program Files\\Moz\\updater.exe', facts: facts(signed('Mozilla Corporation Ltd')) })).place, 'hidden');
  // A folder that only starts like ours.
  shown(prog({ path: 'E:\\TM Toolset Extras\\thing.exe' }), 'not under our folder');
  // Signed, in Program Files, nothing else to say: listed quietly, not hidden and not a row.
  const quiet = J.classifyProgram(prog({ path: 'C:\\Program Files\\Example App\\app.exe', facts: facts(signed('Example Software Ltd')) }));
  assert.deepEqual([quiet.place, quiet.group, quiet.hideRule], ['quiet', 'new-known-publisher', null]);
});

test('classifyProgram: the never-hide list is tested first and always wins', () => {
  const ms = facts(signed('Microsoft Corporation'));
  const never = (c, rule, group) => {
    const got = J.classifyProgram(c, { ourPathPrefixes: ['E:\\TM Toolset'] });
    assert.equal(got.place, 'finding', rule);
    assert.equal(got.hideRule, null, rule);
    assert.ok(got.neverHide.includes(rule), rule + ' in ' + got.neverHide.join(', '));
    if (group) assert.equal(got.group, group, rule);
    return got;
  };
  // Parts of Windows that hand over the screen, however well signed.
  for (const name of J.NEVER_HIDE.builtInRemote) never(prog({ path: 'C:\\Windows\\System32\\' + name, name, facts: facts(MS) }), 'built-in-remote', 'acts-like-remote-control');
  // Screen-sharing apps from routine publishers, in their usual folders.
  never(prog({ path: PROFILE + '\\AppData\\Local\\Microsoft\\Teams\\current\\Teams.exe', name: 'Teams.exe', facts: ms }), 'screen-sharing-app', 'new-and-unknown');
  for (const name of J.NEVER_HIDE.screenSharing) never(prog({ path: 'C:\\Program Files\\Vendor\\' + name, name, facts: ms }), 'screen-sharing-app');
  // A weak match on the tool list.
  never(prog({ path: 'C:\\Program Files\\Mozilla Firefox\\updater.exe', facts: facts(MOZ), weakMatch: true }), 'weak-list-match');
  // Behaves like remote control: a service plus a firewall rule, even from Microsoft in Program Files.
  never(prog({ path: 'C:\\Program Files\\Microsoft\\thing.exe', facts: ms, service: true, firewall: { queryUser: false } }), 'acts-like-remote-control', 'acts-like-remote-control');
  never(prog({ path: 'C:\\Program Files\\Microsoft\\thing.exe', facts: ms, systemInUserSession: true }), 'acts-like-remote-control');
  never(prog({ path: 'C:\\Program Files\\Microsoft\\thing.exe', facts: ms, service: true, desktopProcess: true }), 'acts-like-remote-control');
  never(prog({ path: 'C:\\Program Files\\Microsoft\\thing.exe', facts: ms, origins: ['typed-name'] }), 'acts-like-remote-control');
  // A remote-sounding name with persistence "behaves like remote control"
  // when the file is not validly signed, or is where no administrator rights
  // are needed, or has a firewall rule as well...
  never(prog({ path: 'C:\\Program Files\\Vendor\\RemoteHelper.exe', name: 'RemoteHelper.exe', autorun: true }), 'acts-like-remote-control');
  never(prog({ path: PROFILE + '\\AppData\\Local\\Vendor\\RemoteHelper.exe', name: 'RemoteHelper.exe', facts: ms, autorun: true }), 'acts-like-remote-control');
  never(prog({ path: 'C:\\Tools\\RemoteHelper.exe', name: 'RemoteHelper.exe', facts: ms, autorun: true }), 'acts-like-remote-control');
  never(prog({ path: 'C:\\Program Files\\Microsoft\\RemoteHelper.exe', name: 'RemoteHelper.exe', facts: ms, autorun: true, firewall: { queryUser: false } }), 'acts-like-remote-control');
  // ...but, after review (FP-01), NOT on the name alone when it is validly
  // signed in Program Files: that is every maker's "Support Assistant" and
  // every printer's "Remote Setup". The old expectation here (never hidden,
  // "behaves like remote control") made those 'action' rows on every HP PC.
  const maker = J.classifyProgram(prog({ path: 'C:\\Program Files\\Microsoft\\RemoteHelper.exe', name: 'RemoteHelper.exe', facts: ms, autorun: true }));
  assert.deepEqual([maker.place, maker.hideRule, maker.neverHide], ['hidden', 'routine-publisher', []]);
  const otherSigner = J.classifyProgram(prog({ path: 'C:\\Program Files\\Example\\RemoteHelper.exe', name: 'RemoteHelper.exe', facts: facts(signed('Example Software Ltd')), service: true }));
  assert.deepEqual([otherSigner.place, otherSigner.group, otherSigner.neverHide], ['finding', 'new-and-unknown', []]);
  // A typed name too short to search with is ignored (TN-01).
  assert.ok(!J.classifyProgram(prog({ path: 'C:\\Program Files\\Microsoft\\thing.exe', facts: ms, origins: ['typed-name'] }), { typedNameUsable: false }).reasons.includes('typed-name'));
  // Not signed, somewhere that needs no administrator rights: even in our own folder's name? No: our folder is ours.
  never(prog({ path: DL + 'thing.exe' }), 'unsigned-in-user-folder', 'new-and-unknown');
  for (const sigStatus of J.NEVER_HIDE.unsignedStatuses) never(prog({ path: PROFILE + '\\AppData\\Local\\Google\\x.exe', facts: facts(Object.assign({}, signed('Google LLC'), { sigStatus })) }), 'unsigned-in-user-folder');
  // "Not checked" is not "not signed".
  assert.ok(!J.classifyProgram(prog({ path: DL + 'thing.exe', facts: facts({ sigStatus: 'NotChecked' }) })).neverHide.includes('unsigned-in-user-folder'));
  // Never-hide beats even "our own tools": a scammer still connected can drop files on the stick.
  never(prog({ path: 'E:\\TM Toolset\\quickassist.exe', name: 'quickassist.exe', facts: facts(MS) }), 'built-in-remote');
});

test('classifyProgram: reasons are explicit, each has plain words, and a remote-sounding name alone is not "acts like remote control"', () => {
  const all = J.classifyProgram(prog({
    path: DL + 'RemoteSupport.exe', name: 'RemoteSupport.exe', facts: facts({ description: 'Helpdesk viewer' }), origins: ['user-writable', 'typed-name'],
    zone: { fromInternet: true, host: 'files.example' }, service: true, autorun: true, firewall: { queryUser: true }, running: true, systemInUserSession: true, desktopProcess: true, weakMatch: true, duringSession: true,
  }));
  assert.deepEqual(all.reasons, ['system-in-user-session', 'service-plus-desktop-process', 'typed-name', 'weak-list-match', 'runs-as-service', 'starts-with-windows',
    'firewall-prompt-allowed', 'remote-sounding-name', 'arrived-during-session', 'downloaded', 'user-folder', 'not-signed', 'running-now']);
  for (const id of all.reasons) assert.ok(typeof J.PROGRAM_REASONS[id] === 'string' && J.PROGRAM_REASONS[id].length > 10, id);
  for (const [id, words] of Object.entries(J.PROGRAM_REASONS)) assert.match(words, /^[A-Z].*\.$/, id);

  const named = J.classifyProgram(prog({ path: 'C:\\Program Files\\Example\\RemoteSupport.exe', name: 'RemoteSupport.exe', facts: facts(signed('Example Software Ltd')) }));
  assert.ok(named.reasons.includes('remote-sounding-name'));
  assert.equal(named.place, 'quiet', 'a name is a reason for ranking, never a finding on its own');
  const fwOnly = J.classifyProgram(prog({ path: 'C:\\Program Files\\Example\\game.exe', name: 'game.exe', facts: facts(signed('Example Software Ltd')), firewall: { queryUser: false } }));
  assert.deepEqual([fwOnly.place, fwOnly.reasons.includes('firewall-rule')], ['quiet', true], 'a firewall rule alone is what any game has');
  // Words inside other words do not count ("Desktop" is not "desk").
  assert.ok(!J.classifyProgram(prog({ path: 'C:\\Program Files\\Example\\DesktopClock.exe', name: 'DesktopClock.exe', facts: facts(signed('Example Software Ltd')) })).reasons.includes('remote-sounding-name'));
  assert.ok(J.classifyProgram(prog({ path: 'C:\\Program Files\\Example\\HelpDesk.exe', name: 'HelpDesk.exe', facts: facts(signed('Example Software Ltd')) })).reasons.includes('remote-sounding-name'));
  // Windows' run records are all capitals with no gaps: a short list of parts is looked for inside the name.
  const sounds = (name) => J.classifyProgram(prog({ path: null, name, facts: null, ranOnly: true })).reasons.includes('remote-sounding-name');
  for (const name of ['REMOTESUPPORT.EXE', 'PCHELPDESKTOOL.EXE', 'SUPPORTCONNECT.EXE', 'ULTRAVNCLITE.EXE', 'FASTASSIST.EXE']) assert.equal(sounds(name), true, name);
  for (const name of ['DESKTOPCLOCK.EXE', 'CONTROL.EXE', 'PHOTOVIEWER.EXE', 'NOTEPAD.EXE', 'SETUP.EXE']) assert.equal(sounds(name), false, name);
  for (const part of J.REMOTE_NAME_PARTS) assert.ok(part.length >= 3 && part === part.toLowerCase(), part);
  // Control Panel is control.exe: the name alone is not a reason. Every other rule still applies to it.
  assert.deepEqual(J.NOT_REMOTE_NAMES, ['control.exe']);
  assert.ok(J.classifyProgram(prog({ path: DL + 'control.exe', name: 'control.exe' })).neverHide.includes('unsigned-in-user-folder'));
  assert.equal(sounds('REMOTECONTROL.EXE'), true);
  // Signature wording.
  const sigReason = (sigStatus) => J.classifyProgram(prog({ facts: facts({ sigStatus }) })).reasons.filter((x) => /sign/.test(x));
  assert.deepEqual(sigReason('Valid'), ['signed']);
  assert.deepEqual(sigReason('NotSigned'), ['not-signed']);
  assert.deepEqual(sigReason('HashMismatch'), ['signature-not-valid']);
  assert.deepEqual(sigReason('NotChecked'), ['signature-not-checked']);
  assert.deepEqual(sigReason('CheckFailed'), ['signature-not-checked']);
});

test('new programs: what is hidden is counted and listed, never dropped', () => {
  const r = scan({
    'newprog.files': [
      file('C:\\Program Files\\Mozilla Firefox\\updater.exe', [], MOZ, [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')]),
      file('C:\\Windows\\System32\\newthing.exe', [], MS, [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')]),
      file('E:\\TM Toolset\\tools\\ourtool.exe', [], null, [d('2026-12-20T10:00:00Z', 'file-created'), d(BEFORE, 'file-modified')]),
      file('C:\\Program Files\\Example App\\app.exe', [], signed('Example Software Ltd'), [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')]),
      file('C:\\Program Files\\Old App\\old.exe', [], signed('Example Software Ltd'), [d(BEFORE, 'file-created'), d(BEFORE, 'file-modified')]),
    ],
  }, { ourPathPrefixes: ['E:\\TM Toolset'] });
  assert.equal(r.counts['needs-decision'], 0);
  assert.equal(r.newPrograms.listed, 0);
  assert.equal(r.newPrograms.hidden.total, 3);
  assert.deepEqual(r.newPrograms.hidden.byRule.map((x) => [x.rule, x.text, x.count, x.items[0].name]).sort(), [
    ['our-tools', 'Our own tools', 1, 'ourtool.exe'],
    ['routine-publisher', 'Updates and programs from well-known publishers, in their usual folders', 1, 'updater.exe'],
    ['windows-itself', 'Part of Windows', 1, 'newthing.exe'],
  ]);
  assert.equal(r.newPrograms.hidden.byRule.find((x) => x.rule === 'routine-publisher').items[0].signer, 'Mozilla Corporation');
  assert.deepEqual(r.newPrograms.knownPublisher.items.map((x) => [x.name, x.signer]), [['app.exe', 'Example Software Ltd']]);
  assert.equal(r.newPrograms.hereBefore, 1);
  assert.match(need(r, 'check:newprog.files').why[0], /^5 items were looked at\. Nothing among them needs a decision\.$/);
});

test('new programs: the rows, their groups and their reasons', () => {
  const HELP = PROFILE + '\\AppData\\Roaming\\HelpTool\\helptool.exe';
  const SVC_GONE = 'C:\\ProgramData\\wus\\wus.exe';
  const r = scan({
    'quick.processes': [proc(7001, 'helptool.exe', HELP, 1, 'S-1-5-18', null)],
    'newprog.files': [
      file(HELP, ['user-writable'], null, [d(INSIDE, 'file-created'), d(INSIDE, 'file-modified')], { zoneText: '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://files.example/get?key=made-up-token\r\n' }),
      file(DL + 'invoice-viewer.exe', ['user-writable'], signed('Example Software Ltd'), [d(INSIDE, 'file-created'), d(BEFORE, 'file-modified')]),
    ],
    'newprog.services': [svc('WinUpdSvc', 'Windows Update Helper', SVC_GONE, [d('2026-12-10T14:20:00Z', 'service-7045')], { exeExists: false, state: 'stopped' })],
    'newprog.firewall': [fw('{0F1E2D3C-0009-4A5B-8C9D-000000000009}', 'helptool', HELP, [d('2026-12-10T14:01:00Z', 'event-time')], { queryUser: true })],
    'remote.autoruns': [auto('run-key', 'machine', RUNKEY_M, 'HelpTool', HELP, [d(INSIDE, 'reg-key-lastwrite')])],
    'newprog.prefetch': [
      pf('HELPTOOL.EXE', 'C1B2C3D4', INSIDE, '2026-12-20T08:00:00Z'),
      pf('MSTSC.EXE', 'D1B2C3D4', '2026-12-10T14:30:00Z', '2026-12-10T14:30:00Z'),
      pf('CALC.EXE', 'E1B2C3D4', '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z'),
      pf('SUPPORTCONNECT.EXE', 'F1B2C3D4', '2026-12-10T14:10:00Z', '2026-12-10T14:10:00Z'),
    ],
  });
  const help = need(r, 'prog:' + S.pathKey(HELP));
  assert.equal(help.group, 'acts-like-remote-control');
  assert.equal(help.severity, 'action');
  assert.deepEqual(help.reasons.map((x) => x.id), ['system-in-user-session', 'starts-with-windows', 'firewall-prompt-allowed', 'downloaded', 'user-folder', 'not-signed', 'running-now']);
  assert.equal(help.reasons.find((x) => x.id === 'downloaded').text, 'It was downloaded from files.example.');
  assert.ok(!JSON.stringify(r).includes('made-up-token'), 'the rest of a download address is never kept');
  assert.equal(help.runningNow, true);
  assert.equal(help.machineWide, true);
  assert.deepEqual(help.checkIds.sort(), ['newprog.files', 'newprog.firewall', 'newprog.prefetch', 'quick.processes', 'remote.autoruns'].sort());
  assert.match(text(help), /it behaves like one\. That is "looks like", not "is"\./);

  const viewer = need(r, 'prog:' + S.pathKey(DL + 'invoice-viewer.exe'));
  assert.equal(viewer.group, 'new-and-unknown');
  assert.equal(viewer.severity, 'ask');
  assert.deepEqual(viewer.signature, { status: 'Valid', signer: 'Example Software Ltd' });
  assert.match(text(viewer), /It is signed by Example Software Ltd\. Signed does not mean safe: remote-control programs are signed too\./);

  const gone = need(r, 'prog:' + S.pathKey(SVC_GONE));
  assert.equal(gone.present, false);
  assert.deepEqual(gone.persistence, ['service', 'starts-with-windows']);
  assert.equal(gone.severity, 'action', 'a service is persistence');
  assert.ok(gone.reasons.some((x) => x.id === 'file-gone'));

  const rdp = need(r, 'prog:ran:mstsc.exe');
  assert.equal(rdp.group, 'acts-like-remote-control');
  assert.equal(rdp.present, true);
  assert.equal(rdp.path, null);
  assert.ok(rdp.reasons.some((x) => x.id === 'built-in-remote'));

  // Known only from Windows' record of it running: whether the file is still there is not known, and that is said.
  const support = need(r, 'prog:ran:supportconnect.exe');
  assert.equal(support.present, null);
  assert.equal(support.group, 'new-and-unknown');
  assert.deepEqual(support.reasons.map((x) => x.id), ['remote-sounding-name', 'ran-no-file-seen']);
  assert.ok(!support.reasons.some((x) => x.id === 'file-gone'), 'it does not claim the file has gone');
  assert.match(text(support), /It may have been deleted since, or it may be an older program that was run for the first time\./);

  assert.ok(!find(r, 'prog:ran:calc.exe'));
  assert.deepEqual(r.newPrograms.ranNotMatched.items.map((x) => [x.name, x.whenUtc]), [['CALC.EXE', '2026-12-11T10:00:00Z']]);
  assert.equal(r.newPrograms.listed, 5);
  assert.equal(r.counts['needs-decision'], 5);
  // "Acts like remote control" comes before "new and unknown".
  const groups = r.findings.filter((f) => f.kind === 'new-program').map((f) => f.group);
  assert.deepEqual(groups, groups.slice().sort());
  // The advice: a service whose program has gone is an unidentified program that had administrator rights.
  assert.equal(r.reinstall.level, 'recommend');
  const admin = r.reinstall.reasons.find((x) => x.id === 'unidentified-admin-program');
  assert.deepEqual(admin.findingIds.sort(), [help.id, gone.id].sort());
});

test('new programs: what the customer remembers it being called puts a run record in the list', () => {
  const rows = { 'newprog.prefetch': [pf('PCFIXPRO.EXE', 'A9B2C3D4', INSIDE, INSIDE)] };
  const without = scan(rows);
  assert.equal(without.counts['needs-decision'], 0);
  assert.equal(without.newPrograms.ranNotMatched.count, 1);
  const r = scan(rows, { typedName: ' PCFix ' });
  const f = need(r, 'prog:ran:pcfixpro.exe');
  assert.equal(f.group, 'acts-like-remote-control');
  assert.deepEqual(f.reasons.map((x) => x.id), ['typed-name', 'ran-no-file-seen']);
  assert.equal(f.present, null, 'a run record has no folder in it: whether the file is still there is not known');
  assert.equal(f.firstSeen.source, 'prefetch-created');
  // Two letters are too few to go on.
  assert.equal(scan(rows, { typedName: 'pc' }).counts['needs-decision'], 0);
});

test('new programs: only dates that move are "may just have updated", listed apart and not as a row', () => {
  const r = scan({ 'newprog.uninstall': [unin('HKLM64', 'ExampleApp', 'Example App', 'Example Software Ltd', null, [d('2026-12-12T00:00:00Z', 'uninstall-installdate'), d('2026-12-12T03:00:00Z', 'reg-key-lastwrite')])] });
  assert.equal(r.counts['needs-decision'], 0);
  assert.deepEqual(r.newPrograms.dateUncertain.items.map((x) => x.name), ['Example App']);
  // After review (FC-07): it is not a row of its own, but it is not waved
  // through either. The check that found it reads "could not check" and says
  // how many, and the advice is never "no reason found" on the strength of it.
  const row = need(r, 'check:newprog.uninstall');
  assert.deepEqual([row.status, row.reasons], ['could-not-check', ['dates-not-known']]);
  assert.match(row.why[0], /One program this check found has no date we can rely on.*listed under "Date not known"/);
  assert.equal(r.summary.headline, 'could-not-check');
  assert.equal(r.reinstall.level, 'offer');
  assert.ok(!r.reinstall.reasons.some((x) => x.id === 'checks-could-not-run'), 'the check did run');
  assert.equal(r.reinstall.grounds.find((g) => g.id === 'nothing-else-found').state, 'not-known');
  // With a folder made in the period it is a row, and says the publisher is unconfirmed.
  const fresh = scan({ 'newprog.uninstall': [unin('HKLM64', 'ExampleApp', 'Example App', 'Example Software Ltd', 'C:\\Program Files\\Example App', [d(INSIDE, 'folder-created'), d(INSIDE, 'reg-key-lastwrite')])] });
  const f = need(fresh, 'prog:installed:HKLM64|exampleapp');
  assert.equal(f.title, 'Example App');
  assert.ok(f.reasons.some((x) => x.id === 'publisher-not-verified'));
  assert.equal(f.present, true);
});

test('new programs: about fifteen rows are shown; the rest are collapsed but are still rows and still counted', () => {
  const n = 20;
  const files = Array.from({ length: n }, (_, i) => file(DL + 'tool-' + String(i).padStart(2, '0') + '.exe', ['user-writable'], null, [d('2026-12-10T14:' + String(10 + i) + ':00Z', 'file-created'), d(BEFORE, 'file-modified')]));
  const r = scan({ 'newprog.files': files });
  assert.equal(J.NEW_PROGRAM_RULES.visibleCap, 15);
  assert.equal(r.newPrograms.listed, n);
  assert.equal(r.newPrograms.collapsed, n - 15);
  const rows = r.findings.filter((f) => f.kind === 'new-program');
  assert.equal(rows.length, n);
  assert.equal(rows.filter((f) => f.collapsed).length, 5);
  assert.deepEqual(rows.map((f) => f.collapsed), Array.from({ length: n }, (_, i) => i >= 15), 'the collapsed ones are the last ones');
  assert.equal(r.counts['needs-decision'], n, 'collapsed rows are counted like any other');
  assert.equal(r.counts.total, r.findings.length);
  // Earliest first within the same group and severity.
  assert.equal(rows[0].title, 'tool-00.exe');
});

test('readZone keeps the zone and the host only', () => {
  assert.deepEqual(J.readZone('[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://www.example/landing?ref=abc\r\nHostUrl=https://user:pw@dl.files.example:8443/get/Supremo.exe?session=made-up-token#frag\r\n'),
    { zoneId: 3, fromInternet: true, host: 'dl.files.example', referrerHost: 'www.example' });
  assert.deepEqual(J.readZone('[ZoneTransfer]\nZoneId=4\n'), { zoneId: 4, fromInternet: true, host: null, referrerHost: null });
  assert.deepEqual(J.readZone('[ZoneTransfer]\r\nZoneId=1\r\nHostUrl=about:internet\r\n'), { zoneId: 1, fromInternet: false, host: null, referrerHost: null });
  assert.deepEqual(J.readZone('ZoneId=banana'), { zoneId: null, fromInternet: false, host: null, referrerHost: null });
  assert.equal(J.readZone(null), null);
  assert.equal(J.readZone(''), null);
});

// ---------------------------------------------------------------------------
// 8. Tiles
// ---------------------------------------------------------------------------

test('countTiles: counted from the rows and nothing else; a row no tile counts is an error, not a silent gap', () => {
  assert.deepEqual(J.countTiles([]), { 'needs-decision': 0, fixed: 0, left: 0, clear: 0, 'could-not-check': 0, total: 0 });
  assert.deepEqual(J.countTiles(null), { 'needs-decision': 0, fixed: 0, left: 0, clear: 0, 'could-not-check': 0, total: 0 });
  const rows = [{ status: 'needs-decision' }, { status: 'fixed' }, { status: 'fixed' }, { status: 'left' }, { status: 'clear' }, { status: 'could-not-check' }];
  assert.deepEqual(J.countTiles(rows), { 'needs-decision': 1, fixed: 2, left: 1, clear: 1, 'could-not-check': 1, total: 6 });
  assert.throws(() => J.countTiles([{ status: 'ignored' }]), /no tile counts/);
  assert.throws(() => J.countTiles([{}]), /no tile counts/);
  assert.throws(() => J.countTiles([null]), /no tile counts/);
  assert.throws(() => J.countTiles([{ status: 'total' }]), /no tile counts/);
  assert.throws(() => J.countTiles([{ status: 'toString' }]), /no tile counts/);
});

// ---------------------------------------------------------------------------
// 9. "Should Windows be reinstalled?"
// ---------------------------------------------------------------------------

const AD_TRACE = 'C:\\ProgramData\\AnyDesk\\connection_trace.txt';
const adSessions = (...times) => tlog('anydesk.trace-connections', 'machine', AD_TRACE, times.map((t) => 'Incoming    ' + t + '    User    123456789    123456789'), [d('2026-12-10T14:09:00Z', 'file-created'), d('2026-12-11T02:11:00Z', 'file-modified')]);
const portable = (...times) => ({ 'remote.files': [adFile(INSIDE)], 'remote.toollogs': [adSessions(...times)] });
const installed = (...times) => ({ 'remote.files': [adFile(INSIDE, AD_INSTALLED)], 'remote.services': [adService(INSIDE)], 'remote.toollogs': [adSessions(...times)] });
const reasonIds = (r) => r.reinstall.reasons.map((x) => x.id);

test('reinstall: the thresholds are one documented table, and every level has words', () => {
  assert.deepEqual(J.REINSTALL_THRESHOLDS, { sameCallMinutes: 90, laterSessionNeedsUnattendedAccess: true, callMarginMinutes: 30, longSessionHours: 0, perUserPersistenceCounts: true, notApplicableCounts: false });
  assert.ok(Object.isFrozen(J.REINSTALL_THRESHOLDS));
  assert.deepEqual(Object.keys(J.REINSTALL_TEXT), S.REINSTALL_LEVELS);
  // After review: the two reasons that began as local additions are in the
  // contract, and the judgement uses the contract's table and nothing else.
  assert.equal(J.REINSTALL_REASONS, S.REINSTALL_REASONS);
  assert.equal(J.LOCAL_REINSTALL_REASONS, undefined);
  assert.equal(S.REINSTALL_REASONS['unidentified-program-persists'].level, 'recommend');
  assert.equal(S.REINSTALL_REASONS['grounds-not-confirmed'].level, 'offer');
});

test('reinstall: recommend when a session happened with nobody at the PC', () => {
  // Installed as a service (unattended access), one session in the afternoon and one in the night.
  const r = scan(installed('2026-12-10, 14:09', '2026-12-11, 02:11'));
  assert.equal(r.sessions.length, 2);
  assert.equal(r.reinstall.level, 'recommend');
  assert.deepEqual(reasonIds(r), ['unattended-sessions-outside-call', 'admin-level-remote-control']);
  assert.equal(r.reinstall.grounds.find((g) => g.id === 'session-during-call-only').state, 'not-met');
  assert.equal(r.reinstall.grounds.find((g) => g.id === 'portable-tool-only').state, 'not-met');

  // One session only: nothing was outside the first one.
  const one = scan(installed('2026-12-10, 14:09'));
  assert.deepEqual(reasonIds(one), ['admin-level-remote-control']);
  assert.equal(one.reinstall.level, 'offer');

  // A second session within the same call (default: 90 minutes) is not "outside".
  assert.equal(scan(installed('2026-12-10, 14:09', '2026-12-10, 15:20')).reinstall.level, 'offer');
  assert.equal(scan(installed('2026-12-10, 14:09', '2026-12-10, 15:20'), {}, { thresholds: { sameCallMinutes: 30 } }).reinstall.level, 'recommend');
  assert.equal(scan(installed('2026-12-10, 14:09', '2026-12-10, 15:40')).reinstall.level, 'recommend');
});

test('reinstall: a later session with a run-once tool is not "nobody at the PC" unless the owner says it should count', () => {
  const rows = portable('2026-12-10, 14:09', '2026-12-11, 02:11');
  const r = scan(rows);
  assert.deepEqual(need(r, 'tool:anydesk').persistence, []);
  assert.ok(!reasonIds(r).includes('unattended-sessions-outside-call'), 'no unattended access: the customer most likely let them in again');
  assert.equal(r.reinstall.level, 'offer');
  const strict = scan(rows, {}, { thresholds: { laterSessionNeedsUnattendedAccess: false } });
  assert.equal(strict.reinstall.level, 'recommend');
  assert.ok(reasonIds(strict).includes('unattended-sessions-outside-call'));
});

test('reinstall: a long single session counts only when the owner sets a limit', () => {
  const qa = (endMod) => ({
    'remote.toollogs': [
      tlog('quick-assist.last-session-start', 'profile', QA_TEMP + 'Network Action Predictor', [], [d('2026-12-10T14:05:00Z', 'file-created'), d('2026-12-10T14:05:00Z', 'file-modified')]),
      tlog('quick-assist.last-session-end', 'profile', QA_TEMP + 'Network\\DIPS', [], [d('2026-12-10T14:05:00Z', 'file-created'), d(endMod, 'file-modified')]),
    ],
  });
  const long = qa('2026-12-10T19:05:00Z');
  assert.ok(!reasonIds(scan(long)).includes('unattended-sessions-outside-call'), 'the rule is off by default');
  assert.ok(reasonIds(scan(long, {}, { thresholds: { longSessionHours: 3 } })).includes('unattended-sessions-outside-call'));
  assert.ok(!reasonIds(scan(qa('2026-12-10T15:05:00Z'), {}, { thresholds: { longSessionHours: 3 } })).includes('unattended-sessions-outside-call'));
});

test('reinstall: recommend when an unidentified unsigned program with persistence remains', () => {
  const HELP = PROFILE + '\\AppData\\Roaming\\WinHelper\\winhelper.exe';
  const helper = (extra) => file(HELP, ['user-writable'], extra || null, [d(INSIDE, 'file-created'), d(INSIDE, 'file-modified')]);
  const runKey = (scope) => auto('run-key', scope, scope === 'machine' ? RUNKEY_M : RUNKEY_U, 'WinHelper', HELP, [d(INSIDE, 'reg-key-lastwrite')]);

  const perUser = scan({ 'newprog.files': [helper()], 'remote.autoruns': [runKey('profile')] });
  assert.equal(perUser.reinstall.level, 'recommend');
  assert.deepEqual(reasonIds(perUser), ['unidentified-program-persists']);
  // The owner can decide that only persistence needing administrator rights counts.
  const lenient = scan({ 'newprog.files': [helper()], 'remote.autoruns': [runKey('profile')] }, {}, { thresholds: { perUserPersistenceCounts: false } });
  assert.notEqual(lenient.reinstall.level, 'recommend');
  assert.equal(lenient.reinstall.level, 'offer', 'still not "no reason found": an unexplained program is open');
  assert.deepEqual(reasonIds(lenient), ['grounds-not-confirmed']);

  const machine = scan({ 'newprog.files': [helper()], 'remote.autoruns': [runKey('machine')] });
  assert.deepEqual(reasonIds(machine), ['unidentified-admin-program']);
  assert.equal(machine.reinstall.level, 'recommend');

  // No persistence: not a reason to recommend.
  assert.notEqual(scan({ 'newprog.files': [helper()] }).reinstall.level, 'recommend');
  // Signed with persistence: not "unsigned", so not this reason.
  assert.notEqual(scan({ 'newprog.files': [helper(signed('Example Software Ltd'))], 'remote.autoruns': [runKey('profile')] }).reinstall.level, 'recommend');
  // A signature nobody checked is not the same as unsigned.
  assert.notEqual(scan({ 'newprog.files': [helper({ sigStatus: 'NotChecked' })], 'remote.autoruns': [runKey('profile')] }).reinstall.level, 'recommend');
  // A broken signature is.
  assert.equal(scan({ 'newprog.files': [helper({ sigStatus: 'HashMismatch' })], 'remote.autoruns': [runKey('profile')] }).reinstall.level, 'recommend');
});

test('reinstall: recommend when the technician or a later check reports cleared logs, malware, deep changes or a repeat', () => {
  for (const [fact, id] of [['logsCleared', 'logs-cleared'], ['malwareFound', 'malware-found'], ['deepPersistence', 'deep-persistence'], ['repeatIncident', 'repeat-incident']]) {
    const r = scan({}, { facts: { [fact]: true } });
    assert.equal(r.reinstall.level, 'recommend', fact);
    assert.deepEqual(reasonIds(r), [id], fact);
    assert.equal(r.reinstall.reasons[0].text, S.REINSTALL_REASONS[id].note, fact);
    assert.equal(scan({}, { facts: { [fact]: false } }).reinstall.level, 'no-reason-found', fact + ' false');
    assert.equal(scan({}, { facts: { [fact]: 'yes' } }).reinstall.level, 'no-reason-found', fact + ': only true counts');
  }
  // Protection off matters when an unidentified program is there too.
  assert.equal(scan({}, { facts: { protectionOff: true } }).reinstall.level, 'no-reason-found');
  const withProgram = scan({ 'newprog.files': [file(DL + 'thing.exe', ['user-writable'], null, [d(INSIDE, 'file-created'), d(INSIDE, 'file-modified')])] }, { facts: { protectionOff: true } });
  assert.deepEqual(reasonIds(withProgram), ['protection-off-and-unknown-program']);
  assert.equal(withProgram.reinstall.level, 'recommend');
});

test('reinstall: offer, with the reason, for each thing that leaves doubt', () => {
  for (const [facts_, id] of [[{ dateUncertain: true }, 'date-uncertain'], [{ profilesNotChecked: true }, 'profile-not-checked'], [{ profilesNotChecked: 2 }, 'profile-not-checked'], [{ customerWantsCertainty: true }, 'customer-wants-certainty'], [{ adminApprovalSeen: true }, 'admin-level-remote-control']]) {
    const r = scan({}, { facts: facts_ });
    assert.equal(r.reinstall.level, 'offer', id);
    assert.deepEqual(reasonIds(r), [id], id);
  }
  assert.equal(scan({}, { facts: { profilesNotChecked: 0 } }).reinstall.level, 'no-reason-found');
  // An administrator account while someone had control.
  const admin = scan(portable('2026-12-10, 14:09'), { facts: { standardUser: false, adminApprovalSeen: false } });
  assert.deepEqual(reasonIds(admin), ['admin-level-remote-control']);
  assert.match(admin.reinstall.reasons[0].details.join(' '), /The account is an administrator/);
});

test('reinstall: "no reason found" needs every ground met, and is never given on trust', () => {
  // A run-once tool, one session during the call. Nothing known about the account: offer.
  const unknown = scan(portable('2026-12-10, 14:09'));
  assert.equal(unknown.reinstall.level, 'offer');
  assert.deepEqual(reasonIds(unknown), ['grounds-not-confirmed']);
  assert.match(unknown.reinstall.reasons[0].details[0], /^Not confirmed: A standard account, and no administrator approval in the period\./);
  assert.deepEqual(unknown.reinstall.grounds.map((g) => [g.id, g.state]), [
    ['standard-user-no-admin-approval', 'not-known'], ['portable-tool-only', 'met'], ['session-during-call-only', 'met'], ['logs-reach-back', 'met'], ['nothing-else-found', 'met'],
  ]);
  // The same, on a standard account with no administrator approval seen: no reason found.
  const safe = scan(portable('2026-12-10, 14:09'), { facts: { standardUser: true, adminApprovalSeen: false } });
  assert.equal(safe.reinstall.level, 'no-reason-found');
  assert.deepEqual(safe.reinstall.reasons, []);
  assert.ok(safe.reinstall.grounds.every((g) => g.state === 'met'));
  assert.equal(safe.counts['needs-decision'], 1, 'the tool itself still needs a decision');
  // Half the answer is not enough.
  assert.equal(scan(portable('2026-12-10, 14:09'), { facts: { standardUser: true } }).reinstall.level, 'offer');
  // A tool that was used but whose sessions cannot be seen: not known, so offer.
  const blind = scan({ 'remote.files': [adFile(INSIDE)] }, { facts: { standardUser: true, adminApprovalSeen: false } });
  assert.equal(blind.reinstall.grounds.find((g) => g.id === 'session-during-call-only').state, 'not-known');
  assert.equal(blind.reinstall.level, 'offer');
  // Nothing at all: every ground is met or does not apply.
  const nothing = scan({});
  assert.equal(nothing.reinstall.level, 'no-reason-found');
  assert.deepEqual(nothing.reinstall.grounds.map((g) => g.state), ['not-applicable', 'not-applicable', 'not-applicable', 'met', 'met']);
  for (const g of nothing.reinstall.grounds) assert.equal(g.text, S.REINSTALL_REASONS[g.id].note);
});

test('reinstall: a tool marked as kept by the customer still counts; one marked as ours does not', () => {
  const rows = installed('2026-12-10, 14:09', '2026-12-11, 02:11');
  const kept = scan(rows, { overrides: { 'tool:anydesk': { owner: 'customers-own', reason: 'Sam says her son set it up' } } });
  assert.equal(need(kept, 'tool:anydesk').status, 'left');
  assert.equal(kept.reinstall.level, 'recommend', 'a label does not make the night-time session go away');
  const ours = scan(rows, { overrides: { 'tool:anydesk': { owner: 'ours', reason: 'We used AnyDesk on this job' } } });
  assert.equal(ours.reinstall.level, 'no-reason-found');
});

test('reinstallAdvice on its own: odd input, and the technician changing the level', () => {
  assert.throws(() => J.reinstallAdvice({ findings: [] }), TypeError);
  assert.throws(() => J.reinstallAdvice(null), TypeError);
  const none = J.reinstallAdvice({ findings: null, sessions: 'x', facts: 7, sinceUtc: SINCE });
  assert.equal(none.level, 'no-reason-found');
  assert.equal(none.computedLevel, 'no-reason-found');
  assert.equal(none.override, null);

  // Raising is free.
  const up = J.overrideReinstall(none, { level: 'recommend', by: 'JM' });
  assert.equal(up.ok, true);
  assert.equal(up.advice.level, 'recommend');
  assert.equal(up.advice.text, J.REINSTALL_TEXT.recommend);
  assert.equal(up.advice.computedLevel, 'no-reason-found', 'what the app worked out is kept');
  assert.deepEqual(up.advice.override, { from: 'no-reason-found', to: 'recommend', lowered: false, reason: null, by: 'JM' });
  assert.equal(none.level, 'no-reason-found', 'the advice passed in is not changed');

  // Lowering needs a typed reason, which is kept for the report.
  const rec = J.reinstallAdvice({ findings: [], facts: { logsCleared: true }, sinceUtc: SINCE });
  assert.equal(rec.level, 'recommend');
  assert.deepEqual(J.overrideReinstall(rec, { level: 'offer' }), { ok: false, error: 'Type a reason for lowering the advice. It is printed on the report.' });
  assert.equal(J.overrideReinstall(rec, { level: 'offer', reason: ' . ' }).ok, false);
  const down = J.overrideReinstall(rec, { level: 'offer', reason: 'Customer cleared the log himself last month,  he showed me' });
  assert.equal(down.ok, true);
  assert.deepEqual(down.advice.override, { from: 'recommend', to: 'offer', lowered: true, reason: 'Customer cleared the log himself last month, he showed me', by: null });
  assert.equal(down.advice.reasons.length, 1, 'the reasons found are still shown');
  assert.equal(J.overrideReinstall(rec, { level: 'never' }).ok, false);
  assert.equal(J.overrideReinstall(null, { level: 'offer' }).ok, false);
  assert.equal(J.overrideReinstall({}, { level: 'offer' }).ok, false);
});

// ---------------------------------------------------------------------------
// 10. The matcher is a parameter
// ---------------------------------------------------------------------------

test('the matcher is injected: the shipped one is identify.js bound to the tool list, and a stub of the same shape works', () => {
  const real = J.defaultMatcher();
  assert.equal(J.defaultMatcher(), real, 'built once');
  for (const fn of ['identifyFile', 'identifyName', 'identifyService', 'identifyUninstall', 'findTool']) {
    assert.equal(typeof real[fn], 'function', fn);
    assert.equal(typeof STUB[fn], 'function', fn);
  }
  assert.equal(real.findTool('nvda').kind, S.ACCESSIBILITY_KIND);
  assert.equal(real.identifyName('nvda.exe').tool, 'nvda');
  const calls = [];
  const bound = J.bindMatcher({
    identifyFile: (row, db) => { calls.push(['file', row, db]); return null; },
    identifyName: (name, db, opts) => { calls.push(['name', name, db, opts]); return null; },
    identifyService: (row, db) => { calls.push(['service', row, db]); return null; },
    identifyUninstall: (row, db) => { calls.push(['uninstall', row, db]); return null; },
    findTool: (db, id) => { calls.push(['tool', db, id]); return null; },
  }, 'DB');
  bound.identifyFile('f'); bound.identifyName('n', { nameCut: true }); bound.identifyService('s'); bound.identifyUninstall('u'); bound.findTool('id');
  assert.deepEqual(calls, [['file', 'f', 'DB'], ['name', 'n', 'DB', { nameCut: true }], ['service', 's', 'DB'], ['uninstall', 'u', 'DB'], ['tool', 'DB', 'id']]);
  // A matcher that knows nothing: every fixture still judges, and nothing is a remote-tool row except what the PC's own records name.
  const blank = { identifyFile: () => null, identifyName: () => null, identifyService: () => null, identifyUninstall: () => null };
  for (const name of CASES) {
    const fx = load(name);
    const r = J.judgeScan(Object.assign({}, fx.input, { checks: fx.checks }), { matcher: blank });
    invariants(r, name + ' / blank matcher');
    assert.deepEqual(r.findings.filter((f) => f.kind === 'remote-tool').map((f) => f.id).sort(), name === 'supremo-helpline' ? ['tool:supremo', 'tool:syncro'] : name === 'strangers-syncro' ? ['tool:syncro'] : [], name);
  }
});

// ---------------------------------------------------------------------------
// After review: behaviour added when the reviewers' findings were fixed. The
// cases the reviewers wrote themselves are in test/scam/adversarial/.
// ---------------------------------------------------------------------------

test('after review: a collector\'s notes reach the technician, on the check\'s row and in checkNotes', () => {
  const note = 'Three program files were not signature-checked.';
  const noted = Object.assign(ok('remote.autoruns', []), { notes: [note] });
  const r = scan({}, {}, { checks: { 'remote.autoruns': noted } });
  const row = need(r, 'check:remote.autoruns');
  assert.equal(row.status, 'clear');
  assert.deepEqual(row.notes, [note]);
  assert.deepEqual(row.why, [J.CLEAR_TEXT['remote.autoruns'], 'Note: ' + note]);
  assert.deepEqual(r.checkNotes, [{ checkId: 'remote.autoruns', title: S.CHECKS['remote.autoruns'].title, notes: [note] }]);
  // A check with no notes adds nothing.
  assert.deepEqual(scan({}).checkNotes, []);
});

test('after review: a run of some of the checks never says "every check ran" and never "no reason found"', () => {
  const clean = load('clean-pc');
  // CORRECTED in the fix-and-join step (logic ADV2-11): "all" is every check that exists,
  // first and second stage (50); the full run is all of them.
  const full = J.judgeScan(Object.assign({}, clean.input, { checks: withStage2(clean.checks) }), { matcher: STUB });
  assert.deepEqual(full.checks, { all: 50, expected: 50, looked: 50 });
  assert.equal(full.summary.partial, false);
  assert.match(full.summary.text, /^Every check ran/);
  assert.equal(full.reinstall.level, 'no-reason-found');

  const quick = clean.checks.filter((c) => c.id.startsWith('quick.'));
  const part = J.judgeScan(Object.assign({}, clean.input, { checks: quick, expectedChecks: S.COLLECTORS.quick.checks }), { matcher: STUB });
  invariants(part, 'quick only');
  assert.deepEqual(part.checks, { all: 50, expected: 3, looked: 3 });
  assert.equal(part.summary.headline, 'nothing-found');
  assert.equal(part.summary.partial, true);
  assert.doesNotMatch(part.summary.text, /Every check ran/);
  assert.match(part.summary.text, /The 3 checks in this part of the scan ran .* The other 47 checks were not part of it, so this is not a full result\./);
  assert.equal(part.reinstall.level, 'offer');
  assert.equal(part.reinstall.grounds.find((g) => g.id === 'nothing-else-found').state, 'not-known');
  // summarise on its own: no checks at all is "could not check".
  assert.equal(J.summarise([], J.countTiles([]), { all: 16, expected: 0, looked: 0 }).headline, 'could-not-check');
});

test('after review: expectedChecks can ask for more rows but never hide a check that was handed in', () => {
  const clean = load('clean-pc');
  const failed = clean.checks.map((c) => (c.id === 'remote.services' ? bad('remote.services', 'failed', 'access-denied') : c));
  const r = J.judgeScan(Object.assign({}, clean.input, { checks: failed, expectedChecks: ['quick.online', 'quick.online', 'no.such.check'] }), { matcher: STUB });
  invariants(r, 'expected');
  assert.equal(need(r, 'check:remote.services').status, 'could-not-check');
  assert.equal(r.findings.filter((f) => f.kind === 'check').length, 16);
  const none = J.judgeScan(Object.assign({}, clean.input, { checks: [], expectedChecks: ['no.such.check'] }), { matcher: STUB });
  assert.equal(none.counts['could-not-check'], 16);
  assert.ok(none.problems.some((p) => /named no check we know/.test(p)));
});

test('after review: a firewall rule that blocks, points outwards or is switched off is not a reason', () => {
  const exe = DL + 'thing.exe';
  const run = (extra) => scan({ 'newprog.files': [file(exe, ['user-writable'], null, [d(INSIDE, 'file-created')])], 'newprog.firewall': [fw('{B1}', 'thing', exe, [d(INSIDE, 'event-time')], extra)] })
    .findings.find((f) => f.kind === 'new-program').reasons.map((x) => x.id);
  assert.ok(run({}).includes('firewall-rule'));
  for (const extra of [{ action: 'block' }, { direction: 'out' }, { active: false }]) assert.ok(!run(extra).includes('firewall-rule'), JSON.stringify(extra));
});

test('after review: our Syncro agent whose running state could not be read is left, and says so', () => {
  const r = scan(syncroRows('2026-03-14T10:12:00Z', { running: false, row: { serviceRunning: null } }), { syncroMatched: true });
  const f = need(r, 'tool:syncro');
  assert.deepEqual([f.owner.owner, f.status], ['ours', 'left']);
  assert.match(text(f), /We could not tell whether our agent is running\. Check it in Services\./);
});

test('after review: a new file behind an old entry is shown only when it is not validly signed', () => {
  const exe = 'C:\\ProgramData\\Helper\\helpersvc.exe';
  const old = svc('HelperSvc', 'Helper Service', exe, [d('2025-03-01T10:00:00Z', 'reg-key-lastwrite')]);
  const unsigned = scan({ 'remote.files': [file(exe, ['service'], null, [d('2026-12-12T11:00:00Z', 'file-created')])], 'remote.services': [old] });
  const f = unsigned.findings.find((x) => x.kind === 'new-program');
  assert.ok(f, 'the unsigned one has a row');
  assert.deepEqual([f.severity, f.severityFrom.oldEntryNewFile, f.severityFrom.persistence], ['ask', true, false], 'the old service is not new persistence');
  assert.match(text(f), /the entry is old and the file is new/);
  // Validly signed: an update. Counted as here before, not shown.
  const signedOne = scan({ 'remote.files': [file(exe, ['service'], signed('Example Software Ltd'), [d('2026-12-12T11:00:00Z', 'file-created')])], 'remote.services': [old] });
  assert.equal(signedOne.findings.some((x) => x.kind === 'new-program'), false);
  assert.equal(signedOne.newPrograms.hereBefore, 1);
});

test('after review: an undated program the never-hide rules catch is a row AND makes its check "could not check"', () => {
  const r = scan({ 'newprog.files': [file(DL + 'helper-tool.exe', ['user-writable'], null, [], { zoneText: '[ZoneTransfer]\r\nZoneId=3\r\n' })] });
  const f = r.findings.find((x) => x.kind === 'new-program');
  assert.ok(f);
  assert.equal(f.firstSeen.timing, 'unknown');
  assert.match(f.why[0], /^We could not tell when this arrived/);
  assert.deepEqual(need(r, 'check:newprog.files').reasons, ['dates-not-known']);
  assert.equal(r.newPrograms.dateUncertain.count, 1);
  // A signed program in Program Files with no date is listed apart and nothing more.
  const quiet = scan({ 'newprog.files': [file('C:\\Program Files\\Example App\\app.exe', ['uninstall'], signed('Example Software Ltd'), [])] });
  assert.equal(quiet.newPrograms.dateUncertain.count, 1);
  assert.equal(need(quiet, 'check:newprog.files').status, 'clear');
});

test('after review: hostOf gives a host name or nothing', () => {
  assert.equal(J.hostOf('https://www.example.com/a?b=c'), 'www.example.com');
  assert.equal(J.hostOf('HTTP://Files.Example:8080'), 'files.example');
  assert.equal(J.hostOf('ftp://user:pw@ftp.example/x'), 'ftp.example');
  for (const bad of ['', null, undefined, 'about:internet', 'file://C:/Users/Sam%20Carter/x.exe', 'https://', 'https://a b.example/', 'https://<x>.example/', 'https://[::1]/', 'javascript://x.example/', 'https://-x.example-/']) assert.equal(J.hostOf(bad), null, String(bad));
  assert.equal(J.hostOf('https://dl.example\\part-of-the-path\\file.exe'), 'dl.example');
});
