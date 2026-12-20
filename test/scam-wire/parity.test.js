'use strict';

// Preload and main agree: every channel preload.js invokes has exactly one
// ipcMain.handle somewhere in src/main, and the scam namespaces expose only
// named invoke calls plus the one progress listener (which hands back an
// unsubscribe function).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers');

const PRELOAD = fs.readFileSync(path.join(H.MAIN, 'preload.js'), 'utf8');

function mainSources() {
  const out = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p);
      else if (n.name.endsWith('.js') && p !== path.join(H.MAIN, 'preload.js')) out.push(p);
    }
  })(H.MAIN);
  return out;
}

// Comments are taken out first, so a channel named in a comment (syncro-gate.js lists them) is not counted.
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

function handleCounts() {
  const counts = new Map();
  for (const f of mainSources()) {
    const s = stripComments(fs.readFileSync(f, 'utf8'));
    for (const m of s.matchAll(/ipcMain\.handle\(\s*'([^']+)'\s*,/g)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  return counts;
}

const invoked = () => new Set([...stripComments(PRELOAD).matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((m) => m[1]));

test('every channel preload invokes has exactly one ipcMain.handle in src/main', () => {
  const counts = handleCounts();
  const inv = invoked();
  assert.ok(inv.size > 300, 'the whole preload was read: ' + inv.size);
  // Channels registered with a computed name (a template or variable) cannot be read as text; there are none for scam.
  const missing = [...inv].filter((c) => !counts.has(c));
  const twice = [...inv].filter((c) => (counts.get(c) || 0) > 1);
  assert.deepEqual(twice, [], 'registered more than once');
  // Every scam channel is registered by scam-ipc.js, so it is checked live below; the rest must be in the text.
  assert.deepEqual(missing.filter((c) => !/^scam(Lib|Cases)?:/.test(c)), [], 'invoked but never registered');
});

test('the scam channels in preload are exactly the ones scam-ipc registers, and each is registered once', () => {
  const ipc = H.fakeIpc();
  H.IPC.register(ipc, { getDataDir: () => '/nonexistent', tmLog: () => {} });
  const registered = [...ipc.handlers.keys()].sort();
  const inPreload = [...invoked()].filter((c) => /^scam(Lib|Cases)?:/.test(c)).sort();
  assert.deepEqual(inPreload, registered);
  // ...and no other file in src/main registers one of them.
  const counts = handleCounts();
  for (const c of registered) assert.equal(counts.get(c) || 0, 1, c);
});

test('main.js calls the one register function for scam, and names no scam channel itself', () => {
  const src = fs.readFileSync(path.join(H.MAIN, 'main.js'), 'utf8');
  assert.equal((src.match(/require\('\.\/scam-ipc'\)\.register\(/g) || []).length, 1);
  assert.ok(!/ipcMain\.handle\('scam/.test(src));
});

test('window.scam and window.scamLib: named invoke calls and one progress listener only', () => {
  const at = PRELOAD.indexOf("contextBridge.exposeInMainWorld('scam'");
  assert.ok(at > 0, 'window.scam is exposed');
  const block = PRELOAD.slice(at);
  const end = block.indexOf("contextBridge.exposeInMainWorld('scamLib'");
  assert.ok(end > 0, 'window.scamLib is exposed');
  const scamBlock = block.slice(0, end);
  // No raw ipcRenderer, no send, no sendSync, no generic invoke(channel).
  assert.ok(!/ipcRenderer\.(send|sendSync|postMessage)\(/.test(scamBlock + block));
  assert.ok(!/ipcRenderer\.invoke\(\s*[a-zA-Z_]/.test(PRELOAD), 'every invoke names its channel');
  // The progress listener gives back an unsubscribe function.
  assert.match(scamBlock, /onProgress[\s\S]{0,400}ipcRenderer\.on\('scam:progress'[\s\S]{0,300}removeListener\('scam:progress'/);
  // Preload never names the scan module (main.js and preload.js go through the engine).
  assert.ok(!/scam[\\/]scan/.test(PRELOAD));
});

test('the BrowserWindow security settings are unchanged', () => {
  const src = fs.readFileSync(path.join(H.MAIN, 'main.js'), 'utf8');
  assert.match(src, /contextIsolation: true/);
  assert.match(src, /nodeIntegration: false/);
  assert.match(src, /sandbox: true/);
});

test('package.json unpacks the scam folder (its PowerShell scripts run from disk)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(H.ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.build.asarUnpack.includes('**/scam/**'));
});
