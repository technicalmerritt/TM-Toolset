'use strict';

// One-click workshop backup — main-process orchestration.
//
// Drives the two backup stages against the shop's TrueNAS SMB share:
//   • Stage 1 (files)  — backup-files.ps1 (robocopy of user data)
//   • Stage 2 (image)  — backup-image.ps1 (wbadmin all-critical image)
// plus a connectivity/writability test (test-target.ps1).
//
// SECURITY: the NAS password is passed to PowerShell via an environment
// variable (TM_BK_PASS), never on the command line, and is never logged here.
// The host/share/base/subfolder are passed as ordinary script args.

const path = require('node:path');
const { runPowerShellScript } = require('../ps-runner');
const settings = require('../settings');

const HOURS6 = 6 * 60 * 60 * 1000;

function script(name) {
  return path.join(__dirname, name);
}

// Strip characters Windows forbids in a path segment, collapse whitespace, and
// trim trailing dots/spaces (also illegal). Keeps spaces, hyphens, en dashes.
function sanitizeSegment(s) {
  return String(s == null ? '' : s)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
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

// Resolve the effective target: anything the renderer passes explicitly wins,
// otherwise fall back to the saved target. A blank password always falls back
// to the saved one (so the tech can test without re-typing it).
async function resolveTarget(target) {
  const saved = await settings.getBackupForApi();
  target = target || {};
  return {
    host: target.host || saved.host || '',
    share: target.share || saved.share || '',
    base: (target.base != null && target.base !== '') ? target.base : (saved.base || ''),
    username: (target.username != null && target.username !== '') ? target.username : (saved.username || ''),
    password: (target.password != null && target.password !== '') ? target.password : (saved.password || ''),
  };
}

// Test a target (reachable / writable / free space). Uses the saved target when
// the renderer doesn't supply one.
async function test(target, onProgress) {
  const t = await resolveTarget(target);
  if (!t.host || !t.share) {
    return { ok: false, reachable: false, writable: false, error: 'Enter the NAS host and share first.' };
  }
  return runPowerShellScript({
    scriptPath: script('test-target.ps1'),
    onProgress,
    timeoutMs: 60000,
    scriptArgs: [t.host, t.share, t.base || ''],
    env: credEnv(t.username, t.password),
  });
}

async function runStage(scriptName, timeoutMs, job, onProgress) {
  const t = await settings.getBackupForApi();
  if (!t.host || !t.share) {
    throw new Error('No backup target is set up yet — add your TrueNAS details first.');
  }
  const sub = buildSub(job && job.ticketNumber, job && job.customerName);
  return runPowerShellScript({
    scriptPath: script(scriptName),
    onProgress,
    timeoutMs,
    scriptArgs: [t.host, t.share, t.base || '', sub],
    env: credEnv(t.username, t.password),
  });
}

function runFiles(job, onProgress) {
  return runStage('backup-files.ps1', HOURS6, job, onProgress);
}

function runImage(job, onProgress) {
  return runStage('backup-image.ps1', HOURS6, job, onProgress);
}

module.exports = { test, runFiles, runImage, buildSub, sanitizeSegment };
