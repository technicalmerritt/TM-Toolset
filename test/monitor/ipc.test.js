'use strict';
// The monitor's channels: what each returns, what each refuses, how the choice
// is remembered, Task Manager, the window wiring, and the preload bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const H = require('./helpers');

const MAIN_DIR = path.join(H.ROOT, 'src', 'main');
const fresh = () => { delete require.cache[require.resolve(path.join(H.MON, 'index.js'))]; return require(path.join(H.MON, 'index.js')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(name, fn) { if (handlers.has(name)) throw new Error('second handler for ' + name); handlers.set(name, fn); },
    call: (name, ...args) => handlers.get(name)({ sender: {} }, ...args),
  };
}
function fakeEngine(over) {
  const e = {
    log: [], on: true, panel: false,
    init: async () => {},
    start: async () => { e.log.push('start'); },
    getState: () => ({ v: 1, enabled: e.on, mode: e.on ? 'full' : 'off' }),
    setEnabled: async (on) => { e.log.push(['enabled', on]); e.on = on; return Object.assign(e.getState(), { saved: true }); },
    setPanel: (open) => { e.log.push(['panel', open]); e.panel = open; return Object.assign(e.getState(), { panelOpen: open }); },
    setVisible: (v) => { e.log.push(['visible', v]); },
    shutdown: () => { e.log.push('shutdown'); },
    askSnapshot: () => ({ at: 1, fired: [] }),
  };
  return Object.assign(e, over || {});
}
function fakeWindow(o) {
  const w = new EventEmitter();
  w.visible = !!(o && o.visible);
  w.minimized = false;
  w.destroyed = false;
  w.sent = [];
  w.isVisible = () => w.visible;
  w.isMinimized = () => w.minimized;
  w.isDestroyed = () => w.destroyed;
  w.webContents = new EventEmitter();
  w.webContents.isDestroyed = () => w.destroyed;
  w.webContents.send = (ch, p) => w.sent.push([ch, p]);
  return w;
}
const NOT_UNDERSTOOD = 'That was not understood. Close TM Toolset, open it again, then try once more.';

test('four channels, one handler each, every answer { ok, data } or { ok: false, error }', async () => {
  const ipc = fakeIpc();
  const eng = fakeEngine();
  fresh().register(ipc, { engine: eng, platform: 'linux' });
  assert.deepEqual([...ipc.handlers.keys()].sort(), ['monitor:getState', 'monitor:openTaskManager', 'monitor:setEnabled', 'monitor:setPanel']);
  assert.deepEqual(await ipc.call('monitor:getState'), { ok: true, data: { v: 1, enabled: true, mode: 'full' } });
  assert.deepEqual(await ipc.call('monitor:setEnabled', { enabled: false }), { ok: true, data: { v: 1, enabled: false, mode: 'off', saved: true } });
  assert.deepEqual(await ipc.call('monitor:setEnabled', { enabled: true }), { ok: true, data: { v: 1, enabled: true, mode: 'full', saved: true } });
  assert.deepEqual(await ipc.call('monitor:setPanel', { open: true }), { ok: true, data: { v: 1, enabled: true, mode: 'full', panelOpen: true } });
  assert.deepEqual(await ipc.call('monitor:setPanel', { open: false }), { ok: true, data: { v: 1, enabled: true, mode: 'full', panelOpen: false } });
  const tm = await ipc.call('monitor:openTaskManager');
  assert.deepEqual(tm, { ok: false, error: 'Task Manager is part of Windows, so it cannot be opened here.' });
  assert.deepEqual(eng.log, [['enabled', false], ['enabled', true], ['panel', true], ['panel', false]]);
});

test('the page sends one boolean; anything else is refused and nothing is done', async () => {
  const ipc = fakeIpc();
  const eng = fakeEngine();
  fresh().register(ipc, { engine: eng, platform: 'linux' });
  const bad = [undefined, null, true, false, 'true', 1, 0, [], [true], {}, { enabled: 'true' }, { enabled: 1 }, { enabled: null }, { open: 'yes' }, { on: true }, { enabled: { valueOf: () => true } }];
  for (const args of bad) {
    assert.deepEqual(await ipc.call('monitor:setEnabled', args), { ok: false, error: NOT_UNDERSTOOD }, 'setEnabled ' + JSON.stringify(args));
    const forPanel = args && typeof args === 'object' && !Array.isArray(args) ? { open: args.enabled === undefined ? args.open : args.enabled } : args;
    assert.deepEqual(await ipc.call('monitor:setPanel', forPanel), { ok: false, error: NOT_UNDERSTOOD }, 'setPanel ' + JSON.stringify(forPanel));
  }
  assert.deepEqual(eng.log, []);
  // Anything sent besides the boolean is not read.
  await ipc.call('monitor:setPanel', { open: true, pid: 4100, path: 'C:\\Users\\Alex Rowan', top: 500 }, 'more');
  await ipc.call('monitor:setEnabled', { enabled: false, enabledFor: 'ever', file: 'x' });
  assert.deepEqual(eng.log, [['panel', true], ['enabled', false]]);
  // getState and openTaskManager take nothing: whatever is sent is ignored.
  assert.equal((await ipc.call('monitor:getState', { anything: 1 })).ok, true);
  assert.equal((await ipc.call('monitor:openTaskManager', { exe: 'cmd.exe', args: ['/c', 'calc'] })).ok, false);
});

test('a fault inside is an { ok: false, error } answer, never a throw', async () => {
  const ipc = fakeIpc();
  const boom = () => { throw new Error('made-up fault'); };
  fresh().register(ipc, { engine: fakeEngine({ getState: boom, setPanel: boom, setEnabled: async () => { throw new Error(''); } }), platform: 'linux' });
  assert.deepEqual(await ipc.call('monitor:getState'), { ok: false, error: 'made-up fault' });
  assert.deepEqual(await ipc.call('monitor:setPanel', { open: true }), { ok: false, error: 'made-up fault' });
  assert.deepEqual(await ipc.call('monitor:setEnabled', { enabled: true }), { ok: false, error: 'The PC monitor could not do that. Try again.' });
});

test('Task Manager: the fixed file in System32, no arguments, and nothing the page can choose', async () => {
  const mon = fresh();
  const calls = [];
  const spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); const c = new EventEmitter(); c.unref = () => { c.unrefd = true; }; setImmediate(() => c.emit('spawn')); return c; };
  const sys = 'C:\\Windows\\System32';
  const exe = path.join(sys, 'Taskmgr.exe');
  let r = await mon.openTaskManager({ platform: 'win32', systemFolder: () => sys, existsSync: (p) => p === exe, spawn });
  assert.deepEqual(r, { ok: true, data: { opened: true } });
  assert.deepEqual(calls, [{ cmd: exe, args: [], opts: { detached: true, stdio: 'ignore', cwd: sys } }]);
  // Not there (a cut-down Windows): a plain message, nothing started.
  r = await mon.openTaskManager({ platform: 'win32', systemFolder: () => sys, existsSync: () => false, spawn });
  assert.deepEqual(r, { ok: false, error: 'Task Manager was not found on this PC. Press Ctrl+Shift+Esc to open it.' });
  r = await mon.openTaskManager({ platform: 'win32', systemFolder: () => '', existsSync: () => true, spawn });
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
  // It could not be started.
  const failing = () => { const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit('error', new Error('EACCES'))); return c; };
  r = await mon.openTaskManager({ platform: 'win32', systemFolder: () => sys, existsSync: () => true, spawn: failing });
  assert.deepEqual(r, { ok: false, error: 'Task Manager could not be opened. Press Ctrl+Shift+Esc to open it.' });
  r = await mon.openTaskManager({ platform: 'win32', systemFolder: () => sys, existsSync: () => true, spawn: () => { throw new Error('no'); } });
  assert.equal(r.ok, false);
  r = await mon.openTaskManager({ platform: 'linux', spawn });
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
});

test('TM Rescue: Task Manager is refused, and no background reader is made', async () => {
  const ipc = fakeIpc();
  let spawned = 0;
  const mon = fresh();
  mon.register(ipc, {
    platform: 'win32', isWinPE: true, spawn: () => { spawned++; throw new Error('must not be started'); },
    os: H.fakeOs(), app: H.fakeApp(), readConfig: async () => ({}), updateConfig: async () => {}, jobsRunning: () => false, getWindow: () => null,
  });
  assert.deepEqual(await ipc.call('monitor:openTaskManager'), { ok: false, error: 'Task Manager is not part of TM Rescue.' });
  const st = (await ipc.call('monitor:getState')).data;
  assert.deepEqual([st.enabled, st.mode, st.basicReason], [true, 'basic', 'starting']);
  assert.equal(spawned, 0);
  mon.shutdown();
});

test('the choice is remembered on the stick as monitor.enabled; missing means on; nothing else in the file is touched', async () => {
  const mon = fresh();
  assert.equal(mon.readSaved({}), true);
  assert.equal(mon.readSaved(null), true);
  assert.equal(mon.readSaved({ monitor: {} }), true);
  assert.equal(mon.readSaved({ monitor: { enabled: true } }), true);
  assert.equal(mon.readSaved({ monitor: { enabled: 'false' } }), true);
  assert.equal(mon.readSaved({ monitor: [] }), true);
  assert.equal(mon.readSaved({ monitor: { enabled: false } }), false);

  const cfg = { syncro: { subdomain: 'made-up', token: 'bm90LWEtcmVhbC10b2tlbg==' }, theme: 'dark' };
  let writes = 0;
  const deps = {
    platform: 'linux', os: H.fakeOs(), app: H.fakeApp(), jobsRunning: () => false, getWindow: () => null,
    readConfig: async () => cfg,
    updateConfig: async (change) => { writes++; change(cfg); },
  };
  const ipc = fakeIpc();
  mon.register(ipc, deps);
  await sleep(5);
  let r = await ipc.call('monitor:setEnabled', { enabled: false });
  assert.deepEqual(r, { ok: true, data: { v: 1, enabled: false, mode: 'off', saved: true } });
  assert.deepEqual(cfg, { syncro: { subdomain: 'made-up', token: 'bm90LWEtcmVhbC10b2tlbg==' }, theme: 'dark', monitor: { enabled: false } });
  assert.deepEqual((await ipc.call('monitor:getState')).data, { v: 1, enabled: false, mode: 'off' });
  r = await ipc.call('monitor:setEnabled', { enabled: true });
  assert.equal(r.data.enabled, true);
  assert.equal(r.data.saved, true);
  assert.deepEqual(cfg, { syncro: { subdomain: 'made-up', token: 'bm90LWEtcmVhbC10b2tlbg==' }, theme: 'dark' }, 'on is the default, so nothing is left in the file');
  assert.equal(writes, 2);
  assert.ok(!JSON.stringify(r).includes('bm90'), 'nothing from the settings file is in the answer');
  mon.shutdown();

  // Saved as off: the next start reads it and stays off.
  const ipc2 = fakeIpc();
  const mon2 = fresh();
  mon2.register(ipc2, Object.assign({}, deps, { readConfig: async () => ({ monitor: { enabled: false } }) }));
  await sleep(5);
  assert.deepEqual((await ipc2.call('monitor:getState')).data, { v: 1, enabled: false, mode: 'off' });
  // A write-protected stick: off still applies now, and the page is told it was not saved.
  const ipc3 = fakeIpc();
  const mon3 = fresh();
  mon3.register(ipc3, Object.assign({}, deps, { readConfig: async () => { throw new Error('unreadable'); }, updateConfig: async () => { throw new Error('read-only'); } }));
  await sleep(5);
  assert.equal((await ipc3.call('monitor:getState')).data.enabled, true);
  assert.deepEqual(await ipc3.call('monitor:setEnabled', { enabled: false }), { ok: true, data: { v: 1, enabled: false, mode: 'off', saved: false } });
  mon3.shutdown();
});

test('readings go to the page on monitor:sample, and only to a window that is still there', async () => {
  const mon = fresh();
  const ipc = fakeIpc();
  let win = fakeWindow({ visible: true });
  const clockless = { platform: 'linux', os: H.fakeOs(), app: H.fakeApp(), jobsRunning: () => false, readConfig: async () => ({}), updateConfig: async () => {}, getWindow: () => win };
  mon.register(ipc, clockless);
  await sleep(5);
  mon.attachWindow(win);
  assert.equal(win.sent.length, 0, 'nothing is read the moment the window appears');
  await sleep(1700);
  assert.ok(win.sent.length >= 1);
  assert.ok(win.sent.every(([ch]) => ch === 'monitor:sample'));
  const p = win.sent[win.sent.length - 1][1];
  assert.deepEqual([p.v, p.enabled, p.mode, p.basicReason], [1, true, 'basic', 'reader'], 'no reader away from Windows: processor and memory only');
  assert.equal(p.header.disk, null);
  assert.equal(mon.askSnapshot(), null, 'still measuring');
  // The window has gone: no throw, nothing sent.
  const n = win.sent.length;
  win.destroyed = true;
  await sleep(2100);
  assert.equal(win.sent.length, n);
  win = null;
  await sleep(100);
  mon.shutdown();
  assert.equal(mon.askSnapshot(), null);
});

test('the window: start 1.5 seconds after it is shown, pause while minimised or hidden, shut the panel on reload, stop on close', async () => {
  const mon = fresh();
  const eng = fakeEngine();
  mon.register(fakeIpc(), { engine: eng, platform: 'linux' });
  const win = fakeWindow({ visible: false });
  mon.attachWindow(win);
  await sleep(1700);
  assert.deepEqual(eng.log, [], 'nothing before the window is shown');
  win.visible = true;
  win.emit('show');
  await sleep(300);
  assert.ok(!eng.log.includes('start'), 'not at once');
  await sleep(1400);
  assert.ok(eng.log.includes('start'));
  eng.log.length = 0;
  win.minimized = true; win.emit('minimize');
  win.minimized = false; win.emit('restore');
  win.minimized = true; win.emit('minimize');
  win.minimized = false; win.emit('maximize');   // a maximised window can come back this way
  win.visible = false; win.emit('hide');
  win.visible = true; win.emit('show');
  win.webContents.emit('did-finish-load');
  win.webContents.emit('render-process-gone');
  win.emit('closed');
  assert.deepEqual(eng.log, [['visible', false], ['visible', true], ['visible', false], ['visible', true], ['visible', false], ['visible', true], ['panel', false], ['panel', false], 'shutdown']);
  // An engine that throws never reaches the window's own events.
  const mon2 = fresh();
  mon2.register(fakeIpc(), { engine: fakeEngine({ setVisible: () => { throw new Error('x'); }, shutdown: () => { throw new Error('x'); } }), platform: 'linux' });
  const w2 = fakeWindow({ visible: true });
  assert.doesNotThrow(() => { mon2.attachWindow(w2); w2.emit('minimize'); w2.emit('closed'); mon2.shutdown(); });
  assert.doesNotThrow(() => fresh().attachWindow(w2), 'attached before register: nothing happens');
  assert.equal(fresh().askSnapshot(), null);
});

test('preload: window.pcMonitor has five named functions; each channel has exactly one handler in main', () => {
  const preload = fs.readFileSync(path.join(MAIN_DIR, 'preload.js'), 'utf8');
  const block = preload.slice(preload.indexOf("exposeInMainWorld('pcMonitor'"));
  assert.ok(block.length > 0 && block.length < 1500, 'the pcMonitor block is the last one in preload.js');
  const names = [...block.matchAll(/^\s{2}([a-zA-Z]+): /gm)].map((m) => m[1]);
  assert.deepEqual(names, ['getState', 'setEnabled', 'setPanel', 'openTaskManager', 'onSample']);
  const invoked = [...preload.matchAll(/ipcRenderer\.invoke\('(monitor:[^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(invoked, ['monitor:getState', 'monitor:openTaskManager', 'monitor:setEnabled', 'monitor:setPanel']);
  // Booleans are made in the bridge: the page cannot send anything else through it.
  assert.ok(block.includes("{ enabled: on === true }"));
  assert.ok(block.includes("{ open: open === true }"));
  assert.ok(!/ipcRenderer\.send\(/.test(block));
  assert.deepEqual([...block.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((m) => m[1]), ['monitor:sample']);
  assert.ok(block.includes("removeListener('monitor:sample', handler)"));

  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(dir, e.name));
      else if (e.name.endsWith('.js') && e.name !== 'preload.js') files.push(path.join(dir, e.name));
    }
  })(MAIN_DIR);
  const handled = {};
  for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/ipcMain\.handle\(\s*'(monitor:[^']+)'/g)) handled[m[1]] = (handled[m[1]] || 0) + 1;
  assert.deepEqual(handled, { 'monitor:getState': 1, 'monitor:setEnabled': 1, 'monitor:setPanel': 1, 'monitor:openTaskManager': 1 });
});

test('main: registered once, attached to the window, and shut down on quit', () => {
  const main = fs.readFileSync(path.join(MAIN_DIR, 'main.js'), 'utf8');
  assert.equal((main.match(/pcMonitor\.register\(/g) || []).length, 1);
  assert.equal((main.match(/pcMonitor\.attachWindow\(mainWindow\)/g) || []).length, 1);
  // Shut down in two places: on quit, and before app.exit() after an update (which skips before-quit).
  assert.equal((main.match(/pcMonitor\.shutdown\(\)/g) || []).length, 2);
  assert.ok(main.lastIndexOf('pcMonitor.shutdown()') > main.indexOf("app.on('before-quit'"));
  const exitAt = main.indexOf('app.exit(0); }, 700);');
  assert.ok(exitAt > 0 && main.slice(exitAt - 200, exitAt).includes('pcMonitor.shutdown()'), 'the reader is stopped before the app exits after an update');
  for (const call of ['pcMonitor.register(', 'pcMonitor.attachWindow(', 'pcMonitor.shutdown(', "pcMonitor = require('./monitor')"]) {
    let at = main.indexOf(call), n = 0;
    for (; at >= 0; at = main.indexOf(call, at + 1), n++) {
      assert.match(main.slice(Math.max(0, at - 40), at), /try\s*\{\s*$/, call + ' is wrapped, so the app starts without the monitor if it fails');
    }
    assert.ok(n >= 1, call + ' is in main.js');
  }
  // A missing monitor file leaves a stand-in with the same four calls.
  assert.match(main, /let pcMonitor = \{ register\(\) \{\}, attachWindow\(\) \{\}, shutdown\(\) \{\}, askSnapshot\(\) \{ return null; \} \};/);
  const pkg = JSON.parse(fs.readFileSync(path.join(H.ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.build.asarUnpack.includes('**/monitor/**'), 'PowerShell cannot read the script from inside app.asar');
});

test('nothing is logged, saved or sent anywhere by the monitor', () => {
  for (const name of fs.readdirSync(H.MON).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(H.MON, name), 'utf8');
    for (const word of ['console.', 'tmLog', 'writeFile', 'appendFile', 'createWriteStream', "require('https')", "require('http')", 'fetch(', 'syncro', 'clipboard', 'shell.open']) {
      assert.ok(!src.includes(word), name + ' uses ' + word);
    }
  }
  // The only file the monitor's own code touches is the socket that stands in for the pipe away from Windows.
  const reader = fs.readFileSync(path.join(H.MON, 'reader.js'), 'utf8');
  assert.ok(!/fs\.(?!unlinkSync|unlink)\w+\(/.test(reader), 'reader.js does more with files than removing its socket');
});
