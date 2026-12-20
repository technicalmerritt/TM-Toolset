'use strict';

// Scam recovery: the job folder on the USB stick.
//
// One scam job is one folder, <data folder>\scam\<jobId>\, laid out exactly as
// actions-schema.js JOB_FOLDER says:
//
//   job.json                 the job (A.validateJob)
//   scan-001.json ...        each scan, main-only fields stripped (A.storableScan)
//   journal.jsonl            every fix, put-back and decision (A.validateJournal)
//   evidence\manifest.json   one entry per evidence file (A.validateManifest, CR-12)
//   evidence\files\NNNN-<safe name>.evidence
//   report\                  the customer handout, when one is made
//
// LOCAL EXTENSION (not in the contract, which is not changed): seal.json.
//   It holds the SHA-256 of every file this module writes (job.json, the
//   journal, the manifest and each scan). Every write is three steps: the seal
//   first allows the old AND the new content, then the file is replaced, then
//   the seal is narrowed to the new content. So a crash at any point leaves a
//   folder that still checks out, while a file changed by hand (Notepad, a
//   damaged stick, a copy from another job) does not, and is reported. It
//   catches hand edits and damage. It is NOT protection against someone who
//   sets out to forge a job: they could work the hashes out again.
//
// HOW THINGS ARE WRITTEN
//   Every file is written to a temporary file beside it, flushed, closed and
//   renamed into place, so a reader sees the old file or the new one, never
//   half of one. The journal is append-only: each append writes the whole old
//   journal plus one new line to a temporary file and renames it over the old
//   one; nothing already in it is ever changed. A torn or edited journal is
//   reported and never repaired by this module.
//
// RULES
//   - Pure Node. fs is injected (createStore({ fs })) so tests can make the
//     stick fail half-way; crypto is Node's own.
//   - Nothing is logged. Customer PC facts stay in this folder on the stick.
//   - Errors are fixed, plain UK English sentences. They never carry an fs
//     error message (which would hold a path, and a path holds an account
//     name), only a code from ERRORS and, at most, an error code like ENOSPC.
//   - Names from the PC are never used as file names: the job folder is the
//     job id, scans are numbered, evidence files go through A.evidenceFileName.
//   - Every job-changing call for one job runs one at a time (a lock per job
//     folder, shared by every store in this process).
//
// Every call returns { ok: true, data } or { ok: false, code, error }, like
// the app's IPC handlers. code is a key of ERRORS.
//
// NOTHING HERE HAS RUN ON WINDOWS. It was tested on Linux with temporary
// folders; links there are symbolic links, not NTFS junctions.

const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const S = require('./schema.js');
const A = require('./actions-schema.js');

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min) => typeof v === 'number' && Number.isInteger(v) && v >= (min === undefined ? 0 : min);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const asciiJson = (o) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

const STORE_VERSION = 1;
const SEAL_FILE = 'seal.json';
const SCAN_VERSION = 1;
// Fix-and-join: a scan file may also carry what the judge needs besides the
// checks (judgeInput), so a later judgement of the STORED scan says exactly
// what the first one said. These are the only fields it may hold; each is a
// fact the scan produced or the technician's own answer, never a secret
// (syncroMatched is true/false/null per registry view, no account name).
const JUDGE_INPUT_KEYS = Object.freeze(['scanUtc', 'host', 'syncroMatched', 'typedName', 'expectedChecks', 'workPc', 'jobStartUtc', 'timeZoneId']);
function judgeInputFault(j) {
  if (!isPlainObject(j)) return true;
  if (Object.keys(j).some((k) => !JUDGE_INPUT_KEYS.includes(k))) return true;
  if (own(j, 'scanUtc') && j.scanUtc !== null && !S.isIsoUtc(j.scanUtc)) return true;
  if (own(j, 'host') && j.host !== null && !isPlainObject(j.host)) return true;
  if (own(j, 'syncroMatched') && j.syncroMatched !== null && !(isPlainObject(j.syncroMatched) && Object.values(j.syncroMatched).every((v) => v === null || typeof v === 'boolean'))) return true;
  if (own(j, 'typedName') && j.typedName !== null && typeof j.typedName !== 'string') return true;
  if (own(j, 'expectedChecks') && !(Array.isArray(j.expectedChecks) && j.expectedChecks.every((x) => typeof x === 'string' && own(S.CHECKS, x)))) return true;
  if (own(j, 'workPc') && j.workPc !== null && typeof j.workPc !== 'boolean') return true;
  if (own(j, 'jobStartUtc') && j.jobStartUtc !== null && !S.isIsoUtc(j.jobStartUtc)) return true;
  if (own(j, 'timeZoneId') && j.timeZoneId !== null && !(typeof j.timeZoneId === 'string' && j.timeZoneId.length <= 128)) return true;
  return false;
}
const MANIFEST_REL = 'evidence/manifest.json';      // seal key; on disk evidence\manifest.json
const FILES_DIR_REL = 'evidence/files';
const COPY_CHUNK = 1024 * 1024;
const FORBIDDEN_MIN_CHARS = 4;
const TEMP_RE = /\.[0-9a-f]{8}\.tmp$/;

// ---------------------------------------------------------------------------
// Errors: one fixed sentence each. Never a path, never an account name.
// ---------------------------------------------------------------------------
const ERRORS = Object.freeze({
  'bad-input': 'TM Toolset asked for something it should not have. Nothing was changed. Close the tab, open it again and retry.',
  'no-job-folder': 'There is no folder for scam jobs on this USB stick. Run TM Toolset from the stick, then try again.',
  'job-not-found': 'There is no scam job with that number on this USB stick.',
  'job-damaged': 'This job\'s record on the USB stick has been changed outside TM Toolset, or is damaged, so it cannot be used. Nothing on the PC was changed. Start a new job for this PC; the damaged one can be removed from the list of jobs on this stick.',
  'journal-torn': 'The record of fixes for this job stops part-way through an entry, so the result of the last change is not known. It has not been repaired. Scan the PC again and check that change by hand. To carry on fixing, start a new job.',
  'journal-changed': 'The record of fixes for this job has been changed outside TM Toolset, so it cannot be trusted. It has not been repaired. Start a new job for this PC.',
  'journal-damaged': 'The record of fixes for this job does not add up, so it cannot be trusted. It has not been repaired. Start a new job for this PC.',
  'journal-full': 'This job\'s record of fixes is full. Close this job and start a new one for this PC.',
  'journal-out-of-step': 'Another change to this job was recorded first, so this one was not. Look at the job again, then retry.',
  'manifest-damaged': 'The list of evidence for this job has been changed outside TM Toolset, or is damaged. Nothing was copied. Start a new job for this PC.',
  'scan-limit': 'This job already holds the most scans one job may hold. Close it and start a new job for this PC.',
  'scan-too-big': 'This scan is too big to keep on the USB stick, so it was not saved.',
  'scan-damaged': 'That scan on the USB stick has been changed outside TM Toolset, or is damaged, so it cannot be used. Scan the PC again.',
  'no-scan': 'This job has no scan yet. Run the checks first.',
  'forbidden-content': 'This held something that must never be written to the USB stick, such as the Syncro key, so it was not saved. Nothing was written. Tell the developer.',
  'job-closed': 'This job is closed, so nothing more can be added to it. Start a new job for this PC.',
  'job-not-open': 'Fixes and evidence can only be added while the job is open.',
  'job-not-closed': 'Only a closed job can be removed. Close the job first.',
  'job-already-open': 'There is already an open scam job for this PC. Carry on with that one, or close it first.',
  'cannot-move': 'The job cannot go from its present state to that one.',
  'not-clean-yet': 'The job cannot be marked clean yet.',
  'note-already-sent': 'The Syncro note for this job has already been sent. Close this job and start a new one for this PC.',
  'not-evidence': 'Only a remote-control program\'s own logs and the hosts file are copied to the USB stick as evidence.',
  'evidence-full': 'This job already holds the most evidence files one job may hold, so nothing more can be listed. Close it and start a new job for this PC.',
  'evidence-not-recorded': 'The evidence list could not be updated on the USB stick, so the copy was not kept. Nothing on the PC was changed. Check the stick, then try again.',
  'stick-full': 'The USB stick is full, so nothing was saved. Free some space on the stick, then try again.',
  'write-protected': 'The USB stick is write-protected, so nothing was saved. Switch off its write-protect, then try again.',
  'access-denied': 'Windows refused access to the job folder on the USB stick. Check the stick is still plugged in, then try again.',
  'stick-gone': 'The job folder on the USB stick could not be reached. Check the stick is still plugged in, then try again.',
  'stick-error': 'The USB stick gave an error, so nothing was saved. Check the stick, then try again.',
});

class JobError extends Error {
  constructor(code, extra) {
    super(own(ERRORS, code) ? ERRORS[code] : ERRORS['stick-error']);
    this.name = 'JobError';
    this.code = own(ERRORS, code) ? code : 'stick-error';
    this.extra = extra || null;
  }
}

/** The ERRORS code for an fs failure. Only the code is looked at, never the message. */
function codeForFsError(e, whenMissing) {
  const c = e && typeof e.code === 'string' ? e.code : '';
  if (c === 'ENOSPC' || c === 'EDQUOT') return 'stick-full';
  if (c === 'EROFS') return 'write-protected';
  if (c === 'EACCES' || c === 'EPERM') return 'access-denied';
  if (c === 'ENOENT') return whenMissing || 'stick-gone';
  if (c === 'ENODEV' || c === 'ENXIO' || c === 'EIO' || c === 'ENOTDIR') return 'stick-gone';
  return 'stick-error';
}

function fail(code, extra) {
  const out = { ok: false, code, error: ERRORS[code] || ERRORS['stick-error'] };
  if (extra) out.data = extra;
  return out;
}
const done = (data) => ({ ok: true, data });
function asResult(e, whenMissing) {
  if (e instanceof JobError) return fail(e.code, e.extra);
  return fail(codeForFsError(e, whenMissing));
}

// ---------------------------------------------------------------------------
// One-at-a-time per job folder (shared by every store in this process)
// ---------------------------------------------------------------------------
const LOCKS = new Map();
function withLock(key, fn) {
  const prev = LOCKS.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => {}, () => {});
  LOCKS.set(key, tail);
  tail.then(() => { if (LOCKS.get(key) === tail) LOCKS.delete(key); });
  return run;
}

// ---------------------------------------------------------------------------
// Fields that must never reach the stick
// ---------------------------------------------------------------------------
const MAIN_ONLY_NAMES = new Set([].concat(...Object.values(S.MAIN_ONLY_FIELDS)));
function hasMainOnlyName(v, depth) {
  if (v === null || typeof v !== 'object' || depth > 40) return false;
  if (Array.isArray(v)) return v.some((x) => hasMainOnlyName(x, depth + 1));
  return Object.keys(v).some((k) => MAIN_ONLY_NAMES.has(k) || hasMainOnlyName(v[k], depth + 1));
}

/**
 * Does this text hold any of the strings that must never be written (the
 * Syncro subdomain, the API token ...)? Case is ignored, and each string is
 * also looked for as JSON would write it.
 */
function holdsForbidden(text, forbidden) {
  if (!forbidden.length) return false;
  const low = String(text).toLowerCase();
  return forbidden.some((s) => low.includes(s) || low.includes(JSON.stringify(s).slice(1, -1)));
}

// Fix-and-join change (review ADV2-06). Text that came from the customer's PC
// (a scan, the evidence list) may happen to hold the shop's subdomain: a
// file name, a hosts line, a folder name. Refusing the whole scan would make
// that PC impossible to check, so such a value is replaced by this fixed
// placeholder before anything is written. Only a value made of letters,
// digits, dot, dash and underscore can be replaced inside JSON text safely;
// anything else is still refused. Real secrets (the API token: opts.secrets)
// are always refused, never replaced.
const REDACTED = '(removed)';
const REDACTABLE = /^[a-z0-9._-]+$/;
function redactForbidden(text, forbidden) {
  let out = String(text);
  for (const v of forbidden) {
    if (!REDACTABLE.test(v)) continue;
    const re = new RegExp(v.replace(/[.\-]/g, (c) => '\\' + c), 'gi');
    out = out.replace(re, REDACTED);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {string} opts.dataRoot        the app's data folder ON THE STICK (main checks it is on the stick; otherwise 'no-job-folder')
 * @param {object} [opts.fs]            require('node:fs') or a stand-in (tests make writes fail)
 * @param {Function} [opts.now]         () => ISO UTC
 * @param {Function} [opts.randomHex]   (bytes) => hex
 * @param {Function} [opts.forbidden]   () => string[]: values that must never be written (main passes the Syncro subdomain). In text from the
 *                                      PC (scans, the evidence list) a value made of letters, digits, '.', '-' and '_' is replaced by
 *                                      "(removed)"; anywhere else, or when it cannot be replaced safely, the write is refused. Never logged, never returned.
 * @param {Function} [opts.secrets]     () => string[]: values that are refused outright wherever they appear (main passes the Syncro API token).
 * @param {Function} [opts.fsPathOf]    Windows path from the PC -> path to open. Identity on Windows; tests map C:\... into a temporary folder.
 */
function createStore(opts) {
  const o = isPlainObject(opts) ? opts : {};
  if (typeof o.dataRoot !== 'string' || !o.dataRoot) throw new Error('createStore needs the data folder on the stick');
  const fsx = o.fs || nodeFs;
  const fsp = fsx.promises;
  const scamRoot = path.resolve(o.dataRoot, A.JOB_FOLDER.root);
  const nowUtc = () => {
    const t = typeof o.now === 'function' ? o.now() : new Date().toISOString();
    if (!S.isIsoUtc(t)) throw new JobError('bad-input');
    return t;
  };
  const randomHex = (bytes) => {
    const h = typeof o.randomHex === 'function' ? String(o.randomHex(bytes)) : crypto.randomBytes(bytes).toString('hex');
    if (!new RegExp('^[0-9a-f]{' + (bytes * 2) + '}$').test(h)) throw new JobError('bad-input');
    return h;
  };
  const forbidden = () => {
    let list = [];
    try { list = typeof o.forbidden === 'function' ? o.forbidden() : []; } catch (_) { list = []; }
    return (Array.isArray(list) ? list : []).filter((s) => typeof s === 'string' && s.trim().length >= FORBIDDEN_MIN_CHARS).map((s) => s.trim().toLowerCase());
  };
  const secretsOnly = () => {
    let list = [];
    try { list = typeof o.secrets === 'function' ? o.secrets() : []; } catch (_) { list = []; }
    return (Array.isArray(list) ? list : []).filter((s) => typeof s === 'string' && s.trim().length >= FORBIDDEN_MIN_CHARS).map((s) => s.trim().toLowerCase());
  };
  // Refused wherever it appears: the secrets, and the forbidden values outside PC text.
  const refused = () => forbidden().concat(secretsOnly());
  // PC text: forbidden values replaced, then anything still there (a secret, or a value that could not be replaced) refused.
  const cleanPcText = (text) => redactForbidden(text, forbidden());
  const fsPathOf = typeof o.fsPathOf === 'function' ? o.fsPathOf : (p) => p;
  const jobDir = (jobId) => path.join(scamRoot, jobId);
  const onDisk = (dir, rel) => path.join(dir, ...rel.split('/'));
  const lockKey = (jobId) => 'job:' + jobDir(jobId);

  // ---- low-level file handling ------------------------------------------------

  async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // Windows can refuse a rename for a moment while security software has the file open.
  async function renameIntoPlace(from, to) {
    for (let i = 0; ; i++) {
      try { await fsp.rename(from, to); return; } catch (e) {
        if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e && e.code)) throw e;
        await sleep(40 * (i + 1));
      }
    }
  }

  /** Write a whole file: temporary file, flush, close, rename into place. Never leaves half a file under the real name. */
  async function writeAtomic(file, data) {
    const tmp = file + '.' + randomHex(4) + '.tmp';
    let fh = null;
    try {
      fh = await fsp.open(tmp, 'wx');
      await fh.writeFile(data);
      await fh.sync();
      await fh.close();
      fh = null;
      await renameIntoPlace(tmp, file);
    } catch (e) {
      if (fh) { try { await fh.close(); } catch (_) { /* already failing */ } }
      try { await fsp.unlink(tmp); } catch (_) { /* nothing to remove */ }
      throw e;
    }
    await removeStaleTemps(file);
  }

  // Temporary files left by a crash beside this file are ours and only ever half-written copies.
  async function removeStaleTemps(file) {
    const dir = path.dirname(file);
    const base = path.basename(file);
    let names = [];
    try { names = await fsp.readdir(dir); } catch (_) { return; }
    for (const n of names) {
      if (n.startsWith(base + '.') && TEMP_RE.test(n) && n.length === base.length + 13) {
        try { await fsp.unlink(path.join(dir, n)); } catch (_) { /* leave it */ }
      }
    }
  }

  async function readOrNull(file) {
    try { return await fsp.readFile(file); } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
  }

  // ---- the seal (local extension) ----------------------------------------------

  async function readSeal(dir, jobId) {
    const raw = await readOrNull(path.join(dir, SEAL_FILE));
    if (raw === null) throw new JobError('job-damaged');
    let seal;
    try { seal = JSON.parse(raw.toString('utf8')); } catch (_) { throw new JobError('job-damaged'); }
    const sound = isPlainObject(seal) && Object.keys(seal).sort().join() === 'files,jobId,v' && seal.v === STORE_VERSION && seal.jobId === jobId && isPlainObject(seal.files)
      && Object.keys(seal.files).every((k) => /^[a-z0-9./-]{1,64}$/.test(k) && Array.isArray(seal.files[k]) && seal.files[k].length >= 1 && seal.files[k].length <= 2
        && seal.files[k].every((h) => h === null || (typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))));
    if (!sound) throw new JobError('job-damaged');
    return seal;
  }

  /** Does this content (a Buffer, or null for "not there") match what the seal allows for rel? */
  function sealAllows(seal, rel, buf) {
    const h = buf === null ? null : sha256(buf);
    if (!own(seal.files, rel)) return h === null;
    return seal.files[rel].includes(h);
  }

  async function writeSeal(dir, seal) {
    await writeAtomic(path.join(dir, SEAL_FILE), JSON.stringify(seal));
  }

  /**
   * Replace rel with data, keeping the seal true at every moment:
   * 1. the seal allows the content on disk now AND the new content;
   * 2. the file is replaced;
   * 3. the seal allows only the new content.
   */
  async function sealedWrite(dir, jobId, rel, data, damagedCode) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const seal = await readSeal(dir, jobId);
    const current = await readOrNull(onDisk(dir, rel));
    if (!sealAllows(seal, rel, current)) throw new JobError(damagedCode || 'job-damaged');
    const now = current === null ? null : sha256(current);
    const next = sha256(buf);
    seal.files[rel] = now === next ? [next] : [now, next];
    await writeSeal(dir, seal);
    await writeAtomic(onDisk(dir, rel), buf);
    seal.files[rel] = [next];
    try { await writeSeal(dir, seal); } catch (_) { /* step 1 still allows the new content */ }
  }

  // ---- reading a job ------------------------------------------------------------

  async function folderExists(dir) {
    let st;
    try { st = await fsp.lstat(dir); } catch (e) {
      if (e && e.code === 'ENOENT') return false;
      throw e;
    }
    // A link in place of a job folder is never followed.
    if (st.isSymbolicLink() || !st.isDirectory()) throw new JobError('job-damaged');
    return true;
  }

  /** job.json, checked against the contract, the folder name and the seal. Throws JobError. */
  async function readJobFile(jobId) {
    if (!A.isJobId(jobId)) throw new JobError('bad-input');
    const dir = jobDir(jobId);
    if (!(await folderExists(dir))) throw new JobError('job-not-found');
    const seal = await readSeal(dir, jobId);
    const raw = await readOrNull(path.join(dir, A.JOB_FOLDER.jobFile));
    if (raw === null || !sealAllows(seal, 'job.json', raw)) throw new JobError('job-damaged');
    let job;
    try { job = JSON.parse(raw.toString('utf8')); } catch (_) { throw new JobError('job-damaged'); }
    if (A.validateJob(job).length || job.jobId !== jobId) throw new JobError('job-damaged');
    return { dir, seal, job };
  }

  /** Split the journal text into entries. Reports a torn last entry and a bad line; repairs nothing. */
  function parseJournal(text) {
    if (text === '') return { entries: [], torn: false, badLine: 0 };
    const endsWithNewline = text.endsWith('\n');
    const lines = text.split('\n');
    if (endsWithNewline) lines.pop();
    const entries = [];
    for (let i = 0; i < lines.length; i++) {
      const last = i === lines.length - 1;
      const line = lines[i].replace(/\r$/, '');
      // We always end an entry with a line feed: a last line without one was never finished.
      if (last && !endsWithNewline) return { entries, torn: true, badLine: 0 };
      if (line === '') return { entries, torn: false, badLine: i + 1 };
      try { entries.push(JSON.parse(line)); } catch (_) { return { entries, torn: false, badLine: i + 1 }; }
    }
    return { entries, torn: false, badLine: 0 };
  }

  /** The journal, checked. Throws JobError journal-torn | journal-changed | journal-damaged with { soundEntries }. */
  async function readJournalChecked(dir, seal, job) {
    const raw = await readOrNull(path.join(dir, A.JOB_FOLDER.journalFile));
    const text = raw === null ? '' : raw.toString('utf8');
    const parsed = parseJournal(text);
    const extra = { soundEntries: parsed.entries.length, journalSeq: job.journalSeq };
    if (parsed.torn) throw new JobError('journal-torn', extra);
    if (parsed.badLine) throw new JobError('journal-damaged', extra);
    if (!sealAllows(seal, 'journal.jsonl', raw)) throw new JobError('journal-changed', extra);
    if (A.validateJournal(parsed.entries).length) throw new JobError('journal-damaged', extra);
    if (parsed.entries.length && parsed.entries[0].jobId !== job.jobId) throw new JobError('journal-damaged', extra);
    // Fewer entries than the job last recorded: some were lost.
    if (parsed.entries.length < job.journalSeq) throw new JobError('journal-damaged', extra);
    return { raw, text, entries: parsed.entries };
  }

  async function readManifestChecked(dir, seal, jobId) {
    const raw = await readOrNull(onDisk(dir, MANIFEST_REL));
    if (!sealAllows(seal, MANIFEST_REL, raw)) throw new JobError('manifest-damaged');
    if (raw === null) return { v: A.MANIFEST_VERSION, jobId, entries: [] };
    let m;
    try { m = JSON.parse(raw.toString('utf8')); } catch (_) { throw new JobError('manifest-damaged'); }
    if (A.validateManifest(m).length || m.jobId !== jobId) throw new JobError('manifest-damaged');
    return m;
  }

  async function scanNumbersOnDisk(dir) {
    const names = await fsp.readdir(dir);
    return names.map((n) => /^scan-(\d{3})\.json$/.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
  }

  /** Everything about one job, every part checked. Throws JobError. */
  async function loadJob(jobId) {
    const { dir, seal, job } = await readJobFile(jobId);
    const journal = await readJournalChecked(dir, seal, job);
    const manifest = await readManifestChecked(dir, seal, jobId);
    const onDiskScans = await scanNumbersOnDisk(dir);
    const warnings = [];
    for (let n = 1; n <= job.scans; n++) if (!onDiskScans.includes(n)) throw new JobError('job-damaged');
    if (onDiskScans.some((n) => n > job.scans)) warnings.push('A scan was being saved when TM Toolset stopped. It was not counted and will be replaced by the next scan.');
    if (journal.entries.length > job.journalSeq) warnings.push('The last change was recorded in the record of fixes, but the job was not updated to match. It catches up with the next change.');
    return { dir, seal, job, journal, manifest, warnings };
  }

  // ---- public: jobs ----------------------------------------------------------------

  function summaryOf(l) {
    const entries = l.journal.entries;
    const results = entries.filter((e) => e.phase === 'result');
    const copied = l.manifest.entries.filter((e) => e.kind === 'copied');
    return {
      job: l.job,
      journal: {
        entries: entries.length,
        openIntents: A.openIntents(entries).length,
        lastChangeUtc: results.length ? results[results.length - 1].atUtc : null,
      },
      evidence: {
        entries: l.manifest.entries.length,
        copied: copied.length,
        notCopied: l.manifest.entries.filter((e) => e.kind === 'not-copied').length,
        bytes: copied.reduce((n, e) => n + e.sizeBytes, 0),
      },
      warnings: l.warnings,
    };
  }

  /**
   * Start a job.
   * @param {object} a
   * @param {string|null} a.computerName  stays on the stick
   * @param {string} a.profileSid
   * @param {string|null} a.profileName   stays on the stick
   * @param {string} a.sinceUtc
   * @param {number|null} [a.ticketNumber]
   */
  async function createJob(a) {
    try {
      const x = isPlainObject(a) ? a : {};
      const createdUtc = nowUtc();
      const computerName = x.computerName === undefined ? null : x.computerName;
      const profileSid = x.profileSid;
      const job = {
        v: A.JOB_VERSION, jobId: A.newJobId(createdUtc, randomHex(4)), state: 'open', createdUtc, updatedUtc: createdUtc,
        cleanUtc: null, closedUtc: null, closedAs: null,
        pcKey: A.pcKeyFor(computerName, profileSid), computerName, profileSid,
        profileName: x.profileName === undefined ? null : x.profileName, sinceUtc: x.sinceUtc,
        ticketNumber: x.ticketNumber === undefined ? null : x.ticketNumber,
        scans: 0, journalSeq: 0, syncro: { notePostedUtc: null }, purgeAfterUtc: null,
      };
      if (A.validateJob(job).length) return fail('bad-input');
      const text = asciiJson(job);
      if (holdsForbidden(text, refused())) return fail('forbidden-content');

      return await withLock('root:' + scamRoot, async () => {
        // One open job per PC: a second one would split the record of what was changed.
        const all = await readJobsInternal();
        const openOne = all.find((r) => r.job && r.job.state === 'open' && r.job.pcKey === job.pcKey);
        if (openOne) return fail('job-already-open', { jobId: openOne.jobId });

        await fsp.mkdir(scamRoot, { recursive: true });
        const dir = jobDir(job.jobId);
        await fsp.mkdir(dir);                                   // fails if it is already there
        await writeAtomic(path.join(dir, SEAL_FILE), JSON.stringify({ v: STORE_VERSION, jobId: job.jobId, files: { 'job.json': [null, sha256(Buffer.from(text))] } }));
        await writeAtomic(path.join(dir, A.JOB_FOLDER.jobFile), text);
        await writeSeal(dir, { v: STORE_VERSION, jobId: job.jobId, files: { 'job.json': [sha256(Buffer.from(text))] } });
        await fsp.mkdir(onDisk(dir, FILES_DIR_REL), { recursive: true });
        await fsp.mkdir(path.join(dir, A.JOB_FOLDER.reportDir), { recursive: true });
        return done({ job });
      });
    } catch (e) {
      return asResult(e);
    }
  }

  /** Open a job with every part checked: job.json, the journal, the evidence list and the scan files. */
  async function openJob(jobId) {
    try { return done(summaryOf(await loadJob(jobId))); } catch (e) { return asResult(e, 'job-not-found'); }
  }

  /** Write a changed job.json (the caller holds the lock and has loaded the job). */
  async function writeJob(dir, job) {
    if (A.validateJob(job).length) throw new JobError('bad-input');
    const text = asciiJson(job);
    if (holdsForbidden(text, refused())) throw new JobError('forbidden-content');
    await sealedWrite(dir, job.jobId, 'job.json', text);
  }

  // ---- public: scans -----------------------------------------------------------------

  /**
   * Store one scan: main-only fields stripped (A.storableScan), then checked
   * again, so the Syncro subdomain can never be written.
   * @param {string} jobId
   * @param {object[]} checks       the settled checks
   * @param {object} [extra]
   * @param {string} [extra.finishedUtc]  when the scan finished (defaults to now)
   * @param {object} [extra.judgeInput]   what the judge needs besides the checks (JUDGE_INPUT_KEYS); stored with the scan
   * @returns {Promise<{ok:true,data:{number:number,replacedUnfinished:boolean}}|{ok:false,code:string,error:string}>}
   */
  async function saveScan(jobId, checks, extra) {
    if (!A.isJobId(jobId) || !Array.isArray(checks)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        if (l.job.state === 'closed') return fail('job-closed');
        const n = l.job.scans + 1;
        if (n > A.JOB_FOLDER.caps.scans) return fail('scan-limit');
        const savedUtc = nowUtc();
        const finishedUtc = isPlainObject(extra) && extra.finishedUtc !== undefined ? extra.finishedUtc : savedUtc;
        if (!S.isIsoUtc(finishedUtc)) return fail('bad-input');
        const judgeInput = isPlainObject(extra) && extra.judgeInput !== undefined ? extra.judgeInput : undefined;
        if (judgeInput !== undefined && judgeInputFault(judgeInput)) return fail('bad-input');
        const stored = { v: SCAN_VERSION, jobId, number: n, savedUtc, finishedUtc, checks: A.storableScan(checks) };
        if (judgeInput !== undefined) stored.judgeInput = JSON.parse(JSON.stringify(judgeInput));
        // Belt and braces: storableScan strips every main-only name at any depth; refuse if one is still there.
        if (hasMainOnlyName(stored, 0)) return fail('forbidden-content');
        const text = cleanPcText(asciiJson(stored));
        if (holdsForbidden(text, refused())) return fail('forbidden-content');
        if (Buffer.byteLength(text) > A.JOB_FOLDER.caps.scanBytes) return fail('scan-too-big');
        const name = A.scanFileName(n);
        const replacedUnfinished = (await readOrNull(path.join(l.dir, name))) !== null;
        await sealedWrite(l.dir, jobId, name, text, 'job-damaged');
        const job = Object.assign({}, l.job, { scans: n, updatedUtc: savedUtc, journalSeq: l.journal.entries.length });
        await writeJob(l.dir, job);
        return done({ number: n, replacedUnfinished });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  /** One stored scan: { v, jobId, number, savedUtc, finishedUtc, checks, judgeInput? }. */
  async function readScan(jobId, number) {
    try {
      const { dir, seal, job } = await readJobFile(jobId);
      if (!isInt(number, 1) || number > job.scans) return fail('no-scan');
      const name = A.scanFileName(number);
      const raw = await readOrNull(path.join(dir, name));
      if (raw === null || !sealAllows(seal, name, raw)) return fail('scan-damaged');
      let s;
      try { s = JSON.parse(raw.toString('utf8')); } catch (_) { return fail('scan-damaged'); }
      const keys = isPlainObject(s) ? Object.keys(s).sort().join() : '';
      const sound = (keys === 'checks,finishedUtc,jobId,number,savedUtc,v' || (keys === 'checks,finishedUtc,jobId,judgeInput,number,savedUtc,v' && !judgeInputFault(s.judgeInput)))
        && s.v === SCAN_VERSION && s.jobId === jobId && s.number === number && S.isIsoUtc(s.savedUtc) && S.isIsoUtc(s.finishedUtc) && Array.isArray(s.checks);
      if (!sound || hasMainOnlyName(s, 0)) return fail('scan-damaged');
      return done(s);
    } catch (e) {
      return asResult(e, 'job-not-found');
    }
  }

  async function latestScan(jobId) {
    const r = await openJob(jobId);
    if (!r.ok) return r;
    if (r.data.job.scans < 1) return fail('no-scan');
    return readScan(jobId, r.data.job.scans);
  }

  // ---- public: the journal ------------------------------------------------------------

  /** The journal entries, checked. A torn or edited journal is an error with soundEntries, never repaired. */
  async function readJournal(jobId) {
    try {
      const { dir, seal, job } = await readJobFile(jobId);
      const j = await readJournalChecked(dir, seal, job);
      return done({ entries: j.entries });
    } catch (e) {
      return asResult(e, 'job-not-found');
    }
  }

  /**
   * Append one entry. It must be the next seq, sound on its own (A.journalLine)
   * and keep the whole journal sound (A.validateJournal). If `line` is given
   * it must be exactly the line this entry makes.
   */
  async function appendJournal(jobId, entry, line) {
    if (!A.isJobId(jobId) || !isPlainObject(entry)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        const entries = l.journal.entries;
        if (l.job.state === 'closed') return fail('job-closed');
        if (entries.length >= A.JOURNAL_MAX_ENTRIES) return fail('journal-full');
        if (entry.jobId !== jobId) return fail('bad-input');
        if (entry.seq !== entries.length + 1) return fail('journal-out-of-step');
        // Review ADV2-04: a fix may only start on an OPEN job. A job marked
        // clean has had its final check; a change after that would make the
        // counts-only Syncro note untrue. A put-back keeps its own path (main
        // moves the job back to open first: engine.putBack), and a decision
        // changes nothing on the PC.
        if (entry.phase === 'intent' && entry.actionId !== A.PUT_BACK_ID && l.job.state !== 'open') return fail('job-not-open');
        // A put-back's target and state follow the action of the fix it reverses.
        let stateAction;
        if (entry.actionId === A.PUT_BACK_ID) {
          const fix = entries.find((e) => e.seq === entry.reverses);
          stateAction = fix && typeof fix.actionId === 'string' && own(A.ACTIONS, fix.actionId) ? fix.actionId : undefined;
        }
        let mine;
        try { mine = A.journalLine(entry, stateAction); } catch (_) { return fail('bad-input'); }
        if (line !== undefined && line !== mine) return fail('bad-input');
        if (A.validateJournal(entries.concat([JSON.parse(mine)])).length) return fail('bad-input');
        if (holdsForbidden(mine, refused())) return fail('forbidden-content');
        const next = Buffer.concat([l.journal.raw || Buffer.alloc(0), Buffer.from(mine, 'utf8')]);
        await sealedWrite(l.dir, jobId, 'journal.jsonl', next, 'journal-changed');
        // The journal is what counts. If job.json cannot be updated now it
        // lags behind and catches up with the next change (openJob says so).
        let jobUpdated = true;
        try { await writeJob(l.dir, Object.assign({}, l.job, { journalSeq: entry.seq, updatedUtc: nowUtc() })); } catch (_) { jobUpdated = false; }
        return done({ seq: entry.seq, jobUpdated });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  /**
   * The journal as actions.js wants it: read() -> entries, append(entry, line).
   * Both throw a JobError (code, plain message) when they cannot do it.
   */
  function journalFor(jobId) {
    return Object.freeze({
      read: async () => {
        const r = await readJournal(jobId);
        if (!r.ok) throw new JobError(r.code, r.data);
        return r.data.entries;
      },
      append: async (entry, line) => {
        const r = await appendJournal(jobId, entry, line);
        if (!r.ok) throw new JobError(r.code, r.data);
      },
    });
  }

  // ---- public: evidence --------------------------------------------------------------------

  // Why a file was not copied. Fixed sentences: never a path or a name.
  const NOT_COPIED = Object.freeze({
    link: 'It is a link (a symbolic link or junction) to somewhere else, so it was not followed and not copied.',
    'link-on-the-way': 'A folder on the way to it is a link (a symbolic link or junction), so it was not followed and not copied.',
    outside: 'It leads outside the folder it was found in, so it was not copied.',
    'not-a-file': 'It is not an ordinary file, so it was not copied.',
    'hard-link': 'The file has more than one name on the disk (a hard link), so it was not copied.',
    swapped: 'The file was swapped for another while it was being opened, so it was not copied.',
    'too-big': 'It is bigger than 50 MB, the most one evidence file may be, so it was not copied.',
    'job-full': 'Copying it would take this job\'s evidence over 500 MB, so it was not copied.',
    gone: 'It was no longer there when the copy was made.',
    refused: 'Windows refused to let it be read.',
    locked: 'Another program had it locked, so it could not be read.',
    'stick-full': 'The USB stick filled up part-way through the copy. Nothing half-copied was kept.',
    'stick-refused': 'The USB stick would not take the copy (write-protected or refused). Nothing half-copied was kept.',
    mismatch: 'The copy on the USB stick did not match what was read, so it was not kept. Check the stick.',
    'not-local': 'It is not on a drive inside this PC, so it was not copied.',
  });
  const STILL_CHANGING = 'The original was still being written to while it was copied. The copy is what it held at that moment.';
  const noteForReadError = (e) => {
    const c = e && e.code;
    if (c === 'ENOENT' || c === 'ENOTDIR') return NOT_COPIED.gone;
    if (c === 'EACCES' || c === 'EPERM') return NOT_COPIED.refused;
    if (c === 'EBUSY') return NOT_COPIED.locked;
    if (c === 'ELOOP') return NOT_COPIED.link;
    return 'It could not be read' + (typeof c === 'string' && /^E[A-Z]{2,15}$/.test(c) ? ' (error ' + c + ').' : '.');
  };
  const noteForWriteError = (e) => {
    const c = e && e.code;
    if (c === 'ENOSPC' || c === 'EDQUOT') return NOT_COPIED['stick-full'];
    if (c === 'EROFS' || c === 'EACCES' || c === 'EPERM') return NOT_COPIED['stick-refused'];
    return 'The copy could not be written to the USB stick' + (typeof c === 'string' && /^E[A-Z]{2,15}$/.test(c) ? ' (error ' + c + ')' : '') + '. Nothing half-copied was kept.';
  };
  class NotCopied extends Error { constructor(note, facts) { super('not copied'); this.note = note; this.facts = facts || {}; } }

  const statTimes = (st) => ({
    createdUtc: st && Number(st.birthtimeMs) > 0 ? new Date(Number(st.birthtimeMs)).toISOString() : null,
    modifiedUtc: st && Number(st.mtimeMs) > 0 ? new Date(Number(st.mtimeMs)).toISOString() : null,
  });

  /**
   * Check the way to a file without following anything: every folder from
   * the one we were told about down to the file is a real folder, the file is
   * an ordinary file with one name, and its real path is inside that folder.
   * Returns its lstat (bigint).
   */
  async function checkSourcePath(fsFile, fsRoot) {
    const rel = path.relative(fsRoot, fsFile);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new NotCopied(NOT_COPIED.outside);
    let cur = fsRoot;
    const parts = rel.split(path.sep);
    const steps = [fsRoot].concat(parts.map((p) => (cur = path.join(cur, p))));
    let st = null;
    for (let i = 0; i < steps.length; i++) {
      try { st = await fsp.lstat(steps[i], { bigint: true }); } catch (e) { throw new NotCopied(noteForReadError(e)); }
      const isFile = i === steps.length - 1;
      if (st.isSymbolicLink()) throw new NotCopied(isFile ? NOT_COPIED.link : NOT_COPIED['link-on-the-way']);
      if (!isFile && !st.isDirectory()) throw new NotCopied(NOT_COPIED['not-a-file']);
    }
    if (!st.isFile()) throw new NotCopied(NOT_COPIED['not-a-file']);
    if (st.nlink > 1n) throw new NotCopied(NOT_COPIED['hard-link'], statTimes(st));
    let realFile;
    let realRoot;
    try { realFile = await fsp.realpath(fsFile); realRoot = await fsp.realpath(fsRoot); } catch (e) { throw new NotCopied(noteForReadError(e)); }
    const realRel = path.relative(realRoot, realFile);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) throw new NotCopied(NOT_COPIED.outside);
    return st;
  }

  // O_NOFOLLOW where the platform has it (not Windows: there the lstat walk and the identity check below stand in).
  const openFlags = () => {
    const c = fsx.constants || nodeFs.constants;
    return typeof c.O_NOFOLLOW === 'number' ? (c.O_RDONLY | c.O_NOFOLLOW) : 'r';
  };

  /** Open the file and make sure it is the same file that was checked. */
  async function openSame(fsFile, st) {
    let fh;
    try { fh = await fsp.open(fsFile, openFlags()); } catch (e) { throw new NotCopied(noteForReadError(e)); }
    try {
      const now = await fh.stat({ bigint: true });
      if (now.dev !== st.dev || now.ino !== st.ino || !now.isFile()) throw new NotCopied(NOT_COPIED.swapped);
      return { fh, st: now };
    } catch (e) {
      await fh.close().catch(() => {});
      throw e;
    }
  }

  async function hashOpen(fh, limit) {
    const h = crypto.createHash('sha256');
    const buf = Buffer.alloc(COPY_CHUNK);
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      if (pos > limit) return null;
      h.update(buf.subarray(0, bytesRead));
    }
    return { sha: h.digest('hex'), size: pos };
  }

  /**
   * Copy one file into evidence\files, checking the copy against what was read.
   * Throws NotCopied with a fixed sentence, never a half-copied file.
   */
  async function copyOne(dir, fsFile, fsRoot, fileName, budgetBytes) {
    const st0 = await checkSourcePath(fsFile, fsRoot);
    const times = statTimes(st0);
    if (st0.size > BigInt(A.JOB_FOLDER.caps.evidenceFileBytes)) throw new NotCopied(NOT_COPIED['too-big'], Object.assign({ sizeBytes: Number(st0.size) }, times));
    if (st0.size > BigInt(budgetBytes)) throw new NotCopied(NOT_COPIED['job-full'], Object.assign({ sizeBytes: Number(st0.size) }, times));
    const limit = Math.min(A.JOB_FOLDER.caps.evidenceFileBytes, budgetBytes);
    const finalPath = onDisk(dir, FILES_DIR_REL + '/' + fileName);
    const tmp = finalPath + '.' + randomHex(4) + '.tmp';
    const { fh: src } = await openSame(fsFile, st0);
    let out = null;
    let read = 0;
    const hRead = crypto.createHash('sha256');
    try {
      await fsp.mkdir(onDisk(dir, FILES_DIR_REL), { recursive: true }).catch((e) => { throw new NotCopied(noteForWriteError(e)); });
      try { out = await fsp.open(tmp, 'wx'); } catch (e) { throw new NotCopied(noteForWriteError(e)); }
      const buf = Buffer.alloc(COPY_CHUNK);
      for (;;) {
        let n;
        try { ({ bytesRead: n } = await src.read(buf, 0, buf.length, read)); } catch (e) { throw new NotCopied(noteForReadError(e), times); }
        if (!n) break;
        read += n;
        // It grew past the cap while being copied.
        if (read > limit) throw new NotCopied(read > A.JOB_FOLDER.caps.evidenceFileBytes ? NOT_COPIED['too-big'] : NOT_COPIED['job-full'], Object.assign({ sizeBytes: read }, times));
        hRead.update(buf.subarray(0, n));
        try { await out.write(buf, 0, n); } catch (e) { throw new NotCopied(noteForWriteError(e), times); }
      }
      try { await out.sync(); await out.close(); out = null; } catch (e) { throw new NotCopied(noteForWriteError(e), times); }
      const readSha = hRead.digest('hex');
      // The SHA-256 is worked out from the COPY and must equal what was read.
      let copy;
      try { const c = await fsp.open(tmp, 'r'); try { copy = await hashOpen(c, Infinity); } finally { await c.close(); } } catch (e) { throw new NotCopied(noteForWriteError(e), times); }
      if (!copy || copy.sha !== readSha || copy.size !== read) throw new NotCopied(NOT_COPIED.mismatch, times);
      // And it is checked against the original once more: a log still being written to is said, not hidden.
      let again = null;
      try { again = await hashOpen(src, A.JOB_FOLDER.caps.evidenceFileBytes); } catch (_) { again = null; }
      try { await renameIntoPlace(tmp, finalPath); } catch (e) { throw new NotCopied(noteForWriteError(e), times); }
      return { sha256: copy.sha, sizeBytes: read, times, finalPath, stillChanging: !again || again.sha !== readSha };
    } catch (e) {
      if (out) await out.close().catch(() => {});
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    } finally {
      await src.close().catch(() => {});
    }
  }

  function manifestEntry(n, fields) {
    return {
      n, kind: fields.kind, file: fields.file || null, originalPath: fields.originalPath,
      sizeBytes: fields.sizeBytes === undefined ? null : fields.sizeBytes,
      sha256: fields.sha256 || null, createdUtc: fields.createdUtc || null, modifiedUtc: fields.modifiedUtc || null,
      zoneText: fields.zoneText === undefined ? null : fields.zoneText, copiedAtUtc: fields.copiedAtUtc,
      computerName: fields.computerName === undefined ? null : fields.computerName, source: fields.source,
      quarantineId: fields.quarantineId || null, seq: fields.seq === undefined ? null : fields.seq, note: fields.note || null,
    };
  }

  /** Add one entry to the manifest; the caller holds the lock. Removes the copy if the list cannot be written. */
  async function addManifestEntry(l, entry, copiedFile) {
    const m = { v: A.MANIFEST_VERSION, jobId: l.job.jobId, entries: l.manifest.entries.concat([entry]) };
    if (A.validateManifest(m).length) {
      if (copiedFile) await fsp.unlink(copiedFile).catch(() => {});
      throw new JobError('bad-input');
    }
    const text = cleanPcText(asciiJson(m));
    if (holdsForbidden(text, refused())) {
      if (copiedFile) await fsp.unlink(copiedFile).catch(() => {});
      throw new JobError('forbidden-content');
    }
    try {
      await sealedWrite(l.dir, l.job.jobId, MANIFEST_REL, text, 'manifest-damaged');
    } catch (e) {
      if (copiedFile) await fsp.unlink(copiedFile).catch(() => {});
      if (e instanceof JobError && e.code !== 'job-damaged') throw e;
      throw new JobError('evidence-not-recorded');
    }
  }

  /**
   * Copy one file from the PC into the job folder as evidence, BEFORE anything
   * is removed. It is always listed in the manifest: as copied, or as not
   * copied with the reason.
   * @param {string} jobId
   * @param {object} a
   * @param {string} a.originalPath         Windows path on the PC
   * @param {'tool-log'|'hosts-file'} a.source
   * @param {string} [a.allowedRoot]        the folder it was found in (default: its own folder); nothing outside it is followed
   * @param {number|null} [a.seq]           the journal seq it belongs to
   * @param {string|null} [a.computerName]
   * @param {string|null} [a.zoneText]
   * @returns {Promise<{ok:true,data:{entry:object}}|{ok:false,code:string,error:string}>}  ok also when not copied: look at entry.kind
   */
  async function copyEvidenceFile(jobId, a) {
    const x = isPlainObject(a) ? a : {};
    if (!A.isJobId(jobId) || !['tool-log', 'hosts-file'].includes(x.source) || typeof x.originalPath !== 'string') return fail('bad-input');
    if (!(x.seq === undefined || x.seq === null || isInt(x.seq, 1))) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        if (l.job.state !== 'open') return fail(l.job.state === 'closed' ? 'job-closed' : 'job-not-open');
        if (l.manifest.entries.length >= A.JOB_FOLDER.caps.evidenceFiles) return fail('evidence-full');
        const n = l.manifest.entries.length + 1;
        const copiedAtUtc = nowUtc();
        const base = { originalPath: x.originalPath, source: x.source, copiedAtUtc, seq: x.seq === undefined ? null : x.seq,
          computerName: x.computerName === undefined ? null : x.computerName, zoneText: typeof x.zoneText === 'string' ? x.zoneText.slice(0, S.ZONE_TEXT_MAX_CHARS) : null };
        // Only full paths on a drive inside the PC (A.isLocalPath refuses network and device paths).
        if (!A.isLocalPath(x.originalPath) || (x.allowedRoot !== undefined && x.allowedRoot !== null && !A.isLocalPath(x.allowedRoot))) return fail('bad-input');
        const winRoot = typeof x.allowedRoot === 'string' ? x.allowedRoot : path.win32.dirname(x.originalPath);
        const used = l.manifest.entries.filter((e) => e.kind === 'copied').reduce((s, e) => s + e.sizeBytes, 0);
        const budget = Math.max(0, A.JOB_FOLDER.caps.evidenceBytes - used);
        const fileName = A.evidenceFileName(n, x.originalPath);
        let entry;
        let copiedFile = null;
        try {
          const c = await copyOne(l.dir, path.resolve(fsPathOf(x.originalPath)), path.resolve(fsPathOf(winRoot)), fileName, budget);
          copiedFile = c.finalPath;
          entry = manifestEntry(n, Object.assign({}, base, {
            kind: 'copied', file: A.JOB_FOLDER.evidenceFilesDir + '\\' + fileName, sizeBytes: c.sizeBytes, sha256: c.sha256,
            createdUtc: c.times.createdUtc, modifiedUtc: c.times.modifiedUtc, note: c.stillChanging ? STILL_CHANGING : null,
          }));
        } catch (e) {
          if (!(e instanceof NotCopied)) throw e;
          entry = manifestEntry(n, Object.assign({}, base, e.facts, { kind: 'not-copied', note: e.note }));
        }
        await addManifestEntry(l, entry, copiedFile);
        return done({ entry });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  /**
   * Copy the evidence the contract allows from scan rows (A.evidenceSourceAllowed):
   * a remote tool's own logs and the hosts file. Rows that are not evidence are
   * refused as a whole and nothing is copied.
   * @param {string} jobId
   * @param {{checkId:string,row:object}[]} rows
   * @param {{seq?:number|null, computerName?:string|null}} [ctx]
   */
  async function copyEvidence(jobId, rows, ctx) {
    if (!Array.isArray(rows) || rows.length > A.JOB_FOLDER.caps.evidenceFiles) return fail('bad-input');
    const c = isPlainObject(ctx) ? ctx : {};
    const plan = [];
    for (const r of rows) {
      const source = isPlainObject(r) ? A.evidenceSourceAllowed(r.checkId, r.row) : '';
      if (!source) return fail('not-evidence');
      plan.push({ originalPath: r.row.path, source, zoneText: typeof r.row.zoneText === 'string' ? r.row.zoneText : null });
    }
    const entries = [];
    for (const p of plan) {
      const res = await copyEvidenceFile(jobId, Object.assign({}, p, { seq: c.seq === undefined ? null : c.seq, computerName: c.computerName === undefined ? null : c.computerName }));
      if (!res.ok) return Object.assign(res, { data: { entries } });
      entries.push(res.data.entry);
    }
    return done({ entries });
  }

  /**
   * For actions.js (deps.keepHostsCopy): copy the hosts file before a line is
   * removed. Resolves only when a verified copy is on the stick; throws a
   * JobError otherwise, so the fix does not go ahead.
   */
  async function keepHostsCopy(a) {
    const x = isPlainObject(a) ? a : {};
    if (typeof x.path !== 'string' || path.win32.basename(x.path).toLowerCase() !== 'hosts') throw new JobError('not-evidence');
    const r = await copyEvidenceFile(x.jobId, { originalPath: x.path, source: 'hosts-file', seq: x.seq, computerName: x.computerName === undefined ? null : x.computerName });
    if (!r.ok) throw new JobError(r.code);
    if (r.data.entry.kind !== 'copied') throw new JobError('evidence-not-recorded', { note: r.data.entry.note });
    return r.data.entry;
  }

  /** List a quarantined file in the manifest (it stays on the PC; nothing is copied). */
  async function recordQuarantined(jobId, record, computerName) {
    if (!A.isJobId(jobId) || A.validateQuarantineRecord(record).length || record.jobId !== jobId) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        if (l.job.state !== 'open') return fail(l.job.state === 'closed' ? 'job-closed' : 'job-not-open');
        if (l.manifest.entries.length >= A.JOB_FOLDER.caps.evidenceFiles) return fail('evidence-full');
        const entry = manifestEntry(l.manifest.entries.length + 1, {
          kind: 'quarantined', originalPath: record.originalPath, sizeBytes: record.sizeBytes, sha256: record.sha256,
          createdUtc: record.createdUtc, modifiedUtc: record.modifiedUtc, zoneText: record.zoneText, copiedAtUtc: record.quarantinedAtUtc,
          computerName: computerName === undefined ? null : computerName, source: 'quarantine', quarantineId: record.quarantineId, seq: record.seq,
        });
        await addManifestEntry(l, entry, null);
        return done({ entry });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  async function readManifest(jobId) {
    try {
      const { dir, seal } = await readJobFile(jobId);
      return done(await readManifestChecked(dir, seal, jobId));
    } catch (e) {
      return asResult(e, 'job-not-found');
    }
  }

  // ---- public: the job's state (the Syncro gate reads it) -----------------------------

  /**
   * Mark the job clean. The journal and the scans are read here, so only the
   * technician's answers come from the caller.
   * @param {string} jobId
   * @param {object} a
   * @param {object} a.counts                  the five tile counts of the latest judgement
   * @param {boolean} a.couldNotCheckAccepted
   * @param {boolean} a.confirmed
   * @returns {Promise<{ok:true,data:{job}}|{ok:false,code:string,error:string,data?:{why:string[]}}>}
   */
  async function markClean(jobId, a) {
    const x = isPlainObject(a) ? a : {};
    if (!A.isJobId(jobId)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        if (!A.canMove(l.job.state, 'clean')) return fail(l.job.state === 'closed' ? 'job-closed' : 'cannot-move');
        let lastScanUtc = null;
        if (l.job.scans > 0) {
          const s = await readScan(jobId, l.job.scans);
          if (!s.ok) return s;
          lastScanUtc = s.data.finishedUtc;
        }
        const sum = summaryOf(l);
        // Review ADV2-03: a fix whose result was never written (power cut,
        // stick pulled) is settled by a scan that finished after it: that scan
        // shows the state the fix left, and its findings are what is judged.
        // Only an interrupted fix with no later scan still blocks, and it
        // counts as a change, so "scan again" is what clears it.
        const open = A.openIntents(l.journal.entries);
        const unsettled = open.filter((e) => !(lastScanUtc && Date.parse(e.atUtc) < Date.parse(lastScanUtc)));
        let lastChangeUtc = sum.journal.lastChangeUtc;
        for (const e of open) if (lastChangeUtc === null || Date.parse(e.atUtc) > Date.parse(lastChangeUtc)) lastChangeUtc = e.atUtc;
        const check = A.mayMarkClean({
          counts: x.counts, openIntents: unsettled.length, lastScanUtc, lastChangeUtc,
          couldNotCheckAccepted: x.couldNotCheckAccepted, confirmed: x.confirmed,
        });
        if (!check.ok) return fail('not-clean-yet', { why: check.why });
        const t = nowUtc();
        const job = Object.assign({}, l.job, { state: 'clean', cleanUtc: t, updatedUtc: t, journalSeq: l.journal.entries.length });
        await writeJob(l.dir, job);
        return done({ job });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  /**
   * Clean -> open: a later scan found something, or a fix was put back.
   * A job whose Syncro note has been sent cannot go back to open (the
   * contract allows no open job with a note sent): it must be closed and a
   * new job started.
   */
  async function reopenJob(jobId) {
    if (!A.isJobId(jobId)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        if (l.job.state === 'open') return done({ job: l.job, unchanged: true });
        if (!A.canMove(l.job.state, 'open')) return fail(l.job.state === 'closed' ? 'job-closed' : 'cannot-move');
        if (l.job.syncro.notePostedUtc !== null) return fail('note-already-sent');
        const job = Object.assign({}, l.job, { state: 'open', cleanUtc: null, updatedUtc: nowUtc(), journalSeq: l.journal.entries.length });
        await writeJob(l.dir, job);
        return done({ job });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  /** Close: open -> closed as 'abandoned', clean -> closed as 'clean'. Sets the date it may be deleted. */
  async function closeJob(jobId) {
    if (!A.isJobId(jobId)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        // job.json alone: a job whose journal is torn can still be closed, so it stops blocking Syncro.
        const { dir, job: cur } = await readJobFile(jobId);
        if (!A.canMove(cur.state, 'closed')) return fail('job-closed');
        const t = nowUtc();
        const job = Object.assign({}, cur, {
          state: 'closed', closedUtc: t, closedAs: cur.state === 'clean' ? 'clean' : 'abandoned', updatedUtc: t, purgeAfterUtc: A.purgeAfter(t),
        });
        if (cur.state === 'open') job.cleanUtc = null;
        if (A.validateJob(job).length) return fail('cannot-move');
        await writeJob(dir, job);
        return done({ job });
      } catch (e) {
        return asResult(e, 'job-not-found');
      }
    });
  }

  /** Record that the one Syncro note was sent. Only from a job the gate says yes to (A.maySendToSyncro). */
  async function markNotePosted(jobId) {
    if (!A.isJobId(jobId)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        const l = await loadJob(jobId);
        if (l.job.syncro.notePostedUtc !== null) return fail('note-already-sent');
        if (!A.maySendToSyncro(l.job)) return fail('cannot-move');
        const t = nowUtc();
        await writeJob(l.dir, Object.assign({}, l.job, { syncro: { notePostedUtc: t }, updatedUtc: t, journalSeq: l.journal.entries.length }));
        return done({ notePostedUtc: t });
      } catch (e) {
        return asResult(e);
      }
    });
  }

  // ---- public: the "data on this stick" screen and retention ---------------------------

  async function folderBytes(dir, depth) {
    let total = 0;
    let names = [];
    try { names = await fsp.readdir(dir); } catch (_) { return 0; }
    for (const n of names) {
      let st;
      try { st = await fsp.lstat(path.join(dir, n)); } catch (_) { continue; }
      if (st.isSymbolicLink()) continue;                       // never followed
      if (st.isDirectory()) { if (depth < 6) total += await folderBytes(path.join(dir, n), depth + 1); } else total += Number(st.size) || 0;
    }
    return total;
  }

  /** Every job folder: { jobId, job|null, code|null }. job is null when it cannot be read soundly. */
  async function readJobsInternal() {
    let names;
    try { names = await fsp.readdir(scamRoot); } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      throw e;
    }
    const out = [];
    for (const name of names.sort()) {
      if (!A.isJobId(name)) continue;
      try {
        const { job } = await readJobFile(name);
        out.push({ jobId: name, job, code: null });
      } catch (e) {
        out.push({ jobId: name, job: null, code: e instanceof JobError ? e.code : codeForFsError(e) });
      }
    }
    return out;
  }

  /**
   * Every job on the stick, for main only (the Syncro gate). A job that
   * cannot be read comes back with job: null, never left out.
   */
  async function readJobs() {
    try { return done({ jobs: await readJobsInternal() }); } catch (e) { return asResult(e, 'no-job-folder'); }
  }

  /**
   * The list for the "data on this stick" screen. No account name and no
   * computer name: the job id, state, dates, ticket number, size and whether it
   * can be read.
   */
  async function listJobs() {
    try {
      const all = await readJobsInternal();
      const jobs = [];
      for (const r of all) {
        const j = r.job;
        jobs.push({
          jobId: r.jobId, readable: !!j, problem: j ? null : (ERRORS[r.code] || ERRORS['job-damaged']),
          state: j ? j.state : null, createdUtc: j ? j.createdUtc : null, updatedUtc: j ? j.updatedUtc : null,
          closedUtc: j ? j.closedUtc : null, closedAs: j ? j.closedAs : null, purgeAfterUtc: j ? j.purgeAfterUtc : null,
          ticketNumber: j ? j.ticketNumber : null, scans: j ? j.scans : null,
          sizeBytes: await folderBytes(jobDir(r.jobId), 0),
        });
      }
      let others = 0;
      try { others = (await fsp.readdir(scamRoot)).filter((n) => !A.isJobId(n)).length; } catch (_) { others = 0; }
      return done({ jobs, otherEntries: others });
    } catch (e) {
      return asResult(e, 'no-job-folder');
    }
  }

  /** Delete a tree without ever following a link: a link is removed, never what it points at. */
  async function removeTree(p) {
    const st = await fsp.lstat(p);
    if (st.isSymbolicLink()) {
      try { await fsp.unlink(p); } catch (e) {
        if (e && (e.code === 'EPERM' || e.code === 'EISDIR')) await fsp.rmdir(p);    // a directory junction on Windows
        else throw e;
      }
      return;
    }
    if (st.isDirectory()) {
      for (const n of await fsp.readdir(p)) await removeTree(path.join(p, n));
      await fsp.rmdir(p);
      return;
    }
    try { await fsp.unlink(p); } catch (e) {
      if (!(e && e.code === 'EPERM')) throw e;
      await fsp.chmod(p, 0o666);                                // read-only file on Windows
      await fsp.unlink(p);
    }
  }

  async function removeJobFolder(jobId) {
    const dir = jobDir(jobId);
    if (path.dirname(dir) !== scamRoot || path.basename(dir) !== jobId) throw new JobError('bad-input');
    const st = await fsp.lstat(dir);
    if (st.isSymbolicLink()) { await removeTree(dir); return; }   // removes the link only
    if (!st.isDirectory()) throw new JobError('job-damaged');
    await removeTree(dir);
  }

  /**
   * Remove one job from the stick (the "data on this stick" screen).
   * Only a closed job, or a job that cannot be read when allowDamaged is set
   * (the technician has been told what it is and said yes).
   */
  async function removeJob(jobId, a) {
    const allowDamaged = isPlainObject(a) && a.allowDamaged === true;
    if (!A.isJobId(jobId)) return fail('bad-input');
    return withLock(lockKey(jobId), async () => {
      try {
        let job = null;
        try { ({ job } = await readJobFile(jobId)); } catch (e) {
          if (!(e instanceof JobError) || e.code === 'job-not-found' || e.code === 'bad-input') throw e;
          if (!allowDamaged) return fail('job-damaged');
        }
        if (job && job.state !== 'closed') return fail('job-not-closed');
        await removeJobFolder(jobId);
        return done({ removed: true });
      } catch (e) {
        return asResult(e, 'job-not-found');
      }
    });
  }

  /**
   * The retention rule: delete each closed job whose purgeAfterUtc has passed
   * (A.purgeDue). Open, clean and unreadable jobs are never deleted here.
   * Returns counts only.
   */
  async function pruneJobs() {
    try {
      const t = nowUtc();
      const all = await readJobsInternal();
      const counts = { removed: 0, keptOpen: 0, keptClean: 0, keptClosed: 0, unreadable: 0, failed: 0 };
      for (const r of all) {
        if (!r.job) { counts.unreadable += 1; continue; }
        if (r.job.state === 'open') { counts.keptOpen += 1; continue; }
        if (r.job.state === 'clean') { counts.keptClean += 1; continue; }
        if (!A.purgeDue(r.job, t)) { counts.keptClosed += 1; continue; }
        // Read again under the job's lock, in case it changed since the list was made.
        const res = await withLock(lockKey(r.jobId), async () => {
          const { job } = await readJobFile(r.jobId);
          if (!A.purgeDue(job, t)) return false;
          await removeJobFolder(r.jobId);
          return true;
        }).catch(() => null);
        if (res === true) counts.removed += 1;
        else if (res === false) counts.keptClosed += 1;
        else counts.failed += 1;
      }
      return done(counts);
    } catch (e) {
      return asResult(e, 'no-job-folder');
    }
  }

  return Object.freeze({
    scamRoot,
    createJob, openJob, readJobs, listJobs, removeJob, pruneJobs,
    saveScan, readScan, latestScan,
    readJournal, appendJournal, journalFor,
    copyEvidence, copyEvidenceFile, keepHostsCopy, recordQuarantined, readManifest,
    markClean, reopenJob, closeJob, markNotePosted,
  });
}

module.exports = {
  STORE_VERSION, SEAL_FILE, SCAN_VERSION, JUDGE_INPUT_KEYS, ERRORS, JobError,
  createStore, codeForFsError,
};
