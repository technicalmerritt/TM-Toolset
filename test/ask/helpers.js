'use strict';

// Set-up shared by the Ask Claude wiring tests. No Electron, no network and no
// PowerShell: a fake ipcMain, a fake fetch, a temporary "stick" and a made-up
// facts result. The settings, usage and saved-question files are real ones on
// the temporary stick.
//
// WHAT A PASS HERE DOES NOT SHOW: that Claude accepts the request, or that
// facts.ps1 reads a real PC. Nothing here has run on Windows or online.
//
// Everything is made up. This repository is public.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..', '..');
const MAIN = path.join(ROOT, 'src', 'main');

// settings.js asks for Electron when it loads.
const load = Module._load;
Module._load = function (id, ...rest) { return id === 'electron' ? { app: { getPath: () => os.tmpdir(), isPackaged: false }, ipcMain: { handle() {} } } : load.call(this, id, ...rest); };

const settings = require(path.join(MAIN, 'settings.js'));
const syncro = require(path.join(MAIN, 'syncro.js'));
const stale = require(path.join(MAIN, 'stale-files.js'));
const Pages = require(path.join(MAIN, 'ask', 'pages.js'));
const ASK = require(path.join(MAIN, 'ask', 'ask-ipc.js'));

const KEY = 'sk-ant-TEST-not-a-key';
const TOKEN = 'T0KEN-canary-5f2e9a';
const T0 = Date.UTC(2026, 11, 23, 10, 0, 0);

const FACTS = {
  ok: true, make: 'HP', model: 'HP Desktop 290', productNumber: '1AB23EA', osName: 'Windows 10 Home 22H2', osBuild: '19045.1', cpu: 'AMD Ryzen 3', ramGB: 8,
  biosVersion: 'F.20', biosDate: '2018-05-01', uefi: 'yes', secureBoot: 'on', tpm: 'on', bitlocker: 'off', safeMode: 'minimal',
  private: { complete: true, pcName: 'DESKTOP-7Q2K', accounts: ['Alex Rowan'], domains: ['ROWANPLUMBING'], serials: ['5CG1234ABC'], macs: ['00:1A:2B:3C:4D:5E'] },
};
const EVENTS = {
  ok: true, days: 7, total: 3, cutOff: false, safeMode: 'minimal',
  categories: [{ key: 'power', count: 3, latest: '2026-12-21 16:12', samples: [] }],
  sources: [{ log: 'System', provider: 'Kernel-Power', id: 41, count: 3, latest: '2026-12-21 16:12', category: 'power', text: 'DESKTOP-7Q2K restarted without shutting down. ' + 'x'.repeat(300) + ' for Alex Rowan' }],
};
const CRASH = { ok: true, dumps: [{ time: '2026-12-20 09:00:00', bugcheckCode: '0x000000A5', params: ['0x1'], file: 'C:\\x.dmp' }], events: [] };

const REPLY = {
  cause: 'The BIOS and Windows disagree about the TPM.', sure: 'fairly',
  why: [{ text: 'The blue screen names the BIOS.', lines: [1] }], ignore: [],
  steps: [{ text: 'Check BitLocker.', detail: 'Save the key first.', open: 'bitlocker', command: '', touchesBios: false }],
  ifNot: 'Put the TPM back.', need: [],
};
const USAGE = { input_tokens: 1000, output_tokens: 2000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const THINKING = { type: 'thinking', thinking: '', signature: 'c2lnbmF0dXJl' };

const message = (over, reply) => Object.assign({ id: 'msg_1', type: 'message', role: 'assistant', stop_reason: 'end_turn', usage: USAGE, content: [THINKING, { type: 'text', text: JSON.stringify(reply || REPLY) }] }, over);
const answer = (body, status, headers) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: status || 200, headers: Object.assign({ date: new Date(T0).toUTCString() }, headers) });
const netError = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

/** A whole Ask Claude on a temporary stick. `o` overrides anything main passes in. */
async function setUp(o = {}) {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ask-'));
  const dir = path.join(app, 'TM-Toolset-Data');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'tools.json');
  const put = (cfg) => fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  const get = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  put({ tools: [] });
  settings.configure({ readConfig: async () => get(), writeConfig: async (c) => put(c), exclusive: (fn) => fn(), clearCopies: () => stale.sweep(file, { all: true }) });

  const t = { app, dir, file, get, put, logs: [], calls: [], asked: [], notes: [], scripts: 0, gate: null, facts: FACTS, reply: () => answer(message()), handlers: new Map(), clock: T0 };
  const ipcMain = { handle(name, fn) { if (t.handlers.has(name)) throw new Error('twice: ' + name); t.handlers.set(name, fn); } };
  t.pages = Pages.create(() => t.clock);
  t.deps = Object.assign({
    settings: Object.assign({}, settings, { getForApi: async () => ({ subdomain: 'example-shop', token: TOKEN }) }),
    syncro: { buildClaudeNote: syncro.buildClaudeNote, postComment: async (n) => { t.notes.push(n); return { ok: true, message: 'Posted.' }; } },
    tmLog: (...a) => t.logs.push(a.join(' | ')),
    runPowerShellScript: async () => { t.scripts += 1; if (!t.facts) throw new Error('no'); return JSON.parse(JSON.stringify(t.facts)); },
    getDataDir: () => dir, brandName: async () => 'Example Shop', askDestructive: async (...a) => { t.asked.push(a); return t.yes !== false; },
    pages: t.pages, scamGate: async () => { if (t.gate instanceof Error) throw t.gate; return t.gate; },
    isWinPE: false, isPackaged: true, execPath: path.join(app, 'TM Toolset.exe'), env: { SystemDrive: 'C:' }, now: () => t.clock,
    fetchImpl: async (url, init) => { t.calls.push({ url, init, body: JSON.parse(init.body) }); return t.reply(url, init); },
  }, o);
  ASK.register(ipcMain, t.deps);
  t.call = (name, args) => t.handlers.get('ask:' + name)({}, args);
  t.withKey = async () => { const r = await t.call('saveKey', { key: KEY }); if (!r.ok) throw new Error(r.error); return t; };
  t.preview = (args) => t.call('preview', Object.assign({ where: 'this', question: 'Only starts in Safe Mode. ACPI BIOS ERROR.', pages: [] }, args));
  t.usage = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'claude-usage.json'), 'utf8')); } catch { return null; } };
  t.done = () => fs.rmSync(app, { recursive: true, force: true });
  return t;
}

module.exports = { ROOT, MAIN, KEY, TOKEN, T0, FACTS, EVENTS, CRASH, REPLY, USAGE, THINKING, message, answer, netError, setUp, settings, syncro, stale, ASK };
