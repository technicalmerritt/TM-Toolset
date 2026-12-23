'use strict';
// Where the Claude key goes and does not go: other sticks, damaged copies, the
// log, and a data folder that is not beside the app. The two main.js functions
// are run from main.js's own text, with a temporary folder as the stick.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const H = require('./helpers.js');
const T = require('../../src/main/ask/travel.js');

const main = fs.readFileSync(path.join(H.MAIN, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
// A named function from main.js, by its indentation.
function lift(start) {
  const i = main.indexOf(start); assert.ok(i >= 0, start);
  const pad = /[ ]*$/.exec(main.slice(0, i))[0];
  return main.slice(i, main.indexOf('\n' + pad + '}', i) + pad.length + 2);
}
const packed = (s) => ({ enc: 'portable', v: Buffer.from(s).toString('base64') });
const KEY64 = packed(H.KEY).v;

test('a made stick never has the claude block, and still counts as the same settings (invariant 2)', async (t) => {
  const s = await H.setUp(); t.after(s.done);
  const data = path.join(s.app, 'stick', 'TM-Toolset-Data');
  const recover = new Function(lift('function recoverFirstJson') + '\nreturn recoverFirstJson;')();
  const copy = new Function('bootToolsetDir', 'fsp', 'path', 'crypto', 'getConfigPath', 'recoverFirstJson', 'require', lift('async function bootCopyKeys') + '\nreturn bootCopyKeys;')(
    async () => ({ data }), fsp, path, crypto, () => s.file, recover, (m) => require(path.join(H.MAIN, m)));
  const there = () => fs.readFileSync(path.join(data, 'tools.json'), 'utf8');
  const here = () => fs.readFileSync(s.file, 'utf8');
  const claude = { key: packed(H.KEY), limitUsd: 10 };

  s.put({ tools: [], claude, syncro: { token: packed('x') } });              // no Microsoft sign-in
  await copy('E');
  assert.ok(!there().includes('claude') && !there().includes(KEY64));
  assert.ok(there().includes('syncro'));
  assert.equal(T.sameSettings(here(), there()), true);

  s.put({ tools: [], claude, msGraph: { clientId: 'a', refresh: packed('r') } });   // with one
  await copy('E');
  assert.deepEqual(JSON.parse(there()), { tools: [], msGraph: { clientId: 'a' } });
  assert.equal(T.sameSettings(here(), there()), true);

  const own = { key: packed('sk-ant-TEST-other-stick'), limitUsd: 5 };       // the stick has its own key
  fs.writeFileSync(path.join(data, 'tools.json'), JSON.stringify({ tools: [1], claude: own }));
  await copy('E');
  assert.deepEqual(JSON.parse(there()).claude, own);
  assert.deepEqual(JSON.parse(there()).tools, []);
  assert.equal(T.sameSettings(here(), there()), true);

  fs.writeFileSync(s.file, JSON.stringify({ tools: [], claude }) + '}}garbage');     // damaged here: recovered, still stripped
  await copy('E');
  assert.ok(!there().includes(KEY64));
  const before = there();
  fs.writeFileSync(s.file, '{"claude":{"key":{"v":"' + KEY64);                // damaged past recovery: nothing copied
  await assert.rejects(copy('E'), { code: 'ESETTINGS' });
  assert.equal(there(), before);
  assert.deepEqual(fs.readdirSync(data), ['tools.json']);
});

test('both kinds of stick are filled by that one function, and compared by travel.js', () => {
  assert.equal(T.sameSettings('{"a":1}', '{"a":2}'), false);
  assert.equal(T.sameSettings('{', '{'), false);
  assert.match(main, /require\('\.\/ask\/travel'\)\.sameSettings\(/);
  assert.ok(!main.includes('sameSettingsApartFromSignIn'));
  assert.match(fs.readFileSync(path.join(H.MAIN, 'rescue', 'menustick-ipc.js'), 'utf8'), /d\.bootCopyKeys\(/);
});

test('removing the key leaves it in no tools.json* file (invariant 3)', async (t) => {
  const s = await H.setUp(); t.after(s.done); await s.withKey();
  assert.ok(fs.readFileSync(s.file, 'utf8').includes(KEY64));
  const old = fs.readFileSync(s.file, 'utf8');
  for (const n of ['tools.json.corrupt', 'tools.json.corrupt-1766000000000.bak', 'tools.json.1234.mabc12.x9y8z7.tmp', 'tools.json.1a2b3c4d.tmp', 'tools.json.tmp-12-ab']) fs.writeFileSync(path.join(s.dir, n), old);
  fs.writeFileSync(path.join(s.dir, 'other.json'), 'keep');
  assert.deepEqual(await s.call('removeKey'), { ok: true, data: { hasKey: false, limitUsd: 10 } });
  assert.deepEqual(fs.readdirSync(s.dir).sort(), ['other.json', 'tools.json']);
  assert.ok(!fs.readFileSync(s.file, 'utf8').includes(KEY64));
  // main.js wires the same clean-up, and its own temporary name is one of those above.
  assert.match(main, /clearCopies: \(\) => require\('\.\/stale-files'\)\.sweep\(getConfigPath\(\), \{ all: true \}\)/);
  assert.match(main, /\$\{process\.pid\}\.\$\{Date\.now\(\)\.toString\(36\)\}\.[^\n]*\.tmp/);
});

test('a copy that cannot be deleted is said out loud', async (t) => {
  const s = await H.setUp(); t.after(s.done); await s.withKey();
  fs.mkdirSync(path.join(s.dir, 'tools.json.corrupt'));   // rm without "recursive" refuses a folder
  const r = await s.call('removeKey');
  assert.deepEqual([r.ok, r.code], [false, 'leftover']);
  assert.equal((await s.call('status')).data.hasKey, false);
});

test('no key and no question is saved when the data folder is not beside the app (invariant 4)', async (t) => {
  for (const [name, over] of [['fallback', { getDataDir: () => require('node:os').tmpdir() }], ['single file', { env: { PORTABLE_EXECUTABLE_DIR: 'E:\\', SystemDrive: 'C:' } }]]) {
    const s = await H.setUp(over); t.after(s.done);
    const k = await s.call('saveKey', { key: H.KEY });
    assert.deepEqual([k.ok, k.code], [false, 'unsaved'], name);
    assert.ok(!fs.readFileSync(s.file, 'utf8').includes('claude'));
    const p = await s.preview();
    const q = await s.call('save', { previewId: p.data.previewId });
    assert.deepEqual([q.ok, q.code], [false, 'unsaved'], name);
    assert.ok(!fs.existsSync(path.join(s.dir, 'claude-questions.json')));
    assert.equal((await s.call('status')).data.canSave, false);
  }
});

test('an installed copy asks whose PC it is before saving the key', async (t) => {
  assert.equal(T.onSystemDrive('C:\\Program Files\\TM\\TM Toolset.exe', { SystemDrive: 'C:' }), true);
  assert.equal(T.onSystemDrive('E:\\TM\\TM Toolset.exe', { SystemDrive: 'C:' }), false);
  // C:\ is only a name here, so the data folder check is told the same story.
  const s = await H.setUp({ execPath: 'C:\\TM\\TM Toolset.exe', getDataDir: () => path.resolve(path.dirname('C:\\TM\\TM Toolset.exe'), 'TM-Toolset-Data') }); t.after(s.done);
  s.yes = false;
  assert.equal((await s.call('saveKey', { key: H.KEY })).code, 'cancelled');
  assert.match(s.asked[0][0], /Is this your own PC\?/);
  assert.equal(s.get().claude, undefined);
  s.yes = true;
  assert.equal((await s.call('saveKey', { key: H.KEY })).ok, true);
});

test('main\'s log scrubber takes out a Claude key', () => {
  const scrubLogText = new Function(lift('function scrubLogText') + '\nreturn scrubLogText;')();
  assert.ok(!scrubLogText('failed for ' + H.KEY + ' at x').includes('TEST-not-a-key'));
});

test('an installed copy asks whose PC it is before saving a question, once', async (t) => {
  const over = { execPath: 'C:\\TM\\TM Toolset.exe', getDataDir: () => path.resolve(path.dirname('C:\\TM\\TM Toolset.exe'), 'TM-Toolset-Data') };
  let kept = 0;
  const s = await H.setUp(Object.assign({ saved: { save: async () => { kept += 1; return { ok: true, id: 'x', savedAt: H.T0 }; } } }, over)); t.after(s.done);
  const save = async () => s.call('save', { previewId: (await s.preview()).data.previewId });
  s.yes = false;
  const no = await save();
  assert.deepEqual([no.ok, no.code, no.cancelled, kept], [false, 'cancelled', true, 0]);
  assert.match(s.asked[0].join(' '), /own PC\?.*question.*saved on this PC/);
  s.yes = true;
  assert.equal((await save()).ok, true); assert.equal((await save()).ok, true);
  assert.deepEqual([s.asked.length, kept], [2, 2]);
  const stick = await H.setUp(); t.after(stick.done);
  assert.equal((await stick.call('save', { previewId: (await stick.preview()).data.previewId })).ok, true);
  assert.equal(stick.asked.length, 0);
});
