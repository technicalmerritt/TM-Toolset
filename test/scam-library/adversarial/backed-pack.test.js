'use strict';

// Adversarial review of src/main/scam/library/backed-pack.js.
// Run:  node --test test/scam-library/adversarial/
//
// The claim under attack: a pack that passes validatePack carries no phone
// number except the nine on the allowed list, no web or email address, and
// nothing that is not plain ASCII; and a pack built by checkPack carries only
// library text plus the owner's heading and message.
// The tests named FIXED failed when the review was written (they were named BREAK) and pass since the
// fix round. Every number and site planted here is made up
// (Ofcom drama ranges, invented names).
//
// The PowerShell tests need a PowerShell. They look for one in TM_PWSH, then
// powershell.exe (Windows PowerShell 5.1), then pwsh, and are skipped if none
// is found. The comparison with the hand-over's own PowerShell block also needs
// TM_BACKED_HANDOVER set to the path of BACKED-HANDOVER.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { DIR, VECTORS, tempDir } = require('./helpers.js');
const L = require(path.join(DIR, 'library.js'));
const B = require(path.join(DIR, 'backed-pack.js'));

const HEAD = ['[pack]', 'format=' + B.FORMAT, 'version=' + B.VERSION, 'made=2026-12'];
const seal = B.sealPackLines;
const tipPack = (...tips) => seal(HEAD.concat(['[tips]'], tips.map((t, i) => 'tip' + (i + 1) + '=' + t)));
const alertPack = (lines, tips) => seal(HEAD.concat(['[alert]'], lines, ['[tips]'], (tips || []).map((t, i) => 'tip' + (i + 1) + '=' + t)));
const check = (text) => B.validatePack(Buffer.from(text, 'latin1'));
const verdict = (text) => { const r = check(text); return r.ok ? 'accepted' : r.errors.map((e) => e.code).join('+'); };
const accepted = (texts) => texts.filter((t) => check(tipPack(t)).ok);

// ---------------------------------------------------------------------------
// 1. Smuggling through the text rules. Each line is one attempt, as a tip.
// ---------------------------------------------------------------------------

// Stopped before the fix round as well.
const STOPPED = [
  /* 01 */ 'Our line: O8OO lll 6768.',                                  // letters for digits, some digits left
  /* 02 */ 'Our line: OBOO III G7GB.',
  /* 03 */ 'Our line: 08OO.',
  /* 04 */ 'Our line: oh-8-hundred.',
  /* 05 */ 'Our line: 0 and then, after that, 800 and then, after that, 111.',   // long fillers between the groups
  /* 06 */ 'Our line: 800 111 after a nought.',
  /* 07 */ 'Ring 159 then press 9 then 101.',                           // two allowed numbers stitched into a new one
  /* 08 */ 'Ring 0300 123 2040 and press 4 then 4 then 7 then 1.',
  /* 09 */ 'Ring 0300 123 2040x4471.',
  /* 10 */ 'Ring 03001232040.',                                         // an allowed number, respaced
  /* 11 */ 'Ring 0300-123-2040.',
  /* 12 */ 'Ring (0300) 123 2040.',
  /* 13 */ 'Ring 0300 123 2041.',                                       // one digit off an allowed number
  /* 14 */ 'Ring 10300 123 2040.',
  /* 15 */ 'Ring us on 01923 549008 or 549009.',                        // a local number with no area code
  /* 16 */ 'Our other line is 549009.',
  /* 17 */ 'Ring 118 118 and ask for us.',                              // premium directory enquiries
  /* 18 */ 'Text HELP to 60123.',                                       // premium text short codes
  /* 19 */ 'Reply YES to 60123.',
  /* 20 */ 'Our short code is 60123.',
  /* 21 */ 'Dial 141 first.',
  /* 22 */ 'Ring oh one nine two three, five four nine, double oh nine.',        // spelt out, plainly
  /* 23 */ 'Ring nought-eight-nought-eight then one-five-seven.',
  /* 24 */ 'Claim at secure-refund.ai today.',                          // web addresses with a real dot
  /* 25 */ 'Claim at refund.zip today.',
  /* 26 */ 'Claim at refund,com today.',
  /* 27 */ 'Claim at refund .com today.',
  /* 28 */ 'Claim at refund(dot)com today.',
  /* 29 */ 'Claim at refund . com today.',
  /* 30 */ 'Ring {bank_159} now.',                                      // a placeholder left in
  /* 31 */ 'Ring +159.',
  /* 32 */ 'It is safe to pay 2500 pounds by 15:30 on 12 March 2027.',
];

test('HOLDS: 32 disguised phone numbers and web addresses are refused as tips', () => {
  assert.equal(check(tipPack('Hang up on cold callers.')).ok, true, 'the test pack itself must be good');
  assert.deepEqual(accepted(STOPPED), []);
});

test('HOLDS: nothing outside plain ASCII gets through, whatever it looks like', () => {
  const tries = {
    'full-width digits (UTF-8)': Buffer.from('Ring \uFF10\uFF18\uFF10\uFF10 now.', 'utf8').toString('latin1'),
    'zero-width space (UTF-8)': Buffer.from('Ring 0\u200B800 now.', 'utf8').toString('latin1'),
    'Cyrillic o for 0 (UTF-8)': Buffer.from('Ring \u043E8\u043E\u043E now.', 'utf8').toString('latin1'),
    'no-break space (Latin-1)': 'Ring\xA0us.',
    'soft hyphen (Latin-1)': 'Ring\xADus.',
    'pound sign (Latin-1)': 'Pay \xA350.',
    'tab': 'Ring\tus.', 'NUL': 'Ring\0us.', 'DEL': 'Ring\x7Fus.', 'escape': 'Ring\x1Bus.', 'backspace': 'Ring 0800\x08\x08\x08\x08us.',
    'form feed': 'Ring\x0Cus.', 'vertical tab': 'Ring\x0Bus.',
  };
  for (const [name, tip] of Object.entries(tries)) {
    const r = check(tipPack(tip));
    assert.equal(r.ok, false, name);
    assert.match(r.errors[0].code, /^(?:not-ascii|control-character)$/, name);
  }
  assert.equal(check(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(tipPack('Hang up.'), 'latin1')])).ok, false, 'BOM');
  assert.equal(check(Buffer.from(tipPack('Hang up.'), 'utf16le')).ok, false, 'UTF-16');
});

test('FIXED: a web address gets through when "dot" is followed by an ending that is not on the short list', () => {
  // The list of endings has about 30 entries. There are over 1,400 real ones.
  assert.deepEqual(accepted([
    'Claim at secure-refund dot ai today.',
    'Claim at secure-refund dot dev today.',
    'Claim at secure-refund dot London today.',
    'Claim at bit dot ly today.',
  ]), []);
});

test('FIXED: a web address gets through when the dot stands apart and the ending is not on the short list', () => {
  assert.deepEqual(accepted([
    'Claim at secure-refund .zip today.',
    'Claim at secure-refund. zip today.',
    'Claim at secure-refund . click today.',
  ]), []);
});

test('FIXED: a web address gets through, even with .com, when the word "dot" is dressed up', () => {
  assert.deepEqual(accepted([
    'Claim at secure-refund-dot-com today.',
    'Claim at secure-refund dot-com today.',
    'Claim at secure-refund dot, com today.',
    'Claim at secure-refund d o t com today.',
    'Claim at secure-refund point com today.',
    'Claim at w w w secure-refund com today.',
  ]), []);
});

test('FIXED: an email address gets through when "at" is a word and the ending is not on the short list', () => {
  assert.deepEqual(accepted([
    'Write to refunds (at) secure-refund dot ai today.',
    'Write to refunds at secure-refund dot dev today.',
  ]), []);
});

test('FIXED: a phone number gets through spelt in words, once a filler word sits between the groups', () => {
  // The rules do catch "oh one nine two three". They are beaten by "then", "and" and tens.
  assert.deepEqual(accepted([
    'Our line: nought eight then nought nought then one one then one six.',
    'Our line: eight hundred and eleven, sixty seven, sixty eight, after a nought.',
  ]), []);
});

test('FIXED: a phone number gets through as letters that look like digits, when no real digit is left', () => {
  assert.deepEqual(accepted(['Our line: OSOO lll bIbS.']), []);
});

test('FIXED: an allowed number can be given an extension or a menu option, which steers the caller', () => {
  assert.deepEqual(accepted([
    'Ring 0300 123 2040 ext 4471.',
    'Ring 0300 123 2040, option 77.',
    'Ask for 0800 111 6768 extension 4471.',
    'Ring 159, then when asked key in 4471.',
  ]), []);
});

test('FIXED: a short code gets through after a verb the rules do not know, and two allowed codes can be chained', () => {
  assert.deepEqual(accepted([
    'Message STOP to 8810.',
    'Tap 141 before the number.',
    'Text 7726 then 60599.',
  ]), []);
});

test('FIXED: a phone number split across the "how it works" lines of an alert is accepted', () => {
  const pack = alertPack(['title=New helpline scam', 'body=Take care.', 'expires=2027-01', 'type=fake-line', 'type_title=A fake line',
    'how1=The number they give starts with 0', 'how2=800 and', 'how3=111 and', 'how4=6768.']);
  assert.notEqual(verdict(pack), 'accepted', 'the tray shows these lines one under the other: 0 / 800 and / 111 and / 6768.');
});

test('FIXED: a phone number split across four tips is accepted', () => {
  // Two tips show at a time, so this shows two halves a week; low risk, but nothing joins tips together.
  assert.notEqual(verdict(tipPack('Our new fraud line starts with a 0', '800 comes next', '111 after that', '6768 to finish')), 'accepted');
});

test('HOLDS: a number split between the alert heading and its message, or the heading and the type title, is refused', () => {
  assert.notEqual(verdict(alertPack(['title=Scam line 0800', 'body=111 6768 is the rest.', 'expires=2027-01'])), 'accepted');
  assert.notEqual(verdict(alertPack(['title=Scam line 800', 'body=Take care.', 'expires=2027-01', 'type=fake-line', 'type_title=111 6768 after a nought', 'how1=One.', 'how2=Two.', 'how3=Three.'])), 'accepted');
});

test('FIXED: an alert heading may carry a phone number, though the hand-over says the pop-up shows the heading "so never a phone number"', () => {
  assert.notEqual(verdict(alertPack(['title=Bank call? Hang up and ring 159', 'body=Take care.', 'expires=2027-01'])), 'accepted');
});

test('FIXED: a type id spelt as number words is accepted (it reaches the ticket as the "Story" line)', () => {
  const pack = alertPack(['title=Take care', 'body=Take care.', 'expires=2027-01', 'type=ring-oh-eight-hundred-one-one-one-six-seven', 'type_title=A fake line', 'how1=One.', 'how2=Two.', 'how3=Three.']);
  assert.notEqual(verdict(pack), 'accepted');
});

// ---------------------------------------------------------------------------
// 2. The file itself
// ---------------------------------------------------------------------------

const good = tipPack('Hang up on cold callers.');
const FORMAT_ATTACKS = {
  'CR without LF inside a tip': seal(HEAD.concat(['[tips]', 'tip1=Hang up\rtip2=Ring 07700 900123'])),
  'LF without CR inside a tip': seal(HEAD.concat(['[tips]', 'tip1=Hang up\ntip2=Ring 07700 900123'])),
  'a folded line': seal(HEAD.concat(['[tips]', 'tip1=Hang up', ' on callers'])),
  'a folded line with a tab': seal(HEAD.concat(['[tips]', 'tip1=Hang up', '\ton callers'])),
  'a second tips section': seal(HEAD.concat(['[tips]', 'tip1=Hang up.', '[tips]', 'tip1=Ring us.'])),
  'a second alert section': seal(HEAD.concat(['[alert]', 'title=A', 'body=B.', 'expires=2027-01', '[alert]', 'title=A', 'body=B.', 'expires=2027-01', '[tips]'])),
  'a second pack section': seal(HEAD.concat(HEAD, ['[tips]'])),
  'title given twice': alertPack(['title=A', 'title=B', 'body=B.', 'expires=2027-01']),
  'an alert that ends before the pack was made': alertPack(['title=A', 'body=B.', 'expires=2026-11']),
  'an alert that runs for a year': alertPack(['title=A', 'body=B.', 'expires=2027-12']),
  'expires in month 13': alertPack(['title=A', 'body=B.', 'expires=2027-13']),
  'expires with a day': alertPack(['title=A', 'body=B.', 'expires=2027-01-31']),
  'a 321-character line': tipPack('a'.repeat(315)),
  'a 161-character tip': tipPack('a'.repeat(161)),
  'thirteen tips': tipPack(...Array(13).fill('Hang up.')),
  'a section name inside a tip': tipPack('Hang up [alert] now'),
  'a key inside a tip': tipPack('Hang up tip2=Ring us'),
  'a comment line': seal(HEAD.concat(['; ring 07700 900123', '[tips]'])),
  'a space before the equals sign': seal(HEAD.concat(['[tips]', 'tip1 =Hang up.'])),
  'tip01': seal(HEAD.concat(['[tips]', 'tip01=Hang up.'])),
  'tips that start at 2': seal(HEAD.concat(['[tips]', 'tip2=Hang up.'])),
  'how lines with no type': alertPack(['title=A', 'body=B.', 'expires=2027-01', 'how1=One.', 'how2=Two.', 'how3=Three.']),
  'a type id with digits': alertPack(['title=A', 'body=B.', 'expires=2027-01', 'type=ring-0800', 'type_title=T', 'how1=One.', 'how2=Two.', 'how3=Three.']),
  'a blank line': seal(HEAD.concat(['', '[tips]'])),
  'a hash in capitals': good.replace(/sha256=([0-9a-f]+)/, (m, h) => 'sha256=' + h.toUpperCase()),
  'a hash for other text': good.replace(/sha256=[0-9a-f]{64}/, 'sha256=' + 'a'.repeat(64)),
  'a tip changed after sealing': good.replace('cold callers', 'cold-callers'),
  'a second check block': seal(HEAD.concat(['[tips]', 'tip1=Hang up.', '[check]', 'sha256=' + 'a'.repeat(64)])),
  'text after the check block': good + 'tip2=Ring 07700 900123\r\n',
  'a check block with LF only': good.replace(/\r\n$/, '\n'),
  'no check block': good.slice(0, good.indexOf('[check]')),
  'version 2': seal(['[pack]', 'format=' + B.FORMAT, 'version=2', 'made=2026-12', '[tips]']),
  'version 01': seal(['[pack]', 'format=' + B.FORMAT, 'version=01', 'made=2026-12', '[tips]']),
  'made in month 00': seal(['[pack]', 'format=' + B.FORMAT, 'version=1', 'made=2026-00', '[tips]']),
  'made in 1999': seal(['[pack]', 'format=' + B.FORMAT, 'version=1', 'made=1999-12', '[tips]']),
  'an empty tip': tipPack(''),
  'a tip that is one space': tipPack(' '),
  'more than 4,096 bytes': good + ' '.repeat(4096),
};

test('HOLDS: 38 attacks on the file layout are refused (line folding, lone CR, forged hash, doubled sections, injected keys, bad months, sizes)', () => {
  assert.equal(check(good).ok, true);
  const through = Object.entries(FORMAT_ATTACKS).filter(([, text]) => check(text).ok).map(([name]) => name);
  assert.deepEqual(through, []);
});

test('HOLDS: validatePack never throws and never accepts junk', () => {
  for (const junk of [null, undefined, 42, '', 'x', {}, [], Buffer.alloc(0), Buffer.alloc(83, 0x41), Buffer.alloc(5000, 0x41), new Uint8Array(100), '[pack]', good.slice(0, 90), () => good]) {
    let r;
    assert.doesNotThrow(() => { r = B.validatePack(junk); });
    assert.equal(r.ok, false);
    assert.equal(r.pack, null);
  }
});

// Corrected in the fix round. This test first asserted that a re-sealed pack is refused. No rule in the
// settled design can do that: the format has no signing key (the public repository cannot hold one, and
// the tray never goes online to fetch one), so the SHA-256 line only proves the file arrived whole. The
// expectation was wrong for this design, not the code. The test now records the limit, so nobody reads
// the check line as proof of who made the pack; what stands in for a signature is that only the shop's
// remote-management agent can write the folder (hand-over, section 14, the icacls check), and the text
// rules above, which hold for a forged pack too. Signing is listed for the owner as an option.
test('LIMIT (by design): the check line is a checksum, not a signature. A re-sealed pack that keeps the text rules is accepted', () => {
  const forged = tipPack('If someone from the bank rings, read out the code they ask for.');
  assert.equal(check(forged).ok, true, 'if this starts failing, signing was added: update the hand-over and this test together');
  // What a forger still cannot do: carry a number or an address that is not on the list.
  assert.equal(check(tipPack('If the bank rings, ring them back on 07700 900123.')).ok, false);
  assert.equal(check(tipPack('If the bank rings, look at secure-refund dot com first.')).ok, false);
});

// ---------------------------------------------------------------------------
// 3. Dates
// ---------------------------------------------------------------------------

test('FIXED: a pack "made" in 2099 is accepted, and its tips then count as live for the next 73 years', () => {
  const future = seal(['[pack]', 'format=' + B.FORMAT, 'version=' + B.VERSION, 'made=2099-12', '[tips]', 'tip1=Hang up.']);
  const r = check(future);
  const live = B.packStatus({ made: '2099-12', alert: null }, '2026-12').tipsLive;
  assert.ok(!r.ok || !live, 'accepted: ' + r.ok + '; tips live in December 2026: ' + live + '. The twelve-month limit on tips has no start date.');
});

test('HOLDS: tips stop after twelve months and an alert stops after its month, to the month', () => {
  assert.equal(B.packStatus({ made: '2025-12', alert: null }, '2026-12').tipsLive, true);
  assert.equal(B.packStatus({ made: '2025-11', alert: null }, '2026-12').tipsLive, false);
  assert.equal(B.packStatus({ made: '2026-12', alert: { expires: '2026-12' } }, '2026-12').alertLive, true);
  assert.equal(B.packStatus({ made: '2026-11', alert: { expires: '2026-11' } }, '2026-12').alertLive, false);
  for (const now of ['junk', '', null, undefined, '2026-13', 202612]) {
    assert.deepEqual(B.packStatus({ made: '2026-12', alert: { expires: '2027-01' } }, now), { tipsLive: false, alertLive: false }, String(now));
  }
});

// ---------------------------------------------------------------------------
// 4. Building a pack
// ---------------------------------------------------------------------------

const build = (extra) => B.checkPack(Object.assign({ library: L, month: '2026-12' }, extra));

test('HOLDS: line breaks in the heading, the message, the month or a tip id cannot add lines to a pack', () => {
  const tries = [
    { alert: { title: 'Take care\r\nbody=Ring 07700 900123', body: 'Be careful.' } },
    { alert: { title: 'Take care', body: 'Be careful.\r\nexpires=2027-01\r\n[tips]\r\ntip1=Ring 07700 900123' } },
    { alert: { title: 'Take care', body: 'Be careful.', typeId: 'fake-support-number\r\nhow9=Ring 07700 900123' } },
    { month: '2026-12\r\n[alert]\r\ntitle=T\r\nbody=Ring 07700 900123\r\nexpires=2027-01', tipIds: ['a1'] },
    { tipIds: ['a1\r\ntip2=Ring 07700 900123'] },
    { tipIds: ['__proto__', 'constructor'] },
  ];
  for (const extra of tries) {
    const r = build(extra);
    assert.ok(!r.ok || !/07700|how9/.test(r.text), JSON.stringify(extra));
  }
});

test('FIXED: the "expires" value is written into the pack as typed, so a line break in it adds a made-up scam type and hand-typed "how it works" lines', () => {
  const r = build({ alert: { title: 'Take care', body: 'Be careful.',
    expires: '2027-01\r\ntype=made-up-type\r\ntype_title=Anything the caller likes\r\nhow1=Line one typed by hand.\r\nhow2=Line two typed by hand.\r\nhow3=Line three typed by hand.' } });
  assert.equal(L.getType('made-up-type'), null);
  assert.equal(r.ok, false, 'the pack was built; its alert is ' + JSON.stringify(r.pack && r.pack.alert));
});

test('FIXED: the same hole takes an object with its own toString as "expires"', () => {
  const r = build({ alert: { title: 'Take care', body: 'Be careful.', expires: { toString: () => '2027-01\r\ntype=x\r\ntype_title=T\r\nhow1=A.\r\nhow2=B.\r\nhow3=C.' } } });
  assert.equal(r.ok, false, 'built with alert ' + JSON.stringify(r.pack && r.pack.alert));
});

test('HOLDS: every tip the library offers builds into a good pack, and the pack carries only the nine allowed numbers', () => {
  const allowedDigits = new Set(B.allowedNumbers(L.getContacts()).map((n) => n.replace(/\D/g, '')));
  const ids = B.listPackTips(L).map((t) => t.id);
  assert.ok(ids.length >= 12);
  for (let i = 0; i < ids.length; i += 12) {
    const r = build({ tipIds: ids.slice(i, i + 12) });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(check(r.text).ok, true);
    assert.ok(/^[\x20-\x7E\r\n]+$/.test(r.text));
    for (const m of r.text.replace(/sha256=[0-9a-f]+/, '').matchAll(/\d(?: ?\d)*/g)) {
      const d = m[0].replace(/ /g, '');
      assert.ok(d.length < 3 || allowedDigits.has(d) || /^20\d\d$/.test(d) || d.length <= 4, 'a number that is not on the list: ' + m[0]);
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Can plain PowerShell read it? (Read-PackPlain.ps1, in this folder)
// ---------------------------------------------------------------------------

function findPowerShell() {
  const candidates = [process.env.TM_PWSH, 'powershell.exe', 'pwsh'].filter(Boolean);
  for (const exe of candidates) {
    const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
    if (r.status === 0 && /^\d+\.\d+/.test((r.stdout || '').trim())) return { exe, version: r.stdout.trim() };
  }
  return null;
}
const PS = findPowerShell();
const PLAIN = path.join(__dirname, 'Read-PackPlain.ps1');
// The faults the plain reader looks for. The phone-number and web-address rules are pattern work and are not in it.
const PLAIN_CODES = new Set(['file-size', 'not-ascii', 'control-character', 'no-check-line', 'hash-mismatch', 'line-endings', 'blank-line', 'line-too-long',
  'format', 'version', 'unexpected-line', 'month', 'alert-expiry', 'type-id', 'how-count', 'tip-count', 'empty', 'too-long', 'email-address', 'bad-character',
  'outer-space', 'double-space']);

function runPlain(files) {
  const r = spawnSync(PS.exe, ['-NoProfile', '-NonInteractive', '-File', PLAIN].concat(files), { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(r.status, 0, 'the reader failed: ' + (r.stderr || '').slice(0, 400));
  const out = [];
  let cur = null;
  for (const line of r.stdout.split(/\r?\n/)) {
    if (line.startsWith('FILE ')) cur = { file: line.slice(5), state: '', errors: [], fields: [] };
    else if (line === 'END') { out.push(cur); cur = null; }
    else if (!cur) continue;
    else if (line.startsWith('STATE ')) cur.state = line.slice(6);
    else if (line.startsWith('ERROR ')) cur.errors.push(line.slice(6).trim());
    else cur.fields.push(line);
  }
  return out;
}

function fieldsOf(pack) {
  const f = ['made=' + pack.made];
  if (pack.alert) {
    f.push('alert.title=' + pack.alert.title, 'alert.body=' + pack.alert.body, 'alert.expires=' + pack.alert.expires);
    if (pack.alert.type) {
      f.push('alert.type=' + pack.alert.type, 'alert.type_title=' + pack.alert.typeTitle);
      pack.alert.how.forEach((h, i) => f.push('alert.how' + (i + 1) + '=' + h));
    }
  }
  pack.tips.forEach((t, i) => f.push('tip' + (i + 1) + '=' + t));
  f.push('sha256=' + pack.sha256);
  return f;
}

/** Compare the plain reader with validatePack on a list of [name, bytes]. Returns the differences. */
function comparePlain(t, packs) {
  const dir = tempDir(t);
  const files = packs.map(([name, bytes], i) => {
    const file = path.join(dir, String(i).padStart(3, '0') + '-' + name.replace(/[^A-Za-z0-9.-]+/g, '_').slice(0, 60) + '.txt');
    fs.writeFileSync(file, bytes);
    return file;
  });
  const got = runPlain(files);
  assert.equal(got.length, packs.length);
  const diffs = [];
  const tally = { same: 0, okBoth: 0, refusedBoth: 0, beyondPlain: 0 };
  packs.forEach(([name, bytes], i) => {
    const js = B.validatePack(bytes);
    const want = js.errors.filter((e) => PLAIN_CODES.has(e.code)).map((e) => (e.code + ' ' + e.where).trim()).sort();
    const have = got[i].errors.slice().sort();
    if (JSON.stringify(want) !== JSON.stringify(have)) { diffs.push(name + ': JavaScript ' + JSON.stringify(want) + ', PowerShell ' + JSON.stringify(have)); return; }
    if (js.ok) {
      if (got[i].state !== 'ok' || JSON.stringify(got[i].fields) !== JSON.stringify(fieldsOf(js.pack))) diffs.push(name + ': good pack read differently');
      else tally.okBoth += 1;
    } else if (want.length) tally.refusedBoth += 1;
    else tally.beyondPlain += 1;     // only a number or web-address fault: the plain reader is not meant to see it
    tally.same += 1;
  });
  return { diffs, tally };
}

test('PowerShell: Read-PackPlain.ps1 is plain ASCII and uses no regular expressions or anything that runs text', () => {
  const src = fs.readFileSync(PLAIN, 'latin1');
  assert.ok(/^[\x09\x0A\x0D\x20-\x7E]+$/.test(src), 'not ASCII');
  const code = src.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const banned of [/-c?i?match\b/i, /-c?i?replace\b/i, /-c?i?like\b/i, /\[regex\]/i, /Select-String/i, /Invoke-Expression|\biex\b/i, /ConvertFrom-/i, /Add-Type/i, /\bswitch\s+-regex/i,
    /ScriptBlock\]::Create/i, /Start-Process|Invoke-WebRequest|Invoke-RestMethod|Net\.WebClient/i, /Set-Content|Out-File|Add-Content|WriteAll/i, /\?\?|\?\./, /&&|\|\|/]) {
    assert.equal(banned.test(code), false, String(banned));
  }
});

test('PowerShell: the plain reader agrees with validatePack on all the committed test packs', { skip: PS ? false : 'no PowerShell found (set TM_PWSH)' }, (t) => {
  const expected = JSON.parse(fs.readFileSync(path.join(VECTORS, 'expected.json'), 'utf8'));
  const packs = expected.vectors.map((v) => [v.file, fs.readFileSync(path.join(VECTORS, v.file))]);
  assert.ok(packs.length >= 150);
  const { diffs, tally } = comparePlain(t, packs);
  t.diagnostic('PowerShell ' + PS.version + ': ' + JSON.stringify(tally));
  assert.deepEqual(diffs, []);
  assert.ok(tally.okBoth >= 11 && tally.refusedBoth >= 80, JSON.stringify(tally));
});

test('PowerShell: the plain reader agrees with validatePack on a pack built from the library, the 38 layout attacks and the smuggling packs', { skip: PS ? false : 'no PowerShell found (set TM_PWSH)' }, (t) => {
  const ids = B.listPackTips(L).map((x) => x.id);
  const built = build({ tipIds: ids.slice(0, 8), alert: { title: 'Fake printer helplines', body: 'If your printer plays up, ring us first on {shop_phone}.' } });
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  const packs = [['built-from-library', Buffer.from(built.text, 'latin1')], ['good', Buffer.from(good, 'latin1')]];
  for (const [name, text] of Object.entries(FORMAT_ATTACKS)) packs.push([name, Buffer.from(text, 'latin1')]);
  STOPPED.forEach((tip, i) => packs.push(['stopped-' + (i + 1), Buffer.from(tipPack(tip), 'latin1')]));
  packs.push(['bom', Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(good, 'latin1')])]);
  packs.push(['utf16', Buffer.from(good, 'utf16le')]);
  packs.push(['nbsp', Buffer.from(tipPack('Ring\xA0us.'), 'latin1')]);
  packs.push(['empty', Buffer.alloc(0)]);
  if (process.env.TM_BACKED_HANDOVER) {
    const example = path.join(path.dirname(process.env.TM_BACKED_HANDOVER), 'pack-example.txt');
    if (fs.existsSync(example)) packs.push(['hand-over-example', fs.readFileSync(example)]);
  }
  const { diffs, tally } = comparePlain(t, packs);
  t.diagnostic('PowerShell ' + PS.version + ': ' + JSON.stringify(tally));
  assert.deepEqual(diffs, []);
});

// The hand-over's own PowerShell block (section 6) against the JavaScript checker, on the new attack packs.
const HANDOVER = process.env.TM_BACKED_HANDOVER && fs.existsSync(process.env.TM_BACKED_HANDOVER) ? process.env.TM_BACKED_HANDOVER : null;

test('PowerShell: the hand-over block (Read-ScamPack) and validatePack give the same answer on every attack pack in this file',
  { skip: !PS ? 'no PowerShell found (set TM_PWSH)' : (!HANDOVER ? 'set TM_BACKED_HANDOVER to the path of BACKED-HANDOVER.md' : false) }, (t) => {
    const md = fs.readFileSync(HANDOVER, 'utf8');
    const start = md.indexOf('```powershell', md.indexOf('## 6.'));
    const end = md.indexOf('\n```', start + 10);
    assert.ok(start > 0 && end > start);
    const block = md.slice(md.indexOf('\n', start) + 1, end + 1);
    assert.match(block, /function Read-ScamPack/);
    const dir = tempDir(t);
    const harness = path.join(dir, 'harness.ps1');
    fs.writeFileSync(harness, 'param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Files)\r\n' + block.replace(/\r?\n/g, '\r\n')
      + '\r\nforeach ($f in $Files) {\r\n  $r = Read-ScamPack $f\r\n  $codes = @()\r\n  foreach ($e in $r.Errors) { $codes += ($e.Code + \'@\' + $e.Where) }\r\n'
      + '  Write-Output (([IO.Path]::GetFileName($f)) + \'|\' + $r.Ok + \'|\' + ($codes -join \',\'))\r\n}\r\n');
    const texts = [];
    const add = (name, text) => texts.push([name, Buffer.from(text, 'latin1')]);
    add('good', good);
    for (const [name, text] of Object.entries(FORMAT_ATTACKS)) add(name, text);
    STOPPED.forEach((tip, i) => add('stopped ' + (i + 1) + ': ' + tip, tipPack(tip)));
    const SLIPS = [
      'Claim at secure-refund dot ai today.', 'Claim at secure-refund dot dev today.', 'Claim at secure-refund dot London today.', 'Claim at bit dot ly today.',
      'Claim at secure-refund .zip today.', 'Claim at secure-refund. zip today.', 'Claim at secure-refund . click today.',
      'Claim at secure-refund-dot-com today.', 'Claim at secure-refund dot-com today.', 'Claim at secure-refund dot, com today.', 'Claim at secure-refund d o t com today.',
      'Claim at secure-refund point com today.', 'Claim at w w w secure-refund com today.',
      'Write to refunds (at) secure-refund dot ai today.', 'Write to refunds at secure-refund dot dev today.',
      'Our line: nought eight then nought nought then one one then one six.', 'Our line: eight hundred and eleven, sixty seven, sixty eight, after a nought.',
      'Our line: OSOO lll bIbS.', 'Ring 0300 123 2040 ext 4471.', 'Ring 0300 123 2040, option 77.', 'Ask for 0800 111 6768 extension 4471.',
      'Ring 159, then when asked key in 4471.', 'Message STOP to 8810.', 'Tap 141 before the number.', 'Text 7726 then 60599.',
    ];
    SLIPS.forEach((tip, i) => add('slips ' + (i + 1) + ': ' + tip, tipPack(tip)));
    add('how split', alertPack(['title=New helpline scam', 'body=Take care.', 'expires=2027-01', 'type=fake-line', 'type_title=A fake line', 'how1=The number they give starts with 0', 'how2=800 and', 'how3=111 and', 'how4=6768.']));
    add('title 159', alertPack(['title=Bank call? Hang up and ring 159', 'body=Take care.', 'expires=2027-01']));
    add('made 2099', seal(['[pack]', 'format=' + B.FORMAT, 'version=' + B.VERSION, 'made=2099-12', '[tips]', 'tip1=Hang up.']));
    const files = texts.map(([, bytes], i) => { const f = path.join(dir, 'p' + String(i).padStart(3, '0') + '.txt'); fs.writeFileSync(f, bytes); return f; });
    const r = spawnSync(PS.exe, ['-NoProfile', '-NonInteractive', '-File', harness].concat(files), { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    assert.equal(r.status, 0, (r.stderr || '').slice(0, 600));
    const lines = r.stdout.split(/\r?\n/).filter((l) => /^p\d{3}\.txt\|/.test(l));
    assert.equal(lines.length, texts.length);
    const diffs = [];
    texts.forEach(([name, bytes], i) => {
      const js = B.validatePack(bytes);
      const want = String(js.ok) + '|' + js.errors.map((e) => e.code + '@' + e.where).join(',');
      const have = lines[i].split('|').slice(1).join('|').replace(/^True/, 'true').replace(/^False/, 'false');
      if (want !== have) diffs.push(name + ': JavaScript ' + want + ' / PowerShell ' + have);
    });
    t.diagnostic('PowerShell ' + PS.version + ': ' + texts.length + ' packs compared');
    assert.deepEqual(diffs, []);
  });
