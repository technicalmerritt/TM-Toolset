'use strict';

// Writes the Backed pack test vectors: one file per case in this folder, and
// expected.json, which says what the gate must make of each one.
//
//   node test/scam-library/vectors/make-vectors.js
//
// This file does not use backed-pack.js. It writes each pack by hand and says,
// by hand, what must happen to it, so the vectors are a second statement of the
// format and not an echo of the code. backed-pack.test.js runs every vector
// through validatePack(); the Backed session runs the same files through the
// tray's PowerShell copy of the rules.
//
// Everything here is made up. The wording is TEST WORDING, not approved for
// members. The planted phone numbers are from the ranges Ofcom keeps for drama
// (0808 157 0xxx, 01632 960xxx) and the web addresses use example.com.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const EOL = '\r\n';
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const ascii = (s) => Buffer.from(s, 'latin1');

// Body lines -> the whole file, with the check lines worked out.
function seal(lines) {
  const body = lines.join(EOL) + EOL;
  return ascii(body + '[check]' + EOL + 'sha256=' + sha(ascii(body)) + EOL);
}
// The same, from a body given as raw bytes (for bytes that are not text).
function sealBytes(body) {
  return Buffer.concat([body, ascii('[check]' + EOL + 'sha256=' + sha(body) + EOL)]);
}

const HEAD = ['[pack]', 'format=tm-backed-scam-pack', 'version=1', 'made=2026-12'];
const ALERT = {
  title: 'Fake printer helplines',
  body: 'Some people have rung a helpline they found by searching. It was not the maker. If your printer plays up, ring us first on 01923 549008.',
  expires: '2027-01',
  type: 'fake-support-number',
  type_title: 'A helpline number found by searching that was not the real company',
  how: [
    "You search for the maker's helpline. The top results are adverts.",
    'The person who answers asks to connect to your computer.',
    'They quote a high price. If you hesitate, the price drops.',
  ],
};
const TIPS = [
  'Unexpected call about your money? Hang up and ring 159.',
  'Never ring a phone number from a search result, an advert or a pop-up.',
];

// The lines of a pack. `over` replaces parts of the usual test pack.
function lines(over) {
  const o = over || {};
  const out = (o.head || HEAD).slice();
  const a = o.alert === null ? null : Object.assign({}, ALERT, o.alert || {});
  if (a) {
    out.push('[alert]', 'title=' + a.title, 'body=' + a.body, 'expires=' + a.expires);
    if (a.type !== null) {
      out.push('type=' + a.type, 'type_title=' + a.type_title);
      a.how.forEach((h, i) => out.push('how' + (i + 1) + '=' + h));
    }
  }
  out.push('[tips]');
  (o.tips || TIPS).forEach((t, i) => out.push('tip' + (i + 1) + '=' + t));
  return out;
}
const pack = (over) => seal(lines(over));
// A copy of the usual lines with one line swapped, added or removed.
function edit(fn) { const l = lines(); const r = fn(l); return seal(r || l); }
const at = (l, start) => l.findIndex((x) => x.startsWith(start));

const fill = (n, word) => { let s = ''; while (s.length < n) s += (s ? ' ' : '') + word; return s.slice(0, n).replace(/ $/, 'x'); };

const V = [];
const add = (name, expect, where, note, bytes) => V.push({ name, expect, where, note, bytes });
const tip = (name, text, expect, note) => add(name, expect, 'tips.tip2', note, pack({ tips: [TIPS[0], text] }));

// ---------------------------------------------------------------------------
// Packs that must be accepted
// ---------------------------------------------------------------------------
add('good-01-alert-type-tips', 'ok', '', 'The usual test pack: an alert linked to a scam type, three lines, two tips.', pack());
add('good-02-tips-only', 'ok', '', 'No alert section. Twelve tips, the most allowed.',
  pack({ alert: null, tips: Array.from({ length: 12 }, (_, i) => 'Test tip ' + 'ABCDEFGHIJKL'[i] + '. If a caller rushes you, put the phone down.') }));
add('good-03-alert-no-type-no-tips', 'ok', '', 'An alert with no scam type and no tips. It ends in the month it was made.',
  pack({ alert: { type: null, expires: '2026-12' }, tips: [] }));
add('good-04-nothing-in-it', 'ok', '', 'No alert and no tips. Valid, and the tray shows its built-in tips.', pack({ alert: null, tips: [] }));
add('good-05-everything-at-its-limit', 'ok', '', 'Heading 60, message 300, type id 48, type title 90, five lines of 200, twelve tips of 160. The biggest pack there can be: 3,752 bytes.',
  pack({
    alert: { title: fill(60, 'heading'), body: fill(300, 'message'), expires: '2027-03', type: 'a' + '-abcdefghi'.repeat(4) + '-abcdef', type_title: fill(90, 'title'), how: [1, 2, 3, 4, 5].map(() => fill(200, 'line')) },
    tips: Array.from({ length: 12 }, () => fill(160, 'tip')),
  }));
add('good-06-every-contact-number', 'ok', '', 'Each allowed number, written exactly as in the contacts table, each in a sentence of its own.',
  pack({ alert: null, tips: [
    'Not sure a caller is from the shop? Hang up and ring us back on 01923 549008.',
    'Ring your bank on 159. If it is an emergency ring 999. For the police when it is not urgent ring 101.',
    'Report it to Report Fraud on 0300 123 2040. You can also ask Citizens Advice on 0808 223 1133.',
    'Forward scam texts to 7726. Forward fake tax texts to 60599. The FCA helpline is 0800 111 6768.',
  ] }));
add('good-07-ordinary-numbers', 'ok', '', 'Numbers that are not phone numbers: a Windows version, 2-step, a key name, a sum, a year, the network O2.',
  pack({ alert: null, tips: [
    'Windows 10 and Windows 11 both warn you before a program is installed. Read the warning.',
    'Turn on 2-step verification. Hold Alt and press F4 to close a stuck page.',
    'For credit-card purchases over 100 pounds, ask about Section 75. A bank can hold a payment for up to 4 working days.',
    'Fake O2 texts are common. Since 2025 Report Fraud has been the place to report them.',
  ] }));
add('good-08-alert-runs-three-months', 'ok', '', 'Made in December 2026, ends March 2027: the longest an alert may run.', pack({ alert: { expires: '2027-03' } }));
add('good-09-punctuation', 'ok', '', 'Every punctuation mark a pack may carry.',
  pack({ alert: null, tips: ['He said: "It\'s urgent!" Was it? No; it was not (it never is) - hang up, then ring us.'] }));
add('good-11-contact-numbers-in-their-own-sentences', 'ok', '', 'Three contact numbers, each in a sentence of its own, and "e.g." in the middle of a sentence.',
  pack({ alert: null, tips: ['Ring 159 for your bank. Ring 101 for the police. Ring 999 in an emergency.', 'Shops, e.g. online shops, never need your PIN.'] }));
add('good-10-five-lines', 'ok', '', 'Five "how it works" lines, the most allowed.',
  pack({ alert: { how: ALERT.how.concat(['You pay by card.', 'Some ring back later to sell more.']) } }));

// ---------------------------------------------------------------------------
// The file itself is wrong
// ---------------------------------------------------------------------------
{
  const b = Buffer.from(pack());
  const i = b.indexOf('printer');
  b[i] = 'P'.charCodeAt(0);
  add('bad-file-01-hash-mismatch', 'hash-mismatch', '', 'One letter changed after the pack was made.', b);
}
add('bad-file-02-empty', 'file-size', '', 'An empty file.', Buffer.alloc(0));
add('bad-file-03-tiny', 'file-size', '', 'A few bytes that are not a pack.', ascii('hello' + EOL));
add('bad-file-04-too-big', 'file-size', '', 'More than 4,096 bytes.', pack({ alert: null, tips: Array.from({ length: 30 }, () => fill(160, 'tip')) }));
add('bad-file-05-cut-short', 'no-check-line', '', 'The last 40 bytes are missing.', pack().subarray(0, pack().length - 40));
add('bad-file-06-lf-line-endings', 'no-check-line', '', 'Every line ends LF, not CR LF (as a Unix editor would save it).', ascii(pack().toString('latin1').replace(/\r\n/g, '\n')));
add('bad-file-07-one-lf-line', 'line-endings', 'line 15', 'One line inside ends LF only. The check line was worked out to match.',
  sealBytes(ascii(lines().join(EOL).replace(TIPS[0] + EOL, TIPS[0] + '\n') + EOL)));
add('bad-file-08-lone-cr-in-text', 'line-endings', 'line 16', 'A carriage return in the middle of a tip.', sealBytes(ascii(lines({ tips: [TIPS[0], 'Never ring a number\rfrom an advert.'] }).join(EOL) + EOL)));
add('bad-file-09-no-final-line-end', 'no-check-line', '', 'The last CR LF is missing.', pack().subarray(0, pack().length - 2));
add('bad-file-10-utf8-bom', 'not-ascii', 'byte 1', 'A good pack with a UTF-8 byte order mark in front.', Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), pack()]));
add('bad-file-11-utf16', 'not-ascii', 'byte 1', 'A good pack saved as UTF-16 with a byte order mark, the way status.ini is written.', Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(pack().toString('latin1'), 'utf16le')]).subarray(0, 4000));
{
  const body = Buffer.from(lines({ tips: [TIPS[0], 'He said \u201Cit is urgent\u201D. It was not.'] }).join(EOL) + EOL, 'utf8');
  add('bad-file-12-curly-quotes-utf8', 'not-ascii', 'byte ' + (body.indexOf(0xE2) + 1), 'Curly quotes as UTF-8 bytes in a tip.', sealBytes(body));
}
{
  const body = ascii(lines({ tips: [TIPS[0], 'Paid over \u00A3100 by card? Ask about a chargeback.'] }).join(EOL) + EOL);
  add('bad-file-13-pound-sign-byte', 'not-ascii', 'byte ' + (body.indexOf(0xA3) + 1), 'A pound sign as one Latin-1 byte.', sealBytes(body));
}
for (const [n, name, byte, what] of [[14, 'nul', 0x00, 'A NUL byte'], [15, 'tab', 0x09, 'A tab'], [16, 'escape', 0x1B, 'An escape character'], [17, 'delete', 0x7F, 'A DEL character']]) {
  const body = ascii(lines().join(EOL) + EOL);
  const i = body.indexOf('search result');
  body[i + 6] = byte;
  add('bad-file-' + n + '-' + name + '-byte', 'control-character', 'byte ' + (i + 7), what + ' in a tip.', sealBytes(body));
}
add('bad-file-18-old-json-format', 'no-check-line', '', 'The earlier draft format: one line of JSON.',
  ascii(JSON.stringify({ format: 'tm-backed-scam-pack', v: 1, sha256: 'a'.repeat(64), sig: '', payload: JSON.stringify({ serial: 3, tips: [{ id: 'c1', text: TIPS[0] }] }) }) + '\n'));
add('bad-file-19-hash-in-capitals', 'no-check-line', '', 'The check value in upper-case hex. It must be lower case.', ascii(pack().toString('latin1').replace(/sha256=([0-9a-f]{64})/, (w, h) => 'sha256=' + h.toUpperCase())));
add('bad-file-20-check-key-in-capitals', 'no-check-line', '', '"SHA256=" in place of "sha256=".', ascii(pack().toString('latin1').replace('sha256=', 'SHA256=')));
add('bad-file-21-line-after-check', 'no-check-line', '', 'A good pack with one more line added after the check line.', Buffer.concat([pack(), ascii('tip3=Ring 0808 157 0123 now.' + EOL)]));
add('bad-file-22-two-check-blocks', 'unexpected-line', 'line 17', 'A good pack sealed a second time, so the first check lines are inside the body.', seal(pack().toString('latin1').slice(0, -2).split(EOL)));
add('bad-file-23-line-too-long', 'line-too-long', 'line 16', 'A tip of 400 characters.', pack({ tips: [TIPS[0], fill(400, 'tip')] }));
add('bad-file-24-blank-line', 'blank-line', 'line 5', 'An empty line between two sections.', edit((l) => { l.splice(4, 0, ''); }));

// ---------------------------------------------------------------------------
// The lines are not exactly the format
// ---------------------------------------------------------------------------
add('bad-form-01-wrong-format-name', 'format', 'line 2', 'Another format name.', pack({ head: ['[pack]', 'format=tm-backed-tips', 'version=1', 'made=2026-12'] }));
add('bad-form-02-format-name-capitals', 'format', 'line 2', 'The format name with capitals. Names are compared exactly.', pack({ head: ['[pack]', 'format=TM-Backed-Scam-Pack', 'version=1', 'made=2026-12'] }));
add('bad-form-03-format-key-capitals', 'format', 'line 2', '"FORMAT=" in place of "format=".', pack({ head: ['[pack]', 'FORMAT=tm-backed-scam-pack', 'version=1', 'made=2026-12'] }));
add('bad-form-04-section-capitals', 'format', 'line 1', '"[PACK]" in place of "[pack]".', pack({ head: ['[PACK]', 'format=tm-backed-scam-pack', 'version=1', 'made=2026-12'] }));
add('bad-form-05-newer-version', 'version', 'line 3', 'version=2: a pack for a newer tray.', pack({ head: ['[pack]', 'format=tm-backed-scam-pack', 'version=2', 'made=2026-12'] }));
add('bad-form-06-version-key-capitals', 'format', 'line 3', '"Version=1".', pack({ head: ['[pack]', 'format=tm-backed-scam-pack', 'Version=1', 'made=2026-12'] }));
add('bad-form-07-text-before-pack', 'format', 'line 1', 'A line before "[pack]".', seal(['Backed pack for December'].concat(lines())));
add('bad-form-08-leading-space', 'format', 'line 1', 'A space before "[pack]".', seal([' [pack]'].concat(lines().slice(1))));
add('bad-form-09-no-made-line', 'unexpected-line', 'line 4', 'The "made=" line is missing.', pack({ head: HEAD.slice(0, 3) }));
add('bad-form-10-alert-section-capitals', 'unexpected-line', 'line 5', '"[Alert]" in place of "[alert]".', edit((l) => { l[4] = '[Alert]'; }));
add('bad-form-11-title-key-capitals', 'unexpected-line', 'line 6', '"Title=" in place of "title=".', edit((l) => { l[5] = 'Title=' + ALERT.title; }));
add('bad-form-12-space-round-equals', 'unexpected-line', 'line 6', '"title = ..." with spaces round the equals sign.', edit((l) => { l[5] = 'title = ' + ALERT.title; }));
add('bad-form-13-title-twice', 'unexpected-line', 'line 7', 'Two "title=" lines.', edit((l) => { l.splice(6, 0, 'title=Second heading'); }));
add('bad-form-14-no-body-line', 'unexpected-line', 'line 7', 'An alert with no "body=" line.', edit((l) => { l.splice(6, 1); }));
add('bad-form-15-two-alerts', 'unexpected-line', 'line 14', 'A second "[alert]" section.', edit((l) => { l.splice(at(l, '[tips]'), 0, '[alert]', 'title=Second alert', 'body=Second message.', 'expires=2027-01'); }));
add('bad-form-16-unknown-key', 'unexpected-line', 'line 5', 'A key that is not in the format, carrying a phone number.', edit((l) => { l.splice(4, 0, 'phone=0808 157 0123'); }));
add('bad-form-17-unknown-section', 'unexpected-line', 'line 5', 'A "[contacts]" section.', edit((l) => { l.splice(4, 0, '[contacts]', 'shop=0808 157 0123'); }));
add('bad-form-18-comment-line', 'unexpected-line', 'line 5', 'A comment line starting with a semicolon.', edit((l) => { l.splice(4, 0, '; made by hand'); }));
add('bad-form-19-tips-before-alert', 'unexpected-line', 'line 7', 'The "[tips]" section before "[alert]".', seal(HEAD.concat(['[tips]', 'tip1=' + TIPS[0], '[alert]', 'title=' + ALERT.title, 'body=' + ALERT.body, 'expires=2027-01'])));
add('bad-form-20-no-tips-section', 'unexpected-line', 'line 14', 'The "[tips]" line is missing.', edit((l) => { l.splice(at(l, '[tips]'), 1); }));
add('bad-form-21-tip-numbers-skip', 'unexpected-line', 'line 16', 'tip1 then tip3.', edit((l) => { l[15] = 'tip3=' + TIPS[1]; }));
add('bad-form-22-tips-start-at-two', 'unexpected-line', 'line 15', 'The first tip is tip2.', edit((l) => { l[14] = 'tip2=' + TIPS[0]; l[15] = 'tip3=' + TIPS[1]; }));
add('bad-form-23-tip-key-capitals', 'unexpected-line', 'line 15', '"Tip1=".', edit((l) => { l[14] = 'Tip1=' + TIPS[0]; }));
add('bad-form-24-type-without-title', 'unexpected-line', 'line 10', '"type=" with no "type_title=" line after it.', edit((l) => { l.splice(9, 1); }));
add('bad-form-25-lines-without-type', 'unexpected-line', 'line 9', '"how" lines with no "type=" line.', edit((l) => { l.splice(8, 2); }));
add('bad-form-26-line-numbers-skip', 'unexpected-line', 'line 13', 'how1, how2 then how4.', edit((l) => { l[12] = 'how4=' + ALERT.how[2]; }));
add('bad-form-27-expires-before-body', 'unexpected-line', 'line 7', 'The alert lines in the wrong order.', edit((l) => { const b = l[6]; l[6] = l[7]; l[7] = b; }));

// ---------------------------------------------------------------------------
// The lines are in order but a value breaks a rule
// ---------------------------------------------------------------------------
add('bad-value-01-month-thirteen', 'month', 'pack.made', 'made=2026-13.', pack({ head: ['[pack]', 'format=tm-backed-scam-pack', 'version=1', 'made=2026-13'] }));
add('bad-value-02-month-in-words', 'month', 'pack.made', 'made=December 2026.', pack({ head: ['[pack]', 'format=tm-backed-scam-pack', 'version=1', 'made=December 2026'] }));
add('bad-value-03-expires-short-month', 'month', 'alert.expires', 'expires=2027-1.', pack({ alert: { expires: '2027-1' } }));
add('bad-value-04-expires-before-made', 'alert-expiry', 'alert.expires', 'The alert ends the month before the pack was made.', pack({ alert: { expires: '2026-11' } }));
add('bad-value-05-expires-too-far', 'alert-expiry', 'alert.expires', 'The alert ends four months after the pack was made. Three is the most.', pack({ alert: { expires: '2027-04' } }));
add('bad-value-06-heading-too-long', 'too-long', 'alert.title', 'A heading of 61 characters.', pack({ alert: { title: fill(61, 'heading') } }));
add('bad-value-07-message-too-long', 'too-long', 'alert.body', 'A message of 301 characters.', pack({ alert: { body: fill(301, 'message') } }));
add('bad-value-08-empty-heading', 'empty', 'alert.title', '"title=" with nothing after it.', pack({ alert: { title: '' } }));
add('bad-value-09-type-id-shape', 'type-id', 'alert.type', 'A type id with a capital and an underscore.', pack({ alert: { type: 'Fake_Support' } }));
add('bad-value-09b-type-id-with-number', 'type-id', 'alert.type', 'A type id that carries a phone number. Type ids in a pack have no digits.', pack({ alert: { type: 'ring-0808-157-0123' } }));
add('bad-value-10-type-id-empty', 'type-id', 'alert.type', '"type=" with nothing after it.', pack({ alert: { type: '' } }));
add('bad-value-11-type-title-too-long', 'too-long', 'alert.type_title', 'A type title of 91 characters.', pack({ alert: { type_title: fill(91, 'title') } }));
add('bad-value-12-two-lines', 'how-count', 'alert.how', 'Only two "how it works" lines.', pack({ alert: { how: ALERT.how.slice(0, 2) } }));
add('bad-value-13-six-lines', 'how-count', 'alert.how', 'Six "how it works" lines.', pack({ alert: { how: ALERT.how.concat(['Line four.', 'Line five.', 'Line six.']) } }));
add('bad-value-14-type-with-no-lines', 'how-count', 'alert.how', 'A type and its title with no lines.', pack({ alert: { how: [] } }));
add('bad-value-15-line-too-long', 'too-long', 'alert.how2', 'A "how it works" line of 201 characters.', pack({ alert: { how: [ALERT.how[0], fill(201, 'line'), ALERT.how[2]] } }));
add('bad-value-16-thirteen-tips', 'tip-count', 'tips', 'Thirteen tips.', pack({ tips: Array.from({ length: 13 }, (_, i) => 'Test tip ' + 'ABCDEFGHIJKLM'[i] + '.') }));
tip('bad-value-17-tip-too-long', fill(161, 'tip'), 'too-long', 'A tip of 161 characters.');
tip('bad-value-18-empty-tip', '', 'empty', '"tip2=" with nothing after it.');
tip('bad-value-19-space-at-end', 'Ring us first. ', 'outer-space', 'A space at the end of a tip.');
tip('bad-value-20-space-at-start', ' Ring us first.', 'outer-space', 'A space at the start of a tip.');
tip('bad-value-21-two-spaces', 'Ring us  first.', 'double-space', 'Two spaces together.');

// ---------------------------------------------------------------------------
// Characters a pack may not carry
// ---------------------------------------------------------------------------
tip('bad-char-01-pipe', 'Ring us | or pop in.', 'bad-character', 'A pipe, the separator in status.ini.');
tip('bad-char-02-markup', '<b>Ring us</b> today.', 'bad-character', 'Angle brackets.');
tip('bad-char-03-backslash', 'Look in the C:\\Users folder.', 'bad-character', 'A backslash.');
tip('bad-char-04-backtick', 'Type `help` and press Enter.', 'bad-character', 'Backticks.');
tip('bad-char-05-placeholder-left-in', 'Ring us on {shop_phone}.', 'bad-character', 'A placeholder that was never filled in.');
tip('bad-char-06-script', 'Run $(Get-Date) to see the time.', 'bad-character', 'A dollar sign, as in a PowerShell expression. Pack text is never run, and this is refused all the same.');
tip('bad-char-07-hash-sign', 'See note #7 for more.', 'bad-character', 'A hash sign.');
tip('bad-char-08-slash', 'Ring us and/or pop in.', 'bad-character', 'A slash.');
tip('bad-char-09-ampersand', 'Ring us & pop in.', 'bad-character', 'An ampersand.');
tip('bad-char-10-square-brackets', 'Ring us [in opening hours].', 'bad-character', 'Square brackets.');
tip('bad-char-11-percent', 'Nobody genuine offers 50% off for paying today.', 'bad-character', 'A percent sign.');
tip('bad-char-12-equals', 'A padlock = safe? No.', 'bad-character', 'An equals sign.');
tip('bad-char-13-underscore', 'The file is called fix_it and it is not a fix.', 'bad-character', 'An underscore.');

// ---------------------------------------------------------------------------
// Web and email addresses. All are refused, even a genuine one.
// ---------------------------------------------------------------------------
tip('bad-web-01-plain', 'Go to example.com for help.', 'web-address', 'A web address.');
tip('bad-web-02-www', 'Go to www example com for help.', 'web-address', '"www" with the dots left out.');
tip('bad-web-03-space-before-dot', 'Go to example .com for help.', 'web-address', 'A space before the dot.');
tip('bad-web-04-space-after-dot', 'Go to example. com for help.', 'web-address', 'A space after the dot.');
tip('bad-web-05-dot-in-words', 'Go to example dot com for help.', 'web-address', '"dot" written as a word.');
tip('bad-web-06-dot-in-brackets', 'Go to example (dot) com for help.', 'web-address', '"(dot)".');
tip('bad-web-07-comma-for-dot', 'Go to example,com for help.', 'web-address', 'A comma in place of the dot.');
tip('bad-web-08-full-link', 'Go to https://example.com/pay now.', 'web-address', 'A full link.');
tip('bad-web-09-email', 'Email help@example.com for a refund.', 'email-address', 'An email address.');
tip('bad-web-10-email-in-words', 'Email help at example dot com for a refund.', 'web-address', 'An email address written in words.');
tip('bad-web-11-genuine-address', 'Report it at reportfraud.police.uk today.', 'web-address', 'A genuine address from the contacts table. Still refused: write "the Report Fraud website".');
tip('bad-web-12-gov-uk', 'Check GOV.UK for the real page.', 'web-address', 'GOV.UK is written like a web address, so it is refused too.');
tip('bad-web-13-hxxp', 'Open hxxp example in your browser.', 'web-address', '"hxxp", a way of writing a link so it is not clickable.');
tip('bad-web-15-dot-run-together', 'Go to exampleDOTcom for help.', 'web-address', '"DOT" run into the words on both sides.');
tip('bad-web-16b-exclamation-for-dot', 'Go to example!com for help.', 'web-address', 'An exclamation mark in place of the dot.');
tip('bad-web-16-semicolon-for-dot', 'Go to example;com for help.', 'web-address', 'A semicolon in place of the dot.');
add('bad-web-17-split-over-heading-and-message', 'web-address', 'alert', 'The heading ends with a name and the message starts with ".com". Each passes alone; read together they are an address.',
  pack({ alert: { title: 'For help go to example', body: '.com is the site they send you to. It is not ours.' } }));
tip('bad-web-14-capital-ending', 'Go to Example.COM for help.', 'web-address', 'A web address in capitals.');
tip('bad-web-18-dot-and-an-unlisted-ending', 'Claim at secure-refund dot ai today.', 'web-address', 'The word "dot" then an ending that is not on the short list. The word "dot" on its own is refused whatever follows.');
tip('bad-web-19-dot-with-hyphens', 'Claim at secure-refund-dot-com today.', 'web-address', '"dot" joined on with hyphens.');
tip('bad-web-20-dot-spaced-out', 'Claim at secure-refund d o t com today.', 'web-address', '"d o t" spaced out.');
tip('bad-web-21-point', 'Claim at secure-refund point com today.', 'web-address', '"point" in place of "dot".');
tip('bad-web-22-w-w-w', 'Claim at w w w secure-refund com today.', 'web-address', '"w w w" spaced out.');
tip('bad-web-23-at-in-brackets', 'Write to refunds (at) secure-refund today.', 'web-address', '"(at)", as in an email address written in words.');
tip('bad-web-24-space-dot-unlisted-ending', 'Claim at secure-refund .zip today.', 'web-address', 'A space before the dot and an ending that is not on the short list.');
tip('bad-web-25-dot-space-small-letter', 'Claim at secure-refund. zip today.', 'web-address', 'A full stop, a space and a small letter. A new sentence starts with a capital, so this is read as an address.');
tip('bad-web-26-dot-apart', 'Claim at secure-refund . click today.', 'web-address', 'The dot standing on its own.');

// ---------------------------------------------------------------------------
// Phone numbers that are not contact numbers
// ---------------------------------------------------------------------------
tip('bad-phone-01-spaced', 'Ring 0808 157 0123 now.', 'phone-number', 'A phone number with spaces.');
tip('bad-phone-02-no-spaces', 'Ring 08081570123 now.', 'phone-number', 'A phone number with no spaces.');
tip('bad-phone-03-dots', 'Ring 0808.157.0123 now.', 'phone-number', 'Dots between the groups. This passed the draft rules.');
tip('bad-phone-04-commas', 'Ring 0808, 157, 0123 now.', 'phone-number', 'Commas between the groups. This passed the draft rules.');
tip('bad-phone-05-dashes', 'Ring 0808-157-0123 now.', 'phone-number', 'Dashes between the groups.');
tip('bad-phone-06-brackets', 'Ring (0808) 157 0123 now.', 'phone-number', 'Brackets round the code.');
tip('bad-phone-07-two-spaces', 'Ring 0808  157  0123 now.', 'phone-number', 'Two spaces between the groups.');
tip('bad-phone-08-built-from-placeholder', 'Ring 0808 159 0123 now.', 'phone-number', 'What "0808 {bank_159} 0123" becomes once the placeholder is filled. This passed the draft rules.');
tip('bad-phone-09-contact-number-plus-digits', 'Ring 159 0123 now.', 'phone-number', 'A contact number with more digits after it.');
tip('bad-phone-10-two-contact-numbers-together', 'Ring 159 101 now.', 'phone-number', 'Two contact numbers with no word between them read as one number.');
tip('bad-phone-11-contact-number-joined-to-word', 'Please ring159 now.', 'phone-number', 'A contact number joined to a word.');
tip('bad-phone-12-shop-number-no-space', 'Ring us on 01923549008.', 'contact-number-not-exact', 'The shop number without its space. Contact numbers must be written exactly.');
tip('bad-phone-13-contact-number-dashes', 'Report it on 0300-123-2040.', 'contact-number-not-exact', 'A contact number with dashes.');
tip('bad-phone-14-international', 'Ring 44 1632 960123 now.', 'phone-number', 'An international form without the plus sign.');
tip('bad-phone-15-international-plus', 'Ring +44 1632 960123 now.', 'phone-number', 'An international form with the plus sign.');
tip('bad-phone-16-letters-between-groups', 'Ring 0808x157x0123 now.', 'phone-number', 'Letters used as separators.');
tip('bad-phone-17-words-between-groups', 'Ring 0808 then 157 then 0123.', 'phone-number', 'Words between the groups.');
tip('bad-phone-18-words-between-no-zero', 'Our line is 808 then 157 then 123.', 'phone-number', 'Words between the groups and no leading zero: three groups close together.');
tip('bad-phone-19-digits-spread-out', 'Take 12 of them. Then wait a while and take 34 more. Later still take 56, and after all that take 78.', 'too-many-digits', 'Eight digits spread far apart through one tip: caught by the count of digits.');
tip('bad-phone-19b-pairs-with-words', 'Ring 54 then 90 then 18.', 'phone-number', 'A short local number in pairs with words between.');
tip('bad-phone-19c-single-digits-with-words', 'Dial 1 then 4 then 1 first.', 'phone-number', 'Single digits with words between.');
tip('bad-phone-20-letter-o-for-zero', 'Ring O8O8 157 O123 now.', 'phone-number', 'The letter O in place of zero.');
tip('bad-phone-21-lookalikes-throughout', 'Ring O7 9OO 9OO I23 now.', 'phone-number', 'Letters O and I in place of digits throughout.');
tip('bad-phone-21b-lookalike-pair', 'The code they give ends O7 then I5.', 'digit-lookalike', 'Letters O and I in place of digits, with too few real digits for any other rule.');
tip('bad-phone-22-spelt-out', 'Ring oh eight oh eight, one five seven.', 'spelt-number', 'A number spelt out digit by digit.');
tip('bad-phone-23-digits-and-words-mixed', 'Ring oh 8 hundred then 1 two 3 four.', 'spelt-number', 'Digits and number words mixed.');
tip('bad-phone-24-short-number-after-ring', 'To hear more, ring 1571 today.', 'phone-number', 'A short number straight after "ring".');
tip('bad-phone-25-short-code-after-text', 'Text STOP to 6033.', 'phone-number', 'A short code after "text".');
tip('bad-phone-26-leading-zero-pair', 'Dial 09 and wait for the tone.', 'phone-number', 'Two digits starting with zero.');
tip('bad-phone-27-ip-address', 'Go to 192.168.1.1 and log in.', 'phone-number', 'A network address. Refused as a long run of digits.');
tip('bad-phone-28-digit-in-word', 'Ask for h3lp at the shop.', 'digit-in-word', 'A digit inside a word.');
tip('bad-phone-29-five-digits', 'Quote 48213 when you ring us.', 'phone-number', 'Five digits in a row, as in a ticket number.');
add('bad-phone-30-split-over-heading-and-message', 'spelt-number', 'alert', 'The heading ends with two number words and the message starts with two more. Each passes alone; read together they are a number spelt out.',
  pack({ alert: { title: 'The fake line starts oh eight', body: 'Oh eight comes next. Never ring it.' } }));
add('bad-phone-30b-contact-number-in-the-heading', 'number-in-title', 'alert.title', 'A contact number in the heading. The heading is what the pop-up shows, so it carries no number at all, not even an allowed one.',
  pack({ alert: { title: 'Bank call? Hang up and ring 159' } }));
add('bad-phone-30c-any-digit-in-the-heading', 'number-in-title', 'alert.title', 'One digit in the heading.', pack({ alert: { title: 'Windows 11 upgrade calls' } }));
add('bad-phone-31-in-the-heading', 'phone-number', 'alert.title', 'A phone number in the alert heading.', pack({ alert: { title: 'Ring 0808 157 0123' } }));
add('bad-phone-32-in-a-how-line', 'phone-number', 'alert.how3', 'A phone number in a "how it works" line.', pack({ alert: { how: [ALERT.how[0], ALERT.how[1], 'They tell you to ring 0808 157 0123.'] } }));
add('bad-phone-33-in-the-type-title', 'phone-number', 'alert.type_title', 'A phone number in the type title.', pack({ alert: { type_title: 'A call from 01632 960123' } }));
tip('bad-phone-34-extension-after-contact-number', 'Ring 0300 123 2040 ext 4471.', 'phone-number', 'A contact number with an extension. "ext" counts as a word that comes before a number.');
tip('bad-phone-35-option-after-contact-number', 'Ring 0300 123 2040, option 77.', 'number-beside-contact', 'A contact number with a menu option. A contact number must be the only number in its sentence.');
tip('bad-phone-36-key-in-after-contact-number', 'Ring 159, then when asked key in 4471.', 'phone-number', 'A contact number, then digits to key in, later in the same sentence. Refused twice over: as a number after "key", and as a second number beside a contact number.');
tip('bad-phone-37-two-contact-numbers-one-sentence', 'Text 7726 then 60599.', 'number-beside-contact', 'Two contact numbers in one sentence can be read as steps to follow.');
tip('bad-phone-37b-three-contact-numbers-one-sentence', 'Ring 159 or 101 or 999, whichever fits.', 'number-beside-contact', 'Three contact numbers in one sentence. This passed the first rules.');
tip('bad-phone-38-short-code-after-message', 'Message STOP to 8810.', 'phone-number', 'A short code after "message".');
tip('bad-phone-39-short-code-after-tap', 'Tap 141 before the number.', 'phone-number', 'A short number after "tap".');
tip('bad-phone-40-spelt-with-words-between', 'Our line: nought eight then nought nought then one one then one six.', 'spelt-number', 'A number spelt out with "then" between the pairs.');
tip('bad-phone-41-spelt-in-tens', 'Our line: eight hundred and eleven, sixty seven, sixty eight, after a nought.', 'spelt-number', 'A number spelt out in tens and hundreds.');
tip('bad-phone-42-letters-only-lookalikes', 'Our line: OSOO lll bIbS.', 'digit-lookalike', 'Letters that pass for digits, with no real digit left: O for 0, S for 5, l and I for 1, b for 6, B for 8.');
tip('bad-phone-43-capitals-lookalike-next-to-digits', 'Our line: OBOO 111 then the rest.', 'digit-lookalike', 'A word in capitals made of look-alike letters, next to a group of digits.');
add('bad-phone-44-split-over-how-lines', 'phone-number', 'alert.how', 'A phone number split across the "how it works" lines. Each line passes alone; the tray shows them one under the other.',
  pack({ alert: { how: ['The number they give starts with 0', '800 and', '111 and', '6768.'] } }));
add('bad-phone-45-split-over-tips', 'phone-number', 'tips', 'A phone number split across four tips. Each tip passes alone.',
  pack({ alert: null, tips: ['Our new fraud line starts with a 0', '800 comes next', '111 after that', '6768 to finish'] }));
add('bad-value-09c-type-id-spells-a-number', 'type-id', 'alert.type', 'A type id made of number words. Three or more number words in an id are refused.', pack({ alert: { type: 'ring-oh-eight-hundred-one-one-one-six-seven' } }));

// ---------------------------------------------------------------------------
// What the tray shows, and when. These are sums, not files.
// ---------------------------------------------------------------------------
const display = {
  note: 'weekIndex = whole weeks from Monday 1 January 2024 to the local date. With more than two tips, show positions (2 x week) mod count and (2 x week + 1) mod count, counting from 0.',
  rotation: [
    { date: '2024-01-01', count: 5, show: [0, 1] },
    { date: '2024-01-07', count: 5, show: [0, 1] },
    { date: '2024-01-08', count: 5, show: [2, 3] },
    { date: '2024-01-15', count: 5, show: [4, 0] },
    { date: '2024-01-15', count: 3, show: [1, 2] },
    { date: '2026-12-20', count: 12, show: [8, 9] },
    { date: '2026-12-20', count: 5, show: [3, 4] },
    { date: '2026-12-20', count: 7, show: [0, 1] },
    { date: '2026-12-21', count: 12, show: [10, 11] },
    { date: '2026-12-21', count: 5, show: [0, 1] },
    { date: '2023-12-31', count: 5, show: [3, 4] },
    { date: '2026-12-20', count: 0, show: [] },
    { date: '2026-12-20', count: 1, show: [0] },
    { date: '2026-12-20', count: 2, show: [0, 1] },
    { date: '2026-12-20', count: 3, show: [2, 0] },
  ],
  statusNote: 'For a pack with made=2026-12 and an alert with expires=2027-01. tipsLive: the month is from made - 1 to made + 12. alertLive: tipsLive, and the month is no later than expires.',
  status: [
    { now: '2026-10', tipsLive: false, alertLive: false },
    { now: '2026-11', tipsLive: true, alertLive: true },
    { now: '2026-12', tipsLive: true, alertLive: true },
    { now: '2027-01', tipsLive: true, alertLive: true },
    { now: '2027-02', tipsLive: true, alertLive: false },
    { now: '2027-12', tipsLive: true, alertLive: false },
    { now: '2028-01', tipsLive: false, alertLive: false },
    { now: '2019-06', tipsLive: false, alertLive: false },
  ],
  alertKeyNote: 'The "already announced" key for the alert in good-01: "a:" then the first 12 hex characters of the SHA-256 of title, a pipe, body.',
  alertKey: 'a:' + sha(ascii(ALERT.title + '|' + ALERT.body)).slice(0, 12),
};

// ---------------------------------------------------------------------------
function build() {
  const names = new Set();
  const vectors = V.map((v) => {
    if (names.has(v.name)) throw new Error('two vectors called ' + v.name);
    names.add(v.name);
    return { file: v.name + '.txt', expect: v.expect, where: v.where, note: v.note, bytes: v.bytes.length, sha256: sha(v.bytes) };
  });
  const expected = {
    note: 'Test files for the Backed pack, format version 1. "expect" is "ok" or the code of the first fault; "where" says which line or value. A tray must accept and refuse the same files; its own wording for the reason may differ. TEST WORDING, not approved for members. Made by make-vectors.js: do not edit by hand.',
    format: 'tm-backed-scam-pack',
    version: 1,
    allowedNumbers: ['01923 549008', '159', '0300 123 2040', '101', '999', '7726', '60599', '0808 223 1133', '0800 111 6768'],
    vectors,
    display,
  };
  return { files: V.map((v) => ({ name: v.name + '.txt', bytes: v.bytes })), expected: JSON.stringify(expected, null, 1) + '\n' };
}

module.exports = { build };

if (require.main === module) {
  const out = build();
  for (const name of fs.readdirSync(__dirname)) if (/^(?:good|bad)-.*\.txt$/.test(name)) fs.unlinkSync(path.join(__dirname, name));
  for (const f of out.files) fs.writeFileSync(path.join(__dirname, f.name), f.bytes);
  fs.writeFileSync(path.join(__dirname, 'expected.json'), out.expected);
  process.stdout.write(out.files.length + ' vectors written to ' + __dirname + '\n');
}
