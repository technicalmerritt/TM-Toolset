'use strict';
// Low-spec PC: where the rest of the app meets it. The guided jobs' step
// lists for a Low, a Borderline and a Fine PC and for each override, what the
// stick may keep of them, the line under the scan card's title, and the
// customer report: which lines and rows go on it, which never do.
//
// The report tests are fed by the real engine (src/main/lowspec): see
// pivot-helpers.js. The screens are tested in pivot-ui.test.js.
//
//   node --test test/lowspec/pivot.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./pivot-helpers');
const { ROOT, T0, MIN } = H;

global.window = global.window || {};
const D = require(path.join(ROOT, 'src', 'renderer', 'jobs-data.js'));
const B = require(path.join(ROOT, 'src', 'renderer', 'report-build.js'));
const jobsStore = require(path.join(ROOT, 'src', 'main', 'jobs-store.js'));
const jobRecord = require(path.join(ROOT, 'src', 'main', 'job-record-store.js'));
const cards = require(path.join(ROOT, 'src', 'main', 'scanner', 'cards-ipc.js'));
const lowspec = require(path.join(ROOT, 'src', 'main', 'lowspec', 'index.js'));

const ids = (job, a) => D.plan(job, a).steps.map((s) => s.id);
const groups = (job, a) => D.plan(job, a).groups.map((g) => [g.title, g.steps.map((s) => s.id)]);
const LS3 = ['lowspec-before', 'lowspec-changes', 'lowspec-after'];
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, '\u2019').replace(/\s+/g, ' ');

// ---------------------------------------------------------------------------
// The jobs' step lists
// ---------------------------------------------------------------------------
test('the three steps: their words, the tab they open and the stage that ticks each', () => {
  assert.deepEqual(D.LOWSPEC.steps, LS3);
  assert.deepEqual(D.LOWSPEC.jobs, lowspec.JOBS_WITH_STEPS || ['tuneup', 'newpc', 'visit']);
  assert.deepEqual(D.LOWSPEC.jobs, ['tuneup', 'newpc', 'visit']);
  assert.deepEqual(D.LOWSPEC.findingJobs, ['health', 'used']);
  assert.equal(D.LOWSPEC.tag, 'Low-spec PC');
  const s = (id) => D.STEPS[id];
  assert.equal(s('lowspec-before').title, 'Idle reading, before');
  assert.equal(s('lowspec-before').why, 'What it uses with nothing open, before any change. About 15 minutes: restart, 10 to settle, 3 to read. Hands off.');
  assert.equal(s('lowspec-changes').title, 'Low-spec changes');
  assert.equal(s('lowspec-changes').why, 'Switch off what this PC can do without. You choose each one, and every change can be put back.');
  assert.equal(s('lowspec-after').title, 'Restart and read again');
  assert.equal(s('lowspec-after').why, 'The same idle reading after a restart, so the report shows before and after. About 15 minutes, hands off.');
  assert.deepEqual(LS3.map((id) => [s(id).go.tab, s(id).lowspec]), [['lowspec', 'before'], ['lowspec', 'changes'], ['lowspec', 'after']]);
});

test('Tune-up on a Low laptop: 21 steps, the before reading is step 6, "Lighten the load" follows "Speed it up"', () => {
  const p = D.plan('tuneup', { laptop: true, lowspec: true });
  assert.equal(p.steps.length, 21);
  assert.equal(p.steps[5].id, 'lowspec-before');
  assert.equal(p.steps[5].tag, 'Low-spec PC');
  assert.equal(p.steps[15].id, 'lowspec-changes');
  assert.equal(p.steps[16].id, 'lowspec-after');
  assert.deepEqual(p.groups.map((g) => g.title), ['Look first', 'Clean it inside', 'Speed it up', 'Lighten the load', 'Hand it over']);
  const look = p.groups[0].steps.map((s) => s.id);
  assert.equal(look[look.length - 1], 'lowspec-before', 'the last step of Look first');
  const light = p.groups[3];
  assert.equal(light.tag, 'Low-spec PC');
  assert.deepEqual(light.steps.map((s) => s.id), ['lowspec-changes', 'lowspec-after']);
  // "Low-spec changes" takes the place of "Startup items".
  assert.ok(!ids('tuneup', { laptop: true, lowspec: true }).includes('startup'));
  assert.ok(ids('tuneup', { laptop: true, lowspec: false }).includes('startup'));
});

test('Fine and Borderline: no step is added until the technician adds them', () => {
  // Fine desktop: 18. A laptop where nothing was added (Borderline, or Fine): 19.
  assert.equal(ids('tuneup', { laptop: false, lowspec: false }).length, 18);
  assert.equal(ids('tuneup', { laptop: true, lowspec: false }).length, 19);
  assert.equal(ids('tuneup', { laptop: true }).length, 19, 'no answer yet is not a yes');
  for (const job of D.JOBS.map((j) => j.id)) {
    for (const a of [{}, { lowspec: false }, { laptop: true }, { laptop: true, lowspec: false }]) {
      assert.ok(!ids(job, a).some((id) => LS3.includes(id)), job + ' ' + JSON.stringify(a));
    }
  }
  // Borderline, added by the technician: the same list as a Low PC.
  assert.deepEqual(ids('tuneup', { laptop: true, lowspec: true }).filter((id) => LS3.includes(id)), LS3);
});

test('the three jobs take the steps; every other job stays as it was', () => {
  for (const job of D.JOBS.map((j) => j.id)) {
    const off = ids(job, { laptop: true, lowspec: false }), on = ids(job, { laptop: true, lowspec: true });
    if (D.LOWSPEC.jobs.includes(job)) {
      assert.deepEqual(on.filter((id) => LS3.includes(id)), LS3, job);
      assert.deepEqual(on.filter((id) => !LS3.includes(id)), off.filter((id) => id !== 'startup'), job + ': nothing else moves');
      const g = groups(job, { laptop: true, lowspec: true });
      assert.equal(g[0][1][g[0][1].length - 1], 'lowspec-before', job + ': the last step of its first group');
      const at = g.findIndex((x) => x[0] === 'Lighten the load');
      assert.ok(at > 0 && at === g.length - 2, job + ': the group before the hand-over');
      assert.deepEqual(g[at][1], ['lowspec-changes', 'lowspec-after']);
    } else {
      assert.deepEqual(on, off, job);
    }
  }
  // Startup items is only replaced where the job had it.
  assert.ok(ids('newpc', { lowspec: false }).includes('startup') && !ids('newpc', { lowspec: true }).includes('startup'));
  assert.ok(!ids('visit', { lowspec: false }).includes('startup'));
});

test('the counts on the job cards are the sample\u2019s', () => {
  const job = (id) => D.JOBS.find((j) => j.id === id);
  const low = { laptop: true, lowspec: true }, std = { laptop: true, lowspec: false };
  assert.equal(D.maxSteps(job('tuneup'), low), 21);
  assert.equal(D.maxSteps(job('newpc'), low), 22);
  assert.equal(D.maxSteps(job('newpc'), Object.assign({ build: true }, low)), 28);
  assert.equal(D.maxSteps(job('visit'), low), 19);
  assert.equal(D.maxSteps(job('tuneup'), std), 19);
  assert.equal(D.maxSteps(job('newpc'), std), 20);
  assert.equal(D.maxSteps(job('visit'), std), 16);
  assert.equal(D.maxSteps(job('tuneup')), 19, 'with no answer the count is the ordinary one');
  for (const j of D.JOBS) if (!D.LOWSPEC.jobs.includes(j.id)) assert.equal(D.maxSteps(j, low), D.maxSteps(j, std), j.id);
  assert.equal(D.LOWSPEC.extraMins, 30);
});

test('other jobs can add "Tune-up: Lighten the load" from another job', () => {
  assert.ok(D.ADD_OFFER.includes('tuneup:lowspec'));
  assert.deepEqual(D.ADD_GROUPS['tuneup:lowspec'], { title: 'Lighten the load', label: 'Tune-up: Lighten the load', items: LS3 });
  const p = D.plan('repair', { added: ['tuneup:lowspec'] });
  const g = p.groups.find((x) => x.title === 'Lighten the load');
  assert.deepEqual(g.steps.map((s) => s.id), LS3);
  assert.equal(p.steps.length, D.plan('repair', {}).steps.length + 3);
});

// ---------------------------------------------------------------------------
// What the stick keeps
// ---------------------------------------------------------------------------
test('the stick keeps the yes or no, the three ticks and their notes, and nothing else new', () => {
  for (const id of LS3) assert.ok(jobsStore.STEP_IDS.has(id), id);
  assert.ok(jobsStore.OPT_KEYS.includes('lowspec'));
  assert.ok(new Set(jobsStore.ADD_KEYS).has('tuneup:lowspec'));
  assert.deepEqual([...D.NOTE_WORDS].sort(), [...jobsStore.NOTE_WORDS].sort(), 'the page and main allow the same words');
  const now = Date.now();
  const notes = ['Reading taken', 'Reading taken, person not checked', '5 changes made', '1 change made', 'No changes made', 'Finished without figures', '5 changes made, then put back', '1 change made, then put back', '5 changes made, 1 not put back', '1 put back, 1 not, 2 earlier not put back', '14 put back, 11 not, 12 earlier not put back'];
  for (const n of notes) { assert.equal(D.cleanNote(n), n); assert.equal(jobsStore.cleanNote(n), n); }
  const kept = jobsStore.sanitize({
    job: 'tuneup', startedAt: now - 1000, added: ['tuneup:lowspec', 'tuneup:made-up'],
    opts: { laptop: true, lowspec: true, lowspecWhy: '4 GB of memory', band: 'low' },
    steps: {
      'lowspec-before': { st: 'done', at: now, note: 'Reading taken' },
      'lowspec-changes': { st: 'done', at: now, note: '5 changes made', names: ['Spotify'] },
      'lowspec-after': { st: 'done', at: now, note: 'Finished without figures', kind: 'warn' },
      'lowspec-extra': { st: 'done', at: now },
    },
  }, now);
  assert.deepEqual(kept.opts, { laptop: true, lowspec: true });
  assert.deepEqual(kept.added, ['tuneup:lowspec']);
  assert.deepEqual(Object.keys(kept.steps), LS3);
  assert.deepEqual(kept.steps['lowspec-changes'], { st: 'done', at: now, note: '5 changes made' });
  assert.equal(kept.steps['lowspec-after'].kind, 'warn');
  // A note that names a program is not kept.
  const named = jobsStore.sanitize({ job: 'tuneup', startedAt: now - 1000, opts: {}, steps: { 'lowspec-changes': { st: 'done', at: now, note: 'Spotify switched off' } } }, now);
  assert.equal(named.steps['lowspec-changes'].note, undefined);
  // The job record (the one a ticket carries) keeps the yes or no too, so a report built later lists the same steps.
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'job-record-store.js'), 'utf8');
  assert.match(src, /const OPT_KEYS = \[[^\]]*'lowspec'\]/);
  assert.equal(typeof jobRecord.applyOps, 'function');
});

// ---------------------------------------------------------------------------
// The scan card's line
// ---------------------------------------------------------------------------
test('the scan cards say which PC and which Windows, without a name twice or a placeholder', () => {
  const line = (sys) => cards.buildCards(H.scan({ system: sys }), T0).pcLine;
  assert.equal(line({}), 'HP Pavilion 15 \u00b7 Windows 11 Home 24H2');
  assert.equal(line({ manufacturer: 'Dell Inc.', model: 'Latitude 5490' }), 'Dell Inc. Latitude 5490 \u00b7 Windows 11 Home 24H2');
  assert.equal(line({ manufacturer: 'To Be Filled By O.E.M.', model: 'System Product Name' }), 'Windows 11 Home 24H2');
  assert.equal(line({ manufacturer: '', model: '' }), 'Windows 11 Home 24H2');
  assert.doesNotMatch(line({ manufacturer: '<b>HP</b>', model: 'x' }), /\n/);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'scanner', 'cards-ipc.js'), 'utf8');
  assert.match(src, /data: \{ win11: c\.win11, baseline: c\.baseline, osLine: c\.osLine, pcLine: c\.pcLine \}/);
});

// ---------------------------------------------------------------------------
// The customer report
// ---------------------------------------------------------------------------
const NOW = T0 + 120 * MIN;
const SINCE = T0 - 10 * MIN;
const tuneup = { id: 'tuneup', name: 'Tune-up' };
// The report of a Tune-up, with what Low-spec PC had to say.
function report(resultIn, statusIn, more) {
  const res = H.engineResult(resultIn);
  const facts = B.lowSpecFacts(H.runStatus(Object.assign({}, resultIn, statusIn)), res, SINCE, NOW);
  const m = B.model(Object.assign({ now: NOW, job: tuneup, customer: 'Alex Rowan', ticketNumber: '48213', lowspec: facts }, more || {}));
  return { res, facts, m, customer: B.customerHtml(m), tech: B.technicianHtml(m), pub: B.syncroCustomerHtml(m), priv: B.syncroTechHtml(m) };
}
const rowsOf = (m) => m.rows.map((r) => [r.label, r.before, r.now]);

test('both readings fair: the lines, the three rows, the small print and the two advisories', () => {
  const r = report();
  assert.equal(r.res.fair, true);
  assert.deepEqual(r.m.did, [
    'Stopped 2 programs starting with Windows, so it has less to load when it starts.',
    'Switched off 3 background extras this computer can do without: the news panel, Microsoft Edge running when it is closed, and window effects. All of them can be switched back on; just ask.',
    'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.',
  ]);
  assert.deepEqual(rowsOf(r.m), [
    ['Programs starting with Windows', '11', '8'],
    ['Memory free with nothing open', '0.7 GB of 3.9 GB', '1.4 GB of 3.9 GB'],
    ['How busy the hard disk is with nothing open', '38%', '14%'],
  ]);
  assert.equal(r.m.rowsNote, 'Measured with nothing open except our own tool, a few minutes after a restart, when it came in and again after all our work. The figures will vary from day to day.');
  assert.deepEqual(r.m.custAdvice.map((a) => [a.tag, a.cls, a.title]), [
    ['Worth doing', 'warn', 'Storage: a hard disk is holding this computer back'],
    ['Worth doing', 'warn', 'Memory: 4 GB is tight for Windows 11'],
  ]);
  assert.match(r.m.custAdvice[1].body, /if this model can take it\. Ask us for a price\.$/);
  const t = text(r.customer);
  assert.match(t, /What we did .*Stopped 2 programs starting with Windows/);
  assert.match(t, /Before and after .*Memory free with nothing open 0\.7 GB of 3\.9 GB → 1\.4 GB of 3\.9 GB/);
  assert.match(r.customer, /<\/table><\/div><p class="rep-note">Measured with nothing open except our own tool/);
  assert.match(t, /Advisories: not urgent, worth knowing Worth doing Storage: a hard disk is holding this computer back .* Worth doing Memory: 4 GB is tight for Windows 11/);
  // The public Syncro comment says the same.
  assert.match(text(r.pub), /Memory free with nothing open: 0\.7 GB of 3\.9 GB → 1\.4 GB of 3\.9 GB/);
  assert.match(text(r.pub), /Measured with nothing open except our own tool/);
  // The sentence at the top, as the sample has it.
  assert.equal(r.m.verdict, 'Your computer has been cleaned up and set up to make the most of the parts it has. We found two things worth doing in future; see Advisories.');
  const upd = report(null, null, { steps: [{ id: 'updates', st: 'done' }] });
  assert.equal(upd.m.verdict, 'Your computer has been cleaned up, updated and set up to make the most of the parts it has. We found two things worth doing in future; see Advisories.');
});

test('one reading not fair: the rows and the small print are left out, "What we did" stays', () => {
  const r = report({ after: null, noAfter: true });
  assert.equal(r.res.fair, false);
  assert.deepEqual(r.m.did, [
    'We switched off 5 things this computer does not need.',
    'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.',
  ]);
  assert.deepEqual(r.m.rows, []);
  assert.equal(r.m.rowsNote, '');
  assert.doesNotMatch(text(r.customer), /Before and after|nothing open|Measured/);
  assert.equal(r.m.custAdvice.length, 2, 'the upgrade advice still stands');
  // The engine's rows never get through a result that says it was not fair, whatever else it says.
  const forged = H.engineResult();
  forged.fair = false;
  assert.deepEqual(B.lowSpecFacts(H.runStatus(), forged, SINCE, NOW).rows, []);
  const out = H.engineResult({ leaveOut: true });
  assert.equal(out.report.include, false);
  const left = B.lowSpecFacts(H.runStatus(), out, SINCE, NOW);
  assert.deepEqual(left.rows, [], 'the technician left the figures out');
  assert.equal(left.note, '');
  assert.equal(left.did.length, 3);
});

test('nothing applied: no line and no row; the advice is still given', () => {
  const none = H.applied({ done: 0, refused: 0, startup: 0, extras: [], record: '' });
  const r = report({ applied: none, after: H.after({ memUsedGB: 3.1, cpuPct: 6, diskPct: 35, procs: 149, startup: 11, startSec: 158 }) });
  assert.deepEqual(r.m.did, []);
  assert.deepEqual(r.m.rows, []);
  assert.equal(r.m.rowsNote, '');
  assert.deepEqual(r.m.custAdvice.map((a) => a.key), ['lowspec-ssd', 'lowspec-memory']);
  assert.equal(r.m.verdict, 'Your computer has been checked. We found two things worth doing in future; see Advisories.');
  assert.doesNotMatch(text(r.customer), /switched off|Switched off|Managed by your organisation|What we did/);
  assert.ok(!r.m.extra.some((x) => x.k === 'Low-spec PC'), 'nothing for the Syncro note either');
  // The Low-spec PC tab was never used: the same, from a result with no readings at all.
  const never = report({ applied: null, before: null, after: null });
  assert.deepEqual([never.m.did, never.m.rows], [[], []]);
  assert.equal(never.m.custAdvice.length, 2);
});

test('the Edge line is only there when that change was made', () => {
  const noEdge = report({ applied: H.applied({ done: 4, extras: ['widgets', 'effects'] }) });
  assert.ok(!noEdge.m.did.some((s) => /Managed by your organisation/.test(s)));
  assert.match(noEdge.m.did[1], /^Switched off 2 background extras/);
  const chrome = report({ applied: H.applied({ done: 2, startup: 0, extras: ['edge-bg', 'chrome-bg'] }) });
  assert.deepEqual(chrome.m.did.filter((s) => /Managed by your organisation/.test(s)), [
    'Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.',
    'Google Chrome now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.',
  ]);
});

test('a part fitted between the readings: no saving is claimed from two different PCs', () => {
  // An SSD fitted during the job: the engine leaves the disk row out, and so does the report.
  const ssd = report({ job: H.job({ part: 'drive' }), parts: { before: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 }, after: { memGB: 3.9, driveKind: 'ssd', driveGB: 500 } } });
  assert.ok(!ssd.m.rows.some((x) => /disk|drive/i.test(x.label)), JSON.stringify(rowsOf(ssd.m)));
  assert.deepEqual(ssd.m.rows.map((x) => x.label), ssd.res.report.rows.map((x) => x.label));
  // Memory fitted: no memory row.
  const mem = report({ job: H.job({ part: 'memory' }), parts: { before: { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 }, after: { memGB: 7.8, driveKind: 'hdd', driveGB: 1000 } }, after: H.after({ memTotalGB: 7.8, memUsedGB: 2.9 }) });
  assert.ok(!mem.m.rows.some((x) => /Memory/.test(x.label)), JSON.stringify(rowsOf(mem.m)));
  // And the list of what else was done between the readings is the technician's, not the customer's.
  assert.ok('between' in ssd.res && ssd.res.between);
  assert.equal(ssd.facts.between, undefined);
});

test('a Fine PC: no advisory, no line, nothing', () => {
  const r = report({ pc: 'fine', applied: null, before: null, after: null }, { band: 'fine' });
  assert.deepEqual(r.res.report.advisories, []);
  assert.deepEqual([r.m.did, r.m.rows, r.m.custAdvice], [[], [], []]);
  const plain = B.model({ now: NOW, job: tuneup, customer: 'Alex Rowan', ticketNumber: '48213' });
  assert.equal(r.customer, B.customerHtml(plain), 'the same report as before Low-spec PC existed');
  assert.equal(r.tech, B.technicianHtml(plain));
  // Rescue, or main not answering: nothing is added and nothing breaks.
  for (const bad of [null, undefined, 'x', [], { available: false }]) assert.equal(B.lowSpecFacts(bad, H.engineResult(), SINCE, NOW), null);
  assert.equal(B.lowSpecFacts(H.runStatus(), null, SINCE, NOW), null);
  assert.equal(B.customerHtml(B.model({ now: NOW, job: tuneup, customer: 'Alex Rowan', ticketNumber: '48213', lowspec: 'x' })), B.customerHtml(plain));
});

test('the customer\u2019s copy never carries the technician\u2019s readings, trade wording or the undo record', () => {
  const r = report();
  for (const html of [r.customer, r.pub]) {
    const t = text(html);
    assert.doesNotMatch(t, /background process/i);
    assert.doesNotMatch(t, /\b151\b|\b121\b/, 'the process counts');
    assert.doesNotMatch(t, /time to start|2 min 41|1 min 58|quicker|161|118 s/i);
    assert.doesNotMatch(t, /processor|\b6%|\b5%/i);
    assert.doesNotMatch(t, /undo record|ls-20261229|restore point|System Restore/i);
    assert.doesNotMatch(t, /S-1-5-21|HKEY|HKLM|HKCU|\\Run\b|\.exe/i);
    assert.doesNotMatch(t, /McAfee|Spotify|Steam/, 'no program is named');
    assert.doesNotMatch(t, /trade|margin|cost price|supplier|part code/i);
    assert.doesNotMatch(t, /could not be made|refused/i);
    assert.doesNotMatch(t, /Your copy only|Since it came in|not recorded/i);
  }
  // What the builder is handed: seven things, none of them the engine's other fields.
  assert.deepEqual(Object.keys(r.facts).sort(), ['advisories', 'did', 'note', 'rows', 'startup', 'syncroNote'].sort());
  for (const k of ['advice', 'between', 'rows', 'headline', 'sub', 'method', 'putBack', 'leftOut']) assert.ok(k in r.res || k === 'putBack', k);
  assert.doesNotMatch(JSON.stringify(r.facts), /Your copy only|Background processes|Time to start|ls-20261229|McAfee/);
  // A result that tries to pass more through: only the three known rows, as text.
  const odd = H.engineResult();
  odd.report.rows.push({ id: 'procs', label: 'Background processes', before: '151', after: '121' }, { id: 'memory', label: 'A second memory row', before: '1', after: '2' });
  odd.report.rows[0].label = '<img src=x onerror=alert(1)>';
  odd.report.whatWeDid.push({ toString: () => 'not a string' }, '<script>alert(1)</script>');
  odd.report.advisories.push({ id: 'x', level: 'Urgent!!', title: '<b>t</b>', text: 'b' });
  const f = B.lowSpecFacts(H.runStatus(), odd, SINCE, NOW);
  assert.deepEqual(f.rows.map((x) => x.id), ['startup', 'memory', 'disk']);
  assert.equal(f.advisories[2].level, 'Worth knowing');
  const html = B.customerHtml(B.model({ now: NOW, job: tuneup, lowspec: f }));
  assert.doesNotMatch(html, /<img src=x|<script>alert|<b>t<\/b>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(text(html), /Background processes|not a string/);
});

test('an old run is not today\u2019s work: readings and changes from an earlier visit stay off the report', () => {
  const res = H.engineResult();
  const late = B.lowSpecFacts(H.runStatus(), res, T0 + 40 * 86400000, T0 + 40 * 86400000 + MIN);
  assert.deepEqual([late.did, late.rows, late.syncroNote], [[], [], '']);
  assert.equal(late.advisories.length, 2, 'the advice is about the PC as it is');
  // With no job: only what was done in the last half day counts.
  assert.equal(B.lowSpecFacts(H.runStatus(), res, 0, NOW).did.length, 3);
  assert.equal(B.lowSpecFacts(H.runStatus(), res, 0, NOW + 13 * 3600000).did.length, 0);
});

test('Syncro and the technician\u2019s copy get one line of counts and figures; the customer\u2019s copy does not', () => {
  const r = report();
  const line = 'Low-spec PC: 5 changes made, 1 could not be made. Undo record was saved on the PC when the changes were made. At idle, before and after: memory in use 3.2 GB to 2.5 GB; start-up programs 11 to 8; disk busy 38% to 14%.';
  assert.deepEqual(r.m.extra.filter((x) => x.k === 'Low-spec PC'), [{ k: 'Low-spec PC', v: line }]);
  assert.ok(text(r.tech).includes(line));
  assert.ok(text(r.priv).includes(line));
  assert.ok(!text(r.customer).includes('5 changes made'));
  assert.ok(!text(r.pub).includes('5 changes made'));
  assert.doesNotMatch(line, /Spotify|Steam|McAfee|DESKTOP|Alex|S-1-5|ls-2026/);
});

test('alongside the report\u2019s own findings: each thing is said once', () => {
  const rec = {
    job: 'tuneup', run: 'r1', startedAt: SINCE, finishedAt: NOW - MIN, steps: {},
    before: { at: SINCE, startup: { on: 12 } }, after: { at: NOW - MIN, startup: { on: 9 }, freeC: { gb: 12, pct: 5 } },
    changes: { startup: { off: ['a'], on: [] }, cleanup: { mb: 4403 } },
  };
  const live = { ram: { gb: 4, used: 1, slots: 2 }, insights: [{ id: 'ram-low', found: '4 GB fitted.', doText: 'Quote 16 GB.' }] };
  const res = H.engineResult();
  const facts = B.lowSpecFacts(H.runStatus(), res, SINCE, NOW);
  const m = B.model({ now: NOW, job: tuneup, record: rec, live, lowspec: facts });
  // Programs stopped on the Startup tab and by Low-spec PC: one sentence, added up, in the sample's words.
  assert.deepEqual(m.did.filter((s) => /starting with Windows/.test(s)), ['Stopped 3 programs starting with Windows, so it has less to load when it starts.']);
  // One "Programs starting with Windows" row: the idle readings'.
  assert.deepEqual(m.rows.filter((x) => x.label === 'Programs starting with Windows').map((x) => [x.before, x.now]), [['11', '8']]);
  assert.equal(m.rows[m.rows.length - 2].label, 'Memory free with nothing open');
  assert.equal(m.rows[m.rows.length - 1].label, 'How busy the hard disk is with nothing open');
  // The technician's copy keeps both counts, each with where it came from.
  assert.ok(m.allRows.some((x) => x.key === 'startup' && x.before === '12' && x.now === '9'));
  assert.ok(m.allRows.some((x) => x.key === 'lowspec-startup' && x.label === 'Programs starting with Windows (idle readings)' && x.srcB === 'idle reading'));
  // Memory is advised once, "if this model can take it", with Information's detail kept for the technician.
  const memAdvice = m.advice.filter((a) => /^Memory:/.test(a.title));
  assert.equal(memAdvice.length, 1);
  assert.equal(memAdvice[0].key, 'lowspec-memory');
  assert.match(memAdvice[0].body, /if this model can take it/);
  assert.match(memAdvice[0].tech, /4 GB fitted\. Quote 16 GB\./);
  // Without Low-spec PC the report is as it was.
  const plain = B.model({ now: NOW, job: tuneup, record: rec, live });
  assert.deepEqual(plain.did.filter((s) => /starting with Windows/.test(s)), ['Stopped 1 program starting with Windows, so it starts up faster.']);
  assert.deepEqual(plain.advice.filter((a) => /^Memory:/.test(a.title)).map((a) => a.key), ['ram-low']);
  assert.equal(plain.rowsNote, '');
  // Low-spec PC made no start-up change: the Startup tab's own sentence stays.
  const noStart = B.model({ now: NOW, job: tuneup, record: rec, live, lowspec: B.lowSpecFacts(H.runStatus({ applied: H.applied({ done: 3, startup: 0 }) }), H.engineResult({ applied: H.applied({ done: 3, startup: 0 }) }), SINCE, NOW) });
  assert.deepEqual(noStart.did.filter((s) => /starting with Windows/.test(s)), ['Stopped 1 program starting with Windows, so it starts up faster.']);
});

test('the report screen asks main for the result and hands the builder only the builder\u2019s cut of it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'report-ui.js'), 'utf8');
  assert.match(src, /B\.lowSpecFacts\(okData\(st\), okData\(res\), since, Date\.now\(\)\)/);
  assert.match(src, /lowspec: lowspec \|\| null/);
  assert.equal((src.match(/window\.lowSpec/g) || []).length, 1);
  assert.doesNotMatch(src, /\.advice\.tech|yourCopyOnly|\.between|putBack/);
  const build = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'report-build.js'), 'utf8');
  assert.doesNotMatch(build, /\.advice\.tech|yourCopyOnly|\.between\b|record\b.*ls-/);
});

test('changes made on this job and put back since: nothing on the customer\u2019s copy, one honest line of counts on the technician\u2019s', () => {
  const back = { at: T0 + 100 * MIN, back: 4, left: 1, open: true };
  const r = report({ back });
  // No reading goes to the customer, and nothing says "put back". The one change the put back could
  // not put back (the record stays open for it) is still switched off on their computer: a count says so.
  assert.deepEqual([r.facts.did, r.facts.rows, r.facts.note], [['We switched off 1 thing this computer does not need.'], [], '']);
  assert.doesNotMatch(r.customer + r.pub, /low-spec|Low-spec|put back|switched off [2-9]/);
  // Put back whole: nothing of the low-spec changes is claimed to the customer.
  const whole = report({ back: { at: T0 + 100 * MIN, back: 5, left: 0, open: false } });
  assert.deepEqual([whole.facts.did, whole.facts.rows, whole.facts.note], [[], [], '']);
  assert.doesNotMatch(whole.customer + whole.pub, /low-spec|Low-spec|put back|switched off/);
  // The technician's copy and the private Syncro note still say what happened: counts only.
  const line = 'Low-spec PC: 5 changes made, 1 could not be made. Later put back: 4 put back, 1 left as it is. No before-and-after figures: the changes were put back after the readings.';
  assert.equal(r.facts.syncroNote, line);
  assert.ok(r.tech.includes('Low-spec PC') && r.tech.includes('Later put back: 4 put back, 1 left as it is.'), 'the technician\u2019s copy');
  assert.ok(r.priv.includes('Later put back: 4 put back, 1 left as it is.'), 'the private Syncro note');
  assert.doesNotMatch(line, /GB|%|Alex|Rowan|DESKTOP|Spotify|Steam/);
  // Changes from an earlier visit: no line on today's report.
  const res = H.engineResult({ back });
  assert.equal(B.lowSpecFacts(H.runStatus({ back }), res, T0 + 40 * 86400000, T0 + 40 * 86400000 + MIN).syncroNote, '');
});

test('an earlier Apply still in place after the last one was put back: the job step never reads as plainly "put back", the note is allowed by the page and by main, and the report still tells the customer what is switched off', () => {
  // The words of the step note: the same list on the page and in main, and both keep the new notes.
  for (const n of ['1 change put back, 2 earlier not put back', '5 changes made, 2 earlier not put back', '5 changes put back, 1 earlier not put back']) { assert.equal(D.cleanNote(n), n); assert.equal(jobsStore.cleanNote(n), n); }
  // The report: the last Apply made 0 changes that stand (all put back), yet 2 earlier ones are still in place.
  const R = require('../../src/main/lowspec/result');
  const back = { at: T0 + 100 * MIN, back: 5, left: 0, open: false };
  const part = { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 };
  const res = R.buildResult({ before: H.before(), after: H.after(), applied: H.applied(), back, job: H.job(), parts: { before: part, after: part }, earlier: [{ at: T0 - 10 * MIN, done: 2, lost: true }] });
  res.leaveOut = false;
  res.report.include = res.report.whatWeDid.length > 0 || res.report.rows.length > 0;
  const facts = B.lowSpecFacts(H.runStatus({ back }), res, SINCE, NOW);
  assert.deepEqual(facts.did, ['We switched off 2 things this computer does not need.']);
  assert.deepEqual(facts.rows, [], 'no figures: the readings were taken with the changes in place');
  assert.match(facts.syncroNote, /Later put back: 5 put back, 0 left as they are\. 2 earlier changes could not be put back: the undo record could not be used when TM Toolset last looked\./);
  // Only the earlier changes stand (the last Apply made none): the customer is still told, where "done" alone used to say nothing.
  const none = R.buildResult({ before: H.before(), after: H.after(), applied: Object.assign(H.applied(), { done: 0, refused: 0, startup: 0, extras: [] }), job: H.job(), parts: { before: part, after: part }, earlier: [{ at: T0 - 10 * MIN, done: 2, lost: false }] });
  assert.deepEqual([none.counts.done, none.counts.earlier], [0, 2]);
  const f2 = B.lowSpecFacts(H.runStatus(), none, SINCE, NOW);
  assert.deepEqual(f2.did, ['We switched off 2 things this computer does not need.']);
});

// ---- round five, second set -------------------------------------------------------------
test('a new before reading was taken with earlier changes still in place (no Apply noted for the new run): the report still tells the customer, and the technician\u2019s copy still counts them, while they are this job\u2019s', () => {
  const R = require('../../src/main/lowspec/result');
  const part = { memGB: 3.9, driveKind: 'hdd', driveGB: 1000 };
  const res = R.buildResult({ before: H.before(), after: null, applied: null, back: null, job: H.job(), parts: { before: part, after: null }, earlier: [{ at: T0 - 10 * MIN, done: 1, lost: false }] });
  res.report.include = res.report.whatWeDid.length > 0;
  assert.deepEqual([res.counts.done, res.counts.earlier], [0, 1]);
  const status = (at) => Object.assign(H.runStatus({ applied: null, after: null }), { earlier: { changes: 1, lost: 0, at } });
  const f = B.lowSpecFacts(status(T0 - 10 * MIN), res, SINCE, NOW);
  assert.deepEqual(f.did, ['We switched off 1 thing this computer does not need.']);
  assert.equal(f.syncroNote, 'Low-spec PC: 1 earlier change not put back: the undo record was on the PC when TM Toolset last looked.');
  // Main says when the earlier changes were made; without that, or from an earlier visit, nothing is claimed.
  assert.deepEqual(B.lowSpecFacts(Object.assign(H.runStatus({ applied: null, after: null }), { earlier: { changes: 1, lost: 0 } }), res, SINCE, NOW).did, []);
  const old = B.lowSpecFacts(status(T0 - 40 * 86400000), res, SINCE, NOW);
  assert.deepEqual([old.did, old.syncroNote], [[], '']);
});

test('the step note after a put back that left some: how many are not put back, in words the page and main both keep', () => {
  for (const n of ['5 changes made, 1 not put back', '2 changes made, 2 not put back', '4 put back, 1 not, 2 earlier not put back']) { assert.equal(D.cleanNote(n), n); assert.equal(jobsStore.cleanNote(n), n); assert.ok(n.length <= 48); }
  const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'jobs-ui.js'), 'utf8');
  assert.match(src, /' made, ' \+ backLeft \+ ' not put back'/);
  assert.match(src, /backDone \+ ' put back, ' \+ backLeft \+ ' not' \+ earlyNote/);
});
