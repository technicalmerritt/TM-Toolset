'use strict';
// The monthly counter (src/main/ask/usage.js) and saved questions (saved.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const U = require('../../src/main/ask/usage.js');
const S = require('../../src/main/ask/saved.js');

const T0 = Date.UTC(2026, 11, 23, 10);
const DAY = 86400000;
function box(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-use-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }

test('prices, and the most a request can cost', () => {
  assert.equal(U.costOf({ input_tokens: 1e6, output_tokens: 0 }), 4);
  assert.equal(U.costOf({ input_tokens: 0, output_tokens: 1e6 }), 20);
  assert.equal(U.costOf({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1e6, cache_read_input_tokens: 0 }), 5);
  assert.equal(U.costOf({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6 }), 0.2);
  for (const bad of [null, {}, { input_tokens: 1 }, { input_tokens: -1, output_tokens: 1 }, { input_tokens: '5', output_tokens: 1 }]) assert.equal(U.costOf(bad), null);
  assert.ok(U.worstUsd(40960, 16000) > 0.48 && U.worstUsd(40960, 16000) < 0.56);
});

test('reserve, settle, release, and the limit', async (t) => {
  const u = U.create({ dir: box(t), now: () => T0 });
  const a = await u.reserve(0.5, 1); assert.equal(a.ok, true);
  assert.equal((await u.month()).usd, 0.5);
  assert.deepEqual(await u.settle(a.id, { input_tokens: 1000, output_tokens: 1000 }, T0), { ok: true, usd: 0.024, exact: true });
  assert.equal((await u.month()).usd, 0.024);
  const b = await u.reserve(0.5, 1); assert.equal(b.ok, true);
  assert.deepEqual(await u.reserve(0.5, 1), { ok: false, code: 'limit' });
  await u.release(b.id);
  assert.deepEqual([(await u.month()).usd, (await u.month()).requests], [0.024, 1]);
  const both = await Promise.all([u.reserve(0.6, 1), u.reserve(0.6, 1)]);
  assert.deepEqual(both.map((x) => x.ok), [true, false]);
});

test('a damaged or unwritable file refuses, and is left as it was', async (t) => {
  const dir = box(t); const f = path.join(dir, U.FILE); const u = U.create({ dir, now: () => T0 });
  for (const bad of ['{', '[]', '{"months":{"2026-12":{"spent":-5,"requests":0,"open":{}}}}', '{"months":{"2026-12":{}}}']) {
    fs.writeFileSync(f, bad);
    assert.deepEqual(await u.reserve(0.1, 10), { ok: false, code: 'damaged' });
    assert.equal(fs.readFileSync(f, 'utf8'), bad);
  }
  assert.equal((await U.create({ dir: path.join(dir, 'gone'), now: () => T0 }).reserve(0.1, 10)).code, 'usage');
});

test('the month comes from Claude\'s clock once it is known', async (t) => {
  const dir = box(t); let up = 0;
  const u = U.create({ dir, now: () => Date.UTC(2031, 0, 5), uptime: () => up });   // this PC's clock is years out
  const a = await u.reserve(0.5, 10);
  await u.settle(a.id, { input_tokens: 0, output_tokens: 1000 }, T0);
  const m = await u.month();
  assert.deepEqual([m.month, m.usd], ['2026-12', 0.02]);
  up = 12 * DAY;
  assert.equal((await u.month()).month, '2027-01');
  // After a restart, a clock set to the past cannot bring back an older month.
  assert.equal((await U.create({ dir, now: () => Date.UTC(2020, 0, 1) }).month()).month, '2026-12');
});

test('saved questions: kept 30 days, never more than text, damaged file untouched', async (t) => {
  const dir = box(t); let now = T0; const s = S.create({ dir, now: () => now });
  const r = await s.save({ where: 'this', title: 'Will not start', bitlocker: 'off', turns: [{ text: 'L1: x', question: 'x' }] });
  assert.match(r.id, S.ID_RE);
  assert.equal((await s.list()).length, 1);
  assert.equal((await s.open(r.id)).turns[0].text, 'L1: x');
  now = T0 + 31 * DAY;
  assert.deepEqual(await s.list(), []);
  assert.ok(!fs.readFileSync(path.join(dir, S.FILE), 'utf8').includes('Will not start'));
  fs.writeFileSync(path.join(dir, S.FILE), '{');
  await assert.rejects(s.save({ turns: [{ text: 'L1: x', question: 'x' }] }), { code: 'unread' });
  assert.equal(fs.readFileSync(path.join(dir, S.FILE), 'utf8'), '{');
  assert.deepEqual(fs.readdirSync(dir), [S.FILE]);
});

test('"Data on this stick" lists saved questions, ages them out and can delete them', async (t) => {
  const dir = box(t); const STICK = require('../../src/main/stickdata.js');
  assert.ok(STICK.STORE_IDS.includes('ask-questions'));
  assert.equal(STICK.allowedRel('claude-questions.json'), true);
  assert.equal(STICK.allowedRel('claude-usage.json'), false);
  const s = S.create({ dir, now: () => T0 });
  const items = [40, 2].map((d, i) => ({ id: String(i).repeat(16), savedAt: T0 - d * DAY, where: 'this', title: 't', bitlocker: 'off', turns: [{ text: 'L1: x', question: 'x' }] }));
  const fill = () => fs.writeFileSync(path.join(dir, S.FILE), JSON.stringify({ version: 1, items }));
  fill();
  assert.equal((await STICK.summary(dir, 'ask-questions', {}, T0)).count, 2);
  await STICK.prune(dir, {}, T0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, S.FILE), 'utf8')).items.map((x) => x.id), ['1111111111111111']);
  await STICK.remove(dir, 'ask-questions', 0, {}, T0);
  assert.deepEqual(await s.list(), []);
  const ui = fs.readFileSync(path.join(__dirname, '../../src/renderer/stickdata-ui.js'), 'utf8');
  assert.ok(ui.includes("'ask-questions': {") && ui.includes("claude: 'Claude key'"));
});

test('a date from a wrong clock counts as now, and the 30 days start there', async (t) => {
  const dir = box(t); let now = Date.UTC(2016, 0, 1); const s = S.create({ dir, now: () => now });
  const file = () => JSON.parse(fs.readFileSync(path.join(dir, S.FILE), 'utf8')).items;
  const add = () => s.save({ where: 'this', title: 't', bitlocker: 'off', turns: [{ text: 'L1: x', question: 'x' }] });
  await add();
  assert.equal((await s.list()).length, 1);
  assert.equal(file()[0].savedAt, now);             // this clock is the wrong one, so nothing is changed by it
  now = T0; assert.equal((await s.list()).length, 1);
  assert.equal(file()[0].savedAt, T0);
  now = T0 + 31 * DAY; assert.deepEqual(await s.list(), []);
  now = Date.UTC(2090, 0, 1); await add();
  now = T0; assert.equal((await s.list())[0].savedAt, new Date(T0).toISOString());
  now = T0 + 31 * DAY; assert.deepEqual(await s.list(), []);
});

test('the start-up clean-up goes by the same dates, and ages out a damaged file', async (t) => {
  const dir = box(t); const STICK = require('../../src/main/stickdata.js'); const f = path.join(dir, S.FILE);
  const item = (n, savedAt) => ({ id: String(n).repeat(16), savedAt, where: 'this', title: 't', bitlocker: 'off', turns: [{ text: 'L1: x', question: 'x' }] });
  const read = () => JSON.parse(fs.readFileSync(f, 'utf8')).items;
  fs.writeFileSync(f, JSON.stringify({ version: 1, items: [item(1, Date.UTC(2016, 0, 1)), item(2, Date.UTC(2090, 0, 1)), item(3, T0 - 40 * DAY)] }));
  assert.equal(await STICK.countToRemove(dir, 'ask-questions', 30, {}, T0), 1);
  assert.equal((await STICK.prune(dir, {}, T0)).byStore['ask-questions'], 1);
  assert.deepEqual(read().map((x) => [x.id[0], x.savedAt]), [['1', T0], ['2', T0]]);
  await STICK.prune(dir, {}, T0 + 31 * DAY);
  assert.deepEqual(read(), []);

  const damaged = (at) => { fs.writeFileSync(f, '{"text":"L1: x'); fs.utimesSync(f, at / 1000, at / 1000); };
  damaged(T0 - 2 * DAY); await STICK.prune(dir, {}, T0);
  assert.equal(fs.readFileSync(f, 'utf8'), '{"text":"L1: x');
  damaged(Date.UTC(2016, 0, 1)); await STICK.prune(dir, {}, T0);
  assert.equal(fs.statSync(f).mtimeMs, T0);
  damaged(T0 - 31 * DAY); await STICK.prune(dir, {}, T0);
  assert.deepEqual(read(), []);
});

test('cut-off question files are swept at start-up, and go with "delete everything"', async (t) => {
  const dir = box(t); const STICK = require('../../src/main/stickdata.js'); const f = path.join(dir, S.FILE);
  const main = fs.readFileSync(path.join(__dirname, '../../src/main/main.js'), 'utf8');
  assert.match(main, /for \(const f of \[getConfigPath\(\)[^\n]*path\.join\(getDataDir\(\), require\('\.\/ask\/saved'\)\.FILE\)\]\) \{ try \{ await stale\.sweep\(f\)/);
  const cut = f + '.tmp-1-abcdef'; fs.writeFileSync(cut, 'L1: x'); fs.utimesSync(cut, 1e9, 1e9);
  await require('../../src/main/stale-files.js').sweep(f);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.writeFileSync(cut, 'L1: x'); fs.writeFileSync(path.join(dir, 'other.json.tmp-1-abcdef'), 'keep');
  await STICK.remove(dir, 'ask-questions', 0, {}, T0);
  assert.deepEqual(fs.readdirSync(dir), ['other.json.tmp-1-abcdef']);
});
