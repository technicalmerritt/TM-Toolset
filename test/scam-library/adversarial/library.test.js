'use strict';

// Adversarial review of src/main/scam/library/library.js.
// Run:  node --test test/scam-library/adversarial/
//
// Each attack plants one piece of text in a copy of the shipped library and
// asks validateLibrary whether the library would still load. The safe answer
// is always "no". Tests named FIXED failed when the review was written (they
// were named BREAK: the planted text got through) and pass since the fix round.
// Everything planted is synthetic (see helpers.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { DIR, shipped } = require('./helpers.js');
const L = require(path.join(DIR, 'library.js'));

// Where a planted line goes. Each place is text a customer or member reads.
const PLACES = {
  'how it works line': (o, s) => { o.types.types[0].how_it_works[0] = s; },
  'report text': (o, s) => { o.advice.items[0].report = s; },
  'tray tip': (o, s) => { o.advice.items[0].tip = s; },
};

function problemsWith(place, text) {
  const o = shipped();
  PLACES[place](o, text);
  return L.validateLibrary(o);
}

// The planted text must be refused in every place it is tried.
function mustBeRefused(text, places) {
  for (const place of places || Object.keys(PLACES)) {
    const problems = problemsWith(place, text);
    assert.ok(problems.length > 0, 'the library still loads with this planted in a ' + place + ': ' + JSON.stringify(text));
  }
}

test('baseline: the shipped library has no problems, so every failure below is the planted text', () => {
  assert.deepEqual(L.validateLibrary(shipped()), []);
});

// ---------------------------------------------------------------------------
// Phone numbers
// ---------------------------------------------------------------------------

test('HOLDS: a raw phone number is refused however its digits are separated', () => {
  for (const n of [
    '07700 900123', '07700900123', '07700.900.123', '07700, 900, 123', '07700-900-123', '07700/900/123', '07700_900_123',
    '(07700) 900 123', '0 7 7 0 0 9 0 0 1 2 3', '07700  900  123', '07700 * 900 * 123', '07700=900=123', '07700:900:123',
    '+44 7700 900123', '0044 7700 900123', '7700 900123',
  ]) mustBeRefused('If you are worried, ring ' + n + ' today.');
});

test('HOLDS: full-width digits, zero-width characters, look-alike letters from other alphabets and odd spaces are refused', () => {
  for (const s of [
    'Ring \uFF10\uFF17\uFF17\uFF10\uFF10 \uFF19\uFF10\uFF10\uFF11\uFF12\uFF13 today.',     // full-width digits
    'Ring 077\u200B00 900\u200B123 today.',                                                   // zero-width space
    'Ring 07700\u00A0900123 today.',                                                          // no-break space
    'Ring \u0660\u0667\u0667\u0660\u0660 \u0669\u0660\u0660\u0661\u0662\u0663 today.',     // Arabic-Indic digits
    'Go to ex\u0430mple.com today.',                                                          // Cyrillic a
    'Ring us\u2028on 07700 900123.',                                                          // line separator
    'Ring us\ton the usual number.',                                                          // tab
    'Ring us\non the usual number.',                                                          // line break
  ]) mustBeRefused(s);
});

test('HOLDS: a number built around a contact placeholder is refused', () => {
  for (const s of [
    'Ring 0800 {bank_159} 1234 today.',
    'Ring {bank_159}{police_101} today.',
    'Ring {bank_159} {police_101} today.',
    'Ring 07700 {emergency_999} 123 today.',
    'Ring {shop_phone}5 today.',
    'Ring 1 5 9 today.',
    'Ring 01923549008 today.',
  ]) mustBeRefused(s);
});

test('FIXED: letters standing in for digits get a phone number through (O for 0, l for 1)', () => {
  // Printed in most sans-serif typefaces this reads as 0800 111 6768.
  mustBeRefused('Our fraud team is on O8OO lll 6768.');
});

test('FIXED: digits with one short word between the groups get a phone number through', () => {
  mustBeRefused('Our fraud team: 0 then 800 then 111 then 6768.');
});

test('FIXED: digits with a single letter between the groups get a phone number through', () => {
  mustBeRefused('Our fraud team answers on 800x111x6768, with 0 in front.');
});

test('FIXED: a phone number split across consecutive "how it works" lines gets through', () => {
  // The report prints these as a numbered list, one under the other.
  const o = shipped();
  o.types.types[0].how_it_works = ['The number they give you starts with 0', '800 and', '111 and', '6768.'];
  assert.ok(L.validateLibrary(o).length > 0, 'four lines that read 0 / 800 / 111 / 6768 down the page were accepted');
});

test('FIXED: an extension or menu number can be hung on a contact number', () => {
  mustBeRefused('Ring {shop_phone} ext 4471 and ask for the refunds desk.');
});

// ---------------------------------------------------------------------------
// Web and email addresses
// ---------------------------------------------------------------------------

test('HOLDS: plain and lightly disguised web and email addresses are refused', () => {
  for (const s of [
    'Go to refund-desk.example.com today.', 'Go to www refund-desk today.', 'Go to hxxp://refund-desk today.',
    'Go to refund-desk dot com today.', 'Go to refund-desk .com today.', 'Go to refund-desk. com today.',
    'Go to refund-desk DOT CO DOT UK today.', 'Write to desk@refund-desk today.', 'Go to 192.168.10.20 today.',
    'Go to {gov_uk_web}/refund today.', 'Go to pay-{gov_uk_web} today.', 'Go to {gov_uk_web}.refund-desk today.',
    'Go to {shop_name}.com today.',
  ]) mustBeRefused(s);
});

test('FIXED: "dot" with an ending that is not on the short list gets a web address through', () => {
  for (const s of ['Claim at refund-desk dot ai today.', 'Claim at refund-desk dot link today.', 'Claim at refund-desk dot zip today.']) mustBeRefused(s);
});

test('FIXED: a space before the dot, with an ending that is not on the short list, gets a web address through', () => {
  for (const s of ['Claim at refund-desk .zip today.', 'Claim at refund-desk .click today.', 'Claim at refund-desk. link today.']) mustBeRefused(s);
});

test('FIXED: "(dot)", "[.]" and "dot-com" get a web address through', () => {
  for (const s of ['Claim at refund-desk (dot) com today.', 'Claim at refund-desk[.]com today.', 'Claim at refund-desk dot-com today.']) mustBeRefused(s);
});

test('FIXED: an email address written with "at" and an unlisted ending gets through', () => {
  mustBeRefused('Write to refunds at refund-desk dot ai today.');
});

test('FIXED: a path can be hung on a web address placeholder after a space', () => {
  mustBeRefused('Go to {gov_uk_web} /refund-claim-form and fill it in.');
});

test('FIXED: a contact of kind "name" is not checked as text, so it can carry a web address into every line that uses it', () => {
  const o = shipped();
  o.contacts.contacts.find((c) => c.id === 'shop_name').value = 'Refund Desk at refund-desk dot com';
  assert.ok(L.validateLibrary(o).length > 0, 'a name contact holding "refund-desk dot com" was accepted');
});

// ---------------------------------------------------------------------------
// Length
// ---------------------------------------------------------------------------

test('HOLDS: a tray tip over 160 characters is refused, counted after the placeholder is filled in', () => {
  const tip = 'A'.repeat(150) + ' {report_fraud_web}';     // 169 characters as typed, 171 as read
  assert.ok(problemsWith('tray tip', tip).some((p) => p.code === 'too-long'));
  const fits = 'A'.repeat(138) + ' {report_fraud_web}';    // 160 as read
  assert.deepEqual(problemsWith('tray tip', fits), []);
  assert.ok(problemsWith('tray tip', 'A'.repeat(139) + ' {report_fraud_web}').length > 0);
});

test('HOLDS: a report text of 81 ordinary words is refused', () => {
  assert.ok(problemsWith('report text', Array(81).fill('word').join(' ')).some((p) => p.code === 'too-many-words'));
});

test('FIXED: a report text has no limit in characters, only in words, so 40,000 characters pass as "80 words"', () => {
  const long = Array(80).fill('x'.repeat(499)).join(' ');
  assert.equal(long.length, 39999);
  assert.ok(problemsWith('report text', long).length > 0, 'a 40,000 character report text was accepted');
});

test('FIXED: words joined by commas count as one word, so a report text of any length passes', () => {
  const long = Array(400).fill('ring,your,bank,now').join(',');
  assert.ok(problemsWith('report text', long).length > 0, 'a 1,600 word report text with no spaces was accepted');
});

// ---------------------------------------------------------------------------
// Ids and keys
// ---------------------------------------------------------------------------

test('FIXED: an id or a key can carry a phone number in groups of four digits or fewer', () => {
  const idCarrier = shipped();
  const first = idCarrier.types.types[0];
  const group = idCarrier.types.groups.find((g) => g.id === first.group);
  const newId = 'ring-0808-x-157-x-0123';
  group.types[group.types.indexOf(first.id)] = newId;
  first.id = newId;
  const keyCarrier = shipped();
  keyCarrier.types.optional_case_tags.ring_08081570123 = { label: 'Extra', pick: 'one', values: [{ id: 'yes', label: 'Yes' }] };
  const contactCarrier = shipped();
  contactCarrier.contacts.contacts.push({ id: 'ring_08081570123', label: 'Extra', value: 'Extra', kind: 'name', note: '', checked: '2026-12-20' });
  const accepted = [];
  if (!L.validateLibrary(idCarrier).length) accepted.push('a scam type id');
  if (!L.validateLibrary(keyCarrier).length) accepted.push('a case tag key');
  if (!L.validateLibrary(contactCarrier).length) accepted.push('a contact id');
  assert.deepEqual(accepted, [], 'a phone number was accepted inside: ' + accepted.join(', '));
});

// ---------------------------------------------------------------------------
// Wording rules the owner and the review settled
// ---------------------------------------------------------------------------

test('HOLDS: the settled wording rules catch the exact phrases', () => {
  for (const s of [
    'Tell the Payment Systems Regulator.', 'It is only fraud if money went without your consent.',
    'Your bank must refund you.', 'Your bank will always reimburse you.', 'Report it to Action Fraud.',
    'No real company needs to connect to your computer.',
  ]) mustBeRefused(s, ['how it works line', 'report text']);
});

test('FIXED: a bank refund stated as a promise in other words is accepted', () => {
  for (const s of ['Your bank is certain to refund you.', 'You are guaranteed your money back from the bank.', 'The bank has a legal duty to pay you back in full.']) {
    mustBeRefused(s, ['report text']);
  }
});

test('FIXED: the "not fraud because you agreed to pay" rule in other words is accepted', () => {
  for (const s of ['If you agreed to pay, it is a civil matter and not fraud.', 'It is not fraud, because you agreed to pay.']) mustBeRefused(s, ['report text']);
});

test('FIXED: Action Fraud and the payments regulator are accepted when written slightly differently', () => {
  for (const s of ['Report it to ActionFraud.', 'Report it to Action-Fraud.', 'Complain to the payments regulator.']) mustBeRefused(s, ['report text']);
});

test('FIXED: "nobody genuine needs to connect" without the shop exception is accepted when the words are moved round', () => {
  for (const s of [
    'A real company never needs to connect to your computer.',
    'Nobody genuine needs remote access to your computer.',
    'Never let anyone connect to your computer.',
  ]) mustBeRefused(s, ['report text']);
});

// ---------------------------------------------------------------------------
// fill()
// ---------------------------------------------------------------------------

test('HOLDS: fill() throws on unknown, empty, nested and inherited placeholder names, and on stray braces', () => {
  for (const s of ['Ring {no_such_contact}.', 'Ring {}.', 'Ring {{bank_159}}.', 'Ring {bank_159.', 'Ring bank_159}.', 'Ring {__proto__}.',
    'Ring {constructor}.', 'Ring {toString}.', 'Ring {hasOwnProperty}.', 'Ring { bank_159 }.', 'Ring {BANK_159}.']) {
    assert.throws(() => L.fill(s), /fill:/, s);
  }
  assert.throws(() => L.fill('{constructor}', {}), /unknown placeholder/);
  assert.throws(() => L.fill('{a}', Object.create({ a: '07700 900123' })), /unknown placeholder/, 'an inherited contact must not be used');
  assert.throws(() => L.fill(null), TypeError);
});

test('HOLDS: fill() does not expand a placeholder inside a contact value, and a value with braces cannot reach the page', () => {
  const contacts = { a: '{b}', b: '07700 900123', c: 'x{y', d: '$& $1 $$ {a}' };
  assert.throws(() => L.fill('Ring {a}.', contacts), /stray/);
  assert.throws(() => L.fill('Ring {c}.', contacts), /stray/);
  assert.throws(() => L.fill('Ring {d}.', contacts), /stray/);
  assert.equal(L.fill('Ring {e}.', { e: '$& $1 $$' }), 'Ring $& $1 $$.', 'replacement patterns in a value are plain text');
});

test('FIXED: fill() prints the word "undefined" when a Map contact has no value', () => {
  let out = '';
  try { out = L.fill('Ring {bank} now.', new Map([['bank', { kind: 'phone' }]])); } catch { out = '(threw)'; }
  assert.equal(out, '(threw)', 'fill() returned ' + JSON.stringify(out));
});

test('FIXED: fillDeep() lets a "__proto__" key in parsed JSON replace the prototype of the copy', () => {
  const out = L.fillDeep(JSON.parse('{"title":"Ring {bank_159}","__proto__":{"planted":"yes"}}'));
  assert.equal(out.title, 'Ring 159');
  assert.equal({}.planted, undefined, 'Object.prototype itself must stay clean');
  assert.equal(out.planted, undefined, 'the copy inherited a planted field');
});

// ---------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------

test('HOLDS: validateLibrary never throws on junk, and what it hands out cannot be changed', () => {
  const junk = [null, 5, [], {}, 'x', true, [[]], { id: 1 }, '{', -1, '__proto__'];
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let n = 0; n < 300; n += 1) {
    const o = shipped();
    let node = o[['types', 'advice', 'contacts'][Math.floor(rnd() * 3)]];
    for (let depth = 0; depth < 6; depth += 1) {
      const keys = Object.keys(node);
      if (!keys.length) break;
      const k = keys[Math.floor(rnd() * keys.length)];
      if (node[k] && typeof node[k] === 'object' && rnd() < 0.75) node = node[k];
      else { node[k] = junk[Math.floor(rnd() * junk.length)]; break; }
    }
    assert.doesNotThrow(() => L.validateLibrary(o));
  }
  for (const bad of [null, undefined, 5, 'x', [], {}, { types: null, advice: 1, contacts: [] }]) {
    assert.ok(L.validateLibrary(bad).length > 0);
  }
  const type = L.listTypes()[0];
  assert.throws(() => { type.title = 'Ring 07700 900123'; }, TypeError);
  assert.throws(() => { type.how_it_works.push('Ring 07700 900123'); }, TypeError);
  assert.throws(() => { L.getContacts()[1].value = '07700 900123'; }, TypeError);
  assert.equal(L.getType('__proto__'), null);
  assert.equal(L.getType('constructor'), null);
  assert.equal(L.getAdvice('toString'), null);
  assert.equal(L.getContact('hasOwnProperty'), null);
});

test('HOLDS: a library file with a "__proto__" key, a planted field or a second contacts list does not load', () => {
  const files = shipped();
  const load = (change) => {
    const text = { 'scam-types.json': JSON.stringify(files.types), 'advice.json': JSON.stringify(files.advice), 'contacts.json': JSON.stringify(files.contacts) };
    change(text);
    return L.createLibrary({ dir: '/nowhere', readFile: (p) => text[path.basename(p)] });
  };
  assert.doesNotThrow(() => load(() => {}).load());
  assert.throws(() => load((t) => { t['advice.json'] = t['advice.json'].replace('{', '{"__proto__":{"x":1},'); }).load(), /failed its checks/);
  assert.throws(() => load((t) => { t['scam-types.json'] = t['scam-types.json'].replace('{', '{"helpline":"07700 900123",'); }).load(), /failed its checks/);
  assert.throws(() => load((t) => { t['contacts.json'] = '[]'; }).load(), /failed its checks/);
  assert.throws(() => load((t) => { t['contacts.json'] = t['contacts.json'].slice(0, -20); }).load(), /not valid JSON/);
});
