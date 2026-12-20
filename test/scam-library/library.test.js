'use strict';

// Tests for the scam library: the three shipped data files and library.js.
// Run:  node --test test/scam-library/
//
// Everything here is synthetic. Where a test needs a "bad" library it takes a
// copy of the shipped files and breaks one thing, so no made-up customer story
// or real case detail is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'library');
const lib = require(path.join(DIR, 'library.js'));

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const shipped = () => ({ types: readJson('scam-types.json'), advice: readJson('advice.json'), contacts: readJson('contacts.json') });

// A copy of the shipped library with one change made by `change`.
function broken(change) {
  const copy = shipped();
  change(copy);
  return lib.validateLibrary(copy);
}
const codesAt = (problems, file, where) => problems.filter((p) => p.file === file && p.path === where).map((p) => p.code);
function expectProblem(change, file, where, code) {
  const problems = broken(change);
  assert.ok(codesAt(problems, file, where).includes(code),
    'expected ' + code + ' at ' + file + ' ' + where + ', got: ' + JSON.stringify(problems.slice(0, 5).map((p) => [p.file, p.path, p.code])));
  for (const p of problems) {
    assert.equal(typeof p.message, 'string');
    assert.ok(p.message.startsWith(p.file + ': ' + p.path + ': '), 'the message names the file and the field');
  }
}

// Every string in a value, with the path to it.
function strings(value, where, out) {
  const list = out || [];
  if (typeof value === 'string') list.push([where, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, where + '[' + i + ']', list));
  else if (value && typeof value === 'object') for (const k of Object.keys(value)) strings(value[k], where ? where + '.' + k : k, list);
  return list;
}

const TYPE_IDS = [
  'microsoft-cold-call', 'broadband-provider-call', 'digital-landline-switchover-call', 'amazon-prime-refund-call',
  'bank-safe-account-call', 'courier-fraud', 'voice-clone-family-emergency', 'tech-support-subscription-trap',
  'fake-support-number', 'scareware-popup', 'clickfix-paste-command', 'copycat-government-site',
  'official-body-phishing', 'parcel-delivery-text', 'grant-rebate-message', 'fake-antivirus-renewal-invoice', 'sextortion-email', 'qr-code-scam',
  'data-breach-follow-up',
  'hi-mum-hi-dad', 'hacked-account-message', 'romance-scam',
  'investment-crypto-account-manager', 'marketplace-ticket-purchase', 'recovery-scam',
  'sim-swap-number-porting', 'invoice-ceo-fraud',
  'doorstep-caller', 'fake-charity-appeal',
];
const GROUP_IDS = ['rang-me', 'on-screen', 'message', 'someone-i-know', 'money', 'accounts-business', 'at-the-door'];
// Counts. 20 December 2026: one type (data-breach-follow-up) and one advice item (b6) were added from the
// scam watch's first finding, so 28 types became 29 and 58 advice items became 59.
const TYPE_COUNT = 29;
const ADVICE_COUNT = 59;

// ---------------------------------------------------------------------------
// The shipped files
// ---------------------------------------------------------------------------

test('the shipped library loads and passes every check', () => {
  assert.deepEqual(lib.validateLibrary(shipped()), []);
  const meta = lib.load();
  assert.equal(TYPE_IDS.length, TYPE_COUNT);
  assert.equal(meta.typeCount, TYPE_COUNT);
  assert.equal(meta.adviceCount, ADVICE_COUNT);
  assert.deepEqual(meta.schema, { types: 'tm-scam-types/1', advice: 'tm-scam-advice/1', contacts: 'tm-scam-contacts/1' });
  for (const k of ['types', 'advice', 'contacts']) assert.match(meta.dated[k], /^\d{4}-\d{2}-\d{2}$/);
});

test('each data file has "schema" and "dated"', () => {
  const s = shipped();
  for (const k of ['types', 'advice', 'contacts']) {
    assert.equal(s[k].schema, lib.SCHEMAS[k]);
    assert.match(s[k].dated, /^\d{4}-\d{2}-\d{2}$/);
  }
  expectProblem((c) => { delete c.types.schema; }, 'scam-types.json', 'schema', 'schema');
  expectProblem((c) => { c.advice.schema = 'tm-scam-advice/2'; }, 'advice.json', 'schema', 'schema');
  expectProblem((c) => { c.contacts.dated = '2026-02-30'; }, 'contacts.json', 'dated', 'date');
});

test('seven picker groups hold the 29 types, in a fixed order', () => {
  const groups = lib.getGroups();
  assert.deepEqual(groups.map((g) => g.id), GROUP_IDS);
  assert.deepEqual(groups.flatMap((g) => g.types), TYPE_IDS);
  assert.deepEqual(lib.listTypes().map((t) => t.id), TYPE_IDS);
  for (const g of groups) {
    assert.ok(g.title && g.ask);
    for (const id of g.types) assert.equal(lib.getType(id).group, g.id);
  }
});

test('type ids are permanent: the 26 from the draft are all still here, plus the two the review asked for and the one from the scam watch', () => {
  // Case records hold type ids, so an id that has shipped must never be renamed or dropped.
  for (const id of TYPE_IDS) assert.ok(lib.getType(id), id);
  assert.equal(lib.getType('digital-landline-switchover-call').group, 'rang-me');
  assert.equal(lib.getType('copycat-government-site').group, 'on-screen');
  assert.equal(lib.getType('data-breach-follow-up').group, 'message');
  assert.equal(lib.getType('no-such-type'), null);
  assert.equal(lib.getType(undefined), null);
});

test('every type has the fields the report and picker need, within their limits', () => {
  const L = lib.LIMITS;
  const levels = lib.getPcTraceLevels();
  const tags = lib.getCaseTags();
  const allTags = Object.assign({}, tags.case_tags, tags.optional_case_tags);
  for (const t of lib.listTypes()) {
    assert.match(t.id, lib.ID_RE);
    for (const k of ['title', 'summary', 'customer_story', 'tip']) assert.ok(typeof t[k] === 'string' && t[k].length > 0, t.id + '.' + k);
    assert.ok(lib.fill(t.title).length <= L.title, t.id + ' title');
    assert.ok(lib.fill(t.summary).length <= L.summary, t.id + ' summary');
    assert.ok(lib.fill(t.customer_story).length <= L.story, t.id + ' story');
    assert.ok(t.how_it_works.length >= 3 && t.how_it_works.length <= 6, t.id + ' how_it_works');
    assert.ok(t.signs.length >= 3 && t.signs.length <= 5, t.id + ' signs');
    assert.ok(t.if_happening_now.length >= 1 && t.if_happening_now.length <= 4, t.id + ' if_happening_now');
    assert.ok(t.afterwards.length >= 1 && t.afterwards.length <= 7, t.id + ' afterwards');
    assert.ok(t.next_time.length >= 2 && t.next_time.length <= 4, t.id + ' next_time');
    assert.ok(t.afterwards.some((s) => lib.placeholdersIn(s).length > 0), t.id + ' afterwards names a contact');
    assert.ok(Array.isArray(t.tricks));
    for (const id of t.tricks) assert.ok(lib.getTrick(id), t.id + ' trick ' + id);
    assert.ok(t.advice.length >= 1);
    for (const id of t.advice) assert.ok(lib.getAdvice(id), t.id + ' advice ' + id);
    assert.ok(Object.prototype.hasOwnProperty.call(levels, t.pc_traces.level), t.id + ' pc_traces.level');
    assert.ok(typeof t.pc_traces.text === 'string' && t.pc_traces.text.length > 0);
    for (const s of t.pc_traces.sections) assert.ok(lib.CHECK_SECTIONS.includes(s));
    assert.ok(Object.keys(t.default_tags).length >= 3, t.id + ' default tags');
    for (const [key, values] of Object.entries(t.default_tags)) {
      const ids = allTags[key].values.map((v) => v.id);
      for (const v of values) assert.ok(ids.includes(v), t.id + ' tag ' + key + '=' + v);
    }
    assert.ok(t.synonyms.length >= 1);
  }
});

test('research-only fields are gone; "sources" is a short list of titles with no addresses', () => {
  for (const t of readJson('scam-types.json').types) {
    for (const k of ['uk_scale', 'advice_sources', 'careful_wording', 'aliases', 'script', 'habits', 'how_it_starts', 'pretend_to_be', 'after_what', 'tray_tip']) {
      assert.ok(!(k in t), t.id + ' still has ' + k);
    }
    if (t.sources) {
      assert.ok(Buffer.byteLength(JSON.stringify(t.sources), 'utf8') <= 300, t.id + ' sources too big');
      for (const s of t.sources) assert.doesNotMatch(s, /https?:|www\.|\.(?:com|uk|org)\b/i);
    }
  }
  for (const it of readJson('advice.json').items) {
    assert.deepEqual(Object.keys(it).sort(), ['audience', 'evidence_level', 'id', 'report', 'tip', 'title', 'topic']);
  }
  expectProblem((c) => { c.types.types[0].uk_scale = 'A long essay.'; }, 'scam-types.json', 'types[0].uk_scale', 'unknown-field');
  expectProblem((c) => { c.types.types[0].sources = ['x'.repeat(140), 'y'.repeat(140), 'z'.repeat(140)]; }, 'scam-types.json', 'types[0].sources', 'sources-too-big');
});

// ---------------------------------------------------------------------------
// Ids and references
// ---------------------------------------------------------------------------

test('ids are unique and kebab-case', () => {
  const s = shipped();
  const seen = new Set();
  for (const t of s.types.types) { assert.match(t.id, lib.ID_RE); assert.ok(!seen.has(t.id)); seen.add(t.id); }
  const adv = new Set();
  for (const a of s.advice.items) { assert.match(a.id, lib.ID_RE); assert.ok(a.id.length <= 16); assert.ok(!adv.has(a.id)); adv.add(a.id); }
  for (const t of s.types.tricks) assert.match(t.id, lib.ID_RE);
  for (const g of s.types.groups) assert.match(g.id, lib.ID_RE);
  for (const c of s.contacts.contacts) assert.match(c.id, lib.CONTACT_ID_RE);

  expectProblem((c) => { c.types.types[1].id = c.types.types[0].id; }, 'scam-types.json', 'types[1].id', 'duplicate-id');
  expectProblem((c) => { c.types.types[0].id = 'Microsoft_Cold_Call'; }, 'scam-types.json', 'types[0].id', 'id');
  expectProblem((c) => { c.types.types[0].id = 'trailing-'; }, 'scam-types.json', 'types[0].id', 'id');
  expectProblem((c) => { c.types.types[0].id = 'ring-0800-123-4567'; }, 'scam-types.json', 'types[0].id', 'id');
  expectProblem((c) => { c.types.case_tags.channel.values[0].id = 'ring-08001234567'; }, 'scam-types.json', 'case_tags.channel.values[0].id', 'id');
  expectProblem((c) => { c.advice.items[1].id = c.advice.items[0].id; }, 'advice.json', 'items[1].id', 'duplicate-id');
  expectProblem((c) => { c.advice.items[0].id = 'A1'; }, 'advice.json', 'items[0].id', 'id');
  expectProblem((c) => { c.advice.items[0].id = 'an-id-that-is-far-too-long'; }, 'advice.json', 'items[0].id', 'id');
  expectProblem((c) => { c.types.tricks[1].id = c.types.tricks[0].id; }, 'scam-types.json', 'tricks[1].id', 'duplicate-id');
  expectProblem((c) => { c.types.groups[1].id = c.types.groups[0].id; }, 'scam-types.json', 'groups[1].id', 'duplicate-id');
  expectProblem((c) => { c.contacts.contacts[1].id = c.contacts.contacts[0].id; }, 'contacts.json', 'contacts[1].id', 'duplicate-id');
  expectProblem((c) => { c.contacts.contacts[0].id = 'shop-name'; }, 'contacts.json', 'contacts[0].id', 'contact-id');
});

test('every advice, trick, group, tag and contact that is referenced exists', () => {
  expectProblem((c) => { c.types.types[0].advice.push('zz9'); }, 'scam-types.json', 'types[0].advice[' + shipped().types.types[0].advice.length + ']', 'unknown-advice');
  expectProblem((c) => { c.types.types[0].tricks = ['no-such-trick']; }, 'scam-types.json', 'types[0].tricks[0]', 'unknown-trick');
  expectProblem((c) => { c.types.types[0].group = 'nowhere'; }, 'scam-types.json', 'types[0].group', 'unknown-group');
  expectProblem((c) => { c.types.groups[0].types.push('no-such-type'); }, 'scam-types.json', 'groups[0].types[' + shipped().types.groups[0].types.length + ']', 'unknown-type');
  // A type listed under a second group, and a type that names a group which does not list it.
  expectProblem((c) => { c.types.groups[1].types.push(c.types.groups[0].types[0]); }, 'scam-types.json', 'groups[1].types[' + shipped().types.groups[1].types.length + ']', 'group-mismatch');
  expectProblem((c) => { c.types.groups[0].types.shift(); }, 'scam-types.json', 'types[0].group', 'group-mismatch');
  expectProblem((c) => { c.types.types[0].default_tags.channel = ['carrier-pigeon']; }, 'scam-types.json', 'types[0].default_tags.channel[0]', 'unknown-tag');
  expectProblem((c) => { c.types.types[0].default_tags.shoe_size = ['nine']; }, 'scam-types.json', 'types[0].default_tags.shoe_size', 'unknown-tag');
  expectProblem((c) => { c.types.types[0].afterwards[0] = 'Ring {not_a_contact}.'; }, 'scam-types.json', 'types[0].afterwards[0]', 'unknown-placeholder');
  expectProblem((c) => { c.advice.items[0].report = 'Ring {not_a_contact}.'; }, 'advice.json', 'items[0].report', 'unknown-placeholder');
  expectProblem((c) => { c.advice.top_ten[0].advice = ['zz9']; }, 'advice.json', 'top_ten[0].advice[0]', 'unknown-advice');
  expectProblem((c) => { c.advice.report_always = ['zz9']; }, 'advice.json', 'report_always[0]', 'unknown-advice');
  expectProblem((c) => { c.advice.items[0].topic = 'z'; }, 'advice.json', 'items[0].topic', 'kind');
  expectProblem((c) => { c.advice.items[0].evidence_level = 'certain'; }, 'advice.json', 'items[0].evidence_level', 'kind');
  expectProblem((c) => { c.types.types[0].pc_traces.level = 'who-knows'; }, 'scam-types.json', 'types[0].pc_traces.level', 'kind');
  // Removing a contact that text still uses fails too.
  const problems = broken((c) => { c.contacts.contacts = c.contacts.contacts.filter((x) => x.id !== 'bank_159'); });
  assert.ok(problems.some((p) => p.code === 'unknown-placeholder'));
});

test('every placeholder in the text is a contact, and every contact is used', () => {
  const s = shipped();
  const ids = new Set(s.contacts.contacts.map((c) => c.id));
  const used = new Set();
  for (const [where, text] of strings(s.types, 'types').concat(strings(s.advice, 'advice'))) {
    for (const id of lib.placeholdersIn(text)) { assert.ok(ids.has(id), where + ' uses {' + id + '}'); used.add(id); }
  }
  // The report's own step wording lives in advice-plan.js, and may use contacts the data does not ({ico_web}).
  const planSource = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'library', 'advice-plan.js'), 'utf8');
  for (const id of lib.placeholdersIn(planSource)) { if (ids.has(id)) used.add(id); }
  for (const id of ids) assert.ok(used.has(id), 'contact ' + id + ' is never used');
});

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

test('contacts.json is the one table of numbers and addresses, each with a checked date', () => {
  const contacts = lib.getContacts();
  const byId = Object.fromEntries(contacts.map((c) => [c.id, c.value]));
  // Pinned: a change to any of these must be a deliberate, reviewed edit.
  assert.deepEqual(byId, {
    shop_name: 'Technical Merritt',
    shop_phone: '01923 549008',
    bank_159: '159',
    report_fraud_phone: '0300 123 2040',
    report_fraud_web: 'reportfraud.police.uk',
    police_101: '101',
    emergency_999: '999',
    scam_text_7726: '7726',
    phishing_email: 'report@phishing.gov.uk',
    hmrc_phishing_email: 'phishing@hmrc.gov.uk',
    hmrc_scam_text: '60599',
    citizens_advice_phone: '0808 223 1133',
    fca_phone: '0800 111 6768',
    fca_register_web: 'register.fca.org.uk',
    gov_uk_web: 'www.gov.uk',       // was "GOV.UK": the copycat-site advice now says what to type into the address bar
    cifas_web: 'cifas.org.uk',
    ico_web: 'ico.org.uk',          // added for the business data-breach step
  });
  const dated = readJson('contacts.json').dated;
  for (const c of contacts) {
    assert.deepEqual(Object.keys(c), ['id', 'label', 'value', 'kind', 'note', 'checked']);
    assert.ok(c.label.length > 0);
    assert.ok(lib.CONTACT_KINDS.includes(c.kind));
    assert.match(c.checked, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(c.checked <= dated, c.id + ' was checked after the file was dated');
    assert.equal(lib.getContact(c.id), c);
  }
  assert.equal(lib.getContact('nope'), null);

  expectProblem((c) => { delete c.contacts.contacts[2].checked; }, 'contacts.json', 'contacts[2].checked', 'date');
  expectProblem((c) => { c.contacts.contacts[2].checked = 'last week'; }, 'contacts.json', 'contacts[2].checked', 'date');
  expectProblem((c) => { c.contacts.contacts[1].value = '01923 549008 ext 2'; }, 'contacts.json', 'contacts[1].value', 'value');
  expectProblem((c) => { c.contacts.contacts[1].value = '+44 1923 549008'; }, 'contacts.json', 'contacts[1].value', 'value');
  expectProblem((c) => { c.contacts.contacts[4].value = 'https://reportfraud.police.uk/login'; }, 'contacts.json', 'contacts[4].value', 'value');
  expectProblem((c) => { c.contacts.contacts[1].kind = 'pager'; }, 'contacts.json', 'contacts[1].kind', 'kind');
  expectProblem((c) => { c.contacts.contacts[3].value = c.contacts.contacts[1].value; }, 'contacts.json', 'contacts[3].value', 'duplicate-value');
  expectProblem((c) => { c.contacts.contacts[1].note = 'Or try 0800 123 4567.'; }, 'contacts.json', 'contacts[1].note', 'phone-number');
  expectProblem((c) => { c.contacts.contacts[1].extra = 'x'; }, 'contacts.json', 'contacts[1].extra', 'unknown-field');
});

// ---------------------------------------------------------------------------
// Tips and report texts
// ---------------------------------------------------------------------------

test('tips are ASCII, 160 characters or fewer once filled, with no apostrophe', () => {
  const tips = lib.listAdvice().map((a) => ['advice ' + a.id, a.tip]).concat(lib.listTypes().map((t) => ['type ' + t.id, t.tip]));
  assert.equal(tips.length, ADVICE_COUNT + TYPE_COUNT);
  for (const [where, tip] of tips) {
    const read = lib.fill(tip);
    assert.match(read, /^[\x20-\x7E]+$/, where + ' is not plain ASCII');
    assert.ok(read.length <= 160, where + ' is ' + read.length + ' characters');
    assert.ok(!read.includes("'"), where + ' has an apostrophe');
    assert.ok(!read.includes('|'), where + ' has a pipe');
  }
  expectProblem((c) => { c.advice.items[0].tip = 'a'.repeat(161); }, 'advice.json', 'items[0].tip', 'too-long');
  assert.deepEqual(codesAt(broken((c) => { c.advice.items[0].tip = 'a'.repeat(160); }), 'advice.json', 'items[0].tip'), []);
  // The limit is on the text as the customer reads it: a placeholder that fills to a long value counts.
  expectProblem((c) => { c.advice.items[0].tip = 'a'.repeat(140) + ' {report_fraud_web}'; }, 'advice.json', 'items[0].tip', 'too-long');
  expectProblem((c) => { c.types.types[0].tip = 'b'.repeat(161); }, 'scam-types.json', 'types[0].tip', 'too-long');
  expectProblem((c) => { c.advice.items[0].tip = 'Caf\u00e9 wifi is not private.'; }, 'advice.json', 'items[0].tip', 'not-ascii');
  expectProblem((c) => { c.advice.items[0].tip = 'It costs \u00a310.'; }, 'advice.json', 'items[0].tip', 'not-ascii');
  expectProblem((c) => { c.advice.items[0].tip = 'Use the bank\u2019s own app.'; }, 'advice.json', 'items[0].tip', 'not-ascii');
  expectProblem((c) => { c.advice.items[0].tip = 'Line one.\nLine two.'; }, 'advice.json', 'items[0].tip', 'not-ascii');
  expectProblem((c) => { c.advice.items[0].tip = "Use the bank's own app."; }, 'advice.json', 'items[0].tip', 'tip-apostrophe');
  expectProblem((c) => { c.types.types[0].tip = "Don't answer."; }, 'scam-types.json', 'types[0].tip', 'tip-apostrophe');
  expectProblem((c) => { c.advice.items[0].tip = 'One | two'; }, 'advice.json', 'items[0].tip', 'banned-char');
  expectProblem((c) => { c.advice.items[0].tip = ''; }, 'advice.json', 'items[0].tip', 'empty');
  expectProblem((c) => { c.advice.items[0].tip = 42; }, 'advice.json', 'items[0].tip', 'not-text');
});

test('report texts are 80 words or fewer once filled', () => {
  for (const a of lib.listAdvice()) {
    const words = lib.wordCount(lib.fill(a.report));
    assert.ok(words <= 80, a.id + ' report is ' + words + ' words');
    assert.ok(words >= 20, a.id + ' report is too thin');
  }
  const many = (n) => Array.from({ length: n }, () => 'word').join(' ') + '.';
  expectProblem((c) => { c.advice.items[0].report = many(81); }, 'advice.json', 'items[0].report', 'too-many-words');
  assert.deepEqual(codesAt(broken((c) => { c.advice.items[0].report = many(80); }), 'advice.json', 'items[0].report'), []);
  assert.equal(lib.wordCount('  one two\tthree  '), 3);
});

test('all library text is plain printable ASCII', () => {
  for (const name of ['scam-types.json', 'advice.json', 'contacts.json']) {
    assert.match(fs.readFileSync(path.join(DIR, name), 'utf8'), /^[\x0A\x20-\x7E]*$/, name);
  }
});

// ---------------------------------------------------------------------------
// Raw phone numbers and web addresses
// ---------------------------------------------------------------------------

test('checkText catches a raw phone number however it is spaced or punctuated', () => {
  const contacts = lib.getContacts();
  const bad = [
    ['0800 123 4567', 'phone-number'],
    ['Ring 0800 123 4567 now.', 'phone-number'],
    ['0800.123.4567', 'phone-number'],
    ['0800, 123, 4567', 'phone-number'],
    ['0800-123-4567', 'phone-number'],
    ['(0800) 123 4567', 'phone-number'],
    ['(0800) 123-4567', 'phone-number'],
    ['0800  123   4567', 'phone-number'],
    ['0 8 0 0 1 2 3 4 5 6 7', 'phone-number'],
    ['08001234567', 'phone-number'],
    ['+44 800 123 4567', 'phone-number'],
    ['0800/123/4567', 'phone-number'],
    ['Text HELP to 87070.', 'phone-number'],
    ['Dial 1471 to check.', 'phone-number'],
    ['Call 150 for help.', 'phone-number'],
    ['Our number is 8080.', 'phone-number'],
    ['Helpline: 4321', 'phone-number'],
    ['Helpline (0800) and the rest', 'phone-number'],
    ['Text (87070) now', 'phone-number'],
    // Split up with words so that no group is long.
    ['Freephone 0800 then 123 then 4567.', 'phone-number'],
    ['It starts 0800 and you will be told the rest.', 'phone-number'],
    ['From abroad use +44 and then the rest.', 'phone-number'],
    // A number that IS in contacts.json must be written as its placeholder.
    ['Ring 159.', 'contact-not-placeholder'],
    ['Ring 0300 123 2040.', 'contact-not-placeholder'],
    ['0300.123.2040', 'contact-not-placeholder'],
    ['(0300) 123-2040', 'contact-not-placeholder'],
    ['The shop is on 01923 549008.', 'contact-not-placeholder'],
    ['Forward it to 7726.', 'contact-not-placeholder'],
    // A number built around a placeholder.
    ['0800 {bank_159} 1234', 'number-around-placeholder'],
    ['Ring {bank_159}1234.', 'number-around-placeholder'],
    ['Ring 0800 {scam_text_7726}.', 'number-around-placeholder'],
    ['{bank_159} {police_101}', 'number-around-placeholder'],
    ['{shop_phone}, 22', 'number-around-placeholder'],
  ];
  for (const [text, code] of bad) assert.ok(lib.checkText(text, contacts).includes(code), JSON.stringify(text) + ' should give ' + code + ', got ' + lib.checkText(text, contacts));
});

test('checkText catches a raw web or email address', () => {
  const contacts = lib.getContacts();
  const bad = [
    'Go to www.safe-bank.com now.',
    'Go to safe-bank.com now.',
    'Go to safe-bank.co.uk/login.',
    'Go to https://safe-bank.example.',
    'Go to http://10.0.0.1.',
    'Type WWW dot safe-bank into the bar.',
    'Go to safe-bank .com now.',
    'Go to safe-bank . com now.',
    'Go to safe-bank. com now.',
    'Go to safe-bank dot com now.',
    'Email help@safe-bank.example.',
    'Email help at safe-bank.org.',
    'Use reportfraud.police.uk to report it.',
    'See GOV.UK for more.',
  ];
  for (const text of bad) assert.ok(lib.checkText(text, contacts).includes('web-address'), JSON.stringify(text));
  const joined = [
    'See {report_fraud_web}/login.',
    'See {report_fraud_web}.evil.example for more.',
    'See secure-{report_fraud_web} for more.',
    'See www.{report_fraud_web} for more.',
    'Write to x{phishing_email}.',
  ];
  for (const text of joined) {
    const codes = lib.checkText(text, contacts);
    assert.ok(codes.includes('address-around-placeholder') || codes.includes('web-address'), JSON.stringify(text) + ' got ' + codes);
  }
});

test('checkText lets ordinary text through', () => {
  const contacts = lib.getContacts();
  const good = [
    'Ring your bank on {bank_159}, or the number on the back of your card.',
    'Report it to Report Fraud on {report_fraud_phone} or at {report_fraud_web}. In Scotland ring Police Scotland on {police_101}.',
    'Forward the text to {scam_text_7726} (free), then delete it. Forward the email to {phishing_email}.',
    'Check any firm on the FCA Register ({fca_register_web}) before you invest.',
    'Start from {gov_uk_web}, typed by you.',
    'For a credit-card purchase over 100 pounds, also ask about Section 75.',
    'Cover of up to 30,000 pounds.',
    'Since October 2024 banks may hold a payment for up to 4 working days.',
    'It replaced the old service on 4 December 2025.',
    'Records older than 24 months are removed.',
    'Hold the Alt key and press F4. Press the Windows key and R.',
    'If they set a PIN you do not know, you may have to wait 7 days.',
    'Help is at hand. Online banking is safe to use again. Support is free. Me too.',
    'Turn on 2-step verification.',
    'Which?: a report on fake helpline adverts (2024)',
    'A text message warning (2022)',
    "Say: 'I think I have been scammed.'",
  ];
  for (const text of good) assert.deepEqual(lib.checkText(text, contacts), [], JSON.stringify(text));
  assert.deepEqual(lib.checkText('', contacts), ['empty']);
  assert.deepEqual(lib.checkText(null, contacts), ['not-text']);
  assert.ok(lib.checkText(' padded ', contacts).includes('outer-space'));
  assert.ok(lib.checkText('a { stray', contacts).includes('bad-placeholder'));
  assert.ok(lib.checkText('Ring {bank_159}.', contacts, { noPlaceholders: true }).includes('placeholder-not-allowed'));
  assert.ok(lib.checkText('abcdef', contacts, { max: 5 }).includes('too-long'));
  // With no contacts given, every placeholder is unknown.
  assert.ok(lib.checkText('Ring {bank_159}.').includes('unknown-placeholder'));
});

test('no phone number or web address appears outside contacts.json', () => {
  // An independent, blunter check than the one in library.js, so the two cannot share a blind spot.
  const s = shipped();
  const values = s.contacts.contacts.filter((c) => c.kind !== 'name').map((c) => c.value);
  for (const [where, text] of strings(s.types, 'scam-types.json').concat(strings(s.advice, 'advice.json'))) {
    if (/\.(?:dated|schema)$/.test(where)) continue;
    const plain = text.replace(/\{[a-z0-9_]+\}/g, ' ');
    assert.doesNotMatch(plain, /\d[\d\s().-]{6,}\d/, where + ' has a long run of digits');
    assert.doesNotMatch(plain, /(?:^|[^\d,])0\d{2,}/, where + ' has a number starting with 0');
    assert.doesNotMatch(plain, /www|https?:|@/i, where + ' has an address');
    assert.doesNotMatch(plain, /[a-z0-9]\.(?:com|co|uk|org|net|gov|info|io)\b/i, where + ' has a domain');
    for (const v of values) {
      const re = new RegExp('(^|[^A-Za-z0-9])' + v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^A-Za-z0-9])');
      assert.doesNotMatch(plain, re, where + ' writes out the contact value ' + v);
    }
  }
});

test('a number or address planted anywhere in the two text files fails the check', () => {
  const plant = 'Ring the helpline on 0800 123 4567.';
  const spots = [
    [(c) => { c.types.types[5].how_it_works[0] = plant; }, 'scam-types.json', 'types[5].how_it_works[0]'],
    [(c) => { c.types.types[5].signs[0] = plant; }, 'scam-types.json', 'types[5].signs[0]'],
    [(c) => { c.types.types[5].if_happening_now[0] = plant; }, 'scam-types.json', 'types[5].if_happening_now[0]'],
    [(c) => { c.types.types[5].afterwards[0] = plant; }, 'scam-types.json', 'types[5].afterwards[0]'],
    [(c) => { c.types.types[5].next_time[0] = plant; }, 'scam-types.json', 'types[5].next_time[0]'],
    [(c) => { c.types.types[5].title = plant; }, 'scam-types.json', 'types[5].title'],
    [(c) => { c.types.types[5].summary = plant; }, 'scam-types.json', 'types[5].summary'],
    [(c) => { c.types.types[5].customer_story = plant; }, 'scam-types.json', 'types[5].customer_story'],
    [(c) => { c.types.types[5].tip = plant; }, 'scam-types.json', 'types[5].tip'],
    [(c) => { c.types.types[5].technician_note = plant; }, 'scam-types.json', 'types[5].technician_note'],
    [(c) => { c.types.types[5].synonyms[0] = '0800 123 4567'; }, 'scam-types.json', 'types[5].synonyms[0]'],
    [(c) => { c.types.types[5].sources = [plant]; }, 'scam-types.json', 'types[5].sources[0]'],
    [(c) => { c.types.types[5].pc_traces.text = plant; }, 'scam-types.json', 'types[5].pc_traces.text'],
    [(c) => { c.types.groups[0].ask = plant; }, 'scam-types.json', 'groups[0].ask'],
    [(c) => { c.types.groups[0].title = plant; }, 'scam-types.json', 'groups[0].title'],
    [(c) => { c.types.tricks[0].text = plant; }, 'scam-types.json', 'tricks[0].text'],
    [(c) => { c.types.case_tags.channel.values[0].label = plant; }, 'scam-types.json', 'case_tags.channel.values[0].label'],
    [(c) => { c.types.optional_case_tags.reported_to.label = plant; }, 'scam-types.json', 'optional_case_tags.reported_to.label'],
    [(c) => { c.types.case_rules[0] = plant; }, 'scam-types.json', 'case_rules[0]'],
    [(c) => { c.types.not_on_list.hint = plant; }, 'scam-types.json', 'not_on_list.hint'],
    [(c) => { c.types.remote_access_rule = plant + ' Unless it is us.'; }, 'scam-types.json', 'remote_access_rule'],
    [(c) => { c.types.pc_trace_levels['browser-only'] = plant; }, 'scam-types.json', 'pc_trace_levels.browser-only'],
    [(c) => { c.advice.items[3].title = plant; }, 'advice.json', 'items[3].title'],
    [(c) => { c.advice.items[3].tip = plant; }, 'advice.json', 'items[3].tip'],
    [(c) => { c.advice.items[3].report = plant; }, 'advice.json', 'items[3].report'],
    [(c) => { c.advice.top_ten[0].habit = plant; }, 'advice.json', 'top_ten[0].habit'],
    [(c) => { c.advice.read_aloud = plant; }, 'advice.json', 'read_aloud'],
    [(c) => { c.advice.first_hour[0] = plant; }, 'advice.json', 'first_hour[0]'],
    [(c) => { c.advice.topics.a = plant; }, 'advice.json', 'topics.a'],
    [(c) => { c.advice.evidence_levels.strong = plant; }, 'advice.json', 'evidence_levels.strong'],
    [(c) => { c.advice.safe_phrase.intro = plant; }, 'advice.json', 'safe_phrase.intro'],
    [(c) => { c.advice.safe_phrase.wallet_card.footer = plant; }, 'advice.json', 'safe_phrase.wallet_card.footer'],
    [(c) => { c.advice.safe_phrase.home_card.lines[0] = plant; }, 'advice.json', 'safe_phrase.home_card.lines[0]'],
    [(c) => { c.advice.safe_phrase.rules[0] = plant; }, 'advice.json', 'safe_phrase.rules[0]'],
    // Fields nobody thought of are swept as well.
    [(c) => { c.types.types[5].pc_traces.extra = { deep: [plant] }; }, 'scam-types.json', 'types[5].pc_traces.extra.deep[0]'],
    [(c) => { c.advice.new_block = { lines: [plant] }; }, 'advice.json', 'new_block.lines[0]'],
    [(c) => { c.types.tricks[0].extra = plant; }, 'scam-types.json', 'tricks[0].extra'],
  ];
  for (const [change, file, where] of spots) expectProblem(change, file, where, 'phone-number');
  expectProblem((c) => { c.types.types[5].afterwards[0] = 'Go to www.safe-bank.example and log in. Ring {bank_159}.'; }, 'scam-types.json', 'types[5].afterwards[0]', 'web-address');
  expectProblem((c) => { c.advice.items[3].report = 'Go to safe-bank .com and log in.'; }, 'advice.json', 'items[3].report', 'web-address');
});

// ---------------------------------------------------------------------------
// Banned wording and the settled rules
// ---------------------------------------------------------------------------

test('banned phrases are caught', () => {
  const contacts = lib.getContacts();
  const bad = [
    ['The Payment Systems Regulator makes banks refund you.', 'banned-phrase:payments-regulator'],
    ['Under PSR rules you are covered.', 'banned-phrase:payments-regulator'],
    ['Report it to Action Fraud.', 'banned-phrase:action-fraud'],
    ['Ring action  fraud today.', 'banned-phrase:action-fraud'],
    ['Report Fraud replaced Action Fraud. Tell Action Fraud today.', 'banned-phrase:action-fraud'],
    ['It is only fraud if the money went without your consent.', 'banned-phrase:only-fraud-if'],
    ['It only counts as fraud if you did not agree.', 'banned-phrase:only-fraud-if'],
    ['It is fraud only when money is taken without consent.', 'banned-phrase:only-fraud-if'],
    ['It is not fraud unless money went without consent.', 'banned-phrase:only-fraud-if'],
    ['Your bank must refund you.', 'banned-phrase:refund-promise'],
    ['Your bank will always reimburse you.', 'banned-phrase:refund-promise'],
    ['The bank has to pay you back.', 'banned-phrase:refund-promise'],
  ];
  for (const [text, code] of bad) assert.ok(lib.checkText(text, contacts).includes(code), JSON.stringify(text) + ' got ' + lib.checkText(text, contacts));
  const good = [
    'Report Fraud replaced Action Fraud on 4 December 2025.',
    'It was formerly Action Fraud.',
    'Being misled into paying is still something you can report.',
    'Ask your bank straight away whether it can be reimbursed. It often can be, but it is not automatic.',
    'Your bank will never ask you to move money to keep it safe.',
  ];
  for (const text of good) assert.deepEqual(lib.checkText(text, contacts), [], JSON.stringify(text));
  expectProblem((c) => { c.advice.items[0].report = 'Report it to Action Fraud straight away.'; }, 'advice.json', 'items[0].report', 'banned-phrase:action-fraud');
  expectProblem((c) => { c.types.types[0].signs[0] = 'It is only fraud if money went without consent.'; }, 'scam-types.json', 'types[0].signs[0]', 'banned-phrase:only-fraud-if');
  expectProblem((c) => { c.types.tricks[0].text = 'The Payment Systems Regulator covers this.'; }, 'scam-types.json', 'tricks[0].text', 'banned-phrase:payments-regulator');
});

test('the shipped text holds none of the banned wording', () => {
  const s = shipped();
  for (const [where, text] of strings(s.types, 'scam-types.json').concat(strings(s.advice, 'advice.json'))) {
    assert.doesNotMatch(text, /payment\s+systems?\s+regulator|\bPSR\b/i, where);
    assert.doesNotMatch(text, /action\s+fraud/i, where);
    assert.doesNotMatch(text, /only\s+(\w+\s+)?fraud\s+if|fraud\s+only\s+if/i, where);
    assert.doesNotMatch(text, /85,000/, where);
    // The only mention allowed is the technician's instruction not to use the word.
    if (!/(?:never|do not) call a named company a fraudster/i.test(text)) assert.doesNotMatch(text, /\bfraudster/i, where + ': never call anyone a fraudster');
  }
  // Report Fraud is the service named, and only the contacts table explains what it replaced.
  assert.ok(strings(s.types).some(([, t]) => /Report Fraud on \{report_fraud_phone\} or at \{report_fraud_web\}/.test(t)));
  assert.ok(strings(s.types).some(([, t]) => /In Scotland ring Police Scotland on \{police_101\}/.test(t)));
  assert.ok(s.contacts.contacts.some((c) => /replaced Action Fraud on 4 December 2025/.test(c.note)));
});

test('"no real company needs to connect" always carries the exception for support you chose', () => {
  const contacts = lib.getContacts();
  assert.ok(lib.checkText('No real company needs to connect to your computer.', contacts).includes('missing-shop-exception'));
  assert.ok(lib.checkText('No genuine firm needs remote access to your PC.', contacts).includes('missing-shop-exception'));
  assert.ok(lib.checkText('No company needs to see your screen.', contacts).includes('missing-shop-exception'));
  assert.deepEqual(lib.checkText('No real company needs to connect to your computer, unless it is us and you were expecting the call.', contacts), []);
  const rule = lib.getRemoteAccessRule();
  assert.match(rule, /No real company needs to connect to your computer/);
  assert.match(rule, /exception/);
  expectProblem((c) => { c.types.remote_access_rule = 'No real company needs to connect to your computer.'; }, 'scam-types.json', 'remote_access_rule', 'missing-shop-exception');
  expectProblem((c) => { c.types.types[0].next_time[0] = 'No real company needs to connect to your computer.'; }, 'scam-types.json', 'types[0].next_time[0]', 'missing-shop-exception');
  // Every shipped line that tells people never to let a caller connect names the exception.
  const s = shipped();
  for (const [where, text] of strings(s.types, 'types').concat(strings(s.advice, 'advice'))) {
    if (/^Never let anyone .*(connect to|onto) your computer/.test(text)) assert.match(text, /exception|unless/, where);
  }
});

test('money advice follows the settled rules', () => {
  const s = shipped();
  const all = strings(s.types).concat(strings(s.advice)).map(([, t]) => t);
  // Bank: ring 159. Card: chargeback, and Section 75 for a credit-card purchase over 100 pounds.
  assert.ok(all.some((t) => /Ring your bank on \{bank_159\}/.test(t)));
  assert.ok(all.some((t) => /chargeback/.test(t) && /credit-card (purchase|payment) over 100 pounds/.test(t) && /Section 75/.test(t)));
  // Bank transfers: ask at once whether it can be reimbursed; never a promise.
  assert.ok(all.some((t) => /bank transfer/.test(t) && /can be reimbursed/.test(t) && /not automatic/.test(t)));
  for (const t of all) {
    if (/reimburse/i.test(t)) assert.doesNotMatch(t, /\b(?:must|will|always)\s+(?:be\s+)?reimburse/i, t);
  }
  // Being misled into paying can be reported, to Report Fraud and to the Citizens Advice consumer helpline.
  const helpline = lib.getType('fake-support-number').afterwards.join(' ');
  assert.match(helpline, /misled/);
  assert.match(helpline, /\{report_fraud_phone\}/);
  assert.match(helpline, /\{citizens_advice_phone\}/);
  assert.equal(lib.getContact('citizens_advice_phone').value, '0808 223 1133');
});

test('the recovery-scam warning is on every report by default', () => {
  assert.deepEqual(lib.getReportAlways(), ['j1']);
  assert.match(lib.getAdvice('j1').report, /Nobody genuine charges up front to get your money back/);
  for (const t of lib.listTypes()) {
    const advice = lib.getAdviceForType(t.id);
    assert.ok(advice.some((a) => a.id === 'j1'), t.id + ' report has no recovery-scam warning');
    assert.deepEqual(advice.slice(0, t.advice.length).map((a) => a.id), t.advice, 'the type\'s own advice comes first, in order');
    assert.equal(new Set(advice.map((a) => a.id)).size, advice.length, 'no advice twice');
  }
  assert.deepEqual(lib.getAdviceForType('no-such-type'), []);
  expectProblem((c) => { c.advice.report_always = []; }, 'advice.json', 'report_always', 'recovery-warning');
  expectProblem((c) => { c.advice.report_always = ['a1']; }, 'advice.json', 'report_always', 'recovery-warning');
});

test('the safe phrase cards: two cards, and never a phrase', () => {
  const sp = lib.getSafePhrase();
  assert.deepEqual(Object.keys(sp), ['intro', 'wallet_card', 'home_card', 'rules']);
  // Wallet card: the steps, and no line to write the phrase on.
  assert.deepEqual(Object.keys(sp.wallet_card), ['title', 'lines', 'footer']);
  const wallet = [sp.wallet_card.title, sp.wallet_card.footer].concat(sp.wallet_card.lines).join(' ');
  assert.doesNotMatch(wallet, /phrase is|___|write/i);
  assert.match(wallet, /No phrase, no money/);
  assert.match(wallet, /hang up/);
  // A text or a message is answered by ringing, never by asking for the phrase there (review finding F07).
  assert.match(wallet, /If it is a text or a message, do not ask for the phrase there\. Ring them on the number you already have\./);
  assert.match(wallet, /After a call, ring them back on the number you already have/);
  assert.match(wallet, /On a call, ask: 'What is our safe phrase\?'/);
  // Home card: a labelled blank line to write the phrase by hand.
  assert.deepEqual(Object.keys(sp.home_card), ['title', 'write_in', 'lines']);
  assert.deepEqual(sp.home_card.write_in, ['Our phrase is:']);
  const home = sp.home_card.lines.join(' ');
  assert.match(home, /Never put it in a text/);
  assert.match(home, /Never tell it to a bank, the police or any company/);
  assert.match(home, /The person asking for help says the phrase/);
  assert.match(sp.intro, /face to face/);
  assert.match(sp.rules.join(' '), /never stores, shows or prints a safe phrase/);
  assert.match(sp.rules.join(' '), /face to face/);
  assert.match(sp.rules.join(' '), /Never send it by text/);
  // No example phrase is shipped anywhere for a customer to copy.
  for (const [where, text] of strings(readJson('advice.json'), 'advice')) assert.doesNotMatch(text, /such as '[a-z]+ [a-z]+ [a-z]+'/i, where);

  expectProblem((c) => { c.advice.safe_phrase.wallet_card.lines.push('Our phrase is written below.'); }, 'advice.json', 'safe_phrase.wallet_card', 'phrase-stored');
  expectProblem((c) => { c.advice.safe_phrase.wallet_card.lines.push('Phrase: ________'); }, 'advice.json', 'safe_phrase.wallet_card', 'phrase-stored');
  expectProblem((c) => { c.advice.safe_phrase.home_card.write_in = ['Our phrase is: blue kettle Friday']; }, 'advice.json', 'safe_phrase.home_card.write_in', 'phrase-stored');
  expectProblem((c) => { c.advice.safe_phrase.phrase = 'blue kettle Friday'; }, 'advice.json', 'safe_phrase.phrase', 'unknown-field');
  expectProblem((c) => { c.advice.safe_phrase.wallet_card.phrase = 'blue kettle Friday'; }, 'advice.json', 'safe_phrase.wallet_card.phrase', 'unknown-field');
  expectProblem((c) => { delete c.advice.safe_phrase.home_card; }, 'advice.json', 'safe_phrase.home_card', 'missing-field');
});

test('the top ten habits, the read-aloud paragraph and the first-hour steps are kept', () => {
  const ten = lib.getTopTen();
  assert.equal(ten.length, 10);
  ten.forEach((h, i) => {
    assert.equal(h.rank, i + 1);
    assert.ok(h.habit.length > 0 && lib.fill(h.habit).length <= 200);
    assert.ok(h.advice.length >= 1);
    for (const id of h.advice) assert.ok(lib.getAdvice(id), 'habit ' + h.rank + ' names ' + id);
  });
  assert.match(ten[1].habit, /unless it is us and you were expecting the call/);
  assert.match(ten[4].habit, /No phrase, no money/);
  const aloud = lib.getReadAloud();
  assert.match(aloud, /\{bank_159\}/);
  const words = lib.wordCount(lib.fill(aloud));
  assert.ok(words >= 100 && words <= 160, 'read-aloud is ' + words + ' words');
  const hour = lib.getFirstHour();
  assert.ok(hour.length >= 6 && hour.length <= 10);
  assert.match(hour.join(' '), /\{bank_159\}/);
  assert.match(hour.join(' '), /\{report_fraud_phone\}/);
  assert.match(hour.join(' '), /Nobody genuine charges up front/);
  expectProblem((c) => { c.advice.top_ten.pop(); }, 'advice.json', 'top_ten', 'top-ten');
  expectProblem((c) => { c.advice.top_ten[3].rank = 9; }, 'advice.json', 'top_ten[3].rank', 'top-ten');
});

test('advice items keep id, topic, title, tip, report and evidence level', () => {
  const topics = lib.getTopics();
  const levels = lib.getEvidenceLevels();
  assert.deepEqual(Object.keys(levels), ['strong', 'official', 'plausible']);
  assert.equal(Object.keys(topics).length, 12);
  for (const a of lib.listAdvice()) {
    assert.ok(topics[a.topic], a.id + ' topic');
    assert.ok(levels[a.evidence_level], a.id + ' evidence level');
    assert.ok(a.title.length > 0 && lib.fill(a.title).length <= 90);
    assert.ok(a.audience.length >= 1 && a.audience.every((x) => lib.AUDIENCES.includes(x)));
    assert.equal(lib.getAdvice(a.id), a);
  }
  assert.equal(lib.getAdvice('zz9'), null);
  // The two items the review said were missing.
  assert.match(lib.getAdvice('e11').title, /chargeback/);
  assert.match(lib.getAdvice('h6').tip, /Windows key and R/);
});

test('case tags and case-record rules', () => {
  const t = lib.getCaseTags();
  assert.deepEqual(Object.keys(t), ['case_tags', 'optional_case_tags', 'case_rules', 'not_on_list']);
  assert.deepEqual(Object.keys(t.case_tags), ['channel', 'pretended_to_be', 'hook', 'asked_for', 'payment_method', 'remote_tool', 'loss_band', 'outcome']);
  assert.deepEqual(Object.keys(t.optional_case_tags), ['found_on_pc', 'reported_to', 'tricks_used']);
  // The loss bands are the five in the approved sample, plus "would rather not say". Never an exact sum.
  assert.deepEqual(t.case_tags.loss_band.values.map((v) => v.id), ['none', 'under-100', '100-to-500', '500-to-5000', 'over-5000', 'not-said']);
  assert.ok(t.optional_case_tags.reported_to.values.some((v) => v.id === 'consumer-helpline'));
  assert.deepEqual(t.optional_case_tags.tricks_used.values.map((v) => v.id), lib.getTricks().map((x) => x.id));
  for (const block of [t.case_tags, t.optional_case_tags]) {
    for (const [key, g] of Object.entries(block)) {
      assert.ok(g.pick === 'one' || g.pick === 'many', key);
      const ids = g.values.map((v) => v.id);
      assert.equal(new Set(ids).size, ids.length, key + ' has a repeated id');
      for (const v of g.values) { assert.match(v.id, lib.ID_RE); assert.ok(v.label.length > 0); }
    }
  }
  const rules = t.case_rules.join(' ');
  assert.match(rules, /month \(YYYY-MM\)/);
  assert.match(rules, /loss band/);
  assert.match(rules, /No name/);
  assert.match(rules, /personal data/);
  assert.match(rules, /USB stick only/);
  assert.match(rules, /never synced, uploaded or logged/);
  assert.match(rules, /counts only/);
  assert.match(rules, /24 months/);
  assert.doesNotMatch(rules, /anonymous/i);
  assert.equal(t.not_on_list.label, 'Not on the list');
  assert.match(t.not_on_list.hint, /No names, no numbers of any kind, no amounts, no addresses/);
  assert.match(rules, /never kept longer than 24 months/);
});

test('pc_traces levels never let the story alone skip the check', () => {
  const levels = lib.getPcTraceLevels();
  assert.deepEqual(Object.keys(levels), lib.PC_TRACE_LEVELS);
  for (const k of ['browser-only', 'online-account', 'nothing-on-pc']) assert.match(levels[k], /ask (first )?whether anyone connected or anything was installed/, k);
  assert.match(levels['nothing-on-pc'], /Never skip the check on the story alone/);
  assert.equal(lib.getType('invoice-ceo-fraud').pc_traces.level, 'online-account');
  assert.ok(lib.getType('clickfix-paste-command').pc_traces.sections.includes('RAT'));
});

test('public repository: no figures or details from a real case', () => {
  // The owner's printer-helpline job is where this started. Its sums must not be in the public library.
  const text = strings(shipped().types).map(([, t]) => t).join('\n');
  assert.doesNotMatch(text, /\b200 pounds\b/);
  assert.doesNotMatch(text, /\b99 pounds\b/);
  assert.doesNotMatch(text, /seen by the shop/i);
  assert.doesNotMatch(strings(shipped().advice).map(([, t]) => t).join('\n'), /\b(?:99|200) pounds\b/);
});

// ---------------------------------------------------------------------------
// fill()
// ---------------------------------------------------------------------------

test('fill() resolves placeholders from the shipped contacts', () => {
  assert.equal(lib.fill('Ring {bank_159}.'), 'Ring 159.');
  assert.equal(lib.fill('Report Fraud: {report_fraud_phone} or {report_fraud_web}. Scotland: {police_101}.'),
    'Report Fraud: 0300 123 2040 or reportfraud.police.uk. Scotland: 101.');
  assert.equal(lib.fill('Ring {shop_name} on {shop_phone}.'), 'Ring Technical Merritt on 01923 549008.');
  assert.equal(lib.fill('{bank_159} and {bank_159}'), '159 and 159');
  assert.equal(lib.fill('Nothing to fill.'), 'Nothing to fill.');
  assert.equal(lib.fill(''), '');
  // Every text in the library fills cleanly, leaving no brace behind.
  const s = shipped();
  for (const [where, text] of strings(s.types, 'types').concat(strings(s.advice, 'advice'))) {
    assert.doesNotMatch(lib.fill(text), /[{}]/, where);
  }
});

test('fill() throws on an unknown placeholder or a stray brace', () => {
  assert.throws(() => lib.fill('Ring {nope}.'), /unknown placeholder \{nope\}/);
  assert.throws(() => lib.fill('Ring {BANK_159}.'), /unknown placeholder/);
  assert.throws(() => lib.fill('Ring {}.'), /unknown placeholder/);
  assert.throws(() => lib.fill('Ring {bank_159.'), /stray/);
  assert.throws(() => lib.fill('Ring bank_159}.'), /stray/);
  assert.throws(() => lib.fill('{{bank_159}}'), /stray|unknown/);
  assert.throws(() => lib.fill(42), TypeError);
  assert.throws(() => lib.fill(undefined), TypeError);
});

test('fill() takes other contacts when given them, and never falls back for a missing one', () => {
  assert.equal(lib.fill('Ring {a_b}.', { a_b: '123' }), 'Ring 123.');
  assert.equal(lib.fill('Ring {a_b}.', { a_b: { value: '123' } }), 'Ring 123.');
  assert.equal(lib.fill('Ring {a_b}.', [{ id: 'a_b', value: '123' }]), 'Ring 123.');
  assert.equal(lib.fill('Ring {a_b}.', { contacts: [{ id: 'a_b', value: '123' }] }), 'Ring 123.');
  assert.equal(lib.fill('Ring {a_b}.', new Map([['a_b', '123']])), 'Ring 123.');
  assert.throws(() => lib.fill('Ring {bank_159}.', { a_b: '123' }), /unknown placeholder \{bank_159\}/);
  assert.throws(() => lib.fill('Ring {bank_159}.', {}), /unknown placeholder/);
  // A value is put in as it stands: a value that looks like a placeholder is not filled again.
  assert.throws(() => lib.fill('{a}', { a: '{b}', b: 'x' }), /stray/);
  // Names on Object.prototype are not contacts.
  assert.throws(() => lib.fill('{constructor}', {}), /unknown placeholder/);
  assert.throws(() => lib.fill('{toString}'), /unknown placeholder/);
});

test('fillDeep() fills every string in a copy and leaves the original alone', () => {
  const type = lib.getType('bank-safe-account-call');
  const filled = lib.fillDeep(type);
  assert.notEqual(filled, type);
  assert.equal(filled.id, type.id);
  assert.match(filled.tip, /ring 159/);
  assert.match(type.tip, /\{bank_159\}/);
  for (const [where, text] of strings(filled, 'filled')) assert.doesNotMatch(text, /[{}]/, where);
  assert.equal(strings(filled).length, strings(type).length);
  assert.deepEqual(lib.fillDeep(['{x}', { y: '{x}', n: 3, z: null }], { x: '1' }), ['1', { y: '1', n: 3, z: null }]);
  assert.throws(() => lib.fillDeep({ a: ['{nope}'] }), /unknown placeholder/);
});

test('placeholdersIn() lists the placeholders in order', () => {
  assert.deepEqual(lib.placeholdersIn('Ring {bank_159} or {police_101}, then {bank_159}.'), ['bank_159', 'police_101', 'bank_159']);
  assert.deepEqual(lib.placeholdersIn('None here.'), []);
  assert.deepEqual(lib.placeholdersIn(null), []);
});

// ---------------------------------------------------------------------------
// Loading: once, and fail closed
// ---------------------------------------------------------------------------

function fakeFiles(change) {
  const files = { 'scam-types.json': fs.readFileSync(path.join(DIR, 'scam-types.json'), 'utf8'), 'advice.json': fs.readFileSync(path.join(DIR, 'advice.json'), 'utf8'), 'contacts.json': fs.readFileSync(path.join(DIR, 'contacts.json'), 'utf8') };
  if (change) change(files);
  const calls = [];
  const readFile = (p) => {
    const name = path.basename(p);
    calls.push(name);
    if (!(name in files)) { const e = new Error('ENOENT: no such file, open ' + p); e.code = 'ENOENT'; throw e; }
    return files[name];
  };
  return { readFile, calls };
}
const edit = (files, name, change) => { const o = JSON.parse(files[name]); change(o); files[name] = JSON.stringify(o); };

test('the files are read and checked once', () => {
  const { readFile, calls } = fakeFiles();
  const l = lib.createLibrary({ dir: '/nowhere', readFile });
  assert.deepEqual(calls, [], 'nothing is read until it is needed');
  l.getGroups(); l.getType('recovery-scam'); l.searchTypes('printer'); l.getAdvice('a1'); l.fill('{bank_159}'); l.load(); l.getContacts();
  assert.deepEqual(calls.slice().sort(), ['advice.json', 'contacts.json', 'scam-types.json']);
});

test('a byte-order mark at the start of a file is tolerated', () => {
  const { readFile } = fakeFiles((f) => { f['contacts.json'] = '\uFEFF' + f['contacts.json']; });
  assert.equal(lib.createLibrary({ readFile }).load().typeCount, TYPE_COUNT);
});

test('fail closed: a missing file stops the load and the error names the file', () => {
  for (const name of ['scam-types.json', 'advice.json', 'contacts.json']) {
    const { readFile } = fakeFiles((f) => { delete f[name]; });
    const l = lib.createLibrary({ dir: '/secret/path/on/disk', readFile });
    assert.throws(() => l.load(), (e) => {
      assert.match(e.message, /^Scam library: /);
      assert.ok(e.message.includes(name), e.message);
      assert.match(e.message, /missing or could not be read/);
      assert.ok(!e.message.includes('/secret/path'), 'the error does not leak the folder');
      return true;
    });
    // Nothing is half-loaded: every reader throws, and keeps throwing.
    assert.throws(() => l.getGroups(), /Scam library/);
    assert.throws(() => l.getType('recovery-scam'), /Scam library/);
    assert.throws(() => l.searchTypes('printer'), /Scam library/);
    assert.throws(() => l.getAdvice('a1'), /Scam library/);
    assert.throws(() => l.fill('{bank_159}'), /Scam library/);
    assert.throws(() => l.getContacts(), /Scam library/);
  }
});

test('fail closed: damaged JSON stops the load and the error names the file', () => {
  for (const name of ['scam-types.json', 'advice.json', 'contacts.json']) {
    const { readFile } = fakeFiles((f) => { f[name] = f[name].slice(0, 200); });
    assert.throws(() => lib.createLibrary({ readFile }).load(), (e) => e.message.includes(name) && /not valid JSON/.test(e.message));
  }
  const { readFile } = fakeFiles((f) => { f['advice.json'] = '[]'; });
  assert.throws(() => lib.createLibrary({ readFile }).load(), /advice\.json: \(file\): wrong kind of value/);
});

test('fail closed: a broken rule stops the load and the error names the file and the field', () => {
  const cases = [
    ['scam-types.json', (o) => { o.types[3].tip = 'x'.repeat(200); }, /scam-types\.json: types\[3\]\.tip: is longer than its limit/, 'too-long'],
    ['scam-types.json', (o) => { o.types[0].afterwards[1] = 'Ring the helpline on 0800 123 4567.'; }, /scam-types\.json: types\[0\]\.afterwards\[1\]: has a raw phone number/, 'phone-number'],
    ['scam-types.json', (o) => { delete o.types[2].signs; }, /scam-types\.json: types\[2\]\.signs: a required field is missing/, 'missing-field'],
    ['scam-types.json', (o) => { o.types[2].signs = ['Only one.']; }, /scam-types\.json: types\[2\]\.signs: too few or too many entries/, 'count'],
    ['scam-types.json', (o) => { o.types[2].advice = ['zz9']; }, /scam-types\.json: types\[2\]\.advice\[0\]: names an advice item that does not exist/, 'unknown-advice'],
    ['advice.json', (o) => { o.items[4].report = 'See www.safe-bank.example for help.'; }, /advice\.json: items\[4\]\.report: has a raw web or email address/, 'web-address'],
    ['advice.json', (o) => { o.items[4].tip = 'Ring {no_such_contact}.'; }, /advice\.json: items\[4\]\.tip: uses a \{placeholder\} that is not in contacts\.json/, 'unknown-placeholder'],
    ['contacts.json', (o) => { o.contacts[1].checked = ''; }, /contacts\.json: contacts\[1\]\.checked: not a real date/, 'date'],
    ['contacts.json', (o) => { o.schema = 'something-else'; }, /contacts\.json: schema: /, 'schema'],
  ];
  for (const [name, change, pattern, code] of cases) {
    const { readFile } = fakeFiles((f) => edit(f, name, change));
    const l = lib.createLibrary({ readFile });
    assert.throws(() => l.load(), (e) => {
      assert.match(e.message, /^Scam library failed its checks and was not loaded\. /);
      assert.match(e.message, pattern);
      assert.ok(Array.isArray(e.problems) && e.problems.some((p) => p.file === name && p.code === code));
      return true;
    });
    assert.throws(() => l.getGroups(), /was not loaded/);
  }
});

test('problem messages never repeat the offending value', () => {
  const secret = 'Ring 0800 123 4567 and ask for Mr Example of 1 Example Street.';
  const problems = broken((c) => { c.types.types[0].summary = secret; c.advice.items[0].report = secret; c.contacts.contacts[0].note = secret; });
  assert.ok(problems.length >= 3);
  for (const p of problems) {
    assert.ok(!p.message.includes('0800'), p.message);
    assert.ok(!p.message.includes('Example'), p.message);
  }
});

test('validateLibrary() copes with rubbish without throwing', () => {
  for (const v of [undefined, null, 42, 'text', [], {}, { types: 1, advice: 'x', contacts: [] }, { types: {}, advice: {}, contacts: {} },
    { types: { types: [null, 1, 'x'], groups: [null], tricks: [3], case_tags: 5 }, advice: { items: [null, 2], top_ten: 'x', safe_phrase: [] }, contacts: { contacts: [null, 7] } }]) {
    const problems = lib.validateLibrary(v);
    assert.ok(Array.isArray(problems) && problems.length > 0);
    for (const p of problems) assert.deepEqual(Object.keys(p), ['file', 'path', 'code', 'message']);
  }
});

test('what the library hands out cannot be changed by the caller', () => {
  const t = lib.getType('fake-support-number');
  assert.ok(Object.isFrozen(t) && Object.isFrozen(t.how_it_works) && Object.isFrozen(t.pc_traces));
  assert.throws(() => { t.afterwards.push('Ring 0800 123 4567.'); }, TypeError);
  assert.throws(() => { t.title = 'x'; }, TypeError);
  assert.ok(Object.isFrozen(lib.getContacts()[0]));
  assert.ok(Object.isFrozen(lib.getSafePhrase().home_card.write_in));
  assert.ok(Object.isFrozen(lib.getGroups()));
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const first = (text) => lib.searchTypes(text)[0];

test('search: the owner\'s three scenarios are found', () => {
  // 1. A helpline number found by searching: HP printer, a price of 200 pounds that dropped to 99.
  assert.equal(first('I searched for the HP printer helpline and rang the number. They wanted 200 pounds then dropped it to 99.'), 'fake-support-number');
  assert.equal(first('helpline number found by searching'), 'fake-support-number');
  assert.equal(first('HP printer'), 'fake-support-number');
  assert.equal(first('the price dropped when I said no'), 'fake-support-number');
  // 2. A call from "your broadband provider".
  assert.equal(first('a call from your broadband provider'), 'broadband-provider-call');
  assert.equal(first('someone rang saying they were my broadband provider and my router was hacked'), 'broadband-provider-call');
  // 3. An Amazon Prime refund call ending in "we refunded too much".
  assert.equal(first('Amazon Prime refund call, then they said we refunded too much'), 'amazon-prime-refund-call');
  assert.equal(first('we refunded too much'), 'amazon-prime-refund-call');
  assert.equal(first('they said they refunded me too much and he would lose his job'), 'amazon-prime-refund-call');
});

test('search: synonyms and brand names', () => {
  assert.equal(first('printer'), 'fake-support-number');
  assert.equal(first('Amazon'), 'amazon-prime-refund-call');
  assert.equal(first('broadband'), 'broadband-provider-call');
  assert.equal(first('refund'), 'amazon-prime-refund-call');
  assert.equal(first('BT'), 'broadband-provider-call');
  assert.equal(first('Microsoft'), 'microsoft-cold-call');
  assert.equal(first('Norton'), 'fake-antivirus-renewal-invoice');
  assert.equal(first('Royal Mail'), 'parcel-delivery-text');
  assert.equal(first('HMRC'), 'official-body-phishing');
  assert.equal(first('grandson'), 'voice-clone-family-emergency');
  assert.equal(first('passport'), 'copycat-government-site');
  assert.equal(first('landline going digital'), 'digital-landline-switchover-call');
  assert.equal(first('Hi Mum'), 'hi-mum-hi-dad');
  assert.equal(first('webcam'), 'sextortion-email');
  assert.equal(first('prove you are human'), 'clickfix-paste-command');
  assert.equal(first('no signal'), 'sim-swap-number-porting');
  assert.equal(first('get my money back'), 'recovery-scam');
  // Words in the story, the title and the signs are found as well as synonyms.
  assert.equal(first('red warning do not switch off'), 'scareware-popup');
  assert.equal(first('roof tiles'), 'doorstep-caller');
  assert.ok(lib.searchTypes('refund').includes('fake-antivirus-renewal-invoice'));
  assert.ok(lib.searchTypes('BT').includes('digital-landline-switchover-call'));
  assert.ok(lib.searchTypes('Microsoft').includes('scareware-popup'));
});

test('scam watch additions: contact after a data breach, council tax emails, and a faked police number', () => {
  const all = (t) => [t.title, t.summary, t.tip].concat(t.how_it_works, t.signs, t.if_happening_now, t.afterwards, t.next_time).map((s) => lib.fill(s)).join(' ');

  // 1. A new type: contact that follows a company data breach.
  const breach = lib.getType('data-breach-follow-up');
  assert.equal(breach.group, 'message');
  for (const q of ['data breach', 'cyber attack', 'hacked company', 'my details were stolen']) assert.equal(first(q), 'data-breach-follow-up', q);
  // Fix of 20 December 2026 (review F1): phrases about a live scam still find the live scam's type, which is not
  // "nothing-on-pc". "knew my details" and "compensation" were taken out of the search words for this reason.
  assert.equal(first('someone from the bank knew my details and asked for a code'), 'bank-safe-account-call');
  assert.notEqual(first('compensation'), 'data-breach-follow-up');
  const breachText = all(breach);
  assert.match(breachText, /is not proved genuine/, 'knowing your details proves nothing');
  assert.match(breachText, /Do not use a link or a phone number from the message/);
  // Review F3: a number from a source that existed before the contact, never "a letter you already had".
  assert.match(breachText, /a bill or statement from before this happened/);
  assert.doesNotMatch(breachText, /you already had/);
  assert.match(breachText, /If you used that password anywhere else, change it there too/);
  assert.match(breachText, /2-step verification/);
  assert.match(breachText, /Watch your bank and card statements/);
  // Review F6: the sources name the company, the bank and the police as poses; letters, compensation and fees have no source.
  assert.ok(breach.if_happening_now.some((s) => s.includes('{bank_159}') && s.includes('{police_101}') && /Wait five minutes or use another phone/.test(s)));
  assert.ok(breach.default_tags.pretended_to_be.includes('police-or-fraud-team'));
  assert.doesNotMatch(breachText, /compensation|letter|government/i);
  assert.ok(!breach.default_tags.channel.includes('post'));
  // Review F11: nothing reads as a promise of safety.
  assert.doesNotMatch(breachText, /does not open the others/);
  // Money back by bank transfer: ask at once, often possible, never promised.
  assert.match(breachText, /It often can be, but it is not automatic/);
  // The line about connecting carries the exception for the shop.
  const connect = breach.if_happening_now.find((s) => /connect to your computer/.test(s));
  assert.ok(connect.endsWith('The one exception is us, when you asked for help and were expecting the call.'), connect);
  // Most of these never touch the PC, and the record says so, but the story alone never skips the check.
  assert.equal(breach.pc_traces.level, 'nothing-on-pc');
  assert.match(breach.pc_traces.text, /^Usually nothing on the PC\./);
  // Review F2: the story alone never clears the PC.
  assert.doesNotMatch(breach.pc_traces.text + ' ' + breach.technician_note, /not from this computer|relief/);
  assert.match(breach.technician_note, /Say so only after the check/);
  assert.ok(breach.pc_traces.sections.includes('RAT'), 'some of these lead to a remote-access request');
  // The credit report and Cifas routes are the ones the library already carried, with Cifas through its placeholder.
  assert.ok(breach.afterwards.some((s) => s.includes('{cifas_web}') && /There is a fee/.test(s)));
  // Review F7: Cifas only when identity details were taken, not for everyone whose details were in a breach.
  assert.ok(breach.afterwards.some((s) => s.includes('{cifas_web}') && /date of birth, passport or driving licence/.test(s)));
  // Review F4 and F5: the house wording for the PC check, and Report Fraud on a line of its own.
  assert.ok(breach.afterwards.includes('If anyone connected, have the PC checked for remote-control programs before you use it for banking again.'));
  assert.ok(!breach.afterwards.some((s) => s.includes('{scam_text_7726}') && s.includes('{report_fraud_phone}')));
  assert.ok(breach.advice.includes('b6') && breach.advice.includes('k5'));
  // Public repository: no company is named as hacked, and no brand as the one imitated.
  const brands = /\b(?:Amazon|Microsoft|BT|Sky|Virgin|TalkTalk|HMRC|DVLA|DWP|NHS|Royal Mail|Evri|DPD|PayPal|Apple|Google|Facebook|WhatsApp)\b/;
  assert.doesNotMatch(breachText + ' ' + breach.synonyms.join(' ') + ' ' + breach.technician_note, brands);
  assert.match(breach.technician_note, /Do not name a company as hacked unless the customer already has its own letter or email saying so/);
  assert.equal(breach.sources.length, 2, 'two sources named (a count cannot show they are independent; the scam watch notes say they are)');

  // The advice item that goes with it.
  const b6 = lib.getAdvice('b6');
  assert.equal(b6.topic, 'b');
  assert.match(b6.report, /knowing your details proves nothing/);
  assert.doesNotMatch(lib.fill(b6.tip + ' ' + b6.report), brands);

  // 2. Council tax refund or credit emails, on the type for fake messages from official bodies.
  const official = lib.getType('official-body-phishing');
  assert.match(official.title, /or a council/);
  assert.match(official.summary, /council tax refund/);
  assert.ok(official.signs.some((s) => /council tax account is in credit/.test(s)));
  assert.ok(official.next_time.some((s) => /^For council tax, check with the council yourself/.test(s)));
  assert.equal(first('council tax'), 'official-body-phishing');
  assert.equal(first('council tax refund'), 'official-body-phishing');
  assert.equal(first('HMRC'), 'official-body-phishing', 'the old search words still lead here');

  // 3. A call that shows a real police number, with or without a courier.
  const courier = lib.getType('courier-fraud');
  assert.match(courier.summary, /a real police number on your phone, and some never send a courier/);
  assert.ok(courier.signs.some((s) => /real police number/.test(s) && /can be faked/.test(s)));
  assert.ok(courier.if_happening_now.some((s) => s.includes('{police_101}') && /ask whether the call was genuine/.test(s)));
  assert.match(courier.if_happening_now[0], /Wait five minutes, or use a different phone/);
  // Review F8: callers who ask for bank details or a transfer and send no courier.
  assert.ok(courier.afterwards.some((s) => s.includes('{bank_159}') && /gave bank or card details, or moved money/.test(s)));
  assert.ok(courier.afterwards.some((s) => /It often can be, but it is not automatic/.test(s)));
  assert.ok(lib.getType('bank-safe-account-call').signs.some((s) => /of the police/.test(s) && /can be faked/.test(s)));
  assert.equal(first('police number'), 'courier-fraud');
  assert.ok(lib.searchTypes('spoofed number').slice(0, 2).includes('courier-fraud'));
  assert.ok(lib.searchTypes('spoofed number').slice(0, 2).includes('bank-safe-account-call'));
  const b3 = lib.getAdvice('b3');
  assert.match(b3.tip, /the police/);
  assert.match(b3.report, /wait five minutes or use another phone, then ring \{police_101\}/);
  for (const id of ['courier-fraud', 'bank-safe-account-call']) assert.ok(lib.getType(id).advice.includes('b3'), id + ' links the caller-display advice');
});

test('search: every type can be found by its own title and by its customer story', () => {
  for (const t of lib.listTypes()) {
    assert.equal(first(lib.fill(t.title)), t.id, 'title of ' + t.id);
    assert.ok(lib.searchTypes(lib.fill(t.customer_story)).slice(0, 2).includes(t.id), 'story of ' + t.id);
  }
});

test('search: ranked ids, tolerant of case, endings and half-typed words', () => {
  const all = lib.searchTypes('refund');
  assert.ok(all.length >= 2);
  assert.equal(new Set(all).size, all.length);
  for (const id of all) assert.ok(TYPE_IDS.includes(id));
  assert.deepEqual(lib.searchTypes('PRINTER'), lib.searchTypes('printer'));
  assert.deepEqual(lib.searchTypes('  printer!!  '), lib.searchTypes('printer'));
  assert.equal(first('printers'), 'fake-support-number');
  assert.equal(first('refunded'), 'amazon-prime-refund-call');
  assert.equal(first('broadb'), 'broadband-provider-call');
  assert.equal(first('amaz'), 'amazon-prime-refund-call');
  assert.deepEqual(lib.searchTypes('refund', 1), ['amazon-prime-refund-call']);
  assert.equal(lib.searchTypes('refund', 2).length, 2);
  assert.deepEqual(lib.searchTypes('refund', 0), all);
  // A phone number typed into the box matches what the contacts fill in, never a raw number in the text.
  assert.deepEqual(lib.searchTypes('0800 123 4567'), []);
});

test('search: nothing useful typed gives nothing back', () => {
  assert.deepEqual(lib.searchTypes(''), []);
  assert.deepEqual(lib.searchTypes('   '), []);
  assert.deepEqual(lib.searchTypes('the and of'), []);
  assert.deepEqual(lib.searchTypes('zzzzqqqq'), []);
  assert.deepEqual(lib.searchTypes('?!'), []);
  assert.deepEqual(lib.searchTypes(null), []);
  assert.deepEqual(lib.searchTypes(undefined), []);
  assert.deepEqual(lib.searchTypes(42), []);
  assert.deepEqual(lib.searchTypes({}), []);
});

// ---------------------------------------------------------------------------
// The module's surface, which three builders work from
// ---------------------------------------------------------------------------

test('exports', () => {
  const fns = ['load', 'getMeta', 'getGroups', 'getType', 'listTypes', 'searchTypes', 'getAdvice', 'listAdvice', 'getAdviceForType', 'getReportAlways',
    'getTricks', 'getTrick', 'getCaseTags', 'getPcTraceLevels', 'getRemoteAccessRule', 'getContacts', 'getContact', 'getSafePhrase', 'getTopTen',
    'getReadAloud', 'getFirstHour', 'getTopics', 'getEvidenceLevels', 'fill', 'fillDeep', 'placeholdersIn', 'wordCount', 'checkText', 'validateLibrary', 'createLibrary'];
  for (const name of fns) assert.equal(typeof lib[name], 'function', name);
  assert.deepEqual(lib.FILES, { types: 'scam-types.json', advice: 'advice.json', contacts: 'contacts.json' });
  assert.equal(lib.LIMITS.tipChars, 160);
  assert.equal(lib.LIMITS.reportWords, 80);
  assert.equal(lib.getTricks().length, 8);
  assert.equal(lib.getTrick('price-drop').id, 'price-drop');
  assert.equal(lib.getTrick('nope'), null);
});
