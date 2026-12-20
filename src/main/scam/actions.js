'use strict';

// Scam recovery: carrying out ONE fix, or putting one back.
//
// This is the only part of the feature that changes a customer's PC, so it is
// built to actions-schema.js (the contract) and nothing more:
//
//   planAction()   works out the real target of one fix from the STORED scan
//                  of the job (never from anything the screen sent) and either
//                  returns a plan or refuses, with a plain UK English reason.
//   runAction()    carries out a plan: re-check (reads only) -> journal intent
//                  -> apply -> journal result. Returns what the screen needs.
//   planPutBack() / runPutBack()   the same in reverse, from a journal entry.
//   listActionsFor()   the fixes the table allows for a finding, with their
//                  words, so the screen never invents one.
//
// Pure Node. No I/O of its own: the PowerShell runner, the journal and the
// clock are injected (deps). Nothing is logged. Customer PC facts only ever go
// to the journal (on the USB stick) and back to the caller.
//
// A caller can never pass a path, registry key, pid or command of its own:
// planAction takes ids only and resolves the rest itself, and runAction only
// accepts a plan that planAction issued (checked by identity, and frozen).
//
// LOCAL EXTENSIONS to the contract (the contract file is not changed; each is
// named in the hand-over):
//   - A finding offers a fix as finding.offers = [{ actionId, rows: [{ checkId,
//     rowKey }], uninstaller?: { checkId, rowKey } }]. The contract assumes
//     the first two fields; `uninstaller` points at the `file` row of the
//     program's own uninstaller (remove-program, method own-uninstaller).
//   - planAction takes the scan and the judgement as { jobId, number, checks }
//     and { jobId, scanNumber, list }, so "a finding from another job" and "not
//     the latest scan" can be told.
//   - LOCAL_ERRORS: two refusals the contract has no code for.
//   - psLocalTables(): the action script's own copy of each action's target
//     fields, state fields and what a failed re-check fact means. The script
//     carries it between "# ==== local-tables-begin ====" and
//     "# ==== local-tables-end ====" and a test holds the two together.
//
// NOTHING HERE HAS RUN ON WINDOWS.

const crypto = require('node:crypto');
const path = require('node:path');
const S = require('./schema.js');
const A = require('./actions-schema.js');

const SCRIPT_FILE = 'act.ps1';
const SCRIPT_DIR = __dirname;

// How long one call of the action script may take, by action. The script has
// its own inner limits (an uninstaller is waited for at most 10 minutes,
// hashing a large file takes a while); these sit above them. Estimates, not
// measurements (bench item).
const DEFAULT_TIMEOUT_MS = 120000;
const TIMEOUT_MS = Object.freeze({
  'remove-program': 12 * 60 * 1000,
  'quarantine-file': 10 * 60 * 1000,
  'remove-startup-shortcut': 5 * 60 * 1000,
  'stop-service': 3 * 60 * 1000,
  'delete-expired-quarantine': 5 * 60 * 1000,
});
const timeoutFor = (actionId) => TIMEOUT_MS[actionId] || DEFAULT_TIMEOUT_MS;
// If the runner itself never answers, give up this long after its own limit.
const GUARD_EXTRA_MS = 5000;

// Refusals with no code in the contract's ACTION_ERRORS. Nothing is written
// to the journal for either, and nothing on the PC is touched.
const LOCAL_ERRORS = Object.freeze({
  busy: Object.freeze({ status: 'refused', says: 'Another fix for this job is still running. Wait for it to finish, then try again.' }),
  'evidence-not-kept': Object.freeze({ status: 'refused', says: 'The hosts file could not be copied to the USB stick first, so nothing was changed. Check the stick, then try again.' }),
});

const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min) => typeof v === 'number' && Number.isInteger(v) && v >= (min === undefined ? 0 : min);
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}
const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

function errorCodeOf(error) { return typeof error === 'string' ? error.split(':')[0].trim() : ''; }

/** The sentence for an outcome. Never the script's own words: those can hold customer data and go to the detail only. */
function sentenceFor(status, error, actionId) {
  if (status === 'done') {
    const def = own(A.ACTIONS, actionId) ? A.ACTIONS[actionId] : null;
    return 'Done. ' + (def ? A.ACTION_KINDS[def.kind].says : '');
  }
  if (status === 'ready') return 'Checked: nothing has changed since the scan.';
  const code = errorCodeOf(error);
  if (own(A.ACTION_ERRORS, code)) return A.ACTION_ERRORS[code].says;
  if (own(LOCAL_ERRORS, code)) return LOCAL_ERRORS[code].says;
  return A.ACTION_ERRORS.error.says;
}

function refusal(code, detail) {
  const def = own(A.ACTION_ERRORS, code) ? A.ACTION_ERRORS[code] : own(LOCAL_ERRORS, code) ? LOCAL_ERRORS[code] : A.ACTION_ERRORS['bad-request'];
  const error = detail ? code + ': ' + String(detail).slice(0, 300) : code;
  return { ok: false, status: def.status, error, says: def.says };
}

const ownerOf = (finding) => {
  const o = isPlainObject(finding) ? finding.owner : null;
  if (typeof o === 'string') return o;
  if (isPlainObject(o) && typeof o.owner === 'string') return o.owner;
  return null;
};
const identityOf = (finding) => {
  const i = isPlainObject(finding) ? finding.identity : null;
  if (typeof i === 'string') return i;
  if (isPlainObject(i) && typeof i.level === 'string') return i.level;
  return null;
};

// ---------------------------------------------------------------------------
// What a finding offers
// ---------------------------------------------------------------------------

const OFFER_KEYS = ['actionId', 'rows', 'uninstaller'];
const isRowRef = (r) => isPlainObject(r) && Object.keys(r).length === 2 && typeof r.checkId === 'string' && typeof r.rowKey === 'string';

/** Is this offer shaped as the table allows? '' when it is, otherwise the ACTION_ERRORS code. */
function offerFault(offer) {
  if (!isPlainObject(offer) || Object.keys(offer).some((k) => !OFFER_KEYS.includes(k))) return 'action-not-offered';
  if (typeof offer.actionId !== 'string' || !own(A.ACTIONS, offer.actionId)) return 'not-in-table';
  const def = A.ACTIONS[offer.actionId];
  if (def.appliesTo.length === 0) return 'action-not-offered';   // not built from scan rows
  if (!Array.isArray(offer.rows) || offer.rows.length < 1 || offer.rows.length > A.MULTI_MAX) return 'action-not-offered';
  if (def.rows === 'one' && offer.rows.length !== 1) return 'action-not-offered';
  if (!offer.rows.every((r) => isRowRef(r) && def.appliesTo.includes(r.checkId))) return 'action-not-offered';
  if (own(offer, 'uninstaller')) {
    if (offer.actionId !== 'remove-program' || !isRowRef(offer.uninstaller) || !['remote.files', 'newprog.files'].includes(offer.uninstaller.checkId)) return 'action-not-offered';
  }
  return '';
}

/** Paths of findings labelled ours: the protection rule keeps away from them. */
function oursPaths(list) {
  const out = [];
  for (const f of Array.isArray(list) ? list : []) {
    if (ownerOf(f) !== 'ours') continue;
    for (const e of Array.isArray(f.evidence) ? f.evidence : []) {
      if (isPlainObject(e) && A.isLocalPath(e.path) && !out.includes(e.path)) out.push(e.path);
    }
  }
  return out;
}

function fullProtect(protect, list, profileSid) {
  const p = isPlainObject(protect) ? protect : {};
  const paths = (Array.isArray(p.paths) ? p.paths.filter((x) => typeof x === 'string') : []).concat(oursPaths(list));
  const out = {
    appRoots: Array.isArray(p.appRoots) ? p.appRoots.slice(0, 200) : [],
    pids: Array.isArray(p.pids) ? p.pids.slice(0, 200) : [],
    paths: [...new Set(paths)].slice(0, 200),
  };
  if (typeof p.windowsDir === 'string') out.windowsDir = p.windowsDir;
  // Review ADV2-05: the job's chosen account travels with every request, so
  // act.ps1 refuses to switch it off whatever the scan row says.
  const sids = (Array.isArray(p.sids) ? p.sids : []).concat(S.isSid(profileSid) ? [profileSid] : []).filter((x) => S.isSid(x));
  if (sids.length) out.sids = [...new Set(sids)].slice(0, 20);
  return out;
}

// The shared part of planAction and listActionsFor: from ids to a target.
function resolveOffer(input, actionId, finding) {
  const offers = Array.isArray(finding.offers) ? finding.offers.filter((o) => isPlainObject(o) && o.actionId === actionId) : [];
  if (offers.length !== 1) return { error: 'action-not-offered' };
  const offer = offers[0];
  const fault = offerFault(offer);
  if (fault) return { error: fault };
  if (ownerOf(finding) === 'ours') return { error: 'ours' };
  const checks = input.scan.checks;
  const rows = [];
  for (const ref of offer.rows) {
    const hit = A.findRow(checks, ref.checkId, ref.rowKey);
    if (!hit.ok) return { error: hit.error };
    rows.push({ checkId: ref.checkId, row: hit.row });
  }
  let uninstallerFile = null;
  if (offer.uninstaller) {
    const hit = A.findRow(checks, offer.uninstaller.checkId, offer.uninstaller.rowKey);
    if (!hit.ok) return { error: hit.error };
    uninstallerFile = hit.row;
  }
  const protect = fullProtect(input.protect, input.findings.list, input.job.profileSid);
  const built = A.buildTarget(actionId, rows, {
    profileSid: input.job.profileSid, identity: identityOf(finding), owner: ownerOf(finding), uninstallerFile, protect,
  });
  if (!built.ok) return { error: built.error };
  // LOCAL EXTENSION: buildTarget does not compare a pid with protect.pids (act.ps1 does,
  // and so does this): a process of this app or of the shop's agent is never stopped.
  if (Number.isInteger(built.target.pid) && Array.isArray(protect.pids) && protect.pids.includes(built.target.pid)) {
    return { error: 'protected-target', detail: 'the process is one of this app\'s or the shop\'s own' };
  }
  return { target: built.target, protect };
}

function checkScanInput(input) {
  const o = isPlainObject(input) ? input : {};
  const job = o.job;
  if (A.validateJob(job).length) return { error: 'bad-request', detail: 'the job could not be read soundly' };
  const scan = o.scan;
  const findings = o.findings;
  if (!isPlainObject(scan) || !Array.isArray(scan.checks) || !isPlainObject(findings) || !Array.isArray(findings.list)) return { error: 'finding-not-found' };
  // The scan and the judgement must be this job's, and the latest scan of it.
  if (scan.jobId !== job.jobId || findings.jobId !== job.jobId) return { error: 'finding-not-found', detail: 'the scan or the findings belong to another job' };
  if (!isInt(scan.number, 1) || scan.number !== job.scans || findings.scanNumber !== scan.number) return { error: 'finding-not-found', detail: 'not the latest scan of this job' };
  return { job, scan, findings, protect: o.protect };
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

// Plans planAction / planPutBack issued. runAction / runPutBack accept nothing else,
// so a plan cannot be made up, or a copy edited, by anyone holding one.
const ISSUED_FIX = new WeakSet();
const ISSUED_PUT_BACK = new WeakSet();

/**
 * Work out one fix from the stored scan. Takes ids only.
 * @param {object} input
 * @param {object} input.job        job.json as read from the stick (validateJob)
 * @param {{jobId: string, number: number, checks: object[]}} input.scan   the stored scan (storableScan)
 * @param {{jobId: string, scanNumber: number, list: object[]}} input.findings  judgement of that scan
 * @param {{jobId: string, findingId: string, actionId: string, reason?: string}} input.request  exactly the renderer's ActionRequest
 * @param {object} input.protect    from main: { appRoots, pids, paths?, windowsDir? } (this app's own folders and processes)
 * @returns {{ok: true, plan: object}|{ok: false, status: string, error: string, says: string}}
 */
function planAction(input) {
  const req = isPlainObject(input) ? input.request : null;
  if (A.validateRendererRequest(req).length) return refusal('bad-request');
  if (A.DECISION_IDS.includes(req.actionId)) return refusal('not-in-table', 'a decision is not a change to the PC');
  const s = checkScanInput(input);
  if (s.error) return refusal(s.error, s.detail);
  if (req.jobId !== s.job.jobId) return refusal('finding-not-found', 'the finding belongs to another job');
  if (s.job.state !== 'open') return refusal('job-not-open');
  const hits = s.findings.list.filter((f) => isPlainObject(f) && f.id === req.findingId);
  if (hits.length !== 1) return refusal('finding-not-found');
  const finding = hits[0];
  if (finding.status === 'clear' || finding.status === 'could-not-check') return refusal('action-not-offered');
  const r = resolveOffer(s, req.actionId, finding);
  if (r.error) return refusal(r.error);
  const text = A.actionText(req.actionId, r.target);
  const plan = deepFreeze({
    kind: 'fix',
    jobId: s.job.jobId,
    findingId: finding.id,
    actionId: req.actionId,
    target: clone(r.target),
    reason: typeof req.reason === 'string' && req.reason.trim() ? req.reason : null,
    protect: clone(r.protect),
    label: text.label,
    confirm: text.confirm,
    kindSays: text.kindSays,
    canPutBack: A.ACTIONS[req.actionId].putBack !== null,
  });
  ISSUED_FIX.add(plan);
  return { ok: true, plan };
}

/** Does a later journal entry show this target has been changed again since the fix at `fix`? */
function touchedSince(entries, fix) {
  const sameTarget = (e) => {
    if (e.actionId === A.PUT_BACK_ID) return e.reverses !== fix.seq && JSON.stringify(e.target) === JSON.stringify(fix.target);
    if (e.actionId !== fix.actionId) return false;
    if (JSON.stringify(e.target) === JSON.stringify(fix.target)) return true;
    // Settings and adapters: one value or adapter shared is enough.
    if (A.SETTINGS_ACTIONS.includes(fix.actionId)) {
      const mine = new Set(fix.target.values.map((v) => v.settingId + '|' + v.scope));
      return Array.isArray(e.target && e.target.values) && e.target.values.some((v) => mine.has(v.settingId + '|' + v.scope));
    }
    if (fix.actionId === 'disconnect-network') return (e.target.interfaceAliases || []).some((x) => fix.target.interfaceAliases.includes(x));
    return false;
  };
  const later = entries.filter((e) => e.seq > fix.seq && e.phase !== 'decision' && sameTarget(e));
  // A later finished change, or a later change whose outcome is not known.
  const open = new Set(A.openIntents(entries).map((e) => e.seq));
  return later.some((e) => (e.phase === 'result' && e.result && e.result.status !== 'refused' && e.result.status !== 'changed-since-scan' && e.result.status !== 'nothing-to-do') || (e.phase === 'intent' && open.has(e.seq)));
}

/**
 * Work out one put-back from the journal.
 * @param {object} input
 * @param {object} input.job
 * @param {object[]} input.entries  the whole journal, in order
 * @param {{jobId: string, entrySeq: number, reason?: string}} input.request  exactly the renderer's PutBackRequest
 * @param {object} input.protect
 * @param {{list: object[]}} [input.findings]  the latest judgement: the paths of findings labelled ours are
 *                                  protected in the put-back request as in a fix (review ADV2-10)
 */
function planPutBack(input) {
  const o = isPlainObject(input) ? input : {};
  const req = o.request;
  if (A.validatePutBackRequest(req).length) return refusal('bad-request');
  if (A.validateJob(o.job).length) return refusal('bad-request', 'the job could not be read soundly');
  if (req.jobId !== o.job.jobId) return refusal('bad-request', 'the entry belongs to another job');
  if (o.job.state === 'closed') return refusal('job-not-open');
  const entries = o.entries;
  if (!Array.isArray(entries) || A.validateJournal(entries).length) return refusal('bad-request', 'the journal could not be read soundly');
  if (entries.length && entries[0].jobId !== o.job.jobId) return refusal('bad-request', 'the journal belongs to another job');
  const can = A.canPutBack(entries, req.entrySeq);
  if (!can.ok) return refusal(can.error);
  const fix = can.entry;
  if (fix.after === null || fix.before === null) return refusal('not-a-fix');
  if (touchedSince(entries, fix)) return refusal('changed-since-fix');
  const def = A.ACTIONS[fix.actionId];
  const plan = deepFreeze({
    kind: 'put-back',
    jobId: o.job.jobId,
    findingId: fix.findingId,
    actionId: A.PUT_BACK_ID,
    fixActionId: fix.actionId,
    reverses: fix.seq,
    target: clone(fix.target),
    expect: clone(fix.after),
    restore: clone(fix.before),
    reason: typeof req.reason === 'string' && req.reason.trim() ? req.reason : null,
    protect: clone(fullProtect(o.protect, isPlainObject(o.findings) && Array.isArray(o.findings.list) ? o.findings.list : [], o.job.profileSid)),
    label: 'Put back',
    says: def.putBack,
  });
  ISSUED_PUT_BACK.add(plan);
  return { ok: true, plan };
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

const busyJobs = new Set();

function newRequestId(deps) {
  const v = typeof deps.requestId === 'function' ? deps.requestId() : crypto.randomBytes(8).toString('hex');
  if (typeof v !== 'string' || !/^[0-9a-f]{16}$/.test(v)) throw new Error('bad request id');
  return v;
}

function nowUtc(deps) {
  const t = typeof deps.now === 'function' ? deps.now() : new Date().toISOString();
  if (!S.isIsoUtc(t)) throw new Error('bad clock');
  return t;
}

// Run the script once. Resolves { raw } or { failure: 'script-timeout'|'script-failed' }. Never rejects.
async function callScript(request, deps) {
  let env;
  try { env = A.actionEnv(request); } catch (_) { return { invalid: true }; }
  const runner = deps.runner;
  if (typeof runner !== 'function') return { failure: 'script-failed' };
  const limit = timeoutFor(request.actionId);
  const guardMs = Number.isFinite(deps.guardMs) && deps.guardMs > 0 ? deps.guardMs : limit + GUARD_EXTRA_MS;
  let guard = null;
  let child = null;
  const silent = new Promise((resolve) => { guard = setTimeout(() => resolve({ failure: 'script-timeout', silent: true }), guardMs); });
  try {
    const run = Promise.resolve().then(() => runner({
      scriptPath: path.join(deps.scriptDir || SCRIPT_DIR, SCRIPT_FILE),
      env,
      timeoutMs: limit,
      onChild: (c) => { child = c; },
      onProgress: () => { /* progress lines are not passed on */ },
    })).then(
      (raw) => ({ raw }),
      (err) => ({ failure: err && typeof err.message === 'string' && /^Timed out\b/.test(err.message) ? 'script-timeout' : 'script-failed' }),
    );
    const answer = await Promise.race([run, silent]);
    if (answer.silent) { try { if (child && typeof child.kill === 'function') child.kill(); } catch (_) { /* gone */ } }
    return answer;
  } finally {
    clearTimeout(guard);
  }
}

function psRequest(plan, mode, seq, requestId, expect, restore) {
  return {
    schema: A.ACTIONS_SCHEMA_VERSION, mode, requestId, jobId: plan.jobId, seq,
    actionId: plan.kind === 'put-back' ? plan.fixActionId : plan.actionId,
    target: clone(plan.target), expect: expect === null ? null : clone(expect), restore: restore === null ? null : clone(restore), protect: clone(plan.protect),
  };
}

function entry(plan, seq, atUtc, phase, fields) {
  return Object.assign({
    v: A.JOURNAL_VERSION, jobId: plan.jobId, seq, atUtc, phase, intentSeq: null,
    actionId: plan.actionId, findingId: plan.findingId, target: clone(plan.target),
    before: null, after: null, result: null, reverses: plan.kind === 'put-back' ? plan.reverses : null, reason: plan.reason,
  }, fields);
}

async function readJournal(deps) {
  const j = deps.journal;
  if (!j || typeof j.read !== 'function' || typeof j.append !== 'function') return { error: 'no-job-folder' };
  let entries;
  try { entries = await j.read(); } catch (_) { return { error: 'no-job-folder' }; }
  if (!Array.isArray(entries) || A.validateJournal(entries).length) return { error: 'journal-not-written', detail: 'the journal on the stick could not be read soundly' };
  if (entries.length + 2 > A.JOURNAL_MAX_ENTRIES) return { error: 'journal-not-written', detail: 'the journal is full' };
  return { entries };
}

async function append(deps, e, stateActionId) {
  const line = A.journalLine(e, stateActionId);   // throws when the entry is not sound
  await deps.journal.append(e, line);
}

/** What the screen gets back. Values from the PC (in error and notes) are for textContent only. */
function outcome(o) {
  return {
    ok: o.status === 'done',
    status: o.status,
    error: o.error === undefined ? null : o.error,
    says: o.says || sentenceFor(o.status, o.error, o.actionId),
    canPutBack: !!o.canPutBack,
    outcomeKnown: o.outcomeKnown !== false,
    journalled: !!o.journalled,
    journalComplete: o.journalComplete !== false,
    intentSeq: o.intentSeq || null,
    resultSeq: o.resultSeq || null,
    notes: Array.isArray(o.notes) ? o.notes.slice(0, S.NOTES_MAX) : [],
  };
}

// The state of a fix whose outcome is not known: say so, plainly.
const UNKNOWN_SAYS = {
  'script-timeout': A.ACTION_ERRORS['script-timeout'].says,
  'script-failed': 'The fix may or may not have run: PowerShell stopped without reporting back. Scan again before doing anything else.',
  'malformed-result': A.ACTION_ERRORS['malformed-result'].says,
};

/**
 * Carry out a plan from planAction.
 * @param {object} plan   exactly as planAction returned it
 * @param {object} deps
 * @param {Function} deps.runner   ps-runner's runPowerShellScript, or a fake
 * @param {{read: Function, append: Function}} deps.journal  read() -> entries; append(entry, line) writes one line or throws
 * @param {Function} deps.now      -> ISO UTC
 * @param {Function} [deps.requestId]  -> 16 hex (tests)
 * @param {Function} [deps.keepHostsCopy]  remove-hosts-line: copies the hosts file to the evidence folder; must resolve before the change
 * @param {Function} [deps.jobState]  async () => the job's state as stored NOW; a fix only runs on an 'open' job (review ADV2-04)
 * @param {string} [deps.scriptDir] [deps.guardMs]
 * @returns {Promise<object>} outcome(): status, error, says, canPutBack, outcomeKnown, journalled, journalComplete, intentSeq, resultSeq, notes
 */
async function runAction(plan, deps) {
  const d = isPlainObject(deps) ? deps : {};
  if (!ISSUED_FIX.has(plan)) return outcome(refusal('bad-request', 'not a plan this app made'));
  if (busyJobs.has(plan.jobId)) return outcome(refusal('busy'));
  busyJobs.add(plan.jobId);
  try {
    return await runFix(plan, d);
  } finally {
    busyJobs.delete(plan.jobId);
  }
}

async function runFix(plan, d) {
  // Review ADV2-04: the plan was made while the job was open; it may have been
  // marked clean since. Asked again here, and job.js refuses the intent too.
  if (typeof d.jobState === 'function') {
    let st = null;
    try { st = await d.jobState(); } catch (_) { st = null; }
    if (st !== 'open') return outcome(refusal('job-not-open'));
  }
  const j = await readJournal(d);
  if (j.error) return outcome(refusal(j.error, j.detail));
  const seq = j.entries.length + 1;
  let reqId;
  let at;
  try { reqId = newRequestId(d); at = nowUtc(d); } catch (_) { return outcome(refusal('bad-request')); }

  // 1. Re-check: reads only. Nothing is journalled when it says no, because nothing was changed.
  const recheck = psRequest(plan, 'recheck', seq, reqId, null, null);
  const r1 = await callScript(recheck, d);
  if (r1.invalid) return outcome(refusal('bad-request'));
  if (r1.failure) return outcome({ status: 'failed', error: r1.failure, actionId: plan.actionId, says: A.ACTION_ERRORS[r1.failure].says + ' Nothing was changed: only the first check was running.' });
  const checked = A.settleResult(recheck, r1.raw);
  if (checked.status !== A.RECHECK_READY) {
    return outcome({ status: checked.status, error: checked.error, actionId: plan.actionId, notes: checked.notes });
  }

  // 2. Evidence the contract wants copied before the change.
  if (plan.actionId === 'remove-hosts-line') {
    if (typeof d.keepHostsCopy !== 'function') return outcome(refusal('evidence-not-kept'));
    try { await d.keepHostsCopy({ jobId: plan.jobId, seq, path: plan.target.path }); } catch (_) { return outcome(refusal('evidence-not-kept')); }
  }

  // 3. The intent, BEFORE the change. If it cannot be written, nothing is changed.
  const intent = entry(plan, seq, at, 'intent', { before: checked.before });
  try { await append(d, intent); } catch (e) { return outcome(refusal(e && e.code === 'job-not-open' ? 'job-not-open' : 'journal-not-written')); }

  // 4. Apply: re-reads, compares with what the re-check found, and only then changes.
  let applyId;
  try { applyId = newRequestId(d); } catch (_) { applyId = null; }
  let result;
  let known = true;
  if (!applyId) {
    result = A.failedResult({ requestId: '', actionId: plan.actionId, mode: 'apply' }, 'error: no request id');
  } else {
    const apply = psRequest(plan, 'apply', seq, applyId, checked.before, null);
    const r2 = await callScript(apply, d);
    if (r2.invalid) result = A.failedResult(apply, 'error: the request could not be made');
    else if (r2.failure) { result = A.failedResult(apply, r2.failure); known = false; }
    else {
      result = A.settleResult(apply, r2.raw);
      if (errorCodeOf(result.error) === 'malformed-result') known = false;
    }
  }

  // 5. The result. A run that died leaves a result that says the outcome is not known.
  let at2;
  try { at2 = nowUtc(d); } catch (_) { at2 = at; }
  const res = entry(plan, seq + 1, at2, 'result', {
    intentSeq: seq,
    before: result.before !== null && result.before !== undefined ? result.before : checked.before,
    after: result.after === undefined ? null : result.after,
    result: { status: result.status, error: result.error, differs: result.differs.slice() },
  });
  let complete = true;
  try { await append(d, res); } catch (_) { complete = false; }

  const code = errorCodeOf(result.error);
  let says = known ? undefined : UNKNOWN_SAYS[code] || A.ACTION_ERRORS['malformed-result'].says;
  if (!complete) says = 'The fix ran, but its record could not be written to the USB stick, so this job no longer knows what state it left. Scan again before doing anything else.';
  return outcome({
    status: result.status, error: result.error, actionId: plan.actionId, says,
    canPutBack: complete && result.status === 'done' && A.ACTIONS[plan.actionId].putBack !== null,
    outcomeKnown: known && complete, journalled: true, journalComplete: complete,
    intentSeq: seq, resultSeq: complete ? seq + 1 : null, notes: result.notes,
  });
}

/**
 * Carry out a plan from planPutBack. One call of the script (mode 'put-back'),
 * journalled intent and result around it like any fix.
 * @returns {Promise<object>} as runAction, plus jobBackToOpen (main moves a clean job back to open after a put-back)
 */
async function runPutBack(plan, deps) {
  const d = isPlainObject(deps) ? deps : {};
  if (!ISSUED_PUT_BACK.has(plan)) return outcome(refusal('bad-request', 'not a plan this app made'));
  if (busyJobs.has(plan.jobId)) return outcome(refusal('busy'));
  busyJobs.add(plan.jobId);
  try {
    const j = await readJournal(d);
    if (j.error) return outcome(refusal(j.error, j.detail));
    // Asked again against the journal as it is NOW: a second put-back is refused here.
    const can = A.canPutBack(j.entries, plan.reverses);
    if (!can.ok) return outcome(refusal(can.error));
    if (JSON.stringify(can.entry.target) !== JSON.stringify(plan.target) || JSON.stringify(can.entry.after) !== JSON.stringify(plan.expect)) return outcome(refusal('changed-since-fix'));
    if (touchedSince(j.entries, can.entry)) return outcome(refusal('changed-since-fix'));
    const seq = j.entries.length + 1;
    let reqId;
    let at;
    try { reqId = newRequestId(d); at = nowUtc(d); } catch (_) { return outcome(refusal('bad-request')); }
    const request = psRequest(plan, 'put-back', seq, reqId, plan.expect, plan.restore);
    try { A.actionEnv(request); } catch (_) { return outcome(refusal('bad-request')); }

    const intent = entry(plan, seq, at, 'intent', { before: plan.expect });
    try { await append(d, intent, plan.fixActionId); } catch (_) { return outcome(refusal('journal-not-written')); }

    const r = await callScript(request, d);
    let result;
    let known = true;
    if (r.invalid) result = A.failedResult(request, 'error: the request could not be made');
    else if (r.failure) { result = A.failedResult(request, r.failure); known = false; }
    else {
      result = A.settleResult(request, r.raw);
      if (errorCodeOf(result.error) === 'malformed-result') known = false;
    }
    let at2;
    try { at2 = nowUtc(d); } catch (_) { at2 = at; }
    const res = entry(plan, seq + 1, at2, 'result', {
      intentSeq: seq,
      before: result.before !== null && result.before !== undefined ? result.before : plan.expect,
      after: result.after === undefined ? null : result.after,
      result: { status: result.status, error: result.error, differs: result.differs.slice() },
    });
    let complete = true;
    try { await append(d, res, plan.fixActionId); } catch (_) { complete = false; }
    const code = errorCodeOf(result.error);
    let says = known ? (result.status === 'done' ? 'Put back. ' + plan.says : undefined) : UNKNOWN_SAYS[code] || A.ACTION_ERRORS['malformed-result'].says;
    if (!complete) says = 'It was put back, but the record could not be written to the USB stick, so this job no longer knows what state it left. Scan again before doing anything else.';
    const out = outcome({
      status: result.status, error: result.error, actionId: plan.fixActionId, says, canPutBack: false,
      outcomeKnown: known && complete, journalled: true, journalComplete: complete, intentSeq: seq, resultSeq: complete ? seq + 1 : null, notes: result.notes,
    });
    // Anything but a refusal may have changed the PC, so a clean job is no longer clean.
    out.jobBackToOpen = result.status !== 'refused' && result.status !== 'nothing-to-do' && result.status !== 'changed-since-scan';
    return out;
  } finally {
    busyJobs.delete(plan.jobId);
  }
}

// ---------------------------------------------------------------------------
// What the screen may show
// ---------------------------------------------------------------------------

/**
 * The fixes the table allows for one finding, with their words. The screen
 * shows these and nothing else; pressing one sends { jobId, findingId, actionId }.
 * @param {object} finding   one finding from the judgement
 * @param {object} [context] { job, scan, findings, protect } as for planAction: when given, each
 *                           fix is also worked out against the stored scan and its words filled in
 * @returns {object[]} [{ actionId, label, confirm, kindSays, kind, canPutBack, rows, available, why }]
 *   available: true / false (why: the sentence) / null when no context was given
 */
// LOCAL EXTENSION (wiring review S1): what a technician doing a fix by hand
// looks for, from the target built against the STORED row: the process or
// service name, the file, the hosts line, or the registry values. These are
// facts from the customer's PC, for the screen only (shown with textContent,
// never logged, never in a Syncro note). Up to 6 short lines.
function lookForOf(actionId, target) {
  const t = isPlainObject(target) ? target : {};
  const def = A.ACTIONS[actionId];
  const out = [];
  const add = (v) => { if (typeof v === 'string' && v.trim() && out.length < 6 && !out.includes(v.trim())) out.push(v.trim().slice(0, 300)); };
  if (def && typeof def.thing === 'string') add(t[def.thing]);
  if (actionId === 'stop-process' || actionId === 'quarantine-file' || actionId === 'remove-startup-shortcut') add(t.path);
  if (actionId === 'stop-service' || actionId === 'disable-service') add(t.exePath);
  if (actionId === 'remove-hosts-line') add(t.raw);
  if (actionId === 'remove-port-proxy' && typeof t.connect === 'string') add('to ' + t.connect);
  for (const v of Array.isArray(t.values) ? t.values : []) {
    if (!isPlainObject(v)) continue;
    const key = [v.hive, v.key, v.path].filter((x) => typeof x === 'string' && x).join('\\');
    add([key, typeof v.name === 'string' ? v.name : ''].filter(Boolean).join(' : '));
  }
  return out;
}

function listActionsFor(finding, context) {
  if (!isPlainObject(finding) || !Array.isArray(finding.offers)) return [];
  if (ownerOf(finding) === 'ours') return [];
  if (finding.status === 'clear' || finding.status === 'could-not-check') return [];
  const s = context === undefined ? null : checkScanInput(context);
  const seen = new Set();
  const out = [];
  for (const offer of finding.offers) {
    if (offerFault(offer) || seen.has(offer.actionId)) continue;
    // Two offers of one action on one finding would be ambiguous: neither is shown.
    if (finding.offers.filter((o) => isPlainObject(o) && o.actionId === offer.actionId).length !== 1) continue;
    seen.add(offer.actionId);
    const def = A.ACTIONS[offer.actionId];
    let target = {};
    let available = null;
    let why = null;
    if (s) {
      if (s.error) { available = false; why = sentenceFor('refused', s.error); }
      else {
        const r = resolveOffer(s, offer.actionId, finding);
        if (r.error) { available = false; why = sentenceFor('refused', r.error); }
        else { available = true; target = r.target; }
      }
    }
    const text = A.actionText(offer.actionId, target);
    out.push({ actionId: offer.actionId, label: text.label, confirm: text.confirm, kindSays: text.kindSays, kind: def.kind, canPutBack: def.putBack !== null, rows: offer.rows.length, available, why, lookFor: lookForOf(offer.actionId, target) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The script's local tables (see the top of this file)
// ---------------------------------------------------------------------------

const psQuote = (t) => '\'' + String(t).replace(/'/g, '\'\'') + '\'';
function specText(spec) {
  if (typeof spec === 'string') return spec;
  return (spec.nullable ? 'oneOf?:' : 'oneOf:') + spec.oneOf.join('|');
}

/**
 * $TargetSpec  per action: "field=type;field=type" (types as in the contract; oneOf:a|b, oneOf?:a|b when null is allowed)
 * $StateSpec   per action: the state field names, comma separated
 * $FactFail    per re-check fact: the status a failed fact gives
 * $ErrStatus   per ACTION_ERRORS code: the status it goes with
 * @returns {string} lines joined with "\n"
 */
function psLocalTables() {
  const t = A.ACTION_IDS.map((id) => '  ' + psQuote(id) + ' = ' + psQuote(Object.keys(A.ACTIONS[id].target).map((k) => k + '=' + specText(A.ACTIONS[id].target[k])).join(';')));
  const st = A.ACTION_IDS.map((id) => '  ' + psQuote(id) + ' = ' + psQuote(A.ACTIONS[id].state.join(',')));
  const f = Object.keys(A.RECHECK_FACTS).map((k) => '  ' + psQuote(k) + ' = ' + psQuote(A.RECHECK_FACTS[k].onFail));
  const e = Object.keys(A.ACTION_ERRORS).map((k) => '  ' + psQuote(k) + ' = ' + psQuote(A.ACTION_ERRORS[k].status));
  return ['$TargetSpec = @{'].concat(t, ['}', '$StateSpec = @{'], st, ['}', '$FactFail = @{'], f, ['}', '$ErrStatus = @{'], e, ['}']).join('\n');
}

module.exports = {
  SCRIPT_FILE, TIMEOUT_MS, DEFAULT_TIMEOUT_MS, LOCAL_ERRORS, timeoutFor,
  planAction, runAction, planPutBack, runPutBack, listActionsFor,
  offerFault, sentenceFor, psLocalTables,
};
