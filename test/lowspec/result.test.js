'use strict';
// Low-spec PC: the result. The sums, "about the same", rows left out, the
// technician's rows and the customer's rows, and the lines for the report.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { LS, PLANTED } = require('./helpers');
const R = require(path.join(LS, 'result'));
const { SAME } = require(path.join(LS, 'thresholds'));
const { cleanFacts } = require(path.join(LS, 'facts'));
const { bandOf } = require(path.join(LS, 'bands'));

const GIB = 1024 ** 3;
const T0 = new Date(2026, 11, 29, 10, 42).getTime();
const before = (o) => Object.assign({ at: T0, memUsedGB: 3.2, memTotalGB: 3.9, cpuPct: 6, diskPct: 38, procs: 151, startup: 11, startSec: 161, afterRestartMin: 14, mains: true, people: 1, ownMemGB: 0.3, touches: 0 }, o || {});
const after = (o) => Object.assign({ at: T0 + 109 * 60000, memUsedGB: 2.5, memTotalGB: 3.9, cpuPct: 5, diskPct: 14, procs: 121, startup: 8, startSec: 118, afterRestartMin: 13, mains: true, people: 1, ownMemGB: 0.3, touches: 0 }, o || {});
const applied = (o) => Object.assign({ at: T0 + 60000, record: 'ls-20261229-104500-0a1b', done: 5, refused: 1, already: 0, startup: 2, extras: ['widgets', 'edge-bg', 'effects'], restorePoint: true, restoreAt: T0 + 61000 }, o || {});
const job = (o) => Object.assign({ job: 'tuneup', startedAt: T0 - 600000, part: '', changes: { debloat: { n: 1, names: ['McAfee LiveSafe'] }, cleanup: { mb: 4403 }, startup: { off: [] } }, updates: { installedSince: 6 } }, o || {});
const facts = cleanFacts({ ok: true, build: 26100, caption: 'Windows 11 Home', home: true, memory: { usableBytes: 3.9 * GIB, fittedBytes: 4 * GIB, sticks: [4 * GIB], slots: 2 }, cpu: { name: 'Intel(R) Core(TM) i3-8130U CPU @ 2.20GHz', cores: 2, threads: 4, mhz: 2208 }, drive: { letter: 'C:', kind: 'hdd', sizeBytes: 1000204886016, rpm: 5400, volBytes: 930 * GIB, freeBytes: 716 * GIB }, managed: {}, laptop: true, battery: true });
const sample = (o) => R.buildResult(Object.assign({ before: before(), after: after(), applied: applied(), job: job(), parts: { before: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 }, after: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 } }, facts, band: bandOf(facts) }, o || {}));
const row = (r, id) => r.rows.find((x) => x.id === id);

test('the sample PC: the headline, the six rows and each difference', () => {
  const r = sample();
  assert.strictEqual(r.fair, true);
  assert.strictEqual(r.headline, 'Since it came in (the whole tune-up): 0.7 GB less memory in use with nothing open, and 3 fewer programs starting with Windows.');
  assert.match(r.sub, /^Memory free with nothing open: 0\.7 GB when it came in, 1\.4 GB now\./);
  assert.deepStrictEqual(r.columns, { before: 'When it came in, 10:42', after: 'Now, 12:31' });
  assert.deepStrictEqual(r.rows.map((x) => [x.id, x.before, x.after, x.diff]), [
    ['memory', '3.2 GB', '2.5 GB', '0.7 GB less'],
    ['startup', '11', '8', '3 fewer'],
    ['procs', '151', '121', '30 fewer'],
    ['cpu', '6%', '5%', 'About the same'],
    ['disk', '38%', '14%', 'Much less busy'],
    ['start', '2 min 41 s', '1 min 58 s', '43 s quicker'],
  ]);
  assert.strictEqual(row(r, 'memory').beforeSub, '82%');
  assert.strictEqual(row(r, 'memory').afterSub, '64%');
  assert.deepStrictEqual(r.leftOut, []);
  assert.match(r.method, /^Both readings are the middle value from three minutes with nothing open, 13 to 14 minutes after a restart, on mains power, with one person signed in\./);
});

test('"about the same": a gap smaller than the provisional sizes is not stated as a difference', () => {
  assert.strictEqual(SAME.provisional, true);
  assert.deepStrictEqual({ m: SAME.memGB, c: SAME.cpuPoints, d: SAME.diskPoints, p: SAME.processes, s: SAME.startSec }, { m: 0.2, c: 3, d: 10, p: 10, s: 15 });
  // Just under each size: about the same. At the size: stated.
  assert.strictEqual(R.memDiff(3.2, 3.1).same, true);
  assert.strictEqual(R.memDiff(3.2, 3.0).text, '0.2 GB less');
  assert.strictEqual(R.memDiff(3.0, 3.4).text, '0.4 GB more');
  assert.strictEqual(R.memDiff(3.0, 3.4).better, false);
  assert.strictEqual(R.cpuDiff(6, 4).same, true);
  assert.strictEqual(R.cpuDiff(6, 3).text, '3 points less busy');
  assert.strictEqual(R.cpuDiff(6, 12).text, '6 points busier');
  assert.strictEqual(R.diskDiff(38, 29).same, true);
  assert.strictEqual(R.diskDiff(38, 28).text, 'Less busy');
  assert.strictEqual(R.diskDiff(38, 18).text, 'Much less busy');
  assert.strictEqual(R.diskDiff(10, 35).text, 'Much busier');
  assert.strictEqual(R.countDiff(151, 142, SAME.processes).same, true);
  assert.strictEqual(R.countDiff(151, 141, SAME.processes).text, '10 fewer');
  assert.strictEqual(R.startDiff(161, 147).same, true);
  assert.strictEqual(R.startDiff(161, 146).text, '15 s quicker');
  assert.strictEqual(R.startDiff(100, 190).text, '1 min 30 s slower');
  // A count of start-up programs is exact: one fewer is one fewer.
  assert.strictEqual(R.countDiff(11, 10, 0).text, '1 fewer');
  assert.strictEqual(R.countDiff(11, 11, 0).text, 'The same');
  assert.match(R.SAME_LINE, /memory 0\.2 GB, processor 3 points, disk 10 points, background processes 10, time to start 15 seconds\. These sizes are a first guess, not yet proven/);
});

test('an already tidy PC: about the same, and no saving is claimed anywhere', () => {
  const r = sample({ after: after({ memUsedGB: 3.1, cpuPct: 6, diskPct: 35, procs: 149, startup: 11, startSec: 158 }), applied: applied({ done: 0, refused: 0, startup: 0, extras: [], record: '' }) });
  assert.strictEqual(r.headline, 'Since it came in: about the same.');
  assert.strictEqual(r.mark, 'same');
  assert.match(r.sub, /No saving is claimed\.$/);
  assert.ok(r.rows.every((x) => x.same === true));
  assert.deepStrictEqual(r.report.rows, []);
  assert.deepStrictEqual(r.report.whatWeDid, []);
  assert.strictEqual(r.report.note, '');
});

test('worse is said as plainly as better', () => {
  const r = sample({ after: after({ memUsedGB: 3.6, startup: 12 }), applied: applied({ done: 0, startup: 0, extras: [], record: '' }) });
  assert.strictEqual(r.headline, 'Since it came in (the whole tune-up): 0.4 GB more memory in use with nothing open, and 1 more program starting with Windows.');
  assert.strictEqual(r.mark, 'warn');
  assert.deepStrictEqual(r.report.rows.filter((x) => x.id === 'memory' || x.id === 'startup'), [], 'the customer report shows no row that got worse');
});

test('no fair reading: the changes are listed and no figure is shown or guessed', () => {
  for (const [b, a, re] of [[before(), null, /no fair after reading/], [null, after(), /no fair before reading/], [null, null, /No idle readings were taken/]]) {
    const r = sample({ before: b, after: a });
    assert.strictEqual(r.fair, false);
    assert.deepStrictEqual(r.rows, []);
    assert.strictEqual(r.columns, null);
    assert.match(r.headline, re);
    assert.match(r.headline, /^5 changes made\./);
    assert.match(r.sub, /never fills the gap with a guess/);
    assert.deepStrictEqual(r.report.whatWeDid, ['We switched off 5 things this computer does not need.', 'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.']);
    assert.deepStrictEqual(r.report.rows, []);
    assert.strictEqual(r.report.note, '');
    assert.doesNotMatch(r.syncroNote, /GB|%/);
    assert.match(r.syncroNote, /No before-and-after figures/);
  }
});

test('rows left out when a drive was fitted between the readings (the job says so, or the PC shows it)', () => {
  for (const o of [{ job: job({ part: 'storage' }) }, { parts: { before: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 }, after: { memGB: 3.9, driveKind: 'ssd', driveGB: 500 } } }, { parts: { before: { memGB: 3.9, driveKind: 'ssd', driveGB: 240 }, after: { memGB: 3.9, driveKind: 'ssd', driveGB: 1000 } } }]) {
    const r = sample(o);
    assert.strictEqual(row(r, 'disk'), undefined);
    assert.strictEqual(row(r, 'start'), undefined);
    assert.ok(row(r, 'memory') && row(r, 'startup'));
    assert.match(r.leftOut[0], /^A drive was fitted between the readings, so the disk and time-to-start rows are left out/);
    assert.strictEqual(r.report.rows.some((x) => x.id === 'disk'), false);
    assert.doesNotMatch(r.syncroNote, /disk busy/);
    assert.doesNotMatch(r.between, /No drive or memory was fitted/);
  }
});

test('rows left out when memory was fitted: no memory saving is claimed from two different amounts', () => {
  for (const o of [{ job: job({ part: 'memory' }) }, { after: after({ memTotalGB: 7.9, memUsedGB: 2.9 }), parts: { before: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 }, after: { memGB: 7.9, driveKind: 'hdd', driveGB: 1000 } } }]) {
    const r = sample(o);
    assert.strictEqual(row(r, 'disk'), undefined);
    assert.strictEqual(row(r, 'start'), undefined);
    assert.ok(r.leftOut.some((l) => /^Memory was fitted between the readings/.test(l)));
    assert.doesNotMatch(r.headline, /memory in use/);
    assert.strictEqual(r.report.rows.some((x) => x.id === 'memory'), false);
  }
  // Nothing fitted: the same drive size read twice (rounding) does not count as a new drive.
  const same = sample({ parts: { before: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 }, after: { memGB: 3.8, driveKind: 'hdd', driveGB: 1001 } } });
  assert.ok(row(same, 'disk'));
  assert.deepStrictEqual(R.fittedBetween({ before: null, after: null }, null), { drive: false, memory: false });
});

test('a figure Windows did not give both times is left out, with the reason', () => {
  const r = sample({ before: before({ startSec: null, diskPct: null }) });
  assert.strictEqual(row(r, 'start'), undefined);
  assert.strictEqual(row(r, 'disk'), undefined);
  assert.ok(r.leftOut.includes('\u201cTime to start\u201d is not shown: Windows did not record both starts.'));
  assert.ok(r.leftOut.includes('\u201cDisk busy\u201d is not shown: it could not be read both times.'));
});

test('the technician sees every row; the customer gets only the three plain ones that got better', () => {
  const r = sample();
  assert.deepStrictEqual(r.rows.filter((x) => x.yourCopyOnly).map((x) => x.id), ['procs', 'start']);
  assert.deepStrictEqual(r.report.rows, [
    { id: 'startup', label: 'Programs starting with Windows', before: '11', after: '8' },
    { id: 'memory', label: 'Memory free with nothing open', before: '0.7 GB of 3.9 GB', after: '1.4 GB of 3.9 GB' },
    { id: 'disk', label: 'How busy the hard disk is with nothing open', before: '38%', after: '14%' },
  ]);
  assert.deepStrictEqual(r.report.whatWeDid, [
    'Stopped 2 programs starting with Windows, so it has less to load when it starts.',
    'Switched off 3 background extras this computer can do without: the news panel, Microsoft Edge running when it is closed, and window effects. All of them can be switched back on; just ask.',
    'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.',
  ]);
  assert.strictEqual(r.report.note, 'Measured with nothing open except our own tool, a few minutes after a restart, when it came in and again after all our work. The figures will vary from day to day.');
  // Nothing technical reaches the customer.
  assert.doesNotMatch(JSON.stringify(r.report), /process|registry|policy|median|Syncro/i);
});

test('what was done between the readings comes from what the job knows, else it says "not recorded"', () => {
  let r = sample();
  assert.match(r.between, /^Done between the two readings: 5 low-spec changes, McAfee LiveSafe removed, 6 Windows updates installed, 4\.3 GB of junk files cleared\./);
  assert.match(r.between, /Of the 3 start-up programs that no longer start, 2 were switched off here; the other 1 went with a removed program or was switched off elsewhere\./);
  assert.match(r.between, /No drive or memory was fitted in between/);
  // No guided job: nothing is guessed.
  r = sample({ job: null });
  assert.match(r.between, /^Done between the two readings: 5 low-spec changes\. What else was done in between is not recorded, because no guided job was running\./);
  assert.strictEqual(r.headline.startsWith('Since the before reading: '), true);
  assert.deepStrictEqual(r.columns, { before: 'Before, 10:42', after: 'Now, 12:31' });
  // A job with no record against a ticket: the job is named, the rest is "not recorded".
  r = sample({ job: job({ changes: null, updates: null }) });
  assert.match(r.between, /What else was done in between is not recorded\./);
  // Many programs removed: a count, not a list.
  r = sample({ job: job({ changes: { debloat: { n: 7, names: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }, cleanup: { mb: 20 }, startup: { off: ['x'] } } }) });
  assert.match(r.between, /7 programs removed/);
  assert.doesNotMatch(r.between, /junk/);
  assert.deepStrictEqual(R.betweenFacts({ job: 'made-up' }).known, false);
  assert.deepStrictEqual(R.betweenFacts('x').job, '');
});

test('upgrade advice is read from the PC: an SSD for a hard disk, memory with slots as "Windows reports"', () => {
  const r = sample();
  assert.deepStrictEqual(r.advice.tech.map((a) => a.id), ['ssd', 'memory', 'cpu']);
  assert.strictEqual(r.advice.tech[0].title, 'An SSD in place of the hard disk');
  assert.match(r.advice.tech[0].text, /^Windows is on a 1 TB hard disk \(5,400 rpm\)\. Even now the disk is 14% busy with nothing open\./);
  assert.strictEqual(r.advice.tech[1].text, '4 GB is fitted and Windows uses 2.5 GB of it with nothing open. Windows reports one of two memory slots free (one 4 GB stick fitted). Look inside before quoting: laptops do not always report their slots correctly.');
  assert.match(r.advice.tech[2].text, /no processor upgrade is suggested\.$/);
  assert.strictEqual(r.advice.tech[2].quote, false);
  assert.deepStrictEqual(r.report.advisories.map((a) => a.id), ['ssd', 'memory']);
  assert.strictEqual(r.report.advisories[1].title, 'Memory: 4 GB is tight for Windows 11');
  // Slots not reported: said so, never guessed.
  const f2 = cleanFacts({ ok: true, build: 19045, memory: { usableBytes: 3.9 * GIB, fittedBytes: 4 * GIB, sticks: [], slots: null }, cpu: { cores: 4, threads: 8, mhz: 3000 }, drive: { letter: 'C:', kind: 'ssd', sizeBytes: 512e9, volBytes: 475 * GIB, freeBytes: 300 * GIB }, laptop: false });
  const adv = R.upgradeAdvice(f2, bandOf(f2), null);
  assert.deepStrictEqual(adv.tech.map((a) => a.id), ['memory']);
  assert.match(adv.tech[0].text, /Windows does not say how many memory slots this PC has\./);
  assert.strictEqual(adv.customer[0].title, 'Memory: 4 GB is tight for Windows 10');
  // A fine PC gets no advice; eMMC is "cannot usually be changed", never a quote.
  const f3 = cleanFacts({ ok: true, build: 26100, memory: { usableBytes: 15.8 * GIB, fittedBytes: 16 * GIB, sticks: [], slots: 2 }, cpu: { cores: 4, threads: 8, mhz: 3000 }, drive: { letter: 'C:', kind: 'emmc', sizeBytes: 64e9, volBytes: 58 * GIB, freeBytes: 30 * GIB } });
  const emmc = R.upgradeAdvice(f3, bandOf(f3), null);
  assert.strictEqual(emmc.tech[0].quote, false);
  assert.deepStrictEqual(R.upgradeAdvice(null, null, null).tech, []);
});

test('the Syncro note holds counts and figures only', () => {
  const r = sample({ job: job({ changes: { debloat: { n: 1, names: [PLANTED.person + ' Toolbar'] }, cleanup: { mb: 0 }, startup: { off: [] } } }) });
  assert.strictEqual(r.syncroNote, 'Low-spec PC: 5 changes made, 1 could not be made. Undo record was saved on the PC when the changes were made. At idle, before and after: memory in use 3.2 GB to 2.5 GB; start-up programs 11 to 8; disk busy 38% to 14%.');
  assert.doesNotMatch(r.syncroNote, /Rowan|Spotify|Edge|Widgets/);
  // The name of a removed program is shown to the technician on screen only.
  assert.doesNotMatch(JSON.stringify(r.report), /Rowan/);
  const back = sample({ back: { at: T0 + 200 * 60000, back: 4, left: 1 } });
  assert.match(back.syncroNote, /Later put back: 4 put back, 1 left as it is\./);
  assert.deepStrictEqual(back.report.whatWeDid, [], 'changes that were put back are not claimed on the report');
});

// ---- from the three reviews ----

test('put back after the readings: the old figures are not shown, on the technician\u2019s copy, the customer\u2019s or the Syncro note', () => {
  const back = { at: T0 + 200 * 60000, back: 4, left: 1 };
  const r = sample({ back });
  assert.strictEqual(r.fair, false, 'the readings were taken with the changes in place');
  assert.deepStrictEqual(r.rows, []);
  assert.strictEqual(r.columns, null);
  assert.strictEqual(r.mark, 'none');
  assert.strictEqual(r.headline, 'The low-spec changes have been put back (1 left as it is), so no before-and-after figures are shown.');
  assert.match(r.sub, /^The readings were taken while the changes were in place, so they no longer describe this PC\. For new figures, start again with a new before reading\.$/);
  assert.match(r.between, /^Done on this PC: 5 low-spec changes made, then put back \(1 left as it is\),/);
  assert.deepStrictEqual(r.report.rows, [], 'no figures go to the customer');
  assert.deepStrictEqual(r.report.whatWeDid, [], 'and nothing is claimed as done');
  assert.strictEqual(r.report.note, '');
  assert.doesNotMatch(r.syncroNote, /GB|%|start-up programs \d/);
  assert.match(r.syncroNote, /Later put back: 4 put back, 1 left as it is\. No before-and-after figures: the changes were put back after the readings\.$/);
  assert.strictEqual(sample({ back: { at: T0 + 200 * 60000, back: 5, left: 0 } }).headline, 'The low-spec changes have been put back, so no before-and-after figures are shown.');
  // A put back from an earlier run (before these changes were made) changes nothing.
  const old = sample({ back: { at: T0 - 5 * 60000, back: 3, left: 0 } });
  assert.strictEqual(old.fair, true);
  assert.strictEqual(old.rows.length, 6);
});

test('put back after the readings: the upgrade advice quotes no figure from a reading that no longer describes this PC', () => {
  const live = sample();
  assert.match(live.advice.tech[0].text, /Even now the disk is 14% busy/);
  assert.match(live.advice.tech[1].text, /Windows uses 2\.5 GB of it/);
  const r = sample({ back: { at: T0 + 200 * 60000, back: 5, left: 0 } });
  // The same advice, from the parts alone.
  assert.deepStrictEqual(r.advice.tech.map((a) => a.id), ['ssd', 'memory', 'cpu']);
  const said = JSON.stringify([r.advice, r.report.advisories]);
  assert.doesNotMatch(said, /Even now|% busy|Windows uses/);
  assert.match(r.advice.tech[0].text, /^Windows is on a 1 TB hard disk \(5,400 rpm\)\. Starting Windows, opening programs/);
  assert.match(r.advice.tech[1].text, /^4 GB is fitted\. Windows reports one of two memory slots free/);
  // A put back from an earlier run changes nothing.
  assert.match(sample({ back: { at: T0 - 5 * 60000, back: 3, left: 0 } }).advice.tech[0].text, /Even now the disk is 14% busy/);
});

test('a put back whose count main never got: the Syncro note says it was put back and claims no numbers', () => {
  const r = sample({ back: { at: T0 + 200 * 60000, back: 0, left: 0, unsure: true } });
  assert.strictEqual(r.fair, false);
  assert.match(r.syncroNote, /^Low-spec PC: 5 changes made, 1 could not be made\. Later put back \(how many went back was not recorded\)\. No before-and-after figures: the changes were put back after the readings\.$/);
  assert.doesNotMatch(r.syncroNote, /0 put back/);
});

// ---- changes an earlier Apply of the same run made, which were never put back -----------
test('an earlier Apply is still in place when the last one is put back: nothing says the changes have been put back; the headline, the sub-line, the list and the Syncro note give the count and what to do', () => {
  const back = { at: T0 + 200 * 60000, back: 5, left: 0 };
  // Its undo record could not be used when TM Toolset last looked.
  let r = sample({ back, earlier: [{ at: T0 - 600000, done: 2, lost: true }] });
  assert.strictEqual(r.fair, false);
  assert.strictEqual(r.headline, 'The low-spec changes made last have been put back, but 2 earlier changes could not be put back, so no before-and-after figures are shown.');
  assert.match(r.sub, /^TM Toolset could not use the undo record for the 2 earlier changes when it last looked, so \u201cPut everything back\u201d does not undo them\. To undo them, switch each setting back on by hand in Windows\. The readings were taken while the changes were in place/);
  assert.match(r.between, /^Done on this PC: 5 low-spec changes made, then put back, 2 earlier changes that could not be put back,/);
  assert.match(r.syncroNote, /^Low-spec PC: 5 changes made, 1 could not be made\. Later put back: 5 put back, 0 left as they are\. 2 earlier changes could not be put back: the undo record could not be used when TM Toolset last looked\. Switch them back by hand in Windows if they are not wanted\. /);
  assert.deepStrictEqual([r.counts.earlier, r.counts.earlierLost], [2, 2]);
  // The customer is told of what is still switched off on their computer: a count, no names.
  assert.deepStrictEqual(r.report.whatWeDid, ['We switched off 2 things this computer does not need.']);
  assert.deepStrictEqual(r.report.rows, []);
  // Its undo record was on the PC: said as that, with where to go. One change: the singular throughout.
  r = sample({ back: { at: T0 + 200 * 60000, back: 4, left: 1 }, earlier: [{ at: T0 - 600000, done: 1, lost: false }] });
  assert.strictEqual(r.headline, 'The low-spec changes made last have been put back (1 left as it is), but 1 earlier change has not been put back, so no before-and-after figures are shown.');
  assert.match(r.sub, /^The undo record for the earlier change was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo it\. /);
  assert.match(r.syncroNote, /1 earlier change not put back: the undo record was on the PC when TM Toolset last looked\./);
  // One of each: both are said, and neither count is folded into the other.
  r = sample({ back, earlier: [{ at: T0 - 900000, done: 2, lost: true }, { at: T0 - 600000, done: 3, lost: false }] });
  assert.strictEqual(r.headline, 'The low-spec changes made last have been put back, but 5 earlier changes have not been put back, so no before-and-after figures are shown.');
  assert.match(r.sub, /^TM Toolset could not use the undo record for the 2 earlier changes when it last looked.* The undo record for the other 3 earlier changes was on this PC when TM Toolset last looked: /);
  assert.match(r.between, /2 earlier changes that could not be put back, 3 earlier changes not put back,/);
  assert.deepStrictEqual([r.counts.earlier, r.counts.earlierLost], [5, 2]);
  for (const x of [r.headline, r.sub, r.between, r.syncroNote]) assert.doesNotMatch(x, /The low-spec changes have been put back/);
});

test('an earlier Apply still in place, nothing put back: the figures stand, and the list, the Syncro note and the customer\u2019s copy count the earlier changes too', () => {
  // (made after the before reading: an earlier Apply of the same run)
  const r = sample({ earlier: [{ at: before().at + 60000, done: 2, lost: false }] });
  assert.strictEqual(r.fair, true);
  assert.match(r.between, /^Done between the two readings: 5 low-spec changes, 2 earlier changes not put back,/);
  assert.match(r.between, / The undo record for the 2 earlier changes was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo them\.$/);
  assert.match(r.syncroNote, /Undo record was saved on the PC when the changes were made\. 2 earlier changes not put back: the undo record was on the PC when TM Toolset last looked\. /);
  assert.strictEqual(r.report.whatWeDid[r.report.whatWeDid.length - 1], 'Earlier in this visit we switched off 2 other things this computer does not need.');
  // Made BEFORE the before reading (a new before reading was taken with them in place): not listed as done
  // between the two readings, but what to do about them, the Syncro note and the customer's line still stand.
  const old = sample({ earlier: [{ at: before().at - 600000, done: 2, lost: false }] });
  assert.match(old.between, /^Done between the two readings: 5 low-spec changes, (?!2 earlier)/);
  assert.match(old.between, / The undo record for the 2 earlier changes was on this PC when TM Toolset last looked: /);
  assert.match(old.syncroNote, /2 earlier changes not put back: /);
  assert.deepStrictEqual([old.counts.earlier, old.counts.earlierLost], [2, 0]);
  // No earlier Apply (or a list that is not one): exactly as before.
  for (const earlier of [undefined, [], 'x', [{ done: -1 }, { done: 'two' }, null]]) {
    const plain = sample({ earlier });
    assert.deepStrictEqual([plain.counts.earlier, plain.counts.earlierLost], [0, 0]);
    assert.doesNotMatch([plain.headline, plain.sub, plain.between, plain.syncroNote].concat(plain.report.whatWeDid).join('\n'), /earlier change|Earlier in this visit/);
  }
});

// ---- round five, second set: the last Apply's own record, and what a put back left ------------
test('the PC last said the last Apply\u2019s undo record cannot be used: the Syncro note says so, with "by hand", and never "was saved"; the technician is told \u201cPut everything back\u201d does not undo the changes', () => {
  // Fair figures on show: the help goes on the "done between" line, and the note keeps its figures.
  let r = sample({ lastLost: true });
  assert.strictEqual(r.fair, true);
  assert.strictEqual(r.syncroNote, 'Low-spec PC: 5 changes made, 1 could not be made. The undo record for them could not be used when TM Toolset last looked. Switch them back by hand in Windows if they are not wanted. At idle, before and after: memory in use 3.2 GB to 2.5 GB; start-up programs 11 to 8; disk busy 38% to 14%.');
  assert.match(r.between, / TM Toolset could not use the undo record for the 5 changes when it last looked, so \u201cPut everything back\u201d does not undo them\. To undo them, switch each setting back on by hand in Windows\.$/);
  // No figures: it leads the sub-line, before any earlier Apply's.
  r = sample({ after: null, lastLost: true, earlier: [{ at: T0 - 600000, done: 2, lost: true }] });
  assert.match(r.sub, /^TM Toolset could not use the undo record for the 5 changes when it last looked, so \u201cPut everything back\u201d does not undo them\. To undo them, switch each setting back on by hand in Windows\. TM Toolset could not use the undo record for the 2 earlier changes when it last looked, /);
  assert.doesNotMatch(r.syncroNote, /saved/);
  // One change: "it".
  r = sample({ after: null, applied: applied({ done: 1, refused: 0 }), lastLost: true });
  assert.match(r.syncroNote, /^Low-spec PC: 1 change made\. The undo record for it could not be used when TM Toolset last looked\. Switch it back by hand in Windows if it is not wanted\. /);
  assert.match(r.sub, /^TM Toolset could not use the undo record for the change when it last looked, so \u201cPut everything back\u201d does not undo it\. To undo it, switch each setting back on by hand in Windows\. /);
  // No record was ever kept for that Apply: there is none to speak of.
  r = sample({ applied: applied({ record: null }), lastLost: true });
  assert.doesNotMatch(r.syncroNote + r.between, /undo record|Undo record/);
  // Not lost: the stick's memory, in the past tense.
  assert.match(sample().syncroNote, /^Low-spec PC: 5 changes made, 1 could not be made\. Undo record was saved on the PC when the changes were made\. /);
});

test('a put back that left some: "then put back" always says how many were left; the customer is told of those still switched off; a lost record is said of what was left', () => {
  const at = T0 + 200 * 60000;
  let r = sample({ back: { at, back: 3, left: 2, still: 2, open: true } });
  assert.match(r.between, /^Done on this PC: 5 low-spec changes made, then put back \(2 left as they are\),/);
  assert.deepStrictEqual(r.report.whatWeDid, ['We switched off 2 things this computer does not need.']);
  assert.match(r.syncroNote, /Later put back: 3 put back, 2 left as they are\. No before-and-after figures: the changes were put back after the readings\.$/);
  // Of the two left, one is somebody else's change now (not TM Toolset's to undo): one is still to put back.
  r = sample({ back: { at, back: 3, left: 2, still: 1, open: true }, lastLost: true });
  assert.deepStrictEqual(r.report.whatWeDid, ['We switched off 1 thing this computer does not need.']);
  assert.match(r.sub, /^TM Toolset could not use the undo record for the change that was left when it last looked, so \u201cPut everything back\u201d does not undo it\. /);
  assert.match(r.syncroNote, /Later put back: 3 put back, 2 left as they are\. The undo record for what was left could not be used when TM Toolset last looked\. Switch it back by hand in Windows if it is not wanted\. /);
  // Nothing left that is TM Toolset's to put back (the record is open for System Restore only): nothing more is claimed or asked.
  r = sample({ back: { at, back: 4, left: 1, still: 0, open: true }, lastLost: true });
  assert.deepStrictEqual(r.report.whatWeDid, []);
  assert.doesNotMatch(r.sub + r.syncroNote, /could not use the undo record|could not be used/);
  // Put back whole.
  r = sample({ back: { at, back: 5, left: 0, still: 0, open: false }, lastLost: true });
  assert.match(r.between, /^Done on this PC: 5 low-spec changes made, then put back,/);
  assert.deepStrictEqual(r.report.whatWeDid, []);
  assert.doesNotMatch(r.sub + r.syncroNote, /could not use the undo record|could not be used/);
  // A put back that never said what went back: no count is made up.
  r = sample({ back: { at, back: 0, left: 0, open: true, unsure: true } });
  assert.match(r.between, /^Done on this PC: 5 low-spec changes made, then put back,/);
  assert.deepStrictEqual(r.report.whatWeDid, []);
});
