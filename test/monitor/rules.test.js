'use strict';
// The verdict rules: every threshold and hold-back in the approved sample's
// Notes, the small-PC cases, and the wording of the top line. Made-up figures.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const H = require('./helpers');
const R = require(path.join(H.MON, 'rules.js'));
const known = require(path.join(H.MON, 'known.js'));

const NOW = 1700000600000;
const GB8 = Math.round(7.9 * H.GIB);
const pts = (sec, v, o) => H.points(NOW, sec, v, o);
// A quiet PC, with whatever the test changes laid over it.
function pc(over, extra) {
  const series = Object.assign({
    cpu: pts(200, 20), mem: pts(200, 49), avail: pts(200, 4 * H.GIB), disk: pts(200, 4, { stepSec: 3 }), irq: pts(200, 1, { stepSec: 3 }), ownCpu: pts(200, 1),
  }, over || {});
  return R.judgePc(Object.assign({ now: NOW, series, latest: { commitPct: 41, ownMemBytes: 200 * H.MIB }, hold: {}, tmJob: false, since: {} }, extra || {}));
}
const ids = (r) => r.fired.map((f) => f.id);

test('the thresholds are the ones in the Notes', () => {
  assert.deepEqual(R.T.cpu, { amber: { pct: 80, sec: 60 }, red: { pct: 90, sec: 180 } });
  assert.deepEqual(R.T.mem, { amber: { pct: 85, sec: 120, availBytes: H.GIB }, red: { pct: 92, sec: 120 }, commitRedPct: 90 });
  assert.deepEqual(R.T.disk, { amber: { pct: 90, sec: 60 }, red: { pct: 95, sec: 180 } });
  assert.deepEqual(R.T.irq, { amber: { pct: 15, sec: 60 }, red: { pct: 30, sec: 60 } });
  assert.deepEqual(R.T.own, { cpuPct: 5, sec: 120, memBytes: 600 * H.MIB });
  assert.equal(R.T.program.cpuShare, 1 / 3);
  assert.equal(R.T.program.memShare, 1 / 5);
  assert.equal(R.T.program.busyCpuPct, 10);
  assert.equal(R.T.measureSec, 30);
  assert.equal(R.T.settleSec, 300);
  assert.equal(R.T.panelSec, 30);
});

test('a quiet PC: nothing fires', () => {
  const r = pc();
  assert.equal(r.overall, 'ok');
  assert.deepEqual(r.states, { cpu: 'ok', mem: 'ok', disk: 'ok', irq: 'ok', own: 'ok' });
  assert.deepEqual(r.fired, []);
});

test('processor: amber at 80% for a minute, red at 90% for 3 minutes', () => {
  assert.equal(pc({ cpu: pts(200, 79.9) }).states.cpu, 'ok');
  let r = pc({ cpu: pts(60, 80) });
  assert.equal(r.states.cpu, 'amber');
  assert.equal(r.overall, 'amber');
  assert.deepEqual(r.fired, [{ id: 'cpu-amber', text: 'processor 80% or more in use for a minute' }]);
  assert.equal(pc({ cpu: pts(40, 99) }).states.cpu, 'ok', '40 seconds is not a minute');
  assert.equal(pc({ cpu: pts(150, 95) }).states.cpu, 'amber', '95% for two and a half minutes is amber, not red');
  r = pc({ cpu: pts(200, 90) });
  assert.equal(r.states.cpu, 'red');
  assert.deepEqual(ids(r), ['cpu-red']);
  assert.equal(r.overall, 'red');
  // A spike inside a quiet minute does not fire.
  assert.equal(pc({ cpu: pts(60, (t) => (t > NOW - 10000 ? 100 : 30)) }).states.cpu, 'ok');
});

test('memory: amber at 85% with under 1 GB available for 2 minutes; red at 92% for 2 minutes', () => {
  const low = pts(200, 0.8 * H.GIB);
  assert.equal(pc({ mem: pts(200, 84.9), avail: low }).states.mem, 'ok');
  let r = pc({ mem: pts(200, 85), avail: low });
  assert.equal(r.states.mem, 'amber');
  assert.deepEqual(r.fired, [{ id: 'mem-amber', text: 'memory 85% or more in use with under 1 GB available for 2 minutes' }]);
  assert.equal(pc({ mem: pts(200, 88), avail: pts(200, 1.5 * H.GIB) }).states.mem, 'ok', '88% with 1.5 GB still available is not amber');
  assert.equal(pc({ mem: pts(100, 88), avail: pts(100, 0.5 * H.GIB) }).states.mem, 'ok', 'under 2 minutes');
  r = pc({ mem: pts(200, 92), avail: pts(200, 1.5 * H.GIB) });
  assert.equal(r.states.mem, 'red');
  assert.deepEqual(r.fired, [{ id: 'mem-red', text: 'memory 92% or more in use for 2 minutes' }]);
  assert.equal(pc({ mem: pts(100, 97), avail: low }).states.mem, 'ok', '97% for under 2 minutes');
});

test('memory: red as soon as committed memory reaches 90% of the limit; the page file is not a rule', () => {
  assert.equal(pc({}, { latest: { commitPct: 89.9 } }).states.mem, 'ok');
  const r = pc({}, { latest: { commitPct: 90 } });
  assert.equal(r.states.mem, 'red');
  assert.equal(r.memByCommitOnly, true);
  assert.deepEqual(r.fired, [{ id: 'commit-red', text: 'committed memory 90% or more of the limit' }]);
  const both = pc({ mem: pts(200, 92) }, { latest: { commitPct: 96 } });
  assert.deepEqual(ids(both), ['mem-red', 'commit-red']);
  assert.equal(both.memByCommitOnly, false);
  assert.ok(!Object.keys(R.FIRED).some((k) => /page/.test(k) || /page file/.test(R.FIRED[k])));
});

test('disk: amber when the busiest drive is 90% busy for a minute, red at 95% for 3 minutes', () => {
  const d = (sec, v) => pts(sec, v, { stepSec: 3 });
  assert.equal(pc({ disk: d(200, 89) }).states.disk, 'ok');
  assert.deepEqual(ids(pc({ disk: d(60, 90) })), ['disk-amber']);
  assert.equal(pc({ disk: d(150, 100) }).states.disk, 'amber');
  const r = pc({ disk: d(200, 95) });
  assert.equal(r.states.disk, 'red');
  assert.deepEqual(r.fired, [{ id: 'disk-red', text: 'busiest drive 95% or more busy for 3 minutes' }]);
});

test('drivers and hardware: amber at 15% of the processor for a minute, red at 30%', () => {
  const d = (sec, v) => pts(sec, v, { stepSec: 3 });
  assert.equal(pc({ irq: d(200, 14.9) }).states.irq, 'ok');
  assert.deepEqual(ids(pc({ irq: d(200, 15) })), ['irq-amber']);
  assert.equal(pc({ irq: d(40, 50) }).states.irq, 'ok');
  const r = pc({ irq: d(200, 30) });
  assert.equal(r.states.irq, 'red');
  assert.deepEqual(ids(r), ['irq-red']);
});

test('TM Toolset itself: amber over 5% of the processor for 2 minutes with no job running, or over 600 MB', () => {
  assert.equal(pc({ ownCpu: pts(200, 5) }).states.own, 'ok', 'exactly 5% is not over');
  let r = pc({ ownCpu: pts(200, 5.1) });
  assert.equal(r.states.own, 'amber');
  assert.equal(r.overall, 'amber');
  assert.equal(r.ownBy, 'cpu');
  assert.deepEqual(ids(r), ['own-cpu']);
  assert.equal(pc({ ownCpu: pts(100, 40) }).states.own, 'ok', 'under 2 minutes');
  assert.equal(pc({ ownCpu: pts(200, 40, { job: true }) }).states.own, 'ok', 'a job was running in that time');
  assert.equal(pc({ ownCpu: pts(200, 40) }, { tmJob: true }).states.own, 'ok', 'a job is running now');
  assert.equal(pc({}, { latest: { ownMemBytes: 600 * H.MIB } }).states.own, 'ok');
  r = pc({}, { latest: { ownMemBytes: 601 * H.MIB } });
  assert.equal(r.states.own, 'amber');
  assert.equal(r.ownBy, 'mem');
  assert.deepEqual(r.fired, [{ id: 'own-mem', text: 'TM Toolset itself over 600 MB of memory' }]);
});

test('held back: everything for the first 30 seconds, and for 5 minutes after a restart, waking or unlocking', () => {
  const hot = { cpu: pts(200, 99), mem: pts(200, 99), avail: pts(200, 1000), disk: pts(200, 100, { stepSec: 3 }), irq: pts(200, 60, { stepSec: 3 }), ownCpu: pts(200, 50) };
  let r = pc(hot, { hold: { measuring: true }, latest: { commitPct: 99, ownMemBytes: 900 * H.MIB } });
  assert.equal(r.overall, 'measuring');
  assert.deepEqual(r.states, { cpu: 'ok', mem: 'ok', disk: 'ok', irq: 'ok', own: 'ok' });
  assert.deepEqual(r.fired, []);
  for (const kind of ['restart', 'wake', 'unlock']) {
    r = pc(hot, { hold: { settle: { kind, agoSec: 120 } }, latest: { commitPct: 99, ownMemBytes: 900 * H.MIB } });
    assert.equal(r.overall, 'settling', kind);
    assert.deepEqual(r.fired, []);
    assert.deepEqual(r.states, { cpu: 'ok', mem: 'ok', disk: 'ok', irq: 'ok', own: 'ok' });
  }
  assert.equal(pc(hot).overall, 'red', 'the same readings with nothing held');
});

test('while TM Toolset runs a job: processor and disk warnings are held, memory warnings still show', () => {
  const job = { job: true };
  const busy = { cpu: pts(200, 95, job), disk: pts(200, 99, { stepSec: 3, job: true }), irq: pts(200, 40, { stepSec: 3, job: true }), mem: pts(200, 93), avail: pts(200, 0.3 * H.GIB) };
  const r = pc(busy, { tmJob: true });
  assert.equal(r.states.cpu, 'held');
  assert.equal(r.states.disk, 'held');
  assert.equal(r.states.irq, 'held');
  assert.deepEqual(r.held, ['cpu', 'disk', 'irq']);
  assert.equal(r.states.mem, 'red', 'a memory warning still shows');
  assert.deepEqual(ids(r), ['mem-red']);
  assert.equal(r.overall, 'red');
  const calm = pc({ cpu: pts(200, 95, job), disk: pts(200, 99, { stepSec: 3, job: true }) }, { tmJob: true });
  assert.equal(calm.overall, 'ok', 'held readings do not turn the dot amber or red');
  assert.equal(pc({ cpu: pts(200, 30, job) }, { tmJob: true }).states.cpu, 'ok', 'a job with a quiet processor is not "held"');
});

test('after a job ends, its readings never fire a warning: a clean minute is needed', () => {
  // The job ended 20 seconds ago; the processor has stayed at 95%.
  const mixed = pts(200, 95).map((p) => (p.t <= NOW - 20000 ? Object.assign({ job: true }, p) : p));
  assert.equal(pc({ cpu: mixed }).states.cpu, 'held');
  // It ended 70 seconds ago: the last minute is clean, so amber; the 3-minute rule still holds job time.
  const later = pts(200, 95).map((p) => (p.t <= NOW - 70000 ? Object.assign({ job: true }, p) : p));
  const r = pc({ cpu: later });
  assert.equal(r.states.cpu, 'amber');
  assert.deepEqual(ids(r), ['cpu-amber']);
});

test('how long it has lasted: counted from when the rule first fired, plus the time it took to fire', () => {
  const first = pc({ mem: pts(200, 92) });
  assert.equal(first.since.mem, NOW - 120000);
  assert.equal(first.durations.mem, 120);
  const later = R.judgePc({
    now: NOW + 120000, hold: {}, since: first.since, latest: {},
    series: { mem: H.points(NOW + 120000, 200, 92), avail: H.points(NOW + 120000, 200, H.GIB / 2), cpu: [], disk: [], irq: [], ownCpu: [] },
  });
  assert.equal(later.durations.mem, 240);
  const gone = R.judgePc({ now: NOW + 240000, hold: {}, since: later.since, latest: {}, series: { mem: H.points(NOW + 240000, 200, 50), avail: [], cpu: [], disk: [], irq: [], ownCpu: [] } });
  assert.deepEqual(gone.since, {});
});

test('readings: averages need 90% of the time covered, and bad points are ignored', () => {
  assert.deepEqual(R.windowStats([], NOW, 60), { n: 0, avg: null, covered: false, job: false });
  assert.equal(R.windowStats(pts(54, 10), NOW, 60).covered, true);
  assert.equal(R.windowStats(pts(52, 10), NOW, 60).covered, false);
  const s = R.windowStats([{ t: NOW - 1000, v: 10 }, { t: NOW - 500, v: NaN }, null, { t: NOW + 5, v: 99 }, { t: NOW, v: 30, job: true }], NOW, 60);
  assert.deepEqual([s.n, s.avg, s.job], [2, 20, true]);
});

// ---- programs ------------------------------------------------------------------

const row = (exe, o) => {
  const where = o && o.where !== undefined ? o.where : null;
  const entry = known.lookup(exe, where);
  return Object.assign({
    key: exe.toLowerCase(), exe, kind: 'program', name: entry ? entry.name : exe, short: (entry && entry.short) || (entry ? entry.name : exe),
    known: entry, busy: entry && entry.busy ? entry.busy : null, cpuPct: 1, memMB: 100, commitMB: 150, topCommitMB: 150, count: 1,
  }, o || {});
};
const ownRow = (o) => Object.assign({ key: '@own', exe: null, kind: 'own', name: 'TM Toolset', short: 'TM Toolset', known: null, busy: null, cpuPct: 1, memMB: 190, commitMB: 260, count: 6 }, o || {});
const facts8 = { memTotalBytes: GB8, cores: 4, threads: 8 };
const judge = (rows, pcState, o) => R.judgePrograms(Object.assign({ rows, pc: pcState, facts: facts8, cpuPct: 20, tmJob: false, ready: true }, o || {}));
const verdicts = (j) => Object.fromEntries(j.rows.map((r) => [r.key, [r.verdictCpu, r.verdictMem]]));

test('programs on a quiet PC: Normal when recognised, Nothing flagged when not, never High', () => {
  const j = judge([row('msedge.exe', { cpuPct: 25, commitMB: 3000 }), row('explorer.exe'), row('svchost.exe', { where: 'Windows', commitMB: 2500, topCommitMB: 300 }), row('oddtool.exe', { cpuPct: 19 })], pc());
  assert.deepEqual(verdicts(j), {
    'msedge.exe': ['Normal', 'Normal'],
    'explorer.exe': ['Nothing flagged', 'Nothing flagged'],
    'svchost.exe': ['Nothing flagged', 'Nothing flagged'],
    'oddtool.exe': ['Nothing flagged', 'Nothing flagged'],
  });
  assert.deepEqual(j.fired, []);
});

test('programs: no verdict until the panel has been open for 30 seconds', () => {
  const j = judge([row('chrome.exe', { commitMB: 5700 })], pc({ mem: pts(200, 92) }), { ready: false });
  assert.deepEqual(verdicts(j), { 'chrome.exe': [null, null] });
  assert.equal(j.ready, false);
  assert.equal(j.rows[0].highMem, true, 'the rule is still worked out, for the rules-fired list');
});

test('one program, processor: High only when the whole processor is amber or red and it holds a third of what is in use', () => {
  const hot = pc({ cpu: pts(200, 86) });
  let j = judge([row('oddtool.exe', { cpuPct: 28.6 }), row('chrome.exe', { cpuPct: 28.7 })], hot, { cpuPct: 86 });
  assert.deepEqual(verdicts(j), { 'oddtool.exe': ['Nothing flagged', 'Nothing flagged'], 'chrome.exe': ['High', 'Normal'] });
  assert.deepEqual(j.fired, [{ id: 'program-cpu', text: 'one program holding a third or more of the processor in use (chrome.exe)', exe: 'chrome.exe' }]);
  // The same program on a quiet PC is never blamed: a quarter of the processor can be one busy thread.
  j = judge([row('chrome.exe', { cpuPct: 25 })], pc({ cpu: pts(200, 30) }), { cpuPct: 30 });
  assert.deepEqual(verdicts(j), { 'chrome.exe': ['Normal', 'Normal'] });
  // Held because TM Toolset is the cause: nobody else is blamed.
  j = judge([row('chrome.exe', { cpuPct: 60 })], pc({ cpu: pts(200, 95, { job: true }) }, { tmJob: true }), { cpuPct: 95, tmJob: true });
  assert.equal(j.rows[0].verdictCpu, 'Normal');
});

test('one program, memory: High only when memory is amber or red and it has asked for a fifth of the PC\'s memory', () => {
  const fifth = GB8 / 5 / H.MIB;
  const short = pc({ mem: pts(200, 92) });
  let j = judge([row('chrome.exe', { commitMB: fifth + 1 }), row('oddtool.exe', { commitMB: fifth - 1 })], short);
  assert.deepEqual(verdicts(j), { 'chrome.exe': ['Normal', 'High'], 'oddtool.exe': ['Nothing flagged', 'Nothing flagged'] });
  assert.deepEqual(j.fired.map((f) => f.text), ["one program asking for a fifth or more of the PC's memory (chrome.exe)"]);
  j = judge([row('chrome.exe', { commitMB: 5700 })], pc());
  assert.equal(j.rows[0].verdictMem, 'Normal', 'not High while memory is fine');
  // Service Host is many unrelated processes: judged on its largest one, not the total.
  j = judge([row('svchost.exe', { where: 'Windows', commitMB: 2600, topCommitMB: 400 })], short);
  assert.equal(j.rows[0].verdictMem, 'Nothing flagged');
  j = judge([row('svchost.exe', { where: 'Windows', commitMB: 2600, topCommitMB: 1700 })], short);
  assert.equal(j.rows[0].verdictMem, 'High');
});

test('"Busy for now": a known Windows job at a tenth of the processor is the reason, not a fault', () => {
  const hot = pc({ cpu: pts(200, 86) });
  let j = judge([row('TiWorker.exe', { where: 'Windows', cpuPct: 60 }), row('MsMpEng.exe', { where: 'ProgramData', cpuPct: 9.9 }), row('SearchIndexer.exe', { where: 'Windows', cpuPct: 10 })], hot, { cpuPct: 86 });
  assert.deepEqual(verdicts(j), {
    'tiworker.exe': ['Busy for now', 'Normal'],
    'msmpeng.exe': ['Normal', 'Normal'],
    'searchindexer.exe': ['Busy for now', 'Normal'],
  });
  assert.deepEqual(j.fired, [], 'a known Windows job is never High for the processor');
  assert.deepEqual(j.heldBusy.map((b) => [b.exe, b.what]), [['TiWorker.exe', 'Windows updates or repairs'], ['SearchIndexer.exe', 'Windows Search indexing']]);
  // On a quiet PC too: it is a description, not a blame.
  j = judge([row('MsMpEng.exe', { where: 'ProgramData', cpuPct: 27 })], pc());
  assert.equal(j.rows[0].verdictCpu, 'Busy for now');
  // Service Host only when its busiest services are Windows Update's.
  assert.deepEqual(known.serviceBusy(['SysMain', 'wuauserv']).what, 'Windows Update');
  assert.equal(known.serviceBusy(['SysMain', 'Themes']), null);
});

test('a look-alike is not recognised: a Windows name running from somewhere else', () => {
  assert.equal(known.lookup('svchost.exe', 'a user folder'), null);
  assert.equal(known.lookup('TiWorker.exe', 'somewhere else'), null);
  assert.equal(known.lookup('svchost.exe', 'Windows').name, 'Service Host');
  assert.equal(known.lookup('svchost.exe', null).name, 'Service Host', 'where it runs from could not be read');
  assert.equal(known.lookup('chrome.exe', 'a user folder').name, 'Google Chrome', 'browsers install per user too');
  assert.equal(known.lookup('toString', null), null);
  const j = judge([row('TiWorker.exe', { where: 'a user folder', cpuPct: 60 })], pc({ cpu: pts(200, 86) }), { cpuPct: 86 });
  assert.equal(j.rows[0].verdictCpu, 'High', 'not excused as a Windows job');
});

test('a look-alike Defender is not excused: MsMpEng.exe is only itself in ProgramData or Program Files', () => {
  const hot = pc({ cpu: pts(200, 92) });
  assert.equal(known.lookup('MsMpEng.exe', 'ProgramData').busy.what, 'a Microsoft Defender scan');
  assert.equal(known.lookup('MsMpEng.exe', 'Programs').name, 'Microsoft Defender Antivirus');
  for (const where of ['a user folder', 'somewhere else', 'Windows']) {
    assert.equal(known.lookup('MsMpEng.exe', where), null, where);
    const fake = row('MsMpEng.exe', { where, cpuPct: 85 });
    assert.equal(fake.name, 'MsMpEng.exe', 'shown under its file name, not as Microsoft Defender');
    const j = judge([fake], hot, { cpuPct: 92 });
    assert.equal(j.rows[0].verdictCpu, 'High', where);
    assert.deepEqual(j.heldBusy, [], 'not held back as a Defender scan');
    assert.deepEqual(j.fired.map((f) => f.id), ['program-cpu']);
    const s = top({ pc: hot, programs: j });
    assert.equal(s.lines[0].kind, 'cpu-program');
    assert.equal(s.lines[0].title, 'MsMpEng.exe is using 85% of the processor');
  }
});

test('a Windows job whose folder could not be read is named, but not excused as busy', () => {
  for (const exe of ['MsMpEng.exe', 'TiWorker.exe', 'SearchIndexer.exe', 'MoUsoCoreWorker.exe', 'CompatTelRunner.exe', 'MRT.exe', 'defrag.exe', 'dism.exe']) {
    const e = known.lookup(exe, null);
    assert.ok(e && e.name, exe + ' is still named');
    assert.equal(e.busy, undefined, exe + ' is not excused without its folder');
    assert.equal(e.cpuNote, known.TABLE[exe.toLowerCase()].cpuNote);
  }
  const hot = pc({ cpu: pts(200, 92) });
  const j = judge([row('TiWorker.exe', { cpuPct: 60 })], hot, { cpuPct: 92 });
  assert.equal(j.rows[0].name, 'Windows Modules Installer');
  assert.equal(j.rows[0].verdictCpu, 'High');
  assert.equal(judge([row('TiWorker.exe', { cpuPct: 60 })], pc()).rows[0].verdictCpu, 'Normal', 'and on a quiet PC it is simply Normal');
  // Every job the app excuses says where the real one lives, bar DISM's helper,
  // which Windows copies to a temporary folder (the signed-in person's, for Disk Clean-up).
  const open = Object.keys(known.TABLE).filter((k) => known.TABLE[k].busy && !known.TABLE[k].from);
  assert.deepEqual(open, ['dismhost.exe']);
});

test('Memory Compression is a Symptom, never High', () => {
  const comp = (mb) => ({ key: 'memory compression', exe: 'Memory Compression', kind: 'compression', name: 'Memory Compression', known: known.lookup('memory compression', null), cpuPct: 0, memMB: mb, commitMB: null, count: 1 });
  assert.equal(judge([comp(1130)], pc({ mem: pts(200, 92) })).rows[0].verdictMem, 'Symptom');
  assert.equal(judge([comp(200)], pc()).rows[0].verdictMem, 'Normal');
  assert.equal(judge([comp(1100)], pc()).rows[0].verdictMem, 'Symptom', 'a large figure, even before a rule fires');
  assert.deepEqual(judge([comp(4000)], pc({ mem: pts(200, 92) })).fired, []);
});

test('TM Toolset in the list: High when its own rule fired, Busy for now during its own job', () => {
  assert.deepEqual(verdicts(judge([ownRow()], pc())), { '@own': ['Normal', 'Normal'] });
  assert.equal(judge([ownRow({ cpuPct: 9 })], pc({ ownCpu: pts(200, 9) })).rows[0].verdictCpu, 'High');
  assert.equal(judge([ownRow({ memMB: 700 })], pc({}, { latest: { ownMemBytes: 700 * H.MIB } })).rows[0].verdictMem, 'High');
  assert.equal(judge([ownRow({ cpuPct: 40 })], pc({}, { tmJob: true }), { tmJob: true }).rows[0].verdictCpu, 'Busy for now');
});

test('a small PC: 2 cores or 4 GB, so no program is blamed', () => {
  const twoCores = { memTotalBytes: GB8, cores: 2, threads: 4 };
  let j = judge([row('chrome.exe', { cpuPct: 70 })], pc({ cpu: pts(200, 90) }), { cpuPct: 90, facts: twoCores });
  assert.equal(j.rows[0].verdictCpu, 'Normal');
  assert.deepEqual(j.fired, []);
  // Cores not known yet (or TM Rescue): 2 threads counts as small, 4 threads does not.
  assert.equal(R.smallPc({ threads: 2 }).cpu, true);
  assert.equal(R.smallPc({ threads: 4 }).cpu, false);
  assert.equal(R.smallPc({ cores: 2, threads: 4 }).cpu, true);
  assert.equal(R.smallPc({ cores: 4, threads: 4 }).cpu, false);
  const fourGb = { memTotalBytes: Math.round(3.9 * H.GIB), cores: 4, threads: 4 };
  j = judge([row('chrome.exe', { commitMB: 3000 })], pc({ mem: pts(200, 93) }), { facts: fourGb });
  assert.equal(j.rows[0].verdictMem, 'Normal');
  assert.deepEqual(j.fired, []);
  assert.equal(R.smallPc({ memTotalBytes: 4 * H.GIB }).mem, true);
  assert.equal(R.smallPc({ memTotalBytes: Math.round(5.9 * H.GIB) }).mem, false);
});

// ---- the top line ----------------------------------------------------------------

const top = (o) => R.summarise(Object.assign({ pc: pc(), programs: null, panel: { open: true, listing: true }, avg: { cpuPct: 23, memPct: 49 }, disk: { drive: 'C:', kind: 'SSD' }, facts: facts8, hold: {}, tmJob: false }, o));

test('top line: nothing flagged', () => {
  const s = top({ programs: judge([row('msedge.exe')], pc()) });
  assert.deepEqual(s.lines, [{ kind: 'ok', tone: 'ok', icon: 'ok', title: 'Nothing flagged', detail: 'No warning has fired in the last minute. This is a quick look, not a full health check.' }]);
  assert.deepEqual(s.buttons, []);
  assert.equal(s.headline, 'nothing flagged');
});

test('top line: the memory problem drawn in view 5, word for word', () => {
  const state = R.judgePc({
    now: NOW, hold: {}, tmJob: false, latest: { commitPct: 96 }, since: { mem: NOW - 240000 },
    series: { cpu: pts(200, 58), mem: pts(200, 92), avail: pts(200, 0.6 * H.GIB), disk: pts(200, 62, { stepSec: 3 }), irq: [], ownCpu: pts(200, 1) },
  });
  const j = judge([
    row('chrome.exe', { cpuPct: 19, memMB: 3174, commitMB: 5734, count: 38 }),
    row('TiWorker.exe', { where: 'Windows', cpuPct: 27, memMB: 140, commitMB: 180 }),
    row('svchost.exe', { where: 'Windows', memMB: 430, commitMB: 900, topCommitMB: 120, count: 61 }),
    ownRow(),
  ], state, { cpuPct: 58 });
  const s = top({ pc: state, programs: j });
  assert.equal(s.lines[0].title, "Chrome has asked for 5.6 GB of this PC's 7.9 GB");
  assert.equal(s.lines[0].detail, 'Memory has been 92% full for 4 minutes, so the PC is likely to feel slow. Closing tabs in Chrome is the quickest way to free some.');
  assert.deepEqual([s.lines[0].tone, s.lines[0].icon, s.lines[0].kind], ['red', 'warn', 'mem-program']);
  assert.deepEqual(s.lines[1], { kind: 'busy', tone: 'info', icon: 'info', title: 'Busy for now: Windows is working on updates or repairs', detail: 'That is using 27% of the processor. It usually finishes by itself.' });
  assert.equal(s.lines.length, 2);
  assert.deepEqual(s.buttons, ['ask', 'taskmgr']);
  assert.equal(s.headline, 'memory 92% full');
  assert.deepEqual(verdicts(j)['chrome.exe'], ['Normal', 'High']);
  assert.deepEqual(top({ pc: state, programs: j, rescue: true }).buttons, ['ask'], 'no Task Manager button in TM Rescue');
});

test('top line: the other things it can say, as drawn', () => {
  const memRed = pc({ mem: pts(200, 92) });
  // The first 30 seconds after opening the panel during a problem.
  let s = top({ pc: memRed, programs: null });
  assert.deepEqual([s.lines[0].title, s.lines[0].icon, s.lines[0].detail], ['Memory is 92% full. Working out what is using it', 'wait', null]);
  s = top({ pc: memRed, programs: judge([row('chrome.exe', { commitMB: 5700 })], memRed, { ready: false }) });
  assert.equal(s.lines[0].title, 'Memory is 92% full. Working out what is using it');
  // No single program, on a 4 GB PC.
  const fourGb = { memTotalBytes: Math.round(3.9 * H.GIB), fittedBytes: 4 * H.GIB, cores: 2, threads: 4 };
  const mem88 = pc({ mem: pts(200, 88), avail: pts(200, 0.4 * H.GIB) });
  s = top({ pc: mem88, facts: fourGb, programs: judge([row('chrome.exe', { commitMB: 1500 })], mem88, { facts: fourGb }) });
  assert.equal(s.lines[0].title, 'Memory is 88% full, and no single program stands out');
  assert.equal(s.lines[0].detail, 'This PC has 4 GB, which is tight for what is open.');
  assert.equal(s.lines[0].tone, 'amber');
  // The disk.
  const disk = R.judgePc({ now: NOW, hold: {}, latest: {}, since: {}, series: { cpu: pts(200, 20), mem: pts(200, 50), avail: [], disk: pts(200, 100, { stepSec: 3 }), irq: [], ownCpu: [] } });
  s = top({ pc: disk, disk: { drive: 'C:', kind: 'hard disk' } });
  assert.equal(s.lines[0].title, 'The disk has been flat out for 3 minutes');
  assert.equal(s.lines[0].detail, 'Drive C: is a hard disk at 100% busy, so everything is likely to be slow.');
  assert.deepEqual(s.buttons, ['ask', 'drives'], 'a busy disk offers Drive Health instead of Task Manager');
  // TM Toolset's own job.
  const job = pc({ cpu: pts(200, 91, { job: true }) }, { tmJob: true });
  s = top({ pc: job, tmJob: true, jobText: 'a Defender scan', jobNoun: 'scan' });
  assert.deepEqual([s.lines[0].title, s.lines[0].detail, s.lines[0].icon], ['TM Toolset is running a Defender scan, so this is expected', 'Processor 91%. It usually settles when the scan ends.', 'info']);
  assert.deepEqual(s.buttons, []);
  s = top({ pc: job, tmJob: true });
  assert.deepEqual([s.lines[0].title, s.lines[0].detail], ['TM Toolset is running a job, so this is expected', 'Processor 91%. It usually settles when the job ends.']);
  // Just restarted.
  s = top({ hold: { settle: { kind: 'restart', agoSec: 125 } } });
  assert.deepEqual([s.lines[0].title, s.lines[0].detail, s.lines[0].icon], ['Windows restarted 2 minutes ago', 'It is still settling. No verdict for 5 minutes after a restart, waking from sleep or unlocking.', 'info']);
  assert.equal(top({ hold: { settle: { kind: 'wake', agoSec: 61 } } }).lines[0].title, 'This PC woke from sleep 1 minute ago');
  assert.equal(top({ hold: { settle: { kind: 'unlock', agoSec: 5 } } }).lines[0].title, 'This PC was unlocked less than a minute ago');
  // Drivers or hardware.
  const irq = pc({ irq: pts(200, 18, { stepSec: 3 }) });
  s = top({ pc: irq });
  assert.deepEqual([s.lines[0].title, s.lines[0].detail], ['Drivers or hardware are using 18% of the processor', 'Not a program. This can point at a driver or a failing part.']);
  // Still measuring.
  s = top({ hold: { measuring: true } });
  assert.deepEqual(s.lines, [{ kind: 'measuring', tone: 'wait', icon: 'wait', title: 'Still measuring', detail: 'A verdict needs 30 seconds of readings after the app starts.' }]);
});

test('top line: the processor, which the sample describes but does not draw', () => {
  const hot = pc({ cpu: pts(200, 86) });
  let s = top({ pc: hot, programs: judge([row('chrome.exe', { cpuPct: 62 })], hot, { cpuPct: 86 }) });
  assert.equal(s.lines[0].title, 'Chrome is using 62% of the processor');
  assert.equal(s.lines[0].detail, 'The processor has averaged 86% for a minute, so the PC is likely to feel slow.');
  assert.deepEqual(s.buttons, ['ask', 'taskmgr']);
  // A known Windows job is the reason: it takes the top line, as "Busy for now".
  s = top({ pc: hot, programs: judge([row('MsMpEng.exe', { where: 'Programs', cpuPct: 70 })], hot, { cpuPct: 86 }) });
  assert.equal(s.lines[0].title, 'Busy for now: Microsoft Defender Antivirus is scanning');
  assert.equal(s.lines.length, 1, 'not said twice');
  // Nothing stands out, on a 2-core PC.
  const two = { memTotalBytes: GB8, cores: 2, threads: 2 };
  s = top({ pc: hot, facts: two, programs: judge([row('chrome.exe', { cpuPct: 62 })], hot, { cpuPct: 86, facts: two }) });
  assert.equal(s.lines[0].title, 'The processor is 86% busy, and no single program stands out');
  assert.equal(s.lines[0].detail, 'This PC has 2 processor cores, which is few for what is open.');
  // Panel shut, or the list cannot be read (TM Rescue): no "working out" that never ends.
  s = top({ pc: hot, panel: { open: true, listing: false } });
  assert.equal(s.lines[0].title, 'The processor has averaged 86% for a minute');
  // TM Toolset itself.
  s = top({ pc: pc({ ownCpu: pts(200, 9) }) });
  assert.equal(s.lines[0].title, 'TM Toolset itself is using 9% of the processor');
  s = top({ pc: pc({}, { latest: { ownMemBytes: 700 * H.MIB } }) });
  assert.equal(s.lines[0].title, 'TM Toolset itself is using 700 MB of memory');
  // Committed memory alone.
  const commit = pc({}, { latest: { commitPct: 93 } });
  s = top({ pc: commit, panel: { open: false } });
  assert.equal(s.lines[0].title, 'Committed memory is at 93% of the limit');
  // The line under it adds to the title; it does not say the figure a second time.
  assert.equal(s.lines[0].detail, 'Windows has little memory left to hand out, so programs may be slow to open or may close.');
  assert.equal(s.headline, 'committed memory 93% of the limit');
});

test('top line: red comes before amber, and at most three problems are listed', () => {
  const both = pc({ cpu: pts(200, 85), disk: pts(200, 99, { stepSec: 3 }), irq: pts(200, 20, { stepSec: 3 }), mem: pts(200, 86), avail: pts(200, 100) });
  const s = top({ pc: both, panel: { open: false } });
  assert.deepEqual(s.lines.map((l) => l.kind), ['disk', 'mem', 'irq']);
  assert.deepEqual(s.lines.map((l) => l.tone), ['red', 'amber', 'amber']);
  assert.deepEqual(s.buttons, ['ask', 'drives']);
});

test('figures in words', () => {
  assert.equal(R.gbText(GB8), '7.9');
  assert.equal(R.gbNum(3.94 * H.GIB), 3.9);
  assert.equal(R.fittedText(8 * H.GIB), '8');
  assert.equal(R.fittedText(7.5 * H.GIB), '7.5');
  assert.equal(R.mbText(540), '540 MB');
  assert.equal(R.mbText(1331), '1.3 GB');
  assert.equal(R.mbText(-5), '0 MB');
  assert.equal(R.minutesText(60), 'a minute');
  assert.equal(R.minutesText(240), '4 minutes');
  assert.equal(R.minutesText(0), 'a minute');
});
