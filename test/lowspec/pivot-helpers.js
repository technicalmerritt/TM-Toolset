'use strict';
// Shared by the pivot tests (where the rest of the app meets Low-spec PC).
// Everything the page is shown here was written by the real engine in
// src/main/lowspec, run against made-up PCs: an HP Pavilion 15 with 4 GB, two
// cores and a hard disk (Low), a PC with 8 GB (Borderline) and a well-specified
// one (Fine). Nothing reads a PC, and no name here belongs to anyone.
const path = require('node:path');
const { ROOT, LS, tmpDir, fakeClock } = require('./helpers');
const lowspec = require(path.join(LS, 'index'));
const R = require(path.join(LS, 'result'));
const { cleanFacts } = require(path.join(LS, 'facts'));
const { bandOf } = require(path.join(LS, 'bands'));

const GIB = 1024 ** 3;
const MIN = 60000;
// 29 Dec 2026, 10:42 on the PC's own clock.
const T0 = new Date(2026, 11, 29, 10, 42).getTime();

// What lowspec.ps1 -Mode facts would answer on each PC.
const PCS = {
  low: { ok: true, build: 26100, caption: 'Microsoft Windows 11 Home', home: true, memory: { usableBytes: 3.9 * GIB, fittedBytes: 4 * GIB, sticks: [4 * GIB], slots: 2 }, cpu: { name: 'Intel(R) Core(TM) i3-8130U CPU @ 2.20GHz', cores: 2, threads: 4, mhz: 2208 }, drive: { letter: 'C:', kind: 'hdd', sizeBytes: 1000204886016, rpm: 5400, volBytes: 930 * GIB, freeBytes: 716 * GIB }, managed: { domain: false, entra: false, mdm: false }, laptop: true, battery: true },
  borderline: { ok: true, build: 26100, caption: 'Microsoft Windows 11 Home', home: true, memory: { usableBytes: 7.8 * GIB, fittedBytes: 8 * GIB, sticks: [8 * GIB], slots: 2 }, cpu: { name: 'AMD Ryzen 5 5500U with Radeon Graphics', cores: 6, threads: 12, mhz: 2100 }, drive: { letter: 'C:', kind: 'ssd', sizeBytes: 250059350016, rpm: null, volBytes: 232 * GIB, freeBytes: 118 * GIB }, managed: { domain: false, entra: false, mdm: false }, laptop: true, battery: true },
  fine: { ok: true, build: 26100, caption: 'Microsoft Windows 11 Home', home: true, memory: { usableBytes: 15.8 * GIB, fittedBytes: 16 * GIB, sticks: [8 * GIB, 8 * GIB], slots: 2 }, cpu: { name: '12th Gen Intel(R) Core(TM) i5-1235U', cores: 10, threads: 12, mhz: 1300 }, drive: { letter: 'C:', kind: 'ssd', sizeBytes: 500107862016, rpm: null, volBytes: 465 * GIB, freeBytes: 293 * GIB }, managed: { domain: false, entra: false, mdm: false }, laptop: false, battery: false },
};

// lowspec:status as main answers it for that PC. opts.rescue: inside TM Rescue.
async function engineStatus(pc, opts) {
  const o = opts || {};
  const clock = fakeClock(T0);
  const dir = tmpDir();
  const handlers = {};
  const ipcMain = { handle(ch, fn) { handlers[ch] = fn; } };
  lowspec.register(ipcMain, {
    app: { getVersion: () => '0.97.0', getAppMetrics: () => [] },
    powerMonitor: { getSystemIdleTime: () => 100000, isOnBatteryPower: () => false },
    isWinPE: !!o.rescue, platform: 'win32', clock,
    runScript: async ({ scriptArgs }) => (scriptArgs[1] === 'facts' ? JSON.parse(JSON.stringify(PCS[pc])) : null),
    getDataDir: () => dir, getMachineId: () => 'pc-one', getWindow: () => null,
    jobsRunning: () => false, jobFacts: async () => (o.job ? { job: o.job, startedAt: T0 - 10 * MIN, part: '', changes: null, updates: null } : null),
    tmLog: () => {},
    monitor: { openReading: () => ({ close() {}, check() {} }) },
    os: { uptime: () => 300, totalmem: () => PCS[pc].memory.usableBytes, freemem: () => GIB, cpus: () => [{ model: 'x', times: { user: 6, nice: 0, sys: 0, idle: 94, irq: 0 } }] },
    systemFolder: () => 'C:\\Windows\\System32', existsSync: () => true,
    spawn: () => ({ once() {}, unref() {} }),
  });
  const res = await handlers['lowspec:status']({}, undefined);
  if (!res || res.ok !== true) throw new Error('status: ' + JSON.stringify(res));
  return res.data;
}

// The two readings, the changes and the job, as the engine keeps them.
const before = (o) => Object.assign({ at: T0, memUsedGB: 3.2, memTotalGB: 3.9, cpuPct: 6, diskPct: 38, procs: 151, startup: 11, startSec: 161, afterRestartMin: 14, mains: true, people: 1, ownMemGB: 0.3, touches: 0 }, o || {});
const after = (o) => Object.assign({ at: T0 + 109 * MIN, memUsedGB: 2.5, memTotalGB: 3.9, cpuPct: 5, diskPct: 14, procs: 121, startup: 8, startSec: 118, afterRestartMin: 13, mains: true, people: 1, ownMemGB: 0.3, touches: 0 }, o || {});
const applied = (o) => Object.assign({ at: T0 + 30 * MIN, record: 'ls-20261229-104500-0a1b', done: 5, refused: 1, already: 0, startup: 2, extras: ['widgets', 'edge-bg', 'effects'], restorePoint: true, restoreAt: T0 + 31 * MIN }, o || {});
const job = (o) => Object.assign({ job: 'tuneup', startedAt: T0 - 10 * MIN, part: '', changes: { debloat: { n: 1, names: ['McAfee LiveSafe'] }, cleanup: { mb: 4403 }, startup: { off: [] } }, updates: { installedSince: 6 } }, o || {});
const partsOf = (pc) => { const f = cleanFacts(PCS[pc]); return { memGB: f.memory.usableGB, driveKind: f.drive.kind, driveGB: Math.round(f.drive.sizeBytes / 1e9) }; };

// lowspec:result as main answers it (index.js result()): the engine's own
// builder, then the one line main adds about leaving the figures out.
// input: { pc, before, after, noAfter, applied, back, job, parts, leaveOut }
function engineResult(input) {
  const i = Object.assign({ pc: 'low' }, input || {});
  const facts = cleanFacts(PCS[i.pc]);
  const own = (k, dflt) => (Object.prototype.hasOwnProperty.call(i, k) ? i[k] : dflt);
  const p = partsOf(i.pc);
  const r = R.buildResult({
    before: own('before', before()), after: own('after', after()), noAfter: !!i.noAfter, applied: own('applied', applied()), back: i.back || null,
    job: own('job', job()), parts: own('parts', { before: p, after: p }), facts, band: bandOf(facts),
  });
  r.leaveOut = !!i.leaveOut;
  r.report.include = !r.leaveOut && (r.report.whatWeDid.length > 0 || r.report.rows.length > 0);
  return r;
}

// What lowspec:status says of a run at that point: only the parts the report asks about.
function runStatus(input) {
  const i = input || {};
  const own = (k, dflt) => (Object.prototype.hasOwnProperty.call(i, k) ? i[k] : dflt);
  const a = own('applied', applied()), f = own('after', after()), b = own('before', before());
  return {
    available: true, band: i.band || 'low',
    before: b ? { which: 'before', figures: b } : null,
    after: f ? { which: 'after', figures: f } : null,
    noAfter: !!i.noAfter,
    applied: a ? { at: a.at, record: a.record, done: a.done, refused: a.refused, already: a.already } : null,
    back: i.back || null,
  };
}

// A scan of the made-up PC (the shape collect.ps1 returns), for the scan cards.
function scan(o) {
  const base = {
    system: {
      caption: 'Microsoft Windows 11 Home', displayVersion: '24H2', buildNumber: 26100, manufacturer: 'HP', model: 'HP Pavilion 15',
      cpu: 'Intel(R) Core(TM) i3-8130U CPU @ 2.20GHz', cpuCores: 2, ramGB: 3.9, osArch: '64-bit', systemType: 'x64-based PC',
      secureBoot: true, tpmPresent: true, tpmVersion: '2.0, 0, 1.38', systemDrive: 'C:', isAdmin: true,
    },
    volumes: [{ drive: 'C:', sizeGB: 930 }], physicalDisks: [{ isSystem: true, sizeGB: 931.5 }],
    security: { defenderRTP: true, defenderSigAgeDays: 0, firewallDisabled: [], avProducts: [{ name: 'Windows Defender', state: 397568 }], uac: 1 },
    net: { smb1: false }, lastHotfix: new Date(T0 - 5 * 86400000).toISOString(), pendingReboot: false,
    defenderExclusions: { paths: [], processes: [], extensions: [], tamperOff: false }, bitlocker: { protection: 'On' }, startup: [], hostsEntries: [],
  };
  const out = JSON.parse(JSON.stringify(base));
  for (const k of Object.keys(o || {})) Object.assign(out[k], o[k]);
  return { data: out, score: 70, summary: 'x', counts: { critical: 0, warning: 2, info: 0, ok: 3 }, findings: [], generatedAt: new Date(T0).toISOString() };
}

module.exports = { ROOT, LS, T0, MIN, GIB, PCS, engineStatus, engineResult, runStatus, before, after, applied, job, scan };
