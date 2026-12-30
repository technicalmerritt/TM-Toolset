'use strict';
// Low-spec PC: the idle reading.
//
// A reading is only fair on a freshly restarted PC with nothing open:
//   1. restarted (not shut down), signed in, TM Toolset opened
//   2. wait until 10 minutes after sign-in                       "settling"
//   3. then quiet for 60 seconds                                 "quiet"
//   4. then 3 minutes with the keyboard and mouse untouched      "reading"
//      (touch them and the three minutes start again)
//   5. each figure is the middle value (median) of those 3 minutes
// One limit: still not reading 30 minutes after sign-in, it stops and shows no
// figure. It never fills the gap with a guess.
//
// Unfair, so no figure: Windows installing updates; an antivirus scan or the
// search indexer busy; TM Toolset scanning or cleaning; a browser window open;
// on battery; a second person signed in; keyboard or mouse touched; not
// restarted.
//
// What happens when a check cannot be made ("unknown"):
//   program list (updates, antivirus, indexer, quiet)  BLOCKS. They are the
//       usual reason a PC is busy after a restart, and the same reader gives
//       the disk figure. No list for 90 seconds ends the reading with an error.
//   keyboard and mouse                                 BLOCKS (start refused).
//   browser window, people signed in                   BLOCKS while Windows
//       cannot be asked at all (the whole check failed); a single part of the
//       answer missing does not block and is shown as "not checked".
//   mains power                                        does not block (a
//       desktop has no battery to ask). Shown as "not checked".
//   how Windows started (restart or shut-down)         does not block: the
//       time since the start still has to be short.
//   sign-in time                                       does not block: the
//       time TM Toolset was opened is used instead, which is later, so the
//       wait is never shorter.
//
// Every duration comes from thresholds.READING and can be replaced (deps.T).
// Nothing is logged and nothing is saved here: the caller gets the figures.
//
//   const r = createReading(deps)
//   await r.start('before' | 'after')  -> view
//   r.stop()                           -> view
//   r.view()                           the same object the 'reading' event carries
//   r.active()                         a reading is under way

const { READING, GIB } = require('./thresholds');
const X = require('./text');

const UPDATES = ['tiworker.exe', 'trustedinstaller.exe', 'mousocoreworker.exe', 'usoclient.exe', 'wuauclt.exe', 'dismhost.exe', 'musnotification.exe', 'sihclient.exe'];
// Defender, and the scanners of the other antivirus programs most often found
// on a customer's PC: McAfee, Avast, AVG, Norton, Kaspersky, ESET, Bitdefender,
// Malwarebytes, Avira, Sophos, Trend Micro. A scan by any of them is a busy PC.
const ANTIVIRUS = ['msmpeng.exe', 'mpcmdrun.exe', 'mpdefendercoreservice.exe', 'mcshield.exe', 'avastsvc.exe', 'avgsvc.exe', 'nortonsecurity.exe', 'nsservice.exe', 'avp.exe', 'ekrn.exe', 'bdservicehost.exe', 'mbamservice.exe', 'avira.spotlight.service.exe', 'savservice.exe', 'coreserviceshell.exe'];
const INDEXER = ['searchindexer.exe', 'searchprotocolhost.exe', 'searchfilterhost.exe'];
const BROWSERS = ['msedge', 'chrome', 'firefox', 'brave', 'opera', 'vivaldi', 'iexplore'];
const LIST_GRACE_MS = 90000;
const TERMINAL = ['done', 'stopped', 'cancelled', 'failed', 'restart-first', 'idle'];

const median = (list) => {
  const a = list.filter((v) => X.isNum(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const mean = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);

// What lowspec.ps1 -Mode fair read, checked. Each part may be null.
function cleanFair(raw) {
  if (!X.isObj(raw) || raw.ok !== true) return null;
  const ms = (v) => (X.isNum(v) && v > 1e12 && v < 5e12 ? v : null);
  const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);
  const out = {
    hasUser: typeof raw.sid === 'string' && /^S-1-(5-21|12-1)(-[0-9]{1,10}){3,6}$/.test(raw.sid),
    sid: null,
    signInAt: ms(raw.signInAt),
    bootAt: ms(raw.bootAt),
    bootType: int(raw.bootType, 2),
    people: int(raw.people, 100),
    browsers: null,
    startupOn: int(raw.startupOn, 500),
    startSec: int(raw.startSec, 3600),
    pendingRestart: typeof raw.pendingRestart === 'boolean' ? raw.pendingRestart : null,
    // Is any of Windows Update's own installers running now? false: none is.
    updating: typeof raw.updating === 'boolean' ? raw.updating : null,
  };
  if (out.hasUser) out.sid = raw.sid;
  if (Array.isArray(raw.browsers)) {
    out.browsers = [];
    for (const b of raw.browsers.slice(0, 16)) {
      if (!X.isObj(b) || !BROWSERS.includes(b.exe)) continue;
      out.browsers.push({ exe: b.exe, procs: int(b.procs, 10000) || 0, windows: int(b.windows, 10000) || 0 });
    }
  }
  return out;
}

// The six tiles, from a reading's figures (a live one, or one saved earlier).
function tilesOf(f) {
  const g = f || {};
  const tiles = [];
  const memPct = X.isNum(g.memUsedGB) && X.isNum(g.memTotalGB) && g.memTotalGB > 0 ? Math.round((g.memUsedGB / g.memTotalGB) * 100) : null;
  tiles.push({ id: 'memory', label: 'Memory in use', value: X.isNum(g.memUsedGB) ? X.trim1(g.memUsedGB) : '', unit: X.isNum(g.memTotalGB) ? 'of ' + X.trim1(g.memTotalGB) + ' GB' : 'GB', sub: memPct === null ? '' : memPct + '% in use' });
  tiles.push({ id: 'cpu', label: 'Processor', value: X.isNum(g.cpuPct) ? String(Math.round(g.cpuPct)) : '', unit: '%', sub: 'busy' });
  tiles.push({ id: 'disk', label: 'Disk busy', value: X.isNum(g.diskPct) ? String(Math.round(g.diskPct)) : '', unit: '%', sub: 'Windows drive' });
  tiles.push({ id: 'procs', label: 'Background processes', value: X.isNum(g.procs) ? String(Math.round(g.procs)) : '', unit: '', sub: 'running' });
  tiles.push({ id: 'startup', label: 'Start-up programs', value: X.isNum(g.startup) ? String(g.startup) : '', unit: '', sub: 'switched on' });
  tiles.push({ id: 'start', label: 'Time to start', value: X.isNum(g.startSec) ? X.durShort(g.startSec) : '', unit: '', sub: X.isNum(g.startSec) ? 'Windows\u2019 record' : 'Windows did not record it' });
  for (const t of tiles) if (!t.value) { t.value = 'Not read'; t.unit = ''; if (t.id !== 'start') t.sub = ''; }
  return tiles;
}

// "When it came in · read at 10:42, 14 minutes after a restart"
function readLine(which, f, inJob) {
  const g = f || {};
  const lead = which === 'after' ? 'Now' : inJob ? 'When it came in' : 'Before';
  return lead + ' \u00b7 read at ' + X.clock(g.at) + (X.isNum(g.afterRestartMin) ? ', ' + g.afterRestartMin + ' ' + X.plural(g.afterRestartMin, 'minute') + ' after a restart' : '');
}

// The line for "who is signed in" in an after reading's fairness list, where
// one person is. "Same person" is said only when the check made after the
// restart came back and said so (same === true); with no answer from it the
// line says what was read (one person) and that who was not checked. Where no
// changes were made there is nobody to compare with: "One person signed in".
const SAME_PERSON = 'Same person signed in';
const PERSON_UNCHECKED = 'One person signed in. Whether it is the same person as when the changes were made was not checked';

// "Each figure is the middle value ..." under a finished reading.
// which: 'before' | 'after' (only an after reading has a "same person" to speak of).
function footnote(f, which) {
  const g = f || {};
  const bits = [];
  if (g.mains === true) bits.push('On mains power');
  if (g.people === 1) bits.push('one person signed in');
  let s = 'Each figure is the middle value from three minutes with nothing open and the keyboard and mouse untouched.';
  if (bits.length) s += ' ' + X.cap(bits.join(', ')) + '.';
  if (which === 'after' && g.people === 1 && g.who === 'unchecked') s += ' Whether it is the same person as when the changes were made was not checked.';
  s += X.isNum(g.ownMemGB) && g.ownMemGB > 0
    ? ' TM Toolset itself is included (about ' + X.trim1(g.ownMemGB) + ' GB of memory), the same in both readings.'
    : ' TM Toolset itself is included, the same in both readings.';
  return s;
}

const CAUSES = {
  job: {
    chip: 'TM Toolset is scanning or cleaning',
    text: 'TM Toolset is scanning or cleaning. While it does, the processor and the disk are busy with that job, so the figures would say more about the job than about this PC.',
    fix: { title: 'Let the job finish', text: 'Wait for the scan or clean-up to end. The reading then starts by itself.', button: '', open: '' },
  },
  battery: {
    chip: 'On battery',
    text: 'This PC is running on its battery. On battery Windows slows the processor down to save power, so the figures would not match a reading taken on mains power.',
    fix: { title: 'Plug in the charger', text: 'Connect mains power. The reading then starts by itself.', button: '', open: '' },
  },
  people: {
    chip: 'A second person is signed in',
    text: 'A second person is signed in to this PC. Their programs are running too, so the figures would not be for one person\u2019s PC with nothing open.',
    fix: { title: 'Sign the other person out', text: 'Sign the other account out, then leave the PC alone. The reading then starts by itself.', button: '', open: '' },
  },
  browser: {
    chip: 'A browser window is open',
    text: 'A browser window is open. A browser uses a lot of memory and keeps the processor busy, so this would not be a reading with nothing open.',
    fix: { title: 'Close the browser', text: 'Close every browser window. The reading then starts by itself.', button: '', open: '' },
  },
  updates: {
    chip: 'Windows is installing updates',
    text: 'Windows is installing updates. While it does, the processor and the disk are busy with the update, so the figures would say more about the update than about this PC.',
    fix: { title: 'Finish the updates first', text: 'Let Windows Update finish and restart. The 10-minute wait and the reading then start again.', button: 'Open Windows Update', open: 'windows-update' },
  },
  antivirus: {
    chip: 'An antivirus scan is running',
    text: 'An antivirus scan is running. While it does, the processor and the disk are busy with the scan, so the figures would say more about the scan than about this PC.',
    fix: { title: 'Let the scan finish', text: 'Wait for the scan to end. The reading then starts by itself.', button: 'Open Windows Security', open: 'windows-security' },
  },
  indexer: {
    chip: 'The search indexer is busy',
    text: 'Windows is building its search index. While it does, the disk is busy with the index, so the figures would say more about the indexer than about this PC.',
    fix: { title: 'Let it finish', text: 'Nothing to press. The reading starts by itself once the indexer has finished.', button: '', open: '' },
  },
  busy: {
    chip: 'Not quiet yet',
    text: 'This PC is still busy. The reading waits until the processor and the disk have been quiet for 60 seconds.',
    fix: null,
  },
  list: {
    chip: 'Waiting for the program list',
    text: 'TM Toolset is waiting for its list of running programs, which it needs to tell whether Windows is busy.',
    fix: null,
  },
  check: {
    chip: 'Waiting to ask Windows',
    text: 'TM Toolset could not ask Windows who is signed in and whether a browser is open. It will ask again in a moment.',
    fix: null,
  },
};
const NAMED = ['job', 'battery', 'people', 'browser', 'updates', 'antivirus', 'indexer', 'check'];

function createReading(deps) {
  const d = deps || {};
  const T = Object.assign({}, READING, d.T || {});
  const clock = d.clock || { now: () => Date.now(), setInterval: (f, ms) => setInterval(f, ms), clearInterval: (id) => clearInterval(id) };
  const now = () => clock.now();
  // Who is signed in for an after reading, against the person the changes were
  // made for (deps.samePerson: true / false as the check made after the restart
  // said, null when it gave no answer, undefined when no changes were made for
  // anybody, so there is nobody to compare with):
  //   'same'       the check said yes: the only case "Same person" is said in
  //   'unchecked'  changes were made and the check did not say yes
  //   ''           nothing to compare with (also every before reading)
  const who = () => {
    if (S.which !== 'after') return '';
    let v = null;
    try { v = typeof d.samePerson === 'function' ? d.samePerson() : undefined; } catch { v = null; }
    return v === true ? 'same' : v === undefined ? '' : 'unchecked';
  };
  const emit = (v) => { if (typeof d.emit === 'function') { try { d.emit(v); } catch { /* the page's copy only */ } } };

  let S = fresh('before');
  let timer = null;
  let monitor = null;

  function fresh(which) {
    return {
      which, stage: 'idle', startedAt: 0, error: '',
      signInAt: null, signInKnown: false, bootAt: null, bootType: null,
      fair: null, fairAt: 0, fairPending: false, fairFails: 0, finalAsked: false,
      quietSince: 0, winStart: 0, touches: 0, lastTick: 0,
      cpu: [], mem: [], disk: [], list: [], lastListAt: 0, lastListExes: '',
      win: { cpu: [], mem: [], disk: [], procs: [] },
      memTotal: null, cause: null, figures: null, restartWhy: null, live: {},
    };
  }

  const keep = (series, t, span) => { while (series.length && t - series[0].t > span) series.shift(); };
  const recent = (series, t, span) => series.filter((p) => t - p.t <= span).map((p) => p.v);

  function onMonitor(s) {
    if (TERMINAL.includes(S.stage) || !s) return;
    const t = now();
    // Our own check of Windows uses the processor and the disk for a moment:
    // the sample is not counted, but the reader is known to be alive.
    if (psBusy()) { if (Array.isArray(s.rows)) S.lastListAt = t; return; }
    const letter = String((typeof d.driveLetter === 'function' && d.driveLetter()) || 'C:').toUpperCase();
    let disk = null;
    const disks = Array.isArray(s.disks) ? s.disks : [];
    for (const one of disks) if (Array.isArray(one.letters) && one.letters.includes(letter)) disk = one.pct;
    if (disk === null && disks.length === 1) disk = disks[0].pct;
    if (X.isNum(disk)) {
      S.disk.push({ t, v: disk });
      keep(S.disk, t, T.quietMs * 2);
      if (S.stage === 'reading') S.win.disk.push(disk);
      S.live.diskPct = disk;
    }
    if (Array.isArray(s.rows)) {
      const sum = (names) => s.rows.filter((r) => names.includes(String(r.exe).toLowerCase())).reduce((a, r) => a + (X.isNum(r.cpuPct) ? r.cpuPct : 0), 0);
      S.list.push({ t, updates: sum(UPDATES), antivirus: sum(ANTIVIRUS), indexer: sum(INDEXER) });
      keep(S.list, t, T.quietMs * 2);
      S.lastListAt = t;
      const exes = s.rows.map((r) => String(r.exe).toLowerCase().replace(/\.exe$/, '')).filter((e) => BROWSERS.includes(e)).sort().join(',');
      // A browser has started or gone since Windows was last asked: ask again.
      if (exes !== S.lastListExes) { if (S.lastListAt !== t || S.list.length > 1) S.askSoon = true; S.lastListExes = exes; }
      if (X.isNum(s.procCount)) {
        S.live.procs = s.procCount;
        if (S.stage === 'reading') S.win.procs.push(s.procCount);
      }
    }
  }

  const psBusy = () => { try { return typeof d.psBusy === 'function' ? !!d.psBusy() : false; } catch { return false; } };

  function askFair() {
    if (S.fairPending || typeof d.fair !== 'function') return;
    S.fairPending = true;
    const mine = S;
    Promise.resolve().then(() => d.fair()).then((raw) => cleanFair(raw), () => null).then((f) => {
      if (mine !== S) return;
      S.fairPending = false;
      S.fairAt = now();
      if (f) { S.fair = f; S.fairFails = 0; } else { S.fairFails++; }
    });
  }

  function causes(t) {
    const out = [];
    let job = false;
    try { job = typeof d.jobsRunning === 'function' ? !!d.jobsRunning() : false; } catch { job = false; }
    if (job) out.push('job');
    let batt = null;
    try { batt = typeof d.onBattery === 'function' ? d.onBattery() : null; } catch { batt = null; }
    S.live.mains = batt === false ? true : batt === true ? false : null;
    if (batt === true) out.push('battery');
    const f = S.fair;
    // Windows could not be asked at all: wait, and ask again.
    if (!f || S.fairFails > 0) out.push('check');
    if (f && f.people !== null && f.people > 1) out.push('people');
    if (f && f.browsers && f.browsers.some((b) => b.windows > 0)) out.push('browser');
    if (t - S.lastListAt > T.listFreshMs) out.push('list');
    else {
      const span = S.list.filter((p) => t - p.t <= T.quietMs);
      const avg = (k) => mean(span.map((p) => p[k])) || 0;
      if (avg('updates') >= T.busyUpdatesPct) out.push('updates');
      if (avg('antivirus') >= T.busyAntivirusPct) out.push('antivirus');
      if (avg('indexer') >= T.busyIndexerPct) out.push('indexer');
    }
    const cpu = mean(recent(S.cpu, t, 10000));
    const disk = mean(recent(S.disk, t, 10000));
    S.live.busyCpu = cpu !== null && cpu > T.quietCpuPct ? cpu : null;
    S.live.busyDisk = disk !== null && disk > T.quietDiskPct ? disk : null;
    if (S.live.busyCpu !== null || S.live.busyDisk !== null) out.push('busy');
    return out;
  }

  // While a reading waits and measures nobody touches the PC, so Windows would
  // put it to sleep part way through. It is asked to stay awake until the end.
  let awake = null;
  function stayAwake() {
    if (awake || typeof d.keepAwake !== 'function') return;
    try { const off = d.keepAwake(); awake = typeof off === 'function' ? off : null; } catch { awake = null; }
  }
  function letSleep() {
    const off = awake;
    awake = null;
    if (off) { try { off(); } catch { /* Windows forgets it when TM Toolset closes */ } }
  }

  function end(stage, error) {
    S.stage = stage;
    if (error) S.error = error;
    letSleep();
    if (timer !== null) { clock.clearInterval(timer); timer = null; }
    if (monitor) { try { monitor.close(); } catch { /* already closed */ } monitor = null; }
  }

  function resetWindow(t) {
    S.winStart = t;
    S.win = { cpu: [], mem: [], disk: [], procs: [] };
    S.finalAsked = false;
  }

  function finish(t) {
    const f = S.fair || {};
    const memUsed = median(S.win.mem);
    const disk = median(S.win.disk);
    const procs = median(S.win.procs);
    let own = null;
    try { own = typeof d.ownMemBytes === 'function' ? d.ownMemBytes() : null; } catch { own = null; }
    S.figures = {
      at: t,
      memUsedGB: memUsed === null ? null : X.round1(memUsed / GIB),
      memTotalGB: X.isNum(S.memTotal) ? X.round1(S.memTotal / GIB) : null,
      cpuPct: Math.round(median(S.win.cpu)),
      diskPct: disk === null ? null : Math.round(disk),
      procs: procs === null ? null : Math.round(procs),
      startup: f.startupOn === undefined ? null : f.startupOn,
      startSec: f.startSec === undefined ? null : f.startSec,
      afterRestartMin: X.isNum(S.bootAt) ? Math.max(0, Math.round((S.winStart - S.bootAt) / 60000)) : null,
      mains: S.live.mains === undefined ? null : S.live.mains,
      people: f.people === undefined ? null : f.people,
      // An after reading: 'same' only when the check after the restart said so (see who()).
      who: who(),
      ownMemGB: X.isNum(own) && own > 0 ? X.round1(own / GIB) : null,
      touches: S.touches,
    };
    end('done');
    const bg = (exe) => !!(f.browsers && f.browsers.some((b) => b.exe === exe && b.procs > 0 && b.windows === 0));
    if (typeof d.onDone === 'function') { try { d.onDone(S.which, Object.assign({}, S.figures), { seen: { edge: bg('msedge'), chrome: bg('chrome') } }); } catch { /* the caller's own trouble */ } }
  }

  function step() {
    if (TERMINAL.includes(S.stage) || S.stage === 'checking') return;
    const t = now();
    // The PC slept, or the app stalled: what was gathered no longer counts.
    if (S.lastTick && t - S.lastTick > T.gapMs) {
      S.cpu = []; S.disk = []; S.list = []; S.quietSince = 0;
      if (S.stage === 'reading') S.stage = 'quiet';
    }
    S.lastTick = t;
    if (monitor) { try { monitor.check(); } catch { /* the reader looks after itself */ } }
    let h = null;
    try { h = typeof d.sampleHost === 'function' ? d.sampleHost() : null; } catch { h = null; }
    if (h && X.isNum(h.memTotalBytes)) S.memTotal = h.memTotalBytes;
    if (h && !psBusy()) {
      if (X.isNum(h.cpuPct)) { S.cpu.push({ t, v: h.cpuPct }); keep(S.cpu, t, T.quietMs * 2); S.live.cpuPct = h.cpuPct; }
      if (X.isNum(h.memUsedBytes)) {
        S.live.memUsed = h.memUsedBytes;
        if (S.stage === 'reading') S.win.mem.push(h.memUsedBytes);
      }
      if (S.stage === 'reading' && X.isNum(h.cpuPct)) S.win.cpu.push(h.cpuPct);
    }
    const limitAt = S.signInAt + T.limitMs;
    const cs = causes(t);
    const named = cs.filter((c) => NAMED.includes(c));

    // The program list never came: there is no way to tell whether Windows is busy.
    if (cs.includes('list') && t - Math.max(S.lastListAt, S.startedAt) > LIST_GRACE_MS) {
      end('failed', 'TM Toolset could not read this PC\u2019s disk and running programs, so there is no idle reading. Close TM Toolset, open it again from the stick, then try once more.');
      return;
    }
    // A cause that only Windows can clear up: ask it again every so often.
    const needsAsk = cs.includes('check') || cs.includes('people') || cs.includes('browser');
    if (needsAsk && t - S.fairAt >= T.fairEveryMs) askFair();
    if (S.askSoon && !S.fairPending) { S.askSoon = false; askFair(); }

    if (S.stage === 'settling') {
      S.cause = null;
      if (t >= limitAt) { S.cause = cs[0] || 'busy'; end('stopped'); return; }
      if (t >= S.signInAt + T.settleMs) { S.stage = 'quiet'; S.quietSince = 0; }
      else return;
    }
    if (S.stage === 'quiet') {
      if (t >= limitAt) { S.cause = cs[0] || 'busy'; end('stopped'); return; }
      if (cs.length) { S.quietSince = 0; S.cause = named[0] || cs[0]; return; }
      S.cause = null;
      if (!S.quietSince) S.quietSince = t;
      // Windows must have been asked during this quiet spell (or just before it).
      if (S.fairAt < S.quietSince - T.fairEveryMs) { askFair(); return; }
      if (t - S.quietSince >= T.quietMs && !S.fairPending) {
        // The keyboard and mouse must be still from here on.
        S.stage = 'reading';
        resetWindow(t);
      }
      return;
    }
    if (S.stage === 'reading') {
      if (named.length || cs.includes('list')) {
        S.cause = named[0] || 'list';
        S.stage = 'quiet';
        S.quietSince = 0;
        return;
      }
      let idle = null;
      try { idle = typeof d.idleSeconds === 'function' ? d.idleSeconds() : null; } catch { idle = null; }
      if (!X.isNum(idle)) {
        end('failed', 'TM Toolset could not tell whether the keyboard and mouse are in use, so there is no idle reading. Close TM Toolset, open it again from the stick, then try once more.');
        return;
      }
      // Touched since the three minutes began: they start again.
      if (idle * 1000 + T.inputSlackMs < t - S.winStart) {
        S.touches++;
        if (t >= limitAt) { S.cause = 'touched'; end('stopped'); return; }
        resetWindow(t);
        return;
      }
      if (t - S.winStart >= T.windowMs) {
        const enough = S.win.cpu.length >= T.minCpuSamples && (S.win.disk.length === 0 || S.win.disk.length >= T.minDiskSamples);
        if (!enough) { S.cause = 'list'; S.stage = 'quiet'; S.quietSince = 0; return; }
        if (!S.finalAsked) { S.finalAsked = true; S.fairAt = 0; askFair(); return; }
        if (S.fairPending) return;
        // Windows was asked once more at the end, and nothing unfair turned up.
        finish(t);
      }
    }
  }

  function tick() {
    try { step(); } catch { end('failed', 'The idle reading stopped unexpectedly. Close TM Toolset, open it again from the stick, then try once more.'); }
    emit(view());
  }

  // ---- what the screen draws ---------------------------------------------------------

  function checks(t) {
    const f = S.fair || {};
    const out = [];
    const add = (id, state, text) => out.push({ id, state, text });
    const cs = S.stage === 'checking' || S.stage === 'idle' ? [] : (S.liveCauses || []);
    if (S.restartWhy) {
      const up = X.isNum(S.bootAt) ? X.agoText(t - S.bootAt) : '';
      if (S.restartWhy === 'shutdown') add('restart', 'bad', 'Shut down and switched on, not restarted');
      else add('restart', 'bad', up ? 'Not restarted: on for ' + up : 'Not restarted');
    } else if (S.bootType === 0) add('restart', 'ok', 'Restarted, not shut down');
    else add('restart', 'unknown', 'Restarted (Windows did not say how it started)');
    if (!S.restartWhy) {
      const settled = t >= S.signInAt + T.settleMs;
      if (S.stage === 'settling' || S.stage === 'quiet') add('settle', settled ? 'ok' : 'wait', Math.round(T.settleMs / 60000) + ' minutes since sign-in');
      else add('settle', 'ok', (S.signInKnown ? 'Signed in ' : 'TM Toolset opened ') + X.agoText(t - S.signInAt) + ' ago');
      if (S.stage === 'reading' || S.stage === 'done') add('quiet', 'ok', 'Quiet for 60 seconds before starting');
      else {
        let now_ = '';
        if (X.isNum(S.live.busyDisk)) now_ = ' (disk ' + Math.round(S.live.busyDisk) + '% busy now)';
        else if (X.isNum(S.live.busyCpu)) now_ = ' (processor ' + Math.round(S.live.busyCpu) + '% busy now)';
        // Once it has stopped trying it is not "waiting for" anything: the answer is no.
        add('quiet', S.stage === 'stopped' ? 'bad' : 'wait', 'Quiet for 60 seconds' + (S.stage === 'stopped' ? '' : now_));
      }
    }
    if (S.live.mains === true) add('power', 'ok', 'On mains power');
    else if (S.live.mains === false) add('power', 'bad', CAUSES.battery.chip);
    else add('power', 'unknown', 'Mains power not checked');
    if (f.people === 1 && who() === 'same') add('people', 'ok', SAME_PERSON);
    else if (f.people === 1 && who() === 'unchecked') add('people', 'unknown', PERSON_UNCHECKED);
    else if (f.people === 1) add('people', 'ok', 'One person signed in');
    else if (X.isNum(f.people) && f.people > 1) add('people', 'bad', CAUSES.people.chip);
    else add('people', 'unknown', 'Who is signed in was not checked');
    if (S.restartWhy) {
      // No program list before the restart: say only what Windows itself reports.
      if (f.pendingRestart === true) add('updates', 'bad', 'Windows needs a restart to finish an update');
      // None of Windows Update's installers is even running: it can be said outright.
      // One being there proves nothing (they sit idle too), so then only the restart is spoken of.
      else if (f.pendingRestart === false && f.updating === false) add('updates', 'ok', 'Windows is not installing updates');
      else if (f.pendingRestart === false) add('updates', 'ok', 'No update restart waiting');
    } else {
      add('updates', cs.includes('updates') ? 'bad' : cs.includes('list') ? 'unknown' : 'ok', cs.includes('updates') ? CAUSES.updates.chip : cs.includes('list') ? 'Windows updates not checked yet' : 'Windows is not installing updates');
    }
    if (!S.restartWhy) {
      const av = cs.includes('antivirus') ? CAUSES.antivirus.chip : cs.includes('indexer') ? CAUSES.indexer.chip : 'No antivirus scan running';
      add('antivirus', cs.includes('antivirus') || cs.includes('indexer') ? 'bad' : cs.includes('list') ? 'unknown' : 'ok', av);
      if (f.browsers) add('browser', cs.includes('browser') ? 'bad' : 'ok', cs.includes('browser') ? CAUSES.browser.chip : 'No browser window open');
      else add('browser', 'unknown', 'Browser windows not checked');
      add('job', cs.includes('job') ? 'bad' : 'ok', cs.includes('job') ? CAUSES.job.chip : 'TM Toolset is not scanning or cleaning');
    }
    return out;
  }

  function view() {
    const t = now();
    const mins = (ms) => Math.max(0, Math.floor(ms / 60000));
    const head = 'Idle reading: ' + S.which;
    const v = {
      which: S.which, stage: S.stage, head, badge: '', since: '', line: '', sub: '',
      progress: null, leftMin: null, tiles: [], checks: [], cause: null, restart: null, figures: null,
      footnote: '', error: S.error || '', canStop: !TERMINAL.includes(S.stage),
    };
    if (S.stage === 'idle') return v;
    if (S.stage === 'checking') { v.badge = 'Checking'; v.line = 'Checking this PC is ready for an idle reading.'; return v; }
    if (S.stage === 'failed') { v.badge = 'No figure'; v.line = S.error; return v; }
    if (S.stage === 'cancelled') { v.badge = 'Stopped'; v.line = 'The reading was stopped. No figure was taken.'; return v; }
    try { S.liveCauses = causesForView(t); } catch { S.liveCauses = []; }
    v.checks = checks(t);
    if (X.isNum(S.bootAt)) v.since = 'Restarted ' + X.agoText(t - S.bootAt) + ' ago';
    if (S.stage === 'restart-first') {
      const up = X.isNum(S.bootAt) ? X.agoText(t - S.bootAt) : '';
      const lead = S.restartWhy === 'shutdown'
        ? 'This PC was shut down and switched back on, not restarted, so Windows did not start completely fresh.'
        : up ? 'This PC has been on for ' + up + '.' : 'This PC has not been restarted recently.';
      let inJob = false;
      try { inJob = typeof d.inJob === 'function' ? !!d.inJob() : false; } catch { inJob = false; }
      v.badge = 'Restart first';
      v.since = '';
      v.restart = {
        title: 'Restart first',
        text: lead + ' An idle reading is only fair on a freshly restarted PC, so restart it, sign in as the same person and open TM Toolset from the stick again. ' + (inJob ? 'It finds this job and carries on here.' : 'The Low-spec PC tab carries on from here.'),
        sub: 'About 15 minutes in all: the restart, ' + Math.round(T.settleMs / 60000) + ' minutes for the PC to settle, ' + Math.round(T.windowMs / 60000) + ' minutes to read. Use Restart, not Shut down: after a shut-down Windows does not start completely fresh.',
      };
      return v;
    }
    const liveFigures = {
      memUsedGB: X.isNum(S.live.memUsed) ? X.round1(S.live.memUsed / GIB) : null,
      memTotalGB: X.isNum(S.memTotal) ? X.round1(S.memTotal / GIB) : null,
      cpuPct: S.stage === 'reading' ? median(S.win.cpu) : S.live.cpuPct,
      diskPct: S.stage === 'reading' ? median(S.win.disk) : S.live.diskPct,
      procs: S.live.procs, startup: S.fair ? S.fair.startupOn : null, startSec: S.fair ? S.fair.startSec : null,
    };
    if (S.stage === 'reading' && S.win.mem.length) liveFigures.memUsedGB = X.round1(median(S.win.mem) / GIB);
    v.leftMin = mins(S.signInAt + T.limitMs - t);
    // How long it keeps trying, for the words on the page.
    v.limitMin = Math.round(T.limitMs / 60000);
    const settleMin = Math.round(T.settleMs / 60000);
    const winMin = Math.round(T.windowMs / 60000);
    if (S.stage === 'settling') {
      v.badge = 'Settling';
      v.line = 'Waiting for the PC to settle: ' + Math.min(settleMin, mins(t - S.signInAt)) + ' of ' + settleMin + ' minutes since sign-in.';
      v.sub = 'The reading starts by itself once ' + settleMin + ' minutes have passed and the PC has been quiet for 60 seconds. There is nothing to press. Leave it alone.';
      v.progress = { minute: Math.min(settleMin, mins(t - S.signInAt)), of: settleMin, pct: Math.max(0, Math.min(100, Math.round(((t - S.signInAt) / T.settleMs) * 100))) };
    } else if (S.stage === 'quiet') {
      const c = S.cause && CAUSES[S.cause] ? S.cause : null;
      if (c && NAMED.includes(c) && c !== 'check') {
        v.badge = 'Waiting';
        v.line = 'No ' + S.which + ' reading yet: it would not be a fair one.';
        v.sub = 'TM Toolset tries again by itself once the PC has been quiet for 60 seconds. It stops trying ' + Math.round(T.limitMs / 60000) + ' minutes after sign-in.';
        v.cause = { id: c, text: CAUSES[c].text, fix: CAUSES[c].fix, trying: 'Trying again: up to ' + v.leftMin + ' ' + X.plural(v.leftMin, 'minute') + ' left' };
      } else {
        v.badge = 'Waiting';
        v.line = 'Waiting for the PC to be quiet for 60 seconds.';
        v.sub = 'The reading starts by itself. There is nothing to press. Leave it alone.';
        if (c) v.cause = { id: c, text: CAUSES[c].text, fix: null, trying: 'Trying again: up to ' + v.leftMin + ' ' + X.plural(v.leftMin, 'minute') + ' left' };
      }
    } else if (S.stage === 'reading') {
      const minute = Math.min(winMin, mins(t - S.winStart) + 1);
      v.badge = 'Reading';
      v.line = 'Reading the PC at idle: ' + minute + ' of ' + winMin + ' minutes. Leave the keyboard and mouse alone.';
      v.sub = 'If you touch them, the three minutes start again. The figures below are the readings so far.';
      if (S.touches) v.sub = 'The keyboard or mouse was touched, so the three minutes started again. The figures below are the readings so far.';
      v.progress = { minute, of: winMin, pct: Math.max(0, Math.min(100, Math.round(((t - S.winStart) / T.windowMs) * 100))) };
    } else if (S.stage === 'done') {
      v.badge = 'Fair reading';
      v.figures = Object.assign({}, S.figures);
      let inJobDone = false;
      try { inJobDone = typeof d.inJob === 'function' ? !!d.inJob() : false; } catch { inJobDone = false; }
      v.line = readLine(S.which, S.figures, inJobDone);
      v.footnote = footnote(S.figures, S.which);
      v.tiles = tilesOf(S.figures);
      v.leftMin = null;
      return v;
    } else if (S.stage === 'stopped') {
      const c = S.cause && CAUSES[S.cause] ? S.cause : null;
      v.badge = 'No figure';
      v.leftMin = 0;
      v.line = 'No ' + S.which + ' reading: it would not be a fair one.';
      v.sub = S.cause === 'touched'
        ? 'The keyboard or mouse kept being used, and ' + Math.round(T.limitMs / 60000) + ' minutes have passed since sign-in. To try again, restart the PC and leave it alone.'
        : 'This PC was still busy ' + Math.round(T.limitMs / 60000) + ' minutes after sign-in, so TM Toolset stopped trying. To try again, restart the PC. No figure is shown, and none is guessed.';
      if (c) v.cause = { id: c, text: CAUSES[c].text, fix: CAUSES[c].fix, trying: '' };
      return v;
    }
    v.tiles = tilesOf(liveFigures);
    return v;
  }

  // The causes as they stand now, without changing anything (for the chips).
  function causesForView(t) {
    if (TERMINAL.includes(S.stage) && S.stage !== 'restart-first') return S.liveCauses || [];
    if (S.stage === 'restart-first') {
      const out = [];
      if (S.live.mains === false) out.push('battery');
      return out;
    }
    return causes(t);
  }

  async function start(which) {
    if (!TERMINAL.includes(S.stage)) return view();
    S = fresh(which === 'after' ? 'after' : 'before');
    const t0 = now();
    S.startedAt = t0;
    S.stage = 'checking';
    let idle = null;
    try { idle = typeof d.idleSeconds === 'function' ? d.idleSeconds() : null; } catch { idle = null; }
    if (!X.isNum(idle)) {
      end('failed', 'TM Toolset cannot tell whether the keyboard and mouse are in use on this PC, so it cannot take an idle reading.');
      return view();
    }
    emit(view());
    const mine = S;
    let f = null;
    try { f = cleanFair(await d.fair()); } catch { f = null; }
    if (mine !== S || S.stage !== 'checking') return view();
    const t = now();
    S.fair = f;
    S.fairAt = t;
    if (!f) S.fairFails = 1;
    let up = null;
    try { up = typeof d.uptimeMs === 'function' ? d.uptimeMs() : null; } catch { up = null; }
    S.bootAt = f && f.bootAt !== null ? f.bootAt : X.isNum(up) ? t - up : null;
    S.bootType = f ? f.bootType : null;
    const opened = X.isNum(d.appStartAt) ? d.appStartAt : t0;
    S.signInKnown = !!(f && f.signInAt !== null && f.signInAt <= t);
    // Not known: the time TM Toolset was opened, which is later, so the wait is never shorter.
    S.signInAt = S.signInKnown ? f.signInAt : Math.min(opened, t);
    try { S.live.mains = typeof d.onBattery === 'function' ? (d.onBattery() === false ? true : d.onBattery() === true ? false : null) : null; } catch { S.live.mains = null; }
    // Freshly restarted? A shut-down, a long time on, or a long wait at the sign-in screen is not.
    if (S.bootType === 1 || S.bootType === 2) S.restartWhy = 'shutdown';
    else if (t - S.signInAt > T.limitMs) S.restartWhy = 'long';
    else if (X.isNum(S.bootAt) && S.signInAt - S.bootAt > T.startGapMs) S.restartWhy = 'long';
    else if (!X.isNum(S.bootAt)) S.restartWhy = 'long';
    if (S.restartWhy) { S.stage = 'restart-first'; emit(view()); return view(); }
    try { monitor = typeof d.openMonitor === 'function' ? d.openMonitor({ onSample: onMonitor }) : null; } catch { monitor = null; }
    if (!monitor) {
      end('failed', 'TM Toolset could not start reading this PC\u2019s disk and running programs, so there is no idle reading. Close TM Toolset, open it again from the stick, then try once more.');
      emit(view());
      return view();
    }
    S.stage = t >= S.signInAt + T.settleMs ? 'quiet' : 'settling';
    stayAwake();
    S.lastTick = t;
    timer = clock.setInterval(tick, T.tickMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    emit(view());
    return view();
  }

  function stop() {
    if (!TERMINAL.includes(S.stage)) { end('cancelled'); emit(view()); }
    return view();
  }

  return {
    start, stop, view,
    active: () => !TERMINAL.includes(S.stage),
    // On quit: the reader session is closed and the timer stopped.
    shutdown() { if (!TERMINAL.includes(S.stage)) end('cancelled'); },
  };
}

module.exports = { createReading, cleanFair, tilesOf, footnote, readLine, median, CAUSES, ANTIVIRUS, SAME_PERSON, PERSON_UNCHECKED };
