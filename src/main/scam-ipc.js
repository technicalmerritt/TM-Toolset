'use strict';
// Scam recovery: every IPC channel of the tab, its library and its case
// records. main.js calls register() once; nothing else in main touches the
// engine (src/main/scam/engine.js, the single doorway).
//
//   scam:status          (none)                                fixes on/off, PowerShell present, WinPE, check group labels, by-hand steps
//   scam:profiles        (none)                                the Windows accounts: [{ key: SID, name, lastUseUtc, likely }] (never a path)
//   scam:toolList        (none)                                counts and names from rmm-db.json (no PC data)
//   scam:matchTool       { text }                              the typed program name matched against the list
//   scam:createJob       { profileKey, sinceUtc, ticketNumber } start a job for this PC
//   scam:quickCheck      { jobId?, profileKey?, toolName? }    "Is anyone connected right now?" (read-only)
//   scam:fullScan        { jobId, toolName?, workPc? }         all five collectors; progress on scam:progress
//   scam:checkAgain      { jobId, toolName?, workPc? }         the same, after the fixes
//   scam:results         { jobId }                             the job, its latest results and the saved set-up answers
//   scam:saveAnswers     { jobId, typeId, answers, connectHow } keep the set-up answers with the job (on the stick only)
//   scam:listJobs        (none)                                the jobs on the stick (no names; thisPc true/false)
//   scam:closeJob        { jobId }
//   scam:listActions     { jobId, findingId }                  what can be done with one row, with by-hand steps
//   scam:prepareAction   { jobId, findingId, actionId, reason? } the words for one fix (changes nothing)
//   scam:runAction       { jobId, findingId, actionId, reason? } a fix (FIXES-OFF GUARD), or leave / undo-leave (record only)
//   scam:putBack         { jobId, entrySeq, reason? }          put one fix back (FIXES-OFF GUARD, always)
//   scam:markClean       { jobId, couldNotCheckAccepted, confirmed }
//   scam:reportData      { jobId, answers, typeId, afterRestart, largePrint, safePhraseCards, customerName }
//   scam:reportPdf       (same)                                the "Scam check report" PDF, saved in the job folder on the stick
//   scam:openReport      { jobId }                             open that PDF (main finds it; no path is ever sent)
//   scam:openJobFolder   { jobId }                             open the job folder (main finds it; no path is ever sent)
//   scam:notePreview     { jobId }                             the counts-only Syncro note, and whether it may be sent
//   scam:sendNote        { jobId }                             send it (only once the PC is marked clean; once)
//   scam:progress        event, main -> the asking page only:  { collector, n, total, checkId }
//   scamLib:meta | type | advice | search | caseTags | safePhrase | topTen | contacts | printCards | printTopTen
//   scamCases:add | addSuggestion | stats
//
// Every handler returns { ok: true, data } or { ok: false, code, error } (the
// engine's `why` is kept), with the error in plain UK English. Engine data is
// passed through engine.forScreen (and again after the screen-only fields are
// added), so the job folder's path, the protect list, the Syncro subdomain and
// the judge's inputs never reach the renderer. The page sends only ids and the
// technician's answers; every real target comes from the stored scan.
//
// FIXES ARE SWITCHED OFF in this version (scam/release-flags.js). The guard is
// here, in main, before any confirm dialog, engine call or PowerShell.
//
// A job belongs to the PC it was started on (its computer name). On any other
// PC, and always in WinPE, a job can only be listed (as "another PC's job")
// and closed: its findings, report and note never reach this PC's screen.
//
// The log gets counts and outcomes only: never a name, path, program, SID,
// ticket number, answer, subdomain or token.

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');

const RELEASE_FLAGS = require('./scam/release-flags');
const BH = require('./scam/by-hand');
const S = require('./scam/schema');
const A = require('./scam/actions-schema');
const JOB = require('./scam/job');
const ENGINE = require('./scam/engine');
const IDENTIFY = require('./scam/identify');
const LIBRARY = require('./scam/library/library');
const SAFE_PHRASE = require('./scam/library/safe-phrase');
const CASES = require('./scam/library/cases');
const REPORT_HTML = require('./scam/report/report-html');
const PDF = require('./scam/report/pdf');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const CTRL = /[\u0000-\u001f\u007f]/;

// ---- the plain sentences ----------------------------------------------------
const FIXES_OFF_MSG = 'Fixes are switched off in this version until they have been tried on a spare PC. Do this one by hand for now, using the steps shown.';
const NO_PS_MSG = 'Windows PowerShell could not be found on this computer, so nothing was checked or changed. Scam recovery only works on Windows. Check the PC is running Windows, then restart TM Toolset.';
const SCAM_OPEN_MSG = 'A scam recovery job is open on this PC. Syncro posting is off until the PC is marked clean in Scam recovery.';
const FAILED_MSG = 'Scam recovery hit a problem it did not expect, so nothing was changed. Restart TM Toolset and try again.';
const BAD_MSG = 'That request was not understood, so nothing was checked or changed. Close the tab, open it again and try again.';
const BUSY_MSG = 'A check or a change is already running in Scam recovery. Wait for it to finish, then try again.';
const NO_TICKET_MSG = 'This job has no ticket number, so the note has nowhere to go. Add the note in Syncro by hand.';
const NO_SYNCRO_MSG = 'Syncro is not set up in Settings, so the note was not sent. Set it up, or add the note in Syncro by hand.';
const PROFILES_MSG = 'The Windows accounts on this PC could not be read, so nothing was checked. Restart TM Toolset and try again.';
const NO_PROFILE_MSG = 'That Windows account is no longer in the list. Choose the account again, then try again.';
const NO_PROFILES_MSG = 'No Windows accounts were found on this PC, so nothing was checked. Restart TM Toolset and try again.';
const LIB_MSG = 'The scam library could not be read. Close TM Toolset, open it again and try again.';
const OTHER_PC_MSG = 'This job was started on another PC. Carry it on from that PC, or close it.';
const ALREADY_CLEAN_MSG = 'This job is already marked clean, so nothing was changed.';
const SETUP_FILE = 'setup.json';
const CONNECT_HOW = ['video', 'phone', 'unknown'];
// The programs shown first under "How did they connect?": the approved
// sample's 24, the ones that turn up most in scams. Names only; the counts
// always come from rmm-db.json, and a name the list no longer has is skipped.
const FEATURED_TOOLS = ['anydesk', 'teamviewer', 'ultraviewer', 'supremo', 'zoho-assist', 'screenconnect', 'rustdesk', 'deskin', 'hoptodesk',
  'iperius-remote', 'todesk', 'getscreen', 'aeroadmin', 'ammyy-admin', 'remotepc', 'remote-utilities', 'logmein-rescue', 'gotomypc',
  'chrome-remote-desktop', 'quick-assist', 'tightvnc', 'parsec', 'netsupport-manager', 'splashtop'];

const FIXES_OFF = () => ({ ok: false, code: 'fixes-off', error: FIXES_OFF_MSG });
const NO_PS = () => ({ ok: false, code: 'no-powershell', error: NO_PS_MSG });
const BAD = () => ({ ok: false, code: 'bad-input', error: BAD_MSG });
const BUSY = () => ({ ok: false, code: 'busy', error: BUSY_MSG });
const FAILED = () => ({ ok: false, code: 'failed', error: FAILED_MSG });
const OTHER_PC = () => ({ ok: false, code: 'other-pc', error: OTHER_PC_MSG });
const CANCELLED = (what) => ({ ok: false, code: 'cancelled', cancelled: true, error: what || 'Cancelled. Nothing was changed.' });

const REPORT_FILE = 'Scam check report.pdf';
const ANSWER_SEEN = ['card-number', 'bank-login', 'code', 'email-open', 'photo-id'];
const CONNECTED = ['yes', 'no', 'not-sure'];
const CONTACT_KINDS = ['phone', 'shortcode', 'web', 'name'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ERR_CODE_RE = /^[A-Z][A-Z0-9_]{1,24}$/;

// ---- small checks -------------------------------------------------------------
const cleanLine = (v, max) => (isStr(v) ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const isId = (v) => isStr(v) && ID_RE.test(v);
const isoNow = (ms) => new Date(Math.floor((ms === undefined ? Date.now() : ms) / 1000) * 1000).toISOString().replace('.000Z', 'Z');

function register(ipcMain, deps) {
  const d = isObj(deps) ? deps : {};
  const flags = isObj(d.flags) ? d.flags : RELEASE_FLAGS;
  const fixesOn = () => flags.FIXES_ENABLED === true;
  const hostname = typeof d.hostname === 'function' ? d.hostname : () => os.hostname();
  const nowMs = typeof d.nowMs === 'function' ? d.nowMs : () => Date.now();
  const log = (cat, action, status, detail) => { try { if (typeof d.tmLog === 'function') d.tmLog(cat, action, status, detail); } catch { /* never */ } };
  const psAvailable = typeof d.psAvailable === 'function' ? d.psAvailable : () => {
    try { const p = typeof d.powershellPath === 'function' ? d.powershellPath() : ''; return !!p && fs.existsSync(p); } catch { return false; }
  };
  const library = d.library || LIBRARY;
  let rmmDb = null;
  const db = () => { if (!rmmDb) rmmDb = d.rmmDb || require('./scam/rmm-db.json'); return rmmDb; };

  // ---- the Syncro secrets: kept in this closure, never logged, never returned ----
  const cache = { subdomain: null, token: '' };
  async function refreshSecrets() {
    try {
      const s = d.settings && typeof d.settings.getForApi === 'function' ? await d.settings.getForApi() : null;
      if (s) {
        cache.subdomain = isStr(s.subdomain) && s.subdomain.trim() ? s.subdomain.trim().toLowerCase() : null;
        cache.token = isStr(s.token) ? s.token : '';
      }
    } catch { /* keep what was read last */ }
  }

  // ---- the store and the engine, made once, when first needed ----
  let store = null;
  let engine = null;
  let casesStore = null;
  function dataDir() { return d.getDataDir(); }
  function getStore() {
    if (!store) {
      store = (typeof d.makeStore === 'function' ? d.makeStore : JOB.createStore)(Object.assign({
        dataRoot: dataDir(),
        forbidden: () => (cache.subdomain ? [cache.subdomain] : []),
        secrets: () => (cache.token ? [cache.token] : []),
      }, isObj(d.storeOpts) ? d.storeOpts : {}));
    }
    return store;
  }
  function systemRoot() { const r = process.env.SystemRoot || process.env.windir || ''; return A.isLocalPath(r) ? r : ''; }
  // This app's own folders and processes, which no fix may touch. MAIN-ONLY.
  function protectList() {
    const roots = [];
    const add = (p) => { if (isStr(p) && (A.isLocalPath(p) || /^[A-Za-z]:\\$/.test(p)) && !roots.includes(p)) roots.push(p); };
    try {
      const exeDir = path.win32.dirname(process.execPath);
      add(exeDir);
      // The top of the stick, when the app runs from a drive that is not the PC's own Windows drive.
      const root = path.win32.parse(exeDir).root;
      const sysRoot = systemRoot() ? path.win32.parse(systemRoot()).root : '';
      if (root && sysRoot && root.toLowerCase() !== sysRoot.toLowerCase()) add(root);
    } catch { /* not a Windows path */ }
    try { add(dataDir()); } catch { /* ignore */ }
    const pids = [process.pid];
    try { for (const m of (d.app && typeof d.app.getAppMetrics === 'function' ? d.app.getAppMetrics() : [])) if (m && Number.isInteger(m.pid) && m.pid > 0 && !pids.includes(m.pid)) pids.push(m.pid); } catch { /* ignore */ }
    const out = { appRoots: roots, pids: pids.slice(0, 200), paths: [], sids: [] };
    if (systemRoot()) out.windowsDir = systemRoot();
    return out;
  }
  function getEngine() {
    if (!engine) {
      engine = (typeof d.makeEngine === 'function' ? d.makeEngine : ENGINE.createEngine)(Object.assign({
        store: getStore(),
        runner: d.runPowerShellScript,
        protect: typeof d.protect === 'function' ? d.protect : protectList,
        shopSubdomain: () => cache.subdomain || null,
      }, isObj(d.engineOpts) ? d.engineOpts : {}));
    }
    return engine;
  }
  function getCases() {
    if (!casesStore) {
      casesStore = CASES.createStore({
        fs: d.casesFs || fs, dir: () => dataDir(), library, now: nowMs, randomBytes: crypto.randomBytes,
        onEvent: (name, counts) => {
          const n = isObj(counts) ? Object.keys(counts).filter((k) => Number.isInteger(counts[k]) || (k === 'code' && ERR_CODE_RE.test(String(counts[k])))).map((k) => k + ' ' + counts[k]).join(', ') : '';
          log('scam', 'cases ' + String(name).replace(/[^a-z-]/g, '').slice(0, 30), '', n);
        },
      });
    }
    return casesStore;
  }

  // ---- what goes back to the page ----
  const forScreen = (v) => ENGINE.forScreen(v);
  const errOf = (r) => {
    const o = { ok: false, code: isStr(r && r.code) ? r.code : 'failed', error: isStr(r && r.error) && r.error ? r.error : FAILED_MSG };
    if (r && Array.isArray(r.why)) o.why = r.why.filter(isStr).slice(0, 10);
    else if (r && isStr(r.why)) o.why = r.why;
    return o;
  };
  // The screen group of a finding: the CHECK_GROUPS key of its first check.
  function screenGroupOf(f) {
    const ids = Array.isArray(f.checkIds) ? f.checkIds : [];
    const first = ids.find((x) => isStr(x) && Object.prototype.hasOwnProperty.call(S.CHECKS, x)) || (isStr(f.checkId) && Object.prototype.hasOwnProperty.call(S.CHECKS, f.checkId) ? f.checkId : null);
    if (first) return S.CHECKS[first].group;
    if (isStr(f.group) && Object.prototype.hasOwnProperty.call(S.CHECK_GROUPS, f.group)) return f.group;
    return 'remote-tools';
  }
  function decorateFinding(f) {
    if (!isObj(f)) return f;
    const ids = new Set();
    for (const id of Array.isArray(f.actionIds) ? f.actionIds : []) ids.add(id);
    for (const w of Array.isArray(f.offersWithheld) ? f.offersWithheld : []) if (isObj(w)) ids.add(w.actionId);
    for (const pb of Array.isArray(f.putBack) ? f.putBack : []) if (isObj(pb)) ids.add(pb.actionId);
    const byHand = {};
    for (const id of ids) { const s = BH.stepsFor(id); if (s.length) byHand[id] = s; }
    if (Array.isArray(f.putBack) && f.putBack.length) byHand['put-back'] = BH.stepsFor('put-back');
    const putBack = Array.isArray(f.putBack) ? f.putBack.map((pb) => (isObj(pb) ? Object.assign({}, pb, fixesOn() ? { available: true } : { available: false, why: FIXES_OFF_MSG }) : pb)) : f.putBack;
    return Object.assign({}, f, { screenGroup: screenGroupOf(f), byHand, putBack });
  }
  function decorate(data) {
    if (!isObj(data)) return data;
    const out = Object.assign({}, data, { fixesOff: !fixesOn() });
    if (isObj(data.results) && Array.isArray(data.results.findings)) {
      out.results = Object.assign({}, data.results, { findings: data.results.findings.map(decorateFinding) });
    }
    return forScreen(out);
  }
  const pass = (r) => (r && r.ok === true ? { ok: true, data: decorate(r.data) } : errOf(r));

  // ---- one wrapper: arguments made a plain object, every throw caught ----
  const wrap = (channel, fn) => async (evt, args) => {
    try {
      return await fn(isObj(args) ? args : {}, evt);
    } catch (e) {
      log('scam', channel, 'failed', e && ERR_CODE_RE.test(String(e.code)) ? String(e.code) : '');
      return FAILED();
    }
  };
  let busy = false;
  const exclusive = async (fn) => {
    if (busy) return BUSY();
    busy = true;
    try { return await fn(); } finally { busy = false; }
  };

  // ---- input checks ----
  const jobIdOf = (a) => (A.isJobId(a.jobId) ? a.jobId : null);
  const toolOf = (a) => (a.toolName === undefined || a.toolName === null ? '' : isStr(a.toolName) && a.toolName.length <= 60 ? cleanLine(a.toolName, 60) : null);
  const workPcOf = (a) => (a.workPc === undefined || a.workPc === null ? undefined : typeof a.workPc === 'boolean' ? a.workPc : null);
  const reasonOf = (a) => {
    if (a.reason === undefined || a.reason === null) return undefined;
    if (!isStr(a.reason) || a.reason.length > 300) return null;
    const r = a.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return r;
  };

  // ---- the Windows accounts (paths stay here) ----
  const profiles = new Map();   // sid -> { name, path, lastUseUtc }
  let computerFacts = null;     // { model, serial, windows }
  async function loadProfiles() {
    let data;
    if (typeof d.readProfiles === 'function') data = await d.readProfiles();
    else data = await d.runPowerShellScript({ scriptPath: path.join(__dirname, 'scam', 'profiles.ps1'), timeoutMs: 60000 });
    const list = isObj(data) ? (Array.isArray(data.profiles) ? data.profiles : isObj(data.profiles) ? [data.profiles] : []) : [];
    profiles.clear();
    for (const p of list.slice(0, 100)) {
      if (!isObj(p) || !S.isSid(p.sid) || p.sid.length > 184) continue;
      if (!(isStr(p.path) && /^[A-Za-z]:\\[^\u0000-\u001f"<>|?*]+$/.test(p.path) && p.path.length <= 260)) continue;
      const name = cleanLine(p.name, 80);
      if (!name) continue;
      profiles.set(p.sid, { name, path: p.path, lastUseUtc: S.isIsoUtc(p.lastUseUtc) ? p.lastUseUtc : null });
    }
    const c = isObj(data) && isObj(data.computer) ? data.computer : {};
    computerFacts = { model: cleanLine(c.model, 80), serial: cleanLine(c.serial, 40), windows: cleanLine(c.windows, 80) };
    return profiles.size;
  }
  async function profilePathFor(sid) {
    if (!profiles.has(sid)) { try { await loadProfiles(); } catch { return null; } }
    const p = profiles.get(sid);
    return p ? p.path : null;
  }
  function likelySid() {
    let best = null;
    for (const [sid, p] of profiles) if (!best || (p.lastUseUtc || '') > (profiles.get(best).lastUseUtc || '')) best = sid;
    return best;
  }

  // Progress for one scan, to the page that asked and nobody else.
  const progressTo = (evt) => (p) => {
    try {
      const wc = evt && evt.sender;
      if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
      const x = isObj(p) ? p : {};
      wc.send('scam:progress', {
        collector: isStr(x.collector) ? x.collector.slice(0, 20) : '',
        n: Number.isInteger(x.n) ? x.n : 0,
        total: Number.isInteger(x.total) ? x.total : 0,
        checkId: isStr(x.checkId) ? x.checkId.slice(0, 60) : null,
      });
    } catch { /* the page has gone */ }
  };

  async function jobOf(jobId) {
    const r = await getEngine().results(jobId);
    return r && r.ok && isObj(r.data) && isObj(r.data.job) ? { job: r.data.job } : { error: errOf(r) };
  }

  // A job belongs to the PC it was started on. In WinPE no job is this PC's:
  // the computer name there is never the customer PC's own. A job with no
  // computer name (none is made that way by createJob) cannot be told apart,
  // so it is treated as this PC's outside WinPE.
  const sameName = (x, y) => isStr(x) && isStr(y) && x.trim().toLowerCase() === y.trim().toLowerCase();
  function forThisPc(job) {
    if (d.isWinPE === true || !isObj(job)) return false;
    if (job.computerName === null || job.computerName === undefined || job.computerName === '') return true;
    return sameName(job.computerName, hostname());
  }
  /** The job, only when it is this PC's: { job } or { error }. */
  async function thisPcJob(jobId) {
    const j = await jobOf(jobId);
    if (j.error) return j;
    return forThisPc(j.job) ? j : { error: OTHER_PC() };
  }

  // ---- setup.json: the set-up answers and the PC's facts, kept with the job on the stick ----
  // Never logged, never synced, never in the note. The store does not check
  // files it does not know, and removing the job removes this with it.
  async function jobDir(jobId) {
    const f = await getEngine().jobFolderPath(jobId);
    return f && f.ok === true && isStr(f.data && f.data.path) ? f.data.path : null;
  }
  function setupOf(raw) {
    const x = isObj(raw) ? raw : {};
    const out = {};
    if (isId(x.typeId)) out.typeId = x.typeId;
    if (CONNECT_HOW.includes(x.connectHow)) out.connectHow = x.connectHow;
    out.answers = answersOf(x.answers);
    if (isObj(x.computer)) out.computer = { model: cleanLine(x.computer.model, 80), serial: cleanLine(x.computer.serial, 40), windows: cleanLine(x.computer.windows, 80) };
    return out;
  }
  async function readSetup(jobId) {
    const dir = await jobDir(jobId);
    if (!dir) return null;
    try {
      const buf = await fsp.readFile(path.join(dir, SETUP_FILE));
      if (buf.length > 64 * 1024) return null;
      return setupOf(JSON.parse(buf.toString('utf8')));
    } catch { return null; }
  }
  async function writeSetup(jobId, next) {
    const dir = await jobDir(jobId);
    if (!dir) return false;
    const text = JSON.stringify(setupOf(next), null, 2);
    // Never the shop's Syncro subdomain or token, even typed into an answer by mistake.
    const low = text.toLowerCase();
    if ((cache.subdomain && low.includes(cache.subdomain)) || (cache.token && text.includes(cache.token))) return false;
    const file = path.join(dir, SETUP_FILE);
    const tmp = file + '.tmp-' + process.pid;
    try {
      await fsp.writeFile(tmp, text);
      await fsp.rename(tmp, file);
      return true;
    } catch {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      return false;
    }
  }

  // =========================================================================
  // Main-only channels
  // =========================================================================

  ipcMain.handle('scam:status', wrap('scam:status', async () => {
    const byHand = {};
    for (const id of A.ACTION_IDS.concat(['put-back'])) byHand[id] = BH.stepsFor(id);
    let toolsDated = null;
    try { toolsDated = isStr(db().dated) ? db().dated : null; } catch { toolsDated = null; }
    return {
      ok: true,
      data: {
        fixesEnabled: fixesOn(),
        fixesOffMessage: FIXES_OFF_MSG,
        powershell: psAvailable(),
        canDisconnect: false,
        winpe: d.isWinPE === true,
        checkGroups: Object.assign({}, S.CHECK_GROUPS),
        toolsDated,
        byHand,
      },
    };
  }));

  ipcMain.handle('scam:profiles', wrap('scam:profiles', async () => {
    if (!psAvailable()) return NO_PS();
    try { await loadProfiles(); } catch { return { ok: false, code: 'profiles-failed', error: PROFILES_MSG }; }
    const likely = likelySid();
    const list = Array.from(profiles.entries())
      .sort((x, y) => String(y[1].lastUseUtc || '').localeCompare(String(x[1].lastUseUtc || '')))
      .map(([sid, p]) => ({ key: sid, name: p.name, lastUseUtc: p.lastUseUtc, likely: sid === likely }));
    log('scam', 'profiles', 'ok', list.length + ' accounts');
    return { ok: true, data: { profiles: list } };
  }));

  ipcMain.handle('scam:toolList', wrap('scam:toolList', async () => {
    const list = db();
    const c = IDENTIFY.countTools(list);
    const tools = Array.isArray(list.tools) ? list.tools : [];
    const rc = tools.filter((t) => isObj(t) && [1, 2, 3].includes(t.tier) && isStr(t.name));
    const byId = new Map(rc.map((t) => [t.id, t]));
    const featured = FEATURED_TOOLS.map((id) => byId.get(id)).filter(Boolean);
    return {
      ok: true,
      data: {
        total: c.total, remoteControl: c.remoteControl, context: c.context, byTier: Object.assign({}, c.byTier),
        dated: isStr(list.dated) ? list.dated : null,
        names: featured.map((t) => t.name),
        allNames: rc.filter((t) => !featured.includes(t)).map((t) => t.name),
      },
    };
  }));

  ipcMain.handle('scam:matchTool', wrap('scam:matchTool', async (a) => {
    if (!isStr(a.text) || a.text.length > 60) return BAD();
    const list = db();
    const byId = new Map((Array.isArray(list.tools) ? list.tools : []).filter(isObj).map((t) => [t.id, t]));
    const m = IDENTIFY.matchTypedName(cleanLine(a.text, 60), list);
    const slim = (x) => {
      if (!isObj(x)) return null;
      const t = byId.get(x.tool) || {};
      return { id: isStr(x.tool) ? x.tool : null, name: isStr(x.name) ? x.name : '', publisher: isStr(t.company) ? t.company : Array.isArray(t.company) && isStr(t.company[0]) ? t.company[0] : '', kind: isStr(x.kind) ? x.kind : '', remoteControl: x.remoteControl === true };
    };
    const matches = (Array.isArray(m.matches) ? m.matches : []).slice(0, 6).map(slim).filter(Boolean);
    return { ok: true, data: { matched: matches.length > 0, best: matches[0] || null, matches } };
  }));

  // =========================================================================
  // Engine channels
  // =========================================================================

  ipcMain.handle('scam:createJob', wrap('scam:createJob', async (a) => {
    if (!S.isSid(a.profileKey) || !S.isIsoUtc(a.sinceUtc)) return BAD();
    const since = Date.parse(a.sinceUtc);
    if (since > nowMs() + 86400000 || since < Date.UTC(2000, 0, 1)) return BAD();
    let ticketNumber;
    if (a.ticketNumber !== undefined && a.ticketNumber !== null && a.ticketNumber !== '') {
      const t = String(a.ticketNumber);
      if (!/^\d{1,9}$/.test(t) || Number(t) < 1) return BAD();
      ticketNumber = Number(t);
    }
    if (!profiles.has(a.profileKey)) {
      if (!psAvailable()) return NO_PS();
      try { await loadProfiles(); } catch { return { ok: false, code: 'profiles-failed', error: PROFILES_MSG }; }
    }
    const p = profiles.get(a.profileKey);
    if (!p) return { ok: false, code: 'bad-input', error: NO_PROFILE_MSG };
    await refreshSecrets();
    const req = { computerName: hostname(), profileSid: a.profileKey, profileName: p.name, sinceUtc: a.sinceUtc };
    if (ticketNumber !== undefined) req.ticketNumber = ticketNumber;
    const r = await getEngine().createJob(req);
    log('scam', 'job', r && r.ok ? 'started' : 'not started', r && !r.ok && isStr(r.code) ? r.code : '');
    // This PC's model, serial and Windows go with the job, so its report always shows the PC it was for.
    if (r && r.ok && isObj(r.data) && isObj(r.data.job) && A.isJobId(r.data.job.jobId)) await writeSetup(r.data.job.jobId, { computer: await computerOf(), answers: {} });
    return pass(r);
  }));

  ipcMain.handle('scam:quickCheck', wrap('scam:quickCheck', async (a, evt) => {
    const hasJob = isStr(a.jobId) && a.jobId !== '';
    if (hasJob && !A.isJobId(a.jobId)) return BAD();
    const toolName = toolOf(a);
    if (toolName === null) return BAD();
    if (!hasJob && a.profileKey !== undefined && a.profileKey !== null && a.profileKey !== '' && !S.isSid(a.profileKey)) return BAD();
    if (!psAvailable()) return NO_PS();
    return exclusive(async () => {
      await refreshSecrets();
      let req;
      if (hasJob) {
        // The job's account and dates, but not saved into the job: a quick check
        // looks at one collector only, so saving it would drop the full scan's
        // findings and let the job be marked clean with them never decided.
        const j = await thisPcJob(a.jobId);
        if (j.error) return j.error;
        const profilePath = await profilePathFor(j.job.profileSid);
        if (!profilePath) return { ok: false, code: 'bad-input', error: NO_PROFILE_MSG };
        req = { profileSid: j.job.profileSid, profilePath, sinceUtc: S.isIsoUtc(j.job.sinceUtc) ? j.job.sinceUtc : isoNow(nowMs() - 30 * 86400000), toolName };
      } else {
        if (!profiles.size) {
          try { await loadProfiles(); } catch { return { ok: false, code: 'profiles-failed', error: PROFILES_MSG }; }
        }
        if (!profiles.size) return { ok: false, code: 'no-profiles', error: NO_PROFILES_MSG };
        const sid = S.isSid(a.profileKey) ? a.profileKey : likelySid();
        const p = sid ? profiles.get(sid) : null;
        if (!p) return { ok: false, code: 'bad-input', error: NO_PROFILE_MSG };
        req = { profileSid: sid, profilePath: p.path, sinceUtc: isoNow(nowMs() - 30 * 86400000), toolName };
      }
      const r = await getEngine().quickCheck(req);
      log('scam', 'quick check', r && r.ok ? 'done' : 'failed', r && !r.ok && isStr(r.code) ? r.code : '');
      void evt;
      return pass(r);
    });
  }));

  async function scan(kind, a, evt) {
    const jobId = jobIdOf(a);
    const toolName = toolOf(a);
    const workPc = workPcOf(a);
    if (!jobId || toolName === null || workPc === null) return BAD();
    if (!psAvailable()) return NO_PS();
    return exclusive(async () => {
      await refreshSecrets();
      const j = await thisPcJob(jobId);
      if (j.error) return j.error;
      const profilePath = await profilePathFor(j.job.profileSid);
      if (!profilePath) return { ok: false, code: 'bad-input', error: NO_PROFILE_MSG };
      const req = { jobId, profilePath, toolName, onProgress: progressTo(evt) };
      if (workPc !== undefined) req.workPc = workPc;
      const r = kind === 'again' ? await getEngine().checkAgain(req) : await getEngine().fullScan(req);
      const c = r && r.ok && r.data && r.data.results && isObj(r.data.results.counts) ? r.data.results.counts : null;
      log('scam', kind === 'again' ? 'check again' : 'full scan', r && r.ok ? 'done' : 'failed',
        c ? (Number(c['needs-decision']) || 0) + ' need a decision, ' + (Number(c['could-not-check']) || 0) + ' could not check' : (r && isStr(r.code) ? r.code : ''));
      return pass(r);
    });
  }
  ipcMain.handle('scam:fullScan', wrap('scam:fullScan', (a, evt) => scan('full', a, evt)));
  ipcMain.handle('scam:checkAgain', wrap('scam:checkAgain', (a, evt) => scan('again', a, evt)));

  ipcMain.handle('scam:results', wrap('scam:results', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    await refreshSecrets();
    const r = await getEngine().results(jobId);
    if (!r || r.ok !== true) return errOf(r);
    if (!isObj(r.data) || !forThisPc(r.data.job)) return OTHER_PC();
    const out = pass(r);
    if (out.ok) {
      const su = await readSetup(jobId);
      // The answers and the type only; the PC's facts stay in main for the report.
      out.data.setup = su ? { typeId: su.typeId || null, connectHow: su.connectHow || null, answers: su.answers || {} } : null;
    }
    return out;
  }));

  ipcMain.handle('scam:saveAnswers', wrap('scam:saveAnswers', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    if (a.typeId !== undefined && a.typeId !== null && a.typeId !== '' && !isId(a.typeId)) return BAD();
    if (a.connectHow !== undefined && a.connectHow !== null && a.connectHow !== '' && !CONNECT_HOW.includes(a.connectHow)) return BAD();
    if (a.answers !== undefined && a.answers !== null && !isObj(a.answers)) return BAD();
    await refreshSecrets();
    const j = await thisPcJob(jobId);
    if (j.error) return j.error;
    if (j.job.state === 'closed') return { ok: false, code: 'job-closed', error: 'This job is closed, so its answers cannot be changed. Start a new job if you need to.' };
    const old = (await readSetup(jobId)) || {};
    const next = { computer: old.computer, answers: answersOf(a.answers) };
    if (isId(a.typeId)) next.typeId = a.typeId;
    if (CONNECT_HOW.includes(a.connectHow)) next.connectHow = a.connectHow;
    if (!(await writeSetup(jobId, next))) return { ok: false, code: 'not-saved', error: 'The answers could not be saved on the USB stick. Check the stick is plugged in and not full, then try again.' };
    return { ok: true, data: { saved: true } };
  }));

  ipcMain.handle('scam:listJobs', wrap('scam:listJobs', async () => {
    await refreshSecrets();
    const r = await getEngine().listJobs();
    if (!r || r.ok !== true) return errOf(r);
    // Whether each job is this PC's: worked out here, the computer names stay in main.
    const names = new Map();
    try {
      const all = await getStore().readJobs();
      for (const x of all && all.ok && isObj(all.data) && Array.isArray(all.data.jobs) ? all.data.jobs : []) if (isObj(x) && x.job) names.set(x.jobId, x.job);
    } catch { /* every job is then "not this PC's" */ }
    const data = isObj(r.data) ? r.data : {};
    const jobs = (Array.isArray(data.jobs) ? data.jobs : []).map((x) => (isObj(x) ? Object.assign({}, x, { thisPc: names.has(x.jobId) && forThisPc(names.get(x.jobId)) }) : x));
    return pass({ ok: true, data: Object.assign({}, data, { jobs }) });
  }));

  // Allowed for any job on the stick, from any PC: closing is how another PC's job is put away.
  ipcMain.handle('scam:closeJob', wrap('scam:closeJob', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    return exclusive(async () => {
      await refreshSecrets();
      const r = await getEngine().closeJob(jobId);
      log('scam', 'job', r && r.ok ? 'closed' : 'not closed', r && !r.ok && isStr(r.code) ? r.code : '');
      return pass(r);
    });
  }));

  ipcMain.handle('scam:listActions', wrap('scam:listActions', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId || !A.isFindingId(a.findingId)) return BAD();
    await refreshSecrets();
    const j = await thisPcJob(jobId);
    if (j.error) return j.error;
    const r = await getEngine().listActions({ jobId, findingId: a.findingId });
    if (!r || r.ok !== true) return errOf(r);
    const x = r.data;
    const on = fixesOn();
    const fixes = (Array.isArray(x.fixes) ? x.fixes : []).map((f) => {
      const o = Object.assign({}, f, { byHand: BH.stepsFor(f && f.actionId) });
      if (!on) { o.available = false; o.why = FIXES_OFF_MSG; }
      return o;
    });
    const withheld = (Array.isArray(x.withheld) ? x.withheld : []).map((w) => Object.assign({}, w, { byHand: BH.stepsFor(w && w.actionId) }));
    const putBack = (Array.isArray(x.putBack) ? x.putBack : []).map((pb) => Object.assign({}, pb, { byHand: BH.stepsFor('put-back') }, on ? { available: true } : { available: false, why: FIXES_OFF_MSG }));
    return { ok: true, data: forScreen(Object.assign({}, x, { fixes, withheld, putBack, fixesOff: !on })) };
  }));

  // A fix or a put back can move the job (a put back on a clean job opens it
  // again), so its answer always carries the job as it now is.
  async function withJob(jobId, r) {
    if (!r || r.ok !== true || !isObj(r.data) || isObj(r.data.job)) return pass(r);
    const j = await jobOf(jobId);
    return pass(j.error ? r : { ok: true, data: Object.assign({}, r.data, { job: j.job }) });
  }

  // The request the engine gets: exactly these keys (actions-schema refuses any other, even one set to undefined).
  function actionRequest(a) {
    const jobId = jobIdOf(a);
    if (!jobId || !A.isFindingId(a.findingId) || !isStr(a.actionId)) return null;
    if (!A.ACTION_IDS.includes(a.actionId) && !A.DECISION_IDS.includes(a.actionId)) return null;
    const reason = reasonOf(a);
    if (reason === null) return null;
    const req = { jobId, findingId: a.findingId, actionId: a.actionId };
    if (reason !== undefined && reason !== '') req.reason = reason;
    return req;
  }

  ipcMain.handle('scam:prepareAction', wrap('scam:prepareAction', async (a) => {
    const req = actionRequest(a);
    if (!req || A.DECISION_IDS.includes(req.actionId)) return BAD();
    await refreshSecrets();
    const j = await thisPcJob(req.jobId);
    if (j.error) return j.error;
    // Changes nothing: it only works out the words, so it is allowed while fixes are off.
    const r = await getEngine().prepareAction(req);
    return r && r.ok ? { ok: true, data: forScreen(Object.assign({}, r.data, { byHand: BH.stepsFor(req.actionId), fixesOff: !fixesOn() })) } : errOf(r);
  }));

  ipcMain.handle('scam:runAction', wrap('scam:runAction', async (a) => {
    const req = actionRequest(a);
    if (!req) return BAD();
    if (A.DECISION_IDS.includes(req.actionId)) {
      // Leave (with a reason) and take that back: a record in the job only; nothing on the PC changes.
      if (req.actionId === 'leave' && !(isStr(req.reason) && req.reason.trim())) return { ok: false, code: 'bad-input', error: 'Say why this is being left as it is, then try again.' };
      return exclusive(async () => {
        await refreshSecrets();
        const j = await thisPcJob(req.jobId);
        if (j.error) return j.error;
        const r = await getEngine().runAction(req);
        log('scam', req.actionId === 'leave' ? 'left as it is' : 'leave taken back', r && r.ok ? 'recorded' : 'not recorded', r && !r.ok && isStr(r.code) ? r.code : '');
        return pass(r);
      });
    }
    // FIXES-OFF GUARD: before any dialog, engine call or PowerShell.
    if (!fixesOn()) return FIXES_OFF();
    if (!psAvailable()) return NO_PS();
    if (typeof d.askDestructive !== 'function') return FAILED();
    return exclusive(async () => {
      await refreshSecrets();
      const j = await thisPcJob(req.jobId);
      if (j.error) return j.error;
      const prepared = await getEngine().prepareAction(req);
      if (!prepared || prepared.ok !== true) return errOf(prepared);
      const yes = await d.askDestructive(String(prepared.data.confirm || 'Make this change?'), String(prepared.data.kindSays || ''), 'Go ahead');
      if (!yes) return CANCELLED();
      const r = await getEngine().runAction(req, { confirmed: true });
      const st = r && r.ok && r.data && r.data.outcome ? r.data.outcome.status : '';
      log('scam', 'fix', r && r.ok ? (isStr(st) ? st : 'done') : 'failed', r && !r.ok && isStr(r.code) ? r.code : '');
      return withJob(req.jobId, r);
    });
  }));

  ipcMain.handle('scam:putBack', wrap('scam:putBack', async (a) => {
    const jobId = jobIdOf(a);
    const reason = reasonOf(a);
    if (!jobId || !Number.isInteger(a.entrySeq) || a.entrySeq < 1 || a.entrySeq > 100000 || reason === null) return BAD();
    // FIXES-OFF GUARD: a put back runs act.ps1, so it is always refused while fixes are off.
    if (!fixesOn()) return FIXES_OFF();
    if (!psAvailable()) return NO_PS();
    if (typeof d.askDestructive !== 'function') return FAILED();
    const req = { jobId, entrySeq: a.entrySeq };
    if (reason !== undefined && reason !== '') req.reason = reason;
    return exclusive(async () => {
      await refreshSecrets();
      const j = await thisPcJob(jobId);
      if (j.error) return j.error;
      const yes = await d.askDestructive('Put this change back as it was before?', 'TM Toolset undoes this one fix, recorded in this job, and checks it first. Nothing else is changed.', 'Put back');
      if (!yes) return CANCELLED();
      const r = await getEngine().putBack(req, { confirmed: true });
      log('scam', 'put back', r && r.ok ? 'done' : 'failed', r && !r.ok && isStr(r.code) ? r.code : '');
      return withJob(jobId, r);
    });
  }));

  ipcMain.handle('scam:markClean', wrap('scam:markClean', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    // Held back while a check or a change runs: marking clean opens the Syncro gate.
    return exclusive(async () => {
      await refreshSecrets();
      const j = await thisPcJob(jobId);
      if (j.error) return j.error;
      if (j.job.state === 'clean') return { ok: false, code: 'already-clean', error: ALREADY_CLEAN_MSG };
      // Records a state only; nothing on the PC changes, so it is allowed while fixes are off.
      const r = await getEngine().markClean({ jobId, couldNotCheckAccepted: a.couldNotCheckAccepted === true, confirmed: a.confirmed === true });
      log('scam', 'mark clean', r && r.ok ? 'done' : 'refused', r && !r.ok && isStr(r.code) ? r.code : '');
      return pass(r);
    });
  }));

  // ---- the report ----
  function answersOf(x) {
    const a = isObj(x) ? x : {};
    const out = {};
    const pick = (k, max) => { if (isStr(a[k]) && a[k].trim()) out[k] = cleanLine(a[k], max); };
    pick('pretendedToBe', 40);
    pick('pretendedName', 60);
    pick('channel', 40);
    if (CONNECTED.includes(a.connected)) out.connected = a.connected;
    // One payment_method id, or a list with the main one first (advice-plan checks the ids against the library).
    if (Array.isArray(a.paymentMethod)) { const pm = a.paymentMethod.filter((v) => isStr(v) && isId(v)).slice(0, 8); if (pm.length) out.paymentMethod = pm; } else if (isId(a.paymentMethod)) out.paymentMethod = a.paymentMethod;
    pick('lossBand', 40);
    if (typeof a.amountPaid === 'number' && Number.isFinite(a.amountPaid) && a.amountPaid >= 0 && a.amountPaid <= 1e7) out.amountPaid = a.amountPaid;
    // An empty list is an answer ("none of them"); no list means the question was not answered.
    if (Array.isArray(a.seen)) out.seen = Array.from(new Set(a.seen.filter((v) => ANSWER_SEEN.includes(v)))).slice(0, 6);
    if (typeof a.phoneInvolved === 'boolean') out.phoneInvolved = a.phoneInvolved;
    if (typeof a.workUse === 'boolean' || a.workUse === 'employer' || a.workUse === 'own-business') out.workUse = a.workUse;
    return out;
  }
  async function technicianName() {
    try {
      const cfg = typeof d.readConfig === 'function' ? await d.readConfig() : {};
      const rep = isObj(cfg) && isObj(cfg.report) ? cfg.report : {};
      return require('./job-record-store').cleanTech(rep.technician);
    } catch { return ''; }
  }
  async function computerOf() {
    if (!computerFacts && psAvailable()) { try { await loadProfiles(); } catch { /* left empty */ } }
    if (computerFacts && (computerFacts.model || computerFacts.serial || computerFacts.windows)) return Object.assign({}, computerFacts);
    try {
      const last = d.scanner && typeof d.scanner.getLastResult === 'function' ? d.scanner.getLastResult() : null;
      // The Issue Scanner keeps what it read under data.system (collect.ps1):
      // manufacturer, model, serial, caption ("Microsoft Windows 11 Home") and
      // displayVersion ("24H2").
      const data = isObj(last) && isObj(last.data) ? last.data : {};
      const sys = isObj(data.system) ? data.system : {};
      return {
        model: cleanLine([sys.manufacturer, sys.model].filter(isStr).join(' '), 80),
        serial: cleanLine(sys.serial, 40),
        windows: cleanLine([sys.caption, sys.displayVersion].filter(isStr).join(' '), 80),
      };
    } catch { return { model: '', serial: '', windows: '' }; }
  }
  // The report's PC facts: those saved with the job when it was started on
  // that PC. Read live only for a job of this PC that has none saved; a job
  // from another PC never gets this PC's model or serial.
  async function computerForJob(jobId, job) {
    const su = await readSetup(jobId);
    if (su && isObj(su.computer) && (su.computer.model || su.computer.serial || su.computer.windows)) return su.computer;
    if (forThisPc(job)) return computerOf();
    return { model: '', serial: '', windows: '' };
  }
  // Checked before the job is read, so a bad request never reaches the engine.
  function reportInputOk(a) {
    if (!jobIdOf(a)) return false;
    if (a.typeId !== undefined && a.typeId !== null && a.typeId !== '' && !isId(a.typeId)) return false;
    if (a.customerName !== undefined && a.customerName !== null && !isStr(a.customerName)) return false;
    return true;
  }
  async function reportArgs(a, job) {
    if (!reportInputOk(a)) return null;
    const jobId = jobIdOf(a);
    const customerName = cleanLine(a.customerName, 80);
    const options = {
      computer: await computerForJob(jobId, job),
      reportDateUtc: isoNow(nowMs()),
      largePrint: a.largePrint === true,
      safePhraseCards: a.safePhraseCards !== false,
    };
    if (customerName) options.customerName = customerName;
    const tech = await technicianName();
    const out = { jobId, answers: answersOf(a.answers), afterRestart: a.afterRestart === true, options, technician: tech ? { name: tech } : {} };
    if (isId(a.typeId)) out.typeId = a.typeId;
    return out;
  }

  ipcMain.handle('scam:reportData', wrap('scam:reportData', async (a) => {
    if (!reportInputOk(a)) return BAD();
    await refreshSecrets();
    const j = await thisPcJob(a.jobId);
    if (j.error) return j.error;
    const args = await reportArgs(a, j.job);
    if (!args) return BAD();
    return pass(await getEngine().reportData(args));
  }));

  // The shop's name and logo for the PDF header: the TM mark only beside the TM name.
  async function branding() {
    let name = '';
    try { name = typeof d.brandName === 'function' ? String((await d.brandName()) || '').trim() : ''; } catch { name = ''; }
    name = cleanLine(name, 80) || REPORT_HTML.DEFAULT_BRAND;
    let logo = '';
    try {
      const cfg = typeof d.readConfig === 'function' ? await d.readConfig() : {};
      const raw = isObj(cfg) && isObj(cfg.theme) && isStr(cfg.theme.logo) ? cfg.theme.logo : '';
      const themeClean = require('./theme-clean');
      if (themeClean.isLogoData(raw)) logo = raw;
      else {
        const isTm = name === REPORT_HTML.DEFAULT_BRAND;
        let file = themeClean.isLogoFile(raw) ? raw : '';
        if (file && !isTm && /^logo-(light|dark)\.svg$/.test(file)) file = '';
        if (!file && isTm) file = 'logo-light.svg';
        if (file) logo = 'data:image/svg+xml;base64,' + (await fsp.readFile(path.join(__dirname, '..', 'renderer', path.basename(file)))).toString('base64');
      }
    } catch { logo = ''; }
    return { name, logo: REPORT_HTML.LOGO_DATA_RE.test(logo) ? logo : '' };
  }

  let pdfBusy = false;
  const NOT_SAVED_MSG = 'The report was made but could not be saved on the USB stick. Check the stick is plugged in and not full, then try again.';
  ipcMain.handle('scam:reportPdf', wrap('scam:reportPdf', async (a) => {
    if (!reportInputOk(a)) return BAD();
    if (pdfBusy) return { ok: false, code: 'busy', error: 'A PDF is already being made. Wait for it to finish, then try again.' };
    pdfBusy = true;
    try {
      await refreshSecrets();
      const j = await thisPcJob(a.jobId);
      if (j.error) return j.error;
      const args = await reportArgs(a, j.job);
      if (!args) return BAD();
      const r = await getEngine().reportData(args);
      if (!r || r.ok !== true) return errOf(r);
      const f = await getEngine().jobFolderPath(args.jobId);
      if (!f || f.ok !== true || !isStr(f.data && f.data.path)) return errOf(f);
      // The page to print (the customer's name and findings) is written in the
      // job's report folder on the stick, never the PC's temp folder.
      const dir = path.join(f.data.path, 'report');
      try { await fsp.mkdir(dir, { recursive: true }); } catch {
        log('scam', 'report pdf', 'not saved', '0 files');
        return { ok: false, code: 'pdf-not-saved', error: NOT_SAVED_MSG };
      }
      const html = REPORT_HTML.buildHtml(r.data, { branding: await branding(), safePhraseCards: args.options.safePhraseCards });
      let bytes;
      try {
        bytes = await (typeof d.printToPdf === 'function' ? d.printToPdf(html) : PDF.printHtmlToPdf(html, { BrowserWindow: d.BrowserWindow, tmpDir: dir }));
      } catch (e) {
        log('scam', 'report pdf', 'failed', '0 files');
        return { ok: false, code: 'pdf-failed', error: e && e.message === 'timeout' ? 'Making the PDF took too long. Try again.' : 'The report could not be turned into a PDF. Try again; if it keeps happening, restart TM Toolset.' };
      }
      const file = path.join(dir, REPORT_FILE);
      const tmp = file + '.tmp-' + process.pid;
      try {
        await fsp.writeFile(tmp, bytes);
        await fsp.rename(tmp, file);
      } catch {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        log('scam', 'report pdf', 'not saved', '0 files');
        return { ok: false, code: 'pdf-not-saved', error: NOT_SAVED_MSG };
      }
      log('scam', 'report pdf', 'ok', '1 file, 3 pages');
      const meta = isObj(r.data.meta) ? r.data.meta : {};
      return { ok: true, data: { saved: true, fileName: REPORT_FILE, pages: 3, draft: meta.draft === true } };
    } finally {
      pdfBusy = false;
    }
  }));

  async function openInJob(jobId, rel, missingMsg) {
    await refreshSecrets();
    const f = await getEngine().jobFolderPath(jobId);
    if (!f || f.ok !== true || !isStr(f.data && f.data.path)) return errOf(f);
    const target = rel ? path.join(f.data.path, ...rel) : f.data.path;
    try { await fsp.access(target); } catch { return { ok: false, code: 'not-found', error: missingMsg }; }
    if (!d.shell || typeof d.shell.openPath !== 'function') return FAILED();
    const err = await d.shell.openPath(target);
    if (err) return { ok: false, code: 'open-failed', error: 'Windows could not open it. Try again, or open the job folder on the USB stick by hand.' };
    return { ok: true, data: { opened: true } };
  }
  ipcMain.handle('scam:openReport', wrap('scam:openReport', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    return openInJob(jobId, ['report', REPORT_FILE], 'There is no report for this job yet. Make the report first, then open it.');
  }));
  ipcMain.handle('scam:openJobFolder', wrap('scam:openJobFolder', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    return openInJob(jobId, null, 'The job folder could not be found on the USB stick. Check the stick is plugged in, then try again.');
  }));

  // ---- the one counts-only Syncro note ----
  ipcMain.handle('scam:notePreview', wrap('scam:notePreview', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    await refreshSecrets();
    const j = await thisPcJob(jobId);
    if (j.error) return j.error;
    return pass(await getEngine().syncroNotePreview(jobId));
  }));

  ipcMain.handle('scam:sendNote', wrap('scam:sendNote', async (a) => {
    const jobId = jobIdOf(a);
    if (!jobId) return BAD();
    await refreshSecrets();
    const j = await thisPcJob(jobId);
    if (j.error) return j.error;
    if (!j.job.ticketNumber) return { ok: false, code: 'no-ticket', error: NO_TICKET_MSG };
    // Gated inside by syncro-gate.mayPostForJob: only once the job is clean, once, counts only.
    // Not syncro:postNote, which is shut while a scam job is open on this PC.
    const number = j.job.ticketNumber;
    const post = async (note) => {
      if (!cache.subdomain || !cache.token || !d.syncro) return { ok: false };
      const t = await d.syncro.lookupTicket({ subdomain: cache.subdomain, token: cache.token, number });
      if (!t || t.ok !== true || !t.ticket) return { ok: false };
      return d.syncro.postComment({ subdomain: cache.subdomain, token: cache.token, ticketId: t.ticket.id, subject: note.subject, body: note.body, hidden: true });
    };
    if (!cache.subdomain || !cache.token) return { ok: false, code: 'no-syncro', error: NO_SYNCRO_MSG };
    const r = await getEngine().sendSyncroNote({ jobId, post });
    log('scam', 'syncro note', r && r.ok ? 'sent' : 'not sent', '');
    return pass(r);
  }));

  // =========================================================================
  // The library (read-only; no PC data)
  // =========================================================================

  const fill = (v) => LIBRARY.fillDeep(v, library.getContacts());
  const libSafe = (fn) => async (a) => {
    try { return await fn(a); } catch { return { ok: false, code: 'library', error: LIB_MSG }; }
  };
  const typeBrief = (id) => { const t = library.getType(id); return t ? { id: t.id, title: library.fill(t.title), summary: library.fill(t.summary), group: t.group } : null; };

  ipcMain.handle('scamLib:meta', wrap('scamLib:meta', libSafe(async () => {
    const m = library.getMeta();
    const groups = (library.getGroups() || []).map((g) => ({
      id: g.id, title: library.fill(g.title), ask: library.fill(g.ask),
      types: (Array.isArray(g.types) ? g.types : []).map(typeBrief).filter(Boolean).map((t) => ({ id: t.id, title: t.title, summary: t.summary })),
    }));
    return { ok: true, data: { typeCount: m.typeCount, adviceCount: m.adviceCount, dated: Object.assign({}, m.dated), groups } };
  })));

  ipcMain.handle('scamLib:type', wrap('scamLib:type', libSafe(async (a) => {
    if (!isId(a.typeId)) return BAD();
    const t = library.getType(a.typeId);
    if (!t) return { ok: false, code: 'not-found', error: 'That scam type is not in the library. Pick it from the list again.' };
    const tricks = (Array.isArray(t.tricks) ? t.tricks : []).map((id) => library.getTrick(id)).filter(isObj).map((x) => ({ id: x.id, title: x.title, explain: x.explain }));
    const keep = ['id', 'group', 'title', 'summary', 'customer_story', 'how_it_works', 'signs', 'if_happening_now', 'afterwards', 'next_time', 'pc_traces', 'tip'];
    const out = {};
    for (const k of keep) if (t[k] !== undefined) out[k] = t[k];
    out.tricks = tricks;
    return { ok: true, data: fill(out) };
  })));

  ipcMain.handle('scamLib:advice', wrap('scamLib:advice', libSafe(async (a) => {
    if (!isId(a.typeId)) return BAD();
    const list = library.getAdviceForType(a.typeId).filter(isObj).map((x) => ({ id: x.id, topic: x.topic, title: x.title, tip: x.tip, audience: Array.isArray(x.audience) ? x.audience.slice() : [] }));
    return { ok: true, data: fill(list) };
  })));

  ipcMain.handle('scamLib:search', wrap('scamLib:search', libSafe(async (a) => {
    if (!isStr(a.text) || a.text.length > 80) return BAD();
    const ids = library.searchTypes(cleanLine(a.text, 80), 12);
    return { ok: true, data: ids.map(typeBrief).filter(Boolean).map((t) => ({ id: t.id, title: t.title, group: t.group })) };
  })));

  ipcMain.handle('scamLib:caseTags', wrap('scamLib:caseTags', libSafe(async () => {
    const t = library.getCaseTags();
    return { ok: true, data: fill(JSON.parse(JSON.stringify({ case_tags: t.case_tags, optional_case_tags: t.optional_case_tags || null, not_on_list: t.not_on_list || null }))) };
  })));

  // The approved sample has no shop numbers under the wallet card, so the footer stays off (safe-phrase.js default).
  const cards = () => SAFE_PHRASE.buildSafePhrase({ include: true, library });
  ipcMain.handle('scamLib:safePhrase', wrap('scamLib:safePhrase', libSafe(async () => {
    const sp = cards();
    return { ok: true, data: { intro: sp.intro, walletCard: sp.walletCard, homeCard: sp.homeCard, rules: sp.rules } };
  })));

  const topTen = () => (library.getTopTen() || []).filter(isObj).map((x) => ({ rank: x.rank, habit: library.fill(x.habit) }));
  ipcMain.handle('scamLib:topTen', wrap('scamLib:topTen', libSafe(async () => ({ ok: true, data: topTen() }))));

  ipcMain.handle('scamLib:contacts', wrap('scamLib:contacts', libSafe(async () => {
    // Never an email address: the shop's or anyone's.
    const list = (library.getContacts() || []).filter((c) => isObj(c) && CONTACT_KINDS.includes(c.kind)).map((c) => ({ id: c.id, label: c.label, value: c.value, kind: c.kind }));
    return { ok: true, data: list };
  })));

  async function saveHandout(html, fileName, title) {
    if (pdfBusy) return { ok: false, code: 'busy', error: 'A PDF is already being made. Wait for it to finish, then try again.' };
    if (!d.dialog || typeof d.dialog.showSaveDialog !== 'function') return FAILED();
    pdfBusy = true;
    try {
      let bytes;
      try {
        bytes = await (typeof d.printToPdf === 'function' ? d.printToPdf(html) : PDF.printHtmlToPdf(html, { BrowserWindow: d.BrowserWindow }));
      } catch {
        return { ok: false, code: 'pdf-failed', error: 'The handout could not be turned into a PDF. Try again; if it keeps happening, restart TM Toolset.' };
      }
      let dir = '';
      try { dir = typeof d.exportDefaultPath === 'function' ? path.dirname(d.exportDefaultPath('x', 'pdf')) : ''; } catch { dir = ''; }
      const opts = { title, defaultPath: dir && dir !== '.' ? path.join(dir, fileName) : fileName, filters: [{ name: 'PDF', extensions: ['pdf'] }] };
      const parent = typeof d.getWindow === 'function' ? d.getWindow() : null;
      const picked = parent ? await d.dialog.showSaveDialog(parent, opts) : await d.dialog.showSaveDialog(opts);
      if (!picked || picked.canceled || !picked.filePath) return CANCELLED('Cancelled. Nothing was saved.');
      try { await fsp.writeFile(picked.filePath, bytes); } catch {
        return { ok: false, code: 'pdf-not-saved', error: 'The PDF could not be saved there. Check the folder can be written to, then try again.' };
      }
      log('scam', 'handout pdf', 'saved', '1 file');
      return { ok: true, data: { saved: true } };
    } finally {
      pdfBusy = false;
    }
  }
  ipcMain.handle('scamLib:printCards', wrap('scamLib:printCards', libSafe(async () => saveHandout(REPORT_HTML.buildCardsHtml(cards(), { branding: await branding() }), 'Safe phrase cards.pdf', 'Save the safe phrase cards as a PDF'))));
  ipcMain.handle('scamLib:printTopTen', wrap('scamLib:printTopTen', libSafe(async () => saveHandout(REPORT_HTML.buildTopTenHtml(topTen(), { branding: await branding() }), 'Ten habits that stop scams.pdf', 'Save the ten habits handout as a PDF'))));

  // =========================================================================
  // Case records: month, type, answers and loss band; no name, no ticket. On the stick only.
  // =========================================================================

  function tagsOf(t) {
    if (t === undefined || t === null) return {};
    if (!isObj(t)) return null;
    const keys = Object.keys(t);
    if (keys.length > 16) return null;
    const out = {};
    for (const k of keys) {
      if (!isId(k.replace(/_/g, '-'))) return null;
      const v = t[k];
      if (isStr(v)) { if (v.length > 64) return null; out[k] = v; } else if (Array.isArray(v)) {
        if (v.length > 12 || !v.every((x) => isStr(x) && x.length <= 64)) return null;
        out[k] = v.slice();
      } else return null;
    }
    return out;
  }
  ipcMain.handle('scamCases:add', wrap('scamCases:add', async (a) => {
    if (!isId(a.typeId)) return BAD();
    const tags = tagsOf(a.tags);
    if (tags === null) return BAD();
    if (a.lossBand !== undefined && a.lossBand !== null && a.lossBand !== '' && !isId(a.lossBand)) return BAD();
    const input = { month: CASES.monthOf(nowMs()), typeId: a.typeId, tags };
    if (isId(a.lossBand)) input.lossBand = a.lossBand;
    const r = await getCases().addCase(input);
    if (!r || r.ok !== true) return { ok: false, code: isStr(r && r.code) ? r.code : 'failed', error: isStr(r && r.error) ? r.error : 'The case was not saved. Try again.' };
    return { ok: true, data: { added: true } };
  }));
  ipcMain.handle('scamCases:addSuggestion', wrap('scamCases:addSuggestion', async (a) => {
    if (!isStr(a.text) || !a.text.trim() || a.text.length > 400) return BAD();
    const r = await getCases().addSuggestion(a.text);
    if (!r || r.ok !== true) return { ok: false, code: isStr(r && r.code) ? r.code : 'failed', error: isStr(r && r.error) ? r.error : 'The note was not saved. Try again.' };
    return { ok: true, data: { added: true, duplicate: r.duplicate === true } };
  }));
  ipcMain.handle('scamCases:stats', wrap('scamCases:stats', async () => {
    const r = await getCases().stats();
    if (!r || r.ok !== true) return { ok: false, code: isStr(r && r.code) ? r.code : 'failed', error: isStr(r && r.error) ? r.error : 'The counts cannot be shown. Try again.' };
    return { ok: true, data: { total: r.total, firstMonth: r.firstMonth || null, lastMonth: r.lastMonth || null, types: r.types || {}, groups: r.groups || {}, missing: r.missing === true, corrupt: r.corrupt === true } };
  }));

  // =========================================================================
  // For main: the Syncro gate, the store for "Data on this stick", start-up tidy
  // =========================================================================

  /**
   * Every other tab's Syncro write asks this first. null: go ahead. Otherwise
   * the refusal to return as it is ({ ok: false, code: 'scam-open', error,
   * message, why? }). Fails closed: anything unexpected refuses.
   */
  const refusal = (why) => Object.assign({ ok: false, code: 'scam-open', refused: true, error: SCAM_OPEN_MSG, message: SCAM_OPEN_MSG }, isStr(why) && why ? { why } : {});
  // In WinPE the computer name is never the customer PC's own (MINWINPC,
  // MININT-...), so matching by name would let every tab post while the
  // customer's job is open. There, any open job on the stick, or any job that
  // cannot be read, keeps Syncro posting shut.
  async function winpeGate() {
    const all = await getStore().readJobs();
    if (!all || all.ok !== true || !isObj(all.data) || !Array.isArray(all.data.jobs)) return refusal(null);
    for (const x of all.data.jobs) {
      if (!isObj(x) || !x.job) return refusal(null);
      if (x.job.state !== 'clean' && x.job.state !== 'closed') return refusal(null);
    }
    return null;
  }
  // { quiet: true }: the same answer without the "refused" line in the log, for a
  // caller that only asks (the customer report) and is not about to post.
  async function gateForPc(o) {
    const note = (why) => { if (!(isObj(o) && o.quiet === true)) log('scam', 'syncro gate', 'refused', why); };
    try {
      await refreshSecrets();
      if (d.isWinPE === true) {
        const g = await winpeGate();
        if (g) { note('winpe'); return g; }
      }
      const r = await getEngine().syncroGateForPc({ computerName: hostname() });
      if (r && r.ok === true && isObj(r.data) && r.data.allowed === true) return null;
      note('');
      return refusal(r && r.ok && isObj(r.data) ? r.data.why : null);
    } catch {
      return refusal(null);
    }
  }

  // "Data on this stick" reads the jobs and removes closed ones through the store.
  const storeHook = Object.freeze({
    readJobs: () => getStore().readJobs(),
    removeJob: (jobId, o) => getStore().removeJob(jobId, o),
  });

  async function pruneOnStart() {
    try {
      const r = await getStore().pruneJobs();
      if (r && r.ok && isObj(r.data) && (r.data.removed || r.data.failed)) log('scam', 'prune jobs', 'done', (r.data.removed || 0) + ' removed, ' + (r.data.failed || 0) + ' failed');
    } catch { /* never block */ }
    try {
      const c = await getCases().prune(nowMs());
      if (c && (c.removed || c.suggestionsRemoved)) log('scam', 'prune cases', 'done', (c.removed || 0) + ' cases, ' + (c.suggestionsRemoved || 0) + ' notes');
    } catch { /* never block */ }
    try { await PDF.sweepTmpPages(); } catch { /* never block: pages from before 0.94.0 */ }
    // A page left in a job's report folder by a crash or a pulled stick.
    try {
      const all = await getStore().readJobs();
      for (const x of all && all.ok && isObj(all.data) && Array.isArray(all.data.jobs) ? all.data.jobs : []) {
        if (!isObj(x) || !A.isJobId(x.jobId)) continue;
        const dir = await jobDir(x.jobId);
        if (dir) { try { await PDF.sweepTmpPages(path.join(dir, 'report')); } catch { /* never block */ } }
      }
    } catch { /* never block */ }
  }

  return { gateForPc, store: storeHook, pruneOnStart, isBusy: () => busy || pdfBusy };
}

module.exports = { register, FIXES_OFF_MSG, NO_PS_MSG, SCAM_OPEN_MSG, REPORT_FILE };
