'use strict';

// Tests for the Backed pack (src/main/scam/library/backed-pack.js).
// Run:  node --test test/scam-library/
//
// Everything here is synthetic. The planted phone numbers are from the ranges
// Ofcom keeps for drama (0808 157 0xxx, 01632 960xxx, 07700 900xxx), the web
// addresses use example.com, and "ZZMARK" stands in for a customer's name.
// The wording is test wording, not approved for members.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'src', 'main', 'scam', 'library');
const VECTORS = path.join(__dirname, 'vectors');
const P = require(path.join(DIR, 'backed-pack.js'));
const lib = require(path.join(DIR, 'library.js'));
const expected = JSON.parse(fs.readFileSync(path.join(VECTORS, 'expected.json'), 'utf8'));

const NUMBERS = expected.allowedNumbers;
const ALLOWED = new Set(NUMBERS);
const ALLOWED_DIGITS = new Set(NUMBERS.map((n) => n.replace(/ /g, '')));
const codesOf = (text, max) => P.textCodes(text, max || 160, ALLOWED, ALLOWED_DIGITS);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const first = (r) => (r.ok ? 'ok' : r.errors[0].code);

const MARK = 'ZZMARK';
const ALERT = {
  title: 'Fake printer helplines',
  body: 'Some people have rung a helpline they found by searching. It was not the maker. If your printer plays up, ring us first on {shop_phone}.',
  typeId: 'fake-support-number',
  howLines: [0, 1, 2, 3, 4],
};
const build = (over) => P.checkPack(Object.assign({ library: lib, month: '2026-12', tipIds: ['c1', 'd3'], alert: ALERT }, over || {}));
const errorsOf = (over) => build(over).errors.map((e) => e.code + '@' + e.where);

// A small seeded random number generator, so a failing case can be found again.
function rng(seed) {
  let s = seed >>> 0;
  return (n) => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; };
}

// ---------------------------------------------------------------------------
// The test vectors
// ---------------------------------------------------------------------------

test('vectors: every file is as recorded and the gate gives the expected answer', () => {
  assert.ok(expected.vectors.length >= 140, 'there should be at least 140 vectors');
  for (const v of expected.vectors) {
    const bytes = fs.readFileSync(path.join(VECTORS, v.file));
    assert.equal(bytes.length, v.bytes, v.file + ': size');
    assert.equal(sha(bytes), v.sha256, v.file + ': the file has changed since expected.json was written');
    const r = P.validatePack(bytes, NUMBERS);
    assert.equal(first(r), v.expect, v.file + ': ' + v.note);
    assert.equal(r.ok ? '' : r.errors[0].where, v.where, v.file + ': where');
    assert.equal(r.pack === null, !r.ok, v.file + ': a refused pack hands nothing back');
  }
});

test('vectors: the files on disk are what make-vectors.js writes', () => {
  const out = require(path.join(VECTORS, 'make-vectors.js')).build();
  assert.equal(out.expected, fs.readFileSync(path.join(VECTORS, 'expected.json'), 'utf8'));
  const onDisk = fs.readdirSync(VECTORS).filter((n) => n.endsWith('.txt')).sort();
  assert.deepEqual(out.files.map((f) => f.name).sort(), onDisk);
  for (const f of out.files) assert.ok(f.bytes.equals(fs.readFileSync(path.join(VECTORS, f.name))), f.name);
});

test('vectors: the shipped contacts give the same allowed numbers as the vectors assume', () => {
  assert.deepEqual(P.allowedNumbers(lib.getContacts()), NUMBERS);
  assert.deepEqual(P.allowedNumbers(), NUMBERS, 'the shipped table is used when none is passed');
});

test('vectors: both attacks that beat the draft rules are refused, and each kind of attack is covered', () => {
  const by = (start) => expected.vectors.filter((v) => v.file.startsWith(start));
  const names = expected.vectors.map((v) => v.file).join(' ');
  for (const must of ['built-from-placeholder', 'phone-03-dots', 'phone-04-commas', 'letters-between-groups', 'words-between-groups', 'spelt-out', 'letter-o-for-zero',
    'format-name-capitals', 'hash-in-capitals', 'utf8-bom', 'lf-line-endings', 'two-alerts', 'thirteen-tips', 'genuine-address', 'email', 'script', 'placeholder-left-in']) {
    assert.ok(names.includes(must), 'a vector for ' + must);
  }
  assert.ok(by('good-').length >= 10);
  assert.ok(by('bad-phone-').length >= 30);
  assert.ok(by('bad-web-').length >= 15);
  assert.ok(by('bad-file-').length >= 20);
  assert.ok(by('bad-form-').length >= 25);
  for (const v of by('bad-')) assert.notEqual(v.expect, 'ok', v.file);
});

test('display sums: weekly rotation, what is live in which month, and the alert key', () => {
  for (const x of expected.display.rotation) assert.deepEqual(P.tipsForWeek(x.count, x.date), x.show, x.date + ' with ' + x.count + ' tips');
  const pack = P.validatePack(fs.readFileSync(path.join(VECTORS, 'good-01-alert-type-tips.txt')), NUMBERS).pack;
  for (const x of expected.display.status) assert.deepEqual(P.packStatus(pack, x.now), { tipsLive: x.tipsLive, alertLive: x.alertLive }, x.now);
  assert.equal(P.alertKey(pack.alert), expected.display.alertKey);
  assert.match(P.alertKey(pack.alert), /^a:[0-9a-f]{12}$/);
});

// ---------------------------------------------------------------------------
// The format
// ---------------------------------------------------------------------------

test('buildPack: the file is ASCII, CR LF, has the version line and a check line that verifies', () => {
  const text = P.buildPack({ library: lib, month: '2026-12', tipIds: ['c1', 'd3', 'a4'], alert: ALERT });
  assert.equal(typeof text, 'string');
  assert.match(text, /^[\x20-\x7E\r\n]+$/, 'printable ASCII, CR and LF only');
  assert.ok(!/\r(?!\n)|(?<!\r)\n/.test(text), 'every line ends CR LF');
  assert.ok(text.endsWith('\r\n'));
  assert.ok(Buffer.byteLength(text, 'latin1') <= P.LIMITS.fileBytes);
  const lines = text.split('\r\n');
  assert.deepEqual(lines.slice(0, 4), ['[pack]', 'format=tm-backed-scam-pack', 'version=1', 'made=2026-12']);
  assert.equal(lines.filter((l) => l === '[alert]').length, 1, 'one alert at most');
  assert.ok(lines.includes('expires=2027-01'), 'the alert ends the month after the pack is made unless told otherwise');
  assert.ok(lines.includes('type=fake-support-number'));
  assert.equal(lines.filter((l) => /^how[1-5]=/.test(l)).length, 5);
  // The check line, worked out here without the module: SHA-256 of every byte before "[check]".
  const cut = text.indexOf('[check]\r\n');
  assert.equal(text.slice(cut), '[check]\r\nsha256=' + sha(Buffer.from(text.slice(0, cut), 'latin1')) + '\r\n');
  assert.equal(text.length - cut, 82, 'the check lines are always 82 bytes');
  // No placeholder is left, and the shop number is the one from the contacts table.
  assert.ok(!/[{}]/.test(text));
  assert.ok(text.includes('ring us first on 01923 549008.'));
  assert.equal(P.buildPack({ library: lib, month: '2026-12', tipIds: ['c1', 'd3', 'a4'], alert: ALERT }), text, 'the same input gives the same file');
});

test('buildPack then validatePack: what was put in is what comes out', () => {
  const r = build({ tipIds: ['c1', 'e11', 'i2'] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  for (const input of [r.text, Buffer.from(r.text, 'latin1'), new Uint8Array(Buffer.from(r.text, 'latin1'))]) {
    const v = P.validatePack(input);
    assert.equal(v.ok, true);
    assert.equal(v.pack.made, '2026-12');
    assert.equal(v.pack.alert.title, 'Fake printer helplines');
    assert.equal(v.pack.alert.expires, '2027-01');
    assert.equal(v.pack.alert.type, 'fake-support-number');
    assert.equal(v.pack.alert.typeTitle, lib.getType('fake-support-number').title);
    assert.deepEqual([...v.pack.alert.how], lib.getType('fake-support-number').how_it_works.slice(0, 5));
    assert.deepEqual([...v.pack.tips], ['c1', 'e11', 'i2'].map((id) => lib.fill(lib.getAdvice(id).tip)));
    assert.ok(Object.isFrozen(v.pack) && Object.isFrozen(v.pack.tips) && Object.isFrozen(v.pack.alert));
  }
});

test('the biggest pack the format allows fits in the size limit', () => {
  const v = expected.vectors.find((x) => x.file.startsWith('good-05'));
  assert.ok(v.bytes <= P.LIMITS.fileBytes);
  assert.ok(P.LIMITS.lineChars >= 'body='.length + P.LIMITS.alertBody);
});

test('a single changed bit anywhere in a pack is refused', () => {
  const good = fs.readFileSync(path.join(VECTORS, 'good-01-alert-type-tips.txt'));
  for (let i = 0; i < good.length; i += 1) {
    const b = Buffer.from(good);
    b[i] ^= 1 << (i % 7);
    assert.equal(P.validatePack(b, NUMBERS).ok, false, 'byte ' + i);
  }
});

test('validatePack: things that are not a pack at all', () => {
  for (const x of [undefined, null, 42, {}, []]) assert.equal(first(P.validatePack(x, NUMBERS)), 'not-a-pack');
  assert.equal(first(P.validatePack('', NUMBERS)), 'file-size');
  const good = fs.readFileSync(path.join(VECTORS, 'good-01-alert-type-tips.txt')).toString('latin1');
  // A JavaScript string with a character that is not one byte.
  assert.equal(first(P.validatePack(good.replace('printer', 'print\u20ACr'), NUMBERS)), 'not-ascii');
  assert.equal(first(P.validatePack(good.replace('printer', 'print\u00E9r'), NUMBERS)), 'not-ascii');
});

// ---------------------------------------------------------------------------
// Numbers: only the contact numbers, written exactly
// ---------------------------------------------------------------------------

test('a number hidden behind a placeholder is checked as the number a member would read', () => {
  assert.deepEqual(errorsOf({ alert: { title: 'Scam calls', body: 'Ring 0808 {bank_159} 0123 now.' } }).slice(0, 1), ['phone-number@alert.body']);
  assert.deepEqual(errorsOf({ alert: { title: 'Ring {bank_159} 0123', body: 'Hang up first.' } }).slice(0, 1), ['phone-number@alert.title']);
  // The same placeholders used honestly are fine.
  const ok = build({ alert: { title: 'Scam calls about your bank', body: 'Hang up and ring {bank_159}. Then ring us on {shop_phone}.' } });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.ok(ok.text.includes('body=Hang up and ring 159. Then ring us on 01923 549008.'));
});

test('placeholders: unknown ones, web and email contacts, and stray braces are refused', () => {
  assert.deepEqual(errorsOf({ alert: { title: 'Scam calls', body: 'Ring {helpline} now.' } }), ['unknown-placeholder@alert.body']);
  assert.ok(errorsOf({ alert: { title: 'Scam calls', body: 'Report it at {report_fraud_web} today.' } }).includes('web-address@alert.body'));
  assert.ok(errorsOf({ alert: { title: 'Scam emails', body: 'Send it to {phishing_email} today.' } }).includes('email-address@alert.body'));
  assert.ok(errorsOf({ alert: { title: 'Scam calls', body: 'Ring {{shop_phone}} now.' } }).includes('bad-character@alert.body'));
});

test('only numbers in the contacts table are allowed, and only as written there', () => {
  for (const n of NUMBERS) assert.deepEqual(codesOf('If you are worried, ring ' + n + ' and ask.'), [], n);
  assert.deepEqual(codesOf('Ring 01923549008.'), ['contact-number-not-exact']);
  assert.deepEqual(codesOf('Ring 01923-549008.'), ['contact-number-not-exact']);
  assert.deepEqual(codesOf('Ring 1 5 9.'), ['contact-number-not-exact']);
  // A different contacts table changes what is allowed.
  const other = { shop_phone: '0808 157 0123', bank: '159' };
  const lines = ['[pack]', 'format=tm-backed-scam-pack', 'version=1', 'made=2026-12', '[tips]', 'tip1=Ring us on 0808 157 0123.'];
  assert.equal(P.validatePack(P.sealPackLines(lines), other).ok, true);
  assert.equal(first(P.validatePack(P.sealPackLines(lines), NUMBERS)), 'phone-number');
  assert.equal(first(P.validatePack(P.sealPackLines(lines.slice(0, 5).concat(['tip1=Ring us on 01923 549008.'])), other)), 'phone-number');
});

test('contacts: every accepted shape, and a number the rules cannot use is an error', () => {
  const list = lib.getContacts();
  assert.deepEqual(P.allowedNumbers({ contacts: list }), NUMBERS);
  assert.deepEqual(P.allowedNumbers(new Map(list.map((c) => [c.id, c]))), NUMBERS);
  assert.deepEqual(P.allowedNumbers(NUMBERS), NUMBERS);
  assert.deepEqual(P.allowedNumbers({ a: '159', b: 'Technical Merritt', c: { value: '101', kind: 'shortcode' } }), ['159', '101']);
  assert.throws(() => P.allowedNumbers([{ id: 'x', value: '+44 1632 960123', kind: 'phone' }]), /not a number the pack rules can use/);
  assert.throws(() => P.allowedNumbers([{ id: 'x', value: '0808-157-0123', kind: 'phone' }]), /not a number/);
  assert.throws(() => P.allowedNumbers(7), TypeError);
});

test('made-up phone numbers never pass, however they are broken up', () => {
  const rnd = rng(20261220);
  const seps = [' ', ' ', '.', ',', ', ', '-', ' - ', ') ', ' (', '  ', ' then ', ' and ', 'x', ' x ', ' or ', '. ', ': ', '; ', "' ", '" ', ' dash ', ''];
  const frames = ['Ring # now.', 'Our new line is #.', 'If the screen locks, the helpline is # and it is free.', '# is the number to use.', 'Call (#) today', 'Press Windows, then ring #'];
  let n = 0;
  for (let k = 0; k < 3000; k += 1) {
    // A UK-style number: 0, then nine or ten more digits.
    let digits = '0' + String(1 + rnd(9));
    const len = 10 + rnd(2);
    while (digits.length < len) digits += String(rnd(10));
    if (ALLOWED_DIGITS.has(digits)) continue;
    // Cut it into groups of one to five digits.
    const groups = [];
    for (let i = 0; i < digits.length;) { const g = 1 + rnd(5); groups.push(digits.slice(i, i + g)); i += g; }
    let text = groups[0];
    for (let i = 1; i < groups.length; i += 1) text += seps[rnd(seps.length)] + groups[i];
    const tip = frames[rnd(frames.length)].replace('#', text);
    assert.notDeepEqual(codesOf(tip, 400), [], 'this passed: ' + tip);
    n += 1;
  }
  assert.ok(n > 2900);
});

test('made-up web and email addresses never pass in their usual disguises', () => {
  const names = ['example', 'safe-bank', 'help4pc', 'TechnicalMerritt', 'fix'];
  const tlds = ['com', 'co.uk', 'org', 'net', 'uk', 'online', 'support', 'help', 'io'];
  const joins = ['.', ' .', '. ', ' . ', ' dot ', ' DOT ', '(dot)', ' (dot) ', ',', ';', ':', '!', 'dot', ' , '];
  for (const name of names) {
    for (const tld of tlds) {
      for (const j of joins) {
        const address = name + j + tld.replace(/\./g, j);
        for (const frame of ['Go to # for help.', 'Visit www # now', 'Email help@# today', 'The site is # (not ours)']) {
          const text = frame.replace('#', address);
          assert.notDeepEqual(codesOf(text, 400), [], 'this passed: ' + text);
        }
      }
    }
  }
});

test('ordinary prose with numbers in it passes', () => {
  for (const text of [
    'Windows 10 and Windows 11 both warn you first.',
    'Turn on 2-step verification for your email.',
    'Hold Alt and press F4 to close it.',
    'For credit-card purchases over 100 pounds, ask about Section 75 too.',
    'Your bank can hold a payment for up to 4 working days.',
    'Fake O2 texts are common.',
    'Since 2025 the service has been called Report Fraud.',
    'Ring 159 or 101 or 999, whichever fits.',
    'Shops, e.g. online shops, never need your PIN.',
    'He said: "It\'s urgent!" It was not (it never is) - hang up; then ring us.',
  ]) assert.deepEqual(codesOf(text), [], text);
});

test('known limits: wording the rules cannot catch (so nobody thinks they can)', () => {
  // If one of these starts failing, a rule was tightened: move it to a vector.
  for (const text of [
    'Go to example com for help.',                       // an address with spaces for dots
    'Go to example-com for help.',                       // or a hyphen
    'Ring eight, then oh, then eight, then one.',        // a number spelt out with a word between each digit
    'It is safe to let the caller connect to your PC.',  // a harmful sentence in plain words
    'Ring the number in the email you were sent.',       // pointing at a number held somewhere else
  ]) assert.deepEqual(codesOf(text), [], text);
});

// ---------------------------------------------------------------------------
// Building from the library
// ---------------------------------------------------------------------------

test('every tip in the shipped library can go in a pack', () => {
  const tips = P.listPackTips(lib);
  assert.equal(tips.length, lib.listAdvice().length);
  assert.deepEqual(tips.filter((t) => !t.ok).map((t) => t.id + ': ' + t.codes.join(' ')), []);
  for (const t of tips) assert.ok(t.text.length <= P.LIMITS.tip && !/[{}]/.test(t.text), t.id);
  // And they really do build, twelve at a time.
  const ids = tips.map((t) => t.id);
  for (let i = 0; i < ids.length; i += 12) {
    const r = build({ alert: null, tipIds: ids.slice(i, i + 12) });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(P.validatePack(r.text).pack.tips.length, Math.min(12, ids.length - i));
  }
});

test('every scam type can be linked from an alert, choosing lines where there are too many or one names a website', () => {
  const sets = [ALLOWED, ALLOWED_DIGITS];
  let needChoice = 0;
  for (const type of lib.listTypes()) {
    assert.match(type.id, /^[a-z]+(?:-[a-z]+)*$/, type.id + ': a type id with a digit could not go in a pack');
    const fine = type.how_it_works.map((l, i) => (P.textCodes(lib.fill(l), P.LIMITS.howLine, ...sets).length ? -1 : i)).filter((i) => i >= 0);
    const plain = build({ tipIds: [], alert: { title: 'Test heading', body: 'Test message.', typeId: type.id } });
    if (type.how_it_works.length <= 5 && fine.length === type.how_it_works.length) {
      assert.equal(plain.ok, true, type.id + ' ' + JSON.stringify(plain.errors));
    } else {
      needChoice += 1;
      assert.equal(plain.ok, false, type.id);
      assert.ok(plain.errors.every((e) => (e.code === 'how-lines-needed' && e.where === 'alert.howLines') || (e.code === 'web-address' && e.where === 'alert.typeId')), type.id + ' ' + JSON.stringify(plain.errors));
      assert.ok(fine.length >= 3, type.id + ' has three usable lines');
      const chosen = build({ tipIds: [], alert: { title: 'Test heading', body: 'Test message.', typeId: type.id, howLines: fine.slice(0, 5) } });
      assert.equal(chosen.ok, true, type.id + ' ' + JSON.stringify(chosen.errors));
    }
  }
  assert.ok(needChoice >= 1 && needChoice <= 10, 'types needing a choice of lines: ' + needChoice);
});

test('buildPack: howLines must be three to five different lines of the type, in order', () => {
  const alert = (howLines) => ({ alert: { title: 'Test heading', body: 'Test message.', typeId: 'fake-support-number', howLines } });
  assert.deepEqual(errorsOf(alert(undefined)), ['how-lines-needed@alert.howLines'], 'this type has six lines');
  for (const bad of [[0, 1], [0, 1, 2, 3, 4, 5], [2, 1, 0], [0, 0, 1], [0, 1, 9], [0, 1, 2.5], 'all', [-1, 0, 1]]) {
    assert.deepEqual(errorsOf(alert(bad)), ['how-lines@alert.howLines'], JSON.stringify(bad));
  }
  const r = build(alert([0, 2, 5]));
  assert.equal(r.ok, true);
  const how = lib.getType('fake-support-number').how_it_works;
  assert.deepEqual([...r.pack.alert.how], [how[0], how[2], how[5]]);
});

test('buildPack: limits and bad input are refused with the place named', () => {
  assert.deepEqual(errorsOf({ month: '2026-13' }), ['month-needed@month']);
  assert.deepEqual(errorsOf({ month: undefined }), ['month-needed@month']);
  assert.deepEqual(errorsOf({ tipIds: lib.listAdvice().slice(0, 13).map((a) => a.id) }), ['too-many-tips@tipIds']);
  assert.deepEqual(errorsOf({ tipIds: 'c1' }), ['tip-ids@tipIds']);
  assert.deepEqual(errorsOf({ tipIds: ['c1', 7] }), ['tip-ids@tipIds']);
  assert.deepEqual(errorsOf({ tipIds: ['c1', 'c1'] }), ['duplicate-tip@tip c1']);
  assert.deepEqual(errorsOf({ tipIds: ['zz9'] }), ['unknown-tip@tip zz9']);
  assert.deepEqual(errorsOf({ tipIds: ['Ring 0808 157 0123'] }), ['unknown-tip@tip (not an id)'], 'a bad id is not repeated in the message');
  assert.deepEqual(errorsOf({ alert: { title: 'Test heading', body: 'Test message.', typeId: 'no-such-type' } }), ['unknown-type@alert.typeId']);
  assert.deepEqual(errorsOf({ alert: 'Ring us' }), ['alert-shape@alert']);
  assert.deepEqual(errorsOf({ alert: { title: 'Only a heading' } }), ['alert-shape@alert']);
  assert.deepEqual(errorsOf({ alert: { title: 'x'.repeat(61), body: 'Test message.' } }), ['too-long@alert.title']);
  assert.deepEqual(errorsOf({ alert: { title: 'Test heading', body: 'x'.repeat(301) } }), ['too-long@alert.body']);
  assert.deepEqual(errorsOf({ alert: { title: '', body: 'Test message.' } }), ['empty@alert.title']);
  assert.deepEqual(errorsOf({ alert: { title: 'Test heading', body: 'Test message.', expires: '2027-04' } }), ['alert-expiry@alert.expires']);
  assert.deepEqual(errorsOf({ alert: { title: 'Test heading', body: 'Test message.', expires: '2026-11' } }), ['alert-expiry@alert.expires']);
  assert.deepEqual(errorsOf({ alert: { title: 'Test heading', body: 'Test message.', expires: 'January' } }), ['month@alert.expires']);
  assert.equal(build({ alert: { title: 'Test heading', body: 'Test message.', expires: '2027-03' } }).ok, true);
  assert.deepEqual(errorsOf({ alert: null, tipIds: [] }), ['nothing-to-export@']);
  assert.equal(build({ alert: null, tipIds: [], allowEmpty: true }).ok, true);
  assert.throws(() => P.checkPack({ month: '2026-12' }), /pass the scam library/);
  assert.throws(() => P.buildPack({ library: {}, month: '2026-12' }), TypeError);
});

test('buildPack throws with the problems attached, and a refused pack gives no text', () => {
  const r = build({ alert: { title: 'Scam calls', body: 'Ring 0808 157 0123 now.' } });
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
  assert.equal(r.pack, null);
  assert.throws(() => P.buildPack({ library: lib, month: '2026-12', alert: { title: 'Scam calls', body: 'Ring 0808 157 0123 now.' } }), (err) => {
    assert.match(err.message, /^Backed pack was not made\. alert\.body: /);
    assert.ok(Array.isArray(err.problems) && err.problems[0].code === 'phone-number');
    return true;
  });
});

test('the library is passed in, not reached for: a stand-in library works', () => {
  const fake = {
    getContacts: () => [{ id: 'shop_phone', value: '0808 157 0199', kind: 'phone' }],
    getAdvice: (id) => (id === 't1' ? { id, tip: 'Ring us on {shop_phone}.' } : null),
    getType: (id) => (id === 'test-type' ? { id, title: 'A test scam', how_it_works: ['Line one.', 'Line two.', 'Line three.'] } : null),
  };
  const text = P.buildPack({ library: fake, month: '2026-12', tipIds: ['t1'], alert: { title: 'Test heading', body: 'Ring {shop_phone}.', typeId: 'test-type' } });
  assert.ok(text.includes('tip1=Ring us on 0808 157 0199.'));
  assert.equal(P.validatePack(text, fake.getContacts()).ok, true);
  assert.equal(first(P.validatePack(text)), 'phone-number', 'the shipped contacts do not allow that number');
});

// ---------------------------------------------------------------------------
// What the owner types
// ---------------------------------------------------------------------------

test('owner text is tidied before the check: curly quotes, dashes, pound signs, line breaks', () => {
  assert.equal(P.tidyOwnerText('  A \u201Chelpline\u201D \u2013 it\u2019s fake\u2026\r\n\tRing   us.  '), 'A "helpline" - it\'s fake... Ring us.');
  assert.equal(P.tidyOwnerText('They ask for \u00A3200, or \u00A3 1,500.'), 'They ask for 200 pounds, or 1,500 pounds.');
  const r = build({ alert: { title: 'Fake \u201Chelplines\u201D', body: 'They ask for \u00A3200.\nIt\u2019s not the maker \u2013 ring us first.' } });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(r.text.includes('title=Fake "helplines"\r\nbody=They ask for 200 pounds. It\'s not the maker - ring us first.\r\n'));
  // Anything else that is not ASCII is refused, not guessed at.
  assert.deepEqual(errorsOf({ alert: { title: 'Caf\u00E9 scam', body: 'Test message.' } }), ['not-ascii@alert']);
  assert.deepEqual(errorsOf({ alert: { title: 'Scam \u2764', body: 'Test message.' } }), ['not-ascii@alert']);
});

test('lintAlert: names, ticket numbers, postcodes and real cases are warned about, and do not block', () => {
  const known = P.knownWordsFrom(lib);
  const codes = (title, body) => [...new Set(P.lintAlert({ title, body }, { knownWords: known, contacts: NUMBERS }).map((w) => w.code))].sort();
  assert.deepEqual(codes('Fake printer helplines', 'Some people have rung a helpline they found by searching. It was not the maker. Ring us first on 01923 549008.'), []);
  assert.deepEqual(codes('Scam calls', 'Mrs ' + MARK[0] + 'zmark was rung by a fake engineer.'), ['looks-like-a-name']);
  assert.deepEqual(codes('Scam calls', 'A fake engineer rang Zzmark in Zzford about the internet.'), ['looks-like-a-name']);
  assert.deepEqual(codes('Scam calls', 'See ticket 48213 for what the caller said.'), ['looks-like-a-ticket-number']);
  assert.deepEqual(codes('Scam calls', 'The caller quoted 48213 as a reference.'), ['looks-like-a-ticket-number']);
  assert.deepEqual(codes('Scam calls', 'It happened to a household in ZZ9 9ZZ.'), ['looks-like-a-postcode']);
  assert.deepEqual(codes('Scam calls', 'Three customers rang a fake helpline.'), ['mentions-a-customer', 'small-number-of-cases']);
  assert.deepEqual(codes('Scam calls', 'We saw this again last week.'), ['time-words']);
  assert.deepEqual(codes('Scam calls this autumn', 'One of our members lost money.'), ['mentions-a-customer', 'small-number-of-cases', 'time-words']);
  // Brand names the library itself uses are not "names".
  assert.deepEqual(codes('Fake Amazon calls', 'A caller says your Amazon Prime is renewing. Microsoft and Royal Mail are copied too. Tell John.'), []);
  // A year or a round sum is not a ticket number.
  assert.deepEqual(codes('Scam calls', 'Since 2025 they ask for 1,500 pounds.'), []);

  const r = build({ alert: { title: 'Scam calls', body: 'Mrs Zzmark of ZZ9 9ZZ lost money last week. See ticket 482.' } });
  assert.equal(r.ok, true, 'warnings never block an export');
  // A longer ticket number is a hard stop as well, because five digits in a row could be a phone number.
  assert.deepEqual(errorsOf({ alert: { title: 'Scam calls', body: 'See ticket 48213.' } }), ['phone-number@alert.body']);
  assert.deepEqual([...new Set(r.warnings.map((w) => w.code))].sort(), ['looks-like-a-name', 'looks-like-a-postcode', 'looks-like-a-ticket-number', 'time-words']);
  for (const w of r.warnings) {
    assert.ok(w.where === 'alert.title' || w.where === 'alert.body');
    assert.ok(typeof w.text === 'string' && w.text.length > 0, 'the words that set it off, for the screen');
    assert.equal(w.message, P.MESSAGES[w.code], 'the message is fixed wording: what was typed is only in `text`');
  }
  // Without the library's word list only titles such as "Mrs Name" are caught.
  assert.deepEqual(P.lintAlert({ title: 'Scam calls', body: 'A caller rang Zzmark.' }, { contacts: NUMBERS }), []);
  assert.deepEqual(P.lintAlert(null), []);
});

test('problem messages never repeat what was typed, so they are safe to log', () => {
  const r = build({
    tipIds: [MARK],
    alert: { title: MARK + ' <b>', body: MARK + ' ring 0808 157 0123, ' + MARK + '@example.com, {' + MARK + '}', typeId: MARK, expires: MARK },
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 3);
  assert.ok(!JSON.stringify(r.errors).includes(MARK), JSON.stringify(r.errors));
  assert.throws(() => P.buildPack({ library: lib, month: '2026-12', alert: { title: MARK + ' |', body: MARK + ' 0808 157 0123' } }), (err) => !err.message.includes(MARK));
  const v = P.validatePack(P.sealPackLines(['[pack]', 'format=tm-backed-scam-pack', 'version=1', 'made=2026-12', '[tips]', 'tip1=' + MARK + ' 0808 157 0123', MARK + '=x']), NUMBERS);
  assert.ok(!v.ok && !JSON.stringify(v).includes(MARK));
});

test('every code has a plain-English message', () => {
  const seen = new Set(expected.vectors.map((v) => v.expect).filter((c) => c !== 'ok'));
  for (const c of ['month-needed', 'too-many-tips', 'tip-ids', 'duplicate-tip', 'unknown-tip', 'unknown-type', 'unknown-placeholder', 'alert-shape', 'how-lines-needed', 'how-lines', 'nothing-to-export', 'not-a-pack',
    'looks-like-a-name', 'looks-like-a-ticket-number', 'looks-like-a-postcode', 'mentions-a-customer', 'small-number-of-cases', 'time-words']) seen.add(c);
  for (const c of seen) {
    assert.ok(typeof P.MESSAGES[c] === 'string' && P.MESSAGES[c].length > 10, c);
    assert.match(P.MESSAGES[c], /^[\x20-\x7E]+$/, c);
  }
});

// ---------------------------------------------------------------------------
// The tray's display rules
// ---------------------------------------------------------------------------

test('weekly rotation: two tips a week, every tip gets its turn, and the week changes on Monday', () => {
  for (const count of [3, 4, 5, 7, 12]) {
    const shown = new Map();
    for (let w = 0; w < count; w += 1) {
      const d = new Date(Date.UTC(2026, 0, 5 + 7 * w));     // Mondays
      const pair = P.tipsForWeek(count, d.toISOString().slice(0, 10));
      assert.equal(pair.length, 2);
      assert.notEqual(pair[0], pair[1]);
      for (const i of pair) { assert.ok(i >= 0 && i < count); shown.set(i, (shown.get(i) || 0) + 1); }
    }
    assert.equal(shown.size, count, 'all ' + count + ' tips are shown within ' + count + ' weeks');
    assert.ok([...shown.values()].every((n) => n === 2), 'and each one exactly twice');
  }
  // Sunday and the Monday after it are different weeks; Monday to Sunday is one week.
  assert.equal(P.weekIndex('2026-12-20') + 1, P.weekIndex('2026-12-21'));
  assert.equal(P.weekIndex('2026-12-21'), P.weekIndex('2026-12-27'));
  assert.equal(P.weekIndex('2024-01-01'), 0);
  // A Date is read as the PC's local date.
  assert.deepEqual(P.tipsForWeek(12, new Date(2026, 11, 20, 23, 30)), P.tipsForWeek(12, '2026-12-20'));
  assert.throws(() => P.tipsForWeek(5, '20 December'), TypeError);
  assert.throws(() => P.tipsForWeek(-1, '2026-12-20'), RangeError);
});

test('months: adding, year ends, and a pack with no alert', () => {
  assert.equal(P.addMonths('2026-12', 1), '2027-01');
  assert.equal(P.addMonths('2027-01', -1), '2026-12');
  assert.equal(P.addMonths('2026-11', 14), '2028-01');
  assert.throws(() => P.addMonths('2026-13', 1), RangeError);
  assert.ok(Number.isNaN(P.monthIndex('2026-00')));
  const tipsOnly = P.validatePack(fs.readFileSync(path.join(VECTORS, 'good-02-tips-only.txt')), NUMBERS).pack;
  assert.deepEqual(P.packStatus(tipsOnly, '2026-12'), { tipsLive: true, alertLive: false });
  assert.deepEqual(P.packStatus(tipsOnly, 'soon'), { tipsLive: false, alertLive: false });
});

// ---------------------------------------------------------------------------
// House rules
// ---------------------------------------------------------------------------

test('the module does no file, network or process work and never logs', () => {
  const src = fs.readFileSync(path.join(DIR, 'backed-pack.js'), 'utf8');
  assert.match(src, /^'use strict';/);
  const required = [...new Set([...src.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1]))];
  assert.deepEqual(required.sort(), ["'./library.js'", "'node:crypto'"]);
  assert.ok(!/console\.|process\.|Date\.now|new Date\(\)/.test(src), 'no logging, no process, no clock');
  assert.match(src, /^[\x09\x0A\x20-\x7E]*$/, 'the source is ASCII');
});

test('the rule tables handed to the Backed session are the ones the code runs', () => {
  assert.equal(P.RULES.web.length, 9);
  assert.equal(P.RULES.text, '^[A-Za-z0-9 .,:;!?\'"()-]+$');
  assert.equal(P.RULES.chainGap, 12);
  assert.equal(P.RULES.phoneVerbLookBack, 40);
  assert.equal(P.RULES.lookalikeOk, 'O2');
  assert.deepEqual(P.LIMITS.howLines, [3, 5]);
  assert.equal(P.LIMITS.tips, 12);
  assert.equal(P.LIMITS.tip, 160);
  assert.equal(P.LIMITS.alertTitle, 60);
  assert.equal(P.LIMITS.alertBody, 300);
  assert.equal(P.FILE_NAME, 'scam-pack.txt');
  assert.equal(P.VERSION, 1);
});
