'use strict';

// Tests for src/main/scam/timeline.js: first-seen dates, sessions from remote
// tools' own logs, and the merged timeline.
// Run with: node --test test/scam/
//
// Everything here is made up (WIN-HELPDESK-04, the IDs, the log lines). The
// log layouts follow desk research and are bench-owed.

const test = require('node:test');
const assert = require('node:assert/strict');

const S = require('../../src/main/scam/schema.js');
const T = require('../../src/main/scam/timeline.js');

const SINCE = '2026-12-10T09:00:00Z';
const NOW = '2026-12-20T10:30:00Z';
const opts = { sinceUtc: SINCE, nowUtc: NOW };
const d = (utc, source) => ({ utc, source });

function toollog(artefact, lines, dates, over) {
  return Object.assign({ artefact, scope: 'machine', path: 'C:\\ProgramData\\Example\\log.txt', sizeBytes: 100, contentRead: lines.length > 0, lines, linesCut: false, value: null, eventId: null, dates: dates || [] }, over || {});
}

// ---------------------------------------------------------------------------
// Single dates
// ---------------------------------------------------------------------------

test('every date source in the contract has a plain label', () => {
  for (const k of Object.keys(S.DATE_SOURCES)) assert.ok(typeof T.SOURCE_LABELS[k] === 'string' && T.SOURCE_LABELS[k].length > 3, k);
  for (const k of T.NOT_ARRIVAL.concat(T.RUN_SOURCES)) assert.ok(S.DATE_SOURCES[k], k);
});

test('readDate accepts a believable date and says why it refuses the rest', () => {
  const good = T.readDate(d('2026-12-10T14:02:11Z', 'file-created'), opts);
  assert.deepEqual(good, { ok: true, ms: Date.parse('2026-12-10T14:02:11Z'), utc: '2026-12-10T14:02:11Z', source: 'file-created', precision: 'instant', resets: false });
  assert.equal(T.readDate(d('2026-12-10T00:00:00Z', 'uninstall-installdate'), opts).precision, 'day');
  assert.equal(T.readDate(d('2026-12-10T00:00:00Z', 'uninstall-installdate'), opts).resets, true);

  assert.equal(T.readDate(null, opts).reason, 'missing');
  assert.equal(T.readDate({ source: 'file-created' }, opts).reason, 'missing');
  assert.equal(T.readDate(d('', 'file-created'), opts).reason, 'missing');
  assert.equal(T.readDate(d('10/12/2026 14:02', 'file-created'), opts).reason, 'not-a-date');
  assert.equal(T.readDate(d('2026-12-10T14:02:11', 'file-created'), opts).reason, 'not-a-date', 'a date with no Z is not UTC');
  assert.equal(T.readDate(d('2026-12-10T14:02:11Z', 'made-up-source'), opts).reason, 'unknown-source');
  assert.equal(T.readDate(d('1601-01-01T00:00:00Z', 'file-created'), opts).reason, 'too-old');
  assert.equal(T.readDate(d('1980-01-01T00:00:00Z', 'file-created'), opts).reason, 'too-old');
  assert.equal(T.readDate(d('2027-03-01T00:00:00Z', 'file-created'), opts).reason, 'in-the-future');
  // Within the slack for a time-zone muddle: believed.
  assert.equal(T.readDate(d('2026-12-21T09:00:00Z', 'file-created'), opts).ok, true);
  // With no scan time the future is not tested.
  assert.equal(T.readDate(d('2027-03-01T00:00:00Z', 'file-created'), {}).ok, true);
  for (const reason of ['missing', 'not-a-date', 'unknown-source', 'too-old', 'in-the-future', 'no-date']) assert.ok(T.UNDATED_REASONS[reason], reason);
});

// ---------------------------------------------------------------------------
// First seen
// ---------------------------------------------------------------------------

test('first seen: any believable date before the chosen date wins, even one from a source that moves', () => {
  const fs = T.firstSeen([
    d('2026-12-12T03:00:00Z', 'file-created'),             // the updater replaced the file in the period
    d('2026-12-12T00:00:00Z', 'uninstall-installdate'),    // and Windows Installer rewrote this
    d('2026-12-12T03:00:05Z', 'reg-key-lastwrite'),
    d('2024-03-02T11:00:00Z', 'folder-created'),           // but the folder is old
  ], opts);
  assert.equal(fs.timing, 'before');
  assert.equal(fs.utc, '2024-03-02T11:00:00Z');
  assert.equal(fs.source, 'folder-created');

  const byKey = T.firstSeen([d('2026-12-12T03:00:00Z', 'file-created'), d('2025-01-05T08:00:00Z', 'reg-key-lastwrite')], opts);
  assert.equal(byKey.timing, 'before', 'a registry key last written before the date existed before the date');
  assert.equal(byKey.source, 'reg-key-lastwrite');
});

test('first seen: a file\'s "last changed" time says nothing about when it reached this PC', () => {
  // A download keeps the maker's build time as its last-changed time.
  const fs = T.firstSeen([d('2026-12-10T14:02:11Z', 'file-created'), d('2026-11-18T09:30:00Z', 'file-modified')], opts);
  assert.equal(fs.timing, 'inside');
  assert.equal(fs.utc, '2026-12-10T14:02:11Z');
  assert.equal(fs.source, 'file-created');

  const only = T.firstSeen([d('2026-11-18T09:30:00Z', 'file-modified')], opts);
  assert.equal(only.timing, 'unknown');
  assert.equal(only.utc, null);
  assert.equal(only.basis, 'only-file-changed-dates');
});

test('first seen: "new" needs a date that does not move when a program updates', () => {
  const moving = T.firstSeen([d('2026-12-12T00:00:00Z', 'uninstall-installdate'), d('2026-12-12T03:00:05Z', 'reg-key-lastwrite')], opts);
  assert.equal(moving.timing, 'unknown');
  assert.equal(moving.basis, 'only-dates-that-move');
  assert.equal(moving.utc, '2026-12-12T00:00:00Z');

  for (const source of Object.keys(S.DATE_SOURCES)) {
    const def = S.DATE_SOURCES[source];
    const fs = T.firstSeen([d('2026-12-12T03:00:05Z', source)], opts);
    const firm = !def.resets && def.precision !== 'day' && !T.NOT_ARRIVAL.includes(source);
    assert.equal(fs.timing, firm ? 'inside' : 'unknown', source);
  }
});

test('first seen: a day-precision date counts as "before" only when the whole day is clearly before', () => {
  // Same calendar day as the chosen date (09:00): cannot say which side.
  assert.equal(T.firstSeen([d('2026-12-10T00:00:00Z', 'uninstall-installdate')], opts).timing, 'unknown');
  assert.equal(T.firstSeen([d('2026-12-09T00:00:00Z', 'uninstall-installdate')], opts).timing, 'unknown');
  assert.equal(T.firstSeen([d('2026-12-07T00:00:00Z', 'uninstall-installdate')], opts).timing, 'before');
});

test('first seen: missing and unbelievable dates are set aside, never used and never invented', () => {
  const none = T.firstSeen([], opts);
  assert.deepEqual([none.timing, none.utc, none.source, none.basis], ['unknown', null, null, 'no-dates']);
  assert.equal(T.firstSeen(null, opts).timing, 'unknown');

  const junk = T.firstSeen([d('1601-01-01T00:00:00Z', 'file-created'), d('2031-01-01T00:00:00Z', 'folder-created'), d('nonsense', 'file-created'), null], opts);
  assert.equal(junk.timing, 'unknown');
  assert.equal(junk.utc, null);
  assert.equal(junk.basis, 'no-believable-date');
  assert.deepEqual(junk.rejected.map((r) => r.reason).sort(), ['in-the-future', 'missing', 'not-a-date', 'too-old']);

  // A 1601 date must not make something look old.
  const mixed = T.firstSeen([d('1601-01-01T00:00:00Z', 'file-created'), d('2026-12-10T14:02:11Z', 'file-created')], opts);
  assert.equal(mixed.timing, 'inside');

  assert.throws(() => T.firstSeen([], {}), TypeError);
  assert.throws(() => T.firstSeen([], { sinceUtc: 'last week' }), TypeError);
});

test('ranSince: only sources that show the program running count', () => {
  assert.equal(T.ranSince([d('2026-12-11T02:11:00Z', 'prefetch-modified')], opts), true);
  assert.equal(T.ranSince([d('2026-12-20T08:00:00Z', 'process-start')], opts), true);
  assert.equal(T.ranSince([d('2026-12-01T02:11:00Z', 'prefetch-modified')], opts), false);
  assert.equal(T.ranSince([d('2026-12-12T03:00:00Z', 'file-created'), d('2026-12-12T03:00:00Z', 'reg-key-lastwrite')], opts), false);
  assert.equal(T.ranSince([], opts), false);
});

// ---------------------------------------------------------------------------
// Times in log lines
// ---------------------------------------------------------------------------

test('timesInLine reads the layouts the tools use and refuses impossible dates', () => {
  const at = (line, o) => T.timesInLine(line, o).map((t) => new Date(t.ms).toISOString());
  assert.deepEqual(at('2026-12-10 14:08:31:204 [Incoming] Connection from computer WIN-HELPDESK-04'), ['2026-12-10T14:08:31.204Z']);
  assert.deepEqual(at('Incoming    2026-12-10, 14:09    User    123456789    123456789'), ['2026-12-10T14:09:00.000Z']);
  assert.deepEqual(at('2026/12/10 14:08:31.2 something'), ['2026-12-10T14:08:31.200Z']);
  assert.deepEqual(at('info 2026-12-10T14:08:31Z done'), ['2026-12-10T14:08:31.000Z']);
  assert.equal(T.timesInLine('info 2026-12-10T14:08:31Z done')[0].utcMarked, true);
  assert.deepEqual(at('2026-02-31 10:00:00 never happened'), []);
  assert.deepEqual(at('2026-13-01 10:00:00'), []);
  assert.deepEqual(at('2026-12-10 25:00:00'), []);
  assert.deepEqual(at('no time here'), []);
  assert.deepEqual(at(null), []);
  // TeamViewer writes day first, with the start and the end on one line.
  assert.deepEqual(at('987654321\tWIN-HELPDESK-04\t10-12-2026 14:08:31\t10-12-2026 14:52:40\tSam Carter\tRemoteControl\t{00000000-0000-0000-0000-000000000001}', { dayFirst: true }),
    ['2026-12-10T14:08:31.000Z', '2026-12-10T14:52:40.000Z']);
  // A day-first date is NOT guessed at for other tools: it could be month first.
  assert.deepEqual(at('10-12-2026 14:08:31 something'), []);
});

test('tool log lines: local time is turned into UTC with the PC\'s offset; with no offset the lines are kept and marked, never dropped', () => {
  const row = toollog('supremo.log-incoming', ['2026-07-10 14:08:31:204 [Incoming] Connection from computer WIN-HELPDESK-04', 'A line with no time on it']);
  const bst = T.toolLogEvents(row, { utcOffsetMinutes: 60 });
  assert.equal(bst.tool, 'supremo');
  assert.equal(bst.timeBasis, 'local-assumed');
  assert.deepEqual(bst.events.map((e) => e.utc), ['2026-07-10T13:08:31.204Z']);
  assert.equal(bst.undatedLines, 1);

  // After review (FC-11): the old expectation here was "no events, both lines
  // undated", which made a session inside the window vanish and the tool read
  // as not used since. The lines are now placed as written and marked.
  const unknown = T.toolLogEvents(row, {});
  assert.deepEqual(unknown.events.map((e) => e.utc), ['2026-07-10T14:08:31.204Z']);
  assert.equal(unknown.undatedLines, 1, 'only the line with no time on it');
  assert.equal(unknown.reason, 'local-time-offset-unknown');
  assert.equal(unknown.timeBasis, 'local-offset-unknown');
  // An offset no time zone has is treated as unknown, not applied.
  for (const bad of [100000, -100000, 841, -721, NaN, Infinity, '60']) {
    assert.equal(T.toolLogEvents(row, { utcOffsetMinutes: bad }).timeBasis, 'local-offset-unknown', String(bad));
  }
  assert.equal(T.usableOffset(840), 840);
  assert.equal(T.usableOffset(-720), -720);

  // A log this file treats as UTC needs no offset.
  const any = T.toolLogEvents(toollog('anydesk.trace-connections', ['Incoming    2026-12-10, 14:09    User    123456789    123456789', 'Outgoing    2026-12-11, 10:00    User    1    1']), {});
  assert.equal(any.timeBasis, 'utc-assumed');
  assert.deepEqual(any.events.map((e) => e.utc), ['2026-12-10T14:09:00.000Z'], 'outgoing lines are not incoming sessions');
});

test('tool log lines: files read for their dates only, unknown artefacts and odd rows give nothing', () => {
  assert.deepEqual(T.toolLogEvents(toollog('anydesk.conf-service', []), { utcOffsetMinutes: 0 }).events, []);
  assert.deepEqual(T.toolLogEvents(toollog('made-up.artefact', ['2026-12-10 14:08:31 x']), { utcOffsetMinutes: 0 }).events, []);
  assert.deepEqual(T.toolLogEvents(null, {}).events, []);
  assert.deepEqual(T.toolLogEvents({ artefact: 'supremo.log-incoming', lines: 'not a list' }, { utcOffsetMinutes: 0 }).events, []);
  // Every artefact that is read as lines has a reading rule.
  for (const [id, def] of Object.entries(S.TOOLLOG_ARTEFACTS)) if (def.read === 'lines') assert.ok(T.TOOLLOG_READING[id], id + ' has no reading rule');
  for (const id of Object.keys(T.TOOLLOG_READING)) assert.ok(S.TOOLLOG_ARTEFACTS[id], id + ' is not an artefact in the contract');
});

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const SUPREMO_LINES = [
  '2026-12-10 14:08:31:204 [Incoming] Connection from computer WIN-HELPDESK-04',
  '2026-12-10 14:21:07:880 [Incoming] Session active',
  '2026-12-10 14:44:12:310 [Incoming] Session active',
  '2026-12-10 14:52:40:101 [Incoming] Connection closed',
  '2026-12-11 02:11:19:455 [Incoming] Connection from computer WIN-HELPDESK-04',
  '2026-12-11 02:34:50:012 [Incoming] Connection closed',
];

test('sessions: Supremo log lines close together are one session; a gap makes another', () => {
  const sessions = T.sessionsFromToolLogs([toollog('supremo.log-incoming', SUPREMO_LINES), toollog('supremo.log-service', ['2026-12-10 14:06:09:000 Service installed'])], { utcOffsetMinutes: 0 });
  assert.equal(sessions.length, 2, 'the service log is not a session log');
  assert.deepEqual(sessions.map((s) => [s.id, s.tool, s.startUtc, s.endUtc]), [
    ['session:supremo:1', 'supremo', '2026-12-10T14:08:31.204Z', '2026-12-10T14:52:40.101Z'],
    ['session:supremo:2', 'supremo', '2026-12-11T02:11:19.455Z', '2026-12-11T02:34:50.012Z'],
  ]);
  for (const s of sessions) {
    assert.equal(s.basis, 'log-lines');
    assert.equal(s.approximate, true, 'a session worked out from clustered lines says it is approximate');
    assert.equal(s.timeBasis, 'local-assumed');
    assert.deepEqual(s.artefacts, ['supremo.log-incoming']);
  }
  assert.equal(sessions[0].lineCount, 4);
  assert.equal(T.SESSION_RULES.gapMinutes, 30);
});

test('sessions: two Supremo logs describing the same visit are one session', () => {
  const sessions = T.sessionsFromToolLogs([
    toollog('supremo.log-incoming', SUPREMO_LINES.slice(0, 4)),
    toollog('supremo.log-reports', ['2026-12-10 14:08:35:000 Report queued: session start', '2026-12-10 14:53:01:000 Report queued: session end']),
  ], { utcOffsetMinutes: 0 });
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0].artefacts.sort(), ['supremo.log-incoming', 'supremo.log-reports']);
  assert.equal(sessions[0].endUtc, '2026-12-10T14:53:01.000Z');
});

test('sessions: TeamViewer gives start and end per line; AnyDesk gives a start per line', () => {
  const tv = T.sessionsFromToolLogs([toollog('teamviewer.connections-incoming', [
    '987654321\tWIN-HELPDESK-04\t10-12-2026 14:08:31\t10-12-2026 14:52:40\tSam Carter\tRemoteControl\t{00000000-0000-0000-0000-000000000001}',
    '987654321\tWIN-HELPDESK-04\t11-12-2026 02:11:19\t11-12-2026 02:34:50\tSam Carter\tRemoteControl\t{00000000-0000-0000-0000-000000000002}',
  ])], {});
  assert.deepEqual(tv.map((s) => [s.startUtc, s.endUtc, s.basis, s.approximate]), [
    ['2026-12-10T14:08:31.000Z', '2026-12-10T14:52:40.000Z', 'log-line', false],
    ['2026-12-11T02:11:19.000Z', '2026-12-11T02:34:50.000Z', 'log-line', false],
  ]);
  const ad = T.sessionsFromToolLogs([toollog('anydesk.trace-connections', ['Incoming    2026-12-10, 14:09    User    123456789    123456789', 'Incoming    2026-12-10, 14:20    User    123456789    123456789'])], {});
  assert.equal(ad.length, 2, 'two lines are two sessions: each line is one connection');
  assert.equal(ad[0].endUtc, ad[0].startUtc);
});

test('sessions: Quick Assist comes from file dates only, and Chrome Remote Desktop from its events', () => {
  const qa = T.sessionsFromToolLogs([
    toollog('quick-assist.first-session', [], [d('2026-12-10T14:05:00Z', 'file-created'), d('2026-12-10T14:40:00Z', 'file-modified')], { scope: 'profile' }),
    toollog('quick-assist.last-session-start', [], [d('2026-12-10T14:05:00Z', 'file-created'), d('2026-12-12T19:00:00Z', 'file-modified')], { scope: 'profile' }),
    toollog('quick-assist.last-session-end', [], [d('2026-12-10T14:05:00Z', 'file-created'), d('2026-12-12T19:25:00Z', 'file-modified')], { scope: 'profile' }),
  ], {});
  assert.deepEqual(qa.map((s) => [s.tool, s.startUtc, s.endUtc, s.basis]), [
    ['quick-assist', '2026-12-10T14:05:00.000Z', '2026-12-10T14:05:00.000Z', 'file-times'],
    ['quick-assist', '2026-12-12T19:00:00.000Z', '2026-12-12T19:25:00.000Z', 'file-times'],
  ]);
  const crd = T.sessionsFromToolLogs([
    toollog('chrome-remote-desktop.events', ['client@example.com/chromoting_ftl_abc'], [d('2026-12-10T14:10:00Z', 'event-time')], { eventId: 1 }),
    toollog('chrome-remote-desktop.events', ['client@example.com/chromoting_ftl_abc'], [d('2026-12-10T14:30:00Z', 'event-time')], { eventId: 2 }),
    toollog('chrome-remote-desktop.host-json', [], [d('2026-12-10T14:09:00Z', 'file-created')]),
  ], {});
  assert.equal(crd.length, 1);
  assert.deepEqual([crd[0].startUtc, crd[0].endUtc, crd[0].basis], ['2026-12-10T14:10:00.000Z', '2026-12-10T14:30:00.000Z', 'events']);
});

test('sessions: nothing usable gives no sessions, never a guess', () => {
  assert.deepEqual(T.sessionsFromToolLogs([], {}), []);
  assert.deepEqual(T.sessionsFromToolLogs(null, {}), []);
  // After review (FC-11): local time with no offset is still shown, marked approximate.
  const loose = T.sessionsFromToolLogs([toollog('supremo.log-incoming', SUPREMO_LINES)], {});
  assert.ok(loose.length >= 1, 'the session is kept');
  assert.ok(loose.every((s) => s.approximate === true && s.timeBasis === 'local-offset-unknown'));
  assert.deepEqual(T.sessionsFromToolLogs([toollog('supremo.log-incoming', ['no time', 'none here either'])], { utcOffsetMinutes: 0 }), []);
  assert.deepEqual(T.sessionsFromToolLogs([toollog('quick-assist.last-session-start', [], [d('1601-01-01T00:00:00Z', 'file-modified')])], {}), []);
  assert.deepEqual(T.sessionsFromToolLogs([{ artefact: 'made-up' }, null, 7], {}), []);
});

// ---------------------------------------------------------------------------
// The timeline
// ---------------------------------------------------------------------------

function findings() {
  return [
    {
      id: 'tool:supremo',
      evidence: [
        { what: 'Program file: Supremo.exe', checkIds: ['remote.files', 'newprog.files'], dates: [d('2026-12-10T14:02:11Z', 'file-created'), d('2026-11-18T09:30:00Z', 'file-modified')] },
        { what: 'Background service: Supremo Service', checkIds: ['remote.services'], dates: [d('2026-12-10T14:06:09Z', 'service-7045'), d('2026-12-10T14:06:10Z', 'reg-key-lastwrite')] },
        // The same fact again, as another check saw it.
        { what: 'Background service: Supremo Service', checkIds: ['newprog.services'], dates: [d('2026-12-10T14:06:09Z', 'service-7045')] },
        { what: 'Service running now: SupremoService', checkIds: ['quick.services'], dates: [] },
        { what: 'Installed program: Supremo', checkIds: ['remote.uninstall'], dates: [d('1601-01-01T00:00:00Z', 'reg-key-lastwrite'), d('2030-01-01T00:00:00Z', 'folder-created'), d('rubbish', 'uninstall-installdate'), d('2026-12-10T00:00:00Z', 'uninstall-installdate')] },
      ],
    },
    {
      id: 'prog:c:\\users\\sam carter\\appdata\\roaming\\winhelper\\winhelper.exe',
      evidence: [{ what: 'Program file: winhelper.exe', checkIds: ['remote.files'], dates: [d('2026-12-10T14:31:40Z', 'file-created')] }],
    },
    { id: 'check:newprog.pca', evidence: [] },
    null,
    { evidence: [{ what: 'no id', dates: [d('2026-12-10T14:31:40Z', 'file-created')] }] },
  ];
}

test('timeline: one ordered list, each entry tied to its finding, with the source in words', () => {
  const tl = T.buildTimeline({ findings: findings(), sinceUtc: SINCE, nowUtc: NOW });
  const times = tl.entries.map((e) => Date.parse(e.utc));
  assert.deepEqual(times, times.slice().sort((a, b) => a - b), 'oldest first');
  assert.deepEqual(tl.entries.map((e) => [e.utc, e.source, e.findingId.split(':')[0]]), [
    ['2026-11-18T09:30:00Z', 'file-modified', 'tool'],
    ['2026-12-10T00:00:00Z', 'uninstall-installdate', 'tool'],
    ['2026-12-10T14:02:11Z', 'file-created', 'tool'],
    ['2026-12-10T14:06:09Z', 'service-7045', 'tool'],
    ['2026-12-10T14:06:10Z', 'reg-key-lastwrite', 'tool'],
    ['2026-12-10T14:31:40Z', 'file-created', 'prog'],
  ]);
  for (const e of tl.entries) {
    assert.equal(e.sourceLabel, T.SOURCE_LABELS[e.source]);
    assert.equal(e.inWindow, Date.parse(e.utc) >= Date.parse(SINCE));
    assert.ok(e.findingId && e.what);
    assert.ok(!('ms' in e));
  }
  assert.equal(tl.entries[0].moves, true);
  assert.equal(tl.entries[1].precision, 'day');
  assert.equal(tl.entries[3].moves, false);
});

test('timeline: the same fact from two checks appears once, with both check ids', () => {
  const tl = T.buildTimeline({ findings: findings(), sinceUtc: SINCE, nowUtc: NOW });
  const svc = tl.entries.filter((e) => e.source === 'service-7045');
  assert.equal(svc.length, 1);
  assert.deepEqual(svc[0].checkIds, ['remote.services', 'newprog.services']);
  assert.equal(tl.counts.duplicatesDropped, 1);
  assert.equal(tl.counts.dated, tl.entries.length);
  assert.equal(tl.counts.undated, tl.undated.length);
});

test('timeline: missing and unbelievable dates go in the undated list with the reason, and are never invented', () => {
  const tl = T.buildTimeline({ findings: findings(), sinceUtc: SINCE, nowUtc: NOW });
  assert.deepEqual(tl.undated.map((u) => [u.what, u.source, u.reason]), [
    ['Service running now: SupremoService', null, 'no-date'],
    ['Installed program: Supremo', 'reg-key-lastwrite', 'too-old'],
    ['Installed program: Supremo', 'folder-created', 'in-the-future'],
    ['Installed program: Supremo', 'uninstall-installdate', 'not-a-date'],
  ]);
  for (const u of tl.undated) { assert.equal(u.findingId, 'tool:supremo'); assert.ok(u.reasonText.length > 10); assert.ok(!('utc' in u)); }
  // Every dated entry is one of the dates that went in: nothing was made up.
  const given = new Set(findings().filter(Boolean).flatMap((f) => (f.evidence || []).flatMap((ev) => ev.dates.map((x) => x.utc))));
  for (const e of tl.entries) assert.ok(given.has(e.utc), e.utc);
  assert.ok(!tl.entries.some((e) => /1601|2030/.test(e.utc)));
});

test('timeline: sessions are added for the finding they belong to; a finding with no id and a session with none are left out', () => {
  const sessions = [
    { id: 'session:supremo:1', tool: 'supremo', toolName: 'Supremo', findingId: 'tool:supremo', startUtc: '2026-12-10T14:08:31.204Z', endUtc: '2026-12-10T14:52:40.101Z', approximate: true },
    { id: 'session:anydesk:1', tool: 'anydesk', toolName: 'AnyDesk', findingId: 'tool:anydesk', startUtc: '2026-12-10T14:09:00.000Z', endUtc: '2026-12-10T14:09:00.000Z', approximate: false },
    { id: 'session:x:1', tool: 'x', startUtc: '2026-12-10T14:09:00.000Z', endUtc: '2026-12-10T14:09:00.000Z' },
    { id: 'session:bad:1', tool: 'bad', findingId: 'tool:bad', startUtc: 'unknown', endUtc: 'unknown' },
  ];
  const tl = T.buildTimeline({ findings: [], sessions, sinceUtc: SINCE, nowUtc: NOW });
  assert.deepEqual(tl.entries.map((e) => [e.utc, e.findingId, e.what]), [
    ['2026-12-10T14:08:31.204Z', 'tool:supremo', 'Remote session started: Supremo (worked out from its log)'],
    ['2026-12-10T14:09:00.000Z', 'tool:anydesk', 'Remote session started: AnyDesk'],
    ['2026-12-10T14:52:40.101Z', 'tool:supremo', 'Remote session ended: Supremo (worked out from its log)'],
  ]);
  assert.ok(tl.entries.every((e) => e.source === 'tool-log-line'));
  assert.deepEqual(tl.undated.map((u) => [u.findingId, u.reason]), [['tool:bad', 'not-a-date']]);
});

test('timeline: empty and odd input', () => {
  assert.deepEqual(T.buildTimeline({ findings: [], sinceUtc: SINCE }), { entries: [], undated: [], counts: { dated: 0, undated: 0, inWindow: 0, duplicatesDropped: 0 } });
  assert.deepEqual(T.buildTimeline({ sinceUtc: SINCE }).entries, []);
  assert.throws(() => T.buildTimeline({ findings: [] }), TypeError);
  assert.throws(() => T.buildTimeline(null), TypeError);
});

test('formatWhen: the PC\'s own time when its offset is known, UTC and marked otherwise', () => {
  assert.equal(T.formatWhen('2026-12-10T14:02:11Z', { utcOffsetMinutes: 0 }), '10 Dec 2026 at 14:02');
  assert.equal(T.formatWhen('2026-07-10T23:30:00Z', { utcOffsetMinutes: 60 }), '11 Jul 2026 at 00:30');
  assert.equal(T.formatWhen('2026-12-10T14:02:11Z', {}), '10 Dec 2026 at 14:02 (UTC)');
  assert.equal(T.formatWhen('2026-12-10T00:00:00Z', { utcOffsetMinutes: -300, precision: 'day' }), '10 Dec 2026');
  assert.equal(T.formatWhen('whenever', {}), 'an unknown date');
});
