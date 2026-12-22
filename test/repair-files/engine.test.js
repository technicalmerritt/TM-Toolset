'use strict';

// Repair Windows files: the engine (-Mode repairfiles in bootrepair.ps1) run in
// PowerShell 7 against a stubbed world. Nothing here mounts an ISO, starts DISM
// or SFC, or touches a disk: test/repair-files/ps/world.ps1 replaces every
// wrapper, and each case file reports its own checks, one node test each.
//
// Needs pwsh 7: the path in TM_TEST_PWSH, or pwsh on PATH. Without it the
// tests are skipped (and say so). These tests do not run on Windows PowerShell
// 5.1 and prove nothing about the real Windows tools: that is the bench run.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const ENGINE = path.join(ROOT, 'src', 'main', 'bootrepair', 'bootrepair.ps1');
const HARNESS = path.join(__dirname, 'ps', 'harness.ps1');
const CASES = ['cases-flow.ps1', 'cases-units.ps1'];

function findPwsh() {
  const tries = [];
  if (process.env.TM_TEST_PWSH) tries.push(process.env.TM_TEST_PWSH);
  tries.push('pwsh');
  for (const exe of tries) {
    try {
      const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 60000 });
      if (r.status === 0 && Number(String(r.stdout).trim()) >= 7) return exe;
    } catch (_) { /* not there */ }
  }
  return null;
}
const PWSH = findPwsh();
const SKIP = PWSH ? false : 'PowerShell 7 (pwsh) was not found: set TM_TEST_PWSH to its path to run the stubbed engine tests';

function runCases(file) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-rwf-'));
  try {
    const r = spawnSync(PWSH, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', HARNESS, '-Engine', ENGINE, '-Work', work, '-Cases', file], {
      encoding: 'utf8', timeout: 600000, maxBuffer: 64 * 1024 * 1024,
      env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: process.env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT || '1' }),
    });
    const lines = String(r.stdout || '').trim().split(/\r?\n/);
    let results = null;
    try { results = JSON.parse(lines[lines.length - 1]); } catch (_) { results = null; }
    return { status: r.status, stderr: String(r.stderr || ''), results };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

for (const file of CASES) {
  if (SKIP) { test(file, { skip: SKIP }, () => {}); continue; }
  const run = runCases(file);
  test(file + ': the harness ran and reported', () => {
    assert.ok(Array.isArray(run.results), 'no JSON from the harness (exit ' + run.status + '): ' + run.stderr.slice(-1500));
    assert.ok(run.results.length > 50, 'too few checks: ' + run.results.length);
  });
  if (!Array.isArray(run.results)) continue;
  const seen = new Map();
  for (const c of run.results) {
    let name = String(c.name);
    const n = (seen.get(name) || 0) + 1; seen.set(name, n);
    if (n > 1) name += ' (' + n + ')';
    test(file + ': ' + name, () => { assert.ok(c.ok === true, c.info || 'failed'); });
  }
}
