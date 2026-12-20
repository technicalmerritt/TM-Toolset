'use strict';

// Scam recovery: the scan runner (src/main/scam/scan.js), with a FAKE runner
// in place of ps-runner. No PowerShell is started here.
//
// WHAT A RESULT HERE DOES NOT SHOW. That the real ps-runner and the real
// scripts behave as the fake does: the rejection messages are copied from
// src/main/ps-runner.js by hand, and nothing here has run on Windows.
//
// Everything in the fixtures is synthetic (Sam Carter, DESKTOP-7Q2K, made-up
// IDs, .example names).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..', '..');
const S = require(path.join(ROOT, 'src', 'main', 'scam', 'schema.js'));
const J = require(path.join(ROOT, 'src', 'main', 'scam', 'judge.js'));
const SCAN = require(path.join(ROOT, 'src', 'main', 'scam', 'scan.js'));

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const load = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'case-' + name + '.json'), 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));

// What collect-<x>.ps1 would print for one fixture case: the header, and the
// case's checks that belong to that collector.
function outputFor(fx, collector) {
  return {
    schema: S.SCHEMA_VERSION,
    collector,
    collectorVersion: '0.1.0',
    generatedAtUtc: fx.input.scanUtc,
    input: { sinceUtc: fx.input.sinceUtc, profileSid: SID, mode: 'scan', toolNameGiven: !!fx.input.typedName },
    host: clone(fx.input.host),
    profile: clone(fx.input.profile),
    checks: clone(fx.checks.filter((c) => S.CHECKS[c.id].collector === collector)),
  };
}
const inputFor = (fx) => ({ sinceUtc: fx.input.sinceUtc, profileSid: SID, profilePath: PROFILE, toolName: fx.input.typedName || '', mode: 'scan' });
const collectorOf = (scriptPath) => S.ALL_COLLECTOR_IDS.find((id) => path.basename(scriptPath) === S.COLLECTORS[id].script);

// A runner that answers from a table: collector id -> an output object, an
// Error to reject with, or a function (opts) => either.
function fakeRunner(table, calls) {
  return async (opts) => {
    const id = collectorOf(opts.scriptPath);
    if (calls) calls.push({ id, opts });
    let answer = table[id];
    if (typeof answer === 'function') answer = await answer(opts);
    if (answer instanceof Error) throw answer;
    return answer;
  };
}
const steps = (opts, id, upTo) => {
  const ids = S.COLLECTORS[id].checks;
  ids.slice(0, upTo === undefined ? ids.length : upTo).forEach((c, n) => opts.onProgress((n + 1) + '/' + ids.length + ' ' + c));
};

// ---------------------------------------------------------------------------
// runCollector
// ---------------------------------------------------------------------------

test('runCollector hands the runner the script, the settings in TM_SCAM_INPUT and the collector\'s own time limit', async () => {
  const fx = load('clean-pc');
  const calls = [];
  const r = await SCAN.runCollector('remote', inputFor(fx), { runner: fakeRunner({ remote: outputFor(fx, 'remote') }, calls) });
  assert.equal(calls.length, 1);
  const o = calls[0].opts;
  assert.equal(path.basename(o.scriptPath), 'collect-remote.ps1');
  assert.ok(fs.existsSync(o.scriptPath), 'the script the runner was pointed at does not exist');
  assert.equal(o.timeoutMs, S.COLLECTORS.remote.timeoutMs);
  assert.deepEqual(o.env, S.collectorEnv(inputFor(fx)));
  assert.deepEqual(Object.keys(o.env), [S.INPUT_ENV]);
  assert.equal(typeof o.onProgress, 'function');
  assert.equal(r.script, 'ok');
  assert.equal(r.scriptError, null);
  assert.deepEqual(r.checks.map((c) => c.id), S.COLLECTORS.remote.checks);
  assert.deepEqual(r.header.host, fx.input.host);
  assert.equal(r.header.generatedAtUtc, fx.input.scanUtc);
});

test('runCollector: a sound result passes through unchanged, with each check\'s own time and the time main measured', async () => {
  const fx = load('supremo-helpline');
  let t = 1000;
  const runner = fakeRunner({
    quick: (opts) => {
      const ids = S.COLLECTORS.quick.checks;
      ids.forEach((c, n) => { opts.onProgress((n + 1) + '/' + ids.length + ' ' + c); t += 40 * (n + 1); });
      return outputFor(fx, 'quick');
    },
  });
  const seen = [];
  const r = await SCAN.runCollector('quick', inputFor(fx), { runner, now: () => t, onProgress: (p) => seen.push(p) });
  const want = fx.checks.filter((c) => S.CHECKS[c.id].collector === 'quick');
  assert.deepEqual(r.checks, want);
  assert.deepEqual(seen, S.COLLECTORS.quick.checks.map((checkId, n) => ({ collector: 'quick', n: n + 1, total: 3, checkId })));
  // ms is the script's own figure; wallMs is the gap between progress lines.
  assert.deepEqual(r.timings, {
    'quick.online': { ms: want[0].ms, wallMs: 40 },
    'quick.processes': { ms: want[1].ms, wallMs: 80 },
    'quick.services': { ms: want[2].ms, wallMs: 120 },
  });
  assert.equal(r.ms, 240);
  assert.equal(r.stalledAt, null);
});

test('CR-01: a script that timed out gives every check "timedOut" (script-timeout), says which check it was in, and never "empty"', async () => {
  const fx = load('clean-pc');
  let t = 0;
  const runner = fakeRunner({
    remote: (opts) => {
      steps(opts, 'remote', 4);   // it got as far as the fourth check, remote.files
      t = 290000;
      return new Error('Timed out after 290s (stalled while: 4/7 remote.files).');
    },
  });
  const r = await SCAN.runCollector('remote', inputFor(fx), { runner, now: () => t });
  assert.equal(r.script, 'timedOut');
  assert.equal(r.scriptError, 'timeout');
  assert.equal(r.stalledAt, 'remote.files');
  assert.deepEqual(r.checks.map((c) => c.id), S.COLLECTORS.remote.checks);
  for (const c of r.checks) {
    assert.deepEqual([c.status, c.rows.length, S.errorCode(c)], ['timedOut', 0, 'script-timeout'], c.id);
    assert.deepEqual(S.validateCheck(c), [], c.id);
    assert.equal(c.error, SCAN.SCRIPT_FAIL_TEXT.timeout);
  }
  // The check that was running carries the time it had been running; one that never started has none.
  assert.equal(r.checks.find((c) => c.id === 'remote.files').ms, 290000);
  assert.equal(r.timings['remote.files'].wallMs, 290000);
  assert.equal(r.timings['remote.syncro'].wallMs, null);
  assert.equal(r.checks.find((c) => c.id === 'remote.syncro').ms, 0);
});

test('CR-01: every way ps-runner can reject becomes "failed" (script-failed) checks, and its own words are never copied', async () => {
  const fx = load('clean-pc');
  const secret = 'C:\\Users\\Sam Carter\\secret-name.txt';
  const cases = [
    [new Error('Script not found: ' + secret), 'not-found'],
    [new Error('Could not start PowerShell: spawn ' + secret + ' ENOENT'), 'no-start'],
    [new Error('Could not read data: Unexpected token W in JSON at position 0 near: WARNING ' + secret), 'unreadable'],
    [new Error('No data returned (exit code 1; last step: n/a).'), 'stopped'],
    [new Error('@@FATAL@@The scan settings are not valid: ' + secret), 'stopped'],
    [new Error(''), 'stopped'],
    ['not even an Error', 'stopped'],
  ];
  for (const [err, kind] of cases) {
    const runner = async () => { throw err; };
    const r = await SCAN.runCollector('newprog', inputFor(fx), { runner });
    assert.equal(r.script, 'failed', String(err));
    assert.equal(r.scriptError, kind, String(err));
    assert.deepEqual(r.checks.map((c) => c.id), S.COLLECTORS.newprog.checks);
    for (const c of r.checks) {
      assert.deepEqual([c.status, c.rows.length, S.errorCode(c)], ['failed', 0, 'script-failed'], c.id);
      assert.deepEqual(S.validateCheck(c), [], c.id);
    }
    assert.ok(!JSON.stringify(r).includes('secret-name'), 'the runner\'s error text was copied into the result');
    assert.equal(r.context, null);
    assert.equal(r.header, null);
  }
});

test('CR-01: a runner that throws at once, or never answers, still ends as failed or timedOut checks', async () => {
  const fx = load('clean-pc');
  let r = await SCAN.runCollector('quick', inputFor(fx), { runner: () => { throw new Error('boom'); } });
  assert.equal(r.script, 'failed');
  for (const c of r.checks) assert.equal(S.errorCode(c), 'script-failed');

  // A runner that never settles: scan.js gives up on it after its own guard
  // (the collector's limit plus GUARD_EXTRA_MS; shortened here) and stops the child.
  let killed = 0;
  const never = (opts) => { opts.onChild({ kill: () => { killed += 1; } }); return new Promise(() => {}); };
  assert.ok(SCAN.GUARD_EXTRA_MS > 0);
  r = await SCAN.runCollector('quick', inputFor(fx), { runner: never, guardMs: 20 });
  assert.equal(r.script, 'timedOut');
  assert.equal(r.scriptError, 'runner-silent');
  assert.equal(killed, 1, 'the child was not stopped');
  for (const c of r.checks) assert.deepEqual([c.status, S.errorCode(c)], ['timedOut', 'script-timeout']);
});

test('CR-01: output that does not fit the contract becomes failed checks, check by check', async () => {
  const fx = load('supremo-helpline');
  const input = inputFor(fx);
  const run = (out) => SCAN.runCollector('remote', input, { runner: async () => out });

  // Not an object at all.
  for (const bad of [null, undefined, 'text', 42, [], [outputFor(fx, 'remote')]]) {
    const r = await run(bad);
    assert.equal(r.script, 'ok');
    for (const c of r.checks) assert.deepEqual([c.status, S.errorCode(c), c.rows.length], ['failed', 'malformed-output', 0]);
    assert.equal(r.header, null);
  }
  // A broken header: no check is trusted, and neither is the header.
  let out = outputFor(fx, 'remote');
  out.schema = 99;
  let r = await run(out);
  for (const c of r.checks) assert.equal(S.errorCode(c), 'malformed-output');
  assert.equal(r.header, null);
  // The wrong collector's output.
  r = await run(outputFor(fx, 'quick'));
  for (const c of r.checks) assert.deepEqual([c.status, S.errorCode(c)], ['failed', 'malformed-output']);
  assert.equal(r.header, null);
  // One check missing, one malformed, one claiming "empty" with an error: only those three fail.
  out = outputFor(fx, 'remote');
  out.checks = out.checks.filter((c) => c.id !== 'remote.services');
  out.checks.find((c) => c.id === 'remote.files').rows = 'lots';
  const pf = out.checks.find((c) => c.id === 'remote.prefetch');
  pf.status = 'empty'; pf.rows = []; pf.error = 'something went wrong';
  r = await run(out);
  const by = Object.fromEntries(r.checks.map((c) => [c.id, c]));
  assert.deepEqual([by['remote.services'].status, S.errorCode(by['remote.services'])], ['failed', 'missing-from-output']);
  assert.deepEqual([by['remote.files'].status, S.errorCode(by['remote.files'])], ['failed', 'malformed-output']);
  assert.deepEqual([by['remote.prefetch'].status, S.errorCode(by['remote.prefetch'])], ['failed', 'malformed-output']);
  for (const id of ['remote.uninstall', 'remote.autoruns', 'remote.toollogs', 'remote.syncro']) assert.equal(by[id].status, fx.checks.find((c) => c.id === id).status, id);
  assert.ok(r.header, 'a sound header is kept when only some checks are bad');
  // An empty checks list is seven missing checks, not seven empty ones.
  out = outputFor(fx, 'remote');
  out.checks = [];
  r = await run(out);
  for (const c of r.checks) assert.deepEqual([c.status, S.errorCode(c)], ['failed', 'missing-from-output']);
});

test('runCollector: settings that are not sound never reach the runner; the checks say the script was not run', async () => {
  let ran = 0;
  const runner = async () => { ran += 1; return {}; };
  for (const bad of [null, {}, { sinceUtc: 'yesterday', profileSid: SID, profilePath: PROFILE }, { sinceUtc: '2026-12-10T09:00:00Z', profileSid: SID, profilePath: PROFILE, shopSubdomain: 'example-shop' }]) {
    const r = await SCAN.runCollector('quick', bad, { runner });
    assert.equal(r.scriptError, 'bad-input');
    for (const c of r.checks) assert.deepEqual([c.status, S.errorCode(c)], ['failed', 'script-failed']);
    assert.ok(!JSON.stringify(r).includes('example-shop'));
  }
  assert.equal(ran, 0);
  await assert.rejects(() => SCAN.runCollector('nope', {}, { runner }), /Unknown collector/);
});

test('runCollector: progress for another collector\'s check, or anything that is not a step, is dropped', async () => {
  const fx = load('clean-pc');
  const seen = [];
  const runner = fakeRunner({
    quick: (opts) => {
      opts.onProgress('1/3 quick.online');
      opts.onProgress('4/7 remote.files');
      opts.onProgress('C:\\Users\\Sam Carter\\something the script printed');
      opts.onProgress('2/3 quick.processes');
      return outputFor(fx, 'quick');
    },
  });
  const r = await SCAN.runCollector('quick', inputFor(fx), { runner, onProgress: (p) => { seen.push(p.checkId); throw new Error('a listener that throws'); } });
  assert.deepEqual(seen, ['quick.online', 'quick.processes']);
  assert.equal(r.script, 'ok');
});

test('runCollector: the context is kept only from collect-new and only when it fits the contract', async () => {
  const fx = load('clean-pc');
  const input = inputFor(fx);
  const ctx = { status: 'ok', error: null, ms: 12, ownFootprint: { powershellPid: 4242 }, arch: null, clock: { looksReliable: true }, windowsUpdates: { status: 'empty', rows: [] }, driverInstalls: null };
  assert.deepEqual(S.validateContext(ctx), [], 'the test\'s own context does not fit the contract');

  let out = Object.assign(outputFor(fx, 'newprog'), { context: ctx });
  let r = await SCAN.runCollector('newprog', input, { runner: async () => out });
  assert.deepEqual(r.context, ctx);
  assert.equal(r.contextDropped, false);
  for (const c of r.checks) assert.notEqual(S.errorCode(c), 'malformed-output', c.id);

  // A context that does not fit is dropped and said to be; the checks stand on their own.
  out = Object.assign(outputFor(fx, 'newprog'), { context: { status: 'ok', error: null, ms: 1, surprise: { shopSubdomain: 'example-shop' } } });
  r = await SCAN.runCollector('newprog', input, { runner: async () => out });
  assert.equal(r.context, null);
  assert.equal(r.contextDropped, true);
  assert.deepEqual(r.checks.map((c) => c.status), fx.checks.filter((c) => S.CHECKS[c.id].collector === 'newprog').map((c) => c.status));

  // Another collector has no business sending one.
  out = Object.assign(outputFor(fx, 'quick'), { context: ctx });
  r = await SCAN.runCollector('quick', input, { runner: async () => out });
  assert.equal(r.context, null);
  assert.equal(r.contextDropped, true);

  // None sent: nothing dropped.
  r = await SCAN.runCollector('newprog', input, { runner: async () => outputFor(fx, 'newprog') });
  assert.deepEqual([r.context, r.contextDropped], [null, false]);
});

// ---------------------------------------------------------------------------
// The Syncro comparison
// ---------------------------------------------------------------------------

const syncroCheck = (rows) => [{ id: 'remote.syncro', status: 'ok', rows, coverageFrom: null, ms: 1, error: null }];
const syncroRow = (regView, shopSubdomain) => ({ regView, keyPath: regView === 'none' ? null : 'HKLM\\SOFTWARE\\RepairTech\\Syncro', shopSubdomain, hasUuid: true, serviceNames: ['Syncro'], serviceRunning: true, dates: [] });

test('syncroMatch: true, false or null for each registry view, and nothing but booleans in the answer', () => {
  assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', 'example-shop')]), 'example-shop'), { HKLM32: true });
  assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', 'someone-else-example')]), 'example-shop'), { HKLM32: false });
  assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', 'example-shop'), syncroRow('HKLM64', 'someone-else-example')]), 'example-shop'), { HKLM32: true, HKLM64: false });
  // Case, spaces, and a whole address saved in Settings instead of the bare name.
  for (const saved of ['Example-Shop', '  example-shop ', 'example-shop.syncromsp.example', 'https://example-shop.syncromsp.example/', 'HTTPS://EXAMPLE-SHOP.syncromsp.example:443/path?x=1']) {
    assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', 'EXAMPLE-shop')]), saved), { HKLM32: true }, saved);
  }
  // The PC names no account in that view: could not compare (never "not ours").
  assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', null)]), 'example-shop'), { HKLM32: null });
  assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', '   ')]), 'example-shop'), { HKLM32: null });
  // A leftover with no registry settings has nothing to compare.
  assert.equal(SCAN.syncroMatch(syncroCheck([syncroRow('none', null)]), 'example-shop'), null);
  // No subdomain saved in Settings, or one that is not a name at all: could not compare.
  for (const saved of [null, undefined, '', '   ', 42, {}, 'not a name!', 'x'.repeat(300)]) {
    assert.equal(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', 'example-shop')]), saved), null, String(saved));
  }
  // No Syncro on the PC, or the check failed.
  assert.equal(SCAN.syncroMatch([], 'example-shop'), null);
  assert.equal(SCAN.syncroMatch(syncroCheck([]), 'example-shop'), null);
  assert.equal(SCAN.syncroMatch(null, 'example-shop'), null);
  // Two rows for one view that disagree: the worse answer stands.
  assert.deepEqual(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', 'example-shop'), syncroRow('HKLM32', 'someone-else-example')]), 'example-shop'), { HKLM32: false });
  // An empty name on the PC is never "the same as" an empty name in Settings.
  assert.equal(SCAN.syncroMatch(syncroCheck([syncroRow('HKLM32', '')]), ''), null);
});

// ---------------------------------------------------------------------------
// runScan
// ---------------------------------------------------------------------------

// FIX-AND-JOIN: runScan runs all five collectors by default now, so the fake
// answers for the two second-stage collectors too, with the clean PC's
// second-stage checks (the case fixtures hold first-stage checks only).
const STAGE2_CLEAN = ['settings-clean-pc.json', 'accounts-clean-pc.json'].flatMap((n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8')).checks);
const withStage2 = (fx) => Object.assign({}, fx, { checks: fx.checks.concat(clone(STAGE2_CLEAN)) });
function tableFor(fx) {
  const all = withStage2(fx);
  return Object.fromEntries(S.ALL_COLLECTOR_IDS.map((id) => [id, (opts) => { steps(opts, id); return outputFor(all, id); }]));
}

// CORRECTED in the fix-and-join step: all five collectors run by default (one scan
// judges every check), quick first and in the contract's order.
test('runScan: the five collectors run in order, quick first, and the judgement is the one judge.js gives for the same checks', async () => {
  const fx = load('supremo-helpline');
  const calls = [];
  const seen = [];
  const r = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx), calls), shopSubdomain: 'example-shop', onProgress: (p) => seen.push(p.checkId) });
  assert.deepEqual(calls.map((c) => c.id), ['quick', 'remote', 'newprog', 'settings', 'accounts']);
  assert.deepEqual(seen, S.ALL_CHECK_IDS);
  assert.deepEqual(r.checks.map((c) => c.id), S.ALL_CHECK_IDS);
  assert.deepEqual(r.collectors.map((c) => [c.collector, c.script, c.scriptError]), [['quick', 'ok', null], ['remote', 'ok', null], ['newprog', 'ok', null], ['settings', 'ok', null], ['accounts', 'ok', null]]);
  assert.deepEqual(r.syncroMatched, { HKLM32: true });
  assert.equal(r.scanUtc, fx.input.scanUtc);
  assert.deepEqual(r.host, fx.input.host);
  assert.deepEqual(Object.keys(r.timings).sort(), Array.from(S.ALL_CHECK_IDS).sort());

  const direct = J.judgeScan({
    checks: withStage2(fx).checks.map((c) => S.stripMainOnly(c)), sinceUtc: fx.input.sinceUtc, scanUtc: fx.input.scanUtc, host: fx.input.host,
    syncroMatched: { HKLM32: true }, typedName: fx.input.typedName, expectedChecks: Array.from(S.ALL_CHECK_IDS),
  });
  assert.deepEqual(r.judgement, direct);
  // ...and the fixture's own expectation of the headline still holds through the runner.
  assert.equal(r.judgement.summary.headline, fx.expect.headline);
});

test('runScan: neither Syncro subdomain leaves the main process, in the checks, the judgement or anything else returned', async () => {
  for (const [name, ours, want] of [['supremo-helpline', 'example-shop', { HKLM32: true }], ['strangers-syncro', 'example-shop', { HKLM32: false }], ['strangers-syncro', null, null]]) {
    const fx = load(name);
    const calls = [];
    const r = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx), calls), shopSubdomain: ours });
    assert.deepEqual(r.syncroMatched, want, name);
    const text = JSON.stringify(r);
    for (const secret of ['example-shop', 'someone-else-example', 'shopSubdomain']) assert.ok(!text.includes(secret), name + ': "' + secret + '" is in what runScan returned');
    // The shop's own name is never sent to a collector either.
    for (const c of calls) assert.ok(!JSON.stringify(c.opts.env).includes('example-shop'), 'the shop\'s subdomain was passed to ' + c.id);
    const row = r.checks.find((c) => c.id === 'remote.syncro').rows[0];
    assert.ok(!Object.prototype.hasOwnProperty.call(row, 'shopSubdomain'));
    assert.equal(row.regView, 'HKLM32');
  }
  // Someone else's agent reads as someone else's, through the runner as through the judge alone.
  const fx = load('strangers-syncro');
  const r = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx)), shopSubdomain: 'example-shop' });
  assert.equal(r.judgement.syncro.state, 'someone-elses');
});

test('CR-01 through runScan: a collector that fails or times out shows as "could not check" rows and never as a clean result', async () => {
  const fx = load('clean-pc');
  const whole = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx)) });
  assert.equal(whole.judgement.summary.headline, fx.expect.headline);

  const table = tableFor(fx);
  table.remote = (opts) => { steps(opts, 'remote', 2); return new Error('Timed out after 290s (stalled while: 2/7 remote.services).'); };
  table.newprog = new Error('No data returned (exit code 1; last step: n/a).');
  const r = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(table) });
  assert.deepEqual(r.collectors.map((c) => [c.collector, c.script, c.scriptError, c.stalledAt]), [
    ['quick', 'ok', null, null], ['remote', 'timedOut', 'timeout', 'remote.services'], ['newprog', 'failed', 'stopped', null],
    ['settings', 'ok', null, null], ['accounts', 'ok', null, null],   // fix-and-join: all five run by default
  ]);
  for (const c of r.checks) {
    const col = S.CHECKS[c.id].collector;
    if (col === 'remote') assert.deepEqual([c.status, S.errorCode(c)], ['timedOut', 'script-timeout'], c.id);
    if (col === 'newprog') assert.deepEqual([c.status, S.errorCode(c)], ['failed', 'script-failed'], c.id);
    // fix-and-join: only the two collectors that failed are in question; the second-stage ones ran and may be empty.
    assert.notEqual((col === 'remote' || col === 'newprog') && c.status, 'empty', c.id);
  }
  assert.notEqual(r.judgement.summary.headline, 'nothing-found');
  assert.equal(r.judgement.summary.headline, 'could-not-check');
  const rows = r.judgement.findings.filter((f) => f.kind === 'check');
  for (const id of [...S.COLLECTORS.remote.checks, ...S.COLLECTORS.newprog.checks]) {
    assert.ok(rows.some((f) => f.status === 'could-not-check' && JSON.stringify(f).includes(id)), id + ' has no could-not-check row');
  }
  // Every collector lost: still an answer, and still not a clean one.
  const none = await SCAN.runScan(inputFor(fx), { runner: async () => { throw new Error('Could not start PowerShell: spawn ENOENT'); } });
  assert.ok(none.checks.every((c) => c.status === 'failed' && S.errorCode(c) === 'script-failed'));
  assert.equal(none.judgement.summary.headline, 'could-not-check');
  assert.equal(none.scanUtc, null);
});

test('runScan: only the collectors asked for are run, always in the contract\'s order, and only their checks are expected', async () => {
  const fx = load('clean-pc');
  const calls = [];
  const r = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx), calls), collectors: ['remote', 'quick'] });
  assert.deepEqual(calls.map((c) => c.id), ['quick', 'remote']);
  assert.deepEqual(r.checks.map((c) => c.id), [...S.COLLECTORS.quick.checks, ...S.COLLECTORS.remote.checks]);
  // A partial run never claims that every check ran.
  assert.equal(r.judgement.summary.partial, true);
  await assert.rejects(() => SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx)), collectors: ['nope'] }), /No known collector/);
});

// FIX-AND-JOIN: one overall time budget for the whole scan, and no collector name dropped silently.
test('runScan: one time budget for all five collectors; a part that would start with too little time left is "timed out", never silent', async () => {
  const fx = load('clean-pc');
  let t = 0;
  const calls = [];
  const table = tableFor(fx);
  const slow = (id, ms) => (opts) => { t += ms; return table[id](opts); };
  // Budget 200 s: quick takes 50 s, so remote is given the 150 s left (less than its own limit).
  const r1 = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(Object.assign({}, table, { quick: slow('quick', 50000), remote: slow('remote', 140000) }), calls), now: () => t, budgetMs: 200000 });
  assert.equal(calls[1].id, 'remote');
  assert.equal(calls[1].opts.timeoutMs, 150000);
  // remote then took 140 s: 10 s left is under MIN_COLLECTOR_MS, so the last three never start.
  assert.deepEqual(calls.map((c) => c.id), ['quick', 'remote']);
  assert.deepEqual(r1.collectors.map((c) => [c.collector, c.script, c.scriptError]), [
    ['quick', 'ok', null], ['remote', 'ok', null], ['newprog', 'timedOut', 'budget'], ['settings', 'timedOut', 'budget'], ['accounts', 'timedOut', 'budget'],
  ]);
  for (const c of r1.checks.filter((x) => ['newprog', 'settings', 'accounts'].includes(S.CHECKS[x.id].collector))) {
    assert.deepEqual([c.status, S.errorCode(c)], ['timedOut', 'script-timeout'], c.id);
    assert.match(c.error, /ran out of time before this part could start/);
  }
  const seen = new Set(r1.judgement.findings.flatMap((f) => f.checkIds || []));
  assert.deepEqual(S.ALL_CHECK_IDS.filter((id) => !seen.has(id)), [], 'every check of a part that never started still has a row');
  assert.equal(r1.judgement.summary.headline, 'could-not-check');
  assert.ok(SCAN.SCAN_BUDGET_MS >= 10 * 60000 && SCAN.MIN_COLLECTOR_MS > 0);
});

test('runScan: a collector name that does not exist is refused, not dropped', async () => {
  const fx = load('clean-pc');
  await assert.rejects(() => SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx)), collectors: ['quick', 'setings'] }), /does not exist/);
});

test('runScan: settings that are not sound are refused before anything runs, without repeating a value', async () => {
  let ran = 0;
  const runner = async () => { ran += 1; return {}; };
  await assert.rejects(
    () => SCAN.runScan({ sinceUtc: '2026-12-10T09:00:00Z', profileSid: 'Sam Carter', profilePath: PROFILE }, { runner }),
    (e) => /^Scan settings are not valid: /.test(e.message) && !e.message.includes('Sam Carter'),
  );
  assert.equal(ran, 0);
});

test('runScan: the technician\'s own input reaches the judge, and nothing else from the options does', async () => {
  const fx = load('supremo-helpline');
  const plain = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx)), shopSubdomain: 'example-shop' });
  const first = plain.judgement.findings.find((f) => f.id === 'tool:supremo');
  assert.ok(first, 'the fixture has changed: no Supremo finding');
  const overrides = { 'tool:supremo': { owner: 'old', reason: 'The customer says it has been there for years', by: 'JM', atUtc: '2026-12-20T11:00:00Z' } };
  const r = await SCAN.runScan(inputFor(fx), { runner: fakeRunner(tableFor(fx)), shopSubdomain: 'example-shop', judge: { overrides, checks: [], syncroMatched: false, sinceUtc: '1999-01-01T00:00:00Z' } });
  // overrides is taken; checks, syncroMatched and sinceUtc cannot be replaced from outside.
  assert.deepEqual(r.syncroMatched, { HKLM32: true });
  assert.equal(r.judgement.sinceUtc, plain.judgement.sinceUtc);
  assert.equal(r.judgement.findings.length, plain.judgement.findings.length);
  assert.notDeepEqual(r.judgement.findings.find((f) => f.id === first.id), first);
});

test('scan.js is not wired in: no IPC, no logging, and it starts nothing by itself', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'scam', 'scan.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.ok(!/ipcMain|ipcRenderer|require\(['"]electron['"]\)/.test(code));
  assert.ok(!/console\.|logger|appendFile|writeFile/.test(code), 'scan.js writes or logs something');
  assert.ok(!/child_process|spawn\(/.test(code), 'scan.js starts a process itself instead of going through ps-runner');
  // The house runner is only loaded when no runner is injected.
  assert.match(code, /require\('\.\.\/ps-runner\.js'\)\.runPowerShellScript/);
  for (const f of ['main.js', 'preload.js']) {
    const p = path.join(ROOT, 'src', 'main', f);
    if (fs.existsSync(p)) assert.ok(!/scam[\\/]scan/.test(fs.readFileSync(p, 'utf8')), f + ' loads the scan runner: it is not meant to be wired in yet');
  }
});
