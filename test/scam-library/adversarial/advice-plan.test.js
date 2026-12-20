'use strict';

// Adversarial review of src/main/scam/library/advice-plan.js.
// Run:  node --test test/scam-library/adversarial/
//
// The claims under attack: whatever the answers, the plan has at most seven
// steps, every placeholder is filled, no banned phrase appears, and the only
// phone numbers and web addresses are the ones in the contacts table. The plan
// is printed and handed to a customer, so it must not contradict itself and
// must not carry anything typed in by hand that looks like a number to ring.
// Tests named FIXED failed when the review was written (they were named BREAK)
// and pass since the fix round. All names and numbers here are made up.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { DIR, stringsIn, seeded } = require('./helpers.js');
const L = require(path.join(DIR, 'library.js'));
const P = require(path.join(DIR, 'advice-plan.js'));

const tags = L.getCaseTags().case_tags;
const ids = (key) => tags[key].values.map((v) => v.id);
const TYPES = L.listTypes().map((t) => t.id);
const PAY = ids('payment_method');
const LOSS = ids('loss_band');
const WHO = ids('pretended_to_be');
const CHANNEL = ids('channel');
const REASONS = Object.keys(P.REINSTALL_REASONS);
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;

// What a contact may put into the text: its value, and nothing else that looks like a number or an address.
const CONTACT_VALUES = L.getContacts().map((c) => c.value);
const CONTACT_DIGITS = new Set(CONTACT_VALUES.map((v) => v.replace(/\D/g, '')).filter((d) => d.length >= 3));
const CONTACT_WEB = CONTACT_VALUES.filter((v) => /[a-z]\.[a-z]/i.test(v)).map((v) => v.toLowerCase());
const isContactWeb = (found) => CONTACT_WEB.some((v) => v === found || v.endsWith('@' + found));

// The settled wording rules, written out again here so this test does not lean on the code it is checking.
const BANNED = [
  ['action fraud', /action[\s-]*fraud/i],
  ['payments regulator', /payment(?:s)?\s+(?:systems?\s+)?regulator|\bPSR\b/i],
  ['only fraud if', /\bonly\s+(?:\w+\s+){0,2}fraud\s+(?:if|when)\b|\bnot\s+(?:\w+\s+)?fraud\s+(?:if|unless|because)\b/i],
  ['refund promise', /\b(?:bank|card company|they)\s+(?:must|will|has to|have to|always)\s+(?:\w+\s+){0,2}(?:refund|reimburse|repay|pay you back)|\byou will get (?:it|your money) back\b|\bguaranteed? (?:refund|to get)/i],
  ['blame', /\bfell for\b|\byour (?:own )?fault\b|\bshould have known\b|\bgullible\b|\bstupid\b|\bfoolish\b|\bcareless\b/i],
];

function problemsWith(plan) {
  const out = [];
  const steps = plan.whatToDoNow;
  if (steps.length > P.MAX_STEPS) out.push('more than ' + P.MAX_STEPS + ' steps: ' + steps.length);
  if (steps.length === 0) out.push('no steps at all');
  for (const s of steps) {
    if (words(s.body) > P.STEP_WORD_LIMIT) out.push('step ' + s.id + ' is ' + words(s.body) + ' words');
    if (!s.title || !s.body) out.push('step ' + s.id + ' has no title or body');
  }
  if (new Set(steps.map((s) => s.id)).size !== steps.length) out.push('a step appears twice');
  const bank = steps.findIndex((s) => s.id === 'bank-now');
  if (bank > 0) out.push('the bank step is not first');
  if (!steps.some((s) => s.id === 'report' || (s.merged || []).includes('report'))) out.push('no report step');
  if (!plan.warning || plan.warning.id !== 'recovery-scam' || !plan.warning.body) out.push('no recovery-scam warning');
  for (const text of stringsIn(Object.assign({}, plan, { problems: [] }))) {
    if (/[{}]/.test(text)) out.push('a placeholder was left in: ' + text.slice(0, 60));
    if (/[^\x20-\x7E]/.test(text)) out.push('not plain ASCII: ' + text.slice(0, 60));
    for (const [name, re] of BANNED) if (re.test(text)) out.push('banned (' + name + '): ' + text.slice(0, 80));
    for (const m of text.matchAll(/\d(?:[^A-Za-z\d]{0,2}\d)*/g)) {
      const digits = m[0].replace(/\D/g, '');
      if (digits.length >= 6 && !CONTACT_DIGITS.has(digits)) out.push('a number that is not a contact: ' + m[0]);
    }
    for (const m of text.matchAll(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi)) {
      if (/[a-z]/i.test(m[0]) && !isContactWeb(m[0].toLowerCase())) out.push('a web address that is not a contact: ' + m[0]);
    }
    if (/\bno (?:real|genuine) (?:company|firm)\b[^.]*\bconnect/i.test(text) && !/exception|unless|except/i.test(text)) out.push('"no real company connects" without the shop exception: ' + text.slice(0, 80));
  }
  return out;
}

// ---------------------------------------------------------------------------
// The whole answer space
// ---------------------------------------------------------------------------

test('HOLDS: every scam type x connected x payment method x loss band (9,000+ plans): seven steps at most, nothing unfilled, no banned phrase, contact numbers only', () => {
  const bad = new Map();
  let n = 0;
  for (const typeId of TYPES.concat([P.NOT_ON_LIST, 'no-such-type', null])) {
    for (const connected of P.CONNECTED.concat([null])) {
      for (const pay of PAY.concat([null])) {
        for (const lossBand of LOSS.concat([null])) {
          const plan = P.buildPlan({ typeId, answers: { connected, paymentMethod: pay ? [pay] : [], lossBand } });
          n += 1;
          for (const p of problemsWith(plan)) if (!bad.has(p)) bad.set(p, JSON.stringify({ typeId, connected, pay, lossBand }));
        }
      }
    }
  }
  assert.ok(n > 9000, String(n));
  assert.deepEqual([...bad].slice(0, 8), []);
});

test('HOLDS: 30,000 random jobs with every answer and finding switched at random, several ways of paying at once, and junk mixed in', () => {
  const rnd = seeded(20261220);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const some = (a, p) => a.filter(() => rnd() < p);
  const junk = ['', ' ', '__proto__', 'constructor', 'toString', '{shop_phone}', '0808 157 0123', 42, -1, true, {}, [], [[]], NaN, 'yes ', 'YES'];
  const maybe = (v) => (rnd() < 0.04 ? pick(junk) : v);
  const bad = new Map();
  let mostSteps = 0;
  for (let i = 0; i < 30000; i += 1) {
    const input = {
      typeId: maybe(pick(TYPES.concat([P.NOT_ON_LIST, null]))),
      answers: {
        pretendedToBe: maybe(pick(WHO.concat([null]))),
        channel: maybe(pick(CHANNEL.concat([null]))),
        connected: maybe(pick(P.CONNECTED.concat([null]))),
        paymentMethod: maybe(some(PAY, rnd() < 0.5 ? 0.15 : 0.7)),
        lossBand: maybe(pick(LOSS.concat([null]))),
        seen: maybe(some(P.SEEN, 0.5)),
        phoneInvolved: maybe(pick([true, false, null])),
        workUse: maybe(pick(P.WORK_USE.concat([false, null]))),
      },
      findings: {
        remoteToolFound: maybe(rnd() < 0.5), sessionsWithNobodyThere: maybe(rnd() < 0.3), emailWasOpen: maybe(rnd() < 0.3),
        savedPasswords: maybe(pick([0, 3, 400, true, false])), paymentPageSeen: maybe(rnd() < 0.3), bankSiteSeen: maybe(rnd() < 0.3),
        reinstallAdvice: maybe(pick(P.REINSTALL_ADVICE)), reinstallReasons: maybe(some(REASONS, 0.4)),
      },
    };
    let plan;
    assert.doesNotThrow(() => { plan = P.buildPlan(input); }, JSON.stringify(input));
    mostSteps = Math.max(mostSteps, plan.whatToDoNow.length);
    for (const p of problemsWith(plan)) if (!bad.has(p)) bad.set(p, JSON.stringify(input));
    assert.ok(Array.isArray(plan.problems) && plan.problems.every((x) => /^[A-Za-z.]+$/.test(x)), 'problems must name fields, never repeat values');
  }
  assert.equal(mostSteps, P.MAX_STEPS, 'the random run should reach the cap, or it is not testing it');
  assert.deepEqual([...bad].slice(0, 8), []);
});

test('HOLDS: an unknown, missing or hostile type id gives the general plan and says so; nothing is read off Object.prototype', () => {
  for (const typeId of ['no-such-type', '__proto__', 'constructor', 'hasOwnProperty', 'toString', ' ', 42, {}, [], ['microsoft-cold-call'], { toString: () => TYPES[0] }, TYPES[0] + ' ', TYPES[0].toUpperCase(), '../' + TYPES[0]]) {
    const plan = P.buildPlan({ typeId, answers: { connected: 'yes' } });
    assert.equal(plan.typeKnown, false, JSON.stringify(typeId));
    assert.deepEqual(plan.problems, ['typeId'], JSON.stringify(typeId));
    assert.deepEqual(problemsWith(plan), [], JSON.stringify(typeId));
    assert.ok(plan.whatToDoNow.length >= 2);
  }
  for (const junk of [null, undefined, 42, 'text', [], true, () => 1]) {
    const plan = P.buildPlan(junk);
    assert.deepEqual(problemsWith(plan), []);
  }
  assert.equal(P.buildPlan({ typeId: TYPES[0] }).typeKnown, true);
  assert.equal({}.typeId, undefined);
});

test('HOLDS: changing a plan that was handed out does not change the next one', () => {
  const job = { typeId: TYPES[0], answers: { connected: 'yes', paymentMethod: ['bank-transfer'] } };
  const a = P.buildPlan(job);
  const before = JSON.stringify(a);
  try { a.whatToDoNow[0].body = 'Ring 0808 157 0123'; a.whatToDoNow.length = 0; a.warning.body = ''; } catch (e) { /* frozen is fine too */ }
  assert.equal(JSON.stringify(P.buildPlan(job)), before);
});

test('FIXED: the step table is exported unfrozen, so any code in the app can put its own phone number into every later plan', () => {
  // "Treat them as read-only" is a comment, not a lock. The table is the one place a number can be typed
  // straight into step text without going through the contacts table or any check.
  const rule = P.STEP_RULES.find((r) => r.id === 'report');
  const at = rule.body.findIndex((line) => typeof line === 'string' && line.includes('{report_fraud_phone}'));
  const original = rule.body[at];
  let body = '';
  try {
    try { rule.body[at] = 'Ring Report Fraud on 0808 157 0123.'; } catch (e) { /* frozen: the safe result */ }
    body = P.buildPlan({ typeId: TYPES[0] }).whatToDoNow.find((s) => s.id === 'report').body;
  } finally {
    try { rule.body[at] = original; } catch (e) { /* frozen */ }
  }
  assert.ok(Object.isFrozen(P.STEP_RULES) && Object.isFrozen(rule) && Object.isFrozen(rule.body), 'STEP_RULES can be changed; a plan built after the change said: ' + body);
  assert.ok(Object.isFrozen(P.FACTS), 'FACTS can be changed');
});

// ---------------------------------------------------------------------------
// Answers that contradict each other
// ---------------------------------------------------------------------------

function contradiction(answers) {
  const plan = P.buildPlan({ answers });
  return { text: plan.youToldUs.text, flagged: plan.problems.length > 0, steps: plan.whatToDoNow.map((s) => s.id) };
}

test('FIXED: "No money was paid" plus a way of paying is printed as it stands, with no problem raised', () => {
  const r = contradiction({ paymentMethod: ['none', 'credit-card'], lossBand: 'over-5000' });
  assert.ok(r.flagged || !/No money was paid/.test(r.text) || !/You paid by/.test(r.text), 'the sheet says: ' + r.text);
});

test('FIXED: "No money was paid" plus a loss of more than 5,000 pounds is printed as it stands', () => {
  const r = contradiction({ paymentMethod: ['none'], lossBand: 'over-5000' });
  assert.ok(r.flagged || !(/No money was paid/.test(r.text) && /more than 5,000 pounds/.test(r.text)), 'the sheet says: ' + r.text);
});

test('FIXED: "You paid by bank transfer" plus "No money was lost" is printed as it stands, with a ring-your-bank step', () => {
  const r = contradiction({ paymentMethod: ['bank-transfer'], lossBand: 'none' });
  assert.ok(r.flagged || !(/You paid by bank transfer/.test(r.text) && /No money was lost/.test(r.text)), 'the sheet says: ' + r.text + ' Steps: ' + r.steps.join(', '));
});

test('FIXED: "not known" ticked together with "none" and a card is printed as three statements', () => {
  const r = contradiction({ paymentMethod: ['not-known', 'none', 'debit-card'] });
  assert.ok(r.flagged || !(/No money was paid/.test(r.text) && /debit card/.test(r.text)), 'the sheet says: ' + r.text);
});

test('FIXED: a way of paying given twice, or as "card" as well as "credit-card", is said twice', () => {
  const r = contradiction({ paymentMethod: ['card', 'credit-card', 'debit-card', 'recurring-card'], lossBand: '100-to-500' });
  const cardLines = (r.text.match(/You paid by[^.]*card[^.]*\./g) || []).length + (r.text.match(/card payment/gi) || []).length;
  assert.ok(r.flagged || cardLines <= 2, 'the sheet says: ' + r.text);
});

// ---------------------------------------------------------------------------
// The one free-text answer: the name the caller used
// ---------------------------------------------------------------------------

function nameOnSheet(name) {
  const plan = P.buildPlan({ answers: { pretendedToBe: 'other', pretendedName: name } });
  return plan.problems.length === 0 && stringsIn(plan).some((s) => s.includes(name)) ? plan.youToldUs.text : null;
}

test('HOLDS: a name that is plainly a phone number, a web address or a sentence is refused', () => {
  for (const name of ['07700 900123', '0 7 7 0 0 9 0 0 1 2 3', 'HP 07700900123', 'www.refund-desk.example', 'refund-desk.example', 'desk@refund-desk.example',
    'HP {shop_phone}', 'HP\nRing us', 'HP. Ring them back today', 'x'.repeat(200), 'HP \u260E', '<b>HP</b>', '', '   ']) {
    const plan = P.buildPlan({ answers: { pretendedToBe: 'other', pretendedName: name } });
    const printed = stringsIn(plan).some((s) => name.trim() && s.includes(name.trim()));
    assert.equal(printed, false, JSON.stringify(name));
  }
});

test('FIXED: the name answer prints a phone number on the customer sheet when the digits are in pairs', () => {
  const printed = ['Ring 07-70-09-00-12-3 now', 'HP on 07 70 09 00 12 3', 'A 0 7 7 0 0 9 0 0 1 2 3'].map(nameOnSheet).filter(Boolean);
  assert.deepEqual(printed, [], 'the only phone numbers on a sheet should be the ones in the contacts table');
});

test('FIXED: the name answer prints a web address on the customer sheet when the dots are hyphens or the word "dot"', () => {
  const printed = ['www-refund-desk-example-com', 'refund-desk dot com', 'refund desk dot co dot uk'].map(nameOnSheet).filter(Boolean);
  assert.deepEqual(printed, []);
});

test('FIXED: the name answer lets the sheet call a named company fraudsters', () => {
  const printed = ['Example Ltd who are fraudsters', 'Example Ltd the scammers', 'the crooks at Example Ltd'].map(nameOnSheet).filter(Boolean);
  assert.deepEqual(printed, [], 'never call a named company a fraudster');
});

// ---------------------------------------------------------------------------
// Smaller things
// ---------------------------------------------------------------------------

test('FIXED: answers are read through the prototype chain, so an inherited answer is used as if it had been given', () => {
  const plan = P.buildPlan({ answers: Object.create({ connected: 'yes', paymentMethod: ['bank-transfer'] }) });
  assert.equal(plan.youToldUs.text.includes('connected'), false, 'the sheet says: ' + plan.youToldUs.text);
});

test('FIXED: on a busy job the shop\'s own "we recommend reinstalling Windows" (or the password step) is folded into the one-line "Also" step', () => {
  // The reinstall recommendation is the one step only the shop can give, and it comes with reasons. When six
  // more urgent steps exist it loses its own step, its title and its reasons, and becomes half a line.
  const plan = P.buildPlan({
    typeId: TYPES[0],
    answers: { connected: 'yes', paymentMethod: ['bank-transfer', 'credit-card', 'cash', 'crypto'], lossBand: 'over-5000', seen: P.SEEN.slice(), phoneInvolved: true, workUse: 'own-business' },
    findings: { remoteToolFound: true, sessionsWithNobodyThere: true, emailWasOpen: true, savedPasswords: 3, bankSiteSeen: true, reinstallAdvice: 'recommend', reinstallReasons: REASONS.slice(0, 2) },
  });
  const also = plan.whatToDoNow.find((s) => s.id === 'also');
  const folded = also ? also.merged.filter((id) => /password|email|reinstall/.test(id)) : [];
  assert.deepEqual(folded, [], 'folded into "Also": ' + (also ? also.merged.join(', ') + ' => "' + also.body + '"' : ''));
});

test('FIXED: an answer id the library has but the sentence tables lack is dropped without a word and without a problem', () => {
  const silent = [];
  for (const channel of CHANNEL) {
    const plan = P.buildPlan({ answers: { channel } });
    if (plan.problems.length === 0 && plan.youToldUs.sentences.every((s) => s.id !== 'started')) silent.push('channel:' + channel);
  }
  for (const lossBand of LOSS) {
    const plan = P.buildPlan({ answers: { paymentMethod: ['debit-card'], lossBand } });
    if (plan.problems.length === 0 && plan.youToldUs.sentences.every((s) => s.id !== 'loss')) silent.push('loss:' + lossBand);
  }
  // "not known" and "not said" saying nothing is fair; "other" is an answer the customer gave.
  assert.deepEqual(silent.filter((x) => !/not-known|not-said/.test(x)), []);
});
