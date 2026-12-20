'use strict';

// Tests for scam case records (src/main/scam/library/cases.js).
// Run:  node --test test/scam-library/
//
// Everything here is synthetic. "ZZMARK" stands in for a customer's name or
// any other text that must never reach the stick, and the phone numbers are
// from the range Ofcom keeps for drama (07700 900xxx). Each test works in its
// own temp folder, which is removed afterwards.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'library');
const cases = require(path.join(DIR, 'cases.js'));
const lib = require(path.join(DIR, 'library.js'));

const MARK = 'ZZMARK';
// Program names as the PC check would report them. Since the review's fix round a case holds no program
// names at all (only the library's remote_tool tag), so these are only ever sent to show they are dropped.
const TOOLS = ['AnyDesk', 'UltraViewer', 'TeamViewer', 'Supremo', 'GoTo Resolve (GoToAssist)'];
// Local time, mid-month, so the month does not depend on the time zone.
const at = (y, m, d) => new Date(y, m - 1, d || 15, 12).getTime();
const NOW = at(2026, 12, 20);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-scam-cases-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A store on a temp folder, with every event it reports kept in `events`.
function setup(t, extra) {
  const dir = (extra && extra.dir) || tempDir(t);
  const events = [];
  const opts = Object.assign({ fs, dir, now: () => NOW, onEvent: (name, counts) => events.push([name, counts]) }, extra || {});
  return { dir, events, store: cases.createStore(opts), file: path.join(dir, cases.FILE), sfile: path.join(dir, cases.SUGGESTIONS_FILE) };
}
const good = (over) => Object.assign({
  month: '2026-12', typeId: 'fake-support-number', lossBand: '100-to-500',
  tags: { channel: 'search-result', pretended_to_be: 'device-maker', hook: 'customer-wanted-help', asked_for: ['remote-access', 'card-payment'], payment_method: 'debit-card', remote_tool: 'ultraviewer', outcome: 'money-lost-claim-open' },
}, over || {});
const readCases = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
// Everything in a folder, as one string (names and contents).
function everything(dir) {
  let out = '';
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    out += '\n' + name + '\n';
    if (fs.lstatSync(full).isFile()) out += fs.readFileSync(full, 'utf8');
  }
  return out;
}
// An fs like node's fs.promises, with some calls replaced.
function fsWith(over) {
  const p = {};
  for (const k of ['readFile', 'writeFile', 'rename', 'lstat', 'mkdir', 'rm', 'copyFile', 'readdir']) p[k] = (...a) => fs.promises[k](...a);
  return Object.assign(p, over);
}
const fsError = (code) => Object.assign(new Error(code + ': made up for the test, ' + MARK), { code });

// The closed set of strings a case file may hold.
const tagLists = lib.getCaseTags();
const ALL_LISTS = Object.assign({}, tagLists.case_tags, tagLists.optional_case_tags);
const TYPE_IDS = new Set(lib.listTypes().map((x) => x.id));
function assertOnlyLibraryIds(db) {
  assert.deepEqual(Object.keys(db).sort(), ['cases', 'schema']);
  assert.equal(db.schema, cases.SCHEMA);
  for (const c of db.cases) {
    for (const k of Object.keys(c)) assert.ok(['id', 'v', 'month', 'type', 'loss_band', 'tags'].includes(k), 'unexpected field ' + k);
    assert.match(c.id, cases.CASE_ID_RE);
    assert.equal(c.v, 1);
    assert.match(c.month, /^\d{4}-(0[1-9]|1[0-2])$/);
    assert.ok(TYPE_IDS.has(c.type));
    assert.ok(ALL_LISTS.loss_band.values.some((v) => v.id === c.loss_band));
    for (const k of Object.keys(c.tags)) {
      assert.ok(Object.prototype.hasOwnProperty.call(ALL_LISTS, k) && k !== 'loss_band', 'unexpected tag ' + k);
      const ids = ALL_LISTS[k].values.map((v) => v.id);
      if (ALL_LISTS[k].pick === 'many') { assert.ok(Array.isArray(c.tags[k]) && c.tags[k].length > 0); for (const v of c.tags[k]) assert.ok(ids.includes(v)); }
      else assert.ok(typeof c.tags[k] === 'string' && ids.includes(c.tags[k]));
    }
  }
}

// ---------------------------------------------------------------------------
// Months
// ---------------------------------------------------------------------------
test('months: monthOf, monthLabel, monthStart, isMonth', () => {
  assert.equal(cases.monthOf(at(2026, 12, 20)), '2026-12');
  assert.equal(cases.monthOf(new Date(2027, 0, 3, 12)), '2027-01');
  assert.equal(cases.monthOf(NaN), '');
  assert.equal(cases.monthOf('not a time'), '');
  assert.equal(cases.monthLabel('2026-10'), 'Oct 2026');
  assert.equal(cases.monthLabel('2026-13'), '');
  assert.equal(cases.monthLabel(null), '');
  for (const ok of ['2026-01', '2026-12', '2031-07']) assert.equal(cases.isMonth(ok), true);
  for (const bad of ['2026-00', '2026-13', '2026-1', '26-12', '2026-12-01', ' 2026-12', '2026-12 ', 202612, null, ['2026-12'], '２０２６-12']) assert.equal(cases.isMonth(bad), false);
  // The first moment of the month: the date a case is aged from, so it is never kept longer than 24 months.
  assert.equal(cases.monthStart('2026-11'), new Date(2026, 10, 1).getTime());
  assert.equal(cases.monthStart('2026-12'), new Date(2026, 11, 1).getTime());
  assert.ok(Number.isNaN(cases.monthStart('2026-13')));
  assert.equal(cases.monthEnd, undefined, 'the old "end of the month" date kept a case up to a month too long');
});

// ---------------------------------------------------------------------------
// Saving a case
// ---------------------------------------------------------------------------
test('addCase saves one case holding only library ids and the month', async (t) => {
  const { store, file, events } = setup(t);
  const r = await store.addCase(good());
  assert.equal(r.ok, true);
  assert.match(r.id, cases.CASE_ID_RE);
  assert.equal(r.count, 1);
  assert.equal(r.replaced, false);
  assert.equal(r.corrupt, false);
  assert.equal(r.keptAside, false);
  assert.equal(r.ignored, 0);
  assert.equal(r.aged, 0);
  assert.equal('toolsDropped' in r, false);
  const db = readCases(file);
  assertOnlyLibraryIds(db);
  assert.deepEqual(db.cases, [{
    id: r.id, v: 1, month: '2026-12', type: 'fake-support-number', loss_band: '100-to-500',
    tags: { channel: 'search-result', pretended_to_be: 'device-maker', hook: 'customer-wanted-help', asked_for: ['remote-access', 'card-payment'], payment_method: 'debit-card', remote_tool: 'ultraviewer', outcome: 'money-lost-claim-open' },
  }]);
  assert.deepEqual(r.record, db.cases[0]);
  assert.deepEqual(events, [['case-saved', { cases: 1, capped: 0, invalid: 0, ignored: 0, aged: 0 }]]);
  // Only the two data files this module owns are ever made.
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [cases.FILE]);
});

test('addCase appends: earlier cases are kept as they were', async (t) => {
  const { store, file } = setup(t);
  const a = await store.addCase(good());
  const before = readCases(file).cases[0];
  const b = await store.addCase(good({ typeId: 'romance-scam', month: '2026-11', lossBand: 'over-5000', tags: {}, tools: [] }));
  assert.equal(b.ok, true);
  assert.equal(b.count, 2);
  assert.notEqual(a.id, b.id);
  const db = readCases(file);
  assert.deepEqual(db.cases[0], before);
  assert.deepEqual(db.cases[1], { id: b.id, v: 1, month: '2026-11', type: 'romance-scam', loss_band: 'over-5000', tags: {} });
});

test('addCase: answers are stored in the library order, once each; a single value may come as a list of one', async (t) => {
  const { store, file } = setup(t);
  const r = await store.addCase(good({ tags: { channel: ['cold-call'], asked_for: ['gift-cards', 'remote-access', 'gift-cards'], reported_to: 'bank', tricks_used: [], found_on_pc: '', outcome: null } }));
  assert.equal(r.ok, true);
  assert.deepEqual(readCases(file).cases[0].tags, { channel: 'cold-call', asked_for: ['remote-access', 'gift-cards'], reported_to: ['bank'] });
});

test('addCase: the loss band may come in tags instead, but two different bands are refused', async (t) => {
  const { store, file } = setup(t);
  const a = await store.addCase(good({ lossBand: undefined, tags: { loss_band: 'under-100' } }));
  assert.equal(a.ok, true);
  assert.equal(readCases(file).cases[0].loss_band, 'under-100');
  assert.equal('loss_band' in readCases(file).cases[0].tags, false);
  const b = await store.addCase(good({ lossBand: 'none', tags: { loss_band: 'none' } }));
  assert.equal(b.ok, true);
  const c = await store.addCase(good({ lossBand: 'none', tags: { loss_band: 'over-5000' } }));
  assert.equal(c.ok, false);
  assert.equal(c.code, 'loss');
  const d = await store.addCase(good({ lossBand: undefined }));
  assert.equal(d.ok, false);
  assert.equal(d.code, 'loss');
  assert.equal(readCases(file).cases.length, 2);
});

test('addCase: every type and every tag value in the library can be saved', async (t) => {
  const { store, file } = setup(t);
  let n = 0;
  for (const type of lib.listTypes()) {
    const tags = {};
    for (const key of Object.keys(ALL_LISTS)) {
      if (key === 'loss_band') continue;
      const ids = ALL_LISTS[key].values.map((v) => v.id);
      tags[key] = ALL_LISTS[key].pick === 'many' ? ids : ids[n % ids.length];
    }
    const bands = ALL_LISTS.loss_band.values.map((v) => v.id);
    const r = await store.addCase({ month: '2026-12', typeId: type.id, lossBand: bands[n % bands.length], tags });
    assert.equal(r.ok, true, type.id + ': ' + r.error);
    n++;
  }
  const db = readCases(file);
  assert.equal(db.cases.length, lib.listTypes().length);
  assertOnlyLibraryIds(db);
});

test('addCase: a type\'s default tags are suggestions; where they list two answers to a pick-one question the technician must choose', async (t) => {
  const { store } = setup(t);
  const type = lib.getType('romance-scam');
  assert.ok(type.default_tags.channel.length > 1, 'this test needs a type with two suggested channels');
  const r = await store.addCase({ month: '2026-12', typeId: type.id, lossBand: 'over-5000', tags: type.default_tags });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'tag');
  assert.equal(r.question, ALL_LISTS.channel.label);
});

test('addCase: replaces keeps the same id, so a job opened again is not counted twice', async (t) => {
  const { store, file } = setup(t);
  const a = await store.addCase(good());
  await store.addCase(good({ typeId: 'romance-scam' }));
  const b = await store.addCase(good({ lossBand: 'over-5000' }), { replaces: a.id });
  assert.equal(b.ok, true);
  assert.equal(b.id, a.id);
  assert.equal(b.replaced, true);
  assert.equal(b.count, 2);
  const db = readCases(file);
  assert.equal(db.cases[0].id, a.id);
  assert.equal(db.cases[0].loss_band, 'over-5000');
  // An id that is not there, or is not an id at all, just adds a case.
  const c = await store.addCase(good(), { replaces: 'c-00000000' });
  assert.equal(c.replaced, false);
  const d = await store.addCase(good(), { replaces: MARK });
  assert.equal(d.replaced, false);
  assert.equal(readCases(file).cases.length, 4);
  assert.ok(!everything(path.dirname(file)).includes(MARK));
});

test('addCase: the month must be a real, recent YYYY-MM', async (t) => {
  const { store, file } = setup(t);
  const tryMonth = async (month) => store.addCase(good({ month }));
  for (const month of ['2026-12-15', '2026-13', '2026-00', '26-12', 'December 2026', ' 2026-12', '2026-12 ', '2026-12 ' + MARK, '', null, undefined, 202612, ['2026-12'], { toString: () => '2026-12' }, new String('2026-12'), '２０２６-１２']) {
    const r = await tryMonth(month);
    assert.equal(r.ok, false, 'month ' + JSON.stringify(month));
    assert.equal(r.code, 'month');
  }
  assert.equal((await tryMonth('2025-12')).code, 'month-early');
  assert.equal((await tryMonth('2027-02')).code, 'month-future');
  // One month ahead is allowed (a caller that worked the month out in UTC).
  assert.equal((await tryMonth('2027-01')).ok, true);
  assert.equal((await tryMonth('2026-01')).ok, true);
  assert.equal(readCases(file).cases.length, 2);

  // 23 months back is still kept; a month 24 back would be removed at once (a case from June 2026 goes on 1 June 2028).
  const later = setup(t, { now: () => at(2028, 6, 10) });
  assert.equal((await later.store.addCase(good({ month: '2026-07' }))).ok, true);
  for (const month of ['2026-06', '2026-05']) {
    const old = await later.store.addCase(good({ month }));
    assert.equal(old.ok, false, month);
    assert.equal(old.code, 'month-old');
  }
});

test('addCase: a PC whose clock is years behind cannot date a case', async (t) => {
  const { store, file } = setup(t, { now: () => at(2015, 3, 1) });
  const a = await store.addCase(good({ month: '2015-03' }));
  assert.equal(a.code, 'month-early');
  const b = await store.addCase(good({ month: '2026-12' }));
  assert.equal(b.code, 'month-future');
  assert.match(b.error, /date and time on this PC/);
  assert.equal(fs.existsSync(file), false);
});

// ---------------------------------------------------------------------------
// Attacks: nothing but ids, a month and allow-listed names can get in
// ---------------------------------------------------------------------------
// A tags object with a real own property called __proto__, as JSON from the
// page could carry.
const protoTags = JSON.parse('{"__proto__": {"channel": "cold-call"}, "channel": "cold-call"}');
const thrower = () => { throw new Error(MARK); };

const REFUSED = [
  ['no input', undefined],
  ['null', null],
  ['a string', MARK],
  ['an array', [good()]],
  ['a number', 42],
  ['fields only on the prototype', Object.create(good())],
  ['a getter that throws', Object.defineProperty({}, 'month', { enumerable: true, get: thrower })],
  ['a proxy that throws', new Proxy({}, { get: thrower, has: thrower, ownKeys: thrower, getOwnPropertyDescriptor: thrower })],
  ['unknown type', good({ typeId: MARK })],
  ['type that is a property of every object', good({ typeId: '__proto__' })],
  ['type "constructor"', good({ typeId: 'constructor' })],
  ['type "toString"', good({ typeId: 'toString' })],
  ['type as a list', good({ typeId: ['fake-support-number'] })],
  ['type as an object that prints as a real id', good({ typeId: { toString: () => 'fake-support-number' } })],
  ['type as a String object', good({ typeId: new String('fake-support-number') })],
  ['type with text after it', good({ typeId: 'fake-support-number ' + MARK })],
  ['type in capitals', good({ typeId: 'FAKE-SUPPORT-NUMBER' })],
  ['a group id as the type', good({ typeId: 'rang-me' })],
  ['loss as a figure', good({ lossBand: '1500' })],
  ['loss as a number', good({ lossBand: 1500 })],
  ['loss as pounds', good({ lossBand: '£1,500' })],
  ['loss as a band with a sum after it', good({ lossBand: '100-to-500 (it was 499)' })],
  ['loss as free text', good({ lossBand: MARK })],
  ['loss as an object', good({ lossBand: { id: '100-to-500', note: MARK } })],
  ['loss as a list', good({ lossBand: ['100-to-500'] })],
  ['loss band from the draft that the library does not have', good({ lossBand: '100-499' })],
  ['tags as a string', good({ tags: MARK })],
  ['tags as a list', good({ tags: [MARK] })],
  ['an unknown tag', good({ tags: { customer_name: MARK } })],
  ['an unknown tag beside good ones', good({ tags: { channel: 'cold-call', notes: MARK } })],
  ['a tag called __proto__', good({ tags: protoTags })],
  ['a tag called constructor', good({ tags: { constructor: 'cold-call' } })],
  ['free text as an answer', good({ tags: { channel: MARK } })],
  ['an answer from another question', good({ tags: { channel: 'debit-card' } })],
  ['an answer with text after it', good({ tags: { channel: 'cold-call ' + MARK } })],
  ['an object as an answer', good({ tags: { channel: { id: 'cold-call', note: MARK } } })],
  ['a number as an answer', good({ tags: { channel: 7 } })],
  ['two answers to a pick-one question', good({ tags: { channel: ['cold-call', 'text'] } })],
  ['free text among the ticked answers', good({ tags: { asked_for: ['remote-access', MARK] } })],
  ['a list inside the ticked answers', good({ tags: { asked_for: [['remote-access']] } })],
  ['an object among the ticked answers', good({ tags: { asked_for: [{ id: 'remote-access', name: MARK }] } })],
  ['far too many ticked answers', good({ tags: { asked_for: new Array(500).fill('remote-access') } })],
];

test('attack: every malformed case is refused, nothing is written, and nothing sent is echoed back or logged', async (t) => {
  const { store, dir, events } = setup(t);
  for (const [what, input] of REFUSED) {
    const r = await store.addCase(input);
    assert.equal(r.ok, false, what + ' should be refused');
    assert.equal(typeof r.error, 'string', what);
    assert.ok(r.error.length > 20, what);
    assert.ok(!JSON.stringify(r).includes(MARK), what + ': the reply must not repeat what was sent');
    assert.ok(!/1500|499/.test(JSON.stringify(r)), what + ': the reply must not repeat a sum');
  }
  assert.deepEqual(fs.readdirSync(dir), [], 'no file was made');
  assert.equal(events.length, REFUSED.length);
  for (const [name, counts] of events) {
    assert.equal(name, 'case-refused');
    assert.deepEqual(counts, {});
  }
});

test('attack: extra fields on a good case are left out, and only counted', async (t) => {
  const { store, dir, file, events } = setup(t);
  const input = good({
    name: 'Mrs ' + MARK, customer: { name: MARK, phone: '07700 900123' }, ticket: 48123, ticketNumber: '48123', ticketId: 48123,
    notes: MARK + ' said she lost 1,499 pounds', amount: 1499, sum: '£1,499.00', email: 'zzmark@example.invalid', address: '1 ' + MARK + ' Road',
    id: 'c-' + MARK, v: 99, type: MARK, loss_band: '1499', day: '2026-12-15', date: '2026-12-15T10:00:00Z', source: MARK, backed_member: true,
    __proto__: { inherited: MARK },
  });
  const r = await store.addCase(input);
  assert.equal(r.ok, true);
  assert.equal(r.ignored, 18);
  // "tools" is one more field that is not part of a case now, in whatever shape it is sent.
  for (const tools of [['AnyDesk'], 'AnyDesk, ' + MARK, { 0: 'AnyDesk', note: MARK }, new Array(5000).fill(MARK)]) {
    const withTools = await store.addCase(good({ tools }));
    assert.equal(withTools.ok, true);
    assert.equal(withTools.ignored, 1);
    assert.equal('tools' in withTools.record, false);
  }
  const all = everything(dir);
  for (const bad of [MARK, '07700', '900123', '48123', '1499', '1,499', 'example.invalid', '2026-12-15', 'Road', 'backed_member', 'source']) assert.ok(!all.includes(bad), bad + ' reached the stick');
  assertOnlyLibraryIds(readCases(file));
  assert.ok(!JSON.stringify(r).includes(MARK));
  assert.ok(!JSON.stringify(events).includes(MARK));
  for (const c of readCases(file).cases) assert.deepEqual(Object.keys(c), ['id', 'v', 'month', 'type', 'loss_band', 'tags']);
});

test('attack: no program name is kept, whatever is sent and whatever allow-list is passed', async (t) => {
  // The review found that a "tool name" could carry a name, a house number and a sum, because the allow-list
  // was taken on trust. A case now holds the library's remote_tool tag and nothing typed or passed in.
  const sent = ['anydesk', '  ULTRAVIEWER ', 'AnyDesk', 'Mrs ' + MARK, 'AnyDesk ' + MARK, 'AnyDesk (id 987 654 321)', 'C:\\Users\\' + MARK + '\\AnyDesk.exe',
    { name: 'AnyDesk' }, ['AnyDesk'], 7, null, 'zzmark@example.invalid', 'goto resolve (gotoassist)', 'TeamViewer\u0000' + MARK];
  for (const extra of [{}, { tools: TOOLS }, { tools: () => sent }, { tools: thrower }]) {
    const { store, dir, file } = setup(t, extra);
    const r = await store.addCase(good({ tools: sent }));
    assert.equal(r.ok, true);
    assert.equal(r.ignored, 1);
    assert.equal('tools' in readCases(file).cases[0], false);
    assert.equal(readCases(file).cases[0].tags.remote_tool, 'ultraviewer', 'the library tag is what records the program');
    assert.ok(!everything(dir).includes(MARK));
    assert.ok(!/987|example\.invalid|Users|AnyDesk/.test(everything(dir)));
  }
  assert.equal(cases.toolAllowList, undefined);
  assert.equal(cases.MAX_TOOLS, undefined);
});

test('attack: the clock or the folder throwing does not escape, and nothing is saved', async (t) => {
  const b = setup(t, { now: thrower });
  for (const call of [() => b.store.addCase(good()), () => b.store.addSuggestion('A new kind of scam'), () => b.store.prune()]) {
    const res = await call();
    assert.equal(res.ok, false);
    assert.ok(!JSON.stringify(res).includes(MARK));
  }
  assert.deepEqual(fs.readdirSync(b.dir), []);
  // Counting does not need the clock.
  assert.equal((await b.store.stats()).ok, true);
  const c = { store: cases.createStore({ fs, dir: thrower, now: () => NOW }) };
  for (const call of [() => c.store.addCase(good()), () => c.store.addSuggestion('A new kind of scam'), () => c.store.stats(), () => c.store.prune(), () => c.store.listSuggestions(), () => c.store.removeSuggestion('s-00000000')]) {
    const res = await call();
    assert.equal(res.ok, false);
    assert.ok(!JSON.stringify(res).includes(MARK));
  }
});

test('attack: a case file edited by hand is not trusted: odd records are not counted and are not written back', async (t) => {
  const { store, file, dir } = setup(t);
  const ok1 = { id: 'c-0000000a', v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: { channel: 'social-media' } };
  const planted = [
    ok1,
    { id: 'c-0000000b', v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: {}, name: MARK, ticket: 48123 }, // extra fields: kept, without them
    { id: 'c-0000000c', v: 1, month: '2026-10', type: MARK, loss_band: 'over-5000', tags: {} },
    { id: 'c-0000000d', v: 1, month: '2026-10-15', type: 'romance-scam', loss_band: 'over-5000', tags: {} },
    { id: 'c-0000000e', v: 1, month: '2026-10', type: 'romance-scam', loss_band: '1500', tags: {} },
    { id: 'c-0000000f', v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: { channel: MARK } },
    { id: 'c-00000010', v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: { note: MARK } },
    { id: 'c-00000011', v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: { asked_for: 'remote-access' } },
    { id: MARK, v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: {} },
    { id: 'c-0000000a', v: 1, month: '2026-11', type: 'courier-fraud', loss_band: 'none', tags: {} }, // the same id twice
    { id: 'c-00000012', v: 2, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: {} },
    { id: 'c-00000013', v: 1, month: '2026-10', type: 'romance-scam', loss_band: 'over-5000', tags: {}, tools: ['Supremo', 'Job 48123', MARK + '@example.invalid', 7] },
    MARK, null, 7, [ok1],
  ];
  const original = JSON.stringify({ schema: cases.SCHEMA, cases: planted, extra: MARK });
  fs.writeFileSync(file, original);

  const s = await store.stats();
  assert.equal(s.ok, true);
  assert.equal(s.total, 3);
  assert.equal(s.invalid, 13);
  assert.equal(s.types['romance-scam'].count, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'reading the counts changes nothing');

  const r = await store.addCase(good());
  assert.equal(r.ok, true);
  assert.equal(r.invalid, 13);
  assert.equal(r.keptAside, true);
  assert.equal(r.corrupt, false);
  assert.equal(r.count, 4);
  const db = readCases(file);
  assertOnlyLibraryIds(db);
  assert.deepEqual(db.cases.map((c) => c.id), ['c-0000000a', 'c-0000000b', 'c-00000013', r.id]);
  assert.deepEqual(db.cases[0], ok1);
  assert.equal('tools' in db.cases[2], false, 'a "tools" list saved by an earlier build is left behind when the file is next written');
  assert.ok(!/Supremo|48123/.test(fs.readFileSync(file, 'utf8')));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(MARK));
  // The file as it was is kept beside it, not lost.
  const copies = fs.readdirSync(dir).filter((n) => /^scam-cases\.json\.corrupt-\d{10,16}\.bak$/.test(n));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), original);
});

// ---------------------------------------------------------------------------
// Missing, damaged and unreadable files
// ---------------------------------------------------------------------------
test('missing file: stats gives zeros for every type and group, with a flag, and makes no file', async (t) => {
  const { store, dir } = setup(t);
  const s = await store.stats();
  assert.equal(s.ok, true);
  assert.equal(s.missing, true);
  assert.equal(s.corrupt, false);
  assert.equal(s.total, 0);
  assert.equal(s.firstMonth, null);
  assert.deepEqual(Object.keys(s.types).sort(), [...TYPE_IDS].sort());
  assert.deepEqual(Object.keys(s.groups), lib.getGroups().map((g) => g.id));
  for (const id of Object.keys(s.types)) assert.deepEqual(s.types[id], { count: 0, firstMonth: null, lastMonth: null, tools: [], lossBand: null, lossBands: {} });
  for (const id of Object.keys(s.groups)) assert.deepEqual(s.groups[id], { count: 0, firstMonth: null, lastMonth: null });
  assert.deepEqual(fs.readdirSync(dir), []);
  const p = await store.prune();
  assert.deepEqual(p, { ok: true, clock: true, corrupt: false, removed: 0, suggestionsRemoved: 0, dropped: 0, putBack: 0, copiesRemoved: 0 });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('missing folder: the data folder is made when the first case is saved', async (t) => {
  const base = tempDir(t);
  const dir = path.join(base, 'not', 'there', 'yet');
  const { store, file } = setup(t, { dir });
  assert.equal((await store.stats()).missing, true);
  assert.equal((await store.addCase(good())).ok, true);
  assert.equal(readCases(file).cases.length, 1);
});

const DAMAGED = [
  ['not JSON', '{"schema":"tm-scam-cases/1","cases":[{"id":"c-0000000a"'],
  ['empty', ''],
  ['a list at the top', '[]'],
  ['a word', 'null'],
  ['another schema', JSON.stringify({ schema: 'tm-scam-cases/2', cases: [] })],
  ['no schema', JSON.stringify({ cases: [] })],
  ['cases is not a list', JSON.stringify({ schema: 'tm-scam-cases/1', cases: { a: 1 } })],
  ['binary', '\u0000\u0001\u0002' + MARK],
];

test('damaged file: stats gives zeros and a flag and leaves the file alone; nothing throws', async (t) => {
  for (const [what, text] of DAMAGED) {
    const { store, file, dir } = setup(t);
    fs.writeFileSync(file, text);
    const s = await store.stats();
    assert.equal(s.ok, true, what);
    assert.equal(s.corrupt, true, what);
    assert.equal(s.missing, false, what);
    assert.equal(s.total, 0, what);
    assert.equal(Object.keys(s.types).length, TYPE_IDS.size, what);
    const p = await store.prune();
    assert.equal(p.ok, true, what);
    assert.equal(p.corrupt, true, what);
    assert.equal(p.removed, 0, what);
    assert.equal(fs.readFileSync(file, 'utf8'), text, what + ': left exactly as it was');
    assert.deepEqual(fs.readdirSync(dir), [cases.FILE], what + ': no copy made just by looking');
  }
});

test('damaged file: saving a case moves it aside under a name the app knows, then starts a new list', async (t) => {
  for (const [what, text] of DAMAGED) {
    const { store, file, dir, events } = setup(t);
    fs.writeFileSync(file, text);
    const r = await store.addCase(good());
    assert.equal(r.ok, true, what);
    assert.equal(r.corrupt, true, what);
    assert.equal(r.keptAside, true, what);
    assert.equal(r.count, 1, what);
    const names = fs.readdirSync(dir).sort();
    assert.equal(names.length, 2, what);
    assert.equal(names[0], cases.FILE);
    assert.equal(names[1], cases.FILE + '.corrupt-' + NOW + '.bak', what);
    assert.equal(fs.readFileSync(path.join(dir, names[1]), 'utf8'), text, what + ': the damaged file is kept whole');
    assertOnlyLibraryIds(readCases(file));
    assert.deepEqual(events.map((e) => e[0]), ['kept-aside', 'case-saved'], what);
    // The next look is clean again.
    const s = await store.stats();
    assert.equal(s.corrupt, false, what);
    assert.equal(s.total, 1, what);
  }
});

test('damaged file: a second damaged file gets its own copy, never overwriting the first', async (t) => {
  const { store, file, dir } = setup(t);
  fs.writeFileSync(file, 'first ' + MARK);
  assert.equal((await store.addCase(good())).ok, true);
  fs.writeFileSync(file, 'second ' + MARK);
  assert.equal((await store.addCase(good())).ok, true);
  const copies = fs.readdirSync(dir).filter((n) => n.includes('.corrupt-')).sort();
  assert.deepEqual(copies, [cases.FILE + '.corrupt-' + NOW + '.bak', cases.FILE + '.corrupt-' + (NOW + 1) + '.bak']);
  assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), 'first ' + MARK);
  assert.equal(fs.readFileSync(path.join(dir, copies[1]), 'utf8'), 'second ' + MARK);
});

test('damaged file: when it cannot be moved aside it is not written over, and the case is refused', async (t) => {
  const dir = tempDir(t);
  const io = fsWith({ rename: (from, to) => (String(to).includes('.corrupt-') ? Promise.reject(fsError('EPERM')) : fs.promises.rename(from, to)) });
  const { store, file } = setup(t, { dir, fs: io });
  fs.writeFileSync(file, 'damaged');
  const r = await store.addCase(good());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'aside');
  assert.ok(!JSON.stringify(r).includes(MARK));
  assert.equal(fs.readFileSync(file, 'utf8'), 'damaged');
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);
});

test('a file that is too big to be a case list is treated as damaged, not read', async (t) => {
  const dir = tempDir(t);
  let reads = 0;
  const io = fsWith({
    lstat: async (p) => { const st = await fs.promises.lstat(p); return String(p).endsWith(cases.FILE) ? { isFile: () => true, isSymbolicLink: () => false, size: 64 * 1024 * 1024 } : st; },
    readFile: (...a) => { reads++; return fs.promises.readFile(...a); },
  });
  const { store, file } = setup(t, { dir, fs: io });
  fs.writeFileSync(file, JSON.stringify({ schema: cases.SCHEMA, cases: [] }));
  const s = await store.stats();
  assert.equal(s.corrupt, true);
  assert.equal(reads, 0);
});

test('unreadable file (the stick pulled out): nothing throws, and it is never written over', async (t) => {
  const dir = tempDir(t);
  const io = fsWith({ readFile: () => Promise.reject(fsError('EIO')) });
  const { store, file, events } = setup(t, { dir, fs: io });
  const text = JSON.stringify({ schema: cases.SCHEMA, cases: [] });
  fs.writeFileSync(file, text);
  const s = await store.stats();
  assert.equal(s.ok, false);
  assert.equal(s.code, 'unreadable');
  assert.equal(s.total, 0);
  assert.equal(Object.keys(s.types).length, TYPE_IDS.size);
  const r = await store.addCase(good());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unreadable');
  const p = await store.prune(at(2030, 1));
  assert.equal(p.ok, false);
  assert.equal(p.removed, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);
  for (const x of [s, r, p]) assert.ok(!JSON.stringify(x).includes(MARK), 'an error message from the system is never passed on');
  assert.ok(!JSON.stringify(events).includes(MARK));
  assert.ok(events.some(([, counts]) => counts.code === 'EIO'));

  // lstat failing with something other than "not there" is the same.
  const io2 = fsWith({ lstat: () => Promise.reject(fsError('EACCES')) });
  const other = setup(t, { fs: io2 });
  assert.equal((await other.store.addCase(good())).code, 'unreadable');
  assert.equal((await other.store.stats()).ok, false);
});

test('a link or a folder where the file should be is never followed, read or replaced', async (t) => {
  const { store, file, dir } = setup(t);
  const outside = path.join(tempDir(t), 'elsewhere.json');
  const text = JSON.stringify({ schema: cases.SCHEMA, cases: [] });
  fs.writeFileSync(outside, text);
  fs.symlinkSync(outside, file);
  const r = await store.addCase(good());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'blocked');
  const s = await store.stats();
  assert.equal(s.ok, false);
  assert.equal(s.total, 0);
  assert.equal(fs.readFileSync(outside, 'utf8'), text, 'the file the link points at is untouched');
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);

  const b = setup(t);
  fs.mkdirSync(b.file);
  assert.equal((await b.store.addCase(good())).code, 'blocked');
  assert.equal((await b.store.stats()).ok, false);
  assert.equal(fs.lstatSync(b.file).isDirectory(), true);
});

// ---------------------------------------------------------------------------
// Atomic writes
// ---------------------------------------------------------------------------
test('writes go to a temp file first and are renamed over the list', async (t) => {
  const dir = tempDir(t);
  const calls = [];
  const io = fsWith({
    writeFile: (p, ...rest) => { calls.push(['write', path.basename(p)]); return fs.promises.writeFile(p, ...rest); },
    rename: (from, to) => { calls.push(['rename', path.basename(from), path.basename(to)]); return fs.promises.rename(from, to); },
  });
  const { store } = setup(t, { dir, fs: io });
  assert.equal((await store.addCase(good())).ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'write');
  // The temp name "Data on this stick" and stale-files.js already recognise.
  assert.match(calls[0][1], /^scam-cases\.json\.tmp-[A-Za-z0-9-]{1,40}$/);
  assert.deepEqual(calls[1], ['rename', calls[0][1], cases.FILE]);
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);
});

test('a write that fails (stick full) leaves the old list whole and no temp file behind', async (t) => {
  const dir = tempDir(t);
  let failing = false;
  const io = fsWith({
    writeFile: async (p, text, enc) => {
      if (!failing) return fs.promises.writeFile(p, text, enc);
      await fs.promises.writeFile(p, String(text).slice(0, 20), enc); // half written, then the stick is full
      throw fsError('ENOSPC');
    },
  });
  const { store, file, events } = setup(t, { dir, fs: io });
  assert.equal((await store.addCase(good())).ok, true);
  const before = fs.readFileSync(file, 'utf8');
  failing = true;
  const r = await store.addCase(good({ typeId: 'romance-scam' }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write');
  assert.match(r.error, /USB stick/);
  assert.ok(!JSON.stringify(r).includes(MARK));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);
  assert.deepEqual(events[events.length - 1], ['case-not-saved', { code: 'ENOSPC' }]);
});

test('a rename that fails leaves the old list whole and no temp file behind', async (t) => {
  const dir = tempDir(t);
  let failing = false;
  const io = fsWith({ rename: (from, to) => (failing ? Promise.reject(fsError('EBUSY')) : fs.promises.rename(from, to)) });
  const { store, file } = setup(t, { dir, fs: io });
  assert.equal((await store.addCase(good())).ok, true);
  const before = fs.readFileSync(file, 'utf8');
  failing = true;
  const r = await store.addCase(good());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);
});

test('cases saved at the same moment are all kept, each with its own id', async (t) => {
  const { store, file } = setup(t);
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => store.addCase(good({ month: i % 2 ? '2026-11' : '2026-12' }))));
  assert.ok(results.every((r) => r.ok));
  const db = readCases(file);
  assert.equal(db.cases.length, 25);
  assert.equal(new Set(db.cases.map((c) => c.id)).size, 25);
  // A second store on the same folder shares the queue.
  const again = cases.createStore({ fs, dir: path.dirname(file), tools: TOOLS, now: () => NOW });
  await Promise.all([store.addCase(good()), again.addCase(good()), store.addCase(good()), again.addCase(good())]);
  assert.equal(readCases(file).cases.length, 29);
});

test('an id that is already taken is never given to a second case', async (t) => {
  let n = 0;
  // The first two cases draw the same four bytes; the second must draw again.
  const randomBytes = (len) => Buffer.alloc(len, len === 4 && n++ < 3 ? 0xab : (n++ % 200) + 1);
  const { store, file } = setup(t, { randomBytes });
  const a = await store.addCase(good());
  const b = await store.addCase(good());
  assert.equal(a.id, 'c-abababab');
  assert.notEqual(b.id, a.id);
  assert.match(b.id, cases.CASE_ID_RE);
  assert.equal(readCases(file).cases.length, 2);
});

test('the list is capped: the oldest months go first, never the case just saved', async (t) => {
  const { store, file } = setup(t);
  const list = [];
  for (let i = 0; i < cases.MAX_CASES; i++) list.push({ id: 'c-' + String(i).padStart(8, '0'), v: 1, month: i < 3 ? '2026-01' : '2026-11', type: 'romance-scam', loss_band: 'none', tags: {} });
  fs.writeFileSync(file, JSON.stringify({ schema: cases.SCHEMA, cases: list }));
  const r = await store.addCase(good({ month: '2026-01' }));
  assert.equal(r.ok, true);
  assert.equal(r.capped, 1);
  assert.equal(r.count, cases.MAX_CASES);
  const db = readCases(file);
  assert.equal(db.cases.length, cases.MAX_CASES);
  assert.equal(db.cases[0].id, 'c-00000001');
  assert.equal(db.cases[db.cases.length - 1].id, r.id);
});

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------
test('stats: per type count, first and last month, top three remote-control programs (library tag ids), usual loss band; totals per group', async (t) => {
  const { store } = setup(t);
  // The program comes from the library's remote_tool tag: an id from a closed list, never a typed name.
  const add = (typeId, month, lossBand, tool) => store.addCase({ month, typeId, lossBand, tags: tool ? { remote_tool: tool } : {} });
  await add('amazon-prime-refund-call', '2026-11', '500-to-5000', 'anydesk');
  await add('amazon-prime-refund-call', '2026-10', '500-to-5000', 'anydesk');
  await add('amazon-prime-refund-call', '2026-12', 'under-100', 'anydesk');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'ultraviewer');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'ultraviewer');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'supremo');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'supremo');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'teamviewer');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'none');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', 'not-known');
  await add('amazon-prime-refund-call', '2026-12', 'not-said', undefined);
  await add('microsoft-cold-call', '2026-09', 'none', 'supremo');
  await add('scareware-popup', '2026-12', 'none', undefined);

  const s = await store.stats();
  assert.equal(s.ok, true);
  assert.equal(s.missing, false);
  assert.equal(s.total, 13);
  assert.equal(s.tooOld, 0);
  assert.equal(s.futureDated, 0);
  assert.equal(s.firstMonth, '2026-09');
  assert.equal(s.lastMonth, '2026-12');
  const a = s.types['amazon-prime-refund-call'];
  assert.equal(a.count, 11);
  assert.equal(a.firstMonth, '2026-10');
  assert.equal(a.lastMonth, '2026-12');
  // Most seen first; equal counts in id order; three at most; "none" and "not known" are not programs.
  assert.deepEqual(a.tools, [{ id: 'anydesk', count: 3 }, { id: 'supremo', count: 2 }, { id: 'ultraviewer', count: 2 }]);
  for (const x of a.tools) assert.ok(lib.getCaseTags().case_tags.remote_tool.values.some((v) => v.id === x.id), 'a tag id the library can turn into a label');
  // "Would rather not say" was chosen most, but it is not a band.
  assert.equal(a.lossBand, '500-to-5000');
  assert.deepEqual(a.lossBands, { 'under-100': 1, '500-to-5000': 2, 'not-said': 8 });
  assert.deepEqual(s.types['microsoft-cold-call'], { count: 1, firstMonth: '2026-09', lastMonth: '2026-09', tools: [{ id: 'supremo', count: 1 }], lossBand: 'none', lossBands: { none: 1 } });
  assert.deepEqual(s.types['romance-scam'], { count: 0, firstMonth: null, lastMonth: null, tools: [], lossBand: null, lossBands: {} });
  assert.deepEqual(s.groups['rang-me'], { count: 12, firstMonth: '2026-09', lastMonth: '2026-12' });
  assert.deepEqual(s.groups['on-screen'], { count: 1, firstMonth: '2026-12', lastMonth: '2026-12' });
  assert.deepEqual(s.groups.money, { count: 0, firstMonth: null, lastMonth: null });
  assert.equal(Object.values(s.groups).reduce((n, g) => n + g.count, 0), s.total);
  assert.equal(Object.values(s.types).reduce((n, x) => n + x.count, 0), s.total);
  // What the library screen shows.
  assert.equal(a.count + ' seen by us since ' + cases.monthLabel(a.firstMonth), '11 seen by us since Oct 2026');
});

test('stats: the usual loss band on a tie is the larger loss; only "not said" gives none', () => {
  const ix = cases.indexLibrary(lib);
  const mk = (i, band) => ({ id: 'c-0000000' + i, v: 1, month: '2026-12', type: 'courier-fraud', loss_band: band, tags: {} });
  let s = cases.computeStats([mk(1, 'under-100'), mk(2, 'over-5000'), mk(3, '100-to-500')], ix);
  assert.equal(s.types['courier-fraud'].lossBand, 'over-5000');
  s = cases.computeStats([mk(1, 'none'), mk(2, 'under-100'), mk(3, 'none'), mk(4, 'under-100')], ix);
  assert.equal(s.types['courier-fraud'].lossBand, 'under-100');
  s = cases.computeStats([mk(1, 'not-said'), mk(2, 'not-said')], ix);
  assert.equal(s.types['courier-fraud'].lossBand, null);
  assert.deepEqual(s.types['courier-fraud'].lossBands, { 'not-said': 2 });
});

test('stats and addCase: a library that cannot be loaded gives a result, not an exception', async (t) => {
  const broken = { getCaseTags: () => { throw new Error(MARK); }, getGroups: () => [] };
  const { store, dir } = setup(t, { library: broken });
  const s = await store.stats();
  assert.equal(s.ok, false);
  assert.equal(s.code, 'library');
  assert.equal(s.total, 0);
  assert.deepEqual(s.types, {});
  assert.deepEqual(s.groups, {});
  const r = await store.addCase(good());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'library');
  assert.ok(!JSON.stringify([s, r]).includes(MARK));
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---------------------------------------------------------------------------
// Pruning
// ---------------------------------------------------------------------------
test('prune removes a case in the month 24 months after its own, and leaves the rest exactly as they were', async (t) => {
  const { store, file, dir } = setup(t, { now: () => at(2027, 1, 5) });
  for (const month of ['2026-01', '2026-02', '2026-03', '2026-12', '2027-01']) assert.equal((await store.addCase(good({ month }))).ok, true);
  const before = readCases(file);
  const NOTHING = { ok: true, clock: true, corrupt: false, removed: 0, suggestionsRemoved: 0, dropped: 0, putBack: 0, copiesRemoved: 0 };

  // Nothing is old enough yet, right up to the last moment of December 2027.
  assert.deepEqual(await store.prune(), NOTHING);
  assert.deepEqual(await store.prune(new Date(2027, 11, 31, 23, 59)), NOTHING);
  // On 1 January 2028 the case from January 2026 goes: never kept longer than 24 months.
  const a = await store.prune(new Date(2028, 0, 1, 0, 0));
  assert.equal(a.ok, true);
  assert.equal(a.removed, 1);
  assert.deepEqual(readCases(file).cases, before.cases.slice(1));
  // What was removed is held beside the list for 30 days, in case the clock was wrong.
  const held = fs.readdirSync(dir).filter((n) => /^scam-cases\.json\.removed-\d{10,16}\.bak$/.test(n));
  assert.equal(held.length, 1);
  // A Date works too. February 2028: February 2026 goes.
  const b = await store.prune(new Date(2028, 1, 29, 23, 59));
  assert.equal(b.removed, 1);
  assert.equal(b.copiesRemoved, 1, 'the copy from 1 January is over 30 days old by now, so it is cleared away');
  assert.deepEqual(readCases(file).cases, before.cases.slice(2));
  // Nothing to do: the file is not rewritten.
  const stamp = fs.statSync(file).mtimeMs;
  assert.equal((await store.prune(new Date(2028, 1, 29, 23, 59))).removed, 0);
  assert.equal(fs.statSync(file).mtimeMs, stamp);
  // Far in the future, everything goes, an empty list is left, and the copy from February (now over 30 days old) goes too.
  const c = await store.prune(at(2031, 6));
  assert.equal(c.removed, 3);
  assert.equal(c.copiesRemoved, 1);
  assert.equal(fs.readdirSync(dir).filter((n) => /\.removed-\d+\.bak$/.test(n)).length, 1, 'only the newest copy is left');
  assert.deepEqual(readCases(file), { schema: cases.SCHEMA, cases: [] });
});

test('prune: a clock that jumped ahead does not lose the list for good, and old copies do not pile up', async (t) => {
  const { store, file, dir } = setup(t);
  for (const month of ['2026-10', '2026-11', '2026-12']) await store.addCase(good({ month }));
  const before = readCases(file).cases;
  // A PC whose clock is three years ahead empties the list ...
  const ahead = await store.prune(at(2029, 12, 20));
  assert.equal(ahead.removed, 3);
  assert.deepEqual(readCases(file).cases, []);
  assert.equal(fs.readdirSync(dir).filter((n) => /\.removed-\d+\.bak$/.test(n)).length, 1);
  // ... and the next prune on a PC with the right date puts them back (the copy is dated in that PC's future).
  const back = await store.prune(NOW);
  assert.equal(back.putBack, 3);
  assert.deepEqual(readCases(file).cases.map((c) => c.id).sort(), before.map((c) => c.id).sort());
  assert.equal(fs.readdirSync(dir).filter((n) => /\.removed-\d+\.bak$/.test(n)).length, 0);
  // Without readdir on the fs passed in, the put-back and the sweep are skipped and nothing throws.
  const plain = cases.createStore({ fs: fsWith({ readdir: undefined }), dir, now: () => NOW });
  assert.equal((await plain.prune()).ok, true);
});

test('stats hides cases that are too old or dated in the future, and says how many', async (t) => {
  const { store, file } = setup(t);
  for (const month of ['2026-01', '2026-06', '2026-12']) await store.addCase(good({ month }));
  // Thirty months on, with no prune having run: the old ones are not counted.
  const later = cases.createStore({ fs, dir: path.dirname(file), now: () => at(2028, 7, 1) });
  const s = await later.stats();
  assert.equal(s.total, 1);
  assert.equal(s.tooOld, 2);
  assert.equal(s.firstMonth, '2026-12');
  assert.equal(readCases(file).cases.length, 3, 'reading the counts changes nothing');
  // A case saved while a clock was ahead is not counted as "the latest month" on a PC with the right date.
  const early = cases.createStore({ fs, dir: path.dirname(file), now: () => at(2026, 3, 1) });
  const e = await early.stats();
  assert.equal(e.futureDated, 2);
  assert.equal(e.total, 1);
  assert.equal(e.lastMonth, '2026-01');
  // The next save ages the old ones out without anything else calling prune().
  const saved = await later.addCase(good({ month: '2028-07' }));
  assert.equal(saved.ok, true);
  assert.equal(saved.aged, 2);
  assert.deepEqual(readCases(file).cases.map((c) => c.month), ['2026-12', '2028-07']);
});

test('prune does nothing when the clock cannot be trusted', async (t) => {
  const { store, file } = setup(t);
  await store.addCase(good({ month: '2026-01' }));
  const before = fs.readFileSync(file, 'utf8');
  for (const when of [at(2015, 6), Date.UTC(2025, 11, 31), Date.UTC(2100, 0, 2), NaN, 'soon', Infinity, {}]) {
    const r = await store.prune(when);
    assert.equal(r.ok, true);
    assert.equal(r.clock, false);
    assert.equal(r.removed, 0);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  // The store's own clock, years behind.
  const behind = cases.createStore({ fs, dir: path.dirname(file), now: () => at(2019, 1) });
  assert.equal((await behind.prune()).clock, false);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('pruneCases: the same rule as a pure function', () => {
  const list = ['2026-01', '2026-06', '2026-07', '2027-01'].map((month, i) => ({ id: 'c-0000000' + i, month }));
  // In June 2028 the case from June 2026 goes (24 months on); July 2026 stays until July 2028.
  const r = cases.pruneCases(list, new Date(2028, 5, 30, 23, 59));
  assert.equal(r.clock, true);
  assert.equal(r.removed, 2);
  assert.deepEqual(r.kept.map((c) => c.month), ['2026-07', '2027-01']);
  assert.deepEqual(cases.pruneCases(list, new Date(2028, 6, 1, 0, 0)).kept.map((c) => c.month), ['2027-01']);
  assert.deepEqual(cases.pruneCases(list, at(2019, 1)), { kept: list, removed: 0, clock: false });
  // An entry with no usable month counts as January 2026, the earliest month there can be, so it too goes in
  // January 2028 and nothing stays for ever. (Things that are not records at all are not this function's to judge.)
  assert.equal(cases.pruneCases([{ month: '' }, { month: MARK }, null, 7], at(2027, 12)).removed, 0);
  assert.deepEqual(cases.pruneCases([{ month: '' }, { month: MARK }, null, 7], at(2028, 1)), { kept: [null, 7], removed: 2, clock: true });
});

// ---------------------------------------------------------------------------
// "Not on the list" suggestions
// ---------------------------------------------------------------------------
test('addSuggestion keeps a trimmed one-liner in its own file', async (t) => {
  const { store, sfile, file, dir, events } = setup(t);
  const r = await store.addSuggestion('  A caller says the smart meter\n\tmust be replaced today,   for a fee  ');
  assert.equal(r.ok, true);
  assert.match(r.id, cases.SUGGESTION_ID_RE);
  assert.equal(r.text, 'A caller says the smart meter must be replaced today, for a fee');
  assert.equal(r.count, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(sfile, 'utf8')), { schema: cases.SUGGESTIONS_SCHEMA, suggestions: [{ id: r.id, month: '2026-12', text: r.text }] });
  assert.equal(fs.existsSync(file), false, 'the case list is a different file');
  assert.deepEqual(fs.readdirSync(dir), [cases.SUGGESTIONS_FILE]);
  assert.deepEqual(events, [['suggestion-saved', { suggestions: 1 }]]);

  // Saving a case does not touch the suggestions, and the other way round.
  const before = fs.readFileSync(sfile, 'utf8');
  await store.addCase(good());
  assert.equal(fs.readFileSync(sfile, 'utf8'), before);
  const casesBefore = fs.readFileSync(file, 'utf8');
  await store.addSuggestion('Sums in the low hundreds, like 200 then 99, are fine to note');
  assert.equal(fs.readFileSync(file, 'utf8'), casesBefore);
  assert.equal((await store.stats()).total, 1);
});

test('addSuggestion caps the line at 200 characters', async (t) => {
  const { store, sfile } = setup(t);
  const long = 'A scam about parcels '.repeat(20);
  const r = await store.addSuggestion(long);
  assert.equal(r.ok, true);
  assert.ok(Array.from(r.text).length <= cases.MAX_SUGGESTION_CHARS);
  assert.ok(long.startsWith(r.text));
  assert.ok(r.text.length > 190);
  assert.equal(JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions[0].text, r.text);
  // Only plain letters and punctuation are kept, so an emoji (or anything else that is not ASCII) is refused.
  const emoji = await store.addSuggestion('\u{1F4E6}'.repeat(250));
  assert.equal(emoji.ok, false);
  assert.equal(emoji.code, 'characters');
  assert.equal(JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions.length, 1);
  // Absurdly long input is refused outright.
  const huge = await store.addSuggestion('scam '.repeat(10000));
  assert.equal(huge.ok, false);
  assert.equal(huge.code, 'long');
});

const SUGGESTION_REFUSED = [
  ['phone number', 'He rang from 07700 900123', 'number'],
  ['phone number, no space', 'Number was 07700900456', 'number'],
  ['phone number with +44', 'Text came from +44 7700 900789', 'number'],
  ['phone number in brackets and dashes', 'Call (020) 7946-0123 they said', 'number'],
  ['phone number spaced out digit by digit', 'ring 0 7 7 0 0 9 0 0 1 2 3', 'number'],
  ['phone number with dots', 'ring 07700.900.123', 'number'],
  ['phone number in full-width digits', 'ring ０７７００ ９００１２３', 'number'],
  ['phone number after the 200th character', 'A scam about parcels '.repeat(10) + ' ring 07700 900123', 'number'],
  ['a four-digit number', 'Same as job 4812 last week', 'ticket'],
  ['a bare four-digit number', 'They wanted 1499 pounds', 'number'],
  ['ticket with a hash', 'Like #812', 'ticket'],
  ['ticket word and a number', 'see ticket 812', 'ticket'],
  ['ticket number written out', 'Ticket no. 77 had this', 'ticket'],
  ['reference', 'ref: 77 again', 'ticket'],
  ['invoice', 'invoice 123', 'ticket'],
  ['email address', 'From zzmark@example.invalid about a refund', 'email'],
  ['email address with spaces', 'From zzmark @ example.invalid', 'email'],
  ['email address in full-width', 'From zzmark＠example.invalid', 'email'],
  ['email written with (at)', 'zzmark(at)example.invalid sent it', 'email'],
  ['email written with [at]', 'zzmark [at] example.invalid sent it', 'email'],
  ['postcode', 'Lady from WD17 1AB had this', 'postcode'],
  ['postcode, no space', 'Lady from wd171ab had this', 'postcode'],
  ['postcode, short', 'Near M1 1AE', 'postcode'],
  ['empty', '', 'empty'],
  ['spaces only', ' \n\t ', 'empty'],
  ['invisible characters only', '\u200b\u200e\ufeff', 'empty'],
  ['not text', 12345, 'input'],
  ['nothing', undefined, 'input'],
  ['null', null, 'input'],
  ['an object', { text: 'A new scam' }, 'input'],
  ['a list', ['A new scam'], 'input'],
];

test('addSuggestion refuses anything that looks like a phone number, an email address, a ticket number or a postcode', async (t) => {
  const { store, dir, events } = setup(t);
  for (const [what, text, code] of SUGGESTION_REFUSED) {
    const r = await store.addSuggestion(text);
    assert.equal(r.ok, false, what);
    assert.equal(r.code, code, what);
    assert.ok(r.error.length > 20, what);
    assert.ok(!/zzmark|07700|900123|4812|1499|WD17/i.test(r.error), what + ': the reply must not repeat what was typed');
    assert.deepEqual(cases.checkSuggestion(text), { ok: false, code, error: r.error });
  }
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing was written');
  assert.ok(events.every(([name, counts]) => name === 'suggestion-refused' && Object.keys(counts).length === 0));
  assert.equal(events.length, SUGGESTION_REFUSED.length);
});

test('addSuggestion accepts ordinary one-liners in words, and refuses any number at all', async (t) => {
  const { store } = setup(t);
  const fine = [
    'A pop-up on Windows saying the licence has run out',
    'Caller quotes a high price, then drops it when you say no',
    'Fake QR code stuck over the real one on a parking machine',
    'Somebody at the door about the roof',
    'Voucher scam: three gift cards, bought one at a time',
  ];
  for (const text of fine) {
    const r = await store.addSuggestion(text);
    assert.equal(r.ok, true, text + ': ' + r.error);
    assert.equal(r.text, text);
  }
  // Curly quotes and long dashes are typed as plain ones, then kept.
  const curly = await store.addSuggestion('They said \u201Cpress Windows and R\u201D \u2014 then paste');
  assert.equal(curly.ok, true);
  assert.equal(curly.text, 'They said "press Windows and R" - then paste');
  assert.equal((await store.listSuggestions()).suggestions.length, fine.length + 1);
  // Since the review's fix round a note holds no digit of any kind: a sum, a short ticket number and a
  // number broken up by words all need one, and the loss band already covers money.
  for (const text of ['A pop-up on Windows 11 saying the licence has run out', 'Caller says the price is 200 pounds, then drops it to 99 when you say no',
    'Text saying ring 159 (it is the real number, used as bait)', 'Voucher scam: 3 cards of 50 pounds each', 'She lost 1,499.00 pounds', 'ring 077 then 009 then 001 then 23',
    'Like job 81', 'Flat 2 on the high street', 'Number in Arabic digits \u0661\u0662\u0663']) {
    const r = await store.addSuggestion(text);
    assert.equal(r.ok, false, text);
    assert.match(r.code, /^(?:number|ticket)$/, text);
  }
  // An email address written in words, and anything that is not plain ASCII, are refused too.
  assert.equal((await store.addSuggestion('From a.example at btinternet.com about a refund')).code, 'email');
  assert.equal((await store.addSuggestion('zzmark (a) example dot com')).code, 'email');
  assert.equal((await store.addSuggestion('Caf\u00E9 voucher scam')).code, 'characters');
  assert.equal((await store.listSuggestions()).suggestions.length, fine.length + 1);
});

test('addSuggestion: control and invisible characters cannot hide a second line or a number', async (t) => {
  const { store, sfile } = setup(t);
  const a = await store.addSuggestion('Fake parcel text\r\nsecond line\u2028third\u0000 end');
  assert.equal(a.ok, true);
  assert.equal(a.text, 'Fake parcel text second line third end');
  assert.ok(!/[\r\n\u2028\u0000]/.test(JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions[0].text));
  // A zero-width character between the digits is a space once cleaned, and
  // the number is still caught.
  const b = await store.addSuggestion('ring 07\u200b700\u200b900\u200b123');
  assert.equal(b.ok, false);
  assert.equal(b.code, 'number');
});

test('addSuggestion: the same line twice is kept once; the list is capped', async (t) => {
  const { store, sfile } = setup(t);
  const a = await store.addSuggestion('Fake parcel text with a QR code');
  const b = await store.addSuggestion('  fake PARCEL text with a QR code ');
  assert.equal(b.ok, true);
  assert.equal(b.duplicate, true);
  assert.equal(b.id, a.id);
  assert.equal(b.count, 1);
  assert.equal(JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions.length, 1);

  const list = [];
  for (let i = 0; i < cases.MAX_SUGGESTIONS; i++) list.push({ id: 's-' + String(i).padStart(8, '0'), month: '2026-12', text: 'Scam idea ' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)) });
  fs.writeFileSync(sfile, JSON.stringify({ schema: cases.SUGGESTIONS_SCHEMA, suggestions: list }));
  const c = await store.addSuggestion('One more than the list holds');
  assert.equal(c.ok, true);
  assert.equal(c.count, cases.MAX_SUGGESTIONS);
  const saved = JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions;
  assert.equal(saved.length, cases.MAX_SUGGESTIONS);
  assert.equal(saved[0].id, 's-00000001');
  assert.equal(saved[saved.length - 1].id, c.id);
});

test('suggestions: list, remove, and a hand-edited file is not trusted', async (t) => {
  const { store, sfile, dir } = setup(t);
  assert.deepEqual(await store.listSuggestions(), { ok: true, missing: true, corrupt: false, suggestions: [] });
  const a = await store.addSuggestion('First idea');
  const b = await store.addSuggestion('Second idea');
  assert.deepEqual((await store.listSuggestions()).suggestions, [{ id: a.id, month: '2026-12', text: 'First idea' }, { id: b.id, month: '2026-12', text: 'Second idea' }]);
  assert.deepEqual(await store.removeSuggestion(a.id), { ok: true, removed: 1 });
  assert.deepEqual(await store.removeSuggestion(a.id), { ok: true, removed: 0 });
  assert.deepEqual(await store.removeSuggestion(MARK), { ok: true, removed: 0 });
  assert.deepEqual((await store.listSuggestions()).suggestions.map((s) => s.id), [b.id]);

  // Planted entries with a phone number or an odd shape are not shown, and
  // go when the list is next written (with a copy of the old file kept).
  const planted = { schema: cases.SUGGESTIONS_SCHEMA, suggestions: [
    { id: 's-0000000a', month: '2026-11', text: 'A good one' },
    { id: 's-0000000b', month: '2026-11', text: 'ring 07700 900123' },
    { id: MARK, month: '2026-11', text: 'bad id' },
    { id: 's-0000000c', month: '2026-11', text: 'zzmark@example.invalid' },
    { id: 's-0000000d', month: MARK, text: 'Odd month is dropped, the line kept', name: MARK },
    MARK, null,
  ] };
  fs.writeFileSync(sfile, JSON.stringify(planted));
  const l = await store.listSuggestions();
  assert.deepEqual(l.suggestions, [{ id: 's-0000000a', month: '2026-11', text: 'A good one' }, { id: 's-0000000d', month: '2026-01', text: 'Odd month is dropped, the line kept' }], 'a note with no usable month counts as January 2026, so it is aged out like the rest');
  const c = await store.addSuggestion('A third idea');
  assert.equal(c.ok, true);
  assert.equal(c.keptAside, true);
  const now = fs.readFileSync(sfile, 'utf8');
  assert.ok(!/07700|ZZMARK|zzmark/.test(now));
  assert.equal(JSON.parse(now).suggestions.length, 3);
  assert.equal(fs.readdirSync(dir).filter((n) => /^scam-suggestions\.json\.corrupt-\d{10,16}\.bak$/.test(n)).length, 1);
});

test('suggestions: a damaged file is flagged, left alone when read, and moved aside when written', async (t) => {
  const { store, sfile, dir } = setup(t);
  fs.writeFileSync(sfile, '{"schema":');
  const l = await store.listSuggestions();
  assert.equal(l.ok, true);
  assert.equal(l.corrupt, true);
  assert.deepEqual(l.suggestions, []);
  assert.deepEqual(await store.removeSuggestion('s-0000000a'), { ok: true, removed: 0, missing: false, corrupt: true });
  assert.equal(fs.readFileSync(sfile, 'utf8'), '{"schema":');
  const r = await store.addSuggestion('A new idea');
  assert.equal(r.ok, true);
  assert.equal(r.corrupt, true);
  assert.equal(r.keptAside, true);
  assert.equal(fs.readFileSync(path.join(dir, cases.SUGGESTIONS_FILE + '.corrupt-' + NOW + '.bak'), 'utf8'), '{"schema":');
  assert.equal((await store.listSuggestions()).suggestions.length, 1);
});

test('prune also removes suggestions 24 months after their month, and a note saved under a wrong clock is not kept for ever', async (t) => {
  const { store, sfile } = setup(t);
  await store.addSuggestion('An old idea');
  const early = setup(t, { dir: path.dirname(sfile), now: () => at(2019, 1) });
  const undated = await early.store.addSuggestion('Saved on a PC with the wrong date');
  assert.equal(undated.ok, true);
  const saved = JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions;
  // The clock could not be trusted, so the note is dated January 2026, the earliest month there can be.
  assert.deepEqual(saved.map((s) => s.month), ['2026-12', '2026-01']);
  assert.equal((await store.prune(at(2027, 12))).suggestionsRemoved, 0);
  const a = await store.prune(at(2028, 1));
  assert.equal(a.suggestionsRemoved, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions, [saved[0]]);
  assert.equal((await store.prune(at(2028, 11))).suggestionsRemoved, 0);
  const b = await store.prune(at(2028, 12));
  assert.equal(b.ok, true);
  assert.equal(b.suggestionsRemoved, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(sfile, 'utf8')).suggestions, []);
});

test('a store made with nothing, or with nonsense, still answers every call', async () => {
  for (const opts of [undefined, null, {}, MARK, { fs }, { fs, dir: 'relative/' + MARK }, { fs: {}, dir: os.tmpdir() }, { fs: MARK, dir: os.tmpdir() }, { fs, dir: 7 }]) {
    const store = cases.createStore(opts);
    const results = [
      await store.addCase(good()), await store.addSuggestion('A new idea'), await store.stats(), await store.prune(NOW),
      await store.listSuggestions(), await store.removeSuggestion('s-0000000a'),
    ];
    for (const r of results) {
      assert.equal(r.ok, false);
      assert.equal(typeof r.error, 'string');
      assert.ok(!JSON.stringify(r).includes(MARK));
    }
    assert.equal(results[2].total, 0);
    assert.equal(Object.keys(results[2].types).length, TYPE_IDS.size);
    assert.equal(results[3].removed, 0);
    assert.deepEqual(results[4].suggestions, []);
  }
});

test('events for the log carry a fixed word and whole numbers only', async (t) => {
  const dir = tempDir(t);
  let failing = false;
  const io = fsWith({ writeFile: (p, ...rest) => (failing ? Promise.reject(fsError('ENOSPC')) : fs.promises.writeFile(p, ...rest)) });
  const { store, events, file } = setup(t, { dir, fs: io });
  await store.addCase(good({ name: MARK, tools: ['AnyDesk', MARK] }));
  await store.addCase(good({ typeId: MARK }));
  await store.addSuggestion('A new idea');
  await store.addSuggestion(MARK + ' 07700 900123');
  await store.removeSuggestion((await store.listSuggestions()).suggestions[0].id);
  fs.writeFileSync(file, MARK);
  await store.stats();
  await store.addCase(good());
  await store.prune(at(2031, 1));
  failing = true;
  await store.addCase(good());
  await store.addSuggestion('Another idea');
  const NAMES = new Set(['case-saved', 'case-refused', 'case-not-saved', 'suggestion-saved', 'suggestion-refused', 'suggestion-not-saved', 'suggestion-removed', 'kept-aside', 'pruned', 'prune-failed', 'cases-not-read', 'failed',
    'aside-settled']);     // copies kept aside were put back or cleared away: two counts
  assert.ok(events.length >= 9);
  for (const [name, counts] of events) {
    assert.ok(NAMES.has(name), 'unexpected event ' + name);
    for (const k of Object.keys(counts)) {
      if (k === 'code') assert.match(counts[k], /^[A-Z][A-Z0-9_]{1,24}$/);
      else assert.ok(Number.isInteger(counts[k]) && counts[k] >= 0 && counts[k] <= cases.MAX_COUNT, name + '.' + k + ' is not a count');
    }
  }
  assert.ok(!JSON.stringify(events).includes(MARK));
  assert.ok(!/07700|fake-support-number|AnyDesk|2026-12|idea/.test(JSON.stringify(events)), 'no type, tool, month or text in the log');
  for (const want of ['case-saved', 'case-refused', 'suggestion-saved', 'suggestion-refused', 'suggestion-removed', 'kept-aside', 'pruned', 'case-not-saved', 'suggestion-not-saved']) assert.ok(events.some((e) => e[0] === want), want + ' was reported');
});

test('an event handler that throws does not stop the save', async (t) => {
  const { store, file } = setup(t, { onEvent: thrower });
  assert.equal((await store.addCase(good())).ok, true);
  assert.equal(readCases(file).cases.length, 1);
});

test('what the store hands back cannot be used to change what is saved', async (t) => {
  const { store, file } = setup(t);
  const r = await store.addCase(good());
  r.record.type = MARK;
  r.record.tags.channel = MARK;
  const s = await store.stats();
  s.types['fake-support-number'].count = 99;
  assert.equal((await store.stats()).types['fake-support-number'].count, 1);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(MARK));
});

test('fs can be node:fs, fs.promises or the same shape without the optional calls', async (t) => {
  const a = setup(t, { fs: fs.promises });
  assert.equal((await a.store.addCase(good())).ok, true);
  // Only the four calls that are needed, plus unlink.
  const dir = tempDir(t);
  const bare = { readFile: fs.promises.readFile, writeFile: fs.promises.writeFile, rename: fs.promises.rename, lstat: fs.promises.lstat, unlink: fs.promises.unlink };
  const b = setup(t, { dir, fs: bare });
  assert.equal((await b.store.addCase(good())).ok, true);
  // No copyFile: the copy kept aside is made by reading and writing.
  fs.writeFileSync(b.file, JSON.stringify({ schema: cases.SCHEMA, cases: [MARK] }));
  const r = await b.store.addCase(good());
  assert.equal(r.ok, true);
  assert.equal(r.keptAside, true);
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.corrupt-')).length, 1);
});

// ---------------------------------------------------------------------------
// What a later step needs to register the stores with "Data on this stick"
// ---------------------------------------------------------------------------
const DAY = 86400000;
const ctxFor = (dir, now) => ({ root: dir, now, hooks: {}, skipped: 0 });
// The rule stickdata.js builds for "older than N days" (0 means everything).
const testFor = (ctx, days) => (days === 0 ? () => true : (a) => Number.isFinite(a) && a < ctx.now - days * DAY);

test('registration: ids, file names and the two store entries are exported in the shape stickdata.js uses', () => {
  assert.equal(cases.STORE_ID, 'scam-cases');
  assert.equal(cases.FILE, 'scam-cases.json');
  assert.equal(cases.SUGGESTIONS_STORE_ID, 'scam-suggestions');
  assert.equal(cases.SUGGESTIONS_FILE, 'scam-suggestions.json');
  assert.deepEqual(cases.STICK_FILES, ['scam-cases.json', 'scam-suggestions.json']);
  assert.equal(cases.KEEP_MONTHS, 24);
  assert.deepEqual(Object.keys(cases.STICK_STORES), ['scam-cases', 'scam-suggestions']);
  for (const id of Object.keys(cases.STICK_STORES)) {
    const s = cases.STICK_STORES[id];
    assert.ok(Array.isArray(s.name) && s.name.length === 2 && s.name.every((n) => typeof n === 'string' && n));
    assert.equal(s.keepDays, cases.KEEP_DAYS);
    assert.equal(s.allJobs, true);
    assert.equal(typeof s.scan, 'function');
    assert.equal(typeof s.remove, 'function');
  }
  // The names kept beside a file follow the patterns stickdata.js and
  // stale-files.js already use for temp files and for copies of damaged files.
  assert.match('scam-cases.json.corrupt-' + NOW + '.bak', /^scam-cases\.json\.corrupt(?:-\d{10,16})?(?:\.bak)?$/);
});

test('registration: scan gives one dated item per case, and counts only', async (t) => {
  const { store, dir, file } = setup(t);
  const entry = cases.STICK_STORES[cases.STORE_ID];
  assert.deepEqual(await entry.scan(ctxFor(dir, NOW)), { items: [], bytes: 0 });
  await store.addCase(good({ month: '2026-10' }));
  await store.addCase(good({ month: '2026-12' }));
  const r = await entry.scan(ctxFor(dir, NOW));
  assert.equal(r.bytes, fs.statSync(file).size);
  // Dated from the first moment of its month, so "Data on this stick" never keeps a case longer than 24 months.
  assert.deepEqual(r.items, [{ at: new Date(2026, 9, 1).getTime() }, { at: new Date(2026, 11, 1).getTime() }]);
  assert.deepEqual(Object.keys(r).sort(), ['bytes', 'items']);

  // Suggestions are counted the same way.
  await store.addSuggestion('A new idea');
  const s = await cases.STICK_STORES[cases.SUGGESTIONS_STORE_ID].scan(ctxFor(dir, NOW));
  assert.deepEqual(s.items, [{ at: new Date(2026, 11, 1).getTime() }]);

  // A damaged file is reported as one undated item marked bad, like the other stores.
  fs.writeFileSync(file, MARK);
  const bad = await entry.scan(ctxFor(dir, NOW));
  assert.equal(bad.bad, true);
  assert.equal(bad.items.length, 1);
  assert.ok(Number.isNaN(bad.items[0].at));
  assert.equal(bad.bytes, MARK.length);
});

test('registration: remove takes what the age test picks, and "everything" empties even a damaged file', async (t) => {
  const { store, dir, file } = setup(t);
  const entry = cases.STICK_STORES[cases.STORE_ID];
  for (const month of ['2026-08', '2026-10', '2026-12']) await store.addCase(good({ month }));
  const before = readCases(file).cases;

  let ctx = ctxFor(dir, NOW);
  // Older than 100 days on 20 December: August (it began 141 days ago) and nothing else;
  // October began 80 days ago.
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 100), 100), { removed: 1 });
  assert.deepEqual(readCases(file).cases, before.slice(1));
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 100), 100), { removed: 0 });
  // What scan counts as old is what remove takes.
  const old = (await entry.scan(ctx)).items.filter((i) => testFor(ctx, 30)(i.at)).length;
  assert.equal(old, 1);
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 30), 30), { removed: old });
  // A case from this month is aged from the first of the month: on the 20th it is 19 days old, not 20.
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 20), 20), { removed: 0 });
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 0), 0), { removed: 1 });
  assert.deepEqual(readCases(file), { schema: cases.SCHEMA, cases: [] });
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 0), 0), { removed: 0 });

  // Damaged: left alone by an age rule, replaced by "everything".
  fs.writeFileSync(file, 'damaged ' + MARK);
  ctx = ctxFor(dir, NOW);
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 30), 30), { removed: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'damaged ' + MARK);
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 0), 0), { removed: 1 });
  assert.deepEqual(readCases(file), { schema: cases.SCHEMA, cases: [] });
  assert.deepEqual(fs.readdirSync(dir), [cases.FILE]);

  // Missing: nothing to do, and no file is made.
  fs.rmSync(file);
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 0), 0), { removed: 0 });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('registration: a link is skipped and counted, never followed', async (t) => {
  const { dir, file } = setup(t);
  const outside = path.join(tempDir(t), 'elsewhere.json');
  const text = JSON.stringify({ schema: cases.SCHEMA, cases: [{ id: 'c-0000000a', month: '2026-01' }] });
  fs.writeFileSync(outside, text);
  fs.symlinkSync(outside, file);
  const entry = cases.STICK_STORES[cases.STORE_ID];
  const ctx = ctxFor(dir, NOW);
  assert.deepEqual(await entry.scan(ctx), { items: [], bytes: 0 });
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 0), 0), { removed: 0 });
  assert.equal(ctx.skipped, 2);
  assert.equal(fs.readFileSync(outside, 'utf8'), text);
});

test('registration: the store entries work without the library, so the data can always be deleted', async (t) => {
  const { dir, file } = setup(t);
  // Records this library would not recognise at all are still counted and removed.
  fs.writeFileSync(file, JSON.stringify({ schema: cases.SCHEMA, cases: [{ id: 'x', month: '2026-01', type: 'a-type-from-a-newer-library' }, { nothing: true }, MARK] }));
  const entry = cases.STICK_STORES[cases.STORE_ID];
  const ctx = ctxFor(dir, NOW);
  const r = await entry.scan(ctx);
  assert.equal(r.items.length, 3);
  // The record with no month is dated January 2026 like the one that has it, so both age out; the bare string has no date.
  assert.equal(r.items.filter((i) => Number.isFinite(i.at)).length, 2);
  assert.deepEqual(await entry.remove(ctx, testFor(ctx, 0), 0), { removed: 3 });
  assert.deepEqual(readCases(file), { schema: cases.SCHEMA, cases: [] });
});

test('registration: neither rule keeps a case longer than 24 months, and the day rule is never more than a day ahead of the month rule', () => {
  // The first test here said the day rule must never remove a case before the month rule. That was the rule
  // the review found kept a case up to 25 months. Now: a case from month M is removed by the month rule on the
  // first day of month M + 24, and by "Data on this stick" (730 days from the first of M) on that day or,
  // across a leap day, the day before. Checked for every month over six years.
  assert.equal(cases.KEEP_DAYS, 730);
  for (let y = 2026; y <= 2031; y++) {
    for (let m = 1; m <= 12; m++) {
      const month = y + '-' + String(m).padStart(2, '0');
      const start = cases.monthStart(month);
      assert.equal(start, new Date(y, m - 1, 1).getTime());
      const goes = new Date(y + 2, m - 1, 1).getTime();            // the first moment of month M + 24
      assert.equal(cases.pruneCases([{ month }], goes - 1000).removed, 0, month + ' is kept to the end of month M + 23');
      assert.equal(cases.pruneCases([{ month }], goes).removed, 1, month + ' goes on the first day of month M + 24');
      const dayRule = (now) => start < now - cases.KEEP_DAYS * DAY;
      assert.equal(dayRule(goes + DAY), true, month + ': the day rule has removed it by the second day of month M + 24');
      assert.equal(dayRule(goes - DAY), false, month + ': the day rule is never more than one day early');
    }
  }
});

// ---------------------------------------------------------------------------
// The module itself
// ---------------------------------------------------------------------------
test('cases.js keeps to its own two files and has no network, process or logging code', () => {
  const src = fs.readFileSync(path.join(DIR, 'cases.js'), 'utf8');
  for (const banned of ['console.', 'child_process', 'node:http', 'node:https', 'node:net', 'fetch(', 'electron', 'ipcMain', 'process.env']) assert.ok(!src.includes(banned), banned + ' should not be in cases.js');
  const required = [...src.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(required)], ['./library.js', 'node:crypto', 'node:fs', 'node:path']);
  assert.match(src, /^'use strict';/);
});
