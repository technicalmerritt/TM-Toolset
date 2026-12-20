'use strict';

// Scam recovery: dates.
//
// Pure functions, no I/O. Three jobs:
//
//   1. Decide WHEN something first appeared on this PC from the dates a
//      collector row carries (firstSeen). Every date keeps the source it came
//      from, and some sources move when a program updates, so "first seen" is
//      the EARLIEST believable date and a moving date can never be the only
//      reason to call something new.
//   2. Read the times out of a remote tool's own log lines and turn them into
//      sessions (sessionsFromToolLogs). The log layouts are from desk research:
//      every one is bench-owed, so each session says how it was worked out.
//   3. Merge the dated facts behind every finding into one ordered list
//      (buildTimeline). A date that is missing or cannot be believed goes in
//      the "undated" list with the reason. Nothing is ever made up.

const S = require('./schema.js');

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Dates outside these limits are not believed. Windows gives 1601 or 1980 for
// "no date", and a PC with a flat clock battery writes dates far in the past.
// The future limit allows for a time-zone muddle (up to 14 hours) plus slack.
const DATE_LIMITS = Object.freeze({
  earliestUtc: '2000-01-01T00:00:00Z',
  futureSlackHours: 26,
});

// Plain UK English for each date source, as it reads in the timeline.
const SOURCE_LABELS = Object.freeze({
  'uninstall-installdate': 'install date Windows recorded (it changes when the program updates)',
  'reg-key-lastwrite': 'registry entry last changed',
  'file-created': 'file created on this PC',
  'file-modified': 'file last changed',
  'folder-created': 'folder created',
  'prefetch-created': 'first run recorded by Windows',
  'prefetch-modified': 'most recent run recorded by Windows',
  'process-start': 'started (it is running now)',
  'service-7045': 'background service installed',
  'event-time': 'event recorded by Windows',
  'pca-last-launch': 'last opened from the desktop',
  'pca-record': 'opened',
  'tool-log-line': 'line in the program\'s own log',
});

// A copied, unzipped or downloaded file can keep the "last changed" time it had
// on its maker's computer, so that time says nothing about when the file
// reached THIS PC. Every other source proves the thing was here by then.
const NOT_ARRIVAL = Object.freeze(['file-modified']);

// Sources that show the program RUNNING (as opposed to being present).
const RUN_SOURCES = Object.freeze(['prefetch-created', 'prefetch-modified', 'process-start', 'pca-last-launch', 'pca-record', 'tool-log-line']);

// Local time minus UTC, in minutes, as a collector's host block gives it. Real
// time zones run from -12:00 to +14:00; anything else is not an offset (a
// nonsense value must never move a printed date by centuries).
const OFFSET_MIN = -720;
const OFFSET_MAX = 840;
function usableOffset(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= OFFSET_MIN && v <= OFFSET_MAX ? v : null;
}

function toMs(utc) {
  if (!S.isIsoUtc(utc)) return null;
  const ms = Date.parse(utc);
  return Number.isFinite(ms) ? ms : null;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

/**
 * One date entry, checked.
 * @param {{utc: string, source: string}} entry
 * @param {{nowUtc?: string}} [opts]  nowUtc: when the scan ran; without it "in the future" is not tested
 * @returns {{ok: true, ms: number, utc: string, source: string, precision: string, resets: boolean}
 *          |{ok: false, reason: 'missing'|'not-a-date'|'unknown-source'|'too-old'|'in-the-future', source: string|null}}
 */
function readDate(entry, opts) {
  const e = entry && typeof entry === 'object' ? entry : null;
  const source = e && typeof e.source === 'string' ? e.source : null;
  if (!e || e.utc == null || e.utc === '') return { ok: false, reason: 'missing', source };
  const ms = toMs(e.utc);
  if (ms === null) return { ok: false, reason: 'not-a-date', source };
  if (!source || !Object.prototype.hasOwnProperty.call(S.DATE_SOURCES, source)) return { ok: false, reason: 'unknown-source', source: null };
  if (ms < Date.parse(DATE_LIMITS.earliestUtc)) return { ok: false, reason: 'too-old', source };
  const now = opts && opts.nowUtc ? toMs(opts.nowUtc) : null;
  if (now !== null && ms > now + DATE_LIMITS.futureSlackHours * HOUR) return { ok: false, reason: 'in-the-future', source };
  const def = S.DATE_SOURCES[source];
  return { ok: true, ms, utc: e.utc, source, precision: def.precision, resets: def.resets };
}

const UNDATED_REASONS = Object.freeze({
  'no-date': 'No date was recorded for this.',
  missing: 'The date is missing.',
  'not-a-date': 'The date could not be read.',
  'unknown-source': 'The date came from a source this version does not know.',
  'too-old': 'The date is too old to be real (Windows gives a date like this when it has none).',
  'in-the-future': 'The date is in the future, so the clock was wrong when it was written.',
  'local-time-offset-unknown': 'The log is in local time and this PC\'s time zone was not read, so its times may be out by some hours.',
  'no-time-in-line': 'No time could be read from the line.',
});

/**
 * When did this first appear on the PC?
 *
 * timing:
 *   'before'   a believable date shows it was here before the chosen date
 *   'inside'   every date is on or after the chosen date AND at least one of
 *              them is from a source that does not move when a program updates
 *   'unknown'  no date at all, or only dates that move (so it may simply have
 *              updated), or only a day-precision date on the chosen day itself
 *
 * @param {{utc: string, source: string}[]} dates
 * @param {{sinceUtc: string, nowUtc?: string}} opts
 */
function firstSeen(dates, opts) {
  const since = toMs(opts && opts.sinceUtc);
  if (since === null) throw new TypeError('firstSeen: sinceUtc must be an ISO UTC date');
  const good = [];
  const rejected = [];
  for (const d of Array.isArray(dates) ? dates : []) {
    const r = readDate(d, opts);
    if (r.ok) good.push(r); else rejected.push(r);
  }
  const arrival = good.filter((d) => !NOT_ARRIVAL.includes(d.source));
  // A day-precision date covers the whole day: it is "before" only when the
  // day (with a day's slack for the time zone) ended before the chosen date.
  const isBefore = (d) => (d.precision === 'day' ? d.ms + 2 * DAY <= since : d.ms < since);
  const before = arrival.filter(isBefore).sort((a, b) => a.ms - b.ms);
  const firm = arrival.filter((d) => !d.resets && d.precision !== 'day' && d.ms >= since).sort((a, b) => a.ms - b.ms);
  const pick = (d) => ({ utc: d.utc, source: d.source, precision: d.precision, resets: d.resets });

  if (before.length) {
    return { timing: 'before', utc: before[0].utc, source: before[0].source, precision: before[0].precision, basis: 'earliest-date', usable: arrival.map(pick), rejected };
  }
  if (firm.length) {
    const all = arrival.slice().sort((a, b) => a.ms - b.ms);
    // The earliest date of all may be one that moves; show the earliest firm one as the reason.
    return { timing: 'inside', utc: firm[0].utc, source: firm[0].source, precision: firm[0].precision, basis: 'earliest-date', earliestOfAllUtc: all[0].utc, usable: arrival.map(pick), rejected };
  }
  if (!arrival.length) {
    return { timing: 'unknown', utc: null, source: null, precision: null, basis: good.length ? 'only-file-changed-dates' : rejected.length ? 'no-believable-date' : 'no-dates', usable: [], rejected };
  }
  const all = arrival.slice().sort((a, b) => a.ms - b.ms);
  return { timing: 'unknown', utc: all[0].utc, source: all[0].source, precision: all[0].precision, basis: 'only-dates-that-move', usable: arrival.map(pick), rejected };
}

/** Does any date show the program running on or after the chosen date? */
function ranSince(dates, opts) {
  const since = toMs(opts && opts.sinceUtc);
  if (since === null) return false;
  for (const d of Array.isArray(dates) ? dates : []) {
    const r = readDate(d, opts);
    if (r.ok && RUN_SOURCES.includes(r.source) && r.ms >= since) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Remote tools' own logs
// ---------------------------------------------------------------------------

// How each artefact is read. Everything here is from desk research and is
// BENCH-OWED: the layouts, and above all whether a log is written in local
// time or UTC. An hour either way only matters right at the chosen date.
//   time     'local' (this PC's clock, turned into UTC with the host's
//            utcOffsetMinutes) or 'utc'
//   session  'cluster'  lines close together in time are one session
//            'line'     each line is one session (its first time = the start)
//            'line-start-end'  each line holds the start and the end
//            null       times are kept for the timeline but are not sessions
//   only     when set, just the lines that match count
//   dayFirst the log writes DD-MM-YYYY
// A line whose time cannot be read (DD/MM/YYYY, a 12-hour clock, a month
// name) is counted in undatedLines, never dropped quietly: judge.js treats a
// log with such lines, written to since the chosen date, as "may have been
// used since" (FC-12).
const TOOLLOG_READING = Object.freeze({
  'supremo.log-incoming': { time: 'local', session: 'cluster' },
  'supremo.log-client': { time: 'local', session: null },
  'supremo.log-reports': { time: 'local', session: 'cluster' },
  'supremo.log-filetransfer': { time: 'local', session: null },
  'supremo.log-service': { time: 'local', session: null },
  'anydesk.trace-connections': { time: 'utc', session: 'line', only: /^\s*incoming\b/i },
  'anydesk.trace-service': { time: 'utc', session: null },
  'anydesk.trace-ui': { time: 'utc', session: 'cluster', only: /incoming session|logged in from/i },
  'teamviewer.connections-incoming': { time: 'utc', session: 'line-start-end', dayFirst: true },
  'teamviewer.logfile': { time: 'local', session: null },
  'ultraviewer.log-incoming': { time: 'local', session: 'cluster' },
  'ultraviewer.log-connection': { time: 'local', session: null },
  'zoho-assist.log-temp': { time: 'local', session: 'cluster' },
  'zoho-assist.log-tray': { time: 'local', session: 'cluster' },
  'zoho-assist.log-unattended': { time: 'local', session: 'cluster' },
});

// Lines of one tool this close together are treated as one session.
const SESSION_RULES = Object.freeze({ gapMinutes: 30 });

const RE_YMD = /(\d{4})[-/.](\d{2})[-/.](\d{2})[ T,]+(\d{2}):(\d{2})(?::(\d{2}))?(?:[.:,](\d{1,3})(?!\d))?(Z)?/g;
const RE_DMY = /(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})/g;

function buildMs(y, mo, d, h, mi, s, ms) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;   // 31 February
  return t;
}

/**
 * Every time written in a log line, as milliseconds "as written" (not yet
 * moved to UTC), with whether the line itself marked it as UTC.
 * @param {string} line
 * @param {{dayFirst?: boolean}} [opts]
 * @returns {{ms: number, utcMarked: boolean}[]}
 */
function timesInLine(line, opts) {
  const text = typeof line === 'string' ? line : '';
  const out = [];
  if (opts && opts.dayFirst) {
    for (const m of text.matchAll(RE_DMY)) {
      const t = buildMs(+m[3], +m[2], +m[1], +m[4], +m[5], +m[6], 0);
      if (t !== null) out.push({ ms: t, utcMarked: false });
    }
    return out;
  }
  for (const m of text.matchAll(RE_YMD)) {
    const frac = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
    const t = buildMs(+m[1], +m[2], +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, frac);
    if (t !== null) out.push({ ms: t, utcMarked: m[8] === 'Z' });
  }
  return out;
}

/**
 * The dated lines of one remote.toollogs row.
 * @param {object} row  a toollog row (schema ROWS.toollog)
 * @param {{utcOffsetMinutes?: number|null}} [opts]  local time minus UTC, from the collector's host block
 * @returns {{tool: string|null, artefact: string, events: {utc: string, ms: number, endMs: number|null, text: string}[], undatedLines: number, reason: string|null, timeBasis: string|null}}
 *
 * timeBasis: 'utc-assumed', 'local-assumed', or 'local-offset-unknown' when
 * the log is in local time and the PC's time zone was not read. In that case
 * the lines are NOT dropped (FC-11): they are placed as if written in UTC,
 * which can be out by up to 14 hours either way, and `reason` says so. A line
 * that is a few hours out is far better than a session that vanishes.
 */
function toolLogEvents(row, opts) {
  const r = row && typeof row === 'object' ? row : {};
  const def = S.TOOLLOG_ARTEFACTS[r.artefact] || null;
  const reading = TOOLLOG_READING[r.artefact] || null;
  const out = { tool: def ? def.tool : null, artefact: String(r.artefact || ''), events: [], undatedLines: 0, reason: null, timeBasis: null };
  const lines = Array.isArray(r.lines) ? r.lines.filter((l) => typeof l === 'string' && l.trim()) : [];
  if (!def || !reading || def.read !== 'lines' || !lines.length) return out;

  const offset = usableOffset(opts && opts.utcOffsetMinutes);
  out.timeBasis = reading.time === 'utc' ? 'utc-assumed' : offset === null ? 'local-offset-unknown' : 'local-assumed';
  for (const line of lines) {
    if (reading.only && !reading.only.test(line)) continue;
    const times = timesInLine(line, reading);
    if (!times.length) { out.undatedLines += 1; out.reason = out.reason || 'no-time-in-line'; continue; }
    const fix = (t) => {
      if (t.utcMarked || reading.time === 'utc') return t.ms;
      if (offset === null) { out.reason = 'local-time-offset-unknown'; return t.ms; }
      return t.ms - offset * MINUTE;
    };
    const start = fix(times[0]);
    const end = reading.session === 'line-start-end' && times[1] ? fix(times[1]) : null;
    out.events.push({ utc: toIso(start), ms: start, endMs: end !== null && end >= start ? end : null, text: line.slice(0, S.TOOLLOG_MAX_LINE_CHARS) });
  }
  out.events.sort((a, b) => a.ms - b.ms);
  return out;
}

/**
 * Remote sessions, worked out from the tools' own logs.
 *
 * Each session: { id, tool, startUtc, endUtc, basis, timeBasis, approximate,
 * artefacts, lineCount }. `basis` says how it was found:
 *   'log-line'    the log has one line per session
 *   'log-lines'   lines close together in time (SESSION_RULES.gapMinutes)
 *   'file-times'  file dates only (Quick Assist's browser profile)
 *   'events'      Windows events written by the tool
 * `approximate` is true for everything but 'log-line'. endUtc equals startUtc
 * when only one time is known.
 *
 * @param {object[]} rows  remote.toollogs rows
 * @param {{utcOffsetMinutes?: number|null, nowUtc?: string}} [opts]
 */
function sessionsFromToolLogs(rows, opts) {
  const byTool = new Map();   // tool -> [{start, end, basis, timeBasis, artefact, lines}]
  const add = (tool, span) => { if (!byTool.has(tool)) byTool.set(tool, []); byTool.get(tool).push(span); };
  const gap = SESSION_RULES.gapMinutes * MINUTE;
  const clusters = new Map(); // tool -> [{ms, artefact, timeBasis}]
  const quick = {};

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const def = S.TOOLLOG_ARTEFACTS[row.artefact];
    if (!def) continue;
    const dateOf = (source) => {
      for (const d of Array.isArray(row.dates) ? row.dates : []) {
        if (d && d.source === source) { const r = readDate(d, opts); if (r.ok) return r.ms; }
      }
      return null;
    };
    if (def.read === 'lines') {
      const reading = TOOLLOG_READING[row.artefact];
      if (!reading || !reading.session) continue;
      const got = toolLogEvents(row, opts);
      for (const ev of got.events) {
        if (reading.session === 'cluster') {
          if (!clusters.has(def.tool)) clusters.set(def.tool, []);
          clusters.get(def.tool).push({ ms: ev.ms, artefact: row.artefact, timeBasis: got.timeBasis });
        } else {
          add(def.tool, { start: ev.ms, end: ev.endMs === null ? ev.ms : ev.endMs, basis: 'log-line', timeBasis: got.timeBasis, loose: got.timeBasis === 'local-offset-unknown', artefacts: [row.artefact], lines: 1 });
        }
      }
    } else if (def.read === 'events') {
      const t = dateOf('event-time');
      if (t !== null) {
        if (!clusters.has(def.tool)) clusters.set(def.tool, []);
        clusters.get(def.tool).push({ ms: t, artefact: row.artefact, timeBasis: 'event' });
      }
    } else if (def.tool === 'quick-assist') {
      if (row.artefact === 'quick-assist.first-session') quick.first = dateOf('file-created');
      if (row.artefact === 'quick-assist.last-session-start') quick.start = dateOf('file-modified');
      if (row.artefact === 'quick-assist.last-session-end') quick.end = dateOf('file-modified');
    }
  }

  for (const [tool, list] of clusters) {
    list.sort((a, b) => a.ms - b.ms);
    let cur = null;
    for (const ev of list) {
      if (cur && ev.ms - cur.end <= gap) {
        cur.end = ev.ms; cur.lines += 1;
        if (ev.timeBasis === 'local-offset-unknown') { cur.loose = true; cur.timeBasis = ev.timeBasis; }
        if (!cur.artefacts.includes(ev.artefact)) cur.artefacts.push(ev.artefact);
      } else {
        cur = { start: ev.ms, end: ev.ms, basis: ev.timeBasis === 'event' ? 'events' : 'log-lines', timeBasis: ev.timeBasis, loose: ev.timeBasis === 'local-offset-unknown', artefacts: [ev.artefact], lines: 1 };
        add(tool, cur);
      }
    }
  }
  if (quick.first != null) add('quick-assist', { start: quick.first, end: quick.first, basis: 'file-times', timeBasis: 'file-times', artefacts: ['quick-assist.first-session'], lines: 0 });
  if (quick.start != null) {
    const end = quick.end != null && quick.end >= quick.start ? quick.end : quick.start;
    add('quick-assist', { start: quick.start, end, basis: 'file-times', timeBasis: 'file-times', artefacts: ['quick-assist.last-session-start'], lines: 0 });
  }

  // One tool's sessions found two ways (a line each AND clustered lines) are
  // merged where they overlap, so the same visit is not counted twice.
  const sessions = [];
  for (const tool of Array.from(byTool.keys()).sort()) {
    const spans = byTool.get(tool).sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s.start <= last.end + (s.basis === 'log-line' && last.basis === 'log-line' ? 0 : gap)) {
        last.end = Math.max(last.end, s.end);
        last.lines += s.lines;
        if (s.loose) { last.loose = true; last.timeBasis = 'local-offset-unknown'; }
        for (const a of s.artefacts) if (!last.artefacts.includes(a)) last.artefacts.push(a);
        if (s.basis !== last.basis) last.basis = last.basis === 'log-line' || s.basis === 'log-line' ? 'log-line' : last.basis;
      } else {
        merged.push(Object.assign({}, s, { artefacts: s.artefacts.slice() }));
      }
    }
    merged.forEach((s, i) => {
      sessions.push({
        id: 'session:' + tool + ':' + (i + 1),
        tool,
        startUtc: toIso(s.start),
        endUtc: toIso(s.end),
        basis: s.basis,
        timeBasis: s.timeBasis,
        // Worked out rather than read, or read from a log whose time zone is not known.
        approximate: s.basis !== 'log-line' || s.loose === true,
        artefacts: s.artefacts,
        lineCount: s.lines,
      });
    });
  }
  return sessions;
}

// ---------------------------------------------------------------------------
// The timeline
// ---------------------------------------------------------------------------

/**
 * One ordered list of every dated fact behind the findings.
 *
 * Each finding's `evidence` list is read: { what, dates, checkIds }. Each
 * session (with a `findingId`) adds its start and, when different, its end.
 *
 * entries: { utc, source, sourceLabel, precision, moves, inWindow, findingId,
 *            checkIds, what }, oldest first. `moves` is true when the source
 *            is one that changes when a program updates.
 * undated: { findingId, checkIds, what, source, reason, reasonText } for a
 *            fact with no date or a date that cannot be believed.
 *
 * The same fact seen by two checks appears once, with both check ids.
 *
 * @param {{findings: object[], sessions?: object[], sinceUtc: string, nowUtc?: string}} input
 */
function buildTimeline(input) {
  const inp = input && typeof input === 'object' ? input : {};
  const since = toMs(inp.sinceUtc);
  if (since === null) throw new TypeError('buildTimeline: sinceUtc must be an ISO UTC date');
  const opts = { nowUtc: inp.nowUtc };
  const entries = new Map();
  const undated = new Map();
  let duplicates = 0;

  const union = (a, b) => { for (const x of b || []) if (!a.includes(x)) a.push(x); return a; };
  const addDated = (findingId, checkIds, what, r) => {
    const k = [findingId, r.utc, r.source, what].join('\u0001');
    const cur = entries.get(k);
    if (cur) { duplicates += 1; union(cur.checkIds, checkIds); return; }
    entries.set(k, {
      utc: r.utc, ms: r.ms, source: r.source, sourceLabel: SOURCE_LABELS[r.source] || r.source,
      precision: r.precision, moves: r.resets, inWindow: r.ms >= since,
      findingId, checkIds: (checkIds || []).slice(), what,
    });
  };
  const addUndated = (findingId, checkIds, what, source, reason) => {
    const k = [findingId, what, source || '', reason].join('\u0001');
    const cur = undated.get(k);
    if (cur) { duplicates += 1; union(cur.checkIds, checkIds); return; }
    undated.set(k, { findingId, checkIds: (checkIds || []).slice(), what, source: source || null, reason, reasonText: UNDATED_REASONS[reason] || UNDATED_REASONS['not-a-date'] });
  };

  for (const f of Array.isArray(inp.findings) ? inp.findings : []) {
    if (!f || typeof f !== 'object' || typeof f.id !== 'string') continue;
    for (const ev of Array.isArray(f.evidence) ? f.evidence : []) {
      if (!ev || typeof ev !== 'object') continue;
      const what = typeof ev.what === 'string' && ev.what ? ev.what : 'Something found by this check';
      const dates = Array.isArray(ev.dates) ? ev.dates : [];
      if (!dates.length) { addUndated(f.id, ev.checkIds, what, null, 'no-date'); continue; }
      for (const d of dates) {
        const r = readDate(d, opts);
        if (r.ok) addDated(f.id, ev.checkIds, what, r); else addUndated(f.id, ev.checkIds, what, r.source, r.reason);
      }
    }
  }
  for (const s of Array.isArray(inp.sessions) ? inp.sessions : []) {
    if (!s || typeof s !== 'object' || !s.findingId) continue;
    const name = s.toolName || s.tool || 'a remote tool';
    const about = s.approximate ? ' (worked out from its log)' : '';
    const start = readDate({ utc: s.startUtc, source: 'tool-log-line' }, opts);
    if (!start.ok) { addUndated(s.findingId, ['remote.toollogs'], 'Remote session: ' + name, 'tool-log-line', start.reason); continue; }
    addDated(s.findingId, ['remote.toollogs'], 'Remote session started: ' + name + about, start);
    const end = readDate({ utc: s.endUtc, source: 'tool-log-line' }, opts);
    if (end.ok && end.ms > start.ms) addDated(s.findingId, ['remote.toollogs'], 'Remote session ended: ' + name + about, end);
  }

  const sourceOrder = Object.keys(S.DATE_SOURCES);
  const list = Array.from(entries.values()).sort((a, b) =>
    a.ms - b.ms
    || sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source)
    || (a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0)
    || (a.what < b.what ? -1 : a.what > b.what ? 1 : 0));
  for (const e of list) delete e.ms;
  const loose = Array.from(undated.values());
  return {
    entries: list,
    undated: loose,
    counts: { dated: list.length, undated: loose.length, inWindow: list.filter((e) => e.inWindow).length, duplicatesDropped: duplicates },
  };
}

// ---------------------------------------------------------------------------
// Dates in words
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "10 Dec 2026 at 14:02" in the PC's own time when its offset is known,
 * otherwise in UTC and marked as such. Day-precision dates have no time.
 * @param {string} utc
 * @param {{utcOffsetMinutes?: number|null, precision?: string}} [opts]
 */
function formatWhen(utc, opts) {
  const ms = toMs(utc);
  if (ms === null) return 'an unknown date';
  const offset = usableOffset(opts && opts.utcOffsetMinutes);
  const day = opts && opts.precision === 'day';
  const d = new Date(ms + (offset === null || day ? 0 : offset * MINUTE));
  const date = d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  if (day) return date;
  const two = (n) => String(n).padStart(2, '0');
  return date + ' at ' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + (offset === null ? ' (UTC)' : '');
}

module.exports = {
  DATE_LIMITS, SOURCE_LABELS, NOT_ARRIVAL, RUN_SOURCES, UNDATED_REASONS, OFFSET_MIN, OFFSET_MAX, usableOffset,
  readDate, firstSeen, ranSince,
  TOOLLOG_READING, SESSION_RULES, timesInLine, toolLogEvents, sessionsFromToolLogs,
  buildTimeline, formatWhen,
};
