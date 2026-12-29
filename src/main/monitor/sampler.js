'use strict';
// Header monitor, tier 1: readings taken inside the app itself. No program is
// started. Pure apart from the `os` module handed in.
//
//   createHostSampler({ os })  -> { info(), read() }
//   ownUse(metrics)            -> { cpuPct, memBytes, processes, pids } from app.getAppMetrics()
//   cpuNames(model)            -> { full, short } for the chip and the hover card
//   uptimeText(seconds)        -> "3 days 4 hours"

const nodeOs = require('node:os');

const SHORT_MAX = 14;   // characters of processor name the chip has room for

function totals(cpus) {
  // On Windows libuv gives sys = kernel time less idle, with irq already inside
  // sys. So busy = user + sys, and the whole is busy + idle (nice is 0 there).
  let idle = 0;
  let busy = 0;
  for (const c of cpus) {
    const t = (c && c.times) || {};
    idle += Number(t.idle) || 0;
    busy += (Number(t.user) || 0) + (Number(t.sys) || 0) + (Number(t.nice) || 0);
  }
  return { idle, busy, n: cpus.length };
}

function createHostSampler(deps) {
  const o = (deps && deps.os) || nodeOs;
  let last = null;
  return {
    // Fixed facts. Cheap, but there is no reason to ask more than once a run.
    info() {
      let cpus = [];
      try { cpus = o.cpus() || []; } catch { cpus = []; }
      let total = 0;
      try { total = Number(o.totalmem()) || 0; } catch { total = 0; }
      return {
        cpuModel: cpus.length ? String((cpus[0] && cpus[0].model) || '').replace(/\s+/g, ' ').trim() : '',
        threads: cpus.length,
        memTotalBytes: total,
      };
    },
    // One reading. cpuPct is null on the first call and whenever the two
    // readings cannot be compared (the number of threads changed, a counter
    // went backwards).
    read() {
      let cpuPct = null;
      try {
        const now = totals(o.cpus() || []);
        if (last && last.n === now.n && now.n > 0) {
          const dIdle = now.idle - last.idle;
          const dBusy = now.busy - last.busy;
          const all = dIdle + dBusy;
          if (all > 0 && dIdle >= 0 && dBusy >= 0) cpuPct = Math.min(100, Math.max(0, (dBusy / all) * 100));
        }
        last = now;
      } catch { last = null; }
      let total = 0;
      let free = 0;
      try { total = Number(o.totalmem()) || 0; free = Number(o.freemem()) || 0; } catch { total = 0; free = 0; }
      // On Windows freemem() is what Task Manager calls Available.
      const avail = Math.min(total, Math.max(0, free));
      return {
        cpuPct,
        memTotalBytes: total,
        memAvailBytes: avail,
        memUsedBytes: Math.max(0, total - avail),
        memPct: total > 0 ? ((total - avail) / total) * 100 : null,
      };
    },
    reset() { last = null; },
  };
}

// The app's own use, from Electron's app.getAppMetrics(): one entry for each
// of its processes. Electron already divides the processor figure by the
// number of threads, so adding the entries up gives a share of the whole
// processor. Memory (both figures arrive in KB): Electron's "private" figure on
// Windows is memory asked for, which can be well above what is in memory now,
// so the smaller of that and the working set is used. That is the nearest this
// can get to the "in memory now" figure the panel's list and Task Manager show.
// A rough count: the panel's list is exact.
function ownUse(metrics) {
  let cpu = 0;
  let kb = 0;
  let n = 0;
  const pids = [];
  for (const m of Array.isArray(metrics) ? metrics : []) {
    if (!m || typeof m !== 'object') continue;
    n++;
    const c = m.cpu && Number(m.cpu.percentCPUUsage);
    if (Number.isFinite(c) && c > 0) cpu += c;
    const mem = m.memory || {};
    const priv = Number(mem.privateBytes);
    const ws = Number(mem.workingSetSize);
    const hasPriv = Number.isFinite(priv) && priv > 0;
    const hasWs = Number.isFinite(ws) && ws > 0;
    if (hasPriv && hasWs) kb += Math.min(priv, ws);
    else if (hasPriv) kb += priv;
    else if (hasWs) kb += ws;
    const pid = Number(m.pid);
    if (Number.isInteger(pid) && pid > 0 && pid < 4294967296 && pids.length < 64) pids.push(pid);
  }
  return { cpuPct: Math.min(100, cpu), memBytes: kb * 1024, processes: n, pids };
}

// "Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz" -> full "Intel Core i5-8250U",
// short "i5-8250U". The short name is cut by rule; a name the rule does not
// know is shortened with an ellipsis. The full name is always available.
function cpuNames(model) {
  let full = String(model == null ? '' : model)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\((R|TM|C)\)/gi, ' ')
    .replace(/[\u00ae\u2122\u00a9]/g, ' ')
    .replace(/@.*$/, ' ')
    .replace(/\b\d+(st|nd|rd|th) Gen\b/i, ' ')
    .replace(/\bwith\b.*$/i, ' ')                       // "with Radeon Graphics"
    .replace(/\b\d+-Core\b/gi, ' ')
    .replace(/\b(Dual|Quad|Six|Eight|Twelve|Sixteen)-Core\b/gi, ' ')
    .replace(/\b(CPU|Processor|APU|Mobile|Technology)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (full.length > 60) full = full.slice(0, 59).trimEnd() + '\u2026';
  let short = full;
  const core = /\b(i[3579]-\w+|Ultra \d \w+|Core \d \w+)\b/i.exec(full);       // Intel Core families
  const ryzen = /\b(Ryzen(?: \d| Threadripper| AI \d)?(?: PRO)? \w+)\b/i.exec(full);
  if (core) short = core[1];
  else if (ryzen) short = ryzen[1];
  else short = full.replace(/^(Intel|AMD|Qualcomm|Genuine Intel|GenuineIntel|AuthenticAMD)\s+/i, '');
  if (short.length > SHORT_MAX) short = short.slice(0, SHORT_MAX - 1).trimEnd() + '\u2026';
  return { full, short };
}

// "3 days 4 hours", "5 hours 12 minutes", "2 minutes", "less than a minute".
function uptimeText(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '';
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const mins = Math.floor(s / 60);
  if (mins < 1) return 'less than a minute';
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days >= 1) return plural(days, 'day') + (hours % 24 ? ' ' + plural(hours % 24, 'hour') : '');
  if (hours >= 1) return plural(hours, 'hour') + (mins % 60 ? ' ' + plural(mins % 60, 'minute') : '');
  return plural(mins, 'minute');
}

module.exports = { createHostSampler, ownUse, cpuNames, uptimeText, SHORT_MAX };
