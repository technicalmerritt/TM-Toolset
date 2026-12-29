'use strict';
// Header monitor: the verdict rules. Pure functions, no clock, no I/O.
//
//   judgePc(input)        whole-PC states for the header: processor, memory, disk,
//                         drivers and hardware, TM Toolset itself; which rules fired
//   judgePrograms(input)  the word beside each program in the panel
//   summarise(input)      the line at the top of the panel, and which buttons to offer
//
// The thresholds are the ones in the approved sample's Notes. They are
// proposals to tune on the bench, so they all live in T below.
//
// A reading is a list of points { t (ms), v, job }. `job` marks a point taken
// while TM Toolset was running a job of its own: processor, disk and
// driver warnings never fire from a stretch of time that holds such points.

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

const T = Object.freeze({
  measureSec: 30,          // no verdict for the first 30 seconds of readings
  settleSec: 300,          // nor for 5 minutes after a restart, signing in, waking or unlocking
  panelSec: 30,            // programs are judged once the panel has been open this long
  avgSec: 60,              // "Last 60 seconds"
  cover: 0.9,              // a rule over N seconds needs readings across 90% of them
  cpu: Object.freeze({ amber: { pct: 80, sec: 60 }, red: { pct: 90, sec: 180 } }),
  mem: Object.freeze({ amber: { pct: 85, sec: 120, availBytes: GIB }, red: { pct: 92, sec: 120 }, commitRedPct: 90 }),
  disk: Object.freeze({ amber: { pct: 90, sec: 60 }, red: { pct: 95, sec: 180 } }),
  irq: Object.freeze({ amber: { pct: 15, sec: 60 }, red: { pct: 30, sec: 60 } }),
  own: Object.freeze({ cpuPct: 5, sec: 120, memBytes: 600 * MIB }),
  program: Object.freeze({ cpuShare: 1 / 3, memShare: 1 / 5, busyCpuPct: 10, compressionShare: 1 / 8 }),
  small: Object.freeze({ cores: 2, memBytes: 4.5 * GIB }),
});

const FIRED = Object.freeze({
  'cpu-amber': 'processor 80% or more in use for a minute',
  'cpu-red': 'processor 90% or more in use for 3 minutes',
  'mem-amber': 'memory 85% or more in use with under 1 GB available for 2 minutes',
  'mem-red': 'memory 92% or more in use for 2 minutes',
  'commit-red': 'committed memory 90% or more of the limit',
  'disk-amber': 'busiest drive 90% or more busy for a minute',
  'disk-red': 'busiest drive 95% or more busy for 3 minutes',
  'irq-amber': 'drivers and hardware 15% or more of the processor for a minute',
  'irq-red': 'drivers and hardware 30% or more of the processor for a minute',
  'own-cpu': 'TM Toolset itself over 5% of the processor for 2 minutes with no job running',
  'own-mem': 'TM Toolset itself over 600 MB of memory',
});

const VERDICT = Object.freeze({ normal: 'Normal', none: 'Nothing flagged', busy: 'Busy for now', high: 'High', symptom: 'Symptom' });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const pct = (v) => Math.round(isNum(v) ? v : 0);
const bad = (s) => s === 'amber' || s === 'red';

// ---- readings over time ------------------------------------------------------

// The points of the last `sec` seconds: their average, whether they reach back
// far enough to count, and whether any was taken during a TM Toolset job.
function windowStats(series, now, sec) {
  const from = now - sec * 1000;
  let sum = 0;
  let n = 0;
  let first = null;
  let job = false;
  for (const p of Array.isArray(series) ? series : []) {
    if (!p || !isNum(p.t) || !isNum(p.v) || p.t <= from || p.t > now) continue;
    if (first === null || p.t < first) first = p.t;
    sum += p.v;
    n++;
    if (p.job) job = true;
  }
  return { n, avg: n ? sum / n : null, covered: n > 0 && (now - first) >= sec * 1000 * T.cover, job };
}

// A two-step rule (amber, red). `would` ignores TM Toolset's own jobs; `clean`
// counts only stretches with none.
function twoStep(series, now, rule) {
  const a = windowStats(series, now, rule.amber.sec);
  const r = windowStats(series, now, rule.red.sec);
  const amber = a.covered && a.avg >= rule.amber.pct;
  const red = r.covered && r.avg >= rule.red.pct;
  return {
    would: red ? 'red' : amber ? 'amber' : 'ok',
    clean: red && !r.job ? 'red' : amber && !a.job ? 'amber' : 'ok',
    avg: red ? r.avg : a.avg,
  };
}

function smallPc(facts) {
  const f = facts || {};
  const cores = isNum(f.cores) && f.cores > 0 ? f.cores : (isNum(f.threads) && f.threads > 0 ? f.threads : null);
  return {
    cpu: cores !== null && cores <= T.small.cores,
    mem: isNum(f.memTotalBytes) && f.memTotalBytes > 0 && f.memTotalBytes <= T.small.memBytes,
    cores,
  };
}

// ---- the whole PC (the header) -------------------------------------------------

// input: {
//   now,
//   series: { cpu, mem, avail, disk, irq, ownCpu },   percentages, avail in bytes
//   latest: { commitPct, ownMemBytes },
//   hold:   { measuring: bool, settle: null | { kind: 'restart'|'signin'|'wake'|'unlock', agoSec } },
//   tmJob:  bool   TM Toolset is running a job right now
//   since:  the `since` this function returned last time
// }
// returns { overall, states: { cpu, mem, disk, irq, own }, fired: [{ id, text }],
//           figures: { cpu, mem, disk, irq, commit, ownCpu, ownMemBytes }, since, durations, held: [keys] }
// A state is 'ok', 'amber', 'red' or 'held' (would have warned, but TM Toolset
// is the cause). overall is 'measuring', 'settling', 'ok', 'amber' or 'red'.
function judgePc(input) {
  const inp = input || {};
  const now = inp.now;
  const s = inp.series || {};
  const latest = inp.latest || {};
  const hold = inp.hold || {};
  const tmJob = !!inp.tmJob;
  const prev = inp.since || {};
  const out = {
    overall: 'ok',
    states: { cpu: 'ok', mem: 'ok', disk: 'ok', irq: 'ok', own: 'ok' },
    fired: [],
    figures: {},
    since: {},
    durations: {},
    held: [],
  };
  const avg = (series) => windowStats(series, now, T.avgSec).avg;
  out.figures = {
    cpu: avg(s.cpu), mem: avg(s.mem), disk: avg(s.disk), irq: avg(s.irq),
    commit: isNum(latest.commitPct) ? latest.commitPct : null,
    ownCpu: windowStats(s.ownCpu, now, T.own.sec).avg,
    ownMemBytes: isNum(latest.ownMemBytes) ? latest.ownMemBytes : null,
  };
  if (hold.measuring) { out.overall = 'measuring'; return out; }
  if (hold.settle) { out.overall = 'settling'; return out; }

  const fire = (id) => out.fired.push({ id, text: FIRED[id] });
  const windows = {};

  // Processor, disk, drivers and hardware: held while TM Toolset is the cause.
  for (const key of ['cpu', 'disk', 'irq']) {
    const r = twoStep(s[key], now, T[key]);
    const state = r.clean !== 'ok' ? r.clean : (r.would !== 'ok' ? 'held' : 'ok');
    out.states[key] = state;
    if (bad(state)) { fire(key + '-' + state); windows[key] = T[key][state].sec; out.figures[key] = r.avg; }
    if (state === 'held') { out.held.push(key); out.figures[key] = r.avg; }
  }

  // Memory: never held. The page file is shown but is not a rule.
  const m = windowStats(s.mem, now, T.mem.amber.sec);
  const av = windowStats(s.avail, now, T.mem.amber.sec);
  const memRed = m.covered && m.avg >= T.mem.red.pct;
  const commitRed = isNum(latest.commitPct) && latest.commitPct >= T.mem.commitRedPct;
  const memAmber = m.covered && m.avg >= T.mem.amber.pct && av.avg !== null && av.avg < T.mem.amber.availBytes;
  if (memRed || commitRed) {
    out.states.mem = 'red';
    if (memRed) fire('mem-red');
    if (commitRed) fire('commit-red');
    windows.mem = memRed ? T.mem.red.sec : 0;
  } else if (memAmber) {
    out.states.mem = 'amber';
    fire('mem-amber');
    windows.mem = T.mem.amber.sec;
  }
  if (bad(out.states.mem) && m.avg !== null && (memRed || memAmber)) out.figures.mem = m.avg;
  out.memByCommitOnly = out.states.mem === 'red' && !memRed && !memAmber;

  // TM Toolset itself.
  const o = windowStats(s.ownCpu, now, T.own.sec);
  const ownCpu = o.covered && o.avg > T.own.cpuPct && !o.job && !tmJob;
  const ownMem = isNum(latest.ownMemBytes) && latest.ownMemBytes > T.own.memBytes;
  if (ownCpu || ownMem) {
    out.states.own = 'amber';
    if (ownCpu) fire('own-cpu');
    if (ownMem) fire('own-mem');
    windows.own = ownCpu ? T.own.sec : 0;
  }
  out.ownBy = ownCpu ? 'cpu' : ownMem ? 'mem' : null;

  for (const key of ['cpu', 'mem', 'disk', 'irq', 'own']) {
    if (!bad(out.states[key])) continue;
    out.since[key] = isNum(prev[key]) ? prev[key] : now - (windows[key] || 0) * 1000;
    out.durations[key] = Math.max(0, (now - out.since[key]) / 1000);
  }
  const all = [out.states.cpu, out.states.mem, out.states.disk, out.states.irq];
  out.overall = all.includes('red') ? 'red' : (all.includes('amber') || out.states.own === 'amber') ? 'amber' : 'ok';
  return out;
}

// ---- the programs (the panel) --------------------------------------------------

// input: {
//   rows:   [{ key, exe, name, short, kind: 'program'|'own'|'system'|'compression',
//              cpuPct, memMB, commitMB, topCommitMB, known (a known.js entry or null), busy ({ line, what } or null) }]
//   pc:     what judgePc returned
//   facts:  { memTotalBytes, cores, threads }
//   cpuPct: the whole processor, averaged
//   tmJob:  bool
//   ready:  bool, the panel has been open for 30 seconds
// }
// returns { rows: [row + { verdictCpu, verdictMem, highCpu, highMem, busyNow }], fired, heldBusy, ready }
// A program is only called High when the PC itself is in trouble.
function judgePrograms(input) {
  const inp = input || {};
  const pc = inp.pc || { states: {} };
  const st = pc.states || {};
  const total = isNum(inp.facts && inp.facts.memTotalBytes) ? inp.facts.memTotalBytes : 0;
  const small = smallPc(inp.facts);
  const whole = isNum(inp.cpuPct) ? inp.cpuPct : 0;
  const ready = !!inp.ready;
  const fired = [];
  const heldBusy = [];
  const rows = [];
  for (const r of Array.isArray(inp.rows) ? inp.rows : []) {
    const row = Object.assign({}, r, { verdictCpu: null, verdictMem: null, highCpu: false, highMem: false, busyNow: false });
    rows.push(row);
    const cpu = isNum(r.cpuPct) ? r.cpuPct : 0;
    const recognised = !!r.known && r.known.normal !== false;
    const plain = recognised ? VERDICT.normal : VERDICT.none;
    if (r.kind === 'compression') {
      const large = total > 0 && isNum(r.memMB) && r.memMB * MIB >= total * T.program.compressionShare;
      row.symptom = bad(st.mem) || large;
      if (ready) { row.verdictCpu = VERDICT.normal; row.verdictMem = row.symptom ? VERDICT.symptom : VERDICT.normal; }
      continue;
    }
    if (r.kind === 'own') {
      row.busyNow = !!inp.tmJob && cpu >= T.program.busyCpuPct;
      row.highCpu = pc.ownBy === 'cpu';
      row.highMem = pc.ownBy === 'mem' || (pc.fired || []).some((f) => f.id === 'own-mem');
      if (ready) {
        row.verdictCpu = row.highCpu ? VERDICT.high : row.busyNow ? VERDICT.busy : VERDICT.normal;
        row.verdictMem = row.highMem ? VERDICT.high : VERDICT.normal;
      }
      continue;
    }
    row.busyNow = !!r.busy && cpu >= T.program.busyCpuPct;
    // Memory: what it has asked for, against a fifth of the PC's memory. A bag
    // of unrelated processes (Service Host) is judged on its largest one.
    const asked = r.known && r.known.grouped ? r.topCommitMB : r.commitMB;
    row.highMem = bad(st.mem) && !small.mem && total > 0 && isNum(asked) && asked * MIB >= total * T.program.memShare;
    // Processor: a third or more of what is in use, and only when the whole
    // processor is amber or red. Never a known Windows job, never on a quiet PC.
    row.highCpu = bad(st.cpu) && !small.cpu && !row.busyNow && whole > 0 && cpu >= whole * T.program.cpuShare;
    if (row.busyNow) heldBusy.push({ exe: r.exe, what: r.busy.what, line: r.busy.line, cpuPct: cpu, name: r.name });
    if (row.highMem) fired.push({ id: 'program-mem', text: "one program asking for a fifth or more of the PC's memory (" + r.exe + ')', exe: r.exe });
    if (row.highCpu) fired.push({ id: 'program-cpu', text: 'one program holding a third or more of the processor in use (' + r.exe + ')', exe: r.exe });
    if (ready) {
      row.verdictCpu = row.highCpu ? VERDICT.high : row.busyNow ? VERDICT.busy : plain;
      row.verdictMem = row.highMem ? VERDICT.high : plain;
    }
  }
  heldBusy.sort((a, b) => b.cpuPct - a.cpuPct);
  return { rows, fired, heldBusy, ready };
}

// ---- wording -------------------------------------------------------------------

const gbNum = (bytes) => Math.round(((isNum(bytes) ? bytes : 0) / GIB) * 10) / 10;
const gbText = (bytes) => gbNum(bytes).toFixed(1);
// Memory fitted: "8" for 8 GB of modules, "7.5" when it is not a whole number.
function fittedText(bytes) {
  const g = (isNum(bytes) ? bytes : 0) / GIB;
  return Math.abs(g - Math.round(g)) < 0.06 ? String(Math.round(g)) : g.toFixed(1);
}
const mbText = (mb) => {
  const v = isNum(mb) && mb > 0 ? mb : 0;
  return v < 1000 ? Math.round(v) + ' MB' : (v / 1024).toFixed(1) + ' GB';
};
function minutesText(sec) {
  const n = Math.max(1, Math.round((isNum(sec) ? sec : 0) / 60));
  return n === 1 ? 'a minute' : n + ' minutes';
}
function agoText(sec) {
  const n = Math.floor((isNum(sec) ? Math.max(0, sec) : 0) / 60);
  return n < 1 ? 'less than a minute ago' : n === 1 ? '1 minute ago' : n + ' minutes ago';
}

const line = (kind, tone, icon, title, detail) => ({ kind, tone, icon, title, detail: detail || null });

// input: {
//   pc:        what judgePc returned
//   programs:  what judgePrograms returned, or null (panel shut, list not read, or not available)
//   panel:     { open: bool, listing: bool }   listing: a program list is on its way or here
//   avg:       { cpuPct, memPct, diskPct, irqPct, commitPct }
//   disk:      { drive: 'C:' | '', kind: 'SSD' | 'hard disk' | null } or null
//   facts:     { memTotalBytes, fittedBytes, cores, threads }
//   hold:      as for judgePc
//   tmJob:     bool
//   jobText:   what TM Toolset is running, e.g. 'a Defender scan' (default 'a job')
//   jobNoun:   e.g. 'scan' (default 'job')
//   rescue:    bool   TM Rescue: no Task Manager button
// }
// returns { lines: [{ kind, tone, icon, title, detail }], buttons: [], headline }
//   tone: 'ok' | 'amber' | 'red' | 'info' | 'wait'      icon: 'ok' | 'warn' | 'info' | 'wait'
//   buttons: 'ask' (Ask Claude about this), 'taskmgr' (Open Task Manager), 'drives' (Drive Health)
function summarise(input) {
  const inp = input || {};
  const pc = inp.pc || { states: {}, figures: {}, durations: {}, overall: 'ok' };
  const st = pc.states || {};
  const fig = pc.figures || {};
  const dur = pc.durations || {};
  const hold = inp.hold || {};
  const facts = inp.facts || {};
  const avg = inp.avg || {};
  const panel = inp.panel || {};
  const progs = inp.programs && inp.programs.ready ? inp.programs : null;
  const working = !!panel.open && !!panel.listing && !progs;   // the list is not judged yet
  const small = smallPc(facts);
  const total = isNum(facts.memTotalBytes) ? facts.memTotalBytes : 0;

  if (hold.measuring) {
    return { lines: [line('measuring', 'wait', 'wait', 'Still measuring', 'A verdict needs 30 seconds of readings after the app starts.')], buttons: [], headline: 'still measuring' };
  }
  if (hold.settle) {
    const ago = agoText(hold.settle.agoSec);
    const signIn = hold.settle.kind === 'signin';
    const title = hold.settle.kind === 'wake' ? 'This PC woke from sleep ' + ago
      : hold.settle.kind === 'unlock' ? 'This PC was unlocked ' + ago
        : signIn ? 'Someone signed in to this PC ' + ago
          : 'Windows restarted ' + ago;
    return {
      lines: [line('settling', 'info', 'info', title, 'It is still settling. No verdict for 5 minutes after a restart, ' + (signIn ? 'signing in, ' : '') + 'waking from sleep or unlocking.')],
      buttons: [], headline: 'still settling',
    };
  }

  const rows = progs ? progs.rows : [];
  const busy = progs && progs.heldBusy.length ? progs.heldBusy[0] : null;
  const busyLine = busy
    ? line('busy', 'info', 'info', 'Busy for now: ' + busy.line, 'That is using ' + pct(busy.cpuPct) + '% of the processor. It usually finishes by itself.')
    : null;
  const shortOf = (r) => (r.short || r.name || r.exe || 'A program');
  let busyUsed = false;

  const makers = {
    mem() {
      const tone = st.mem;
      const p = pct(fig.mem != null ? fig.mem : avg.memPct);
      const commitOnly = !!pc.memByCommitOnly;
      const what = commitOnly ? 'Committed memory is at ' + pct(fig.commit) + '% of the limit' : 'Memory is ' + p + '% full';
      const felt = commitOnly
        ? 'Committed memory is at ' + pct(fig.commit) + '% of the limit, so programs may be slow to open or may close.'
        : 'Memory has been ' + p + '% full for ' + minutesText(dur.mem) + ', so the PC is likely to feel slow.';
      // With no program to name, the title already gives the figure: the line under it does not say it twice.
      const feltAlone = commitOnly
        ? 'Windows has little memory left to hand out, so programs may be slow to open or may close.'
        : 'Memory has been ' + p + '% full for ' + minutesText(dur.mem) + ', so the PC is likely to feel slow.';
      if (working) return line('mem-working', tone, 'wait', what + '. Working out what is using it', null);
      if (!progs) return line('mem', tone, 'warn', what, feltAlone);
      const high = rows.filter((r) => r.highMem && r.kind !== 'own').sort((a, b) => (b.commitMB || 0) - (a.commitMB || 0))[0];
      if (high) {
        const tip = high.known && high.known.freeTip ? high.known.freeTip : 'Closing ' + shortOf(high) + ' would free the most. Save any work in it first.';
        return line('mem-program', tone, 'warn',
          shortOf(high) + ' has asked for ' + gbText((high.commitMB || 0) * MIB) + " GB of this PC's " + gbText(total) + ' GB', felt + ' ' + tip);
      }
      const detail = small.mem
        ? 'This PC has ' + fittedText(isNum(facts.fittedBytes) && facts.fittedBytes > 0 ? facts.fittedBytes : total) + ' GB, which is tight for what is open.'
        : 'It is spread across everything that is open. Closing programs that are not needed will free some.';
      return line('mem-none', tone, 'warn', what + ', and no single program stands out', detail);
    },
    disk() {
      const tone = st.disk;
      const p = pct(fig.disk);
      const d = inp.disk || {};
      const title = tone === 'red' ? 'The disk has been flat out for ' + minutesText(dur.disk) : 'The disk has been ' + p + '% busy for ' + minutesText(dur.disk);
      const kind = d.kind === 'SSD' ? ' is an SSD at ' : d.kind === 'hard disk' ? ' is a hard disk at ' : ' is at ';
      const detail = (d.drive ? 'Drive ' + d.drive : 'The busiest drive') + kind + p + '% busy, so everything is likely to be slow.';
      return line('disk', tone, 'warn', title, detail);
    },
    irq() {
      return line('irq', st.irq, 'warn', 'Drivers or hardware are using ' + pct(fig.irq) + '% of the processor', 'Not a program. This can point at a driver or a failing part.');
    },
    cpu() {
      const tone = st.cpu;
      const p = pct(fig.cpu);
      const felt = 'The processor has averaged ' + p + '% for ' + minutesText(dur.cpu) + ', so the PC is likely to feel slow.';
      if (working) return line('cpu-working', tone, 'wait', 'The processor is ' + p + '% busy. Working out what is using it', null);
      if (!progs) return line('cpu', tone, 'warn', 'The processor has averaged ' + p + '% for ' + minutesText(dur.cpu), 'The PC is likely to feel slow.');
      const high = rows.filter((r) => r.highCpu && r.kind !== 'own').sort((a, b) => (b.cpuPct || 0) - (a.cpuPct || 0))[0];
      if (high) return line('cpu-program', tone, 'warn', shortOf(high) + ' is using ' + pct(high.cpuPct) + '% of the processor', felt);
      if (busyLine) { busyUsed = true; return busyLine; }
      const detail = small.cpu
        ? (small.cores === 1 ? 'This PC has one processor core' : 'This PC has ' + small.cores + ' processor cores') + ', which is few for what is open.'
        : 'It is spread across everything that is running.';
      return line('cpu-none', tone, 'warn', 'The processor is ' + p + '% busy, and no single program stands out', detail);
    },
    own() {
      if (pc.ownBy === 'cpu') {
        return line('own', 'amber', 'warn', 'TM Toolset itself is using ' + pct(fig.ownCpu) + '% of the processor',
          'No job is running, so that is more than it should need. Switching the monitor off stops its readings.');
      }
      return line('own', 'amber', 'warn', 'TM Toolset itself is using ' + mbText((fig.ownMemBytes || 0) / MIB) + ' of memory',
        'That is more than it should need. Closing TM Toolset and opening it again will clear it.');
    },
  };
  const headlines = {
    mem: () => (pc.memByCommitOnly ? 'committed memory ' + pct(fig.commit) + '% of the limit' : 'memory ' + pct(fig.mem != null ? fig.mem : avg.memPct) + '% full'),
    disk: () => 'disk ' + pct(fig.disk) + '% busy',
    irq: () => 'drivers or hardware using ' + pct(fig.irq) + '% of the processor',
    cpu: () => 'processor ' + pct(fig.cpu) + '% busy',
    own: () => 'TM Toolset itself is busy',
  };

  // Red before amber; within each: memory, disk, drivers and hardware, processor, TM Toolset.
  const order = ['mem', 'disk', 'irq', 'cpu', 'own'];
  const problems = order.filter((k) => st[k] === 'red').concat(order.filter((k) => st[k] === 'amber'));
  if (problems.length) {
    const lines = problems.slice(0, 3).map((k) => makers[k]());
    if (busyLine && !busyUsed && lines.length < 4) lines.push(busyLine);
    let buttons = problems[0] === 'disk' ? ['ask', 'drives'] : ['ask', 'taskmgr'];
    if (inp.rescue) buttons = buttons.filter((b) => b !== 'taskmgr');
    return { lines, buttons, headline: headlines[problems[0]]() };
  }

  if (inp.tmJob && (pc.held || []).length) {
    const key = pc.held.includes('cpu') ? 'cpu' : pc.held[0];
    const reading = key === 'cpu' ? 'Processor ' + pct(fig.cpu) + '%.'
      : key === 'disk' ? 'Disk ' + pct(fig.disk) + '% busy.'
        : 'Drivers and hardware ' + pct(fig.irq) + '% of the processor.';
    const jobText = typeof inp.jobText === 'string' && inp.jobText ? inp.jobText : 'a job';
    const jobNoun = typeof inp.jobNoun === 'string' && inp.jobNoun ? inp.jobNoun : 'job';
    return {
      lines: [line('tmjob', 'info', 'info', 'TM Toolset is running ' + jobText + ', so this is expected', reading + ' It usually settles when the ' + jobNoun + ' ends.')],
      buttons: [], headline: 'busy with a TM Toolset job',
    };
  }

  return {
    lines: [line('ok', 'ok', 'ok', 'Nothing flagged', 'No warning has fired in the last minute. This is a quick look, not a full health check.')],
    buttons: [], headline: 'nothing flagged',
  };
}

module.exports = {
  T, FIRED, VERDICT, GIB, MIB,
  windowStats, twoStep, smallPc, judgePc, judgePrograms, summarise,
  gbNum, gbText, fittedText, mbText, minutesText, agoText,
};
