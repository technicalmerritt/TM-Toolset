'use strict';

// Scam library: the shipped scam types, advice and contacts, with the rules
// that keep them safe to print.
//
// Three data files sit beside this one and ship inside the app release:
//   scam-types.json  picker groups, scam types, tricks, case-tag lists
//   advice.json      advice items, top ten habits, read-aloud text, safe phrase cards
//   contacts.json    every phone number and web address the library may print
//
// Rules this file enforces (they come from the owner and the review):
//   1. Phone numbers and web addresses live ONLY in contacts.json. Text in the
//      other two files names a contact by placeholder, such as
//      {report_fraud_phone}. A raw number or address anywhere else fails the
//      load, so a planted helpline can never reach a customer report.
//   2. Fail closed: if any file is missing, damaged or breaks a rule, load()
//      throws an error naming the file and the field. Nothing is half-loaded.
//   3. All text is plain printable ASCII (the Backed tray and Windows
//      PowerShell 5.1 need that). Tray tips are 160 characters or fewer and
//      report texts are 80 words or fewer, counted after placeholders are filled.
//   4. The app never stores or prints a family safe phrase: the cards carry the
//      steps and a blank line to write on, nothing else.
//
// No UI, no IPC and no network here. The only I/O is reading the three files,
// and that is injected (createLibrary({ readFile })) so tests need no disk.
// Problem messages name the place and the kind of fault and never repeat a
// value, so they are safe to log.

const fs = require('node:fs');
const path = require('node:path');

const FILES = Object.freeze({ types: 'scam-types.json', advice: 'advice.json', contacts: 'contacts.json' });
const SCHEMAS = Object.freeze({ types: 'tm-scam-types/1', advice: 'tm-scam-advice/1', contacts: 'tm-scam-contacts/1' });

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;            // kebab-case: groups, types, tricks, advice, tags
const CONTACT_ID_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/; // snake_case, because it is also the {placeholder}
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ID = 48;
const MISLED = Object.freeze(['identity', 'maybe']);

const CONTACT_KINDS = Object.freeze(['phone', 'shortcode', 'web', 'email', 'name']);
const EVIDENCE_LEVELS = Object.freeze(['strong', 'official', 'plausible']);
const AUDIENCES = Object.freeze(['home', 'business']);
const PC_TRACE_LEVELS = Object.freeze(['remote-tool-likely', 'malware-possible', 'browser-only', 'online-account', 'nothing-on-pc']);
// Short codes for the checker's sections. A hint for the tab; the checker decides what it runs.
const CHECK_SECTIONS = Object.freeze(['RAT', 'SW', 'ACC', 'REM', 'SEC', 'NET', 'BRW', 'DAT', 'LCK', 'LOG']);

const LIMITS = Object.freeze({
  tipChars: 160,
  reportWords: 80,
  reportChars: 700,     // report text as read; the word limit alone let one long "word" through
  title: 90,
  story: 160,
  summary: 320,
  step: 200,            // one how_it_works line
  sign: 140,
  now: 180,             // one if_happening_now line
  after: 300,           // one afterwards line
  next: 180,            // one next_time line
  note: 400,            // technician_note
  tracesText: 260,
  label: 120,
  habit: 200,
  readAloud: 1000,
  cardLine: 160,
  sourcesBytes: 300,
  synonyms: 30,
  howItWorks: [3, 5],   // five, because a Backed pack carries at most five "how" lines
  signs: [3, 5],
  ifHappeningNow: [1, 4],
  afterwards: [1, 7],
  nextTime: [2, 4],
});

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function isDay(s) {
  if (!isStr(s) || !DAY_RE.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

const digitsOf = (s) => String(s).replace(/\D/g, '');

// ---------------------------------------------------------------------------
// 1. Placeholders
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /\{([^{}]*)\}/g;

/** The placeholder ids used in a text, in order, repeats included. */
function placeholdersIn(text) {
  const out = [];
  if (!isStr(text)) return out;
  for (const m of text.matchAll(PLACEHOLDER_RE)) out.push(m[1]);
  return out;
}

// Accepts: the contacts.json object, its `contacts` list, a Map of id -> value,
// or a plain object of id -> value (or id -> { value }).
function contactMap(contacts) {
  const map = new Map();
  if (contacts instanceof Map) {
    for (const [k, v] of contacts) map.set(String(k), isObj(v) ? v : { value: String(v), kind: '' });
    return map;
  }
  const list = Array.isArray(contacts) ? contacts : (isObj(contacts) && Array.isArray(contacts.contacts) ? contacts.contacts : null);
  if (list) {
    for (const c of list) if (isObj(c) && isStr(c.id) && isStr(c.value)) map.set(c.id, c);
    return map;
  }
  if (isObj(contacts)) {
    for (const k of Object.keys(contacts)) {
      const v = contacts[k];
      if (isStr(v)) map.set(k, { value: v, kind: '' });
      else if (isObj(v) && isStr(v.value)) map.set(k, v);
    }
  }
  return map;
}

function fillWith(text, map) {
  if (!isStr(text)) throw new TypeError('fill: the text must be a string');
  const out = text.replace(PLACEHOLDER_RE, (whole, id) => {
    const c = map.has(id) ? map.get(id) : null;
    // A contact with no text value is treated as unknown: never print "undefined".
    if (!c || !isStr(c.value)) throw new Error('fill: unknown placeholder {' + id + '}');
    return c.value;
  });
  if (/[{}]/.test(out)) throw new Error('fill: a stray { or } is left in the text');
  return out;
}

/**
 * Put the real phone numbers and web addresses into a text.
 * @param {string} text                    library text with {placeholders}
 * @param {object|Array|Map} [contacts]    contacts to use; the shipped contacts.json when left out
 * @returns {string}
 * @throws {Error} on a placeholder that is not in the contacts, or a stray brace
 */
function fill(text, contacts) {
  return fillWith(text, contacts === undefined ? contactMap(defaultLibrary.getContacts()) : contactMap(contacts));
}

/** fill() for every string inside a value (objects and lists are copied, never changed). */
function fillDeep(value, contacts) {
  const map = contacts === undefined ? contactMap(defaultLibrary.getContacts()) : contactMap(contacts);
  const walk = (v) => {
    if (isStr(v)) return fillWith(v, map);
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) {
      const o = {};
      // "__proto__" as a key (it can come from JSON.parse) would replace the copy's prototype.
      for (const k of Object.keys(v)) if (k !== '__proto__') o[k] = walk(v[k]);
      return o;
    }
    return v;
  };
  return walk(value);
}

// ---------------------------------------------------------------------------
// 2. Text rules
// ---------------------------------------------------------------------------

// Wording the owner and the review ruled out.
//  - the payments regulator is never named (it is being wound up, and naming it
//    reads as a promise of a refund);
//  - "Action Fraud" only as the old name: Report Fraud replaced it on 4 Dec 2025;
//  - "only fraud if money went without consent" is wrong in law;
//  - a bank refund is never stated as a promise.
const BANNED = [
  { code: 'banned-phrase:payments-regulator', re: /payments?[\s-]*(?:systems?[\s-]*)?regulator|\bPSR\b/i },
  { code: 'banned-phrase:only-fraud-if', re: /\bonly\s+(?:be\s+|counts?\s+as\s+|called\s+|a\s+|is\s+)?fraud\s+(?:if|when|where)\b|\bfraud\s+only\s+(?:if|when|where)\b|\bnot\s+(?:a\s+)?fraud\s+(?:unless|if)\b|\bfraud\s+unless\b|\bnot\s+(?:a\s+)?fraud\b[^.!?]*\b(?:agreed|consented|authorised|chose|willingly)\b|\b(?:agreed|consented|authorised|chose|willingly)\b[^.!?]*\bnot\s+(?:a\s+)?fraud\b/i },
  { code: 'banned-phrase:refund-promise', re: /\bbanks?\s+(?:must|will|have\s+to|has\s+to|always|is\s+sure\s+to|are\s+sure\s+to)\s+(?:\w+\s+){0,2}?(?:refund|reimburse|repay|pay\s+you\s+back)/i },
  // The same promise in other words: "certain to refund", "guaranteed your money back", "a legal duty to pay you back".
  { code: 'banned-phrase:refund-promise', re: /\b(?:certain|sure|bound|guaranteed|obliged|required)\s+to\s+(?:\w+\s+){0,2}?(?:refund|reimburse|repay|pay\s+you\s+back|give\s+(?:you\s+)?(?:the|your)\s+money\s+back)|\bguarantee[sd]?\b[^.!?]{0,40}\b(?:money\s+back|refund|reimburse)|\b(?:duty|obligation)\s+to\s+(?:\w+\s+){0,2}?(?:refund|reimburse|repay|pay\s+you\s+back)/i },
];
const ACTION_FRAUD_RE = /action[\s_-]*fraud/gi;
const ACTION_FRAUD_OLD_NAME_RE = /(?:replaced|formerly|previously|used\s+to\s+be|used\s+to\s+be\s+called|was\s+called|once\s+called)\s+(?:the\s+)?$/i;

// "No real company needs to connect to your computer" is only true with the
// exception for support the customer chose, which includes the shop's own.
const NO_COMPANY_CONNECTS_RES = [
  /\bno\s+(?:real|genuine|proper|honest|legitimate|reputable)?\s*(?:company|companies|firm|business|organisation)\b[^.!?]*\b(?:connect|remote|screen|onto\s+your)/i,
  // The same rule with the words moved round.
  /\b(?:company|companies|firm|business|organisation|nobody|no\s+one|no-one)\b[^.!?]*\bnever\s+needs?\b[^.!?]*\b(?:connect|remote|screen|onto\s+your)/i,
  /\b(?:nobody|no\s+one|no-one)\s+(?:real|genuine|proper|honest|legitimate|reputable)?\s*(?:needs?|should|has\s+to|must)\b[^.!?]*\b(?:connect|remote|screen|onto\s+your)/i,
  /\bnever\s+let\s+(?:anyone|anybody|someone|somebody|a\s+company|any\s+company)\b[^.!?]*\b(?:connect|remote|control|onto\s+your)/i,
];
const EXCEPTION_RE = /\b(?:unless|except|exception|apart\s+from|other\s+than)\b/i;

const PHONE_VERB_RE = /\b(?:ring|rang|call|dial|phone|telephone|tel|text|sms|whatsapp|fax|number|helpline|hotline|freephone|mobile|landline)\b[^A-Za-z0-9]{0,3}(?:\w+[^A-Za-z0-9]+){0,2}$/i;
const TLD_WORDS = 'com|co|uk|org|net|info|biz|io|app|online|site|xyz|support|help|shop|top|live|me|tv|eu|gov|ac|ltd|plc|us|cc|ru|cn';
// A web address broken up to dodge the word.word test: "name .com" (a space
// before the dot is never ordinary prose), "name. com" (lower case straight
// after a full stop is not a new sentence) and "name dot com".
// The ending is no longer taken from a short list: there are over a thousand
// endings (.ai, .zip, .link, .click ...), so any short word after a disguised
// dot counts.
const SPLIT_DOMAIN_RES = [
  /\s\.\s?[A-Za-z]{2,10}\b/,                                   // "name .zip", "name . click"
  new RegExp('[A-Za-z0-9]\\.\\s+(?:' + TLD_WORDS + '|ai|dev|link|zip|click|ly|london|cloud|page|web|store|tech|pro|club|vip|icu|cam|gg|to)\\b'),   // "name. link"
  /\bdot[\s,_-]+[A-Za-z]{2,10}\b/i,                             // "name dot ai", "dot-com", "dot, com"
  /\bd\s+o\s+t\b/i,                                            // "d o t"
  new RegExp('\\bpoint\\s+(?:' + TLD_WORDS + ')\\b', 'i'),   // "name point com"
  /[([]\s*(?:dot|at|\.)\s*[)\]]/i,                             // "(dot)", "[.]", "(at)"
  /\bw\s+w\s+w\b/i,                                            // "w w w"
  /(?:^|\s)\/[A-Za-z0-9]/,                                       // " /a-path" on its own
];

/**
 * Check one piece of library text. Returns a list of problem codes, empty when
 * the text is fine. This is the detector for raw phone numbers and web
 * addresses, so it is written to be hard to slip past:
 *  - digits are counted across any punctuation or spaces and stop only at a
 *    letter, so "0300 123 2040", "0300.123.2040", "0300, 123, 2040",
 *    "(0300) 123-2040" and "0300  123  2040" are all one number;
 *  - a number built around a placeholder ("0800 {bank_159} 1234") is caught by
 *    testing the text with the placeholder's digits in place;
 *  - five or more digits in a run is a number, whatever is around it; the one
 *    exemption is a sum such as "30,000 pounds". Three or four digits count
 *    when they start with 0, follow a "+", or follow a word such as ring,
 *    call, text, number or helpline;
 *  - any number that is a contact's value must be written as its placeholder;
 *  - web addresses: a scheme, "www", an "@", any word.word, and a split
 *    "name .com" or "name dot com".
 * It cannot catch a number spelt out in words; nothing can.
 *
 * @param {string} text
 * @param {object|Array|Map} contacts   the contacts the placeholders must exist in
 * @param {{ max?: number, tip?: boolean, noPlaceholders?: boolean }} [opts]
 * @returns {string[]}
 */
function checkText(text, contacts, opts) {
  const o = opts || {};
  const map = contacts instanceof Map && [...contacts.values()].every(isObj) ? contacts : contactMap(contacts);
  if (!isStr(text)) return ['not-text'];
  if (!text.length) return ['empty'];
  const codes = new Set();
  if (text !== text.trim()) codes.add('outer-space');
  if (!/^[\x20-\x7E]*$/.test(text)) codes.add('not-ascii');           // no line breaks, tabs or non-ASCII
  if (/[|<>\\`]/.test(text)) codes.add('banned-char');                 // | is the tray status-file separator
  if (o.tip && /'/.test(text)) codes.add('tip-apostrophe');            // tips go into a single-quoted PowerShell string

  // Split into plain text and placeholders.
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    if (m.index > last) parts.push({ lit: text.slice(last, m.index) });
    parts.push({ id: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ lit: text.slice(last) });
  if (parts.some((p) => own(p, 'lit') && /[{}]/.test(p.lit))) codes.add('bad-placeholder');
  if (o.noPlaceholders && parts.some((p) => own(p, 'id'))) codes.add('placeholder-not-allowed');

  // "shadow" is the text as a reader would see it. from[i] says which
  // placeholder (by position) character i came from, or -1 for plain text.
  let shadow = '';
  const from = [];
  let n = 0;
  for (const p of parts) {
    if (own(p, 'lit')) { shadow += p.lit; for (let i = 0; i < p.lit.length; i += 1) from.push(-1); continue; }
    n += 1;
    const c = map.get(p.id);
    if (!c) { codes.add('unknown-placeholder'); shadow += ' '; from.push(-1); continue; }
    const before = shadow.slice(-1);
    if ((c.kind === 'web' || c.kind === 'email') && /[A-Za-z0-9@./:_-]/.test(before)) codes.add('address-around-placeholder');
    shadow += c.value;
    for (let i = 0; i < c.value.length; i += 1) from.push(n);
    p.kind = c.kind; p.end = shadow.length;
  }
  for (const p of parts) {
    if (!own(p, 'id') || !(p.kind === 'web' || p.kind === 'email')) continue;
    const after = shadow.slice(p.end, p.end + 2);
    if (/^[A-Za-z0-9@/:_-]/.test(after) || /^\.[A-Za-z0-9]/.test(after)) codes.add('address-around-placeholder');
    if (/^\s*\//.test(shadow.slice(p.end, p.end + 6))) codes.add('address-around-placeholder');   // "{web} /a-path"
  }

  // Numbers. A run is digits joined by anything that is not a letter.
  const contactDigits = new Set();
  for (const c of map.values()) {
    if (c.kind === 'phone' || c.kind === 'shortcode' || c.kind === '') {
      const d = digitsOf(c.value);
      if (d.length >= 3 && d === c.value.replace(/[\s().+-]/g, '')) contactDigits.add(d);
    }
  }
  for (const m of shadow.matchAll(/\d(?:[^A-Za-z\d]*\d)*/g)) {
    const start = m.index; const end = start + m[0].length;
    const sources = new Set();
    let plainDigits = 0;
    for (let i = start; i < end; i += 1) {
      if (!/\d/.test(shadow[i])) continue;
      if (from[i] === -1) plainDigits += 1; else sources.add(from[i]);
    }
    if (sources.size) {
      // Fine only when every digit comes from one placeholder and nothing is glued on.
      if (sources.size > 1 || plainDigits > 0) codes.add('number-around-placeholder');
      continue;
    }
    const digits = digitsOf(m[0]);
    if (contactDigits.has(digits)) { codes.add('contact-not-placeholder'); continue; }
    // UK numbers start with 0, and nothing else in plain prose does ("0800", "01923"),
    // so a short group like that is caught even when the rest is split up by words.
    if (digits.length >= 3 && digits[0] === '0') { codes.add('phone-number'); continue; }
    if (shadow[start - 1] === '+' && digits.length >= 2) { codes.add('phone-number'); continue; }   // "+44 ..."
    if (digits.length >= 5) {
      // The one exemption: a sum of money written with a thousands comma, up to 999,999 pounds.
      const money = /^\d{1,3},\d{3}$/.test(m[0]) && /^ pounds\b/.test(shadow.slice(end));
      if (!money) codes.add('phone-number');
      continue;
    }
    // A year in brackets, as in a source title "(2025)", is not a number to ring.
    const yearInBrackets = /^(?:19|20)\d\d$/.test(m[0]) && shadow[start - 1] === '(' && shadow[end] === ')';
    if (digits.length >= 3 && !yearInBrackets && PHONE_VERB_RE.test(shadow.slice(Math.max(0, start - 30), start))) codes.add('phone-number');
  }

  // Digits in plain text straight after a number placeholder, in the same
  // sentence, are an extension or a menu choice: "{shop_phone} ext 4471".
  for (const p of parts) {
    if (!own(p, 'id') || !(p.kind === 'phone' || p.kind === 'shortcode')) continue;
    for (let i = p.end; i < shadow.length && i < p.end + AFTER_NUMBER; i += 1) {
      if (/[.!?]/.test(shadow[i]) && (i + 1 >= shadow.length || shadow[i + 1] === ' ')) break;
      if (/\d/.test(shadow[i]) && from[i] === -1) { codes.add('number-around-placeholder'); break; }
    }
  }
  // A number broken up by short words or single letters ("0 then 800 then
  // 111", "800x111x6768"), or written with look-alike letters ("O8OO lll").
  if (chainedNumber(shadow, from) || chainedNumber(lookAlike(shadow), from)) codes.add('phone-number');

  // Web and email addresses in the plain text (placeholders taken out).
  const plain = parts.map((p) => (own(p, 'lit') ? p.lit : 'X')).join('');     // X, not a space: "{web}. In" must not read as " . In"
  if (/@|:\/\/|www/i.test(plain)) codes.add('web-address');
  if (/[A-Za-z0-9-]\.[A-Za-z]{2,}/.test(plain)) codes.add('web-address');          // word.word, as in example.com
  if (SPLIT_DOMAIN_RES.some((re) => re.test(plain))) codes.add('web-address');       // "name .com", "name. com", "name dot com"

  // Wording rules, on the text as read.
  for (const b of BANNED) if (b.re.test(shadow)) codes.add(b.code);
  for (const m of shadow.matchAll(ACTION_FRAUD_RE)) {
    if (!ACTION_FRAUD_OLD_NAME_RE.test(shadow.slice(Math.max(0, m.index - 40), m.index))) codes.add('banned-phrase:action-fraud');
  }
  if (NO_COMPANY_CONNECTS_RES.some((re) => re.test(shadow)) && !EXCEPTION_RE.test(shadow)) codes.add('missing-shop-exception');

  if (o.max && shadow.length > o.max) codes.add('too-long');
  return [...codes];
}

// Words are split on anything that is not part of a word, so "ring,your,bank"
// is three words, not one.
function wordCount(s) { return String(s).split(/[^A-Za-z0-9'{}_-]+/).filter(Boolean).length; }

const AFTER_NUMBER = 30;       // characters after a number placeholder in which plain digits are refused
const CHAIN_GAP = 12;          // the most characters between two groups of digits for them to read as one number
const CHAIN_DIGITS = 8;        // digits in a chain before it counts as a phone number

// Letters that pass for digits. Only a "word" made of nothing but digits and
// these letters is changed, and only when it holds a digit or sits next to a
// word that does: "O8OO lll 6768" reads as 0800 111 6768.
function lookAlike(text) {
  const tokens = text.split(/([^A-Za-z0-9]+)/);
  const digitish = (t) => /^[0-9OolI]+$/.test(t) && /\d/.test(t);
  const lettersOnly = (t) => /^[OolI]{2,}$/.test(t);
  const swap = (t) => t.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
  const out = tokens.slice();
  for (let i = 0; i < tokens.length; i += 2) {
    const t = tokens[i];
    if (digitish(t) && /[OolI]/.test(t)) out[i] = swap(t);
    else if (lettersOnly(t) && ((i >= 2 && /\d/.test(tokens[i - 2])) || (i + 2 < tokens.length && /\d/.test(tokens[i + 2])))) out[i] = swap(t);
  }
  return out.join('');
}

// True when groups of plain digits, each no more than CHAIN_GAP characters
// from the next, add up to CHAIN_DIGITS or more, or when one unbroken run
// starts with 0 and has three or more digits.
function chainedNumber(text, from) {
  let total = 0; let lastEnd = -1;
  for (const m of text.matchAll(/\d(?:[^A-Za-z\d]*\d)*/g)) {
    let plain = true;
    for (let i = m.index; i < m.index + m[0].length; i += 1) if (from[i] !== undefined && from[i] !== -1) { plain = false; break; }
    if (!plain) { total = 0; lastEnd = -1; continue; }
    const d = m[0].replace(/\D/g, '');
    if (d.length >= 3 && d[0] === '0') return true;
    total = (lastEnd >= 0 && m.index - lastEnd <= CHAIN_GAP) ? total + d.length : d.length;
    lastEnd = m.index + m[0].length;
    if (total >= CHAIN_DIGITS) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 3. Validation
// ---------------------------------------------------------------------------

const MESSAGES = {
  'missing-file': 'the file is missing or could not be read',
  'not-json': 'the file is not valid JSON',
  shape: 'wrong kind of value',
  schema: 'the "schema" field is missing or not the one this version reads',
  date: 'not a real date in the form YYYY-MM-DD',
  id: 'the id is missing, too long or not lower-case words joined by hyphens',
  'contact-id': 'a contact id must be lower-case words joined by underscores, because it is also the {placeholder}',
  'duplicate-id': 'this id is used twice',
  'duplicate-value': 'this value is already listed under another contact',
  'unknown-field': 'a field this version does not know',
  'missing-field': 'a required field is missing',
  kind: 'not one of the allowed values',
  value: 'the value does not fit its kind',
  count: 'too few or too many entries',
  'unknown-group': 'names a group that does not exist',
  'unknown-type': 'names a scam type that does not exist',
  'unknown-advice': 'names an advice item that does not exist',
  'unknown-trick': 'names a trick that does not exist',
  'unknown-tag': 'names a case tag or tag value that does not exist',
  'group-mismatch': 'the type and its group do not agree',
  'no-contact': 'the afterwards steps must name at least one contact by {placeholder}',
  'not-text': 'must be text',
  empty: 'must not be empty',
  'outer-space': 'has a space at the start or the end',
  'not-ascii': 'has a character outside plain printable ASCII, or a line break',
  'banned-char': 'has one of | < > \\ `',
  'tip-apostrophe': 'a tray tip must not contain an apostrophe',
  'bad-placeholder': 'has a stray { or }',
  'unknown-placeholder': 'uses a {placeholder} that is not in contacts.json',
  'placeholder-not-allowed': 'placeholders are not allowed here',
  'phone-number': 'has a raw phone number; put it in contacts.json and use its {placeholder}',
  'contact-not-placeholder': 'writes out a number that is in contacts.json; use its {placeholder}',
  'number-around-placeholder': 'has digits joined on to a number {placeholder}',
  'web-address': 'has a raw web or email address; put it in contacts.json and use its {placeholder}',
  'address-around-placeholder': 'has text joined on to a web address {placeholder}',
  'banned-phrase:payments-regulator': 'names the payments regulator',
  'banned-phrase:only-fraud-if': 'says it is only fraud if money went without consent, which is wrong in law',
  'banned-phrase:refund-promise': 'states a bank refund as a promise',
  'banned-phrase:action-fraud': 'names Action Fraud as the current service; it is Report Fraud',
  'missing-shop-exception': 'says no real company needs to connect, without the exception for support you chose (the shop)',
  'too-long': 'is longer than its limit',
  'too-many-words': 'is more than 80 words',
  'sources-too-big': 'the sources list is over 300 bytes',
  'top-ten': 'the top ten must be ranks 1 to 10, once each',
  'recovery-warning': 'report_always must include the recovery-scam warning ("up front")',
  'phrase-stored': 'the safe phrase cards must never hold a phrase: steps and blank lines only',
};

/**
 * Check the three parsed files against every rule.
 * @param {{ types: object, advice: object, contacts: object }} obj  the parsed JSON of each file
 * @returns {Array<{ file: string, path: string, code: string, message: string }>}  empty when valid
 */
function validateLibrary(obj) {
  const problems = [];
  const lib = isObj(obj) ? obj : {};
  const add = (file, where, code) => {
    problems.push({ file: FILES[file], path: where, code, message: FILES[file] + ': ' + where + ': ' + (MESSAGES[code] || code) });
  };

  // --- contacts.json -------------------------------------------------------
  const contacts = new Map();
  {
    const F = 'contacts';
    const c = lib.contacts;
    if (!isObj(c)) add(F, '(file)', 'shape');
    else {
      if (c.schema !== SCHEMAS.contacts) add(F, 'schema', 'schema');
      if (!isDay(c.dated)) add(F, 'dated', 'date');
      for (const k of Object.keys(c)) if (!['schema', 'dated', 'contacts'].includes(k)) add(F, k, 'unknown-field');
      if (!Array.isArray(c.contacts) || !c.contacts.length) add(F, 'contacts', 'count');
      else {
        const seenValue = new Set();
        c.contacts.forEach((x, i) => {
          const at = 'contacts[' + i + ']';
          if (!isObj(x)) { add(F, at, 'shape'); return; }
          for (const k of Object.keys(x)) if (!['id', 'label', 'value', 'kind', 'note', 'checked'].includes(k)) add(F, at + '.' + k, 'unknown-field');
          const idOk = isStr(x.id) && CONTACT_ID_RE.test(x.id) && x.id.length <= MAX_ID && digitsOf(x.id).length <= 5;
          if (!idOk) add(F, at + '.id', 'contact-id');
          else if (contacts.has(x.id)) add(F, at + '.id', 'duplicate-id');
          if (!CONTACT_KINDS.includes(x.kind)) add(F, at + '.kind', 'kind');
          const v = x.value;
          let valueOk = isStr(v) && /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/.test(v) && !/[{}|<>\\`]/.test(v) && v.length <= 60;
          if (valueOk) {
            const d = digitsOf(v);
            if (x.kind === 'phone') valueOk = /^0\d+(?: \d+){1,3}$/.test(v) && d.length >= 10 && d.length <= 11;
            else if (x.kind === 'shortcode') valueOk = /^\d{3,6}$/.test(v);
            else if (x.kind === 'web') valueOk = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(v);
            else if (x.kind === 'email') valueOk = /^[A-Za-z0-9._-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(v);
            else if (x.kind === 'name') valueOk = /^[A-Za-z][A-Za-z '&-]*$/.test(v);
          }
          if (!valueOk) add(F, at + '.value', 'value');
          else if (seenValue.has(v.toLowerCase())) add(F, at + '.value', 'duplicate-value');
          else seenValue.add(v.toLowerCase());
          if (!isDay(x.checked)) add(F, at + '.checked', 'date');
          // A name goes into every line that uses its placeholder, so it follows the text rules too.
          if (valueOk && x.kind === 'name' && checkText(v, new Map(), { noPlaceholders: true }).length) { valueOk = false; add(F, at + '.value', 'value'); }
          if (idOk && valueOk && !contacts.has(x.id)) contacts.set(x.id, { id: x.id, value: v, kind: x.kind });
        });
        // Labels and notes are text a person reads, so they follow the text rules too.
        c.contacts.forEach((x, i) => {
          if (!isObj(x)) return;
          const at = 'contacts[' + i + ']';
          for (const code of checkText(x.label, contacts, { max: 80, noPlaceholders: true })) add(F, at + '.label', code);
          if (x.note !== '') for (const code of checkText(x.note, contacts, { max: 240, noPlaceholders: true })) add(F, at + '.note', code);
        });
      }
    }
  }

  // One text field: the text rules plus a length limit (measured as read).
  const text = (file, where, value, max, o) => {
    for (const code of checkText(value, contacts, Object.assign({ max }, o || {}))) add(file, where, code);
  };
  const textList = (file, where, value, range, max) => {
    if (!Array.isArray(value) || value.length < range[0] || value.length > range[1]) { add(file, where, 'count'); if (!Array.isArray(value)) return; }
    value.forEach((s, i) => text(file, where + '[' + i + ']', s, max));
    // Read down the page, the lines are one text: "starts with 0" / "800 and" / "111 and" / "6768."
    if (value.every(isStr) && value.length > 1) {
      const single = new Set();
      for (const s of value) for (const code of checkText(s, contacts)) single.add(code);
      for (const code of checkText(value.join(' '), contacts)) {
        if ((code === 'phone-number' || code === 'web-address' || code === 'number-around-placeholder') && !single.has(code)) add(file, where, code);
      }
    }
  };
  // An id is never shown, but it must not be a way to carry a phone number either.
  // At most seven digits in all ("500-to-5000" is a real tag id), no run of five, and no group that starts with 0.
  const idOk = (v) => isStr(v) && ID_RE.test(v) && v.length <= MAX_ID && !/\d(?:[^a-z\d]*\d){4,}/.test(v) &&
    digitsOf(v).length <= 7 && !/(?:^|[^0-9])0\d\d/.test(v);
  const fields = (file, where, o, allowed, required) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) add(file, where + '.' + k, 'unknown-field');
    for (const k of required) if (!own(o, k)) add(file, where + '.' + k, 'missing-field');
  };

  // --- advice.json ---------------------------------------------------------
  const adviceIds = new Set();
  {
    const F = 'advice';
    const a = lib.advice;
    if (!isObj(a)) add(F, '(file)', 'shape');
    else {
      fields(F, '(file)', a, ['schema', 'dated', 'evidence_levels', 'topics', 'items', 'report_always', 'top_ten', 'read_aloud', 'first_hour', 'safe_phrase'],
        ['schema', 'dated', 'evidence_levels', 'topics', 'items', 'report_always', 'top_ten', 'read_aloud', 'first_hour', 'safe_phrase']);
      if (a.schema !== SCHEMAS.advice) add(F, 'schema', 'schema');
      if (!isDay(a.dated)) add(F, 'dated', 'date');
      if (!isObj(a.evidence_levels)) add(F, 'evidence_levels', 'shape');
      else {
        for (const k of EVIDENCE_LEVELS) if (!own(a.evidence_levels, k)) add(F, 'evidence_levels.' + k, 'missing-field');
        for (const k of Object.keys(a.evidence_levels)) {
          if (!EVIDENCE_LEVELS.includes(k)) add(F, 'evidence_levels.' + k, 'unknown-field');
          text(F, 'evidence_levels.' + k, a.evidence_levels[k], 240);
        }
      }
      const topics = isObj(a.topics) ? a.topics : {};
      if (!isObj(a.topics) || !Object.keys(topics).length) add(F, 'topics', 'shape');
      for (const k of Object.keys(topics)) {
        if (!idOk(k)) add(F, 'topics.' + k, 'id');
        text(F, 'topics.' + k, topics[k], LIMITS.label);
      }
      if (!Array.isArray(a.items) || !a.items.length) add(F, 'items', 'count');
      else {
        a.items.forEach((it, i) => {
          const at = 'items[' + i + ']';
          if (!isObj(it)) { add(F, at, 'shape'); return; }
          fields(F, at, it, ['id', 'topic', 'title', 'tip', 'report', 'evidence_level', 'audience'], ['id', 'topic', 'title', 'tip', 'report', 'evidence_level', 'audience']);
          if (!idOk(it.id) || it.id.length > 16) add(F, at + '.id', 'id');    // 16: the Backed pack's tip id limit
          else if (adviceIds.has(it.id)) add(F, at + '.id', 'duplicate-id');
          else adviceIds.add(it.id);
          if (!isStr(it.topic) || !own(topics, it.topic)) add(F, at + '.topic', 'kind');
          text(F, at + '.title', it.title, LIMITS.title);
          text(F, at + '.tip', it.tip, LIMITS.tipChars, { tip: true });
          text(F, at + '.report', it.report, LIMITS.reportChars);
          if (isStr(it.report)) {
            let read = it.report;
            try { read = fillWith(it.report, contacts); } catch { /* reported above as a placeholder problem */ }
            if (wordCount(read) > LIMITS.reportWords) add(F, at + '.report', 'too-many-words');
          }
          if (!EVIDENCE_LEVELS.includes(it.evidence_level)) add(F, at + '.evidence_level', 'kind');
          if (!Array.isArray(it.audience) || !it.audience.length || it.audience.some((x) => !AUDIENCES.includes(x))
            || new Set(it.audience).size !== it.audience.length) add(F, at + '.audience', 'kind');
        });
      }
      const refs = (where, list) => {
        if (!Array.isArray(list)) { add(F, where, 'shape'); return; }
        list.forEach((id, i) => { if (!adviceIds.has(id)) add(F, where + '[' + i + ']', 'unknown-advice'); });
        if (new Set(list).size !== list.length) add(F, where, 'duplicate-id');
      };
      refs('report_always', a.report_always);
      if (Array.isArray(a.report_always) && Array.isArray(a.items)) {
        const always = a.items.filter((it) => isObj(it) && a.report_always.includes(it.id));
        if (!always.some((it) => isStr(it.report) && /up front/i.test(it.report))) add(F, 'report_always', 'recovery-warning');
      }
      if (!Array.isArray(a.top_ten) || a.top_ten.length !== 10) add(F, 'top_ten', 'top-ten');
      else {
        a.top_ten.forEach((h, i) => {
          const at = 'top_ten[' + i + ']';
          if (!isObj(h)) { add(F, at, 'shape'); return; }
          fields(F, at, h, ['rank', 'habit', 'advice'], ['rank', 'habit', 'advice']);
          if (h.rank !== i + 1) add(F, at + '.rank', 'top-ten');
          text(F, at + '.habit', h.habit, LIMITS.habit);
          refs(at + '.advice', h.advice);
        });
      }
      text(F, 'read_aloud', a.read_aloud, LIMITS.readAloud);
      textList(F, 'first_hour', a.first_hour, [3, 10], LIMITS.after);
      const sp = a.safe_phrase;
      if (!isObj(sp)) add(F, 'safe_phrase', 'shape');
      else {
        fields(F, 'safe_phrase', sp, ['intro', 'wallet_card', 'home_card', 'rules'], ['intro', 'wallet_card', 'home_card', 'rules']);
        text(F, 'safe_phrase.intro', sp.intro, 400);
        textList(F, 'safe_phrase.rules', sp.rules, [1, 8], 200);
        const w = sp.wallet_card; const h = sp.home_card;
        if (!isObj(w)) add(F, 'safe_phrase.wallet_card', 'shape');
        else {
          // The wallet card has the steps and NO line to write the phrase on: a lost wallet must not give it away.
          fields(F, 'safe_phrase.wallet_card', w, ['title', 'lines', 'footer'], ['title', 'lines', 'footer']);
          text(F, 'safe_phrase.wallet_card.title', w.title, 60);
          textList(F, 'safe_phrase.wallet_card.lines', w.lines, [2, 8], LIMITS.cardLine);
          text(F, 'safe_phrase.wallet_card.footer', w.footer, LIMITS.cardLine);
          const all = [w.title, w.footer].concat(Array.isArray(w.lines) ? w.lines : []).filter(isStr).join(' ');
          if (/phrase\s+is\b|_{3,}/i.test(all)) add(F, 'safe_phrase.wallet_card', 'phrase-stored');
        }
        if (!isObj(h)) add(F, 'safe_phrase.home_card', 'shape');
        else {
          // The home card has labels for blank lines the customer fills in by hand. The app has no phrase to print.
          fields(F, 'safe_phrase.home_card', h, ['title', 'write_in', 'lines'], ['title', 'write_in', 'lines']);
          text(F, 'safe_phrase.home_card.title', h.title, 60);
          textList(F, 'safe_phrase.home_card.write_in', h.write_in, [1, 4], 80);
          textList(F, 'safe_phrase.home_card.lines', h.lines, [2, 8], LIMITS.cardLine);
          if (Array.isArray(h.write_in) && h.write_in.some((s) => isStr(s) && !/:$/.test(s))) add(F, 'safe_phrase.home_card.write_in', 'phrase-stored');
        }
      }
    }
  }

  // --- scam-types.json -----------------------------------------------------
  {
    const F = 'types';
    const t = lib.types;
    if (!isObj(t)) add(F, '(file)', 'shape');
    else {
      const TOP = ['schema', 'dated', 'groups', 'pc_trace_levels', 'case_tags', 'optional_case_tags', 'case_rules', 'not_on_list', 'remote_access_rule', 'tricks', 'types'];
      fields(F, '(file)', t, TOP, TOP);
      if (t.schema !== SCHEMAS.types) add(F, 'schema', 'schema');
      if (!isDay(t.dated)) add(F, 'dated', 'date');

      // Case tags: fixed lists of ids with labels.
      const tagValues = new Map();
      const tagBlock = (name) => {
        const block = t[name];
        if (!isObj(block)) { add(F, name, 'shape'); return; }
        for (const key of Object.keys(block)) {
          const at = name + '.' + key; const g = block[key];
          if (!/^[a-z][a-z_]*$/.test(key) || key.length > MAX_ID || tagValues.has(key)) add(F, at, 'duplicate-id');   // no digits in a tag key
          if (!isObj(g)) { add(F, at, 'shape'); continue; }
          fields(F, at, g, ['label', 'pick', 'note', 'values'], ['label', 'pick', 'values']);
          text(F, at + '.label', g.label, LIMITS.label);
          if (own(g, 'note')) text(F, at + '.note', g.note, 200);
          if (g.pick !== 'one' && g.pick !== 'many') add(F, at + '.pick', 'kind');
          const ids = new Set();
          if (!Array.isArray(g.values) || !g.values.length) add(F, at + '.values', 'count');
          else {
            g.values.forEach((v, i) => {
              const vat = at + '.values[' + i + ']';
              if (!isObj(v)) { add(F, vat, 'shape'); return; }
              fields(F, vat, v, ['id', 'label'], ['id', 'label']);
              if (!idOk(v.id)) add(F, vat + '.id', 'id');
              else if (ids.has(v.id)) add(F, vat + '.id', 'duplicate-id');
              else ids.add(v.id);
              text(F, vat + '.label', v.label, LIMITS.label);
            });
          }
          tagValues.set(key, ids);
        }
      };
      tagBlock('case_tags');
      tagBlock('optional_case_tags');
      textList(F, 'case_rules', t.case_rules, [1, 12], 240);
      if (!isObj(t.not_on_list)) add(F, 'not_on_list', 'shape');
      else {
        fields(F, 'not_on_list', t.not_on_list, ['label', 'hint'], ['label', 'hint']);
        text(F, 'not_on_list.label', t.not_on_list.label, 60);
        text(F, 'not_on_list.hint', t.not_on_list.hint, 240);
      }
      text(F, 'remote_access_rule', t.remote_access_rule, 300);
      if (isStr(t.remote_access_rule) && !EXCEPTION_RE.test(t.remote_access_rule)) add(F, 'remote_access_rule', 'missing-shop-exception');

      if (!isObj(t.pc_trace_levels)) add(F, 'pc_trace_levels', 'shape');
      else {
        for (const k of PC_TRACE_LEVELS) if (!own(t.pc_trace_levels, k)) add(F, 'pc_trace_levels.' + k, 'missing-field');
        for (const k of Object.keys(t.pc_trace_levels)) {
          if (!PC_TRACE_LEVELS.includes(k)) add(F, 'pc_trace_levels.' + k, 'unknown-field');
          text(F, 'pc_trace_levels.' + k, t.pc_trace_levels[k], 240);
        }
      }

      const trickIds = new Set();
      if (!Array.isArray(t.tricks) || !t.tricks.length) add(F, 'tricks', 'count');
      else {
        t.tricks.forEach((x, i) => {
          const at = 'tricks[' + i + ']';
          if (!isObj(x)) { add(F, at, 'shape'); return; }
          fields(F, at, x, ['id', 'title', 'text'], ['id', 'title', 'text']);
          if (!idOk(x.id)) add(F, at + '.id', 'id');
          else if (trickIds.has(x.id)) add(F, at + '.id', 'duplicate-id');
          else trickIds.add(x.id);
          text(F, at + '.title', x.title, LIMITS.title);
          text(F, at + '.text', x.text, 400);
        });
      }

      const groupIds = new Map();     // group id -> list of type ids it names
      if (!Array.isArray(t.groups) || !t.groups.length) add(F, 'groups', 'count');
      else {
        t.groups.forEach((g, i) => {
          const at = 'groups[' + i + ']';
          if (!isObj(g)) { add(F, at, 'shape'); return; }
          fields(F, at, g, ['id', 'title', 'ask', 'types'], ['id', 'title', 'ask', 'types']);
          if (!idOk(g.id)) add(F, at + '.id', 'id');
          else if (groupIds.has(g.id)) add(F, at + '.id', 'duplicate-id');
          else groupIds.set(g.id, Array.isArray(g.types) ? g.types : []);
          text(F, at + '.title', g.title, 60);
          text(F, at + '.ask', g.ask, LIMITS.label);
          if (!Array.isArray(g.types) || !g.types.length) add(F, at + '.types', 'count');
        });
      }

      const typeIds = new Map();      // type id -> group
      const TYPE_FIELDS = ['id', 'group', 'title', 'summary', 'customer_story', 'how_it_works', 'signs', 'if_happening_now', 'afterwards', 'next_time',
        'tricks', 'pc_traces', 'default_tags', 'advice', 'synonyms', 'tip', 'technician_note', 'sources', 'misled'];
      const TYPE_REQUIRED = TYPE_FIELDS.filter((k) => k !== 'technician_note' && k !== 'sources' && k !== 'misled');
      if (!Array.isArray(t.types) || !t.types.length) add(F, 'types', 'count');
      else {
        t.types.forEach((x, i) => {
          const at = 'types[' + i + ']';
          if (!isObj(x)) { add(F, at, 'shape'); return; }
          fields(F, at, x, TYPE_FIELDS, TYPE_REQUIRED);
          // "misled": was the customer misled about who they were dealing with? Left out means yes ("identity").
          // "maybe" is for types where the firm may be a lawful business, so the report must not state it as fact.
          if (own(x, 'misled') && !MISLED.includes(x.misled)) add(F, at + '.misled', 'kind');
          if (!idOk(x.id) || /\d/.test(x.id)) add(F, at + '.id', 'id');      // no digits in a type id: it goes into a Backed pack
          else if (typeIds.has(x.id)) add(F, at + '.id', 'duplicate-id');
          else typeIds.set(x.id, x.group);
          if (!groupIds.has(x.group)) add(F, at + '.group', 'unknown-group');
          else if (groupIds.get(x.group).filter((id) => id === x.id).length !== 1) add(F, at + '.group', 'group-mismatch');
          text(F, at + '.title', x.title, LIMITS.title);
          text(F, at + '.summary', x.summary, LIMITS.summary);
          text(F, at + '.customer_story', x.customer_story, LIMITS.story);
          textList(F, at + '.how_it_works', x.how_it_works, LIMITS.howItWorks, LIMITS.step);
          textList(F, at + '.signs', x.signs, LIMITS.signs, LIMITS.sign);
          textList(F, at + '.if_happening_now', x.if_happening_now, LIMITS.ifHappeningNow, LIMITS.now);
          textList(F, at + '.afterwards', x.afterwards, LIMITS.afterwards, LIMITS.after);
          if (Array.isArray(x.afterwards) && !x.afterwards.some((s) => placeholdersIn(s).length)) add(F, at + '.afterwards', 'no-contact');
          textList(F, at + '.next_time', x.next_time, LIMITS.nextTime, LIMITS.next);
          text(F, at + '.tip', x.tip, LIMITS.tipChars, { tip: true });
          if (own(x, 'technician_note')) text(F, at + '.technician_note', x.technician_note, LIMITS.note);
          if (own(x, 'sources')) {
            textList(F, at + '.sources', x.sources, [1, 4], 150);
            if (Buffer.byteLength(JSON.stringify(x.sources), 'utf8') > LIMITS.sourcesBytes) add(F, at + '.sources', 'sources-too-big');
          }
          textList(F, at + '.synonyms', x.synonyms, [1, LIMITS.synonyms], 40);
          if (!Array.isArray(x.tricks)) add(F, at + '.tricks', 'shape');
          else {
            x.tricks.forEach((id, j) => { if (!trickIds.has(id)) add(F, at + '.tricks[' + j + ']', 'unknown-trick'); });
            if (new Set(x.tricks).size !== x.tricks.length) add(F, at + '.tricks', 'duplicate-id');
          }
          if (!Array.isArray(x.advice) || !x.advice.length) add(F, at + '.advice', 'count');
          else {
            x.advice.forEach((id, j) => { if (!adviceIds.has(id)) add(F, at + '.advice[' + j + ']', 'unknown-advice'); });
            if (new Set(x.advice).size !== x.advice.length) add(F, at + '.advice', 'duplicate-id');
          }
          const p = x.pc_traces;
          if (!isObj(p)) add(F, at + '.pc_traces', 'shape');
          else {
            fields(F, at + '.pc_traces', p, ['level', 'text', 'sections'], ['level', 'text', 'sections']);
            if (!PC_TRACE_LEVELS.includes(p.level)) add(F, at + '.pc_traces.level', 'kind');
            text(F, at + '.pc_traces.text', p.text, LIMITS.tracesText);
            if (!Array.isArray(p.sections) || p.sections.some((s) => !CHECK_SECTIONS.includes(s))
              || new Set(p.sections).size !== p.sections.length) add(F, at + '.pc_traces.sections', 'kind');
          }
          const d = x.default_tags;
          if (!isObj(d)) add(F, at + '.default_tags', 'shape');
          else {
            for (const key of Object.keys(d)) {
              const dat = at + '.default_tags.' + key;
              if (!tagValues.has(key)) { add(F, dat, 'unknown-tag'); continue; }
              if (!Array.isArray(d[key]) || !d[key].length) { add(F, dat, 'count'); continue; }
              d[key].forEach((v, j) => { if (!tagValues.get(key).has(v)) add(F, dat + '[' + j + ']', 'unknown-tag'); });
            }
          }
        });
        // Every type a group names must exist and say the same group back.
        if (Array.isArray(t.groups)) {
          t.groups.forEach((g, i) => {
            if (!isObj(g) || !Array.isArray(g.types)) return;
            g.types.forEach((id, j) => {
              const at = 'groups[' + i + '].types[' + j + ']';
              if (!typeIds.has(id)) add(F, at, 'unknown-type');
              else if (typeIds.get(id) !== g.id) add(F, at, 'group-mismatch');
            });
          });
        }
      }
    }
  }

  // --- Sweep: every string in the two text files, wherever it sits ---------
  // The checks above name each known field. This walks everything, so a raw
  // number or address in a field nobody thought of still fails the load.
  // Skipped: ids and fixed-list values, which are checked by shape above and
  // are never shown as text.
  const SKIP_KEYS = new Set(['id', 'schema', 'dated', 'group', 'topic', 'evidence_level', 'audience', 'pick', 'level', 'sections',
    'tricks', 'advice', 'default_tags', 'report_always', 'rank']);
  const seen = new Set(problems.map((p) => p.file + '|' + p.path + '|' + p.code));
  const sweep = (file, v, where, inGroups) => {
    if (isStr(v)) {
      for (const code of checkText(v, contacts)) {
        const k = FILES[file] + '|' + where + '|' + code;
        if (!seen.has(k)) { seen.add(k); add(file, where, code); }
      }
      return;
    }
    if (Array.isArray(v)) { v.forEach((x, i) => sweep(file, x, where + '[' + i + ']', inGroups)); return; }
    if (!isObj(v)) return;
    for (const k of Object.keys(v)) {
      if (SKIP_KEYS.has(k)) continue;
      if (inGroups && k === 'types') continue;                      // a group's list of type ids
      sweep(file, v[k], where ? where + '.' + k : k, inGroups || k === 'groups');
    }
  };
  if (isObj(lib.types)) {
    // "tricks" is a skipped key inside a type (a list of ids), but at the top
    // of the file it is the list of tricks, whose text must be swept too.
    const { tricks, ...rest } = lib.types;
    sweep('types', rest, '', false);
    if (Array.isArray(tricks)) {
      tricks.forEach((x, i) => {
        if (!isObj(x)) return;
        for (const k of Object.keys(x)) if (k !== 'id') sweep('types', x[k], 'tricks[' + i + '].' + k, false);
      });
    }
  }
  if (isObj(lib.advice)) sweep('advice', lib.advice, '', false);

  return problems;
}

// ---------------------------------------------------------------------------
// 4. Search
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set(('a an the and or of to in on at for from by with my your our me i we you it is was were be been that this they them he she his her had has '
  + 'have said says about as so then but not no do did up out into their there which who what when am are some any').split(' '));

function searchWords(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}

// A light stem so "refunded" finds "refund" and "dropped" finds "drops".
function stem(w) {
  let s = w;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  if (s.length > 2 && s[s.length - 1] === s[s.length - 2]) s = s.slice(0, -1);
  return s;
}

// Where a word may be found, and how much a find there is worth.
const SEARCH_FIELDS = [
  ['synonyms', 6], ['title', 5], ['customer_story', 4], ['summary', 3], ['signs', 2], ['how_it_works', 2],
];

function buildSearchIndex(types, map) {
  return types.map((t) => {
    const fields = SEARCH_FIELDS.map(([name, weight]) => {
      const raw = Array.isArray(t[name]) ? t[name].join(' ') : String(t[name] || '');
      let read = raw;
      try { read = fillWith(raw, map); } catch { /* validated before this runs */ }
      const words = searchWords(read);
      return { weight, words: new Set(words), stems: new Set(words.map(stem)) };
    });
    return { id: t.id, fields };
  });
}

function wordWeight(entry, word, wordStem) {
  let best = 0;
  for (const f of entry.fields) {
    if (f.weight <= best) continue;
    let hit = f.words.has(word) || f.stems.has(wordStem);
    if (!hit && word.length >= 3) for (const w of f.words) if (w.startsWith(word)) { hit = true; break; }   // typing part of a word
    if (hit) best = f.weight;
  }
  return best;
}

function searchIndex(index, text, limit) {
  const words = [...new Set(searchWords(text).filter((w) => !STOP_WORDS.has(w)))];
  if (!words.length) return [];
  const scores = index.map(() => 0);
  for (const w of words) {
    const st = stem(w);
    const weights = index.map((e) => wordWeight(e, w, st));
    const found = weights.filter(Boolean).length;
    if (!found) continue;
    const rarity = Math.log(1 + index.length / found);     // a word found in few types says more
    weights.forEach((x, i) => { scores[i] += x * rarity; });
  }
  const ranked = index.map((e, i) => ({ id: e.id, score: scores[i], order: i }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((r) => r.id);
  return Number.isInteger(limit) && limit > 0 ? ranked.slice(0, limit) : ranked;
}

// ---------------------------------------------------------------------------
// 5. Loading
// ---------------------------------------------------------------------------

/**
 * Make a library reader.
 * @param {{ dir?: string, readFile?: (fullPath: string) => string }} [opts]
 *   dir: folder holding the three JSON files (this folder by default).
 *   readFile: returns a file's text; fs.readFileSync(p, 'utf8') by default.
 */
function createLibrary(opts) {
  const o = opts || {};
  const dir = o.dir || __dirname;
  const readFile = o.readFile || ((p) => fs.readFileSync(p, 'utf8'));
  let cache = null;

  function load() {
    if (cache) return cache;
    const parsed = {};
    for (const key of ['contacts', 'advice', 'types']) {
      let raw;
      try { raw = readFile(path.join(dir, FILES[key])); } catch { throw new Error('Scam library: ' + FILES[key] + ': ' + MESSAGES['missing-file'] + '.'); }
      try { parsed[key] = JSON.parse(String(raw).replace(/^\uFEFF/, '')); } catch { throw new Error('Scam library: ' + FILES[key] + ': ' + MESSAGES['not-json'] + '.'); }
    }
    const problems = validateLibrary(parsed);
    if (problems.length) {
      const shown = problems.slice(0, 8).map((p) => p.message).join('; ');
      const more = problems.length > 8 ? '; and ' + (problems.length - 8) + ' more' : '';
      const err = new Error('Scam library failed its checks and was not loaded. ' + shown + more + '.');
      err.problems = problems;
      throw err;
    }
    const types = parsed.types; const advice = parsed.advice; const contacts = parsed.contacts;
    const map = contactMap(contacts);
    const typeById = new Map(types.types.map((t) => [t.id, t]));
    const ordered = [];                                    // picker order: group by group
    for (const g of types.groups) for (const id of g.types) ordered.push(typeById.get(id));
    cache = deepFreeze({
      meta: { schema: { types: types.schema, advice: advice.schema, contacts: contacts.schema }, dated: { types: types.dated, advice: advice.dated, contacts: contacts.dated }, typeCount: ordered.length, adviceCount: advice.items.length },
      types, advice, contacts, ordered,
    });
    cache = Object.assign(Object.create(null), cache, {
      typeById,
      adviceById: new Map(advice.items.map((a) => [a.id, a])),
      trickById: new Map(types.tricks.map((t) => [t.id, t])),
      contactById: new Map(contacts.contacts.map((c) => [c.id, c])),
      map,
      index: buildSearchIndex(ordered, map),
    });
    return cache;
  }

  const api = {
    /** Read and check the three files (once). Throws, naming the file and field, if anything is wrong. */
    load() { load(); return api.getMeta(); },
    /** { schema, dated, typeCount, adviceCount } */
    getMeta() { return load().meta; },
    /** Picker groups in order: [{ id, title, ask, types: [type id, ...] }] */
    getGroups() { return load().types.groups; },
    /** One scam type by id, or null. Text still holds {placeholders}: pass it through fill(). */
    getType(id) { return load().typeById.get(id) || null; },
    /** Every scam type, in picker order. */
    listTypes() { return load().ordered; },
    /** Type ids that match the words, best first. An empty search gives []. */
    searchTypes(text, limit) { return isStr(text) ? searchIndex(load().index, text, limit) : []; },
    /** One advice item by id, or null. */
    getAdvice(id) { return load().adviceById.get(id) || null; },
    /** Every advice item, in file order. */
    listAdvice() { return load().advice.items; },
    /** The advice for a type's report: the type's own items in order, then the "always" items (recovery-scam warning). [] for an unknown type. */
    getAdviceForType(typeId) {
      const lib = load(); const t = lib.typeById.get(typeId);
      if (!t) return [];
      const ids = t.advice.concat(lib.advice.report_always.filter((id) => !t.advice.includes(id)));
      return ids.map((id) => lib.adviceById.get(id));
    },
    /** Advice ids printed on every report by default. */
    getReportAlways() { return load().advice.report_always; },
    getTricks() { return load().types.tricks; },
    getTrick(id) { return load().trickById.get(id) || null; },
    /** { case_tags, optional_case_tags, case_rules, not_on_list } */
    getCaseTags() {
      const t = load().types;
      return { case_tags: t.case_tags, optional_case_tags: t.optional_case_tags, case_rules: t.case_rules, not_on_list: t.not_on_list };
    },
    getPcTraceLevels() { return load().types.pc_trace_levels; },
    getRemoteAccessRule() { return load().types.remote_access_rule; },
    /** The contacts list: [{ id, label, value, kind, note, checked }] */
    getContacts() { return load().contacts.contacts; },
    getContact(id) { return load().contactById.get(id) || null; },
    /** { intro, wallet_card, home_card, rules }. There is never a phrase in it. */
    getSafePhrase() { return load().advice.safe_phrase; },
    getTopTen() { return load().advice.top_ten; },
    getReadAloud() { return load().advice.read_aloud; },
    getFirstHour() { return load().advice.first_hour; },
    getTopics() { return load().advice.topics; },
    getEvidenceLevels() { return load().advice.evidence_levels; },
    /** fill() with this library's contacts unless others are given. */
    fill(text, contacts) { return fillWith(text, contacts === undefined ? load().map : contactMap(contacts)); },
  };
  return api;
}

const defaultLibrary = createLibrary();

module.exports = Object.assign({}, defaultLibrary, {
  createLibrary,
  validateLibrary,
  checkText,
  fill,
  fillDeep,
  placeholdersIn,
  wordCount,
  FILES,
  SCHEMAS,
  LIMITS,
  ID_RE,
  CONTACT_ID_RE,
  CONTACT_KINDS,
  EVIDENCE_LEVELS,
  AUDIENCES,
  PC_TRACE_LEVELS,
  CHECK_SECTIONS,
});
