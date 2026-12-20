'use strict';

// Scam recovery: the engine. THE one doorway the later IPC layer calls.
//
// NOT WIRED IN. Nothing calls this yet: there is no IPC channel, no screen and
// no release. It joins the pieces that already exist:
//
//   scan.js        runs the collectors within one time budget and judges them
//   job.js         the job folder on the USB stick (job.json, scans, journal, evidence)
//   judge.js       findings from a scan (judge-settings.js for the second stage)
//   actions.js     one fix, or one put-back, from the STORED scan
//   report-model   the customer report's data
//   syncro-gate    whether anything may go to Syncro, and the counts-only note
//
// Every function takes plain data, uses only the dependencies handed to
// createEngine (the store, the PowerShell runner, the clock, main's protect
// list and the shop's Syncro subdomain), and returns plain data:
//   { ok: true, data } or { ok: false, code, error }   (error: plain UK English)
// The `data` of every function except jobFolderPath is safe to hand to the
// renderer: main-only fields are taken out by forScreen() (the shop's Syncro
// subdomain, main's protect list, the job folder's path, what is stored for the
// judge). Customer PC facts (account names, paths) are in it: the screen shows
// them with textContent and nothing logs them.
//
// Rules this file keeps (owner decisions, actions-schema.js):
//   - Every judgement the screen acts on is of the STORED scan (as job.js wrote
//     it, Syncro subdomain removed), so a fix is planned against exactly the
//     rows the technician saw. planAction refuses anything else.
//   - A fix needs { confirmed: true } for that one row. There is no "Fix all".
//   - Fixed / left come from the journal, never from the screen: the tiles,
//     the report, "mark clean" and the Syncro note all count through
//     report-model.mergeWithJournal.
//   - markClean works the counts out here; the caller only says what the
//     technician confirmed (review actions ADV2-07).
//   - A put-back or a decision on a clean job moves it back to open first; a
//     job whose Syncro note has been sent cannot be reopened, so neither can
//     be done on it.
//   - Nothing is logged.
//
// NOTHING HERE HAS RUN ON WINDOWS. test/scam/engine.test.js walks the approved
// sample's case with a fake PowerShell runner and a real job folder in a
// temporary directory.

const path = require('node:path');

const S = require('./schema.js');
const A = require('./actions-schema.js');
const J = require('./judge.js');
const SCAN = require('./scan.js');
const ACT = require('./actions.js');
const RM = require('./report-model.js');
const GATE = require('./syncro-gate.js');

const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Plain sentences for refusals this file makes itself.
const ENGINE_ERRORS = Object.freeze({
  'bad-input': 'TM Toolset asked for something it should not have. Nothing was changed. Close the tab, open it again and retry.',
  'no-runner': 'PowerShell could not be started from here, so nothing was checked or changed. Restart TM Toolset and try again.',
  'no-store': 'The scam jobs on this USB stick could not be reached. Check the stick is plugged in, then try again.',
  'not-confirmed': 'Nothing was changed: each fix must be confirmed on its own row first.',
  'finding-not-found': 'That finding is not in the latest scan of this job. Look at the results again.',
  'decision-not-allowed': 'That finding does not need a decision, so nothing was recorded.',
  'nothing-to-take-back': 'That finding has not been left as it is, so there is nothing to take back.',
  'note-already-sent': 'The Syncro note for this job has already been sent, so it cannot be changed now. Close this job and start a new one for this PC.',
  'scan-not-saved': 'The scan ran, but it could not be saved to the USB stick, so its results cannot be acted on. Check the stick, then scan again.',
  'scan-failed': 'The scan could not be run. Restart TM Toolset and try again.',
  'report-failed': 'The report could not be made.',
});

const fail = (code, error, extra) => Object.assign({ ok: false, code, error: error || ENGINE_ERRORS[code] || ENGINE_ERRORS['bad-input'] }, extra || {});
const done = (data) => ({ ok: true, data });
const fromStore = (r) => fail(r && typeof r.code === 'string' ? r.code : 'no-store', r && typeof r.error === 'string' ? r.error : undefined, r && isPlainObject(r.data) && Array.isArray(r.data.why) ? { why: r.data.why.slice() } : undefined);

// ---------------------------------------------------------------------------
// What may go to the screen
// ---------------------------------------------------------------------------

// Field names that never leave main, at any depth: the PC's Syncro subdomain
// (schema MAIN_ONLY_FIELDS), main's own folders and processes, the job
// folder's place on the stick, and what job.js stores for the judge.
const MAIN_ONLY_NAMES = Object.freeze([].concat(...Object.values(S.MAIN_ONLY_FIELDS), ['protect', 'scamRoot', 'jobFolder', 'judgeInput', 'syncroMatched', 'scriptDir']));

/** A deep copy with every main-only field taken out. */
function forScreen(v, depth) {
  const d = depth || 0;
  if (d > 40 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => forScreen(x, d + 1));
  const out = {};
  for (const k of Object.keys(v)) {
    if (MAIN_ONLY_NAMES.includes(k)) continue;
    if (typeof v[k] === 'function') continue;
    out[k] = forScreen(v[k], d + 1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Offers on first-stage findings (the join)
// ---------------------------------------------------------------------------
//
// judge-settings.js puts finding.offers on the second-stage findings. judge.js
// gives remote-tool and new-program findings the rows they came from
// (evidence[].rows = [{ checkId, rowKey }]); here each such row is turned into
// the fixes the table allows for it (A.ACTIONS[..].appliesTo), and each fix is
// built against the STORED row (A.buildTarget). A fix is offered only when it
// builds, and only when the finding has exactly one distinct target for it: the
// request the screen sends is { findingId, actionId } and must name one thing.
// A fix with two or more distinct targets on one finding (say two different
// program files) is not offered; finding.offersWithheld says so, and the
// screen tells the technician to deal with those by hand (open question in
// FOLLOWUPS.md 41: the request would need a row key to choose).
//
// Remote tools are offered fixes only when judge.js says offerRemoval (never
// ours, never tier 4 or accessibility software). New programs are offered
// fixes as in the approved sample (Remove, Quarantine); the table itself keeps
// "no guessing": remove-program for a program of unknown identity only goes
// ahead through Windows Installer, never through its own uninstaller.

const OFFER_ORDER = ['remove-program'].concat(A.DISMANTLE_ORDER, ['disable-firewall-rule']);
const ownerName = (f) => (typeof f.owner === 'string' ? f.owner : isPlainObject(f.owner) && typeof f.owner.owner === 'string' ? f.owner.owner : null);
const identityLevel = (f) => (typeof f.identity === 'string' ? f.identity : isPlainObject(f.identity) && typeof f.identity.level === 'string' ? f.identity.level : null);

// The file an uninstall command starts, as a path ('' when it cannot be told).
function uninstallerPathOf(cmd) {
  if (typeof cmd !== 'string') return '';
  const q = /^\s*"([^"]+)"/.exec(cmd);
  if (q) return q[1];
  const p = /^\s*([A-Za-z]:\\[^"]*?\.exe)\b/i.exec(cmd);
  return p ? p[1] : '';
}

function uninstallerRef(checks, row) {
  const exe = uninstallerPathOf(row && row.uninstallString);
  if (!exe || !A.isLocalPath(exe)) return null;
  const key = S.pathKey(exe);
  for (const checkId of ['remote.files', 'newprog.files']) {
    const c = checks.find((x) => isPlainObject(x) && x.id === checkId);
    const rows = c && Array.isArray(c.rows) ? c.rows.filter((r) => isPlainObject(r) && typeof r.path === 'string' && S.pathKey(r.path) === key) : [];
    if (rows.length === 1) {
      const rk = S.rowKey(checkId, rows[0]);
      if (rk) return { ref: { checkId, rowKey: rk }, row: rows[0] };
    }
  }
  return null;
}

/** Add finding.offers to first-stage findings that may have fixes. Changes the findings in place. */
function addOffers(findings, checks, job, protect) {
  for (const f of findings) {
    if (!isPlainObject(f) || (f.kind !== 'remote-tool' && f.kind !== 'new-program' && f.kind !== 'context-tool')) continue;
    if (Array.isArray(f.offers) && f.offers.length) continue;
    if (f.status !== 'needs-decision' || f.kind === 'context-tool' || ownerName(f) === 'ours' || (f.kind === 'remote-tool' && f.offerRemoval !== true)) { f.offers = []; continue; }
    const byAction = new Map();       // actionId -> Map(target JSON -> offer)
    for (const e of Array.isArray(f.evidence) ? f.evidence : []) {
      for (const ref of Array.isArray(e && e.rows) ? e.rows : []) {
        const hit = A.findRow(checks, ref.checkId, ref.rowKey);
        if (!hit.ok) continue;
        for (const actionId of A.ACTION_IDS) {
          const def = A.ACTIONS[actionId];
          if (!def.appliesTo.includes(ref.checkId)) continue;
          let un = null;
          if (actionId === 'remove-program') un = uninstallerRef(checks, hit.row);
          const built = A.buildTarget(actionId, [{ checkId: ref.checkId, row: hit.row }], {
            profileSid: job.profileSid, identity: identityLevel(f), owner: ownerName(f), uninstallerFile: un ? un.row : null, protect,
          });
          if (!built.ok) continue;
          if (Number.isInteger(built.target.pid) && Array.isArray(protect.pids) && protect.pids.includes(built.target.pid)) continue;
          if (!byAction.has(actionId)) byAction.set(actionId, new Map());
          const t = JSON.stringify(built.target);
          if (!byAction.get(actionId).has(t)) {
            const offer = { actionId, rows: [{ checkId: ref.checkId, rowKey: ref.rowKey }] };
            if (actionId === 'remove-program' && built.target.method === 'own-uninstaller' && un) offer.uninstaller = un.ref;
            byAction.get(actionId).set(t, offer);
          }
        }
      }
    }
    const offers = [];
    const withheld = [];
    for (const actionId of OFFER_ORDER.concat(A.ACTION_IDS.filter((x) => !OFFER_ORDER.includes(x)))) {
      const m = byAction.get(actionId);
      if (!m) continue;
      if (m.size === 1) offers.push(Array.from(m.values())[0]);
      else withheld.push({ actionId, targets: m.size });
    }
    f.offers = offers;
    f.actionIds = offers.map((o) => o.actionId);
    if (withheld.length) f.offersWithheld = withheld;
  }
  return findings;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {object} deps.store           job.js createStore() (main passes forbidden: [subdomain], secrets: [API token])
 * @param {Function} deps.runner        ps-runner's runPowerShellScript, or a fake (tests)
 * @param {Function} [deps.now]         () => ISO UTC (default: the system clock)
 * @param {Function} [deps.clockMs]     () => milliseconds, for the scan budget (default Date.now)
 * @param {Function} [deps.protect]     () => { appRoots, pids, paths?, windowsDir?, sids? }: this app's own folders and
 *                                      processes, and the shop agent's. MAIN-ONLY: never returned.
 * @param {Function} [deps.shopSubdomain]  () => the shop's Syncro subdomain from Settings, or null. MAIN-ONLY: used for one
 *                                      comparison in scan.js and to nothing else.
 * @param {object} [deps.judgeDeps]     judge.judgeScan's second argument (tests pass a matcher)
 * @param {number} [deps.budgetMs]      the whole scan's time budget (default scan.SCAN_BUDGET_MS)
 * @param {string} [deps.scriptDir] [deps.guardMs] [deps.requestId]   for tests
 */
function createEngine(deps) {
  const d = isPlainObject(deps) ? deps : {};
  const store = d.store;
  if (!store || typeof store.openJob !== 'function') throw new Error('createEngine needs the job store');
  const nowUtc = () => (typeof d.now === 'function' ? d.now() : new Date().toISOString());
  const protect = () => {
    let p = null;
    try { p = typeof d.protect === 'function' ? d.protect() : null; } catch (_) { p = null; }
    return isPlainObject(p) ? p : { appRoots: [], pids: [] };
  };
  const subdomain = () => {
    try { return typeof d.shopSubdomain === 'function' ? d.shopSubdomain() : null; } catch (_) { return null; }
  };
  const actDeps = (jobId, job) => ({
    runner: d.runner,
    journal: store.journalFor(jobId),
    now: d.now,
    requestId: d.requestId,
    scriptDir: d.scriptDir,
    guardMs: d.guardMs,
    keepHostsCopy: (a) => store.keepHostsCopy(Object.assign({ computerName: job.computerName }, a)),
    jobState: async () => { const r = await store.openJob(jobId); return r.ok ? r.data.job.state : null; },
  });

  // ---- reading a job --------------------------------------------------------

  async function load(jobId, needScan) {
    if (!A.isJobId(jobId)) return { error: fail('bad-input') };
    const o = await store.openJob(jobId);
    if (!o.ok) return { error: fromStore(o) };
    const jr = await store.readJournal(jobId);
    if (!jr.ok) return { error: fromStore(jr) };
    let scan = null;
    if (o.data.job.scans > 0) {
      const s = await store.readScan(jobId, o.data.job.scans);
      if (!s.ok) return { error: fromStore(s) };
      scan = s.data;
    } else if (needScan) return { error: fromStore({ code: 'no-scan', error: 'This job has no scan yet. Run the checks first.' }) };
    return { job: o.data.job, summary: o.data, entries: jr.data.entries, scan };
  }

  /** Judge a stored scan, exactly as the first judgement did, and add the first-stage offers. */
  function judgeStored(job, scan) {
    const ji = isPlainObject(scan.judgeInput) ? clone(scan.judgeInput) : {};
    const input = Object.assign(ji, { checks: scan.checks, sinceUtc: job.sinceUtc });
    const j = J.judgeScan(input, d.judgeDeps);
    addOffers(j.findings, scan.checks, job, protect());
    return j;
  }

  /** The judgement with the journal merged in: statuses, tiles and headline as the screen, the report and the note count them. */
  function mergedOf(j, entries, scanUtc) {
    const mj = RM.mergeWithJournal(j.findings, entries, undefined, scanUtc);
    const standing = mj.jr.putBackable;
    const rows = mj.merged.map((m) => {
      const backs = standing.filter((e) => e.findingId === m.f.id).map((e) => ({ entrySeq: e.seq, actionId: e.actionId, label: 'Put back', says: A.ACTIONS[e.actionId].putBack }));
      return Object.assign({}, m.f, {
        status: m.out.status,
        scanStatus: m.f.status,
        outcome: m.out.kind,
        leftReason: m.out.decision && typeof m.out.decision.reason === 'string' ? m.out.decision.reason : null,
        putBack: backs,
      });
    });
    const tiles = mj.tiles;
    return Object.assign({}, j, { findings: rows, counts: tiles, summary: J.summarise(rows, tiles, j.checks), journalSound: mj.jr.sound, interrupted: mj.jr.interrupted.length });
  }

  const scanUtcOf = (l) => (l && l.scan && typeof l.scan.finishedUtc === 'string' ? l.scan.finishedUtc : undefined);

  function viewOf(l, j) {
    const m = mergedOf(j, l.entries, scanUtcOf(l));
    return forScreen({
      job: l.job,
      scanNumber: l.scan ? l.scan.number : null,
      scanFinishedUtc: l.scan ? l.scan.finishedUtc : null,
      results: m,
    });
  }

  // ---- jobs -----------------------------------------------------------------

  /** Start a job. a: { computerName, profileSid, profileName, sinceUtc, ticketNumber } */
  async function createJob(a) {
    const r = await store.createJob(a);
    return r.ok ? done(forScreen({ job: r.data.job })) : fromStore(r);
  }

  /** The job and the latest results, judged from the stored scan, with the journal merged in. */
  async function results(jobId) {
    const l = await load(jobId, false);
    if (l.error) return l.error;
    if (!l.scan) return done(forScreen({ job: l.job, scanNumber: null, scanFinishedUtc: null, results: null }));
    return done(viewOf(l, judgeStored(l.job, l.scan)));
  }

  async function listJobs() {
    const r = await store.listJobs();
    return r.ok ? done(forScreen(r.data)) : fromStore(r);
  }

  async function closeJob(jobId) {
    if (!A.isJobId(jobId)) return fail('bad-input');
    const r = await store.closeJob(jobId);
    return r.ok ? done(forScreen({ job: r.data.job })) : fromStore(r);
  }

  /**
   * MAIN-ONLY: the job's folder on the stick, for main to open with
   * shell.openPath. Never send this to the renderer.
   */
  async function jobFolderPath(jobId) {
    if (!A.isJobId(jobId)) return fail('bad-input');
    const r = await store.openJob(jobId);
    if (!r.ok) return fromStore(r);
    return done({ path: path.join(store.scamRoot, jobId) });
  }

  // ---- scans ----------------------------------------------------------------

  async function scanFor(l, a, collectors) {
    if (typeof d.runner !== 'function') return { error: fail('no-runner') };
    const x = isPlainObject(a) ? a : {};
    const input = { sinceUtc: l.job.sinceUtc, profileSid: l.job.profileSid, profilePath: x.profilePath, toolName: typeof x.toolName === 'string' ? x.toolName : '', mode: 'scan' };
    if (S.validateCollectorInput(input).length) return { error: fail('bad-input') };
    const judge = { jobStartUtc: l.job.createdUtc };
    if (typeof x.workPc === 'boolean') judge.workPc = x.workPc;
    let r;
    try {
      r = await SCAN.runScan(input, {
        runner: d.runner, collectors, budgetMs: d.budgetMs, shopSubdomain: subdomain(), judge, judgeDeps: d.judgeDeps,
        onProgress: typeof x.onProgress === 'function' ? x.onProgress : undefined, scriptDir: d.scriptDir, now: d.clockMs, guardMs: d.guardMs,
      });
    } catch (_) {
      return { error: fail('scan-failed') };
    }
    const saved = await store.saveScan(l.job.jobId, r.checks, { finishedUtc: nowUtc(), judgeInput: r.judgeInput });
    if (!saved.ok) return { error: saved.code === 'forbidden-content' || saved.code === 'scan-too-big' ? fromStore(saved) : fail('scan-not-saved') };
    const runs = r.collectors.map((c) => ({ collector: c.collector, script: c.script, scriptError: c.scriptError, ms: c.ms }));
    return { number: saved.data.number, runs };
  }

  /**
   * A clean job whose note was sent, and whose new scan found something: start
   * a new job for the same PC, account, date and ticket, put that scan in it,
   * then close the old one (closed as clean). The new job is made first, so
   * there is never a moment with no open job while something is unsettled.
   * Returns { l } (the new job loaded) or { error }.
   */
  async function rollToNewJob(l) {
    const old = l.job;
    const nj = await store.createJob({ computerName: old.computerName, profileSid: old.profileSid, profileName: old.profileName, sinceUtc: old.sinceUtc, ticketNumber: old.ticketNumber });
    if (!nj.ok) return { error: fromStore(nj) };
    const newId = nj.data.job.jobId;
    const extra = { finishedUtc: l.scan.finishedUtc };
    if (isPlainObject(l.scan.judgeInput)) extra.judgeInput = l.scan.judgeInput;
    const saved = await store.saveScan(newId, l.scan.checks, extra);
    if (!saved.ok) return { error: saved.code === 'forbidden-content' || saved.code === 'scan-too-big' ? fromStore(saved) : fail('scan-not-saved') };
    await store.closeJob(old.jobId);   // a failure leaves it clean, which keeps nothing open: the new job holds the gate shut
    let nl = await load(newId, true);
    if (nl.error) return { error: nl.error };
    // What the technician left as it is in the old job, with a reason, is
    // still left in the new one: the same reason, marked as carried over, so
    // only what is new needs a decision. A fix is not carried over (its put
    // back stays with the old job's journal).
    const carried = mergedOf(judgeStored(old, l.scan), l.entries, scanUtcOf(l)).findings
      .filter((f) => f.outcome === 'left' && typeof f.leftReason === 'string' && f.leftReason.trim());
    const fresh = new Set(mergedOf(judgeStored(nl.job, nl.scan), nl.entries, scanUtcOf(nl)).findings.filter((f) => f.status === 'needs-decision').map((f) => f.id));
    let seq = nl.entries.length;
    for (const f of carried) {
      if (!fresh.has(f.id)) continue;
      const entry = {
        v: A.JOURNAL_VERSION, jobId: newId, seq: seq + 1, atUtc: nowUtc(), phase: 'decision', intentSeq: null,
        actionId: 'leave', findingId: f.id, target: null, before: null, after: null, result: null, reverses: null,
        reason: ('Carried over from the last job: ' + f.leftReason.trim()).slice(0, A.REASON_MAX_CHARS),
      };
      let line;
      try { line = A.journalLine(entry); } catch (_) { continue; }
      const w = await store.appendJournal(newId, entry, line);
      if (w.ok) seq += 1;
    }
    if (seq !== nl.entries.length) { nl = await load(newId, true); if (nl.error) return { error: nl.error }; }
    return { l: nl };
  }

  async function scanAndView(jobId, a, collectors, extra) {
    const l0 = await load(jobId, false);
    if (l0.error) return l0.error;
    if (l0.job.state === 'closed') return fromStore({ code: 'job-closed', error: 'This job is closed, so nothing more can be added to it. Start a new job for this PC.' });
    const s = await scanFor(l0, a, collectors);
    if (s.error) return s.error;
    let l = await load(jobId, true);
    if (l.error) return l.error;
    let j = judgeStored(l.job, l.scan);
    // A clean job whose new scan finds something that needs a decision is open again.
    let moved = null;
    if (l.job.state === 'clean' && mergedOf(j, l.entries, scanUtcOf(l)).counts['needs-decision'] > 0) {
      const re = await store.reopenJob(jobId);
      if (re.ok) { l = await load(jobId, true); if (l.error) return l.error; }
      else if (re.code === 'note-already-sent') {
        // Wiring review (end-to-end E): the note already told Syncro this PC
        // was clean, so this job cannot open again. Something new was found,
        // so Syncro posting must be shut again: a new job is started for this
        // PC with this scan in it, and this one is closed as clean.
        const nj = await rollToNewJob(l);
        if (nj.error) return nj.error;
        l = nj.l;
        j = judgeStored(l.job, l.scan);
        moved = { fromJobId: jobId, why: 'The Syncro note for the last job was already sent, so a new job was started for what this check found. Syncro posting is off again until this PC is marked clean.' };
      }
    }
    return done(Object.assign(viewOf(l, j), { collectors: s.runs }, moved ? { movedToNewJob: moved } : {}, extra || {}));
  }

  /**
   * "Make it safe": the quick collector only (what is running now, online or
   * not). With a jobId the result is saved as the job's latest scan, so "Stop
   * now" and "Disconnect" can be planned against it; without one, nothing is
   * saved and nothing can be fixed from it.
   * @param {object} a  { jobId?, profilePath, toolName?, sinceUtc?, profileSid? (both needed without a jobId) }
   */
  async function quickCheck(a) {
    const x = isPlainObject(a) ? a : {};
    if (x.jobId !== undefined) return scanAndView(x.jobId, x, ['quick'], { quick: true });
    if (typeof d.runner !== 'function') return fail('no-runner');
    const input = { sinceUtc: x.sinceUtc, profileSid: x.profileSid, profilePath: x.profilePath, toolName: typeof x.toolName === 'string' ? x.toolName : '', mode: 'scan' };
    if (S.validateCollectorInput(input).length) return fail('bad-input');
    let r;
    try {
      r = await SCAN.runScan(input, { runner: d.runner, collectors: ['quick'], shopSubdomain: subdomain(), judgeDeps: d.judgeDeps, scriptDir: d.scriptDir, now: d.clockMs, guardMs: d.guardMs });
    } catch (_) {
      return fail('scan-failed');
    }
    return done(forScreen({ job: null, scanNumber: null, quick: true, saved: false, results: r.judgement, collectors: r.collectors.map((c) => ({ collector: c.collector, script: c.script, scriptError: c.scriptError, ms: c.ms })) }));
  }

  /**
   * The full scan: all five collectors within the scan budget, saved to the
   * job, judged from what was saved.
   * @param {object} a  { jobId, profilePath, toolName?, workPc?, onProgress? }
   */
  async function fullScan(a) {
    const x = isPlainObject(a) ? a : {};
    return scanAndView(x.jobId, x, S.ALL_COLLECTOR_IDS);
  }

  /** "Check again": a full scan after the fixes. Same as fullScan; the report reads it as the check again. */
  async function checkAgain(a) {
    const x = isPlainObject(a) ? a : {};
    return scanAndView(x.jobId, x, S.ALL_COLLECTOR_IDS, { checkAgain: true });
  }

  // ---- decisions and fixes ----------------------------------------------------

  async function findingIn(jobId, findingId) {
    const l = await load(jobId, true);
    if (l.error) return l;
    const j = judgeStored(l.job, l.scan);
    const m = mergedOf(j, l.entries, scanUtcOf(l));
    const row = m.findings.find((f) => f.id === findingId) || null;
    const raw = j.findings.find((f) => f.id === findingId) || null;
    return { l, j, m, row, raw };
  }

  /**
   * What can be done with one row: the fixes the table allows (with their
   * words, worked out against the stored scan), leave / take back, and the
   * fixes on it that can be put back.
   * @param {object} a  { jobId, findingId }
   */
  async function listActions(a) {
    const x = isPlainObject(a) ? a : {};
    if (!A.isJobId(x.jobId) || typeof x.findingId !== 'string') return fail('bad-input');
    const r = await findingIn(x.jobId, x.findingId);
    if (r.error) return r.error;
    if (!r.row) return fail('finding-not-found');
    const open = r.l.job.state === 'open';
    const fixes = r.raw && r.row.status === 'needs-decision'
      ? ACT.listActionsFor(r.raw, { job: r.l.job, scan: { jobId: r.l.job.jobId, number: r.l.scan.number, checks: r.l.scan.checks }, findings: { jobId: r.l.job.jobId, scanNumber: r.l.scan.number, list: r.j.findings }, protect: protect() })
      : [];
    return done(forScreen({
      findingId: r.row.id,
      status: r.row.status,
      fixes: fixes.map((f) => Object.assign({}, f, open ? {} : { available: false, why: 'Fixes can only be made while the job is open.' })),
      withheld: Array.isArray(r.raw && r.raw.offersWithheld) ? r.raw.offersWithheld : [],
      fixByHand: r.raw && typeof r.raw.fixByHand === 'string' ? r.raw.fixByHand : null,
      canLeave: r.row.status === 'needs-decision' && r.l.job.state !== 'closed',
      canTakeBack: r.row.outcome === 'left' && r.l.job.state !== 'closed',
      putBack: r.row.putBack,
    }));
  }

  /** Leave a finding with a reason, or take that back. Journalled as a decision; nothing on the PC changes. */
  async function decide(req) {
    if (A.validateRendererRequest(req).length || !A.DECISION_IDS.includes(req.actionId)) return fail('bad-input');
    const r = await findingIn(req.jobId, req.findingId);
    if (r.error) return r.error;
    if (!r.row) return fail('finding-not-found');
    if (r.l.job.state === 'closed') return fromStore({ code: 'job-closed', error: 'This job is closed, so nothing more can be added to it. Start a new job for this PC.' });
    if (req.actionId === 'leave' && r.row.status !== 'needs-decision') return fail('decision-not-allowed');
    if (req.actionId === 'undo-leave' && r.row.outcome !== 'left') return fail('nothing-to-take-back');
    if (r.l.job.state === 'clean') {
      if (r.l.job.syncro.notePostedUtc !== null) return fail('note-already-sent');
      const re = await store.reopenJob(req.jobId);
      if (!re.ok) return fromStore(re);
    }
    const entry = {
      v: A.JOURNAL_VERSION, jobId: req.jobId, seq: r.l.entries.length + 1, atUtc: nowUtc(), phase: 'decision', intentSeq: null,
      actionId: req.actionId, findingId: req.findingId, target: null, before: null, after: null, result: null, reverses: null,
      reason: typeof req.reason === 'string' && req.reason.trim() ? req.reason.trim() : null,
    };
    let line;
    try { line = A.journalLine(entry); } catch (_) { return fail('bad-input'); }
    const w = await store.appendJournal(req.jobId, entry, line);
    if (!w.ok) return fromStore(w);
    const v = await results(req.jobId);
    return v.ok ? done(Object.assign(v.data, { decided: { findingId: req.findingId, actionId: req.actionId, seq: entry.seq } })) : v;
  }

  /**
   * The words for one fix before it runs: the screen shows `confirm` and only
   * then calls runAction with confirmed: true. Changes nothing.
   * @param {object} req  { jobId, findingId, actionId }
   */
  async function prepareAction(req) {
    if (A.validateRendererRequest(req).length || A.DECISION_IDS.includes(req.actionId)) return fail('bad-input');
    const r = await findingIn(req.jobId, req.findingId);
    if (r.error) return r.error;
    const p = ACT.planAction({ job: r.l.job, scan: { jobId: r.l.job.jobId, number: r.l.scan.number, checks: r.l.scan.checks }, findings: { jobId: r.l.job.jobId, scanNumber: r.l.scan.number, list: r.j.findings }, request: req, protect: protect() });
    if (!p.ok) return fail(String(p.error).split(':')[0], p.says);
    return done({ findingId: p.plan.findingId, actionId: p.plan.actionId, label: p.plan.label, confirm: p.plan.confirm, kindSays: p.plan.kindSays, canPutBack: p.plan.canPutBack });
  }

  /**
   * Run one fix, or record a decision.
   * @param {object} req   exactly the renderer's ActionRequest { jobId, findingId, actionId, reason? }
   * @param {object} [o]   { confirmed: true } — required for a fix (the technician confirmed THIS row)
   * @returns {Promise<object>} ok: the call worked; data.outcome: actions.js outcome() (status, says, canPutBack ...); data.results: the new view
   */
  async function runAction(req, o) {
    if (!isPlainObject(req)) return fail('bad-input');
    if (A.DECISION_IDS.includes(req.actionId)) return decide(req);
    if (A.validateRendererRequest(req).length) return fail('bad-input');
    if (!(isPlainObject(o) && o.confirmed === true)) return fail('not-confirmed');
    if (typeof d.runner !== 'function') return fail('no-runner');
    const r = await findingIn(req.jobId, req.findingId);
    if (r.error) return r.error;
    const p = ACT.planAction({ job: r.l.job, scan: { jobId: r.l.job.jobId, number: r.l.scan.number, checks: r.l.scan.checks }, findings: { jobId: r.l.job.jobId, scanNumber: r.l.scan.number, list: r.j.findings }, request: req, protect: protect() });
    if (!p.ok) return fail(String(p.error).split(':')[0], p.says);
    const out = await ACT.runAction(p.plan, actDeps(req.jobId, r.l.job));
    // A file moved into quarantine is listed in the evidence manifest (it stays on the PC).
    let manifestNote = null;
    if (out.status === 'done' && (p.plan.actionId === 'quarantine-file' || p.plan.actionId === 'remove-startup-shortcut') && out.resultSeq) {
      manifestNote = await recordQuarantine(req.jobId, r.l, p.plan, out.resultSeq);
    }
    const v = await results(req.jobId);
    const data = { outcome: forScreen(out), results: v.ok ? v.data.results : null };
    if (manifestNote) data.outcome.notes = data.outcome.notes.concat([manifestNote]).slice(0, S.NOTES_MAX);
    return done(data);
  }

  async function recordQuarantine(jobId, l, plan, resultSeq) {
    const NOTE = 'The file is in quarantine on this PC, but it could not be added to the evidence list on the USB stick. The record of the fix is kept.';
    try {
      const jr = await store.readJournal(jobId);
      if (!jr.ok) return NOTE;
      const res = jr.data.entries.find((e) => e.seq === resultSeq);
      if (!res || !isPlainObject(res.after) || typeof res.after.quarantineId !== 'string') return NOTE;
      const t = plan.target;
      const zoneRow = [].concat(...l.scan.checks.filter((c) => c.id === 'newprog.files' || c.id === 'remote.files').map((c) => c.rows || [])).find((x) => isPlainObject(x) && typeof x.path === 'string' && typeof t.path === 'string' && S.pathKey(x.path) === S.pathKey(t.path));
      const record = {
        v: 1, quarantineId: res.after.quarantineId, jobId, seq: res.seq, originalPath: t.path,
        sizeBytes: typeof res.after.sizeBytes === 'number' ? res.after.sizeBytes : t.sizeBytes,
        sha256: res.after.sha256, createdUtc: t.createdUtc || res.atUtc, modifiedUtc: t.modifiedUtc || res.atUtc,
        sddl: null, zoneText: zoneRow && typeof zoneRow.zoneText === 'string' ? zoneRow.zoneText : null,
        quarantinedAtUtc: res.atUtc, keepUntilUtc: A.keepUntil(res.atUtc),
      };
      const w = await store.recordQuarantined(jobId, record, l.job.computerName);
      return w.ok ? null : NOTE;
    } catch (_) {
      return NOTE;
    }
  }

  /**
   * Put one fix back. A clean job is moved back to open first (a job whose
   * Syncro note has been sent cannot be, so nothing is put back on it).
   * @param {object} req  exactly the renderer's PutBackRequest { jobId, entrySeq, reason? }
   * @param {object} [o]  { confirmed: true } — required
   */
  async function putBack(req, o) {
    if (A.validatePutBackRequest(req).length) return fail('bad-input');
    if (!(isPlainObject(o) && o.confirmed === true)) return fail('not-confirmed');
    if (typeof d.runner !== 'function') return fail('no-runner');
    let l = await load(req.jobId, false);
    if (l.error) return l.error;
    if (l.job.state === 'clean') {
      if (l.job.syncro.notePostedUtc !== null) return fail('note-already-sent');
      const re = await store.reopenJob(req.jobId);
      if (!re.ok) return fromStore(re);
      l = await load(req.jobId, false);
      if (l.error) return l.error;
    }
    const list = l.scan ? judgeStored(l.job, l.scan).findings : [];
    const p = ACT.planPutBack({ job: l.job, entries: l.entries, request: req, protect: protect(), findings: { list } });
    if (!p.ok) return fail(String(p.error).split(':')[0], p.says);
    const out = await ACT.runPutBack(p.plan, actDeps(req.jobId, l.job));
    const v = await results(req.jobId);
    return done({ outcome: forScreen(out), results: v.ok ? v.data.results : null });
  }

  // ---- the end of the job ---------------------------------------------------------

  /**
   * Mark the job clean. The counts are worked out here, from the stored scan
   * and the journal; only the technician's answers come from the caller.
   * @param {object} a  { jobId, couldNotCheckAccepted: boolean, confirmed: boolean }
   */
  async function markClean(a) {
    const x = isPlainObject(a) ? a : {};
    const l = await load(x.jobId, true);
    if (l.error) return l.error;
    const m = mergedOf(judgeStored(l.job, l.scan), l.entries, scanUtcOf(l));
    const counts = {};
    for (const k of S.FINDING_STATUSES) counts[k] = m.counts[k];
    const r = await store.markClean(x.jobId, { counts, couldNotCheckAccepted: x.couldNotCheckAccepted === true, confirmed: x.confirmed === true });
    return r.ok ? done(forScreen({ job: r.data.job, counts })) : fromStore(r);
  }

  /**
   * The report's data (report-model.buildReport), from the stored scans and the journal.
   * @param {object} a  { jobId, answers?, typeId?, technician?, afterRestart?, options? (customerName, computer, largePrint, ...) }
   */
  async function reportData(a) {
    const x = isPlainObject(a) ? a : {};
    const l = await load(x.jobId, true);
    if (l.error) return l.error;
    const j = judgeStored(l.job, l.scan);
    const earlier = [];
    for (let n = 1; n < l.scan.number; n += 1) {
      const s = await store.readScan(l.job.jobId, n);
      if (s.ok) earlier.push(judgeStored(l.job, s.data));
    }
    const results = l.entries.filter((e) => e.phase === 'result');
    const lastChange = results.length ? results[results.length - 1].atUtc : null;
    const options = Object.assign({}, isPlainObject(x.options) ? x.options : {});
    options.earlierJudgements = earlier;
    options.scanUtc = scanUtcOf(l);
    const host = isPlainObject(l.scan.judgeInput) && isPlainObject(l.scan.judgeInput.host) ? l.scan.judgeInput.host : null;
    if (options.utcOffsetMinutes === undefined && host && typeof host.utcOffsetMinutes === 'number') options.utcOffsetMinutes = host.utcOffsetMinutes;
    // The latest scan is the "check again" when it came after the last change and there was a scan before it.
    if (l.scan.number > 1 && lastChange && Date.parse(l.scan.finishedUtc) > Date.parse(lastChange)) {
      options.recheck = { atUtc: l.scan.finishedUtc, afterRestart: x.afterRestart === true, judgement: mergedOf(j, l.entries, scanUtcOf(l)) };
    }
    const man = await store.readManifest(l.job.jobId);
    if (man.ok) options.manifest = man.data;
    const r = RM.buildReport({ job: l.job, answers: x.answers, typeId: x.typeId, scanResult: j, journal: l.entries, technician: x.technician, options });
    if (!r.ok) return fail('report-failed', r.error);
    return done(forScreen(r.data));
  }

  // ---- Syncro ------------------------------------------------------------------

  /** May this job's one note be sent now? { allowed, why } */
  async function syncroGateForJob(jobId) {
    return done(await GATE.mayPostForJob(store, jobId));
  }

  /** For every other tab: may anything go to Syncro about this PC now? pc: { computerName, profileSid? } */
  async function syncroGateForPc(pc) {
    return done(await GATE.mayPostForPc(store, pc));
  }

  async function mergedJudgementFor(jobId) {
    const l = await load(jobId, true);
    if (l.error) return l;
    return { l, judgement: mergedOf(judgeStored(l.job, l.scan), l.entries, scanUtcOf(l)) };
  }

  /** The note as it would be sent (counts only), for the screen to show first. Sends nothing. */
  async function syncroNotePreview(jobId) {
    const m = await mergedJudgementFor(jobId);
    if (m.error) return m.error;
    const c = GATE.noteCounts({ judgement: m.judgement, entries: m.l.entries });
    if (!c.ok) return fail('bad-input', c.error);
    const note = GATE.buildNote(c.data);
    if (!note.ok) return fail('bad-input', note.error);
    const gate = await GATE.mayPostForJob(store, jobId);
    return done({ counts: c.data, subject: note.data.subject, text: note.data.text, allowed: gate.allowed, why: gate.why });
  }

  /**
   * Send the one counts-only note. `post` is main's syncro.postComment bound to
   * the ticket: async ({ subject, body, hidden: true }) => { ok }.
   */
  async function sendSyncroNote(a) {
    const x = isPlainObject(a) ? a : {};
    const m = await mergedJudgementFor(x.jobId);
    if (m.error) return m.error;
    const r = await GATE.sendNoteOnce({ store, jobId: x.jobId, judgement: m.judgement, post: x.post });
    return r.ok ? done(r.data) : fail('syncro', r.error);
  }

  return Object.freeze({
    createJob, listJobs, closeJob, results, jobFolderPath,
    quickCheck, fullScan, checkAgain,
    listActions, prepareAction, runAction, putBack,
    markClean, reportData,
    syncroGateForJob, syncroGateForPc, syncroNotePreview, sendSyncroNote,
  });
}

module.exports = { createEngine, addOffers, forScreen, uninstallerPathOf, ENGINE_ERRORS, MAIN_ONLY_NAMES };
