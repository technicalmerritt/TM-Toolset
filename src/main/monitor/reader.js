'use strict';
// Header monitor, tier 2: the one small hidden PowerShell reader
// (mon-sampler.ps1), modelled on the live GPU reader in gpu/gpu.js.
//
// Rules this file keeps:
//   - Never two readers. start() does nothing while one is running or starting,
//     and a replacement is only started once the old one has gone.
//   - stop() kills it and cancels any retry. Nothing is left running or waiting.
//   - If it dies it is started again after 5, 20 and 60 seconds. After that it
//     stays off until the monitor is switched off and on again (or the app is
//     restarted): the header then shows processor and memory only.
//   - It is not one of ps-runner's jobs, so it never counts as "a job is
//     running" and never holds the window open.
//
// Talking to it: the reader's stdin is not used (Windows PowerShell itself
// reads a redirected stdin, and would swallow the lines). Main listens on a
// named pipe with a random name instead; the reader connects and is sent
// "procs 1|0", "pause 1|0" and "own <pids>". Nothing the reader, or anyone
// else, writes to the pipe is read. If the pipe cannot be used the reader is
// simply restarted in the mode that is wanted.
//
//   createReader({ spawn, psPath, scriptPath, cwd, parentPid, onSample, onHardware, onChange, ... })
//     -> { start, stop, setProcs, setPaused, setOwnPids, check, status, hasChild, hasControl }

const nodeNet = require('node:net');
const nodeOs = require('node:os');
const nodePath = require('node:path');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');

const BACKOFF_MS = Object.freeze([5000, 20000, 60000]);
const HEALTHY_MS = 10 * 60 * 1000;    // after this long without trouble, the retry count starts again
const SILENT_MS = 30000;              // no line for this long: it is stuck, so it is stopped
const RESPAWN_WAIT_MS = 5000;
const CONTROL_WAIT_MS = 10000;
const MAX_LINE = 262144;

function createReader(opts) {
  const o = opts || {};
  const spawn = o.spawn;
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const setT = o.setTimeout || setTimeout;
  const clearT = o.clearTimeout || clearTimeout;
  const net = o.net === undefined ? nodeNet : o.net;        // null: no control pipe
  const platform = o.platform || process.platform;
  const backoff = Array.isArray(o.backoffMs) ? o.backoffMs : BACKOFF_MS;
  const call = (fn, a) => { if (typeof fn === 'function') { try { fn(a); } catch { /* a listener must never stop the reader */ } } };

  let wanted = false;
  let child = null;
  let starting = false;          // waiting for the pipe before the first spawn
  let epoch = 0;                 // goes up at every start and stop, so a late pipe answer is ignored
  let respawnAt = 0;             // a planned restart is waiting for the old reader to go
  let retryTimer = null;
  let attempts = 0;
  let dead = false;
  let startedAt = 0;
  let lastLineAt = 0;
  let gotSample = false;
  let hello = null;
  let hwDone = false;
  let spawnedProcs = false;
  let server = null;
  let serverReady = false;
  let sock = null;
  let pipeArg = '';
  const want = { procs: false, paused: false, own: [] };
  const planned = new WeakSet();

  function pipePath() {
    const id = 'tmmon-' + crypto.randomBytes(16).toString('hex');
    if (platform === 'win32') return { listen: '\\\\.\\pipe\\' + id, arg: id };
    const p = nodePath.join((o.tmpdir || nodeOs.tmpdir)(), id + '.sock');
    return { listen: p, arg: p };
  }

  function sendState() {
    if (!sock) return false;
    try {
      sock.write('procs ' + (want.procs ? 1 : 0) + '\npause ' + (want.paused ? 1 : 0) + '\nown ' + want.own.join(',') + '\n');
      return true;
    } catch { return false; }
  }

  function closeSock() {
    const s = sock;
    sock = null;
    if (s) { try { s.destroy(); } catch { /* gone */ } }
  }

  function openServer(done) {
    if (!net || server) { done(); return; }
    let finished = false;
    const finish = () => { if (!finished) { finished = true; done(); } };
    try {
      const p = pipePath();
      const srv = net.createServer((s) => {
        // One reader, one connection. Anything else that finds the pipe is turned away.
        if (sock || !child || srv !== server) { try { s.destroy(); } catch { /* gone */ } return; }
        sock = s;
        s.on('error', () => {});
        s.on('data', () => {});            // nothing sent to us is read
        s.on('close', () => { if (sock === s) sock = null; });
        sendState();
      });
      srv.on('error', () => {
        if (server === srv) { server = null; serverReady = false; pipeArg = ''; }
        try { srv.close(); } catch { /* not open */ }
        finish();
      });
      server = srv;
      srv.listen(p.listen, () => { if (server === srv) { serverReady = true; pipeArg = p.arg; } finish(); });
      if (typeof srv.unref === 'function') srv.unref();
    } catch {
      server = null; serverReady = false; pipeArg = '';
      finish();
    }
  }

  function closeServer() {
    const srv = server;
    server = null; serverReady = false; pipeArg = '';
    if (srv) { try { srv.close(); } catch { /* not open */ } }
  }

  function args() {
    const a = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', o.scriptPath,
      '-IntervalMs', String(o.intervalMs || 3000), '-ParentPid', String(o.parentPid || process.pid)];
    if (serverReady && pipeArg) a.push('-Pipe', pipeArg);
    if (want.own.length) a.push('-OwnPids', want.own.join(','));
    if (want.procs) a.push('-Procs');
    if (hwDone) a.push('-NoHardware');
    for (const x of Array.isArray(o.extraArgs) ? o.extraArgs : []) a.push(String(x));
    return a;
  }

  function onLine(line) {
    let kind = '';
    if (line.startsWith('@@SAMPLE@@')) kind = 'sample';
    else if (line.startsWith('@@HW@@')) kind = 'hw';
    else if (line.startsWith('@@HELLO@@')) kind = 'hello';
    else return;
    let obj = null;
    try { obj = JSON.parse(line.slice(line.indexOf('@@', 2) + 2)); } catch { return; }   // a cut-off line: skip it
    if (!obj || typeof obj !== 'object') return;
    lastLineAt = now();
    if (kind === 'sample') {
      const first = !gotSample;
      gotSample = true;
      call(o.onSample, obj);
      if (first) call(o.onChange);
    } else if (kind === 'hw') {
      hwDone = true;
      call(o.onHardware, obj);
    } else {
      hello = obj;
      if (!obj.ctl) noControl();
    }
  }

  // The reader could not use the pipe: put it in the wanted mode by restarting it.
  function noControl() {
    if (!child) return;
    if (want.paused) { stopChild(false); return; }
    if (spawnedProcs !== want.procs) restart();
  }

  function spawnNow() {
    if (!wanted || child || dead || want.paused) return;
    respawnAt = 0;
    let c;
    try {
      // Only stdout is piped: an undrained stderr pipe could fill and block the
      // reader, and its stdin must not be a pipe (see the top of this file).
      c = spawn(o.psPath, args(), { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], cwd: o.cwd || undefined });
    } catch { c = null; }
    if (!c) { died(); return; }
    child = c;
    startedAt = now();
    lastLineAt = startedAt;
    gotSample = false;
    hello = null;
    spawnedProcs = want.procs;
    const decoder = new StringDecoder('utf8');
    let buf = '';
    if (c.stdout && typeof c.stdout.on === 'function') {
      c.stdout.on('data', (d) => {
        if (c !== child) return;
        buf += decoder.write(d);
        if (buf.length > MAX_LINE && buf.indexOf('\n') < 0) buf = '';
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          try { onLine(line); } catch { /* one bad line never stops the reader */ }
        }
      });
      c.stdout.on('error', () => {});
    }
    c.on('error', () => gone(c));
    c.on('exit', () => gone(c));
    call(o.onChange);
  }

  function gone(c) {
    if (c !== child) return;
    child = null;
    closeSock();
    if (!wanted) return;
    if (planned.has(c)) {
      if (respawnAt) spawnNow();
      else call(o.onChange);
      return;
    }
    died();
  }

  function died() {
    if (!wanted) return;
    if (gotSample && now() - startedAt >= HEALTHY_MS) attempts = 0;
    gotSample = false;
    attempts++;
    if (attempts > backoff.length) {
      dead = true;
      call(o.onChange);
      return;
    }
    if (retryTimer) clearT(retryTimer);
    retryTimer = setT(() => { retryTimer = null; spawnNow(); }, backoff[attempts - 1]);
    if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref();
    call(o.onChange);
  }

  // Stop the running reader on purpose. With again, a new one follows once it has gone.
  function stopChild(again) {
    const c = child;
    respawnAt = again ? now() : 0;
    if (!c) { if (again) spawnNow(); return; }
    planned.add(c);
    closeSock();
    try { c.kill(); } catch { /* already gone */ }
  }
  function restart() { stopChild(true); }

  return {
    start() {
      if (wanted) return;
      wanted = true;
      dead = false;
      attempts = 0;
      const run = ++epoch;
      starting = true;
      openServer(() => { if (run !== epoch) return; starting = false; if (wanted) spawnNow(); });
    },
    stop() {
      epoch++;
      starting = false;
      wanted = false;
      dead = false;
      attempts = 0;
      respawnAt = 0;
      hello = null;
      if (retryTimer) { clearT(retryTimer); retryTimer = null; }
      const c = child;
      child = null;
      closeSock();
      if (c) { planned.add(c); try { c.kill(); } catch { /* already gone */ } }
      closeServer();
    },
    // The program list is read only while this is on.
    setProcs(on) {
      want.procs = !!on;
      if (!child) return;
      if (sendState()) return;
      if (hello && !hello.ctl && spawnedProcs !== want.procs) restart();
    },
    // Paused: the reader takes no readings. Without the pipe it is closed, and
    // started again when the pause ends.
    setPaused(on) {
      want.paused = !!on;
      if (want.paused) {
        if (child && !sendState() && hello && !hello.ctl) stopChild(false);
        return;
      }
      if (child) { sendState(); lastLineAt = now(); return; }
      if (wanted && !starting && !retryTimer && !dead) spawnNow();
    },
    // The app's own process ids, so the reader can add them up as "TM Toolset".
    setOwnPids(list) {
      const next = [];
      for (const p of Array.isArray(list) ? list : []) {
        if (Number.isInteger(p) && p > 0 && p < 4294967296 && next.length < 64) next.push(p);
      }
      if (next.join(',') === want.own.join(',')) return;
      want.own = next;
      if (child) sendState();
    },
    // Called on the monitor's own tick: no timer of its own.
    check() {
      const t = now();
      if (respawnAt && !child && t - respawnAt > RESPAWN_WAIT_MS) { spawnNow(); return; }
      // The old reader was stopped 5 seconds ago and has not said it has gone: carry on.
      if (respawnAt && child && planned.has(child) && t - respawnAt > RESPAWN_WAIT_MS) { child = null; closeSock(); spawnNow(); return; }
      if (!child || want.paused || planned.has(child)) return;
      // It said it had the pipe, but nothing ever connected here: carry on without.
      if (hello && hello.ctl && !sock && t - startedAt > CONTROL_WAIT_MS) { hello = { ctl: false }; noControl(); if (!child || planned.has(child)) return; }
      if (t - Math.max(lastLineAt, startedAt) > SILENT_MS) {
        const c = child;
        try { c.kill(); } catch { /* already gone */ }
        gone(c);
      }
    },
    status() {
      if (!wanted) return 'stopped';
      if (dead) return 'dead';
      if (child) return gotSample ? 'running' : 'starting';
      if (retryTimer) return 'waiting';
      if (want.paused) return 'paused';
      return 'starting';
    },
    hasChild: () => !!child,
    hasControl: () => !!sock,
    attempts: () => attempts,
  };
}

module.exports = { createReader, BACKOFF_MS, SILENT_MS, HEALTHY_MS };
