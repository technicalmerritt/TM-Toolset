'use strict';

// The load for the Thermals load test (see load.js). Runs in its own Electron
// utility process, started and killed by main. One busy loop per logical
// core, at below-normal priority so Windows and the app stay responsive.
// Writes nothing to disk, changes no settings, uses no network. Exits by
// itself after 200 s even if main never stops it.
const os = require('node:os');
const { Worker } = require('node:worker_threads');

const SELF_LIMIT_MS = 200000;
const LOOP = 'let x = 0; for (;;) { for (let i = 0; i < 1e6; i++) x = Math.sqrt(x + i) * 1.0000001; if (x < 0) break; }';

try { os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }

const cores = Math.max(1, Math.min(256, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length));
const workers = [];
for (let i = 0; i < cores; i++) {
  try { workers.push(new Worker(LOOP, { eval: true })); } catch { /* fewer threads is still a load */ }
}

function end() {
  for (const w of workers) { try { w.terminate(); } catch { /* ignore */ } }
  process.exit(0);
}
setTimeout(end, SELF_LIMIT_MS);
try { if (process.parentPort) process.parentPort.on('message', (e) => { if (e && e.data === 'stop') end(); }); } catch { /* ignore */ }
