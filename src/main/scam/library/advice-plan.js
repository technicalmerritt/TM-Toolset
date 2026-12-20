'use strict';

// Report advice builder for the Scam recovery tab.
//
// buildPlan({ typeId, answers, findings }) returns everything the customer
// report needs from the library side, as plain data (no HTML):
//   youToldUs        one short paragraph built from the interview answers
//   whatToDoNow      the steps, most urgent first, never more than seven
//   generalInformation  one fixed line for under the steps: general information, not legal or financial advice
//   bankReminder     the "Worried about your bank account?" box, when no step already says ring the bank
//   warning          the recovery-scam warning, on every report
//   alsoForThisScam  steps that belong to this kind of scam and are not already covered above
//   howItWorks, howToSpot, nextTime   from the scam type
//   safePhrase       the two family safe phrase cards (from safe-phrase.js)
//   bankPoliceFacts  the labels for the optional "facts for your bank or the police" page
//
// HOW TO CHANGE THE WORDING
// Everything a customer reads is in the tables below, one line per sentence:
//   TOLD_US_*        the "You told us" sentences
//   STEP_RULES       the "What to do now" steps: when each one shows, its order, its words
//   REINSTALL_REASONS, GENERIC_TYPE, FACTS_PAGE and the few constants beside them
// FACTS is the list of yes/no questions the step rules ask about a job.
// Phone numbers and web addresses are never typed here. Write the contact's
// {placeholder} from contacts.json, such as {bank_159}; the tests fail on a raw
// number.
//
// Rules the owner and the review settled, which the tests hold this file to:
//   - Plain UK English, calm, facts not blame ("you rang a number shown in the
//     results", never "you fell for").
//   - Never call a named company a fraudster. Being misled is still something
//     the customer can report.
//   - Bank: ring 159. Card: chargeback, and Section 75 only for a credit card
//     and more than 100 pounds. Bank transfer: ask at once whether it can be
//     reimbursed; never a promise.
//   - "Nobody needs to connect to your computer" always carries the exception
//     for the shop's own support.
//   - The recovery-scam warning is on every report.
//
// Pure: no I/O, no clock, no randomness. The library is passed in or the
// shipped one is used; the same input always gives the same plan. Nothing in
// here logs, and `problems` names fields only, never what was typed in them.

const defaultLibrary = require('./library');
const { buildSafePhrase } = require('./safe-phrase');

const SCHEMA = 'tm-scam-plan/1';
const NOT_ON_LIST = 'not-on-list';   // what the tab passes as typeId for the "Not on the list" choice
const MAX_STEPS = 7;                 // the "Also" line counts as one of the seven
const STEP_WORD_LIMIT = 60;
const SIM_SWAP_TYPE = 'sim-swap-number-porting';
// On every report, under "What to do now": the advice is information, not legal or financial advice.
const GENERAL_INFORMATION = 'This page is general information from us, not legal or financial advice. '
  + 'Your bank, your card company and Citizens Advice can tell you where you stand.';

// ---------------------------------------------------------------------------
// 1. The answers the tab may pass in
// ---------------------------------------------------------------------------
// pretendedToBe, channel, paymentMethod and lossBand use the ids of the case
// tags in scam-types.json, so the same answers feed the case record.

const CONNECTED = Object.freeze(['yes', 'no', 'not-sure']);
const SEEN = Object.freeze(['card-number', 'bank-login', 'code', 'email-open', 'photo-id']);
const WORK_USE = Object.freeze(['employer', 'own-business', 'yes']);   // 'yes' = used for work, not known which
const REINSTALL_ADVICE = Object.freeze(['recommend', 'offer', 'none']);
const NO_METHOD = Object.freeze(['none', 'not-known']);      // payment_method ids that are not a way of paying
const NO_LOSS = Object.freeze(['none', 'not-said']);

const isStr = (v) => typeof v === 'string';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const wordCount = (s) => String(s).trim().split(/\s+/).filter(Boolean).length;
const upperFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// A company name the technician typed, such as "HP". It is printed in the
// customer's own report, so it is kept short and plain: letters, digits,
// spaces and & ' - only. Anything else (a web address, a phone number) is
// dropped and the plan falls back to the general wording.
// It is the one thing a person types that reaches the customer's page, so it
// is also refused when it could carry a phone number in pieces (more than
// three digits in all), a web address in words ("www", "dot") or an accusation
// ("Example Ltd who are fraudsters"): we never call a named company a fraudster.
const NAME_WEB_RE = /(?:^|[^a-z])(?:www|dot|point|http|https|at)(?:[^a-z]|$)|(?:^|[^a-z])(?:com|net|org)$/i;
const NAME_ACCUSES_RE = /fraud|scam|crook|crim|thie[fv]|cheat|liar|rogue|swindl|robber|con\s?m[ae]n|cowboy|bogus|fake|dodgy|illegal/i;
const NAME_VERB_RE = /(?:^|[^a-z])(?:ring|call|phone|text|dial|tel|telephone|whatsapp|email|visit|pay|send)(?:[^a-z]|$)/i;
const NAME_MAX_WORDS = 4;
function cleanName(v) {
  if (!isStr(v)) return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!/^[A-Za-z][A-Za-z0-9 &'-]{0,29}$/.test(s)) return null;
  if (/\d{3,}/.test(s) || s.replace(/\D/g, '').length > 3) return null;
  if (s.split(' ').length > NAME_MAX_WORDS) return null;
  if (NAME_WEB_RE.test(s) || NAME_ACCUSES_RE.test(s) || NAME_VERB_RE.test(s)) return null;
  return s;
}

function tagIds(lib, key) {
  const tag = lib.getCaseTags().case_tags[key];
  return tag && Array.isArray(tag.values) ? tag.values.map((v) => v.id) : [];
}

// Unknown or badly shaped answers are left out, never guessed at. Their field
// names (never their values) go into `problems`.
function readAnswers(raw, lib, problems) {
  // Only what was put on the answers object itself is read: nothing inherited.
  const given = isObj(raw) ? raw : {};
  const src = {};
  for (const k of Object.keys(given)) if (k !== '__proto__') src[k] = given[k];
  if (raw !== undefined && raw !== null && !isObj(raw)) problems.push('answers');
  const oneOf = (field, allowed) => {
    const v = src[field];
    if (v === undefined || v === null || v === '') return null;
    if (isStr(v) && allowed.includes(v)) return v;
    problems.push('answers.' + field);
    return null;
  };
  const manyOf = (field, allowed) => {
    const v = src[field];
    if (v === undefined || v === null) return null;
    const list = Array.isArray(v) ? v : [v];
    const out = [];
    let bad = false;
    for (const x of list) {
      if (isStr(x) && allowed.includes(x)) { if (!out.includes(x)) out.push(x); } else bad = true;
    }
    if (bad) problems.push('answers.' + field);
    return out;
  };
  const yesNo = (field) => {
    const v = src[field];
    if (v === undefined || v === null) return null;
    if (v === true || v === false) return v;
    problems.push('answers.' + field);
    return null;
  };

  let work = null;
  if (src.workUse === true) work = 'yes';
  else if (src.workUse === false) work = 'no';
  else work = oneOf('workUse', WORK_USE.concat('no'));

  let name = null;
  if (own(src, 'pretendedName') && src.pretendedName !== null && src.pretendedName !== undefined && src.pretendedName !== '') {
    name = cleanName(src.pretendedName);
    if (!name) problems.push('answers.pretendedName');
  }

  // How it was paid. "None" and "not known" mean nothing beside a real method,
  // and plain "card" adds nothing beside "credit card" or "debit card", so
  // those are dropped. When the way of paying and the loss band still disagree
  // ("no money was paid" with a loss, or a payment with "no money was lost"),
  // the loss band is left off the page and 'answers.lossBand' is raised so the
  // technician is asked again.
  let paid = manyOf('paymentMethod', tagIds(lib, 'payment_method')) || [];
  const real = paid.filter((p) => !NO_METHOD.includes(p));
  if (real.length) paid = real;
  else if (paid.length > 1) paid = [paid[0]];
  if (paid.includes('card') && (paid.includes('credit-card') || paid.includes('debit-card'))) paid = paid.filter((p) => p !== 'card');
  let lossBand = oneOf('lossBand', tagIds(lib, 'loss_band'));
  const moneyWent = paid.some((p) => !NO_METHOD.includes(p) && p !== 'recurring-card');
  if ((lossBand === 'none' && moneyWent) || (paid.includes('none') && lossBand && !NO_LOSS.includes(lossBand))) {
    problems.push('answers.lossBand');
    lossBand = null;
    if (paid.includes('none')) paid = [];
  }
  return {
    pretendedToBe: oneOf('pretendedToBe', tagIds(lib, 'pretended_to_be')),
    pretendedName: name,
    channel: oneOf('channel', tagIds(lib, 'channel')),
    connected: oneOf('connected', CONNECTED),
    paid,                                                    // payment_method ids, the main one first
    lossBand,
    seen: manyOf('seen', SEEN),                              // null = the question was not answered
    phone: yesNo('phoneInvolved'),
    work,                                                    // 'employer' | 'own-business' | 'yes' | 'no' | null
  };
}

function readFindings(raw, problems) {
  const src = isObj(raw) ? raw : {};
  if (raw !== undefined && raw !== null && !isObj(raw)) problems.push('findings');
  const flag = (field) => {
    const v = src[field];
    if (v === undefined || v === null || v === false || v === 0) return false;
    if (v === true || (typeof v === 'number' && Number.isFinite(v) && v > 0)) return true;
    problems.push('findings.' + field);
    return false;
  };
  let reinstall = 'none';
  const r = src.reinstallAdvice;
  if (r === 'recommend' || r === 'offer') reinstall = r;
  else if (!(r === undefined || r === null || r === 'none' || r === 'no-reason-found')) problems.push('findings.reinstallAdvice');
  const reasons = [];
  if (Array.isArray(src.reinstallReasons)) {
    for (const id of src.reinstallReasons) {
      if (isStr(id) && own(REINSTALL_REASONS, id)) { if (!reasons.includes(id)) reasons.push(id); } else if (!problems.includes('findings.reinstallReasons')) problems.push('findings.reinstallReasons');
    }
  } else if (src.reinstallReasons !== undefined && src.reinstallReasons !== null) problems.push('findings.reinstallReasons');
  return {
    remoteToolFound: flag('remoteToolFound'),
    sessionsWithNobodyThere: flag('sessionsWithNobodyThere'),
    emailWasOpen: flag('emailWasOpen'),
    savedPasswords: flag('savedPasswords'),          // true, or a count above 0
    paymentPageSeen: flag('paymentPageSeen'),
    bankSiteSeen: flag('bankSiteSeen'),
    reinstall,
    reinstallReasons: reasons,
  };
}

// ---------------------------------------------------------------------------
// 2. "You told us"
// ---------------------------------------------------------------------------
// What the customer said, in their order, as plain facts. No blame, no guess
// at what they should have done. A sentence is left out when its question was
// not answered.

const TOLD_US_STARTED = Object.freeze({
  'search-result': 'You searched online and rang a number, or used a website, shown in the results.',
  popup: 'A warning appeared on your screen.',
  'cold-call': 'Someone rang you.',
  text: 'A text message arrived.',
  email: 'An email arrived.',
  'messaging-app': 'A message arrived in WhatsApp or another chat app.',
  'social-media': 'It began on a social media or dating website.',
  post: 'A letter or leaflet arrived.',
  doorstep: 'Someone came to you in person.',
  'qr-code': 'You scanned a QR code.',
  other: 'It began in some other way.',
});

// [ without a name, with the name the technician typed (or null when a name would not fit) ]
const NAMED = 'They said they were from [name].';
const TOLD_US_WHO = Object.freeze({
  'tech-company': ['They said they were from a well-known technology company.', NAMED],
  'device-maker': ['They said they were the helpline for the maker of your printer or computer.', NAMED],
  'broadband-or-phone': ['They said they were from your broadband or phone company.', NAMED],
  retailer: ['They said they were from a shop or subscription service.', NAMED],
  'security-software': ['They said they were from an antivirus or computer protection company.', NAMED],
  bank: ['They said they were from your bank or card company.', NAMED],
  'police-or-fraud-team': ['They said they were from the police or a fraud team.', NAMED],
  government: ['They said they were from a government office or another official body.', NAMED],
  'delivery-company': ['They said they were from a parcel delivery company.', NAMED],
  'energy-or-utility': ['They said they were from an energy or water company.', NAMED],
  'family-or-friend': ['They said they were a relative or a friend.', null],
  'romantic-partner': ['It was someone you had met online.', null],
  'investment-firm': ['They said they were from an investment firm.', NAMED],
  'recovery-firm': ['They said they could get back money you had lost.', NAMED],
  'seller-or-buyer': ['It was someone buying or selling something.', null],
  'boss-or-supplier': ['They said they were your boss, a supplier or another business contact.', NAMED],
  'charity-or-trader': ['They said they were a charity collector or a tradesperson.', NAMED],
  other: [null, NAMED],
});

const TOLD_US_CONNECTED = Object.freeze({
  yes: 'They connected to this computer, or something was installed at their request.',
  no: 'Nobody connected to this computer and nothing was installed for them.',
  'not-sure': 'You are not sure whether they connected to this computer or installed anything.',
});

const TOLD_US_PAID = Object.freeze({
  none: 'No money was paid.',
  'debit-card': 'You paid by debit card.',
  'credit-card': 'You paid by credit card.',
  card: 'You paid by card.',
  'bank-transfer': 'Money left your account by bank transfer.',     // not "you paid": the caller may have moved it
  'recurring-card': 'A repeating card payment or Direct Debit was set up.',
  cash: 'Cash or valuables were handed over or posted.',
  'gift-cards': 'You paid with gift cards.',
  crypto: 'You paid in cryptocurrency.',
  'paypal-or-wallet': 'You paid through PayPal or a phone wallet.',
  'not-known': 'You are not sure how the money was paid.',
});

const TOLD_US_LOSS = Object.freeze({
  none: 'No money was lost.',
  'under-100': 'The amount was under 100 pounds.',
  '100-to-500': 'The amount was between 100 and 500 pounds.',
  '500-to-5000': 'The amount was between 500 and 5,000 pounds.',
  'over-5000': 'The amount was more than 5,000 pounds.',
});

const TOLD_US_SEEN = Object.freeze({
  'card-number': 'your card number',
  'bank-login': 'your bank log-in',
  code: 'a code sent to your phone',
  'photo-id': 'a photo of your ID',
});
const TOLD_US_SEEN_LIST = 'They saw or were given [list].';
const TOLD_US_SEEN_NOTHING = 'They did not see or get a card number, a bank log-in, a code or photo ID.';
const TOLD_US_NO_BANK_LOGIN = 'You did not give bank log-in details.';
const TOLD_US_EMAIL_OPEN = 'Your email was open at the time.';

// The tick box means a phone or tablet was used as a device (an app, a shared
// screen, a code), not that a phone rang. "No" adds no fact, so it prints nothing.
const TOLD_US_PHONE = Object.freeze({
  true: 'A phone or tablet was used as well: something was installed on it, its screen was shared, or a code came to it.',
  false: null,
});
const TOLD_US_BOTH_CARDS = 'You paid by credit card and by debit card.';

const TOLD_US_WORK = Object.freeze({
  employer: 'This computer is also used for work.',
  'own-business': 'This computer is used for your own business.',
  yes: 'This computer is used for work or a business.',
});

function listPhrase(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

function buildToldUs(a, typeInfo) {
  const out = [];
  const add = (id, text) => { if (text) out.push({ id, text }); };

  const channel = a.channel || typeInfo.channel;
  add('started', channel ? TOLD_US_STARTED[channel] : null);

  const who = a.pretendedToBe || (a.pretendedName ? 'other' : null);
  if (who && own(TOLD_US_WHO, who)) {
    const [plain, named] = TOLD_US_WHO[who];
    add('who', a.pretendedName && named ? named.replace('[name]', a.pretendedName) : plain);
  }

  add('connected', a.connected ? TOLD_US_CONNECTED[a.connected] : null);

  const bothCards = a.paid.includes('credit-card') && a.paid.includes('debit-card');
  for (const id of a.paid) {
    if (bothCards && id === 'debit-card') continue;
    if (bothCards && id === 'credit-card') add('paid-cards', TOLD_US_BOTH_CARDS); else add('paid-' + id, TOLD_US_PAID[id]);
  }
  const saidNoMoney = a.paid.includes('none');
  if (a.lossBand && !(a.lossBand === 'none' && saidNoMoney)) add('loss', TOLD_US_LOSS[a.lossBand]);

  if (a.seen) {
    const things = SEEN.filter((id) => a.seen.includes(id) && own(TOLD_US_SEEN, id)).map((id) => TOLD_US_SEEN[id]);
    if (things.length) add('seen', TOLD_US_SEEN_LIST.replace('[list]', listPhrase(things)));
    else add('seen', TOLD_US_SEEN_NOTHING);
    if (things.length && !a.seen.includes('bank-login')) add('no-bank-login', TOLD_US_NO_BANK_LOGIN);
    if (a.seen.includes('email-open')) add('email-open', TOLD_US_EMAIL_OPEN);
  }

  if (a.phone !== null) add('phone', TOLD_US_PHONE[String(a.phone)]);
  if (a.work && own(TOLD_US_WORK, a.work)) add('work', TOLD_US_WORK[a.work]);

  return { text: out.map((s) => s.text).join(' '), sentences: out };
}

// ---------------------------------------------------------------------------
// 3. The facts the step rules ask about
// ---------------------------------------------------------------------------
// Each line is one yes/no question about this job. `a` is the answers, `f` the
// findings summary from the PC check, `t` what the scam type says, and `is`
// the facts already worked out above the line.

const CARD_KINDS = ['debit-card', 'credit-card', 'card'];
const OVER_100 = ['100-to-500', '500-to-5000', 'over-5000'];
const NOT_MISLED_BY = ['nobody', 'not-known'];

const FACTS = [
  // How the money went.
  ['paidOnCard', ({ a }) => a.paid.some((p) => CARD_KINDS.includes(p))],
  ['repeatingPayment', ({ a }) => a.paid.includes('recurring-card')],
  ['paidCard', ({ is }) => is.paidOnCard || is.repeatingPayment],
  ['creditCard', ({ a }) => a.paid.includes('credit-card')],
  ['cardKindNotKnown', ({ a }) => a.paid.includes('card') && !a.paid.includes('credit-card')],
  ['over100', ({ a }) => OVER_100.includes(a.lossBand)],
  ['amountNotKnown', ({ a }) => a.lossBand === null || a.lossBand === 'not-said'],
  // Section 75 covers a credit-card purchase of more than 100 pounds. Say it plainly when both are known, as an "if" when one is not.
  ['section75', ({ is }) => is.creditCard && is.over100],
  ['section75Maybe', ({ is }) => !is.section75 && ((is.creditCard && is.amountNotKnown) || (is.cardKindNotKnown && (is.over100 || is.amountNotKnown)))],
  // A repeating payment with no card named may be a Direct Debit, which the bank cancels.
  ['directDebitPossible', ({ is }) => is.repeatingPayment && !is.paidOnCard],
  ['bankTransfer', ({ a }) => a.paid.includes('bank-transfer')],
  ['giftCards', ({ a }) => a.paid.includes('gift-cards')],
  ['crypto', ({ a }) => a.paid.includes('crypto')],
  ['cashHandedOver', ({ a }) => a.paid.includes('cash')],
  ['walletPaid', ({ a }) => a.paid.includes('paypal-or-wallet')],

  // What they saw or got.
  ['cardNumberSeen', ({ a }) => !!a.seen && a.seen.includes('card-number')],
  ['bankLoginSeen', ({ a }) => !!a.seen && a.seen.includes('bank-login')],
  ['codeSeen', ({ a }) => !!a.seen && a.seen.includes('code')],
  ['photoIdSeen', ({ a }) => !!a.seen && a.seen.includes('photo-id')],
  ['emailOpen', ({ a, f }) => (!!a.seen && a.seen.includes('email-open')) || f.emailWasOpen],
  ['bankSiteSeen', ({ f }) => f.bankSiteSeen],
  ['paymentPageSeen', ({ f }) => f.paymentPageSeen],
  ['savedPasswords', ({ f }) => f.savedPasswords],

  // What to tell the bank. Exactly one of these four is true when bank details are at risk.
  ['bankLoginAndCode', ({ is }) => is.bankLoginSeen && is.codeSeen],
  ['bankLoginOnly', ({ is }) => is.bankLoginSeen && !is.codeSeen],
  ['bankCodeOnly', ({ is }) => is.codeSeen && !is.bankLoginSeen],
  ['bankSiteOnly', ({ is }) => is.bankSiteSeen && !is.bankLoginSeen && !is.codeSeen],
  ['bankDetailsAtRisk', ({ is }) => is.bankLoginSeen || is.codeSeen || is.bankSiteSeen],
  ['cashNotTransfer', ({ is }) => is.cashHandedOver && !is.bankTransfer],
  ['needsBank', ({ is }) => is.bankDetailsAtRisk || is.bankTransfer || is.cashHandedOver],

  // The card.
  ['cardNumberExposed', ({ is }) => is.cardNumberSeen || is.paymentPageSeen],
  ['cardSeenNotPaid', ({ is }) => is.cardNumberSeen && !is.paidCard],
  ['paymentPageOnly', ({ is }) => is.paymentPageSeen && !is.paidCard && !is.cardNumberSeen],

  // Passwords.
  ['connectedOrNotSure', ({ a }) => a.connected === 'yes' || a.connected === 'not-sure'],
  ['passwordsAtRisk', ({ f, is }) => is.connectedOrNotSure || f.remoteToolFound || is.savedPasswords || is.bankLoginSeen],
  ['passwordsNotEmail', ({ is }) => is.passwordsAtRisk && !is.emailOpen],

  // The computer.
  ['reinstallRecommended', ({ f }) => f.reinstall === 'recommend'],
  ['reinstallOffered', ({ f }) => f.reinstall === 'offer'],

  // Phone, ID, work.
  ['phoneInvolved', ({ a }) => a.phone === true],
  // The mobile number itself is at risk when a code was seen or read out, or the scam is a SIM swap.
  ['numberAtRisk', ({ t, is }) => is.codeSeen || t.simSwap],
  ['workEmployer', ({ a }) => a.work === 'employer'],
  ['workOwnBusiness', ({ a }) => a.work === 'own-business'],
  ['workNotKnownWhich', ({ a }) => a.work === 'yes'],

  // Reporting.
  // "Misled about who you were dealing with" fits when they claimed to be somebody. A threat from nobody in particular does not.
  ['misled', ({ a, t }) => { const who = a.pretendedToBe || (a.pretendedName ? 'other' : t.pretended); return !!who && !NOT_MISLED_BY.includes(who); }],
  // The Citizens Advice consumer helpline is named where the scam type names it, and for a card payment to a type we do not know.
  // Some types may be a lawful business (a costly support plan, a copycat website), or the customer was not misled
  // about who they paid (a seller, a doorstep trader). There the report must not state "you were misled" as a fact.
  ['misledMaybe', ({ t }) => t.misled === 'maybe'],
  ['misledSure', ({ is }) => is.misled && !is.misledMaybe],
  ['notMisled', ({ is }) => !is.misled && !is.misledMaybe],
  ['consumerMatter', ({ t, is }) => t.namesCitizensAdvice || (!t.known && (is.paidCard || is.walletPaid))],
  ['always', () => true],
].map((row) => Object.freeze(row));
Object.freeze(FACTS);

function workOutFacts(a, f, t) {
  const is = {};
  for (const [name, test] of FACTS) is[name] = !!test({ a, f, t, is });
  return is;
}

// ---------------------------------------------------------------------------
// 4. "What to do now": the step rules
// ---------------------------------------------------------------------------
// One row per step.
//   rank       order on the page: lowest first, so the most urgent is at the top
//   when       the fact that makes the step show
//   title      the heading
//   number     the contact printed large beside the step (a contact id), if any
//   reference  true leaves a line for the reference the customer is given
//   pinned     true keeps the step as a full step when the list has to be shortened
//   mergeFirst true makes the step one of the first to go into the "Also" line
//   body       the sentences, in order. A plain string is always printed.
//              ['fact', 'sentence'] is printed only when that fact is true
//              ('!fact' means when it is not). Keep a body to about 60 words.
//   also       the short form used in the final "Also" line when more than
//              seven steps apply. Start with a verb; no full stop.
//
// [because] in a body is replaced by the reasons for reinstalling Windows.

const STEP_RULES = [
  {
    id: 'bank-now', rank: 10, when: 'needsBank',
    title: 'Ring your bank now',
    number: 'bank_159', reference: true,
    body: [
      ['!cashNotTransfer', 'From a different phone, ring {bank_159} or the number on your card.'],
      // The card may be what was handed over, so do not send them to read a number off it.
      ['cashNotTransfer', 'From a different phone, ring {bank_159} or the number on a bank statement.'],
      ['bankLoginAndCode', 'Say that someone may have seen your bank log-in and a code sent to your phone.'],
      ['bankLoginOnly', 'Say that someone you do not trust may have seen your bank log-in.'],
      ['bankCodeOnly', 'Say that a code sent to your phone was seen or read out.'],
      ['bankSiteOnly', 'Say that your bank\'s website was open while someone else controlled this computer.'],
      ['bankDetailsAtRisk', 'Ask them to check every account for new payees and payments you did not make.'],
      ['bankTransfer', 'Ask if the money can be reimbursed. It often can, but not automatically, so ring today.'],
      ['cashNotTransfer', 'Tell them what was handed over or posted.'],
    ],
    also: 'ring your bank on {bank_159}',
  },
  {
    id: 'card-dispute', rank: 20, when: 'paidCard',
    title: 'Ring your card company today',
    reference: true,
    body: [
      'Use the number on the back of your card.',
      ['misledSure', 'Say you were misled about who you were paying.'],
      ['!misledSure', 'Say what you were told and what you paid for.'],
      'Ask them to dispute the payment (a \'chargeback\') and block further payments to that company.',
      ['section75', 'As it was a credit card and over 100 pounds, also ask about Section 75.'],
      ['section75Maybe', 'If it was a credit card and over 100 pounds, also ask about Section 75.'],
      ['directDebitPossible', 'If it is a Direct Debit, ask your bank to cancel it.'],
      ['cardNumberExposed', 'Ask for a new card, as they have the number.'],
    ],
    also: 'ask your card company to dispute the payment',
  },
  {
    id: 'card-seen', rank: 20, when: 'cardSeenNotPaid',
    title: 'Ring your card company today',
    reference: true,
    body: [
      'Use the number on the back of your card.',
      'Say that someone you do not trust has your card number.',
      'Ask them to cancel the card, send a new one and check for payments you did not make.',
      'Most banking apps let you freeze the card while you wait.',
    ],
    also: 'ask your card company for a new card',
  },
  {
    id: 'wallet-dispute', rank: 22, when: 'walletPaid', mergeFirst: true,
    title: 'Ask the payment service to dispute it',
    reference: true,
    body: [
      'If you paid through PayPal, open a dispute in your PayPal account. Go there yourself, not through a link.',
      'If you paid with Apple Pay or Google Pay, the money came from a card. Ring that card company on the number on the card and ask them to dispute the payment (a \'chargeback\').',
    ],
    also: 'ask PayPal or your card company to dispute the payment',
  },
  {
    id: 'card-check', rank: 25, when: 'paymentPageOnly',
    title: 'Check your card and bank statements',
    body: [
      'A payment page was opened on this computer while they were connected.',
      'Look for payments you do not recognise, today and over the next few weeks.',
      'If you typed in a card number, ring your card company on the number on the back of the card.',
    ],
    also: 'check your statements for payments you do not recognise',
  },
  {
    id: 'gift-cards', rank: 30, when: 'giftCards', mergeFirst: true,
    title: 'Ring the company named on the gift cards',
    reference: true,
    body: [
      'Use the number on the back of each card, today.',
      'Say the cards were bought because of a scam, and ask whether any money left on them can be frozen.',
      'Keep the cards and the receipts: they are evidence.',
      'Money spent from a gift card is hard to get back, but ask.',
    ],
    also: 'ring the gift card company and keep the cards',
  },
  {
    id: 'cash-police', rank: 35, when: 'cashHandedOver',
    title: 'Tell the police what was handed over',
    number: 'police_101', reference: true,
    body: [
      'If cash, a bank card or valuables were collected from you or posted, ring the police on {police_101}.',
      'If a collection is still planned, or someone is at your door, ring {emergency_999}.',
      'Keep any packaging, notes and phone numbers.',
      'Do not hand over anything more.',
    ],
    also: 'tell the police on {police_101} what was handed over',
  },
  {
    id: 'crypto', rank: 40, when: 'crypto', mergeFirst: true,
    title: 'Keep a record of the cryptocurrency payment',
    body: [
      'Write down the wallet address, the date, the amount and the website or app you used, and give them to Report Fraud.',
      'If you bought it with your card or bank account, tell your bank today.',
      'Cryptocurrency is very hard to get back.',
      'Be wary of anyone who offers to recover it: nobody genuine charges up front.',
    ],
    also: 'keep the cryptocurrency payment details for Report Fraud',
  },
  {
    id: 'email-password', rank: 50, when: 'emailOpen', pinned: true,
    title: 'Change your email password first',
    body: [
      'Do it from your phone or another computer, not this one.',
      'Then your banking password, then anything else that was open.',
      'Choose \'sign out everywhere\' where offered.',
      'Turn on 2-step verification (a second check when you sign in).',
      'Ask us to check your email is not being copied to someone else.',
      ['savedPasswords', 'Change the passwords saved in this computer\'s browser too.'],
    ],
    also: 'change your email password from another device',
  },
  {
    id: 'passwords', rank: 50, when: 'passwordsNotEmail', pinned: true,
    title: 'Change your passwords from another device',
    body: [
      'Use your phone or another computer, not this one.',
      'Start with your email, then your bank, then anything else you opened while they were connected.',
      'Choose \'sign out everywhere\' where it is offered, and turn on 2-step verification (a second check when you sign in).',
      ['savedPasswords', 'Change the passwords saved in this computer\'s browser too.'],
    ],
    also: 'change your passwords from another device, email first',
  },
  {
    id: 'work-it', rank: 60, when: 'workEmployer',
    title: 'Tell your employer\'s IT support today',
    body: [
      'This computer is used for work, so your employer needs to know before you use it for work again.',
      'Tell them what the person could have seen.',
      'They may want to change work passwords and check work accounts.',
      'Show them this report, and ask them before anything is reinstalled.',
    ],
    also: 'tell your employer\'s IT support',
  },
  {
    id: 'business-breach', rank: 60, when: 'workOwnBusiness',
    title: 'Your business: check whether personal data was exposed',
    body: [
      'If details about your customers or staff could have been seen, this may be a personal data breach.',
      'Where it is likely to put those people at risk, a business must tell the Information Commissioner\'s Office, normally within 72 hours of finding out.',
      'Its website, {ico_web}, explains how.',
      'Write down what was on this computer and what you have done.',
    ],
    also: 'check whether your business must report a data breach',
  },
  {
    id: 'work-check', rank: 60, when: 'workNotKnownWhich',
    title: 'Used for work? Tell the right people today',
    body: [
      'If this computer belongs to an employer, or holds work accounts, tell their IT support before you use it for work again.',
      'If it is your own business and details of customers or staff could have been seen, you may need to tell the Information Commissioner\'s Office, normally within 72 hours.',
    ],
    also: 'tell your employer, or check your duties as a business',
  },
  {
    id: 'reinstall', rank: 70, when: 'reinstallRecommended', pinned: true,
    title: 'Let us reinstall Windows',
    body: [
      'We recommend it for this computer[because].',
      'We keep your documents and photos.',
      'Until then, do not use this computer for banking, shopping or email.',
    ],
    also: 'let us reinstall Windows, which we recommend',
  },
  {
    id: 'reinstall-offer', rank: 75, when: 'reinstallOffered',
    title: 'Ask us about reinstalling Windows',
    body: [
      'It is your choice, not our recommendation.',
      'We offer it[because].',
      'A fresh copy of Windows removes anything a check could have missed, and we keep your documents and photos.',
    ],
    also: 'ask us about reinstalling Windows',
  },
  {
    id: 'phone-number', rank: 80, when: 'numberAtRisk',
    title: 'Protect your mobile number',
    body: [
      'Ring your mobile network, using the number on your bill.',
      'Ask for a PIN or password on your account, so that nobody can move your number to another SIM.',
      'Ask them to check that call forwarding is switched off.',
      'If your phone shows \'No service\' where it normally works, ring them from another phone at once.',
    ],
    also: 'ask your mobile network for an account PIN',
  },
  {
    id: 'phone-device', rank: 85, when: 'phoneInvolved',
    title: 'Have the phone or tablet checked too',
    body: [
      'If you installed an app or shared the screen on a phone or tablet because they asked, do not use it for banking until it has been checked.',
      'Remove the app if you can find it, or bring the device to us and we will look at it with you.',
    ],
    also: 'have the phone or tablet checked',
  },
  {
    id: 'photo-id', rank: 90, when: 'photoIdSeen',
    title: 'Protect your identity',
    body: [
      'Someone with a copy of your photo ID may try to borrow money in your name.',
      'Cifas Protective Registration flags your details so that lenders make extra checks.',
      'There is a fee, it lasts two years, and you apply at {cifas_web}.',
      'It can slow down your own applications.',
      'Check your credit report for anything you did not open.',
    ],
    also: 'look at Cifas Protective Registration at {cifas_web}',
  },
  {
    id: 'report', rank: 100, when: 'always', pinned: true,
    title: 'Report what happened',
    number: 'report_fraud_phone', reference: true,
    body: [
      ['misledSure', 'You were misled about who you were dealing with, and you can report that.'],
      ['misledMaybe', 'If you were misled about who they were or what you were paying for, you can report that.'],
      ['notMisled', 'You can report this, whether or not any money was lost.'],
      'Ring Report Fraud on {report_fraud_phone} or go to {report_fraud_web}.',
      'In Scotland, ring Police Scotland on {police_101}.',
      ['consumerMatter', 'Also tell the Citizens Advice consumer helpline on {citizens_advice_phone}, which passes cases to Trading Standards.'],
    ],
    also: 'report it to Report Fraud on {report_fraud_phone}',
  },
];

// Frozen all the way down: step text reaches every later report, so no other code may change it.
for (const rule of STEP_RULES) { for (const line of rule.body) Object.freeze(line); Object.freeze(rule.body); Object.freeze(rule); }
Object.freeze(STEP_RULES);

const ALSO_STEP = Object.freeze({ id: 'also', title: 'Also' });

// Why Windows should be reinstalled, in the customer's words. The ids are the
// reason ids of the PC check (REINSTALL_REASONS in the engine's schema.js).
// Each one finishes the sentence "We recommend it for this computer, because ...",
// and must still read well after "We offer it, because ...".
const REINSTALL_REASONS = Object.freeze({
  'unattended-sessions-outside-call': 'someone connected again when nobody was at the computer',
  'malware-found': 'harmful software was found on it',
  'unidentified-admin-program': 'a program that ran with full control could not be identified',
  'protection-off-and-unknown-program': 'virus protection was switched off while a program we cannot identify ran',
  'deep-persistence': 'a setting was changed in a part of Windows we cannot fully check',
  'logs-cleared': 'some of the records Windows keeps were wiped',
  'repeat-incident': 'a remote-control program has come back after an earlier clean-up',
  'admin-level-remote-control': 'the remote-control program ran with full control of the computer',
  'date-uncertain': 'the date it began is not certain',
  'logs-do-not-reach-back': 'the records on this computer do not go back far enough',
  'profile-not-checked': 'one Windows account was not checked',
  'checks-could-not-run': 'some checks could not be run',
  'customer-wants-certainty': 'you bank or shop on this computer and want to be certain',
});
const REINSTALL_REASONS_SHOWN = 2;   // more than two would push the step past its word limit

function becausePhrase(f) {
  const ids = f.reinstallReasons.slice();
  if (f.sessionsWithNobodyThere && !ids.includes('unattended-sessions-outside-call')) ids.unshift('unattended-sessions-outside-call');
  const reasons = ids.slice(0, REINSTALL_REASONS_SHOWN).map((id) => REINSTALL_REASONS[id]);
  if (!reasons.length) return '';
  if (reasons.length === 1) return ', because ' + reasons[0];
  return ', for two reasons: ' + reasons[0] + ', and ' + reasons[1];
}

function holds(cond, is) {
  if (!isStr(cond)) return false;
  return cond[0] === '!' ? !is[cond.slice(1)] : !!is[cond];
}

function ruleBody(rule, is, vars) {
  const parts = [];
  for (const line of rule.body) {
    if (isStr(line)) parts.push(line);
    else if (holds(line[0], is)) parts.push(line[1]);
  }
  return parts.join(' ').replace(/\[(\w+)\]/g, (whole, key) => (own(vars, key) ? vars[key] : ''));
}

function buildSteps(is, f, lib) {
  const vars = { because: becausePhrase(f) };
  const chosen = STEP_RULES.filter((r) => holds(r.when, is))
    .map((r, i) => ({ r, i }))
    .sort((x, y) => x.r.rank - y.r.rank || x.i - y.i)
    .map((x) => x.r);

  // Never more than seven. The pinned steps (the report, the passwords and a
  // reinstall we recommend: at most three of them apply at once) and the most urgent of the rest
  // stay as full steps; what is left is merged into one last "Also" line.
  let full = chosen;
  let merged = [];
  if (chosen.length > MAX_STEPS) {
    const room = MAX_STEPS - 1;
    const pinned = chosen.filter((r) => r.pinned);
    // The steps marked mergeFirst (gift cards, cryptocurrency, payment service) give way before the others.
    const others = chosen.filter((r) => !r.pinned);
    const inOrder = others.filter((r) => !r.mergeFirst).concat(others.filter((r) => r.mergeFirst));
    const kept = new Set(pinned.concat(inOrder.slice(0, Math.max(0, room - pinned.length))));
    full = chosen.filter((r) => kept.has(r));
    merged = chosen.filter((r) => !kept.has(r));
  }

  const steps = full.map((r) => {
    const step = { id: r.id, title: lib.fill(r.title), body: lib.fill(ruleBody(r, is, vars)) };
    if (r.number) { step.bigNumber = lib.fill('{' + r.number + '}'); step.contactId = r.number; }
    if (r.reference) step.wantsReference = true;
    return step;
  });
  if (merged.length) {
    steps.push({
      id: ALSO_STEP.id,
      title: ALSO_STEP.title,
      body: merged.map((r) => upperFirst(lib.fill(r.also)) + '.').join(' '),
      merged: merged.map((r) => r.id),
    });
  }
  return steps;
}

// The box under the steps on page 1, shown when no step already sends the
// customer to the bank.
const BANK_REMINDER = Object.freeze({
  title: 'Worried about your bank account?',
  number: 'bank_159',
  body: 'Connects you safely to most UK banks.',
});

// ---------------------------------------------------------------------------
// 5. The recovery-scam warning (on every report)
// ---------------------------------------------------------------------------

const WARNING_LEAD = 'Watch out for a second call.';
// Used only if the library has no "always" advice to draw on. The library's own checks make sure it has.
const WARNING_FALLBACK = 'People who have been caught once are often rung again by someone offering to get the money back, for a fee. '
  + 'Nobody genuine charges up front to get your money back. Your bank and the police never do.';

function buildWarning(lib) {
  for (const id of lib.getReportAlways()) {
    const item = lib.getAdvice(id);
    if (item && isStr(item.report) && /up front/i.test(item.report)) {
      return { id: 'recovery-scam', lead: WARNING_LEAD, body: lib.fill(item.report), adviceId: item.id };
    }
  }
  return { id: 'recovery-scam', lead: WARNING_LEAD, body: WARNING_FALLBACK, adviceId: null };
}

// ---------------------------------------------------------------------------
// 6. How it works, how to spot it, next time
// ---------------------------------------------------------------------------

// "Nobody needs to connect to your computer" is only true with the exception
// for support the customer chose, which includes the shop's own. The library
// checks its own wording for this; this is the second check, made on every
// line just before it goes on a report.
const NOBODY_CONNECTS_RE = new RegExp(
  '\\b(?:(?:never|do\\s+not|don\'t)\\s+let\\s+(?:anyone|anybody|someone|somebody|people|strangers|a\\s+stranger|a\\s+caller|any\\s+caller|a\\s+company)|'
  + 'nobody|no\\s+one|'
  + 'no\\s+(?:real\\s+|genuine\\s+|proper\\s+|honest\\s+|legitimate\\s+|reputable\\s+)?(?:company|companies|firm|business|organisation|bank|caller))\\b'
  + '[^.!?]*\\b(?:connect\\w*|remote\\s+access|remote\\s+control|share\\s+your\\s+screen|control\\s+of\\s+your|'
  + '(?:on|onto|into)\\s+your\\s+(?:computer|pc|laptop|phone|tablet|device))', 'i');
const EXCEPTION_RE = /\b(?:unless|except|exception|apart\s+from|other\s+than)\b/i;
const SHOP_EXCEPTION = 'The one exception is us, when you asked for help and were expecting the call.';

/** Add the shop exception to a "nobody needs to connect" line that lacks one. Other lines come back unchanged. */
function withShopException(line) {
  if (!isStr(line)) return line;
  if (NOBODY_CONNECTS_RE.test(line) && !EXCEPTION_RE.test(line)) {
    return line.replace(/\s+$/, '') + (/[.!?]['"]?$/.test(line.trim()) ? ' ' : '. ') + SHOP_EXCEPTION;
  }
  return line;
}

// What the report says when the scam is not on the list, or the type id is not
// one this version of the library knows. General, and true of most scams the
// shop sees.
const GENERIC_TYPE = Object.freeze({
  title: 'How scams like this work',
  how_it_works: [
    'Someone contacts you, or you find them while looking for help. They seem official, helpful or in a hurry.',
    'They give a reason to act now: a fault, a refund, a fine, a problem with an account, or someone in trouble.',
    'They ask for something a genuine caller would not need: to connect to your computer, a code, a password, your card details or a payment.',
    'They keep you on the phone, or keep the messages coming, so there is no time to stop and check with anyone.',
  ],
  signs: [
    'They contacted you first, or you found the number in a search result, an advert or a pop-up.',
    'You are rushed, frightened or told to keep it secret.',
    'They want to connect to your computer, or ask for a code, a password or your bank log-in.',
    'They ask for a bank transfer, gift cards or cryptocurrency, or the price changes when you hesitate.',
  ],
  next_time: [
    'Ring us first on {shop_phone}.',
    '[remote_access_rule]',     // the library's own rule, with the exception for the shop
    'Hang up, then ring back on a number you already trust. For your bank, ring {bank_159}.',
    'Not sure? Stop and talk to someone you trust before you pay or share anything.',
  ],
});

function buildTypeText(type, lib) {
  const src = type || GENERIC_TYPE;
  const line = (s) => withShopException(lib.fill(s === '[remote_access_rule]' ? lib.getRemoteAccessRule() : s));
  return {
    howItWorks: { title: lib.fill(src.title), steps: src.how_it_works.map(line) },
    howToSpot: src.signs.map(line),
    nextTime: src.next_time.map(line),
  };
}

// The scam type's own "afterwards" lines, for "also, for this kind of scam".
// The steps above are chosen from the answers, so a line here is left out when:
//   - a step that is on the page already says it (the line matches the topic
//     and names no contact outside that topic, so a line that also gives, say,
//     the FCA's number is kept whole); or
//   - it is about a topic the interview decides (bank, card, passwords) and the
//     three interview questions behind those steps were all answered: the
//     answers said that step is not needed. The exception is a line about
//     something the interview does not ask (NOT_ASKED_RE), which is kept.
// Lines on any other topic are kept.
const AFTERWARDS_TOPICS = [
  { saidBy: ['bank-now'], decided: true, re: /\b(?:ring|tell) your bank\b|reimburs/i, contacts: ['bank_159'] },
  { saidBy: ['card-dispute', 'card-seen'], decided: true, re: /\b(?:ask|ring) (?:your|the) card company\b|chargeback/i, contacts: [] },
  { saidBy: ['email-password', 'passwords'], decided: true, re: /change the password for your email first|change your passwords, email first/i, contacts: [] },
  { saidBy: ['report'], re: /\{report_fraud_phone\}|\{citizens_advice_phone\}/, contacts: ['report_fraud_phone', 'report_fraud_web', 'police_101', 'citizens_advice_phone'] },
  { saidBy: ['phone-number'], re: /password or PIN for any SIM/i, contacts: [] },
  { saidBy: ['phone-device'], re: /have the device checked/i, contacts: [] },
  // The PC is being checked on this job, so "have the PC checked" is already done.
  { saidBy: null, re: /have the PC checked/i, contacts: [] },
  // The warning box says this on every report.
  { saidBy: null, re: /(?:charges|fee) up front/i, contacts: [] },
];
// "If you use online banking on that PC ..." and "If your banking was open on the screen ...".
const NOT_ASKED_RE = /online banking|banking was open/i;
const SAFE_PHRASE_LINE_RE = /safe phrase/i;
const ALSO_FOR_THIS_SCAM_MAX = 5;

function buildAlsoForThisScam(type, stepIds, interviewDone, cardsIncluded, lib) {
  if (!type) return [];
  const out = [];
  for (const raw of type.afterwards) {
    if (cardsIncluded && SAFE_PHRASE_LINE_RE.test(raw)) continue;      // the cards on the same report say it
    const used = defaultLibrary.placeholdersIn(raw);
    const leaveOut = AFTERWARDS_TOPICS.some((topic) => {
      if (!topic.re.test(raw)) return false;
      const onThePage = topic.saidBy === null || topic.saidBy.some((id) => stepIds.includes(id));
      if (onThePage && used.every((id) => topic.contacts.includes(id))) return true;
      return !!topic.decided && interviewDone && !NOT_ASKED_RE.test(raw);
    });
    if (!leaveOut) out.push(withShopException(lib.fill(raw)));
  }
  return out.slice(0, ALSO_FOR_THIS_SCAM_MAX);
}

// ---------------------------------------------------------------------------
// 7. Facts for the bank or the police (labels only)
// ---------------------------------------------------------------------------
// The optional last page. This file supplies the labels; the PC check fills in
// the values. `source` says where a value comes from: 'records' is the PC's
// own records, 'by-hand' is a blank line for the customer or technician.

const FACTS_PAGE = Object.freeze({
  title: 'Facts for your bank or the police',
  intro: 'Hand over this page if they ask what happened. A copy of the records the remote-control program left on your computer is kept with our job notes.',
  fields: [
    { id: 'remote-tool', label: 'Remote-control program', source: 'records', when: 'always' },
    { id: 'remote-computer', label: 'Computer that connected', source: 'records', when: 'always' },
    { id: 'sessions', label: 'Times they were connected (UK time)', source: 'records', when: 'always' },
    { id: 'source-website', label: 'Website the number came from', source: 'records', when: 'foundOnline' },
    { id: 'payment-page', label: 'Payment page', source: 'records', when: 'paymentPageLikely' },
    { id: 'bank-website', label: 'Bank website opened while they were connected', source: 'records', when: 'bankSiteSeen' },
    { id: 'number-you-rang', label: 'Phone number you rang', source: 'by-hand', when: 'foundOnline' },
    { id: 'number-that-rang', label: 'Phone number that rang you, and when', source: 'by-hand', when: 'rangYou' },
    { id: 'amount-how-paid', label: 'Amount and how paid', source: 'by-hand', when: 'always' },
  ],
});

function buildFactsPage(is, a, f, typeInfo) {
  const channel = a.channel || typeInfo.channel;
  const page = {
    always: true,
    foundOnline: !channel || channel === 'search-result' || channel === 'popup',
    rangYou: !channel || channel === 'cold-call',
    paymentPageLikely: is.paidCard || is.paymentPageSeen || is.cardNumberSeen,
    bankSiteSeen: is.bankSiteSeen,
  };
  const moneyOrBank = is.needsBank || is.paidCard || is.cardNumberSeen || is.giftCards || is.crypto || is.walletPaid;
  return {
    // "Only if you need it": suggested when money or bank details were involved, or a remote-control program was found.
    suggested: moneyOrBank || f.remoteToolFound,
    title: FACTS_PAGE.title,
    intro: FACTS_PAGE.intro,
    fields: FACTS_PAGE.fields.filter((x) => page[x.when]).map((x) => ({ id: x.id, label: x.label, source: x.source })),
  };
}

// ---------------------------------------------------------------------------
// 8. The plan
// ---------------------------------------------------------------------------

function typeInfoFor(type) {
  if (!type) return { known: false, channel: null, pretended: null, namesCitizensAdvice: false, misled: 'identity', simSwap: false };
  const tags = isObj(type.default_tags) ? type.default_tags : {};
  const single = (key) => (Array.isArray(tags[key]) && tags[key].length === 1 ? tags[key][0] : null);
  const first = (key) => (Array.isArray(tags[key]) && tags[key].length ? tags[key][0] : null);
  return {
    known: true,
    channel: single('channel'),            // only when the type has one usual way of starting
    pretended: first('pretended_to_be'),
    namesCitizensAdvice: type.afterwards.some((s) => s.includes('{citizens_advice_phone}')),
    misled: type.misled === 'maybe' ? 'maybe' : 'identity',
    simSwap: type.id === SIM_SWAP_TYPE,
  };
}

/**
 * Build the library side of a customer report.
 *
 * @param {object} input
 * @param {string|null} [input.typeId]   a scam type id, or 'not-on-list' (or nothing) for the general plan.
 *                                       An id this library does not know also gives the general plan.
 * @param {object} [input.answers]       the interview answers:
 *   pretendedToBe   a pretended_to_be case tag id        pretendedName  the name they used, such as 'HP' (optional)
 *   channel         a channel case tag id (optional; the type's usual one is used when it has just one)
 *   connected       'yes' | 'no' | 'not-sure'
 *   paymentMethod   a payment_method case tag id, or a list with the main one first
 *   lossBand        a loss_band case tag id (a band, never a sum)
 *   seen            list of 'card-number' | 'bank-login' | 'code' | 'email-open' | 'photo-id' ([] = none of them)
 *   phoneInvolved   true | false
 *   workUse         false | true | 'employer' | 'own-business'
 * @param {object} [input.findings]      the summary from the PC check:
 *   remoteToolFound, sessionsWithNobodyThere, emailWasOpen, paymentPageSeen, bankSiteSeen: true | false
 *   savedPasswords: true | false | a count
 *   reinstallAdvice: 'recommend' | 'offer' | 'none' (the engine's 'no-reason-found' is read as 'none')
 *   reinstallReasons: list of the engine's reinstall reason ids (optional)
 * @param {object} [options]
 * @param {boolean} [options.safePhraseCards]  false leaves the safe phrase cards off this report (default: on)
 * @param {boolean} [options.walletFooter]     true adds the bank and shop numbers under the wallet card (default: off)
 * @param {object}  [options.library]          a library made by createLibrary(); the shipped one when left out
 * @returns {object} the plan (see the top of this file). All text is filled: no {placeholders} are left.
 * @throws {Error} only if the library itself cannot be loaded or a text names a contact that does not exist
 */
function buildPlan(input, options) {
  const o = isObj(options) ? options : {};
  const lib = o.library || defaultLibrary;
  const src = isObj(input) ? input : {};
  const problems = [];

  let typeId = null;
  let type = null;
  if (isStr(src.typeId) && src.typeId && src.typeId !== NOT_ON_LIST) {
    type = lib.getType(src.typeId);
    if (type) typeId = type.id; else problems.push('typeId');
  } else if (!(src.typeId === undefined || src.typeId === null || src.typeId === '' || src.typeId === NOT_ON_LIST)) problems.push('typeId');

  const a = readAnswers(src.answers, lib, problems);
  const f = readFindings(src.findings, problems);
  const typeInfo = typeInfoFor(type);
  const is = workOutFacts(a, f, typeInfo);

  const whatToDoNow = buildSteps(is, f, lib);
  const stepIds = whatToDoNow.map((s) => s.id);
  const safePhrase = buildSafePhrase({ include: o.safePhraseCards !== false, walletFooter: o.walletFooter === true, library: lib });
  const text = buildTypeText(type, lib);

  return {
    schema: SCHEMA,
    typeId,                                  // null for the general plan
    typeKnown: !!type,
    notOnList: !type,
    youToldUs: buildToldUs(a, typeInfo),
    whatToDoNow,
    generalInformation: GENERAL_INFORMATION,
    bankReminder: stepIds.includes('bank-now') ? null : {
      title: BANK_REMINDER.title,
      bigNumber: lib.fill('{' + BANK_REMINDER.number + '}'),
      contactId: BANK_REMINDER.number,
      body: BANK_REMINDER.body,
    },
    warning: buildWarning(lib),
    // "Interview done": how they paid, what was seen and whether anyone connected were all answered.
    alsoForThisScam: buildAlsoForThisScam(type, stepIds, a.paid.length > 0 && a.seen !== null && a.connected !== null, safePhrase.include, lib),
    howItWorks: text.howItWorks,
    howToSpot: text.howToSpot,
    nextTime: text.nextTime,
    safePhrase,
    bankPoliceFacts: buildFactsPage(is, a, f, typeInfo),
    problems,
  };
}

module.exports = {
  buildPlan,
  withShopException,
  // The tables, so tests and the tab can read them. Treat them as read-only.
  SCHEMA,
  NOT_ON_LIST,
  MAX_STEPS,
  STEP_WORD_LIMIT,
  CONNECTED,
  SEEN,
  WORK_USE,
  REINSTALL_ADVICE,
  FACTS,
  STEP_RULES,
  REINSTALL_REASONS,
  GENERIC_TYPE,
  FACTS_PAGE,
  SHOP_EXCEPTION,
  GENERAL_INFORMATION,
  // Internals the tests reach for.
  _internals: { workOutFacts, ruleBody, becausePhrase, holds, wordCount, readAnswers, readFindings, typeInfoFor,
    TOLD_US_STARTED, TOLD_US_WHO, TOLD_US_CONNECTED, TOLD_US_PAID, TOLD_US_LOSS, TOLD_US_SEEN, TOLD_US_PHONE, TOLD_US_WORK,
    TOLD_US_SEEN_LIST, TOLD_US_SEEN_NOTHING, TOLD_US_NO_BANK_LOGIN, TOLD_US_EMAIL_OPEN,
    WARNING_LEAD, WARNING_FALLBACK, BANK_REMINDER, ALSO_STEP, AFTERWARDS_TOPICS },
};
