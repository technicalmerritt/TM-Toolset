'use strict';

// Scam recovery: the scan runner.
//
// NOT WIRED IN. Nothing in the app calls this yet: there is no IPC channel,
// no screen and no release. It is the seam between the five collector
// scripts and the judgement, written so the main process can call it later
// from one ipcMain.handle.
//
// What it does, and all it does:
//   1. runs a collector script through the house runner (ps-runner.js), with
//      the scan settings in TM_SCAM_INPUT and the collector's own time limit;
//   2. checks what came back against the contract (schema.js), so a script
//      that crashed, timed out, was blocked or printed something malformed
//      gives 'failed' or 'timedOut' checks, NEVER an empty success (CR-01);
//   3. records how long each check took;
//   4. compares the Syncro account on the PC with the shop's own, here in the
//      main process, and takes the PC's value out of everything it hands on;
//   5. hands the checks to judge.js.
//
// PRIVACY (hard rules)
//   * The shop's Syncro subdomain is used for one comparison in syncroMatch
//     and goes nowhere else: not into a collector's settings, not into a
//     result, not into an error, not into a log.
//   * The value read from the PC (the row field shopSubdomain) is main-only.
//     Every check this file returns has been through schema.stripMainOnly,
//     and the judge is given the stripped checks too, so no finding can
//     carry it.
//   * ps-runner's error text can quote the script's output (customer data).
//     It is never copied: a failure becomes one of the fixed sentences below.
//   * This file logs nothing. A check's error and notes are customer data
//     (they can name a file or folder): whoever shows or stores them later
//     must treat them as such and must not write them to the app's log.
//
// The runner is injected so this can be tested with a fake (test/scam/scan.test.js).

const path = require('node:path');

const S = require('./schema.js');
const J = require('./judge.js');

const SCRIPT_DIR = __dirname;

// ps-runner has its own timeout and kills the script's process tree. This is a
// second line: if the runner itself never answers, the scan still ends.
const GUARD_EXTRA_MS = 5000;

// Fix-and-join: one whole scan (all five collectors) has one time budget. The
// five collectors' own limits add up to 21 minutes; the scan as a whole stops
// at 15. Each collector is given what is left of the budget (or its own limit,
// whichever is shorter), and a collector that would get less than
// MIN_COLLECTOR_MS is not started: its checks are "timed out" rows with their
// reason, never silence. OWNER DECISION (default built): 15 minutes.
const SCAN_BUDGET_MS = 15 * 60000;
const MIN_COLLECTOR_MS = 30000;

// Why a script gave nothing. Fixed sentences: the runner's own words are not used.
const SCRIPT_FAIL_TEXT = Object.freeze({
  'bad-input': 'script-failed: the scan settings were not valid, so the script was not run',
  'not-found': 'script-failed: the script file was not found',
  'no-start': 'script-failed: PowerShell could not be started',
  unreadable: 'script-failed: the script ran but what it printed could not be read',
  stopped: 'script-failed: the script stopped without returning anything',
  timeout: 'script-timeout: the script was stopped when it ran past its time limit',
  'runner-silent': 'script-timeout: the script runner did not answer within the time limit',
  budget: 'script-timeout: the scan ran out of time before this part could start; scan again with fewer parts to finish it',
});

// ps-runner's rejection messages, by how they start (src/main/ps-runner.js).
function failKind(err) {
  const msg = err && typeof err.message === 'string' ? err.message : '';
  if (/^Timed out\b/.test(msg)) return 'timeout';
  if (/^Script not found\b/.test(msg)) return 'not-found';
  if (/^Could not start PowerShell\b/.test(msg)) return 'no-start';
  if (/^Could not read data\b/.test(msg)) return 'unreadable';
  return 'stopped';
}

function defaultRunner() {
  // Loaded on first use, so a test with a fake runner never touches it.
  return require('../ps-runner.js').runPowerShellScript;
}

const HEADER_PROBLEM = /^(schema|collector|collectorVersion|generatedAtUtc|input|host|profile)\b/;

/**
 * Run one collector and settle its result.
 *
 * Never rejects: whatever goes wrong, the answer is one CheckResult for every
 * check the collector owns.
 *
 * @param {'quick'|'remote'|'newprog'|'settings'|'accounts'} collectorId
 * @param {object} input   CollectorInput (schema.js): sinceUtc, profileSid, profilePath, toolName?, mode?
 * @param {object} [opts]
 * @param {Function} [opts.runner]      stands in for ps-runner's runPowerShellScript (tests)
 * @param {Function} [opts.onProgress]  called with { collector, n, total, checkId } as each check starts
 * @param {string}   [opts.scriptDir]   where the collector scripts are (default: this folder)
 * @param {Function} [opts.now]         a clock in milliseconds (tests)
 * @param {number}   [opts.guardMs]     for tests: how long to wait for the runner before giving up on it
 *                                      (default: the time limit plus GUARD_EXTRA_MS)
 * @param {number}   [opts.timeoutMs]   a shorter time limit than the collector's own (what is left of a
 *                                      whole scan's budget); never longer than the collector's own
 * @returns {Promise<{
 *   collector: string,
 *   script: 'ok'|'failed'|'timedOut',        did the script itself give a result
 *   scriptError: string|null,                 one of SCRIPT_FAIL_TEXT's keys, or null
 *   checks: object[],                         settled CheckResults, main-only fields STILL IN (see runScan)
 *   timings: Object<string, {ms: number, wallMs: number|null}>,
 *   stalledAt: string|null,                   the check that was running when the script was stopped
 *   header: {generatedAtUtc: string, host: object, profile: object}|null,
 *   context: object|null,                     collect-new's context, only when it fits the contract
 *   contextDropped: boolean,                  a context came back and did not fit
 *   ms: number
 * }>}
 */
async function runCollector(collectorId, input, opts) {
  const o = opts || {};
  if (!Object.prototype.hasOwnProperty.call(S.COLLECTORS, collectorId)) throw new Error('Unknown collector');
  const def = S.COLLECTORS[collectorId];
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const started = now();
  const stepAt = [];   // { checkId, at } in the order the script reported them

  const finish = (script, scriptError, checks, extra) => {
    const ended = now();
    const timings = {};
    for (const id of def.checks) timings[id] = { ms: 0, wallMs: null };
    stepAt.forEach((s, i) => {
      const until = i + 1 < stepAt.length ? stepAt[i + 1].at : ended;
      if (timings[s.checkId]) timings[s.checkId].wallMs = Math.max(0, until - s.at);
    });
    const stalledAt = script !== 'ok' && stepAt.length ? stepAt[stepAt.length - 1].checkId : null;
    const out = checks.map((c) => {
      // A check the script never reported on has no time of its own: give it
      // the time main measured, so "which check was slow" is still answerable.
      if (script !== 'ok' && timings[c.id] && timings[c.id].wallMs !== null) return Object.assign({}, c, { ms: timings[c.id].wallMs });
      return c;
    });
    for (const c of out) if (timings[c.id]) timings[c.id].ms = c.ms;
    return Object.assign({
      collector: collectorId, script, scriptError, checks: out, timings, stalledAt,
      header: null, context: null, contextDropped: false, ms: Math.max(0, ended - started),
    }, extra || {});
  };
  const failAll = (kind) => {
    const text = SCRIPT_FAIL_TEXT[kind];
    const status = text.startsWith('script-timeout') ? 'timedOut' : 'failed';
    return finish(status, kind, S.checksWhenScriptFails(collectorId, status, text));
  };

  let env;
  try { env = S.collectorEnv(input); } catch (_) { return failAll('bad-input'); }

  let runner;
  try { runner = typeof o.runner === 'function' ? o.runner : defaultRunner(); } catch (_) { return failAll('no-start'); }

  let child = null;
  let guard = null;
  const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? Math.min(def.timeoutMs, Math.floor(o.timeoutMs)) : def.timeoutMs;
  const guardMs = Number.isFinite(o.guardMs) && o.guardMs > 0 ? o.guardMs : timeoutMs + GUARD_EXTRA_MS;
  const silent = new Promise((resolve) => { guard = setTimeout(() => resolve({ silent: true }), guardMs); });
  let answer;
  try {
    const run = Promise.resolve().then(() => runner({
      scriptPath: path.join(o.scriptDir || SCRIPT_DIR, def.script),
      env,
      timeoutMs,
      onChild: (c) => { child = c; },
      onProgress: (text) => {
        const step = S.parseStep(text);
        // Only a step for a check of THIS collector counts; anything else on
        // the progress channel is dropped, not passed on.
        if (!step || !def.checks.includes(step.checkId)) return;
        stepAt.push({ checkId: step.checkId, at: now() });
        if (typeof o.onProgress === 'function') {
          try { o.onProgress({ collector: collectorId, n: step.n, total: step.total, checkId: step.checkId }); } catch (_) { /* a listener must not stop the scan */ }
        }
      },
    })).then((data) => ({ data }), (error) => ({ error }));
    answer = await Promise.race([run, silent]);
  } finally {
    clearTimeout(guard);
  }

  if (answer.silent) {
    try { if (child && typeof child.kill === 'function') child.kill(); } catch (_) { /* already gone */ }
    return failAll('runner-silent');
  }
  if (answer.error) return failAll(failKind(answer.error));

  const output = answer.data;
  const checks = S.settleChecks(collectorId, output);
  const plain = output !== null && typeof output === 'object' && !Array.isArray(output);
  let header = null;
  let context = null;
  let contextDropped = false;
  if (plain) {
    const headerSound = output.collector === collectorId && !S.validateCollectorOutput(output).some((p) => HEADER_PROBLEM.test(p));
    if (headerSound) header = { generatedAtUtc: output.generatedAtUtc, host: output.host, profile: output.profile };
    if (Object.prototype.hasOwnProperty.call(output, 'context')) {
      if (collectorId === 'newprog' && headerSound && S.validateContext(output.context).length === 0) context = output.context;
      else contextDropped = true;
    }
  }
  return finish('ok', null, checks, { header, context, contextDropped });
}

// ---------------------------------------------------------------------------
// The Syncro comparison (main process only)
// ---------------------------------------------------------------------------

// A Syncro account is named by its subdomain: "<name>.syncromsp.com". What is
// saved in Settings may be the bare name, the host or a whole address.
function subdomainKey(v) {
  if (typeof v !== 'string') return '';
  let s = v.trim().toLowerCase();
  if (!s || s.length > 255) return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#]/)[0];
  s = s.replace(/:\d+$/, '');
  s = s.split('.')[0];
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(s) ? s : '';
}

/**
 * Is the Syncro account on this PC ours? The answer judge.js takes as
 * `syncroMatched`:
 *   null                        could not compare at all (no subdomain saved in Settings, or the check gave no row)
 *   { HKLM32: true|false|null, HKLM64: true|false|null }
 *                               one answer for each registry view that has a row. true = the same account as
 *                               ours, false = a different one, null = that view names no account to compare.
 * Booleans and nulls only: neither subdomain is in the answer.
 *
 * @param {object[]} checks        settled checks, main-only fields still in
 * @param {string|null} ourSubdomain  the shop's own, from Settings. Never logged, never returned.
 * @returns {null|Object<string, boolean|null>}
 */
function syncroMatch(checks, ourSubdomain) {
  const ours = subdomainKey(ourSubdomain);
  if (!ours) return null;
  const check = (Array.isArray(checks) ? checks : []).find((c) => c && c.id === 'remote.syncro');
  if (!check || !Array.isArray(check.rows) || check.rows.length === 0) return null;
  const out = {};
  for (const row of check.rows) {
    if (!row || typeof row !== 'object' || typeof row.regView !== 'string' || row.regView === 'none') continue;
    const theirs = subdomainKey(row.shopSubdomain);
    const answer = theirs ? theirs === ours : null;
    // Two rows for one view cannot agree to differ: the worse answer stands.
    if (!Object.prototype.hasOwnProperty.call(out, row.regView)) out[row.regView] = answer;
    else if (out[row.regView] !== answer) out[row.regView] = out[row.regView] === false || answer === false ? false : null;
  }
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------------------
// The whole scan
// ---------------------------------------------------------------------------

/**
 * Run the collectors one after another, within one time budget, and judge
 * what they found: the first-stage checks and the second-stage checks
 * (settings, accounts) together.
 *
 * @param {object} input   CollectorInput for every collector
 * @param {object} [opts]
 * @param {string[]} [opts.collectors]   which to run, always in the contract's order (default: all five;
 *                                       quick first). An id that is not a collector is refused.
 * @param {number} [opts.budgetMs]       the whole scan's time budget (default SCAN_BUDGET_MS)
 * @param {string|null} [opts.shopSubdomain]  the shop's Syncro subdomain from Settings (main-only; see the top of this file)
 * @param {object} [opts.judge]          more input for judge.judgeScan: overrides, facts, callWindows,
 *                                       ourPathPrefixes, routinePublishers, workPc, jobStartUtc, timeZoneId
 * @param {object} [opts.judgeDeps]      judgeScan's second argument
 * @param {Function} [opts.runner] [opts.onProgress] [opts.scriptDir] [opts.now]   as runCollector
 * Rejects only when the settings are not sound, or an unknown collector (or none) was asked for.
 * @returns {Promise<{
 *   checks: object[],        every settled check, main-only fields REMOVED: safe to hand on
 *   collectors: object[],    per collector: collector, script, scriptError, stalledAt, ms, contextDropped
 *   timings: Object<string, {ms: number, wallMs: number|null}>,
 *   context: object|null,    collect-new's context (validated), or null
 *   host: object|null, profile: object|null, scanUtc: string|null,
 *   syncroMatched: null|Object<string, boolean|null>,
 *   judgeInput: object,      what job.js saveScan stores as extra.judgeInput (no checks, no secrets)
 *   judgement: object        what judge.judgeScan returned
 * }>}
 */
async function runScan(input, opts) {
  const o = opts || {};
  // Unsound settings are the caller's mistake, not something found on the PC:
  // refuse them outright. (The problems name fields, never their values.)
  const problems = S.validateCollectorInput(input);
  if (problems.length) throw new Error('Scan settings are not valid: ' + problems.join('; '));
  // Fix-and-join (logic ADV2-10): the second-stage collectors are runnable here,
  // and a name that is not a collector is refused rather than dropped.
  const wanted = Array.isArray(o.collectors) && o.collectors.length ? o.collectors : S.ALL_COLLECTOR_IDS;
  const ids = S.ALL_COLLECTOR_IDS.filter((id) => wanted.includes(id));
  if (!ids.length) throw new Error('No known collector was asked for');
  if (wanted.some((id) => !S.ALL_COLLECTOR_IDS.includes(id))) throw new Error('A collector that does not exist was asked for');
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const budgetMs = Number.isFinite(o.budgetMs) && o.budgetMs > 0 ? o.budgetMs : SCAN_BUDGET_MS;
  const deadline = now() + budgetMs;

  const raw = [];
  const runs = [];
  const timings = {};
  let context = null;
  let header = null;
  for (const id of ids) {
    const left = deadline - now();
    if (left < MIN_COLLECTOR_MS) {
      raw.push(...S.checksWhenScriptFails(id, 'timedOut', SCRIPT_FAIL_TEXT.budget));
      for (const c of S.COLLECTORS[id].checks) timings[c] = { ms: 0, wallMs: null };
      runs.push({ collector: id, script: 'timedOut', scriptError: 'budget', stalledAt: null, ms: 0, contextDropped: false });
      continue;
    }
    const r = await runCollector(id, input, { runner: o.runner, onProgress: o.onProgress, scriptDir: o.scriptDir, now: o.now, guardMs: o.guardMs, timeoutMs: left });
    raw.push(...r.checks);
    Object.assign(timings, r.timings);
    if (r.context) context = r.context;
    if (r.header && !header) header = r.header;
    runs.push({ collector: r.collector, script: r.script, scriptError: r.scriptError, stalledAt: r.stalledAt, ms: r.ms, contextDropped: r.contextDropped });
  }

  // The one use of both subdomains. After this line the PC's value is gone.
  const syncroMatched = syncroMatch(raw, o.shopSubdomain);
  const checks = raw.map((c) => S.stripMainOnly(c));

  const extra = o.judge && typeof o.judge === 'object' ? o.judge : {};
  const judgeInput = {
    checks,
    sinceUtc: input && input.sinceUtc,
    scanUtc: header ? header.generatedAtUtc : undefined,
    host: header ? header.host : undefined,
    syncroMatched,
    typedName: input && typeof input.toolName === 'string' ? input.toolName : undefined,
    // Every check of every collector that was asked for is expected, so one
    // that went missing shows as "could not check" and never as silence.
    expectedChecks: [].concat(...ids.map((id) => S.COLLECTORS[id].checks)),
  };
  for (const k of ['overrides', 'facts', 'callWindows', 'ourPathPrefixes', 'routinePublishers', 'workPc', 'jobStartUtc', 'timeZoneId']) {
    if (Object.prototype.hasOwnProperty.call(extra, k)) judgeInput[k] = extra[k];
  }
  // Fix-and-join: the PC's Windows time zone comes from collect-new's context
  // when the caller did not give one (the UK and EU summer-time rule needs it).
  if (judgeInput.timeZoneId === undefined && context && context.clock && typeof context.clock.timeZoneId === 'string') judgeInput.timeZoneId = context.clock.timeZoneId;
  const judgement = J.judgeScan(judgeInput, o.judgeDeps);
  // What job.js stores beside the checks so the stored scan can be judged
  // again to the same answer (job.js JUDGE_INPUT_KEYS). The checks are not
  // repeated, and overrides, facts and the like stay with the caller.
  const stored = {};
  for (const k of ['scanUtc', 'host', 'syncroMatched', 'typedName', 'expectedChecks', 'workPc', 'jobStartUtc', 'timeZoneId']) {
    if (judgeInput[k] !== undefined) stored[k] = judgeInput[k];
  }

  return {
    checks,
    collectors: runs,
    timings,
    context,
    host: header ? header.host : null,
    profile: header ? header.profile : null,
    scanUtc: header ? header.generatedAtUtc : null,
    syncroMatched,
    judgeInput: stored,
    judgement,
  };
}

module.exports = { runCollector, runScan, syncroMatch, subdomainKey, failKind, SCRIPT_FAIL_TEXT, GUARD_EXTRA_MS, SCAN_BUDGET_MS, MIN_COLLECTOR_MS };
