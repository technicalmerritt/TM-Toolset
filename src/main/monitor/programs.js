'use strict';
// Header monitor: what the background reader sends is read here, one named
// field at a time. Anything else on a line is dropped, so a field added to the
// reader later (or planted in its output) never reaches the page or Ask Claude.
//
//   cleanSample(raw)     one @@SAMPLE@@ line
//   cleanHardware(raw)   the one-off @@HW@@ line
//   toRows(procs)        one row per program: processes with the same file name added together
//   smooth(history, rows) processor share averaged over the last ticks
//   panelLists(judged, o) the two lists the panel draws
//   askRows(judged)      the ten rows Ask Claude may be sent
//
// Never kept: window titles, command lines, account names, file paths, adapter
// names, addresses, volume labels, process ids.

const known = require('./known');
const { MIB, mbText } = require('./rules');

const MAX_ROWS = 60;
const LIST_ROWS = 5;         // programs in each list, plus TM Toolset itself
const ASK_ROWS = 10;
const SMOOTH_TICKS = 10;     // about 30 seconds
const WHERE = Object.freeze({ windows: 'Windows', programs: 'Programs', programdata: 'ProgramData', user: 'a user folder', other: 'somewhere else' });

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const listOf = (v) => (Array.isArray(v) ? v : isObj(v) ? [v] : []);
const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : null);
const int = (v, max) => { const n = num(v, max); return n === null ? null : Math.round(n); };
const round1 = (v) => Math.round(v * 10) / 10;

// One line of plain text: control characters out, spaces closed up, cut to max.
function text(v, max) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : s;
}
// A file name only. If a path ever arrives, everything up to the last
// separator is thrown away.
function fileName(v) {
  let s = text(v, 400);
  const cut = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'), s.lastIndexOf(':'));
  if (cut >= 0) s = s.slice(cut + 1).trim();
  return text(s, 64);
}
// What the file says it is, first 60 characters. Dropped when it looks like a path.
function description(v) {
  const s = text(v, 60);
  return /[A-Za-z]:[\\/]|\\\\|[\\/]Users[\\/]/i.test(s) ? '' : s;
}

function cleanSample(raw) {
  if (!isObj(raw)) return null;
  const out = { net: null, disks: [], mem: { commitPct: null, pagefilePct: null, commitBytes: null, commitLimitBytes: null }, irqPct: null, self: null, procs: null };
  if (isObj(raw.net)) {
    const rx = num(raw.net.rx, 1e12);
    const tx = num(raw.net.tx, 1e12);
    if (rx !== null && tx !== null) out.net = { rxBytesSec: rx, txBytesSec: tx };
  }
  for (const d of listOf(raw.disks).slice(0, 16)) {
    if (!isObj(d)) continue;
    const a = num(d.a, 100);
    const n = int(d.n, 999);
    if (a === null || n === null) continue;
    const letters = [];
    for (const l of Array.isArray(d.l) ? d.l : (typeof d.l === 'string' ? [d.l] : [])) {
      if (typeof l === 'string' && /^[A-Za-z]:$/.test(l) && letters.length < 4) letters.push(l.toUpperCase());
    }
    out.disks.push({ n, letters, pct: a });
  }
  if (isObj(raw.mem)) {
    out.mem = { commitPct: num(raw.mem.cp, 100), pagefilePct: num(raw.mem.pf, 100), commitBytes: num(raw.mem.cb, 1e15), commitLimitBytes: num(raw.mem.cl, 1e15) };
  }
  out.irqPct = num(raw.irq, 100);
  if (isObj(raw.self)) {
    const cpu = num(raw.self.cpu, 1e12);
    const ws = num(raw.self.ws, 1e6);
    if (cpu !== null || ws !== null) out.self = { cpuMs: cpu, wsMB: ws };
  }
  if (isObj(raw.procs)) out.procs = cleanProcs(raw.procs);
  return out;
}

function cleanProcs(p) {
  const rows = [];
  for (const r of listOf(p.rows).slice(0, MAX_ROWS)) {
    if (!isObj(r)) continue;
    // x: the file's own name, when the reader could look it up. n: the name
    // Windows' process counters use, which has no ".exe".
    let exe = fileName(r.x);
    if (!exe) {
      exe = fileName(r.n);
      if (exe && r.k !== 's' && r.k !== 'c' && !known.PSEUDO.includes(exe.toLowerCase()) && !/\.exe$/i.test(exe)) exe = text(exe, 60) + '.exe';
    }
    if (!exe) continue;
    rows.push({
      exe,
      kind: r.k === 's' ? 'system' : r.k === 'c' ? 'compression' : 'program',
      count: Math.max(1, int(r.c, 100000) || 1),
      cpuPct: num(r.cpu, 100) || 0,
      memMB: num(r.ws, 1e7) || 0,
      commitMB: num(r.cm, 1e7),
      topCommitMB: num(r.top, 1e7),
      description: description(r.d),
      where: typeof r.w === 'string' && Object.prototype.hasOwnProperty.call(WHERE, r.w) ? WHERE[r.w] : null,
    });
  }
  const own = isObj(p.own) ? { count: int(p.own.c, 10000) || 0, cpuPct: num(p.own.cpu, 100) || 0, memMB: num(p.own.ws, 1e7) || 0, commitMB: num(p.own.cm, 1e7) } : null;
  const tot = isObj(p.tot) ? { count: int(p.tot.c, 1e6) || 0, cpuPct: num(p.tot.cpu, 100) || 0 } : { count: 0, cpuPct: 0 };
  const services = [];
  for (const s of listOf(p.svc)) {
    if (typeof s === 'string' && /^[A-Za-z0-9_.$-]{1,60}$/.test(s) && services.length < 2) services.push(s);
  }
  return { rows, own: own && own.count > 0 ? own : null, total: tot, services };
}

function cleanHardware(raw) {
  if (!isObj(raw)) return null;
  const disks = [];
  for (const d of listOf(raw.disks).slice(0, 32)) {
    if (!isObj(d)) continue;
    const n = int(d.n, 999);
    if (n === null) continue;
    disks.push({ n, kind: d.k === 'ssd' ? 'SSD' : d.k === 'hdd' ? 'hard disk' : null });
  }
  const pos = (v, max) => { const n = int(v, max); return n && n > 0 ? n : null; };
  // signInSec: seconds since someone signed in to Windows, when the reader could tell.
  return { cores: pos(raw.cores, 4096), threads: pos(raw.threads, 8192), fittedBytes: pos(raw.fitted, 1e15), disks, signInSec: int(raw.signin, 3e9) };
}

// One row per program. The same file name in any letter case is one program.
function toRows(procs) {
  const by = new Map();
  for (const r of (procs && procs.rows) || []) {
    const key = r.exe.toLowerCase();
    const have = by.get(key);
    if (!have) { by.set(key, Object.assign({ key }, r)); continue; }
    have.count += r.count;
    have.cpuPct = Math.min(100, have.cpuPct + r.cpuPct);
    have.memMB += r.memMB;
    if (r.commitMB !== null) have.commitMB = (have.commitMB || 0) + r.commitMB;
    if (r.topCommitMB !== null) have.topCommitMB = Math.max(have.topCommitMB || 0, r.topCommitMB);
    if (!have.description) have.description = r.description;
    if (!have.where) have.where = r.where;
  }
  const rows = [];
  for (const r of by.values()) {
    const entry = known.lookup(r.key, r.where);
    const pseudo = known.PSEUDO.includes(r.key);
    const kind = r.kind !== 'program' ? r.kind : r.key === 'system' ? 'system' : r.key === 'memory compression' ? 'compression' : 'program';
    const services = r.key === 'svchost.exe' ? procs.services.slice() : [];
    const name = entry ? entry.name : (r.description || r.exe);
    rows.push(Object.assign(r, {
      kind,
      name,
      short: (entry && entry.short) || name,
      known: entry,
      // Service Host is only excused when the app has seen it run from the Windows folder.
      busy: entry && entry.busy ? entry.busy : (r.key === 'svchost.exe' && entry && r.where === 'Windows' ? known.serviceBusy(services) : null),
      services,
      sub: kind === 'system' ? 'Windows' : (kind === 'compression' || pseudo) ? 'Part of Windows' : r.exe + ' \u00b7 ' + r.count + (r.count === 1 ? ' process' : ' processes'),
      commitMB: kind === 'compression' ? null : r.commitMB,
    }));
  }
  if (procs && procs.own) {
    const o = procs.own;
    rows.push({
      key: '@own', exe: null, kind: 'own', name: 'TM Toolset', short: 'TM Toolset', known: null, busy: null, services: [],
      count: o.count, cpuPct: o.cpuPct, memMB: o.memMB, commitMB: o.commitMB, topCommitMB: o.commitMB, description: '', where: null,
      sub: o.count + (o.count === 1 ? ' process' : ' processes'),
    });
  }
  return rows;
}

// Processor share jumps about from one 3-second tick to the next, so each
// program is shown and judged on the average of its last ticks. `history` is a
// Map the caller keeps while the panel is open. A program missing from a tick
// counts as 0 for it.
function smooth(history, rows) {
  const seen = new Set();
  for (const r of rows) {
    seen.add(r.key);
    const h = history.get(r.key) || [];
    h.push(r.cpuPct);
    while (h.length > SMOOTH_TICKS) h.shift();
    history.set(r.key, h);
    r.cpuPct = h.reduce((a, b) => a + b, 0) / h.length;
  }
  for (const [key, h] of history) {
    if (seen.has(key)) continue;
    h.push(0);
    while (h.length > SMOOTH_TICKS) h.shift();
    if (h.every((v) => v === 0)) history.delete(key);
  }
  return rows;
}

// The two lists the panel draws.
//   o: { memShort: bool, memTotalBytes, memUsedBytes, commitBytes, totalCpuPct }
// returns { ready, memShort, cpu: { rows, restPct }, mem: { rows, restMB, restText, restCommitMB, restCommitText } }
// A row: { id, name, sub, kind, exe, count, cpuPct, memMB, memText, commitMB, commitText, memSharePct, verdict, note }
// No process ids, no paths, no descriptions beyond the name shown.
function panelLists(judged, o) {
  const opt = o || {};
  const rows = (judged && judged.rows) || [];
  const total = Number(opt.memTotalBytes) > 0 ? opt.memTotalBytes : 0;
  const forPage = (r, section) => ({
    id: r.key,
    name: text(r.name, 60),
    sub: r.sub,
    kind: r.kind,
    exe: r.exe,
    count: r.count,
    cpuPct: round1(r.cpuPct),
    memMB: Math.round(r.memMB),
    memText: mbText(r.memMB),
    commitMB: r.commitMB === null || r.commitMB === undefined ? null : Math.round(r.commitMB),
    commitText: r.commitMB === null || r.commitMB === undefined ? null : mbText(r.commitMB),
    memSharePct: total > 0 ? Math.round((r.memMB * MIB / total) * 100) : null,
    verdict: section === 'cpu' ? r.verdictCpu : r.verdictMem,
    note: r.kind === 'own' ? null : ((r.known && (section === 'cpu' ? r.known.cpuNote : r.known.memNote)) || null),
  });
  const pick = (sorted, keep) => {
    const out = sorted.filter((r) => r.kind !== 'own' && keep(r)).slice(0, LIST_ROWS);
    const own = sorted.find((r) => r.kind === 'own');
    if (own) out.push(own);
    return out;
  };
  const byCpu = rows.slice().sort((a, b) => b.cpuPct - a.cpuPct);
  const cpuRows = pick(byCpu, (r) => r.cpuPct >= 0.5).sort((a, b) => b.cpuPct - a.cpuPct);
  const memKey = (r) => (opt.memShort ? (r.commitMB === null || r.commitMB === undefined ? r.memMB : r.commitMB) : r.memMB);
  const byMem = rows.slice().sort((a, b) => memKey(b) - memKey(a));
  const memRows = pick(byMem, (r) => memKey(r) >= 1).sort((a, b) => memKey(b) - memKey(a));
  const sum = (list, f) => list.reduce((a, r) => a + (f(r) || 0), 0);
  const totalCpu = Number(opt.totalCpuPct) > 0 ? opt.totalCpuPct : sum(rows, (r) => r.cpuPct);
  const usedMB = Number(opt.memUsedBytes) > 0 ? opt.memUsedBytes / MIB : null;
  const commitMB = Number(opt.commitBytes) > 0 ? opt.commitBytes / MIB : null;
  const restMB = usedMB === null ? null : Math.max(0, Math.round(usedMB - sum(memRows, (r) => r.memMB)));
  const restCommitMB = commitMB === null ? null : Math.max(0, Math.round(commitMB - sum(memRows, (r) => r.commitMB)));
  return {
    ready: !!(judged && judged.ready),
    memShort: !!opt.memShort,
    cpu: { rows: cpuRows.map((r) => forPage(r, 'cpu')), restPct: Math.max(0, Math.round(totalCpu - sum(cpuRows, (r) => r.cpuPct))) },
    mem: {
      rows: memRows.map((r) => forPage(r, 'mem')),
      restMB, restText: restMB === null ? null : mbText(restMB),
      restCommitMB, restCommitText: restCommitMB === null ? null : mbText(restCommitMB),
    },
  };
}

// The rows Ask Claude may be sent: the ten that have asked for most memory.
// Fixed fields only. `description` is what the file says it is (first 60
// characters), still to pass through the Ask name-remover.
function askRows(judged) {
  const rows = ((judged && judged.rows) || []).slice();
  const key = (r) => (r.commitMB === null || r.commitMB === undefined ? r.memMB : r.commitMB);
  rows.sort((a, b) => key(b) - key(a));
  return rows.slice(0, ASK_ROWS).map((r) => ({
    kind: r.kind,
    exe: r.kind === 'own' ? null : r.exe,
    description: r.kind === 'program' ? (r.description || '') : '',
    count: r.count,
    cpuPct: Math.round(r.cpuPct),
    commitMB: r.commitMB === null || r.commitMB === undefined ? null : Math.round(r.commitMB),
    memMB: Math.round(r.memMB),
    where: r.kind === 'program' ? r.where : null,
    services: r.kind === 'program' && r.services.length ? r.services.slice(0, 2) : [],
  }));
}

module.exports = { cleanSample, cleanHardware, toRows, smooth, panelLists, askRows, WHERE, LIST_ROWS, ASK_ROWS, SMOOTH_TICKS, text, fileName, description };
