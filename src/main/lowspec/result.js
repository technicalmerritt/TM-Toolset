'use strict';
// Low-spec PC: the result. Pure.
//
//   buildResult(input) -> everything the Result view, the customer report and
//   the Syncro note need: the differences, which rows are left out and why,
//   the technician's rows and the customer's rows, what was done between the
//   readings, and the upgrade advice read from this PC.
//
// A difference is stated only when both readings were fair and the gap is
// bigger than you get from reading the same PC twice (thresholds.SAME, which
// are PROVISIONAL). A count (programs starting with Windows) is exact, so it
// is stated as it is. Nothing here ever fills a gap with a guess.

const { SAME } = require('./thresholds');
const X = require('./text');
const C = require('./catalogue');

// Said with the figures wherever they go (the page, the technician's note)
// when changes were made and the after reading was taken without the "same
// person" check saying yes (figures.who 'unchecked').
const WHO_UNCHECKED = 'Whether the same person was signed in for the after reading as when the changes were made was not checked.';
const JOB_WORDS = { tuneup: 'tune-up', newpc: 'new PC setup', visit: 'maintenance visit', repair: 'repair', health: 'health check', used: 'second-hand check', virus: 'virus clean-up', reinstall: 'reinstall', data: 'data job', dead: 'repair' };

const n1 = (v) => X.trim1(Math.abs(v));

// What the job already knows was done between the two readings. Anything it
// does not know is "not recorded", never guessed.
//   job: { job, part, changes: { debloat: { n, names }, cleanup: { mb }, startup: { off } }, updates: { installedSince } } | null
function betweenFacts(job) {
  const out = { known: false, job: '', jobWord: '', removed: 0, removedNames: [], updates: null, junkMb: 0, startupElsewhere: 0, part: '' };
  if (!X.isObj(job) || typeof job.job !== 'string' || !JOB_WORDS[job.job]) return out;
  out.job = job.job;
  out.jobWord = JOB_WORDS[job.job];
  out.part = job.part === 'storage' || job.part === 'memory' ? job.part : '';
  const ch = X.isObj(job.changes) ? job.changes : null;
  if (ch) {
    out.known = true;
    const d = X.isObj(ch.debloat) ? ch.debloat : {};
    out.removed = Number.isInteger(d.n) && d.n > 0 ? Math.min(d.n, 100000) : 0;
    out.removedNames = (Array.isArray(d.names) ? d.names : []).filter((s) => typeof s === 'string').map((s) => X.plain(s, 60)).filter(Boolean).slice(0, 60);
    const cu = X.isObj(ch.cleanup) ? ch.cleanup : {};
    out.junkMb = X.isNum(cu.mb) && cu.mb > 0 ? cu.mb : 0;
    const su = X.isObj(ch.startup) ? ch.startup : {};
    out.startupElsewhere = Array.isArray(su.off) ? Math.min(su.off.length, 500) : 0;
  }
  const up = X.isObj(job.updates) ? job.updates : null;
  if (up && Number.isInteger(up.installedSince) && up.installedSince >= 0) out.updates = up.installedSince;
  return out;
}

// Was a drive or memory fitted between the readings? From the job (the
// technician said so), or from the PC itself (a different drive or more memory).
function fittedBetween(parts, between) {
  const b = parts && parts.before;
  const a = parts && parts.after;
  const out = { drive: false, memory: false };
  if (between && between.part === 'storage') out.drive = true;
  if (between && between.part === 'memory') out.memory = true;
  if (b && a) {
    if (b.driveKind && a.driveKind && b.driveKind !== a.driveKind) out.drive = true;
    if (X.isNum(b.driveGB) && X.isNum(a.driveGB) && Math.abs(b.driveGB - a.driveGB) > Math.max(2, b.driveGB * 0.03)) out.drive = true;
    if (X.isNum(b.memGB) && X.isNum(a.memGB) && Math.abs(b.memGB - a.memGB) >= SAME.memChangedGB) out.memory = true;
  }
  return out;
}

function memDiff(b, a) {
  const d = X.round1(a - b);
  if (Math.abs(d) < SAME.memGB) return { same: true, text: 'About the same', better: null, by: 0 };
  return { same: false, text: n1(d) + ' GB ' + (d < 0 ? 'less' : 'more'), better: d < 0, by: Math.abs(d) };
}
function countDiff(b, a, same) {
  const d = a - b;
  if (same && Math.abs(d) < same) return { same: true, text: 'About the same', better: null, by: 0 };
  if (d === 0) return { same: true, text: 'The same', better: null, by: 0 };
  return { same: false, text: Math.abs(d) + ' ' + (d < 0 ? 'fewer' : 'more'), better: d < 0, by: Math.abs(d) };
}
function cpuDiff(b, a) {
  const d = Math.round(a) - Math.round(b);
  if (Math.abs(d) < SAME.cpuPoints) return { same: true, text: 'About the same', better: null, by: 0 };
  return { same: false, text: Math.abs(d) + ' points ' + (d < 0 ? 'less busy' : 'busier'), better: d < 0, by: Math.abs(d) };
}
function diskDiff(b, a) {
  const d = Math.round(a) - Math.round(b);
  if (Math.abs(d) < SAME.diskPoints) return { same: true, text: 'About the same', better: null, by: 0 };
  const much = Math.abs(d) >= SAME.muchDiskPoints ? 'Much ' : '';
  return { same: false, text: d < 0 ? (much ? 'Much less busy' : 'Less busy') : (much ? 'Much busier' : 'Busier'), better: d < 0, by: Math.abs(d) };
}
function startDiff(b, a) {
  const d = a - b;
  if (Math.abs(d) < SAME.startSec) return { same: true, text: 'About the same', better: null, by: 0 };
  return { same: false, text: X.durLong(Math.abs(d)) + ' ' + (d < 0 ? 'quicker' : 'slower'), better: d < 0, by: Math.abs(d) };
}

const SAME_LINE = 'A gap smaller than these is shown as \u201cabout the same\u201d: memory ' + SAME.memGB + ' GB, processor ' + SAME.cpuPoints + ' points, disk ' + SAME.diskPoints + ' points, background processes ' + SAME.processes + ', time to start ' + SAME.startSec + ' seconds. These sizes are a first guess, not yet proven; they will be set from real PCs.';

// Upgrade advice, read from this PC. facts: facts.cleanFacts(); band: bands.bandOf(facts).
function upgradeAdvice(facts, band, now) {
  const tech = [];
  const customer = [];
  if (!facts || !band) return { tech, customer, title: 'What would help this PC more', note: 'Read from this PC. These are the upgrades to quote.' };
  const part = (id) => band.parts.find((p) => p.id === id) || { level: 'unknown', rules: [] };
  const d = facts.drive;
  const drive = part('drive');
  if (d && d.kind === 'hdd') {
    const size = X.driveSizeText(d.sizeBytes);
    let text = 'Windows is on a ' + (size ? size + ' ' : '') + 'hard disk' + (d.rpm ? ' (' + X.thousands(d.rpm) + ' rpm)' : '') + '.';
    if (now && X.isNum(now.diskPct)) text += ' Even now the disk is ' + Math.round(now.diskPct) + '% busy with nothing open.';
    text += ' Starting Windows, opening programs and installing updates all wait on it. This is the upgrade that makes the biggest difference.';
    tech.push({ id: 'ssd', title: 'An SSD in place of the hard disk', text, quote: true });
    customer.push({ id: 'ssd', level: 'Worth doing', title: 'Storage: a hard disk is holding this computer back', text: 'Windows is kept on a hard disk, the slowest kind of drive. Swapping it for a solid-state drive (SSD) is the single biggest improvement we could make to this computer. Ask us for a price.' });
  } else if (d && (d.kind === 'emmc' || d.kind === 'sd')) {
    tech.push({ id: 'emmc', title: 'The storage cannot usually be changed', text: 'Windows is on ' + (X.driveSizeText(d.sizeBytes) ? X.driveSizeText(d.sizeBytes) + ' of ' : '') + (d.kind === 'sd' ? 'SD-card' : 'eMMC') + ' storage. On most PCs it is soldered to the board, so a bigger or faster drive cannot be fitted. Look for a spare M.2 or 2.5-inch bay before quoting.', quote: false });
    customer.push({ id: 'emmc', level: 'Worth knowing', title: 'Storage: this computer has a small, fixed drive', text: 'Windows is kept on a small built-in drive that usually cannot be swapped. Keeping it tidy matters more on this computer than on most.' });
  } else if (drive.rules.includes('drive-full') || drive.rules.includes('drive-filling') || drive.rules.includes('drive-small')) {
    const size = d ? X.driveSizeText(d.sizeBytes) : '';
    tech.push({ id: 'bigger', title: 'A bigger drive', text: 'The Windows drive' + (size ? ' is ' + size + ' and' : '') + ' is ' + (drive.rules.includes('drive-small') ? 'small for Windows' : 'short of free space') + '. Windows needs room for updates. A bigger SSD removes the problem.', quote: true });
    customer.push({ id: 'bigger', level: 'Worth doing', title: 'Storage: the drive is nearly full', text: 'Windows needs free space to update and to run well. A bigger drive would give this computer room to work. Ask us for a price.' });
  }
  const m = facts.memory;
  const mem = part('memory');
  if (m && (mem.level === 'low' || mem.level === 'borderline')) {
    const fitted = X.isNum(m.fittedGB) ? m.fittedGB : m.usableGB;
    let text = X.trim1(fitted) + ' GB is ' + (X.isNum(m.fittedGB) ? 'fitted' : 'usable');
    if (now && X.isNum(now.memUsedGB)) text += ' and Windows uses ' + X.trim1(now.memUsedGB) + ' GB of it with nothing open';
    text += '.';
    const sticks = m.sticksGB || [];
    if (Number.isInteger(m.slots) && sticks.length) {
      const free = m.slots - sticks.length;
      const same = sticks.every((s) => s === sticks[0]);
      const stickText = same ? X.word(sticks.length) + ' ' + X.trim1(sticks[0]) + ' GB ' + X.plural(sticks.length, 'stick') + ' fitted' : sticks.map((s) => X.trim1(s) + ' GB').join(' + ') + ' fitted';
      text += ' Windows reports ' + (free > 0 ? X.word(free) + ' of ' + X.word(m.slots) + ' memory slots free' : 'no free memory slot (' + X.word(m.slots) + ' in all)') + ' (' + stickText + ').';
    } else {
      text += ' Windows does not say how many memory slots this PC has.';
    }
    text += facts.laptop === false ? ' Look inside before quoting: Windows does not always report slots correctly.' : ' Look inside before quoting: laptops do not always report their slots correctly.';
    tech.push({ id: 'memory', title: 'More memory, if this model takes it', text, quote: true });
    const win = facts.windows === 11 ? ' for Windows 11' : facts.windows === 10 ? ' for Windows 10' : '';
    customer.push({ id: 'memory', level: 'Worth doing', title: 'Memory: ' + X.trim1(fitted) + ' GB is tight' + win, text: 'With a web browser and a few programs open, this PC will slow down. More memory would make everyday use smoother, if this model can take it. Ask us for a price.' });
  }
  const cpu = part('cpu');
  if (cpu.level === 'low' || cpu.level === 'borderline') {
    const c = facts.cpu || {};
    const what = cpu.rules.includes('cpu-threads') ? c.threads + ' ' + X.plural(c.threads, 'thread') : cpu.rules.includes('cpu-cores') ? c.cores + ' ' + X.plural(c.cores, 'core') : 'a low-power chip';
    tech.push({
      id: 'cpu',
      title: '',
      text: 'The processor has ' + what + '. ' + (facts.laptop === false ? 'A faster one has to suit this board, and often costs more than the PC is worth, so no processor upgrade is suggested.' : 'Laptop processors can rarely be changed, so no processor upgrade is suggested.'),
      quote: false,
    });
  }
  return { tech, customer, title: 'What would help this PC more', note: 'Read from this PC. These are the upgrades to quote.' };
}

// ---- the gate ------------------------------------------------------------------
// The outcome of an Apply or a put back was not received in full, and the PC
// has not been read in full since (index.js: the gate). What is changed on the
// PC is then not known, and every place that would say something about it says
// this instead: that it is not known, why, and what to do. No count, no line
// about a setting, no "made", no "put back", no "nothing was changed".
// u: { what: 'apply' | 'putback' }.
function unsureText(u) {
  const back = !!(u && u.what === 'putback');
  const why = 'It did not get Windows\u2019 full answer when the changes were being ' + (back ? 'put back' : 'made') + ', and has not read this PC in full since.';
  const todo = 'In Low-spec PC, press Refresh to read this PC again. If \u201cPut everything back\u201d is offered, press it' + (back ? ' again to finish.' : ' to undo what was changed.');
  return {
    headline: 'TM Toolset does not know what is changed on this PC.',
    line: why + ' ' + todo,
    // The technician's ticket note: no count and no figure.
    note: 'Low-spec PC: what is changed on this PC is not known. TM Toolset did not get Windows\u2019 full answer when the changes were being ' + (back ? 'put back' : 'made') + ', and has not read the PC in full since. Read it again in Low-spec PC (Refresh) before relying on this job\u2019s notes.',
    // The customer's copy: one plain line, and no figures.
    customer: 'We may have changed some settings on this computer to help it run better. Our tool could not confirm which of them are in place when this report was made, so no figures are shown.',
    // The guided job's step note (short).
    step: 'Outcome not known, press Refresh',
  };
}
// The result while the gate is up: the same shape as the usual one.
function unsureResult(i) {
  const g = unsureText(i.unsure);
  const advice = upgradeAdvice(i.facts, i.band, null);
  return {
    unsure: true,
    fair: false, mark: 'none',
    headline: g.headline + ' No before-and-after figures are shown.',
    sub: g.line,
    columns: null, rows: [], leftOut: [], method: '',
    between: 'Done on this PC: not known until TM Toolset has read this PC again.',
    advice,
    report: { whatWeDid: [g.customer], rows: [], note: '', advisories: advice.customer },
    syncroNote: g.note,
    counts: { done: 0, refused: 0, startup: 0, extras: 0, earlier: 0, earlierLost: 0 },
    same: Object.assign({}, SAME),
  };
}

// input: { before, after (figures or null), noAfter, applied, back, parts, job (raw job facts or null),
//          rows: [{ ref, name }] the changed rows by name when the PC's record could be read,
//          facts, band, clock: (ms) => 'HH:MM',
//          earlier: [{ at, done, lost }] earlier Applies of this run that TM Toolset has no note of
//                   putting back (done: how many of their changes are not put back; lost: the PC
//                   last said their undo record cannot be used),
//          lastLost: the last Apply's changes (or what a put back left of them) are not put back,
//                   and the PC last said their undo record cannot be used,
//          unsure: { what } when the outcome of the last Apply or put back is not known (the gate): the
//                   result then says that and nothing else }
function buildResult(input) {
  const i = input || {};
  if (X.isObj(i.unsure)) return unsureResult(i);
  const b = i.before || null;
  const a = i.after || null;
  const applied = i.applied || null;
  const between = betweenFacts(i.job);
  const inJob = !!between.job;
  const fitted = fittedBetween(i.parts, between);
  // Put back since the changes were made: the readings were taken with the
  // changes in place, so they no longer describe this PC and are not shown.
  const backSince = !!(i.back && applied && i.back.at > applied.at);
  const fair = !!(b && a) && !backSince;
  const done = applied ? applied.done : 0;
  // A put back since: how many rows it left as they were, and how many of those are still as
  // TM Toolset set them (it could not put them back that time; the others are somebody else's
  // change now). Where the put back never said what went back (unsure), neither is known.
  const backKnown = backSince && i.back.unsure !== true;
  const backLeft = backKnown ? i.back.left : 0;
  const backStill = backKnown ? (Number.isInteger(i.back.still) ? Math.min(i.back.still, backLeft) : backLeft) : 0;
  // The last Apply's own undo record, where the PC last said "Put everything back" cannot use it.
  // What is said of it is what was read then: a memory, worded as one ("when TM Toolset last looked").
  const lastN = backSince ? backStill : done;
  const lastLost = i.lastLost === true && !!(applied && applied.record) && (backSince ? i.back.open === true && backStill > 0 : true);
  const lastThem = lastN > 1 ? 'them' : 'it';
  const lastHelp = !lastLost ? ''
    : 'TM Toolset could not use the undo record for ' + (backSince ? (lastN === 1 ? 'the change that was left' : 'the ' + lastN + ' changes that were left') : done === 1 ? 'the change' : done > 1 ? 'the ' + done + ' changes' : 'what was changed')
      + ' when it last looked, so \u201cPut everything back\u201d does not undo ' + lastThem + '. To undo ' + lastThem + ', switch each setting back on by hand in Windows.';
  // Earlier Applies of this run, not put back. What is said of them is the
  // stick's note and what the PC last said of their undo record: a memory, and
  // worded as one ("when TM Toolset last looked"). Counts only.
  const early = (Array.isArray(i.earlier) ? i.earlier : []).filter((e) => X.isObj(e) && Number.isInteger(e.done) && e.done >= 0);
  const earlyN = early.reduce((n, e) => n + e.done, 0);
  const earlyLost = early.filter((e) => e.lost === true).reduce((n, e) => n + e.done, 0);
  const earlyThere = earlyN - earlyLost;
  const ec = (n) => n + ' earlier ' + X.plural(n, 'change');
  // What to do about them, for the technician.
  const earlyHelp = [];
  if (earlyLost) earlyHelp.push('TM Toolset could not use the undo record for ' + (earlyLost === 1 ? 'the earlier change' : 'the ' + ec(earlyLost)) + ' when it last looked, so \u201cPut everything back\u201d does not undo ' + (earlyLost === 1 ? 'it' : 'them') + '. To undo ' + (earlyLost === 1 ? 'it' : 'them') + ', switch each setting back on by hand in Windows.');
  if (earlyThere) earlyHelp.push('The undo record for ' + (earlyThere === 1 ? 'the' + (earlyLost ? ' other' : '') + ' earlier change' : 'the ' + (earlyLost ? 'other ' : '') + ec(earlyThere)) + ' was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo ' + (earlyThere === 1 ? 'it' : 'them') + '.');
  // What to do about the changes not put back, the last Apply's first.
  const help = (lastHelp ? [lastHelp] : []).concat(earlyHelp);
  const rows = [];
  const left = [];
  const diffs = {};

  if (fair) {
    if (X.isNum(b.memUsedGB) && X.isNum(a.memUsedGB)) {
      const d = memDiff(b.memUsedGB, a.memUsedGB);
      diffs.memory = d;
      const pct = (f) => (X.isNum(f.memTotalGB) && f.memTotalGB > 0 ? Math.round((f.memUsedGB / f.memTotalGB) * 100) + '%' : '');
      rows.push({ id: 'memory', label: 'Memory in use', sub: X.isNum(a.memTotalGB) ? 'of ' + X.trim1(a.memTotalGB) + ' GB usable' : '', before: X.trim1(b.memUsedGB) + ' GB', beforeSub: pct(b), after: X.trim1(a.memUsedGB) + ' GB', afterSub: pct(a), diff: d.text, same: d.same, better: d.better, yourCopyOnly: false });
      if (fitted.memory) left.push('Memory was fitted between the readings, so the two memory figures are for different amounts of memory.');
    }
    if (X.isNum(b.startup) && X.isNum(a.startup)) {
      const d = countDiff(b.startup, a.startup, 0);
      diffs.startup = d;
      rows.push({ id: 'startup', label: 'Programs starting with Windows', sub: '', before: String(b.startup), beforeSub: '', after: String(a.startup), afterSub: '', diff: d.text, same: d.same, better: d.better, yourCopyOnly: false });
    }
    if (X.isNum(b.procs) && X.isNum(a.procs)) {
      const d = countDiff(b.procs, a.procs, SAME.processes);
      diffs.procs = d;
      rows.push({ id: 'procs', label: 'Background processes', sub: 'Your copy only', before: String(b.procs), beforeSub: '', after: String(a.procs), afterSub: '', diff: d.text, same: d.same, better: d.better, yourCopyOnly: true });
    }
    if (X.isNum(b.cpuPct) && X.isNum(a.cpuPct)) {
      const d = cpuDiff(b.cpuPct, a.cpuPct);
      diffs.cpu = d;
      rows.push({ id: 'cpu', label: 'Processor', sub: '', before: Math.round(b.cpuPct) + '%', beforeSub: '', after: Math.round(a.cpuPct) + '%', afterSub: '', diff: d.text, same: d.same, better: d.better, yourCopyOnly: false });
    }
    if (fitted.drive) {
      left.push('A drive was fitted between the readings, so the disk and time-to-start rows are left out: they would compare two different drives.');
    } else if (fitted.memory) {
      left.push('Memory was fitted between the readings, so the disk and time-to-start rows are left out.');
    } else {
      if (X.isNum(b.diskPct) && X.isNum(a.diskPct)) {
        const d = diskDiff(b.diskPct, a.diskPct);
        diffs.disk = d;
        rows.push({ id: 'disk', label: 'Disk busy', sub: 'the Windows drive', before: Math.round(b.diskPct) + '%', beforeSub: '', after: Math.round(a.diskPct) + '%', afterSub: '', diff: d.text, same: d.same, better: d.better, yourCopyOnly: false });
      } else left.push('\u201cDisk busy\u201d is not shown: it could not be read both times.');
      if (X.isNum(b.startSec) && X.isNum(a.startSec)) {
        const d = startDiff(b.startSec, a.startSec);
        diffs.start = d;
        rows.push({ id: 'start', label: 'Time to start', sub: 'Your copy only', note: 'Windows\u2019 own record. Not yet proven dependable.', before: X.durLong(b.startSec), beforeSub: '', after: X.durLong(a.startSec), afterSub: '', diff: d.text, same: d.same, better: d.better, yourCopyOnly: true });
      } else left.push('\u201cTime to start\u201d is not shown: Windows did not record both starts.');
    }
  }

  // ---- the headline ----
  const since = inJob ? 'Since it came in' : 'Since the before reading';
  const whole = inJob ? ' (the whole ' + between.jobWord + ')' : '';
  let mark = 'ok';
  let headline = '';
  let sub = '';
  if (!fair) {
    mark = 'none';
    // "The low-spec changes have been put back" is said only of a run with no earlier Apply still in place.
    if (backSince) headline = (earlyN ? 'The low-spec changes made last have been put back' : 'The low-spec changes have been put back') + (i.back.left ? ' (' + i.back.left + ' left as ' + (i.back.left === 1 ? 'it is' : 'they are') + ')' : '') + (earlyN ? ', but ' + ec(earlyN) + (earlyLost === earlyN ? ' could not be put back' : earlyN === 1 ? ' has not been put back' : ' have not been put back') : '') + ', so no before-and-after figures are shown.';
    else if (!b && !a) headline = done ? done + ' ' + X.plural(done, 'change') + ' made. No idle readings were taken, so no figures are shown.' : 'No idle readings were taken, so there is nothing to compare.';
    else if (!a) headline = (done ? done + ' ' + X.plural(done, 'change') + ' made. ' : '') + 'There is no fair after reading, so no before-and-after figures are shown.';
    else headline = (done ? done + ' ' + X.plural(done, 'change') + ' made. ' : '') + 'There is no fair before reading, so no before-and-after figures are shown.';
    sub = backSince
      ? 'The readings were taken while the changes were in place, so they no longer describe this PC. For new figures, start again with a new before reading.'
      : 'The report lists what was changed and shows no before-and-after figures. It never fills the gap with a guess.';
    if (help.length) sub = help.join(' ') + ' ' + sub;
  } else {
    const bits = [];
    const worse = [];
    const m = diffs.memory;
    if (m && !m.same && !fitted.memory) (m.better ? bits : worse).push(n1(m.by) + ' GB ' + (m.better ? 'less' : 'more') + ' memory in use with nothing open');
    const s = diffs.startup;
    if (s && !s.same) (s.better ? bits : worse).push(s.by + ' ' + (s.better ? 'fewer' : 'more') + ' ' + X.plural(s.by, 'program') + ' starting with Windows');
    const dk = diffs.disk;
    if (dk && !dk.same && !bits.length && !worse.length) (dk.better ? bits : worse).push('the disk ' + dk.text.toLowerCase() + ' with nothing open');
    const anyGap = Object.values(diffs).some((d) => d && !d.same);
    if (bits.length || worse.length) {
      headline = since + whole + ': ' + X.listComma(bits.concat(worse)) + '.';
      mark = bits.length ? 'ok' : 'warn';
      if (m && X.isNum(b.memTotalGB) && X.isNum(a.memTotalGB)) {
        sub = 'Memory free with nothing open: ' + X.trim1(Math.max(0, b.memTotalGB - b.memUsedGB)) + ' GB ' + (inJob ? 'when it came in' : 'before') + ', ' + X.trim1(Math.max(0, a.memTotalGB - a.memUsedGB)) + ' GB now.';
      }
      sub += (sub ? ' ' : '') + (inJob ? 'These figures cover everything done in this job, not only the low-spec changes.' : 'These figures cover everything done between the two readings.');
    } else if (anyGap) {
      headline = since + whole + ': little changed with nothing open.';
      mark = 'same';
      sub = 'Both readings were fair. The table shows what moved; no saving in memory or start-up programs is claimed.';
    } else {
      headline = since + ': about the same.';
      mark = 'same';
      sub = 'Both readings were fair, and no gap was bigger than you get from reading the same PC twice.' + (done ? '' : ' This PC was already tidy.') + ' No saving is claimed.';
    }
  }

  // ---- what was done in between ----
  const did = [];
  // "Then put back" is said with what the put back left as it was, as the headline says it.
  if (done) did.push(done + ' low-spec ' + X.plural(done, 'change') + (backSince ? ' made, then put back' + (backLeft ? ' (' + backLeft + ' left as ' + (backLeft === 1 ? 'it is' : 'they are') + ')' : '') : ''));
  // Under "Done between the two readings" only what was made after the first reading
  // is listed: an earlier change made before it (a new before reading was taken with
  // the change in place) was not done in between. What to do about it is still said below.
  const inList = (e) => !fair || !X.isNum(b.at) || !X.isNum(e.at) || e.at >= b.at;
  const listLost = early.filter((e) => e.lost === true && inList(e)).reduce((n, e) => n + e.done, 0);
  const listThere = early.filter((e) => e.lost !== true && inList(e)).reduce((n, e) => n + e.done, 0);
  if (listLost) did.push(ec(listLost) + ' that could not be put back');
  if (listThere) did.push(ec(listThere) + ' not put back');
  if (between.removed) did.push(between.removedNames.length && between.removedNames.length <= 2 && between.removedNames.length === between.removed ? X.joinAnd(between.removedNames) + ' removed' : between.removed + ' ' + X.plural(between.removed, 'program') + ' removed');
  if (between.updates) did.push(between.updates + ' Windows ' + X.plural(between.updates, 'update') + ' installed');
  if (between.junkMb >= 100) did.push((between.junkMb >= 1024 ? X.trim1(between.junkMb / 1024) + ' GB' : Math.round(between.junkMb) + ' MB') + ' of junk files cleared');
  // With only one reading there is no "between": say what was done, and no more.
  let betweenLine = (fair ? 'Done between the two readings: ' : 'Done on this PC: ') + (did.length ? did.join(', ') + '.' : 'nothing that TM Toolset recorded.');
  if (!between.known) betweenLine += ' What else was done ' + (fair ? 'in between ' : '') + 'is not recorded' + (inJob ? '' : ', because no guided job was running') + '.';
  if (fair && diffs.startup && diffs.startup.better && applied) {
    const fewer = diffs.startup.by;
    const here = Math.min(applied.startup, fewer);
    if (here < fewer) betweenLine += ' Of the ' + fewer + ' start-up ' + X.plural(fewer, 'program') + ' that no longer ' + (fewer === 1 ? 'starts' : 'start') + ', ' + here + ' ' + (here === 1 ? 'was' : 'were') + ' switched off here; the other ' + (fewer - here) + ' went with a removed program or ' + (fewer - here === 1 ? 'was' : 'were') + ' switched off elsewhere.';
  }
  betweenLine += !fair || fitted.drive || fitted.memory
    ? ''
    : ' No drive or memory was fitted in between; if one had been, the disk and time-to-start rows would be left out.';
  // With figures on show the headline is about them: what to do about earlier changes is said here.
  if (fair && help.length) betweenLine += ' ' + help.join(' ');

  // ---- the customer's report ----
  const whatWeDid = [];
  const extras = applied ? applied.extras : [];
  const stopped = applied ? applied.startup : 0;
  const custRows = [];
  let custNote = '';
  if (applied && done && !(i.back && i.back.at > applied.at)) {
    if (fair) {
      if (stopped) whatWeDid.push('Stopped ' + stopped + ' ' + X.plural(stopped, 'program') + ' starting with Windows, so it has less to load when it starts.');
      const words = extras.map((id) => C.customerWord({ kind: 'fixed', id })).filter((w, k, l) => w && l.indexOf(w) === k);
      if (words.length) {
        whatWeDid.push('Switched off ' + words.length + ' background ' + X.plural(words.length, 'extra') + ' this computer can do without: ' + (words.length > 2 ? X.listComma(words) : X.joinAnd(words)) + '. ' + (words.length === 1 ? 'It' : 'All of them') + ' can be switched back on; just ask.');
      }
    } else {
      whatWeDid.push('We switched off ' + done + ' ' + X.plural(done, 'thing') + ' this computer does not need.');
    }
    for (const id of extras) {
      if (id === 'edge-bg') whatWeDid.push('Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.');
      if (id === 'chrome-bg') whatWeDid.push('Google Chrome now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.');
    }
  } else if (applied && backStill > 0 && i.back.open === true) {
    // Put back since, but for what that put back could not put back: those are still switched off on this
    // computer, and the customer is told so (a count; which they are is on the technician's put back card).
    whatWeDid.push('We switched off ' + backStill + ' ' + X.plural(backStill, 'thing') + ' this computer does not need.');
  }
  // Changes from an earlier Apply that were not put back are still part of what was done to this computer.
  if (earlyN) whatWeDid.push(whatWeDid.length ? 'Earlier in this visit we switched off ' + earlyN + ' other ' + X.plural(earlyN, 'thing') + ' this computer does not need.' : 'We switched off ' + earlyN + ' ' + X.plural(earlyN, 'thing') + ' this computer does not need.');
  if (fair) {
    const s = diffs.startup;
    if (s && s.better) custRows.push({ id: 'startup', label: 'Programs starting with Windows', before: String(b.startup), after: String(a.startup) });
    const m = diffs.memory;
    if (m && !m.same && m.better && !fitted.memory && X.isNum(b.memTotalGB) && X.isNum(a.memTotalGB)) {
      custRows.push({ id: 'memory', label: 'Memory free with nothing open', before: X.trim1(Math.max(0, b.memTotalGB - b.memUsedGB)) + ' GB of ' + X.trim1(b.memTotalGB) + ' GB', after: X.trim1(Math.max(0, a.memTotalGB - a.memUsedGB)) + ' GB of ' + X.trim1(a.memTotalGB) + ' GB' });
    }
    const dk = diffs.disk;
    if (dk && !dk.same && dk.better) {
      const kind = i.facts && i.facts.drive && i.facts.drive.kind === 'hdd' ? 'hard disk' : 'drive';
      custRows.push({ id: 'disk', label: 'How busy the ' + kind + ' is with nothing open', before: Math.round(b.diskPct) + '%', after: Math.round(a.diskPct) + '%' });
    }
    if (custRows.some((r) => r.id !== 'startup')) custNote = 'Measured with nothing open except our own tool, a few minutes after a restart, ' + (inJob ? 'when it came in and again after all our work' : 'before and after our work') + '. The figures will vary from day to day.';
  }

  // The advice quotes the latest idle reading ("Even now the disk is 14% busy").
  // Once the changes are put back no reading describes this PC as it is now,
  // so the advice is given from the parts alone, with no figure.
  const advice = upgradeAdvice(i.facts, i.band, backSince ? null : (a || b));

  // ---- the Syncro note: counts and figures, never a name ----
  // "Later put back": how many went back, how many were left as they are, and (so the
  // numbers add up to the changes made) how many were already back with nothing to do.
  // "0 left as they are" is not said: with nothing left, "all put back" or the counts say it.
  const laterBack = (bk, made) => {
    const nb = bk.back, nl = bk.left;
    const already = Math.max(0, made - nb - nl);
    if (!nl && !already) return ' Later put back: ' + (nb === made && made > 1 ? 'all ' + nb : nb) + ' put back.';
    const bits = [nb + ' put back'];
    if (already) bits.push(already + ' already back as ' + (already === 1 ? 'it was' : 'they were'));
    if (nl) bits.push(nl + ' left as ' + (nl === 1 ? 'it is' : 'they are'));
    return ' Later put back: ' + bits.join(', ') + '.';
  };
  const note = [];
  if (applied) {
    let s = 'Low-spec PC: ' + (done || applied.refused ? done + ' ' + X.plural(done, 'change') + ' made' : 'no changes made');
    if (applied.refused) s += ', ' + applied.refused + ' could not be made';
    s += '.';
    if (i.back && i.back.at > applied.at) s += i.back.unsure === true ? ' Later put back (how many went back was not recorded).' : laterBack(i.back, done);
    // The stick's note that the record was saved is a memory of the Apply, and is said as one. Where
    // the PC has since said the record cannot be used, that is said instead, with what to do.
    else if (applied.record && !lastLost) s += ' Undo record was saved on the PC when the changes were made.';
    if (lastLost) s += ' The undo record for ' + (backSince ? 'what was left' : done === 1 ? 'it' : done > 1 ? 'them' : 'what was changed') + ' could not be used when TM Toolset last looked. Switch ' + lastThem + ' back by hand in Windows if ' + (lastN > 1 ? 'they are' : 'it is') + ' not wanted.';
    note.push(s);
  }
  // Earlier Applies of this run that were not put back (counts only; "when TM Toolset last looked": a memory).
  if (earlyLost) note.push((applied ? '' : 'Low-spec PC: ') + ec(earlyLost) + ' could not be put back: the undo record could not be used when TM Toolset last looked. Switch ' + (earlyLost === 1 ? 'it' : 'them') + ' back by hand in Windows if ' + (earlyLost === 1 ? 'it is' : 'they are') + ' not wanted.');
  if (earlyThere) note.push((applied || earlyLost ? '' : 'Low-spec PC: ') + ec(earlyThere) + ' not put back: the undo record was on the PC when TM Toolset last looked.');
  if (fair) {
    const figs = [];
    if (rows.find((r) => r.id === 'memory')) figs.push('memory in use ' + X.trim1(b.memUsedGB) + ' GB to ' + X.trim1(a.memUsedGB) + ' GB');
    if (rows.find((r) => r.id === 'startup')) figs.push('start-up programs ' + b.startup + ' to ' + a.startup);
    if (rows.find((r) => r.id === 'disk')) figs.push('disk busy ' + Math.round(b.diskPct) + '% to ' + Math.round(a.diskPct) + '%');
    if (figs.length) note.push('At idle, before and after: ' + figs.join('; ') + '.');
    // The same honest line as on the page, wherever these figures go.
    if (figs.length && a.who === 'unchecked') note.push(WHO_UNCHECKED);
  } else if (backSince) note.push('No before-and-after figures: the changes were put back after the readings.');
  else if (applied) note.push('No before-and-after figures: there was not a fair idle reading both times.');

  const clock = typeof i.clock === 'function' ? i.clock : X.clock;
  const mins = [b, a].filter((f) => f && X.isNum(f.afterRestartMin)).map((f) => f.afterRestartMin).sort((x, y) => x - y);
  let method = '';
  if (fair) {
    method = 'Both readings are the middle value from three minutes with nothing open';
    if (mins.length === 2) method += ', ' + (mins[0] === mins[1] ? mins[0] : mins[0] + ' to ' + mins[1]) + ' minutes after a restart';
    if (b.mains === true && a.mains === true) method += ', on mains power';
    if (b.people === 1 && a.people === 1) method += ', with one person signed in';
    method += '.';
    // "The same person" is known only from the check made after the restart.
    if (a.who === 'unchecked') method += ' ' + WHO_UNCHECKED;
    method += ' TM Toolset itself is included, the same both times. ' + SAME_LINE;
  }

  return {
    fair, mark, headline, sub,
    columns: fair ? { before: (inJob ? 'When it came in, ' : 'Before, ') + clock(b.at), after: 'Now, ' + clock(a.at) } : null,
    rows,
    leftOut: left,
    method,
    between: betweenLine,
    advice,
    report: {
      // Lines for the customer report's own sections. Empty lists mean "add nothing".
      whatWeDid,
      rows: custRows,
      note: custNote,
      advisories: advice.customer,
    },
    syncroNote: note.join(' '),
    counts: { done, refused: applied ? applied.refused : 0, startup: stopped, extras: extras.length, earlier: earlyN, earlierLost: earlyLost },
    same: Object.assign({}, SAME),
  };
}

module.exports = { WHO_UNCHECKED, buildResult, unsureText, betweenFacts, fittedBetween, upgradeAdvice, memDiff, countDiff, cpuDiff, diskDiff, startDiff, SAME_LINE, JOB_WORDS };
