'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { runPowerShellScript, powershellPath } = require('../ps-runner');

// Reads graphics adapter(s), CPU name, and live NVIDIA sensors (when present).
// READ-ONLY — makes no changes to the machine.
function readGpu(onProgress) {
  return runPowerShellScript({
    scriptPath: path.join(__dirname, 'collect-gpu.ps1'),
    onProgress,
    timeoutMs: 60000,
  });
}

// ---- Phase 2: live sensor streaming -------------------------------------
// A single long-running PowerShell process (collect-gpu-live.ps1) emits one
// compact JSON line per tick, prefixed with @@SAMPLE@@. We read stdout
// line-by-line and forward each parsed sample via onSample. Only ONE live
// process runs at a time; starting a new one stops the old. READ-ONLY.

let liveChild = null;

function stopGpuLive() {
  if (liveChild) {
    const c = liveChild;
    liveChild = null;
    try { c.kill(); } catch { /* ignore */ }
  }
}

// Start live monitoring. opts: { intervalMs, onSample(sample), onError(msg) }.
// Returns the child process, or null if it couldn't be spawned.
function startGpuLive(opts) {
  const { intervalMs = 2000, onSample, onError } = opts || {};
  stopGpuLive(); // never run two
  const scriptPath = path.join(__dirname, 'collect-gpu-live.ps1');
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath, String(Math.max(1000, intervalMs | 0)),
  ];
  let child;
  try {
    // Only stdout is piped. An undrained stderr pipe could fill and block the
    // child mid-run, and it needs no stdin.
    child = spawn(powershellPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    if (onError) { try { onError((e && e.message) || String(e)); } catch { /* ignore */ } }
    return null;
  }
  liveChild = child;

  // StringDecoder keeps a multi-byte character intact if it straddles two chunks.
  const decoder = new StringDecoder('utf8');
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += decoder.write(d);
    // A line is ~300 bytes. If no newline ever arrives something is badly wrong —
    // drop the buffer rather than let it grow without bound.
    if (buf.length > 65536 && buf.indexOf('\n') < 0) buf = '';
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.startsWith('@@SAMPLE@@')) {
        let obj = null;
        try { obj = JSON.parse(line.slice(10)); } catch { /* partial/garbled line — skip */ }
        if (obj && onSample) { try { onSample(obj); } catch { /* ignore */ } }
      }
    }
  });
  child.on('error', (e) => {
    if (onError) { try { onError((e && e.message) || String(e)); } catch { /* ignore */ } }
  });
  child.on('exit', () => { if (liveChild === child) liveChild = null; });
  return child;
}

module.exports = { readGpu, startGpuLive, stopGpuLive };
