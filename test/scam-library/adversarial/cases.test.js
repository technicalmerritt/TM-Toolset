'use strict';

// Adversarial review of src/main/scam/library/cases.js.
// Run:  node --test test/scam-library/adversarial/
//
// The rules under attack: a case record holds a month, a scam type id, tag ids
// and a loss band, and nothing that could name a person; it stays on the stick;
// only counts are logged; it is gone after 24 months. A "Not on the list" note
// must not hold a name, a number or a sum.
// Tests named FIXED failed when the review was written (they were named BREAK)
// and pass since the fix round. Everything planted is synthetic: "Mrs Example" is
// nobody, 07700 900123 is an Ofcom drama number, ZZ99 9ZZ is not a postcode
// anyone lives at.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { DIR, tempDir } = require('./helpers.js');
const C = require(path.join(DIR, 'cases.js'));
const L = require(path.join(DIR, 'library.js'));

const TYPE = L.listTypes()[0].id;
const at = (iso) => new Date(iso).getTime();
const NOW = at('2026-12-20T12:00:00');
const GOOD = { month: '2026-12', typeId: TYPE, lossBand: 'none' };
const MARK = 'Mrs Example';

function makeStore(t, opts) {
  // One folder down, so "nothing was written beside it" never counts another test's temp folder.
  const dir = path.join(tempDir(t), 'data');
  fs.mkdirSync(dir);
  const clock = { now: NOW };
  const events = [];
  const store = C.createStore(Object.assign({ fs, dir, now: () => clock.now, onEvent: (name, counts) => events.push([name, counts]) }, opts || {}));
  const file = path.join(dir, C.FILE);
  const everything = () => fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n), 'latin1')).join('\n');
  return { dir, clock, events, store, file, everything };
}
const readCases = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).cases;

// ---------------------------------------------------------------------------
// What a case can hold
// ---------------------------------------------------------------------------

test('HOLDS: a name, a ticket number, free text or a sum cannot get into a case through the month, the type, the answers or the loss band', async (t) => {
  const s = makeStore(t);
  const tags = L.getCaseTags().case_tags;
  const channel = tags.channel.values[0].id;
  const attempts = [
    { ...GOOD, month: '2026-12 ' + MARK }, { ...GOOD, month: '2026-12\n' + MARK }, { ...GOOD, month: ['2026-12'] },
    { ...GOOD, typeId: MARK }, { ...GOOD, typeId: TYPE + ' ' + MARK }, { ...GOOD, typeId: '../../' + TYPE },
    { ...GOOD, lossBand: '1500' }, { ...GOOD, lossBand: 1500 }, { ...GOOD, lossBand: 'none ' + MARK }, { ...GOOD, lossBand: ['none', '1500'] },
    { ...GOOD, tags: { channel: MARK } }, { ...GOOD, tags: { channel: [channel, MARK] } }, { ...GOOD, tags: { note: MARK } },
    { ...GOOD, tags: { [MARK]: channel } }, { ...GOOD, tags: { channel: { toString: () => channel } } }, { ...GOOD, tags: [MARK] },
    { ...GOOD, tags: { hook: [tags.hook.values[0].id, 'ticket 48121'] } }, { ...GOOD, tags: { loss_band: '499 pounds' } },
    JSON.parse('{"month":"2026-12","typeId":"' + TYPE + '","lossBand":"none","tags":{"__proto__":{"channel":"' + MARK + '"}}}'),
    JSON.parse('{"month":"2026-12","typeId":"' + TYPE + '","lossBand":"none","tags":{"constructor":{"prototype":{"planted":"' + MARK + '"}}}}'),
  ];
  for (const input of attempts) {
    const r = await s.store.addCase(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.ok(!JSON.stringify(r).includes(MARK) && !/1500|48121|499/.test(JSON.stringify(r)), 'the reply repeats what was sent');
  }
  assert.equal(fs.existsSync(s.file), false, 'a refused case must write nothing');
  // Extra fields on a good case are dropped, and a "__proto__" key at the top level does no harm.
  const r = await s.store.addCase(JSON.parse('{"month":"2026-12","typeId":"' + TYPE + '","lossBand":"none","name":"' + MARK + '","ticket":48121,"amount":1499.5,'
    + '"notes":"' + MARK + ' rang at 3pm","__proto__":{"planted":"' + MARK + '"},"constructor":{"prototype":{"planted":1}}}'));
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.record).sort(), ['id', 'loss_band', 'month', 'tags', 'type', 'v']);
  assert.ok(!s.everything().includes(MARK) && !/48121|1499/.test(s.everything()));
  assert.equal({}.planted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'channel'), false);
  assert.ok(!JSON.stringify(s.events).includes(MARK));
});

test('HOLDS: the store path cannot be steered by anything in a case, and a relative folder is refused', async (t) => {
  const s = makeStore(t);
  const before = fs.readdirSync(path.dirname(s.dir)).length;
  assert.equal((await s.store.addCase(GOOD, { replaces: '../../escape' })).ok, true);
  assert.equal((await s.store.addCase(GOOD, { replaces: 'c-00000000/../../escape' })).ok, true);
  assert.deepEqual(fs.readdirSync(s.dir), [C.FILE]);
  assert.equal(fs.readdirSync(path.dirname(s.dir)).length, before, 'nothing was written beside the data folder');
  for (const dir of ['relative/folder', '..', '', '.', null, 42, () => '../up']) {
    const store = C.createStore({ fs, dir, now: () => NOW });
    const r = await store.addCase(GOOD);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'no-stick');
  }
});

test('FIXED: the library says a case holds "the month, the scam type id, tag ids and a loss band. Nothing else", but a saved case also holds a list of program names', async (t) => {
  assert.match(L.getCaseTags().case_rules[0], /Nothing else/);
  const s = makeStore(t, { tools: ['AnyDesk'] });
  const r = await s.store.addCase({ ...GOOD, tools: ['AnyDesk'] });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.record).sort(), ['id', 'loss_band', 'month', 'tags', 'type', 'v'], 'the record has a field the case rules do not allow');
});

test('FIXED: the tools allow-list is taken on trust: a line with a name, a house number and a sum is kept as a "tool name"', async (t) => {
  // Corrected in the fix round: the allow-list (C.toolAllowList) is gone, because the "tools" field is gone.
  // A case names the remote-control program through the fixed "remote_tool" tag only.
  const line = MARK + ' of 12 Test Lane paid 950';
  assert.equal(C.toolAllowList, undefined, 'there should be no allow-list of typed names any more');
  const s = makeStore(t, { tools: [line] });
  const r = await s.store.addCase({ ...GOOD, tools: [line] });
  assert.equal(r.ok, true);
  assert.ok(!s.everything().includes(MARK), 'the line reached the case file');
});

test('FIXED: a tools entry already in the file is never checked against the allow-list: it is counted, shown in the stats and written back', async (t) => {
  const s = makeStore(t, { tools: ['AnyDesk'] });
  await s.store.addCase({ ...GOOD, tools: ['AnyDesk'] });
  const j = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  j.cases.push({ id: 'c-0123456789ab', v: 1, month: '2026-11', type: TYPE, loss_band: 'none', tags: {}, tools: [MARK + ', 12 Test Lane, ZZ99'] });
  fs.writeFileSync(s.file, JSON.stringify(j));
  const stats = await s.store.stats();
  const shown = JSON.stringify(stats);       // corrected: the stats now list remote_tool tag ids, so look at all of it
  await s.store.addCase(GOOD);
  const kept = fs.readFileSync(s.file, 'utf8').includes(MARK);
  assert.ok(!shown.includes(MARK) && !kept, 'stats shows: ' + shown + '; still in the file after the next save: ' + kept);
});

// ---------------------------------------------------------------------------
// Damaged, huge and hostile files
// ---------------------------------------------------------------------------

test('HOLDS: a 10 MB file, a truncated file and a deeply nested file are never read as cases, never written over, and are moved aside on the next save', async (t) => {
  const big = '{"schema":"' + C.SCHEMA + '","cases":[' + Array(120000).fill('{"id":"c-00000000","v":1,"month":"2026-12","type":"' + TYPE + '","loss_band":"none","tags":{}}').join(',') + ']}';
  assert.ok(Buffer.byteLength(big) > 10 * 1024 * 1024);
  const good = '{"schema":"' + C.SCHEMA + '","cases":[{"id":"c-00000001","v":1,"month":"2026-12","type":"' + TYPE + '","loss_band":"none","tags":{}}]}';
  for (const [what, text] of [['10 MB', big], ['cut short', good.slice(0, good.length - 9)], ['nested', '['.repeat(200000)], ['empty', ''], ['wrong schema', good.replace('cases/1', 'cases/2')]]) {
    const s = makeStore(t);
    fs.writeFileSync(s.file, text);
    const stats = await s.store.stats();
    assert.equal(stats.ok, true, what);
    assert.equal(stats.corrupt, true, what);
    assert.equal(stats.total, 0, what);
    assert.equal((await s.store.prune()).ok, true, what);
    assert.equal(fs.readFileSync(s.file, 'utf8').length, text.length, what + ': reading must not change the file');
    const r = await s.store.addCase(GOOD);
    assert.equal(r.ok, true, what);
    assert.equal(r.count, 1, what);
    const aside = fs.readdirSync(s.dir).filter((n) => n.includes('.corrupt-'));
    assert.equal(aside.length, 1, what);
    assert.equal(fs.statSync(path.join(s.dir, aside[0])).size, Buffer.byteLength(text), what + ': the copy kept aside is the whole old file');
    assert.equal(readCases(s.file).length, 1, what);
  }
});

test('HOLDS: 300 cases saved at once through three stores on the same folder are all kept, each with its own id', async (t) => {
  const dir = tempDir(t);
  const stores = [0, 1, 2].map(() => C.createStore({ fs, dir, now: () => NOW }));
  const results = await Promise.all(Array.from({ length: 300 }, (_, i) => stores[i % 3].addCase(GOOD)));
  assert.ok(results.every((r) => r.ok));
  const saved = readCases(path.join(dir, C.FILE));
  assert.equal(saved.length, 300);
  assert.equal(new Set(saved.map((c) => c.id)).size, 300);
  assert.deepEqual(fs.readdirSync(dir), [C.FILE], 'no temp file left behind');
});

test('FIXED: two copies of cases.js loaded in one process (or two processes) do not share the write queue, and saves are lost', async (t) => {
  // The queue is a module-level variable. The app is single-instance today, so this only bites if the
  // file is ever written from a second process (a helper, a worker, a second copy of the module).
  const dir = tempDir(t);
  const file = require.resolve(path.join(DIR, 'cases.js'));
  const fresh = () => { delete require.cache[file]; return require(file); };
  const a = fresh().createStore({ fs, dir, now: () => NOW });
  const b = fresh().createStore({ fs, dir, now: () => NOW });
  t.after(() => { delete require.cache[file]; require(file); });
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? a : b).addCase(GOOD)));
  const okCount = results.filter((r) => r.ok).length;
  const saved = readCases(path.join(dir, C.FILE)).length;
  assert.equal(saved, okCount, okCount + ' saves reported success but only ' + saved + ' cases are in the file');
});

// ---------------------------------------------------------------------------
// Keeping time: 24 months
// ---------------------------------------------------------------------------

// Corrected in the fix round. This test first said "goes on 1 February 2028",
// which is the 25-month rule that the next test (rightly) calls a fault: the
// two could not both pass. The rule is now: a case from month M goes in month
// M + 24, so it is kept 23 to 24 months and never longer.
test('HOLDS: prune works to the month: a January 2026 case goes on 1 January 2028, not a minute before', async (t) => {
  const s = makeStore(t);
  s.clock.now = at('2026-01-15T12:00:00');
  assert.equal((await s.store.addCase({ ...GOOD, month: '2026-01' })).ok, true);
  s.clock.now = at('2027-12-31T23:59:00');
  assert.equal((await s.store.prune()).removed, 0);
  s.clock.now = at('2028-01-01T00:00:00');
  assert.equal((await s.store.prune()).removed, 1);
  assert.equal((await s.store.stats()).total, 0);
});

test('FIXED: "removed after 24 months" is really up to 25: a case from January 2026 is still on the stick on 31 January 2028', async (t) => {
  const s = makeStore(t);
  s.clock.now = at('2026-01-01T09:00:00');
  await s.store.addCase({ ...GOOD, month: '2026-01' });
  s.clock.now = at('2028-01-31T23:59:00');     // 25 months less a day after it was saved
  const r = await s.store.prune();
  assert.equal(r.removed, 1, 'a case saved on 1 January 2026 was kept on 31 January 2028');
});

test('FIXED: nothing removes old cases unless something calls prune(): 30 months on, stats() still counts them', async (t) => {
  const s = makeStore(t);
  await s.store.addCase(GOOD);
  s.clock.now = at('2029-06-20T12:00:00');
  await s.store.addCase({ ...GOOD, month: '2029-06' });    // saving does not age anything out either
  const stats = await s.store.stats();
  assert.equal(stats.total, 1, 'stats() counted ' + stats.total + ' cases; the first is 30 months old');
  assert.equal(stats.firstMonth, '2029-06');
});

test('FIXED: one prune on a PC whose clock is three years ahead empties the list and keeps no copy', async (t) => {
  // The stick runs on customers' PCs. A clock that is behind is refused; a clock that is ahead is believed.
  const s = makeStore(t);
  for (let i = 0; i < 5; i += 1) await s.store.addCase(GOOD);
  s.clock.now = at('2029-12-20T12:00:00');
  const r = await s.store.prune();
  const copies = fs.readdirSync(s.dir).filter((n) => n !== C.FILE);
  assert.ok(r.removed === 0 || copies.length > 0, r.removed + ' cases were removed for good, with no copy kept aside');
});

test('FIXED: a case dated in the future (saved while a clock was ahead) is counted as the latest month and is not aged out on time', async (t) => {
  const s = makeStore(t);
  s.clock.now = at('2031-05-10T12:00:00');                  // a customer's PC with the wrong year
  assert.equal((await s.store.addCase({ ...GOOD, month: '2031-05' })).ok, true);
  s.clock.now = NOW;                                         // back on a PC with the right date
  const stats = await s.store.stats();
  assert.ok(stats.lastMonth === null || stats.lastMonth <= '2027-01', 'stats() says the latest case is from ' + stats.lastMonth);
});

test('FIXED: a "Not on the list" note saved while the clock is before 2026 gets no month, so it is never aged out', async (t) => {
  const s = makeStore(t);
  s.clock.now = at('2019-03-01T12:00:00');                  // a flat clock battery
  assert.equal((await s.store.addSuggestion('fake parcel text with a QR code')).ok, true);
  s.clock.now = at('2035-03-01T12:00:00');
  await s.store.prune();
  const left = (await s.store.listSuggestions()).suggestions.length;
  assert.equal(left, 0, 'the note is still there nine years after the real date');
});

test('FIXED: the copy kept aside when a file is tidied holds every case, and prune() never ages it out', async (t) => {
  const s = makeStore(t);
  await s.store.addCase(GOOD);
  const j = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  j.cases.push({ id: 'not-a-case' });
  fs.writeFileSync(s.file, JSON.stringify(j));
  await s.store.addCase(GOOD);                                // copies the old file aside, then leaves the odd record out
  s.clock.now = at('2029-06-20T12:00:00');
  await s.store.prune();
  const old = fs.readdirSync(s.dir).filter((n) => n.includes('.corrupt-')).filter((n) => fs.readFileSync(path.join(s.dir, n), 'utf8').includes('"month":"2026-12"'));
  assert.deepEqual(old, [], 'case records from December 2026 are still on the stick in June 2029, in a copy kept aside');
});

test('FIXED: prune() writes unrecognised records back as they were, so a planted record with a name and no month stays for ever', async (t) => {
  const s = makeStore(t);
  await s.store.addCase(GOOD);
  const j = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  j.cases.push({ id: 'c-0123456789ab', customer: MARK, note: 'rang about ticket 48121' });
  fs.writeFileSync(s.file, JSON.stringify(j));
  s.clock.now = at('2029-06-20T12:00:00');
  const r = await s.store.prune();
  assert.equal(r.removed, 1);
  assert.ok(!fs.readFileSync(s.file, 'utf8').includes(MARK), 'after a prune that rewrote the file, the planted record is still in it');
});

// ---------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------

test('HOLDS: only fixed words, whole numbers and system error codes reach the log, whatever is sent', async (t) => {
  const s = makeStore(t, { tools: ['AnyDesk'] });
  await s.store.addCase({ ...GOOD, tools: ['AnyDesk', MARK], name: MARK });
  await s.store.addCase({ ...GOOD, typeId: MARK });
  await s.store.addSuggestion('fake parcel text');
  await s.store.addSuggestion(MARK + ' 07700 900123');
  await s.store.stats();
  fs.writeFileSync(s.file, MARK);
  await s.store.addCase(GOOD);
  await s.store.prune(at('2030-01-01T00:00:00'));
  assert.ok(s.events.length >= 5);
  for (const [name, counts] of s.events) {
    assert.match(name, /^[a-z]+(?:-[a-z]+)*$/);
    for (const [k, v] of Object.entries(counts)) {
      assert.ok(Number.isInteger(v) || (k === 'code' && /^[A-Z][A-Z0-9_]{1,24}$/.test(v)), name + '.' + k);
    }
  }
  const all = JSON.stringify(s.events);
  assert.ok(!all.includes(MARK) && !all.includes(TYPE) && !/AnyDesk|2026-12|07700|parcel/.test(all));
});

test('FIXED: a count in the log is whatever the caller makes it: the length of the tools list is logged, uncapped', async (t) => {
  const s = makeStore(t);
  const tools = [];
  tools.length = 1923549008;                                  // the shop phone number without its 0, as a length
  await s.store.addCase({ ...GOOD, tools });
  const biggest = Math.max(...s.events.flatMap(([, counts]) => Object.values(counts).filter(Number.isInteger)));
  assert.ok(biggest <= 100000, 'the log was handed the number ' + biggest);
});

// ---------------------------------------------------------------------------
// "Not on the list" notes
// ---------------------------------------------------------------------------

async function noteIsRefused(t, line) {
  const s = makeStore(t);
  const r = await s.store.addSuggestion(line);
  return r.ok === false;
}

test('HOLDS: a note with a plain phone number, email address, ticket number or postcode is refused', async (t) => {
  for (const line of [
    'rang from 07700 900123', 'rang from 07700-900-123', 'rang from 0 7 7 0 0 9 0 0 1 2 3', 'rang from \uFF10\uFF17\uFF17\uFF10\uFF10 900123',
    'email from desk@refund-desk.example', 'email from desk [at] refund-desk', 'email from desk\uFF20refund-desk',
    'ticket 48121', 'job #12', 'ref: 7', 'lives near ZZ99 9ZZ', 'lives near ZZ999ZZ', 'paid 1500 by transfer',
    'rang from 077\u200B00 900\u200B123',
  ]) assert.ok(await noteIsRefused(t, line), JSON.stringify(line));
});

test('FIXED: a note keeps an exact sum of money', async (t) => {
  const kept = [];
  for (const line of ['She paid 950 pounds to a fake engineer', 'Lost 1,500 to a roofer', 'Paid \u00A3950 by card', 'paid 2.5k in vouchers']) {
    if (!(await noteIsRefused(t, line))) kept.push(line);
  }
  assert.deepEqual(kept, []);
});

test('FIXED: a note keeps an email address written with the word "at"', async (t) => {
  const kept = [];
  for (const line of ['caller gave a.example at btinternet.com', 'email came from A.EXAMPLE AT GMAIL.COM', 'reply went to a.example(a)refund-desk.example']) {
    if (!(await noteIsRefused(t, line))) kept.push(line);
  }
  assert.deepEqual(kept, []);
});

test('FIXED: a note keeps a phone number when letters, invisible characters or other digits break it up', async (t) => {
  const kept = [];
  for (const line of [
    'number was 077 then 009 then 001 then 23',
    'number was 077x009x001x23',
    'number was 077\uFE0F009\uFE0F001\uFE0F23',               // variation selectors: invisible, and not on the strip list
    'number was \u0660\u0667\u0667\u0660\u0660 \u0669\u0660\u0660\u0661\u0662\u0663',   // Arabic-Indic digits: NFKC leaves them alone
  ]) {
    if (!(await noteIsRefused(t, line))) kept.push(JSON.stringify(line));
  }
  assert.deepEqual(kept, []);
});

test('FIXED: a note keeps a postcode written with a hyphen or a dot, and a short ticket number without the word "ticket"', async (t) => {
  const kept = [];
  for (const line of ['customer in ZZ99-9ZZ', 'customer in ZZ99.9ZZ', 'tkt 123 fake renewal', 'Syncro 884 fake renewal']) {
    if (!(await noteIsRefused(t, line))) kept.push(line);
  }
  assert.deepEqual(kept, []);
});
