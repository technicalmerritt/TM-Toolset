'use strict';
// Shared stand-ins for the Low-spec PC tests.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const LS = path.join(ROOT, 'src', 'main', 'lowspec');
const SCRIPT = path.join(LS, 'lowspec.ps1');
const FAKE = path.join(__dirname, 'fake-windows.ps1');
const PWSH = process.env.TM_TEST_PWSH || '';
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OFF = '030000000000000000000000';

// Private details that must never reach a record, the stick or a log.
const PLANTED = Object.freeze({
  account: 'alex.rowan',
  person: 'Alex Rowan',
  pc: 'DESKTOP-7Q2K',
  ticket: '48213',
  path: 'C:\\Users\\alex.rowan\\AppData\\Roaming\\Spotify\\Spotify.exe',
});

// Every temporary folder a test process makes is removed when that process
// ends: only the folders this process made itself (their own paths, as
// mkdtemp handed them back), with a synchronous remove, which is all an
// 'exit' handler may do. A test that wants a folder gone sooner still removes it.
const MADE = [];
let sweeping = false;
function made(dir) {
  MADE.push(dir);
  if (!sweeping) {
    sweeping = true;
    process.on('exit', () => { for (const d of MADE) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* left behind: nothing depends on it */ } } });
  }
  return dir;
}
function tmpDir() { return made(fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ls-'))); }

// Run a piece of PowerShell with lowspec.ps1's functions and the made-up
// Windows loaded. The body ends with Out-Test <object>. -> that object.
function runPs(body, opts) {
  const dir = (opts && opts.dir) || tmpDir();
  const file = path.join(dir, 'case-' + Math.random().toString(16).slice(2) + '.ps1');
  const text = [
    "$ErrorActionPreference = 'Stop'",
    ". '" + SCRIPT + "' -LoadOnly",
    ". '" + FAKE + "'",
    body,
  ].join('\n');
  fs.writeFileSync(file, text);
  const recDir = (opts && opts.recDir) || path.join(dir, 'records');
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', file], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { TM_LS_TEST_DIR: recDir, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' }),
    // The longest case (every setting from every state, in undo.test.js) takes 50 to 65 seconds
    // on the build machine when it is busy: the limit is there to stop a hung script, not to time one.
    timeout: 110000,
  });
  const line = String(r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('@@OUT@@')).pop();
  if (!line) throw new Error('PowerShell gave no result.\nstdout: ' + r.stdout + '\nstderr: ' + r.stderr);
  return { out: JSON.parse(line.slice(7)), dir, recDir, stderr: r.stderr };
}

// A clock and timers the test moves by hand.
function fakeClock(start) {
  let t = start || Date.UTC(2026, 11, 29, 10, 0, 0);
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setInterval(fn, ms) { const id = ++seq; timers.set(id, { fn, ms, at: t + ms, every: true }); return id; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, ms, at: t + ms, every: false }); return id; },
    clearTimeout(id) { timers.delete(id); },
    count: () => timers.size,
    // Move the clock forward, running every timer that falls due, in order.
    async advance(ms, each) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, tm] of timers) if (tm.at <= end && (!next || tm.at < next.tm.at)) next = { id, tm };
        if (!next) break;
        t = next.tm.at;
        if (next.tm.every) next.tm.at += next.tm.ms; else timers.delete(next.id);
        if (each) each(t);
        await next.tm.fn();
        await Promise.resolve();
      }
      t = end;
    },
  };
}

module.exports = { ROOT, LS, SCRIPT, FAKE, PWSH, SID, OFF, PLANTED, tmpDir, made, runPs, fakeClock };
