'use strict';

// Shared, robust PowerShell-script runner used by both the scanner and the
// information collectors. Fixes the Windows hang where a child's output pipe
// stays open after the process exits (so 'close' never fires): we finalise on
// 'exit' after a short grace period as well. A hard timeout always resolves the
// promise and reports which step it stalled on.

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

let _psPath = null;
function powershellPath() {
  // Memoized: the resolved path never changes within a run, so avoid an
  // fs.existsSync() on every single PowerShell invocation.
  if (_psPath) return _psPath;
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (fs.existsSync(full)) {
      _psPath = full;
      return _psPath;
    }
  } catch {
    /* ignore */
  }
  // Never fall back to the bare name: Node looks in the current folder before
  // PATH, and this app runs as administrator. A wrong path fails cleanly instead.
  _psPath = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  return _psPath;
}

// The System32 folder, or '' when it is not there (never the case on Windows).
function systemFolder() {
  const dir = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32');
  try {
    return fs.statSync(dir).isDirectory() ? dir : '';
  } catch {
    return '';
  }
}

// powershell.exe cannot read a file inside the packed app.asar archive. Packaged builds
// keep the scripts unpacked beside it (asarUnpack), so point at that copy instead.
function unpackedScript(p) {
  if (!p || !/app\.asar[\\/]/i.test(p)) return p;
  const u = p.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  return fs.existsSync(u) ? u : p;
}

// How many scripts are running right now. Main asks before the window is closed
// or an update is installed while this is above zero.
let _active = 0;
function activeCount() { return _active; }

// Stop a child and every program it started. child.kill() on Windows ends only
// that one process, so anything it launched (DISM, chkdsk, an installer) would
// carry on unseen. taskkill /T walks the tree, and it has to run while the
// parent is still alive, so child.kill() only follows once taskkill is done.
function killTree(child) {
  if (!child) return;
  const plain = () => { try { child.kill(); } catch { /* already gone */ } };
  if (process.platform !== 'win32' || !child.pid || child.exitCode !== null) { plain(); return; }
  try {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const tk = spawn(path.join(root, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    tk.on('error', plain);
    tk.on('exit', plain);
  } catch { plain(); }
}

function runPowerShellScript(opts) {
  const { onProgress, onChild, timeoutMs = 120000, scriptArgs, env } = opts || {};
  const scriptPath = unpackedScript(opts && opts.scriptPath);
  return new Promise((resolve, reject) => {
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      reject(new Error('Script not found: ' + scriptPath));
      return;
    }
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
    if (Array.isArray(scriptArgs)) {
      for (const a of scriptArgs) args.push(String(a));
    }

    let child;
    try {
      // `env`, when given, carries per-run values (e.g. a NAS password) that must
      // be passed OFF the command line. Merge it over the inherited environment so
      // the child keeps PATH/SystemRoot etc. Never logged.
      const spawnOpts = { windowsHide: true };
      // Start in System32, not wherever the app was launched from: scripts that call
      // a Windows tool through cmd.exe would otherwise look in that folder first.
      const sys32 = systemFolder();
      if (sys32) spawnOpts.cwd = sys32;
      if (env && typeof env === 'object') spawnOpts.env = Object.assign({}, process.env, env);
      child = spawn(powershellPath(), args, spawnOpts);
    } catch (e) {
      reject(new Error('Could not start PowerShell: ' + e.message));
      return;
    }
    _active++;
    if (onChild) {
      try { onChild(child); } catch { /* ignore */ }
    }

    let out = '';
    let stderrBuf = '';
    const errLines = [];
    let lastStep = '';
    let done = false;
    let graceTimer = null;

    const timer = setTimeout(() => {
      killTree(child);
      settle(() => reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s` + (lastStep ? ` (stalled while: ${lastStep})` : '') + '.')));
    }, timeoutMs);

    function settle(fn) {
      if (done) return;
      done = true;
      _active = Math.max(0, _active - 1);
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      fn();
    }

    function handleLine(line) {
      if (!line) return;
      if (line.startsWith('@@STEP@@')) {
        lastStep = line.slice(8).trim();
        if (onProgress) onProgress(lastStep);
      } else if (line.startsWith('@@FATAL@@')) {
        errLines.push(line.slice(9).trim());
      } else {
        errLines.push(line);
      }
    }

    function finalize(code) {
      if (stderrBuf) {
        handleLine(stderrBuf.replace(/\r$/, ''));
        stderrBuf = '';
      }
      const start = out.indexOf('{');
      const end = out.lastIndexOf('}');
      if (start < 0 || end <= start) {
        settle(() => reject(new Error(errLines.join('\n').trim() || `No data returned (exit code ${code}; last step: ${lastStep || 'n/a'}).`)));
        return;
      }
      let data;
      try {
        data = JSON.parse(out.slice(start, end + 1));
      } catch (e) {
        // Surface the exact region so a malformed value is diagnosable.
        let extra = '';
        const mp = /position (\d+)/.exec(e.message || '');
        if (mp) {
          const p = start + Number(mp[1]);
          extra = '  ←near: ' + JSON.stringify(out.slice(Math.max(0, p - 70), p + 30));
        }
        settle(() => reject(new Error('Could not read data: ' + e.message + extra)));
        return;
      }
      settle(() => resolve(data));
    }

    // Decode as a stream, so a character whose bytes arrive in two chunks (an
    // accented file or folder name, say) is put back together, not garbled.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => {
      stderrBuf += d;
      let i;
      while ((i = stderrBuf.indexOf('\n')) >= 0) {
        handleLine(stderrBuf.slice(0, i).replace(/\r$/, ''));
        stderrBuf = stderrBuf.slice(i + 1);
      }
    });
    child.on('error', (e) => settle(() => reject(new Error('Could not start PowerShell: ' + e.message))));
    child.on('close', (code) => finalize(code));
    // Fallback: if stdio pipes stay open after the process exits, finalise anyway.
    child.on('exit', (code) => {
      if (done) return;
      graceTimer = setTimeout(() => finalize(code), 1200);
    });
  });
}

module.exports = { runPowerShellScript, powershellPath, systemFolder, activeCount, killTree };
