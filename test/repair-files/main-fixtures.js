'use strict';

// Repair Windows files (Stage 3): shared fakes for the main-process tests
// (rules-main, ipc). TEST CODE, never shipped. Not a test file itself, so
// index.js does not load it.
//
// Everything here is made up: no customer, no real disk, no real serial. The
// "Samsung SSD 870 EVO" is the sample's drive model, and examplefilter.sys is
// the sample's made-up driver. This repository is public.
//
// NOTHING HERE HAS RUN ON WINDOWS: the engine is a fake that answers the way
// plan 1.9 says bootrepair.ps1 -Mode repairfiles answers.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const BR = path.join(ROOT, 'src', 'main', 'bootrepair');
const rules = require(path.join(BR, 'rules.js'));

const NOW = Date.parse('2026-12-17T14:05:00Z');
const G = (x) => '{' + x + '}';
const clone = (o) => JSON.parse(JSON.stringify(o));

const disk2 = { number: 2, model: 'Samsung SSD 870 EVO', sizeGB: 500, bus: 'USB', style: 'GPT' };
const ENV = { winpe: false, firmware: 'uefi', storageApi: 'cim', bcdboot: { present: true, version: '10.0.26100.8037', supportsBootex: true, supportsOffline: true }, manageBde: true };

// The customer's Windows 11 on E:, disk 2 in a USB caddy (the sample's disk).
function win11(over) {
  return Object.assign({
    id: '2-3', offered: true, why: '', warnings: [], disk: disk2,
    windows: { letter: 'E', name: 'Windows 11', build: 26100, arch: 'x64', lastUsed: '2026-12-14', bitlocker: 'none', sizeGB: 465, usedGB: 212 },
    boot: { kind: 'esp', status: 'ok', sizeMB: 100, freeMB: 70, files: { bcd: true, bootmgfw: true, fallback: true }, signer: 'unknown' },
    source: { efiEx: true, enGB: true }, cert: { auto: '2011', warnings: [], can2023: true, existing: 'unknown' }, firmware: 'UEFI',
    ident: {
      style: 'GPT', diskGuid: G('BBBBBBBB-0000-0000-0000-000000000002'), diskSize: '500107862016', diskNumber: 2,
      partGuid: G('B0000000-0000-0000-0000-000000000001'), partOffset: '1048576', partSize: '104857600', partNumber: 1,
      volGuid: '\\\\?\\Volume{b0000000-0000-0000-0000-000000000001}\\', winLetter: 'E',
      winPartGuid: G('B0000000-0000-0000-0000-000000000003'), winOffset: '122683392', sameAsWin: false,
    },
  }, over || {});
}

function benchPlan(entry, mode) {
  const r = rules.buildPlan(entry || win11(), { cert: 'auto', mode: mode || 'bench', env: ENV, last: null });
  if (!r.ok) throw new Error('plan ' + r.code);
  return r.plan;
}

// A finished check (the Stage 1 sample's frame 3), with this PC on the same
// Windows as the customer's (gate ok) and the Stage 3 facts all passing.
const CHECK = {
  ok: true, code: '', mode: 'bench', verdict: 'unlikely', why: 'boot-fine', also: false,
  rows: [
    { id: 'boot', state: 'ok', code: 'boot-ok', reason: '', leads: [] },
    { id: 'start', state: 'check', code: 'start-dirty', reason: '', at: '2026-12-09T18:30:00Z', stale: false },
    { id: 'updates', state: 'check', code: 'updates-failed', reason: '', n: 2, at: '2026-12-09T11:00:00Z' },
    { id: 'files', state: 'problem', code: 'files-damaged', reason: '', n: 0, found: 3, fixed: 0, at: '2026-12-09T17:05:00Z' },
    { id: 'packages', state: 'check', code: 'packages-removed', reason: '', n: 3, hours: 1, at: '2026-12-09T17:33:00Z', who: 'cleanup' },
    { id: 'drivers', state: 'check', code: 'drivers-orphan', reason: '', n: 1, n2: 0, total: 3, names: [{ file: 'examplefilter.sys', inf: 'oem41.inf' }] },
    { id: 'blocked', state: 'ok', code: 'blocked-none', reason: '', n: 0, at: '', names: [] },
    { id: 'version', state: 'ok', code: 'version-ok', reason: '' },
    { id: 'restore', state: 'note', code: 'restore-none', reason: '', n: 0, at: '' },
  ],
  versions: {
    bench: { family: 11, name: '26H2', build: 26300, ubr: 7000, kbuild: 26300, krev: 7000, arch: 'x64' },
    customer: { family: 11, name: '26H2', build: 26300, ubr: 7000, kbuild: 26300, krev: 7000, arch: 'x64', edition: 'Professional', lang: '0809' },
  },
  gate: 'ok', pendingXml: false, logEnd: '2026-12-09T18:45:00Z', limited: [], stopped: false, left: false, ms: 409,
  facts: { hibernated: 'no', dirty: 'no', conversion: 'none', freeGB: 120, benchFreeGB: 200, pendingXml: false, dism: true, sfc: true, budget: 'ok' },
};
function checkResult(over) {
  const c = clone(CHECK);
  const o = over || {};
  for (const k of Object.keys(o)) {
    if (k === 'facts' && o.facts && typeof o.facts === 'object') c.facts = Object.assign(c.facts, o.facts);
    else c[k] = o[k];
  }
  return c;
}

// The installer library as main.js's libraryEntries gives it (on the TM stick, D:).
const ISO_FILE = 'Win11_26H2_EnglishInternational_x64.iso';
const ISO_DIR = 'D:\\TM-Tools\\Installers';
function isoEntry(over) {
  const o = over || {};
  const file = o.file || ISO_FILE;
  return {
    file, size: o.size || 7340032000, verified: o.verified !== false,
    path: o.path || (ISO_DIR + '\\' + file),
    info: Object.assign({ build: 26300, ubr: 7000, lang: 'en-GB', arch: 'x64', editions: ['Home', 'Pro', 'Education'], imageFile: 'install.wim' }, o.info || {}),
  };
}
function library(entries) { return { ok: true, list: entries || [isoEntry()] }; }

// Main's check record, built the way bootrepair-ipc.js filesRecord builds it.
function record(over, plan) {
  const p = plan || benchPlan();
  const c = checkResult();
  return Object.assign({
    identKey: p.engine.identKey, engine: p.engine, mode: p.mode, facts: p.facts, bitlocker: false, health: 'good',
    versions: { bench: rules.cleanVersion(c.versions.bench), customer: rules.cleanVersion(c.versions.customer) },
    gate: 'ok', sys: rules.cleanFacts(c.facts), stopped: false, iso: null,
  }, over || {});
}

// The engine's answer for a file repair (plan 1.9).
function filesResult(over) {
  return Object.assign({
    ok: true, code: '', stage: 'done',
    dism: { ran: true, exit: '00000000', outcome: 'repaired', found: 14, fixed: 14, mins: 31 },
    sfc: { ran: true, exit: '00000000', outcome: 'fixed', cannot: 0, repaired: 5, mins: 12 },
    iso: { build: 26300, ubr: 7000, lang: 'en-GB', sameLevel: true },
    stopped: false, wrote: true, left: false,
    tail: {
      dism: 'Deployment Image Servicing and Management tool\nImage Version: 10.0.26300.7000\nThe restore operation completed successfully.\nThe DISM log file can be found at C:\\Windows\\Logs\\DISM\\dism.log',
      sfc: 'Windows Resource Protection found corrupt files and successfully repaired them.\nDetails are in \\\\?\\GLOBALROOT\\Device\\HarddiskVolume7\\Windows\\Logs\\CBS\\CBS.log',
    },
    ms: 2580000,
  }, over || {});
}

// The progress lines a normal run prints (step ids and markers per plan 1.9).
const RUN_LINES = [
  'recheck: Checking the disk again',
  'iso: Opening the Windows ISO',
  '#iso-mounted',
  '#writing',
  'dism: Mending the store of Windows parts',
  'dism: Still working: 12 min, 40%',
  'sfc: Checking system files',
  'sfc: Still working: 3 min',
  'tidy: Tidying up',
  '#iso-released',
];

function deferred() {
  let resolve; let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setImmediate(r));

function makeIpc() {
  const h = {};
  return { h, ipcMain: { handle: (ch, fn) => { if (h[ch]) throw new Error('duplicate ' + ch); h[ch] = fn; } } };
}
function makeSender() {
  const s = { sent: [], destroyed: false };
  s.send = (ch, p) => { s.sent.push({ ch, p }); };
  s.isDestroyed = () => s.destroyed;
  return s;
}

// A bench PC with the TM stick on D: and the customer's disk 2 (E:) in a caddy.
// w.files(args) answers -Mode repairfiles (default: RUN_LINES, then filesResult()).
function world(opts) {
  const o = opts || {};
  delete require.cache[require.resolve(path.join(BR, 'bootrepair-ipc.js'))];
  const ipcMod = require(path.join(BR, 'bootrepair-ipc.js'));
  const w = {
    calls: [], logs: [], dialogs: [], winSent: [], dismounts: [], awake: 0, released: 0, modes: [],
    now: NOW, other: false, lib: library(), answer: { response: 1, checkboxChecked: true }, onDialog: null,
    check: () => checkResult(),
    files: async (args) => { for (const l of RUN_LINES) args.onProgress(l); return filesResult(); },
  };
  w.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-repairfiles-ipc-'));
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const engine = async (args) => {
    const mode = args.scriptArgs[args.scriptArgs.indexOf('-Mode') + 1];
    w.modes.push(mode);
    if (mode === 'scan') return { ok: true, mode: 'bench', env: ENV, installs: [win11()], skipped: [], protectedCount: 2 };
    if (mode === 'checktidy') return { ok: true, hives: 0, folders: 0, left: 0 };
    if (mode === 'check') return w.check(args);
    if (mode === 'repairfiles') return w.files(args);
    return { ok: true };
  };
  const { h, ipcMain } = makeIpc();
  w.h = h;
  const deps = {
    runPowerShellScript: (args) => { w.calls.push(args); return engine(args); },
    powershellPath: () => ps,
    getDataDir: () => 'D:\\TM Toolset\\TM-Toolset-Data',
    askDestructive: async () => true,
    dialog: {
      showMessageBox: async (win, opt) => {
        const q = opt || win;
        w.dialogs.push(q);
        if (typeof w.onDialog === 'function') await w.onDialog(q);
        if (w.answer instanceof Error) throw w.answer;
        return w.answer;
      },
    },
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (ch, p) => w.winSent.push({ ch, p }) } }),
    tmLog: (...a) => w.logs.push(a.join(' | ')),
    shell: { showItemInFolder: () => {} },
    ownLetters: () => new Set(['D']),
    isPackaged: true,
    execPath: path.join(w.tmp, 'TM Toolset.exe'),
    otherDiskJob: () => !!w.other,
    killTree: () => {},
    stopGraceMs: 40,
    exists: (p) => (p === ps || fs.existsSync(p)),
    env: { SystemRoot: 'C:\\Windows', SystemDrive: 'C:' },
    now: () => w.now,
    tmpDir: w.tmp,
    libraryEntries: async () => (w.lib instanceof Error ? Promise.reject(w.lib) : clone(w.lib)),
    dismountIso: async (p) => { w.dismounts.push(p); },
    keepAwake: () => { w.awake++; return () => { w.released++; }; },
  };
  if (o.noDialog) delete deps.dialog;
  if (o.deps) Object.assign(deps, o.deps);
  w.reg = ipcMod.register(ipcMain, deps);

  // Scan, plan and check: the check's answer.
  w.checkNow = async (planId) => {
    let id = planId;
    if (!id) {
      const s = await h['bootRepair:scan']();
      if (!s.ok) throw new Error('scan ' + s.code);
      const p = await h['bootRepair:plan'](null, { key: s.data.installs[0].key });
      if (!p.ok) throw new Error('plan ' + p.code);
      id = p.data.planId;
    }
    const r = await h['bootRepair:check'](null, { planId: id, health: { state: 'good', pct: 92 } });
    w.lastPlanId = r.ok ? r.data.planId : '';
    return r;
  };
  w.repair = (checkId, sender) => h['bootRepair:repairFiles']({ sender: sender || makeSender() }, { checkId });
  w.cancel = () => h['bootRepair:cancel']();
  w.filesCalls = () => w.calls.filter((c) => c.scriptArgs[c.scriptArgs.indexOf('-Mode') + 1] === 'repairfiles');
  w.tidies = () => w.modes.filter((m) => m === 'checktidy').length;
  w.cancelFiles = () => fs.readdirSync(w.tmp).filter((f) => f.endsWith('.cancel'));
  w.argOf = (call, name) => call.scriptArgs[call.scriptArgs.indexOf(name) + 1];
  w.done = () => { try { fs.rmSync(w.tmp, { recursive: true, force: true }); } catch { /* temp */ } };
  return w;
}

module.exports = {
  ROOT, BR, rules, NOW, clone, win11, benchPlan, CHECK, checkResult, ISO_FILE, ISO_DIR, isoEntry, library, record,
  filesResult, RUN_LINES, deferred, sleep, tick, makeIpc, makeSender, world,
};
