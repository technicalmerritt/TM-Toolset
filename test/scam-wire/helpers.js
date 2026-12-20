'use strict';

// Shared set-up for the scam wiring tests (src/main/scam-ipc.js and the
// places main.js wires it into). No Electron and no PowerShell: a fake
// ipcMain holds the handlers, and a fake runner answers for the five
// collectors (from the synthetic sample fixtures in test/scam/fixtures) and
// for act.ps1, as the engine's own test does.
//
// WHAT A PASS HERE DOES NOT SHOW: that the real scripts, the real Electron
// IPC or the real printToPDF behave as the fakes do. Nothing here has run on
// Windows.
//
// Everything is synthetic: Sam Carter, DESKTOP-7Q2K, ticket 48213, .example
// names. This repository is public.

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..', '..');
const MAIN = path.join(ROOT, 'src', 'main');
const SRC = path.join(MAIN, 'scam');
const S = require(path.join(SRC, 'schema.js'));
const A = require(path.join(SRC, 'actions-schema.js'));
const E = require(path.join(SRC, 'engine.js'));
const IPC = require(path.join(MAIN, 'scam-ipc.js'));

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROFILE = 'C:\\Users\\Sam Carter';
const PC = 'DESKTOP-7Q2K';
const SUBDOMAIN = 'example-shop';          // the made-up shop subdomain: on the fake PC, and nowhere in what the page gets
const TOKEN = 'T0KEN-canary-5f2e9a';       // stands in for the Syncro API token
const APP_ROOT = 'E:\\TMToolset';          // the protect list (main only)
const JOB_ID_RE = /^scam-\d{8}T\d{6}Z-[0-9a-f]{8}$/;

const clone = (v) => JSON.parse(JSON.stringify(v));
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'scam', 'fixtures', name), 'utf8'));
const CASE = fixture('case-supremo-helpline.json');
const SETTINGS = fixture('settings-sample-pc.json');
const ACCOUNTS = fixture('accounts-sample-pc.json');
const SINCE = CASE.input.sinceUtc;

// ---- the fake PC and runner (as test/scam/engine.test.js) --------------------

function fakePc() {
  const pc = { checks: clone(CASE.checks.concat(SETTINGS.checks, ACCOUNTS.checks)) };
  const rowsOf = (id) => (pc.checks.find((c) => c.id === id) || { rows: [] }).rows;
  pc.apply = (req) => {
    const t = req.target;
    if (req.actionId === 'disable-service') for (const id of ['remote.services', 'newprog.services', 'quick.services']) for (const r of rowsOf(id)) if (r.name === t.name && 'startMode' in r) r.startMode = 'disabled';
  };
  return pc;
}

function outputFor(pc, collector, scanUtc) {
  const src = collector === 'settings' ? SETTINGS : collector === 'accounts' ? ACCOUNTS : null;
  return {
    schema: S.SCHEMA_VERSION, collector, collectorVersion: '0.1.0', generatedAtUtc: scanUtc,
    input: { sinceUtc: SINCE, profileSid: SID, mode: 'scan', toolNameGiven: !!CASE.input.typedName },
    host: src ? Object.assign(clone(src.host), { utcOffsetMinutes: 0 }) : clone(CASE.input.host),
    profile: src ? clone(src.profile) : clone(CASE.input.profile),
    checks: clone(pc.checks.filter((c) => S.CHECKS[c.id].collector === collector)),
  };
}

function fakeRunner(pc, calls, clock) {
  return async (opts) => {
    const base = path.basename(opts.scriptPath);
    if (base === 'act.ps1') {
      const req = JSON.parse(opts.env.TM_SCAM_ACTION);
      calls.push('act:' + req.mode + ':' + req.actionId);
      if (req.actionId !== 'disable-service') throw new Error('the fake has no state for ' + req.actionId);
      const t = req.target;
      const before = { startMode: t.startMode, delayedStart: false };
      const r = { schema: 1, requestId: req.requestId, actionId: req.actionId, mode: req.mode, differs: [], ms: 5, notes: [] };
      if (req.mode === 'recheck') return Object.assign(r, { status: 'ready', error: null, before, after: null });
      if (req.mode === 'apply') { pc.apply(req); return Object.assign(r, { status: 'done', error: null, before: req.expect, after: { startMode: 'disabled', delayedStart: false } }); }
      return Object.assign(r, { status: 'done', error: null, before: req.expect, after: req.restore });
    }
    if (base === 'profiles.ps1') throw new Error('profiles.ps1 is answered by readProfiles in these tests');
    const id = S.ALL_COLLECTOR_IDS.find((x) => S.COLLECTORS[x].script === base);
    if (!id) throw new Error('a script the engine should not run: ' + base);
    calls.push('scan:' + id);
    // What the real script prints on stderr as each check starts (ps-runner passes these lines on).
    if (typeof opts.onProgress === 'function') {
      const ids = S.COLLECTORS[id].checks || Object.keys(S.CHECKS).filter((k) => S.CHECKS[k].collector === id);
      ids.forEach((checkId, i) => opts.onProgress('@@STEP@@' + (i + 1) + '/' + ids.length + ' ' + checkId));
      opts.onProgress('@@STEP@@1/1 C:\\Users\\Sam Carter not-a-check');
    }
    return outputFor(pc, id, clock.peek());
  };
}

function makeClock(startUtc) {
  let t = Date.parse(startUtc);
  return {
    now: () => { t += 60000; return new Date(t).toISOString(); },
    peek: () => new Date(t).toISOString(),
    ms: () => t,
  };
}

// ---- the fake ipcMain and an event from the page -------------------------------

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error('a second handler for ' + channel);
      handlers.set(channel, fn);
    },
  };
}

function fakeSender() {
  const sent = [];
  return { sent, send: (ch, payload) => sent.push({ ch, payload }), isDestroyed: () => false };
}

// ---- one registered scam-ipc ------------------------------------------------------

/**
 * Register scam-ipc against a temporary stick. o (all optional):
 *   flags, psAvailable, askDestructive, makeEngine, makeStore, engine (stub: used as the engine),
 *   syncro, shell, printToPdf, hostname, settings
 * Returns { ipc, call(channel, args, evt), w (the return of register), calls, logs, dir, cleanup, ... }
 */
function setup(o) {
  const x = o || {};
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-wire-'));
  const dir = path.join(base, 'stick', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const clock = makeClock('2026-12-20T10:40:00Z');
  const pc = fakePc();
  const calls = [];
  const logs = [];
  const asked = [];
  const ipc = fakeIpc();
  let n = 0;
  let rq = 0;
  const deps = {
    getDataDir: () => dir,
    settings: x.settings || { getForApi: async () => ({ subdomain: SUBDOMAIN, token: TOKEN }) },
    syncro: x.syncro,
    tmLog: (...a) => logs.push(a.map(String).join('|')),
    runPowerShellScript: fakeRunner(pc, calls, clock),
    powershellPath: () => path.join(base, 'no-powershell.exe'),
    psAvailable: x.psAvailable === undefined ? () => true : x.psAvailable,
    hostname: x.hostname || (() => PC),
    nowMs: () => clock.ms(),
    readProfiles: async () => ({
      profiles: [{ sid: SID, name: 'Sam Carter', path: PROFILE, lastUseUtc: '2026-12-19T09:00:00Z' }],
      computer: { model: 'Example Laptop 14', serial: 'EX123456', windows: 'Windows 11 Home 24H2' },
    }),
    protect: () => ({ appRoots: [APP_ROOT], pids: [4242], paths: [] }),
    storeOpts: { now: clock.now, randomHex: (bytes) => (++n).toString(16).padStart(bytes * 2, '0').slice(-bytes * 2) },
    engineOpts: { now: clock.now, clockMs: clock.ms, requestId: () => (++rq).toString(16).padStart(16, 'e') },
    askDestructive: x.askDestructive || (async (...a) => { asked.push(a); return false; }),
    shell: x.shell,
    printToPdf: x.printToPdf,
    readConfig: async () => ({ report: { technician: 'Alex Rowan' } }),
    brandName: async () => 'Technical Merritt Computer Services',
  };
  if (x.flags) deps.flags = x.flags;
  if (x.engine) deps.makeEngine = () => x.engine;
  if (x.makeEngine) deps.makeEngine = x.makeEngine;
  if (x.makeStore) deps.makeStore = x.makeStore;
  const w = IPC.register(ipc, deps);
  const call = async (channel, args, evt) => {
    const fn = ipc.handlers.get(channel);
    if (!fn) throw new Error('no handler for ' + channel);
    return fn(evt || { sender: fakeSender() }, args);
  };
  return { ipc, call, w, calls, logs, asked, dir, base, pc, clock, deps, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

// A job with a full scan, through the channels.
async function jobWithScan(t) {
  const r = await t.call('scam:createJob', { profileKey: SID, sinceUtc: SINCE, ticketNumber: '48213' });
  if (!r.ok) throw new Error('createJob: ' + JSON.stringify(r));
  const jobId = r.data.job.jobId;
  const scan = await t.call('scam:fullScan', { jobId, toolName: 'supr', workPc: false });
  if (!scan.ok) throw new Error('fullScan: ' + JSON.stringify(scan));
  return { jobId, scan };
}

// A stub engine: every method records its call and answers ok (or as told).
function stubEngine(answers) {
  const seen = [];
  const a = answers || {};
  const names = ['createJob', 'listJobs', 'closeJob', 'results', 'jobFolderPath', 'quickCheck', 'fullScan', 'checkAgain',
    'listActions', 'prepareAction', 'runAction', 'putBack', 'markClean', 'reportData',
    'syncroGateForJob', 'syncroGateForPc', 'syncroNotePreview', 'sendSyncroNote'];
  const eng = { seen };
  for (const k of names) {
    eng[k] = async (...args) => {
      seen.push(k);
      if (typeof a[k] === 'function') return a[k](...args);
      if (a[k] !== undefined) return a[k];
      // scam-ipc now reads the job first on every job channel (is it this PC's?
      // is it already clean?), so the default results answer is an open job of
      // this PC. Before the wiring fixes it was { ok: true, data: {} }.
      if (k === 'results') return { ok: true, data: { job: { jobId: args[0], state: 'open', computerName: PC, profileSid: SID, sinceUtc: SINCE } } };
      return { ok: true, data: {} };
    };
  }
  return eng;
}

// Every value that must never reach the renderer.
function assertScreenSafe(assert, data, where, t) {
  const text = JSON.stringify(data);
  assert.ok(!text.includes(SUBDOMAIN), where + ': the shop subdomain');
  assert.ok(!text.includes(TOKEN), where + ': the token');
  assert.ok(!text.includes('E:\\\\TMToolset'), where + ': the protect list');
  assert.ok(!/"(appRoots|pids|protect|windowsDir)":/.test(text), where + ': a protect-list field');
  for (const k of E.MAIN_ONLY_NAMES) assert.ok(!text.includes('"' + k + '":'), where + ': the main-only field ' + k);
  if (t) {
    // Neither the stick's data folder nor any job folder path, in either slash form.
    const forms = [t.base, t.dir, JSON.stringify(t.dir).slice(1, -1), 'tm-scam-wire-'];
    for (const f of forms) assert.ok(!text.includes(f), where + ': a folder path (' + f + ')');
    // (A "path" on a finding is a file on the customer's PC, shown as evidence; the job folder never is.)
    assert.ok(!/"(jobFolderPath|scamRoot|dataRoot)":/.test(text), where + ': a folder field');
  }
}

module.exports = {
  ROOT, MAIN, SRC, S, A, E, IPC,
  SID, PROFILE, PC, SUBDOMAIN, TOKEN, APP_ROOT, SINCE, JOB_ID_RE,
  setup, jobWithScan, stubEngine, fakeIpc, fakeSender, assertScreenSafe, clone, fixture,
};
