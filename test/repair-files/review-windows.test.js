'use strict';

// Adversarial review of Repair Windows files, lens "correctness against real
// Windows". Runs test/repair-files/ps/cases-review-windows.ps1 through the same
// stubbed harness as engine.test.js (PowerShell 7). Every check in it feeds the
// engine text in the shape Microsoft documents for DISM, CBS.log and SFC; a
// failing check is a review finding, not a flaky test. Nothing here proves
// anything about Windows PowerShell 5.1 or the real tools: that is the bench.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const ENGINE = path.join(ROOT, 'src', 'main', 'bootrepair', 'bootrepair.ps1');
const HARNESS = path.join(__dirname, 'ps', 'harness.ps1');
const FILE = 'cases-review-windows.ps1';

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

if (!PWSH) {
  test(FILE, { skip: 'PowerShell 7 (pwsh) was not found: set TM_TEST_PWSH to its path' }, () => {});
} else {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-rwf-rv-'));
  let results = null; let stderr = ''; let status = null;
  try {
    const r = spawnSync(PWSH, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', HARNESS, '-Engine', ENGINE, '-Work', work, '-Cases', FILE], {
      encoding: 'utf8', timeout: 600000, maxBuffer: 64 * 1024 * 1024,
      env: Object.assign({}, process.env, { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: process.env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT || '1' }),
    });
    status = r.status; stderr = String(r.stderr || '');
    const lines = String(r.stdout || '').trim().split(/\r?\n/);
    try { results = JSON.parse(lines[lines.length - 1]); } catch (_) { results = null; }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  test(FILE + ': the harness ran and reported', () => {
    assert.ok(Array.isArray(results), 'no JSON from the harness (exit ' + status + '): ' + stderr.slice(-1500));
  });
  for (const c of (Array.isArray(results) ? results : [])) {
    if (!/^review: /.test(String(c.name))) continue;
    test(FILE + ': ' + c.name, () => { assert.ok(c.ok === true, c.info || 'failed'); });
  }
}
