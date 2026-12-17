'use strict';

// One-click workshop backup — main-process orchestration.
//
// Drives the two backup stages against the shop's TrueNAS SMB share:
//   • Stage 1 (files)  — backup-files.ps1 (robocopy of user data)
//   • Stage 2 (image)  — backup-image.ps1 (wbadmin all-critical image)
// plus a connectivity/writability test (test-target.ps1).
//
// SECURITY: the NAS password is handed to PowerShell in an environment variable
// (TM_BK_PASS), never as a script argument, and is never logged here.
// ONE EXCEPTION, in the image stage: wbadmin only accepts a network password on
// its own command line, so backup-image.ps1 has to put it there. Security
// software on the PC being imaged can record that command line. Use a NAS
// account that can only write to the backups folder.
// The host/share/base/subfolder are passed as ordinary script arguments.

const path = require('node:path');
const cp = require('node:child_process');
const { runPowerShellScript } = require('../ps-runner');
const settings = require('../settings');

// A stage may run for a day. When it is still going after that, the whole
// process tree is stopped (PowerShell and the robocopy it started), not just
// PowerShell, and the connection to the share is closed.
const limits = { stageMs: 24 * 60 * 60 * 1000, graceMs: 2 * 60 * 1000 };

function script(name) {
  return path.join(__dirname, name);
}

// Strip characters Windows forbids in a path segment, collapse whitespace, and
// trim trailing dots/spaces (also illegal). Keeps spaces, hyphens, en dashes.
// A leading hyphen goes too: PowerShell would read it as a parameter name.
function sanitizeSegment(s) {
  return String(s == null ? '' : s)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .replace(/^[-\u2013\u2014\u2015\s]+/, '')
    .trim()
    .slice(0, 80);
}

// Job subfolder: "<ticket> — <customer>", falling back gracefully.
function buildSub(ticketNumber, customerName) {
  const num = sanitizeSegment(ticketNumber);
  const cust = sanitizeSegment(customerName);
  let name;
  if (num && cust) name = `${num} — ${cust}`;
  else if (num) name = num;
  else if (cust) name = cust;
  else name = 'job ' + new Date().toISOString().slice(0, 10);
  return sanitizeSegment(name) || 'job';
}

function credEnv(username, password) {
  const env = {};
  if (username) env.TM_BK_USER = String(username);
  if (password) env.TM_BK_PASS = String(password);
  return env;
}

// Script arguments by name. powershell.exe drops an empty argument, which would
// shift every positional value after it, so empty values are simply left out.
function namedArgs(pairs) {
  const out = [];
  for (const [name, value] of pairs) {
    const v = String(value == null ? '' : value);
    if (v) out.push('-' + name, v);
  }
  return out;
}

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Resolve the effective target: anything the caller passes explicitly wins,
// otherwise the saved target is used. The saved password is only ever used
// with the saved host, share and username. Name a different server or account
// and the password has to come with it.
async function resolveTarget(target) {
  const saved = await settings.getBackupForApi();
  target = target || {};
  const pick = (v, d) => ((v != null && String(v).trim() !== '') ? String(v).trim() : (d || ''));
  const t = {
    host: pick(target.host, saved.host),
    share: pick(target.share, saved.share),
    base: pick(target.base, saved.base),
    username: pick(target.username, saved.username),
    password: '',
    needsPassword: false,
  };
  const given = (typeof target.password === 'string' && target.password.length) ? target.password : '';
  const isSaved = same(t.host, saved.host) && same(t.share, saved.share) && same(t.username, saved.username);
  if (given) t.password = given;
  else if (isSaved) t.password = saved.password || '';
  else t.needsPassword = true;
  return t;
}

const refused = (error) => ({ ok: false, reachable: false, writable: false, error });
// A username with no password cannot sign in to a share. It is what is left
// after the host or username was changed and the old password was dropped, so
// say that plainly instead of letting Windows fail with its own wording.
const NO_PASSWORD = 'No password is saved for this NAS account. Open “Edit target…” and enter the password, then try again.';

// Test a target (reachable / writable / free space). Uses the saved target when
// the renderer doesn't supply one.
async function test(target, onProgress) {
  const t = await resolveTarget(target);
  if (!t.host || !t.share) return refused('Enter the NAS host and share first.');
  const problem = settings.backupTargetProblem(t);
  if (problem) return refused(problem);
  if (t.needsPassword) return refused('Enter the password for this NAS. The saved password is only used with the saved host, share and username.');
  if (t.username && !t.password) return refused(NO_PASSWORD);
  return runPowerShellScript({
    scriptPath: script('test-target.ps1'),
    onProgress,
    timeoutMs: 60000,
    scriptArgs: namedArgs([['NasHost', t.host], ['Share', t.share], ['Base', t.base]]),
    env: credEnv(t.username, t.password),
  });
}

// Stop PowerShell and everything it started. taskkill walks the tree, which
// only works while the parent is still alive, so this runs before anything
// else kills PowerShell.
function killTree(child) {
  if (!child || !child.pid) return;
  const plain = () => { try { child.kill(); } catch { /* already gone */ } };
  try {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const tk = cp.spawn(exe, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    tk.on('error', plain);
  } catch { plain(); }
}

const STAGES = {
  files: {
    script: 'backup-files.ps1',
    keepDays: true, // written into the manifest as the delete-by date
    timedOut: 'The file backup was still running after 24 hours, so TM Toolset stopped it. The copy on the NAS is not complete. Restart this PC (that also ends any copying that is still going on), then run the backup again: it carries on from what is already on the NAS.',
  },
  image: {
    script: 'backup-image.ps1',
    timedOut: 'The image was still being made after 24 hours, so TM Toolset stopped waiting. Windows Backup may still be writing it: leave the PC on, and check the Image folder on the NAS before relying on it.',
  },
};

async function savedTarget() {
  const t = await settings.getBackupForApi();
  if (!t.host || !t.share) {
    throw new Error('No backup target is set up yet — add your TrueNAS details first.');
  }
  const problem = settings.backupTargetProblem(t);
  if (problem) throw new Error(problem + ' Open “Edit target…” and save it again.');
  if (t.username && !t.password) throw new Error(NO_PASSWORD);
  return t;
}

// The name of a backup folder: the time the backup was started.
const STAMP = /^\d{4}-\d{2}-\d{2}_\d{6}$/;
function hasTicketNumber(job) { return !!sanitizeSegment(job && job.ticketNumber); }

// Which earlier file backup this run carries on from (the script's Continue
// argument): the exact folder the technician was told about, 'auto' for the
// newest one, or '' for a new backup. 'auto' needs a ticket number: without
// one, the job folder is only "job <date>", so a backup is only carried on from
// when the technician was shown which one it is.
function continueArg(job) {
  const v = String((job && job.continueFrom) || '');
  if (STAMP.test(v)) return v;
  if (v === 'auto' && hasTicketNumber(job)) return 'auto';
  return '';
}

// Is there already a file backup of this PC for this job on the NAS? Copies
// nothing. Returns { ok, found, stamp, startedAt, runCount, totalFiles,
// totalBytes, lastStatus }.
async function findPrevious(job) {
  const t = await savedTarget();
  const sub = buildSub(job && job.ticketNumber, job && job.customerName);
  return runPowerShellScript({
    scriptPath: script('backup-files.ps1'),
    timeoutMs: 90000,
    scriptArgs: namedArgs([['NasHost', t.host], ['Share', t.share], ['Base', t.base], ['Sub', sub], ['Probe', '1']]),
    env: credEnv(t.username, t.password),
  });
}

// The script says which backup folder it is writing to in a progress line, so
// a run that is stopped from here is still registered under that folder (and
// carried on from next time).
const FOLDER_LINE = /^Backup folder: (\d{4}-\d{2}-\d{2}_\d{6}) \((carrying on|new)/;

async function runStage(stage, job, onProgress) {
  const def = STAGES[stage];
  const t = await savedTarget();
  const sub = buildSub(job && job.ticketNumber, job && job.customerName);
  let child = null;
  let stopped = false;
  const seen = { stamp: '', resumed: false };
  const progress = (msg) => {
    const m = FOLDER_LINE.exec(String(msg || ''));
    if (m) { seen.stamp = m[1]; seen.resumed = m[2] === 'carrying on'; }
    if (onProgress) onProgress(msg);
  };
  const files = stage === 'files';
  const stopper = setTimeout(() => { stopped = true; killTree(child); }, limits.stageMs);
  try {
    return await runPowerShellScript({
      scriptPath: script(def.script),
      onProgress: progress,
      onChild: (c) => { child = c; },
      // Our own stop comes first; this later limit is only the fallback.
      timeoutMs: limits.stageMs + limits.graceMs,
      // SkipExtensions: the technician chose to leave browser extension folders
      // out because the PC may be infected. Continue: carry on from an earlier
      // backup of this PC. Gentle: one file at a time, no retries, for a
      // failing drive. (Files stage only.)
      scriptArgs: namedArgs([['NasHost', t.host], ['Share', t.share], ['Base', t.base], ['Sub', sub], ['KeepDays', def.keepDays ? t.keepDays : ''],
        ['SkipExtensions', (stage === 'files' && job && job.skipExtensions === true) ? '1' : ''],
        ['Continue', files ? continueArg(job) : ''],
        ['Gentle', (files && job && job.gentle === true) ? '1' : ''],
        // Infected: the backup is marked in its manifest as taken from a PC
        // that may be infected, so every stick's Stored backups list and
        // Restore files can say so. (Files stage only.)
        ['Infected', (files && job && job.infected === true) ? '1' : '']]),
      env: credEnv(t.username, t.password),
    });
  } catch (err) {
    if (!stopped && !/^Timed out/.test((err && err.message) || '')) {
      // PowerShell started but gave no answer that could be read (it was ended,
      // or crashed). It may already have copied files to the NAS, so main
      // registers the run with a delete-by date to be safe.
      if (err && typeof err === 'object' && !/^(Script not found|Could not start PowerShell)/.test(err.message || '')) {
        err.mayHaveWritten = true;
        // The folder it was writing to, so the run is registered under it and
        // the next run can carry on from it.
        err.stamp = seen.stamp;
        err.resumed = seen.resumed;
      }
      throw err;
    }
    // The script never reached its own clean-up, so the share is still
    // connected with the NAS account. The connection test removes any mapping
    // to the share on its way in and again on its way out.
    if (files) { try { await test(null); } catch { /* best effort */ } }
    const e = new Error(def.timedOut);
    e.timedOut = true;
    e.stamp = seen.stamp;
    e.resumed = seen.resumed;
    throw e;
  } finally {
    clearTimeout(stopper);
  }
}

function runFiles(job, onProgress) {
  return runStage('files', job, onProgress);
}

function runImage(job, onProgress) {
  return runStage('image', job, onProgress);
}

module.exports = { test, runFiles, runImage, findPrevious, continueArg, buildSub, sanitizeSegment, resolveTarget, savedTarget, credEnv, namedArgs, STAMP, _limits: limits };
