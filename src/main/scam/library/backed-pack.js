'use strict';

// Backed pack: one small text file that carries a chosen set of scam tips and,
// at most, one alert from this app to the shop's separate Backed tray app.
//
// The owner picks the tips and types the alert here. The file is saved, the
// owner uploads it to Syncro as a required file, and the tray reads it. Nothing
// is fetched from the internet and there is no key, no server and no signature.
//
// What this file does:
//   buildPack()     makes the text of a pack from tip ids and an alert
//   validatePack()  the strict gate. It runs on every export here, and the
//                   Backed tray must apply the same rules before it shows a
//                   word (the hand-over document gives them for PowerShell 5.1)
//   lintAlert()     soft warnings for the alert the owner typed: "this looks
//                   like a name or a ticket number". Never a hard block.
//
// Why the gate is strict. Pack text is only ever shown, never run. The harm it
// could do is in the words: a planted phone number or web address inside an app
// the member trusts. So a pack may contain NO web address, NO email address,
// and NO phone number except the exact contact numbers below. Placeholders are
// filled in BEFORE the check, so "0800 {bank_159} 1234" is checked as the
// number a member would read. It cannot stop a harmful sentence in plain
// words, or every way of spelling a number out. The owner's read-through, and
// Syncro as the only way a pack arrives, are the real controls. The SHA-256
// line shows the file arrived whole. It is a checksum, not a signature: it
// does not show who wrote it, and anyone who can write the file can write a
// matching line. A pack re-sealed that way still has to pass every text rule.
//
// The format (version 1), every line ending CR LF, ASCII 0x20 to 0x7E only:
//
//   [pack]
//   format=tm-backed-scam-pack
//   version=1
//   made=2026-12
//   [alert]                         (the whole section is left out when there is no alert)
//   title=...                       60 characters or fewer, and no digit (the tray's pop-up shows it)
//   body=...                        300 characters or fewer
//   expires=2027-01                 the last month the alert shows
//   type=fake-support-number        (these lines are left out when no scam type is linked; letters and hyphens only, never three number words)
//   type_title=...                  90 characters or fewer
//   how1=...                        three to five lines, 200 characters or fewer each
//   [tips]
//   tip1=...                        none to twelve tips, 160 characters or fewer each
//   [check]
//   sha256=<64 lower-case hex>      SHA-256 of every byte before the "[check]" line
//
// The order is fixed. No blank lines, no comments, no other keys or sections.
// Everything is compared exactly, capitals included.
//
// No customer data can be in a pack: tips and "how this scam works" lines come
// from the shipped library, and the alert is checked here. Nothing in this file
// reads or writes a file, uses the network or logs. Problem messages name the
// place and the kind of fault and never repeat the text, so they are safe to log.

const crypto = require('node:crypto');

const FORMAT = 'tm-backed-scam-pack';
const VERSION = 1;
const FILE_NAME = 'scam-pack.txt';
const EOL = '\r\n';
const TRAILER_BYTES = 82;   // "[check]" CR LF "sha256=" 64 hex CR LF

const LIMITS = Object.freeze({
  fileBytes: 4096,
  lineChars: 320,       // the longest line the format allows is "body=" plus 300 characters
  alertTitle: 60,
  alertBody: 300,
  typeId: 48,
  typeTitle: 90,
  howLine: 200,
  howLines: Object.freeze([3, 5]),
  tips: 12,
  tip: 160,
  alertMonths: 3,       // an alert may run until at most this many months after the pack was made
  packMonths: 12,       // the tray stops using a pack this many months after it was made
  freeDigits: 6,        // digits allowed in one piece of text, not counting contact numbers
});

// The first Monday the weekly tip rotation counts from.
const WEEK_ZERO = Object.freeze({ y: 2024, m: 1, d: 1 });

// ---------------------------------------------------------------------------
// 1. Text rules. The same list, in the same order, is in the hand-over for the
//    tray. Every pattern uses plain ASCII classes so JavaScript and .NET agree.
// ---------------------------------------------------------------------------

// Letters, digits, space and . , : ; ! ? ' " ( ) -   Nothing else.
const TEXT_RE = /^[A-Za-z0-9 .,:;!?'"()-]+$/;
// A scam type id in a pack: lower-case words joined by hyphens, and no digits,
// so an id can never carry a phone number. (Every shipped type id fits.)
const TYPE_ID_RE = /^[a-z]+(?:-[a-z]+)*$/;
const ADVICE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MONTH_RE = /^20[0-9]{2}-(?:0[1-9]|1[0-2])$/;
const TRAILER_RE = /^\[check\]\r\nsha256=([0-9a-f]{64})\r\n$/;

const TLD = '(?:com|co|uk|org|net|info|biz|io|app|online|site|xyz|support|help|shop|top|live|me|tv|eu|gov|ac|ltd|plc|us|cc|ru|cn)';
// [pattern, ignore case]. Any match means a web address.
const WEB_PATTERNS = Object.freeze([
  ['://', false],
  ['www', true],
  ['\\b(?:https?|hxxps?)\\b', true],
  ['[A-Za-z0-9-]\\.[A-Za-z]{2,}', false],                 // word.word, as in example.com
  ['[A-Za-z0-9][.,:;!?]+' + TLD + '\\b', true],           // example,com
  [' [.,] ?' + TLD + '\\b', true],                        // example .com
  ['[A-Za-z0-9]{2}\\. +' + TLD + '\\b', false],           // example. com (lower case after a full stop)
  ['dot *' + TLD + '\\b', true],                           // example dot com, exampleDOTcom
  ['\\( *dot *\\)', true],                                // example (dot) com
  // The endings above are a short list and there are over a thousand real ones,
  // so the rules below do not look at the ending at all.
  ['\\bdot\\b', true],                                    // the word "dot" on its own: example dot ai, example-dot-com
  ['\\bd +o +t\\b', true],                                // d o t
  ['\\bpoint +' + TLD + '\\b', true],                     // example point com
  ['\\bw +w +w\\b', true],                                // w w w
  ['\\( *at *\\)', true],                                 // name (at) example
  [' [.,] ?[A-Za-z]{2,10}\\b', false],                     // example .zip, example . click
  ['[A-Za-z0-9]{2}\\. +[a-z]', false],                     // example. zip (a small letter after a full stop)
].map(([src, ci]) => Object.freeze({ src, ci, re: new RegExp(src, ci ? 'i' : '') })));

// A digit run: digits joined by anything that is not a letter. So "0808 157 0123",
// "0808.157.0123", "0808, 157, 0123", "(0808) 157-0123" are each one run.
const RUN_SRC = '[0-9](?:[^A-Za-z0-9]*[0-9])*';
// A word such as ring or text, then up to two more words, straight before a number.
const PHONE_VERB_SRC = '\\b(?:ring|rang|call|dial|phone|telephone|tel|text|sms|whatsapp|fax|number|helpline|hotline|freephone|mobile|landline|message|tap|key|press|reply|send|enter|option|extension|ext|type|code)\\b[^A-Za-z0-9]{0,3}(?:[A-Za-z0-9]+[^A-Za-z0-9]+){0,2}$';
const PHONE_VERB_RE = new RegExp(PHONE_VERB_SRC, 'i');
const PHONE_VERB_LOOK_BACK = 40;
// Three or more groups of digits with no more than this many characters between
// each: "54 then 90 then 18". Letters used as separators.
const CHAIN_GAP = 12;
// A digit inside a word ("h3lp", "O8OO", "W1A") or letters inside a number ("0808x157").
const DIGIT_IN_WORD_SRC = '[A-Za-z][0-9]+[A-Za-z]|[0-9][A-Za-z]+[0-9]';
const DIGIT_IN_WORD_RE = new RegExp(DIGIT_IN_WORD_SRC);
// Letters that stand in for digits: "O7 9OO". The mobile network O2 is the one word let through.
const LOOKALIKE_OK = 'O2';
// A word of three or more letters made only of letters that pass for digits
// (O 0, I and l 1, S 5, B 8, Z 2). One on its own is an ordinary word ("boss").
// It counts as a disguised number when its capitals are mixed up ("bIbS"), when
// it is one letter repeated ("lll"), when three such words stand together, or
// when one in capitals stands next to a number ("OBOO 111").
const LOOK_WORD_SRC = '^[OoIlSsBbZz]{3,}$';
const LOOK_PLAIN_SRC = '^(?:[A-Z]?[a-z]+|[A-Z]+)$';
const LOOK_SAME_SRC = '^(?:O+|o+|I+|l+)$';
const LOOK_CAPS_SRC = '^[OISBZ]{2,}$';
const LOOK_WORD_RE = new RegExp(LOOK_WORD_SRC);
const LOOK_PLAIN_RE = new RegExp(LOOK_PLAIN_SRC);
const LOOK_SAME_RE = new RegExp(LOOK_SAME_SRC);
const LOOK_CAPS_RE = new RegExp(LOOK_CAPS_SRC);
const NUMBER_WORDS = Object.freeze(['zero', 'oh', 'nought', 'nil', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'double', 'treble', 'triple', 'hundred',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'thousand']);
const NUMBER_WORD_SET = new Set(NUMBER_WORDS);
// A number spelt out with words in between ("nought eight then nought nought
// then one one"): four number words or digit groups, two of them words, with
// no more than this many other words between one and the next.
const SPELT_GAP = 2;
const SPELT_TOKENS = 4;
const SPELT_WORDS = 2;

const NUMBER_CODES = ['phone-number', 'contact-number-not-exact', 'number-beside-contact', 'too-many-digits', 'digit-in-word', 'digit-lookalike', 'spelt-number'];
// The checks that are run again on pieces of text read one after the other
// (the "how it works" lines, the tips). The count of loose digits is left out:
// it is a limit for one piece of text.
const JOINED_CODES = ['web-address', 'phone-number', 'contact-number-not-exact', 'number-beside-contact', 'digit-in-word', 'digit-lookalike', 'spelt-number'];

const digitsOf = (s) => s.replace(/[^0-9]/g, '');

/**
 * The number rules for one piece of text. `allowed` is a Set of the exact
 * contact numbers ("0300 123 2040"); `allowedDigits` is the same numbers with
 * the spaces taken out.
 * @returns {string[]} codes, in the order of NUMBER_CODES
 */
function numberCodes(s, allowed, allowedDigits) {
  const found = new Set();
  let free = 0;
  let lastEnd = -1;       // where the run before this one ended
  let chain = 0;          // runs so far in this chain
  let chainFree = 0;      // how many of them are not contact numbers
  // A contact number must be the only number in its sentence, so it cannot be
  // given an extension, a menu option or a second number to ring after it.
  const sentenceOf = (at) => {
    let n = 0;
    for (let i = 0; i < at; i += 1) { if (s[i] === '.' || s[i] === '!' || s[i] === '?') n += 1; }
    return n;
  };
  const contactSentences = new Set();
  const otherSentences = new Set();
  const contactTwice = new Set();
  for (const m of s.matchAll(new RegExp(RUN_SRC, 'g'))) {
    const run = m[0];
    const start = m.index;
    const end = start + run.length;
    const isContact = allowed.has(run);
    if (lastEnd >= 0 && start - lastEnd <= CHAIN_GAP) chain += 1; else { chain = 1; chainFree = 0; }
    if (!isContact) chainFree += 1;
    if (chain >= 3 && chainFree >= 1) found.add('phone-number');
    lastEnd = end;
    if (isContact) {
      // A contact number, written exactly. It must stand on its own.
      const before = start > 0 ? s[start - 1] : ' ';
      const after = end < s.length ? s[end] : ' ';
      if (/[A-Za-z]/.test(before) || /[A-Za-z]/.test(after)) found.add('phone-number');
      const sn = sentenceOf(start);
      if (contactSentences.has(sn)) contactTwice.add(sn);
      contactSentences.add(sn);
      continue;
    }
    otherSentences.add(sentenceOf(start));
    const d = digitsOf(run);
    if (allowedDigits.has(d)) { found.add('contact-number-not-exact'); continue; }
    free += d.length;
    if (d.length >= 5) found.add('phone-number');
    else if (d.length >= 2 && d[0] === '0') found.add('phone-number');
    else if (d.length >= 3 && PHONE_VERB_RE.test(s.slice(Math.max(0, start - PHONE_VERB_LOOK_BACK), start))) found.add('phone-number');
  }
  for (const sn of contactSentences) {
    if (otherSentences.has(sn) || contactTwice.has(sn)) found.add('number-beside-contact');
  }
  if (free > LIMITS.freeDigits) found.add('too-many-digits');
  if (DIGIT_IN_WORD_RE.test(s)) found.add('digit-in-word');
  for (const tok of s.match(/[A-Za-z0-9]+/g) || []) {
    if (tok !== LOOKALIKE_OK && /^[0-9OoIl]+$/.test(tok) && /[0-9]/.test(tok) && /[OoIl]/.test(tok)) found.add('digit-lookalike');
  }
  const toks = s.match(/[A-Za-z]+|[0-9]+/g) || [];
  let look = 0;           // look-alike words standing together
  for (let i = 0; i < toks.length; i += 1) {
    const tok = toks[i];
    if (LOOK_WORD_RE.test(tok)) {
      look += 1;
      if (look >= 3 || !LOOK_PLAIN_RE.test(tok) || LOOK_SAME_RE.test(tok)) found.add('digit-lookalike');
    } else look = 0;
    if (LOOK_CAPS_RE.test(tok)) {
      const prev = i > 0 ? toks[i - 1] : '';
      const next = i + 1 < toks.length ? toks[i + 1] : '';
      if (/^[0-9]/.test(prev) || /^[0-9]/.test(next)) found.add('digit-lookalike');
    }
  }
  let streak = 0;
  let words = 0;
  let near = 0;           // number words and digit groups with only a word or two between them
  let nearWords = 0;
  let gap = 0;
  for (const tok of toks) {
    const isDigits = /^[0-9]/.test(tok);
    const isWord = !isDigits && NUMBER_WORD_SET.has(tok.toLowerCase());
    if (!isDigits && !isWord) {
      streak = 0; words = 0;
      gap += 1;
      if (gap > SPELT_GAP) { near = 0; nearWords = 0; }
      continue;
    }
    gap = 0;
    streak += 1;
    near += 1;
    if (isWord) { words += 1; nearWords += 1; }
    if (streak >= 3 && words >= 1) found.add('spelt-number');
    if (near >= SPELT_TOKENS && nearWords >= SPELT_WORDS) found.add('spelt-number');
  }
  return NUMBER_CODES.filter((c) => found.has(c));
}

/**
 * Every rule for one piece of text a member will read. Returns the codes of
 * the rules it breaks, the most telling first; an empty list means it is fine.
 */
function textCodes(s, max, allowed, allowedDigits) {
  if (typeof s !== 'string') return ['not-text'];
  if (s.length === 0) return ['empty'];
  const codes = [];
  if (s.length > max) codes.push('too-long');
  if (s.includes('@')) codes.push('email-address');
  if (WEB_PATTERNS.some((p) => p.re.test(s))) codes.push('web-address');
  for (const c of numberCodes(s, allowed, allowedDigits)) codes.push(c);
  if (!TEXT_RE.test(s)) codes.push('bad-character');
  if (s[0] === ' ' || s[s.length - 1] === ' ') codes.push('outer-space');
  if (s.includes('  ')) codes.push('double-space');
  return codes;
}

/**
 * Pieces of text that are shown one after the other, read as one: a number or
 * an address split across them counts. Returns the codes from JOINED_CODES.
 */
function joinedCodes(parts, allowed, allowedDigits) {
  const s = parts.join(' ');
  const codes = WEB_PATTERNS.some((p) => p.re.test(s)) ? ['web-address'] : [];
  for (const c of numberCodes(s, allowed, allowedDigits)) codes.push(c);
  return codes.filter((c) => JOINED_CODES.includes(c));
}

// ---------------------------------------------------------------------------
// 2. Contacts
// ---------------------------------------------------------------------------

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const NUMBER_VALUE_RE = /^[0-9]+(?: [0-9]+)*$/;

// Accepts the contacts.json object, its list, a Map or plain object of
// id -> value (or id -> { value, kind }), or a plain list of number strings.
function contactEntries(contacts) {
  if (contacts === undefined || contacts === null) {
    // The shipped table. Loaded only when no table is passed in.
    return contactEntries(require('./library.js').getContacts());   // eslint-disable-line global-require
  }
  const out = [];
  const push = (id, v) => {
    if (typeof v === 'string') out.push({ id: String(id), value: v, kind: NUMBER_VALUE_RE.test(v) ? 'phone' : '' });
    else if (isObj(v) && typeof v.value === 'string') out.push({ id: String(v.id !== undefined ? v.id : id), value: v.value, kind: typeof v.kind === 'string' ? v.kind : (NUMBER_VALUE_RE.test(v.value) ? 'phone' : '') });
  };
  if (contacts instanceof Map) { for (const [k, v] of contacts) push(k, v); return out; }
  const list = Array.isArray(contacts) ? contacts : (isObj(contacts) && Array.isArray(contacts.contacts) ? contacts.contacts : null);
  if (list) { list.forEach((v, i) => push(typeof v === 'string' ? 'n' + i : (isObj(v) ? v.id : i), v)); return out; }
  if (isObj(contacts)) { for (const k of Object.keys(contacts)) push(k, contacts[k]); return out; }
  throw new TypeError('Backed pack: the contacts are not a list or a table.');
}

/**
 * The phone numbers a pack may contain: the value of every phone and short-code
 * contact, exactly as written in the contacts table.
 * @returns {string[]}
 * @throws {Error} when a number in the table is not digits and single spaces
 */
function allowedNumbers(contacts) {
  const out = [];
  for (const c of contactEntries(contacts)) {
    if (c.kind !== 'phone' && c.kind !== 'shortcode') continue;
    if (!NUMBER_VALUE_RE.test(c.value) || digitsOf(c.value).length < 3) {
      throw new Error('Backed pack: the contact "' + c.id + '" is not a number the pack rules can use. Write it as digits and single spaces.');
    }
    if (!out.includes(c.value)) out.push(c.value);
  }
  return out;
}

function allowedSets(contacts) {
  const list = allowedNumbers(contacts);
  return { list, allowed: new Set(list), allowedDigits: new Set(list.map(digitsOf)) };
}

// ---------------------------------------------------------------------------
// 3. Months, weeks and the tray's display rules
// ---------------------------------------------------------------------------

/** Months since year 0 for 'YYYY-MM', or NaN. */
function monthIndex(month) {
  if (typeof month !== 'string' || !MONTH_RE.test(month)) return NaN;
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

/** 'YYYY-MM' moved on by n months (n may be negative). */
function addMonths(month, n) {
  const i = monthIndex(month) + n;
  if (!Number.isFinite(i)) throw new RangeError('addMonths: the month must look like 2026-12');
  return String(Math.floor(i / 12)).padStart(4, '0') + '-' + String((i % 12) + 1).padStart(2, '0');
}

/**
 * What the tray may show from a valid pack in a given month.
 *   tipsLive   the pack is no more than twelve months old, and the month is
 *              no earlier than the month before the pack was made (so a pack
 *              dated far ahead is not "live" for years)
 *   alertLive  there is an alert, the month is no later than its expiry, and no
 *              earlier than the month before the pack was made (a PC whose
 *              clock is far behind shows no alert)
 * @param {object} pack        the `pack` from validatePack()
 * @param {string} nowMonth    'YYYY-MM' by the PC's own clock
 */
function packStatus(pack, nowMonth) {
  const now = monthIndex(nowMonth);
  const made = monthIndex(pack && pack.made);
  if (!Number.isFinite(now) || !Number.isFinite(made)) return { tipsLive: false, alertLive: false };
  const tipsLive = now >= made - 1 && now <= made + LIMITS.packMonths;
  const a = pack.alert;
  const alertLive = !!a && tipsLive && now >= made - 1 && now <= monthIndex(a.expires);
  return { tipsLive, alertLive };
}

function ymd(date) {
  if (date instanceof Date) return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };   // the PC's local date
  const m = typeof date === 'string' ? /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(date) : null;
  if (!m) throw new TypeError('The date must be a Date or look like 2026-12-20');
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** Whole weeks from Monday 1 January 2024 to the given local date. Changes every Monday. */
function weekIndex(date) {
  const t = ymd(date);
  const days = Math.round((Date.UTC(t.y, t.m - 1, t.d) - Date.UTC(WEEK_ZERO.y, WEEK_ZERO.m - 1, WEEK_ZERO.d)) / 86400000);
  return Math.floor(days / 7);
}

/**
 * Which tips to show this week: two at a time, moving on by two each Monday.
 * Every PC with the right date picks the same two, with nothing shared between them.
 * @param {number} count       how many tips the pack has
 * @param {Date|string} date   the PC's local date
 * @returns {number[]}         positions in the tips list, counting from 0
 */
function tipsForWeek(count, date) {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('tipsForWeek: count must be a whole number');
  if (count <= 2) return Array.from({ length: count }, (_, i) => i);
  const w = weekIndex(date);
  const mod = (n) => ((n % count) + count) % count;
  return [mod(2 * w), mod(2 * w + 1)];
}

const sha256hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The tray's "already announced" key for an alert: the same words give the same key. */
function alertKey(alert) {
  return 'a:' + sha256hex(Buffer.from(alert.title + '|' + alert.body, 'latin1')).slice(0, 12);
}

// ---------------------------------------------------------------------------
// 4. Messages
// ---------------------------------------------------------------------------

const MESSAGES = Object.freeze({
  'not-a-pack': 'This is not a Backed pack.',
  'file-size': 'The file is empty or too big to be a Backed pack.',
  'not-ascii': 'The file has a character that is not plain ASCII. Type quotes, dashes and pound signs as plain characters or words.',
  'control-character': 'The file has a tab or another control character.',
  'no-check-line': 'The file does not end with its check line. It may be cut short.',
  'hash-mismatch': 'The file does not match its check line. It was damaged or changed after it was made. Export it again.',
  'line-endings': 'The line endings are wrong. Every line must end with CR LF.',
  'blank-line': 'The file has an empty line.',
  'line-too-long': 'A line is too long.',
  format: 'This is not a Backed pack, or its first lines are wrong.',
  version: 'This pack was made for a newer version of the tray.',
  'unexpected-line': 'A line is missing, out of order or not part of the format.',
  month: 'A month is not written like 2026-12.',
  'alert-expiry': 'The alert must end in the month the pack was made or within three months after it.',
  'type-id': 'The scam type id is not valid. In a pack it is lower-case words joined by hyphens, with no digits and no number spelt out.',
  'how-count': 'An alert that links to a scam type needs three to five "how it works" lines.',
  'tip-count': 'A pack can hold twelve tips at most.',
  'not-text': 'This must be text.',
  empty: 'This is empty.',
  'too-long': 'This is too long.',
  'email-address': 'This has an email address. A pack cannot carry one.',
  'web-address': 'This has a web address. A pack cannot carry one. Name the organisation in words.',
  'phone-number': 'This has a phone number that is not one of the contact numbers. Only the numbers in the contacts table can go in a pack.',
  'contact-number-not-exact': 'This has a contact number written a different way. Write it exactly as it is in the contacts table.',
  'number-beside-contact': 'A contact number must be the only number in its sentence. Put anything else with a number in it in a sentence of its own.',
  'number-in-title': 'The heading cannot carry a number. It shows in the pop-up, so put contact numbers in the message.',
  'too-many-digits': 'This has too many numbers in it. Use words for anything that is not a contact number.',
  'digit-in-word': 'This has a digit inside a word, or letters inside a number.',
  'digit-lookalike': 'This has a letter used in place of a digit.',
  'spelt-number': 'This has a number spelt out digit by digit.',
  'bad-character': 'This has a character a pack cannot carry. Use letters, numbers, spaces and . , : ; ! ? \' " ( ) - only.',
  'outer-space': 'This starts or ends with a space.',
  'double-space': 'This has two spaces together.',
  // Export-side only.
  'month-needed': 'Give the month the pack is made in, like 2026-12.',
  'too-many-tips': 'Choose twelve tips at most.',
  'tip-ids': 'The tips must be a list of advice ids.',
  'duplicate-tip': 'The same tip was chosen twice.',
  'unknown-tip': 'This tip is not in the library.',
  'unknown-type': 'This scam type is not in the library.',
  'unknown-placeholder': 'This has a {placeholder} that is not in the contacts table.',
  'alert-shape': 'The alert needs a heading and a message.',
  'how-lines-needed': 'This scam type has more than five "how it works" lines. Choose three to five of them.',
  'how-lines': 'The chosen "how it works" lines must be three to five different lines of that scam type, in order.',
  'nothing-to-export': 'Choose at least one tip, or write an alert.',
  // Warnings (lintAlert).
  'looks-like-a-name': 'This may be a person or a place. Leave out anything that could point to a customer.',
  'looks-like-a-ticket-number': 'This looks like a ticket or case number. Leave it out.',
  'looks-like-a-postcode': 'This looks like a postcode. Leave it out.',
  'mentions-a-customer': 'This talks about a customer or a real case. Describe the scam, not who it happened to.',
  'small-number-of-cases': 'A small count of people can point to a customer in a small place. Say "some people" or leave the number out.',
  'time-words': 'Words such as "last week" can point to a customer. Leave the timing out.',
});

const problem = (code, where, extra) => Object.assign({ code, where: where || '', message: MESSAGES[code] || code }, extra || {});

// ---------------------------------------------------------------------------
// 5. Soft warnings for the alert the owner typed
// ---------------------------------------------------------------------------

const BUILT_IN_KNOWN = ['I', 'John', 'Technical', 'Merritt', 'Backed', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Christmas', 'Easter'];

/**
 * Every word the shipped library writes with a capital (Microsoft, Amazon,
 * Royal, Mail ...). A capitalised word in an alert that is not one of these may
 * be a person or a place.
 * @param {object} library   library.js, or anything with listTypes(), listAdvice() and getContacts()
 * @returns {Set<string>}
 */
function knownWordsFrom(library) {
  const known = new Set(BUILT_IN_KNOWN);
  const walk = (v) => {
    if (typeof v === 'string') { for (const w of v.match(/[A-Z][A-Za-z]*/g) || []) known.add(w); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) Object.keys(v).forEach((k) => walk(v[k]));
  };
  if (library) {
    for (const name of ['listTypes', 'listAdvice', 'getContacts', 'getGroups', 'getTricks']) {
      if (typeof library[name] === 'function') walk(library[name]());
    }
  }
  return known;
}

const LINT_RULES = Object.freeze([
  ['looks-like-a-name', /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Rev|Sir|Dame|Lady|Lord)\b\.? +[A-Z][a-z]+/],
  ['looks-like-a-ticket-number', /\b(?:ticket|case|job|ref|reference|invoice|order|account)\b[^A-Za-z0-9]{0,3}(?:no|number)?[^A-Za-z0-9]{0,3}[0-9]{2,}/i],
  ['looks-like-a-postcode', /\b[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}\b/],
  ['mentions-a-customer', /\b(?:customers?|clients?)\b|\b(?:one|another) of (?:our|my|the) (?:members|regulars)\b|\b(?:a|an|one|another) (?:member|lady|gentleman|man|woman|couple|pensioner|neighbour)\b/i],
  ['small-number-of-cases', /\b(?:one|two|three|four|a couple of|a few|several|[1-4]) (?:of (?:our|my) )?(?:customers?|clients?|members?|people|persons?|cases?|households?|families)\b/i],
  ['time-words', /\b(?:yesterday|tonight|this (?:morning|afternoon|evening|week|month|autumn|winter|spring|summer|year)|last (?:night|week|month|year|autumn|winter|spring|summer)|the other day|recently|on (?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day)\b/i],
]);

/**
 * Soft warnings for an alert's heading and message: wording that may point to a
 * real customer. These never block an export; the UI shows them and the owner
 * decides. Each warning has `text`, the words that set it off, for the screen
 * only. Do not log it.
 *
 * @param {{ title?: string, body?: string }} alert
 * @param {{ knownWords?: Set<string>, contacts?: any }} [opts]
 *        knownWords: from knownWordsFrom(library). Without it the "capitalised
 *        word" check is skipped and only titles such as "Mrs Name" are caught.
 * @returns {{ code: string, where: string, message: string, text: string }[]}
 */
function lintAlert(alert, opts) {
  const o = opts || {};
  const out = [];
  if (!isObj(alert)) return out;
  let allowed = null;
  const seen = new Set();
  const warn = (code, where, text) => {
    const key = code + '|' + where + '|' + text;
    if (!seen.has(key)) { seen.add(key); out.push(problem(code, where, { text })); }
  };
  for (const [field, where] of [['title', 'alert.title'], ['body', 'alert.body']]) {
    const s = alert[field];
    if (typeof s !== 'string' || !s) continue;
    for (const [code, re] of LINT_RULES) {
      const m = re.exec(s);
      if (m) warn(code, where, m[0]);
    }
    // A long number that is not a contact number and not a year.
    if (!allowed) allowed = allowedSets(o.contacts).allowed;
    for (const m of s.matchAll(new RegExp(RUN_SRC, 'g'))) {
      const d = digitsOf(m[0]);
      const yearOrSum = /^(?:19|20)[0-9]{2}$/.test(m[0]) || /^[0-9]{1,3}(?:,[0-9]{3})+$/.test(m[0]);
      if (!allowed.has(m[0]) && d.length >= 4 && !yearOrSum) warn('looks-like-a-ticket-number', where, m[0]);
    }
    if (o.knownWords instanceof Set) {
      for (const m of s.matchAll(/[A-Za-z][A-Za-z']*/g)) {
        const word = m[0].replace(/'s?$/, '');
        if (!/^[A-Z][a-z]+$/.test(word) || o.knownWords.has(word)) continue;
        const before = s.slice(0, m.index);
        const sentenceStart = /^["'(]*$/.test(before) || /[.!?:]["')]* +["'(]*$/.test(before);
        if (!sentenceStart) warn('looks-like-a-name', where, word);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 6. Writing a pack
// ---------------------------------------------------------------------------

/** For tests and test vectors: the given body lines with CR LF endings and the check lines added. */
function sealPackLines(lines) {
  const body = lines.join(EOL) + EOL;
  return body + '[check]' + EOL + 'sha256=' + sha256hex(Buffer.from(body, 'latin1')) + EOL;
}

function packLines(p) {
  const lines = ['[pack]', 'format=' + FORMAT, 'version=' + VERSION, 'made=' + p.made];
  if (p.alert) {
    const a = p.alert;
    lines.push('[alert]', 'title=' + a.title, 'body=' + a.body, 'expires=' + a.expires);
    if (a.type) {
      lines.push('type=' + a.type, 'type_title=' + a.typeTitle);
      a.how.forEach((h, i) => lines.push('how' + (i + 1) + '=' + h));
    }
  }
  lines.push('[tips]');
  p.tips.forEach((t, i) => lines.push('tip' + (i + 1) + '=' + t));
  return lines;
}

// ---------------------------------------------------------------------------
// 7. The gate
// ---------------------------------------------------------------------------

function toBytes(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === 'string') {
    // A character above 0xFF cannot be one byte. Turn it into a byte that fails the ASCII check.
    let s = input;
    if (/[^\u0000-\u00ff]/.test(s)) s = s.replace(/[^\u0000-\u00ff]/g, '\u00ff');
    return Buffer.from(s, 'latin1');
  }
  return null;
}

/**
 * The strict gate for a Backed pack. Used on every export, and the rule set the
 * tray must copy. It reads the file as bytes and checks, in this order:
 *   1. size: more than 82 bytes, 4,096 at most
 *   2. every byte is CR, LF or printable ASCII (0x20 to 0x7E)
 *   3. the last 82 bytes are the check lines
 *   4. the SHA-256 of everything before them matches
 *   5. lines end CR LF, none empty, none longer than 320 characters
 *   6. the lines are exactly the format, in order, compared with capitals
 *   7. months, counts, the scam type id, and the text rules for every piece of text
 * Steps 1 to 6 stop at the first fault. Step 7 reports every fault it finds.
 * It does not look at today's date: see packStatus() for what is still live.
 *
 * @param {string|Buffer|Uint8Array} input   the file
 * @param {object|Array|Map} [contacts]      the contacts whose phone numbers are allowed; the shipped table when left out
 * @param {{ knownWords?: Set<string> }} [opts]   for the soft warnings on the alert
 * @returns {{ ok: boolean, errors: object[], warnings: object[], pack: object|null }}
 *          errors and warnings are { code, where, message }. `pack` is set only when ok:
 *          { format, version, made, alert: null | { title, body, expires, type, typeTitle, how[] }, tips[], sha256 }
 */
function validatePack(input, contacts, opts) {
  const fail = (code, where) => ({ ok: false, errors: [problem(code, where)], warnings: [], pack: null });
  const bytes = toBytes(input);
  if (!bytes) return fail('not-a-pack', '');
  const sets = allowedSets(contacts);

  if (bytes.length <= TRAILER_BYTES || bytes.length > LIMITS.fileBytes) return fail('file-size', '');
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0x0D || b === 0x0A) continue;
    if (b >= 0x80) return fail('not-ascii', 'byte ' + (i + 1));
    if (b < 0x20 || b === 0x7F) return fail('control-character', 'byte ' + (i + 1));
  }
  const bodyLen = bytes.length - TRAILER_BYTES;
  const tm = TRAILER_RE.exec(bytes.toString('latin1', bodyLen));
  if (!tm) return fail('no-check-line', '');
  if (sha256hex(bytes.subarray(0, bodyLen)) !== tm[1]) return fail('hash-mismatch', '');

  const body = bytes.toString('latin1', 0, bodyLen);
  if (!body.endsWith(EOL)) return fail('line-endings', '');
  const lines = body.slice(0, -2).split(EOL);
  for (let i = 0; i < lines.length; i += 1) {
    const at = 'line ' + (i + 1);
    if (/[\r\n]/.test(lines[i])) return fail('line-endings', at);
    if (lines[i].length === 0) return fail('blank-line', at);
    if (lines[i].length > LIMITS.lineChars) return fail('line-too-long', at);
  }

  // The grammar: each line must be the one expected next.
  let i = 0;
  const line = () => (i < lines.length ? lines[i] : null);
  const here = () => 'line ' + (i + 1);
  const value = (key) => {
    const l = line();
    if (l === null || !l.startsWith(key + '=')) return null;
    i += 1;
    return l.slice(key.length + 1);
  };
  if (line() !== '[pack]') return fail('format', here());
  i += 1;
  if (line() !== 'format=' + FORMAT) return fail('format', here());
  i += 1;
  if (line() !== 'version=' + VERSION) return fail(/^version=[0-9]+$/.test(line() || '') ? 'version' : 'format', here());
  i += 1;
  const made = value('made');
  if (made === null) return fail('unexpected-line', here());
  let alert = null;
  if (line() === '[alert]') {
    i += 1;
    alert = { title: null, body: null, expires: null, type: '', typeTitle: '', how: [], hasType: false };
    for (const key of ['title', 'body', 'expires']) {
      alert[key] = value(key);
      if (alert[key] === null) return fail('unexpected-line', here());
    }
    const type = value('type');
    if (type !== null) {
      alert.hasType = true;
      alert.type = type;
      alert.typeTitle = value('type_title');
      if (alert.typeTitle === null) return fail('unexpected-line', here());
      for (;;) {
        const h = value('how' + (alert.how.length + 1));
        if (h === null) break;
        alert.how.push(h);
      }
    }
  }
  if (line() !== '[tips]') return fail('unexpected-line', here());
  i += 1;
  const tips = [];
  for (;;) {
    const t = value('tip' + (tips.length + 1));
    if (t === null) break;
    tips.push(t);
  }
  if (i !== lines.length) return fail('unexpected-line', here());

  // The fields.
  const errors = [];
  const text = (s, max, where) => {
    const codes = textCodes(s, max, sets.allowed, sets.allowedDigits);
    for (const c of codes) errors.push(problem(c, where));
    return codes;
  };
  if (!MONTH_RE.test(made)) errors.push(problem('month', 'pack.made'));
  if (alert) {
    const titleCodes = text(alert.title, LIMITS.alertTitle, 'alert.title');
    // The heading is what the pop-up shows. It never carries a number, not even a contact number.
    if (/[0-9]/.test(alert.title)) errors.push(problem('number-in-title', 'alert.title'));
    const bodyCodes = text(alert.body, LIMITS.alertBody, 'alert.body');
    // The heading and the message are read together, so a number or an address split across them counts.
    const together = alert.title + ' ' + alert.body;
    const joined = (WEB_PATTERNS.some((p) => p.re.test(together)) ? ['web-address'] : []).concat(numberCodes(together, sets.allowed, sets.allowedDigits));
    for (const c of joined) {
      // A contact number in the message is not "beside" a number in the heading: the heading can hold none.
      if (c !== 'number-beside-contact' && !titleCodes.includes(c) && !bodyCodes.includes(c)) errors.push(problem(c, 'alert'));
    }
    if (!MONTH_RE.test(alert.expires)) errors.push(problem('month', 'alert.expires'));
    else if (MONTH_RE.test(made)) {
      const gap = monthIndex(alert.expires) - monthIndex(made);
      if (gap < 0 || gap > LIMITS.alertMonths) errors.push(problem('alert-expiry', 'alert.expires'));
    }
    if (alert.hasType) {
      // The id reaches the ticket, so it cannot spell a number either: no three number words in it.
      const idNumberWords = alert.type.split('-').filter((w) => NUMBER_WORD_SET.has(w)).length;
      if (!TYPE_ID_RE.test(alert.type) || alert.type.length > LIMITS.typeId || idNumberWords >= 3) errors.push(problem('type-id', 'alert.type'));
      text(alert.typeTitle, LIMITS.typeTitle, 'alert.type_title');
      if (alert.how.length < LIMITS.howLines[0] || alert.how.length > LIMITS.howLines[1]) errors.push(problem('how-count', 'alert.how'));
      const howCodes = [];
      alert.how.forEach((h, n) => { for (const c of text(h, LIMITS.howLine, 'alert.how' + (n + 1))) howCodes.push(c); });
      // The lines are shown one under the other, so they are also read as one.
      for (const c of joinedCodes(alert.how, sets.allowed, sets.allowedDigits)) {
        if (!howCodes.includes(c)) errors.push(problem(c, 'alert.how'));
      }
    }
  }
  if (tips.length > LIMITS.tips) errors.push(problem('tip-count', 'tips'));
  const tipCodes = [];
  tips.forEach((t, n) => { for (const c of text(t, LIMITS.tip, 'tips.tip' + (n + 1))) tipCodes.push(c); });
  for (const c of joinedCodes(tips, sets.allowed, sets.allowedDigits)) {
    if (!tipCodes.includes(c)) errors.push(problem(c, 'tips'));
  }
  if (errors.length) return { ok: false, errors, warnings: [], pack: null };

  const pack = Object.freeze({
    format: FORMAT,
    version: VERSION,
    made,
    alert: alert ? Object.freeze({ title: alert.title, body: alert.body, expires: alert.expires, type: alert.type, typeTitle: alert.typeTitle, how: Object.freeze(alert.how) }) : null,
    tips: Object.freeze(tips),
    sha256: tm[1],
  });
  const warnings = alert ? lintAlert(alert, { knownWords: opts && opts.knownWords, contacts: sets.list }) : [];
  return { ok: true, errors: [], warnings, pack };
}

// ---------------------------------------------------------------------------
// 8. Building a pack from the library
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /\{([^{}]*)\}/g;

// What the owner types, made ready for the checks: one line, single spaces,
// curly quotes and long dashes as plain ones, and a pound sign as the word.
// Anything else that is not ASCII is left alone, so the check refuses it.
function tidyOwnerText(s) {
  return String(s)
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A3 ?([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{2})?)/g, '$1 pounds')
    .replace(/[\s\u00A0]+/g, ' ')
    .trim();
}

/**
 * The same work as buildPack(), without throwing: for a screen that shows the
 * problems and the warnings as the owner types.
 * @returns {{ ok: boolean, text: string, errors: object[], warnings: object[], pack: object|null }}
 *          `where` in an error names the input: 'alert.title', 'alert.body', 'alert.typeId',
 *          'alert.howLines', 'alert.expires', 'month', 'tipIds', or 'tip <advice id>'.
 */
function checkPack(input) {
  const inp = isObj(input) ? input : {};
  const library = inp.library;
  if (!library || typeof library.getAdvice !== 'function' || typeof library.getType !== 'function' || typeof library.getContacts !== 'function') {
    throw new TypeError('Backed pack: pass the scam library as `library`.');
  }
  const contacts = inp.contacts !== undefined && inp.contacts !== null ? inp.contacts : library.getContacts();
  const values = new Map(contactEntries(contacts).map((c) => [c.id, c.value]));
  const errors = [];
  const bad = (code, where) => { errors.push(problem(code, where)); };
  // Fill the {placeholders}. An unknown one is reported and left in, so nothing is guessed.
  const fill = (s, where) => String(s).replace(PLACEHOLDER_RE, (whole, id) => {
    if (values.has(id)) return values.get(id);
    bad('unknown-placeholder', where);
    return whole;
  });
  const done = (text, warnings, pack) => ({ ok: errors.length === 0, text: errors.length ? '' : text, errors, warnings: warnings || [], pack: errors.length ? null : pack });

  const month = inp.month;
  if (typeof month !== 'string' || !MONTH_RE.test(month)) bad('month-needed', 'month');

  // Tips.
  const tipIds = inp.tipIds === undefined || inp.tipIds === null ? [] : inp.tipIds;
  const tips = [];
  const tipWhere = [];
  if (!Array.isArray(tipIds) || tipIds.some((id) => typeof id !== 'string')) bad('tip-ids', 'tipIds');
  else {
    if (tipIds.length > LIMITS.tips) bad('too-many-tips', 'tipIds');
    const seen = new Set();
    for (const id of tipIds) {
      const where = 'tip ' + (ADVICE_ID_RE.test(id) && id.length <= 16 ? id : '(not an id)');
      if (seen.has(id)) { bad('duplicate-tip', where); continue; }
      seen.add(id);
      const item = library.getAdvice(id);
      if (!item || typeof item.tip !== 'string') { bad('unknown-tip', where); continue; }
      tips.push(fill(item.tip, where));
      tipWhere.push(where);
    }
  }

  // The alert.
  let alert = null;
  const rawAlert = inp.alert;
  if (rawAlert !== undefined && rawAlert !== null) {
    if (!isObj(rawAlert) || typeof rawAlert.title !== 'string' || typeof rawAlert.body !== 'string') bad('alert-shape', 'alert');
    else {
      alert = {
        title: fill(tidyOwnerText(rawAlert.title), 'alert.title'),
        body: fill(tidyOwnerText(rawAlert.body), 'alert.body'),
        expires: '',
        type: '',
        typeTitle: '',
        how: [],
      };
      if (rawAlert.expires !== undefined && rawAlert.expires !== null) {
        // Only a month, as text. Anything else is refused here and never written into the pack.
        if (typeof rawAlert.expires === 'string' && MONTH_RE.test(rawAlert.expires)) alert.expires = rawAlert.expires;
        else bad('month', 'alert.expires');
      } else if (typeof month === 'string' && MONTH_RE.test(month)) alert.expires = addMonths(month, 1);
      const typeId = rawAlert.typeId;
      if (typeId !== undefined && typeId !== null && typeId !== '') {
        const type = typeof typeId === 'string' ? library.getType(typeId) : null;
        if (!type) bad('unknown-type', 'alert.typeId');
        else {
          alert.type = type.id;
          alert.typeTitle = fill(type.title, 'alert.typeId');
          const all = type.how_it_works.map((l) => fill(l, 'alert.typeId'));
          const pick = rawAlert.howLines;
          if (pick === undefined || pick === null) {
            if (all.length > LIMITS.howLines[1]) bad('how-lines-needed', 'alert.howLines');
            alert.how = all.slice(0, LIMITS.howLines[1]);
          } else {
            const fine = Array.isArray(pick) && pick.length >= LIMITS.howLines[0] && pick.length <= LIMITS.howLines[1]
              && pick.every((n, k) => Number.isInteger(n) && n >= 0 && n < all.length && (k === 0 || n > pick[k - 1]));
            if (!fine) bad('how-lines', 'alert.howLines');
            else alert.how = pick.map((n) => all[n]);
          }
        }
      }
    }
  }
  if (!alert && !tips.length && !errors.length && !inp.allowEmpty) bad('nothing-to-export', '');
  if (errors.length) return done('', [], null);

  // Write it, then put it through the same gate the tray uses.
  const text = sealPackLines(packLines({ made: month, alert, tips }));
  const knownWords = knownWordsFrom(library);
  let result;
  if (/[^\u0000-\u00ff]/.test(text)) result = { ok: false, errors: [problem('not-ascii', '')], warnings: [], pack: null };
  else result = validatePack(Buffer.from(text, 'latin1'), contacts, { knownWords });
  for (const e of result.errors) {
    let where = e.where;
    const m = /^tips\.tip([0-9]+)$/.exec(where);
    if (m) where = tipWhere[Number(m[1]) - 1] || where;
    else if (where === 'tips') where = 'tipIds';
    else if (/^alert\.(?:type|type_title|how)/.test(where)) where = where === 'alert.how' ? 'alert.howLines' : 'alert.typeId';
    else if (e.code === 'not-ascii' && alert) where = 'alert';
    bad(e.code, where);
  }
  return done(text, result.warnings, result.pack);
}

/**
 * Make a Backed pack.
 *
 * @param {object} input
 * @param {object} input.library     the scam library (require('./library.js')): getAdvice, getType, getContacts
 * @param {string} input.month       the month the pack is made in, 'YYYY-MM' (pass it in; this file never reads the clock)
 * @param {string[]} [input.tipIds]  advice ids, twelve at most, in the order the tray should rotate them
 * @param {object|null} [input.alert] { title, body, typeId?, howLines?, expires? }
 *        title    60 characters or fewer. {placeholders} from the contacts table are filled in.
 *        body     300 characters or fewer
 *        typeId   a scam type id: adds its title and "how it works" lines
 *        howLines positions (from 0) of three to five of that type's lines, in order.
 *                 Needed when the type has more than five lines.
 *        expires  the last month the alert shows, 'YYYY-MM'. The month after `month` when left out.
 * @param {object|Array|Map} [input.contacts]  the contacts table; the library's own when left out
 * @param {boolean} [input.allowEmpty]         let a pack with no alert and no tips through
 * @returns {string} the whole file: ASCII, CR LF line endings. Save it with 'latin1' or 'ascii' encoding as FILE_NAME.
 * @throws {Error} "Backed pack was not made. <where>: <reason>; ..." with err.problems = [{ code, where, message }]
 */
function buildPack(input) {
  const r = checkPack(input);
  if (!r.ok) {
    const err = new Error('Backed pack was not made. ' + r.errors.map((e) => (e.where ? e.where + ': ' : '') + e.message).join(' '));
    err.problems = r.errors;
    throw err;
  }
  return r.text;
}

/**
 * Every tip in the library with whether it can go in a pack, for a picker.
 * @returns {{ id: string, title: string, text: string, ok: boolean, codes: string[] }[]}
 */
function listPackTips(library, contacts) {
  const table = contacts !== undefined && contacts !== null ? contacts : library.getContacts();
  const sets = allowedSets(table);
  const values = new Map(contactEntries(table).map((c) => [c.id, c.value]));
  const fill = (s) => String(s).replace(PLACEHOLDER_RE, (whole, id) => (values.has(id) ? values.get(id) : whole));
  return library.listAdvice().map((item) => {
    const text = fill(item.tip);
    const codes = textCodes(text, LIMITS.tip, sets.allowed, sets.allowedDigits);
    return { id: item.id, title: fill(item.title), text, ok: codes.length === 0, codes };
  });
}

module.exports = {
  buildPack,
  checkPack,
  validatePack,
  lintAlert,
  knownWordsFrom,
  listPackTips,
  allowedNumbers,
  packStatus,
  tipsForWeek,
  weekIndex,
  alertKey,
  addMonths,
  monthIndex,
  tidyOwnerText,
  textCodes,
  joinedCodes,
  sealPackLines,
  FORMAT,
  VERSION,
  FILE_NAME,
  LIMITS,
  MESSAGES,
  WEEK_ZERO,
  // The rule tables, so the hand-over and the tests quote the same patterns the code runs.
  RULES: Object.freeze({
    text: TEXT_RE.source,
    typeId: TYPE_ID_RE.source,
    month: MONTH_RE.source,
    web: WEB_PATTERNS.map((p) => ({ pattern: p.src, ignoreCase: p.ci })),
    run: RUN_SRC,
    phoneVerb: PHONE_VERB_SRC,
    phoneVerbLookBack: PHONE_VERB_LOOK_BACK,
    chainGap: CHAIN_GAP,
    digitInWord: DIGIT_IN_WORD_SRC,
    lookalikeOk: LOOKALIKE_OK,
    numberWords: NUMBER_WORDS,
    speltGap: SPELT_GAP,
    speltTokens: SPELT_TOKENS,
    speltWords: SPELT_WORDS,
    lookWord: LOOK_WORD_SRC,
    lookPlain: LOOK_PLAIN_SRC,
    lookSame: LOOK_SAME_SRC,
    lookCaps: LOOK_CAPS_SRC,
    joinedCodes: JOINED_CODES,
  }),
};
